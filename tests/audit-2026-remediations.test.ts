import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { isChunkLoadError } from '../src/lib/chunkRecovery';
import { computePriceFromSnapshot, sanitizePricesSnapshot } from '../src/lib/priceUtils';
import {
  FALLBACK_GAME_CHANGERS_OFFICIAL_COUNT,
  FORMAT_RULES,
  LEGALITY_EPOCH,
  PERMANENT_FAST_MANA_GC,
  evaluateCommanderBracket,
  getKnownGameChangersSet,
  isCardEligibleAsCommander,
  isCommanderLikeFormat,
  isPermanentFastManaGameChanger,
  validateDeckRules,
} from '../src/lib/analytics';
import { isAdminClaims } from '../src/lib/adminConfig';
import { sanitizeGoogleAvatarUrl } from '../src/lib/activityTracker';
import {
  compactDeckForStorage,
  estimateFirestoreWireBytes,
  sanitizeProfileMetaPatch,
} from '../src/lib/firestoreVault';
import {
  extractScryfallCmc,
  extractScryfallColors,
  extractScryfallOracleId,
  resolveScryfallBatch,
  type ScryfallCard,
} from '../src/lib/scryfall';
import {
  exportCollectionToCsv,
  parseCsvImport,
  parseTxtDecklist,
} from '../src/lib/parsers';
import {
  ALLOWED_FRIEND_FORMATS,
  FRIEND_CODE_REGEX,
  computeFriendTradeMatches,
  computeWishlistFingerprint,
  isValidFriendCode,
} from '../src/lib/tradeMatch';
import type { CardRecord, DeckCard, DeckRecord, WishlistRecord } from '../src/types/mtg';
import type { FriendSharedCard, FriendSharedWishlistItem } from '../src/types/friends';
// @ts-expect-error Worker is plain JS ESM
import worker, { AiQuotaLimiter } from '../proxy/spellbook-worker.js';

function makeDeckCard(overrides: Partial<DeckCard> = {}): DeckCard {
  return {
    id: overrides.id || `dc_${Math.random().toString(36).slice(2, 8)}`,
    name: overrides.name || 'Plains',
    qty: overrides.qty ?? 1,
    cmc: overrides.cmc ?? 1,
    typeLine: overrides.typeLine ?? 'Creature — Human',
    manaCost: overrides.manaCost ?? '{1}',
    colors: overrides.colors ?? [],
    colorIdentity: overrides.colorIdentity ?? [],
    oracleText: overrides.oracleText ?? '',
    rarity: overrides.rarity ?? 'common',
    priceEur: overrides.priceEur ?? 1,
    legalities: overrides.legalities ?? {
      commander: 'legal',
      brawl: 'legal',
      duel: 'legal',
      paupercommander: 'legal',
      premodern: 'legal',
      modern: 'legal',
    },
    ...overrides,
  };
}

function makeDeck(overrides: Partial<DeckRecord> = {}): DeckRecord {
  return {
    id: overrides.id || 'deck_2026_test',
    name: overrides.name || 'Audit 2026 Test Deck',
    format: overrides.format || 'Commander',
    mainboard: overrides.mainboard || [],
    sideboard: overrides.sideboard || [],
    maybeboard: overrides.maybeboard || [],
    createdAt: Date.now(),
    updatedAt: Date.now(),
    ...overrides,
  };
}

describe('27. Phase 0 Critical Fixes (Prices, Chunk Recovery, Worker Circuit Breaker & DO Alarm)', () => {
  it('parses 3-decimal floats, EU thousands, US thousands, and etched foil fallbacks accurately', () => {
    // 3-decimal floats must NEVER be misread as thousands (0.050 -> 0.05, 1.500 -> 1.5)
    const snapSmall = sanitizePricesSnapshot({ eur: '0.050', usd: '1.500' });
    assert.equal(snapSmall?.eur, 0.05);
    assert.equal(snapSmall?.usd, 1.5);

    // EU thousands ("1.500,50" -> 1500.5, "1.250.000" -> 1250000) and US thousands ("1,250.50" -> 1250.5)
    const snapEu = sanitizePricesSnapshot({ eur: '1.500,50', usd: '1,250.50' });
    assert.equal(snapEu?.eur, 1500.5);
    assert.equal(snapEu?.usd, 1250.5);
    assert.equal(sanitizePricesSnapshot({ eur: '1.250.000' })?.eur, 1250000);

    // Foil-etched fallback works even when eur_foil is "0.00" or ""
    const snapEtched = sanitizePricesSnapshot({ eur: '2.00', eur_foil: '0.00', eur_etched: '8.75' });
    assert.equal(snapEtched?.eurFoil, 8.75);
    assert.equal(computePriceFromSnapshot(snapEtched, true), 8.75);
  });

  it('detects dynamic chunk load failures accurately without false positives', () => {
    assert.equal(isChunkLoadError(new Error('Failed to fetch dynamically imported module: /assets/Foo.js')), true);
    assert.equal(isChunkLoadError(new Error('Importing a module script failed.')), true);
    assert.equal(isChunkLoadError({ name: 'ChunkLoadError', message: 'Loading chunk 12 failed' }), true);
    assert.equal(isChunkLoadError(new Error('Network timeout while saving card')), false);
    assert.equal(isChunkLoadError(null), false);
  });

  it('schedules alarm cleanup and supports UTC-midnight slot-scoped refund in AiQuotaLimiter DO', async () => {
    const rows = new Map<number, number>();
    let scheduledAlarm: number | null = null;
    let deletedAll = false;
    const mockSql = {
      exec(query: string, ...params: unknown[]) {
        const q = query.trim().toUpperCase();
        if (q.startsWith('CREATE TABLE')) return { toArray: () => [] };
        if (q.startsWith('SELECT COUNT(*)')) {
          let cnt = 0;
          for (const v of rows.values()) if (v > 0) cnt++;
          return { toArray: () => [{ cnt }] };
        }
        if (q.startsWith('SELECT COUNT FROM')) {
          const slot = Number(params[0]);
          return { toArray: () => (rows.has(slot) ? [{ count: rows.get(slot) }] : []) };
        }
        if (q.startsWith('INSERT INTO')) {
          rows.set(Number(params[0]), Number(params[1]));
          return { toArray: () => [] };
        }
        if (q.startsWith('UPDATE QUOTA_SLOTS')) {
          rows.set(Number(params[1]), Number(params[0]));
          return { toArray: () => [] };
        }
        if (q.startsWith('DELETE FROM')) {
          const cutoff = Number(params[0]);
          for (const slot of Array.from(rows.keys())) {
            if (slot < cutoff) rows.delete(slot);
          }
          return { toArray: () => [] };
        }
        return { toArray: () => [] };
      },
    };
    const mockCtx = {
      blockConcurrencyWhile: async (fn: () => Promise<void> | void) => {
        await fn();
      },
      storage: {
        sql: mockSql,
        setAlarm: async (ts: number) => {
          scheduledAlarm = ts;
        },
        deleteAll: async () => {
          deletedAll = true;
          rows.clear();
        },
      },
    };
    const limiter = new AiQuotaLimiter(mockCtx, {});
    const now = Date.now();
    const todaySlot = Math.floor(now / 86_400_000);
    const resetMs = (todaySlot + 1) * 86_400_000;

    // 1. Consume returns slot and schedules cleanup alarm
    const consumed = limiter.consumeDailyQuota(todaySlot, 5, resetMs, now);
    assert.equal(consumed.allowed, true);
    assert.equal(consumed.remaining, 4);
    assert.equal(consumed.slot, todaySlot);
    assert.equal(scheduledAlarm, resetMs + 60_000);

    // 2. Refund against the exact consumed slot (safe even across UTC midnight rollover!)
    const refunded = limiter.refundDailyQuota(consumed.slot);
    assert.equal(refunded.refunded, true);
    assert.equal(refunded.count, 0);

    // 3. alarm() prunes stale day slots and calls deleteAll() when no active quota remains
    rows.set(todaySlot - 3, 4);
    await limiter.alarm();
    assert.equal(rows.has(todaySlot - 3), false);
    assert.equal(deletedAll, true);
  });
});

describe('28. Phase 1 MTG Dec 14, 2026 Rules, 5 Brackets, 59 Game Changers & 4 Extra Formats', () => {
  it('enforces exact 59 Game Changers parity between analytics.ts and proxy/spellbook-worker.js', () => {
    assert.equal(LEGALITY_EPOCH, '2026-12-14');
    assert.equal(FALLBACK_GAME_CHANGERS_OFFICIAL_COUNT, 59);
    const clientGcs = getKnownGameChangersSet();
    // 59 official Game Changers + 1 front-face alias for DFC "Tergrid, God of Fright // Tergrid's Lantern"
    assert.equal(clientGcs.size, 60);
    assert.equal(PERMANENT_FAST_MANA_GC.size, 12);

    // Parse SERVER_FALLBACK_GAME_CHANGERS from Worker source and assert 100% set equality
    const workerSrc = fs.readFileSync(path.resolve('proxy/spellbook-worker.js'), 'utf8');
    const blockMatch = workerSrc.match(
      /const SERVER_FALLBACK_GAME_CHANGERS = new Set\(\[([\s\S]*?)\]\);/
    );
    assert.ok(blockMatch, 'SERVER_FALLBACK_GAME_CHANGERS set must exist in Worker');
    const workerEntries = Array.from(blockMatch[1].matchAll(/(?:'((?:\\'|[^'])*)'|"((?:\\"|[^"])*)")/g)).map(
      (m) => (m[1] ?? m[2]).replace(/\\'/g, "'").replace(/\\"/g, '"')
    );
    const workerSet = new Set(workerEntries);
    assert.equal(workerSet.size, 60, 'Worker fallback Game Changers must match all 60 lookup keys (59 GC + Tergrid front)');
    for (const gc of clientGcs) {
      assert.equal(workerSet.has(gc), true, `Worker missing Game Changer: ${gc}`);
    }
    for (const gc of workerSet) {
      assert.equal(clientGcs.has(gc), true, `Client missing Game Changer: ${gc}`);
    }
  });

  it('implements Dec 14, 2026 5-Bracket thresholds including Permanent Fast Mana GC caps and Sol Ring exemption', () => {
    // 1. Sol Ring is NOT a Permanent Fast Mana GC -> stays Bracket 2 (Battlecruiser)
    assert.equal(isPermanentFastManaGameChanger('Sol Ring'), false);
    const b2Deck = makeDeck({
      commander: makeDeckCard({ name: 'Talrand, Sky Summoner', typeLine: 'Legendary Creature — Merfolk Wizard', colorIdentity: ['U'], cmc: 4 }),
      mainboard: [
        makeDeckCard({ name: 'Sol Ring', typeLine: 'Artifact', cmc: 1 }),
        makeDeckCard({ name: 'Island', typeLine: 'Basic Land — Island', cmc: 0, qty: 35 }),
      ],
    });
    const r2 = evaluateCommanderBracket(b2Deck);
    assert.equal(r2.bracket, 2);
    assert.ok(r2.title.includes('Battlecruiser'), `Expected Battlecruiser title, got: ${r2.title}`);
    assert.equal(r2.permanentFastManaGc.length, 0);

    // 2. 1 non-Fast-Mana GC (Rhystic Study) -> Bracket 3 (Clash)
    const b3Deck = makeDeck({
      commander: b2Deck.commander,
      mainboard: [
        makeDeckCard({ name: 'Rhystic Study', typeLine: 'Enchantment', cmc: 3, colorIdentity: ['U'] }),
        makeDeckCard({ name: 'Island', typeLine: 'Basic Land — Island', cmc: 0, qty: 35 }),
      ],
    });
    const r3 = evaluateCommanderBracket(b3Deck);
    assert.equal(r3.bracket, 3);
    assert.ok(r3.title.includes('Clash'), `Expected Clash title, got: ${r3.title}`);

    // 3. Even 1 Permanent Fast Mana GC (Chrome Mox) -> Bracket 4 (High-Power), NOT Bracket 3!
    const b4FastMana = makeDeck({
      commander: b2Deck.commander,
      mainboard: [
        makeDeckCard({ name: 'Chrome Mox', typeLine: 'Artifact', cmc: 0 }),
        makeDeckCard({ name: 'Island', typeLine: 'Basic Land — Island', cmc: 0, qty: 35 }),
      ],
    });
    const r4 = evaluateCommanderBracket(b4FastMana);
    assert.equal(r4.bracket, 4);
    assert.ok(r4.title.includes('High-Power'), `Expected High-Power title, got: ${r4.title}`);
    assert.deepEqual(r4.permanentFastManaGc, ['Chrome Mox']);

    // 4. 4+ Permanent Fast Mana GCs -> Bracket 5 (Unlimited)
    const b5FastMana = makeDeck({
      commander: b2Deck.commander,
      mainboard: [
        makeDeckCard({ name: 'Chrome Mox', typeLine: 'Artifact', cmc: 0 }),
        makeDeckCard({ name: 'Mox Diamond', typeLine: 'Artifact', cmc: 0 }),
        makeDeckCard({ name: 'Mana Vault', typeLine: 'Artifact', cmc: 1 }),
        makeDeckCard({ name: 'Ancient Tomb', typeLine: 'Land', cmc: 0 }),
      ],
    });
    const r5 = evaluateCommanderBracket(b5FastMana);
    assert.equal(r5.bracket, 5);
    assert.ok(r5.title.includes('Unlimited'), `Expected Unlimited title, got: ${r5.title}`);
    assert.equal(r5.permanentFastManaGc.length, 4);

    // 5. Split card front-face guard: "Wear // Tear" must NOT be flagged by any front-face-only GC collision
    assert.equal(isPermanentFastManaGameChanger('Wear // Tear', 'split'), false);
  });

  it('handles Dec 14, 2026 unbans, Lutri companion-only ban, Yorion CR 903.5a, CR 903.3 Spacecraft/Vehicle, and Partner/Doctor rules', () => {
    // 1. CR 903.3: Legendary Spacecraft / Vehicle WITH P/T is legal commander; WITHOUT P/T is rejected
    assert.equal(
      isCardEligibleAsCommander(
        { name: 'Parhelion II', typeLine: 'Legendary Artifact — Vehicle', power: '5', toughness: '5' },
        'Commander'
      ),
      true
    );
    assert.equal(
      isCardEligibleAsCommander(
        { name: 'Dawnship Station', typeLine: 'Legendary Artifact — Spacecraft', power: '6', toughness: '6' },
        'Commander'
      ),
      true
    );
    assert.equal(
      isCardEligibleAsCommander(
        { name: 'Uncrewed Hull', typeLine: 'Legendary Artifact — Spacecraft' },
        'Commander'
      ),
      false
    );

    // 2. Lutri, the Spellchaser: LEGAL in mainboard/commander when Scryfall says legal, BANNED as Companion (sideboard)
    const lutriMain = makeDeck({
      format: 'Commander',
      commander: makeDeckCard({
        name: 'Lutri, the Spellchaser',
        typeLine: 'Legendary Creature — Elemental Otter',
        colorIdentity: ['U', 'R'],
        legalities: { commander: 'legal' },
      }),
      mainboard: Array.from({ length: 99 }, (_, i) =>
        makeDeckCard({ name: `Island`, typeLine: 'Basic Land — Island', colorIdentity: ['U'], cmc: 0, id: `i${i}` })
      ),
    });
    const lutriMainVal = validateDeckRules(lutriMain);
    assert.equal(
      lutriMainVal.errors.some((e) => e.toLowerCase().includes('lutri')),
      false
    );

    const lutriCompanion = makeDeck({
      format: 'Commander',
      commander: makeDeckCard({
        name: 'Niv-Mizzet, Parun',
        typeLine: 'Legendary Creature — Dragon Wizard',
        colorIdentity: ['U', 'R'],
      }),
      mainboard: [makeDeckCard({ name: 'Island', typeLine: 'Basic Land — Island', colorIdentity: ['U'], qty: 99 })],
      sideboard: [
        makeDeckCard({
          name: 'Lutri, the Spellchaser',
          typeLine: 'Legendary Creature — Elemental Otter',
          colorIdentity: ['U', 'R'],
          oracleText: 'Companion — Each nonland card in your starting deck has a different name.',
          legalities: { commander: 'legal' },
        }),
      ],
    });
    assert.equal(
      validateDeckRules(lutriCompanion).errors.some((e) => e.toLowerCase().includes('lutri')),
      true
    );

    // 3. Yorion, Sky Nomad: rejected as Commander companion under CR 903.5a (120 cards impossible in 100-card Commander)
    const yorionDeck = makeDeck({
      format: 'Commander',
      commander: makeDeckCard({ name: 'Brago, King Eternal', typeLine: 'Legendary Creature — Spirit Noble', colorIdentity: ['W', 'U'] }),
      mainboard: [makeDeckCard({ name: 'Plains', typeLine: 'Basic Land — Plains', colorIdentity: ['W'], qty: 99 })],
      sideboard: [
        makeDeckCard({
          name: 'Yorion, Sky Nomad',
          typeLine: 'Legendary Creature — Bird Serpent',
          colorIdentity: ['W', 'U'],
          oracleText: 'Companion — Your starting deck contains at least twenty cards more than the minimum deck size.',
        }),
      ],
    });
    assert.equal(
      validateDeckRules(yorionDeck).errors.some((e) => e.toLowerCase().includes('yorion')),
      true
    );

    // 4. Amy Pond + Doctor VALID (CR 702.124m exception); Changeling + Doctor REJECTED!
    const amyDeck = makeDeck({
      format: 'Commander',
      commander: makeDeckCard({
        name: 'The Eleventh Doctor',
        typeLine: 'Legendary Creature — Time Lord Doctor',
        colorIdentity: ['W', 'U'],
      }),
      partnerCommander: makeDeckCard({
        name: 'Amy Pond',
        typeLine: 'Legendary Creature — Human',
        colorIdentity: ['R'],
        oracleText: "Partner with Rory Williams\nDoctor's companion (You can have two commanders if the other is the Doctor.)",
      }),
      mainboard: [makeDeckCard({ name: 'Plains', typeLine: 'Basic Land — Plains', colorIdentity: ['W'], qty: 98 })],
    });
    assert.equal(
      validateDeckRules(amyDeck).errors.some((e) => e.toLowerCase().includes('partner')),
      false
    );

    const changelingDoctorDeck = makeDeck({
      format: 'Commander',
      commander: makeDeckCard({
        name: 'Morophon, the Boundless',
        typeLine: 'Legendary Creature — Shapeshifter',
        colorIdentity: ['W', 'U', 'B', 'R', 'G'],
        oracleText: 'Changeling (This card is every creature type.)',
      }),
      partnerCommander: makeDeckCard({
        name: 'Clara Oswald',
        typeLine: 'Legendary Creature — Human',
        colorIdentity: [],
        oracleText: "Doctor's companion",
      }),
      mainboard: [makeDeckCard({ name: 'Plains', typeLine: 'Basic Land — Plains', colorIdentity: ['W'], qty: 98 })],
    });
    assert.equal(
      validateDeckRules(changelingDoctorDeck).errors.some((e) => e.toLowerCase().includes('doctor') || e.toLowerCase().includes('partner')),
      true
    );

    // 5. Partner—Father & son matching vs mismatching subtype
    const fatherSonOk = makeDeck({
      format: 'Commander',
      commander: makeDeckCard({
        name: 'Kratos, Stoic Father',
        typeLine: 'Legendary Creature — God Warrior',
        colorIdentity: ['R'],
        oracleText: 'Partner—Father & son',
      }),
      partnerCommander: makeDeckCard({
        name: 'Atreus, Young Archer',
        typeLine: 'Legendary Creature — God Giant Archer',
        colorIdentity: ['G'],
        oracleText: 'Partner—Father & son',
      }),
      mainboard: [makeDeckCard({ name: 'Forest', typeLine: 'Basic Land — Forest', colorIdentity: ['G'], qty: 98 })],
    });
    assert.equal(
      validateDeckRules(fatherSonOk).errors.some((e) => e.toLowerCase().includes('partner')),
      false
    );
  });

  it('validates the 4 new MTG formats (Historic Brawl, Duel Commander, Pauper Commander, Premodern)', () => {
    assert.equal(isCommanderLikeFormat('Historic Brawl'), true);
    assert.equal(isCommanderLikeFormat('Duel Commander'), true);
    assert.equal(isCommanderLikeFormat('Pauper Commander'), true);
    assert.equal(isCommanderLikeFormat('Premodern'), false);

    assert.equal(FORMAT_RULES['Historic Brawl'].minMain, 100);
    assert.equal(FORMAT_RULES['Duel Commander'].scryfallKey, 'duel');
    assert.equal(FORMAT_RULES['Pauper Commander'].scryfallKey, 'paupercommander');
    assert.equal(FORMAT_RULES['Premodern'].minMain, 60);
    assert.equal(FORMAT_RULES['Premodern'].maxCopies, 4);

    // Pauper Commander: uncommon non-legendary creature commander + common 99 is VALID; rare commander or uncommon in 99 is INVALID
    assert.equal(
      isCardEligibleAsCommander(
        { name: 'Tatyova, Benthic Druid', typeLine: 'Creature — Merfolk Druid', rarity: 'uncommon' },
        'Pauper Commander'
      ),
      true
    );
    assert.equal(
      isCardEligibleAsCommander(
        { name: 'Atraxa', typeLine: 'Legendary Creature — Phyrexian Angel', rarity: 'mythic' },
        'Pauper Commander'
      ),
      false
    );

    const pdhInvalid99 = makeDeck({
      format: 'Pauper Commander',
      commander: makeDeckCard({
        name: 'Loyal Drake',
        typeLine: 'Creature — Drake',
        rarity: 'uncommon',
        colorIdentity: ['U'],
      }),
      mainboard: [
        makeDeckCard({ name: 'Rhystic Study', typeLine: 'Enchantment', rarity: 'rare', colorIdentity: ['U'], legalities: { paupercommander: 'not_legal' } }),
        makeDeckCard({ name: 'Island', typeLine: 'Basic Land — Island', rarity: 'common', colorIdentity: ['U'], qty: 98 }),
      ],
    });
    const pdhVal = validateDeckRules(pdhInvalid99);
    assert.equal(pdhVal.valid, false);
    assert.ok(pdhVal.errors.some((e) => e.toLowerCase().includes('pauper') || e.toLowerCase().includes('non legal')));

    // Historic Brawl allows Planeswalker commanders
    assert.equal(
      isCardEligibleAsCommander(
        { name: 'Teferi, Hero of Dominaria', typeLine: 'Legendary Planeswalker — Teferi' },
        'Historic Brawl'
      ),
      true
    );

    // Friends profile allows all 4 new formats
    for (const fmt of ['Historic Brawl', 'Duel Commander', 'Pauper Commander', 'Premodern'] as const) {
      assert.equal(ALLOWED_FRIEND_FORMATS.includes(fmt), true, `ALLOWED_FRIEND_FORMATS missing ${fmt}`);
    }
  });
});

describe('29. Phase 2 Security Hardening (Claims, Avatar RE2 Parity, Meta Allowlist, Friend Code & Worker)', () => {
  it('enforces email_verified check in isAdminClaims and port rejection in sanitizeGoogleAvatarUrl', () => {
    assert.equal(isAdminClaims({ admin: true, email_verified: true }), true);
    assert.equal(isAdminClaims({ admin: true, email_verified: false }), false);
    assert.equal(isAdminClaims({ admin: false, email_verified: true }), false);

    assert.equal(
      sanitizeGoogleAvatarUrl('https://lh3.googleusercontent.com/a/ACg8ocTest123=s96-c'),
      'https://lh3.googleusercontent.com/a/ACg8ocTest123=s96-c'
    );
    assert.equal(sanitizeGoogleAvatarUrl('https://lh3.googleusercontent.com:8443/a/foo'), undefined);
    assert.equal(sanitizeGoogleAvatarUrl('https://evil.example/a/foo'), undefined);
  });

  it('strips unexpected nested fields in sanitizeProfileMetaPatch and excludes L from FRIEND_CODE_REGEX', () => {
    const dirtyPatch = {
      displayName: '   ' + 'A'.repeat(120),
      albums: [
        { id: 'alb1', name: 'Trades', color: '#6366f1', injectedEvil: 'drop_me' } as unknown as {
          id: string;
          name: string;
        },
      ],
      deckFolders: [
        { id: 'f1', name: 'EDH', extraKey: 123 } as unknown as { id: string; name: string },
      ],
      priceSettings: {
        priceSource: 'hybrid',
        usdToEurRate: 0.91,
        autoSyncEnabled: true,
        currency: 'EUR',
        sneaky: true,
      } as unknown as Record<string, unknown>,
    };
    const clean = sanitizeProfileMetaPatch(dirtyPatch as never);
    assert.equal((clean.displayName || '').length, 100);
    assert.equal('injectedEvil' in (clean.albums![0] as unknown as Record<string, unknown>), false);
    assert.equal('extraKey' in (clean.deckFolders![0] as unknown as Record<string, unknown>), false);
    assert.equal('sneaky' in (clean.priceSettings as unknown as Record<string, unknown>), false);

    // Friend code regex excludes ambiguous 'L' matching firestore.rules
    assert.equal(FRIEND_CODE_REGEX.test('AV-7K4M-9P2X'), true);
    assert.equal(isValidFriendCode('AV-7K4M-9P2X'), true);
    assert.equal(isValidFriendCode('AV-7K4L-9P2X'), false);

    const rulesSrc = fs.readFileSync(path.resolve('firestore.rules'), 'utf8');
    assert.ok(
      rulesSrc.includes('AV-[A-HJ-KM-NP-Z2-9]{4}-[A-HJ-KM-NP-Z2-9]{4}'),
      'firestore.rules must share the exact L-excluding friend code regex'
    );
  });

  it('verifies Worker AI_PREAUTH_LIMITER config, /__/auth/* error handling, and CORS-safe cache stripping', async () => {
    const wranglerSrc = fs.readFileSync(path.resolve('wrangler.jsonc'), 'utf8');
    assert.ok(wranglerSrc.includes('AI_PREAUTH_LIMITER'), 'wrangler.jsonc must bind AI_PREAUTH_LIMITER');
    assert.ok(wranglerSrc.includes('"REQUIRE_APP_CHECK": "false"'), 'REQUIRE_APP_CHECK must remain opt-in false');

    // /__/auth/* rejects non-GET/HEAD methods with 405
    const badAuthRes = await worker.fetch(
      new Request('https://arcanevault2.arcanevault-app.workers.dev/__/auth/handler', {
        method: 'DELETE',
      }),
      { FIREBASE_PROJECT_ID: 'arcane-vault-prod' },
      { waitUntil: () => {} }
    );
    assert.equal(badAuthRes.status, 405);

    // /api/spellbook/variants strips Access-Control-Allow-Origin from cached entry before putting to Cache API
    const cachedPuts: Array<{ url: string; acao: string | null }> = [];
    const origCaches = (globalThis as Record<string, unknown>).caches;
    const origFetch = globalThis.fetch;
    (globalThis as Record<string, unknown>).caches = {
      default: {
        match: async () => undefined,
        put: async (req: Request, res: Response) => {
          cachedPuts.push({ url: req.url, acao: res.headers.get('Access-Control-Allow-Origin') });
        },
      },
    };
    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ count: 0, results: [] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })) as typeof fetch;

    try {
      const res = await worker.fetch(
        new Request('https://arcanevault2.arcanevault-app.workers.dev/api/spellbook/variants?q=Sol+Ring', {
          headers: { Origin: 'https://arcanevault2.arcanevault-app.workers.dev' },
        }),
        { ALLOWED_ORIGIN: 'https://arcanevault2.arcanevault-app.workers.dev' },
        { waitUntil: (p: Promise<unknown>) => void p }
      );
      assert.equal(res.status, 200);
      assert.equal(res.headers.get('Access-Control-Allow-Origin'), 'https://arcanevault2.arcanevault-app.workers.dev');
      assert.equal(cachedPuts.length, 1);
      assert.equal(cachedPuts[0].acao, null, 'Cached response must NOT persist Access-Control-Allow-Origin');
    } finally {
      (globalThis as Record<string, unknown>).caches = origCaches;
      globalThis.fetch = origFetch;
    }
  });
});

describe('30. Phase 3 Data Sync, Scryfall, Parsers & Trade Match Remediations', () => {
  it('estimates Firestore wire bytes accurately and compacts oversized decks via Pass 6 ultra-slim fallback', () => {
    const bigDeck = makeDeck({
      mainboard: Array.from({ length: 180 }, (_, i) =>
        makeDeckCard({
          id: `big_${i}`,
          name: `Overloaded Card ${i}`,
          oracleText: 'X'.repeat(4500),
          typeLine: 'Legendary Artifact Creature — Construct',
          legalities: { commander: 'legal', modern: 'legal', legacy: 'legal', vintage: 'legal' },
        })
      ),
    });
    const beforeBytes = estimateFirestoreWireBytes(bigDeck);
    assert.ok(beforeBytes > 720 * 1024);
    const compacted = compactDeckForStorage(bigDeck);
    const afterBytes = estimateFirestoreWireBytes(compacted);
    assert.ok(afterBytes < 720 * 1024, `Expected compacted wire bytes < 720 KiB, got ${afterBytes}`);
  });

  it('extracts DFC multi-face colors, reversible_card cmc/oracle_id, and bisects 75-card batches to depth 7', async () => {
    const dfc: ScryfallCard = {
      id: 'dfc-1',
      name: 'Archangel Avacyn // Avacyn, the Purifier',
      set: 'soi',
      set_name: 'Shadows over Innistrad',
      collector_number: '5',
      rarity: 'mythic',
      type_line: 'Legendary Creature — Angel // Legendary Creature — Angel',
      cmc: 5,
      card_faces: [
        { name: 'Archangel Avacyn', colors: ['W'] },
        { name: 'Avacyn, the Purifier', colors: ['R'] },
      ],
    };
    assert.deepEqual(extractScryfallColors(dfc), ['W', 'R']);

    const reversible = {
      id: 'rev-1',
      name: 'Zndrsplt, Eye of Wisdom // Zndrsplt, Eye of Wisdom',
      set: 'sld',
      set_name: 'Secret Lair',
      collector_number: '379',
      rarity: 'rare',
      type_line: 'Legendary Creature — Homunculus',
      layout: 'reversible_card',
      card_faces: [
        { name: 'Zndrsplt, Eye of Wisdom', cmc: 5, oracle_id: 'ora-rev-1', colors: ['U'] },
        { name: 'Zndrsplt, Eye of Wisdom', cmc: 5, oracle_id: 'ora-rev-1', colors: ['U'] },
      ],
    } as unknown as ScryfallCard;
    assert.equal(extractScryfallCmc(reversible), 5);
    assert.equal(extractScryfallOracleId(reversible), 'ora-rev-1');

    // Bisection test: 75 identifiers with 1 bad identifier at index 74 must still recover all 74 valid cards!
    const origFetch = globalThis.fetch;
    globalThis.fetch = (async (_url: RequestInfo | URL, init?: RequestInit) => {
      const parsed = JSON.parse(String(init?.body || '{}')) as { identifiers: Array<{ name?: string }> };
      if (parsed.identifiers.some((id) => id.name === '__BAD_CARD__')) {
        return new Response(JSON.stringify({ object: 'error', status: 400 }), { status: 400 });
      }
      return new Response(
        JSON.stringify({
          data: parsed.identifiers.map((id, idx) => ({
            id: `id-${id.name}-${idx}`,
            name: id.name,
            set: 'lea',
            set_name: 'Alpha',
            collector_number: String(idx + 1),
            rarity: 'common',
            type_line: 'Instant',
            cmc: 1,
          })),
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }) as typeof fetch;

    try {
      const ids = [
        ...Array.from({ length: 74 }, (_, i) => ({ name: `ValidCard_${i}` })),
        { name: '__BAD_CARD__' },
      ];
      const recovered = await resolveScryfallBatch(ids);
      assert.equal(recovered.length, 74, 'Depth-7 bisection must isolate the single bad identifier in a 75-card chunk');
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  it('fixes semicolon unclosed-quote CSV recovery, EX- condition, custom USD rate, multi-word Moxfield tags, and Bidi CSV escaping', () => {
    // 1. Semicolon CSV with unclosed quote + EX- condition + USD price with custom rate 0.80
    const csv = 'Name;Quantity;Condition;Price;Currency\n"Sol Ring;1;EX-;$10.00;USD\nArcane Signet;2;LP+;5.00;EUR';
    const parsed = parseCsvImport(csv, undefined, { usdToEurRate: 0.8 });
    assert.equal(parsed.entries.length, 2);
    assert.equal(parsed.entries[0].condition, 'EX');
    assert.equal(parsed.entries[0].priceEur, 8);
    assert.equal(parsed.entries[1].condition, 'LP');
    assert.equal(parsed.entries[1].priceEur, 5);

    // 2. Moxfield multi-word tags (#Card Draw, #Mass Removal)
    const txt = parseTxtDecklist('1 Rhystic Study (WOT) 25 #Card Draw #Staple');
    assert.equal(txt.length, 1);
    assert.equal(txt[0].name, 'Rhystic Study');
    assert.deepEqual(txt[0].customGroups, ['Card Draw', 'Staple']);

    // 3. Unicode Bidi override escape in CSV export
    const evilCard: CardRecord = {
      id: 'bidi1',
      name: '\u202E=HYPERLINK("https://evil.example")',
      setCode: 'TST',
      foil: false,
      condition: 'NM',
      qty: 1,
      priceEur: 1,
      albumId: 'album_main',
      addedAt: Date.now(),
    };
    const exported = exportCollectionToCsv([evilCard]);
    const secondLine = exported.split('\n')[1] || '';
    assert.ok(
      secondLine.includes(`,"'\u202E=HYPERLINK`),
      `Expected Bidi+formula card name cell to be prefixed with quote, got: ${secondLine}`
    );
  });

  it('prevents cross-printing wishlist price fallback and includes collectorNumber in wishlist fingerprint', () => {
    const myWish: WishlistRecord[] = [
      {
        id: 'w1',
        name: 'Sol Ring',
        setCode: 'LEA',
        collectorNumber: '269',
        foil: false,
        condition: 'NM',
        qty: 1,
        priceEur: 800,
        wishlistId: 'wl1',
        addedAt: Date.now(),
      },
    ];
    // Friend has a cheap Commander precon Sol Ring with priceEur: 0 (non-exact print match!)
    const friendBinder: FriendSharedCard[] = [
      {
        id: 'fc1',
        name: 'Sol Ring',
        setCode: 'CMM',
        collectorNumber: '410',
        foil: false,
        condition: 'NM',
        qty: 1,
        priceEur: 0,
      },
    ];
    const summary = computeFriendTradeMatches({
      friendUid: 'u2',
      friendName: 'Marco',
      myTradeBinder: [],
      myWishlist: myWish,
      friendTradeBinder: friendBinder,
      friendWishlist: null,
    });
    assert.equal(summary.friendHasForMe.length, 1);
    assert.equal(summary.friendHasForMe[0].exactPrintMatch, false);
    assert.equal(
      summary.friendHasForMe[0].priceEur,
      0,
      'Must NOT fall back to €800 Alpha wishlist price for a non-exact CMM printing'
    );

    // Fingerprint must change when collectorNumber changes
    const wlItemA: FriendSharedWishlistItem = {
      id: 'w1',
      name: 'Sol Ring',
      setCode: 'CMM',
      collectorNumber: '410',
      foil: false,
      qty: 1,
      priceEur: 2,
    };
    const wlItemB: FriendSharedWishlistItem = {
      ...wlItemA,
      collectorNumber: '660',
    };
    assert.notEqual(computeWishlistFingerprint([wlItemA]), computeWishlistFingerprint([wlItemB]));
  });
});

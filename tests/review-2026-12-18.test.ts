import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

// @ts-expect-error Worker is plain JS ESM
import worker, { AiQuotaLimiter } from '../proxy/spellbook-worker.js';
import {
  DUEL_COMMANDER_BANNED_AS_COMMANDER,
  computeDeckPlayabilityReport,
  evaluateCommanderBracket,
  getBracketGameChangerLimits,
  getCardLegalityIssues,
  getGameChangerCategory,
  isCardEligibleAsCommander,
  validateDeckRules,
} from '../src/lib/analytics';
import { extractScryfallBackImage, extractScryfallImage, type ScryfallCard } from '../src/lib/scryfall';
import { getCardImageUrl, inferCardStrategicRoles } from '../src/lib/mtgUtils';
import { parseCsvImport, parseTxtDecklist } from '../src/lib/parsers';
import { findVaultSuggestionsForNeed } from '../src/lib/deckSuggestions';
import { extractDeckSynergyProfile } from '../src/lib/deckSynergy';
import { getComboBracketInfo } from '../src/lib/spellbookCombos';
import { computeFriendTradeMatches } from '../src/lib/tradeMatch';
import { getTargetMainboardSize } from '../src/lib/aiDeckWizard';
import { isAdminClaims } from '../src/lib/adminConfig';
import { sanitizeCardForFirestore } from '../src/lib/firestoreVault';
import { computePriceFromSnapshot, sanitizePricesSnapshot } from '../src/lib/priceUtils';
import type { CardRecord, DeckCard, DeckRecord, WishlistRecord } from '../src/types/mtg';
import type { FriendSharedCard } from '../src/types/friends';

function makeDeckCard(overrides: Partial<DeckCard> = {}): DeckCard {
  return {
    id: overrides.id || `c_${Math.random().toString(36).slice(2, 8)}`,
    name: overrides.name || 'Sol Ring',
    qty: overrides.qty ?? 1,
    cmc: overrides.cmc ?? 1,
    typeLine: overrides.typeLine ?? 'Artifact',
    manaCost: overrides.manaCost ?? '{1}',
    colors: overrides.colors ?? [],
    colorIdentity: overrides.colorIdentity ?? [],
    oracleText: overrides.oracleText ?? '',
    priceEur: overrides.priceEur ?? 1,
    legalities: overrides.legalities ?? { commander: 'legal', modern: 'legal', paupercommander: 'legal' },
    ...overrides,
  };
}

function makeDeck(overrides: Partial<DeckRecord> = {}): DeckRecord {
  const now = Date.now();
  return {
    id: overrides.id || 'deck_review_1218',
    name: overrides.name || 'Review Test Deck',
    format: overrides.format || 'Commander',
    commander: overrides.commander ?? null,
    partnerCommander: overrides.partnerCommander ?? null,
    mainboard: overrides.mainboard || [],
    sideboard: overrides.sideboard || [],
    maybeboard: overrides.maybeboard || [],
    customGroups: overrides.customGroups || [],
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

describe('34. Dec 18, 2026 Full Code Review & MTG 2026 Remediations', () => {
  it('P0-1: recreates quota_slots schema on warm AiQuotaLimiter DO after alarm() calls deleteAll()', async () => {
    let tableExists = false;
    const rows = new Map<number, number>();
    let scheduledAlarm: number | null = null;

    const mockSql = {
      exec(query: string, ...params: unknown[]) {
        const q = query.trim().toUpperCase();
        if (q.startsWith('CREATE TABLE')) {
          tableExists = true;
          return { toArray: () => [] };
        }
        if (!tableExists) {
          throw new Error('SQLITE_ERROR: no such table: quota_slots');
        }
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
      waitUntil: (p: Promise<unknown>) => {
        void p;
      },
      storage: {
        sql: mockSql,
        getAlarm: async () => scheduledAlarm,
        setAlarm: async (ts: number) => {
          scheduledAlarm = ts;
        },
        deleteAll: async () => {
          // Real SQLite DO behavior: deleteAll wipes tables AND rows while instance stays warm!
          tableExists = false;
          rows.clear();
          scheduledAlarm = null;
        },
      },
    };

    const limiter = new AiQuotaLimiter(mockCtx, {});
    const now = Date.now();
    const slot = Math.floor(now / 86_400_000);
    const resetMs = (slot + 1) * 86_400_000;

    // 1. Consume -> refund -> alarm wipes SQLite schema
    const c1 = limiter.consumeDailyQuota(slot, 3, resetMs, now);
    assert.equal(c1.allowed, true);
    assert.equal(c1.remaining, 2);
    limiter.refundDailyQuota(slot);
    await limiter.alarm();
    assert.equal(tableExists, false, 'deleteAll must have wiped table schema');

    // 2. Subsequent RPC on SAME warm DO instance must recreate schema cleanly (no SQLITE_ERROR)
    const c2 = limiter.consumeDailyQuota(slot, 3, resetMs, now + 5000);
    assert.equal(c2.allowed, true);
    assert.equal(c2.remaining, 2);
    assert.equal(tableExists, true);
  });

  it('P0-3: supports Scryfall Oct 2026 WebP image_uris (grid/thumb/display/crop/art/jpeg) and WebP fallback URLs', () => {
    const webpOnlyCard: ScryfallCard = {
      id: '11111111-2222-3333-4444-555555555555',
      name: 'WebP Dragon',
      set: 'trk',
      set_name: 'Star Trek',
      collector_number: '1',
      rarity: 'mythic',
      type_line: 'Creature — Dragon',
      cmc: 5,
      image_uris: {
        thumb: 'https://cards.scryfall.io/thumb/front/1/1/dragon.webp',
        grid: 'https://cards.scryfall.io/grid/front/1/1/dragon.webp',
        display: 'https://cards.scryfall.io/display/front/1/1/dragon.webp',
        crop: 'https://cards.scryfall.io/crop/front/1/1/dragon.webp',
        art: 'https://cards.scryfall.io/art/front/1/1/dragon.webp',
        jpeg: 'https://cards.scryfall.io/jpeg/front/1/1/dragon.jpg',
      },
    };

    assert.equal(extractScryfallImage(webpOnlyCard, 'normal'), 'https://cards.scryfall.io/grid/front/1/1/dragon.webp');
    assert.equal(extractScryfallImage(webpOnlyCard, 'small'), 'https://cards.scryfall.io/thumb/front/1/1/dragon.webp');
    assert.equal(extractScryfallImage(webpOnlyCard, 'art_crop'), 'https://cards.scryfall.io/art/front/1/1/dragon.webp');

    const dfcWebp: ScryfallCard = {
      ...webpOnlyCard,
      image_uris: undefined,
      card_faces: [
        { name: 'Front', image_uris: { grid: 'https://cards.scryfall.io/grid/front/a/b/f.webp' } },
        { name: 'Back', image_uris: { grid: 'https://cards.scryfall.io/grid/back/a/b/b.webp' } },
      ],
    };
    assert.equal(extractScryfallImage(dfcWebp, 'normal'), 'https://cards.scryfall.io/grid/front/a/b/f.webp');
    assert.equal(extractScryfallBackImage(dfcWebp), 'https://cards.scryfall.io/grid/back/a/b/b.webp');

    const fallbackUrl = getCardImageUrl({
      name: 'Sol Ring',
      scryfallId: '11111111-2222-3333-4444-555555555555',
    });
    assert.ok(fallbackUrl.includes('version=grid'), `Expected WebP version=grid redirect, got ${fallbackUrl}`);
  });

  it('P0-7: enforces Pauper Commander restricted = Command Zone ONLY (illegal in 99, legal PDH commander incl. reprints & Vehicles)', () => {
    const syrKonrad = makeDeckCard({
      name: 'Syr Konrad, the Grim',
      typeLine: 'Legendary Creature — Human Knight',
      rarity: 'rare', // non-uncommon reprint!
      colorIdentity: ['B'],
      legalities: { paupercommander: 'restricted', commander: 'legal' },
    });
    const pdhVehicle = makeDeckCard({
      name: 'Skysovereign, Uncommon Vessel',
      typeLine: 'Artifact — Vehicle',
      rarity: 'uncommon',
      power: '4',
      toughness: '4',
      colorIdentity: [],
      legalities: { paupercommander: 'restricted' },
    });
    const pdhDeck = makeDeck({
      format: 'Pauper Commander',
      commander: makeDeckCard({
        name: 'Tatyova, Benthic Druid',
        typeLine: 'Legendary Creature — Merfolk Druid',
        rarity: 'uncommon',
        colorIdentity: ['U', 'G', 'B'],
        isCommander: true,
        legalities: { paupercommander: 'restricted' },
      }),
      mainboard: [syrKonrad],
    });

    // Uncommon-only restricted card in the 99 MUST be flagged notLegal
    const issueIn99 = getCardLegalityIssues(syrKonrad, pdhDeck, { isCommanderSlot: false });
    assert.equal(issueIn99.notLegal, true);

    // Same card in Command Zone (even with Rare reprint rarity!) MUST be eligible
    assert.equal(isCardEligibleAsCommander(syrKonrad, 'Pauper Commander', false, false), true);
    assert.equal(isCardEligibleAsCommander(pdhVehicle, 'Pauper Commander', false, false), true);

    // Vault suggestions for PDH must NOT suggest restricted uncommon-only cards into the 99
    const vault: CardRecord[] = [
      {
        id: 'v_uncommon',
        name: 'Syr Konrad, the Grim',
        setCode: 'ELD',
        rarity: 'uncommon',
        typeLine: 'Legendary Creature — Human Knight',
        manaCost: '{3}{B}{B}',
        cmc: 5,
        colors: ['B'],
        colorIdentity: ['B'],
        oracleText: 'Whenever another creature dies, Syr Konrad deals 1 damage to each opponent.',
        foil: false,
        condition: 'NM',
        qty: 1,
        priceEur: 1,
        albumId: 'album_main',
        addedAt: Date.now(),
        legalities: { paupercommander: 'restricted' },
      },
    ];
    const suggestions = findVaultSuggestionsForNeed(pdhDeck, vault, { role: 'core' });
    assert.equal(suggestions.some((s) => s.name === 'Syr Konrad, the Grim'), false);
  });

  it('P0-8 & P1-15: verifies Dec 14, 2026 GC categories, caps, Spellbook 2-card B4+, MLD additions & banned floor', () => {
    assert.equal(getGameChangerCategory('Mana Drain'), 'resource_advantage');
    assert.equal(getGameChangerCategory('Sylvan Primordial'), 'resource_advantage');
    assert.equal(getGameChangerCategory('Ad Nauseam'), 'combo_pieces');
    assert.deepEqual(getBracketGameChangerLimits(3), { maxTotal: 3, maxFastMana: 0 });
    assert.deepEqual(getBracketGameChangerLimits(4), { maxTotal: 6, maxFastMana: 3 });

    // Spellbook 2-card combos (P/S/R) are Bracket 4-5 post Dec 14, 2026
    assert.equal(getComboBracketInfo('S', 2).minBracket, 4);
    assert.equal(getComboBracketInfo('P', 2).minBracket, 4);
    assert.equal(getComboBracketInfo('S', 3).minBracket, 3);

    // Banned card in Commander must NOT be rated casual Bracket 1/2
    const bannedDeck = makeDeck({
      format: 'Commander',
      mainboard: [
        makeDeckCard({ name: 'Black Lotus', cmc: 0, legalities: { commander: 'banned' } }),
      ],
    });
    const bannedReport = evaluateCommanderBracket(bannedDeck);
    assert.equal(bannedReport.hasBannedCards, true);
    assert.equal(bannedReport.bracket, 5);

    // Newly added MLD (Sway of the Stars) forces Bracket 5
    const mldDeck = makeDeck({
      format: 'Commander',
      mainboard: [makeDeckCard({ name: 'Sway of the Stars', cmc: 10, legalities: { commander: 'legal' } })],
    });
    const mldReport = evaluateCommanderBracket(mldDeck);
    assert.ok(mldReport.mldCards.includes('Sway of the Stars'));
    assert.equal(mldReport.bracket, 5);
  });

  it('P1-14 & P1-16: enforces Oathbreaker, Duel Commander Banned-as-Commander, Lutri, Ulalek hybrid, Urborg/Yavimaya, Phyrexian & Room CMC', () => {
    // Oathbreaker: missing Planeswalker MUST fail even if Signature Spell is in partnerCommander
    const brokenOath = makeDeck({
      format: 'Oathbreaker',
      commander: null,
      partnerCommander: makeDeckCard({
        name: 'Brainstorm',
        typeLine: 'Instant',
        colorIdentity: ['U'],
        legalities: { oathbreaker: 'legal' },
      }),
      mainboard: Array.from({ length: 58 }, (_, i) =>
        makeDeckCard({ id: `i_${i}`, name: 'Island', typeLine: 'Basic Land — Island', colorIdentity: ['U'] })
      ),
    });
    assert.equal(validateDeckRules(brokenOath).valid, false);
    assert.equal(getTargetMainboardSize('Oathbreaker', false), 58);

    // Duel Commander: Banned as Commander (Rograkh) fails Command Zone validation even when legalities.duel === 'legal'
    assert.ok(DUEL_COMMANDER_BANNED_AS_COMMANDER.has('rograkh, son of rohgahh'));
    const duelRograkh = makeDeck({
      format: 'Duel Commander',
      commander: makeDeckCard({
        name: 'Rograkh, Son of Rohgahh',
        typeLine: 'Legendary Creature — Kobold Warrior',
        colorIdentity: ['R'],
        isCommander: true,
        legalities: { duel: 'legal' },
      }),
      mainboard: Array.from({ length: 99 }, (_, i) =>
        makeDeckCard({ id: `m_${i}`, name: 'Mountain', typeLine: 'Basic Land — Mountain', colorIdentity: ['R'] })
      ),
    });
    const duelRes = validateDeckRules(duelRograkh);
    assert.equal(duelRes.valid, false);
    assert.ok(duelRes.errors.some((e) => /bandit/i.test(e)));

    // Overlapping hybrid pips (Ulalek) must NOT massively overestimate castability
    const ulalekDeck = makeDeck({
      format: 'Commander',
      mainboard: [
        makeDeckCard({
          id: 'ulalek',
          name: 'Ulalek, Fused Atrocity',
          manaCost: '{C/W}{C/U}{C/B}{C/R}{C/G}',
          cmc: 5,
          typeLine: 'Legendary Creature — Eldrazi',
          colors: [],
          colorIdentity: ['W', 'U', 'B', 'R', 'G'],
        }),
        makeDeckCard({ id: 'w1', name: 'Wastes', typeLine: 'Basic Land', producedMana: ['C'], qty: 15 }),
        makeDeckCard({ id: 'p1', name: 'Plains', typeLine: 'Basic Land — Plains', producedMana: ['W'], qty: 21 }),
        makeDeckCard({ id: 'f1', name: 'Filler', typeLine: 'Artifact', manaCost: '{2}', cmc: 2, qty: 62 }),
      ],
    });
    const ulalekReport = computeDeckPlayabilityReport(ulalekDeck, { onTheDraw: false, includeNonLandRamp: false });
    const ulalekRow = ulalekReport.cardRows.find((r) => r.name === 'Ulalek, Fused Atrocity');
    assert.ok(ulalekRow);
    // True probability requires >=4 Wastes in 12 cards (out of 99) ~= 8.9%; old buggy formula gave 43.5%
    assert.ok(ulalekRow.probOnCurve < 18, `Expected <=18% for Ulalek with 15 Wastes, got ${ulalekRow.probOnCurve}%`);

    // Urborg & Yavimaya produce B / G mana sources; Dismember Phyrexian {B/P} creates 0 mandatory Black pip deficit
    const specialManaDeck = makeDeck({
      format: 'Modern',
      mainboard: [
        makeDeckCard({ id: 'urb', name: 'Urborg, Tomb of Yawgmoth', typeLine: 'Legendary Land', oracleText: 'Each land is a Swamp in addition to its other land types.', producedMana: [] }),
        makeDeckCard({ id: 'yav', name: 'Yavimaya, Cradle of Growth', typeLine: 'Legendary Land', oracleText: 'Each land is a Forest in addition to its other land types.', producedMana: [] }),
        makeDeckCard({ id: 'dis', name: 'Dismember', typeLine: 'Instant', manaCost: '{1}{B/P}{B/P}', cmc: 3, colors: ['B'], qty: 4 }),
        makeDeckCard({ id: 'rm', name: 'Unholy Annex // Ritual Chamber', typeLine: 'Enchantment — Room', layout: 'room', manaCost: '{2}{B} // {3}{B}{B}', cmc: 8 }),
        makeDeckCard({ id: 'mt', name: 'Mountain', typeLine: 'Basic Land — Mountain', producedMana: ['R'], qty: 20 }),
      ],
    });
    const specialReport = computeDeckPlayabilityReport(specialManaDeck);
    assert.ok(specialReport.landSources.B >= 1, 'Urborg must contribute at least 1 Black source');
    assert.ok(specialReport.landSources.G >= 1, 'Yavimaya must contribute at least 1 Green source');
    assert.equal(specialReport.pipCounts.B, 1, 'Dismember Phyrexian pips must not count as mandatory Black pips (only Room min door {2}{B} = 1 B pip)');
    const roomRow = specialReport.cardRows.find((r) => r.name === 'Unholy Annex // Ritual Chamber');
    assert.equal(roomRow?.cmc, 3, 'Room layout effective CMC must use minimum door (3), not sum (8)');
  });

  it('P1-18 & P2: verifies TradeMatch comparator transitivity, ManaBox Binder Name + IT conditions, Synergy fixes & Roles', () => {
    // TradeMatch comparator strict weak ordering on previously cyclic triple (Sol Ring €50, Arcane Signet €10, Sol Ring €2)
    const wishlist: WishlistRecord[] = [
      { id: 'w1', name: 'Sol Ring', qty: 1, priority: 'medium', priceEur: 2, wishlistId: 'wish_main', addedAt: 1 },
      { id: 'w2', name: 'Arcane Signet', qty: 1, priority: 'medium', priceEur: 10, wishlistId: 'wish_main', addedAt: 1 },
    ];
    const binderA: FriendSharedCard[] = [
      { id: 'f1', name: 'Sol Ring', setCode: 'LEA', collectorNumber: '270', qty: 1, foil: false, condition: 'NM', priceEur: 50 },
      { id: 'f2', name: 'Arcane Signet', setCode: 'CMM', collectorNumber: '367', qty: 1, foil: false, condition: 'NM', priceEur: 10 },
      { id: 'f3', name: 'Sol Ring', setCode: 'CMM', collectorNumber: '410', qty: 1, foil: false, condition: 'NM', priceEur: 2 },
    ];
    const res1 = computeFriendTradeMatches({ friendUid: 'u2', friendName: 'Bob', myTradeBinder: [], myWishlist: wishlist, friendTradeBinder: binderA, friendWishlist: [] });
    const res2 = computeFriendTradeMatches({ friendUid: 'u2', friendName: 'Bob', myTradeBinder: [], myWishlist: wishlist, friendTradeBinder: [...binderA].reverse(), friendWishlist: [] });
    assert.deepEqual(
      res1.friendHasForMe.map((m) => `${m.normalizedName}:${m.priceEur}`),
      res2.friendHasForMe.map((m) => `${m.normalizedName}:${m.priceEur}`),
      'computeFriendTradeMatches ordering must be permutation-invariant (transitive strict weak ordering)'
    );
    assert.equal(res1.friendHasForMe.find((m) => m.normalizedName === 'sol ring')?.priceEur, 2);
    assert.equal(res1.totalValueFriendHasEur, 12);

    // ManaBox "Binder Name" + Italian Cardmarket conditions + currency token price parsing + usd_etched fallback
    const csv = 'Name,Quantity,Binder Name,Condition,Price\nSol Ring,1,Trade Binder,Ottimo,EUR 1.50\nArcane Signet,2,Main,Giocato,USD 0.80\n';
    const parsedCsv = parseCsvImport(csv);
    assert.equal(parsedCsv.entries[0].albumName, 'Trade Binder');
    assert.equal(parsedCsv.entries[0].condition, 'LP');
    assert.equal(parsedCsv.entries[1].condition, 'HP');
    assert.equal(sanitizePricesSnapshot({ eur: 'EUR 12.50', usd: 'US$ 10.00' })?.eur, 12.5);
    assert.equal(
      computePriceFromSnapshot({ usd_etched: '10.00' } as never, true, { priceSource: 'cardmarket_live', usdToEurRate: 0.9, autoSyncEnabled: true, currency: 'EUR' }),
      9
    );

    // Archidekt #tag + [Category] without swallowing bracket
    const parsedTxt = parseTxtDecklist('1 Sol Ring (CMM) 410 #Ramp [Commander]');
    assert.equal(parsedTxt[0].zone, 'commander');
    assert.ok(parsedTxt[0].customGroups?.includes('Ramp'));
    assert.equal(parsedTxt[0].customGroups?.some((g) => g.includes('[')), false);

    // Synergy: Theros God not falsely tagged Enchantress; Locust God not falsely tagged Tribale God
    const locustDeck = makeDeck({
      commander: makeDeckCard({
        name: 'The Locust God',
        typeLine: 'Legendary Creature — God',
        oracleText: 'Flying. Whenever you draw a card, create a 1/1 Insect token. When The Locust God dies, return it to hand.',
        colorIdentity: ['U', 'R'],
      }),
      mainboard: [makeDeckCard({ name: 'Brainstorm', typeLine: 'Instant', oracleText: 'Draw three cards.' })],
    });
    const syn = extractDeckSynergyProfile(locustDeck);
    assert.equal(syn.primaryTribes.includes('God'), false, 'The Locust God must not be tagged Tribale God');

    // Strategic roles: Wild Growth (ramp), Oubliette (removal, not protection), Blasphemous Edict (wipe)
    assert.ok(inferCardStrategicRoles({ name: 'Wild Growth', typeLine: 'Enchantment — Aura', cmc: 1, oracleText: 'Whenever enchanted land is tapped for mana, its controller adds an additional {G}.' }).includes('ramp'));
    const oubRoles = inferCardStrategicRoles({ name: 'Oubliette', typeLine: 'Enchantment', cmc: 3, oracleText: 'When Oubliette enters, target creature phases out until Oubliette leaves the battlefield.' });
    assert.ok(oubRoles.includes('removal'));
    assert.equal(oubRoles.includes('protection'), false);
    assert.ok(inferCardStrategicRoles({ name: 'Blasphemous Edict', typeLine: 'Sorcery', cmc: 5, oracleText: 'Each player sacrifices thirteen creatures.' }).includes('wipe'));
  });

  it('P1-1..P1-10: verifies Worker security headers, /sitemap-1.0.xml 410, non-refund after HTTP 200 incomplete burn, rules/wrangler/CI invariants', async () => {
    // 1. /sitemap-1.0.xml returns 410 Gone with full security headers
    const smRes = await worker.fetch(new Request('https://arcanevault2.arcanevault-app.workers.dev/sitemap-1.0.xml'), {});
    assert.equal(smRes.status, 410);
    assert.ok(smRes.headers.get('X-Robots-Tag')?.includes('noindex'));

    // 2. HTTP 200 Gemini incomplete token burn does NOT refund daily quota (closes refund abuse)
    const origFetch = globalThis.fetch;
    let refunded = false;
    let consumed = 0;
    const mockDoStub = {
      consumeDailyQuota: () => {
        consumed++;
        return { allowed: true, remaining: 29, retryAfterSec: 3600 };
      },
      refundDailyQuota: () => {
        refunded = true;
      },
    };
    globalThis.fetch = (async () =>
      new Response(
        JSON.stringify({
          id: 'int_1',
          status: 'incomplete',
          outputs: [{ type: 'text', text: '{"partial":' }],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )) as typeof fetch;
    try {
      const res = await worker.fetch(
        new Request('https://arcanevault2.arcanevault-app.workers.dev/api/ai/deck-followup', {
          method: 'POST',
          headers: {
            Origin: 'https://arcanevault2.arcanevault-app.workers.dev',
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            question: 'Come miglioro il ramp?',
            deck: { name: 'Test', format: 'Commander', cards: ['1x Sol Ring'] },
          }),
        }),
        {
          ALLOW_UNAUTHENTICATED_AI: 'true',
          ALLOWED_ORIGINS: 'https://arcanevault2.arcanevault-app.workers.dev',
          GEMINI_API_KEY: 'test-key',
          AI_QUOTA_DO: {
            idFromName: () => 'id',
            get: () => mockDoStub,
          },
        }
      );
      assert.ok(res.status >= 500);
      assert.equal(consumed, 1);
      assert.equal(refunded, false, 'Post-200 incomplete token burn must NOT refund daily AI quota');
      assert.ok(res.headers.get('Strict-Transport-Security')?.includes('max-age='));
      assert.equal(res.headers.get('X-Content-Type-Options'), 'nosniff');
    } finally {
      globalThis.fetch = origFetch;
    }

    // 3. Static security/config invariants
    const root = process.cwd();
    const rules = fs.readFileSync(path.join(root, 'firestore.rules'), 'utf8');
    const wrangler = fs.readFileSync(path.join(root, 'wrangler.jsonc'), 'utf8');
    const headers = fs.readFileSync(path.join(root, 'public', '_headers'), 'utf8');
    const ci = fs.readFileSync(path.join(root, '.github', 'workflows', 'ci.yml'), 'utf8');
    const sw = fs.readFileSync(path.join(root, 'public', 'sw.js'), 'utf8');

    assert.ok(wrangler.includes('"redact_query_string": true'));
    assert.ok(headers.includes('https://arcane-vault-prod.firebaseapp.com'));
    assert.equal(headers.includes('https://*.firebaseapp.com'), false);
    assert.ok(ci.includes('contents: read'));
    assert.equal(sw.includes('cache.addAll('), false, 'SW must validate each precached asset instead of atomic cache.addAll');
    assert.ok(rules.includes("'gameEpoch'"));
    assert.ok(rules.includes("'commanderTaxB'"));
    assert.ok(rules.includes("'layout'"));
    assert.ok(rules.includes("Utente eliminato"));
    assert.ok(rules.includes('8640000000000000'));
    assert.equal(isAdminClaims({ admin: true }), false);
    assert.equal(isAdminClaims({ admin: true, email_verified: true }), true);

    // 4. Card layout preserved in sanitizeCardForFirestore
    const sanitized = sanitizeCardForFirestore({
      id: 'card_room',
      name: 'Unholy Annex // Ritual Chamber',
      setCode: 'DSK',
      layout: 'room',
      foil: false,
      condition: 'NM',
      qty: 1,
      priceEur: 4,
      albumId: 'album_main',
      addedAt: Date.now(),
    });
    assert.equal(sanitized.layout, 'room');
  });
});

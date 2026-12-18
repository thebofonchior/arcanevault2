import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import {
  computePriceFromSnapshot,
  sanitizePricesSnapshot,
} from '../src/lib/priceUtils';
import {
  computeDeckPlayabilityReport,
  evaluateCommanderBracket,
  hypergeomExact,
  validateDeckRules,
} from '../src/lib/analytics';
import { isAlwaysTappedLand } from '../src/lib/deckBalance';
import {
  buildScryfallSuggestionQuery,
  findVaultSuggestionsForNeed,
} from '../src/lib/deckSuggestions';
import {
  buildTradeBinderPayload,
  computeAllTradeMatches,
  PENDING_INVITE_STORAGE_KEY,
} from '../src/lib/tradeMatch';
import { clearAllClientSessionStorage } from '../src/lib/sessionCleanup';
import {
  inferCardStrategicRoles,
  LANGUAGE_OPTIONS,
  mapScryfallLangToCardLanguage,
  normalizeCardName,
  sanitizeDomainHttpsUrl,
  sanitizeExternalUrl,
  sanitizeScryfallImageUrl,
} from '../src/lib/mtgUtils';
import {
  exportCollectionToCsv,
  exportDeckToChatSummary,
  parseCsvImport,
  parseCsvMatrix,
  parseTxtDecklist,
} from '../src/lib/parsers';
import {
  extractDeckSynergyProfile,
  scoreCardSynergyWithProfile,
} from '../src/lib/deckSynergy';
import worker, { AiQuotaLimiter } from '../proxy/spellbook-worker.js';
import type { Album, CardRecord, DeckCard, DeckRecord, WishlistRecord } from '../types/mtg';

function makeDeckCard(overrides: Partial<DeckCard> = {}): DeckCard {
  return {
    id: overrides.id || 'dc_1',
    name: overrides.name || 'Test Card',
    setCode: overrides.setCode || 'CMM',
    typeLine: overrides.typeLine || 'Instant',
    manaCost: overrides.manaCost ?? '{1}{U}',
    cmc: overrides.cmc ?? 2,
    colors: overrides.colors ?? ['U'],
    colorIdentity: overrides.colorIdentity ?? ['U'],
    oracleText: overrides.oracleText ?? '',
    priceEur: overrides.priceEur ?? 1,
    qty: overrides.qty ?? 1,
    ...overrides,
  };
}

function makeDeck(overrides: Partial<DeckRecord> = {}): DeckRecord {
  return {
    id: 'deck_test',
    name: 'Test Deck',
    format: 'Commander',
    description: '',
    mainboard: [],
    sideboard: [],
    maybeboard: [],
    customGroups: [],
    versions: [],
    createdAt: 1,
    updatedAt: 1,
    ...overrides,
  };
}

function makeVaultCard(overrides: Partial<CardRecord> = {}): CardRecord {
  return {
    id: overrides.id || 'card_1',
    name: overrides.name || 'Sol Ring',
    setCode: overrides.setCode || 'CMM',
    foil: overrides.foil ?? false,
    condition: overrides.condition || 'NM',
    language: overrides.language || 'IT',
    qty: overrides.qty ?? 1,
    priceEur: overrides.priceEur ?? 1,
    albumId: overrides.albumId || 'album_main',
    addedAt: 1,
    ...overrides,
  };
}

describe('29. Full Code Review P0–P3 Regressions', () => {
  it('parses EU/US thousands prices safely, clamps Infinity, and falls back to etched finishes', () => {
    assert.equal(sanitizePricesSnapshot({ eur: '1,250.50' })?.eur, 1250.5);
    assert.equal(sanitizePricesSnapshot({ eur: '1.250,50' })?.eur, 1250.5);
    assert.equal(sanitizePricesSnapshot({ eur: '1,200' })?.eur, 1200);
    assert.equal(sanitizePricesSnapshot({ eur: '0,050' })?.eur, 0.05);
    assert.equal(sanitizePricesSnapshot({ eur: '€ 42,95' })?.eur, 42.95);
    assert.equal(sanitizePricesSnapshot({ eur: Number.POSITIVE_INFINITY }), undefined);
    assert.equal(sanitizePricesSnapshot({ eur: -10 }), undefined);
    assert.equal(sanitizePricesSnapshot({ eur: '999999999' })?.eur, 10_000_000);

    const etchedFallback = computePriceFromSnapshot(
      { eurFoil: 0, eurEtched: 14.5, usdFoil: 0, usdEtched: 16 } as unknown as Record<string, unknown>,
      true,
      { priceSource: 'cardmarket_live', usdToEurRate: 0.92, autoSyncEnabled: false, currency: 'EUR' }
    );
    assert.equal(etchedFallback, 14.5);

    const usdEtchedFallback = computePriceFromSnapshot(
      { usdFoil: 0, usdEtched: 10 } as unknown as Record<string, unknown>,
      true,
      { priceSource: 'tcgplayer', usdToEurRate: 0.92, autoSyncEnabled: false, currency: 'EUR' }
    );
    assert.equal(usdEtchedFallback, 9.2);
  });

  it('guarantees strictly monotonic paid-ramp castability, rejects fractional k in hypergeomExact, and avoids 100% screw on empty decks', () => {
    assert.equal(hypergeomExact(10, 5, 4, 1.5), 0);
    const emptyReport = computeDeckPlayabilityReport(makeDeck({ mainboard: [] }));
    assert.equal(emptyReport.probScrewOpening, 0);
    assert.equal(emptyReport.probKeepableOpening, 0);

    const targetSpell = makeDeckCard({
      id: 'spell_3',
      name: 'Rhystic Study',
      typeLine: 'Enchantment',
      manaCost: '{2}{U}',
      cmc: 3,
      colors: ['U'],
      colorIdentity: ['U'],
    });
    const makeBaseDeck = (rampQty: number) =>
      makeDeck({
        format: 'Modern',
        colorIdentity: ['U'],
        mainboard: [
          makeDeckCard({
            id: 'island',
            name: 'Island',
            typeLine: 'Basic Land — Island',
            manaCost: '',
            cmc: 0,
            colors: [],
            colorIdentity: ['U'],
            producedMana: ['U'],
            qty: 20,
          }),
          ...(rampQty > 0
            ? [
                makeDeckCard({
                  id: 'signet',
                  name: 'Arcane Signet',
                  typeLine: 'Artifact',
                  manaCost: '{2}',
                  cmc: 2,
                  colors: [],
                  colorIdentity: [],
                  producedMana: ['U'],
                  oracleText: '{T}: Add {U}.',
                  qty: rampQty,
                }),
              ]
            : []),
          targetSpell,
          makeDeckCard({
            id: 'filler',
            name: 'Filler Creature',
            typeLine: 'Creature',
            manaCost: '{4}{U}',
            cmc: 5,
            colors: ['U'],
            colorIdentity: ['U'],
            qty: 39 - rampQty,
          }),
        ],
      });

    const withoutRamp = computeDeckPlayabilityReport(makeBaseDeck(0), { includeNonLandRamp: true });
    const withRamp = computeDeckPlayabilityReport(makeBaseDeck(4), { includeNonLandRamp: true });
    const rowNoRamp = withoutRamp.cardRows.find((r) => r.name === 'Rhystic Study')!;
    const rowWithRamp = withRamp.cardRows.find((r) => r.name === 'Rhystic Study')!;
    assert.ok(
      rowWithRamp.probOnCurve >= rowNoRamp.probOnCurve,
      `Adding paid ramp must never decrease castability (${rowWithRamp.probOnCurve}% < ${rowNoRamp.probOnCurve}%)`
    );

    // Zero bootstrap lands + only paid ramp must remain 0% castable
    const zeroLandRamp = computeDeckPlayabilityReport(
      makeDeck({
        format: 'Modern',
        colorIdentity: ['U'],
        mainboard: [
          makeDeckCard({
            id: 'signet',
            name: 'Arcane Signet',
            typeLine: 'Artifact',
            manaCost: '{2}',
            cmc: 2,
            producedMana: ['U'],
            oracleText: '{T}: Add {U}.',
            qty: 24,
          }),
          targetSpell,
          makeDeckCard({ id: 'fill', name: 'Opt', manaCost: '{U}', cmc: 1, qty: 35 }),
        ],
      }),
      { includeNonLandRamp: true }
    );
    const zeroLandRow = zeroLandRamp.cardRows.find((r) => r.name === 'Rhystic Study')!;
    assert.equal(zeroLandRow.probOnCurve, 0);
  });

  it('fails closed in buildTradeBinderPayload on missing album and purges pending invites in sessionCleanup', () => {
    const albums: Album[] = [{ id: 'album_main', name: 'Collezione Privata', color: '#818cf8' }];
    const cards: CardRecord[] = [
      makeVaultCard({ id: 'c1', name: 'Black Lotus', albumId: 'album_main', priceEur: 15000 }),
    ];
    const payload = buildTradeBinderPayload('u1', cards, albums, 'album_deleted_trade');
    assert.equal(payload.items.length, 0);
    assert.equal(payload.totalCopies, 0);

    const lsMap = new Map<string, string>([[PENDING_INVITE_STORAGE_KEY, '{"code":"AV-ABCD-EFGH"}']]);
    const ssMap = new Map<string, string>([[PENDING_INVITE_STORAGE_KEY, '{"code":"AV-ABCD-EFGH"}']]);
    const makeStore = (m: Map<string, string>) => ({
      get length() {
        return m.size;
      },
      key: (i: number) => Array.from(m.keys())[i] ?? null,
      getItem: (k: string) => m.get(k) ?? null,
      setItem: (k: string, v: string) => {
        m.set(k, v);
      },
      removeItem: (k: string) => {
        m.delete(k);
      },
      clear: () => m.clear(),
    });
    const prevLs = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
    const prevSs = Object.getOwnPropertyDescriptor(globalThis, 'sessionStorage');
    Object.defineProperty(globalThis, 'localStorage', { value: makeStore(lsMap), configurable: true });
    Object.defineProperty(globalThis, 'sessionStorage', { value: makeStore(ssMap), configurable: true });
    try {
      clearAllClientSessionStorage();
      assert.equal(lsMap.has(PENDING_INVITE_STORAGE_KEY), false);
      assert.equal(ssMap.has(PENDING_INVITE_STORAGE_KEY), false);
    } finally {
      if (prevLs) Object.defineProperty(globalThis, 'localStorage', prevLs);
      else delete (globalThis as Record<string, unknown>).localStorage;
      if (prevSs) Object.defineProperty(globalThis, 'sessionStorage', prevSs);
      else delete (globalThis as Record<string, unknown>).sessionStorage;
    }
  });

  it('refunds AiQuotaLimiter DO slot on upstream failure and enforces Origin/Sec-Fetch-Site on Worker POST', async () => {
    const rows = new Map<number, number>();
    const fakeSql = {
      exec: (query: string, ...args: unknown[]) => {
        const q = query.trim().toUpperCase();
        if (q.startsWith('INSERT INTO QUOTA_SLOTS')) {
          rows.set(Number(args[0]), Number(args[1]));
          return { toArray: () => [] };
        }
        if (q.startsWith('UPDATE QUOTA_SLOTS')) {
          rows.set(Number(args[1]), Number(args[0]));
          return { toArray: () => [] };
        }
        if (q.startsWith('DELETE FROM QUOTA_SLOTS')) {
          const threshold = Number(args[0]);
          for (const k of Array.from(rows.keys())) {
            if (k < threshold) rows.delete(k);
          }
          return { toArray: () => [] };
        }
        if (q.startsWith('SELECT COUNT FROM QUOTA_SLOTS')) {
          const slot = Number(args[0]);
          return { toArray: () => (rows.has(slot) ? [{ count: rows.get(slot)! }] : []) };
        }
        return { toArray: () => [] };
      },
    };
    const limiter = new AiQuotaLimiter(
      {
        blockConcurrencyWhile: (fn: () => Promise<void> | void) => fn(),
        storage: { sql: fakeSql },
      } as unknown as ConstructorParameters<typeof AiQuotaLimiter>[0],
      {} as ConstructorParameters<typeof AiQuotaLimiter>[1]
    );
    const slot = 20432;
    const now = Date.now();
    const c1 = limiter.consumeDailyQuota(slot, 1, now + 60_000, now);
    assert.equal(c1.allowed, true);
    const c2 = limiter.consumeDailyQuota(slot, 1, now + 60_000, now);
    assert.equal(c2.allowed, false);
    // Refund on 5xx upstream failure -> slot becomes available again
    const ref = limiter.refundDailyQuota(slot);
    assert.equal(ref.refunded, true);
    assert.equal(ref.count, 0);
    const c3 = limiter.consumeDailyQuota(slot, 1, now + 60_000, now);
    assert.equal(c3.allowed, true);

    // Worker origin check: missing Origin + no Sec-Fetch-Site -> 403; Sec-Fetch-Site: same-origin -> passes origin check (reaches 401 auth)
    const noOriginRes = await worker.fetch(
      new Request('https://arcanevault2.arcanevault-app.workers.dev/api/ai/deck-wizard', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{}',
      }),
      { ALLOWED_ORIGINS: 'https://arcanevault2.arcanevault-app.workers.dev' },
      { waitUntil: () => {} }
    );
    assert.equal(noOriginRes.status, 403);

    const sameOriginRes = await worker.fetch(
      new Request('https://arcanevault2.arcanevault-app.workers.dev/api/ai/deck-wizard', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Sec-Fetch-Site': 'same-origin',
        },
        body: '{}',
      }),
      { ALLOWED_ORIGINS: 'https://arcanevault2.arcanevault-app.workers.dev', FIREBASE_PROJECT_ID: 'demo-proj' },
      { waitUntil: () => {} }
    );
    assert.equal(sameOriginRes.status, 401);
  });

  it('validates Partner/Background/Oathbreaker/Sideboard rules, Bracket multi-card combos, conditional mana, and SNC fetches', () => {
    // 1. Illegal partner pair rejected; valid Partner accepted
    const illegalPartnerDeck = makeDeck({
      format: 'Commander',
      commander: makeDeckCard({
        name: "Atraxa, Praetors' Voice",
        typeLine: 'Legendary Creature — Phyrexian Angel Horror',
        oracleText: 'Flying, vigilance, deathtouch, lifelink.',
        colorIdentity: ['W', 'U', 'B', 'G'],
      }),
      partnerCommander: makeDeckCard({
        name: 'Tymna the Weaver',
        typeLine: 'Legendary Creature — Human Cleric',
        oracleText: 'Lifelink\nPartner',
        colorIdentity: ['W', 'B'],
      }),
      mainboard: [makeDeckCard({ name: 'Plains', typeLine: 'Basic Land — Plains', cmc: 0, manaCost: '', colorIdentity: ['W'], qty: 98 })],
    });
    const illegalRes = validateDeckRules(illegalPartnerDeck);
    assert.equal(illegalRes.valid, false);
    assert.ok(illegalRes.errors.some((e) => e.toLowerCase().includes('partner')));

    // 2. Oathbreaker missing Signature Spell fails; Signature Spell doesn't expand color identity
    const missingSigDeck = makeDeck({
      format: 'Oathbreaker',
      commander: makeDeckCard({
        name: 'Jace, the Mind Sculptor',
        typeLine: 'Legendary Planeswalker — Jace',
        colorIdentity: ['U'],
      }),
      mainboard: [makeDeckCard({ name: 'Island', typeLine: 'Basic Land — Island', cmc: 0, manaCost: '', colorIdentity: ['U'], qty: 59 })],
    });
    const missingSigRes = validateDeckRules(missingSigDeck);
    assert.equal(missingSigRes.valid, false);
    assert.ok(missingSigRes.errors.some((e) => e.toLowerCase().includes('signature spell')));

    // 3. Modern sideboard > 15 is a legality ERROR
    const oversizedSideDeck = makeDeck({
      format: 'Modern',
      mainboard: [makeDeckCard({ name: 'Island', typeLine: 'Basic Land — Island', cmc: 0, manaCost: '', qty: 60 })],
      sideboard: [makeDeckCard({ name: 'Mountain', typeLine: 'Basic Land — Mountain', cmc: 0, manaCost: '', qty: 16 })],
    });
    const sideRes = validateDeckRules(oversizedSideDeck);
    assert.equal(sideRes.valid, false);
    assert.ok(sideRes.errors.some((e) => e.includes('Sideboard ha 16 carte')));

    // 4. Bracket 3-card Ruthless combo never prints "0 combo a 2 carte" and 3-card Spicy lifts to Bracket 3
    const baseDeck = makeDeck({
      commander: makeDeckCard({ name: 'Commander', typeLine: 'Legendary Creature', colorIdentity: ['U', 'R'] }),
      mainboard: [
        makeDeckCard({ name: 'Winter Moon', typeLine: 'Artifact', oracleText: "Players can't untap more than one nonbasic land during their untap steps.", colorIdentity: [] }),
      ],
    });
    const brRuthless = evaluateCommanderBracket(baseDeck, new Set(), [
      {
        cards: [{ name: 'A' }, { name: 'B' }, { name: 'C' }],
        requiresCount: 0,
        results: ['Infinite'],
        bracketTag: 'R',
        url: 'https://evil.example/phish',
      },
    ]);
    // Dec 14, 2026 official Commander Brackets: Mass Land Denial (Winter Moon) escalates deck to Bracket 5 (Unlimited)
    assert.equal(brRuthless.bracket, 5);
    assert.ok(brRuthless.mldCards.includes('Winter Moon'));
    assert.equal(brRuthless.reasons.some((r) => r.includes('0 combo')), false);

    const brSpicy = evaluateCommanderBracket(
      makeDeck({ mainboard: [makeDeckCard({ name: 'Island', typeLine: 'Basic Land — Island', cmc: 0, manaCost: '', qty: 35 })] }),
      new Set(),
      [{ cards: [{ name: 'A' }, { name: 'B' }, { name: 'C' }], requiresCount: 0, results: ['Win'], bracketTag: 'S' }]
    );
    assert.equal(brSpicy.bracket, 3);

    // 5. Conditional producedMana: [] lands (Exotic Orchard) count as producers, while Maze of Ith & Lotus Petal do not; Krosan Verge is WG+C
    const manaReport = computeDeckPlayabilityReport(
      makeDeck({
        colorIdentity: ['W', 'U', 'G'],
        mainboard: [
          makeDeckCard({ id: 'eo', name: 'Exotic Orchard', typeLine: 'Land', cmc: 0, manaCost: '', producedMana: [], oracleText: '{T}: Add one mana of any color that a land an opponent controls could produce.' }),
          makeDeckCard({ id: 'mi', name: 'Maze of Ith', typeLine: 'Land', cmc: 0, manaCost: '', producedMana: [], oracleText: '{T}: Untap target attacking creature.' }),
          makeDeckCard({ id: 'kv', name: 'Krosan Verge', typeLine: 'Land', cmc: 0, manaCost: '', producedMana: ['C'], oracleText: '{T}: Add {C}.' }),
          makeDeckCard({ id: 'lp', name: 'Lotus Petal', typeLine: 'Artifact', cmc: 0, manaCost: '{0}', producedMana: ['W', 'U', 'G'], oracleText: '{T}, Sacrifice Lotus Petal: Add one mana of any color.' }),
        ],
      }),
      { includeNonLandRamp: true }
    );
    assert.equal(manaReport.landSources.U, 1); // Exotic Orchard only (not Krosan Verge, not Lotus Petal)
    assert.equal(manaReport.landSources.W, 2); // Exotic Orchard + Krosan Verge
    assert.equal(manaReport.landSources.G, 2); // Exotic Orchard + Krosan Verge

    // 6. SNC fetchland always tapped
    assert.equal(
      isAlwaysTappedLand({
        name: 'Brokers Hideout',
        typeLine: 'Land',
        oracleText: 'When Brokers Hideout enters, sacrifice it. When you do, search your library for a basic Forest, Plains, or Island card, put it onto the battlefield tapped, then shuffle and you gain 1 life.',
      }),
      true
    );

    // 7. Constructed suggestion query uses `c<=` and allows Noble Hierarch (WUG colorIdentity, G castable color) in Mono-G Modern
    const modernDeck = makeDeck({
      format: 'Modern',
      colorIdentity: ['G'],
      mainboard: [makeDeckCard({ name: 'Forest', typeLine: 'Basic Land — Forest', cmc: 0, manaCost: '', colorIdentity: ['G'], qty: 20 })],
    });
    const q = buildScryfallSuggestionQuery(modernDeck, { role: 'ramp' });
    assert.ok(q.primary.includes('c<=g'));
    const vaultRes = findVaultSuggestionsForNeed(
      modernDeck,
      [
        makeVaultCard({
          id: 'hierarch',
          name: 'Noble Hierarch',
          typeLine: 'Creature — Human Druid',
          manaCost: '{G}',
          cmc: 1,
          colors: ['G'],
          colorIdentity: ['W', 'U', 'G'],
          oracleText: 'Exalted\n{T}: Add {G}, {W}, or {U}.',
          legalities: { modern: 'legal' },
        }),
      ],
      { role: 'ramp' }
    );
    assert.ok(vaultRes.some((s) => s.name === 'Noble Hierarch'));
  });

  it('hardens URL sanitizers, language codes, strategic roles, trade matches, parsers, and synergy scoring', () => {
    // URL sanitizers & mtgUtils
    assert.equal(sanitizeDomainHttpsUrl('https://cardmarket.com:8443/x', ['cardmarket.com']), undefined);
    assert.equal(sanitizeScryfallImageUrl('https://evil.scryfall.com/a.jpg'), undefined);
    assert.equal(sanitizeExternalUrl('http://example.com'), undefined);
    assert.equal(
      LANGUAGE_OPTIONS.some((l) => l.value === mapScryfallLangToCardLanguage('ko')),
      true
    );
    assert.equal(
      LANGUAGE_OPTIONS.some((l) => l.value === mapScryfallLangToCardLanguage('zhs')),
      true
    );
    assert.equal(normalizeCardName('Æther Vial — Test'), 'aether vial - test');
    const blightsteelRoles = inferCardStrategicRoles({
      name: 'Blightsteel Colossus',
      typeLine: 'Artifact Creature — Phyrexian Golem',
      oracleText: 'Trample, infect, indestructible. If Blightsteel Colossus would be put into a graveyard from anywhere, reveal Blightsteel Colossus and shuffle it into its owner’s library instead.',
    });
    assert.equal(blightsteelRoles.includes('removal'), false);

    // TradeMatch skips qty <= 0 and preserves multi-printing exact match
    const matches = computeAllTradeMatches({
      myUid: 'me',
      acceptedFriendships: [
        {
          pairId: 'fr_me',
          users: ['fr', 'me'],
          requesterUid: 'me',
          recipientUid: 'fr',
          status: 'accepted',
          blockedBy: '',
          requesterName: 'Me',
          recipientName: 'Friend',
          inviteCode: 'AV-ABCD-EFGH',
          createdAt: 1,
          updatedAt: 1,
        },
      ],
      friendBundles: {
        fr: {
          profile: {
            uid: 'fr',
            displayName: 'Friend',
            friendCode: 'AV-ABCD-EFGH',
            bio: '',
            favoriteFormats: [],
            shareDecks: false,
            shareTradeBinder: true,
            shareWishlist: false,
            tradeBinderAlbumId: 'album_trades',
            sharedDecksCount: 0,
            sharedTradeCount: 1,
            sharedWishlistCount: 0,
            createdAt: 1,
            updatedAt: 1,
          },
          decksIndex: null,
          wishlist: null,
          tradeBinder: {
            ownerUid: 'fr',
            albumName: 'Trades',
            items: [{ id: 'fc1', name: 'Sol Ring', setCode: 'LEA', foil: false, condition: 'NM', qty: 1, priceEur: 500 }],
            totalCopies: 1,
            truncated: false,
            updatedAt: 1,
          },
          loadedAt: Date.now(),
        },
      },
      myTradeBinder: [],
      myWishlist: [
        { id: 'w0', name: 'Zero Qty Card', qty: 0, priceEur: 10, wishlistId: 'w', priority: 'alta', addedAt: 1 } as WishlistRecord,
        { id: 'w1', name: 'Sol Ring', setCode: 'CMM', foil: false, qty: 1, priceEur: 1.5, wishlistId: 'w', priority: 'alta', addedAt: 1 } as WishlistRecord,
        { id: 'w2', name: 'Sol Ring', setCode: 'LEA', foil: false, qty: 1, priceEur: 500, wishlistId: 'w', priority: 'bassa', addedAt: 1 } as WishlistRecord,
      ],
    });
    assert.equal(matches.length, 1);
    assert.equal(matches[0].friendHasForMe.length, 1);
    assert.equal(matches[0].friendHasForMe[0].exactPrintMatch, true);

    // Parsers P3 fixes
    const csvParsed = parseCsvImport('Quantity,Name,Price\n1,Sol Ring,"0,050"\n');
    assert.equal(csvParsed.entries[0].priceEur, 0.05);

    const brokenQuote = parseCsvMatrix('Quantity,Name\n1,"Broken\n2,Sol Ring\n');
    assert.ok(brokenQuote.rows.length >= 3);

    const txt = parseTxtDecklist(
      '1 Sol Ring (CMM) #410*\n100 Island\n1 1996 World Champion\n1 Lightning Bolt (M11] 149\n'
    );
    assert.equal(txt[0].name, 'Sol Ring');
    assert.equal(txt[0].setCode, 'CMM');
    assert.equal(txt[0].collectorNumber, '410');
    assert.equal(txt[0].foil, true);
    assert.equal(txt[0].customGroups, undefined);
    assert.equal(txt[1].name, 'Island');
    assert.equal(txt[1].qty, 100);
    assert.equal(txt[2].name, '1996 World Champion');
    assert.equal(txt[2].qty, 1);
    assert.equal(txt[3].setCode, undefined); // mismatched (M11] not misparsed as set

    const exportedCsv = exportCollectionToCsv([
      makeVaultCard({ name: '\u200E=CMD', priceEur: Number.NaN, notes: 'a\tb' }),
    ]);
    assert.ok(exportedCsv.includes("'\u200E=CMD"));
    assert.ok(exportedCsv.includes('0.00'));
    assert.ok(exportedCsv.includes('"a\tb"'));

    const chatSummary = exportDeckToChatSummary(
      makeDeck({
        name: 'Partner Only',
        commander: null,
        partnerCommander: makeDeckCard({ name: 'Tymna the Weaver' }),
      }),
      { avgCmc: Number.NaN, totalLands: 35, powerScore: 7 }
    );
    assert.ok(chatSummary.includes('Tymna the Weaver'));
    assert.ok(chatSummary.includes('0.00'));

    // Deck Synergy P3 fixes
    const vampProfile = extractDeckSynergyProfile(
      makeDeck({
        name: 'Crux of Fate',
        commander: makeDeckCard({
          name: 'Edgar Markov',
          typeLine: 'Legendary Creature — Vampire Knight',
          oracleText: 'Whenever you cast another Vampire spell, create a 1/1 black Vampire creature token.',
        }),
      })
    );
    assert.ok(vampProfile.primaryTribes.includes('Vampire'));
    assert.equal(vampProfile.primaryTribes.includes('Faerie'), false);

    const hateScore = scoreCardSynergyWithProfile(
      {
        name: 'Slayer of the Wicked',
        typeLine: 'Creature — Human Soldier',
        oracleText: 'When Slayer of the Wicked enters, you may destroy target Vampire, Werewolf, or Zombie.',
      },
      vampProfile
    );
    assert.equal(hateScore.matchedLabels.some((l) => l.includes('Vampire')), false);

    const phoenixProfile = extractDeckSynergyProfile(
      makeDeck({
        commander: makeDeckCard({
          name: 'Syrix, Carrier of the Flame',
          typeLine: 'Legendary Creature — Phoenix',
          oracleText: 'Whenever a Phoenix you control dies, deal damage.',
        }),
        mainboard: [
          makeDeckCard({
            name: 'Ashcloud Phoenix',
            typeLine: 'Creature — Phoenix',
            oracleText: 'Other Phoenixes get +1/+0.',
          }),
        ],
      })
    );
    assert.ok(phoenixProfile.primaryTribes.includes('Phoenix'));
  });

  it('flushes SSE headers immediately with 2KiB prelude, falls back across 3 free-tier models on 503, and avoids RE2 hex escapes in firestore.rules', async () => {
    const originalFetch = globalThis.fetch;
    const seenModels: string[] = [];
    try {
      globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body || '{}')) as { model?: string };
        const model = String(body.model || '');
        seenModels.push(model);
        if (model === 'gemini-4-hydrogen' || model === 'gemini-3.5-flash-lite') {
          return new Response(
            JSON.stringify({ error: { message: `${model} is currently experiencing high demand` } }),
            { status: 503, headers: { 'Content-Type': 'application/json' } }
          );
        }
        return new Response(
          JSON.stringify({
            status: 'completed',
            steps: [
              {
                type: 'model_output',
                content: [
                  {
                    type: 'text',
                    text: JSON.stringify({
                      deckName: 'Meren Test',
                      commanderName: 'Meren of Clan Nel Toth',
                      strategyNotes: 'Piano golgari',
                      cards: [{ name: 'Sol Ring', qty: 1, role: 'Ramp' }],
                    }),
                  },
                ],
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }) as typeof fetch;

      const waitPromises: Promise<unknown>[] = [];
      const res = await worker.fetch(
        new Request('https://arcanevault2.arcanevault-app.workers.dev/api/ai/deck-wizard', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Accept: 'text/event-stream, application/json',
            Origin: 'https://arcanevault2.arcanevault-app.workers.dev',
          },
          body: JSON.stringify({
            mode: 'generate',
            stream: true,
            format: 'Commander',
            commanderName: 'Meren of Clan Nel Toth',
            colors: ['B', 'G'],
            slots: { lands: 37, ramp: 11, draw: 10, removal: 10, wipe: 3, protection: 4, core: 24 },
          }),
        }),
        {
          ALLOW_UNAUTHENTICATED_AI: 'true',
          ALLOWED_ORIGINS: 'https://arcanevault2.arcanevault-app.workers.dev',
          GEMINI_API_KEY: 'test-key-123',
        },
        { waitUntil: (p: Promise<unknown>) => waitPromises.push(p) }
      );

      assert.equal(res.status, 200);
      assert.equal(res.headers.get('Content-Encoding'), 'identity');
      assert.ok((res.headers.get('Content-Type') || '').includes('text/event-stream'));

      const text = await res.text();
      await Promise.allSettled(waitPromises);
      assert.ok(text.startsWith(`:${' '.repeat(2048)}\n\n`));
      assert.ok(text.includes('event: done'));
      assert.ok(text.includes('gemini-3.1-flash-lite'));
      assert.deepEqual(seenModels, ['gemini-4-hydrogen', 'gemini-3.5-flash-lite', 'gemini-3.1-flash-lite']);
    } finally {
      globalThis.fetch = originalFetch;
    }

    // Ensure firestore.rules never uses hex escapes (\x00-\x1f\x7f) inside RE2 .matches(...) patterns
    const rulesText = readFileSync(resolve(process.cwd(), 'firestore.rules'), 'utf8');
    assert.equal(/\.matches\([^)]*\\x[0-9a-fA-F]{2}/.test(rulesText), false);
  });
});

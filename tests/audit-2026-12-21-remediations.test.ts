import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { parseCsvImport } from '../src/lib/parsers';
import {
  findResolvedCardDetailed,
  normalizeCollectorNumberForLookup,
  syncAllVaultPrices,
  type ScryfallCard,
  type ScryfallLookupMaps,
} from '../src/lib/scryfall';
import {
  buildCardmarketSearchUrl,
  isNonEnglishVintagePricingMismatch,
  sanitizeDomainHttpsUrl,
} from '../src/lib/mtgUtils';
import {
  sanitizeCardForFirestore,
  sanitizeCompanionPlayerPayload,
  sanitizeWishlistForFirestore,
} from '../src/lib/firestoreVault';
import {
  SYNC_RUBBER_BAND_GRACE_MS,
  shouldDeferRemoteSnapshot,
  useVaultStore,
} from '../src/store/useVaultStore';
import {
  DUEL_COMMANDER_BANNED_AS_COMMANDER,
  computeDeckPlayabilityReport,
  isCardEligibleAsCommander,
  validateDeckRules,
} from '../src/lib/analytics';
import { clearAllClientSessionStorage } from '../src/lib/sessionCleanup';
import worker, { AiQuotaLimiter } from '../proxy/spellbook-worker.js';
import type { CardRecord, DeckCard, DeckRecord, WishlistRecord } from '../src/types/mtg';

function makeDeckCard(overrides: Partial<DeckCard> = {}): DeckCard {
  return {
    id: overrides.id || `dc_${Math.random().toString(36).slice(2, 8)}`,
    name: overrides.name || 'Test Card',
    typeLine: overrides.typeLine || 'Creature — Human',
    manaCost: overrides.manaCost ?? '{1}{U}',
    cmc: overrides.cmc ?? 2,
    colors: overrides.colors ?? ['U'],
    colorIdentity: overrides.colorIdentity ?? ['U'],
    oracleText: overrides.oracleText ?? '',
    rarity: overrides.rarity ?? 'common',
    qty: overrides.qty ?? 1,
    priceEur: overrides.priceEur ?? 1,
    legalities: overrides.legalities ?? {
      commander: 'legal',
      modern: 'legal',
      duel: 'legal',
      paupercommander: 'legal',
    },
    ...overrides,
  };
}

function makeDeck(overrides: Partial<DeckRecord> = {}): DeckRecord {
  return {
    id: overrides.id || 'deck_test',
    name: overrides.name || 'Test Deck',
    format: overrides.format || 'Commander',
    colorIdentity: overrides.colorIdentity ?? ['U'],
    mainboard: overrides.mainboard ?? [],
    sideboard: overrides.sideboard ?? [],
    maybeboard: overrides.maybeboard ?? [],
    createdAt: 1,
    updatedAt: 1,
    ...overrides,
  };
}

describe('31. Audit 2026-12-21 Comprehensive Remediations', () => {
  it('parses Sorted/Dragon Shield CSV headers, strips variant suffixes, maps set aliases, and preserves undefined Language', () => {
    const csv = [
      'Card Name,Quantity,Set Code,Card Number,Condition,Printing,List Name,Current Price,Purchase Price',
      '"Sol Ring (Borderless)",2,XDMR,0117,NM,Normal,Trade Binder,3.50,2.00',
      '"Mana Drain (Showcase Foil)",1,LEG,65,EX,Normal,Collezione Principale,18.00,15.00',
    ].join('\n');

    const parsed = parseCsvImport(csv);
    assert.equal(parsed.entries.length, 2);

    const sol = parsed.entries[0];
    assert.equal(sol.name, 'Sol Ring');
    assert.equal(sol.setCode, 'DMR'); // XDMR Dragon Shield alias -> DMR
    assert.equal(sol.collectorNumber, '0117');
    assert.equal(sol.albumName, 'Trade Binder');
    assert.equal(sol.priceEur, 3.5);
    assert.equal(sol.purchasePriceEur, 2.0);
    assert.equal(sol.language, undefined, 'Missing Language column must stay undefined instead of forcing IT');

    const drain = parsed.entries[1];
    assert.equal(drain.name, 'Mana Drain');
    assert.equal(drain.foil, true, 'Variant suffix "(Showcase Foil)" must imply foil=true');
    assert.equal(drain.priceEur, 18.0);
  });

  it('prevents silent wrong-card corruption on collector number mismatch and normalizes leading-zero CNs', () => {
    assert.equal(normalizeCollectorNumberForLookup('0117'), '117');
    assert.equal(normalizeCollectorNumberForLookup('0025a'), '25a');
    assert.equal(normalizeCollectorNumberForLookup('0'), '0');

    const myriadLandscape: ScryfallCard = {
      id: 'id_myriad',
      name: 'Myriad Landscape',
      set: 'cmm',
      set_name: 'Commander Masters',
      collector_number: '117',
      rarity: 'uncommon',
      type_line: 'Land',
      cmc: 0,
    };
    const solRing: ScryfallCard = {
      id: 'id_sol_ring',
      name: 'Sol Ring',
      set: 'cmm',
      set_name: 'Commander Masters',
      collector_number: '410',
      rarity: 'uncommon',
      type_line: 'Artifact',
      cmc: 1,
    };

    const lookup: ScryfallLookupMaps = {
      byId: new Map([
        ['id_myriad', myriadLandscape],
        ['id_sol_ring', solRing],
      ]),
      bySetNum: new Map([
        ['cmm|117', myriadLandscape],
        ['cmm|410', solRing],
      ]),
      byNameSet: new Map([['sol ring|cmm', solRing]]),
      byName: new Map([['sol ring', solRing]]),
    };

    // Corrupted CSV row: Sol Ring pointing to Myriad Landscape's CN (0117) and wrong Scryfall ID
    const res = findResolvedCardDetailed(
      { name: 'Sol Ring', setCode: 'CMM', collectorNumber: '0117', scryfallId: 'id_myriad' },
      lookup
    );
    assert.equal(res.card?.name, 'Sol Ring', 'Must NEVER silently replace Sol Ring with Myriad Landscape');
    assert.equal(res.cnNameMismatch, true);
    assert.equal(res.matchQuality, 'set_name_fallback');

    // Valid leading-zero CN match
    const exactRes = findResolvedCardDetailed(
      { name: 'Sol Ring', setCode: 'CMM', collectorNumber: '0410' },
      lookup
    );
    assert.equal(exactRes.card?.id, 'id_sol_ring');
    assert.equal(exactRes.matchQuality, 'exact_set_cn');
    assert.ok(!exactRes.cnNameMismatch);
  });

  it('protects Italian Legends and priceLocked cards from English Scryfall price overwrite and builds Italian Cardmarket URLs', async () => {
    assert.equal(isNonEnglishVintagePricingMismatch('LEG', 'IT'), true);
    assert.equal(isNonEnglishVintagePricingMismatch('DRK', 'IT'), true);
    assert.equal(isNonEnglishVintagePricingMismatch('LEG', 'EN'), false);
    assert.equal(isNonEnglishVintagePricingMismatch('CMM', 'IT'), false);

    const cmItLeg = buildCardmarketSearchUrl('Mana Drain', 'Legends', undefined, 'IT', 'LEG');
    assert.ok(cmItLeg.includes('language=5'), `Expected Italian language=5 param, got ${cmItLeg}`);
    assert.ok(
      decodeURIComponent(cmItLeg).includes('Legends (Italian)'),
      `Expected Legends (Italian) search hint, got ${cmItLeg}`
    );

    // sanitizeDomainHttpsUrl rejects non-ASCII hosts matching firestore.rules
    assert.equal(sanitizeDomainHttpsUrl('https://www.cardmarket.com/en/Magic', ['cardmarket.com']), 'https://www.cardmarket.com/en/Magic');
    assert.equal(sanitizeDomainHttpsUrl('https://evil.example/cardmarket.com', ['cardmarket.com']), undefined);

    const origFetch = globalThis.fetch;
    globalThis.fetch = (async () =>
      new Response(
        JSON.stringify({
          data: [
            {
              id: 'sc_leg_it',
              name: 'Mana Drain',
              set: 'leg',
              set_name: 'Legends',
              collector_number: '65',
              rarity: 'uncommon',
              type_line: 'Instant',
              cmc: 2,
              prices: { eur: '180.00' },
            },
            {
              id: 'sc_locked',
              name: 'Sol Ring',
              set: 'cmm',
              set_name: 'Commander Masters',
              collector_number: '410',
              rarity: 'uncommon',
              type_line: 'Artifact',
              cmc: 1,
              prices: { eur: '2.50' },
            },
            {
              id: 'sc_normal',
              name: 'Arcane Signet',
              set: 'cmm',
              set_name: 'Commander Masters',
              collector_number: '367',
              rarity: 'common',
              type_line: 'Artifact',
              cmc: 2,
              prices: { eur: '1.25' },
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )) as typeof fetch;

    try {
      const cards: CardRecord[] = [
        {
          id: 'c_leg',
          scryfallId: 'sc_leg_it',
          name: 'Mana Drain',
          setCode: 'LEG',
          setName: 'Legends',
          collectorNumber: '65',
          language: 'IT',
          foil: false,
          condition: 'EX',
          qty: 1,
          priceEur: 28.0,
          albumId: 'album_main',
          addedAt: 1,
        },
        {
          id: 'c_locked',
          scryfallId: 'sc_locked',
          name: 'Sol Ring',
          setCode: 'CMM',
          collectorNumber: '410',
          language: 'EN',
          foil: false,
          condition: 'NM',
          qty: 1,
          priceEur: 9.99,
          priceLocked: true,
          albumId: 'album_main',
          addedAt: 1,
        },
        {
          id: 'c_normal',
          scryfallId: 'sc_normal',
          name: 'Arcane Signet',
          setCode: 'CMM',
          collectorNumber: '367',
          language: 'EN',
          foil: false,
          condition: 'NM',
          qty: 1,
          priceEur: 0.5,
          albumId: 'album_main',
          addedAt: 1,
        },
      ];

      const synced = await syncAllVaultPrices(cards, [], []);
      assert.equal(synced.collection[0].priceEur, 28.0, 'Italian Legends price must NOT be overwritten by €180 EN Scryfall price');
      assert.equal(synced.collection[1].priceEur, 9.99, 'priceLocked card must NOT be overwritten during price sync');
      assert.equal(synced.collection[2].priceEur, 1.25, 'Normal unlocked card must still update from Scryfall');
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  it('enforces anti-rubber-banding sync predicate, preserves all 10 Companion tokens, and sanitizes priceLocked/language', () => {
    assert.ok(SYNC_RUBBER_BAND_GRACE_MS >= 2000);
    assert.equal(shouldDeferRemoteSnapshot(1, false, 5000, 4000), true);
    assert.equal(shouldDeferRemoteSnapshot(0, true, 5000, 4000), true);
    assert.equal(shouldDeferRemoteSnapshot(0, false, 3500, 4000), true);
    assert.equal(shouldDeferRemoteSnapshot(0, false, 4500, 4000), false);

    const card = sanitizeCardForFirestore({
      id: 'c1',
      name: 'Test',
      setCode: 'leg',
      foil: false,
      condition: 'NM',
      language: '  it  ',
      qty: 1,
      priceEur: 12,
      priceLocked: true,
      albumId: 'album_main',
      addedAt: 1,
    });
    assert.equal(card.priceLocked, true);
    assert.equal(card.language, 'IT');

    const wish = sanitizeWishlistForFirestore({
      id: 'w1',
      name: 'Room Test // Door',
      layout: 'room',
      power: '3',
      toughness: '4',
      foil: false,
      condition: 'NM',
      language: 'en',
      qty: 1,
      priceEur: 5,
      priceLocked: true,
      wishlistId: 'wl_main',
      addedAt: 1,
    });
    assert.equal(wish.priceLocked, true);
    assert.equal(wish.layout, 'room');
    assert.equal(wish.power, '3');
    assert.equal(wish.toughness, '4');

    const player = sanitizeCompanionPlayerPayload(
      {
        id: 'p1',
        name: 'Giocatore 1',
        life: 40,
        tokens: {
          treasure: 3,
          clue: 2,
          food: 1,
          blood: 4,
          map: 5,
          junk: 6,
          powerstone: 7,
          lander: 8,
          heartwood: 9,
          creature: 10,
        },
      },
      0,
      40
    );
    assert.deepEqual(player.tokens, {
      treasure: 3,
      clue: 2,
      food: 1,
      blood: 4,
      map: 5,
      junk: 6,
      powerstone: 7,
      lander: 8,
      heartwood: 9,
      creature: 10,
    });
  });

  it('supports bulk Wishlist operations (addCardsToWishlistBulk, moveWishlistItemsToCollectionBulk, clearWishlist) in Demo mode', async () => {
    const store = useVaultStore.getState();
    store.enterDemoMode();
    const initialCards = useVaultStore.getState().collection.slice(0, 2);
    assert.ok(initialCards.length >= 2);

    const addedToWl = await useVaultStore
      .getState()
      .addCardsToWishlistBulk(initialCards.map((c) => c.id), 'wl_main');
    assert.equal(addedToWl, 2);

    const wlItems = useVaultStore.getState().wishlist;
    assert.ok(wlItems.length >= 2);
    const moveIds = wlItems.slice(0, 2).map((w) => w.id);

    const moved = await useVaultStore
      .getState()
      .moveWishlistItemsToCollectionBulk(moveIds, 'album_main', { removeFromWishlist: true });
    assert.equal(moved, 2);

    // Add 2 more wishlist items and clear them in bulk
    await useVaultStore.getState().addWishlistBulk([
      {
        id: 'bulk_w1',
        name: 'Test Wish A',
        foil: false,
        condition: 'NM',
        language: 'EN',
        qty: 1,
        priceEur: 3,
        wishlistId: 'wl_main',
        addedAt: Date.now(),
      },
      {
        id: 'bulk_w2',
        name: 'Test Wish B',
        foil: false,
        condition: 'NM',
        language: 'EN',
        qty: 1,
        priceEur: 4,
        wishlistId: 'wl_main',
        addedAt: Date.now(),
      },
    ]);
    const cleared = await useVaultStore.getState().clearWishlist('wl_main');
    assert.ok(cleared >= 2);
    assert.equal(
      useVaultStore.getState().wishlist.filter((w) => (w.wishlistId || 'wl_main') === 'wl_main').length,
      0
    );
    useVaultStore.getState().exitDemoMode();
  });

  it('enforces updated Duel Commander banlist, PDH downshifted common reprints, Background in primary slot, and all Companions', () => {
    for (const cmd of [
      'arahbo, roar of the world',
      'raffine, scheming seer',
      'shorikai, genesis engine',
      'tamiyo, inquisitive student',
      'minsc & boo, timeless heroes',
    ]) {
      assert.equal(DUEL_COMMANDER_BANNED_AS_COMMANDER.has(cmd), true, `Missing DC banned commander: ${cmd}`);
    }

    // PDH: Zada common reprint is eligible as Commander (with warning in validateDeckRules)
    const zadaCommon = makeDeckCard({
      name: 'Zada, Hedron Grinder',
      typeLine: 'Legendary Creature — Goblin Ally',
      rarity: 'common',
      colorIdentity: ['R'],
      legalities: { paupercommander: 'legal' },
      isCommander: true,
    });
    assert.equal(isCardEligibleAsCommander(zadaCommon, 'Pauper Commander'), true);
    const pdhDeck = makeDeck({
      format: 'Pauper Commander',
      commander: zadaCommon,
      colorIdentity: ['R'],
      mainboard: [
        makeDeckCard({
          name: 'Mountain',
          typeLine: 'Basic Land — Mountain',
          manaCost: '',
          cmc: 0,
          colors: [],
          colorIdentity: ['R'],
          qty: 99,
        }),
      ],
    });
    const pdhRes = validateDeckRules(pdhDeck);
    assert.equal(pdhRes.valid, true);
    assert.ok(pdhRes.warnings.some((w) => w.includes('ristampa Comune')));

    // Background in primary slot paired with Choose a Background in partner slot
    const bgDeck = makeDeck({
      format: 'Commander',
      colorIdentity: ['W', 'R'],
      commander: makeDeckCard({
        name: 'Flaming Fist',
        typeLine: 'Legendary Enchantment — Background',
        colorIdentity: ['W'],
        oracleText: 'Commander creatures you own have double strike.',
        isCommander: true,
      }),
      partnerCommander: makeDeckCard({
        name: 'Karlach, Fury of Avernus',
        typeLine: 'Legendary Creature — Tiefling Barbarian',
        colorIdentity: ['R'],
        oracleText: 'Choose a Background',
        isCommander: true,
      }),
      mainboard: [
        makeDeckCard({ name: 'Plains', typeLine: 'Basic Land — Plains', manaCost: '', cmc: 0, colors: [], colorIdentity: ['W'], qty: 98 }),
      ],
    });
    assert.equal(validateDeckRules(bgDeck).valid, true);

    // Companion deckbuilding validation: Lurrus rejects CMC 3 permanent; Jegantha rejects {U}{U}; Obosh rejects even CMC
    const lurrusDeck = makeDeck({
      format: 'Modern',
      mainboard: [
        makeDeckCard({ name: 'Rhystic Study', typeLine: 'Enchantment', manaCost: '{2}{U}', cmc: 3, qty: 4 }),
        makeDeckCard({ name: 'Island', typeLine: 'Basic Land — Island', manaCost: '', cmc: 0, colors: [], qty: 56 }),
      ],
      sideboard: [
        makeDeckCard({ name: 'Lurrus of the Dream-Den', oracleText: 'Companion — Each permanent card in your starting deck has mana value 2 or less.' }),
      ],
    });
    const lurrusVal = validateDeckRules(lurrusDeck);
    assert.equal(lurrusVal.valid, false);
    assert.ok(lurrusVal.errors.some((e) => e.includes('Lurrus')));

    const jeganthaDeck = makeDeck({
      format: 'Modern',
      mainboard: [
        makeDeckCard({ name: 'Counterspell', typeLine: 'Instant', manaCost: '{U}{U}', cmc: 2, qty: 4 }),
        makeDeckCard({ name: 'Island', typeLine: 'Basic Land — Island', manaCost: '', cmc: 0, colors: [], qty: 56 }),
      ],
      sideboard: [makeDeckCard({ name: 'Jegantha, the Wellspring' })],
    });
    assert.ok(validateDeckRules(jeganthaDeck).errors.some((e) => e.includes('Jegantha')));

    const oboshDeck = makeDeck({
      format: 'Modern',
      mainboard: [
        makeDeckCard({ name: 'Mana Leak', typeLine: 'Instant', manaCost: '{1}{U}', cmc: 2, qty: 4 }),
        makeDeckCard({ name: 'Island', typeLine: 'Basic Land — Island', manaCost: '', cmc: 0, colors: [], qty: 56 }),
      ],
      sideboard: [makeDeckCard({ name: 'Obosh, the Preypiercer' })],
    });
    assert.ok(validateDeckRules(oboshDeck).errors.some((e) => e.includes('Obosh')));
  });

  it('fixes trivariate 2-CMC ramp dependency, non-mana utility land screw math, and 60-card EDHPowerLevel scaling', () => {
    // 1 land + 8 Arcane Signets (CMC 2) + 50 filler + 1 3-drop:
    // Because you only have 1 land in the entire deck, you can NEVER cast Arcane Signet (needs 2 mana),
    // so casting a 3-drop on T3 MUST be 0%!
    const impossibleDeck = makeDeck({
      format: 'Modern',
      colorIdentity: ['U'],
      mainboard: [
        makeDeckCard({
          name: 'Island',
          typeLine: 'Basic Land — Island',
          manaCost: '',
          cmc: 0,
          colors: [],
          colorIdentity: ['U'],
          producedMana: ['U'],
          qty: 1,
        }),
        makeDeckCard({
          name: 'Arcane Signet',
          typeLine: 'Artifact',
          manaCost: '{2}',
          cmc: 2,
          colors: [],
          colorIdentity: [],
          producedMana: ['U'],
          oracleText: '{T}: Add {U}.',
          qty: 8,
        }),
        makeDeckCard({
          name: 'Divination',
          typeLine: 'Sorcery',
          manaCost: '{2}{U}',
          cmc: 3,
          colors: ['U'],
          colorIdentity: ['U'],
          qty: 1,
        }),
        makeDeckCard({
          name: 'Filler',
          typeLine: 'Creature',
          manaCost: '{5}{U}',
          cmc: 6,
          colors: ['U'],
          colorIdentity: ['U'],
          qty: 50,
        }),
      ],
    });
    const impRep = computeDeckPlayabilityReport(impossibleDeck, { includeNonLandRamp: true });
    assert.equal(impRep.cardRows.find((r) => r.name === 'Divination')!.probOnCurve, 0);

    // Non-mana utility land (Maze of Ith) must NOT reduce opening mana screw probability
    const mazeOnlyDeck = makeDeck({
      format: 'Commander',
      colorIdentity: ['W'],
      mainboard: [
        makeDeckCard({ name: 'Maze of Ith', typeLine: 'Land', manaCost: '', cmc: 0, colors: [], colorIdentity: [], qty: 35 }),
        makeDeckCard({ name: 'Filler', typeLine: 'Creature', manaCost: '{2}{W}', cmc: 3, colors: ['W'], qty: 64 }),
      ],
    });
    const mazeRep = computeDeckPlayabilityReport(mazeOnlyDeck);
    assert.equal(mazeRep.totalLandsInLibrary, 35);
    assert.equal(mazeRep.probScrewOpening, 100, '35 Maze of Ith produce 0 mana and must show 100% mana screw');
  });

  it('hardens Worker DO midnight grace, Oathbreaker 58 slots, EMPTY_VAULT_POOL sanitization, JWT kid guard, and SSE step.start text', async () => {
    // 1. AiQuotaLimiter alarm() preserves yesterday's slot (currentSlot - 1) during midnight grace window
    const rows = new Map<number, number>();
    const todaySlot = Math.floor(Date.now() / 86_400_000);
    rows.set(todaySlot - 1, 2);
    rows.set(todaySlot - 3, 5);
    const mockSql = {
      exec(query: string, ...params: unknown[]) {
        const q = query.trim().toUpperCase();
        if (q.startsWith('CREATE TABLE')) return { toArray: () => [] };
        if (q.startsWith('DELETE FROM')) {
          const cutoff = Number(params[0]);
          for (const k of Array.from(rows.keys())) if (k < cutoff) rows.delete(k);
          return { toArray: () => [] };
        }
        if (q.startsWith('SELECT COUNT(*)')) {
          let cnt = 0;
          for (const v of rows.values()) if (v > 0) cnt++;
          return { toArray: () => [{ cnt }] };
        }
        return { toArray: () => [] };
      },
    };
    const limiter = new AiQuotaLimiter(
      { blockConcurrencyWhile: async (fn: () => void) => fn(), storage: { sql: mockSql } },
      {}
    );
    await limiter.alarm();
    assert.equal(rows.has(todaySlot - 1), true, 'Previous day slot must survive alarm for midnight-crossing SSE refund');
    assert.equal(rows.has(todaySlot - 3), false, 'Slots older than 2 days must be pruned');

    // 2. Worker rejects whitespace-only vaultPool on goal='vault_only' with 400 EMPTY_VAULT_POOL
    const emptyVaultRes = await worker.fetch(
      new Request('https://arcanevault2.arcanevault-app.workers.dev/api/ai/deck-review', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: 'https://arcanevault2.arcanevault-app.workers.dev',
        },
        body: JSON.stringify({
          goal: 'vault_only',
          vaultPool: ['   ', ''],
          deck: { name: 'T', format: 'Commander', cards: ['1 Sol Ring'] },
        }),
      }),
      {
        ALLOW_UNAUTHENTICATED_AI: 'true',
        GEMINI_API_KEY: 'test-key',
      },
      { waitUntil: () => {} }
    );
    assert.equal(emptyVaultRes.status, 400);
    const emptyVaultJson = (await emptyVaultRes.json()) as { error?: string };
    assert.equal(emptyVaultJson.error, 'EMPTY_VAULT_POOL');

    // 3. Worker rejects malformed kid before touching JWKS
    const badHeader = Buffer.from(JSON.stringify({ alg: 'RS256', typ: 'JWT', kid: '../evil' })).toString('base64url');
    const badClaims = Buffer.from(
      JSON.stringify({
        aud: 'arcane-vault-prod',
        iss: 'https://securetoken.google.com/arcane-vault-prod',
        sub: 'u1',
        exp: Math.floor(Date.now() / 1000) + 3600,
        iat: Math.floor(Date.now() / 1000) - 10,
        auth_time: Math.floor(Date.now() / 1000) - 10,
      })
    ).toString('base64url');
    const origFetch = globalThis.fetch;
    let jwksFetched = false;
    globalThis.fetch = (async () => {
      jwksFetched = true;
      return new Response('{}', { status: 200 });
    }) as typeof fetch;
    try {
      const badKidRes = await worker.fetch(
        new Request('https://arcanevault2.arcanevault-app.workers.dev/api/ai/deck-review', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Origin: 'https://arcanevault2.arcanevault-app.workers.dev',
            Authorization: `Bearer ${badHeader}.${badClaims}.sig`,
          },
          body: JSON.stringify({ deck: { name: 'T', format: 'Commander', cards: [] } }),
        }),
        { FIREBASE_PROJECT_ID: 'arcane-vault-prod', GEMINI_API_KEY: 'test-key' },
        { waitUntil: () => {} }
      );
      assert.equal(badKidRes.status, 401);
      assert.equal(jwksFetched, false, 'Malformed kid must be rejected before fetching JWKS');
    } finally {
      globalThis.fetch = origFetch;
    }

    // 4. Worker Oathbreaker blueprint asks for 58 mainboard cards even without partnerCommanderName,
    //    and Worker upstream SSE extracts text delivered inside step.start.step.content
    let capturedPromptText = '';
    globalThis.fetch = (async (_url: RequestInfo | URL, init?: RequestInit) => {
      const bodyStr = String(init?.body || '');
      capturedPromptText = bodyStr;
      const ssePayload = [
        `event: step.start\ndata: ${JSON.stringify({
          event_type: 'step.start',
          index: 0,
          step: {
            type: 'model_output',
            content: [{ type: 'text', text: '{"deckName":"OB","commanderName":"Jace","colors":["U"],"winCondition":"Mill","strategySummary":"Test","slots":{"lands":24,"ramp":6,"draw":8,"removal":8,"wipe":2,"protection":2,"core":8}}' }],
          },
        })}\n\n`,
        `event: interaction.completed\ndata: ${JSON.stringify({
          event_type: 'interaction.completed',
          interaction: { status: 'completed' },
        })}\n\n`,
      ].join('');
      return new Response(ssePayload, {
        status: 200,
        headers: { 'Content-Type': 'text/event-stream' },
      });
    }) as typeof fetch;
    try {
      const obRes = await worker.fetch(
        new Request('https://arcanevault2.arcanevault-app.workers.dev/api/ai/deck-wizard', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Origin: 'https://arcanevault2.arcanevault-app.workers.dev',
          },
          body: JSON.stringify({
            mode: 'blueprint',
            format: 'Oathbreaker',
            commanderName: 'Jace, Wielder of Mysteries',
            colors: ['U'],
          }),
        }),
        {
          ALLOW_UNAUTHENTICATED_AI: 'true',
          GEMINI_API_KEY: 'test-key',
          ENABLE_UPSTREAM_GEMINI_SSE: 'true',
        },
        { waitUntil: () => {} }
      );
      assert.equal(obRes.status, 200);
      assert.ok(
        capturedPromptText.includes('58'),
        `Expected Oathbreaker blueprint prompt to request 58 mainboard cards, got: ${capturedPromptText.slice(0, 400)}`
      );
      const obJson = (await obRes.json()) as { ok?: boolean; result?: { deckName?: string } };
      assert.equal(obJson.ok, true);
      assert.equal(obJson.result?.deckName, 'OB');
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  it('migrates legacy Scryfall /normal/ image URLs before Jan 1, 2027 and preserves demo companion on session cleanup', () => {
    const dailySrc = fs.readFileSync(path.resolve('src/lib/dailySuggestions.ts'), 'utf8');
    const storeSrc = fs.readFileSync(path.resolve('src/store/useVaultStore.ts'), 'utf8');
    assert.equal(dailySrc.includes('cards.scryfall.io/normal/'), false);
    assert.equal(storeSrc.includes('cards.scryfall.io/normal/'), false);

    // sessionCleanup preserves demo companion key while clearing authenticated companion keys
    const storeMap = new Map<string, string>([
      ['arcane_vault_companion_v2_demo', '{"players":[]}'],
      ['arcane_vault_companion_v2_uid123', '{"players":[]}'],
    ]);
    const origLS = (globalThis as Record<string, unknown>).localStorage;
    (globalThis as Record<string, unknown>).localStorage = {
      get length() {
        return storeMap.size;
      },
      key(i: number) {
        return Array.from(storeMap.keys())[i] ?? null;
      },
      getItem(k: string) {
        return storeMap.get(k) ?? null;
      },
      setItem(k: string, v: string) {
        storeMap.set(k, v);
      },
      removeItem(k: string) {
        storeMap.delete(k);
      },
    };
    try {
      clearAllClientSessionStorage();
      assert.equal(storeMap.has('arcane_vault_companion_v2_demo'), true);
      assert.equal(storeMap.has('arcane_vault_companion_v2_uid123'), false);
    } finally {
      (globalThis as Record<string, unknown>).localStorage = origLS;
    }
  });

  it('enforces hardened firestore.rules invariants (int(math.floor) midpoint, priceLocked, 10 Companion tokens, manaPool, owner public_decks list)', () => {
    const rules = fs.readFileSync(path.resolve('firestore.rules'), 'utf8');
    // Uncast float division on odd-length friend shares MUST be gone (97-card trade binder crash)
    assert.equal(rules.includes('data.items[data.items.size() / 2]'), false);
    assert.equal(rules.includes('data.decks[data.decks.size() / 2]'), false);
    assert.ok(rules.includes('int(math.floor(data.items.size() / 2))'));
    assert.ok(rules.includes('int(math.floor(data.decks.size() / 2))'));
    // Card & Wishlist schema additions + Companion 10 tokens & manaPool
    assert.ok(rules.includes("'priceLocked'"));
    for (const tokenKey of ['treasure', 'clue', 'food', 'blood', 'map', 'junk', 'powerstone', 'lander', 'heartwood', 'creature']) {
      assert.ok(rules.includes(`'${tokenKey}'`), `Missing Companion token key '${tokenKey}' in firestore.rules`);
    }
    assert.ok(rules.includes('isValidManaPool'));
    // RFC 5321 email length ceiling
    assert.ok(rules.includes('<= 254'));
    // Owner-only public_decks list for GDPR Art. 17 orphaned share cleanup
    assert.ok(rules.includes('resource.data.ownerUid == request.auth.uid'));
  });
});

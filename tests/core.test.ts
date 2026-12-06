import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  parseCsvImport,
  parseTxtDecklist,
  exportCollectionToCsv,
} from '../src/lib/parsers';
import {
  normalizeCardName,
  normalizeSearchText,
  matchesSearchQuery,
  inferCardStrategicRole,
  inferCardStrategicRoles,
  buildEdhrecUrl,
  getFallbackCardSvg,
  parseColoredManaPips,
  resolveColorHex,
  sanitizeExternalUrl,
} from '../src/lib/mtgUtils';
import { computeDeckBalanceReport } from '../src/lib/deckBalance';
import {
  findVaultSuggestionsForNeed,
  buildScryfallSuggestionQuery,
} from '../src/lib/deckSuggestions';
import {
  getDefaultSlotsForFormat,
  normalizeSlotDistribution,
  refineDraftDeckWithAi,
} from '../src/lib/aiDeckWizard';
import {
  evaluateCommanderBracket,
  computeDeckPlayabilityReport,
  getDeckColorIdentity,
  validateDeckRules,
} from '../src/lib/analytics';
import {
  stripUndefined,
  normalizeBackupOrV1Data,
  compactDeckForStorage,
  sanitizeDeckForPublicShare,
  validateBackupPayload,
  sanitizeFirestoreDocId,
  DEFAULT_PROFILE_META,
} from '../src/lib/firestoreVault';
import {
  findDeckCombosSpellbook,
  getComboBracketInfo,
} from '../src/lib/spellbookCombos';
import {
  computePriceFromSnapshot,
  scryfallToDeckCard,
  scryfallToWishlistBase,
  resolveScryfallEntriesBatch,
  findResolvedCard,
  syncAllVaultPrices,
  sanitizeCardSearchInput,
  stripDecklistDecorations,
  buildSafeScryfallNameQuery,
  rankCardSearchResults,
  searchCardsByName,
  clearCardSearchCache,
  type ScryfallCard,
} from '../src/lib/scryfall';
import { useVaultStore } from '../src/store/useVaultStore';
import type { DeckRecord, DeckCard, CardRecord } from '../src/types/mtg';
import worker from '../proxy/spellbook-worker.js';

function makeDeck(overrides: Partial<DeckRecord> = {}): DeckRecord {
  return {
    id: 'test_deck',
    name: 'Test Deck',
    format: 'Commander',
    mainboard: [],
    sideboard: [],
    maybeboard: [],
    createdAt: Date.now(),
    updatedAt: Date.now(),
    ...overrides,
  };
}

function makeCard(overrides: Partial<DeckCard> & { name: string }): DeckCard {
  return {
    id: `c_${overrides.name}`,
    qty: 1,
    cmc: 2,
    typeLine: 'Instant',
    ...overrides,
  };
}

describe('1. Parsers (TXT & CSV)', () => {
  it('parses Archidekt [Category] tag without mangling setCode', () => {
    const entries = parseTxtDecklist('1x Sol Ring (cmm) 410 [Ramp] ^Have,#37d67a^');
    assert.equal(entries.length, 1);
    assert.equal(entries[0].name, 'Sol Ring');
    assert.equal(entries[0].setCode, 'CMM');
    assert.deepEqual(entries[0].customGroups, ['Ramp']);
  });

  it('skips Arena About metadata section and puts Companion in sideboard', () => {
    const arena = `About\nName Azorius Control\n\nCompanion\n1 Kaheera, the Orphanguard (IKO) 224\n\nDeck\n4 Plains (DMU) 262`;
    const entries = parseTxtDecklist(arena);
    assert.equal(entries.some((e) => e.name.toLowerCase().includes('name azorius')), false);
    const companion = entries.find((e) => e.name === 'Kaheera, the Orphanguard');
    assert.equal(companion?.zone, 'sideboard');
  });

  it('recognizes // Sideboard and counted headers like Sideboard (15)', () => {
    const txt = `Deck\n4 Lightning Bolt\n// Sideboard\n2 Pyroblast\nSideboard (15)\n1 Red Elemental Blast`;
    const entries = parseTxtDecklist(txt);
    assert.equal(entries.find((e) => e.name === 'Pyroblast')?.zone, 'sideboard');
    assert.equal(entries.find((e) => e.name === 'Red Elemental Blast')?.zone, 'sideboard');
    assert.equal(entries.find((e) => e.name.toLowerCase() === 'sideboard'), undefined);
  });

  it('skips Quantity=0 rows, preserves legitimate quotes, maps Slightly Played & Giapponese, separates Categories from Zone', () => {
    const csv = [
      'Quantity,Name,Set,Condition,Language,Price,Categories',
      '0,"Sol Ring",CMM,NM,EN,"1,200","Ramp"',
      '1,"\'Ach! Hans, Run!",UNH,Slightly Played,Giapponese,5.00,"Commander Protection"',
    ].join('\n');
    const res = parseCsvImport(csv);
    assert.equal(res.entries.length, 1);
    assert.equal(res.entries[0].name, "'Ach! Hans, Run!");
    assert.equal(res.entries[0].zone, 'mainboard');
    assert.equal(res.entries[0].condition, 'LP');
    assert.equal(res.entries[0].language, 'JP');
  });

  it('parses thousands separators like "1,200" as 1200', () => {
    const csv = 'Quantity,Name,Price\n1,Black Lotus,"1,200"';
    const res = parseCsvImport(csv);
    assert.equal(res.entries[0].priceEur, 1200);
  });

  it('neutralizes CSV formula injection on exportCollectionToCsv', () => {
    const card: CardRecord = {
      id: '1',
      name: 'Sol Ring',
      setCode: 'CMM',
      foil: false,
      condition: 'NM',
      qty: 1,
      priceEur: 1.5,
      albumId: 'album_main',
      notes: '=HYPERLINK("https://evil.test","click")',
      addedAt: Date.now(),
    };
    const csv = exportCollectionToCsv([card]);
    assert.equal(csv.includes(',=HYPERLINK') || csv.includes(',"=HYPERLINK'), false);
    assert.equal(csv.includes("'=HYPERLINK"), true);
  });
});

describe('2. MTG Utilities', () => {
  it('classifies Arcane Signet and Fellwar Stone as ramp', () => {
    assert.equal(
      inferCardStrategicRole({
        typeLine: 'Artifact',
        cmc: 2,
        oracleText: "{T}: Add one mana of any color in your commander's color identity.",
      }),
      'ramp'
    );
    assert.equal(
      inferCardStrategicRole({
        typeLine: 'Artifact',
        cmc: 2,
        oracleText: '{T}: Add one mana of any color that a land an opponent controls could produce.',
      }),
      'ramp'
    );
  });

  it('builds valid EDHREC URLs for accented names and split cards', () => {
    assert.equal(buildEdhrecUrl('Lórien Revealed'), 'https://edhrec.com/cards/lorien-revealed');
    assert.equal(buildEdhrecUrl('Wear // Tear'), 'https://edhrec.com/cards/wear-tear');
  });

  it('slices card name before XML escaping in getFallbackCardSvg', () => {
    const uri = getFallbackCardSvg('123456789012345678901234567890&X');
    const decoded = decodeURIComponent(uri.replace('data:image/svg+xml;charset=utf-8,', ''));
    assert.equal(decoded.includes('&a</text>'), false);
  });

  it('normalizes diacritics and curly apostrophes in normalizeCardName', () => {
    assert.equal(normalizeCardName("Lim-Dûl's Vault"), normalizeCardName("Lim-Dul's Vault"));
    assert.equal(normalizeCardName('Urza’s Saga'), normalizeCardName("Urza's Saga"));
  });

  it('parses {C/P} phyrexian colorless mana pip', () => {
    const pips = parseColoredManaPips('{C/P}');
    assert.equal(pips.C, 1);
  });

  it('blocks unsafe URL schemes in sanitizeExternalUrl', () => {
    assert.equal(sanitizeExternalUrl('javascript:alert(1)'), undefined);
    assert.equal(sanitizeExternalUrl('data:text/html,<script>alert(1)</script>'), undefined);
    assert.equal(sanitizeExternalUrl('https://www.cardmarket.com/en/Magic'), 'https://www.cardmarket.com/en/Magic');
  });
});

describe('3. Commander Bracket & Legality Rules', () => {
  it('does not flag fetchlands, landcycling, or snow land search as non-land tutors', () => {
    const deck = makeDeck({
      commander: makeCard({ name: 'Talrand, Sky Summoner', colorIdentity: ['U'], cmc: 4, typeLine: 'Legendary Creature — Merfolk Wizard' }),
      mainboard: [
        makeCard({ name: 'Polluted Delta', typeLine: 'Land', cmc: 0, oracleText: '{T}, Pay 1 life, Sacrifice Polluted Delta: Search your library for an Island or Swamp card, put it onto the battlefield, then shuffle.' }),
        makeCard({ name: 'Scalding Tarn', typeLine: 'Land', cmc: 0, oracleText: '{T}, Pay 1 life, Sacrifice Scalding Tarn: Search your library for an Island or Mountain card, put it onto the battlefield, then shuffle.' }),
        makeCard({ name: 'Flooded Strand', typeLine: 'Land', cmc: 0, oracleText: '{T}, Pay 1 life, Sacrifice Flooded Strand: Search your library for a Plains or Island card, put it onto the battlefield, then shuffle.' }),
        makeCard({ name: 'Misty Rainforest', typeLine: 'Land', cmc: 0, oracleText: '{T}, Pay 1 life, Sacrifice Misty Rainforest: Search your library for a Forest or Island card, put it onto the battlefield, then shuffle.' }),
        makeCard({ name: 'Lórien Revealed', typeLine: 'Sorcery', cmc: 5, oracleText: 'Draw three cards.\nIslandcycling {1} ({1}, Discard this card: Search your library for an Island card, reveal it, put it into your hand, then shuffle.)' }),
        makeCard({ name: 'Bad River', typeLine: 'Land', cmc: 0, oracleText: '{T}, Sacrifice Bad River: Search your library for an Island or Swamp card, put it onto the battlefield, then shuffle.' }),
        makeCard({ name: 'Flood Plain', typeLine: 'Land', cmc: 0, oracleText: '{T}, Sacrifice Flood Plain: Search your library for a Plains or Island card, put it onto the battlefield, then shuffle.' }),
        makeCard({ name: 'Into the North', typeLine: 'Sorcery', cmc: 2, oracleText: 'Search your library for a snow land card, put it onto the battlefield tapped, then shuffle.' }),
      ],
    });
    const report = evaluateCommanderBracket(deck);
    assert.deepEqual(report.tutors, []);
  });

  it('does not flag Crucible of Worlds, Wasteland, or Hissing Miasma as MLD', () => {
    const deck = makeDeck({
      commander: makeCard({ name: 'Titania, Protector of Argoth', colorIdentity: ['G'], cmc: 5, typeLine: 'Legendary Creature' }),
      mainboard: [
        makeCard({ name: 'Crucible of Worlds', typeLine: 'Artifact', cmc: 3, oracleText: 'You may play lands from your graveyard.' }),
        makeCard({ name: 'Wasteland', typeLine: 'Land', cmc: 0, oracleText: '{T}, Sacrifice Wasteland: Destroy target nonbasic land.' }),
        makeCard({ name: 'Hissing Miasma', typeLine: 'Enchantment', cmc: 3, oracleText: 'Whenever a creature attacks you, its controller loses 1 life.' }),
      ],
    });
    const report = evaluateCommanderBracket(deck);
    assert.deepEqual(report.mldCards, []);
  });

  it("detects Lim-Dûl's Vault as a fast tutor despite diacritics", () => {
    const deck = makeDeck({
      commander: makeCard({ name: 'Yuriko', colorIdentity: ['U', 'B'], typeLine: 'Legendary Creature' }),
      mainboard: [
        makeCard({ name: "Lim-Dûl's Vault", typeLine: 'Instant', cmc: 2, oracleText: 'Look at the top five cards of your library...' }),
      ],
    });
    const report = evaluateCommanderBracket(deck);
    assert.equal(report.tutors.includes("Lim-Dûl's Vault"), true);
  });

  it('falls back to colors/manaCost when commander colorIdentity is empty', () => {
    const deck = makeDeck({
      commander: makeCard({ name: 'Scarab God', colors: ['U', 'B'], manaCost: '{3}{U}{B}', colorIdentity: [] }),
      mainboard: [
        makeCard({ name: 'Counterspell', colors: ['U'], colorIdentity: ['U'], manaCost: '{U}{U}', qty: 99 }),
      ],
    });
    assert.deepEqual(getDeckColorIdentity(deck), ['U', 'B']);
  });

  it('enforces Vintage restricted limit (max 1) and allows unlimited-copy cards like Relentless Rats & Seven Dwarves', () => {
    const vintageDeck = makeDeck({
      format: 'Vintage',
      mainboard: [
        makeCard({ name: 'Black Lotus', qty: 4, legalities: { vintage: 'restricted' } }),
        makeCard({ name: 'Island', qty: 56, typeLine: 'Basic Land — Island' }),
      ],
    });
    assert.equal(validateDeckRules(vintageDeck).valid, false);

    const ratsDeck = makeDeck({
      format: 'Commander',
      commander: makeCard({ name: 'Marrow-Gnawer', colorIdentity: ['B'], typeLine: 'Legendary Creature' }),
      mainboard: [
        makeCard({ name: 'Relentless Rats', qty: 30, colorIdentity: ['B'], oracleText: 'A deck can have any number of cards named Relentless Rats.' }),
        makeCard({ name: 'Swamp', qty: 69, typeLine: 'Basic Land — Swamp' }),
      ],
    });
    assert.equal(validateDeckRules(ratsDeck).valid, true);

    const dwarvesDeck = makeDeck({
      format: 'Commander',
      commander: makeCard({ name: 'Magda, Brazen Outlaw', colorIdentity: ['R'], typeLine: 'Legendary Creature' }),
      mainboard: [
        makeCard({ name: 'Seven Dwarves', qty: 7, colorIdentity: ['R'] }),
        makeCard({ name: 'Mountain', qty: 92, typeLine: 'Basic Land — Mountain' }),
      ],
    });
    assert.equal(validateDeckRules(dwarvesDeck).valid, true);
  });
});

describe('4. Playability & EDHPowerLevel Analytics', () => {
  it('distinguishes transform-into-land cards from modal DFC lands', () => {
    const deck = makeDeck({
      commander: makeCard({
        name: 'Ojer Axonil, Deepest Might // Temple of Power',
        typeLine: 'Legendary Creature — God // Land',
        layout: 'transform',
        cmc: 4,
        manaCost: '{2}{R}{R}',
        colorIdentity: ['R'],
      }),
      mainboard: [
        makeCard({
          name: 'Growing Rites of Itlimoc // Itlimoc, Cradle of the Sun',
          typeLine: 'Legendary Enchantment // Legendary Land',
          layout: 'transform',
          cmc: 3,
          manaCost: '{2}{G}',
          colorIdentity: ['G'],
        }),
        makeCard({ name: 'Mountain', typeLine: 'Basic Land — Mountain', cmc: 0, qty: 35 }),
      ],
    });
    const report = computeDeckPlayabilityReport(deck);
    assert.equal(report.commanderCmc, 4);
    assert.equal(report.totalLandsInLibrary, 35);
  });

  it('correctly computes {C} pips, repeated hybrid pips, and Phyrexian mana', () => {
    const deck = makeDeck({
      format: 'Commander',
      commander: makeCard({ name: 'Omnath', colorIdentity: ['R', 'G'], cmc: 4, manaCost: '{2}{R}{G}' }),
      mainboard: [
        makeCard({ name: 'Thought-Knot Seer', typeLine: 'Creature — Eldrazi', cmc: 4, manaCost: '{3}{C}' }),
        makeCard({ name: 'Deus of Calamity', typeLine: 'Creature — Spirit Avatar', cmc: 5, manaCost: '{R/G}{R/G}{R/G}{R/G}{R/G}' }),
        makeCard({ name: 'Dismember', typeLine: 'Instant', cmc: 3, manaCost: '{1}{B/P}{B/P}' }),
        makeCard({ name: 'Forest', typeLine: 'Basic Land — Forest', cmc: 0, qty: 3 }),
        makeCard({ name: 'Dummy Artifact', typeLine: 'Artifact', cmc: 2, manaCost: '{2}', qty: 93 }),
      ],
    });
    const report = computeDeckPlayabilityReport(deck);
    assert.equal(report.cardRows.find((r) => r.name === 'Thought-Knot Seer')!.probOnCurve, 0);
    assert.equal(report.cardRows.find((r) => r.name === 'Deus of Calamity')!.probOnCurve, 0);
    assert.ok(report.cardRows.find((r) => r.name === 'Dismember')!.probOnCurve > 0);
  });

  it('filters off-color fetchland sources and excludes Maze of Ith from {C} mana producers', () => {
    const deck = makeDeck({
      commander: makeCard({ name: 'Heliod, Sun-Crowned', colorIdentity: ['W'], cmc: 3, manaCost: '{2}{W}' }),
      mainboard: [
        makeCard({ name: 'Flooded Strand', typeLine: 'Land', cmc: 0 }),
        makeCard({ name: 'Maze of Ith', typeLine: 'Land', cmc: 0, oracleText: '{T}: Untap target attacking creature.' }),
        makeCard({ name: 'Plains', typeLine: 'Basic Land — Plains', cmc: 0, qty: 35 }),
      ],
    });
    const report = computeDeckPlayabilityReport(deck);
    assert.equal(report.landSources.B, 0);
    assert.equal(report.landSources.C, 0);
  });
});

describe('5. Firestore Serialization, Compaction & Backup Validation', () => {
  it('strips undefined inside arrays while preserving Date instances', () => {
    const cleaned = stripUndefined({ tags: ['a', undefined, 'b'], dt: new Date('2026-01-01T00:00:00Z') });
    assert.deepEqual(cleaned.tags, ['a', 'b']);
    assert.ok(cleaned.dt instanceof Date);
  });

  it('normalizes malformed backup entries safely and preserves initialPrice=0 & partnerCommander', () => {
    const meta = DEFAULT_PROFILE_META('Test', 't@t.com');
    const normalized = normalizeBackupOrV1Data(
      {
        collection: [
          null,
          { name: 'Free Promo', qty: 'two', cmc: 'X', priceEur: 5, initialPrice: 0, cardmarketUrl: 'javascript:evil()' },
        ],
        wishlist: [null],
        decks: [{ name: 'Partner Deck', commander: null, partnerCommander: { name: 'Kraum' }, mainboard: [null] }],
      },
      meta
    );
    assert.equal(normalized.cards.length, 1);
    assert.equal(Number.isNaN(normalized.cards[0].qty), false);
    assert.equal(Number.isNaN(normalized.cards[0].cmc), false);
    assert.equal(normalized.cards[0].initialPrice, 0);
    assert.equal(normalized.cards[0].cardmarketUrl, undefined);
    assert.equal(normalized.decks[0].partnerCommander?.name, 'Kraum');
  });

  it('validates backup payloads and rejects empty or invalid shapes', () => {
    assert.equal(validateBackupPayload(null).valid, false);
    assert.equal(validateBackupPayload({ foo: 'bar' }).valid, false);
    assert.equal(validateBackupPayload({ collection: [], wishlist: [], decks: [] }).valid, true);
  });

  it('compacts deck version snapshots and sanitizes public shares', () => {
    const heavyCard = makeCard({
      name: 'Sol Ring',
      oracleText: 'Tap to add two colorless mana',
      notes: 'Private note',
      legalities: { commander: 'legal' },
    });
    const deck = makeDeck({
      folderId: 'folder_1',
      mainboard: [heavyCard],
      maybeboard: [heavyCard],
      versions: Array.from({ length: 25 }).map((_, i) => ({
        id: `v_${i}`,
        label: `v${i}`,
        createdAt: i,
        totalCards: 1,
        mainboard: [heavyCard],
        sideboard: [],
        maybeboard: [],
      })),
    });

    const compacted = compactDeckForStorage(deck);
    assert.ok((compacted.versions?.length || 0) <= 20);
    assert.equal(compacted.versions?.[0].mainboard[0].notes, undefined);
    // Analytics & legality fields are preserved in version snapshots so restores stay intact
    assert.equal(compacted.versions?.[0].mainboard[0].oracleText, 'Tap to add two colorless mana');
    assert.deepEqual(compacted.versions?.[0].mainboard[0].legalities, { commander: 'legal' });

    const shared = sanitizeDeckForPublicShare(deck);
    assert.deepEqual(shared.versions, []);
    assert.equal(shared.folderId, undefined);
    assert.deepEqual(shared.maybeboard, []);
    assert.equal(shared.mainboard[0].notes, undefined);
  });
});

describe('6. Spellbook Combos & Cloudflare Proxy Worker', () => {
  it('does not suggest illegal colored combos to Colorless Commanders in fallback mode', async () => {
    const origFetch = globalThis.fetch;
    globalThis.fetch = async () => {
      throw new Error('offline');
    };
    try {
      const deck = makeDeck({
        id: 'colorless_test',
        commander: makeCard({ name: 'Kozilek, the Great Distortion', colorIdentity: [], cmc: 10, manaCost: '{8}{C}{C}' }),
        mainboard: [
          makeCard({ name: 'Basalt Monolith', colorIdentity: [], cmc: 3, typeLine: 'Artifact' }),
        ],
      });
      const res = await findDeckCombosSpellbook(deck, true);
      assert.equal(res.almostIncluded.filter((c) => c.identity.length > 0).length, 0);
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  it('enforces CORS allowlist, 403 on evil origin, 400 on invalid JSON, and 413 on oversized body', async () => {
    const corsEnv = { ALLOWED_ORIGINS: 'https://test-3f434.web.app' };

    const evilReq = new Request('https://arcanevault.example/api/spellbook/find-my-combos/', {
      method: 'OPTIONS',
      headers: { Origin: 'https://evil-attacker.example' },
    });
    const evilRes = await worker.fetch(evilReq, corsEnv);
    assert.equal(evilRes.status, 403);
    assert.notEqual(evilRes.headers.get('Access-Control-Allow-Origin'), 'https://evil-attacker.example');

    const okReq = new Request('https://arcanevault.example/api/spellbook/find-my-combos/', {
      method: 'OPTIONS',
      headers: { Origin: 'https://test-3f434.web.app' },
    });
    const okRes = await worker.fetch(okReq, corsEnv);
    assert.equal(okRes.status, 204);
    assert.equal(okRes.headers.get('Access-Control-Allow-Origin'), 'https://test-3f434.web.app');

    const badJsonReq = new Request('https://arcanevault.example/api/spellbook/find-my-combos/', {
      method: 'POST',
      headers: { Origin: 'https://test-3f434.web.app', 'Content-Type': 'application/json' },
      body: '{not-valid-json',
    });
    const badJsonRes = await worker.fetch(badJsonReq, corsEnv);
    assert.equal(badJsonRes.status, 400);

    const bigReq = new Request('https://arcanevault.example/api/spellbook/find-my-combos/', {
      method: 'POST',
      headers: { Origin: 'https://test-3f434.web.app', 'Content-Type': 'application/json' },
      body: 'x'.repeat(130 * 1024),
    });
    const bigRes = await worker.fetch(bigReq, corsEnv);
    assert.equal(bigRes.status, 413);
  });

  it('maps Spellbook bracket tags correctly', () => {
    assert.equal(getComboBracketInfo('E').code, 'E');
    assert.equal(getComboBracketInfo('R').code, 'R');
    assert.equal(getComboBracketInfo('B').code, 'B');
  });
});

describe('7. Scryfall Price Calculation, Resolution & Sync', () => {
  it('computes hybrid, cardmarket_live, and tcgplayer prices from snapshot', () => {
    const snap = { eur: 10, eurFoil: 25, usd: 12, usdFoil: 30 };
    assert.equal(computePriceFromSnapshot(snap, false, { priceSource: 'hybrid', usdToEurRate: 0.9, autoSyncEnabled: true, currency: 'EUR' }), 10);
    assert.equal(computePriceFromSnapshot(snap, true, { priceSource: 'cardmarket_live', usdToEurRate: 0.9, autoSyncEnabled: true, currency: 'EUR' }), 25);
    assert.equal(computePriceFromSnapshot(snap, false, { priceSource: 'tcgplayer', usdToEurRate: 0.9, autoSyncEnabled: true, currency: 'EUR' }), 10.8);
  });

  it('initializes producedMana to [] on non-mana cards and preserves foil in wishlist mapping', () => {
    const mockScryfall: ScryfallCard = {
      id: '00000000-0000-0000-0000-000000000001',
      name: 'Lightning Bolt',
      set: 'lea',
      set_name: 'Alpha',
      collector_number: '161',
      rarity: 'common',
      type_line: 'Instant',
      mana_cost: '{R}',
      cmc: 1,
      colors: ['R'],
      color_identity: ['R'],
      oracle_text: 'Lightning Bolt deals 3 damage to any target.',
      edhrec_rank: 50,
      reserved: false,
      prices: { eur: '1.00', eur_foil: '5.00', usd: '1.50' },
    };
    const dc = scryfallToDeckCard(mockScryfall);
    assert.deepEqual(dc.producedMana, []);

    const wlFoil = scryfallToWishlistBase(mockScryfall, 'wish_main', 1, undefined, true);
    assert.equal(wlFoil.foil, true);
    assert.equal(wlFoil.priceEur, 5);
  });

  it('preserves full split-card names (Wear // Tear) during batch resolution', async () => {
    const origFetch = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('/cards/collection')) {
        const body = JSON.parse(String(init?.body || '{}'));
        const matched = body.identifiers
          .filter((id: { name?: string }) => id.name === 'Wear // Tear')
          .map(() => ({
            id: '11111111-1111-1111-1111-111111111111',
            name: 'Wear // Tear',
            set: 'dgm',
            set_name: "Dragon's Maze",
            collector_number: '135',
            rarity: 'uncommon',
            type_line: 'Instant // Instant',
            cmc: 3,
          }));
        return new Response(JSON.stringify({ data: matched }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      return new Response('{}', { status: 404 });
    }) as typeof fetch;
    try {
      const lookup = await resolveScryfallEntriesBatch([{ name: 'Wear // Tear' }]);
      const resolved = findResolvedCard({ name: 'Wear // Tear' }, lookup);
      assert.equal(resolved?.name, 'Wear // Tear');
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  it('syncAllVaultPrices preserves previousPriceEur when price is unchanged and hydrates cmc=0', async () => {
    const origFetch = globalThis.fetch;
    globalThis.fetch = (async () =>
      new Response(
        JSON.stringify({
          data: [
            {
              id: '33333333-3333-3333-3333-333333333333',
              name: 'Mox Opal',
              set: 'som',
              set_name: 'Scars of Mirrodin',
              collector_number: '179',
              rarity: 'mythic',
              type_line: 'Legendary Artifact',
              cmc: 0,
              colors: [],
              color_identity: [],
              prices: { eur: '80.00', usd: '90.00' },
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )) as typeof fetch;
    try {
      const res = await syncAllVaultPrices(
        [
          {
            id: 'c1',
            scryfallId: '33333333-3333-3333-3333-333333333333',
            name: 'Mox Opal',
            setCode: 'SOM',
            foil: false,
            condition: 'NM',
            qty: 1,
            priceEur: 80,
            previousPriceEur: 70,
            albumId: 'album_main',
            addedAt: 1,
          },
        ],
        [],
        [],
        { priceSource: 'hybrid', usdToEurRate: 0.92, autoSyncEnabled: true, currency: 'EUR' }
      );
      assert.equal(res.collection[0].cmc, 0);
      assert.equal(res.collection[0].previousPriceEur, 70);
    } finally {
      globalThis.fetch = origFetch;
    }
  });
});

describe('8. Zustand Store (useVaultStore) Integrity', () => {
  it('addCardsBulk preserves pre-existing duplicate-key cards without data loss', async () => {
    useVaultStore.setState({
      user: null,
      isDemo: true,
      collection: [
        { id: 'c1', name: 'Sol Ring', setCode: 'CMM', foil: false, condition: 'NM', language: 'IT', qty: 2, priceEur: 1.5, albumId: 'album_main', addedAt: 1 },
        { id: 'c2', name: 'Sol Ring', setCode: 'CMM', foil: false, condition: 'NM', language: 'IT', qty: 3, priceEur: 1.5, albumId: 'album_main', addedAt: 2 },
      ],
    });
    await useVaultStore.getState().addCardsBulk([
      { id: 'c3', name: 'Arcane Signet', setCode: 'ELD', foil: false, condition: 'NM', language: 'IT', qty: 1, priceEur: 1.0, albumId: 'album_main', addedAt: 3 },
    ]);
    const totalSolRings = useVaultStore
      .getState()
      .collection.filter((c) => c.name === 'Sol Ring')
      .reduce((s, c) => s + c.qty, 0);
    assert.equal(totalSolRings, 5);
  });

  it('loadDemoDataIntoVault always creates unique card IDs across repeated loads', async () => {
    useVaultStore.setState({
      user: null,
      isDemo: true,
      collection: [],
      wishlist: [],
      decks: [],
    });
    await useVaultStore.getState().loadDemoDataIntoVault();
    const firstCard = useVaultStore.getState().collection[0];
    await useVaultStore.getState().updateCard({ ...firstCard, condition: 'LP' });
    await useVaultStore.getState().loadDemoDataIntoVault();
    const ids = useVaultStore.getState().collection.map((c) => c.id);
    assert.equal(ids.length, new Set(ids).size);
  });

  it('runGlobalPriceSync preserves cards added concurrently while sync is in flight', async () => {
    const origFetch = globalThis.fetch;
    useVaultStore.setState({
      user: null,
      isDemo: true,
      collection: [
        {
          id: 'c_old',
          scryfallId: '44444444-4444-4444-4444-444444444444',
          name: 'Sol Ring',
          setCode: 'CMM',
          foil: false,
          condition: 'NM',
          qty: 1,
          priceEur: 1.0,
          albumId: 'album_main',
          addedAt: 1,
        },
      ],
      wishlist: [],
      decks: [],
    });

    globalThis.fetch = (async () => {
      // Simulate user adding a brand-new card mid-sync!
      await useVaultStore.getState().addCard({
        name: 'Rhystic Study',
        setCode: 'WOT',
        foil: false,
        condition: 'NM',
        qty: 1,
        priceEur: 35,
        albumId: 'album_main',
      });
      return new Response(
        JSON.stringify({
          data: [
            {
              id: '44444444-4444-4444-4444-444444444444',
              name: 'Sol Ring',
              set: 'cmm',
              set_name: 'Commander Masters',
              collector_number: '410',
              rarity: 'uncommon',
              type_line: 'Artifact',
              cmc: 1,
              prices: { eur: '2.50', usd: '2.80' },
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }) as typeof fetch;

    try {
      await useVaultStore.getState().runGlobalPriceSync(true);
      const col = useVaultStore.getState().collection;
      assert.equal(col.length, 2, 'Concurrent card addition must NOT be overwritten by sync!');
      assert.equal(col.find((c) => c.name === 'Sol Ring')?.priceEur, 2.5);
      assert.equal(col.find((c) => c.name === 'Rhystic Study')?.priceEur, 35);
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  it('restoreJsonBackup rejects invalid payloads without wiping existing collection', async () => {
    useVaultStore.setState({
      user: null,
      isDemo: true,
      collection: [
        { id: 'keep_1', name: 'Black Lotus', setCode: 'LEA', foil: false, condition: 'NM', qty: 1, priceEur: 50000, albumId: 'album_main', addedAt: 1 },
      ],
      wishlist: [],
      decks: [],
    });
    await assert.rejects(() => useVaultStore.getState().restoreJsonBackup({ garbage: true }));
    assert.equal(useVaultStore.getState().collection.length, 1);
    assert.equal(useVaultStore.getState().collection[0].name, 'Black Lotus');
  });
});

describe('9. Deck Balance Engine, Smart Suggestions & AI Worker Routes', () => {
  it('classifies multi-role cards, MDFC lands, Toxic Deluge, Exploration, and custom groups', () => {
    const jeskas = inferCardStrategicRoles({
      name: "Jeska's Will",
      typeLine: 'Sorcery',
      cmc: 3,
      oracleText:
        'Choose one — Add {R} for each card in target opponent’s hand; or Exile the top three cards of your library. You may play them this turn.',
    });
    assert.ok(jeskas.includes('ramp'));
    assert.ok(jeskas.includes('draw'));

    const deluge = inferCardStrategicRoles({
      name: 'Toxic Deluge',
      typeLine: 'Sorcery',
      cmc: 3,
      oracleText: 'As an additional cost to cast this spell, pay X life. All creatures get -X/-X until end of turn.',
    });
    assert.ok(deluge.includes('wipe'));

    const exploration = inferCardStrategicRoles({
      name: 'Exploration',
      typeLine: 'Enchantment',
      cmc: 1,
      oracleText: 'You may play an additional land on each of your turns.',
    });
    assert.ok(exploration.includes('ramp'));

    const balaGed = inferCardStrategicRoles({
      name: 'Bala Ged Recovery // Bala Ged Sanctuary',
      typeLine: 'Sorcery // Land',
      layout: 'modal_dfc',
      cmc: 3,
      oracleText: 'Return target card from your graveyard to your hand.',
    });
    assert.ok(balaGed.includes('land'));
    assert.ok(balaGed.includes('recursion'));

    const heroic = inferCardStrategicRoles({
      name: 'Heroic Intervention',
      typeLine: 'Instant',
      cmc: 2,
      oracleText: 'Permanents you control gain hexproof and indestructible until end of turn.',
    });
    assert.ok(heroic.includes('protection'));
  });

  it('adapts targets by archetype and does not penalize non-blue decks for 0 counters', () => {
    const deck = makeDeck({
      format: 'Commander',
      commander: makeCard({ name: 'Xenagos, God of Revels', colorIdentity: ['R', 'G'], cmc: 5, typeLine: 'Legendary Enchantment Creature — God' }),
      mainboard: [
        makeCard({ name: 'Forest', typeLine: 'Basic Land — Forest', cmc: 0, qty: 20, producedMana: ['G'] }),
        makeCard({ name: 'Mountain', typeLine: 'Basic Land — Mountain', cmc: 0, qty: 16, producedMana: ['R'] }),
        makeCard({ name: 'Sol Ring', typeLine: 'Artifact', cmc: 1, oracleText: '{T}: Add {C}{C}.' }),
      ],
    });
    const aggroReport = computeDeckBalanceReport(deck, { archetype: 'aggro' });
    const rampReport = computeDeckBalanceReport(deck, { archetype: 'ramp' });

    assert.ok(rampReport.recommendedLands.ideal > aggroReport.recommendedLands.ideal);
    const counterCat = aggroReport.categories.find((c) => c.key === 'counter');
    assert.equal(counterCat?.optional, true);
    assert.equal(counterCat?.status, 'ok');
  });

  it('finds on-color legal Vault suggestions and builds budget Scryfall queries', () => {
    const deck = makeDeck({
      format: 'Commander',
      commander: makeCard({ name: 'Lathril, Blade of the Elves', colorIdentity: ['B', 'G'], cmc: 4, typeLine: 'Legendary Creature — Elf Noble' }),
      mainboard: [
        makeCard({ name: 'Sol Ring', typeLine: 'Artifact', cmc: 1, oracleText: '{T}: Add {C}{C}.' }),
      ],
    });
    const vault: CardRecord[] = [
      {
        id: 'v1',
        name: 'Cultivate',
        setCode: 'CMM',
        foil: false,
        condition: 'NM',
        qty: 2,
        priceEur: 0.8,
        albumId: 'a1',
        addedAt: 1,
        typeLine: 'Sorcery',
        cmc: 3,
        colorIdentity: ['G'],
        oracleText: 'Search your library for up to two basic land cards, reveal those cards, put one onto the battlefield tapped and the other into your hand, then shuffle.',
        legalities: { commander: 'legal' },
      },
      {
        id: 'v2',
        name: 'Smothering Tithe',
        setCode: 'CMM',
        foil: false,
        condition: 'NM',
        qty: 1,
        priceEur: 25,
        albumId: 'a1',
        addedAt: 1,
        typeLine: 'Enchantment',
        cmc: 4,
        colorIdentity: ['W'],
        oracleText: 'Whenever an opponent draws a card, that player may pay {2}. If the player doesn’t, you create a Treasure token.',
        legalities: { commander: 'legal' },
      },
      {
        id: 'v3',
        name: 'Sol Ring',
        setCode: 'CMM',
        foil: false,
        condition: 'NM',
        qty: 3,
        priceEur: 1.5,
        albumId: 'a1',
        addedAt: 1,
        typeLine: 'Artifact',
        cmc: 1,
        colorIdentity: [],
        oracleText: '{T}: Add {C}{C}.',
        legalities: { commander: 'legal' },
      },
    ];

    const res = findVaultSuggestionsForNeed(deck, vault, { role: 'ramp' });
    assert.equal(res.length, 1);
    assert.equal(res[0].name, 'Cultivate');
    assert.equal(res[0].ownedQty, 2);

    const q = buildScryfallSuggestionQuery(deck, { role: 'draw' }, 5);
    assert.ok(q.primary.includes('f:commander'));
    assert.ok(q.primary.includes('id<=bg'));
    assert.ok(q.primary.includes('eur<=5'));
  });

  it('handles /api/ai/status, auth enforcement, CORS, 404, and validation safely in Cloudflare Worker', async () => {
    const statusNoKey = await worker.fetch(
      new Request('https://arcanevault2.ricfio90.workers.dev/api/ai/status', {
        method: 'GET',
        headers: { Origin: 'https://arcanevault2.ricfio90.workers.dev' },
      }),
      {}
    );
    assert.equal(statusNoKey.status, 200);
    const jsonNoKey = await statusNoKey.json();
    assert.equal(jsonNoKey.configured, false);

    const statusWithKey = await worker.fetch(
      new Request('https://arcanevault2.ricfio90.workers.dev/api/ai/status', {
        method: 'GET',
        headers: { Origin: 'https://arcanevault2.ricfio90.workers.dev' },
      }),
      { GEMINI_API_KEY: 'secret_test_key' }
    );
    const jsonWithKey = await statusWithKey.json();
    assert.equal(jsonWithKey.configured, true);
    assert.equal(JSON.stringify(jsonWithKey).includes('secret_test_key'), false);

    // 1. Missing Origin on POST -> 403
    const missingOrigin = await worker.fetch(
      new Request('https://arcanevault2.ricfio90.workers.dev/api/ai/deck-review', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ deck: { cards: [] } }),
      }),
      { GEMINI_API_KEY: 'secret_test_key', ALLOW_UNAUTHENTICATED_AI: 'true' }
    );
    assert.equal(missingOrigin.status, 403);

    // 2. Localhost Origin against prod worker without ALLOW_LOCALHOST_ORIGINS -> 403
    const localhostProd = await worker.fetch(
      new Request('https://arcanevault2.ricfio90.workers.dev/api/ai/deck-review', {
        method: 'POST',
        headers: {
          Origin: 'http://localhost:5173',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ deck: { cards: [] } }),
      }),
      { GEMINI_API_KEY: 'secret_test_key', ALLOW_UNAUTHENTICATED_AI: 'true' }
    );
    assert.equal(localhostProd.status, 403);

    // 3. Missing Bearer token on AI endpoints -> 401 UNAUTHORIZED
    const unauthReview = await worker.fetch(
      new Request('https://arcanevault2.ricfio90.workers.dev/api/ai/deck-review', {
        method: 'POST',
        headers: {
          Origin: 'https://arcanevault2.ricfio90.workers.dev',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ deck: { cards: [] } }),
      }),
      { GEMINI_API_KEY: 'secret_test_key' }
    );
    assert.equal(unauthReview.status, 401);

    const unauthWizard = await worker.fetch(
      new Request('https://arcanevault2.ricfio90.workers.dev/api/ai/deck-wizard', {
        method: 'POST',
        headers: {
          Origin: 'https://arcanevault2.ricfio90.workers.dev',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ mode: 'ideas', format: 'Commander' }),
      }),
      { GEMINI_API_KEY: 'secret_test_key' }
    );
    assert.equal(unauthWizard.status, 401);

    // 4. Unknown /api/* route -> 404 JSON
    const unknownApi = await worker.fetch(
      new Request('https://arcanevault2.ricfio90.workers.dev/api/does-not-exist', {
        method: 'GET',
        headers: { Origin: 'https://arcanevault2.ricfio90.workers.dev' },
      }),
      {}
    );
    assert.equal(unknownApi.status, 404);

    // 5. Validation & missing API key when ALLOW_UNAUTHENTICATED_AI is enabled
    const reviewNoKey = await worker.fetch(
      new Request('https://arcanevault2.ricfio90.workers.dev/api/ai/deck-review', {
        method: 'POST',
        headers: {
          Origin: 'https://arcanevault2.ricfio90.workers.dev',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ deck: { cards: [] } }),
      }),
      { ALLOW_UNAUTHENTICATED_AI: 'true' }
    );
    assert.equal(reviewNoKey.status, 503);

    const reviewBadPayload = await worker.fetch(
      new Request('https://arcanevault2.ricfio90.workers.dev/api/ai/deck-review', {
        method: 'POST',
        headers: {
          Origin: 'https://arcanevault2.ricfio90.workers.dev',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ nope: true }),
      }),
      { GEMINI_API_KEY: 'secret_test_key', ALLOW_UNAUTHENTICATED_AI: 'true' }
    );
    assert.equal(reviewBadPayload.status, 400);

    const wizardNoKey = await worker.fetch(
      new Request('https://arcanevault2.ricfio90.workers.dev/api/ai/deck-wizard', {
        method: 'POST',
        headers: {
          Origin: 'https://arcanevault2.ricfio90.workers.dev',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ mode: 'ideas', format: 'Commander' }),
      }),
      { ALLOW_UNAUTHENTICATED_AI: 'true' }
    );
    assert.equal(wizardNoKey.status, 503);

    const wizardBadMode = await worker.fetch(
      new Request('https://arcanevault2.ricfio90.workers.dev/api/ai/deck-wizard', {
        method: 'POST',
        headers: {
          Origin: 'https://arcanevault2.ricfio90.workers.dev',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ mode: 'unknown_mode' }),
      }),
      { GEMINI_API_KEY: 'secret_test_key', ALLOW_UNAUTHENTICATED_AI: 'true' }
    );
    assert.equal(wizardBadMode.status, 400);
  });

  it('computes exact legal slot sums for Commander, Partner, Standard, and Casual in AI Wizard', () => {
    const sum = (s: ReturnType<typeof getDefaultSlotsForFormat>) =>
      s.lands + s.ramp + s.draw + s.removal + s.wipe + s.protection + s.core;

    assert.equal(sum(getDefaultSlotsForFormat('Commander', 'balanced', false)), 99);
    assert.equal(sum(getDefaultSlotsForFormat('Commander', 'ramp', true)), 98);
    assert.equal(sum(getDefaultSlotsForFormat('Standard', 'aggro', false)), 60);
    assert.equal(sum(getDefaultSlotsForFormat('Casual', 'midrange', false)), 40);

    const normalized = normalizeSlotDistribution(
      { lands: 40, ramp: 12, draw: 12, removal: 10, wipe: 4, protection: 4, core: 40 },
      'Commander',
      'control',
      false
    );
    assert.equal(sum(normalized), 99);

    // Extreme values on 40-card Casual deck must still converge to exact target (40)
    const extremeCasual = normalizeSlotDistribution(
      { lands: 40, ramp: 30, draw: 30, removal: 30, wipe: 20, protection: 20, core: 50 },
      'Casual',
      'aggro',
      false
    );
    assert.equal(sum(extremeCasual), 40);
    assert.ok(Object.values(extremeCasual).every((v) => Number.isFinite(v) && v >= 0));
  });

  it('sanitizes Firestore doc IDs and strips prototype-pollution keys', () => {
    const clean = stripUndefined(
      JSON.parse('{"name":"Sol Ring","__proto__":{"polluted":true},"constructor":{"bad":1},"nested":{"prototype":"x","ok":42}}')
    ) as Record<string, unknown>;
    assert.equal(clean.name, 'Sol Ring');
    assert.equal(Object.prototype.hasOwnProperty.call(clean, '__proto__'), false);
    assert.equal(Object.prototype.hasOwnProperty.call(clean, 'constructor'), false);
    assert.deepEqual(clean.nested, { ok: 42 });

    assert.equal(sanitizeFirestoreDocId('../evil/path', 'card').includes('/'), false);
    assert.equal(sanitizeFirestoreDocId('..', 'card').startsWith('card_'), true);
    assert.equal(sanitizeFirestoreDocId('valid_id-123', 'card'), 'valid_id-123');

    const normalized = normalizeBackupOrV1Data(
      {
        collection: [{ id: 'a/b/c', name: 'Sol Ring', qty: 999999 }],
        decks: [{ id: '../deck', name: 'My Deck', mainboard: [] }],
      },
      DEFAULT_PROFILE_META()
    );
    assert.equal(normalized.cards[0].id.includes('/'), false);
    assert.equal(normalized.cards[0].qty <= 9999, true);
    assert.equal(normalized.decks[0].id.includes('/'), false);
  });

  it('guards saveMeta/recordValueSnapshot when authenticated user meta is not hydrated yet', async () => {
    const prevState = useVaultStore.getState();
    try {
      const mockUser = { uid: 'u1', email: 'a@b.com', displayName: 'Tester' } as never;
      useVaultStore.setState({
        user: mockUser,
        isDemo: false,
        metaHydrated: false,
        meta: { ...DEFAULT_PROFILE_META(), displayName: 'Original' },
        collection: [
          {
            id: 'c1',
            name: 'Sol Ring',
            setCode: 'CMM',
            foil: false,
            condition: 'NM',
            qty: 1,
            priceEur: 2,
            albumId: 'album_main',
            addedAt: 1,
          },
        ],
      });
      await useVaultStore.getState().recordValueSnapshot();
      assert.equal(useVaultStore.getState().meta.valueHistory.length, 0);
    } finally {
      useVaultStore.setState(prevState);
    }
  });

  it('updates price on first global sync even for cards initially missing scryfallId', async () => {
    const prevState = useVaultStore.getState();
    const origFetch = globalThis.fetch;
    try {
      globalThis.fetch = (async () =>
        new Response(
          JSON.stringify({
            data: [
              {
                id: 'scry-new-uuid',
                name: 'Sol Ring',
                set: 'cmm',
                set_name: 'Commander Masters',
                collector_number: '410',
                rarity: 'uncommon',
                type_line: 'Artifact',
                mana_cost: '{1}',
                cmc: 1,
                colors: [],
                color_identity: [],
                prices: { eur: '2.50', eur_foil: '5.00', usd: '2.70', usd_foil: '5.50' },
                legalities: { commander: 'legal' },
              },
            ],
            not_found: [],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        )) as typeof fetch;

      useVaultStore.setState({
        user: null,
        isDemo: true,
        metaHydrated: true,
        meta: DEFAULT_PROFILE_META(),
        collection: [
          {
            id: 'c_no_scry',
            name: 'Sol Ring',
            setCode: 'CMM',
            foil: false,
            condition: 'NM',
            qty: 1,
            priceEur: 0.5,
            albumId: 'album_main',
            addedAt: 1,
          },
        ],
        wishlist: [],
        decks: [],
      });

      await useVaultStore.getState().runGlobalPriceSync();
      const synced = useVaultStore.getState().collection.find((c) => c.id === 'c_no_scry');
      assert.equal(synced?.priceEur, 2.5);
      assert.equal(synced?.scryfallId, 'scry-new-uuid');
    } finally {
      globalThis.fetch = origFetch;
      useVaultStore.setState(prevState);
    }
  });

  it('fixes rainbow producedMana filtering, castability math, NaN/huge-N safety, and not_legal/banned checks in analytics', () => {
    // 1. Mono-green deck with Command Tower (5-color producedMana) should only count G, not W/U/B/R
    const monoGreen = makeDeck({
      format: 'Commander',
      commander: makeCard({ name: 'Azusa, Lost but Seeking', colorIdentity: ['G'], cmc: 3, manaCost: '{2}{G}' }),
      mainboard: [
        makeCard({
          name: 'Command Tower',
          typeLine: 'Land',
          cmc: 0,
          producedMana: ['W', 'U', 'B', 'R', 'G'],
          oracleText: "{T}: Add one mana of any color in your commander's color identity.",
        }),
        ...Array.from({ length: 35 }, (_, i) =>
          makeCard({
            id: `f_${i}`,
            name: 'Forest',
            typeLine: 'Basic Land — Forest',
            cmc: 0,
            producedMana: ['G'],
          })
        ),
        makeCard({
          name: 'Llanowar Elves',
          typeLine: 'Creature — Elf Druid',
          cmc: 1,
          manaCost: '{G}',
          colors: ['G'],
          colorIdentity: ['G'],
        }),
      ],
    });
    const report = computeDeckPlayabilityReport(monoGreen);
    assert.equal(report.landSources.W, 0);
    assert.equal(report.landSources.U, 0);
    assert.equal(report.landSources.G, 36);
    // Mono-color 1-drop castability must NOT square the probability of drawing a Forest!
    const elvesRow = report.cardRows.find((r) => r.name === 'Llanowar Elves');
    assert.ok(elvesRow && elvesRow.probOnCurve > 90);

    // 2. NaN/Infinity CMC and huge deck size must never hang or return NaN
    const weirdDeck = makeDeck({
      format: 'Casual',
      mainboard: [
        makeCard({ name: 'Weird Card', cmc: Number.NaN, qty: 1 }),
        makeCard({ name: 'Forest', typeLine: 'Basic Land — Forest', cmc: 0, qty: 50000 }),
      ],
    });
    const weirdReport = computeDeckPlayabilityReport(weirdDeck);
    assert.ok(Number.isFinite(weirdReport.avgCmc));
    assert.ok(Number.isFinite(weirdReport.powerScore));

    // 3. validateDeckRules rejects not_legal cards and evaluateCommanderBracket flags banned cards
    const illegalDeck = makeDeck({
      format: 'Commander',
      commander: makeCard({ name: 'Talrand, Sky Summoner', colorIdentity: ['U'], cmc: 4 }),
      mainboard: [
        makeCard({
          name: 'Black Lotus',
          typeLine: 'Artifact',
          cmc: 0,
          legalities: { commander: 'banned' },
        }),
        makeCard({
          name: 'Unfinity Unset Card',
          typeLine: 'Creature',
          cmc: 2,
          legalities: { commander: 'not_legal' },
        }),
      ],
    });
    const val = validateDeckRules(illegalDeck);
    assert.ok(val.errors.some((e) => e.toLowerCase().includes('bandit')));
    assert.ok(val.errors.some((e) => e.toLowerCase().includes('non legal')));

    const bracket = evaluateCommanderBracket(illegalDeck);
    assert.ok(bracket.bracket >= 4);
    assert.ok(bracket.reasons.some((r) => r.toLowerCase().includes('bannate') && r.includes('Black Lotus')));
  });

  it('handles Italian custom groups, MDFC lands, {C/W} pips, and strict resolveColorHex in mtgUtils', () => {
    const rolesItalian = inferCardStrategicRoles(
      makeCard({
        name: 'Custom Card',
        typeLine: 'Instant',
        customGroups: ['Pescata', 'Rimozioni', 'Protezione'],
      })
    );
    assert.ok(rolesItalian.includes('draw'));
    assert.ok(rolesItalian.includes('removal'));
    assert.ok(rolesItalian.includes('protection'));

    // CMC <= 3 MDFC land (Malakir Rebirth // Malakir Mire) must NOT be classified as ramp just because back face taps for mana
    const mdfcRoles = inferCardStrategicRoles(
      makeCard({
        name: 'Malakir Rebirth // Malakir Mire',
        typeLine: 'Instant // Land',
        cmc: 1,
        oracleText: 'Choose target creature. Until end of turn, it gains "When this creature dies, return it to the battlefield tapped."\n---\nMalakir Mire enters the battlefield tapped.\n{T}: Add {B}.',
      })
    );
    assert.equal(mdfcRoles.includes('ramp'), false);

    // {C/W} colorless hybrid pip
    const pips = parseColoredManaPips('{C/W}{2/U}{G}');
    assert.equal(pips.W, 0.5);
    assert.equal(pips.C, 0.5);
    assert.equal(pips.U, 1);
    assert.equal(pips.G, 1);

    // CSS injection rejected by resolveColorHex
    assert.equal(resolveColorHex('#ff00aa; background: url(javascript:alert(1))'), '#6366f1');
    assert.equal(resolveColorHex('#ff00aa'), '#ff00aa');
    assert.equal(resolveColorHex('emerald'), '#10b981');
  });

  it('fixes RFC-4180 mid-field CSV quotes, MP/HP/DMG condition round-trip, and leading-space CSV injection', () => {
    const csv = 'Name,Quantity,Condition,Purchase price\n"Kongming, ""Sleeping Dragon""",1,MP,EUR 12.50\n"Sol Ring",2,HP,USD 3.00\n"Lightning Bolt",1,DMG,1.50';
    const parsed = parseCsvImport(csv);
    assert.equal(parsed.entries.length, 3);
    assert.equal(parsed.entries[0].name, 'Kongming, "Sleeping Dragon"');
    assert.equal(parsed.entries[0].condition, 'MP');
    assert.equal(parsed.entries[0].priceEur, 12.5);
    assert.equal(parsed.entries[1].condition, 'HP');
    // USD 3.00 is accurately converted to EUR at 0.92 (2.76 EUR)
    assert.equal(parsed.entries[1].priceEur, 2.76);
    assert.equal(parsed.entries[2].condition, 'DMG');

    const exported = exportCollectionToCsv(
      [
        {
          id: 'inj',
          name: '  =HYPERLINK("http://evil")',
          setCode: 'TST',
          foil: false,
          condition: 'NM',
          qty: 1,
          priceEur: 1,
          albumId: 'a1',
          addedAt: 1,
        },
      ],
      [{ id: 'a1', name: 'Main', color: '#6366f1', icon: '📚' }]
    );
    assert.ok(exported.includes(`"'  =HYPERLINK`));
  });

  it('does not suggest Bant Emiel + Peregrine Drake combo to Azorius Commander', async () => {
    const origFetch = globalThis.fetch;
    try {
      globalThis.fetch = (async () => new Response('down', { status: 503 })) as typeof fetch;
      const azorius = makeDeck({
        format: 'Commander',
        commander: makeCard({ name: 'Brago, King Eternal', colorIdentity: ['W', 'U'], cmc: 4 }),
        mainboard: [makeCard({ name: 'Peregrine Drake', colorIdentity: ['U'], cmc: 5 })],
      });
      const scan = await findDeckCombosSpellbook(azorius, true);
      assert.equal(
        scan.almostIncluded.some((c) => c.cards.some((cc) => cc.name === 'Emiel the Blessed')),
        false
      );
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  it('enforces copy limits and blocks commander duplication during AI Wizard refinement', async () => {
    const origFetch = globalThis.fetch;
    try {
      const deck = makeDeck({
        format: 'Commander',
        commander: makeCard({ name: 'Atraxa, Praetors\' Voice', colorIdentity: ['W', 'U', 'B', 'G'], cmc: 4 }),
        mainboard: [
          makeCard({ id: 'c1', name: 'Sol Ring', cmc: 1, qty: 1 }),
          makeCard({ id: 'c2', name: 'Llanowar Elves', cmc: 1, qty: 1 }),
          makeCard({ id: 'c3', name: 'Opt', cmc: 1, qty: 1 }),
        ],
      });

      globalThis.fetch = (async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes('/api/ai/status')) {
          return new Response(
            JSON.stringify({ ok: true, configured: true, model: 'gemini-2.5-flash' }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }
        if (url.includes('/api/ai/deck-wizard')) {
          return new Response(
            JSON.stringify({
              model: 'gemini-2.5-flash',
              result: {
                summary: 'Test refine',
                replacements: [
                  { remove: 'Llanowar Elves', add: 'Sol Ring', qty: 1, role: 'Ramp', reason: 'Duplicate existing' },
                  { remove: 'Opt', add: "Atraxa, Praetors' Voice", qty: 1, role: 'Sinergia', reason: 'Duplicate commander' },
                ],
              },
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }
        return new Response(
          JSON.stringify({
            data: [
              {
                id: 'sr-1',
                name: 'Sol Ring',
                set: 'cmm',
                set_name: 'CMM',
                collector_number: '1',
                rarity: 'uncommon',
                type_line: 'Artifact',
                cmc: 1,
                colors: [],
                color_identity: [],
                prices: { eur: '1.00' },
                legalities: { commander: 'legal' },
              },
              {
                id: 'at-1',
                name: "Atraxa, Praetors' Voice",
                set: '2xm',
                set_name: '2XM',
                collector_number: '190',
                rarity: 'mythic',
                type_line: 'Legendary Creature',
                cmc: 4,
                colors: ['W', 'U', 'B', 'G'],
                color_identity: ['W', 'U', 'B', 'G'],
                prices: { eur: '15.00' },
                legalities: { commander: 'legal' },
              },
            ],
            not_found: [],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }) as typeof fetch;

      const res = await refineDraftDeckWithAi({
        deck,
        instruction: 'Migliora il mazzo',
        collection: [],
        vaultMode: 'ignore',
      });
      // Both replacements must be rejected (Sol Ring already at singleton cap 1, Atraxa is commander)
      assert.equal(res.appliedChanges.length, 0);
      assert.equal(res.deck.mainboard.find((c) => c.name === 'Sol Ring')?.qty, 1);
      assert.equal(res.deck.mainboard.some((c) => c.name === "Atraxa, Praetors' Voice"), false);
    } finally {
      globalThis.fetch = origFetch;
    }
  });
});

describe('11. Smart Card Name Search & Collection Matching', () => {
  it('matches punctuation-, accent-, and apostrophe-variant card names locally', () => {
    assert.equal(normalizeSearchText("Atraxa, Praetors' Voice"), 'atraxa praetors voice');
    assert.equal(matchesSearchQuery("Atraxa, Praetors' Voice", 'Atraxa Praetors Voice'), true);
    assert.equal(matchesSearchQuery("Lim-Dûl's Vault", "Lim-Dul's Vault"), true);
    assert.equal(matchesSearchQuery("L'Unico Anello", 'L\u2019Unico Anello'), true);
    assert.equal(matchesSearchQuery('Sol Ring CMM Commander Masters', 'Sol Ring CMM'), true);
    assert.equal(matchesSearchQuery('Lightning Bolt', 'Counterspell'), false);
  });

  it('sanitizes full card names and neutralizes Scryfall boolean/operator tokens', () => {
    assert.equal(sanitizeCardSearchInput('Fire / Ice'), 'Fire // Ice');
    assert.equal(buildSafeScryfallNameQuery('Fight or Flight', 'game:paper'), 'Fight "or" Flight game:paper');
    assert.equal(buildSafeScryfallNameQuery('Stand or Fall', 'game:paper'), 'Stand "or" Fall game:paper');
    assert.equal(
      buildSafeScryfallNameQuery('Circle of Protection: Red', 'game:paper'),
      'Circle of "Protection:" Red game:paper'
    );
    assert.equal(buildSafeScryfallNameQuery('Fire / Ice', 'game:paper'), '"Fire // Ice" game:paper');
    assert.equal(
      buildSafeScryfallNameQuery('Atraxa Praetors Voice', 'game:paper'),
      'Atraxa Praetors Voice game:paper'
    );
    assert.equal(stripDecklistDecorations('1x Sol Ring (CMM) 410 *F* #Ramp'), 'Sol Ring');
    assert.equal(
      stripDecklistDecorations('Fable of the Mirror-Breaker - Borderless'),
      'Fable of the Mirror-Breaker'
    );
    assert.equal(stripDecklistDecorations('1996 World Champion'), '1996 World Champion');
  });

  it('ranks exact full-name and face-name matches ahead of more popular partial matches', () => {
    const mk = (id: string, name: string, printed_name?: string): ScryfallCard => ({
      id,
      name,
      printed_name,
      set: 'cmm',
      set_name: 'CMM',
      collector_number: '1',
      rarity: 'common',
      type_line: 'Instant',
      cmc: 1,
    });
    const list = [
      mk('1', 'Ornithopter of Paradise'),
      mk('2', 'Sai, Master Thopterist'),
      mk('3', 'Opt'),
    ];
    const ranked = rankCardSearchResults(list, 'Opt');
    assert.equal(ranked[0].name, 'Opt');

    const splitRanked = rankCardSearchResults(
      [mk('a', 'Mossfire Valley'), mk('b', 'Fire // Ice')],
      'Fire'
    );
    assert.equal(splitRanked[0].name, 'Fire // Ice');

    const itRanked = rankCardSearchResults(
      [mk('x', 'Sol Talisman', 'Talismano Solare'), mk('y', 'Sol Ring', 'Anello Solare')],
      'Anello Solare'
    );
    assert.equal(itRanked[0].name, 'Sol Ring');
  });

  it('rescues exact matches buried by pagination and falls back on copy-pasted or misspelled full names', async () => {
    clearCardSearchCache();
    const origFetch = globalThis.fetch;
    try {
      const mkCard = (id: string, name: string): ScryfallCard => ({
        id,
        name,
        set: 'mh2',
        set_name: 'MH2',
        collector_number: '1',
        rarity: 'uncommon',
        type_line: 'Instant',
        cmc: 2,
      });

      const seenUrls: string[] = [];
      globalThis.fetch = (async (input: RequestInfo | URL) => {
        const url = String(input);
        seenUrls.push(url);
        const parsed = new URL(url);
        if (parsed.pathname === '/cards/search') {
          const q = parsed.searchParams.get('q') || '';
          if (q === 'Ice game:paper') {
            return new Response(
              JSON.stringify({
                data: [mkCard('1', 'Thought Vessel'), mkCard('2', 'Terramorphic Expanse')],
                has_more: true,
                total_cards: 500,
              }),
              { status: 200, headers: { 'Content-Type': 'application/json' } }
            );
          }
          if (q === '!"Ice" game:paper') {
            return new Response(
              JSON.stringify({
                data: [mkCard('fire-ice', 'Fire // Ice')],
                has_more: false,
                total_cards: 1,
              }),
              { status: 200, headers: { 'Content-Type': 'application/json' } }
            );
          }
          if (q === 'Sol Ring game:paper') {
            return new Response(
              JSON.stringify({
                data: [mkCard('sol-ring', 'Sol Ring')],
                has_more: false,
                total_cards: 1,
              }),
              { status: 200, headers: { 'Content-Type': 'application/json' } }
            );
          }
          return new Response(JSON.stringify({ status: 404, details: 'Not found' }), {
            status: 404,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        if (parsed.pathname === '/cards/named') {
          const fuzzy = parsed.searchParams.get('fuzzy') || '';
          if (fuzzy.toLowerCase().includes('sheoldred')) {
            return new Response(JSON.stringify(mkCard('sheoldred', 'Sheoldred, the Apocalypse')), {
              status: 200,
              headers: { 'Content-Type': 'application/json' },
            });
          }
          return new Response(JSON.stringify({ status: 404 }), { status: 404 });
        }
        return new Response(JSON.stringify({ status: 404 }), { status: 404 });
      }) as typeof fetch;

      // 1. Exact match rescue for "Ice"
      const iceCards = await searchCardsByName('Ice', { limit: 8 });
      assert.equal(iceCards[0]?.name, 'Fire // Ice');

      // 2. Stripped decklist format fallback for "1x Sol Ring (CMM) 410"
      const decklistCards = await searchCardsByName('1x Sol Ring (CMM) 410', { limit: 8 });
      assert.equal(decklistCards[0]?.name, 'Sol Ring');

      // 3. Fuzzy typo fallback for "Sheoldred the Apocalipse"
      const typoCards = await searchCardsByName('Sheoldred the Apocalipse', { limit: 8 });
      assert.equal(typoCards[0]?.name, 'Sheoldred, the Apocalypse');

      // 4. Cache hit avoids extra fetch calls
      const beforeCount = seenUrls.length;
      const cachedCards = await searchCardsByName('Ice', { limit: 8 });
      assert.equal(cachedCards[0]?.name, 'Fire // Ice');
      assert.equal(seenUrls.length, beforeCount);
    } finally {
      globalThis.fetch = origFetch;
      clearCardSearchCache();
    }
  });
});

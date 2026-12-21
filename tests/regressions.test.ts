import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import worker from '../proxy/spellbook-worker.js';
import {
  parseCsvImport,
  parseTxtDecklist,
  parseImportContentAuto,
  exportCollectionToCsv,
  exportDeckToTxt,
} from '../src/lib/parsers';
import {
  evaluateCommanderBracket,
  computeDeckPlayabilityReport,
  validateDeckRules,
  hypergeomAtLeast,
  hypergeomAtMost,
} from '../src/lib/analytics';
import {
  computePriceFromSnapshot,
  syncAllVaultPrices,
  searchCardsByName,
  clearCardSearchCache,
  fetchCardRulings,
  type ScryfallCard,
} from '../src/lib/scryfall';
import {
  resolveAiBaseUrl,
  runAiDeckReview,
  setLocalGeminiKey,
  clearLocalGeminiKey,
} from '../src/lib/aiDeckCoach';
import {
  generateVerifiedAiDeck,
  requestWizardIdeas,
  refineDraftDeckWithAi,
  getDefaultSlotsForFormat,
} from '../src/lib/aiDeckWizard';
import { computeDeckBalanceReport } from '../src/lib/deckBalance';
import {
  applyDeckCardReplacement,
  buildSwapTargetGroups,
  clearScryfallSuggestionCache,
  fetchScryfallSuggestionPageForNeed,
  findVaultSuggestionsForNeed,
  getDeckSlotStatus,
  getDefaultSwapTarget,
  reconcileVisibleSuggestionSlots,
  replaceSingleSuggestionSlot,
  type SmartCardSuggestion,
} from '../src/lib/deckSuggestions';
import { inferCardStrategicRoles, isBasicLandName } from '../src/lib/mtgUtils';
import {
  validateBackupPayload,
  normalizeBackupOrV1Data,
  sanitizeCardForFirestore,
  sanitizeDeckForFirestore,
  sanitizeDeckForPublicShare,
  sanitizeWishlistForFirestore,
  translateFirestoreSyncError,
  DEFAULT_PROFILE_META,
  MAX_JSON_BACKUP_BYTES,
  MAX_JSON_BACKUP_MB,
  FIRESTORE_MAX_BATCH_BYTES,
  FIRESTORE_MAX_CARD_BATCH_OPS,
  FIRESTORE_MAX_DECK_BATCH_OPS,
  chunkItemsByBatchLimits,
  shouldFlushFirestoreBatch,
} from '../src/lib/firestoreVault';
import { deriveVaultSyncState, useVaultStore } from '../src/store/useVaultStore';
import type { CardRecord, DeckCard, DeckRecord } from '../src/types/mtg';

function makeDeck(overrides: Partial<DeckRecord> = {}): DeckRecord {
  return {
    id: 'reg_deck',
    name: 'Regression Deck',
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
    id: `c_${overrides.name.replace(/\W+/g, '_')}`,
    qty: 1,
    cmc: 2,
    typeLine: 'Instant',
    ...overrides,
  };
}

function makeFakeJwt(kid: string): string {
  const b64u = (obj: unknown) => Buffer.from(JSON.stringify(obj)).toString('base64url');
  const now = Math.floor(Date.now() / 1000);
  const header = b64u({ alg: 'RS256', kid });
  const claims = b64u({
    aud: 'demo-test-project',
    iss: 'https://securetoken.google.com/demo-test-project',
    sub: 'attacker-uid',
    auth_time: now - 10,
    exp: now + 3600,
    iat: now - 10,
  });
  return `${header}.${claims}.AAAA`;
}

function installMockLocalStorage() {
  const store = new Map<string, string>();
  const ls = {
    get length() {
      return store.size;
    },
    key(i: number) {
      return Array.from(store.keys())[i] ?? null;
    },
    getItem(k: string) {
      return store.has(k) ? store.get(k)! : null;
    },
    setItem(k: string, v: string) {
      store.set(k, String(v));
    },
    removeItem(k: string) {
      store.delete(k);
    },
    clear() {
      store.clear();
    },
  };
  (globalThis as Record<string, unknown>).localStorage = ls;
  return { store, ls };
}

describe('12. Cloudflare Worker Security & Proxy Hardening', () => {
  it('enforces pre-auth IP rate limit and JWKS refresh cooldown against bogus kid spam', async () => {
    const origFetch = globalThis.fetch;
    let jwksFetches = 0;
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('securetoken@system.gserviceaccount.com')) {
        jwksFetches++;
        return new Response(JSON.stringify({ keys: [{ kid: 'legit-kid' }] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json', 'Cache-Control': 'max-age=3600' },
        });
      }
      return new Response('{}', { status: 200 });
    }) as typeof fetch;

    try {
      const statuses: number[] = [];
      for (let i = 0; i < 35; i++) {
        const req = new Request('https://arcanevault.example/api/ai/deck-review', {
          method: 'POST',
          headers: {
            Origin: 'https://arcanevault.example',
            'CF-Connecting-IP': '198.51.100.77',
            Authorization: `Bearer ${makeFakeJwt(`bogus-kid-${i}`)}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ deck: { cards: [] } }),
        });
        const res = await worker.fetch(req, { FIREBASE_PROJECT_ID: 'demo-test-project', GEMINI_API_KEY: 'dummy' });
        statuses.push(res.status);
      }
      assert.ok(statuses.includes(429), 'Pre-auth IP rate limit must return 429 on flood');
      assert.ok(jwksFetches <= 2, `JWKS refresh cooldown must cap outbound fetches, got ${jwksFetches}`);
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  it('maps upstream Gemini 401/403 errors to HTTP 503 instead of 401', async () => {
    const origFetch = globalThis.fetch;
    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ error: { message: 'API key invalid' } }), {
        status: 403,
        headers: { 'Content-Type': 'application/json' },
      })) as typeof fetch;

    try {
      const req = new Request('https://arcanevault.example/api/ai/deck-review', {
        method: 'POST',
        headers: {
          Origin: 'https://arcanevault.example',
          'CF-Connecting-IP': '198.51.100.88',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ deck: { cards: ['1x Sol Ring'] } }),
      });
      const res = await worker.fetch(req, {
        ALLOW_UNAUTHENTICATED_AI: 'true',
        GEMINI_API_KEY: 'bad-key',
      });
      assert.equal(res.status, 503);
      const body = (await res.json()) as { error?: string };
      assert.equal(body.error, 'GEMINI_MISCONFIGURED');
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  it('re-serializes Spellbook payload to { main, commanders } and rejects upstream non-JSON HTML', async () => {
    const origFetch = globalThis.fetch;
    let forwardedBody = '';
    globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      forwardedBody = String(init?.body || '');
      return new Response('<html><body>Cloudflare 502</body></html>', {
        status: 200,
        headers: { 'Content-Type': 'text/html' },
      });
    }) as typeof fetch;

    try {
      const req = new Request('https://arcanevault.example/api/spellbook/find-my-combos/', {
        method: 'POST',
        headers: {
          Origin: 'https://arcanevault.example',
          'CF-Connecting-IP': '198.51.100.99',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          main: [{ card: 'Sol Ring', quantity: 1 }],
          commanders: [],
          unexpectedEvilKey: 'should-be-stripped',
        }),
      });
      const res = await worker.fetch(req, {});
      assert.equal(res.status, 502);
      const parsedForward = JSON.parse(forwardedBody) as Record<string, unknown>;
      assert.equal('unexpectedEvilKey' in parsedForward, false);
      assert.deepEqual(Object.keys(parsedForward).sort(), ['commanders', 'main']);
    } finally {
      globalThis.fetch = origFetch;
    }
  });
});

describe('13. Parsers & Export Round-Trip Regressions', () => {
  it('handles sep=; directive, leading space before CSV quotes, special foil finishes, and UUID filtering', () => {
    const csv =
      'sep=;\n\nQuantity; Name; Set; Finish; Scryfall ID; Tag\n' +
      '1; "Atraxa, Praetors\' Voice"; 2XM; Surge Foil; 550e8400-e29b-41d4-a716-446655440000; Commander\n' +
      '1; Sol Ring; CMM; Foil Etched; not-a-uuid; Ramp\n' +
      '2; Lightning Bolt; M10; non-foil; ; Removal';
    const res = parseCsvImport(csv);
    assert.equal(res.entries.length, 3);
    assert.equal(res.entries[0].name, "Atraxa, Praetors' Voice");
    assert.equal(res.entries[0].setCode, '2XM');
    assert.equal(res.entries[0].foil, true);
    assert.equal(res.entries[0].scryfallId, '550e8400-e29b-41d4-a716-446655440000');
    assert.equal(res.entries[0].zone, 'commander');

    assert.equal(res.entries[1].foil, true);
    assert.equal(res.entries[1].scryfallId, undefined);
    assert.deepEqual(res.entries[1].customGroups, ['Ramp']);
    assert.equal(res.entries[2].foil, false);
    assert.deepEqual(res.entries[2].customGroups, ['Removal']);
  });

  it('does not misparse single-column TXT starting with "Card" as CSV, skips category headers, and parses Archidekt [Tag] without (SET)', () => {
    const singleCol = 'Card\n4 Lightning Bolt\n1 Sol Ring';
    const auto = parseImportContentAuto(singleCol);
    assert.equal(auto.isCsv, false);
    const bolt = auto.entries.find((e) => e.name === 'Lightning Bolt');
    assert.equal(bolt?.qty, 4);
    assert.equal(auto.entries.some((e) => e.name === '4 Lightning Bolt'), false);

    const categorized =
      'Creatures (25)\n1 Birds of Paradise\nLands (36)\n1 Forest\n' +
      '1x Sol Ring [Ramp]\n1 1996 World Champion\n' +
      'Companion\n1 Lurrus of the Dream-Den (IKO) 226\nSideboard\n1 Lurrus of the Dream-Den (IKO) 226';
    const entries = parseTxtDecklist(categorized);
    assert.equal(entries.some((e) => e.name === 'Creatures' || e.name === 'Lands'), false);
    const sol = entries.find((e) => e.name === 'Sol Ring');
    assert.equal(sol?.setCode, undefined);
    assert.deepEqual(sol?.customGroups, ['Ramp']);
    const champ = entries.find((e) => e.name === '1996 World Champion');
    assert.equal(champ?.qty, 1);
    const lurrusEntries = entries.filter((e) => e.name === 'Lurrus of the Dream-Den');
    assert.equal(lurrusEntries.length, 1, 'Arena Companion duplicated in Sideboard must be deduplicated');
  });

  it('round-trips formula-prefixed card names cleanly in CSV with UTF-8 BOM and exports clean TXT without (???)', () => {
    const card: CardRecord = {
      id: 'c_mace',
      name: '+2 Mace',
      setCode: 'AFR',
      foil: false,
      condition: 'NM',
      qty: 1,
      priceEur: 0.1,
      albumId: 'album_main',
      addedAt: Date.now(),
    };
    const csv = exportCollectionToCsv([card]);
    assert.equal(csv.startsWith('\uFEFF'), true, 'CSV should include UTF-8 BOM for Excel');
    const reimported = parseCsvImport(csv);
    assert.equal(reimported.entries[0].name, '+2 Mace');

    const deck = makeDeck({
      commander: null,
      partnerCommander: makeCard({ name: 'Thrasios, Triton Hero', setCode: 'C16', isCommander: true }),
      mainboard: [
        makeCard({
          name: 'Sol Ring',
          setCode: '???',
          customGroups: ['Ramp'],
        }),
        makeCard({
          name: 'Arcane Signet',
          setCode: 'CMM',
          collectorNumber: '367',
          customGroups: ['Ramp'],
        }),
      ],
    });
    const txt = exportDeckToTxt(deck);
    assert.equal(txt.includes('(???)'), false);
    assert.ok(txt.includes('Thrasios, Triton Hero'));
    assert.ok(txt.includes('367'));
    assert.ok(txt.includes('#Ramp'));
    const reparsed = parseTxtDecklist(txt);
    assert.equal(reparsed.some((e) => e.name === 'Sol Ring' && !e.setCode), true);
    assert.equal(reparsed.some((e) => e.name === 'Thrasios, Triton Hero' && e.zone === 'commander'), true);
  });
});

describe('14. Analytics, Bracket, Balance & Suggestions Regressions', () => {
  it('excludes invalid 2-card combos & Smallpox MLD, surfaces banned warnings in Bracket 5, and keeps Bracket 1 combo-safe', () => {
    const deck1 = makeDeck({
      mainboard: [
        makeCard({ name: 'Mikaeus, the Unhallowed', cmc: 6, typeLine: 'Legendary Creature' }),
        makeCard({ name: 'Walking Ballista', cmc: 0, typeLine: 'Artifact Creature' }),
      ],
    });
    assert.equal(evaluateCommanderBracket(deck1).twoCardCombos.length, 0);

    const deck2 = makeDeck({
      mainboard: [
        makeCard({ name: 'Underworld Breach', cmc: 2, typeLine: 'Enchantment' }),
        makeCard({ name: "Lion's Eye Diamond", cmc: 0, typeLine: 'Artifact' }),
      ],
    });
    assert.equal(evaluateCommanderBracket(deck2).twoCardCombos.length, 0);

    const smallpoxDeck = makeDeck({
      mainboard: [makeCard({ name: 'Smallpox', cmc: 2, typeLine: 'Sorcery' })],
    });
    assert.equal(evaluateCommanderBracket(smallpoxDeck).mldCards.length, 0);

    const gcs = [
      'Demonic Tutor', 'Vampiric Tutor', 'Imperial Seal', 'Mystical Tutor',
      'Chrome Mox', 'Mox Diamond', 'Ancient Tomb', 'Mana Vault',
      'Force of Will', 'Fierce Guardianship', 'Deflecting Swat', 'Rhystic Study',
    ];
    const b5Banned = makeDeck({
      mainboard: [
        ...gcs.map((name) => makeCard({ name, cmc: 1 })),
        makeCard({ name: 'Mana Crypt', cmc: 0, legalities: { commander: 'banned' } }),
      ],
    });
    const repB5 = evaluateCommanderBracket(b5Banned);
    assert.equal(repB5.bracket, 5);
    assert.equal(repB5.hasBannedCards, true);
    assert.ok(repB5.bannedCards.includes('Mana Crypt'));
    assert.equal(repB5.reasons.some((r) => r.toLowerCase().includes('bandit')), true);

    // Core ('C') live combo must keep deck at >= Bracket 2, not Bracket 1
    const casualDeck = makeDeck({
      mainboard: [makeCard({ name: 'Forest', typeLine: 'Basic Land — Forest', cmc: 0, qty: 35 })],
    });
    const repCoreCombo = evaluateCommanderBracket(casualDeck, undefined, [
      {
        id: 'combo_core',
        cards: [{ name: 'Card A' }, { name: 'Card B' }, { name: 'Card C' }],
        bracketTag: 'C',
      },
    ]);
    assert.ok(repCoreCombo.bracket >= 2);
  });

  it('fixes fetchland/Landscape sources, {0} Rograkh pips, DFC copy dedup, castability self-exclusion, and hypergeom fractional/NaN bounds', () => {
    const fetchDeck = makeDeck({
      colorIdentity: ['W', 'U', 'G'],
      mainboard: [
        makeCard({
          name: 'Brokers Hideout',
          typeLine: 'Land',
          cmc: 0,
          producedMana: [],
          oracleText:
            'When Brokers Hideout enters, sacrifice it. When you do, search your library for a basic Forest, Plains, or Island card, put it onto the battlefield tapped, then shuffle and you gain 1 life.',
        }),
        makeCard({
          name: 'Bountiful Landscape',
          typeLine: 'Land',
          cmc: 0,
          producedMana: ['C'],
          oracleText:
            '{T}: Add {C}. {T}, Sacrifice Bountiful Landscape: Search your library for a basic Forest, Plains, or Island card, put it onto the battlefield tapped, then shuffle.',
        }),
      ],
    });
    const repFetch = computeDeckPlayabilityReport(fetchDeck);
    assert.equal(repFetch.landSources.W, 2);
    assert.equal(repFetch.landSources.U, 2);
    assert.equal(repFetch.landSources.G, 2);

    const rograkhDeck = makeDeck({
      commander: makeCard({
        name: 'Rograkh, Son of Rohgahh',
        typeLine: 'Legendary Creature — Kobold Warrior',
        manaCost: '{0}',
        cmc: 0,
        colors: ['R'],
        colorIdentity: ['R'],
        isCommander: true,
      }),
      mainboard: [],
    });
    const repRog = computeDeckPlayabilityReport(rograkhDeck);
    assert.equal(repRog.pipCounts.R, 0);

    // Empty deck efficiencyScore must be 0
    assert.equal(computeDeckPlayabilityReport(makeDeck({ mainboard: [] })).efficiencyScore, 0);

    // DFC front-face vs full-name must be caught by Commander singleton check
    const dfcDup = makeDeck({
      commander: makeCard({
        name: 'Rakdos, Lord of Riots',
        typeLine: 'Legendary Creature',
        colorIdentity: ['B', 'R'],
        isCommander: true,
      }),
      mainboard: [
        makeCard({ name: 'Valki, God of Lies', colorIdentity: ['B', 'R'] }),
        makeCard({ name: 'Valki, God of Lies // Tibalt, Cosmic Impostor', colorIdentity: ['B', 'R'] }),
        ...Array.from({ length: 97 }, (_, i) =>
          makeCard({ name: 'Swamp', typeLine: 'Basic Land — Swamp', cmc: 0, id: `s_${i}` })
        ),
      ],
    });
    const valDfc = validateDeckRules(dfcDup);
    assert.equal(valDfc.valid, false);
    assert.ok(valDfc.errors.some((e) => e.toLowerCase().includes('troppe copie')));

    // Hypergeometric NaN / fractional k guards
    assert.equal(hypergeomAtLeast(10, 5, 4, 1.5), hypergeomAtLeast(10, 5, 4, 2));
    assert.equal(hypergeomAtMost(10, 5, 4, 1.5), hypergeomAtMost(10, 5, 4, 1));
    assert.equal(hypergeomAtLeast(Number.NaN, 5, 4, 1), 0);
    assert.equal(hypergeomAtMost(Number.NaN, 5, 4, 1), 0);
  });

  it('fixes Field of the Dead tapped detection, opponent-gifting Treasure, Mana Base group, Italian Wastes, and sideboard/restricted vault suggestions', () => {
    const fieldDeck = makeDeck({
      mainboard: [
        makeCard({
          name: 'Field of the Dead',
          typeLine: 'Land',
          cmc: 0,
          oracleText:
            'Field of the Dead enters tapped.\n{T}: Add {C}.\nWhenever Field of the Dead or another land you control enters, if you control seven or more lands with different names, create a 2/2 black Zombie creature token.',
        }),
      ],
    });
    assert.equal(computeDeckBalanceReport(fieldDeck).tappedLandsCount, 1);

    const offerRoles = inferCardStrategicRoles({
      name: "An Offer You Can't Refuse",
      typeLine: 'Instant',
      cmc: 1,
      oracleText: 'Counter target noncreature spell. Its controller creates two Treasure tokens.',
    });
    assert.equal(offerRoles.includes('ramp'), false);

    const solRingRoles = inferCardStrategicRoles({
      name: 'Sol Ring',
      typeLine: 'Artifact',
      cmc: 1,
      oracleText: '{T}: Add {C}{C}.',
      customGroups: ['Mana Base'],
    });
    assert.equal(solRingRoles.includes('land'), false);

    assert.equal(isBasicLandName('Lande'), true);
    assert.equal(isBasicLandName('Snow-Covered Island'), true);

    // Vintage restricted card already at 1x in sideboard must NOT be suggested again
    const vintageDeck = makeDeck({
      format: 'Vintage',
      colorIdentity: ['U'],
      sideboard: [
        makeCard({
          name: 'Ancestral Recall',
          typeLine: 'Instant',
          cmc: 1,
          colors: ['U'],
          colorIdentity: ['U'],
          legalities: { vintage: 'restricted' },
        }),
      ],
    });
    const vault: CardRecord[] = [
      {
        id: 'v_recall',
        name: 'Ancestral Recall',
        setCode: 'LEA',
        typeLine: 'Instant',
        manaCost: '{U}',
        cmc: 1,
        colors: ['U'],
        colorIdentity: ['U'],
        oracleText: 'Target player draws three cards.',
        legalities: { vintage: 'restricted' },
        foil: false,
        condition: 'NM',
        qty: 1,
        priceEur: 3000,
        albumId: 'album_main',
        addedAt: Date.now(),
      },
      {
        id: 'v_basic',
        name: 'Island',
        setCode: 'M21',
        typeLine: 'Basic Land — Island',
        cmc: 0,
        colors: [],
        colorIdentity: ['U'],
        foil: false,
        condition: 'NM',
        qty: 10,
        priceEur: 0.1,
        albumId: 'album_main',
        addedAt: Date.now(),
      },
    ];
    const drawSugg = findVaultSuggestionsForNeed(vintageDeck, vault, { role: 'draw' });
    assert.equal(drawSugg.some((s) => s.name === 'Ancestral Recall'), false);
    const landSugg = findVaultSuggestionsForNeed(vintageDeck, vault, { role: 'land' });
    assert.equal(landSugg.some((s) => s.name === 'Island'), false);
  });
});

describe('15. Scryfall, AI Coach & AI Wizard Regressions', () => {
  it('prioritizes finish-matched USD before cross-finish EUR, protects set-specific printings on sync, honors extraFilter on search, and keeps split names on rulings', async () => {
    const price = computePriceFromSnapshot(
      { eurFoil: 120, usd: 1.5 },
      false,
      { priceSource: 'hybrid', usdToEurRate: 0.92, autoSyncEnabled: true, currency: 'EUR' }
    );
    assert.equal(price, Number((1.5 * 0.92).toFixed(2)));

    // syncAllVaultPrices must not overwrite Alpha Sol Ring scryfallId/price with CMM Pass-2 name fallback
    const origFetch = globalThis.fetch;
    let callNum = 0;
    globalThis.fetch = (async () => {
      callNum++;
      if (callNum === 1) {
        return new Response(JSON.stringify({ data: [], not_found: [{ set: 'lea', collector_number: '269' }] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response(
        JSON.stringify({
          data: [
            {
              id: '2d47121d-8b90-4d8a-9dd4-2d374f0af0c5',
              name: 'Sol Ring',
              set: 'cmm',
              set_name: 'Commander Masters',
              collector_number: '410',
              rarity: 'uncommon',
              type_line: 'Artifact',
              cmc: 1,
              prices: { eur: '1.20' },
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }) as typeof fetch;

    try {
      const alphaCard: CardRecord = {
        id: 'alpha_sol',
        name: 'Sol Ring',
        setCode: 'LEA',
        collectorNumber: '269',
        foil: false,
        condition: 'NM',
        qty: 1,
        priceEur: 650,
        albumId: 'album_main',
        addedAt: Date.now(),
      };
      const res = await syncAllVaultPrices([alphaCard], [], []);
      assert.equal(res.collection[0].scryfallId, undefined);
      assert.equal(res.collection[0].priceEur, 650);
    } finally {
      globalThis.fetch = origFetch;
    }

    // searchCardsByName must NOT bypass lang:it via English /cards/named?fuzzy
    clearCardSearchCache();
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/cards/search')) {
        return new Response(JSON.stringify({ status: 404 }), { status: 404 });
      }
      if (url.includes('/cards/named?fuzzy=')) {
        return new Response(
          JSON.stringify({
            id: 'en-bolt-id',
            name: 'Lightning Bolt',
            lang: 'en',
            set: 'lea',
            set_name: 'Alpha',
            collector_number: '161',
            rarity: 'common',
            type_line: 'Instant',
            cmc: 1,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response('{}', { status: 404 });
    }) as typeof fetch;

    try {
      const results = await searchCardsByName('Lightnin Bolt', { extraFilter: 'game:paper lang:it' });
      assert.equal(results.length, 0);
    } finally {
      globalThis.fetch = origFetch;
    }

    // fetchCardRulings queries full split name and throws on 500 error
    const seenUrls: string[] = [];
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      seenUrls.push(String(input));
      return new Response('Server Error', { status: 500 });
    }) as typeof fetch;

    try {
      await assert.rejects(() => fetchCardRulings(undefined, 'Wear // Tear'));
      assert.ok(seenUrls[0]?.includes('Wear') && seenUrls[0]?.includes('Tear'));
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  it('resolves same-origin /api/ai URL and prunes ALL expired AI review cache entries', async () => {
    const origWindow = (globalThis as Record<string, unknown>).window;
    (globalThis as Record<string, unknown>).window = { location: { origin: 'https://arcanevault.example' } };
    try {
      const base = resolveAiBaseUrl();
      assert.equal(base, 'https://arcanevault.example/api/ai');
    } finally {
      (globalThis as Record<string, unknown>).window = origWindow;
    }

    const { store } = installMockLocalStorage();
    const expiredTs = Date.now() - 48 * 60 * 60 * 1000;
    store.set('arcane_vault_ai_review_v1_exp1', JSON.stringify({ generatedAt: expiredTs }));
    store.set('arcane_vault_ai_review_v1_exp2', JSON.stringify({ generatedAt: expiredTs }));
    store.set('arcane_vault_ai_review_v1_exp3', JSON.stringify({ generatedAt: expiredTs }));
    store.set('arcane_vault_ai_review_v1_exp4', JSON.stringify({ generatedAt: expiredTs }));

    setLocalGeminiKey('dummy-key');
    const origFetch = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/api/ai/status')) {
        return new Response(JSON.stringify({ configured: false }), { status: 200 });
      }
      if (url.includes('generativelanguage.googleapis.com/v1/interactions')) {
        return new Response(
          JSON.stringify({
            steps: [
              {
                type: 'model_output',
                content: [
                  {
                    type: 'text',
                    text: JSON.stringify({
                      verdict: 'ok',
                      strategySummary: 'ok',
                      strengths: [],
                      weaknesses: [],
                      swaps: [],
                    }),
                  },
                ],
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response(JSON.stringify({ data: [] }), { status: 200 });
    }) as typeof fetch;

    try {
      const deck = makeDeck({ mainboard: [makeCard({ name: 'Sol Ring', cmc: 1 })] });
      const play = computeDeckPlayabilityReport(deck);
      const bal = computeDeckBalanceReport(deck, { playabilityReport: play });
      await runAiDeckReview(deck, [], bal, play, null, {
        goal: 'balance',
        archetype: 'balanced',
        preferVault: false,
        forceRefresh: true,
      });
      const remainingExpired = Array.from(store.keys()).filter((k) => k.includes('_exp'));
      assert.equal(remainingExpired.length, 0);
    } finally {
      clearLocalGeminiKey();
      globalThis.fetch = origFetch;
    }
  });

  it('hydrates auto-filled basics, enforces 60-card color restriction, filters illegal vault commanders, and respects sideboard limits in AI Wizard', async () => {
    installMockLocalStorage();
    setLocalGeminiKey('dummy-key');
    const origFetch = globalThis.fetch;

    // 1. Hydrated auto-filled basics even when params.colors=[] and AI chooses Commander
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('/api/ai/status')) {
        return new Response(JSON.stringify({ configured: false }), { status: 200 });
      }
      if (url.includes('generativelanguage.googleapis.com/v1/interactions')) {
        return new Response(
          JSON.stringify({
            steps: [
              {
                type: 'model_output',
                content: [
                  {
                    type: 'text',
                    text: JSON.stringify({
                      deckName: 'AI Pick',
                      commanderName: 'Kinnan, Bonder Prodigy',
                      strategyNotes: 'notes',
                      cards: [{ name: 'Sol Ring', qty: 1, role: 'Ramp' }],
                    }),
                  },
                ],
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (url.includes('/cards/collection')) {
        const body = JSON.parse(String(init?.body || '{}')) as { identifiers?: Array<{ name?: string }> };
        const names = (body.identifiers || []).map((x) => x.name);
        const cards: ScryfallCard[] = [];
        const db: Record<string, ScryfallCard> = {
          'Kinnan, Bonder Prodigy': {
            id: 'kinnan-uuid',
            name: 'Kinnan, Bonder Prodigy',
            set: 'iko',
            set_name: 'Ikoria',
            collector_number: '192',
            rarity: 'mythic',
            type_line: 'Legendary Creature — Human Druid',
            mana_cost: '{G}{U}',
            cmc: 2,
            colors: ['U', 'G'],
            color_identity: ['U', 'G'],
            legalities: { commander: 'legal' },
          },
          'Sol Ring': {
            id: 'sol-uuid',
            name: 'Sol Ring',
            set: 'cmm',
            set_name: 'CMM',
            collector_number: '410',
            rarity: 'uncommon',
            type_line: 'Artifact',
            mana_cost: '{1}',
            cmc: 1,
            colors: [],
            color_identity: [],
            legalities: { commander: 'legal' },
          },
          Island: {
            id: 'island-uuid',
            name: 'Island',
            set: 'm21',
            set_name: 'M21',
            collector_number: '263',
            rarity: 'common',
            type_line: 'Basic Land — Island',
            cmc: 0,
            colors: [],
            color_identity: ['U'],
            legalities: { commander: 'legal' },
          },
          Forest: {
            id: 'forest-uuid',
            name: 'Forest',
            set: 'm21',
            set_name: 'M21',
            collector_number: '272',
            rarity: 'common',
            type_line: 'Basic Land — Forest',
            cmc: 0,
            colors: [],
            color_identity: ['G'],
            legalities: { commander: 'legal' },
          },
        };
        for (const n of names) {
          if (n && db[n]) cards.push(db[n]);
        }
        return new Response(JSON.stringify({ data: cards }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response('{}', { status: 404 });
    }) as typeof fetch;

    try {
      const res = await generateVerifiedAiDeck({
        deckName: '',
        format: 'Commander',
        commander: null,
        colors: [],
        archetype: 'balanced',
        budgetTier: 'budget',
        winCondition: '',
        theme: 'ramp',
        slots: getDefaultSlotsForFormat('Commander'),
        mustInclude: [],
        notes: '',
        vaultMode: 'ignore',
        collection: [],
      });
      const island = res.deck.mainboard.find((c) => c.name === 'Island');
      assert.equal(island?.scryfallId, 'island-uuid');
    } finally {
      globalThis.fetch = origFetch;
    }

    // 2. Off-color Blue Negate rejected in Mono-Red Standard deck
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('/api/ai/status')) {
        return new Response(JSON.stringify({ configured: false }), { status: 200 });
      }
      if (url.includes('generativelanguage.googleapis.com/v1/interactions')) {
        return new Response(
          JSON.stringify({
            steps: [
              {
                type: 'model_output',
                content: [
                  {
                    type: 'text',
                    text: JSON.stringify({
                      deckName: 'Mono Red',
                      commanderName: '',
                      strategyNotes: 'aggro',
                      cards: [{ name: 'Negate', qty: 4, role: 'Rimozioni' }],
                    }),
                  },
                ],
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (url.includes('/cards/collection')) {
        const body = JSON.parse(String(init?.body || '{}')) as { identifiers?: Array<{ name?: string }> };
        const names = (body.identifiers || []).map((x) => x.name);
        const data: ScryfallCard[] = [];
        if (names.includes('Negate')) {
          data.push({
            id: 'negate-id',
            name: 'Negate',
            set: 'dmu',
            set_name: 'DMU',
            collector_number: '58',
            rarity: 'common',
            type_line: 'Instant',
            mana_cost: '{1}{U}',
            cmc: 2,
            colors: ['U'],
            color_identity: ['U'],
            legalities: { standard: 'legal' },
          });
        }
        return new Response(JSON.stringify({ data }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response('{}', { status: 404 });
    }) as typeof fetch;

    try {
      const res = await generateVerifiedAiDeck({
        deckName: 'Mono Red',
        format: 'Standard',
        colors: ['R'],
        archetype: 'aggro',
        budgetTier: 'budget',
        winCondition: 'burn',
        theme: 'aggro',
        slots: getDefaultSlotsForFormat('Standard', 'aggro'),
        mustInclude: [],
        notes: '',
        vaultMode: 'ignore',
        collection: [],
      });
      assert.equal(res.deck.mainboard.some((c) => c.name === 'Negate'), false);
    } finally {
      globalThis.fetch = origFetch;
    }

    // 3. Non-commander Planeswalker & back-face transform DFC excluded from Commander vault legendaries prompt
    let sentPrompt = '';
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('/api/ai/status')) {
        return new Response(JSON.stringify({ configured: false }), { status: 200 });
      }
      if (url.includes('generativelanguage.googleapis.com/v1/interactions')) {
        sentPrompt = String(init?.body || '');
        return new Response(
          JSON.stringify({
            steps: [
              {
                type: 'model_output',
                content: [{ type: 'text', text: JSON.stringify({ ideas: [] }) }],
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response(JSON.stringify({ data: [] }), { status: 200 });
    }) as typeof fetch;

    try {
      const col: CardRecord[] = [
        {
          id: 'pw1',
          name: 'Liliana of the Veil',
          setCode: 'DMU',
          typeLine: 'Legendary Planeswalker — Liliana',
          colorIdentity: ['B'],
          foil: false,
          condition: 'NM',
          qty: 1,
          priceEur: 12,
          albumId: 'album_main',
          addedAt: Date.now(),
        },
        {
          id: 'dfc1',
          name: 'Westvale Abbey // Ormendahl, Profane Prince',
          setCode: 'SOI',
          typeLine: 'Land // Legendary Creature — Demon',
          colorIdentity: ['B'],
          foil: false,
          condition: 'NM',
          qty: 1,
          priceEur: 5,
          albumId: 'album_main',
          addedAt: Date.now(),
        },
      ];
      await requestWizardIdeas({
        format: 'Commander',
        theme: 'sacrifice',
        colors: ['B'],
        archetype: 'midrange',
        budgetTier: 'budget',
        collection: col,
      });
      assert.equal(sentPrompt.includes('Liliana of the Veil'), false);
      assert.equal(sentPrompt.includes('Westvale Abbey'), false);
    } finally {
      globalThis.fetch = origFetch;
    }

    // 4. refineDraftDeckWithAi enforces 4-copy limit across mainboard + sideboard
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/api/ai/status')) {
        return new Response(JSON.stringify({ configured: false }), { status: 200 });
      }
      if (url.includes('generativelanguage.googleapis.com/v1/interactions')) {
        return new Response(
          JSON.stringify({
            steps: [
              {
                type: 'model_output',
                content: [
                  {
                    type: 'text',
                    text: JSON.stringify({
                      summary: 'Add bolt',
                      replacements: [
                        { remove: 'Shock', add: 'Lightning Bolt', qty: 3, role: 'Rimozioni', reason: 'Better burn' },
                      ],
                    }),
                  },
                ],
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response(
        JSON.stringify({
          data: [
            {
              id: 'bolt-id',
              name: 'Lightning Bolt',
              set: 'm10',
              set_name: 'M10',
              collector_number: '146',
              rarity: 'common',
              type_line: 'Instant',
              mana_cost: '{R}',
              cmc: 1,
              colors: ['R'],
              color_identity: ['R'],
              legalities: { modern: 'legal' },
              prices: { eur: '1.00' },
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }) as typeof fetch;

    try {
      const modDeck = makeDeck({
        format: 'Modern',
        colorIdentity: ['R'],
        mainboard: [
          makeCard({ id: 'shk', name: 'Shock', qty: 3, colors: ['R'], colorIdentity: ['R'] }),
          makeCard({ id: 'blt_m', name: 'Lightning Bolt', qty: 2, colors: ['R'], colorIdentity: ['R'] }),
        ],
        sideboard: [
          makeCard({ id: 'blt_s', name: 'Lightning Bolt', qty: 2, colors: ['R'], colorIdentity: ['R'] }),
        ],
      });
      const refined = await refineDraftDeckWithAi({
        deck: modDeck,
        instruction: 'Sostituisci Shock con Lightning Bolt',
        collection: [],
        vaultMode: 'ignore',
      });
      // Already 2 main + 2 side = 4 Lightning Bolts -> 0 headroom, so must NOT exceed 4 total!
      assert.equal(refined.appliedChanges.length, 0);
      assert.equal(refined.deck.mainboard.find((c) => c.name === 'Lightning Bolt')?.qty, 2);
    } finally {
      clearLocalGeminiKey();
      globalThis.fetch = origFetch;
    }
  });
});

describe('16. Firestore Serialization, Backup Safety & Store Integrity Regressions', () => {
  it('rejects empty { meta: {} } backups, preserves omitted sections on partial restore, deduplicates IDs, and allowlists 17 public_decks keys', async () => {
    assert.equal(validateBackupPayload({ meta: {} }).valid, false);
    assert.equal(validateBackupPayload({ meta: { displayName: 'Random JSON' } }).valid, false);

    // normalizeBackupOrV1Data deduplicates duplicate IDs & remaps orphaned albumId
    const meta = DEFAULT_PROFILE_META();
    const out = normalizeBackupOrV1Data(
      {
        collection: [
          { id: 'dup_1', name: 'Sol Ring', albumId: 'nonexistent_album' },
          { id: 'dup_1', name: 'Arcane Signet', albumId: 'album_main' },
        ],
      },
      meta
    );
    assert.equal(out.cards.length, 2);
    assert.notEqual(out.cards[0].id, out.cards[1].id);
    assert.equal(out.cards[0].albumId, 'album_main');

    // sanitizeDeckForPublicShare matches the exact 17-key allowlist in firestore.rules
    const ALLOWED_PUBLIC_DECK_KEYS = new Set([
      'id',
      'name',
      'format',
      'description',
      'coverImage',
      'colorIdentity',
      'commander',
      'partnerCommander',
      'mainboard',
      'sideboard',
      'maybeboard',
      'customGroups',
      'isPublic',
      'shareId',
      'createdAt',
      'updatedAt',
      'versions',
    ]);
    const sanitized = sanitizeDeckForPublicShare(
      makeDeck({
        folderId: 'private_folder',
        isPublic: true,
        shareId: 'shr_abc123',
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        ...({ internalSecret: 'leak' } as any),
      })
    );
    for (const k of Object.keys(sanitized)) {
      assert.ok(ALLOWED_PUBLIC_DECK_KEYS.has(k), `Unexpected key in public deck share: ${k}`);
    }
    assert.equal('folderId' in sanitized, false);
    assert.equal('internalSecret' in sanitized, false);

    // Partial backup restore must preserve omitted sections (collection & decks intact when restoring only wishlist)
    installMockLocalStorage();
    const prevState = useVaultStore.getState();
    try {
      useVaultStore.getState().enterDemoMode();
      const origColCount = useVaultStore.getState().collection.length;
      const origDeckCount = useVaultStore.getState().decks.length;
      assert.ok(origColCount > 0 && origDeckCount > 0);

      await useVaultStore.getState().restoreJsonBackup({
        wishlist: [{ id: 'w_only', name: 'Rhystic Study', qty: 1, priceEur: 35, wishlistId: 'wish_main' }],
      });
      assert.equal(useVaultStore.getState().collection.length, origColCount);
      assert.equal(useVaultStore.getState().decks.length, origDeckCount);
      assert.equal(useVaultStore.getState().wishlist.length, 1);
      assert.equal(useVaultStore.getState().wishlist[0].name, 'Rhystic Study');
    } finally {
      useVaultStore.setState(prevState);
    }
  });

  it('clamps merged duplicate qty to 9999 and tracks Commander/Sideboard + original case in saveDeckVersion', async () => {
    installMockLocalStorage();
    const prevState = useVaultStore.getState();
    try {
      useVaultStore.getState().enterDemoMode();
      const c1: CardRecord = {
        id: 'big_1',
        name: 'Plains',
        setCode: 'M21',
        foil: false,
        condition: 'NM',
        qty: 6000,
        priceEur: 0.05,
        albumId: 'album_main',
        addedAt: Date.now(),
      };
      const c2: CardRecord = { ...c1, id: 'big_2', qty: 6000 };
      useVaultStore.setState({ collection: [c1, c2] });
      await useVaultStore.getState().mergeDuplicateGroups([[c1, c2]]);
      assert.equal(useVaultStore.getState().collection.length, 1);
      assert.equal(useVaultStore.getState().collection[0].qty, 9999);

      const deck = await useVaultStore.getState().createDeck({
        name: 'Version Diff Test',
        format: 'Commander',
        commander: makeCard({ name: 'Atraxa', isCommander: true }),
        mainboard: [makeCard({ name: 'Sol Ring' })],
        sideboard: [],
        maybeboard: [],
      });
      await useVaultStore.getState().saveDeckVersion(deck.id, 'v1');
      const updated = {
        ...useVaultStore.getState().decks.find((d) => d.id === deck.id)!,
        commander: makeCard({ name: 'Kenrith, the Returned King', isCommander: true }),
        mainboard: [makeCard({ name: 'Sol Ring' }), makeCard({ name: 'Arcane Signet' })],
        sideboard: [makeCard({ name: 'Lurrus of the Dream-Den' })],
      };
      await useVaultStore.getState().saveDeck(updated);
      await useVaultStore.getState().saveDeckVersion(deck.id, 'v2');
      const latest = useVaultStore.getState().decks.find((d) => d.id === deck.id)!;
      const v2 = latest.versions![0];
      assert.ok(v2.summary?.added.includes('+1 Arcane Signet'));
      assert.ok(v2.summary?.added.some((s) => s.includes('Kenrith, the Returned King')));
      assert.ok(v2.summary?.added.some((s) => s.includes('Lurrus of the Dream-Den')));
      assert.ok(v2.summary?.removed.some((s) => s.includes('Atraxa')));
    } finally {
      useVaultStore.setState(prevState);
    }
  });

  it('supports >20 MB JSON backups, byte-aware Firestore batching under 10 MiB, and restore progress reporting', async () => {
    // 1. Dedicated JSON backup limit far exceeds 20 MB (200 MB) and is wired into ImportExportPage
    assert.ok(MAX_JSON_BACKUP_MB >= 200);
    assert.equal(MAX_JSON_BACKUP_BYTES, MAX_JSON_BACKUP_MB * 1024 * 1024);
    assert.ok(MAX_JSON_BACKUP_BYTES > 20 * 1024 * 1024);

    const importExportSrc = fs.readFileSync(
      path.resolve(process.cwd(), 'src/pages/ImportExportPage.tsx'),
      'utf8'
    );
    const restoreFnStart = importExportSrc.indexOf('const handleJsonRestoreFile');
    const exportFnStart = importExportSrc.indexOf('const handleExportJsonBackup');
    assert.ok(restoreFnStart > 0 && exportFnStart > restoreFnStart);
    const restoreFnBody = importExportSrc.slice(restoreFnStart, exportFnStart);
    assert.ok(restoreFnBody.includes('MAX_JSON_BACKUP_BYTES'));
    assert.equal(restoreFnBody.includes('MAX_IMPORT_FILE_BYTES'), false);

    // 2. Byte-aware batching prevents 25 large decks (600 KB each = 15 MB total) from exceeding Firestore's 10 MiB batch cap
    const largeDecks = Array.from({ length: 25 }, (_, i) => ({ id: `d_${i}`, bytes: 600 * 1024 }));
    const deckBatches = chunkItemsByBatchLimits(
      largeDecks,
      (d) => d.bytes,
      FIRESTORE_MAX_DECK_BATCH_OPS,
      FIRESTORE_MAX_BATCH_BYTES
    );
    assert.ok(deckBatches.length >= 5, `Expected at least 5 batches for 15 MB decks, got ${deckBatches.length}`);
    for (const batch of deckBatches) {
      assert.ok(batch.length <= FIRESTORE_MAX_DECK_BATCH_OPS);
      const batchBytes = batch.reduce((sum, d) => sum + d.bytes, 0);
      assert.ok(batchBytes <= FIRESTORE_MAX_BATCH_BYTES);
    }
    assert.equal(deckBatches.reduce((sum, b) => sum + b.length, 0), 25);

    // Single oversized document still gets its own batch without infinite flushing
    assert.equal(shouldFlushFirestoreBatch(0, 0, FIRESTORE_MAX_BATCH_BYTES + 1024), false);
    const singleOversized = chunkItemsByBatchLimits(
      [{ bytes: FIRESTORE_MAX_BATCH_BYTES + 5000 }],
      (x) => x.bytes
    );
    assert.equal(singleOversized.length, 1);
    assert.equal(singleOversized[0].length, 1);

    // Op-count cap still applies for small cards (900 cards -> 6 batches of 150)
    const manySmallCards = Array.from({ length: 900 }, (_, i) => ({ id: i, bytes: 1024 }));
    const cardBatches = chunkItemsByBatchLimits(
      manySmallCards,
      (c) => c.bytes,
      FIRESTORE_MAX_CARD_BATCH_OPS,
      FIRESTORE_MAX_BATCH_BYTES
    );
    assert.deepEqual(
      cardBatches.map((b) => b.length),
      [150, 150, 150, 150, 150, 150]
    );

    // 3. restoreJsonBackup emits monotonic progress updates reaching 100%
    installMockLocalStorage();
    const prevState = useVaultStore.getState();
    try {
      useVaultStore.getState().enterDemoMode();
      const progressEvents: Array<{ pct: number; label: string }> = [];
      const res = await useVaultStore.getState().restoreJsonBackup(
        {
          collection: [{ id: 'p_1', name: 'Sol Ring', setCode: 'CMM', qty: 1, priceEur: 1.5, albumId: 'album_main' }],
          wishlist: [],
          decks: [],
        },
        (pct, label) => progressEvents.push({ pct, label })
      );
      assert.equal(res.cards, 1);
      assert.ok(progressEvents.length >= 2);
      assert.equal(progressEvents[progressEvents.length - 1].pct, 100);
      for (let i = 1; i < progressEvents.length; i++) {
        assert.ok(progressEvents[i].pct >= progressEvents[i - 1].pct);
      }
    } finally {
      useVaultStore.setState(prevState);
    }
  });

  it('tracks accurate cross-device Cloud sync metadata (fromCache/hasPendingWrites), strips extra DeckCard keys, omits false shareWithFriends, and wires mobile recovery', () => {
    const idle = deriveVaultSyncState({
      meta: { received: false, fromCache: false, hasPendingWrites: false },
      cards: { received: false, fromCache: false, hasPendingWrites: false },
      wishlist: { received: false, fromCache: false, hasPendingWrites: false },
      decks: { received: false, fromCache: false, hasPendingWrites: false },
    });
    assert.equal(idle.syncStatus, 'syncing');

    // Local IndexedDB cache alone must report 'offline', NEVER falsely 'synced'
    const cachedOnly = deriveVaultSyncState({
      meta: { received: true, fromCache: true, hasPendingWrites: false },
      cards: { received: true, fromCache: true, hasPendingWrites: false },
      wishlist: { received: true, fromCache: true, hasPendingWrites: false },
      decks: { received: true, fromCache: true, hasPendingWrites: false },
    });
    assert.equal(cachedOnly.syncStatus, 'offline');
    assert.equal(cachedOnly.syncFromCache, true);
    assert.equal(cachedOnly.syncHasPendingWrites, false);

    // Unconfirmed local writes on mobile must report 'pending'
    const pendingWrites = deriveVaultSyncState({
      meta: { received: true, fromCache: false, hasPendingWrites: false },
      cards: { received: true, fromCache: false, hasPendingWrites: true },
      wishlist: { received: true, fromCache: false, hasPendingWrites: false },
      decks: { received: true, fromCache: false, hasPendingWrites: false },
    });
    assert.equal(pendingWrites.syncStatus, 'pending');
    assert.equal(pendingWrites.syncHasPendingWrites, true);

    // Partial server confirmation waits until all 4 collections confirm
    const partial = deriveVaultSyncState({
      meta: { received: true, fromCache: false, hasPendingWrites: false },
      cards: { received: true, fromCache: false, hasPendingWrites: false },
      wishlist: { received: true, fromCache: false, hasPendingWrites: false },
      decks: { received: false, fromCache: false, hasPendingWrites: false },
    });
    assert.equal(partial.syncStatus, 'syncing');

    // Only when all 4 streams confirm from server with 0 pending writes -> 'synced'
    const confirmed = deriveVaultSyncState({
      meta: { received: true, fromCache: false, hasPendingWrites: false },
      cards: { received: true, fromCache: false, hasPendingWrites: false },
      wishlist: { received: true, fromCache: false, hasPendingWrites: false },
      decks: { received: true, fromCache: false, hasPendingWrites: false },
    });
    assert.equal(confirmed.syncStatus, 'synced');
    assert.equal(confirmed.syncFromCache, false);
    assert.equal(confirmed.syncHasPendingWrites, false);

    // Deck sanitizer omits false shareWithFriends and strips extra non-allowlisted keys from DeckCard
    const noisyCard = {
      ...makeCard({ name: 'Sol Ring', qty: 1 }),
      ...Object.fromEntries(Array.from({ length: 20 }, (_, i) => [`extra_${i}`, `v_${i}`])),
    } as DeckCard;
    const defaultDeck = sanitizeDeckForFirestore(
      makeDeck({ shareWithFriends: false, mainboard: [noisyCard] })
    );
    assert.equal(defaultDeck.shareWithFriends, undefined);
    assert.ok(Object.keys(defaultDeck.mainboard[0]).length <= 35);
    assert.equal('extra_0' in defaultDeck.mainboard[0], false);

    const sharedDeck = sanitizeDeckForFirestore(makeDeck({ shareWithFriends: true }));
    assert.equal(sharedDeck.shareWithFriends, true);

    // Card & Wishlist sanitizers clamp condition <= 16 and pricesSnapshot <= 10_000_000
    const strictCard = sanitizeCardForFirestore({
      id: 'c_strict',
      name: 'Black Lotus',
      setCode: 'LEA',
      foil: false,
      condition: 'NEAR_MINT_EXTRA_LONG_CONDITION' as CardRecord['condition'],
      qty: 1,
      priceEur: 50000,
      pricesSnapshot: { eur: 99_999_999, usd: 50_000_000 },
      albumId: 'album_main',
      addedAt: Date.now(),
    });
    assert.ok(strictCard.condition.length <= 16);
    assert.equal(strictCard.pricesSnapshot?.eur, 10_000_000);
    assert.equal(strictCard.pricesSnapshot?.usd, 10_000_000);

    const strictWish = sanitizeWishlistForFirestore({
      id: 'w_strict',
      name: 'Mox Pearl',
      qty: 1,
      priceEur: 1000,
      condition: 'VERY_LONG_CONDITION_VALUE' as CardRecord['condition'],
      pricesSnapshot: { eurFoil: 25_000_000 },
      wishlistId: 'wish_main',
      addedAt: Date.now(),
    });
    assert.ok((strictWish.condition || '').length <= 16);
    assert.equal(strictWish.pricesSnapshot?.eurFoil, 10_000_000);

    // Friendly Italian sync error translations
    assert.ok(translateFirestoreSyncError({ code: 'permission-denied' }).includes('Permessi Firestore'));
    assert.ok(translateFirestoreSyncError({ code: 'unavailable' }).includes('connessione'));

    // Static sync reliability invariants
    const vaultSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/lib/firestoreVault.ts'), 'utf8');
    const firebaseSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/lib/firebase.ts'), 'utf8');
    const appSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/App.tsx'), 'utf8');
    assert.ok(vaultSrc.includes('includeMetadataChanges: true'));
    assert.ok(vaultSrc.includes('getDocsFromServer'));
    assert.ok(firebaseSrc.includes('experimentalAutoDetectLongPolling: true'));
    assert.ok(firebaseSrc.includes('waitForPendingWrites'));
    assert.ok(appSrc.includes("addEventListener('visibilitychange'"));
    assert.ok(appSrc.includes("addEventListener('online'"));
    assert.ok(appSrc.includes("addEventListener('beforeunload'"));
  });
});

describe('17. Smart Suggestions Reroll, Pagination & In-Deck Card Replacement', () => {
  it('supports excludeNames (including DFC front-face), offset, in-place single slot replacement, and slot reconciliation', () => {
    const deck = makeDeck({
      format: 'Commander',
      colorIdentity: ['G', 'U'],
      commander: makeCard({ name: 'Kinnan, Bonder Prodigy', colorIdentity: ['G', 'U'], isCommander: true }),
      mainboard: [makeCard({ name: 'Sol Ring', typeLine: 'Artifact', cmc: 1 })],
    });

    const mkVaultCard = (id: string, name: string, cmc: number, priceEur: number): CardRecord => ({
      id,
      name,
      setCode: 'CMM',
      typeLine: 'Artifact',
      manaCost: `{${cmc}}`,
      cmc,
      colors: [],
      colorIdentity: [],
      oracleText: '{T}: Add {G}.',
      foil: false,
      condition: 'NM',
      qty: 1,
      priceEur,
      albumId: 'album_main',
      addedAt: Date.now(),
    });

    const vault: CardRecord[] = [
      mkVaultCard('v1', 'Arcane Signet', 2, 1.5),
      mkVaultCard('v2', 'Fellwar Stone', 2, 1.2),
      mkVaultCard('v3', 'Mind Stone', 2, 0.8),
      mkVaultCard('v4', 'Bala Ged Recovery // Bala Ged Sanctuary', 3, 4.0),
    ];
    vault[3].typeLine = 'Sorcery // Land';
    vault[3].colorIdentity = ['G'];
    vault[3].oracleText = 'Return target card from your graveyard to your hand. // {T}: Add {G}.';

    const all = findVaultSuggestionsForNeed(deck, vault, { role: 'ramp' }, { limit: Number.MAX_SAFE_INTEGER });
    assert.equal(all.length, 3);

    // Exclude Arcane Signet via excludeNames
    const withoutArcane = findVaultSuggestionsForNeed(deck, vault, { role: 'ramp' }, {
      excludeNames: ['Arcane Signet'],
    });
    assert.equal(withoutArcane.some((s) => s.name === 'Arcane Signet'), false);
    assert.equal(withoutArcane.length, 2);

    // DFC front-face exclusion for lands
    const landsExcl = findVaultSuggestionsForNeed(deck, vault, { role: 'lands' }, {
      excludeNames: ['Bala Ged Recovery'],
    });
    assert.equal(landsExcl.length, 0);

    // Offset slicing
    const offsetOne = findVaultSuggestionsForNeed(deck, vault, { role: 'ramp' }, { offset: 1, limit: 1 });
    assert.equal(offsetOne.length, 1);
    assert.equal(offsetOne[0].id, all[1].id);

    // Slot reconciliation & in-place single-card replacement
    const pool: SmartCardSuggestion[] = [
      { id: 's1', name: 'Card A', source: 'vault', deckCardPayload: { name: 'Card A', qty: 1 }, ownedQty: 1, priceEur: 1, cmc: 1, reason: 'r', roles: ['ramp'] },
      { id: 's2', name: 'Card B', source: 'vault', deckCardPayload: { name: 'Card B', qty: 1 }, ownedQty: 1, priceEur: 1, cmc: 2, reason: 'r', roles: ['ramp'] },
      { id: 's3', name: 'Card C', source: 'vault', deckCardPayload: { name: 'Card C', qty: 1 }, ownedQty: 1, priceEur: 1, cmc: 3, reason: 'r', roles: ['ramp'] },
      { id: 's4', name: 'Card D', source: 'vault', deckCardPayload: { name: 'Card D', qty: 1 }, ownedQty: 1, priceEur: 1, cmc: 4, reason: 'r', roles: ['ramp'] },
      { id: 's5', name: 'Card E', source: 'vault', deckCardPayload: { name: 'Card E', qty: 1 }, ownedQty: 1, priceEur: 1, cmc: 5, reason: 'r', roles: ['ramp'] },
    ];

    // Replace middle slot s2 in-place without shifting s1 or s3
    const afterDismissB = pool.filter((p) => p.id !== 's2');
    const replaced = replaceSingleSuggestionSlot(['s1', 's2', 's3'], 's2', afterDismissB, 3);
    assert.equal(replaced.replacement?.id, 's4');
    assert.deepEqual(replaced.nextVisibleIds, ['s1', 's4', 's3']);

    // Reconcile when s1 leaves eligible pool (e.g. added to deck): s5 fills slot 0 while s4 and s3 stay put
    const afterAddA = afterDismissB.filter((p) => p.id !== 's1');
    const reconciled = reconcileVisibleSuggestionSlots(['s1', 's4', 's3'], afterAddA, 3);
    assert.deepEqual(
      reconciled.map((s) => s.id),
      ['s5', 's4', 's3']
    );
  });

  it('fetches paginated Scryfall suggestion pages and respects excludeNames', async () => {
    clearScryfallSuggestionCache();
    const origFetch = globalThis.fetch;
    const requestedUrls: string[] = [];

    const mkSc = (id: string, name: string, rank: number): ScryfallCard => ({
      id,
      name,
      set: 'cmm',
      set_name: 'Commander Masters',
      collector_number: String(rank),
      rarity: 'uncommon',
      type_line: 'Artifact',
      mana_cost: '{2}',
      cmc: 2,
      colors: [],
      color_identity: [],
      oracle_text: '{T}: Add {C}.',
      edhrec_rank: rank,
      legalities: { commander: 'legal' },
      prices: { eur: '1.00' },
    });

    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      requestedUrls.push(url);
      if (url.includes('page=2')) {
        return new Response(
          JSON.stringify({
            data: [mkSc('p2-1', 'Talisman of Curiosity', 201)],
            has_more: false,
            total_cards: 3,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response(
        JSON.stringify({
          data: [mkSc('p1-1', 'Arcane Signet', 10), mkSc('p1-2', 'Fellwar Stone', 25)],
          has_more: true,
          total_cards: 3,
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }) as typeof fetch;

    try {
      const deck = makeDeck({
        format: 'Commander',
        colorIdentity: ['U', 'G'],
        commander: makeCard({ name: 'Kinnan', colorIdentity: ['U', 'G'], isCommander: true }),
      });

      const page1 = await fetchScryfallSuggestionPageForNeed(deck, [], { role: 'ramp' }, {
        page: 1,
        excludeNames: ['Arcane Signet'],
      });
      assert.equal(page1.hasMore, true);
      assert.equal(page1.page, 1);
      assert.deepEqual(
        page1.suggestions.map((s) => s.name),
        ['Fellwar Stone']
      );

      const page2 = await fetchScryfallSuggestionPageForNeed(deck, [], { role: 'ramp' }, {
        page: 2,
      });
      assert.equal(page2.hasMore, false);
      assert.equal(page2.page, 2);
      assert.deepEqual(
        page2.suggestions.map((s) => s.name),
        ['Talisman of Curiosity']
      );
      assert.ok(requestedUrls.some((u) => u.includes('page=2')));
    } finally {
      clearScryfallSuggestionCache();
      globalThis.fetch = origFetch;
    }
  });

  it('atomically replaces a mainboard card (moving to maybeboard or removing), handles multi-copy qty, and enforces copy limits', () => {
    // 1. Commander 1-for-1 swap moving replaced card to maybeboard (merging with existing maybeboard copy)
    const cmdDeck = makeDeck({
      format: 'Commander',
      mainboard: [
        makeCard({ id: 'cut_1', name: 'Commander\'s Sphere', cmc: 3, qty: 1 }),
        makeCard({ id: 'keep_1', name: 'Sol Ring', cmc: 1, qty: 1 }),
      ],
      maybeboard: [
        makeCard({ id: 'mb_1', name: "Commander's Sphere", cmc: 3, qty: 1 }),
      ],
    });

    const swapped = applyDeckCardReplacement(
      cmdDeck,
      { name: 'Arcane Signet', cmc: 2, typeLine: 'Artifact', qty: 1, legalities: { commander: 'legal' } },
      'cut_1',
      { cutDestination: 'maybeboard' }
    );
    assert.equal(swapped.replacedCardName, "Commander's Sphere");
    assert.equal(swapped.addedCardName, 'Arcane Signet');
    assert.equal(swapped.movedToMaybeboard, true);
    assert.equal(swapped.nextDeck.mainboard.length, 2);
    assert.equal(swapped.nextDeck.mainboard.some((c) => c.name === "Commander's Sphere"), false);
    assert.equal(swapped.nextDeck.mainboard.some((c) => c.name === 'Arcane Signet'), true);
    assert.equal(swapped.nextDeck.maybeboard.length, 1);
    assert.equal(swapped.nextDeck.maybeboard[0].qty, 2);

    // 2. Rejects self-replacement & Commander singleton duplicate
    assert.throws(
      () => applyDeckCardReplacement(cmdDeck, { name: 'Sol Ring', qty: 1 }, 'keep_1'),
      /stessa carta/i
    );
    assert.throws(
      () => applyDeckCardReplacement(cmdDeck, { name: 'Sol Ring', qty: 1 }, 'cut_1'),
      /limite di copie/i
    );

    // 3. Constructed 60-card: decrements 4x target -> 3x, removes without touching maybeboard, merges incoming 2x -> 3x
    const modernDeck = makeDeck({
      format: 'Modern',
      mainboard: [
        makeCard({ id: 'm_target', name: 'Shock', cmc: 1, qty: 4 }),
        makeCard({ id: 'm_bolt', name: 'Lightning Bolt', cmc: 1, qty: 2 }),
      ],
      maybeboard: [],
    });
    const modSwap = applyDeckCardReplacement(
      modernDeck,
      { name: 'Lightning Bolt', cmc: 1, qty: 1, legalities: { modern: 'legal' } },
      'm_target',
      { cutDestination: 'remove' }
    );
    assert.equal(modSwap.movedToMaybeboard, false);
    assert.equal(modSwap.nextDeck.maybeboard.length, 0);
    assert.equal(modSwap.nextDeck.mainboard.find((c) => c.id === 'm_target')?.qty, 3);
    assert.equal(modSwap.nextDeck.mainboard.find((c) => c.id === 'm_bolt')?.qty, 3);
  });

  it('hides swap until deck reaches format target (e.g. 99 vs 100 Commander) and resolves the first default swap target consistently', () => {
    const cmd = makeCard({ id: 'cmd_1', name: 'Atraxa, Praetors\' Voice', cmc: 4, isCommander: true });
    const partner = makeCard({ id: 'cmd_2', name: 'Tymna the Weaver', cmc: 3, isCommander: true });

    // Commander at 99 cards (1 commander + 98 mainboard) -> 1 free slot, swap hidden
    const deck99 = makeDeck({
      format: 'Commander',
      commander: cmd,
      mainboard: [makeCard({ id: 'm1', name: 'Forest', typeLine: 'Basic Land — Forest', qty: 98 })],
    });
    const status99 = getDeckSlotStatus(deck99);
    assert.equal(status99.currentCount, 99);
    assert.equal(status99.targetCount, 100);
    assert.equal(status99.freeSlots, 1);
    assert.equal(status99.canOfferSwap, false);

    // Commander at 100 cards (1 commander + 99 mainboard) -> 0 free slots, swap enabled
    const deck100 = makeDeck({
      format: 'Commander',
      commander: cmd,
      mainboard: [makeCard({ id: 'm1', name: 'Forest', typeLine: 'Basic Land — Forest', qty: 99 })],
    });
    const status100 = getDeckSlotStatus(deck100);
    assert.equal(status100.currentCount, 100);
    assert.equal(status100.freeSlots, 0);
    assert.equal(status100.canOfferSwap, true);

    // Partner commander (2 commanders + 98 mainboard = 100) -> swap enabled
    const partnerDeck100 = makeDeck({
      format: 'Commander',
      commander: cmd,
      partnerCommander: partner,
      mainboard: [makeCard({ id: 'm1', name: 'Plains', typeLine: 'Basic Land — Plains', qty: 98 })],
    });
    assert.equal(getDeckSlotStatus(partnerDeck100).canOfferSwap, true);

    // Modern 59 vs 60
    const modern59 = makeDeck({
      format: 'Modern',
      mainboard: [makeCard({ id: 'm1', name: 'Mountain', typeLine: 'Basic Land — Mountain', qty: 59 })],
    });
    assert.equal(getDeckSlotStatus(modern59).canOfferSwap, false);
    assert.equal(getDeckSlotStatus(modern59).freeSlots, 1);

    const modern60 = makeDeck({
      format: 'Modern',
      mainboard: [makeCard({ id: 'm1', name: 'Mountain', typeLine: 'Basic Land — Mountain', qty: 60 })],
    });
    assert.equal(getDeckSlotStatus(modern60).canOfferSwap, true);

    // Default swap target resolution matches modal picker order: cutCandidates -> sameRole -> others
    const heavyCut = makeCard({
      id: 'heavy_cut',
      name: 'Colossal Dreadmaw',
      cmc: 6,
      typeLine: 'Creature — Dinosaur',
      oracleText: 'Trample',
    });
    const rampCard = makeCard({
      id: 'ramp_1',
      name: 'Cultivate',
      cmc: 3,
      typeLine: 'Sorcery',
      oracleText: 'Search your library for up to two basic land cards, reveal those cards, put one onto the battlefield tapped and the other into your hand.',
    });
    const otherCard = makeCard({
      id: 'other_1',
      name: 'Llanowar Elves',
      cmc: 1,
      typeLine: 'Creature — Elf Druid',
      oracleText: '{T}: Add {G}.',
    });
    const swapDeck = makeDeck({
      format: 'Commander',
      commander: cmd,
      mainboard: [heavyCut, rampCard, otherCard],
    });
    const baseReport = computeDeckBalanceReport(swapDeck);
    const reportWithCut = {
      ...baseReport,
      cutCandidates: [{ card: heavyCut, reasons: ['CMC elevato (6)'], score: 30 }],
    };

    const targetFromCut = getDefaultSwapTarget(swapDeck, reportWithCut, 'ramp', 'Arcane Signet');
    const groupsFromCut = buildSwapTargetGroups(swapDeck, reportWithCut, 'ramp', 'Arcane Signet');
    assert.equal(targetFromCut?.source, 'cut');
    assert.equal(targetFromCut?.card.name, 'Colossal Dreadmaw');
    assert.equal(groupsFromCut.all[0]?.id, targetFromCut?.card.id);

    // If incoming card has the same name as top cut, skips it and falls back cleanly
    const reportNoCut = { ...baseReport, cutCandidates: [] };
    const targetSameRole = getDefaultSwapTarget(swapDeck, reportNoCut, 'ramp', 'Arcane Signet');
    assert.equal(targetSameRole?.source, 'sameRole');
    assert.ok(targetSameRole?.card.id);

    // Excludes incoming card itself from swap targets
    const selfSkipped = getDefaultSwapTarget(swapDeck, reportWithCut, 'ramp', 'Colossal Dreadmaw');
    assert.notEqual(selfSkipped?.card.name, 'Colossal Dreadmaw');
  });
});

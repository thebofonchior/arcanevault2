import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import type { CardRecord, DeckCard, DeckRecord } from '../src/types/mtg';
import type { ScryfallCard, ScryfallRelatedCard } from '../src/lib/scryfall';
import {
  buildTokenFunctionalKey,
  buildTokenProxyPrintHtml,
  classifyDeckTokenCategory,
  clearDeckTokensCache,
  extractEffectiveTokenData,
  filterTokensByZones,
  findOwnedTokenQty,
  formatDeckTokensChecklist,
  getCachedDeckTokens,
  isRelevantRelatedPart,
  resolveDeckTokens,
} from '../src/lib/deckTokens';

const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
  clearDeckTokensCache();
});

function makeDeckCard(partial: Partial<DeckCard> & { name: string }): DeckCard {
  return {
    id: partial.id || `dc_${partial.name.toLowerCase().replace(/[^a-z0-9]/g, '_')}`,
    scryfallId: partial.scryfallId,
    name: partial.name,
    setCode: partial.setCode || 'TST',
    typeLine: partial.typeLine || 'Creature — Human',
    manaCost: partial.manaCost ?? '{1}{W}',
    cmc: partial.cmc ?? 2,
    colors: partial.colors ?? ['W'],
    colorIdentity: partial.colorIdentity ?? ['W'],
    qty: partial.qty ?? 1,
    image: partial.image,
  };
}

function makeDeck(partial: Partial<DeckRecord>): DeckRecord {
  return {
    id: partial.id || 'deck_tokens_test',
    name: partial.name || 'Token Test Deck',
    format: partial.format || 'Commander',
    commander: partial.commander ?? null,
    partnerCommander: partial.partnerCommander ?? null,
    mainboard: partial.mainboard ?? [],
    sideboard: partial.sideboard ?? [],
    maybeboard: partial.maybeboard ?? [],
    createdAt: 1,
    updatedAt: 1,
  };
}

function makeScryfallCard(partial: Partial<ScryfallCard> & { id: string; name: string }): ScryfallCard {
  return {
    id: partial.id,
    oracle_id: partial.oracle_id,
    name: partial.name,
    set: partial.set || 'tst',
    set_name: partial.set_name || 'Test Set',
    collector_number: partial.collector_number || '1',
    rarity: partial.rarity || 'common',
    type_line: partial.type_line || 'Token Creature — Soldier',
    cmc: partial.cmc ?? 0,
    colors: partial.colors,
    oracle_text: partial.oracle_text,
    power: partial.power,
    toughness: partial.toughness,
    loyalty: partial.loyalty,
    artist: partial.artist,
    layout: partial.layout || 'token',
    image_uris: partial.image_uris,
    card_faces: partial.card_faces,
    prices: partial.prices,
    purchase_uris: partial.purchase_uris,
    scryfall_uri: partial.scryfall_uri,
    all_parts: partial.all_parts,
  };
}

describe('35. Deck Tokens Resolution Engine, UI Integration & Security', () => {
  it('filters all_parts accurately: accepts tokens, emblems, dungeons & markers, rejects regular cards and meld pieces', () => {
    const source = { id: '11111111-1111-1111-1111-111111111111', name: 'Disa the Restless' };

    const cases: Array<[ScryfallRelatedCard, boolean]> = [
      [
        {
          id: '22222222-2222-2222-2222-222222222222',
          component: 'token',
          name: 'Tarmogoyf',
          type_line: 'Token Creature — Lhurgoyf',
          uri: 'https://api.scryfall.com/cards/22222222-2222-2222-2222-222222222222',
        },
        true,
      ],
      [
        {
          id: '33333333-3333-3333-3333-333333333333',
          component: 'token',
          name: 'Chandra, Torch of Defiance Emblem',
          type_line: 'Emblem — Chandra',
          uri: 'https://api.scryfall.com/cards/33333333-3333-3333-3333-333333333333',
        },
        true,
      ],
      [
        {
          id: '44444444-4444-4444-4444-444444444444',
          component: 'combo_piece',
          name: 'The Monarch',
          type_line: 'Card',
          uri: 'https://api.scryfall.com/cards/44444444-4444-4444-4444-444444444444',
        },
        true,
      ],
      [
        {
          id: '55555555-5555-5555-5555-555555555555',
          component: 'combo_piece',
          name: 'The Initiative // Undercity',
          type_line: 'Card // Dungeon — Undercity',
          uri: 'https://api.scryfall.com/cards/55555555-5555-5555-5555-555555555555',
        },
        true,
      ],
      [
        {
          id: '66666666-6666-6666-6666-666666666666',
          component: 'combo_piece',
          name: 'Festering Newt',
          type_line: 'Creature — Salamander',
          uri: 'https://api.scryfall.com/cards/66666666-6666-6666-6666-666666666666',
        },
        false,
      ],
      [
        {
          id: '77777777-7777-7777-7777-777777777777',
          component: 'meld_result',
          name: 'Urza, Planeswalker',
          type_line: 'Legendary Planeswalker — Urza',
          uri: 'https://api.scryfall.com/cards/77777777-7777-7777-7777-777777777777',
        },
        false,
      ],
      [
        {
          id: '88888888-8888-8888-8888-888888888888',
          component: 'combo_piece',
          name: 'Double-Faced Substitute Card',
          type_line: 'Card',
          uri: 'https://api.scryfall.com/cards/88888888-8888-8888-8888-888888888888',
        },
        false,
      ],
      [
        {
          id: source.id,
          component: 'combo_piece',
          name: source.name,
          type_line: 'Legendary Creature — Human Scout',
          uri: 'https://api.scryfall.com/cards/11111111-1111-1111-1111-111111111111',
        },
        false,
      ],
    ];

    for (const [part, expected] of cases) {
      assert.equal(
        isRelevantRelatedPart(part, source),
        expected,
        `Unexpected relevance for ${part.name} (${part.component} / ${part.type_line})`
      );
    }
  });

  it('isolates matching face on unrelated Commander precon double_faced_token while keeping linked transforming/marker DFCs intact', () => {
    const preconDfc = makeScryfallCard({
      id: 'aaaa1111-1111-1111-1111-111111111111',
      name: 'Treasure // Zombie',
      type_line: 'Token Artifact — Treasure // Token Creature — Zombie',
      layout: 'double_faced_token',
      card_faces: [
        {
          name: 'Treasure',
          type_line: 'Token Artifact — Treasure',
          colors: [],
          oracle_text: '{T}, Sacrifice this artifact: Add one mana of any color.',
          image_uris: { grid: 'https://cards.scryfall.io/normal/front/t/r/treasure.jpg' },
        },
        {
          name: 'Zombie',
          type_line: 'Token Creature — Zombie',
          power: '2',
          toughness: '2',
          colors: ['B'],
          oracle_text: '',
          image_uris: { grid: 'https://cards.scryfall.io/normal/back/z/o/zombie.jpg' },
        },
      ],
    });

    const isolatedTreasure = extractEffectiveTokenData(preconDfc, 'Treasure');
    assert.equal(isolatedTreasure.name, 'Treasure');
    assert.equal(isolatedTreasure.typeLine, 'Token Artifact — Treasure');
    assert.equal(isolatedTreasure.isDoubleFaced, false);
    assert.equal(isolatedTreasure.imageBack, undefined);
    assert.equal(isolatedTreasure.image, 'https://cards.scryfall.io/normal/front/t/r/treasure.jpg');
    assert.equal(classifyDeckTokenCategory(isolatedTreasure.typeLine), 'noncreature');

    // Unrelated precon Token // Emblem must also isolate only the requested Token face
    const tokenAndEmblemDfc = makeScryfallCard({
      id: 'aaaa1111-2222-1111-1111-111111111111',
      name: 'Treasure // Elspeth Emblem',
      type_line: 'Token Artifact — Treasure // Emblem — Elspeth',
      layout: 'double_faced_token',
      card_faces: [
        {
          name: 'Treasure',
          type_line: 'Token Artifact — Treasure',
          colors: [],
          oracle_text: '{T}, Sacrifice this artifact: Add one mana of any color.',
          image_uris: { grid: 'https://cards.scryfall.io/normal/front/t/r/treasure2.jpg' },
        },
        {
          name: 'Elspeth Emblem',
          type_line: 'Emblem — Elspeth',
          colors: [],
          oracle_text: 'Creatures you control get +2/+2 and have flying.',
          image_uris: { grid: 'https://cards.scryfall.io/normal/back/e/l/elspeth.jpg' },
        },
      ],
    });
    const isolatedFromEmblem = extractEffectiveTokenData(tokenAndEmblemDfc, 'Treasure');
    assert.equal(isolatedFromEmblem.name, 'Treasure');
    assert.equal(isolatedFromEmblem.isDoubleFaced, false);

    // Linked transforming token (Incubator // Phyrexian) MUST keep both faces
    const incubatorDfc = makeScryfallCard({
      id: 'aaaa2222-2222-2222-2222-222222222222',
      name: 'Incubator // Phyrexian',
      type_line: 'Token Artifact — Incubator // Token Artifact Creature — Phyrexian',
      layout: 'double_faced_token',
      card_faces: [
        {
          name: 'Incubator',
          type_line: 'Token Artifact — Incubator',
          colors: [],
          oracle_text: '{2}: Transform this artifact.',
          image_uris: { grid: 'https://cards.scryfall.io/normal/front/i/n/incubator.jpg' },
        },
        {
          name: 'Phyrexian',
          type_line: 'Token Artifact Creature — Phyrexian',
          power: '0',
          toughness: '0',
          colors: [],
          oracle_text: '',
          image_uris: { grid: 'https://cards.scryfall.io/normal/back/p/h/phyrexian.jpg' },
        },
      ],
    });
    const extractedIncubator = extractEffectiveTokenData(incubatorDfc, 'Incubator');
    assert.equal(extractedIncubator.isDoubleFaced, true);
    assert.equal(extractedIncubator.image, 'https://cards.scryfall.io/normal/front/i/n/incubator.jpg');
    assert.equal(extractedIncubator.imageBack, 'https://cards.scryfall.io/normal/back/p/h/phyrexian.jpg');
    assert.equal(classifyDeckTokenCategory(extractedIncubator.typeLine), 'creature');

    // Linked DFC marker (The Initiative // Undercity) MUST keep both faces
    const initiativeDfc = makeScryfallCard({
      id: 'aaaa3333-3333-3333-3333-333333333333',
      name: 'The Initiative // Undercity',
      type_line: 'Card // Dungeon — Undercity',
      layout: 'double_faced_token',
      card_faces: [
        {
          name: 'The Initiative',
          type_line: 'Card',
          colors: [],
          image_uris: { grid: 'https://cards.scryfall.io/normal/front/i/n/initiative.jpg' },
        },
        {
          name: 'Undercity',
          type_line: 'Dungeon — Undercity',
          colors: [],
          image_uris: { grid: 'https://cards.scryfall.io/normal/back/u/n/undercity.jpg' },
        },
      ],
    });
    const extractedInit = extractEffectiveTokenData(initiativeDfc, 'The Initiative // Undercity');
    assert.equal(extractedInit.isDoubleFaced, true);
    assert.equal(classifyDeckTokenCategory(extractedInit.typeLine), 'emblem_marker');
  });

  it('deduplicates multi-set tokens, keeps distinct functional tokens separate, caches efficiently, and filters by zone', async () => {
    const ID_TITHE = '10000000-0000-4000-8000-000000000001';
    const ID_RAGAVAN = '10000000-0000-4000-8000-000000000002';
    const ID_CHANDRA = '10000000-0000-4000-8000-000000000003';
    const ID_MONARCH_CARD = '10000000-0000-4000-8000-000000000004';
    const ID_MAYBE_SOLDIER = '10000000-0000-4000-8000-000000000005';
    const ID_SIDE_GOBLIN = '10000000-0000-4000-8000-000000000006';

    const TOK_TREASURE_RNA = '20000000-0000-4000-8000-000000000001';
    const TOK_TREASURE_DFC = '20000000-0000-4000-8000-000000000002';
    const TOK_EMBLEM_CHANDRA = '20000000-0000-4000-8000-000000000003';
    const TOK_MONARCH = '20000000-0000-4000-8000-000000000004';
    const TOK_SOLDIER_PLAIN = '20000000-0000-4000-8000-000000000005';
    const TOK_GOBLIN = '20000000-0000-4000-8000-000000000006';

    const dbById = new Map<string, ScryfallCard>([
      [
        ID_TITHE,
        makeScryfallCard({
          id: ID_TITHE,
          name: 'Smothering Tithe',
          set: 'rna',
          type_line: 'Enchantment',
          layout: 'normal',
          all_parts: [
            {
              id: TOK_TREASURE_DFC,
              component: 'token',
              name: 'Treasure',
              type_line: 'Token Artifact — Treasure',
              uri: `https://api.scryfall.com/cards/${TOK_TREASURE_DFC}`,
            },
          ],
        }),
      ],
      [
        ID_RAGAVAN,
        makeScryfallCard({
          id: ID_RAGAVAN,
          name: 'Ragavan, Nimble Pilferer',
          set: 'mh2',
          type_line: 'Legendary Creature — Monkey Pirate',
          layout: 'normal',
          all_parts: [
            {
              id: TOK_TREASURE_RNA,
              component: 'token',
              name: 'Treasure',
              type_line: 'Token Artifact — Treasure',
              uri: `https://api.scryfall.com/cards/${TOK_TREASURE_RNA}`,
            },
          ],
        }),
      ],
      [
        ID_CHANDRA,
        makeScryfallCard({
          id: ID_CHANDRA,
          name: 'Chandra, Torch of Defiance',
          set: 'kld',
          type_line: 'Legendary Planeswalker — Chandra',
          layout: 'normal',
          all_parts: [
            {
              id: TOK_EMBLEM_CHANDRA,
              component: 'token',
              name: 'Chandra, Torch of Defiance Emblem',
              type_line: 'Emblem — Chandra',
              uri: `https://api.scryfall.com/cards/${TOK_EMBLEM_CHANDRA}`,
            },
          ],
        }),
      ],
      [
        ID_MONARCH_CARD,
        makeScryfallCard({
          id: ID_MONARCH_CARD,
          name: 'Court of Grace',
          set: 'cmr',
          type_line: 'Enchantment',
          layout: 'normal',
          all_parts: [
            {
              id: TOK_MONARCH,
              component: 'combo_piece',
              name: 'The Monarch',
              type_line: 'Card',
              uri: `https://api.scryfall.com/cards/${TOK_MONARCH}`,
            },
          ],
        }),
      ],
      [
        ID_MAYBE_SOLDIER,
        makeScryfallCard({
          id: ID_MAYBE_SOLDIER,
          name: 'Raise the Alarm',
          set: 'm20',
          type_line: 'Instant',
          layout: 'normal',
          all_parts: [
            {
              id: TOK_SOLDIER_PLAIN,
              component: 'token',
              name: 'Soldier',
              type_line: 'Token Creature — Soldier',
              uri: `https://api.scryfall.com/cards/${TOK_SOLDIER_PLAIN}`,
            },
          ],
        }),
      ],
      [
        ID_SIDE_GOBLIN,
        makeScryfallCard({
          id: ID_SIDE_GOBLIN,
          name: 'Krenko, Mob Boss',
          set: 'm13',
          type_line: 'Legendary Creature — Goblin Warrior',
          layout: 'normal',
          all_parts: [
            {
              id: TOK_GOBLIN,
              component: 'token',
              name: 'Goblin',
              type_line: 'Token Creature — Goblin',
              uri: `https://api.scryfall.com/cards/${TOK_GOBLIN}`,
            },
          ],
        }),
      ],
      // Token definitions
      [
        TOK_TREASURE_DFC,
        makeScryfallCard({
          id: TOK_TREASURE_DFC,
          name: 'Treasure // Zombie',
          set: 'tcmr',
          set_name: 'Commander Legends Tokens',
          layout: 'double_faced_token',
          type_line: 'Token Artifact — Treasure // Token Creature — Zombie',
          card_faces: [
            {
              name: 'Treasure',
              type_line: 'Token Artifact — Treasure',
              colors: [],
              oracle_text: '{T}, Sacrifice this artifact: Add one mana of any color.',
              image_uris: { grid: 'https://cards.scryfall.io/normal/front/1/1/treasure-dfc.jpg' },
            },
            {
              name: 'Zombie',
              type_line: 'Token Creature — Zombie',
              power: '2',
              toughness: '2',
              colors: ['B'],
              image_uris: { grid: 'https://cards.scryfall.io/normal/back/1/1/zombie-dfc.jpg' },
            },
          ],
        }),
      ],
      [
        TOK_TREASURE_RNA,
        makeScryfallCard({
          id: TOK_TREASURE_RNA,
          oracle_id: 'oracle-treasure-001',
          name: 'Treasure',
          set: 'tmh2',
          set_name: 'Modern Horizons 2 Tokens',
          collector_number: '18',
          type_line: 'Token Artifact — Treasure',
          colors: [],
          oracle_text: '{T}, Sacrifice this artifact: Add one mana of any color.',
          image_uris: { grid: 'https://cards.scryfall.io/normal/front/2/2/treasure-mh2.jpg' },
          purchase_uris: { cardmarket: 'https://www.cardmarket.com/en/Magic/Cards/Treasure-Token' },
          scryfall_uri: 'https://scryfall.com/card/tmh2/18/treasure',
        }),
      ],
      [
        TOK_EMBLEM_CHANDRA,
        makeScryfallCard({
          id: TOK_EMBLEM_CHANDRA,
          oracle_id: 'oracle-chandra-emblem',
          name: 'Chandra, Torch of Defiance Emblem',
          set: 'tkld',
          set_name: 'Kaladesh Tokens',
          layout: 'emblem',
          type_line: 'Emblem — Chandra',
          colors: [],
          oracle_text: 'Whenever you cast a spell, this emblem deals 5 damage to any target.',
          image_uris: { grid: 'https://cards.scryfall.io/normal/front/3/3/chandra-emblem.jpg' },
        }),
      ],
      [
        TOK_MONARCH,
        makeScryfallCard({
          id: TOK_MONARCH,
          oracle_id: 'oracle-monarch',
          name: 'The Monarch',
          set: 'tcmr',
          set_name: 'Commander Legends Tokens',
          type_line: 'Card',
          colors: [],
          oracle_text: 'At the beginning of the monarch’s end step, that player draws a card.',
          image_uris: { grid: 'https://cards.scryfall.io/normal/front/4/4/monarch.jpg' },
        }),
      ],
      [
        TOK_SOLDIER_PLAIN,
        makeScryfallCard({
          id: TOK_SOLDIER_PLAIN,
          oracle_id: 'oracle-soldier-11w',
          name: 'Soldier',
          set: 'tm20',
          type_line: 'Token Creature — Soldier',
          power: '1',
          toughness: '1',
          colors: ['W'],
          image_uris: { grid: 'https://cards.scryfall.io/normal/front/5/5/soldier.jpg' },
        }),
      ],
      [
        TOK_GOBLIN,
        makeScryfallCard({
          id: TOK_GOBLIN,
          oracle_id: 'oracle-goblin-11r',
          name: 'Goblin',
          set: 'tm13',
          type_line: 'Token Creature — Goblin',
          power: '1',
          toughness: '1',
          colors: ['R'],
          image_uris: { grid: 'https://cards.scryfall.io/normal/front/6/6/goblin.jpg' },
        }),
      ],
    ]);

    let fetchCalls = 0;
    const requestedIdsPerCall: string[][] = [];

    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.includes('/cards/collection')) {
        fetchCalls++;
        const body = JSON.parse(String(init?.body || '{}')) as {
          identifiers?: Array<{ id?: string; name?: string }>;
        };
        const ids = (body.identifiers || []).map((x) => x.id || x.name || '');
        requestedIdsPerCall.push(ids);
        const data: ScryfallCard[] = [];
        for (const ident of body.identifiers || []) {
          if (ident.id && dbById.has(ident.id)) {
            data.push(dbById.get(ident.id)!);
          }
        }
        return new Response(JSON.stringify({ object: 'list', data }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response(JSON.stringify({ object: 'error', status: 404 }), { status: 404 });
    }) as typeof fetch;

    const deck = makeDeck({
      commander: makeDeckCard({ id: 'c_rag', name: 'Ragavan, Nimble Pilferer', scryfallId: ID_RAGAVAN }),
      mainboard: [
        makeDeckCard({ id: 'm_tithe', name: 'Smothering Tithe', scryfallId: ID_TITHE }),
        makeDeckCard({ id: 'm_chandra', name: 'Chandra, Torch of Defiance', scryfallId: ID_CHANDRA }),
        makeDeckCard({ id: 'm_court', name: 'Court of Grace', scryfallId: ID_MONARCH_CARD }),
      ],
      sideboard: [makeDeckCard({ id: 's_krenko', name: 'Krenko, Mob Boss', scryfallId: ID_SIDE_GOBLIN })],
      maybeboard: [makeDeckCard({ id: 'mb_alarm', name: 'Raise the Alarm', scryfallId: ID_MAYBE_SOLDIER })],
    });

    const res = await resolveDeckTokens(deck);
    assert.equal(fetchCalls, 2, 'Should make exactly 1 source batch + 1 token batch call');
    assert.equal(res.scannedCardsCount, 6);
    assert.equal(res.unresolvedCardsCount, 0);
    assert.equal(res.tokens.length, 5, 'Treasure from 2 printings should deduplicate into 1 entry');

    // Treasure should be first (2 producers) and prefer the clean single-faced MH2 printing over precon DFC
    const treasure = res.tokens[0];
    assert.equal(treasure.name, 'Treasure');
    assert.equal(treasure.producers.length, 2);
    assert.equal(treasure.producers[0].zone, 'commander');
    assert.equal(treasure.producers[0].name, 'Ragavan, Nimble Pilferer');
    assert.equal(treasure.producers[1].name, 'Smothering Tithe');
    assert.equal(treasure.variants.length, 2);
    assert.equal(treasure.scryfallId, TOK_TREASURE_RNA, 'Clean single-faced printing should win primary slot');
    assert.equal(treasure.isDoubleFaced, false);

    // Warm cache hit requires 0 network calls
    assert.ok(getCachedDeckTokens(deck));
    const cachedRes = await resolveDeckTokens(deck);
    assert.equal(fetchCalls, 2, 'Second call for same deck should hit cache with 0 fetches');
    assert.equal(cachedRes.tokens.length, 5);

    // Zone filtering: default (Sideboard ON, Maybeboard OFF) hides Soldier; both OFF hides Goblin too
    const activeDefault = filterTokensByZones(res.tokens, {
      includeSideboard: true,
      includeMaybeboard: false,
    });
    assert.equal(activeDefault.length, 4);
    assert.ok(!activeDefault.some((t) => t.name === 'Soldier'));
    assert.ok(activeDefault.some((t) => t.name === 'Goblin'));

    const mainOnly = filterTokensByZones(res.tokens, {
      includeSideboard: false,
      includeMaybeboard: false,
    });
    assert.equal(mainOnly.length, 3);
    assert.ok(!mainOnly.some((t) => t.name === 'Goblin'));
    assert.ok(mainOnly.some((t) => t.name === 'The Monarch'));
    assert.ok(mainOnly.some((t) => t.name === 'Chandra, Torch of Defiance Emblem'));
  });

  it('matches physical Vault token ownership accurately without false positives on regular cards', () => {
    const tarmogoyfToken = {
      scryfallId: 'tok-goyf-1',
      name: 'Tarmogoyf',
      power: '*',
      toughness: '1+*',
      variants: [{ scryfallId: 'tok-goyf-1', setCode: 'TMH3', setName: 'MH3 Tokens' }],
    };

    const collection: Array<Pick<CardRecord, 'scryfallId' | 'name' | 'typeLine' | 'power' | 'toughness' | 'qty'>> = [
      {
        scryfallId: 'real-goyf-fut',
        name: 'Tarmogoyf',
        typeLine: 'Creature — Lhurgoyf',
        power: '*',
        toughness: '1+*',
        qty: 4,
      },
      {
        scryfallId: 'tok-soldier-22',
        name: 'Soldier',
        typeLine: 'Token Creature — Soldier',
        power: '2',
        toughness: '2',
        qty: 3,
      },
      {
        scryfallId: 'tok-soldier-11',
        name: 'Soldier',
        typeLine: 'Token Creature — Soldier',
        power: '1',
        toughness: '1',
        qty: 2,
      },
    ];

    // Real Tarmogoyf in collection MUST NOT count as owning the Tarmogoyf token!
    assert.equal(findOwnedTokenQty(tarmogoyfToken, collection), 0);

    // 1/1 Soldier token matches ONLY the 1/1 Soldier token (2x), not the 2/2 Soldier token (3x)
    assert.equal(
      findOwnedTokenQty(
        {
          scryfallId: 'different-set-soldier-11',
          name: 'Soldier',
          power: '1',
          toughness: '1',
          variants: [],
        },
        collection
      ),
      2
    );

    // Direct Scryfall UUID match always counts
    assert.equal(
      findOwnedTokenQty(
        {
          scryfallId: 'tok-goyf-1',
          name: 'Tarmogoyf',
          variants: [],
        },
        [{ scryfallId: 'tok-goyf-1', name: 'Tarmogoyf', typeLine: 'Token Creature — Lhurgoyf', qty: 3 }]
      ),
      3
    );
  });

  it('distinguishes functional keys for tokens with different abilities or stats', () => {
    const kPlain = buildTokenFunctionalKey({
      name: 'Soldier',
      typeLine: 'Token Creature — Soldier',
      power: '1',
      toughness: '1',
      colors: ['W'],
      oracleText: '',
    });
    const kLifelink = buildTokenFunctionalKey({
      name: 'Soldier',
      typeLine: 'Token Creature — Soldier',
      power: '1',
      toughness: '1',
      colors: ['W'],
      oracleText: 'Lifelink',
    });
    const kRW = buildTokenFunctionalKey({
      name: 'Soldier',
      typeLine: 'Token Creature — Soldier',
      power: '1',
      toughness: '1',
      colors: ['R', 'W'],
      oracleText: '',
    });
    assert.notEqual(kPlain, kLifelink);
    assert.notEqual(kPlain, kRW);
    assert.notEqual(kLifelink, kRW);
  });

  it('exports clean checklists and XSS-safe A4 proxy HTML with Scryfall-pinned images', () => {
    const checklist = formatDeckTokensChecklist('My Tokens', [
      {
        key: 'k1',
        scryfallId: '30000000-0000-4000-8000-000000000001',
        name: 'Goblin',
        typeLine: 'Token Creature — Goblin',
        category: 'creature',
        power: '1',
        toughness: '1',
        colors: ['R'],
        oracleText: 'Haste',
        isDoubleFaced: false,
        producers: [
          { cardId: 'c1', name: 'Krenko, Mob Boss', zone: 'commander', qty: 1 },
        ],
        variants: [],
      },
    ]);
    assert.match(checklist, /Goblin 1\/1 \[R\]/);
    assert.match(checklist, /Prodotto da: Krenko, Mob Boss/);

    const html = buildTokenProxyPrintHtml('<script>alert(1)</script>', [
      {
        name: 'Treasure "Gold"',
        image: 'https://evil.example.com/pwn.jpg',
        scryfallId: '30000000-0000-4000-8000-000000000001',
        qty: 10,
      },
    ]);
    assert.ok(!html.includes('<script>alert(1)</script>'), 'Deck name must be HTML-escaped');
    assert.ok(!html.includes('evil.example.com'), 'Untrusted non-Scryfall image URL must be rejected');
    assert.ok(html.includes('referrerpolicy="no-referrer"'));
    // 10 cards => 2 pages (9 + 1)
    assert.equal((html.match(/<div class="page">/g) || []).length, 2);
  });

  it('integrates tokens across DeckDetailPage, PublicDeckSharePage, FriendDeckPreviewModal, and uses native <dialog> accessibility', () => {
    const read = (rel: string) => fs.readFileSync(path.resolve(process.cwd(), rel), 'utf8');
    const detailPage = read('src/pages/DeckDetailPage.tsx');
    const sharePage = read('src/pages/PublicDeckSharePage.tsx');
    const friendModal = read('src/components/FriendDeckPreviewModal.tsx');
    const tokenDialog = read('src/components/DeckTokenDetailDialog.tsx');
    const tokenTab = read('src/components/DeckTokensTab.tsx');

    assert.match(detailPage, /DeckTokensTab/);
    assert.match(detailPage, /\['tokens',\s*'Token & Pedine'/);
    assert.match(sharePage, /<DeckTokensCompactSection\s+deck=\{deck\}/);
    assert.match(friendModal, /<DeckTokensCompactSection\s+deck=\{deck\}\s+nested/);

    // Modern Web Guidance: native <dialog> with closedby="any", showModal(), no redundant role="dialog" / aria-modal
    assert.match(tokenDialog, /<dialog\b/);
    assert.match(tokenDialog, /closedby:\s*'any'/);
    assert.match(tokenDialog, /dialog\.showModal\(\)/);
    assert.match(tokenDialog, /'closedBy'\s+in\s+HTMLDialogElement\.prototype/);
    assert.doesNotMatch(tokenDialog, /role="dialog"|aria-modal/);

    assert.match(tokenTab, /<dialog\b/);
    assert.match(tokenTab, /closedby:\s*'any'/);
    assert.match(tokenTab, /dialog\.showModal\(\)/);
    assert.doesNotMatch(tokenTab, /role="dialog"|aria-modal/);
  });
});

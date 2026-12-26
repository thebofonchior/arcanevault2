import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import type { CardRecord, DeckCard, DeckRecord } from '../src/types/mtg';
import {
  applySimilarCardAddToZone,
  applySimilarCardSwapInZone,
  buildSimilarCardsScryfallQuery,
  clearSimilarCardsCache,
  extractCardEffectProfile,
  fetchSimilarCardsForDeckCard,
  findVaultSimilarCards,
  scoreCardEffectSimilarity,
} from '../src/lib/similarCards';

function makeDeckCard(partial: Partial<DeckCard> & { name: string }): DeckCard {
  return {
    id: partial.id || `dc_${partial.name.toLowerCase().replace(/[^a-z0-9]/g, '_')}`,
    name: partial.name,
    setCode: partial.setCode || 'TST',
    setName: partial.setName || 'Test Set',
    typeLine: partial.typeLine || 'Creature — Human',
    manaCost: partial.manaCost ?? '{1}{R}',
    cmc: partial.cmc ?? 2,
    colors: partial.colors ?? ['R'],
    colorIdentity: partial.colorIdentity ?? partial.colors ?? ['R'],
    oracleText: partial.oracleText ?? '',
    priceEur: partial.priceEur ?? 1,
    qty: partial.qty ?? 1,
    producedMana: partial.producedMana,
    legalities: partial.legalities ?? { commander: 'legal', modern: 'legal', standard: 'legal' },
    customGroups: partial.customGroups,
    customGroup: partial.customGroup,
    layout: partial.layout,
  };
}

function makeVaultCard(partial: Partial<CardRecord> & { name: string }): CardRecord {
  return {
    id: partial.id || `vc_${partial.name.toLowerCase().replace(/[^a-z0-9]/g, '_')}`,
    name: partial.name,
    setCode: partial.setCode || 'TST',
    setName: partial.setName || 'Test Set',
    collectorNumber: '1',
    rarity: partial.rarity || 'rare',
    typeLine: partial.typeLine || 'Creature — Human',
    manaCost: partial.manaCost ?? '{1}{R}',
    cmc: partial.cmc ?? 2,
    colors: partial.colors ?? ['R'],
    colorIdentity: partial.colorIdentity ?? partial.colors ?? ['R'],
    oracleText: partial.oracleText ?? '',
    foil: false,
    condition: 'NM',
    language: 'EN',
    qty: partial.qty ?? 1,
    priceEur: partial.priceEur ?? 2,
    initialPrice: partial.priceEur ?? 2,
    albumId: 'alb_1',
    addedAt: 1,
    legalities: partial.legalities ?? { commander: 'legal', modern: 'legal', standard: 'legal' },
    layout: partial.layout,
  };
}

function makeCommanderDeck(
  colors: string[],
  mainboard: DeckCard[],
  format: DeckRecord['format'] = 'Commander'
): DeckRecord {
  return {
    id: 'deck_test',
    name: 'Test Deck',
    format,
    colorIdentity: colors,
    commander:
      format === 'Commander'
        ? makeDeckCard({
            id: 'cmd_1',
            name: 'Test Commander',
            typeLine: 'Legendary Creature — Wizard',
            manaCost: colors.length ? colors.map((c) => `{${c}}`).join('') : '{4}',
            colors,
            colorIdentity: colors,
          })
        : null,
    mainboard,
    sideboard: [],
    maybeboard: [],
    createdAt: 1,
    updatedAt: 1,
  };
}

const originalFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = originalFetch;
  clearSimilarCardsCache();
});

describe('34. Similar Cards by Effect Engine & Deck Builder Isolation', () => {
  it('profiles Dire Fleet Daredevil accurately and ranks opponent-graveyard/exile casting effects above unrelated cards', () => {
    const daredevil = makeDeckCard({
      name: 'Dire Fleet Daredevil',
      typeLine: 'Creature — Human Pirate',
      manaCost: '{1}{R}',
      cmc: 2,
      colors: ['R'],
      colorIdentity: ['R'],
      oracleText:
        "First strike\nWhen Dire Fleet Daredevil enters, exile target instant or sorcery card from an opponent's graveyard. You may cast it this turn, and mana of any type can be spent to cast that spell. If that spell would be put into a graveyard this turn, exile it instead.",
    });

    const profile = extractCardEffectProfile(daredevil);
    const effectIds = profile.effects.map((e) => e.id);
    assert.ok(effectIds.includes('cast_opponent_gy'), `Expected cast_opponent_gy, got ${effectIds}`);
    assert.ok(effectIds.includes('theft_exile_cast'), `Expected theft_exile_cast, got ${effectIds}`);

    const snapcaster = makeDeckCard({
      name: 'Snapcaster Mage',
      typeLine: 'Creature — Human Wizard',
      manaCost: '{1}{U}',
      cmc: 2,
      colors: ['U'],
      colorIdentity: ['U'],
      oracleText:
        'Flash\nWhen Snapcaster Mage enters, target instant or sorcery card in your graveyard gains flashback until end of turn.',
    });
    const ragavan = makeDeckCard({
      name: 'Ragavan, Nimble Pilferer',
      typeLine: 'Legendary Creature — Monkey Pirate',
      manaCost: '{R}',
      cmc: 1,
      colors: ['R'],
      colorIdentity: ['R'],
      oracleText:
        "Whenever Ragavan deals combat damage to a player, create a Treasure token and exile the top card of that player's library. Until end of turn, you may cast that card.",
    });
    const spelltwine = makeDeckCard({
      name: 'Spelltwine',
      typeLine: 'Sorcery',
      manaCost: '{5}{U}',
      cmc: 6,
      colors: ['U'],
      colorIdentity: ['U'],
      oracleText:
        "Exile target instant or sorcery card from your graveyard and target instant or sorcery card from an opponent's graveyard. Copy those cards. Cast the copies if able without paying their mana costs.",
    });
    const unrelatedBear = makeDeckCard({
      name: 'Goblin Piker',
      typeLine: 'Creature — Goblin Warrior',
      manaCost: '{1}{R}',
      cmc: 2,
      colors: ['R'],
      colorIdentity: ['R'],
      oracleText: '',
    });

    const snapScore = scoreCardEffectSimilarity(profile, snapcaster);
    const ragScore = scoreCardEffectSimilarity(profile, ragavan);
    const twineScore = scoreCardEffectSimilarity(profile, spelltwine);
    const bearScore = scoreCardEffectSimilarity(profile, unrelatedBear);

    assert.ok(twineScore.score > bearScore.score + 25, `Spelltwine (${twineScore.score}) should beat Goblin Piker (${bearScore.score})`);
    assert.ok(snapScore.score > bearScore.score + 15, `Snapcaster (${snapScore.score}) should beat Goblin Piker (${bearScore.score})`);
    assert.ok(ragScore.score > bearScore.score + 10, `Ragavan (${ragScore.score}) should beat Goblin Piker (${bearScore.score})`);
    assert.ok(twineScore.matchedEffects.length >= 1);
  });

  it('scores core MTG archetypes accurately (exile removal, mana rocks, doublers, aristocrats, dual lands)', () => {
    // 1. Exile removal: Swords to Plowshares -> Path to Exile > Divination
    const swords = extractCardEffectProfile(
      makeDeckCard({
        name: 'Swords to Plowshares',
        typeLine: 'Instant',
        manaCost: '{W}',
        cmc: 1,
        colors: ['W'],
        oracleText: 'Exile target creature. Its controller gains life equal to its power.',
      })
    );
    const pathScore = scoreCardEffectSimilarity(
      swords,
      makeDeckCard({
        name: 'Path to Exile',
        typeLine: 'Instant',
        manaCost: '{W}',
        cmc: 1,
        colors: ['W'],
        oracleText: 'Exile target creature. Its controller may search their library for a basic land card.',
      })
    );
    const divScore = scoreCardEffectSimilarity(
      swords,
      makeDeckCard({
        name: 'Divination',
        typeLine: 'Sorcery',
        manaCost: '{2}{U}',
        cmc: 3,
        colors: ['U'],
        oracleText: 'Draw two cards.',
      })
    );
    assert.ok(pathScore.score > divScore.score + 40);

    // 2. Token/Counter doubler: Doubling Season -> Parallel Lives > Rampant Growth
    const doubling = extractCardEffectProfile(
      makeDeckCard({
        name: 'Doubling Season',
        typeLine: 'Enchantment',
        manaCost: '{4}{G}',
        cmc: 5,
        colors: ['G'],
        oracleText:
          'If an effect would create one or more tokens under your control, it creates twice that many of those tokens instead. If an effect would put one or more counters on a permanent you control, it puts twice that many of those counters on that permanent instead.',
      })
    );
    const parallelScore = scoreCardEffectSimilarity(
      doubling,
      makeDeckCard({
        name: 'Parallel Lives',
        typeLine: 'Enchantment',
        manaCost: '{3}{G}',
        cmc: 4,
        colors: ['G'],
        oracleText:
          'If an effect would create one or more tokens under your control, it creates twice that many of those tokens instead.',
      })
    );
    assert.ok(parallelScore.score >= 50, `Expected high score for Parallel Lives, got ${parallelScore.score}`);

    // 3. Dual land isolation: Steam Vents matches UR lands, scores 0 on non-land spells
    const steamVents = extractCardEffectProfile(
      makeDeckCard({
        name: 'Steam Vents',
        typeLine: 'Land — Island Mountain',
        manaCost: '',
        cmc: 0,
        colors: [],
        colorIdentity: ['U', 'R'],
        producedMana: ['U', 'R'],
        oracleText: '({T}: Add {U} or {R}.)\nAs Steam Vents enters, you may pay 2 life. If you don\'t, it enters tapped.',
      })
    );
    const shivanReef = scoreCardEffectSimilarity(
      steamVents,
      makeDeckCard({
        name: 'Shivan Reef',
        typeLine: 'Land',
        manaCost: '',
        cmc: 0,
        colors: [],
        colorIdentity: ['U', 'R'],
        producedMana: ['C', 'U', 'R'],
        oracleText: '{T}: Add {C}.\n{T}: Add {U} or {R}. Shivan Reef deals 1 damage to you.',
      })
    );
    const boltOnLand = scoreCardEffectSimilarity(
      steamVents,
      makeDeckCard({
        name: 'Lightning Bolt',
        typeLine: 'Instant',
        manaCost: '{R}',
        cmc: 1,
        colors: ['R'],
        oracleText: 'Lightning Bolt deals 3 damage to any target.',
      })
    );
    assert.ok(shivanReef.score >= 40);
    assert.equal(boltOnLand.score, 0, 'Non-utility dual lands must not match non-land spells');
  });

  it('builds deck-format & color-identity compliant Scryfall queries', () => {
    const daredevil = makeDeckCard({
      name: 'Dire Fleet Daredevil',
      typeLine: 'Creature — Human Pirate',
      manaCost: '{1}{R}',
      cmc: 2,
      colors: ['R'],
      colorIdentity: ['R'],
      oracleText:
        "When Dire Fleet Daredevil enters, exile target instant or sorcery card from an opponent's graveyard. You may cast it this turn, and mana of any type can be spent to cast that spell.",
    });
    const izzetDeck = makeCommanderDeck(['U', 'R'], [daredevil], 'Commander');
    const q = buildSimilarCardsScryfallQuery(daredevil, izzetDeck);
    assert.ok(q.primary.includes('game:paper'));
    assert.ok(q.primary.includes('f:commander'));
    assert.ok(q.primary.includes('id<=ur'));
    assert.ok(q.primary.includes('-t:land'));
    assert.ok(q.primary.includes("opponent's graveyard"), `Query should target opponent's graveyard cast effect: ${q.primary}`);

    // Colorless Commander deck uses id=c
    const solRing = makeDeckCard({
      name: 'Sol Ring',
      typeLine: 'Artifact',
      manaCost: '{1}',
      cmc: 1,
      colors: [],
      colorIdentity: [],
      oracleText: '{T}: Add {C}{C}.',
    });
    const colorlessDeck = makeCommanderDeck([], [solRing], 'Commander');
    const qColorless = buildSimilarCardsScryfallQuery(solRing, colorlessDeck);
    assert.ok(qColorless.primary.includes('id=c'), `Expected id=c in ${qColorless.primary}`);

    // Non-commander Modern deck uses castable color operator c<=
    const modernDeck = makeCommanderDeck(['R'], [daredevil], 'Modern');
    const qModern = buildSimilarCardsScryfallQuery(daredevil, modernDeck);
    assert.ok(qModern.primary.includes('f:modern'));
    assert.ok(qModern.primary.includes('c<=r'));
  });

  it('filters Vault similar cards by color identity, legality, copy limits, and excludes the source card', () => {
    const bloodArtist = makeDeckCard({
      name: 'Blood Artist',
      typeLine: 'Creature — Vampire',
      manaCost: '{1}{B}',
      cmc: 2,
      colors: ['B'],
      colorIdentity: ['B'],
      oracleText: 'Whenever Blood Artist or another creature dies, target opponent loses 1 life and you gain 1 life.',
    });
    const alreadyInDeck = makeDeckCard({
      name: 'Zulaport Cutthroat',
      typeLine: 'Creature — Human Rogue Ally',
      manaCost: '{1}{B}',
      cmc: 2,
      colors: ['B'],
      colorIdentity: ['B'],
      oracleText: 'Whenever Zulaport Cutthroat or another creature you control dies, each opponent loses 1 life and you gain 1 life.',
    });
    const monoBlackDeck = makeCommanderDeck(['B'], [bloodArtist, alreadyInDeck], 'Commander');

    const collection: CardRecord[] = [
      makeVaultCard({ ...bloodArtist }), // same card -> excluded
      makeVaultCard({ ...alreadyInDeck }), // already 1x in Commander -> excluded
      makeVaultCard({
        name: 'Vengeful Bloodwitch',
        typeLine: 'Creature — Vampire Warlock',
        manaCost: '{1}{B}',
        cmc: 2,
        colors: ['B'],
        colorIdentity: ['B'],
        oracleText: 'Whenever Vengeful Bloodwitch or another creature you control dies, target opponent loses 1 life and you gain 1 life.',
        qty: 2,
      }),
      makeVaultCard({
        name: 'Cruel Celebrant',
        typeLine: 'Creature — Vampire',
        manaCost: '{W}{B}',
        cmc: 2,
        colors: ['W', 'B'],
        colorIdentity: ['W', 'B'], // Off-color White for Mono-B Commander -> excluded!
        oracleText: 'Whenever Cruel Celebrant or another creature or planeswalker you control dies, each opponent loses 1 life and you gain 1 life.',
      }),
      makeVaultCard({
        name: 'Banned Drain',
        typeLine: 'Creature — Vampire',
        manaCost: '{1}{B}',
        cmc: 2,
        colors: ['B'],
        colorIdentity: ['B'],
        oracleText: 'Whenever Banned Drain or another creature dies, each opponent loses 1 life and you gain 1 life.',
        legalities: { commander: 'banned' }, // Banned -> excluded!
      }),
    ];

    const matches = findVaultSimilarCards(bloodArtist, monoBlackDeck, collection);
    assert.equal(matches.length, 1);
    assert.equal(matches[0].name, 'Vengeful Bloodwitch');
    assert.equal(matches[0].ownedQty, 2);
  });

  it('deduplicates front-face Vault DFC names against full Scryfall DFC results and caches Scryfall calls', async () => {
    const source = makeDeckCard({
      name: 'Faithless Looting',
      typeLine: 'Sorcery',
      manaCost: '{R}',
      cmc: 1,
      colors: ['R'],
      colorIdentity: ['R'],
      oracleText: 'Draw two cards, then discard two cards.\nFlashback {2}{R}',
    });
    const deck = makeCommanderDeck(['R'], [source], 'Commander');
    const vaultFable = makeVaultCard({
      name: 'Fable of the Mirror-Breaker',
      typeLine: 'Enchantment — Saga',
      manaCost: '{2}{R}',
      cmc: 3,
      colors: ['R'],
      colorIdentity: ['R'],
      oracleText: 'II — You may discard up to two cards. If you do, draw that many cards.',
      qty: 1,
    });

    let fetchCalls = 0;
    globalThis.fetch = (async () => {
      fetchCalls += 1;
      return new Response(
        JSON.stringify({
          data: [
            {
              id: 'sf_fable',
              name: 'Fable of the Mirror-Breaker // Reflection of Kiki-Jiki',
              set: 'neo',
              set_name: 'Kamigawa',
              collector_number: '141',
              rarity: 'rare',
              type_line: 'Enchantment — Saga // Enchantment Creature — Goblin Shaman',
              mana_cost: '{2}{R}',
              cmc: 3,
              colors: ['R'],
              color_identity: ['R'],
              oracle_text: 'II — You may discard up to two cards. If you do, draw that many cards.',
              prices: { eur: '18.50' },
              legalities: { commander: 'legal' },
              edhrec_rank: 120,
            },
            {
              id: 'sf_thrill',
              name: 'Thrill of Possibility',
              set: 'eld',
              set_name: 'Throne of Eldraine',
              collector_number: '146',
              rarity: 'common',
              type_line: 'Instant',
              mana_cost: '{1}{R}',
              cmc: 2,
              colors: ['R'],
              color_identity: ['R'],
              oracle_text: 'As an additional cost to cast this spell, discard a card.\nDraw two cards.',
              prices: { eur: '0.15' },
              legalities: { commander: 'legal' },
              edhrec_rank: 450,
            },
          ],
          has_more: false,
          total_cards: 2,
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }) as typeof fetch;

    const first = await fetchSimilarCardsForDeckCard(source, deck, [vaultFable]);
    const fableHits = first.filter((c) => c.name.toLowerCase().includes('fable of the mirror-breaker'));
    assert.equal(fableHits.length, 1, 'Front-face Vault DFC and full-name Scryfall DFC must merge without duplication');
    assert.equal(fableHits[0].ownedQty, 1);

    const callsAfterFirst = fetchCalls;
    const second = await fetchSimilarCardsForDeckCard(source, deck, [vaultFable]);
    assert.equal(fetchCalls, callsAfterFirst, 'Second call for identical card/deck must hit cache');
    assert.equal(second.length, first.length);
  });

  it('handles add and swap operations cleanly with copy-limit checks and custom-group preservation', () => {
    const daredevil = makeDeckCard({
      id: 'dc_daredevil',
      name: 'Dire Fleet Daredevil',
      qty: 1,
      customGroups: ['Valore', 'Rimozione'],
      customGroup: 'Valore',
    });
    const deck = makeCommanderDeck(['U', 'R'], [daredevil], 'Commander');

    const incoming = makeDeckCard({ name: 'Snapcaster Mage', manaCost: '{1}{U}', cmc: 2 });
    const { id: _ignoreId, ...incomingPayload } = incoming;

    // Add to mainboard succeeds once, then rejects 2nd copy in Commander
    const added = applySimilarCardAddToZone(deck, 'mainboard', incomingPayload);
    assert.equal(added.nextDeck.mainboard.length, 2);
    assert.throws(
      () => applySimilarCardAddToZone(added.nextDeck, 'mainboard', incomingPayload),
      /limite di copie/i
    );

    // Maybeboard ignores Commander singleton cap
    const addedMaybe = applySimilarCardAddToZone(added.nextDeck, 'maybeboard', incomingPayload);
    assert.equal(addedMaybe.nextDeck.maybeboard.length, 1);

    // Swap in-place replaces Dire Fleet Daredevil at index 0 and preserves custom groups
    const swapped = applySimilarCardSwapInZone(deck, 'mainboard', 'dc_daredevil', incomingPayload, {
      preserveCustomGroups: ['Valore', 'Rimozione'],
    });
    assert.equal(swapped.nextDeck.mainboard.length, 1);
    assert.equal(swapped.nextDeck.mainboard[0].name, 'Snapcaster Mage');
    assert.deepEqual(swapped.nextDeck.mainboard[0].customGroups, ['Valore', 'Rimozione']);

    // Multi-copy swap (Modern 4x): decrements target to 3x and adds 1x incoming
    const modernDeck = makeCommanderDeck(
      ['R'],
      [makeDeckCard({ id: 'dc_bolt', name: 'Lightning Bolt', qty: 4 })],
      'Modern'
    );
    const { id: _id2, ...burstPayload } = makeDeckCard({ name: 'Burst Lightning', qty: 1 });
    const modernSwap = applySimilarCardSwapInZone(modernDeck, 'mainboard', 'dc_bolt', burstPayload);
    assert.equal(modernSwap.nextDeck.mainboard.find((c) => c.name === 'Lightning Bolt')?.qty, 3);
    assert.equal(modernSwap.nextDeck.mainboard.find((c) => c.name === 'Burst Lightning')?.qty, 1);
  });

  it('restricts the Similar Cards UI strictly to deck creation and editing views only', () => {
    const root = process.cwd();
    const read = (rel: string) => fs.readFileSync(path.join(root, rel), 'utf8');

    // Allowed: DeckCardActionModal embeds SimilarCardsPanel, and is used only in DeckDetailPage & AiDeckBuilderPage
    assert.ok(read('src/components/DeckCardActionModal.tsx').includes('SimilarCardsPanel'));
    assert.ok(read('src/pages/DeckDetailPage.tsx').includes('DeckCardActionModal'));
    assert.ok(read('src/pages/AiDeckBuilderPage.tsx').includes('DeckCardActionModal'));

    // Forbidden: Non-deck-editor views MUST NOT render SimilarCardsPanel or DeckCardActionModal
    const nonDeckFiles = [
      'src/components/CardDetailModal.tsx',
      'src/pages/CollectionPage.tsx',
      'src/pages/HomePage.tsx',
      'src/pages/WishlistPage.tsx',
      'src/pages/StatsPage.tsx',
      'src/pages/SearchPage.tsx',
      'src/pages/PublicDeckSharePage.tsx',
      'src/pages/FriendsPage.tsx',
    ];
    for (const rel of nonDeckFiles) {
      const src = read(rel);
      assert.ok(!src.includes('SimilarCardsPanel'), `${rel} must not include SimilarCardsPanel`);
      assert.ok(!src.includes('DeckCardActionModal'), `${rel} must not include DeckCardActionModal`);
    }
  });
});

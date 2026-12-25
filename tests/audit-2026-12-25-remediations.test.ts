import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';

import {
  ARENA_TOKEN_PRESETS,
  applyArenaAction,
  computeCombatOutcome,
  createArenaRoomState,
  joinArenaRoom,
  projectArenaStateForViewer,
} from '../src/lib/arenaEngine';
import {
  DUEL_COMMANDER_BANNED_AS_COMMANDER,
  computeDeckPlayabilityReport,
  evaluateCommanderBracket,
  recommendedSourcesForPips,
  validateDeckRules,
  validatePartnerPairing,
} from '../src/lib/analytics';
import { isAlwaysTappedLand } from '../src/lib/deckBalance';
import { inferCardStrategicRoles } from '../src/lib/mtgUtils';
import { parseCsvImport, parseImportContentAuto, parseTxtDecklist } from '../src/lib/parsers';
import { computePriceFromSnapshot, sanitizePricesSnapshot } from '../src/lib/priceUtils';
import { buildSafeScryfallNameQuery, extractScryfallColors } from '../src/lib/scryfall';
import { ArenaRoom } from '../proxy/arenaRoomDo.js';
import worker, { AiQuotaLimiter } from '../proxy/spellbook-worker.js';
import type { DeckCard, DeckRecord } from '../src/types/mtg';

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

function makeArenaDeck(prefix: string, format: 'Commander' | 'Standard' = 'Commander') {
  const mainboard = [];
  for (let i = 1; i <= 24; i++) {
    mainboard.push({
      id: `${prefix}_land_${i}`,
      name: `Forest ${i}`,
      typeLine: 'Basic Land — Forest',
      cmc: 0,
      colors: [],
      colorIdentity: ['G'],
      image: `https://cards.scryfall.io/normal/front/0/0/${prefix}_land_${i}.jpg`,
      qty: 1,
    });
  }
  mainboard.push({
    id: `${prefix}_spell`,
    name: 'Secret Spell',
    typeLine: 'Instant',
    manaCost: '{G}',
    cmc: 1,
    colors: ['G'],
    colorIdentity: ['G'],
    oracleText: 'Draw a card.',
    qty: 4,
  });
  return {
    id: `deck_${prefix}`,
    name: `${prefix} Secret Deck Name`,
    format,
    commander:
      format === 'Commander'
        ? {
            id: `${prefix}_cmd`,
            name: `${prefix} Commander`,
            typeLine: 'Legendary Creature — Elf',
            manaCost: '{2}{G}',
            cmc: 3,
            colors: ['G'],
            colorIdentity: ['G'],
            oracleText: 'Vigilance',
            power: '3',
            toughness: '3',
            isCommander: true,
          }
        : null,
    partnerCommander: null,
    mainboard,
  };
}

describe('32. Full Audit 2026-12-25 Remediations (P0–P3)', () => {
  it('enforces Arena authorization, Fog-of-War privacy, and blocks Scry cloning (P0)', () => {
    const state = createArenaRoomState(
      {
        code: 'ABCD-1234',
        hostUid: 'u1',
        hostName: 'Alice',
        format: 'Standard',
        maxPlayers: 2,
      },
      1000
    );
    const j2 = joinArenaRoom(state, { uid: 'u2', name: 'Bob' }, 1010);
    assert.equal(j2.ok, true);

    // Select Standard decks (no commander) -> commanderImage must NEVER leak mainboard[0].image
    const d1 = makeArenaDeck('p1', 'Standard');
    const d2 = makeArenaDeck('p2', 'Standard');
    assert.equal(applyArenaAction(state, 'u1', { type: 'select_deck', deck: d1 }, 1020).ok, true);
    assert.equal(applyArenaAction(state, 'u2', { type: 'select_deck', deck: d2 }, 1030).ok, true);
    assert.equal(state.players[0].commanderImage, undefined);

    // Start game
    assert.equal(applyArenaAction(state, 'u1', { type: 'start_game' }, 1040).ok, true);

    // Fog-of-War projection hides opponent deckName/deckId
    const projectedForBob = projectArenaStateForViewer(state, 'u2', 1050);
    const aliceAsSeenByBob = projectedForBob.players.find((p: { uid: string }) => p.uid === 'u1');
    assert.equal(aliceAsSeenByBob?.deckName, 'Mazzo Segreto');
    assert.equal(aliceAsSeenByBob?.deckId, undefined);

    // Unauthorized mutations by non-active / non-owner player must be rejected
    const activeUid = state.players[state.activeSeatIndex].uid;
    const otherUid = activeUid === 'u1' ? 'u2' : 'u1';
    assert.equal(applyArenaAction(state, otherUid, { type: 'next_phase' }, 1060).ok, false);
    assert.equal(
      applyArenaAction(state, otherUid, { type: 'set_life', targetUid: activeUid, life: 0 }, 1070).ok,
      false
    );
    assert.equal(
      applyArenaAction(state, 'u2', { type: 'declare_winner', winnerUid: 'u2' }, 1080).ok,
      false
    );

    // Put a card face-down on battlefield owned by activeUid and verify opponent cannot steal/annotate and owner cannot flip while face-down
    const activePlayer = state.players.find((p: { uid: string }) => p.uid === activeUid)!;
    const handCard = activePlayer.hand[0];
    assert.equal(
      applyArenaAction(
        state,
        activeUid,
        { type: 'cast_spell', cardUid: handCard.uid, fromZone: 'hand', faceDown: true, bypassStack: true },
        1090
      ).ok,
      true
    );
    const placedPerm = activePlayer.battlefield[activePlayer.battlefield.length - 1];
    assert.ok(placedPerm && placedPerm.faceDown === true, 'Card must be placed face-down on battlefield');

    const stealRes = applyArenaAction(
      state,
      otherUid,
      { type: 'change_controller', permanentUid: placedPerm.uid, newControllerUid: otherUid },
      1100
    );
    assert.equal(stealRes.ok, false);
    assert.ok(stealRes.error && !stealRes.error.includes('non trovato'), 'Must fail authorization, not lookup');

    const noteRes = applyArenaAction(
      state,
      otherUid,
      { type: 'set_permanent_note', permanentUid: placedPerm.uid, note: 'flying' },
      1110
    );
    assert.equal(noteRes.ok, false);
    assert.ok(noteRes.error && !noteRes.error.includes('non trovato'));

    const flipOwnFaceDown = applyArenaAction(
      state,
      activeUid,
      { type: 'flip_permanent', permanentUid: placedPerm.uid },
      1120
    );
    assert.equal(flipOwnFaceDown.ok, false, 'Face-down permanents cannot be transformed without turning face up first');

    // Secret-zone move_card (hand -> library_top) must NOT leak card name in public log
    const secretCard = activePlayer.hand[0];
    assert.equal(
      applyArenaAction(
        state,
        activeUid,
        { type: 'move_card', cardUid: secretCard.uid, fromZone: 'hand', toZone: 'library_top' },
        1130
      ).ok,
      true
    );
    const lastLog = state.log[state.log.length - 1];
    assert.ok(!lastLog.text.includes(secretCard.name), `Public log leaked hidden card name: ${lastLog.text}`);

    // MDFC played as land (asLand: true) enters flipped to back face without throwing
    activePlayer.hand.push({
      uid: 'mdfc_test_1',
      ownerUid: activeUid,
      isCommander: false,
      revealed: false,
      faceDown: false,
      card: {
        uid: 'mdfc_test_1',
        name: 'Malakir Rebirth // Malakir Mire',
        typeLine: 'Instant // Land',
        manaCost: '{B}',
        cmc: 1,
        colors: ['B'],
        colorIdentity: ['B'],
      },
    });
    assert.equal(
      applyArenaAction(
        state,
        activeUid,
        { type: 'cast_spell', cardUid: 'mdfc_test_1', fromZone: 'hand', asLand: true },
        1135
      ).ok,
      true
    );
    const mdfcPerm = activePlayer.battlefield.find((p: { uid: string }) => p.uid === 'mdfc_test_1');
    assert.equal(mdfcPerm?.flipped, true, 'MDFC played asLand must enter flipped to back land face');

    // Scry cloning prevention: draw_cards invalidates pendingReveal, and resolve_scry cannot clone drawn card
    assert.equal(
      applyArenaAction(state, activeUid, { type: 'start_scry', count: 2, mode: 'scry' }, 1140).ok,
      true
    );
    const scryedUids = activePlayer.pendingReveal!.cards.map((c: { uid: string }) => c.uid);
    assert.equal(scryedUids.length, 2);

    assert.equal(applyArenaAction(state, activeUid, { type: 'draw_cards', count: 1 }, 1150).ok, true);
    assert.equal(activePlayer.pendingReveal, null);
    assert.equal(
      applyArenaAction(
        state,
        activeUid,
        { type: 'resolve_scry', topUids: scryedUids, bottomUids: [], graveyardUids: [] },
        1160
      ).ok,
      false
    );
  });

  it('fixes Arena combat Double Strike+Lifelink, keyword extraction, Turn-1 multiplayer draw, and Scryfall grid tokens (P0)', () => {
    const state = createArenaRoomState(
      { code: 'COMB-1234', hostUid: 'u1', hostName: 'Alice', format: 'Commander', maxPlayers: 3 },
      2000
    );
    assert.equal(joinArenaRoom(state, { uid: 'u2', name: 'Bob' }, 2010).ok, true);
    assert.equal(joinArenaRoom(state, { uid: 'u3', name: 'Cara' }, 2020).ok, true);
    assert.equal(applyArenaAction(state, 'u1', { type: 'select_deck', deck: makeArenaDeck('a', 'Commander') }, 2030).ok, true);
    assert.equal(applyArenaAction(state, 'u2', { type: 'select_deck', deck: makeArenaDeck('b', 'Commander') }, 2040).ok, true);
    assert.equal(applyArenaAction(state, 'u3', { type: 'select_deck', deck: makeArenaDeck('c', 'Commander') }, 2050).ok, true);
    assert.equal(applyArenaAction(state, 'u1', { type: 'start_game' }, 2060).ok, true);

    // Resolve opening hands for all 3 players -> active player gets Turn-1 draw in 3+ multiplayer exactly once
    const activeUid = state.players[state.activeSeatIndex].uid;
    for (const p of state.players) {
      assert.equal(applyArenaAction(state, p.uid, { type: 'keep_hand' }, 2070).ok, true);
    }
    const atkPlayer = state.players.find((p: { uid: string }) => p.uid === activeUid)!;
    assert.equal(atkPlayer.hand.length, 8, 'Active player in 3+ player match should draw 8th card on Turn 1');

    // Repeated set_phase('draw') must NOT re-draw
    assert.equal(applyArenaAction(state, activeUid, { type: 'set_phase', phase: 'draw' }, 2080).ok, true);
    assert.equal(atkPlayer.hand.length, 8);

    // Combat: Double Strike + Lifelink (4/4) blocked by 1/1 without Trample -> heals 4 (first strike), NOT 8!
    const defPlayer = state.players.find((p: { uid: string }) => p.uid !== activeUid)!;
    atkPlayer.battlefield.push({
      uid: 'atk_ds',
      card: {
        uid: 'atk_ds',
        name: 'Double Striker',
        typeLine: 'Creature — Knight',
        oracleText: 'Double strike, lifelink',
        power: '4',
        toughness: '4',
      },
      ownerUid: atkPlayer.uid,
      controllerUid: atkPlayer.uid,
      tapped: false,
      faceDown: false,
      flipped: false,
      summoningSick: false,
      counters: { plus1: 0, minus1: 0, loyalty: 0, charge: 0, shield: 0 },
      x: 50,
      y: 50,
      zIndex: 1,
      note: 'trample', // note MUST NOT grant trample!
    });
    defPlayer.battlefield.push({
      uid: 'blk_11',
      card: {
        uid: 'blk_11',
        name: 'Chump Blocker',
        typeLine: 'Creature — Goblin',
        oracleText: "Each creature you control with defender can attack as though it didn't have defender.",
        power: '1',
        toughness: '1',
      },
      ownerUid: defPlayer.uid,
      controllerUid: defPlayer.uid,
      tapped: false,
      faceDown: false,
      flipped: false,
      summoningSick: false,
      counters: { plus1: 0, minus1: 0, loyalty: 0, charge: 0, shield: 0 },
      x: 50,
      y: 50,
      zIndex: 2,
    });
    state.combat = {
      attackers: [{ attackerUid: 'atk_ds', defenderUid: defPlayer.uid }],
      blockers: [{ blockerUid: 'blk_11', attackerUid: 'atk_ds', order: 0 }],
      damageApplied: false,
    };

    const outcome = computeCombatOutcome(state);
    assert.equal(outcome.lifeDeltas[defPlayer.uid] || 0, 0, 'perm.note must not grant trample over chump blocker');
    assert.equal(outcome.lifeDeltas[atkPlayer.uid], 4, 'Double Strike + Lifelink must heal only 4 when blocker dies in First Strike');
    assert.ok(outcome.dyingPermanentUids.includes('blk_11'));

    // Arcades-style clause must NOT be treated as defender (can be declared attacker)
    state.activeSeatIndex = state.players.findIndex((p: { uid: string }) => p.uid === defPlayer.uid);
    state.phase = 'combat_attackers';
    state.combat = { attackers: [], blockers: [], damageApplied: false };
    const toggleArcades = applyArenaAction(
      state,
      defPlayer.uid,
      { type: 'toggle_attacker', permanentUid: 'blk_11', defenderUid: atkPlayer.uid },
      2090
    );
    assert.equal(toggleArcades.ok, true, 'Creature with "as though it didn\'t have defender" must be able to attack');

    // All ARENA_TOKEN_PRESETS use version=grid (no deprecated /normal/)
    assert.ok(ARENA_TOKEN_PRESETS.length >= 16);
    for (const preset of ARENA_TOKEN_PRESETS) {
      assert.ok(preset.image.includes('version=grid'), `Token preset ${preset.name} must use version=grid`);
      assert.ok(!preset.image.includes('/normal/'), `Token preset ${preset.name} still references deprecated /normal/`);
    }
  });

  it('prevents ArenaRoom SQLite write-on-probe, reschedules AiQuotaLimiter alarm, and validates Worker WS tickets (P0)', async () => {
    // 1. ArenaRoom DO lazy SQLite probe: zero CREATE TABLE / INSERT calls on non-existent room RPC & WS probe
    let writeQueries = 0;
    const probeCtx = {
      blockConcurrencyWhile: async (fn: () => Promise<void>) => await fn(),
      waitUntil: () => {},
      acceptWebSocket: () => {},
      getWebSockets: () => [],
      storage: {
        sql: {
          exec(q: string) {
            const up = q.trim().toUpperCase();
            if (up.startsWith('CREATE') || up.startsWith('INSERT') || up.startsWith('UPDATE') || up.startsWith('DELETE')) {
              writeQueries++;
            }
            if (up.includes('SQLITE_MASTER')) return { toArray: () => [] };
            return { toArray: () => [] };
          },
        },
        setAlarm: async () => {},
        deleteAll: async () => {},
      },
    };
    const room = new ArenaRoom(probeCtx as never, {} as never);
    const summaryRes = await room.getRoomSummary('viewer_uid');
    assert.equal(summaryRes.ok, false);
    assert.equal(summaryRes.code, 'ROOM_NOT_FOUND');
    const wsProbeRes = await room.fetch(
      new Request(`https://do.internal/ws?ticket=${'a'.repeat(48)}`, {
        headers: { Upgrade: 'websocket' },
      })
    );
    assert.equal(wsProbeRes.status, 401);
    assert.equal(writeQueries, 0, 'Probing a non-existent ArenaRoom must not execute SQLite writes');

    // 2. AiQuotaLimiter.alarm() reschedules next UTC day when activeCount > 0 instead of deleteAll()
    let deletedAll = false;
    let scheduledAlarm: number | null = null;
    const quotaCtx = {
      blockConcurrencyWhile: async (fn: () => Promise<void>) => await fn(),
      waitUntil: () => {},
      storage: {
        sql: {
          exec(q: string) {
            const up = q.trim().toUpperCase();
            if (up.startsWith('SELECT COUNT(*)')) return { toArray: () => [{ cnt: 1 }] };
            return { toArray: () => [] };
          },
        },
        deleteAll: async () => { deletedAll = true; },
        setAlarm: async (ts: number) => { scheduledAlarm = ts; },
      },
    };
    const limiter = new AiQuotaLimiter(quotaCtx as never, {} as never);
    await limiter.alarm();
    assert.equal(deletedAll, false, 'Alarm must not delete storage while activeCount > 0');
    assert.ok(typeof scheduledAlarm === 'number' && scheduledAlarm > Date.now(), 'Alarm must reschedule for next UTC day');

    // 3. Worker pre-validates 48-hex ?ticket= before DO stub lookup
    let doLookupCalled = false;
    const fakeEnv = {
      ALLOWED_ORIGINS: 'https://arcanevault2.arcanevault-app.workers.dev',
      FIREBASE_PROJECT_ID: 'demo-proj',
      ARENA_ROOM: {
        idFromName: () => {
          doLookupCalled = true;
          return 'id';
        },
        get: () => ({ fetch: async () => new Response('ok') }),
      },
    };
    const badTicketRes = await worker.fetch(
      new Request('https://arcanevault2.arcanevault-app.workers.dev/api/arena/rooms/ABCD-1234/ws?ticket=not-hex', {
        headers: {
          Upgrade: 'websocket',
          Origin: 'https://arcanevault2.arcanevault-app.workers.dev',
        },
      }),
      fakeEnv as never,
      { waitUntil: () => {} } as never
    );
    assert.equal(badTicketRes.status, 400);
    assert.equal(doLookupCalled, false, 'Malformed WS ticket must fail before DO stub creation');
  });

  it('fixes Commander Bracket legality/Lutri/Sol Ring, Duel Commander, Zirda, Brawl Partner, and Prismatic Piper (P0/P1B)', () => {
    // 1. Banned deck sets isIllegal=true, legalBracketEstimate, and Non Legale title
    const bannedDeck = makeDeck({
      format: 'Commander',
      commander: makeDeckCard({ name: 'Talrand, Sky Summoner', typeLine: 'Legendary Creature — Merfolk Wizard', colorIdentity: ['U'] }),
      mainboard: [
        makeDeckCard({
          name: 'Mana Crypt',
          typeLine: 'Artifact',
          manaCost: '{0}',
          cmc: 0,
          colors: [],
          colorIdentity: [],
          legalities: { commander: 'banned' },
        }),
        makeDeckCard({
          name: 'Sol Ring',
          typeLine: 'Artifact',
          manaCost: '{1}',
          cmc: 1,
          colors: [],
          colorIdentity: [],
          legalities: { commander: 'legal' },
        }),
      ],
    });
    const brBanned = evaluateCommanderBracket(bannedDeck);
    assert.equal(brBanned.isIllegal, true);
    assert.ok(brBanned.title.includes('Non Legale'));
    assert.ok(typeof brBanned.legalBracketEstimate === 'number');

    // Sol Ring alone must NOT trigger Fast Mana Bracket 3 escalation
    const solRingOnlyDeck = makeDeck({
      format: 'Commander',
      commander: makeDeckCard({ name: 'Talrand, Sky Summoner', typeLine: 'Legendary Creature — Merfolk Wizard', colorIdentity: ['U'] }),
      mainboard: [
        makeDeckCard({ name: 'Sol Ring', typeLine: 'Artifact', manaCost: '{1}', cmc: 1, colors: [], colorIdentity: [], legalities: { commander: 'legal' } }),
      ],
    });
    const brSol = evaluateCommanderBracket(solRingOnlyDeck);
    assert.equal(brSol.isIllegal, false);
    assert.equal(brSol.permanentFastManaGc.length, 0);
    assert.ok(brSol.bracket <= 2);

    // Lutri as Companion in Commander is flagged illegal
    const lutriDeck = makeDeck({
      format: 'Commander',
      commander: makeDeckCard({ name: 'Niv-Mizzet, Parun', typeLine: 'Legendary Creature — Dragon Wizard', colorIdentity: ['U', 'R'] }),
      sideboard: [
        makeDeckCard({
          name: 'Lutri, the Spellchaser',
          typeLine: 'Legendary Creature — Elemental Otter',
          oracleText: 'Companion — Each nonland card in your starting deck has a different name.',
          colorIdentity: ['U', 'R'],
        }),
      ],
    });
    const brLutri = evaluateCommanderBracket(lutriDeck);
    assert.equal(brLutri.isIllegal, true);

    // 2. Duel Commander banned-as-commander updates
    assert.ok(DUEL_COMMANDER_BANNED_AS_COMMANDER.has('hogaak, arisen necropolis'));
    assert.ok(DUEL_COMMANDER_BANNED_AS_COMMANDER.has('prime speaker vannifar'));
    assert.ok(!DUEL_COMMANDER_BANNED_AS_COMMANDER.has('kinnan, bonder prodigy'));

    // 3. Zirda Companion: rejects quoted ':' (Cryptolith Rite) and Morph-only; accepts Craft
    const makeZirdaDeck = (card: DeckCard) =>
      makeDeck({
        format: 'Commander',
        commander: makeDeckCard({
          name: 'Kenrith, the Returned King',
          typeLine: 'Legendary Creature — Human Noble',
          oracleText: '{R}: All creatures gain trample and haste until end of turn.',
          colorIdentity: ['W', 'U', 'B', 'R', 'G'],
        }),
        sideboard: [
          makeDeckCard({
            name: 'Zirda, the Dawnwaker',
            typeLine: 'Legendary Creature — Elemental Fox',
            oracleText: 'Companion — Each permanent card in your starting deck has an activated ability.',
            colorIdentity: ['W', 'R'],
          }),
        ],
        mainboard: [
          card,
          makeDeckCard({ name: 'Plains', typeLine: 'Basic Land — Plains', manaCost: '', cmc: 0, colors: [], colorIdentity: ['W'], qty: 98 }),
        ],
      });

    const zirdaRite = validateDeckRules(
      makeZirdaDeck(
        makeDeckCard({
          name: 'Cryptolith Rite',
          typeLine: 'Enchantment',
          oracleText: 'Creatures you control have "{T}: Add one mana of any color."',
          colorIdentity: ['G'],
        })
      )
    );
    assert.ok(zirdaRite.errors.some((e) => e.includes('Zirda') && e.includes('Cryptolith Rite')));

    const zirdaMorph = validateDeckRules(
      makeZirdaDeck(
        makeDeckCard({
          name: 'Willbender',
          typeLine: 'Creature — Human Wizard',
          oracleText: 'Morph {1}{U} (You may cast this card face down as a 2/2 creature for {3}. Turn it face up any time for its morph cost.)',
          colorIdentity: ['U'],
        })
      )
    );
    assert.ok(zirdaMorph.errors.some((e) => e.includes('Zirda') && e.includes('Willbender')));

    const zirdaCraft = validateDeckRules(
      makeZirdaDeck(
        makeDeckCard({
          name: 'Spring-Loaded Sawblades',
          typeLine: 'Artifact',
          oracleText: 'Flash\nCraft with artifact {3}{W}',
          colorIdentity: ['W'],
        })
      )
    );
    assert.ok(!zirdaCraft.errors.some((e) => e.includes('Zirda') && e.includes('Spring-Loaded Sawblades')));

    // 4. Brawl & Historic Brawl reject Partner pairings
    const pA = makeDeckCard({ name: 'Tymna the Weaver', typeLine: 'Legendary Creature — Human Cleric', oracleText: 'Partner', colorIdentity: ['W', 'B'] });
    const pB = makeDeckCard({ name: 'Thrasios, Triton Hero', typeLine: 'Legendary Creature — Merfolk Wizard', oracleText: 'Partner', colorIdentity: ['G', 'U'] });
    assert.ok(validatePartnerPairing(pA, pB, 'Brawl') !== null);
    assert.ok(validatePartnerPairing(pA, pB, 'Historic Brawl') !== null);
    assert.equal(validatePartnerPairing(pA, pB, 'Commander'), null);

    // 5. The Prismatic Piper infers 1 chosen color without false colorViolation
    const piperDeck = makeDeck({
      format: 'Commander',
      commander: makeDeckCard({
        name: 'The Prismatic Piper',
        typeLine: 'Legendary Creature — Shapeshifter',
        oracleText: 'If The Prismatic Piper is your commander, choose a color before the game begins. The Prismatic Piper is the chosen color.\nPartner',
        colorIdentity: [],
      }),
      mainboard: [
        makeDeckCard({ name: 'Counterspell', typeLine: 'Instant', manaCost: '{U}{U}', cmc: 2, colors: ['U'], colorIdentity: ['U'], qty: 1 }),
        makeDeckCard({ name: 'Island', typeLine: 'Basic Land — Island', manaCost: '', cmc: 0, colors: [], colorIdentity: ['U'], qty: 98 }),
      ],
    });
    const piperValidation = validateDeckRules(piperDeck);
    assert.ok(!piperValidation.errors.some((e) => e.toLowerCase().includes('identità di colore')));
  });

  it('computes exact bivariate hypergeometric splash odds, Karsten 2022 targets, free mulligan, and hybrid sources (P1B)', () => {
    // 1. Karsten 2022 exact 99-card table targets
    assert.equal(recommendedSourcesForPips(1, 1, 99), 19);
    assert.equal(recommendedSourcesForPips(2, 2, 99), 29);
    assert.equal(recommendedSourcesForPips(3, 3, 99), 34);

    // 2. Bivariate hypergeometric joint probability for {2}{U} in 99-card deck with 36 lands (12 Blue, 24 Forests)
    // Exact probability of drawing >=3 lands AND >=1 Island in 10 cards (Turn 3 on play) is ~57.3%, NOT Fréchet 70%
    const splashDeck = makeDeck({
      format: 'Commander',
      commander: makeDeckCard({ name: 'Kinnan', typeLine: 'Legendary Creature', colorIdentity: ['G', 'U'], manaCost: '{G}{U}', cmc: 2 }),
      mainboard: [
        makeDeckCard({ name: 'Island', typeLine: 'Basic Land — Island', manaCost: '', cmc: 0, colors: [], colorIdentity: ['U'], oracleText: '({T}: Add {U}.)', qty: 12 }),
        makeDeckCard({ name: 'Forest', typeLine: 'Basic Land — Forest', manaCost: '', cmc: 0, colors: [], colorIdentity: ['G'], oracleText: '({T}: Add {G}.)', qty: 24 }),
        makeDeckCard({ name: 'Divination', typeLine: 'Sorcery', manaCost: '{2}{U}', cmc: 3, colors: ['U'], colorIdentity: ['U'], qty: 1 }),
        makeDeckCard({ name: 'Boros Reckoner', typeLine: 'Creature — Minotaur Wizard', manaCost: '{R/W}{R/W}{R/W}', cmc: 3, colors: ['R', 'W'], colorIdentity: ['R', 'W'], qty: 1 }),
        makeDeckCard({ name: 'Llanowar Elves', typeLine: 'Creature — Elf Druid', manaCost: '{G}', cmc: 1, colors: ['G'], colorIdentity: ['G'], oracleText: '{T}: Add {G}.', qty: 1 }),
        makeDeckCard({ name: 'Grizzly Bears', typeLine: 'Creature — Bear', manaCost: '{1}{G}', cmc: 2, colors: ['G'], colorIdentity: ['G'], qty: 60 }),
      ],
    });
    const report = computeDeckPlayabilityReport(splashDeck);
    const divination = report.cardRows.find((c) => c.name === 'Divination');
    assert.ok(divination, 'Divination must be analyzed');
    assert.ok(
      divination.probOnCurve >= 54 && divination.probOnCurve <= 62,
      `Expected exact bivariate ~57.3% for {2}{U} splash, got ${divination.probOnCurve}%`
    );

    // Free mulligan keepability must strictly exceed opening keepability in Commander
    assert.ok(report.probKeepableWithFreeMulligan > report.probKeepableOpening);

    // Hybrid Boros Reckoner must produce non-zero recommended targets (never real/0)
    const borosRow = report.cardRows.find((c) => c.name === 'Boros Reckoner');
    assert.ok(borosRow, 'Boros Reckoner must be analyzed');
    assert.ok(borosRow.colorSourcesRec.R > 0, 'Hybrid R/W must produce non-zero R target');
    assert.ok(borosRow.colorSourcesRec.W > 0, 'Hybrid R/W must produce non-zero W target');
  });

  it('hardens parsers, usdEtched pricing, Scryfall name quoting, DFC front colors, tapped lands, and roles (P1B/P1C)', () => {
    // 1. Pasted JSON object rejected cleanly
    const jsonRes = parseImportContentAuto('{"name":"Sol Ring","qty":1}');
    assert.equal(jsonRes.entries.length, 0);
    assert.ok(jsonRes.rejectedReason && jsonRes.rejectedReason.toLowerCase().includes('json'));

    // 2. CSV: "Eccellente" -> EX, quoted comma doesn't break delimiter, ManaBox Purchase price preserved without poisoning EUR
    const csv = [
      'Name;Set code;Condition;Purchase price;Price EUR;Quantity',
      '"Kroxa, Titan of Death\'s Hunger";THB;Eccellente;12.50;18.40;2',
    ].join('\n');
    const parsedCsv = parseCsvImport(csv);
    assert.equal(parsedCsv.entries.length, 1);
    assert.equal(parsedCsv.entries[0].condition, 'EX');
    assert.equal(parsedCsv.entries[0].priceEur, 18.4);
    assert.equal(parsedCsv.entries[0].purchasePriceEur, 12.5);

    // 3. TXT: SET_CODE_ALIASES (DAR -> DOM) and (Promo)/(IT) tag exclusion
    const parsedTxt = parseTxtDecklist('1 Teferi, Hero of Dominaria (DAR) 207\n1 Sol Ring (Promo)\n1 Brainstorm (IT)');
    assert.equal(parsedTxt.find((e) => e.name.includes('Teferi'))?.setCode, 'DOM');
    assert.equal(parsedTxt.find((e) => e.name === 'Sol Ring')?.setCode, undefined);
    assert.equal(parsedTxt.find((e) => e.name === 'Brainstorm')?.setCode, undefined);

    // 4. usdEtched preserved in sanitizePricesSnapshot & computePriceFromSnapshot
    const snap = sanitizePricesSnapshot({ usdEtched: '15.00' });
    assert.equal(snap?.usdEtched, 15);
    const etchedPrice = computePriceFromSnapshot(snap, true, {
      priceSource: 'cardmarket_live',
      usdToEurRate: 0.9,
      autoSyncEnabled: false,
      currency: 'EUR',
    });
    assert.equal(etchedPrice, 13.5);

    // 5. buildSafeScryfallNameQuery unwraps outer quotes
    assert.equal(buildSafeScryfallNameQuery('"Sol Ring"'), '"Sol Ring"');

    // 6. extractScryfallColors uses front face only for transform DFC (CR 712.8a)
    const avacynColors = extractScryfallColors({
      id: 'avacyn',
      name: 'Archangel Avacyn // Avacyn, the Purifier',
      layout: 'transform',
      card_faces: [
        { name: 'Archangel Avacyn', colors: ['W'] },
        { name: 'Avacyn, the Purifier', colors: ['R'] },
      ],
    } as never);
    assert.deepEqual(avacynColors, ['W']);

    // 7. Crumbling Vestige is NOT always tapped; strategic roles tag key Commander staples
    assert.equal(
      isAlwaysTappedLand({
        name: 'Crumbling Vestige',
        typeLine: 'Land',
        oracleText: 'Crumbling Vestige enters tapped.\nWhen Crumbling Vestige enters, add one mana of any color.\n{T}: Add {C}.',
      }),
      false
    );
    assert.ok(inferCardStrategicRoles({ name: "Chandra's Ignition", typeLine: 'Sorcery', oracleText: 'Target creature you control deals damage equal to its power to each other creature and each opponent.' }).includes('wipe'));
    assert.ok(inferCardStrategicRoles({ name: 'Ad Nauseam', typeLine: 'Instant', oracleText: 'Reveal the top card of your library and put that card into your hand. You lose life equal to its mana value.' }).includes('draw'));
    assert.ok(inferCardStrategicRoles({ name: "Mirari's Wake", typeLine: 'Enchantment', oracleText: 'Whenever you tap a land for mana, add one mana of any type that land produced.' }).includes('ramp'));
  });

  it('verifies Firestore rules, SW precache, bfcache headers, CSP-safe fonts, and A11y invariants (P1A/P2/P3)', () => {
    const root = process.cwd();
    const rules = fs.readFileSync(path.join(root, 'firestore.rules'), 'utf8');
    assert.ok(rules.includes("'usdEtched'"), 'firestore.rules must allow usdEtched in pricesSnapshot');
    assert.ok(rules.includes('isValidOptionalCardmarketUrl'), 'firestore.rules must enforce Cardmarket URL pinning');
    assert.ok(rules.includes('isValidOptionalEdhrecUrl'), 'firestore.rules must enforce EDHREC URL pinning');
    assert.ok(rules.includes('resource.data.expireAt > request.time'), 'firestore.rules must block expired arena_invites updates');

    const sw = fs.readFileSync(path.join(root, 'public/sw.js'), 'utf8');
    assert.ok(sw.includes("url.startsWith('/assets/') ? 'default'"), 'sw.js should use HTTP cache for hashed /assets/ precache');

    const headers = fs.readFileSync(path.join(root, 'public/_headers'), 'utf8');
    assert.ok(headers.includes('Cache-Control: no-cache, must-revalidate'), 'HTML should allow bfcache via no-cache, must-revalidate');
    assert.ok(headers.includes('Cache-Control: no-cache, no-store, must-revalidate'), '/sw.js must retain no-store');

    const indexHtml = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
    const htmlWithoutNoscript = indexHtml.replace(/<noscript>[\s\S]*?<\/noscript>/gi, '');
    assert.ok(!htmlWithoutNoscript.includes('fonts.googleapis.com/css2'), 'index.html must not render-block on Google Fonts stylesheet');
    assert.ok(!/\sonload\s*=/i.test(indexHtml), 'index.html must not contain inline onload handlers violating strict CSP');

    const arenaModals = fs.readFileSync(path.join(root, 'src/components/arena/ArenaModals.tsx'), 'utf8');
    assert.ok(!/<h1[\s>]/i.test(arenaModals), 'ArenaModals.tsx must use <h2> instead of duplicate <h1>');

    const adminPage = fs.readFileSync(path.join(root, 'src/pages/AdminMonitorPage.tsx'), 'utf8');
    assert.ok(!adminPage.includes('aria-live="polite"'), 'AdminMonitorPage live feed must not flood screen readers with aria-live="polite"');
  });
});

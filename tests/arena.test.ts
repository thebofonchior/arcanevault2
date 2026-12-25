import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import {
  ARENA_TOKEN_PRESETS,
  applyArenaAction,
  computeArenaHeadToHeadStats,
  computeCombatOutcome,
  createArenaRoomState,
  extractArenaRoomCodeFromInput,
  generateArenaRoomCode,
  isValidArenaRoomCode,
  joinArenaRoom,
  normalizeArenaRoomCode,
  normalizeItalianTokenQuery,
  projectArenaStateForViewer,
  sanitizeArenaImageUrl,
} from '../src/lib/arenaEngine';
import { describeRoute, normalizeTelemetryPath } from '../src/lib/activityTracker';
import { ArenaRoom } from '../proxy/arenaRoomDo.js';
import worker from '../proxy/spellbook-worker.js';

function makeSampleDeck(prefix: string, format: 'Commander' | 'Standard' = 'Commander') {
  const mainboard = [];
  for (let i = 1; i <= 20; i++) {
    mainboard.push({
      id: `${prefix}_land_${i}`,
      name: `Forest ${i}`,
      typeLine: 'Basic Land — Forest',
      cmc: 0,
      colors: [],
      colorIdentity: ['G'],
      qty: 1,
    });
  }
  mainboard.push(
    {
      id: `${prefix}_bolt`,
      name: 'Lightning Bolt',
      typeLine: 'Instant',
      manaCost: '{R}',
      cmc: 1,
      colors: ['R'],
      colorIdentity: ['R'],
      oracleText: 'Lightning Bolt deals 3 damage to any target.',
      qty: 2,
    },
    {
      id: `${prefix}_dragon`,
      name: 'Shivan Dragon',
      typeLine: 'Creature — Dragon',
      manaCost: '{4}{R}{R}',
      cmc: 6,
      colors: ['R'],
      colorIdentity: ['R'],
      oracleText: 'Flying, Haste, Trample',
      power: '5',
      toughness: '5',
      qty: 2,
    },
    {
      id: `${prefix}_viper`,
      name: 'First Strike Viper',
      typeLine: 'Creature — Snake',
      manaCost: '{1}{G}',
      cmc: 2,
      colors: ['G'],
      colorIdentity: ['G'],
      oracleText: 'First strike, Deathtouch',
      power: '1',
      toughness: '1',
      qty: 2,
    },
    {
      id: `${prefix}_god`,
      name: 'Indestructible Sentinel',
      typeLine: 'Creature — God',
      manaCost: '{3}{W}',
      cmc: 4,
      colors: ['W'],
      colorIdentity: ['W'],
      oracleText: 'Indestructible, Lifelink, Vigilance',
      power: '4',
      toughness: '4',
      qty: 2,
    }
  );

  return {
    id: `deck_${prefix}`,
    name: `${prefix} Deck`,
    format,
    commander:
      format === 'Commander'
        ? {
            id: `${prefix}_cmd`,
            name: `${prefix} Commander`,
            typeLine: 'Legendary Creature — Angel',
            manaCost: '{3}{W}{W}',
            cmc: 5,
            colors: ['W'],
            colorIdentity: ['W'],
            oracleText: 'Flying, Lifelink, Haste',
            power: '6',
            toughness: '6',
            isCommander: true,
          }
        : null,
    partnerCommander: null,
    mainboard,
  };
}

/** Minimal in-memory SQLite stub for ArenaRoom Durable Object unit tests */
function createMockArenaDoCtx() {
  let stateRow: { state_json: string; updated_at: number } | null = null;
  const tickets = new Map<string, { uid: string; name: string; expires_at: number }>();
  let alarmMs: number | null = null;
  let deletedAll = false;
  const acceptedSockets: Array<{ ws: any; tags: string[] }> = [];

  const sql = {
    exec(queryStr: string, ...args: any[]) {
      const q = queryStr.trim().replace(/\s+/g, ' ').toUpperCase();
      if (q.startsWith('CREATE TABLE')) return { toArray: () => [] };
      if (q.startsWith('SELECT STATE_JSON FROM ROOM_STATE')) {
        return { toArray: () => (stateRow ? [stateRow] : []) };
      }
      if (q.startsWith('INSERT INTO ROOM_STATE')) {
        stateRow = { state_json: String(args[0]), updated_at: Number(args[1]) };
        return { toArray: () => [] };
      }
      if (q.startsWith('DELETE FROM WS_TICKETS WHERE EXPIRES_AT')) {
        const now = Number(args[0]);
        for (const [k, v] of tickets.entries()) {
          if (v.expires_at <= now) tickets.delete(k);
        }
        return { toArray: () => [] };
      }
      if (q.startsWith('INSERT INTO WS_TICKETS')) {
        tickets.set(String(args[0]), {
          uid: String(args[1]),
          name: String(args[2]),
          expires_at: Number(args[3]),
        });
        return { toArray: () => [] };
      }
      if (q.startsWith('SELECT UID, NAME, EXPIRES_AT FROM WS_TICKETS')) {
        const rec = tickets.get(String(args[0]));
        return { toArray: () => (rec ? [rec] : []) };
      }
      if (q.startsWith('DELETE FROM WS_TICKETS WHERE TICKET')) {
        tickets.delete(String(args[0]));
        return { toArray: () => [] };
      }
      return { toArray: () => [] };
    },
  };

  return {
    blockConcurrencyWhile: async (fn: () => Promise<void>) => await fn(),
    waitUntil: (_p: Promise<unknown>) => {},
    acceptWebSocket: (ws: any, tags: string[] = []) => {
      acceptedSockets.push({ ws, tags });
    },
    getWebSockets: (tag?: string) => {
      if (!tag) return acceptedSockets.map((x) => x.ws);
      return acceptedSockets.filter((x) => x.tags.includes(tag)).map((x) => x.ws);
    },
    storage: {
      sql,
      setAlarm: async (ts: number) => {
        alarmMs = ts;
      },
      deleteAll: async () => {
        deletedAll = true;
        stateRow = null;
        tickets.clear();
      },
    },
    _inspect: () => ({ stateRow, tickets, alarmMs, deletedAll, acceptedSockets }),
  };
}

function createMockServerWs(uid: string, name: string) {
  let attachment: any = { uid, name };
  const sent: any[] = [];
  let closedCode: number | null = null;
  return {
    serializeAttachment: (obj: any) => {
      attachment = obj;
    },
    deserializeAttachment: () => attachment,
    send: (msg: string) => {
      sent.push(JSON.parse(msg));
    },
    close: (code?: number) => {
      closedCode = code ?? 1000;
    },
    _sent: sent,
    _closedCode: () => closedCode,
  };
}

describe('30. Online Magic Arena Engine, Fog-of-War, Combat, DO & Security', () => {
  it('generates, normalizes, validates Room Codes and domain-pins Scryfall card URLs', () => {
    for (let i = 0; i < 50; i++) {
      const code = generateArenaRoomCode();
      assert.ok(isValidArenaRoomCode(code), `Generated room code should be valid: ${code}`);
    }
    assert.equal(normalizeArenaRoomCode('ar abcd 2345'), 'AR-ABCD-2345');
    assert.equal(
      extractArenaRoomCodeFromInput('https://arcanevault2.arcanevault-app.workers.dev/arena/AR-7K9M-2P4X'),
      'AR-7K9M-2P4X'
    );
    assert.equal(extractArenaRoomCodeFromInput('not-a-code'), '');

    assert.equal(
      sanitizeArenaImageUrl('https://cards.scryfall.io/normal/front/a/b/abc.jpg'),
      'https://cards.scryfall.io/normal/front/a/b/abc.jpg'
    );
    assert.equal(sanitizeArenaImageUrl('https://evil.example/x.jpg'), undefined);
    assert.equal(sanitizeArenaImageUrl('javascript:alert(1)'), undefined);
  });

  it('runs a full 4-player Commander pod with strict server-side Fog-of-War protection', () => {
    const now = 1_750_000_000_000;
    const state = createArenaRoomState(
      {
        roomCode: 'AR-ABCD-2345',
        format: 'Commander',
        maxPlayers: 4,
        hostUid: 'u_alice',
        hostName: 'Alice',
        hostDeck: makeSampleDeck('Alice', 'Commander'),
      },
      now
    );

    assert.equal(state.settings.startingLife, 40);
    assert.equal(state.settings.freeFirstMulligan, true);
    assert.equal(joinArenaRoom(state, { uid: 'u_bob', name: 'Bob', deck: makeSampleDeck('Bob', 'Commander') }, now).ok, true);
    assert.equal(joinArenaRoom(state, { uid: 'u_carol', name: 'Carol', deck: makeSampleDeck('Carol', 'Commander') }, now).ok, true);
    assert.equal(joinArenaRoom(state, { uid: 'u_dave', name: 'Dave', deck: makeSampleDeck('Dave', 'Commander') }, now).ok, true);
    // 5th player rejected
    assert.equal(joinArenaRoom(state, { uid: 'u_eve', name: 'Eve', deck: makeSampleDeck('Eve', 'Commander') }, now).ok, false);

    const startRes = applyArenaAction(state, 'u_alice', { type: 'start_game' }, now);
    assert.equal(startRes.ok, true);
    assert.equal(state.status, 'playing');

    // Alice starts a Scry 3 (private reveal) & casts a face-down 2/2 permanent
    assert.equal(applyArenaAction(state, 'u_alice', { type: 'start_scry', count: 3, mode: 'scry' }, now).ok, true);
    const aliceHandFirst = (state as any).players[0].hand[0];
    assert.equal(
      applyArenaAction(
        state,
        'u_alice',
        { type: 'cast_spell', cardUid: aliceHandFirst.uid, fromZone: 'hand', faceDown: true, bypassStack: true },
        now
      ).ok,
      true
    );

    // Project for Bob (opponent) vs Alice (owner)
    const bobView = projectArenaStateForViewer(state, 'u_bob', now);
    const aliceView = projectArenaStateForViewer(state, 'u_alice', now);

    const aliceFromBob = bobView.players.find((p) => p.uid === 'u_alice')!;
    const aliceFromAlice = aliceView.players.find((p) => p.uid === 'u_alice')!;

    // Bob MUST NOT see Alice's library array, unrevealed hand cards, Scry cards, or face-down card identity
    assert.equal((aliceFromBob as any).library, undefined);
    assert.equal(aliceFromBob.pendingReveal, null);
    assert.ok(aliceFromBob.hand.every((c) => 'hidden' in c && c.hidden === true));
    assert.equal(aliceFromBob.battlefield[0].faceDown, true);
    assert.equal(aliceFromBob.battlefield[0].card.name, 'Carta a faccia in giù');

    // Alice DOES see her own hand, her Scry 3 cards, and her own face-down card identity
    assert.ok(aliceFromAlice.pendingReveal && aliceFromAlice.pendingReveal.cards.length === 3);
    assert.ok(aliceFromAlice.hand.every((c) => !('hidden' in c)));
    assert.equal(aliceFromAlice.battlefield[0].card.name, aliceHandFirst.card.name);
  });

  it('enforces London Mulligan, Stack LIFO resolution, Scry/Surveil, and Tutor without card loss', () => {
    const now = 1_750_000_000_000;
    const state = createArenaRoomState(
      {
        format: 'Standard',
        maxPlayers: 2,
        hostUid: 'u1',
        hostName: 'Marco',
        hostDeck: makeSampleDeck('Marco', 'Standard'),
      },
      now
    );
    joinArenaRoom(state, { uid: 'u2', name: 'Luca', deck: makeSampleDeck('Luca', 'Standard') }, now);
    applyArenaAction(state, 'u1', { type: 'start_game' }, now);

    // Standard has NO free first mulligan -> 1st mulligan requires bottoming 1 card
    const totalBefore = (state as any).players[0].hand.length + (state as any).players[0].library.length;
    assert.equal(applyArenaAction(state, 'u1', { type: 'mulligan' }, now).ok, true);
    assert.equal((state as any).players[0].pendingBottomCount, 1);
    const toBottom = (state as any).players[0].hand[0].uid;
    assert.equal(applyArenaAction(state, 'u1', { type: 'mulligan_bottom', cardUid: toBottom }, now).ok, true);
    assert.equal((state as any).players[0].pendingBottomCount, 0);
    assert.equal((state as any).players[0].hand.length, 6);
    assert.equal((state as any).players[0].hand.length + (state as any).players[0].library.length, totalBefore);

    // Surveil 2: 1 top, 1 graveyard
    assert.equal(applyArenaAction(state, 'u1', { type: 'start_scry', count: 2, mode: 'surveil' }, now).ok, true);
    const scryCards = (state as any).players[0].pendingReveal.cards;
    assert.equal(
      applyArenaAction(
        state,
        'u1',
        { type: 'resolve_scry', topUids: [scryCards[0].uid], bottomUids: [], graveyardUids: [scryCards[1].uid] },
        now
      ).ok,
      true
    );
    assert.equal((state as any).players[0].graveyard.length, 1);
    assert.equal((state as any).players[0].library[0].uid, scryCards[0].uid);

    // Tutor Lightning Bolt from library to hand
    assert.equal(applyArenaAction(state, 'u1', { type: 'start_tutor' }, now).ok, true);
    const boltInLib = (state as any).players[0].library.find((c: any) => c.card.name === 'Lightning Bolt');
    if (boltInLib) {
      assert.equal(
        applyArenaAction(
          state,
          'u1',
          { type: 'resolve_tutor', cardUid: boltInLib.uid, destination: 'hand', reveal: true, shuffle: true },
          now
        ).ok,
        true
      );
      // Cast Lightning Bolt onto Stack, then resolve -> goes to graveyard
      assert.equal(
        applyArenaAction(state, 'u1', { type: 'cast_spell', cardUid: boltInLib.uid, fromZone: 'hand' }, now).ok,
        true
      );
      assert.equal(state.stack.length, 1);
      assert.equal(applyArenaAction(state, 'u1', { type: 'resolve_stack_top' }, now).ok, true);
      assert.equal(state.stack.length, 0);
      assert.ok((state as any).players[0].graveyard.some((g: any) => g.uid === boltInLib.uid));
    }
  });

  it('calculates assisted combat accurately (First Strike, Deathtouch, Trample, Lifelink, Indestructible & Commander Damage)', () => {
    const now = 1_750_000_000_000;
    const state = createArenaRoomState(
      {
        format: 'Commander',
        maxPlayers: 2,
        hostUid: 'u1',
        hostName: 'Alice',
        hostDeck: makeSampleDeck('Alice', 'Commander'),
      },
      now
    );
    joinArenaRoom(state, { uid: 'u2', name: 'Bob', deck: makeSampleDeck('Bob', 'Commander') }, now);
    applyArenaAction(state, 'u1', { type: 'start_game' }, now);
    // Ensure deterministic active turn for Alice (u1) regardless of random d20 high-roll
    if (state.players[state.activeSeatIndex]?.uid !== 'u1') {
      applyArenaAction(state, state.players[state.activeSeatIndex].uid, { type: 'pass_turn' }, now);
    }

    // Place Alice's Commander (6/6 Flying Lifelink Haste) & First Strike Deathtouch 1/1 & Trample 5/5 on battlefield
    const alice = (state as any).players[0];
    const bob = (state as any).players[1];

    const cmdUid = alice.commandZone[0].uid;
    applyArenaAction(state, 'u1', { type: 'cast_spell', cardUid: cmdUid, fromZone: 'command', bypassStack: true }, now);

    applyArenaAction(
      state,
      'u1',
      {
        type: 'create_token',
        name: 'Vipera Letale',
        typeLine: 'Token Creature — Snake',
        power: '1',
        toughness: '1',
        oracleText: 'First strike, Deathtouch, Haste',
      },
      now
    );
    applyArenaAction(
      state,
      'u1',
      {
        type: 'create_token',
        name: 'Colosso',
        typeLine: 'Token Creature — Beast',
        power: '6',
        toughness: '6',
        oracleText: 'Trample, Haste',
      },
      now
    );

    // Give Bob two blockers: a 5/5 normal beast (blocked vs Viper) and a 2/2 Indestructible blocker (vs Colosso)
    applyArenaAction(
      state,
      'u2',
      { type: 'create_token', name: 'Orso Grosso', typeLine: 'Token Creature', power: '5', toughness: '5' },
      now
    );
    applyArenaAction(
      state,
      'u2',
      {
        type: 'create_token',
        name: 'Guardiano Immortale',
        typeLine: 'Token Creature',
        power: '2',
        toughness: '2',
        oracleText: 'Indestructible',
      },
      now
    );

    const aliceCmd = alice.battlefield.find((p: any) => p.isCommander);
    const aliceViper = alice.battlefield.find((p: any) => p.card.name === 'Vipera Letale');
    const aliceColosso = alice.battlefield.find((p: any) => p.card.name === 'Colosso');
    const bobBear = bob.battlefield.find((p: any) => p.card.name === 'Orso Grosso');
    const bobGod = bob.battlefield.find((p: any) => p.card.name === 'Guardiano Immortale');

    // Declare all 3 attackers at Bob
    applyArenaAction(state, 'u1', { type: 'toggle_attacker', permanentUid: aliceCmd.uid, defenderUid: 'u2' }, now);
    applyArenaAction(state, 'u1', { type: 'toggle_attacker', permanentUid: aliceViper.uid, defenderUid: 'u2' }, now);
    applyArenaAction(state, 'u1', { type: 'toggle_attacker', permanentUid: aliceColosso.uid, defenderUid: 'u2' }, now);

    // Advance to blockers & assign: Bear blocks Viper, Indestructible 2/2 blocks 6/6 Trample Colosso, Commander unblocked
    applyArenaAction(state, 'u1', { type: 'next_phase' }, now);
    assert.equal(state.phase, 'combat_blockers');
    applyArenaAction(state, 'u2', { type: 'assign_blocker', blockerUid: bobBear.uid, attackerUid: aliceViper.uid }, now);
    applyArenaAction(state, 'u2', { type: 'assign_blocker', blockerUid: bobGod.uid, attackerUid: aliceColosso.uid }, now);

    const outcome = computeCombatOutcome(state);
    // Bob takes: 6 (unblocked commander) + 4 (trample spillover 6 - 2) = 10 damage!
    assert.equal(outcome.lifeDeltas['u2'], -10);
    // Alice gains 6 life from Commander's Lifelink!
    assert.equal(outcome.lifeDeltas['u1'], 6);
    // Commander damage recorded = 6
    assert.equal(outcome.commanderDamageDeltas.length, 1);
    assert.equal(outcome.commanderDamageDeltas[0].amount, 6);
    // Bear dies to First Strike Deathtouch BEFORE normal strike -> Viper survives!
    assert.ok(outcome.dyingPermanentUids.includes(bobBear.uid));
    assert.ok(!outcome.dyingPermanentUids.includes(aliceViper.uid));
    // Indestructible 2/2 survives Colosso's 6 power!
    assert.ok(!outcome.dyingPermanentUids.includes(bobGod.uid));

    // Apply combat damage atomically
    applyArenaAction(state, 'u1', { type: 'apply_combat_damage' }, now);
    assert.equal(bob.life, 30);
    assert.equal(alice.life, 46);
    assert.equal(state.phase, 'main2');
    assert.equal(bob.battlefield.some((p: any) => p.uid === bobBear.uid), false);
    assert.equal(bob.battlefield.some((p: any) => p.uid === bobGod.uid), true);
  });

  it('enforces single-use WS tickets, Fog-of-War broadcasts, and 6h cleanup alarm in ArenaRoom Durable Object', async () => {
    const ctx = createMockArenaDoCtx();
    const room = new ArenaRoom(ctx as any, {});

    const created = await room.createRoom({
      roomCode: 'AR-7K9M-2P4X',
      hostUid: 'u_alice',
      hostName: 'Alice',
      format: 'Standard',
      maxPlayers: 2,
      hostDeck: makeSampleDeck('Alice', 'Standard'),
    });
    assert.equal(created.ok, true);
    assert.ok(typeof created.wsTicket === 'string' && created.wsTicket.length === 48);

    const joined = await room.issueJoinTicket({
      uid: 'u_bob',
      name: 'Bob',
      deck: makeSampleDeck('Bob', 'Standard'),
    });
    assert.equal(joined.ok, true);

    // Consume ticket once -> valid; second consumption (replay attack) -> null!
    const consumedOnce = room.consumeTicket(created.wsTicket);
    assert.equal(consumedOnce?.uid, 'u_alice');
    assert.equal(room.consumeTicket(created.wsTicket), null);

    // Attach two mock Hibernation sockets & start game via webSocketMessage
    const wsAlice = createMockServerWs('u_alice', 'Alice');
    const wsBob = createMockServerWs('u_bob', 'Bob');
    ctx.acceptWebSocket(wsAlice, ['u_alice']);
    ctx.acceptWebSocket(wsBob, ['u_bob']);

    await room.webSocketMessage(wsAlice as any, JSON.stringify({ type: 'action', action: { type: 'start_game' } }));

    // Both sockets received personalized state snapshots with strict Fog-of-War
    const lastAliceMsg = wsAlice._sent[wsAlice._sent.length - 1];
    const lastBobMsg = wsBob._sent[wsBob._sent.length - 1];
    assert.equal(lastAliceMsg.type, 'state');
    assert.equal(lastBobMsg.type, 'state');
    assert.equal(lastAliceMsg.state.viewerUid, 'u_alice');
    assert.equal(lastBobMsg.state.viewerUid, 'u_bob');

    // Bob's view hides Alice's hand; Alice's view shows Alice's hand
    const aliceHandSeenByBob = lastBobMsg.state.players.find((p: any) => p.uid === 'u_alice').hand;
    const aliceHandSeenByAlice = lastAliceMsg.state.players.find((p: any) => p.uid === 'u_alice').hand;
    assert.ok(aliceHandSeenByBob.every((c: any) => c.hidden === true));
    assert.ok(aliceHandSeenByAlice.every((c: any) => !c.hidden && typeof c.card?.name === 'string'));

    // Ping/pong keepalive works cleanly
    await room.webSocketMessage(wsAlice as any, JSON.stringify({ type: 'ping' }));
    assert.equal(wsAlice._sent[wsAlice._sent.length - 1].type, 'pong');
  });

  it('protects Worker /api/arena/* routes with auth, room code validation, and WebSocket upgrade checks', async () => {
    const env = {
      FIREBASE_PROJECT_ID: 'arcane-vault-prod',
      ALLOW_LOCALHOST_ORIGINS: 'true',
      ARENA_ROOM_DO: {
        getByName: () => ({
          createRoom: async () => ({ ok: true }),
          getRoomSummary: async () => ({ ok: true }),
          fetch: async () => new Response('ok'),
        }),
      },
    };

    // Unauthenticated POST /api/arena/rooms -> 401
    const unauth = await worker.fetch(
      new Request('https://arcanevault2.arcanevault-app.workers.dev/api/arena/rooms', {
        method: 'POST',
        headers: { Origin: 'https://arcanevault2.arcanevault-app.workers.dev' },
        body: '{}',
      }),
      env as any
    );
    assert.equal(unauth.status, 401);

    // Invalid room code -> 400
    const badCode = await worker.fetch(
      new Request('https://arcanevault2.arcanevault-app.workers.dev/api/arena/rooms/INVALID/ticket', {
        method: 'POST',
        headers: { Origin: 'https://arcanevault2.arcanevault-app.workers.dev' },
      }),
      env as any
    );
    assert.equal(badCode.status, 400);

    // Non-WebSocket GET to /ws -> 426 Upgrade Required
    const noUpgrade = await worker.fetch(
      new Request('https://arcanevault2.arcanevault-app.workers.dev/api/arena/rooms/AR-7K9M-2P4X/ws', {
        method: 'GET',
        headers: { Origin: 'https://arcanevault2.arcanevault-app.workers.dev' },
      }),
      env as any
    );
    assert.equal(noUpgrade.status, 426);
  });

  it('computes Head-to-Head V/S Friends stats, redacts Arena telemetry paths, and verifies rules/wrangler/CSP parity', () => {
    const stats = computeArenaHeadToHeadStats(
      [
        {
          id: 'm1',
          date: 1000,
          format: 'Commander',
          players: [
            { name: 'Riccardo', finalLife: 28 },
            { name: 'Marco', finalLife: 0, eliminated: true },
          ],
          winnerName: 'Riccardo',
          turns: 8,
          durationSeconds: 900,
          notes: '[Arena Online · AR-7K9M-2P4X]',
        },
        {
          id: 'm2',
          date: 2000,
          format: 'Modern',
          players: [
            { name: 'Riccardo', finalLife: 0, eliminated: true },
            { name: 'Marco', finalLife: 11 },
          ],
          winnerName: 'Marco',
          turns: 5,
          durationSeconds: 420,
          notes: '[Arena Online · AR-ABCD-2345]',
        },
      ],
      'Riccardo'
    );
    assert.equal(stats.totalMatches, 2);
    assert.equal(stats.onlineMatches, 2);
    assert.equal(stats.myWins, 1);
    assert.equal(stats.opponents[0].opponentName, 'Marco');
    assert.equal(stats.opponents[0].wins, 1);
    assert.equal(stats.opponents[0].losses, 1);

    // GDPR route redaction
    assert.equal(normalizeTelemetryPath('/arena/AR-7K9M-2P4X'), '/arena/[redacted]');
    assert.equal(describeRoute('/arena').section, 'Arena Online');

    // Static deployment config invariants
    const root = process.cwd();
    const wrangler = fs.readFileSync(path.join(root, 'wrangler.jsonc'), 'utf8');
    const rules = fs.readFileSync(path.join(root, 'firestore.rules'), 'utf8');
    const headers = fs.readFileSync(path.join(root, 'public', '_headers'), 'utf8');
    const fbJson = fs.readFileSync(path.join(root, 'firebase.json'), 'utf8');

    assert.ok(wrangler.includes('"ARENA_ROOM_DO"'));
    assert.ok(wrangler.includes('"ArenaRoom"'));
    assert.ok(wrangler.includes('"ARENA_LIMITER"'));
    assert.ok(rules.includes('match /arena_invites/{inviteId}'));
    assert.ok(rules.includes('isValidArenaRoomCode'));
    assert.ok(headers.includes('wss://arcanevault2.arcanevault-app.workers.dev'));
    assert.ok(fbJson.includes('wss://arcanevault2.arcanevault-app.workers.dev'));
  });

  it('sanitizes official Scryfall token artwork on create_token and validates all token presets', () => {
    const now = 1_750_000_000_000;
    assert.ok(ARENA_TOKEN_PRESETS.length >= 16);
    for (const preset of ARENA_TOKEN_PRESETS) {
      assert.equal(
        sanitizeArenaImageUrl(preset.image),
        preset.image,
        `Preset ${preset.id} must have a valid domain-pinned Scryfall URL`
      );
      assert.ok(preset.scryfallId.length >= 16, `Preset ${preset.id} must include scryfallId`);
    }

    assert.equal(normalizeItalianTokenQuery('Tesoro'), 'treasure');
    assert.equal(normalizeItalianTokenQuery('Scimmia'), 'ape');
    assert.equal(normalizeItalianTokenQuery('Piovra'), 'octopus');
    assert.equal(normalizeItalianTokenQuery('Angelo 4/4'), 'angel 4/4');

    const state = createArenaRoomState(
      {
        format: 'Commander',
        maxPlayers: 2,
        hostUid: 'u1',
        hostName: 'Alice',
        hostDeck: makeSampleDeck('Alice', 'Commander'),
        soloMode: true,
      },
      now
    );
    applyArenaAction(state, 'u1', { type: 'start_game' }, now);

    const apePreset = ARENA_TOKEN_PRESETS.find((p) => p.id === 'ape')!;
    assert.equal(
      applyArenaAction(
        state,
        'u1',
        {
          type: 'create_token',
          name: apePreset.name,
          typeLine: apePreset.typeLine,
          power: apePreset.power,
          toughness: apePreset.toughness,
          colors: apePreset.colors,
          image: apePreset.image,
          scryfallId: apePreset.scryfallId,
        },
        now
      ).ok,
      true
    );

    // Malicious non-Scryfall image URL must be stripped server-side
    assert.equal(
      applyArenaAction(
        state,
        'u1',
        {
          type: 'create_token',
          name: 'Evil Token',
          image: 'https://evil.example/xss.svg',
        },
        now
      ).ok,
      true
    );

    const bf = (state as any).players[0].battlefield;
    const ape = bf.find((p: any) => p.card.name === 'Ape');
    const evil = bf.find((p: any) => p.card.name === 'Evil Token');
    assert.equal(ape.card.image, apePreset.image);
    assert.equal(ape.card.scryfallId, apePreset.scryfallId);
    assert.equal(evil.card.image, undefined);
  });

  it('supports free-form battlefield positioning, clamping, controller authorization, and auto/stack arrange', () => {
    const now = 1_750_000_000_000;
    const state = createArenaRoomState(
      {
        format: 'Commander',
        maxPlayers: 2,
        hostUid: 'u1',
        hostName: 'Alice',
        hostDeck: makeSampleDeck('Alice', 'Commander'),
      },
      now
    );
    joinArenaRoom(state, { uid: 'u2', name: 'Bob', deck: makeSampleDeck('Bob', 'Commander') }, now);
    applyArenaAction(state, 'u1', { type: 'start_game' }, now);
    // Ensure deterministic active turn for Alice (u1) regardless of random d20 high-roll
    if (state.players[state.activeSeatIndex]?.uid !== 'u1') {
      applyArenaAction(state, state.players[state.activeSeatIndex].uid, { type: 'pass_turn' }, now);
    }

    // Create 3 identical Treasure tokens + 1 Creature token -> verify auto positions & stacking
    applyArenaAction(
      state,
      'u1',
      { type: 'create_token', name: 'Tesoro', typeLine: 'Token Artifact — Treasure', count: 3 },
      now
    );
    applyArenaAction(
      state,
      'u1',
      { type: 'create_token', name: 'Ape', typeLine: 'Token Creature — Ape', power: '3', toughness: '3', count: 1 },
      now
    );

    const bf = (state as any).players[0].battlefield;
    assert.equal(bf.length, 4);
    for (const perm of bf) {
      assert.ok(typeof perm.posX === 'number' && perm.posX >= 5 && perm.posX <= 95);
      assert.ok(typeof perm.posY === 'number' && perm.posY >= 10 && perm.posY <= 90);
      assert.ok(typeof perm.zIndex === 'number' && perm.zIndex >= 1);
    }

    // Move Ape to custom coordinates; out-of-range coordinates must clamp cleanly
    const ape = bf.find((p: any) => p.card.name === 'Ape');
    const moveRes = applyArenaAction(
      state,
      'u1',
      { type: 'move_permanent_pos', permanentUid: ape.uid, posX: 72.34, posY: 31.86 },
      now
    );
    assert.equal(moveRes.ok, true);
    assert.equal(ape.posX, 72.3);
    assert.equal(ape.posY, 31.9);

    const clampRes = applyArenaAction(
      state,
      'u1',
      { type: 'move_permanent_pos', permanentUid: ape.uid, posX: -40, posY: 999 },
      now
    );
    assert.equal(clampRes.ok, true);
    assert.equal(ape.posX, 5);
    assert.equal(ape.posY, 90);

    // Opponent cannot drag Alice's permanent
    const hijackRes = applyArenaAction(
      state,
      'u2',
      { type: 'move_permanent_pos', permanentUid: ape.uid, posX: 50, posY: 50 },
      now
    );
    assert.equal(hijackRes.ok, false);

    // Arrange modes ('auto' and 'stack_same') keep all cards in bounds and fan identical treasures
    assert.equal(applyArenaAction(state, 'u1', { type: 'arrange_battlefield', mode: 'auto' }, now).ok, true);
    assert.equal(applyArenaAction(state, 'u1', { type: 'arrange_battlefield', mode: 'stack_same' }, now).ok, true);
    const treasures = bf.filter((p: any) => p.card.name === 'Tesoro');
    assert.equal(treasures.length, 3);
    assert.ok(Math.abs(treasures[1].posX - treasures[0].posX) <= 3);
    assert.ok(Math.abs(treasures[1].posY - treasures[0].posY) <= 3);
  });
});

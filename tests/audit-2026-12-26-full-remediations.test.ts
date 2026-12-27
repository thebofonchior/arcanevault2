import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';

import {
  applyArenaAction,
  computeCombatOutcome,
  createArenaRoomState,
  joinArenaRoom,
} from '../src/lib/arenaEngine';
import {
  ARENA_ROOM_CODE_RE,
  isValidArenaRoomCode,
  normalizeArenaRoomCode,
} from '../src/lib/arenaRoomCode';
import {
  DUEL_COMMANDER_BANNED_AS_COMMANDER,
  computeDeckPlayabilityReport,
  evaluateCommanderBracket,
  isMassLandDenialCard,
  recommendedSourcesForPips,
  validateDeckRules,
  validatePartnerPairing,
} from '../src/lib/analytics';
import { normalizeBackupOrV1Data, sanitizeProfileMetaPatch } from '../src/lib/firestoreVault';
import { getFolderBreadcrumbs, getSubtreeIds } from '../src/lib/folderTree';
import {
  formatEur,
  getCardImageUrl,
  getConstructedOffColors,
  getFrontFaceLookupKey,
  inferCardStrategicRoles,
  normalizeCardName,
} from '../src/lib/mtgUtils';
import { escapeCsvCell, parseCsvImport, parseTxtDecklist } from '../src/lib/parsers';
import { extractScryfallColors } from '../src/lib/scryfall';
import { computeTradeBinderFingerprint } from '../src/lib/tradeMatch';
import { ArenaRoom } from '../proxy/arenaRoomDo.js';
import worker from '../proxy/spellbook-worker.js';
import type { DeckCard, DeckRecord, UserProfileMeta } from '../src/types/mtg';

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
      id: `${prefix}_dragon`,
      name: 'Shivan Dragon',
      typeLine: 'Creature — Dragon',
      manaCost: '{4}{R}{R}',
      cmc: 6,
      colors: ['R'],
      colorIdentity: ['R'],
      oracleText: 'Flying',
      power: '5',
      toughness: '5',
      qty: 4,
    },
    {
      id: `${prefix}_god`,
      name: 'Indestructible God',
      typeLine: 'Creature — God',
      manaCost: '{3}{W}',
      cmc: 4,
      colors: ['W'],
      colorIdentity: ['W'],
      oracleText: 'Indestructible',
      power: '2',
      toughness: '2',
      qty: 2,
    },
    {
      id: `${prefix}_pw`,
      name: 'Jace Beleren',
      typeLine: 'Legendary Planeswalker — Jace',
      manaCost: '{1}{U}{U}',
      cmc: 3,
      colors: ['U'],
      colorIdentity: ['U'],
      oracleText: '+2: Each player draws a card.',
      loyalty: '3',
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
            typeLine: 'Legendary Creature — Elf',
            manaCost: '{2}{G}',
            cmc: 3,
            colors: ['G'],
            colorIdentity: ['G'],
            power: '3',
            toughness: '3',
            qty: 1,
          }
        : null,
    partnerCommander: null,
    mainboard,
    sideboard: [],
  };
}

function createFakeDoEnv() {
  let stateRow: { state_json: string; updated_at: number } | null = null;
  const tickets = new Map<string, { uid: string; name: string; expires_at: number }>();
  let alarmMs: number | null = null;
  const acceptedSockets: Array<{
    ws: {
      uid: string;
      closed: Array<{ code: number; reason: string }>;
      sent: string[];
      attachment: unknown;
      send: (m: string) => void;
      close: (code?: number, reason?: string) => void;
      serializeAttachment: (v: unknown) => void;
      deserializeAttachment: () => unknown;
    };
    tags: string[];
  }> = [];

  const sql = {
    exec(queryStr: string, ...args: unknown[]) {
      const q = queryStr.trim().replace(/\s+/g, ' ').toUpperCase();
      if (q.startsWith('CREATE TABLE')) return { toArray: () => [] };
      if (q.startsWith('SELECT NAME FROM SQLITE_MASTER')) {
        return { toArray: () => (stateRow ? [{ name: 'room_state' }] : []) };
      }
      if (q.startsWith('SELECT STATE_JSON FROM ROOM_STATE')) {
        return { toArray: () => (stateRow ? [stateRow] : []) };
      }
      if (q.startsWith('INSERT INTO ROOM_STATE')) {
        stateRow = { state_json: String(args[0]), updated_at: Number(args[1]) };
        return { toArray: () => [] };
      }
      if (q.startsWith('DELETE FROM WS_TICKETS WHERE EXPIRES_AT')) {
        const now = Number(args[0]);
        const targetUid = args.length >= 2 ? String(args[1]) : null;
        for (const [k, v] of tickets.entries()) {
          if (v.expires_at <= now || (targetUid !== null && v.uid === targetUid)) {
            tickets.delete(k);
          }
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

  const state = {
    blockConcurrencyWhile: async (fn: () => Promise<void>) => await fn(),
    waitUntil: (_p: Promise<unknown>) => {},
    storage: {
      sql,
      setAlarm: async (ts: number) => {
        alarmMs = ts;
      },
      deleteAll: async () => {
        stateRow = null;
        tickets.clear();
      },
    },
    acceptWebSocket: (ws: (typeof acceptedSockets)[number]['ws'], tags: string[] = []) => {
      acceptedSockets.push({ ws, tags });
    },
    getWebSockets: (tag?: string) => {
      const open = acceptedSockets.filter((x) => x.ws.closed.length === 0);
      if (!tag) return open.map((x) => x.ws);
      return open.filter((x) => x.tags.includes(tag)).map((x) => x.ws);
    },
  };

  const makeSocket = (uid: string) => {
    const ws = {
      uid,
      closed: [] as Array<{ code: number; reason: string }>,
      sent: [] as string[],
      attachment: { uid, name: uid } as unknown,
      send: (m: string) => ws.sent.push(m),
      close: (code = 1000, reason = '') => ws.closed.push({ code, reason }),
      serializeAttachment: (v: unknown) => {
        ws.attachment = v;
      },
      deserializeAttachment: () => ws.attachment,
    };
    return ws;
  };

  return { state, tickets, getAlarmMs: () => alarmMs, makeSocket };
}

describe('Audit 2026-12-26 Full Remediations (Phases 1–5)', () => {
  it('Phase 1: resolves permanent spells from Arena stack without ReferenceError and aligns 12-char room codes', () => {
    const now = Date.now();
    const state = createArenaRoomState(
      {
        format: 'Commander',
        hostUid: 'u1',
        hostName: 'Host',
        hostDeck: makeArenaDeck('host'),
        soloMode: false,
      },
      now
    );
    joinArenaRoom(state, { uid: 'u2', name: 'Guest', deck: makeArenaDeck('guest') }, now);
    assert.equal(applyArenaAction(state, 'u1', { type: 'start_game' }, now).ok, true);

    const activePlayer = state.players[state.activePlayerIndex ?? 0];
    const activeUid = activePlayer.uid;
    const dragon = {
      uid: 'card_dragon_test',
      ownerUid: activeUid,
      isCommander: false,
      revealed: false,
      card: {
        id: 'dc_dragon',
        name: 'Shivan Dragon',
        typeLine: 'Creature — Dragon',
        manaCost: '{4}{R}{R}',
        cmc: 6,
        colors: ['R'],
        colorIdentity: ['R'],
        power: '5',
        toughness: '5',
      },
    };
    activePlayer.hand.push(dragon);

    const castRes = applyArenaAction(
      state,
      activeUid,
      { type: 'cast_spell', cardUid: dragon.uid, fromZone: 'hand' },
      now
    );
    assert.equal(castRes.ok, true);
    assert.equal(state.stack.length, 1);

    // P0 bug previously threw ReferenceError: asLand is not defined
    const resolveRes = applyArenaAction(state, activeUid, { type: 'resolve_stack_top' }, now);
    assert.equal(resolveRes.ok, true);
    assert.equal(state.stack.length, 0);
    const entered = activePlayer.battlefield.find((p) => p.uid === dragon.uid);
    assert.ok(entered, 'Resolved permanent must enter battlefield');
    assert.equal(entered.flipped, false);

    // Phase 1: 12-char room code parity across src/lib/arenaRoomCode.ts & firestore.rules
    assert.equal(ARENA_ROOM_CODE_RE.test('AR-7K9M-2P4X'), true);
    assert.equal(isValidArenaRoomCode('AR-7K9M-2P4X'), true);
    assert.equal(normalizeArenaRoomCode('ar7k9m2p4x'), 'AR-7K9M-2P4X');
    assert.equal(isValidArenaRoomCode('AR-7K9M'), false);
    assert.equal(isValidArenaRoomCode('AR-OOOO-1111'), false);
  });

  it('Phase 1: verifies ArenaTabletop no-loop ping effect, activityTracker recovery, and Firestore rules invariants', () => {
    const root = process.cwd();
    const tabletop = fs.readFileSync(path.join(root, 'src/components/arena/ArenaTabletop.tsx'), 'utf8');
    assert.ok(
      !tabletop.includes('setPingNow(now);'),
      'ArenaTabletop must not call setPingNow(now) unconditionally inside [state.pings, pingNow] effect'
    );

    const tracker = fs.readFileSync(path.join(root, 'src/lib/activityTracker.ts'), 'utf8');
    assert.ok(
      tracker.includes("presenceServerStampedSessionKey = ''"),
      'activityTracker must clear presenceServerStampedSessionKey on permission-denied/not-found'
    );

    const rules = fs.readFileSync(path.join(root, 'firestore.rules'), 'utf8');
    assert.ok(rules.includes('function isValidUserPresenceSessionStartedAt(data, now, isUpdate)'));
    assert.ok(rules.includes('function isValidUserPresenceLastActionAt(data, now, isUpdate)'));
    assert.ok(rules.includes('function isValidValueHistoryPair(p0, pl)'));
  });

  it('Phase 2: enforces Arena engine rules (eliminated gate, CR 704.5f/704.5q, Stun, blocker-skip, alphabetical tutor, 3P winner)', () => {
    const now = Date.now();
    const state = createArenaRoomState(
      {
        format: 'Commander',
        maxPlayers: 3,
        hostUid: 'u1',
        hostName: 'Host',
        hostDeck: makeArenaDeck('p1'),
        soloMode: false,
      },
      now
    );
    joinArenaRoom(state, { uid: 'u2', name: 'P2', deck: makeArenaDeck('p2') }, now);
    joinArenaRoom(state, { uid: 'u3', name: 'P3', deck: makeArenaDeck('p3') }, now);
    assert.equal(applyArenaAction(state, 'u1', { type: 'start_game' }, now).ok, true);

    const p1 = state.players.find((p) => p.uid === 'u1')!;
    const p2 = state.players.find((p) => p.uid === 'u2')!;

    // 1. Alphabetical tutor order (must not reveal draw order)
    p1.library = [
      { uid: 'l1', ownerUid: 'u1', isCommander: false, revealed: false, card: { id: 'c1', name: 'Zebra' } },
      { uid: 'l2', ownerUid: 'u1', isCommander: false, revealed: false, card: { id: 'c2', name: 'Alpha' } },
      { uid: 'l3', ownerUid: 'u1', isCommander: false, revealed: false, card: { id: 'c3', name: 'Middle' } },
    ];
    assert.equal(applyArenaAction(state, 'u1', { type: 'start_tutor' }, now).ok, true);
    assert.deepEqual(
      p1.pendingReveal?.cards.map((c) => c.card.name),
      ['Alpha', 'Middle', 'Zebra']
    );
    assert.equal(applyArenaAction(state, 'u1', { type: 'cancel_library_modal' }, now).ok, true);

    // 2. Planeswalker loyalty initialization via move_card
    p1.hand.push({
      uid: 'pw1',
      ownerUid: 'u1',
      isCommander: false,
      revealed: false,
      card: {
        id: 'jace',
        name: 'Jace Beleren',
        typeLine: 'Legendary Planeswalker — Jace',
        loyalty: '3',
      },
    });
    assert.equal(
      applyArenaAction(state, 'u1', { type: 'move_card', cardUid: 'pw1', fromZone: 'hand', toZone: 'battlefield' }, now).ok,
      true
    );
    const pwPerm = p1.battlefield.find((b) => b.uid === 'pw1');
    assert.equal(pwPerm?.counters?.loyalty, 3);

    // 3. modify_counter: blocks opponent, blocks prototype keys, annihilates +1/+1 & -1/-1 (CR 704.5q),
    // and kills Indestructible creature at toughness <= 0 (CR 704.5f)
    p1.hand.push({
      uid: 'god1',
      ownerUid: 'u1',
      isCommander: false,
      revealed: false,
      card: {
        id: 'god',
        name: 'Indestructible God',
        typeLine: 'Creature — God',
        oracleText: 'Indestructible',
        power: '2',
        toughness: '2',
      },
    });
    assert.equal(
      applyArenaAction(state, 'u1', { type: 'move_card', cardUid: 'god1', fromZone: 'hand', toZone: 'battlefield' }, now).ok,
      true
    );
    assert.equal(
      applyArenaAction(state, 'u2', { type: 'modify_counter', permanentUid: 'god1', counterType: '+1/+1', delta: 1 }, now).ok,
      false
    );
    assert.equal(
      applyArenaAction(state, 'u1', { type: 'modify_counter', permanentUid: 'god1', counterType: '__proto__', delta: 1 }, now).ok,
      false
    );
    assert.equal(
      applyArenaAction(state, 'u1', { type: 'modify_counter', permanentUid: 'god1', counterType: '+1/+1', delta: 2 }, now).ok,
      true
    );
    assert.equal(
      applyArenaAction(state, 'u1', { type: 'modify_counter', permanentUid: 'god1', counterType: '-1/-1', delta: 1 }, now).ok,
      true
    );
    const godAlive = p1.battlefield.find((b) => b.uid === 'god1');
    assert.equal(godAlive?.counters['+1/+1'], 1);
    assert.equal(godAlive?.counters['-1/-1'], undefined);
    // Now add 3 -1/-1 counters -> net toughness 2 + 1 - 3 = 0 -> CR 704.5f combat SBA kills even Indestructible!
    assert.equal(
      applyArenaAction(state, 'u1', { type: 'modify_counter', permanentUid: 'god1', counterType: '-1/-1', delta: 3 }, now).ok,
      true
    );
    const godAfterMinus = p1.battlefield.find((b) => b.uid === 'god1')!;
    assert.equal(godAfterMinus.counters['-1/-1'], 2);
    assert.equal(godAfterMinus.counters['+1/+1'], undefined);
    // Engage in combat with 0 toughness: must die despite Indestructible (CR 704.5f)
    state.activePlayerIndex = state.players.findIndex((p) => p.uid === 'u1');
    state.phase = 'combat_damage';
    state.combat = {
      attackers: [{ attackerUid: 'god1', defenderUid: 'u2' }],
      blockers: [],
    };
    const combatOutcome = computeCombatOutcome(state);
    assert.ok(
      combatOutcome.dyingPermanentUids.includes('god1'),
      'Indestructible creature at 0 toughness must die in combat SBA (CR 704.5f)'
    );
    state.combat = { attackers: [], blockers: [] };

    // 4. Stun counter skips untap and decrements instead (CR 122.1d)
    p1.battlefield.push({
      uid: 'stun_perm',
      ownerUid: 'u1',
      controllerUid: 'u1',
      isCommander: false,
      isToken: false,
      tapped: true,
      flipped: false,
      faceDown: false,
      summoningSick: false,
      counters: { stun: 1 },
      card: { id: 'bear', name: 'Grizzly Bears', typeLine: 'Creature — Bear', power: '2', toughness: '2' },
    });
    assert.equal(applyArenaAction(state, 'u1', { type: 'untap_all' }, now).ok, true);
    const stunPerm = p1.battlefield.find((b) => b.uid === 'stun_perm')!;
    assert.equal(stunPerm.tapped, true, 'Stunned permanent must remain tapped');
    assert.equal(stunPerm.counters.stun, undefined, 'Stun counter must be removed on skipped untap');

    // 5. Blocker-skip blocked in online mode when attackers are declared
    const active = state.players[state.activePlayerIndex ?? 0];
    state.phase = 'combat_attackers';
    state.combat = {
      attackers: [{ attackerUid: 'stun_perm', defenderUid: 'u2' }],
      blockers: [],
    };
    const skipRes = applyArenaAction(state, active.uid, { type: 'set_phase', phase: 'combat_damage' }, now);
    assert.equal(skipRes.ok, false);
    state.combat = { attackers: [], blockers: [] };

    // 6. Eliminated player gate + host-only declare_winner in 3P pod
    p2.eliminated = true;
    assert.equal(applyArenaAction(state, 'u2', { type: 'draw_cards', count: 1 }, now).ok, false);
    assert.equal(applyArenaAction(state, 'u2', { type: 'send_chat', text: 'GG!' }, now).ok, true);
    assert.equal(applyArenaAction(state, 'u3', { type: 'declare_winner', winnerUid: 'u3' }, now).ok, false);
    assert.equal(applyArenaAction(state, 'u1', { type: 'declare_winner', winnerUid: 'u2' }, now).ok, false);
    assert.equal(applyArenaAction(state, 'u1', { type: 'declare_winner', winnerUid: 'u1' }, now).ok, true);
  });

  it('Phase 2: hardens ArenaRoom DO (single ticket, leave_room close, broadcast filter, security headers) and Worker security', async () => {
    const fake = createFakeDoEnv();
    const room = new ArenaRoom(fake.state as never, {} as never);

    // Non-upgrade fetch returns 426 + DO_SECURITY_HEADERS
    const httpRes = await room.fetch(new Request('https://do.internal/ws', { method: 'GET' }));
    assert.equal(httpRes.status, 426);
    assert.equal(httpRes.headers.get('X-Content-Type-Options'), 'nosniff');
    assert.equal(httpRes.headers.get('Cache-Control'), 'no-store');

    // Create room via RPC -> mints ticket + sets alarm
    const created = await room.createRoom({
      roomCode: 'AR-7K9M-2P4X',
      hostUid: 'u1',
      hostName: 'Host',
      format: 'Commander',
      hostDeck: makeArenaDeck('h'),
    });
    assert.equal(created.ok, true);
    assert.ok(fake.getAlarmMs() !== null, 'createRoom must schedule cleanup alarm');

    // Minting a second ticket for same UID revokes the first unused ticket
    const second = await room.issueJoinTicket({ uid: 'u1', name: 'Host' });
    assert.equal(second.ok, true);
    assert.notEqual(created.wsTicket, second.wsTicket);
    assert.equal(fake.tickets.has(created.wsTicket!), false);
    assert.equal(fake.tickets.has(second.wsTicket!), true);

    // Add guest u2 and connect sockets for u1 and u2
    const guestJoined = await room.issueJoinTicket({ uid: 'u2', name: 'Guest', deck: makeArenaDeck('g') });
    assert.equal(guestJoined.ok, true);
    const ws1 = fake.makeSocket('u1');
    const ws2 = fake.makeSocket('u2');
    fake.state.acceptWebSocket(ws1, ['u1']);
    fake.state.acceptWebSocket(ws2, ['u2']);

    // Lobby leave_room closes u2's socket with 4003 and excludes u2 from broadcasts
    await room.webSocketMessage(ws2 as never, JSON.stringify({ type: 'action', action: { type: 'leave_room' } }));
    assert.ok(ws2.closed.some((c) => c.code === 4003), 'leave_room in lobby must close socket with 4003');
    const sentBefore = ws2.sent.length;
    await room.webSocketMessage(ws1 as never, JSON.stringify({ type: 'action', action: { type: 'set_ready', ready: true } }));
    assert.equal(ws2.sent.length, sentBefore, 'Departed player must not receive subsequent state broadcasts');

    // Worker: ALLOW_UNAUTHENTICATED_AI must NEVER bypass Arena auth
    const arenaNoAuth = await worker.fetch(
      new Request('https://arcanevault2.arcanevault-app.workers.dev/api/arena/rooms', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: 'https://arcanevault2.arcanevault-app.workers.dev',
          'Sec-Fetch-Site': 'same-origin',
        },
        body: JSON.stringify({ hostName: 'Anon', format: 'Commander' }),
      }),
      { ALLOW_UNAUTHENTICATED_AI: 'true', FIREBASE_PROJECT_ID: 'arcane-vault-prod' } as never
    );
    assert.equal(arenaNoAuth.status, 401);

    // Worker: POST /__/auth/* must reject foreign *.firebaseapp.com Origin
    const evilAuthProxy = await worker.fetch(
      new Request('https://arcanevault2.arcanevault-app.workers.dev/__/auth/handler', {
        method: 'POST',
        headers: {
          Origin: 'https://evil-attacker.firebaseapp.com',
          'Sec-Fetch-Site': 'cross-site',
        },
        body: 'test=1',
      }),
      { FIREBASE_PROJECT_ID: 'arcane-vault-prod' } as never
    );
    assert.equal(evilAuthProxy.status, 403);

    // SW must not runtime-cache '/' on navigate, and escapeCsvCell blocks formula injection
    const sw = fs.readFileSync(path.join(process.cwd(), 'public/sw.js'), 'utf8');
    assert.ok(!sw.includes("cache.put('/', copy)"), 'sw.js must not runtime-cache root HTML');
    assert.equal(escapeCsvCell('=HYPERLINK("http://evil","x")'), '"\'=HYPERLINK(""http://evil"",""x"")"');
    assert.equal(escapeCsvCell('+1+1'), "'+1+1");
    assert.equal(escapeCsvCell('\t=SUM(A1:A2)'), '"\'\t=SUM(A1:A2)"');
  });

  it('Phase 3: enforces Dec 2026 MTG rules, Duel Commander unbans, Partner/PDH/Companion, Karsten 2022 math, and parsers', () => {
    // 1. Duel Commander 6 unbanned commanders are legal; banned-as-commander staples stay banned
    for (const unbanned of [
      'winota, joiner of forces',
      'breya, etherium shaper',
      'baral, chief of compliance',
      'esior, wardwing familiar',
      'bruse tarl, boorish herder',
      'jeska, thrice reborn',
    ]) {
      assert.equal(DUEL_COMMANDER_BANNED_AS_COMMANDER.has(unbanned), false, `${unbanned} must be unbanned`);
    }
    assert.equal(DUEL_COMMANDER_BANNED_AS_COMMANDER.has('rograkh, son of rohgahh'), true);

    // 2. Faceless One + Background pairing valid (validatePartnerPairing returns null when valid)
    const pairErr = validatePartnerPairing(
      makeDeckCard({
        name: 'Faceless One',
        typeLine: 'Legendary Artifact Creature — Shapeshifter',
        oracleText: 'Choose a Background\nYou may have a Background as a second commander.',
      }),
      makeDeckCard({
        name: 'Raised by Giants',
        typeLine: 'Legendary Enchantment — Background',
        oracleText: 'Commander creatures you own have base power and toughness 10/10.',
      }),
      'Commander'
    );
    assert.equal(pairErr, null);

    // 3. PDH Rare reprint of an Uncommon/Common Commander (e.g. BFZ Zada) warns instead of hard-failing
    const pdhDeck = makeDeck({
      format: 'Pauper Commander',
      commander: makeDeckCard({
        name: 'Zada, Hedron Grinder',
        typeLine: 'Legendary Creature — Goblin Ally',
        rarity: 'rare',
        colorIdentity: ['R'],
        legalities: { paupercommander: 'legal' },
      }),
      mainboard: [
        makeDeckCard({
          name: 'Lightning Bolt',
          typeLine: 'Instant',
          rarity: 'common',
          colorIdentity: ['R'],
          legalities: { pauper: 'legal', paupercommander: 'legal' },
          qty: 1,
        }),
      ],
    });
    const pdhRes = validateDeckRules(pdhDeck);
    assert.ok(
      !pdhRes.errors.some((e) => e.includes('Zada')),
      'PDH legal rare reprint commander should not be a hard error'
    );
    assert.ok(pdhRes.warnings.some((w) => w.includes('ristampa Rara')));

    // 4. Zirda Companion rejects triggered/static colon text & Equip; Kaheera accepts Mistform Ultimus
    const zirdaDeck = makeDeck({
      format: 'Commander',
      commander: makeDeckCard({
        name: 'Aurelia, the Warleader',
        typeLine: 'Legendary Creature — Angel',
        colorIdentity: ['W', 'R'],
      }),
      mainboard: [
        makeDeckCard({
          name: 'Puresteel Paladin',
          typeLine: 'Creature — Human Knight',
          colorIdentity: ['W'],
          oracleText: 'Metalcraft — Equipment you control have equip {0} as long as you control three or more artifacts.',
        }),
      ],
      sideboard: [
        makeDeckCard({
          name: 'Zirda, the Dawnwaker',
          typeLine: 'Legendary Creature — Elemental Fox',
          colorIdentity: ['W', 'R'],
          oracleText: 'Companion — Each permanent card in your starting deck has an activated ability.',
        }),
      ],
    });
    const zirdaCheck = validateDeckRules(zirdaDeck);
    assert.ok(
      zirdaCheck.errors.some((e) => e.includes('Zirda') && e.includes('Puresteel Paladin')),
      'Zirda must reject Puresteel Paladin'
    );

    const kaheeraDeck = makeDeck({
      format: 'Commander',
      commander: makeDeckCard({
        name: 'Mistform Ultimus',
        typeLine: 'Legendary Creature — Illusion',
        colorIdentity: ['U'],
        oracleText: 'Mistform Ultimus is every creature type (even if this card isn\'t on the battlefield).',
      }),
      sideboard: [
        makeDeckCard({
          name: 'Kaheera, the Orphanguard',
          typeLine: 'Legendary Creature — Elemental Cat',
          colorIdentity: ['W', 'G'],
          oracleText: 'Companion — Each creature card in your starting deck is a Cat, Elemental, Nightmare, Dinosaur, or Beast card.',
        }),
      ],
    });
    const kaheeraCheck = validateDeckRules(kaheeraDeck);
    assert.ok(
      !kaheeraCheck.errors.some((e) => e.includes('Kaheera') && e.includes('Mistform Ultimus')),
      'Kaheera must accept Mistform Ultimus'
    );

    // 5. Constructed Phyrexian / Twobrid / Hybrid color check & CR 712.8a modal_dfc colors
    assert.deepEqual(getConstructedOffColors({ manaCost: '{U/P}', colors: ['U'] }, new Set(['G'])), []);
    assert.deepEqual(getConstructedOffColors({ manaCost: '{2/B}{2/B}{2/B}', colors: ['B'] }, new Set(['G'])), []);
    assert.deepEqual(getConstructedOffColors({ manaCost: '{W/U}{W/U}', colors: ['W', 'U'] }, new Set(['W'])), []);
    assert.deepEqual(getConstructedOffColors({ manaCost: '{W/U}{W/U}', colors: ['W', 'U'] }, new Set(['G'])), ['W', 'U']);

    const mdfcColors = extractScryfallColors({
      id: 'mdfc1',
      name: 'Valki, God of Lies // Tibalt, Cosmic Impostor',
      layout: 'modal_dfc',
      card_faces: [
        { name: 'Valki, God of Lies', colors: ['B'] },
        { name: 'Tibalt, Cosmic Impostor', colors: ['B', 'R'] },
      ],
    } as never);
    assert.deepEqual(mdfcColors, ['B']);

    // 6. SP//dr name normalization preservation
    assert.equal(normalizeCardName('SP//dr, Piloted by Peni'), 'sp//dr, piloted by peni');
    assert.equal(getFrontFaceLookupKey('SP//dr, Piloted by Peni'), 'sp//dr, piloted by peni');

    // 7. Karsten 2022 exact tables + X-spell + Tier-3 rock + MLD + Bracket not_legal + Roles
    assert.equal(recommendedSourcesForPips(1, 1, 99), 19);
    assert.equal(recommendedSourcesForPips(2, 2, 99), 33);
    assert.equal(recommendedSourcesForPips(3, 3, 99), 37);
    assert.equal(recommendedSourcesForPips(1, 1, 60), 14);
    assert.equal(recommendedSourcesForPips(2, 2, 60), 20);
    assert.equal(recommendedSourcesForPips(3, 3, 60), 23);

    const xSpellZeroLandDeck = makeDeck({
      format: 'Modern',
      mainboard: [
        makeDeckCard({
          id: 'wb',
          name: 'Walking Ballista',
          typeLine: 'Artifact Creature — Construct',
          manaCost: '{X}{X}',
          cmc: 0,
          colors: [],
          colorIdentity: [],
          qty: 4,
        }),
        makeDeckCard({
          id: 'sphere',
          name: "Commander's Sphere",
          typeLine: 'Artifact',
          manaCost: '{3}',
          cmc: 3,
          colors: [],
          colorIdentity: [],
          oracleText: '{T}: Add one mana of any color.',
          qty: 56,
        }),
      ],
    });
    const xReport = computeDeckPlayabilityReport(xSpellZeroLandDeck);
    const ballistaRow = xReport.cardRows.find((r) => r.name === 'Walking Ballista');
    assert.ok(ballistaRow && ballistaRow.probOnCurve === 0, `X-spell must be 0% castable on 0 lands (got ${ballistaRow?.probOnCurve})`);

    const ajaniBracket = evaluateCommanderBracket(
      makeDeck({
        format: 'Commander',
        mainboard: [
          makeDeckCard({
            name: 'Ajani Vengeant',
            typeLine: 'Legendary Planeswalker — Ajani',
            oracleText: '-7: Destroy all lands target player controls.',
          }),
        ],
      })
    );
    assert.equal(ajaniBracket.mldCards.length, 0, 'Ajani Vengeant single-player ultimate must not be flagged as MLD');
    assert.equal(isMassLandDenialCard('Bearer of the Heavens'), true);
    assert.equal(isMassLandDenialCard('Ritual of Subdual'), true);

    const notLegalBracket = evaluateCommanderBracket(
      makeDeck({
        format: 'Commander',
        mainboard: [
          makeDeckCard({
            name: 'Chaos Orb',
            typeLine: 'Artifact',
            legalities: { commander: 'not_legal' },
          }),
        ],
      })
    );
    assert.ok(
      notLegalBracket.reasons.some((r) => r.toLowerCase().includes('non legal') || r.includes('Chaos Orb')),
      'Bracket evaluator must surface not_legal cards'
    );

    assert.equal(
      inferCardStrategicRoles({
        name: 'Sheoldred, the Apocalypse',
        typeLine: 'Legendary Creature — Phyrexian Praetor',
        oracleText: 'Deathtouch\nWhenever you draw a card, you gain 2 life.\nWhenever an opponent draws a card, they lose 2 life.',
      }).includes('draw'),
      false
    );
    assert.equal(
      inferCardStrategicRoles({
        name: 'Finale of Devastation',
        typeLine: 'Sorcery',
        oracleText: 'Search your library and/or graveyard for a creature card with mana value X or less and put it onto the battlefield.',
      }).includes('tutor'),
      true
    );

    // 8. Parsers: Italian conditions, EU millions, collector /total, quantityless basic lands
    const csvIt = parseCsvImport(
      [
        'Name;Condition;Price EUR;Collector number;Quantity',
        'Black Lotus;Buona;1.250.000,50;146/249;1',
        'Sol Ring;Giocata;1,20;410/500;2',
        'Island;Scarsa;0,10;260;1',
      ].join('\n')
    );
    assert.equal(csvIt.entries[0].condition, 'GD');
    assert.equal(csvIt.entries[0].priceEur, 1250000.5);
    assert.equal(csvIt.entries[0].collectorNumber, '146');
    assert.equal(csvIt.entries[1].condition, 'PL');
    assert.equal(csvIt.entries[2].condition, 'PO');

    const txtBasic = parseTxtDecklist('Plains (260)\n2 Island (UND) 89');
    assert.equal(txtBasic.some((e) => e.name === 'Plains' && e.qty === 1), true);
  });

  it('Phase 4 & 5: verifies backup remapping/metadata, folderTree trimming, sub-album Trade Binder fingerprint, formatEur & thumb URLs', () => {
    const fallbackMeta: UserProfileMeta = {
      displayName: 'Test',
      email: 'test@example.com',
      albums: [{ id: 'album_main', name: 'Main' }],
      wishlists: [{ id: 'wish_main', name: 'Wish' }],
      deckFolders: [],
      valueHistory: [],
      priceSettings: {
        priceSource: 'cardmarket_live',
        usdToEurRate: 0.92,
        autoSyncEnabled: false,
        currency: 'EUR',
      },
      updatedAt: 1,
    };
    const normalized = normalizeBackupOrV1Data(
      {
        meta: {
          albums: [
            { id: 'bad/album', name: 'Root Album' },
            { id: 'sub_1', name: 'Child Album', parentId: 'bad/album' },
          ],
          wishlists: [{ id: 'bad/wish', name: 'My Wish' }],
          deckFolders: [{ id: 'bad/folder', name: 'My Folder' }],
        },
        collection: [
          {
            id: 'c1',
            name: 'Tarmogoyf',
            albumId: 'bad/album',
            priceEur: 12,
            priceLocked: true,
            power: '*',
            toughness: '1+*',
            loyalty: '',
            language: 'it',
          },
        ],
        wishlist: [{ id: 'w1', name: 'Sol Ring', wishlistId: 'bad/wish', priceLocked: true, language: 'en' }],
        decks: [{ id: 'd1', name: 'Test', folderId: 'bad/folder', linkedAlbumId: 'bad/album', mainboard: [] }],
      },
      fallbackMeta
    );
    const remappedAlbumId = normalized.meta.albums[0].id;
    assert.notEqual(remappedAlbumId, 'bad/album');
    assert.equal(normalized.meta.albums[1].parentId, remappedAlbumId);
    assert.equal(normalized.cards[0].albumId, remappedAlbumId);
    assert.equal(normalized.cards[0].priceLocked, true);
    assert.equal(normalized.cards[0].power, '*');
    assert.equal(normalized.cards[0].toughness, '1+*');
    assert.equal(normalized.cards[0].language, 'IT');
    assert.equal(normalized.wishlist[0].wishlistId, normalized.meta.wishlists[0].id);
    assert.equal(normalized.wishlist[0].priceLocked, true);
    assert.equal(normalized.wishlist[0].language, 'EN');
    assert.equal(normalized.decks[0].folderId, normalized.meta.deckFolders[0].id);
    assert.equal(normalized.decks[0].linkedAlbumId, remappedAlbumId);

    // sanitizeProfileMetaPatch wire-size compaction guard (<720 KiB)
    const hugeMatches = Array.from({ length: 250 }, (_, i) => ({
      id: `m_${i}`,
      date: Date.now() - i * 1000,
      format: 'Commander',
      winnerName: 'WinnerName'.repeat(5),
      notes: 'N'.repeat(500),
      turns: 8,
      durationSeconds: 1800,
      players: Array.from({ length: 12 }, (_, j) => ({
        name: `Player_${j}_`.repeat(4),
        deckName: `Deck_${j}_`.repeat(10),
        finalLife: 20,
        eliminated: false,
      })),
    }));
    const compactedMeta = sanitizeProfileMetaPatch({ matchHistory: hugeMatches });
    assert.ok((compactedMeta.matchHistory?.length || 0) < 250, 'Oversized profile matchHistory must compact below 720 KiB');

    // folderTree whitespace trimming
    const nodes = [
      { id: 'root', name: 'Root' },
      { id: 'child', name: 'Child', parentId: ' root ' },
    ];
    assert.equal(getSubtreeIds(nodes, 'root').has('child'), true);
    assert.equal(getFolderBreadcrumbs(nodes, 'child').length, 2);

    // Sub-album trade binder fingerprint detects changes in child albums
    const albums = [
      { id: 'album_trades', name: 'Trades' },
      { id: 'album_trades_sub', name: 'Sub Trades', parentId: 'album_trades' },
    ];
    const fpEmpty = computeTradeBinderFingerprint([], albums, 'album_trades');
    const fpWithChild = computeTradeBinderFingerprint(
      [
        {
          id: 'c_sub',
          name: 'Rhystic Study',
          setCode: 'WOT',
          foil: false,
          condition: 'NM',
          language: 'EN',
          qty: 1,
          priceEur: 35,
          albumId: 'album_trades_sub',
          addedAt: 1,
        },
      ],
      albums,
      'album_trades'
    );
    assert.notEqual(fpEmpty, fpWithChild);

    // formatEur consistent Italian thousands grouping on 4-digit numbers + thumb URL size
    assert.ok(formatEur(8127.09).includes('8.127,09'), `Expected Italian grouping dot in ${formatEur(8127.09)}`);
    const thumbUrl = getCardImageUrl(
      { name: 'Sol Ring', image: 'https://cards.scryfall.io/normal/front/a/b/abc.jpg' },
      'thumb'
    );
    assert.equal(thumbUrl, 'https://cards.scryfall.io/small/front/a/b/abc.jpg');
  });
});

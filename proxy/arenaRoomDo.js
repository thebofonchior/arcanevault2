/**
 * Cloudflare Durable Object (SQLite-backed + WebSocket Hibernation API)
 * hosting authoritative real-time MTG Online Arena game tables.
 *
 * Security & Free-Tier guarantees:
 * - One Durable Object per roomCode (`env.ARENA_ROOM_DO.getByName(roomCode)`)
 * - SQLite persistence survives hibernation/eviction with zero data loss
 * - Single-use 90s WebSocket tickets minted only after Firebase ID Token verification in the Worker
 * - Strict Fog-of-War: every WebSocket receives ONLY `projectArenaStateForViewer(state, uid)`
 * - Automatic 6-hour inactivity cleanup alarm calls `this.ctx.storage.deleteAll()` (GDPR minimization)
 */

import { DurableObject } from 'cloudflare:workers';
import {
  applyArenaAction,
  createArenaRoomState,
  isValidArenaRoomCode,
  joinArenaRoom,
  normalizeArenaRoomCode,
  projectArenaStateForViewer,
  setArenaPlayerConnection,
} from '../shared/arenaEngine.js';

const ROOM_IDLE_TTL_MS = 6 * 60 * 60 * 1000; // 6 hours
const ALARM_THROTTLE_MS = 30 * 60 * 1000; // Re-arm cleanup alarm at most once every 30 min
const TICKET_TTL_MS = 90 * 1000; // 90 seconds single-use WS ticket
const MAX_WS_DECK_BYTES = 220 * 1024;
const MAX_WS_ACTION_BYTES = 16 * 1024;
const MAX_WS_MSGS_PER_10S = 80;
const MAX_ROOM_STATE_BYTES = 6 * 1024 * 1024; // Hard ceiling safely below Cloudflare SQLite DO 8 MB row limit
const WS_TEXT_ENCODER = new TextEncoder();

const DO_SECURITY_HEADERS = {
  'Content-Type': 'application/json; charset=utf-8',
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'X-Robots-Tag': 'noindex, nofollow, noarchive, nosnippet, noimageindex',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'Strict-Transport-Security': 'max-age=31536000; includeSubDomains; preload',
};

const RESERVED_WS_CLOSE_CODES = new Set([1004, 1005, 1006, 1015]);

function safeWsClose(ws, code, reason) {
  try {
    if (
      typeof code === 'number' &&
      Number.isInteger(code) &&
      code >= 1000 &&
      code < 5000 &&
      !RESERVED_WS_CLOSE_CODES.has(code)
    ) {
      ws.close(code, typeof reason === 'string' ? reason.slice(0, 120) : '');
    } else {
      ws.close();
    }
  } catch {
    // Ignore already-closed socket
  }
}

function safeWsSend(ws, payload) {
  try {
    ws.send(JSON.stringify(payload));
  } catch {
    // Ignore closed/broken socket
  }
}

function generateOpaqueTicket() {
  if (typeof crypto === 'undefined' || typeof crypto.getRandomValues !== 'function') {
    throw new Error('CSPRNG crypto.getRandomValues unavailable');
  }
  const bytes = new Uint8Array(24);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

export class ArenaRoom extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.schemaInitialized = false;
    this.cachedState = null;
    this.lastAlarmTargetMs = 0;
  }

  ensureSchema() {
    if (this.schemaInitialized) return;
    this.ctx.storage.sql.exec(`
      CREATE TABLE IF NOT EXISTS room_state (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        state_json TEXT NOT NULL,
        updated_at INTEGER NOT NULL
      )
    `);
    this.ctx.storage.sql.exec(`
      CREATE TABLE IF NOT EXISTS ws_tickets (
        ticket TEXT PRIMARY KEY,
        uid TEXT NOT NULL,
        name TEXT NOT NULL,
        expires_at INTEGER NOT NULL
      )
    `);
    this.schemaInitialized = true;
  }

  hasRoomSchema() {
    if (this.schemaInitialized) return true;
    try {
      const rows = this.ctx.storage.sql
        .exec("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'room_state'")
        .toArray();
      if (rows.length > 0) {
        this.schemaInitialized = true;
        return true;
      }
      return false;
    } catch {
      return false;
    }
  }

  loadState() {
    if (this.cachedState) return this.cachedState;
    if (!this.hasRoomSchema()) return null;
    try {
      const rows = this.ctx.storage.sql
        .exec('SELECT state_json FROM room_state WHERE id = 1')
        .toArray();
      if (rows.length === 0) return null;
      this.cachedState = JSON.parse(String(rows[0].state_json));
      return this.cachedState;
    } catch {
      return null;
    }
  }

  saveState(state, nowMs = Date.now(), { skipAlarm = false } = {}) {
    this.ensureSchema();
    const json = JSON.stringify(state);
    if (WS_TEXT_ENCODER.encode(json).byteLength > MAX_ROOM_STATE_BYTES) {
      throw new Error('ROOM_STATE_TOO_LARGE');
    }
    this.ctx.storage.sql.exec(
      'INSERT INTO room_state (id, state_json, updated_at) VALUES (1, ?, ?) ON CONFLICT(id) DO UPDATE SET state_json = excluded.state_json, updated_at = excluded.updated_at',
      json,
      nowMs
    );
    this.cachedState = state;
    if (!skipAlarm) {
      this.scheduleCleanupAlarm(nowMs);
    }
  }

  scheduleCleanupAlarm(nowMs = Date.now(), force = false) {
    if (typeof this.ctx?.storage?.setAlarm !== 'function') return Promise.resolve();
    const target = nowMs + ROOM_IDLE_TTL_MS;
    if (!force && this.lastAlarmTargetMs > nowMs && target - this.lastAlarmTargetMs < ALARM_THROTTLE_MS) {
      return Promise.resolve();
    }
    this.lastAlarmTargetMs = target;
    try {
      const p = Promise.resolve(this.ctx.storage.setAlarm(target)).catch(() => {
        this.lastAlarmTargetMs = 0;
      });
      if (typeof this.ctx?.waitUntil === 'function') this.ctx.waitUntil(p);
      return p;
    } catch {
      this.lastAlarmTargetMs = 0;
      return Promise.resolve();
    }
  }

  mintTicket(uid, name, nowMs = Date.now()) {
    this.ensureSchema();
    const safeUid = String(uid).slice(0, 128);
    // Prune expired tickets and replace prior unused tickets for the same UID
    this.ctx.storage.sql.exec('DELETE FROM ws_tickets WHERE expires_at <= ? OR uid = ?', nowMs, safeUid);
    const ticket = generateOpaqueTicket();
    this.ctx.storage.sql.exec(
      'INSERT INTO ws_tickets (ticket, uid, name, expires_at) VALUES (?, ?, ?, ?)',
      ticket,
      safeUid,
      String(name || 'Giocatore').slice(0, 80),
      nowMs + TICKET_TTL_MS
    );
    return ticket;
  }

  consumeTicket(ticket, nowMs = Date.now()) {
    if (typeof ticket !== 'string' || !/^[a-f0-9]{48}$/.test(ticket)) {
      return null;
    }
    if (!this.hasRoomSchema()) return null;
    try {
      const rows = this.ctx.storage.sql
        .exec('SELECT uid, name, expires_at FROM ws_tickets WHERE ticket = ?', ticket)
        .toArray();
      // Delete unconditionally (single-use)
      this.ctx.storage.sql.exec('DELETE FROM ws_tickets WHERE ticket = ?', ticket);
      if (rows.length === 0) return null;
      const row = rows[0];
      if (Number(row.expires_at) <= nowMs) return null;
      return {
        uid: String(row.uid),
        name: String(row.name || 'Giocatore'),
      };
    } catch {
      return null;
    }
  }

  broadcastState(state, nowMs = Date.now()) {
    if (typeof this.ctx?.getWebSockets !== 'function') return;
    const seatedUids = new Set((state.players || []).map((p) => p.uid));
    const sockets = this.ctx.getWebSockets();
    for (const ws of sockets) {
      try {
        const meta = typeof ws.deserializeAttachment === 'function' ? ws.deserializeAttachment() : null;
        const viewerUid = meta?.uid;
        // Strict spectator prevention: never broadcast game state to departed/kicked sockets
        if (!viewerUid || !seatedUids.has(viewerUid)) continue;
        const projected = projectArenaStateForViewer(state, viewerUid, nowMs);
        ws.send(JSON.stringify({ type: 'state', state: projected }));
      } catch {
        // Ignore broken sockets; webSocketClose/webSocketError handles cleanup
      }
    }
  }

  /** RPC: Create a new Arena room (fails if roomCode already exists) */
  async createRoom(params) {
    const now = Date.now();
    const existing = this.loadState();
    if (existing) {
      return { ok: false, code: 'ROOM_EXISTS', error: 'Codice stanza già occupato. Riprova.' };
    }
    const roomCode = normalizeArenaRoomCode(params?.roomCode || '');
    if (!isValidArenaRoomCode(roomCode)) {
      return { ok: false, code: 'INVALID_CODE', error: 'Codice stanza non valido.' };
    }
    const state = createArenaRoomState(
      {
        roomCode,
        format: params.format,
        startingLife: params.startingLife,
        maxPlayers: params.maxPlayers,
        cmdDamageReducesLife: params.cmdDamageReducesLife,
        hostUid: params.hostUid,
        hostName: params.hostName,
        hostDeck: params.hostDeck,
        soloMode: false,
      },
      now
    );
    this.saveState(state, now, { skipAlarm: true });
    if (typeof this.ctx?.storage?.setAlarm === 'function') {
      const target = now + ROOM_IDLE_TTL_MS;
      this.lastAlarmTargetMs = target;
      await this.ctx.storage.setAlarm(target);
    }
    const wsTicket = this.mintTicket(params.hostUid, params.hostName, now);
    return {
      ok: true,
      roomCode,
      wsTicket,
      state: projectArenaStateForViewer(state, params.hostUid, now),
    };
  }

  /** RPC: Join or reconnect to an existing Arena room & mint a single-use WS ticket */
  async issueJoinTicket(params) {
    const now = Date.now();
    const state = this.loadState();
    if (!state) {
      return { ok: false, code: 'ROOM_NOT_FOUND', error: 'Stanza non trovata o scaduta.' };
    }
    const joinRes = joinArenaRoom(
      state,
      {
        uid: params.uid,
        name: params.name,
        deck: params.deck,
      },
      now
    );
    if (!joinRes.ok) {
      return { ok: false, code: 'JOIN_REJECTED', error: joinRes.error };
    }
    this.saveState(state, now);
    this.broadcastState(state, now);
    const wsTicket = this.mintTicket(params.uid, params.name, now);
    return {
      ok: true,
      roomCode: state.roomCode,
      wsTicket,
      reconnected: Boolean(joinRes.reconnected),
      state: projectArenaStateForViewer(state, params.uid, now),
    };
  }

  /** RPC: Public room lobby summary (for authenticated users checking a code before joining) */
  async getRoomSummary(viewerUid) {
    const state = this.loadState();
    if (!state) {
      return { ok: false, code: 'ROOM_NOT_FOUND', error: 'Stanza non trovata o scaduta.' };
    }
    const host = state.players.find((p) => p.uid === state.hostUid) || state.players[0];
    const alreadySeated = state.players.some((p) => p.uid === viewerUid);
    return {
      ok: true,
      summary: {
        roomCode: state.roomCode,
        status: state.status,
        format: state.settings.format,
        startingLife: state.settings.startingLife,
        maxPlayers: state.settings.maxPlayers,
        playersCount: state.players.length,
        hostName: host?.name || 'Host',
        alreadySeated,
        playerNames: state.players.map((p) => p.name),
      },
    };
  }

  /** WebSocket upgrade endpoint (Hibernation API) */
  async fetch(request) {
    const upgrade = (request.headers.get('Upgrade') || '').toLowerCase();
    if (upgrade !== 'websocket') {
      return new Response(JSON.stringify({ error: 'Expected WebSocket upgrade' }), {
        status: 426,
        headers: DO_SECURITY_HEADERS,
      });
    }

    const url = new URL(request.url);
    const ticket = url.searchParams.get('ticket') || '';
    const now = Date.now();
    const auth = this.consumeTicket(ticket, now);
    if (!auth) {
      return new Response(JSON.stringify({ error: 'Ticket WebSocket non valido o scaduto.' }), {
        status: 401,
        headers: DO_SECURITY_HEADERS,
      });
    }

    const state = this.loadState();
    if (!state) {
      return new Response(JSON.stringify({ error: 'Stanza non trovata.' }), {
        status: 404,
        headers: DO_SECURITY_HEADERS,
      });
    }
    const isSeated = state.players.some((p) => p.uid === auth.uid);
    if (!isSeated) {
      return new Response(JSON.stringify({ error: 'Non sei seduto a questo tavolo.' }), {
        status: 403,
        headers: DO_SECURITY_HEADERS,
      });
    }

    // Enforce single active WebSocket per UID to prevent multi-socket amplification & rate-limit bypass
    if (typeof this.ctx?.getWebSockets === 'function') {
      const priorSockets = this.ctx.getWebSockets(auth.uid);
      for (const oldWs of priorSockets) {
        safeWsSend(oldWs, { type: 'replaced', error: 'Connessione sostituita da una nuova scheda.' });
        safeWsClose(oldWs, 4002, 'Replaced by newer session');
      }
    }

    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);
    this.ctx.acceptWebSocket(server, [auth.uid]);
    if (typeof server.serializeAttachment === 'function') {
      server.serializeAttachment({ uid: auth.uid, name: auth.name, rateTimes: [] });
    }

    setArenaPlayerConnection(state, auth.uid, true, now);
    this.saveState(state, now);
    // broadcastState iterates ctx.getWebSockets() (including `server`), avoiding duplicate snapshot send
    this.broadcastState(state, now);

    return new Response(null, { status: 101, webSocket: client });
  }

  async webSocketMessage(ws, message) {
    const now = Date.now();
    const meta = typeof ws.deserializeAttachment === 'function' ? ws.deserializeAttachment() : null;
    if (!meta?.uid) {
      safeWsClose(ws, 1008, 'Unauthenticated socket');
      return;
    }

    // Fast length pre-check BEFORE UTF-8 encoding so 32 MiB frames cannot allocate large buffers
    if (typeof message === 'string' && message.length > MAX_WS_DECK_BYTES) {
      safeWsSend(ws, { type: 'error', error: 'Messaggio troppo grande.' });
      return;
    }
    const byteLen =
      typeof message === 'string'
        ? WS_TEXT_ENCODER.encode(message).byteLength
        : message instanceof ArrayBuffer
          ? message.byteLength
          : ArrayBuffer.isView(message)
            ? message.byteLength
            : 0;
    if (byteLen > MAX_WS_DECK_BYTES) {
      safeWsSend(ws, { type: 'error', error: 'Messaggio troppo grande.' });
      return;
    }
    const rawText = typeof message === 'string' ? message : new TextDecoder().decode(message);

    // Hibernation-safe sliding burst rate limiter stored on WebSocket attachment (80 msgs / 10s, 1 socket/UID)
    const prevTimes = Array.isArray(meta.rateTimes) ? meta.rateTimes : [];
    const fresh = prevTimes.filter((t) => now - t < 10_000);
    if (fresh.length >= MAX_WS_MSGS_PER_10S) {
      safeWsSend(ws, { type: 'error', error: 'Troppe azioni ravvicinate. Rallenta un attimo.' });
      return;
    }
    fresh.push(now);
    if (typeof ws.serializeAttachment === 'function') {
      ws.serializeAttachment({ uid: meta.uid, name: meta.name, rateTimes: fresh });
    }

    let parsed;
    try {
      parsed = JSON.parse(rawText);
    } catch {
      safeWsSend(ws, { type: 'error', error: 'Formato JSON non valido.' });
      return;
    }

    if (parsed?.type === 'ping') {
      safeWsSend(ws, { type: 'pong', ts: now });
      return;
    }

    if (parsed?.type !== 'action' || !parsed.action || typeof parsed.action !== 'object') {
      safeWsSend(ws, { type: 'error', error: 'Tipo messaggio non supportato.' });
      return;
    }

    if (parsed.action.type !== 'select_deck' && byteLen > MAX_WS_ACTION_BYTES) {
      safeWsSend(ws, { type: 'error', error: 'Payload azione troppo grande.' });
      return;
    }

    const state = this.loadState();
    if (!state) {
      safeWsSend(ws, { type: 'error', error: 'Stanza scaduta o chiusa.' });
      return;
    }

    // Mutate atomically: any unexpected engine throw or SQLite size error invalidates cachedState
    // so partially mutated in-memory state can NEVER desync from or corrupt SQLite.
    let res;
    try {
      res = applyArenaAction(state, meta.uid, parsed.action, now);
    } catch {
      this.cachedState = null;
      safeWsSend(ws, { type: 'error', error: 'Errore interno durante l’azione. Stato ripristinato.' });
      return;
    }
    if (!res.ok) {
      safeWsSend(ws, { type: 'error', error: res.error || 'Azione rifiutata.' });
      return;
    }

    try {
      this.saveState(state, now);
    } catch (err) {
      this.cachedState = null;
      const msg =
        err instanceof Error && err.message === 'ROOM_STATE_TOO_LARGE'
          ? 'Limite di memoria del tavolo raggiunto. Rimuovi pedine o avvia una nuova stanza.'
          : 'Impossibile salvare lo stato del tavolo.';
      safeWsSend(ws, { type: 'error', error: msg });
      return;
    }
    this.broadcastState(state, now);

    // If a player left in lobby and is no longer seated, close their sockets so they cannot eavesdrop
    if (parsed.action.type === 'leave_room' && !state.players.some((p) => p.uid === meta.uid)) {
      const leftSockets = typeof this.ctx?.getWebSockets === 'function' ? this.ctx.getWebSockets(meta.uid) : [ws];
      for (const ls of leftSockets) {
        safeWsClose(ls, 4003, 'Left room');
      }
      return;
    }

    // If a player was kicked in lobby, close their sockets cleanly
    if (parsed.action.type === 'kick_player' && parsed.action.targetUid) {
      const kickedSockets = this.ctx.getWebSockets(parsed.action.targetUid);
      for (const ks of kickedSockets) {
        safeWsSend(ks, { type: 'kicked', error: 'Sei stato rimosso dalla lobby dall’host.' });
        safeWsClose(ks, 4001, 'Kicked by host');
      }
    }
  }

  handleSocketDisconnect(ws, nowMs = Date.now()) {
    const meta = typeof ws.deserializeAttachment === 'function' ? ws.deserializeAttachment() : null;
    if (!meta?.uid) return;
    const remainingForUid =
      typeof this.ctx?.getWebSockets === 'function'
        ? this.ctx.getWebSockets(meta.uid).filter((s) => s !== ws)
        : [];
    if (remainingForUid.length === 0) {
      const state = this.loadState();
      if (state && setArenaPlayerConnection(state, meta.uid, false, nowMs)) {
        try {
          this.saveState(state, nowMs);
          this.broadcastState(state, nowMs);
        } catch {
          this.cachedState = null;
        }
      }
    }
  }

  async webSocketClose(ws, code, reason) {
    const now = Date.now();
    safeWsClose(ws, code, reason);
    this.handleSocketDisconnect(ws, now);
  }

  async webSocketError(ws) {
    const now = Date.now();
    safeWsClose(ws, 1011, 'WebSocket error');
    this.handleSocketDisconnect(ws, now);
  }

  async alarm() {
    if (!this.hasRoomSchema()) return;
    const now = Date.now();
    this.lastAlarmTargetMs = 0;
    this.ctx.storage.sql.exec('DELETE FROM ws_tickets WHERE expires_at <= ?', now);
    const activeSockets = typeof this.ctx?.getWebSockets === 'function' ? this.ctx.getWebSockets() : [];
    const state = this.loadState();
    const lastUpdated = state?.updatedAt || 0;
    const isExpired = !state || now - lastUpdated >= ROOM_IDLE_TTL_MS;
    if (isExpired) {
      // Enforce absolute 6-hour inactivity TTL even if abandoned idle tabs remain connected (GDPR minimization)
      for (const ws of activeSockets) {
        safeWsSend(ws, { type: 'expired', error: 'Stanza scaduta per inattività.' });
        safeWsClose(ws, 4000, 'Room expired');
      }
      this.cachedState = null;
      this.schemaInitialized = false;
      if (typeof this.ctx?.storage?.deleteAll === 'function') {
        await this.ctx.storage.deleteAll();
      }
      return;
    }
    if (typeof this.ctx?.storage?.setAlarm === 'function') {
      const nextTarget = Math.max(now + 60_000, lastUpdated + ROOM_IDLE_TTL_MS);
      this.lastAlarmTargetMs = nextTarget;
      // Do NOT swallow errors here so Cloudflare automatic alarm retry protects against transient storage errors
      await this.ctx.storage.setAlarm(nextTarget);
    }
  }
}

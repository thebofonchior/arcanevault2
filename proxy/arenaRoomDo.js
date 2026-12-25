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
const WS_TEXT_ENCODER = new TextEncoder();

function safeWsSend(ws, payload) {
  try {
    ws.send(JSON.stringify(payload));
  } catch {
    // Ignore closed/broken socket
  }
}

function generateOpaqueTicket() {
  const bytes = new Uint8Array(24);
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256);
  }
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

  saveState(state, nowMs = Date.now()) {
    this.ensureSchema();
    const json = JSON.stringify(state);
    this.ctx.storage.sql.exec(
      'INSERT INTO room_state (id, state_json, updated_at) VALUES (1, ?, ?) ON CONFLICT(id) DO UPDATE SET state_json = excluded.state_json, updated_at = excluded.updated_at',
      json,
      nowMs
    );
    this.cachedState = state;
    this.scheduleCleanupAlarm(nowMs);
  }

  scheduleCleanupAlarm(nowMs = Date.now(), force = false) {
    if (typeof this.ctx?.storage?.setAlarm !== 'function') return;
    const target = nowMs + ROOM_IDLE_TTL_MS;
    if (!force && this.lastAlarmTargetMs > nowMs && target - this.lastAlarmTargetMs < ALARM_THROTTLE_MS) {
      return;
    }
    this.lastAlarmTargetMs = target;
    try {
      const p = Promise.resolve(this.ctx.storage.setAlarm(target)).catch(() => {
        this.lastAlarmTargetMs = 0;
      });
      if (typeof this.ctx?.waitUntil === 'function') this.ctx.waitUntil(p);
    } catch {
      this.lastAlarmTargetMs = 0;
    }
  }

  mintTicket(uid, name, nowMs = Date.now()) {
    this.ensureSchema();
    // Prune expired tickets first
    this.ctx.storage.sql.exec('DELETE FROM ws_tickets WHERE expires_at <= ?', nowMs);
    const ticket = generateOpaqueTicket();
    this.ctx.storage.sql.exec(
      'INSERT INTO ws_tickets (ticket, uid, name, expires_at) VALUES (?, ?, ?, ?)',
      ticket,
      String(uid).slice(0, 128),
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
    const sockets = this.ctx.getWebSockets();
    for (const ws of sockets) {
      try {
        const meta = typeof ws.deserializeAttachment === 'function' ? ws.deserializeAttachment() : null;
        const viewerUid = meta?.uid;
        if (!viewerUid) continue;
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
    this.saveState(state, now);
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
        headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
      });
    }

    const url = new URL(request.url);
    const ticket = url.searchParams.get('ticket') || '';
    const now = Date.now();
    const auth = this.consumeTicket(ticket, now);
    if (!auth) {
      return new Response(JSON.stringify({ error: 'Ticket WebSocket non valido o scaduto.' }), {
        status: 401,
        headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
      });
    }

    const state = this.loadState();
    if (!state) {
      return new Response(JSON.stringify({ error: 'Stanza non trovata.' }), {
        status: 404,
        headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
      });
    }
    const isSeated = state.players.some((p) => p.uid === auth.uid);
    if (!isSeated) {
      return new Response(JSON.stringify({ error: 'Non sei seduto a questo tavolo.' }), {
        status: 403,
        headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
      });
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
      try {
        ws.close(1008, 'Unauthenticated socket');
      } catch {
        // ignore
      }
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

    // Hibernation-safe sliding burst rate limiter stored on WebSocket attachment (80 msgs / 10s)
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

    const res = applyArenaAction(state, meta.uid, parsed.action, now);
    if (!res.ok) {
      safeWsSend(ws, { type: 'error', error: res.error || 'Azione rifiutata.' });
      return;
    }

    this.saveState(state, now);
    this.broadcastState(state, now);

    // If a player was kicked in lobby, close their sockets cleanly
    if (parsed.action.type === 'kick_player' && parsed.action.targetUid) {
      const kickedSockets = this.ctx.getWebSockets(parsed.action.targetUid);
      for (const ks of kickedSockets) {
        safeWsSend(ks, { type: 'kicked', error: 'Sei stato rimosso dalla lobby dall’host.' });
        try {
          ks.close(4001, 'Kicked by host');
        } catch {
          // ignore
        }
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
        this.saveState(state, nowMs);
        this.broadcastState(state, nowMs);
      }
    }
  }

  async webSocketClose(ws, code, reason) {
    const now = Date.now();
    try {
      ws.close(code || 1000, reason || 'Closed');
    } catch {
      // ignore
    }
    this.handleSocketDisconnect(ws, now);
  }

  async webSocketError(ws) {
    const now = Date.now();
    try {
      ws.close(1011, 'WebSocket error');
    } catch {
      // ignore
    }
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
    if (activeSockets.length === 0 && (!state || now - lastUpdated >= ROOM_IDLE_TTL_MS)) {
      this.cachedState = null;
      this.schemaInitialized = false;
      if (typeof this.ctx?.storage?.deleteAll === 'function') {
        await this.ctx.storage.deleteAll();
      }
      return;
    }
    this.scheduleCleanupAlarm(now, true);
  }
}

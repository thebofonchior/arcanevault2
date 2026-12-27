import { auth, getAppCheckTokenBestEffort } from './firebase';
import { normalizeArenaRoomCode } from './arenaEngine';
import type { ArenaActionPayload, ArenaDeckInput, ArenaProjectedState } from '../types/arena';
import type { DeckFormat } from '../types/mtg';

export interface ArenaRoomSummary {
  roomCode: string;
  status: 'lobby' | 'playing' | 'finished';
  format: DeckFormat;
  startingLife: number;
  maxPlayers: number;
  playersCount: number;
  hostName: string;
  alreadySeated: boolean;
  playerNames: string[];
}

export interface ArenaTicketResponse {
  ok: true;
  roomCode: string;
  wsTicket: string;
  reconnected?: boolean;
  state: ArenaProjectedState;
}

function getArenaBaseOrigin(): string {
  const customBase = (import.meta.env.VITE_AI_PROXY_URL || '').trim();
  if (customBase) {
    try {
      return new URL(customBase).origin;
    } catch {
      // fall back to same origin
    }
  }
  if (typeof window !== 'undefined' && window.location?.origin) {
    return window.location.origin;
  }
  return '';
}

function buildArenaWsUrl(roomCode: string, ticket: string): string {
  const origin = getArenaBaseOrigin();
  const parsed = new URL(origin || 'https://arcanevault2.arcanevault-app.workers.dev');
  const proto = parsed.protocol === 'http:' ? 'ws:' : 'wss:';
  return `${proto}//${parsed.host}/api/arena/rooms/${encodeURIComponent(
    normalizeArenaRoomCode(roomCode)
  )}/ws?ticket=${encodeURIComponent(ticket)}`;
}

async function buildAuthHeaders(): Promise<Record<string, string>> {
  const user = auth.currentUser;
  if (!user) {
    throw new Error('Devi accedere con un account verificato per giocare online.');
  }
  const idToken = await user.getIdToken();
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Accept: 'application/json',
    Authorization: `Bearer ${idToken}`,
  };
  const appCheck = await getAppCheckTokenBestEffort(false);
  if (appCheck) {
    headers['X-Firebase-AppCheck'] = appCheck;
  }
  return headers;
}

class ArenaApiError extends Error {
  status: number;
  code: string;
  constructor(message: string, status: number, code: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

async function parseApiJson<T>(res: Response): Promise<T> {
  let json: Record<string, unknown> | null = null;
  try {
    json = (await res.json()) as Record<string, unknown>;
  } catch {
    json = null;
  }
  if (!res.ok) {
    const code = typeof json?.error === 'string' ? json.error : `HTTP_${res.status}`;
    const msg =
      (typeof json?.message === 'string' && json.message) ||
      (typeof json?.error === 'string' && json.error) ||
      `Errore server Arena (HTTP ${res.status}).`;
    throw new ArenaApiError(msg, res.status, code);
  }
  return json as T;
}

export async function createArenaOnlineRoom(params: {
  hostName: string;
  format: DeckFormat;
  startingLife?: number;
  maxPlayers?: number;
  cmdDamageReducesLife?: boolean;
  hostDeck?: ArenaDeckInput | null;
}): Promise<ArenaTicketResponse> {
  const headers = await buildAuthHeaders();
  const base = getArenaBaseOrigin();
  const res = await fetch(`${base}/api/arena/rooms`, {
    method: 'POST',
    headers,
    body: JSON.stringify(params),
  });
  return parseApiJson<ArenaTicketResponse>(res);
}

export async function requestArenaJoinTicket(params: {
  roomCode: string;
  name: string;
  deck?: ArenaDeckInput | null;
  signal?: AbortSignal;
}): Promise<ArenaTicketResponse> {
  const headers = await buildAuthHeaders();
  const base = getArenaBaseOrigin();
  const code = normalizeArenaRoomCode(params.roomCode);
  const res = await fetch(`${base}/api/arena/rooms/${encodeURIComponent(code)}/ticket`, {
    method: 'POST',
    headers,
    signal: params.signal,
    body: JSON.stringify({
      name: params.name,
      deck: params.deck || null,
    }),
  });
  return parseApiJson<ArenaTicketResponse>(res);
}

export async function fetchArenaRoomInfo(roomCode: string): Promise<ArenaRoomSummary> {
  const headers = await buildAuthHeaders();
  const base = getArenaBaseOrigin();
  const code = normalizeArenaRoomCode(roomCode);
  const res = await fetch(`${base}/api/arena/rooms/${encodeURIComponent(code)}/info`, {
    method: 'GET',
    headers,
  });
  const data = await parseApiJson<{ ok: boolean; summary: ArenaRoomSummary }>(res);
  return data.summary;
}

export interface ArenaSocketCallbacks {
  onState: (state: ArenaProjectedState) => void;
  onError: (message: string) => void;
  onStatusChange: (status: 'connecting' | 'connected' | 'reconnecting' | 'disconnected') => void;
  onKicked?: (message: string) => void;
}

/**
 * Managed WebSocket connection to an `ArenaRoom` Durable Object with:
 * - Single-use ticket bootstrap & automatic ticket refresh on reconnect
 * - Exponential backoff reconnection (up to 8 attempts)
 * - 25-second keepalive heartbeat
 */
export class ArenaRoomSocket {
  private roomCode: string;
  private displayName: string;
  private callbacks: ArenaSocketCallbacks;
  private ws: WebSocket | null = null;
  private closedByUser = false;
  private reconnectAttempts = 0;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  private reconnectAbort: AbortController | null = null;
  private onlineHandler: (() => void) | null = null;
  private pendingQueue: ArenaActionPayload[] = [];

  constructor(roomCode: string, displayName: string, callbacks: ArenaSocketCallbacks) {
    this.roomCode = normalizeArenaRoomCode(roomCode);
    this.displayName = displayName;
    this.callbacks = callbacks;
  }

  connectWithTicket(ticket: string): void {
    this.closedByUser = false;
    this.clearTimers();
    this.detachOnlineListener();
    // Always close any prior socket before opening a new connection
    if (this.ws) {
      const prev = this.ws;
      this.ws = null;
      try {
        prev.close(1000, 'Reconnecting');
      } catch {
        // ignore
      }
    }
    const isReconnect = this.reconnectAttempts > 0;
    this.callbacks.onStatusChange(isReconnect ? 'reconnecting' : 'connecting');

    const url = buildArenaWsUrl(this.roomCode, ticket);
    let socket: WebSocket;
    try {
      socket = new WebSocket(url);
    } catch {
      this.callbacks.onError('Impossibile aprire la connessione WebSocket.');
      this.scheduleReconnect();
      return;
    }

    this.ws = socket;

    socket.onopen = () => {
      if (this.ws !== socket || this.closedByUser) return;
      this.reconnectAttempts = 0;
      this.callbacks.onStatusChange('connected');
      this.startHeartbeat();
      // Only flush safe non-mutating actions on reconnect (never replay stale pass_turn/combat actions onto a changed turn!)
      const SAFE_REPLAY_TYPES = new Set(['send_chat', 'ping_target', 'leave_room']);
      const queued = this.pendingQueue.splice(0);
      for (const action of queued) {
        if (!isReconnect || SAFE_REPLAY_TYPES.has(action.type)) {
          this.sendAction(action);
        }
      }
    };

    socket.onmessage = (event) => {
      if (this.ws !== socket || this.closedByUser) return;
      try {
        const msg = JSON.parse(String(event.data || '{}')) as {
          type?: string;
          state?: ArenaProjectedState;
          error?: string;
        };
        if (msg.type === 'state' && msg.state) {
          this.callbacks.onState(msg.state);
        } else if (msg.type === 'error' && msg.error) {
          this.callbacks.onError(msg.error);
        } else if (msg.type === 'kicked') {
          this.closedByUser = true;
          this.callbacks.onKicked?.(msg.error || 'Sei stato rimosso dalla lobby.');
          this.close();
        }
      } catch {
        // ignore malformed frames
      }
    };

    socket.onerror = () => {
      // onclose handles reconnect flow cleanly
    };

    socket.onclose = (ev) => {
      if (this.ws !== socket) return;
      this.stopHeartbeat();
      this.ws = null;
      if (this.closedByUser || ev.code === 4001 || ev.code === 4003) {
        this.callbacks.onStatusChange('disconnected');
        return;
      }
      this.scheduleReconnect();
    };
  }

  sendAction(action: ArenaActionPayload): boolean {
    if (this.closedByUser) return false;
    const isSafeQueueable =
      action.type === 'send_chat' || action.type === 'ping_target' || action.type === 'leave_room';
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      try {
        this.ws.send(JSON.stringify({ type: 'action', action }));
        return true;
      } catch {
        if (isSafeQueueable && this.pendingQueue.length < 20) {
          this.pendingQueue.push(action);
          return true;
        }
        return false;
      }
    }
    // Queue only safe actions while disconnected (drop gameplay mutations that can become stale)
    if (isSafeQueueable && this.pendingQueue.length < 20) {
      this.pendingQueue.push(action);
      return true;
    }
    return false;
  }

  close(): void {
    this.closedByUser = true;
    this.clearTimers();
    this.detachOnlineListener();
    this.pendingQueue = [];
    if (this.ws) {
      const sock = this.ws;
      this.ws = null;
      try {
        sock.close(1000, 'Client left room');
      } catch {
        // ignore
      }
    }
    this.callbacks.onStatusChange('disconnected');
  }

  private startHeartbeat(): void {
    this.stopHeartbeat();
    this.heartbeatTimer = setInterval(() => {
      if (this.ws && this.ws.readyState === WebSocket.OPEN) {
        try {
          this.ws.send(JSON.stringify({ type: 'ping' }));
        } catch {
          // ignore
        }
      }
    }, 25_000);
  }

  private stopHeartbeat(): void {
    if (this.heartbeatTimer !== null) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
  }

  private clearTimers(): void {
    this.stopHeartbeat();
    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.reconnectAbort) {
      this.reconnectAbort.abort();
      this.reconnectAbort = null;
    }
  }

  private detachOnlineListener(): void {
    if (this.onlineHandler && typeof window !== 'undefined') {
      window.removeEventListener('online', this.onlineHandler);
      this.onlineHandler = null;
    }
  }

  private attachOnlineRecovery(): void {
    if (typeof window === 'undefined' || this.onlineHandler || this.closedByUser) return;
    this.onlineHandler = () => {
      this.detachOnlineListener();
      if (this.closedByUser || this.ws) return;
      this.reconnectAttempts = 0;
      this.scheduleReconnect();
    };
    window.addEventListener('online', this.onlineHandler, { once: true });
  }

  private scheduleReconnect(): void {
    if (this.closedByUser) return;
    if (this.reconnectAttempts >= 8) {
      this.callbacks.onStatusChange('disconnected');
      this.callbacks.onError('Connessione persa. Ricarica o rientra nella stanza con il codice.');
      this.attachOnlineRecovery();
      return;
    }
    this.reconnectAttempts += 1;
    this.callbacks.onStatusChange('reconnecting');
    const delayMs = Math.min(12_000, 900 * Math.pow(1.6, this.reconnectAttempts - 1));
    this.reconnectTimer = setTimeout(async () => {
      if (this.closedByUser) return;
      const ctrl = new AbortController();
      this.reconnectAbort = ctrl;
      const timeoutId = setTimeout(() => ctrl.abort(), 12_000);
      try {
        const ticketRes = await requestArenaJoinTicket({
          roomCode: this.roomCode,
          name: this.displayName,
          signal: ctrl.signal,
        });
        if (this.closedByUser) return;
        this.callbacks.onState(ticketRes.state);
        this.connectWithTicket(ticketRes.wsTicket);
      } catch (err) {
        if (this.closedByUser) return;
        const status = err instanceof ArenaApiError ? err.status : 0;
        const code = err instanceof ArenaApiError ? err.code : '';
        const msg = err instanceof Error ? err.message : 'Riconnessione fallita.';
        const isPermanent =
          status === 403 ||
          status === 404 ||
          status === 409 ||
          code === 'JOIN_REJECTED' ||
          code === 'ROOM_NOT_FOUND' ||
          msg.toLowerCase().includes('non trovata') ||
          msg.toLowerCase().includes('scaduta');
        if (isPermanent) {
          this.closedByUser = true;
          this.callbacks.onStatusChange('disconnected');
          this.callbacks.onError(msg);
          return;
        }
        this.scheduleReconnect();
      } finally {
        clearTimeout(timeoutId);
        if (this.reconnectAbort === ctrl) this.reconnectAbort = null;
      }
    }, delayMs);
  }
}

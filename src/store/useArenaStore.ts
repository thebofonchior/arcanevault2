import { create } from 'zustand';
import { waitForFirestoreReady } from '../lib/firebase';
import { normalizeArenaRoomCode } from '../lib/arenaRoomCode';
import type { ArenaInternalState } from '../lib/arenaEngine';
import type { ArenaRoomSocket } from '../lib/arenaClient';
import {
  respondToArenaInvite,
  sendArenaChallengeInvite,
  subscribeIncomingArenaInvites,
  subscribeOutgoingArenaInvites,
} from '../lib/arenaInvitesService';
import type {
  ArenaActionPayload,
  ArenaInviteRecord,
  ArenaProjectedState,
  DeckRecordForArena,
} from '../types/arena';
import type { DeckFormat } from '../types/mtg';

export type ArenaConnectionStatus =
  | 'idle'
  | 'solo'
  | 'connecting'
  | 'connected'
  | 'reconnecting'
  | 'disconnected';

interface ArenaStoreState {
  // Live Firestore friend challenge invites
  invitesListeningUid: string | null;
  incomingInvites: ArenaInviteRecord[];
  outgoingInvites: ArenaInviteRecord[];
  dismissedBannerIds: string[];
  _invitesUnsub: (() => void) | null;

  // Active Arena room state (online WebSocket OR local Solo practice)
  mode: 'idle' | 'online' | 'solo';
  roomCode: string | null;
  connectionStatus: ArenaConnectionStatus;
  roomState: ArenaProjectedState | null;
  lastError: string | null;
  busy: boolean;

  // Invite lifecycle
  startInvitesListening: (uid: string) => void;
  stopInvitesListening: () => void;
  dismissInviteBanner: (inviteId: string) => void;
  sendChallengeInvite: (params: {
    roomCode: string;
    hostUid: string;
    hostName: string;
    recipientUid: string;
    recipientName: string;
    format: DeckFormat;
    maxPlayers: number;
    hostDeckName?: string;
  }) => Promise<ArenaInviteRecord>;
  acceptInvite: (inviteId: string) => Promise<void>;
  declineInvite: (inviteId: string) => Promise<void>;
  cancelInvite: (inviteId: string) => Promise<void>;

  // Room lifecycle
  createOnlineMatch: (params: {
    hostName: string;
    format: DeckFormat;
    startingLife?: number;
    maxPlayers?: number;
    cmdDamageReducesLife?: boolean;
    deck?: DeckRecordForArena | null;
  }) => Promise<string>;
  joinOnlineMatch: (params: {
    roomCode: string;
    displayName: string;
    deck?: DeckRecordForArena | null;
  }) => Promise<string>;
  startSoloPractice: (params: {
    hostUid: string;
    hostName: string;
    format: DeckFormat;
    startingLife?: number;
    deck: DeckRecordForArena;
    withDummyOpponent?: boolean;
  }) => Promise<string>;
  dispatchAction: (action: ArenaActionPayload) => { ok: boolean; error?: string };
  leaveRoom: (sendLeaveAction?: boolean) => void;
  clearError: () => void;
  reset: () => void;
}

type ArenaEngineModule = typeof import('../lib/arenaEngine');

let invitesSessionGen = 0;
let pendingInvitesAttachGen: number | null = null;
let roomReqGen = 0;
let activeSocket: ArenaRoomSocket | null = null;
let soloEngineState: ArenaInternalState | null = null;
let soloEngineMod: ArenaEngineModule | null = null;
let soloViewerUid = 'solo_host';

function teardownActiveRoom(gracefulSocket?: ArenaRoomSocket | null): void {
  roomReqGen++;
  const sockToClose = gracefulSocket ?? activeSocket;
  if (activeSocket === sockToClose) {
    activeSocket = null;
  }
  if (sockToClose) {
    sockToClose.close();
  }
  soloEngineState = null;
}

export const useArenaStore = create<ArenaStoreState>((set, get) => ({
  invitesListeningUid: null,
  incomingInvites: [],
  outgoingInvites: [],
  dismissedBannerIds: [],
  _invitesUnsub: null,

  mode: 'idle',
  roomCode: null,
  connectionStatus: 'idle',
  roomState: null,
  lastError: null,
  busy: false,

  startInvitesListening: (uid) => {
    const cur = get();
    if (
      cur.invitesListeningUid === uid &&
      (cur._invitesUnsub || pendingInvitesAttachGen === invitesSessionGen)
    ) {
      return;
    }
    cur._invitesUnsub?.();
    const gen = ++invitesSessionGen;
    pendingInvitesAttachGen = gen;
    set({
      invitesListeningUid: uid,
      incomingInvites: [],
      outgoingInvites: [],
      _invitesUnsub: null,
    });

    void waitForFirestoreReady().finally(() => {
      if (pendingInvitesAttachGen === gen) pendingInvitesAttachGen = null;
      if (invitesSessionGen !== gen || get().invitesListeningUid !== uid) return;
      const unsubIn = subscribeIncomingArenaInvites(
        uid,
        (incomingInvites) => {
          if (invitesSessionGen !== gen || get().invitesListeningUid !== uid) return;
          set({ incomingInvites });
        },
        (err) => {
          if (invitesSessionGen !== gen) return;
          console.warn('[ArcaneVault ArenaInvites] incoming listener error:', err?.message);
        }
      );
      const unsubOut = subscribeOutgoingArenaInvites(
        uid,
        (outgoingInvites) => {
          if (invitesSessionGen !== gen || get().invitesListeningUid !== uid) return;
          set({ outgoingInvites });
        },
        (err) => {
          if (invitesSessionGen !== gen) return;
          console.warn('[ArcaneVault ArenaInvites] outgoing listener error:', err?.message);
        }
      );
      set({
        _invitesUnsub: () => {
          unsubIn();
          unsubOut();
        },
      });
    });
  },

  stopInvitesListening: () => {
    invitesSessionGen++;
    pendingInvitesAttachGen = null;
    const prev = get()._invitesUnsub;
    if (prev) prev();
    set({
      invitesListeningUid: null,
      incomingInvites: [],
      outgoingInvites: [],
      dismissedBannerIds: [],
      _invitesUnsub: null,
    });
  },

  dismissInviteBanner: (inviteId) => {
    set((s) => ({
      dismissedBannerIds: s.dismissedBannerIds.includes(inviteId)
        ? s.dismissedBannerIds
        : [...s.dismissedBannerIds.slice(-30), inviteId],
    }));
  },

  sendChallengeInvite: async (params) => {
    const gen = invitesSessionGen;
    const created = await sendArenaChallengeInvite(params);
    if (invitesSessionGen !== gen) return created;
    set((s) => ({
      outgoingInvites: [created, ...s.outgoingInvites.filter((x) => x.id !== created.id)].slice(0, 25),
    }));
    return created;
  },

  acceptInvite: async (inviteId) => {
    const gen = invitesSessionGen;
    await respondToArenaInvite(inviteId, 'accepted');
    if (invitesSessionGen !== gen) return;
    set((s) => ({
      incomingInvites: s.incomingInvites.filter((i) => i.id !== inviteId),
    }));
  },

  declineInvite: async (inviteId) => {
    const gen = invitesSessionGen;
    await respondToArenaInvite(inviteId, 'declined');
    if (invitesSessionGen !== gen) return;
    set((s) => ({
      incomingInvites: s.incomingInvites.filter((i) => i.id !== inviteId),
    }));
  },

  cancelInvite: async (inviteId) => {
    const gen = invitesSessionGen;
    await respondToArenaInvite(inviteId, 'cancelled');
    if (invitesSessionGen !== gen) return;
    set((s) => ({
      outgoingInvites: s.outgoingInvites.map((i) =>
        i.id === inviteId ? { ...i, status: 'cancelled' } : i
      ),
    }));
  },

  createOnlineMatch: async ({ hostName, format, startingLife, maxPlayers, cmdDamageReducesLife, deck }) => {
    teardownActiveRoom();
    const reqGen = ++roomReqGen;
    set({ busy: true, lastError: null, connectionStatus: 'connecting' });
    try {
      const [{ convertDeckRecordToArenaDeck }, { ArenaRoomSocket: SocketCtor, createArenaOnlineRoom }] =
        await Promise.all([import('../lib/arenaEngine'), import('../lib/arenaClient')]);
      if (roomReqGen !== reqGen) return '';
      const hostDeck = deck ? convertDeckRecordToArenaDeck(deck) : null;
      const res = await createArenaOnlineRoom({
        hostName,
        format,
        startingLife,
        maxPlayers,
        cmdDamageReducesLife,
        hostDeck,
      });
      if (roomReqGen !== reqGen) return res.roomCode;

      const socket = new SocketCtor(res.roomCode, hostName, {
        onState: (nextState) => {
          if (activeSocket !== socket) return;
          set((st) => {
            if (
              st.roomState &&
              st.roomState.roomCode === nextState.roomCode &&
              typeof nextState.revision === 'number' &&
              typeof st.roomState.revision === 'number' &&
              nextState.revision < st.roomState.revision
            ) {
              return st;
            }
            const roomChanged = st.roomState?.roomCode !== nextState.roomCode;
            return {
              roomState: nextState,
              ...(roomChanged ? { lastError: null } : {}),
            };
          });
        },
        onError: (message) => {
          if (activeSocket !== socket) return;
          set({ lastError: message });
        },
        onStatusChange: (status) => {
          if (activeSocket !== socket) return;
          set({ connectionStatus: status });
        },
        onKicked: (message) => {
          if (activeSocket !== socket) return;
          teardownActiveRoom(socket);
          set({
            mode: 'idle',
            roomCode: null,
            roomState: null,
            connectionStatus: 'idle',
            lastError: message,
          });
        },
      });
      activeSocket = socket;
      set({
        mode: 'online',
        roomCode: res.roomCode,
        roomState: res.state,
        busy: false,
        lastError: null,
      });
      socket.connectWithTicket(res.wsTicket);
      return res.roomCode;
    } catch (err) {
      if (roomReqGen !== reqGen) throw err;
      const msg = err instanceof Error ? err.message : 'Impossibile creare la stanza Arena.';
      set({
        mode: 'idle',
        roomCode: null,
        roomState: null,
        connectionStatus: 'idle',
        busy: false,
        lastError: msg,
      });
      throw err;
    }
  },

  joinOnlineMatch: async ({ roomCode, displayName, deck }) => {
    const normCode = normalizeArenaRoomCode(roomCode);
    teardownActiveRoom();
    const reqGen = ++roomReqGen;
    set({ busy: true, lastError: null, connectionStatus: 'connecting' });
    try {
      const [{ convertDeckRecordToArenaDeck }, { ArenaRoomSocket: SocketCtor, requestArenaJoinTicket }] =
        await Promise.all([import('../lib/arenaEngine'), import('../lib/arenaClient')]);
      if (roomReqGen !== reqGen) return normCode;
      const arenaDeck = deck ? convertDeckRecordToArenaDeck(deck) : null;
      const res = await requestArenaJoinTicket({
        roomCode: normCode,
        name: displayName,
        deck: arenaDeck,
      });
      if (roomReqGen !== reqGen) return res.roomCode;

      const socket = new SocketCtor(res.roomCode, displayName, {
        onState: (nextState) => {
          if (activeSocket !== socket) return;
          set((st) => {
            if (
              st.roomState &&
              st.roomState.roomCode === nextState.roomCode &&
              typeof nextState.revision === 'number' &&
              typeof st.roomState.revision === 'number' &&
              nextState.revision < st.roomState.revision
            ) {
              return st;
            }
            const roomChanged = st.roomState?.roomCode !== nextState.roomCode;
            return {
              roomState: nextState,
              ...(roomChanged ? { lastError: null } : {}),
            };
          });
        },
        onError: (message) => {
          if (activeSocket !== socket) return;
          set({ lastError: message });
        },
        onStatusChange: (status) => {
          if (activeSocket !== socket) return;
          set({ connectionStatus: status });
        },
        onKicked: (message) => {
          if (activeSocket !== socket) return;
          teardownActiveRoom(socket);
          set({
            mode: 'idle',
            roomCode: null,
            roomState: null,
            connectionStatus: 'idle',
            lastError: message,
          });
        },
      });
      activeSocket = socket;
      set({
        mode: 'online',
        roomCode: res.roomCode,
        roomState: res.state,
        busy: false,
        lastError: null,
      });
      socket.connectWithTicket(res.wsTicket);
      return res.roomCode;
    } catch (err) {
      if (roomReqGen !== reqGen) throw err;
      const msg = err instanceof Error ? err.message : 'Impossibile entrare nella stanza Arena.';
      set({
        mode: 'idle',
        roomCode: null,
        roomState: null,
        connectionStatus: 'idle',
        busy: false,
        lastError: msg,
      });
      throw err;
    }
  },

  startSoloPractice: async ({ hostUid, hostName, format, startingLife, deck, withDummyOpponent = true }) => {
    teardownActiveRoom();
    const reqGen = ++roomReqGen;
    set({ busy: true, lastError: null });
    const engine = soloEngineMod || (await import('../lib/arenaEngine'));
    soloEngineMod = engine;
    if (roomReqGen !== reqGen) return '';
    const uid = hostUid || 'solo_host';
    soloViewerUid = uid;
    const arenaDeck = engine.convertDeckRecordToArenaDeck(deck);
    const now = Date.now();
    const internal = engine.createArenaRoomState(
      {
        format,
        startingLife,
        maxPlayers: 4,
        hostUid: uid,
        hostName: hostName || 'Giocatore',
        hostDeck: arenaDeck,
        soloMode: true,
      },
      now
    );
    if (withDummyOpponent) {
      engine.applyArenaAction(internal, uid, { type: 'add_dummy_opponent', name: 'Avversario Allenamento' }, now);
    }
    engine.applyArenaAction(internal, uid, { type: 'start_game' }, now);
    soloEngineState = internal;
    const projected = engine.projectArenaStateForViewer(internal, uid, now);
    set({
      mode: 'solo',
      roomCode: projected.roomCode,
      connectionStatus: 'solo',
      roomState: projected,
      busy: false,
      lastError: null,
    });
    return projected.roomCode;
  },

  dispatchAction: (action) => {
    const cur = get();
    if (cur.mode === 'solo' && soloEngineState && soloEngineMod) {
      const now = Date.now();
      const res = soloEngineMod.applyArenaAction(soloEngineState, soloViewerUid, action, now);
      if (!res.ok) {
        set({ lastError: res.error || 'Azione non valida.' });
        return res;
      }
      set({
        roomState: soloEngineMod.projectArenaStateForViewer(soloEngineState, soloViewerUid, now),
        lastError: null,
      });
      return { ok: true };
    }
    if (cur.mode === 'online' && activeSocket) {
      const sent = activeSocket.sendAction(action);
      if (!sent) {
        const err = 'Connessione persa: attendi la riconnessione prima di eseguire azioni.';
        set({ lastError: err });
        return { ok: false, error: err };
      }
      if (cur.lastError) {
        set({ lastError: null });
      }
      return { ok: true };
    }
    return { ok: false, error: 'Nessuna stanza attiva.' };
  },

  leaveRoom: (sendLeaveAction = true) => {
    const cur = get();
    const sock = activeSocket;
    roomReqGen++;
    activeSocket = null;
    soloEngineState = null;
    if (sendLeaveAction && cur.mode === 'online' && sock) {
      sock.sendAction({ type: 'leave_room' });
      // Allow the leave_room WS frame to flush before sending the Close frame
      setTimeout(() => sock.close(), 60);
    } else if (sock) {
      sock.close();
    }
    set({
      mode: 'idle',
      roomCode: null,
      connectionStatus: 'idle',
      roomState: null,
      busy: false,
      lastError: null,
    });
  },

  clearError: () => set({ lastError: null }),

  reset: () => {
    get().stopInvitesListening();
    teardownActiveRoom();
    set({
      mode: 'idle',
      roomCode: null,
      connectionStatus: 'idle',
      roomState: null,
      busy: false,
      lastError: null,
    });
  },
}));

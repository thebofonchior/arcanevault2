import { create } from 'zustand';
import { waitForFirestoreReady } from '../lib/firebase';
import {
  applyArenaAction,
  convertDeckRecordToArenaDeck,
  createArenaRoomState,
  normalizeArenaRoomCode,
  projectArenaStateForViewer,
  type ArenaInternalState,
} from '../lib/arenaEngine';
import {
  ArenaRoomSocket,
  createArenaOnlineRoom,
  requestArenaJoinTicket,
} from '../lib/arenaClient';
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
  }) => string;
  dispatchAction: (action: ArenaActionPayload) => { ok: boolean; error?: string };
  leaveRoom: (sendLeaveAction?: boolean) => void;
  clearError: () => void;
  reset: () => void;
}

let invitesSessionGen = 0;
let activeSocket: ArenaRoomSocket | null = null;
let soloEngineState: ArenaInternalState | null = null;
let soloViewerUid = 'solo_host';

function teardownActiveRoom(): void {
  if (activeSocket) {
    activeSocket.close();
    activeSocket = null;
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
    if (cur.invitesListeningUid === uid && cur._invitesUnsub) return;
    cur._invitesUnsub?.();
    const gen = ++invitesSessionGen;
    set({
      invitesListeningUid: uid,
      incomingInvites: [],
      outgoingInvites: [],
      _invitesUnsub: null,
    });

    void waitForFirestoreReady().finally(() => {
      if (invitesSessionGen !== gen || get().invitesListeningUid !== uid) return;
      const unsubIn = subscribeIncomingArenaInvites(
        uid,
        (incomingInvites) => {
          if (invitesSessionGen !== gen || get().invitesListeningUid !== uid) return;
          set({ incomingInvites });
        },
        () => {}
      );
      const unsubOut = subscribeOutgoingArenaInvites(
        uid,
        (outgoingInvites) => {
          if (invitesSessionGen !== gen || get().invitesListeningUid !== uid) return;
          set({ outgoingInvites });
        },
        () => {}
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
    const created = await sendArenaChallengeInvite(params);
    set((s) => ({
      outgoingInvites: [created, ...s.outgoingInvites.filter((x) => x.id !== created.id)].slice(0, 25),
    }));
    return created;
  },

  acceptInvite: async (inviteId) => {
    await respondToArenaInvite(inviteId, 'accepted');
    set((s) => ({
      incomingInvites: s.incomingInvites.filter((i) => i.id !== inviteId),
    }));
  },

  declineInvite: async (inviteId) => {
    await respondToArenaInvite(inviteId, 'declined');
    set((s) => ({
      incomingInvites: s.incomingInvites.filter((i) => i.id !== inviteId),
    }));
  },

  cancelInvite: async (inviteId) => {
    await respondToArenaInvite(inviteId, 'cancelled');
    set((s) => ({
      outgoingInvites: s.outgoingInvites.map((i) =>
        i.id === inviteId ? { ...i, status: 'cancelled' } : i
      ),
    }));
  },

  createOnlineMatch: async ({ hostName, format, startingLife, maxPlayers, cmdDamageReducesLife, deck }) => {
    teardownActiveRoom();
    set({ busy: true, lastError: null, connectionStatus: 'connecting' });
    try {
      const hostDeck = deck ? convertDeckRecordToArenaDeck(deck) : null;
      const res = await createArenaOnlineRoom({
        hostName,
        format,
        startingLife,
        maxPlayers,
        cmdDamageReducesLife,
        hostDeck,
      });

      const socket = new ArenaRoomSocket(res.roomCode, hostName, {
        onState: (nextState) => {
          set({ roomState: nextState, lastError: null });
        },
        onError: (message) => {
          set({ lastError: message });
        },
        onStatusChange: (status) => {
          set({ connectionStatus: status });
        },
        onKicked: (message) => {
          teardownActiveRoom();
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
    set({ busy: true, lastError: null, connectionStatus: 'connecting' });
    try {
      const arenaDeck = deck ? convertDeckRecordToArenaDeck(deck) : null;
      const res = await requestArenaJoinTicket({
        roomCode: normCode,
        name: displayName,
        deck: arenaDeck,
      });

      const socket = new ArenaRoomSocket(res.roomCode, displayName, {
        onState: (nextState) => {
          set({ roomState: nextState, lastError: null });
        },
        onError: (message) => {
          set({ lastError: message });
        },
        onStatusChange: (status) => {
          set({ connectionStatus: status });
        },
        onKicked: (message) => {
          teardownActiveRoom();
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

  startSoloPractice: ({ hostUid, hostName, format, startingLife, deck, withDummyOpponent = true }) => {
    teardownActiveRoom();
    const uid = hostUid || 'solo_host';
    soloViewerUid = uid;
    const arenaDeck = convertDeckRecordToArenaDeck(deck);
    const now = Date.now();
    const internal = createArenaRoomState(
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
      applyArenaAction(internal, uid, { type: 'add_dummy_opponent', name: 'Avversario Allenamento' }, now);
    }
    applyArenaAction(internal, uid, { type: 'start_game' }, now);
    soloEngineState = internal;
    const projected = projectArenaStateForViewer(internal, uid, now);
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
    if (cur.mode === 'solo' && soloEngineState) {
      const now = Date.now();
      const res = applyArenaAction(soloEngineState, soloViewerUid, action, now);
      if (!res.ok) {
        set({ lastError: res.error || 'Azione non valida.' });
        return res;
      }
      set({
        roomState: projectArenaStateForViewer(soloEngineState, soloViewerUid, now),
        lastError: null,
      });
      return { ok: true };
    }
    if (cur.mode === 'online' && activeSocket) {
      activeSocket.sendAction(action);
      return { ok: true };
    }
    return { ok: false, error: 'Nessuna stanza attiva.' };
  },

  leaveRoom: (sendLeaveAction = true) => {
    const cur = get();
    if (sendLeaveAction && cur.mode === 'online' && activeSocket) {
      activeSocket.sendAction({ type: 'leave_room' });
    }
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

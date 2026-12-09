import { create } from 'zustand';
import {
  acceptFriendRequest,
  blockFriendshipUser,
  deleteFriendshipDoc,
  ensureUserFriendProfile,
  fetchFriendBundle,
  lookupFriendCode,
  regenerateUserFriendCode,
  sendFriendRequestToTarget,
  subscribeFriendships,
  subscribeMyFriendProfile,
  syncFriendShareSnapshots,
  updateFriendPrivacySettings,
} from '../lib/friendsService';
import { getOtherFriendUid } from '../lib/tradeMatch';
import type { Album, CardRecord, DeckRecord, WishlistRecord } from '../types/mtg';
import type {
  FriendBundleData,
  FriendCodeRecord,
  FriendPrivacySettings,
  FriendProfileRecord,
  FriendshipRecord,
} from '../types/friends';

const BUNDLE_FRESH_MS = 60_000;

interface FriendsStoreState {
  listeningUid: string | null;
  myProfile: FriendProfileRecord | null;
  profileLoaded: boolean;
  profileError: string | null;
  friendships: FriendshipRecord[];
  friendshipsLoaded: boolean;
  friendBundles: Record<string, FriendBundleData>;
  loadingBundles: Record<string, boolean>;
  error: string | null;
  _unsub: (() => void) | null;

  startListening: (uid: string) => void;
  stopListening: () => void;
  ensureProfile: (uid: string, displayName: string) => Promise<FriendProfileRecord>;
  regenerateCode: (uid: string) => Promise<FriendProfileRecord>;
  lookupCode: (code: string) => Promise<FriendCodeRecord | null>;
  sendRequest: (params: {
    myUid: string;
    myDisplayName: string;
    targetUid: string;
    targetDisplayName: string;
    inviteCode?: string;
  }) => Promise<FriendshipRecord>;
  acceptRequest: (friendship: FriendshipRecord, myUid: string, myDisplayName: string) => Promise<void>;
  declineOrRemove: (pairId: string) => Promise<void>;
  blockUser: (friendship: FriendshipRecord, myUid: string) => Promise<void>;
  updatePrivacy: (params: {
    uid: string;
    displayName: string;
    patch: Partial<FriendPrivacySettings>;
    collection: CardRecord[];
    wishlist: WishlistRecord[];
    decks: DeckRecord[];
    albums: Album[];
  }) => Promise<FriendProfileRecord>;
  syncShares: (params: {
    uid: string;
    collection: CardRecord[];
    wishlist: WishlistRecord[];
    decks: DeckRecord[];
    albums: Album[];
    targets?: { tradeBinder?: boolean; wishlist?: boolean; decks?: boolean };
  }) => Promise<void>;
  loadFriendBundle: (friendUid: string, force?: boolean) => Promise<FriendBundleData | null>;
  loadAllAcceptedFriendBundles: (myUid: string, force?: boolean) => Promise<void>;
  reset: () => void;
}

let syncSharesChain: Promise<void> = Promise.resolve();

export const useFriendsStore = create<FriendsStoreState>((set, get) => ({
  listeningUid: null,
  myProfile: null,
  profileLoaded: false,
  profileError: null,
  friendships: [],
  friendshipsLoaded: false,
  friendBundles: {},
  loadingBundles: {},
  error: null,
  _unsub: null,

  startListening: (uid) => {
    const cur = get();
    if (cur.listeningUid === uid && cur._unsub) return;
    cur._unsub?.();

    const unsubFriendships = subscribeFriendships(
      uid,
      (friendships) => {
        if (get().listeningUid !== uid) return;
        set({ friendships, friendshipsLoaded: true, error: null });
      },
      (err) => {
        if (get().listeningUid !== uid) return;
        set({ friendshipsLoaded: true, error: err.message || 'Errore sincronizzazione amici.' });
      }
    );

    const unsubProfile = subscribeMyFriendProfile(
      uid,
      (myProfile) => {
        if (get().listeningUid !== uid) return;
        set({ myProfile, profileLoaded: true, profileError: null });
      },
      (err) => {
        if (get().listeningUid !== uid) return;
        // Record profileError without pretending profile is missing (prevents accidental overwrite/regeneration)
        set({
          profileLoaded: true,
          profileError: err.message || 'Errore lettura profilo amici.',
        });
      }
    );

    set({
      listeningUid: uid,
      profileLoaded: false,
      profileError: null,
      friendshipsLoaded: false,
      error: null,
      _unsub: () => {
        unsubFriendships();
        unsubProfile();
      },
    });
  },

  stopListening: () => {
    const prev = get()._unsub;
    if (prev) prev();
    set({
      listeningUid: null,
      myProfile: null,
      profileLoaded: false,
      profileError: null,
      friendships: [],
      friendshipsLoaded: false,
      friendBundles: {},
      loadingBundles: {},
      error: null,
      _unsub: null,
    });
  },

  ensureProfile: async (uid, displayName) => {
    const profile = await ensureUserFriendProfile(uid, displayName);
    if (get().listeningUid === uid) {
      set({ myProfile: profile, profileLoaded: true, profileError: null });
    }
    return profile;
  },

  regenerateCode: async (uid) => {
    const current = get().myProfile;
    if (!current) {
      throw new Error('Profilo amici non inizializzato.');
    }
    const updated = await regenerateUserFriendCode(uid, current);
    if (get().listeningUid === uid) {
      set({ myProfile: updated });
    }
    return updated;
  },

  lookupCode: async (code) => {
    return lookupFriendCode(code);
  },

  sendRequest: async (params) => {
    const startUid = get().listeningUid;
    const created = await sendFriendRequestToTarget(params);
    if (get().listeningUid === startUid && startUid === params.myUid) {
      set((s) => {
        const exists = s.friendships.some((f) => f.pairId === created.pairId);
        return {
          friendships: exists
            ? s.friendships.map((f) => (f.pairId === created.pairId ? created : f))
            : [created, ...s.friendships],
        };
      });
    }
    return created;
  },

  acceptRequest: async (friendship, myUid, myDisplayName) => {
    const startUid = get().listeningUid;
    await acceptFriendRequest(friendship, myUid, myDisplayName);
    if (get().listeningUid !== startUid || startUid !== myUid) return;
    set((s) => ({
      friendships: s.friendships.map((f) =>
        f.pairId === friendship.pairId
          ? { ...f, status: 'accepted', blockedBy: '', recipientName: myDisplayName, updatedAt: Date.now() }
          : f
      ),
    }));
  },

  declineOrRemove: async (pairId) => {
    const startUid = get().listeningUid;
    const target = get().friendships.find((f) => f.pairId === pairId);
    await deleteFriendshipDoc(pairId);
    if (get().listeningUid !== startUid) return;
    set((s) => {
      const nextBundles = { ...s.friendBundles };
      if (target && s.listeningUid) {
        delete nextBundles[getOtherFriendUid(target, s.listeningUid)];
      }
      return {
        friendships: s.friendships.filter((f) => f.pairId !== pairId),
        friendBundles: nextBundles,
      };
    });
  },

  blockUser: async (friendship, myUid) => {
    const startUid = get().listeningUid;
    await blockFriendshipUser(friendship, myUid);
    if (get().listeningUid !== startUid || startUid !== myUid) return;
    const otherUid = getOtherFriendUid(friendship, myUid);
    set((s) => {
      const nextBundles = { ...s.friendBundles };
      delete nextBundles[otherUid];
      return {
        friendships: s.friendships.map((f) =>
          f.pairId === friendship.pairId
            ? { ...f, status: 'blocked', blockedBy: myUid, updatedAt: Date.now() }
            : f
        ),
        friendBundles: nextBundles,
      };
    });
  },

  updatePrivacy: async ({ uid, displayName, patch, collection, wishlist, decks, albums }) => {
    const base = get().myProfile || (await ensureUserFriendProfile(uid, displayName));
    const updated = await updateFriendPrivacySettings({
      uid,
      currentProfile: base,
      patch,
      collection,
      wishlist,
      decks,
      albums,
    });
    if (get().listeningUid === uid) {
      set({ myProfile: updated, profileLoaded: true, profileError: null });
    }
    return updated;
  },

  syncShares: async ({ uid, collection, wishlist, decks, albums, targets }) => {
    // Serialize share syncs so concurrent triggers cannot overwrite newer snapshots with older ones
    const run = async () => {
      const profile = get().myProfile;
      if (!profile || get().listeningUid !== uid) return;
      const updated = await syncFriendShareSnapshots({
        uid,
        profile,
        collection,
        wishlist,
        decks,
        albums,
        targets,
      });
      if (get().listeningUid === uid) {
        set({ myProfile: updated });
      }
    };
    const next = syncSharesChain.then(run, run);
    syncSharesChain = next.catch(() => {});
    return next;
  },

  loadFriendBundle: async (friendUid, force = false) => {
    if (!friendUid) return null;
    const s = get();
    const startUid = s.listeningUid;
    const existing = s.friendBundles[friendUid];
    if (!force && existing && Date.now() - existing.loadedAt < BUNDLE_FRESH_MS) {
      return existing;
    }
    if (s.loadingBundles[friendUid]) return existing || null;

    set((st) => ({
      loadingBundles: { ...st.loadingBundles, [friendUid]: true },
    }));
    try {
      const bundle = await fetchFriendBundle(friendUid, force);
      if (get().listeningUid !== startUid) return null;
      set((st) => ({
        friendBundles: { ...st.friendBundles, [friendUid]: bundle },
        loadingBundles: { ...st.loadingBundles, [friendUid]: false },
      }));
      return bundle;
    } catch {
      if (get().listeningUid === startUid) {
        set((st) => ({
          loadingBundles: { ...st.loadingBundles, [friendUid]: false },
        }));
      }
      return existing || null;
    }
  },

  loadAllAcceptedFriendBundles: async (myUid, force = false) => {
    const accepted = get().friendships.filter((f) => f.status === 'accepted');
    const otherUids = accepted.map((f) => getOtherFriendUid(f, myUid));
    await Promise.all(otherUids.map((uid) => get().loadFriendBundle(uid, force)));
  },

  reset: () => {
    get().stopListening();
  },
}));

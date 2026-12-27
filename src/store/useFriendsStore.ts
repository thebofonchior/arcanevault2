import { create } from 'zustand';
import { waitForFirestoreReady } from '../lib/firebase';
import { registerFriendsStore } from '../lib/friendsStoreBridge';
import {
  acceptFriendRequest,
  blockFriendshipUser,
  deleteFriendshipDoc,
  ensureUserFriendProfile,
  fetchFriendBundle,
  fetchFriendDecksOnly,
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

const BUNDLE_FRESH_MS = 300_000; // 5-minute TTL reduces repeated friend bundle reads on Spark Free Plan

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
  loadFriendDecksOnly: (friendUid: string, force?: boolean) => Promise<FriendBundleData | null>;
  loadAllAcceptedFriendDecksOnly: (myUid: string, force?: boolean) => Promise<void>;
  reset: () => void;
}

let friendsMutationChain: Promise<void> = Promise.resolve();
let friendsSessionId = 0;
let pendingFriendsAttachSessionId: number | null = null;
const inFlightBundleLoads = new Map<string, { promise: Promise<FriendBundleData | null>; forced: boolean }>();
const inFlightDeckOnlyLoads = new Map<string, Promise<FriendBundleData | null>>();
const decksOnlyLoadedAtByUid = new Map<string, number>();

function enqueueFriendsMutation<T>(fn: () => Promise<T>): Promise<T> {
  const next = friendsMutationChain.then(fn, fn);
  friendsMutationChain = next.then(
    () => undefined,
    () => undefined
  );
  return next;
}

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
    if (
      cur.listeningUid === uid &&
      (cur._unsub || pendingFriendsAttachSessionId === friendsSessionId)
    ) {
      return;
    }
    cur._unsub?.();
    const sessionId = ++friendsSessionId;
    pendingFriendsAttachSessionId = sessionId;
    inFlightBundleLoads.clear();
    inFlightDeckOnlyLoads.clear();
    decksOnlyLoadedAtByUid.clear();

    // Set listeningUid and reset stale state BEFORE attaching onSnapshot so synchronous callbacks are never dropped
    set({
      listeningUid: uid,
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

    // Wait for any in-flight Firestore terminate / IndexedDB cache scrub before attaching listeners
    void waitForFirestoreReady().finally(() => {
      if (pendingFriendsAttachSessionId === sessionId) pendingFriendsAttachSessionId = null;
      if (friendsSessionId !== sessionId || get().listeningUid !== uid) {
        return;
      }

      const unsubFriendships = subscribeFriendships(
        uid,
        (friendships) => {
          if (friendsSessionId !== sessionId || get().listeningUid !== uid) return;
          const acceptedOtherUids = new Set(
            friendships
              .filter((f) => f.status === 'accepted')
              .map((f) => getOtherFriendUid(f, uid))
          );
          set((st) => {
            let pruned = false;
            const nextBundles: Record<string, FriendBundleData> = {};
            for (const [k, v] of Object.entries(st.friendBundles)) {
              if (acceptedOtherUids.has(k)) {
                nextBundles[k] = v;
              } else {
                pruned = true;
              }
            }
            return {
              friendships,
              friendshipsLoaded: true,
              error: null,
              ...(pruned ? { friendBundles: nextBundles } : {}),
            };
          });
        },
        (err) => {
          if (friendsSessionId !== sessionId || get().listeningUid !== uid) return;
          set({ friendshipsLoaded: true, error: err.message || 'Errore sincronizzazione amici.' });
        }
      );

      const unsubProfile = subscribeMyFriendProfile(
        uid,
        (myProfile) => {
          if (friendsSessionId !== sessionId || get().listeningUid !== uid) return;
          set({ myProfile, profileLoaded: true, profileError: null });
        },
        (err) => {
          if (friendsSessionId !== sessionId || get().listeningUid !== uid) return;
          // Record profileError without pretending profile is missing (prevents accidental overwrite/regeneration)
          set({
            profileLoaded: true,
            profileError: err.message || 'Errore lettura profilo amici.',
          });
        }
      );

      set({
        _unsub: () => {
          unsubFriendships();
          unsubProfile();
        },
      });
    });
  },

  stopListening: () => {
    friendsSessionId++;
    pendingFriendsAttachSessionId = null;
    const prev = get()._unsub;
    if (prev) prev();
    inFlightBundleLoads.clear();
    inFlightDeckOnlyLoads.clear();
    decksOnlyLoadedAtByUid.clear();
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
    const sessionId = friendsSessionId;
    return enqueueFriendsMutation(async () => {
      if (friendsSessionId !== sessionId || get().listeningUid !== uid) {
        throw new Error('Sessione amici cambiata.');
      }
      const existing = get().myProfile;
      if (existing && existing.friendCode) return existing;
      const profile = await ensureUserFriendProfile(uid, displayName);
      if (friendsSessionId === sessionId && get().listeningUid === uid) {
        set({ myProfile: profile, profileLoaded: true, profileError: null });
      }
      return profile;
    });
  },

  regenerateCode: async (uid) => {
    const sessionId = friendsSessionId;
    return enqueueFriendsMutation(async () => {
      if (friendsSessionId !== sessionId || get().listeningUid !== uid) {
        throw new Error('Sessione amici cambiata.');
      }
      const current = get().myProfile;
      if (!current) {
        throw new Error('Profilo amici non inizializzato.');
      }
      const updated = await regenerateUserFriendCode(uid, current);
      if (friendsSessionId === sessionId && get().listeningUid === uid) {
        set({ myProfile: updated });
      }
      return updated;
    });
  },

  lookupCode: async (code) => {
    return lookupFriendCode(code);
  },

  sendRequest: async (params) => {
    const sessionId = friendsSessionId;
    const startUid = get().listeningUid;
    const created = await sendFriendRequestToTarget(params);
    if (friendsSessionId === sessionId && get().listeningUid === startUid && startUid === params.myUid) {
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
    const sessionId = friendsSessionId;
    const startUid = get().listeningUid;
    await acceptFriendRequest(friendship, myUid, myDisplayName);
    if (friendsSessionId !== sessionId || get().listeningUid !== startUid || startUid !== myUid) return;
    set((s) => ({
      friendships: s.friendships.map((f) =>
        f.pairId === friendship.pairId
          ? { ...f, status: 'accepted', blockedBy: '', recipientName: myDisplayName, updatedAt: Date.now() }
          : f
      ),
    }));
  },

  declineOrRemove: async (pairId) => {
    const sessionId = friendsSessionId;
    const startUid = get().listeningUid;
    const target = get().friendships.find((f) => f.pairId === pairId);
    await deleteFriendshipDoc(pairId);
    if (friendsSessionId !== sessionId || get().listeningUid !== startUid) return;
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
    const sessionId = friendsSessionId;
    const startUid = get().listeningUid;
    await blockFriendshipUser(friendship, myUid);
    if (friendsSessionId !== sessionId || get().listeningUid !== startUid || startUid !== myUid) return;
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
    const sessionId = friendsSessionId;
    // Serialize ALL profile & share writers so an in-flight syncShares can NEVER revert a privacy opt-out
    return enqueueFriendsMutation(async () => {
      if (friendsSessionId !== sessionId || get().listeningUid !== uid) {
        throw new Error('Sessione amici cambiata.');
      }
      const base = get().myProfile || (await ensureUserFriendProfile(uid, displayName));
      if (friendsSessionId !== sessionId || get().listeningUid !== uid) {
        throw new Error('Sessione amici cambiata.');
      }
      const updated = await updateFriendPrivacySettings({
        uid,
        currentProfile: base,
        patch,
        collection,
        wishlist,
        decks,
        albums,
      });
      if (friendsSessionId === sessionId && get().listeningUid === uid) {
        set({ myProfile: updated, profileLoaded: true, profileError: null });
      }
      return updated;
    });
  },

  syncShares: async ({ uid, collection, wishlist, decks, albums, targets }) => {
    const sessionId = friendsSessionId;
    // Serialize share syncs on the same queue as updatePrivacy/regenerateCode and re-read latest profile inside the lock
    return enqueueFriendsMutation(async () => {
      const profile = get().myProfile;
      if (!profile || friendsSessionId !== sessionId || get().listeningUid !== uid) return;
      const updated = await syncFriendShareSnapshots({
        uid,
        profile,
        collection,
        wishlist,
        decks,
        albums,
        targets,
      });
      if (friendsSessionId === sessionId && get().listeningUid === uid) {
        set((st) => ({
          myProfile: st.myProfile
            ? {
                ...st.myProfile,
                sharedTradeCount: updated.sharedTradeCount,
                sharedWishlistCount: updated.sharedWishlistCount,
                sharedDecksCount: updated.sharedDecksCount,
                updatedAt: updated.updatedAt,
              }
            : updated,
        }));
      }
    });
  },

  loadFriendBundle: async (friendUid, force = false) => {
    if (!friendUid) return null;
    const s = get();
    const sessionId = friendsSessionId;
    const startUid = s.listeningUid;
    const existing = s.friendBundles[friendUid];
    if (!force && existing && existing.loadedAt > 0 && Date.now() - existing.loadedAt < BUNDLE_FRESH_MS) {
      return existing;
    }
    const existingEntry = inFlightBundleLoads.get(friendUid);
    if (existingEntry) {
      // Coalesce both normal and concurrent force=true loads so duplicate clicks share one server request
      if (!force || existingEntry.forced) return existingEntry.promise;
      await existingEntry.promise.catch(() => null);
      if (friendsSessionId !== sessionId || get().listeningUid !== startUid) return null;
    }

    set((st) => ({
      loadingBundles: { ...st.loadingBundles, [friendUid]: true },
    }));
    let reqPromise: Promise<FriendBundleData | null> = Promise.resolve(null);
    reqPromise = (async () => {
      try {
        const bundle = await fetchFriendBundle(friendUid, force);
        if (friendsSessionId !== sessionId || get().listeningUid !== startUid) return null;
        decksOnlyLoadedAtByUid.set(friendUid, bundle.loadedAt);
        set((st) => ({
          friendBundles: { ...st.friendBundles, [friendUid]: bundle },
          loadingBundles: { ...st.loadingBundles, [friendUid]: false },
        }));
        return bundle;
      } catch {
        if (friendsSessionId === sessionId && get().listeningUid === startUid) {
          set((st) => ({
            loadingBundles: { ...st.loadingBundles, [friendUid]: false },
          }));
        }
        return existing || null;
      } finally {
        if (inFlightBundleLoads.get(friendUid)?.promise === reqPromise) {
          inFlightBundleLoads.delete(friendUid);
        }
      }
    })();
    inFlightBundleLoads.set(friendUid, { promise: reqPromise, forced: force });
    return reqPromise;
  },

  loadAllAcceptedFriendBundles: async (myUid, force = false) => {
    const sessionId = friendsSessionId;
    const accepted = get().friendships.filter((f) => f.status === 'accepted');
    const otherUids = accepted.map((f) => getOtherFriendUid(f, myUid));
    // Bound concurrency to 5 friends at a time to avoid Firestore read bursts
    const CONCURRENCY = 5;
    for (let i = 0; i < otherUids.length; i += CONCURRENCY) {
      if (friendsSessionId !== sessionId || get().listeningUid !== myUid) return;
      const slice = otherUids.slice(i, i + CONCURRENCY);
      await Promise.all(slice.map((uid) => get().loadFriendBundle(uid, force)));
    }
  },

  loadFriendDecksOnly: async (friendUid, force = false) => {
    if (!friendUid) return null;
    const s = get();
    const sessionId = friendsSessionId;
    const startUid = s.listeningUid;
    const existing = s.friendBundles[friendUid];
    const lastDecksAt = Math.max(existing?.loadedAt || 0, decksOnlyLoadedAtByUid.get(friendUid) || 0);
    if (!force && existing && lastDecksAt > 0 && Date.now() - lastDecksAt < BUNDLE_FRESH_MS) {
      return existing;
    }
    const existingFull = inFlightBundleLoads.get(friendUid);
    if (existingFull) return existingFull.promise;
    const existingDeckReq = inFlightDeckOnlyLoads.get(friendUid);
    if (existingDeckReq) return existingDeckReq;

    let reqPromise: Promise<FriendBundleData | null> = Promise.resolve(null);
    reqPromise = (async () => {
      try {
        const { profile, decksIndex } = await fetchFriendDecksOnly(friendUid, force);
        if (friendsSessionId !== sessionId || get().listeningUid !== startUid) return null;
        decksOnlyLoadedAtByUid.set(friendUid, Date.now());
        let mergedResult: FriendBundleData | null = null;
        set((st) => {
          const prev = st.friendBundles[friendUid];
          // Preserve previously loaded tradeBinder/wishlist and loadedAt (0 if never full-loaded so /friends still loads them)
          const merged: FriendBundleData = {
            profile,
            decksIndex,
            tradeBinder: prev?.tradeBinder ?? null,
            wishlist: prev?.wishlist ?? null,
            loadedAt: prev?.loadedAt ?? 0,
          };
          mergedResult = merged;
          return {
            friendBundles: { ...st.friendBundles, [friendUid]: merged },
          };
        });
        return mergedResult;
      } catch {
        return existing || null;
      } finally {
        if (inFlightDeckOnlyLoads.get(friendUid) === reqPromise) {
          inFlightDeckOnlyLoads.delete(friendUid);
        }
      }
    })();
    inFlightDeckOnlyLoads.set(friendUid, reqPromise);
    return reqPromise;
  },

  loadAllAcceptedFriendDecksOnly: async (myUid, force = false) => {
    const sessionId = friendsSessionId;
    const accepted = get().friendships.filter((f) => f.status === 'accepted');
    const otherUids = accepted.map((f) => getOtherFriendUid(f, myUid));
    const CONCURRENCY = 5;
    for (let i = 0; i < otherUids.length; i += CONCURRENCY) {
      if (friendsSessionId !== sessionId || get().listeningUid !== myUid) return;
      const slice = otherUids.slice(i, i + CONCURRENCY);
      await Promise.all(slice.map((uid) => get().loadFriendDecksOnly(uid, force)));
    }
  },

  reset: () => {
    get().stopListening();
  },
}));

export type FriendsStoreHook = typeof useFriendsStore;
registerFriendsStore(useFriendsStore);

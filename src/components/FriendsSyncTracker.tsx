import React, { useEffect, useMemo, useRef } from 'react';
import { useVaultStore } from '../store/useVaultStore';
import { useFriendsStore } from '../store/useFriendsStore';
import {
  computeSharedDecksFingerprint,
  computeTradeBinderFingerprint,
  computeWishlistFingerprint,
  selectEligibleFriendSharedDecks,
} from '../lib/tradeMatch';
import type { FriendProfileRecord } from '../types/friends';

const SYNC_DEBOUNCE_MS = 1800;
const LEGACY_FP_STORAGE_PREFIX = 'av2_friends_synced_fp_v1_';
const FP_STORAGE_PREFIX = 'av2_friends_synced_fp_v2_';

/** Compact 64-bit dual FNV-1a hex digest so raw card inventories are never stored in plaintext in localStorage */
function hashFingerprint(input: string): string {
  if (!input) return '';
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < input.length; i++) {
    const ch = input.charCodeAt(i);
    h1 ^= ch;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= ch + (i & 255);
    h2 = Math.imul(h2, 0x85ebca6b);
  }
  return `${(h1 >>> 0).toString(16).padStart(8, '0')}${(h2 >>> 0).toString(16).padStart(8, '0')}`;
}

function loadPersistedFingerprints(uid: string): { trade: string; wish: string; decks: string } | null {
  try {
    if (typeof localStorage === 'undefined') return null;
    // Purge legacy v1 plaintext inventory fingerprints if present
    localStorage.removeItem(`${LEGACY_FP_STORAGE_PREFIX}${uid}`);
    const raw = localStorage.getItem(`${FP_STORAGE_PREFIX}${uid}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<{ trade: string; wish: string; decks: string }>;
    if (typeof parsed !== 'object' || !parsed) return null;
    return {
      trade: typeof parsed.trade === 'string' ? parsed.trade : '',
      wish: typeof parsed.wish === 'string' ? parsed.wish : '',
      decks: typeof parsed.decks === 'string' ? parsed.decks : '',
    };
  } catch {
    return null;
  }
}

function savePersistedFingerprints(uid: string, fp: { trade: string; wish: string; decks: string }): void {
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.removeItem(`${LEGACY_FP_STORAGE_PREFIX}${uid}`);
      localStorage.setItem(`${FP_STORAGE_PREFIX}${uid}`, JSON.stringify(fp));
    }
  } catch {
    // ignore quota errors
  }
}

/**
 * Mounted ONLY when at least one opt-in sharing toggle is enabled, so users with
 * sharing disabled never subscribe to collection/wishlist/decks changes.
 */
const FriendsShareAutoSync: React.FC<{ userUid: string; myProfile: FriendProfileRecord }> = ({
  userUid,
  myProfile,
}) => {
  const metaHydrated = useVaultStore((s) => s.metaHydrated);
  const syncStatus = useVaultStore((s) => s.syncStatus);
  const meta = useVaultStore((s) => s.meta);
  const collection = useVaultStore((s) => s.collection);
  const wishlist = useVaultStore((s) => s.wishlist);
  const decks = useVaultStore((s) => s.decks);
  const syncShares = useFriendsStore((s) => s.syncShares);

  const lastSyncedRef = useRef<{
    uid: string | null;
    trade: string;
    wish: string;
    decks: string;
  }>({ uid: null, trade: '', wish: '', decks: '' });
  const timerRef = useRef<number | null>(null);

  const tradeFp = useMemo(() => {
    if (!myProfile.shareTradeBinder) return '';
    return hashFingerprint(
      computeTradeBinderFingerprint(
        collection,
        meta.albums,
        myProfile.tradeBinderAlbumId || 'album_trades'
      )
    );
  }, [myProfile.shareTradeBinder, myProfile.tradeBinderAlbumId, collection, meta.albums]);

  const wishFp = useMemo(() => {
    if (!myProfile.shareWishlist) return '';
    return hashFingerprint(computeWishlistFingerprint(wishlist));
  }, [myProfile.shareWishlist, wishlist]);

  const decksFp = useMemo(() => {
    if (!myProfile.shareDecks) return '';
    return hashFingerprint(
      computeSharedDecksFingerprint(decks, myProfile.displayName || meta.displayName)
    );
  }, [myProfile.shareDecks, myProfile.displayName, decks, meta.displayName]);

  useEffect(() => {
    if (!metaHydrated || syncStatus !== 'synced') {
      return;
    }

    if (lastSyncedRef.current.uid !== userUid) {
      const persisted = loadPersistedFingerprints(userUid);
      if (persisted) {
        lastSyncedRef.current = {
          uid: userUid,
          trade: persisted.trade,
          wish: persisted.wish,
          decks: persisted.decks,
        };
      } else {
        // Fresh login or new device (no cached fingerprints): compare local eligible counts against remote profile counts
        // so out-of-sync shares (e.g. edited on another device or cleared on logout) sync immediately instead of silently skipping!
        const tradeAlbumId = myProfile.tradeBinderAlbumId || 'album_trades';
        const localTradeCount = myProfile.shareTradeBinder
          ? collection.filter((c) => c.albumId === tradeAlbumId && (c.qty || 0) > 0).length
          : 0;
        const localWishCount = myProfile.shareWishlist
          ? wishlist.filter((w) => (w.qty || 0) > 0).length
          : 0;
        const localDecksCount = myProfile.shareDecks
          ? selectEligibleFriendSharedDecks(decks).length
          : 0;
        const baseline = {
          trade:
            myProfile.shareTradeBinder && localTradeCount !== (myProfile.sharedTradeCount || 0)
              ? ''
              : tradeFp,
          wish:
            myProfile.shareWishlist && localWishCount !== (myProfile.sharedWishlistCount || 0)
              ? ''
              : wishFp,
          decks:
            myProfile.shareDecks && localDecksCount !== (myProfile.sharedDecksCount || 0)
              ? ''
              : decksFp,
        };
        lastSyncedRef.current = { uid: userUid, ...baseline };
        if (baseline.trade === tradeFp && baseline.wish === wishFp && baseline.decks === decksFp) {
          savePersistedFingerprints(userUid, baseline);
          return;
        }
      }
    }

    const tradeChanged = Boolean(myProfile.shareTradeBinder) && tradeFp !== lastSyncedRef.current.trade;
    const wishChanged = Boolean(myProfile.shareWishlist) && wishFp !== lastSyncedRef.current.wish;
    const decksChanged = Boolean(myProfile.shareDecks) && decksFp !== lastSyncedRef.current.decks;

    // Keep disabled trackers cleared and persisted so re-enabling after reload doesn't skip sync
    let clearedDisabled = false;
    if (!myProfile.shareTradeBinder && lastSyncedRef.current.trade !== '') {
      lastSyncedRef.current.trade = '';
      clearedDisabled = true;
    }
    if (!myProfile.shareWishlist && lastSyncedRef.current.wish !== '') {
      lastSyncedRef.current.wish = '';
      clearedDisabled = true;
    }
    if (!myProfile.shareDecks && lastSyncedRef.current.decks !== '') {
      lastSyncedRef.current.decks = '';
      clearedDisabled = true;
    }
    if (clearedDisabled) {
      savePersistedFingerprints(userUid, {
        trade: lastSyncedRef.current.trade,
        wish: lastSyncedRef.current.wish,
        decks: lastSyncedRef.current.decks,
      });
    }

    if (!tradeChanged && !wishChanged && !decksChanged) return;

    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
    }

    const uid = userUid;

    timerRef.current = window.setTimeout(() => {
      timerRef.current = null;
      const latestVault = useVaultStore.getState();
      const latestFriends = useFriendsStore.getState();
      const prof = latestFriends.myProfile;
      if (!latestVault.user || latestVault.user.uid !== uid || !prof) return;

      const liveTradeFp = prof.shareTradeBinder
        ? hashFingerprint(
            computeTradeBinderFingerprint(
              latestVault.collection,
              latestVault.meta.albums,
              prof.tradeBinderAlbumId || 'album_trades'
            )
          )
        : '';
      const liveWishFp = prof.shareWishlist
        ? hashFingerprint(computeWishlistFingerprint(latestVault.wishlist))
        : '';
      const liveDecksFp = prof.shareDecks
        ? hashFingerprint(
            computeSharedDecksFingerprint(
              latestVault.decks,
              prof.displayName || latestVault.meta.displayName
            )
          )
        : '';

      const liveTradeChanged = Boolean(prof.shareTradeBinder) && liveTradeFp !== lastSyncedRef.current.trade;
      const liveWishChanged = Boolean(prof.shareWishlist) && liveWishFp !== lastSyncedRef.current.wish;
      const liveDecksChanged = Boolean(prof.shareDecks) && liveDecksFp !== lastSyncedRef.current.decks;
      if (!liveTradeChanged && !liveWishChanged && !liveDecksChanged) return;

      void syncShares({
        uid,
        collection: latestVault.collection,
        wishlist: latestVault.wishlist,
        decks: latestVault.decks,
        albums: latestVault.meta.albums,
        targets: {
          tradeBinder: liveTradeChanged,
          wishlist: liveWishChanged,
          decks: liveDecksChanged,
        },
      })
        .then(() => {
          if (lastSyncedRef.current.uid !== uid) return;
          if (liveTradeChanged) lastSyncedRef.current.trade = liveTradeFp;
          if (liveWishChanged) lastSyncedRef.current.wish = liveWishFp;
          if (liveDecksChanged) lastSyncedRef.current.decks = liveDecksFp;
          savePersistedFingerprints(uid, {
            trade: lastSyncedRef.current.trade,
            wish: lastSyncedRef.current.wish,
            decks: lastSyncedRef.current.decks,
          });
        })
        .catch(() => {
          // Non-fatal background sync failure; retries on next edit or manual sync in /friends
        });
    }, SYNC_DEBOUNCE_MS);

    return () => {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
        timerRef.current = null;
      }
    };
  }, [userUid, myProfile, metaHydrated, syncStatus, tradeFp, wishFp, decksFp, syncShares]);

  return null;
};

/**
 * Headless component mounted inside Layout:
 * 1) Keeps real-time listeners on friendships + own friend_profile active for verified users
 *    (so header badge updates immediately when incoming friend requests arrive).
 * 2) Mounts FriendsShareAutoSync ONLY when at least one sharing toggle is opted-in.
 */
export const FriendsSyncTracker: React.FC = () => {
  const user = useVaultStore((s) => s.user);
  const emailVerified = useVaultStore((s) => s.emailVerified);
  const isDemo = useVaultStore((s) => s.isDemo);

  const myProfile = useFriendsStore((s) => s.myProfile);
  const startListening = useFriendsStore((s) => s.startListening);
  const stopListening = useFriendsStore((s) => s.stopListening);

  const isEligible = !isDemo && Boolean(user) && emailVerified;
  const userUid = user?.uid ?? null;

  useEffect(() => {
    if (!isEligible || !userUid) {
      stopListening();
      return;
    }
    startListening(userUid);
    return () => {
      stopListening();
    };
  }, [isEligible, userUid, startListening, stopListening]);

  // Clear persisted fingerprints whenever all 3 toggles are turned off
  const hasAnyShare = Boolean(
    myProfile && (myProfile.shareTradeBinder || myProfile.shareWishlist || myProfile.shareDecks)
  );
  useEffect(() => {
    if (isEligible && userUid && myProfile && !hasAnyShare) {
      savePersistedFingerprints(userUid, { trade: '', wish: '', decks: '' });
    }
  }, [isEligible, userUid, myProfile, hasAnyShare]);

  if (!isEligible || !userUid || !myProfile || !hasAnyShare) {
    return null;
  }
  return <FriendsShareAutoSync userUid={userUid} myProfile={myProfile} />;
};

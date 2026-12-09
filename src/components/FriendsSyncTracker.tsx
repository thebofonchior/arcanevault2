import React, { useEffect, useMemo, useRef } from 'react';
import { useVaultStore } from '../store/useVaultStore';
import { useFriendsStore } from '../store/useFriendsStore';
import {
  computeSharedDecksFingerprint,
  computeTradeBinderFingerprint,
  computeWishlistFingerprint,
} from '../lib/tradeMatch';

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
 * Headless component mounted inside Layout:
 * 1) Keeps real-time listeners on friendships + own friend_profile active for verified users
 *    (so header badge updates immediately when incoming friend requests arrive).
 * 2) Debounces automatic snapshot syncs ONLY when the user has explicitly opted in
 *    to share Trade Binder, Wishlist, or Decks with friends, persisting confirmed fingerprints
 *    so edits made right before closing a mobile tab/app catch up automatically on next open.
 */
export const FriendsSyncTracker: React.FC = () => {
  const user = useVaultStore((s) => s.user);
  const isDemo = useVaultStore((s) => s.isDemo);
  const metaHydrated = useVaultStore((s) => s.metaHydrated);
  const syncStatus = useVaultStore((s) => s.syncStatus);
  const meta = useVaultStore((s) => s.meta);
  const collection = useVaultStore((s) => s.collection);
  const wishlist = useVaultStore((s) => s.wishlist);
  const decks = useVaultStore((s) => s.decks);

  const myProfile = useFriendsStore((s) => s.myProfile);
  const startListening = useFriendsStore((s) => s.startListening);
  const stopListening = useFriendsStore((s) => s.stopListening);
  const syncShares = useFriendsStore((s) => s.syncShares);

  const lastSyncedRef = useRef<{
    uid: string | null;
    trade: string;
    wish: string;
    decks: string;
  }>({ uid: null, trade: '', wish: '', decks: '' });
  const timerRef = useRef<number | null>(null);

  const isEligible = !isDemo && Boolean(user) && Boolean(user?.emailVerified);
  const userUid = user?.uid ?? null;

  useEffect(() => {
    if (!isEligible || !userUid) {
      stopListening();
      lastSyncedRef.current = { uid: null, trade: '', wish: '', decks: '' };
      return;
    }
    startListening(userUid);
    return () => {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
        timerRef.current = null;
      }
      stopListening();
    };
  }, [isEligible, userUid, startListening, stopListening]);

  const tradeFp = useMemo(() => {
    if (!myProfile?.shareTradeBinder) return '';
    return hashFingerprint(
      computeTradeBinderFingerprint(
        collection,
        meta.albums,
        myProfile.tradeBinderAlbumId || 'album_trades'
      )
    );
  }, [myProfile?.shareTradeBinder, myProfile?.tradeBinderAlbumId, collection, meta.albums]);

  const wishFp = useMemo(() => {
    if (!myProfile?.shareWishlist) return '';
    return hashFingerprint(computeWishlistFingerprint(wishlist));
  }, [myProfile?.shareWishlist, wishlist]);

  const decksFp = useMemo(() => {
    if (!myProfile?.shareDecks) return '';
    return hashFingerprint(
      computeSharedDecksFingerprint(decks, myProfile.displayName || meta.displayName)
    );
  }, [myProfile?.shareDecks, myProfile?.displayName, decks, meta.displayName]);

  useEffect(() => {
    if (!isEligible || !user || !myProfile || !metaHydrated || syncStatus !== 'synced') {
      return;
    }

    if (lastSyncedRef.current.uid !== user.uid) {
      const persisted = loadPersistedFingerprints(user.uid);
      if (persisted) {
        // Restore last server-confirmed fingerprints so any edit missed before tab close catches up!
        lastSyncedRef.current = {
          uid: user.uid,
          trade: persisted.trade,
          wish: persisted.wish,
          decks: persisted.decks,
        };
      } else {
        const baseline = { trade: tradeFp, wish: wishFp, decks: decksFp };
        lastSyncedRef.current = { uid: user.uid, ...baseline };
        savePersistedFingerprints(user.uid, baseline);
        return;
      }
    }

    const tradeChanged = Boolean(myProfile.shareTradeBinder) && tradeFp !== lastSyncedRef.current.trade;
    const wishChanged = Boolean(myProfile.shareWishlist) && wishFp !== lastSyncedRef.current.wish;
    const decksChanged = Boolean(myProfile.shareDecks) && decksFp !== lastSyncedRef.current.decks;

    // Keep disabled trackers cleared so re-enabling doesn't skip sync
    if (!myProfile.shareTradeBinder) lastSyncedRef.current.trade = '';
    if (!myProfile.shareWishlist) lastSyncedRef.current.wish = '';
    if (!myProfile.shareDecks) lastSyncedRef.current.decks = '';

    if (!tradeChanged && !wishChanged && !decksChanged) return;

    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
    }

    const uid = user.uid;

    timerRef.current = window.setTimeout(() => {
      timerRef.current = null;
      const latestVault = useVaultStore.getState();
      const latestFriends = useFriendsStore.getState();
      const prof = latestFriends.myProfile;
      if (!latestVault.user || latestVault.user.uid !== uid || !prof) return;

      // Recompute exact fingerprints from latest state right before uploading so we never persist stale hashes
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
  }, [isEligible, user, myProfile, metaHydrated, syncStatus, tradeFp, wishFp, decksFp, syncShares]);

  return null;
};

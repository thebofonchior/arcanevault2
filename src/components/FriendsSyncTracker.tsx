import React, { useEffect, useMemo, useRef } from 'react';
import { useVaultStore } from '../store/useVaultStore';
import { useFriendsStore } from '../store/useFriendsStore';
import {
  computeSharedDecksFingerprint,
  computeTradeBinderFingerprint,
  computeWishlistFingerprint,
} from '../lib/tradeMatch';

const SYNC_DEBOUNCE_MS = 1800;
const FP_STORAGE_PREFIX = 'av2_friends_synced_fp_v1_';

function loadPersistedFingerprints(uid: string): { trade: string; wish: string; decks: string } | null {
  try {
    if (typeof localStorage === 'undefined') return null;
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

  useEffect(() => {
    if (!isEligible || !user) {
      stopListening();
      lastSyncedRef.current = { uid: null, trade: '', wish: '', decks: '' };
      return;
    }
    startListening(user.uid);
    return () => {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
        timerRef.current = null;
      }
    };
  }, [isEligible, user, startListening, stopListening]);

  const tradeFp = useMemo(() => {
    if (!myProfile?.shareTradeBinder) return '';
    return computeTradeBinderFingerprint(
      collection,
      meta.albums,
      myProfile.tradeBinderAlbumId || 'album_trades'
    );
  }, [myProfile?.shareTradeBinder, myProfile?.tradeBinderAlbumId, collection, meta.albums]);

  const wishFp = useMemo(() => {
    if (!myProfile?.shareWishlist) return '';
    return computeWishlistFingerprint(wishlist);
  }, [myProfile?.shareWishlist, wishlist]);

  const decksFp = useMemo(() => {
    if (!myProfile?.shareDecks) return '';
    return computeSharedDecksFingerprint(decks, myProfile.displayName || meta.displayName);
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
    const snapshotTrade = tradeFp;
    const snapshotWish = wishFp;
    const snapshotDecks = decksFp;

    timerRef.current = window.setTimeout(() => {
      timerRef.current = null;
      const latestVault = useVaultStore.getState();
      const latestFriends = useFriendsStore.getState();
      if (!latestVault.user || latestVault.user.uid !== uid || !latestFriends.myProfile) return;

      void syncShares({
        uid,
        collection: latestVault.collection,
        wishlist: latestVault.wishlist,
        decks: latestVault.decks,
        albums: latestVault.meta.albums,
        targets: {
          tradeBinder: tradeChanged,
          wishlist: wishChanged,
          decks: decksChanged,
        },
      })
        .then(() => {
          if (lastSyncedRef.current.uid !== uid) return;
          if (tradeChanged) lastSyncedRef.current.trade = snapshotTrade;
          if (wishChanged) lastSyncedRef.current.wish = snapshotWish;
          if (decksChanged) lastSyncedRef.current.decks = snapshotDecks;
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

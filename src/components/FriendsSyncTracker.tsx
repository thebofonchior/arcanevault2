import React, { useEffect, useMemo, useRef } from 'react';
import { useVaultStore } from '../store/useVaultStore';
import { useFriendsStore } from '../store/useFriendsStore';
import {
  computeSharedDecksFingerprint,
  computeTradeBinderFingerprint,
  computeWishlistFingerprint,
} from '../lib/tradeMatch';

const SYNC_DEBOUNCE_MS = 1800;

/**
 * Headless component mounted inside Layout:
 * 1) Keeps real-time listeners on friendships + own friend_profile active for verified users
 *    (so header badge updates immediately when incoming friend requests arrive).
 * 2) Debounces automatic snapshot syncs ONLY when the user has explicitly opted in
 *    to share Trade Binder, Wishlist, or Decks with friends.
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
      // Seed baseline fingerprints once hydrated so page load doesn't fire unnecessary writes
      lastSyncedRef.current = {
        uid: user.uid,
        trade: tradeFp,
        wish: wishFp,
        decks: decksFp,
      };
      return;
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

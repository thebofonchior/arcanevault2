import React, { useEffect, useRef } from 'react';
import { useLocation } from 'react-router-dom';
import { useVaultStore } from '../store/useVaultStore';
import {
  PRESENCE_HEARTBEAT_MS,
  PRESENCE_IDLE_AFTER_MS,
  describeRoute,
  getLiveContextDetailForPath,
  logUserActivity,
  markUserOffline,
  resetTabSession,
  writeUserPresence,
} from '../lib/activityTracker';
import type { PresenceStatus } from '../types/monitoring';

/**
 * Headless component mounted inside Layout that keeps the authenticated user's
 * live presence document and navigation activity stream up to date in Firestore.
 */
export const ActivityPresenceTracker: React.FC = () => {
  const location = useLocation();
  const user = useVaultStore((s) => s.user);
  const isDemo = useVaultStore((s) => s.isDemo);
  const metaDisplayName = useVaultStore((s) => s.meta.displayName);
  const decks = useVaultStore((s) => s.decks);
  const cardsCount = useVaultStore((s) =>
    s.collection.reduce((sum, c) => sum + (c.qty || 1), 0)
  );
  const decksCount = useVaultStore((s) => s.decks.length);
  const wishlistCount = useVaultStore((s) => s.wishlist.length);

  const lastInteractionRef = useRef<number>(Date.now());
  const sessionLoggedUidRef = useRef<string | null>(null);
  const lastLoggedPathRef = useRef<string>('');
  const latestStateRef = useRef({
    user,
    isDemo,
    metaDisplayName,
    decks,
    cardsCount,
    decksCount,
    wishlistCount,
    pathname: location.pathname,
  });

  latestStateRef.current = {
    user,
    isDemo,
    metaDisplayName,
    decks,
    cardsCount,
    decksCount,
    wishlistCount,
    pathname: location.pathname,
  };

  const pushPresence = (forcedStatus?: PresenceStatus) => {
    const st = latestStateRef.current;
    if (!st.user || st.isDemo) return;

    const now = Date.now();
    const isHidden =
      typeof document !== 'undefined' && document.visibilityState === 'hidden';
    const isIdleByTime = now - lastInteractionRef.current >= PRESENCE_IDLE_AFTER_MS;
    const status: PresenceStatus =
      forcedStatus ?? (isHidden || isIdleByTime ? 'idle' : 'online');

    const routeInfo = describeRoute(st.pathname, st.decks);
    const liveDetail = getLiveContextDetailForPath(st.pathname) || routeInfo.detail;
    const displayName =
      st.metaDisplayName ||
      st.user.displayName ||
      st.user.email?.split('@')[0] ||
      'Collezionista';

    void writeUserPresence({
      uid: st.user.uid,
      email: st.user.email || '',
      displayName,
      photoUrl: st.user.photoURL,
      status,
      currentPath: st.pathname,
      currentSection: routeInfo.section,
      currentDetail: liveDetail,
      cardsCount: st.cardsCount,
      decksCount: st.decksCount,
      wishlistCount: st.wishlistCount,
    });
  };

  // Session lifecycle + user interaction + visibility + heartbeat
  useEffect(() => {
    if (!user || isDemo) {
      sessionLoggedUidRef.current = null;
      lastLoggedPathRef.current = '';
      return;
    }

    const uid = user.uid;
    if (sessionLoggedUidRef.current !== uid) {
      resetTabSession();
      sessionLoggedUidRef.current = uid;
      lastLoggedPathRef.current = '';
      lastInteractionRef.current = Date.now();

      const displayName =
        latestStateRef.current.metaDisplayName ||
        user.displayName ||
        user.email?.split('@')[0] ||
        'Collezionista';

      pushPresence('online');
      void logUserActivity({
        uid,
        email: user.email || '',
        displayName,
        category: 'auth',
        action: 'session_start',
        summary: 'Accesso ad Arcane Vault',
        detail: describeRoute(latestStateRef.current.pathname, latestStateRef.current.decks).section,
        path: latestStateRef.current.pathname,
        syncPresenceAction: true,
      });
    }

    const onInteract = () => {
      const prev = lastInteractionRef.current;
      const now = Date.now();
      lastInteractionRef.current = now;
      // If user was idle and starts interacting again, flip back to online promptly
      if (now - prev >= PRESENCE_IDLE_AFTER_MS) {
        pushPresence('online');
      }
    };

    const onVisibilityChange = () => {
      if (document.visibilityState === 'hidden') {
        pushPresence('idle');
      } else {
        lastInteractionRef.current = Date.now();
        pushPresence('online');
      }
    };

    const onPageHide = () => {
      void markUserOffline(uid);
    };

    window.addEventListener('pointerdown', onInteract, { passive: true });
    window.addEventListener('keydown', onInteract, { passive: true });
    window.addEventListener('touchstart', onInteract, { passive: true });
    document.addEventListener('visibilitychange', onVisibilityChange);
    window.addEventListener('pagehide', onPageHide);

    const timer = window.setInterval(() => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
        // Don't burn Firestore writes while tab is in background
        return;
      }
      pushPresence();
    }, PRESENCE_HEARTBEAT_MS);

    return () => {
      window.clearInterval(timer);
      window.removeEventListener('pointerdown', onInteract);
      window.removeEventListener('keydown', onInteract);
      window.removeEventListener('touchstart', onInteract);
      document.removeEventListener('visibilitychange', onVisibilityChange);
      window.removeEventListener('pagehide', onPageHide);
    };
  }, [user, isDemo]);

  // Route changes -> update presence immediately and log navigation event (short debounce for deck hydration)
  useEffect(() => {
    if (!user || isDemo) return;
    lastInteractionRef.current = Date.now();

    const timer = window.setTimeout(() => {
      const st = latestStateRef.current;
      if (!st.user || st.isDemo) return;
      pushPresence('online');

      if (lastLoggedPathRef.current === st.pathname) return;
      lastLoggedPathRef.current = st.pathname;

      const routeInfo = describeRoute(st.pathname, st.decks);
      const displayName =
        st.metaDisplayName ||
        st.user.displayName ||
        st.user.email?.split('@')[0] ||
        'Collezionista';

      void logUserActivity({
        uid: st.user.uid,
        email: st.user.email || '',
        displayName,
        category: 'navigation',
        action: 'page_view',
        summary: `Aperto: ${routeInfo.section}`,
        detail: routeInfo.detail,
        path: st.pathname,
        syncPresenceAction: false,
      });
    }, 350);

    return () => window.clearTimeout(timer);
  }, [location.pathname, user, isDemo]);

  // Sync updated vault stats / displayName / deck title into presence (debounced)
  useEffect(() => {
    if (!user || isDemo) return;
    const timer = window.setTimeout(() => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      pushPresence();
    }, 1500);
    return () => window.clearTimeout(timer);
  }, [metaDisplayName, cardsCount, decksCount, wishlistCount, user, isDemo]);

  return null;
};

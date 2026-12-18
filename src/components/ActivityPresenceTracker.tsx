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
  setTelemetryConsentRuntime,
  writeUserPresence,
} from '../lib/activityTracker';
import type { PresenceStatus } from '../types/monitoring';

/**
 * Headless component mounted inside Layout that keeps the authenticated user's
 * live presence document and navigation activity stream up to date in Firestore
 * ONLY when the user has explicitly opted in (`meta.telemetryConsent === true`).
 */
export const ActivityPresenceTracker: React.FC = () => {
  const location = useLocation();
  const user = useVaultStore((s) => s.user);
  const emailVerified = useVaultStore((s) => s.emailVerified);
  const userUid = user?.uid ?? null;
  const isDemo = useVaultStore((s) => s.isDemo);
  const metaHydrated = useVaultStore((s) => s.metaHydrated);
  const telemetryConsent = useVaultStore((s) => Boolean(s.meta.telemetryConsent));
  const metaDisplayName = useVaultStore((s) => s.meta.displayName);
  const collectionRowCount = useVaultStore((s) => s.collection.length);
  const decksCount = useVaultStore((s) => s.decks.length);
  const wishlistCount = useVaultStore((s) => s.wishlist.length);

  const trackingActive = Boolean(
    userUid && emailVerified && !isDemo && metaHydrated && telemetryConsent
  );

  const lastInteractionRef = useRef<number>(Date.now());
  const sessionLoggedUidRef = useRef<string | null>(null);
  const lastLoggedPathRef = useRef<string>('');
  const lastSentStatusRef = useRef<PresenceStatus | null>(null);
  const lastStatsKeyRef = useRef<string>('');
  const latestStateRef = useRef({
    user,
    emailVerified,
    isDemo,
    trackingActive,
    metaDisplayName,
    pathname: location.pathname,
  });

  // Keep latest state synced inside an effect (never mutate refs during render)
  useEffect(() => {
    latestStateRef.current = {
      user,
      emailVerified,
      isDemo,
      trackingActive,
      metaDisplayName,
      pathname: location.pathname,
    };
  }, [user, emailVerified, isDemo, trackingActive, metaDisplayName, location.pathname]);

  // Synchronize runtime opt-in gate with store consent
  useEffect(() => {
    setTelemetryConsentRuntime(trackingActive);
  }, [trackingActive]);

  const pushPresence = (forcedStatus?: PresenceStatus) => {
    const st = latestStateRef.current;
    if (!st.user || !st.emailVerified || st.isDemo || !st.trackingActive) return;

    const now = Date.now();
    const isHidden =
      typeof document !== 'undefined' && document.visibilityState === 'hidden';
    const isIdleByTime = now - lastInteractionRef.current >= PRESENCE_IDLE_AFTER_MS;
    const status: PresenceStatus =
      forcedStatus ?? (isHidden || isIdleByTime ? 'idle' : 'online');

    // Avoid repeated idle heartbeat writes when user is already marked idle
    if (!forcedStatus && status === 'idle' && lastSentStatusRef.current === 'idle') {
      return;
    }
    lastSentStatusRef.current = status;

    const vault = useVaultStore.getState();
    const totalCardsCount = vault.collection.reduce((sum, c) => sum + (c.qty || 1), 0);
    const routeInfo = describeRoute(st.pathname, vault.decks);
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
      cardsCount: totalCardsCount,
      decksCount: vault.decks.length,
      wishlistCount: vault.wishlist.length,
    });
  };

  // Session lifecycle + user interaction + visibility + heartbeat (opt-in only)
  useEffect(() => {
    if (!trackingActive || !userUid) {
      sessionLoggedUidRef.current = null;
      lastLoggedPathRef.current = '';
      lastSentStatusRef.current = null;
      return;
    }

    setTelemetryConsentRuntime(true);
    const uid = userUid;
    if (sessionLoggedUidRef.current !== uid) {
      resetTabSession();
      sessionLoggedUidRef.current = uid;
      lastLoggedPathRef.current = latestStateRef.current.pathname;
      lastSentStatusRef.current = null;
      lastInteractionRef.current = Date.now();

      const st = latestStateRef.current;
      const displayName =
        st.metaDisplayName ||
        st.user?.displayName ||
        st.user?.email?.split('@')[0] ||
        'Collezionista';

      pushPresence('online');
      lastStatsKeyRef.current = `${st.metaDisplayName}|${useVaultStore.getState().collection.length}|${useVaultStore.getState().decks.length}|${useVaultStore.getState().wishlist.length}`;
      if (st.emailVerified) {
        const vaultDecks = useVaultStore.getState().decks;
        void logUserActivity({
          uid,
          email: st.user?.email || '',
          displayName,
          category: 'auth',
          action: 'session_start',
          summary: 'Accesso ad Arcane Vault',
          detail: describeRoute(st.pathname, vaultDecks).section,
          path: st.pathname,
          syncPresenceAction: false,
        });
      }
    }

    const onInteract = () => {
      const prev = lastInteractionRef.current;
      const now = Date.now();
      lastInteractionRef.current = now;
      if (now - prev >= PRESENCE_IDLE_AFTER_MS || lastSentStatusRef.current === 'idle') {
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
      if (latestStateRef.current.emailVerified) {
        void markUserOffline(uid);
      }
    };

    window.addEventListener('pointerdown', onInteract, { passive: true });
    window.addEventListener('keydown', onInteract, { passive: true });
    window.addEventListener('touchstart', onInteract, { passive: true });
    document.addEventListener('visibilitychange', onVisibilityChange);
    window.addEventListener('pagehide', onPageHide);

    const timer = window.setInterval(() => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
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
  }, [trackingActive, userUid]);

  // Route changes -> update presence and log navigation event
  useEffect(() => {
    if (!trackingActive || !userUid) return;
    lastInteractionRef.current = Date.now();

    const timer = window.setTimeout(() => {
      const st = latestStateRef.current;
      if (!st.user || st.isDemo || !st.trackingActive) return;

      if (lastLoggedPathRef.current === st.pathname) return;
      lastLoggedPathRef.current = st.pathname;
      pushPresence('online');

      const routeInfo = describeRoute(st.pathname, useVaultStore.getState().decks);
      const displayName =
        st.metaDisplayName ||
        st.user.displayName ||
        st.user.email?.split('@')[0] ||
        'Collezionista';

      if (st.emailVerified) {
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
      }
    }, 350);

    return () => window.clearTimeout(timer);
  }, [location.pathname, trackingActive, userUid]);

  // Sync updated vault stats / displayName into presence (debounced; skips initial mount already sent by session_start)
  useEffect(() => {
    if (!trackingActive || !userUid) return;
    const statsKey = `${metaDisplayName}|${collectionRowCount}|${decksCount}|${wishlistCount}`;
    if (lastStatsKeyRef.current === statsKey) return;
    const timer = window.setTimeout(() => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      lastStatsKeyRef.current = statsKey;
      pushPresence();
    }, 1500);
    return () => window.clearTimeout(timer);
  }, [metaDisplayName, collectionRowCount, decksCount, wishlistCount, trackingActive, userUid]);

  return null;
};

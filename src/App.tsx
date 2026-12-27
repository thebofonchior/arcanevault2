import React, { Component, Suspense, lazy, useEffect, useRef, useState, type ErrorInfo, type ReactNode } from 'react';
import { BrowserRouter, Link, Route, Routes, useLocation } from 'react-router-dom';
import { onAuthStateChanged, onIdTokenChanged } from 'firebase/auth';
import { AlertTriangle, Compass, Loader2, RefreshCw, Sparkles } from 'lucide-react';
import {
  auth,
  initAppCheckIfConfigured,
  reconnectFirestoreNetwork,
  resolveGoogleRedirectResult,
} from './lib/firebase';
import { subscribeSessionEvents } from './lib/sessionCleanup';
import { attemptSafeChunkReload, isChunkLoadError } from './lib/chunkRecovery';
import { PENDING_INVITE_STORAGE_KEY, parseInviteCodeFromSearch } from './lib/friendInviteLink';
import { getLoadedFriendsStore } from './lib/friendsStoreBridge';
import { useVaultStore } from './store/useVaultStore';

const Layout = lazy(() => import('./components/Layout').then((m) => ({ default: m.Layout })));
const AuthGate = lazy(() => import('./components/AuthGate').then((m) => ({ default: m.AuthGate })));

let googleRedirectResultPromise: ReturnType<typeof resolveGoogleRedirectResult> | null = null;
function getGoogleRedirectResultOnce(): ReturnType<typeof resolveGoogleRedirectResult> {
  if (!googleRedirectResultPromise) {
    googleRedirectResultPromise = resolveGoogleRedirectResult();
  }
  return googleRedirectResultPromise;
}

const HomePage = lazy(() => import('./pages/HomePage').then((m) => ({ default: m.HomePage })));
const CollectionPage = lazy(() =>
  import('./pages/CollectionPage').then((m) => ({ default: m.CollectionPage }))
);
const DecksPage = lazy(() => import('./pages/DecksPage').then((m) => ({ default: m.DecksPage })));
const AiDeckBuilderPage = lazy(() =>
  import('./pages/AiDeckBuilderPage').then((m) => ({ default: m.AiDeckBuilderPage }))
);
const DeckDetailPage = lazy(() =>
  import('./pages/DeckDetailPage').then((m) => ({ default: m.DeckDetailPage }))
);
const SearchPage = lazy(() =>
  import('./pages/SearchPage').then((m) => ({ default: m.SearchPage }))
);
const WishlistPage = lazy(() =>
  import('./pages/WishlistPage').then((m) => ({ default: m.WishlistPage }))
);
const CompanionPage = lazy(() =>
  import('./pages/CompanionPage').then((m) => ({ default: m.CompanionPage }))
);
const ArenaPage = lazy(() =>
  import('./pages/ArenaPage').then((m) => ({ default: m.ArenaPage }))
);
const FriendsPage = lazy(() =>
  import('./pages/FriendsPage').then((m) => ({ default: m.FriendsPage }))
);
const StatsPage = lazy(() => import('./pages/StatsPage').then((m) => ({ default: m.StatsPage })));
const ImportExportPage = lazy(() =>
  import('./pages/ImportExportPage').then((m) => ({ default: m.ImportExportPage }))
);
const PublicDeckSharePage = lazy(() =>
  import('./pages/PublicDeckSharePage').then((m) => ({ default: m.PublicDeckSharePage }))
);
const AdminMonitorPage = lazy(() =>
  import('./pages/AdminMonitorPage').then((m) => ({ default: m.AdminMonitorPage }))
);
const LegalPage = lazy(() => import('./pages/LegalPage').then((m) => ({ default: m.LegalPage })));

const PageLoader: React.FC = () => (
  <div className="min-h-[45vh] flex items-center justify-center gap-2 text-xs text-slate-400">
    <Loader2 className="w-4 h-4 animate-spin text-indigo-400" />
    Caricamento sezione...
  </div>
);

const NotFoundPage: React.FC = () => (
  <div className="min-h-[55vh] flex items-center justify-center p-4">
    <div className="max-w-md w-full vault-panel rounded-2xl p-6 text-center space-y-4">
      <div className="mx-auto w-12 h-12 rounded-2xl bg-indigo-500/15 border border-indigo-400/30 flex items-center justify-center">
        <Compass className="w-6 h-6 text-indigo-300" />
      </div>
      <h1 className="font-display text-xl font-bold text-white">Pagina non trovata</h1>
      <p className="text-xs text-slate-400 leading-relaxed">
        Il percorso richiesto non esiste o è stato spostato.
      </p>
      <Link
        to="/"
        className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-semibold transition"
      >
        Torna alla Home
      </Link>
    </div>
  </div>
);

class AppErrorBoundary extends Component<
  { children: ReactNode; resetKey?: string },
  { hasError: boolean; message: string }
> {
  constructor(props: { children: ReactNode; resetKey?: string }) {
    super(props);
    this.state = { hasError: false, message: '' };
  }

  static getDerivedStateFromError(error: Error): { hasError: boolean; message: string } {
    return {
      hasError: true,
      message: error?.message || 'Si è verificato un errore imprevisto.',
    };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('[ArcaneVault ErrorBoundary]', error, info.componentStack);
    if (isChunkLoadError(error)) {
      attemptSafeChunkReload();
    }
  }

  componentDidUpdate(prevProps: { resetKey?: string }) {
    if (prevProps.resetKey !== this.props.resetKey && this.state.hasError) {
      this.setState({ hasError: false, message: '' });
    }
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="min-h-screen mobile-tablet:min-h-dvh av-safe-all bg-[#0a0b10] flex items-center justify-center p-6 text-slate-200">
          <div className="max-w-md w-full vault-panel rounded-2xl p-6 text-center space-y-4 border border-rose-500/30">
            <div className="mx-auto w-12 h-12 rounded-2xl bg-rose-500/15 border border-rose-500/30 flex items-center justify-center">
              <AlertTriangle className="w-6 h-6 text-rose-400" />
            </div>
            <h1 className="font-display text-xl font-bold text-white">Qualcosa è andato storto</h1>
            <p className="text-xs text-slate-400 leading-relaxed">
              Si è verificato un errore di caricamento o rendering. Ricarica la pagina per ripristinare Arcane Vault.
            </p>
            {import.meta.env.DEV && this.state.message && (
              <pre className="text-[10px] text-rose-300/90 bg-slate-950/70 border border-rose-500/20 rounded-xl p-2.5 text-left overflow-x-auto max-h-32">
                {this.state.message}
              </pre>
            )}
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-semibold cursor-pointer"
            >
              <RefreshCw className="w-3.5 h-3.5" /> Ricarica Applicazione
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

const ProtectedShell: React.FC = () => {
  const location = useLocation();
  const authReady = useVaultStore((s) => s.authReady);
  const user = useVaultStore((s) => s.user);
  const isDemo = useVaultStore((s) => s.isDemo);

  // Preserve friend invite code across login / Google OAuth redirect / mobile email verification tabs (30 min TTL)
  useEffect(() => {
    const code = parseInviteCodeFromSearch(location.search);
    if (code && !user) {
      try {
        sessionStorage.setItem(PENDING_INVITE_STORAGE_KEY, code);
      } catch {
        // Ignore storage restrictions
      }
      try {
        localStorage.setItem(
          PENDING_INVITE_STORAGE_KEY,
          JSON.stringify({ code, savedAt: Date.now() })
        );
      } catch {
        // Ignore storage restrictions
      }
    }
  }, [location.search, user]);

  if (!authReady) {
    return (
      <div className="min-h-screen mobile-tablet:min-h-dvh av-safe-all bg-[#0a0b10] flex flex-col items-center justify-center gap-3 text-slate-300">
        <div className="w-12 h-12 rounded-2xl bg-indigo-500/20 border border-indigo-400/30 flex items-center justify-center">
          <Sparkles className="w-6 h-6 text-indigo-300" />
        </div>
        <div className="flex items-center gap-2 text-xs text-slate-400">
          <Loader2 className="w-4 h-4 animate-spin text-indigo-400" />
          Inizializzazione Arcane Vault 2.0...
        </div>
      </div>
    );
  }

  if (!user && !isDemo) {
    return (
      <Suspense fallback={<PageLoader />}>
        <AuthGate />
      </Suspense>
    );
  }

  return (
    <Suspense fallback={<PageLoader />}>
      <Layout />
    </Suspense>
  );
};

const GlobalToastStack: React.FC = () => {
  const toasts = useVaultStore((s) => s.toasts);
  const removeToast = useVaultStore((s) => s.removeToast);
  const popoverRef = useRef<HTMLDivElement | null>(null);
  const lastTopIdRef = useRef<string>('');
  const latestToast = toasts[toasts.length - 1];

  // Show Popover in Top Layer without tearing down / re-showing on every dismissal;
  // only re-promote when a brand new toast arrives while a native <dialog> may be open.
  useEffect(() => {
    const el = popoverRef.current as (HTMLDivElement & { showPopover?: () => void; hidePopover?: () => void }) | null;
    if (!el || typeof el.showPopover !== 'function') return;
    try {
      const topId = latestToast?.id || '';
      const isNewTop = Boolean(topId && topId !== lastTopIdRef.current);
      lastTopIdRef.current = topId;
      if (toasts.length > 0) {
        if (!el.matches(':popover-open')) {
          el.showPopover();
        } else if (isNewTop && document.querySelector('dialog[open]')) {
          el.hidePopover();
          el.showPopover();
        }
      } else if (el.matches(':popover-open')) {
        el.hidePopover();
      }
    } catch {
      // Ignore environments without Popover API support
    }
  }, [toasts.length, latestToast?.id]);

  const latestNonErrorToast = [...toasts].reverse().find((t) => t.type !== 'error');
  const latestErrorToast = [...toasts].reverse().find((t) => t.type === 'error');

  return (
    <>
      {/* Dedicated screen-reader live regions (single announcement per toast; assertive role="alert" for errors) */}
      <div className="sr-only" role="status" aria-live="polite" aria-atomic="true">
        {latestNonErrorToast ? latestNonErrorToast.message : ''}
      </div>
      <div className="sr-only" role="alert" aria-live="assertive" aria-atomic="true">
        {latestErrorToast ? latestErrorToast.message : ''}
      </div>
      <div
        ref={popoverRef}
        popover="manual"
        className={`fixed inset-auto bottom-4 right-4 max-lg:bottom-[calc(4.85rem+env(safe-area-inset-bottom,0px))] max-lg:left-3 max-lg:right-3 max-lg:max-w-none z-[80] flex flex-col gap-2 max-w-sm no-print bg-transparent border-0 p-0 m-0 overflow-visible ${
          toasts.length === 0 ? 'pointer-events-none opacity-0' : ''
        }`}
      >
        {toasts.map((t) => (
          <div
            key={t.id}
            className={`px-3.5 py-2.5 rounded-xl border text-xs font-medium shadow-xl backdrop-blur-md flex items-center justify-between gap-2 transition ${
              t.type === 'success'
                ? 'bg-emerald-950/90 border-emerald-500/40 text-emerald-100'
                : t.type === 'error'
                ? 'bg-rose-950/90 border-rose-500/40 text-rose-100'
                : t.type === 'warning'
                ? 'bg-amber-950/90 border-amber-500/40 text-amber-100'
                : 'bg-slate-900/95 border-indigo-500/40 text-slate-100'
            }`}
          >
            <span className="flex-1">{t.message}</span>
            <button
              type="button"
              onClick={() => removeToast(t.id)}
              aria-label="Chiudi notifica"
              className="text-current/70 hover:text-current text-xs font-bold px-1.5 py-0.5 rounded-md hover:bg-white/10 cursor-pointer shrink-0"
            >
              ✕
            </button>
          </div>
        ))}
      </div>
    </>
  );
};

const PwaUpdateBanner: React.FC = () => {
  const [applyFn, setApplyFn] = useState<(() => void) | null>(null);

  useEffect(() => {
    const onUpdate = (ev: Event) => {
      const detail = (ev as CustomEvent<{ applyUpdate?: () => void }>).detail;
      if (typeof detail?.applyUpdate === 'function') {
        setApplyFn(() => detail.applyUpdate!);
      }
    };
    window.addEventListener('av2:sw-update-available', onUpdate);
    return () => window.removeEventListener('av2:sw-update-available', onUpdate);
  }, []);

  if (!applyFn) return null;

  return (
    <div
      role="status"
      className="fixed bottom-4 left-4 max-lg:bottom-[calc(4.85rem+env(safe-area-inset-bottom,0px))] max-lg:left-3 max-lg:right-3 z-[45] px-3.5 py-2.5 rounded-xl bg-indigo-950/95 border border-indigo-400/50 text-indigo-100 text-xs shadow-2xl backdrop-blur-md flex items-center justify-between gap-3 max-w-sm no-print"
    >
      <span className="font-medium">Nuova versione di Arcane Vault disponibile.</span>
      <div className="flex items-center gap-1.5 shrink-0">
        <button
          type="button"
          onClick={() => applyFn()}
          className="px-2.5 py-1 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white font-semibold cursor-pointer"
        >
          Aggiorna
        </button>
        <button
          type="button"
          onClick={() => setApplyFn(null)}
          aria-label="Rimanda aggiornamento"
          className="text-indigo-200/70 hover:text-white px-1 py-0.5 cursor-pointer"
        >
          ✕
        </button>
      </div>
    </div>
  );
};

export const App: React.FC = () => {
  const setAuthUser = useVaultStore((s) => s.setAuthUser);
  const setAuthRedirectError = useVaultStore((s) => s.setAuthRedirectError);

  useEffect(() => {
    let active = true;
    initAppCheckIfConfigured();
    void getGoogleRedirectResultOnce().then((res) => {
      if (!active) return;
      if (res.error) {
        setAuthRedirectError(res.error);
      }
    });
    let lastTokenClaimKey = '';
    const unsub = onAuthStateChanged(auth, (u) => {
      if (u) setAuthRedirectError(null);
      else lastTokenClaimKey = '';
      setAuthUser(u);
    });
    const unsubIdToken = onIdTokenChanged(auth, (u) => {
      if (!u) {
        lastTokenClaimKey = '';
        return;
      }
      if (typeof u.getIdTokenResult !== 'function') return;
      void u
        .getIdTokenResult(false)
        .then((res) => {
          if (!active || auth.currentUser?.uid !== u.uid) return;
          const claimKey = `${u.uid}|${Boolean(u.emailVerified)}|${res.claims?.admin === true}`;
          if (lastTokenClaimKey && claimKey !== lastTokenClaimKey) {
            setAuthUser(u);
          }
          lastTokenClaimKey = claimKey;
        })
        .catch(() => {});
    });
    const unsubSessionEvents = subscribeSessionEvents((evt) => {
      if (evt.type === 'account-deleting' || evt.type === 'account-deleted' || evt.type === 'signed-out') {
        useVaultStore.getState().detachForCrossTabAccountDeletion(evt.uid);
      }
    });
    const onUnhandledRejection = (event: PromiseRejectionEvent) => {
      console.error('[ArcaneVault UnhandledRejection]', event.reason);
    };
    const triggerBackgroundSyncRecovery = (resetConnection: boolean, forceServerRefresh = false) => {
      const st = useVaultStore.getState();
      if (!st.user || st.isDemo) return;
      const streamsDegraded =
        st.syncHasPendingWrites ||
        st.syncFromCache ||
        st.syncStatus === 'error' ||
        st.syncStatus === 'offline' ||
        st.syncStatus === 'pending';
      // Spark Free Plan quota protection: when live listeners are already healthy ('synced'),
      // ONLY ensure the network channel is active (0 extra Firestore reads!) instead of re-fetching the entire vault.
      if (streamsDegraded || forceServerRefresh) {
        void st.forceCloudSync({ silent: true, resetConnection: resetConnection || st.syncStatus === 'error' });
      } else {
        void reconnectFirestoreNetwork(false);
      }
      const friendsStore = getLoadedFriendsStore();
      if (friendsStore && st.emailVerified) {
        const friendsSt = friendsStore.getState();
        if (friendsSt.error || friendsSt.profileError) {
          friendsSt.stopListening();
          friendsSt.startListening(st.user.uid);
        }
      }
    };
    const onOnline = () => triggerBackgroundSyncRecovery(false, false);
    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        triggerBackgroundSyncRecovery(false, false);
      }
    };
    const onPageShow = (event: PageTransitionEvent) => {
      if (event.persisted) {
        // Spark Free Plan protection: reconnect transport without forcing a full 4-collection re-read unless degraded
        triggerBackgroundSyncRecovery(true, false);
      }
    };
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      const st = useVaultStore.getState();
      if (st.user && !st.isDemo && st.syncHasPendingWrites) {
        event.preventDefault();
        event.returnValue = '';
      }
    };
    window.addEventListener('unhandledrejection', onUnhandledRejection);
    window.addEventListener('online', onOnline);
    document.addEventListener('visibilitychange', onVisibilityChange);
    window.addEventListener('pageshow', onPageShow);
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => {
      active = false;
      unsub();
      unsubIdToken();
      unsubSessionEvents();
      window.removeEventListener('unhandledrejection', onUnhandledRejection);
      window.removeEventListener('online', onOnline);
      document.removeEventListener('visibilitychange', onVisibilityChange);
      window.removeEventListener('pageshow', onPageShow);
      window.removeEventListener('beforeunload', onBeforeUnload);
      useVaultStore.getState().detachVaultListeners();
    };
  }, [setAuthUser, setAuthRedirectError]);

  return (
    <AppErrorBoundary>
      <BrowserRouter>
        <AppRoutes />
        <PwaUpdateBanner />
        <GlobalToastStack />
      </BrowserRouter>
    </AppErrorBoundary>
  );
};

const AppRoutes: React.FC = () => {
  const location = useLocation();
  useEffect(() => {
    window.scrollTo({ top: 0, left: 0, behavior: 'instant' as ScrollBehavior });
  }, [location.pathname]);
  return (
    <AppErrorBoundary resetKey={location.pathname}>
      <Suspense fallback={<PageLoader />}>
        <Routes>
          {/* Public routes (no login required) */}
          <Route path="/share/:shareId" element={<PublicDeckSharePage />} />
          <Route path="/privacy" element={<LegalPage initialTab="privacy" />} />
          <Route path="/terms" element={<LegalPage initialTab="terms" />} />
          <Route path="/legal" element={<LegalPage initialTab="legal" />} />

          {/* Authenticated / Demo App */}
          <Route element={<ProtectedShell />}>
            <Route path="/" element={<HomePage />} />
            <Route path="/collection" element={<CollectionPage />} />
            <Route path="/decks" element={<DecksPage />} />
            <Route path="/decks/ai-builder" element={<AiDeckBuilderPage />} />
            <Route path="/decks/:deckId" element={<DeckDetailPage />} />
            <Route path="/search" element={<SearchPage />} />
            <Route path="/wishlist" element={<WishlistPage />} />
            <Route path="/companion" element={<CompanionPage />} />
            <Route path="/arena" element={<ArenaPage />} />
            <Route path="/arena/:roomCode" element={<ArenaPage />} />
            <Route path="/friends" element={<FriendsPage />} />
            <Route path="/stats" element={<StatsPage />} />
            <Route path="/import-export" element={<ImportExportPage />} />
            <Route path="/admin" element={<AdminMonitorPage />} />
            <Route path="*" element={<NotFoundPage />} />
          </Route>
        </Routes>
      </Suspense>
    </AppErrorBoundary>
  );
};

export default App;

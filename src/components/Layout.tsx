import React, { Suspense, lazy, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Link, NavLink, Outlet, useLocation } from 'react-router-dom';
import {
  Home,
  Library,
  Layers,
  Search,
  Star,
  BarChart3,
  ArrowLeftRight,
  Plus,
  Sparkles,
  LogOut,
  Cloud,
  CloudOff,
  Loader2,
  Menu,
  X,
  AlertTriangle,
  Bell,
  ExternalLink,
  Pencil,
  Swords,
  Flame,
  Radio,
  MoreHorizontal,
  Wand2,
  Shield,
  Users,
  RefreshCw,
  ChevronDown,
} from 'lucide-react';
import { useVaultStore } from '../store/useVaultStore';
import { useFriendsStore } from '../store/useFriendsStore';
import { useArenaStore } from '../store/useArenaStore';
import { logoutUser } from '../lib/firebase';
import { checkIsAdminUser, isAdminUser } from '../lib/adminConfig';
import { logUserActivity, markUserOffline } from '../lib/activityTracker';
import {
  buildCardmarketSearchUrl,
  formatEur,
  getCardImageUrl,
  handleCardImgError,
  sanitizeDomainHttpsUrl,
} from '../lib/mtgUtils';
import { useDeviceMode } from '../lib/useDeviceMode';
import { ActivityPresenceTracker } from './ActivityPresenceTracker';
import { FriendsSyncTracker } from './FriendsSyncTracker';
import { ArenaInviteTracker } from './ArenaInviteTracker';
import { GlobalKpiBar } from './GlobalKpiBar';
import { LegalFooter } from './LegalFooter';
import { attemptSafeChunkReload, isChunkLoadError } from '../lib/chunkRecovery';
import { broadcastSessionEvent } from '../lib/sessionCleanup';
import { computeVisibleDesktopNavCount } from '../lib/navbarLayout';

const CardAddModal = lazy(() =>
  import('./CardAddModal').then((m) => ({ default: m.CardAddModal }))
);
const NicknameModal = lazy(() =>
  import('./NicknameModal').then((m) => ({ default: m.NicknameModal }))
);
const CardmarketDealsModal = lazy(() =>
  import('./CardmarketDealsModal').then((m) => ({ default: m.CardmarketDealsModal }))
);
const PrivacyAccountModal = lazy(() =>
  import('./PrivacyAccountModal').then((m) => ({ default: m.PrivacyAccountModal }))
);

const PageLoader: React.FC = () => (
  <div className="min-h-[45vh] flex items-center justify-center gap-2 text-xs text-slate-400">
    <Loader2 className="w-4 h-4 animate-spin text-indigo-400" />
    Caricamento sezione...
  </div>
);

class RouteErrorBoundary extends React.Component<
  { routeKey: string; children: React.ReactNode },
  { hasError: boolean; message: string; isChunkError: boolean }
> {
  constructor(props: { routeKey: string; children: React.ReactNode }) {
    super(props);
    this.state = { hasError: false, message: '', isChunkError: false };
  }
  static getDerivedStateFromError(error: Error) {
    return {
      hasError: true,
      message: error?.message || 'Errore imprevisto nella sezione.',
      isChunkError: isChunkLoadError(error),
    };
  }
  componentDidCatch(error: Error, info: React.ErrorInfo) {
    console.error('[ArcaneVault RouteErrorBoundary]', this.props.routeKey, error, info.componentStack);
    if (isChunkLoadError(error)) {
      attemptSafeChunkReload();
    }
  }
  componentDidUpdate(prevProps: { routeKey: string }) {
    if (prevProps.routeKey !== this.props.routeKey && this.state.hasError) {
      this.setState({ hasError: false, message: '', isChunkError: false });
    }
  }
  render() {
    if (this.state.hasError) {
      return (
        <div className="vault-panel rounded-2xl p-6 my-4 text-center space-y-3 border border-rose-500/35">
          <AlertTriangle className="w-8 h-8 text-rose-400 mx-auto" aria-hidden="true" />
          <h2 className="font-display text-lg font-bold text-white">
            {this.state.isChunkError
              ? 'Nuova versione disponibile'
              : 'Errore nel caricamento di questa sezione'}
          </h2>
          <p className="text-xs text-slate-400 max-w-md mx-auto">
            {this.state.isChunkError
              ? 'È stato pubblicato un aggiornamento dell’app. Ricarica la pagina per caricare i file aggiornati.'
              : 'Si è verificato un errore durante il caricamento di questa sezione. Puoi ricaricare la pagina o navigare dal menu in alto.'}
          </p>
          {import.meta.env.DEV && this.state.message && (
            <pre className="text-[10px] text-rose-300/90 bg-slate-950/70 border border-rose-500/20 rounded-xl p-2.5 text-left overflow-x-auto max-w-md mx-auto max-h-28">
              {this.state.message}
            </pre>
          )}
          <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-semibold cursor-pointer"
            >
              Ricarica pagina
            </button>
            {!this.state.isChunkError && (
              <button
                type="button"
                onClick={() => this.setState({ hasError: false, message: '', isChunkError: false })}
                className="px-4 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-semibold cursor-pointer"
              >
                Riprova sezione
              </button>
            )}
            <Link
              to="/"
              onClick={() => this.setState({ hasError: false, message: '', isChunkError: false })}
              className="px-4 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-semibold"
            >
              Torna alla Home
            </Link>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

const NAV_ITEMS = [
  { to: '/', label: 'Home', icon: Home, end: true },
  { to: '/collection', label: 'Collezione', icon: Library },
  { to: '/decks', label: 'Mazzi', icon: Layers },
  { to: '/search', label: 'Ricerca', icon: Search },
  { to: '/wishlist', label: 'Wishlist', icon: Star },
  { to: '/arena', label: 'Arena', icon: Flame },
  { to: '/companion', label: 'Companion', icon: Swords },
  { to: '/stats', label: 'Statistiche', icon: BarChart3 },
  { to: '/import-export', label: 'Importa / Esporta', icon: ArrowLeftRight },
];

export const Layout: React.FC = () => {
  const location = useLocation();
  const user = useVaultStore((s) => s.user);
  const emailVerified = useVaultStore((s) => s.emailVerified);
  const authRefreshNonce = useVaultStore((s) => s.authRefreshNonce);
  const isDemo = useVaultStore((s) => s.isDemo);
  const metaHydrated = useVaultStore((s) => s.metaHydrated);
  const metaDisplayName = useVaultStore((s) => s.meta.displayName);
  const nicknameConfirmed = useVaultStore((s) => s.meta.nicknameConfirmed);
  const wishlist = useVaultStore((s) => s.wishlist);
  const syncStatus = useVaultStore((s) => s.syncStatus);
  const syncFromCache = useVaultStore((s) => s.syncFromCache);
  const syncHasPendingWrites = useVaultStore((s) => s.syncHasPendingWrites);
  const manualSyncRunning = useVaultStore((s) => s.manualSyncRunning);
  const syncError = useVaultStore((s) => s.syncError);
  const forceCloudSync = useVaultStore((s) => s.forceCloudSync);
  const exitDemoMode = useVaultStore((s) => s.exitDemoMode);
  const setNickname = useVaultStore((s) => s.setNickname);
  const friendships = useFriendsStore((s) => s.friendships);
  const incomingArenaInvites = useArenaStore((s) => s.incomingInvites);
  const arenaPlayingStatus = useArenaStore((s) => s.roomState?.status);
  const pendingIncomingRequests = useMemo(() => {
    if (isDemo || !user) return 0;
    return friendships.filter((f) => f.status === 'pending' && f.recipientUid === user.uid).length;
  }, [isDemo, user, friendships]);
  const pendingArenaChallenges = isDemo || !user ? 0 : incomingArenaInvites.length;
  const isArenaTableFullBleed =
    location.pathname.startsWith('/arena/') ||
    (location.pathname === '/arena' && (arenaPlayingStatus === 'playing' || arenaPlayingStatus === 'finished'));

  const [addOpen, setAddOpen] = useState(false);
  const [mobileMenu, setMobileMenu] = useState(false);
  const [desktopMoreOpen, setDesktopMoreOpen] = useState(false);
  const [alertsOpen, setAlertsOpen] = useState(false);
  const [dealsModalOpen, setDealsModalOpen] = useState(false);
  const [editNicknameOpen, setEditNicknameOpen] = useState(false);
  const [privacyModalOpen, setPrivacyModalOpen] = useState(false);
  const bellRef = useRef<HTMLDivElement | null>(null);
  const headerRowRef = useRef<HTMLDivElement | null>(null);
  const brandRef = useRef<HTMLDivElement | null>(null);
  const actionsRef = useRef<HTMLDivElement | null>(null);
  const measureStripRef = useRef<HTMLDivElement | null>(null);
  const desktopMoreRef = useRef<HTMLDivElement | null>(null);
  const desktopMoreId = useId();
  const [visibleDesktopNavCount, setVisibleDesktopNavCount] = useState<number>(() => {
    if (typeof window === 'undefined') return 6;
    if (window.innerWidth >= 1440) return NAV_ITEMS.length;
    if (window.innerWidth >= 1280) return 7;
    return 6;
  });
  const drawerRef = useRef<HTMLDialogElement | null>(null);
  const drawerScrollerRef = useRef<HTMLDivElement | null>(null);
  const drawerSheetRef = useRef<HTMLElement | null>(null);
  const drawerOpeningRef = useRef(false);
  const drawerTimerRef = useRef<number | null>(null);
  const drawerCloseFallbackRef = useRef<number | null>(null);
  const { isCompactViewport } = useDeviceMode();

  const openDrawer = () => {
    const dialog = drawerRef.current;
    const scroller = drawerScrollerRef.current;
    const sheet = drawerSheetRef.current;
    if (!dialog || !scroller || !sheet) {
      setMobileMenu(true);
      return;
    }
    drawerOpeningRef.current = true;
    if (!dialog.open) {
      dialog.showModal();
    }
    setMobileMenu(true);
    scroller.scrollTo({ left: 0, behavior: 'instant' as ScrollBehavior });
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        if (!dialog.open) return;
        scroller.scrollTo({ left: sheet.offsetWidth, behavior: 'auto' });
      });
    });
    if (drawerTimerRef.current !== null) {
      window.clearTimeout(drawerTimerRef.current);
    }
    drawerTimerRef.current = window.setTimeout(() => {
      drawerOpeningRef.current = false;
      drawerTimerRef.current = null;
    }, 180);
  };

  useEffect(() => {
    return () => {
      if (drawerTimerRef.current !== null) {
        window.clearTimeout(drawerTimerRef.current);
      }
      if (drawerCloseFallbackRef.current !== null) {
        window.clearTimeout(drawerCloseFallbackRef.current);
      }
    };
  }, []);

  const closeDrawer = (instant = false) => {
    const dialog = drawerRef.current;
    const scroller = drawerScrollerRef.current;
    drawerOpeningRef.current = false;
    if (drawerTimerRef.current !== null) {
      window.clearTimeout(drawerTimerRef.current);
      drawerTimerRef.current = null;
    }
    if (drawerCloseFallbackRef.current !== null) {
      window.clearTimeout(drawerCloseFallbackRef.current);
      drawerCloseFallbackRef.current = null;
    }
    if (!dialog || !dialog.open) {
      setMobileMenu(false);
      return;
    }
    if (instant || !scroller || scroller.scrollLeft <= 2) {
      dialog.close();
      setMobileMenu(false);
      return;
    }
    scroller.scrollTo({ left: 0, behavior: 'auto' });
    // Safety fallback in case IntersectionObserver doesn't fire under reduced motion or rapid layout shifts
    drawerCloseFallbackRef.current = window.setTimeout(() => {
      drawerCloseFallbackRef.current = null;
      if (dialog.open) {
        dialog.close();
      }
      setMobileMenu(false);
    }, 260);
  };

  const needsFirstNickname = !isDemo && Boolean(user) && metaHydrated && !nicknameConfirmed;
  // Debounce full-width pending banner by 2.5s so fast optimistic writes (~150ms) never cause CLS page jump
  const [showPendingBanner, setShowPendingBanner] = useState(false);
  useEffect(() => {
    if (!syncHasPendingWrites || isDemo || !user || Boolean(syncError)) {
      setShowPendingBanner(false);
      return;
    }
    const timer = window.setTimeout(() => setShowPendingBanner(true), 2500);
    return () => window.clearTimeout(timer);
  }, [syncHasPendingWrites, isDemo, user, syncError]);

  const priceAlerts = useMemo(() => {
    return wishlist
      .filter((w) => (w.priceEur || 0) > 0)
      .map((w) => {
        const underTarget = Boolean(w.targetPriceEur && w.targetPriceEur > 0 && w.priceEur <= w.targetPriceEur);
        const base =
          w.initialPrice !== undefined && Number.isFinite(w.initialPrice) && w.initialPrice >= 0
            ? w.initialPrice
            : w.priceEur;
        const dropPct = base > 0 ? ((base - w.priceEur) / base) * 100 : 0;
        const bigDrop = dropPct >= 10;
        return { item: w, underTarget, dropPct, bigDrop };
      })
      .filter((x) => x.underTarget || x.bigDrop)
      .sort((a, b) => Number(b.underTarget) - Number(a.underTarget) || b.dropPct - a.dropPct);
  }, [wishlist]);

  useEffect(() => {
    closeDrawer(true);
    setDesktopMoreOpen(false);
  }, [location.pathname]);

  useEffect(() => {
    if (!desktopMoreOpen) return;
    const onDocDown = (e: PointerEvent) => {
      if (desktopMoreRef.current && !desktopMoreRef.current.contains(e.target as Node)) {
        setDesktopMoreOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setDesktopMoreOpen(false);
    };
    document.addEventListener('pointerdown', onDocDown);
    window.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('pointerdown', onDocDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [desktopMoreOpen]);

  useEffect(() => {
    if (!isCompactViewport) {
      closeDrawer(true);
    }
  }, [isCompactViewport]);

  // Modern swipe-to-dismiss native <dialog> drawer observer + scroll backdrop fallback (mobile/tablet only)
  useEffect(() => {
    if (!isCompactViewport && !mobileMenu) return;
    const dialog = drawerRef.current;
    const scroller = drawerScrollerRef.current;
    const sheet = drawerSheetRef.current;
    if (!dialog || !scroller || !sheet) return;

    const visibleThreshold = Math.max(0.01, 1 / Math.max(320, window.innerWidth));
    const observer = new IntersectionObserver(
      (entries) => {
        const entry = entries[entries.length - 1];
        if (!entry || !dialog.open) return;
        if (entry.intersectionRatio >= 0.35) {
          drawerOpeningRef.current = false;
          if (drawerTimerRef.current !== null) {
            window.clearTimeout(drawerTimerRef.current);
            drawerTimerRef.current = null;
          }
        }
        if (!drawerOpeningRef.current && entry.intersectionRatio < visibleThreshold) {
          dialog.close();
          setMobileMenu(false);
        }
      },
      { root: dialog, threshold: [visibleThreshold, 0.35, 0.99] }
    );
    observer.observe(sheet);

    const supportsScrollTimeline =
      typeof CSS !== 'undefined' && typeof CSS.supports === 'function' && CSS.supports('animation-timeline: scroll()');
    const onScroll = () => {
      if (supportsScrollTimeline) return;
      const w = Math.max(1, sheet.offsetWidth);
      const ratio = Math.min(1, Math.max(0, scroller.scrollLeft / w));
      dialog.style.setProperty('--av-drawer-backdrop', String(ratio));
    };
    scroller.addEventListener('scroll', onScroll, { passive: true });

    return () => {
      observer.disconnect();
      scroller.removeEventListener('scroll', onScroll);
    };
  }, [isCompactViewport, mobileMenu]);

  useEffect(() => {
    if (!alertsOpen) return;
    const onDocClick = (e: MouseEvent) => {
      if (bellRef.current && !bellRef.current.contains(e.target as Node)) {
        setAlertsOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setAlertsOpen(false);
    };
    document.addEventListener('mousedown', onDocClick);
    window.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDocClick);
      window.removeEventListener('keydown', onKey);
    };
  }, [alertsOpen]);

  // Global keyboard shortcut: '/' focuses the primary search input on the page (ignored when any modal is open)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== '/' || e.ctrlKey || e.metaKey || e.altKey) return;
      const target = e.target as HTMLElement | null;
      const tag = target?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target?.isContentEditable) return;
      if (document.querySelector('dialog[open], [role="dialog"], [role="alertdialog"], .fixed.inset-0.z-50')) return;
      const input = document.querySelector<HTMLInputElement>('main input[type="text"], main input[type="search"]');
      if (input) {
        e.preventDefault();
        input.focus();
        input.select();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const addToast = useVaultStore((s) => s.addToast);
  const [isAdmin, setIsAdmin] = useState<boolean>(() => !isDemo && isAdminUser(user));

  useEffect(() => {
    let alive = true;
    if (isDemo || !user || !emailVerified) {
      setIsAdmin(false);
      return;
    }
    checkIsAdminUser(user, authRefreshNonce > 0)
      .then((ok) => {
        if (alive) setIsAdmin(ok);
      })
      .catch(() => {
        if (alive) setIsAdmin(false);
      });
    return () => {
      alive = false;
    };
  }, [isDemo, user, emailVerified, authRefreshNonce]);

  const unverifiedEmail = !isDemo && Boolean(user) && !emailVerified;

  const navItems = useMemo(
    () =>
      isAdmin
        ? [...NAV_ITEMS, { to: '/admin', label: 'Live', icon: Radio }]
        : NAV_ITEMS,
    [isAdmin]
  );

  // Priority+ dynamic measurement: measures actual Brand, Actions (incl. "In invio" pill), and Nav link widths
  // via ResizeObserver + webfont load so nav links NEVER collide with header actions at any width, zoom, or role.
  const recomputeDesktopNav = useCallback(() => {
    const row = headerRowRef.current;
    const brand = brandRef.current;
    const actions = actionsRef.current;
    const strip = measureStripRef.current;
    if (!row || !brand || !actions || !strip) return;
    if (typeof window !== 'undefined' && window.innerWidth < 1024) return;

    const itemEls = strip.querySelectorAll<HTMLElement>('[data-measure-nav-item="1"]');
    const moreEl = strip.querySelector<HTMLElement>('[data-measure-nav-more="1"]');
    if (itemEls.length === 0) return;

    const itemWidths = Array.from(itemEls, (el) => Math.ceil(el.getBoundingClientRect().width));
    if (itemWidths.every((w) => w === 0)) return;
    const moreW = moreEl ? Math.ceil(moreEl.getBoundingClientRect().width) : 68;

    const rowStyle = window.getComputedStyle(row);
    const padX = (parseFloat(rowStyle.paddingLeft) || 0) + (parseFloat(rowStyle.paddingRight) || 0);
    const rowGap = parseFloat(rowStyle.columnGap || rowStyle.gap) || 8;
    const innerWidth = row.clientWidth - padX;
    const brandW = Math.ceil(brand.getBoundingClientRect().width);
    const actionsW = Math.ceil(actions.getBoundingClientRect().width);
    const availableNavWidth = innerWidth - brandW - actionsW - rowGap * 2;

    const nextCount = computeVisibleDesktopNavCount(itemWidths, availableNavWidth, moreW, 4, 12);
    setVisibleDesktopNavCount((prev) => (prev === nextCount ? prev : nextCount));
  }, []);

  useLayoutEffect(() => {
    recomputeDesktopNav();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => {
      recomputeDesktopNav();
    });
    if (headerRowRef.current) ro.observe(headerRowRef.current);
    if (brandRef.current) ro.observe(brandRef.current);
    if (actionsRef.current) ro.observe(actionsRef.current);
    if (measureStripRef.current) ro.observe(measureStripRef.current);
    let alive = true;
    if (typeof document !== 'undefined' && document.fonts?.ready) {
      void document.fonts.ready.then(() => {
        if (alive) recomputeDesktopNav();
      });
    }
    return () => {
      alive = false;
      ro.disconnect();
    };
  }, [
    recomputeDesktopNav,
    navItems,
    pendingArenaChallenges,
    pendingIncomingRequests,
    syncStatus,
    manualSyncRunning,
    metaDisplayName,
  ]);

  const safeVisibleDesktopCount = Math.min(navItems.length, Math.max(0, visibleDesktopNavCount));
  const desktopPrimaryNavItems = useMemo(
    () => navItems.slice(0, safeVisibleDesktopCount),
    [navItems, safeVisibleDesktopCount]
  );
  const desktopSecondaryNavItems = useMemo(
    () => navItems.slice(safeVisibleDesktopCount),
    [navItems, safeVisibleDesktopCount]
  );
  const isSecondaryNavActive = useMemo(
    () =>
      desktopSecondaryNavItems.some(({ to }) =>
        to === '/' ? location.pathname === '/' : location.pathname.startsWith(to)
      ),
    [desktopSecondaryNavItems, location.pathname]
  );

  useEffect(() => {
    if (desktopSecondaryNavItems.length === 0 && desktopMoreOpen) {
      setDesktopMoreOpen(false);
    }
  }, [desktopSecondaryNavItems.length, desktopMoreOpen]);

  const handleLogout = async () => {
    try {
      if (isDemo) {
        exitDemoMode();
      } else {
        const uid = user?.uid;
        if (user && emailVerified && (typeof navigator === 'undefined' || navigator.onLine !== false)) {
          // Bound telemetry writes so persistentLocalCache NEVER hangs logout while offline or on a stalled network
          const telemetryWork = (async () => {
            await logUserActivity({
              uid: user.uid,
              email: user.email || '',
              displayName: metaDisplayName || user.displayName || user.email?.split('@')[0] || 'Collezionista',
              category: 'auth',
              action: 'logout',
              summary: 'Disconnessione effettuata',
              path: location.pathname,
              syncPresenceAction: false,
            });
            await markUserOffline(user.uid);
          })().catch(() => {});
          await Promise.race([
            telemetryWork,
            new Promise<void>((resolve) => setTimeout(resolve, 1200)),
          ]);
        }
        try {
          broadcastSessionEvent('signed-out', uid);
        } catch {
          // non-fatal
        }
        await logoutUser();
      }
    } catch {
      addToast('Errore durante la disconnessione. Riprova.', 'error');
    }
  };

  const defaultAddTarget = location.pathname.startsWith('/wishlist') ? 'wishlist' : 'collection';
  const isOverflowRouteActive =
    location.pathname.startsWith('/wishlist') ||
    location.pathname.startsWith('/arena') ||
    location.pathname.startsWith('/companion') ||
    location.pathname.startsWith('/friends') ||
    location.pathname.startsWith('/stats') ||
    location.pathname.startsWith('/import-export') ||
    location.pathname.startsWith('/admin');

  return (
    <div className="min-h-screen mobile-tablet:min-h-dvh flex flex-col bg-[#0a0b10] text-slate-100 overflow-x-clip">
      {/* Top Navigation */}
      <header className="sticky top-0 z-40 border-b border-slate-800/80 bg-[#0d0f17]/90 backdrop-blur-md no-print av-safe-top">
        {/* Zero-footprint off-flow measurement strip for Priority+ desktop nav widths */}
        <div
          aria-hidden="true"
          className="hidden lg:block absolute top-0 left-0 w-0 h-0 overflow-hidden pointer-events-none invisible"
        >
          <div ref={measureStripRef} className="w-max flex items-center gap-1">
            {navItems.map(({ to, label, icon: Icon }) => (
              <span
                key={to}
                data-measure-nav-item="1"
                className="px-2 py-1.5 touch-device:px-3 touch-device:py-2.5 rounded-xl text-xs font-semibold flex items-center gap-1.5 whitespace-nowrap shrink-0 border border-transparent"
              >
                <Icon className="w-3.5 h-3.5 shrink-0" />
                <span>{label}</span>
                {to === '/arena' && pendingArenaChallenges > 0 && (
                  <span className="ml-0.5 px-1.5 py-0.2 rounded-full text-[9px] font-extrabold">
                    {pendingArenaChallenges}
                  </span>
                )}
              </span>
            ))}
            <span
              data-measure-nav-more="1"
              className="px-2 py-1.5 rounded-xl text-xs font-semibold flex items-center gap-1 whitespace-nowrap shrink-0 border border-transparent"
            >
              <span>Altro</span>
              <ChevronDown className="w-3.5 h-3.5 shrink-0" />
            </span>
          </div>
        </div>

        <div
          ref={headerRowRef}
          className="max-w-[1440px] mx-auto px-2.5 sm:px-3.5 xl:px-4 h-16 max-lg:h-14 flex items-center justify-between gap-2 xl:gap-3 av-safe-x"
        >
          {/* Brand */}
          <div ref={brandRef} className="flex items-center gap-2 sm:gap-2.5 min-w-0 flex-1 lg:flex-none lg:shrink-0">
            <NavLink to="/" aria-label="Arcane Vault — Home" className="w-8 h-8 sm:w-9 sm:h-9 shrink-0 rounded-xl bg-indigo-500/20 border border-indigo-400/40 flex items-center justify-center shadow shadow-indigo-500/20">
              <Sparkles className="w-4 h-4 sm:w-5 sm:h-5 text-indigo-300" aria-hidden="true" />
            </NavLink>
            <div className="leading-tight min-w-0">
              <NavLink to="/" className="font-display font-bold text-sm sm:text-base tracking-wide text-white hover:text-indigo-100 transition block truncate">
                Arcane Vault <span className="hidden min-[420px]:inline text-indigo-400 text-xs font-sans align-top">2.0</span>
              </NavLink>
              {isDemo ? (
                <div className="text-[10px] text-slate-400 hidden sm:block truncate">
                  Modalità Demo Locale
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => setEditNicknameOpen(true)}
                  title="Clicca per modificare il tuo nickname"
                  className="group hidden sm:inline-flex items-center gap-1 text-[10px] text-slate-400 hover:text-indigo-300 transition cursor-pointer max-w-full"
                >
                  <span className="truncate max-w-[140px]">
                    {metaDisplayName || user?.email}
                  </span>
                  <Pencil className="w-2.5 h-2.5 shrink-0 opacity-40 group-hover:opacity-100 transition" aria-hidden="true" />
                </button>
              )}
            </div>
          </div>

          {/* Desktop Nav: Priority+ auto-fitted inline links + accessible "Altro" disclosure for overflow items */}
          <nav aria-label="Navigazione principale" className="hidden lg:flex items-center gap-1 shrink-0 py-1">
            {desktopPrimaryNavItems.map(({ to, label, icon: Icon, end }) => (
              <NavLink
                key={to}
                to={to}
                end={end}
                className={({ isActive }) =>
                  `px-2 py-1.5 touch-device:px-3 touch-device:py-2.5 rounded-xl text-xs font-semibold flex items-center gap-1.5 whitespace-nowrap shrink-0 transition ${
                    isActive
                      ? to === '/admin'
                        ? 'bg-emerald-600/25 text-emerald-200 border border-emerald-500/40'
                        : 'bg-indigo-600/25 text-indigo-200 border border-indigo-500/40'
                      : to === '/admin'
                        ? 'text-emerald-300/80 hover:text-emerald-200 hover:bg-emerald-500/10 border border-emerald-500/20'
                        : 'text-slate-400 hover:text-white hover:bg-white/5 border border-transparent'
                  }`
                }
              >
                <Icon className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                <span>{label}</span>
                {to === '/arena' && pendingArenaChallenges > 0 && (
                  <span className="ml-0.5 px-1.5 py-0.2 rounded-full bg-amber-400 text-slate-950 text-[9px] font-extrabold">
                    {pendingArenaChallenges}
                  </span>
                )}
              </NavLink>
            ))}

            {/* Priority+ overflow disclosure for any links that do not fit inline */}
            {desktopSecondaryNavItems.length > 0 && (
              <div
                ref={desktopMoreRef}
                className="relative shrink-0"
                onBlur={(e) => {
                  if (
                    desktopMoreOpen &&
                    e.relatedTarget &&
                    desktopMoreRef.current &&
                    !desktopMoreRef.current.contains(e.relatedTarget as Node)
                  ) {
                    setDesktopMoreOpen(false);
                  }
                }}
              >
                <button
                  type="button"
                  aria-expanded={desktopMoreOpen}
                  aria-controls={desktopMoreId}
                  onClick={() => setDesktopMoreOpen((v) => !v)}
                  className={`px-2 py-1.5 rounded-xl text-xs font-semibold flex items-center gap-1 whitespace-nowrap shrink-0 transition cursor-pointer ${
                    isSecondaryNavActive || desktopMoreOpen
                      ? location.pathname.startsWith('/admin')
                        ? 'bg-emerald-600/25 text-emerald-200 border border-emerald-500/40'
                        : 'bg-indigo-600/25 text-indigo-200 border border-indigo-500/40'
                      : 'text-slate-400 hover:text-white hover:bg-white/5 border border-transparent'
                  }`}
                >
                  <span>Altro</span>
                  <ChevronDown
                    className={`w-3.5 h-3.5 shrink-0 transition-transform ${desktopMoreOpen ? 'rotate-180' : ''}`}
                    aria-hidden="true"
                  />
                </button>
                {desktopMoreOpen && (
                  <ul
                    id={desktopMoreId}
                    className="absolute right-0 mt-1.5 w-52 rounded-2xl bg-[#121521] border border-slate-700/80 shadow-2xl p-1.5 z-50 flex flex-col gap-0.5 list-none m-0"
                  >
                    {desktopSecondaryNavItems.map(({ to, label, icon: Icon, end }) => (
                      <li key={to}>
                        <NavLink
                          to={to}
                          end={end}
                          onClick={() => setDesktopMoreOpen(false)}
                          className={({ isActive }) =>
                            `px-3 py-2 rounded-xl text-xs font-semibold flex items-center justify-between gap-2 transition ${
                              isActive
                                ? to === '/admin'
                                  ? 'bg-emerald-600/25 text-emerald-200 border border-emerald-500/40'
                                  : 'bg-indigo-600/25 text-indigo-200 border border-indigo-500/40'
                                : to === '/admin'
                                  ? 'text-emerald-300/85 hover:text-emerald-200 hover:bg-emerald-500/10 border border-transparent'
                                  : 'text-slate-300 hover:text-white hover:bg-white/5 border border-transparent'
                            }`
                          }
                        >
                          <span className="flex items-center gap-2 min-w-0">
                            <Icon className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                            <span className="truncate">{label}</span>
                          </span>
                          {to === '/arena' && pendingArenaChallenges > 0 && (
                            <span className="px-1.5 py-0.2 rounded-full bg-amber-400 text-slate-950 text-[9px] font-extrabold shrink-0">
                              {pendingArenaChallenges}
                            </span>
                          )}
                        </NavLink>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )}
          </nav>

          {/* Actions */}
          <div ref={actionsRef} className="flex items-center gap-1 sm:gap-1.5 xl:gap-2 shrink-0">
            <button
              type="button"
              disabled={manualSyncRunning}
              onClick={() => {
                if (isDemo) {
                  setPrivacyModalOpen(true);
                  return;
                }
                void forceCloudSync({
                  resetConnection: true,
                });
              }}
              aria-label={
                syncStatus === 'demo'
                  ? 'Modalità Demo attiva (dati solo locali)'
                  : syncStatus === 'synced'
                  ? 'Sincronizzato con il Cloud — clicca per forzare l’aggiornamento dal server'
                  : syncStatus === 'pending'
                  ? 'Modifiche locali in invio al Cloud — clicca per forzare la sincronizzazione'
                  : syncStatus === 'offline'
                  ? 'Solo cache locale — clicca per riconnettere al Cloud'
                  : syncStatus === 'syncing'
                  ? 'Sincronizzazione con il Cloud in corso'
                  : 'Errore sincronizzazione — clicca per riprovare'
              }
              title={
                syncStatus === 'demo'
                  ? 'Modalità Demo (salvato solo in localStorage — i dati NON si sincronizzano tra dispositivi)'
                  : syncStatus === 'synced'
                  ? 'Sincronizzato con Firebase Cloud — clicca per forzare la verifica dal server'
                  : syncStatus === 'pending'
                  ? 'Modifiche locali in attesa di invio al Cloud — clicca per sincronizzare ora'
                  : syncStatus === 'offline'
                  ? 'Dati caricati da cache locale (server Cloud non ancora confermato) — clicca per riconnettere'
                  : syncStatus === 'syncing'
                  ? 'Sincronizzazione con Firebase Cloud in corso...'
                  : `${syncError || 'Errore sincronizzazione'} — clicca per riprovare`
              }
              className={`flex items-center gap-1.5 px-2 sm:px-2.5 py-1.5 sm:py-1 rounded-full text-[11px] font-medium border transition cursor-pointer disabled:opacity-60 ${
                syncStatus === 'demo'
                  ? 'bg-amber-500/15 border-amber-500/40 text-amber-300 hover:bg-amber-500/25'
                  : syncStatus === 'synced'
                  ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-300 hover:bg-emerald-500/20'
                  : syncStatus === 'syncing'
                  ? 'bg-indigo-500/10 border-indigo-500/30 text-indigo-300'
                  : syncStatus === 'pending' || syncStatus === 'offline'
                  ? 'bg-amber-500/15 border-amber-500/40 text-amber-200 hover:bg-amber-500/25'
                  : 'bg-rose-500/15 border-rose-500/40 text-rose-300 hover:bg-rose-500/25'
              }`}
            >
              {syncStatus === 'syncing' || manualSyncRunning ? (
                <Loader2 className="w-3.5 h-3.5 sm:w-3 sm:h-3 animate-spin shrink-0" />
              ) : syncStatus === 'error' || syncStatus === 'offline' ? (
                <CloudOff className="w-3.5 h-3.5 sm:w-3 sm:h-3 shrink-0" />
              ) : syncStatus === 'pending' ? (
                <RefreshCw className="w-3.5 h-3.5 sm:w-3 sm:h-3 animate-spin shrink-0" />
              ) : (
                <Cloud className="w-3.5 h-3.5 sm:w-3 sm:h-3 shrink-0" />
              )}
              <span className="hidden md:inline lg:hidden xl:inline">
                {syncStatus === 'demo'
                  ? 'Demo'
                  : syncStatus === 'synced'
                  ? 'Cloud'
                  : syncStatus === 'syncing'
                  ? 'Sync'
                  : syncStatus === 'pending'
                  ? 'In invio'
                  : syncStatus === 'offline'
                  ? 'Cache'
                  : 'Errore'}
              </span>
            </button>

            {/* Dedicated Friends Icon Button with Live Pending Requests Badge */}
            <NavLink
              to="/friends"
              aria-label={
                pendingIncomingRequests > 0
                  ? `Amici — ${pendingIncomingRequests} richieste di amicizia in attesa`
                  : 'Lista Amici e Scambi'
              }
              title={
                pendingIncomingRequests > 0
                  ? `Amici (${pendingIncomingRequests} ${pendingIncomingRequests === 1 ? 'richiesta' : 'richieste'} in attesa)`
                  : 'Amici & Playgroup'
              }
              className={({ isActive }) =>
                `relative p-2 av-touch-btn av-header-btn inline-flex items-center justify-center rounded-xl border transition ${
                  isActive
                    ? 'bg-indigo-600/25 border-indigo-400/50 text-indigo-200'
                    : pendingIncomingRequests > 0
                    ? 'bg-amber-500/15 border-amber-400/45 text-amber-200 hover:bg-amber-500/25'
                    : 'bg-slate-800/80 border-slate-700/80 text-slate-400 hover:text-white'
                }`
              }
            >
              <Users className="w-4 h-4" aria-hidden="true" />
              {pendingIncomingRequests > 0 && (
                <span className="absolute -top-1 -right-1 min-w-[18px] h-[18px] px-1 rounded-full bg-amber-400 text-slate-950 text-[10px] font-extrabold flex items-center justify-center shadow">
                  {pendingIncomingRequests}
                </span>
              )}
            </NavLink>

            {/* Wishlist Price Drop Alert Bell */}
            <div ref={bellRef} className="relative">
              <button
                type="button"
                onClick={() => setAlertsOpen((o) => !o)}
                aria-label="Alert calo prezzi Wishlist"
                aria-expanded={alertsOpen}
                title={
                  priceAlerts.length > 0
                    ? `${priceAlerts.length} alert calo prezzi in Wishlist`
                    : 'Nessun alert calo prezzi al momento'
                }
                className={`relative p-2 av-touch-btn av-header-btn inline-flex items-center justify-center rounded-xl border transition cursor-pointer ${
                  priceAlerts.length > 0
                    ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-300 hover:bg-emerald-500/25'
                    : 'bg-slate-800/80 border-slate-700/80 text-slate-400 hover:text-white'
                }`}
              >
                <Bell className="w-4 h-4" />
                {priceAlerts.length > 0 && (
                  <span className="absolute -top-1 -right-1 min-w-[18px] h-[18px] px-1 rounded-full bg-emerald-500 text-slate-950 text-[10px] font-extrabold flex items-center justify-center shadow">
                    {priceAlerts.length}
                  </span>
                )}
              </button>

              {alertsOpen && (
                <div className="absolute right-0 top-full mt-2 w-80 sm:w-96 phone:fixed phone:left-3 phone:right-3 phone:top-[calc(3.85rem+env(safe-area-inset-top,0px))] phone:w-auto phone:mt-0 rounded-2xl vault-panel border border-slate-700 shadow-2xl z-50 overflow-hidden">
                  <div className="px-4 py-3 border-b border-slate-800 flex items-center justify-between">
                    <div>
                      <div className="text-xs font-bold text-white flex items-center gap-1.5">
                        🔔 Alert Calo Prezzi Wishlist
                      </div>
                      <div className="text-[10px] text-slate-400">
                        Carte sotto il tuo Prezzo Target o in calo ≥ 10%
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => setAlertsOpen(false)}
                      aria-label="Chiudi alert prezzi"
                      className="text-slate-400 hover:text-white cursor-pointer av-modal-close"
                    >
                      <X className="w-4 h-4" />
                    </button>
                  </div>

                  <div className="max-h-72 overflow-y-auto divide-y divide-slate-800/70">
                    {priceAlerts.length === 0 ? (
                      <div className="p-6 text-center text-xs text-slate-400 space-y-1">
                        <div>Nessun calo prezzo rilevato al momento.</div>
                        <div className="text-[11px] text-slate-500">
                          Imposta un <strong>Target Offerta (€)</strong> sulle carte in Wishlist per ricevere avvisi qui!
                        </div>
                      </div>
                    ) : (
                      priceAlerts.map(({ item, underTarget, dropPct }) => (
                        <div key={item.id} className="p-3 flex items-center justify-between gap-2.5 hover:bg-white/5">
                          <div className="flex items-center gap-2.5 min-w-0">
                            <img
                              width={36}
                              height={48}
                              loading="lazy"
                              decoding="async"
                              src={getCardImageUrl(item, 'thumb')}
                              alt={item.name}
                              onError={(e) => handleCardImgError(e, item.name, item.scryfallId)}
                              className="w-9 h-12 rounded object-cover shrink-0"
                            />
                            <div className="min-w-0">
                              <div className="text-xs font-semibold text-white truncate">
                                {item.printedName || item.name}
                              </div>
                              <div className="flex flex-wrap items-center gap-1.5 mt-0.5 text-[10px]">
                                <span className="font-bold text-emerald-300">{formatEur(item.priceEur)}</span>
                                {underTarget && (
                                  <span className="px-1.5 py-0.5 rounded bg-emerald-500/20 text-emerald-300 font-bold">
                                    🔥 ≤ {formatEur(item.targetPriceEur)}
                                  </span>
                                )}
                                {dropPct >= 10 && (
                                  <span className="px-1.5 py-0.5 rounded bg-sky-500/20 text-sky-300 font-bold">
                                    -{dropPct.toFixed(0)}%
                                  </span>
                                )}
                              </div>
                            </div>
                          </div>

                          <a
                            href={
                              sanitizeDomainHttpsUrl(item.cardmarketUrl, ['cardmarket.com']) ||
                              buildCardmarketSearchUrl(
                                item.name,
                                item.setName,
                                item.layout,
                                item.language,
                                item.setCode
                              )
                            }
                            target="_blank"
                            rel="noopener noreferrer"
                            aria-label={`Apri ${item.name} su Cardmarket`}
                            className="p-1.5 rounded-lg bg-blue-500/15 hover:bg-blue-500/25 text-blue-300 shrink-0"
                            title="Apri su Cardmarket"
                          >
                            <ExternalLink className="w-3.5 h-3.5" />
                          </a>
                        </div>
                      ))
                    )}
                  </div>

                  <div className="p-2.5 border-t border-slate-800 bg-slate-900/70 flex items-center justify-between text-xs">
                    <Link
                      to="/wishlist"
                      onClick={() => setAlertsOpen(false)}
                      className="text-amber-300 hover:underline font-semibold"
                    >
                      Vai a Wishlist →
                    </Link>
                    <button
                      type="button"
                      onClick={() => {
                        setAlertsOpen(false);
                        setDealsModalOpen(true);
                      }}
                      className="text-indigo-300 hover:underline font-semibold cursor-pointer"
                    >
                      Tutte le Offerte
                    </button>
                  </div>
                </div>
              )}
            </div>

            <button
              type="button"
              onClick={() => setAddOpen(true)}
              aria-label={defaultAddTarget === 'wishlist' ? 'Aggiungi carta in Wishlist' : 'Aggiungi carta in Collezione'}
              className="px-2.5 md:px-3 py-2 av-touch-btn av-header-btn rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-semibold flex items-center justify-center gap-1.5 shadow shadow-indigo-600/25 cursor-pointer"
            >
              <Plus className="w-4 h-4 shrink-0" />
              <span className="hidden md:inline lg:hidden xl:inline">
                {defaultAddTarget === 'wishlist' ? 'Wishlist' : 'Carta'}
              </span>
            </button>

            <button
              type="button"
              onClick={() => setPrivacyModalOpen(true)}
              aria-label="Impostazioni Account e Privacy"
              title={unverifiedEmail ? 'Account & Privacy — Verifica email consigliata' : 'Account & Privacy'}
              className="relative p-2 av-touch-btn av-header-btn inline-flex items-center justify-center rounded-xl bg-slate-800/80 hover:bg-slate-700 text-slate-300 hover:text-white transition cursor-pointer max-md:hidden"
            >
              <Shield className="w-4 h-4" />
              {unverifiedEmail && (
                <span className="absolute -top-0.5 -right-0.5 w-2.5 h-2.5 rounded-full bg-amber-400 border border-[#0d0f17]" aria-hidden="true" />
              )}
            </button>

            <button
              type="button"
              onClick={handleLogout}
              aria-label={isDemo ? 'Esci dalla Demo o Accedi' : 'Disconnetti'}
              title={isDemo ? 'Esci dalla Demo / Accedi' : 'Disconnetti'}
              className="p-2 av-touch-btn av-header-btn inline-flex items-center justify-center rounded-xl bg-slate-800/80 hover:bg-slate-700 text-slate-300 hover:text-white transition cursor-pointer max-md:hidden"
            >
              <LogOut className="w-4 h-4" />
            </button>

            <button
              type="button"
              onClick={() => (mobileMenu ? closeDrawer() : openDrawer())}
              aria-label={mobileMenu ? 'Chiudi menu navigazione' : 'Apri menu navigazione'}
              aria-expanded={mobileMenu}
              className="lg:hidden p-2 av-touch-btn av-header-btn inline-flex items-center justify-center rounded-xl bg-slate-800/80 text-slate-300 cursor-pointer"
            >
              {mobileMenu ? <X className="w-4 h-4" /> : <Menu className="w-4 h-4" />}
            </button>
          </div>
        </div>
      </header>

      {/* Swipe-to-dismiss Native <dialog> Navigation Drawer (mobile & portrait tablet < 1024px only) */}
      <dialog
        ref={drawerRef}
        className="av-drawer lg:hidden no-print"
        aria-label="Menu di navigazione"
        onCancel={(e) => {
          if (e.cancelable) {
            e.preventDefault();
            closeDrawer();
          }
        }}
        onClose={() => setMobileMenu(false)}
        onClick={(e) => {
          if (drawerSheetRef.current && !drawerSheetRef.current.contains(e.target as Node)) {
            closeDrawer();
          }
        }}
      >
        <div ref={drawerScrollerRef} className="av-drawer-scroller">
          <div className="av-drawer-spacer" aria-hidden="true" />
          <nav ref={drawerSheetRef} className="av-drawer-sheet gap-3">
            {/* Drawer Header */}
            <div className="flex items-center justify-between gap-2 pb-2.5 border-b border-slate-800/80">
              <div className="flex items-center gap-2.5 min-w-0">
                <div className="w-9 h-9 rounded-xl bg-indigo-500/20 border border-indigo-400/40 flex items-center justify-center shrink-0">
                  <Sparkles className="w-5 h-5 text-indigo-300" />
                </div>
                <div className="min-w-0">
                  <div className="font-display font-bold text-base text-white truncate">
                    Arcane Vault <span className="text-indigo-400 text-xs font-sans">2.0</span>
                  </div>
                  <div className="flex items-center gap-1.5 text-[11px] text-slate-400">
                    <span
                      className={`inline-block w-2 h-2 rounded-full ${
                        syncStatus === 'demo'
                          ? 'bg-amber-400'
                          : syncStatus === 'synced'
                          ? 'bg-emerald-400'
                          : syncStatus === 'syncing'
                          ? 'bg-indigo-400 animate-pulse'
                          : syncStatus === 'pending' || syncStatus === 'offline'
                          ? 'bg-amber-400 animate-pulse'
                          : 'bg-rose-400'
                      }`}
                    />
                    <span className="truncate">
                      {syncStatus === 'demo'
                        ? 'Modalità Demo (solo locale)'
                        : syncStatus === 'synced'
                        ? 'Sincronizzato Cloud'
                        : syncStatus === 'syncing'
                        ? 'Sincronizzazione...'
                        : syncStatus === 'pending'
                        ? 'Modifiche in invio al Cloud...'
                        : syncStatus === 'offline'
                        ? 'Solo cache locale (offline)'
                        : 'Errore Sync'}
                    </span>
                  </div>
                </div>
              </div>
              <button
                type="button"
                onClick={() => closeDrawer()}
                aria-label="Chiudi menu"
                className="av-modal-close text-slate-400 hover:text-white hover:bg-white/5 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* Profile Card */}
            {!isDemo && user && (
              <button
                type="button"
                onClick={() => {
                  closeDrawer(true);
                  setEditNicknameOpen(true);
                }}
                className="w-full px-3 py-2.5 min-h-[46px] rounded-xl text-xs font-medium text-slate-300 bg-slate-900/90 border border-slate-800 hover:border-indigo-500/40 flex items-center justify-between gap-2 cursor-pointer text-left"
              >
                <span className="truncate">
                  Profilo: <strong className="text-white">{metaDisplayName || user.email}</strong>
                </span>
                <span className="inline-flex items-center gap-1 text-indigo-300 text-[11px] shrink-0">
                  <Pencil className="w-3.5 h-3.5" /> Modifica
                </span>
              </button>
            )}

            {/* Navigation Links */}
            <div className="flex flex-col gap-1 flex-1">
              {navItems.map(({ to, label, icon: Icon, end }) => (
                <NavLink
                  key={to}
                  to={to}
                  end={end}
                  onClick={() => closeDrawer(true)}
                  className={({ isActive }) =>
                    `px-3.5 py-3 min-h-[46px] rounded-xl text-sm font-semibold flex items-center justify-between gap-3 transition ${
                      isActive
                        ? to === '/admin'
                          ? 'bg-emerald-600/25 text-emerald-200 border border-emerald-500/40'
                          : 'bg-indigo-600/25 text-indigo-200 border border-indigo-500/40'
                        : to === '/admin'
                          ? 'text-emerald-300/80 hover:bg-emerald-500/10 border border-emerald-500/20'
                          : 'text-slate-300 hover:bg-white/5 border border-transparent'
                    }`
                  }
                >
                  <span className="flex items-center gap-3 min-w-0">
                    <Icon className="w-4 h-4 shrink-0" />
                    <span className="truncate">{label}</span>
                  </span>
                  {to === '/wishlist' && priceAlerts.length > 0 && (
                    <span className="px-2 py-0.5 rounded-full bg-emerald-500 text-slate-950 text-[11px] font-extrabold shrink-0">
                      {priceAlerts.length}
                    </span>
                  )}
                  {to === '/arena' && pendingArenaChallenges > 0 && (
                    <span className="px-2 py-0.5 rounded-full bg-amber-400 text-slate-950 text-[11px] font-extrabold shrink-0">
                      {pendingArenaChallenges}
                    </span>
                  )}
                </NavLink>
              ))}

              <NavLink
                to="/friends"
                onClick={() => closeDrawer(true)}
                className={({ isActive }) =>
                  `px-3.5 py-3 min-h-[46px] rounded-xl text-sm font-semibold flex items-center justify-between gap-3 transition ${
                    isActive
                      ? 'bg-indigo-600/25 text-indigo-200 border border-indigo-500/40'
                      : 'text-slate-300 hover:bg-white/5 border border-transparent'
                  }`
                }
              >
                <span className="flex items-center gap-3 min-w-0">
                  <Users className="w-4 h-4 shrink-0" aria-hidden="true" />
                  <span className="truncate">Amici &amp; Scambi</span>
                </span>
                {pendingIncomingRequests > 0 && (
                  <span className="px-2 py-0.5 rounded-full bg-amber-400 text-slate-950 text-[11px] font-extrabold shrink-0">
                    {pendingIncomingRequests}
                  </span>
                )}
              </NavLink>

              <NavLink
                to="/decks/ai-builder"
                onClick={() => closeDrawer(true)}
                className={({ isActive }) =>
                  `px-3.5 py-3 min-h-[46px] rounded-xl text-sm font-semibold flex items-center gap-3 transition ${
                    isActive
                      ? 'bg-amber-500/20 text-amber-200 border border-amber-500/40'
                      : 'text-amber-300/90 hover:bg-amber-500/10 border border-amber-500/20'
                  }`
                }
              >
                <Wand2 className="w-4 h-4 shrink-0" />
                <span>AI Deck Builder</span>
              </NavLink>
            </div>

            {/* Drawer Footer Actions */}
            <div className="pt-2.5 border-t border-slate-800/80 space-y-2">
              <button
                type="button"
                onClick={() => {
                  closeDrawer(true);
                  setAddOpen(true);
                }}
                className="w-full py-3 min-h-[46px] rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-sm font-semibold flex items-center justify-center gap-2 cursor-pointer"
              >
                <Plus className="w-4 h-4" />
                {defaultAddTarget === 'wishlist' ? 'Aggiungi in Wishlist' : 'Aggiungi Carta'}
              </button>
              {!isDemo && user && (
                <button
                  type="button"
                  disabled={manualSyncRunning}
                  onClick={() => {
                    void forceCloudSync({ resetConnection: true });
                  }}
                  className="w-full py-2.5 min-h-[44px] rounded-xl bg-slate-900 border border-slate-800 hover:border-emerald-500/40 disabled:opacity-50 text-emerald-300 text-xs font-semibold flex items-center justify-center gap-2 cursor-pointer"
                >
                  <RefreshCw className={`w-4 h-4 ${manualSyncRunning ? 'animate-spin' : ''}`} />
                  <span>{manualSyncRunning ? 'Sincronizzazione Cloud...' : 'Forza Sincronizzazione Cloud'}</span>
                </button>
              )}
              <button
                type="button"
                onClick={() => {
                  closeDrawer(true);
                  setPrivacyModalOpen(true);
                }}
                className="w-full py-2.5 min-h-[44px] rounded-xl bg-slate-900 border border-slate-800 hover:border-indigo-500/40 text-slate-200 text-xs font-semibold flex items-center justify-center gap-2 cursor-pointer"
              >
                <Shield className="w-4 h-4 text-indigo-300" />
                <span>Account &amp; Privacy</span>
                {unverifiedEmail && (
                  <span className="px-1.5 py-0.5 rounded-full bg-amber-500/20 text-amber-300 text-[10px] font-bold">
                    Verifica email
                  </span>
                )}
              </button>
              <button
                type="button"
                onClick={() => {
                  closeDrawer(true);
                  handleLogout();
                }}
                className="w-full py-2.5 min-h-[44px] rounded-xl bg-slate-800/90 hover:bg-slate-700 text-slate-200 text-xs font-semibold flex items-center justify-center gap-2 cursor-pointer"
              >
                <LogOut className="w-4 h-4" />
                {isDemo ? 'Esci dalla Demo / Accedi' : 'Disconnetti'}
              </button>
            </div>
          </nav>
        </div>
      </dialog>

      {/* Main Content */}
      <main className="flex-1 max-w-[1440px] w-full mx-auto px-3 sm:px-5 py-4 sm:py-5 max-lg:pb-[calc(5.75rem+env(safe-area-inset-bottom,0px))] av-safe-x">
        {syncError && (
          <div className="mb-4 p-3 rounded-xl bg-rose-500/15 border border-rose-500/35 text-xs text-rose-200 flex flex-wrap items-center justify-between gap-2 no-print">
            <div className="flex items-center gap-2 min-w-0">
              <AlertTriangle className="w-4 h-4 shrink-0" />
              <span>
                <strong>Errore sincronizzazione Cloud:</strong> {syncError}
              </span>
            </div>
            {!isDemo && user && (
              <button
                type="button"
                disabled={manualSyncRunning}
                onClick={() => void forceCloudSync({ resetConnection: true })}
                className="px-3 py-1.5 rounded-lg bg-rose-500/25 hover:bg-rose-500/35 border border-rose-400/40 text-rose-100 font-semibold inline-flex items-center gap-1.5 shrink-0 cursor-pointer disabled:opacity-50"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${manualSyncRunning ? 'animate-spin' : ''}`} />
                Riprova Sync
              </button>
            )}
          </div>
        )}

        {!syncError && !isDemo && user && showPendingBanner && (
          <div
            role="status"
            className="mb-4 p-3 rounded-xl bg-amber-500/15 border border-amber-500/35 text-xs text-amber-100 flex flex-wrap items-center justify-between gap-2 no-print"
          >
            <div className="flex items-center gap-2 min-w-0">
              <RefreshCw className="w-4 h-4 shrink-0 text-amber-300 animate-spin" />
              <span>
                <strong>Salvataggio Cloud in corso:</strong> alcune carte o mazzi sono salvati solo in locale su questo dispositivo e in attesa di invio al server.
              </span>
            </div>
            <button
              type="button"
              disabled={manualSyncRunning}
              onClick={() => void forceCloudSync({ resetConnection: true })}
              className="px-3 py-1.5 rounded-lg bg-amber-500/25 hover:bg-amber-500/35 border border-amber-400/40 text-amber-100 font-semibold inline-flex items-center gap-1.5 shrink-0 cursor-pointer disabled:opacity-50"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${manualSyncRunning ? 'animate-spin' : ''}`} />
              Sincronizza ora
            </button>
          </div>
        )}

        {!syncError && !isDemo && user && !syncHasPendingWrites && syncStatus === 'offline' && syncFromCache && (
          <div
            role="status"
            className="mb-4 p-3 rounded-xl bg-amber-500/10 border border-amber-500/30 text-xs text-amber-200 flex flex-wrap items-center justify-between gap-2 no-print"
          >
            <div className="flex items-center gap-2 min-w-0">
              <CloudOff className="w-4 h-4 shrink-0 text-amber-300" />
              <span>
                <strong>Modalità cache locale:</strong> i dati mostrati provengono dalla cache di questo dispositivo e non sono ancora stati confermati dal server Cloud.
              </span>
            </div>
            <button
              type="button"
              disabled={manualSyncRunning}
              onClick={() => void forceCloudSync({ resetConnection: true })}
              className="px-3 py-1.5 rounded-lg bg-amber-500/20 hover:bg-amber-500/30 border border-amber-400/40 text-amber-100 font-semibold inline-flex items-center gap-1.5 shrink-0 cursor-pointer disabled:opacity-50"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${manualSyncRunning ? 'animate-spin' : ''}`} />
              Riconnetti Cloud
            </button>
          </div>
        )}

        {/* Persistent Global 5-Card KPI Bar (hidden on Companion tabletop, live Arena tabletop, and Admin dashboard for max vertical room) */}
        {location.pathname !== '/companion' && location.pathname !== '/admin' && !isArenaTableFullBleed && (
          <GlobalKpiBar onOpenDeals={() => setDealsModalOpen(true)} />
        )}

        <ActivityPresenceTracker />
        <FriendsSyncTracker />
        <ArenaInviteTracker />

        <RouteErrorBoundary routeKey={location.pathname}>
          <Suspense fallback={<PageLoader />}>
            <Outlet />
          </Suspense>
        </RouteErrorBoundary>
      </main>

      {location.pathname !== '/companion' && !isArenaTableFullBleed && (
        <div className="max-lg:pb-[calc(4.5rem+env(safe-area-inset-bottom,0px))]">
          <LegalFooter onOpenPrivacySettings={() => setPrivacyModalOpen(true)} />
        </div>
      )}

      {/* Fixed Bottom Navigation Bar (mobile & portrait tablet < 1024px only; never rendered on PC desktop) */}
      <nav
        aria-label="Navigazione rapida mobile"
        className="lg:hidden fixed bottom-0 inset-x-0 z-40 border-t border-slate-800/90 bg-[#0d0f17]/95 backdrop-blur-md no-print pb-[max(0.3rem,env(safe-area-inset-bottom,0px))] pl-[env(safe-area-inset-left,0px)] pr-[env(safe-area-inset-right,0px)]"
      >
        <div className="grid grid-cols-5 items-stretch max-w-xl mx-auto px-1">
          {[
            { to: '/', label: 'Home', icon: Home, end: true },
            { to: '/collection', label: 'Collezione', icon: Library, end: false },
            { to: '/decks', label: 'Mazzi', icon: Layers, end: false },
            { to: '/search', label: 'Ricerca', icon: Search, end: false },
          ].map(({ to, label, icon: Icon, end }) => (
            <NavLink
              key={to}
              to={to}
              end={end}
              className={({ isActive }) =>
                `relative flex flex-col items-center justify-center gap-0.5 py-2 min-h-[54px] text-[10px] font-semibold transition ${
                  isActive ? 'text-indigo-300' : 'text-slate-400 active:text-slate-200'
                }`
              }
            >
              {({ isActive }) => (
                <>
                  {isActive && (
                    <span className="absolute top-0 inset-x-3 h-0.5 rounded-b-full bg-indigo-400" aria-hidden="true" />
                  )}
                  <Icon className={`w-5 h-5 ${isActive ? 'text-indigo-300' : ''}`} />
                  <span className="truncate max-w-full px-0.5">{label}</span>
                </>
              )}
            </NavLink>
          ))}

          <button
            type="button"
            onClick={() => (mobileMenu ? closeDrawer() : openDrawer())}
            aria-label="Altre sezioni e menu"
            aria-expanded={mobileMenu}
            className={`relative flex flex-col items-center justify-center gap-0.5 py-2 min-h-[54px] text-[10px] font-semibold transition cursor-pointer ${
              mobileMenu || isOverflowRouteActive ? 'text-indigo-300' : 'text-slate-400 active:text-slate-200'
            }`}
          >
            {(mobileMenu || isOverflowRouteActive) && (
              <span className="absolute top-0 inset-x-3 h-0.5 rounded-b-full bg-indigo-400" aria-hidden="true" />
            )}
            <span className="relative inline-flex">
              <MoreHorizontal className="w-5 h-5" />
              {pendingIncomingRequests + pendingArenaChallenges > 0 ? (
                <span
                  className="absolute -top-1.5 -right-2 min-w-[15px] h-[15px] px-1 rounded-full bg-amber-400 text-slate-950 text-[9px] font-extrabold flex items-center justify-center shadow"
                  aria-label={`${pendingIncomingRequests + pendingArenaChallenges} notifiche amici e sfide in attesa`}
                >
                  {pendingIncomingRequests + pendingArenaChallenges}
                </span>
              ) : priceAlerts.length > 0 ? (
                <span className="absolute -top-1 -right-1.5 w-2 h-2 rounded-full bg-emerald-400" aria-hidden="true" />
              ) : null}
            </span>
            <span>Altro</span>
          </button>
        </div>
      </nav>

      {/* Global Add Modal (context-aware, mounted only while open) */}
      {addOpen && (
        <Suspense fallback={null}>
          <CardAddModal
            open={addOpen}
            onClose={() => setAddOpen(false)}
            defaultTarget={defaultAddTarget}
          />
        </Suspense>
      )}

      {dealsModalOpen && (
        <Suspense fallback={null}>
          <CardmarketDealsModal open={dealsModalOpen} onClose={() => setDealsModalOpen(false)} />
        </Suspense>
      )}

      {(needsFirstNickname || editNicknameOpen) && (
        <Suspense fallback={null}>
          <NicknameModal
            open={needsFirstNickname || editNicknameOpen}
            initialName={metaDisplayName || user?.displayName || user?.email?.split('@')[0] || ''}
            isFirstLogin={needsFirstNickname}
            onSave={setNickname}
            onClose={() => setEditNicknameOpen(false)}
          />
        </Suspense>
      )}

      {privacyModalOpen && (
        <Suspense fallback={null}>
          <PrivacyAccountModal
            open={privacyModalOpen}
            onClose={() => setPrivacyModalOpen(false)}
          />
        </Suspense>
      )}
    </div>
  );
};

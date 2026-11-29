import React, { useEffect, useMemo, useRef, useState } from 'react';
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
} from 'lucide-react';
import { useVaultStore } from '../store/useVaultStore';
import { logoutUser } from '../lib/firebase';
import { buildCardmarketSearchUrl, formatEur, getCardImageUrl, handleCardImgError } from '../lib/mtgUtils';
import { CardAddModal } from './CardAddModal';
import { CardmarketDealsModal } from './CardmarketDealsModal';
import { GlobalKpiBar } from './GlobalKpiBar';
import { NicknameModal } from './NicknameModal';

const NAV_ITEMS = [
  { to: '/', label: 'Home', icon: Home, end: true },
  { to: '/collection', label: 'Collezione', icon: Library },
  { to: '/decks', label: 'Mazzi', icon: Layers },
  { to: '/search', label: 'Ricerca', icon: Search },
  { to: '/wishlist', label: 'Wishlist', icon: Star },
  { to: '/companion', label: 'Companion', icon: Swords },
  { to: '/stats', label: 'Statistiche', icon: BarChart3 },
  { to: '/import-export', label: 'Importa / Esporta', icon: ArrowLeftRight },
];

export const Layout: React.FC = () => {
  const location = useLocation();
  const user = useVaultStore((s) => s.user);
  const isDemo = useVaultStore((s) => s.isDemo);
  const metaHydrated = useVaultStore((s) => s.metaHydrated);
  const meta = useVaultStore((s) => s.meta);
  const wishlist = useVaultStore((s) => s.wishlist);
  const syncStatus = useVaultStore((s) => s.syncStatus);
  const syncError = useVaultStore((s) => s.syncError);
  const toasts = useVaultStore((s) => s.toasts);
  const removeToast = useVaultStore((s) => s.removeToast);
  const exitDemoMode = useVaultStore((s) => s.exitDemoMode);
  const setNickname = useVaultStore((s) => s.setNickname);

  const [addOpen, setAddOpen] = useState(false);
  const [mobileMenu, setMobileMenu] = useState(false);
  const [alertsOpen, setAlertsOpen] = useState(false);
  const [dealsModalOpen, setDealsModalOpen] = useState(false);
  const [editNicknameOpen, setEditNicknameOpen] = useState(false);
  const bellRef = useRef<HTMLDivElement | null>(null);

  const needsFirstNickname = !isDemo && Boolean(user) && metaHydrated && !meta.nicknameConfirmed;

  const priceAlerts = useMemo(() => {
    return wishlist
      .map((w) => {
        const underTarget = Boolean(w.targetPriceEur && w.targetPriceEur > 0 && w.priceEur <= w.targetPriceEur);
        const base = w.initialPrice && w.initialPrice > 0 ? w.initialPrice : w.priceEur;
        const dropPct = base > 0 ? ((base - (w.priceEur || 0)) / base) * 100 : 0;
        const bigDrop = dropPct >= 10;
        return { item: w, underTarget, dropPct, bigDrop };
      })
      .filter((x) => x.underTarget || x.bigDrop)
      .sort((a, b) => Number(b.underTarget) - Number(a.underTarget) || b.dropPct - a.dropPct);
  }, [wishlist]);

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

  // Global keyboard shortcut: '/' focuses the primary search input on the page
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== '/' || e.ctrlKey || e.metaKey || e.altKey) return;
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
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

  const handleLogout = async () => {
    if (isDemo) {
      exitDemoMode();
    } else {
      await logoutUser();
    }
  };

  const defaultAddTarget = location.pathname.startsWith('/wishlist') ? 'wishlist' : 'collection';

  return (
    <div className="min-h-screen flex flex-col bg-[#0a0b10] text-slate-100">
      {/* Top Navigation */}
      <header className="sticky top-0 z-40 border-b border-slate-800/80 bg-[#0d0f17]/90 backdrop-blur-md no-print">
        <div className="max-w-[1440px] mx-auto px-3 sm:px-5 h-16 flex items-center justify-between gap-3">
          {/* Brand */}
          <div className="flex items-center gap-2.5 shrink-0">
            <NavLink to="/" className="w-9 h-9 rounded-xl bg-indigo-500/20 border border-indigo-400/40 flex items-center justify-center shadow shadow-indigo-500/20">
              <Sparkles className="w-5 h-5 text-indigo-300" />
            </NavLink>
            <div className="leading-tight">
              <NavLink to="/" className="font-display font-bold text-base sm:text-lg tracking-wide text-white hover:text-indigo-100 transition block">
                Arcane Vault <span className="text-indigo-400 text-xs font-sans align-top">2.0</span>
              </NavLink>
              {isDemo ? (
                <div className="text-[10px] text-slate-400 hidden sm:block">
                  Modalità Demo Locale
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => setEditNicknameOpen(true)}
                  title="Clicca per modificare il tuo nickname"
                  className="group hidden sm:inline-flex items-center gap-1 text-[10px] text-slate-400 hover:text-indigo-300 transition cursor-pointer"
                >
                  <span className="truncate max-w-[140px]">
                    {meta.displayName || user?.email}
                  </span>
                  <Pencil className="w-2.5 h-2.5 opacity-40 group-hover:opacity-100 transition" />
                </button>
              )}
            </div>
          </div>

          {/* Desktop Nav */}
          <nav className="hidden lg:flex items-center gap-0.5 xl:gap-1 min-w-0">
            {NAV_ITEMS.map(({ to, label, icon: Icon, end }) => (
              <NavLink
                key={to}
                to={to}
                end={end}
                className={({ isActive }) =>
                  `px-2 xl:px-3 py-2 rounded-xl text-[11px] xl:text-xs font-semibold flex items-center gap-1 xl:gap-1.5 whitespace-nowrap shrink-0 transition ${
                    isActive
                      ? 'bg-indigo-600/25 text-indigo-200 border border-indigo-500/40'
                      : 'text-slate-400 hover:text-white hover:bg-white/5 border border-transparent'
                  }`
                }
              >
                <Icon className="w-3.5 h-3.5 shrink-0" />
                {label}
              </NavLink>
            ))}
          </nav>

          {/* Actions */}
          <div className="flex items-center gap-2">
            <div
              title={
                syncStatus === 'demo'
                  ? 'Modalità Demo (salvato in localStorage)'
                  : syncStatus === 'synced'
                  ? 'Sincronizzato in tempo reale con Firebase'
                  : syncStatus === 'syncing'
                  ? 'Sincronizzazione...'
                  : syncError || 'Errore sincronizzazione'
              }
              className={`hidden sm:flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-medium border ${
                syncStatus === 'demo'
                  ? 'bg-amber-500/10 border-amber-500/30 text-amber-300'
                  : syncStatus === 'synced'
                  ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-300'
                  : syncStatus === 'syncing'
                  ? 'bg-indigo-500/10 border-indigo-500/30 text-indigo-300'
                  : 'bg-rose-500/10 border-rose-500/30 text-rose-300'
              }`}
            >
              {syncStatus === 'syncing' ? (
                <Loader2 className="w-3 h-3 animate-spin" />
              ) : syncStatus === 'error' ? (
                <CloudOff className="w-3 h-3" />
              ) : (
                <Cloud className="w-3 h-3" />
              )}
              <span>
                {syncStatus === 'demo'
                  ? 'Demo'
                  : syncStatus === 'synced'
                  ? 'Cloud'
                  : syncStatus === 'syncing'
                  ? 'Sync'
                  : 'Errore'}
              </span>
            </div>

            {/* Wishlist Price Drop Alert Bell */}
            <div ref={bellRef} className="relative">
              <button
                type="button"
                onClick={() => setAlertsOpen((o) => !o)}
                title={
                  priceAlerts.length > 0
                    ? `${priceAlerts.length} alert calo prezzi in Wishlist`
                    : 'Nessun alert calo prezzi al momento'
                }
                className={`relative p-2 rounded-xl border transition cursor-pointer ${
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
                <div className="absolute right-0 top-full mt-2 w-80 sm:w-96 rounded-2xl vault-panel border border-slate-700 shadow-2xl z-50 overflow-hidden">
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
                      className="text-slate-400 hover:text-white cursor-pointer"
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
                              src={getCardImageUrl(item)}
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
                                  <span className="px-1.5 py-0.2 rounded bg-emerald-500/20 text-emerald-300 font-bold">
                                    🔥 ≤ {formatEur(item.targetPriceEur)}
                                  </span>
                                )}
                                {dropPct >= 10 && (
                                  <span className="px-1.5 py-0.2 rounded bg-sky-500/20 text-sky-300 font-bold">
                                    -{dropPct.toFixed(0)}%
                                  </span>
                                )}
                              </div>
                            </div>
                          </div>

                          <a
                            href={item.cardmarketUrl || buildCardmarketSearchUrl(item.name, item.setName)}
                            target="_blank"
                            rel="noreferrer"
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
              className="px-3 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-semibold flex items-center gap-1.5 shadow shadow-indigo-600/25 cursor-pointer"
            >
              <Plus className="w-4 h-4" />
              <span className="hidden sm:inline">
                {defaultAddTarget === 'wishlist' ? 'Wishlist' : 'Carta'}
              </span>
            </button>

            <button
              type="button"
              onClick={handleLogout}
              title={isDemo ? 'Esci dalla Demo / Accedi' : 'Disconnetti'}
              className="p-2 rounded-xl bg-slate-800/80 hover:bg-slate-700 text-slate-300 hover:text-white transition cursor-pointer"
            >
              <LogOut className="w-4 h-4" />
            </button>

            <button
              type="button"
              onClick={() => setMobileMenu((m) => !m)}
              className="lg:hidden p-2 rounded-xl bg-slate-800/80 text-slate-300"
            >
              {mobileMenu ? <X className="w-4 h-4" /> : <Menu className="w-4 h-4" />}
            </button>
          </div>
        </div>

        {/* Mobile Drawer */}
        {mobileMenu && (
          <div className="lg:hidden border-t border-slate-800 bg-[#0d0f17] px-3 py-2 grid grid-cols-2 gap-1.5">
            {NAV_ITEMS.map(({ to, label, icon: Icon, end }) => (
              <NavLink
                key={to}
                to={to}
                end={end}
                onClick={() => setMobileMenu(false)}
                className={({ isActive }) =>
                  `px-3 py-2.5 rounded-xl text-xs font-semibold flex items-center gap-2 ${
                    isActive
                      ? 'bg-indigo-600/25 text-indigo-200 border border-indigo-500/40'
                      : 'text-slate-400 hover:bg-white/5'
                  }`
                }
              >
                <Icon className="w-4 h-4" />
                {label}
              </NavLink>
            ))}
            {!isDemo && user && (
              <button
                type="button"
                onClick={() => {
                  setMobileMenu(false);
                  setEditNicknameOpen(true);
                }}
                className="col-span-2 px-3 py-2 rounded-xl text-xs font-medium text-slate-300 bg-slate-900/90 border border-slate-800 hover:border-indigo-500/40 flex items-center justify-between cursor-pointer"
              >
                <span className="truncate">
                  Profilo: <strong className="text-white">{meta.displayName || user.email}</strong>
                </span>
                <span className="inline-flex items-center gap-1 text-indigo-300 text-[11px] shrink-0">
                  <Pencil className="w-3 h-3" /> Modifica
                </span>
              </button>
            )}
          </div>
        )}
      </header>

      {/* Main Content */}
      <main className="flex-1 max-w-[1440px] w-full mx-auto px-3 sm:px-5 py-4 sm:py-5">
        {syncError && (
          <div className="mb-4 p-3 rounded-xl bg-rose-500/15 border border-rose-500/35 text-xs text-rose-200 flex items-center gap-2 no-print">
            <AlertTriangle className="w-4 h-4 shrink-0" />
            <span>
              <strong>Errore Firebase:</strong> {syncError} — verifica le regole in <code>firestore.rules</code> su Firebase Console.
            </span>
          </div>
        )}

        {/* Persistent Global 5-Card KPI Bar (hidden on Companion tabletop for max vertical room) */}
        {location.pathname !== '/companion' && <GlobalKpiBar />}

        <Outlet />
      </main>

      {/* Global Add Modal (context-aware!) */}
      <CardAddModal
        open={addOpen}
        onClose={() => setAddOpen(false)}
        defaultTarget={defaultAddTarget}
      />

      <CardmarketDealsModal open={dealsModalOpen} onClose={() => setDealsModalOpen(false)} />

      <NicknameModal
        open={needsFirstNickname || editNicknameOpen}
        initialName={meta.displayName || user?.displayName || user?.email?.split('@')[0] || ''}
        isFirstLogin={needsFirstNickname}
        onSave={setNickname}
        onClose={() => setEditNicknameOpen(false)}
      />

      {/* Toast Stack */}
      <div className="fixed bottom-4 right-4 z-50 flex flex-col gap-2 max-w-sm no-print">
        {toasts.map((t) => (
          <div
            key={t.id}
            onClick={() => removeToast(t.id)}
            className={`px-4 py-2.5 rounded-xl border text-xs font-medium shadow-xl backdrop-blur-md cursor-pointer transition ${
              t.type === 'success'
                ? 'bg-emerald-950/90 border-emerald-500/40 text-emerald-100'
                : t.type === 'error'
                ? 'bg-rose-950/90 border-rose-500/40 text-rose-100'
                : t.type === 'warning'
                ? 'bg-amber-950/90 border-amber-500/40 text-amber-100'
                : 'bg-slate-900/95 border-indigo-500/40 text-slate-100'
            }`}
          >
            {t.message}
          </div>
        ))}
      </div>
    </div>
  );
};

import React, { Suspense, lazy, useEffect, useMemo, useRef, useState } from 'react';
import { RefreshCw, Settings2, ExternalLink, TrendingUp, Library, Layers, Tag, ChevronDown, ChevronUp } from 'lucide-react';
import { useVaultStore } from '../store/useVaultStore';
import {
  buildCardmarketSearchUrl,
  formatEur,
  normalizeCardName,
  sanitizeDomainHttpsUrl,
} from '../lib/mtgUtils';
import { useDeviceMode } from '../lib/useDeviceMode';

const PriceSourceModal = lazy(() =>
  import('./PriceSourceModal').then((m) => ({ default: m.PriceSourceModal }))
);
const CardmarketDealsModal = lazy(() =>
  import('./CardmarketDealsModal').then((m) => ({ default: m.CardmarketDealsModal }))
);

const AUTO_SYNC_INTERVAL_MS = 2 * 60 * 60 * 1000; // 2 hours
const AUTO_SYNC_RETRY_BACKOFF_MS = 10 * 60 * 1000; // 10 min backoff on failure

interface GlobalKpiBarProps {
  onOpenDeals?: () => void;
}

export const GlobalKpiBar: React.FC<GlobalKpiBarProps> = ({ onOpenDeals }) => {
  const collection = useVaultStore((s) => s.collection);
  const wishlist = useVaultStore((s) => s.wishlist);
  const decks = useVaultStore((s) => s.decks);
  const isDemo = useVaultStore((s) => s.isDemo);
  const metaHydrated = useVaultStore((s) => s.metaHydrated);
  const syncStatus = useVaultStore((s) => s.syncStatus);
  const priceSettings = useVaultStore((s) => s.meta.priceSettings);
  const priceSyncRunning = useVaultStore((s) => s.priceSyncRunning);
  const priceSyncProgress = useVaultStore((s) => s.priceSyncProgress);
  const runGlobalPriceSync = useVaultStore((s) => s.runGlobalPriceSync);

  const [priceModalOpen, setPriceModalOpen] = useState(false);
  const [dealsModalOpen, setDealsModalOpen] = useState(false);
  const [mobileExpanded, setMobileExpanded] = useState(false);
  const [nowTick, setNowTick] = useState(Date.now());
  const { isCompactViewport } = useDeviceMode();
  const lastAutoAttemptRef = useRef(0);
  const autoSyncStateRef = useRef({
    canAutoSync: false,
    hasItems: false,
    autoSyncEnabled: false,
    lastSyncedAt: 0,
    priceSyncRunning: false,
    runGlobalPriceSync,
  });

  useEffect(() => {
    autoSyncStateRef.current = {
      canAutoSync: isDemo || (metaHydrated && syncStatus === 'synced'),
      hasItems: collection.length > 0 || wishlist.length > 0 || decks.length > 0,
      autoSyncEnabled: Boolean(priceSettings.autoSyncEnabled),
      lastSyncedAt: priceSettings.lastSyncedAt || 0,
      priceSyncRunning,
      runGlobalPriceSync,
    };
  }, [
    isDemo,
    metaHydrated,
    syncStatus,
    collection.length,
    wishlist.length,
    decks.length,
    priceSettings.autoSyncEnabled,
    priceSettings.lastSyncedAt,
    priceSyncRunning,
    runGlobalPriceSync,
  ]);

  const handleOpenDeals = () => {
    if (onOpenDeals) onOpenDeals();
    else setDealsModalOpen(true);
  };

  // Refresh countdown clock immediately whenever a sync completes so it doesn't show "2h 1m"
  useEffect(() => {
    setNowTick(Date.now());
  }, [priceSettings.lastSyncedAt]);

  // 2-hour auto-sync background scheduler + live countdown ticker (idle 0-timer when auto-sync is disabled!)
  useEffect(() => {
    if (!priceSettings.autoSyncEnabled) return;
    const id = setInterval(() => {
      const now = Date.now();
      setNowTick(now);
      const st = autoSyncStateRef.current;
      if (st.canAutoSync && st.autoSyncEnabled && !st.priceSyncRunning && st.hasItems) {
        const due = st.lastSyncedAt === 0 || now - st.lastSyncedAt >= AUTO_SYNC_INTERVAL_MS;
        const cooldownOk = now - lastAutoAttemptRef.current >= AUTO_SYNC_RETRY_BACKOFF_MS;
        if (due && cooldownOk) {
          lastAutoAttemptRef.current = now;
          st.runGlobalPriceSync(true);
        }
      }
    }, 60_000);
    return () => clearInterval(id);
  }, [priceSettings.autoSyncEnabled]);

  const metrics = useMemo(() => {
    let totalVal = 0;
    let initialVal = 0;
    let totalCopies = 0;
    let foilCopies = 0;
    const uniqueNames = new Set<string>();

    for (const c of collection) {
      const q = c.qty || 1;
      totalCopies += q;
      if (c.foil) foilCopies += q;
      uniqueNames.add(normalizeCardName(c.name));
      const p = c.priceEur || 0;
      totalVal += p * q;
      const base = c.initialPrice !== undefined && Number.isFinite(c.initialPrice) && c.initialPrice >= 0 ? c.initialPrice : p;
      initialVal += base * q;
    }

    const deltaVal = totalVal - initialVal;
    const assignedCards = decks.reduce(
      (sum, d) =>
        sum +
        (d.commander ? 1 : 0) +
        (d.partnerCommander ? 1 : 0) +
        (d.mainboard || []).reduce((s, c) => s + (c.qty || 1), 0) +
        (d.sideboard || []).reduce((s, c) => s + (c.qty || 1), 0),
      0
    );

    const topDeals = wishlist
      .filter((w) => (w.priceEur || 0) > 0)
      .map((w) => {
        const base = w.initialPrice !== undefined && Number.isFinite(w.initialPrice) && w.initialPrice >= 0 ? w.initialPrice : w.priceEur;
        const drop = base > 0 ? ((base - w.priceEur) / base) * 100 : 0;
        const hitTarget = Boolean(w.targetPriceEur && w.targetPriceEur > 0 && w.priceEur <= w.targetPriceEur);
        return { ...w, drop, hitTarget };
      })
      .filter((w) => w.drop > 0 || w.hitTarget)
      .sort((a, b) => Number(b.hitTarget) - Number(a.hitTarget) || b.drop - a.drop || a.priceEur - b.priceEur)
      .slice(0, 3);

    return {
      totalVal,
      deltaVal,
      totalCopies,
      uniqueCount: uniqueNames.size,
      foilCopies,
      assignedCards,
      topDeals,
    };
  }, [collection, wishlist, decks]);

  const countdownLabel = useMemo(() => {
    if (!priceSettings.autoSyncEnabled) return 'Auto-sync 2h disattivato';
    const last = priceSettings.lastSyncedAt;
    if (!last) return '⏱ Auto-sync 2h attivo';
    const remMs = Math.max(0, last + AUTO_SYNC_INTERVAL_MS - nowTick);
    const mins = Math.ceil(remMs / 60000);
    const h = Math.floor(mins / 60);
    const m = mins % 60;
    return `⏱ Prossimo sync tra ${h}h ${m}m`;
  }, [priceSettings.autoSyncEnabled, priceSettings.lastSyncedAt, nowTick]);

  const lastSyncStr = priceSettings.lastSyncedAt
    ? new Date(priceSettings.lastSyncedAt).toLocaleTimeString('it-IT', { hour: '2-digit', minute: '2-digit' })
    : 'Mai';

  const sourceLabel =
    priceSettings.priceSource === 'cardmarket_live'
      ? 'Cardmarket Live'
      : priceSettings.priceSource === 'tcgplayer'
      ? 'TCGplayer → EUR'
      : 'Ibrido CM + TCG';

  return (
    <>
      {isCompactViewport ? (
        <section className="mb-3.5 no-print space-y-2">
          {/* Compact 1-row mobile/portrait-tablet summary bar */}
          <div className="vault-panel rounded-2xl px-3 py-2 flex items-center justify-between gap-2">
            <button
              type="button"
              onClick={() => setMobileExpanded((v) => !v)}
              aria-expanded={mobileExpanded}
              className="flex-1 min-w-0 flex items-center gap-3 text-left min-h-[40px] cursor-pointer"
            >
              <div className="min-w-0">
                <div className="flex items-center gap-1.5">
                  <TrendingUp className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                  <span className="text-sm font-bold text-emerald-300 truncate">{formatEur(metrics.totalVal)}</span>
                  {Math.abs(metrics.deltaVal) >= 0.01 && (
                    <span
                      className={`text-[10px] font-semibold px-1.5 py-0.5 rounded-full shrink-0 ${
                        metrics.deltaVal > 0
                          ? 'bg-emerald-500/15 text-emerald-300'
                          : 'bg-rose-500/15 text-rose-300'
                      }`}
                    >
                      {metrics.deltaVal > 0 ? '+' : ''}
                      {formatEur(metrics.deltaVal)}
                    </span>
                  )}
                </div>
                <div className="text-[11px] text-slate-400 truncate">
                  {metrics.totalCopies} carte · {decks.length} mazzi
                  {metrics.topDeals.length > 0 ? ` · ${metrics.topDeals.length} offerte` : ''}
                </div>
              </div>
              <span className="text-slate-400 shrink-0 inline-flex items-center gap-1 text-[11px] font-medium">
                <span className="hidden sm:inline">{mobileExpanded ? 'Riduci' : 'Dettagli'}</span>
                {mobileExpanded ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
              </span>
            </button>

            <button
              type="button"
              disabled={priceSyncRunning}
              onClick={() => runGlobalPriceSync(false)}
              aria-label="Aggiorna prezzi"
              title="Aggiorna prezzi"
              className="av-touch-btn px-2.5 py-2 rounded-xl bg-emerald-500/15 active:bg-emerald-500/25 border border-emerald-500/35 text-emerald-200 text-xs font-semibold inline-flex items-center justify-center gap-1.5 disabled:opacity-60 shrink-0 cursor-pointer"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${priceSyncRunning ? 'animate-spin' : ''}`} />
              <span className="hidden sm:inline">{priceSyncRunning ? priceSyncProgress : 'Sync'}</span>
            </button>
          </div>

          {/* Expandable touch-swipeable KPI cards strip (wraps cleanly on 768-1023px desktop windows) */}
          {mobileExpanded && (
            <div className="av-scroll-tabs flex flex-wrap overflow-x-auto gap-2.5 pb-1">
              <div className="vault-panel rounded-2xl p-3.5 w-[210px] flex flex-col justify-between">
                <div className="text-[11px] text-slate-400 flex items-center gap-1.5">
                  <TrendingUp className="w-3.5 h-3.5 text-emerald-400" /> Valore Collezione
                </div>
                <div className="text-lg font-bold text-emerald-300 mt-1">{formatEur(metrics.totalVal)}</div>
                <div
                  className={`text-[10px] font-medium mt-0.5 ${
                    metrics.deltaVal > 0.01
                      ? 'text-emerald-400'
                      : metrics.deltaVal < -0.01
                      ? 'text-rose-400'
                      : 'text-slate-500'
                  }`}
                >
                  {Math.abs(metrics.deltaVal) >= 0.01
                    ? `${metrics.deltaVal > 0 ? '▲ +' : '▼ '}${formatEur(metrics.deltaVal)} dall'aggiunta`
                    : 'In linea con aggiunta'}
                </div>
              </div>

              <div className="vault-panel rounded-2xl p-3.5 w-[195px] flex flex-col justify-between">
                <div className="text-[11px] text-slate-400 flex items-center gap-1.5">
                  <Library className="w-3.5 h-3.5 text-indigo-400" /> Carte in Collezione
                </div>
                <div className="text-lg font-bold text-white mt-1">{metrics.totalCopies}</div>
                <div className="text-[10px] text-slate-400 mt-0.5">
                  {metrics.uniqueCount} uniche • {metrics.foilCopies} foil
                </div>
              </div>

              <div className="vault-panel rounded-2xl p-3.5 w-[250px] flex flex-col justify-between">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] text-slate-400 flex items-center gap-1">
                    <Tag className="w-3.5 h-3.5 text-amber-400" /> Offerte Wishlist
                  </span>
                  <button
                    type="button"
                    onClick={handleOpenDeals}
                    className="px-2 py-1 rounded-lg bg-amber-500/15 text-[11px] text-amber-300 font-semibold cursor-pointer"
                  >
                    Vedi tutte ↗
                  </button>
                </div>
                <div className="mt-1.5 space-y-1">
                  {metrics.topDeals.length > 0 ? (
                    metrics.topDeals.map((d) => (
                      <a
                        key={d.id}
                        href={
                          sanitizeDomainHttpsUrl(d.cardmarketUrl, ['cardmarket.com']) ||
                          buildCardmarketSearchUrl(d.name, d.setName, d.layout, d.language, d.setCode)
                        }
                        target="_blank"
                        rel="noopener noreferrer"
                        className="flex items-center justify-between gap-1.5 py-1 text-[11px] rounded hover:bg-white/5"
                      >
                        <span className="text-slate-200 truncate">{d.name}</span>
                        <span className="flex items-center gap-1 shrink-0">
                          <span className="text-emerald-300 font-semibold">{formatEur(d.priceEur)}</span>
                          {d.drop >= 1 && (
                            <span className="px-1 rounded bg-emerald-500/20 text-emerald-300 font-bold">
                              -{Math.round(d.drop)}%
                            </span>
                          )}
                          <ExternalLink className="w-3 h-3 text-blue-300" />
                        </span>
                      </a>
                    ))
                  ) : (
                    <div className="text-[11px] text-slate-500">Aggiungi carte in Wishlist</div>
                  )}
                </div>
              </div>

              <div className="vault-panel rounded-2xl p-3.5 w-[180px] flex flex-col justify-between">
                <div className="text-[11px] text-slate-400 flex items-center gap-1.5">
                  <Layers className="w-3.5 h-3.5 text-purple-400" /> Mazzi Costruiti
                </div>
                <div className="text-lg font-bold text-white mt-1">{decks.length}</div>
                <div className="text-[10px] text-slate-400 mt-0.5">{metrics.assignedCards} carte assegnate</div>
              </div>

              <div className="vault-panel rounded-2xl p-3.5 w-[230px] flex flex-col justify-between">
                <div className="flex items-center justify-between gap-1.5">
                  <span className="text-[11px] font-semibold text-emerald-300 truncate">{sourceLabel}</span>
                  <button
                    type="button"
                    onClick={() => setPriceModalOpen(true)}
                    className="px-2 py-1 rounded-lg bg-slate-800/80 text-[11px] text-slate-300 flex items-center gap-1 cursor-pointer shrink-0"
                  >
                    <Settings2 className="w-3 h-3" /> Fonte
                  </button>
                </div>
                <button
                  type="button"
                  disabled={priceSyncRunning}
                  onClick={() => runGlobalPriceSync(false)}
                  className="mt-2 w-full py-2 px-3 rounded-xl bg-emerald-500/15 border border-emerald-500/35 text-emerald-200 text-xs font-semibold flex items-center justify-center gap-1.5 disabled:opacity-60 cursor-pointer"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${priceSyncRunning ? 'animate-spin' : ''}`} />
                  {priceSyncRunning ? priceSyncProgress : 'Aggiorna Prezzi'}
                </button>
                <div className="text-[10px] text-slate-500 mt-1.5 flex items-center justify-between gap-1 truncate">
                  <span>Sync: {lastSyncStr}</span>
                  <span className="truncate">{countdownLabel}</span>
                </div>
              </div>
            </div>
          )}
        </section>
      ) : (
        <section className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3 mb-5 no-print">
        {/* KPI 1: Valore Collezione */}
        <div className="vault-panel rounded-2xl p-3.5 flex flex-col justify-between">
          <div className="text-[11px] text-slate-400 flex items-center gap-1.5">
            <TrendingUp className="w-3.5 h-3.5 text-emerald-400" /> Valore Collezione
          </div>
          <div className="text-lg sm:text-xl font-bold text-emerald-300 mt-1">
            {formatEur(metrics.totalVal)}
          </div>
          <div
            className={`text-[10px] font-medium mt-0.5 ${
              metrics.deltaVal > 0.01
                ? 'text-emerald-400'
                : metrics.deltaVal < -0.01
                ? 'text-rose-400'
                : 'text-slate-500'
            }`}
          >
            {Math.abs(metrics.deltaVal) >= 0.01
              ? `${metrics.deltaVal > 0 ? '▲ +' : '▼ '}${formatEur(metrics.deltaVal)} dall'aggiunta`
              : 'In linea con aggiunta'}
          </div>
        </div>

        {/* KPI 2: Carte in Collezione */}
        <div className="vault-panel rounded-2xl p-3.5 flex flex-col justify-between">
          <div className="text-[11px] text-slate-400 flex items-center gap-1.5">
            <Library className="w-3.5 h-3.5 text-indigo-400" /> Carte in Collezione
          </div>
          <div className="text-lg sm:text-xl font-bold text-white mt-1">
            {metrics.totalCopies}
          </div>
          <div className="text-[10px] text-slate-400 mt-0.5">
            {metrics.uniqueCount} uniche • {metrics.foilCopies} foil
          </div>
        </div>

        {/* KPI 3: Offerte Cardmarket (Solo Wishlist) */}
        <div className="vault-panel rounded-2xl p-3.5 flex flex-col justify-between col-span-2 sm:col-span-1">
          <div className="flex items-center justify-between gap-1">
            <span className="text-[11px] text-slate-400 flex items-center gap-1">
              <Tag className="w-3.5 h-3.5 text-amber-400" /> Offerte Wishlist
            </span>
            <button
              type="button"
              onClick={handleOpenDeals}
              className="text-[10px] text-amber-300 hover:underline font-semibold cursor-pointer touch-device:px-2 touch-device:py-1 touch-device:rounded-lg touch-device:bg-amber-500/10"
            >
              Vedi tutte ↗
            </button>
          </div>
          <div className="mt-1 space-y-0.5">
            {metrics.topDeals.length > 0 ? (
              metrics.topDeals.map((d) => (
                <div key={d.id} className="flex items-center justify-between gap-1 text-[10px]">
                  <span className="text-slate-200 truncate">{d.name}</span>
                  <span className="flex items-center gap-1 shrink-0">
                    <span className="text-emerald-300 font-semibold">{formatEur(d.priceEur)}</span>
                    {d.drop >= 1 && (
                      <span className="px-1 rounded bg-emerald-500/20 text-emerald-300 font-bold">
                        -{Math.round(d.drop)}%
                      </span>
                    )}
                    <a
                      href={
                        sanitizeDomainHttpsUrl(d.cardmarketUrl, ['cardmarket.com']) ||
                        buildCardmarketSearchUrl(d.name, d.setName, d.layout, d.language, d.setCode)
                      }
                      target="_blank"
                      rel="noopener noreferrer"
                      aria-label={`Apri ${d.name} su Cardmarket`}
                      className="text-blue-300 hover:text-blue-200 touch-device:p-1.5"
                    >
                      <ExternalLink className="w-2.5 h-2.5 touch-device:w-3.5 touch-device:h-3.5" />
                    </a>
                  </span>
                </div>
              ))
            ) : (
              <div className="text-[10px] text-slate-500">Aggiungi carte in Wishlist</div>
            )}
          </div>
        </div>

        {/* KPI 4: Mazzi Costruiti */}
        <div className="vault-panel rounded-2xl p-3.5 flex flex-col justify-between">
          <div className="text-[11px] text-slate-400 flex items-center gap-1.5">
            <Layers className="w-3.5 h-3.5 text-purple-400" /> Mazzi Costruiti
          </div>
          <div className="text-lg sm:text-xl font-bold text-white mt-1">{decks.length}</div>
          <div className="text-[10px] text-slate-400 mt-0.5">{metrics.assignedCards} carte assegnate</div>
        </div>

        {/* KPI 5: Quotazioni Cardmarket & Auto-Sync 2h */}
        <div className="vault-panel rounded-2xl p-3.5 flex flex-col justify-between">
          <div className="flex items-center justify-between gap-1">
            <span className="text-[10px] font-semibold text-emerald-300 truncate">{sourceLabel}</span>
            <button
              type="button"
              onClick={() => setPriceModalOpen(true)}
              className="text-[10px] text-slate-400 hover:text-white flex items-center gap-0.5 cursor-pointer touch-device:px-2 touch-device:py-1 touch-device:rounded-lg touch-device:bg-slate-800/80"
            >
              <Settings2 className="w-3 h-3" /> Fonte
            </button>
          </div>

          <button
            type="button"
            disabled={priceSyncRunning}
            onClick={() => runGlobalPriceSync(false)}
            className="mt-1.5 w-full py-1.5 touch-device:py-2.5 px-2 rounded-lg bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-500/35 text-emerald-200 text-[11px] font-semibold flex items-center justify-center gap-1.5 disabled:opacity-60 cursor-pointer"
          >
            <RefreshCw className={`w-3 h-3 ${priceSyncRunning ? 'animate-spin' : ''}`} />
            {priceSyncRunning ? priceSyncProgress : 'Aggiorna Prezzi'}
          </button>

          <div className="text-[9px] text-slate-500 mt-1 flex items-center justify-between gap-1 truncate">
            <span>Sync: {lastSyncStr}</span>
            <span className="truncate">{countdownLabel}</span>
          </div>
        </div>
      </section>
      )}

      {priceModalOpen && (
        <Suspense fallback={null}>
          <PriceSourceModal open={true} onClose={() => setPriceModalOpen(false)} />
        </Suspense>
      )}
      {!onOpenDeals && dealsModalOpen && (
        <Suspense fallback={null}>
          <CardmarketDealsModal open={true} onClose={() => setDealsModalOpen(false)} />
        </Suspense>
      )}
    </>
  );
};

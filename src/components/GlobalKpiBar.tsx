import React, { useEffect, useMemo, useState } from 'react';
import { RefreshCw, Settings2, ExternalLink, TrendingUp, Library, Layers, Tag } from 'lucide-react';
import { useVaultStore } from '../store/useVaultStore';
import { buildCardmarketSearchUrl, formatEur } from '../lib/mtgUtils';
import { PriceSourceModal } from './PriceSourceModal';
import { CardmarketDealsModal } from './CardmarketDealsModal';

const AUTO_SYNC_INTERVAL_MS = 2 * 60 * 60 * 1000; // 2 hours

export const GlobalKpiBar: React.FC = () => {
  const collection = useVaultStore((s) => s.collection);
  const wishlist = useVaultStore((s) => s.wishlist);
  const decks = useVaultStore((s) => s.decks);
  const priceSettings = useVaultStore((s) => s.meta.priceSettings);
  const priceSyncRunning = useVaultStore((s) => s.priceSyncRunning);
  const priceSyncProgress = useVaultStore((s) => s.priceSyncProgress);
  const runGlobalPriceSync = useVaultStore((s) => s.runGlobalPriceSync);

  const [priceModalOpen, setPriceModalOpen] = useState(false);
  const [dealsModalOpen, setDealsModalOpen] = useState(false);
  const [nowTick, setNowTick] = useState(Date.now());

  // 2-hour auto-sync background scheduler + live countdown ticker
  useEffect(() => {
    const id = setInterval(() => {
      const now = Date.now();
      setNowTick(now);
      if (priceSettings.autoSyncEnabled && !priceSyncRunning) {
        const last = priceSettings.lastSyncedAt || 0;
        if (last > 0 && now - last >= AUTO_SYNC_INTERVAL_MS) {
          runGlobalPriceSync(true);
        }
      }
    }, 60_000);
    return () => clearInterval(id);
  }, [priceSettings.autoSyncEnabled, priceSettings.lastSyncedAt, priceSyncRunning, runGlobalPriceSync]);

  const metrics = useMemo(() => {
    let totalVal = 0;
    let initialVal = 0;
    let totalCopies = 0;
    let foilCopies = 0;

    for (const c of collection) {
      const q = c.qty || 1;
      totalCopies += q;
      if (c.foil) foilCopies += q;
      const p = c.priceEur || 0;
      totalVal += p * q;
      initialVal += (c.initialPrice && c.initialPrice > 0 ? c.initialPrice : p) * q;
    }

    const deltaVal = totalVal - initialVal;
    const assignedCards = decks.reduce(
      (sum, d) =>
        sum +
        (d.commander ? 1 : 0) +
        (d.partnerCommander ? 1 : 0) +
        d.mainboard.reduce((s, c) => s + (c.qty || 1), 0),
      0
    );

    const topDeals = wishlist
      .map((w) => {
        const base = w.initialPrice && w.initialPrice > 0 ? w.initialPrice : w.priceEur;
        const drop = base > 0 ? ((base - (w.priceEur || 0)) / base) * 100 : 0;
        return { ...w, drop };
      })
      .sort((a, b) => b.drop - a.drop || (a.priceEur || 0) - (b.priceEur || 0))
      .slice(0, 3);

    return {
      totalVal,
      deltaVal,
      totalCopies,
      uniqueCount: collection.length,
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
              onClick={() => setDealsModalOpen(true)}
              className="text-[10px] text-amber-300 hover:underline font-semibold cursor-pointer"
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
                      href={d.cardmarketUrl || buildCardmarketSearchUrl(d.name, d.setName)}
                      target="_blank"
                      rel="noreferrer"
                      className="text-blue-300 hover:text-blue-200"
                    >
                      <ExternalLink className="w-2.5 h-2.5" />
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
              className="text-[10px] text-slate-400 hover:text-white flex items-center gap-0.5 cursor-pointer"
            >
              <Settings2 className="w-3 h-3" /> Fonte
            </button>
          </div>

          <button
            type="button"
            disabled={priceSyncRunning}
            onClick={() => runGlobalPriceSync(false)}
            className="mt-1.5 w-full py-1.5 px-2 rounded-lg bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-500/35 text-emerald-200 text-[11px] font-semibold flex items-center justify-center gap-1.5 disabled:opacity-60 cursor-pointer"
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

      <PriceSourceModal open={priceModalOpen} onClose={() => setPriceModalOpen(false)} />
      <CardmarketDealsModal open={dealsModalOpen} onClose={() => setDealsModalOpen(false)} />
    </>
  );
};

import React, { Suspense, lazy, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import { useLocation } from 'react-router-dom';
import {
  BarChart3,
  TrendingUp,
  TrendingDown,
  Camera,
  Scale,
  Search,
  RotateCcw,
  CheckCircle2,
  Loader2,
  Trash2,
  X,
} from 'lucide-react';
import { useVaultStore } from '../store/useVaultStore';
import { flattenFolderTreeOptions, getSubtreeIds } from '../lib/folderTree';
import type { Album, CardRecord, PriceSettings } from '../types/mtg';
import {
  computePriceDelta,
  formatEur,
  getCardColorCategory,
  getPrimaryCardTypeLabel,
  isLandCard,
  mapScryfallLangToCardLanguage,
  matchesSearchQuery,
  resolveColorHex,
} from '../lib/mtgUtils';
import {
  extractScryfallPriceEur,
  isAbortError,
  scryfallToCardBase,
  searchCardsByName,
  type ScryfallCard,
} from '../lib/scryfall';
import { AreaLineChart, DonutChart, StackedBarChart } from '../components/SvgCharts';
import { ManaPip } from '../components/ManaSymbol';
const CardDetailModal = lazy(() =>
  import('../components/CardDetailModal').then((m) => ({ default: m.CardDetailModal }))
);
import { ConfirmModal } from '../components/ConfirmModal';

interface TradeGivenRow {
  card: CardRecord;
  qty: number;
}
interface TradeReceivedRow {
  sc: ScryfallCard;
  qty: number;
  priceEur: number;
}

interface TradeCalculatorPanelProps {
  collection: CardRecord[];
  albums: Album[];
  priceSettings: PriceSettings;
}

const TradeCalculatorPanel = React.memo<TradeCalculatorPanelProps>(
  ({ collection, albums, priceSettings }) => {
    const applyTradeToCollection = useVaultStore((s) => s.applyTradeToCollection);
    const addToast = useVaultStore((s) => s.addToast);

    // Real Trade Binder Calculator state (isolated so typing never re-renders SVG charts above)
    const [giveSearch, setGiveSearch] = useState('');
    const deferredGiveSearch = useDeferredValue(giveSearch);
    const [givenRows, setGivenRows] = useState<TradeGivenRow[]>([]);
    const [recvSearch, setRecvSearch] = useState('');
    const [recvResults, setRecvResults] = useState<ScryfallCard[]>([]);
    const [recvLoading, setRecvLoading] = useState(false);
    const [recvSearched, setRecvSearched] = useState(false);
    const [recvError, setRecvError] = useState<string | null>(null);
    const [receivedRows, setReceivedRows] = useState<TradeReceivedRow[]>([]);
    const [recvTargetAlbum, setRecvTargetAlbum] = useState(albums[0]?.id || 'album_main');
    const albumTreeOptions = useMemo(() => flattenFolderTreeOptions(albums), [albums]);
    const [applyingTrade, setApplyingTrade] = useState(false);
    const [confirmTradeOpen, setConfirmTradeOpen] = useState(false);
    const mountedRef = useRef(true);

    useEffect(() => {
      mountedRef.current = true;
      return () => {
        mountedRef.current = false;
      };
    }, []);

    useEffect(() => {
      if (!albums.some((a) => a.id === recvTargetAlbum) && albums[0]) {
        setRecvTargetAlbum(albums[0].id);
      }
    }, [albums, recvTargetAlbum]);

    // Debounced Scryfall search for Trade Receive side
    useEffect(() => {
      if (recvSearch.trim().length < 2) {
        setRecvResults([]);
        setRecvLoading(false);
        setRecvSearched(false);
        setRecvError(null);
        return;
      }
      let alive = true;
      const controller = new AbortController();
      const t = setTimeout(async () => {
        setRecvLoading(true);
        setRecvError(null);
        try {
          const list = await searchCardsByName(recvSearch, {
            extraFilter: 'game:paper',
            limit: 8,
            includeMultilingual: true,
            signal: controller.signal,
          });
          if (alive) {
            setRecvResults(list);
            setRecvSearched(true);
          }
        } catch (err) {
          if (!alive || isAbortError(err)) return;
          setRecvResults([]);
          setRecvSearched(true);
          setRecvError((err as Error).message || 'Errore ricerca Scryfall.');
        } finally {
          if (alive) setRecvLoading(false);
        }
      }, 300);
      return () => {
        alive = false;
        clearTimeout(t);
        controller.abort();
      };
    }, [recvSearch]);

    const giveMatches = useMemo(() => {
      if (deferredGiveSearch.trim().length < 2) return [];
      const q = deferredGiveSearch.trim();
      return collection
        .filter((c) => matchesSearchQuery(`${c.name} ${c.printedName || ''} ${c.setCode}`, q))
        .slice(0, 8);
    }, [collection, deferredGiveSearch]);

    // Resolve live collection entries so trade quantities & prices stay accurate if collection changes
    const liveGivenRows = useMemo(() => {
      const byId = new Map(collection.map((c) => [c.id, c]));
      return givenRows
        .map((r) => {
          const live = byId.get(r.card.id);
          if (!live) return null;
          return { card: live, qty: Math.min(live.qty || 1, Math.max(1, r.qty)) };
        })
        .filter((x): x is TradeGivenRow => x !== null);
    }, [collection, givenRows]);

    const givenTotal = liveGivenRows.reduce((s, r) => s + (r.card.priceEur || 0) * r.qty, 0);
    const receivedTotal = receivedRows.reduce((s, r) => s + r.priceEur * r.qty, 0);
    const tradeDiff = receivedTotal - givenTotal;

    const handleApplyTrade = async () => {
      if (!liveGivenRows.length && !receivedRows.length) return;
      setConfirmTradeOpen(false);
      setApplyingTrade(true);
      try {
        await applyTradeToCollection(
          liveGivenRows.map((g) => ({ cardId: g.card.id, qty: g.qty })),
          receivedRows.map((r) => ({
            ...scryfallToCardBase(r.sc, false, priceSettings),
            albumId: recvTargetAlbum || albums[0]?.id || 'album_main',
            condition: 'NM',
            language: mapScryfallLangToCardLanguage(r.sc.lang),
            qty: Math.max(1, Math.min(9999, Math.round(Number(r.qty) || 1))),
            priceEur: r.priceEur,
            initialPrice: r.priceEur,
          }))
        );
        if (mountedRef.current) {
          setGivenRows([]);
          setReceivedRows([]);
        }
        addToast('Scambio applicato alla Collezione con successo!', 'success');
      } catch (err) {
        addToast((err as Error).message || 'Errore durante l\'applicazione dello scambio.', 'error');
      } finally {
        if (mountedRef.current) setApplyingTrade(false);
      }
    };

    return (
      <>
        <section id="trade" className="vault-panel rounded-2xl p-5 space-y-4 border-indigo-500/30 scroll-mt-20">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="font-display text-lg font-bold text-white flex items-center gap-2">
                <Scale className="w-5 h-5 text-indigo-400" /> Calcolatore Scambi (Trade Binder Live)
              </h2>
              <p className="text-xs text-slate-400">
                Cerca le carte che cedi dal tuo Vault, cerca quelle che ricevi su Scryfall e applica lo scambio in 1 clic!
              </p>
            </div>
            <div className="flex items-center gap-2">
              <span
                className={`text-xs font-bold px-3 py-1.5 rounded-full ${
                  Math.abs(tradeDiff) <= 1
                    ? 'bg-emerald-500/20 text-emerald-300'
                    : tradeDiff > 0
                    ? 'bg-sky-500/20 text-sky-300'
                    : 'bg-amber-500/20 text-amber-300'
                }`}
              >
                Bilancio: {tradeDiff >= 0 ? '+' : ''}
                {formatEur(tradeDiff)}
              </span>
              <button
                type="button"
                onClick={() => {
                  setGivenRows([]);
                  setReceivedRows([]);
                }}
                className="px-2.5 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-xs text-slate-300 flex items-center gap-1 cursor-pointer"
              >
                <RotateCcw className="w-3.5 h-3.5" /> Azzera
              </button>
            </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-5 text-xs">
            {/* LEFT: Cards You Give (Search Entire Collection) */}
            <div className="p-4 rounded-2xl bg-slate-900/75 border border-slate-800 space-y-3">
              <div className="flex items-center justify-between">
                <span className="font-bold text-rose-300">📤 Carte che Cedi</span>
                <strong className="text-white">{formatEur(givenTotal)}</strong>
              </div>

              <div className="relative">
                <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" aria-hidden="true" />
                <input
                  type="text"
                  aria-label="Cerca carte che cedi nella tua collezione"
                  value={giveSearch}
                  onChange={(e) => setGiveSearch(e.target.value)}
                  placeholder="Cerca in tutta la tua collezione..."
                  className="w-full pl-8 pr-8 py-2 rounded-xl bg-slate-950 border border-slate-700 text-white"
                />
                {giveSearch && (
                  <button
                    type="button"
                    aria-label="Cancella ricerca carte che cedi"
                    onClick={() => setGiveSearch('')}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-white cursor-pointer av-hit-expand"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                )}
                {giveMatches.length > 0 && (
                  <div className="absolute left-0 right-0 top-full mt-1 z-20 rounded-xl bg-[#141724] border border-slate-700 shadow-2xl max-h-52 overflow-y-auto divide-y divide-slate-800">
                    {giveMatches.map((c) => (
                      <button
                        key={c.id}
                        type="button"
                        onClick={() => {
                          setGivenRows((prev) => {
                            const exists = prev.find((x) => x.card.id === c.id);
                            if (exists) {
                              return prev.map((x) =>
                                x.card.id === c.id ? { ...x, qty: Math.min(c.qty || 1, x.qty + 1) } : x
                              );
                            }
                            return [...prev, { card: c, qty: 1 }];
                          });
                          setGiveSearch('');
                        }}
                        className="w-full p-2 mobile-tablet:p-3 text-left hover:bg-white/5 flex items-center justify-between gap-2 cursor-pointer"
                      >
                        <span className="truncate mobile-tablet:whitespace-normal text-white">
                          {c.printedName || c.name}{' '}
                          <span className="text-slate-400 font-mono phone:block">
                            ({c.setCode} · {c.condition} · disp. {c.qty}x{c.foil ? ' ✨' : ''})
                          </span>
                        </span>
                        <span className="text-emerald-300 font-bold shrink-0">{formatEur(c.priceEur)}</span>
                      </button>
                    ))}
                  </div>
                )}
              </div>

              <div className="space-y-1.5 min-h-[90px]">
                {liveGivenRows.map((row) => (
                  <div
                    key={row.card.id}
                    className="p-2 rounded-xl bg-slate-950/80 border border-slate-800 flex items-center justify-between gap-2"
                  >
                    <div className="min-w-0">
                      <div className="font-semibold text-white truncate">{row.card.name}</div>
                      <div className="text-[10px] text-slate-400">
                        {row.card.setCode} • max {row.card.qty}x • {formatEur(row.card.priceEur)} cad.
                      </div>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        aria-label={`Riduci quantità di ${row.card.name}`}
                        onClick={() =>
                          setGivenRows((p) =>
                            p.map((x) =>
                              x.card.id === row.card.id
                                ? { ...x, qty: Math.max(1, Math.min(row.card.qty || 1, x.qty) - 1) }
                                : x
                            )
                          )
                        }
                        className="w-5 h-5 av-stepper-btn rounded bg-slate-800 text-white cursor-pointer"
                      >
                        -
                      </button>
                      <span className="font-bold w-4 text-center">{row.qty}</span>
                      <button
                        type="button"
                        aria-label={`Aumenta quantità di ${row.card.name}`}
                        onClick={() =>
                          setGivenRows((p) =>
                            p.map((x) =>
                              x.card.id === row.card.id
                                ? { ...x, qty: Math.min(row.card.qty || 1, Math.min(row.card.qty || 1, x.qty) + 1) }
                                : x
                            )
                          )
                        }
                        className="w-5 h-5 av-stepper-btn rounded bg-slate-800 text-white cursor-pointer"
                      >
                        +
                      </button>
                      <button
                        type="button"
                        aria-label={`Rimuovi ${row.card.name}`}
                        onClick={() => setGivenRows((p) => p.filter((x) => x.card.id !== row.card.id))}
                        className="p-1 mobile-tablet:p-2 text-slate-500 hover:text-rose-400 cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5 mobile-tablet:w-4 mobile-tablet:h-4" />
                      </button>
                    </div>
                  </div>
                ))}
                {liveGivenRows.length === 0 && (
                  <p className="text-slate-500 text-center py-6">Cerca e aggiungi carte che cedi.</p>
                )}
              </div>
            </div>

            {/* RIGHT: Cards You Receive (Live Scryfall Search!) */}
            <div className="p-4 rounded-2xl bg-slate-900/75 border border-slate-800 space-y-3">
              <div className="flex items-center justify-between">
                <span className="font-bold text-emerald-300">📥 Carte che Ricevi (Scryfall Live)</span>
                <strong className="text-white">{formatEur(receivedTotal)}</strong>
              </div>

              <div className="relative">
                <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" aria-hidden="true" />
                <input
                  type="text"
                  aria-label="Cerca carte che ricevi su Scryfall"
                  value={recvSearch}
                  onChange={(e) => setRecvSearch(e.target.value)}
                  placeholder="Cerca carte su Scryfall (IT/EN)..."
                  className="w-full pl-8 pr-8 py-2 rounded-xl bg-slate-950 border border-slate-700 text-white"
                />
                {recvSearch && !recvLoading && (
                  <button
                    type="button"
                    aria-label="Cancella ricerca Scryfall"
                    onClick={() => {
                      setRecvSearch('');
                      setRecvResults([]);
                    }}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-white cursor-pointer av-hit-expand"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                )}
                {recvLoading && (
                  <Loader2 className="w-3.5 h-3.5 animate-spin text-indigo-400 absolute right-3 top-1/2 -translate-y-1/2" />
                )}
                {recvError && (
                  <div className="mt-1.5 px-2.5 py-1.5 rounded-lg bg-rose-500/15 border border-rose-500/35 text-[11px] text-rose-200">
                    {recvError}
                  </div>
                )}
                {!recvLoading && !recvError && recvSearched && recvResults.length === 0 && recvSearch.trim().length >= 2 && (
                  <div className="mt-1.5 text-[11px] text-slate-400">
                    Nessuna carta trovata su Scryfall per &ldquo;{recvSearch.trim()}&rdquo;.
                  </div>
                )}
                {recvResults.length > 0 && (
                  <div className="absolute left-0 right-0 top-full mt-1 z-20 rounded-xl bg-[#141724] border border-slate-700 shadow-2xl max-h-52 overflow-y-auto divide-y divide-slate-800">
                    {recvResults.map((sc) => {
                      const price = extractScryfallPriceEur(sc, false, priceSettings);
                      return (
                        <button
                          key={sc.id}
                          type="button"
                          onClick={() => {
                            setReceivedRows((prev) => {
                              const exists = prev.find((x) => x.sc.id === sc.id);
                              if (exists) {
                                return prev.map((x) => (x.sc.id === sc.id ? { ...x, qty: x.qty + 1 } : x));
                              }
                              return [...prev, { sc, qty: 1, priceEur: price }];
                            });
                            setRecvSearch('');
                            setRecvResults([]);
                          }}
                          className="w-full p-2 mobile-tablet:p-3 text-left hover:bg-white/5 flex items-center justify-between gap-2 cursor-pointer"
                        >
                          <span className="truncate text-white">
                            {sc.printed_name || sc.name}{' '}
                            <span className="text-slate-400 font-mono uppercase">({sc.set})</span>
                          </span>
                          <span className="text-emerald-300 font-bold shrink-0">{formatEur(price)}</span>
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>

              <div className="space-y-1.5 min-h-[90px]">
                {receivedRows.map((row) => (
                  <div
                    key={row.sc.id}
                    className="p-2 rounded-xl bg-slate-950/80 border border-slate-800 flex items-center justify-between gap-2"
                  >
                    <div className="min-w-0">
                      <div className="font-semibold text-white truncate">{row.sc.name}</div>
                      <div className="text-[10px] text-slate-400 uppercase">
                        {row.sc.set} • {formatEur(row.priceEur)} cad.
                      </div>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        aria-label={`Riduci quantità di ${row.sc.name}`}
                        onClick={() =>
                          setReceivedRows((p) =>
                            p.map((x) => (x.sc.id === row.sc.id ? { ...x, qty: Math.max(1, x.qty - 1) } : x))
                          )
                        }
                        className="w-5 h-5 av-stepper-btn rounded bg-slate-800 text-white cursor-pointer"
                      >
                        -
                      </button>
                      <span className="font-bold w-4 text-center">{row.qty}</span>
                      <button
                        type="button"
                        aria-label={`Aumenta quantità di ${row.sc.name}`}
                        onClick={() =>
                          setReceivedRows((p) =>
                            p.map((x) => (x.sc.id === row.sc.id ? { ...x, qty: x.qty + 1 } : x))
                          )
                        }
                        className="w-5 h-5 av-stepper-btn rounded bg-slate-800 text-white cursor-pointer"
                      >
                        +
                      </button>
                      <button
                        type="button"
                        aria-label={`Rimuovi ${row.sc.name}`}
                        onClick={() => setReceivedRows((p) => p.filter((x) => x.sc.id !== row.sc.id))}
                        className="p-1 mobile-tablet:p-2 text-slate-500 hover:text-rose-400 cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5 mobile-tablet:w-4 mobile-tablet:h-4" />
                      </button>
                    </div>
                  </div>
                ))}
                {receivedRows.length === 0 && (
                  <p className="text-slate-500 text-center py-6">Cerca su Scryfall le carte che ricevi.</p>
                )}
              </div>
            </div>
          </div>

          {/* Apply Trade Bar */}
          <div className="flex flex-wrap items-center justify-between gap-3 pt-3 border-t border-slate-800 text-xs">
            <div className="flex flex-wrap items-center gap-2 min-w-0 max-w-full">
              <span className="text-slate-400 shrink-0">Album per carte ricevute:</span>
              <select
                aria-label="Album di destinazione per carte ricevute nello scambio"
                value={recvTargetAlbum}
                onChange={(e) => setRecvTargetAlbum(e.target.value)}
                className="px-3 py-1.5 rounded-xl bg-slate-900 border border-slate-700 text-white min-w-0 max-w-full"
              >
                {albumTreeOptions.map(({ item: a, pathLabel }) => (
                  <option key={a.id} value={a.id}>
                    {a.icon || '📚'} {pathLabel}
                  </option>
                ))}
              </select>
            </div>

            <button
              type="button"
              disabled={applyingTrade || (!liveGivenRows.length && !receivedRows.length)}
              onClick={() => setConfirmTradeOpen(true)}
              className="px-4 py-2 phone:w-full phone:justify-center rounded-xl bg-emerald-600 hover:bg-emerald-500 disabled:opacity-40 text-white font-semibold flex items-center gap-1.5 cursor-pointer"
            >
              <CheckCircle2 className="w-4 h-4" />
              {applyingTrade ? 'Applicazione scambio...' : 'Conferma e Applica Scambio alla Collezione'}
            </button>
          </div>
        </section>

        {confirmTradeOpen && (
          <ConfirmModal
            open={true}
            title="Conferma Applicazione Scambio"
            message={`Applicare lo scambio? Cederai ${liveGivenRows.reduce((s, r) => s + r.qty, 0)} carte (${formatEur(givenTotal)}) e riceverai ${receivedRows.reduce((s, r) => s + r.qty, 0)} carte (${formatEur(receivedTotal)}).`}
            confirmLabel="Applica Scambio"
            danger={false}
            onConfirm={handleApplyTrade}
            onCancel={() => setConfirmTradeOpen(false)}
          />
        )}
      </>
    );
  }
);
TradeCalculatorPanel.displayName = 'TradeCalculatorPanel';

export const StatsPage: React.FC = () => {
  const location = useLocation();
  const collection = useVaultStore((s) => s.collection);
  const metaHydrated = useVaultStore((s) => s.metaHydrated);
  const syncFromCache = useVaultStore((s) => s.syncFromCache);
  const isDemo = useVaultStore((s) => s.isDemo);
  const albums = useVaultStore((s) => s.meta.albums);
  const valueHistory = useVaultStore((s) => s.meta.valueHistory);
  const priceSettings = useVaultStore((s) => s.meta.priceSettings);
  const recordValueSnapshot = useVaultStore((s) => s.recordValueSnapshot);
  const addToast = useVaultStore((s) => s.addToast);

  const [inspectCardId, setInspectCardId] = useState<string | null>(null);
  const inspectCard = useMemo(
    () => (inspectCardId ? collection.find((c) => c.id === inspectCardId) || null : null),
    [inspectCardId, collection]
  );
  const [recordingSnapshot, setRecordingSnapshot] = useState(false);

  // Smooth-scroll to #trade when navigated from Home / Collection links
  useEffect(() => {
    if (location.hash === '#trade') {
      const el = document.getElementById('trade');
      if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  }, [location.hash]);

  // Auto-record today's snapshot ONLY after live server hydration (skip stale cache snapshots)
  const snapshotRecordedRef = useRef(false);
  useEffect(() => {
    if (
      metaHydrated &&
      (isDemo || !syncFromCache) &&
      collection.length > 0 &&
      !snapshotRecordedRef.current
    ) {
      snapshotRecordedRef.current = true;
      recordValueSnapshot().catch(() => {
        // Non-fatal snapshot failure
      });
    }
  }, [metaHydrated, isDemo, syncFromCache, collection.length, recordValueSnapshot]);

  const analytics = useMemo(() => {
    // 7 categories including Multicolore (no double counting!)
    const colorCounts: Record<string, number> = { W: 0, U: 0, B: 0, R: 0, G: 0, C: 0, M: 0 };
    const rarityCounts: Record<string, number> = {
      mythic: 0,
      rare: 0,
      uncommon: 0,
      common: 0,
      special: 0,
      bonus: 0,
    };
    const typeCounts = new Map<string, number>();
    const curveCounts = [0, 0, 0, 0, 0, 0, 0, 0]; // CMC 0..7+
    const knownAlbumIds = new Set(albums.map((a) => a.id));
    const albumStatsMap = new Map<string, { unique: number; totalQty: number; value: number }>();
    const orphanStats = { unique: 0, totalQty: 0, value: 0 };

    let totalValue = 0;
    let totalCards = 0;

    for (const c of collection) {
      const qty = c.qty || 1;
      const cardVal = (c.priceEur || 0) * qty;
      totalCards += qty;
      totalValue += cardVal;

      const aid = c.albumId || 'album_main';
      if (knownAlbumIds.has(aid)) {
        const entry = albumStatsMap.get(aid);
        if (entry) {
          entry.unique += 1;
          entry.totalQty += qty;
          entry.value += cardVal;
        } else {
          albumStatsMap.set(aid, { unique: 1, totalQty: qty, value: cardVal });
        }
      } else {
        orphanStats.unique += 1;
        orphanStats.totalQty += qty;
        orphanStats.value += cardVal;
      }

      const cat = getCardColorCategory(c);
      colorCounts[cat] = (colorCounts[cat] || 0) + qty;

      const rar = (c.rarity || 'common').toLowerCase();
      if (rarityCounts[rar] !== undefined) rarityCounts[rar] += qty;
      else rarityCounts.special += qty;

      const tp = getPrimaryCardTypeLabel(c.typeLine);
      typeCounts.set(tp, (typeCounts.get(tp) || 0) + qty);

      if (!isLandCard(c.typeLine)) {
        const bucket = Math.min(7, Math.max(0, Math.round(c.cmc || 0)));
        curveCounts[bucket] += qty;
      }
    }

    const withDelta = collection
      .map((c) => ({
        card: c,
        ...computePriceDelta(c.priceEur, c.initialPrice, c.qty || 1),
      }))
      .filter((x) => x.hasDelta);

    const topGainers = withDelta
      .filter((x) => x.diff > 0)
      .sort((a, b) => b.diff - a.diff)
      .slice(0, 5);

    const topLosers = withDelta
      .filter((x) => x.diff < 0)
      .sort((a, b) => a.diff - b.diff)
      .slice(0, 5);

    const topValuable = collection
      .slice()
      .sort((a, b) => (b.priceEur || 0) - (a.priceEur || 0))
      .slice(0, 5);

    const albumBreakdown = flattenFolderTreeOptions(albums).map(({ item: a, depth, pathLabel }) => {
      const subtree = getSubtreeIds(albums, a.id);
      let unique = 0;
      let copies = 0;
      let value = 0;
      for (const id of subtree) {
        const st = albumStatsMap.get(id);
        if (st) {
          unique += st.unique;
          copies += st.totalQty;
          value += st.value;
        }
      }
      return {
        album: { ...a, name: depth > 0 ? a.name : pathLabel },
        depth,
        pathLabel,
        unique,
        copies,
        value,
      };
    });
    if (orphanStats.unique > 0) {
      albumBreakdown.push({
        album: { id: '__orphaned__', name: 'Altri / Non assegnati', color: '#64748b' },
        depth: 0,
        pathLabel: 'Altri / Non assegnati',
        unique: orphanStats.unique,
        copies: orphanStats.totalQty,
        value: orphanStats.value,
      });
    }

    return {
      totalValue,
      totalCards,
      colorCounts,
      rarityCounts,
      curveCounts,
      typeData: Array.from(typeCounts.entries()).sort((a, b) => b[1] - a[1]),
      topGainers,
      topLosers,
      topValuable,
      albumBreakdown,
    };
  }, [collection, albums]);

  const sortedHistory = useMemo(
    () => valueHistory.slice().sort((a, b) => String(a.date || '').localeCompare(String(b.date || ''))),
    [valueHistory]
  );

  const historyDelta = useMemo(() => {
    if (sortedHistory.length < 2) return null;
    const first = sortedHistory[0].totalValue;
    const last = sortedHistory[sortedHistory.length - 1].totalValue;
    const diff = last - first;
    const pct = first > 0 ? (diff / first) * 100 : 0;
    return { diff, pct };
  }, [sortedHistory]);

  // Memoize all 5 SVG chart dataset arrays so charts receive stable props
  const historyChartPoints = useMemo(
    () =>
      sortedHistory.map((p) => ({
        label: p.date,
        value: p.totalValue,
        meta: `${p.totalCards} carte`,
      })),
    [sortedHistory]
  );

  const curveChartData = useMemo(
    () =>
      analytics.curveCounts.map((cnt, idx) => ({
        label: idx === 7 ? '7+' : String(idx),
        primary: cnt,
      })),
    [analytics.curveCounts]
  );

  const colorChartData = useMemo(
    () => [
      { label: 'Bianco', icon: <ManaPip symbol="W" size="sm" />, value: analytics.colorCounts.W, color: '#f8e7b9' },
      { label: 'Blu', icon: <ManaPip symbol="U" size="sm" />, value: analytics.colorCounts.U, color: '#60a5fa' },
      { label: 'Nero', icon: <ManaPip symbol="B" size="sm" />, value: analytics.colorCounts.B, color: '#a78bfa' },
      { label: 'Rosso', icon: <ManaPip symbol="R" size="sm" />, value: analytics.colorCounts.R, color: '#f87171' },
      { label: 'Verde', icon: <ManaPip symbol="G" size="sm" />, value: analytics.colorCounts.G, color: '#4ade80' },
      { label: 'Multicolore', icon: <ManaPip symbol="M" size="sm" />, value: analytics.colorCounts.M, color: '#fbbf24' },
      { label: 'Incolore', icon: <ManaPip symbol="C" size="sm" />, value: analytics.colorCounts.C, color: '#94a3b8' },
    ],
    [analytics.colorCounts]
  );

  const rarityChartData = useMemo(
    () => [
      { label: 'Mitiche', value: analytics.rarityCounts.mythic, color: '#fb923c' },
      { label: 'Rare', value: analytics.rarityCounts.rare, color: '#fbbf24' },
      { label: 'Non Comuni', value: analytics.rarityCounts.uncommon, color: '#cbd5e1' },
      { label: 'Comuni', value: analytics.rarityCounts.common, color: '#64748b' },
      ...(analytics.rarityCounts.special + analytics.rarityCounts.bonus > 0
        ? [
            {
              label: 'Special / Bonus',
              value: analytics.rarityCounts.special + analytics.rarityCounts.bonus,
              color: '#c084fc',
            },
          ]
        : []),
    ],
    [analytics.rarityCounts]
  );

  const typeChartData = useMemo(
    () =>
      analytics.typeData.map(([label, value], i) => ({
        label,
        value,
        color: ['#818cf8', '#34d399', '#fbbf24', '#f472b6', '#38bdf8', '#fb923c', '#a78bfa'][i % 7],
      })),
    [analytics.typeData]
  );

  return (
    <div className="space-y-6">
      <div className="vault-panel rounded-2xl p-5 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="font-display text-xl sm:text-2xl font-bold text-white flex items-center gap-2">
            <BarChart3 className="w-6 h-6 text-indigo-400" /> Statistiche & Trade Binder
          </h1>
          <p className="text-xs text-slate-400">
            Storico valore, curva di mana della collezione, top movers (rialzi/ribassi) e calcolatore scambi live.
          </p>
        </div>
        <button
          type="button"
          disabled={recordingSnapshot}
          onClick={async () => {
            if (recordingSnapshot) return;
            setRecordingSnapshot(true);
            try {
              await recordValueSnapshot();
              addToast('Snapshot valore di oggi salvato nello storico!', 'success');
            } catch (err) {
              addToast((err as Error).message || 'Errore salvataggio snapshot valore.', 'error');
            } finally {
              setRecordingSnapshot(false);
            }
          }}
          className="px-3.5 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 text-white text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
        >
          {recordingSnapshot ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Camera className="w-3.5 h-3.5" />}
          {recordingSnapshot ? 'Salvataggio...' : `Registra Valore Oggi (${formatEur(analytics.totalValue)})`}
        </button>
      </div>

      {/* Value History + Collection Mana Curve */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
        <section className="vault-panel rounded-2xl p-5 space-y-3">
          <div className="flex items-center justify-between flex-wrap gap-2">
            <h2 className="font-display text-base font-bold text-white flex items-center gap-1.5">
              <TrendingUp className="w-4 h-4 text-emerald-400" /> Storico Valore Portafoglio
            </h2>
            <div className="flex items-center gap-2 text-xs">
              <span className="text-emerald-300 font-bold">{formatEur(analytics.totalValue)}</span>
              {historyDelta && (
                <span
                  className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${
                    historyDelta.diff >= 0
                      ? 'bg-emerald-500/20 text-emerald-300'
                      : 'bg-rose-500/20 text-rose-300'
                  }`}
                >
                  {historyDelta.diff >= 0 ? '+' : ''}
                  {formatEur(historyDelta.diff)} ({historyDelta.pct >= 0 ? '+' : ''}
                  {historyDelta.pct.toFixed(1).replace('.', ',')}%)
                </span>
              )}
            </div>
          </div>
          <AreaLineChart
            points={historyChartPoints}
            stroke="#34d399"
            valueFormatter={formatEur}
          />
        </section>

        <section className="vault-panel rounded-2xl p-5 space-y-3">
          <h2 className="font-display text-base font-bold text-white">
            📊 Curva di Mana della Collezione (Non-Terre)
          </h2>
          <StackedBarChart data={curveChartData} primaryColor="#818cf8" />
        </section>
      </div>

      {/* 3 Donut charts (with Multicolore in Colors!) */}
      <div className="grid grid-cols-1 md:grid-cols-3 max-lg:md:grid-cols-1 gap-5">
        <section className="vault-panel rounded-2xl p-5 space-y-3">
          <h2 className="font-display text-sm font-bold text-white">Distribuzione Colori (7 categorie)</h2>
          <DonutChart data={colorChartData} centerSub="Colori" />
        </section>

        <section className="vault-panel rounded-2xl p-5 space-y-3">
          <h2 className="font-display text-sm font-bold text-white">Distribuzione Rarità</h2>
          <DonutChart data={rarityChartData} centerSub="Rarità" />
        </section>

        <section className="vault-panel rounded-2xl p-5 space-y-3">
          <h2 className="font-display text-sm font-bold text-white">Tipi Principali</h2>
          <DonutChart data={typeChartData} centerSub="Tipi" />
        </section>
      </div>

      {/* Top 5 Preziose + Valore per Album + Top 5 Rialzi + Top 5 Ribassi */}
      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 touch-device:lg:grid-cols-2 gap-4 text-xs">
        <section className="vault-panel rounded-2xl p-4 space-y-2.5">
          <h3 className="font-display text-sm font-bold text-amber-300">🏆 Top 5 Carte Preziose</h3>
          <div className="divide-y divide-slate-800/70">
            {analytics.topValuable.map((c) => (
              <button
                key={c.id}
                type="button"
                onClick={() => setInspectCardId(c.id)}
                className="w-full py-2 flex items-center justify-between gap-2 hover:bg-white/5 px-1 rounded text-left cursor-pointer"
              >
                <span className="truncate text-slate-100 font-medium">{c.printedName || c.name}</span>
                <span className="font-bold text-emerald-300 shrink-0">{formatEur(c.priceEur)}</span>
              </button>
            ))}
          </div>
        </section>

        <section className="vault-panel rounded-2xl p-4 space-y-2.5">
          <h3 className="font-display text-sm font-bold text-indigo-300">📚 Valore per Album</h3>
          <div className="divide-y divide-slate-800/70">
            {analytics.albumBreakdown.map(({ album, depth, pathLabel, copies, value }) => (
              <div
                key={album.id}
                title={pathLabel}
                className="py-2 flex items-center justify-between gap-2"
                style={depth > 0 ? { paddingLeft: `${Math.min(depth, 4) * 12}px` } : undefined}
              >
                <span className="flex items-center gap-1.5 truncate text-slate-200 min-w-0">
                  {depth > 0 && (
                    <span className="text-slate-500 text-[10px] shrink-0" aria-hidden="true">
                      ↳
                    </span>
                  )}
                  <span
                    className="w-2 h-2 rounded-full shrink-0"
                    style={{ backgroundColor: resolveColorHex(album.color) }}
                  />
                  <span className={`truncate ${depth > 0 ? 'text-slate-300' : 'text-slate-100'}`}>
                    {album.name}
                  </span>
                  <span className="text-[10px] text-slate-500 shrink-0">({copies})</span>
                </span>
                <span className="font-bold text-emerald-300 shrink-0 tabular-nums">{formatEur(value)}</span>
              </div>
            ))}
          </div>
        </section>

        <section className="vault-panel rounded-2xl p-4 space-y-2.5">
          <h3 className="font-display text-sm font-bold text-emerald-300 flex items-center gap-1.5">
            <TrendingUp className="w-4 h-4" /> Top 5 Rialzi (+)
          </h3>
          {analytics.topGainers.length === 0 ? (
            <p className="text-slate-500 py-4 text-center">Nessun rialzo registrato.</p>
          ) : (
            <div className="divide-y divide-slate-800/70">
              {analytics.topGainers.map((m) => (
                <button
                  key={m.card.id}
                  type="button"
                  onClick={() => setInspectCardId(m.card.id)}
                  className="w-full py-2 flex items-center justify-between gap-2 hover:bg-white/5 px-1 rounded text-left cursor-pointer"
                >
                  <span className="truncate text-slate-100">{m.card.name}</span>
                  <span className="font-bold text-emerald-400 font-mono shrink-0">
                    +{formatEur(m.diff)} (+{m.pct.toFixed(0)}%)
                  </span>
                </button>
              ))}
            </div>
          )}
        </section>

        <section className="vault-panel rounded-2xl p-4 space-y-2.5">
          <h3 className="font-display text-sm font-bold text-rose-300 flex items-center gap-1.5">
            <TrendingDown className="w-4 h-4" /> Top 5 Ribassi (-)
          </h3>
          {analytics.topLosers.length === 0 ? (
            <p className="text-slate-500 py-4 text-center">Nessun ribasso registrato.</p>
          ) : (
            <div className="divide-y divide-slate-800/70">
              {analytics.topLosers.map((m) => (
                <button
                  key={m.card.id}
                  type="button"
                  onClick={() => setInspectCardId(m.card.id)}
                  className="w-full py-2 flex items-center justify-between gap-2 hover:bg-white/5 px-1 rounded text-left cursor-pointer"
                >
                  <span className="truncate text-slate-100">{m.card.name}</span>
                  <span className="font-bold text-rose-400 font-mono shrink-0">
                    {formatEur(m.diff)} ({m.pct.toFixed(0)}%)
                  </span>
                </button>
              ))}
            </div>
          )}
        </section>
      </div>

      {/* FULL REAL TRADE BINDER CALCULATOR (isolated memoized component) */}
      <TradeCalculatorPanel collection={collection} albums={albums} priceSettings={priceSettings} />

      {inspectCard && (
        <Suspense fallback={null}>
          <CardDetailModal card={inspectCard} onClose={() => setInspectCardId(null)} />
        </Suspense>
      )}
    </div>
  );
};

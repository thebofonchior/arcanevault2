import React, { useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import { X, Package, Search, Globe, Loader2 } from 'lucide-react';
import { useVaultStore } from '../store/useVaultStore';
import { formatEur, normalizeCardName } from '../lib/mtgUtils';
import {
  fetchScryfallSets,
  fetchSingleSetCardCount,
  normalizeCollectorNumberForLookup,
} from '../lib/scryfall';
import { useDeviceMode } from '../lib/useDeviceMode';
import { useModalFocusTrap } from '../lib/useModalFocusTrap';

interface SetTrackerModalProps {
  open: boolean;
  onClose: () => void;
}

export const SetTrackerModal: React.FC<SetTrackerModalProps> = ({ open, onClose }) => {
  const collection = useVaultStore((s) => s.collection);
  const addToast = useVaultStore((s) => s.addToast);
  const [search, setSearch] = useState('');
  const deferredSearch = useDeferredValue(search);
  const [visibleCount, setVisibleCount] = useState(60);
  const [totalsBySet, setTotalsBySet] = useState<Record<string, { name: string; cardCount: number }>>({});
  const [loadingSets, setLoadingSets] = useState<Set<string>>(() => new Set());
  const mountedRef = useRef(true);
  const { isMobileOrTablet } = useDeviceMode();
  const panelRef = useRef<HTMLDivElement | null>(null);
  useModalFocusTrap(open, panelRef, { onEscape: onClose });

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    if (!open) {
      setSearch('');
      setVisibleCount(60);
    }
  }, [open]);

  useEffect(() => {
    setVisibleCount(60);
  }, [deferredSearch]);

  const allSetRows = useMemo(() => {
    if (!open) return [];
    const map = new Map<
      string,
      {
        code: string;
        name: string;
        uniqueNames: Set<string>;
        totalCopies: number;
        mythics: number;
        rares: number;
        totalValue: number;
      }
    >();

    for (const c of collection) {
      const code = (c.setCode || '???').toUpperCase();
      if (!map.has(code)) {
        map.set(code, {
          code,
          name: c.setName || code,
          uniqueNames: new Set(),
          totalCopies: 0,
          mythics: 0,
          rares: 0,
          totalValue: 0,
        });
      }
      const entry = map.get(code)!;
      if (c.setName && entry.name === code) entry.name = c.setName;
      const cnNorm = normalizeCollectorNumberForLookup(
        (c.collectorNumber || '').trim().toLowerCase().replace(/[★☆†‡]+$/g, '')
      );
      // Key by collectorNumber when available (matches Scryfall's set.card_count printings denominator),
      // falling back to normalized card name when collectorNumber is missing
      const uniqueKey = cnNorm ? `#${cnNorm}` : normalizeCardName(c.name);
      entry.uniqueNames.add(uniqueKey);
      const qty = c.qty || 1;
      entry.totalCopies += qty;
      entry.totalValue += (c.priceEur || 0) * qty;
      const r = (c.rarity || '').toLowerCase();
      if (r === 'mythic') entry.mythics += qty;
      if (r === 'rare') entry.rares += qty;
    }

    return Array.from(map.values()).sort(
      (a, b) => b.uniqueNames.size - a.uniqueNames.size || b.totalValue - a.totalValue
    );
  }, [open, collection]);

  const setRows = useMemo(() => {
    const q = deferredSearch.trim().toLowerCase();
    if (!q) return allSetRows;
    return allSetRows.filter((s) => s.code.toLowerCase().includes(q) || s.name.toLowerCase().includes(q));
  }, [allSetRows, deferredSearch]);

  const visibleSetRows = useMemo(() => setRows.slice(0, visibleCount), [setRows, visibleCount]);

  if (!open) return null;

  const handleVerifySet = async (code: string) => {
    if (!code || code === '???' || loadingSets.has(code)) return;
    setLoadingSets((prev) => {
      const next = new Set(prev);
      next.add(code);
      return next;
    });
    try {
      // Reuse global cached Scryfall sets catalog first to avoid redundant per-set HTTP requests
      const cachedSets = await fetchScryfallSets();
      if (!mountedRef.current) return;
      const hit = cachedSets.find((s) => s.code.toUpperCase() === code.toUpperCase());
      const info =
        hit && typeof hit.card_count === 'number' && hit.card_count > 0
          ? { name: hit.name, cardCount: hit.card_count }
          : await fetchSingleSetCardCount(code);
      if (!mountedRef.current) return;
      if (info) {
        setTotalsBySet((prev) => ({ ...prev, [code]: info }));
      } else {
        addToast(`Set "${code}" non trovato su Scryfall o errore di rete.`, 'warning');
      }
    } catch {
      if (mountedRef.current) {
        addToast(`Errore verifica set "${code}" su Scryfall.`, 'error');
      }
    } finally {
      if (mountedRef.current) {
        setLoadingSets((prev) => {
          if (!prev.has(code)) return prev;
          const next = new Set(prev);
          next.delete(code);
          return next;
        });
      }
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Set Completion Tracker"
      onClick={(e) => {
        if (e.target === e.currentTarget && isMobileOrTablet) onClose();
      }}
      className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-3 sm:p-4 av-modal-backdrop"
    >
      <div ref={panelRef} className="vault-panel max-w-3xl w-full max-h-[90vh] rounded-2xl overflow-hidden flex flex-col av-modal-shell">
        <div className="px-5 py-4 phone:px-4 phone:py-3 border-b border-slate-800 flex items-center justify-between gap-2 shrink-0">
          <div className="min-w-0">
            <h3 className="font-display text-lg phone:text-base font-bold text-white flex items-center gap-2">
              <Package className="w-5 h-5 text-indigo-400 shrink-0" /> Set Completion Tracker ({setRows.length} set)
            </h3>
            <p className="text-[11px] text-slate-400">
              Monitora il completamento di ogni espansione nella tua collezione.
            </p>
          </div>
          <button
            type="button"
            aria-label="Chiudi"
            onClick={onClose}
            className="text-slate-400 hover:text-white cursor-pointer av-modal-close shrink-0"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="p-4 phone:p-3 border-b border-slate-800 shrink-0">
          <div className="relative">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              aria-label="Cerca espansione per codice set o nome"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Cerca per codice set (es. CMM, MH3, WOT) o nome espansione..."
              className="w-full pl-9 pr-3 py-2 rounded-xl bg-slate-900 border border-slate-700 text-xs text-white"
            />
          </div>
        </div>

        <div className="p-4 phone:p-3 phone:pb-[max(1.25rem,env(safe-area-inset-bottom,0px))] overflow-y-auto space-y-2.5">
          {visibleSetRows.map((s) => {
            const verified = totalsBySet[s.code];
            const uniqueCount = s.uniqueNames.size;
            const pct =
              verified && verified.cardCount > 0
                ? Math.min(100, (uniqueCount / verified.cardCount) * 100)
                : null;
            return (
              <div
                key={s.code}
                className="p-3.5 rounded-xl bg-slate-900/80 border border-slate-800 space-y-2"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2.5 min-w-0">
                    <span className="px-2 py-0.5 rounded-lg bg-indigo-500/20 border border-indigo-400/35 text-indigo-200 font-mono text-xs font-bold">
                      {s.code}
                    </span>
                    <div className="min-w-0">
                      <div className="text-xs font-bold text-white truncate">
                        {verified?.name || s.name}
                      </div>
                      <div className="text-[11px] text-slate-400">
                        {uniqueCount} carte uniche ({s.totalCopies} copie) •{' '}
                        <span className="text-orange-300">{s.mythics} Mitiche</span> •{' '}
                        <span className="text-amber-300">{s.rares} Rare</span>
                      </div>
                    </div>
                  </div>

                  <div className="flex items-center gap-3">
                    <span className="text-xs font-bold text-emerald-300">{formatEur(s.totalValue)}</span>
                    {s.code !== '???' && (
                      <button
                        type="button"
                        disabled={loadingSets.has(s.code)}
                        onClick={() => handleVerifySet(s.code)}
                        className="px-2.5 py-1.5 mobile-tablet:py-2 mobile-tablet:px-3 rounded-lg bg-slate-800 hover:bg-slate-700 disabled:opacity-50 border border-slate-700 text-[11px] text-indigo-200 font-semibold flex items-center gap-1 cursor-pointer"
                      >
                        {loadingSets.has(s.code) ? (
                          <Loader2 className="w-3 h-3 animate-spin" />
                        ) : (
                          <Globe className="w-3 h-3" />
                        )}
                        {verified ? 'Aggiorna %' : 'Verifica % Scryfall'}
                      </button>
                    )}
                  </div>
                </div>

                {pct !== null && verified && (
                  <div className="space-y-1">
                    <div className="flex items-center justify-between text-[11px] gap-2">
                      <span
                        className="text-slate-400"
                        title="Scryfall conteggia tutte le varianti e stampe del set (showcase, borderless, art alternative, ecc.)"
                      >
                        Completamento:{' '}
                        <strong className="text-white">{uniqueCount}</strong> carte uniche /{' '}
                        {verified.cardCount} totale varianti set
                      </span>
                      <span className="font-bold text-indigo-300 shrink-0">{pct.toFixed(1)}%</span>
                    </div>
                    <div className="h-2 rounded-full bg-slate-800 overflow-hidden">
                      <div
                        className="h-full rounded-full bg-gradient-to-r from-indigo-500 to-emerald-400 transition-all"
                        style={{ width: `${Math.max(2, pct)}%` }}
                      />
                    </div>
                  </div>
                )}
              </div>
            );
          })}
          {setRows.length > visibleCount && (
            <div className="pt-2 flex justify-center">
              <button
                type="button"
                onClick={() => setVisibleCount((n) => n + 60)}
                className="px-4 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-xs font-semibold text-slate-200 cursor-pointer"
              >
                + Mostra altri 60 set ({setRows.length - visibleCount} rimanenti)
              </button>
            </div>
          )}
          {setRows.length === 0 && (
            <div className="py-10 text-center text-xs text-slate-500">Nessun set trovato.</div>
          )}
        </div>
      </div>
    </div>
  );
};

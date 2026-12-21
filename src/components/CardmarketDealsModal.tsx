import React, { useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import { X, Tag, ExternalLink, Search } from 'lucide-react';
import { useVaultStore } from '../store/useVaultStore';
import {
  buildCardmarketSearchUrl,
  formatEur,
  getCardImageUrl,
  handleCardImgError,
  sanitizeDomainHttpsUrl,
} from '../lib/mtgUtils';
import { useDeviceMode } from '../lib/useDeviceMode';
import { useModalFocusTrap } from '../lib/useModalFocusTrap';

interface CardmarketDealsModalProps {
  open: boolean;
  onClose: () => void;
}

export const CardmarketDealsModal: React.FC<CardmarketDealsModalProps> = ({ open, onClose }) => {
  const wishlist = useVaultStore((s) => s.wishlist);
  const wishlists = useVaultStore((s) => s.meta.wishlists);

  const [selectedWl, setSelectedWl] = useState('ALL');
  const [search, setSearch] = useState('');
  const deferredSearch = useDeferredValue(search);
  const [sortBy, setSortBy] = useState<'pct' | 'eur' | 'price'>('pct');
  const [visibleCount, setVisibleCount] = useState(60);
  const { isMobileOrTablet } = useDeviceMode();
  const panelRef = useRef<HTMLDivElement | null>(null);
  useModalFocusTrap(open, panelRef);

  useEffect(() => {
    if (selectedWl !== 'ALL' && !wishlists.some((w) => w.id === selectedWl)) {
      setSelectedWl('ALL');
    }
  }, [wishlists, selectedWl]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  const wlNameById = useMemo(
    () => new Map(wishlists.map((w) => [w.id, w.name])),
    [wishlists]
  );

  useEffect(() => {
    setVisibleCount(60);
  }, [selectedWl, deferredSearch, sortBy, open]);

  const rows = useMemo(() => {
    if (!open) return [];
    const q = deferredSearch.trim().toLowerCase();
    return wishlist
      .filter((w) => {
        if (selectedWl !== 'ALL' && w.wishlistId !== selectedWl) return false;
        if (q && !`${w.name} ${w.printedName || ''} ${w.setCode || ''}`.toLowerCase().includes(q)) {
          return false;
        }
        return true;
      })
      .map((w) => {
        const hasValidPrice = (w.priceEur || 0) > 0;
        const baseline =
          w.initialPrice !== undefined && Number.isFinite(w.initialPrice) && w.initialPrice >= 0
            ? w.initialPrice
            : w.priceEur;
        const unitDiff = hasValidPrice ? baseline - w.priceEur : 0;
        const unitSaving = Math.max(0, unitDiff);
        const totalSaving = unitSaving * (w.qty || 1);
        const pctDrop = hasValidPrice && baseline > 0 ? (unitSaving / baseline) * 100 : 0;
        const pctRise = hasValidPrice && baseline > 0 && unitDiff < 0 ? (Math.abs(unitDiff) / baseline) * 100 : 0;
        const underTarget = Boolean(hasValidPrice && w.targetPriceEur && w.targetPriceEur > 0 && w.priceEur <= w.targetPriceEur);
        return { ...w, baseline, unitSaving, totalSaving, pctDrop, pctRise, underTarget };
      })
      .sort((a, b) => {
        if (sortBy === 'pct') return b.pctDrop - a.pctDrop || b.totalSaving - a.totalSaving;
        if (sortBy === 'eur') return b.totalSaving - a.totalSaving;
        const pa = (a.priceEur || 0) > 0 ? a.priceEur : Number.POSITIVE_INFINITY;
        const pb = (b.priceEur || 0) > 0 ? b.priceEur : Number.POSITIVE_INFINITY;
        if (pa === pb) return a.name.localeCompare(b.name);
        return pa - pb;
      });
  }, [open, wishlist, selectedWl, deferredSearch, sortBy]);

  const visibleRows = useMemo(() => rows.slice(0, visibleCount), [rows, visibleCount]);

  const summary = useMemo(() => {
    const totalCost = rows.reduce((s, r) => s + (r.priceEur || 0) * (r.qty || 1), 0);
    const totalSavings = rows.reduce((s, r) => s + r.totalSaving, 0);
    return { count: rows.length, totalCost, totalSavings };
  }, [rows]);

  if (!open) return null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Migliori Offerte su Cardmarket"
      onClick={(e) => {
        if (e.target === e.currentTarget && isMobileOrTablet) onClose();
      }}
      className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-3 sm:p-4 av-modal-backdrop"
    >
      <div ref={panelRef} className="vault-panel max-w-3xl w-full max-h-[90vh] rounded-2xl overflow-hidden flex flex-col av-modal-shell">
        <div className="px-5 py-4 phone:px-4 phone:py-3 border-b border-slate-800 flex items-center justify-between gap-2 shrink-0">
          <h3 className="font-display text-lg phone:text-base font-bold text-white flex items-center gap-2 min-w-0">
            <Tag className="w-5 h-5 text-emerald-400 shrink-0" /> Migliori Offerte su Cardmarket (Wishlist)
          </h3>
          <button
            type="button"
            aria-label="Chiudi"
            onClick={onClose}
            className="text-slate-400 hover:text-white cursor-pointer av-modal-close shrink-0"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="p-4 phone:p-3 border-b border-slate-800 space-y-3 phone:space-y-2 shrink-0">
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 text-xs">
            <select
              value={selectedWl}
              onChange={(e) => setSelectedWl(e.target.value)}
              className="px-3 py-2 rounded-xl bg-slate-900 border border-slate-700 text-slate-200"
            >
              <option value="ALL">Tutte le Wishlist</option>
              {wishlists.map((wl) => (
                <option key={wl.id} value={wl.id}>
                  {wl.icon || '⭐'} {wl.name}
                </option>
              ))}
            </select>

            <div className="relative">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Filtra per nome carta..."
                className="w-full pl-8 pr-3 py-2 rounded-xl bg-slate-900 border border-slate-700 text-white"
              />
            </div>

            <select
              value={sortBy}
              onChange={(e) => setSortBy(e.target.value as typeof sortBy)}
              className="px-3 py-2 rounded-xl bg-slate-900 border border-slate-700 text-slate-200"
            >
              <option value="pct">Sconto %: Maggiore</option>
              <option value="eur">Risparmio €: Maggiore</option>
              <option value="price">Prezzo Cardmarket: Più Basso</option>
            </select>
          </div>

          <div className="grid grid-cols-3 gap-2 text-center text-xs bg-slate-900/70 rounded-xl p-2.5 border border-slate-800">
            <div>
              <div className="text-slate-400 text-[10px]">Carte monitorate</div>
              <div className="font-bold text-white">{summary.count}</div>
            </div>
            <div>
              <div className="text-slate-400 text-[10px]">Costo stimato</div>
              <div className="font-bold text-amber-300">{formatEur(summary.totalCost)}</div>
            </div>
            <div>
              <div className="text-slate-400 text-[10px]">Risparmio rilevato</div>
              <div className="font-bold text-emerald-300">{formatEur(summary.totalSavings)}</div>
            </div>
          </div>
        </div>

        <div className="p-4 phone:p-3 phone:pb-[max(1rem,env(safe-area-inset-bottom,0px))] overflow-y-auto divide-y divide-slate-800/70">
          {visibleRows.map((r) => (
            <div key={r.id} className="py-2.5 flex items-center justify-between gap-3 phone:flex-wrap">
              <div className="flex items-center gap-3 min-w-0 phone:flex-1">
                <img
                  src={getCardImageUrl(r)}
                  alt={r.name}
                  loading="lazy"
                  onError={(e) => handleCardImgError(e, r.name, r.scryfallId)}
                  className="w-10 h-14 rounded-lg object-cover shrink-0 shadow"
                />
                <div className="min-w-0">
                  <div className="text-xs font-bold text-white truncate">
                    {r.qty || 1}x {r.printedName || r.name}
                  </div>
                  <div className="text-[11px] text-slate-400 flex flex-wrap items-center gap-x-1 gap-y-0.5">
                    <span className="font-mono uppercase">{r.setCode || 'ANY'}</span> •{' '}
                    <span>{wlNameById.get(r.wishlistId) || 'Wishlist'}</span>
                    {r.underTarget && (
                      <span className="ml-1 px-1.5 py-0.5 rounded bg-emerald-500/20 text-emerald-300 text-[10px] font-bold">
                        🔥 Sotto Target
                      </span>
                    )}
                  </div>
                </div>
              </div>

              <div className="flex items-center gap-3 shrink-0 phone:w-full phone:justify-between phone:pl-[52px]">
                <div className="text-right phone:text-left">
                  <div className="text-xs font-bold text-white">{formatEur(r.priceEur)}</div>
                  {r.pctDrop >= 1 ? (
                    <div className="text-[10px] font-bold text-emerald-400">
                      -{r.pctDrop.toFixed(1)}% (risparmi {formatEur(r.totalSaving)})
                    </div>
                  ) : r.pctRise >= 1 ? (
                    <div className="text-[10px] font-bold text-rose-400">
                      +{r.pctRise.toFixed(1)}% rispetto al salvataggio
                    </div>
                  ) : (
                    <div className="text-[10px] text-slate-400">In linea</div>
                  )}
                </div>
                <a
                  href={
                    sanitizeDomainHttpsUrl(r.cardmarketUrl, ['cardmarket.com']) ||
                    buildCardmarketSearchUrl(r.name, r.setName, r.layout, r.language, r.setCode)
                  }
                  target="_blank"
                  rel="noopener noreferrer"
                  className="px-2.5 py-1.5 mobile-tablet:px-3 mobile-tablet:py-2 rounded-lg bg-blue-500/15 hover:bg-blue-500/25 border border-blue-400/30 text-blue-200 text-[11px] font-semibold flex items-center gap-1"
                >
                  Cardmarket <ExternalLink className="w-3 h-3" />
                </a>
              </div>
            </div>
          ))}
          {rows.length > visibleCount && (
            <div className="pt-3 flex justify-center">
              <button
                type="button"
                onClick={() => setVisibleCount((n) => n + 60)}
                className="px-4 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-xs font-semibold text-slate-200 cursor-pointer"
              >
                + Mostra altre 60 ({rows.length - visibleCount} rimanenti)
              </button>
            </div>
          )}
          {rows.length === 0 && (
            <div className="py-10 text-center text-xs text-slate-500">
              Nessuna carta nella Wishlist corrisponde ai filtri.
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

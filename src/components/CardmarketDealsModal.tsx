import React, { useEffect, useMemo, useState } from 'react';
import { X, Tag, ExternalLink, Search } from 'lucide-react';
import { useVaultStore } from '../store/useVaultStore';
import {
  buildCardmarketSearchUrl,
  formatEur,
  getCardImageUrl,
  handleCardImgError,
} from '../lib/mtgUtils';

interface CardmarketDealsModalProps {
  open: boolean;
  onClose: () => void;
}

export const CardmarketDealsModal: React.FC<CardmarketDealsModalProps> = ({ open, onClose }) => {
  const wishlist = useVaultStore((s) => s.wishlist);
  const wishlists = useVaultStore((s) => s.meta.wishlists);

  const [selectedWl, setSelectedWl] = useState('ALL');
  const [search, setSearch] = useState('');
  const [sortBy, setSortBy] = useState<'pct' | 'eur' | 'price'>('pct');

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

  const rows = useMemo(() => {
    const q = search.trim().toLowerCase();
    return wishlist
      .filter((w) => {
        if (selectedWl !== 'ALL' && w.wishlistId !== selectedWl) return false;
        if (q && !`${w.name} ${w.printedName || ''} ${w.setCode || ''}`.toLowerCase().includes(q)) {
          return false;
        }
        return true;
      })
      .map((w) => {
        const baseline = w.initialPrice && w.initialPrice > 0 ? w.initialPrice : w.priceEur;
        const unitSaving = Math.max(0, baseline - (w.priceEur || 0));
        const totalSaving = unitSaving * (w.qty || 1);
        const pctDrop = baseline > 0 ? (unitSaving / baseline) * 100 : 0;
        const underTarget = Boolean(w.targetPriceEur && w.priceEur <= w.targetPriceEur);
        return { ...w, baseline, unitSaving, totalSaving, pctDrop, underTarget };
      })
      .sort((a, b) => {
        if (sortBy === 'pct') return b.pctDrop - a.pctDrop || b.totalSaving - a.totalSaving;
        if (sortBy === 'eur') return b.totalSaving - a.totalSaving;
        return (a.priceEur || 0) - (b.priceEur || 0);
      });
  }, [wishlist, selectedWl, search, sortBy]);

  const summary = useMemo(() => {
    const totalCost = rows.reduce((s, r) => s + (r.priceEur || 0) * (r.qty || 1), 0);
    const totalSavings = rows.reduce((s, r) => s + r.totalSaving, 0);
    return { count: rows.length, totalCost, totalSavings };
  }, [rows]);

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-3 sm:p-4">
      <div className="vault-panel max-w-3xl w-full max-h-[90vh] rounded-2xl overflow-hidden flex flex-col">
        <div className="px-5 py-4 border-b border-slate-800 flex items-center justify-between">
          <h3 className="font-display text-lg font-bold text-white flex items-center gap-2">
            <Tag className="w-5 h-5 text-emerald-400" /> Migliori Offerte su Cardmarket (Wishlist)
          </h3>
          <button type="button" onClick={onClose} className="text-slate-400 hover:text-white">
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="p-4 border-b border-slate-800 space-y-3">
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

        <div className="p-4 overflow-y-auto divide-y divide-slate-800/70">
          {rows.map((r) => (
            <div key={r.id} className="py-2.5 flex items-center justify-between gap-3">
              <div className="flex items-center gap-3 min-w-0">
                <img
                  src={getCardImageUrl(r)}
                  alt={r.name}
                  onError={(e) => handleCardImgError(e, r.name, r.scryfallId)}
                  className="w-10 h-14 rounded-lg object-cover shrink-0 shadow"
                />
                <div className="min-w-0">
                  <div className="text-xs font-bold text-white truncate">
                    {r.qty}x {r.printedName || r.name}
                  </div>
                  <div className="text-[11px] text-slate-400">
                    <span className="font-mono uppercase">{r.setCode || 'ANY'}</span> •{' '}
                    {wlNameById.get(r.wishlistId) || 'Wishlist'}
                    {r.underTarget && (
                      <span className="ml-2 px-1.5 py-0.5 rounded bg-emerald-500/20 text-emerald-300 text-[10px] font-bold">
                        🔥 Sotto Target
                      </span>
                    )}
                  </div>
                </div>
              </div>

              <div className="flex items-center gap-3 shrink-0">
                <div className="text-right">
                  <div className="text-xs font-bold text-white">{formatEur(r.priceEur)}</div>
                  {r.pctDrop >= 1 ? (
                    <div className="text-[10px] font-bold text-emerald-400">
                      -{r.pctDrop.toFixed(1)}% (risparmi {formatEur(r.totalSaving)})
                    </div>
                  ) : (
                    <div className="text-[10px] text-slate-500">In linea</div>
                  )}
                </div>
                <a
                  href={r.cardmarketUrl || buildCardmarketSearchUrl(r.name, r.setName)}
                  target="_blank"
                  rel="noreferrer"
                  className="px-2.5 py-1.5 rounded-lg bg-blue-500/15 hover:bg-blue-500/25 border border-blue-400/30 text-blue-200 text-[11px] font-semibold flex items-center gap-1"
                >
                  Cardmarket <ExternalLink className="w-3 h-3" />
                </a>
              </div>
            </div>
          ))}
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

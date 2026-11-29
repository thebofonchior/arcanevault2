import React, { useEffect, useMemo, useState } from 'react';
import { X, Package, Search, Globe, Loader2 } from 'lucide-react';
import { useVaultStore } from '../store/useVaultStore';
import { formatEur, normalizeCardName } from '../lib/mtgUtils';
import { fetchSingleSetCardCount } from '../lib/scryfall';

interface SetTrackerModalProps {
  open: boolean;
  onClose: () => void;
}

export const SetTrackerModal: React.FC<SetTrackerModalProps> = ({ open, onClose }) => {
  const collection = useVaultStore((s) => s.collection);
  const [search, setSearch] = useState('');
  const [totalsBySet, setTotalsBySet] = useState<Record<string, { name: string; cardCount: number }>>({});
  const [loadingSet, setLoadingSet] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  const setRows = useMemo(() => {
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
      entry.uniqueNames.add(normalizeCardName(c.name));
      const qty = c.qty || 1;
      entry.totalCopies += qty;
      entry.totalValue += (c.priceEur || 0) * qty;
      const r = (c.rarity || '').toLowerCase();
      if (r === 'mythic') entry.mythics += qty;
      if (r === 'rare') entry.rares += qty;
    }

    const q = search.trim().toLowerCase();
    return Array.from(map.values())
      .filter((s) => !q || s.code.toLowerCase().includes(q) || s.name.toLowerCase().includes(q))
      .sort((a, b) => b.uniqueNames.size - a.uniqueNames.size || b.totalValue - a.totalValue);
  }, [collection, search]);

  if (!open) return null;

  const handleVerifySet = async (code: string) => {
    setLoadingSet(code);
    try {
      const info = await fetchSingleSetCardCount(code);
      if (info) {
        setTotalsBySet((prev) => ({ ...prev, [code]: info }));
      }
    } finally {
      setLoadingSet(null);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-3 sm:p-4">
      <div className="vault-panel max-w-3xl w-full max-h-[90vh] rounded-2xl overflow-hidden flex flex-col">
        <div className="px-5 py-4 border-b border-slate-800 flex items-center justify-between">
          <div>
            <h3 className="font-display text-lg font-bold text-white flex items-center gap-2">
              <Package className="w-5 h-5 text-indigo-400" /> Set Completion Tracker ({setRows.length} set)
            </h3>
            <p className="text-[11px] text-slate-400">
              Monitora il completamento di ogni espansione nella tua collezione.
            </p>
          </div>
          <button type="button" onClick={onClose} className="text-slate-400 hover:text-white">
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="p-4 border-b border-slate-800">
          <div className="relative">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Cerca per codice set (es. CMM, MH3, WOT) o nome espansione..."
              className="w-full pl-9 pr-3 py-2 rounded-xl bg-slate-900 border border-slate-700 text-xs text-white"
            />
          </div>
        </div>

        <div className="p-4 overflow-y-auto space-y-2.5">
          {setRows.map((s) => {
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
                        {uniqueCount} uniche ({s.totalCopies} copie) •{' '}
                        <span className="text-orange-300">{s.mythics} Mitiche</span> •{' '}
                        <span className="text-amber-300">{s.rares} Rare</span>
                      </div>
                    </div>
                  </div>

                  <div className="flex items-center gap-3">
                    <span className="text-xs font-bold text-emerald-300">{formatEur(s.totalValue)}</span>
                    <button
                      type="button"
                      disabled={loadingSet === s.code}
                      onClick={() => handleVerifySet(s.code)}
                      className="px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-[11px] text-indigo-200 font-semibold flex items-center gap-1 cursor-pointer"
                    >
                      {loadingSet === s.code ? (
                        <Loader2 className="w-3 h-3 animate-spin" />
                      ) : (
                        <Globe className="w-3 h-3" />
                      )}
                      {verified ? 'Aggiorna %' : 'Verifica % Scryfall'}
                    </button>
                  </div>
                </div>

                {pct !== null && verified && (
                  <div className="space-y-1">
                    <div className="flex items-center justify-between text-[11px]">
                      <span className="text-slate-400">
                        Completamento: <strong className="text-white">{uniqueCount}</strong> / {verified.cardCount} carte
                      </span>
                      <span className="font-bold text-indigo-300">{pct.toFixed(1)}%</span>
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
          {setRows.length === 0 && (
            <div className="py-10 text-center text-xs text-slate-500">Nessun set trovato.</div>
          )}
        </div>
      </div>
    </div>
  );
};

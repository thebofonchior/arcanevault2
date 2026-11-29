import React, { useEffect, useMemo, useState } from 'react';
import { X, ShoppingCart, Copy, Download } from 'lucide-react';
import { useVaultStore } from '../store/useVaultStore';
import { downloadTextFile, formatEur, isBasicLandName, normalizeCardName } from '../lib/mtgUtils';

interface ShoppingListModalProps {
  open: boolean;
  initialDeckId?: string; // 'ALL' or specific deckId
  onClose: () => void;
}

export const ShoppingListModal: React.FC<ShoppingListModalProps> = ({
  open,
  initialDeckId = 'ALL',
  onClose,
}) => {
  const decks = useVaultStore((s) => s.decks);
  const collection = useVaultStore((s) => s.collection);
  const addToast = useVaultStore((s) => s.addToast);

  const [scope, setScope] = useState(initialDeckId);
  const [formatMode, setFormatMode] = useState<'cardmarket' | 'detailed'>('cardmarket');
  const [excludeBasics, setExcludeBasics] = useState(true);

  useEffect(() => {
    if (!open) return;
    setScope(initialDeckId);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, initialDeckId, onClose]);

  // Properly aggregates total needed across Commander + Mainboard + Sideboard BEFORE subtracting owned copies!
  const missingItems = useMemo(() => {
    const ownedMap = new Map<string, number>();
    for (const c of collection) {
      const k = normalizeCardName(c.name);
      ownedMap.set(k, (ownedMap.get(k) || 0) + (c.qty || 1));
    }

    const targetDecks = scope === 'ALL' ? decks : decks.filter((d) => d.id === scope);
    const neededMap = new Map<
      string,
      { name: string; setCode?: string; qty: number; unitPrice: number }
    >();

    for (const d of targetDecks) {
      const all = [
        ...(d.commander ? [d.commander] : []),
        ...(d.partnerCommander ? [d.partnerCommander] : []),
        ...d.mainboard,
        ...d.sideboard,
      ];
      for (const c of all) {
        if (excludeBasics && isBasicLandName(c.name)) continue;
        const k = normalizeCardName(c.name);
        if (!neededMap.has(k)) {
          neededMap.set(k, {
            name: c.name,
            setCode: c.setCode,
            qty: 0,
            unitPrice: c.priceEur || 0,
          });
        }
        const entry = neededMap.get(k)!;
        entry.qty += c.qty || 1;
        if (!entry.unitPrice && c.priceEur) entry.unitPrice = c.priceEur;
      }
    }

    const out: Array<{ name: string; setCode?: string; missingQty: number; totalEur: number }> = [];
    for (const [k, entry] of neededMap) {
      const owned = ownedMap.get(k) || 0;
      const miss = Math.max(0, entry.qty - owned);
      if (miss > 0) {
        out.push({
          name: entry.name,
          setCode: entry.setCode,
          missingQty: miss,
          totalEur: entry.unitPrice * miss,
        });
      }
    }
    return out.sort((a, b) => b.totalEur - a.totalEur || a.name.localeCompare(b.name));
  }, [decks, collection, scope, excludeBasics]);

  if (!open) return null;

  const totalCost = missingItems.reduce((s, m) => s + m.totalEur, 0);
  const textOutput = missingItems
    .map((m) =>
      formatMode === 'cardmarket'
        ? `${m.missingQty} ${m.name}`
        : `${m.missingQty} ${m.name}${m.setCode ? ` (${m.setCode})` : ''} — ${formatEur(m.totalEur)}`
    )
    .join('\n');

  return (
    <div className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-4">
      <div className="vault-panel max-w-xl w-full rounded-2xl p-5 space-y-4">
        <div className="flex items-center justify-between border-b border-slate-800 pb-3">
          <h3 className="font-display text-lg font-bold text-white flex items-center gap-2">
            <ShoppingCart className="w-5 h-5 text-amber-400" /> Lista Cardmarket Wants ({missingItems.length})
          </h3>
          <button type="button" onClick={onClose} className="text-slate-400 hover:text-white">
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 text-xs">
          <select
            value={scope}
            onChange={(e) => setScope(e.target.value)}
            className="px-3 py-2 rounded-xl bg-slate-900 border border-slate-700 text-white"
          >
            <option value="ALL">🌐 Tutti i Mazzi (Consolidata)</option>
            {decks.map((d) => (
              <option key={d.id} value={d.id}>
                🃏 {d.name}
              </option>
            ))}
          </select>

          <select
            value={formatMode}
            onChange={(e) => setFormatMode(e.target.value as typeof formatMode)}
            className="px-3 py-2 rounded-xl bg-slate-900 border border-slate-700 text-white"
          >
            <option value="cardmarket">Formato Cardmarket (Qty Nome)</option>
            <option value="detailed">Dettagliato con Prezzi €</option>
          </select>
        </div>

        <div className="flex items-center justify-between text-xs">
          <label className="flex items-center gap-2 text-slate-300 cursor-pointer">
            <input
              type="checkbox"
              checked={excludeBasics}
              onChange={(e) => setExcludeBasics(e.target.checked)}
              className="accent-indigo-500"
            />
            Escludi terre base
          </label>
          <span className="text-slate-400">
            Stima totale: <strong className="text-emerald-300">{formatEur(totalCost)}</strong>
          </span>
        </div>

        <textarea
          readOnly
          rows={11}
          value={textOutput || '✓ Hai già tutte le carte necessarie in collezione!'}
          className="w-full p-3 rounded-xl bg-slate-900 border border-slate-700 text-xs font-mono text-slate-200"
        />

        <div className="flex justify-end gap-2">
          <button
            type="button"
            disabled={!missingItems.length}
            onClick={() => downloadTextFile('cardmarket-wants.txt', textOutput)}
            className="px-3.5 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 disabled:opacity-40 disabled:cursor-not-allowed text-slate-200 text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
          >
            <Download className="w-3.5 h-3.5" /> Scarica .TXT
          </button>
          <button
            type="button"
            disabled={!missingItems.length}
            onClick={async () => {
              await navigator.clipboard.writeText(textOutput).catch(() => {});
              addToast('Lista Cardmarket Wants copiata negli appunti!', 'success');
            }}
            className="px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 disabled:bg-slate-800 disabled:text-slate-500 disabled:opacity-60 disabled:cursor-not-allowed text-white text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
          >
            <Copy className="w-3.5 h-3.5" /> Copia per Cardmarket
          </button>
        </div>
      </div>
    </div>
  );
};

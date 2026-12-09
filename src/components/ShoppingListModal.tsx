import React, { useEffect, useMemo, useRef, useState } from 'react';
import { X, ShoppingCart, Copy, Download } from 'lucide-react';
import { useVaultStore } from '../store/useVaultStore';
import { downloadTextFile, formatEur, isBasicLandName, normalizeCardName } from '../lib/mtgUtils';
import { useDeviceMode } from '../lib/useDeviceMode';
import { useModalFocusTrap } from '../lib/useModalFocusTrap';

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
  const { isMobileOrTablet } = useDeviceMode();
  const panelRef = useRef<HTMLDivElement | null>(null);
  useModalFocusTrap(open, panelRef);

  useEffect(() => {
    if (!open) return;
    setScope(initialDeckId);
  }, [open, initialDeckId]);

  useEffect(() => {
    if (scope !== 'ALL' && !decks.some((d) => d.id === scope)) {
      setScope('ALL');
    }
  }, [scope, decks]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  // Properly aggregates total needed across Commander + Mainboard + Sideboard BEFORE subtracting owned copies!
  const missingItems = useMemo(() => {
    if (!open) return [];
    const ownedByFront = new Map<string, number>();
    for (const c of collection) {
      const k = normalizeCardName(c.name);
      const front = k.includes('//') ? k.split('//')[0].trim() : k;
      const q = c.qty || 1;
      ownedByFront.set(front, (ownedByFront.get(front) || 0) + q);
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
        const canonicalKey = k.includes('//') ? k.split('//')[0].trim() : k;
        if (!neededMap.has(canonicalKey)) {
          neededMap.set(canonicalKey, {
            name: c.name,
            setCode: c.setCode,
            qty: 0,
            unitPrice: c.priceEur || 0,
          });
        }
        const entry = neededMap.get(canonicalKey)!;
        if (c.name.includes('//') && !entry.name.includes('//')) entry.name = c.name;
        entry.qty += c.qty || 1;
        if (!entry.unitPrice && c.priceEur) entry.unitPrice = c.priceEur;
      }
    }

    const out: Array<{ name: string; setCode?: string; missingQty: number; totalEur: number }> = [];
    for (const [canonicalKey, entry] of neededMap) {
      const owned = ownedByFront.get(canonicalKey) || 0;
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
  }, [open, decks, collection, scope, excludeBasics]);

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
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Lista Cardmarket Wants"
      onClick={(e) => {
        if (e.target === e.currentTarget && isMobileOrTablet) onClose();
      }}
      className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-4 av-modal-backdrop"
    >
      <div ref={panelRef} className="vault-panel max-w-xl w-full rounded-2xl p-5 space-y-4 av-modal-panel">
        <div className="flex items-center justify-between gap-2 border-b border-slate-800 pb-3">
          <h3 className="font-display text-lg font-bold text-white flex items-center gap-2 min-w-0">
            <ShoppingCart className="w-5 h-5 text-amber-400 shrink-0" /> Lista Cardmarket Wants ({missingItems.length})
          </h3>
          <button
            type="button"
            onClick={onClose}
            aria-label="Chiudi"
            className="text-slate-400 hover:text-white cursor-pointer av-modal-close shrink-0"
          >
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

        <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
          <label className="flex items-center gap-2 text-slate-300 cursor-pointer mobile-tablet:py-1">
            <input
              type="checkbox"
              checked={excludeBasics}
              onChange={(e) => setExcludeBasics(e.target.checked)}
              className="accent-indigo-500 mobile-tablet:w-4 mobile-tablet:h-4"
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
          className="w-full p-3 rounded-xl bg-slate-900 border border-slate-700 text-xs font-mono text-slate-200 phone:max-h-[42dvh]"
        />

        <div className="flex flex-wrap justify-end gap-2">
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
              try {
                await navigator.clipboard.writeText(textOutput);
                addToast('Lista Cardmarket Wants copiata negli appunti!', 'success');
              } catch {
                addToast('Impossibile copiare negli appunti: seleziona il testo o usa Scarica .TXT.', 'warning');
              }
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

import React, { useEffect, useMemo, useState } from 'react';
import { X, Scale } from 'lucide-react';
import { useVaultStore } from '../store/useVaultStore';
import { formatEur, isLandCard, normalizeCardName } from '../lib/mtgUtils';
import type { DeckRecord } from '../types/mtg';

interface DeckCompareModalProps {
  open: boolean;
  onClose: () => void;
}

function summarizeDeck(deck?: DeckRecord) {
  if (!deck) return null;
  const all = [
    ...(deck.commander ? [deck.commander] : []),
    ...(deck.partnerCommander ? [deck.partnerCommander] : []),
    ...deck.mainboard,
  ];
  const map = new Map<string, { name: string; qty: number }>();
  let lands = 0;
  let nonLands = 0;
  let cmcSum = 0;
  let value = 0;
  for (const c of all) {
    const q = c.qty || 1;
    const k = normalizeCardName(c.name);
    if (!map.has(k)) map.set(k, { name: c.name, qty: 0 });
    map.get(k)!.qty += q;
    value += (c.priceEur || 0) * q;
    if (isLandCard(c.typeLine)) lands += q;
    else {
      nonLands += q;
      cmcSum += (c.cmc || 0) * q;
    }
  }
  return {
    total: lands + nonLands,
    lands,
    avgCmc: nonLands > 0 ? cmcSum / nonLands : 0,
    value,
    map,
  };
}

export const DeckCompareModal: React.FC<DeckCompareModalProps> = ({ open, onClose }) => {
  const decks = useVaultStore((s) => s.decks);
  const [deckAId, setDeckAId] = useState(decks[0]?.id || '');
  const [deckBId, setDeckBId] = useState(decks[1]?.id || decks[0]?.id || '');

  useEffect(() => {
    if (!open) return;
    if ((!deckAId || !decks.some((d) => d.id === deckAId)) && decks[0]) setDeckAId(decks[0].id);
    if ((!deckBId || !decks.some((d) => d.id === deckBId)) && (decks[1] || decks[0])) {
      setDeckBId((decks[1] || decks[0]).id);
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, decks, deckAId, deckBId, onClose]);

  const deckA = decks.find((d) => d.id === deckAId);
  const deckB = decks.find((d) => d.id === deckBId);

  const comparison = useMemo(() => {
    const sA = summarizeDeck(deckA);
    const sB = summarizeDeck(deckB);
    if (!sA || !sB) return null;

    const common: Array<{ name: string; qtyA: number; qtyB: number }> = [];
    const onlyA: Array<{ name: string; qty: number }> = [];
    const onlyB: Array<{ name: string; qty: number }> = [];

    for (const [k, vA] of sA.map) {
      const vB = sB.map.get(k);
      if (vB) common.push({ name: vA.name, qtyA: vA.qty, qtyB: vB.qty });
      else onlyA.push({ name: vA.name, qty: vA.qty });
    }
    for (const [k, vB] of sB.map) {
      if (!sA.map.has(k)) onlyB.push({ name: vB.name, qty: vB.qty });
    }

    common.sort((a, b) => a.name.localeCompare(b.name));
    onlyA.sort((a, b) => a.name.localeCompare(b.name));
    onlyB.sort((a, b) => a.name.localeCompare(b.name));

    return { sA, sB, common, onlyA, onlyB };
  }, [deckA, deckB]);

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-3 sm:p-4">
      <div className="vault-panel max-w-5xl w-full max-h-[90vh] rounded-2xl overflow-hidden flex flex-col">
        <div className="px-5 py-4 border-b border-slate-800 flex items-center justify-between">
          <h3 className="font-display text-lg font-bold text-white flex items-center gap-2">
            <Scale className="w-5 h-5 text-indigo-400" /> Confronta Mazzi (Diff)
          </h3>
          <button type="button" onClick={onClose} className="text-slate-400 hover:text-white">
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="p-4 border-b border-slate-800 grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
          <div>
            <label className="block text-slate-400 mb-1 font-semibold">🅰️ Mazzo A</label>
            <select
              value={deckAId}
              onChange={(e) => setDeckAId(e.target.value)}
              className="w-full px-3 py-2 rounded-xl bg-slate-900 border border-slate-700 text-white"
            >
              {decks.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.name} ({d.format})
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="block text-slate-400 mb-1 font-semibold">🅱️ Mazzo B</label>
            <select
              value={deckBId}
              onChange={(e) => setDeckBId(e.target.value)}
              className="w-full px-3 py-2 rounded-xl bg-slate-900 border border-slate-700 text-white"
            >
              {decks.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.name} ({d.format})
                </option>
              ))}
            </select>
          </div>
        </div>

        {comparison && (
          <div className="p-4 overflow-y-auto space-y-4">
            {/* Metric Comparison */}
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-center text-xs">
              <div className="p-2.5 rounded-xl bg-slate-900/80 border border-slate-800">
                <div className="text-slate-400 text-[10px]">Carte Totali</div>
                <div className="font-bold text-white mt-0.5">
                  {comparison.sA.total} vs {comparison.sB.total}
                </div>
              </div>
              <div className="p-2.5 rounded-xl bg-slate-900/80 border border-slate-800">
                <div className="text-slate-400 text-[10px]">Terre</div>
                <div className="font-bold text-white mt-0.5">
                  {comparison.sA.lands} vs {comparison.sB.lands}
                </div>
              </div>
              <div className="p-2.5 rounded-xl bg-slate-900/80 border border-slate-800">
                <div className="text-slate-400 text-[10px]">CMC Medio</div>
                <div className="font-bold text-indigo-300 mt-0.5">
                  {comparison.sA.avgCmc.toFixed(2)} vs {comparison.sB.avgCmc.toFixed(2)}
                </div>
              </div>
              <div className="p-2.5 rounded-xl bg-slate-900/80 border border-slate-800">
                <div className="text-slate-400 text-[10px]">Valore €</div>
                <div className="font-bold text-emerald-300 mt-0.5">
                  {formatEur(comparison.sA.value)} vs {formatEur(comparison.sB.value)}
                </div>
              </div>
            </div>

            {/* 3 Diff Columns */}
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4 text-xs">
              <div className="rounded-xl bg-slate-900/75 border border-emerald-500/25 p-3 space-y-2 max-h-96 overflow-y-auto">
                <div className="font-bold text-emerald-300 pb-1 border-b border-slate-800">
                  🤝 In Comune ({comparison.common.length})
                </div>
                {comparison.common.map((c) => (
                  <div key={c.name} className="flex items-center justify-between gap-2">
                    <span className="text-slate-200 truncate">{c.name}</span>
                    <span className="font-mono text-slate-400 shrink-0">
                      {c.qtyA} / {c.qtyB}
                    </span>
                  </div>
                ))}
              </div>

              <div className="rounded-xl bg-slate-900/75 border border-indigo-500/25 p-3 space-y-2 max-h-96 overflow-y-auto">
                <div className="font-bold text-indigo-300 pb-1 border-b border-slate-800 truncate">
                  🅰️ Solo in {deckA?.name} ({comparison.onlyA.length})
                </div>
                {comparison.onlyA.map((c) => (
                  <div key={c.name} className="flex items-center justify-between gap-2">
                    <span className="text-slate-200 truncate">{c.name}</span>
                    <span className="font-mono text-indigo-300 shrink-0">{c.qty}x</span>
                  </div>
                ))}
              </div>

              <div className="rounded-xl bg-slate-900/75 border border-amber-500/25 p-3 space-y-2 max-h-96 overflow-y-auto">
                <div className="font-bold text-amber-300 pb-1 border-b border-slate-800 truncate">
                  🅱️ Solo in {deckB?.name} ({comparison.onlyB.length})
                </div>
                {comparison.onlyB.map((c) => (
                  <div key={c.name} className="flex items-center justify-between gap-2">
                    <span className="text-slate-200 truncate">{c.name}</span>
                    <span className="font-mono text-amber-300 shrink-0">{c.qty}x</span>
                  </div>
                ))}
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};

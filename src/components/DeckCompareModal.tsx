import React, { useEffect, useMemo, useRef, useState } from 'react';
import { X, Scale } from 'lucide-react';
import { useVaultStore } from '../store/useVaultStore';
import { formatEur, getFrontFaceLookupKey, inferCardStrategicRoles, isLandCard } from '../lib/mtgUtils';
import { useDeviceMode } from '../lib/useDeviceMode';
import { useModalFocusTrap } from '../lib/useModalFocusTrap';
import type { DeckRecord } from '../types/mtg';

interface DeckCompareModalProps {
  open: boolean;
  onClose: () => void;
  externalDeck?: {
    deck: DeckRecord;
    ownerLabel: string;
  } | null;
}

function summarizeDeck(deck?: DeckRecord) {
  if (!deck) return null;
  const rawMain = Array.isArray(deck.mainboard) ? deck.mainboard.filter((c) => Boolean(c && typeof c === 'object')) : [];
  const mainAll = [
    ...(deck.commander ? [deck.commander] : []),
    ...(deck.partnerCommander ? [deck.partnerCommander] : []),
    ...rawMain,
  ];
  const sideAll = Array.isArray(deck.sideboard) ? deck.sideboard.filter((c) => Boolean(c && typeof c === 'object')) : [];
  const map = new Map<string, { name: string; qty: number }>();
  let lands = 0;
  let nonLands = 0;
  let cmcSum = 0;
  let value = 0;
  for (const c of mainAll) {
    const q = c.qty || 1;
    const k = getFrontFaceLookupKey(c.name, c.layout);
    if (!map.has(k)) map.set(k, { name: c.name, qty: 0 });
    map.get(k)!.qty += q;
    value += (c.priceEur || 0) * q;
    const isLandOrMdfc = isLandCard(c.typeLine) || inferCardStrategicRoles(c).includes('land');
    if (isLandOrMdfc) lands += q;
    else {
      nonLands += q;
      cmcSum += (c.cmc || 0) * q;
    }
  }
  let sideTotal = 0;
  for (const c of sideAll) {
    const q = c.qty || 1;
    sideTotal += q;
    const k = `sb|${getFrontFaceLookupKey(c.name, c.layout)}`;
    if (!map.has(k)) map.set(k, { name: `${c.name} [SB]`, qty: 0 });
    map.get(k)!.qty += q;
    value += (c.priceEur || 0) * q;
  }
  return {
    total: lands + nonLands,
    sideTotal,
    lands,
    avgCmc: nonLands > 0 ? cmcSum / nonLands : 0,
    value,
    map,
  };
}

const EXTERNAL_DECK_KEY = '__external_friend_deck__';

export const DeckCompareModal: React.FC<DeckCompareModalProps> = ({ open, onClose, externalDeck }) => {
  const decks = useVaultStore((s) => s.decks);
  const [deckAId, setDeckAId] = useState(decks[0]?.id || '');
  const [deckBId, setDeckBId] = useState(decks[1]?.id || decks[0]?.id || '');
  const { isMobileOrTablet } = useDeviceMode();
  const panelRef = useRef<HTMLDivElement | null>(null);
  useModalFocusTrap(open, panelRef);

  const externalDeckKey = externalDeck ? `${externalDeck.ownerLabel}:${externalDeck.deck.id}` : '';

  // Initialize default selection only when opening modal or changing external friend deck (never overwrite user dropdown changes)
  useEffect(() => {
    if (!open) return;
    if (externalDeck) {
      const sameFormat = decks.find((d) => d.format === externalDeck.deck.format);
      setDeckAId((cur) =>
        cur && cur !== EXTERNAL_DECK_KEY && decks.some((d) => d.id === cur)
          ? cur
          : sameFormat?.id || decks[0]?.id || EXTERNAL_DECK_KEY
      );
      setDeckBId(EXTERNAL_DECK_KEY);
    } else {
      setDeckAId((cur) => (cur && cur !== EXTERNAL_DECK_KEY && decks.some((d) => d.id === cur) ? cur : decks[0]?.id || ''));
      setDeckBId((cur) =>
        cur && cur !== EXTERNAL_DECK_KEY && decks.some((d) => d.id === cur)
          ? cur
          : decks[1]?.id || decks[0]?.id || ''
      );
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, externalDeckKey]);

  // Recover gracefully only if a currently selected deck was deleted while modal is open
  useEffect(() => {
    if (!open) return;
    const isValidChoice = (id: string) =>
      (id === EXTERNAL_DECK_KEY && Boolean(externalDeck)) || decks.some((d) => d.id === id);
    if (deckAId && !isValidChoice(deckAId)) {
      setDeckAId(decks[0]?.id || (externalDeck ? EXTERNAL_DECK_KEY : ''));
    }
    if (deckBId && !isValidChoice(deckBId)) {
      setDeckBId(externalDeck ? EXTERNAL_DECK_KEY : decks[1]?.id || decks[0]?.id || '');
    }
  }, [open, decks, externalDeck, deckAId, deckBId]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  const deckA =
    deckAId === EXTERNAL_DECK_KEY && externalDeck
      ? externalDeck.deck
      : decks.find((d) => d.id === deckAId);
  const deckB =
    deckBId === EXTERNAL_DECK_KEY && externalDeck
      ? externalDeck.deck
      : decks.find((d) => d.id === deckBId);

  const comparison = useMemo(() => {
    if (!open) return null;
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
  }, [open, deckA, deckB]);

  if (!open) return null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Confronta Mazzi"
      onClick={(e) => {
        if (e.target === e.currentTarget && isMobileOrTablet) onClose();
      }}
      className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-3 sm:p-4 av-modal-backdrop"
    >
      <div ref={panelRef} className="vault-panel max-w-5xl w-full max-h-[90vh] rounded-2xl overflow-hidden flex flex-col av-modal-shell">
        <div className="px-5 py-4 phone:px-4 phone:py-3 border-b border-slate-800 flex items-center justify-between gap-2 shrink-0">
          <h3 className="font-display text-lg phone:text-base font-bold text-white flex items-center gap-2 min-w-0">
            <Scale className="w-5 h-5 text-indigo-400 shrink-0" /> Confronta Mazzi (Diff)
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

        <div className="p-4 phone:p-3 border-b border-slate-800 grid grid-cols-1 sm:grid-cols-2 gap-3 phone:gap-2 text-xs shrink-0">
          <div>
            <label className="block text-slate-400 mb-1 font-semibold">🅰️ Mazzo A</label>
            <select
              value={deckAId}
              onChange={(e) => setDeckAId(e.target.value)}
              className="w-full px-3 py-2 rounded-xl bg-slate-900 border border-slate-700 text-white"
            >
              {externalDeck && (
                <optgroup label={`Mazzo di ${externalDeck.ownerLabel}`}>
                  <option value={EXTERNAL_DECK_KEY}>
                    [{externalDeck.ownerLabel}] {externalDeck.deck.name} ({externalDeck.deck.format})
                  </option>
                </optgroup>
              )}
              <optgroup label="I tuoi Mazzi">
                {decks.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.name} ({d.format})
                  </option>
                ))}
              </optgroup>
            </select>
          </div>
          <div>
            <label className="block text-slate-400 mb-1 font-semibold">🅱️ Mazzo B</label>
            <select
              value={deckBId}
              onChange={(e) => setDeckBId(e.target.value)}
              className="w-full px-3 py-2 rounded-xl bg-slate-900 border border-slate-700 text-white"
            >
              {externalDeck && (
                <optgroup label={`Mazzo di ${externalDeck.ownerLabel}`}>
                  <option value={EXTERNAL_DECK_KEY}>
                    [{externalDeck.ownerLabel}] {externalDeck.deck.name} ({externalDeck.deck.format})
                  </option>
                </optgroup>
              )}
              <optgroup label="I tuoi Mazzi">
                {decks.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.name} ({d.format})
                  </option>
                ))}
              </optgroup>
            </select>
          </div>
        </div>

        {comparison ? (
          <div className="p-4 phone:p-3 phone:pb-[max(1.25rem,env(safe-area-inset-bottom,0px))] overflow-y-auto space-y-4">
            {/* Metric Comparison */}
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-center text-xs">
              <div className="p-2.5 rounded-xl bg-slate-900/80 border border-slate-800">
                <div className="text-slate-400 text-[10px]">Carte Main (+Side)</div>
                <div className="font-bold text-white mt-0.5">
                  {comparison.sA.total}
                  {comparison.sA.sideTotal > 0 ? ` (+${comparison.sA.sideTotal})` : ''} vs{' '}
                  {comparison.sB.total}
                  {comparison.sB.sideTotal > 0 ? ` (+${comparison.sB.sideTotal})` : ''}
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
              <div className="rounded-xl bg-slate-900/75 border border-emerald-500/25 p-3 space-y-2 max-h-96 overflow-y-auto phone:max-h-none phone:overflow-visible">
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

              <div className="rounded-xl bg-slate-900/75 border border-indigo-500/25 p-3 space-y-2 max-h-96 overflow-y-auto phone:max-h-none phone:overflow-visible">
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

              <div className="rounded-xl bg-slate-900/75 border border-amber-500/25 p-3 space-y-2 max-h-96 overflow-y-auto phone:max-h-none phone:overflow-visible">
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
        ) : (
          <div className="p-10 text-center text-xs text-slate-400">
            Crea almeno un mazzo per confrontare liste, curva di mana e valore stimato.
          </div>
        )}
      </div>
    </div>
  );
};

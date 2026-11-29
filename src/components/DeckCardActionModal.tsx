import React, { useEffect, useState } from 'react';
import { X, RotateCw, Trash2, Save, Crown, Tag, ChevronLeft, ChevronRight, Scale, SlidersHorizontal } from 'lucide-react';
import type { DeckCard, DeckRecord, DeckZone } from '../types/mtg';
import {
  formatEur,
  generateId,
  getCardCustomGroups,
  getCardImageUrl,
  handleCardImgError,
  normalizeCardName,
} from '../lib/mtgUtils';
import {
  extractScryfallBackImage,
  extractScryfallImage,
  extractScryfallPriceEur,
  fetchCardPrintings,
  type ScryfallCard,
} from '../lib/scryfall';
import { useVaultStore } from '../store/useVaultStore';
import { ManaCost, OracleText } from './ManaSymbol';
import { CardRulingsPanel } from './CardRulingsPanel';

interface DeckCardActionModalProps {
  deck: DeckRecord;
  card: DeckCard | null;
  sourceZone: DeckZone;
  onClose: () => void;
  onSaveDeck: (nextDeck: DeckRecord) => Promise<void>;
  onPrev?: () => void;
  onNext?: () => void;
  hasPrev?: boolean;
  hasNext?: boolean;
  positionLabel?: string;
}

const PRESET_DECK_GROUPS = ['Ramp / Mana', 'Pescaggio', 'Rimozioni', 'Wincon / Combo'];

export const DeckCardActionModal: React.FC<DeckCardActionModalProps> = ({
  deck,
  card,
  sourceZone,
  onClose,
  onSaveDeck,
  onPrev,
  onNext,
  hasPrev = false,
  hasNext = false,
  positionLabel,
}) => {
  const priceSettings = useVaultStore((s) => s.meta.priceSettings);
  const addToast = useVaultStore((s) => s.addToast);

  const [flipped, setFlipped] = useState(false);
  const [qty, setQty] = useState(1);
  const [destZone, setDestZone] = useState<DeckZone | 'commander' | 'partner'>(sourceZone);
  const [partialMoveOne, setPartialMoveOne] = useState(false);
  const [selectedGroups, setSelectedGroups] = useState<string[]>([]);
  const [newGroupInput, setNewGroupInput] = useState('');

  const [printings, setPrintings] = useState<ScryfallCard[]>([]);
  const [loadingPrints, setLoadingPrints] = useState(false);
  const [activeCard, setActiveCard] = useState<DeckCard | null>(card);
  const [modalTab, setModalTab] = useState<'manage' | 'rulings'>('manage');
  const [rulingsCount, setRulingsCount] = useState<number | null>(null);

  useEffect(() => {
    if (!card) return;
    setActiveCard(card);
    setRulingsCount(null);
    setFlipped(false);
    setQty(card.qty || 1);
    setDestZone(sourceZone);
    setPartialMoveOne(false);
    setSelectedGroups(getCardCustomGroups(card));
    setNewGroupInput('');

    let alive = true;
    setLoadingPrints(true);
    fetchCardPrintings(card.name)
      .then((list) => alive && setPrintings(list))
      .finally(() => alive && setLoadingPrints(false));

    return () => {
      alive = false;
    };
  }, [card, sourceZone]);

  // Keyboard navigation: Escape to close, ArrowLeft / ArrowRight to browse deck cards
  useEffect(() => {
    if (!card) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
        return;
      }
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      if (e.key === 'ArrowLeft' && hasPrev && onPrev) {
        e.preventDefault();
        onPrev();
      } else if (e.key === 'ArrowRight' && hasNext && onNext) {
        e.preventDefault();
        onNext();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [card, hasPrev, hasNext, onPrev, onNext, onClose]);

  if (!card || !activeCard) return null;

  const allDefinedGroups = Array.from(
    new Set([
      ...(deck.customGroups || []).map((g) => g.name),
      ...selectedGroups,
    ])
  );

  const toggleGroup = (name: string) => {
    setSelectedGroups((prev) =>
      prev.includes(name) ? prev.filter((x) => x !== name) : [...prev, name]
    );
  };

  const handleApply = async () => {
    const updatedCard: DeckCard = {
      ...activeCard,
      qty: Math.max(1, qty),
      customGroups: selectedGroups,
      customGroup: selectedGroups[0],
    };

    // Ensure all chosen custom groups exist on deck.customGroups
    const existingNames = new Set((deck.customGroups || []).map((g) => g.name));
    const nextCustomGroups = [...(deck.customGroups || [])];
    for (const g of selectedGroups) {
      if (!existingNames.has(g)) {
        nextCustomGroups.push({ id: generateId('cg'), name: g, color: '#818cf8' });
      }
    }

    let nextDeck: DeckRecord = { ...deck, customGroups: nextCustomGroups };

    const mergeIntoZone = (zoneList: DeckCard[], entry: DeckCard): DeckCard[] => {
      const targetNorm = normalizeCardName(entry.name);
      const idx = zoneList.findIndex((c) => normalizeCardName(c.name) === targetNorm);
      if (idx >= 0) {
        return zoneList.map((c, i) =>
          i === idx ? { ...c, qty: (c.qty || 1) + (entry.qty || 1) } : c
        );
      }
      return [...zoneList, entry];
    };

    if (destZone === sourceZone) {
      nextDeck = {
        ...nextDeck,
        [sourceZone]: nextDeck[sourceZone].map((c) => (c.id === card.id ? updatedCard : c)),
      };
    } else if (destZone === 'commander' || destZone === 'partner') {
      const remaining =
        partialMoveOne && updatedCard.qty > 1
          ? nextDeck[sourceZone].map((c) =>
              c.id === card.id ? { ...updatedCard, qty: updatedCard.qty - 1 } : c
            )
          : nextDeck[sourceZone].filter((c) => c.id !== card.id);
      const cmdObj: DeckCard = { ...updatedCard, qty: 1, isCommander: true };
      const displaced = destZone === 'commander' ? nextDeck.commander : nextDeck.partnerCommander;
      let nextMain = sourceZone === 'mainboard' ? remaining : [...nextDeck.mainboard];
      if (displaced && normalizeCardName(displaced.name) !== normalizeCardName(cmdObj.name)) {
        nextMain = mergeIntoZone(nextMain, { ...displaced, id: generateId('dc'), qty: 1, isCommander: false });
      }
      nextDeck = {
        ...nextDeck,
        [sourceZone]: remaining,
        mainboard: nextMain,
        ...(destZone === 'commander'
          ? { commander: cmdObj, coverImage: cmdObj.image || nextDeck.coverImage }
          : { partnerCommander: cmdObj }),
      };
    } else {
      const moveQty = partialMoveOne && updatedCard.qty > 1 ? 1 : updatedCard.qty;
      const remaining =
        partialMoveOne && updatedCard.qty > 1
          ? nextDeck[sourceZone].map((c) =>
              c.id === card.id ? { ...updatedCard, qty: updatedCard.qty - 1 } : c
            )
          : nextDeck[sourceZone].filter((c) => c.id !== card.id);
      const movedEntry: DeckCard = { ...updatedCard, id: generateId('dc'), qty: moveQty };
      nextDeck = {
        ...nextDeck,
        [sourceZone]: remaining,
        [destZone]: mergeIntoZone(nextDeck[destZone], movedEntry),
      };
    }

    await onSaveDeck(nextDeck);
    addToast(`"${updatedCard.name}" aggiornata nel mazzo!`, 'success');
    onClose();
  };

  const handleRemove = async () => {
    await onSaveDeck({
      ...deck,
      [sourceZone]: deck[sourceZone].filter((c) => c.id !== card.id),
    });
    addToast(`"${card.name}" rimossa dal mazzo`, 'info');
    onClose();
  };

  const shownImg =
    flipped && activeCard.imageBack
      ? activeCard.imageBack
      : getCardImageUrl(activeCard);

  return (
    <div className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-3 sm:p-4 gap-3">
      {(onPrev || onNext) && (
        <button
          type="button"
          disabled={!hasPrev}
          onClick={onPrev}
          title="Carta precedente nel mazzo (←)"
          className="hidden lg:flex items-center justify-center w-11 h-11 rounded-full bg-slate-900/90 border border-slate-700 hover:border-indigo-400 hover:bg-indigo-600/30 disabled:opacity-25 disabled:cursor-not-allowed text-white shadow-xl transition shrink-0 cursor-pointer"
        >
          <ChevronLeft className="w-6 h-6" />
        </button>
      )}

      <div className="vault-panel max-w-2xl w-full max-h-[90vh] rounded-2xl overflow-hidden flex flex-col">
        <div className="px-5 py-4 border-b border-slate-800 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <h3 className="font-display text-lg font-bold text-white truncate">{activeCard.name}</h3>
            <ManaCost cost={activeCard.manaCost} />
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            {(onPrev || onNext) && (
              <div className="flex items-center gap-1 mr-1 px-1.5 py-1 rounded-xl bg-slate-900/90 border border-slate-800">
                <button
                  type="button"
                  disabled={!hasPrev}
                  onClick={onPrev}
                  title="Carta precedente (←)"
                  className="p-1 rounded-lg hover:bg-white/10 disabled:opacity-30 disabled:cursor-not-allowed text-slate-200 cursor-pointer"
                >
                  <ChevronLeft className="w-4 h-4" />
                </button>
                {positionLabel && (
                  <span className="text-[11px] font-mono text-slate-400 px-1 select-none">
                    {positionLabel}
                  </span>
                )}
                <button
                  type="button"
                  disabled={!hasNext}
                  onClick={onNext}
                  title="Carta successiva (→)"
                  className="p-1 rounded-lg hover:bg-white/10 disabled:opacity-30 disabled:cursor-not-allowed text-slate-200 cursor-pointer"
                >
                  <ChevronRight className="w-4 h-4" />
                </button>
              </div>
            )}

            <button type="button" onClick={onClose} className="text-slate-400 hover:text-white cursor-pointer">
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        <div className="p-5 overflow-y-auto grid grid-cols-1 md:grid-cols-[200px_1fr] gap-5 text-xs">
          <div className="flex flex-col items-center gap-2">
            <img
              key={shownImg}
              src={shownImg}
              alt={activeCard.name}
              onError={(e) => handleCardImgError(e, activeCard.name, activeCard.scryfallId)}
              className="w-full max-w-[200px] aspect-[5/7] object-cover rounded-xl shadow-2xl"
            />
            {activeCard.imageBack && (
              <button
                type="button"
                onClick={() => setFlipped((f) => !f)}
                className="w-full py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 flex items-center justify-center gap-1 cursor-pointer"
              >
                <RotateCw className="w-3.5 h-3.5" /> Gira Carta
              </button>
            )}
          </div>

          <div className="space-y-4">
            {/* Sub-Tab Bar: Gestione Mazzo | Regole & Ruling */}
            <div className="flex items-center gap-1.5 p-1 rounded-xl bg-slate-900/90 border border-slate-800">
              <button
                type="button"
                onClick={() => setModalTab('manage')}
                className={`flex-1 py-1.5 px-3 rounded-lg text-xs font-semibold flex items-center justify-center gap-1.5 transition cursor-pointer ${
                  modalTab === 'manage'
                    ? 'bg-indigo-600 text-white shadow'
                    : 'text-slate-400 hover:text-slate-200 hover:bg-white/5'
                }`}
              >
                <SlidersHorizontal className="w-3.5 h-3.5" /> Gestione Mazzo
              </button>
              <button
                type="button"
                onClick={() => setModalTab('rulings')}
                className={`flex-1 py-1.5 px-3 rounded-lg text-xs font-semibold flex items-center justify-center gap-1.5 transition cursor-pointer ${
                  modalTab === 'rulings'
                    ? 'bg-amber-500/25 border border-amber-400/40 text-amber-200 shadow'
                    : 'text-slate-400 hover:text-slate-200 hover:bg-white/5'
                }`}
              >
                <Scale className="w-3.5 h-3.5" /> Regole &amp; Ruling
                {rulingsCount !== null && (
                  <span className="px-1.5 py-0.2 rounded-full bg-amber-500/25 text-amber-200 text-[10px] font-mono">
                    {rulingsCount}
                  </span>
                )}
              </button>
            </div>

            {modalTab === 'rulings' ? (
              <div className="space-y-3.5">
                <CardRulingsPanel
                  scryfallId={activeCard.scryfallId}
                  cardName={activeCard.name}
                  oracleText={activeCard.oracleText}
                  active={modalTab === 'rulings'}
                  onCountLoaded={setRulingsCount}
                />
                <div className="flex justify-end pt-2 border-t border-slate-800">
                  <button
                    type="button"
                    onClick={onClose}
                    className="px-4 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 font-semibold cursor-pointer"
                  >
                    Chiudi
                  </button>
                </div>
              </div>
            ) : (
              <>
                {activeCard.oracleText && (
                  <div className="p-2.5 rounded-xl bg-slate-900/90 border border-slate-800 text-slate-300 max-h-24 overflow-y-auto">
                    <OracleText text={activeCard.oracleText} size="xs" />
                  </div>
                )}

                {/* Qty & Zone Move */}
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-slate-400 mb-1">Quantità</label>
                <input
                  type="number"
                  min={1}
                  value={qty}
                  onChange={(e) => setQty(Math.max(1, parseInt(e.target.value, 10) || 1))}
                  className="w-full px-3 py-2 rounded-xl bg-slate-900 border border-slate-700 text-sm text-white"
                />
              </div>
              <div>
                <label className="block text-slate-400 mb-1">Zona Mazzo</label>
                <select
                  value={destZone}
                  onChange={(e) => setDestZone(e.target.value as typeof destZone)}
                  className="w-full px-3 py-2 rounded-xl bg-slate-900 border border-slate-700 text-white"
                >
                  <option value="mainboard">Mainboard</option>
                  <option value="sideboard">Sideboard</option>
                  <option value="maybeboard">Maybeboard</option>
                  {(deck.format === 'Commander' || deck.format === 'Brawl' || deck.format === 'Oathbreaker') && (
                    <>
                      <option value="commander">👑 Imposta come Comandante</option>
                      <option value="partner">🤝 Imposta come Partner</option>
                    </>
                  )}
                </select>
              </div>
            </div>

            {destZone !== sourceZone && qty > 1 && (
              <label className="flex items-center gap-2 text-indigo-200 cursor-pointer">
                <input
                  type="checkbox"
                  checked={partialMoveOne}
                  onChange={(e) => setPartialMoveOne(e.target.checked)}
                  className="accent-indigo-500"
                />
                Sposta solo 1 copia (lascia le altre {qty - 1} in {sourceZone})
              </label>
            )}

            {/* Live Edition Switcher */}
            <div>
              <label className="block text-slate-400 mb-1">
                Cambia Edizione / Artwork {loadingPrints ? '(caricamento Scryfall...)' : `(${printings.length})`}
              </label>
              <select
                value={
                  activeCard.scryfallId && printings.some((p) => p.id === activeCard.scryfallId)
                    ? activeCard.scryfallId
                    : '__keep__'
                }
                onChange={(e) => {
                  const chosen = printings.find((p) => p.id === e.target.value);
                  if (chosen) {
                    setActiveCard({
                      ...activeCard,
                      scryfallId: chosen.id,
                      setCode: chosen.set.toUpperCase(),
                      setName: chosen.set_name,
                      collectorNumber: chosen.collector_number,
                      image: extractScryfallImage(chosen, 'normal'),
                      imageBack: extractScryfallBackImage(chosen),
                      priceEur: extractScryfallPriceEur(chosen, Boolean(activeCard.foil), priceSettings),
                    });
                  }
                }}
                className="w-full px-3 py-2 rounded-xl bg-slate-900 border border-slate-700 text-white"
              >
                <option value="__keep__">
                  Mantieni attuale ({activeCard.setCode || '???'} — {formatEur(activeCard.priceEur)})
                </option>
                {printings.map((p) => {
                  const yr = p.released_at ? p.released_at.slice(0, 4) : '';
                  return (
                    <option key={p.id} value={p.id}>
                      [{p.set.toUpperCase()} #{p.collector_number}{yr ? `, ${yr}` : ''}] {p.set_name} —{' '}
                      {formatEur(extractScryfallPriceEur(p, false, priceSettings))}
                    </option>
                  );
                })}
              </select>
            </div>

            {/* Multi Custom Groups */}
            <div className="space-y-2 p-3 rounded-xl bg-slate-900/80 border border-slate-800">
              <div className="font-semibold text-indigo-300 flex items-center gap-1.5">
                <Tag className="w-3.5 h-3.5" /> Gruppi Custom (multi-selezione)
              </div>
              <div className="flex flex-wrap gap-1.5">
                {allDefinedGroups.map((g) => {
                  const on = selectedGroups.includes(g);
                  return (
                    <button
                      key={g}
                      type="button"
                      onClick={() => toggleGroup(g)}
                      className={`px-2.5 py-1 rounded-full border text-[11px] font-semibold cursor-pointer ${
                        on
                          ? 'bg-indigo-600 border-indigo-400 text-white'
                          : 'bg-slate-950 border-slate-700 text-slate-400'
                      }`}
                    >
                      ⊞ {g} {on ? '✓' : ''}
                    </button>
                  );
                })}
              </div>

              <div className="flex flex-wrap gap-1 pt-1">
                {PRESET_DECK_GROUPS.filter((p) => !allDefinedGroups.includes(p)).map((p) => (
                  <button
                    key={p}
                    type="button"
                    onClick={() => toggleGroup(p)}
                    className="px-2 py-0.5 rounded bg-slate-800 hover:bg-slate-700 text-[10px] text-slate-300 cursor-pointer"
                  >
                    + {p}
                  </button>
                ))}
              </div>

              <div className="flex gap-1.5 pt-1">
                <input
                  type="text"
                  value={newGroupInput}
                  onChange={(e) => setNewGroupInput(e.target.value)}
                  placeholder="Nuovo gruppo custom..."
                  className="flex-1 px-2.5 py-1.5 rounded-lg bg-slate-950 border border-slate-700 text-white"
                />
                <button
                  type="button"
                  onClick={() => {
                    if (!newGroupInput.trim()) return;
                    if (!selectedGroups.includes(newGroupInput.trim())) {
                      setSelectedGroups((p) => [...p, newGroupInput.trim()]);
                    }
                    setNewGroupInput('');
                  }}
                  className="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 font-semibold cursor-pointer"
                >
                  Aggiungi
                </button>
              </div>
            </div>

            <div className="flex items-center justify-between pt-2 border-t border-slate-800">
              <button
                type="button"
                onClick={handleRemove}
                className="px-3 py-2 rounded-xl bg-rose-500/15 hover:bg-rose-500/25 border border-rose-500/35 text-rose-300 font-semibold flex items-center gap-1.5 cursor-pointer"
              >
                <Trash2 className="w-3.5 h-3.5" /> Rimuovi dal Mazzo
              </button>

              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={onClose}
                  className="px-4 py-2 rounded-xl bg-slate-800 text-slate-300 cursor-pointer"
                >
                  Annulla
                </button>
                <button
                  type="button"
                  onClick={handleApply}
                  className="px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white font-semibold flex items-center gap-1.5 cursor-pointer"
                >
                  {destZone === 'commander' || destZone === 'partner' ? (
                    <Crown className="w-3.5 h-3.5" />
                  ) : (
                    <Save className="w-3.5 h-3.5" />
                  )}
                  Applica
                </button>
              </div>
            </div>
              </>
            )}
          </div>
        </div>
      </div>

      {(onPrev || onNext) && (
        <button
          type="button"
          disabled={!hasNext}
          onClick={onNext}
          title="Carta successiva nel mazzo (→)"
          className="hidden lg:flex items-center justify-center w-11 h-11 rounded-full bg-slate-900/90 border border-slate-700 hover:border-indigo-400 hover:bg-indigo-600/30 disabled:opacity-25 disabled:cursor-not-allowed text-white shadow-xl transition shrink-0 cursor-pointer"
        >
          <ChevronRight className="w-6 h-6" />
        </button>
      )}
    </div>
  );
};

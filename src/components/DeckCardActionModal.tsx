import React, { Suspense, lazy, useEffect, useMemo, useRef, useState } from 'react';
import { X, RotateCw, Trash2, Save, Crown, Tag, ChevronLeft, ChevronRight, Scale, SlidersHorizontal, PackageCheck } from 'lucide-react';
import type { DeckCard, DeckRecord, DeckZone } from '../types/mtg';
import {
  formatEur,
  generateId,
  getCardCustomGroups,
  getCardImageUrl,
  handleCardImgError,
  normalizeCardName,
  sanitizeCardmarketUrl,
  sanitizeEdhrecUrl,
  sanitizeScryfallImageUrl,
} from '../lib/mtgUtils';
import {
  extractScryfallBackImage,
  extractScryfallCmc,
  extractScryfallColors,
  extractScryfallImage,
  extractScryfallOracleText,
  extractScryfallPriceEur,
  extractScryfallPriceUsd,
  fetchCardPrintings,
  type ScryfallCard,
} from '../lib/scryfall';
import type { SimilarCardSuggestion } from '../lib/similarCards';
import { useVaultStore } from '../store/useVaultStore';
import { getFolderPathLabel } from '../lib/folderTree';
import { FORMAT_RULES } from '../lib/analytics';
import { useDeviceMode, useHorizontalTouchSwipe } from '../lib/useDeviceMode';
import { useModalFocusTrap } from '../lib/useModalFocusTrap';
import { ManaCost, OracleText } from './ManaSymbol';
import { CardRulingsPanel } from './CardRulingsPanel';

const SimilarCardsPanel = lazy(() =>
  import('./SimilarCardsPanel').then((m) => ({ default: m.SimilarCardsPanel }))
);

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
  const collection = useVaultStore((s) => s.collection);
  const albums = useVaultStore((s) => s.meta.albums);
  const addToast = useVaultStore((s) => s.addToast);

  const [flipped, setFlipped] = useState(false);
  const [qty, setQty] = useState(1);
  const [destZone, setDestZone] = useState<DeckZone | 'commander' | 'partner'>(sourceZone);
  const [partialMoveOne, setPartialMoveOne] = useState(false);
  const [selectedGroups, setSelectedGroups] = useState<string[]>([]);
  const [newGroupInput, setNewGroupInput] = useState('');

  const [printings, setPrintings] = useState<ScryfallCard[]>([]);
  const [loadingPrints, setLoadingPrints] = useState(false);
  const [saving, setSaving] = useState(false);
  const [activeCard, setActiveCard] = useState<DeckCard | null>(card);
  const [modalTab, setModalTab] = useState<'manage' | 'rulings'>('manage');
  const [rulingsCount, setRulingsCount] = useState<number | null>(null);
  const modalPanelRef = useRef<HTMLDivElement | null>(null);
  useModalFocusTrap(Boolean(card), modalPanelRef);
  const { isMobileOrTablet } = useDeviceMode();
  const swipeHandlers = useHorizontalTouchSwipe({
    enabled: isMobileOrTablet && !saving && Boolean(onPrev || onNext),
    onSwipeLeft: hasNext ? onNext : undefined,
    onSwipeRight: hasPrev ? onPrev : undefined,
  });

  useEffect(() => {
    if (!card) {
      setActiveCard(null);
      setModalTab('manage');
      setPrintings([]);
      return;
    }
    setActiveCard(card);
    setModalTab('manage');
    setRulingsCount(null);
    setFlipped(false);
    setQty(card.qty || 1);
    setDestZone(sourceZone);
    setPartialMoveOne(false);
    setSelectedGroups(getCardCustomGroups(card));
    setNewGroupInput('');
    setPrintings([]);

    let alive = true;
    const controller = new AbortController();
    setLoadingPrints(true);
    fetchCardPrintings(card.name, controller.signal)
      .then((list) => {
        if (alive) setPrintings(list);
      })
      .catch(() => {
        if (alive) setPrintings([]);
      })
      .finally(() => {
        if (alive) setLoadingPrints(false);
      });

    return () => {
      alive = false;
      controller.abort();
    };
    // Reset edits only when switching to a different card ID or zone (not on background price sync!)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [card?.id, sourceZone]);

  // Keyboard navigation: Escape to close, ArrowLeft / ArrowRight to browse deck cards
  useEffect(() => {
    if (!card) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (!saving) onClose();
        return;
      }
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || saving) return;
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
  }, [card, saving, hasPrev, hasNext, onPrev, onNext, onClose]);

  const ownedCopiesInVault = useMemo(() => {
    if (!activeCard) return [];
    const targetNorm = normalizeCardName(activeCard.name);
    const targetFront = targetNorm.includes('//') ? targetNorm.split('//')[0].trim() : targetNorm;
    const albumById = new Map(albums.map((a) => [a.id, getFolderPathLabel(albums, a.id) || a.name]));
    const activeSetUp = (activeCard.setCode || '').trim().toUpperCase();
    const activeCnNorm = (activeCard.collectorNumber || '').trim().toLowerCase().replace(/^0+(?=\d)/, '');
    return collection
      .filter((c) => {
        const cn = normalizeCardName(c.name);
        const cf = cn.includes('//') ? cn.split('//')[0].trim() : cn;
        return cn === targetNorm || (Boolean(targetFront) && cf === targetFront);
      })
      .map((c) => {
        const cSet = (c.setCode || '???').trim().toUpperCase();
        const cCn = (c.collectorNumber || '').trim().toLowerCase().replace(/^0+(?=\d)/, '');
        const isExactPrinting =
          (Boolean(activeCard.scryfallId) && Boolean(c.scryfallId) && activeCard.scryfallId === c.scryfallId) ||
          (Boolean(activeSetUp) &&
            activeSetUp !== '???' &&
            cSet === activeSetUp &&
            (!activeCnNorm || !cCn || activeCnNorm === cCn));
        return {
          card: c,
          albumName: albumById.get(c.albumId) || 'Collezione',
          isExactPrinting,
        };
      });
  }, [activeCard, collection, albums]);

  const enrichedSourceCard = useMemo(() => {
    if (!activeCard) return null;
    if ((activeCard.oracleText || '').trim() || printings.length === 0) return activeCard;
    const p = printings[0];
    return {
      ...activeCard,
      oracleText: extractScryfallOracleText(p) || activeCard.oracleText,
      typeLine: activeCard.typeLine || p.type_line || p.card_faces?.[0]?.type_line || '',
      cmc: Number.isFinite(Number(activeCard.cmc)) ? activeCard.cmc : extractScryfallCmc(p),
      colors: activeCard.colors?.length ? activeCard.colors : extractScryfallColors(p),
      colorIdentity: activeCard.colorIdentity?.length ? activeCard.colorIdentity : p.color_identity || [],
      producedMana: activeCard.producedMana?.length ? activeCard.producedMana : p.produced_mana || [],
    };
  }, [activeCard, printings]);

  if (!card || !activeCard || !enrichedSourceCard) return null;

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
    if (saving) return;
    setSaving(true);
    try {
      const liveDeck = useVaultStore.getState().decks.find((d) => d.id === deck.id) || deck;
      // Canonicalize chosen custom group names against existing liveDeck.customGroups (case-insensitive)
      const canonicalByLower = new Map<string, string>();
      const nextCustomGroups = [...(liveDeck.customGroups || [])];
      for (const g of nextCustomGroups) {
        const lower = g.name.trim().toLowerCase();
        if (lower && !canonicalByLower.has(lower)) canonicalByLower.set(lower, g.name);
      }
      const canonicalSelectedGroups: string[] = [];
      for (const rawG of selectedGroups) {
        const trimmed = rawG.trim().slice(0, 60);
        const lower = trimmed.toLowerCase();
        if (!lower) continue;
        let canonical = canonicalByLower.get(lower);
        if (!canonical) {
          canonical = trimmed;
          canonicalByLower.set(lower, canonical);
          if (nextCustomGroups.length < 100) {
            nextCustomGroups.push({ id: generateId('cg'), name: canonical, color: '#818cf8' });
          }
        }
        if (!canonicalSelectedGroups.includes(canonical)) {
          canonicalSelectedGroups.push(canonical);
        }
      }

      const updatedCard: DeckCard = {
        ...activeCard,
        qty: Math.max(1, Math.min(999, Math.round(Number(qty) || 1))),
        customGroups: canonicalSelectedGroups,
        customGroup: canonicalSelectedGroups[0],
      };

      let nextDeck: DeckRecord = { ...liveDeck, customGroups: nextCustomGroups };

      const mergeIntoZone = (zoneList: DeckCard[], entry: DeckCard): DeckCard[] => {
        const targetNorm = normalizeCardName(entry.name);
        const idx = zoneList.findIndex((c) => normalizeCardName(c.name) === targetNorm);
        if (idx >= 0) {
          return zoneList.map((c, i) => {
            if (i !== idx) return c;
            const mergedGroups = Array.from(
              new Set([...getCardCustomGroups(c), ...getCardCustomGroups(entry)])
            );
            return {
              ...c,
              ...entry,
              id: c.id,
              qty: Math.min(999, (c.qty || 1) + (entry.qty || 1)),
              customGroups: mergedGroups.length ? mergedGroups : undefined,
              customGroup: mergedGroups[0],
            };
          });
        }
        return [...zoneList, entry];
      };

      if (destZone === sourceZone) {
        nextDeck = {
          ...nextDeck,
          [sourceZone]: nextDeck[sourceZone].map((c) => (c.id === card.id ? updatedCard : c)),
        };
      } else if (destZone === 'commander' || destZone === 'partner') {
        const otherCmd = destZone === 'commander' ? nextDeck.partnerCommander : nextDeck.commander;
        if (otherCmd && normalizeCardName(otherCmd.name) === normalizeCardName(updatedCard.name)) {
          addToast(
            `"${updatedCard.name}" è già impostata come ${
              destZone === 'commander' ? 'Partner' : 'Comandante principale'
            }.`,
            'warning'
          );
          return;
        }
        // Always keep remaining copies (qty - 1) in sourceZone when promoting qty > 1
        const remaining =
          updatedCard.qty > 1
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
    } catch {
      // Error toast already emitted by useVaultStore.saveDeck
    } finally {
      setSaving(false);
    }
  };

  const handleRemove = async () => {
    if (saving) return;
    setSaving(true);
    try {
      const liveDeck = useVaultStore.getState().decks.find((d) => d.id === deck.id) || deck;
      await onSaveDeck({
        ...liveDeck,
        [sourceZone]: liveDeck[sourceZone].filter((c) => c.id !== card.id),
      });
      addToast(`"${card.name}" rimossa dal mazzo`, 'info');
      onClose();
    } catch (err) {
      addToast((err as Error).message || 'Errore rimozione carta.', 'error');
    } finally {
      setSaving(false);
    }
  };

  const handleAddSimilarCard = async (item: SimilarCardSuggestion): Promise<boolean> => {
    if (saving) return false;
    let result: { nextDeck: DeckRecord; addedCardName: string };
    try {
      const { applySimilarCardAddToZone } = await import('../lib/similarCards');
      const liveDeck = useVaultStore.getState().decks.find((d) => d.id === deck.id) || deck;
      result = applySimilarCardAddToZone(liveDeck, sourceZone, item.deckCardPayload);
    } catch (err) {
      addToast((err as Error).message || 'Impossibile aggiungere la carta al mazzo.', 'warning');
      return false;
    }
    setSaving(true);
    try {
      await onSaveDeck(result.nextDeck);
      addToast(`"${result.addedCardName}" aggiunta al mazzo!`, 'success');
      return true;
    } catch {
      // Error toast already emitted by useVaultStore.saveDeck
      return false;
    } finally {
      setSaving(false);
    }
  };

  const handleSwapWithSimilarCard = async (item: SimilarCardSuggestion): Promise<void> => {
    if (saving) return;
    let result: { nextDeck: DeckRecord; replacedCardName: string; addedCardName: string };
    try {
      const { applySimilarCardSwapInZone } = await import('../lib/similarCards');
      const liveDeck = useVaultStore.getState().decks.find((d) => d.id === deck.id) || deck;
      result = applySimilarCardSwapInZone(liveDeck, sourceZone, card.id, item.deckCardPayload, {
        preserveCustomGroups: selectedGroups,
      });
    } catch (err) {
      addToast((err as Error).message || 'Impossibile sostituire la carta nel mazzo.', 'warning');
      return;
    }
    setSaving(true);
    try {
      await onSaveDeck(result.nextDeck);
      addToast(`"${result.replacedCardName}" sostituita con "${result.addedCardName}"!`, 'success');
      onClose();
    } catch {
      // Error toast already emitted by useVaultStore.saveDeck
    } finally {
      setSaving(false);
    }
  };

  const safeImageBack = sanitizeScryfallImageUrl(activeCard.imageBack);
  const shownImg =
    flipped && safeImageBack
      ? safeImageBack
      : getCardImageUrl(activeCard);

  return (
    <div
      ref={modalPanelRef}
      role="dialog"
      aria-modal="true"
      aria-label={`Gestisci ${activeCard.name}`}
      onClick={(e) => {
        if (e.target === e.currentTarget && isMobileOrTablet && !saving) onClose();
      }}
      className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-3 sm:p-4 gap-3 av-modal-backdrop"
    >
      {(onPrev || onNext) && (
        <button
          type="button"
          disabled={saving || !hasPrev}
          onClick={onPrev}
          aria-label="Carta precedente"
          title="Carta precedente nel mazzo (←)"
          className="hidden lg:flex items-center justify-center w-11 h-11 rounded-full bg-slate-900/90 border border-slate-700 hover:border-indigo-400 hover:bg-indigo-600/30 disabled:opacity-25 disabled:cursor-not-allowed text-white shadow-xl transition shrink-0 cursor-pointer"
        >
          <ChevronLeft className="w-6 h-6" />
        </button>
      )}

      <div
        {...swipeHandlers}
        className="vault-panel max-w-3xl w-full max-h-[90vh] rounded-2xl overflow-hidden flex flex-col av-modal-shell"
      >
        <div className="px-5 py-4 phone:px-4 phone:py-3 border-b border-slate-800 flex items-center justify-between gap-2 shrink-0">
          <div className="flex items-center gap-2 min-w-0">
            <h3 className="font-display text-lg phone:text-base font-bold text-white truncate">{activeCard.name}</h3>
            <ManaCost cost={activeCard.manaCost} />
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            {(onPrev || onNext) && (
              <div className="flex items-center gap-1 mr-1 px-1.5 py-1 rounded-xl bg-slate-900/90 border border-slate-800">
                <button
                  type="button"
                  disabled={saving || !hasPrev}
                  onClick={onPrev}
                  aria-label="Carta precedente"
                  title="Carta precedente (←)"
                  className="p-1 mobile-tablet:p-2 rounded-lg hover:bg-white/10 disabled:opacity-30 disabled:cursor-not-allowed text-slate-200 cursor-pointer"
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
                  disabled={saving || !hasNext}
                  onClick={onNext}
                  aria-label="Carta successiva"
                  title="Carta successiva (→)"
                  className="p-1 mobile-tablet:p-2 rounded-lg hover:bg-white/10 disabled:opacity-30 disabled:cursor-not-allowed text-slate-200 cursor-pointer"
                >
                  <ChevronRight className="w-4 h-4" />
                </button>
              </div>
            )}

            <button
              type="button"
              disabled={saving}
              aria-label="Chiudi"
              onClick={onClose}
              className="text-slate-400 hover:text-white cursor-pointer disabled:opacity-40 av-modal-close shrink-0"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        <div className="p-5 phone:p-4 overflow-y-auto grid grid-cols-1 md:grid-cols-[248px_1fr] gap-5 phone:gap-4 text-xs">
          <div className="flex flex-col items-center gap-3 min-w-0">
            <img
              key={shownImg}
              src={shownImg}
              alt={activeCard.name}
              onError={(e) => handleCardImgError(e, activeCard.name, activeCard.scryfallId)}
              className="w-full max-w-[200px] phone:max-w-[140px] aspect-[5/7] object-cover rounded-xl shadow-2xl"
            />
            {safeImageBack && (
              <button
                type="button"
                onClick={() => setFlipped((f) => !f)}
                className="w-full max-w-[200px] py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 flex items-center justify-center gap-1 cursor-pointer"
              >
                <RotateCw className="w-3.5 h-3.5" /> Gira Carta
              </button>
            )}

            <Suspense fallback={null}>
              <SimilarCardsPanel
                deck={deck}
                sourceCard={enrichedSourceCard}
                sourceZone={sourceZone}
                waitingForOracle={loadingPrints}
                disabled={saving}
                onAddCard={handleAddSimilarCard}
                onSwapCard={handleSwapWithSimilarCard}
              />
            </Suspense>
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
                  <span className="px-1.5 py-0.5 rounded-full bg-amber-500/25 text-amber-200 text-[10px] font-mono">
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
                    disabled={saving}
                    onClick={onClose}
                    className="px-4 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 font-semibold cursor-pointer disabled:opacity-40"
                  >
                    Chiudi
                  </button>
                </div>
              </div>
            ) : (
              <>
                {activeCard.oracleText && (
                  <div className="p-2.5 rounded-xl bg-slate-900/90 border border-slate-800 text-slate-300 max-h-24 overflow-y-auto av-untrap-scroll">
                    <OracleText text={activeCard.oracleText} size="xs" />
                  </div>
                )}

                {/* Collection Availability with Album + Version/Foil Details */}
                <div className="p-2.5 rounded-xl bg-emerald-500/10 border border-emerald-500/25 space-y-1.5">
                  <div className="font-semibold text-emerald-200 flex items-center justify-between gap-2">
                    <span className="flex items-center gap-1.5">
                      <PackageCheck className="w-3.5 h-3.5" />
                      Disponibilità in Collezione (
                      {ownedCopiesInVault.reduce((sum, x) => sum + (x.card.qty || 1), 0)}x)
                    </span>
                  </div>
                  {ownedCopiesInVault.length === 0 ? (
                    <div className="text-[11px] text-amber-300">
                      Non ancora presente nella tua collezione.
                    </div>
                  ) : (
                    <div className="space-y-1">
                      {ownedCopiesInVault.map(({ card: ownedCard, albumName, isExactPrinting }) => (
                        <div
                          key={ownedCard.id}
                          className="flex flex-wrap items-center justify-between gap-1.5 px-2 py-1 rounded-lg bg-slate-950/75 border border-slate-800 text-[11px]"
                        >
                          <div className="flex flex-wrap items-center gap-1.5 min-w-0">
                            <span className="font-bold text-white">{ownedCard.qty}x</span>
                            <span className="text-emerald-200 font-semibold">{albumName}</span>
                            <span className="font-mono text-slate-300">
                              [{ownedCard.setCode}
                              {ownedCard.collectorNumber ? ` #${ownedCard.collectorNumber}` : ''}
                              {ownedCard.foil ? ' ✨' : ''}] · {ownedCard.language || 'IT'} · {ownedCard.condition}
                            </span>
                            {isExactPrinting && (
                              <span className="px-1.5 py-0.5 rounded bg-emerald-500/20 text-emerald-200 text-[9px] font-bold">
                                ✓ Stessa versione
                              </span>
                            )}
                          </div>
                          {!isExactPrinting && (
                            <button
                              type="button"
                              onClick={() => {
                                setFlipped(false);
                                setActiveCard({
                                  ...activeCard,
                                  scryfallId: ownedCard.scryfallId || activeCard.scryfallId,
                                  setCode: ownedCard.setCode,
                                  setName: ownedCard.setName || activeCard.setName,
                                  collectorNumber: ownedCard.collectorNumber,
                                  foil: Boolean(ownedCard.foil),
                                  image: sanitizeScryfallImageUrl(ownedCard.image) || activeCard.image,
                                  imageBack: sanitizeScryfallImageUrl(ownedCard.imageBack) || activeCard.imageBack,
                                  priceEur: ownedCard.priceEur > 0 ? ownedCard.priceEur : activeCard.priceEur,
                                });
                              }}
                              className="px-2 py-0.5 rounded bg-indigo-600/30 hover:bg-indigo-600/50 border border-indigo-400/40 text-indigo-100 text-[10px] font-semibold cursor-pointer"
                            >
                              Usa questa versione
                            </button>
                          )}
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                {/* Qty & Zone Move */}
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-slate-400 mb-1">Quantità</label>
                <input
                  type="number"
                  aria-label="Quantità carta"
                  min={1}
                  max={999}
                  value={qty}
                  onChange={(e) => setQty(Math.max(1, Math.min(999, parseInt(e.target.value, 10) || 1)))}
                  className="w-full px-3 py-2 rounded-xl bg-slate-900 border border-slate-700 text-sm text-white"
                />
              </div>
              <div>
                <label className="block text-slate-400 mb-1">Zona Mazzo</label>
                <select
                  aria-label="Zona del mazzo"
                  value={destZone}
                  onChange={(e) => setDestZone(e.target.value as typeof destZone)}
                  className="w-full px-3 py-2 rounded-xl bg-slate-900 border border-slate-700 text-white"
                >
                  <option value="mainboard">Mainboard</option>
                  <option value="sideboard">Sideboard</option>
                  <option value="maybeboard">Maybeboard</option>
                  {FORMAT_RULES[deck.format]?.requiresCommander && (
                    <option value="commander">👑 Imposta come Comandante</option>
                  )}
                  {(deck.format === 'Commander' ||
                    deck.format === 'Duel Commander' ||
                    deck.format === 'Pauper Commander' ||
                    deck.format === 'Oathbreaker') && (
                    <option value="partner">
                      {deck.format === 'Oathbreaker'
                        ? '✨ Imposta come Signature Spell'
                        : '🤝 Imposta come Partner'}
                    </option>
                  )}
                </select>
              </div>
            </div>

            {destZone !== sourceZone && destZone !== 'commander' && destZone !== 'partner' && qty > 1 && (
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
                aria-label="Cambia Edizione o Artwork"
                value={
                  activeCard.scryfallId && printings.some((p) => p.id === activeCard.scryfallId)
                    ? activeCard.scryfallId
                    : '__keep__'
                }
                onChange={(e) => {
                  const val = e.target.value;
                  if (val === '__keep__') {
                    setFlipped(false);
                    setActiveCard({
                      ...activeCard,
                      scryfallId: card.scryfallId,
                      printedName: card.printedName,
                      setCode: card.setCode,
                      setName: card.setName,
                      collectorNumber: card.collectorNumber,
                      rarity: card.rarity,
                      oracleText: card.oracleText,
                      power: card.power,
                      toughness: card.toughness,
                      image: card.image,
                      imageBack: card.imageBack,
                      priceEur: card.priceEur,
                      priceUsd: card.priceUsd,
                      edhrecRank: card.edhrecRank,
                      reserved: card.reserved,
                      layout: card.layout,
                      producedMana: card.producedMana,
                      legalities: card.legalities,
                      cardmarketUrl: card.cardmarketUrl,
                      edhrecUrl: card.edhrecUrl,
                    });
                    return;
                  }
                  const chosen = printings.find((p) => p.id === val);
                  if (chosen) {
                    const nextPrice = extractScryfallPriceEur(chosen, Boolean(activeCard.foil), priceSettings);
                    const nextPriceUsd = extractScryfallPriceUsd(chosen, Boolean(activeCard.foil));
                    const nextOracle = extractScryfallOracleText(chosen);
                    setFlipped(false);
                    setActiveCard({
                      ...activeCard,
                      scryfallId: chosen.id,
                      printedName: chosen.printed_name || chosen.card_faces?.[0]?.printed_name || undefined,
                      setCode: chosen.set.toUpperCase(),
                      setName: chosen.set_name,
                      collectorNumber: chosen.collector_number,
                      rarity: chosen.rarity || activeCard.rarity,
                      oracleText: nextOracle || activeCard.oracleText,
                      power: chosen.power ?? chosen.card_faces?.[0]?.power ?? activeCard.power,
                      toughness: chosen.toughness ?? chosen.card_faces?.[0]?.toughness ?? activeCard.toughness,
                      image: sanitizeScryfallImageUrl(extractScryfallImage(chosen, 'normal')) || activeCard.image,
                      imageBack: sanitizeScryfallImageUrl(extractScryfallBackImage(chosen)),
                      priceEur: nextPrice > 0 ? nextPrice : activeCard.priceEur,
                      priceUsd: nextPriceUsd ?? activeCard.priceUsd,
                      edhrecRank: typeof chosen.edhrec_rank === 'number' ? chosen.edhrec_rank : activeCard.edhrecRank,
                      reserved: typeof chosen.reserved === 'boolean' ? chosen.reserved : activeCard.reserved,
                      legalities: chosen.legalities || activeCard.legalities,
                      cardmarketUrl: sanitizeCardmarketUrl(chosen.purchase_uris?.cardmarket) || activeCard.cardmarketUrl,
                      edhrecUrl: sanitizeEdhrecUrl(chosen.related_uris?.edhrec) || activeCard.edhrecUrl,
                      layout: chosen.layout || activeCard.layout,
                      producedMana: Array.isArray(chosen.produced_mana) ? chosen.produced_mana : activeCard.producedMana,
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
                      {formatEur(extractScryfallPriceEur(p, Boolean(activeCard.foil), priceSettings))}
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
                    className="px-2 py-0.5 mobile-tablet:px-2.5 mobile-tablet:py-1.5 rounded bg-slate-800 hover:bg-slate-700 text-[10px] mobile-tablet:text-[11px] text-slate-300 cursor-pointer"
                  >
                    + {p}
                  </button>
                ))}
              </div>

              <div className="flex gap-1.5 pt-1">
                <input
                  type="text"
                  aria-label="Nome nuovo gruppo custom"
                  value={newGroupInput}
                  onChange={(e) => setNewGroupInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key !== 'Enter') return;
                    e.preventDefault();
                    const clean = newGroupInput.trim().slice(0, 60);
                    if (!clean) return;
                    const existingCanonical =
                      (deck.customGroups || []).find(
                        (g) => g.name.trim().toLowerCase() === clean.toLowerCase()
                      )?.name || clean;
                    const exists = selectedGroups.some(
                      (g) => g.trim().toLowerCase() === existingCanonical.toLowerCase()
                    );
                    if (!exists) {
                      setSelectedGroups((p) => [...p, existingCanonical]);
                    }
                    setNewGroupInput('');
                  }}
                  placeholder="Nuovo gruppo custom..."
                  className="flex-1 px-2.5 py-1.5 rounded-lg bg-slate-950 border border-slate-700 text-white"
                />
                <button
                  type="button"
                  onClick={() => {
                    const clean = newGroupInput.trim().slice(0, 60);
                    if (!clean) return;
                    const existingCanonical =
                      (deck.customGroups || []).find(
                        (g) => g.name.trim().toLowerCase() === clean.toLowerCase()
                      )?.name || clean;
                    const exists = selectedGroups.some(
                      (g) => g.trim().toLowerCase() === existingCanonical.toLowerCase()
                    );
                    if (!exists) {
                      setSelectedGroups((p) => [...p, existingCanonical]);
                    }
                    setNewGroupInput('');
                  }}
                  className="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 font-semibold cursor-pointer"
                >
                  Aggiungi
                </button>
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-800 av-modal-footer">
              <button
                type="button"
                disabled={saving}
                onClick={handleRemove}
                className="px-3 py-2 rounded-xl bg-rose-500/15 hover:bg-rose-500/25 border border-rose-500/35 text-rose-300 font-semibold flex items-center gap-1.5 cursor-pointer disabled:opacity-40"
              >
                <Trash2 className="w-3.5 h-3.5" /> Rimuovi dal Mazzo
              </button>

              <div className="flex gap-2">
                <button
                  type="button"
                  disabled={saving}
                  onClick={onClose}
                  className="px-4 py-2 rounded-xl bg-slate-800 text-slate-300 cursor-pointer disabled:opacity-40"
                >
                  Annulla
                </button>
                <button
                  type="button"
                  disabled={saving}
                  onClick={handleApply}
                  className="px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white font-semibold flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                >
                  {destZone === 'commander' || destZone === 'partner' ? (
                    <Crown className="w-3.5 h-3.5" />
                  ) : (
                    <Save className="w-3.5 h-3.5" />
                  )}
                  {saving ? 'Salvataggio...' : 'Applica'}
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
          disabled={saving || !hasNext}
          onClick={onNext}
          aria-label="Carta successiva"
          title="Carta successiva nel mazzo (→)"
          className="hidden lg:flex items-center justify-center w-11 h-11 rounded-full bg-slate-900/90 border border-slate-700 hover:border-indigo-400 hover:bg-indigo-600/30 disabled:opacity-25 disabled:cursor-not-allowed text-white shadow-xl transition shrink-0 cursor-pointer"
        >
          <ChevronRight className="w-6 h-6" />
        </button>
      )}
    </div>
  );
};

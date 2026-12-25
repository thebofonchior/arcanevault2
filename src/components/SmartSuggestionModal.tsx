import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import {
  ArrowRightLeft,
  BookOpen,
  Check,
  ChevronLeft,
  ChevronRight,
  ExternalLink,
  Library,
  Loader2,
  Maximize2,
  Minimize2,
  Package,
  Plus,
  RefreshCw,
  RotateCw,
  Scale,
  Scissors,
  Search,
  ShieldCheck,
  SlidersHorizontal,
  Trash2,
  X,
} from 'lucide-react';
import type { DeckCard, DeckRecord, DeckZone, PriceSettings } from '../types/mtg';
import { FORMAT_RULES, getMaxAllowedCopiesForCard } from '../lib/analytics';
import type { BalanceCategoryKey, DeckBalanceReport } from '../lib/deckBalance';
import {
  buildSwapTargetGroups,
  getDeckSlotStatus,
  getDefaultSwapTarget,
  type SmartCardSuggestion,
} from '../lib/deckSuggestions';
import {
  EXTENDED_ROLE_LABELS,
  RARITY_LABELS,
  buildCardmarketSearchUrl,
  buildEdhrecUrl,
  formatEur,
  getCardImageUrl,
  handleCardImgError,
  isBasicLandName,
  sanitizeCardmarketUrl,
  sanitizeEdhrecUrl,
  sanitizeScryfallImageUrl,
} from '../lib/mtgUtils';
import {
  extractScryfallBackImage,
  extractScryfallImage,
  extractScryfallOracleText,
  extractScryfallPriceEur,
  fetchCardPrintings,
  type ScryfallCard,
} from '../lib/scryfall';
import { CardRulingsPanel } from './CardRulingsPanel';
import { ManaCost, OracleText } from './ManaSymbol';
import { useDeviceMode, useHorizontalTouchSwipe } from '../lib/useDeviceMode';

export type SuggestionModalTab = 'details' | 'swap' | 'rulings';

interface SmartSuggestionModalProps {
  suggestion: SmartCardSuggestion | null;
  initialTab?: SuggestionModalTab;
  openNonce?: number;
  deck: DeckRecord;
  balanceReport: DeckBalanceReport;
  activeRole: BalanceCategoryKey;
  priceSettings: PriceSettings;
  inDeckQty: number;
  inMaybeQty: number;
  mutatingDeck: boolean;
  rollingProposal: boolean;
  hasPrev: boolean;
  hasNext: boolean;
  positionLabel?: string;
  onPrev: () => void;
  onNext: () => void;
  onClose: () => void;
  onAddCard: (cardPayload: Omit<DeckCard, 'id'>, zone: DeckZone) => Promise<void>;
  onReplaceDeckCard: (
    cardPayload: Omit<DeckCard, 'id'>,
    targetMainboardCardId: string,
    cutDestination: 'maybeboard' | 'remove'
  ) => Promise<void>;
  onGenerateReplacementProposal: (suggestion: SmartCardSuggestion) => Promise<void>;
}

const LEGALITY_BADGE_MAP: Record<string, { label: string; cls: string }> = {
  legal: {
    label: 'Legale',
    cls: 'bg-emerald-500/15 border-emerald-500/35 text-emerald-200',
  },
  restricted: {
    label: 'Limitata (1x)',
    cls: 'bg-amber-500/15 border-amber-500/35 text-amber-200',
  },
  banned: {
    label: 'Bannata',
    cls: 'bg-rose-500/15 border-rose-500/35 text-rose-200',
  },
  not_legal: {
    label: 'Non legale',
    cls: 'bg-rose-500/15 border-rose-500/35 text-rose-200',
  },
};

export const SmartSuggestionModal: React.FC<SmartSuggestionModalProps> = ({
  suggestion,
  initialTab = 'details',
  openNonce = 0,
  deck,
  balanceReport,
  activeRole,
  priceSettings,
  inDeckQty,
  inMaybeQty,
  mutatingDeck,
  rollingProposal,
  hasPrev,
  hasNext,
  positionLabel,
  onPrev,
  onNext,
  onClose,
  onAddCard,
  onReplaceDeckCard,
  onGenerateReplacementProposal,
}) => {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const titleId = useId();
  const printReqIdRef = useRef(0);
  const defaultPayloadRef = useRef<Omit<DeckCard, 'id'> | null>(suggestion?.deckCardPayload ?? null);
  const busy = mutatingDeck || rollingProposal;
  const busyRef = useRef(busy);
  useEffect(() => {
    busyRef.current = busy;
  }, [busy]);

  const slotStatus = useMemo(() => getDeckSlotStatus(deck), [deck]);
  const [modalTab, setModalTab] = useState<SuggestionModalTab>(
    initialTab === 'swap' && !slotStatus.canOfferSwap ? 'details' : initialTab
  );
  const [activePayload, setActivePayload] = useState<Omit<DeckCard, 'id'> | null>(
    suggestion?.deckCardPayload ?? null
  );
  const [flipped, setFlipped] = useState(false);
  const [zoomed, setZoomed] = useState(false);
  const [printings, setPrintings] = useState<ScryfallCard[]>([]);
  const [loadingPrints, setLoadingPrints] = useState(false);
  const [rulingsCount, setRulingsCount] = useState<number | null>(null);

  // Swap picker state
  const [swapSearch, setSwapSearch] = useState('');
  const [selectedTargetId, setSelectedTargetId] = useState<string>('');
  const [cutDestination, setCutDestination] = useState<'maybeboard' | 'remove'>('maybeboard');
  const { isMobileOrTablet, isTouchDevice } = useDeviceMode();
  const swipeHandlers = useHorizontalTouchSwipe({
    enabled: isMobileOrTablet && !busy && !zoomed && (hasPrev || hasNext),
    onSwipeLeft: hasNext ? onNext : undefined,
    onSwipeRight: hasPrev ? onPrev : undefined,
  });

  const isOpen = Boolean(suggestion);

  // Sync native <dialog> showModal / close
  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (isOpen) {
      if (!dialog.open) {
        dialog.showModal();
      }
    } else if (dialog.open) {
      dialog.close();
    }
  }, [isOpen]);

  // Fallback for light-dismiss in browsers without `closedby="any"` (e.g. Safari)
  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog || !isOpen) return;
    if ('closedBy' in HTMLDialogElement.prototype) return;

    const isOutside = (e: PointerEvent) => {
      const r = dialog.getBoundingClientRect();
      return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
    };
    let pressedOutside = false;
    const onPointerDown = (e: PointerEvent) => {
      pressedOutside = isOutside(e);
    };
    const onPointerUp = (e: PointerEvent) => {
      if (pressedOutside && isOutside(e) && !busyRef.current) {
        dialog.close();
      }
      pressedOutside = false;
    };

    dialog.addEventListener('pointerdown', onPointerDown);
    dialog.addEventListener('pointerup', onPointerUp);
    return () => {
      dialog.removeEventListener('pointerdown', onPointerDown);
      dialog.removeEventListener('pointerup', onPointerUp);
    };
  }, [isOpen]);

  // Set initial tab only when caller explicitly opens the modal (not while browsing/rolling inside it)
  useEffect(() => {
    if (suggestion) {
      setModalTab(initialTab === 'swap' && !slotStatus.canOfferSwap ? 'details' : initialTab);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openNonce]);

  // If the deck drops below its format target (e.g. < 100 in Commander), exit the hidden swap tab
  useEffect(() => {
    if (!slotStatus.canOfferSwap && modalTab === 'swap') {
      setModalTab('details');
    }
  }, [slotStatus.canOfferSwap, modalTab]);

  // Reset card-specific view state and fetch Scryfall printings (also enriching missing oracle/back face)
  useEffect(() => {
    if (!suggestion) {
      printReqIdRef.current++;
      setActivePayload(null);
      setPrintings([]);
      setZoomed(false);
      return;
    }

    const reqId = ++printReqIdRef.current;
    setActivePayload(suggestion.deckCardPayload);
    defaultPayloadRef.current = suggestion.deckCardPayload;
    setFlipped(false);
    setZoomed(false);
    setRulingsCount(null);
    setPrintings([]);
    setSwapSearch('');
    setCutDestination('maybeboard');

    let alive = true;
    const controller = new AbortController();
    setLoadingPrints(true);
    fetchCardPrintings(suggestion.name, controller.signal)
      .then((list) => {
        if (!alive || controller.signal.aborted || printReqIdRef.current !== reqId) return;
        setPrintings(list);
        if (list.length > 0) {
          const matched =
            (suggestion.deckCardPayload.scryfallId &&
              list.find((p) => p.id === suggestion.deckCardPayload.scryfallId)) ||
            list[0];
          if (matched) {
            const enrichedOracle = extractScryfallOracleText(matched);
            const enrichedBack = extractScryfallBackImage(matched);
            setActivePayload((prev) => {
              if (!prev) return prev;
              const enriched = {
                ...prev,
                oracleText: prev.oracleText || enrichedOracle || undefined,
                imageBack: prev.imageBack || sanitizeScryfallImageUrl(enrichedBack),
                typeLine: prev.typeLine || matched.type_line,
                manaCost: prev.manaCost || matched.mana_cost || matched.card_faces?.[0]?.mana_cost,
                setName: prev.setName || matched.set_name,
                rarity: prev.rarity || matched.rarity,
                legalities: prev.legalities || matched.legalities,
                cardmarketUrl:
                  prev.cardmarketUrl || sanitizeCardmarketUrl(matched.purchase_uris?.cardmarket),
                edhrecUrl: prev.edhrecUrl || sanitizeEdhrecUrl(matched.related_uris?.edhrec),
              };
              defaultPayloadRef.current = enriched;
              return enriched;
            });
          }
        }
      })
      .catch(() => {
        if (alive && !controller.signal.aborted && printReqIdRef.current === reqId) setPrintings([]);
      })
      .finally(() => {
        if (alive && !controller.signal.aborted && printReqIdRef.current === reqId) setLoadingPrints(false);
      });

    return () => {
      alive = false;
      controller.abort();
    };
  }, [suggestion?.id]);

  // ArrowLeft / ArrowRight keyboard navigation while modal is open (Esc is handled natively by <dialog>)
  useEffect(() => {
    if (!isOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (busy) return;
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      if (e.key === 'ArrowLeft' && hasPrev) {
        e.preventDefault();
        onPrev();
      } else if (e.key === 'ArrowRight' && hasNext) {
        e.preventDefault();
        onNext();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [isOpen, busy, hasPrev, hasNext, onPrev, onNext]);

  // Build categorized Mainboard candidates for the Swap tab (shared logic with DeckBalanceTab)
  const swapGroups = useMemo(() => {
    if (!activePayload) {
      return { cuts: [], sameRole: [], others: [], all: [] as DeckCard[] };
    }
    return buildSwapTargetGroups(deck, balanceReport, activeRole, activePayload.name, swapSearch);
  }, [activePayload, deck, balanceReport, activeRole, swapSearch]);

  const defaultSwapTarget = useMemo(
    () =>
      activePayload && slotStatus.canOfferSwap
        ? getDefaultSwapTarget(deck, balanceReport, activeRole, activePayload.name)
        : null,
    [activePayload, slotStatus.canOfferSwap, deck, balanceReport, activeRole]
  );

  // Keep a sensible default target selected in the Swap tab
  useEffect(() => {
    if (!isOpen) return;
    if (selectedTargetId && swapGroups.all.some((c) => c.id === selectedTargetId)) return;
    if (swapGroups.all.length > 0) {
      setSelectedTargetId(swapGroups.all[0].id);
    } else {
      setSelectedTargetId('');
    }
  }, [isOpen, selectedTargetId, swapGroups.all]);

  const selectedTargetCard = useMemo(
    () => deck.mainboard.find((c) => c.id === selectedTargetId) || null,
    [deck.mainboard, selectedTargetId]
  );

  const formatRule = FORMAT_RULES[deck.format] || FORMAT_RULES.Casual;
  const formatLegalityKey = formatRule.scryfallKey;
  const legalityStatus =
    formatLegalityKey && activePayload?.legalities
      ? activePayload.legalities[formatLegalityKey]
      : undefined;
  const legalityBadge = legalityStatus ? LEGALITY_BADGE_MAP[legalityStatus] : null;

  const rarInfo = RARITY_LABELS[(activePayload?.rarity || '').toLowerCase()];
  const maxAllowedCopies = activePayload
    ? getMaxAllowedCopiesForCard(activePayload, deck.format)
    : formatRule.maxCopies;
  const isMaxedInDeck = Boolean(
    activePayload && !isBasicLandName(activePayload.name) && inDeckQty >= maxAllowedCopies
  );
  const safeImageBack = sanitizeScryfallImageUrl(activePayload?.imageBack);
  const shownImg = activePayload
    ? flipped && safeImageBack
      ? safeImageBack
      : getCardImageUrl(activePayload)
    : '';

  const scryfallSearchUrl = activePayload
    ? `https://scryfall.com/search?q=%21%22${encodeURIComponent(
        activePayload.name.split('//')[0].trim().replace(/\\/g, '\\\\').replace(/"/g, '\\"')
      )}%22`
    : 'https://scryfall.com';

  const handleConfirmSwap = async () => {
    if (!activePayload || !selectedTargetCard || busy) return;
    await onReplaceDeckCard(activePayload, selectedTargetCard.id, cutDestination);
  };

  const handleDialogClose = () => {
    if (dialogRef.current) {
      dialogRef.current.returnValue = '';
    }
    if (isOpen) {
      onClose();
    }
  };

  const handleDialogCancel = (e: React.SyntheticEvent<HTMLDialogElement>) => {
    if (busy) {
      e.preventDefault();
    }
  };

  const renderTargetRow = (card: DeckCard, subtitle?: string) => {
    const selected = selectedTargetId === card.id;
    return (
      <button
        key={card.id}
        type="button"
        onClick={() => setSelectedTargetId(card.id)}
        className={`w-full p-2 rounded-xl border text-left transition flex items-center gap-2.5 cursor-pointer ${
          selected
            ? 'bg-amber-500/15 border-amber-400/60 ring-1 ring-amber-400/35'
            : 'bg-slate-900/75 border-slate-800 hover:border-slate-600'
        }`}
      >
        <img
          src={getCardImageUrl(card)}
          alt={card.name}
          onError={(e) => handleCardImgError(e, card.name, card.scryfallId)}
          loading="lazy"
          className="w-9 aspect-[5/7] rounded-md object-contain bg-slate-950 shrink-0"
        />
        <div className="min-w-0 flex-1 space-y-0.5">
          <div className="flex items-center justify-between gap-2">
            <span className="font-semibold text-xs text-white truncate">
              {card.qty > 1 && <span className="text-indigo-300 font-mono mr-1">{card.qty}x</span>}
              {card.name}
            </span>
            <ManaCost cost={card.manaCost} size="xs" />
          </div>
          <div className="text-[10px] text-slate-400 truncate">
            {card.typeLine || 'Carta Mainboard'}
            {card.priceEur ? ` • ${formatEur(card.priceEur)}` : ''}
          </div>
          {subtitle && <div className="text-[10px] text-rose-200/90 truncate">{subtitle}</div>}
        </div>
        <div
          className={`w-5 h-5 rounded-full border flex items-center justify-center shrink-0 ${
            selected
              ? 'bg-amber-500 border-amber-300 text-slate-950'
              : 'border-slate-700 text-transparent'
          }`}
        >
          <Check className="w-3 h-3" />
        </div>
      </button>
    );
  };

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby={titleId}
      onClose={handleDialogClose}
      onCancel={handleDialogCancel}
      {...swipeHandlers}
      {...({ closedby: 'any' } as Record<string, string>)}
      className="vault-modal vault-panel"
    >
      {suggestion && activePayload && (
        <>
          {/* Header */}
          <div className="flex items-center justify-between px-5 py-3.5 phone:px-4 phone:py-3 border-b border-slate-800 gap-3 shrink-0">
            <div className="min-w-0 space-y-0.5">
              <div className="flex items-center gap-2 flex-wrap">
                <h2 id={titleId} className="font-display text-lg phone:text-base font-bold text-white truncate">
                  {activePayload.printedName || activePayload.name}
                </h2>
                <ManaCost cost={activePayload.manaCost} />
                {rarInfo && (
                  <span
                    className={`px-2 py-0.5 rounded-full border text-[10px] font-bold ${rarInfo.bg} ${rarInfo.color}`}
                  >
                    {rarInfo.label}
                  </span>
                )}
                {suggestion.source === 'vault' || suggestion.ownedQty > 0 ? (
                  <span className="px-2 py-0.5 rounded-full bg-emerald-500/20 border border-emerald-500/40 text-emerald-200 text-[10px] font-bold inline-flex items-center gap-1">
                    <Package className="w-3 h-3" /> Vault {suggestion.ownedQty}x
                  </span>
                ) : (
                  <span className="px-2 py-0.5 rounded-full bg-indigo-500/20 border border-indigo-400/35 text-indigo-200 text-[10px] font-bold inline-flex items-center gap-1">
                    <Library className="w-3 h-3" /> Scryfall
                  </span>
                )}
                {inMaybeQty > 0 && (
                  <span className="px-2 py-0.5 rounded-full bg-amber-500/15 border border-amber-500/35 text-amber-200 text-[10px] font-bold">
                    ✓ In Maybe ({inMaybeQty}x)
                  </span>
                )}
              </div>
              <p className="text-xs text-slate-400 truncate">
                {activePayload.printedName && activePayload.printedName !== activePayload.name
                  ? `${activePayload.name} • `
                  : ''}
                {activePayload.typeLine || 'Magic: The Gathering'}
                {activePayload.setCode ? ` • ${activePayload.setCode}` : ''}
                {activePayload.collectorNumber ? ` #${activePayload.collectorNumber}` : ''}
              </p>
            </div>

            <div className="flex items-center gap-1.5 shrink-0">
              {(hasPrev || hasNext || positionLabel) && (
                <div className="flex items-center gap-1 mr-1 px-1.5 py-1 rounded-xl bg-slate-900/90 border border-slate-800">
                  <button
                    type="button"
                    disabled={busy || !hasPrev}
                    onClick={onPrev}
                    aria-label="Proposta precedente"
                    title="Proposta precedente (←)"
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
                    disabled={busy || !hasNext}
                    onClick={onNext}
                    aria-label="Proposta successiva"
                    title="Proposta successiva (→)"
                    className="p-1 mobile-tablet:p-2 rounded-lg hover:bg-white/10 disabled:opacity-30 disabled:cursor-not-allowed text-slate-200 cursor-pointer"
                  >
                    <ChevronRight className="w-4 h-4" />
                  </button>
                </div>
              )}

              <button
                type="button"
                disabled={busy}
                aria-label="Chiudi"
                onClick={() => dialogRef.current?.close()}
                className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-white/10 cursor-pointer disabled:opacity-40 av-modal-close shrink-0"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
          </div>

          {/* Body */}
          {zoomed ? (
            <div className="p-5 phone:p-4 overflow-y-auto flex flex-col items-center gap-3">
              <button
                type="button"
                onClick={() => setZoomed(false)}
                aria-label={`Riduci anteprima ${activePayload.name}`}
                title="Clicca per tornare ai dettagli"
                className="relative w-full max-w-[430px] flex justify-center rounded-2xl cursor-zoom-out focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-400"
              >
                <img
                  key={shownImg}
                  src={shownImg}
                  alt={activePayload.name}
                  onError={(e) => handleCardImgError(e, activePayload.name, activePayload.scryfallId)}
                  className="w-full max-h-[70vh] mobile-tablet:max-h-[70dvh] aspect-[5/7] object-contain rounded-2xl shadow-2xl bg-slate-950"
                />
              </button>
              <div className="flex flex-wrap items-center justify-center gap-2">
                {safeImageBack && (
                  <button
                    type="button"
                    onClick={() => setFlipped((f) => !f)}
                    className="px-3.5 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-xs text-slate-100 font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    <RotateCw className="w-3.5 h-3.5" /> Gira Carta (MDFC)
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setZoomed(false)}
                  className="px-3.5 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-xs text-white font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <Minimize2 className="w-3.5 h-3.5" /> Torna ai Dettagli
                </button>
              </div>
            </div>
          ) : (
            <div className="p-5 phone:p-4 overflow-y-auto grid grid-cols-1 md:grid-cols-[270px_1fr] gap-6 phone:gap-4">
              {/* Left Column: Complete Card Image + Price + Links */}
              <div className={`flex flex-col items-center gap-2.5 ${modalTab === 'swap' ? 'phone:order-2' : ''}`}>
                <div className="relative w-full max-w-[270px] phone:max-w-[155px] group">
                  <button
                    type="button"
                    onClick={() => setZoomed(true)}
                    aria-label={`Ingrandisci ${activePayload.name}`}
                    title="Clicca per ingrandire la carta a schermo pieno"
                    className="w-full block rounded-xl overflow-hidden bg-slate-950 cursor-zoom-in focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-400"
                  >
                    <img
                      key={shownImg}
                      src={shownImg}
                      alt={activePayload.name}
                      onError={(e) =>
                        handleCardImgError(e, activePayload.name, activePayload.scryfallId)
                      }
                      className="w-full aspect-[5/7] object-contain rounded-xl shadow-2xl group-hover:scale-[1.01] transition"
                    />
                  </button>
                  <button
                    type="button"
                    onClick={() => setZoomed(true)}
                    aria-label="Ingrandisci carta"
                    title="Ingrandisci carta"
                    className="absolute bottom-2 right-2 p-1.5 rounded-lg bg-slate-950/85 hover:bg-indigo-600 border border-white/15 text-slate-100 shadow cursor-pointer"
                  >
                    <Maximize2 className="w-3.5 h-3.5" />
                  </button>
                </div>

                {safeImageBack && (
                  <button
                    type="button"
                    onClick={() => setFlipped((f) => !f)}
                    className="w-full py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs text-slate-200 font-medium flex items-center justify-center gap-1.5 cursor-pointer"
                  >
                    <RotateCw className="w-3.5 h-3.5" /> Gira Carta (MDFC)
                  </button>
                )}

                {/* Card Quick Info Box */}
                <div className="w-full p-2.5 rounded-xl bg-slate-900/90 border border-slate-800 text-xs space-y-1.5">
                  <div className="flex items-center justify-between">
                    <span className="text-slate-400">Quotazione:</span>
                    <span className="font-mono font-bold text-emerald-300">
                      {formatEur(activePayload.priceEur)}
                    </span>
                  </div>
                  <div className="flex items-center justify-between text-[11px]">
                    <span className="text-slate-400">Nel tuo Vault:</span>
                    <span className={suggestion.ownedQty > 0 ? 'text-emerald-300 font-semibold' : 'text-slate-500'}>
                      {suggestion.ownedQty > 0 ? `✓ ${suggestion.ownedQty}x` : '0x'}
                    </span>
                  </div>
                  <div className="flex items-center justify-between text-[11px]">
                    <span className="text-slate-400">Nel mazzo:</span>
                    <span className="text-slate-200 font-mono">
                      {inDeckQty}x in lista{inMaybeQty > 0 ? ` • ${inMaybeQty}x Maybe` : ''}
                    </span>
                  </div>
                  <div className="flex items-center justify-between text-[11px]">
                    <span className="text-slate-400">Slot mazzo:</span>
                    <span
                      className={`font-mono ${
                        slotStatus.freeSlots > 0 ? 'text-emerald-300 font-semibold' : 'text-slate-300'
                      }`}
                    >
                      {slotStatus.currentCount}/{slotStatus.targetCount}
                      {slotStatus.freeSlots > 0
                        ? ` (${slotStatus.freeSlots} ${slotStatus.freeSlots === 1 ? 'libero' : 'liberi'})`
                        : ''}
                    </span>
                  </div>
                  {legalityBadge && (
                    <div className="flex items-center justify-between pt-1 border-t border-slate-800 text-[11px]">
                      <span className="text-slate-400">Formato ({deck.format}):</span>
                      <span
                        className={`px-1.5 py-0.5 rounded border text-[10px] font-bold inline-flex items-center gap-1 ${legalityBadge.cls}`}
                      >
                        <ShieldCheck className="w-3 h-3" /> {legalityBadge.label}
                      </span>
                    </div>
                  )}
                </div>

                {/* External Links */}
                <div className="grid grid-cols-3 gap-1.5 w-full">
                  <a
                    href={
                      sanitizeCardmarketUrl(activePayload.cardmarketUrl) ||
                      buildCardmarketSearchUrl(activePayload.name, activePayload.setName)
                    }
                    target="_blank"
                    rel="noopener noreferrer"
                    className="py-1.5 px-1.5 rounded-lg bg-blue-500/15 border border-blue-400/30 text-blue-200 text-[11px] font-medium hover:bg-blue-500/25 flex items-center justify-center gap-1"
                  >
                    CM <ExternalLink className="w-3 h-3" />
                  </a>
                  <a
                    href={
                      sanitizeEdhrecUrl(activePayload.edhrecUrl) ||
                      buildEdhrecUrl(activePayload.name)
                    }
                    target="_blank"
                    rel="noopener noreferrer"
                    className="py-1.5 px-1.5 rounded-lg bg-purple-500/15 border border-purple-400/30 text-purple-200 text-[11px] font-medium hover:bg-purple-500/25 flex items-center justify-center gap-1"
                  >
                    EDHREC <ExternalLink className="w-3 h-3" />
                  </a>
                  <a
                    href={scryfallSearchUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="py-1.5 px-1.5 rounded-lg bg-slate-800 border border-slate-700 text-slate-200 text-[11px] font-medium hover:bg-slate-700 flex items-center justify-center gap-1"
                  >
                    Scryfall <ExternalLink className="w-3 h-3" />
                  </a>
                </div>
              </div>

              {/* Right Column: Tabs (Dettagli & Azioni | Sostituisci nel Mazzo | Regole & Ruling) */}
              <div className="space-y-3.5 min-w-0">
                <div
                  className={`grid gap-1 p-1 rounded-xl bg-slate-900/90 border border-slate-800 ${
                    slotStatus.canOfferSwap ? 'grid-cols-3' : 'grid-cols-2'
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => setModalTab('details')}
                    className={`py-1.5 px-2 rounded-lg text-[11px] font-semibold flex items-center justify-center gap-1 transition cursor-pointer ${
                      modalTab === 'details'
                        ? 'bg-indigo-600 text-white shadow'
                        : 'text-slate-400 hover:text-slate-200 hover:bg-white/5'
                    }`}
                  >
                    <SlidersHorizontal className="w-3.5 h-3.5 shrink-0" />
                    <span className="truncate">Dettagli</span>
                  </button>
                  {slotStatus.canOfferSwap && (
                    <button
                      type="button"
                      onClick={() => setModalTab('swap')}
                      className={`py-1.5 px-2 rounded-lg text-[11px] font-semibold flex items-center justify-center gap-1 transition cursor-pointer ${
                        modalTab === 'swap'
                          ? 'bg-amber-500/25 border border-amber-400/40 text-amber-200 shadow'
                          : 'text-slate-400 hover:text-slate-200 hover:bg-white/5'
                      }`}
                    >
                      <ArrowRightLeft className="w-3.5 h-3.5 shrink-0" />
                      <span className="truncate">Sostituisci</span>
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => setModalTab('rulings')}
                    className={`py-1.5 px-2 rounded-lg text-[11px] font-semibold flex items-center justify-center gap-1 transition cursor-pointer ${
                      modalTab === 'rulings'
                        ? 'bg-sky-500/20 border border-sky-400/40 text-sky-200 shadow'
                        : 'text-slate-400 hover:text-slate-200 hover:bg-white/5'
                    }`}
                  >
                    <Scale className="w-3.5 h-3.5 shrink-0" />
                    <span className="truncate">Ruling</span>
                    {rulingsCount !== null && (
                      <span className="px-1.5 py-0.5 rounded-full bg-sky-500/25 text-sky-100 text-[10px] font-mono">
                        {rulingsCount}
                      </span>
                    )}
                  </button>
                </div>

                {modalTab === 'details' && (
                  <div className="space-y-3.5 text-xs">
                    {/* Reason & Strategic Roles */}
                    <div className="p-3 rounded-xl bg-indigo-500/10 border border-indigo-400/25 space-y-2">
                      <div className="text-indigo-200 font-semibold leading-snug">
                        {suggestion.reason}
                      </div>
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="px-2 py-0.5 rounded-md bg-slate-950/80 border border-slate-800 text-[10px] font-mono text-slate-300">
                          CMC {activePayload.cmc ?? suggestion.cmc}
                        </span>
                        {suggestion.roles.map((r) => {
                          const meta = EXTENDED_ROLE_LABELS[r];
                          return (
                            <span
                              key={r}
                              className="px-2 py-0.5 rounded-md bg-slate-950/80 border border-slate-700/80 text-[10px] font-semibold text-slate-200"
                            >
                              {meta.icon} {meta.label}
                            </span>
                          );
                        })}
                      </div>
                    </div>

                    {/* Full Oracle Text */}
                    <div className="p-3 rounded-xl bg-slate-900/90 border border-slate-800 space-y-1.5">
                      <div className="text-[10px] font-bold uppercase tracking-wider text-slate-400 flex items-center gap-1.5">
                        <BookOpen className="w-3.5 h-3.5 text-indigo-300" /> Testo Oracle Completo
                      </div>
                      {activePayload.oracleText ? (
                        <div className="max-h-40 overflow-y-auto pr-1 text-slate-200 av-untrap-scroll">
                          <OracleText text={activePayload.oracleText} size="xs" />
                        </div>
                      ) : loadingPrints ? (
                        <div className="text-[11px] text-slate-400 flex items-center gap-1.5 py-1">
                          <Loader2 className="w-3.5 h-3.5 animate-spin text-indigo-400" />
                          Caricamento testo completo da Scryfall...
                        </div>
                      ) : (
                        <p className="text-[11px] text-slate-500 italic">
                          Nessun testo Oracle disponibile per questa carta.
                        </p>
                      )}
                    </div>

                    {/* Edition / Artwork Switcher */}
                    <div>
                      <label className="block text-[11px] text-slate-400 mb-1">
                        Edizione / Stampa{' '}
                        {loadingPrints ? '(caricamento Scryfall...)' : `(${printings.length})`}
                      </label>
                      <select
                        value={
                          activePayload.scryfallId &&
                          printings.some((p) => p.id === activePayload.scryfallId)
                            ? activePayload.scryfallId
                            : '__default__'
                        }
                        onChange={(e) => {
                          const val = e.target.value;
                          if (val === '__default__') {
                            setFlipped(false);
                            setActivePayload(defaultPayloadRef.current || suggestion.deckCardPayload);
                            return;
                          }
                          const chosen = printings.find((p) => p.id === val);
                          if (chosen) {
                            const nextPrice = extractScryfallPriceEur(
                              chosen,
                              Boolean(activePayload.foil),
                              priceSettings
                            );
                            setFlipped(false);
                            setActivePayload({
                              ...activePayload,
                              scryfallId: chosen.id,
                              printedName: chosen.printed_name || undefined,
                              setCode: chosen.set.toUpperCase(),
                              setName: chosen.set_name,
                              collectorNumber: chosen.collector_number,
                              rarity: chosen.rarity || activePayload.rarity,
                              image:
                                sanitizeScryfallImageUrl(extractScryfallImage(chosen, 'normal')) ||
                                activePayload.image,
                              imageBack: sanitizeScryfallImageUrl(extractScryfallBackImage(chosen)),
                              oracleText:
                                extractScryfallOracleText(chosen) || activePayload.oracleText,
                              priceEur: nextPrice > 0 ? nextPrice : activePayload.priceEur,
                              legalities: chosen.legalities || activePayload.legalities,
                              cardmarketUrl:
                                sanitizeCardmarketUrl(chosen.purchase_uris?.cardmarket) ||
                                activePayload.cardmarketUrl,
                              edhrecUrl:
                                sanitizeEdhrecUrl(chosen.related_uris?.edhrec) ||
                                activePayload.edhrecUrl,
                              layout: chosen.layout || activePayload.layout,
                              producedMana: Array.isArray(chosen.produced_mana)
                                ? chosen.produced_mana
                                : activePayload.producedMana,
                            });
                          }
                        }}
                        className="w-full px-3 py-2 rounded-xl bg-slate-900 border border-slate-700 text-xs text-white"
                      >
                        <option value="__default__">
                          Predefinita ([{suggestion.deckCardPayload.setCode || '???'}] —{' '}
                          {formatEur(suggestion.deckCardPayload.priceEur)})
                        </option>
                        {printings.map((p) => {
                          const yr = p.released_at ? p.released_at.slice(0, 4) : '';
                          return (
                            <option key={p.id} value={p.id}>
                              [{p.set.toUpperCase()} #{p.collector_number}
                              {yr ? `, ${yr}` : ''}] {p.set_name} —{' '}
                              {formatEur(
                                extractScryfallPriceEur(
                                  p,
                                  Boolean(activePayload.foil),
                                  priceSettings
                                )
                              )}
                            </option>
                          );
                        })}
                      </select>
                    </div>

                    {/* Action Grid */}
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-2 border-t border-slate-800">
                      <button
                        type="button"
                        autoFocus={!isTouchDevice}
                        disabled={busy || isMaxedInDeck}
                        onClick={() => onAddCard(activePayload, 'mainboard')}
                        className={`py-2.5 px-3 rounded-xl bg-indigo-600 hover:bg-indigo-500 disabled:opacity-45 text-white font-semibold flex items-center justify-center gap-1.5 shadow cursor-pointer ${
                          !slotStatus.canOfferSwap ? 'sm:col-span-2' : ''
                        }`}
                      >
                        <Plus className="w-4 h-4" />{' '}
                        {isMaxedInDeck ? 'Già al limite nel mazzo' : 'Aggiungi al mazzo (Mainboard)'}
                      </button>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => onAddCard(activePayload, 'maybeboard')}
                        className="py-2.5 px-3 rounded-xl bg-slate-800 hover:bg-slate-700 disabled:opacity-45 text-slate-100 font-semibold flex items-center justify-center gap-1.5 cursor-pointer"
                      >
                        <Plus className="w-4 h-4 text-slate-400" /> Aggiungi in Maybeboard
                      </button>
                      {slotStatus.canOfferSwap && (
                        <button
                          type="button"
                          disabled={busy || deck.mainboard.length === 0}
                          onClick={() => setModalTab('swap')}
                          title={
                            defaultSwapTarget
                              ? `Scegli quale carta sostituire (consigliata: ${defaultSwapTarget.card.name})`
                              : 'Scegli quale carta sostituire nel Mainboard'
                          }
                          className="py-2 px-3 rounded-xl bg-amber-500/15 hover:bg-amber-500/25 border border-amber-400/40 disabled:opacity-45 text-amber-200 font-semibold flex flex-col items-center justify-center gap-0.5 cursor-pointer min-w-0"
                        >
                          <span className="inline-flex items-center gap-1.5">
                            <ArrowRightLeft className="w-4 h-4 shrink-0" /> Sostituisci nel Mazzo
                          </span>
                          {defaultSwapTarget && (
                            <span className="text-[10px] font-normal text-amber-100/85 truncate max-w-full">
                              {defaultSwapTarget.source === 'cut' ? 'Consigliata: ' : 'Es. '}
                              <strong className="text-white">{defaultSwapTarget.card.name}</strong>
                            </span>
                          )}
                        </button>
                      )}
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => onGenerateReplacementProposal(suggestion)}
                        className="py-2.5 px-3 rounded-xl bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-400/35 disabled:opacity-45 text-emerald-200 font-semibold flex items-center justify-center gap-1.5 cursor-pointer"
                      >
                        {rollingProposal ? (
                          <Loader2 className="w-4 h-4 animate-spin" />
                        ) : (
                          <RefreshCw className="w-4 h-4" />
                        )}
                        Genera nuova proposta
                      </button>
                    </div>
                  </div>
                )}

                {modalTab === 'swap' && slotStatus.canOfferSwap && (
                  <div className="space-y-3 text-xs">
                    {/* Swap Preview Header */}
                    <div className="p-3 rounded-xl bg-slate-900/90 border border-amber-500/30 space-y-2">
                      <div className="flex items-center justify-between gap-2 text-[11px]">
                        <span className="font-bold text-emerald-300 truncate">
                          + Entra: {activePayload.name}
                        </span>
                        <span className="font-mono text-emerald-300 shrink-0">
                          {formatEur(activePayload.priceEur)}
                        </span>
                      </div>
                      <div className="flex items-center justify-between gap-2 text-[11px]">
                        <span className="font-bold text-rose-300 truncate">
                          − Esce: {selectedTargetCard ? selectedTargetCard.name : 'Seleziona una carta dal Mainboard'}
                        </span>
                        {selectedTargetCard && (
                          <span className="font-mono text-slate-400 shrink-0">
                            {formatEur(selectedTargetCard.priceEur)}
                          </span>
                        )}
                      </div>
                      <p className="text-[10px] text-slate-400">
                        Pre-selezionata la prima carta suggerita; clicca qualsiasi carta qui sotto per cambiare il taglio.
                      </p>

                      <div className="flex flex-wrap items-center gap-2 pt-1.5 border-t border-slate-800 text-[11px]">
                        <span className="text-slate-400">Carta sostituita:</span>
                        <button
                          type="button"
                          onClick={() => setCutDestination('maybeboard')}
                          className={`px-2.5 py-1 rounded-lg border font-semibold cursor-pointer ${
                            cutDestination === 'maybeboard'
                              ? 'bg-indigo-600/30 border-indigo-400 text-indigo-100'
                              : 'bg-slate-950 border-slate-800 text-slate-400 hover:text-slate-200'
                          }`}
                        >
                          → Sposta in Maybeboard
                        </button>
                        <button
                          type="button"
                          onClick={() => setCutDestination('remove')}
                          className={`px-2.5 py-1 rounded-lg border font-semibold inline-flex items-center gap-1 cursor-pointer ${
                            cutDestination === 'remove'
                              ? 'bg-rose-500/20 border-rose-400/50 text-rose-200'
                              : 'bg-slate-950 border-slate-800 text-slate-400 hover:text-slate-200'
                          }`}
                        >
                          <Trash2 className="w-3 h-3" /> Rimuovi dal Mazzo
                        </button>
                      </div>
                    </div>

                    {deck.mainboard.length === 0 ? (
                      <div className="p-4 rounded-xl bg-slate-900/70 border border-slate-800 text-center text-slate-400">
                        Il Mainboard è vuoto: aggiungi prima delle carte oppure usa &quot;Aggiungi in Mainboard&quot;.
                      </div>
                    ) : (
                      <>
                        {/* Search bar across Mainboard */}
                        <div className="relative">
                          <Search className="w-3.5 h-3.5 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                          <input
                            type="search"
                            value={swapSearch}
                            onChange={(e) => setSwapSearch(e.target.value)}
                            placeholder="Cerca la carta del Mainboard da sostituire..."
                            className="w-full pl-8 pr-3 py-2 rounded-xl bg-slate-900 border border-slate-700 text-xs text-white placeholder:text-slate-500"
                          />
                        </div>

                        {/* Categorized Mainboard Picker */}
                        <div className="max-h-[260px] phone:max-h-[42dvh] overflow-y-auto pr-1 space-y-3">
                          {swapGroups.cuts.length > 0 && (
                            <div className="space-y-1.5">
                              <div className="text-[10px] font-bold uppercase tracking-wider text-rose-300 flex items-center gap-1">
                                <Scissors className="w-3 h-3" /> Candidati al Taglio Consigliati ({swapGroups.cuts.length})
                              </div>
                              <div className="space-y-1.5">
                                {swapGroups.cuts.map(({ card, reasons }) =>
                                  renderTargetRow(card, reasons.join(' • '))
                                )}
                              </div>
                            </div>
                          )}

                          {swapGroups.sameRole.length > 0 && (
                            <div className="space-y-1.5">
                              <div className="text-[10px] font-bold uppercase tracking-wider text-indigo-300">
                                🎯 Stesso Ruolo nel Mainboard ({swapGroups.sameRole.length})
                              </div>
                              <div className="space-y-1.5">
                                {swapGroups.sameRole.map((card) => renderTargetRow(card))}
                              </div>
                            </div>
                          )}

                          {swapGroups.others.length > 0 && (
                            <div className="space-y-1.5">
                              <div className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
                                📋 Altre Carte nel Mainboard ({swapGroups.others.length})
                              </div>
                              <div className="space-y-1.5">
                                {swapGroups.others.map((card) => renderTargetRow(card))}
                              </div>
                            </div>
                          )}

                          {swapGroups.all.length === 0 && (
                            <div className="p-4 rounded-xl bg-slate-900/70 border border-slate-800 text-center text-slate-400">
                              Nessuna carta nel Mainboard corrisponde alla ricerca.
                            </div>
                          )}
                        </div>
                      </>
                    )}

                    {/* Confirm / Secondary Action Bar */}
                    <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-800 av-modal-footer">
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => onGenerateReplacementProposal(suggestion)}
                        className="px-3 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 disabled:opacity-45 text-emerald-200 font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                      >
                        {rollingProposal ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        ) : (
                          <RefreshCw className="w-3.5 h-3.5" />
                        )}
                        Altra proposta
                      </button>
                      <button
                        type="button"
                        disabled={busy || !selectedTargetCard}
                        onClick={handleConfirmSwap}
                        className="px-4 py-2 rounded-xl bg-amber-500 hover:bg-amber-400 disabled:opacity-45 text-slate-950 font-bold inline-flex items-center gap-1.5 shadow cursor-pointer"
                      >
                        {mutatingDeck ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        ) : (
                          <ArrowRightLeft className="w-3.5 h-3.5" />
                        )}
                        Conferma Sostituzione
                      </button>
                    </div>
                  </div>
                )}

                {modalTab === 'rulings' && (
                  <div className="space-y-3.5">
                    <CardRulingsPanel
                      scryfallId={activePayload.scryfallId}
                      cardName={activePayload.name}
                      oracleText={activePayload.oracleText}
                      active={modalTab === 'rulings'}
                      onCountLoaded={setRulingsCount}
                    />
                    <div className="flex justify-end pt-2 border-t border-slate-800">
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => dialogRef.current?.close()}
                        className="px-4 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-semibold cursor-pointer disabled:opacity-40"
                      >
                        Chiudi
                      </button>
                    </div>
                  </div>
                )}
              </div>
            </div>
          )}
        </>
      )}
    </dialog>
  );
};

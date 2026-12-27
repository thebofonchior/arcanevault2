import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  X,
  RotateCw,
  ExternalLink,
  Trash2,
  Save,
  Layers,
  PlusCircle,
  ArrowLeftRight,
  ChevronLeft,
  ChevronRight,
  Scale,
  SlidersHorizontal,
  Lock,
  AlertTriangle,
} from 'lucide-react';
import type { CardCondition, CardRecord, DeckCard, WishlistRecord } from '../types/mtg';
import {
  getCardLegalityIssues,
  getKnownGameChangersSet,
  getMaxAllowedCopiesForCard,
} from '../lib/analytics';
import { useVaultStore } from '../store/useVaultStore';
import { flattenFolderTreeOptions } from '../lib/folderTree';
import {
  CONDITION_OPTIONS,
  LANGUAGE_OPTIONS,
  PRESET_CARD_TAGS,
  RARITY_LABELS,
  buildCardmarketSearchUrl,
  buildEdhrecUrl,
  computePriceDelta,
  formatEur,
  getCardImageUrl,
  handleCardImgError,
  isNonEnglishVintagePricingMismatch,
  normalizeCardName,
  sanitizeDomainHttpsUrl,
  sanitizeScryfallImageUrl,
} from '../lib/mtgUtils';
import {
  computePriceFromSnapshot,
  extractPricesSnapshot,
  extractScryfallBackImage,
  extractScryfallCmc,
  extractScryfallColors,
  extractScryfallImage,
  extractScryfallManaCost,
  extractScryfallOracleText,
  extractScryfallPriceEur,
  fetchCardPrintings,
  sanitizePricesSnapshot,
  type ScryfallCard,
} from '../lib/scryfall';
import { ManaCost, OracleText } from './ManaSymbol';
import { CardRulingsPanel } from './CardRulingsPanel';
import { ConfirmModal } from './ConfirmModal';
import { useDeviceMode, useHorizontalTouchSwipe } from '../lib/useDeviceMode';
import { useModalFocusTrap } from '../lib/useModalFocusTrap';

interface CardDetailModalProps {
  card: CardRecord | null;
  wishlistItem?: WishlistRecord | null;
  onClose: () => void;
  onAddAnotherEdition?: (cardName: string) => void;
  onPrev?: () => void;
  onNext?: () => void;
  hasPrev?: boolean;
  hasNext?: boolean;
  positionLabel?: string;
}

export const CardDetailModal: React.FC<CardDetailModalProps> = ({
  card,
  wishlistItem = null,
  onClose,
  onAddAnotherEdition,
  onPrev,
  onNext,
  hasPrev = false,
  hasNext = false,
  positionLabel,
}) => {
  const albums = useVaultStore((s) => s.meta.albums);
  const albumTreeOptions = useMemo(() => flattenFolderTreeOptions(albums), [albums]);
  const wishlists = useVaultStore((s) => s.meta.wishlists);
  const decks = useVaultStore((s) => s.decks);
  const priceSettings = useVaultStore((s) => s.meta.priceSettings);
  const updateCard = useVaultStore((s) => s.updateCard);
  const deleteCards = useVaultStore((s) => s.deleteCards);
  const updateWishlistItem = useVaultStore((s) => s.updateWishlistItem);
  const deleteWishlistItem = useVaultStore((s) => s.deleteWishlistItem);
  const moveWishlistToCollection = useVaultStore((s) => s.moveWishlistToCollection);
  const moveCollectionCardToWishlist = useVaultStore((s) => s.moveCollectionCardToWishlist);
  const addCardToDeck = useVaultStore((s) => s.addCardToDeck);
  const addToast = useVaultStore((s) => s.addToast);

  const isWishlist = !card && Boolean(wishlistItem);
  const active = card || wishlistItem;
  const panelRef = useRef<HTMLDivElement | null>(null);
  const [confirmDel, setConfirmDel] = useState(false);
  const [busy, setBusy] = useState(false);
  useModalFocusTrap(Boolean(active), panelRef, {
    onEscape: () => {
      if (!busy && !confirmDel) onClose();
    },
  });

  const [flipped, setFlipped] = useState(false);
  const [qty, setQty] = useState(1);
  const [foil, setFoil] = useState(false);
  const [condition, setCondition] = useState<CardCondition>('NM');
  const [language, setLanguage] = useState('IT');
  const [containerId, setContainerId] = useState('');
  const [priceEur, setPriceEur] = useState('0');
  const [initialPrice, setInitialPrice] = useState('0');
  const [targetPriceEur, setTargetPriceEur] = useState('');
  const [priceLocked, setPriceLocked] = useState(false);
  const priceDirtyRef = useRef(false);
  const [tagsRaw, setTagsRaw] = useState('');
  const [notes, setNotes] = useState('');
  const [quickDeckId, setQuickDeckId] = useState('');

  const [printings, setPrintings] = useState<ScryfallCard[]>([]);
  const printingOptions = useMemo(
    () =>
      printings.map((p) => {
        const yr = p.released_at ? p.released_at.slice(0, 4) : '';
        return {
          id: p.id,
          label: `[${p.set.toUpperCase()} #${p.collector_number}${yr ? `, ${yr}` : ''}] ${p.set_name} — ${formatEur(extractScryfallPriceEur(p, foil, priceSettings))}`,
        };
      }),
    [printings, foil, priceSettings]
  );
  const [loadingPrints, setLoadingPrints] = useState(false);
  const [activeImage, setActiveImage] = useState<string | undefined>(undefined);
  const [activeImageBack, setActiveImageBack] = useState<string | undefined>(undefined);
  const [activeSet, setActiveSet] = useState('');
  const [activeSetName, setActiveSetName] = useState('');
  const [activeCollector, setActiveCollector] = useState('');
  const [activeRarity, setActiveRarity] = useState('');
  const [activeScryfallId, setActiveScryfallId] = useState<string | undefined>(undefined);
  const [activeSnap, setActiveSnap] = useState(active?.pricesSnapshot);
  const [activeCardmarketUrl, setActiveCardmarketUrl] = useState<string | undefined>(undefined);
  const [activeEdhrecUrl, setActiveEdhrecUrl] = useState<string | undefined>(undefined);
  const [activeLegalities, setActiveLegalities] = useState<Record<string, string> | undefined>(undefined);
  const [activeHydratedMeta, setActiveHydratedMeta] = useState<{
    typeLine?: string;
    manaCost?: string;
    cmc?: number;
    colors?: string[];
    colorIdentity?: string[];
    oracleText?: string;
    power?: string;
    toughness?: string;
    loyalty?: string;
    layout?: string;
  } | null>(null);
  const [modalTab, setModalTab] = useState<'edit' | 'rulings'>('edit');
  const [rulingsCount, setRulingsCount] = useState<number | null>(null);
  const { isMobileOrTablet } = useDeviceMode();
  const swipeHandlers = useHorizontalTouchSwipe({
    enabled: isMobileOrTablet && !busy && Boolean(onPrev || onNext),
    onSwipeLeft: hasNext ? onNext : undefined,
    onSwipeRight: hasPrev ? onPrev : undefined,
  });

  useEffect(() => {
    if (!active) {
      setModalTab('edit');
      return;
    }
    setModalTab('edit');
    setActiveHydratedMeta(null);
    setRulingsCount(null);
    setFlipped(false);
    setQty(active.qty || 1);
    setFoil(Boolean(active.foil));
    setCondition((active.condition as CardCondition) || 'NM');
    setLanguage(active.language || 'IT');
    const resolvedAlbumId =
      card && albums.some((a) => a.id === card.albumId)
        ? card.albumId
        : albums[0]?.id || 'album_main';
    const resolvedWishId =
      wishlistItem && wishlists.some((w) => w.id === wishlistItem.wishlistId)
        ? wishlistItem.wishlistId
        : wishlists[0]?.id || 'wish_main';
    setContainerId(card ? resolvedAlbumId : resolvedWishId);
    const safePrice = Number(active.priceEur) || 0;
    const safeInit =
      active.initialPrice !== undefined && Number.isFinite(Number(active.initialPrice))
        ? Math.max(0, Number(active.initialPrice))
        : safePrice;
    const safeTarget = Number(wishlistItem?.targetPriceEur) || 0;
    setPriceEur(safePrice.toFixed(2));
    setInitialPrice(safeInit.toFixed(2));
    setTargetPriceEur(safeTarget > 0 ? safeTarget.toFixed(2) : '');
    setPriceLocked(Boolean(active.priceLocked));
    priceDirtyRef.current = false;
    setTagsRaw((active.tags || []).join(', '));
    setNotes(active.notes || '');
    setActiveImage(active.image);
    setActiveImageBack(active.imageBack);
    setActiveSet(active.setCode || '???');
    setActiveSetName(active.setName || '');
    setActiveCollector(active.collectorNumber || '');
    setActiveRarity(active.rarity || '');
    setActiveScryfallId(active.scryfallId);
    setActiveSnap(sanitizePricesSnapshot(active.pricesSnapshot));
    setActiveCardmarketUrl(active.cardmarketUrl);
    setActiveEdhrecUrl(active.edhrecUrl);
    setActiveLegalities(active.legalities);
    setQuickDeckId(decks[0]?.id || '');

    // Auto-load all Scryfall printings on modal open with AbortController so rapid Prev/Next cancels stale calls
    let alive = true;
    const controller = new AbortController();
    setPrintings([]);
    setLoadingPrints(true);
    fetchCardPrintings(active.name, controller.signal)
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
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [card?.id, wishlistItem?.id]);

  // Keep quickDeckId synchronized when decks hydrate or change while the modal is open
  useEffect(() => {
    if (!decks.length) {
      setQuickDeckId('');
    } else if (!quickDeckId || !decks.some((d) => d.id === quickDeckId)) {
      setQuickDeckId(decks[0].id);
    }
  }, [decks, quickDeckId]);

  // Keyboard shortcuts: ArrowLeft / ArrowRight to browse cards (Escape is managed by useModalFocusTrap stack)
  useEffect(() => {
    if (!active) return;
    const onKey = (e: KeyboardEvent) => {
      if (confirmDel || busy) return;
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
  }, [active, confirmDel, busy, hasPrev, hasNext, onPrev, onNext]);

  // Deck usage across ALL 4 zones with exact copy counts, zones, and printing/version match comparison
  const activeCardName = active?.name || '';
  const usedInDecks = React.useMemo(() => {
    if (!activeCardName) return [];
    const target = normalizeCardName(activeCardName);
    const activeSetUp = (activeSet || '').trim().toUpperCase();
    const activeCnLow = (activeCollector || '').trim().toLowerCase().replace(/^0+(?=\d)/, '');
    const isSamePrinting = (dc: DeckCard): boolean => {
      if (activeScryfallId && dc.scryfallId && activeScryfallId === dc.scryfallId) {
        return Boolean(dc.foil) === Boolean(foil);
      }
      const dcSet = (dc.setCode || '').trim().toUpperCase();
      if (!activeSetUp || activeSetUp === '???' || !dcSet || dcSet !== activeSetUp) return false;
      const dcCn = (dc.collectorNumber || '').trim().toLowerCase().replace(/^0+(?=\d)/, '');
      if (activeCnLow && dcCn && activeCnLow !== dcCn) return false;
      return Boolean(dc.foil) === Boolean(foil);
    };
    return decks
      .map((d) => {
        let count = 0;
        let exactVersionMatch = false;
        const zones: string[] = [];
        const versions = new Set<string>();
        const inspectDc = (dc: DeckCard, zoneLabel: string, qtyOverride?: number) => {
          if (normalizeCardName(dc.name) !== target) return;
          count += qtyOverride ?? (dc.qty || 1);
          if (!zones.includes(zoneLabel)) zones.push(zoneLabel);
          if (isSamePrinting(dc)) exactVersionMatch = true;
          const vLabel = `${(dc.setCode || '???').toUpperCase()}${dc.collectorNumber ? ` #${dc.collectorNumber}` : ''}${dc.foil ? ' ✨' : ''}`;
          versions.add(vLabel);
        };
        if (d.commander) inspectDc(d.commander, 'Commander', 1);
        if (d.partnerCommander) inspectDc(d.partnerCommander, 'Partner', 1);
        for (const dc of d.mainboard || []) inspectDc(dc, 'Main');
        for (const dc of d.sideboard || []) inspectDc(dc, 'Side');
        for (const dc of d.maybeboard || []) inspectDc(dc, 'Maybe');
        return {
          id: d.id,
          name: d.name,
          format: d.format,
          count,
          zones,
          exactVersionMatch,
          versions: Array.from(versions),
        };
      })
      .filter((x) => x.count > 0);
  }, [decks, activeCardName, activeScryfallId, activeSet, activeCollector, foil]);

  const quickDeckCheck = React.useMemo(() => {
    if (!active || !quickDeckId) return null;
    const targetDeck = decks.find((d) => d.id === quickDeckId);
    if (!targetDeck) return null;
    const normTarget = normalizeCardName(active.name);
    let existingActiveCopies = 0;
    if (targetDeck.commander && normalizeCardName(targetDeck.commander.name) === normTarget) {
      existingActiveCopies += 1;
    }
    if (targetDeck.partnerCommander && normalizeCardName(targetDeck.partnerCommander.name) === normTarget) {
      existingActiveCopies += 1;
    }
    for (const zone of [targetDeck.mainboard || [], targetDeck.sideboard || []]) {
      for (const dc of zone) {
        if (normalizeCardName(dc.name) === normTarget) {
          existingActiveCopies += Math.max(1, Math.round(Number(dc.qty) || 1));
        }
      }
    }
    const candidateCard: DeckCard = {
      id: 'preview_quick_add',
      scryfallId: activeScryfallId,
      name: active.name,
      printedName: active.printedName,
      setCode: activeSet,
      setName: activeSetName,
      collectorNumber: activeCollector,
      rarity: activeRarity,
      typeLine: active.typeLine,
      manaCost: active.manaCost,
      cmc: active.cmc,
      colors: active.colors,
      colorIdentity: active.colorIdentity,
      oracleText: active.oracleText,
      image: activeImage,
      imageBack: activeImageBack,
      priceEur: Math.max(0, parseFloat(priceEur.replace(',', '.')) || 0),
      qty: existingActiveCopies + 1,
      foil,
      legalities: activeLegalities,
    };
    const maxAllowed = getMaxAllowedCopiesForCard(candidateCard, targetDeck.format);
    const issues = getCardLegalityIssues(candidateCard, targetDeck);
    const blockedByCopies = existingActiveCopies + 1 > maxAllowed || issues.tooManyCopies;
    const warnings: string[] = [];
    if (issues.banned) warnings.push(`bandita in ${targetDeck.format}`);
    else if (issues.notLegal) warnings.push(`non legale in ${targetDeck.format}`);
    if (issues.colorViolation) warnings.push('fuori identità di colore del Comandante');
    return {
      deck: targetDeck,
      existingActiveCopies,
      maxAllowed,
      blockedByCopies,
      warnings,
    };
  }, [
    active,
    quickDeckId,
    decks,
    activeScryfallId,
    activeSet,
    activeSetName,
    activeCollector,
    activeRarity,
    activeImage,
    activeImageBack,
    priceEur,
    foil,
    activeLegalities,
  ]);

  if (!active) return null;

  const handleToggleFoil = (nextFoil: boolean) => {
    setFoil(nextFoil);
    if (priceLocked) return;
    if (activeSnap) {
      const recalculated = computePriceFromSnapshot(activeSnap, nextFoil, priceSettings);
      if (recalculated > 0) {
        priceDirtyRef.current = true;
        setPriceEur(recalculated.toFixed(2));
      }
    } else if (activeScryfallId && printings.length) {
      const match = printings.find((p) => p.id === activeScryfallId);
      if (match) {
        const recalculated = extractScryfallPriceEur(match, nextFoil, priceSettings);
        if (recalculated > 0) {
          priceDirtyRef.current = true;
          setPriceEur(recalculated.toFixed(2));
        }
      }
    }
  };

  const togglePresetTag = (tag: string) => {
    const list = tagsRaw
      .split(',')
      .map((t) => t.trim())
      .filter(Boolean);
    const exists = list.some((t) => t.toLowerCase() === tag.toLowerCase());
    const next = exists ? list.filter((t) => t.toLowerCase() !== tag.toLowerCase()) : [...list, tag];
    setTagsRaw(next.join(', '));
  };

  const handleSave = async () => {
    if (busy) return;
    setBusy(true);
    try {
      const tags = Array.from(
        new Set(
          tagsRaw
            .split(',')
            .map((t) => t.trim().slice(0, 60))
            .filter(Boolean)
        )
      ).slice(0, 50);
      const safeQty = Math.max(1, Math.min(9999, Math.round(Number(qty) || 1)));
      const safeNotes = notes.slice(0, 2000);
      const parsedPrice = parseFloat(priceEur.replace(',', '.'));
      const formPriceNum =
        Number.isFinite(parsedPrice) && parsedPrice >= 0 ? Math.min(10_000_000, parsedPrice) : 0;
      const priceNum = priceDirtyRef.current ? formPriceNum : Number(active.priceEur) || formPriceNum;
      const parsedInit = parseFloat(initialPrice.replace(',', '.'));
      const initNum =
        Number.isFinite(parsedInit) && parsedInit >= 0 ? Math.min(10_000_000, parsedInit) : priceNum;
      const parsedTarget = parseFloat(targetPriceEur.replace(',', '.'));
      const targetNum =
        Number.isFinite(parsedTarget) && parsedTarget > 0
          ? Math.min(10_000_000, parsedTarget)
          : undefined;

      if (card) {
        await updateCard({
          ...card,
          ...(activeHydratedMeta || {}),
          qty: safeQty,
          foil,
          condition,
          language,
          albumId: containerId,
          priceEur: priceNum,
          initialPrice: initNum,
          priceLocked: priceLocked || undefined,
          pricesSnapshot: activeSnap,
          tags,
          notes: safeNotes,
          image: activeImage,
          imageBack: activeImageBack,
          setCode: activeSet,
          setName: activeSetName,
          collectorNumber: activeCollector,
          rarity: activeRarity,
          scryfallId: activeScryfallId,
          cardmarketUrl: activeCardmarketUrl,
          edhrecUrl: activeEdhrecUrl,
          legalities: activeLegalities,
        });
      } else if (wishlistItem) {
        await updateWishlistItem({
          ...wishlistItem,
          ...(activeHydratedMeta || {}),
          qty: safeQty,
          foil,
          condition,
          language,
          wishlistId: containerId,
          priceEur: priceNum,
          initialPrice: initNum,
          targetPriceEur: targetNum,
          priceLocked: priceLocked || undefined,
          pricesSnapshot: activeSnap,
          tags,
          notes: safeNotes,
          image: activeImage,
          imageBack: activeImageBack,
          setCode: activeSet,
          setName: activeSetName,
          collectorNumber: activeCollector,
          rarity: activeRarity,
          scryfallId: activeScryfallId,
          cardmarketUrl: activeCardmarketUrl,
          edhrecUrl: activeEdhrecUrl,
          legalities: activeLegalities,
        });
      }
      addToast(`"${active.name}" aggiornata!`, 'success');
      onClose();
    } catch (err) {
      addToast((err as Error).message || 'Errore salvataggio modifiche.', 'error');
    } finally {
      setBusy(false);
    }
  };

  const handleDeleteConfirmed = async () => {
    if (busy) return;
    setBusy(true);
    setConfirmDel(false);
    try {
      if (card) {
        await deleteCards([card.id]);
        addToast(`"${card.name}" rimossa dalla collezione`, 'info');
      } else if (wishlistItem) {
        await deleteWishlistItem(wishlistItem.id);
        addToast(`"${wishlistItem.name}" rimossa dalla wishlist`, 'info');
      }
      onClose();
    } catch (err) {
      addToast((err as Error).message || 'Errore eliminazione carta.', 'error');
    } finally {
      setBusy(false);
    }
  };

  const handleQuickAddToDeck = async () => {
    if (!quickDeckId || busy) return;
    if (quickDeckCheck?.blockedByCopies) {
      const { deck: targetDeck, existingActiveCopies, maxAllowed } = quickDeckCheck;
      const limitLabel =
        maxAllowed === 1 ? '1 copia (singleton/limitata)' : `${maxAllowed} copie`;
      addToast(
        `Impossibile aggiungere "${active.name}" a "${targetDeck.name}": limite ${targetDeck.format} raggiunto (${existingActiveCopies}/${limitLabel}).`,
        'warning'
      );
      return;
    }
    setBusy(true);
    try {
      await addCardToDeck(
        quickDeckId,
        {
          scryfallId: activeScryfallId,
          name: active.name,
          printedName: active.printedName,
          setCode: activeSet,
          setName: activeSetName,
          collectorNumber: activeCollector,
          rarity: activeRarity,
          typeLine: active.typeLine,
          manaCost: active.manaCost,
          cmc: active.cmc,
          colors: active.colors,
          colorIdentity: active.colorIdentity,
          oracleText: active.oracleText,
          image: activeImage,
          imageBack: activeImageBack,
          priceEur: Math.max(0, parseFloat(priceEur.replace(',', '.')) || 0),
          qty: 1,
          foil,
          legalities: activeLegalities,
        },
        'mainboard'
      );
      const dName = quickDeckCheck?.deck.name || decks.find((d) => d.id === quickDeckId)?.name || 'mazzo';
      if (quickDeckCheck && quickDeckCheck.warnings.length > 0) {
        addToast(
          `"${active.name}" aggiunta a "${dName}", attenzione: ${quickDeckCheck.warnings.join(' · ')}.`,
          'warning'
        );
      } else {
        addToast(`"${active.name}" aggiunta a "${dName}"!`, 'success');
      }
    } catch (err) {
      addToast((err as Error).message || 'Errore aggiunta carta al mazzo.', 'error');
    } finally {
      setBusy(false);
    }
  };

  const handleMoveBetweenContainers = async () => {
    if (busy) return;
    setBusy(true);
    try {
      if (card) await moveCollectionCardToWishlist(card.id);
      else if (wishlistItem) await moveWishlistToCollection(wishlistItem.id);
      onClose();
    } catch (err) {
      addToast((err as Error).message || 'Errore spostamento carta.', 'error');
    } finally {
      setBusy(false);
    }
  };

  const rawParsedPrice = parseFloat(priceEur.replace(',', '.'));
  const parsedPriceEur = Number.isFinite(rawParsedPrice) && rawParsedPrice >= 0 ? rawParsedPrice : 0;
  const rawParsedInit = parseFloat(initialPrice.replace(',', '.'));
  const parsedInitPrice = Number.isFinite(rawParsedInit) && rawParsedInit >= 0 ? rawParsedInit : 0;
  const delta = computePriceDelta(parsedPriceEur, parsedInitPrice, qty);
  const rarInfo = RARITY_LABELS[(activeRarity || '').toLowerCase()];
  const safeImageBack = sanitizeScryfallImageUrl(activeImageBack);
  const shownImg =
    flipped && safeImageBack
      ? safeImageBack
      : getCardImageUrl({
          name: active.name,
          image: activeImage,
          scryfallId: activeScryfallId,
          setCode: activeSet,
          collectorNumber: activeCollector,
        });

  return (
    <>
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-label={active.printedName || active.name}
        onClick={(e) => {
          if (e.target === e.currentTarget && isMobileOrTablet && !busy) onClose();
        }}
        className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-3 sm:p-4 gap-3 av-modal-backdrop"
      >
        {/* Desktop Floating Left Arrow */}
        {(onPrev || onNext) && (
          <button
            type="button"
            disabled={busy || !hasPrev}
            onClick={onPrev}
            aria-label="Carta precedente"
            title="Carta precedente (←)"
            className="hidden lg:flex items-center justify-center w-11 h-11 rounded-full bg-slate-900/90 border border-slate-700 hover:border-indigo-400 hover:bg-indigo-600/30 disabled:opacity-25 disabled:cursor-not-allowed text-white shadow-xl transition shrink-0 cursor-pointer"
          >
            <ChevronLeft className="w-6 h-6" />
          </button>
        )}

        <div
          {...swipeHandlers}
          className="vault-panel w-full max-w-3xl max-h-[92vh] rounded-2xl overflow-hidden flex flex-col av-modal-shell"
        >
          <div className="flex items-center justify-between px-5 py-4 phone:px-4 phone:py-3 border-b border-slate-800 gap-2 shrink-0">
            <div className="min-w-0 space-y-0.5">
              <div className="flex items-center gap-2 flex-wrap">
                <h2 className="font-display text-lg phone:text-base font-bold text-white truncate">
                  {active.printedName || active.name}
                </h2>
                <ManaCost cost={active.manaCost} />
                {rarInfo && (
                  <span className={`px-2 py-0.5 rounded-full border text-[10px] font-bold ${rarInfo.bg} ${rarInfo.color}`}>
                    {rarInfo.label}
                  </span>
                )}
                {getKnownGameChangersSet().has(normalizeCardName(active.name)) && (
                  <span
                    title="Game Changer ufficiale Commander (WotC)"
                    className="px-2 py-0.5 rounded-full bg-fuchsia-500/20 border border-fuchsia-400/45 text-fuchsia-200 text-[10px] font-bold"
                  >
                    ⚡ Game Changer
                  </span>
                )}
                {isWishlist && (
                  <span className="px-2 py-0.5 rounded-full bg-amber-500/20 border border-amber-500/40 text-amber-200 text-[10px] font-bold">
                    ⭐ Wishlist
                  </span>
                )}
              </div>
              <p className="text-xs text-slate-400 truncate">
                {active.typeLine || 'Magic: The Gathering'} • {activeSet}{' '}
                {activeCollector ? `#${activeCollector}` : ''}
              </p>
            </div>

            <div className="flex items-center gap-1.5 shrink-0">
              {(onPrev || onNext) && (
                <div className="flex items-center gap-1 mr-1 px-1.5 py-1 rounded-xl bg-slate-900/90 border border-slate-800">
                  <button
                    type="button"
                    disabled={busy || !hasPrev}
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
                    disabled={busy || !hasNext}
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
                disabled={busy}
                aria-label="Chiudi"
                onClick={onClose}
                className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-white/10 shrink-0 cursor-pointer disabled:opacity-40 av-modal-close"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
          </div>

          <div className="p-5 phone:p-4 overflow-y-auto grid grid-cols-1 md:grid-cols-[235px_1fr] gap-6 phone:gap-4">
            {/* Left Image Column */}
            <div className="flex flex-col items-center gap-2.5">
              <div className={`w-full max-w-[235px] phone:max-w-[155px] rounded-xl overflow-hidden ${foil ? 'foil-shimmer' : ''}`}>
                <img
                  key={shownImg}
                  src={shownImg}
                  alt={active.name}
                  onError={(e) => handleCardImgError(e, active.name, activeScryfallId)}
                  className="w-full aspect-[5/7] object-cover rounded-xl shadow-2xl"
                />
              </div>

              {safeImageBack && (
                <button
                  type="button"
                  onClick={() => setFlipped((f) => !f)}
                  className="w-full py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs text-slate-200 flex items-center justify-center gap-1.5 cursor-pointer"
                >
                  <RotateCw className="w-3.5 h-3.5" /> Gira Carta (MDFC)
                </button>
              )}

              {/* Price & Delta summary box */}
              <div className="w-full p-2.5 rounded-xl bg-slate-900/90 border border-slate-800 text-xs space-y-1">
                <div className="flex items-center justify-between">
                  <span className="text-slate-400">Quotazione:</span>
                  <span className="font-bold text-emerald-300">
                    {formatEur(parsedPriceEur)}
                  </span>
                </div>
                {delta.hasDelta && (
                  <div className="flex items-center justify-between text-[11px]">
                    <span className="text-slate-500">Var. ({qty}x):</span>
                    <span className={delta.diff >= 0 ? 'text-emerald-400 font-semibold' : 'text-rose-400 font-semibold'}>
                      {delta.diff >= 0 ? '+' : ''}
                      {formatEur(delta.diff)} ({delta.pct >= 0 ? '+' : ''}
                      {delta.pct.toFixed(1)}%)
                    </span>
                  </div>
                )}
                {(() => {
                  const snap = sanitizePricesSnapshot(activeSnap);
                  if (!snap) return null;
                  return (
                    <div className="text-[10px] text-slate-500 pt-1 border-t border-slate-800 flex flex-wrap gap-x-2">
                      {snap.eur && <span>CM: €{snap.eur.toFixed(2)}</span>}
                      {snap.eurFoil && <span>CM Foil: €{snap.eurFoil.toFixed(2)}</span>}
                      {snap.usd && <span>TCG: ${snap.usd.toFixed(2)}</span>}
                      {snap.usdFoil && <span>TCG Foil: ${snap.usdFoil.toFixed(2)}</span>}
                    </div>
                  );
                })()}
              </div>

              <div className="flex gap-2 w-full">
                <a
                  href={
                    isNonEnglishVintagePricingMismatch(activeSet, language)
                      ? buildCardmarketSearchUrl(active.name, activeSetName, active.layout, language, activeSet)
                      : sanitizeDomainHttpsUrl(activeCardmarketUrl, ['cardmarket.com']) ||
                        buildCardmarketSearchUrl(active.name, activeSetName, active.layout, language, activeSet)
                  }
                  target="_blank"
                  rel="noopener noreferrer"
                  className="flex-1 py-1.5 px-2 rounded-lg bg-blue-500/15 border border-blue-400/30 text-blue-200 text-xs font-medium text-center hover:bg-blue-500/25 flex items-center justify-center gap-1"
                >
                  Cardmarket {isNonEnglishVintagePricingMismatch(activeSet, language) ? language : ''} <ExternalLink className="w-3 h-3" />
                </a>
                <a
                  href={sanitizeDomainHttpsUrl(activeEdhrecUrl, ['edhrec.com']) || buildEdhrecUrl(active.name)}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="flex-1 py-1.5 px-2 rounded-lg bg-purple-500/15 border border-purple-400/30 text-purple-200 text-xs font-medium text-center hover:bg-purple-500/25 flex items-center justify-center gap-1"
                >
                  EDHREC <ExternalLink className="w-3 h-3" />
                </a>
              </div>

              {/* Move between Collection & Wishlist + Add Another Edition */}
              <div className="w-full space-y-1.5 pt-1">
                <button
                  type="button"
                  disabled={busy}
                  onClick={handleMoveBetweenContainers}
                  className="w-full py-1.5 px-2.5 rounded-lg bg-amber-500/15 hover:bg-amber-500/25 border border-amber-500/30 text-amber-200 text-xs font-semibold flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-40"
                >
                  <ArrowLeftRight className="w-3.5 h-3.5" />
                  {card ? 'Sposta in Wishlist' : 'Sposta in Collezione'}
                </button>
                {onAddAnotherEdition && (
                  <button
                    type="button"
                    onClick={() => {
                      const n = active.name;
                      onClose();
                      onAddAnotherEdition(n);
                    }}
                    className="w-full py-1.5 px-2.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs flex items-center justify-center gap-1.5 cursor-pointer"
                  >
                    <PlusCircle className="w-3.5 h-3.5 text-indigo-300" /> + Altra copia / Edizione
                  </button>
                )}
              </div>
            </div>

            {/* Right Edit Form / Rulings Tab */}
            <div className="space-y-3.5">
              {/* Sub-Tab Bar: Dettagli & Modifica | Regole & Ruling */}
              <div className="flex items-center gap-1.5 p-1 rounded-xl bg-slate-900/90 border border-slate-800">
                <button
                  type="button"
                  onClick={() => setModalTab('edit')}
                  className={`flex-1 py-1.5 px-3 rounded-lg text-xs font-semibold flex items-center justify-center gap-1.5 transition cursor-pointer ${
                    modalTab === 'edit'
                      ? 'bg-indigo-600 text-white shadow'
                      : 'text-slate-400 hover:text-slate-200 hover:bg-white/5'
                  }`}
                >
                  <SlidersHorizontal className="w-3.5 h-3.5" /> Dettagli &amp; Modifica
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
                    scryfallId={activeScryfallId}
                    cardName={active.name}
                    oracleText={active.oracleText}
                    active={modalTab === 'rulings'}
                    onCountLoaded={setRulingsCount}
                  />
                  <div className="flex justify-end pt-2 border-t border-slate-800">
                    <button
                      type="button"
                      onClick={onClose}
                      className="px-4 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-semibold cursor-pointer"
                    >
                      Chiudi
                    </button>
                  </div>
                </div>
              ) : (
                <>
                  {active.oracleText && (
                    <div className="p-2.5 rounded-xl bg-slate-900/90 border border-slate-800 text-xs text-slate-300 max-h-28 overflow-y-auto av-untrap-scroll">
                      <OracleText text={active.oracleText} size="xs" />
                    </div>
                  )}

              {/* Deck Usage & Quick Add to Deck */}
              <div className="p-2.5 rounded-xl bg-indigo-500/10 border border-indigo-400/25 text-xs space-y-2">
                {usedInDecks.length > 0 && (
                  <div>
                    <div className="text-indigo-300 font-semibold flex items-center gap-1.5 mb-1">
                      <Layers className="w-3.5 h-3.5" /> Usata in {usedInDecks.length} mazz
                      {usedInDecks.length === 1 ? 'o' : 'i'}:
                    </div>
                    <div className="flex flex-col gap-1.5">
                      {usedInDecks.map((d) => (
                        <Link
                          key={d.id}
                          to={`/decks/${encodeURIComponent(d.id)}`}
                          onClick={onClose}
                          className="px-2.5 py-1.5 rounded-lg bg-indigo-500/15 hover:bg-indigo-500/25 border border-indigo-400/30 text-indigo-100 text-[11px] flex flex-wrap items-center justify-between gap-1.5 transition"
                        >
                          <span className="font-semibold">
                            {d.name} ({d.count}x · {d.zones.join('/')})
                          </span>
                          <span
                            className={`px-1.5 py-0.5 rounded text-[10px] font-semibold ${
                              d.exactVersionMatch
                                ? 'bg-emerald-500/20 text-emerald-200 border border-emerald-500/30'
                                : 'bg-amber-500/20 text-amber-200 border border-amber-500/30'
                            }`}
                          >
                            {d.exactVersionMatch
                              ? '✓ Stessa versione'
                              : `Altra versione (${d.versions.join(', ')})`}
                          </span>
                        </Link>
                      ))}
                    </div>
                  </div>
                )}
                {decks.length > 0 && (
                  <div className="space-y-1.5">
                    <div className="flex items-center gap-2">
                      <select
                        aria-label="Seleziona mazzo di destinazione"
                        value={quickDeckId}
                        onChange={(e) => setQuickDeckId(e.target.value)}
                        className="flex-1 px-2.5 py-1.5 rounded-lg bg-slate-900 border border-slate-700 text-xs text-white"
                      >
                        {decks.map((d) => (
                          <option key={d.id} value={d.id}>
                            {d.name} ({d.format})
                          </option>
                        ))}
                      </select>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={handleQuickAddToDeck}
                        className={`px-3 py-1.5 rounded-lg text-white text-xs font-semibold shrink-0 cursor-pointer disabled:opacity-50 ${
                          quickDeckCheck?.blockedByCopies
                            ? 'bg-slate-700 hover:bg-slate-600 text-slate-300'
                            : 'bg-indigo-600 hover:bg-indigo-500'
                        }`}
                      >
                        + Mazzo
                      </button>
                    </div>
                    {quickDeckCheck?.blockedByCopies && (
                      <div className="text-[11px] text-rose-300 font-medium">
                        Limite copie {quickDeckCheck.deck.format} già raggiunto ({quickDeckCheck.existingActiveCopies}/
                        {quickDeckCheck.maxAllowed === 1 ? '1 singleton' : quickDeckCheck.maxAllowed}).
                      </div>
                    )}
                    {!quickDeckCheck?.blockedByCopies && quickDeckCheck && quickDeckCheck.warnings.length > 0 && (
                      <div className="text-[11px] text-amber-300 font-medium">
                        Avviso legalità: {quickDeckCheck.warnings.join(' · ')}.
                      </div>
                    )}
                  </div>
                )}
              </div>

              {/* Edition Switcher (Auto-loaded!) */}
              <div>
                <label className="block text-xs text-slate-400 mb-1">
                  Edizione / Stampa {loadingPrints ? '(caricamento stampe Scryfall...)' : `(${printings.length})`}
                </label>
                <select
                  value={
                    activeScryfallId && printings.some((p) => p.id === activeScryfallId)
                      ? activeScryfallId
                      : '__keep__'
                  }
                  onChange={(e) => {
                    const val = e.target.value;
                    if (val === '__keep__') {
                      setFlipped(false);
                      setActiveHydratedMeta(null);
                      setActiveScryfallId(active.scryfallId);
                      setActiveSet(active.setCode || '???');
                      setActiveSetName(active.setName || '');
                      setActiveCollector(active.collectorNumber || '');
                      setActiveRarity(active.rarity || '');
                      setActiveImage(active.image);
                      setActiveImageBack(active.imageBack);
                      setActiveSnap(sanitizePricesSnapshot(active.pricesSnapshot));
                      setActiveCardmarketUrl(active.cardmarketUrl);
                      setActiveEdhrecUrl(active.edhrecUrl);
                      setActiveLegalities(active.legalities);
                      setPriceEur((Number(active.priceEur) || 0).toFixed(2));
                      return;
                    }
                    const chosen = printings.find((p) => p.id === val);
                    if (chosen) {
                      const snap = sanitizePricesSnapshot(extractPricesSnapshot(chosen));
                      const nextPrice = computePriceFromSnapshot(snap, foil, priceSettings);
                      setFlipped(false);
                      setActiveScryfallId(chosen.id);
                      setActiveSet(chosen.set.toUpperCase());
                      setActiveSetName(chosen.set_name);
                      setActiveCollector(chosen.collector_number);
                      setActiveRarity(chosen.rarity);
                      setActiveImage(extractScryfallImage(chosen, 'normal') || activeImage);
                      setActiveImageBack(extractScryfallBackImage(chosen));
                      setActiveSnap(snap);
                      setActiveCardmarketUrl(sanitizeDomainHttpsUrl(chosen.purchase_uris?.cardmarket, ['cardmarket.com']) || activeCardmarketUrl);
                      setActiveEdhrecUrl(sanitizeDomainHttpsUrl(chosen.related_uris?.edhrec, ['edhrec.com']) || activeEdhrecUrl);
                      setActiveLegalities(chosen.legalities || activeLegalities);
                      setActiveHydratedMeta({
                        typeLine: chosen.type_line || active.typeLine,
                        manaCost: extractScryfallManaCost(chosen) || active.manaCost,
                        cmc: extractScryfallCmc(chosen),
                        colors: extractScryfallColors(chosen),
                        colorIdentity: chosen.color_identity || active.colorIdentity,
                        oracleText: extractScryfallOracleText(chosen) || active.oracleText,
                        power: chosen.power ?? chosen.card_faces?.[0]?.power ?? active.power,
                        toughness: chosen.toughness ?? chosen.card_faces?.[0]?.toughness ?? active.toughness,
                        loyalty:
                          chosen.loyalty ??
                          chosen.card_faces?.[0]?.loyalty ??
                          ('loyalty' in active ? active.loyalty : undefined),
                        layout: chosen.layout || active.layout,
                      });
                      if (nextPrice > 0 && !priceLocked) {
                        priceDirtyRef.current = true;
                        setPriceEur(nextPrice.toFixed(2));
                      }
                    }
                  }}
                  className="w-full px-3 py-2 rounded-xl bg-slate-900 border border-slate-700 text-xs text-white"
                >
                  <option value="__keep__">
                    Mantieni attuale ([{activeSet} {activeCollector ? `#${activeCollector}` : ''}] {activeSetName})
                  </option>
                  {printingOptions.map((opt) => (
                    <option key={opt.id} value={opt.id}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                <div>
                  <label className="block text-xs text-slate-400 mb-1">Quantità</label>
                  <input
                    type="number"
                    min={1}
                    max={9999}
                    value={qty}
                    onChange={(e) => setQty(Math.max(1, Math.min(9999, parseInt(e.target.value, 10) || 1)))}
                    className="w-full px-2.5 py-2 rounded-xl bg-slate-900 border border-slate-700 text-xs text-white"
                  />
                </div>
                <div>
                  <label className="block text-xs text-slate-400 mb-1">Condizione</label>
                  <select
                    value={condition}
                    onChange={(e) => setCondition(e.target.value as CardCondition)}
                    className="w-full px-2 py-2 rounded-xl bg-slate-900 border border-slate-700 text-xs text-white"
                  >
                    {CONDITION_OPTIONS.map((c) => (
                      <option key={c.value} value={c.value}>
                        {c.value}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-xs text-slate-400 mb-1">Lingua</label>
                  <select
                    value={language}
                    onChange={(e) => setLanguage(e.target.value)}
                    className="w-full px-2 py-2 rounded-xl bg-slate-900 border border-slate-700 text-xs text-white"
                  >
                    {LANGUAGE_OPTIONS.map((l) => (
                      <option key={l.value} value={l.value}>
                        {l.value}
                      </option>
                    ))}
                  </select>
                </div>
                <label className="flex items-center gap-2 pt-5 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={foil}
                    onChange={(e) => handleToggleFoil(e.target.checked)}
                    className="w-4 h-4 accent-fuchsia-500"
                  />
                  <span className="text-xs text-slate-200 font-semibold">✨ Foil</span>
                </label>
              </div>

              {isNonEnglishVintagePricingMismatch(activeSet, language) && (
                <div className="p-2.5 rounded-xl bg-amber-500/10 border border-amber-500/35 text-[11px] text-amber-100 flex items-start gap-2">
                  <AlertTriangle className="w-4 h-4 text-amber-300 shrink-0 mt-0.5" />
                  <span>
                    <strong>Edizione vintage {language} ({activeSet}):</strong> Scryfall non separa i prezzi per lingua (es. <em>Leggende</em> italiano vale molto meno di <em>Legends</em> inglese). Inserisci la quotazione reale e spunta <strong>Blocca prezzo manuale</strong> per proteggerla dagli aggiornamenti automatici.
                  </span>
                </div>
              )}

              <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5">
                <div>
                  <label htmlFor="cdm-price-eur" className="block text-xs text-slate-400 mb-1">Prezzo Attuale (€)</label>
                  <input
                    id="cdm-price-eur"
                    type="number"
                    min="0"
                    step="0.01"
                    value={priceEur}
                    onChange={(e) => {
                      priceDirtyRef.current = true;
                      setPriceEur(e.target.value);
                    }}
                    className="w-full px-2.5 py-2 rounded-xl bg-slate-900 border border-slate-700 text-xs text-white"
                  />
                  <label className="mt-1.5 flex items-center gap-1.5 text-[10px] text-sky-300 cursor-pointer select-none">
                    <input
                      type="checkbox"
                      checked={priceLocked}
                      onChange={(e) => setPriceLocked(e.target.checked)}
                      className="w-3.5 h-3.5 accent-sky-500"
                    />
                    <Lock className="w-3 h-3 shrink-0" /> Blocca prezzo manuale
                  </label>
                </div>
                <div>
                  <label className="block text-xs text-slate-400 mb-1">Prezzo all&apos;aggiunta (€)</label>
                  <input
                    type="number"
                    min="0"
                    step="0.01"
                    value={initialPrice}
                    onChange={(e) => setInitialPrice(e.target.value)}
                    className="w-full px-2.5 py-2 rounded-xl bg-slate-900 border border-slate-700 text-xs text-white"
                  />
                </div>
                {isWishlist ? (
                  <div className="phone:col-span-2">
                    <label className="block text-xs text-amber-300 mb-1">Target Offerta (€)</label>
                    <input
                      type="number"
                      inputMode="decimal"
                      min="0"
                      step="0.50"
                      value={targetPriceEur}
                      onChange={(e) => setTargetPriceEur(e.target.value)}
                      placeholder="Avvisa sotto..."
                      className="w-full px-2.5 py-2 rounded-xl bg-slate-900 border border-amber-500/40 text-xs text-white"
                    />
                  </div>
                ) : (
                  <div className="phone:col-span-2">
                    <label className="block text-xs text-slate-400 mb-1">Album</label>
                    <select
                      value={containerId}
                      onChange={(e) => setContainerId(e.target.value)}
                      className="w-full px-2.5 py-2 rounded-xl bg-slate-900 border border-slate-700 text-xs text-white"
                    >
                      {albumTreeOptions.map(({ item: a, pathLabel }) => (
                        <option key={a.id} value={a.id}>
                          {a.icon || '📚'} {pathLabel}
                        </option>
                      ))}
                    </select>
                  </div>
                )}
              </div>

              {isWishlist && (
                <div>
                  <label className="block text-xs text-slate-400 mb-1">Wishlist</label>
                  <select
                    value={containerId}
                    onChange={(e) => setContainerId(e.target.value)}
                    className="w-full px-3 py-2 rounded-xl bg-slate-900 border border-slate-700 text-xs text-white"
                  >
                    {wishlists.map((w) => (
                      <option key={w.id} value={w.id}>
                        {w.icon || '⭐'} {w.name}
                      </option>
                    ))}
                  </select>
                </div>
              )}

              <div>
                <div className="flex flex-wrap items-center justify-between gap-1.5 mb-1">
                  <label className="text-xs text-slate-400">Tag personalizzati</label>
                  <div className="flex flex-wrap gap-1">
                    {PRESET_CARD_TAGS.map((pt) => (
                      <button
                        key={pt}
                        type="button"
                        onClick={() => togglePresetTag(pt)}
                        className="px-1.5 py-0.5 mobile-tablet:px-2.5 mobile-tablet:py-1 rounded bg-slate-800 hover:bg-indigo-600/30 text-[10px] mobile-tablet:text-[11px] text-slate-300 cursor-pointer"
                      >
                        + {pt}
                      </button>
                    ))}
                  </div>
                </div>
                <input
                  type="text"
                  value={tagsRaw}
                  onChange={(e) => setTagsRaw(e.target.value)}
                  className="w-full px-3 py-2 rounded-xl bg-slate-900 border border-slate-700 text-xs text-white"
                />
              </div>

              <div>
                <label className="block text-xs text-slate-400 mb-1">Note</label>
                <textarea
                  rows={2}
                  maxLength={2000}
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  className="w-full px-3 py-2 rounded-xl bg-slate-900 border border-slate-700 text-xs text-white"
                />
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-800 av-modal-footer">
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => setConfirmDel(true)}
                  className="px-3 py-2 rounded-xl bg-rose-500/15 hover:bg-rose-500/25 border border-rose-500/30 text-rose-300 text-xs font-semibold flex items-center gap-1.5 cursor-pointer disabled:opacity-40"
                >
                  <Trash2 className="w-3.5 h-3.5" /> Elimina
                </button>
                <div className="flex gap-2">
                  <button
                    type="button"
                    disabled={busy}
                    onClick={onClose}
                    className="px-4 py-2 rounded-xl bg-slate-800 text-slate-300 text-xs font-semibold cursor-pointer disabled:opacity-40"
                  >
                    Chiudi
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={handleSave}
                    className="px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-semibold flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                  >
                    <Save className="w-3.5 h-3.5" /> {busy ? 'Salvataggio...' : 'Salva Modifiche'}
                  </button>
                </div>
              </div>
                </>
              )}
            </div>
          </div>
        </div>

        {/* Desktop Floating Right Arrow */}
        {(onPrev || onNext) && (
          <button
            type="button"
            disabled={busy || !hasNext}
            onClick={onNext}
            aria-label="Carta successiva"
            title="Carta successiva (→)"
            className="hidden lg:flex items-center justify-center w-11 h-11 rounded-full bg-slate-900/90 border border-slate-700 hover:border-indigo-400 hover:bg-indigo-600/30 disabled:opacity-25 disabled:cursor-not-allowed text-white shadow-xl transition shrink-0 cursor-pointer"
          >
            <ChevronRight className="w-6 h-6" />
          </button>
        )}
      </div>

      {confirmDel && (
        <ConfirmModal
          open={true}
          title="Conferma Eliminazione"
          message={`Sei sicuro di voler eliminare "${active.name}"?`}
          confirmLabel="Elimina definitivamente"
          onConfirm={handleDeleteConfirmed}
          onCancel={() => setConfirmDel(false)}
        />
      )}
    </>
  );
};

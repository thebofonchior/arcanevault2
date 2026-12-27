import React, { Suspense, lazy, useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  AlertTriangle,
  ArrowRight,
  ArrowRightLeft,
  Brain,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Eye,
  Filter,
  Info,
  LayoutGrid,
  Library,
  List,
  Loader2,
  Lock,
  MessageSquare,
  Package,
  Plus,
  RefreshCw,
  RotateCcw,
  RotateCw,
  Scissors,
  Send,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  X,
  Zap,
} from 'lucide-react';
import type {
  CardRecord,
  DeckCard,
  DeckRecord,
  DeckZone,
  PriceSettings,
} from '../types/mtg';
import {
  COMMANDER_BRACKET_META,
  FORMAT_RULES,
  getMaxAllowedCopiesForCard,
  type CommanderBracketReport,
  type DeckPlayabilityReport,
} from '../lib/analytics';
import {
  ARCHETYPE_LABELS,
  type BalanceCategoryKey,
  type DeckArchetype,
  type DeckBalanceReport,
} from '../lib/deckBalance';
import {
  applyDeckCardReplacement,
  buildSwapTargetGroups,
  fetchScryfallSuggestionPageForNeed,
  findVaultSuggestionsForNeed,
  getCardNameKeys,
  getDeckSlotStatus,
  reconcileVisibleSuggestionSlots,
  replaceSingleSuggestionSlot,
  type SmartCardSuggestion,
  type SuggestedSwapTarget,
  type SuggestionNeed,
} from '../lib/deckSuggestions';
import {
  askAiDeckFollowup,
  checkAiBackendStatus,
  rerollSingleAiSwap,
  runAiDeckReview,
  simulateSwapsImpact,
  type AiAnalysisMode,
  type AiBackendStatus,
  type AiDeckReviewResult,
  type AiFollowupTurn,
  type AiProgressEvent,
  type AiReviewGoal,
  type VerifiedAiSwap,
} from '../lib/aiDeckCoach';
import { extractDeckSynergyProfile, type DeckSynergyProfile } from '../lib/deckSynergy';
import type { DeckComboScanResult } from '../lib/spellbookCombos';
import {
  EXTENDED_ROLE_LABELS,
  formatEur,
  generateId,
  getCardImageUrl,
  handleCardImgError,
  isBasicLandName,
  normalizeCardName,
  sanitizeExternalUrl,
  type StrategicRole,
} from '../lib/mtgUtils';
import { isAbortError } from '../lib/scryfall';
import { useVaultStore } from '../store/useVaultStore';
import { MANA_COLOR_NAMES, ManaCost, ManaPip } from './ManaSymbol';
import type { SuggestionModalTab } from './SmartSuggestionModal';

const SmartSuggestionModal = lazy(() =>
  import('./SmartSuggestionModal').then((m) => ({ default: m.SmartSuggestionModal }))
);

const SMART_SUGGESTIONS_BATCH_SIZE = 6;

const EMPTY_SYNERGY_PROFILE: DeckSynergyProfile = {
  primaryTribes: [],
  themes: [],
  keywords: [],
  summaryIt: '',
};

interface DeckBalanceTabProps {
  isActive?: boolean;
  deck: DeckRecord;
  collection: CardRecord[];
  playabilityReport: DeckPlayabilityReport;
  bracketReport: CommanderBracketReport | null;
  balanceReport: DeckBalanceReport;
  comboScan?: DeckComboScanResult | null;
  gcSet?: Set<string>;
  archetype: DeckArchetype;
  onArchetypeChange: (a: DeckArchetype) => void;
  priceSettings: PriceSettings;
  onAddCard: (card: Omit<DeckCard, 'id'>, zone: DeckZone) => Promise<void>;
  onSaveDeck: (updated: DeckRecord) => Promise<void>;
  onJumpToBuilderRole: (role: StrategicRole) => void;
  onNotify: (msg: string, type: 'info' | 'success' | 'warning' | 'error') => void;
}

const NEED_PILLS: Array<{ role: BalanceCategoryKey; label: string; icon: string }> = [
  { role: 'lands', label: 'Terre', icon: '🏔️' },
  { role: 'ramp', label: 'Ramp', icon: '💎' },
  { role: 'draw', label: 'Pescata', icon: '📖' },
  { role: 'removal', label: 'Rimozioni', icon: '🗡️' },
  { role: 'wipe', label: 'Board Wipe', icon: '💥' },
  { role: 'counter', label: 'Counter', icon: '🛡️' },
  { role: 'protection', label: 'Protezione', icon: '✨' },
];

const DeckBalanceTabInner: React.FC<DeckBalanceTabProps> = ({
  isActive = true,
  deck,
  collection,
  playabilityReport,
  bracketReport,
  balanceReport,
  comboScan = null,
  gcSet,
  archetype,
  onArchetypeChange,
  priceSettings,
  onAddCard,
  onSaveDeck,
  onJumpToBuilderRole,
  onNotify,
}) => {
  const finderRef = useRef<HTMLDivElement | null>(null);
  const deckSynergyProfile = useMemo(
    () => (isActive ? extractDeckSynergyProfile(deck) : EMPTY_SYNERGY_PROFILE),
    [isActive, deck]
  );
  const hasDetectedSynergy =
    deckSynergyProfile.primaryTribes.length > 0 || deckSynergyProfile.themes.length > 0;

  // Level 1: expanded role row
  const [expandedRole, setExpandedRole] = useState<BalanceCategoryKey | null>(null);

  // Level 2: Smart Vault / Scryfall suggestion finder
  const defaultNeed = useMemo<SuggestionNeed>(() => {
    const firstAction = balanceReport.issues.find((i) => i.actionableRole);
    if (firstAction?.actionableRole) {
      return { role: firstAction.actionableRole, color: firstAction.actionableColor };
    }
    const firstLow = balanceReport.categories.find((c) => c.status === 'low');
    return { role: firstLow?.key || 'ramp' };
  }, [balanceReport]);

  const [activeNeed, setActiveNeed] = useState<SuggestionNeed>(defaultNeed);
  const [suggestionSource, setSuggestionSource] = useState<'vault' | 'scryfall'>('vault');
  const [synergyMode, setSynergyMode] = useState<boolean>(true);
  const [suggestionViewMode, setSuggestionViewMode] = useState<'cards' | 'compact'>('cards');
  const [budgetMaxEur, setBudgetMaxEur] = useState<number | null>(null);
  const [scryfallPool, setScryfallPool] = useState<SmartCardSuggestion[]>([]);
  const [scryfallPage, setScryfallPage] = useState(1);
  const [scryfallHasMore, setScryfallHasMore] = useState(false);
  const [loadingScryfall, setLoadingScryfall] = useState(false);
  const [loadingMoreScryfall, setLoadingMoreScryfall] = useState(false);
  const [scryfallError, setScryfallError] = useState<string | null>(null);
  const [dismissedSuggestionNames, setDismissedSuggestionNames] = useState<Set<string>>(
    () => new Set()
  );
  const [visibleSuggestionIds, setVisibleSuggestionIds] = useState<string[]>([]);
  const [flippedSuggestionIds, setFlippedSuggestionIds] = useState<Set<string>>(() => new Set());
  const [modalState, setModalState] = useState<{
    suggestionId: string;
    tab: SuggestionModalTab;
    nonce: number;
  } | null>(null);
  const scryfallReqIdRef = useRef(0);
  const scryfallMoreAbortRef = useRef<AbortController | null>(null);
  const scryfallPoolRef = useRef<SmartCardSuggestion[]>([]);
  const lastScryfallFetchKeyRef = useRef('');

  useEffect(() => {
    scryfallPoolRef.current = scryfallPool;
  }, [scryfallPool]);

  useEffect(() => {
    scryfallMoreAbortRef.current?.abort();
    scryfallReqIdRef.current++;
    lastScryfallFetchKeyRef.current = '';
    setActiveNeed(defaultNeed);
    setExpandedRole(null);
    setScryfallPool([]);
    setScryfallPage(1);
    setScryfallHasMore(false);
    setLoadingMoreScryfall(false);
    setScryfallError(null);
    setDismissedSuggestionNames(new Set());
    setVisibleSuggestionIds([]);
    setFlippedSuggestionIds(new Set());
    setModalState(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [deck.id]);

  // Reset dismissed / visible slots / modal when user switches source, role, color, or budget filter
  useEffect(() => {
    scryfallMoreAbortRef.current?.abort();
    setDismissedSuggestionNames(new Set());
    setVisibleSuggestionIds([]);
    setFlippedSuggestionIds(new Set());
    setModalState(null);
    setLoadingMoreScryfall(false);
  }, [suggestionSource, activeNeed.role, activeNeed.color, budgetMaxEur, synergyMode]);

  const vaultPool = useMemo(
    () =>
      isActive
        ? findVaultSuggestionsForNeed(deck, collection, activeNeed, {
            limit: Number.MAX_SAFE_INTEGER,
            prioritizeSynergy: synergyMode,
            synergyProfile: deckSynergyProfile,
          })
        : [],
    [isActive, deck, collection, activeNeed, synergyMode, deckSynergyProfile]
  );

  const liveDeckCounts = useMemo(() => {
    const counts = new Map<string, number>();
    const all = [
      ...(deck.commander ? [deck.commander] : []),
      ...(deck.partnerCommander ? [deck.partnerCommander] : []),
      ...deck.mainboard,
      ...deck.sideboard,
    ];
    for (const c of all) {
      const q = c.qty || 1;
      for (const k of getCardNameKeys(c.name)) {
        counts.set(k, (counts.get(k) || 0) + q);
      }
    }
    return counts;
  }, [deck.commander, deck.partnerCommander, deck.mainboard, deck.sideboard]);

  const liveMaybeCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const c of deck.maybeboard) {
      const q = c.qty || 1;
      for (const k of getCardNameKeys(c.name)) {
        counts.set(k, (counts.get(k) || 0) + q);
      }
    }
    return counts;
  }, [deck.maybeboard]);

  const liveMainboardNames = useMemo(() => {
    const set = new Set<string>();
    for (const c of deck.mainboard) {
      for (const k of getCardNameKeys(c.name)) set.add(k);
    }
    return set;
  }, [deck.mainboard]);

  const formatRule = FORMAT_RULES[deck.format] || FORMAT_RULES.Casual;
  const slotStatus = useMemo(() => getDeckSlotStatus(deck), [deck]);
  // Memoize base swap target groups once per (deck, balanceReport, activeNeed.role) instead of recomputing inside .map()
  const baseSwapTargetGroups = useMemo(
    () =>
      isActive && slotStatus.canOfferSwap
        ? buildSwapTargetGroups(deck, balanceReport, activeNeed.role, '')
        : null,
    [isActive, slotStatus.canOfferSwap, deck, balanceReport, activeNeed.role]
  );
  const pickDefaultSwapTarget = (incomingCardName: string): SuggestedSwapTarget | null => {
    if (!baseSwapTargetGroups) return null;
    const incomingKeys = new Set(getCardNameKeys(incomingCardName));
    const differs = (name: string) => !getCardNameKeys(name).some((k) => incomingKeys.has(k));
    const cutHit = baseSwapTargetGroups.cuts.find((x) => differs(x.card.name));
    if (cutHit) {
      return { card: cutHit.card, source: 'cut', reasons: cutHit.reasons };
    }
    const roleHit = baseSwapTargetGroups.sameRole.find((c) => differs(c.name));
    if (roleHit) {
      return { card: roleHit, source: 'sameRole', reasons: [] };
    }
    const otherHit = baseSwapTargetGroups.others.find((c) => differs(c.name));
    if (otherHit) {
      return { card: otherHit, source: 'other', reasons: [] };
    }
    return null;
  };
  const deckColorSig = balanceReport.deckColors.join(',');
  useEffect(() => {
    if (!isActive || suggestionSource !== 'scryfall') return;
    const fetchKey = `${deck.id}|${deck.format}|${deckColorSig}|${activeNeed.role}|${activeNeed.color || ''}|${budgetMaxEur ?? ''}|${synergyMode ? '1' : '0'}|${hasDetectedSynergy ? '1' : '0'}|${deckSynergyProfile.summaryIt}`;
    if (lastScryfallFetchKeyRef.current === fetchKey) return;
    let alive = true;
    const reqId = ++scryfallReqIdRef.current;
    const controller = new AbortController();
    setLoadingScryfall(true);
    setScryfallError(null);
    setScryfallPool([]);
    setScryfallPage(1);
    setScryfallHasMore(false);
    fetchScryfallSuggestionPageForNeed(deck, collection, activeNeed, {
      budgetMaxEur,
      priceSettings,
      page: 1,
      limit: Number.MAX_SAFE_INTEGER,
      signal: controller.signal,
      synergyMode: synergyMode && hasDetectedSynergy,
      synergyProfile: deckSynergyProfile,
    })
      .then((res) => {
        if (alive && reqId === scryfallReqIdRef.current) {
          lastScryfallFetchKeyRef.current = fetchKey;
          setScryfallPool(res.suggestions);
          setScryfallPage(res.page);
          setScryfallHasMore(res.hasMore);
        }
      })
      .catch((err) => {
        if (!alive || reqId !== scryfallReqIdRef.current || isAbortError(err)) return;
        lastScryfallFetchKeyRef.current = '';
        setScryfallPool([]);
        setScryfallHasMore(false);
        setScryfallError((err as Error).message || 'Errore ricerca Scryfall');
      })
      .finally(() => {
        if (alive && reqId === scryfallReqIdRef.current) setLoadingScryfall(false);
      });
    return () => {
      alive = false;
      controller.abort();
    };
    // Avoid refetching Scryfall on every unrelated card edit/collection mutation
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isActive, suggestionSource, deck.id, deck.format, deckColorSig, activeNeed.role, activeNeed.color, budgetMaxEur, synergyMode, hasDetectedSynergy, deckSynergyProfile.summaryIt]);

  const filterScryfallLive = (pool: SmartCardSuggestion[]): SmartCardSuggestion[] => {
    const seenKeys = new Set<string>();
    return pool.filter((s) => {
      const keys = getCardNameKeys(s.name);
      if (keys.some((k) => seenKeys.has(k))) return false;
      for (const k of keys) seenKeys.add(k);
      if (isBasicLandName(s.name)) return true;
      const inDeck = Math.max(0, ...keys.map((k) => liveDeckCounts.get(k) || 0));
      const maxAllowed = getMaxAllowedCopiesForCard(s.deckCardPayload, deck.format);
      return inDeck < maxAllowed;
    });
  };

  const filteredScryfallPool = useMemo(
    () => filterScryfallLive(scryfallPool),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [scryfallPool, liveDeckCounts, formatRule]
  );

  const totalSourcePool = suggestionSource === 'vault' ? vaultPool : filteredScryfallPool;

  const eligiblePool = useMemo(() => {
    if (dismissedSuggestionNames.size === 0) return totalSourcePool;
    return totalSourcePool.filter(
      (s) => !getCardNameKeys(s.name).some((k) => dismissedSuggestionNames.has(k))
    );
  }, [totalSourcePool, dismissedSuggestionNames]);

  const visibleSuggestions = useMemo(
    () => reconcileVisibleSuggestionSlots(visibleSuggestionIds, eligiblePool, SMART_SUGGESTIONS_BATCH_SIZE),
    [visibleSuggestionIds, eligiblePool]
  );

  const dismissedCountInPool = Math.max(0, totalSourcePool.length - eligiblePool.length);

  const openSuggestionModal = (suggestionId: string, tab: SuggestionModalTab = 'details') => {
    const safeTab: SuggestionModalTab = tab === 'swap' && !slotStatus.canOfferSwap ? 'details' : tab;
    setModalState((prev) => ({
      suggestionId,
      tab: safeTab,
      nonce: (prev?.nonce ?? 0) + 1,
    }));
  };

  const loadNextScryfallPage = async (): Promise<SmartCardSuggestion[] | null> => {
    if (suggestionSource !== 'scryfall' || !scryfallHasMore || loadingMoreScryfall) return null;
    scryfallMoreAbortRef.current?.abort();
    const controller = new AbortController();
    scryfallMoreAbortRef.current = controller;
    const reqId = scryfallReqIdRef.current;
    const nextPage = scryfallPage + 1;
    setLoadingMoreScryfall(true);
    try {
      const res = await fetchScryfallSuggestionPageForNeed(deck, collection, activeNeed, {
        budgetMaxEur,
        priceSettings,
        page: nextPage,
        limit: Number.MAX_SAFE_INTEGER,
        signal: controller.signal,
        synergyMode: synergyMode && hasDetectedSynergy,
        synergyProfile: deckSynergyProfile,
      });
      if (!mountedRef.current || reqId !== scryfallReqIdRef.current) return null;
      const mergedRaw = [...scryfallPoolRef.current, ...res.suggestions];
      scryfallPoolRef.current = mergedRaw;
      setScryfallPool(mergedRaw);
      setScryfallPage(res.page);
      setScryfallHasMore(res.hasMore);
      return filterScryfallLive(mergedRaw);
    } catch (err) {
      if (!isAbortError(err) && mountedRef.current && reqId === scryfallReqIdRef.current) {
        onNotify((err as Error).message || 'Errore caricamento altre proposte Scryfall.', 'error');
      }
      return null;
    } finally {
      if (mountedRef.current && reqId === scryfallReqIdRef.current) {
        setLoadingMoreScryfall(false);
      }
    }
  };

  const handleReplaceSingleProposal = async (target: SmartCardSuggestion) => {
    if (loadingMoreScryfall) return;
    const reqIdAtStart = scryfallReqIdRef.current;
    const nextDismissed = new Set(dismissedSuggestionNames);
    for (const k of getCardNameKeys(target.name)) nextDismissed.add(k);

    let poolForSelection = totalSourcePool;
    let nextEligible = poolForSelection.filter(
      (s) => !getCardNameKeys(s.name).some((k) => nextDismissed.has(k))
    );
    const currentIds = visibleSuggestions.map((s) => s.id);
    let { nextVisibleIds, replacement } = replaceSingleSuggestionSlot(
      currentIds,
      target.id,
      nextEligible,
      SMART_SUGGESTIONS_BATCH_SIZE
    );

    if (!replacement && suggestionSource === 'scryfall' && scryfallHasMore) {
      const expandedPool = await loadNextScryfallPage();
      if (!mountedRef.current || reqIdAtStart !== scryfallReqIdRef.current) return;
      if (expandedPool) {
        poolForSelection = expandedPool;
        nextEligible = poolForSelection.filter(
          (s) => !getCardNameKeys(s.name).some((k) => nextDismissed.has(k))
        );
        ({ nextVisibleIds, replacement } = replaceSingleSuggestionSlot(
          currentIds,
          target.id,
          nextEligible,
          SMART_SUGGESTIONS_BATCH_SIZE
        ));
      }
    }

    setDismissedSuggestionNames(nextDismissed);
    setVisibleSuggestionIds(nextVisibleIds);

    if (modalState?.suggestionId === target.id) {
      if (replacement) {
        setModalState((prev) => (prev ? { ...prev, suggestionId: replacement!.id } : null));
      } else if (nextVisibleIds.length > 0) {
        setModalState((prev) => (prev ? { ...prev, suggestionId: nextVisibleIds[0] } : null));
      } else {
        setModalState(null);
      }
    }

    if (replacement) {
      onNotify(`Nuova proposta: "${replacement.name}" al posto di "${target.name}".`, 'info');
    } else {
      onNotify(
        'Nessun\'altra proposta inedita disponibile per questo filtro. Usa "Ripristina" per rivedere quelle scartate.',
        'info'
      );
    }
  };

  const handleGenerateNewProposals = async () => {
    if (loadingScryfall || loadingMoreScryfall) return;
    const reqIdAtStart = scryfallReqIdRef.current;
    const nextDismissed = new Set(dismissedSuggestionNames);
    for (const s of visibleSuggestions) {
      for (const k of getCardNameKeys(s.name)) nextDismissed.add(k);
    }

    let workingPool = totalSourcePool;
    let remainingEligible = workingPool.filter(
      (s) => !getCardNameKeys(s.name).some((k) => nextDismissed.has(k))
    );

    if (
      remainingEligible.length < SMART_SUGGESTIONS_BATCH_SIZE &&
      suggestionSource === 'scryfall' &&
      scryfallHasMore
    ) {
      const expandedPool = await loadNextScryfallPage();
      if (!mountedRef.current || reqIdAtStart !== scryfallReqIdRef.current) return;
      if (expandedPool) {
        workingPool = expandedPool;
        remainingEligible = workingPool.filter(
          (s) => !getCardNameKeys(s.name).some((k) => nextDismissed.has(k))
        );
      }
    }

    if (remainingEligible.length === 0) {
      if (dismissedCountInPool > 0 || visibleSuggestions.length < workingPool.length) {
        setDismissedSuggestionNames(new Set());
        setVisibleSuggestionIds([]);
        setFlippedSuggestionIds(new Set());
        setModalState(null);
        onNotify(
          `Hai esplorato tutte le ${workingPool.length} proposte disponibili: elenco ripartito dall'inizio!`,
          'info'
        );
      } else {
        onNotify(
          suggestionSource === 'vault'
            ? `Tutte le ${workingPool.length} carte idonee nel tuo Vault sono già mostrate. Passa a "Staple Scryfall" per altre proposte!`
            : `Tutte le ${workingPool.length} proposte disponibili per questo filtro sono già mostrate.`,
          'info'
        );
      }
      return;
    }

    const nextBatch = remainingEligible.slice(0, SMART_SUGGESTIONS_BATCH_SIZE);
    setDismissedSuggestionNames(nextDismissed);
    setVisibleSuggestionIds(nextBatch.map((s) => s.id));
    setFlippedSuggestionIds(new Set());
    setModalState(null);
    onNotify(
      `Generate ${nextBatch.length} nuove ${nextBatch.length === 1 ? 'proposta' : 'proposte'}!`,
      'success'
    );
  };

  const handleRestoreDismissedProposals = () => {
    setDismissedSuggestionNames(new Set());
    setVisibleSuggestionIds([]);
    setFlippedSuggestionIds(new Set());
    onNotify('Proposte scartate ripristinate!', 'info');
  };

  const jumpToFinder = (need: SuggestionNeed) => {
    setActiveNeed(need);
    finderRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  const [mutatingDeck, setMutatingDeck] = useState(false);

  const handleQuickAddSuggestion = async (cardPayload: Omit<DeckCard, 'id'>, zone: DeckZone) => {
    if (mutatingDeck) return;
    setMutatingDeck(true);
    try {
      await onAddCard(cardPayload, zone);
      if (zone === 'mainboard') {
        const keys = getCardNameKeys(cardPayload.name);
        const currentInDeck = Math.max(0, ...keys.map((k) => liveDeckCounts.get(k) || 0));
        const maxAllowed = getMaxAllowedCopiesForCard(cardPayload, deck.format);
        if (currentInDeck + 1 >= maxAllowed) {
          setModalState(null);
        }
      }
    } catch (err) {
      onNotify((err as Error).message || 'Errore durante l\'aggiunta al mazzo.', 'error');
    } finally {
      setMutatingDeck(false);
    }
  };

  const handleReplaceDeckCardWithSuggestion = async (
    cardPayload: Omit<DeckCard, 'id'>,
    targetMainboardCardId: string,
    cutDestination: 'maybeboard' | 'remove'
  ) => {
    if (mutatingDeck) return;
    setMutatingDeck(true);
    try {
      const liveDeck = useVaultStore.getState().decks.find((d) => d.id === deck.id) || deck;
      const result = applyDeckCardReplacement(liveDeck, cardPayload, targetMainboardCardId, {
        cutDestination,
      });
      await onSaveDeck(result.nextDeck);
      setModalState(null);
      onNotify(
        result.movedToMaybeboard
          ? `Sostituzione applicata: "${result.replacedCardName}" → Maybeboard, +"${result.addedCardName}" in Mainboard!`
          : `Sostituzione applicata: "${result.replacedCardName}" rimossa, +"${result.addedCardName}" in Mainboard!`,
        'success'
      );
    } catch (err) {
      onNotify((err as Error).message || 'Errore durante la sostituzione nel mazzo.', 'error');
    } finally {
      setMutatingDeck(false);
    }
  };

  // Cut candidate helper: move card from mainboard to maybeboard
  const handleMoveCutToMaybe = async (card: DeckCard) => {
    if (mutatingDeck) return;
    setMutatingDeck(true);
    try {
      const liveDeck = useVaultStore.getState().decks.find((d) => d.id === deck.id) || deck;
      const nextMain = liveDeck.mainboard
        .map((c) => (c.id === card.id ? { ...c, qty: c.qty - 1 } : c))
        .filter((c) => c.qty > 0);
      const norm = normalizeCardName(card.name);
      const existingMaybeIdx = liveDeck.maybeboard.findIndex((c) => normalizeCardName(c.name) === norm);
      const nextMaybe = [...liveDeck.maybeboard];
      if (existingMaybeIdx >= 0) {
        nextMaybe[existingMaybeIdx] = {
          ...nextMaybe[existingMaybeIdx],
          qty: (nextMaybe[existingMaybeIdx].qty || 1) + 1,
        };
      } else {
        nextMaybe.push({ ...card, id: generateId('dc'), qty: 1 });
      }
      await onSaveDeck({ ...liveDeck, mainboard: nextMain, maybeboard: nextMaybe });
      onNotify(`"${card.name}" spostata in Maybeboard.`, 'info');
    } catch (err) {
      onNotify((err as Error).message || 'Errore durante lo spostamento in Maybeboard.', 'error');
    } finally {
      setMutatingDeck(false);
    }
  };

  // Level 3: Gemini AI Coach state (backend-only via protected proxy, A+B+C)
  const [aiStatus, setAiStatus] = useState<AiBackendStatus | null>(null);
  const [aiMode, setAiMode] = useState<AiAnalysisMode>('deep');
  const [aiGoal, setAiGoal] = useState<AiReviewGoal>('balance');
  const [aiTargetBracket, setAiTargetBracket] = useState<1 | 2 | 3 | 4 | 5>(
    bracketReport?.bracket || 3
  );
  const [aiPreferVault, setAiPreferVault] = useState(true);
  const [aiBudgetEur, setAiBudgetEur] = useState<number | null>(null);
  const [aiShowAdvanced, setAiShowAdvanced] = useState(false);
  const [aiUserNotes, setAiUserNotes] = useState('');
  const [aiLockedCards, setAiLockedCards] = useState<string[]>([]);
  const [lockPickerQuery, setLockPickerQuery] = useState('');
  const [aiLoading, setAiLoading] = useState(false);
  const [aiProgress, setAiProgress] = useState<AiProgressEvent | null>(null);
  const [aiError, setAiError] = useState<string | null>(null);
  const [aiResult, setAiResult] = useState<AiDeckReviewResult | null>(null);
  const [appliedSwapIds, setAppliedSwapIds] = useState<Set<string>>(() => new Set());
  const [selectedSwapIds, setSelectedSwapIds] = useState<Set<string>>(() => new Set());
  const [rerollingSwapId, setRerollingSwapId] = useState<string | null>(null);
  const [rerollMenuSwapId, setRerollMenuSwapId] = useState<string | null>(null);
  const [dismissedAddHistory, setDismissedAddHistory] = useState<string[]>([]);
  const [followupHistory, setFollowupHistory] = useState<AiFollowupTurn[]>([]);
  const [followupInput, setFollowupInput] = useState('');
  const [followupLoading, setFollowupLoading] = useState(false);
  const aiReqIdRef = useRef(0);
  const aiAbortRef = useRef<AbortController | null>(null);
  const rerollReqIdRef = useRef(0);
  const rerollAbortRef = useRef<AbortController | null>(null);
  const followupReqIdRef = useRef(0);
  const followupAbortRef = useRef<AbortController | null>(null);
  const deckIdRef = useRef(deck.id);
  const mountedRef = useRef(true);

  useEffect(() => {
    deckIdRef.current = deck.id;
  }, [deck.id]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      scryfallMoreAbortRef.current?.abort();
      aiAbortRef.current?.abort();
      rerollAbortRef.current?.abort();
      followupAbortRef.current?.abort();
    };
  }, []);

  useEffect(() => {
    if (!isActive || aiStatus !== null) return;
    let alive = true;
    checkAiBackendStatus()
      .then((st) => {
        if (alive) setAiStatus(st);
      })
      .catch(() => {
        // ignore status check error
      });
    return () => {
      alive = false;
    };
  }, [isActive, aiStatus]);

  useEffect(() => {
    aiAbortRef.current?.abort();
    aiAbortRef.current = null;
    rerollAbortRef.current?.abort();
    rerollAbortRef.current = null;
    followupAbortRef.current?.abort();
    followupAbortRef.current = null;
    aiReqIdRef.current++;
    rerollReqIdRef.current++;
    followupReqIdRef.current++;
    setAiResult(null);
    setAiError(null);
    setAiLoading(false);
    setAiProgress(null);
    setAppliedSwapIds(new Set());
    setSelectedSwapIds(new Set());
    setAiLockedCards([]);
    setLockPickerQuery('');
    setRerollingSwapId(null);
    setRerollMenuSwapId(null);
    setDismissedAddHistory([]);
    setFollowupHistory([]);
    setFollowupInput('');
    setFollowupLoading(false);
    setAiTargetBracket(bracketReport?.bracket || 3);
    if (deck.format !== 'Commander' && aiGoal === 'bracket') {
      setAiGoal('balance');
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [deck.id, deck.format]);

  const buildCurrentAiOptions = (forceRefresh = false, signal?: AbortSignal) => ({
    goal: aiGoal,
    archetype,
    analysisMode: aiMode,
    targetBracket: aiGoal === 'bracket' ? aiTargetBracket : undefined,
    preferVault: aiPreferVault || aiGoal === 'vault_only',
    budgetMaxEur: aiBudgetEur,
    userNotes: aiUserNotes,
    lockedCardNames: aiLockedCards,
    comboScan,
    gcSet,
    forceRefresh,
    signal,
  });

  const handleRunAiReview = async (forceRefresh = false) => {
    if (playabilityReport.totalDeckCards === 0) {
      onNotify('Aggiungi almeno una carta al mazzo prima di avviare il Coach AI.', 'warning');
      return;
    }
    aiAbortRef.current?.abort();
    rerollAbortRef.current?.abort();
    rerollAbortRef.current = null;
    followupAbortRef.current?.abort();
    followupAbortRef.current = null;
    const controller = new AbortController();
    aiAbortRef.current = controller;
    const reqId = ++aiReqIdRef.current;
    const reqDeckId = deck.id;
    setAiLoading(true);
    setAiError(null);
    setAiProgress({
      stage: aiMode === 'deep' ? 'planning' : 'reasoning',
      message:
        aiMode === 'deep'
          ? 'Avvio analisi profonda (Diagnosi + Ricerca Scryfall live)...'
          : 'Analisi AI Coach in corso...',
    });
    try {
      const res = await runAiDeckReview(
        deck,
        collection,
        balanceReport,
        playabilityReport,
        bracketReport,
        {
          ...buildCurrentAiOptions(forceRefresh, controller.signal),
          onProgress: (ev) => {
            if (mountedRef.current && reqId === aiReqIdRef.current && reqDeckId === deckIdRef.current) {
              setAiProgress(ev);
            }
          },
        },
        priceSettings
      );
      if (!mountedRef.current || reqId !== aiReqIdRef.current || reqDeckId !== deckIdRef.current) return;
      setAiResult(res);
      setAppliedSwapIds(new Set());
      setRerollMenuSwapId(null);
      setDismissedAddHistory([]);
      setFollowupHistory([]);
      // Auto-select all clean, verified, legal, in-budget swaps whose cut card is present in live mainboard
      const liveDeckNow = useVaultStore.getState().decks.find((d) => d.id === reqDeckId) || deck;
      const liveMainKeys = new Set<string>();
      for (const c of liveDeckNow.mainboard) {
        for (const k of getCardNameKeys(c.name)) liveMainKeys.add(k);
      }
      setSelectedSwapIds(
        new Set(
          res.swaps
            .filter((s) => {
              if (!s.verifiedOnScryfall || !s.legalityOk || s.alreadyInDeck || s.lockedWarning || s.comboWarning) {
                return false;
              }
              if (s.cutName) {
                const cutNorm = normalizeCardName(s.cutName);
                const cutFront = cutNorm.includes('//') ? cutNorm.split('//')[0].trim() : cutNorm;
                if (!liveMainKeys.has(cutNorm) && !liveMainKeys.has(cutFront)) return false;
              }
              return true;
            })
            .map((s) => s.id)
        )
      );
      if (res.cached) {
        onNotify('Analisi AI caricata dalla cache locale (0 quota consumata).', 'info');
      } else {
        const repairNote =
          res.meta && res.meta.repairedCount > 0
            ? ` • ${res.meta.repairedCount} auto-ripari`
            : '';
        onNotify(`Revisione AI completata con ${res.modelUsed}${repairNote}!`, 'success');
      }
    } catch (err) {
      if (!mountedRef.current || reqId !== aiReqIdRef.current) return;
      const isTimeout = err instanceof Error && err.name === 'TimeoutError';
      if (!isTimeout && isAbortError(err)) return;
      const msg = isTimeout
        ? 'Richiesta AI scaduta (timeout). Il server sta impiegando troppo tempo: riprova tra qualche secondo.'
        : (err as Error).message || 'Errore durante la revisione AI.';
      setAiError(msg);
    } finally {
      if (mountedRef.current && reqId === aiReqIdRef.current) {
        setAiLoading(false);
        setAiProgress(null);
      }
    }
  };

  const handleRerollSwap = async (
    swap: VerifiedAiSwap,
    rejectReason: string,
    keepSameCut: boolean
  ) => {
    if (!aiResult || rerollingSwapId) return;
    const reqDeckId = deck.id;
    const reqReviewGen = aiReqIdRef.current;
    rerollAbortRef.current?.abort();
    const rerollController = new AbortController();
    rerollAbortRef.current = rerollController;
    const rerollReqId = ++rerollReqIdRef.current;
    setRerollingSwapId(swap.id);
    setRerollMenuSwapId(null);
    const nextDismissed = Array.from(new Set([...dismissedAddHistory, swap.addName]));
    try {
      const existingAdds = aiResult.swaps.map((s) => s.addName);
      const existingCuts = aiResult.swaps
        .filter((s) => s.id !== swap.id && s.cutName)
        .map((s) => s.cutName);
      const res = await rerollSingleAiSwap({
        deck,
        collection,
        balanceReport,
        playabilityReport,
        bracketReport,
        options: buildCurrentAiOptions(true, rerollController.signal),
        rejectedSwap: swap,
        rejectReason,
        keepSameCut,
        excludeAddNames: Array.from(new Set([...nextDismissed, ...existingAdds])),
        existingCutNames: existingCuts,
        priceSettings,
      });
      if (
        !mountedRef.current ||
        reqDeckId !== deckIdRef.current ||
        reqReviewGen !== aiReqIdRef.current ||
        rerollReqId !== rerollReqIdRef.current
      ) {
        return;
      }
      if (!res.swap) {
        onNotify(res.note || 'Nessuna alternativa valida trovata per questo swap. Riprova.', 'warning');
        return;
      }
      const newSwap: VerifiedAiSwap = {
        ...res.swap,
        id: `aiswap_reroll_${Date.now()}_${normalizeCardName(res.swap.addName)}`,
      };
      setDismissedAddHistory(nextDismissed);
      setAiResult((prev) =>
        prev
          ? {
              ...prev,
              swaps: prev.swaps.map((s) => (s.id === swap.id ? newSwap : s)),
            }
          : prev
      );
      setSelectedSwapIds((prev) => {
        const next = new Set(prev);
        next.delete(swap.id);
        if (
          newSwap.verifiedOnScryfall &&
          newSwap.legalityOk &&
          !newSwap.alreadyInDeck &&
          !newSwap.lockedWarning &&
          !newSwap.comboWarning &&
          (!newSwap.cutName || doesCutExistLive(newSwap.cutName))
        ) {
          next.add(newSwap.id);
        }
        return next;
      });
      onNotify(`Nuova alternativa proposta: "${newSwap.addName}"!`, 'success');
    } catch (err) {
      const isTimeout = err instanceof Error && err.name === 'TimeoutError';
      if (
        mountedRef.current &&
        reqDeckId === deckIdRef.current &&
        rerollReqId === rerollReqIdRef.current &&
        (isTimeout || !isAbortError(err))
      ) {
        onNotify(
          isTimeout
            ? 'Tempo scaduto durante la rigenerazione dello swap. Riprova tra poco.'
            : (err as Error).message || 'Errore durante la rigenerazione dello swap.',
          'error'
        );
      }
    } finally {
      if (rerollAbortRef.current === rerollController) {
        rerollAbortRef.current = null;
      }
      if (mountedRef.current && reqDeckId === deckIdRef.current && rerollReqId === rerollReqIdRef.current) {
        setRerollingSwapId(null);
      }
    }
  };

  const handleAskFollowup = async (customQuestion?: string) => {
    const q = (customQuestion ?? followupInput).trim();
    if (!q || !aiResult || followupLoading) return;
    const reqDeckId = deck.id;
    const reqReviewGen = aiReqIdRef.current;
    followupAbortRef.current?.abort();
    const followupController = new AbortController();
    followupAbortRef.current = followupController;
    const followupReqId = ++followupReqIdRef.current;
    setFollowupLoading(true);
    setFollowupInput('');
    const nextHist: AiFollowupTurn[] = [...followupHistory, { role: 'user', text: q }];
    setFollowupHistory(nextHist);
    try {
      const res = await askAiDeckFollowup({
        deck,
        collection,
        balanceReport,
        playabilityReport,
        bracketReport,
        options: buildCurrentAiOptions(false, followupController.signal),
        review: aiResult,
        history: followupHistory,
        question: q,
      });
      if (
        !mountedRef.current ||
        reqDeckId !== deckIdRef.current ||
        reqReviewGen !== aiReqIdRef.current ||
        followupReqId !== followupReqIdRef.current
      ) {
        return;
      }
      setFollowupHistory([
        ...nextHist,
        {
          role: 'assistant',
          text: res.answer,
          suggestedCards: res.suggestedCards,
        },
      ]);
    } catch (err) {
      if (!mountedRef.current || reqDeckId !== deckIdRef.current || followupReqId !== followupReqIdRef.current) return;
      const isTimeout = err instanceof Error && err.name === 'TimeoutError';
      if (!isTimeout && isAbortError(err)) return;
      setFollowupHistory([
        ...nextHist,
        {
          role: 'assistant',
          text: `⚠ ${
            isTimeout
              ? 'Tempo scaduto nella risposta del Coach AI. Riprova tra poco.'
              : (err as Error).message || 'Impossibile rispondere al momento.'
          }`,
        },
      ]);
    } finally {
      if (followupAbortRef.current === followupController) {
        followupAbortRef.current = null;
      }
      if (mountedRef.current && reqDeckId === deckIdRef.current && followupReqId === followupReqIdRef.current) {
        setFollowupLoading(false);
      }
    }
  };

  const toggleLockedCard = (cardName: string) => {
    setAiLockedCards((prev) =>
      prev.includes(cardName) ? prev.filter((n) => n !== cardName) : [...prev, cardName].slice(0, 30)
    );
  };

  const lockPickerCandidates = useMemo(() => {
    const q = lockPickerQuery.trim().toLowerCase();
    if (!q) return [];
    const seen = new Set<string>();
    return deck.mainboard
      .filter((c) => {
        if (aiLockedCards.includes(c.name)) return false;
        const k = normalizeCardName(c.name);
        if (seen.has(k)) return false;
        seen.add(k);
        return c.name.toLowerCase().includes(q) || (c.printedName || '').toLowerCase().includes(q);
      })
      .slice(0, 6);
  }, [deck.mainboard, lockPickerQuery, aiLockedCards]);

  const toggleSwapSelected = (swapId: string) => {
    setSelectedSwapIds((prev) => {
      const next = new Set(prev);
      if (next.has(swapId)) next.delete(swapId);
      else next.add(swapId);
      return next;
    });
  };

  const isSwapAlreadyMaxedLive = (swap: VerifiedAiSwap): boolean => {
    if (!swap.addCard) return swap.alreadyInDeck;
    if (isBasicLandName(swap.addCard.name)) return false;
    const norm = normalizeCardName(swap.addCard.name);
    const front = norm.includes('//') ? norm.split('//')[0].trim() : norm;
    const inDeck = Math.max(liveDeckCounts.get(norm) || 0, liveDeckCounts.get(front) || 0);
    const maxAllowed = getMaxAllowedCopiesForCard(swap.addCard, deck.format);
    return inDeck >= maxAllowed;
  };

  const doesCutExistLive = (cutName?: string): boolean => {
    if (!cutName) return false;
    const norm = normalizeCardName(cutName);
    const front = norm.includes('//') ? norm.split('//')[0].trim() : norm;
    return liveMainboardNames.has(norm) || liveMainboardNames.has(front);
  };

  const selectedPendingSwaps = useMemo(() => {
    if (!aiResult) return [];
    return aiResult.swaps.filter(
      (sw) =>
        selectedSwapIds.has(sw.id) &&
        !appliedSwapIds.has(sw.id) &&
        sw.verifiedOnScryfall &&
        sw.legalityOk &&
        !isSwapAlreadyMaxedLive(sw) &&
        (!sw.cutName || doesCutExistLive(sw.cutName))
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [aiResult, selectedSwapIds, appliedSwapIds, liveDeckCounts, liveMainboardNames, deck.format]);

  const swapSimulation = useMemo(() => {
    if (!isActive || !aiResult || selectedPendingSwaps.length === 0) return null;
    return simulateSwapsImpact(deck, selectedPendingSwaps, {
      archetype,
      playabilityBefore: playabilityReport,
      balanceBefore: balanceReport,
      bracketBefore: bracketReport,
      gcSet,
      comboScan,
    });
  }, [isActive, aiResult, selectedPendingSwaps, deck, archetype, playabilityReport, balanceReport, bracketReport, gcSet, comboScan]);

  const handleApplySelectedSwapsBatch = async () => {
    if (mutatingDeck || selectedPendingSwaps.length === 0) return;
    setMutatingDeck(true);
    try {
      const liveDeck = useVaultStore.getState().decks.find((d) => d.id === deck.id) || deck;
      let nextMain = liveDeck.mainboard.map((c) => ({ ...c }));
      const nextMaybe = liveDeck.maybeboard.map((c) => ({ ...c }));
      const newlyApplied: string[] = [];
      let skippedMissingCut = 0;
      let skippedCopyLimit = 0;

      const fixedZoneCounts = new Map<string, number>();
      for (const c of [
        ...(liveDeck.commander ? [liveDeck.commander] : []),
        ...(liveDeck.partnerCommander ? [liveDeck.partnerCommander] : []),
        ...(liveDeck.sideboard || []),
      ]) {
        const q = c.qty || 1;
        for (const k of getCardNameKeys(c.name)) {
          fixedZoneCounts.set(k, (fixedZoneCounts.get(k) || 0) + q);
        }
      }

      for (const sw of selectedPendingSwaps) {
        if (!sw.addCard || !sw.legalityOk) continue;
        const addNorm = normalizeCardName(sw.addCard.name);
        const addFront = addNorm.includes('//') ? addNorm.split('//')[0].trim() : addNorm;

        // Check live limit across commander + partner + sideboard + working nextMain
        if (!isBasicLandName(sw.addCard.name)) {
          const maxAllowed = getMaxAllowedCopiesForCard(sw.addCard, liveDeck.format);
          const curMainQty = nextMain
            .filter((c) => {
              const cn = normalizeCardName(c.name);
              const cf = cn.includes('//') ? cn.split('//')[0].trim() : cn;
              return cn === addNorm || cf === addFront;
            })
            .reduce((s, c) => s + (c.qty || 1), 0);
          const fixedQty = Math.max(fixedZoneCounts.get(addNorm) || 0, fixedZoneCounts.get(addFront) || 0);
          if (curMainQty + fixedQty >= maxAllowed) {
            skippedCopyLimit++;
            continue;
          }
        }

        if (sw.cutName) {
          const cutNorm = normalizeCardName(sw.cutName);
          const cutFront = cutNorm.includes('//') ? cutNorm.split('//')[0].trim() : cutNorm;
          const cutIdx = nextMain.findIndex((c) => {
            const cn = normalizeCardName(c.name);
            const cf = cn.includes('//') ? cn.split('//')[0].trim() : cn;
            return cn === cutNorm || cf === cutFront;
          });
          if (cutIdx < 0) {
            // Skip swap if target cut card was already depleted by a prior swap or missing from mainboard
            skippedMissingCut++;
            continue;
          }
          const target = nextMain[cutIdx];
          if ((target.qty || 1) > 1) {
            nextMain[cutIdx] = { ...target, qty: target.qty - 1 };
          } else {
            nextMain = nextMain.filter((_, i) => i !== cutIdx);
          }
          const tNorm = normalizeCardName(target.name);
          const mIdx = nextMaybe.findIndex((c) => normalizeCardName(c.name) === tNorm);
          if (mIdx >= 0) {
            nextMaybe[mIdx] = { ...nextMaybe[mIdx], qty: (nextMaybe[mIdx].qty || 1) + 1 };
          } else {
            nextMaybe.push({ ...target, id: generateId('dc'), qty: 1 });
          }
        }

        const existIdx = nextMain.findIndex((c) => {
          const cn = normalizeCardName(c.name);
          const cf = cn.includes('//') ? cn.split('//')[0].trim() : cn;
          return cn === addNorm || cf === addFront;
        });
        if (existIdx >= 0) {
          nextMain[existIdx] = { ...nextMain[existIdx], qty: (nextMain[existIdx].qty || 1) + 1 };
        } else {
          nextMain.push({ ...sw.addCard, id: generateId('dc'), qty: 1 });
        }
        newlyApplied.push(sw.id);
      }

      if (newlyApplied.length > 0) {
        await onSaveDeck({ ...liveDeck, mainboard: nextMain, maybeboard: nextMaybe });
        setAppliedSwapIds((prev) => new Set([...prev, ...newlyApplied]));
        if (skippedMissingCut > 0) {
          onNotify(
            `Applicati ${newlyApplied.length} swap (${skippedMissingCut} saltati perché la carta da togliere non è più nel Mainboard).`,
            'warning'
          );
        } else if (skippedCopyLimit > 0) {
          onNotify(
            `Applicati ${newlyApplied.length} swap (${skippedCopyLimit} saltati per limite copie raggiunto).`,
            'warning'
          );
        } else {
          onNotify(`${newlyApplied.length} swap applicati atomicamente al mazzo!`, 'success');
        }
      } else if (skippedMissingCut > 0) {
        onNotify(
          'Nessuno swap applicato: le carte da tagliare non sono più nel Mainboard.',
          'warning'
        );
      } else if (skippedCopyLimit > 0) {
        onNotify(
          'Nessuno swap applicato: le carte da aggiungere sono già al limite di copie.',
          'warning'
        );
      } else {
        onNotify('Nessuno swap applicabile al momento.', 'info');
      }
    } catch (err) {
      onNotify((err as Error).message || 'Errore durante l’applicazione del pacchetto di swap.', 'error');
    } finally {
      setMutatingDeck(false);
    }
  };

  const handleApplySwap = async (swap: VerifiedAiSwap) => {
    if (mutatingDeck) return;
    if (!swap.addCard) {
      onNotify('Carta non verificata su Scryfall: cercala manualmente nel builder.', 'warning');
      return;
    }
    if (isSwapAlreadyMaxedLive(swap)) {
      onNotify(`"${swap.addCard.name}" è già al limite di copie nel mazzo.`, 'info');
      return;
    }

    setMutatingDeck(true);
    try {
      const liveDeck = useVaultStore.getState().decks.find((d) => d.id === deck.id) || deck;
      let nextMain = [...liveDeck.mainboard];
      const nextMaybe = [...liveDeck.maybeboard];
      let actualCutName: string | null = null;

      // 1. Move cut card to Maybeboard if actually present in live mainboard (supporting DFC front-face match)
      if (swap.cutName) {
        const cutNorm = normalizeCardName(swap.cutName);
        const cutFront = cutNorm.includes('//') ? cutNorm.split('//')[0].trim() : cutNorm;
        const cutIdx = nextMain.findIndex((c) => {
          const cn = normalizeCardName(c.name);
          const cf = cn.includes('//') ? cn.split('//')[0].trim() : cn;
          return cn === cutNorm || cf === cutFront;
        });
        if (cutIdx < 0) {
          const rule = FORMAT_RULES[liveDeck.format] || FORMAT_RULES.Casual;
          if (rule.exactMain) {
            onNotify(
              `"${swap.cutName}" non è più nel Mainboard: impossibile completare lo swap 1-per-1 senza superare il limite di ${rule.exactMain} carte.`,
              'warning'
            );
            return;
          }
        } else {
          const target = nextMain[cutIdx];
          actualCutName = target.name;
          if ((target.qty || 1) > 1) {
            nextMain[cutIdx] = { ...target, qty: target.qty - 1 };
          } else {
            nextMain = nextMain.filter((_, i) => i !== cutIdx);
          }
          const targetNorm = normalizeCardName(target.name);
          const mIdx = nextMaybe.findIndex((c) => normalizeCardName(c.name) === targetNorm);
          if (mIdx >= 0) {
            nextMaybe[mIdx] = { ...nextMaybe[mIdx], qty: (nextMaybe[mIdx].qty || 1) + 1 };
          } else {
            nextMaybe.push({ ...target, id: generateId('dc'), qty: 1 });
          }
        }
      }

      // 2. Add new verified card into Mainboard
      const addNorm = normalizeCardName(swap.addCard.name);
      const addFront = addNorm.includes('//') ? addNorm.split('//')[0].trim() : addNorm;
      const existingAddIdx = nextMain.findIndex((c) => {
        const cn = normalizeCardName(c.name);
        const cf = cn.includes('//') ? cn.split('//')[0].trim() : cn;
        return cn === addNorm || cf === addFront;
      });
      if (existingAddIdx >= 0) {
        nextMain[existingAddIdx] = {
          ...nextMain[existingAddIdx],
          qty: (nextMain[existingAddIdx].qty || 1) + 1,
        };
      } else {
        nextMain.push({ ...swap.addCard, id: generateId('dc'), qty: 1 });
      }

      await onSaveDeck({ ...liveDeck, mainboard: nextMain, maybeboard: nextMaybe });
      setAppliedSwapIds((prev) => new Set(prev).add(swap.id));
      onNotify(
        actualCutName
          ? `Swap applicato: "${actualCutName}" → Maybeboard, +"${swap.addCard.name}" in Mainboard!`
          : `"${swap.addCard.name}" aggiunta in Mainboard!`,
        'success'
      );
    } catch (err) {
      onNotify((err as Error).message || 'Errore durante l\'applicazione dello swap.', 'error');
    } finally {
      setMutatingDeck(false);
    }
  };

  const scoreColor =
    balanceReport.score >= 82
      ? 'text-emerald-300 border-emerald-500/40 bg-emerald-500/15'
      : balanceReport.score >= 65
      ? 'text-sky-300 border-sky-500/40 bg-sky-500/15'
      : balanceReport.score >= 50
      ? 'text-amber-300 border-amber-500/40 bg-amber-500/15'
      : 'text-rose-300 border-rose-500/40 bg-rose-500/15';

  const activeModalIndex = useMemo(
    () => (modalState ? visibleSuggestions.findIndex((s) => s.id === modalState.suggestionId) : -1),
    [modalState, visibleSuggestions]
  );
  const activeModalSuggestion =
    activeModalIndex >= 0 ? visibleSuggestions[activeModalIndex] : null;

  useEffect(() => {
    if (modalState && !activeModalSuggestion) {
      setModalState(null);
    }
  }, [modalState, activeModalSuggestion]);

  const getSuggestionDeckQty = (name: string): number =>
    Math.max(0, ...getCardNameKeys(name).map((k) => liveDeckCounts.get(k) || 0));

  const getSuggestionMaybeQty = (name: string): number =>
    Math.max(0, ...getCardNameKeys(name).map((k) => liveMaybeCounts.get(k) || 0));

  const toggleFlipSuggestion = (id: string) => {
    setFlippedSuggestionIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  return (
    <div className="space-y-5">
      {/* ================= HERO: HEALTH SCORE & ARCHETYPE ================= */}
      <section className="vault-panel rounded-2xl p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-4">
            <div
              className={`w-16 h-16 rounded-2xl border-2 flex flex-col items-center justify-center shrink-0 ${scoreColor}`}
            >
              <span className="font-display text-2xl font-bold leading-none">
                {balanceReport.score}
              </span>
              <span className="text-[10px] font-bold uppercase opacity-80">
                Grado {balanceReport.grade}
              </span>
            </div>
            <div className="space-y-1">
              <div className="text-[11px] font-bold uppercase tracking-wider text-amber-300">
                💡 Motore Consigli & Bilanciamento
              </div>
              <h2 className="font-display text-xl font-bold text-white">
                {balanceReport.summaryLabel}
              </h2>
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-400">
                <span>
                  Terre consigliate:{' '}
                  <strong className="text-white">
                    {balanceReport.recommendedLands.min}–{balanceReport.recommendedLands.max}
                  </strong>{' '}
                  (ideale {balanceReport.recommendedLands.ideal})
                </span>
                <span>•</span>
                <span>
                  Mani tenibili (2–4 terre):{' '}
                  <strong className="text-emerald-300">
                    {playabilityReport.probKeepableOpening}%
                  </strong>
                </span>
                <span>•</span>
                <span>
                  Giocate T1–T2:{' '}
                  <strong className="text-indigo-300">{balanceReport.earlyPlaysCount}</strong>
                </span>
                {balanceReport.tappedLandsCount > 0 && (
                  <>
                    <span>•</span>
                    <span>
                      Terre tappate:{' '}
                      <strong
                        className={
                          balanceReport.tappedLandsPct >= 38 ? 'text-amber-300' : 'text-slate-200'
                        }
                      >
                        {balanceReport.tappedLandsCount} ({balanceReport.tappedLandsPct}%)
                      </strong>
                    </span>
                  </>
                )}
              </div>
            </div>
          </div>

          <div className="flex flex-wrap gap-2 text-[11px]">
            <span className="px-2.5 py-1 rounded-xl bg-slate-900 border border-slate-800 text-slate-300">
              🔍 Tutori: <strong className="text-white">{balanceReport.tutorsCount}</strong>
            </span>
            <span className="px-2.5 py-1 rounded-xl bg-slate-900 border border-slate-800 text-slate-300">
              ♻️ Ricorsione: <strong className="text-white">{balanceReport.recursionCount}</strong>
            </span>
            <span className="px-2.5 py-1 rounded-xl bg-slate-900 border border-slate-800 text-slate-300">
              ⏱️ CMC 5+: <strong className="text-white">{balanceReport.highCmcCount}</strong>
            </span>
          </div>
        </div>

        {/* Archetype Profile Switcher */}
        <div className="pt-3 border-t border-slate-800/80 space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <span className="text-slate-400 font-semibold">
              Profilo Archetipo (adatta i target di terre, ramp, rimozioni e curva):
            </span>
            <span className="text-[11px] text-slate-400">
              {ARCHETYPE_LABELS[archetype].desc}
            </span>
          </div>
          <div className="flex flex-wrap gap-1.5">
            {(Object.keys(ARCHETYPE_LABELS) as DeckArchetype[]).map((key) => {
              const item = ARCHETYPE_LABELS[key];
              const active = archetype === key;
              return (
                <button
                  key={key}
                  type="button"
                  onClick={() => onArchetypeChange(key)}
                  className={`px-3 py-1.5 rounded-xl text-xs font-semibold border transition cursor-pointer ${
                    active
                      ? 'bg-indigo-600 border-indigo-400 text-white shadow'
                      : 'bg-slate-900/90 border-slate-800 text-slate-300 hover:border-slate-600'
                  }`}
                >
                  {item.icon} {item.label}
                </button>
              );
            })}
          </div>
        </div>
      </section>

      {/* ================= LEVEL 1: MULTI-ROLE BARS + DIAGNOSTICS ================= */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-5 items-start">
        {/* Role Targets Breakdown */}
        <section className="vault-panel rounded-2xl p-5 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <div>
              <h3 className="font-display text-base font-bold text-white">
                1. Ruoli Strategici (Multi-Tag)
              </h3>
              <p className="text-[11px] text-slate-400">
                Una carta può coprire più ruoli (es. Ramp + Pescata). Clicca una barra per ispezionare le carte contate.
              </p>
            </div>
          </div>

          <div className="space-y-2.5">
            {balanceReport.categories.map((cat) => {
              const isOpen = expandedRole === cat.key;
              const scaleMax = Math.max(cat.max + 3, cat.count + 1, 1);
              const barPct = Math.min(100, Math.round((cat.count / scaleMax) * 100));
              const minMarkerPct = Math.min(100, Math.round((cat.min / scaleMax) * 100));
              const maxMarkerPct = Math.min(100, Math.round((cat.max / scaleMax) * 100));

              const badgeClass =
                cat.status === 'low'
                  ? 'bg-rose-500/20 text-rose-200 border-rose-500/40'
                  : cat.status === 'high'
                  ? 'bg-amber-500/20 text-amber-200 border-amber-500/40'
                  : 'bg-emerald-500/15 text-emerald-200 border-emerald-500/35';

              return (
                <div
                  key={cat.key}
                  className="rounded-xl bg-slate-900/75 border border-slate-800/90 overflow-hidden"
                >
                  <button
                    type="button"
                    onClick={() => setExpandedRole(isOpen ? null : cat.key)}
                    className="w-full p-3 text-left hover:bg-white/[0.03] transition cursor-pointer space-y-2"
                  >
                    <div className="flex items-center justify-between gap-2 text-xs">
                      <span className="font-semibold text-slate-100 flex items-center gap-1.5">
                        <span>{cat.icon}</span>
                        <span>{cat.label}</span>
                        {cat.optional && (
                          <span className="text-[10px] text-slate-500 font-normal">(opz.)</span>
                        )}
                      </span>
                      <div className="flex items-center gap-2">
                        <span className="font-mono font-bold text-white">
                          {cat.count}
                          <span className="text-slate-500 font-normal">
                            {' '}
                            / {cat.min}–{cat.max}
                          </span>
                        </span>
                        <span
                          className={`px-1.5 py-0.5 rounded-md border text-[10px] font-bold ${badgeClass}`}
                        >
                          {cat.status === 'low'
                            ? `-${cat.min - cat.count}`
                            : cat.status === 'high'
                            ? `+${cat.count - cat.max}`
                            : 'OK'}
                        </span>
                        {isOpen ? (
                          <ChevronUp className="w-3.5 h-3.5 text-slate-400" />
                        ) : (
                          <ChevronDown className="w-3.5 h-3.5 text-slate-400" />
                        )}
                      </div>
                    </div>

                    {/* Visual Target Bar with Optimal Band */}
                    <div className="relative h-2.5 rounded-full bg-slate-950 overflow-hidden border border-slate-800">
                      {/* Optimal Zone Marker */}
                      <div
                        className="absolute top-0 bottom-0 bg-emerald-400/15 border-x border-emerald-400/35"
                        style={{
                          left: `${minMarkerPct}%`,
                          width: `${Math.max(3, maxMarkerPct - minMarkerPct)}%`,
                        }}
                      />
                      {/* Actual Fill */}
                      <div
                        className="h-full rounded-full transition-all duration-300"
                        style={{
                          width: `${barPct}%`,
                          backgroundColor:
                            cat.status === 'low'
                              ? '#f43f5e'
                              : cat.status === 'high'
                              ? '#fbbf24'
                              : cat.color,
                        }}
                      />
                    </div>
                  </button>

                  {isOpen && (
                    <div className="px-3 pb-3 pt-1 border-t border-slate-800/80 space-y-2.5 text-[11px]">
                      <p className="text-slate-400">{cat.hint}</p>

                      {cat.cards.length > 0 ? (
                        <div className="flex flex-wrap gap-1.5 max-h-36 overflow-y-auto">
                          {cat.cards.map((c) => (
                            <span
                              key={`${cat.key}-${c.id}`}
                              className="px-2 py-0.5 rounded-lg bg-slate-950 border border-slate-800 text-slate-200 inline-flex items-center gap-1"
                            >
                              {c.qty > 1 && <span className="text-indigo-300 font-mono">{c.qty}x</span>}
                              <span>{c.name}</span>
                            </span>
                          ))}
                        </div>
                      ) : (
                        <div className="text-slate-500 italic">
                          Nessuna carta rilevata in questa categoria.
                        </div>
                      )}

                      <div className="flex flex-wrap items-center gap-2 pt-1">
                        {cat.builderRoleFilter && (
                          <button
                            type="button"
                            onClick={() => onJumpToBuilderRole(cat.builderRoleFilter!)}
                            className="px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 inline-flex items-center gap-1 cursor-pointer"
                          >
                            <Filter className="w-3 h-3" /> Filtra nel Builder
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => jumpToFinder({ role: cat.key })}
                          className="px-2.5 py-1 rounded-lg bg-indigo-600/25 hover:bg-indigo-600/40 border border-indigo-400/35 text-indigo-200 font-semibold inline-flex items-center gap-1 cursor-pointer"
                        >
                          <Sparkles className="w-3 h-3" /> Trova carte {cat.label.split(' ')[0]} →
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </section>

        {/* Prioritized Diagnostic Issues */}
        <section className="vault-panel rounded-2xl p-5 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <div>
              <h3 className="font-display text-base font-bold text-white">
                2. Diagnosi Manabase, Curva & Regole
              </h3>
              <p className="text-[11px] text-slate-400">
                Incrocia ruoli, simboli di mana vs fonti colore, screw/flood e giocabilità in curva.
              </p>
            </div>
          </div>

          <div className="space-y-2.5 max-h-[520px] overflow-y-auto pr-1 av-untrap-scroll">
            {balanceReport.issues.map((issue) => {
              const style =
                issue.severity === 'error'
                  ? 'bg-rose-500/10 border-rose-500/35 text-rose-100'
                  : issue.severity === 'warn'
                  ? 'bg-amber-500/10 border-amber-500/35 text-amber-100'
                  : issue.severity === 'info'
                  ? 'bg-sky-500/10 border-sky-500/30 text-sky-100'
                  : 'bg-emerald-500/10 border-emerald-500/30 text-emerald-100';

              return (
                <div key={issue.id} className={`p-3 rounded-xl border space-y-1.5 text-xs ${style}`}>
                  <div className="flex items-start justify-between gap-2">
                    <div className="font-semibold flex items-center gap-1.5">
                      {issue.severity === 'error' || issue.severity === 'warn' ? (
                        <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                      ) : issue.severity === 'ok' ? (
                        <CheckCircle2 className="w-3.5 h-3.5 shrink-0 text-emerald-400" />
                      ) : (
                        <Info className="w-3.5 h-3.5 shrink-0 text-sky-400" />
                      )}
                      {issue.actionableColor && (
                        <ManaPip symbol={issue.actionableColor} size="xs" />
                      )}
                      <span>{issue.title}</span>
                    </div>
                    {issue.actionableRole && (
                      <button
                        type="button"
                        onClick={() =>
                          jumpToFinder({
                            role: issue.actionableRole!,
                            color: issue.actionableColor,
                          })
                        }
                        className="px-2 py-0.5 mobile-tablet:px-2.5 mobile-tablet:py-1.5 rounded-lg bg-black/30 hover:bg-black/50 border border-white/15 text-[10px] mobile-tablet:text-[11px] font-semibold shrink-0 inline-flex items-center gap-1 cursor-pointer"
                      >
                        Risolvi <ArrowRight className="w-3 h-3" />
                      </button>
                    )}
                  </div>
                  <p className="text-[11px] opacity-90 leading-relaxed">{issue.detail}</p>
                </div>
              );
            })}
          </div>
        </section>
      </div>

      {/* ================= LEVEL 2: SMART SUGGESTIONS (€0: VAULT + SCRYFALL) & CUT CANDIDATES ================= */}
      <div ref={finderRef} className="grid grid-cols-1 xl:grid-cols-[1.65fr_1fr] gap-5 items-start">
        {/* Vault & Scryfall Suggestion Finder */}
        <section className="vault-panel rounded-2xl p-5 space-y-4">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <h3 className="font-display text-base font-bold text-white">
                3. Suggerimenti Smart (Collezione + Scryfall · €0)
              </h3>
              <p className="text-[11px] text-slate-400">
                {slotStatus.canOfferSwap ? (
                  <>
                    Clicca una carta per <strong>visualizzarla completamente</strong> (testo Oracle, edizioni, ruling), aggiungerla, <strong>scegliere quale carta sostituire</strong> o <strong>generare nuove proposte</strong>.
                  </>
                ) : (
                  <>
                    Clicca una carta per <strong>visualizzarla completamente</strong> (testo Oracle, edizioni, ruling), <strong>aggiungerla al mazzo</strong> o <strong>generare nuove proposte</strong>.
                  </>
                )}
              </p>
            </div>

            <div className="inline-flex rounded-xl bg-slate-900 p-1 border border-slate-800 text-xs">
              <button
                type="button"
                onClick={() => setSuggestionSource('vault')}
                className={`px-3 py-1.5 rounded-lg font-semibold flex items-center gap-1.5 cursor-pointer ${
                  suggestionSource === 'vault'
                    ? 'bg-emerald-600 text-white'
                    : 'text-slate-400 hover:text-white'
                }`}
              >
                <Package className="w-3.5 h-3.5" /> Dal tuo Vault ({vaultPool.length})
              </button>
              <button
                type="button"
                onClick={() => setSuggestionSource('scryfall')}
                className={`px-3 py-1.5 rounded-lg font-semibold flex items-center gap-1.5 cursor-pointer ${
                  suggestionSource === 'scryfall'
                    ? 'bg-indigo-600 text-white'
                    : 'text-slate-400 hover:text-white'
                }`}
              >
                <Library className="w-3.5 h-3.5" /> Staple Scryfall
              </button>
            </div>
          </div>

          {/* Free Slot Status Banner when deck is below format target (e.g. 99/100 in Commander) */}
          {slotStatus.freeSlots > 0 && (
            <div className="px-3 py-2 rounded-xl bg-indigo-500/10 border border-indigo-400/30 text-[11px] text-indigo-100 flex flex-wrap items-center justify-between gap-2">
              <span>
                Mazzo a{' '}
                <strong className="text-white">
                  {slotStatus.currentCount}/{slotStatus.targetCount} carte
                </strong>{' '}
                · hai{' '}
                <strong className="text-emerald-300">
                  {slotStatus.freeSlots === 1
                    ? '1 slot libero'
                    : `${slotStatus.freeSlots} slot liberi`}
                </strong>
                : puoi aggiungere direttamente al mazzo senza sostituire carte.
              </span>
            </div>
          )}

          {/* Need, Budget, View Mode & Generate New Proposals Row */}
          <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-800/80 text-xs">
            <div className="flex flex-wrap items-center gap-1.5 phone:w-full av-scroll-tabs">
              {NEED_PILLS.map((p) => {
                const isOn = activeNeed.role === p.role && !activeNeed.color;
                return (
                  <button
                    key={p.role}
                    type="button"
                    onClick={() => setActiveNeed({ role: p.role })}
                    className={`px-2.5 py-1 mobile-tablet:py-2 rounded-lg font-semibold border cursor-pointer ${
                      isOn
                        ? 'bg-indigo-600/30 border-indigo-400 text-indigo-100'
                        : 'bg-slate-900 border-slate-800 text-slate-400 hover:text-white'
                    }`}
                  >
                    {p.icon} {p.label}
                  </button>
                );
              })}

              {balanceReport.deckColors.length > 1 && (
                <div className="inline-flex items-center gap-1 pl-2 ml-1 border-l border-slate-800 phone:border-l-0 phone:pl-0 phone:ml-0">
                  <span className="text-[10px] text-slate-500">Fonti:</span>
                  {balanceReport.deckColors.map((col) => {
                    const isCol = activeNeed.role === 'lands' && activeNeed.color === col;
                    return (
                      <button
                        key={col}
                        type="button"
                        title={`Cerca terre che producono ${MANA_COLOR_NAMES[col] || col}`}
                        onClick={() => setActiveNeed({ role: 'lands', color: col })}
                        className={`p-1 mobile-tablet:p-2 rounded-lg border cursor-pointer ${
                          isCol
                            ? 'bg-amber-500/25 border-amber-400'
                            : 'bg-slate-900 border-slate-800 opacity-75 hover:opacity-100'
                        }`}
                      >
                        <ManaPip symbol={col} size="xs" />
                      </button>
                    );
                  })}
                </div>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              {hasDetectedSynergy && (
                <button
                  type="button"
                  onClick={() => setSynergyMode((v) => !v)}
                  title={`Sinergie rilevate: ${deckSynergyProfile.summaryIt}`}
                  className={`px-2.5 py-1 rounded-lg border text-xs font-semibold inline-flex items-center gap-1 cursor-pointer transition ${
                    synergyMode
                      ? 'bg-fuchsia-500/20 border-fuchsia-400/45 text-fuchsia-200'
                      : 'bg-slate-900 border-slate-700 text-slate-400 hover:text-white'
                  }`}
                >
                  <Zap className="w-3.5 h-3.5" />
                  {synergyMode ? 'Sinergia ON' : 'Solo EDHREC'}
                </button>
              )}

              {suggestionSource === 'scryfall' && (
                <select
                  aria-label="Filtra budget suggerimenti Scryfall"
                  value={budgetMaxEur ?? ''}
                  onChange={(e) => setBudgetMaxEur(e.target.value ? Number(e.target.value) : null)}
                  className="px-2.5 py-1 rounded-lg bg-slate-900 border border-slate-700 text-slate-200 text-xs"
                >
                  <option value="">Budget: Tutti</option>
                  <option value="2">Budget ≤ €2</option>
                  <option value="5">Budget ≤ €5</option>
                  <option value="15">Budget ≤ €15</option>
                </select>
              )}

              {/* Visual / Compact View Toggle */}
              <div
                className="inline-flex rounded-lg bg-slate-900 p-0.5 border border-slate-800"
                role="group"
                aria-label="Modalità visualizzazione proposte"
              >
                <button
                  type="button"
                  title="Vista carte complete"
                  aria-label="Vista carte complete"
                  aria-pressed={suggestionViewMode === 'cards'}
                  onClick={() => setSuggestionViewMode('cards')}
                  className={`p-1.5 rounded-md transition cursor-pointer ${
                    suggestionViewMode === 'cards'
                      ? 'bg-indigo-600 text-white'
                      : 'text-slate-400 hover:text-white'
                  }`}
                >
                  <LayoutGrid className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  title="Vista lista compatta"
                  aria-label="Vista lista compatta"
                  aria-pressed={suggestionViewMode === 'compact'}
                  onClick={() => setSuggestionViewMode('compact')}
                  className={`p-1.5 rounded-md transition cursor-pointer ${
                    suggestionViewMode === 'compact'
                      ? 'bg-indigo-600 text-white'
                      : 'text-slate-400 hover:text-white'
                  }`}
                >
                  <List className="w-3.5 h-3.5" />
                </button>
              </div>

              {/* Generate Fresh Batch of Proposals */}
              <button
                type="button"
                disabled={loadingScryfall || loadingMoreScryfall || totalSourcePool.length === 0}
                onClick={handleGenerateNewProposals}
                title="Genera un nuovo set di carte proposte"
                className="px-2.5 py-1 rounded-lg bg-emerald-500/15 hover:bg-emerald-500/25 disabled:opacity-45 border border-emerald-400/35 text-emerald-200 font-semibold inline-flex items-center gap-1.5 cursor-pointer"
              >
                {loadingMoreScryfall ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <RefreshCw className="w-3.5 h-3.5" />
                )}
                Nuove proposte
              </button>
            </div>
          </div>

          {/* Pool Counter & Restore Dismissed Strip */}
          {!loadingScryfall && !scryfallError && totalSourcePool.length > 0 && (
            <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-400">
              <span>
                Mostrate <strong className="text-slate-200">{visibleSuggestions.length}</strong> di{' '}
                <strong className="text-slate-200">
                  {totalSourcePool.length}
                  {suggestionSource === 'scryfall' && scryfallHasMore ? '+' : ''}
                </strong>{' '}
                proposte disponibili
                {dismissedCountInPool > 0 && ` • ${dismissedCountInPool} già viste/scartate`}
              </span>
              {dismissedCountInPool > 0 && (
                <button
                  type="button"
                  onClick={handleRestoreDismissedProposals}
                  className="text-indigo-300 hover:text-indigo-200 font-semibold inline-flex items-center gap-1 cursor-pointer"
                >
                  <RotateCcw className="w-3 h-3" /> Ripristina scartate ({dismissedCountInPool})
                </button>
              )}
            </div>
          )}

          {/* Suggestions Grid / List */}
          {suggestionSource === 'scryfall' && loadingScryfall ? (
            <div className="py-10 flex items-center justify-center gap-2 text-xs text-indigo-300">
              <Loader2 className="w-4 h-4 animate-spin" /> Ricerca staple su Scryfall / EDHREC...
            </div>
          ) : suggestionSource === 'scryfall' && scryfallError ? (
            <div className="p-3 rounded-xl bg-rose-500/10 border border-rose-500/30 text-xs text-rose-200">
              {scryfallError}
            </div>
          ) : visibleSuggestions.length === 0 ? (
            <div className="p-6 rounded-xl bg-slate-900/60 border border-slate-800 text-center text-xs text-slate-400 space-y-2.5">
              <p>
                {dismissedCountInPool > 0
                  ? `Hai già scartato o visualizzato tutte le ${totalSourcePool.length} proposte disponibili per questo filtro.`
                  : suggestionSource === 'vault'
                  ? 'Nessuna carta disponibile nel tuo Vault corrisponde a questo ruolo/identità colore.'
                  : 'Nessun risultato trovato su Scryfall con questi filtri.'}
              </p>
              <div className="flex flex-wrap items-center justify-center gap-2">
                {dismissedCountInPool > 0 && (
                  <button
                    type="button"
                    onClick={handleRestoreDismissedProposals}
                    className="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    <RotateCcw className="w-3.5 h-3.5" /> Ripristina tutte le proposte
                  </button>
                )}
                {suggestionSource === 'vault' && (
                  <button
                    type="button"
                    onClick={() => setSuggestionSource('scryfall')}
                    className="px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white font-semibold cursor-pointer"
                  >
                    Cerca su Scryfall / EDHREC →
                  </button>
                )}
              </div>
            </div>
          ) : suggestionViewMode === 'cards' ? (
            <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-3 max-h-[780px] overflow-y-auto pr-1 av-untrap-scroll">
              {visibleSuggestions.map((s) => {
                const safeBack = sanitizeExternalUrl(s.deckCardPayload.imageBack);
                const isFlipped = flippedSuggestionIds.has(s.id);
                const imgSrc =
                  isFlipped && safeBack ? safeBack : getCardImageUrl(s.deckCardPayload);
                const inMaybeQty = getSuggestionMaybeQty(s.name);
                const inDeckQty = getSuggestionDeckQty(s.name);
                const defaultSwapTarget = slotStatus.canOfferSwap
                  ? pickDefaultSwapTarget(s.name)
                  : null;

                return (
                  <div
                    key={s.id}
                    className="p-2.5 rounded-xl bg-slate-900/85 border border-slate-800 hover:border-indigo-500/50 transition flex flex-col gap-2"
                  >
                    {/* Full Visible Interactive Card Artwork */}
                    <div className="relative rounded-lg overflow-hidden bg-slate-950 group">
                      <button
                        type="button"
                        onClick={() => openSuggestionModal(s.id, 'details')}
                        aria-label={`Visualizza carta completa ${s.name}`}
                        title="Clicca per visualizzare la carta completa, testo Oracle e ruling"
                        className="w-full block cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-400"
                      >
                        <img
                          key={`${s.id}-${isFlipped && safeBack ? 'b' : 'f'}`}
                          src={imgSrc}
                          alt={s.name}
                          onError={(e) =>
                            handleCardImgError(e, s.name, s.deckCardPayload.scryfallId)
                          }
                          loading="lazy"
                          decoding="async"
                          className="w-full aspect-[5/7] phone:max-h-[260px] object-contain group-hover:scale-[1.02] transition"
                        />
                        <span className="pointer-events-none absolute inset-x-0 bottom-0 py-1.5 px-2 bg-gradient-to-t from-black/85 via-black/45 to-transparent opacity-0 group-hover:opacity-100 av-touch-reveal transition flex items-center justify-center gap-1 text-[10px] font-semibold text-white">
                          <Eye className="w-3 h-3 text-indigo-300" /> Visualizza completa
                        </span>
                      </button>

                      {/* MDFC Flip Button */}
                      {safeBack && (
                        <button
                          type="button"
                          title="Gira Carta (MDFC)"
                          aria-label={`Gira ${s.name}`}
                          onClick={() => toggleFlipSuggestion(s.id)}
                          className="absolute top-1.5 left-1.5 p-1.5 mobile-tablet:p-2.5 rounded-lg bg-black/80 hover:bg-indigo-600 text-white shadow cursor-pointer"
                        >
                          <RotateCw className="w-3 h-3 mobile-tablet:w-4 mobile-tablet:h-4" />
                        </button>
                      )}

                      {/* Status Badges */}
                      <div className="absolute top-1.5 right-1.5 flex flex-col items-end gap-1 pointer-events-none">
                        {s.synergyTags && s.synergyTags.length > 0 && (
                          <span className="px-1.5 py-0.5 rounded-md bg-fuchsia-600/90 text-[9px] font-bold text-white shadow">
                            ⚡ {s.synergyTags[0]}
                          </span>
                        )}
                        {s.ownedQty > 0 && (
                          <span className="px-1.5 py-0.5 rounded-md bg-emerald-600/90 text-[10px] font-bold text-white shadow">
                            ✓ Vault {s.ownedQty}x
                          </span>
                        )}
                        {inMaybeQty > 0 && (
                          <span className="px-1.5 py-0.5 rounded-md bg-amber-600/90 text-[10px] font-bold text-white shadow">
                            ✓ Maybe {inMaybeQty}x
                          </span>
                        )}
                        {inDeckQty > 0 && (
                          <span className="px-1.5 py-0.5 rounded-md bg-sky-600/90 text-[10px] font-bold text-white shadow">
                            In Main {inDeckQty}x
                          </span>
                        )}
                      </div>
                    </div>

                    {/* Metadata */}
                    <div className="space-y-1 flex-1 min-w-0">
                      <div className="flex items-center justify-between gap-1">
                        <button
                          type="button"
                          onClick={() => openSuggestionModal(s.id, 'details')}
                          className="font-semibold text-xs text-white hover:text-indigo-300 truncate text-left cursor-pointer"
                          title={s.name}
                        >
                          {s.name}
                        </button>
                        <ManaCost cost={s.manaCost} size="xs" />
                      </div>
                      <div className="text-[10px] text-slate-400 truncate" title={s.typeLine}>
                        {s.typeLine || s.reason}
                      </div>
                      <div className="flex items-center justify-between gap-1 text-[10px]">
                        <span className="font-mono text-emerald-300 font-semibold">
                          {formatEur(s.priceEur)}
                        </span>
                        <div className="flex items-center gap-1 overflow-hidden">
                          {s.roles.slice(0, 2).map((r) => (
                            <span
                              key={r}
                              title={EXTENDED_ROLE_LABELS[r].label}
                              className="px-1.5 py-0.5 rounded bg-slate-950 border border-slate-800 text-[9px] text-slate-300 shrink-0"
                            >
                              {EXTENDED_ROLE_LABELS[r].icon}
                            </span>
                          ))}
                        </div>
                      </div>
                    </div>

                    {/* Interactive Action Bar (adapts to free deck slots vs full deck) */}
                    {slotStatus.canOfferSwap ? (
                      <div className="space-y-1.5 pt-1 border-t border-slate-800/80">
                        {defaultSwapTarget && (
                          <button
                            type="button"
                            disabled={mutatingDeck}
                            onClick={() => openSuggestionModal(s.id, 'swap')}
                            title={`Apri il selettore per sostituire "${defaultSwapTarget.card.name}" (o scegli un'altra carta del Mainboard)`}
                            className="w-full px-2 py-1.5 mobile-tablet:py-2 rounded-lg bg-amber-500/15 hover:bg-amber-500/25 disabled:opacity-40 border border-amber-400/35 text-left transition cursor-pointer"
                          >
                            <div className="flex items-center justify-between gap-1 text-[10px] mobile-tablet:text-[11px]">
                              <span className="text-amber-200 font-bold inline-flex items-center gap-1 shrink-0">
                                <ArrowRightLeft className="w-3 h-3 shrink-0" /> Sostituisci…
                              </span>
                              <span className="text-amber-300/85 text-[9px] font-semibold shrink-0">
                                scegli →
                              </span>
                            </div>
                            <div className="text-[10px] text-amber-100/90 truncate mt-0.5">
                              <span className="text-amber-200/75">
                                {defaultSwapTarget.source === 'cut'
                                  ? 'Taglio consigliato: '
                                  : defaultSwapTarget.source === 'sameRole'
                                  ? 'Stesso ruolo: '
                                  : 'Es. al posto di: '}
                              </span>
                              <strong className="text-white">{defaultSwapTarget.card.name}</strong>
                            </div>
                          </button>
                        )}
                        <div className="grid grid-cols-3 gap-1">
                          <button
                            type="button"
                            disabled={
                              mutatingDeck ||
                              (!isBasicLandName(s.name) &&
                                inDeckQty >= getMaxAllowedCopiesForCard(s.deckCardPayload, deck.format))
                            }
                            onClick={() => handleQuickAddSuggestion(s.deckCardPayload, 'mainboard')}
                            title="Aggiungi questa carta al Mainboard senza sostituirne altre"
                            className="py-1 mobile-tablet:py-2 px-1 rounded-md bg-indigo-600 hover:bg-indigo-500 disabled:opacity-45 text-white text-[10px] mobile-tablet:text-[11px] font-bold cursor-pointer truncate"
                          >
                            + Aggiungi
                          </button>
                          <button
                            type="button"
                            disabled={mutatingDeck}
                            onClick={() => handleQuickAddSuggestion(s.deckCardPayload, 'maybeboard')}
                            title="Aggiungi questa carta alla Maybeboard"
                            className="py-1 mobile-tablet:py-2 px-1 rounded-md bg-slate-800 hover:bg-slate-700 disabled:opacity-45 text-slate-200 text-[10px] mobile-tablet:text-[11px] font-semibold cursor-pointer truncate"
                          >
                            + Maybe
                          </button>
                          <button
                            type="button"
                            disabled={loadingMoreScryfall}
                            onClick={() => handleReplaceSingleProposal(s)}
                            title="Scarta questa proposta e genera subito una nuova carta"
                            className="py-1 mobile-tablet:py-2 px-1 rounded-md bg-emerald-500/15 hover:bg-emerald-500/25 disabled:opacity-45 border border-emerald-400/35 text-emerald-200 text-[10px] mobile-tablet:text-[11px] font-semibold inline-flex items-center justify-center gap-0.5 cursor-pointer truncate"
                          >
                            <RefreshCw className="w-2.5 h-2.5 shrink-0" /> Nuova
                          </button>
                        </div>
                      </div>
                    ) : (
                      <div className="grid grid-cols-2 gap-1 pt-1 border-t border-slate-800/80">
                        <button
                          type="button"
                          disabled={
                            mutatingDeck ||
                            (!isBasicLandName(s.name) &&
                              inDeckQty >= getMaxAllowedCopiesForCard(s.deckCardPayload, deck.format))
                          }
                          onClick={() => handleQuickAddSuggestion(s.deckCardPayload, 'mainboard')}
                          title="Aggiungi questa carta direttamente al Mainboard"
                          className="col-span-2 py-1.5 mobile-tablet:py-2 px-2 rounded-md bg-indigo-600 hover:bg-indigo-500 disabled:opacity-45 text-white text-[11px] font-bold inline-flex items-center justify-center gap-1 shadow-sm cursor-pointer"
                        >
                          <Plus className="w-3.5 h-3.5 shrink-0" /> Aggiungi al mazzo
                        </button>
                        <button
                          type="button"
                          disabled={mutatingDeck}
                          onClick={() => handleQuickAddSuggestion(s.deckCardPayload, 'maybeboard')}
                          title="Aggiungi questa carta alla Maybeboard"
                          className="py-1 mobile-tablet:py-2 px-1.5 rounded-md bg-slate-800 hover:bg-slate-700 disabled:opacity-45 text-slate-200 text-[10px] mobile-tablet:text-[11px] font-semibold cursor-pointer"
                        >
                          + Maybe
                        </button>
                        <button
                          type="button"
                          disabled={loadingMoreScryfall}
                          onClick={() => handleReplaceSingleProposal(s)}
                          title="Scarta questa proposta e genera subito una nuova carta"
                          className="py-1 mobile-tablet:py-2 px-1.5 rounded-md bg-emerald-500/15 hover:bg-emerald-500/25 disabled:opacity-45 border border-emerald-400/35 text-emerald-200 text-[10px] mobile-tablet:text-[11px] font-semibold inline-flex items-center justify-center gap-1 cursor-pointer"
                        >
                          <RefreshCw className="w-3 h-3 shrink-0" /> Nuova
                        </button>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 max-h-[540px] overflow-y-auto pr-1 av-untrap-scroll">
              {visibleSuggestions.map((s) => {
                const inMaybeQty = getSuggestionMaybeQty(s.name);
                const inDeckQty = getSuggestionDeckQty(s.name);
                const defaultSwapTarget = slotStatus.canOfferSwap
                  ? pickDefaultSwapTarget(s.name)
                  : null;
                return (
                  <div
                    key={s.id}
                    className="p-2.5 rounded-xl bg-slate-900/80 border border-slate-800 hover:border-indigo-500/45 transition flex items-start gap-2.5"
                  >
                    <button
                      type="button"
                      onClick={() => openSuggestionModal(s.id, 'details')}
                      aria-label={`Visualizza carta completa ${s.name}`}
                      title="Clicca per visualizzare la carta completa"
                      className="relative shrink-0 rounded-lg overflow-hidden bg-slate-950 group cursor-pointer"
                    >
                      <img
                        src={getCardImageUrl(s.deckCardPayload)}
                        alt={s.name}
                        onError={(e) =>
                          handleCardImgError(e, s.name, s.deckCardPayload.scryfallId)
                        }
                        loading="lazy"
                        decoding="async"
                        className="w-14 aspect-[5/7] object-contain shadow group-hover:scale-105 transition"
                      />
                    </button>
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex items-center justify-between gap-1">
                        <button
                          type="button"
                          onClick={() => openSuggestionModal(s.id, 'details')}
                          className="font-semibold text-xs text-white hover:text-indigo-300 truncate text-left cursor-pointer"
                          title={s.name}
                        >
                          {s.name}
                        </button>
                        <ManaCost cost={s.manaCost} size="xs" />
                      </div>
                      <div className="text-[10px] text-slate-400 truncate">{s.reason}</div>
                      <div className="flex items-center gap-1.5 text-[10px] flex-wrap">
                        <span className="font-mono text-emerald-300 font-semibold">
                          {formatEur(s.priceEur)}
                        </span>
                        {s.ownedQty > 0 && (
                          <span className="px-1.5 py-0.5 rounded bg-emerald-500/20 text-emerald-200 font-bold">
                            ✓ Vault {s.ownedQty}x
                          </span>
                        )}
                        {inMaybeQty > 0 && (
                          <span className="px-1.5 py-0.5 rounded bg-amber-500/20 text-amber-200 font-bold">
                            ✓ Maybe {inMaybeQty}x
                          </span>
                        )}
                      </div>
                      <div className="space-y-1 pt-0.5">
                        <div className="flex flex-wrap items-center gap-1">
                          <button
                            type="button"
                            disabled={
                              mutatingDeck ||
                              (!isBasicLandName(s.name) &&
                                inDeckQty >= getMaxAllowedCopiesForCard(s.deckCardPayload, deck.format))
                            }
                            onClick={() => handleQuickAddSuggestion(s.deckCardPayload, 'mainboard')}
                            title="Aggiungi questa carta al Mainboard"
                            className="px-2 py-0.5 mobile-tablet:px-2.5 mobile-tablet:py-1.5 rounded-md bg-indigo-600 hover:bg-indigo-500 disabled:opacity-45 text-white text-[10px] mobile-tablet:text-[11px] font-bold cursor-pointer"
                          >
                            + Aggiungi
                          </button>
                          <button
                            type="button"
                            disabled={mutatingDeck}
                            onClick={() => handleQuickAddSuggestion(s.deckCardPayload, 'maybeboard')}
                            title="Aggiungi questa carta alla Maybeboard"
                            className="px-1.5 py-0.5 mobile-tablet:px-2.5 mobile-tablet:py-1.5 rounded-md bg-slate-800 hover:bg-slate-700 disabled:opacity-45 text-slate-300 text-[10px] mobile-tablet:text-[11px] cursor-pointer"
                          >
                            + Maybe
                          </button>
                          <button
                            type="button"
                            disabled={loadingMoreScryfall}
                            onClick={() => handleReplaceSingleProposal(s)}
                            title="Genera una nuova proposta al posto di questa"
                            className="px-1.5 py-0.5 mobile-tablet:px-2.5 mobile-tablet:py-1.5 rounded-md bg-emerald-500/15 hover:bg-emerald-500/25 disabled:opacity-45 border border-emerald-400/35 text-emerald-200 text-[10px] mobile-tablet:text-[11px] font-semibold inline-flex items-center gap-0.5 cursor-pointer"
                          >
                            <RefreshCw className="w-2.5 h-2.5" /> Nuova
                          </button>
                        </div>
                        {slotStatus.canOfferSwap && defaultSwapTarget && (
                          <button
                            type="button"
                            disabled={mutatingDeck}
                            onClick={() => openSuggestionModal(s.id, 'swap')}
                            title={`Apri il selettore per sostituire "${defaultSwapTarget.card.name}" (o scegli un'altra carta del Mainboard)`}
                            className="w-full px-2 py-1 mobile-tablet:py-1.5 rounded-md bg-amber-500/15 hover:bg-amber-500/25 disabled:opacity-40 border border-amber-400/35 text-amber-200 text-[10px] mobile-tablet:text-[11px] font-semibold flex items-center justify-between gap-1.5 cursor-pointer text-left"
                          >
                            <span className="inline-flex items-center gap-1 min-w-0 truncate">
                              <ArrowRightLeft className="w-2.5 h-2.5 shrink-0" />
                              <span className="truncate">
                                {defaultSwapTarget.source === 'cut'
                                  ? 'Sostituisci taglio: '
                                  : 'Sostituisci: '}
                                <strong className="text-white">{defaultSwapTarget.card.name}</strong>
                              </span>
                            </span>
                            <span className="text-[9px] text-amber-300/85 shrink-0">scegli →</span>
                          </button>
                        )}
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>

        {/* Cut Candidates Panel */}
        <section className="vault-panel rounded-2xl p-5 space-y-3">
          <div>
            <h3 className="font-display text-base font-bold text-white flex items-center gap-1.5">
              <Scissors className="w-4 h-4 text-rose-400" /> Candidati al Taglio
            </h3>
            <p className="text-[11px] text-slate-400">
              Carte nel Mainboard con bassa giocabilità in curva, CMC elevato o basso impatto statistico.
            </p>
          </div>

          {balanceReport.cutCandidates.length === 0 ? (
            <div className="p-5 rounded-xl bg-emerald-500/10 border border-emerald-500/25 text-xs text-emerald-200">
              ✓ Nessuna carta risulta chiaramente fuori curva o debole statisticamente. Per tagli legati alle sinergie, usa il Coach AI qui sotto!
            </div>
          ) : (
            <div className="space-y-2 max-h-[420px] overflow-y-auto pr-1 av-untrap-scroll">
              {balanceReport.cutCandidates.map((cand) => (
                <div
                  key={cand.card.id}
                  className="p-2.5 rounded-xl bg-slate-900/80 border border-slate-800 flex items-center justify-between gap-2 text-xs"
                >
                  <div className="min-w-0 space-y-0.5">
                    <div className="flex items-center gap-1.5">
                      <span className="font-semibold text-white truncate">{cand.card.name}</span>
                      <ManaCost cost={cand.card.manaCost} size="xs" />
                    </div>
                    <div className="text-[10px] text-rose-200/85">
                      {cand.reasons.join(' • ')}
                    </div>
                  </div>
                  <button
                    type="button"
                    disabled={mutatingDeck}
                    onClick={() => handleMoveCutToMaybe(cand.card)}
                    className="px-2.5 py-1 mobile-tablet:py-2 rounded-lg bg-rose-500/15 hover:bg-rose-500/25 disabled:opacity-45 border border-rose-500/35 text-rose-200 text-[10px] mobile-tablet:text-[11px] font-semibold shrink-0 cursor-pointer"
                  >
                    → Maybe
                  </button>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>

      {/* ================= LEVEL 3: GEMINI AI SYNERGY COACH (A+B+C) ================= */}
      <section className="vault-panel rounded-2xl p-5 space-y-4 border-indigo-500/35">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="font-display text-base font-bold text-white flex items-center gap-1.5">
                <Sparkles className="w-4 h-4 text-indigo-400" /> 4. Coach Sinergie & Swap AI
              </h3>
              {aiStatus === null ? (
                <span className="px-2 py-0.5 rounded-full bg-slate-800 border border-slate-700 text-slate-400 text-[10px] font-semibold">
                  Verifica AI...
                </span>
              ) : aiStatus.workerConfigured ? (
                <span className="px-2 py-0.5 rounded-full bg-emerald-500/15 border border-emerald-500/35 text-emerald-200 text-[10px] font-bold">
                  ✓ Servizio AI Attivo
                </span>
              ) : (
                <span className="px-2 py-0.5 rounded-full bg-amber-500/15 border border-amber-500/35 text-amber-200 text-[10px] font-bold">
                  Servizio AI non attivo su questo ambiente
                </span>
              )}
              {hasDetectedSynergy && (
                <span className="px-2 py-0.5 rounded-full bg-fuchsia-500/15 border border-fuchsia-400/35 text-fuchsia-200 text-[10px] font-semibold">
                  ⚡ {deckSynergyProfile.summaryIt}
                </span>
              )}
            </div>
            <p className="text-[11px] text-slate-400">
              Analizza le sinergie reali del tuo {deck.commander ? `Comandante (${deck.commander.name})` : 'mazzo'}, manabase, Bracket e combo; propone swap <strong>Esce X → Entra Y</strong> con verifica su Scryfall, auto-riparazione e simulazione Before/After.
            </p>
            <p className="text-[10px] text-slate-500 leading-relaxed">
              Informativa AI: avviando l’analisi, la lista carte del mazzo (e le carte idonee del Vault se abilitato) vengono inviate in modo sicuro a Google Gemini tramite proxy server-side senza salvataggio lato provider (<code className="text-slate-400">store: false</code>). Richiede account autenticato con email verificata.{' '}
              <Link to="/privacy" className="text-indigo-400 hover:text-indigo-300 underline">
                Privacy Policy
              </Link>
              .
            </p>
          </div>

          {/* Analysis Depth Toggle (Fast 1-call vs Deep Scryfall-grounded 2-call) */}
          <div
            className="inline-flex rounded-xl bg-slate-900/90 p-1 border border-slate-800 text-[11px] shrink-0"
            role="group"
            aria-label="Modalità di analisi AI"
          >
            <button
              type="button"
              disabled={aiLoading}
              onClick={() => setAiMode('fast')}
              title="1 chiamata AI Coach + verifica Scryfall (massimo risparmio quota)"
              className={`px-2.5 py-1.5 rounded-lg font-semibold inline-flex items-center gap-1 cursor-pointer transition ${
                aiMode === 'fast'
                  ? 'bg-indigo-600 text-white shadow'
                  : 'text-slate-400 hover:text-white'
              }`}
            >
              <Zap className="w-3.5 h-3.5" /> Rapida
            </button>
            <button
              type="button"
              disabled={aiLoading}
              onClick={() => setAiMode('deep')}
              title="2 chiamate AI Coach (Thinking High) + ricerca carte live su Scryfall + auto-riparazione + streaming"
              className={`px-2.5 py-1.5 rounded-lg font-semibold inline-flex items-center gap-1 cursor-pointer transition ${
                aiMode === 'deep'
                  ? 'bg-fuchsia-600 text-white shadow'
                  : 'text-slate-400 hover:text-white'
              }`}
            >
              <Brain className="w-3.5 h-3.5" /> Profonda
            </button>
          </div>
        </div>

        {/* AI Controls */}
        <div className="flex flex-wrap items-center gap-2.5 text-xs">
          <select
            aria-label="Obiettivo analisi AI Coach"
            value={aiGoal}
            onChange={(e) => setAiGoal(e.target.value as AiReviewGoal)}
            className="px-3 py-2 rounded-xl bg-slate-900 border border-slate-700 text-white max-w-full min-w-0 phone:w-full"
          >
            <option value="balance">Obiettivo: Bilancia Manabase & Ruoli</option>
            <option value="upgrade">Obiettivo: Potenzia Sinergie & Qualità</option>
            <option value="manabase">Obiettivo: Ottimizza Manabase & Fixing</option>
            <option value="wincon">Obiettivo: Potenzia Chiusure / Wincon</option>
            <option value="interaction">Obiettivo: Interazione & Risposte</option>
            <option value="budget">Obiettivo: Upgrade Economico (Budget)</option>
            <option value="vault_only">Obiettivo: Solo Carte dal Mio Vault</option>
            {deck.format === 'Commander' && (
              <option value="bracket">Obiettivo: Allinea a Bracket Target</option>
            )}
          </select>

          {aiGoal === 'bracket' && deck.format === 'Commander' && (
            <select
              aria-label="Commander Bracket target"
              value={aiTargetBracket}
              onChange={(e) => setAiTargetBracket(Number(e.target.value) as 1 | 2 | 3 | 4 | 5)}
              className="px-3 py-2 rounded-xl bg-slate-900 border border-slate-700 text-amber-200 max-w-full min-w-0 phone:w-full"
            >
              {([1, 2, 3, 4, 5] as const).map((b) => (
                <option key={b} value={b}>
                  Target Bracket {b} ({COMMANDER_BRACKET_META[b].name})
                </option>
              ))}
            </select>
          )}

          {aiGoal !== 'vault_only' && (
            <select
              aria-label="Budget massimo singola carta AI Coach"
              value={aiBudgetEur ?? ''}
              onChange={(e) => setAiBudgetEur(e.target.value ? Number(e.target.value) : null)}
              className="px-3 py-2 rounded-xl bg-slate-900 border border-slate-700 text-slate-200 max-w-full min-w-0 phone:w-full"
            >
              <option value="">Budget singola carta: Libero</option>
              <option value="2">Max €2 / carta</option>
              <option value="5">Max €5 / carta</option>
              <option value="15">Max €15 / carta</option>
              <option value="30">Max €30 / carta</option>
            </select>
          )}

          {aiGoal !== 'vault_only' && (
            <label className="flex items-center gap-2 px-3 py-2 rounded-xl bg-slate-900/80 border border-slate-800 text-slate-200 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={aiPreferVault}
                onChange={(e) => setAiPreferVault(e.target.checked)}
                className="accent-emerald-500 mobile-tablet:w-4 mobile-tablet:h-4"
              />
              <span>Priorità Vault</span>
            </label>
          )}

          <button
            type="button"
            onClick={() => setAiShowAdvanced((v) => !v)}
            className={`px-3 py-2 rounded-xl border text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer ${
              aiShowAdvanced || aiUserNotes.trim() || aiLockedCards.length > 0
                ? 'bg-indigo-500/15 border-indigo-400/40 text-indigo-200'
                : 'bg-slate-900/80 border-slate-800 text-slate-300 hover:text-white'
            }`}
          >
            <SlidersHorizontal className="w-3.5 h-3.5" />
            Vincoli
            {(aiLockedCards.length > 0 || aiUserNotes.trim()) && (
              <span className="px-1.5 py-0.5 rounded-full bg-indigo-500/30 text-[10px] font-bold">
                {aiLockedCards.length + (aiUserNotes.trim() ? 1 : 0)}
              </span>
            )}
          </button>

          <button
            type="button"
            disabled={aiLoading || playabilityReport.totalDeckCards === 0}
            title={
              playabilityReport.totalDeckCards === 0
                ? 'Aggiungi almeno una carta al mazzo prima di avviare il Coach AI'
                : undefined
            }
            onClick={() => handleRunAiReview(false)}
            className="ml-auto phone:ml-0 phone:w-full phone:justify-center px-4 py-2 mobile-tablet:py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 text-white font-semibold flex items-center gap-1.5 shadow cursor-pointer"
          >
            {aiLoading ? (
              <Loader2 className="w-4 h-4 animate-spin" />
            ) : aiMode === 'deep' ? (
              <Brain className="w-4 h-4" />
            ) : (
              <Sparkles className="w-4 h-4" />
            )}
            {aiLoading
              ? 'Analisi in corso...'
              : aiMode === 'deep'
              ? 'Analisi Profonda & Swap'
              : 'Analizza & Proponi Swap'}
          </button>

          {aiResult && !aiLoading && (
            <button
              type="button"
              onClick={() => handleRunAiReview(true)}
              title="Rigenera ignorando la cache locale"
              className="px-3 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-300 flex items-center gap-1 cursor-pointer"
            >
              <RefreshCw className="w-3.5 h-3.5" /> Rigenera
            </button>
          )}
        </div>

        {/* Collapsible User Notes & Locked Cards Panel */}
        {aiShowAdvanced && (
          <div className="p-3.5 rounded-xl bg-slate-900/85 border border-slate-800 grid grid-cols-1 md:grid-cols-2 gap-3.5 text-xs">
            <div className="space-y-1.5">
              <label className="font-semibold text-slate-200 block text-[11px]">
                Note strategiche / Meta locale (opzionale)
              </label>
              <textarea
                rows={2}
                maxLength={500}
                value={aiUserNotes}
                onChange={(e) => setAiUserNotes(e.target.value)}
                placeholder='Es. "Il mio pod gioca molto cimitero e artefatti; niente combo infinite; mantieni il tema Vampiri."'
                className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-700 text-slate-100 placeholder:text-slate-500 text-xs focus:border-indigo-400 focus:outline-none resize-none"
              />
            </div>

            <div className="space-y-1.5">
              <label className="font-semibold text-slate-200 flex items-center gap-1.5 text-[11px]">
                <Lock className="w-3.5 h-3.5 text-amber-300" />
                Carte intoccabili (l’AI non proporrà mai di tagliarle)
              </label>
              <div className="relative">
                <input
                  type="text"
                  value={lockPickerQuery}
                  onChange={(e) => setLockPickerQuery(e.target.value)}
                  placeholder="Cerca una carta del tuo Mainboard da bloccare..."
                  className="w-full px-3 py-1.5 rounded-xl bg-slate-950 border border-slate-700 text-slate-100 placeholder:text-slate-500 text-xs focus:border-amber-400 focus:outline-none"
                />
                {lockPickerCandidates.length > 0 && (
                  <div className="absolute left-0 right-0 top-full mt-1 z-20 rounded-xl bg-[#141724] border border-slate-700 shadow-xl divide-y divide-slate-800 max-h-40 overflow-y-auto">
                    {lockPickerCandidates.map((c) => (
                      <button
                        key={c.id}
                        type="button"
                        onClick={() => {
                          toggleLockedCard(c.name);
                          setLockPickerQuery('');
                        }}
                        className="w-full px-3 py-1.5 text-left text-xs text-slate-200 hover:bg-white/10 flex items-center justify-between cursor-pointer"
                      >
                        <span className="truncate">{c.name}</span>
                        <span className="text-[10px] text-amber-300 font-semibold">+ Blocca</span>
                      </button>
                    ))}
                  </div>
                )}
              </div>
              {aiLockedCards.length > 0 && (
                <div className="flex flex-wrap gap-1.5 pt-1">
                  {aiLockedCards.map((name) => (
                    <span
                      key={name}
                      className="px-2 py-0.5 rounded-full bg-amber-500/15 border border-amber-400/35 text-amber-200 text-[10px] font-semibold inline-flex items-center gap-1"
                    >
                      <Lock className="w-2.5 h-2.5" />
                      {name}
                      <button
                        type="button"
                        aria-label={`Sblocca ${name}`}
                        onClick={() => toggleLockedCard(name)}
                        className="hover:text-white cursor-pointer"
                      >
                        <X className="w-3 h-3" />
                      </button>
                    </span>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}

        {/* Live Streaming Stage Progress */}
        {aiLoading && aiProgress && (
          <div className="p-3.5 rounded-xl bg-indigo-950/40 border border-indigo-500/35 text-xs space-y-1.5">
            <div className="flex items-center gap-2 text-indigo-200 font-semibold">
              <Loader2 className="w-4 h-4 animate-spin text-indigo-400 shrink-0" />
              <span>{aiProgress.message}</span>
            </div>
            {aiProgress.detail && (
              <div className="text-[11px] text-slate-400 pl-6">{aiProgress.detail}</div>
            )}
          </div>
        )}

        {aiError && (
          <div className="p-3.5 rounded-xl bg-rose-500/10 border border-rose-500/35 text-xs text-rose-200 flex items-start gap-2">
            <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
            <span>{aiError}</span>
          </div>
        )}

        {/* AI Review Output */}
        {aiResult && (
          <div className="space-y-4 pt-2 border-t border-slate-800">
            <div className="p-4 rounded-xl bg-indigo-950/35 border border-indigo-500/25 space-y-2.5 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="font-display text-sm font-bold text-indigo-100">
                  {aiResult.verdict}
                </div>
                <div className="flex flex-wrap items-center gap-1.5 text-[10px] text-slate-400">
                  {aiResult.meta?.mode === 'deep' && (
                    <span className="px-2 py-0.5 rounded-full bg-fuchsia-500/20 border border-fuchsia-400/35 text-fuchsia-200 font-bold">
                      🧠 Profonda
                    </span>
                  )}
                  {aiResult.meta && aiResult.meta.retrievedCount > 0 && (
                    <span className="px-2 py-0.5 rounded-full bg-sky-500/15 border border-sky-400/30 text-sky-200 font-semibold">
                      {aiResult.meta.retrievedCount} carte Scryfall consultate
                    </span>
                  )}
                  {aiResult.meta && aiResult.meta.repairedCount > 0 && (
                    <span className="px-2 py-0.5 rounded-full bg-emerald-500/15 border border-emerald-400/30 text-emerald-200 font-semibold">
                      ✓ {aiResult.meta.repairedCount} auto-ripari
                    </span>
                  )}
                  <span>
                    Modello: <strong className="text-indigo-300">{aiResult.modelUsed}</strong>
                    {aiResult.cached ? ' • Cache' : ' • Live'}
                  </span>
                </div>
              </div>

              {aiResult.strategySummary && (
                <p className="text-slate-300 leading-relaxed">{aiResult.strategySummary}</p>
              )}

              {(aiResult.detectedGameplan || aiResult.manabaseAssessment || aiResult.netRoleDelta) && (
                <div className="grid grid-cols-1 md:grid-cols-3 gap-2 pt-1 text-[11px]">
                  {aiResult.detectedGameplan && (
                    <div className="p-2.5 rounded-lg bg-slate-950/60 border border-slate-800">
                      <div className="text-[10px] font-bold uppercase text-indigo-300 mb-0.5">
                        Piano di Gioco
                      </div>
                      <p className="text-slate-300 leading-snug">{aiResult.detectedGameplan}</p>
                    </div>
                  )}
                  {aiResult.manabaseAssessment && (
                    <div className="p-2.5 rounded-lg bg-slate-950/60 border border-slate-800">
                      <div className="text-[10px] font-bold uppercase text-sky-300 mb-0.5">
                        Valutazione Manabase
                      </div>
                      <p className="text-slate-300 leading-snug">{aiResult.manabaseAssessment}</p>
                    </div>
                  )}
                  {aiResult.netRoleDelta && (
                    <div className="p-2.5 rounded-lg bg-slate-950/60 border border-slate-800">
                      <div className="text-[10px] font-bold uppercase text-emerald-300 mb-0.5">
                        Bilancio Netto Ruoli
                      </div>
                      <p className="text-slate-300 leading-snug">{aiResult.netRoleDelta}</p>
                    </div>
                  )}
                </div>
              )}

              <div className="grid grid-cols-1 md:grid-cols-2 gap-3 pt-1">
                {aiResult.strengths.length > 0 && (
                  <div className="p-2.5 rounded-lg bg-emerald-500/10 border border-emerald-500/25 space-y-1">
                    <div className="font-bold text-emerald-300 text-[11px]">✓ Punti di Forza</div>
                    <ul className="list-disc pl-4 space-y-0.5 text-[11px] text-emerald-100/90">
                      {aiResult.strengths.map((s, i) => (
                        <li key={i}>{s}</li>
                      ))}
                    </ul>
                  </div>
                )}
                {aiResult.weaknesses.length > 0 && (
                  <div className="p-2.5 rounded-lg bg-amber-500/10 border border-amber-500/25 space-y-1">
                    <div className="font-bold text-amber-300 text-[11px]">⚠ Aree di Miglioramento</div>
                    <ul className="list-disc pl-4 space-y-0.5 text-[11px] text-amber-100/90">
                      {aiResult.weaknesses.map((w, i) => (
                        <li key={i}>{w}</li>
                      ))}
                    </ul>
                  </div>
                )}
              </div>
            </div>

            {/* Deterministic Before / After Impact Simulation Bar */}
            {swapSimulation && swapSimulation.appliedCount > 0 && (
              <div className="p-3.5 rounded-xl bg-slate-900/90 border border-emerald-500/30 space-y-2.5 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="font-bold text-emerald-200 flex items-center gap-1.5">
                    <ShieldCheck className="w-4 h-4 text-emerald-400" />
                    Simulazione Before → After ({swapSimulation.appliedCount} swap selezionati)
                  </div>
                  <button
                    type="button"
                    disabled={mutatingDeck}
                    onClick={handleApplySelectedSwapsBatch}
                    className="px-3.5 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 disabled:opacity-45 text-white text-[11px] font-bold shadow cursor-pointer"
                  >
                    ✓ Applica {swapSimulation.appliedCount} Swap Selezionati
                  </button>
                </div>

                <div className="grid grid-cols-2 sm:grid-cols-5 gap-2 text-[11px]">
                  <div className="p-2 rounded-lg bg-slate-950/80 border border-slate-800">
                    <div className="text-[10px] text-slate-400">Health Score</div>
                    <div className="font-mono font-bold text-white">
                      {swapSimulation.scoreBefore} →{' '}
                      <span
                        className={
                          swapSimulation.scoreDelta > 0
                            ? 'text-emerald-300'
                            : swapSimulation.scoreDelta < 0
                            ? 'text-rose-300'
                            : 'text-slate-200'
                        }
                      >
                        {swapSimulation.scoreAfter}
                        {swapSimulation.scoreDelta !== 0
                          ? ` (${swapSimulation.scoreDelta > 0 ? '+' : ''}${swapSimulation.scoreDelta})`
                          : ''}
                      </span>
                    </div>
                  </div>
                  <div className="p-2 rounded-lg bg-slate-950/80 border border-slate-800">
                    <div className="text-[10px] text-slate-400">CMC Medio</div>
                    <div className="font-mono font-bold text-white">
                      {swapSimulation.avgCmcBefore.toFixed(2)} →{' '}
                      <span
                        className={
                          swapSimulation.cmcDelta < 0
                            ? 'text-emerald-300'
                            : swapSimulation.cmcDelta > 0.15
                            ? 'text-amber-300'
                            : 'text-slate-200'
                        }
                      >
                        {swapSimulation.avgCmcAfter.toFixed(2)}
                      </span>
                    </div>
                  </div>
                  <div className="p-2 rounded-lg bg-slate-950/80 border border-slate-800">
                    <div className="text-[10px] text-slate-400">Mani Tenibili</div>
                    <div className="font-mono font-bold text-white">
                      {swapSimulation.keepableBefore}% →{' '}
                      <span
                        className={
                          swapSimulation.keepableDelta > 0
                            ? 'text-emerald-300'
                            : swapSimulation.keepableDelta < 0
                            ? 'text-amber-300'
                            : 'text-slate-200'
                        }
                      >
                        {swapSimulation.keepableAfter}%
                      </span>
                    </div>
                  </div>
                  {swapSimulation.bracketBefore !== null && swapSimulation.bracketAfter !== null && (
                    <div className="p-2 rounded-lg bg-slate-950/80 border border-slate-800">
                      <div className="text-[10px] text-slate-400">Bracket</div>
                      <div className="font-mono font-bold text-white">
                        B{swapSimulation.bracketBefore} →{' '}
                        <span
                          className={
                            swapSimulation.bracketAfter > swapSimulation.bracketBefore
                              ? 'text-amber-300'
                              : swapSimulation.bracketAfter < swapSimulation.bracketBefore
                              ? 'text-emerald-300'
                              : 'text-slate-200'
                          }
                        >
                          B{swapSimulation.bracketAfter}
                        </span>
                      </div>
                    </div>
                  )}
                  <div className="p-2 rounded-lg bg-slate-950/80 border border-slate-800">
                    <div className="text-[10px] text-slate-400">Spesa Stimata</div>
                    <div className="font-mono font-bold text-emerald-300">
                      {formatEur(swapSimulation.estimatedOutOfPocketEur)}
                    </div>
                  </div>
                </div>

                {swapSimulation.roleDeltas.length > 0 && (
                  <div className="flex flex-wrap items-center gap-1.5 text-[10px]">
                    <span className="text-slate-400">Variazione ruoli:</span>
                    {swapSimulation.roleDeltas.map((d) => (
                      <span
                        key={d.key}
                        className={`px-2 py-0.5 rounded-md border font-semibold ${
                          d.delta > 0
                            ? 'bg-emerald-500/15 border-emerald-500/30 text-emerald-200'
                            : 'bg-rose-500/15 border-rose-500/30 text-rose-200'
                        }`}
                      >
                        {d.label}: {d.delta > 0 ? `+${d.delta}` : d.delta} ({d.after})
                      </span>
                    ))}
                  </div>
                )}

                {swapSimulation.warnings.length > 0 && (
                  <div className="space-y-1 text-[11px] text-amber-200">
                    {swapSimulation.warnings.map((w, i) => (
                      <div key={i} className="flex items-center gap-1.5">
                        <AlertTriangle className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                        <span>{w}</span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}

            {/* Verified Swap Cards */}
            <div className="space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <span className="font-bold text-white flex items-center gap-1.5">
                  <ArrowRightLeft className="w-3.5 h-3.5 text-indigo-400" />
                  Swap Proposti ({aiResult.swaps.length}) — verificati su Scryfall
                </span>
                <span className="text-[10px] text-slate-400">
                  Spunta gli swap per simularne l’impatto, oppure rifiuta un singolo swap per chiedere un’alternativa mirata
                </span>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                {aiResult.swaps.map((sw) => {
                  const applied = appliedSwapIds.has(sw.id);
                  const liveAlreadyInDeck = isSwapAlreadyMaxedLive(sw);
                  const liveCutExists = doesCutExistLive(sw.cutName);
                  const missingCutLive = Boolean(sw.cutName && !liveCutExists);
                  const isSelected = selectedSwapIds.has(sw.id) && !missingCutLive;
                  const isRerolling = rerollingSwapId === sw.id;
                  const canSelect = !applied && Boolean(sw.addCard) && sw.legalityOk && !liveAlreadyInDeck;
                  const prioBadge =
                    sw.priority === 'alta'
                      ? 'bg-rose-500/20 text-rose-200 border-rose-500/35'
                      : sw.priority === 'bassa'
                      ? 'bg-slate-800 text-slate-300 border-slate-700'
                      : 'bg-amber-500/20 text-amber-200 border-amber-500/35';

                  return (
                    <div
                      key={sw.id}
                      className={`p-3 rounded-xl border space-y-2.5 text-xs transition ${
                        !sw.legalityOk
                          ? 'bg-rose-950/20 border-rose-500/30 opacity-85'
                          : isSelected && !applied
                          ? 'bg-slate-900/90 border-indigo-500/45'
                          : 'bg-slate-900/80 border-slate-800'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          {canSelect && (
                            <input
                              type="checkbox"
                              disabled={missingCutLive}
                              checked={isSelected}
                              onChange={() => {
                                if (!missingCutLive) toggleSwapSelected(sw.id);
                              }}
                              title={
                                missingCutLive
                                  ? 'Non selezionabile nel pacchetto: la carta da tagliare non è più nel Mainboard'
                                  : undefined
                              }
                              aria-label={`Seleziona swap ${sw.addName}`}
                              className="accent-emerald-500 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
                            />
                          )}
                          <span className={`px-1.5 py-0.5 rounded border text-[10px] font-bold uppercase ${prioBadge}`}>
                            {sw.priority}
                          </span>
                          <span className="px-1.5 py-0.5 rounded bg-indigo-500/15 text-indigo-200 text-[10px] font-semibold">
                            {sw.cutRole && sw.addRole ? `${sw.cutRole} → ${sw.addRole}` : sw.category}
                          </span>
                          {sw.ownedQty > 0 && (
                            <span className="px-1.5 py-0.5 rounded bg-emerald-500/20 text-emerald-200 text-[10px] font-bold">
                              ✓ Vault {sw.ownedQty}x
                            </span>
                          )}
                        </div>
                        {sw.verifiedOnScryfall && sw.legalityOk ? (
                          <span className="text-[10px] text-emerald-300 inline-flex items-center gap-0.5 shrink-0">
                            <ShieldCheck className="w-3 h-3" /> Legale
                          </span>
                        ) : (
                          <span className="text-[10px] text-rose-300 font-semibold shrink-0">
                            ⚠ {sw.legalityWarning || 'Da verificare'}
                          </span>
                        )}
                      </div>

                      <div className="flex items-center gap-2.5">
                        {sw.addCard && (
                          <img
                            src={getCardImageUrl(sw.addCard)}
                            alt={sw.addName}
                            loading="lazy"
                            decoding="async"
                            onError={(e) =>
                              handleCardImgError(e, sw.addName, sw.addCard?.scryfallId)
                            }
                            className="w-12 h-17 rounded-lg object-cover shrink-0 shadow"
                          />
                        )}
                        <div className="min-w-0 flex-1 space-y-1">
                          {sw.cutName && (
                            <div className="text-[11px] text-rose-300 truncate">
                              <span className="font-bold">− Esce:</span> {sw.cutName}
                              {!liveCutExists && (
                                <span className="text-[10px] text-slate-500"> (non trovata in Main)</span>
                              )}
                            </div>
                          )}
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-emerald-300 font-bold truncate">
                              + Entra: {sw.addName}
                            </span>
                            {sw.addCard && <ManaCost cost={sw.addCard.manaCost} size="xs" />}
                          </div>
                          {sw.addCard && (
                            <div className="text-[10px] text-slate-400 flex items-center gap-2">
                              <span className="truncate">{sw.addCard.typeLine}</span>
                              <span className="font-mono text-emerald-300 shrink-0">
                                {formatEur(sw.addCard.priceEur)}
                              </span>
                            </div>
                          )}
                        </div>
                      </div>

                      {/* Constraint Warnings (Budget / Bracket / Combo / Lock) */}
                      {(sw.budgetWarning || sw.bracketWarning || sw.comboWarning || sw.lockedWarning) && (
                        <div className="space-y-1 text-[10px]">
                          {sw.budgetWarning && (
                            <div className="px-2 py-1 rounded-md bg-amber-500/15 border border-amber-400/35 text-amber-200">
                              💰 {sw.budgetWarning}
                            </div>
                          )}
                          {sw.bracketWarning && (
                            <div className="px-2 py-1 rounded-md bg-amber-500/15 border border-amber-400/35 text-amber-200">
                              🏆 {sw.bracketWarning}
                            </div>
                          )}
                          {sw.comboWarning && (
                            <div className="px-2 py-1 rounded-md bg-rose-500/15 border border-rose-400/35 text-rose-200">
                              ♾️ {sw.comboWarning}
                            </div>
                          )}
                          {sw.lockedWarning && (
                            <div className="px-2 py-1 rounded-md bg-rose-500/15 border border-rose-400/35 text-rose-200">
                              🔒 {sw.lockedWarning}
                            </div>
                          )}
                        </div>
                      )}

                      <p className="text-[11px] text-slate-300 leading-relaxed">{sw.reason}</p>

                      {sw.synergyWith && sw.synergyWith.length > 0 && (
                        <div className="flex flex-wrap items-center gap-1 text-[10px]">
                          <span className="text-slate-500">Sinergia con:</span>
                          {sw.synergyWith.map((cardRef, i) => (
                            <span
                              key={i}
                              className="px-1.5 py-0.5 rounded bg-fuchsia-500/15 border border-fuchsia-400/25 text-fuchsia-200"
                            >
                              {cardRef}
                            </span>
                          ))}
                        </div>
                      )}

                      {sw.tradeoff && (
                        <p className="text-[10px] text-slate-400 italic">
                          Nota / Trade-off: {sw.tradeoff}
                        </p>
                      )}

                      {/* Inline Reroll Reason Picker */}
                      {rerollMenuSwapId === sw.id && !applied && (
                        <div className="p-2 rounded-lg bg-slate-950/90 border border-slate-700 space-y-1.5 text-[10px]">
                          <div className="flex items-center justify-between text-slate-300 font-semibold">
                            <span>Perché vuoi cambiare questo swap?</span>
                            <button
                              type="button"
                              aria-label="Chiudi menu rigenera"
                              onClick={() => setRerollMenuSwapId(null)}
                              className="text-slate-400 hover:text-white cursor-pointer"
                            >
                              <X className="w-3 h-3" aria-hidden="true" />
                            </button>
                          </div>
                          <div className="flex flex-wrap gap-1">
                            <button
                              type="button"
                              onClick={() =>
                                handleRerollSwap(sw, 'Troppo costosa: proponi un’alternativa più economica', true)
                              }
                              className="px-2 py-1 mobile-tablet:py-1.5 rounded bg-slate-800 hover:bg-indigo-600/35 text-slate-200 cursor-pointer"
                            >
                              💰 Troppo cara
                            </button>
                            {sw.cutName && (
                              <button
                                type="button"
                                onClick={() =>
                                  handleRerollSwap(
                                    sw,
                                    `Non voglio tagliare "${sw.cutName}": scegli un altro taglio`,
                                    false
                                  )
                                }
                                className="px-2 py-1 mobile-tablet:py-1.5 rounded bg-slate-800 hover:bg-indigo-600/35 text-slate-200 cursor-pointer"
                              >
                                🔒 Non tagliare {sw.cutName}
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() =>
                                handleRerollSwap(sw, 'Voglio una carta ancora più sinergica con il Comandante', true)
                              }
                              className="px-2 py-1 mobile-tablet:py-1.5 rounded bg-slate-800 hover:bg-indigo-600/35 text-slate-200 cursor-pointer"
                            >
                              ⚡ Più sinergia
                            </button>
                            <button
                              type="button"
                              onClick={() =>
                                handleRerollSwap(sw, 'Proponi una carta diversa', false)
                              }
                              className="px-2 py-1 mobile-tablet:py-1.5 rounded bg-slate-800 hover:bg-indigo-600/35 text-slate-200 cursor-pointer"
                            >
                              🔄 Altra proposta
                            </button>
                          </div>
                        </div>
                      )}

                      <div className="flex items-center justify-between gap-2 pt-1">
                        {!applied ? (
                          <button
                            type="button"
                            disabled={Boolean(rerollingSwapId) || mutatingDeck}
                            onClick={() =>
                              setRerollMenuSwapId((prev) => (prev === sw.id ? null : sw.id))
                            }
                            className="px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 disabled:opacity-45 text-slate-300 text-[11px] font-semibold inline-flex items-center gap-1 cursor-pointer"
                          >
                            {isRerolling ? (
                              <Loader2 className="w-3 h-3 animate-spin" />
                            ) : (
                              <RefreshCw className="w-3 h-3" />
                            )}
                            {isRerolling ? 'Rigenero...' : 'Alternativa'}
                          </button>
                        ) : (
                          <span />
                        )}

                        <button
                          type="button"
                          disabled={mutatingDeck || applied || !sw.addCard || !sw.legalityOk || liveAlreadyInDeck || isRerolling}
                          onClick={() => handleApplySwap(sw)}
                          className={`px-3 py-1.5 rounded-lg text-[11px] font-semibold cursor-pointer disabled:opacity-45 ${
                            applied
                              ? 'bg-emerald-600/25 text-emerald-200 border border-emerald-500/40'
                              : 'bg-indigo-600 hover:bg-indigo-500 text-white'
                          }`}
                        >
                          {applied
                            ? '✓ Swap Applicato'
                            : liveAlreadyInDeck
                            ? 'Già nel Mazzo'
                            : liveCutExists
                            ? 'Applica Swap'
                            : '+ Aggiungi al Mazzo'}
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>

            {/* Stateless Follow-up Q&A Mini-Chat (store: false) */}
            <div className="p-3.5 rounded-xl bg-slate-900/75 border border-slate-800 space-y-2.5 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="font-bold text-indigo-200 flex items-center gap-1.5">
                  <MessageSquare className="w-3.5 h-3.5 text-indigo-400" />
                  Chiedi approfondimenti al Coach AI
                </div>
                <span className="text-[10px] text-slate-500">
                  Conversazione stateless (<code className="text-slate-400">store: false</code>)
                </span>
              </div>

              <div className="flex flex-wrap gap-1.5">
                {[
                  'Quali terre dovrei sostituire per prime con il miglior rapporto qualità/prezzo?',
                  'Ci sono "nonbo" o carte poco sinergiche nascoste nel mio mazzo?',
                  'Come posso proteggere meglio il mio piano di chiusura?',
                ].map((q) => (
                  <button
                    key={q}
                    type="button"
                    disabled={followupLoading}
                    onClick={() => handleAskFollowup(q)}
                    className="px-2.5 py-1 rounded-lg bg-slate-950 hover:bg-indigo-600/20 border border-slate-800 hover:border-indigo-400/35 text-[10px] text-slate-300 cursor-pointer disabled:opacity-50 text-left"
                  >
                    ✦ {q}
                  </button>
                ))}
              </div>

              {followupHistory.length > 0 && (
                <div className="space-y-2 max-h-64 overflow-y-auto pr-1 av-untrap-scroll">
                  {followupHistory.map((turn, idx) => (
                    <div
                      key={idx}
                      className={`p-2.5 rounded-xl text-[11px] leading-relaxed ${
                        turn.role === 'user'
                          ? 'bg-indigo-600/20 border border-indigo-400/30 text-indigo-100 ml-6'
                          : 'bg-slate-950/90 border border-slate-800 text-slate-200 mr-6 space-y-1.5'
                      }`}
                    >
                      <div className="whitespace-pre-wrap">{turn.text}</div>
                      {turn.suggestedCards && turn.suggestedCards.length > 0 && (
                        <div className="flex flex-wrap gap-1.5 pt-1 border-t border-slate-800/80">
                          {turn.suggestedCards.map((sc, j) => (
                            <span
                              key={j}
                              title={sc.note}
                              className="px-2 py-0.5 rounded-md bg-emerald-500/15 border border-emerald-500/30 text-emerald-200 text-[10px]"
                            >
                              <strong>{sc.name}</strong> — {sc.note}
                            </span>
                          ))}
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )}

              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  handleAskFollowup();
                }}
                className="flex gap-2"
              >
                <input
                  type="text"
                  aria-label="Domanda di approfondimento per AI Coach"
                  maxLength={500}
                  value={followupInput}
                  onChange={(e) => setFollowupInput(e.target.value)}
                  disabled={followupLoading}
                  placeholder='Fai una domanda specifica (es. "Perché hai tagliato X?" o "Alternative sotto €2 per Y?")...'
                  className="flex-1 min-w-0 px-3 py-2 rounded-xl bg-slate-950 border border-slate-700 text-slate-100 placeholder:text-slate-500 text-xs focus:border-indigo-400 focus:outline-none"
                />
                <button
                  type="submit"
                  disabled={followupLoading || !followupInput.trim()}
                  className="px-3.5 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 disabled:opacity-45 text-white font-semibold inline-flex items-center gap-1.5 cursor-pointer shrink-0"
                >
                  {followupLoading ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Send className="w-3.5 h-3.5" />
                  )}
                  Invia
                </button>
              </form>
            </div>
          </div>
        )}
      </section>
      {activeModalSuggestion && (
        <Suspense fallback={null}>
          <SmartSuggestionModal
            suggestion={activeModalSuggestion}
            initialTab={modalState?.tab || 'details'}
            openNonce={modalState?.nonce || 0}
            deck={deck}
            balanceReport={balanceReport}
            activeRole={activeNeed.role}
            priceSettings={priceSettings}
            inDeckQty={getSuggestionDeckQty(activeModalSuggestion.name)}
            inMaybeQty={getSuggestionMaybeQty(activeModalSuggestion.name)}
            mutatingDeck={mutatingDeck}
            rollingProposal={loadingMoreScryfall}
            hasPrev={activeModalIndex > 0}
            hasNext={activeModalIndex >= 0 && activeModalIndex < visibleSuggestions.length - 1}
            positionLabel={
              activeModalIndex >= 0
                ? `${activeModalIndex + 1} / ${visibleSuggestions.length}`
                : undefined
            }
            onPrev={() => {
              if (activeModalIndex > 0) {
                const prevItem = visibleSuggestions[activeModalIndex - 1];
                setModalState((prev) => (prev ? { ...prev, suggestionId: prevItem.id } : null));
              }
            }}
            onNext={() => {
              if (activeModalIndex >= 0 && activeModalIndex < visibleSuggestions.length - 1) {
                const nextItem = visibleSuggestions[activeModalIndex + 1];
                setModalState((prev) => (prev ? { ...prev, suggestionId: nextItem.id } : null));
              }
            }}
            onClose={() => setModalState(null)}
            onAddCard={handleQuickAddSuggestion}
            onReplaceDeckCard={handleReplaceDeckCardWithSuggestion}
            onGenerateReplacementProposal={handleReplaceSingleProposal}
          />
        </Suspense>
      )}
    </div>
  );
};

export const DeckBalanceTab = React.memo(DeckBalanceTabInner);

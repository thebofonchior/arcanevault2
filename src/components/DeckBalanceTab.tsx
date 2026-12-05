import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  ArrowRightLeft,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Copy,
  ExternalLink,
  Eye,
  Filter,
  Info,
  KeyRound,
  LayoutGrid,
  Library,
  List,
  Loader2,
  Package,
  RefreshCw,
  RotateCcw,
  RotateCw,
  Scissors,
  ShieldCheck,
  Sparkles,
  Wrench,
} from 'lucide-react';
import type {
  CardRecord,
  DeckCard,
  DeckRecord,
  DeckZone,
  PriceSettings,
} from '../types/mtg';
import {
  FORMAT_RULES,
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
  fetchScryfallSuggestionPageForNeed,
  findVaultSuggestionsForNeed,
  getCardNameKeys,
  reconcileVisibleSuggestionSlots,
  replaceSingleSuggestionSlot,
  type SmartCardSuggestion,
  type SuggestionNeed,
} from '../lib/deckSuggestions';
import {
  checkAiBackendStatus,
  clearLocalGeminiKey,
  getLocalGeminiKey,
  runAiDeckReview,
  setLocalGeminiKey,
  type AiBackendStatus,
  type AiDeckReviewResult,
  type AiReviewGoal,
  type VerifiedAiSwap,
} from '../lib/aiDeckCoach';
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
import { MANA_COLOR_NAMES, ManaCost, ManaPip } from './ManaSymbol';
import { SmartSuggestionModal, type SuggestionModalTab } from './SmartSuggestionModal';

const SMART_SUGGESTIONS_BATCH_SIZE = 6;

interface DeckBalanceTabProps {
  deck: DeckRecord;
  collection: CardRecord[];
  playabilityReport: DeckPlayabilityReport;
  bracketReport: CommanderBracketReport | null;
  balanceReport: DeckBalanceReport;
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

export const DeckBalanceTab: React.FC<DeckBalanceTabProps> = ({
  deck,
  collection,
  playabilityReport,
  bracketReport,
  balanceReport,
  archetype,
  onArchetypeChange,
  priceSettings,
  onAddCard,
  onSaveDeck,
  onJumpToBuilderRole,
  onNotify,
}) => {
  const finderRef = useRef<HTMLDivElement | null>(null);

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

  useEffect(() => {
    scryfallMoreAbortRef.current?.abort();
    scryfallReqIdRef.current++;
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
  }, [suggestionSource, activeNeed.role, activeNeed.color, budgetMaxEur]);

  const vaultPool = useMemo(
    () =>
      findVaultSuggestionsForNeed(deck, collection, activeNeed, {
        limit: Number.MAX_SAFE_INTEGER,
      }),
    [deck, collection, activeNeed]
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
  const deckColorSig = balanceReport.deckColors.join(',');
  useEffect(() => {
    if (suggestionSource !== 'scryfall') return;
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
    })
      .then((res) => {
        if (alive && reqId === scryfallReqIdRef.current) {
          setScryfallPool(res.suggestions);
          setScryfallPage(res.page);
          setScryfallHasMore(res.hasMore);
        }
      })
      .catch((err) => {
        if (!alive || reqId !== scryfallReqIdRef.current || isAbortError(err)) return;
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
  }, [suggestionSource, deck.id, deck.format, deckColorSig, activeNeed.role, activeNeed.color, budgetMaxEur]);

  const filterScryfallLive = (pool: SmartCardSuggestion[]): SmartCardSuggestion[] => {
    const seenKeys = new Set<string>();
    return pool.filter((s) => {
      const keys = getCardNameKeys(s.name);
      if (keys.some((k) => seenKeys.has(k))) return false;
      for (const k of keys) seenKeys.add(k);
      if (isBasicLandName(s.name)) return true;
      const inDeck = Math.max(0, ...keys.map((k) => liveDeckCounts.get(k) || 0));
      const isRestricted = Boolean(
        formatRule.scryfallKey && s.deckCardPayload.legalities?.[formatRule.scryfallKey] === 'restricted'
      );
      const maxAllowed = isRestricted ? 1 : formatRule.maxCopies;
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

  useEffect(() => {
    const resolvedIds = visibleSuggestions.map((s) => s.id);
    setVisibleSuggestionIds((prev) =>
      prev.length === resolvedIds.length && prev.every((id, i) => id === resolvedIds[i])
        ? prev
        : resolvedIds
    );
  }, [visibleSuggestions]);

  const dismissedCountInPool = Math.max(0, totalSourcePool.length - eligiblePool.length);

  const openSuggestionModal = (suggestionId: string, tab: SuggestionModalTab = 'details') => {
    setModalState((prev) => ({
      suggestionId,
      tab,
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
      });
      if (!mountedRef.current || reqId !== scryfallReqIdRef.current) return null;
      const mergedRaw = [...scryfallPool, ...res.suggestions];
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
        const isRestricted = Boolean(
          formatRule.scryfallKey && cardPayload.legalities?.[formatRule.scryfallKey] === 'restricted'
        );
        const maxAllowed = isBasicLandName(cardPayload.name)
          ? Infinity
          : isRestricted
          ? 1
          : formatRule.maxCopies;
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
      const result = applyDeckCardReplacement(deck, cardPayload, targetMainboardCardId, {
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
      const nextMain = deck.mainboard
        .map((c) => (c.id === card.id ? { ...c, qty: c.qty - 1 } : c))
        .filter((c) => c.qty > 0);
      const norm = normalizeCardName(card.name);
      const existingMaybeIdx = deck.maybeboard.findIndex((c) => normalizeCardName(c.name) === norm);
      const nextMaybe = [...deck.maybeboard];
      if (existingMaybeIdx >= 0) {
        nextMaybe[existingMaybeIdx] = {
          ...nextMaybe[existingMaybeIdx],
          qty: (nextMaybe[existingMaybeIdx].qty || 1) + 1,
        };
      } else {
        nextMaybe.push({ ...card, id: generateId('dc'), qty: 1 });
      }
      await onSaveDeck({ ...deck, mainboard: nextMain, maybeboard: nextMaybe });
      onNotify(`"${card.name}" spostata in Maybeboard.`, 'info');
    } catch (err) {
      onNotify((err as Error).message || 'Errore durante lo spostamento in Maybeboard.', 'error');
    } finally {
      setMutatingDeck(false);
    }
  };

  // Level 3: Gemini AI Coach state
  const [aiStatus, setAiStatus] = useState<AiBackendStatus | null>(null);
  const [aiSetupOpen, setAiSetupOpen] = useState(false);
  const [localKeyDraft, setLocalKeyDraft] = useState(() => getLocalGeminiKey());
  const [aiGoal, setAiGoal] = useState<AiReviewGoal>('balance');
  const [aiTargetBracket, setAiTargetBracket] = useState<1 | 2 | 3 | 4 | 5>(
    bracketReport?.bracket || 3
  );
  const [aiPreferVault, setAiPreferVault] = useState(true);
  const [aiBudgetEur, setAiBudgetEur] = useState<number | null>(null);
  const [aiLoading, setAiLoading] = useState(false);
  const [aiError, setAiError] = useState<string | null>(null);
  const [aiResult, setAiResult] = useState<AiDeckReviewResult | null>(null);
  const [appliedSwapIds, setAppliedSwapIds] = useState<Set<string>>(() => new Set());
  const aiReqIdRef = useRef(0);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      scryfallMoreAbortRef.current?.abort();
    };
  }, []);

  useEffect(() => {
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
  }, []);

  useEffect(() => {
    aiReqIdRef.current++;
    setAiResult(null);
    setAiError(null);
    setAiLoading(false);
    setAppliedSwapIds(new Set());
    setAiTargetBracket(bracketReport?.bracket || 3);
    if (deck.format !== 'Commander' && aiGoal === 'bracket') {
      setAiGoal('balance');
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [deck.id, deck.format]);

  const handleSaveLocalKey = async (e: React.FormEvent) => {
    e.preventDefault();
    setLocalGeminiKey(localKeyDraft);
    try {
      const st = await checkAiBackendStatus(true);
      if (mountedRef.current) setAiStatus(st);
    } catch {
      // keep previous status
    }
    setAiError(null);
    onNotify(
      localKeyDraft.trim()
        ? 'Chiave Gemini salvata in questo browser! Ora puoi avviare la revisione AI.'
        : 'Chiave Gemini locale rimossa.',
      'success'
    );
    if (localKeyDraft.trim()) setAiSetupOpen(false);
  };

  const handleRunAiReview = async (forceRefresh = false) => {
    const reqId = ++aiReqIdRef.current;
    const reqDeckId = deck.id;
    setAiLoading(true);
    setAiError(null);
    try {
      const res = await runAiDeckReview(
        deck,
        collection,
        balanceReport,
        playabilityReport,
        bracketReport,
        {
          goal: aiGoal,
          archetype,
          targetBracket: aiGoal === 'bracket' ? aiTargetBracket : undefined,
          preferVault: aiPreferVault,
          budgetMaxEur: aiBudgetEur,
          forceRefresh,
        },
        priceSettings
      );
      if (!mountedRef.current || reqId !== aiReqIdRef.current || reqDeckId !== deck.id) return;
      setAiResult(res);
      setAppliedSwapIds(new Set());
      if (res.cached) {
        onNotify('Analisi AI caricata dalla cache locale (0 quota consumata).', 'info');
      } else {
        onNotify(`Revisione AI completata con ${res.modelUsed}!`, 'success');
      }
    } catch (err) {
      if (!mountedRef.current || reqId !== aiReqIdRef.current) return;
      const msg = (err as Error).message || 'Errore durante la revisione AI.';
      setAiError(msg);
      if (msg.startsWith('GEMINI_NOT_CONFIGURED')) {
        setAiSetupOpen(true);
      }
    } finally {
      if (mountedRef.current && reqId === aiReqIdRef.current) {
        setAiLoading(false);
      }
    }
  };

  const isSwapAlreadyMaxedLive = (swap: VerifiedAiSwap): boolean => {
    if (!swap.addCard) return swap.alreadyInDeck;
    if (isBasicLandName(swap.addCard.name)) return false;
    const norm = normalizeCardName(swap.addCard.name);
    const front = norm.includes('//') ? norm.split('//')[0].trim() : norm;
    const inDeck = Math.max(liveDeckCounts.get(norm) || 0, liveDeckCounts.get(front) || 0);
    const isRestricted = Boolean(
      formatRule.scryfallKey && swap.addCard.legalities?.[formatRule.scryfallKey] === 'restricted'
    );
    const maxAllowed = isRestricted ? 1 : formatRule.maxCopies;
    return inDeck >= maxAllowed;
  };

  const doesCutExistLive = (cutName?: string): boolean => {
    if (!cutName) return false;
    const norm = normalizeCardName(cutName);
    const front = norm.includes('//') ? norm.split('//')[0].trim() : norm;
    return liveMainboardNames.has(norm) || liveMainboardNames.has(front);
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
      let nextMain = [...deck.mainboard];
      const nextMaybe = [...deck.maybeboard];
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
        if (cutIdx >= 0) {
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

      await onSaveDeck({ ...deck, mainboard: nextMain, maybeboard: nextMaybe });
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
                Clicca una carta per <strong>visualizzarla completamente</strong> (testo Oracle, edizioni, ruling), aggiungerla, <strong>sostituirla nel mazzo</strong> o <strong>generare nuove proposte</strong>.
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
              {suggestionSource === 'scryfall' && (
                <select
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
                          src={imgSrc}
                          alt={s.name}
                          onError={(e) =>
                            handleCardImgError(e, s.name, s.deckCardPayload.scryfallId)
                          }
                          loading="lazy"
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

                    {/* 2x2 Interactive Action Bar */}
                    <div className="grid grid-cols-2 gap-1 pt-1 border-t border-slate-800/80">
                      <button
                        type="button"
                        disabled={mutatingDeck}
                        onClick={() => handleQuickAddSuggestion(s.deckCardPayload, 'mainboard')}
                        title="Aggiungi questa carta al Mainboard"
                        className="py-1 mobile-tablet:py-2 px-1.5 rounded-md bg-indigo-600 hover:bg-indigo-500 disabled:opacity-45 text-white text-[10px] mobile-tablet:text-[11px] font-bold cursor-pointer"
                      >
                        + Main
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
                        disabled={mutatingDeck || deck.mainboard.length === 0}
                        onClick={() => openSuggestionModal(s.id, 'swap')}
                        title="Sostituisci una carta del tuo Mainboard con questa carta proposta"
                        className="py-1 mobile-tablet:py-2 px-1.5 rounded-md bg-amber-500/15 hover:bg-amber-500/25 disabled:opacity-40 border border-amber-400/35 text-amber-200 text-[10px] mobile-tablet:text-[11px] font-semibold inline-flex items-center justify-center gap-1 cursor-pointer"
                      >
                        <ArrowRightLeft className="w-3 h-3 shrink-0" /> Sostituisci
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
                  </div>
                );
              })}
            </div>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 max-h-[540px] overflow-y-auto pr-1 av-untrap-scroll">
              {visibleSuggestions.map((s) => {
                const inMaybeQty = getSuggestionMaybeQty(s.name);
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
                      <div className="flex flex-wrap items-center gap-1 pt-0.5">
                        <button
                          type="button"
                          disabled={mutatingDeck}
                          onClick={() => handleQuickAddSuggestion(s.deckCardPayload, 'mainboard')}
                          className="px-2 py-0.5 mobile-tablet:px-2.5 mobile-tablet:py-1.5 rounded-md bg-indigo-600 hover:bg-indigo-500 disabled:opacity-45 text-white text-[10px] mobile-tablet:text-[11px] font-bold cursor-pointer"
                        >
                          + Main
                        </button>
                        <button
                          type="button"
                          disabled={mutatingDeck}
                          onClick={() => handleQuickAddSuggestion(s.deckCardPayload, 'maybeboard')}
                          className="px-1.5 py-0.5 mobile-tablet:px-2.5 mobile-tablet:py-1.5 rounded-md bg-slate-800 hover:bg-slate-700 disabled:opacity-45 text-slate-300 text-[10px] mobile-tablet:text-[11px] cursor-pointer"
                        >
                          + Maybe
                        </button>
                        <button
                          type="button"
                          disabled={mutatingDeck || deck.mainboard.length === 0}
                          onClick={() => openSuggestionModal(s.id, 'swap')}
                          title="Sostituisci una carta del Mainboard con questa"
                          className="px-1.5 py-0.5 mobile-tablet:px-2.5 mobile-tablet:py-1.5 rounded-md bg-amber-500/15 hover:bg-amber-500/25 disabled:opacity-40 border border-amber-400/35 text-amber-200 text-[10px] mobile-tablet:text-[11px] font-semibold inline-flex items-center gap-0.5 cursor-pointer"
                        >
                          <ArrowRightLeft className="w-2.5 h-2.5" /> Sostituisci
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

      {/* ================= LEVEL 3: GEMINI AI SYNERGY COACH ================= */}
      <section className="vault-panel rounded-2xl p-5 space-y-4 border-indigo-500/35">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="font-display text-base font-bold text-white flex items-center gap-1.5">
                <Sparkles className="w-4 h-4 text-indigo-400" /> 4. Coach Sinergie & Swap AI (Gemini)
              </h3>
              {aiStatus?.workerConfigured ? (
                <span className="px-2 py-0.5 rounded-full bg-emerald-500/15 border border-emerald-500/35 text-emerald-200 text-[10px] font-bold">
                  ✓ Attivo via Cloudflare Worker
                </span>
              ) : aiStatus?.hasLocalKey ? (
                <span className="px-2 py-0.5 rounded-full bg-indigo-500/20 border border-indigo-400/35 text-indigo-200 text-[10px] font-bold">
                  ✓ Attivo (Chiave Browser Locale)
                </span>
              ) : (
                <span className="px-2 py-0.5 rounded-full bg-amber-500/15 border border-amber-500/35 text-amber-200 text-[10px] font-bold">
                  ⚙ Da configurare (Gratis)
                </span>
              )}
            </div>
            <p className="text-[11px] text-slate-400">
              Analizza le vere sinergie del tuo {deck.commander ? `Comandante (${deck.commander.name})` : 'mazzo'}, propone swap <strong>Esce X → Entra Y</strong> e verifica ogni carta su Scryfall (legalità, colori, prezzo e possesso in Vault).
            </p>
          </div>

          <button
            type="button"
            onClick={() => setAiSetupOpen((v) => !v)}
            className="px-3 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
          >
            <KeyRound className="w-3.5 h-3.5 text-amber-300" />
            {aiSetupOpen ? 'Chiudi Configurazione' : 'Configura Gemini'}
          </button>
        </div>

        {/* Guided Gemini Free-Tier Setup Panel */}
        {aiSetupOpen && (
          <div className="p-4 rounded-2xl bg-slate-950/90 border border-indigo-500/35 space-y-4 text-xs">
            <div className="flex items-start justify-between gap-2">
              <div className="space-y-1">
                <div className="font-bold text-indigo-200 flex items-center gap-1.5">
                  <Wrench className="w-3.5 h-3.5" /> Come attivare Gemini API Gratis (senza carta di credito)
                </div>
                <ol className="list-decimal pl-5 space-y-1 text-slate-300 text-[11px] leading-relaxed">
                  <li>
                    Apri{' '}
                    <a
                      href="https://aistudio.google.com/apikey"
                      target="_blank"
                      rel="noreferrer"
                      className="text-indigo-300 underline inline-flex items-center gap-0.5"
                    >
                      Google AI Studio <ExternalLink className="w-3 h-3" />
                    </a>{' '}
                    e accedi con il tuo account Google.
                  </li>
                  <li>
                    Clicca <strong>Create API key</strong> (piano gratuito sui modelli Gemini Flash — nessuna carta richiesta) e copia la chiave (<code className="text-amber-200">AIza...</code>).
                  </li>
                  <li>
                    <strong>Test immediato qui nel browser</strong>: incollala nel campo qui sotto (resta salvata solo nel tuo browser locale).
                  </li>
                  <li>
                    <strong>Per la produzione online su Cloudflare Workers</strong> (consigliato, chiave sicura lato server): esegui dal terminale del progetto:
                  </li>
                </ol>
                <div className="mt-2 p-2.5 rounded-xl bg-slate-900 border border-slate-800 font-mono text-[11px] text-emerald-300 flex flex-wrap items-center justify-between gap-2 overflow-x-auto">
                  <span className="break-all">npx wrangler secret put GEMINI_API_KEY &amp;&amp; npx wrangler deploy</span>
                  <button
                    type="button"
                    onClick={async () => {
                      try {
                        await navigator.clipboard.writeText(
                          'npx wrangler secret put GEMINI_API_KEY && npx wrangler deploy'
                        );
                        onNotify('Comando copiato negli appunti!', 'success');
                      } catch {
                        // ignore
                      }
                    }}
                    className="px-2 py-1 rounded bg-slate-800 hover:bg-slate-700 text-slate-200 inline-flex items-center gap-1 cursor-pointer shrink-0"
                  >
                    <Copy className="w-3 h-3" /> Copia
                  </button>
                </div>
              </div>
            </div>

            <form
              onSubmit={handleSaveLocalKey}
              className="flex flex-wrap items-center gap-2 pt-2 border-t border-slate-800"
            >
              <input
                type="password"
                value={localKeyDraft}
                onChange={(e) => setLocalKeyDraft(e.target.value)}
                placeholder="Incolla qui la chiave Gemini (AIza...) per uso immediato nel browser"
                className="flex-1 min-w-[240px] px-3 py-2 rounded-xl bg-slate-900 border border-slate-700 text-white"
              />
              <button
                type="submit"
                className="px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white font-semibold cursor-pointer"
              >
                Salva Chiave Locale
              </button>
              {aiStatus?.hasLocalKey && (
                <button
                  type="button"
                  onClick={async () => {
                    clearLocalGeminiKey();
                    setLocalKeyDraft('');
                    setAiStatus(await checkAiBackendStatus(true));
                    onNotify('Chiave locale rimossa.', 'info');
                  }}
                  className="px-3 py-2 rounded-xl bg-rose-500/15 hover:bg-rose-500/25 text-rose-200 cursor-pointer"
                >
                  Rimuovi
                </button>
              )}
            </form>
          </div>
        )}

        {/* AI Controls */}
        <div className="flex flex-wrap items-center gap-2.5 text-xs">
          <select
            value={aiGoal}
            onChange={(e) => setAiGoal(e.target.value as AiReviewGoal)}
            className="px-3 py-2 rounded-xl bg-slate-900 border border-slate-700 text-white max-w-full min-w-0 phone:w-full"
          >
            <option value="balance">Obiettivo: Bilancia Manabase & Ruoli</option>
            <option value="upgrade">Obiettivo: Potenzia Sinergie & Wincon</option>
            <option value="budget">Obiettivo: Upgrade Economico (Budget)</option>
            {deck.format === 'Commander' && (
              <option value="bracket">Obiettivo: Allinea a Bracket Target</option>
            )}
          </select>

          {aiGoal === 'bracket' && deck.format === 'Commander' && (
            <select
              value={aiTargetBracket}
              onChange={(e) => setAiTargetBracket(Number(e.target.value) as 1 | 2 | 3 | 4 | 5)}
              className="px-3 py-2 rounded-xl bg-slate-900 border border-slate-700 text-amber-200 max-w-full min-w-0 phone:w-full"
            >
              <option value={1}>Target Bracket 1 (Exhibition)</option>
              <option value={2}>Target Bracket 2 (Core / Precon)</option>
              <option value={3}>Target Bracket 3 (Upgraded)</option>
              <option value={4}>Target Bracket 4 (Optimized)</option>
              <option value={5}>Target Bracket 5 (cEDH)</option>
            </select>
          )}

          <select
            value={aiBudgetEur ?? ''}
            onChange={(e) => setAiBudgetEur(e.target.value ? Number(e.target.value) : null)}
            className="px-3 py-2 rounded-xl bg-slate-900 border border-slate-700 text-slate-200 max-w-full min-w-0 phone:w-full"
          >
            <option value="">Budget singola carta: Libero</option>
            <option value="2">Max ~€2 / carta</option>
            <option value="5">Max ~€5 / carta</option>
            <option value="15">Max ~€15 / carta</option>
          </select>

          <label className="flex items-center gap-2 px-3 py-2 rounded-xl bg-slate-900/80 border border-slate-800 text-slate-200 cursor-pointer select-none">
            <input
              type="checkbox"
              checked={aiPreferVault}
              onChange={(e) => setAiPreferVault(e.target.checked)}
              className="accent-emerald-500 mobile-tablet:w-4 mobile-tablet:h-4"
            />
            <span>Priorità carte dal mio Vault</span>
          </label>

          <button
            type="button"
            disabled={aiLoading}
            onClick={() => handleRunAiReview(false)}
            className="ml-auto phone:ml-0 phone:w-full phone:justify-center px-4 py-2 mobile-tablet:py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 text-white font-semibold flex items-center gap-1.5 shadow cursor-pointer"
          >
            {aiLoading ? (
              <Loader2 className="w-4 h-4 animate-spin" />
            ) : (
              <Sparkles className="w-4 h-4" />
            )}
            {aiLoading ? 'Analisi Gemini + Verifica Scryfall...' : 'Analizza & Proponi Swap'}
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

        {aiError && (
          <div className="p-3.5 rounded-xl bg-rose-500/10 border border-rose-500/35 text-xs text-rose-200 flex items-start gap-2">
            <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
            <span>{aiError}</span>
          </div>
        )}

        {/* AI Review Output */}
        {aiResult && (
          <div className="space-y-4 pt-2 border-t border-slate-800">
            <div className="p-4 rounded-xl bg-indigo-950/35 border border-indigo-500/25 space-y-2 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="font-display text-sm font-bold text-indigo-100">
                  {aiResult.verdict}
                </div>
                <span className="text-[10px] text-slate-400">
                  Modello: <strong className="text-indigo-300">{aiResult.modelUsed}</strong>
                  {aiResult.cached ? ' • Cache locale' : ' • Live'}
                </span>
              </div>
              {aiResult.strategySummary && (
                <p className="text-slate-300 leading-relaxed">{aiResult.strategySummary}</p>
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

            {/* Verified Swap Cards */}
            <div className="space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <span className="font-bold text-white flex items-center gap-1.5">
                  <ArrowRightLeft className="w-3.5 h-3.5 text-indigo-400" />
                  Swap Proposti ({aiResult.swaps.length}) — verificati su Scryfall
                </span>
                <span className="text-[10px] text-slate-400">
                  &quot;Applica Swap&quot; sposta la carta rimossa in Maybeboard e aggiunge la nuova in Mainboard
                </span>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                {aiResult.swaps.map((sw) => {
                  const applied = appliedSwapIds.has(sw.id);
                  const liveAlreadyInDeck = isSwapAlreadyMaxedLive(sw);
                  const liveCutExists = doesCutExistLive(sw.cutName);
                  const prioBadge =
                    sw.priority === 'alta'
                      ? 'bg-rose-500/20 text-rose-200 border-rose-500/35'
                      : sw.priority === 'bassa'
                      ? 'bg-slate-800 text-slate-300 border-slate-700'
                      : 'bg-amber-500/20 text-amber-200 border-amber-500/35';

                  return (
                    <div
                      key={sw.id}
                      className={`p-3 rounded-xl border space-y-2.5 text-xs ${
                        !sw.legalityOk
                          ? 'bg-rose-950/20 border-rose-500/30 opacity-80'
                          : 'bg-slate-900/80 border-slate-800'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <span className={`px-1.5 py-0.5 rounded border text-[10px] font-bold uppercase ${prioBadge}`}>
                            {sw.priority}
                          </span>
                          <span className="px-1.5 py-0.5 rounded bg-indigo-500/15 text-indigo-200 text-[10px] font-semibold">
                            {sw.category}
                          </span>
                          {sw.ownedQty > 0 && (
                            <span className="px-1.5 py-0.5 rounded bg-emerald-500/20 text-emerald-200 text-[10px] font-bold">
                              ✓ Nel tuo Vault ({sw.ownedQty}x)
                            </span>
                          )}
                        </div>
                        {sw.verifiedOnScryfall && sw.legalityOk ? (
                          <span className="text-[10px] text-emerald-300 inline-flex items-center gap-0.5">
                            <ShieldCheck className="w-3 h-3" /> Legale
                          </span>
                        ) : (
                          <span className="text-[10px] text-rose-300 font-semibold">
                            ⚠ {sw.legalityWarning || 'Da verificare'}
                          </span>
                        )}
                      </div>

                      <div className="flex items-center gap-2.5">
                        {sw.addCard && (
                          <img
                            src={getCardImageUrl(sw.addCard)}
                            alt={sw.addName}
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

                      <p className="text-[11px] text-slate-300 leading-relaxed">{sw.reason}</p>

                      <div className="flex justify-end">
                        <button
                          type="button"
                          disabled={mutatingDeck || applied || !sw.addCard || !sw.legalityOk || liveAlreadyInDeck}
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
          </div>
        )}
      </section>
      <SmartSuggestionModal
        suggestion={activeModalSuggestion}
        initialTab={modalState?.tab || 'details'}
        openNonce={modalState?.nonce || 0}
        deck={deck}
        balanceReport={balanceReport}
        activeRole={activeNeed.role}
        priceSettings={priceSettings}
        inDeckQty={activeModalSuggestion ? getSuggestionDeckQty(activeModalSuggestion.name) : 0}
        inMaybeQty={activeModalSuggestion ? getSuggestionMaybeQty(activeModalSuggestion.name) : 0}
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
    </div>
  );
};

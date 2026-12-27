import React, { Suspense, lazy, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  CheckCircle2,
  Crown,
  Loader2,
  Package,
  RefreshCw,
  RotateCw,
  Save,
  Search,
  Sliders,
  Sparkles,
  Star,
  Trash2,
  Trophy,
  Wand2,
  X,
} from 'lucide-react';
import { useVaultStore } from '../store/useVaultStore';
import { flattenFolderTreeOptions } from '../lib/folderTree';
import type { DeckCard, DeckFormat, DeckRecord } from '../types/mtg';
import {
  FORMAT_RULES,
  computeDeckPlayabilityReport,
  evaluateCommanderBracket,
  isCommanderLikeFormat,
  validateDeckRules,
} from '../lib/analytics';
import {
  ARCHETYPE_LABELS,
  computeDeckBalanceReport,
  type DeckArchetype,
} from '../lib/deckBalance';
import { checkAiBackendStatus, type AiBackendStatus } from '../lib/aiDeckCoach';
import {
  BUDGET_TIER_LABELS,
  generateVerifiedAiDeck,
  getDefaultSlotsForFormat,
  getTargetMainboardSize,
  isEligibleCommanderForFormat,
  normalizeSlotDistribution,
  refineDraftDeckWithAi,
  requestWizardBlueprint,
  requestWizardIdeas,
  type BudgetTier,
  type VaultUsageMode,
  type WizardBlueprint,
  type WizardGeneratedDeckResult,
  type WizardIdea,
  type WizardSlotDistribution,
} from '../lib/aiDeckWizard';
import {
  formatEur,
  generateId,
  getCardCustomGroups,
  getCardImageUrl,
  getFallbackCardSvg,
  getFrontFaceLookupKey,
  handleCardImgError,
  normalizeCardName,
  sanitizeScryfallImageUrl,
} from '../lib/mtgUtils';
import {
  extractScryfallImage,
  isAbortError,
  scryfallToDeckCard,
  searchCardsByName,
  type ScryfallCard,
} from '../lib/scryfall';
import { ColorIdentityPips, ManaCost, ManaPip, OracleText } from '../components/ManaSymbol';
const DeckCardActionModal = lazy(() =>
  import('../components/DeckCardActionModal').then((m) => ({ default: m.DeckCardActionModal }))
);
import { useDeviceMode } from '../lib/useDeviceMode';
import { useModalFocusTrap } from '../lib/useModalFocusTrap';

const FORMATS: DeckFormat[] = [
  'Commander',
  'Historic Brawl',
  'Duel Commander',
  'Pauper Commander',
  'Standard',
  'Modern',
  'Pioneer',
  'Pauper',
  'Brawl',
  'Oathbreaker',
  'Legacy',
  'Vintage',
  'Premodern',
  'Casual',
];

const FORMATS_WITH_PARTNER_SLOT = new Set<DeckFormat>([
  'Commander',
  'Duel Commander',
  'Pauper Commander',
  'Oathbreaker',
]);

interface DraftHoverBus {
  current: DeckCard | null;
  listeners: Set<(card: DeckCard | null) => void>;
  set: (card: DeckCard | null) => void;
  subscribe: (fn: (card: DeckCard | null) => void) => () => void;
}

function createDraftHoverBus(): DraftHoverBus {
  const bus: DraftHoverBus = {
    current: null,
    listeners: new Set(),
    set(card) {
      if (bus.current?.id === card?.id && bus.current?.name === card?.name) return;
      bus.current = card;
      for (const fn of bus.listeners) fn(card);
    },
    subscribe(fn) {
      bus.listeners.add(fn);
      return () => {
        bus.listeners.delete(fn);
      };
    },
  };
  return bus;
}

const DraftStickyCardPreview: React.FC<{
  bus: DraftHoverBus;
  fallbackCard: DeckCard | null;
  ownedByName: Map<string, number>;
  isTouchDevice: boolean;
  mainboardIds: Set<string>;
  onOpenAction: (cardId: string) => void;
}> = React.memo(({ bus, fallbackCard, ownedByName, isTouchDevice, mainboardIds, onOpenAction }) => {
  const [hoveredCard, setHoveredCard] = useState<DeckCard | null>(bus.current);
  const [flipped, setFlipped] = useState(false);

  useEffect(() => {
    return bus.subscribe((card) => {
      setHoveredCard(card);
      setFlipped(false);
    });
  }, [bus]);

  const displayCard = hoveredCard || fallbackCard;
  const backUrl = displayCard ? sanitizeScryfallImageUrl(displayCard.imageBack) : undefined;

  return (
    <aside className="vault-panel rounded-2xl p-4 space-y-3 lg:sticky lg:top-20 max-lg:hidden">
      <div className="text-xs font-bold uppercase text-indigo-300">Anteprima Carta</div>
      {displayCard ? (
        <>
          <img
            key={`${displayCard.id}-${flipped && backUrl ? 'b' : 'f'}`}
            src={flipped && backUrl ? backUrl : getCardImageUrl(displayCard)}
            alt={displayCard.name}
            decoding="async"
            onError={(e) => handleCardImgError(e, displayCard.name, displayCard.scryfallId)}
            className="w-full max-w-[235px] mx-auto aspect-[5/7] object-cover rounded-xl shadow-2xl"
          />
          <div className="space-y-1 text-xs">
            <div className="font-bold text-white flex items-center justify-between gap-2">
              <span className="truncate">{displayCard.name}</span>
              <ManaCost cost={displayCard.manaCost} size="xs" />
            </div>
            <div className="text-[11px] text-slate-400">{displayCard.typeLine}</div>
            <div className="flex items-center justify-between text-[11px]">
              <span className="text-slate-400">
                In Vault:{' '}
                <strong className="text-white">
                  {ownedByName.get(normalizeCardName(displayCard.name)) ||
                    ownedByName.get(getFrontFaceLookupKey(displayCard.name, displayCard.layout)) ||
                    0}x
                </strong>
              </span>
              <span className="text-emerald-300 font-bold">
                {formatEur(displayCard.priceEur)}
              </span>
            </div>
            {displayCard.oracleText && (
              <div className="mt-1.5 p-2 rounded-xl bg-slate-900/85 border border-slate-800 text-[11px] text-slate-300 max-h-28 overflow-y-auto">
                <OracleText text={displayCard.oracleText} size="xs" />
              </div>
            )}
            {backUrl && (
              <button
                type="button"
                onClick={() => setFlipped((f) => !f)}
                className="w-full mt-1 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs text-slate-200 flex items-center justify-center gap-1 cursor-pointer"
              >
                <RotateCw className="w-3 h-3" /> Gira Carta (MDFC)
              </button>
            )}
            {mainboardIds.has(displayCard.id) && (
              <button
                type="button"
                onClick={() => onOpenAction(displayCard.id)}
                className="w-full mt-1 py-1.5 rounded-lg bg-indigo-600/25 hover:bg-indigo-600/40 text-indigo-200 text-xs font-semibold cursor-pointer"
              >
                ⚙ Dettagli &amp; Carte Simili
              </button>
            )}
          </div>
        </>
      ) : (
        <p className="text-xs text-slate-500 py-8 text-center">
          {isTouchDevice ? 'Tocca una carta per vederla.' : 'Passa il mouse su una carta per vederla.'}
        </p>
      )}
    </aside>
  );
});

const QUICK_THEMES = [
  'Vampiri & Lifedrain',
  'Token & Go-Wide',
  'Aristocrats / Sacrificio',
  'Spellslinger / Istantanei',
  'Artefatti & Tesori',
  'Landfall / Ramp',
  'Cimitero / Reanimator',
  'Segnalini +1/+1',
];

const QUICK_REFINEMENTS = [
  'Riduci il budget sostituendo le carte più costose con alternative economiche',
  'Aggiungi più motori di pescata e card advantage',
  'Aggiungi più rimozioni mirate e 1–2 board wipe',
  'Rendi la curva più veloce sostituendo i drop pesanti con giocate T1–T2',
];

type WizardStep = 1 | 2 | 3 | 4;

export const AiDeckBuilderPage: React.FC = () => {
  const navigate = useNavigate();
  const { isCompactViewport, isTouchDevice } = useDeviceMode();
  const [touchPreviewCard, setTouchPreviewCard] = useState<DeckCard | null>(null);
  const [touchPreviewFlipped, setTouchPreviewFlipped] = useState(false);
  const touchPreviewRef = useRef<HTMLDivElement | null>(null);
  useModalFocusTrap(Boolean(touchPreviewCard && isCompactViewport), touchPreviewRef, {
    onEscape: () => setTouchPreviewCard(null),
  });
  const user = useVaultStore((s) => s.user);
  const isDemo = useVaultStore((s) => s.isDemo);
  const authRefreshNonce = useVaultStore((s) => s.authRefreshNonce);
  const collection = useVaultStore((s) => s.collection);
  const folders = useVaultStore((s) => s.meta.deckFolders);
  const folderTreeOptions = useMemo(() => flattenFolderTreeOptions(folders), [folders]);
  const wishlists = useVaultStore((s) => s.meta.wishlists);
  const priceSettings = useVaultStore((s) => s.meta.priceSettings);
  const createDeck = useVaultStore((s) => s.createDeck);
  const addWishlistBulk = useVaultStore((s) => s.addWishlistBulk);
  const addToast = useVaultStore((s) => s.addToast);

  const [aiStatus, setAiStatus] = useState<AiBackendStatus | null>(null);
  const [step, setStep] = useState<WizardStep>(1);
  const [hasVisitedStep2, setHasVisitedStep2] = useState(false);

  // Step 1 state: Format, Commander/Theme, Preferences
  const [format, setFormat] = useState<DeckFormat>('Commander');
  const [theme, setTheme] = useState('');
  const [colors, setColors] = useState<Array<'W' | 'U' | 'B' | 'R' | 'G'>>([]);
  const [commander, setCommander] = useState<DeckCard | null>(null);
  const [partnerCommander, setPartnerCommander] = useState<DeckCard | null>(null);
  const [pickingPartner, setPickingPartner] = useState(false);
  const [archetype, setArchetype] = useState<DeckArchetype>('balanced');
  const [budgetTier, setBudgetTier] = useState<BudgetTier>('budget');
  const [targetBracket, setTargetBracket] = useState<1 | 2 | 3 | 4 | 5>(3);
  const [vaultMode, setVaultMode] = useState<VaultUsageMode>('maximize');
  const [folderId, setFolderId] = useState('');
  const [notes, setNotes] = useState('');
  const [mustInclude, setMustInclude] = useState<DeckCard[]>([]);

  // Commander / Must-Include search inputs
  const [cmdQuery, setCmdQuery] = useState('');
  const [cmdResults, setCmdResults] = useState<ScryfallCard[]>([]);
  const [cmdLoading, setCmdLoading] = useState(false);
  const [mustQuery, setMustQuery] = useState('');
  const [mustResults, setMustResults] = useState<ScryfallCard[]>([]);

  // AI Ideas (optional Step 1 helper)
  const [ideasLoading, setIdeasLoading] = useState(false);
  const [ideas, setIdeas] = useState<WizardIdea[]>([]);
  const [ideasError, setIdeasError] = useState<string | null>(null);

  // Step 2 state: Blueprint & editable slots
  const [blueprintLoading, setBlueprintLoading] = useState(false);
  const [blueprint, setBlueprint] = useState<WizardBlueprint | null>(null);
  const [deckName, setDeckName] = useState('');
  const [winCondition, setWinCondition] = useState('');
  const [slots, setSlots] = useState<WizardSlotDistribution>(() =>
    getDefaultSlotsForFormat('Commander', 'balanced', false)
  );

  // Step 3 & 4 state: Generated Draft Deck + Refinement
  const [genError, setGenError] = useState<string | null>(null);
  const [genStageText, setGenStageText] = useState('');
  const [generated, setGenerated] = useState<WizardGeneratedDeckResult | null>(null);
  const [draftDeck, setDraftDeck] = useState<DeckRecord | null>(null);
  const [draftActionCardId, setDraftActionCardId] = useState<string | null>(null);
  const draftHoverBus = useMemo(() => createDraftHoverBus(), []);
  const [refineInput, setRefineInput] = useState('');
  const [refining, setRefining] = useState(false);
  const [lastRefineSummary, setLastRefineSummary] = useState<{
    summary: string;
    changes: Array<{ remove: string; add: string; reason: string }>;
  } | null>(null);
  const [addMissingToWishlist, setAddMissingToWishlist] = useState(false);
  const [saving, setSaving] = useState(false);
  const mountedRef = useRef(true);
  const genReqIdRef = useRef(0);
  const refineReqIdRef = useRef(0);
  const ideasReqIdRef = useRef(0);
  const blueprintReqIdRef = useRef(0);
  const ideasAbortRef = useRef<AbortController | null>(null);
  const blueprintAbortRef = useRef<AbortController | null>(null);
  const genAbortRef = useRef<AbortController | null>(null);
  const refineAbortRef = useRef<AbortController | null>(null);

  const refreshAiStatus = (force = false) => {
    if (force) setAiStatus(null);
    checkAiBackendStatus(force)
      .then((st) => {
        if (mountedRef.current) setAiStatus(st);
      })
      .catch(() => {
        if (mountedRef.current) {
          setAiStatus({ workerReachable: false, workerConfigured: false, hasLocalKey: false, ready: false });
        }
      });
  };

  useEffect(() => {
    mountedRef.current = true;
    refreshAiStatus(false);
    return () => {
      mountedRef.current = false;
      ideasAbortRef.current?.abort();
      blueprintAbortRef.current?.abort();
      genAbortRef.current?.abort();
      refineAbortRef.current?.abort();
    };
  }, []);

  useEffect(() => {
    setDraftActionCardId(null);
  }, [draftDeck?.id]);

  const draftMainboardIdSet = useMemo(
    () => new Set((draftDeck?.mainboard || []).map((c) => c.id)),
    [draftDeck?.mainboard]
  );

  // Track whether Step 2 has been visited so Step 2 stays clickable when returning to Step 1
  useEffect(() => {
    if (step >= 2) setHasVisitedStep2(true);
  }, [step]);

  // Keep default slots aligned ONLY when format/archetype/partner actually change (don't wipe on returning to Step 1)
  const prevSlotConfigRef = useRef(`${format}|${archetype}|${Boolean(partnerCommander)}`);
  useEffect(() => {
    const key = `${format}|${archetype}|${Boolean(partnerCommander)}`;
    if (prevSlotConfigRef.current !== key) {
      prevSlotConfigRef.current = key;
      setSlots(getDefaultSlotsForFormat(format, archetype, Boolean(partnerCommander)));
    }
  }, [format, archetype, partnerCommander]);

  // Debounced Scryfall Commander/Key Card search (format-aware!)
  useEffect(() => {
    if (cmdQuery.trim().length < 2) {
      setCmdResults([]);
      setCmdLoading(false);
      return;
    }
    let alive = true;
    const controller = new AbortController();
    const extraFilter =
      pickingPartner && format === 'Oathbreaker'
        ? '(t:instant or t:sorcery) game:paper'
        : format === 'Commander' || format === 'Duel Commander'
        ? 'is:commander game:paper'
        : format === 'Pauper Commander'
        ? 't:creature r:uncommon game:paper'
        : format === 'Brawl' || format === 'Historic Brawl'
        ? 'is:brawler game:paper'
        : format === 'Oathbreaker'
        ? 't:planeswalker game:paper'
        : 'game:paper';
    const t = setTimeout(async () => {
      setCmdLoading(true);
      try {
        const list = await searchCardsByName(cmdQuery, {
          extraFilter,
          limit: 7,
          includeMultilingual: true,
          signal: controller.signal,
        });
        if (alive) setCmdResults(list);
      } catch (err) {
        if (!alive || isAbortError(err)) return;
        setCmdResults([]);
      } finally {
        if (alive) setCmdLoading(false);
      }
    }, 280);
    return () => {
      alive = false;
      clearTimeout(t);
      controller.abort();
    };
  }, [cmdQuery, format, pickingPartner]);

  // Debounced Must-Include search
  useEffect(() => {
    if (mustQuery.trim().length < 2) {
      setMustResults([]);
      return;
    }
    let alive = true;
    const controller = new AbortController();
    const t = setTimeout(async () => {
      try {
        const list = await searchCardsByName(mustQuery, {
          extraFilter: 'game:paper',
          limit: 6,
          includeMultilingual: true,
          signal: controller.signal,
        });
        if (alive) setMustResults(list);
      } catch (err) {
        if (!alive || isAbortError(err)) return;
        setMustResults([]);
      }
    }, 280);
    return () => {
      alive = false;
      clearTimeout(t);
      controller.abort();
    };
  }, [mustQuery]);

  // Eligible commanders/build-arounds already owned in Vault (format-aware quick pick chips!)
  const vaultLegendaries = useMemo(() => {
    const seen = new Set<string>();
    return collection
      .filter((c) => {
        if (!isEligibleCommanderForFormat(c, format)) return false;
        const k = normalizeCardName(c.name);
        if (seen.has(k)) return false;
        seen.add(k);
        return true;
      })
      .sort((a, b) => (b.priceEur || 0) - (a.priceEur || 0))
      .slice(0, 8);
  }, [collection, format]);

  const ownedByName = useMemo(() => {
    const map = new Map<string, number>();
    for (const c of collection) {
      const k = normalizeCardName(c.name);
      const q = c.qty || 1;
      map.set(k, (map.get(k) || 0) + q);
      const front = getFrontFaceLookupKey(c.name, c.layout);
      if (front && front !== k) map.set(front, (map.get(front) || 0) + q);
    }
    return map;
  }, [collection]);

  // Step 4 Live Analytics & Economy on draftDeck (ignore name-only edits to avoid recomputing on every keystroke)
  const draftStructureKey = useMemo(() => {
    if (!draftDeck) return '';
    return `${draftDeck.format}|${draftDeck.commander?.id || ''}|${draftDeck.partnerCommander?.id || ''}|${draftDeck.mainboard.map((c) => `${c.id}:${c.qty}:${c.name}`).join(',')}`;
  }, [draftDeck]);

  const draftAnalytics = useMemo(() => {
    if (!draftDeck) return null;
    const playability = computeDeckPlayabilityReport(draftDeck);
    const bracket = draftDeck.format === 'Commander' ? evaluateCommanderBracket(draftDeck) : null;
    const balance = computeDeckBalanceReport(draftDeck, {
      archetype,
      playabilityReport: playability,
      bracketReport: bracket,
    });
    const validation = validateDeckRules(draftDeck);

    const remOwned = new Map(ownedByName);
    const all = [
      ...(draftDeck.commander ? [draftDeck.commander] : []),
      ...(draftDeck.partnerCommander ? [draftDeck.partnerCommander] : []),
      ...draftDeck.mainboard,
    ];
    let totalEur = 0;
    let ownedEur = 0;
    let missingEur = 0;
    let ownedCardsCount = 0;
    const missingCards: Array<{ card: DeckCard; missingQty: number }> = [];

    for (const c of all) {
      const q = c.qty || 1;
      const p = c.priceEur || 0;
      totalEur += p * q;
      const exactKey = normalizeCardName(c.name);
      const frontKey = getFrontFaceLookupKey(c.name, c.layout);
      const lookupKey = (remOwned.get(exactKey) || 0) > 0 ? exactKey : frontKey;
      const avail = remOwned.get(lookupKey) || 0;
      const used = Math.min(q, avail);
      remOwned.set(lookupKey, Math.max(0, avail - used));
      if (lookupKey !== exactKey) {
        remOwned.set(exactKey, Math.max(0, (remOwned.get(exactKey) || 0) - used));
      } else if (frontKey && frontKey !== exactKey) {
        remOwned.set(frontKey, Math.max(0, (remOwned.get(frontKey) || 0) - used));
      }
      ownedCardsCount += used;
      ownedEur += p * used;
      const miss = q - used;
      missingEur += p * miss;
      if (miss > 0) missingCards.push({ card: c, missingQty: miss });
    }

    // Group mainboard by customGroup / role
    const groups = new Map<string, DeckCard[]>();
    for (const c of draftDeck.mainboard) {
      const g = getCardCustomGroups(c)[0] || 'Sinergia';
      if (!groups.has(g)) groups.set(g, []);
      groups.get(g)!.push(c);
    }
    const orderedGroupNames = [
      'Ramp',
      'Pescata',
      'Rimozioni',
      'Board Wipe',
      'Protezione',
      'Sinergia',
      'Terre',
    ];
    const grouped = Array.from(groups.entries())
      .map(([title, cards]) => ({
        title,
        cards: cards.slice().sort((a, b) => (a.cmc || 0) - (b.cmc || 0) || a.name.localeCompare(b.name)),
        count: cards.reduce((s, c) => s + c.qty, 0),
      }))
      .sort((a, b) => {
        const ia = orderedGroupNames.indexOf(a.title);
        const ib = orderedGroupNames.indexOf(b.title);
        return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib);
      });

    return {
      playability,
      bracket,
      balance,
      validation,
      totalEur,
      ownedEur,
      missingEur,
      ownedCardsCount,
      totalCards: all.reduce((s, c) => s + (c.qty || 1), 0),
      missingCards,
      grouped,
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draftStructureKey, archetype, ownedByName]);

  const selectCommanderCard = (dc: DeckCard) => {
    const cmd: DeckCard = { ...dc, qty: 1, isCommander: true };
    const addingAsPartner = Boolean(pickingPartner && commander && FORMATS_WITH_PARTNER_SLOT.has(format));
    if (addingAsPartner) {
      if (commander && normalizeCardName(commander.name) === normalizeCardName(cmd.name)) {
        addToast(`"${cmd.name}" è già il Comandante principale.`, 'warning');
        return;
      }
      setPartnerCommander(cmd);
      setPickingPartner(false);
    } else {
      setCommander(cmd);
      if (
        partnerCommander &&
        normalizeCardName(partnerCommander.name) === normalizeCardName(cmd.name)
      ) {
        setPartnerCommander(null);
      }
    }
    const nextPrimary = addingAsPartner ? commander : cmd;
    const nextPartner = addingAsPartner
      ? cmd
      : partnerCommander && normalizeCardName(partnerCommander.name) === normalizeCardName(cmd.name)
      ? null
      : partnerCommander;
    const mergedColors = Array.from(
      new Set([
        ...(nextPrimary?.colorIdentity || nextPrimary?.colors || []),
        ...(nextPartner?.colorIdentity || nextPartner?.colors || []),
      ])
    ).filter((x): x is 'W' | 'U' | 'B' | 'R' | 'G' => ['W', 'U', 'B', 'R', 'G'].includes(x));
    // Always sync colors (including [] for colorless commanders!)
    setColors(mergedColors);
    if (!deckName.trim()) setDeckName(cmd.name);
    setCmdQuery('');
    setCmdResults([]);
  };

  const handleSuggestIdeas = async () => {
    ideasAbortRef.current?.abort();
    const controller = new AbortController();
    ideasAbortRef.current = controller;
    const reqId = ++ideasReqIdRef.current;
    setIdeasLoading(true);
    setIdeasError(null);
    try {
      const res = await requestWizardIdeas({
        format,
        theme,
        colors,
        archetype,
        budgetTier,
        targetBracket: format === 'Commander' ? targetBracket : undefined,
        collection,
        priceSettings,
        signal: controller.signal,
      });
      if (!mountedRef.current || reqId !== ideasReqIdRef.current) return;
      setIdeas(res.ideas);
      addToast(`3 idee generate con ${res.modelUsed}!`, 'success');
    } catch (err) {
      if (!mountedRef.current || reqId !== ideasReqIdRef.current || isAbortError(err)) return;
      const msg = (err as Error).message || 'Errore generazione idee AI.';
      setIdeasError(msg);
      addToast(msg, 'error');
    } finally {
      if (ideasAbortRef.current === controller) ideasAbortRef.current = null;
      if (mountedRef.current && reqId === ideasReqIdRef.current) {
        setIdeasLoading(false);
      }
    }
  };

  const applyIdea = (idea: WizardIdea) => {
    const isCmdFmt = isCommanderLikeFormat(format);
    if (idea.commanderCard) {
      if (!isCmdFmt || isEligibleCommanderForFormat(idea.commanderCard, format)) {
        setCommander({ ...idea.commanderCard, id: generateId('cmd'), qty: 1, isCommander: isCmdFmt });
      } else {
        setCommander(null);
      }
      setPartnerCommander(null);
    } else {
      setCommander(null);
      setPartnerCommander(null);
    }
    setPickingPartner(false);
    setColors(idea.colors);
    setArchetype(idea.archetype);
    setDeckName(idea.title);
    setTheme(idea.pitch);
    addToast(`Idea "${idea.title}" selezionata!`, 'success');
  };

  const handleGoToBlueprintAi = async () => {
    blueprintAbortRef.current?.abort();
    const controller = new AbortController();
    blueprintAbortRef.current = controller;
    const reqId = ++blueprintReqIdRef.current;
    setBlueprintLoading(true);
    setGenError(null);
    try {
      const bp = await requestWizardBlueprint({
        format,
        commander,
        partnerCommander,
        theme,
        colors,
        archetype,
        budgetTier,
        targetBracket: format === 'Commander' ? targetBracket : undefined,
        mustInclude,
        notes,
        priceSettings,
        signal: controller.signal,
      });
      if (!mountedRef.current || reqId !== blueprintReqIdRef.current) return;
      setBlueprint(bp);
      setDeckName(bp.deckName);
      setWinCondition(bp.winCondition);
      setSlots(bp.slots);
      if (bp.colors.length > 0) setColors(bp.colors);
      if (!commander && bp.commanderCard && isCommanderLikeFormat(format)) {
        setCommander({ ...bp.commanderCard, id: generateId('cmd'), qty: 1, isCommander: true });
      }
      setStep(2);
    } catch (err) {
      if (!mountedRef.current || reqId !== blueprintReqIdRef.current || isAbortError(err)) return;
      const msg = (err as Error).message || 'Errore generazione piano AI.';
      setGenError(msg);
      addToast(msg, 'error');
    } finally {
      if (blueprintAbortRef.current === controller) blueprintAbortRef.current = null;
      if (mountedRef.current && reqId === blueprintReqIdRef.current) {
        setBlueprintLoading(false);
      }
    }
  };

  const handleGoToBlueprintManual = () => {
    if (!hasVisitedStep2) {
      const defSlots = getDefaultSlotsForFormat(format, archetype, Boolean(partnerCommander));
      setSlots(defSlots);
    }
    if (!deckName.trim()) {
      setDeckName(commander?.name || theme.trim().slice(0, 40) || `Nuovo ${format} AI`);
    }
    setStep(2);
  };

  const targetMainSize = getTargetMainboardSize(format, Boolean(partnerCommander));
  const currentSlotsSum =
    slots.lands +
    slots.ramp +
    slots.draw +
    slots.removal +
    slots.wipe +
    slots.protection +
    slots.core;

  const handleCancelGeneration = () => {
    genReqIdRef.current++;
    genAbortRef.current?.abort();
    genAbortRef.current = null;
    setGenError(null);
    setStep(2);
  };

  const handleGenerateFullDeck = async () => {
    if (refining) return;
    genAbortRef.current?.abort();
    const controller = new AbortController();
    genAbortRef.current = controller;
    const reqId = ++genReqIdRef.current;
    const balancedSlots = normalizeSlotDistribution(slots, format, archetype, Boolean(partnerCommander));
    setSlots(balancedSlots);
    setGenError(null);
    setLastRefineSummary(null);
    setStep(3);
    setGenStageText('AI Deck Builder sta ragionando su sinergie, curva, manabase e legalità...');

    try {
      const res = await generateVerifiedAiDeck({
        deckName: deckName.trim() || commander?.name || `Mazzo ${format} AI`,
        format,
        commander,
        partnerCommander,
        colors,
        archetype,
        budgetTier,
        targetBracket: format === 'Commander' ? targetBracket : undefined,
        winCondition,
        theme,
        slots: balancedSlots,
        mustInclude,
        notes,
        vaultMode,
        collection,
        priceSettings,
        signal: controller.signal,
        onProgress: (stageMsg) => {
          if (mountedRef.current && reqId === genReqIdRef.current) {
            setGenStageText(stageMsg);
          }
        },
      });
      if (!mountedRef.current || reqId !== genReqIdRef.current) return;
      setGenerated(res);
      setDraftDeck(res.deck);
      draftHoverBus.set(res.deck.commander || res.deck.mainboard[0] || null);
      setStep(4);
      addToast(`Mazzo generato e verificato su Scryfall (${res.modelUsed})!`, 'success');
    } catch (err) {
      if (!mountedRef.current || reqId !== genReqIdRef.current || isAbortError(err)) return;
      setGenError((err as Error).message || 'Errore durante la generazione del mazzo.');
      setStep(2);
    } finally {
      if (genAbortRef.current === controller) genAbortRef.current = null;
    }
  };

  const handleRefineDraft = async (instructionText?: string) => {
    const instr = (instructionText ?? refineInput).trim();
    if (!draftDeck || !instr || refining) return;
    refineAbortRef.current?.abort();
    const controller = new AbortController();
    refineAbortRef.current = controller;
    const reqId = ++refineReqIdRef.current;
    setRefining(true);
    setGenError(null);
    try {
      const res = await refineDraftDeckWithAi({
        deck: draftDeck,
        instruction: instr,
        collection,
        vaultMode,
        archetype,
        budgetTier,
        targetBracket: draftDeck.format === 'Commander' ? targetBracket : undefined,
        priceSettings,
        signal: controller.signal,
      });
      if (!mountedRef.current || reqId !== refineReqIdRef.current) return;
      setDraftDeck(res.deck);
      setLastRefineSummary({ summary: res.summary, changes: res.appliedChanges });
      setRefineInput('');
      if (res.appliedChanges.length === 0) {
        addToast('Nessuna sostituzione applicata: prova una richiesta più specifica.', 'warning');
      } else {
        addToast(
          `${res.appliedChanges.length} sostituzioni verificate e applicate (${res.modelUsed})!`,
          'success'
        );
      }
    } catch (err) {
      if (!mountedRef.current || reqId !== refineReqIdRef.current || isAbortError(err)) return;
      setGenError((err as Error).message || 'Errore durante la rifinitura AI.');
    } finally {
      if (refineAbortRef.current === controller) refineAbortRef.current = null;
      if (mountedRef.current && reqId === refineReqIdRef.current) {
        setRefining(false);
      }
    }
  };

  const handleSaveDraftDeck = async () => {
    if (!draftDeck || saving || refining) return;
    const cleanName = draftDeck.name.trim().slice(0, 150);
    if (!cleanName) {
      addToast('Inserisci un nome per il mazzo prima di salvare.', 'warning');
      return;
    }
    setSaving(true);
    try {
      const created = await createDeck({
        name: cleanName,
        format: draftDeck.format,
        folderId: folderId || undefined,
        description: draftDeck.description,
        coverImage: draftDeck.coverImage,
        colorIdentity: draftDeck.colorIdentity,
        commander: draftDeck.commander,
        partnerCommander: draftDeck.partnerCommander,
        mainboard: draftDeck.mainboard,
        sideboard: draftDeck.sideboard,
        maybeboard: draftDeck.maybeboard,
        customGroups: draftDeck.customGroups,
      });

      let wishlistWarn = false;
      if (addMissingToWishlist && draftAnalytics && draftAnalytics.missingCards.length > 0) {
        try {
          const targetWl = wishlists[0]?.id || 'wish_main';
          const now = Date.now();
          await addWishlistBulk(
            draftAnalytics.missingCards.map((m) => ({
              id: generateId('wl'),
              scryfallId: m.card.scryfallId,
              name: m.card.name,
              printedName: m.card.printedName,
              setCode: m.card.setCode,
              setName: m.card.setName,
              collectorNumber: m.card.collectorNumber,
              rarity: m.card.rarity,
              typeLine: m.card.typeLine,
              manaCost: m.card.manaCost,
              cmc: m.card.cmc,
              colors: m.card.colors,
              colorIdentity: m.card.colorIdentity,
              oracleText: m.card.oracleText,
              power: m.card.power,
              toughness: m.card.toughness,
              layout: m.card.layout,
              image: m.card.image,
              imageBack: m.card.imageBack,
              foil: Boolean(m.card.foil),
              condition: 'NM' as const,
              language: 'EN',
              qty: m.missingQty,
              priceEur: m.card.priceEur || 0,
              initialPrice: m.card.priceEur || 0,
              cardmarketUrl: m.card.cardmarketUrl,
              edhrecUrl: m.card.edhrecUrl,
              legalities: m.card.legalities,
              wishlistId: targetWl,
              priority: 'media' as const,
              addedAt: now,
            }))
          );
        } catch {
          wishlistWarn = true;
        }
      }

      addToast(
        wishlistWarn
          ? `Mazzo "${created.name}" salvato, ma errore durante l'aggiunta delle carte mancanti in Wishlist.`
          : `Mazzo "${created.name}" creato nel tuo Vault!`,
        wishlistWarn ? 'warning' : 'success'
      );
      navigate(`/decks/${encodeURIComponent(created.id)}`);
    } catch (err) {
      addToast((err as Error).message || 'Errore salvataggio mazzo.', 'error');
    } finally {
      if (mountedRef.current) setSaving(false);
    }
  };

  const isLargeDeck = targetMainSize >= 90;
  const isSmallDeck = targetMainSize <= 45;
  const slotMeta: Array<{
    key: keyof WizardSlotDistribution;
    label: string;
    icon: string;
    min: number;
    max: number;
  }> = [
    { key: 'lands', label: 'Terre', icon: '🏔️', min: isLargeDeck ? 24 : isSmallDeck ? 10 : 12, max: isLargeDeck ? 48 : 30 },
    { key: 'ramp', label: 'Ramp / Mana', icon: '💎', min: 0, max: isLargeDeck ? 22 : 14 },
    { key: 'draw', label: 'Pescata / Card Adv.', icon: '📖', min: 0, max: isLargeDeck ? 20 : 14 },
    { key: 'removal', label: 'Rimozioni & Counter', icon: '🗡️', min: 0, max: isLargeDeck ? 20 : 16 },
    { key: 'wipe', label: 'Board Wipe', icon: '💥', min: 0, max: isLargeDeck ? 10 : 6 },
    { key: 'protection', label: 'Protezione', icon: '✨', min: 0, max: isLargeDeck ? 12 : 8 },
    { key: 'core', label: 'Core & Sinergie', icon: '⚔️', min: isSmallDeck ? 4 : 6, max: isLargeDeck ? 55 : 42 },
  ];

  return (
    <div className="space-y-5 max-w-6xl mx-auto">
      {/* Header + 4-Step Progress Bar */}
      <div className="vault-panel rounded-2xl p-5 phone:p-4 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="space-y-1">
            <Link
              to="/decks"
              className="text-xs text-slate-400 hover:text-indigo-300 inline-flex items-center gap-1 mobile-tablet:py-1"
            >
              <ArrowLeft className="w-3.5 h-3.5" /> Torna ai Mazzi
            </Link>
            <h1 className="font-display text-xl sm:text-2xl font-bold text-white flex items-center gap-2">
              <Wand2 className="w-6 h-6 text-indigo-400" /> Creazione Mazzo Guidata con AI
            </h1>
            <p className="text-xs text-slate-400">
              Costruisci un mazzo completo, bilanciato e <strong>100% verificato su Scryfall</strong> partendo da un Comandante, un’idea o dalle carte già nel tuo Vault.
            </p>
            <p className="text-[10px] text-slate-500 leading-relaxed">
              Informativa AI: le preferenze del mazzo (e le carte idonee del Vault se abilitato) vengono elaborate tramite Google Gemini via proxy server-side senza salvataggio lato provider (<code className="text-slate-400">store: false</code>). Richiede account autenticato con email verificata.{' '}
              <Link to="/privacy" className="text-indigo-400 hover:text-indigo-300 underline">
                Privacy Policy
              </Link>
              .
            </p>
          </div>

          <div className="text-xs" data-auth-nonce={authRefreshNonce}>
            {aiStatus === null ? (
              <span className="px-3 py-1.5 rounded-xl bg-slate-800/80 border border-slate-700 text-slate-300 font-semibold inline-flex items-center gap-1.5">
                <Loader2 className="w-3.5 h-3.5 animate-spin" /> Verifica Gemini...
              </span>
            ) : !aiStatus.workerConfigured && !aiStatus.hasLocalKey ? (
              <button
                type="button"
                onClick={() => refreshAiStatus(true)}
                title="Impossibile contattare il servizio AI. Clicca per riprovare la verifica."
                className="px-3 py-1.5 rounded-xl bg-amber-500/15 border border-amber-500/35 text-amber-200 hover:bg-amber-500/25 font-semibold inline-flex items-center gap-1.5 cursor-pointer transition"
              >
                <AlertTriangle className="w-3.5 h-3.5" /> Servizio AI non disponibile
                <RefreshCw className="w-3 h-3 opacity-80" />
              </button>
            ) : aiStatus.workerRequiresAuth && (isDemo || !user) && !aiStatus.hasLocalKey ? (
              <span
                title="Accedi con un account registrato e verificato per usare l'AI Deck Builder."
                className="px-3 py-1.5 rounded-xl bg-amber-500/15 border border-amber-500/35 text-amber-200 font-semibold inline-flex items-center gap-1.5"
              >
                <AlertTriangle className="w-3.5 h-3.5" /> Richiede Account
              </span>
            ) : aiStatus.workerRequiresAuth && user && !user.emailVerified && !aiStatus.hasLocalKey ? (
              <span
                title="Verifica il tuo indirizzo email nelle Impostazioni Account per usare l'AI Deck Builder."
                className="px-3 py-1.5 rounded-xl bg-amber-500/15 border border-amber-500/35 text-amber-200 font-semibold inline-flex items-center gap-1.5"
              >
                <AlertTriangle className="w-3.5 h-3.5" /> Verifica Email Richiesta
              </span>
            ) : (
              <span className="px-3 py-1.5 rounded-xl bg-emerald-500/15 border border-emerald-500/35 text-emerald-200 font-semibold inline-flex items-center gap-1.5">
                <Sparkles className="w-3.5 h-3.5" /> Servizio AI Attivo
              </span>
            )}
          </div>
        </div>

        {/* Stepper */}
        <div className="grid grid-cols-4 phone:grid-cols-2 gap-2 pt-2 border-t border-slate-800 text-xs">
          {(
            [
              [1, '1. Idea & Vincoli'],
              [2, '2. Piano & Slot'],
              [3, '3. Generazione'],
              [4, '4. Anteprima & Salva'],
            ] as const
          ).map(([s, label]) => {
            const active = step === s;
            const done = step > s;
            const busyAny = step === 3 || blueprintLoading || ideasLoading || refining || saving;
            const clickable =
              !busyAny &&
              (s === 1 || (s === 2 && (step >= 2 || hasVisitedStep2)) || (s === 4 && Boolean(draftDeck)));
            return (
              <button
                key={s}
                type="button"
                disabled={!clickable}
                onClick={() => {
                  if (!clickable) return;
                  if (s === 1) blueprintReqIdRef.current++;
                  setStep(s);
                }}
                className={`px-3 py-2 mobile-tablet:py-2.5 rounded-xl border font-semibold text-left truncate transition ${
                  active
                    ? 'bg-indigo-600 border-indigo-400 text-white shadow'
                    : done
                    ? 'bg-emerald-500/15 border-emerald-500/35 text-emerald-200 cursor-pointer'
                    : 'bg-slate-900/80 border-slate-800 text-slate-500'
                }`}
              >
                {done ? '✓ ' : ''}
                {label}
              </button>
            );
          })}
        </div>
      </div>

      {genError && (
        <div className="p-4 rounded-2xl bg-rose-500/10 border border-rose-500/35 text-xs text-rose-200 flex items-start gap-2">
          <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
          <span>{genError}</span>
        </div>
      )}

      {/* ================= STEP 1: IDEA, FORMATO & VINCOLI ================= */}
      {step === 1 && (
        <div className="space-y-5">
          {/* Format & Colors */}
          <section className="vault-panel rounded-2xl p-5 space-y-4">
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-xs">
              <div className="space-y-2">
                <span id="ai-format-label" className="font-bold text-slate-200 block">Formato del Mazzo</span>
                <div className="flex flex-wrap gap-1.5" role="group" aria-labelledby="ai-format-label">
                  {FORMATS.map((f) => (
                    <button
                      key={f}
                      type="button"
                      onClick={() => {
                        if (f !== format) {
                          ideasAbortRef.current?.abort();
                          ideasReqIdRef.current++;
                          setIdeas([]);
                          setIdeasError(null);
                          setIdeasLoading(false);
                          setCmdResults([]);
                        }
                        setFormat(f);
                        setPickingPartner(false);
                        if (!FORMATS_WITH_PARTNER_SLOT.has(f)) {
                          setPartnerCommander(null);
                        }
                        if (
                          FORMAT_RULES[f]?.requiresCommander &&
                          commander &&
                          !isEligibleCommanderForFormat(commander, f)
                        ) {
                          setCommander(null);
                        }
                      }}
                      className={`px-3 py-1.5 mobile-tablet:py-2 rounded-xl font-semibold border cursor-pointer ${
                        format === f
                          ? 'bg-indigo-600 border-indigo-400 text-white'
                          : 'bg-slate-900 border-slate-800 text-slate-400 hover:text-white'
                      }`}
                    >
                      {f}
                    </button>
                  ))}
                </div>
              </div>

              <div className="space-y-2">
                <span id="ai-colors-label" className="font-bold text-slate-200 block">
                  Colori Preferiti <span className="text-slate-500 font-normal">(opzionali se hai un Comandante)</span>
                </span>
                <div className="flex flex-wrap items-center gap-2" role="group" aria-labelledby="ai-colors-label">
                  {(['W', 'U', 'B', 'R', 'G'] as const).map((col) => {
                    const on = colors.includes(col);
                    return (
                      <button
                        key={col}
                        type="button"
                        onClick={() =>
                          setColors((prev) =>
                            prev.includes(col) ? prev.filter((x) => x !== col) : [...prev, col]
                          )
                        }
                        className={`px-2.5 py-1.5 mobile-tablet:px-3 mobile-tablet:py-2 rounded-xl border flex items-center gap-1.5 cursor-pointer transition ${
                          on
                            ? 'bg-indigo-600/30 border-indigo-400 text-white'
                            : 'bg-slate-900 border-slate-800 text-slate-400 opacity-70 hover:opacity-100'
                        }`}
                      >
                        <ManaPip symbol={col} size="sm" />
                      </button>
                    );
                  })}
                  {colors.length > 0 && (
                    <button
                      type="button"
                      onClick={() => setColors([])}
                      className="text-[11px] text-slate-400 hover:text-rose-300 cursor-pointer mobile-tablet:px-2.5 mobile-tablet:py-1.5"
                    >
                      Reset
                    </button>
                  )}
                </div>
              </div>
            </div>
          </section>

          {/* Commander / Key Card + Theme / AI Idea Spark */}
          <section className="vault-panel rounded-2xl p-5 space-y-4">
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-5 text-xs">
              {/* Commander / Key Card Picker */}
              <div className="space-y-2.5">
                <label htmlFor="ai-commander-search" className="font-bold text-slate-200 flex items-center gap-1.5">
                  <Crown className="w-4 h-4 text-amber-300" />
                  {FORMAT_RULES[format]?.requiresCommander
                    ? format === 'Oathbreaker'
                      ? 'Oathbreaker (Planeswalker) & Signature Spell'
                      : 'Comandante (opzionale — o fallo scegliere all’AI)'
                    : 'Carta Chiave / Build-Around (opzionale)'}
                </label>

                {(commander || partnerCommander) && (
                  <div className="space-y-2">
                    <div className="flex flex-wrap gap-2">
                      {[
                        {
                          key: 'cmd',
                          label: '👑 Comandante',
                          card: commander,
                          clear: () => {
                            if (partnerCommander) {
                              setCommander(partnerCommander);
                              setPartnerCommander(null);
                              setColors(
                                (partnerCommander.colorIdentity || partnerCommander.colors || []).filter(
                                  (x): x is 'W' | 'U' | 'B' | 'R' | 'G' =>
                                    ['W', 'U', 'B', 'R', 'G'].includes(x)
                                )
                              );
                            } else {
                              setCommander(null);
                            }
                            setPickingPartner(false);
                          },
                        },
                        {
                          key: 'partner',
                          label: format === 'Oathbreaker' ? '✨ Signature Spell' : '🤝 Partner',
                          card: partnerCommander,
                          clear: () => {
                            setPartnerCommander(null);
                            if (commander) {
                              setColors(
                                (commander.colorIdentity || commander.colors || []).filter(
                                  (x): x is 'W' | 'U' | 'B' | 'R' | 'G' =>
                                    ['W', 'U', 'B', 'R', 'G'].includes(x)
                                )
                              );
                            }
                          },
                        },
                      ]
                        .filter((x) => Boolean(x.card))
                        .map(({ key, label, card, clear }) => (
                          <div
                            key={key}
                            className="p-2 rounded-xl bg-amber-500/10 border border-amber-500/35 flex items-center gap-2.5 flex-1 min-w-[200px]"
                          >
                            <img
                              src={getCardImageUrl(card!)}
                              alt={card!.name}
                              loading="lazy"
                              decoding="async"
                              onError={(e) => handleCardImgError(e, card!.name, card!.scryfallId)}
                              className="w-10 h-14 rounded-lg object-cover shrink-0"
                            />
                            <div className="min-w-0 flex-1">
                              <div className="text-[10px] text-amber-300 font-bold">{label}</div>
                              <div className="font-bold text-white truncate">{card!.name}</div>
                              <ManaCost cost={card!.manaCost} size="xs" />
                            </div>
                            <button
                              type="button"
                              aria-label={`Rimuovi ${card!.name}`}
                              onClick={clear}
                              className="p-1 mobile-tablet:p-2 text-slate-400 hover:text-rose-300 cursor-pointer"
                            >
                              <X className="w-4 h-4" />
                            </button>
                          </div>
                        ))}
                    </div>
                    {FORMATS_WITH_PARTNER_SLOT.has(format) && commander && !partnerCommander && (
                      <button
                        type="button"
                        onClick={() => {
                          setPickingPartner((v) => !v);
                          setCmdResults([]);
                        }}
                        className={`text-[11px] px-2.5 py-1 rounded-lg border font-semibold cursor-pointer ${
                          pickingPartner
                            ? 'bg-amber-500/25 border-amber-400 text-amber-100'
                            : 'bg-slate-900 border-slate-700 text-slate-300 hover:text-white'
                        }`}
                      >
                        {pickingPartner
                          ? format === 'Oathbreaker'
                            ? '✓ Modalità Signature Spell attiva (la prossima scelta sarà la Signature Spell)'
                            : '✓ Modalità Partner attiva (la prossima scelta sarà il Partner)'
                          : format === 'Oathbreaker'
                          ? '+ Aggiungi Signature Spell (Istantaneo / Stregoneria)'
                          : '+ Aggiungi Partner / Background'}
                      </button>
                    )}
                  </div>
                )}

                <div className="relative">
                  <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    id="ai-commander-search"
                    type="text"
                    value={cmdQuery}
                    onChange={(e) => setCmdQuery(e.target.value)}
                    placeholder="Cerca Comandante o carta chiave (IT/EN)..."
                    className="w-full pl-9 pr-8 py-2 rounded-xl bg-slate-900 border border-slate-700 text-white"
                  />
                  {cmdLoading && (
                    <Loader2 className="w-3.5 h-3.5 text-indigo-400 animate-spin absolute right-3 top-1/2 -translate-y-1/2" />
                  )}

                  {cmdResults.length > 0 && (
                    <div className="absolute left-0 right-0 top-full mt-1 z-30 rounded-xl bg-[#141724] border border-slate-700 shadow-2xl max-h-64 overflow-y-auto overscroll-contain divide-y divide-slate-800">
                      {cmdResults.map((sc) => (
                        <button
                          key={sc.id}
                          type="button"
                          onClick={() =>
                            selectCommanderCard({
                              ...scryfallToDeckCard(sc, 1, priceSettings),
                              id: generateId('cmd'),
                            })
                          }
                          className="w-full p-2 mobile-tablet:py-2.5 flex items-center gap-2.5 hover:bg-white/5 text-left cursor-pointer"
                        >
                          <img
                            src={extractScryfallImage(sc, 'thumb') || getFallbackCardSvg(sc.name)}
                            alt={sc.name}
                            loading="lazy"
                            decoding="async"
                            onError={(e) => handleCardImgError(e, sc.name, sc.id)}
                            className="w-8 h-11 rounded object-cover shrink-0"
                          />
                          <div className="min-w-0 flex-1">
                            <div className="font-semibold text-white truncate">
                              {sc.printed_name || sc.name}
                            </div>
                            <div className="text-[10px] text-slate-400 truncate">{sc.type_line}</div>
                          </div>
                          <ManaCost cost={sc.mana_cost || sc.card_faces?.[0]?.mana_cost} size="xs" />
                        </button>
                      ))}
                    </div>
                  )}
                </div>

                {vaultLegendaries.length > 0 && (
                  <div className="space-y-1">
                    <div className="text-[10px] text-emerald-300 font-semibold">
                      📦 Leggendarie già nel tuo Vault (click per scegliere):
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      {vaultLegendaries.map((c) => (
                        <button
                          key={c.id}
                          type="button"
                          onClick={() =>
                            selectCommanderCard({
                              id: generateId('cmd'),
                              scryfallId: c.scryfallId,
                              name: c.name,
                              printedName: c.printedName,
                              setCode: c.setCode,
                              typeLine: c.typeLine,
                              manaCost: c.manaCost,
                              cmc: c.cmc,
                              colors: c.colors,
                              colorIdentity: c.colorIdentity,
                              oracleText: c.oracleText,
                              image: c.image,
                              priceEur: c.priceEur,
                              qty: 1,
                              legalities: c.legalities,
                            })
                          }
                          className="px-2 py-1 mobile-tablet:px-2.5 mobile-tablet:py-1.5 rounded-lg bg-emerald-500/10 hover:bg-emerald-500/20 border border-emerald-500/30 text-emerald-100 text-[11px] cursor-pointer"
                        >
                          {c.name}
                        </button>
                      ))}
                    </div>
                  </div>
                )}
              </div>

              {/* Theme / Idea Description */}
              <div className="space-y-2.5">
                <label htmlFor="ai-deck-theme" className="font-bold text-slate-200 block">
                  Tema, Strategia o Idea del Mazzo
                </label>
                <textarea
                  id="ai-deck-theme"
                  rows={3}
                  value={theme}
                  onChange={(e) => setTheme(e.target.value)}
                  placeholder='Es. "Voglio un mazzo Aristocrats Orzhov divertente ma competitivo a tavolo casual, senza combo infinite da turno 3..."'
                  className="w-full px-3 py-2 rounded-xl bg-slate-900 border border-slate-700 text-white"
                />
                <div className="flex flex-wrap gap-1.5">
                  {QUICK_THEMES.map((t) => (
                    <button
                      key={t}
                      type="button"
                      onClick={() => setTheme(t)}
                      className="px-2 py-0.5 mobile-tablet:px-2.5 mobile-tablet:py-1.5 rounded-lg bg-slate-900 hover:bg-slate-800 border border-slate-800 text-[10px] text-slate-300 cursor-pointer"
                    >
                      + {t}
                    </button>
                  ))}
                </div>

                {/* Optional AI Commander/Idea Suggester */}
                <div className="pt-1 flex flex-wrap items-center justify-between gap-2">
                  <span className="text-[11px] text-slate-400">
                    Indeciso sul Comandante o sulla direzione?
                  </span>
                  <button
                    type="button"
                    disabled={ideasLoading}
                    onClick={handleSuggestIdeas}
                    className="px-3 py-1.5 mobile-tablet:py-2 rounded-xl bg-purple-600/25 hover:bg-purple-600/40 border border-purple-400/35 text-purple-200 font-semibold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                  >
                    {ideasLoading ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <Sparkles className="w-3.5 h-3.5" />
                    )}
                    Suggeriscimi 3 Idee (AI)
                  </button>
                </div>
              </div>
            </div>

            {ideasError && (
              <div className="p-3 rounded-xl bg-rose-500/10 border border-rose-500/30 text-xs text-rose-200">
                {ideasError}
              </div>
            )}

            {ideas.length > 0 && (
              <div className="grid grid-cols-1 md:grid-cols-3 gap-3 pt-2 border-t border-slate-800">
                {ideas.map((idea, idx) => (
                  <div
                    key={`${idea.commanderName}-${idx}`}
                    className="p-3.5 rounded-xl bg-slate-900/90 border border-purple-500/30 flex flex-col justify-between gap-3 text-xs"
                  >
                    <div className="space-y-2">
                      <div className="flex items-start gap-2.5">
                        {idea.commanderCard && (
                          <img
                            src={getCardImageUrl(idea.commanderCard)}
                            alt={idea.commanderName}
                            loading="lazy"
                            decoding="async"
                            onError={(e) =>
                              handleCardImgError(e, idea.commanderCard!.name, idea.commanderCard!.scryfallId)
                            }
                            className="w-12 h-17 rounded-lg object-cover shrink-0 shadow"
                          />
                        )}
                        <div className="min-w-0 space-y-1">
                          <div className="font-display font-bold text-white leading-tight">
                            {idea.title}
                          </div>
                          <div className="text-[11px] text-amber-300 font-semibold truncate">
                            {idea.commanderName}
                          </div>
                          <div className="flex items-center gap-1.5">
                            <ColorIdentityPips colors={idea.colors} size="xs" />
                            {idea.ownedInVault && (
                              <span className="px-1.5 py-0.5 rounded bg-emerald-500/20 text-emerald-200 text-[9px] font-bold">
                                ✓ In Vault
                              </span>
                            )}
                          </div>
                        </div>
                      </div>
                      <p className="text-[11px] text-slate-300 leading-relaxed">{idea.pitch}</p>
                      <div className="flex flex-wrap gap-1">
                        {idea.keySynergies.map((s, i) => (
                          <span
                            key={i}
                            className="px-1.5 py-0.5 rounded bg-slate-950 text-[10px] text-indigo-200"
                          >
                            {s}
                          </span>
                        ))}
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => applyIdea(idea)}
                      className="w-full py-1.5 rounded-lg bg-purple-600 hover:bg-purple-500 text-white font-semibold cursor-pointer"
                    >
                      Scegli questa idea
                    </button>
                  </div>
                ))}
              </div>
            )}
          </section>

          {/* Archetype, Budget, Bracket, Vault Mode, Must-Include */}
          <section className="vault-panel rounded-2xl p-5 space-y-4 text-xs">
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
              <div className="space-y-1.5">
                <span id="ai-archetype-label" className="font-bold text-slate-200 block">Archetipo</span>
                <div className="grid grid-cols-2 gap-1.5" role="group" aria-labelledby="ai-archetype-label">
                  {(Object.keys(ARCHETYPE_LABELS) as DeckArchetype[]).map((a) => (
                    <button
                      key={a}
                      type="button"
                      onClick={() => setArchetype(a)}
                      className={`px-2.5 py-1.5 rounded-xl border font-semibold text-left cursor-pointer ${
                        archetype === a
                          ? 'bg-indigo-600/30 border-indigo-400 text-white'
                          : 'bg-slate-900 border-slate-800 text-slate-400'
                      }`}
                    >
                      {ARCHETYPE_LABELS[a].icon} {ARCHETYPE_LABELS[a].label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="space-y-1.5">
                <span id="ai-budget-label" className="font-bold text-slate-200 block">Fascia di Budget</span>
                <div className="grid grid-cols-2 gap-1.5" role="group" aria-labelledby="ai-budget-label">
                  {(Object.keys(BUDGET_TIER_LABELS) as BudgetTier[]).map((b) => (
                    <button
                      key={b}
                      type="button"
                      onClick={() => setBudgetTier(b)}
                      className={`p-2 rounded-xl border text-left cursor-pointer ${
                        budgetTier === b
                          ? 'bg-emerald-600/25 border-emerald-400 text-white'
                          : 'bg-slate-900 border-slate-800 text-slate-400'
                      }`}
                    >
                      <div className="font-semibold">{BUDGET_TIER_LABELS[b].label}</div>
                      <div className="text-[10px] opacity-80">{BUDGET_TIER_LABELS[b].sub}</div>
                    </button>
                  ))}
                </div>
              </div>

              <div className="space-y-3">
                {format === 'Commander' && (
                  <div className="space-y-1">
                    <label htmlFor="ai-target-bracket" className="font-bold text-slate-200 flex items-center gap-1">
                      <Trophy className="w-3.5 h-3.5 text-amber-300" /> Commander Bracket Target
                    </label>
                    <select
                      id="ai-target-bracket"
                      value={targetBracket}
                      onChange={(e) => setTargetBracket(Number(e.target.value) as 1 | 2 | 3 | 4 | 5)}
                      className="w-full px-3 py-2 rounded-xl bg-slate-900 border border-slate-700 text-white"
                    >
                      <option value={1}>Bracket 1 — Exhibition (0 GC, tematico)</option>
                      <option value={2}>Bracket 2 — Battlecruiser (0 GC, classico)</option>
                      <option value={3}>Bracket 3 — Clash (max 3 GC, 0 Fast Mana GC)</option>
                      <option value={4}>Bracket 4 — High-Power (max 6 GC, max 3 Fast Mana GC)</option>
                      <option value={5}>Bracket 5 — Unlimited / cEDH (nessun limite)</option>
                    </select>
                  </div>
                )}

                <div className="space-y-1">
                  <label htmlFor="ai-vault-mode" className="font-bold text-slate-200 flex items-center gap-1">
                    <Package className="w-3.5 h-3.5 text-emerald-400" /> Uso della tua Collezione ({collection.length} carte)
                  </label>
                  <select
                    id="ai-vault-mode"
                    value={vaultMode}
                    onChange={(e) => setVaultMode(e.target.value as VaultUsageMode)}
                    className="w-full px-3 py-2 rounded-xl bg-slate-900 border border-slate-700 text-white"
                  >
                    <option value="maximize">Massima priorità alle carte nel mio Vault (€0)</option>
                    <option value="balanced">Bilanciato (Vault + migliori staple esterne)</option>
                    <option value="ignore">Ignora collezione (lista ideale pura)</option>
                  </select>
                </div>
              </div>
            </div>

            {/* Must Include + Extra Notes */}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-3 border-t border-slate-800">
              <div className="space-y-2">
                <label htmlFor="ai-must-include" className="font-bold text-slate-200 block">
                  Carte obbligatorie da includere <span className="text-slate-500 font-normal">(opzionale)</span>
                </label>
                <div className="relative">
                  <input
                    id="ai-must-include"
                    type="text"
                    value={mustQuery}
                    onChange={(e) => setMustQuery(e.target.value)}
                    placeholder="Cerca carta da includere per forza..."
                    className="w-full px-3 py-2 rounded-xl bg-slate-900 border border-slate-700 text-white"
                  />
                  {mustResults.length > 0 && (
                    <div className="absolute left-0 right-0 top-full mt-1 z-30 rounded-xl bg-[#141724] border border-slate-700 shadow-2xl max-h-52 overflow-y-auto overscroll-contain divide-y divide-slate-800">
                      {mustResults.map((sc) => (
                        <button
                          key={sc.id}
                          type="button"
                          onClick={() => {
                            const card: DeckCard = {
                              ...scryfallToDeckCard(sc, 1, priceSettings),
                              id: generateId('must'),
                            };
                            if (!mustInclude.some((m) => normalizeCardName(m.name) === normalizeCardName(card.name))) {
                              setMustInclude((prev) => [...prev, card]);
                            }
                            setMustQuery('');
                            setMustResults([]);
                          }}
                          className="w-full px-3 py-2 mobile-tablet:py-2.5 flex items-center justify-between hover:bg-white/5 text-left cursor-pointer"
                        >
                          <span className="font-medium text-white truncate">{sc.name}</span>
                          <ManaCost cost={sc.mana_cost || sc.card_faces?.[0]?.mana_cost} size="xs" />
                        </button>
                      ))}
                    </div>
                  )}
                </div>
                {mustInclude.length > 0 && (
                  <div className="flex flex-wrap gap-1.5">
                    {mustInclude.map((c) => (
                      <span
                        key={c.id}
                        className="px-2 py-0.5 mobile-tablet:py-1 rounded-full bg-indigo-500/20 border border-indigo-400/35 text-indigo-100 text-[11px] inline-flex items-center gap-1"
                      >
                        {c.name}
                        <button
                          type="button"
                          aria-label={`Rimuovi ${c.name}`}
                          onClick={() => setMustInclude((prev) => prev.filter((x) => x.id !== c.id))}
                          className="hover:text-rose-300 cursor-pointer av-hit-expand"
                        >
                          ×
                        </button>
                      </span>
                    ))}
                  </div>
                )}
              </div>

              <div className="space-y-2">
                <label htmlFor="ai-extra-notes" className="font-bold text-slate-200 block">
                  Vincoli o Note Libere <span className="text-slate-500 font-normal">(es. "niente stax", "solo creature tribali")</span>
                </label>
                <input
                  id="ai-extra-notes"
                  type="text"
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  placeholder="Eventuali carte o meccaniche da evitare/favorire..."
                  className="w-full px-3 py-2 rounded-xl bg-slate-900 border border-slate-700 text-white"
                />
              </div>
            </div>

            {/* Step 1 Footer Actions */}
            <div className="flex flex-wrap items-center justify-end gap-2.5 pt-3 border-t border-slate-800">
              <button
                type="button"
                disabled={blueprintLoading}
                onClick={handleGoToBlueprintManual}
                className="px-4 py-2.5 rounded-xl bg-slate-800 hover:bg-slate-700 disabled:opacity-50 text-slate-200 font-semibold cursor-pointer"
              >
                Configura Slot Manualmente →
              </button>
              <button
                type="button"
                disabled={blueprintLoading}
                onClick={handleGoToBlueprintAi}
                className="px-5 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 text-white font-semibold flex items-center gap-2 shadow cursor-pointer"
              >
                {blueprintLoading ? (
                  <Loader2 className="w-4 h-4 animate-spin" />
                ) : (
                  <Sparkles className="w-4 h-4" />
                )}
                {blueprintLoading
                  ? 'Progettazione Piano AI...'
                  : 'Avanti: Genera Piano & Slot con AI →'}
              </button>
            </div>
          </section>
        </div>
      )}

      {/* ================= STEP 2: PIANO STRATEGICO & SLIDER SLOT ================= */}
      {step === 2 && (
        <div className="grid grid-cols-1 lg:grid-cols-[1fr_1.1fr] gap-5 items-start">
          {/* Strategy Summary */}
          <section className="vault-panel rounded-2xl p-5 space-y-4 text-xs">
            <div className="flex items-center justify-between">
              <h2 className="font-display text-base font-bold text-white">
                Piano Strategico del Mazzo
              </h2>
              {blueprint?.modelUsed && (
                <span className="text-[10px] text-indigo-300 font-mono">{blueprint.modelUsed}</span>
              )}
            </div>

            {(commander || partnerCommander) && (
              <div className="space-y-2">
                {[
                  { label: '👑 Comandante', card: commander },
                  { label: format === 'Oathbreaker' ? '✨ Signature Spell' : '🤝 Partner', card: partnerCommander },
                ]
                  .filter((x) => Boolean(x.card))
                  .map(({ label, card }) => (
                    <div
                      key={card!.id}
                      className="p-3 rounded-xl bg-amber-500/10 border border-amber-500/30 flex items-center gap-3"
                    >
                      <img
                        src={getCardImageUrl(card!)}
                        alt={card!.name}
                        loading="lazy"
                        decoding="async"
                        onError={(e) => handleCardImgError(e, card!.name, card!.scryfallId)}
                        className="w-14 h-20 rounded-lg object-cover shadow shrink-0"
                      />
                      <div className="min-w-0 space-y-1">
                        <div className="text-[10px] font-bold uppercase text-amber-300">{label}</div>
                        <div className="font-display text-sm font-bold text-white truncate">
                          {card!.name}
                        </div>
                        <ColorIdentityPips colors={card!.colorIdentity || card!.colors || []} size="xs" />
                      </div>
                    </div>
                  ))}
              </div>
            )}

            <div className="space-y-1.5">
              <label htmlFor="ai-deck-name" className="font-semibold text-slate-300 block">Nome del Mazzo</label>
              <input
                id="ai-deck-name"
                type="text"
                maxLength={150}
                value={deckName}
                onChange={(e) => setDeckName(e.target.value)}
                className="w-full px-3 py-2 rounded-xl bg-slate-900 border border-slate-700 text-sm text-white"
              />
            </div>

            {folders.length > 0 && (
              <div className="space-y-1.5">
                <label htmlFor="ai-deck-folder" className="font-semibold text-slate-300 block">Cartella di Destinazione</label>
                <select
                  id="ai-deck-folder"
                  value={folderId}
                  onChange={(e) => setFolderId(e.target.value)}
                  className="w-full px-3 py-2 rounded-xl bg-slate-900 border border-slate-700 text-white"
                >
                  <option value="">Nessuna cartella</option>
                  {folderTreeOptions.map(({ item: f, pathLabel }) => (
                    <option key={f.id} value={f.id}>
                      📁 {pathLabel}
                    </option>
                  ))}
                </select>
              </div>
            )}

            <div className="space-y-1.5">
              <label htmlFor="ai-win-condition" className="font-semibold text-slate-300 block">Piano di Vittoria / Strategia</label>
              <textarea
                id="ai-win-condition"
                rows={3}
                value={winCondition}
                onChange={(e) => setWinCondition(e.target.value)}
                placeholder="Descrivi come vince il mazzo..."
                className="w-full px-3 py-2 rounded-xl bg-slate-900 border border-slate-700 text-white"
              />
            </div>

            {blueprint?.playPattern && (
              <div className="p-3 rounded-xl bg-slate-900/80 border border-slate-800 space-y-1">
                <div className="font-bold text-indigo-300">Ritmo di Partita</div>
                <p className="text-slate-300 leading-relaxed">{blueprint.playPattern}</p>
              </div>
            )}

            {blueprint?.keySynergies && blueprint.keySynergies.length > 0 && (
              <div className="space-y-1.5">
                <div className="font-semibold text-slate-300">Sinergie Chiave</div>
                <div className="flex flex-wrap gap-1.5">
                  {blueprint.keySynergies.map((syn, i) => (
                    <span
                      key={i}
                      className="px-2.5 py-1 rounded-lg bg-indigo-500/15 border border-indigo-400/30 text-indigo-200 text-[11px]"
                    >
                      ✦ {syn}
                    </span>
                  ))}
                </div>
              </div>
            )}
          </section>

          {/* Editable Slot Sliders */}
          <section className="vault-panel rounded-2xl p-5 space-y-4 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="font-display text-base font-bold text-white flex items-center gap-1.5">
                  <Sliders className="w-4 h-4 text-indigo-400" /> Ripartizione Slot Mainboard
                </h2>
                <p className="text-[11px] text-slate-400">
                  Regola liberamente gli slider prima di far generare le carte a Gemini.
                </p>
              </div>
              <div
                className={`px-3 py-1 rounded-xl font-mono font-bold border ${
                  currentSlotsSum === targetMainSize
                    ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-300'
                    : 'bg-amber-500/15 border-amber-500/40 text-amber-200'
                }`}
              >
                {currentSlotsSum} / {targetMainSize} carte
              </div>
            </div>

            <div className="space-y-3">
              {slotMeta.map((m) => (
                <div key={m.key} className="space-y-1">
                  <div className="flex items-center justify-between gap-2">
                    <label htmlFor={`ai-slot-${m.key}`} className="font-semibold text-slate-200">
                      {m.icon} {m.label}
                    </label>
                    <div className="inline-flex items-center gap-1.5">
                      <button
                        type="button"
                        aria-label={`Riduci ${m.label}`}
                        onClick={() =>
                          setSlots((prev) => ({ ...prev, [m.key]: Math.max(m.min, prev[m.key] - 1) }))
                        }
                        className="hidden mobile-tablet:inline-flex items-center justify-center w-8 h-8 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 font-bold cursor-pointer"
                      >
                        −
                      </button>
                      <span className="font-mono font-bold text-indigo-200 min-w-[2ch] text-center">{slots[m.key]}</span>
                      <button
                        type="button"
                        aria-label={`Aumenta ${m.label}`}
                        onClick={() =>
                          setSlots((prev) => ({ ...prev, [m.key]: Math.min(m.max, prev[m.key] + 1) }))
                        }
                        className="hidden mobile-tablet:inline-flex items-center justify-center w-8 h-8 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 font-bold cursor-pointer"
                      >
                        +
                      </button>
                    </div>
                  </div>
                  <input
                    id={`ai-slot-${m.key}`}
                    type="range"
                    aria-label={`Slot ${m.label}`}
                    min={m.min}
                    max={m.max}
                    value={Math.min(m.max, Math.max(m.min, slots[m.key]))}
                    onChange={(e) =>
                      setSlots((prev) => ({ ...prev, [m.key]: Number(e.target.value) }))
                    }
                    className="w-full accent-indigo-500 cursor-pointer"
                  />
                </div>
              ))}
            </div>

            {currentSlotsSum !== targetMainSize && (
              <div className="flex flex-wrap items-center justify-between gap-2 p-2.5 rounded-xl bg-amber-500/10 border border-amber-500/30 text-amber-200 text-[11px]">
                <span>
                  Differenza di <strong>{currentSlotsSum - targetMainSize > 0 ? `+${currentSlotsSum - targetMainSize}` : currentSlotsSum - targetMainSize}</strong> carte rispetto al formato {format}.
                </span>
                <button
                  type="button"
                  onClick={() =>
                    setSlots((prev) =>
                      normalizeSlotDistribution(prev, format, archetype, Boolean(partnerCommander))
                    )
                  }
                  className="px-2.5 py-1 rounded-lg bg-amber-500/25 hover:bg-amber-500/35 font-semibold cursor-pointer shrink-0"
                >
                  Bilancia a {targetMainSize}
                </button>
              </div>
            )}

            <div className="flex flex-wrap items-center justify-between gap-2 pt-3 border-t border-slate-800">
              <button
                type="button"
                onClick={() => {
                  blueprintReqIdRef.current++;
                  setStep(1);
                }}
                className="px-4 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 font-semibold cursor-pointer"
              >
                ← Indietro
              </button>
              <button
                type="button"
                onClick={handleGenerateFullDeck}
                className="px-5 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white font-bold flex items-center gap-2 shadow cursor-pointer"
              >
                <Wand2 className="w-4 h-4" /> Genera Lista Completa ({targetMainSize} carte) →
              </button>
            </div>
          </section>
        </div>
      )}

      {/* ================= STEP 3: GENERATING + SCRYFALL VERIFICATION ================= */}
      {step === 3 && (
        <section className="vault-panel rounded-2xl p-10 text-center space-y-5">
          <div className="w-16 h-16 mx-auto rounded-2xl bg-indigo-500/20 border border-indigo-400/40 flex items-center justify-center">
            <Loader2 className="w-8 h-8 text-indigo-300 animate-spin" />
          </div>
          <div className="space-y-1.5">
            <h2 className="font-display text-xl font-bold text-white">
              Costruzione e Verifica del Mazzo in corso...
            </h2>
            <p className="text-xs text-slate-400 max-w-md mx-auto">
              {genStageText}
            </p>
          </div>
          <div className="max-w-md mx-auto grid grid-cols-1 gap-2 text-left text-xs text-slate-300">
            <div className="p-2.5 rounded-xl bg-slate-900/80 border border-slate-800">
              1. ✨ Generazione lista sinergica con Gemini (priorità al tuo Vault)
            </div>
            <div className="p-2.5 rounded-xl bg-slate-900/80 border border-slate-800">
              2. 🔍 Verifica 100% delle carte su Scryfall (immagini, prezzi, legalità)
            </div>
            <div className="p-2.5 rounded-xl bg-slate-900/80 border border-slate-800">
              3. ⚖️ Pulizia automatica duplicati/fuori-colore e bilanciamento terre base
            </div>
          </div>
          <div className="pt-2">
            <button
              type="button"
              onClick={handleCancelGeneration}
              className="px-4 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-700 text-xs text-slate-300 hover:text-white font-semibold cursor-pointer"
            >
              Annulla e torna agli slot
            </button>
          </div>
        </section>
      )}

      {/* ================= STEP 4: INTERACTIVE PREVIEW, REFINE & SAVE ================= */}
      {step === 4 && draftDeck && draftAnalytics && (
        <div className="space-y-5">
          {/* Top Metrics & Save Bar */}
          <section className="vault-panel rounded-2xl p-5 phone:p-4 space-y-4">
            <div className="flex flex-wrap items-start justify-between gap-4">
              <div className="space-y-1.5 min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <input
                    type="text"
                    maxLength={150}
                    size={Math.max(18, Math.min(46, (draftDeck.name || '').length + 2))}
                    value={draftDeck.name}
                    onChange={(e) => {
                      const nextName = e.target.value;
                      setDeckName(nextName);
                      setDraftDeck({ ...draftDeck, name: nextName });
                    }}
                    className="font-display text-xl font-bold text-white bg-transparent border-b border-slate-700 focus:border-indigo-400 focus:outline-none pb-0.5 w-auto max-w-full min-w-0 phone:w-full"
                  />
                  <span className="px-2.5 py-0.5 rounded-full bg-indigo-500/20 border border-indigo-400/35 text-indigo-200 text-xs font-semibold">
                    {draftDeck.format}
                  </span>
                  <ColorIdentityPips colors={draftDeck.colorIdentity || []} size="sm" />
                  {draftAnalytics.bracket && (
                    <span
                      className="px-2.5 py-0.5 rounded-full border text-xs font-bold"
                      style={{
                        borderColor: draftAnalytics.bracket.accentColor,
                        color: draftAnalytics.bracket.accentColor,
                      }}
                    >
                      Bracket {draftAnalytics.bracket.bracket}
                    </span>
                  )}
                </div>
                {draftDeck.description && (
                  <p className="text-xs text-slate-300 max-w-3xl leading-relaxed">
                    {draftDeck.description}
                  </p>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={refining || saving}
                  onClick={() => setStep(2)}
                  className="px-3 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 disabled:opacity-50 text-xs text-slate-200 cursor-pointer"
                >
                  ← Modifica Slot
                </button>
                <button
                  type="button"
                  disabled={refining || saving}
                  onClick={handleGenerateFullDeck}
                  className="px-3 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 disabled:opacity-50 text-xs text-slate-200 flex items-center gap-1 cursor-pointer"
                >
                  <RefreshCw className="w-3.5 h-3.5" /> Rigenera
                </button>
                <button
                  type="button"
                  disabled={saving || refining}
                  onClick={handleSaveDraftDeck}
                  className="px-5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white text-xs font-bold flex items-center gap-1.5 shadow cursor-pointer"
                >
                  {saving ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />}
                  {saving ? 'Salvataggio...' : 'Salva Mazzo nel Vault'}
                </button>
              </div>
            </div>

            {/* KPI Strip */}
            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2.5 text-xs">
              <div className="p-3 rounded-xl bg-slate-900/80 border border-slate-800">
                <div className="text-[10px] text-slate-400">Carte Totali</div>
                <div className="text-lg font-bold text-white flex items-center gap-1">
                  {draftAnalytics.totalCards}
                  {draftAnalytics.validation.valid ? (
                    <CheckCircle2 className="w-4 h-4 text-emerald-400" />
                  ) : (
                    <AlertTriangle className="w-4 h-4 text-amber-400" />
                  )}
                </div>
              </div>
              <div className="p-3 rounded-xl bg-slate-900/80 border border-slate-800">
                <div className="text-[10px] text-slate-400">Salute Bilanciamento</div>
                <div className="text-lg font-bold text-emerald-300">
                  {draftAnalytics.balance.score}/100 ({draftAnalytics.balance.grade})
                </div>
              </div>
              <div className="p-3 rounded-xl bg-slate-900/80 border border-slate-800">
                <div className="text-[10px] text-slate-400">CMC Medio</div>
                <div className="text-lg font-bold text-indigo-300">
                  {draftAnalytics.playability.avgCmc.toFixed(2)}
                </div>
              </div>
              <div className="p-3 rounded-xl bg-slate-900/80 border border-slate-800">
                <div className="text-[10px] text-slate-400">Valore Mazzo</div>
                <div className="text-lg font-bold text-white">{formatEur(draftAnalytics.totalEur)}</div>
              </div>
              <div className="p-3 rounded-xl bg-emerald-500/10 border border-emerald-500/25">
                <div className="text-[10px] text-emerald-300">Già nel tuo Vault</div>
                <div className="text-lg font-bold text-emerald-200">
                  {draftAnalytics.ownedCardsCount} carte ({formatEur(draftAnalytics.ownedEur)})
                </div>
              </div>
              <div className="p-3 rounded-xl bg-amber-500/10 border border-amber-500/25">
                <div className="text-[10px] text-amber-300">Da Acquistare</div>
                <div className="text-lg font-bold text-amber-200">
                  {formatEur(draftAnalytics.missingEur)}
                </div>
              </div>
            </div>

            {/* Scryfall Verification Summary + Wishlist Toggle */}
            <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-800 text-[11px]">
              <div className="text-slate-300 flex flex-wrap items-center gap-x-3 gap-y-1">
                <span className="text-emerald-300 font-semibold">
                  ✓ Verificato su Scryfall ({generated?.modelUsed})
                </span>
                {generated && (generated.stats.autoFilledNonLands || 0) > 0 && (
                  <span className="text-indigo-300">
                    • {generated.stats.autoFilledNonLands} magie/supporti integrati per ruolo (Vault/Scryfall)
                  </span>
                )}
                {generated && generated.stats.autoFilledBasics > 0 && (
                  <span>
                    • {generated.stats.autoFilledBasics} terre base bilanciate automaticamente
                  </span>
                )}
                {generated && generated.stats.discardedCount > 0 && (
                  <span className="text-amber-300">
                    • {generated.stats.discardedCount} carte AI scartate (non legali/fuori colore)
                  </span>
                )}
              </div>

              {draftAnalytics.missingCards.length > 0 && (
                <label className="flex items-center gap-2 text-amber-200 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={addMissingToWishlist}
                    onChange={(e) => setAddMissingToWishlist(e.target.checked)}
                    className="accent-amber-500"
                  />
                  <Star className="w-3.5 h-3.5" />
                  <span>
                    Aggiungi le {draftAnalytics.missingCards.length} carte mancanti in Wishlist al salvataggio
                  </span>
                </label>
              )}
            </div>
          </section>

          {/* Quick AI Refinement Bar */}
          <section className="vault-panel rounded-2xl p-4 space-y-3 text-xs border-indigo-500/30">
            <div className="font-bold text-indigo-200 flex items-center gap-1.5">
              <Sparkles className="w-4 h-4 text-indigo-400" /> Rifinitura Rapida AI sul Mazzo Generato
            </div>
            <div className="flex flex-wrap gap-1.5">
              {QUICK_REFINEMENTS.map((q) => (
                <button
                  key={q}
                  type="button"
                  disabled={refining}
                  onClick={() => handleRefineDraft(q)}
                  className="px-2.5 py-1 mobile-tablet:py-2 rounded-lg bg-slate-900 hover:bg-indigo-600/25 border border-slate-700 hover:border-indigo-400/40 text-[11px] text-slate-200 text-left cursor-pointer disabled:opacity-50"
                >
                  ✦ {q}
                </button>
              ))}
            </div>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                handleRefineDraft();
              }}
              className="flex flex-wrap gap-2"
            >
              <input
                type="text"
                value={refineInput}
                onChange={(e) => setRefineInput(e.target.value)}
                placeholder='Chiedi una modifica libera (es. "Sostituisci le terre tappate con terre veloci" o "Aggiungi 3 counter")...'
                className="flex-1 min-w-[240px] phone:min-w-0 phone:w-full px-3 py-2 rounded-xl bg-slate-900 border border-slate-700 text-white"
              />
              <button
                type="submit"
                disabled={refining || !refineInput.trim()}
                className="px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 text-white font-semibold inline-flex items-center gap-1.5 cursor-pointer"
              >
                {refining ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <ArrowRight className="w-3.5 h-3.5" />}
                {refining ? 'Applico modifiche...' : 'Rifinisci'}
              </button>
            </form>

            {lastRefineSummary && (
              <div className="p-3 rounded-xl bg-emerald-500/10 border border-emerald-500/25 space-y-1.5 text-[11px]">
                <div className="font-semibold text-emerald-200">{lastRefineSummary.summary}</div>
                <div className="flex flex-wrap gap-1.5">
                  {lastRefineSummary.changes.map((ch, i) => (
                    <span
                      key={i}
                      className="px-2 py-0.5 rounded bg-slate-950/80 border border-slate-800 text-slate-200"
                    >
                      <span className="text-rose-300">−{ch.remove}</span> →{' '}
                      <span className="text-emerald-300">+{ch.add}</span>
                    </span>
                  ))}
                </div>
              </div>
            )}
          </section>

          {/* Draft Commander / Partner Strip */}
          {(draftDeck.commander || draftDeck.partnerCommander) && (
            <section className="flex flex-wrap gap-3">
              {[
                { label: '👑 Comandante', card: draftDeck.commander },
                {
                  label: draftDeck.format === 'Oathbreaker' ? '✨ Signature Spell' : '🤝 Partner',
                  card: draftDeck.partnerCommander,
                },
              ]
                .filter((x) => Boolean(x.card))
                .map(({ label, card }) => {
                  const owned =
                    ownedByName.get(normalizeCardName(card!.name)) ||
                    ownedByName.get(getFrontFaceLookupKey(card!.name, card!.layout)) ||
                    0;
                  return (
                    <button
                      key={card!.id}
                      type="button"
                      aria-label={`Anteprima ${card!.name}`}
                      onMouseEnter={() => {
                        draftHoverBus.set(card!);
                      }}
                      onFocus={() => {
                        draftHoverBus.set(card!);
                      }}
                      onClick={() => {
                        draftHoverBus.set(card!);
                        if (isCompactViewport) {
                          setTouchPreviewCard(card!);
                          setTouchPreviewFlipped(false);
                        }
                      }}
                      className="vault-panel rounded-2xl p-3 border-amber-500/35 flex items-center gap-3 flex-1 min-w-[240px] phone:min-w-0 text-left cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400"
                    >
                      <img
                        src={getCardImageUrl(card!)}
                        alt={card!.name}
                        loading="lazy"
                        decoding="async"
                        onError={(e) => handleCardImgError(e, card!.name, card!.scryfallId)}
                        className="w-12 h-17 rounded-lg object-cover shadow shrink-0"
                      />
                      <div className="min-w-0 flex-1 space-y-0.5 text-xs">
                        <div className="text-[10px] font-bold uppercase text-amber-300">{label}</div>
                        <div className="font-display text-sm font-bold text-white truncate">
                          {card!.name}
                        </div>
                        <div className="flex items-center gap-2 text-[11px]">
                          <ManaCost cost={card!.manaCost} size="xs" />
                          <span className="font-mono text-emerald-300">{formatEur(card!.priceEur)}</span>
                          <span
                            className={`text-[10px] font-semibold ${
                              owned > 0 ? 'text-emerald-400' : 'text-amber-300'
                            }`}
                          >
                            {owned > 0 ? `✓ In Vault (${owned}x)` : '🛒 Mancante'}
                          </span>
                        </div>
                      </div>
                    </button>
                  );
                })}
            </section>
          )}

          {/* Draft Card List + Sticky Preview */}
          <div className="grid grid-cols-1 lg:grid-cols-[1fr_270px] gap-5 items-start">
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4 items-start">
              {draftAnalytics.grouped.map((sec) => (
                <div key={sec.title} className="vault-panel rounded-2xl p-3.5 space-y-2">
                  <div className="flex items-center justify-between pb-1.5 border-b border-slate-800">
                    <h3 className="font-display text-sm font-bold text-indigo-200">{sec.title}</h3>
                    <span className="px-2 py-0.5 rounded-full bg-slate-800 text-[11px] font-bold text-slate-300">
                      {sec.count}
                    </span>
                  </div>
                  <div className="divide-y divide-slate-800/60">
                    {sec.cards.map((c) => {
                      const owned =
                        ownedByName.get(normalizeCardName(c.name)) ||
                        ownedByName.get(getFrontFaceLookupKey(c.name, c.layout)) ||
                        0;
                      const ownedOk = owned >= c.qty;
                      return (
                        <div
                          key={c.id}
                          onMouseEnter={() => {
                            draftHoverBus.set(c);
                          }}
                          className="py-1.5 mobile-tablet:py-2.5 px-1 flex items-center justify-between gap-2 text-xs hover:bg-white/5 rounded-lg"
                        >
                          <button
                            type="button"
                            aria-label={`Gestisci ${c.name} (${c.qty}x)`}
                            onFocus={() => {
                              draftHoverBus.set(c);
                            }}
                            onClick={() => {
                              draftHoverBus.set(c);
                              setDraftActionCardId(c.id);
                            }}
                            className="flex items-center justify-between gap-2 min-w-0 flex-1 text-left cursor-pointer rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-400"
                          >
                            <div className="flex items-center gap-1.5 min-w-0 flex-1">
                              <span className="font-mono text-slate-400 w-5 shrink-0">{c.qty}x</span>
                              <span
                                className={`text-[10px] font-bold shrink-0 ${
                                  ownedOk ? 'text-emerald-400' : 'text-amber-400'
                                }`}
                                title={ownedOk ? `In Vault (${owned}x)` : 'Non posseduta'}
                              >
                                {ownedOk ? '✓' : '🛒'}
                              </span>
                              <span className="text-slate-100 truncate" title={c.name}>
                                {c.name}
                              </span>
                            </div>
                            <div className="flex items-center gap-1.5 shrink-0">
                              <ManaCost cost={c.manaCost} size="xs" />
                              <span className="text-[10px] font-mono text-emerald-300 min-w-[3.25rem] whitespace-nowrap text-right">
                                {formatEur(c.priceEur)}
                              </span>
                            </div>
                          </button>
                          <button
                            type="button"
                            disabled={refining || saving}
                            title="Rimuovi carta dalla bozza"
                            aria-label={`Rimuovi ${c.name} dalla bozza`}
                            onClick={() => {
                              setDraftDeck((prev) =>
                                prev
                                  ? {
                                      ...prev,
                                      mainboard: prev.mainboard
                                        .map((x) => (x.id === c.id ? { ...x, qty: x.qty - 1 } : x))
                                        .filter((x) => x.qty > 0),
                                    }
                                  : prev
                              );
                            }}
                            className="p-0.5 mobile-tablet:p-2 text-slate-500 hover:text-rose-300 cursor-pointer shrink-0"
                          >
                            <Trash2 className="w-3 h-3 mobile-tablet:w-3.5 mobile-tablet:h-3.5" aria-hidden="true" />
                          </button>
                        </div>
                      );
                    })}
                  </div>
                </div>
              ))}
            </div>

            {/* Sticky Card Preview (isolated leaf component to avoid full-page re-renders on hover) */}
            <DraftStickyCardPreview
              bus={draftHoverBus}
              fallbackCard={draftDeck.commander || draftDeck.mainboard[0] || null}
              ownedByName={ownedByName}
              isTouchDevice={isTouchDevice}
              mainboardIds={draftMainboardIdSet}
              onOpenAction={setDraftActionCardId}
            />
          </div>
        </div>
      )}

      {/* Draft Card Detail & Similar Cards Modal */}
      {draftDeck && draftAnalytics && draftActionCardId && (() => {
        const draftActionCard = draftDeck.mainboard.find((c) => c.id === draftActionCardId) || null;
        if (!draftActionCard) return null;
        const orderedCards = draftAnalytics.grouped.flatMap((sec) => sec.cards);
        const actIdx = orderedCards.findIndex((c) => c.id === draftActionCard.id);
        return (
          <Suspense fallback={null}>
            <DeckCardActionModal
              deck={draftDeck}
              card={draftActionCard}
              sourceZone="mainboard"
              onClose={() => setDraftActionCardId(null)}
              onSaveDeck={async (next) => {
                setDraftDeck(next);
              }}
              hasPrev={actIdx > 0}
              hasNext={actIdx >= 0 && actIdx < orderedCards.length - 1}
              positionLabel={actIdx >= 0 ? `${actIdx + 1} / ${orderedCards.length}` : undefined}
              onPrev={() => actIdx > 0 && setDraftActionCardId(orderedCards[actIdx - 1].id)}
              onNext={() =>
                actIdx >= 0 &&
                actIdx < orderedCards.length - 1 &&
                setDraftActionCardId(orderedCards[actIdx + 1].id)
              }
            />
          </Suspense>
        );
      })()}

      {/* Compact Viewport Touch Card Preview Sheet (< 1024px) */}
      {touchPreviewCard && isCompactViewport && (() => {
        const backUrl = sanitizeScryfallImageUrl(touchPreviewCard.imageBack);
        return (
          <div
            role="dialog"
            aria-modal="true"
            aria-label={`Anteprima ${touchPreviewCard.name}`}
            onClick={(e) => {
              if (e.target === e.currentTarget) setTouchPreviewCard(null);
            }}
            className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-4 av-modal-backdrop"
          >
            <div ref={touchPreviewRef} className="vault-panel max-w-sm w-full rounded-2xl p-5 space-y-3 text-xs av-modal-panel">
              <div className="flex items-center justify-between gap-2 border-b border-slate-800 pb-2.5">
                <h3 className="font-display text-base font-bold text-white truncate">
                  {touchPreviewCard.name}
                </h3>
                <button
                  type="button"
                  aria-label="Chiudi"
                  onClick={() => setTouchPreviewCard(null)}
                  className="text-slate-400 hover:text-white cursor-pointer av-modal-close"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>
              <img
                key={`${touchPreviewCard.id}-${touchPreviewFlipped && backUrl ? 'b' : 'f'}`}
                src={touchPreviewFlipped && backUrl ? backUrl : getCardImageUrl(touchPreviewCard)}
                alt={touchPreviewCard.name}
                decoding="async"
                onError={(e) => handleCardImgError(e, touchPreviewCard.name, touchPreviewCard.scryfallId)}
                className="w-full max-w-[260px] mx-auto aspect-[5/7] object-cover rounded-xl shadow-2xl"
              />
              <div className="flex items-center justify-between gap-2">
                <span className="text-slate-400">{touchPreviewCard.typeLine}</span>
                <ManaCost cost={touchPreviewCard.manaCost} size="xs" />
              </div>
              <div className="flex items-center justify-between text-[11px]">
                <span className="text-slate-400">
                  In Vault:{' '}
                  <strong className="text-white">
                    {ownedByName.get(normalizeCardName(touchPreviewCard.name)) ||
                      ownedByName.get(getFrontFaceLookupKey(touchPreviewCard.name, touchPreviewCard.layout)) ||
                      0}x
                  </strong>
                </span>
                <span className="text-emerald-300 font-bold">{formatEur(touchPreviewCard.priceEur)}</span>
              </div>
              {touchPreviewCard.oracleText && (
                <div className="p-2.5 rounded-xl bg-slate-900/85 border border-slate-800 text-[11px] text-slate-300">
                  <OracleText text={touchPreviewCard.oracleText} size="xs" />
                </div>
              )}
              {backUrl && (
                <button
                  type="button"
                  onClick={() => setTouchPreviewFlipped((f) => !f)}
                  className="w-full py-2.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 font-semibold flex items-center justify-center gap-1.5 cursor-pointer"
                >
                  <RotateCw className="w-4 h-4" /> Gira Carta
                </button>
              )}
            </div>
          </div>
        );
      })()}
    </div>
  );
};

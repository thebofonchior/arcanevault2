import React, { Suspense, lazy, useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import {
  ArrowLeft,
  Search,
  History,
  Share2,
  Printer,
  ShoppingCart,
  Download,
  Upload,
  Trophy,
  BarChart3,
  Activity,
  Dices,
  Layers,
  CheckSquare,
  Trash2,
  Copy,
  Info,
  X,
  Star,
  Globe,
  Tag,
  Loader2,
  Settings,
  ShieldCheck,
  RotateCcw,
  RotateCw,
  AlertTriangle,
  CheckCircle2,
  MessageSquare,
  Infinity as InfinityIcon,
  Lightbulb,
  SlidersHorizontal,
  ChevronDown,
  Users,
  ArrowRightLeft,
  Package,
  PackageOpen,
  Flame,
  Sparkles,
} from 'lucide-react';
import { useVaultStore } from '../store/useVaultStore';
import { flattenFolderTreeOptions, getFolderPathLabel } from '../lib/folderTree';
import type { Album, DeckCard, DeckFormat, DeckZone } from '../types/mtg';
import {
  ROLE_LABELS,
  downloadTextFile,
  formatEur,
  generateId,
  getCardColorCategory,
  getCardCustomGroups,
  getCardImageUrl,
  getFallbackCardSvg,
  getFrontFaceLookupKey,
  getPrimaryCardTypeLabel,
  handleCardImgError,
  inferCardStrategicRole,
  inferCardStrategicRoles,
  isBasicLandName,
  matchesSearchQuery,
  normalizeCardName,
  sanitizeScryfallImageUrl,
  type StrategicRole,
} from '../lib/mtgUtils';
import {
  FORMAT_RULES,
  LEGALITY_EPOCH,
  computeDeckPlayabilityReport,
  evaluateCommanderBracket,
  fetchOfficialGameChangers,
  getCardLegalityIssues,
  getDeckColorIdentity,
  getMaxAllowedCopiesForCard,
  isCommanderLikeFormat,
  validateDeckRules,
} from '../lib/analytics';
import {
  findDeckCombosSpellbook,
  getCachedLiveCombosForBracket,
  getDeckComboSignature,
  type DeckComboScanResult,
} from '../lib/spellbookCombos';
import {
  filterTokensByZones,
  getCachedDeckTokens,
  getDeckTokensSignature,
  resolveDeckTokens,
  type DeckTokenProducer,
  type DeckTokensScanResult,
} from '../lib/deckTokens';
import { exportDeckToChatSummary, exportDeckToTxt, parseImportContentAuto } from '../lib/parsers';
import {
  extractScryfallImage,
  extractScryfallPriceEur,
  findResolvedCard,
  isAbortError,
  normalizeCollectorNumberForLookup,
  resolveScryfallEntriesBatch,
  scryfallToDeckCard,
  searchCardsByName,
  type ScryfallCard,
} from '../lib/scryfall';
import { ColorIdentityPips, MANA_COLOR_NAMES, ManaCost, ManaPip, OracleText } from '../components/ManaSymbol';
import { DonutChart, HorizontalBars, StackedBarChart } from '../components/SvgCharts';
const DeckCardActionModal = lazy(() =>
  import('../components/DeckCardActionModal').then((m) => ({ default: m.DeckCardActionModal }))
);
const DeckAssemblyModal = lazy(() =>
  import('../components/DeckAssemblyModal').then((m) => ({ default: m.DeckAssemblyModal }))
);
const DeckDisassembleModal = lazy(() =>
  import('../components/DeckDisassembleModal').then((m) => ({ default: m.DeckDisassembleModal }))
);
import { ConfirmModal } from '../components/ConfirmModal';
import { FocusTrapDialog } from '../components/FocusTrapDialog';
import {
  computeDeckBalanceReport,
  type DeckArchetype,
} from '../lib/deckBalance';
import { setLiveContextDetail } from '../lib/activityTracker';
import { useDeviceMode } from '../lib/useDeviceMode';

const DeckPlayabilityTab = lazy(() =>
  import('../components/DeckPlayabilityTab').then((m) => ({ default: m.DeckPlayabilityTab }))
);
const DeckBracketTab = lazy(() =>
  import('../components/DeckBracketTab').then((m) => ({ default: m.DeckBracketTab }))
);
const DeckCombosTab = lazy(() =>
  import('../components/DeckCombosTab').then((m) => ({ default: m.DeckCombosTab }))
);
const DeckGoldfishTab = lazy(() =>
  import('../components/DeckGoldfishTab').then((m) => ({ default: m.DeckGoldfishTab }))
);
const DeckBalanceTab = lazy(() =>
  import('../components/DeckBalanceTab').then((m) => ({ default: m.DeckBalanceTab }))
);
const DeckTokensTab = lazy(() =>
  import('../components/DeckTokensTab').then((m) => ({ default: m.DeckTokensTab }))
);
const DeckVersionHistoryModal = lazy(() =>
  import('../components/DeckVersionHistoryModal').then((m) => ({ default: m.DeckVersionHistoryModal }))
);
const ShoppingListModal = lazy(() =>
  import('../components/ShoppingListModal').then((m) => ({ default: m.ShoppingListModal }))
);

const TabChunkFallback: React.FC = () => (
  <div className="vault-panel rounded-2xl p-10 flex items-center justify-center gap-2 text-xs text-slate-400">
    <Loader2 className="w-4 h-4 animate-spin text-indigo-400" aria-hidden="true" />
    <span>Caricamento sezione...</span>
  </div>
);

interface HoverPreviewBus {
  currentId: string | null;
  listeners: Set<(id: string | null) => void>;
  set: (id: string | null) => void;
  subscribe: (fn: (id: string | null) => void) => () => void;
}

function createHoverPreviewBus(): HoverPreviewBus {
  const bus: HoverPreviewBus = {
    currentId: null,
    listeners: new Set(),
    set(id) {
      if (bus.currentId === id) return;
      bus.currentId = id;
      for (const fn of bus.listeners) fn(id);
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

interface OwnedCardLocation {
  cardId: string;
  albumName: string;
  setCode: string;
  collectorNumber?: string;
  foil: boolean;
  language: string;
  condition: string;
  qty: number;
  scryfallId?: string;
}

function lookupOwnedQty(
  ownedByName: Map<string, number>,
  name: string,
  layout?: string
): number {
  const full = normalizeCardName(name);
  const direct = ownedByName.get(full);
  if (direct !== undefined && direct > 0) return direct;
  const front = getFrontFaceLookupKey(name, layout);
  if (front && front !== full) return ownedByName.get(front) || 0;
  return 0;
}

function ownedLocationMatchesDeckCard(loc: OwnedCardLocation, dc: DeckCard): boolean {
  if (dc.foil !== undefined && Boolean(loc.foil) !== Boolean(dc.foil)) {
    return false;
  }
  if (dc.scryfallId && loc.scryfallId && dc.scryfallId === loc.scryfallId) {
    return true;
  }
  const dcSet = (dc.setCode || '').toUpperCase();
  if (dcSet && loc.setCode === dcSet) {
    const dcCn = normalizeCollectorNumberForLookup(
      (dc.collectorNumber || '').trim().toLowerCase().replace(/[★☆†‡]+$/g, '')
    );
    const locCn = normalizeCollectorNumberForLookup(
      (loc.collectorNumber || '').trim().toLowerCase().replace(/[★☆†‡]+$/g, '')
    );
    if (!dcCn || !locCn) return true;
    return dcCn === locCn;
  }
  return false;
}

const DeckStickyCardPreview: React.FC<{
  bus: HoverPreviewBus;
  deck: import('../types/mtg').DeckRecord;
  ownedByName: Map<string, number>;
  ownedDetailsByName: Map<string, OwnedCardLocation[]>;
  zoneCards: DeckCard[];
  isTouchDevice: boolean;
  onOpenAction: (cardId: string) => void;
}> = React.memo(({ bus, deck, ownedByName, ownedDetailsByName, zoneCards, isTouchDevice, onOpenAction }) => {
  const [hoveredId, setHoveredId] = useState<string | null>(bus.currentId);
  const [flipped, setFlipped] = useState(false);

  useEffect(() => {
    return bus.subscribe((id) => {
      setHoveredId(id);
      setFlipped(false);
    });
  }, [bus]);

  useEffect(() => {
    setHoveredId(null);
    setFlipped(false);
  }, [deck.id]);

  const previewTarget = useMemo(() => {
    if (hoveredId) {
      if (deck.commander?.id === hoveredId) return deck.commander;
      if (deck.partnerCommander?.id === hoveredId) return deck.partnerCommander;
      const found =
        deck.mainboard.find((c) => c.id === hoveredId) ||
        deck.sideboard.find((c) => c.id === hoveredId) ||
        deck.maybeboard.find((c) => c.id === hoveredId);
      if (found) return found;
    }
    return deck.commander || deck.mainboard[0] || null;
  }, [hoveredId, deck]);

  const safePreviewBack = previewTarget ? sanitizeScryfallImageUrl(previewTarget.imageBack) : undefined;

  return (
    <div className="vault-panel rounded-2xl p-4 space-y-3 max-lg:hidden">
      <div className="text-xs font-bold uppercase text-indigo-300">Anteprima Carta</div>
      {previewTarget ? (
        <>
          <img
            key={`${previewTarget.id}-${flipped ? 'b' : 'f'}`}
            width={240}
            height={336}
            src={flipped && safePreviewBack ? safePreviewBack : getCardImageUrl(previewTarget)}
            alt={previewTarget.name}
            decoding="async"
            onError={(e) => handleCardImgError(e, previewTarget.name, previewTarget.scryfallId)}
            className="w-full max-w-[240px] mx-auto aspect-[5/7] object-cover rounded-xl shadow-2xl"
          />
          <div className="space-y-1 text-xs">
            <div className="font-bold text-white flex items-center justify-between gap-2">
              <span className="truncate">{previewTarget.name}</span>
              <ManaCost cost={previewTarget.manaCost} size="xs" />
            </div>
            <div className="text-[11px] text-slate-400">{previewTarget.typeLine}</div>
            <div className="flex items-center justify-between text-[11px]">
              <span className="text-slate-400">
                In Vault:{' '}
                <strong className="text-white">
                  {lookupOwnedQty(ownedByName, previewTarget.name, previewTarget.layout)}x
                </strong>
              </span>
              <span className="text-emerald-300 font-bold">{formatEur(previewTarget.priceEur)}</span>
            </div>
            {(() => {
              const norm = normalizeCardName(previewTarget.name);
              const front = norm.includes('//') ? norm.split('//')[0].trim() : '';
              const locs =
                ownedDetailsByName.get(norm) ||
                (front ? ownedDetailsByName.get(front) : undefined) ||
                [];
              if (!locs.length) return null;
              return (
                <div className="pt-1 space-y-1">
                  <div className="text-[10px] font-semibold uppercase tracking-wide text-slate-400">
                    Posizione in Collezione
                  </div>
                  <div className="space-y-1 max-h-24 overflow-y-auto av-untrap-scroll">
                    {locs.map((loc) => {
                      const exact = ownedLocationMatchesDeckCard(loc, previewTarget);
                      return (
                        <div
                          key={loc.cardId}
                          className={`flex items-center justify-between gap-1.5 px-2 py-1 rounded-lg border text-[10px] ${
                            exact
                              ? 'bg-emerald-500/10 border-emerald-500/35 text-emerald-100'
                              : 'bg-slate-900/80 border-slate-800 text-slate-300'
                          }`}
                        >
                          <span className="truncate">
                            📁 <strong>{loc.albumName}</strong> ·{' '}
                            <span className="font-mono uppercase">
                              {loc.setCode}
                              {loc.collectorNumber ? ` #${loc.collectorNumber}` : ''}
                            </span>
                            {loc.foil ? ' ✨' : ''} · {loc.language}
                          </span>
                          <span className="shrink-0 font-bold">
                            {loc.qty}x {exact ? '✓' : ''}
                          </span>
                        </div>
                      );
                    })}
                  </div>
                </div>
              );
            })()}
            {previewTarget.oracleText && (
              <div className="mt-1.5 p-2 rounded-xl bg-slate-900/85 border border-slate-800 text-[11px] text-slate-300 max-h-28 overflow-y-auto av-untrap-scroll">
                <OracleText text={previewTarget.oracleText} size="xs" />
              </div>
            )}
          </div>
          <div className="flex gap-1.5">
            {safePreviewBack && (
              <button
                type="button"
                onClick={() => setFlipped((f) => !f)}
                className="flex-1 py-1.5 mobile-tablet:py-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs text-slate-200 flex items-center justify-center gap-1 cursor-pointer"
              >
                <RotateCw className="w-3 h-3" /> Gira
              </button>
            )}
            {zoneCards.some((z) => z.id === previewTarget.id) && (
              <button
                type="button"
                onClick={() => onOpenAction(previewTarget.id)}
                className="flex-1 py-1.5 mobile-tablet:py-2 rounded-lg bg-indigo-600/25 hover:bg-indigo-600/40 text-indigo-200 text-xs font-semibold cursor-pointer"
              >
                ⚙ Zona / Gruppo / Set
              </button>
            )}
          </div>
        </>
      ) : (
        <p className="text-xs text-slate-500 py-8 text-center">
          {isTouchDevice
            ? 'Tocca una carta per gestirla o vederla in anteprima.'
            : "Passa su una carta per l'anteprima."}
        </p>
      )}
    </div>
  );
});

type DeckTab = 'builder' | 'tokens' | 'balance' | 'analytics' | 'playability' | 'bracket' | 'combos' | 'goldfish';

const DECK_TAB_LABELS: Record<DeckTab, string> = {
  builder: 'Editor Lista',
  tokens: 'Token & Pedine',
  balance: 'Bilanciamento',
  analytics: 'Analisi Mana & Curve',
  playability: 'Giocabilità',
  bracket: 'Commander Bracket',
  combos: 'Rilevatore Combo',
  goldfish: 'Goldfish / Test Mano',
};
type GroupCriterion = 'type' | 'cmc' | 'color' | 'rarity' | 'role' | 'owned' | 'custom';
type SortCriterion = 'cmc_asc' | 'cmc_desc' | 'name_asc' | 'price_desc' | 'price_asc' | 'rarity_desc';

const RARITY_RANK: Record<string, number> = {
  mythic: 4,
  special: 4,
  bonus: 4,
  rare: 3,
  uncommon: 2,
  common: 1,
};
const FORMATS: DeckFormat[] = [
  'Commander',
  'Historic Brawl',
  'Duel Commander',
  'Pauper Commander',
  'Standard',
  'Modern',
  'Pioneer',
  'Pauper',
  'Legacy',
  'Vintage',
  'Premodern',
  'Brawl',
  'Oathbreaker',
  'Casual',
];
const FORMATS_WITH_PARTNER_SLOT = new Set<DeckFormat>([
  'Commander',
  'Duel Commander',
  'Pauper Commander',
  'Oathbreaker',
]);

export const DeckDetailPage: React.FC = () => {
  const { deckId } = useParams<{ deckId: string }>();
  const navigate = useNavigate();
  const { isPhone, isCompactViewport, isMobileOrTablet, isTouchDevice } = useDeviceMode();
  const [showMobileFilters, setShowMobileFilters] = useState(false);
  const [commanderPreview, setCommanderPreview] = useState<DeckCard | null>(null);
  const [commanderPreviewFlipped, setCommanderPreviewFlipped] = useState(false);
  const [balanceTabMounted, setBalanceTabMounted] = useState(false);

  const deck = useVaultStore((s) => s.decks.find((d) => d.id === deckId));
  const collection = useVaultStore((s) => s.collection);
  const albums = useVaultStore((s) => s.meta.albums);
  const wishlists = useVaultStore((s) => s.meta.wishlists);
  const folders = useVaultStore((s) => s.meta.deckFolders);
  const priceSettings = useVaultStore((s) => s.meta.priceSettings);
  const saveDeck = useVaultStore((s) => s.saveDeck);
  const duplicateDeck = useVaultStore((s) => s.duplicateDeck);
  const deleteDeck = useVaultStore((s) => s.deleteDeck);
  const addCardToDeck = useVaultStore((s) => s.addCardToDeck);
  const addWishlistBulk = useVaultStore((s) => s.addWishlistBulk);
  const publishDeck = useVaultStore((s) => s.publishDeck);
  const unpublishDeck = useVaultStore((s) => s.unpublishDeck);
  const toggleDeckFriendsShare = useVaultStore((s) => s.toggleDeckFriendsShare);
  const addToast = useVaultStore((s) => s.addToast);

  const mountedRef = useRef(true);
  const hydratingLegalityRef = useRef(false);
  const importReaderRef = useRef<FileReader | null>(null);
  const abortImportReader = useCallback(() => {
    const reader = importReaderRef.current;
    if (!reader) return;
    reader.onload = null;
    reader.onerror = null;
    try {
      reader.abort();
    } catch {
      // ignore abort state errors
    }
    importReaderRef.current = null;
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      abortImportReader();
    };
  }, [abortImportReader]);
  const [wishlistBusy, setWishlistBusy] = useState(false);
  const [deckBusy, setDeckBusy] = useState(false);
  const [savingSettings, setSavingSettings] = useState(false);

  const activeDeckIdRef = useRef<string | undefined>(deck?.id);
  useEffect(() => {
    activeDeckIdRef.current = deck?.id;
  }, [deck?.id]);

  const [tab, setTab] = useState<DeckTab>('builder');

  useEffect(() => {
    if (!deck) return;
    setLiveContextDetail(
      `/decks/${encodeURIComponent(deck.id)}`,
      `${deck.format} · Tab: ${DECK_TAB_LABELS[tab] || tab}`
    );
  }, [deck?.id, deck?.format, tab]);
  const [balanceArchetype, setBalanceArchetype] = useState<DeckArchetype>('balanced');
  const [activeZone, setActiveZone] = useState<DeckZone>('mainboard');
  const [groupBy, setGroupBy] = useState<GroupCriterion>('type');
  const [subGroupBy, setSubGroupBy] = useState<'' | GroupCriterion>('');
  const [sortBy, setSortBy] = useState<SortCriterion>('cmc_asc');
  const [layoutMode, setLayoutMode] = useState<'list' | 'stacks'>('list');

  // Card Adder (Collection vs Scryfall multilingual + dest zone)
  const [addSource, setAddSource] = useState<'scryfall' | 'collection'>('scryfall');
  const [addDestZone, setAddDestZone] = useState<DeckZone | 'commander' | 'partner'>('mainboard');
  const [addQuery, setAddQuery] = useState('');
  const [addResults, setAddResults] = useState<ScryfallCard[]>([]);
  const [searchingAdd, setSearchingAdd] = useState(false);

  // In-Deck Filters
  const [filterSearch, setFilterSearch] = useState('');
  const [filterColors, setFilterColors] = useState<string[]>([]);
  const [filterType, setFilterType] = useState('ALL');
  const [filterCmc, setFilterCmc] = useState('ALL');
  const [filterRarity, setFilterRarity] = useState('ALL');
  const [filterRole, setFilterRole] = useState('ALL');
  const [filterOwned, setFilterOwned] = useState<'all' | 'owned' | 'missing'>('all');

  // Sticky Preview Sidebar bus (isolates hover updates so hovering rows never re-renders DeckDetailPage)
  const [hoverBus] = useState<HoverPreviewBus>(() => createHoverPreviewBus());
  const [actionCardId, setActionCardId] = useState<string | null>(null);

  // Bulk Selection
  const [selectMode, setSelectMode] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [newGroupName, setNewGroupName] = useState('');
  const [bulkGroupTarget, setBulkGroupTarget] = useState('');
  const [bulkDupDeckId, setBulkDupDeckId] = useState('');
  const [bulkDupZone, setBulkDupZone] = useState<DeckZone>('mainboard');
  const [bulkWishlistId, setBulkWishlistId] = useState(wishlists[0]?.id || 'wish_main');

  // Modals
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const [importText, setImportText] = useState('');
  const [importFilename, setImportFilename] = useState('');
  const [importReplace, setImportReplace] = useState(false);
  const [importing, setImporting] = useState(false);
  const [wantsOpen, setWantsOpen] = useState(false);
  const [assemblyOpen, setAssemblyOpen] = useState(false);
  const [disassembleModalState, setDisassembleModalState] = useState<{
    sourceAlbum: Album | null;
  } | null>(null);
  const [proxyOpen, setProxyOpen] = useState(false);
  const [proxyScope, setProxyScope] = useState<'missing' | 'main' | 'all'>('missing');
  const [proxyIncludeBasics, setProxyIncludeBasics] = useState(false);
  const [exportOpen, setExportOpen] = useState(false);
  const [exportMode, setExportMode] = useState<'txt' | 'chat'>('txt');
  const [hyperInfoOpen, setHyperInfoOpen] = useState(false);
  const [verifyingLegality, setVerifyingLegality] = useState(false);
  const [confirmState, setConfirmState] = useState<{
    title: string;
    message: string;
    confirmLabel?: string;
    danger?: boolean;
    onConfirm: () => void | Promise<void>;
  } | null>(null);

  // Deck Settings form
  const [sName, setSName] = useState('');
  const [sFormat, setSFormat] = useState<DeckFormat>('Commander');
  const [sFolder, setSFolder] = useState('');
  const [sDesc, setSDesc] = useState('');
  const [sCi, setSCi] = useState<string[]>([]);

  // Reset transient per-deck UI state when switching between decks
  useEffect(() => {
    abortImportReader();
    setTab('builder');
    setActiveZone('mainboard');
    setAddDestZone('mainboard');
    hoverBus.set(null);
    setActionCardId(null);
    setSelectedIds(new Set());
    setSelectMode(false);
    setBulkDupDeckId('');
    setBulkGroupTarget('');
    setAddQuery('');
    setAddResults([]);
    setSearchingAdd(false);
    setComboScanState(null);
    setTokensError(null);
    setFilterSearch('');
    setFilterColors([]);
    setFilterType('ALL');
    setFilterCmc('ALL');
    setFilterRarity('ALL');
    setFilterRole('ALL');
    setFilterOwned('all');
    setSettingsOpen(false);
    setHistoryOpen(false);
    setImportOpen(false);
    setImportText('');
    setImportFilename('');
    setImportReplace(false);
    setWantsOpen(false);
    setAssemblyOpen(false);
    setDisassembleModalState(null);
    setProxyOpen(false);
    setExportOpen(false);
    setHyperInfoOpen(false);
    setCommanderPreview(null);
    setShowMobileFilters(false);
    setConfirmState(null);
    setBalanceArchetype('balanced');
    setBalanceTabMounted(false);
  }, [deckId, abortImportReader, hoverBus]);

  useEffect(() => {
    if (!importOpen) abortImportReader();
  }, [importOpen, abortImportReader]);

  useEffect(() => {
    if (tab === 'balance') setBalanceTabMounted(true);
  }, [tab]);

  // Keep addDestZone valid when deck format changes
  useEffect(() => {
    if (!deck) return;
    const fmtSupportsCmd = Boolean(FORMAT_RULES[deck.format]?.requiresCommander);
    if (addDestZone === 'partner' && !FORMATS_WITH_PARTNER_SLOT.has(deck.format)) {
      setAddDestZone('mainboard');
    } else if (addDestZone === 'commander' && !fmtSupportsCmd) {
      setAddDestZone('mainboard');
    }
  }, [deck?.format, addDestZone]);

  // Clear compact-only commander preview overlay when resizing back to desktop
  useEffect(() => {
    if (!isCompactViewport && commanderPreview) {
      setCommanderPreview(null);
    }
  }, [isCompactViewport, commanderPreview]);

  // Escape handler for inline modals (respects higher modals / open dialogs)
  useEffect(() => {
    if (!settingsOpen && !importOpen && !exportOpen && !proxyOpen && !hyperInfoOpen && !commanderPreview) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      if (confirmState || actionCardId || historyOpen || wantsOpen) return;
      if (document.querySelector('dialog[open]')) return;
      const expectedInlineDialogs =
        Number(settingsOpen) +
        Number(importOpen) +
        Number(exportOpen) +
        Number(proxyOpen) +
        Number(hyperInfoOpen) +
        Number(Boolean(commanderPreview && isCompactViewport));
      if (document.querySelectorAll('[role="dialog"]').length > expectedInlineDialogs) return;
      if (commanderPreview) setCommanderPreview(null);
      else if (hyperInfoOpen) setHyperInfoOpen(false);
      else if (proxyOpen) setProxyOpen(false);
      else if (exportOpen) setExportOpen(false);
      else if (importOpen && !importing) {
        abortImportReader();
        setImportOpen(false);
        setImportText('');
        setImportFilename('');
        setImportReplace(false);
      } else if (settingsOpen && !savingSettings) {
        setSettingsOpen(false);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [
    settingsOpen,
    savingSettings,
    importOpen,
    importing,
    exportOpen,
    proxyOpen,
    hyperInfoOpen,
    commanderPreview,
    isCompactViewport,
    confirmState,
    actionCardId,
    historyOpen,
    wantsOpen,
    abortImportReader,
  ]);

  useEffect(() => {
    if (!wishlists.some((w) => w.id === bulkWishlistId) && wishlists[0]) {
      setBulkWishlistId(wishlists[0].id);
    }
  }, [wishlists, bulkWishlistId]);

  // Live Game Changers sync for Bracket
  const [gcSet, setGcSet] = useState<Set<string> | undefined>(undefined);
  useEffect(() => {
    let alive = true;
    fetchOfficialGameChangers()
      .then((s) => {
        if (alive) setGcSet(s);
      })
      .catch(() => {
        // Non-fatal: fallback to local GC list
      });
    return () => {
      alive = false;
    };
  }, []);

  // Automatic live Commander Spellbook combo scan for Bracket & Combos (tagged by deckComboSig to prevent cross-deck leaks)
  const deckComboSig = useMemo(() => (deck ? getDeckComboSignature(deck) : ''), [deck]);
  const [comboScanState, setComboScanState] = useState<{
    sig: string;
    result: DeckComboScanResult;
  } | null>(null);
  const [comboLoading, setComboLoading] = useState(false);

  const comboScan =
    comboScanState && comboScanState.sig === deckComboSig ? comboScanState.result : null;

  const setComboScanForCurrentDeck = (scan: DeckComboScanResult) => {
    setComboScanState({ sig: deckComboSig, result: scan });
  };

  // Automatic Scryfall token/emblem/marker detection for the deck (cached & debounced)
  const deckTokensSig = useMemo(() => (deck ? getDeckTokensSignature(deck) : ''), [deck]);
  const [tokenScanState, setTokenScanState] = useState<{
    sig: string;
    result: DeckTokensScanResult;
  } | null>(() => {
    if (!deck) return null;
    const cached = getCachedDeckTokens(deck);
    return cached ? { sig: getDeckTokensSignature(deck), result: cached } : null;
  });
  const [tokensLoading, setTokensLoading] = useState(false);
  const [tokensError, setTokensError] = useState<string | null>(null);
  const [tokensRefreshNonce, setTokensRefreshNonce] = useState(0);
  const tokensForceRef = useRef(false);

  const tokenScan =
    tokenScanState && tokenScanState.sig === deckTokensSig ? tokenScanState.result : null;

  const activeDeckTokens = useMemo(
    () =>
      filterTokensByZones(tokenScan?.tokens || [], {
        includeSideboard: true,
        includeMaybeboard: false,
      }),
    [tokenScan]
  );

  const refreshDeckTokens = useCallback(() => {
    tokensForceRef.current = true;
    setTokensRefreshNonce((n) => n + 1);
  }, []);

  useEffect(() => {
    if (!deck || !deckTokensSig) {
      setTokenScanState(null);
      setTokensLoading(false);
      setTokensError(null);
      return;
    }
    const force = tokensForceRef.current;
    tokensForceRef.current = false;

    if (!force) {
      const cached = getCachedDeckTokens(deck);
      if (cached) {
        setTokenScanState({ sig: deckTokensSig, result: cached });
        setTokensLoading(false);
        setTokensError(null);
        return;
      }
    }

    let alive = true;
    const targetSig = deckTokensSig;
    const controller = new AbortController();
    const delayMs = force ? 0 : 450;
    setTokensLoading(true);
    setTokensError(null);

    const timer = window.setTimeout(() => {
      if (!alive) return;
      resolveDeckTokens(deck, {
        forceRefresh: force,
        priceSettings,
        signal: controller.signal,
      })
        .then((res) => {
          if (!alive) return;
          setTokenScanState({ sig: targetSig, result: res });
          setTokensError(null);
        })
        .catch((err) => {
          if (!alive || isAbortError(err)) return;
          setTokensError((err as Error).message || 'Impossibile rilevare i token del mazzo da Scryfall.');
        })
        .finally(() => {
          if (alive) setTokensLoading(false);
        });
    }, delayMs);

    return () => {
      alive = false;
      window.clearTimeout(timer);
      controller.abort();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [deckTokensSig, tokensRefreshNonce]);

  useEffect(() => {
    if (!deck || !deckComboSig || deck.format !== 'Commander') {
      setComboScanState(null);
      setComboLoading(false);
      return;
    }
    let alive = true;
    const targetSig = deckComboSig;
    const timer = window.setTimeout(() => {
      if (!alive) return;
      setComboLoading(true);
      findDeckCombosSpellbook(deck, false)
        .then((res) => {
          if (alive) setComboScanState({ sig: targetSig, result: res });
        })
        .catch(() => {
          if (alive) setComboScanState((prev) => (prev?.sig === targetSig ? null : prev));
        })
        .finally(() => {
          if (alive) setComboLoading(false);
        });
    }, 550);
    return () => {
      alive = false;
      window.clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [deckComboSig, deck?.format]);

  // Debounced Scryfall search for card adder (multilingual, exact-match boost & fallbacks)
  useEffect(() => {
    if (addSource !== 'scryfall' || addQuery.trim().length < 2) {
      setAddResults([]);
      setSearchingAdd(false);
      return;
    }
    let alive = true;
    const controller = new AbortController();
    const t = setTimeout(async () => {
      setSearchingAdd(true);
      try {
        const list = await searchCardsByName(addQuery, {
          extraFilter: 'game:paper',
          limit: 8,
          includeMultilingual: true,
          signal: controller.signal,
        });
        if (alive) setAddResults(list);
      } catch (err) {
        if (!alive || isAbortError(err)) return;
        setAddResults([]);
      } finally {
        if (alive) setSearchingAdd(false);
      }
    }, 280);
    return () => {
      alive = false;
      clearTimeout(t);
      controller.abort();
    };
  }, [addQuery, addSource]);

  const collectionAdderMatches = useMemo(() => {
    if (addSource !== 'collection' || addQuery.trim().length < 2) return [];
    const q = addQuery.trim();
    return collection
      .filter((c) => matchesSearchQuery(`${c.name} ${c.printedName || ''} ${c.setCode}`, q))
      .slice(0, 8);
  }, [collection, addQuery, addSource]);

  // Owned quantities & exact album/edition locations (depends ONLY on collection & albums, NOT on deck edits!)
  const allDecks = useVaultStore((s) => s.decks);
  const { ownedByName, ownedDetailsByName } = useMemo(() => {
    const albumMap = new Map(albums.map((a) => [a.id, getFolderPathLabel(albums, a.id) || a.name]));
    const owned = new Map<string, number>();
    const details = new Map<string, OwnedCardLocation[]>();
    const pushDetail = (key: string, loc: OwnedCardLocation) => {
      let arr = details.get(key);
      if (!arr) {
        arr = [];
        details.set(key, arr);
      }
      arr.push(loc);
    };
    for (const c of collection) {
      const qty = c.qty || 1;
      const k = normalizeCardName(c.name);
      const loc: OwnedCardLocation = {
        cardId: c.id,
        albumName: albumMap.get(c.albumId) || 'Collezione',
        setCode: (c.setCode || '???').toUpperCase(),
        collectorNumber: c.collectorNumber,
        foil: Boolean(c.foil),
        language: (c.language || 'IT').toUpperCase(),
        condition: c.condition || 'NM',
        qty,
        scryfallId: c.scryfallId,
      };
      owned.set(k, (owned.get(k) || 0) + qty);
      pushDetail(k, loc);
      const front = getFrontFaceLookupKey(c.name, c.layout);
      if (front && front !== k) {
        owned.set(front, (owned.get(front) || 0) + qty);
        pushDetail(front, loc);
      }
    }
    return { ownedByName: owned, ownedDetailsByName: details };
  }, [collection, albums]);

  // Cross-deck usage contention (recomputes only when decks change, never re-scanning 10k-card collection)
  const deckUsageMap = useMemo(() => {
    const usage = new Map<string, { total: number; decks: Array<{ id: string; name: string; qty: number }> }>();
    for (const d of allDecks) {
      const all = [
        ...(d.commander ? [d.commander] : []),
        ...(d.partnerCommander ? [d.partnerCommander] : []),
        ...d.mainboard,
        ...d.sideboard,
      ];
      const perDeck = new Map<string, number>();
      for (const dc of all) {
        const k = normalizeCardName(dc.name);
        perDeck.set(k, (perDeck.get(k) || 0) + (dc.qty || 1));
        const f = getFrontFaceLookupKey(dc.name, dc.layout);
        if (f && f !== k) {
          perDeck.set(f, (perDeck.get(f) || 0) + (dc.qty || 1));
        }
      }
      for (const [k, q] of perDeck) {
        if (!usage.has(k)) usage.set(k, { total: 0, decks: [] });
        const entry = usage.get(k)!;
        entry.total += q;
        entry.decks.push({ id: d.id, name: d.name, qty: q });
      }
    }
    return usage;
  }, [allDecks]);

  const otherDecksForBulkCopy = useMemo(() => {
    if (!selectMode || !deck) return [];
    return allDecks
      .filter((d) => d.id !== deck.id)
      .map((d) => ({ id: d.id, name: d.name }));
  }, [selectMode, deck, allDecks]);

  // Defer heavy synchronous analytics on edits to the active deck so inputs/filters stay responsive
  const deferredDeck = useDeferredValue(deck);
  const analyticsDeck = deferredDeck && deck && deferredDeck.id === deck.id ? deferredDeck : deck;

  const report = useMemo(() => (analyticsDeck ? computeDeckPlayabilityReport(analyticsDeck) : null), [analyticsDeck]);
  const currentDeckId = deck?.id || '';
  const handleAddCardFromBalance = useCallback(
    async (dc: Omit<DeckCard, 'id'>, zone: DeckZone) => {
      if (!currentDeckId) return;
      await addCardToDeck(currentDeckId, dc, zone);
      addToast(`"${dc.name}" aggiunta in ${zone}!`, 'success');
    },
    [currentDeckId, addCardToDeck, addToast]
  );
  const handleJumpToBuilderRole = useCallback((role: StrategicRole) => {
    setFilterRole(role);
    setActiveZone('mainboard');
    setTab('builder');
  }, []);
  const handleJumpToTokenProducer = useCallback(
    (producer: DeckTokenProducer) => {
      setTab('builder');
      if (producer.zone === 'commander') {
        hoverBus.set(producer.cardId);
        const cmdCard =
          deck?.commander?.id === producer.cardId
            ? deck.commander
            : deck?.partnerCommander?.id === producer.cardId
            ? deck.partnerCommander
            : deck?.commander || null;
        if (cmdCard && isCompactViewport) {
          setCommanderPreview(cmdCard);
          setCommanderPreviewFlipped(false);
        }
        return;
      }
      setActiveZone(producer.zone);
      setFilterSearch(producer.name);
      setFilterColors([]);
      setFilterType('ALL');
      setFilterCmc('ALL');
      setFilterRarity('ALL');
      setFilterRole('ALL');
      setFilterOwned('all');
      hoverBus.set(producer.cardId);
    },
    [deck?.commander, deck?.partnerCommander, hoverBus, isCompactViewport]
  );
  const bracketReport = useMemo(
    () =>
      analyticsDeck && FORMAT_RULES[analyticsDeck.format]?.requiresCommander
        ? evaluateCommanderBracket(
            analyticsDeck,
            gcSet,
            comboScan?.included ?? getCachedLiveCombosForBracket(analyticsDeck)
          )
        : null,
    [analyticsDeck, gcSet, comboScan]
  );
  const validation = useMemo(() => (analyticsDeck ? validateDeckRules(analyticsDeck) : null), [analyticsDeck]);

  // Economy breakdown (Valore Mazzo incl. Side / Già Possedute / Da Acquistare)
  const economy = useMemo(() => {
    if (!deck)
      return {
        total: 0,
        ownedEur: 0,
        missingEur: 0,
        missingList: [] as Array<{ card: DeckCard; missingQty: number }>,
      };
    const remainingOwned = new Map(ownedByName);
    const all = [
      ...(deck.commander ? [deck.commander] : []),
      ...(deck.partnerCommander ? [deck.partnerCommander] : []),
      ...deck.mainboard,
      ...deck.sideboard,
    ];
    let total = 0;
    let ownedEur = 0;
    let missingEur = 0;
    const missingMap = new Map<string, { card: DeckCard; missingQty: number }>();

    for (const c of all) {
      const q = c.qty || 1;
      const p = c.priceEur || 0;
      total += p * q;
      const k = normalizeCardName(c.name);
      const front = getFrontFaceLookupKey(c.name, c.layout);
      const ownedKey = remainingOwned.has(k) ? k : front && remainingOwned.has(front) ? front : k;
      const avail = remainingOwned.get(ownedKey) || 0;
      const usedOwned = Math.min(q, avail);
      remainingOwned.set(ownedKey, Math.max(0, avail - usedOwned));
      if (front && front !== ownedKey && remainingOwned.has(front)) {
        remainingOwned.set(front, Math.max(0, (remainingOwned.get(front) || 0) - usedOwned));
      }
      if (k !== ownedKey && remainingOwned.has(k)) {
        remainingOwned.set(k, Math.max(0, (remainingOwned.get(k) || 0) - usedOwned));
      }
      const miss = q - usedOwned;
      ownedEur += p * usedOwned;
      missingEur += p * miss;
      if (miss > 0) {
        const existing = missingMap.get(k);
        if (existing) {
          existing.missingQty += miss;
        } else {
          missingMap.set(k, { card: c, missingQty: miss });
        }
      }
    }
    return {
      total,
      ownedEur,
      missingEur,
      missingList: Array.from(missingMap.values()),
    };
  }, [deck, ownedByName]);

  const zoneCards = useMemo(() => (deck ? deck[activeZone] || [] : []), [deck, activeZone]);

  // Apply In-Deck Multi-Filters (memoized so hover preview doesn't recompute)
  const filteredZoneCards = useMemo(() => {
    return zoneCards.filter((c) => {
      if (filterSearch.trim()) {
        const hay = `${c.name} ${c.printedName || ''} ${c.typeLine || ''} ${c.oracleText || ''}`;
        if (!matchesSearchQuery(hay, filterSearch)) return false;
      }
      if (filterColors.length) {
        const cat = getCardColorCategory(c);
        const cols = c.colors || [];
        const ok = filterColors.some((fc) =>
          fc === 'M' ? cat === 'M' : fc === 'C' ? cat === 'C' : cols.includes(fc)
        );
        if (!ok) return false;
      }
      if (filterType !== 'ALL' && getPrimaryCardTypeLabel(c.typeLine) !== filterType) return false;
      if (filterCmc !== 'ALL') {
        const cmc = Math.round(c.cmc || 0);
        if (filterCmc === '7+' ? cmc < 7 : cmc !== Number(filterCmc)) return false;
      }
      if (filterRarity !== 'ALL' && (c.rarity || '').toLowerCase() !== filterRarity) return false;
      if (filterRole !== 'ALL') {
        const primaryMatch = inferCardStrategicRole(c) === filterRole;
        const multiMatch = (inferCardStrategicRoles(c) as string[]).includes(filterRole);
        if (!primaryMatch && !multiMatch) return false;
      }
      if (filterOwned !== 'all') {
        const owned = lookupOwnedQty(ownedByName, c.name, c.layout);
        if (filterOwned === 'owned' && owned < (c.qty || 1)) return false;
        if (filterOwned === 'missing' && owned >= (c.qty || 1)) return false;
      }
      return true;
    });
  }, [
    zoneCards,
    filterSearch,
    filterColors,
    filterType,
    filterCmc,
    filterRarity,
    filterRole,
    filterOwned,
    ownedByName,
  ]);

  // Prune selectedIds ONLY when filteredZoneCards changes (never rebuild validIds Set on every checkbox toggle!)
  useEffect(() => {
    setSelectedIds((prev) => {
      if (prev.size === 0) return prev;
      const validIds = new Set(filteredZoneCards.map((c) => c.id));
      let needsPrune = false;
      for (const id of prev) {
        if (!validIds.has(id)) {
          needsPrune = true;
          break;
        }
      }
      if (!needsPrune) return prev;
      const next = new Set<string>();
      for (const id of prev) {
        if (validIds.has(id)) next.add(id);
      }
      return next;
    });
  }, [filteredZoneCards]);

  // 2-level grouping (memoized)
  const groupedSections = useMemo(() => {
    const getGroupKeys = (c: DeckCard, crit: GroupCriterion): string[] => {
      switch (crit) {
        case 'type':
          return [getPrimaryCardTypeLabel(c.typeLine)];
        case 'cmc': {
          const v = Math.round(c.cmc || 0);
          return [`CMC ${v >= 7 ? '7+' : v}`];
        }
        case 'color': {
          const cat = getCardColorCategory(c);
          const map: Record<string, string> = {
            W: 'Bianco', U: 'Blu', B: 'Nero', R: 'Rosso', G: 'Verde', C: 'Incolore', M: 'Multicolore',
          };
          return [map[cat] || 'Altro'];
        }
        case 'rarity': {
          const r = (c.rarity || 'common').toLowerCase();
          return [r === 'mythic' ? 'Mitiche' : r === 'rare' ? 'Rare' : r === 'uncommon' ? 'Non Comuni' : 'Comuni'];
        }
        case 'role': {
          const r = inferCardStrategicRole(c);
          return [`${ROLE_LABELS[r].icon} ${ROLE_LABELS[r].label}`];
        }
        case 'owned': {
          const owned = lookupOwnedQty(ownedByName, c.name, c.layout);
          return [owned >= (c.qty || 1) ? '✓ Possedute in Vault' : '🛒 Mancanti'];
        }
        case 'custom': {
          const g = getCardCustomGroups(c);
          return g.length ? g : ['Senza Gruppo'];
        }
      }
    };

    const sortCardList = (cards: DeckCard[]) =>
      cards.slice().sort((a, b) => {
        switch (sortBy) {
          case 'cmc_desc':
            return (b.cmc || 0) - (a.cmc || 0) || a.name.localeCompare(b.name);
          case 'name_asc':
            return a.name.localeCompare(b.name);
          case 'price_desc':
            return (b.priceEur || 0) - (a.priceEur || 0);
          case 'price_asc':
            return (a.priceEur || 0) - (b.priceEur || 0);
          case 'rarity_desc':
            return (
              (RARITY_RANK[(b.rarity || '').toLowerCase()] || 0) -
              (RARITY_RANK[(a.rarity || '').toLowerCase()] || 0)
            );
          default:
            return (a.cmc || 0) - (b.cmc || 0) || a.name.localeCompare(b.name);
        }
      });

    const map = new Map<string, DeckCard[]>();
    for (const c of filteredZoneCards) {
      for (const k of getGroupKeys(c, groupBy)) {
        if (!map.has(k)) map.set(k, []);
        map.get(k)!.push(c);
      }
    }
    return Array.from(map.entries())
      .map(([title, cards]) => {
        const sorted = sortCardList(cards);
        const subGroups: Array<{ subTitle: string; cards: DeckCard[] }> = [];
        if (subGroupBy && subGroupBy !== groupBy) {
          const sm = new Map<string, DeckCard[]>();
          for (const c of sorted) {
            for (const sk of getGroupKeys(c, subGroupBy)) {
              if (!sm.has(sk)) sm.set(sk, []);
              sm.get(sk)!.push(c);
            }
          }
          for (const [st, sc] of sm.entries()) {
            subGroups.push({ subTitle: st, cards: sc });
          }
        }
        return {
          title,
          cards: sorted,
          subGroups,
          count: cards.reduce((s, c) => s + (c.qty || 1), 0),
        };
      })
      .sort((a, b) => b.count - a.count);
  }, [filteredZoneCards, groupBy, subGroupBy, sortBy, ownedByName]);

  // Multi-role Balance & Diagnostics Engine (memoized & deferred)
  const balanceReport = useMemo(
    () =>
      analyticsDeck && report
        ? computeDeckBalanceReport(analyticsDeck, {
            archetype: balanceArchetype,
            playabilityReport: report,
            bracketReport,
          })
        : null,
    [analyticsDeck, report, bracketReport, balanceArchetype]
  );

  // Proxy A4 filtered cards (computed only when modal is open)
  const proxyCards = useMemo(() => {
    if (!proxyOpen || !deck) return [];
    const raw: Array<{ name: string; image?: string; scryfallId?: string; setCode?: string; collectorNumber?: string; qty: number }> = [];
    if (proxyScope === 'missing') {
      for (const m of economy.missingList) {
        if (!proxyIncludeBasics && isBasicLandName(m.card.name)) continue;
        raw.push({
          name: m.card.name,
          image: m.card.image,
          scryfallId: m.card.scryfallId,
          setCode: m.card.setCode,
          collectorNumber: m.card.collectorNumber,
          qty: m.missingQty,
        });
      }
    } else {
      const list = [
        ...(deck.commander ? [deck.commander] : []),
        ...(deck.partnerCommander ? [deck.partnerCommander] : []),
        ...deck.mainboard,
        ...(proxyScope === 'all' ? deck.sideboard : []),
      ];
      for (const c of list) {
        if (!proxyIncludeBasics && isBasicLandName(c.name)) continue;
        raw.push({
          name: c.name,
          image: c.image,
          scryfallId: c.scryfallId,
          setCode: c.setCode,
          collectorNumber: c.collectorNumber,
          qty: c.qty || 1,
        });
      }
    }
    return raw.flatMap((c) => {
      const safeQty = Math.min(100, Math.max(0, Math.floor(Number(c.qty) || 0)));
      return Array.from({ length: safeQty }).map(() => c);
    });
  }, [proxyOpen, deck, proxyScope, proxyIncludeBasics, economy.missingList]);

  // Export preview text (computed only when modal is open)
  const exportPreviewText = useMemo(() => {
    if (!exportOpen || !deck || !report || !bracketReport) return '';
    return exportMode === 'txt'
      ? exportDeckToTxt(deck)
      : exportDeckToChatSummary(deck, {
          avgCmc: report.avgCmc,
          totalLands: report.totalLands,
          powerScore: report.powerScore,
          bracket: deck.format === 'Commander' ? bracketReport.bracket : undefined,
        });
  }, [exportOpen, exportMode, deck, report, bracketReport]);

  const actionCard = useMemo(
    () => (actionCardId ? zoneCards.find((c) => c.id === actionCardId) || null : null),
    [actionCardId, zoneCards]
  );

  // Pre-compute per-card legality issues once per deck update instead of per-row on every mouse hover
  const legalityIssuesById = useMemo(() => {
    const map = new Map<string, ReturnType<typeof getCardLegalityIssues>>();
    if (!deck) return map;
    for (const c of zoneCards) {
      map.set(c.id, getCardLegalityIssues(c, deck));
    }
    return map;
  }, [deck, zoneCards]);

  const folderTreeOptions = useMemo(() => flattenFolderTreeOptions(folders), [folders]);

  if (!deck || !report || !bracketReport || !validation || !balanceReport) {
    return (
      <div className="vault-panel rounded-2xl p-10 text-center space-y-3">
        <p className="text-slate-300">Mazzo non trovato.</p>
        <Link to="/decks" className="text-indigo-400 text-xs hover:underline">
          ← Torna ai Mazzi
        </Link>
      </div>
    );
  }

  const totalMain =
    (deck.commander ? 1 : 0) +
    (deck.partnerCommander ? 1 : 0) +
    deck.mainboard.reduce((s, c) => s + (c.qty || 1), 0);
  const deckCi = getDeckColorIdentity(deck);
  const deckFolderName = deck.folderId ? getFolderPathLabel(folders, deck.folderId) : '';
  const linkedAlbum = deck.linkedAlbumId
    ? albums.find((a) => a.id === deck.linkedAlbumId) || null
    : null;
  const linkedAlbumPath = linkedAlbum ? getFolderPathLabel(albums, linkedAlbum.id) || linkedAlbum.name : '';
  const linkedAlbumCopies = useMemo(
    () =>
      linkedAlbum
        ? collection
            .filter((c) => c.albumId === linkedAlbum.id)
            .reduce((sum, c) => sum + (c.qty || 1), 0)
        : 0,
    [linkedAlbum, collection]
  );

  const activeFiltersCount =
    (filterSearch ? 1 : 0) +
    (filterColors.length ? 1 : 0) +
    (filterType !== 'ALL' ? 1 : 0) +
    (filterCmc !== 'ALL' ? 1 : 0) +
    (filterRarity !== 'ALL' ? 1 : 0) +
    (filterRole !== 'ALL' ? 1 : 0) +
    (filterOwned !== 'all' ? 1 : 0);

  const supportsCommander = Boolean(FORMAT_RULES[deck.format]?.requiresCommander);
  const supportsPartnerSlot = FORMATS_WITH_PARTNER_SLOT.has(deck.format);

  const updateZoneCards = async (updater: (cards: DeckCard[]) => DeckCard[]): Promise<boolean> => {
    if (deckBusy) return false;
    setDeckBusy(true);
    try {
      const latest = useVaultStore.getState().decks.find((d) => d.id === deck.id);
      if (!latest) return false;
      await saveDeck({ ...latest, [activeZone]: updater(latest[activeZone] || []) });
      return true;
    } catch {
      // Error toast already emitted by useVaultStore.saveDeck
      return false;
    } finally {
      if (mountedRef.current) setDeckBusy(false);
    }
  };

  const toggleSelectCard = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const resetFilters = () => {
    setFilterSearch('');
    setFilterColors([]);
    setFilterType('ALL');
    setFilterCmc('ALL');
    setFilterRarity('ALL');
    setFilterRole('ALL');
    setFilterOwned('all');
  };

  const handleAddCardDirect = async (dc: Omit<DeckCard, 'id'>) => {
    if (deckBusy) return;
    const targetDeckId = deck.id;
    setDeckBusy(true);
    try {
      const latest = useVaultStore.getState().decks.find((d) => d.id === targetDeckId);
      if (!latest) return;
      const latestSupportsCmd = Boolean(FORMAT_RULES[latest.format]?.requiresCommander);
      const latestSupportsPartner = FORMATS_WITH_PARTNER_SLOT.has(latest.format);
      const canonicalKey = (name: string, layout?: string) => {
        const norm = normalizeCardName(name);
        if (norm.includes('//') && layout !== 'split' && layout !== 'room' && layout !== 'aftermath') {
          return norm.split('//')[0].trim() || norm;
        }
        return norm;
      };
      const stripNameFromMain = (cards: DeckCard[], cardName: string) => {
        const targetNorm = normalizeCardName(cardName);
        const targetFront = targetNorm.includes('//') ? targetNorm.split('//')[0].trim() : targetNorm;
        return cards
          .map((c) => {
            const cn = normalizeCardName(c.name);
            const cf = cn.includes('//') ? cn.split('//')[0].trim() : cn;
            if (cn === targetNorm || cf === targetFront) {
              return (c.qty || 1) > 1 ? { ...c, qty: (c.qty || 1) - 1 } : null;
            }
            return c;
          })
          .filter((c): c is DeckCard => Boolean(c));
      };
      if (addDestZone === 'commander' && latestSupportsCmd) {
        const cmd = { ...dc, id: generateId('cmd'), qty: 1, isCommander: true };
        const cmdIssues = getCardLegalityIssues(cmd, latest, { isCommanderSlot: true });
        let nextMain = stripNameFromMain([...latest.mainboard], cmd.name);
        if (latest.commander && normalizeCardName(latest.commander.name) !== normalizeCardName(cmd.name)) {
          nextMain = mergeCardsIntoZone(nextMain, [
            { ...latest.commander, id: generateId('dc'), qty: 1, isCommander: false },
          ]);
        }
        const nextPartner =
          latest.partnerCommander &&
          normalizeCardName(latest.partnerCommander.name) === normalizeCardName(cmd.name)
            ? null
            : latest.partnerCommander;
        await saveDeck({
          ...latest,
          commander: cmd,
          partnerCommander: nextPartner,
          mainboard: nextMain,
          coverImage: cmd.image || latest.coverImage,
        });
        if (!mountedRef.current || activeDeckIdRef.current !== targetDeckId) return;
        const cmdWarns: string[] = [];
        if (cmdIssues.banned) cmdWarns.push(`bandita in ${latest.format}`);
        else if (cmdIssues.notLegal) cmdWarns.push(`non legale in ${latest.format}`);
        addToast(
          cmdWarns.length
            ? `"${dc.name}" impostato come Comandante (attenzione: ${cmdWarns.join(', ')}).`
            : `"${dc.name}" impostato come Comandante!`,
          cmdWarns.length ? 'warning' : 'success'
        );
      } else if (addDestZone === 'partner' && latestSupportsPartner) {
        if (latest.commander && normalizeCardName(latest.commander.name) === normalizeCardName(dc.name)) {
          addToast(`"${dc.name}" è già impostato come Comandante principale.`, 'warning');
          return;
        }
        const pCmd = { ...dc, id: generateId('cmd'), qty: 1, isCommander: true };
        const partnerIssues = getCardLegalityIssues(pCmd, latest, { isCommanderSlot: true });
        let nextMain = stripNameFromMain([...latest.mainboard], pCmd.name);
        if (
          latest.partnerCommander &&
          normalizeCardName(latest.partnerCommander.name) !== normalizeCardName(pCmd.name)
        ) {
          nextMain = mergeCardsIntoZone(nextMain, [
            { ...latest.partnerCommander, id: generateId('dc'), qty: 1, isCommander: false },
          ]);
        }
        await saveDeck({ ...latest, partnerCommander: pCmd, mainboard: nextMain });
        if (!mountedRef.current || activeDeckIdRef.current !== targetDeckId) return;
        const partnerWarns: string[] = [];
        if (partnerIssues.banned) partnerWarns.push(`bandita in ${latest.format}`);
        else if (partnerIssues.notLegal) partnerWarns.push(`non legale in ${latest.format}`);
        if (latest.format === 'Oathbreaker' && partnerIssues.colorViolation) {
          partnerWarns.push("fuori identità colore dell'Oathbreaker");
        }
        const slotLabel = latest.format === 'Oathbreaker' ? 'impostata come Signature Spell' : 'impostato come Partner';
        addToast(
          partnerWarns.length
            ? `"${dc.name}" ${slotLabel} (attenzione: ${partnerWarns.join(', ')}).`
            : `"${dc.name}" ${slotLabel}!`,
          partnerWarns.length ? 'warning' : 'success'
        );
      } else {
        const zone: DeckZone =
          addDestZone === 'sideboard' || addDestZone === 'maybeboard' ? addDestZone : 'mainboard';
        const addQty = Math.max(1, Math.round(Number(dc.qty) || 1));
        const warnReasons: string[] = [];
        if (zone === 'mainboard' || zone === 'sideboard') {
          const addNorm = normalizeCardName(dc.name);
          const addCanon = canonicalKey(dc.name, dc.layout);
          const activeCards: DeckCard[] = [
            ...(latest.commander ? [latest.commander] : []),
            ...(latest.partnerCommander ? [latest.partnerCommander] : []),
            ...latest.mainboard,
            ...latest.sideboard,
          ];
          const existingCopies = activeCards
            .filter((c) => {
              const cn = normalizeCardName(c.name);
              return cn === addNorm || canonicalKey(c.name, c.layout) === addCanon;
            })
            .reduce((sum, c) => sum + Math.max(1, Math.round(Number(c.qty) || 1)), 0);
          const maxAllowed = getMaxAllowedCopiesForCard(dc, latest.format);
          if (Number.isFinite(maxAllowed) && existingCopies + addQty > maxAllowed) {
            addToast(
              `Limite copie raggiunto per "${dc.name}" (${existingCopies}/${maxAllowed} in ${latest.format}).`,
              'warning'
            );
            return;
          }
          const legalIssues = getCardLegalityIssues({ ...dc, id: 'check', qty: existingCopies + addQty }, latest);
          if (legalIssues.banned) warnReasons.push(`bandita in ${latest.format}`);
          else if (legalIssues.notLegal) warnReasons.push(`non legale in ${latest.format}`);
          if (legalIssues.colorViolation) warnReasons.push('fuori identità colore del Comandante');
        }
        await addCardToDeck(latest.id, dc, zone);
        if (!mountedRef.current || activeDeckIdRef.current !== targetDeckId) return;
        addToast(
          warnReasons.length
            ? `"${dc.name}" aggiunta in ${zone} — attenzione: ${warnReasons.join(' · ')}.`
            : `"${dc.name}" aggiunta in ${zone}!`,
          warnReasons.length ? 'warning' : 'success'
        );
      }
      if (mountedRef.current && activeDeckIdRef.current === targetDeckId) {
        setAddQuery('');
        setAddResults([]);
      }
    } catch (err) {
      if (mountedRef.current) {
        addToast((err as Error).message || 'Errore aggiunta carta al mazzo.', 'error');
      }
    } finally {
      if (mountedRef.current) setDeckBusy(false);
    }
  };

  const handleVerifyLegalityHydrate = async () => {
    if (verifyingLegality || hydratingLegalityRef.current) return;
    const targetDeckId = deck.id;
    hydratingLegalityRef.current = true;
    setVerifyingLegality(true);
    try {
      const all = [
        ...(deck.commander ? [deck.commander] : []),
        ...(deck.partnerCommander ? [deck.partnerCommander] : []),
        ...deck.mainboard,
        ...deck.sideboard,
        ...deck.maybeboard,
      ];
      const lookup = await resolveScryfallEntriesBatch(all);
      if (!mountedRef.current || activeDeckIdRef.current !== targetDeckId) return;
      const latestDeck = useVaultStore.getState().decks.find((d) => d.id === targetDeckId);
      if (!latestDeck) return;
      const hydrate = (c: DeckCard): DeckCard => {
        const sc = findResolvedCard(c, lookup);
        if (!sc) return c;
        const base = scryfallToDeckCard(sc, c.qty, priceSettings);
        const cSet = (c.setCode || '').trim().toUpperCase();
        const scSet = (sc.set || '').trim().toUpperCase();
        const cCn = normalizeCollectorNumberForLookup((c.collectorNumber || '').toLowerCase());
        const scCn = normalizeCollectorNumberForLookup((sc.collector_number || '').toLowerCase());
        const isExactPrint =
          (!c.scryfallId && (!cSet || cSet === '???')) ||
          (Boolean(c.scryfallId) && c.scryfallId === sc.id) ||
          (Boolean(cSet && cSet !== '???') && cSet === scSet && (!cCn || !scCn || cCn === scCn));
        const foilAwarePrice = c.foil
          ? extractScryfallPriceEur(sc, true, priceSettings)
          : base.priceEur;
        return {
          ...c,
          scryfallId: isExactPrint ? base.scryfallId : c.scryfallId,
          setCode: isExactPrint ? base.setCode || c.setCode : c.setCode,
          setName: isExactPrint ? base.setName || c.setName : c.setName,
          collectorNumber: isExactPrint ? base.collectorNumber || c.collectorNumber : c.collectorNumber,
          rarity: isExactPrint ? base.rarity || c.rarity : c.rarity || base.rarity,
          typeLine: base.typeLine || c.typeLine,
          manaCost: base.manaCost || c.manaCost,
          cmc: base.cmc,
          colors: base.colors,
          colorIdentity: base.colorIdentity,
          oracleText: base.oracleText || c.oracleText,
          power: base.power ?? c.power,
          toughness: base.toughness ?? c.toughness,
          image: isExactPrint ? c.image || base.image : c.image || base.image,
          imageBack: isExactPrint ? c.imageBack || base.imageBack : c.imageBack || base.imageBack,
          legalities: base.legalities,
          cardmarketUrl: isExactPrint ? base.cardmarketUrl || c.cardmarketUrl : c.cardmarketUrl || base.cardmarketUrl,
          edhrecUrl: base.edhrecUrl || c.edhrecUrl,
          priceEur: isExactPrint && foilAwarePrice && foilAwarePrice > 0 ? foilAwarePrice : c.priceEur,
          priceUsd: isExactPrint ? base.priceUsd ?? c.priceUsd : c.priceUsd,
          edhrecRank: base.edhrecRank ?? c.edhrecRank,
          reserved: base.reserved ?? c.reserved,
          producedMana: base.producedMana ?? c.producedMana,
          layout: base.layout || c.layout,
        };
      };
      await saveDeck({
        ...latestDeck,
        commander: latestDeck.commander ? hydrate(latestDeck.commander) : null,
        partnerCommander: latestDeck.partnerCommander ? hydrate(latestDeck.partnerCommander) : null,
        mainboard: latestDeck.mainboard.map(hydrate),
        sideboard: latestDeck.sideboard.map(hydrate),
        maybeboard: latestDeck.maybeboard.map(hydrate),
        legalityEpoch: LEGALITY_EPOCH,
      });
      if (mountedRef.current && activeDeckIdRef.current === targetDeckId) {
        addToast('Legalità, costi mana e identità colore aggiornati da Scryfall!', 'success');
      }
    } catch (err) {
      if (mountedRef.current && activeDeckIdRef.current === targetDeckId) {
        addToast((err as Error).message || 'Errore durante la verifica su Scryfall.', 'error');
      }
    } finally {
      hydratingLegalityRef.current = false;
      if (mountedRef.current) setVerifyingLegality(false);
    }
  };

  const handleAddMissingToWishlist = async () => {
    if (wishlistBusy) return;
    if (!economy.missingList.length) {
      addToast('Possiedi già tutte le carte di questo mazzo!', 'success');
      return;
    }
    setWishlistBusy(true);
    try {
      const targetWl = wishlists[0]?.id || 'wish_main';
      const now = Date.now();
      await addWishlistBulk(
        economy.missingList.map((m) => ({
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
          priority: 'alta' as const,
          addedAt: now,
        }))
      );
      addToast(`${economy.missingList.length} carte mancanti aggiunte alla Wishlist!`, 'success');
    } catch (err) {
      addToast((err as Error).message || 'Errore durante aggiunta alla Wishlist.', 'error');
    } finally {
      if (mountedRef.current) setWishlistBusy(false);
    }
  };

  const handleDeleteCustomGroup = async (groupName: string) => {
    if (deckBusy) return;
    setDeckBusy(true);
    try {
      const latest = useVaultStore.getState().decks.find((d) => d.id === deck.id);
      if (!latest) return;
      const strip = (cards: DeckCard[]) =>
        cards.map((c) => {
          const next = getCardCustomGroups(c).filter((g) => g !== groupName);
          return { ...c, customGroups: next, customGroup: next[0] };
        });
      await saveDeck({
        ...latest,
        customGroups: (latest.customGroups || []).filter((g) => g.name !== groupName),
        mainboard: strip(latest.mainboard),
        sideboard: strip(latest.sideboard),
        maybeboard: strip(latest.maybeboard),
      });
      if (bulkGroupTarget === groupName) setBulkGroupTarget('');
      addToast(`Gruppo "${groupName}" eliminato.`, 'info');
    } catch (err) {
      addToast((err as Error).message || 'Errore eliminazione gruppo custom.', 'error');
    } finally {
      if (mountedRef.current) setDeckBusy(false);
    }
  };

  const mergeCardsIntoZone = (zoneList: DeckCard[], incoming: DeckCard[]): DeckCard[] => {
    const out = [...zoneList];
    for (const item of incoming) {
      const k = normalizeCardName(item.name);
      const idx = out.findIndex((c) => normalizeCardName(c.name) === k);
      if (idx >= 0) {
        const mergedGroups = Array.from(
          new Set([...getCardCustomGroups(out[idx]), ...getCardCustomGroups(item)])
        );
        out[idx] = {
          ...out[idx],
          qty: Math.min(999, Math.max(1, (out[idx].qty || 1) + (item.qty || 1))),
          ...(mergedGroups.length
            ? { customGroups: mergedGroups, customGroup: mergedGroups[0] }
            : {}),
        };
      } else {
        out.push({ ...item, qty: Math.min(999, Math.max(1, item.qty || 1)) });
      }
    }
    return out;
  };

  const handleBulkMoveZone = async (dest: DeckZone | 'commander') => {
    if (!selectedIds.size || deckBusy) return;
    setDeckBusy(true);
    try {
      const latest = useVaultStore.getState().decks.find((d) => d.id === deck.id);
      if (!latest) return;
      const liveZoneCards = latest[activeZone] || [];
      if (dest === 'commander') {
        if (!supportsCommander) return;
        if (selectedIds.size !== 1) {
          addToast('Seleziona esattamente 1 carta per impostarla come Comandante.', 'warning');
          return;
        }
        const first = liveZoneCards.find((c) => selectedIds.has(c.id));
        if (!first) return;
        const remaining =
          (first.qty || 1) > 1
            ? liveZoneCards.map((c) => (c.id === first.id ? { ...c, qty: c.qty - 1 } : c))
            : liveZoneCards.filter((c) => c.id !== first.id);
        const displaced = latest.commander;
        let nextMain = activeZone === 'mainboard' ? remaining : [...latest.mainboard];
        if (displaced && normalizeCardName(displaced.name) !== normalizeCardName(first.name)) {
          nextMain = mergeCardsIntoZone(nextMain, [{ ...displaced, id: generateId('dc'), qty: 1, isCommander: false }]);
        }
        const nextPartner =
          latest.partnerCommander &&
          normalizeCardName(latest.partnerCommander.name) === normalizeCardName(first.name)
            ? null
            : latest.partnerCommander;
        await saveDeck({
          ...latest,
          commander: { ...first, qty: 1, isCommander: true },
          partnerCommander: nextPartner,
          coverImage: first.image || latest.coverImage,
          [activeZone]: remaining,
          mainboard: nextMain,
        });
        setSelectedIds(new Set());
        addToast(`"${first.name}" spostato a Comandante!`, 'success');
        return;
      }
      if (dest === activeZone) return;
      const moving = liveZoneCards.filter((c) => selectedIds.has(c.id));
      const remaining = liveZoneCards.filter((c) => !selectedIds.has(c.id));
      await saveDeck({
        ...latest,
        [activeZone]: remaining,
        [dest]: mergeCardsIntoZone(latest[dest] || [], moving),
      });
      addToast(`${moving.length} carte spostate in ${dest}`, 'success');
      setSelectedIds(new Set());
    } catch (err) {
      addToast((err as Error).message || 'Errore spostamento carte.', 'error');
    } finally {
      if (mountedRef.current) setDeckBusy(false);
    }
  };

  const handleBulkGroupAction = async (mode: 'add' | 'remove') => {
    if (!bulkGroupTarget || !selectedIds.size || deckBusy) return;
    setDeckBusy(true);
    try {
      const latest = useVaultStore.getState().decks.find((d) => d.id === deck.id);
      if (!latest) return;
      const liveZoneCards = latest[activeZone] || [];
      const nextZone = liveZoneCards.map((c) => {
        if (!selectedIds.has(c.id)) return c;
        const cur = new Set(getCardCustomGroups(c));
        if (mode === 'add') cur.add(bulkGroupTarget);
        else cur.delete(bulkGroupTarget);
        const arr = Array.from(cur);
        return { ...c, customGroups: arr, customGroup: arr[0] };
      });
      await saveDeck({ ...latest, [activeZone]: nextZone });
      addToast(
        mode === 'add'
          ? `Gruppo "${bulkGroupTarget}" assegnato a ${selectedIds.size} carte`
          : `Gruppo "${bulkGroupTarget}" rimosso da ${selectedIds.size} carte`,
        'success'
      );
    } catch (err) {
      addToast((err as Error).message || 'Errore aggiornamento gruppi custom.', 'error');
    } finally {
      if (mountedRef.current) setDeckBusy(false);
    }
  };

  const handleImportIntoDeck = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!importText.trim() || importing) return;
    setImporting(true);
    try {
      const parsed = parseImportContentAuto(importText, importFilename);
      if (!parsed.entries.length) {
        addToast('Nessuna carta riconosciuta.', 'warning');
        return;
      }
      const targetDeckId = deck.id;
      const lookup = await resolveScryfallEntriesBatch(parsed.entries);
      const latestDeck = useVaultStore.getState().decks.find((d) => d.id === targetDeckId);
      if (!latestDeck) return;
      const latestSupportsCmd = isCommanderLikeFormat(latestDeck.format);
      let nextCmd = importReplace ? null : latestDeck.commander;
      let nextPartner = importReplace ? null : latestDeck.partnerCommander;
      const nextMain = importReplace ? [] : [...latestDeck.mainboard];
      const nextSide = importReplace ? [] : [...latestDeck.sideboard];
      const nextMaybe = importReplace ? [] : [...latestDeck.maybeboard];
      const existingGroupNames = new Set((latestDeck.customGroups || []).map((g) => g.name));
      const nextCustomGroups = [...(latestDeck.customGroups || [])];

      const pushOrMerge = (list: DeckCard[], item: DeckCard) => {
        const k = normalizeCardName(item.name);
        const idx = list.findIndex((c) => normalizeCardName(c.name) === k);
        if (idx >= 0) {
          const mergedGroups = Array.from(
            new Set([...getCardCustomGroups(list[idx]), ...getCardCustomGroups(item)])
          );
          list[idx] = {
            ...list[idx],
            qty: (list[idx].qty || 1) + (item.qty || 1),
            customGroups: mergedGroups.length ? mergedGroups : list[idx].customGroups,
            customGroup: mergedGroups[0] || list[idx].customGroup,
          };
        } else {
          list.push(item);
        }
      };

      for (const p of parsed.entries) {
        const sc = findResolvedCard(p, lookup);
        const resolvedBase = sc ? scryfallToDeckCard(sc, p.qty, priceSettings) : null;
        const foilPrice =
          sc && p.foil ? extractScryfallPriceEur(sc, true, priceSettings) : resolvedBase?.priceEur;
        const item: DeckCard = resolvedBase
          ? {
              ...resolvedBase,
              id: generateId('dc'),
              foil: p.foil,
              priceEur: foilPrice && foilPrice > 0 ? foilPrice : resolvedBase.priceEur,
              customGroups: p.customGroups,
              customGroup: p.customGroups?.[0],
            }
          : {
              id: generateId('dc'),
              name: p.name,
              setCode: p.setCode,
              qty: p.qty,
              foil: p.foil,
              customGroups: p.customGroups,
              customGroup: p.customGroups?.[0],
            };

        for (const g of p.customGroups || []) {
          if (!existingGroupNames.has(g)) {
            existingGroupNames.add(g);
            nextCustomGroups.push({ id: generateId('cg'), name: g, color: '#818cf8' });
          }
        }

        if (p.zone === 'commander') {
          if (!latestSupportsCmd) {
            pushOrMerge(nextMain, item);
          } else {
            const normItem = normalizeCardName(item.name);
            const sameCmd = nextCmd && normalizeCardName(nextCmd.name) === normItem;
            const samePartner = nextPartner && normalizeCardName(nextPartner.name) === normItem;
            if (sameCmd || samePartner) {
              // Avoid promoting an existing commander into partner
            } else if (!nextCmd) {
              nextCmd = { ...item, qty: 1, isCommander: true };
            } else if (FORMATS_WITH_PARTNER_SLOT.has(latestDeck.format) && !nextPartner) {
              nextPartner = { ...item, qty: 1, isCommander: true };
            } else {
              pushOrMerge(nextMain, item);
            }
          }
        } else if (p.zone === 'sideboard') {
          pushOrMerge(nextSide, item);
        } else if (p.zone === 'maybeboard') {
          pushOrMerge(nextMaybe, item);
        } else {
          pushOrMerge(nextMain, item);
        }
      }

      await saveDeck({
        ...latestDeck,
        commander: nextCmd,
        partnerCommander: nextPartner,
        coverImage: importReplace
          ? nextCmd?.image || nextMain[0]?.image
          : latestDeck.coverImage || nextCmd?.image || nextMain[0]?.image,
        mainboard: nextMain,
        sideboard: nextSide,
        maybeboard: nextMaybe,
        customGroups: nextCustomGroups,
      });
      if (mountedRef.current && activeDeckIdRef.current === targetDeckId) {
        setImportText('');
        setImportFilename('');
        setImportReplace(false);
        setImportOpen(false);
      }
      addToast(`Importate ${parsed.entries.length} righe nel mazzo e salvate!`, 'success');
    } catch (err) {
      addToast((err as Error).message || 'Errore durante l\'importazione nel mazzo.', 'error');
    } finally {
      if (mountedRef.current) setImporting(false);
    }
  };

  const handleDownloadProxyHtml = () => {
    const escHtml = (s: string) =>
      s
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
    const pages: string[] = [];
    for (let i = 0; i < proxyCards.length; i += 9) {
      const slice = proxyCards.slice(i, i + 9);
      const imgs = slice
        .map(
          (c) =>
            `<img src="${escHtml(getCardImageUrl(c))}" data-fallback="${escHtml(getFallbackCardSvg(c.name))}" alt="${escHtml(c.name)}" referrerpolicy="no-referrer" onerror="this.onerror=null;this.src=this.dataset.fallback;" />`
        )
        .join('');
      pages.push(`<div class="page">${imgs}</div>`);
    }
    const html = `<!doctype html><html><head><meta charset="utf-8"><title>Proxy A4 - ${escHtml(deck.name)}</title><style>@page{size:A4;margin:6mm}body{margin:0;background:#fff}.page{display:grid;grid-template-columns:repeat(3,63mm);gap:1.5mm;justify-content:center;page-break-after:always;break-after:page;padding-top:4mm}.page:last-child{page-break-after:auto;break-after:auto}img{width:63mm;height:88mm;object-fit:cover;border:0.25mm dashed #94a3b8;box-sizing:border-box}</style></head><body>${pages.join('')}</body></html>`;
    const safeFileName = (deck.name || 'mazzo').replace(/[\\/:*?"<>|\s]+/g, '_').replace(/^_+|_+$/g, '') || 'mazzo';
    downloadTextFile(`proxy-${safeFileName}.html`, html, 'text/html;charset=utf-8');
    addToast('File HTML A4 pronto per la stampa scaricato!', 'success');
  };

  const openDeckSettingsModal = () => {
    setSName(deck.name);
    setSFormat(deck.format);
    setSFolder(deck.folderId || '');
    setSDesc(deck.description || '');
    setSCi(deckCi);
    setSettingsOpen(true);
  };

  const shareUrl = deck.shareId ? `${window.location.origin}/share/${encodeURIComponent(deck.shareId)}` : '';
  const needsLegalityEpochRefresh =
    Boolean(FORMAT_RULES[deck.format]?.scryfallKey) &&
    totalMain > 0 &&
    deck.legalityEpoch !== LEGALITY_EPOCH;

  return (
    <div className="space-y-5">
      {/* Top Deck Banner */}
      <div className="vault-panel rounded-2xl p-5 phone:p-4 space-y-4 no-print">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="space-y-1.5 min-w-0">
            <div className="flex flex-wrap items-center gap-2 text-xs text-slate-400">
              <Link to="/decks" className="hover:text-indigo-300 inline-flex items-center gap-1 mobile-tablet:py-1">
                <ArrowLeft className="w-3.5 h-3.5" /> Tutti i Mazzi
              </Link>
              {deckFolderName && (
                <span className="px-2 py-0.5 rounded bg-slate-800 text-slate-300 text-[10px]">
                  📁 {deckFolderName}
                </span>
              )}
              {linkedAlbum && (
                <Link
                  to={`/collection?album=${encodeURIComponent(linkedAlbum.id)}`}
                  title="Apri la cartella fisica di questo mazzo in Collezione"
                  className="px-2 py-0.5 rounded bg-amber-500/15 hover:bg-amber-500/25 border border-amber-500/35 text-amber-200 text-[10px] font-semibold inline-flex items-center gap-1"
                >
                  <Package className="w-3 h-3" aria-hidden="true" />
                  Cartella: {linkedAlbumPath} ({linkedAlbumCopies} copie) →
                </Link>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2.5">
              <h1 className="font-display text-2xl font-bold text-white">{deck.name}</h1>
              <span className="px-2.5 py-0.5 rounded-full bg-indigo-500/20 border border-indigo-400/30 text-indigo-200 text-xs font-semibold">
                {deck.format}
              </span>
              {deckCi.length > 0 && <ColorIdentityPips colors={deckCi} size="sm" />}
              {deck.format === 'Commander' && (
                <button
                  type="button"
                  onClick={() => setTab('bracket')}
                  className="px-2.5 py-0.5 rounded-full border text-xs font-bold flex items-center gap-1 cursor-pointer"
                  style={{
                    borderColor: bracketReport.accentColor,
                    color: bracketReport.accentColor,
                    backgroundColor: 'rgba(0,0,0,0.35)',
                  }}
                >
                  <Trophy className="w-3 h-3" /> {bracketReport.isIllegal ? 'Non Legale' : `Bracket ${bracketReport.bracket}`}
                </button>
              )}
            </div>

            {deck.description && <p className="text-xs text-slate-400 max-w-2xl">{deck.description}</p>}

            {/* Economy Breakdown */}
            <div className="text-xs text-slate-400 flex flex-wrap items-center gap-x-4 gap-y-1 pt-0.5">
              <span>
                Main: <strong className="text-white">{totalMain}</strong>
              </span>
              <span>
                Valore Mazzo: <strong className="text-white">{formatEur(economy.total)}</strong>
              </span>
              <span>
                Già Possedute: <strong className="text-emerald-300">{formatEur(economy.ownedEur)}</strong>
              </span>
              <span>
                Da Acquistare: <strong className="text-amber-300">{formatEur(economy.missingEur)}</strong>
              </span>
              <span>
                CMC Medio: <strong className="text-indigo-300">{report.avgCmc.toFixed(2)}</strong>
              </span>
              {(tokensLoading || activeDeckTokens.length > 0) && (
                <button
                  type="button"
                  onClick={() => setTab('tokens')}
                  title="Visualizza tutti i token e le pedine prodotti dal mazzo"
                  className="inline-flex items-center gap-1 text-amber-300 hover:text-amber-200 hover:underline underline-offset-2 cursor-pointer"
                >
                  <Sparkles className="w-3 h-3" aria-hidden="true" />
                  Token:{' '}
                  <strong>{tokensLoading && !tokenScan ? '...' : activeDeckTokens.length}</strong>
                </button>
              )}
            </div>
          </div>

          {/* Action Toolbar */}
          <div className="flex flex-wrap items-center gap-1.5 text-xs mobile-tablet:w-full av-scroll-tabs">
            <button
              type="button"
              disabled={deckBusy}
              onClick={() => setAssemblyOpen(true)}
              title="Crea o aggiorna una cartella in Collezione per questo mazzo spostando le carte possedute e opzionalmente mettendo le mancanti in Wishlist"
              className="px-2.5 py-1.5 mobile-tablet:py-2 rounded-xl bg-emerald-600/20 hover:bg-emerald-600/30 disabled:opacity-50 border border-emerald-500/40 text-emerald-100 font-semibold flex items-center gap-1 cursor-pointer shrink-0"
            >
              <ArrowRightLeft className="w-3.5 h-3.5 text-emerald-300" aria-hidden="true" />
              {linkedAlbum ? 'Aggiorna Cartella Mazzo' : 'Sposta da Collezione'}
            </button>
            <button
              type="button"
              disabled={deckBusy}
              onClick={() => setDisassembleModalState({ sourceAlbum: linkedAlbum || null })}
              title={
                linkedAlbum
                  ? "Sposta tutte le carte della cartella fisica del mazzo in 'Da smistare' (o altro album) mantenendo la lista salvata"
                  : "Scegli una cartella della Collezione da smontare in 'Da smistare' mantenendo la lista del mazzo salvata"
              }
              className="px-2.5 py-1.5 mobile-tablet:py-2 rounded-xl bg-amber-600/20 hover:bg-amber-600/30 disabled:opacity-50 border border-amber-500/40 text-amber-100 font-semibold flex items-center gap-1 cursor-pointer shrink-0"
            >
              <PackageOpen className="w-3.5 h-3.5 text-amber-300" aria-hidden="true" />
              Smonta Mazzo
            </button>
            <button
              type="button"
              onClick={openDeckSettingsModal}
              className="px-2.5 py-1.5 mobile-tablet:py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 flex items-center gap-1 cursor-pointer shrink-0"
            >
              <Settings className="w-3.5 h-3.5" /> Impostazioni
            </button>
            <button
              type="button"
              disabled={verifyingLegality}
              onClick={handleVerifyLegalityHydrate}
              className="px-2.5 py-1.5 mobile-tablet:py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 flex items-center gap-1 cursor-pointer shrink-0"
            >
              {verifyingLegality ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <ShieldCheck className="w-3.5 h-3.5 text-emerald-400" />
              )}
              Legalità
            </button>
            {economy.missingList.length > 0 && (
              <button
                type="button"
                disabled={wishlistBusy}
                onClick={handleAddMissingToWishlist}
                className="px-2.5 py-1.5 mobile-tablet:py-2 rounded-xl bg-amber-500/20 hover:bg-amber-500/30 disabled:opacity-50 border border-amber-500/35 text-amber-200 font-semibold flex items-center gap-1 cursor-pointer shrink-0"
              >
                <Star className="w-3.5 h-3.5" /> + Mancanti ({economy.missingList.length})
              </button>
            )}
            <button
              type="button"
              onClick={() => setImportOpen(true)}
              className="px-2.5 py-1.5 mobile-tablet:py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 flex items-center gap-1 cursor-pointer"
            >
              <Upload className="w-3.5 h-3.5 text-emerald-400" /> Importa
            </button>
            <button
              type="button"
              onClick={() => setExportOpen(true)}
              className="px-2.5 py-1.5 mobile-tablet:py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 flex items-center gap-1 cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" /> Esporta / Chat
            </button>
            <button
              type="button"
              onClick={() => setHistoryOpen(true)}
              className="px-2.5 py-1.5 mobile-tablet:py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 flex items-center gap-1 cursor-pointer"
            >
              <History className="w-3.5 h-3.5 text-indigo-300" /> Versioni ({deck.versions?.length || 0})
            </button>
            <button
              type="button"
              onClick={() => setWantsOpen(true)}
              className="px-2.5 py-1.5 mobile-tablet:py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 flex items-center gap-1 cursor-pointer"
            >
              <ShoppingCart className="w-3.5 h-3.5 text-amber-300" /> Wants
            </button>
            <button
              type="button"
              onClick={() => setProxyOpen(true)}
              className="px-2.5 py-1.5 mobile-tablet:py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 flex items-center gap-1 cursor-pointer"
            >
              <Printer className="w-3.5 h-3.5" /> Proxy A4
            </button>
            <button
              type="button"
              disabled={deckBusy}
              onClick={async () => {
                if (deckBusy) return;
                setDeckBusy(true);
                try {
                  const cloned = await duplicateDeck(deck.id);
                  if (cloned) navigate(`/decks/${encodeURIComponent(cloned.id)}`);
                } catch {
                  // Error toast already emitted by useVaultStore.duplicateDeck
                } finally {
                  if (mountedRef.current) setDeckBusy(false);
                }
              }}
              className="px-2.5 py-1.5 mobile-tablet:py-2 rounded-xl bg-slate-800 hover:bg-slate-700 disabled:opacity-50 text-slate-200 flex items-center gap-1 cursor-pointer"
            >
              <Copy className="w-3.5 h-3.5" /> Duplica
            </button>
            <button
              type="button"
              disabled={deckBusy}
              aria-pressed={Boolean(deck.shareWithFriends)}
              title={
                deck.shareWithFriends
                  ? 'Visibile agli amici (clicca per rimuovere)'
                  : deck.isPublic
                  ? 'Già visibile agli amici perché Pubblico — clicca per mantenere visibile agli amici anche se disattivi il link pubblico'
                  : 'Rendi questo mazzo visibile solo ai tuoi amici'
              }
              onClick={async () => {
                if (deckBusy) return;
                setDeckBusy(true);
                try {
                  await toggleDeckFriendsShare(deck.id);
                } catch (err) {
                  addToast((err as Error).message || 'Errore aggiornamento visibilità amici.', 'error');
                } finally {
                  if (mountedRef.current) setDeckBusy(false);
                }
              }}
              className={`px-3 py-1.5 mobile-tablet:py-2 rounded-xl font-semibold flex items-center gap-1 disabled:opacity-50 cursor-pointer border transition ${
                deck.shareWithFriends
                  ? 'bg-sky-600/25 border-sky-400/45 text-sky-200 hover:bg-sky-600/35'
                  : 'bg-slate-800 hover:bg-slate-700 border-slate-700/80 text-slate-200'
              }`}
            >
              <Users className="w-3.5 h-3.5" aria-hidden="true" />
              {deck.shareWithFriends ? 'Solo Amici ✓' : 'Amici'}
            </button>
            <button
              type="button"
              disabled={deckBusy}
              onClick={async () => {
                if (deckBusy) return;
                if (deck.isPublic && deck.shareId) {
                  try {
                    await navigator.clipboard.writeText(shareUrl);
                    addToast('Link pubblico copiato negli appunti!', 'success');
                  } catch {
                    addToast('Impossibile copiare automaticamente. Copia il link manualmente.', 'warning');
                  }
                  return;
                }
                setConfirmState({
                  title: 'Condividi Mazzo Pubblicamente',
                  message:
                    'Generando un link pubblico, il nome del mazzo, la lista carte (mainboard e sideboard), la descrizione e il tuo nickname saranno visibili a chiunque disponga del link.\n\nMaybeboard, note personali delle singole carte e cronologia versioni restano privati. Puoi revocare il link in qualsiasi momento.',
                  confirmLabel: 'Pubblica e Copia Link',
                  danger: false,
                  onConfirm: async () => {
                    setConfirmState(null);
                    setDeckBusy(true);
                    try {
                      const sid = await publishDeck(deck.id);
                      if (sid) {
                        try {
                          await navigator.clipboard.writeText(`${window.location.origin}/share/${encodeURIComponent(sid)}`);
                        } catch {
                          // publishDeck already shows success toast; ignore clipboard block
                        }
                      }
                    } catch (err) {
                      addToast((err as Error).message || 'Errore condivisione pubblica mazzo.', 'error');
                    } finally {
                      if (mountedRef.current) setDeckBusy(false);
                    }
                  },
                });
              }}
              className={`px-3 py-1.5 mobile-tablet:py-2 rounded-xl font-semibold flex items-center gap-1 disabled:opacity-50 cursor-pointer ${
                deck.isPublic
                  ? 'bg-emerald-600/25 border border-emerald-500/40 text-emerald-200'
                  : 'bg-indigo-600 hover:bg-indigo-500 text-white'
              }`}
            >
              {deck.isPublic ? <Globe className="w-3.5 h-3.5" /> : <Share2 className="w-3.5 h-3.5" />}
              {deck.isPublic ? 'Copia Link' : 'Condividi'}
            </button>
            <Link
              to={`/arena?deck=${encodeURIComponent(deck.id)}`}
              className="px-3 py-1.5 mobile-tablet:py-2 rounded-xl font-semibold flex items-center gap-1 bg-amber-600/85 hover:bg-amber-500 text-white"
            >
              <Flame className="w-3.5 h-3.5" />
              Gioca in Arena
            </Link>
            <button
              type="button"
              disabled={deckBusy}
              onClick={() =>
                setConfirmState({
                  title: 'Elimina Mazzo',
                  message: `Eliminare definitivamente il mazzo "${deck.name}"?`,
                  onConfirm: async () => {
                    setConfirmState(null);
                    setDeckBusy(true);
                    try {
                      await deleteDeck(deck.id);
                      navigate('/decks');
                    } catch {
                      // Error toast already emitted by useVaultStore.deleteDeck
                    } finally {
                      if (mountedRef.current) setDeckBusy(false);
                    }
                  },
                })
              }
              className="p-1.5 mobile-tablet:p-2 rounded-xl bg-rose-500/15 hover:bg-rose-500/25 disabled:opacity-50 text-rose-300 cursor-pointer"
              title="Elimina mazzo"
              aria-label="Elimina mazzo"
            >
              <Trash2 className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>

        {/* Format Validation Panel */}
        <div
          className={`p-3 rounded-xl border text-xs flex flex-wrap items-start justify-between gap-2 ${
            validation.valid
              ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-200'
              : 'bg-amber-500/10 border-amber-500/35 text-amber-100'
          }`}
        >
          <div className="space-y-1">
            <div className="font-bold flex items-center gap-1.5">
              {validation.valid ? (
                <>
                  <CheckCircle2 className="w-4 h-4 text-emerald-400" /> Mazzo Valido per {deck.format}
                </>
              ) : (
                <>
                  <AlertTriangle className="w-4 h-4 text-amber-400" /> Verifica Regole Formato ({deck.format})
                </>
              )}
            </div>
            {validation.errors.map((err, i) => (
              <div key={i} className="text-[11px] text-rose-200">
                • {err}
              </div>
            ))}
            {validation.warnings.map((w, i) => (
              <div key={i} className="text-[11px] text-amber-200">
                • {w}
              </div>
            ))}
            {needsLegalityEpochRefresh && (
              <div className="pt-1 flex flex-wrap items-center gap-2 text-[11px] text-sky-200">
                <span>
                  ℹ️ Banlist &amp; Commander Brackets aggiornati al <strong>{LEGALITY_EPOCH}</strong>: aggiorna le legalità del mazzo da Scryfall.
                </span>
                <button
                  type="button"
                  disabled={verifyingLegality}
                  onClick={handleVerifyLegalityHydrate}
                  className="px-2 py-0.5 rounded-md bg-sky-500/20 hover:bg-sky-500/35 border border-sky-400/40 text-sky-100 font-semibold cursor-pointer disabled:opacity-50"
                >
                  {verifyingLegality ? 'Aggiornamento...' : 'Aggiorna Legalità'}
                </button>
              </div>
            )}
          </div>
          {deck.isPublic && shareUrl && (
            <div className="flex flex-wrap items-center gap-2 text-[11px] min-w-0 max-w-full">
              <a href={shareUrl} target="_blank" rel="noopener noreferrer" className="underline text-emerald-300 font-mono break-all">
                /share/{deck.shareId}
              </a>
              <button
                type="button"
                disabled={deckBusy}
                onClick={async () => {
                  if (deckBusy) return;
                  setDeckBusy(true);
                  try {
                    await unpublishDeck(deck.id);
                  } catch (err) {
                    addToast((err as Error).message || 'Errore rimozione link pubblico.', 'error');
                  } finally {
                    if (mountedRef.current) setDeckBusy(false);
                  }
                }}
                className="text-rose-300 hover:underline disabled:opacity-50 cursor-pointer mobile-tablet:py-1"
              >
                Disattiva
              </button>
            </div>
          )}
        </div>

        {/* Sub-Navigation Tabs */}
        <div
          role="tablist"
          aria-label="Sezioni del mazzo"
          className="flex flex-wrap gap-1.5 pt-2 border-t border-slate-800 av-scroll-tabs"
        >
          {(
            [
              ['builder', 'Costruzione Mazzo', Layers],
              ['tokens', 'Token & Pedine', Sparkles],
              ['balance', 'Bilanciamento', Lightbulb],
              ['analytics', 'Analisi & Curva', BarChart3],
              ['playability', 'Giocabilità & Power', Activity],
              ['bracket', 'Bracket', Trophy],
              ['combos', 'Rilevatore Combo', InfinityIcon],
              ['goldfish', 'Simulatore Mano', Dices],
            ] as const
          ).map(([id, label, Icon]) => (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={tab === id}
              onClick={() => setTab(id)}
              className={`px-3.5 py-2 mobile-tablet:py-2.5 rounded-xl text-xs font-semibold flex items-center gap-1.5 transition cursor-pointer ${
                tab === id
                  ? 'bg-indigo-600 text-white shadow'
                  : 'bg-slate-900/80 text-slate-400 hover:text-white border border-slate-800'
              }`}
            >
              <Icon className="w-3.5 h-3.5" aria-hidden="true" /> {label}
              {id === 'tokens' && activeDeckTokens.length > 0 && (
                <span
                  className={`px-1.5 py-0.2 rounded-full text-[10px] font-mono font-bold ${
                    tab === 'tokens'
                      ? 'bg-white/20 text-white'
                      : 'bg-amber-500/20 text-amber-200 border border-amber-400/30'
                  }`}
                >
                  {activeDeckTokens.length}
                </span>
              )}
              {id === 'tokens' && tokensLoading && !tokenScan && (
                <Loader2 className="w-3 h-3 animate-spin opacity-75" aria-hidden="true" />
              )}
            </button>
          ))}
        </div>
      </div>

      <div className="no-print">
      {/* ================= TAB 1: COSTRUZIONE MAZZO ================= */}
      {tab === 'builder' && (
        <div className="grid grid-cols-1 lg:grid-cols-[1fr_275px] gap-5 items-start">
          {/* Left Main Builder Column */}
          <div className="space-y-4 min-w-0">
            {/* Card Adder + Zone + 2-Level Grouping + Sort */}
            <div className="vault-panel rounded-2xl p-4 space-y-3">
              {/* Adder Row */}
              <div className="flex flex-wrap items-center gap-2 text-xs">
                <div className="inline-flex rounded-xl bg-slate-900 p-0.5 border border-slate-800">
                  <button
                    type="button"
                    onClick={() => setAddSource('scryfall')}
                    className={`px-2.5 py-1.5 rounded-lg font-semibold cursor-pointer ${
                      addSource === 'scryfall' ? 'bg-indigo-600 text-white' : 'text-slate-400'
                    }`}
                  >
                    Scryfall
                  </button>
                  <button
                    type="button"
                    onClick={() => setAddSource('collection')}
                    className={`px-2.5 py-1.5 rounded-lg font-semibold cursor-pointer ${
                      addSource === 'collection' ? 'bg-emerald-600 text-white' : 'text-slate-400'
                    }`}
                  >
                    Dalla Collezione
                  </button>
                </div>

                <select
                  aria-label="Zona di destinazione carta da aggiungere"
                  value={addDestZone}
                  onChange={(e) => setAddDestZone(e.target.value as typeof addDestZone)}
                  className="px-2.5 py-2 rounded-xl bg-slate-900 border border-slate-700 text-slate-200"
                >
                  <option value="mainboard">→ Mainboard</option>
                  <option value="sideboard">→ Sideboard</option>
                  <option value="maybeboard">→ Maybeboard</option>
                  {supportsCommander && <option value="commander">→ 👑 Comandante</option>}
                  {supportsPartnerSlot && (
                    <option value="partner">
                      {deck.format === 'Oathbreaker' ? '→ ✨ Signature Spell' : '→ 🤝 Partner'}
                    </option>
                  )}
                </select>

                <div className="relative flex-1 min-w-[200px] phone:basis-full phone:min-w-full">
                  <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" aria-hidden="true" />
                  <input
                    type="text"
                    aria-label={
                      addSource === 'scryfall'
                        ? 'Cerca carta da aggiungere da Scryfall'
                        : 'Cerca carta da aggiungere dalla collezione'
                    }
                    value={addQuery}
                    onChange={(e) => setAddQuery(e.target.value)}
                    placeholder={
                      addSource === 'scryfall'
                        ? 'Aggiungi carta da Scryfall (IT/EN)...'
                        : 'Cerca nella tua collezione...'
                    }
                    className="w-full pl-9 pr-8 py-2 rounded-xl bg-slate-900 border border-slate-700 text-white focus:outline-none focus:border-indigo-500"
                  />
                  {searchingAdd && (
                    <Loader2 className="w-3.5 h-3.5 text-indigo-400 animate-spin absolute right-3 top-1/2 -translate-y-1/2" aria-hidden="true" />
                  )}

                  {(addResults.length > 0 || collectionAdderMatches.length > 0) && (
                    <div className="absolute left-0 right-0 top-full mt-1.5 z-30 rounded-xl bg-[#141724] border border-slate-700 shadow-2xl max-h-80 overflow-y-auto overscroll-contain divide-y divide-slate-800">
                      {addSource === 'scryfall'
                        ? addResults.map((sc) => (
                            <div
                              key={sc.id}
                              className="p-2 flex items-center justify-between gap-2 hover:bg-white/5"
                            >
                              <div className="flex items-center gap-2 min-w-0">
                                <img
                                  width={32}
                                  height={44}
                                  src={extractScryfallImage(sc, 'thumb') || getFallbackCardSvg(sc.name)}
                                  alt={sc.name}
                                  loading="lazy"
                                  decoding="async"
                                  onError={(e) => handleCardImgError(e, sc.name, sc.id)}
                                  className="w-8 h-11 rounded object-cover shrink-0"
                                />
                                <div className="min-w-0">
                                  <div className="font-semibold text-white truncate">
                                    {sc.printed_name || sc.name}
                                  </div>
                                  <div className="flex items-center gap-2 text-[10px] text-slate-400">
                                    <ManaCost cost={sc.mana_cost || sc.card_faces?.[0]?.mana_cost} size="xs" />
                                    <span className="truncate">{sc.type_line}</span>
                                  </div>
                                </div>
                              </div>
                              <button
                                type="button"
                                onClick={() => handleAddCardDirect(scryfallToDeckCard(sc, 1, priceSettings))}
                                className="px-2.5 py-1 mobile-tablet:py-2 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-[11px] font-semibold shrink-0 cursor-pointer"
                              >
                                + Aggiungi
                              </button>
                            </div>
                          ))
                        : collectionAdderMatches.map((c) => (
                            <div
                              key={c.id}
                              className="p-2 flex items-center justify-between gap-2 hover:bg-white/5"
                            >
                              <div className="flex items-center gap-2 min-w-0">
                                <img
                                  width={32}
                                  height={44}
                                  src={getCardImageUrl(c)}
                                  alt={c.name}
                                  loading="lazy"
                                  decoding="async"
                                  onError={(e) => handleCardImgError(e, c.name, c.scryfallId)}
                                  className="w-8 h-11 rounded object-cover shrink-0"
                                />
                                <div className="min-w-0">
                                  <div className="font-semibold text-white truncate">
                                    {c.printedName || c.name} ({c.qty}x in Vault)
                                  </div>
                                  <ManaCost cost={c.manaCost} size="xs" />
                                </div>
                              </div>
                              <button
                                type="button"
                                onClick={() =>
                                  handleAddCardDirect({
                                    scryfallId: c.scryfallId,
                                    name: c.name,
                                    printedName: c.printedName,
                                    setCode: c.setCode,
                                    setName: c.setName,
                                    collectorNumber: c.collectorNumber,
                                    rarity: c.rarity,
                                    typeLine: c.typeLine,
                                    manaCost: c.manaCost,
                                    cmc: c.cmc,
                                    colors: c.colors,
                                    colorIdentity: c.colorIdentity,
                                    oracleText: c.oracleText,
                                    image: c.image,
                                    imageBack: c.imageBack,
                                    priceEur: c.priceEur,
                                    qty: 1,
                                    foil: c.foil,
                                    legalities: c.legalities,
                                  })
                                }
                                className="px-2.5 py-1 mobile-tablet:py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-[11px] font-semibold shrink-0 cursor-pointer"
                              >
                                + Aggiungi
                              </button>
                            </div>
                          ))}
                    </div>
                  )}
                </div>
              </div>

              {/* Zone + 2-Level Group + Sort + Layout Row */}
              <div className="flex flex-wrap items-center gap-2 text-xs pt-2 border-t border-slate-800/70">
                <div className="inline-flex rounded-xl bg-slate-900 p-1 border border-slate-800">
                  {(['mainboard', 'sideboard', 'maybeboard'] as const).map((z) => (
                    <button
                      key={z}
                      type="button"
                      onClick={() => {
                        setActiveZone(z);
                        setAddDestZone(z);
                        setSelectedIds(new Set());
                      }}
                      className={`px-2.5 py-1 rounded-lg font-semibold cursor-pointer ${
                        activeZone === z ? 'bg-indigo-600 text-white' : 'text-slate-400 hover:text-white'
                      }`}
                    >
                      {z === 'mainboard'
                        ? `Main (${deck.mainboard.reduce((s, c) => s + c.qty, 0)})`
                        : z === 'sideboard'
                        ? `Side (${deck.sideboard.reduce((s, c) => s + c.qty, 0)})`
                        : `Maybe (${deck.maybeboard.reduce((s, c) => s + c.qty, 0)})`}
                    </button>
                  ))}
                </div>

                <select
                  aria-label="Raggruppa carte per"
                  value={groupBy}
                  onChange={(e) => setGroupBy(e.target.value as GroupCriterion)}
                  className="px-2 py-1.5 rounded-xl bg-slate-900 border border-slate-700 text-slate-200"
                >
                  <option value="type">Gruppo: Tipo</option>
                  <option value="cmc">Gruppo: CMC</option>
                  <option value="color">Gruppo: Colore</option>
                  <option value="rarity">Gruppo: Rarità</option>
                  <option value="role">Gruppo: Ruolo Strategico</option>
                  <option value="owned">Gruppo: Possesso</option>
                  <option value="custom">Gruppo: Gruppi Custom</option>
                </select>

                <select
                  aria-label="Sottogruppo secondario"
                  value={subGroupBy}
                  onChange={(e) => setSubGroupBy(e.target.value as '' | GroupCriterion)}
                  className="px-2 py-1.5 rounded-xl bg-slate-900 border border-slate-700 text-slate-300"
                >
                  <option value="">+ Poi per: Nessuno</option>
                  <option value="type">Tipo</option>
                  <option value="cmc">CMC</option>
                  <option value="color">Colore</option>
                  <option value="rarity">Rarità</option>
                  <option value="role">Ruolo Strategico</option>
                  <option value="owned">Possesso</option>
                  <option value="custom">Gruppi Custom</option>
                </select>

                <select
                  aria-label="Ordina carte per"
                  value={sortBy}
                  onChange={(e) => setSortBy(e.target.value as SortCriterion)}
                  className="px-2 py-1.5 rounded-xl bg-slate-900 border border-slate-700 text-slate-200"
                >
                  <option value="cmc_asc">Ordina: CMC ↑</option>
                  <option value="cmc_desc">Ordina: CMC ↓</option>
                  <option value="name_asc">Ordina: Nome A–Z</option>
                  <option value="price_desc">Ordina: Prezzo ↓</option>
                  <option value="price_asc">Ordina: Prezzo ↑</option>
                  <option value="rarity_desc">Ordina: Rarità</option>
                </select>

                <button
                  type="button"
                  onClick={() => setLayoutMode((m) => (m === 'list' ? 'stacks' : 'list'))}
                  className="px-2.5 py-1.5 mobile-tablet:py-2 rounded-xl bg-slate-900 border border-slate-700 text-slate-200 cursor-pointer"
                >
                  {layoutMode === 'list' ? '🃏 Pile Visuali' : '📋 Vista Lista'}
                </button>

                <button
                  type="button"
                  onClick={() => {
                    setSelectMode((s) => !s);
                    setSelectedIds(new Set());
                  }}
                  className={`px-2.5 py-1.5 mobile-tablet:py-2 rounded-xl font-semibold border flex items-center gap-1 cursor-pointer ${
                    selectMode
                      ? 'bg-indigo-600/30 border-indigo-400 text-indigo-100'
                      : 'bg-slate-900 border-slate-700 text-slate-300'
                  }`}
                >
                  <CheckSquare className="w-3.5 h-3.5" /> Seleziona
                </button>

                {isPhone && (
                  <button
                    type="button"
                    onClick={() => setShowMobileFilters((v) => !v)}
                    aria-expanded={showMobileFilters}
                    className={`px-2.5 py-2 rounded-xl font-semibold border flex items-center gap-1.5 cursor-pointer ${
                      showMobileFilters || activeFiltersCount > 0
                        ? 'bg-indigo-600/25 border-indigo-400/50 text-indigo-100'
                        : 'bg-slate-900 border-slate-700 text-slate-300'
                    }`}
                  >
                    <SlidersHorizontal className="w-3.5 h-3.5" />
                    Filtri &amp; Gruppi
                    {activeFiltersCount > 0 && (
                      <span className="px-1.5 py-0.5 rounded-full bg-indigo-500 text-white text-[10px] font-bold">
                        {activeFiltersCount}
                      </span>
                    )}
                    <ChevronDown
                      className={`w-3.5 h-3.5 transition-transform ${showMobileFilters ? 'rotate-180' : ''}`}
                    />
                  </button>
                )}
              </div>

              {(!isPhone || showMobileFilters) && (
              <>
              {/* In-Deck Multi-Filter Bar */}
              <div className="flex flex-wrap items-center gap-1.5 pt-2 border-t border-slate-800/70 text-[11px]">
                <input
                  type="text"
                  aria-label="Filtra carte nel mazzo"
                  value={filterSearch}
                  onChange={(e) => setFilterSearch(e.target.value)}
                  placeholder="Filtra carte nel mazzo..."
                  className="px-2.5 py-1 mobile-tablet:py-2 rounded-lg bg-slate-900 border border-slate-700 text-white w-40 phone:w-full min-w-0"
                />
                {(['W', 'U', 'B', 'R', 'G', 'C', 'M'] as const).map((col) => {
                  const on = filterColors.includes(col);
                  return (
                    <button
                      key={col}
                      type="button"
                      aria-label={`Filtra colore ${MANA_COLOR_NAMES[col] || col}`}
                      aria-pressed={on}
                      onClick={() =>
                        setFilterColors((prev) =>
                          prev.includes(col) ? prev.filter((x) => x !== col) : [...prev, col]
                        )
                      }
                      className={`p-0.5 mobile-tablet:p-1.5 rounded-md border cursor-pointer ${
                        on ? 'bg-indigo-600/35 border-indigo-400' : 'bg-slate-900 border-slate-800 opacity-70'
                      }`}
                    >
                      <ManaPip symbol={col} size="sm" />
                    </button>
                  );
                })}
                <select
                  aria-label="Filtra per tipo di carta"
                  value={filterType}
                  onChange={(e) => setFilterType(e.target.value)}
                  className="px-2 py-1 mobile-tablet:py-2 rounded-lg bg-slate-900 border border-slate-700 text-slate-200"
                >
                  <option value="ALL">Tipo</option>
                  <option value="Creature">Creature</option>
                  <option value="Terre">Terre</option>
                  <option value="Artefatti">Artefatti</option>
                  <option value="Incantesimi">Incantesimi</option>
                  <option value="Istantanei">Istantanei</option>
                  <option value="Stregonerie">Stregonerie</option>
                  <option value="Planeswalker">Planeswalker</option>
                  <option value="Battaglie">Battaglie</option>
                  <option value="Altro">Altro</option>
                </select>
                <select
                  aria-label="Filtra per costo di mana (CMC)"
                  value={filterCmc}
                  onChange={(e) => setFilterCmc(e.target.value)}
                  className="px-2 py-1 mobile-tablet:py-2 rounded-lg bg-slate-900 border border-slate-700 text-slate-200"
                >
                  <option value="ALL">CMC</option>
                  {['0', '1', '2', '3', '4', '5', '6', '7+'].map((v) => (
                    <option key={v} value={v}>
                      CMC {v}
                    </option>
                  ))}
                </select>
                <select
                  aria-label="Filtra per rarità"
                  value={filterRarity}
                  onChange={(e) => setFilterRarity(e.target.value)}
                  className="px-2 py-1 mobile-tablet:py-2 rounded-lg bg-slate-900 border border-slate-700 text-slate-200"
                >
                  <option value="ALL">Rarità</option>
                  <option value="mythic">Mitica</option>
                  <option value="rare">Rara</option>
                  <option value="uncommon">Non Comune</option>
                  <option value="common">Comune</option>
                  <option value="special">Speciale</option>
                  <option value="bonus">Bonus</option>
                </select>
                <select
                  aria-label="Filtra per ruolo strategico"
                  value={filterRole}
                  onChange={(e) => setFilterRole(e.target.value)}
                  className="px-2 py-1 mobile-tablet:py-2 rounded-lg bg-slate-900 border border-slate-700 text-slate-200"
                >
                  <option value="ALL">Ruolo</option>
                  {(Object.keys(ROLE_LABELS) as StrategicRole[]).map((r) => (
                    <option key={r} value={r}>
                      {ROLE_LABELS[r].icon} {ROLE_LABELS[r].label}
                    </option>
                  ))}
                </select>
                <select
                  aria-label="Filtra per possesso in collezione"
                  value={filterOwned}
                  onChange={(e) => setFilterOwned(e.target.value as typeof filterOwned)}
                  className="px-2 py-1 mobile-tablet:py-2 rounded-lg bg-slate-900 border border-slate-700 text-slate-200"
                >
                  <option value="all">Possesso</option>
                  <option value="owned">✓ In Collezione</option>
                  <option value="missing">🛒 Solo Mancanti</option>
                </select>
                {activeFiltersCount > 0 && (
                  <button
                    type="button"
                    onClick={resetFilters}
                    className="px-2 py-1 mobile-tablet:py-2 rounded-lg bg-rose-500/15 text-rose-300 flex items-center gap-1 cursor-pointer"
                  >
                    <RotateCcw className="w-3 h-3" aria-hidden="true" /> Reset ({activeFiltersCount})
                  </button>
                )}
              </div>

              {/* Custom Groups Bar (with Delete!) */}
              <div className="flex flex-wrap items-center gap-1.5 pt-2 border-t border-slate-800/70 text-xs">
                <span className="text-slate-400 flex items-center gap-1">
                  <Tag className="w-3.5 h-3.5 text-indigo-400" /> Gruppi:
                </span>
                {(deck.customGroups || []).map((g) => (
                  <span
                    key={g.id}
                    className="inline-flex items-center gap-1 px-2 py-0.5 mobile-tablet:py-1 rounded-full bg-indigo-500/15 border border-indigo-400/30 text-indigo-200 text-[11px]"
                  >
                    ⊞ {g.name}
                    <button
                      type="button"
                      title={`Elimina gruppo ${g.name}`}
                      aria-label={`Elimina gruppo ${g.name}`}
                      onClick={() => handleDeleteCustomGroup(g.name)}
                      className="text-indigo-300/70 hover:text-rose-300 cursor-pointer av-hit-expand"
                    >
                      ×
                    </button>
                  </span>
                ))}
                <form
                  onSubmit={async (e) => {
                    e.preventDefault();
                    const trimmed = newGroupName.trim();
                    if (!trimmed || deckBusy) return;
                    const exists = (deck.customGroups || []).some(
                      (g) => g.name.toLowerCase() === trimmed.toLowerCase()
                    );
                    if (exists) {
                      addToast(`Il gruppo "${trimmed}" esiste già.`, 'warning');
                      return;
                    }
                    setDeckBusy(true);
                    try {
                      const latest = useVaultStore.getState().decks.find((d) => d.id === deck.id) || deck;
                      const next = [
                        ...(latest.customGroups || []),
                        { id: generateId('cg'), name: trimmed, color: '#818cf8' },
                      ];
                      await saveDeck({ ...latest, customGroups: next });
                      setNewGroupName('');
                    } catch (err) {
                      addToast((err as Error).message || 'Errore creazione gruppo custom.', 'error');
                    } finally {
                      if (mountedRef.current) setDeckBusy(false);
                    }
                  }}
                  className="inline-flex items-center gap-1"
                >
                  <input
                    type="text"
                    aria-label="Nuovo gruppo custom"
                    value={newGroupName}
                    onChange={(e) => setNewGroupName(e.target.value)}
                    placeholder="+ Gruppo..."
                    className="px-2 py-1 mobile-tablet:py-1.5 rounded-lg bg-slate-900 border border-slate-700 text-[11px] text-white w-28 phone:w-36"
                  />
                  <button
                    type="submit"
                    aria-label="Crea gruppo custom"
                    className="px-2 py-1 mobile-tablet:px-3 mobile-tablet:py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-[11px] text-slate-200 cursor-pointer"
                  >
                    +
                  </button>
                </form>
              </div>
              </>
              )}

              {/* Always-Visible Bulk Action Bar when selectMode is ON */}
              {selectMode && (
                <div className="p-3 rounded-xl bg-indigo-950/75 border border-indigo-500/45 space-y-2 text-xs mobile-tablet:sticky mobile-tablet:top-16 mobile-tablet:z-30 mobile-tablet:bg-indigo-950/95 mobile-tablet:backdrop-blur-md">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-bold text-indigo-100">
                      {selectedIds.size} carte selezionate
                    </span>
                    <div className="flex flex-wrap items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => setSelectedIds(new Set(filteredZoneCards.map((c) => c.id)))}
                        className="px-2 py-1 mobile-tablet:py-1.5 rounded-lg bg-slate-800 text-slate-200 cursor-pointer"
                      >
                        Tutte visibili ({filteredZoneCards.length})
                      </button>
                      <button
                        type="button"
                        onClick={() => setSelectedIds(new Set())}
                        className="px-2 py-1 mobile-tablet:py-1.5 rounded-lg bg-slate-800 text-slate-300 cursor-pointer"
                      >
                        Deseleziona
                      </button>
                    </div>
                  </div>

                  {selectedIds.size > 0 && (
                    <div className="flex flex-wrap items-center gap-1.5 pt-1 border-t border-indigo-500/25">
                      <select
                        aria-label="Sposta carte selezionate in un'altra zona"
                        value=""
                        disabled={deckBusy}
                        onChange={(e) => {
                          if (e.target.value) void handleBulkMoveZone(e.target.value as DeckZone | 'commander');
                        }}
                        className="px-2 py-1 mobile-tablet:py-1.5 rounded-lg bg-slate-900 border border-slate-700 text-white disabled:opacity-50 max-w-full"
                      >
                        <option value="" disabled>
                          Sposta zona...
                        </option>
                        {activeZone !== 'mainboard' && <option value="mainboard">Mainboard</option>}
                        {activeZone !== 'sideboard' && <option value="sideboard">Sideboard</option>}
                        {activeZone !== 'maybeboard' && <option value="maybeboard">Maybeboard</option>}
                        {supportsCommander && (
                          <option value="commander" disabled={selectedIds.size !== 1}>
                            👑 Comandante{selectedIds.size !== 1 ? ' (seleziona 1 carta)' : ''}
                          </option>
                        )}
                      </select>

                      <select
                        aria-label="Seleziona gruppo custom per azione massiva"
                        value={bulkGroupTarget}
                        onChange={(e) => setBulkGroupTarget(e.target.value)}
                        className="px-2 py-1 mobile-tablet:py-1.5 rounded-lg bg-slate-900 border border-slate-700 text-white max-w-full"
                      >
                        <option value="">Gruppo custom...</option>
                        {(deck.customGroups || []).map((g) => (
                          <option key={g.id} value={g.name}>
                            ⊞ {g.name}
                          </option>
                        ))}
                      </select>
                      <button
                        type="button"
                        disabled={!bulkGroupTarget}
                        onClick={() => handleBulkGroupAction('add')}
                        className="px-2 py-1 mobile-tablet:py-1.5 rounded-lg bg-indigo-600 text-white disabled:opacity-40 cursor-pointer"
                      >
                        + Assegna
                      </button>
                      <button
                        type="button"
                        disabled={!bulkGroupTarget}
                        onClick={() => handleBulkGroupAction('remove')}
                        className="px-2 py-1 mobile-tablet:py-1.5 rounded-lg bg-slate-800 text-slate-200 disabled:opacity-40 cursor-pointer"
                      >
                        − Rimuovi
                      </button>

                      {otherDecksForBulkCopy.length > 0 && (
                        <div className="inline-flex flex-wrap items-center gap-1 max-w-full">
                          <select
                            aria-label="Mazzo di destinazione copia"
                            value={bulkDupDeckId}
                            onChange={(e) => setBulkDupDeckId(e.target.value)}
                            className="px-2 py-1 mobile-tablet:py-1.5 rounded-lg bg-slate-900 border border-slate-700 text-white min-w-0 max-w-full"
                          >
                            <option value="">Copia in mazzo...</option>
                            {otherDecksForBulkCopy.map((d) => (
                              <option key={d.id} value={d.id}>
                                {d.name}
                              </option>
                            ))}
                          </select>
                          <select
                            aria-label="Zona di destinazione copia"
                            value={bulkDupZone}
                            onChange={(e) => setBulkDupZone(e.target.value as DeckZone)}
                            className="px-1.5 py-1 mobile-tablet:py-1.5 rounded-lg bg-slate-900 border border-slate-700 text-slate-200"
                          >
                            <option value="mainboard">Main</option>
                            <option value="sideboard">Side</option>
                            <option value="maybeboard">Maybe</option>
                          </select>
                          <button
                            type="button"
                            disabled={!bulkDupDeckId || deckBusy}
                            onClick={async () => {
                              if (deckBusy) return;
                              const destDeck = useVaultStore
                                .getState()
                                .decks.find((d) => d.id === bulkDupDeckId);
                              if (!destDeck) return;
                              const chosen = zoneCards
                                .filter((c) => selectedIds.has(c.id))
                                .map((c) => ({
                                  ...c,
                                  id: generateId('dc'),
                                  customGroups: undefined,
                                  customGroup: undefined,
                                  isCommander: false,
                                }));
                              if (!chosen.length) return;
                              setDeckBusy(true);
                              try {
                                await saveDeck({
                                  ...destDeck,
                                  [bulkDupZone]: mergeCardsIntoZone(destDeck[bulkDupZone] || [], chosen),
                                });
                                addToast(`${chosen.length} carte copiate in "${destDeck.name}"!`, 'success');
                              } catch (err) {
                                addToast((err as Error).message || 'Errore copia carte nel mazzo.', 'error');
                              } finally {
                                if (mountedRef.current) setDeckBusy(false);
                              }
                            }}
                            className="px-2 py-1 mobile-tablet:py-1.5 rounded-lg bg-purple-600 text-white disabled:opacity-40 cursor-pointer"
                          >
                            Copia
                          </button>
                        </div>
                      )}

                      <button
                        type="button"
                        onClick={() =>
                          updateZoneCards((cards) =>
                            cards.map((c) =>
                              selectedIds.has(c.id) ? { ...c, qty: Math.max(1, c.qty - 1) } : c
                            )
                          )
                        }
                        className="px-2 py-1 mobile-tablet:py-1.5 mobile-tablet:px-2.5 rounded-lg bg-slate-800 text-slate-200 cursor-pointer"
                      >
                        -1
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          updateZoneCards((cards) =>
                            cards.map((c) => (selectedIds.has(c.id) ? { ...c, qty: c.qty + 1 } : c))
                          )
                        }
                        className="px-2 py-1 mobile-tablet:py-1.5 mobile-tablet:px-2.5 rounded-lg bg-slate-800 text-slate-200 cursor-pointer"
                      >
                        +1
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          updateZoneCards((cards) =>
                            cards.map((c) => (selectedIds.has(c.id) ? { ...c, qty: 1 } : c))
                          )
                        }
                        className="px-2 py-1 mobile-tablet:py-1.5 mobile-tablet:px-2.5 rounded-lg bg-slate-800 text-slate-200 cursor-pointer"
                      >
                        1x
                      </button>

                      <select
                        aria-label="Wishlist di destinazione"
                        value={bulkWishlistId}
                        onChange={(e) => setBulkWishlistId(e.target.value)}
                        className="px-1.5 py-1 mobile-tablet:py-1.5 rounded-lg bg-slate-900 border border-slate-700 text-amber-200 max-w-full"
                      >
                        {wishlists.map((w) => (
                          <option key={w.id} value={w.id}>
                            {w.name}
                          </option>
                        ))}
                      </select>
                      <button
                        type="button"
                        disabled={wishlistBusy}
                        onClick={async () => {
                          if (wishlistBusy) return;
                          const chosen = zoneCards.filter((c) => selectedIds.has(c.id));
                          if (!chosen.length) return;
                          setWishlistBusy(true);
                          try {
                            const targetWl = bulkWishlistId || wishlists[0]?.id || 'wish_main';
                            const now = Date.now();
                            await addWishlistBulk(
                              chosen.map((c) => ({
                                id: generateId('wl'),
                                scryfallId: c.scryfallId,
                                name: c.name,
                                printedName: c.printedName,
                                setCode: c.setCode,
                                setName: c.setName,
                                collectorNumber: c.collectorNumber,
                                rarity: c.rarity,
                                typeLine: c.typeLine,
                                manaCost: c.manaCost,
                                cmc: c.cmc,
                                colors: c.colors,
                                colorIdentity: c.colorIdentity,
                                oracleText: c.oracleText,
                                power: c.power,
                                toughness: c.toughness,
                                layout: c.layout,
                                image: c.image,
                                imageBack: c.imageBack,
                                foil: Boolean(c.foil),
                                condition: 'NM' as const,
                                language: 'EN',
                                qty: c.qty,
                                priceEur: c.priceEur || 0,
                                initialPrice: c.priceEur || 0,
                                cardmarketUrl: c.cardmarketUrl,
                                edhrecUrl: c.edhrecUrl,
                                legalities: c.legalities,
                                wishlistId: targetWl,
                                priority: 'media' as const,
                                addedAt: now,
                              }))
                            );
                            addToast(`${chosen.length} carte aggiunte alla Wishlist!`, 'success');
                          } catch (err) {
                            addToast((err as Error).message || 'Errore aggiunta alla Wishlist.', 'error');
                          } finally {
                            if (mountedRef.current) setWishlistBusy(false);
                          }
                        }}
                        className="px-2 py-1 mobile-tablet:py-1.5 rounded-lg bg-amber-500/20 text-amber-200 disabled:opacity-40 cursor-pointer"
                      >
                        + Wishlist
                      </button>

                      <button
                        type="button"
                        onClick={() =>
                          setConfirmState({
                            title: 'Rimuovi Carte Selezionate',
                            message: `Rimuovere ${selectedIds.size} carte da ${activeZone}?`,
                            onConfirm: async () => {
                              const ok = await updateZoneCards((cards) =>
                                cards.filter((c) => !selectedIds.has(c.id))
                              );
                              if (ok) {
                                setSelectedIds(new Set());
                              }
                              setConfirmState(null);
                            },
                          })
                        }
                        className="px-2.5 py-1 mobile-tablet:py-1.5 rounded-lg bg-rose-600 text-white font-semibold flex items-center gap-1 cursor-pointer"
                      >
                        <Trash2 className="w-3 h-3" /> Elimina
                      </button>
                    </div>
                  )}
                </div>
              )}
            </div>

            {/* Commander + Partner Commander Banner */}
            {(deck.commander || deck.partnerCommander) && (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                {[
                  { key: 'commander' as const, label: '👑 Comandante', card: deck.commander },
                  {
                    key: 'partnerCommander' as const,
                    label: deck.format === 'Oathbreaker' ? '✨ Signature Spell' : '🤝 Partner / Background',
                    card: deck.partnerCommander,
                  },
                ]
                  .filter((x) => Boolean(x.card))
                  .map(({ key, label, card }) => (
                    <div
                      key={key}
                      onMouseEnter={() => {
                        hoverBus.set(card!.id);
                      }}
                      className="vault-panel rounded-2xl p-3.5 flex items-center justify-between gap-3 border-amber-500/30"
                    >
                      <button
                        type="button"
                        aria-label={`Anteprima ${card!.name}`}
                        onFocus={() => hoverBus.set(card!.id)}
                        onClick={() => {
                          hoverBus.set(card!.id);
                          if (isCompactViewport) {
                            setCommanderPreview(card!);
                            setCommanderPreviewFlipped(false);
                          }
                        }}
                        className="flex items-center gap-3 min-w-0 flex-1 text-left cursor-pointer rounded-xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400"
                      >
                        <img
                          width={48}
                          height={68}
                          src={getCardImageUrl(card!)}
                          alt={card!.name}
                          loading="lazy"
                          decoding="async"
                          onError={(e) => handleCardImgError(e, card!.name, card!.scryfallId)}
                          className="w-12 h-17 rounded-lg object-cover shadow shrink-0"
                        />
                        <div className="min-w-0">
                          <div className="text-[10px] font-bold uppercase text-amber-300">{label}</div>
                          <div className="font-display text-sm font-bold text-white truncate">{card!.name}</div>
                          <ManaCost cost={card!.manaCost} size="xs" />
                        </div>
                      </button>
                      <button
                        type="button"
                        disabled={deckBusy}
                        aria-label={`Rimuovi ${card!.name}`}
                        onClick={async () => {
                          if (deckBusy) return;
                          setDeckBusy(true);
                          try {
                            const latest = useVaultStore.getState().decks.find((d) => d.id === deck.id) || deck;
                            await saveDeck({ ...latest, [key]: null });
                          } catch (err) {
                            addToast((err as Error).message || 'Errore rimozione comandante.', 'error');
                          } finally {
                            if (mountedRef.current) setDeckBusy(false);
                          }
                        }}
                        className="text-xs text-slate-400 hover:text-rose-300 disabled:opacity-40 shrink-0 cursor-pointer mobile-tablet:px-2.5 mobile-tablet:py-1.5 mobile-tablet:rounded-lg mobile-tablet:bg-slate-800/70"
                      >
                        Rimuovi
                      </button>
                    </div>
                  ))}
              </div>
            )}

            {/* Grouped Deck Columns */}
            {groupedSections.length === 0 ? (
              <div className="vault-panel rounded-2xl p-10 text-center text-sm text-slate-400 space-y-3">
                {zoneCards.length > 0 && activeFiltersCount > 0 ? (
                  <>
                    <p>
                      Nessuna carta corrisponde ai filtri attivi in <strong>{activeZone}</strong> ({zoneCards.length}{' '}
                      {zoneCards.length === 1 ? 'carta nascosta' : 'carte nascoste'}).
                    </p>
                    <button
                      type="button"
                      onClick={resetFilters}
                      className="px-3.5 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                    >
                      <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" /> Resetta filtri ({activeFiltersCount})
                    </button>
                  </>
                ) : (
                  <p className="text-slate-500">
                    Nessuna carta trovata in {activeZone}. Aggiungi carte sopra o usa <strong>Importa</strong>!
                  </p>
                )}
              </div>
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4 items-start">
                {groupedSections.map((sec) => {
                  const renderRows = (cardsToRender: DeckCard[]) =>
                    layoutMode === 'stacks' ? (
                      isMobileOrTablet ? (
                        <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 pt-1">
                          {cardsToRender.map((c) => {
                            const isSel = selectedIds.has(c.id);
                            return (
                              <button
                                key={c.id}
                                type="button"
                                aria-label={`Gestisci ${c.name} (${c.qty}x)`}
                                onClick={(e) => {
                                  if (selectMode || e.ctrlKey || e.metaKey) {
                                    setSelectMode(true);
                                    toggleSelectCard(c.id);
                                  } else {
                                    setActionCardId(c.id);
                                  }
                                }}
                                className={`relative block w-full p-0 text-left rounded-xl overflow-hidden border transition cursor-pointer shadow-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-400 ${
                                  isSel ? 'border-indigo-400 ring-2 ring-indigo-500/50' : 'border-slate-700'
                                }`}
                              >
                                <img
                                  width={240}
                                  height={336}
                                  src={getCardImageUrl(c)}
                                  alt={c.name}
                                  onError={(e) => handleCardImgError(e, c.name, c.scryfallId)}
                                  loading="lazy"
                                  decoding="async"
                                  className="w-full aspect-[5/7] object-cover"
                                />
                                <span className="absolute top-1.5 left-1.5 px-1.5 py-0.5 rounded bg-black/85 text-[10px] font-bold text-white">
                                  {c.qty}x
                                </span>
                              </button>
                            );
                          })}
                        </div>
                      ) : (
                      <div className="flex flex-col pt-1">
                        {cardsToRender.map((c, idx) => {
                          const isSel = selectedIds.has(c.id);
                          return (
                            <button
                              key={c.id}
                              type="button"
                              aria-label={`Gestisci ${c.name} (${c.qty}x)`}
                              onMouseEnter={() => {
                                hoverBus.set(c.id);
                              }}
                              onFocus={() => {
                                hoverBus.set(c.id);
                              }}
                              onClick={(e) => {
                                if (selectMode || e.ctrlKey || e.metaKey) {
                                  setSelectMode(true);
                                  toggleSelectCard(c.id);
                                } else {
                                  setActionCardId(c.id);
                                }
                              }}
                              style={{ marginTop: idx === 0 ? 0 : -150 }}
                              className={`relative block w-full p-0 text-left rounded-xl overflow-hidden border transition cursor-pointer hover:z-20 hover:-translate-y-1 focus-visible:z-20 focus-visible:-translate-y-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-400 shadow-lg ${
                                isSel ? 'border-indigo-400 ring-2 ring-indigo-500/50' : 'border-slate-700'
                              }`}
                            >
                              <img
                                width={240}
                                height={336}
                                src={getCardImageUrl(c)}
                                alt={c.name}
                                onError={(e) => handleCardImgError(e, c.name, c.scryfallId)}
                                loading="lazy"
                                decoding="async"
                                className="w-full aspect-[5/7] object-cover"
                              />
                              <span className="absolute top-1.5 left-1.5 px-1.5 py-0.5 rounded bg-black/80 text-[10px] font-bold text-white">
                                {c.qty}x
                              </span>
                            </button>
                          );
                        })}
                      </div>
                      )
                    ) : (
                      <div className="divide-y divide-slate-800/60">
                        {cardsToRender.map((c) => {
                          const norm = normalizeCardName(c.name);
                          const frontNorm = norm.includes('//') ? norm.split('//')[0].trim() : '';
                          const owned =
                            ownedByName.get(norm) ||
                            (frontNorm ? ownedByName.get(frontNorm) || 0 : 0);
                          const ownedLocs =
                            ownedDetailsByName.get(norm) ||
                            (frontNorm ? ownedDetailsByName.get(frontNorm) : undefined) ||
                            [];
                          const exactOwnedLoc =
                            ownedLocs.find((loc) => ownedLocationMatchesDeckCard(loc, c)) || null;
                          const primaryOwnedLoc = exactOwnedLoc || ownedLocs[0] || null;
                          const ownedLocTooltip = ownedLocs.length
                            ? ownedLocs
                                .map(
                                  (loc) =>
                                    `${loc.albumName} · ${loc.setCode}${
                                      loc.collectorNumber ? ` #${loc.collectorNumber}` : ''
                                    }${loc.foil ? ' FOIL' : ''} · ${loc.language} · ${loc.condition} (${loc.qty}x)${
                                      ownedLocationMatchesDeckCard(loc, c) ? ' [Stessa versione]' : ''
                                    }`
                                )
                                .join(' | ')
                            : 'Non presente in Collezione';
                          const usage = deckUsageMap.get(norm);
                          const otherDecks = (usage?.decks || []).filter((u) => u.id !== deck.id);
                          const isContended =
                            activeZone !== 'maybeboard' &&
                            !isBasicLandName(c.name) &&
                            owned > 0 &&
                            usage !== undefined &&
                            usage.total > owned &&
                            otherDecks.length > 0;
                          const isOwnedOk = owned >= (c.qty || 1);
                          const legalIssue = legalityIssuesById.get(c.id) || getCardLegalityIssues(c, deck);
                          const cGroups = getCardCustomGroups(c);
                          const isSel = selectedIds.has(c.id);

                          return (
                            <div
                              key={`${sec.title}-${c.id}`}
                              onMouseEnter={() => {
                                hoverBus.set(c.id);
                              }}
                              style={{ contentVisibility: 'auto', containIntrinsicSize: 'auto 56px' }}
                              className={`py-2 px-1.5 mobile-tablet:py-2.5 flex items-center justify-between gap-2 phone:flex-wrap phone:gap-y-1.5 rounded-lg transition text-xs ${
                                isSel ? 'bg-indigo-600/25' : 'hover:bg-white/5'
                              }`}
                            >
                              <div className="flex items-center gap-1.5 shrink-0">
                                {selectMode && (
                                  <input
                                    type="checkbox"
                                    aria-label={`Seleziona ${c.name}`}
                                    checked={isSel}
                                    onChange={() => toggleSelectCard(c.id)}
                                    className="mobile-tablet:w-4 mobile-tablet:h-4 shrink-0 cursor-pointer"
                                  />
                                )}
                                <div className="inline-flex items-center gap-0.5 mobile-tablet:gap-1 shrink-0">
                                  <button
                                    type="button"
                                    aria-label={`Riduci quantità ${c.name}`}
                                    onClick={() =>
                                      updateZoneCards((cards) =>
                                        cards
                                          .map((x) => (x.id === c.id ? { ...x, qty: (x.qty || 1) - 1 } : x))
                                          .filter((x) => (x.qty || 0) > 0)
                                      )
                                    }
                                    className="w-4 h-4 av-stepper-btn rounded bg-slate-800 hover:bg-slate-700 text-[10px] text-slate-300 cursor-pointer"
                                  >
                                    -
                                  </button>
                                  <span className="w-4 mobile-tablet:w-5 text-center font-bold text-slate-100">{c.qty || 1}</span>
                                  <button
                                    type="button"
                                    aria-label={`Aumenta quantità ${c.name}`}
                                    onClick={() =>
                                      updateZoneCards((cards) =>
                                        cards.map((x) => (x.id === c.id ? { ...x, qty: Math.min(999, (x.qty || 1) + 1) } : x))
                                      )
                                    }
                                    className="w-4 h-4 av-stepper-btn rounded bg-slate-800 hover:bg-slate-700 text-[10px] text-slate-300 cursor-pointer"
                                  >
                                    +
                                  </button>
                                </div>
                              </div>

                              <button
                                type="button"
                                onFocus={() => hoverBus.set(c.id)}
                                onClick={(e) => {
                                  if (selectMode || e.ctrlKey || e.metaKey) {
                                    setSelectMode(true);
                                    toggleSelectCard(c.id);
                                  } else {
                                    setActionCardId(c.id);
                                  }
                                }}
                                aria-label={`Gestisci ${c.name} (${c.qty || 1}x)`}
                                className="flex items-center justify-between gap-2 min-w-0 flex-1 phone:min-w-[180px] text-left cursor-pointer rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-400"
                              >
                                <div className="flex items-center gap-1.5 min-w-0 flex-1">
                                  <span
                                    className={`text-[10px] font-bold shrink-0 ${
                                      isOwnedOk ? 'text-emerald-400' : 'text-amber-400'
                                    }`}
                                    title={ownedLocTooltip}
                                  >
                                    {isOwnedOk ? '✓' : `${owned}/${c.qty}`}
                                  </span>

                                  <div className="min-w-0 flex-1 flex items-center gap-1 flex-wrap">
                                    <span className="font-medium text-slate-100 truncate phone:whitespace-normal phone:leading-tight" title={c.name}>
                                      {c.name}
                                    </span>
                                    {primaryOwnedLoc && (
                                      <span
                                        title={ownedLocTooltip}
                                        className={`px-1.5 py-0.5 rounded border text-[9px] font-medium shrink-0 max-w-[165px] truncate ${
                                          exactOwnedLoc
                                            ? 'bg-emerald-500/15 border-emerald-500/35 text-emerald-200'
                                            : 'bg-sky-500/15 border-sky-500/35 text-sky-200'
                                        }`}
                                      >
                                        📁 {primaryOwnedLoc.albumName} · {primaryOwnedLoc.setCode}
                                        {primaryOwnedLoc.foil ? ' ✨' : ''}
                                        {ownedLocs.length > 1 ? ` +${ownedLocs.length - 1}` : ''}
                                        {exactOwnedLoc ? '' : ' ~'}
                                      </span>
                                    )}
                                    {legalIssue.colorViolation && (
                                      <span className="px-1 py-0.5 rounded bg-rose-600/30 border border-rose-500/50 text-rose-200 text-[9px] font-bold">
                                        ⚠ Colore
                                      </span>
                                    )}
                                    {legalIssue.banned && (
                                      <span className="px-1 py-0.5 rounded bg-rose-600/40 text-rose-100 text-[9px] font-bold">
                                        🚫 Bandita
                                      </span>
                                    )}
                                    {legalIssue.notLegal && (
                                      <span className="px-1 py-0.5 rounded bg-amber-600/30 text-amber-200 text-[9px] font-bold">
                                        🚫 Non legale
                                      </span>
                                    )}
                                    {legalIssue.restricted && (
                                      <span className="px-1 py-0.5 rounded bg-amber-600/30 border border-amber-500/45 text-amber-100 text-[9px] font-bold">
                                        ⚠ Limitata (1x)
                                      </span>
                                    )}
                                    {legalIssue.tooManyCopies && (
                                      <span className="px-1 py-0.5 rounded bg-rose-600/35 border border-rose-500/50 text-rose-100 text-[9px] font-bold">
                                        ⚠ Copie
                                      </span>
                                    )}
                                    {isContended && (
                                      <span
                                        title={`Possiedi ${owned}x, usata in: ${usage!.decks
                                          .map((d) => `${d.name} (${d.qty}x)`)
                                          .join(', ')}`}
                                        className="px-1.5 py-0.5 rounded bg-amber-500/20 border border-amber-500/40 text-amber-300 text-[9px] font-bold shrink-0"
                                      >
                                        ⚠ Contesa ({otherDecks.length + 1})
                                      </span>
                                    )}
                                    {cGroups.map((g) => (
                                      <span
                                        key={g}
                                        className="px-1.5 py-0.5 rounded bg-indigo-500/20 border border-indigo-400/30 text-indigo-200 text-[9px] font-semibold shrink-0"
                                      >
                                        ⊞ {g}
                                      </span>
                                    ))}
                                  </div>
                                </div>

                                <div className="flex items-center gap-1.5 shrink-0">
                                  <ManaCost cost={c.manaCost} size="xs" />
                                  <span className="text-[11px] text-emerald-300/90 font-mono min-w-[3.25rem] whitespace-nowrap text-right">
                                    {formatEur(c.priceEur)}
                                  </span>
                                </div>
                              </button>
                            </div>
                          );
                        })}
                      </div>
                    );

                  const colorTitleToPip: Record<string, string> = {
                    Bianco: 'W',
                    Blu: 'U',
                    Nero: 'B',
                    Rosso: 'R',
                    Verde: 'G',
                    Incolore: 'C',
                    Multicolore: 'M',
                  };
                  const secColorPip = colorTitleToPip[sec.title];

                  return (
                    <div key={sec.title} className="vault-panel rounded-2xl p-3.5 space-y-2">
                      <div className="flex items-center justify-between pb-1.5 border-b border-slate-800">
                        <h3 className="font-display text-sm font-bold text-indigo-200 inline-flex items-center gap-2">
                          {secColorPip && <ManaPip symbol={secColorPip} size="sm" />}
                          {sec.title}
                        </h3>
                        <span className="px-2 py-0.5 rounded-full bg-slate-800 text-[11px] font-bold text-slate-300">
                          {sec.count}
                        </span>
                      </div>

                      {sec.subGroups.length > 0 ? (
                        <div className="space-y-3">
                          {sec.subGroups.map((sg) => {
                            const sgColorPip = colorTitleToPip[sg.subTitle];
                            return (
                              <div key={sg.subTitle} className="space-y-1">
                                <div className="text-[10px] font-bold uppercase tracking-wider text-slate-400 inline-flex items-center gap-1.5">
                                  {sgColorPip && <ManaPip symbol={sgColorPip} size="xs" />}
                                  <span>
                                    {sg.subTitle} ({sg.cards.reduce((s, c) => s + c.qty, 0)})
                                  </span>
                                </div>
                                {renderRows(sg.cards)}
                              </div>
                            );
                          })}
                        </div>
                      ) : (
                        renderRows(sec.cards)
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* Right Sticky Sidebar: Card Preview + Consigli & Sostituzioni */}
          <aside className="space-y-4 lg:sticky lg:top-20">
            <DeckStickyCardPreview
              bus={hoverBus}
              deck={deck}
              ownedByName={ownedByName}
              ownedDetailsByName={ownedDetailsByName}
              zoneCards={zoneCards}
              isTouchDevice={isTouchDevice}
              onOpenAction={setActionCardId}
            />

            {/* Mini Salute & Bilanciamento (collega al tab completo!) */}
            <div className="vault-panel rounded-2xl p-4 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <div className="text-xs font-bold uppercase text-amber-300">
                  💡 Salute & Bilanciamento
                </div>
                <span
                  className={`px-2 py-0.5 rounded-lg text-[11px] font-bold border ${
                    balanceReport.score >= 82
                      ? 'bg-emerald-500/15 border-emerald-500/35 text-emerald-300'
                      : balanceReport.score >= 65
                      ? 'bg-sky-500/15 border-sky-500/35 text-sky-300'
                      : balanceReport.score >= 50
                      ? 'bg-amber-500/15 border-amber-500/35 text-amber-300'
                      : 'bg-rose-500/15 border-rose-500/35 text-rose-300'
                  }`}
                >
                  {balanceReport.score}/100 ({balanceReport.grade})
                </span>
              </div>

              {/* Compact 4-pillar pills */}
              <div className="grid grid-cols-2 gap-1.5 text-[10px]">
                {balanceReport.categories
                  .filter((c) => ['lands', 'ramp', 'draw', 'removal'].includes(c.key))
                  .map((cat) => (
                    <button
                      key={cat.key}
                      type="button"
                      onClick={() => {
                        if (cat.builderRoleFilter) {
                          setActiveZone('mainboard');
                          setFilterRole(cat.builderRoleFilter);
                        }
                      }}
                      title={`Clicca per filtrare ${cat.label} nel builder`}
                      className={`px-2 py-1 mobile-tablet:py-2 rounded-lg border flex items-center justify-between gap-1 cursor-pointer transition hover:brightness-110 ${
                        cat.status === 'low'
                          ? 'bg-rose-500/10 border-rose-500/30 text-rose-200'
                          : cat.status === 'high'
                          ? 'bg-amber-500/10 border-amber-500/30 text-amber-200'
                          : 'bg-emerald-500/10 border-emerald-500/25 text-emerald-200'
                      }`}
                    >
                      <span className="truncate">
                        {cat.icon} {cat.label.split(' ')[0]}
                      </span>
                      <span className="font-mono font-bold shrink-0">
                        {cat.count}/{cat.ideal}
                      </span>
                    </button>
                  ))}
              </div>

              {/* Top 3 prioritized alerts */}
              <div className="space-y-1.5 text-[11px]">
                {balanceReport.issues.slice(0, 3).map((tip) => (
                  <div
                    key={tip.id}
                    className={`p-2 rounded-xl border leading-snug ${
                      tip.severity === 'error'
                        ? 'bg-rose-500/10 border-rose-500/30 text-rose-100'
                        : tip.severity === 'warn'
                        ? 'bg-amber-500/10 border-amber-500/30 text-amber-100'
                        : tip.severity === 'info'
                        ? 'bg-sky-500/10 border-sky-500/25 text-sky-100'
                        : 'bg-emerald-500/10 border-emerald-500/25 text-emerald-200'
                    }`}
                  >
                    {tip.severity === 'error' || tip.severity === 'warn'
                      ? '⚠️ '
                      : tip.severity === 'ok'
                      ? '✓ '
                      : 'ℹ️ '}
                    {tip.title}
                  </div>
                ))}
              </div>

              <button
                type="button"
                onClick={() => setTab('balance')}
                className="w-full py-2 rounded-xl bg-indigo-600/25 hover:bg-indigo-600/40 border border-indigo-400/35 text-indigo-200 text-xs font-semibold transition cursor-pointer"
              >
                Apri Bilanciamento & Coach AI →
              </button>
            </div>

            {/* Compact Token & Pedine Preview Card */}
            <div className="vault-panel rounded-2xl p-4 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <div className="text-xs font-bold uppercase text-amber-300 flex items-center gap-1.5">
                  <Sparkles className="w-3.5 h-3.5" aria-hidden="true" /> Token Prodotti
                </div>
                {tokensLoading && !tokenScan ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin text-amber-300" aria-hidden="true" />
                ) : (
                  <span className="px-2 py-0.5 rounded-lg text-[11px] font-mono font-bold bg-amber-500/15 border border-amber-400/30 text-amber-200">
                    {activeDeckTokens.length}
                  </span>
                )}
              </div>

              {tokensLoading && !tokenScan ? (
                <p className="text-[11px] text-slate-400">Rilevamento token da Scryfall...</p>
              ) : activeDeckTokens.length > 0 ? (
                <>
                  <div className="grid grid-cols-3 gap-1.5">
                    {activeDeckTokens.slice(0, 6).map((tok) => {
                      const safeImg = sanitizeScryfallImageUrl(tok.image) || getFallbackCardSvg(tok.name);
                      return (
                        <button
                          key={tok.key}
                          type="button"
                          onClick={() => setTab('tokens')}
                          title={`${tok.name}${tok.power && tok.toughness ? ` (${tok.power}/${tok.toughness})` : ''} — ${tok.producers.map((p) => p.name).join(', ')}`}
                          className="group relative rounded-lg overflow-hidden border border-slate-700/80 hover:border-amber-400/70 bg-slate-950 cursor-pointer transition"
                        >
                          <img
                            width={80}
                            height={112}
                            src={safeImg}
                            alt={tok.name}
                            loading="lazy"
                            decoding="async"
                            referrerPolicy="no-referrer"
                            onError={(e) => handleCardImgError(e, tok.name, tok.scryfallId)}
                            className="w-full aspect-[5/7] object-cover group-hover:scale-[1.04] transition duration-150"
                          />
                          {tok.power && tok.toughness && (
                            <span className="absolute bottom-0.5 right-0.5 px-1 rounded bg-black/85 text-[8px] font-mono font-bold text-white pointer-events-none">
                              {tok.power}/{tok.toughness}
                            </span>
                          )}
                        </button>
                      );
                    })}
                  </div>
                  {activeDeckTokens.length > 6 && (
                    <div className="text-[10px] text-slate-400 text-center">
                      +{activeDeckTokens.length - 6} altri token e marcatori
                    </div>
                  )}
                  <button
                    type="button"
                    onClick={() => setTab('tokens')}
                    className="w-full py-2 rounded-xl bg-amber-500/15 hover:bg-amber-500/25 border border-amber-400/35 text-amber-200 text-xs font-semibold transition cursor-pointer"
                  >
                    Vedi tutti i Token ({activeDeckTokens.length}) →
                  </button>
                </>
              ) : (
                <div className="space-y-2">
                  <p className="text-[11px] text-slate-400">
                    {tokensError
                      ? 'Scansione token non riuscita.'
                      : 'Nessun token o emblema rilevato nelle zone attive.'}
                  </p>
                  <button
                    type="button"
                    onClick={() => setTab('tokens')}
                    className="w-full py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 text-[11px] font-semibold transition cursor-pointer"
                  >
                    Apri sezione Token →
                  </button>
                </div>
              )}
            </div>
          </aside>
        </div>
      )}

      {/* ================= TAB: TOKEN & PEDINE ================= */}
      {tab === 'tokens' && (
        <Suspense fallback={<TabChunkFallback />}>
          <DeckTokensTab
            deck={deck}
            scan={tokenScan}
            loading={tokensLoading}
            error={tokensError}
            onRefresh={refreshDeckTokens}
            onJumpToProducer={handleJumpToTokenProducer}
          />
        </Suspense>
      )}

      {/* ================= TAB 2: BILANCIAMENTO & COACH AI (lazy-loaded & kept mounted after first visit per deck) ================= */}
      {(balanceTabMounted || tab === 'balance') && (
        <div className={tab === 'balance' ? '' : 'hidden'}>
          <Suspense fallback={<TabChunkFallback />}>
            <DeckBalanceTab
              key={deck.id}
              isActive={tab === 'balance'}
              deck={deck}
              collection={collection}
              playabilityReport={report}
              bracketReport={bracketReport}
              balanceReport={balanceReport}
              comboScan={comboScan}
              gcSet={gcSet}
              archetype={balanceArchetype}
              onArchetypeChange={setBalanceArchetype}
              priceSettings={priceSettings}
              onAddCard={handleAddCardFromBalance}
              onSaveDeck={saveDeck}
              onJumpToBuilderRole={handleJumpToBuilderRole}
              onNotify={addToast}
            />
          </Suspense>
        </div>
      )}

      {/* ================= TAB 3: ANALISI & CURVA ================= */}
      {tab === 'analytics' && (
        <div className="space-y-5">
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
            <section className="vault-panel rounded-2xl p-5 phone:p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="font-display text-base font-bold text-white">Curva di Mana (CMC)</h2>
                <span className="text-xs text-slate-400">
                  CMC Medio (senza terre): <strong className="text-indigo-300">{report.avgCmc.toFixed(2)}</strong>
                </span>
              </div>
              <StackedBarChart
                data={report.curveBuckets.map((b) => ({
                  label: b.label,
                  primary: b.creatures,
                  secondary: b.nonCreatures,
                  primaryLabel: 'Creature',
                  secondaryLabel: 'Altre magie',
                }))}
                primaryColor="#818cf8"
                secondaryColor="#34d399"
              />
            </section>

            <section className="vault-panel rounded-2xl p-5 space-y-3">
              <h2 className="font-display text-base font-bold text-white">Distribuzione per Tipo</h2>
              <DonutChart
                data={report.typeBreakdown.map((t, idx) => ({
                  label: t.label,
                  value: t.count,
                  color: ['#818cf8', '#34d399', '#fbbf24', '#f472b6', '#38bdf8', '#fb923c', '#a78bfa'][idx % 7],
                }))}
                centerLabel={String(totalMain)}
                centerSub="Carte"
              />
            </section>
          </div>

          <section className="vault-panel rounded-2xl p-5 space-y-3">
            <h2 className="font-display text-base font-bold text-white">
              Simboli di Mana (Pip) vs Fonti nelle Terre
            </h2>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
              <div>
                <h3 className="text-xs font-semibold text-slate-400 mb-2">Pip colorati (ibridi pesati 0.5)</h3>
                <HorizontalBars
                  items={(['W', 'U', 'B', 'R', 'G', 'C'] as const).map((k) => ({
                    label: MANA_COLOR_NAMES[k] || k,
                    icon: <ManaPip symbol={k} size="sm" />,
                    value: report.pipCounts[k],
                    color:
                      k === 'W' ? '#f8e7b9' : k === 'U' ? '#60a5fa' : k === 'B' ? '#a78bfa' : k === 'R' ? '#f87171' : k === 'G' ? '#4ade80' : '#94a3b8',
                  }))}
                />
              </div>
              <div>
                <h3 className="text-xs font-semibold text-slate-400 mb-2">Fonti stimate ({report.totalLands} terre + ramp)</h3>
                <HorizontalBars
                  items={(['W', 'U', 'B', 'R', 'G', 'C'] as const).map((k) => ({
                    label: MANA_COLOR_NAMES[k] || k,
                    icon: <ManaPip symbol={k} size="sm" />,
                    value: report.landSources[k],
                    color:
                      k === 'W' ? '#f8e7b9' : k === 'U' ? '#60a5fa' : k === 'B' ? '#a78bfa' : k === 'R' ? '#f87171' : k === 'G' ? '#4ade80' : '#94a3b8',
                  }))}
                />
              </div>
            </div>
          </section>

          {/* ⊞ Gruppi Custom & Probabilità Ipergeometrica (con Singola Pescata + Non Assegnate!) */}
          <section className="vault-panel rounded-2xl p-5 phone:p-4 space-y-3 border-indigo-500/25">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="font-display text-base font-bold text-white">
                ⊞ Gruppi Custom & Probabilità di Pescata
              </h2>
              <button
                type="button"
                onClick={() => setHyperInfoOpen(true)}
                className="px-2.5 py-1 mobile-tablet:py-2 rounded-lg bg-indigo-500/15 border border-indigo-400/30 text-indigo-200 text-xs flex items-center gap-1 cursor-pointer"
              >
                <Info className="w-3.5 h-3.5" /> Come funziona?
              </button>
            </div>

            {report.customGroupProbs.length === 0 ? (
              <p className="text-xs text-slate-400 py-4">
                Nessun Gruppo Custom definito. Crea gruppi nella tab Costruzione Mazzo per analizzarne le probabilità!
              </p>
            ) : (
              <div
                tabIndex={0}
                role="region"
                aria-label="Tabella probabilità gruppi custom"
                className="overflow-x-auto av-table-scroll"
              >
                <table className="w-full text-xs text-left">
                  <thead className="border-b border-slate-800 text-slate-400">
                    <tr>
                      <th scope="col" className="py-2 pr-3 whitespace-nowrap av-sticky-col">Gruppo Custom</th>
                      <th scope="col" className="py-2 px-2 text-center whitespace-nowrap">Carte</th>
                      <th scope="col" className="py-2 px-2 text-right whitespace-nowrap">Singola Pescata (1)</th>
                      <th scope="col" className="py-2 px-2 text-right whitespace-nowrap">Mano Iniziale (7)</th>
                      <th scope="col" className="py-2 px-2 text-right whitespace-nowrap">
                        Turno 3 ({deck.format === 'Commander' || deck.format === 'Pauper Commander' || deck.format === 'Oathbreaker' ? 10 : 9})
                      </th>
                      <th scope="col" className="py-2 px-2 text-right whitespace-nowrap">
                        Turno 5 ({deck.format === 'Commander' || deck.format === 'Pauper Commander' || deck.format === 'Oathbreaker' ? 12 : 11})
                      </th>
                      <th scope="col" className="py-2 pl-2 text-right whitespace-nowrap">
                        Turno 8 ({deck.format === 'Commander' || deck.format === 'Pauper Commander' || deck.format === 'Oathbreaker' ? 15 : 14})
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/70">
                    {report.customGroupProbs.map((row) => (
                      <tr key={row.groupName} className="hover:bg-white/5">
                        <td className="py-2.5 pr-3 font-semibold text-indigo-200 whitespace-nowrap av-sticky-col">⊞ {row.groupName}</td>
                        <td className="py-2.5 px-2 text-center font-mono text-white whitespace-nowrap">{row.count}</td>
                        <td className="py-2.5 px-2 text-right font-mono text-slate-300 whitespace-nowrap">{row.singleDrawPct}%</td>
                        <td className="py-2.5 px-2 text-right font-mono text-emerald-300 whitespace-nowrap">{row.probOpening7}%</td>
                        <td className="py-2.5 px-2 text-right font-mono text-emerald-300 whitespace-nowrap">{row.probTurn3}%</td>
                        <td className="py-2.5 px-2 text-right font-mono text-sky-300 whitespace-nowrap">{row.probTurn5}%</td>
                        <td className="py-2.5 pl-2 text-right font-mono text-indigo-300 whitespace-nowrap">{row.probTurn8}%</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            <div className="text-[11px] text-slate-400 pt-1">
              Carte nel Mainboard senza gruppo custom:{' '}
              <strong className="text-slate-200">{report.unassignedCustomCount}</strong> su {report.totalDeckCards}
            </div>
          </section>
        </div>
      )}

      {/* ================= TAB 3: GIOCABILITÀ & POWER (EDHPowerLevel) ================= */}
      {tab === 'playability' && (
        <Suspense fallback={<TabChunkFallback />}>
          <DeckPlayabilityTab deck={deck} precomputedReport={report} />
        </Suspense>
      )}

      {/* ================= TAB 4: COMMANDER BRACKET 1–5 ================= */}
      {tab === 'bracket' && (
        <Suspense fallback={<TabChunkFallback />}>
          <DeckBracketTab
            deck={deck}
            gcSet={gcSet}
            onRefreshGc={setGcSet}
            comboScan={comboScan}
            comboLoading={comboLoading}
            onRefreshCombos={setComboScanForCurrentDeck}
            onOpenCombos={() => setTab('combos')}
          />
        </Suspense>
      )}

      {/* ================= TAB 5: RILEVATORE COMBO LIVE ================= */}
      {tab === 'combos' && (
        <Suspense fallback={<TabChunkFallback />}>
          <DeckCombosTab deck={deck} onScanUpdate={setComboScanForCurrentDeck} />
        </Suspense>
      )}

      {/* ================= TAB 6: SIMULATORE MANO (GOLDFISH) ================= */}
      {tab === 'goldfish' && (
        <Suspense fallback={<TabChunkFallback />}>
          <DeckGoldfishTab deck={deck} />
        </Suspense>
      )}
      </div>

      {/* ================= MODALS ================= */}
      {actionCard && (() => {
        const orderedCards: DeckCard[] = [];
        const seen = new Set<string>();
        for (const sec of groupedSections) {
          const list = sec.subGroups.length
            ? sec.subGroups.flatMap((sg) => sg.cards)
            : sec.cards;
          for (const c of list) {
            if (!seen.has(c.id)) {
              seen.add(c.id);
              orderedCards.push(c);
            }
          }
        }
        const actIdx = orderedCards.findIndex((c) => c.id === actionCard.id);
        return (
          <Suspense fallback={null}>
            <DeckCardActionModal
              deck={deck}
              card={actionCard}
              sourceZone={activeZone}
              onClose={() => setActionCardId(null)}
              onSaveDeck={saveDeck}
              hasPrev={actIdx > 0}
              hasNext={actIdx >= 0 && actIdx < orderedCards.length - 1}
              positionLabel={actIdx >= 0 ? `${actIdx + 1} / ${orderedCards.length}` : undefined}
              onPrev={() => actIdx > 0 && setActionCardId(orderedCards[actIdx - 1].id)}
              onNext={() =>
                actIdx >= 0 &&
                actIdx < orderedCards.length - 1 &&
                setActionCardId(orderedCards[actIdx + 1].id)
              }
            />
          </Suspense>
        );
      })()}

      {historyOpen && (
        <Suspense fallback={null}>
          <DeckVersionHistoryModal
            open={historyOpen}
            deck={deck}
            onClose={() => setHistoryOpen(false)}
          />
        </Suspense>
      )}

      {wantsOpen && (
        <Suspense fallback={null}>
          <ShoppingListModal
            open={wantsOpen}
            initialDeckId={deck.id}
            onClose={() => setWantsOpen(false)}
          />
        </Suspense>
      )}

      {/* Deck Settings Edit Modal */}
      {settingsOpen && (
        <FocusTrapDialog
          aria-label="Impostazioni Mazzo"
          onClick={(e) => {
            if (isMobileOrTablet && !savingSettings && e.target === e.currentTarget) setSettingsOpen(false);
          }}
          className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-4 av-modal-backdrop"
        >
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              if (savingSettings) return;
              setSavingSettings(true);
              try {
                const liveDeck = useVaultStore.getState().decks.find((d) => d.id === deck.id) || deck;
                const nextSupportsCmd = isCommanderLikeFormat(sFormat);
                const nextSupportsPartner = FORMATS_WITH_PARTNER_SLOT.has(sFormat);
                const nextCommander = nextSupportsCmd ? liveDeck.commander : null;
                const nextPartner = nextSupportsPartner ? liveDeck.partnerCommander : null;

                // Never silently delete Commander/Partner on format change — move them safely back into mainboard
                const demoted: DeckCard[] = [];
                if (!nextSupportsCmd && liveDeck.commander) {
                  demoted.push({ ...liveDeck.commander, isCommander: false, qty: 1 });
                }
                if (!nextSupportsPartner && liveDeck.partnerCommander) {
                  demoted.push({ ...liveDeck.partnerCommander, isCommander: false, qty: 1 });
                }
                let nextMainboard = liveDeck.mainboard;
                if (demoted.length > 0) {
                  nextMainboard = [...liveDeck.mainboard];
                  for (const dc of demoted) {
                    const norm = normalizeCardName(dc.name);
                    const idx = nextMainboard.findIndex((c) => normalizeCardName(c.name) === norm);
                    if (idx >= 0) {
                      nextMainboard[idx] = {
                        ...nextMainboard[idx],
                        qty: Math.min(999, (nextMainboard[idx].qty || 1) + 1),
                      };
                    } else {
                      nextMainboard.unshift(dc);
                    }
                  }
                }

                const sameAsDerived =
                  sCi.length === deckCi.length && sCi.every((c, i) => c === deckCi[i]);
                const hasNextCommander = Boolean(nextCommander || nextPartner);
                await saveDeck({
                  ...liveDeck,
                  name: (sName.trim() || liveDeck.name).slice(0, 150),
                  format: sFormat,
                  folderId: sFolder || undefined,
                  description: sDesc.trim().slice(0, 4000),
                  commander: nextCommander,
                  partnerCommander: nextPartner,
                  mainboard: nextMainboard,
                  colorIdentity: hasNextCommander && sameAsDerived ? liveDeck.colorIdentity : (sCi.length ? sCi : undefined),
                });
                setSettingsOpen(false);
                addToast(
                  demoted.length > 0
                    ? `Impostazioni salvate! ${demoted.map((c) => c.name).join(' e ')} spostati nel Mainboard.`
                    : 'Impostazioni mazzo salvate!',
                  'success'
                );
              } catch {
                // Error toast already emitted by useVaultStore.saveDeck
              } finally {
                if (mountedRef.current) setSavingSettings(false);
              }
            }}
            className="vault-panel max-w-md w-full rounded-2xl p-5 space-y-4 text-xs av-modal-panel"
          >
            <div className="flex items-center justify-between border-b border-slate-800 pb-3">
              <h3 className="font-display text-lg font-bold text-white">⚙ Impostazioni Mazzo</h3>
              <button
                type="button"
                aria-label="Chiudi"
                disabled={savingSettings}
                onClick={() => setSettingsOpen(false)}
                className="text-slate-400 hover:text-white disabled:opacity-40 cursor-pointer av-modal-close"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
              <div>
                <label className="block text-slate-400 mb-1">Nome Mazzo</label>
                <input
                  type="text"
                  aria-label="Nome Mazzo"
                  required
                  maxLength={150}
                  disabled={savingSettings}
                  value={sName}
                  onChange={(e) => setSName(e.target.value)}
                  className="w-full px-3 py-2 rounded-xl bg-slate-900 border border-slate-700 text-sm text-white disabled:opacity-50"
                />
              </div>
              <div className="grid grid-cols-2 phone:grid-cols-1 gap-3">
                <div>
                  <label className="block text-slate-400 mb-1">Formato</label>
                  <select
                    aria-label="Formato del mazzo"
                    value={sFormat}
                    onChange={(e) => setSFormat(e.target.value as DeckFormat)}
                    className="w-full px-3 py-2 rounded-xl bg-slate-900 border border-slate-700 text-white"
                  >
                    {FORMATS.map((f) => (
                      <option key={f} value={f}>
                        {f}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-slate-400 mb-1">Cartella</label>
                  <select
                    aria-label="Cartella del mazzo"
                    value={sFolder}
                    onChange={(e) => setSFolder(e.target.value)}
                    className="w-full px-3 py-2 rounded-xl bg-slate-900 border border-slate-700 text-white"
                  >
                    <option value="">Nessuna</option>
                    {folderTreeOptions.map(({ item: f, pathLabel }) => (
                      <option key={f.id} value={f.id}>
                        📁 {pathLabel}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
              <div>
                <label className="block text-slate-400 mb-1">
                  Identità Colore
                  {(() => {
                    const willKeepCommander =
                      isCommanderLikeFormat(sFormat) &&
                      Boolean(deck.commander || (FORMATS_WITH_PARTNER_SLOT.has(sFormat) && deck.partnerCommander));
                    return willKeepCommander ? (
                      <span className="text-[10px] text-amber-300 ml-1.5">
                        (determinata automaticamente dal Comandante)
                      </span>
                    ) : null;
                  })()}
                </label>
                <div className="flex flex-wrap gap-1.5">
                  {(['W', 'U', 'B', 'R', 'G'] as const).map((col) => {
                    const on = sCi.includes(col);
                    const willKeepCommander =
                      isCommanderLikeFormat(sFormat) &&
                      Boolean(deck.commander || (FORMATS_WITH_PARTNER_SLOT.has(sFormat) && deck.partnerCommander));
                    return (
                      <button
                        key={col}
                        type="button"
                        aria-label={`Colore ${MANA_COLOR_NAMES[col] || col}`}
                        aria-pressed={on}
                        disabled={savingSettings || willKeepCommander}
                        onClick={() =>
                          setSCi((prev) =>
                            prev.includes(col) ? prev.filter((x) => x !== col) : [...prev, col]
                          )
                        }
                        className={`p-1 mobile-tablet:p-2 rounded-lg border cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed ${
                          on ? 'bg-indigo-600/35 border-indigo-400' : 'bg-slate-900 border-slate-800 opacity-60'
                        }`}
                      >
                        <ManaPip symbol={col} size="md" />
                      </button>
                    );
                  })}
                </div>
              </div>
              <div>
                <label className="block text-slate-400 mb-1">Descrizione / Note</label>
                <textarea
                  rows={3}
                  aria-label="Descrizione e note del mazzo"
                  disabled={savingSettings}
                  value={sDesc}
                  onChange={(e) => setSDesc(e.target.value)}
                  className="w-full px-3 py-2 rounded-xl bg-slate-900 border border-slate-700 text-white disabled:opacity-50"
                />
              </div>
            <div className="flex flex-wrap justify-end gap-2 pt-2 border-t border-slate-800 av-modal-footer">
              <button
                type="button"
                disabled={savingSettings}
                onClick={() => setSettingsOpen(false)}
                className="px-4 py-2 rounded-xl bg-slate-800 text-slate-300 disabled:opacity-40 cursor-pointer"
              >
                Annulla
              </button>
              <button
                type="submit"
                disabled={savingSettings}
                className="px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 text-white font-semibold cursor-pointer"
              >
                {savingSettings ? 'Salvataggio...' : 'Salva'}
              </button>
            </div>
          </form>
        </FocusTrapDialog>
      )}

      {/* Import into Existing Deck Modal (with Replace Mode!) */}
      {importOpen && (
        <FocusTrapDialog
          aria-label="Importa Carte nel Mazzo"
          onClick={(e) => {
            if (isMobileOrTablet && !importing && e.target === e.currentTarget) {
              setImportOpen(false);
              setImportText('');
              setImportFilename('');
              setImportReplace(false);
            }
          }}
          className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-4 av-modal-backdrop"
        >
          <form onSubmit={handleImportIntoDeck} className="vault-panel max-w-xl w-full rounded-2xl p-5 space-y-4 text-xs av-modal-panel">
            <div className="flex items-center justify-between">
              <h3 className="font-display text-lg font-bold text-white">Importa Carte da TXT / CSV</h3>
              <button
                type="button"
                aria-label="Chiudi"
                disabled={importing}
                onClick={() => {
                  setImportOpen(false);
                  setImportText('');
                  setImportFilename('');
                  setImportReplace(false);
                }}
                className="text-slate-400 hover:text-white disabled:opacity-40 cursor-pointer av-modal-close"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <input
              type="file"
              aria-label="Seleziona file lista mazzo TXT o CSV"
              accept=".txt,.csv,.dec,.mwdeck,text/plain,text/csv"
              onChange={(e) => {
                const file = e.target.files?.[0];
                e.target.value = '';
                if (!file) return;
                if (file.size > 5 * 1024 * 1024) {
                  addToast('File troppo grande (massimo 5 MB).', 'warning');
                  return;
                }
                abortImportReader();
                const targetDeckId = deck.id;
                setImportFilename(file.name);
                const r = new FileReader();
                importReaderRef.current = r;
                r.onload = () => {
                  if (!mountedRef.current || importReaderRef.current !== r || activeDeckIdRef.current !== targetDeckId) {
                    return;
                  }
                  importReaderRef.current = null;
                  setImportText(String(r.result || ''));
                };
                r.onerror = () => {
                  if (!mountedRef.current || importReaderRef.current !== r) return;
                  importReaderRef.current = null;
                  addToast('Errore lettura file selezionato.', 'error');
                };
                r.readAsText(file);
              }}
              className="block w-full text-slate-300 file:mr-3 file:py-1.5 file:px-3 file:rounded-lg file:border-0 file:bg-indigo-600/25 file:text-indigo-200"
            />
            <textarea
              rows={8}
              aria-label="Testo lista carte da importare"
              required
              value={importText}
              onChange={(e) => setImportText(e.target.value)}
              placeholder="1 Sol Ring #Ramp&#10;1 Rhystic Study #Card_Draw"
              className="w-full px-3 py-2 rounded-xl bg-slate-900 border border-slate-700 font-mono text-slate-100 mobile-tablet:max-h-44"
            />
            <label className="flex items-center gap-2 text-amber-200 cursor-pointer mobile-tablet:py-1">
              <input
                type="checkbox"
                checked={importReplace}
                onChange={(e) => setImportReplace(e.target.checked)}
                className="accent-amber-500 mobile-tablet:w-4 mobile-tablet:h-4"
              />
              Sostituisci completamente le carte attuali del mazzo
            </label>
            <div className="flex flex-wrap justify-end gap-2 av-modal-footer">
              <button
                type="button"
                disabled={importing}
                onClick={() => {
                  setImportOpen(false);
                  setImportText('');
                  setImportFilename('');
                  setImportReplace(false);
                }}
                className="px-4 py-2 rounded-xl bg-slate-800 disabled:opacity-40 cursor-pointer"
              >
                Annulla
              </button>
              <button
                type="submit"
                disabled={importing}
                className="px-4 py-2 rounded-xl bg-indigo-600 text-white font-semibold flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
              >
                {importing && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                {importing ? 'Risoluzione & Salvataggio...' : 'Importa nel Mazzo'}
              </button>
            </div>
          </form>
        </FocusTrapDialog>
      )}

      {/* Export / Chat Share Modal */}
      {exportOpen && (
        <FocusTrapDialog
          aria-label="Esporta e Condividi Lista"
          onClick={(e) => {
            if (isMobileOrTablet && e.target === e.currentTarget) setExportOpen(false);
          }}
          className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-4 av-modal-backdrop"
        >
          <div className="vault-panel max-w-xl w-full rounded-2xl p-5 space-y-4 text-xs av-modal-panel">
            <div className="flex items-center justify-between border-b border-slate-800 pb-3">
              <h3 className="font-display text-lg font-bold text-white">Esporta & Condividi Lista</h3>
              <button type="button" aria-label="Chiudi" onClick={() => setExportOpen(false)} className="text-slate-400 hover:text-white cursor-pointer av-modal-close">
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="grid grid-cols-2 gap-1.5 p-1 rounded-xl bg-slate-900 border border-slate-800">
              <button
                type="button"
                onClick={() => setExportMode('txt')}
                className={`py-2 mobile-tablet:py-2.5 rounded-lg font-semibold cursor-pointer ${
                  exportMode === 'txt' ? 'bg-indigo-600 text-white' : 'text-slate-400'
                }`}
              >
                📄 Standard (.TXT / Moxfield)
              </button>
              <button
                type="button"
                onClick={() => setExportMode('chat')}
                className={`py-2 mobile-tablet:py-2.5 rounded-lg font-semibold flex items-center justify-center gap-1 cursor-pointer ${
                  exportMode === 'chat' ? 'bg-emerald-600 text-white' : 'text-slate-400'
                }`}
              >
                <MessageSquare className="w-3.5 h-3.5" /> WhatsApp / Telegram
              </button>
            </div>

            <textarea
              readOnly
              aria-label="Anteprima testo lista esportata"
              rows={12}
              value={exportPreviewText}
              className="w-full p-3 rounded-xl bg-slate-900 border border-slate-700 font-mono text-slate-200 mobile-tablet:max-h-[40dvh]"
            />

            <div className="flex flex-wrap justify-end gap-2 av-modal-footer">
              <button
                type="button"
                onClick={() => {
                  const safeFileName =
                    (deck.name || 'mazzo').replace(/[\\/:*?"<>|\s]+/g, '_').replace(/^_+|_+$/g, '') || 'mazzo';
                  downloadTextFile(`${safeFileName}.txt`, exportPreviewText);
                }}
                className="px-3.5 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 font-semibold flex items-center gap-1 cursor-pointer"
              >
                <Download className="w-3.5 h-3.5" /> Scarica .TXT
              </button>
              <button
                type="button"
                onClick={async () => {
                  try {
                    await navigator.clipboard.writeText(exportPreviewText);
                    addToast('Testo copiato negli appunti!', 'success');
                  } catch {
                    addToast('Impossibile copiare automaticamente. Seleziona e copia il testo.', 'warning');
                  }
                }}
                className="px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white font-semibold flex items-center gap-1 cursor-pointer"
              >
                <Copy className="w-3.5 h-3.5" /> Copia
              </button>
            </div>
          </div>
        </FocusTrapDialog>
      )}

      {/* Proxy A4 Modal (with Scope, Exclude Basics, Page Count, Standalone HTML Export!) */}
      {proxyOpen && (
        <FocusTrapDialog
          aria-label="Generatore Proxy A4"
          className="fixed inset-0 z-50 bg-black/90 overflow-y-auto overscroll-contain p-4 av-safe-all proxy-print-overlay"
        >
          <div className="max-w-4xl mx-auto space-y-4">
            <div className="vault-panel rounded-2xl p-4 space-y-3 no-print mobile-tablet:sticky mobile-tablet:top-0 mobile-tablet:z-20">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 className="font-display text-base font-bold text-white">
                    🖨️ Generatore Proxy A4 (63×88mm)
                  </h3>
                  <div className="text-[11px] text-slate-400">
                    {proxyCards.length} carte • {Math.ceil(proxyCards.length / 9)} fogli A4 (9 carte/foglio)
                  </div>
                </div>
                <div className="flex flex-wrap gap-2 text-xs">
                  <button
                    type="button"
                    disabled={!proxyCards.length}
                    onClick={handleDownloadProxyHtml}
                    className="px-3 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 disabled:opacity-40 text-white font-semibold cursor-pointer"
                  >
                    ↓ Scarica HTML A4 (con linee taglio)
                  </button>
                  <button
                    type="button"
                    disabled={!proxyCards.length}
                    onClick={() => window.print()}
                    className="px-3.5 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 disabled:opacity-40 text-white font-semibold cursor-pointer"
                  >
                    Stampa Ora
                  </button>
                  <button
                    type="button"
                    onClick={() => setProxyOpen(false)}
                    className="px-3 py-2 rounded-xl bg-slate-800 text-slate-200 cursor-pointer"
                  >
                    Chiudi
                  </button>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-3 text-xs pt-2 border-t border-slate-800">
                <select
                  aria-label="Selezione carte per stampa Proxy A4"
                  value={proxyScope}
                  onChange={(e) => setProxyScope(e.target.value as typeof proxyScope)}
                  className="px-3 py-1.5 mobile-tablet:py-2 rounded-xl bg-slate-900 border border-slate-700 text-white max-w-full min-w-0 phone:w-full"
                >
                  <option value="missing">Solo carte mancanti in collezione</option>
                  <option value="main">Mainboard + Comandante completo</option>
                  <option value="all">Tutto il mazzo (incl. Sideboard)</option>
                </select>
                <label className="flex items-center gap-2 text-slate-300 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={proxyIncludeBasics}
                    onChange={(e) => setProxyIncludeBasics(e.target.checked)}
                    className="accent-indigo-500 mobile-tablet:w-4 mobile-tablet:h-4"
                  />
                  Includi terre base
                </label>
              </div>
            </div>

            <div className="proxy-grid-print grid grid-cols-3 gap-2 bg-white p-4 phone:p-2 rounded-xl">
              {proxyCards.map((c, idx) => (
                <img
                  key={`${c.name}_${idx}`}
                  src={getCardImageUrl(c, 'display')}
                  alt={c.name}
                  loading="eager"
                  decoding="sync"
                  referrerPolicy="no-referrer"
                  onError={(e) => handleCardImgError(e, c.name, c.scryfallId)}
                  className="proxy-card-print w-full aspect-[63/88] object-cover rounded border border-dashed border-slate-400"
                />
              ))}
              {proxyCards.length === 0 && (
                <div className="col-span-3 py-10 text-center text-slate-600 text-sm">
                  Nessuna carta selezionata per la stampa proxy.
                </div>
              )}
            </div>
          </div>
        </FocusTrapDialog>
      )}

      {/* Dynamic Hypergeometric Info Modal */}
      {hyperInfoOpen && (
        <FocusTrapDialog
          aria-label="Distribuzione Ipergeometrica"
          onClick={(e) => {
            if (isMobileOrTablet && e.target === e.currentTarget) setHyperInfoOpen(false);
          }}
          className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4 av-modal-backdrop"
        >
          <div className="vault-panel max-w-lg w-full rounded-2xl p-5 space-y-3 text-xs av-modal-panel">
            <div className="flex items-center justify-between">
              <h3 className="font-display text-base font-bold text-white">Distribuzione Ipergeometrica</h3>
              <button type="button" aria-label="Chiudi" onClick={() => setHyperInfoOpen(false)} className="text-slate-400 hover:text-white cursor-pointer av-modal-close">
                <X className="w-5 h-5" />
              </button>
            </div>
            <p className="text-slate-300 leading-relaxed">
              Calcola la probabilità esatta di pescare <strong>almeno 1 carta</strong> del Gruppo Custom senza reinserimento nel tuo mazzo attuale di <strong>N = {report.totalDeckCards}</strong> carte nel Mainboard:
            </p>
            <ul className="text-slate-300 space-y-1 list-disc pl-5">
              <li><strong>Singola Pescata (1)</strong>: quota esatta K / {report.totalDeckCards}.</li>
              <li><strong>Mano Iniziale (7)</strong>: n = 7 carte iniziali.</li>
              <li>
                <strong>Turno 3 / 5 / 8</strong>: rispettivamente{' '}
                {deck.format === 'Commander' || deck.format === 'Pauper Commander' || deck.format === 'Oathbreaker'
                  ? '10, 12 e 15 carte viste (multiplayer: pesca anche al turno 1).'
                  : '9, 11 e 14 carte viste (1v1 on-the-play: prima pescata al turno 2).'}
              </li>
            </ul>
            <p className="text-[11px] text-slate-400">
              Le carte assegnate a più Gruppi Custom contribuiscono a ciascuno dei gruppi di appartenenza.
            </p>
          </div>
        </FocusTrapDialog>
      )}

      {/* Touch Quick Commander Preview Modal (compact viewport only — avoids duplicate preview on landscape tablets) */}
      {commanderPreview && isCompactViewport && (() => {
        const backUrl = sanitizeScryfallImageUrl(commanderPreview.imageBack);
        return (
          <FocusTrapDialog
            aria-label={`Anteprima ${commanderPreview.name}`}
            onClick={(e) => {
              if (e.target === e.currentTarget) setCommanderPreview(null);
            }}
            className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-4 av-modal-backdrop"
          >
            <div className="vault-panel max-w-sm w-full rounded-2xl p-5 space-y-3 text-xs av-modal-panel">
              <div className="flex items-center justify-between gap-2 border-b border-slate-800 pb-2.5">
                <h3 className="font-display text-base font-bold text-white truncate">
                  {commanderPreview.name}
                </h3>
                <button
                  type="button"
                  aria-label="Chiudi"
                  onClick={() => setCommanderPreview(null)}
                  className="text-slate-400 hover:text-white cursor-pointer av-modal-close"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>
              <img
                key={`${commanderPreview.id}-${commanderPreviewFlipped && backUrl ? 'b' : 'f'}`}
                width={260}
                height={364}
                src={commanderPreviewFlipped && backUrl ? backUrl : getCardImageUrl(commanderPreview)}
                alt={commanderPreview.name}
                decoding="async"
                onError={(e) => handleCardImgError(e, commanderPreview.name, commanderPreview.scryfallId)}
                className="w-full max-w-[260px] mx-auto aspect-[5/7] object-cover rounded-xl shadow-2xl"
              />
              <div className="flex items-center justify-between gap-2">
                <span className="text-slate-400">{commanderPreview.typeLine}</span>
                <ManaCost cost={commanderPreview.manaCost} size="xs" />
              </div>
              <div className="flex items-center justify-between text-[11px]">
                <span className="text-slate-400">
                  In Vault:{' '}
                  <strong className="text-white">
                    {lookupOwnedQty(ownedByName, commanderPreview.name, commanderPreview.layout)}x
                  </strong>
                </span>
                <span className="text-emerald-300 font-bold">{formatEur(commanderPreview.priceEur)}</span>
              </div>
              {commanderPreview.oracleText && (
                <div className="p-2.5 rounded-xl bg-slate-900/85 border border-slate-800 text-[11px] text-slate-300">
                  <OracleText text={commanderPreview.oracleText} size="xs" />
                </div>
              )}
              {backUrl && (
                <button
                  type="button"
                  onClick={() => setCommanderPreviewFlipped((f) => !f)}
                  className="w-full py-2.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 font-semibold flex items-center justify-center gap-1.5 cursor-pointer"
                >
                  <RotateCw className="w-4 h-4" /> Gira Carta
                </button>
              )}
            </div>
          </FocusTrapDialog>
        );
      })()}

      {assemblyOpen && (
        <Suspense fallback={null}>
          <DeckAssemblyModal
            open={true}
            deck={deck}
            onClose={() => setAssemblyOpen(false)}
          />
        </Suspense>
      )}

      {disassembleModalState && (
        <Suspense fallback={null}>
          <DeckDisassembleModal
            open={true}
            deck={deck}
            sourceAlbum={disassembleModalState.sourceAlbum}
            onClose={() => setDisassembleModalState(null)}
            onRequestAssembly={() => {
              setDisassembleModalState(null);
              setAssemblyOpen(true);
            }}
            onCompleted={() => setDisassembleModalState(null)}
          />
        </Suspense>
      )}

      {confirmState && (
        <ConfirmModal
          open={true}
          title={confirmState.title}
          message={confirmState.message}
          confirmLabel={confirmState.confirmLabel || 'Conferma'}
          danger={confirmState.danger ?? true}
          onConfirm={() => confirmState.onConfirm()}
          onCancel={() => setConfirmState(null)}
        />
      )}
    </div>
  );
};

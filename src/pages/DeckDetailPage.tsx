import React, { useEffect, useMemo, useState } from 'react';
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
} from 'lucide-react';
import { useVaultStore } from '../store/useVaultStore';
import type { DeckCard, DeckFormat, DeckZone } from '../types/mtg';
import {
  ROLE_LABELS,
  downloadTextFile,
  formatEur,
  generateId,
  getCardColorCategory,
  getCardCustomGroups,
  getCardImageUrl,
  getFallbackCardSvg,
  getPrimaryCardTypeLabel,
  handleCardImgError,
  inferCardStrategicRole,
  isBasicLandName,
  normalizeCardName,
  type StrategicRole,
} from '../lib/mtgUtils';
import {
  computeDeckPlayabilityReport,
  evaluateCommanderBracket,
  fetchOfficialGameChangers,
  getCardLegalityIssues,
  getDeckColorIdentity,
  validateDeckRules,
} from '../lib/analytics';
import { exportDeckToChatSummary, exportDeckToTxt, parseImportContentAuto } from '../lib/parsers';
import {
  extractScryfallImage,
  findResolvedCard,
  resolveScryfallEntriesBatch,
  scryfallToDeckCard,
  searchScryfall,
  type ScryfallCard,
} from '../lib/scryfall';
import { ColorIdentityPips, MANA_COLOR_NAMES, ManaCost, ManaPip, OracleText } from '../components/ManaSymbol';
import { DonutChart, HorizontalBars, StackedBarChart } from '../components/SvgCharts';
import { DeckCardActionModal } from '../components/DeckCardActionModal';
import { DeckVersionHistoryModal } from '../components/DeckVersionHistoryModal';
import { DeckPlayabilityTab } from '../components/DeckPlayabilityTab';
import { DeckBracketTab } from '../components/DeckBracketTab';
import { DeckCombosTab } from '../components/DeckCombosTab';
import { DeckGoldfishTab } from '../components/DeckGoldfishTab';
import { ShoppingListModal } from '../components/ShoppingListModal';
import { ConfirmModal } from '../components/ConfirmModal';

type DeckTab = 'builder' | 'analytics' | 'playability' | 'bracket' | 'combos' | 'goldfish';
type GroupCriterion = 'type' | 'cmc' | 'color' | 'rarity' | 'role' | 'owned' | 'custom';
type SortCriterion = 'cmc_asc' | 'cmc_desc' | 'name_asc' | 'price_desc' | 'price_asc' | 'rarity_desc';

const RARITY_RANK: Record<string, number> = { mythic: 4, rare: 3, uncommon: 2, common: 1 };
const FORMATS: DeckFormat[] = [
  'Commander', 'Standard', 'Modern', 'Pioneer', 'Pauper', 'Legacy', 'Vintage', 'Brawl', 'Oathbreaker', 'Casual',
];

export const DeckDetailPage: React.FC = () => {
  const { deckId } = useParams<{ deckId: string }>();
  const navigate = useNavigate();

  const decks = useVaultStore((s) => s.decks);
  const collection = useVaultStore((s) => s.collection);
  const wishlists = useVaultStore((s) => s.meta.wishlists);
  const folders = useVaultStore((s) => s.meta.deckFolders);
  const priceSettings = useVaultStore((s) => s.meta.priceSettings);
  const saveDeck = useVaultStore((s) => s.saveDeck);
  const duplicateDeck = useVaultStore((s) => s.duplicateDeck);
  const deleteDeck = useVaultStore((s) => s.deleteDeck);
  const addCardToDeck = useVaultStore((s) => s.addCardToDeck);
  const addWishlistItem = useVaultStore((s) => s.addWishlistItem);
  const publishDeck = useVaultStore((s) => s.publishDeck);
  const unpublishDeck = useVaultStore((s) => s.unpublishDeck);
  const addToast = useVaultStore((s) => s.addToast);

  const deck = decks.find((d) => d.id === deckId);

  const [tab, setTab] = useState<DeckTab>('builder');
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

  // Sticky Preview Sidebar
  const [hoveredCard, setHoveredCard] = useState<DeckCard | null>(null);
  const [previewFlipped, setPreviewFlipped] = useState(false);
  const [actionCard, setActionCard] = useState<DeckCard | null>(null);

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
    onConfirm: () => void;
  } | null>(null);

  // Deck Settings form
  const [sName, setSName] = useState('');
  const [sFormat, setSFormat] = useState<DeckFormat>('Commander');
  const [sFolder, setSFolder] = useState('');
  const [sDesc, setSDesc] = useState('');
  const [sCi, setSCi] = useState<string[]>([]);

  // Reset transient per-deck UI state when switching between decks
  useEffect(() => {
    setHoveredCard(null);
    setPreviewFlipped(false);
    setActionCard(null);
    setSelectedIds(new Set());
    setSelectMode(false);
    setFilterSearch('');
  }, [deckId]);

  useEffect(() => {
    if (!wishlists.some((w) => w.id === bulkWishlistId) && wishlists[0]) {
      setBulkWishlistId(wishlists[0].id);
    }
  }, [wishlists, bulkWishlistId]);

  // Live Game Changers sync for Bracket
  const [gcSet, setGcSet] = useState<Set<string> | undefined>(undefined);
  useEffect(() => {
    fetchOfficialGameChangers().then((s) => setGcSet(s));
  }, []);

  // Debounced Scryfall search for card adder (multilingual!)
  useEffect(() => {
    if (addSource !== 'scryfall' || addQuery.trim().length < 2) {
      setAddResults([]);
      return;
    }
    let alive = true;
    const t = setTimeout(async () => {
      setSearchingAdd(true);
      try {
        const res = await searchScryfall(`${addQuery.trim()} game:paper`, {
          order: 'edhrec',
          includeMultilingual: true,
        });
        if (alive) setAddResults(res.data.slice(0, 8));
      } catch {
        if (alive) setAddResults([]);
      } finally {
        if (alive) setSearchingAdd(false);
      }
    }, 280);
    return () => {
      alive = false;
      clearTimeout(t);
    };
  }, [addQuery, addSource]);

  const collectionAdderMatches = useMemo(() => {
    if (addSource !== 'collection' || addQuery.trim().length < 2) return [];
    const q = addQuery.trim().toLowerCase();
    return collection
      .filter((c) => `${c.name} ${c.printedName || ''} ${c.setCode}`.toLowerCase().includes(q))
      .slice(0, 8);
  }, [collection, addQuery, addSource]);

  // Owned quantities & contention across ALL decks (with exact conflicting deck names!)
  const { ownedByName, deckUsageMap } = useMemo(() => {
    const owned = new Map<string, number>();
    for (const c of collection) {
      const k = normalizeCardName(c.name);
      owned.set(k, (owned.get(k) || 0) + (c.qty || 1));
    }
    const usage = new Map<string, { total: number; decks: Array<{ id: string; name: string; qty: number }> }>();
    for (const d of decks) {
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
      }
      for (const [k, q] of perDeck) {
        if (!usage.has(k)) usage.set(k, { total: 0, decks: [] });
        const entry = usage.get(k)!;
        entry.total += q;
        entry.decks.push({ id: d.id, name: d.name, qty: q });
      }
    }
    return { ownedByName: owned, deckUsageMap: usage };
  }, [collection, decks]);

  const report = useMemo(() => (deck ? computeDeckPlayabilityReport(deck) : null), [deck]);
  const bracketReport = useMemo(
    () => (deck ? evaluateCommanderBracket(deck, gcSet) : null),
    [deck, gcSet]
  );
  const validation = useMemo(() => (deck ? validateDeckRules(deck) : null), [deck]);

  // Economy breakdown (Valore Mazzo incl. Side / Già Possedute / Da Acquistare)
  const economy = useMemo(() => {
    if (!deck) return { total: 0, ownedEur: 0, missingEur: 0, missingList: [] as Array<{ card: DeckCard; missingQty: number }> };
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
    const missingList: Array<{ card: DeckCard; missingQty: number }> = [];

    for (const c of all) {
      const q = c.qty || 1;
      const p = c.priceEur || 0;
      total += p * q;
      const k = normalizeCardName(c.name);
      const avail = remainingOwned.get(k) || 0;
      const usedOwned = Math.min(q, avail);
      remainingOwned.set(k, Math.max(0, avail - usedOwned));
      const miss = q - usedOwned;
      ownedEur += p * usedOwned;
      missingEur += p * miss;
      if (miss > 0) missingList.push({ card: c, missingQty: miss });
    }
    return { total, ownedEur, missingEur, missingList };
  }, [deck, ownedByName]);

  if (!deck || !report || !bracketReport || !validation) {
    return (
      <div className="vault-panel rounded-2xl p-10 text-center space-y-3">
        <p className="text-slate-300">Mazzo non trovato.</p>
        <Link to="/decks" className="text-indigo-400 text-xs hover:underline">
          ← Torna ai Mazzi
        </Link>
      </div>
    );
  }

  const zoneCards = deck[activeZone] || [];
  const totalMain =
    (deck.commander ? 1 : 0) +
    (deck.partnerCommander ? 1 : 0) +
    deck.mainboard.reduce((s, c) => s + (c.qty || 1), 0);
  const deckCi = getDeckColorIdentity(deck);
  const deckFolderName = folders.find((f) => f.id === deck.folderId)?.name;

  // Apply In-Deck Multi-Filters
  const filteredZoneCards = zoneCards.filter((c) => {
    if (filterSearch.trim()) {
      const q = filterSearch.trim().toLowerCase();
      const hay = `${c.name} ${c.printedName || ''} ${c.typeLine || ''} ${c.oracleText || ''}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    if (filterColors.length) {
      const cat = getCardColorCategory(c);
      const cols = c.colors || [];
      const ok = filterColors.some((fc) => (fc === 'M' ? cat === 'M' : fc === 'C' ? cat === 'C' : cols.includes(fc)));
      if (!ok) return false;
    }
    if (filterType !== 'ALL' && getPrimaryCardTypeLabel(c.typeLine) !== filterType) return false;
    if (filterCmc !== 'ALL') {
      const cmc = Math.round(c.cmc || 0);
      if (filterCmc === '7+' ? cmc < 7 : cmc !== Number(filterCmc)) return false;
    }
    if (filterRarity !== 'ALL' && (c.rarity || '').toLowerCase() !== filterRarity) return false;
    if (filterRole !== 'ALL' && inferCardStrategicRole(c) !== filterRole) return false;
    if (filterOwned !== 'all') {
      const owned = ownedByName.get(normalizeCardName(c.name)) || 0;
      if (filterOwned === 'owned' && owned < (c.qty || 1)) return false;
      if (filterOwned === 'missing' && owned >= (c.qty || 1)) return false;
    }
    return true;
  });

  const activeFiltersCount =
    (filterSearch ? 1 : 0) +
    (filterColors.length ? 1 : 0) +
    (filterType !== 'ALL' ? 1 : 0) +
    (filterCmc !== 'ALL' ? 1 : 0) +
    (filterRarity !== 'ALL' ? 1 : 0) +
    (filterRole !== 'ALL' ? 1 : 0) +
    (filterOwned !== 'all' ? 1 : 0);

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
        const owned = ownedByName.get(normalizeCardName(c.name)) || 0;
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
          return (RARITY_RANK[(b.rarity || '').toLowerCase()] || 0) - (RARITY_RANK[(a.rarity || '').toLowerCase()] || 0);
        default:
          return (a.cmc || 0) - (b.cmc || 0) || a.name.localeCompare(b.name);
      }
    });

  // 2-level grouping
  const groupedSections = (() => {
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
  })();

  // Advice Engine (v1 Consigli & Sostituzioni)
  const deckAdvice = (() => {
    const tips: Array<{ level: 'warn' | 'ok'; text: string }> = [];
    const targetLands = deck.format === 'Commander' ? 36 : 23;
    if (report.totalLands < targetLands - 2) {
      tips.push({ level: 'warn', text: `Solo ${report.totalLands} terre (consigliate ~${targetLands} in ${deck.format}).` });
    } else {
      tips.push({ level: 'ok', text: `Base terre solida (${report.totalLands} terre).` });
    }
    if (report.rampCount < (deck.format === 'Commander' ? 8 : 2)) {
      tips.push({ level: 'warn', text: `Pochi acceleratori/ramp rilevati (${report.rampCount}). Valuta 8–12 carte ramp.` });
    }
    if (report.drawCount < (deck.format === 'Commander' ? 8 : 4)) {
      tips.push({ level: 'warn', text: `Motori di pescata bassi (${report.drawCount}). Punta ad almeno 8–10 fonti di card advantage.` });
    }
    const inter = report.removalCount + report.counterCount + report.boardWipeCount;
    if (inter < (deck.format === 'Commander' ? 8 : 6)) {
      tips.push({ level: 'warn', text: `Interazione limitata (${inter} tra rimozioni, counter e wipe).` });
    } else {
      tips.push({ level: 'ok', text: `Buon pacchetto interazione (${inter} carte).` });
    }
    return tips;
  })();

  const updateZoneCards = async (updater: (cards: DeckCard[]) => DeckCard[]) => {
    await saveDeck({ ...deck, [activeZone]: updater(deck[activeZone] || []) });
  };

  const toggleSelectCard = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const handleAddCardDirect = async (dc: Omit<DeckCard, 'id'>) => {
    if (addDestZone === 'commander') {
      const cmd = { ...dc, id: generateId('cmd'), qty: 1, isCommander: true };
      await saveDeck({ ...deck, commander: cmd, coverImage: cmd.image || deck.coverImage });
      addToast(`"${dc.name}" impostato come Comandante!`, 'success');
    } else if (addDestZone === 'partner') {
      const pCmd = { ...dc, id: generateId('cmd'), qty: 1, isCommander: true };
      await saveDeck({ ...deck, partnerCommander: pCmd });
      addToast(`"${dc.name}" impostato come Partner!`, 'success');
    } else {
      await addCardToDeck(deck.id, dc, addDestZone);
      addToast(`"${dc.name}" aggiunta in ${addDestZone}!`, 'success');
    }
    setAddQuery('');
    setAddResults([]);
  };

  const handleVerifyLegalityHydrate = async () => {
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
      const hydrate = (c: DeckCard): DeckCard => {
        const sc = findResolvedCard(c, lookup);
        if (!sc) return c;
        const base = scryfallToDeckCard(sc, c.qty, priceSettings);
        return {
          ...c,
          scryfallId: base.scryfallId,
          manaCost: base.manaCost || c.manaCost,
          cmc: base.cmc,
          colors: base.colors,
          colorIdentity: base.colorIdentity,
          oracleText: base.oracleText || c.oracleText,
          image: c.image || base.image,
          imageBack: c.imageBack || base.imageBack,
          legalities: base.legalities,
          priceEur: base.priceEur && base.priceEur > 0 ? base.priceEur : c.priceEur,
          priceUsd: base.priceUsd ?? c.priceUsd,
          edhrecRank: base.edhrecRank ?? c.edhrecRank,
          reserved: base.reserved ?? c.reserved,
          producedMana: base.producedMana ?? c.producedMana,
          layout: base.layout || c.layout,
        };
      };
      await saveDeck({
        ...deck,
        commander: deck.commander ? hydrate(deck.commander) : null,
        partnerCommander: deck.partnerCommander ? hydrate(deck.partnerCommander) : null,
        mainboard: deck.mainboard.map(hydrate),
        sideboard: deck.sideboard.map(hydrate),
        maybeboard: deck.maybeboard.map(hydrate),
      });
      addToast('Legalità, costi mana e identità colore aggiornati da Scryfall!', 'success');
    } catch (err) {
      addToast((err as Error).message || 'Errore durante la verifica su Scryfall.', 'error');
    } finally {
      setVerifyingLegality(false);
    }
  };

  const handleAddMissingToWishlist = async () => {
    if (!economy.missingList.length) {
      addToast('Possiedi già tutte le carte di questo mazzo!', 'success');
      return;
    }
    const targetWl = wishlists[0]?.id || 'wish_main';
    for (const m of economy.missingList) {
      await addWishlistItem({
        scryfallId: m.card.scryfallId,
        name: m.card.name,
        setCode: m.card.setCode,
        setName: m.card.setName,
        typeLine: m.card.typeLine,
        manaCost: m.card.manaCost,
        cmc: m.card.cmc,
        image: m.card.image,
        qty: m.missingQty,
        priceEur: m.card.priceEur || 0,
        wishlistId: targetWl,
        priority: 'alta',
      });
    }
    addToast(`${economy.missingList.length} carte mancanti aggiunte alla Wishlist!`, 'success');
  };

  const handleDeleteCustomGroup = async (groupName: string) => {
    const strip = (cards: DeckCard[]) =>
      cards.map((c) => {
        const next = getCardCustomGroups(c).filter((g) => g !== groupName);
        return { ...c, customGroups: next, customGroup: next[0] };
      });
    await saveDeck({
      ...deck,
      customGroups: (deck.customGroups || []).filter((g) => g.name !== groupName),
      mainboard: strip(deck.mainboard),
      sideboard: strip(deck.sideboard),
      maybeboard: strip(deck.maybeboard),
    });
    addToast(`Gruppo "${groupName}" eliminato.`, 'info');
  };

  const mergeCardsIntoZone = (zoneList: DeckCard[], incoming: DeckCard[]): DeckCard[] => {
    const out = [...zoneList];
    for (const item of incoming) {
      const k = normalizeCardName(item.name);
      const idx = out.findIndex((c) => normalizeCardName(c.name) === k);
      if (idx >= 0) {
        out[idx] = { ...out[idx], qty: (out[idx].qty || 1) + (item.qty || 1) };
      } else {
        out.push(item);
      }
    }
    return out;
  };

  const handleBulkMoveZone = async (dest: DeckZone | 'commander') => {
    if (!selectedIds.size) return;
    if (dest === 'commander') {
      const first = zoneCards.find((c) => selectedIds.has(c.id));
      if (!first) return;
      const remaining = zoneCards.filter((c) => c.id !== first.id);
      const displaced = deck.commander;
      let nextMain = activeZone === 'mainboard' ? remaining : [...deck.mainboard];
      if (displaced && normalizeCardName(displaced.name) !== normalizeCardName(first.name)) {
        nextMain = mergeCardsIntoZone(nextMain, [{ ...displaced, id: generateId('dc'), qty: 1, isCommander: false }]);
      }
      await saveDeck({
        ...deck,
        commander: { ...first, qty: 1, isCommander: true },
        coverImage: first.image || deck.coverImage,
        [activeZone]: remaining,
        mainboard: nextMain,
      });
      setSelectedIds(new Set());
      addToast(`"${first.name}" spostato a Comandante!`, 'success');
      return;
    }
    if (dest === activeZone) return;
    const moving = zoneCards.filter((c) => selectedIds.has(c.id));
    const remaining = zoneCards.filter((c) => !selectedIds.has(c.id));
    await saveDeck({
      ...deck,
      [activeZone]: remaining,
      [dest]: mergeCardsIntoZone(deck[dest] || [], moving),
    });
    addToast(`${moving.length} carte spostate in ${dest}`, 'success');
    setSelectedIds(new Set());
  };

  const handleBulkGroupAction = async (mode: 'add' | 'remove') => {
    if (!bulkGroupTarget || !selectedIds.size) return;
    const nextZone = zoneCards.map((c) => {
      if (!selectedIds.has(c.id)) return c;
      const cur = new Set(getCardCustomGroups(c));
      if (mode === 'add') cur.add(bulkGroupTarget);
      else cur.delete(bulkGroupTarget);
      const arr = Array.from(cur);
      return { ...c, customGroups: arr, customGroup: arr[0] };
    });
    await saveDeck({ ...deck, [activeZone]: nextZone });
    addToast(
      mode === 'add'
        ? `Gruppo "${bulkGroupTarget}" assegnato a ${selectedIds.size} carte`
        : `Gruppo "${bulkGroupTarget}" rimosso da ${selectedIds.size} carte`,
      'success'
    );
  };

  const handleImportIntoDeck = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!importText.trim()) return;
    setImporting(true);
    try {
      const parsed = parseImportContentAuto(importText, importFilename);
      if (!parsed.entries.length) {
        addToast('Nessuna carta riconosciuta.', 'warning');
        return;
      }
      const lookup = await resolveScryfallEntriesBatch(parsed.entries);
      let nextCmd = importReplace ? null : deck.commander;
      let nextPartner = importReplace ? null : deck.partnerCommander;
      const nextMain = importReplace ? [] : [...deck.mainboard];
      const nextSide = importReplace ? [] : [...deck.sideboard];
      const nextMaybe = importReplace ? [] : [...deck.maybeboard];
      const existingGroupNames = new Set((deck.customGroups || []).map((g) => g.name));
      const nextCustomGroups = [...(deck.customGroups || [])];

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
        const item: DeckCard = sc
          ? {
              ...scryfallToDeckCard(sc, p.qty, priceSettings),
              id: generateId('dc'),
              foil: p.foil,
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
          if (!nextCmd) nextCmd = { ...item, qty: 1, isCommander: true };
          else if (!nextPartner) nextPartner = { ...item, qty: 1, isCommander: true };
          else pushOrMerge(nextMain, item);
        } else if (p.zone === 'sideboard') {
          pushOrMerge(nextSide, item);
        } else if (p.zone === 'maybeboard') {
          pushOrMerge(nextMaybe, item);
        } else {
          pushOrMerge(nextMain, item);
        }
      }

      await saveDeck({
        ...deck,
        commander: nextCmd,
        partnerCommander: nextPartner,
        coverImage: deck.coverImage || nextCmd?.image || nextMain[0]?.image,
        mainboard: nextMain,
        sideboard: nextSide,
        maybeboard: nextMaybe,
        customGroups: nextCustomGroups,
      });
      setImportText('');
      setImportOpen(false);
      addToast(`Importate ${parsed.entries.length} righe nel mazzo e salvate!`, 'success');
    } catch (err) {
      addToast((err as Error).message || 'Errore durante l\'importazione nel mazzo.', 'error');
    } finally {
      setImporting(false);
    }
  };

  // Proxy A4 filtered cards & standalone HTML generator
  const proxyCards = (() => {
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
    return raw.flatMap((c) => Array.from({ length: c.qty }).map(() => c));
  })();

  const handleDownloadProxyHtml = () => {
    const escHtml = (s: string) =>
      s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    const pages: string[] = [];
    for (let i = 0; i < proxyCards.length; i += 9) {
      const slice = proxyCards.slice(i, i + 9);
      const imgs = slice
        .map(
          (c) =>
            `<img src="${escHtml(getCardImageUrl(c))}" alt="${escHtml(c.name)}" />`
        )
        .join('');
      pages.push(`<div class="page">${imgs}</div>`);
    }
    const html = `<!doctype html><html><head><meta charset="utf-8"><title>Proxy A4 - ${escHtml(deck.name)}</title><style>@page{size:A4;margin:6mm}body{margin:0;background:#fff}.page{display:grid;grid-template-columns:repeat(3,63mm);gap:1.5mm;justify-content:center;page-break-after:always;padding-top:4mm}img{width:63mm;height:88mm;object-fit:cover;border:0.25mm dashed #94a3b8;box-sizing:border-box}</style></head><body>${pages.join('')}</body></html>`;
    downloadTextFile(`proxy-${deck.name.replace(/\s+/g, '_')}.html`, html, 'text/html;charset=utf-8');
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

  const shareUrl = deck.shareId ? `${window.location.origin}/share/${deck.shareId}` : '';
  const previewTarget = hoveredCard || deck.commander || deck.mainboard[0] || null;
  const exportPreviewText =
    exportMode === 'txt'
      ? exportDeckToTxt(deck)
      : exportDeckToChatSummary(deck, {
          avgCmc: report.avgCmc,
          totalLands: report.totalLands,
          powerScore: report.powerScore,
          bracket: deck.format === 'Commander' ? bracketReport.bracket : undefined,
        });

  return (
    <div className="space-y-5">
      {/* Top Deck Banner */}
      <div className="vault-panel rounded-2xl p-5 space-y-4 no-print">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="space-y-1.5">
            <div className="flex items-center gap-2 text-xs text-slate-400">
              <Link to="/decks" className="hover:text-indigo-300 inline-flex items-center gap-1">
                <ArrowLeft className="w-3.5 h-3.5" /> Tutti i Mazzi
              </Link>
              {deckFolderName && (
                <span className="px-2 py-0.5 rounded bg-slate-800 text-slate-300 text-[10px]">
                  📁 {deckFolderName}
                </span>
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
                  <Trophy className="w-3 h-3" /> Bracket {bracketReport.bracket}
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
            </div>
          </div>

          {/* Action Toolbar */}
          <div className="flex flex-wrap items-center gap-1.5 text-xs">
            <button
              type="button"
              onClick={openDeckSettingsModal}
              className="px-2.5 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 flex items-center gap-1 cursor-pointer"
            >
              <Settings className="w-3.5 h-3.5" /> Impostazioni
            </button>
            <button
              type="button"
              disabled={verifyingLegality}
              onClick={handleVerifyLegalityHydrate}
              className="px-2.5 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 flex items-center gap-1 cursor-pointer"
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
                onClick={handleAddMissingToWishlist}
                className="px-2.5 py-1.5 rounded-xl bg-amber-500/20 hover:bg-amber-500/30 border border-amber-500/35 text-amber-200 font-semibold flex items-center gap-1 cursor-pointer"
              >
                <Star className="w-3.5 h-3.5" /> + Mancanti ({economy.missingList.length})
              </button>
            )}
            <button
              type="button"
              onClick={() => setImportOpen(true)}
              className="px-2.5 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 flex items-center gap-1 cursor-pointer"
            >
              <Upload className="w-3.5 h-3.5 text-emerald-400" /> Importa
            </button>
            <button
              type="button"
              onClick={() => setExportOpen(true)}
              className="px-2.5 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 flex items-center gap-1 cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" /> Esporta / Chat
            </button>
            <button
              type="button"
              onClick={() => setHistoryOpen(true)}
              className="px-2.5 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 flex items-center gap-1 cursor-pointer"
            >
              <History className="w-3.5 h-3.5 text-indigo-300" /> Versioni ({deck.versions?.length || 0})
            </button>
            <button
              type="button"
              onClick={() => setWantsOpen(true)}
              className="px-2.5 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 flex items-center gap-1 cursor-pointer"
            >
              <ShoppingCart className="w-3.5 h-3.5 text-amber-300" /> Wants
            </button>
            <button
              type="button"
              onClick={() => setProxyOpen(true)}
              className="px-2.5 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 flex items-center gap-1 cursor-pointer"
            >
              <Printer className="w-3.5 h-3.5" /> Proxy A4
            </button>
            <button
              type="button"
              onClick={async () => {
                const cloned = await duplicateDeck(deck.id);
                if (cloned) navigate(`/decks/${cloned.id}`);
              }}
              className="px-2.5 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 flex items-center gap-1 cursor-pointer"
            >
              <Copy className="w-3.5 h-3.5" /> Duplica
            </button>
            <button
              type="button"
              onClick={async () => {
                if (deck.isPublic && deck.shareId) {
                  await navigator.clipboard.writeText(shareUrl).catch(() => {});
                  addToast('Link pubblico copiato negli appunti!', 'success');
                } else {
                  const sid = await publishDeck(deck.id);
                  if (sid) {
                    await navigator.clipboard.writeText(`${window.location.origin}/share/${sid}`).catch(() => {});
                  }
                }
              }}
              className={`px-3 py-1.5 rounded-xl font-semibold flex items-center gap-1 cursor-pointer ${
                deck.isPublic
                  ? 'bg-emerald-600/25 border border-emerald-500/40 text-emerald-200'
                  : 'bg-indigo-600 hover:bg-indigo-500 text-white'
              }`}
            >
              {deck.isPublic ? <Globe className="w-3.5 h-3.5" /> : <Share2 className="w-3.5 h-3.5" />}
              {deck.isPublic ? 'Copia Link' : 'Condividi'}
            </button>
            <button
              type="button"
              onClick={() =>
                setConfirmState({
                  title: 'Elimina Mazzo',
                  message: `Eliminare definitivamente il mazzo "${deck.name}"?`,
                  onConfirm: async () => {
                    await deleteDeck(deck.id);
                    setConfirmState(null);
                    navigate('/decks');
                  },
                })
              }
              className="p-1.5 rounded-xl bg-rose-500/15 hover:bg-rose-500/25 text-rose-300 cursor-pointer"
              title="Elimina mazzo"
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
          </div>
          {deck.isPublic && shareUrl && (
            <div className="flex items-center gap-2 text-[11px]">
              <a href={shareUrl} target="_blank" rel="noreferrer" className="underline text-emerald-300 font-mono">
                /share/{deck.shareId}
              </a>
              <button
                type="button"
                onClick={() => unpublishDeck(deck.id)}
                className="text-rose-300 hover:underline cursor-pointer"
              >
                Disattiva
              </button>
            </div>
          )}
        </div>

        {/* Sub-Navigation Tabs */}
        <div className="flex flex-wrap gap-1.5 pt-2 border-t border-slate-800">
          {(
            [
              ['builder', 'Costruzione Mazzo', Layers],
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
              onClick={() => setTab(id)}
              className={`px-3.5 py-2 rounded-xl text-xs font-semibold flex items-center gap-1.5 transition cursor-pointer ${
                tab === id
                  ? 'bg-indigo-600 text-white shadow'
                  : 'bg-slate-900/80 text-slate-400 hover:text-white border border-slate-800'
              }`}
            >
              <Icon className="w-3.5 h-3.5" /> {label}
            </button>
          ))}
        </div>
      </div>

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
                  value={addDestZone}
                  onChange={(e) => setAddDestZone(e.target.value as typeof addDestZone)}
                  className="px-2.5 py-2 rounded-xl bg-slate-900 border border-slate-700 text-slate-200"
                >
                  <option value="mainboard">→ Mainboard</option>
                  <option value="sideboard">→ Sideboard</option>
                  <option value="maybeboard">→ Maybeboard</option>
                  <option value="commander">→ 👑 Comandante</option>
                  <option value="partner">→ 🤝 Partner</option>
                </select>

                <div className="relative flex-1 min-w-[200px]">
                  <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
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
                    <Loader2 className="w-3.5 h-3.5 text-indigo-400 animate-spin absolute right-3 top-1/2 -translate-y-1/2" />
                  )}

                  {(addResults.length > 0 || collectionAdderMatches.length > 0) && (
                    <div className="absolute left-0 right-0 top-full mt-1.5 z-30 rounded-xl bg-[#141724] border border-slate-700 shadow-2xl max-h-80 overflow-y-auto divide-y divide-slate-800">
                      {addSource === 'scryfall'
                        ? addResults.map((sc) => (
                            <div
                              key={sc.id}
                              className="p-2 flex items-center justify-between gap-2 hover:bg-white/5"
                            >
                              <div className="flex items-center gap-2 min-w-0">
                                <img
                                  src={extractScryfallImage(sc, 'small') || getFallbackCardSvg(sc.name)}
                                  alt={sc.name}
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
                                className="px-2.5 py-1 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-[11px] font-semibold shrink-0 cursor-pointer"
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
                                  src={getCardImageUrl(c)}
                                  alt={c.name}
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
                                className="px-2.5 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-[11px] font-semibold shrink-0 cursor-pointer"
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
                  className="px-2.5 py-1.5 rounded-xl bg-slate-900 border border-slate-700 text-slate-200 cursor-pointer"
                >
                  {layoutMode === 'list' ? '🃏 Pile Visuali' : '📋 Vista Lista'}
                </button>

                <button
                  type="button"
                  onClick={() => {
                    setSelectMode((s) => !s);
                    setSelectedIds(new Set());
                  }}
                  className={`px-2.5 py-1.5 rounded-xl font-semibold border flex items-center gap-1 cursor-pointer ${
                    selectMode
                      ? 'bg-indigo-600/30 border-indigo-400 text-indigo-100'
                      : 'bg-slate-900 border-slate-700 text-slate-300'
                  }`}
                >
                  <CheckSquare className="w-3.5 h-3.5" /> Seleziona
                </button>
              </div>

              {/* In-Deck Multi-Filter Bar */}
              <div className="flex flex-wrap items-center gap-1.5 pt-2 border-t border-slate-800/70 text-[11px]">
                <input
                  type="text"
                  value={filterSearch}
                  onChange={(e) => setFilterSearch(e.target.value)}
                  placeholder="Filtra carte nel mazzo..."
                  className="px-2.5 py-1 rounded-lg bg-slate-900 border border-slate-700 text-white w-40"
                />
                {(['W', 'U', 'B', 'R', 'G', 'C', 'M'] as const).map((col) => {
                  const on = filterColors.includes(col);
                  return (
                    <button
                      key={col}
                      type="button"
                      onClick={() =>
                        setFilterColors((prev) =>
                          prev.includes(col) ? prev.filter((x) => x !== col) : [...prev, col]
                        )
                      }
                      className={`p-0.5 rounded-md border cursor-pointer ${
                        on ? 'bg-indigo-600/35 border-indigo-400' : 'bg-slate-900 border-slate-800 opacity-70'
                      }`}
                    >
                      <ManaPip symbol={col} size="sm" />
                    </button>
                  );
                })}
                <select
                  value={filterType}
                  onChange={(e) => setFilterType(e.target.value)}
                  className="px-2 py-1 rounded-lg bg-slate-900 border border-slate-700 text-slate-200"
                >
                  <option value="ALL">Tipo</option>
                  <option value="Creature">Creature</option>
                  <option value="Terre">Terre</option>
                  <option value="Artefatti">Artefatti</option>
                  <option value="Incantesimi">Incantesimi</option>
                  <option value="Istantanei">Istantanei</option>
                  <option value="Stregonerie">Stregonerie</option>
                  <option value="Planeswalker">Planeswalker</option>
                </select>
                <select
                  value={filterCmc}
                  onChange={(e) => setFilterCmc(e.target.value)}
                  className="px-2 py-1 rounded-lg bg-slate-900 border border-slate-700 text-slate-200"
                >
                  <option value="ALL">CMC</option>
                  {['0', '1', '2', '3', '4', '5', '6', '7+'].map((v) => (
                    <option key={v} value={v}>
                      CMC {v}
                    </option>
                  ))}
                </select>
                <select
                  value={filterRole}
                  onChange={(e) => setFilterRole(e.target.value)}
                  className="px-2 py-1 rounded-lg bg-slate-900 border border-slate-700 text-slate-200"
                >
                  <option value="ALL">Ruolo</option>
                  {(Object.keys(ROLE_LABELS) as StrategicRole[]).map((r) => (
                    <option key={r} value={r}>
                      {ROLE_LABELS[r].icon} {ROLE_LABELS[r].label}
                    </option>
                  ))}
                </select>
                <select
                  value={filterOwned}
                  onChange={(e) => setFilterOwned(e.target.value as typeof filterOwned)}
                  className="px-2 py-1 rounded-lg bg-slate-900 border border-slate-700 text-slate-200"
                >
                  <option value="all">Possesso</option>
                  <option value="owned">✓ In Collezione</option>
                  <option value="missing">🛒 Solo Mancanti</option>
                </select>
                {activeFiltersCount > 0 && (
                  <button
                    type="button"
                    onClick={() => {
                      setFilterSearch('');
                      setFilterColors([]);
                      setFilterType('ALL');
                      setFilterCmc('ALL');
                      setFilterRarity('ALL');
                      setFilterRole('ALL');
                      setFilterOwned('all');
                    }}
                    className="px-2 py-1 rounded-lg bg-rose-500/15 text-rose-300 flex items-center gap-1 cursor-pointer"
                  >
                    <RotateCcw className="w-3 h-3" /> Reset ({activeFiltersCount})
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
                    className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-indigo-500/15 border border-indigo-400/30 text-indigo-200 text-[11px]"
                  >
                    ⊞ {g.name}
                    <button
                      type="button"
                      title={`Elimina gruppo ${g.name}`}
                      onClick={() => handleDeleteCustomGroup(g.name)}
                      className="text-indigo-300/70 hover:text-rose-300 cursor-pointer"
                    >
                      ×
                    </button>
                  </span>
                ))}
                <form
                  onSubmit={async (e) => {
                    e.preventDefault();
                    if (!newGroupName.trim()) return;
                    const next = [
                      ...(deck.customGroups || []),
                      { id: generateId('cg'), name: newGroupName.trim(), color: '#818cf8' },
                    ];
                    await saveDeck({ ...deck, customGroups: next });
                    setNewGroupName('');
                  }}
                  className="inline-flex items-center gap-1"
                >
                  <input
                    type="text"
                    value={newGroupName}
                    onChange={(e) => setNewGroupName(e.target.value)}
                    placeholder="+ Gruppo..."
                    className="px-2 py-1 rounded-lg bg-slate-900 border border-slate-700 text-[11px] text-white w-28"
                  />
                  <button
                    type="submit"
                    className="px-2 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-[11px] text-slate-200 cursor-pointer"
                  >
                    +
                  </button>
                </form>
              </div>

              {/* Always-Visible Bulk Action Bar when selectMode is ON */}
              {selectMode && (
                <div className="p-3 rounded-xl bg-indigo-950/75 border border-indigo-500/45 space-y-2 text-xs">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-bold text-indigo-100">
                      {selectedIds.size} carte selezionate
                    </span>
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => setSelectedIds(new Set(filteredZoneCards.map((c) => c.id)))}
                        className="px-2 py-1 rounded-lg bg-slate-800 text-slate-200 cursor-pointer"
                      >
                        Tutte visibili ({filteredZoneCards.length})
                      </button>
                      <button
                        type="button"
                        onClick={() => setSelectedIds(new Set())}
                        className="px-2 py-1 rounded-lg bg-slate-800 text-slate-300 cursor-pointer"
                      >
                        Deseleziona
                      </button>
                    </div>
                  </div>

                  {selectedIds.size > 0 && (
                    <div className="flex flex-wrap items-center gap-1.5 pt-1 border-t border-indigo-500/25">
                      <select
                        defaultValue=""
                        onChange={(e) => {
                          if (e.target.value) handleBulkMoveZone(e.target.value as DeckZone | 'commander');
                          e.target.value = '';
                        }}
                        className="px-2 py-1 rounded-lg bg-slate-900 border border-slate-700 text-white"
                      >
                        <option value="" disabled>
                          Sposta zona...
                        </option>
                        {activeZone !== 'mainboard' && <option value="mainboard">Mainboard</option>}
                        {activeZone !== 'sideboard' && <option value="sideboard">Sideboard</option>}
                        {activeZone !== 'maybeboard' && <option value="maybeboard">Maybeboard</option>}
                        <option value="commander">👑 Comandante</option>
                      </select>

                      <select
                        value={bulkGroupTarget}
                        onChange={(e) => setBulkGroupTarget(e.target.value)}
                        className="px-2 py-1 rounded-lg bg-slate-900 border border-slate-700 text-white"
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
                        className="px-2 py-1 rounded-lg bg-indigo-600 text-white disabled:opacity-40 cursor-pointer"
                      >
                        + Assegna
                      </button>
                      <button
                        type="button"
                        disabled={!bulkGroupTarget}
                        onClick={() => handleBulkGroupAction('remove')}
                        className="px-2 py-1 rounded-lg bg-slate-800 text-slate-200 disabled:opacity-40 cursor-pointer"
                      >
                        − Rimuovi
                      </button>

                      {decks.length > 1 && (
                        <div className="inline-flex items-center gap-1">
                          <select
                            value={bulkDupDeckId}
                            onChange={(e) => setBulkDupDeckId(e.target.value)}
                            className="px-2 py-1 rounded-lg bg-slate-900 border border-slate-700 text-white"
                          >
                            <option value="">Copia in mazzo...</option>
                            {decks
                              .filter((d) => d.id !== deck.id)
                              .map((d) => (
                                <option key={d.id} value={d.id}>
                                  {d.name}
                                </option>
                              ))}
                          </select>
                          <select
                            value={bulkDupZone}
                            onChange={(e) => setBulkDupZone(e.target.value as DeckZone)}
                            className="px-1.5 py-1 rounded-lg bg-slate-900 border border-slate-700 text-slate-200"
                          >
                            <option value="mainboard">Main</option>
                            <option value="sideboard">Side</option>
                            <option value="maybeboard">Maybe</option>
                          </select>
                          <button
                            type="button"
                            disabled={!bulkDupDeckId}
                            onClick={async () => {
                              const chosen = zoneCards.filter((c) => selectedIds.has(c.id));
                              for (const c of chosen) {
                                await addCardToDeck(bulkDupDeckId, { ...c }, bulkDupZone);
                              }
                              addToast(`${chosen.length} carte copiate!`, 'success');
                            }}
                            className="px-2 py-1 rounded-lg bg-purple-600 text-white disabled:opacity-40 cursor-pointer"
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
                        className="px-2 py-1 rounded-lg bg-slate-800 text-slate-200 cursor-pointer"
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
                        className="px-2 py-1 rounded-lg bg-slate-800 text-slate-200 cursor-pointer"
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
                        className="px-2 py-1 rounded-lg bg-slate-800 text-slate-200 cursor-pointer"
                      >
                        1x
                      </button>

                      <select
                        value={bulkWishlistId}
                        onChange={(e) => setBulkWishlistId(e.target.value)}
                        className="px-1.5 py-1 rounded-lg bg-slate-900 border border-slate-700 text-amber-200"
                      >
                        {wishlists.map((w) => (
                          <option key={w.id} value={w.id}>
                            {w.name}
                          </option>
                        ))}
                      </select>
                      <button
                        type="button"
                        onClick={async () => {
                          const chosen = zoneCards.filter((c) => selectedIds.has(c.id));
                          for (const c of chosen) {
                            await addWishlistItem({
                              scryfallId: c.scryfallId,
                              name: c.name,
                              setCode: c.setCode,
                              typeLine: c.typeLine,
                              manaCost: c.manaCost,
                              image: c.image,
                              qty: c.qty,
                              priceEur: c.priceEur || 0,
                              wishlistId: bulkWishlistId || wishlists[0]?.id || 'wish_main',
                              priority: 'media',
                            });
                          }
                          addToast(`${chosen.length} carte aggiunte alla Wishlist!`, 'success');
                        }}
                        className="px-2 py-1 rounded-lg bg-amber-500/20 text-amber-200 cursor-pointer"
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
                              await updateZoneCards((cards) => cards.filter((c) => !selectedIds.has(c.id)));
                              setSelectedIds(new Set());
                              setConfirmState(null);
                            },
                          })
                        }
                        className="px-2.5 py-1 rounded-lg bg-rose-600 text-white font-semibold flex items-center gap-1 cursor-pointer"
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
                  { key: 'partnerCommander' as const, label: '🤝 Partner / Background', card: deck.partnerCommander },
                ]
                  .filter((x) => Boolean(x.card))
                  .map(({ key, label, card }) => (
                    <div
                      key={key}
                      onMouseEnter={() => {
                        setHoveredCard(card!);
                        setPreviewFlipped(false);
                      }}
                      className="vault-panel rounded-2xl p-3.5 flex items-center justify-between gap-3 border-amber-500/30"
                    >
                      <div className="flex items-center gap-3 min-w-0">
                        <img
                          src={getCardImageUrl(card!)}
                          alt={card!.name}
                          onError={(e) => handleCardImgError(e, card!.name, card!.scryfallId)}
                          className="w-12 h-17 rounded-lg object-cover shadow shrink-0"
                        />
                        <div className="min-w-0">
                          <div className="text-[10px] font-bold uppercase text-amber-300">{label}</div>
                          <div className="font-display text-sm font-bold text-white truncate">{card!.name}</div>
                          <ManaCost cost={card!.manaCost} size="xs" />
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => saveDeck({ ...deck, [key]: null })}
                        className="text-xs text-slate-400 hover:text-rose-300 shrink-0 cursor-pointer"
                      >
                        Rimuovi
                      </button>
                    </div>
                  ))}
              </div>
            )}

            {/* Grouped Deck Columns */}
            {groupedSections.length === 0 ? (
              <div className="vault-panel rounded-2xl p-10 text-center text-sm text-slate-500">
                Nessuna carta trovata in {activeZone}. Aggiungi carte sopra o usa <strong>Importa</strong>!
              </div>
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4 items-start">
                {groupedSections.map((sec) => {
                  const renderRows = (cardsToRender: DeckCard[]) =>
                    layoutMode === 'stacks' ? (
                      <div className="flex flex-col pt-1">
                        {cardsToRender.map((c, idx) => {
                          const isSel = selectedIds.has(c.id);
                          return (
                            <div
                              key={c.id}
                              onMouseEnter={() => {
                                setHoveredCard(c);
                                setPreviewFlipped(false);
                              }}
                              onClick={(e) => {
                                if (selectMode || e.ctrlKey || e.metaKey) {
                                  setSelectMode(true);
                                  toggleSelectCard(c.id);
                                } else {
                                  setActionCard(c);
                                }
                              }}
                              style={{ marginTop: idx === 0 ? 0 : -150 }}
                              className={`relative rounded-xl overflow-hidden border transition cursor-pointer hover:z-20 hover:-translate-y-1 shadow-lg ${
                                isSel ? 'border-indigo-400 ring-2 ring-indigo-500/50' : 'border-slate-700'
                              }`}
                            >
                              <img
                                src={getCardImageUrl(c)}
                                alt={c.name}
                                onError={(e) => handleCardImgError(e, c.name, c.scryfallId)}
                                loading="lazy"
                                className="w-full aspect-[5/7] object-cover"
                              />
                              <span className="absolute top-1.5 left-1.5 px-1.5 py-0.5 rounded bg-black/80 text-[10px] font-bold text-white">
                                {c.qty}x
                              </span>
                            </div>
                          );
                        })}
                      </div>
                    ) : (
                      <div className="divide-y divide-slate-800/60">
                        {cardsToRender.map((c) => {
                          const norm = normalizeCardName(c.name);
                          const owned = ownedByName.get(norm) || 0;
                          const usage = deckUsageMap.get(norm);
                          const otherDecks = (usage?.decks || []).filter((u) => u.id !== deck.id);
                          const isContended =
                            !isBasicLandName(c.name) &&
                            owned > 0 &&
                            usage !== undefined &&
                            usage.total > owned &&
                            otherDecks.length > 0;
                          const isOwnedOk = owned >= (c.qty || 1);
                          const legalIssue = getCardLegalityIssues(c, deck);
                          const cGroups = getCardCustomGroups(c);
                          const isSel = selectedIds.has(c.id);

                          return (
                            <div
                              key={`${sec.title}-${c.id}`}
                              onMouseEnter={() => {
                                setHoveredCard(c);
                                setPreviewFlipped(false);
                              }}
                              onClick={(e) => {
                                if (selectMode || e.ctrlKey || e.metaKey) {
                                  setSelectMode(true);
                                  toggleSelectCard(c.id);
                                } else {
                                  setActionCard(c);
                                }
                              }}
                              className={`py-2 px-1.5 flex items-center justify-between gap-2 rounded-lg transition text-xs cursor-pointer ${
                                isSel ? 'bg-indigo-600/25' : 'hover:bg-white/5'
                              }`}
                            >
                              <div className="flex items-center gap-1.5 min-w-0 flex-1">
                                {selectMode && (
                                  <input
                                    type="checkbox"
                                    checked={isSel}
                                    onChange={() => toggleSelectCard(c.id)}
                                    onClick={(e) => e.stopPropagation()}
                                  />
                                )}
                                <div className="inline-flex items-center gap-0.5 shrink-0" onClick={(e) => e.stopPropagation()}>
                                  <button
                                    type="button"
                                    onClick={() =>
                                      updateZoneCards((cards) =>
                                        cards
                                          .map((x) => (x.id === c.id ? { ...x, qty: x.qty - 1 } : x))
                                          .filter((x) => x.qty > 0)
                                      )
                                    }
                                    className="w-4 h-4 rounded bg-slate-800 hover:bg-slate-700 text-[10px] text-slate-300"
                                  >
                                    -
                                  </button>
                                  <span className="w-4 text-center font-bold text-slate-100">{c.qty}</span>
                                  <button
                                    type="button"
                                    onClick={() =>
                                      updateZoneCards((cards) =>
                                        cards.map((x) => (x.id === c.id ? { ...x, qty: x.qty + 1 } : x))
                                      )
                                    }
                                    className="w-4 h-4 rounded bg-slate-800 hover:bg-slate-700 text-[10px] text-slate-300"
                                  >
                                    +
                                  </button>
                                </div>

                                <span
                                  className={`text-[10px] font-bold shrink-0 ${
                                    isOwnedOk ? 'text-emerald-400' : 'text-amber-400'
                                  }`}
                                  title={`In Collezione: ${owned}`}
                                >
                                  {isOwnedOk ? '✓' : `${owned}/${c.qty}`}
                                </span>

                                <div className="min-w-0 flex-1 flex items-center gap-1 flex-wrap">
                                  <span className="font-medium text-slate-100 truncate" title={c.name}>
                                    {c.name}
                                  </span>
                                  {legalIssue.colorViolation && (
                                    <span className="px-1 py-0.2 rounded bg-rose-600/30 border border-rose-500/50 text-rose-200 text-[9px] font-bold">
                                      ⚠ Colore
                                    </span>
                                  )}
                                  {legalIssue.banned && (
                                    <span className="px-1 py-0.2 rounded bg-rose-600/40 text-rose-100 text-[9px] font-bold">
                                      🚫 Bandita
                                    </span>
                                  )}
                                  {legalIssue.notLegal && (
                                    <span className="px-1 py-0.2 rounded bg-amber-600/30 text-amber-200 text-[9px] font-bold">
                                      🚫 Non legale
                                    </span>
                                  )}
                                  {isContended && (
                                    <span
                                      title={`Possiedi ${owned}x, usata in: ${usage!.decks
                                        .map((d) => `${d.name} (${d.qty}x)`)
                                        .join(', ')}`}
                                      className="px-1.5 py-0.2 rounded bg-amber-500/20 border border-amber-500/40 text-amber-300 text-[9px] font-bold shrink-0"
                                    >
                                      ⚠ Contesa ({otherDecks.length + 1})
                                    </span>
                                  )}
                                  {cGroups.map((g) => (
                                    <span
                                      key={g}
                                      className="px-1.5 py-0.2 rounded bg-indigo-500/20 border border-indigo-400/30 text-indigo-200 text-[9px] font-semibold shrink-0"
                                    >
                                      ⊞ {g}
                                    </span>
                                  ))}
                                </div>
                              </div>

                              <div className="flex items-center gap-1.5 shrink-0">
                                <ManaCost cost={c.manaCost} size="xs" />
                                <span className="text-[11px] text-emerald-300/90 font-mono w-11 text-right">
                                  {formatEur(c.priceEur)}
                                </span>
                              </div>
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
            <div className="vault-panel rounded-2xl p-4 space-y-3">
              <div className="text-xs font-bold uppercase text-indigo-300">Anteprima Carta</div>
              {previewTarget ? (
                <>
                  <img
                    key={`${previewTarget.id}-${previewFlipped ? 'b' : 'f'}`}
                    src={
                      previewFlipped && previewTarget.imageBack
                        ? previewTarget.imageBack
                        : getCardImageUrl(previewTarget)
                    }
                    alt={previewTarget.name}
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
                        In Vault: <strong className="text-white">{ownedByName.get(normalizeCardName(previewTarget.name)) || 0}x</strong>
                      </span>
                      <span className="text-emerald-300 font-bold">{formatEur(previewTarget.priceEur)}</span>
                    </div>
                    {previewTarget.oracleText && (
                      <div className="mt-1.5 p-2 rounded-xl bg-slate-900/85 border border-slate-800 text-[11px] text-slate-300 max-h-28 overflow-y-auto">
                        <OracleText text={previewTarget.oracleText} size="xs" />
                      </div>
                    )}
                  </div>
                  <div className="flex gap-1.5">
                    {previewTarget.imageBack && (
                      <button
                        type="button"
                        onClick={() => setPreviewFlipped((f) => !f)}
                        className="flex-1 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs text-slate-200 flex items-center justify-center gap-1 cursor-pointer"
                      >
                        <RotateCw className="w-3 h-3" /> Gira
                      </button>
                    )}
                    {zoneCards.some((z) => z.id === previewTarget.id) && (
                      <button
                        type="button"
                        onClick={() => setActionCard(previewTarget)}
                        className="flex-1 py-1.5 rounded-lg bg-indigo-600/25 hover:bg-indigo-600/40 text-indigo-200 text-xs font-semibold cursor-pointer"
                      >
                        ⚙ Zona / Gruppo / Set
                      </button>
                    )}
                  </div>
                </>
              ) : (
                <p className="text-xs text-slate-500 py-8 text-center">Passa su una carta per l&apos;anteprima.</p>
              )}
            </div>

            {/* Consigli & Sostituzioni */}
            <div className="vault-panel rounded-2xl p-4 space-y-2.5">
              <div className="text-xs font-bold uppercase text-amber-300">💡 Consigli & Bilanciamento</div>
              <div className="space-y-2 text-[11px]">
                {deckAdvice.map((tip, i) => (
                  <div
                    key={i}
                    className={`p-2 rounded-xl border ${
                      tip.level === 'warn'
                        ? 'bg-amber-500/10 border-amber-500/30 text-amber-100'
                        : 'bg-emerald-500/10 border-emerald-500/25 text-emerald-200'
                    }`}
                  >
                    {tip.level === 'warn' ? '⚠️ ' : '✓ '}
                    {tip.text}
                  </div>
                ))}
              </div>
            </div>
          </aside>
        </div>
      )}

      {/* ================= TAB 2: ANALISI & CURVA ================= */}
      {tab === 'analytics' && (
        <div className="space-y-5">
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
            <section className="vault-panel rounded-2xl p-5 space-y-3">
              <div className="flex items-center justify-between">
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
          <section className="vault-panel rounded-2xl p-5 space-y-3 border-indigo-500/25">
            <div className="flex items-center justify-between gap-2">
              <h2 className="font-display text-base font-bold text-white">
                ⊞ Gruppi Custom & Probabilità di Pescata
              </h2>
              <button
                type="button"
                onClick={() => setHyperInfoOpen(true)}
                className="px-2.5 py-1 rounded-lg bg-indigo-500/15 border border-indigo-400/30 text-indigo-200 text-xs flex items-center gap-1 cursor-pointer"
              >
                <Info className="w-3.5 h-3.5" /> Come funziona?
              </button>
            </div>

            {report.customGroupProbs.length === 0 ? (
              <p className="text-xs text-slate-400 py-4">
                Nessun Gruppo Custom definito. Crea gruppi nella tab Costruzione Mazzo per analizzarne le probabilità!
              </p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-xs text-left">
                  <thead className="border-b border-slate-800 text-slate-400">
                    <tr>
                      <th className="py-2 pr-3">Gruppo Custom</th>
                      <th className="py-2 px-2 text-center">Carte</th>
                      <th className="py-2 px-2 text-right">Singola Pescata (1)</th>
                      <th className="py-2 px-2 text-right">Mano Iniziale (7)</th>
                      <th className="py-2 px-2 text-right">Turno 3 (10)</th>
                      <th className="py-2 px-2 text-right">Turno 5 (12)</th>
                      <th className="py-2 pl-2 text-right">Turno 8 (15)</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/70">
                    {report.customGroupProbs.map((row) => (
                      <tr key={row.groupName} className="hover:bg-white/5">
                        <td className="py-2.5 pr-3 font-semibold text-indigo-200">⊞ {row.groupName}</td>
                        <td className="py-2.5 px-2 text-center font-mono text-white">{row.count}</td>
                        <td className="py-2.5 px-2 text-right font-mono text-slate-300">{row.singleDrawPct}%</td>
                        <td className="py-2.5 px-2 text-right font-mono text-emerald-300">{row.probOpening7}%</td>
                        <td className="py-2.5 px-2 text-right font-mono text-emerald-300">{row.probTurn3}%</td>
                        <td className="py-2.5 px-2 text-right font-mono text-sky-300">{row.probTurn5}%</td>
                        <td className="py-2.5 pl-2 text-right font-mono text-indigo-300">{row.probTurn8}%</td>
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
      {tab === 'playability' && <DeckPlayabilityTab deck={deck} />}

      {/* ================= TAB 4: COMMANDER BRACKET 1–5 ================= */}
      {tab === 'bracket' && (
        <DeckBracketTab
          deck={deck}
          gcSet={gcSet}
          onRefreshGc={setGcSet}
          onOpenCombos={() => setTab('combos')}
        />
      )}

      {/* ================= TAB 5: RILEVATORE COMBO LIVE ================= */}
      {tab === 'combos' && <DeckCombosTab deck={deck} />}

      {/* ================= TAB 6: SIMULATORE MANO (GOLDFISH) ================= */}
      {tab === 'goldfish' && <DeckGoldfishTab deck={deck} />}

      {/* ================= MODALS ================= */}
      {(() => {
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
        const actIdx = actionCard ? orderedCards.findIndex((c) => c.id === actionCard.id) : -1;
        return (
          <DeckCardActionModal
            deck={deck}
            card={actionCard}
            sourceZone={activeZone}
            onClose={() => setActionCard(null)}
            onSaveDeck={saveDeck}
            hasPrev={actIdx > 0}
            hasNext={actIdx >= 0 && actIdx < orderedCards.length - 1}
            positionLabel={actIdx >= 0 ? `${actIdx + 1} / ${orderedCards.length}` : undefined}
            onPrev={() => actIdx > 0 && setActionCard(orderedCards[actIdx - 1])}
            onNext={() =>
              actIdx >= 0 &&
              actIdx < orderedCards.length - 1 &&
              setActionCard(orderedCards[actIdx + 1])
            }
          />
        );
      })()}

      <DeckVersionHistoryModal
        open={historyOpen}
        deck={deck}
        onClose={() => setHistoryOpen(false)}
      />

      <ShoppingListModal
        open={wantsOpen}
        initialDeckId={deck.id}
        onClose={() => setWantsOpen(false)}
      />

      {/* Deck Settings Edit Modal */}
      {settingsOpen && (
        <div className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-4">
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              await saveDeck({
                ...deck,
                name: sName.trim() || deck.name,
                format: sFormat,
                folderId: sFolder || undefined,
                description: sDesc.trim(),
                colorIdentity: sCi.length ? sCi : undefined,
              });
              setSettingsOpen(false);
              addToast('Impostazioni mazzo salvate!', 'success');
            }}
            className="vault-panel max-w-md w-full rounded-2xl p-5 space-y-4 text-xs"
          >
            <div className="flex items-center justify-between border-b border-slate-800 pb-3">
              <h3 className="font-display text-lg font-bold text-white">⚙ Impostazioni Mazzo</h3>
              <button type="button" onClick={() => setSettingsOpen(false)} className="text-slate-400 hover:text-white">
                <X className="w-5 h-5" />
              </button>
            </div>
            <div>
              <label className="block text-slate-400 mb-1">Nome Mazzo</label>
              <input
                type="text"
                required
                value={sName}
                onChange={(e) => setSName(e.target.value)}
                className="w-full px-3 py-2 rounded-xl bg-slate-900 border border-slate-700 text-sm text-white"
              />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-slate-400 mb-1">Formato</label>
                <select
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
                  value={sFolder}
                  onChange={(e) => setSFolder(e.target.value)}
                  className="w-full px-3 py-2 rounded-xl bg-slate-900 border border-slate-700 text-white"
                >
                  <option value="">Nessuna</option>
                  {folders.map((f) => (
                    <option key={f.id} value={f.id}>
                      📁 {f.name}
                    </option>
                  ))}
                </select>
              </div>
            </div>
            <div>
              <label className="block text-slate-400 mb-1">Identità Colore</label>
              <div className="flex gap-1.5">
                {(['W', 'U', 'B', 'R', 'G'] as const).map((col) => {
                  const on = sCi.includes(col);
                  return (
                    <button
                      key={col}
                      type="button"
                      onClick={() =>
                        setSCi((prev) =>
                          prev.includes(col) ? prev.filter((x) => x !== col) : [...prev, col]
                        )
                      }
                      className={`p-1 rounded-lg border cursor-pointer ${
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
                value={sDesc}
                onChange={(e) => setSDesc(e.target.value)}
                className="w-full px-3 py-2 rounded-xl bg-slate-900 border border-slate-700 text-white"
              />
            </div>
            <div className="flex justify-end gap-2 pt-2 border-t border-slate-800">
              <button type="button" onClick={() => setSettingsOpen(false)} className="px-4 py-2 rounded-xl bg-slate-800 text-slate-300">
                Annulla
              </button>
              <button type="submit" className="px-4 py-2 rounded-xl bg-indigo-600 text-white font-semibold cursor-pointer">
                Salva
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Import into Existing Deck Modal (with Replace Mode!) */}
      {importOpen && (
        <div className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-4">
          <form onSubmit={handleImportIntoDeck} className="vault-panel max-w-xl w-full rounded-2xl p-5 space-y-4 text-xs">
            <div className="flex items-center justify-between">
              <h3 className="font-display text-lg font-bold text-white">Importa Carte da TXT / CSV</h3>
              <button type="button" onClick={() => setImportOpen(false)} className="text-slate-400 hover:text-white">
                <X className="w-5 h-5" />
              </button>
            </div>
            <input
              type="file"
              accept=".txt,.csv,.dec,.mwdeck"
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (!file) return;
                setImportFilename(file.name);
                const r = new FileReader();
                r.onload = () => setImportText(String(r.result || ''));
                r.readAsText(file);
              }}
              className="block w-full text-slate-300 file:mr-3 file:py-1.5 file:px-3 file:rounded-lg file:border-0 file:bg-indigo-600/25 file:text-indigo-200"
            />
            <textarea
              rows={8}
              required
              value={importText}
              onChange={(e) => setImportText(e.target.value)}
              placeholder="1 Sol Ring #Ramp&#10;1 Rhystic Study #Card_Draw"
              className="w-full px-3 py-2 rounded-xl bg-slate-900 border border-slate-700 font-mono text-slate-100"
            />
            <label className="flex items-center gap-2 text-amber-200 cursor-pointer">
              <input
                type="checkbox"
                checked={importReplace}
                onChange={(e) => setImportReplace(e.target.checked)}
                className="accent-amber-500"
              />
              Sostituisci completamente le carte attuali del mazzo
            </label>
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setImportOpen(false)} className="px-4 py-2 rounded-xl bg-slate-800">
                Annulla
              </button>
              <button
                type="submit"
                disabled={importing}
                className="px-4 py-2 rounded-xl bg-indigo-600 text-white font-semibold flex items-center gap-1.5 cursor-pointer"
              >
                {importing && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                {importing ? 'Risoluzione & Salvataggio...' : 'Importa nel Mazzo'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Export / Chat Share Modal */}
      {exportOpen && (
        <div className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="vault-panel max-w-xl w-full rounded-2xl p-5 space-y-4 text-xs">
            <div className="flex items-center justify-between border-b border-slate-800 pb-3">
              <h3 className="font-display text-lg font-bold text-white">Esporta & Condividi Lista</h3>
              <button type="button" onClick={() => setExportOpen(false)} className="text-slate-400 hover:text-white">
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="grid grid-cols-2 gap-1.5 p-1 rounded-xl bg-slate-900 border border-slate-800">
              <button
                type="button"
                onClick={() => setExportMode('txt')}
                className={`py-2 rounded-lg font-semibold cursor-pointer ${
                  exportMode === 'txt' ? 'bg-indigo-600 text-white' : 'text-slate-400'
                }`}
              >
                📄 Standard (.TXT / Moxfield)
              </button>
              <button
                type="button"
                onClick={() => setExportMode('chat')}
                className={`py-2 rounded-lg font-semibold flex items-center justify-center gap-1 cursor-pointer ${
                  exportMode === 'chat' ? 'bg-emerald-600 text-white' : 'text-slate-400'
                }`}
              >
                <MessageSquare className="w-3.5 h-3.5" /> WhatsApp / Telegram
              </button>
            </div>

            <textarea
              readOnly
              rows={12}
              value={exportPreviewText}
              className="w-full p-3 rounded-xl bg-slate-900 border border-slate-700 font-mono text-slate-200"
            />

            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() =>
                  downloadTextFile(`${deck.name.replace(/\s+/g, '_')}.txt`, exportPreviewText)
                }
                className="px-3.5 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 font-semibold flex items-center gap-1 cursor-pointer"
              >
                <Download className="w-3.5 h-3.5" /> Scarica .TXT
              </button>
              <button
                type="button"
                onClick={async () => {
                  await navigator.clipboard.writeText(exportPreviewText).catch(() => {});
                  addToast('Testo copiato negli appunti!', 'success');
                }}
                className="px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white font-semibold flex items-center gap-1 cursor-pointer"
              >
                <Copy className="w-3.5 h-3.5" /> Copia
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Proxy A4 Modal (with Scope, Exclude Basics, Page Count, Standalone HTML Export!) */}
      {proxyOpen && (
        <div className="fixed inset-0 z-50 bg-black/90 overflow-y-auto p-4">
          <div className="max-w-4xl mx-auto space-y-4">
            <div className="vault-panel rounded-2xl p-4 space-y-3 no-print">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 className="font-display text-base font-bold text-white">
                    🖨️ Generatore Proxy A4 (63×88mm)
                  </h3>
                  <div className="text-[11px] text-slate-400">
                    {proxyCards.length} carte • {Math.max(1, Math.ceil(proxyCards.length / 9))} fogli A4 (9 carte/foglio)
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
                    className="px-3.5 py-2 rounded-xl bg-indigo-600 text-white font-semibold cursor-pointer"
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
                  value={proxyScope}
                  onChange={(e) => setProxyScope(e.target.value as typeof proxyScope)}
                  className="px-3 py-1.5 rounded-xl bg-slate-900 border border-slate-700 text-white"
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
                    className="accent-indigo-500"
                  />
                  Includi terre base
                </label>
              </div>
            </div>

            <div className="proxy-grid-print grid grid-cols-3 gap-2 bg-white p-4 rounded-xl">
              {proxyCards.map((c, idx) => (
                <img
                  key={`${c.name}_${idx}`}
                  src={getCardImageUrl(c)}
                  alt={c.name}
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
        </div>
      )}

      {/* Dynamic Hypergeometric Info Modal */}
      {hyperInfoOpen && (
        <div className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="vault-panel max-w-lg w-full rounded-2xl p-5 space-y-3 text-xs">
            <div className="flex items-center justify-between">
              <h3 className="font-display text-base font-bold text-white">Distribuzione Ipergeometrica</h3>
              <button type="button" onClick={() => setHyperInfoOpen(false)} className="text-slate-400 hover:text-white">
                <X className="w-5 h-5" />
              </button>
            </div>
            <p className="text-slate-300 leading-relaxed">
              Calcola la probabilità esatta di pescare <strong>almeno 1 carta</strong> del Gruppo Custom senza reinserimento nel tuo mazzo attuale di <strong>N = {report.totalDeckCards}</strong> carte nel Mainboard:
            </p>
            <ul className="text-slate-300 space-y-1 list-disc pl-5">
              <li><strong>Singola Pescata (1)</strong>: quota esatta K / {report.totalDeckCards}.</li>
              <li><strong>Mano Iniziale (7)</strong>: n = 7 carte iniziali.</li>
              <li><strong>Turno 3 / 5 / 8</strong>: rispettivamente 10, 12 e 15 carte viste.</li>
            </ul>
            <p className="text-[11px] text-slate-400">
              Le carte assegnate a più Gruppi Custom contribuiscono a ciascuno dei gruppi di appartenenza.
            </p>
          </div>
        </div>
      )}

      <ConfirmModal
        open={Boolean(confirmState)}
        title={confirmState?.title || ''}
        message={confirmState?.message || ''}
        confirmLabel="Conferma"
        onConfirm={() => confirmState?.onConfirm()}
        onCancel={() => setConfirmState(null)}
      />
    </div>
  );
};

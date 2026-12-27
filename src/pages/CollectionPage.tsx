import React, { Suspense, lazy, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import {
  Search,
  LayoutGrid,
  List,
  BookOpen,
  Plus,
  Trash2,
  CheckSquare,
  ChevronLeft,
  ChevronRight,
  Copy,
  X,
  Package,
  Scale,
  Edit3,
  ArrowLeft,
  RotateCcw,
  ExternalLink,
  Sparkles,
  Layers,
  Loader2,
  SlidersHorizontal,
  Heart,
  Lock,
  FolderPlus,
  PackageOpen,
} from 'lucide-react';
import { useVaultStore } from '../store/useVaultStore';
import { DEFAULT_UNSORTED_ALBUM_NAME } from '../lib/deckCollectionSync';
import { useDeviceMode, useHorizontalTouchSwipe } from '../lib/useDeviceMode';
import type { Album, CardRecord, DeckCard } from '../types/mtg';
import { getCardLegalityIssues, getMaxAllowedCopiesForCard } from '../lib/analytics';
import {
  CONDITION_OPTIONS,
  RARITY_LABELS,
  buildCardmarketSearchUrl,
  computePriceDelta,
  formatEur,
  generateId,
  getCardColorCategory,
  getCardImageUrl,
  getFallbackCardSvg,
  getPrimaryCardTypeLabel,
  handleCardImgError,
  isLandCard,
  isNonEnglishVintagePricingMismatch,
  mapScryfallLangToCardLanguage,
  normalizeCardName,
  normalizeSearchText,
  resolveColorHex,
  sanitizeDomainHttpsUrl,
} from '../lib/mtgUtils';
import {
  extractScryfallImage,
  extractScryfallPriceEur,
  isAbortError,
  normalizeCollectorNumberForLookup,
  scryfallToCardBase,
  searchCardsByName,
  type ScryfallCard,
} from '../lib/scryfall';
const CardDetailModal = lazy(() =>
  import('../components/CardDetailModal').then((m) => ({ default: m.CardDetailModal }))
);
const CardAddModal = lazy(() =>
  import('../components/CardAddModal').then((m) => ({ default: m.CardAddModal }))
);
const SetTrackerModal = lazy(() =>
  import('../components/SetTrackerModal').then((m) => ({ default: m.SetTrackerModal }))
);
const DuplicatesModal = lazy(() =>
  import('../components/DuplicatesModal').then((m) => ({ default: m.DuplicatesModal }))
);
import { AlbumModal } from '../components/AlbumModal';
import { DeckDisassembleModal } from '../components/DeckDisassembleModal';
import { ConfirmModal } from '../components/ConfirmModal';
import { ManaCost, ManaPip } from '../components/ManaSymbol';
import {
  flattenFolderTreeOptions,
  getDirectChildren,
  getFolderBreadcrumbs,
  getFolderPathLabel,
  getSubtreeIds,
} from '../lib/folderTree';

type ViewMode = 'grid' | 'table' | 'binder';
const RARITY_RANK: Record<string, number> = {
  mythic: 4,
  special: 4,
  bonus: 4,
  rare: 3,
  uncommon: 2,
  common: 1,
};

interface NormalizedCardHaystack {
  primary: string;
  primaryWords: string[];
  secondary: string;
  secondaryWords: string[];
  hasSecondary: boolean;
}
const cardHaystackCache = new WeakMap<CardRecord, NormalizedCardHaystack>();

function getCardSearchHaystack(c: CardRecord): NormalizedCardHaystack {
  const hit = cardHaystackCache.get(c);
  if (hit) return hit;
  const primary = normalizeSearchText(
    `${c.name} ${c.printedName || ''} ${c.setCode} ${c.setName || ''} ${c.collectorNumber || ''} ${c.typeLine || ''}`
  );
  const hasSecondary = Boolean(c.oracleText || c.notes || (c.tags && c.tags.length));
  const secondary = hasSecondary
    ? normalizeSearchText(`${c.oracleText || ''} ${c.notes || ''} ${(c.tags || []).join(' ')}`)
    : '';
  const entry: NormalizedCardHaystack = {
    primary,
    primaryWords: primary ? primary.split(' ') : [],
    secondary,
    secondaryWords: secondary ? secondary.split(' ') : [],
    hasSecondary,
  };
  cardHaystackCache.set(c, entry);
  return entry;
}

function matchesAllTokensWordPrefix(words: string[], tokens: string[]): boolean {
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    let found = false;
    for (let j = 0; j < words.length; j++) {
      if (words[j].startsWith(t)) {
        found = true;
        break;
      }
    }
    if (!found) return false;
  }
  return true;
}
const COLOR_FILTER_LABELS: Record<'W' | 'U' | 'B' | 'R' | 'G' | 'C' | 'M', string> = {
  W: 'Bianco',
  U: 'Blu',
  B: 'Nero',
  R: 'Rosso',
  G: 'Verde',
  C: 'Incolore',
  M: 'Multicolore',
};

function getDeckCardMatchKey(card: { name: string; layout?: string }): string {
  const full = normalizeCardName(card.name);
  if (
    full.includes('//') &&
    card.layout !== 'split' &&
    card.layout !== 'room' &&
    card.layout !== 'aftermath'
  ) {
    return full.split('//')[0].trim() || full;
  }
  return full;
}

export const CollectionPage: React.FC = () => {
  const [searchParams, setSearchParams] = useSearchParams();
  const collection = useVaultStore((s) => s.collection);
  const albums = useVaultStore((s) => s.meta.albums);
  const wishlists = useVaultStore((s) => s.meta.wishlists);
  const metaHydrated = useVaultStore((s) => s.metaHydrated);
  const decks = useVaultStore((s) => s.decks);
  const priceSettings = useVaultStore((s) => s.meta.priceSettings);
  const addCard = useVaultStore((s) => s.addCard);
  const updateCard = useVaultStore((s) => s.updateCard);
  const deleteCards = useVaultStore((s) => s.deleteCards);
  const moveCardsToAlbum = useVaultStore((s) => s.moveCardsToAlbum);
  const addCardsToWishlistBulk = useVaultStore((s) => s.addCardsToWishlistBulk);
  const clearAlbumCards = useVaultStore((s) => s.clearAlbumCards);
  const deleteAlbum = useVaultStore((s) => s.deleteAlbum);
  const saveDeck = useVaultStore((s) => s.saveDeck);
  const addToast = useVaultStore((s) => s.addToast);

  const [activeAlbum, setActiveAlbum] = useState<string>(searchParams.get('album') || 'ALL');
  const [viewMode, setViewMode] = useState<ViewMode>(
    searchParams.get('view') === 'binder' ? 'binder' : 'grid'
  );
  const [search, setSearch] = useState('');
  const deferredSearch = useDeferredValue(search);
  const [colorFilter, setColorFilter] = useState<string[]>([]);
  const [setFilter, setSetFilter] = useState('ALL');
  const [priceRange, setPriceRange] = useState('ALL');
  const [tagFilter, setTagFilter] = useState('ALL');
  const [condFilter, setCondFilter] = useState('ALL');
  const [rarityFilter, setRarityFilter] = useState('ALL');
  const [typeFilter, setTypeFilter] = useState('ALL');
  const [foilOnly, setFoilOnly] = useState(false);
  const [sortBy, setSortBy] = useState<
    'price_desc' | 'price_asc' | 'delta_desc' | 'name_asc' | 'cmc_asc' | 'rarity_desc' | 'qty_desc' | 'added_desc'
  >('price_desc');
  const [pageSize, setPageSize] = useState(60);

  // Bulk
  const [selectMode, setSelectMode] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [bulkDeckId, setBulkDeckId] = useState('');
  const [bulkWishlistId, setBulkWishlistId] = useState('');
  const [bulkBusy, setBulkBusy] = useState(false);
  const [addingUnownedKeys, setAddingUnownedKeys] = useState<Set<string>>(() => new Set());
  const [busyQtyCardIds, setBusyQtyCardIds] = useState<Set<string>>(() => new Set());

  // Modals
  const [inspectCardId, setInspectCardId] = useState<string | null>(null);
  const inspectCard = useMemo(
    () => (inspectCardId ? collection.find((c) => c.id === inspectCardId) || null : null),
    [inspectCardId, collection]
  );
  const [addOpen, setAddOpen] = useState(false);
  const [addPrefillQuery, setAddPrefillQuery] = useState('');
  const [addPrefillCard, setAddPrefillCard] = useState<ScryfallCard | null>(null);
  const [setTrackerOpen, setSetTrackerOpen] = useState(false);
  const [duplicatesOpen, setDuplicatesOpen] = useState(false);
  const [albumModalOpen, setAlbumModalOpen] = useState(false);
  const [editingAlbum, setEditingAlbum] = useState<Album | null>(null);
  const [newAlbumDefaultParentId, setNewAlbumDefaultParentId] = useState<string>('');
  const [includeSubfolders, setIncludeSubfolders] = useState<boolean>(true);
  const [disassembleTargetAlbum, setDisassembleTargetAlbum] = useState<Album | null>(null);
  const [confirmState, setConfirmState] = useState<{
    title: string;
    message: string;
    onConfirm: () => void;
  } | null>(null);

  // Binder
  const [binderPage, setBinderPage] = useState(0);
  const [binderPageInput, setBinderPageInput] = useState('1');
  const [mobileFiltersOpen, setMobileFiltersOpen] = useState(false);
  const { isPhone, isMobileOrTablet, isTouchDevice } = useDeviceMode();

  // Inline Scryfall Catalog (explicit user-triggered search only)
  const [catalogQuery, setCatalogQuery] = useState('');
  const [catalogResults, setCatalogResults] = useState<ScryfallCard[]>([]);
  const [loadingUnowned, setLoadingUnowned] = useState(false);
  const [catalogError, setCatalogError] = useState<string | null>(null);
  const [unownedTargetAlbum, setUnownedTargetAlbum] = useState(albums[0]?.id || 'album_main');
  const mountedRef = useRef(true);
  const catalogAbortRef = useRef<AbortController | null>(null);
  const catalogReqIdRef = useRef(0);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      catalogAbortRef.current?.abort();
    };
  }, []);

  useEffect(() => {
    const a = searchParams.get('album');
    const v = searchParams.get('view');
    setActiveAlbum(a || 'ALL');
    setViewMode(v === 'binder' || v === 'table' || v === 'grid' ? v : 'grid');
  }, [searchParams]);

  const handleChangeViewMode = (mode: ViewMode) => {
    setViewMode(mode);
    const next = new URLSearchParams(searchParams);
    if (mode === 'grid') next.delete('view');
    else next.set('view', mode);
    setSearchParams(next, { replace: true });
  };

  const updateAlbumParam = (albumId: string | null, replace = false) => {
    const next = new URLSearchParams(searchParams);
    if (!albumId || albumId === 'ALL') next.delete('album');
    else next.set('album', albumId);
    setSearchParams(next, { replace });
  };

  useEffect(() => {
    if (metaHydrated && activeAlbum !== 'ALL' && !albums.some((x) => x.id === activeAlbum)) {
      setActiveAlbum('ALL');
      if (searchParams.has('album')) {
        const next = new URLSearchParams(searchParams);
        next.delete('album');
        setSearchParams(next, { replace: true });
      }
    }
  }, [metaHydrated, activeAlbum, albums, searchParams, setSearchParams]);

  useEffect(() => {
    if (bulkDeckId && !decks.some((d) => d.id === bulkDeckId)) {
      setBulkDeckId('');
    }
  }, [bulkDeckId, decks]);

  useEffect(() => {
    setSelectedIds(new Set());
  }, [activeAlbum]);

  useEffect(() => {
    if (activeAlbum !== 'ALL') {
      setUnownedTargetAlbum(activeAlbum);
    }
  }, [activeAlbum]);

  useEffect(() => {
    if (albums[0] && !albums.some((a) => a.id === unownedTargetAlbum)) {
      setUnownedTargetAlbum(activeAlbum !== 'ALL' ? activeAlbum : albums[0].id);
    }
  }, [albums, activeAlbum, unownedTargetAlbum]);

  const albumStatsById = useMemo(() => {
    const map = new Map<string, { unique: number; copies: number; val: number; previews: CardRecord[] }>();
    for (const c of collection) {
      let bucket = map.get(c.albumId);
      if (!bucket) {
        bucket = { unique: 0, copies: 0, val: 0, previews: [] };
        map.set(c.albumId, bucket);
      }
      bucket.unique += 1;
      bucket.copies += c.qty || 1;
      bucket.val += (c.priceEur || 0) * (c.qty || 1);
      // Maintain top-3 highest-priced previews without sorting the full array
      const p = c.priceEur || 0;
      if (bucket.previews.length < 3) {
        bucket.previews.push(c);
        bucket.previews.sort((x, y) => (y.priceEur || 0) - (x.priceEur || 0));
      } else if (p > (bucket.previews[2].priceEur || 0)) {
        bucket.previews[2] = c;
        bucket.previews.sort((x, y) => (y.priceEur || 0) - (x.priceEur || 0));
      }
    }
    return map;
  }, [collection]);

  const albumTreeOptions = useMemo(() => flattenFolderTreeOptions(albums), [albums]);

  const rootAlbums = useMemo(() => getDirectChildren(albums, null), [albums]);

  const activeAlbumChildren = useMemo(
    () => (activeAlbum !== 'ALL' ? getDirectChildren(albums, activeAlbum) : []),
    [albums, activeAlbum]
  );

  const activeAlbumBreadcrumbs = useMemo(
    () => (activeAlbum !== 'ALL' ? getFolderBreadcrumbs(albums, activeAlbum) : []),
    [albums, activeAlbum]
  );

  const activeAlbumSubtreeIds = useMemo(
    () => (activeAlbum !== 'ALL' ? getSubtreeIds(albums, activeAlbum) : null),
    [albums, activeAlbum]
  );

  const deckByLinkedAlbumId = useMemo(() => {
    const m = new Map<string, (typeof decks)[number]>();
    for (const d of decks) {
      if (d.linkedAlbumId && !m.has(d.linkedAlbumId)) m.set(d.linkedAlbumId, d);
    }
    return m;
  }, [decks]);

  const albumTreeStatsById = useMemo(() => {
    const map = new Map<
      string,
      { unique: number; copies: number; val: number; previews: CardRecord[]; subCount: number }
    >();
    for (const a of albums) {
      const subtree = getSubtreeIds(albums, a.id);
      let unique = 0;
      let copies = 0;
      let val = 0;
      const previews: CardRecord[] = [];
      for (const id of subtree) {
        const b = albumStatsById.get(id);
        if (!b) continue;
        unique += b.unique;
        copies += b.copies;
        val += b.val;
        for (const p of b.previews) {
          previews.push(p);
        }
      }
      previews.sort((x, y) => (y.priceEur || 0) - (x.priceEur || 0));
      map.set(a.id, {
        unique,
        copies,
        val,
        previews: previews.slice(0, 3),
        subCount: Math.max(0, subtree.size - 1),
      });
    }
    return map;
  }, [albums, albumStatsById]);

  const albumNameById = useMemo(
    () => new Map(albums.map((a) => [a.id, getFolderPathLabel(albums, a.id) || a.name])),
    [albums]
  );

  // Detailed map of card -> decks (with zones, qty, and printings so exact-version vs other-version is clear)
  const deckUsageByCardName = useMemo(() => {
    interface DeckCardUsageEntry {
      deckId: string;
      deckName: string;
      qty: number;
      zones: string[];
      printings: Array<{
        scryfallId?: string;
        setCode: string;
        collectorNumber?: string;
        foil: boolean;
      }>;
    }
    const map = new Map<string, DeckCardUsageEntry[]>();
    const pushEntry = (
      key: string,
      deckId: string,
      deckName: string,
      zoneLabel: string,
      dc: DeckCard
    ) => {
      if (!key) return;
      let list = map.get(key);
      if (!list) {
        list = [];
        map.set(key, list);
      }
      let existing = list.find((e) => e.deckId === deckId);
      if (!existing) {
        existing = { deckId, deckName, qty: 0, zones: [], printings: [] };
        list.push(existing);
      }
      existing.qty += dc.qty || 1;
      if (!existing.zones.includes(zoneLabel)) existing.zones.push(zoneLabel);
      existing.printings.push({
        scryfallId: dc.scryfallId,
        setCode: (dc.setCode || '').toUpperCase(),
        collectorNumber: dc.collectorNumber,
        foil: Boolean(dc.foil),
      });
    };

    for (const d of decks) {
      const slots: Array<{ zone: string; card: DeckCard }> = [];
      if (d.commander) slots.push({ zone: 'CMD', card: d.commander });
      if (d.partnerCommander) slots.push({ zone: 'Partner', card: d.partnerCommander });
      for (const dc of d.mainboard) slots.push({ zone: 'Main', card: dc });
      for (const dc of d.sideboard) slots.push({ zone: 'Side', card: dc });
      for (const dc of d.maybeboard) slots.push({ zone: 'Maybe', card: dc });

      for (const { zone, card: dc } of slots) {
        const k = normalizeCardName(dc.name);
        pushEntry(k, d.id, d.name, zone, dc);
        if (k.includes('//')) {
          const front = k.split('//')[0].trim();
          if (front && front !== k) pushEntry(front, d.id, d.name, zone, dc);
        }
      }
    }
    return map;
  }, [decks]);

  const getDeckUsagesForCard = (card: CardRecord) => {
    const k = normalizeCardName(card.name);
    const front = k.includes('//') ? k.split('//')[0].trim() : '';
    const entries =
      deckUsageByCardName.get(k) || (front ? deckUsageByCardName.get(front) : undefined) || [];
    const cardSet = (card.setCode || '').toUpperCase();
    const cardCn = normalizeCollectorNumberForLookup(
      (card.collectorNumber || '').trim().toLowerCase().replace(/[★☆†‡]+$/g, '')
    );
    return entries.map((e) => {
      const sameVersion = e.printings.some((p) => {
        if (Boolean(card.foil) !== Boolean(p.foil)) return false;
        if (card.scryfallId && p.scryfallId && card.scryfallId === p.scryfallId) {
          return true;
        }
        if (cardSet && p.setCode === cardSet) {
          const pCn = normalizeCollectorNumberForLookup(
            (p.collectorNumber || '').trim().toLowerCase().replace(/[★☆†‡]+$/g, '')
          );
          if (!cardCn || !pCn) return true;
          return pCn === cardCn;
        }
        return false;
      });
      const deckVersions = Array.from(
        new Set(
          e.printings.map(
            (p) => `${p.setCode || '?'}${p.collectorNumber ? ` #${p.collectorNumber}` : ''}${p.foil ? ' ✨' : ''}`
          )
        )
      ).join(', ');
      return {
        ...e,
        sameVersion,
        deckVersions,
      };
    });
  };

  const getCardmarketHref = (c: CardRecord) => {
    if (isNonEnglishVintagePricingMismatch(c.setCode, c.language)) {
      return buildCardmarketSearchUrl(c.name, c.setName, c.layout, c.language, c.setCode);
    }
    return (
      sanitizeDomainHttpsUrl(c.cardmarketUrl, ['cardmarket.com']) ||
      buildCardmarketSearchUrl(c.name, c.setName, c.layout, c.language, c.setCode)
    );
  };
  const ownedQtyByName = useMemo(() => {
    const m = new Map<string, number>();
    for (const c of collection) {
      const qty = c.qty || 1;
      const k = normalizeCardName(c.name);
      m.set(k, (m.get(k) || 0) + qty);
      if (k.includes('//')) {
        const front = k.split('//')[0].trim();
        if (front && front !== k) m.set(front, (m.get(front) || 0) + qty);
      }
    }
    return m;
  }, [collection]);

  // Dynamic filter options (Sets & Tags)
  const { setOptions, tagOptions } = useMemo(() => {
    const sets = new Map<string, { code: string; name: string; qty: number }>();
    const tags = new Map<string, number>();
    for (const c of collection) {
      const code = (c.setCode || '???').toUpperCase();
      if (!sets.has(code)) sets.set(code, { code, name: c.setName || code, qty: 0 });
      sets.get(code)!.qty += c.qty || 1;
      for (const t of c.tags || []) {
        tags.set(t, (tags.get(t) || 0) + 1);
      }
    }
    return {
      setOptions: Array.from(sets.values()).sort((a, b) => b.qty - a.qty),
      tagOptions: Array.from(tags.entries()).sort((a, b) => b[1] - a[1]),
    };
  }, [collection]);

  useEffect(() => {
    if (setFilter !== 'ALL' && !setOptions.some((s) => s.code === setFilter)) {
      setSetFilter('ALL');
    }
  }, [setFilter, setOptions]);

  useEffect(() => {
    if (tagFilter !== 'ALL' && !tagOptions.some(([t]) => t === tagFilter)) {
      setTagFilter('ALL');
    }
  }, [tagFilter, tagOptions]);

  // Clear explicit Scryfall catalog state when local query is cleared or < 2 chars
  useEffect(() => {
    if (search.trim().length < 2) {
      catalogAbortRef.current?.abort();
      catalogReqIdRef.current++;
      setCatalogQuery('');
      setCatalogResults([]);
      setCatalogError(null);
      setLoadingUnowned(false);
    }
  }, [search]);

  const handleSearchScryfallCatalog = async () => {
    const q = search.trim();
    if (q.length < 2) return;
    catalogAbortRef.current?.abort();
    const controller = new AbortController();
    catalogAbortRef.current = controller;
    const reqId = ++catalogReqIdRef.current;
    setCatalogQuery(q);
    setLoadingUnowned(true);
    setCatalogError(null);
    try {
      const list = await searchCardsByName(q, {
        extraFilter: 'game:paper',
        limit: 15,
        includeMultilingual: true,
        signal: controller.signal,
      });
      if (!mountedRef.current || reqId !== catalogReqIdRef.current) return;
      setCatalogResults(list);
    } catch (err) {
      if (!mountedRef.current || reqId !== catalogReqIdRef.current || isAbortError(err)) return;
      setCatalogResults([]);
      setCatalogError((err as Error).message || 'Errore nella ricerca su Scryfall');
    } finally {
      if (mountedRef.current && reqId === catalogReqIdRef.current) {
        setLoadingUnowned(false);
      }
    }
  };

  const unownedResults = useMemo(() => catalogResults.slice(0, 15), [catalogResults]);

  const filtered = useMemo(() => {
    const rawSearchTrim = deferredSearch.trim();
    const normQ = normalizeSearchText(deferredSearch);
    const qTokens = normQ ? normQ.split(' ').filter(Boolean) : [];
    const hasMultiTokens = qTokens.length > 1;
    const rawLowFallback = !normQ && rawSearchTrim ? rawSearchTrim.toLowerCase() : '';
    return collection
      .filter((c) => {
        if (activeAlbum !== 'ALL') {
          if (includeSubfolders && activeAlbumSubtreeIds) {
            if (!activeAlbumSubtreeIds.has(c.albumId)) return false;
          } else if (c.albumId !== activeAlbum) {
            return false;
          }
        }
        if (rawLowFallback) {
          // Punctuation-only query (e.g. "//"): match literal name/type instead of returning entire collection
          const rawHay = `${c.name} ${c.printedName || ''} ${c.typeLine || ''} ${c.collectorNumber || ''}`.toLowerCase();
          if (!rawHay.includes(rawLowFallback)) return false;
        } else if (normQ) {
          const hay = getCardSearchHaystack(c);
          // Match exact phrase OR word-prefix tokens so "The One Ring" never falsely matches "Theater of Horrors"
          const matchedPrimary =
            hay.primary.includes(normQ) ||
            (hasMultiTokens && matchesAllTokensWordPrefix(hay.primaryWords, qTokens));
          if (!matchedPrimary) {
            if (!hay.hasSecondary) return false;
            const matchedSecondary = hay.secondary.includes(normQ) ||
              (hasMultiTokens &&
                matchesAllTokensWordPrefix([...hay.primaryWords, ...hay.secondaryWords], qTokens));
            if (!matchedSecondary) return false;
          }
        }
        if (colorFilter.length) {
          const cat = getCardColorCategory(c);
          const cardCols = c.colors || [];
          const matchesColor = colorFilter.some((cf) => {
            if (cf === 'M') return cat === 'M';
            if (cf === 'C') return cat === 'C' && !isLandCard(c.typeLine);
            return cardCols.includes(cf);
          });
          if (!matchesColor) return false;
        }
        if (setFilter !== 'ALL' && (c.setCode || '').toUpperCase() !== setFilter) return false;
        if (tagFilter !== 'ALL' && !(c.tags || []).includes(tagFilter)) return false;
        if (condFilter !== 'ALL' && c.condition !== condFilter) return false;
        if (rarityFilter !== 'ALL' && (c.rarity || '').toLowerCase() !== rarityFilter) return false;
        if (typeFilter !== 'ALL' && getPrimaryCardTypeLabel(c.typeLine) !== typeFilter) return false;
        if (foilOnly && !c.foil) return false;
        if (priceRange !== 'ALL') {
          const p = c.priceEur || 0;
          if (priceRange === 'bulk' && p >= 1) return false;
          if (priceRange === '1-5' && (p < 1 || p > 5)) return false;
          if (priceRange === '5-20' && (p <= 5 || p > 20)) return false;
          if (priceRange === '20-50' && (p <= 20 || p > 50)) return false;
          if (priceRange === '50+' && p <= 50) return false;
        }
        return true;
      })
      .sort((a, b) => {
        switch (sortBy) {
          case 'price_desc':
            return (b.priceEur || 0) - (a.priceEur || 0);
          case 'price_asc':
            return (a.priceEur || 0) - (b.priceEur || 0);
          case 'delta_desc': {
            const da = computePriceDelta(a.priceEur, a.initialPrice, a.qty).diff;
            const db = computePriceDelta(b.priceEur, b.initialPrice, b.qty).diff;
            return db - da;
          }
          case 'name_asc':
            return a.name.localeCompare(b.name);
          case 'cmc_asc':
            return (a.cmc || 0) - (b.cmc || 0) || a.name.localeCompare(b.name);
          case 'rarity_desc':
            return (RARITY_RANK[(b.rarity || '').toLowerCase()] || 0) - (RARITY_RANK[(a.rarity || '').toLowerCase()] || 0);
          case 'qty_desc':
            return (b.qty || 1) - (a.qty || 1);
          default:
            return (b.addedAt || 0) - (a.addedAt || 0);
        }
      });
  }, [
    collection,
    activeAlbum,
    includeSubfolders,
    activeAlbumSubtreeIds,
    deferredSearch,
    colorFilter,
    setFilter,
    priceRange,
    tagFilter,
    condFilter,
    rarityFilter,
    typeFilter,
    foilOnly,
    sortBy,
  ]);

  const paginated = useMemo(() => filtered.slice(0, pageSize), [filtered, pageSize]);
  const totalFilteredValue = useMemo(
    () => filtered.reduce((s, c) => s + (c.priceEur || 0) * (c.qty || 1), 0),
    [filtered]
  );
  const totalFilteredCopies = useMemo(
    () => filtered.reduce((s, c) => s + (c.qty || 1), 0),
    [filtered]
  );

  // Digital Binder 3x3
  const binderTotalPages = Math.max(1, Math.ceil(filtered.length / 9));
  const safeBinderPage = Math.min(binderPage, binderTotalPages - 1);
  const binderCards = filtered.slice(safeBinderPage * 9, safeBinderPage * 9 + 9);
  const binderPageValue = binderCards.reduce((s, c) => s + (c.priceEur || 0) * (c.qty || 1), 0);

  useEffect(() => {
    setBinderPageInput(String(safeBinderPage + 1));
  }, [safeBinderPage]);

  useEffect(() => {
    setBinderPage(0);
    setPageSize(60);
  }, [
    deferredSearch,
    activeAlbum,
    includeSubfolders,
    colorFilter,
    setFilter,
    priceRange,
    tagFilter,
    condFilter,
    rarityFilter,
    typeFilter,
    foilOnly,
    sortBy,
  ]);

  useEffect(() => {
    setSelectedIds((prev) => {
      if (prev.size === 0) return prev;
      const visibleIds = new Set(filtered.map((c) => c.id));
      let needsPrune = false;
      for (const id of prev) {
        if (!visibleIds.has(id)) {
          needsPrune = true;
          break;
        }
      }
      if (!needsPrune) return prev;
      const next = new Set<string>();
      for (const id of prev) {
        if (visibleIds.has(id)) next.add(id);
      }
      return next;
    });
  }, [filtered]);

  useEffect(() => {
    if (viewMode !== 'binder') return;
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      if (inspectCard || addOpen || setTrackerOpen || duplicatesOpen || albumModalOpen || confirmState) return;
      if (document.querySelector('dialog[open], [role="dialog"], [role="alertdialog"]')) return;
      if (e.key === 'ArrowRight') setBinderPage((p) => Math.min(binderTotalPages - 1, Math.min(p, binderTotalPages - 1) + 1));
      if (e.key === 'ArrowLeft') setBinderPage((p) => Math.max(0, Math.min(p, binderTotalPages - 1) - 1));
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [viewMode, binderTotalPages, inspectCard, addOpen, setTrackerOpen, duplicatesOpen, albumModalOpen, confirmState]);

  const activeAlbumObj = albums.find((a) => a.id === activeAlbum) || null;
  const activeDropdownFilterCount =
    (setFilter !== 'ALL' ? 1 : 0) +
    (priceRange !== 'ALL' ? 1 : 0) +
    (tagFilter !== 'ALL' ? 1 : 0) +
    (typeFilter !== 'ALL' ? 1 : 0) +
    (rarityFilter !== 'ALL' ? 1 : 0) +
    (condFilter !== 'ALL' ? 1 : 0);

  const binderSwipeHandlers = useHorizontalTouchSwipe({
    enabled: viewMode === 'binder' && isMobileOrTablet,
    onSwipeLeft: () =>
      setBinderPage((p) => Math.min(binderTotalPages - 1, Math.min(p, binderTotalPages - 1) + 1)),
    onSwipeRight: () =>
      setBinderPage((p) => Math.max(0, Math.min(p, binderTotalPages - 1) - 1)),
  });

  const toggleSelect = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const resetFilters = () => {
    catalogAbortRef.current?.abort();
    catalogReqIdRef.current++;
    setSearch('');
    setCatalogQuery('');
    setCatalogResults([]);
    setCatalogError(null);
    setLoadingUnowned(false);
    setColorFilter([]);
    setSetFilter('ALL');
    setPriceRange('ALL');
    setTagFilter('ALL');
    setCondFilter('ALL');
    setRarityFilter('ALL');
    setTypeFilter('ALL');
    setFoilOnly(false);
    setBinderPage(0);
    setPageSize(60);
  };

  const handleBulkAddToDeck = async () => {
    if (bulkBusy) return;
    const targetId = bulkDeckId || decks[0]?.id;
    if (!targetId || !selectedIds.size) return;
    const targetDeck = useVaultStore.getState().decks.find((d) => d.id === targetId);
    if (!targetDeck) return;
    const chosen = collection.filter((c) => selectedIds.has(c.id));
    if (!chosen.length) return;

    const nextMain = [...targetDeck.mainboard];
    const cmdKeys = new Set<string>();
    const activeCopyCounts = new Map<string, number>();

    const addZoneCopies = (card: DeckCard, isCmd: boolean) => {
      const k = getDeckCardMatchKey(card);
      const q = Math.max(1, card.qty || 1);
      activeCopyCounts.set(k, (activeCopyCounts.get(k) || 0) + q);
      if (isCmd) cmdKeys.add(k);
    };

    if (targetDeck.commander) addZoneCopies(targetDeck.commander, true);
    if (targetDeck.partnerCommander) addZoneCopies(targetDeck.partnerCommander, true);
    for (const c of targetDeck.mainboard) addZoneCopies(c, false);
    for (const c of targetDeck.sideboard || []) addZoneCopies(c, false);

    let addedCount = 0;
    let skippedCommander = 0;
    let skippedCopyLimit = 0;
    let bannedCount = 0;
    let notLegalCount = 0;
    let colorViolationCount = 0;

    for (const c of chosen) {
      const candidate: DeckCard = {
        id: generateId('dc'),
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
        layout: c.layout,
        image: c.image,
        imageBack: c.imageBack,
        priceEur: c.priceEur,
        qty: 1,
        foil: c.foil,
        legalities: c.legalities,
        cardmarketUrl: c.cardmarketUrl,
        edhrecUrl: c.edhrecUrl,
      };
      const key = getDeckCardMatchKey(candidate);
      if (cmdKeys.has(key)) {
        skippedCommander++;
        continue;
      }
      const currentCopies = activeCopyCounts.get(key) || 0;
      const maxAllowed = getMaxAllowedCopiesForCard(candidate, targetDeck.format);
      if (currentCopies + 1 > maxAllowed) {
        skippedCopyLimit++;
        continue;
      }

      const issues = getCardLegalityIssues(
        { ...candidate, qty: currentCopies + 1 },
        targetDeck,
        { isCommanderSlot: false }
      );
      if (issues.banned) bannedCount++;
      else if (issues.notLegal) notLegalCount++;
      if (issues.colorViolation) colorViolationCount++;

      const idx = nextMain.findIndex((x) => getDeckCardMatchKey(x) === key);
      if (idx >= 0) {
        nextMain[idx] = { ...nextMain[idx], qty: Math.min(999, (nextMain[idx].qty || 1) + 1) };
      } else {
        nextMain.push(candidate);
      }
      activeCopyCounts.set(key, currentCopies + 1);
      addedCount++;
    }

    if (addedCount === 0) {
      if (skippedCopyLimit > 0) {
        addToast(
          `Nessuna carta aggiunta: limite copie raggiunto in "${targetDeck.name}" (${targetDeck.format}).`,
          'warning'
        );
      } else {
        addToast('Le carte selezionate sono già Comandanti in questo mazzo.', 'warning');
      }
      return;
    }

    setBulkBusy(true);
    try {
      await saveDeck({ ...targetDeck, mainboard: nextMain });
      setSelectedIds(new Set());
      const warnParts: string[] = [];
      if (skippedCopyLimit > 0) {
        warnParts.push(`${skippedCopyLimit} saltate per limite copie (${targetDeck.format})`);
      }
      if (skippedCommander > 0) {
        warnParts.push(`${skippedCommander} già Comandante`);
      }
      if (bannedCount > 0) {
        warnParts.push(`${bannedCount} bandite`);
      }
      if (notLegalCount > 0) {
        warnParts.push(`${notLegalCount} non legali`);
      }
      if (colorViolationCount > 0) {
        warnParts.push(`${colorViolationCount} fuori identità colore`);
      }
      if (warnParts.length > 0) {
        addToast(
          `${addedCount} carte aggiunte a "${targetDeck.name}" — Attenzione: ${warnParts.join(', ')}.`,
          'warning'
        );
      } else {
        addToast(`${addedCount} carte aggiunte al mazzo "${targetDeck.name}"!`, 'success');
      }
    } catch {
      // Error toast already emitted by useVaultStore.saveDeck
    } finally {
      setBulkBusy(false);
    }
  };

  const handleBulkAddToWishlist = async () => {
    if (bulkBusy || !selectedIds.size) return;
    const targetWlId = bulkWishlistId || wishlists[0]?.id || 'wish_main';
    const targetWlName = wishlists.find((w) => w.id === targetWlId)?.name || 'Wishlist';
    const ids = Array.from(selectedIds);
    setBulkBusy(true);
    try {
      const added = await addCardsToWishlistBulk(ids, targetWlId);
      if (added > 0) {
        addToast(`${added} carte aggiunte alla wishlist "${targetWlName}"!`, 'success');
        setSelectedIds(new Set());
      }
    } catch (err) {
      addToast((err as Error).message || 'Errore aggiunta in Wishlist.', 'error');
    } finally {
      setBulkBusy(false);
    }
  };

  const handleQuickAddUnowned = async (sc: ScryfallCard, isFoil: boolean) => {
    const busyKey = `${sc.id}:${isFoil ? '1' : '0'}`;
    if (addingUnownedKeys.has(busyKey)) return;
    setAddingUnownedKeys((prev) => {
      const next = new Set(prev);
      next.add(busyKey);
      return next;
    });
    try {
      const base = scryfallToCardBase(sc, isFoil, priceSettings);
      await addCard({
        ...base,
        albumId: unownedTargetAlbum || albums[0]?.id || 'album_main',
        condition: 'NM',
        language: mapScryfallLangToCardLanguage(sc.lang),
        qty: 1,
      });
      addToast(`"${sc.name}"${isFoil ? ' (Foil)' : ''} aggiunta alla Collezione!`, 'success');
    } catch {
      // Error toast already emitted by useVaultStore.addCard
    } finally {
      setAddingUnownedKeys((prev) => {
        const next = new Set(prev);
        next.delete(busyKey);
        return next;
      });
    }
  };

  return (
    <div className="space-y-5">
      {/* Header & Collection Tools */}
      <div className="vault-panel rounded-2xl p-4 sm:p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="font-display text-xl sm:text-2xl font-bold text-white">Collezione & Album</h1>
            <p className="text-xs text-slate-400">
              {totalFilteredCopies} carte ({filtered.length} voci) • Valore mostrato:{' '}
              <strong className="text-emerald-300">{formatEur(totalFilteredValue)}</strong>
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2 phone:w-full av-scroll-tabs">
            <button
              type="button"
              onClick={() => setSetTrackerOpen(true)}
              className="px-3 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
            >
              <Package className="w-3.5 h-3.5 text-indigo-300" /> Set Tracker
            </button>
            <button
              type="button"
              onClick={() => setDuplicatesOpen(true)}
              className="px-3 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
            >
              <Copy className="w-3.5 h-3.5 text-amber-300" /> Duplicati
            </button>
            <Link
              to="/stats#trade"
              className="px-3 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 text-xs font-semibold flex items-center gap-1.5"
            >
              <Scale className="w-3.5 h-3.5 text-emerald-300" /> Scambi
            </Link>
            <button
              type="button"
              onClick={() => {
                setEditingAlbum(null);
                setNewAlbumDefaultParentId(activeAlbum !== 'ALL' ? activeAlbum : '');
                setAlbumModalOpen(true);
              }}
              className="px-3 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 text-xs font-semibold cursor-pointer"
            >
              {activeAlbum !== 'ALL' ? '+ Sottocartella' : '+ Nuovo Album'}
            </button>
            <button
              type="button"
              onClick={() => {
                setAddPrefillCard(null);
                setAddPrefillQuery('');
                setAddOpen(true);
              }}
              className="px-3.5 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" /> Aggiungi Carta
            </button>
          </div>
        </div>

        {/* Visual Albums Shelf (when viewing ALL) OR Active Album Banner + Subfolders */}
        {activeAlbum === 'ALL' ? (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
            {rootAlbums.map((a) => {
              const bucket = albumTreeStatsById.get(a.id);
              const uniqueCount = bucket?.unique || 0;
              const copies = bucket?.copies || 0;
              const val = bucket?.val || 0;
              const previews = bucket?.previews || [];
              const subCount = bucket?.subCount || 0;
              const linkedDeck = deckByLinkedAlbumId.get(a.id);
              const hex = resolveColorHex(a.color);
              return (
                <button
                  key={a.id}
                  type="button"
                  onClick={() => {
                    setActiveAlbum(a.id);
                    updateAlbumParam(a.id);
                    setBinderPage(0);
                  }}
                  className="text-left rounded-2xl bg-slate-900/85 border border-slate-800 hover:border-indigo-500/50 overflow-hidden transition flex flex-col cursor-pointer group"
                >
                  <div className="h-1.5 w-full" style={{ backgroundColor: hex }} />
                  <div className="p-3.5 flex items-center justify-between gap-3">
                    <div className="min-w-0 space-y-1">
                      <div className="font-display text-sm font-bold text-white group-hover:text-indigo-200 truncate flex items-center gap-1.5">
                        <span className="truncate">{a.icon || '📚'} {a.name}</span>
                      </div>
                      {a.description && (
                        <div className="text-[11px] text-slate-400 truncate">{a.description}</div>
                      )}
                      <div className="text-xs text-slate-300 flex flex-wrap items-center gap-2 pt-0.5">
                        <span>{copies} carte ({uniqueCount} uniche)</span>
                        <span className="text-emerald-300 font-bold">{formatEur(val)}</span>
                      </div>
                      {(subCount > 0 || linkedDeck) && (
                        <div className="flex flex-wrap items-center gap-1.5 pt-0.5 text-[10px]">
                          {subCount > 0 && (
                            <span className="px-1.5 py-0.5 rounded bg-indigo-500/15 border border-indigo-500/30 text-indigo-200 font-semibold">
                              📂 {subCount} sottocartell{subCount === 1 ? 'a' : 'e'}
                            </span>
                          )}
                          {linkedDeck && (
                            <span className="px-1.5 py-0.5 rounded bg-amber-500/15 border border-amber-500/30 text-amber-200 font-semibold truncate max-w-[160px]">
                              🃏 Mazzo: {linkedDeck.name}
                            </span>
                          )}
                        </div>
                      )}
                    </div>
                    <div className="flex -space-x-4 shrink-0 pr-1">
                      {previews.map((p) => (
                        <img
                          key={p.id}
                          width={36}
                          height={48}
                          src={getCardImageUrl(p, 'thumb')}
                          alt={p.name}
                          onError={(e) => handleCardImgError(e, p.name, p.scryfallId)}
                          loading="lazy"
                          decoding="async"
                          className="w-9 h-12 rounded-md object-cover border border-slate-700 shadow-lg"
                        />
                      ))}
                      {previews.length === 0 && (
                        <div className="w-9 h-12 rounded-md bg-slate-800/70 border border-dashed border-slate-700" />
                      )}
                    </div>
                  </div>
                </button>
              );
            })}
          </div>
        ) : activeAlbumObj ? (
          <div className="space-y-3">
            <div
              className="rounded-2xl bg-slate-900/90 border border-slate-800 p-4 flex flex-wrap items-center justify-between gap-3"
              style={{ borderLeftWidth: 4, borderLeftColor: resolveColorHex(activeAlbumObj.color) }}
            >
              <div className="space-y-1 min-w-0">
                <nav aria-label="Percorso album" className="flex flex-wrap items-center gap-1 text-xs text-slate-400">
                  <button
                    type="button"
                    onClick={() => {
                      setActiveAlbum('ALL');
                      updateAlbumParam(null);
                      setBinderPage(0);
                    }}
                    className="text-indigo-300 hover:underline inline-flex items-center gap-1 cursor-pointer mobile-tablet:py-1"
                  >
                    <ArrowLeft className="w-3.5 h-3.5" /> Tutti gli Album
                  </button>
                  {activeAlbumBreadcrumbs.slice(0, -1).map((crumb) => (
                    <React.Fragment key={crumb.id}>
                      <span className="text-slate-600">/</span>
                      <button
                        type="button"
                        onClick={() => {
                          setActiveAlbum(crumb.id);
                          updateAlbumParam(crumb.id);
                          setBinderPage(0);
                        }}
                        className="text-indigo-300 hover:underline cursor-pointer truncate max-w-[160px]"
                      >
                        {crumb.name}
                      </button>
                    </React.Fragment>
                  ))}
                </nav>
                <div className="flex flex-wrap items-center gap-2">
                  <div className="font-display text-lg font-bold text-white">
                    {activeAlbumObj.icon || '📚'} {activeAlbumObj.name}
                  </div>
                  {deckByLinkedAlbumId.get(activeAlbumObj.id) && (
                    <Link
                      to={`/decks/${encodeURIComponent(deckByLinkedAlbumId.get(activeAlbumObj.id)!.id)}`}
                      className="px-2 py-0.5 rounded-lg bg-amber-500/15 hover:bg-amber-500/25 border border-amber-500/35 text-amber-200 text-[11px] font-semibold"
                    >
                      🃏 Mazzo collegato: {deckByLinkedAlbumId.get(activeAlbumObj.id)!.name} →
                    </Link>
                  )}
                </div>
                {activeAlbumObj.description && (
                  <div className="text-xs text-slate-400">{activeAlbumObj.description}</div>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-2">
                {activeAlbumChildren.length > 0 && (
                  <button
                    type="button"
                    aria-pressed={includeSubfolders}
                    onClick={() => setIncludeSubfolders((v) => !v)}
                    className={`px-3 py-1.5 rounded-xl text-xs font-semibold border cursor-pointer ${
                      includeSubfolders
                        ? 'bg-indigo-600/25 border-indigo-400/60 text-indigo-100'
                        : 'bg-slate-800 border-slate-700 text-slate-300'
                    }`}
                  >
                    {includeSubfolders ? '📂 Include sottocartelle ✓' : '📂 Solo questo album'}
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => {
                    setEditingAlbum(null);
                    setNewAlbumDefaultParentId(activeAlbumObj.id);
                    setAlbumModalOpen(true);
                  }}
                  className="px-3 py-1.5 rounded-xl bg-indigo-600/25 hover:bg-indigo-600/40 border border-indigo-500/40 text-xs text-indigo-100 font-semibold flex items-center gap-1 cursor-pointer"
                >
                  <FolderPlus className="w-3.5 h-3.5" /> + Sottocartella
                </button>
                {(() => {
                  const linkedDeck = deckByLinkedAlbumId.get(activeAlbumObj.id) || null;
                  const directCopies = albumStatsById.get(activeAlbumObj.id)?.copies || 0;
                  const isSystemOrUnsorted =
                    activeAlbumObj.id === 'album_main' ||
                    activeAlbumObj.id === 'album_trades' ||
                    activeAlbumObj.name.trim().toLowerCase() ===
                      DEFAULT_UNSORTED_ALBUM_NAME.toLowerCase();
                  if (!linkedDeck && isSystemOrUnsorted) return null;
                  const disabledBtn = bulkBusy || (!linkedDeck && directCopies === 0);
                  return (
                    <button
                      type="button"
                      disabled={disabledBtn}
                      title={
                        !linkedDeck && directCopies === 0
                          ? 'Nessuna carta diretta in questa cartella da spostare in "Da smistare"'
                          : linkedDeck
                            ? `Sposta tutte le carte della cartella del mazzo "${linkedDeck.name}" in "Da smistare" (o altro album)`
                            : `Sposta tutte le ${directCopies} copie dirette di "${activeAlbumObj.name}" in "Da smistare" (o altro album)`
                      }
                      onClick={() => setDisassembleTargetAlbum(activeAlbumObj)}
                      className="px-3 py-1.5 rounded-xl bg-amber-500/20 hover:bg-amber-500/30 border border-amber-500/40 text-amber-100 text-xs font-semibold flex items-center gap-1 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
                    >
                      <PackageOpen className="w-3.5 h-3.5" />
                      {linkedDeck ? 'Smonta Mazzo' : 'Smonta in Da smistare'}
                    </button>
                  );
                })()}
                <button
                  type="button"
                  onClick={() => {
                    setEditingAlbum(activeAlbumObj);
                    setNewAlbumDefaultParentId('');
                    setAlbumModalOpen(true);
                  }}
                  className="px-3 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-xs text-slate-200 flex items-center gap-1 cursor-pointer"
                >
                  <Edit3 className="w-3.5 h-3.5" /> Modifica
                </button>
                {(() => {
                  const directCopies = albumStatsById.get(activeAlbumObj.id)?.copies || 0;
                  return (
                    <button
                      type="button"
                      disabled={bulkBusy || directCopies === 0}
                      title={
                        directCopies === 0
                          ? 'Nessuna carta diretta in questo album (le sottocartelle si svuotano singolarmente)'
                          : `Elimina le ${directCopies} copie presenti direttamente in "${activeAlbumObj.name}"`
                      }
                      onClick={() =>
                        setConfirmState({
                          title: 'Svuota Carte Album',
                          message:
                            activeAlbumChildren.length > 0
                              ? `Vuoi eliminare le ${directCopies} copie presenti direttamente in "${activeAlbumObj.name}"? Le carte nelle sottocartelle non verranno toccate.`
                              : `Vuoi eliminare tutte le ${directCopies} copie presenti in "${activeAlbumObj.name}"? L'album rimarrà vuoto.`,
                          onConfirm: async () => {
                            setConfirmState(null);
                            setBulkBusy(true);
                            try {
                              await clearAlbumCards(activeAlbumObj.id);
                              addToast(`Carte dirette di "${activeAlbumObj.name}" svuotate.`, 'info');
                            } catch {
                              // Error toast already emitted by store
                            } finally {
                              setBulkBusy(false);
                            }
                          },
                        })
                      }
                      className="px-3 py-1.5 rounded-xl bg-amber-500/15 hover:bg-amber-500/25 border border-amber-500/35 text-amber-200 text-xs flex items-center gap-1 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5" /> Svuota Carte
                    </button>
                  );
                })()}
                {albums.length > 1 && (
                  <button
                    type="button"
                    disabled={bulkBusy}
                    onClick={() =>
                      setConfirmState({
                        title: 'Elimina Album',
                        message: `Eliminare l'album "${activeAlbumObj.name}"? Le sue carte verranno spostate automaticamente nell'album padre o principale, e le eventuali sottocartelle verranno mantenute.`,
                        onConfirm: async () => {
                          const deletingId = activeAlbumObj.id;
                          const parentAfterDelete = activeAlbumObj.parentId || null;
                          setConfirmState(null);
                          setBulkBusy(true);
                          setActiveAlbum(parentAfterDelete || 'ALL');
                          updateAlbumParam(parentAfterDelete, true);
                          try {
                            await deleteAlbum(deletingId);
                          } catch {
                            // Error toast already emitted by store; restore album selection
                            setActiveAlbum(deletingId);
                            updateAlbumParam(deletingId, true);
                          } finally {
                            setBulkBusy(false);
                          }
                        },
                      })
                    }
                    className="px-3 py-1.5 rounded-xl bg-rose-500/15 hover:bg-rose-500/25 border border-rose-500/35 text-rose-300 text-xs disabled:opacity-40 cursor-pointer"
                  >
                    ✕ Elimina
                  </button>
                )}
              </div>
            </div>

            {/* Direct Subfolders Shelf inside Active Album */}
            {activeAlbumChildren.length > 0 && (
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5">
                {activeAlbumChildren.map((sub) => {
                  const bucket = albumTreeStatsById.get(sub.id);
                  const copies = bucket?.copies || 0;
                  const uniqueCount = bucket?.unique || 0;
                  const val = bucket?.val || 0;
                  const previews = bucket?.previews || [];
                  const subCount = bucket?.subCount || 0;
                  const linkedDeck = deckByLinkedAlbumId.get(sub.id);
                  const hex = resolveColorHex(sub.color);
                  return (
                    <button
                      key={sub.id}
                      type="button"
                      onClick={() => {
                        setActiveAlbum(sub.id);
                        updateAlbumParam(sub.id);
                        setBinderPage(0);
                      }}
                      className="text-left rounded-xl bg-slate-900/75 border border-slate-800 hover:border-indigo-500/50 overflow-hidden transition flex flex-col cursor-pointer group"
                    >
                      <div className="h-1 w-full" style={{ backgroundColor: hex }} />
                      <div className="p-3 flex items-center justify-between gap-2.5">
                        <div className="min-w-0 space-y-0.5">
                          <div className="font-display text-xs font-bold text-white group-hover:text-indigo-200 truncate">
                            {sub.icon || '📂'} {sub.name}
                          </div>
                          {sub.description && (
                            <div className="text-[10px] text-slate-400 truncate">{sub.description}</div>
                          )}
                          <div className="text-[11px] text-slate-300 flex flex-wrap items-center gap-2">
                            <span>{copies} carte ({uniqueCount})</span>
                            <span className="text-emerald-300 font-bold">{formatEur(val)}</span>
                          </div>
                          {(subCount > 0 || linkedDeck) && (
                            <div className="flex flex-wrap gap-1 pt-0.5 text-[10px]">
                              {subCount > 0 && (
                                <span className="px-1.5 py-0.5 rounded bg-indigo-500/15 text-indigo-200">
                                  📂 +{subCount}
                                </span>
                              )}
                              {linkedDeck && (
                                <span className="px-1.5 py-0.5 rounded bg-amber-500/15 text-amber-200 truncate max-w-[140px]">
                                  🃏 {linkedDeck.name}
                                </span>
                              )}
                            </div>
                          )}
                        </div>
                        <div className="flex -space-x-3 shrink-0 pr-1">
                          {previews.slice(0, 2).map((p) => (
                            <img
                              key={p.id}
                              width={28}
                              height={40}
                              src={getCardImageUrl(p, 'thumb')}
                              alt={p.name}
                              onError={(e) => handleCardImgError(e, p.name, p.scryfallId)}
                              loading="lazy"
                              decoding="async"
                              className="w-7 h-10 rounded object-cover border border-slate-700"
                            />
                          ))}
                        </div>
                      </div>
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        ) : null}
      </div>

      {/* Filters & View Mode Toolbar */}
      <div className="vault-panel rounded-2xl p-4 space-y-3">
        <div className="flex flex-wrap items-center gap-2">
          {/* Clearable Search */}
          <div className="relative flex-1 min-w-[220px]">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" aria-hidden="true" />
            <input
              type="text"
              aria-label="Cerca carte nella collezione"
              value={search}
              onChange={(e) => {
                setSearch(e.target.value);
                setBinderPage(0);
              }}
              placeholder={
                isTouchDevice
                  ? 'Cerca nome, testo oracle, set, tag o note...'
                  : 'Cerca nome, testo oracle, set, tag o note... (tasto /)'
              }
              className="w-full pl-9 pr-8 py-2 rounded-xl bg-slate-900 border border-slate-700/80 text-xs text-white focus:outline-none focus:border-indigo-500"
            />
            {search && (
              <button
                type="button"
                aria-label="Cancella ricerca"
                onClick={() => setSearch('')}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-white cursor-pointer av-hit-expand"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>

          {search.trim().length >= 2 && (
            <button
              type="button"
              disabled={loadingUnowned}
              onClick={() => void handleSearchScryfallCatalog()}
              className="px-3 py-2 rounded-xl bg-indigo-600/25 hover:bg-indigo-600/40 border border-indigo-500/40 text-indigo-200 text-xs font-semibold flex items-center gap-1.5 cursor-pointer disabled:opacity-50 shrink-0"
            >
              {loadingUnowned ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
              ) : (
                <Sparkles className="w-3.5 h-3.5" aria-hidden="true" />
              )}
              Cerca su Scryfall
            </button>
          )}

          {/* 7 SVG Mana Symbol Color Buttons (W U B R G C M) */}
          <div
            role="group"
            aria-label="Filtra per colore"
            className="flex flex-wrap items-center gap-1 av-scroll-tabs max-w-full overflow-x-auto"
          >
            {(['W', 'U', 'B', 'R', 'G', 'C', 'M'] as const).map((col) => {
              const on = colorFilter.includes(col);
              return (
                <button
                  key={col}
                  type="button"
                  aria-label={`Filtra per colore ${COLOR_FILTER_LABELS[col]}`}
                  aria-pressed={on}
                  onClick={() => {
                    setColorFilter((prev) =>
                      prev.includes(col) ? prev.filter((x) => x !== col) : [...prev, col]
                    );
                    setBinderPage(0);
                  }}
                  className={`p-1 mobile-tablet:p-2 rounded-lg border transition cursor-pointer ${
                    on
                      ? 'bg-indigo-600/35 border-indigo-400 ring-1 ring-indigo-400'
                      : 'bg-slate-900 border-slate-800 opacity-75 hover:opacity-100'
                  }`}
                >
                  <ManaPip symbol={col} size="md" />
                </button>
              );
            })}
          </div>

          {isPhone && (
            <button
              type="button"
              onClick={() => setMobileFiltersOpen((v) => !v)}
              aria-expanded={mobileFiltersOpen}
              className={`px-3 py-2 rounded-xl border text-xs font-semibold flex items-center gap-1.5 cursor-pointer ${
                mobileFiltersOpen || activeDropdownFilterCount > 0
                  ? 'bg-indigo-600/25 border-indigo-400/60 text-indigo-100'
                  : 'bg-slate-900 border-slate-700 text-slate-300'
              }`}
            >
              <SlidersHorizontal className="w-3.5 h-3.5" />
              Filtri{activeDropdownFilterCount > 0 ? ` (${activeDropdownFilterCount})` : ''}
            </button>
          )}

          <button
            type="button"
            onClick={resetFilters}
            className="px-2.5 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 border border-slate-700 text-xs text-slate-300 flex items-center gap-1 cursor-pointer"
          >
            <RotateCcw className="w-3.5 h-3.5" /> Reset
          </button>
        </div>

        {/* Full Dropdown Filters Row (collapsible on phone < 768px; always visible on tablet & PC) */}
        {(!isPhone || mobileFiltersOpen) && (
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-7 gap-2 text-xs">
          <select
            aria-label="Filtra per edizione"
            value={setFilter}
            onChange={(e) => {
              setSetFilter(e.target.value);
              setBinderPage(0);
            }}
            className="w-full min-w-0 px-2.5 py-2 rounded-xl bg-slate-900 border border-slate-700 text-slate-200"
          >
            <option value="ALL">Tutte le Edizioni ({setOptions.length})</option>
            {setOptions.map((s) => (
              <option key={s.code} value={s.code}>
                {s.code} — {s.name} ({s.qty})
              </option>
            ))}
          </select>

          <select
            aria-label="Filtra per fascia di prezzo"
            value={priceRange}
            onChange={(e) => {
              setPriceRange(e.target.value);
              setBinderPage(0);
            }}
            className="w-full min-w-0 px-2.5 py-2 rounded-xl bg-slate-900 border border-slate-700 text-slate-200"
          >
            <option value="ALL">Fascia Prezzo</option>
            <option value="bulk">Bulk (&lt; €1)</option>
            <option value="1-5">€1 – €5</option>
            <option value="5-20">€5 – €20</option>
            <option value="20-50">€20 – €50</option>
            <option value="50+">Top (&gt; €50)</option>
          </select>

          <select
            aria-label="Filtra per tag"
            value={tagFilter}
            onChange={(e) => {
              setTagFilter(e.target.value);
              setBinderPage(0);
            }}
            className="w-full min-w-0 px-2.5 py-2 rounded-xl bg-slate-900 border border-slate-700 text-slate-200"
          >
            <option value="ALL">Tutti i Tag ({tagOptions.length})</option>
            {tagOptions.map(([t, cnt]) => (
              <option key={t} value={t}>
                🏷️ {t} ({cnt})
              </option>
            ))}
          </select>

          <select
            aria-label="Filtra per tipo di carta"
            value={typeFilter}
            onChange={(e) => setTypeFilter(e.target.value)}
            className="w-full min-w-0 px-2.5 py-2 rounded-xl bg-slate-900 border border-slate-700 text-slate-200"
          >
            <option value="ALL">Tutti i Tipi</option>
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
            aria-label="Filtra per rarità"
            value={rarityFilter}
            onChange={(e) => setRarityFilter(e.target.value)}
            className="w-full min-w-0 px-2.5 py-2 rounded-xl bg-slate-900 border border-slate-700 text-slate-200"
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
            aria-label="Filtra per condizione"
            value={condFilter}
            onChange={(e) => setCondFilter(e.target.value)}
            className="w-full min-w-0 px-2.5 py-2 rounded-xl bg-slate-900 border border-slate-700 text-slate-200"
          >
            <option value="ALL">Condizione</option>
            {CONDITION_OPTIONS.map((c) => (
              <option key={c.value} value={c.value}>
                {c.value}
              </option>
            ))}
          </select>

          <select
            aria-label="Ordina collezione"
            value={sortBy}
            onChange={(e) => setSortBy(e.target.value as typeof sortBy)}
            className="w-full min-w-0 px-2.5 py-2 rounded-xl bg-slate-900 border border-slate-700 text-slate-200"
          >
            <option value="price_desc">Prezzo ↓</option>
            <option value="price_asc">Prezzo ↑</option>
            <option value="delta_desc">Variazione (Guadagno ↓)</option>
            <option value="name_asc">Nome A–Z</option>
            <option value="cmc_asc">Costo Mana (CMC)</option>
            <option value="rarity_desc">Rarità (Mitica → Comune)</option>
            <option value="qty_desc">Quantità ↓</option>
            <option value="added_desc">Più recenti</option>
          </select>
        </div>
        )}

        {/* Mode & Bulk Toggle Row */}
        <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-800/70">
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              aria-pressed={foilOnly}
              onClick={() => setFoilOnly((v) => !v)}
              className={`px-2.5 py-1.5 mobile-tablet:py-2 rounded-lg text-xs border cursor-pointer ${
                foilOnly
                  ? 'bg-fuchsia-500/20 border-fuchsia-400/50 text-fuchsia-200'
                  : 'bg-slate-900 border-slate-800 text-slate-400'
              }`}
            >
              ✨ Solo Foil
            </button>
            <button
              type="button"
              aria-pressed={selectMode}
              onClick={() => {
                setSelectMode((v) => !v);
                setSelectedIds(new Set());
              }}
              className={`px-2.5 py-1.5 mobile-tablet:py-2 rounded-lg text-xs border flex items-center gap-1 cursor-pointer ${
                selectMode
                  ? 'bg-indigo-600/30 border-indigo-400 text-indigo-100'
                  : 'bg-slate-900 border-slate-800 text-slate-400'
              }`}
            >
              <CheckSquare className="w-3.5 h-3.5" /> Seleziona
            </button>
          </div>

          <div
            role="group"
            aria-label="Modalità di visualizzazione"
            className="inline-flex rounded-xl bg-slate-900 p-1 border border-slate-800 phone:w-full phone:grid phone:grid-cols-3"
          >
            <button
              type="button"
              aria-pressed={viewMode === 'grid'}
              onClick={() => handleChangeViewMode('grid')}
              className={`px-2.5 py-1 mobile-tablet:py-2 rounded-lg text-xs font-medium flex items-center justify-center gap-1 cursor-pointer ${
                viewMode === 'grid' ? 'bg-indigo-600 text-white' : 'text-slate-400 hover:text-white'
              }`}
            >
              <LayoutGrid className="w-3.5 h-3.5" /> Griglia
            </button>
            <button
              type="button"
              aria-pressed={viewMode === 'table'}
              onClick={() => handleChangeViewMode('table')}
              className={`px-2.5 py-1 mobile-tablet:py-2 rounded-lg text-xs font-medium flex items-center justify-center gap-1 cursor-pointer ${
                viewMode === 'table' ? 'bg-indigo-600 text-white' : 'text-slate-400 hover:text-white'
              }`}
            >
              <List className="w-3.5 h-3.5" /> Tabella
            </button>
            <button
              type="button"
              aria-pressed={viewMode === 'binder'}
              onClick={() => handleChangeViewMode('binder')}
              className={`px-2.5 py-1 mobile-tablet:py-2 rounded-lg text-xs font-medium flex items-center justify-center gap-1 cursor-pointer ${
                viewMode === 'binder' ? 'bg-indigo-600 text-white' : 'text-slate-400 hover:text-white'
              }`}
            >
              <BookOpen className="w-3.5 h-3.5" /> <span className="phone:hidden">Raccoglitore 3×3</span><span className="hidden phone:inline">Binder</span>
            </button>
          </div>
        </div>

        {/* Always-Visible Bulk Bar when selectMode is ON */}
        {selectMode && (
          <div className="flex flex-wrap items-center justify-between gap-2 p-2.5 rounded-xl bg-indigo-950/70 border border-indigo-500/40 text-xs mobile-tablet:sticky mobile-tablet:top-[calc(3.5rem+env(safe-area-inset-top))] mobile-tablet:z-30 mobile-tablet:backdrop-blur-md">
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-bold text-indigo-100">{selectedIds.size} selezionate</span>
              <button
                type="button"
                onClick={() => setSelectedIds(new Set(filtered.map((c) => c.id)))}
                className="px-2 py-1 mobile-tablet:px-2.5 mobile-tablet:py-1.5 rounded-lg bg-slate-800 text-slate-200 hover:bg-slate-700 cursor-pointer"
              >
                Seleziona visibili ({filtered.length})
              </button>
              <button
                type="button"
                onClick={() => setSelectedIds(new Set())}
                className="px-2 py-1 mobile-tablet:px-2.5 mobile-tablet:py-1.5 rounded-lg bg-slate-800 text-slate-300 hover:bg-slate-700 cursor-pointer"
              >
                Deseleziona
              </button>
            </div>

            {selectedIds.size > 0 && (
              <div className="flex flex-wrap items-center gap-2 max-w-full">
                <select
                  aria-label="Sposta carte selezionate in un album"
                  value=""
                  disabled={bulkBusy}
                  onChange={async (e) => {
                    const dest = e.target.value;
                    if (!dest || bulkBusy) return;
                    const ids = Array.from(selectedIds);
                    setBulkBusy(true);
                    try {
                      await moveCardsToAlbum(ids, dest);
                      addToast(`${ids.length} carte spostate!`, 'success');
                      setSelectedIds(new Set());
                    } catch (err) {
                      addToast((err as Error).message || 'Errore spostamento carte.', 'error');
                    } finally {
                      setBulkBusy(false);
                    }
                  }}
                  className="px-2.5 py-1 rounded-lg bg-slate-900 border border-slate-700 text-xs text-white disabled:opacity-50 min-w-0 max-w-full"
                >
                  <option value="" disabled>
                    Sposta in album...
                  </option>
                  {albumTreeOptions.map(({ item: a, pathLabel }) => (
                    <option key={a.id} value={a.id}>
                      {pathLabel}
                    </option>
                  ))}
                </select>

                {decks.length > 0 && (
                  <div className="inline-flex flex-wrap items-center gap-1 max-w-full">
                    <select
                      aria-label="Mazzo di destinazione per aggiunta massiva"
                      disabled={bulkBusy}
                      value={bulkDeckId || decks[0].id}
                      onChange={(e) => setBulkDeckId(e.target.value)}
                      className="px-2 py-1 rounded-lg bg-slate-900 border border-slate-700 text-xs text-white disabled:opacity-50 min-w-0 max-w-full"
                    >
                      {decks.map((d) => (
                        <option key={d.id} value={d.id}>
                          {d.name}
                        </option>
                      ))}
                    </select>
                    <button
                      type="button"
                      disabled={bulkBusy}
                      onClick={handleBulkAddToDeck}
                      className="px-2.5 py-1 rounded-lg bg-purple-600 hover:bg-purple-500 disabled:opacity-50 text-white font-semibold flex items-center gap-1 cursor-pointer"
                    >
                      <Layers className="w-3 h-3" /> + Mazzo
                    </button>
                  </div>
                )}

                <div className="inline-flex flex-wrap items-center gap-1 max-w-full">
                  <select
                    aria-label="Wishlist di destinazione per aggiunta massiva"
                    disabled={bulkBusy}
                    value={bulkWishlistId || wishlists[0]?.id || 'wish_main'}
                    onChange={(e) => setBulkWishlistId(e.target.value)}
                    className="px-2 py-1 rounded-lg bg-slate-900 border border-slate-700 text-xs text-white disabled:opacity-50 min-w-0 max-w-full"
                  >
                    {wishlists.map((w) => (
                      <option key={w.id} value={w.id}>
                        {w.name}
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    disabled={bulkBusy}
                    onClick={handleBulkAddToWishlist}
                    className="px-2.5 py-1 rounded-lg bg-pink-600 hover:bg-pink-500 disabled:opacity-50 text-white font-semibold flex items-center gap-1 cursor-pointer"
                  >
                    <Heart className="w-3 h-3" /> + Wishlist
                  </button>
                </div>

                <button
                  type="button"
                  disabled={bulkBusy}
                  onClick={() =>
                    setConfirmState({
                      title: 'Elimina Carte Selezionate',
                      message: `Sei sicuro di voler eliminare definitivamente ${selectedIds.size} carte dalla collezione?`,
                      onConfirm: async () => {
                        const ids = Array.from(selectedIds);
                        setConfirmState(null);
                        setBulkBusy(true);
                        try {
                          await deleteCards(ids);
                          addToast(`${ids.length} carte eliminate`, 'info');
                          setSelectedIds(new Set());
                        } catch (err) {
                          addToast((err as Error).message || 'Errore eliminazione carte.', 'error');
                        } finally {
                          setBulkBusy(false);
                        }
                      },
                    })
                  }
                  className="px-3 py-1 rounded-lg bg-rose-600 hover:bg-rose-500 disabled:opacity-50 text-white font-semibold flex items-center gap-1 cursor-pointer"
                >
                  <Trash2 className="w-3.5 h-3.5" /> Elimina
                </button>
              </div>
            )}
          </div>
        )}
      </div>

      {/* CONTENT VIEWS */}
      {filtered.length === 0 ? (
        <div className="vault-panel rounded-2xl p-10 text-center space-y-3">
          <p className="text-slate-300 font-medium">Nessuna carta in collezione corrisponde ai filtri.</p>
          <p className="text-xs text-slate-500">
            Prova a premere Reset oppure cerca la carta sul catalogo Scryfall per aggiungerla al tuo Vault.
          </p>
          {search.trim().length >= 2 && (
            <div className="pt-1 flex justify-center">
              <button
                type="button"
                disabled={loadingUnowned}
                onClick={() => void handleSearchScryfallCatalog()}
                className="px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
              >
                {loadingUnowned ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
                ) : (
                  <Sparkles className="w-3.5 h-3.5" aria-hidden="true" />
                )}
                Cerca &ldquo;{search.trim()}&rdquo; su Scryfall
              </button>
            </div>
          )}
        </div>
      ) : viewMode === 'grid' ? (
        <>
          <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6 gap-3.5">
            {paginated.map((c) => {
              const isSel = selectedIds.has(c.id);
              const delta = computePriceDelta(c.priceEur, c.initialPrice, 1);
              const deckUsages = getDeckUsagesForCard(c);
              return (
                <article
                  key={c.id}
                  style={{ contentVisibility: 'auto', containIntrinsicSize: 'auto 280px' }}
                  className={`relative group rounded-2xl bg-slate-900/85 border transition p-2 flex flex-col gap-1.5 focus-within:ring-2 focus-within:ring-indigo-400 ${
                    isSel
                      ? 'border-indigo-400 ring-2 ring-indigo-500/40'
                      : 'border-slate-800 hover:border-indigo-500/50'
                  }`}
                >
                  <button
                    type="button"
                    aria-label={`${c.printedName || c.name} (${c.qty}x)`}
                    onClick={(e) => {
                      if (selectMode || e.ctrlKey || e.metaKey) {
                        setSelectMode(true);
                        toggleSelect(c.id);
                      } else {
                        setInspectCardId(c.id);
                      }
                    }}
                    className={`rounded-xl overflow-hidden block w-full text-left cursor-pointer focus:outline-none after:absolute after:inset-0 after:content-['']`}
                  >
                    <div className={`relative rounded-xl overflow-hidden ${c.foil ? 'foil-shimmer' : ''}`}>
                      <img
                        width={240}
                        height={336}
                        src={getCardImageUrl(c)}
                        alt={c.name}
                        onError={(e) => handleCardImgError(e, c.name, c.scryfallId)}
                        loading="lazy"
                        decoding="async"
                        className="w-full aspect-[5/7] object-cover group-hover:scale-[1.03] transition duration-200"
                      />
                      <span className="absolute top-1.5 left-1.5 px-1.5 py-0.5 rounded-md bg-black/80 text-[11px] font-bold text-white">
                        {c.qty}x
                      </span>
                    {selectMode && (
                      <span
                        className={`absolute bottom-1.5 right-1.5 w-6 h-6 rounded-full border flex items-center justify-center text-xs font-bold shadow ${
                          isSel
                            ? 'bg-indigo-600 border-white text-white'
                            : 'bg-black/75 border-slate-500 text-slate-300'
                        }`}
                      >
                        ✓
                      </span>
                    )}
                    {c.foil && (
                      <span className="absolute top-1.5 right-1.5 px-1.5 py-0.5 rounded-md bg-fuchsia-600/85 text-[9px] font-bold text-white">
                        FOIL
                      </span>
                    )}
                    </div>
                  </button>

                  <div className="space-y-1 px-0.5 flex-1 flex flex-col justify-between">
                    <div>
                      <div className="text-xs font-semibold text-slate-100 truncate" title={c.name}>
                        {c.printedName || c.name}
                      </div>
                      <div className="flex items-center justify-between gap-1 mt-0.5">
                        <ManaCost cost={c.manaCost} size="xs" />
                        <a
                          href={getCardmarketHref(c)}
                          target="_blank"
                          rel="noopener noreferrer"
                          aria-label={`Cerca ${c.name} su Cardmarket`}
                          onClick={(e) => e.stopPropagation()}
                          className="relative z-10 text-[10px] text-blue-300 hover:underline flex items-center gap-0.5 av-hit-expand"
                        >
                          CM <ExternalLink className="w-2.5 h-2.5" />
                        </a>
                      </div>
                    </div>

                    <div className="space-y-0.5">
                      <div className="flex items-center justify-between text-[10px] text-slate-400">
                        <span className="font-mono uppercase">
                          {c.setCode} · {c.condition} · {c.language || 'IT'}
                        </span>
                        <span className="text-emerald-300 font-bold text-xs inline-flex items-center gap-0.5">
                          {c.priceLocked && (
                            <Lock
                              role="img"
                              className="w-2.5 h-2.5 text-amber-300 shrink-0"
                              aria-label="Prezzo manuale bloccato"
                            />
                          )}
                          {formatEur(c.priceEur)}
                        </span>
                      </div>
                      <div className="flex items-center justify-between text-[10px]">
                        <span className="text-slate-500 truncate">
                          {c.qty > 1
                            ? `Tot: ${formatEur((c.priceEur || 0) * c.qty)}`
                            : albumNameById.get(c.albumId) || ''}
                        </span>
                        {delta.hasDelta && (
                          <span className={delta.diff >= 0 ? 'text-emerald-400 font-semibold' : 'text-rose-400 font-semibold'}>
                            {delta.diff >= 0 ? '+' : ''}
                            {formatEur(delta.diff)}
                          </span>
                        )}
                      </div>
                      {deckUsages.length > 0 && (
                        <div
                          className="flex flex-wrap gap-1 pt-0.5"
                          onClick={(e) => e.stopPropagation()}
                        >
                          {deckUsages.slice(0, 2).map((u) => (
                            <Link
                              key={u.deckId}
                              to={`/decks/${u.deckId}`}
                              title={`${u.deckName} (${u.zones.join('/')} · ${u.qty}x) — ${
                                u.sameVersion
                                  ? 'Stessa versione di questa copia'
                                  : `Nel mazzo: ${u.deckVersions}`
                              }`}
                              className={`relative z-10 inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[9px] font-semibold max-w-full truncate border transition ${
                                u.sameVersion
                                  ? 'bg-emerald-500/15 border-emerald-500/35 text-emerald-200 hover:bg-emerald-500/25'
                                  : 'bg-sky-500/15 border-sky-500/35 text-sky-200 hover:bg-sky-500/25'
                              }`}
                            >
                              <span className="truncate max-w-[92px]">🃏 {u.deckName}</span>
                              <span className="shrink-0 opacity-85">
                                {u.sameVersion ? '✓' : '~'}
                              </span>
                            </Link>
                          ))}
                          {deckUsages.length > 2 && (
                            <span
                              title={deckUsages
                                .map(
                                  (u) =>
                                    `${u.deckName} (${u.zones.join('/')}, ${u.qty}x · ${
                                      u.sameVersion ? 'stessa versione' : u.deckVersions
                                    })`
                                )
                                .join(' • ')}
                              className="px-1.5 py-0.5 rounded bg-slate-800 text-slate-300 text-[9px] font-semibold"
                            >
                              +{deckUsages.length - 2}
                            </span>
                          )}
                        </div>
                      )}
                      {(c.tags || []).length > 0 && (
                        <div className="flex flex-wrap gap-1 pt-0.5">
                          {(c.tags || []).slice(0, 3).map((t) => (
                            <span
                              key={t}
                              className="px-1.5 py-0.5 rounded bg-indigo-500/15 text-indigo-200 text-[9px]"
                            >
                              🏷️ {t}
                            </span>
                          ))}
                        </div>
                      )}
                    </div>
                  </div>
                </article>
              );
            })}
          </div>

          {filtered.length > pageSize && (
            <div className="flex flex-wrap justify-center gap-2 pt-2">
              <button
                type="button"
                onClick={() => setPageSize((s) => s + 100)}
                className="px-4 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-xs font-semibold text-slate-200 cursor-pointer"
              >
                + Mostra altre 100 ({filtered.length - pageSize} rimanenti)
              </button>
              {filtered.length <= 500 ? (
                <button
                  type="button"
                  onClick={() => setPageSize(filtered.length)}
                  className="px-4 py-2 rounded-xl bg-indigo-600/25 hover:bg-indigo-600/40 text-xs font-semibold text-indigo-200 cursor-pointer"
                >
                  Mostra tutte ({filtered.length})
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => setPageSize((s) => Math.min(filtered.length, s + 250))}
                  className="px-4 py-2 rounded-xl bg-indigo-600/25 hover:bg-indigo-600/40 text-xs font-semibold text-indigo-200 cursor-pointer"
                >
                  + Mostra altre 250
                </button>
              )}
            </div>
          )}
        </>
      ) : viewMode === 'table' ? (
        <div className="space-y-3">
        <div
          tabIndex={0}
          role="region"
          aria-label="Tabella carte in collezione"
          className="vault-panel rounded-2xl overflow-x-auto av-table-scroll"
        >
          <table className="w-full text-left text-xs">
            <thead className="border-b border-slate-800 text-slate-400 bg-slate-900/60">
              <tr>
                {selectMode && <th scope="col" className="p-3 w-8">✓</th>}
                <th scope="col" className="p-3 av-sticky-col mobile-tablet:min-w-[155px]">Carta</th>
                <th scope="col" className="p-3 phone:hidden">Mana</th>
                <th scope="col" className="p-3 whitespace-nowrap">Set / Lingua</th>
                <th scope="col" className="p-3 phone:hidden">Rarità</th>
                <th scope="col" className="p-3 phone:hidden">Album</th>
                <th scope="col" className="p-3 text-center">Qty</th>
                <th scope="col" className="p-3 text-right whitespace-nowrap">Prezzo</th>
                <th scope="col" className="p-3 text-right whitespace-nowrap">Totale</th>
                <th scope="col" className="p-3 text-right">CM</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/70">
              {paginated.map((c) => {
                const rar = RARITY_LABELS[(c.rarity || '').toLowerCase()];
                const delta = computePriceDelta(c.priceEur, c.initialPrice, c.qty);
                const deckUsages = getDeckUsagesForCard(c);
                return (
                  <tr
                    key={c.id}
                    tabIndex={0}
                    style={{ contentVisibility: 'auto', containIntrinsicSize: 'auto 52px' }}
                    onKeyDown={(e) => {
                      if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) {
                        e.preventDefault();
                        if (selectMode) toggleSelect(c.id);
                        else setInspectCardId(c.id);
                      }
                    }}
                    onClick={() => (selectMode ? toggleSelect(c.id) : setInspectCardId(c.id))}
                    className="hover:bg-white/5 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-400"
                  >
                    {selectMode && (
                      <td className="p-3" onClick={(e) => e.stopPropagation()}>
                        <input
                          type="checkbox"
                          checked={selectedIds.has(c.id)}
                          onChange={() => toggleSelect(c.id)}
                          aria-label={`Seleziona ${c.printedName || c.name}`}
                          className="mobile-tablet:w-4 mobile-tablet:h-4 cursor-pointer"
                        />
                      </td>
                    )}
                    <td className="p-3 font-semibold text-slate-100 av-sticky-col">
                      <div>
                        {c.printedName || c.name}{' '}
                        {c.foil ? <span className="text-fuchsia-300 text-[10px]">✨ FOIL</span> : null}
                      </div>
                      {deckUsages.length > 0 && (
                        <div
                          className="flex flex-wrap gap-1 mt-1"
                          onClick={(e) => e.stopPropagation()}
                        >
                          {deckUsages.slice(0, 3).map((u) => (
                            <Link
                              key={u.deckId}
                              to={`/decks/${u.deckId}`}
                              title={`${u.deckName} (${u.zones.join('/')} · ${u.qty}x) — ${
                                u.sameVersion
                                  ? 'Stessa versione'
                                  : `Nel mazzo: ${u.deckVersions}`
                              }`}
                              className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-medium border transition ${
                                u.sameVersion
                                  ? 'bg-emerald-500/15 border-emerald-500/35 text-emerald-200 hover:bg-emerald-500/25'
                                  : 'bg-sky-500/15 border-sky-500/35 text-sky-200 hover:bg-sky-500/25'
                              }`}
                            >
                              <span className="truncate max-w-[120px]">🃏 {u.deckName}</span>
                              <span className="opacity-80">
                                ({u.zones.join('/')}) {u.sameVersion ? '✓' : `~ ${u.deckVersions}`}
                              </span>
                            </Link>
                          ))}
                          {deckUsages.length > 3 && (
                            <span className="px-1.5 py-0.5 rounded bg-slate-800 text-slate-300 text-[10px]">
                              +{deckUsages.length - 3} mazzi
                            </span>
                          )}
                        </div>
                      )}
                    </td>
                    <td className="p-3 phone:hidden">
                      <ManaCost cost={c.manaCost} size="xs" />
                    </td>
                    <td className="p-3 font-mono text-slate-400 whitespace-nowrap">
                      {c.setCode} · {c.condition} · {c.language || 'IT'}
                    </td>
                    <td className={`p-3 font-semibold phone:hidden ${rar?.color || 'text-slate-400'}`}>
                      {rar?.label || c.rarity || '—'}
                    </td>
                    <td className="p-3 text-slate-400 phone:hidden">{albumNameById.get(c.albumId) || '—'}</td>
                    <td className="p-3 text-center" onClick={(e) => e.stopPropagation()}>
                      <div className="inline-flex items-center gap-1">
                        <button
                          type="button"
                          aria-label={`Riduci quantità di ${c.printedName || c.name}`}
                          disabled={c.qty <= 1 || busyQtyCardIds.has(c.id)}
                          onClick={async () => {
                            if (c.qty <= 1 || busyQtyCardIds.has(c.id)) return;
                            setBusyQtyCardIds((prev) => {
                              const next = new Set(prev);
                              next.add(c.id);
                              return next;
                            });
                            try {
                              const latest = useVaultStore.getState().collection.find((x) => x.id === c.id);
                              if (!latest || latest.qty <= 1) return;
                              await updateCard({ ...latest, qty: latest.qty - 1 });
                            } catch {
                              // Error toast already emitted by useVaultStore.updateCard
                            } finally {
                              setBusyQtyCardIds((prev) => {
                                const next = new Set(prev);
                                next.delete(c.id);
                                return next;
                              });
                            }
                          }}
                          className="w-5 h-5 av-stepper-btn rounded bg-slate-800 hover:bg-slate-700 disabled:opacity-40 text-slate-200 cursor-pointer"
                        >
                          -
                        </button>
                        <span className="w-5 text-center font-bold">{c.qty}</span>
                        <button
                          type="button"
                          aria-label={`Aumenta quantità di ${c.printedName || c.name}`}
                          disabled={c.qty >= 9999 || busyQtyCardIds.has(c.id)}
                          onClick={async () => {
                            if (busyQtyCardIds.has(c.id)) return;
                            setBusyQtyCardIds((prev) => {
                              const next = new Set(prev);
                              next.add(c.id);
                              return next;
                            });
                            try {
                              const latest = useVaultStore.getState().collection.find((x) => x.id === c.id);
                              if (!latest) return;
                              await updateCard({ ...latest, qty: Math.min(9999, (latest.qty || 1) + 1) });
                            } catch {
                              // Error toast already emitted by useVaultStore.updateCard
                            } finally {
                              setBusyQtyCardIds((prev) => {
                                const next = new Set(prev);
                                next.delete(c.id);
                                return next;
                              });
                            }
                          }}
                          className="w-5 h-5 av-stepper-btn rounded bg-slate-800 hover:bg-slate-700 disabled:opacity-40 text-slate-200 cursor-pointer"
                        >
                          +
                        </button>
                      </div>
                    </td>
                    <td className="p-3 text-right text-slate-300 whitespace-nowrap">
                      {c.priceLocked && (
                        <Lock
                          role="img"
                          className="w-3 h-3 inline mr-1 text-amber-300 align-text-bottom"
                          aria-label="Prezzo manuale bloccato"
                        />
                      )}
                      {formatEur(c.priceEur)}
                    </td>
                    <td className="p-3 text-right font-bold text-emerald-300 whitespace-nowrap">
                      {formatEur((c.priceEur || 0) * (c.qty || 1))}
                      {delta.hasDelta && (
                        <div className={`text-[10px] ${delta.diff >= 0 ? 'text-emerald-400' : 'text-rose-400'}`}>
                          ({delta.diff >= 0 ? '+' : ''}
                          {formatEur(delta.diff)})
                        </div>
                      )}
                    </td>
                    <td className="p-3 text-right" onClick={(e) => e.stopPropagation()}>
                      <a
                        href={getCardmarketHref(c)}
                        target="_blank"
                        rel="noopener noreferrer"
                        aria-label={`Cerca ${c.name} su Cardmarket`}
                        className="text-blue-300 hover:underline inline-flex items-center gap-0.5 mobile-tablet:px-2 mobile-tablet:py-1.5"
                      >
                        CM <ExternalLink className="w-3 h-3" />
                      </a>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        {(filtered.length > pageSize || pageSize > 60) && (
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-400 px-1">
            <span>
              Visualizzate <strong className="text-white">{paginated.length}</strong> di{' '}
              <strong className="text-white">{filtered.length}</strong> righe in collezione
            </span>
            <div className="flex gap-2">
              {filtered.length > pageSize && (
                <button
                  type="button"
                  onClick={() => setPageSize((s) => s + 100)}
                  className="px-3.5 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 font-semibold text-slate-200 cursor-pointer"
                >
                  + Altre 100 ({filtered.length - pageSize} rimanenti)
                </button>
              )}
              {pageSize > 60 && (
                <button
                  type="button"
                  onClick={() => setPageSize(60)}
                  className="px-3 py-1.5 rounded-xl bg-slate-900 hover:bg-slate-800 border border-slate-700 text-slate-400 cursor-pointer"
                >
                  Comprimi a 60
                </button>
              )}
            </div>
          </div>
        )}
        </div>
      ) : (
        /* 📖 Digital Binder 3x3 View (full v1 parity!) */
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3 vault-panel rounded-2xl px-4 py-3">
            <div>
              <div className="font-display text-sm font-bold text-white">
                📖 {activeAlbumObj ? activeAlbumObj.name : 'Collezione Completa'}
              </div>
              <div className="text-[11px] text-slate-400">
                Carte {safeBinderPage * 9 + 1}–{Math.min(filtered.length, safeBinderPage * 9 + 9)} di{' '}
                {filtered.length} • Valore pagina:{' '}
                <strong className="text-emerald-300">{formatEur(binderPageValue)}</strong>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                aria-label="Pagina precedente"
                disabled={safeBinderPage === 0}
                onClick={() => setBinderPage(Math.max(0, safeBinderPage - 1))}
                className="px-3 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 disabled:opacity-40 text-xs font-semibold flex items-center gap-1 cursor-pointer"
              >
                <ChevronLeft className="w-4 h-4" /> Prec.
              </button>

              <div className="flex items-center gap-1.5 text-xs text-slate-300">
                <span className="text-slate-400">Pagina</span>
                <input
                  type="number"
                  inputMode="numeric"
                  min={1}
                  max={binderTotalPages}
                  aria-label="Numero pagina raccoglitore"
                  value={binderPageInput}
                  onChange={(e) => {
                    const raw = e.target.value;
                    setBinderPageInput(raw);
                    const parsed = Number.parseInt(raw, 10);
                    if (Number.isFinite(parsed) && parsed >= 1 && parsed <= binderTotalPages) {
                      setBinderPage(parsed - 1);
                    }
                  }}
                  onBlur={() => {
                    const parsed = Number.parseInt(binderPageInput, 10);
                    const clamped = Number.isFinite(parsed)
                      ? Math.max(1, Math.min(binderTotalPages, parsed))
                      : safeBinderPage + 1;
                    setBinderPage(clamped - 1);
                    setBinderPageInput(String(clamped));
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      const parsed = Number.parseInt(binderPageInput, 10);
                      const clamped = Number.isFinite(parsed)
                        ? Math.max(1, Math.min(binderTotalPages, parsed))
                        : safeBinderPage + 1;
                      setBinderPage(clamped - 1);
                      setBinderPageInput(String(clamped));
                    }
                  }}
                  className="w-16 px-2 py-1.5 rounded-xl bg-slate-900 border border-slate-700 text-xs text-white text-center font-mono"
                />
                <span className="text-slate-400">/ {binderTotalPages}</span>
              </div>

              <button
                type="button"
                aria-label="Pagina successiva"
                disabled={safeBinderPage >= binderTotalPages - 1}
                onClick={() => setBinderPage(Math.min(binderTotalPages - 1, safeBinderPage + 1))}
                className="px-3 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 disabled:opacity-40 text-xs font-semibold flex items-center gap-1 cursor-pointer"
              >
                Succ. <ChevronRight className="w-4 h-4" />
              </button>
            </div>
          </div>

          {/* Binder Sheet with Spine Rings (swipe left/right on touch to turn pages!) */}
          <div className="relative max-w-4xl mx-auto" {...binderSwipeHandlers}>
            <div className="hidden md:flex flex-col justify-around absolute left-2 top-10 bottom-10 z-10 pointer-events-none">
              {[0, 1, 2].map((ring) => (
                <div
                  key={ring}
                  className="w-4 h-4 rounded-full bg-[#0a0b10] border-2 border-slate-600 shadow-inner"
                />
              ))}
            </div>

            <div className="binder-sheet rounded-3xl phone:rounded-2xl p-4 phone:p-2.5 sm:p-6 md:pl-10">
              <div className="grid grid-cols-3 gap-3 phone:gap-1.5 sm:gap-5">
                {Array.from({ length: 9 }).map((_, slotIdx) => {
                  const card = binderCards[slotIdx];
                  const isSel = card ? selectedIds.has(card.id) : false;
                  const delta = card ? computePriceDelta(card.priceEur, card.initialPrice, 1) : null;
                  const binderDeckUsages = card ? getDeckUsagesForCard(card) : [];
                  return (
                    <div
                      key={card ? card.id : `empty-${slotIdx}`}
                      className={`binder-pocket rounded-2xl phone:rounded-xl p-2 phone:p-1 sm:p-2.5 flex flex-col justify-between aspect-[5/8] ${
                        isSel ? 'ring-2 ring-indigo-400 border-indigo-400' : ''
                      }`}
                    >
                      {card ? (
                        <div
                          role="button"
                          tabIndex={0}
                          aria-label={`${card.printedName || card.name} (${card.qty}x)`}
                          onKeyDown={(e) => {
                            if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) {
                              e.preventDefault();
                              if (selectMode) toggleSelect(card.id);
                              else setInspectCardId(card.id);
                            }
                          }}
                          onClick={(e) => {
                            if (selectMode || e.ctrlKey || e.metaKey) {
                              setSelectMode(true);
                              toggleSelect(card.id);
                            } else {
                              setInspectCardId(card.id);
                            }
                          }}
                          className="w-full h-full flex flex-col gap-1.5 phone:gap-1 text-left group cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-400 rounded-xl"
                        >
                          <div className={`relative flex-1 rounded-xl phone:rounded-lg overflow-hidden ${card.foil ? 'foil-shimmer' : ''}`}>
                            <img
                              width={240}
                              height={336}
                              src={getCardImageUrl(card)}
                              alt={card.name}
                              onError={(e) => handleCardImgError(e, card.name, card.scryfallId)}
                              loading="lazy"
                              decoding="async"
                              className="w-full h-full object-cover rounded-xl phone:rounded-lg group-hover:scale-[1.03] transition"
                            />
                            <span className="absolute top-1 left-1 px-1.5 phone:px-1 py-0.5 rounded bg-black/80 text-[10px] phone:text-[9px] font-bold text-white">
                              {card.qty}x
                            </span>
                            {card.foil && (
                              <span className="absolute top-1 right-1 px-1 py-0.5 rounded bg-fuchsia-600/85 text-[9px] font-bold text-white">
                                <span className="phone:hidden">✨ FOIL</span>
                                <span className="hidden phone:inline">✨</span>
                              </span>
                            )}
                            {binderDeckUsages.length > 0 && (
                              <span
                                title={binderDeckUsages
                                  .map(
                                    (u) =>
                                      `${u.deckName} (${u.zones.join('/')} · ${u.qty}x · ${
                                        u.sameVersion ? 'stessa versione' : u.deckVersions
                                      })`
                                  )
                                  .join(' • ')}
                                className={`absolute bottom-1 left-1 px-1.5 py-0.5 rounded text-[9px] font-bold ${
                                  binderDeckUsages.some((u) => u.sameVersion)
                                    ? 'bg-emerald-700/90 text-emerald-50'
                                    : 'bg-sky-700/90 text-sky-50'
                                }`}
                              >
                                🃏 {binderDeckUsages.length}
                              </span>
                            )}
                            {selectMode && (
                              <span
                                className={`absolute bottom-1 right-1 w-5 h-5 rounded-full border flex items-center justify-center text-[10px] font-bold ${
                                  isSel
                                    ? 'bg-indigo-600 border-white text-white'
                                    : 'bg-black/75 border-slate-500 text-slate-300'
                                }`}
                              >
                                ✓
                              </span>
                            )}
                          </div>
                          <div className="space-y-0.5 px-0.5">
                            <div className="flex items-center justify-between gap-1 text-[10px] sm:text-xs">
                              <span className="truncate font-semibold text-slate-100">
                                {card.printedName || card.name}
                              </span>
                              <span className="text-emerald-300 font-bold shrink-0">
                                {formatEur(card.priceEur)}
                              </span>
                            </div>
                            <div className="hidden sm:flex items-center justify-between text-[10px] text-slate-400">
                              <span className="font-mono uppercase">
                                {card.setCode} · {card.condition} · {card.language || 'IT'}
                              </span>
                              {delta?.hasDelta && (
                                <span className={delta.diff >= 0 ? 'text-emerald-400' : 'text-rose-400'}>
                                  {delta.diff >= 0 ? '+' : ''}
                                  {formatEur(delta.diff)}
                                </span>
                              )}
                            </div>
                          </div>
                        </div>
                      ) : (
                        <div className="w-full h-full flex items-center justify-center text-[11px] text-slate-600 select-none">
                          Tasca #{slotIdx + 1}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          </div>

          {/* Bottom Binder Pagination */}
          <div className="flex flex-wrap items-center justify-center gap-3 phone:gap-2 text-xs">
            <button
              type="button"
              disabled={safeBinderPage === 0}
              onClick={() => setBinderPage(Math.max(0, safeBinderPage - 1))}
              className="px-3 py-1.5 mobile-tablet:py-2.5 rounded-xl bg-slate-800 hover:bg-slate-700 disabled:opacity-40 cursor-pointer"
            >
              <span className="phone:hidden">← Pagina Precedente</span>
              <span className="hidden phone:inline">← Prec.</span>
            </button>
            <span className="text-slate-400">
              Pagina {safeBinderPage + 1} / {binderTotalPages}{' '}
              {isTouchDevice ? '(scorri ← / →)' : '(tasti ← / →)'}
            </span>
            <button
              type="button"
              disabled={safeBinderPage >= binderTotalPages - 1}
              onClick={() => setBinderPage(Math.min(binderTotalPages - 1, safeBinderPage + 1))}
              className="px-3 py-1.5 mobile-tablet:py-2.5 rounded-xl bg-slate-800 hover:bg-slate-700 disabled:opacity-40 cursor-pointer"
            >
              <span className="phone:hidden">Pagina Successiva →</span>
              <span className="hidden phone:inline">Succ. →</span>
            </button>
          </div>
        </div>
      )}

      {/* 🌐 Inline Scryfall Catalog (only shown when explicitly triggered by user) */}
      {(catalogQuery !== '' || loadingUnowned || Boolean(catalogError)) && (
        <section className="vault-panel rounded-2xl p-5 space-y-3 border-indigo-500/25">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="font-display text-base font-bold text-indigo-200 flex items-center gap-2">
                <Sparkles className="w-4 h-4 text-indigo-400" /> Catalogo MTG (Scryfall)
                {loadingUnowned && <Loader2 className="w-4 h-4 animate-spin text-indigo-300" />}
              </h2>
              <p className="text-[11px] text-slate-400">
                Risultati live Scryfall per &quot;{catalogQuery}&quot; — clicca una carta per configurare edizione/foil o aggiungila subito.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2 text-xs">
              {search.trim().length >= 2 && search.trim() !== catalogQuery && (
                <button
                  type="button"
                  disabled={loadingUnowned}
                  onClick={() => void handleSearchScryfallCatalog()}
                  className="px-2.5 py-1.5 rounded-lg bg-indigo-600/25 hover:bg-indigo-600/40 border border-indigo-500/40 text-indigo-200 font-semibold cursor-pointer disabled:opacity-50"
                >
                  Aggiorna per &ldquo;{search.trim()}&rdquo;
                </button>
              )}
              <span className="text-slate-400">Aggiungi in:</span>
              <select
                aria-label="Album di destinazione per carte da Scryfall"
                value={unownedTargetAlbum}
                onChange={(e) => setUnownedTargetAlbum(e.target.value)}
                className="px-2.5 py-1.5 rounded-lg bg-slate-900 border border-slate-700 text-xs text-white"
              >
                {albumTreeOptions.map(({ item: a, pathLabel }) => (
                  <option key={a.id} value={a.id}>
                    {pathLabel}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {unownedResults.length > 0 ? (
            <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-5 max-lg:md:grid-cols-3 gap-3">
              {unownedResults.map((sc) => {
                const ownedQty = ownedQtyByName.get(normalizeCardName(sc.name)) || 0;
                return (
                <div
                  key={sc.id}
                  className="rounded-xl bg-slate-900/80 border border-slate-800 p-2 flex flex-col gap-1.5"
                >
                  <button
                    type="button"
                    onClick={() => {
                      setAddPrefillCard(sc);
                      setAddOpen(true);
                    }}
                    className="relative rounded-lg overflow-hidden group cursor-pointer"
                  >
                    <img
                      width={240}
                      height={336}
                      src={extractScryfallImage(sc, 'normal') || getFallbackCardSvg(sc.name)}
                      alt={sc.name}
                      onError={(e) => handleCardImgError(e, sc.name, sc.id)}
                      loading="lazy"
                      decoding="async"
                      className="w-full aspect-[5/7] object-cover"
                    />
                    {ownedQty > 0 && (
                      <span className="absolute top-1 right-1 px-1.5 py-0.5 rounded bg-emerald-600/90 text-[9px] font-bold text-white shadow">
                        ✓ Vault ({ownedQty}x)
                      </span>
                    )}
                    <span className="absolute inset-x-0 bottom-0 py-1 bg-black/80 text-[10px] text-indigo-200 opacity-0 group-hover:opacity-100 av-touch-reveal transition text-center">
                      {isTouchDevice ? '⚙ Tocca per configurare' : '⚙ Clicca per configurare'}
                    </span>
                  </button>
                  <div className="text-xs font-semibold text-white truncate">
                    {sc.printed_name || sc.name}
                  </div>
                  <div className="flex items-center justify-between text-[11px]">
                    <span className="font-mono text-slate-400 uppercase">{sc.set}</span>
                    <span className="text-emerald-300 font-bold">
                      {formatEur(extractScryfallPriceEur(sc, false, priceSettings))}
                    </span>
                  </div>
                  <div className="grid grid-cols-2 gap-1 pt-0.5">
                    <button
                      type="button"
                      disabled={addingUnownedKeys.has(`${sc.id}:0`)}
                      onClick={() => handleQuickAddUnowned(sc, false)}
                      className="py-1 mobile-tablet:py-2 rounded-lg bg-indigo-600/30 hover:bg-indigo-600/50 disabled:opacity-50 text-indigo-100 text-[10px] font-semibold cursor-pointer"
                    >
                      + Aggiungi
                    </button>
                    <button
                      type="button"
                      disabled={addingUnownedKeys.has(`${sc.id}:1`)}
                      onClick={() => handleQuickAddUnowned(sc, true)}
                      className="py-1 mobile-tablet:py-2 rounded-lg bg-fuchsia-600/25 hover:bg-fuchsia-600/45 disabled:opacity-50 text-fuchsia-200 text-[10px] font-semibold cursor-pointer"
                    >
                      ✨ Foil
                    </button>
                  </div>
                </div>
                );
              })}
            </div>
          ) : (
            !loadingUnowned && (
              <p className={`text-xs ${catalogError ? 'text-rose-300' : 'text-slate-500'}`}>
                {catalogError
                  ? `Ricerca Scryfall temporaneamente non disponibile: ${catalogError}`
                  : `Nessuna carta trovata su Scryfall per "${catalogQuery}".`}
              </p>
            )
          )}
        </section>
      )}

      {/* Modals (conditionally mounted so closed heavy modals pay zero hook/render overhead) */}
      {inspectCard && (() => {
        const inspectIdx = filtered.findIndex((c) => c.id === inspectCard.id);
        return (
          <Suspense fallback={null}>
            <CardDetailModal
              card={inspectCard}
              onClose={() => setInspectCardId(null)}
              hasPrev={inspectIdx > 0}
              hasNext={inspectIdx >= 0 && inspectIdx < filtered.length - 1}
              positionLabel={inspectIdx >= 0 ? `${inspectIdx + 1} / ${filtered.length}` : undefined}
              onPrev={() => inspectIdx > 0 && setInspectCardId(filtered[inspectIdx - 1].id)}
              onNext={() =>
                inspectIdx >= 0 &&
                inspectIdx < filtered.length - 1 &&
                setInspectCardId(filtered[inspectIdx + 1].id)
              }
              onAddAnotherEdition={(n) => {
                setAddPrefillCard(null);
                setAddPrefillQuery(n);
                setAddOpen(true);
              }}
            />
          </Suspense>
        );
      })()}
      {addOpen && (
        <Suspense fallback={null}>
          <CardAddModal
            open={true}
            onClose={() => {
              setAddOpen(false);
              setAddPrefillCard(null);
              setAddPrefillQuery('');
            }}
            defaultAlbumId={addPrefillCard ? unownedTargetAlbum : activeAlbum !== 'ALL' ? activeAlbum : undefined}
            prefillQuery={addPrefillQuery}
            prefillCard={addPrefillCard}
          />
        </Suspense>
      )}
      {setTrackerOpen && (
        <Suspense fallback={null}>
          <SetTrackerModal open={true} onClose={() => setSetTrackerOpen(false)} />
        </Suspense>
      )}
      {duplicatesOpen && (
        <Suspense fallback={null}>
          <DuplicatesModal open={true} onClose={() => setDuplicatesOpen(false)} />
        </Suspense>
      )}
      {albumModalOpen && (
        <AlbumModal
          open={true}
          editAlbum={editingAlbum}
          defaultParentId={editingAlbum ? undefined : newAlbumDefaultParentId}
          onClose={() => {
            setAlbumModalOpen(false);
            setNewAlbumDefaultParentId('');
          }}
          onSaved={(id) => {
            setActiveAlbum(id);
            updateAlbumParam(id);
          }}
        />
      )}
      {disassembleTargetAlbum && (
        <DeckDisassembleModal
          open={true}
          deck={deckByLinkedAlbumId.get(disassembleTargetAlbum.id) || null}
          sourceAlbum={disassembleTargetAlbum}
          onClose={() => setDisassembleTargetAlbum(null)}
          onCompleted={(res) => {
            setDisassembleTargetAlbum(null);
            if (res.deletedSourceAlbum) {
              setActiveAlbum(res.destinationAlbumId);
              updateAlbumParam(res.destinationAlbumId, true);
            }
          }}
        />
      )}
      {confirmState && (
        <ConfirmModal
          open={true}
          title={confirmState.title}
          message={confirmState.message}
          confirmLabel="Conferma"
          onConfirm={() => confirmState.onConfirm()}
          onCancel={() => setConfirmState(null)}
        />
      )}
    </div>
  );
};

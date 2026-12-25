import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Search,
  Plus,
  Star,
  Layers,
  Loader2,
  RotateCcw,
  Sparkles,
  ExternalLink,
  RotateCw,
  SlidersHorizontal,
} from 'lucide-react';
import {
  buildSafeScryfallNameQuery,
  extractScryfallBackImage,
  extractScryfallImage,
  extractScryfallManaCost,
  extractScryfallPriceEur,
  fetchScryfallSets,
  isAbortError,
  rankCardSearchResults,
  scryfallToCardBase,
  scryfallToDeckCard,
  scryfallToWishlistBase,
  searchCardsByName,
  searchScryfall,
  type ScryfallCard,
  type ScryfallSetInfo,
} from '../lib/scryfall';
import {
  RARITY_LABELS,
  buildCardmarketSearchUrl,
  buildEdhrecUrl,
  formatEur,
  getFallbackCardSvg,
  handleCardImgError,
  normalizeCardName,
  sanitizeDomainHttpsUrl,
} from '../lib/mtgUtils';
import { useVaultStore } from '../store/useVaultStore';
import { flattenFolderTreeOptions } from '../lib/folderTree';
import { getCardLegalityIssues, getMaxAllowedCopiesForCard } from '../lib/analytics';
import { ManaCost, ManaPip } from '../components/ManaSymbol';
import { CardAddModal } from '../components/CardAddModal';
import { useDeviceMode } from '../lib/useDeviceMode';

const FORMAT_OPTIONS = [
  { value: 'commander', label: 'Commander' },
  { value: 'standard', label: 'Standard' },
  { value: 'modern', label: 'Modern' },
  { value: 'pioneer', label: 'Pioneer' },
  { value: 'pauper', label: 'Pauper' },
  { value: 'legacy', label: 'Legacy' },
  { value: 'vintage', label: 'Vintage' },
  { value: 'standardbrawl', label: 'Standard Brawl' },
  { value: 'brawl', label: 'Historic Brawl' },
  { value: 'historic', label: 'Historic' },
  { value: 'timeless', label: 'Timeless' },
  { value: 'alchemy', label: 'Alchemy' },
  { value: 'oathbreaker', label: 'Oathbreaker' },
  { value: 'paupercommander', label: 'Pauper Commander' },
  { value: 'duel', label: 'Duel Commander' },
  { value: 'premodern', label: 'Premodern' },
];

const COLOR_LABELS: Record<'W' | 'U' | 'B' | 'R' | 'G' | 'C', string> = {
  W: 'Bianco',
  U: 'Blu',
  B: 'Nero',
  R: 'Rosso',
  G: 'Verde',
  C: 'Incolore',
};

const RARITY_FULL_LABELS: Record<'common' | 'uncommon' | 'rare' | 'mythic', string> = {
  common: 'Comune',
  uncommon: 'Non Comune',
  rare: 'Rara',
  mythic: 'Mitica',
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

const ScryfallSetSelect = React.memo<{
  sets: ScryfallSetInfo[];
  loadingSets: boolean;
  value: string;
  hidden: boolean;
  onChange: (value: string) => void;
}>(({ sets, loadingSets, value, hidden, onChange }) => {
  const optionElements = useMemo(
    () =>
      sets.map((s) => (
        <option key={s.code} value={s.code}>
          {s.code} — {s.name} ({s.released_at?.slice(0, 4) || ''})
        </option>
      )),
    [sets]
  );

  return (
    <select
      aria-label="Filtra per set Scryfall"
      value={value}
      onChange={(e) => onChange(e.target.value)}
      className={`w-full min-w-0 px-3 py-2 rounded-xl bg-slate-900 border border-slate-700 text-slate-200 ${hidden ? 'hidden' : ''}`}
    >
      <option value="">
        {loadingSets ? 'Caricamento Set Scryfall...' : `Tutti i Set (${sets.length})`}
      </option>
      {optionElements}
    </select>
  );
});
ScryfallSetSelect.displayName = 'ScryfallSetSelect';

const TYPE_BUTTONS = [
  { value: 'creature', label: 'Creatura' },
  { value: 'instant', label: 'Istantaneo' },
  { value: 'sorcery', label: 'Stregoneria' },
  { value: 'artifact', label: 'Artefatto' },
  { value: 'enchantment', label: 'Incantesimo' },
  { value: 'planeswalker', label: 'Planeswalker' },
  { value: 'land', label: 'Terra' },
  { value: 'battle', label: 'Battaglia' },
  { value: 'legendary', label: '★ Leggendaria' },
];

const KEYWORD_CHIPS = [
  { kw: 'flying', label: 'Volare (Flying)' },
  { kw: 'deathtouch', label: 'Tocco Letale' },
  { kw: 'lifelink', label: 'Legame Vitale' },
  { kw: 'haste', label: 'Rapidità' },
  { kw: 'trample', label: 'Travolgere' },
  { kw: 'vigilance', label: 'Cautela' },
  { kw: 'first strike', label: 'Attacco Improvviso' },
  { kw: 'double strike', label: 'Doppio Attacco' },
  { kw: 'hexproof', label: 'Anti-Malocchio' },
  { kw: 'indestructible', label: 'Indistruttibile' },
  { kw: 'flash', label: 'Lampo' },
  { kw: 'ward', label: 'Egida (Ward)' },
  { kw: 'menace', label: 'Minacciare' },
  { kw: 'reach', label: 'Raggiungere' },
  { kw: 'scry', label: 'Profetizzare' },
  { kw: 'proliferate', label: 'Proliferare' },
  { kw: 'cascade', label: 'Cascata' },
  { kw: 'landfall', label: 'Terraferma' },
  { kw: 'flashback', label: 'Flashback' },
  { kw: 'convoke', label: 'Convocazione' },
];

const SCRYFALL_LANG_MAP: Record<string, string> = {
  it: 'IT',
  en: 'EN',
  de: 'DE',
  fr: 'FR',
  es: 'ES',
  pt: 'PT',
  ja: 'JP',
  ko: 'KR',
  ru: 'RU',
  zhs: 'CN',
  zht: 'CN',
};

function mapScryfallLang(lang?: string, fallback = 'EN'): string {
  if (!lang) return fallback;
  return SCRYFALL_LANG_MAP[lang.toLowerCase()] || lang.toUpperCase().slice(0, 2) || fallback;
}

const SORT_MAP: Record<string, { order: string; dir: string; label: string }> = {
  edhrec: { order: 'edhrec', dir: 'asc', label: 'Popolarità EDHREC' },
  nameAsc: { order: 'name', dir: 'asc', label: 'Nome A–Z' },
  eurAsc: { order: 'eur', dir: 'asc', label: 'Prezzo EUR ↑' },
  eurDesc: { order: 'eur', dir: 'desc', label: 'Prezzo EUR ↓' },
  cmcAsc: { order: 'cmc', dir: 'asc', label: 'Mana Value ↑' },
  releasedDesc: { order: 'released', dir: 'desc', label: 'Più recenti' },
  rarityDesc: { order: 'rarity', dir: 'desc', label: 'Rarità ↓' },
};

export const SearchPage: React.FC = () => {
  const collection = useVaultStore((s) => s.collection);
  const albums = useVaultStore((s) => s.meta.albums);
  const albumTreeOptions = useMemo(() => flattenFolderTreeOptions(albums), [albums]);
  const wishlists = useVaultStore((s) => s.meta.wishlists);
  const decks = useVaultStore((s) => s.decks);
  const priceSettings = useVaultStore((s) => s.meta.priceSettings);
  const addCard = useVaultStore((s) => s.addCard);
  const addWishlistItem = useVaultStore((s) => s.addWishlistItem);
  const addCardToDeck = useVaultStore((s) => s.addCardToDeck);
  const addToast = useVaultStore((s) => s.addToast);

  const [sets, setSets] = useState<ScryfallSetInfo[]>([]);
  const [loadingSets, setLoadingSets] = useState(true);

  // All v1 search criteria
  const [name, setName] = useState('');
  const [oracle, setOracle] = useState('');
  const [selectedTypes, setSelectedTypes] = useState<string[]>([]);
  const [subtypes, setSubtypes] = useState('');
  const [selectedSet, setSelectedSet] = useState('');
  const [manualSetCode, setManualSetCode] = useState('');
  const [format, setFormat] = useState('');
  const [legalityStatus, setLegalityStatus] = useState<'f' | 'banned' | 'restricted'>('f');
  const [colors, setColors] = useState<string[]>([]);
  const [colorMode, setColorMode] = useState<'atLeast' | 'exact' | 'commanderId' | 'atMost' | 'multicolor'>('commanderId');
  const [rarities, setRarities] = useState<string[]>([]);
  const [cmcMin, setCmcMin] = useState('');
  const [cmcMax, setCmcMax] = useState('');
  const [manaSymbols, setManaSymbols] = useState('');
  const [priceMin, setPriceMin] = useState('');
  const [priceMax, setPriceMax] = useState('');
  const [powerMin, setPowerMin] = useState('');
  const [toughnessMin, setToughnessMin] = useState('');
  const [artist, setArtist] = useState('');
  const [selectedKws, setSelectedKws] = useState<string[]>([]);

  // 5 Special Flags
  const [flagCommander, setFlagCommander] = useState(false);
  const [flagFoil, setFlagFoil] = useState(false);
  const [flagFullArt, setFlagFullArt] = useState(false);
  const [flagDfc, setFlagDfc] = useState(false);
  const [flagItalianOnly, setFlagItalianOnly] = useState(false);

  // Ownership, Sort & 3 Quick-Add Targets
  const [ownershipFilter, setOwnershipFilter] = useState<'all' | 'owned' | 'missing'>('all');
  const [sortKey, setSortKey] = useState<keyof typeof SORT_MAP>('edhrec');
  const [targetAlbumId, setTargetAlbumId] = useState(albums[0]?.id || 'album_main');
  const [targetWishlistId, setTargetWishlistId] = useState(wishlists[0]?.id || 'wish_main');
  const [targetDeckId, setTargetDeckId] = useState(decks[0]?.id || '');

  // Results & UI state
  const [results, setResults] = useState<ScryfallCard[]>([]);
  const [totalCards, setTotalCards] = useState(0);
  const [page, setPage] = useState(1);
  const [hasMore, setHasMore] = useState(false);
  const [hasSearched, setHasSearched] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [flippedIds, setFlippedIds] = useState<Set<string>>(new Set());
  const [addingCardKeys, setAddingCardKeys] = useState<Set<string>>(() => new Set());
  const [modalCard, setModalCard] = useState<ScryfallCard | null>(null);
  const searchReqIdRef = useRef(0);
  const searchAbortRef = useRef<AbortController | null>(null);
  const lastQueryRef = useRef('');
  const lastItalianOnlyRef = useRef(false);
  const lastMultilingualRef = useRef(false);
  const lastNameRef = useRef('');
  const lastHasExtraFiltersRef = useRef(false);
  const resultsAnchorRef = useRef<HTMLDivElement | null>(null);
  const scrollTimerRef = useRef<number | null>(null);
  useEffect(() => {
    return () => {
      if (scrollTimerRef.current) window.clearTimeout(scrollTimerRef.current);
    };
  }, []);
  const { isCompactViewport } = useDeviceMode();
  const [mobileAdvancedOpen, setMobileAdvancedOpen] = useState(() => !isCompactViewport);
  const advancedFilterCount =
    (selectedSet || manualSetCode.trim() ? 1 : 0) +
    (format ? 1 : 0) +
    colors.length +
    rarities.length +
    selectedTypes.length +
    (subtypes.trim() ? 1 : 0) +
    (cmcMin || cmcMax || manaSymbols.trim() ? 1 : 0) +
    (priceMin || priceMax ? 1 : 0) +
    (powerMin || toughnessMin || artist.trim() ? 1 : 0) +
    selectedKws.length +
    Number(flagCommander) +
    Number(flagFoil) +
    Number(flagFullArt) +
    Number(flagDfc) +
    Number(flagItalianOnly);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    fetchScryfallSets()
      .then((list) => {
        if (mountedRef.current) setSets(list);
      })
      .catch(() => {
        // non-fatal: manual set code input remains available
      })
      .finally(() => {
        if (mountedRef.current) setLoadingSets(false);
      });
    return () => {
      mountedRef.current = false;
      searchAbortRef.current?.abort();
    };
  }, []);

  useEffect(() => {
    if (!albums.some((a) => a.id === targetAlbumId) && albums[0]) {
      setTargetAlbumId(albums[0].id);
    }
  }, [albums, targetAlbumId]);

  useEffect(() => {
    if (!wishlists.some((w) => w.id === targetWishlistId) && wishlists[0]) {
      setTargetWishlistId(wishlists[0].id);
    }
  }, [wishlists, targetWishlistId]);

  useEffect(() => {
    if ((!targetDeckId || !decks.some((d) => d.id === targetDeckId)) && decks[0]) {
      setTargetDeckId(decks[0].id);
    }
  }, [decks, targetDeckId]);

  const ownedQtyByName = useMemo(() => {
    const m = new Map<string, number>();
    for (const c of collection) {
      const k = normalizeCardName(c.name);
      const q = c.qty || 1;
      m.set(k, (m.get(k) || 0) + q);
      if (k.includes('//')) {
        const front = k.split('//')[0].trim();
        if (front && front !== k) m.set(front, (m.get(front) || 0) + q);
      }
    }
    return m;
  }, [collection]);

  // Live Query Preview (updates BEFORE submitting!)
  const liveQuery = useMemo(() => {
    const parts: string[] = ['game:paper'];
    if (name.trim()) parts.push(buildSafeScryfallNameQuery(name));
    if (oracle.trim()) {
      const oTrim = oracle.trim();
      if (oTrim.length >= 3 && oTrim.startsWith('"') && oTrim.endsWith('"')) {
        parts.push(`o:"${oTrim.slice(1, -1).replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`);
      } else {
        // Split multi-word oracle input into individual o: tokens so "draw treasure" matches cards mentioning both anywhere
        const oTokens = oTrim.split(/\s+/).filter(Boolean);
        for (const tok of oTokens) {
          const negated = tok.startsWith('-') && tok.length > 1;
          const body = (negated ? tok.slice(1) : tok).replace(/\\/g, '\\\\').replace(/"/g, '\\"');
          if (!body) continue;
          const safe = /[^a-zA-Z0-9'+-]/.test(body) ? `"${body}"` : body;
          parts.push(`${negated ? '-o:' : 'o:'}${safe}`);
        }
      }
    }
    for (const t of selectedTypes) parts.push(`t:${t}`);
    for (const st of subtypes.split(/[\s,]+/).filter(Boolean)) {
      const negated = st.startsWith('-') && st.length > 1;
      const clean = (negated ? st.slice(1) : st).replace(/[^a-zA-Z0-9'-]/g, '');
      if (clean) parts.push(`${negated ? '-t:' : 't:'}${clean}`);
    }

    const setCode = (manualSetCode.trim() || selectedSet.trim())
      .toLowerCase()
      .replace(/[^a-z0-9]/g, '');
    if (setCode) parts.push(`e:${setCode}`);
    if (format) parts.push(`${legalityStatus}:${format}`);

    if (colorMode === 'multicolor') {
      parts.push('c:m');
      const wubrg = colors.filter((c) => c !== 'C');
      if (wubrg.length) parts.push(`c>=${wubrg.join('').toLowerCase()}`);
    } else if (colors.length) {
      const isColorless = colors.includes('C');
      const colStr = isColorless ? 'c' : colors.join('').toLowerCase();
      if (colorMode === 'atLeast') parts.push(isColorless ? 'c=c' : `c>=${colStr}`);
      else if (colorMode === 'exact') parts.push(`c=${colStr}`);
      else if (colorMode === 'commanderId') parts.push(isColorless ? 'id=c' : `id<=${colStr}`);
      else if (colorMode === 'atMost') parts.push(isColorless ? 'c=c' : `c<=${colStr}`);
    }

    if (rarities.length === 1) parts.push(`r:${rarities[0]}`);
    else if (rarities.length > 1) parts.push(`(${rarities.map((r) => `r:${r}`).join(' or ')})`);

    const safeNumeric = (val: string, allowNegative = false): string => {
      const t = val.trim().replace(',', '.');
      if (!t) return '';
      const n = Number(t);
      return Number.isFinite(n) && (allowNegative || n >= 0) ? String(n) : '';
    };
    const safeCmcMin = safeNumeric(cmcMin);
    const safeCmcMax = safeNumeric(cmcMax);
    if (safeCmcMin && safeCmcMax && safeCmcMin === safeCmcMax) {
      parts.push(`mv=${safeCmcMin}`);
    } else {
      if (safeCmcMin) parts.push(`mv>=${safeCmcMin}`);
      if (safeCmcMax) parts.push(`mv<=${safeCmcMax}`);
    }

    const rawManaTrim = manaSymbols.trim();
    const manaExact = rawManaTrim.startsWith('=');
    const cleanMana = (manaExact ? rawManaTrim.slice(1) : rawManaTrim).replace(/[^a-zA-Z0-9{}/]/g, '');
    if (cleanMana) parts.push(`${manaExact ? 'm=' : 'm:'}${cleanMana}`);
    const safePriceMin = safeNumeric(priceMin);
    const safePriceMax = safeNumeric(priceMax);
    const safePowerMin = safeNumeric(powerMin, true);
    const safeToughnessMin = safeNumeric(toughnessMin, true);
    if (safePriceMin) parts.push(`eur>=${safePriceMin}`);
    if (safePriceMax) parts.push(`eur<=${safePriceMax}`);
    if (safePowerMin) parts.push(`pow>=${safePowerMin}`);
    if (safeToughnessMin) parts.push(`tou>=${safeToughnessMin}`);
    if (artist.trim()) parts.push(`a:"${artist.trim().replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`);

    for (const kw of selectedKws) {
      parts.push(kw.includes(' ') ? `kw:"${kw}"` : `kw:${kw}`);
    }

    if (flagCommander) parts.push('is:commander');
    if (flagFoil) parts.push('is:foil');
    if (flagFullArt) parts.push('(is:fullart or border:borderless)');
    if (flagDfc) parts.push('is:dfc');
    if (flagItalianOnly) parts.push('lang:it');

    return parts.join(' ');
  }, [
    name, oracle, selectedTypes, subtypes, manualSetCode, selectedSet, format, legalityStatus,
    colors, colorMode, rarities, cmcMin, cmcMax, manaSymbols, priceMin, priceMax,
    powerMin, toughnessMin, artist, selectedKws, flagCommander, flagFoil, flagFullArt, flagDfc, flagItalianOnly,
  ]);

  const runSearch = async (
    nextPage = 1,
    append = false,
    overrideSort?: keyof typeof SORT_MAP,
    reuseLastQuery = false
  ) => {
    searchAbortRef.current?.abort();
    const controller = new AbortController();
    searchAbortRef.current = controller;
    const reqId = ++searchReqIdRef.current;
    const activeSortKey = overrideSort || sortKey;
    const sDef = SORT_MAP[activeSortKey] || SORT_MAP.edhrec;
    // When paginating or re-sorting results, reuse the exact query that produced page 1
    const hasSavedQuery = Boolean((append || reuseLastQuery) && lastQueryRef.current);
    const queryToRun = hasSavedQuery ? lastQueryRef.current : liveQuery;
    const italianOnlyToRun = hasSavedQuery ? lastItalianOnlyRef.current : flagItalianOnly;
    const liveHasExtraFilters = Boolean(
      oracle.trim() ||
      selectedTypes.length ||
      subtypes.trim() ||
      manualSetCode.trim() ||
      selectedSet.trim() ||
      format ||
      colors.length ||
      colorMode === 'multicolor' ||
      rarities.length ||
      cmcMin.trim() ||
      cmcMax.trim() ||
      manaSymbols.trim() ||
      priceMin.trim() ||
      priceMax.trim() ||
      powerMin.trim() ||
      toughnessMin.trim() ||
      artist.trim() ||
      selectedKws.length ||
      flagCommander ||
      flagFoil ||
      flagFullArt ||
      flagDfc
    );
    const nameToRun = hasSavedQuery ? lastNameRef.current : name;
    const hasExtraFilters = hasSavedQuery ? lastHasExtraFiltersRef.current : liveHasExtraFilters;
    if (!append) {
      lastQueryRef.current = queryToRun;
      lastItalianOnlyRef.current = italianOnlyToRun;
      lastMultilingualRef.current = false;
      lastNameRef.current = nameToRun;
      lastHasExtraFiltersRef.current = hasExtraFilters;
      setFlippedIds(new Set());
    }
    setLoading(true);
    setError(null);
    setHasSearched(true);
    try {
      // Reuse multilingual flag on pagination/re-sort after an Italian-name fallback so page 2+ never returns 0 results!
      const useMultilingualInitial = (append || reuseLastQuery) && lastMultilingualRef.current;
      let res = await searchScryfall(queryToRun, {
        page: nextPage,
        order: sDef.order,
        dir: sDef.dir,
        unique: 'cards',
        includeMultilingual: useMultilingualInitial,
        signal: controller.signal,
      });
      if (!mountedRef.current || reqId !== searchReqIdRef.current) return;

      let pageData = res.data;
      let total = res.total_cards;
      let more = res.has_more;

      if (
        !append &&
        !italianOnlyToRun &&
        !useMultilingualInitial &&
        pageData.length === 0 &&
        nameToRun.trim().length >= 2
      ) {
        const multiRes = await searchScryfall(queryToRun, {
          page: nextPage,
          order: sDef.order,
          dir: sDef.dir,
          unique: 'cards',
          includeMultilingual: true,
          signal: controller.signal,
        });
        if (!mountedRef.current || reqId !== searchReqIdRef.current) return;
        res = multiRes;
        pageData = multiRes.data;
        total = multiRes.total_cards;
        more = multiRes.has_more;
        if (pageData.length > 0) {
          lastMultilingualRef.current = true;
        }
      }

      // Smart fallback & exact-match rescue/ranking when searching by card name on page 1
      if (!append && nameToRun.trim().length >= 2) {
        if (pageData.length === 0 && !hasExtraFilters) {
          const fallbackCards = await searchCardsByName(nameToRun, {
            extraFilter: italianOnlyToRun ? 'game:paper lang:it' : 'game:paper',
            includeMultilingual: !italianOnlyToRun,
            signal: controller.signal,
          });
          if (!mountedRef.current || reqId !== searchReqIdRef.current) return;
          pageData = fallbackCards;
          total = fallbackCards.length;
          more = false;
        } else if (pageData.length > 0 && activeSortKey === 'edhrec') {
          const normNeedle = normalizeCardName(nameToRun);
          const hasExactOnPage = pageData.some(
            (c) =>
              normalizeCardName(c.name) === normNeedle ||
              (c.printed_name ? normalizeCardName(c.printed_name) === normNeedle : false)
          );
          if (!hasExactOnPage && more) {
            try {
              const escaped = nameToRun.trim().replace(/^"(.*)"$/, '$1').replace(/\\/g, '\\\\').replace(/"/g, '\\"');
              const exactRes = await searchScryfall(`!"${escaped}" game:paper`, {
                unique: 'cards',
                includeMultilingual: lastMultilingualRef.current || italianOnlyToRun,
                signal: controller.signal,
              });
              if (mountedRef.current && reqId === searchReqIdRef.current && exactRes.data.length > 0) {
                const seenIds = new Set(pageData.map((c) => c.id));
                const rescued = exactRes.data.filter((c) => !seenIds.has(c.id));
                if (rescued.length > 0) pageData = [...rescued, ...pageData];
              }
            } catch (rescueErr) {
              if (isAbortError(rescueErr)) throw rescueErr;
            }
          }
          pageData = rankCardSearchResults(pageData, nameToRun);
        }
      }

      setResults((prev) => {
        if (!append) return pageData;
        const seenIds = new Set(prev.map((c) => c.id));
        return [...prev, ...pageData.filter((c) => !seenIds.has(c.id))];
      });
      setTotalCards(total);
      setHasMore(more);
      setPage(nextPage);
    } catch (err) {
      if (!mountedRef.current || reqId !== searchReqIdRef.current || isAbortError(err)) return;
      setError((err as Error).message || 'Errore ricerca Scryfall');
      if (!append) {
        setResults([]);
        setTotalCards(0);
        setHasMore(false);
        setPage(1);
      }
    } finally {
      if (mountedRef.current && reqId === searchReqIdRef.current) {
        setLoading(false);
      }
    }
  };

  const toggleColor = (col: string) => {
    setColors((prev) => {
      if (col === 'C') return prev.includes('C') ? [] : ['C'];
      const withoutC = prev.filter((x) => x !== 'C');
      return withoutC.includes(col) ? withoutC.filter((x) => x !== col) : [...withoutC, col];
    });
  };

  const handleReset = () => {
    searchAbortRef.current?.abort();
    searchReqIdRef.current++;
    lastQueryRef.current = '';
    lastItalianOnlyRef.current = false;
    lastMultilingualRef.current = false;
    setName('');
    setOracle('');
    setSelectedTypes([]);
    setSubtypes('');
    setSelectedSet('');
    setManualSetCode('');
    setFormat('');
    setLegalityStatus('f');
    setColors([]);
    setColorMode('commanderId');
    setRarities([]);
    setCmcMin('');
    setCmcMax('');
    setManaSymbols('');
    setPriceMin('');
    setPriceMax('');
    setPowerMin('');
    setToughnessMin('');
    setArtist('');
    setSelectedKws([]);
    setFlagCommander(false);
    setFlagFoil(false);
    setFlagFullArt(false);
    setFlagDfc(false);
    setFlagItalianOnly(false);
    setOwnershipFilter('all');
    setSortKey('edhrec');
    setResults([]);
    setTotalCards(0);
    setHasMore(false);
    setPage(1);
    setFlippedIds(new Set());
    setLoading(false);
    setHasSearched(false);
    setError(null);
  };

  const visibleResults = useMemo(() => {
    if (ownershipFilter === 'all') return results;
    return results.filter((c) => {
      const owned = (ownedQtyByName.get(normalizeCardName(c.name)) || 0) > 0;
      return ownershipFilter === 'owned' ? owned : !owned;
    });
  }, [results, ownershipFilter, ownedQtyByName]);

  return (
    <div className="space-y-5">
      <div className="vault-panel rounded-2xl p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h1 className="font-display text-xl sm:text-2xl font-bold text-white flex items-center gap-2">
              <Sparkles className="w-5 h-5 text-indigo-400" /> Ricerca Avanzata Scryfall
            </h1>
            <p className="text-xs text-slate-400">
              {FORMAT_OPTIONS.length} formati, tutti i set, 5 modalità colore, {KEYWORD_CHIPS.length} abilità bilingue, filtri P/T/artista e aggiunta 1-clic.
            </p>
          </div>
          <button
            type="button"
            onClick={handleReset}
            className="px-3 py-1.5 mobile-tablet:py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-xs text-slate-300 flex items-center gap-1 cursor-pointer"
          >
            <RotateCcw className="w-3.5 h-3.5" /> Reset Tutto
          </button>
        </div>

        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (isCompactViewport) {
              setMobileAdvancedOpen(false);
              if (scrollTimerRef.current) window.clearTimeout(scrollTimerRef.current);
              scrollTimerRef.current = window.setTimeout(() => {
                resultsAnchorRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
              }, 80);
            }
            runSearch(1, false);
          }}
          className="space-y-3.5 text-xs"
        >
          {/* Row 1: Name, Oracle, Set Dropdown + Code */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5">
            <input
              type="text"
              aria-label="Nome carta"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Nome carta (IT o EN)..."
              className="px-3 py-2 rounded-xl bg-slate-900 border border-slate-700 text-white"
            />
            <input
              type="text"
              aria-label="Testo Oracle"
              value={oracle}
              onChange={(e) => setOracle(e.target.value)}
              placeholder="Testo Oracle (es. create a treasure)..."
              className="px-3 py-2 rounded-xl bg-slate-900 border border-slate-700 text-white"
            />
            <ScryfallSetSelect
              sets={sets}
              loadingSets={loadingSets}
              value={selectedSet}
              hidden={isCompactViewport && !mobileAdvancedOpen}
              onChange={setSelectedSet}
            />
            <input
              type="text"
              aria-label="Codice set manuale"
              value={manualSetCode}
              onChange={(e) => setManualSetCode(e.target.value)}
              placeholder="Oppure codice set (es. MH3, CMM)"
              className={`px-3 py-2 rounded-xl bg-slate-900 border border-slate-700 text-white uppercase ${isCompactViewport && !mobileAdvancedOpen ? 'hidden' : ''}`}
            />
          </div>

          {isCompactViewport && (
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => setMobileAdvancedOpen((v) => !v)}
                aria-expanded={mobileAdvancedOpen}
                className={`px-3 py-2.5 rounded-xl border text-xs font-semibold flex items-center gap-1.5 cursor-pointer ${
                  mobileAdvancedOpen || advancedFilterCount > 0
                    ? 'bg-indigo-600/20 border-indigo-400/50 text-indigo-100'
                    : 'bg-slate-900 border-slate-700 text-slate-300'
                }`}
              >
                <SlidersHorizontal className="w-3.5 h-3.5" />
                {mobileAdvancedOpen ? 'Nascondi Filtri Avanzati' : 'Filtri Avanzati'}
                {advancedFilterCount > 0 && ` (${advancedFilterCount})`}
              </button>
              {!mobileAdvancedOpen && (
                <button
                  type="submit"
                  disabled={loading}
                  className="flex-1 py-2.5 px-4 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white font-semibold flex items-center justify-center gap-1.5 shadow shadow-indigo-600/25 cursor-pointer"
                >
                  {loading ? <Loader2 className="w-4 h-4 animate-spin" /> : <Search className="w-4 h-4" />}
                  Avvia Ricerca
                </button>
              )}
            </div>
          )}

          {(!isCompactViewport || mobileAdvancedOpen) && (
            <>
          {/* Row 2: Format + Legality, Colors + 5 Color Modes, Multi-Select Rarities */}
          <div className="flex flex-wrap items-center gap-2.5">
            <select
              aria-label="Filtra per formato"
              value={format}
              onChange={(e) => setFormat(e.target.value)}
              className="px-2.5 py-2 rounded-xl bg-slate-900 border border-slate-700 text-slate-200"
            >
              <option value="">Tutti i Formati</option>
              {FORMAT_OPTIONS.map((f) => (
                <option key={f.value} value={f.value}>
                  {f.label}
                </option>
              ))}
            </select>

            {format && (
              <select
                aria-label="Stato di legalità nel formato"
                value={legalityStatus}
                onChange={(e) => setLegalityStatus(e.target.value as typeof legalityStatus)}
                className="px-2.5 py-2 rounded-xl bg-slate-900 border border-slate-700 text-slate-200"
              >
                <option value="f">Legale</option>
                <option value="banned">Bandita</option>
                <option value="restricted">Limitata</option>
              </select>
            )}

            {/* Colors with 5 modes */}
            <div
              role="group"
              aria-label="Filtro colori"
              className="flex flex-wrap items-center gap-1.5 bg-slate-900/70 px-2.5 py-1.5 rounded-xl border border-slate-800"
            >
              <select
                aria-label="Modalità filtro colore"
                value={colorMode}
                onChange={(e) => {
                  const nextMode = e.target.value as typeof colorMode;
                  setColorMode(nextMode);
                  if (nextMode === 'multicolor') {
                    setColors((prev) => prev.filter((x) => x !== 'C'));
                  }
                }}
                className="bg-transparent text-slate-200 text-[11px] focus:outline-none"
              >
                <option value="commanderId">Identità Commander (≤)</option>
                <option value="atLeast">Almeno questi colori (≥)</option>
                <option value="exact">Esattamente (=)</option>
                <option value="atMost">Al massimo (≤)</option>
                <option value="multicolor">Multicolore</option>
              </select>
              {(['W', 'U', 'B', 'R', 'G', 'C'] as const).map((col) => {
                const on = colors.includes(col);
                return (
                  <button
                    key={col}
                    type="button"
                    aria-label={`Colore ${COLOR_LABELS[col]}`}
                    aria-pressed={on}
                    onClick={() => toggleColor(col)}
                    className={`p-0.5 mobile-tablet:p-1.5 rounded-lg border cursor-pointer ${
                      on ? 'bg-indigo-600/35 border-indigo-400' : 'border-transparent opacity-65 hover:opacity-100'
                    }`}
                  >
                    <ManaPip symbol={col} size="md" />
                  </button>
                );
              })}
            </div>

            {/* Multi-select Rarity buttons */}
            <div
              role="group"
              aria-label="Filtro rarità"
              className="flex items-center gap-1 bg-slate-900/70 px-2.5 py-1.5 rounded-xl border border-slate-800"
            >
              {(
                [
                  ['common', 'C'],
                  ['uncommon', 'U'],
                  ['rare', 'R'],
                  ['mythic', 'M'],
                ] as const
              ).map(([val, short]) => {
                const on = rarities.includes(val);
                return (
                  <button
                    key={val}
                    type="button"
                    aria-label={`Rarità ${RARITY_FULL_LABELS[val]}`}
                    aria-pressed={on}
                    onClick={() =>
                      setRarities((p) => (p.includes(val) ? p.filter((x) => x !== val) : [...p, val]))
                    }
                    className={`px-2 py-1 mobile-tablet:px-3 mobile-tablet:py-2 rounded-lg font-bold border cursor-pointer ${
                      on ? 'bg-amber-500/25 border-amber-400 text-amber-200' : 'border-slate-700 text-slate-400'
                    }`}
                  >
                    {short}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Row 3: 9 Type Toggle Buttons + Subtypes */}
          <div className="flex flex-wrap items-center gap-1.5">
            {TYPE_BUTTONS.map((tb) => {
              const on = selectedTypes.includes(tb.value);
              return (
                <button
                  key={tb.value}
                  type="button"
                  aria-pressed={on}
                  onClick={() =>
                    setSelectedTypes((p) =>
                      p.includes(tb.value) ? p.filter((x) => x !== tb.value) : [...p, tb.value]
                    )
                  }
                  className={`px-2.5 py-1 mobile-tablet:px-3 mobile-tablet:py-2 rounded-lg border font-medium cursor-pointer ${
                    on
                      ? 'bg-indigo-600/30 border-indigo-400 text-indigo-100'
                      : 'bg-slate-900 border-slate-800 text-slate-400 hover:text-white'
                  }`}
                >
                  {tb.label}
                </button>
              );
            })}
            <input
              type="text"
              aria-label="Sottotipi o tribù"
              value={subtypes}
              onChange={(e) => setSubtypes(e.target.value)}
              placeholder="Sottotipi / Tribù (es. elf, dragon, equipment)"
              className="px-3 py-1.5 rounded-lg bg-slate-900 border border-slate-700 text-white flex-1 min-w-[200px] phone:w-full phone:min-w-0"
            />
          </div>

          {/* Row 4: CMC Min/Max, Exact Mana, Price Min/Max, P/T, Artist */}
          <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-8 gap-2">
            <input
              type="number"
              inputMode="numeric"
              min="0"
              aria-label="Costo di mana minimo (CMC)"
              value={cmcMin}
              onChange={(e) => setCmcMin(e.target.value)}
              placeholder="CMC min"
              className="px-2.5 py-1.5 rounded-xl bg-slate-900 border border-slate-700 text-white"
            />
            <input
              type="number"
              inputMode="numeric"
              min="0"
              aria-label="Costo di mana massimo (CMC)"
              value={cmcMax}
              onChange={(e) => setCmcMax(e.target.value)}
              placeholder="CMC max"
              className="px-2.5 py-1.5 rounded-xl bg-slate-900 border border-slate-700 text-white"
            />
            <input
              type="text"
              aria-label="Simboli di mana esatti"
              value={manaSymbols}
              onChange={(e) => setManaSymbols(e.target.value)}
              placeholder="Mana esatto {U}{U}"
              className="px-2.5 py-1.5 rounded-xl bg-slate-900 border border-slate-700 text-white"
            />
            <input
              type="number"
              inputMode="decimal"
              min="0"
              step="0.5"
              aria-label="Prezzo minimo in euro"
              value={priceMin}
              onChange={(e) => setPriceMin(e.target.value)}
              placeholder="€ min"
              className="px-2.5 py-1.5 rounded-xl bg-slate-900 border border-slate-700 text-white"
            />
            <input
              type="number"
              inputMode="decimal"
              min="0"
              step="0.5"
              aria-label="Prezzo massimo in euro"
              value={priceMax}
              onChange={(e) => setPriceMax(e.target.value)}
              placeholder="€ max"
              className="px-2.5 py-1.5 rounded-xl bg-slate-900 border border-slate-700 text-white"
            />
            <input
              type="number"
              inputMode="numeric"
              min="0"
              aria-label="Forza minima"
              value={powerMin}
              onChange={(e) => setPowerMin(e.target.value)}
              placeholder="Forza ≥"
              className="px-2.5 py-1.5 rounded-xl bg-slate-900 border border-slate-700 text-white"
            />
            <input
              type="number"
              inputMode="numeric"
              min="0"
              aria-label="Costituzione minima"
              value={toughnessMin}
              onChange={(e) => setToughnessMin(e.target.value)}
              placeholder="Costit. ≥"
              className="px-2.5 py-1.5 rounded-xl bg-slate-900 border border-slate-700 text-white"
            />
            <input
              type="text"
              aria-label="Filtra per artista"
              value={artist}
              onChange={(e) => setArtist(e.target.value)}
              placeholder="Artista..."
              className="px-2.5 py-1.5 rounded-xl bg-slate-900 border border-slate-700 text-white"
            />
          </div>

          {/* Row 5: 5 Special Flag Checkboxes */}
          <div className="flex flex-wrap items-center gap-4 mobile-tablet:gap-y-2 text-[11px] text-slate-300">
            <label className="flex items-center gap-1.5 cursor-pointer mobile-tablet:py-1">
              <input type="checkbox" checked={flagCommander} onChange={(e) => setFlagCommander(e.target.checked)} className="accent-indigo-500 mobile-tablet:w-4 mobile-tablet:h-4" />
              ★ Può essere Comandante
            </label>
            <label className="flex items-center gap-1.5 cursor-pointer mobile-tablet:py-1">
              <input type="checkbox" checked={flagFoil} onChange={(e) => setFlagFoil(e.target.checked)} className="accent-indigo-500 mobile-tablet:w-4 mobile-tablet:h-4" />
              ✨ Disponibile Foil
            </label>
            <label className="flex items-center gap-1.5 cursor-pointer mobile-tablet:py-1">
              <input type="checkbox" checked={flagFullArt} onChange={(e) => setFlagFullArt(e.target.checked)} className="accent-indigo-500 mobile-tablet:w-4 mobile-tablet:h-4" />
              🖼️ Full Art / Borderless
            </label>
            <label className="flex items-center gap-1.5 cursor-pointer mobile-tablet:py-1">
              <input type="checkbox" checked={flagDfc} onChange={(e) => setFlagDfc(e.target.checked)} className="accent-indigo-500 mobile-tablet:w-4 mobile-tablet:h-4" />
              🔄 Doppia Faccia (DFC)
            </label>
            <label className="flex items-center gap-1.5 cursor-pointer mobile-tablet:py-1">
              <input type="checkbox" checked={flagItalianOnly} onChange={(e) => setFlagItalianOnly(e.target.checked)} className="accent-indigo-500 mobile-tablet:w-4 mobile-tablet:h-4" />
              🇮🇹 Solo stampa Italiana
            </label>
          </div>

          {/* Row 6: 20 Bilingual Keyword Chips */}
          <div className="flex flex-wrap gap-1.5 av-scroll-tabs">
            {KEYWORD_CHIPS.map((ab) => {
              const active = selectedKws.includes(ab.kw);
              return (
                <button
                  key={ab.kw}
                  type="button"
                  aria-pressed={active}
                  onClick={() =>
                    setSelectedKws((prev) =>
                      prev.includes(ab.kw) ? prev.filter((x) => x !== ab.kw) : [...prev, ab.kw]
                    )
                  }
                  className={`px-2.5 py-1 mobile-tablet:px-3 mobile-tablet:py-2 rounded-full text-[11px] border transition cursor-pointer ${
                    active
                      ? 'bg-indigo-600/30 border-indigo-400 text-indigo-100'
                      : 'bg-slate-900/70 border-slate-800 text-slate-400 hover:text-slate-200'
                  }`}
                >
                  {ab.label}
                </button>
              );
            })}
          </div>
            </>
          )}

          {/* Row 7: Live Query Preview + Sort + Ownership + 3 Quick-Add Targets + Submit */}
          <div className="p-3 rounded-xl bg-slate-900/80 border border-slate-800 space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="text-[11px] text-slate-400 truncate max-w-full">
                Query live: <code className="text-indigo-300">{liveQuery}</code>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <select
                  aria-label="Ordina risultati Scryfall"
                  value={sortKey}
                  onChange={(e) => {
                    const next = e.target.value as keyof typeof SORT_MAP;
                    setSortKey(next);
                    if (hasSearched) runSearch(1, false, next, true);
                  }}
                  className="px-2.5 py-1.5 rounded-lg bg-slate-950 border border-slate-700 text-slate-200"
                >
                  {Object.entries(SORT_MAP).map(([k, v]) => (
                    <option key={k} value={k}>
                      Ordina: {v.label}
                    </option>
                  ))}
                </select>

                <select
                  aria-label="Filtra risultati per possesso nel Vault"
                  value={ownershipFilter}
                  onChange={(e) => setOwnershipFilter(e.target.value as typeof ownershipFilter)}
                  className="px-2.5 py-1.5 rounded-lg bg-slate-950 border border-slate-700 text-slate-200"
                >
                  <option value="all">Possesso: Tutte</option>
                  <option value="owned">✓ Solo nel Vault</option>
                  <option value="missing">Solo mancanti</option>
                </select>

                <button
                  type="submit"
                  disabled={loading}
                  className="px-5 py-2 phone:w-full phone:justify-center rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white font-semibold flex items-center gap-1.5 shadow shadow-indigo-600/25 cursor-pointer"
                >
                  {loading ? <Loader2 className="w-4 h-4 animate-spin" /> : <Search className="w-4 h-4" />}
                  Avvia Ricerca
                </button>
              </div>
            </div>

            {/* 3 Quick-Add Destinations */}
            <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-slate-800 text-[11px]">
              <span className="text-slate-400 font-semibold">Destinazioni 1-clic:</span>
              <select
                aria-label="Album di destinazione 1-clic"
                value={targetAlbumId}
                onChange={(e) => setTargetAlbumId(e.target.value)}
                className="min-w-0 max-w-full sm:max-w-[220px] px-2 py-1 rounded-lg bg-slate-950 border border-slate-700 text-indigo-200"
              >
                {albumTreeOptions.map(({ item: a, pathLabel }) => (
                  <option key={a.id} value={a.id}>
                    📚 Album: {pathLabel}
                  </option>
                ))}
              </select>
              <select
                aria-label="Wishlist di destinazione 1-clic"
                value={targetWishlistId}
                onChange={(e) => setTargetWishlistId(e.target.value)}
                className="min-w-0 max-w-full sm:max-w-[220px] px-2 py-1 rounded-lg bg-slate-950 border border-slate-700 text-amber-200"
              >
                {wishlists.map((w) => (
                  <option key={w.id} value={w.id}>
                    ⭐ Wishlist: {w.name}
                  </option>
                ))}
              </select>
              {decks.length > 0 && (
                <select
                  aria-label="Mazzo di destinazione 1-clic"
                  value={targetDeckId}
                  onChange={(e) => setTargetDeckId(e.target.value)}
                  className="min-w-0 max-w-full sm:max-w-[220px] px-2 py-1 rounded-lg bg-slate-950 border border-slate-700 text-purple-200"
                >
                  {decks.map((d) => (
                    <option key={d.id} value={d.id}>
                      🃏 Mazzo: {d.name}
                    </option>
                  ))}
                </select>
              )}
              {hasSearched && (
                <span className="ml-auto text-slate-400">
                  {totalCards.toLocaleString('it-IT')} totali • <strong>{visibleResults.length}</strong> visualizzate
                </span>
              )}
            </div>
          </div>
        </form>
      </div>

      {error && (
        <div className="p-4 rounded-2xl bg-rose-500/10 border border-rose-500/30 text-xs text-rose-200">
          {error}
        </div>
      )}

      {!hasSearched && (
        <div className="vault-panel rounded-2xl p-12 text-center space-y-2">
          <Sparkles className="w-8 h-8 text-indigo-400 mx-auto" />
          <p className="text-sm font-semibold text-slate-200">Configura i filtri sopra e premi Avvia Ricerca</p>
          <p className="text-xs text-slate-500">
            Clicca qualsiasi carta trovata per scegliere edizione, foil, condizione e lingua prima di aggiungerla.
          </p>
        </div>
      )}

      {hasSearched && !loading && !error && visibleResults.length === 0 && (
        <div className="vault-panel rounded-2xl p-10 text-center space-y-2">
          <p className="text-sm font-semibold text-slate-200">
            {results.length > 0
              ? 'Nessuna carta visibile con il filtro di possesso attuale.'
              : 'Nessuna carta trovata su Scryfall per i criteri selezionati.'}
          </p>
          <p className="text-xs text-slate-500">
            {results.length > 0
              ? 'Prova a cambiare il filtro "Possesso" in "Tutte".'
              : 'Prova ad allentare qualche filtro (set, formato, colori o fascia prezzo).'}
          </p>
        </div>
      )}

      {/* Results grid */}
      <div ref={resultsAnchorRef} className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 max-lg:md:grid-cols-3 lg:grid-cols-5 gap-3.5 phone:gap-2.5 scroll-mt-20">
        {visibleResults.map((c) => {
          const ownedQty = ownedQtyByName.get(normalizeCardName(c.name)) || 0;
          const price = extractScryfallPriceEur(c, false, priceSettings);
          const backImg = extractScryfallBackImage(c);
          const isFlipped = flippedIds.has(c.id);
          const rar = RARITY_LABELS[(c.rarity || '').toLowerCase()];

          return (
            <div
              key={c.id}
              style={{ contentVisibility: 'auto', containIntrinsicSize: '210px 360px' }}
              className="vault-panel rounded-2xl p-2.5 flex flex-col gap-2 hover:border-indigo-500/50 transition"
            >
              <div className="relative rounded-xl overflow-hidden group">
                <button
                  type="button"
                  onClick={() => setModalCard(c)}
                  className="w-full block cursor-pointer"
                >
                  <img
                    key={`${c.id}-${isFlipped}`}
                    width={240}
                    height={336}
                    src={
                      isFlipped && backImg
                        ? backImg
                        : extractScryfallImage(c, 'normal') || getFallbackCardSvg(c.name)
                    }
                    alt={c.name}
                    onError={(e) => handleCardImgError(e, c.name, c.id)}
                    loading="lazy"
                    decoding="async"
                    className="w-full aspect-[5/7] object-cover group-hover:scale-[1.02] transition"
                  />
                </button>

                {ownedQty > 0 && (
                  <span className="absolute top-1.5 right-1.5 px-1.5 py-0.5 rounded-md bg-emerald-600/90 text-[10px] font-bold text-white shadow">
                    ✓ Vault ({ownedQty}x)
                  </span>
                )}
                {backImg && (
                  <button
                    type="button"
                    aria-label="Gira carta (DFC)"
                    aria-pressed={isFlipped}
                    title="Gira Carta (DFC)"
                    onClick={() =>
                      setFlippedIds((prev) => {
                        const next = new Set(prev);
                        if (next.has(c.id)) next.delete(c.id);
                        else next.add(c.id);
                        return next;
                      })
                    }
                    className="absolute top-1.5 left-1.5 p-1.5 mobile-tablet:p-2.5 rounded-lg bg-black/80 hover:bg-indigo-600 text-white cursor-pointer"
                  >
                    <RotateCw className="w-3 h-3 mobile-tablet:w-4 mobile-tablet:h-4" />
                  </button>
                )}
              </div>

              <div className="space-y-1 flex-1">
                <button
                  type="button"
                  onClick={() => setModalCard(c)}
                  className="text-left text-xs font-semibold text-white hover:text-indigo-300 truncate w-full cursor-pointer"
                  title={c.name}
                >
                  {c.printed_name || c.name}
                </button>
                <div className="text-[10px] text-slate-400 truncate">{c.type_line}</div>
                <div className="flex items-center justify-between text-[11px]">
                  <ManaCost cost={extractScryfallManaCost(c)} size="xs" />
                  <span className="text-emerald-300 font-bold">
                    {price > 0 ? formatEur(price) : 'N/D'}
                  </span>
                </div>
                <div className="flex flex-wrap items-center justify-between gap-1 text-[10px]">
                  <span className="flex items-center gap-1 min-w-0">
                    <span className="font-mono uppercase text-slate-400">{c.set}</span>
                    {rar && <span className={`font-bold truncate ${rar.color}`}>{rar.label}</span>}
                  </span>
                  <span className="flex items-center gap-1.5 shrink-0">
                    <a
                      href={
                        sanitizeDomainHttpsUrl(c.purchase_uris?.cardmarket, ['cardmarket.com']) ||
                        buildCardmarketSearchUrl(
                          c.name,
                          c.set_name,
                          c.layout,
                          mapScryfallLang(c.lang, 'EN'),
                          c.set
                        )
                      }
                      target="_blank"
                      rel="noopener noreferrer"
                      aria-label={`Apri ${c.name} su Cardmarket`}
                      className="text-blue-300 hover:underline inline-flex items-center mobile-tablet:px-1 mobile-tablet:py-1"
                    >
                      CM<ExternalLink className="w-2.5 h-2.5" />
                    </a>
                    <a
                      href={sanitizeDomainHttpsUrl(c.related_uris?.edhrec, ['edhrec.com']) || buildEdhrecUrl(c.name)}
                      target="_blank"
                      rel="noopener noreferrer"
                      aria-label={`Apri ${c.name} su EDHREC`}
                      className="text-purple-300 hover:underline inline-flex items-center mobile-tablet:px-1 mobile-tablet:py-1"
                    >
                      EDH<ExternalLink className="w-2.5 h-2.5" />
                    </a>
                  </span>
                </div>
              </div>

              <div className="grid grid-cols-3 gap-1 pt-1">
                <button
                  type="button"
                  disabled={addingCardKeys.has(`vault:${c.id}`)}
                  onClick={async () => {
                    const key = `vault:${c.id}`;
                    if (addingCardKeys.has(key)) return;
                    setAddingCardKeys((prev) => new Set(prev).add(key));
                    try {
                      await addCard({
                        ...scryfallToCardBase(c, false, priceSettings),
                        albumId: targetAlbumId || albums[0]?.id || 'album_main',
                        condition: 'NM',
                        language: mapScryfallLang(c.lang, flagItalianOnly ? 'IT' : 'EN'),
                        qty: 1,
                      });
                      addToast(`"${c.name}" aggiunta in Collezione!`, 'success');
                    } catch {
                      // Error toast already emitted by useVaultStore.addCard
                    } finally {
                      setAddingCardKeys((prev) => {
                        const next = new Set(prev);
                        next.delete(key);
                        return next;
                      });
                    }
                  }}
                  className="py-1.5 mobile-tablet:py-2 phone:flex-col rounded-lg bg-indigo-600/25 hover:bg-indigo-600/45 disabled:opacity-50 text-indigo-200 text-[10px] font-semibold flex items-center justify-center gap-0.5 cursor-pointer"
                >
                  <Plus className="w-3 h-3" /> Vault
                </button>
                <button
                  type="button"
                  disabled={addingCardKeys.has(`wish:${c.id}`)}
                  onClick={async () => {
                    const key = `wish:${c.id}`;
                    if (addingCardKeys.has(key)) return;
                    setAddingCardKeys((prev) => new Set(prev).add(key));
                    try {
                      await addWishlistItem({
                        ...scryfallToWishlistBase(
                          c,
                          targetWishlistId || wishlists[0]?.id || 'wish_main',
                          1,
                          priceSettings
                        ),
                        language: mapScryfallLang(c.lang, flagItalianOnly ? 'IT' : 'EN'),
                      });
                      addToast(`"${c.name}" aggiunta alla Wishlist!`, 'success');
                    } catch {
                      // Error toast already emitted by useVaultStore.addWishlistItem
                    } finally {
                      setAddingCardKeys((prev) => {
                        const next = new Set(prev);
                        next.delete(key);
                        return next;
                      });
                    }
                  }}
                  className="py-1.5 mobile-tablet:py-2 phone:flex-col rounded-lg bg-amber-500/15 hover:bg-amber-500/30 disabled:opacity-50 text-amber-200 text-[10px] font-semibold flex items-center justify-center gap-0.5 cursor-pointer"
                >
                  <Star className="w-3 h-3" /> Wish
                </button>
                {decks.length > 0 ? (
                  <button
                    type="button"
                    disabled={addingCardKeys.has(`deck:${c.id}`)}
                    onClick={async () => {
                      const key = `deck:${c.id}`;
                      if (addingCardKeys.has(key)) return;
                      const deckId = targetDeckId || decks[0]?.id;
                      const targetDeck = useVaultStore.getState().decks.find((d) => d.id === deckId);
                      if (!targetDeck) return;

                      const deckCard = scryfallToDeckCard(c, 1, priceSettings);
                      const cardKey = getDeckCardMatchKey(deckCard);
                      const cmdKeys = new Set<string>();
                      let existingCopies = 0;
                      const countZoneCard = (entry: { name: string; layout?: string; qty?: number }, isCmd: boolean) => {
                        const ek = getDeckCardMatchKey(entry);
                        if (ek === cardKey) {
                          existingCopies += Math.max(1, entry.qty || 1);
                          if (isCmd) cmdKeys.add(ek);
                        }
                      };
                      if (targetDeck.commander) countZoneCard(targetDeck.commander, true);
                      if (targetDeck.partnerCommander) countZoneCard(targetDeck.partnerCommander, true);
                      for (const mc of targetDeck.mainboard) countZoneCard(mc, false);
                      for (const scCard of targetDeck.sideboard || []) countZoneCard(scCard, false);

                      if (cmdKeys.has(cardKey)) {
                        addToast(`"${c.name}" è già Comandante nel mazzo "${targetDeck.name}".`, 'warning');
                        return;
                      }
                      const maxAllowed = getMaxAllowedCopiesForCard(deckCard, targetDeck.format);
                      if (existingCopies + 1 > maxAllowed) {
                        addToast(
                          `Limite copie raggiunto per "${c.name}" (${existingCopies}/${maxAllowed}x in ${targetDeck.format}).`,
                          'warning'
                        );
                        return;
                      }

                      const issues = getCardLegalityIssues(
                        { ...deckCard, id: 'preview', qty: existingCopies + 1 },
                        targetDeck,
                        { isCommanderSlot: false }
                      );

                      setAddingCardKeys((prev) => new Set(prev).add(key));
                      try {
                        await addCardToDeck(targetDeck.id, deckCard, 'mainboard');
                        const warnReasons: string[] = [];
                        if (issues.banned) warnReasons.push(`bandita in ${targetDeck.format}`);
                        else if (issues.notLegal) warnReasons.push(`non legale in ${targetDeck.format}`);
                        if (issues.colorViolation) warnReasons.push('fuori identità colore del Comandante');
                        if (warnReasons.length > 0) {
                          addToast(
                            `"${c.name}" aggiunta a "${targetDeck.name}" — Attenzione: ${warnReasons.join(', ')}.`,
                            'warning'
                          );
                        } else {
                          addToast(`"${c.name}" aggiunta al mazzo "${targetDeck.name}"!`, 'success');
                        }
                      } catch {
                        // Error toast already emitted by useVaultStore.addCardToDeck
                      } finally {
                        setAddingCardKeys((prev) => {
                          const next = new Set(prev);
                          next.delete(key);
                          return next;
                        });
                      }
                    }}
                    className="py-1.5 mobile-tablet:py-2 phone:flex-col rounded-lg bg-purple-500/20 hover:bg-purple-500/35 disabled:opacity-50 text-purple-200 text-[10px] font-semibold flex items-center justify-center gap-0.5 cursor-pointer"
                  >
                    <Layers className="w-3 h-3" /> Mazzo
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => setModalCard(c)}
                    className="py-1.5 mobile-tablet:py-2 rounded-lg bg-slate-800 text-slate-300 text-[10px] cursor-pointer"
                  >
                    ⚙ Opz.
                  </button>
                )}
              </div>
            </div>
          );
        })}
      </div>

      {hasMore && (
        <div className="flex justify-center pt-2">
          <button
            type="button"
            disabled={loading}
            onClick={() => runSearch(page + 1, true)}
            className="px-6 py-2.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-100 text-xs font-semibold cursor-pointer"
          >
            {loading ? 'Caricamento...' : 'Carica altre carte'}
          </button>
        </div>
      )}

      {modalCard && (
        <CardAddModal
          open={true}
          onClose={() => setModalCard(null)}
          prefillCard={modalCard}
          defaultAlbumId={targetAlbumId}
          defaultWishlistId={targetWishlistId}
        />
      )}
    </div>
  );
};

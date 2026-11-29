import React, { useEffect, useMemo, useState } from 'react';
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
} from 'lucide-react';
import { useVaultStore } from '../store/useVaultStore';
import type { Album, CardRecord } from '../types/mtg';
import {
  CONDITION_OPTIONS,
  RARITY_LABELS,
  buildCardmarketSearchUrl,
  computePriceDelta,
  formatEur,
  getCardColorCategory,
  getCardImageUrl,
  getFallbackCardSvg,
  getPrimaryCardTypeLabel,
  handleCardImgError,
  normalizeCardName,
  resolveColorHex,
} from '../lib/mtgUtils';
import {
  extractScryfallImage,
  extractScryfallPriceEur,
  scryfallToCardBase,
  searchScryfall,
  type ScryfallCard,
} from '../lib/scryfall';
import { CardDetailModal } from '../components/CardDetailModal';
import { CardAddModal } from '../components/CardAddModal';
import { SetTrackerModal } from '../components/SetTrackerModal';
import { DuplicatesModal } from '../components/DuplicatesModal';
import { AlbumModal } from '../components/AlbumModal';
import { ConfirmModal } from '../components/ConfirmModal';
import { ManaCost, ManaPip } from '../components/ManaSymbol';

type ViewMode = 'grid' | 'table' | 'binder';
const RARITY_RANK: Record<string, number> = { mythic: 4, rare: 3, uncommon: 2, common: 1 };

export const CollectionPage: React.FC = () => {
  const [searchParams, setSearchParams] = useSearchParams();
  const collection = useVaultStore((s) => s.collection);
  const albums = useVaultStore((s) => s.meta.albums);
  const decks = useVaultStore((s) => s.decks);
  const priceSettings = useVaultStore((s) => s.meta.priceSettings);
  const addCard = useVaultStore((s) => s.addCard);
  const updateCard = useVaultStore((s) => s.updateCard);
  const deleteCards = useVaultStore((s) => s.deleteCards);
  const moveCardsToAlbum = useVaultStore((s) => s.moveCardsToAlbum);
  const clearAlbumCards = useVaultStore((s) => s.clearAlbumCards);
  const deleteAlbum = useVaultStore((s) => s.deleteAlbum);
  const addCardToDeck = useVaultStore((s) => s.addCardToDeck);
  const addToast = useVaultStore((s) => s.addToast);

  const [activeAlbum, setActiveAlbum] = useState<string>(searchParams.get('album') || 'ALL');
  const [viewMode, setViewMode] = useState<ViewMode>(
    searchParams.get('view') === 'binder' ? 'binder' : 'grid'
  );
  const [search, setSearch] = useState('');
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

  // Modals
  const [inspectCard, setInspectCard] = useState<CardRecord | null>(null);
  const [addOpen, setAddOpen] = useState(false);
  const [addPrefillQuery, setAddPrefillQuery] = useState('');
  const [addPrefillCard, setAddPrefillCard] = useState<ScryfallCard | null>(null);
  const [setTrackerOpen, setSetTrackerOpen] = useState(false);
  const [duplicatesOpen, setDuplicatesOpen] = useState(false);
  const [albumModalOpen, setAlbumModalOpen] = useState(false);
  const [editingAlbum, setEditingAlbum] = useState<Album | null>(null);
  const [confirmState, setConfirmState] = useState<{
    title: string;
    message: string;
    onConfirm: () => void;
  } | null>(null);

  // Binder
  const [binderPage, setBinderPage] = useState(0);

  // Inline Scryfall Unowned Catalog
  const [unownedResults, setUnownedResults] = useState<ScryfallCard[]>([]);
  const [loadingUnowned, setLoadingUnowned] = useState(false);
  const [unownedTargetAlbum, setUnownedTargetAlbum] = useState(albums[0]?.id || 'album_main');

  useEffect(() => {
    const a = searchParams.get('album');
    const v = searchParams.get('view');
    if (a) setActiveAlbum(a);
    if (v === 'binder') setViewMode('binder');
  }, [searchParams]);

  useEffect(() => {
    if (activeAlbum !== 'ALL') setUnownedTargetAlbum(activeAlbum);
    else if (albums[0]) setUnownedTargetAlbum(albums[0].id);
  }, [activeAlbum, albums]);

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

  const albumNameById = useMemo(() => new Map(albums.map((a) => [a.id, a.name])), [albums]);
  const ownedNames = useMemo(
    () => new Set(collection.map((c) => normalizeCardName(c.name))),
    [collection]
  );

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

  // Inline Scryfall search for unowned cards when search >= 2 chars
  useEffect(() => {
    if (search.trim().length < 2) {
      setUnownedResults([]);
      return;
    }
    let alive = true;
    const timer = setTimeout(async () => {
      setLoadingUnowned(true);
      try {
        const res = await searchScryfall(`${search.trim()} game:paper`, {
          order: 'edhrec',
          includeMultilingual: true,
        });
        if (alive) {
          setUnownedResults(
            res.data.filter((sc) => !ownedNames.has(normalizeCardName(sc.name))).slice(0, 15)
          );
        }
      } catch {
        if (alive) setUnownedResults([]);
      } finally {
        if (alive) setLoadingUnowned(false);
      }
    }, 450);
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [search, ownedNames]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return collection
      .filter((c) => {
        if (activeAlbum !== 'ALL' && c.albumId !== activeAlbum) return false;
        if (q) {
          const hay = `${c.name} ${c.printedName || ''} ${c.setCode} ${c.setName || ''} ${c.typeLine || ''} ${c.oracleText || ''} ${c.notes || ''} ${(c.tags || []).join(' ')}`.toLowerCase();
          if (!hay.includes(q)) return false;
        }
        if (colorFilter.length) {
          const cat = getCardColorCategory(c);
          const cardCols = c.colors || [];
          const matchesColor = colorFilter.some((cf) => {
            if (cf === 'M') return cat === 'M';
            if (cf === 'C') return cat === 'C';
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
    search,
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
    if (viewMode !== 'binder') return;
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      if (inspectCard || addOpen || setTrackerOpen || duplicatesOpen || albumModalOpen) return;
      if (e.key === 'ArrowRight') setBinderPage((p) => Math.min(binderTotalPages - 1, p + 1));
      if (e.key === 'ArrowLeft') setBinderPage((p) => Math.max(0, p - 1));
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [viewMode, binderTotalPages, inspectCard, addOpen, setTrackerOpen, duplicatesOpen, albumModalOpen]);

  const activeAlbumObj = albums.find((a) => a.id === activeAlbum) || null;

  const toggleSelect = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const resetFilters = () => {
    setSearch('');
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
    const targetId = bulkDeckId || decks[0]?.id;
    if (!targetId || !selectedIds.size) return;
    const chosen = collection.filter((c) => selectedIds.has(c.id));
    for (const c of chosen) {
      await addCardToDeck(
        targetId,
        {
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
        },
        'mainboard'
      );
    }
    const dName = decks.find((d) => d.id === targetId)?.name || 'mazzo';
    addToast(`${chosen.length} carte aggiunte al mazzo "${dName}"!`, 'success');
  };

  const handleQuickAddUnowned = async (sc: ScryfallCard, isFoil: boolean) => {
    const base = scryfallToCardBase(sc, isFoil, priceSettings);
    await addCard({
      ...base,
      albumId: unownedTargetAlbum || albums[0]?.id || 'album_main',
      condition: 'NM',
      language: 'IT',
      qty: 1,
    });
    addToast(`"${sc.name}"${isFoil ? ' (Foil)' : ''} aggiunta alla Collezione!`, 'success');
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

          <div className="flex flex-wrap items-center gap-2">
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
                setAlbumModalOpen(true);
              }}
              className="px-3 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 text-xs font-semibold cursor-pointer"
            >
              + Nuovo Album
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

        {/* Visual Albums Shelf (when viewing ALL) OR Active Album Banner */}
        {activeAlbum === 'ALL' ? (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
            {albums.map((a) => {
              const bucket = albumStatsById.get(a.id);
              const uniqueCount = bucket?.unique || 0;
              const copies = bucket?.copies || 0;
              const val = bucket?.val || 0;
              const previews = bucket?.previews || [];
              const hex = resolveColorHex(a.color);
              return (
                <button
                  key={a.id}
                  type="button"
                  onClick={() => {
                    setActiveAlbum(a.id);
                    setSearchParams({ album: a.id });
                    setBinderPage(0);
                  }}
                  className="text-left rounded-2xl bg-slate-900/85 border border-slate-800 hover:border-indigo-500/50 overflow-hidden transition flex flex-col cursor-pointer group"
                >
                  <div className="h-1.5 w-full" style={{ backgroundColor: hex }} />
                  <div className="p-3.5 flex items-center justify-between gap-3">
                    <div className="min-w-0 space-y-1">
                      <div className="font-display text-sm font-bold text-white group-hover:text-indigo-200 truncate">
                        {a.icon || '📚'} {a.name}
                      </div>
                      {a.description && (
                        <div className="text-[11px] text-slate-400 truncate">{a.description}</div>
                      )}
                      <div className="text-xs text-slate-300 flex items-center gap-2 pt-0.5">
                        <span>{copies} carte ({uniqueCount} uniche)</span>
                        <span className="text-emerald-300 font-bold">{formatEur(val)}</span>
                      </div>
                    </div>
                    <div className="flex -space-x-4 shrink-0 pr-1">
                      {previews.map((p) => (
                        <img
                          key={p.id}
                          src={getCardImageUrl(p)}
                          alt={p.name}
                          onError={(e) => handleCardImgError(e, p.name, p.scryfallId)}
                          loading="lazy"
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
          <div
            className="rounded-2xl bg-slate-900/90 border border-slate-800 p-4 flex flex-wrap items-center justify-between gap-3"
            style={{ borderLeftWidth: 4, borderLeftColor: resolveColorHex(activeAlbumObj.color) }}
          >
            <div className="space-y-0.5">
              <button
                type="button"
                onClick={() => {
                  setActiveAlbum('ALL');
                  setSearchParams({});
                  setBinderPage(0);
                }}
                className="text-xs text-indigo-300 hover:underline flex items-center gap-1 cursor-pointer"
              >
                <ArrowLeft className="w-3.5 h-3.5" /> Tutti gli Album
              </button>
              <div className="font-display text-lg font-bold text-white">
                {activeAlbumObj.icon || '📚'} {activeAlbumObj.name}
              </div>
              {activeAlbumObj.description && (
                <div className="text-xs text-slate-400">{activeAlbumObj.description}</div>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => {
                  setEditingAlbum(activeAlbumObj);
                  setAlbumModalOpen(true);
                }}
                className="px-3 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-xs text-slate-200 flex items-center gap-1 cursor-pointer"
              >
                <Edit3 className="w-3.5 h-3.5" /> Modifica
              </button>
              <button
                type="button"
                onClick={() =>
                  setConfirmState({
                    title: 'Svuota Carte Album',
                    message: `Vuoi eliminare tutte le carte presenti in "${activeAlbumObj.name}"? L'album rimarrà vuoto.`,
                    onConfirm: async () => {
                      await clearAlbumCards(activeAlbumObj.id);
                      addToast(`Carte di "${activeAlbumObj.name}" svuotate.`, 'info');
                      setConfirmState(null);
                    },
                  })
                }
                className="px-3 py-1.5 rounded-xl bg-amber-500/15 hover:bg-amber-500/25 border border-amber-500/35 text-amber-200 text-xs flex items-center gap-1 cursor-pointer"
              >
                <Trash2 className="w-3.5 h-3.5" /> Svuota Carte
              </button>
              {albums.length > 1 && (
                <button
                  type="button"
                  onClick={() =>
                    setConfirmState({
                      title: 'Elimina Album',
                      message: `Eliminare l'album "${activeAlbumObj.name}"? Le sue carte verranno spostate automaticamente in un altro album.`,
                      onConfirm: async () => {
                        await deleteAlbum(activeAlbumObj.id);
                        setActiveAlbum('ALL');
                        setSearchParams({});
                        setConfirmState(null);
                      },
                    })
                  }
                  className="px-3 py-1.5 rounded-xl bg-rose-500/15 hover:bg-rose-500/25 border border-rose-500/35 text-rose-300 text-xs cursor-pointer"
                >
                  ✕ Elimina
                </button>
              )}
            </div>
          </div>
        ) : null}
      </div>

      {/* Filters & View Mode Toolbar */}
      <div className="vault-panel rounded-2xl p-4 space-y-3">
        <div className="flex flex-wrap items-center gap-2">
          {/* Clearable Search */}
          <div className="relative flex-1 min-w-[220px]">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={search}
              onChange={(e) => {
                setSearch(e.target.value);
                setBinderPage(0);
              }}
              placeholder="Cerca nome, testo oracle, set, tag o note... (tasto /)"
              className="w-full pl-9 pr-8 py-2 rounded-xl bg-slate-900 border border-slate-700/80 text-xs text-white focus:outline-none focus:border-indigo-500"
            />
            {search && (
              <button
                type="button"
                onClick={() => setSearch('')}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-white cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>

          {/* 7 SVG Mana Symbol Color Buttons (W U B R G C M) */}
          <div className="flex items-center gap-1">
            {(['W', 'U', 'B', 'R', 'G', 'C', 'M'] as const).map((col) => {
              const on = colorFilter.includes(col);
              return (
                <button
                  key={col}
                  type="button"
                  onClick={() => {
                    setColorFilter((prev) =>
                      prev.includes(col) ? prev.filter((x) => x !== col) : [...prev, col]
                    );
                    setBinderPage(0);
                  }}
                  className={`p-1 rounded-lg border transition cursor-pointer ${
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

          <button
            type="button"
            onClick={resetFilters}
            className="px-2.5 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 border border-slate-700 text-xs text-slate-300 flex items-center gap-1 cursor-pointer"
          >
            <RotateCcw className="w-3.5 h-3.5" /> Reset
          </button>
        </div>

        {/* Full Dropdown Filters Row */}
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-7 gap-2 text-xs">
          <select
            value={setFilter}
            onChange={(e) => {
              setSetFilter(e.target.value);
              setBinderPage(0);
            }}
            className="px-2.5 py-2 rounded-xl bg-slate-900 border border-slate-700 text-slate-200"
          >
            <option value="ALL">Tutte le Edizioni ({setOptions.length})</option>
            {setOptions.map((s) => (
              <option key={s.code} value={s.code}>
                {s.code} — {s.name} ({s.qty})
              </option>
            ))}
          </select>

          <select
            value={priceRange}
            onChange={(e) => {
              setPriceRange(e.target.value);
              setBinderPage(0);
            }}
            className="px-2.5 py-2 rounded-xl bg-slate-900 border border-slate-700 text-slate-200"
          >
            <option value="ALL">Fascia Prezzo</option>
            <option value="bulk">Bulk (&lt; €1)</option>
            <option value="1-5">€1 – €5</option>
            <option value="5-20">€5 – €20</option>
            <option value="20-50">€20 – €50</option>
            <option value="50+">Top (&gt; €50)</option>
          </select>

          <select
            value={tagFilter}
            onChange={(e) => {
              setTagFilter(e.target.value);
              setBinderPage(0);
            }}
            className="px-2.5 py-2 rounded-xl bg-slate-900 border border-slate-700 text-slate-200"
          >
            <option value="ALL">Tutti i Tag ({tagOptions.length})</option>
            {tagOptions.map(([t, cnt]) => (
              <option key={t} value={t}>
                🏷️ {t} ({cnt})
              </option>
            ))}
          </select>

          <select
            value={typeFilter}
            onChange={(e) => setTypeFilter(e.target.value)}
            className="px-2.5 py-2 rounded-xl bg-slate-900 border border-slate-700 text-slate-200"
          >
            <option value="ALL">Tutti i Tipi</option>
            <option value="Creature">Creature</option>
            <option value="Terre">Terre</option>
            <option value="Artefatti">Artefatti</option>
            <option value="Incantesimi">Incantesimi</option>
            <option value="Istantanei">Istantanei</option>
            <option value="Stregonerie">Stregonerie</option>
            <option value="Planeswalker">Planeswalker</option>
          </select>

          <select
            value={rarityFilter}
            onChange={(e) => setRarityFilter(e.target.value)}
            className="px-2.5 py-2 rounded-xl bg-slate-900 border border-slate-700 text-slate-200"
          >
            <option value="ALL">Rarità</option>
            <option value="mythic">Mitica</option>
            <option value="rare">Rara</option>
            <option value="uncommon">Non Comune</option>
            <option value="common">Comune</option>
          </select>

          <select
            value={condFilter}
            onChange={(e) => setCondFilter(e.target.value)}
            className="px-2.5 py-2 rounded-xl bg-slate-900 border border-slate-700 text-slate-200"
          >
            <option value="ALL">Condizione</option>
            {CONDITION_OPTIONS.map((c) => (
              <option key={c.value} value={c.value}>
                {c.value}
              </option>
            ))}
          </select>

          <select
            value={sortBy}
            onChange={(e) => setSortBy(e.target.value as typeof sortBy)}
            className="px-2.5 py-2 rounded-xl bg-slate-900 border border-slate-700 text-slate-200"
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

        {/* Mode & Bulk Toggle Row */}
        <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-800/70">
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => setFoilOnly((v) => !v)}
              className={`px-2.5 py-1.5 rounded-lg text-xs border cursor-pointer ${
                foilOnly
                  ? 'bg-fuchsia-500/20 border-fuchsia-400/50 text-fuchsia-200'
                  : 'bg-slate-900 border-slate-800 text-slate-400'
              }`}
            >
              ✨ Solo Foil
            </button>
            <button
              type="button"
              onClick={() => {
                setSelectMode((v) => !v);
                setSelectedIds(new Set());
              }}
              className={`px-2.5 py-1.5 rounded-lg text-xs border flex items-center gap-1 cursor-pointer ${
                selectMode
                  ? 'bg-indigo-600/30 border-indigo-400 text-indigo-100'
                  : 'bg-slate-900 border-slate-800 text-slate-400'
              }`}
            >
              <CheckSquare className="w-3.5 h-3.5" /> Seleziona
            </button>
          </div>

          <div className="inline-flex rounded-xl bg-slate-900 p-1 border border-slate-800">
            <button
              type="button"
              onClick={() => setViewMode('grid')}
              className={`px-2.5 py-1 rounded-lg text-xs font-medium flex items-center gap-1 cursor-pointer ${
                viewMode === 'grid' ? 'bg-indigo-600 text-white' : 'text-slate-400 hover:text-white'
              }`}
            >
              <LayoutGrid className="w-3.5 h-3.5" /> Griglia
            </button>
            <button
              type="button"
              onClick={() => setViewMode('table')}
              className={`px-2.5 py-1 rounded-lg text-xs font-medium flex items-center gap-1 cursor-pointer ${
                viewMode === 'table' ? 'bg-indigo-600 text-white' : 'text-slate-400 hover:text-white'
              }`}
            >
              <List className="w-3.5 h-3.5" /> Tabella
            </button>
            <button
              type="button"
              onClick={() => setViewMode('binder')}
              className={`px-2.5 py-1 rounded-lg text-xs font-medium flex items-center gap-1 cursor-pointer ${
                viewMode === 'binder' ? 'bg-indigo-600 text-white' : 'text-slate-400 hover:text-white'
              }`}
            >
              <BookOpen className="w-3.5 h-3.5" /> Raccoglitore 3×3
            </button>
          </div>
        </div>

        {/* Always-Visible Bulk Bar when selectMode is ON */}
        {selectMode && (
          <div className="flex flex-wrap items-center justify-between gap-2 p-2.5 rounded-xl bg-indigo-950/70 border border-indigo-500/40 text-xs">
            <div className="flex items-center gap-2">
              <span className="font-bold text-indigo-100">{selectedIds.size} selezionate</span>
              <button
                type="button"
                onClick={() => setSelectedIds(new Set(filtered.map((c) => c.id)))}
                className="px-2 py-1 rounded-lg bg-slate-800 text-slate-200 hover:bg-slate-700 cursor-pointer"
              >
                Seleziona visibili ({filtered.length})
              </button>
              <button
                type="button"
                onClick={() => setSelectedIds(new Set())}
                className="px-2 py-1 rounded-lg bg-slate-800 text-slate-300 hover:bg-slate-700 cursor-pointer"
              >
                Deseleziona
              </button>
            </div>

            {selectedIds.size > 0 && (
              <div className="flex flex-wrap items-center gap-2">
                <select
                  defaultValue=""
                  onChange={async (e) => {
                    const dest = e.target.value;
                    if (!dest) return;
                    await moveCardsToAlbum(Array.from(selectedIds), dest);
                    addToast(`${selectedIds.size} carte spostate!`, 'success');
                    setSelectedIds(new Set());
                    e.target.value = '';
                  }}
                  className="px-2.5 py-1 rounded-lg bg-slate-900 border border-slate-700 text-xs text-white"
                >
                  <option value="" disabled>
                    Sposta in album...
                  </option>
                  {albums.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.name}
                    </option>
                  ))}
                </select>

                {decks.length > 0 && (
                  <div className="inline-flex items-center gap-1">
                    <select
                      value={bulkDeckId || decks[0].id}
                      onChange={(e) => setBulkDeckId(e.target.value)}
                      className="px-2 py-1 rounded-lg bg-slate-900 border border-slate-700 text-xs text-white"
                    >
                      {decks.map((d) => (
                        <option key={d.id} value={d.id}>
                          {d.name}
                        </option>
                      ))}
                    </select>
                    <button
                      type="button"
                      onClick={handleBulkAddToDeck}
                      className="px-2.5 py-1 rounded-lg bg-purple-600 hover:bg-purple-500 text-white font-semibold flex items-center gap-1 cursor-pointer"
                    >
                      <Layers className="w-3 h-3" /> + Mazzo
                    </button>
                  </div>
                )}

                <button
                  type="button"
                  onClick={() =>
                    setConfirmState({
                      title: 'Elimina Carte Selezionate',
                      message: `Sei sicuro di voler eliminare definitivamente ${selectedIds.size} carte dalla collezione?`,
                      onConfirm: async () => {
                        await deleteCards(Array.from(selectedIds));
                        addToast(`${selectedIds.size} carte eliminate`, 'info');
                        setSelectedIds(new Set());
                        setConfirmState(null);
                      },
                    })
                  }
                  className="px-3 py-1 rounded-lg bg-rose-600 hover:bg-rose-500 text-white font-semibold flex items-center gap-1 cursor-pointer"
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
        <div className="vault-panel rounded-2xl p-10 text-center space-y-2">
          <p className="text-slate-300 font-medium">Nessuna carta in collezione corrisponde ai filtri.</p>
          <p className="text-xs text-slate-500">Prova a premere Reset oppure aggiungi nuove carte dal catalogo qui sotto.</p>
        </div>
      ) : viewMode === 'grid' ? (
        <>
          <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6 gap-3.5">
            {paginated.map((c) => {
              const isSel = selectedIds.has(c.id);
              const delta = computePriceDelta(c.priceEur, c.initialPrice, 1);
              return (
                <div
                  key={c.id}
                  onClick={(e) => {
                    if (selectMode || e.ctrlKey || e.metaKey) {
                      setSelectMode(true);
                      toggleSelect(c.id);
                    } else {
                      setInspectCard(c);
                    }
                  }}
                  className={`group rounded-2xl bg-slate-900/85 border transition p-2 cursor-pointer flex flex-col gap-1.5 ${
                    isSel
                      ? 'border-indigo-400 ring-2 ring-indigo-500/40'
                      : 'border-slate-800 hover:border-indigo-500/50'
                  }`}
                >
                  <div className={`relative rounded-xl overflow-hidden ${c.foil ? 'foil-shimmer' : ''}`}>
                    <img
                      src={getCardImageUrl(c)}
                      alt={c.name}
                      onError={(e) => handleCardImgError(e, c.name, c.scryfallId)}
                      loading="lazy"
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

                  <div className="space-y-1 px-0.5 flex-1 flex flex-col justify-between">
                    <div>
                      <div className="text-xs font-semibold text-slate-100 truncate" title={c.name}>
                        {c.printedName || c.name}
                      </div>
                      <div className="flex items-center justify-between gap-1 mt-0.5">
                        <ManaCost cost={c.manaCost} size="xs" />
                        <a
                          href={c.cardmarketUrl || buildCardmarketSearchUrl(c.name, c.setName)}
                          target="_blank"
                          rel="noreferrer"
                          onClick={(e) => e.stopPropagation()}
                          className="text-[10px] text-blue-300 hover:underline flex items-center gap-0.5"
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
                        <span className="text-emerald-300 font-bold text-xs">{formatEur(c.priceEur)}</span>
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
                      {(c.tags || []).length > 0 && (
                        <div className="flex flex-wrap gap-1 pt-0.5">
                          {(c.tags || []).slice(0, 3).map((t) => (
                            <span
                              key={t}
                              className="px-1.5 py-0.2 rounded bg-indigo-500/15 text-indigo-200 text-[9px]"
                            >
                              🏷️ {t}
                            </span>
                          ))}
                        </div>
                      )}
                    </div>
                  </div>
                </div>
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
        <div className="vault-panel rounded-2xl overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-slate-800 text-slate-400 bg-slate-900/60">
              <tr>
                {selectMode && <th className="p-3 w-8">✓</th>}
                <th className="p-3">Carta</th>
                <th className="p-3">Mana</th>
                <th className="p-3">Set / Lingua</th>
                <th className="p-3">Rarità</th>
                <th className="p-3">Album</th>
                <th className="p-3 text-center">Qty</th>
                <th className="p-3 text-right">Prezzo</th>
                <th className="p-3 text-right">Totale</th>
                <th className="p-3 text-right">CM</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/70">
              {paginated.map((c) => {
                const rar = RARITY_LABELS[(c.rarity || '').toLowerCase()];
                const delta = computePriceDelta(c.priceEur, c.initialPrice, c.qty);
                return (
                  <tr
                    key={c.id}
                    onClick={() => (selectMode ? toggleSelect(c.id) : setInspectCard(c))}
                    className="hover:bg-white/5 cursor-pointer"
                  >
                    {selectMode && (
                      <td className="p-3">
                        <input type="checkbox" checked={selectedIds.has(c.id)} readOnly />
                      </td>
                    )}
                    <td className="p-3 font-semibold text-slate-100">
                      {c.printedName || c.name}{' '}
                      {c.foil ? <span className="text-fuchsia-300 text-[10px]">✨ FOIL</span> : null}
                    </td>
                    <td className="p-3">
                      <ManaCost cost={c.manaCost} size="xs" />
                    </td>
                    <td className="p-3 font-mono text-slate-400">
                      {c.setCode} · {c.condition} · {c.language || 'IT'}
                    </td>
                    <td className={`p-3 font-semibold ${rar?.color || 'text-slate-400'}`}>
                      {rar?.label || c.rarity || '—'}
                    </td>
                    <td className="p-3 text-slate-400">{albumNameById.get(c.albumId) || '—'}</td>
                    <td className="p-3 text-center" onClick={(e) => e.stopPropagation()}>
                      <div className="inline-flex items-center gap-1">
                        <button
                          type="button"
                          onClick={() => c.qty > 1 && updateCard({ ...c, qty: c.qty - 1 })}
                          className="w-5 h-5 rounded bg-slate-800 hover:bg-slate-700 text-slate-200 cursor-pointer"
                        >
                          -
                        </button>
                        <span className="w-5 text-center font-bold">{c.qty}</span>
                        <button
                          type="button"
                          onClick={() => updateCard({ ...c, qty: c.qty + 1 })}
                          className="w-5 h-5 rounded bg-slate-800 hover:bg-slate-700 text-slate-200 cursor-pointer"
                        >
                          +
                        </button>
                      </div>
                    </td>
                    <td className="p-3 text-right text-slate-300">{formatEur(c.priceEur)}</td>
                    <td className="p-3 text-right font-bold text-emerald-300">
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
                        href={c.cardmarketUrl || buildCardmarketSearchUrl(c.name, c.setName)}
                        target="_blank"
                        rel="noreferrer"
                        className="text-blue-300 hover:underline inline-flex items-center gap-0.5"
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
        {filtered.length > pageSize && (
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-400 px-1">
            <span>
              Visualizzate <strong className="text-white">{paginated.length}</strong> di{' '}
              <strong className="text-white">{filtered.length}</strong> carte uniche
            </span>
            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => setPageSize((s) => s + 100)}
                className="px-3.5 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 font-semibold text-slate-200 cursor-pointer"
              >
                + Altre 100 ({filtered.length - pageSize} rimanenti)
              </button>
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

            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={safeBinderPage === 0}
                onClick={() => setBinderPage((p) => Math.max(0, p - 1))}
                className="px-3 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 disabled:opacity-40 text-xs font-semibold flex items-center gap-1 cursor-pointer"
              >
                <ChevronLeft className="w-4 h-4" /> Prec.
              </button>

              <select
                value={safeBinderPage}
                onChange={(e) => setBinderPage(Number(e.target.value))}
                className="px-2.5 py-1.5 rounded-xl bg-slate-900 border border-slate-700 text-xs text-white"
              >
                {Array.from({ length: binderTotalPages }).map((_, idx) => (
                  <option key={idx} value={idx}>
                    Pagina {idx + 1} / {binderTotalPages}
                  </option>
                ))}
              </select>

              <button
                type="button"
                disabled={safeBinderPage >= binderTotalPages - 1}
                onClick={() => setBinderPage((p) => Math.min(binderTotalPages - 1, p + 1))}
                className="px-3 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 disabled:opacity-40 text-xs font-semibold flex items-center gap-1 cursor-pointer"
              >
                Succ. <ChevronRight className="w-4 h-4" />
              </button>
            </div>
          </div>

          {/* Binder Sheet with Spine Rings */}
          <div className="relative max-w-4xl mx-auto">
            <div className="hidden md:flex flex-col justify-around absolute left-2 top-10 bottom-10 z-10 pointer-events-none">
              {[0, 1, 2].map((ring) => (
                <div
                  key={ring}
                  className="w-4 h-4 rounded-full bg-[#0a0b10] border-2 border-slate-600 shadow-inner"
                />
              ))}
            </div>

            <div className="binder-sheet rounded-3xl p-4 sm:p-6 md:pl-10">
              <div className="grid grid-cols-3 gap-3 sm:gap-5">
                {Array.from({ length: 9 }).map((_, slotIdx) => {
                  const card = binderCards[slotIdx];
                  const isSel = card ? selectedIds.has(card.id) : false;
                  const delta = card ? computePriceDelta(card.priceEur, card.initialPrice, 1) : null;
                  return (
                    <div
                      key={slotIdx}
                      className={`binder-pocket rounded-2xl p-2 sm:p-2.5 flex flex-col justify-between aspect-[5/8] ${
                        isSel ? 'ring-2 ring-indigo-400 border-indigo-400' : ''
                      }`}
                    >
                      {card ? (
                        <div
                          onClick={(e) => {
                            if (selectMode || e.ctrlKey || e.metaKey) {
                              setSelectMode(true);
                              toggleSelect(card.id);
                            } else {
                              setInspectCard(card);
                            }
                          }}
                          className="w-full h-full flex flex-col gap-1.5 text-left group cursor-pointer"
                        >
                          <div className={`relative flex-1 rounded-xl overflow-hidden ${card.foil ? 'foil-shimmer' : ''}`}>
                            <img
                              src={getCardImageUrl(card)}
                              alt={card.name}
                              onError={(e) => handleCardImgError(e, card.name, card.scryfallId)}
                              loading="lazy"
                              className="w-full h-full object-cover rounded-xl group-hover:scale-[1.03] transition"
                            />
                            <span className="absolute top-1 left-1 px-1.5 py-0.5 rounded bg-black/80 text-[10px] font-bold text-white">
                              {card.qty}x
                            </span>
                            {card.foil && (
                              <span className="absolute top-1 right-1 px-1 py-0.5 rounded bg-fuchsia-600/85 text-[9px] font-bold text-white">
                                ✨ FOIL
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
          <div className="flex items-center justify-center gap-3 text-xs">
            <button
              type="button"
              disabled={safeBinderPage === 0}
              onClick={() => setBinderPage((p) => Math.max(0, p - 1))}
              className="px-3 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 disabled:opacity-40 cursor-pointer"
            >
              ← Pagina Precedente
            </button>
            <span className="text-slate-400">
              Pagina {safeBinderPage + 1} / {binderTotalPages} (tasti ← / →)
            </span>
            <button
              type="button"
              disabled={safeBinderPage >= binderTotalPages - 1}
              onClick={() => setBinderPage((p) => Math.min(binderTotalPages - 1, p + 1))}
              className="px-3 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 disabled:opacity-40 cursor-pointer"
            >
              Pagina Successiva →
            </button>
          </div>
        </div>
      )}

      {/* 🌐 Inline Scryfall Unowned Catalog (when searching >= 2 chars) */}
      {search.trim().length >= 2 && (
        <section className="vault-panel rounded-2xl p-5 space-y-3 border-indigo-500/25">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="font-display text-base font-bold text-indigo-200 flex items-center gap-2">
                <Sparkles className="w-4 h-4 text-indigo-400" /> Carte non in collezione (Catalogo MTG)
                {loadingUnowned && <Loader2 className="w-4 h-4 animate-spin text-indigo-300" />}
              </h2>
              <p className="text-[11px] text-slate-400">
                Risultati live Scryfall per &quot;{search}&quot; non ancora nel tuo Vault.
              </p>
            </div>
            <div className="flex items-center gap-2 text-xs">
              <span className="text-slate-400">Aggiungi in:</span>
              <select
                value={unownedTargetAlbum}
                onChange={(e) => setUnownedTargetAlbum(e.target.value)}
                className="px-2.5 py-1.5 rounded-lg bg-slate-900 border border-slate-700 text-xs text-white"
              >
                {albums.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {unownedResults.length > 0 ? (
            <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-5 gap-3">
              {unownedResults.map((sc) => (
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
                      src={extractScryfallImage(sc, 'normal') || getFallbackCardSvg(sc.name)}
                      alt={sc.name}
                      onError={(e) => handleCardImgError(e, sc.name, sc.id)}
                      loading="lazy"
                      className="w-full aspect-[5/7] object-cover"
                    />
                    <span className="absolute inset-x-0 bottom-0 py-1 bg-black/80 text-[10px] text-indigo-200 opacity-0 group-hover:opacity-100 transition text-center">
                      ⚙ Clicca per configurare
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
                      onClick={() => handleQuickAddUnowned(sc, false)}
                      className="py-1 rounded-lg bg-indigo-600/30 hover:bg-indigo-600/50 text-indigo-100 text-[10px] font-semibold cursor-pointer"
                    >
                      + Aggiungi
                    </button>
                    <button
                      type="button"
                      onClick={() => handleQuickAddUnowned(sc, true)}
                      className="py-1 rounded-lg bg-fuchsia-600/25 hover:bg-fuchsia-600/45 text-fuchsia-200 text-[10px] font-semibold cursor-pointer"
                    >
                      ✨ Foil
                    </button>
                  </div>
                </div>
              ))}
            </div>
          ) : (
            !loadingUnowned && (
              <p className="text-xs text-slate-500">Nessun&apos;altra carta trovata su Scryfall.</p>
            )
          )}
        </section>
      )}

      {/* Modals */}
      {(() => {
        const inspectIdx = inspectCard ? filtered.findIndex((c) => c.id === inspectCard.id) : -1;
        return (
          <CardDetailModal
            card={inspectCard}
            onClose={() => setInspectCard(null)}
            hasPrev={inspectIdx > 0}
            hasNext={inspectIdx >= 0 && inspectIdx < filtered.length - 1}
            positionLabel={inspectIdx >= 0 ? `${inspectIdx + 1} / ${filtered.length}` : undefined}
            onPrev={() => inspectIdx > 0 && setInspectCard(filtered[inspectIdx - 1])}
            onNext={() =>
              inspectIdx >= 0 &&
              inspectIdx < filtered.length - 1 &&
              setInspectCard(filtered[inspectIdx + 1])
            }
            onAddAnotherEdition={(n) => {
              setAddPrefillCard(null);
              setAddPrefillQuery(n);
              setAddOpen(true);
            }}
          />
        );
      })()}
      <CardAddModal
        open={addOpen}
        onClose={() => {
          setAddOpen(false);
          setAddPrefillCard(null);
          setAddPrefillQuery('');
        }}
        defaultAlbumId={activeAlbum !== 'ALL' ? activeAlbum : undefined}
        prefillQuery={addPrefillQuery}
        prefillCard={addPrefillCard}
      />
      <SetTrackerModal open={setTrackerOpen} onClose={() => setSetTrackerOpen(false)} />
      <DuplicatesModal open={duplicatesOpen} onClose={() => setDuplicatesOpen(false)} />
      <AlbumModal
        open={albumModalOpen}
        editAlbum={editingAlbum}
        onClose={() => setAlbumModalOpen(false)}
        onSaved={(id) => {
          setActiveAlbum(id);
          setSearchParams({ album: id });
        }}
      />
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

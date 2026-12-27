import React, { Suspense, lazy, useEffect, useId, useMemo, useRef, useState } from 'react';
import {
  Star,
  Plus,
  Trash2,
  ArrowRightCircle,
  ExternalLink,
  X,
  Tag,
  Edit3,
  ArrowLeft,
  ListPlus,
  CheckSquare,
  Loader2,
  AlertTriangle,
  Search,
} from 'lucide-react';
import { useVaultStore } from '../store/useVaultStore';
import { flattenFolderTreeOptions, getFolderPathLabel } from '../lib/folderTree';
import type { WishlistMeta, WishlistRecord } from '../types/mtg';
import {
  ACCENT_COLORS,
  buildCardmarketSearchUrl,
  computePriceDelta,
  formatEur,
  generateId,
  getCardImageUrl,
  handleCardImgError,
  isNonEnglishVintagePricingMismatch,
  mapScryfallLangToCardLanguage,
  matchesSearchQuery,
  resolveColorHex,
  sanitizeCardmarketUrl,
} from '../lib/mtgUtils';
import { parseImportContentAuto } from '../lib/parsers';
import {
  findResolvedCardDetailed,
  isAbortError,
  resolveScryfallEntriesBatch,
  scryfallToWishlistBase,
} from '../lib/scryfall';
const CardAddModal = lazy(() =>
  import('../components/CardAddModal').then((m) => ({ default: m.CardAddModal }))
);
const CardDetailModal = lazy(() =>
  import('../components/CardDetailModal').then((m) => ({ default: m.CardDetailModal }))
);
import { ConfirmModal } from '../components/ConfirmModal';
import { FocusTrapDialog } from '../components/FocusTrapDialog';
import { ManaCost } from '../components/ManaSymbol';
import { useDeviceMode } from '../lib/useDeviceMode';

const CardmarketDealsModal = lazy(() =>
  import('../components/CardmarketDealsModal').then((m) => ({ default: m.CardmarketDealsModal }))
);

export const WishlistPage: React.FC = () => {
  const wishlist = useVaultStore((s) => s.wishlist);
  const wishlists = useVaultStore((s) => s.meta.wishlists);
  const albums = useVaultStore((s) => s.meta.albums);
  const albumTreeOptions = useMemo(() => flattenFolderTreeOptions(albums), [albums]);
  const priceSettings = useVaultStore((s) => s.meta.priceSettings);
  const metaHydrated = useVaultStore((s) => s.metaHydrated);
  const addWishlistMeta = useVaultStore((s) => s.addWishlistMeta);
  const updateWishlistMeta = useVaultStore((s) => s.updateWishlistMeta);
  const deleteWishlistMeta = useVaultStore((s) => s.deleteWishlistMeta);
  const addWishlistBulk = useVaultStore((s) => s.addWishlistBulk);
  const updateWishlistItem = useVaultStore((s) => s.updateWishlistItem);
  const deleteWishlistItem = useVaultStore((s) => s.deleteWishlistItem);
  const deleteWishlistBatch = useVaultStore((s) => s.deleteWishlistBatch);
  const clearWishlist = useVaultStore((s) => s.clearWishlist);
  const moveWishlistToCollection = useVaultStore((s) => s.moveWishlistToCollection);
  const moveWishlistItemsToCollectionBulk = useVaultStore((s) => s.moveWishlistItemsToCollectionBulk);
  const addToast = useVaultStore((s) => s.addToast);

  const [activeList, setActiveList] = useState<string>('ALL');
  const [searchQuery, setSearchQuery] = useState('');
  const [sortBy, setSortBy] = useState<'added_desc' | 'price_desc' | 'price_asc' | 'name_asc' | 'priority'>('added_desc');
  const [visibleCount, setVisibleCount] = useState(60);
  const [movingIds, setMovingIds] = useState<Set<string>>(() => new Set());
  const [savingWl, setSavingWl] = useState(false);
  const [addOpen, setAddOpen] = useState(false);
  const [bulkAddOpen, setBulkAddOpen] = useState(false);
  const [bulkText, setBulkText] = useState('');
  const [bulkTargetWlId, setBulkTargetWlId] = useState(wishlists[0]?.id || 'wish_main');
  const [bulkPriority, setBulkPriority] = useState<'alta' | 'media' | 'bassa'>('media');
  const [bulkImporting, setBulkImporting] = useState(false);
  const [bulkProgress, setBulkProgress] = useState('');
  const bulkAbortRef = useRef<AbortController | null>(null);

  const [selectMode, setSelectMode] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set());
  const [bulkDestAlbumId, setBulkDestAlbumId] = useState(albums[0]?.id || 'album_main');
  const [bulkBusy, setBulkBusy] = useState(false);
  const wlNameId = useId();
  const wlDescId = useId();
  const wlColorLabelId = useId();

  useEffect(() => {
    setVisibleCount(60);
    setSelectedIds(new Set());
  }, [activeList]);

  useEffect(() => {
    if (!albums.some((a) => a.id === bulkDestAlbumId) && albums[0]) {
      setBulkDestAlbumId(albums[0].id);
    }
  }, [albums, bulkDestAlbumId]);

  useEffect(() => {
    if (!wishlists.some((w) => w.id === bulkTargetWlId) && wishlists[0]) {
      setBulkTargetWlId(wishlists[0].id);
    }
  }, [wishlists, bulkTargetWlId]);

  useEffect(() => {
    return () => {
      bulkAbortRef.current?.abort();
    };
  }, []);

  useEffect(() => {
    if (metaHydrated && activeList !== 'ALL' && !wishlists.some((w) => w.id === activeList)) {
      setActiveList('ALL');
    }
  }, [metaHydrated, activeList, wishlists]);
  const [dealsOpen, setDealsOpen] = useState(false);
  const [inspectItemId, setInspectItemId] = useState<string | null>(null);
  const inspectItem = useMemo(
    () => (inspectItemId ? wishlist.find((w) => w.id === inspectItemId) || null : null),
    [inspectItemId, wishlist]
  );

  // Create/Edit Wishlist Modal
  const [wlModalOpen, setWlModalOpen] = useState(false);
  const [editingWl, setEditingWl] = useState<WishlistMeta | null>(null);
  const [wlName, setWlName] = useState('');
  const [wlDesc, setWlDesc] = useState('');
  const [wlColor, setWlColor] = useState('#f59e0b');
  const { isMobileOrTablet, isTouchDevice } = useDeviceMode();

  useEffect(() => {
    if (!wlModalOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !savingWl) setWlModalOpen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [wlModalOpen, savingWl]);

  const [confirmState, setConfirmState] = useState<{
    title: string;
    message: string;
    confirmLabel?: string;
    danger?: boolean;
    onConfirm: () => void;
  } | null>(null);

  const filtered = useMemo(() => {
    const q = searchQuery.trim();
    const prioRank: Record<string, number> = { alta: 3, high: 3, media: 2, medium: 2, bassa: 1, low: 1 };
    const list = wishlist.filter((w) => {
      if (activeList !== 'ALL' && w.wishlistId !== activeList) return false;
      if (q) {
        const hay = `${w.name} ${w.printedName || ''} ${w.setCode || ''} ${w.setName || ''} ${w.notes || ''} ${(w.tags || []).join(' ')}`;
        if (!matchesSearchQuery(hay, q)) return false;
      }
      return true;
    });
    return list.sort((a, b) => {
      switch (sortBy) {
        case 'price_desc':
          return (b.priceEur || 0) - (a.priceEur || 0);
        case 'price_asc':
          return (a.priceEur || 0) - (b.priceEur || 0);
        case 'name_asc':
          return a.name.localeCompare(b.name);
        case 'priority':
          return (prioRank[b.priority || 'media'] || 2) - (prioRank[a.priority || 'media'] || 2) || (b.priceEur || 0) - (a.priceEur || 0);
        default:
          return (b.addedAt || 0) - (a.addedAt || 0);
      }
    });
  }, [wishlist, activeList, searchQuery, sortBy]);

  const visibleItems = useMemo(() => filtered.slice(0, visibleCount), [filtered, visibleCount]);

  const wishlistStatsById = useMemo(() => {
    const map = new Map<string, { copies: number; cost: number; previews: typeof wishlist }>();
    for (const w of wishlist) {
      let bucket = map.get(w.wishlistId);
      if (!bucket) {
        bucket = { copies: 0, cost: 0, previews: [] };
        map.set(w.wishlistId, bucket);
      }
      const q = w.qty || 1;
      bucket.copies += q;
      bucket.cost += (w.priceEur || 0) * q;
      if (bucket.previews.length < 3) bucket.previews.push(w);
    }
    return map;
  }, [wishlist]);

  const totalCopies = useMemo(() => filtered.reduce((s, w) => s + (w.qty || 1), 0), [filtered]);
  const totalCost = useMemo(
    () => filtered.reduce((s, w) => s + (w.priceEur || 0) * (w.qty || 1), 0),
    [filtered]
  );

  const activeWlObj = wishlists.find((w) => w.id === activeList) || null;

  const toggleSelect = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const handleBulkImportWishlist = async (e: React.FormEvent) => {
    e.preventDefault();
    if (bulkImporting || !bulkText.trim()) return;
    const parsed = parseImportContentAuto(bulkText, '', {
      usdToEurRate: priceSettings?.usdToEurRate,
    });
    if (!parsed.entries.length) {
      addToast('Nessuna carta riconosciuta nella lista incollata.', 'warning');
      return;
    }
    bulkAbortRef.current?.abort();
    const controller = new AbortController();
    bulkAbortRef.current = controller;
    setBulkImporting(true);
    setBulkProgress(`Risoluzione Scryfall (${parsed.entries.length} carte)...`);
    try {
      const lookup = await resolveScryfallEntriesBatch(parsed.entries, {
        signal: controller.signal,
        allowPartialFailure: true,
        onPhaseProgress: ({ done, total, overallPct }) => {
          setBulkProgress(`Risoluzione Scryfall (${done}/${total}) · ${overallPct}%`);
        },
      });
      if (controller.signal.aborted) return;
      const wlId =
        bulkTargetWlId ||
        (activeList !== 'ALL' ? activeList : wishlists[0]?.id || 'wish_main');
      const now = Date.now();
      const items: WishlistRecord[] = parsed.entries.map((p) => {
        const detail = findResolvedCardDetailed(p, lookup);
        const sc = detail.card;
        const safeQty = Math.max(1, Math.min(9999, Math.round(Number(p.qty) || 1)));
        const tags = p.customGroups?.length ? p.customGroups.slice(0, 50) : undefined;
        if (sc) {
          const resolvedLang = p.language || mapScryfallLangToCardLanguage(sc.lang);
          const resolvedSet = (sc.set || p.setCode || '').toUpperCase();
          const lockVintagePrice =
            isNonEnglishVintagePricingMismatch(resolvedSet, resolvedLang) &&
            typeof p.priceEur === 'number' &&
            p.priceEur > 0;
          const base = scryfallToWishlistBase(sc, wlId, safeQty, priceSettings, Boolean(p.foil));
          const finalPrice = lockVintagePrice
            ? p.priceEur!
            : base.priceEur > 0
            ? base.priceEur
            : p.priceEur || 0;
          return {
            ...base,
            id: generateId('wish'),
            foil: Boolean(p.foil),
            condition: p.condition || 'NM',
            language: resolvedLang,
            priceEur: finalPrice,
            initialPrice: p.priceEur && p.priceEur > 0 ? p.priceEur : finalPrice,
            ...(lockVintagePrice ? { priceLocked: true } : {}),
            ...(tags ? { tags } : {}),
            priority: bulkPriority,
            notes: p.notes?.trim().slice(0, 2000) || undefined,
            addedAt: now,
          };
        }
        return {
          id: generateId('wish'),
          scryfallId: p.scryfallId,
          name: (p.name || 'Carta').trim().slice(0, 200) || 'Carta',
          setCode: p.setCode?.slice(0, 20),
          collectorNumber: p.collectorNumber,
          foil: Boolean(p.foil),
          condition: p.condition || 'NM',
          language: p.language || 'EN',
          qty: safeQty,
          priceEur: p.priceEur || 0,
          initialPrice: p.priceEur || 0,
          wishlistId: wlId,
          ...(tags ? { tags } : {}),
          priority: bulkPriority,
          notes: p.notes?.trim().slice(0, 2000) || undefined,
          addedAt: now,
        };
      });
      setBulkProgress('Salvataggio su Cloud...');
      await addWishlistBulk(items);
      addToast(`Aggiunte ${items.length} carte alla Wishlist!`, 'success');
      setBulkText('');
      setBulkAddOpen(false);
    } catch (err) {
      if (!isAbortError(err)) {
        addToast((err as Error).message || 'Errore importazione multipla in Wishlist.', 'error');
      }
    } finally {
      if (bulkAbortRef.current === controller) bulkAbortRef.current = null;
      setBulkImporting(false);
      setBulkProgress('');
    }
  };

  const openWlModal = (wl: WishlistMeta | null) => {
    setEditingWl(wl);
    setWlName(wl?.name || '');
    setWlDesc(wl?.description || '');
    setWlColor(resolveColorHex(wl?.color || '#f59e0b'));
    setWlModalOpen(true);
  };

  const handleSaveWl = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!wlName.trim() || savingWl) return;
    setSavingWl(true);
    try {
      if (editingWl) {
        await updateWishlistMeta({
          ...editingWl,
          name: wlName.trim(),
          description: wlDesc.trim(),
          color: wlColor,
        });
        addToast(`Wishlist "${wlName.trim()}" aggiornata!`, 'success');
      } else {
        const created = await addWishlistMeta({
          name: wlName.trim(),
          description: wlDesc.trim(),
          color: wlColor,
          icon: '⭐',
        });
        setActiveList(created.id);
        addToast(`Wishlist "${created.name}" creata!`, 'success');
      }
      setWlModalOpen(false);
    } catch (err) {
      addToast((err as Error).message || 'Errore salvataggio wishlist.', 'error');
    } finally {
      setSavingWl(false);
    }
  };

  return (
    <div className="space-y-5">
      <div className="vault-panel rounded-2xl p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="font-display text-xl sm:text-2xl font-bold text-white flex items-center gap-2">
              <Star className="w-6 h-6 text-amber-400" /> Multi-Wishlist
            </h1>
            <p className="text-xs text-slate-400">
              {totalCopies} copie ({filtered.length} carte) • Budget stimato:{' '}
              <strong className="text-amber-300">{formatEur(totalCost)}</strong>
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => setDealsOpen(true)}
              className="px-3.5 py-2 rounded-xl bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-500/35 text-emerald-200 text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
            >
              <Tag className="w-3.5 h-3.5" /> Offerte Cardmarket
            </button>
            <button
              type="button"
              onClick={() => openWlModal(null)}
              className="px-3 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 text-xs font-semibold cursor-pointer"
            >
              + Nuova Wishlist
            </button>
            <button
              type="button"
              onClick={() => {
                setBulkTargetWlId(activeList !== 'ALL' ? activeList : wishlists[0]?.id || 'wish_main');
                setBulkAddOpen(true);
              }}
              className="px-3 py-2 rounded-xl bg-indigo-600/25 hover:bg-indigo-600/40 border border-indigo-400/40 text-indigo-100 text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
            >
              <ListPlus className="w-3.5 h-3.5" /> Aggiungi Lista
            </button>
            {filtered.length > 0 && (
              <button
                type="button"
                onClick={() => {
                  setSelectMode((v) => !v);
                  setSelectedIds(new Set());
                }}
                className={`px-3 py-2 rounded-xl border text-xs font-semibold flex items-center gap-1.5 cursor-pointer ${
                  selectMode
                    ? 'bg-indigo-600 border-indigo-400 text-white'
                    : 'bg-slate-800 hover:bg-slate-700 border-slate-700 text-slate-200'
                }`}
              >
                <CheckSquare className="w-3.5 h-3.5" /> Seleziona
              </button>
            )}
            <button
              type="button"
              onClick={() => setAddOpen(true)}
              className="px-4 py-2 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 text-xs font-bold flex items-center gap-1.5 cursor-pointer"
            >
              <Plus className="w-4 h-4" /> Aggiungi Carta
            </button>
          </div>
        </div>

        {/* Local Wishlist Search & Sort */}
        {wishlist.length > 0 && (
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <div className="relative flex-1 min-w-[180px]">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" aria-hidden="true" />
              <input
                type="text"
                aria-label="Cerca nella Wishlist"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Cerca carta, set, tag o note nella Wishlist..."
                className="w-full pl-8 pr-3 py-1.5 rounded-xl bg-slate-900 border border-slate-700 text-white"
              />
            </div>
            <select
              aria-label="Ordina carte Wishlist"
              value={sortBy}
              onChange={(e) => setSortBy(e.target.value as typeof sortBy)}
              className="px-2.5 py-1.5 rounded-xl bg-slate-900 border border-slate-700 text-slate-200"
            >
              <option value="added_desc">Più recenti</option>
              <option value="price_desc">Prezzo ↓</option>
              <option value="price_asc">Prezzo ↑</option>
              <option value="priority">Priorità ↓</option>
              <option value="name_asc">Nome A–Z</option>
            </select>
          </div>
        )}

        {/* Bulk Actions Bar (Multi-select OR Quick Whole-Wishlist Actions) */}
        {filtered.length > 0 && (
          <div className="flex flex-wrap items-center justify-between gap-2 p-2.5 rounded-xl bg-slate-900/90 border border-slate-800 text-xs">
            <div className="flex flex-wrap items-center gap-2">
              {selectMode ? (
                <>
                  <span className="font-bold text-indigo-200">{selectedIds.size} selezionate</span>
                  <button
                    type="button"
                    onClick={() => setSelectedIds(new Set(filtered.map((w) => w.id)))}
                    className="px-2 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 cursor-pointer"
                  >
                    Seleziona tutte ({filtered.length})
                  </button>
                  <button
                    type="button"
                    onClick={() => setSelectedIds(new Set())}
                    className="px-2 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 cursor-pointer"
                  >
                    Deseleziona
                  </button>
                </>
              ) : (
                <span className="text-slate-400">
                  Azioni rapide su{' '}
                  <strong className="text-slate-200">
                    {activeWlObj ? activeWlObj.name : 'tutte le wishlist'} ({filtered.length})
                  </strong>
                  :
                </span>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <div className="inline-flex items-center gap-1.5">
                <select
                  aria-label="Album del Vault di destinazione"
                  disabled={bulkBusy}
                  value={bulkDestAlbumId}
                  onChange={(e) => setBulkDestAlbumId(e.target.value)}
                  className="px-2 py-1 rounded-lg bg-slate-950 border border-slate-700 text-xs text-white disabled:opacity-50"
                >
                  {albumTreeOptions.map(({ item: a, pathLabel }) => (
                    <option key={a.id} value={a.id}>
                      {a.icon || '📚'} {pathLabel}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  disabled={bulkBusy || (selectMode && selectedIds.size === 0)}
                  onClick={() => {
                    const targetIds = selectMode
                      ? Array.from(selectedIds)
                      : filtered.map((w) => w.id);
                    if (!targetIds.length) return;
                    const destAlbumName =
                      getFolderPathLabel(albums, bulkDestAlbumId) ||
                      albums.find((a) => a.id === bulkDestAlbumId)?.name ||
                      'Collezione';
                    setConfirmState({
                      title: 'Sposta nel Vault in Massa',
                      message: `Spostare ${targetIds.length} cart${targetIds.length === 1 ? 'a' : 'e'} nella Collezione (album "${destAlbumName}") e rimuoverle dalla Wishlist?`,
                      confirmLabel: 'Sposta nel Vault',
                      danger: false,
                      onConfirm: async () => {
                        setConfirmState(null);
                        setBulkBusy(true);
                        try {
                          const moved = await moveWishlistItemsToCollectionBulk(
                            targetIds,
                            bulkDestAlbumId,
                            { removeFromWishlist: true }
                          );
                          setSelectedIds(new Set());
                          setSelectMode(false);
                          addToast(`${moved} carte spostate in "${destAlbumName}"!`, 'success');
                        } catch (err) {
                          addToast((err as Error).message || 'Errore spostamento in massa.', 'error');
                        } finally {
                          setBulkBusy(false);
                        }
                      },
                    });
                  }}
                  className="px-2.5 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-40 text-white font-semibold flex items-center gap-1 cursor-pointer"
                >
                  <ArrowRightCircle className="w-3.5 h-3.5" />
                  {selectMode ? `Sposta nel Vault (${selectedIds.size})` : 'Sposta tutte nel Vault'}
                </button>
              </div>

              <button
                type="button"
                disabled={bulkBusy || (selectMode && selectedIds.size === 0)}
                onClick={() => {
                  const targetIds = selectMode ? Array.from(selectedIds) : filtered.map((w) => w.id);
                  if (!targetIds.length) return;
                  setConfirmState({
                    title: selectMode ? 'Elimina Selezionate' : 'Svuota Wishlist',
                    message: selectMode
                      ? `Eliminare definitivamente ${targetIds.length} carte selezionate dalla Wishlist?`
                      : `Svuotare definitivamente ${activeWlObj ? `"${activeWlObj.name}"` : 'tutte le Wishlist'} (${targetIds.length} carte)?`,
                    confirmLabel: selectMode ? 'Elimina' : 'Svuota',
                    danger: true,
                    onConfirm: async () => {
                      setConfirmState(null);
                      setBulkBusy(true);
                      try {
                        if (selectMode) {
                          await deleteWishlistBatch(targetIds);
                          addToast(`${targetIds.length} carte eliminate dalla Wishlist.`, 'info');
                        } else {
                          const removed = await clearWishlist(activeList);
                          addToast(`Wishlist svuotata (${removed} carte rimosse).`, 'info');
                        }
                        setSelectedIds(new Set());
                        setSelectMode(false);
                      } catch (err) {
                        addToast((err as Error).message || 'Errore svuotamento wishlist.', 'error');
                      } finally {
                        setBulkBusy(false);
                      }
                    },
                  });
                }}
                className="px-2.5 py-1 rounded-lg bg-rose-600/20 hover:bg-rose-600/35 border border-rose-500/40 disabled:opacity-40 text-rose-200 font-semibold flex items-center gap-1 cursor-pointer"
              >
                <Trash2 className="w-3.5 h-3.5" />
                {selectMode ? `Elimina (${selectedIds.size})` : 'Svuota Wishlist'}
              </button>
            </div>
          </div>
        )}

        {/* Visual Wishlists Shelf when ALL, or Active Wishlist Banner */}
        {activeList === 'ALL' ? (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
            {wishlists.map((wl) => {
              const st = wishlistStatsById.get(wl.id);
              const copies = st?.copies || 0;
              const cost = st?.cost || 0;
              const previews = st?.previews || [];
              return (
                <article
                  key={wl.id}
                  className="relative rounded-2xl bg-slate-900/85 border border-slate-800 hover:border-amber-500/50 overflow-hidden transition flex flex-col focus-within:ring-2 focus-within:ring-amber-400"
                >
                  <div className="h-1.5 w-full" style={{ backgroundColor: resolveColorHex(wl.color) }} />
                  <div className="p-3.5 flex items-center justify-between gap-3">
                    <button
                      type="button"
                      aria-label={`Apri wishlist ${wl.name}`}
                      onClick={() => setActiveList(wl.id)}
                      className="min-w-0 flex-1 text-left space-y-1 cursor-pointer focus:outline-none after:absolute after:inset-0 after:content-['']"
                    >
                      <div className="font-display text-sm font-bold text-white truncate">
                        {wl.icon || '⭐'} {wl.name}
                      </div>
                      {wl.description && (
                        <div className="text-[11px] text-slate-400 truncate">{wl.description}</div>
                      )}
                      <div className="text-xs text-slate-300">
                        {copies} copie • <strong className="text-amber-300">{formatEur(cost)}</strong>
                      </div>
                    </button>
                    <div className="flex items-center gap-2 shrink-0">
                      <div className="flex -space-x-4 pr-1 pointer-events-none">
                        {previews.map((p) => (
                          <img
                            key={p.id}
                            width={32}
                            height={44}
                            src={getCardImageUrl(p)}
                            alt={p.name}
                            loading="lazy"
                            decoding="async"
                            onError={(e) => handleCardImgError(e, p.name, p.scryfallId)}
                            className="w-8 h-11 rounded object-cover border border-slate-700"
                          />
                        ))}
                      </div>
                      <button
                        type="button"
                        aria-label={`Modifica wishlist ${wl.name}`}
                        onClick={(e) => {
                          e.stopPropagation();
                          openWlModal(wl);
                        }}
                        className="relative z-10 p-1.5 mobile-tablet:p-2.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 cursor-pointer"
                      >
                        <Edit3 className="w-3.5 h-3.5 mobile-tablet:w-4 mobile-tablet:h-4" />
                      </button>
                    </div>
                  </div>
                </article>
              );
            })}
          </div>
        ) : activeWlObj ? (
          <div
            className="rounded-2xl bg-slate-900/90 border border-slate-800 p-4 flex flex-wrap items-center justify-between gap-3"
            style={{ borderLeftWidth: 4, borderLeftColor: resolveColorHex(activeWlObj.color) }}
          >
            <div>
              <button
                type="button"
                onClick={() => setActiveList('ALL')}
                className="text-xs text-amber-300 hover:underline flex items-center gap-1 cursor-pointer mobile-tablet:py-1.5"
              >
                <ArrowLeft className="w-3.5 h-3.5" /> Tutte le Wishlist
              </button>
              <div className="font-display text-lg font-bold text-white">
                {activeWlObj.icon || '⭐'} {activeWlObj.name}
              </div>
              {activeWlObj.description && (
                <div className="text-xs text-slate-400">{activeWlObj.description}</div>
              )}
            </div>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => openWlModal(activeWlObj)}
                className="px-3 py-1.5 mobile-tablet:py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs flex items-center gap-1 cursor-pointer"
              >
                <Edit3 className="w-3.5 h-3.5" /> Modifica
              </button>
              {wishlists.length > 1 && (
                <button
                  type="button"
                  onClick={() =>
                    setConfirmState({
                      title: 'Elimina Wishlist',
                      message: `Eliminare "${activeWlObj.name}"? Le sue carte verranno spostate automaticamente in un'altra wishlist.`,
                      onConfirm: async () => {
                        try {
                          await deleteWishlistMeta(activeWlObj.id);
                          setActiveList('ALL');
                        } catch (err) {
                          addToast((err as Error).message || 'Errore eliminazione wishlist.', 'error');
                        } finally {
                          setConfirmState(null);
                        }
                      },
                    })
                  }
                  className="px-3 py-1.5 mobile-tablet:py-2 rounded-xl bg-rose-500/15 border border-rose-500/35 text-rose-300 text-xs cursor-pointer"
                >
                  ✕ Elimina
                </button>
              )}
            </div>
          </div>
        ) : null}
      </div>

      {/* Wishlist Items Grid (Clickable -> Detail Modal!) */}
      {filtered.length === 0 ? (
        <div className="vault-panel rounded-2xl p-12 text-center text-sm text-slate-500">
          Nessuna carta in questa wishlist. Clicca <strong>+ Aggiungi Carta</strong> per iniziare!
        </div>
      ) : (
        <>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-4">
          {visibleItems.map((item) => {
            const dealAlert = Boolean(item.priceEur > 0 && item.targetPriceEur && item.targetPriceEur > 0 && item.priceEur <= item.targetPriceEur);
            const delta = computePriceDelta(item.priceEur, item.initialPrice, 1);
            const isSel = selectedIds.has(item.id);
            const isVintageMismatch = isNonEnglishVintagePricingMismatch(item.setCode, item.language);
            const cmUrl = isVintageMismatch
              ? buildCardmarketSearchUrl(item.name, item.setName, item.layout, item.language, item.setCode)
              : sanitizeCardmarketUrl(item.cardmarketUrl) ||
                buildCardmarketSearchUrl(item.name, item.setName, item.layout, item.language, item.setCode);
            return (
              <article
                key={item.id}
                style={{ contentVisibility: 'auto', containIntrinsicSize: 'auto 180px' }}
                className={`vault-panel rounded-2xl p-3 flex flex-col gap-2.5 hover:border-amber-500/50 transition ${
                  isSel
                    ? 'border-indigo-400 ring-2 ring-indigo-500/40'
                    : dealAlert
                    ? 'border-emerald-500/60'
                    : ''
                }`}
              >
                <button
                  type="button"
                  aria-label={selectMode ? `Seleziona ${item.printedName || item.name}` : `Dettagli ${item.printedName || item.name}`}
                  onClick={() => (selectMode ? toggleSelect(item.id) : setInspectItemId(item.id))}
                  className="flex gap-3 text-left w-full cursor-pointer rounded-xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400"
                >
                  <div className={`relative w-20 h-28 rounded-xl overflow-hidden shrink-0 ${item.foil ? 'foil-shimmer' : ''}`}>
                    <img
                      width={240}
                      height={336}
                      src={getCardImageUrl(item)}
                      alt={item.name}
                      onError={(e) => handleCardImgError(e, item.name, item.scryfallId)}
                      loading="lazy"
                      decoding="async"
                      className="w-full h-full object-cover shadow"
                    />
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
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="font-semibold text-sm text-white truncate" title={item.name}>
                      {item.printedName || item.name}
                    </div>
                    <ManaCost cost={item.manaCost} size="xs" />
                    <div className="text-[11px] text-slate-400 font-mono">
                      {item.setCode || 'ANY'} · {item.condition || 'NM'} · {item.language || 'IT'} • {item.qty}x
                    </div>
                    <div className="flex items-baseline gap-2">
                      <span className="text-sm font-bold text-emerald-300">{formatEur(item.priceEur)}</span>
                      {item.priceLocked && (
                        <span title="Prezzo manuale bloccato" className="text-[10px] text-sky-300">🔒</span>
                      )}
                      {delta.hasDelta && (
                        <span
                          className={`text-[10px] font-bold ${
                            delta.diff <= 0 ? 'text-emerald-400' : 'text-rose-400'
                          }`}
                        >
                          {delta.diff > 0 ? '+' : ''}
                          {formatEur(delta.diff)}
                        </span>
                      )}
                    </div>
                    {isVintageMismatch && (
                      <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-amber-500/15 border border-amber-500/35 text-amber-200 text-[9px] font-semibold">
                        <AlertTriangle className="w-2.5 h-2.5" /> Vintage {item.language} (verifica CM)
                      </span>
                    )}
                    {dealAlert && (
                      <span className="inline-block px-2 py-0.5 rounded bg-emerald-500/20 text-emerald-300 text-[10px] font-bold">
                        🔥 Sotto target ({formatEur(item.targetPriceEur)})
                      </span>
                    )}
                  </div>
                </button>

                <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-800/70">
                  <select
                    value={item.priority || 'media'}
                    aria-label={`Priorità per ${item.printedName || item.name}`}
                    disabled={movingIds.has(item.id)}
                    onChange={async (e) => {
                      try {
                        await updateWishlistItem({
                          ...item,
                          priority: e.target.value as 'alta' | 'media' | 'bassa',
                        });
                      } catch (err) {
                        addToast((err as Error).message || 'Errore aggiornamento priorità.', 'error');
                      }
                    }}
                    className="px-2 py-1 mobile-tablet:py-1.5 rounded-lg bg-slate-900 border border-slate-700 text-[11px] text-slate-200 disabled:opacity-50"
                  >
                    <option value="alta">🔴 Alta</option>
                    <option value="media">🟡 Media</option>
                    <option value="bassa">🟢 Bassa</option>
                  </select>

                  <div className="flex items-center gap-1.5 mobile-tablet:gap-2">
                    <a
                      href={cmUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      aria-label={`Cerca ${item.name} su Cardmarket`}
                      title="Cerca su Cardmarket"
                      className="p-1.5 mobile-tablet:p-2.5 rounded-lg bg-blue-500/15 text-blue-300 hover:bg-blue-500/25"
                    >
                      <ExternalLink className="w-3.5 h-3.5 mobile-tablet:w-4 mobile-tablet:h-4" />
                    </a>
                    <button
                      type="button"
                      disabled={movingIds.has(item.id)}
                      aria-label={`Sposta ${item.printedName || item.name} in Collezione`}
                      title="Acquistata! Sposta in Collezione"
                      onClick={async () => {
                        if (movingIds.has(item.id)) return;
                        setMovingIds((prev) => {
                          const next = new Set(prev);
                          next.add(item.id);
                          return next;
                        });
                        try {
                          await moveWishlistToCollection(item.id, bulkDestAlbumId);
                        } catch (err) {
                          addToast((err as Error).message || 'Errore spostamento in Collezione.', 'error');
                        } finally {
                          setMovingIds((prev) => {
                            if (!prev.has(item.id)) return prev;
                            const next = new Set(prev);
                            next.delete(item.id);
                            return next;
                          });
                        }
                      }}
                      className="px-2 py-1 mobile-tablet:px-3 mobile-tablet:py-2 rounded-lg bg-emerald-600/25 hover:bg-emerald-600/40 disabled:opacity-50 text-emerald-200 text-[11px] font-semibold flex items-center gap-1 cursor-pointer"
                    >
                      <ArrowRightCircle className="w-3.5 h-3.5" /> Vault
                    </button>
                    <button
                      type="button"
                      disabled={movingIds.has(item.id)}
                      aria-label={`Rimuovi ${item.name} dalla wishlist`}
                      title="Rimuovi"
                      onClick={() =>
                        setConfirmState({
                          title: 'Rimuovi dalla Wishlist',
                          message: `Eliminare "${item.name}" dalla wishlist?`,
                          onConfirm: async () => {
                            try {
                              await deleteWishlistItem(item.id);
                            } catch {
                              // Error toast already emitted by useVaultStore.deleteWishlistItem
                            } finally {
                              setConfirmState(null);
                            }
                          },
                        })
                      }
                      className="p-1.5 mobile-tablet:p-2.5 rounded-lg text-slate-500 hover:text-rose-400 disabled:opacity-40 cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5 mobile-tablet:w-4 mobile-tablet:h-4" />
                    </button>
                  </div>
                </div>
              </article>
            );
          })}
        </div>
        {filtered.length > visibleCount && (
          <div className="flex flex-wrap justify-center gap-2 pt-2">
            <button
              type="button"
              onClick={() => setVisibleCount((n) => n + 60)}
              className="px-4 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-xs font-semibold text-slate-200 cursor-pointer"
            >
              Mostra altri ({filtered.length - visibleCount} rimanenti)
            </button>
            {filtered.length <= 500 && (
              <button
                type="button"
                onClick={() => setVisibleCount(filtered.length)}
                className="px-4 py-2 rounded-xl bg-amber-500/20 hover:bg-amber-500/30 text-xs font-semibold text-amber-200 cursor-pointer"
              >
                Mostra tutte ({filtered.length})
              </button>
            )}
          </div>
        )}
        </>
      )}

      {/* Create / Edit Wishlist Modal */}
      {wlModalOpen && (
        <FocusTrapDialog
          aria-label={editingWl ? 'Modifica Wishlist' : 'Nuova Wishlist'}
          onClick={(e) => {
            if (e.target === e.currentTarget && isMobileOrTablet && !savingWl) setWlModalOpen(false);
          }}
          className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-4 av-modal-backdrop"
        >
          <form onSubmit={handleSaveWl} className="vault-panel max-w-md w-full rounded-2xl p-5 space-y-4 text-xs av-modal-panel">
            <div className="flex items-center justify-between gap-2 border-b border-slate-800 pb-3">
              <h3 className="font-display text-lg font-bold text-white">
                {editingWl ? 'Modifica Wishlist' : 'Nuova Wishlist'}
              </h3>
              <button
                type="button"
                aria-label="Chiudi"
                disabled={savingWl}
                onClick={() => setWlModalOpen(false)}
                className="text-slate-400 hover:text-white disabled:opacity-40 cursor-pointer av-modal-close shrink-0"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <div>
              <label htmlFor={wlNameId} className="block text-slate-400 mb-1">Nome *</label>
              <input
                id={wlNameId}
                type="text"
                required
                maxLength={80}
                autoFocus={!isTouchDevice}
                disabled={savingWl}
                value={wlName}
                onChange={(e) => setWlName(e.target.value)}
                placeholder="Es. Upgrade Commander Atraxa"
                className="w-full px-3 py-2 rounded-xl bg-slate-900 border border-slate-700 text-sm text-white disabled:opacity-50"
              />
            </div>
            <div>
              <label htmlFor={wlDescId} className="block text-slate-400 mb-1">Descrizione</label>
              <input
                id={wlDescId}
                type="text"
                maxLength={300}
                disabled={savingWl}
                value={wlDesc}
                onChange={(e) => setWlDesc(e.target.value)}
                className="w-full px-3 py-2 rounded-xl bg-slate-900 border border-slate-700 text-white disabled:opacity-50"
              />
            </div>
            <div>
              <span id={wlColorLabelId} className="block text-slate-400 mb-1.5">Colore</span>
              <div role="group" aria-labelledby={wlColorLabelId} className="flex flex-wrap gap-1.5">
                {ACCENT_COLORS.map((c) => (
                  <button
                    key={c.id}
                    type="button"
                    aria-pressed={wlColor === c.hex}
                    disabled={savingWl}
                    onClick={() => setWlColor(c.hex)}
                    className={`px-2.5 py-1 mobile-tablet:py-2 rounded-lg border flex items-center gap-1 cursor-pointer disabled:opacity-50 ${
                      wlColor === c.hex ? 'border-white text-white bg-white/10' : 'border-slate-700 text-slate-400'
                    }`}
                  >
                    <span className="w-2.5 h-2.5 rounded-full" style={{ backgroundColor: c.hex }} />
                    {c.label}
                  </button>
                ))}
              </div>
            </div>
            <div className="flex flex-wrap justify-end gap-2 pt-2 border-t border-slate-800 av-modal-footer">
              <button
                type="button"
                disabled={savingWl}
                onClick={() => setWlModalOpen(false)}
                className="px-4 py-2 rounded-xl bg-slate-800 text-slate-300 disabled:opacity-40 cursor-pointer"
              >
                Annulla
              </button>
              <button
                type="submit"
                disabled={savingWl}
                className="px-4 py-2 rounded-xl bg-amber-500 text-slate-950 font-bold cursor-pointer disabled:opacity-50"
              >
                {savingWl ? 'Salvataggio...' : 'Salva Wishlist'}
              </button>
            </div>
          </form>
        </FocusTrapDialog>
      )}

      {addOpen && (
        <Suspense fallback={null}>
          <CardAddModal
            open={true}
            onClose={() => setAddOpen(false)}
            defaultTarget="wishlist"
            defaultWishlistId={activeList !== 'ALL' ? activeList : undefined}
          />
        </Suspense>
      )}

      {/* Bulk Add List / CSV directly to Wishlist */}
      {bulkAddOpen && (
        <FocusTrapDialog
          aria-label="Aggiunta Multipla in Wishlist"
          onEscape={() => !bulkImporting && setBulkAddOpen(false)}
          onClick={(e) => {
            if (e.target === e.currentTarget && !bulkImporting) setBulkAddOpen(false);
          }}
          className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-4 av-modal-backdrop"
        >
          <form
            onSubmit={handleBulkImportWishlist}
            className="vault-panel max-w-xl w-full rounded-2xl p-5 space-y-4 text-xs av-modal-panel"
          >
            <div className="flex items-center justify-between border-b border-slate-800 pb-3">
              <h3 className="font-display text-lg font-bold text-white flex items-center gap-2">
                <ListPlus className="w-5 h-5 text-indigo-400" /> Aggiunta Multipla in Wishlist
              </h3>
              <button
                type="button"
                aria-label="Chiudi"
                disabled={bulkImporting}
                onClick={() => setBulkAddOpen(false)}
                className="text-slate-400 hover:text-white disabled:opacity-40 cursor-pointer av-modal-close"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label htmlFor="wl-bulk-dest" className="block text-slate-400 mb-1">
                  Wishlist di destinazione
                </label>
                <select
                  id="wl-bulk-dest"
                  disabled={bulkImporting}
                  value={bulkTargetWlId || (activeList !== 'ALL' ? activeList : wishlists[0]?.id || '')}
                  onChange={(e) => setBulkTargetWlId(e.target.value)}
                  className="w-full px-3 py-2 rounded-xl bg-slate-900 border border-slate-700 text-white"
                >
                  {wishlists.map((w) => (
                    <option key={w.id} value={w.id}>
                      {w.icon || '⭐'} {w.name}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label htmlFor="wl-bulk-priority" className="block text-slate-400 mb-1">
                  Priorità predefinita
                </label>
                <select
                  id="wl-bulk-priority"
                  disabled={bulkImporting}
                  value={bulkPriority}
                  onChange={(e) => setBulkPriority(e.target.value as 'alta' | 'media' | 'bassa')}
                  className="w-full px-3 py-2 rounded-xl bg-slate-900 border border-slate-700 text-white"
                >
                  <option value="alta">🔴 Alta</option>
                  <option value="media">🟡 Media</option>
                  <option value="bassa">🟢 Bassa</option>
                </select>
              </div>
            </div>

            <div>
              <label htmlFor="wl-bulk-textarea" className="block text-slate-400 mb-1">
                Incolla una lista (1 carta per riga) oppure CSV (ManaBox, Moxfield, Sorted, Cardmarket)
              </label>
              <textarea
                id="wl-bulk-textarea"
                rows={7}
                required
                disabled={bulkImporting}
                value={bulkText}
                onChange={(e) => setBulkText(e.target.value)}
                placeholder={`Es:\n1 Cyclonic Rift (RVR)\n1 Rhystic Study (WOT) *F*\n2 Smothering Tithe`}
                className="w-full p-3 rounded-xl bg-slate-900 border border-slate-700 font-mono text-slate-100 disabled:opacity-50"
              />
            </div>

            {bulkImporting && bulkProgress && (
              <div className="text-[11px] text-indigo-200 flex items-center gap-2">
                <Loader2 className="w-3.5 h-3.5 animate-spin" /> {bulkProgress}
              </div>
            )}

            <div className="flex justify-end gap-2 pt-2 border-t border-slate-800 av-modal-footer">
              <button
                type="button"
                disabled={bulkImporting}
                onClick={() => setBulkAddOpen(false)}
                className="px-4 py-2 rounded-xl bg-slate-800 text-slate-300 disabled:opacity-40 cursor-pointer"
              >
                Annulla
              </button>
              <button
                type="submit"
                disabled={bulkImporting || !bulkText.trim()}
                className="px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 text-white font-semibold flex items-center gap-1.5 cursor-pointer"
              >
                {bulkImporting ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <ListPlus className="w-3.5 h-3.5" />}
                {bulkImporting ? 'Risoluzione...' : 'Aggiungi tutte alla Wishlist'}
              </button>
            </div>
          </form>
        </FocusTrapDialog>
      )}
      {inspectItem && (() => {
        const idx = filtered.findIndex((w) => w.id === inspectItem.id);
        return (
          <Suspense fallback={null}>
            <CardDetailModal
              card={null}
              wishlistItem={inspectItem}
              onClose={() => setInspectItemId(null)}
              hasPrev={idx > 0}
              hasNext={idx >= 0 && idx < filtered.length - 1}
              positionLabel={idx >= 0 ? `${idx + 1} / ${filtered.length}` : undefined}
              onPrev={() => idx > 0 && setInspectItemId(filtered[idx - 1].id)}
              onNext={() =>
                idx >= 0 && idx < filtered.length - 1 && setInspectItemId(filtered[idx + 1].id)
              }
            />
          </Suspense>
        );
      })()}
      {dealsOpen && (
        <Suspense fallback={null}>
          <CardmarketDealsModal open={true} onClose={() => setDealsOpen(false)} />
        </Suspense>
      )}
      {confirmState && (
        <ConfirmModal
          open={true}
          title={confirmState.title}
          message={confirmState.message}
          confirmLabel={confirmState.confirmLabel || 'Elimina'}
          danger={confirmState.danger ?? true}
          onConfirm={() => confirmState.onConfirm()}
          onCancel={() => setConfirmState(null)}
        />
      )}
    </div>
  );
};

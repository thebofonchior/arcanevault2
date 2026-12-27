import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Copy,
  Download,
  LayoutGrid,
  List,
  Loader2,
  Printer,
  RefreshCw,
  RotateCw,
  Search,
  Sparkles,
  X,
} from 'lucide-react';
import type { DeckRecord } from '../types/mtg';
import {
  buildTokenProxyPrintHtml,
  filterTokensByZones,
  findOwnedTokenQty,
  formatDeckTokensChecklist,
  type DeckTokenCategory,
  type DeckTokenEntry,
  type DeckTokenProducer,
  type DeckTokensScanResult,
} from '../lib/deckTokens';
import {
  downloadTextFile,
  getFallbackCardSvg,
  handleCardImgError,
  matchesSearchQuery,
  sanitizeScryfallImageUrl,
} from '../lib/mtgUtils';
import { useVaultStore } from '../store/useVaultStore';
import { ColorIdentityPips, OracleText } from './ManaSymbol';
import { DeckTokenDetailDialog } from './DeckTokenDetailDialog';

interface DeckTokensTabProps {
  deck: DeckRecord;
  scan: DeckTokensScanResult | null;
  loading: boolean;
  error: string | null;
  onRefresh: () => void;
  onJumpToProducer?: (producer: DeckTokenProducer) => void;
}

type CategoryFilter = 'all' | DeckTokenCategory;
type TokenSortMode = 'producers_desc' | 'name_asc' | 'category';

const CATEGORY_META: Record<
  DeckTokenCategory,
  { label: string; shortLabel: string; badgeClass: string }
> = {
  creature: {
    label: 'Creature',
    shortLabel: 'Creatura',
    badgeClass: 'bg-emerald-500/20 border-emerald-400/35 text-emerald-200',
  },
  noncreature: {
    label: 'Artefatti & Altri Token',
    shortLabel: 'Token',
    badgeClass: 'bg-amber-500/20 border-amber-400/35 text-amber-200',
  },
  emblem_marker: {
    label: 'Emblemi & Marcatori',
    shortLabel: 'Emblema / Marc.',
    badgeClass: 'bg-purple-500/20 border-purple-400/35 text-purple-200',
  },
};

export const DeckTokensTab: React.FC<DeckTokensTabProps> = ({
  deck,
  scan,
  loading,
  error,
  onRefresh,
  onJumpToProducer,
}) => {
  const collection = useVaultStore((s) => s.collection);
  const wishlists = useVaultStore((s) => s.meta.wishlists);
  const addWishlistItem = useVaultStore((s) => s.addWishlistItem);
  const addToast = useVaultStore((s) => s.addToast);

  const [includeSideboard, setIncludeSideboard] = useState(true);
  const [includeMaybeboard, setIncludeMaybeboard] = useState(false);
  const [categoryFilter, setCategoryFilter] = useState<CategoryFilter>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [sortMode, setSortMode] = useState<TokenSortMode>('producers_desc');
  const [viewMode, setViewMode] = useState<'grid' | 'list'>('grid');
  const [flippedKeys, setFlippedKeys] = useState<Record<string, boolean>>({});
  const [selectedToken, setSelectedToken] = useState<DeckTokenEntry | null>(null);
  const [copiedChecklist, setCopiedChecklist] = useState(false);

  // Token Proxy A4 Dialog state
  const [proxyOpen, setProxyOpen] = useState(false);
  const [proxyQuantities, setProxyQuantities] = useState<Record<string, number>>({});
  const [proxyIncludeBacks, setProxyIncludeBacks] = useState(true);
  const proxyDialogRef = useRef<HTMLDialogElement | null>(null);
  const proxyTitleId = useId();
  const copyTimerRef = useRef<number | null>(null);

  useEffect(() => {
    setSelectedToken(null);
    setFlippedKeys({});
    setSearchQuery('');
    setCategoryFilter('all');
    setProxyOpen(false);
  }, [deck.id]);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  // Sync native <dialog> for Token Proxy A4
  useEffect(() => {
    const dialog = proxyDialogRef.current;
    if (!dialog) return;
    if (proxyOpen) {
      if (!dialog.open) dialog.showModal();
    } else if (dialog.open) {
      dialog.close();
    }
  }, [proxyOpen]);

  // Safari light-dismiss fallback for Proxy A4 <dialog closedby="any">
  useEffect(() => {
    const dialog = proxyDialogRef.current;
    if (!dialog) return;
    if ('closedBy' in HTMLDialogElement.prototype) return;

    let pressedOutside = false;
    const isOutside = (e: PointerEvent): boolean => {
      const r = dialog.getBoundingClientRect();
      return (
        e.clientX < r.left ||
        e.clientX > r.right ||
        e.clientY < r.top ||
        e.clientY > r.bottom
      );
    };
    const onDown = (e: PointerEvent) => {
      pressedOutside = isOutside(e);
    };
    const onUp = (e: PointerEvent) => {
      if (pressedOutside && isOutside(e) && dialog.open) {
        dialog.close();
      }
      pressedOutside = false;
    };
    dialog.addEventListener('pointerdown', onDown);
    dialog.addEventListener('pointerup', onUp);
    return () => {
      dialog.removeEventListener('pointerdown', onDown);
      dialog.removeEventListener('pointerup', onUp);
    };
  }, []);

  const hasSideboardCards = (deck.sideboard || []).length > 0;
  const hasMaybeboardCards = (deck.maybeboard || []).length > 0;

  const zoneFilteredTokens = useMemo(
    () =>
      filterTokensByZones(scan?.tokens || [], {
        includeSideboard: hasSideboardCards && includeSideboard,
        includeMaybeboard: hasMaybeboardCards && includeMaybeboard,
      }),
    [scan, hasSideboardCards, includeSideboard, hasMaybeboardCards, includeMaybeboard]
  );

  // Extra tokens sitting in sideboard / maybeboard when currently toggled off
  const hiddenMaybeboardExtras = useMemo(() => {
    if (!hasMaybeboardCards || includeMaybeboard || !scan?.tokens.length) return 0;
    const withMaybe = filterTokensByZones(scan.tokens, {
      includeSideboard: hasSideboardCards && includeSideboard,
      includeMaybeboard: true,
    });
    return Math.max(0, withMaybe.length - zoneFilteredTokens.length);
  }, [scan, hasMaybeboardCards, includeMaybeboard, hasSideboardCards, includeSideboard, zoneFilteredTokens.length]);

  const hiddenSideboardExtras = useMemo(() => {
    if (!hasSideboardCards || includeSideboard || !scan?.tokens.length) return 0;
    const withSide = filterTokensByZones(scan.tokens, {
      includeSideboard: true,
      includeMaybeboard: hasMaybeboardCards && includeMaybeboard,
    });
    return Math.max(0, withSide.length - zoneFilteredTokens.length);
  }, [scan, hasSideboardCards, includeSideboard, hasMaybeboardCards, includeMaybeboard, zoneFilteredTokens.length]);

  const ownedQtyByKey = useMemo(() => {
    const map = new Map<string, number>();
    for (const tok of zoneFilteredTokens) {
      map.set(tok.key, findOwnedTokenQty(tok, collection));
    }
    return map;
  }, [zoneFilteredTokens, collection]);

  const categoryCounts = useMemo(() => {
    const counts = { all: zoneFilteredTokens.length, creature: 0, noncreature: 0, emblem_marker: 0 };
    for (const tok of zoneFilteredTokens) {
      counts[tok.category] += 1;
    }
    return counts;
  }, [zoneFilteredTokens]);

  const uniqueProducerCount = useMemo(() => {
    const ids = new Set<string>();
    for (const tok of zoneFilteredTokens) {
      for (const p of tok.producers) {
        ids.add(`${p.zone}:${p.cardId}`);
      }
    }
    return ids.size;
  }, [zoneFilteredTokens]);

  const visibleTokens = useMemo(() => {
    const q = searchQuery.trim();
    const list = zoneFilteredTokens.filter((tok) => {
      if (categoryFilter !== 'all' && tok.category !== categoryFilter) return false;
      if (q) {
        const hay = `${tok.name} ${tok.typeLine} ${tok.oracleText || ''} ${tok.producers
          .map((p) => `${p.name} ${p.printedName || ''}`)
          .join(' ')}`;
        if (!matchesSearchQuery(hay, q)) return false;
      }
      return true;
    });

    const catOrder: Record<DeckTokenCategory, number> = {
      creature: 0,
      noncreature: 1,
      emblem_marker: 2,
    };

    return list.slice().sort((a, b) => {
      if (sortMode === 'name_asc') return a.name.localeCompare(b.name);
      if (sortMode === 'category') {
        return (
          catOrder[a.category] - catOrder[b.category] ||
          b.producers.length - a.producers.length ||
          a.name.localeCompare(b.name)
        );
      }
      return (
        b.producers.length - a.producers.length ||
        catOrder[a.category] - catOrder[b.category] ||
        a.name.localeCompare(b.name)
      );
    });
  }, [zoneFilteredTokens, categoryFilter, searchQuery, sortMode]);

  const handleCopyChecklist = async () => {
    if (!zoneFilteredTokens.length) return;
    try {
      const txt = formatDeckTokensChecklist(deck.name, zoneFilteredTokens);
      await navigator.clipboard.writeText(txt);
      setCopiedChecklist(true);
      addToast('Lista token copiata negli appunti!', 'success');
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = window.setTimeout(() => {
        copyTimerRef.current = null;
        setCopiedChecklist(false);
      }, 2200);
    } catch {
      addToast('Impossibile copiare negli appunti su questo browser.', 'warning');
    }
  };

  const openProxyModal = () => {
    const initial: Record<string, number> = {};
    for (const tok of zoneFilteredTokens) {
      initial[tok.key] = proxyQuantities[tok.key] ?? 1;
    }
    setProxyQuantities(initial);
    setProxyOpen(true);
  };

  const proxyPrintItems = useMemo(() => {
    const items: Array<{ name: string; image?: string; scryfallId?: string; qty: number }> = [];
    for (const tok of zoneFilteredTokens) {
      const qty = Math.max(0, Math.min(24, proxyQuantities[tok.key] ?? 1));
      if (qty <= 0) continue;
      items.push({
        name: tok.name,
        image: tok.image,
        scryfallId: tok.scryfallId,
        qty,
      });
      if (proxyIncludeBacks && tok.isDoubleFaced && tok.imageBack) {
        items.push({
          name: `${tok.name} (Retro)`,
          image: tok.imageBack,
          scryfallId: tok.scryfallId,
          qty,
        });
      }
    }
    return items;
  }, [zoneFilteredTokens, proxyQuantities, proxyIncludeBacks]);

  const totalProxyCards = useMemo(
    () => proxyPrintItems.reduce((sum, item) => sum + item.qty, 0),
    [proxyPrintItems]
  );

  const handleDownloadProxyHtml = () => {
    if (!totalProxyCards) return;
    const html = buildTokenProxyPrintHtml(deck.name, proxyPrintItems);
    const safeName =
      (deck.name || 'mazzo').replace(/[\\/:*?"<>|\s]+/g, '_').replace(/^_+|_+$/g, '') || 'mazzo';
    downloadTextFile(`token-proxy-${safeName}.html`, html, 'text/html;charset=utf-8');
    addToast('File HTML A4 dei Token pronto per la stampa scaricato!', 'success');
  };

  const handleAddTokenToWishlist = async (tok: DeckTokenEntry, variantScryfallId: string) => {
    const targetWl = wishlists[0]?.id || 'wish_main';
    const variant = tok.variants.find((v) => v.scryfallId === variantScryfallId) || tok.variants[0];
    try {
      await addWishlistItem({
        scryfallId: variant?.scryfallId || tok.scryfallId,
        name: tok.name,
        setCode: variant?.setCode || tok.setCode || 'TKN',
        setName: variant?.setName || tok.setName,
        collectorNumber: variant?.collectorNumber || tok.collectorNumber,
        typeLine: tok.typeLine,
        colors: tok.colors,
        colorIdentity: tok.colors,
        oracleText: tok.oracleText,
        power: tok.power,
        toughness: tok.toughness,
        image: variant?.image || tok.image,
        imageBack: variant?.imageBack || tok.imageBack,
        foil: false,
        condition: 'NM',
        language: 'EN',
        qty: 1,
        priceEur: variant?.priceEur || tok.priceEur || 0,
        initialPrice: variant?.priceEur || tok.priceEur || 0,
        cardmarketUrl: variant?.cardmarketUrl || tok.cardmarketUrl,
        wishlistId: targetWl,
        priority: 'bassa',
        notes: `Token per mazzo: ${deck.name}`,
      });
      addToast(`Token "${tok.name}" aggiunto alla Wishlist!`, 'success');
    } catch (err) {
      addToast((err as Error).message || 'Errore aggiunta token alla Wishlist.', 'error');
    }
  };

  return (
    <div className="space-y-5">
      {/* Header & Summary Panel */}
      <section className="vault-panel rounded-2xl p-5 phone:p-4 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="space-y-1 min-w-0">
            <h2 className="font-display text-lg font-bold text-white flex items-center gap-2">
              <Sparkles className="w-5 h-5 text-amber-400 shrink-0" aria-hidden="true" />
              Token, Pedine &amp; Emblemi del Mazzo
            </h2>
            <p className="text-xs text-slate-400">
              Rilevamento automatico ufficiale via Scryfall di tutte le pedine creatura, token artefatto/incantesimo,
              emblemi, dungeon e marcatori prodotti dalle carte del tuo mazzo.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-1.5 text-xs">
            <button
              type="button"
              disabled={loading}
              onClick={onRefresh}
              className="px-3 py-1.5 mobile-tablet:py-2 rounded-xl bg-slate-800 hover:bg-slate-700 disabled:opacity-50 text-slate-200 font-semibold inline-flex items-center gap-1.5 cursor-pointer"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} aria-hidden="true" />
              Aggiorna
            </button>
            <button
              type="button"
              disabled={!zoneFilteredTokens.length}
              onClick={handleCopyChecklist}
              className="px-3 py-1.5 mobile-tablet:py-2 rounded-xl bg-slate-800 hover:bg-slate-700 disabled:opacity-40 text-slate-200 font-semibold inline-flex items-center gap-1.5 cursor-pointer"
            >
              {copiedChecklist ? (
                <Check className="w-3.5 h-3.5 text-emerald-400" aria-hidden="true" />
              ) : (
                <Copy className="w-3.5 h-3.5" aria-hidden="true" />
              )}
              {copiedChecklist ? 'Copiata ✓' : 'Copia Lista'}
            </button>
            <button
              type="button"
              disabled={!zoneFilteredTokens.length}
              onClick={openProxyModal}
              className="px-3 py-1.5 mobile-tablet:py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 disabled:opacity-40 text-white font-semibold inline-flex items-center gap-1.5 cursor-pointer"
            >
              <Printer className="w-3.5 h-3.5" aria-hidden="true" /> Proxy Token A4
            </button>
          </div>
        </div>

        {/* KPI Cards */}
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 text-xs">
          <div className="p-3 rounded-xl bg-slate-900/90 border border-slate-800">
            <div className="text-[10px] uppercase tracking-wider text-slate-400">Token Unici</div>
            <div className="text-xl font-display font-bold text-white mt-0.5">
              {loading && !scan ? '—' : zoneFilteredTokens.length}
            </div>
          </div>
          <div className="p-3 rounded-xl bg-slate-900/90 border border-slate-800">
            <div className="text-[10px] uppercase tracking-wider text-slate-400">Creature / Altri</div>
            <div className="text-xl font-display font-bold text-emerald-300 mt-0.5">
              {loading && !scan ? '—' : `${categoryCounts.creature} / ${categoryCounts.noncreature}`}
            </div>
          </div>
          <div className="p-3 rounded-xl bg-slate-900/90 border border-slate-800">
            <div className="text-[10px] uppercase tracking-wider text-slate-400">Emblemi &amp; Marcatori</div>
            <div className="text-xl font-display font-bold text-purple-300 mt-0.5">
              {loading && !scan ? '—' : categoryCounts.emblem_marker}
            </div>
          </div>
          <div className="p-3 rounded-xl bg-slate-900/90 border border-slate-800">
            <div className="text-[10px] uppercase tracking-wider text-slate-400">Carte Generatrici</div>
            <div className="text-xl font-display font-bold text-amber-300 mt-0.5">
              {loading && !scan ? '—' : uniqueProducerCount}
            </div>
          </div>
        </div>

        {/* Filters & Controls */}
        <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-slate-800/80 text-xs">
          <div className="relative flex-1 min-w-[210px] phone:basis-full">
            <Search
              className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2"
              aria-hidden="true"
            />
            <input
              type="search"
              aria-label="Cerca token o carta generatrice"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Cerca token, tipo, abilità o carta generatrice..."
              className="w-full pl-8 pr-3 py-1.5 mobile-tablet:py-2 rounded-xl bg-slate-900 border border-slate-700 text-white focus:outline-none focus:border-indigo-500"
            />
          </div>

          <div className="flex flex-wrap items-center gap-1">
            {(
              [
                ['all', `Tutti (${categoryCounts.all})`],
                ['creature', `Creature (${categoryCounts.creature})`],
                ['noncreature', `Artefatti & Altri (${categoryCounts.noncreature})`],
                ['emblem_marker', `Emblemi & Marc. (${categoryCounts.emblem_marker})`],
              ] as const
            ).map(([id, label]) => (
              <button
                key={id}
                type="button"
                aria-pressed={categoryFilter === id}
                onClick={() => setCategoryFilter(id)}
                className={`px-2.5 py-1.5 rounded-xl border font-semibold transition cursor-pointer ${
                  categoryFilter === id
                    ? 'bg-indigo-600/30 border-indigo-400 text-white'
                    : 'bg-slate-900 border-slate-800 text-slate-400 hover:text-slate-200'
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          <select
            aria-label="Ordina token per"
            value={sortMode}
            onChange={(e) => setSortMode(e.target.value as TokenSortMode)}
            className="px-2.5 py-1.5 mobile-tablet:py-2 rounded-xl bg-slate-900 border border-slate-700 text-slate-200"
          >
            <option value="producers_desc">Ordina: Più usati ↓</option>
            <option value="name_asc">Ordina: Nome A–Z</option>
            <option value="category">Ordina: Categoria</option>
          </select>

          <div className="inline-flex rounded-xl bg-slate-900 p-0.5 border border-slate-800">
            <button
              type="button"
              aria-label="Vista griglia carte"
              aria-pressed={viewMode === 'grid'}
              onClick={() => setViewMode('grid')}
              className={`px-2.5 py-1.5 rounded-lg inline-flex items-center gap-1 font-semibold cursor-pointer ${
                viewMode === 'grid' ? 'bg-indigo-600 text-white' : 'text-slate-400 hover:text-white'
              }`}
            >
              <LayoutGrid className="w-3.5 h-3.5" aria-hidden="true" /> Griglia
            </button>
            <button
              type="button"
              aria-label="Vista lista compatta"
              aria-pressed={viewMode === 'list'}
              onClick={() => setViewMode('list')}
              className={`px-2.5 py-1.5 rounded-lg inline-flex items-center gap-1 font-semibold cursor-pointer ${
                viewMode === 'list' ? 'bg-indigo-600 text-white' : 'text-slate-400 hover:text-white'
              }`}
            >
              <List className="w-3.5 h-3.5" aria-hidden="true" /> Lista
            </button>
          </div>
        </div>

        {(hasSideboardCards || hasMaybeboardCards) && (
          <div className="flex flex-wrap items-center gap-4 text-xs text-slate-300">
            {hasSideboardCards && (
              <label className="inline-flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={includeSideboard}
                  onChange={(e) => setIncludeSideboard(e.target.checked)}
                  className="accent-indigo-500 mobile-tablet:w-4 mobile-tablet:h-4"
                />
                <span>
                  Includi Sideboard
                  {hiddenSideboardExtras > 0 && (
                    <span className="ml-1 text-sky-300 font-semibold">(+{hiddenSideboardExtras})</span>
                  )}
                </span>
              </label>
            )}
            {hasMaybeboardCards && (
              <label className="inline-flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={includeMaybeboard}
                  onChange={(e) => setIncludeMaybeboard(e.target.checked)}
                  className="accent-indigo-500 mobile-tablet:w-4 mobile-tablet:h-4"
                />
                <span>
                  Includi Maybeboard
                  {hiddenMaybeboardExtras > 0 && (
                    <span className="ml-1 text-amber-300 font-semibold">(+{hiddenMaybeboardExtras})</span>
                  )}
                </span>
              </label>
            )}
          </div>
        )}

        {scan && scan.unresolvedCardsCount > 0 && (
          <div className="p-2.5 rounded-xl bg-amber-500/10 border border-amber-500/30 text-[11px] text-amber-200 flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 shrink-0 text-amber-400" aria-hidden="true" />
            <span>
              {scan.unresolvedCardsCount}{' '}
              {scan.unresolvedCardsCount === 1
                ? 'carta del mazzo non è stata risolta'
                : 'carte del mazzo non sono state risolte'}{' '}
              su Scryfall in questa scansione. Prova a cliccare <strong>Aggiorna</strong> se mancano dei token.
            </span>
          </div>
        )}
      </section>

      {/* Error State */}
      {error && (
        <div className="vault-panel rounded-2xl p-5 border-rose-500/35 bg-rose-950/20 flex flex-wrap items-center justify-between gap-3 text-xs">
          <div className="flex items-center gap-2.5 text-rose-200">
            <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0" aria-hidden="true" />
            <span>{error}</span>
          </div>
          <button
            type="button"
            onClick={onRefresh}
            className="px-3 py-1.5 rounded-xl bg-rose-600 hover:bg-rose-500 text-white font-semibold cursor-pointer"
          >
            Riprova
          </button>
        </div>
      )}

      {/* Loading Skeleton */}
      {loading && !scan && (
        <div className="space-y-3">
          <div className="flex items-center gap-2 text-xs text-indigo-300 px-1">
            <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
            <span>Analisi delle carte del mazzo su Scryfall per rilevare tutti i token prodotti...</span>
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 xl:grid-cols-5 gap-3.5">
            {Array.from({ length: 5 }).map((_, idx) => (
              <div
                key={idx}
                className="vault-panel rounded-2xl p-2.5 space-y-2 animate-pulse"
              >
                <div className="w-full aspect-[5/7] rounded-xl bg-slate-800/80" />
                <div className="h-3.5 bg-slate-800 rounded w-3/4" />
                <div className="h-2.5 bg-slate-800/70 rounded w-1/2" />
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Empty State */}
      {!loading && !error && scan && zoneFilteredTokens.length === 0 && (
        <div className="vault-panel rounded-2xl p-10 text-center space-y-2">
          <Sparkles className="w-8 h-8 text-slate-500 mx-auto" aria-hidden="true" />
          <p className="text-sm font-semibold text-slate-200">
            Nessun token, pedina o emblema prodotto da questo mazzo
          </p>
          <p className="text-xs text-slate-400 max-w-md mx-auto">
            Nessuna carta nelle zone attive crea pedine, emblemi, dungeon o marcatori ufficiali.
            {hiddenMaybeboardExtras > 0 && (
              <>
                {' '}
                Attiva <strong>Includi Maybeboard</strong> per vedere i {hiddenMaybeboardExtras} token prodotti dalle
                carte in Maybeboard.
              </>
            )}
            {hiddenSideboardExtras > 0 && (
              <>
                {' '}
                Attiva <strong>Includi Sideboard</strong> per vedere i {hiddenSideboardExtras} token prodotti dalla
                Sideboard.
              </>
            )}
          </p>
        </div>
      )}

      {/* Filter-No-Match State */}
      {!loading && zoneFilteredTokens.length > 0 && visibleTokens.length === 0 && (
        <div className="vault-panel rounded-2xl p-8 text-center space-y-2.5 text-xs text-slate-400">
          <p>Nessun token corrisponde ai filtri o alla ricerca corrente.</p>
          <button
            type="button"
            onClick={() => {
              setCategoryFilter('all');
              setSearchQuery('');
            }}
            className="px-3 py-1.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white font-semibold cursor-pointer"
          >
            Resetta Filtri
          </button>
        </div>
      )}

      {/* Visual Card Grid */}
      {visibleTokens.length > 0 && viewMode === 'grid' && (
        <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 xl:grid-cols-5 gap-3.5">
          {visibleTokens.map((tok) => {
            const isFlipped = Boolean(flippedKeys[tok.key]);
            const safeFront = sanitizeScryfallImageUrl(tok.image) || getFallbackCardSvg(tok.name);
            const safeBack = sanitizeScryfallImageUrl(tok.imageBack);
            const catMeta = CATEGORY_META[tok.category];
            const ownedQty = ownedQtyByKey.get(tok.key) || 0;

            return (
              <article
                key={tok.key}
                className="vault-panel rounded-2xl p-2.5 flex flex-col gap-2 border border-slate-800/90 hover:border-indigo-400/50 transition group"
              >
                <div className="relative">
                  <button
                    type="button"
                    onClick={() => setSelectedToken(tok)}
                    aria-label={`Apri dettagli token ${tok.name}`}
                    className="block w-full text-left rounded-xl overflow-hidden bg-slate-950 border border-slate-800 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-400"
                  >
                    <img
                      key={`${tok.scryfallId}-${isFlipped && safeBack ? 'b' : 'f'}`}
                      width={240}
                      height={336}
                      src={isFlipped && safeBack ? safeBack : safeFront}
                      alt={tok.name}
                      loading="lazy"
                      decoding="async"
                      referrerPolicy="no-referrer"
                      onError={(e) => handleCardImgError(e, tok.name, tok.scryfallId)}
                      className="w-full aspect-[5/7] object-cover group-hover:scale-[1.02] transition duration-200"
                    />
                  </button>

                  {/* Top-left producer count pill */}
                  <span
                    title={`Prodotto da ${tok.producers.length} ${tok.producers.length === 1 ? 'carta' : 'carte'}`}
                    className="absolute top-1.5 left-1.5 px-1.5 py-0.5 rounded-md bg-black/80 border border-white/15 text-[10px] font-bold text-amber-200 pointer-events-none"
                  >
                    {tok.producers.length}× {tok.producers.length === 1 ? 'fonte' : 'fonti'}
                  </span>

                  {/* Top-right flip button for DFC tokens */}
                  {tok.isDoubleFaced && safeBack && (
                    <button
                      type="button"
                      aria-label={`Gira ${tok.name}`}
                      title="Gira fronte/retro"
                      onClick={(e) => {
                        e.stopPropagation();
                        setFlippedKeys((prev) => ({ ...prev, [tok.key]: !prev[tok.key] }));
                      }}
                      className="absolute top-1.5 right-1.5 p-1.5 rounded-lg bg-black/80 hover:bg-indigo-600 border border-white/20 text-white cursor-pointer transition"
                    >
                      <RotateCw className="w-3 h-3" aria-hidden="true" />
                    </button>
                  )}

                  {/* Bottom-right P/T badge */}
                  {tok.power && tok.toughness && (
                    <span className="absolute bottom-1.5 right-1.5 px-1.5 py-0.5 rounded-md bg-black/85 border border-slate-600 text-white font-mono text-[10px] font-extrabold pointer-events-none">
                      {tok.power}/{tok.toughness}
                    </span>
                  )}

                  {/* Bottom-left owned badge */}
                  {ownedQty > 0 && (
                    <span
                      title={`Possiedi ${ownedQty}x in collezione`}
                      className="absolute bottom-1.5 left-1.5 px-1.5 py-0.5 rounded-md bg-emerald-950/90 border border-emerald-400/50 text-emerald-200 text-[9px] font-bold inline-flex items-center gap-0.5 pointer-events-none"
                    >
                      <CheckCircle2 className="w-2.5 h-2.5" aria-hidden="true" /> {ownedQty}x
                    </span>
                  )}
                </div>

                {/* Card metadata */}
                <div className="space-y-1.5 flex-1 flex flex-col justify-between px-0.5">
                  <div className="space-y-1">
                    <div className="flex items-center justify-between gap-1.5">
                      <button
                        type="button"
                        onClick={() => setSelectedToken(tok)}
                        className="font-display text-xs font-bold text-white hover:text-indigo-300 truncate text-left cursor-pointer"
                      >
                        {tok.name}
                      </button>
                      {tok.colors.length > 0 && <ColorIdentityPips colors={tok.colors} size="xs" />}
                    </div>
                    <div className="flex items-center gap-1.5 flex-wrap">
                      <span
                        className={`px-1.5 py-0.5 rounded border text-[9px] font-semibold ${catMeta.badgeClass}`}
                      >
                        {catMeta.shortLabel}
                      </span>
                      <span className="text-[10px] text-slate-400 truncate" title={tok.typeLine}>
                        {tok.typeLine.replace(/^Token\s+/i, '')}
                      </span>
                    </div>
                  </div>

                  {/* Producer chips */}
                  <div className="pt-1.5 border-t border-slate-800/80 flex flex-wrap gap-1">
                    {tok.producers.slice(0, 2).map((p) => (
                      <button
                        key={`${p.zone}_${p.cardId}`}
                        type="button"
                        onClick={() => setSelectedToken(tok)}
                        title={`Prodotto da ${p.name}`}
                        className="max-w-full truncate px-1.5 py-0.5 rounded bg-slate-900 hover:bg-slate-800 border border-slate-700/80 text-[10px] text-slate-300 cursor-pointer"
                      >
                        {p.name}
                      </button>
                    ))}
                    {tok.producers.length > 2 && (
                      <button
                        type="button"
                        onClick={() => setSelectedToken(tok)}
                        className="px-1.5 py-0.5 rounded bg-indigo-500/15 border border-indigo-400/30 text-[10px] font-semibold text-indigo-200 cursor-pointer"
                      >
                        +{tok.producers.length - 2}
                      </button>
                    )}
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      )}

      {/* List / Table View */}
      {visibleTokens.length > 0 && viewMode === 'list' && (
        <div className="vault-panel rounded-2xl overflow-hidden">
          <div
            tabIndex={0}
            role="region"
            aria-label="Tabella token del mazzo"
            className="overflow-x-auto av-table-scroll"
          >
            <table className="w-full text-xs text-left">
              <thead className="border-b border-slate-800 bg-slate-950/60 text-slate-400">
                <tr>
                  <th scope="col" className="py-2.5 px-3 whitespace-nowrap">Token</th>
                  <th scope="col" className="py-2.5 px-3 whitespace-nowrap">Tipo &amp; Colori</th>
                  <th scope="col" className="py-2.5 px-2 text-center whitespace-nowrap">F/C</th>
                  <th scope="col" className="py-2.5 px-3">Abilità / Testo</th>
                  <th scope="col" className="py-2.5 px-3">Prodotto da</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/70">
                {visibleTokens.map((tok) => {
                  const safeImg = sanitizeScryfallImageUrl(tok.image) || getFallbackCardSvg(tok.name);
                  const ownedQty = ownedQtyByKey.get(tok.key) || 0;
                  return (
                    <tr
                      key={tok.key}
                      className="hover:bg-white/5 transition"
                    >
                      <td className="py-2.5 px-3 whitespace-nowrap">
                        <button
                          type="button"
                          onClick={() => setSelectedToken(tok)}
                          className="flex items-center gap-2.5 text-left cursor-pointer group"
                        >
                          <img
                            width={34}
                            height={48}
                            src={safeImg}
                            alt={tok.name}
                            loading="lazy"
                            decoding="async"
                            referrerPolicy="no-referrer"
                            onError={(e) => handleCardImgError(e, tok.name, tok.scryfallId)}
                            className="w-8.5 h-12 rounded object-cover border border-slate-700 shrink-0 bg-slate-950"
                          />
                          <div>
                            <div className="font-bold text-white group-hover:text-indigo-300">
                              {tok.name}
                            </div>
                            <div className="flex items-center gap-1.5 mt-0.5">
                              {tok.setCode && (
                                <span className="text-[10px] font-mono text-slate-400">{tok.setCode}</span>
                              )}
                              {ownedQty > 0 && (
                                <span className="text-[10px] text-emerald-300 font-semibold">
                                  ✓ Vault {ownedQty}x
                                </span>
                              )}
                            </div>
                          </div>
                        </button>
                      </td>
                      <td className="py-2.5 px-3">
                        <div className="text-slate-200">{tok.typeLine}</div>
                        {tok.colors.length > 0 && (
                          <div className="mt-1">
                            <ColorIdentityPips colors={tok.colors} size="xs" />
                          </div>
                        )}
                      </td>
                      <td className="py-2.5 px-2 text-center font-mono font-bold text-white whitespace-nowrap">
                        {tok.power && tok.toughness ? `${tok.power}/${tok.toughness}` : '—'}
                      </td>
                      <td className="py-2.5 px-3 max-w-xs text-slate-300">
                        {tok.oracleText ? (
                          <div className="line-clamp-2">
                            <OracleText text={tok.oracleText} size="xs" />
                          </div>
                        ) : (
                          <span className="text-slate-500">—</span>
                        )}
                      </td>
                      <td className="py-2.5 px-3">
                        <div className="flex flex-wrap gap-1 max-w-sm">
                          {tok.producers.map((p) => (
                            <button
                              key={`${p.zone}_${p.cardId}`}
                              type="button"
                              onClick={() =>
                                onJumpToProducer ? onJumpToProducer(p) : setSelectedToken(tok)
                              }
                              className="px-2 py-0.5 rounded-lg bg-slate-900 hover:bg-indigo-600/25 border border-slate-700 hover:border-indigo-400/50 text-[11px] text-slate-200 cursor-pointer"
                            >
                              {p.name}
                              {p.zone === 'sideboard' ? ' (Side)' : p.zone === 'maybeboard' ? ' (Maybe)' : ''}
                            </button>
                          ))}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Native <dialog> Token Detail Inspector */}
      <DeckTokenDetailDialog
        token={selectedToken}
        ownedQty={selectedToken ? ownedQtyByKey.get(selectedToken.key) || 0 : 0}
        onClose={() => setSelectedToken(null)}
        onJumpToProducer={onJumpToProducer}
        onAddToWishlist={handleAddTokenToWishlist}
      />

      {/* Native <dialog> Token Proxy A4 Configurator */}
      <dialog
        ref={proxyDialogRef}
        {...({ closedby: 'any' } as Record<string, string>)}
        aria-labelledby={proxyTitleId}
        onClose={() => {
          if (proxyDialogRef.current) proxyDialogRef.current.returnValue = '';
          setProxyOpen(false);
        }}
        className="vault-modal bg-[#0d1019] border border-slate-700/90 text-slate-100 shadow-2xl"
      >
        <div className="flex flex-col max-h-[92dvh] overflow-hidden">
          <div className="px-5 py-4 border-b border-slate-800 bg-slate-950/75 flex items-center justify-between gap-3 shrink-0">
            <div>
              <h1 id={proxyTitleId} className="font-display text-lg font-bold text-white flex items-center gap-2">
                <Printer className="w-5 h-5 text-indigo-400" aria-hidden="true" />
                Stampa Proxy Token A4 (63×88mm)
              </h1>
              <p className="text-xs text-slate-400">
                Scegli quante copie stampare per ciascun token: {totalProxyCards}{' '}
                {totalProxyCards === 1 ? 'carta' : 'carte'} · {Math.ceil(totalProxyCards / 9)}{' '}
                {Math.ceil(totalProxyCards / 9) === 1 ? 'foglio A4' : 'fogli A4'} (9 carte/foglio)
              </p>
            </div>
            <button
              type="button"
              onClick={() => proxyDialogRef.current?.close()}
              aria-label="Chiudi generatore proxy token"
              className="p-2 rounded-xl text-slate-400 hover:text-white hover:bg-white/10 cursor-pointer av-modal-close"
            >
              <X className="w-5 h-5" aria-hidden="true" />
            </button>
          </div>

          <div className="p-4 border-b border-slate-800/80 flex flex-wrap items-center justify-between gap-2 text-xs shrink-0">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-slate-400">Imposta tutti a:</span>
              {[1, 2, 4].map((presetQty) => (
                <button
                  key={presetQty}
                  type="button"
                  onClick={() => {
                    const next: Record<string, number> = {};
                    for (const tok of zoneFilteredTokens) next[tok.key] = presetQty;
                    setProxyQuantities(next);
                  }}
                  className="px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 font-semibold cursor-pointer"
                >
                  {presetQty}×
                </button>
              ))}
            </div>
            {zoneFilteredTokens.some((t) => t.isDoubleFaced && t.imageBack) && (
              <label className="inline-flex items-center gap-2 text-slate-300 cursor-pointer">
                <input
                  type="checkbox"
                  checked={proxyIncludeBacks}
                  onChange={(e) => setProxyIncludeBacks(e.target.checked)}
                  className="accent-indigo-500"
                />
                Includi retro delle pedine bifronte
              </label>
            )}
          </div>

          <div className="overflow-y-auto p-4 space-y-2 flex-1">
            {zoneFilteredTokens.map((tok) => {
              const qty = proxyQuantities[tok.key] ?? 1;
              const safeImg = sanitizeScryfallImageUrl(tok.image) || getFallbackCardSvg(tok.name);
              return (
                <div
                  key={tok.key}
                  className="p-2 rounded-xl bg-slate-900/85 border border-slate-800 flex items-center justify-between gap-3 text-xs"
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    <img
                      width={32}
                      height={44}
                      src={safeImg}
                      alt={tok.name}
                      loading="lazy"
                      decoding="async"
                      referrerPolicy="no-referrer"
                      onError={(e) => handleCardImgError(e, tok.name, tok.scryfallId)}
                      className="w-8 h-11 rounded object-cover shrink-0 bg-slate-950"
                    />
                    <div className="min-w-0">
                      <div className="font-semibold text-white truncate">
                        {tok.name}
                        {tok.power && tok.toughness ? ` (${tok.power}/${tok.toughness})` : ''}
                      </div>
                      <div className="text-[10px] text-slate-400 truncate">{tok.typeLine}</div>
                    </div>
                  </div>
                  <div className="inline-flex items-center gap-1.5 shrink-0">
                    <button
                      type="button"
                      aria-label={`Riduci copie proxy ${tok.name}`}
                      onClick={() =>
                        setProxyQuantities((prev) => ({
                          ...prev,
                          [tok.key]: Math.max(0, (prev[tok.key] ?? 1) - 1),
                        }))
                      }
                      className="w-7 h-7 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 font-bold cursor-pointer"
                    >
                      −
                    </button>
                    <span className="w-7 text-center font-mono font-bold text-white">{qty}</span>
                    <button
                      type="button"
                      aria-label={`Aumenta copie proxy ${tok.name}`}
                      onClick={() =>
                        setProxyQuantities((prev) => ({
                          ...prev,
                          [tok.key]: Math.min(24, (prev[tok.key] ?? 1) + 1),
                        }))
                      }
                      className="w-7 h-7 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 font-bold cursor-pointer"
                    >
                      +
                    </button>
                  </div>
                </div>
              );
            })}
          </div>

          <div className="px-5 py-3.5 border-t border-slate-800 bg-slate-950/75 flex flex-wrap justify-end gap-2 shrink-0 text-xs">
            <button
              type="button"
              onClick={() => proxyDialogRef.current?.close()}
              className="px-4 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 font-semibold cursor-pointer"
            >
              Chiudi
            </button>
            <button
              type="button"
              disabled={totalProxyCards === 0}
              onClick={handleDownloadProxyHtml}
              className="px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 disabled:opacity-40 text-white font-semibold inline-flex items-center gap-1.5 cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" aria-hidden="true" /> Scarica HTML A4 ({totalProxyCards})
            </button>
          </div>
        </div>
      </dialog>
    </div>
  );
};

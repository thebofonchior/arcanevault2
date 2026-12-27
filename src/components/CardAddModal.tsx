import React, { useEffect, useMemo, useRef, useState } from 'react';
import { X, Search, Sparkles, Plus, Loader2, RotateCw, Edit3 } from 'lucide-react';
import {
  extractScryfallBackImage,
  extractScryfallImage,
  extractScryfallPriceEur,
  fetchCardPrintings,
  isAbortError,
  scryfallToCardBase,
  scryfallToWishlistBase,
  searchCardsByName,
  type ScryfallCard,
} from '../lib/scryfall';
import {
  CONDITION_OPTIONS,
  LANGUAGE_OPTIONS,
  formatEur,
  getFallbackCardSvg,
  handleCardImgError,
} from '../lib/mtgUtils';
import { useVaultStore } from '../store/useVaultStore';
import { flattenFolderTreeOptions } from '../lib/folderTree';
import { useDeviceMode } from '../lib/useDeviceMode';
import { useModalFocusTrap } from '../lib/useModalFocusTrap';
import type { CardCondition } from '../types/mtg';
import { ManaCost } from './ManaSymbol';
import { CardRulingsPanel } from './CardRulingsPanel';

interface CardAddModalProps {
  open: boolean;
  onClose: () => void;
  defaultTarget?: 'collection' | 'wishlist';
  defaultAlbumId?: string;
  defaultWishlistId?: string;
  prefillQuery?: string;
  prefillCard?: ScryfallCard | null;
}

export const CardAddModal: React.FC<CardAddModalProps> = ({
  open,
  onClose,
  defaultTarget = 'collection',
  defaultAlbumId,
  defaultWishlistId,
  prefillQuery = '',
  prefillCard = null,
}) => {
  const albums = useVaultStore((s) => s.meta.albums);
  const albumTreeOptions = useMemo(() => flattenFolderTreeOptions(albums), [albums]);
  const wishlists = useVaultStore((s) => s.meta.wishlists);
  const priceSettings = useVaultStore((s) => s.meta.priceSettings);
  const addCard = useVaultStore((s) => s.addCard);
  const addWishlistItem = useVaultStore((s) => s.addWishlistItem);
  const addToast = useVaultStore((s) => s.addToast);

  const [entryMode, setEntryMode] = useState<'scryfall' | 'manual'>('scryfall');
  const [query, setQuery] = useState(prefillQuery);
  const [results, setResults] = useState<ScryfallCard[]>([]);
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);

  const [selected, setSelected] = useState<ScryfallCard | null>(null);
  const [printings, setPrintings] = useState<ScryfallCard[]>([]);
  const [loadingPrints, setLoadingPrints] = useState(false);
  const [flipped, setFlipped] = useState(false);
  const [showDetailsPanel, setShowDetailsPanel] = useState(false);
  const { isMobileOrTablet, isTouchDevice } = useDeviceMode();
  const panelRef = useRef<HTMLDivElement | null>(null);
  useModalFocusTrap(open, panelRef, {
    onEscape: () => {
      if (!saving) onClose();
    },
  });

  const [target, setTarget] = useState<'collection' | 'wishlist'>(defaultTarget);
  const [albumId, setAlbumId] = useState(defaultAlbumId || albums[0]?.id || 'album_main');
  const [wishlistId, setWishlistId] = useState(defaultWishlistId || wishlists[0]?.id || 'wish_main');
  const [qty, setQty] = useState(1);
  const [foil, setFoil] = useState(false);
  const [condition, setCondition] = useState<CardCondition>('NM');
  const [language, setLanguage] = useState('IT');
  const [customPrice, setCustomPrice] = useState('');
  const [targetPrice, setTargetPrice] = useState('');
  const [tagsRaw, setTagsRaw] = useState('');
  const [saving, setSaving] = useState(false);
  const printReqIdRef = useRef(0);
  const printAbortRef = useRef<AbortController | null>(null);
  const customPriceDirtyRef = useRef(false);

  // Manual entry fields
  const [mName, setMName] = useState('');
  const [mType, setMType] = useState('Creature');
  const [mSet, setMSet] = useState('');
  const [mRarity, setMRarity] = useState('rare');
  const [mCmc, setMCmc] = useState('2');
  const [mPrice, setMPrice] = useState('0.00');

  const resetCardOptions = () => {
    setFoil(false);
    setCondition('NM');
    setLanguage('IT');
    setQty(1);
    setTagsRaw('');
    setTargetPrice('');
  };

  useEffect(() => {
    if (!open) {
      printReqIdRef.current++;
      printAbortRef.current?.abort();
      printAbortRef.current = null;
      customPriceDirtyRef.current = false;
      return;
    }
    setTarget(defaultTarget);
    if (defaultAlbumId) setAlbumId(defaultAlbumId);
    else if (!albums.some((a) => a.id === albumId) && albums[0]) setAlbumId(albums[0].id);
    if (defaultWishlistId) setWishlistId(defaultWishlistId);
    else if (!wishlists.some((w) => w.id === wishlistId) && wishlists[0]) setWishlistId(wishlists[0].id);
    setFlipped(false);
    setShowDetailsPanel(Boolean(prefillCard));
    resetCardOptions();
    setMName('');
    setMType('Creature');
    setMSet('');
    setMRarity('rare');
    setMCmc('2');
    setMPrice('0.00');
    if (prefillCard) {
      setEntryMode('scryfall');
      setQuery('');
      setResults([]);
      handleSelectCard(prefillCard);
    } else if (prefillQuery) {
      setEntryMode('scryfall');
      setSelected(null);
      setPrintings([]);
      setQuery(prefillQuery);
    } else {
      setEntryMode('scryfall');
      setSelected(null);
      setPrintings([]);
      setQuery('');
      setResults([]);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, defaultTarget, defaultAlbumId, defaultWishlistId, prefillQuery, prefillCard]);

  // Keep albumId / wishlistId valid if store containers load or change while modal is open
  useEffect(() => {
    if (albums.length && !albums.some((a) => a.id === albumId)) {
      setAlbumId(albums[0].id);
    }
  }, [albums, albumId]);

  useEffect(() => {
    if (wishlists.length && !wishlists.some((w) => w.id === wishlistId)) {
      setWishlistId(wishlists[0].id);
    }
  }, [wishlists, wishlistId]);

  useEffect(() => {
    if (!open || entryMode !== 'scryfall' || query.trim().length < 2) {
      setResults([]);
      setSearchError(null);
      setSearching(false);
      return;
    }
    let alive = true;
    const controller = new AbortController();
    const timer = setTimeout(async () => {
      setSearching(true);
      setSearchError(null);
      try {
        const list = await searchCardsByName(query, {
          extraFilter: 'game:paper',
          limit: 12,
          includeMultilingual: true,
          signal: controller.signal,
        });
        if (alive) setResults(list);
      } catch (err) {
        if (!alive || isAbortError(err)) return;
        setResults([]);
        setSearchError((err as Error).message || 'Errore nella ricerca su Scryfall');
      } finally {
        if (alive) setSearching(false);
      }
    }, 300);
    return () => {
      alive = false;
      clearTimeout(timer);
      controller.abort();
    };
  }, [query, open, entryMode]);

  const handleSelectCard = async (card: ScryfallCard) => {
    const reqId = ++printReqIdRef.current;
    printAbortRef.current?.abort();
    const controller = new AbortController();
    printAbortRef.current = controller;
    customPriceDirtyRef.current = false;
    resetCardOptions();
    setSelected(card);
    setPrintings([card]);
    setFlipped(false);
    setCustomPrice(String(extractScryfallPriceEur(card, false, priceSettings).toFixed(2)));
    setLoadingPrints(true);
    try {
      const prints = await fetchCardPrintings(card.name, controller.signal);
      if (printReqIdRef.current === reqId && !controller.signal.aborted) {
        if (prints.length) {
          // Ensure currently selected (possibly localized) printing is always present in <select>
          const hasSelected = prints.some((p) => p.id === card.id);
          setPrintings(hasSelected ? prints : [card, ...prints]);
        } else {
          setPrintings([card]);
        }
      }
    } catch (err) {
      if (isAbortError(err)) return;
      if (printReqIdRef.current === reqId) {
        setPrintings([card]);
      }
    } finally {
      if (printReqIdRef.current === reqId) {
        setLoadingPrints(false);
      }
    }
  };

  useEffect(() => {
    return () => {
      printReqIdRef.current++;
      printAbortRef.current?.abort();
    };
  }, []);

  const printingOptions = useMemo(() => {
    const list = printings.length ? printings : selected ? [selected] : [];
    return list.map((p) => {
      const yr = p.released_at ? p.released_at.slice(0, 4) : '';
      return {
        id: p.id,
        label: `[${p.set.toUpperCase()} #${p.collector_number}${yr ? `, ${yr}` : ''}] ${p.set_name} — ${formatEur(extractScryfallPriceEur(p, foil, priceSettings))}`,
      };
    });
  }, [printings, selected, foil, priceSettings]);

  useEffect(() => {
    if (selected && !customPriceDirtyRef.current) {
      setCustomPrice(String(extractScryfallPriceEur(selected, foil, priceSettings).toFixed(2)));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [foil, selected, priceSettings.priceSource, priceSettings.usdToEurRate]);

  if (!open) return null;

  const handleConfirmAdd = async () => {
    if (saving) return;
    setSaving(true);
    try {
      const tags = Array.from(
        new Set(
          tagsRaw
            .split(',')
            .map((t) => t.trim().slice(0, 60))
            .filter(Boolean)
        )
      ).slice(0, 50);
      const safeQty = Math.max(1, Math.min(9999, Math.round(Number(qty) || 1)));

      if (entryMode === 'manual') {
        const cleanName = mName.trim().slice(0, 200);
        if (!cleanName) {
          addToast('Inserisci il nome della carta.', 'warning');
          return;
        }
        const parsedManualPrice = parseFloat(mPrice.replace(',', '.'));
        const priceVal =
          Number.isFinite(parsedManualPrice) && parsedManualPrice >= 0
            ? Math.min(10_000_000, parsedManualPrice)
            : 0;
        const parsedCmc = Number(mCmc);
        const cmcVal =
          Number.isFinite(parsedCmc) && parsedCmc >= 0 ? Math.min(1_000_000, parsedCmc) : 0;
        const targetVal = parseFloat(targetPrice.replace(',', '.'));
        const safeTarget =
          Number.isFinite(targetVal) && targetVal > 0
            ? Math.min(10_000_000, targetVal)
            : undefined;
        if (target === 'collection') {
          await addCard({
            name: cleanName,
            setCode: (mSet.trim() || 'CUST').toUpperCase().slice(0, 20),
            typeLine: mType.slice(0, 200),
            rarity: mRarity,
            cmc: cmcVal,
            foil,
            condition,
            language,
            qty: safeQty,
            priceEur: priceVal,
            initialPrice: priceVal,
            albumId: albumId || albums[0]?.id || 'album_main',
            tags,
          });
          addToast(`Aggiunta ${safeQty}x ${cleanName} manualmente!`, 'success');
        } else {
          await addWishlistItem({
            name: cleanName,
            setCode: (mSet.trim() || 'CUST').toUpperCase().slice(0, 20),
            typeLine: mType.slice(0, 200),
            rarity: mRarity,
            cmc: cmcVal,
            foil,
            condition,
            language,
            qty: safeQty,
            priceEur: priceVal,
            initialPrice: priceVal,
            targetPriceEur: safeTarget,
            tags,
            wishlistId: wishlistId || wishlists[0]?.id || 'wish_main',
            priority: 'media',
          });
          addToast(`Aggiunta ${safeQty}x ${cleanName} alla Wishlist!`, 'success');
        }
        setMName('');
        resetCardOptions();
        onClose();
        return;
      }

      if (!selected) return;
      const parsedCustom = parseFloat(customPrice.replace(',', '.'));
      const priceVal =
        Number.isFinite(parsedCustom) && parsedCustom >= 0
          ? Math.min(10_000_000, parsedCustom)
          : extractScryfallPriceEur(selected, foil, priceSettings);
      if (target === 'collection') {
        const base = scryfallToCardBase(selected, foil, priceSettings);
        await addCard({
          ...base,
          albumId: albumId || albums[0]?.id || 'album_main',
          condition,
          language,
          qty: safeQty,
          priceEur: priceVal,
          initialPrice: priceVal,
          tags,
        });
        addToast(`Aggiunta ${safeQty}x ${selected.name} (${selected.set.toUpperCase()}) in Collezione`, 'success');
      } else {
        const base = scryfallToWishlistBase(
          selected,
          wishlistId || wishlists[0]?.id || 'wish_main',
          safeQty,
          priceSettings
        );
        const parsedTarget = parseFloat(targetPrice.replace(',', '.'));
        const safeTarget =
          Number.isFinite(parsedTarget) && parsedTarget > 0
            ? Math.min(10_000_000, parsedTarget)
            : undefined;
        await addWishlistItem({
          ...base,
          foil,
          condition,
          language,
          priceEur: priceVal,
          initialPrice: priceVal,
          targetPriceEur: safeTarget,
          tags,
        });
        addToast(`Aggiunta ${safeQty}x ${selected.name} alla Wishlist`, 'success');
      }
      setSelected(null);
      setQuery('');
      resetCardOptions();
      onClose();
    } catch (err) {
      addToast((err as Error).message || 'Errore durante il salvataggio della carta.', 'error');
    } finally {
      setSaving(false);
    }
  };

  const backImg = selected ? extractScryfallBackImage(selected) : undefined;
  const shownImg =
    selected && flipped && backImg
      ? backImg
      : selected
      ? extractScryfallImage(selected, 'normal') || getFallbackCardSvg(selected.name)
      : '';

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Aggiungi Carta"
      onClick={(e) => {
        if (e.target === e.currentTarget && isMobileOrTablet && !saving) onClose();
      }}
      className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-3 sm:p-4 av-modal-backdrop"
    >
      <div ref={panelRef} className="vault-panel w-full max-w-3xl max-h-[92vh] rounded-2xl overflow-hidden flex flex-col av-modal-shell">
        <div className="flex items-center justify-between px-5 py-4 phone:px-4 phone:py-3 border-b border-slate-800 shrink-0">
          <div className="flex items-center gap-2 min-w-0">
            <Sparkles className="w-5 h-5 text-indigo-400 shrink-0" />
            <h2 className="font-display text-lg phone:text-base font-bold text-white">Aggiungi Carta</h2>
          </div>
          <button
            type="button"
            disabled={saving}
            aria-label="Chiudi"
            onClick={onClose}
            className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-white/10 disabled:opacity-40 cursor-pointer av-modal-close shrink-0"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="p-5 phone:p-4 phone:pb-[max(1.25rem,env(safe-area-inset-bottom,0px))] overflow-y-auto space-y-4">
          {/* Mode + Destination row */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            <div className="grid grid-cols-2 gap-1 p-1 rounded-xl bg-slate-900 border border-slate-800">
              <button
                type="button"
                onClick={() => setEntryMode('scryfall')}
                className={`py-1.5 rounded-lg text-xs font-semibold flex items-center justify-center gap-1 cursor-pointer ${
                  entryMode === 'scryfall' ? 'bg-indigo-600 text-white' : 'text-slate-400 hover:text-white'
                }`}
              >
                <Search className="w-3.5 h-3.5" /> Scryfall Live (IT/EN)
              </button>
              <button
                type="button"
                onClick={() => setEntryMode('manual')}
                className={`py-1.5 rounded-lg text-xs font-semibold flex items-center justify-center gap-1 cursor-pointer ${
                  entryMode === 'manual' ? 'bg-indigo-600 text-white' : 'text-slate-400 hover:text-white'
                }`}
              >
                <Edit3 className="w-3.5 h-3.5" /> Inserimento Manuale
              </button>
            </div>

            <div className="grid grid-cols-2 gap-1 p-1 rounded-xl bg-slate-900 border border-slate-800">
              <button
                type="button"
                onClick={() => setTarget('collection')}
                className={`py-1.5 rounded-lg text-xs font-semibold cursor-pointer ${
                  target === 'collection' ? 'bg-emerald-600/30 text-emerald-200 border border-emerald-500/40' : 'text-slate-400'
                }`}
              >
                📚 Collezione
              </button>
              <button
                type="button"
                onClick={() => setTarget('wishlist')}
                className={`py-1.5 rounded-lg text-xs font-semibold cursor-pointer ${
                  target === 'wishlist' ? 'bg-amber-500/25 text-amber-200 border border-amber-500/40' : 'text-slate-400'
                }`}
              >
                ⭐ Wishlist
              </button>
            </div>
          </div>

          {entryMode === 'manual' ? (
            <form
              id="manual-card-add-form"
              onSubmit={(e) => {
                e.preventDefault();
                void handleConfirmAdd();
              }}
              className="space-y-3.5"
            >
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs text-slate-400 mb-1">Nome Carta *</label>
                  <input
                    type="text"
                    required
                    maxLength={200}
                    value={mName}
                    onChange={(e) => setMName(e.target.value)}
                    placeholder="Es. Fulmine / Lightning Bolt"
                    className="w-full px-3 py-2 rounded-xl bg-slate-900 border border-slate-700 text-sm text-white"
                  />
                </div>
                <div>
                  <label className="block text-xs text-slate-400 mb-1">Tipo</label>
                  <input
                    type="text"
                    value={mType}
                    onChange={(e) => setMType(e.target.value)}
                    className="w-full px-3 py-2 rounded-xl bg-slate-900 border border-slate-700 text-sm text-white"
                  />
                </div>
              </div>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                <div>
                  <label className="block text-xs text-slate-400 mb-1">Codice Set</label>
                  <input
                    type="text"
                    value={mSet}
                    onChange={(e) => setMSet(e.target.value)}
                    placeholder="CMM"
                    className="w-full px-3 py-2 rounded-xl bg-slate-900 border border-slate-700 text-sm text-white uppercase"
                  />
                </div>
                <div>
                  <label className="block text-xs text-slate-400 mb-1">Rarità</label>
                  <select
                    value={mRarity}
                    onChange={(e) => setMRarity(e.target.value)}
                    className="w-full px-3 py-2 rounded-xl bg-slate-900 border border-slate-700 text-sm text-white"
                  >
                    <option value="common">Comune</option>
                    <option value="uncommon">Non Comune</option>
                    <option value="rare">Rara</option>
                    <option value="mythic">Mitica</option>
                  </select>
                </div>
                <div>
                  <label className="block text-xs text-slate-400 mb-1">CMC</label>
                  <input
                    type="number"
                    min={0}
                    max={1000000}
                    value={mCmc}
                    onChange={(e) => setMCmc(e.target.value)}
                    className="w-full px-3 py-2 rounded-xl bg-slate-900 border border-slate-700 text-sm text-white"
                  />
                </div>
                <div>
                  <label className="block text-xs text-slate-400 mb-1">Prezzo (€)</label>
                  <input
                    type="number"
                    step="0.01"
                    min="0"
                    max="10000000"
                    value={mPrice}
                    onChange={(e) => setMPrice(e.target.value)}
                    className="w-full px-3 py-2 rounded-xl bg-slate-900 border border-slate-700 text-sm text-white"
                  />
                </div>
              </div>
            </form>
          ) : (
            <>
              {/* Search box */}
              <div className="relative">
                <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  autoFocus={!isTouchDevice}
                  value={query}
                  onChange={(e) => {
                    setQuery(e.target.value);
                    if (selected) {
                      printReqIdRef.current++;
                      setSelected(null);
                      setPrintings([]);
                    }
                  }}
                  placeholder="Cerca in Italiano o Inglese (es. Fulmine, Rhystic Study, Anello Solare...)"
                  className="w-full pl-10 pr-10 py-2.5 rounded-xl bg-slate-900 border border-slate-700 text-sm text-white focus:outline-none focus:border-indigo-500"
                />
                {query && (
                  <button
                    type="button"
                    aria-label="Cancella ricerca"
                    onClick={() => {
                      printReqIdRef.current++;
                      setQuery('');
                      setResults([]);
                      setSelected(null);
                      setPrintings([]);
                    }}
                    className="absolute right-9 mobile-tablet:right-10 top-1/2 -translate-y-1/2 text-slate-400 hover:text-white cursor-pointer av-hit-expand mobile-tablet:p-1.5"
                  >
                    <X className="w-3.5 h-3.5 mobile-tablet:w-4 mobile-tablet:h-4" />
                  </button>
                )}
                {searching && (
                  <Loader2 className="w-4 h-4 text-indigo-400 animate-spin absolute right-3.5 top-1/2 -translate-y-1/2" />
                )}
              </div>

              {!selected ? (
                <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-3 max-h-80 overflow-y-auto pr-1 av-untrap-scroll">
                  {results.map((c) => (
                    <button
                      key={c.id}
                      type="button"
                      onClick={() => handleSelectCard(c)}
                      className="text-left group rounded-xl bg-slate-900/80 border border-slate-800 hover:border-indigo-500/70 p-2 transition flex flex-col gap-1.5 cursor-pointer"
                    >
                      <img
                        src={extractScryfallImage(c, 'normal') || getFallbackCardSvg(c.name)}
                        alt={c.name}
                        onError={(e) => handleCardImgError(e, c.name, c.id)}
                        loading="lazy"
                        className="w-full aspect-[5/7] object-cover rounded-lg group-hover:scale-[1.02] transition"
                      />
                      <div className="text-xs font-semibold text-slate-100 truncate">
                        {c.printed_name || c.name}
                      </div>
                      <div className="flex items-center justify-between text-[11px] text-slate-400">
                        <ManaCost
                          cost={
                            c.mana_cost ||
                            c.card_faces?.map((f) => f.mana_cost).filter(Boolean).join(' // ')
                          }
                          size="xs"
                        />
                        <span className="text-emerald-400 font-semibold">
                          {formatEur(extractScryfallPriceEur(c, false, priceSettings))}
                        </span>
                      </div>
                    </button>
                  ))}
                  {!searching && query.trim().length >= 2 && results.length === 0 && (
                    <div className={`col-span-full py-10 text-center text-sm ${searchError ? 'text-rose-300' : 'text-slate-500'}`}>
                      {searchError
                        ? `Ricerca Scryfall temporaneamente non disponibile: ${searchError}`
                        : `Nessuna carta trovata per "${query}".`}
                    </div>
                  )}
                  {query.trim().length < 2 && (
                    <div className="col-span-full py-10 text-center text-sm text-slate-500">
                      Digita almeno 2 caratteri (in Italiano o Inglese) per cercare su Scryfall.
                    </div>
                  )}
                </div>
              ) : (
                <div className="grid grid-cols-1 md:grid-cols-[200px_1fr] gap-5 pt-1">
                  <div className="flex flex-col items-center gap-2">
                    <div className={`w-full max-w-[200px] phone:max-w-[145px] rounded-xl overflow-hidden ${foil ? 'foil-shimmer' : ''}`}>
                      <img
                        key={shownImg}
                        src={shownImg}
                        alt={selected.name}
                        onError={(e) => handleCardImgError(e, selected.name, selected.id)}
                        className="w-full aspect-[5/7] object-cover rounded-xl shadow-xl"
                      />
                    </div>
                    <div className="flex items-center gap-2">
                      {backImg && (
                        <button
                          type="button"
                          onClick={() => setFlipped((f) => !f)}
                          className="px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs text-slate-200 flex items-center gap-1 cursor-pointer"
                        >
                          <RotateCw className="w-3 h-3" /> Gira Carta
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => {
                          printReqIdRef.current++;
                          setSelected(null);
                          setPrintings([]);
                        }}
                        className="text-xs text-indigo-300 hover:underline cursor-pointer"
                      >
                        ← Cambia carta
                      </button>
                    </div>
                  </div>

                  <div className="space-y-3">
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <h3 className="text-base font-bold text-white">
                          {selected.printed_name || selected.name}
                        </h3>
                        <p className="text-xs text-slate-400">{selected.type_line}</p>
                      </div>
                      <ManaCost
                        cost={
                          selected.mana_cost ||
                          selected.card_faces?.map((f) => f.mana_cost).filter(Boolean).join(' // ')
                        }
                      />
                    </div>

                    {/* Full printings with release year */}
                    <div>
                      <label className="block text-xs text-slate-400 mb-1">
                        Edizione / Stampa {loadingPrints ? '(caricamento...)' : `(${printings.length})`}
                      </label>
                      <select
                        value={selected.id}
                        onChange={(e) => {
                          const next = printings.find((p) => p.id === e.target.value);
                          if (next) {
                            customPriceDirtyRef.current = false;
                            setSelected(next);
                            setFlipped(false);
                            setCustomPrice(String(extractScryfallPriceEur(next, foil, priceSettings).toFixed(2)));
                          }
                        }}
                        className="w-full px-3 py-2 rounded-xl bg-slate-900 border border-slate-700 text-xs text-slate-100"
                      >
                        {printingOptions.map((opt) => (
                          <option key={opt.id} value={opt.id}>
                            {opt.label}
                          </option>
                        ))}
                      </select>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div>
                        <label className="block text-xs text-slate-400 mb-1">Prezzo (€)</label>
                        <input
                          type="number"
                          step="0.01"
                          min="0"
                          value={customPrice}
                          onChange={(e) => {
                            customPriceDirtyRef.current = true;
                            setCustomPrice(e.target.value);
                          }}
                          className="w-full px-3 py-2 rounded-xl bg-slate-900 border border-slate-700 text-sm text-white"
                        />
                      </div>
                      <div className="flex items-end">
                        <button
                          type="button"
                          aria-expanded={showDetailsPanel}
                          onClick={() => setShowDetailsPanel((v) => !v)}
                          className={`w-full px-3 py-2 rounded-xl text-xs font-semibold border transition cursor-pointer ${
                            showDetailsPanel
                              ? 'bg-indigo-600/25 border-indigo-400/50 text-indigo-100'
                              : 'bg-slate-900 border-slate-700 text-slate-300 hover:border-slate-500'
                          }`}
                        >
                          {showDetailsPanel ? 'Nascondi Testo & Rulings ▲' : 'Testo Oracle, Legalità & Rulings ▼'}
                        </button>
                      </div>
                    </div>

                    {showDetailsPanel && (() => {
                      const oracleCombined =
                        selected.oracle_text ||
                        selected.card_faces
                          ?.map((f) => `${f.name}: ${f.oracle_text || ''}`)
                          .filter(Boolean)
                          .join('\n//\n') ||
                        '';
                      const keyFormats: Array<[string, string]> = [
                        ['commander', 'Commander'],
                        ['standard', 'Standard'],
                        ['modern', 'Modern'],
                        ['pioneer', 'Pioneer'],
                        ['pauper', 'Pauper'],
                        ['legacy', 'Legacy'],
                      ];
                      return (
                        <div className="space-y-2.5 p-3 rounded-xl bg-slate-950/80 border border-slate-800">
                          {selected.legalities && (
                            <div className="flex flex-wrap gap-1.5">
                              {keyFormats.map(([fk, label]) => {
                                const st = selected.legalities?.[fk];
                                const badgeClass =
                                  st === 'legal'
                                    ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30'
                                    : st === 'banned'
                                    ? 'bg-rose-500/15 text-rose-300 border-rose-500/30'
                                    : st === 'restricted'
                                    ? 'bg-amber-500/15 text-amber-300 border-amber-500/30'
                                    : 'bg-slate-800/80 text-slate-500 border-slate-700';
                                return (
                                  <span
                                    key={fk}
                                    className={`px-2 py-0.5 rounded-md border text-[10px] font-semibold ${badgeClass}`}
                                  >
                                    {label}: {st === 'legal' ? 'Legale' : st === 'banned' ? 'Bandita' : st === 'restricted' ? 'Limitata' : 'N/A'}
                                  </span>
                                );
                              })}
                            </div>
                          )}
                          <CardRulingsPanel
                            scryfallId={selected.id}
                            cardName={selected.name}
                            oracleText={oracleCombined}
                            active={showDetailsPanel}
                          />
                        </div>
                      );
                    })()}
                  </div>
                </div>
              )}
            </>
          )}

          {/* Shared Controls (shown in manual mode OR when a Scryfall card is selected) */}
          {(entryMode === 'manual' || selected) && (
            <div className="space-y-3 pt-2 border-t border-slate-800">
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 items-end">
                {/* Qty Stepper */}
                <div>
                  <label className="block text-xs text-slate-400 mb-1">Quantità</label>
                  <div className="flex items-center rounded-xl bg-slate-900 border border-slate-700 overflow-hidden">
                    <button
                      type="button"
                      aria-label="Riduci quantità"
                      onClick={() => setQty((q) => Math.max(1, q - 1))}
                      className="px-3 py-2 text-slate-300 hover:bg-white/10 font-bold cursor-pointer"
                    >
                      -
                    </button>
                    <input
                      type="number"
                      aria-label="Quantità"
                      min={1}
                      max={9999}
                      value={qty}
                      onChange={(e) => setQty(Math.min(9999, Math.max(1, parseInt(e.target.value, 10) || 1)))}
                      className="w-full text-center bg-transparent text-sm text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-400"
                    />
                    <button
                      type="button"
                      aria-label="Aumenta quantità"
                      onClick={() => setQty((q) => Math.min(9999, q + 1))}
                      className="px-3 py-2 text-slate-300 hover:bg-white/10 font-bold cursor-pointer"
                    >
                      +
                    </button>
                  </div>
                </div>

                {/* Segmented Foil Pill */}
                <div>
                  <label className="block text-xs text-slate-400 mb-1">Finitura</label>
                  <div className="grid grid-cols-2 p-1 rounded-xl bg-slate-900 border border-slate-700 text-xs">
                    <button
                      type="button"
                      onClick={() => setFoil(false)}
                      className={`py-1.5 rounded-lg font-semibold cursor-pointer ${
                        !foil ? 'bg-slate-700 text-white' : 'text-slate-400'
                      }`}
                    >
                      Normale
                    </button>
                    <button
                      type="button"
                      onClick={() => setFoil(true)}
                      className={`py-1.5 rounded-lg font-semibold cursor-pointer ${
                        foil ? 'bg-fuchsia-600/80 text-white' : 'text-slate-400'
                      }`}
                    >
                      ✨ Foil
                    </button>
                  </div>
                </div>

                {/* Condition (EU Cardmarket) */}
                <div>
                  <label className="block text-xs text-slate-400 mb-1">Condizione</label>
                  <select
                    value={condition}
                    onChange={(e) => setCondition(e.target.value as CardCondition)}
                    className="w-full px-2.5 py-2 rounded-xl bg-slate-900 border border-slate-700 text-xs text-white"
                  >
                    {CONDITION_OPTIONS.map((c) => (
                      <option key={c.value} value={c.value}>
                        {c.label}
                      </option>
                    ))}
                  </select>
                </div>

                {/* Language */}
                <div>
                  <label className="block text-xs text-slate-400 mb-1">Lingua</label>
                  <select
                    value={language}
                    onChange={(e) => setLanguage(e.target.value)}
                    className="w-full px-2.5 py-2 rounded-xl bg-slate-900 border border-slate-700 text-xs text-white"
                  >
                    {LANGUAGE_OPTIONS.map((l) => (
                      <option key={l.value} value={l.value}>
                        {l.label}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className={`grid grid-cols-1 ${target === 'wishlist' ? 'sm:grid-cols-3' : 'sm:grid-cols-2'} gap-3`}>
                {target === 'collection' ? (
                  <div>
                    <label className="block text-xs text-slate-400 mb-1">Album</label>
                    <select
                      value={albumId}
                      onChange={(e) => setAlbumId(e.target.value)}
                      className="w-full px-3 py-2 rounded-xl bg-slate-900 border border-slate-700 text-xs text-white"
                    >
                      {albumTreeOptions.map(({ item: a, pathLabel }) => (
                        <option key={a.id} value={a.id}>
                          {a.icon || '📚'} {pathLabel}
                        </option>
                      ))}
                    </select>
                  </div>
                ) : (
                  <>
                    <div>
                      <label className="block text-xs text-slate-400 mb-1">Wishlist</label>
                      <select
                        value={wishlistId}
                        onChange={(e) => setWishlistId(e.target.value)}
                        className="w-full px-3 py-2 rounded-xl bg-slate-900 border border-slate-700 text-xs text-white"
                      >
                        {wishlists.map((w) => (
                          <option key={w.id} value={w.id}>
                            {w.icon || '⭐'} {w.name}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label className="block text-xs text-amber-300 mb-1">Prezzo Target Offerta (€)</label>
                      <input
                        type="number"
                        step="0.50"
                        min="0"
                        value={targetPrice}
                        onChange={(e) => setTargetPrice(e.target.value)}
                        placeholder="Es. 20.00"
                        className="w-full px-3 py-2 rounded-xl bg-slate-900 border border-amber-500/40 text-xs text-white"
                      />
                    </div>
                  </>
                )}

                <div>
                  <label className="block text-xs text-slate-400 mb-1">Tag (separati da virgola)</label>
                  <input
                    type="text"
                    value={tagsRaw}
                    onChange={(e) => setTagsRaw(e.target.value)}
                    placeholder="Es. Trade, Ramp, Keep"
                    className="w-full px-3 py-2 rounded-xl bg-slate-900 border border-slate-700 text-xs text-white"
                  />
                </div>
              </div>

              <div className="flex flex-wrap justify-end gap-2 pt-2 av-modal-footer">
                <button
                  type="button"
                  disabled={saving}
                  onClick={onClose}
                  className="px-4 py-2 rounded-xl bg-slate-800 text-slate-300 text-xs font-semibold cursor-pointer disabled:opacity-40"
                >
                  Annulla
                </button>
                <button
                  type={entryMode === 'manual' ? 'submit' : 'button'}
                  form={entryMode === 'manual' ? 'manual-card-add-form' : undefined}
                  disabled={saving}
                  onClick={entryMode === 'manual' ? undefined : handleConfirmAdd}
                  className="px-5 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
                >
                  <Plus className="w-4 h-4" />
                  {saving ? 'Salvataggio...' : 'Salva nel Vault'}
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

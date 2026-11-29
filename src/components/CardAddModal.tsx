import React, { useEffect, useRef, useState } from 'react';
import { X, Search, Sparkles, Plus, Loader2, RotateCw, Edit3 } from 'lucide-react';
import {
  extractScryfallBackImage,
  extractScryfallImage,
  extractScryfallPriceEur,
  fetchCardPrintings,
  scryfallToCardBase,
  scryfallToWishlistBase,
  searchScryfall,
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
import type { CardCondition } from '../types/mtg';
import { ManaCost } from './ManaSymbol';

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
  const wishlists = useVaultStore((s) => s.meta.wishlists);
  const priceSettings = useVaultStore((s) => s.meta.priceSettings);
  const addCard = useVaultStore((s) => s.addCard);
  const addWishlistItem = useVaultStore((s) => s.addWishlistItem);
  const addToast = useVaultStore((s) => s.addToast);

  const [entryMode, setEntryMode] = useState<'scryfall' | 'manual'>('scryfall');
  const [query, setQuery] = useState(prefillQuery);
  const [results, setResults] = useState<ScryfallCard[]>([]);
  const [searching, setSearching] = useState(false);

  const [selected, setSelected] = useState<ScryfallCard | null>(null);
  const [printings, setPrintings] = useState<ScryfallCard[]>([]);
  const [loadingPrints, setLoadingPrints] = useState(false);
  const [flipped, setFlipped] = useState(false);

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

  // Manual entry fields
  const [mName, setMName] = useState('');
  const [mType, setMType] = useState('Creature');
  const [mSet, setMSet] = useState('');
  const [mRarity, setMRarity] = useState('rare');
  const [mCmc, setMCmc] = useState('2');
  const [mPrice, setMPrice] = useState('0.00');

  useEffect(() => {
    if (!open) return;
    setTarget(defaultTarget);
    if (defaultAlbumId) setAlbumId(defaultAlbumId);
    else if (!albums.some((a) => a.id === albumId) && albums[0]) setAlbumId(albums[0].id);
    if (defaultWishlistId) setWishlistId(defaultWishlistId);
    else if (!wishlists.some((w) => w.id === wishlistId) && wishlists[0]) setWishlistId(wishlists[0].id);
    setFlipped(false);
    if (prefillCard) {
      setEntryMode('scryfall');
      handleSelectCard(prefillCard);
    } else if (prefillQuery) {
      setEntryMode('scryfall');
      setSelected(null);
      setQuery(prefillQuery);
    } else {
      setSelected(null);
      setQuery('');
      setResults([]);
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, defaultTarget, defaultAlbumId, defaultWishlistId, prefillQuery, prefillCard]);

  useEffect(() => {
    if (!open || entryMode !== 'scryfall' || query.trim().length < 2) {
      setResults([]);
      return;
    }
    let alive = true;
    const timer = setTimeout(async () => {
      setSearching(true);
      try {
        const res = await searchScryfall(`${query.trim()} game:paper`, {
          order: 'edhrec',
          includeMultilingual: true,
        });
        if (alive) setResults(res.data.slice(0, 12));
      } catch {
        if (alive) setResults([]);
      } finally {
        if (alive) setSearching(false);
      }
    }, 300);
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [query, open, entryMode]);

  const handleSelectCard = async (card: ScryfallCard) => {
    const reqId = ++printReqIdRef.current;
    setSelected(card);
    setFlipped(false);
    setCustomPrice(String(extractScryfallPriceEur(card, foil, priceSettings).toFixed(2)));
    setLoadingPrints(true);
    try {
      const prints = await fetchCardPrintings(card.name);
      if (printReqIdRef.current === reqId) {
        setPrintings(prints.length ? prints : [card]);
      }
    } catch {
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
    if (selected) {
      setCustomPrice(String(extractScryfallPriceEur(selected, foil, priceSettings).toFixed(2)));
    }
  }, [foil, selected, priceSettings]);

  if (!open) return null;

  const handleConfirmAdd = async () => {
    setSaving(true);
    try {
      const tags = tagsRaw
        .split(',')
        .map((t) => t.trim())
        .filter(Boolean);

      if (entryMode === 'manual') {
        if (!mName.trim()) {
          addToast('Inserisci il nome della carta.', 'warning');
          return;
        }
        const priceVal = parseFloat(mPrice.replace(',', '.')) || 0;
        if (target === 'collection') {
          await addCard({
            name: mName.trim(),
            setCode: (mSet.trim() || 'CUST').toUpperCase(),
            typeLine: mType,
            rarity: mRarity,
            cmc: Number(mCmc) || 0,
            foil,
            condition,
            language,
            qty: Math.max(1, qty),
            priceEur: priceVal,
            initialPrice: priceVal,
            albumId: albumId || albums[0]?.id || 'album_main',
            tags,
          });
          addToast(`Aggiunta ${qty}x ${mName.trim()} manualmente!`, 'success');
        } else {
          await addWishlistItem({
            name: mName.trim(),
            setCode: (mSet.trim() || 'CUST').toUpperCase(),
            typeLine: mType,
            rarity: mRarity,
            cmc: Number(mCmc) || 0,
            foil,
            condition,
            language,
            qty: Math.max(1, qty),
            priceEur: priceVal,
            initialPrice: priceVal,
            targetPriceEur: parseFloat(targetPrice.replace(',', '.')) || undefined,
            wishlistId: wishlistId || wishlists[0]?.id || 'wish_main',
            priority: 'media',
          });
          addToast(`Aggiunta ${qty}x ${mName.trim()} alla Wishlist!`, 'success');
        }
        setMName('');
        setTagsRaw('');
        setQty(1);
        onClose();
        return;
      }

      if (!selected) return;
      const parsedCustom = parseFloat(customPrice.replace(',', '.'));
      const priceVal =
        Number.isFinite(parsedCustom) && parsedCustom >= 0
          ? parsedCustom
          : extractScryfallPriceEur(selected, foil, priceSettings);
      if (target === 'collection') {
        const base = scryfallToCardBase(selected, foil, priceSettings);
        await addCard({
          ...base,
          albumId: albumId || albums[0]?.id || 'album_main',
          condition,
          language,
          qty: Math.max(1, qty),
          priceEur: priceVal,
          initialPrice: priceVal,
          tags,
        });
        addToast(`Aggiunta ${qty}x ${selected.name} (${selected.set.toUpperCase()}) in Collezione`, 'success');
      } else {
        const base = scryfallToWishlistBase(
          selected,
          wishlistId || wishlists[0]?.id || 'wish_main',
          Math.max(1, qty),
          priceSettings
        );
        await addWishlistItem({
          ...base,
          foil,
          condition,
          language,
          priceEur: priceVal,
          initialPrice: priceVal,
          targetPriceEur: parseFloat(targetPrice.replace(',', '.')) || undefined,
          tags,
        });
        addToast(`Aggiunta ${qty}x ${selected.name} alla Wishlist`, 'success');
      }
      setSelected(null);
      setQuery('');
      setTagsRaw('');
      setTargetPrice('');
      setQty(1);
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
    <div className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-3 sm:p-4">
      <div className="vault-panel w-full max-w-3xl max-h-[92vh] rounded-2xl overflow-hidden flex flex-col">
        <div className="flex items-center justify-between px-5 py-4 border-b border-slate-800">
          <div className="flex items-center gap-2">
            <Sparkles className="w-5 h-5 text-indigo-400" />
            <h2 className="font-display text-lg font-bold text-white">Aggiungi Carta</h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-white/10"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="p-5 overflow-y-auto space-y-4">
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
            <div className="space-y-3.5">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs text-slate-400 mb-1">Nome Carta *</label>
                  <input
                    type="text"
                    required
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
                    value={mPrice}
                    onChange={(e) => setMPrice(e.target.value)}
                    className="w-full px-3 py-2 rounded-xl bg-slate-900 border border-slate-700 text-sm text-white"
                  />
                </div>
              </div>
            </div>
          ) : (
            <>
              {/* Search box */}
              <div className="relative">
                <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  autoFocus
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="Cerca in Italiano o Inglese (es. Fulmine, Rhystic Study, Anello Solare...)"
                  className="w-full pl-10 pr-10 py-2.5 rounded-xl bg-slate-900 border border-slate-700 text-sm text-white focus:outline-none focus:border-indigo-500"
                />
                {query && (
                  <button
                    type="button"
                    onClick={() => {
                      setQuery('');
                      setResults([]);
                    }}
                    className="absolute right-9 top-1/2 -translate-y-1/2 text-slate-400 hover:text-white"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                )}
                {searching && (
                  <Loader2 className="w-4 h-4 text-indigo-400 animate-spin absolute right-3.5 top-1/2 -translate-y-1/2" />
                )}
              </div>

              {!selected ? (
                <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-3 max-h-80 overflow-y-auto pr-1">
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
                        <ManaCost cost={c.mana_cost || c.card_faces?.[0]?.mana_cost} size="xs" />
                        <span className="text-emerald-400 font-semibold">
                          {formatEur(extractScryfallPriceEur(c, false, priceSettings))}
                        </span>
                      </div>
                    </button>
                  ))}
                  {!searching && query.trim().length >= 2 && results.length === 0 && (
                    <div className="col-span-full py-10 text-center text-sm text-slate-500">
                      Nessuna carta trovata per &quot;{query}&quot;.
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
                    <div className={`w-full max-w-[200px] rounded-xl overflow-hidden ${foil ? 'foil-shimmer' : ''}`}>
                      <img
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
                        onClick={() => setSelected(null)}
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
                      <ManaCost cost={selected.mana_cost || selected.card_faces?.[0]?.mana_cost} />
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
                            setSelected(next);
                            setFlipped(false);
                            setCustomPrice(String(extractScryfallPriceEur(next, foil, priceSettings).toFixed(2)));
                          }
                        }}
                        className="w-full px-3 py-2 rounded-xl bg-slate-900 border border-slate-700 text-xs text-slate-100"
                      >
                        {(printings.length ? printings : [selected]).map((p) => {
                          const yr = p.released_at ? p.released_at.slice(0, 4) : '';
                          return (
                            <option key={p.id} value={p.id}>
                              [{p.set.toUpperCase()} #{p.collector_number}{yr ? `, ${yr}` : ''}] {p.set_name} —{' '}
                              {formatEur(extractScryfallPriceEur(p, foil, priceSettings))}
                            </option>
                          );
                        })}
                      </select>
                    </div>

                    <div className="grid grid-cols-2 gap-3">
                      <div>
                        <label className="block text-xs text-slate-400 mb-1">Prezzo (€)</label>
                        <input
                          type="number"
                          step="0.01"
                          min="0"
                          value={customPrice}
                          onChange={(e) => setCustomPrice(e.target.value)}
                          className="w-full px-3 py-2 rounded-xl bg-slate-900 border border-slate-700 text-sm text-white"
                        />
                      </div>
                      {target === 'wishlist' && (
                        <div>
                          <label className="block text-xs text-slate-400 mb-1">Prezzo Target Offerta (€)</label>
                          <input
                            type="number"
                            step="0.50"
                            min="0"
                            value={targetPrice}
                            onChange={(e) => setTargetPrice(e.target.value)}
                            placeholder="Es. 20.00"
                            className="w-full px-3 py-2 rounded-xl bg-slate-900 border border-slate-700 text-sm text-white"
                          />
                        </div>
                      )}
                    </div>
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
                      onClick={() => setQty((q) => Math.max(1, q - 1))}
                      className="px-3 py-2 text-slate-300 hover:bg-white/10 font-bold cursor-pointer"
                    >
                      -
                    </button>
                    <input
                      type="number"
                      min={1}
                      value={qty}
                      onChange={(e) => setQty(Math.max(1, parseInt(e.target.value, 10) || 1))}
                      className="w-full text-center bg-transparent text-sm text-white focus:outline-none"
                    />
                    <button
                      type="button"
                      onClick={() => setQty((q) => q + 1)}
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

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                {target === 'collection' ? (
                  <div>
                    <label className="block text-xs text-slate-400 mb-1">Album</label>
                    <select
                      value={albumId}
                      onChange={(e) => setAlbumId(e.target.value)}
                      className="w-full px-3 py-2 rounded-xl bg-slate-900 border border-slate-700 text-xs text-white"
                    >
                      {albums.map((a) => (
                        <option key={a.id} value={a.id}>
                          {a.icon || '📚'} {a.name}
                        </option>
                      ))}
                    </select>
                  </div>
                ) : (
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

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={onClose}
                  className="px-4 py-2 rounded-xl bg-slate-800 text-slate-300 text-xs font-semibold cursor-pointer"
                >
                  Annulla
                </button>
                <button
                  type="button"
                  disabled={saving}
                  onClick={handleConfirmAdd}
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

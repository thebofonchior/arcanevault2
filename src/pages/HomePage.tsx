import React, { Suspense, lazy, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  Sparkles,
  Shuffle,
  RotateCcw,
  BookOpen,
  Scale,
  Flame,
  Plus,
  Star,
  ExternalLink,
  ArrowRight,
  Infinity as InfinityIcon,
  RotateCw,
  CheckCircle2,
} from 'lucide-react';
import { useVaultStore } from '../store/useVaultStore';
import { flattenFolderTreeOptions, getSubtreeIds } from '../lib/folderTree';
import {
  buildCardmarketSearchUrl,
  buildEdhrecUrl,
  computePriceDelta,
  formatEur,
  generateId,
  getCardImageUrl,
  getFallbackCardSvg,
  handleCardImgError,
  mapScryfallLangToCardLanguage,
  normalizeCardName,
  resolveColorHex,
  sanitizeDomainHttpsUrl,
  sanitizeScryfallImageUrl,
} from '../lib/mtgUtils';
import {
  buildEdhrecCombosUrl,
  hydrateComboImages,
  loadDailyCardPool,
  loadDailyComboPool,
  pickDailyCard,
  pickDailyCombo,
  type DailyCardItem,
  type DailyComboItem,
} from '../lib/dailySuggestions';
import {
  findResolvedCard,
  resolveScryfallEntriesBatch,
  scryfallToCardBase,
  scryfallToWishlistBase,
} from '../lib/scryfall';
import { getDeckColorIdentity } from '../lib/analytics';
import { ColorIdentityPips, ManaCost, OracleText } from '../components/ManaSymbol';
const CardDetailModal = lazy(() =>
  import('../components/CardDetailModal').then((m) => ({ default: m.CardDetailModal }))
);
const CardAddModal = lazy(() =>
  import('../components/CardAddModal').then((m) => ({ default: m.CardAddModal }))
);
import type { WishlistRecord } from '../types/mtg';
import { useDeviceMode } from '../lib/useDeviceMode';

export const HomePage: React.FC = () => {
  const collection = useVaultStore((s) => s.collection);
  const wishlist = useVaultStore((s) => s.wishlist);
  const decks = useVaultStore((s) => s.decks);
  const albums = useVaultStore((s) => s.meta.albums);
  const wishlists = useVaultStore((s) => s.meta.wishlists);
  const priceSettings = useVaultStore((s) => s.meta.priceSettings);
  const addCard = useVaultStore((s) => s.addCard);
  const addWishlistItem = useVaultStore((s) => s.addWishlistItem);
  const addWishlistBulk = useVaultStore((s) => s.addWishlistBulk);
  const addToast = useVaultStore((s) => s.addToast);
  const [addingComboBusy, setAddingComboBusy] = useState(false);
  const { isMobileOrTablet } = useDeviceMode();
  const [addingDailyBusy, setAddingDailyBusy] = useState(false);

  const [cardPool, setCardPool] = useState<DailyCardItem[]>([]);
  const [comboPool, setComboPool] = useState<DailyComboItem[]>([]);
  const [comboPoolReady, setComboPoolReady] = useState(false);
  const [cardOffset, setCardOffset] = useState(0);
  const [comboOffset, setComboOffset] = useState(0);
  const [dailyCardFlipped, setDailyCardFlipped] = useState(false);
  const [activeCombo, setActiveCombo] = useState<DailyComboItem | null>(null);
  const [hydratingCombo, setHydratingCombo] = useState(false);
  const [inspectCardId, setInspectCardId] = useState<string | null>(null);
  const inspectCard = useMemo(
    () => (inspectCardId ? collection.find((c) => c.id === inspectCardId) || null : null),
    [inspectCardId, collection]
  );
  const [addModalQuery, setAddModalQuery] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    const ctrl = new AbortController();
    loadDailyCardPool(priceSettings, ctrl.signal)
      .then((pool) => {
        if (alive) setCardPool(pool);
      })
      .catch(() => {});
    return () => {
      alive = false;
      ctrl.abort();
    };
    // Re-compute daily card pricing only when pricing source/rate changes
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [priceSettings.priceSource, priceSettings.usdToEurRate]);

  useEffect(() => {
    let alive = true;
    const ctrl = new AbortController();
    loadDailyComboPool(ctrl.signal)
      .then((pool) => {
        if (alive) setComboPool(pool);
      })
      .catch(() => {})
      .finally(() => {
        if (alive) setComboPoolReady(true);
      });
    return () => {
      alive = false;
      ctrl.abort();
    };
  }, []);

  const dailyCard = useMemo(() => pickDailyCard(cardPool, cardOffset), [cardPool, cardOffset]);
  const rawCombo = useMemo(() => pickDailyCombo(comboPool, comboOffset), [comboPool, comboOffset]);

  useEffect(() => {
    setDailyCardFlipped(false);
  }, [dailyCard.id]);

  useEffect(() => {
    if (!comboPoolReady) return;
    let alive = true;
    const ctrl = new AbortController();
    setHydratingCombo(true);
    setActiveCombo(rawCombo);
    hydrateComboImages(rawCombo, priceSettings, ctrl.signal)
      .then((hydrated) => {
        if (alive) setActiveCombo(hydrated);
      })
      .catch(() => {})
      .finally(() => {
        if (alive) setHydratingCombo(false);
      });
    return () => {
      alive = false;
      ctrl.abort();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [comboPoolReady, rawCombo, priceSettings.priceSource, priceSettings.usdToEurRate]);

  const ownedQtyByName = useMemo(() => {
    const m = new Map<string, number>();
    for (const c of collection) {
      const k = normalizeCardName(c.name);
      const q = c.qty || 1;
      m.set(k, (m.get(k) || 0) + q);
      if (c.name.includes('//')) {
        const front = normalizeCardName(c.name.split('//')[0]);
        if (front && front !== k) {
          m.set(front, (m.get(front) || 0) + q);
        }
      }
    }
    return m;
  }, [collection]);

  const getOwnedQty = (cardName: string): number => {
    const exact = ownedQtyByName.get(normalizeCardName(cardName)) || 0;
    if (exact > 0) return exact;
    if (cardName.includes('//')) {
      return ownedQtyByName.get(normalizeCardName(cardName.split('//')[0])) || 0;
    }
    return 0;
  };

  const collectionKpi = useMemo(() => {
    let totalValue = 0;
    let initialValue = 0;
    let totalCopies = 0;
    let foilCount = 0;
    const uniqueNames = new Set<string>();
    const topCards: typeof collection = [];
    for (const c of collection) {
      const q = c.qty || 1;
      totalCopies += q;
      if (c.foil) foilCount += q;
      uniqueNames.add(normalizeCardName(c.name));
      const p = c.priceEur || 0;
      totalValue += p * q;
      const base =
        c.initialPrice !== undefined && Number.isFinite(c.initialPrice) && c.initialPrice >= 0
          ? c.initialPrice
          : p;
      initialValue += base * q;
      // Single-pass top-4 extraction (O(N) without copying/sorting entire collection)
      if (topCards.length < 4) {
        topCards.push(c);
        topCards.sort((a, b) => (b.priceEur || 0) - (a.priceEur || 0));
      } else if (p > (topCards[3].priceEur || 0)) {
        topCards[3] = c;
        topCards.sort((a, b) => (b.priceEur || 0) - (a.priceEur || 0));
      }
    }
    const delta = totalValue - initialValue;
    const deltaPct = initialValue > 0 ? (delta / initialValue) * 100 : 0;
    return {
      totalCopies,
      uniqueCount: uniqueNames.size,
      totalValue,
      delta,
      deltaPct,
      foilCount,
      topCards,
    };
  }, [collection]);

  const wishlistKpi = useMemo(() => {
    let wishlistCopies = 0;
    let wishlistValue = 0;
    for (const w of wishlist) {
      const q = w.qty || 1;
      wishlistCopies += q;
      wishlistValue += (w.priceEur || 0) * q;
    }
    return { wishlistCopies, wishlistValue };
  }, [wishlist]);

  const todayFormatted = useMemo(
    () =>
      new Date().toLocaleDateString('it-IT', {
        weekday: 'long',
        day: 'numeric',
        month: 'long',
        year: 'numeric',
      }),
    []
  );

  const dailyOwnedQty = useMemo(
    () => getOwnedQty(dailyCard.name),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [dailyCard.name, ownedQtyByName]
  );

  const comboStats = useMemo(() => {
    if (!activeCombo) return { ownedCount: 0, totalCount: 0, missing: [], totalEur: 0 };
    const missing = activeCombo.cards.filter((cc) => getOwnedQty(cc.name) === 0);
    const totalEur = activeCombo.cards.reduce((s, cc) => s + (cc.priceEur || 0), 0);
    return {
      ownedCount: activeCombo.cards.length - missing.length,
      totalCount: activeCombo.cards.length,
      missing,
      totalEur,
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeCombo, ownedQtyByName]);

  const albumTreeOptions = useMemo(() => flattenFolderTreeOptions(albums), [albums]);

  const albumStatsMap = useMemo(() => {
    const directMap = new Map<string, { copies: number; val: number }>();
    for (const c of collection) {
      const aid = c.albumId || 'album_main';
      const prev = directMap.get(aid) || { copies: 0, val: 0 };
      const q = c.qty || 1;
      prev.copies += q;
      prev.val += (c.priceEur || 0) * q;
      directMap.set(aid, prev);
    }
    const aggMap = new Map<string, { copies: number; val: number }>();
    for (const a of albums) {
      const subtree = getSubtreeIds(albums, a.id);
      let copies = 0;
      let val = 0;
      for (const id of subtree) {
        const d = directMap.get(id);
        if (d) {
          copies += d.copies;
          val += d.val;
        }
      }
      aggMap.set(a.id, { copies, val });
    }
    return aggMap;
  }, [collection, albums]);

  const recentDeckSummaries = useMemo(
    () =>
      [...decks]
        .sort((a, b) => (b.updatedAt || b.createdAt || 0) - (a.updatedAt || a.createdAt || 0))
        .slice(0, 6)
        .map((d) => {
          let total = (d.commander ? 1 : 0) + (d.partnerCommander ? 1 : 0);
          let val = (d.commander?.priceEur || 0) + (d.partnerCommander?.priceEur || 0);
          for (const c of d.mainboard) {
            const q = c.qty || 1;
            total += q;
            val += (c.priceEur || 0) * q;
          }
          for (const c of d.sideboard) {
            val += (c.priceEur || 0) * (c.qty || 1);
          }
          return {
            deck: d,
            total,
            val,
            colorIdentity: getDeckColorIdentity(d),
          };
        }),
    [decks]
  );

  const handleQuickAddDaily = async (dest: 'collection' | 'wishlist') => {
    if (addingDailyBusy) return;
    setAddingDailyBusy(true);
    try {
      const validUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(dailyCard.id)
        ? dailyCard.id
        : undefined;
      let resolvedSc = dailyCard.rawScryfall;
      // Hydrate full Scryfall metadata if rawScryfall was stripped by sessionStorage cache
      if (!resolvedSc) {
        try {
          const lookup = await resolveScryfallEntriesBatch([
            { scryfallId: validUuid, name: dailyCard.name, setCode: dailyCard.setCode },
          ]);
          resolvedSc = findResolvedCard({ scryfallId: validUuid, name: dailyCard.name, setCode: dailyCard.setCode }, lookup);
        } catch {
          // fallback to basic dailyCard fields
        }
      }
      if (dest === 'collection') {
        if (resolvedSc) {
          const base = scryfallToCardBase(resolvedSc, false, priceSettings);
          await addCard({
            ...base,
            condition: 'NM',
            language: mapScryfallLangToCardLanguage(resolvedSc.lang),
            qty: 1,
            albumId: albums[0]?.id || 'album_main',
          });
        } else {
          await addCard({
            scryfallId: validUuid,
            name: dailyCard.name,
            printedName: dailyCard.printedName,
            setCode: dailyCard.setCode,
            setName: dailyCard.setName,
            typeLine: dailyCard.typeLine,
            manaCost: dailyCard.manaCost,
            oracleText: dailyCard.oracleText,
            image: dailyCard.image,
            imageBack: dailyCard.imageBack,
            foil: false,
            condition: 'NM',
            language: dailyCard.printedName && dailyCard.printedName !== dailyCard.name ? 'IT' : 'EN',
            qty: 1,
            priceEur: dailyCard.priceEur,
            initialPrice: dailyCard.priceEur,
            albumId: albums[0]?.id || 'album_main',
          });
        }
        addToast(`"${dailyCard.name}" aggiunta alla Collezione!`, 'success');
      } else {
        const wlId = wishlists[0]?.id || 'wish_main';
        if (resolvedSc) {
          await addWishlistItem(scryfallToWishlistBase(resolvedSc, wlId, 1, priceSettings));
        } else {
          await addWishlistItem({
            scryfallId: validUuid,
            name: dailyCard.name,
            printedName: dailyCard.printedName,
            setCode: dailyCard.setCode,
            setName: dailyCard.setName,
            typeLine: dailyCard.typeLine,
            manaCost: dailyCard.manaCost,
            image: dailyCard.image,
            imageBack: dailyCard.imageBack,
            foil: false,
            qty: 1,
            priceEur: dailyCard.priceEur,
            initialPrice: dailyCard.priceEur,
            wishlistId: wlId,
            priority: 'media',
          });
        }
        addToast(`"${dailyCard.name}" aggiunta alla Wishlist!`, 'success');
      }
    } catch (err) {
      addToast((err as Error).message || 'Errore durante l\'aggiunta della carta.', 'error');
    } finally {
      setAddingDailyBusy(false);
    }
  };

  const handleAddMissingComboToWishlist = async () => {
    if (!comboStats.missing.length || addingComboBusy || hydratingCombo) return;
    setAddingComboBusy(true);
    try {
      const existingWishNames = new Set<string>();
      for (const w of wishlist) {
        const k = normalizeCardName(w.name);
        existingWishNames.add(k);
        if (k.includes('//')) {
          const front = k.split('//')[0].trim();
          if (front) existingWishNames.add(front);
        }
      }
      const toAdd = comboStats.missing.filter((c) => {
        const k = normalizeCardName(c.name);
        const front = k.includes('//') ? k.split('//')[0].trim() : k;
        return !existingWishNames.has(k) && !existingWishNames.has(front);
      });
      if (toAdd.length === 0) {
        addToast('Tutte le carte mancanti di questa combo sono già nella tua Wishlist!', 'info');
        return;
      }
      const targetWl = wishlists[0]?.id || 'wish_main';
      const now = Date.now();
      let lookup: Awaited<ReturnType<typeof resolveScryfallEntriesBatch>> | null = null;
      try {
        lookup = await resolveScryfallEntriesBatch(
          toAdd.map((c) => ({ scryfallId: c.scryfallId, name: c.name }))
        );
      } catch {
        lookup = null;
      }
      const bulkItems: WishlistRecord[] = toAdd.map((c) => {
        const sc = lookup ? findResolvedCard({ scryfallId: c.scryfallId, name: c.name }, lookup) : undefined;
        if (sc) {
          return {
            ...scryfallToWishlistBase(sc, targetWl, 1, priceSettings),
            id: generateId('wish'),
            priority: 'alta',
            addedAt: now,
          };
        }
        return {
          id: generateId('wish'),
          scryfallId: c.scryfallId,
          name: c.name,
          image: c.image,
          qty: 1,
          priceEur: c.priceEur || 0,
          initialPrice: c.priceEur || 0,
          wishlistId: targetWl,
          priority: 'alta',
          addedAt: now,
        };
      });
      await addWishlistBulk(bulkItems);
      const skipped = comboStats.missing.length - toAdd.length;
      addToast(
        skipped > 0
          ? `${bulkItems.length} carte aggiunte alla Wishlist (${skipped} già presenti).`
          : `${bulkItems.length} carte mancanti della combo aggiunte alla Wishlist!`,
        'success'
      );
    } catch (err) {
      addToast((err as Error).message || 'Errore aggiunta carte mancanti alla Wishlist.', 'error');
    } finally {
      setAddingComboBusy(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="grid grid-cols-1 lg:grid-cols-[1.08fr_1fr] gap-6 items-start">
        {/* LEFT COLUMN: Riepilogo Rapido Collezione */}
        <div className="space-y-5">
          <section className="vault-panel rounded-2xl p-5 space-y-4">
            <div className="flex items-start justify-between flex-wrap gap-2">
              <div>
                <div className="text-[11px] text-indigo-300 font-medium capitalize">{todayFormatted}</div>
                <h1 className="font-display text-xl sm:text-2xl font-bold text-white">
                  Riepilogo del tuo Vault
                </h1>
              </div>
              <div className="flex flex-wrap gap-2">
                <Link
                  to="/collection?view=binder"
                  className="px-3 py-1.5 mobile-tablet:py-2 rounded-xl bg-white/5 hover:bg-white/10 border border-slate-700 text-xs font-medium text-slate-200 flex items-center gap-1.5"
                >
                  <BookOpen className="w-3.5 h-3.5 text-amber-300" /> Raccoglitore 3×3
                </Link>
                <Link
                  to="/stats#trade"
                  className="px-3 py-1.5 mobile-tablet:py-2 rounded-xl bg-white/5 hover:bg-white/10 border border-slate-700 text-xs font-medium text-slate-200 flex items-center gap-1.5"
                >
                  <Scale className="w-3.5 h-3.5 text-emerald-300" /> Scambi
                </Link>
                <Link
                  to="/arena"
                  className="px-3 py-1.5 mobile-tablet:py-2 rounded-xl bg-amber-600/20 hover:bg-amber-600/35 border border-amber-500/40 text-xs font-semibold text-amber-200 flex items-center gap-1.5"
                >
                  <Flame className="w-3.5 h-3.5 text-amber-300" /> Arena Online
                </Link>
                <Link
                  to="/collection"
                  className="px-3 py-1.5 mobile-tablet:py-2 rounded-xl bg-indigo-600/25 hover:bg-indigo-600/35 border border-indigo-500/40 text-xs font-semibold text-indigo-200 flex items-center gap-1"
                >
                  Apri Vault <ArrowRight className="w-3.5 h-3.5" />
                </Link>
              </div>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-4 phone:grid-cols-2 gap-3">
              <div className="p-3.5 rounded-xl bg-slate-900/80 border border-slate-800 min-w-0">
                <div className="text-[11px] text-slate-400">Valore Collezione</div>
                <div className="text-sm sm:text-base xl:text-lg font-bold text-emerald-300 mt-1 tabular-nums whitespace-nowrap">
                  {formatEur(collectionKpi.totalValue)}
                </div>
                <div
                  className={`text-[10px] font-semibold ${
                    collectionKpi.delta > 0.01 ? 'text-emerald-400' : collectionKpi.delta < -0.01 ? 'text-rose-400' : 'text-slate-500'
                  }`}
                >
                  {Math.abs(collectionKpi.delta) >= 0.01
                    ? `${collectionKpi.delta > 0 ? '+' : ''}${formatEur(collectionKpi.delta)} (${collectionKpi.deltaPct >= 0 ? '+' : ''}${collectionKpi.deltaPct.toFixed(1).replace('.', ',')}%)`
                    : `${collectionKpi.foilCount} carte foil`}
                </div>
              </div>

              <div className="p-3.5 rounded-xl bg-slate-900/80 border border-slate-800">
                <div className="text-[11px] text-slate-400">Carte Totali</div>
                <div className="text-lg font-bold text-white mt-1">{collectionKpi.totalCopies}</div>
                <div className="text-[10px] text-slate-500">
                  {collectionKpi.uniqueCount} uniche • {collectionKpi.foilCount} foil
                </div>
              </div>

              <div className="p-3.5 rounded-xl bg-slate-900/80 border border-slate-800">
                <div className="text-[11px] text-slate-400">Album & Mazzi</div>
                <div className="text-lg font-bold text-white mt-1">
                  {albums.length} / {decks.length}
                </div>
                <div className="text-[10px] text-slate-500">
                  {albums.length} album • {decks.length} mazzi
                </div>
              </div>

              <div className="p-3.5 rounded-xl bg-slate-900/80 border border-slate-800 min-w-0">
                <div className="text-[11px] text-slate-400">Wishlist</div>
                <div className="text-sm sm:text-base xl:text-lg font-bold text-amber-300 mt-1 tabular-nums whitespace-nowrap">
                  {formatEur(wishlistKpi.wishlistValue)}
                </div>
                <div className="text-[10px] text-slate-500">{wishlistKpi.wishlistCopies} carte desiderate</div>
              </div>
            </div>
          </section>

          {/* Top Value Cards (full vertical visual cards like v1) */}
          <section className="vault-panel rounded-2xl p-5 space-y-3.5">
            <div className="flex items-center justify-between gap-2">
              <h2 className="font-display text-base font-bold text-white">💎 Carte di Maggior Valore</h2>
              <Link to="/collection" className="text-xs text-indigo-300 hover:underline mobile-tablet:py-1.5 mobile-tablet:px-2 shrink-0">
                Vedi tutte →
              </Link>
            </div>
            {collectionKpi.topCards.length > 0 ? (
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                {collectionKpi.topCards.map((c) => {
                  const delta = computePriceDelta(c.priceEur, c.initialPrice, 1);
                  return (
                    <button
                      key={c.id}
                      type="button"
                      onClick={() => setInspectCardId(c.id)}
                      className="group text-left p-2 rounded-xl bg-slate-900/85 border border-slate-800 hover:border-indigo-500/50 transition flex flex-col gap-1.5 cursor-pointer"
                    >
                      <div className={`relative rounded-lg overflow-hidden ${c.foil ? 'foil-shimmer' : ''}`}>
                        <img
                          width={200}
                          height={280}
                          src={getCardImageUrl(c)}
                          alt={c.name}
                          onError={(e) => handleCardImgError(e, c.name, c.scryfallId)}
                          loading="eager"
                          fetchPriority="high"
                          decoding="async"
                          className="w-full aspect-[5/7] object-cover group-hover:scale-[1.03] transition"
                        />
                        <span className="absolute top-1 left-1 px-1.5 py-0.5 rounded bg-black/80 text-[10px] font-bold text-white">
                          {c.qty}x
                        </span>
                        {c.foil && (
                          <span className="absolute top-1 right-1 px-1 py-0.5 rounded bg-fuchsia-600/85 text-[9px] font-bold text-white">
                            ✨
                          </span>
                        )}
                      </div>
                      <div className="text-xs font-semibold text-slate-100 truncate">
                        {c.printedName || c.name}
                      </div>
                      <div className="flex items-center justify-between text-[11px]">
                        <span className="text-slate-500 font-mono uppercase">{c.setCode}</span>
                        <span className="text-emerald-300 font-bold">{formatEur(c.priceEur)}</span>
                      </div>
                      {delta.hasDelta && (
                        <div className={`text-[10px] font-semibold ${delta.diff >= 0 ? 'text-emerald-400' : 'text-rose-400'}`}>
                          {delta.diff >= 0 ? '+' : ''}
                          {formatEur(delta.diff)}
                        </div>
                      )}
                    </button>
                  );
                })}
              </div>
            ) : (
              <p className="text-xs text-slate-500 py-4 text-center">
                Collezione vuota. Aggiungi carte con <strong>+ Carta</strong> o importa un file CSV/JSON da <strong>Importa / Esporta</strong>!
              </p>
            )}
          </section>

          {/* Albums & Recent Decks (stack at <xl so 1089px viewports never clip album titles to "Coll...") */}
          <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
            <section className="vault-panel rounded-2xl p-4 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <h2 className="font-display text-sm font-bold text-white">📚 I tuoi Album</h2>
                <Link to="/collection" className="text-[11px] text-indigo-300 hover:underline mobile-tablet:py-1.5 mobile-tablet:px-2 shrink-0">
                  Gestisci
                </Link>
              </div>
              <div className="space-y-2 max-h-60 overflow-y-auto pr-1 av-untrap-scroll">
                {albumTreeOptions.map(({ item: a, pathLabel }) => {
                  const st = albumStatsMap.get(a.id) || { copies: 0, val: 0 };
                  const copies = st.copies;
                  const val = st.val;
                  return (
                    <Link
                      key={a.id}
                      to={`/collection?album=${encodeURIComponent(a.id)}`}
                      className="flex items-center justify-between p-2.5 rounded-xl bg-slate-900/75 border border-slate-800 hover:border-indigo-500/40 transition"
                    >
                      <span className="text-xs font-semibold text-slate-200 flex items-center gap-2 truncate">
                        <span
                          className="w-1.5 h-6 rounded-full shrink-0"
                          style={{ backgroundColor: resolveColorHex(a.color) }}
                        />
                        <span className="truncate">{pathLabel}</span>
                      </span>
                      <span className="text-[11px] text-slate-400 shrink-0 ml-2">
                        {copies} carte • <strong className="text-emerald-300">{formatEur(val)}</strong>
                      </span>
                    </Link>
                  );
                })}
              </div>
            </section>

            <section className="vault-panel rounded-2xl p-4 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <h2 className="font-display text-sm font-bold text-white">🃏 Mazzi Recenti</h2>
                <Link to="/decks" className="text-[11px] text-indigo-300 hover:underline mobile-tablet:py-1.5 mobile-tablet:px-2 shrink-0">
                  Tutti ({decks.length})
                </Link>
              </div>
              <div className="space-y-2 max-h-60 overflow-y-auto pr-1 av-untrap-scroll">
                {recentDeckSummaries.map(({ deck: d, total, val, colorIdentity: ci }) => (
                    <Link
                      key={d.id}
                      to={`/decks/${encodeURIComponent(d.id)}`}
                      className="flex items-center justify-between gap-2 p-2.5 rounded-xl bg-slate-900/75 border border-slate-800 hover:border-indigo-500/40 transition"
                    >
                      <div className="min-w-0">
                        <div className="text-xs font-semibold text-slate-100 truncate flex items-center gap-1.5">
                          <span className="truncate">{d.name}</span>
                          {ci.length > 0 && <ColorIdentityPips colors={ci} size="xs" />}
                        </div>
                        <div className="text-[10px] text-slate-400">
                          {d.format} • {total} carte
                        </div>
                      </div>
                      <span className="text-xs font-bold text-emerald-300 shrink-0">{formatEur(val)}</span>
                    </Link>
                ))}
                {decks.length === 0 && (
                  <p className="text-xs text-slate-500 py-3 text-center">Nessun mazzo creato.</p>
                )}
              </div>
            </section>
          </div>
        </div>

        {/* RIGHT COLUMN: Carta del Giorno + Combo del Giorno */}
        <div className="space-y-5">
          {/* ✨ Carta del Giorno */}
          <section className="vault-panel rounded-2xl p-5 space-y-4 border-indigo-500/25">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="min-w-0">
                <div className="flex items-center gap-1.5 text-indigo-300 text-xs font-bold uppercase tracking-wider">
                  <Sparkles className="w-3.5 h-3.5 shrink-0" /> Carta del Giorno
                </div>
                <p className="text-[11px] text-slate-400">
                  Pool EDHREC non-terre ({cardPool.length || 5} carte in rotazione)
                </p>
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                {cardOffset !== 0 && (
                  <button
                    type="button"
                    onClick={() => setCardOffset(0)}
                    className="px-2.5 py-1.5 mobile-tablet:px-3 mobile-tablet:py-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 text-xs flex items-center gap-1 cursor-pointer"
                  >
                    <RotateCcw className="w-3 h-3" /> Oggi
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setCardOffset((o) => o + 1)}
                  className="px-2.5 py-1.5 mobile-tablet:px-3 mobile-tablet:py-2 rounded-lg bg-indigo-600/25 hover:bg-indigo-600/40 border border-indigo-500/40 text-indigo-200 text-xs font-semibold flex items-center gap-1 cursor-pointer"
                >
                  <Shuffle className="w-3 h-3" /> Altra
                </button>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-[155px_1fr] gap-4 items-start">
              <div className="flex flex-col items-center gap-1.5">
                <button
                  type="button"
                  title="Clicca per aprire il modale Aggiungi Carta"
                  onClick={() => setAddModalQuery(dailyCard.name)}
                  className="relative w-full max-w-[165px] group cursor-pointer"
                >
                  <img
                    key={`${dailyCard.id}-${dailyCard.name}-${dailyCardFlipped}`}
                    width={165}
                    height={231}
                    src={
                      dailyCardFlipped && sanitizeScryfallImageUrl(dailyCard.imageBack)
                        ? sanitizeScryfallImageUrl(dailyCard.imageBack)
                        : sanitizeScryfallImageUrl(dailyCard.image) || getFallbackCardSvg(dailyCard.name)
                    }
                    alt={dailyCard.name}
                    referrerPolicy="no-referrer"
                    loading="eager"
                    fetchPriority="high"
                    decoding="async"
                    onError={(e) => handleCardImgError(e, dailyCard.name, dailyCard.id)}
                    className="w-full aspect-[5/7] object-cover rounded-xl shadow-2xl border border-slate-700/80 group-hover:scale-[1.02] transition"
                  />
                  {isMobileOrTablet && (
                    <span className="absolute inset-x-1.5 bottom-1.5 py-0.5 rounded-md bg-black/80 text-[10px] font-semibold text-indigo-200 text-center">
                      Tocca per aggiungere
                    </span>
                  )}
                </button>
                {sanitizeScryfallImageUrl(dailyCard.imageBack) && (
                  <button
                    type="button"
                    aria-pressed={dailyCardFlipped}
                    onClick={() => setDailyCardFlipped((f) => !f)}
                    className="px-2 py-1 mobile-tablet:px-3 mobile-tablet:py-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-[11px] text-slate-200 flex items-center gap-1 cursor-pointer"
                  >
                    <RotateCw className="w-3 h-3" /> Gira Carta
                  </button>
                )}
              </div>

              <div className="space-y-2.5 min-w-0">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <h3 className="font-display text-lg font-bold text-white leading-tight">
                      {dailyCard.printedName || dailyCard.name}
                    </h3>
                    <div className="text-[11px] text-slate-400 mt-0.5">
                      {dailyCard.typeLine} • {dailyCard.setName}
                    </div>
                  </div>
                  <div className="shrink-0 whitespace-nowrap">
                    <ManaCost cost={dailyCard.manaCost} />
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2 text-xs">
                  {dailyCard.strategyTag && (
                    <span className="px-2 py-0.5 rounded-full bg-indigo-500/20 border border-indigo-400/35 text-indigo-200 text-[10px] font-bold">
                      {dailyCard.strategyTag}
                    </span>
                  )}
                  <span className="px-2 py-0.5 rounded bg-slate-800 text-slate-300 font-mono text-[11px]">
                    {dailyCard.setCode}
                  </span>
                  <span className="text-emerald-300 font-bold">{formatEur(dailyCard.priceEur)}</span>
                  {dailyOwnedQty > 0 && (
                    <span className="px-2 py-0.5 rounded-full bg-emerald-500/15 border border-emerald-500/30 text-emerald-300 text-[10px] font-semibold">
                      ✓ In Vault ({dailyOwnedQty}x)
                    </span>
                  )}
                </div>

                {dailyCard.reasonIt && (
                  <p className="text-xs text-indigo-100/90 bg-indigo-950/40 border border-indigo-500/25 rounded-xl p-2.5 leading-relaxed">
                    💡 {dailyCard.reasonIt}
                  </p>
                )}

                {dailyCard.oracleText && (
                  <div className="text-xs text-slate-300 bg-slate-900/80 border border-slate-800 rounded-xl p-2.5 max-h-28 overflow-y-auto av-untrap-scroll">
                    <OracleText text={dailyCard.oracleText} size="xs" />
                  </div>
                )}

                <div className="flex flex-wrap gap-2 pt-1">
                  <button
                    type="button"
                    disabled={addingDailyBusy}
                    onClick={() => handleQuickAddDaily('collection')}
                    className="px-2.5 py-1.5 mobile-tablet:px-3 mobile-tablet:py-2 rounded-lg bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 text-white text-xs font-semibold flex items-center gap-1 cursor-pointer"
                  >
                    <Plus className="w-3.5 h-3.5" /> Collezione
                  </button>
                  <button
                    type="button"
                    disabled={addingDailyBusy}
                    onClick={() => handleQuickAddDaily('wishlist')}
                    className="px-2.5 py-1.5 mobile-tablet:px-3 mobile-tablet:py-2 rounded-lg bg-amber-500/15 hover:bg-amber-500/25 disabled:opacity-50 border border-amber-500/30 text-amber-200 text-xs font-semibold flex items-center gap-1 cursor-pointer"
                  >
                    <Star className="w-3.5 h-3.5" /> Wishlist
                  </button>
                  <a
                    href={buildEdhrecUrl(dailyCard.name)}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="px-2.5 py-1.5 mobile-tablet:px-3 mobile-tablet:py-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 text-xs flex items-center gap-1 whitespace-nowrap shrink-0"
                  >
                    EDHREC <ExternalLink className="w-3 h-3 shrink-0" />
                  </a>
                  <a
                    href={buildCardmarketSearchUrl(dailyCard.name)}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="px-2.5 py-1.5 mobile-tablet:px-3 mobile-tablet:py-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 text-xs flex items-center gap-1 whitespace-nowrap shrink-0"
                  >
                    MKM <ExternalLink className="w-3 h-3 shrink-0" />
                  </a>
                </div>
              </div>
            </div>
          </section>

          {/* ♾️ Combo del Giorno */}
          {activeCombo && (
            <section className="vault-panel rounded-2xl p-5 space-y-3.5 border-purple-500/25">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5 text-purple-300 text-xs font-bold uppercase tracking-wider">
                    <InfinityIcon className="w-4 h-4" /> Combo del Giorno
                  </div>
                  <h3 className="font-display text-sm sm:text-base font-bold text-white mt-0.5 truncate mobile-tablet:whitespace-normal mobile-tablet:line-clamp-2">
                    {activeCombo.cards.map((c) => c.name).join(' + ')}
                  </h3>
                  <div className="flex flex-wrap items-center gap-2 mt-1">
                    <ColorIdentityPips colors={activeCombo.identity} size="xs" />
                    <span
                      className={`px-2 py-0.5 rounded-full text-[10px] font-bold border ${
                        comboStats.missing.length === 0
                          ? 'bg-emerald-500/20 border-emerald-500/40 text-emerald-300'
                          : 'bg-amber-500/15 border-amber-500/35 text-amber-200'
                      }`}
                    >
                      Possiedi {comboStats.ownedCount}/{comboStats.totalCount}
                    </span>
                    {comboStats.totalEur > 0 && (
                      <span className="text-[11px] font-bold text-emerald-300">
                        Stima: {formatEur(comboStats.totalEur)}
                      </span>
                    )}
                    {typeof activeCombo.popularity === 'number' && activeCombo.popularity > 0 && (
                      <span className="text-[10px] text-slate-400">
                        in {activeCombo.popularity.toLocaleString('it-IT')} mazzi
                      </span>
                    )}
                  </div>
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                  {comboOffset !== 0 && (
                    <button
                      type="button"
                      onClick={() => setComboOffset(0)}
                      className="px-2.5 py-1.5 mobile-tablet:px-3 mobile-tablet:py-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 text-xs flex items-center gap-1 cursor-pointer"
                    >
                      <RotateCcw className="w-3 h-3" /> Oggi
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => setComboOffset((o) => o + 1)}
                    className="px-2.5 py-1.5 mobile-tablet:px-3 mobile-tablet:py-2 rounded-lg bg-purple-600/25 hover:bg-purple-600/40 border border-purple-500/40 text-purple-200 text-xs font-semibold flex items-center gap-1 cursor-pointer"
                  >
                    <Shuffle className="w-3 h-3" /> Altra
                  </button>
                </div>
              </div>

              {/* Combo cards strip with per-card price & owned qty */}
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5">
                {activeCombo.cards.map((cc, idx) => {
                  const ownedQty = getOwnedQty(cc.name);
                  return (
                    <button
                      key={`${cc.name}-${idx}`}
                      type="button"
                      onClick={() => setAddModalQuery(cc.name)}
                      className="rounded-xl bg-slate-900/80 border border-slate-800 hover:border-purple-500/40 p-2 flex flex-col gap-1.5 text-left cursor-pointer transition"
                    >
                      <div className="relative w-full">
                        <img
                          key={`${activeCombo.id || comboOffset}-${cc.name}-${cc.image || ''}`}
                          src={sanitizeScryfallImageUrl(cc.image) || getFallbackCardSvg(cc.name)}
                          alt={cc.name}
                          referrerPolicy="no-referrer"
                          loading="lazy"
                          decoding="async"
                          onError={(e) => handleCardImgError(e, cc.name, cc.scryfallId)}
                          className={`w-full aspect-[5/7] object-cover rounded-lg shadow ${
                            hydratingCombo && !cc.image ? 'opacity-60 animate-pulse' : ''
                          }`}
                        />
                        <span
                          className={`absolute top-1.5 right-1.5 px-1.5 py-0.5 rounded text-[10px] font-bold shadow ${
                            ownedQty > 0
                              ? 'bg-emerald-600/90 text-white'
                              : 'bg-amber-600/90 text-white'
                          }`}
                        >
                          {ownedQty > 0 ? `✓ ${ownedQty}x` : 'Manca'}
                        </span>
                      </div>
                      <div className="text-[11px] font-semibold text-slate-100 truncate mobile-tablet:whitespace-normal mobile-tablet:line-clamp-2 w-full" title={cc.name}>
                        {cc.name}
                      </div>
                      {cc.priceEur !== undefined && cc.priceEur > 0 && (
                        <div className="text-[10px] text-emerald-300 font-bold">{formatEur(cc.priceEur)}</div>
                      )}
                    </button>
                  );
                })}
              </div>

              <div className="flex flex-wrap gap-1.5">
                {activeCombo.results.map((r, idx) => (
                  <span
                    key={`${r}-${idx}`}
                    className="px-2.5 py-1 rounded-full bg-purple-500/15 border border-purple-400/30 text-purple-200 text-[11px] font-medium"
                  >
                    ⚡ {r}
                  </span>
                ))}
              </div>

              {(activeCombo.prerequisites || activeCombo.manaNeeded) && (
                <div className="p-2.5 rounded-xl bg-slate-900/60 border border-slate-800 text-[11px] text-slate-300 space-y-1">
                  {activeCombo.manaNeeded && (
                    <div className="flex flex-wrap items-center gap-1.5">
                      <strong className="text-slate-400">Mana richiesto:</strong>
                      <OracleText text={activeCombo.manaNeeded} size="xs" />
                    </div>
                  )}
                  {activeCombo.prerequisites && (
                    <div>
                      <strong className="text-slate-400">Prerequisiti:</strong> {activeCombo.prerequisites}
                    </div>
                  )}
                </div>
              )}

              {activeCombo.steps && (
                <div className="p-3 rounded-xl bg-slate-900/80 border border-slate-800 text-xs text-slate-300 leading-relaxed max-h-36 overflow-y-auto whitespace-pre-line av-untrap-scroll">
                  {activeCombo.steps}
                </div>
              )}

              <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                {comboStats.missing.length > 0 ? (
                  <button
                    type="button"
                    disabled={addingComboBusy || hydratingCombo}
                    onClick={handleAddMissingComboToWishlist}
                    className="px-3 py-1.5 mobile-tablet:py-2 rounded-lg bg-amber-500/20 hover:bg-amber-500/30 disabled:opacity-50 border border-amber-500/40 text-amber-200 text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
                  >
                    <Star className="w-3.5 h-3.5" /> + {comboStats.missing.length} Mancanti in Wishlist
                  </button>
                ) : (
                  <span className="text-xs text-emerald-300 font-semibold flex items-center gap-1">
                    <CheckCircle2 className="w-4 h-4" /> Hai già tutti i pezzi!
                  </span>
                )}

                <div className="flex items-center gap-3 text-xs">
                  <a
                    href={buildEdhrecCombosUrl(activeCombo.identity)}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="text-indigo-300 hover:underline flex items-center gap-1 mobile-tablet:py-1.5 mobile-tablet:px-1"
                  >
                    EDHREC Combos <ExternalLink className="w-3 h-3" />
                  </a>
                  {sanitizeDomainHttpsUrl(activeCombo.url, ['commanderspellbook.com']) && (
                    <a
                      href={sanitizeDomainHttpsUrl(activeCombo.url, ['commanderspellbook.com'])!}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="text-purple-300 hover:underline flex items-center gap-1 mobile-tablet:py-1.5 mobile-tablet:px-1"
                    >
                      Spellbook <ExternalLink className="w-3 h-3" />
                    </a>
                  )}
                </div>
              </div>
            </section>
          )}
        </div>
      </div>

      {inspectCard && (
        <Suspense fallback={null}>
          <CardDetailModal
            card={inspectCard}
            onClose={() => setInspectCardId(null)}
            onAddAnotherEdition={(n) => setAddModalQuery(n)}
          />
        </Suspense>
      )}
      {addModalQuery !== null && (
        <Suspense fallback={null}>
          <CardAddModal
            open={true}
            onClose={() => setAddModalQuery(null)}
            prefillQuery={addModalQuery}
          />
        </Suspense>
      )}
    </div>
  );
};

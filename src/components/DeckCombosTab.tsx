import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Infinity as InfinityIcon,
  RefreshCw,
  Loader2,
  ExternalLink,
  Plus,
  Star,
  CheckCircle2,
  Sparkles,
  AlertTriangle,
  Copy,
  Shield,
  Ban,
} from 'lucide-react';
import type { DeckRecord } from '../types/mtg';
import {
  findDeckCombosSpellbook,
  getComboBracketInfo,
  getDeckComboSignature,
  type ComboBracketInfo,
  type DeckComboScanResult,
  type DetectedDeckCombo,
} from '../lib/spellbookCombos';
import { exportDeckToTxt } from '../lib/parsers';
import {
  getFallbackCardSvg,
  getFrontFaceLookupKey,
  handleCardImgError,
  normalizeCardName,
  sanitizeExternalUrl,
} from '../lib/mtgUtils';
import {
  COMMANDER_BRACKET_META,
  getCardLegalityIssues,
  getMaxAllowedCopiesForCard,
} from '../lib/analytics';
import {
  findResolvedCard,
  resolveScryfallEntriesBatch,
  scryfallToDeckCard,
  scryfallToWishlistBase,
} from '../lib/scryfall';
import { useVaultStore } from '../store/useVaultStore';
import { ColorIdentityPips, ManaCost } from './ManaSymbol';

interface DeckCombosTabProps {
  deck: DeckRecord;
  onScanUpdate?: (scan: DeckComboScanResult) => void;
}

const BRACKET_NAMES: Record<1 | 2 | 3 | 4 | 5, string> = {
  1: COMMANDER_BRACKET_META[1].title,
  2: COMMANDER_BRACKET_META[2].title,
  3: COMMANDER_BRACKET_META[3].title,
  4: COMMANDER_BRACKET_META[4].title,
  5: COMMANDER_BRACKET_META[5].title,
};

const BRACKET_TONE_CLASSES: Record<
  ComboBracketInfo['tone'],
  { badge: string; panel: string; pillActive: string }
> = {
  sky: {
    badge: 'bg-sky-500/20 text-sky-200 border-sky-400/40',
    panel: 'bg-sky-950/25 border-sky-500/25',
    pillActive: 'bg-sky-500/25 text-sky-100 border-sky-400/50',
  },
  emerald: {
    badge: 'bg-emerald-500/20 text-emerald-200 border-emerald-400/40',
    panel: 'bg-emerald-950/25 border-emerald-500/25',
    pillActive: 'bg-emerald-500/25 text-emerald-100 border-emerald-400/50',
  },
  teal: {
    badge: 'bg-teal-500/20 text-teal-200 border-teal-400/40',
    panel: 'bg-teal-950/25 border-teal-500/25',
    pillActive: 'bg-teal-500/25 text-teal-100 border-teal-400/50',
  },
  amber: {
    badge: 'bg-amber-500/20 text-amber-200 border-amber-400/40',
    panel: 'bg-amber-950/25 border-amber-500/25',
    pillActive: 'bg-amber-500/25 text-amber-100 border-amber-400/50',
  },
  orange: {
    badge: 'bg-orange-500/20 text-orange-200 border-orange-400/40',
    panel: 'bg-orange-950/25 border-orange-500/25',
    pillActive: 'bg-orange-500/25 text-orange-100 border-orange-400/50',
  },
  rose: {
    badge: 'bg-rose-500/20 text-rose-200 border-rose-400/40',
    panel: 'bg-rose-950/25 border-rose-500/30',
    pillActive: 'bg-rose-500/25 text-rose-100 border-rose-400/50',
  },
  red: {
    badge: 'bg-red-600/25 text-red-200 border-red-500/50',
    panel: 'bg-red-950/35 border-red-500/40',
    pillActive: 'bg-red-500/25 text-red-100 border-red-400/50',
  },
};

type BracketFilter = 'all' | 'b1' | 'b2' | 'b3' | 'b4plus';

export const DeckCombosTab: React.FC<DeckCombosTabProps> = ({ deck, onScanUpdate }) => {
  const collection = useVaultStore((s) => s.collection);
  const wishlists = useVaultStore((s) => s.meta.wishlists);
  const priceSettings = useVaultStore((s) => s.meta.priceSettings);
  const addCardToDeck = useVaultStore((s) => s.addCardToDeck);
  const addWishlistItem = useVaultStore((s) => s.addWishlistItem);
  const addToast = useVaultStore((s) => s.addToast);

  const [scan, setScan] = useState<DeckComboScanResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [viewFilter, setViewFilter] = useState<'all' | '2card' | '3plus' | 'ownedMissing'>('all');
  const [bracketFilter, setBracketFilter] = useState<BracketFilter>('all');
  const [addingCardName, setAddingCardName] = useState<string | null>(null);
  const scanReqIdRef = useRef(0);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const ownedNames = useMemo(() => {
    const set = new Set<string>();
    for (const c of collection) {
      set.add(normalizeCardName(c.name));
      const front = getFrontFaceLookupKey(c.name);
      if (front && front !== normalizeCardName(c.name)) {
        set.add(front);
      }
    }
    return set;
  }, [collection]);

  const isOwnedInVault = (cardName: string): boolean => {
    if (ownedNames.has(normalizeCardName(cardName))) return true;
    if (cardName.includes('//')) {
      return ownedNames.has(normalizeCardName(cardName.split('//')[0]));
    }
    return false;
  };

  const runScan = async (force = false) => {
    const reqId = ++scanReqIdRef.current;
    setLoading(true);
    setError(null);
    try {
      const res = await findDeckCombosSpellbook(deck, force);
      if (!mountedRef.current || reqId !== scanReqIdRef.current) return;
      setScan(res);
      onScanUpdate?.(res);
    } catch (err) {
      if (!mountedRef.current || reqId !== scanReqIdRef.current) return;
      setError((err as Error).message || 'Impossibile interrogare Commander Spellbook.');
    } finally {
      if (mountedRef.current && reqId === scanReqIdRef.current) {
        setLoading(false);
      }
    }
  };

  const deckSig = useMemo(() => getDeckComboSignature(deck), [deck]);

  useEffect(() => {
    setScan(null);
    const timer = window.setTimeout(() => {
      void runScan(false);
    }, 180);
    return () => {
      window.clearTimeout(timer);
      scanReqIdRef.current++;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [deckSig]);

  const filterList = (list: DetectedDeckCombo[], isAlmost: boolean) =>
    list.filter((c) => {
      const totalPieces = c.cards.length + (c.requiresCount ?? 0);
      if (viewFilter === '2card' && totalPieces !== 2) return false;
      if (viewFilter === '3plus' && totalPieces < 3) return false;
      if (viewFilter === 'ownedMissing') {
        if (!isAlmost) return false;
        if (!c.missingCards.some((m) => isOwnedInVault(m))) return false;
      }

      const bInfo = c.bracketInfo || getComboBracketInfo(c.bracketTag, totalPieces);
      if (bracketFilter === 'b1') return bInfo.allowedBrackets.includes(1);
      if (bracketFilter === 'b2') return bInfo.allowedBrackets.includes(2);
      if (bracketFilter === 'b3') return bInfo.allowedBrackets.includes(3);
      if (bracketFilter === 'b4plus') return bInfo.minBracket === 4 || bInfo.code === 'B';
      return true;
    });

  const includedVisible = useMemo(
    () => filterList(scan?.included || [], false),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [scan, viewFilter, bracketFilter, ownedNames]
  );
  const almostVisible = useMemo(
    () => filterList(scan?.almostIncluded || [], true),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [scan, viewFilter, bracketFilter, ownedNames]
  );

  const highestIncludedBracket = useMemo(() => {
    const list = scan?.included || [];
    if (list.length === 0) return null;
    if (
      list.some(
        (c) =>
          (c.bracketInfo || getComboBracketInfo(c.bracketTag, c.cards.length + (c.requiresCount ?? 0)))
            .code === 'B'
      )
    ) {
      return getComboBracketInfo('B');
    }
    let highest: ComboBracketInfo | null = null;
    for (const c of list) {
      const info =
        c.bracketInfo || getComboBracketInfo(c.bracketTag, c.cards.length + (c.requiresCount ?? 0));
      if (!highest || (info.minBracket ?? 0) > (highest.minBracket ?? 0)) {
        highest = info;
      }
    }
    return highest;
  }, [scan]);

  const handleQuickAddMissing = async (cardName: string, dest: 'deck' | 'wishlist') => {
    if (addingCardName) return;
    setAddingCardName(`${dest}:${cardName}`);
    try {
      const lookup = await resolveScryfallEntriesBatch([{ name: cardName }]);
      const sc = findResolvedCard({ name: cardName }, lookup);
      if (dest === 'deck') {
        const liveDeck = useVaultStore.getState().decks.find((d) => d.id === deck.id) || deck;
        const activeZoneCards = [
          ...(liveDeck.commander ? [liveDeck.commander] : []),
          ...(liveDeck.partnerCommander ? [liveDeck.partnerCommander] : []),
          ...liveDeck.mainboard,
          ...liveDeck.sideboard,
        ];
        const countExistingAcrossActiveZones = (name: string, layout?: string): number => {
          const targetNorm = normalizeCardName(name);
          const targetFront = getFrontFaceLookupKey(name, layout);
          return activeZoneCards
            .filter((c) => {
              const cn = normalizeCardName(c.name);
              const cf = getFrontFaceLookupKey(c.name, c.layout);
              return cn === targetNorm || (Boolean(targetFront) && cf === targetFront);
            })
            .reduce((sum, c) => sum + Math.max(1, Math.round(Number(c.qty) || 1)), 0);
        };
        if (sc) {
          const payload = scryfallToDeckCard(sc, 1, priceSettings);
          const issues = getCardLegalityIssues({ ...payload, id: 'check' }, liveDeck);
          if (issues.banned || issues.notLegal || issues.colorViolation) {
            const why = issues.banned
              ? `bandita in ${liveDeck.format}`
              : issues.notLegal
              ? `non legale in ${liveDeck.format}`
              : 'fuori identità colore del mazzo';
            addToast(`"${payload.name}" non aggiunta: ${why}.`, 'warning');
            return;
          }
          const existingQty = countExistingAcrossActiveZones(payload.name, payload.layout);
          const maxCopies = getMaxAllowedCopiesForCard(payload, liveDeck.format);
          if (Number.isFinite(maxCopies) && existingQty >= maxCopies) {
            addToast(
              `"${payload.name}" è già al limite di copie (${existingQty}/${maxCopies}) nel mazzo.`,
              'warning'
            );
            return;
          }
          await addCardToDeck(liveDeck.id, payload, 'mainboard');
        } else {
          const existingQty = countExistingAcrossActiveZones(cardName);
          const maxCopies = getMaxAllowedCopiesForCard({ name: cardName }, liveDeck.format);
          if (Number.isFinite(maxCopies) && existingQty >= maxCopies) {
            addToast(
              `"${cardName}" è già al limite di copie (${existingQty}/${maxCopies}) nel mazzo.`,
              'warning'
            );
            return;
          }
          await addCardToDeck(liveDeck.id, { name: cardName, qty: 1 }, 'mainboard');
        }
        addToast(`"${cardName}" aggiunta al mazzo! Riscansione combo...`, 'success');
      } else {
        const wlId = wishlists[0]?.id || 'wish_main';
        if (sc) {
          await addWishlistItem(scryfallToWishlistBase(sc, wlId, 1, priceSettings));
        } else {
          await addWishlistItem({
            name: cardName,
            qty: 1,
            priceEur: 0,
            wishlistId: wlId,
            priority: 'alta',
          });
        }
        addToast(`"${cardName}" aggiunta alla Wishlist!`, 'success');
      }
    } catch (err) {
      addToast((err as Error).message || `Errore aggiunta "${cardName}".`, 'error');
    } finally {
      if (mountedRef.current) setAddingCardName(null);
    }
  };

  const renderComboCard = (combo: DetectedDeckCombo, isAlmost: boolean) => {
    const bInfo =
      combo.bracketInfo ||
      getComboBracketInfo(combo.bracketTag, combo.cards.length + (combo.requiresCount ?? 0));
    const toneStyle = BRACKET_TONE_CLASSES[bInfo.tone];
    const safeComboUrl = sanitizeExternalUrl(combo.url);

    return (
      <div
        key={combo.id}
        className={`vault-panel rounded-2xl p-4 space-y-3 border ${
          isAlmost ? 'border-amber-500/25' : 'border-emerald-500/35'
        }`}
      >
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="space-y-1 min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <span
                className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${
                  isAlmost
                    ? 'bg-amber-500/20 text-amber-200 border border-amber-500/40'
                    : 'bg-emerald-500/20 text-emerald-200 border border-emerald-500/40'
                }`}
              >
                {isAlmost
                  ? '⚡ Manca 1 carta'
                  : combo.requiresCount
                  ? `✅ Completa (${combo.cards.length} + ${combo.requiresCount} ${combo.requiresCount === 1 ? 'generica' : 'generiche'})`
                  : `✅ Completa (${combo.cards.length} carte)`}
              </span>
              <span
                title={bInfo.description}
                className={`px-2 py-0.5 rounded-full text-[10px] font-bold border inline-flex items-center gap-1 ${toneStyle.badge}`}
              >
                {bInfo.code === 'B' ? <Ban className="w-3 h-3" /> : <Shield className="w-3 h-3" />}
                {bInfo.badgeLabel}
              </span>
              <ColorIdentityPips colors={combo.identity} size="xs" />
              {combo.manaNeeded && <ManaCost cost={combo.manaNeeded} size="xs" />}
              {typeof combo.popularity === 'number' && combo.popularity > 0 && (
                <span className="text-[10px] text-slate-400">
                  in {combo.popularity.toLocaleString('it-IT')} mazzi
                </span>
              )}
            </div>
            <h4 className="font-display text-sm font-bold text-white">
              {combo.cards.map((c) => c.name).join(' + ')}
            </h4>
          </div>

          {safeComboUrl && (
            <a
              href={safeComboUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="px-2.5 py-1 mobile-tablet:py-2 rounded-lg bg-purple-500/15 hover:bg-purple-500/25 border border-purple-400/30 text-purple-200 text-[11px] font-semibold flex items-center gap-1 shrink-0"
            >
              Spellbook <ExternalLink className="w-3 h-3" />
            </a>
          )}
        </div>

        {/* EDHREC / Commander Spellbook Bracket Eligibility Bar */}
        <div className={`rounded-xl px-3 py-2 border flex flex-wrap items-center justify-between gap-2 text-[11px] ${toneStyle.panel}`}>
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="font-semibold text-slate-200">
              {bInfo.code === 'B' ? 'Stato formato:' : 'Permessa nei Bracket:'}
            </span>
            {([1, 2, 3, 4, 5] as const).map((bNum) => {
              const allowed = bInfo.allowedBrackets.includes(bNum);
              return (
                <span
                  key={bNum}
                  title={`${BRACKET_NAMES[bNum]} — ${allowed ? 'Permessa' : 'Non consigliata / Vietata'}`}
                  className={`px-1.5 py-0.5 rounded-md text-[10px] font-bold border ${
                    allowed
                      ? toneStyle.pillActive
                      : 'bg-slate-900/70 text-slate-500 border-slate-800 line-through opacity-60'
                  }`}
                >
                  B{bNum}
                </span>
              );
            })}
          </div>
          <span className="text-[10px] text-slate-300 leading-snug">
            {bInfo.description}
          </span>
        </div>

        {/* Cards strip */}
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
          {combo.cards.map((cc, cIdx) => {
            const ownedInVault = isOwnedInVault(cc.name);
            const isAddingDeck = addingCardName === `deck:${cc.name}`;
            const isAddingWish = addingCardName === `wishlist:${cc.name}`;
            return (
              <div
                key={`${cc.name}-${cIdx}`}
                className={`rounded-xl p-2 border flex flex-col gap-1.5 ${
                  cc.inDeck
                    ? 'bg-slate-900/80 border-slate-800'
                    : 'bg-amber-950/25 border-amber-500/40'
                }`}
              >
                <div className="relative">
                  <img
                    src={sanitizeExternalUrl(cc.image) || getFallbackCardSvg(cc.name)}
                    alt={cc.name}
                    onError={(e) => handleCardImgError(e, cc.name)}
                    loading="lazy"
                    className={`w-full aspect-[5/7] object-cover rounded-lg ${
                      !cc.inDeck ? 'opacity-85' : ''
                    }`}
                  />
                  <span
                    className={`absolute top-1 right-1 px-1.5 py-0.5 rounded text-[9px] font-bold shadow ${
                      cc.inDeck
                        ? 'bg-emerald-600/90 text-white'
                        : ownedInVault
                        ? 'bg-indigo-600/95 text-white'
                        : 'bg-amber-600/95 text-white'
                    }`}
                  >
                    {cc.inDeck ? 'Nel Mazzo' : ownedInVault ? '✓ Nel Vault!' : 'Manca'}
                  </span>
                </div>
                <div className="text-[11px] font-semibold text-slate-100 truncate" title={cc.name}>
                  {cc.quantity && cc.quantity > 1 ? `${cc.quantity}x ` : ''}
                  {cc.name}
                </div>
                {!cc.inDeck && (
                  <div className="grid grid-cols-2 gap-1 pt-0.5">
                    <button
                      type="button"
                      disabled={Boolean(addingCardName)}
                      onClick={() => handleQuickAddMissing(cc.name, 'deck')}
                      className="py-1 mobile-tablet:py-2 rounded-lg bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 text-white text-[10px] font-semibold flex items-center justify-center gap-0.5 cursor-pointer"
                    >
                      {isAddingDeck ? <Loader2 className="w-3 h-3 animate-spin" /> : <Plus className="w-3 h-3" />}
                      Mazzo
                    </button>
                    <button
                      type="button"
                      disabled={Boolean(addingCardName)}
                      onClick={() => handleQuickAddMissing(cc.name, 'wishlist')}
                      className="py-1 mobile-tablet:py-2 rounded-lg bg-amber-500/20 hover:bg-amber-500/35 disabled:opacity-50 text-amber-200 text-[10px] font-semibold flex items-center justify-center gap-0.5 cursor-pointer"
                    >
                      {isAddingWish ? <Loader2 className="w-3 h-3 animate-spin" /> : <Star className="w-3 h-3" />}
                      Wish
                    </button>
                  </div>
                )}
              </div>
            );
          })}
        </div>

        {/* Results badges */}
        <div className="flex flex-wrap gap-1.5">
          {combo.results.map((r, idx) => (
            <span
              key={`${r}-${idx}`}
              className="px-2.5 py-0.5 rounded-full bg-purple-500/15 border border-purple-400/30 text-purple-200 text-[11px]"
            >
              ⚡ {r}
            </span>
          ))}
        </div>

        {combo.prerequisites && (
          <div className="text-[11px] text-slate-400">
            <strong className="text-slate-300">Prerequisiti:</strong> {combo.prerequisites}
          </div>
        )}

        {combo.steps && (
          <details className="text-xs">
            <summary className="cursor-pointer text-indigo-300 hover:text-indigo-200 font-semibold select-none mobile-tablet:py-2">
              Mostra passaggi passo-passo
            </summary>
            <div className="mt-2 p-3 rounded-xl bg-slate-900/85 border border-slate-800 text-slate-300 whitespace-pre-line leading-relaxed">
              {combo.steps}
            </div>
          </details>
        )}
      </div>
    );
  };

  return (
    <div className="space-y-5">
      {/* Header Controls */}
      <div className="vault-panel rounded-2xl p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="font-display text-lg sm:text-xl font-bold text-white flex items-center gap-2">
              <InfinityIcon className="w-5 h-5 text-purple-400" /> Rilevatore Combo Live (Commander Spellbook)
            </h2>
            <p className="text-xs text-slate-400">
              Scansiona l&apos;intera lista su Commander Spellbook per scoprire tutte le combo complete (anche 3-4 carte) e quelle a cui manca solo 1 carta.
            </p>
          </div>
          <button
            type="button"
            disabled={loading}
            onClick={() => runScan(true)}
            className="px-3.5 py-2 rounded-xl bg-purple-600 hover:bg-purple-500 disabled:opacity-50 text-white text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
          >
            {loading ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <RefreshCw className="w-3.5 h-3.5" />}
            {loading ? 'Scansione in corso...' : 'Riscansiona Mazzo'}
          </button>
        </div>

        {/* Summary Counters + Filter Pills */}
        <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-slate-800 text-xs">
          <div className="flex flex-wrap items-center gap-2.5">
            <span className="px-3 py-1 rounded-full bg-emerald-500/15 border border-emerald-500/35 text-emerald-200 font-bold flex items-center gap-1.5">
              <CheckCircle2 className="w-3.5 h-3.5" /> Complete: {scan?.included.length ?? 0}
            </span>
            <span className="px-3 py-1 rounded-full bg-amber-500/15 border border-amber-500/35 text-amber-200 font-bold flex items-center gap-1.5">
              <Sparkles className="w-3.5 h-3.5" /> Quasi Complete (-1 carta): {scan?.almostIncluded.length ?? 0}
            </span>
            {highestIncludedBracket && (
              <span
                title={highestIncludedBracket.description}
                className={`px-3 py-1 rounded-full border font-bold flex items-center gap-1.5 ${
                  BRACKET_TONE_CLASSES[highestIncludedBracket.tone].badge
                }`}
              >
                {highestIncludedBracket.code === 'B' ? (
                  <Ban className="w-3.5 h-3.5" />
                ) : (
                  <Shield className="w-3.5 h-3.5" />
                )}
                {highestIncludedBracket.code === 'B'
                  ? 'Combo bannata nel mazzo'
                  : `Bracket combo mazzo: ${highestIncludedBracket.allowedLabel}`}
              </span>
            )}
          </div>

          <div className="flex flex-wrap gap-1.5 phone:w-full av-scroll-tabs">
            {(
              [
                ['all', 'Tutte'],
                ['2card', 'Solo 2 Carte'],
                ['3plus', '3+ Carte'],
                ['ownedMissing', '✓ Pezzo mancante già nel Vault'],
              ] as const
            ).map(([id, label]) => (
              <button
                key={id}
                type="button"
                onClick={() => setViewFilter(id)}
                className={`px-2.5 py-1 mobile-tablet:py-2 rounded-lg border font-semibold cursor-pointer ${
                  viewFilter === id
                    ? 'bg-purple-600/30 border-purple-400 text-purple-100'
                    : 'bg-slate-900 border-slate-800 text-slate-400 hover:text-white'
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        {/* Bracket Filter Pills + EDHREC / Spellbook Legend */}
        <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-800/70 text-[11px]">
          <div className="flex flex-wrap items-center gap-1.5 phone:w-full av-scroll-tabs">
            <span className="text-slate-400 font-semibold flex items-center gap-1 mr-1">
              <Shield className="w-3.5 h-3.5 text-indigo-400" /> Filtra per Bracket:
            </span>
            {(
              [
                ['all', 'Tutti'],
                ['b1', 'Permesse in B1'],
                ['b2', 'Permesse in B2'],
                ['b3', 'Permesse in B3'],
                ['b4plus', 'Solo B4–5 (2-Carte / High-Power+)'],
              ] as const
            ).map(([id, label]) => (
              <button
                key={id}
                type="button"
                onClick={() => setBracketFilter(id)}
                className={`px-2.5 py-1 mobile-tablet:py-2 rounded-lg border font-semibold cursor-pointer ${
                  bracketFilter === id
                    ? 'bg-indigo-600/30 border-indigo-400 text-indigo-100'
                    : 'bg-slate-900 border-slate-800 text-slate-400 hover:text-white'
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          <details className="text-[11px] text-slate-400">
            <summary className="cursor-pointer text-indigo-300 hover:text-indigo-200 font-semibold select-none mobile-tablet:py-2">
              Legenda Bracket EDHREC / Spellbook
            </summary>
            <div className="mt-2 p-3 rounded-xl bg-slate-900/90 border border-slate-800 space-y-1 text-slate-300">
              <div><strong className="text-sky-300">B1–5 · Exhibition:</strong> sinergie lente / 3+ carte o interazioni casual, giocabili in qualsiasi Bracket.</div>
              <div><strong className="text-emerald-300">B2–5 · Battlecruiser / Oddball:</strong> loop multi-carta adatti da Bracket 2 (Battlecruiser) in su (0 combo a 2 carte).</div>
              <div><strong className="text-amber-300">B3–5 · Clash / Spicy:</strong> combo da 3+ carte o con Game Changers non-Fast-Mana (da Bracket 3 Clash in su; nessuna combo a 2 carte).</div>
              <div><strong className="text-rose-300">B4–5 · High-Power / Unlimited:</strong> tutte le combo a 2 carte (regole WotC 14 Dic 2026), combo veloci (Ruthless), catene di turni extra o Mass Land Denial (solo High-Power &amp; Unlimited).</div>
              <div><strong className="text-red-300">Bannata:</strong> include almeno una carta bannata in Commander.</div>
            </div>
          </details>
        </div>
      </div>

      {scan?.notice && (
        <div className="p-4 rounded-2xl bg-amber-500/10 border border-amber-500/35 text-xs text-amber-100 flex flex-wrap items-start justify-between gap-3">
          <div className="flex items-start gap-2 max-w-2xl leading-relaxed">
            <AlertTriangle className="w-4 h-4 shrink-0 text-amber-400 mt-0.5" />
            <div>
              <div className="font-bold text-amber-200 mb-0.5">
                {scan.corsBlocked
                  ? 'Scansione Live bloccata da CORS — attivo motore locale'
                  : 'Commander Spellbook temporaneamente non raggiungibile — attivo motore locale'}
              </div>
              <p className="text-amber-100/90">{scan.notice}</p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => {
              window.open('https://commanderspellbook.com/find-my-combos/', '_blank', 'noopener,noreferrer');
              navigator.clipboard
                ?.writeText(exportDeckToTxt(deck))
                .then(() => {
                  addToast('Lista copiata! Incollala su Commander Spellbook Find My Combos.', 'info');
                })
                .catch(() => {
                  addToast('Apro Commander Spellbook (copia la lista dal tab Esporta se gli appunti sono bloccati).', 'warning');
                });
            }}
            className="px-3 py-1.5 rounded-xl bg-amber-500/20 hover:bg-amber-500/30 border border-amber-400/40 text-amber-100 font-semibold inline-flex items-center gap-1.5 shrink-0 cursor-pointer"
          >
            <Copy className="w-3.5 h-3.5" /> Copia Lista &amp; Apri Spellbook
            <ExternalLink className="w-3 h-3" />
          </button>
        </div>
      )}

      {error && (
        <div className="p-4 rounded-2xl bg-rose-500/10 border border-rose-500/30 text-xs text-rose-200 flex items-center gap-2">
          <AlertTriangle className="w-4 h-4 shrink-0" />
          {error}
        </div>
      )}

      {loading && !scan ? (
        <div className="vault-panel rounded-2xl p-12 flex flex-col items-center justify-center gap-2 text-xs text-slate-400">
          <Loader2 className="w-6 h-6 animate-spin text-purple-400" />
          Interrogazione database Commander Spellbook (35.000+ combo)...
        </div>
      ) : (
        <div className="space-y-6">
          {/* Included (Complete) Combos */}
          <section className="space-y-3">
            <h3 className="font-display text-base font-bold text-emerald-300">
              ✅ Combo Complete nel tuo Mazzo ({includedVisible.length})
            </h3>
            {includedVisible.length > 0 ? (
              <div className="space-y-3">
                {includedVisible.map((c) => renderComboCard(c, false))}
              </div>
            ) : (
              <div className="vault-panel rounded-2xl p-6 text-center text-xs text-slate-400">
                Nessuna combo completa rilevata in questo mazzo con i filtri attuali.
              </div>
            )}
          </section>

          {/* Almost Included (1 card away) */}
          <section className="space-y-3">
            <h3 className="font-display text-base font-bold text-amber-300">
              ⚡ Combo Quasi Complete — Manca solo 1 Carta ({almostVisible.length})
            </h3>
            {almostVisible.length > 0 ? (
              <div className="space-y-3">
                {almostVisible.map((c) => renderComboCard(c, true))}
              </div>
            ) : (
              <div className="vault-panel rounded-2xl p-6 text-center text-xs text-slate-400">
                Nessuna combo a 1 carta dal completamento trovata per questa lista.
              </div>
            )}
          </section>
        </div>
      )}
    </div>
  );
};

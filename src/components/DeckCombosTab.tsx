import React, { useEffect, useMemo, useState } from 'react';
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
} from 'lucide-react';
import type { DeckRecord } from '../types/mtg';
import {
  findDeckCombosSpellbook,
  getDeckComboSignature,
  type DeckComboScanResult,
  type DetectedDeckCombo,
} from '../lib/spellbookCombos';
import { exportDeckToTxt } from '../lib/parsers';
import {
  getFallbackCardSvg,
  handleCardImgError,
  normalizeCardName,
} from '../lib/mtgUtils';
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
}

export const DeckCombosTab: React.FC<DeckCombosTabProps> = ({ deck }) => {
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
  const [addingCardName, setAddingCardName] = useState<string | null>(null);

  const ownedNames = useMemo(
    () => new Set(collection.map((c) => normalizeCardName(c.name))),
    [collection]
  );

  const runScan = async (force = false) => {
    setLoading(true);
    setError(null);
    try {
      const res = await findDeckCombosSpellbook(deck, force);
      setScan(res);
    } catch (err) {
      setError((err as Error).message || 'Impossibile interrogare Commander Spellbook.');
    } finally {
      setLoading(false);
    }
  };

  const deckSig = useMemo(() => getDeckComboSignature(deck), [deck]);

  useEffect(() => {
    runScan(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [deckSig]);

  const filterList = (list: DetectedDeckCombo[], isAlmost: boolean) =>
    list.filter((c) => {
      if (viewFilter === '2card') return c.cards.length === 2;
      if (viewFilter === '3plus') return c.cards.length >= 3;
      if (viewFilter === 'ownedMissing') {
        if (!isAlmost) return true;
        return c.missingCards.some((m) => ownedNames.has(normalizeCardName(m)));
      }
      return true;
    });

  const includedVisible = useMemo(
    () => filterList(scan?.included || [], false),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [scan, viewFilter, ownedNames]
  );
  const almostVisible = useMemo(
    () => filterList(scan?.almostIncluded || [], true),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [scan, viewFilter, ownedNames]
  );

  const handleQuickAddMissing = async (cardName: string, dest: 'deck' | 'wishlist') => {
    setAddingCardName(`${dest}:${cardName}`);
    try {
      const lookup = await resolveScryfallEntriesBatch([{ name: cardName }]);
      const sc = findResolvedCard({ name: cardName }, lookup);
      if (dest === 'deck') {
        if (sc) {
          await addCardToDeck(deck.id, scryfallToDeckCard(sc, 1, priceSettings), 'mainboard');
        } else {
          await addCardToDeck(deck.id, { name: cardName, qty: 1 }, 'mainboard');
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
    } finally {
      setAddingCardName(null);
    }
  };

  const renderComboCard = (combo: DetectedDeckCombo, isAlmost: boolean) => (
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
              {isAlmost ? '⚡ Manca 1 carta' : `✅ Completa (${combo.cards.length} carte)`}
            </span>
            <ColorIdentityPips colors={combo.identity} size="xs" />
            {combo.manaNeeded && <ManaCost cost={combo.manaNeeded} size="xs" />}
            {combo.popularity && (
              <span className="text-[10px] text-slate-400">
                in {combo.popularity.toLocaleString('it-IT')} mazzi
              </span>
            )}
          </div>
          <h4 className="font-display text-sm font-bold text-white">
            {combo.cards.map((c) => c.name).join(' + ')}
          </h4>
        </div>

        <a
          href={combo.url}
          target="_blank"
          rel="noreferrer"
          className="px-2.5 py-1 rounded-lg bg-purple-500/15 hover:bg-purple-500/25 border border-purple-400/30 text-purple-200 text-[11px] font-semibold flex items-center gap-1 shrink-0"
        >
          Spellbook <ExternalLink className="w-3 h-3" />
        </a>
      </div>

      {/* Cards strip */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
        {combo.cards.map((cc) => {
          const ownedInVault = ownedNames.has(normalizeCardName(cc.name));
          const isAddingDeck = addingCardName === `deck:${cc.name}`;
          const isAddingWish = addingCardName === `wishlist:${cc.name}`;
          return (
            <div
              key={cc.name}
              className={`rounded-xl p-2 border flex flex-col gap-1.5 ${
                cc.inDeck
                  ? 'bg-slate-900/80 border-slate-800'
                  : 'bg-amber-950/25 border-amber-500/40'
              }`}
            >
              <div className="relative">
                <img
                  src={cc.image || getFallbackCardSvg(cc.name)}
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
                {cc.name}
              </div>
              {!cc.inDeck && (
                <div className="grid grid-cols-2 gap-1 pt-0.5">
                  <button
                    type="button"
                    disabled={isAddingDeck}
                    onClick={() => handleQuickAddMissing(cc.name, 'deck')}
                    className="py-1 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-[10px] font-semibold flex items-center justify-center gap-0.5 cursor-pointer"
                  >
                    {isAddingDeck ? <Loader2 className="w-3 h-3 animate-spin" /> : <Plus className="w-3 h-3" />}
                    Mazzo
                  </button>
                  <button
                    type="button"
                    disabled={isAddingWish}
                    onClick={() => handleQuickAddMissing(cc.name, 'wishlist')}
                    className="py-1 rounded-lg bg-amber-500/20 hover:bg-amber-500/35 text-amber-200 text-[10px] font-semibold flex items-center justify-center gap-0.5 cursor-pointer"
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
        {combo.results.map((r) => (
          <span
            key={r}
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
          <summary className="cursor-pointer text-indigo-300 hover:text-indigo-200 font-semibold select-none">
            Mostra passaggi passo-passo
          </summary>
          <div className="mt-2 p-3 rounded-xl bg-slate-900/85 border border-slate-800 text-slate-300 whitespace-pre-line leading-relaxed">
            {combo.steps}
          </div>
        </details>
      )}
    </div>
  );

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
          <div className="flex items-center gap-3">
            <span className="px-3 py-1 rounded-full bg-emerald-500/15 border border-emerald-500/35 text-emerald-200 font-bold flex items-center gap-1.5">
              <CheckCircle2 className="w-3.5 h-3.5" /> Complete: {scan?.included.length ?? 0}
            </span>
            <span className="px-3 py-1 rounded-full bg-amber-500/15 border border-amber-500/35 text-amber-200 font-bold flex items-center gap-1.5">
              <Sparkles className="w-3.5 h-3.5" /> Quasi Complete (-1 carta): {scan?.almostIncluded.length ?? 0}
            </span>
          </div>

          <div className="flex flex-wrap gap-1.5">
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
                className={`px-2.5 py-1 rounded-lg border font-semibold cursor-pointer ${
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
            onClick={async () => {
              await navigator.clipboard.writeText(exportDeckToTxt(deck)).catch(() => {});
              addToast('Lista copiata! Incollala su Commander Spellbook Find My Combos.', 'info');
              window.open('https://commanderspellbook.com/find-my-combos/', '_blank', 'noopener,noreferrer');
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

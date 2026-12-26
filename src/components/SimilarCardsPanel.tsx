import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  ArrowRightLeft,
  Check,
  Loader2,
  PackageCheck,
  Plus,
  RefreshCw,
  RotateCw,
  Sparkles,
} from 'lucide-react';
import type { DeckCard, DeckRecord, DeckZone } from '../types/mtg';
import { useVaultStore } from '../store/useVaultStore';
import { extractDeckSynergyProfile } from '../lib/deckSynergy';
import {
  extractCardEffectProfile,
  fetchSimilarCardsForDeckCard,
  findVaultSimilarCards,
  hasSimilarCardsCache,
  type SimilarCardSuggestion,
} from '../lib/similarCards';
import {
  formatEur,
  getCardImageUrl,
  handleCardImgError,
  normalizeCardName,
  sanitizeScryfallImageUrl,
} from '../lib/mtgUtils';
import { isAbortError } from '../lib/scryfall';
import { ManaCost, OracleText } from './ManaSymbol';

interface SimilarCardsPanelProps {
  deck: DeckRecord;
  sourceCard: DeckCard;
  sourceZone: DeckZone;
  waitingForOracle?: boolean;
  disabled?: boolean;
  onAddCard: (item: SimilarCardSuggestion) => Promise<boolean>;
  onSwapCard: (item: SimilarCardSuggestion) => Promise<void>;
}

const ZONE_LABELS_IT: Record<DeckZone, string> = {
  mainboard: 'Mainboard',
  sideboard: 'Sideboard',
  maybeboard: 'Maybeboard',
};

export const SimilarCardsPanel: React.FC<SimilarCardsPanelProps> = ({
  deck,
  sourceCard,
  sourceZone,
  waitingForOracle = false,
  disabled = false,
  onAddCard,
  onSwapCard,
}) => {
  const collection = useVaultStore((s) => s.collection);
  const priceSettings = useVaultStore((s) => s.meta.priceSettings);

  const [items, setItems] = useState<SimilarCardSuggestion[]>([]);
  const [loading, setLoading] = useState(false);
  const [fetchError, setFetchError] = useState(false);
  const [retryToken, setRetryToken] = useState(0);
  const [vaultOnly, setVaultOnly] = useState(false);
  const [selected, setSelected] = useState<SimilarCardSuggestion | null>(null);
  const [selectedFlipped, setSelectedFlipped] = useState(false);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [addedNormNames, setAddedNormNames] = useState<Set<string>>(() => new Set());
  const lastSourceKeyRef = useRef<string>('');

  const sourceProfile = useMemo(
    () => extractCardEffectProfile(sourceCard),
    [
      sourceCard.name,
      sourceCard.typeLine,
      sourceCard.oracleText,
      sourceCard.manaCost,
      sourceCard.cmc,
      sourceCard.layout,
    ]
  );

  const synergyProfile = useMemo(() => extractDeckSynergyProfile(deck), [deck]);

  // Reset inline preview & filters when switching to a different inspected card
  useEffect(() => {
    setSelected(null);
    setSelectedFlipped(false);
    setVaultOnly(false);
    setAddedNormNames(new Set());
    setFetchError(false);
  }, [sourceCard.id, sourceCard.name]);

  // Instant Vault matches + debounced, abortable Scryfall effect search (0ms when cached)
  useEffect(() => {
    const sourceKey = `${sourceCard.id}::${sourceCard.name}`;
    const switchedCard = lastSourceKeyRef.current !== sourceKey;
    lastSourceKeyRef.current = sourceKey;

    const isCached = hasSimilarCardsCache(sourceCard, deck, sourceProfile);

    // Seed instant Vault matches only when switching cards (avoids flashing Vault-only items on in-place +Add updates)
    if (switchedCard && !isCached) {
      const instantVault = findVaultSimilarCards(sourceCard, deck, collection, {
        limit: 10,
        synergyProfile,
        sourceProfile,
      });
      setItems(instantVault);
    }

    // If oracleText is missing and parent is still hydrating printings, wait before querying Scryfall
    if (waitingForOracle && !(sourceCard.oracleText || '').trim()) {
      setLoading(true);
      return;
    }

    let alive = true;
    const controller = new AbortController();
    if (!isCached) setLoading(true);
    setFetchError(false);

    const runFetch = () => {
      fetchSimilarCardsForDeckCard(sourceCard, deck, collection, {
        priceSettings,
        limit: 12,
        signal: controller.signal,
        synergyProfile,
        sourceProfile,
      })
        .then((merged) => {
          if (!alive) return;
          setItems(merged);
        })
        .catch((err) => {
          if (!alive || isAbortError(err)) return;
          setFetchError(true);
        })
        .finally(() => {
          if (alive) setLoading(false);
        });
    };

    const timer = isCached ? null : window.setTimeout(runFetch, 180);
    if (isCached) runFetch();

    return () => {
      alive = false;
      if (timer !== null) window.clearTimeout(timer);
      controller.abort();
    };
  }, [
    sourceCard.id,
    sourceCard.name,
    sourceCard.oracleText,
    sourceCard.typeLine,
    deck,
    collection,
    priceSettings,
    waitingForOracle,
    retryToken,
    sourceProfile,
    synergyProfile,
  ]);

  const ownedCount = useMemo(
    () => items.filter((item) => item.ownedQty > 0).length,
    [items]
  );

  const visibleItems = useMemo(
    () => (vaultOnly ? items.filter((item) => item.ownedQty > 0) : items),
    [items, vaultOnly]
  );

  const handleQuickAdd = async (item: SimilarCardSuggestion) => {
    if (disabled || busyKey) return;
    setBusyKey(`add:${item.id}`);
    try {
      const ok = await onAddCard(item);
      if (ok) {
        setAddedNormNames((prev) => {
          const next = new Set(prev);
          next.add(normalizeCardName(item.name));
          return next;
        });
      }
    } finally {
      setBusyKey(null);
    }
  };

  const handleSwap = async (item: SimilarCardSuggestion) => {
    if (disabled || busyKey) return;
    setBusyKey(`swap:${item.id}`);
    try {
      await onSwapCard(item);
    } finally {
      setBusyKey(null);
    }
  };

  const selectedBackUrl = selected ? sanitizeScryfallImageUrl(selected.imageBack) : undefined;
  const selectedImgUrl = selected
    ? selectedFlipped && selectedBackUrl
      ? selectedBackUrl
      : getCardImageUrl(selected.deckCardPayload)
    : '';
  const selectedIsAdded = selected ? addedNormNames.has(normalizeCardName(selected.name)) : false;

  return (
    <div
      aria-busy={loading}
      className="w-full rounded-xl bg-slate-900/90 border border-slate-800 p-2.5 flex flex-col gap-2 min-w-0"
    >
      {/* Panel Header */}
      <div className="flex items-center justify-between gap-1.5 min-w-0">
        <h4
          className="text-[11px] font-bold uppercase tracking-wide text-indigo-300 flex items-center gap-1.5 min-w-0"
        >
          <Sparkles className="w-3.5 h-3.5 shrink-0 text-indigo-400" aria-hidden="true" />
          <span className="truncate">Carte Simili</span>
          {loading && (
            <Loader2
              className="w-3 h-3 animate-spin text-indigo-400 shrink-0"
              aria-hidden="true"
            />
          )}
        </h4>

        {selected ? (
          <button
            type="button"
            disabled={Boolean(busyKey)}
            onClick={() => {
              setSelected(null);
              setSelectedFlipped(false);
            }}
            className="px-2 py-0.5 min-h-[24px] rounded-lg bg-slate-800 hover:bg-slate-700 text-[10px] font-semibold text-slate-200 inline-flex items-center gap-1 cursor-pointer shrink-0 disabled:opacity-40"
          >
            <ArrowLeft className="w-3 h-3" aria-hidden="true" /> Lista
          </button>
        ) : (
          ownedCount > 0 && (
            <button
              type="button"
              aria-pressed={vaultOnly}
              onClick={() => setVaultOnly((v) => !v)}
              className={`px-2 py-0.5 min-h-[24px] rounded-lg border text-[10px] font-semibold transition cursor-pointer shrink-0 ${
                vaultOnly
                  ? 'bg-emerald-500/20 border-emerald-400/45 text-emerald-200'
                  : 'bg-slate-950/75 border-slate-700/80 text-slate-400 hover:text-slate-200'
              }`}
              title="Mostra solo carte simili già presenti nel tuo Vault"
            >
              Vault ({ownedCount})
            </button>
          )
        )}
      </div>

      {/* Detected effect pills (list mode) */}
      {!selected && sourceProfile.summaryLabels.length > 0 && (
        <div
          className="flex flex-wrap gap-1"
          title="Effetti rilevati dalla carta selezionata"
        >
          {sourceProfile.summaryLabels.slice(0, 2).map((lbl) => (
            <span
              key={lbl}
              className="px-1.5 py-0.5 rounded-md bg-indigo-500/15 border border-indigo-400/25 text-[10px] text-indigo-200 truncate max-w-full"
            >
              {lbl}
            </span>
          ))}
        </div>
      )}

      {/* Selected Similar Card Inline Detail & Compare View */}
      {selected ? (
        <div className="space-y-2 min-w-0">
          <div className="flex items-start gap-2 min-w-0">
            <div className="flex flex-col items-center gap-1 shrink-0">
              <img
                key={selectedImgUrl}
                src={selectedImgUrl}
                alt={selected.name}
                decoding="async"
                onError={(e) =>
                  handleCardImgError(e, selected.name, selected.deckCardPayload.scryfallId)
                }
                className="w-16 aspect-[5/7] object-cover rounded-lg shadow-lg bg-slate-950"
              />
              {selectedBackUrl && (
                <button
                  type="button"
                  onClick={() => setSelectedFlipped((f) => !f)}
                  className="px-1.5 py-0.5 min-h-[24px] rounded bg-slate-800 hover:bg-slate-700 text-[9px] text-slate-200 inline-flex items-center gap-0.5 cursor-pointer"
                >
                  <RotateCw className="w-2.5 h-2.5" aria-hidden="true" /> Gira
                </button>
              )}
            </div>

            <div className="min-w-0 flex-1 space-y-1">
              <div className="font-semibold text-[11px] text-white leading-tight break-words">
                {selected.name}
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                <ManaCost cost={selected.manaCost} size="xs" />
                <span className="text-[10px] font-mono font-bold text-emerald-300">
                  {formatEur(selected.priceEur)}
                </span>
              </div>
              {selected.typeLine && (
                <div className="text-[10px] text-slate-400 leading-snug line-clamp-2">
                  {selected.typeLine}
                </div>
              )}
              <div className="flex flex-wrap items-center gap-1 pt-0.5">
                {selected.ownedQty > 0 ? (
                  <span className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded bg-emerald-500/15 border border-emerald-500/30 text-[9px] font-semibold text-emerald-200">
                    <PackageCheck className="w-2.5 h-2.5" aria-hidden="true" /> Vault {selected.ownedQty}x
                  </span>
                ) : (
                  <span className="text-[9px] text-slate-500">Non in Vault</span>
                )}
              </div>
            </div>
          </div>

          {selected.matchedEffects.length > 0 && (
            <div className="flex flex-wrap gap-1">
              {selected.matchedEffects.map((tag) => (
                <span
                  key={tag}
                  className="px-1.5 py-0.5 rounded bg-indigo-500/15 border border-indigo-400/25 text-[9px] font-medium text-indigo-200"
                >
                  {tag}
                </span>
              ))}
            </div>
          )}

          {selected.oracleText && (
            <div className="p-2 rounded-lg bg-slate-950/85 border border-slate-800 text-[11px] text-slate-300 max-h-[104px] overflow-y-auto overscroll-contain [scrollbar-gutter:stable] av-untrap-scroll">
              <OracleText text={selected.oracleText} size="xs" />
            </div>
          )}

          <div className="grid grid-cols-2 gap-1.5 pt-0.5">
            <button
              type="button"
              disabled={disabled || Boolean(busyKey)}
              onClick={() => handleSwap(selected)}
              aria-label={`Sostituisci ${sourceCard.name} con ${selected.name}`}
              title={`Sostituisci ${sourceCard.name} in ${ZONE_LABELS_IT[sourceZone]}`}
              className="py-1.5 px-2 min-h-[30px] mobile-tablet:min-h-[36px] rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-[10px] font-semibold inline-flex items-center justify-center gap-1 cursor-pointer disabled:opacity-40 transition"
            >
              {busyKey === `swap:${selected.id}` ? (
                <Loader2 className="w-3 h-3 animate-spin" aria-hidden="true" />
              ) : (
                <ArrowRightLeft className="w-3 h-3 shrink-0" aria-hidden="true" />
              )}
              <span>Sostituisci</span>
            </button>
            <button
              type="button"
              disabled={disabled || Boolean(busyKey)}
              onClick={() => handleQuickAdd(selected)}
              aria-label={`${selectedIsAdded ? 'Aggiunta' : 'Aggiungi'} ${selected.name} in ${ZONE_LABELS_IT[sourceZone]}`}
              title={`Aggiungi 1x in ${ZONE_LABELS_IT[sourceZone]}`}
              className="py-1.5 px-2 min-h-[30px] mobile-tablet:min-h-[36px] rounded-lg bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-500/35 text-emerald-200 text-[10px] font-semibold inline-flex items-center justify-center gap-1 cursor-pointer disabled:opacity-40 transition"
            >
              {busyKey === `add:${selected.id}` ? (
                <Loader2 className="w-3 h-3 animate-spin" aria-hidden="true" />
              ) : selectedIsAdded ? (
                <Check className="w-3 h-3 shrink-0" aria-hidden="true" />
              ) : (
                <Plus className="w-3 h-3 shrink-0" aria-hidden="true" />
              )}
              <span>{selectedIsAdded ? 'Aggiunta' : 'Aggiungi'}</span>
            </button>
          </div>
        </div>
      ) : loading && visibleItems.length === 0 ? (
        /* Initial skeleton state */
        <div className="space-y-1.5 py-0.5" aria-hidden="true">
          {[0, 1, 2, 3].map((idx) => (
            <div
              key={idx}
              className="flex items-center gap-2 p-1 rounded-lg bg-slate-950/60 border border-slate-800/70 animate-pulse"
            >
              <div className="w-8 h-11 rounded bg-slate-800 shrink-0" />
              <div className="flex-1 space-y-1.5">
                <div className="h-2.5 w-3/4 rounded bg-slate-800" />
                <div className="h-2 w-1/2 rounded bg-slate-800/80" />
              </div>
            </div>
          ))}
        </div>
      ) : visibleItems.length === 0 ? (
        <div className="py-4 px-2 text-center space-y-2 text-[11px] text-slate-400">
          <p>
            {fetchError
              ? 'Scryfall non raggiungibile al momento.'
              : vaultOnly
              ? 'Nessuna carta simile trovata nel Vault.'
              : 'Nessuna alternativa affine trovata per questo formato.'}
          </p>
          {fetchError && (
            <button
              type="button"
              onClick={() => setRetryToken((t) => t + 1)}
              className="px-2.5 py-1 min-h-[26px] rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 text-[10px] font-semibold inline-flex items-center gap-1 cursor-pointer"
            >
              <RefreshCw className="w-3 h-3" aria-hidden="true" /> Riprova
            </button>
          )}
        </div>
      ) : (
        /* Scrollable Similar Cards List */
        <ul
          role="list"
          className="space-y-1 max-h-[215px] md:max-h-[265px] overflow-y-auto overscroll-contain [scrollbar-gutter:stable] av-untrap-scroll pr-0.5"
        >
          {visibleItems.map((item) => {
            const isAdded = addedNormNames.has(normalizeCardName(item.name));
            const isAddingThis = busyKey === `add:${item.id}`;
            return (
              <li
                key={item.id}
                className="flex items-center gap-1 rounded-lg bg-slate-950/65 hover:bg-slate-800/70 border border-slate-800/80 hover:border-indigo-500/40 p-1 transition"
              >
                <button
                  type="button"
                  onClick={() => {
                    setSelected(item);
                    setSelectedFlipped(false);
                  }}
                  aria-label={`Dettagli carta simile ${item.name}`}
                  className="flex items-center gap-2 min-w-0 flex-1 text-left rounded-md cursor-pointer focus-visible:outline-2 focus-visible:outline-indigo-400"
                >
                  <img
                    src={getCardImageUrl(item.deckCardPayload)}
                    alt=""
                    loading="lazy"
                    decoding="async"
                    onError={(e) =>
                      handleCardImgError(e, item.name, item.deckCardPayload.scryfallId)
                    }
                    className="w-8 h-11 aspect-[5/7] rounded object-cover bg-slate-950 shrink-0 shadow"
                  />
                  <div className="min-w-0 flex-1 space-y-0.5">
                    <div
                      className="text-[11px] font-semibold text-slate-100 truncate leading-tight"
                      title={item.name}
                    >
                      {item.name}
                    </div>
                    <div className="flex items-center gap-1.5 min-w-0">
                      <ManaCost cost={item.manaCost} size="xs" />
                      <span className="text-[10px] font-mono text-emerald-300 shrink-0">
                        {formatEur(item.priceEur)}
                      </span>
                      {item.ownedQty > 0 && (
                        <span
                          className="px-1 py-px rounded bg-emerald-500/15 text-emerald-300 text-[9px] font-bold shrink-0"
                          title={`Posseduta nel Vault (${item.ownedQty}x)`}
                        >
                          ✓{item.ownedQty}x
                        </span>
                      )}
                    </div>
                    {item.matchedEffects[0] && (
                      <div className="text-[9.5px] text-indigo-300/90 truncate leading-tight">
                        {item.matchedEffects[0]}
                      </div>
                    )}
                  </div>
                </button>

                <button
                  type="button"
                  disabled={disabled || Boolean(busyKey)}
                  onClick={() => handleQuickAdd(item)}
                  aria-label={`Aggiungi ${item.name} in ${ZONE_LABELS_IT[sourceZone]}`}
                  title={
                    isAdded
                      ? `Aggiunta in ${ZONE_LABELS_IT[sourceZone]}`
                      : `Aggiungi 1x in ${ZONE_LABELS_IT[sourceZone]}`
                  }
                  className={`shrink-0 min-w-[26px] min-h-[26px] mobile-tablet:min-w-[34px] mobile-tablet:min-h-[34px] rounded-lg border flex items-center justify-center transition cursor-pointer disabled:opacity-40 ${
                    isAdded
                      ? 'bg-emerald-500/20 border-emerald-400/45 text-emerald-200'
                      : 'bg-slate-900 hover:bg-indigo-600/35 border-slate-700 hover:border-indigo-400/50 text-slate-300 hover:text-white'
                  }`}
                >
                  {isAddingThis ? (
                    <Loader2 className="w-3 h-3 animate-spin" aria-hidden="true" />
                  ) : isAdded ? (
                    <Check className="w-3 h-3" aria-hidden="true" />
                  ) : (
                    <Plus className="w-3 h-3" aria-hidden="true" />
                  )}
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
};

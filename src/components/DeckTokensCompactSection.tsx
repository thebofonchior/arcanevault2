import React, { useEffect, useMemo, useState } from 'react';
import { Loader2, Sparkles } from 'lucide-react';
import type { DeckRecord } from '../types/mtg';
import {
  filterTokensByZones,
  getCachedDeckTokens,
  getDeckTokensSignature,
  resolveDeckTokens,
  type DeckTokenEntry,
  type DeckTokensScanResult,
} from '../lib/deckTokens';
import { isAbortError } from '../lib/scryfall';
import { getFallbackCardSvg, handleCardImgError, sanitizeScryfallImageUrl } from '../lib/mtgUtils';
import { DeckTokenDetailDialog } from './DeckTokenDetailDialog';

interface DeckTokensCompactSectionProps {
  deck: DeckRecord;
  /** Render inside a darker nested modal (e.g. FriendDeckPreviewModal) */
  nested?: boolean;
}

/**
 * Self-contained read-only section displaying all tokens, emblems & markers produced by a deck.
 * Used on PublicDeckSharePage and FriendDeckPreviewModal so shared/friend decks also surface tokens.
 */
export const DeckTokensCompactSection: React.FC<DeckTokensCompactSectionProps> = ({
  deck,
  nested = false,
}) => {
  const deckSig = useMemo(() => getDeckTokensSignature(deck), [deck]);
  const [scan, setScan] = useState<DeckTokensScanResult | null>(() => getCachedDeckTokens(deck));
  const [loading, setLoading] = useState(false);
  const [selectedToken, setSelectedToken] = useState<DeckTokenEntry | null>(null);

  useEffect(() => {
    const cached = getCachedDeckTokens(deck);
    if (cached) {
      setScan(cached);
      setLoading(false);
      return;
    }
    let alive = true;
    const controller = new AbortController();
    setLoading(true);
    resolveDeckTokens(deck, { signal: controller.signal })
      .then((res) => {
        if (alive) setScan(res);
      })
      .catch((err) => {
        if (!alive || isAbortError(err)) return;
        setScan(null);
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
      controller.abort();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [deckSig]);

  // Public / friend deck views only show Commander + Mainboard + Sideboard (never private maybeboard)
  const activeTokens = useMemo(
    () =>
      filterTokensByZones(scan?.tokens || [], {
        includeSideboard: true,
        includeMaybeboard: false,
      }),
    [scan]
  );

  if (!loading && activeTokens.length === 0) {
    return null;
  }

  return (
    <section
      className={
        nested
          ? 'rounded-xl bg-slate-900/75 border border-slate-800 p-3.5 space-y-2.5'
          : 'vault-panel rounded-2xl p-4 sm:p-5 space-y-3 border-amber-500/20'
      }
    >
      <div className="flex items-center justify-between gap-2 pb-1.5 border-b border-slate-800">
        <h2 className="font-display text-sm font-bold text-amber-300 flex items-center gap-1.5">
          <Sparkles className="w-4 h-4 shrink-0" aria-hidden="true" />
          Token &amp; Emblemi Prodotti
          {activeTokens.length > 0 && (
            <span className="px-1.5 py-0.5 rounded-full bg-amber-500/20 text-amber-200 text-[10px] font-mono">
              {activeTokens.length}
            </span>
          )}
        </h2>
        {loading && (
          <span className="inline-flex items-center gap-1.5 text-[11px] text-slate-400">
            <Loader2 className="w-3.5 h-3.5 animate-spin text-amber-400" aria-hidden="true" />
            Rilevamento...
          </span>
        )}
      </div>

      {activeTokens.length > 0 && (
        <div className="grid grid-cols-3 sm:grid-cols-4 md:grid-cols-6 gap-2.5">
          {activeTokens.map((tok) => {
            const safeImg = sanitizeScryfallImageUrl(tok.image) || getFallbackCardSvg(tok.name);
            return (
              <button
                key={tok.key}
                type="button"
                onClick={() => setSelectedToken(tok)}
                className="group text-left rounded-xl p-1.5 bg-slate-950/75 hover:bg-indigo-500/15 border border-slate-800 hover:border-amber-400/50 transition cursor-pointer flex flex-col gap-1"
              >
                <div className="relative w-full aspect-[5/7] rounded-lg overflow-hidden bg-slate-900">
                  <img
                    width={160}
                    height={224}
                    src={safeImg}
                    alt={tok.name}
                    loading="lazy"
                    decoding="async"
                    referrerPolicy="no-referrer"
                    onError={(e) => handleCardImgError(e, tok.name, tok.scryfallId)}
                    className="w-full h-full object-cover group-hover:scale-[1.03] transition duration-150"
                  />
                  {tok.power && tok.toughness && (
                    <span className="absolute bottom-1 right-1 px-1 py-0.5 rounded bg-black/85 border border-slate-600 text-white font-mono text-[9px] font-extrabold leading-none pointer-events-none">
                      {tok.power}/{tok.toughness}
                    </span>
                  )}
                </div>
                <div className="text-[11px] font-semibold text-white truncate px-0.5">{tok.name}</div>
                <div className="text-[9px] text-slate-400 truncate px-0.5">
                  {tok.producers.length === 1
                    ? tok.producers[0].name
                    : `${tok.producers.length} carte`}
                </div>
              </button>
            );
          })}
        </div>
      )}

      <DeckTokenDetailDialog
        token={selectedToken}
        onClose={() => setSelectedToken(null)}
      />
    </section>
  );
};

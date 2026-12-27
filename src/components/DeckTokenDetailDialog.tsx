import React, { useEffect, useId, useRef, useState } from 'react';
import {
  CheckCircle2,
  ExternalLink,
  Layers,
  Loader2,
  RotateCw,
  ShoppingBag,
  Sparkles,
  Star,
  X,
} from 'lucide-react';
import type { DeckTokenEntry, DeckTokenProducer } from '../lib/deckTokens';
import {
  formatEur,
  getCardImageUrl,
  getFallbackCardSvg,
  handleCardImgError,
  sanitizeScryfallImageUrl,
} from '../lib/mtgUtils';
import { ColorIdentityPips, OracleText } from './ManaSymbol';

interface DeckTokenDetailDialogProps {
  token: DeckTokenEntry | null;
  ownedQty?: number;
  onClose: () => void;
  onJumpToProducer?: (producer: DeckTokenProducer) => void;
  onAddToWishlist?: (token: DeckTokenEntry, variantScryfallId: string) => Promise<void> | void;
}

const ZONE_BADGE: Record<
  DeckTokenProducer['zone'],
  { label: string; className: string }
> = {
  commander: {
    label: 'Comandante',
    className: 'bg-amber-500/20 border-amber-400/40 text-amber-200',
  },
  mainboard: {
    label: 'Mainboard',
    className: 'bg-indigo-500/20 border-indigo-400/35 text-indigo-200',
  },
  sideboard: {
    label: 'Sideboard',
    className: 'bg-sky-500/20 border-sky-400/35 text-sky-200',
  },
  maybeboard: {
    label: 'Maybeboard',
    className: 'bg-slate-700/60 border-slate-600/60 text-slate-300',
  },
};

const CATEGORY_LABELS: Record<DeckTokenEntry['category'], string> = {
  creature: 'Pedina Creatura',
  noncreature: 'Pedina',
  emblem_marker: 'Emblema / Marcatore',
};

export const DeckTokenDetailDialog: React.FC<DeckTokenDetailDialogProps> = ({
  token,
  ownedQty = 0,
  onClose,
  onJumpToProducer,
  onAddToWishlist,
}) => {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const titleId = useId();
  const [flipped, setFlipped] = useState(false);
  const [selectedVariantIdx, setSelectedVariantIdx] = useState(0);
  const [addingWishlist, setAddingWishlist] = useState(false);

  // Sync native <dialog> modal state via showModal() / close()
  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (token) {
      setFlipped(false);
      setSelectedVariantIdx(0);
      setAddingWishlist(false);
      if (!dialog.open) {
        dialog.showModal();
      }
    } else if (dialog.open) {
      dialog.close();
    }
  }, [token]);

  // Light-dismiss fallback for browsers without native <dialog closedby="any"> support (e.g., Safari)
  useEffect(() => {
    const dialog = dialogRef.current;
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
    const onPointerDown = (e: PointerEvent) => {
      pressedOutside = isOutside(e);
    };
    const onPointerUp = (e: PointerEvent) => {
      if (pressedOutside && isOutside(e) && dialog.open) {
        dialog.close();
      }
      pressedOutside = false;
    };
    dialog.addEventListener('pointerdown', onPointerDown);
    dialog.addEventListener('pointerup', onPointerUp);
    return () => {
      dialog.removeEventListener('pointerdown', onPointerDown);
      dialog.removeEventListener('pointerup', onPointerUp);
    };
  }, []);

  const activeVariant =
    token && token.variants.length > 0
      ? token.variants[Math.min(selectedVariantIdx, token.variants.length - 1)]
      : null;

  const frontImage =
    sanitizeScryfallImageUrl(activeVariant?.image) ||
    sanitizeScryfallImageUrl(token?.image) ||
    (token ? getFallbackCardSvg(token.name) : '');
  const backImage =
    sanitizeScryfallImageUrl(activeVariant?.imageBack) ||
    sanitizeScryfallImageUrl(token?.imageBack);
  const canFlip = Boolean(backImage);

  const displaySetCode = activeVariant?.setCode || token?.setCode;
  const displaySetName = activeVariant?.setName || token?.setName;
  const displayArtist = activeVariant?.artist || token?.artist;
  const displayPriceEur = activeVariant?.priceEur ?? token?.priceEur;
  const displayCardmarketUrl = activeVariant?.cardmarketUrl || token?.cardmarketUrl;
  const displayScryfallUri = activeVariant?.scryfallUri || token?.scryfallUri;
  const displayScryfallId = activeVariant?.scryfallId || token?.scryfallId || '';

  return (
    <dialog
      ref={dialogRef}
      {...({ closedby: 'any' } as Record<string, string>)}
      aria-labelledby={titleId}
      onPointerDown={(e) => e.stopPropagation()}
      onPointerUp={(e) => e.stopPropagation()}
      onClick={(e) => e.stopPropagation()}
      onClose={(e) => {
        e.stopPropagation();
        if (dialogRef.current) {
          dialogRef.current.returnValue = '';
        }
        onClose();
      }}
      className="vault-modal bg-[#0d1019] border border-slate-700/90 text-slate-100 shadow-2xl"
    >
      {token && (
        <div className="flex flex-col max-h-[92dvh] overflow-hidden">
          {/* Header */}
          <div className="px-5 py-4 border-b border-slate-800 bg-slate-950/75 flex items-start justify-between gap-3 shrink-0">
            <div className="min-w-0 space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <span className="px-2 py-0.5 rounded-full bg-indigo-500/20 border border-indigo-400/35 text-indigo-200 text-[10px] font-bold uppercase tracking-wide">
                  {CATEGORY_LABELS[token.category]}
                </span>
                {token.power && token.toughness && (
                  <span className="px-2 py-0.5 rounded-full bg-slate-800 border border-slate-700 text-white font-mono text-[11px] font-bold">
                    {token.power}/{token.toughness}
                  </span>
                )}
                {token.loyalty && (
                  <span className="px-2 py-0.5 rounded-full bg-purple-500/20 border border-purple-400/35 text-purple-200 font-mono text-[11px] font-bold">
                    Fedeltà {token.loyalty}
                  </span>
                )}
                {token.colors.length > 0 && <ColorIdentityPips colors={token.colors} size="xs" />}
                {ownedQty > 0 && (
                  <span className="px-2 py-0.5 rounded-full bg-emerald-500/20 border border-emerald-400/40 text-emerald-200 text-[10px] font-bold inline-flex items-center gap-1">
                    <CheckCircle2 className="w-3 h-3" aria-hidden="true" /> In Vault ({ownedQty}x)
                  </span>
                )}
              </div>
              <h1 id={titleId} className="font-display text-lg sm:text-xl font-bold text-white truncate">
                {token.name}
              </h1>
              <p className="text-xs text-slate-400">{token.typeLine}</p>
            </div>
            <button
              type="button"
              onClick={() => dialogRef.current?.close()}
              aria-label="Chiudi dettaglio token"
              className="p-2 rounded-xl text-slate-400 hover:text-white hover:bg-white/10 transition cursor-pointer shrink-0 av-modal-close"
            >
              <X className="w-5 h-5" aria-hidden="true" />
            </button>
          </div>

          {/* Body */}
          <div className="overflow-y-auto p-5 grid grid-cols-1 md:grid-cols-[260px_1fr] gap-5">
            {/* Artwork column */}
            <div className="space-y-2.5">
              <div className="relative max-w-[260px] mx-auto">
                <img
                  key={`${displayScryfallId}-${flipped && canFlip ? 'b' : 'f'}`}
                  width={260}
                  height={364}
                  src={flipped && backImage ? backImage : frontImage}
                  alt={token.name}
                  decoding="async"
                  referrerPolicy="no-referrer"
                  onError={(e) => handleCardImgError(e, token.name, displayScryfallId)}
                  className="w-full aspect-[5/7] object-cover rounded-xl shadow-2xl border border-slate-700/80 bg-slate-950"
                />
              </div>

              {canFlip && (
                <button
                  type="button"
                  onClick={() => setFlipped((f) => !f)}
                  className="w-full max-w-[260px] mx-auto py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-100 text-xs font-semibold flex items-center justify-center gap-1.5 cursor-pointer"
                >
                  <RotateCw className="w-3.5 h-3.5" aria-hidden="true" />
                  {flipped ? 'Mostra Fronte' : 'Gira Retro'}
                </button>
              )}

              {token.variants.length > 1 && (
                <div className="max-w-[260px] mx-auto space-y-1.5">
                  <div className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
                    Artwork presenti nel mazzo ({token.variants.length})
                  </div>
                  <div className="flex flex-wrap gap-1">
                    {token.variants.map((v, idx) => (
                      <button
                        key={v.scryfallId}
                        type="button"
                        onClick={() => {
                          setSelectedVariantIdx(idx);
                          setFlipped(false);
                        }}
                        className={`px-2 py-1 rounded-lg text-[10px] font-mono font-bold border transition cursor-pointer ${
                          idx === selectedVariantIdx
                            ? 'bg-indigo-600/35 border-indigo-400 text-white'
                            : 'bg-slate-900 border-slate-700 text-slate-300 hover:border-slate-500'
                        }`}
                      >
                        {v.setCode || `#${idx + 1}`}
                        {v.collectorNumber ? ` · ${v.collectorNumber}` : ''}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              <div className="max-w-[260px] mx-auto text-[11px] text-slate-400 space-y-0.5 pt-1">
                {displaySetName && (
                  <div className="truncate">
                    Set: <span className="text-slate-200">{displaySetName}</span>
                    {displaySetCode ? ` (${displaySetCode})` : ''}
                  </div>
                )}
                {displayArtist && (
                  <div className="truncate">
                    Illustrazione: <span className="text-slate-300">{displayArtist}</span>
                  </div>
                )}
                {typeof displayPriceEur === 'number' && displayPriceEur > 0 && (
                  <div>
                    Prezzo stimato:{' '}
                    <strong className="text-emerald-300">{formatEur(displayPriceEur)}</strong>
                  </div>
                )}
              </div>
            </div>

            {/* Info & Producers column */}
            <div className="space-y-4 min-w-0 text-xs">
              {token.oracleText && (
                <div className="space-y-1.5">
                  <h2 className="text-[11px] font-bold uppercase tracking-wider text-slate-400">
                    Testo Regole
                  </h2>
                  <div className="p-3.5 rounded-xl bg-slate-900/90 border border-slate-800 text-slate-200 leading-relaxed whitespace-pre-line">
                    <OracleText text={token.oracleText} size="sm" />
                  </div>
                </div>
              )}

              <div className="space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <h2 className="text-[11px] font-bold uppercase tracking-wider text-indigo-300 flex items-center gap-1.5">
                    <Sparkles className="w-3.5 h-3.5" aria-hidden="true" />
                    Prodotto da {token.producers.length}{' '}
                    {token.producers.length === 1 ? 'carta' : 'carte'} del mazzo
                  </h2>
                </div>
                <div className="space-y-1.5 max-h-64 overflow-y-auto pr-1">
                  {token.producers.map((prod) => {
                    const zb = ZONE_BADGE[prod.zone];
                    return (
                      <div
                        key={`${prod.zone}_${prod.cardId}`}
                        className="p-2 rounded-xl bg-slate-900/80 border border-slate-800 flex items-center justify-between gap-2.5"
                      >
                        <div className="flex items-center gap-2.5 min-w-0">
                          <img
                            width={32}
                            height={44}
                            src={getCardImageUrl(prod, 'thumb')}
                            alt={prod.name}
                            loading="lazy"
                            decoding="async"
                            referrerPolicy="no-referrer"
                            onError={(e) => handleCardImgError(e, prod.name, prod.scryfallId)}
                            className="w-8 h-11 rounded object-cover shrink-0 bg-slate-950 border border-slate-700/70"
                          />
                          <div className="min-w-0">
                            <div className="font-semibold text-white truncate">
                              {prod.qty > 1 ? `${prod.qty}× ` : ''}
                              {prod.name}
                            </div>
                            <span
                              className={`inline-block mt-0.5 px-1.5 py-0.5 rounded border text-[9px] font-semibold ${zb.className}`}
                            >
                              {zb.label}
                            </span>
                          </div>
                        </div>

                        {onJumpToProducer && (
                          <button
                            type="button"
                            onClick={() => {
                              dialogRef.current?.close();
                              onJumpToProducer(prod);
                            }}
                            className="px-2.5 py-1.5 rounded-lg bg-indigo-600/20 hover:bg-indigo-600/35 border border-indigo-400/35 text-indigo-200 text-[11px] font-semibold inline-flex items-center gap-1 shrink-0 cursor-pointer"
                          >
                            <Layers className="w-3 h-3" aria-hidden="true" /> Vai alla carta
                          </button>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>

              {/* Action links */}
              <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-slate-800">
                {onAddToWishlist && (
                  <button
                    type="button"
                    disabled={addingWishlist}
                    onClick={async () => {
                      if (addingWishlist) return;
                      setAddingWishlist(true);
                      try {
                        await onAddToWishlist(token, displayScryfallId);
                      } finally {
                        setAddingWishlist(false);
                      }
                    }}
                    className="px-3.5 py-2 rounded-xl bg-amber-500/20 hover:bg-amber-500/30 disabled:opacity-50 border border-amber-400/40 text-amber-200 font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    {addingWishlist ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
                    ) : (
                      <Star className="w-3.5 h-3.5" aria-hidden="true" />
                    )}
                    + Aggiungi a Wishlist
                  </button>
                )}
                {displayCardmarketUrl && (
                  <a
                    href={displayCardmarketUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="px-3 py-2 rounded-xl bg-emerald-600/20 hover:bg-emerald-600/30 border border-emerald-500/35 text-emerald-200 font-semibold inline-flex items-center gap-1.5"
                  >
                    <ShoppingBag className="w-3.5 h-3.5" aria-hidden="true" /> Cardmarket{' '}
                    <ExternalLink className="w-3 h-3" aria-hidden="true" />
                  </a>
                )}
                {displayScryfallUri && (
                  <a
                    href={displayScryfallUri}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="px-3 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 font-semibold inline-flex items-center gap-1.5"
                  >
                    Scryfall <ExternalLink className="w-3 h-3" aria-hidden="true" />
                  </a>
                )}
              </div>
            </div>
          </div>
        </div>
      )}
    </dialog>
  );
};

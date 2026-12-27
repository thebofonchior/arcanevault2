import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  Check,
  Copy,
  Crown,
  ExternalLink,
  Layers,
  Loader2,
  RotateCw,
  Scale,
  Trophy,
  X,
} from 'lucide-react';
import {
  computeDeckPlayabilityReport,
  evaluateCommanderBracket,
  fetchOfficialGameChangers,
} from '../lib/analytics';
import {
  formatEur,
  generateId,
  getCardImageUrl,
  getFallbackCardSvg,
  getPrimaryCardTypeLabel,
  handleCardImgError,
  sanitizeCardmarketUrl,
  sanitizeEdhrecUrl,
  sanitizeScryfallImageUrl,
} from '../lib/mtgUtils';
import { exportDeckToTxt } from '../lib/parsers';
import { useVaultStore } from '../store/useVaultStore';
import { ColorIdentityPips, ManaCost, OracleText } from './ManaSymbol';
import { DeckTokensCompactSection } from './DeckTokensCompactSection';
import type { DeckCard } from '../types/mtg';
import type { FriendFullDeckShare } from '../types/friends';

interface FriendDeckPreviewModalProps {
  open: boolean;
  loading: boolean;
  deckShare: FriendFullDeckShare | null;
  onClose: () => void;
  onCompare: (deckShare: FriendFullDeckShare) => void;
}

export const FriendDeckPreviewModal: React.FC<FriendDeckPreviewModalProps> = ({
  open,
  loading,
  deckShare,
  onClose,
  onCompare,
}) => {
  const createDeck = useVaultStore((s) => s.createDeck);
  const addToast = useVaultStore((s) => s.addToast);

  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const titleId = useId();
  const [gcSet, setGcSet] = useState<Set<string> | undefined>(undefined);
  const [cloning, setCloning] = useState(false);
  const [clonedDeckId, setClonedDeckId] = useState<string | null>(null);
  const [copiedTxt, setCopiedTxt] = useState(false);
  const [previewCard, setPreviewCard] = useState<DeckCard | null>(null);
  const [previewFlipped, setPreviewFlipped] = useState(false);
  const copyTimerRef = useRef<number | null>(null);
  const pointerDownOutsideRef = useRef(false);

  const isPointerOutsideDialog = (e: React.PointerEvent<HTMLDialogElement>): boolean => {
    const dialog = dialogRef.current;
    if (!dialog) return false;
    const rect = dialog.getBoundingClientRect();
    return (
      e.clientX < rect.left ||
      e.clientX > rect.right ||
      e.clientY < rect.top ||
      e.clientY > rect.bottom
    );
  };

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
        copyTimerRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    if (!open || gcSet) return;
    let alive = true;
    fetchOfficialGameChangers()
      .then((s) => {
        if (alive) setGcSet(s);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [open, gcSet]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open) {
      setClonedDeckId(null);
      setCopiedTxt(false);
      setPreviewCard(null);
      setPreviewFlipped(false);
      if (!dialog.open) {
        dialog.showModal();
      }
    } else if (dialog.open) {
      dialog.close();
    }
  }, [open]);

  const deck = deckShare?.deck || null;
  const report = useMemo(() => (deck ? computeDeckPlayabilityReport(deck) : null), [deck]);
  const bracket = useMemo(() => (deck ? evaluateCommanderBracket(deck, gcSet) : null), [deck, gcSet]);

  const grouped = useMemo(() => {
    const map = new Map<string, DeckCard[]>();
    if (!deck) return map;
    for (const c of deck.mainboard || []) {
      const group = getPrimaryCardTypeLabel(c.typeLine);
      if (!map.has(group)) map.set(group, []);
      map.get(group)!.push(c);
    }
    for (const list of map.values()) {
      list.sort((a, b) => (a.cmc || 0) - (b.cmc || 0) || a.name.localeCompare(b.name));
    }
    return map;
  }, [deck]);

  const totalPrice = useMemo(() => {
    if (!deck) return 0;
    return (
      (deck.commander?.priceEur || 0) +
      (deck.partnerCommander?.priceEur || 0) +
      [...(deck.mainboard || []), ...(deck.sideboard || [])].reduce(
        (s, c) => s + (c.priceEur || 0) * (c.qty || 1),
        0
      )
    );
  }, [deck]);

  const handleClone = async () => {
    if (!deckShare || !deck || cloning) return;
    setCloning(true);
    try {
      const sanitizeCloned = (c: DeckCard, isCmd = false): DeckCard => {
        const copy = structuredClone(c);
        return {
          ...copy,
          id: generateId(isCmd ? 'cmd' : 'dc'),
          qty: isCmd ? 1 : Math.max(1, Math.min(999, Math.round(Number(copy.qty) || 1))),
          image: sanitizeScryfallImageUrl(copy.image),
          imageBack: sanitizeScryfallImageUrl(copy.imageBack),
          cardmarketUrl: sanitizeCardmarketUrl(copy.cardmarketUrl),
          edhrecUrl: sanitizeEdhrecUrl(copy.edhrecUrl),
          isCommander: isCmd || undefined,
        };
      };
      const baseName = `${deck.name} (di ${deckShare.ownerName})`.slice(0, 145);
      const created = await createDeck({
        name: baseName,
        format: deck.format,
        description: deck.description || '',
        coverImage: sanitizeScryfallImageUrl(deck.coverImage),
        colorIdentity: deck.colorIdentity,
        commander: deck.commander ? sanitizeCloned(deck.commander, true) : null,
        partnerCommander: deck.partnerCommander ? sanitizeCloned(deck.partnerCommander, true) : null,
        mainboard: (deck.mainboard || []).map((c) => sanitizeCloned(c)),
        sideboard: (deck.sideboard || []).map((c) => sanitizeCloned(c)),
        maybeboard: [],
        customGroups: Array.isArray(deck.customGroups) ? structuredClone(deck.customGroups) : [],
        versions: [],
        isPublic: false,
        shareWithFriends: false,
      });
      setClonedDeckId(created.id);
      addToast(`Mazzo "${created.name}" clonato nel tuo Vault!`, 'success');
    } catch {
      addToast('Impossibile clonare il mazzo. Riprova.', 'error');
    } finally {
      setCloning(false);
    }
  };

  const handleCopyTxt = async () => {
    if (!deck) return;
    try {
      await navigator.clipboard.writeText(exportDeckToTxt(deck));
      setCopiedTxt(true);
      addToast('Lista carte copiata negli appunti!', 'success');
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = window.setTimeout(() => {
        copyTimerRef.current = null;
        setCopiedTxt(false);
      }, 2000);
    } catch {
      addToast('Impossibile copiare automaticamente.', 'warning');
    }
  };

  const commanders = deck
    ? [...(deck.commander ? [deck.commander] : []), ...(deck.partnerCommander ? [deck.partnerCommander] : [])]
    : [];
  const mainCount = (deck?.mainboard || []).reduce((s, c) => s + (c.qty || 1), 0) + commanders.length;
  const sideCount = (deck?.sideboard || []).reduce((s, c) => s + (c.qty || 1), 0);

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby={titleId}
      onCancel={(e) => {
        if (cloning) {
          e.preventDefault();
        }
      }}
      onClose={(e) => {
        if (e.target !== dialogRef.current) return;
        if (open && !cloning) onClose();
      }}
      onPointerDown={(e) => {
        pointerDownOutsideRef.current = !cloning && isPointerOutsideDialog(e);
      }}
      onPointerUp={(e) => {
        if (!cloning && pointerDownOutsideRef.current && isPointerOutsideDialog(e)) {
          dialogRef.current?.close();
        }
        pointerDownOutsideRef.current = false;
      }}
      className="av-native-modal m-auto w-[min(96vw,64rem)] max-h-[90dvh] rounded-2xl bg-[#0d1019] border border-slate-700/90 text-slate-100 p-0 shadow-2xl overflow-hidden backdrop:bg-black/80 backdrop:backdrop-blur-sm"
    >
      <div className="flex flex-col max-h-[90dvh]">
        {/* Header */}
        <div className="px-5 py-4 border-b border-slate-800 flex items-start justify-between gap-3 shrink-0 bg-slate-950/70">
          <div className="min-w-0 space-y-1">
            <h2 id={titleId} className="font-display text-lg sm:text-xl font-bold text-white truncate">
              {loading ? 'Caricamento mazzo...' : deck?.name || 'Mazzo non disponibile'}
            </h2>
            {deckShare && deck && (
              <div className="flex flex-wrap items-center gap-2 text-xs text-slate-400">
                <span>
                  di <strong className="text-indigo-300">{deckShare.ownerName}</strong>
                </span>
                <span className="px-2 py-0.5 rounded-md bg-slate-800 border border-slate-700 text-[11px] font-semibold text-indigo-200">
                  {deck.format}
                </span>
                {bracket && deck.format === 'Commander' && (
                  <span
                    className="px-2 py-0.5 rounded-md bg-black/60 border text-[11px] font-bold inline-flex items-center gap-1"
                    style={{ borderColor: bracket.accentColor, color: bracket.accentColor }}
                  >
                    <Trophy className="w-3 h-3" aria-hidden="true" /> {bracket.isIllegal ? 'Non Legale' : `Bracket ${bracket.bracket}`}
                  </span>
                )}
                {deck.colorIdentity && deck.colorIdentity.length > 0 && (
                  <ColorIdentityPips colors={deck.colorIdentity} size="xs" />
                )}
              </div>
            )}
          </div>
          <button
            type="button"
            disabled={cloning}
            onClick={() => {
              if (!cloning) dialogRef.current?.close();
            }}
            aria-label="Chiudi anteprima mazzo"
            className="p-2 rounded-xl text-slate-400 hover:text-white hover:bg-white/10 disabled:opacity-40 transition cursor-pointer shrink-0 av-modal-close"
          >
            <X className="w-5 h-5" aria-hidden="true" />
          </button>
        </div>

        {/* Body */}
        <div className="overflow-y-auto p-4 sm:p-5 space-y-5 flex-1">
          {loading ? (
            <div className="py-16 flex flex-col items-center justify-center gap-2 text-xs text-slate-400">
              <Loader2 className="w-6 h-6 animate-spin text-indigo-400" />
              <span>Caricamento lista carte dell’amico...</span>
            </div>
          ) : !deckShare || !deck || !report ? (
            <div className="py-14 text-center space-y-2">
              <p className="text-sm font-semibold text-white">Lista mazzo non disponibile</p>
              <p className="text-xs text-slate-400">
                L’amico potrebbe aver disattivato la condivisione o rimosso questo mazzo.
              </p>
            </div>
          ) : (
            <>
              {/* Action bar */}
              <div className="flex flex-wrap items-center gap-2">
                {clonedDeckId ? (
                  <Link
                    to={`/decks/${encodeURIComponent(clonedDeckId)}`}
                    onClick={() => dialogRef.current?.close()}
                    className="px-3.5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold inline-flex items-center gap-1.5"
                  >
                    <Check className="w-3.5 h-3.5" aria-hidden="true" /> Apri Mazzo Clonato
                  </Link>
                ) : (
                  <button
                    type="button"
                    disabled={cloning}
                    onClick={handleClone}
                    className="px-3.5 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    {cloning ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
                    ) : (
                      <Layers className="w-3.5 h-3.5" aria-hidden="true" />
                    )}
                    Clona nei miei Mazzi
                  </button>
                )}

                <button
                  type="button"
                  onClick={() => {
                    dialogRef.current?.close();
                    onCompare(deckShare);
                  }}
                  className="px-3.5 py-2 rounded-xl bg-sky-600/20 hover:bg-sky-600/30 border border-sky-500/40 text-sky-200 text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <Scale className="w-3.5 h-3.5" aria-hidden="true" /> Confronta con un mio Mazzo
                </button>

                <button
                  type="button"
                  onClick={handleCopyTxt}
                  className="px-3 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                >
                  {copiedTxt ? (
                    <Check className="w-3.5 h-3.5 text-emerald-400" aria-hidden="true" />
                  ) : (
                    <Copy className="w-3.5 h-3.5" aria-hidden="true" />
                  )}
                  {copiedTxt ? 'Lista Copiata' : 'Copia TXT'}
                </button>

                {deck.isPublic && deck.shareId && (
                  <Link
                    to={`/share/${encodeURIComponent(deck.shareId)}`}
                    onClick={() => dialogRef.current?.close()}
                    className="px-3 py-2 rounded-xl bg-slate-800/80 hover:bg-slate-700 border border-slate-700 text-emerald-300 text-xs font-semibold inline-flex items-center gap-1.5"
                  >
                    <ExternalLink className="w-3.5 h-3.5" aria-hidden="true" /> Vista Pubblica
                  </Link>
                )}
              </div>

              {/* KPI strip */}
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 text-xs">
                <div className="p-3 rounded-xl bg-slate-900/90 border border-slate-800">
                  <div className="text-[10px] text-slate-400">Carte Main (+Side)</div>
                  <div className="font-bold text-white mt-0.5">
                    {mainCount}
                    {sideCount > 0 ? ` (+${sideCount})` : ''}
                  </div>
                </div>
                <div className="p-3 rounded-xl bg-slate-900/90 border border-slate-800">
                  <div className="text-[10px] text-slate-400">Terre / CMC Medio</div>
                  <div className="font-bold text-indigo-300 mt-0.5">
                    {report.totalLands} terre · {report.avgCmc.toFixed(2)}
                  </div>
                </div>
                <div className="p-3 rounded-xl bg-slate-900/90 border border-slate-800">
                  <div className="text-[10px] text-slate-400">Valore Stimato</div>
                  <div className="font-bold text-emerald-300 mt-0.5">{formatEur(totalPrice)}</div>
                </div>
                <div className="p-3 rounded-xl bg-slate-900/90 border border-slate-800">
                  <div className="text-[10px] text-slate-400">Power Score</div>
                  <div className="font-bold text-amber-300 mt-0.5 truncate">
                    {report.powerScore.toFixed(1)}/10 · {report.powerLabel}
                  </div>
                </div>
              </div>

              {deck.description && (
                <p className="text-xs text-slate-300 leading-relaxed p-3 rounded-xl bg-slate-900/60 border border-slate-800 whitespace-pre-line">
                  {deck.description}
                </p>
              )}

              {/* Commanders */}
              {commanders.length > 0 && (
                <div className="space-y-2">
                  <h3 className="text-xs font-bold uppercase tracking-wider text-amber-300 flex items-center gap-1.5">
                    <Crown className="w-3.5 h-3.5" aria-hidden="true" /> Comandante
                  </h3>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                    {commanders.map((cmd) => (
                      <button
                        key={cmd.id || cmd.name}
                        type="button"
                        onClick={() => {
                          setPreviewCard(cmd);
                          setPreviewFlipped(false);
                        }}
                        className="p-2.5 rounded-xl bg-amber-500/10 border border-amber-500/30 hover:border-amber-400/60 flex items-center gap-3 text-left transition cursor-pointer"
                      >
                        <img
                          src={getCardImageUrl(cmd)}
                          alt={cmd.name}
                          loading="lazy"
                          decoding="async"
                          referrerPolicy="no-referrer"
                          onError={(e) => handleCardImgError(e, cmd.name, cmd.scryfallId)}
                          className="w-11 h-15 rounded-lg object-cover shrink-0 bg-slate-900"
                        />
                        <div className="min-w-0 flex-1">
                          <div className="text-xs font-bold text-white truncate">{cmd.name}</div>
                          <div className="text-[11px] text-slate-400 truncate">{cmd.typeLine}</div>
                          <div className="flex items-center justify-between gap-2 mt-1">
                            <ManaCost cost={cmd.manaCost} size="xs" />
                            <span className="text-[11px] font-semibold text-emerald-300">
                              {formatEur(cmd.priceEur || 0)}
                            </span>
                          </div>
                        </div>
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {/* Inline Card Detail Inspector */}
              {previewCard && (
                <div className="p-3.5 rounded-xl bg-slate-900/95 border border-indigo-500/40 flex flex-col sm:flex-row gap-4 items-start">
                  <div className="relative shrink-0 mx-auto sm:mx-0">
                    {(() => {
                      const safeBack = sanitizeScryfallImageUrl(previewCard.imageBack);
                      return (
                        <>
                          <img
                            key={`${previewCard.id || previewCard.name}-${previewFlipped && safeBack ? 'b' : 'f'}`}
                            src={
                              previewFlipped && safeBack
                                ? safeBack
                                : getCardImageUrl(previewCard) || getFallbackCardSvg(previewCard.name)
                            }
                            alt={previewCard.name}
                            decoding="async"
                            referrerPolicy="no-referrer"
                            onError={(e) => handleCardImgError(e, previewCard.name, previewCard.scryfallId)}
                            className="w-40 rounded-xl shadow-lg border border-slate-700"
                          />
                          {safeBack && (
                            <button
                              type="button"
                              onClick={() => setPreviewFlipped((f) => !f)}
                              className="mt-2 w-full py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs text-indigo-200 font-semibold inline-flex items-center justify-center gap-1 cursor-pointer"
                            >
                              <RotateCw className="w-3.5 h-3.5" aria-hidden="true" /> Gira Carta
                            </button>
                          )}
                        </>
                      );
                    })()}
                  </div>
                  <div className="flex-1 min-w-0 space-y-2 text-xs">
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <div className="font-display text-base font-bold text-white">{previewCard.name}</div>
                        <div className="text-slate-400">{previewCard.typeLine}</div>
                      </div>
                      <button
                        type="button"
                        onClick={() => setPreviewCard(null)}
                        aria-label="Chiudi dettaglio carta"
                        className="p-1 rounded-lg text-slate-400 hover:text-white hover:bg-white/10 cursor-pointer"
                      >
                        <X className="w-4 h-4" aria-hidden="true" />
                      </button>
                    </div>
                    <div className="flex flex-wrap items-center gap-3">
                      <ManaCost cost={previewCard.manaCost} size="sm" />
                      {previewCard.setCode && (
                        <span className="px-2 py-0.5 rounded bg-slate-800 text-slate-300 font-mono text-[10px]">
                          {previewCard.setCode}
                        </span>
                      )}
                      <span className="font-bold text-emerald-300">{formatEur(previewCard.priceEur || 0)}</span>
                    </div>
                    {previewCard.oracleText && (
                      <div className="p-2.5 rounded-lg bg-slate-950/70 border border-slate-800 text-slate-200 leading-relaxed whitespace-pre-line">
                        <OracleText text={previewCard.oracleText} />
                      </div>
                    )}
                  </div>
                </div>
              )}

              {/* Grouped Mainboard */}
              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3.5 text-xs">
                {Array.from(grouped.entries()).map(([groupName, cards]) => {
                  const groupQty = cards.reduce((s, c) => s + (c.qty || 1), 0);
                  return (
                    <div
                      key={groupName}
                      className="rounded-xl bg-slate-900/75 border border-slate-800 p-3 space-y-1.5"
                    >
                      <div className="font-bold text-indigo-300 pb-1 border-b border-slate-800 flex items-center justify-between">
                        <span>{groupName}</span>
                        <span className="font-mono text-[11px] text-slate-400">{groupQty}</span>
                      </div>
                      <ul className="space-y-1">
                        {cards.map((c) => (
                          <li key={c.id || c.name}>
                            <button
                              type="button"
                              onClick={() => {
                                setPreviewCard(c);
                                setPreviewFlipped(false);
                              }}
                              className="w-full py-0.5 px-1 rounded hover:bg-white/5 flex items-center justify-between gap-2 text-left cursor-pointer"
                            >
                              <span className="truncate text-slate-200">
                                <span className="font-mono text-indigo-300 mr-1.5">{c.qty}x</span>
                                {c.name}
                              </span>
                              <span className="shrink-0 flex items-center gap-1.5">
                                <ManaCost cost={c.manaCost} size="xs" />
                              </span>
                            </button>
                          </li>
                        ))}
                      </ul>
                    </div>
                  );
                })}
              </div>

              {/* Sideboard */}
              {(deck.sideboard || []).length > 0 && (
                <div className="rounded-xl bg-slate-900/75 border border-slate-800 p-3 space-y-1.5 text-xs">
                  <div className="font-bold text-amber-300 pb-1 border-b border-slate-800 flex items-center justify-between">
                    <span>Sideboard</span>
                    <span className="font-mono text-[11px] text-slate-400">{sideCount}</span>
                  </div>
                  <ul className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-x-4 gap-y-1">
                    {deck.sideboard.map((c) => (
                      <li key={c.id || c.name}>
                        <button
                          type="button"
                          onClick={() => {
                            setPreviewCard(c);
                            setPreviewFlipped(false);
                          }}
                          className="w-full py-0.5 px-1 rounded hover:bg-white/5 flex items-center justify-between gap-2 text-left cursor-pointer"
                        >
                          <span className="truncate text-slate-200">
                            <span className="font-mono text-amber-300 mr-1.5">{c.qty}x</span>
                            {c.name}
                          </span>
                          <ManaCost cost={c.manaCost} size="xs" />
                        </button>
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              {/* Tokens & Emblems produced by the friend's deck */}
              <DeckTokensCompactSection deck={deck} nested />
            </>
          )}
        </div>
      </div>
    </dialog>
  );
};

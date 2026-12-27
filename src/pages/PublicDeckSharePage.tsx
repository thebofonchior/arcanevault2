import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { Sparkles, Trophy, Copy, Layers, ArrowLeft, Loader2, Crown, X, RotateCw } from 'lucide-react';
import { waitForFirestoreReady } from '../lib/firebase';
import { fetchPublicDeck } from '../lib/firestoreVault';
import type { DeckCard, PublicDeckShare } from '../types/mtg';
import { computeDeckPlayabilityReport, evaluateCommanderBracket, fetchOfficialGameChangers } from '../lib/analytics';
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
import { ManaCost, OracleText } from '../components/ManaSymbol';
import { StackedBarChart } from '../components/SvgCharts';
import { DeckTokensCompactSection } from '../components/DeckTokensCompactSection';
import { LegalFooter } from '../components/LegalFooter';
import { useModalFocusTrap } from '../lib/useModalFocusTrap';

export const PublicDeckSharePage: React.FC = () => {
  const { shareId } = useParams<{ shareId: string }>();
  const navigate = useNavigate();
  const user = useVaultStore((s) => s.user);
  const isDemo = useVaultStore((s) => s.isDemo);
  const createDeck = useVaultStore((s) => s.createDeck);
  const addToast = useVaultStore((s) => s.addToast);

  const [share, setShare] = useState<PublicDeckShare | null>(null);
  const [loading, setLoading] = useState(true);
  const [notFound, setNotFound] = useState(false);
  const [loadError, setLoadError] = useState(false);
  const [retryTick, setRetryTick] = useState(0);
  const [gcSet, setGcSet] = useState<Set<string> | undefined>(undefined);
  const [copiedTxt, setCopiedTxt] = useState(false);
  const [cloning, setCloning] = useState(false);
  const [previewCard, setPreviewCard] = useState<DeckCard | null>(null);
  const [previewFlipped, setPreviewFlipped] = useState(false);
  const copyTimerRef = useRef<number | null>(null);
  const mountedRef = useRef(true);
  const previewPanelRef = useRef<HTMLDivElement | null>(null);
  useModalFocusTrap(Boolean(previewCard), previewPanelRef, {
    onEscape: () => setPreviewCard(null),
  });

  useEffect(() => {
    mountedRef.current = true;
    let alive = true;
    fetchOfficialGameChangers()
      .then((s) => {
        if (alive) setGcSet(s);
      })
      .catch(() => {});
    return () => {
      mountedRef.current = false;
      alive = false;
      if (copyTimerRef.current) window.clearTimeout(copyTimerRef.current);
    };
  }, []);

  useEffect(() => {
    setPreviewCard(null);
    setPreviewFlipped(false);
    if (!shareId) {
      setLoading(false);
      setNotFound(true);
      setLoadError(false);
      return;
    }
    let alive = true;
    setLoading(true);
    setNotFound(false);
    setLoadError(false);
    setShare(null);
    waitForFirestoreReady()
      .then(() => (alive ? fetchPublicDeck(shareId) : null))
      .then((res) => {
        if (!alive) return;
        if (!res || !res.deck) setNotFound(true);
        else setShare(res);
      })
      .catch(() => {
        if (alive) setLoadError(true);
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [shareId, retryTick]);

  const report = useMemo(() => (share ? computeDeckPlayabilityReport(share.deck) : null), [share]);
  const bracket = useMemo(
    () => (share && share.deck.format === 'Commander' ? evaluateCommanderBracket(share.deck, gcSet) : null),
    [share, gcSet]
  );

  if (loading) {
    return (
      <div className="min-h-screen mobile-tablet:min-h-dvh av-safe-all bg-[#0a0b10] flex items-center justify-center text-slate-300 gap-2">
        <Loader2 className="w-5 h-5 animate-spin text-indigo-400" /> Caricamento mazzo condiviso...
      </div>
    );
  }

  if (loadError) {
    return (
      <div className="min-h-screen mobile-tablet:min-h-dvh av-safe-all bg-[#0a0b10] flex flex-col items-center justify-center p-6 text-center space-y-4">
        <h1 className="font-display text-2xl font-bold text-white">Errore di connessione</h1>
        <p className="text-sm text-slate-400">Impossibile caricare il mazzo condiviso in questo momento. Controlla la connessione e riprova.</p>
        <div className="flex flex-wrap justify-center gap-2">
          <button
            type="button"
            onClick={() => setRetryTick((t) => t + 1)}
            className="px-4 py-2 mobile-tablet:py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-semibold cursor-pointer"
          >
            Riprova
          </button>
          <Link to="/" className="px-4 py-2 mobile-tablet:py-2.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-semibold">
            Vai ad Arcane Vault 2.0
          </Link>
        </div>
      </div>
    );
  }

  if (notFound || !share || !report) {
    return (
      <div className="min-h-screen mobile-tablet:min-h-dvh av-safe-all bg-[#0a0b10] flex flex-col items-center justify-center p-6 text-center space-y-4">
        <h1 className="font-display text-2xl font-bold text-white">Mazzo non trovato o privato</h1>
        <p className="text-sm text-slate-400">Il proprietario potrebbe aver disattivato la condivisione pubblica.</p>
        <Link to="/" className="px-4 py-2 mobile-tablet:py-2.5 rounded-xl bg-indigo-600 text-white text-xs font-semibold">
          Vai ad Arcane Vault 2.0
        </Link>
      </div>
    );
  }

  const { deck } = share;
  const mainboard = Array.isArray(deck.mainboard) ? deck.mainboard : [];
  const sideboard = Array.isArray(deck.sideboard) ? deck.sideboard : [];
  const commanders = [
    ...(deck.commander ? [deck.commander] : []),
    ...(deck.partnerCommander ? [deck.partnerCommander] : []),
  ];

  const grouped = new Map<string, typeof mainboard>();
  for (const c of mainboard) {
    const t = getPrimaryCardTypeLabel(c.typeLine);
    if (!grouped.has(t)) grouped.set(t, []);
    grouped.get(t)!.push(c);
  }

  const totalPrice =
    (deck.commander?.priceEur || 0) +
    (deck.partnerCommander?.priceEur || 0) +
    [...mainboard, ...sideboard].reduce(
      (s, c) => s + (c.priceEur || 0) * (c.qty || 1),
      0
    );

  const sanitizeClonedCard = (c: typeof mainboard[number], isCmd = false) => {
    const cloned = structuredClone(c);
    return {
      ...cloned,
      id: generateId(isCmd ? 'cmd' : 'dc'),
      qty: Math.max(1, Math.min(999, Math.round(Number(cloned.qty) || 1))),
      image: sanitizeScryfallImageUrl(cloned.image),
      imageBack: sanitizeScryfallImageUrl(cloned.imageBack),
      cardmarketUrl: sanitizeCardmarketUrl(cloned.cardmarketUrl),
      edhrecUrl: sanitizeEdhrecUrl(cloned.edhrecUrl),
    };
  };

  const handleClone = async () => {
    if (cloning) return;
    setCloning(true);
    try {
      const baseName = (deck.name || 'Mazzo Condiviso').trim().slice(0, 142).trim() || 'Mazzo';
      const cloned = await createDeck({
        name: `${baseName} (Copia)`,
        format: deck.format,
        description: deck.description,
        coverImage: sanitizeScryfallImageUrl(deck.coverImage),
        colorIdentity: deck.colorIdentity ? [...deck.colorIdentity] : undefined,
        commander: deck.commander ? sanitizeClonedCard(deck.commander, true) : null,
        partnerCommander: deck.partnerCommander ? sanitizeClonedCard(deck.partnerCommander, true) : null,
        mainboard: mainboard.map((c) => sanitizeClonedCard(c, false)),
        sideboard: sideboard.map((c) => sanitizeClonedCard(c, false)),
        maybeboard: [],
        customGroups: deck.customGroups ? structuredClone(deck.customGroups) : [],
      });
      addToast(`Mazzo "${cloned.name}" clonato nel tuo Vault!`, 'success');
      if (mountedRef.current) {
        navigate(`/decks/${encodeURIComponent(cloned.id)}`);
      }
    } catch (err) {
      addToast((err as Error).message || 'Errore durante la clonazione del mazzo.', 'error');
    } finally {
      if (mountedRef.current) setCloning(false);
    }
  };

  const openPreviewCard = (card: DeckCard) => {
    setPreviewCard(card);
    setPreviewFlipped(false);
  };

  return (
    <div className="min-h-screen mobile-tablet:min-h-dvh av-safe-all bg-[#0a0b10] text-slate-100 p-4 sm:p-6">
      <div className="max-w-6xl mx-auto space-y-6">
        {/* Top bar */}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <Link to="/" className="flex items-center gap-2 text-indigo-300 hover:text-white text-xs font-semibold mobile-tablet:py-1.5">
            <ArrowLeft className="w-4 h-4" />
            <Sparkles className="w-4 h-4" /> Arcane Vault 2.0
          </Link>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={async () => {
                try {
                  await navigator.clipboard.writeText(exportDeckToTxt(deck));
                  setCopiedTxt(true);
                  if (copyTimerRef.current) window.clearTimeout(copyTimerRef.current);
                  copyTimerRef.current = window.setTimeout(() => setCopiedTxt(false), 2200);
                  addToast('Lista copiata!', 'success');
                } catch {
                  addToast('Impossibile copiare negli appunti su questo browser.', 'warning');
                }
              }}
              className="px-3 py-1.5 mobile-tablet:py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-xs text-slate-200 flex items-center gap-1 cursor-pointer"
            >
              <Copy className="w-3.5 h-3.5" /> {copiedTxt ? 'Copiato ✓' : 'Copia TXT'}
            </button>
            {(user || isDemo) && (
              <button
                type="button"
                disabled={cloning}
                onClick={handleClone}
                className="px-3.5 py-1.5 mobile-tablet:py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 text-white text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
              >
                <Layers className="w-3.5 h-3.5" /> {cloning ? 'Clonazione...' : 'Clona nel mio Vault'}
              </button>
            )}
          </div>
        </div>

        {/* Hero */}
        <div className="vault-panel rounded-2xl p-6 phone:p-4 grid grid-cols-1 md:grid-cols-[180px_1fr_260px] max-lg:md:grid-cols-[160px_1fr] gap-6 items-center">
          <img
            width={160}
            height={224}
            loading="eager"
            fetchPriority="high"
            decoding="async"
            src={sanitizeScryfallImageUrl(deck.coverImage) || sanitizeScryfallImageUrl(deck.commander?.image) || getFallbackCardSvg(deck.name)}
            alt={deck.name}
            referrerPolicy="no-referrer"
            onError={(e) =>
              handleCardImgError(
                e,
                deck.commander?.name || mainboard[0]?.name || deck.name,
                deck.commander?.scryfallId || mainboard[0]?.scryfallId
              )
            }
            className="w-40 mx-auto aspect-[5/7] object-cover rounded-xl shadow-2xl"
          />
          <div className="space-y-2">
            <div className="text-xs text-slate-400">
              Condiviso da <strong className="text-slate-200">{share.ownerName}</strong>
            </div>
            <h1 className="font-display text-2xl sm:text-3xl font-bold text-white">{deck.name}</h1>
            {commanders.length > 0 && (
              <div className="flex flex-wrap items-center gap-1.5 text-xs text-amber-200">
                <Crown className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                {commanders.map((cmd, idx) => (
                  <span key={cmd.id || idx} className="inline-flex items-center gap-1 font-semibold">
                    {idx > 0 && <span className="text-slate-500">+</span>}
                    {cmd.name}
                    <ManaCost cost={cmd.manaCost} size="xs" />
                  </span>
                ))}
              </div>
            )}
            <div className="flex flex-wrap items-center gap-2">
              <span className="px-2.5 py-0.5 rounded-full bg-indigo-500/20 text-indigo-200 text-xs font-semibold">
                {deck.format}
              </span>
              {deck.format === 'Commander' && bracket && (
                <span
                  className="px-2.5 py-0.5 rounded-full border text-xs font-bold flex items-center gap-1"
                  style={{ borderColor: bracket.accentColor, color: bracket.accentColor }}
                >
                  <Trophy className="w-3 h-3" /> {bracket.title}
                </span>
              )}
              <span className="text-xs text-emerald-300 font-bold">{formatEur(totalPrice)}</span>
            </div>
            {deck.description && <p className="text-xs text-slate-300 pt-1">{deck.description}</p>}
          </div>

          <div className="max-lg:md:col-span-2">
            <div className="text-[11px] text-slate-400 mb-1 font-semibold">Curva Mana (CMC {report.avgCmc.toFixed(2)})</div>
            <StackedBarChart
              height={130}
              data={report.curveBuckets.map((b) => ({
                label: b.label,
                primary: b.creatures,
                secondary: b.nonCreatures,
              }))}
            />
          </div>
        </div>

        {/* Grouped Decklist */}
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          {commanders.length > 0 && (
            <div className="vault-panel rounded-2xl p-4 space-y-2 border-amber-500/35">
              <div className="flex items-center justify-between pb-1.5 border-b border-slate-800">
                <h2 className="font-display text-sm font-bold text-amber-300 flex items-center gap-1.5">
                  <Crown className="w-3.5 h-3.5" /> Comandante
                </h2>
                <span className="text-xs text-slate-400">{commanders.length}</span>
              </div>
              <div className="divide-y divide-slate-800/60 text-xs">
                {commanders.map((c, idx) => (
                  <button
                    key={`${c.id || c.name}_${idx}`}
                    type="button"
                    onClick={() => openPreviewCard(c)}
                    className="w-full text-left py-1.5 mobile-tablet:py-2.5 flex items-center justify-between gap-2 cursor-pointer hover:bg-white/5 active:bg-white/10 rounded-lg px-1 -mx-1 transition"
                  >
                    <span className="truncate">
                      <strong className="text-amber-300 mr-1.5">1x</strong>
                      <span className="text-white font-semibold">{c.name}</span>
                    </span>
                    <ManaCost cost={c.manaCost} size="xs" />
                  </button>
                ))}
              </div>
            </div>
          )}

          {Array.from(grouped.entries()).map(([type, cards]) => (
            <div key={type} className="vault-panel rounded-2xl p-4 space-y-2">
              <div className="flex items-center justify-between pb-1.5 border-b border-slate-800">
                <h2 className="font-display text-sm font-bold text-indigo-200">{type}</h2>
                <span className="text-xs text-slate-400">
                  {cards.reduce((s, c) => s + (c.qty || 1), 0)}
                </span>
              </div>
              <div className="divide-y divide-slate-800/60 text-xs">
                {cards.map((c, idx) => (
                  <button
                    key={`${c.id || c.name}_${idx}`}
                    type="button"
                    onClick={() => openPreviewCard(c)}
                    className="w-full text-left py-1.5 mobile-tablet:py-2.5 flex items-center justify-between gap-2 cursor-pointer hover:bg-white/5 active:bg-white/10 rounded-lg px-1 -mx-1 transition"
                  >
                    <span className="truncate">
                      <strong className="text-slate-300 mr-1.5">{c.qty}x</strong>
                      <span className="text-slate-100">{c.name}</span>
                    </span>
                    <ManaCost cost={c.manaCost} size="xs" />
                  </button>
                ))}
              </div>
            </div>
          ))}

          {sideboard.length > 0 && (
            <div className="vault-panel rounded-2xl p-4 space-y-2 border-sky-500/30">
              <div className="flex items-center justify-between pb-1.5 border-b border-slate-800">
                <h2 className="font-display text-sm font-bold text-sky-300">Sideboard</h2>
                <span className="text-xs text-slate-400">
                  {sideboard.reduce((s, c) => s + (c.qty || 1), 0)}
                </span>
              </div>
              <div className="divide-y divide-slate-800/60 text-xs">
                {sideboard.map((c, idx) => (
                  <button
                    key={`${c.id || c.name}_${idx}`}
                    type="button"
                    onClick={() => openPreviewCard(c)}
                    className="w-full text-left py-1.5 mobile-tablet:py-2.5 flex items-center justify-between gap-2 cursor-pointer hover:bg-white/5 active:bg-white/10 rounded-lg px-1 -mx-1 transition"
                  >
                    <span className="truncate">
                      <strong className="text-slate-300 mr-1.5">{c.qty}x</strong>
                      <span className="text-slate-100">{c.name}</span>
                    </span>
                    <ManaCost cost={c.manaCost} size="xs" />
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>

        {/* Tokens & Emblems produced by the shared deck */}
        <DeckTokensCompactSection deck={deck} />
      </div>

      {/* Quick Card Preview Modal (desktop & mobile/tablet) */}
      {previewCard && (() => {
        const backUrl = sanitizeScryfallImageUrl(previewCard.imageBack);
        return (
          <div
            role="dialog"
            aria-modal="true"
            aria-label={`Anteprima ${previewCard.name}`}
            onClick={(e) => {
              if (e.target === e.currentTarget) setPreviewCard(null);
            }}
            className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-4 av-modal-backdrop"
          >
            <div
              ref={previewPanelRef}
              tabIndex={-1}
              className="vault-panel max-w-sm w-full rounded-2xl p-5 space-y-3 text-xs av-modal-panel"
            >
              <div className="flex items-center justify-between gap-2 border-b border-slate-800 pb-2.5">
                <h3 className="font-display text-base font-bold text-white truncate">
                  {previewCard.name}
                </h3>
                <button
                  type="button"
                  aria-label="Chiudi"
                  onClick={() => setPreviewCard(null)}
                  className="text-slate-400 hover:text-white cursor-pointer av-modal-close"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>
              <img
                key={`${previewCard.id || previewCard.name}-${previewFlipped}`}
                src={previewFlipped && backUrl ? backUrl : getCardImageUrl(previewCard)}
                alt={previewCard.name}
                referrerPolicy="no-referrer"
                onError={(e) => handleCardImgError(e, previewCard.name, previewCard.scryfallId)}
                className="w-full max-w-[260px] mx-auto aspect-[5/7] object-cover rounded-xl shadow-2xl"
              />
              <div className="flex items-center justify-between gap-2">
                <span className="text-slate-400">{previewCard.typeLine}</span>
                <ManaCost cost={previewCard.manaCost} size="xs" />
              </div>
              {previewCard.priceEur ? (
                <div className="text-right text-emerald-300 font-bold">{formatEur(previewCard.priceEur)}</div>
              ) : null}
              {previewCard.oracleText && (
                <div className="p-2.5 rounded-xl bg-slate-900/85 border border-slate-800 text-[11px] text-slate-300">
                  <OracleText text={previewCard.oracleText} size="xs" />
                </div>
              )}
              {backUrl && (
                <button
                  type="button"
                  onClick={() => setPreviewFlipped((f) => !f)}
                  className="w-full py-2.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 font-semibold flex items-center justify-center gap-1.5 cursor-pointer"
                >
                  <RotateCw className="w-4 h-4" /> Gira Carta
                </button>
              )}
            </div>
          </div>
        );
      })()}

      <div className="max-w-6xl mx-auto">
        <LegalFooter compact />
      </div>
    </div>
  );
};

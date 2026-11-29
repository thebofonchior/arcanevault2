import React, { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { Sparkles, Trophy, Copy, Layers, ArrowLeft, Loader2 } from 'lucide-react';
import { fetchPublicDeck } from '../lib/firestoreVault';
import type { PublicDeckShare } from '../types/mtg';
import { computeDeckPlayabilityReport, evaluateCommanderBracket } from '../lib/analytics';
import { formatEur, getFallbackCardSvg, getPrimaryCardTypeLabel } from '../lib/mtgUtils';
import { exportDeckToTxt } from '../lib/parsers';
import { useVaultStore } from '../store/useVaultStore';
import { ManaCost } from '../components/ManaSymbol';
import { StackedBarChart } from '../components/SvgCharts';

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
  const [copiedTxt, setCopiedTxt] = useState(false);

  useEffect(() => {
    if (!shareId) return;
    let alive = true;
    setLoading(true);
    setNotFound(false);
    setShare(null);
    fetchPublicDeck(shareId)
      .then((res) => {
        if (!alive) return;
        if (!res) setNotFound(true);
        else setShare(res);
      })
      .catch(() => {
        if (alive) setNotFound(true);
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [shareId]);

  const report = useMemo(() => (share ? computeDeckPlayabilityReport(share.deck) : null), [share]);
  const bracket = useMemo(() => (share ? evaluateCommanderBracket(share.deck) : null), [share]);

  if (loading) {
    return (
      <div className="min-h-screen bg-[#0a0b10] flex items-center justify-center text-slate-300 gap-2">
        <Loader2 className="w-5 h-5 animate-spin text-indigo-400" /> Caricamento mazzo condiviso...
      </div>
    );
  }

  if (notFound || !share || !report || !bracket) {
    return (
      <div className="min-h-screen bg-[#0a0b10] flex flex-col items-center justify-center p-6 text-center space-y-4">
        <h1 className="font-display text-2xl font-bold text-white">Mazzo non trovato o privato</h1>
        <p className="text-sm text-slate-400">Il proprietario potrebbe aver disattivato la condivisione pubblica.</p>
        <Link to="/" className="px-4 py-2 rounded-xl bg-indigo-600 text-white text-xs font-semibold">
          Vai ad Arcane Vault 2.0
        </Link>
      </div>
    );
  }

  const { deck } = share;
  const grouped = new Map<string, typeof deck.mainboard>();
  for (const c of deck.mainboard) {
    const t = getPrimaryCardTypeLabel(c.typeLine);
    if (!grouped.has(t)) grouped.set(t, []);
    grouped.get(t)!.push(c);
  }

  const totalPrice =
    (deck.commander?.priceEur || 0) +
    (deck.partnerCommander?.priceEur || 0) +
    [...(deck.mainboard || []), ...(deck.sideboard || [])].reduce(
      (s, c) => s + (c.priceEur || 0) * (c.qty || 1),
      0
    );

  const handleClone = async () => {
    const cloned = await createDeck({
      name: `${deck.name} (Copia)`,
      format: deck.format,
      description: deck.description,
      coverImage: deck.coverImage,
      commander: deck.commander,
      partnerCommander: deck.partnerCommander,
      mainboard: deck.mainboard,
      sideboard: deck.sideboard,
      maybeboard: deck.maybeboard,
      customGroups: deck.customGroups,
    });
    addToast(`Mazzo "${cloned.name}" clonato nel tuo Vault!`, 'success');
    navigate(`/decks/${cloned.id}`);
  };

  return (
    <div className="min-h-screen bg-[#0a0b10] text-slate-100 p-4 sm:p-6">
      <div className="max-w-6xl mx-auto space-y-6">
        {/* Top bar */}
        <div className="flex items-center justify-between">
          <Link to="/" className="flex items-center gap-2 text-indigo-300 hover:text-white text-xs font-semibold">
            <ArrowLeft className="w-4 h-4" />
            <Sparkles className="w-4 h-4" /> Arcane Vault 2.0
          </Link>
          <div className="flex gap-2">
            <button
              type="button"
              onClick={async () => {
                await navigator.clipboard.writeText(exportDeckToTxt(deck)).catch(() => {});
                setCopiedTxt(true);
                setTimeout(() => setCopiedTxt(false), 2200);
                addToast('Lista copiata!', 'success');
              }}
              className="px-3 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-xs text-slate-200 flex items-center gap-1 cursor-pointer"
            >
              <Copy className="w-3.5 h-3.5" /> {copiedTxt ? 'Copiato ✓' : 'Copia TXT'}
            </button>
            {(user || isDemo) && (
              <button
                type="button"
                onClick={handleClone}
                className="px-3.5 py-1.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
              >
                <Layers className="w-3.5 h-3.5" /> Clona nel mio Vault
              </button>
            )}
          </div>
        </div>

        {/* Hero */}
        <div className="vault-panel rounded-2xl p-6 grid grid-cols-1 md:grid-cols-[180px_1fr_260px] gap-6 items-center">
          <img
            src={deck.coverImage || deck.commander?.image || getFallbackCardSvg(deck.name)}
            alt={deck.name}
            className="w-40 mx-auto aspect-[5/7] object-cover rounded-xl shadow-2xl"
          />
          <div className="space-y-2">
            <div className="text-xs text-slate-400">
              Condiviso da <strong className="text-slate-200">{share.ownerName}</strong>
            </div>
            <h1 className="font-display text-2xl sm:text-3xl font-bold text-white">{deck.name}</h1>
            <div className="flex flex-wrap items-center gap-2">
              <span className="px-2.5 py-0.5 rounded-full bg-indigo-500/20 text-indigo-200 text-xs font-semibold">
                {deck.format}
              </span>
              {deck.format === 'Commander' && (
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

          <div>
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
          {Array.from(grouped.entries()).map(([type, cards]) => (
            <div key={type} className="vault-panel rounded-2xl p-4 space-y-2">
              <div className="flex items-center justify-between pb-1.5 border-b border-slate-800">
                <h2 className="font-display text-sm font-bold text-indigo-200">{type}</h2>
                <span className="text-xs text-slate-400">
                  {cards.reduce((s, c) => s + (c.qty || 1), 0)}
                </span>
              </div>
              <div className="divide-y divide-slate-800/60 text-xs">
                {cards.map((c) => (
                  <div key={c.id} className="py-1.5 flex items-center justify-between gap-2">
                    <span className="truncate">
                      <strong className="text-slate-300 mr-1.5">{c.qty}x</strong>
                      <span className="text-slate-100">{c.name}</span>
                    </span>
                    <ManaCost cost={c.manaCost} size="xs" />
                  </div>
                ))}
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
};

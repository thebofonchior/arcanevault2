import React, { useState } from 'react';
import { RefreshCw, AlertTriangle, Lightbulb, ScrollText } from 'lucide-react';
import type { DeckRecord } from '../types/mtg';
import {
  evaluateCommanderBracket,
  fetchOfficialGameChangers,
} from '../lib/analytics';

interface DeckBracketTabProps {
  deck: DeckRecord;
  gcSet: Set<string> | undefined;
  onRefreshGc: (nextSet: Set<string>) => void;
  onOpenCombos?: () => void;
}

const BRACKET_SCALE: Array<{ b: 1 | 2 | 3 | 4 | 5; name: string; pace: string; color: string; rules: string }> = [
  { b: 1, name: 'Exhibition', pace: '9+ turni', color: '#38bdf8', rules: '0 Game Changers, 0 MLD, 0 Combo 2 carte, tematico' },
  { b: 2, name: 'Core', pace: '8+ turni', color: '#4ade80', rules: '0 Game Changers, 0 MLD, 0 Combo 2 carte, livello Precon' },
  { b: 3, name: 'Upgraded', pace: '6–8 turni', color: '#fbbf24', rules: 'Max 3 Game Changers, 0 MLD, solo combo late-game' },
  { b: 4, name: 'Optimized', pace: '4–6 turni', color: '#f97316', rules: 'Nessun limite a Game Changers, MLD, Turni Extra o Combo' },
  { b: 5, name: 'cEDH', pace: '2–4 turni', color: '#f43f5e', rules: 'Ottimizzato per il metagame competitivo da torneo' },
];

export const DeckBracketTab: React.FC<DeckBracketTabProps> = ({
  deck,
  gcSet,
  onRefreshGc,
  onOpenCombos,
}) => {
  const [refreshing, setRefreshing] = useState(false);
  const report = evaluateCommanderBracket(deck, gcSet);

  const handleForceRefresh = async () => {
    setRefreshing(true);
    try {
      const next = await fetchOfficialGameChangers(true);
      onRefreshGc(next);
    } finally {
      setRefreshing(false);
    }
  };

  return (
    <div className="space-y-5">
      {deck.format !== 'Commander' && (
        <div className="p-3.5 rounded-2xl bg-amber-500/15 border border-amber-500/35 text-xs text-amber-200 flex items-center gap-2">
          <AlertTriangle className="w-4 h-4 shrink-0" />
          <span>
            Questo mazzo è impostato su formato <strong>{deck.format}</strong>. Il sistema Commander Bracket WotC è pensato per mazzi <strong>Commander (EDH)</strong>, ma puoi comunque consultare i parametri rilevati qui sotto.
          </span>
        </div>
      )}

      {/* Hero Bracket Result */}
      <div
        className="vault-panel rounded-2xl p-6 border-2 space-y-4"
        style={{ borderColor: report.accentColor }}
      >
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="space-y-1">
            <div className="text-xs font-bold uppercase tracking-wider text-slate-400">
              Classificazione Ufficiale WotC Commander Brackets
            </div>
            <h2
              className="font-display text-2xl sm:text-3xl font-bold"
              style={{ color: report.accentColor }}
            >
              {report.title}
            </h2>
            <p className="text-sm text-slate-300">{report.subtitle}</p>
            <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-black/40 border border-white/15 text-xs text-slate-200 mt-1">
              ⏱ Partite tipiche: <strong>{report.pace}</strong>
            </div>
          </div>

          <div className="text-right space-y-1.5 text-xs">
            <div className="text-slate-400">
              Database Game Changers:{' '}
              <strong className={report.isLiveGcSynced ? 'text-emerald-300' : 'text-amber-300'}>
                {report.isLiveGcSynced
                  ? `✓ Live Scryfall (${report.gcDatabaseCount} carte)`
                  : `Fallback (${report.gcDatabaseCount} carte)`}
              </strong>
            </div>
            <button
              type="button"
              disabled={refreshing}
              onClick={handleForceRefresh}
              className="px-3 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? 'animate-spin' : ''}`} />
              Aggiorna Lista Game Changers
            </button>
          </div>
        </div>

        {/* Visual 1 -> 5 Scale Bar */}
        <div className="grid grid-cols-5 gap-2 pt-2">
          {BRACKET_SCALE.map((item) => {
            const active = item.b === report.bracket;
            return (
              <div
                key={item.b}
                className={`p-2.5 rounded-xl border text-center transition ${
                  active ? 'bg-black/60 scale-[1.03] shadow-lg' : 'bg-slate-900/50 border-slate-800 opacity-55'
                }`}
                style={active ? { borderColor: item.color } : undefined}
              >
                <div className="font-display text-sm font-bold" style={{ color: item.color }}>
                  B{item.b}
                </div>
                <div className="text-[11px] font-semibold text-white truncate">{item.name}</div>
                <div className="text-[10px] text-slate-400">{item.pace}</div>
              </div>
            );
          })}
        </div>

        <div className="space-y-1.5">
          {report.reasons.map((r, i) => (
            <div key={i} className="text-xs text-slate-200 bg-black/30 rounded-xl px-3 py-2 border border-white/10">
              • {r}
            </div>
          ))}
        </div>
      </div>

      {/* Downgrade Tips */}
      {report.downgradeTips.length > 0 && (
        <section className="vault-panel rounded-2xl p-4 border-amber-500/30 space-y-2">
          <h3 className="text-xs font-bold uppercase text-amber-300 flex items-center gap-1.5">
            <Lightbulb className="w-4 h-4" /> Vuoi giocare a un tavolo più basso?
          </h3>
          <ul className="text-xs text-slate-200 space-y-1 list-disc pl-5">
            {report.downgradeTips.map((tip, i) => (
              <li key={i}>{tip}</li>
            ))}
          </ul>
        </section>
      )}

      {/* 6 Diagnostic Cards */}
      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
        <div className="vault-panel rounded-2xl p-4 space-y-2">
          <h3 className="text-xs font-bold text-amber-300 uppercase">
            ⭐ Game Changers ({report.gameChangers.length})
          </h3>
          <p className="text-[11px] text-slate-500">Limite Bracket 3: max 3 carte</p>
          <div className="flex flex-wrap gap-1.5">
            {report.gameChangers.length ? (
              report.gameChangers.map((c) => (
                <span key={c} className="px-2 py-0.5 rounded bg-amber-500/15 text-amber-200 text-xs">
                  {c}
                </span>
              ))
            ) : (
              <span className="text-xs text-slate-500">Nessuna rilevata</span>
            )}
          </div>
        </div>

        <div className="vault-panel rounded-2xl p-4 space-y-2">
          <h3 className="text-xs font-bold text-rose-300 uppercase">
            💥 Mass Land Denial ({report.mldCards.length})
          </h3>
          <p className="text-[11px] text-slate-500">Consentite da Bracket 4+</p>
          <div className="flex flex-wrap gap-1.5">
            {report.mldCards.length ? (
              report.mldCards.map((c) => (
                <span key={c} className="px-2 py-0.5 rounded bg-rose-500/15 text-rose-200 text-xs">
                  {c}
                </span>
              ))
            ) : (
              <span className="text-xs text-slate-500">Nessuna rilevata</span>
            )}
          </div>
        </div>

        <div className="vault-panel rounded-2xl p-4 space-y-2">
          <h3 className="text-xs font-bold text-sky-300 uppercase">
            ⏳ Turni Extra ({report.extraTurnCards.length})
          </h3>
          <p className="text-[11px] text-slate-500">Catene (2+) da Bracket 4+</p>
          <div className="flex flex-wrap gap-1.5">
            {report.extraTurnCards.length ? (
              report.extraTurnCards.map((c) => (
                <span key={c} className="px-2 py-0.5 rounded bg-sky-500/15 text-sky-200 text-xs">
                  {c}
                </span>
              ))
            ) : (
              <span className="text-xs text-slate-500">Nessuno rilevato</span>
            )}
          </div>
        </div>

        <div className="vault-panel rounded-2xl p-4 space-y-2">
          <h3 className="text-xs font-bold text-indigo-300 uppercase">
            🔍 Tutori Non-Terra ({report.tutors.length})
          </h3>
          <p className="text-[11px] text-slate-500">Rilevati per lista + testo Oracle</p>
          <div className="flex flex-wrap gap-1.5">
            {report.tutors.length ? (
              report.tutors.map((c) => (
                <span key={c} className="px-2 py-0.5 rounded bg-indigo-500/15 text-indigo-200 text-xs">
                  {c}
                </span>
              ))
            ) : (
              <span className="text-xs text-slate-500">Nessun tutore rilevato</span>
            )}
          </div>
        </div>

        <div className="vault-panel rounded-2xl p-4 space-y-2">
          <h3 className="text-xs font-bold text-emerald-300 uppercase">
            ⚡ Fast Mana & Free Spells ({report.fastManaAndFree.length})
          </h3>
          <p className="text-[11px] text-slate-500">Acceleratori rapidi e magie a costo 0</p>
          <div className="flex flex-wrap gap-1.5">
            {report.fastManaAndFree.length ? (
              report.fastManaAndFree.map((c) => (
                <span key={c} className="px-2 py-0.5 rounded bg-emerald-500/15 text-emerald-200 text-xs">
                  {c}
                </span>
              ))
            ) : (
              <span className="text-xs text-slate-500">Nessuna rilevata</span>
            )}
          </div>
        </div>

        <div className="vault-panel rounded-2xl p-4 space-y-2">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-xs font-bold text-purple-300 uppercase">
              ♾️ Combo a 2 Carte ({report.twoCardCombos.length})
            </h3>
            {onOpenCombos && (
              <button
                type="button"
                onClick={onOpenCombos}
                className="text-[11px] text-purple-300 hover:underline font-semibold cursor-pointer"
              >
                Scansiona 35.000+ combo →
              </button>
            )}
          </div>
          <div className="space-y-1.5">
            {report.twoCardCombos.length ? (
              report.twoCardCombos.map((cb, idx) => (
                <div key={idx} className="p-2 rounded-lg bg-purple-500/15 text-xs text-purple-100 space-y-0.5">
                  <div className="flex items-center justify-between gap-1">
                    <span className="font-semibold">{cb.cards.join(' + ')}</span>
                    <span
                      className={`px-1.5 py-0.5 rounded text-[9px] font-bold uppercase ${
                        cb.tier === 'cedh'
                          ? 'bg-rose-600 text-white'
                          : cb.tier === 'early'
                          ? 'bg-orange-500 text-white'
                          : 'bg-amber-500/30 text-amber-200'
                      }`}
                    >
                      {cb.tier === 'cedh' ? 'cEDH' : cb.tier === 'early' ? 'Veloce' : 'Late-Game'}
                    </span>
                  </div>
                  <div className="text-[10px] text-purple-300">{cb.description}</div>
                </div>
              ))
            ) : (
              <span className="text-xs text-slate-500">Nessuna combo a 2 carte nota</span>
            )}
          </div>
        </div>
      </div>

      {/* Rule 0 Reference Table */}
      <section className="vault-panel rounded-2xl p-5 space-y-3">
        <h3 className="font-display text-sm font-bold text-white flex items-center gap-2">
          <ScrollText className="w-4 h-4 text-indigo-400" /> Guida Rapida ai 5 Commander Bracket (Rule 0)
        </h3>
        <div className="overflow-x-auto">
          <table className="w-full text-xs text-left">
            <thead className="border-b border-slate-800 text-slate-400">
              <tr>
                <th className="py-2 pr-3">Bracket</th>
                <th className="py-2 px-3">Ritmo</th>
                <th className="py-2 pl-3">Linee Guida Principali</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/70">
              {BRACKET_SCALE.map((row) => (
                <tr key={row.b} className={row.b === report.bracket ? 'bg-white/5' : ''}>
                  <td className="py-2 pr-3 font-bold" style={{ color: row.color }}>
                    B{row.b} — {row.name}
                  </td>
                  <td className="py-2 px-3 text-slate-300 font-mono">{row.pace}</td>
                  <td className="py-2 pl-3 text-slate-300">{row.rules}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
};

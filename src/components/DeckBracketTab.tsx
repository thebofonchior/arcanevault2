import React, { useEffect, useMemo, useRef, useState } from 'react';
import { RefreshCw, AlertTriangle, Lightbulb, ScrollText, Loader2, ExternalLink } from 'lucide-react';
import type { DeckRecord } from '../types/mtg';
import {
  evaluateCommanderBracket,
  fetchOfficialGameChangers,
  isPermanentFastManaGameChanger,
} from '../lib/analytics';
import {
  findDeckCombosSpellbook,
  getCachedLiveCombosForBracket,
  getDeckComboSignature,
  type DeckComboScanResult,
} from '../lib/spellbookCombos';
import { sanitizeExternalUrl } from '../lib/mtgUtils';

interface DeckBracketTabProps {
  deck: DeckRecord;
  gcSet: Set<string> | undefined;
  onRefreshGc: (nextSet: Set<string>) => void;
  comboScan?: DeckComboScanResult | null;
  comboLoading?: boolean;
  onRefreshCombos?: (nextScan: DeckComboScanResult) => void;
  onOpenCombos?: () => void;
}

const BRACKET_SCALE: Array<{ b: 1 | 2 | 3 | 4 | 5; name: string; pace: string; color: string; rules: string }> = [
  { b: 1, name: 'Exhibition', pace: '9+ turni', color: '#38bdf8', rules: '0 Game Changers, 0 Permanent Fast Mana GC, 0 MLD, 0 Combo 2 carte — tematico' },
  { b: 2, name: 'Battlecruiser', pace: '~8 turni', color: '#4ade80', rules: '0 Game Changers, 0 Permanent Fast Mana GC, 0 MLD, 0 Combo 2 carte — Commander classico' },
  { b: 3, name: 'Clash', pace: '~7 turni', color: '#fbbf24', rules: 'Max 3 Game Changers, 0 Permanent Fast Mana GC, 0 Combo 2 carte, 0 MLD' },
  { b: 4, name: 'High-Power', pace: '~5 turni', color: '#f97316', rules: 'Max 6 Game Changers, max 3 Permanent Fast Mana GC, Combo 2 carte & Turni Extra OK, 0 MLD' },
  { b: 5, name: 'Unlimited', pace: 'Qualsiasi', color: '#f43f5e', rules: 'Nessun limite: Game Changers, Permanent Fast Mana, MLD, combo e cEDH tutti consentiti' },
];

export const DeckBracketTab: React.FC<DeckBracketTabProps> = ({
  deck,
  gcSet,
  onRefreshGc,
  comboScan: externalComboScan,
  comboLoading: externalComboLoading,
  onRefreshCombos,
  onOpenCombos,
}) => {
  const [refreshing, setRefreshing] = useState(false);
  const [localComboScan, setLocalComboScan] = useState<DeckComboScanResult | null>(null);
  const [localComboLoading, setLocalComboLoading] = useState(false);

  const usesExternalScan = externalComboScan !== undefined || externalComboLoading !== undefined;
  const comboScan = usesExternalScan ? externalComboScan ?? null : localComboScan;
  const comboLoading = usesExternalScan ? Boolean(externalComboLoading) : localComboLoading;

  const deckComboSig = useMemo(() => getDeckComboSignature(deck), [deck]);

  useEffect(() => {
    if (usesExternalScan) return;
    let alive = true;
    setLocalComboLoading(true);
    findDeckCombosSpellbook(deck, false)
      .then((res) => {
        if (alive) setLocalComboScan(res);
      })
      .catch(() => {
        if (alive) setLocalComboScan(null);
      })
      .finally(() => {
        if (alive) setLocalComboLoading(false);
      });
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [deckComboSig, usesExternalScan]);

  const report = useMemo(
    () =>
      evaluateCommanderBracket(
        deck,
        gcSet,
        comboScan?.included ?? getCachedLiveCombosForBracket(deck)
      ),
    [deck, gcSet, comboScan]
  );

  const extraMultiCardCombosCount = useMemo(() => {
    const included = comboScan?.included || [];
    return included.filter((c) => c.cards.length + (c.requiresCount ?? 0) >= 3).length;
  }, [comboScan]);

  const mountedRef = useRef(true);
  const deckIdRef = useRef(deck.id);
  const refreshReqRef = useRef(0);

  useEffect(() => {
    deckIdRef.current = deck.id;
  }, [deck.id]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const handleForceRefresh = async () => {
    if (refreshing) return;
    const startDeckId = deck.id;
    const reqId = ++refreshReqRef.current;
    setRefreshing(true);
    try {
      const [gcRes, scanRes] = await Promise.allSettled([
        fetchOfficialGameChangers(true),
        findDeckCombosSpellbook(deck, true),
      ]);
      if (!mountedRef.current || deckIdRef.current !== startDeckId || refreshReqRef.current !== reqId) return;
      if (gcRes.status === 'fulfilled') onRefreshGc(gcRes.value);
      if (scanRes.status === 'fulfilled') {
        if (onRefreshCombos) onRefreshCombos(scanRes.value);
        else setLocalComboScan(scanRes.value);
      }
    } finally {
      if (mountedRef.current && refreshReqRef.current === reqId) setRefreshing(false);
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
              Stima Commander Brackets (WotC Update 14 Dic 2026)
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <h2
                className="font-display text-2xl sm:text-3xl font-bold"
                style={{ color: report.accentColor }}
              >
                {report.title}
              </h2>
              {report.hasBannedCards && (
                <span className="px-2.5 py-1 rounded-lg bg-rose-600/90 text-white text-[11px] font-bold uppercase tracking-wide">
                  Non Legale ({report.bannedCards.length} Bandite)
                </span>
              )}
            </div>
            <p className="text-sm text-slate-300">{report.subtitle}</p>
            <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-black/40 border border-white/15 text-xs text-slate-200 mt-1">
              ⏱ Partite tipiche: <strong>{report.pace}</strong>
            </div>
          </div>

          <div className="text-right phone:text-left space-y-1.5 text-xs">
            <div className="text-slate-400">
              Database Game Changers:{' '}
              <strong className={report.isLiveGcSynced ? 'text-emerald-300' : 'text-amber-300'}>
                {report.isLiveGcSynced
                  ? `✓ Live Scryfall (${report.gcDatabaseCount} carte)`
                  : `Fallback (${report.gcDatabaseCount} carte)`}
              </strong>
            </div>
            <div className="text-slate-400">
              Database Combo:{' '}
              {comboLoading ? (
                <strong className="text-purple-300 inline-flex items-center gap-1">
                  <Loader2 className="w-3 h-3 animate-spin" /> Scansione Spellbook...
                </strong>
              ) : comboScan?.source === 'spellbook-live' ? (
                <strong className="text-emerald-300">✓ Live Commander Spellbook</strong>
              ) : comboScan?.source === 'local-fallback' ? (
                <strong className="text-amber-300">Fallback locale</strong>
              ) : (
                <strong className="text-slate-300">Database locale (premi Aggiorna)</strong>
              )}
            </div>
            <button
              type="button"
              disabled={refreshing || comboLoading}
              onClick={handleForceRefresh}
              className="px-3 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 disabled:opacity-60 text-slate-200 text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${refreshing || comboLoading ? 'animate-spin' : ''}`} />
              Aggiorna Game Changers &amp; Combo
            </button>
          </div>
        </div>

        {/* Visual 1 -> 5 Scale Bar */}
        <div className="flex overflow-x-auto pb-1 lg:grid lg:grid-cols-5 lg:overflow-visible lg:pb-0 av-scroll-tabs gap-2 pt-2">
          {BRACKET_SCALE.map((item) => {
            const active = item.b === report.bracket;
            return (
              <div
                key={item.b}
                className={`p-2.5 flex-1 min-w-[112px] lg:min-w-0 rounded-xl border text-center transition ${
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
          <p className="text-[11px] text-slate-500">
            B3 Clash: max 3 (0 Fast Mana GC) · B4 High-Power: max 6 (max 3 Fast Mana GC) · Rilevati {report.permanentFastManaGc.length} Permanent Fast Mana GC
          </p>
          <div className="flex flex-wrap gap-1.5">
            {report.gameChangers.length ? (
              report.gameChangers.map((c) => {
                const isFastMana = isPermanentFastManaGameChanger(c);
                return (
                  <span
                    key={c}
                    className={`px-2 py-0.5 rounded text-xs inline-flex items-center gap-1 ${
                      isFastMana
                        ? 'bg-orange-500/20 border border-orange-400/35 text-orange-200'
                        : 'bg-amber-500/15 text-amber-200'
                    }`}
                    title={isFastMana ? 'Permanent Fast Mana GC (vietato in B1–B3, max 3 in B4)' : undefined}
                  >
                    {isFastMana && <span aria-hidden="true">⚡</span>}
                    {c}
                  </span>
                );
              })
            ) : (
              <span className="text-xs text-slate-500">Nessuna rilevata</span>
            )}
          </div>
        </div>

        <div className="vault-panel rounded-2xl p-4 space-y-2">
          <h3 className="text-xs font-bold text-rose-300 uppercase">
            💥 Mass Land Denial ({report.mldCards.length})
          </h3>
          <p className="text-[11px] text-slate-500">Consentita solo in Bracket 5 (Unlimited)</p>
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
          <p className="text-[11px] text-slate-500">Solo informativo (tetti numerici rimossi da WotC)</p>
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
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-xs font-bold text-purple-300 uppercase flex items-center gap-1.5">
              ♾️ Combo a 2 Carte ({report.twoCardCombos.length})
              {comboLoading && <Loader2 className="w-3 h-3 animate-spin text-purple-400" />}
            </h3>
            {onOpenCombos && (
              <button
                type="button"
                onClick={onOpenCombos}
                className="text-[11px] text-purple-300 hover:underline font-semibold cursor-pointer mobile-tablet:py-1.5 mobile-tablet:px-1"
              >
                Vedi tutte su Spellbook →
              </button>
            )}
          </div>
          <p className="text-[11px] text-slate-500">
            {comboLoading
              ? 'Scansione automatica su Commander Spellbook (35.000+ combo)...'
              : comboScan?.source === 'spellbook-live'
              ? 'Rilevate automaticamente tramite Commander Spellbook'
              : comboScan?.source === 'local-fallback'
              ? 'Rilevate tramite database locale (Spellbook non raggiungibile)'
              : 'Database locale integrato (premi "Aggiorna" per interrogare Commander Spellbook)'}
          </p>
          <div className="space-y-1.5 max-h-60 overflow-y-auto pr-0.5 av-untrap-scroll">
            {comboLoading && report.twoCardCombos.length === 0 ? (
              <div className="py-3 flex items-center gap-2 text-xs text-slate-400">
                <Loader2 className="w-3.5 h-3.5 animate-spin text-purple-400" />
                Ricerca combo a 2 carte in corso...
              </div>
            ) : report.twoCardCombos.length ? (
              report.twoCardCombos.map((cb, idx) => (
                <div key={idx} className="p-2 rounded-lg bg-purple-500/15 border border-purple-500/20 text-xs text-purple-100 space-y-0.5">
                  <div className="flex items-start justify-between gap-1.5">
                    {sanitizeExternalUrl(cb.url) ? (
                      <a
                        href={sanitizeExternalUrl(cb.url)}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="font-semibold hover:text-white inline-flex items-center gap-1 leading-snug"
                      >
                        {cb.cards.join(' + ')}
                        <ExternalLink className="w-2.5 h-2.5 shrink-0 opacity-70" />
                      </a>
                    ) : (
                      <span className="font-semibold leading-snug">{cb.cards.join(' + ')}</span>
                    )}
                    <span
                      className={`px-1.5 py-0.5 rounded text-[9px] font-bold uppercase shrink-0 ${
                        cb.tier === 'banned'
                          ? 'bg-red-600 text-white'
                          : cb.tier === 'cedh'
                          ? 'bg-rose-600 text-white'
                          : cb.tier === 'early'
                          ? 'bg-orange-500 text-white'
                          : cb.tier === 'late'
                          ? 'bg-amber-500/30 text-amber-200'
                          : 'bg-sky-500/25 text-sky-200'
                      }`}
                    >
                      {cb.tier === 'banned'
                        ? 'Bannata · Non legale'
                        : cb.tier === 'cedh'
                        ? 'cEDH · B4–5'
                        : cb.tier === 'early'
                        ? `Veloce · ${cb.bracketLabel || 'B4–5'}`
                        : cb.tier === 'late'
                        ? `2-Carte · ${cb.bracketLabel || 'B4–5'}`
                        : cb.bracketLabel || 'B1–5'}
                    </span>
                  </div>
                  <div className="text-[10px] text-purple-300">{cb.description}</div>
                </div>
              ))
            ) : (
              <span className="text-xs text-slate-500">Nessuna combo a 2 carte rilevata</span>
            )}
          </div>
          {!comboLoading && extraMultiCardCombosCount > 0 && (
            <div className="pt-1 border-t border-slate-800/80 text-[11px] text-slate-400 flex items-center justify-between gap-2">
              <span>
                + <strong className="text-purple-200">{extraMultiCardCombosCount}</strong> combo da 3+ carte nel mazzo
              </span>
              {onOpenCombos && (
                <button
                  type="button"
                  onClick={onOpenCombos}
                  className="text-indigo-300 hover:underline font-semibold cursor-pointer"
                >
                  Apri tab Combo
                </button>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Rule 0 Reference Table */}
      <section className="vault-panel rounded-2xl p-5 space-y-3">
        <h3 className="font-display text-sm font-bold text-white flex items-center gap-2">
          <ScrollText className="w-4 h-4 text-indigo-400" /> Guida Rapida ai 5 Commander Bracket (Rule 0)
        </h3>
        <div tabIndex={0} role="region" aria-label="Guida Commander Bracket Rule 0" className="overflow-x-auto av-table-scroll">
          <table className="w-full text-xs text-left">
            <thead className="border-b border-slate-800 text-slate-400">
              <tr>
                <th className="py-2 pr-3 whitespace-nowrap">Bracket</th>
                <th className="py-2 px-3 whitespace-nowrap">Ritmo</th>
                <th className="py-2 pl-3 mobile-tablet:min-w-[260px]">Linee Guida Principali</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/70">
              {BRACKET_SCALE.map((row) => (
                <tr key={row.b} className={row.b === report.bracket ? 'bg-white/5' : ''}>
                  <td className="py-2 pr-3 font-bold whitespace-nowrap" style={{ color: row.color }}>
                    B{row.b} — {row.name}
                  </td>
                  <td className="py-2 px-3 text-slate-300 font-mono whitespace-nowrap">{row.pace}</td>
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

import React, { useEffect, useMemo, useState } from 'react';
import { X, Info, Search } from 'lucide-react';
import type { DeckRecord } from '../types/mtg';
import {
  computeDeckPlayabilityReport,
  computeInteractiveFloodScrew,
} from '../lib/analytics';
import { MANA_COLOR_NAMES, ManaCost, ManaPip } from './ManaSymbol';
import {
  GroupedPercentageBars,
  MultiStackedBarChart,
  ScatterPlotChart,
  StackedBarChart,
} from './SvgCharts';

interface DeckPlayabilityTabProps {
  deck: DeckRecord;
}

type MetricKey = 'power' | 'tipping' | 'efficiency' | 'impact' | 'score' | 'playability';

export const DeckPlayabilityTab: React.FC<DeckPlayabilityTabProps> = ({ deck }) => {
  const [onTheDraw, setOnTheDraw] = useState(false);
  const [includeNonLandRamp, setIncludeNonLandRamp] = useState(true);

  // Interactive Flood & Screw simulator controls
  const [missCount, setMissCount] = useState(1);
  const [targetLands, setTargetLands] = useState(4);
  const [excessCount, setExcessCount] = useState(2);
  const [excessTurn, setExcessTurn] = useState(5);

  // Per-card table filters
  const [cardSearch, setCardSearch] = useState('');
  const [cardFilter, setCardFilter] = useState<'all' | 'spells' | 'critical' | 'lands'>('spells');
  const [cardSort, setCardSort] = useState<'prob_asc' | 'prob_desc' | 'impact_desc' | 'cmc_asc' | 'name_asc'>('prob_asc');

  // Metric Detail Modal
  const [metricModal, setMetricModal] = useState<MetricKey | null>(null);

  useEffect(() => {
    if (!metricModal) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMetricModal(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [metricModal]);

  const report = useMemo(
    () => computeDeckPlayabilityReport(deck, { onTheDraw, includeNonLandRamp }),
    [deck, onTheDraw, includeNonLandRamp]
  );

  const floodScrew = useMemo(
    () =>
      computeInteractiveFloodScrew(
        report.totalDeckCards,
        report.effectiveManaSources,
        missCount,
        targetLands,
        excessCount,
        excessTurn,
        onTheDraw
      ),
    [report.totalDeckCards, report.effectiveManaSources, missCount, targetLands, excessCount, excessTurn, onTheDraw]
  );

  const filteredRows = useMemo(() => {
    const q = cardSearch.trim().toLowerCase();
    return report.cardRows
      .filter((r) => {
        if (q && !r.name.toLowerCase().includes(q)) return false;
        if (cardFilter === 'spells' && r.isLand) return false;
        if (cardFilter === 'critical' && (r.isLand || r.probOnCurve >= 65)) return false;
        if (cardFilter === 'lands' && !r.isLand) return false;
        return true;
      })
      .sort((a, b) => {
        if (cardSort === 'prob_asc') return a.probOnCurve - b.probOnCurve;
        if (cardSort === 'prob_desc') return b.probOnCurve - a.probOnCurve;
        if (cardSort === 'impact_desc') return b.impact - a.impact;
        if (cardSort === 'cmc_asc') return a.cmc - b.cmc || a.name.localeCompare(b.name);
        return a.name.localeCompare(b.name);
      });
  }, [report.cardRows, cardSearch, cardFilter, cardSort]);

  const metricCards: Array<{ key: MetricKey; icon: string; label: string; value: string; sub: string; color: string }> = [
    {
      key: 'power',
      icon: '⚡',
      label: 'Power Level',
      value: `${report.powerScore}/10`,
      sub: report.powerLabel,
      color: 'text-indigo-300',
    },
    {
      key: 'tipping',
      icon: '⚖️',
      label: 'Tipping Point',
      value: `CMC ${report.tippingPointCmc}`,
      sub: '≥65% Impact cumulato',
      color: 'text-amber-300',
    },
    {
      key: 'efficiency',
      icon: '⏱️',
      label: 'Efficiency',
      value: `${report.efficiencyScore}/10`,
      sub: `CMC medio ${report.avgCmc.toFixed(2)}`,
      color: 'text-sky-300',
    },
    {
      key: 'impact',
      icon: '💥',
      label: 'Impact Totale',
      value: String(report.totalImpact),
      sub: `${report.totalNonLands} magie`,
      color: 'text-purple-300',
    },
    {
      key: 'score',
      icon: '🎯',
      label: 'EDH Score',
      value: `${report.edhScore}/1000`,
      sub: 'Indice combinato',
      color: 'text-emerald-300',
    },
    {
      key: 'playability',
      icon: '🕹️',
      label: 'Avg Playability',
      value: `${report.avgOnCurveProb}%`,
      sub: `${report.effectiveManaSources} fonti effettive`,
      color: 'text-white',
    },
  ];

  const colorHex: Record<'W' | 'U' | 'B' | 'R' | 'G', string> = {
    W: '#f8e7b9',
    U: '#60a5fa',
    B: '#a78bfa',
    R: '#f87171',
    G: '#4ade80',
  };

  return (
    <div className="space-y-5">
      {/* Top Analysis Controls */}
      <div className="vault-panel rounded-2xl p-4 flex flex-wrap items-center justify-between gap-3 text-xs">
        <div className="flex flex-wrap items-center gap-3">
          <div className="inline-flex rounded-xl bg-slate-900 p-1 border border-slate-800">
            <button
              type="button"
              onClick={() => setOnTheDraw(false)}
              className={`px-3 py-1 rounded-lg font-semibold cursor-pointer ${
                !onTheDraw ? 'bg-indigo-600 text-white' : 'text-slate-400'
              }`}
            >
              On the Play
            </button>
            <button
              type="button"
              onClick={() => setOnTheDraw(true)}
              className={`px-3 py-1 rounded-lg font-semibold cursor-pointer ${
                onTheDraw ? 'bg-indigo-600 text-white' : 'text-slate-400'
              }`}
            >
              On the Draw (+1 carta)
            </button>
          </div>

          <label className="flex items-center gap-2 text-slate-200 cursor-pointer select-none">
            <input
              type="checkbox"
              checked={includeNonLandRamp}
              onChange={(e) => setIncludeNonLandRamp(e.target.checked)}
              className="accent-emerald-500"
            />
            <span>
              Includi Produttori Mana Non-Terra ({report.nonLandManaProducers} rilevati × 0.65)
            </span>
          </label>
        </div>

        <span className="text-[11px] text-slate-400">
          Terre: <strong className="text-white">{report.totalLands}</strong> • Fonti effettive:{' '}
          <strong className="text-emerald-300">{report.effectiveManaSources}</strong>
        </span>
      </div>

      {/* 6 Clickable EDHPowerLevel Metric Cards */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
        {metricCards.map((m) => (
          <button
            key={m.key}
            type="button"
            onClick={() => setMetricModal(m.key)}
            className="vault-panel rounded-2xl p-4 text-left hover:border-indigo-400/60 transition group cursor-pointer"
          >
            <div className="flex items-center justify-between text-[11px] text-slate-400">
              <span>
                {m.icon} {m.label}
              </span>
              <Info className="w-3 h-3 opacity-50 group-hover:opacity-100 text-indigo-300" />
            </div>
            <div className={`text-xl sm:text-2xl font-bold mt-1 ${m.color}`}>{m.value}</div>
            <div className="text-[10px] text-slate-400 truncate">{m.sub}</div>
          </button>
        ))}
      </div>

      {/* Interactive Flood & Screw Simulator */}
      <section className="vault-panel rounded-2xl p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="font-display text-base font-bold text-white">
            🌊 Simulatore Interattivo Mana Screw vs Flood
          </h2>
          <div className="text-xs text-slate-400">
            Mano 7 tenibile (2–4 terre):{' '}
            <strong className="text-emerald-300">{report.probKeepableOpening}%</strong> • 3 terre T3:{' '}
            <strong className="text-sky-300">{report.prob3LandsByT3}%</strong>
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
          <div className="p-3 rounded-xl bg-rose-500/10 border border-rose-500/25 flex flex-wrap items-center gap-2">
            <span className="text-rose-200 font-semibold">Mana Screw:</span>
            <span className="text-slate-300">mancare</span>
            <select
              value={missCount}
              onChange={(e) => setMissCount(Number(e.target.value))}
              className="px-2 py-1 rounded-lg bg-slate-900 border border-slate-700 text-white"
            >
              {[1, 2, 3, 4].map((v) => (
                <option key={v} value={v}>
                  {v}+
                </option>
              ))}
            </select>
            <span className="text-slate-300">land drop entro terra</span>
            <select
              value={targetLands}
              onChange={(e) => setTargetLands(Number(e.target.value))}
              className="px-2 py-1 rounded-lg bg-slate-900 border border-slate-700 text-white"
            >
              {[3, 4, 5, 6, 7].map((v) => (
                <option key={v} value={v}>
                  {v}ª
                </option>
              ))}
            </select>
            <strong className="ml-auto text-rose-300 font-mono">{floodScrew.screwPct}%</strong>
          </div>

          <div className="p-3 rounded-xl bg-amber-500/10 border border-amber-500/25 flex flex-wrap items-center gap-2">
            <span className="text-amber-200 font-semibold">Mana Flood:</span>
            <span className="text-slate-300">pescare</span>
            <select
              value={excessCount}
              onChange={(e) => setExcessCount(Number(e.target.value))}
              className="px-2 py-1 rounded-lg bg-slate-900 border border-slate-700 text-white"
            >
              {[1, 2, 3, 4].map((v) => (
                <option key={v} value={v}>
                  +{v}
                </option>
              ))}
            </select>
            <span className="text-slate-300">terre extra entro Turno</span>
            <select
              value={excessTurn}
              onChange={(e) => setExcessTurn(Number(e.target.value))}
              className="px-2 py-1 rounded-lg bg-slate-900 border border-slate-700 text-white"
            >
              {[3, 4, 5, 6, 7, 8].map((v) => (
                <option key={v} value={v}>
                  T{v}
                </option>
              ))}
            </select>
            <strong className="ml-auto text-amber-300 font-mono">{floodScrew.floodPct}%</strong>
          </div>
        </div>

        {/* 3-segment visual bar */}
        <div className="space-y-1.5">
          <div className="h-4 w-full rounded-full overflow-hidden flex bg-slate-900 border border-slate-800">
            <div
              style={{ width: `${floodScrew.screwPct}%` }}
              className="bg-rose-500/80 transition-all duration-300"
              title={`Screw: ${floodScrew.screwPct}%`}
            />
            <div
              style={{ width: `${floodScrew.sweetSpotPct}%` }}
              className="bg-emerald-500/80 transition-all duration-300"
              title={`Sweet Spot: ${floodScrew.sweetSpotPct}%`}
            />
            <div
              style={{ width: `${floodScrew.floodPct}%` }}
              className="bg-amber-500/80 transition-all duration-300"
              title={`Flood: ${floodScrew.floodPct}%`}
            />
          </div>
          <div className="flex justify-between text-[11px] font-semibold">
            <span className="text-rose-300">Screw: {floodScrew.screwPct}%</span>
            <span className="text-emerald-300">Sweet Spot: {floodScrew.sweetSpotPct}%</span>
            <span className="text-amber-300">Flood: {floodScrew.floodPct}%</span>
          </div>
        </div>
      </section>

      {/* 4 Analytics Charts Grid (v1 parity!) */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
        <section className="vault-panel rounded-2xl p-5 space-y-3">
          <h3 className="font-display text-sm font-bold text-white">
            1. Concentrazione &quot;Impact&quot; per CMC (Tipping Point evidenziato)
          </h3>
          <StackedBarChart
            data={report.impactByCmc.map((b) => ({
              label: b.label,
              primary: b.impact,
              highlight: b.isTipping,
            }))}
            primaryColor="#818cf8"
            highlightColor="#fbbf24"
          />
        </section>

        <section className="vault-panel rounded-2xl p-5 space-y-3">
          <h3 className="font-display text-sm font-bold text-white">
            2. Impact per Carta vs CMC (Verde ≥78%, Giallo ≥58%, Rosso &lt;58%)
          </h3>
          <ScatterPlotChart points={report.scatterPoints} xLabel="CMC" yLabel="Impact" />
        </section>

        <section className="vault-panel rounded-2xl p-5 space-y-3">
          <h3 className="font-display text-sm font-bold text-white">
            3. % Simboli di Mana vs % Produttori
          </h3>
          <GroupedPercentageBars
            items={report.pipVsSourcePct.map((p) => ({
              label: MANA_COLOR_NAMES[p.colorKey] || p.colorKey,
              icon: <ManaPip symbol={p.colorKey} size="sm" />,
              color: colorHex[p.colorKey],
              pipPct: p.pipPct,
              sourcePct: p.sourcePct,
            }))}
          />
        </section>

        <section className="vault-panel rounded-2xl p-5 space-y-3">
          <h3 className="font-display text-sm font-bold text-white">
            4. Curva di Mana per Tipo di Carta
          </h3>
          <MultiStackedBarChart
            data={report.curveBy4Types.map((b) => ({
              label: b.label,
              segments: [
                { key: 'Creature', value: b.creature, color: '#818cf8' },
                { key: 'Istantanei', value: b.instant, color: '#38bdf8' },
                { key: 'Stregonerie', value: b.sorcery, color: '#f472b6' },
                { key: 'Altro', value: b.other, color: '#34d399' },
              ],
            }))}
          />
          <div className="flex flex-wrap gap-3 text-[10px] text-slate-400">
            <span className="flex items-center gap-1"><span className="w-2 h-2 rounded bg-indigo-400" /> Creature</span>
            <span className="flex items-center gap-1"><span className="w-2 h-2 rounded bg-sky-400" /> Istantanei</span>
            <span className="flex items-center gap-1"><span className="w-2 h-2 rounded bg-pink-400" /> Stregonerie</span>
            <span className="flex items-center gap-1"><span className="w-2 h-2 rounded bg-emerald-400" /> Altro</span>
          </div>
        </section>
      </div>

      {/* Full 7-Column Playability Card Table with Search, Filter & Sort */}
      <section className="vault-panel rounded-2xl p-5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="font-display text-base font-bold text-white">
            Tabella Giocabilità Carta per Carta ({filteredRows.length})
          </h3>
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={cardSearch}
                onChange={(e) => setCardSearch(e.target.value)}
                placeholder="Cerca carta..."
                className="pl-8 pr-3 py-1.5 rounded-lg bg-slate-900 border border-slate-700 text-white w-44"
              />
            </div>
            <select
              value={cardFilter}
              onChange={(e) => setCardFilter(e.target.value as typeof cardFilter)}
              className="px-2.5 py-1.5 rounded-lg bg-slate-900 border border-slate-700 text-slate-200"
            >
              <option value="all">Tutte</option>
              <option value="spells">Solo Magie Non-Terra</option>
              <option value="critical">Critiche (&lt; 65%)</option>
              <option value="lands">Solo Terre</option>
            </select>
            <select
              value={cardSort}
              onChange={(e) => setCardSort(e.target.value as typeof cardSort)}
              className="px-2.5 py-1.5 rounded-lg bg-slate-900 border border-slate-700 text-slate-200"
            >
              <option value="prob_asc">Playability ↑ (più critiche)</option>
              <option value="prob_desc">Playability ↓</option>
              <option value="impact_desc">Impact ↓</option>
              <option value="cmc_asc">CMC ↑</option>
              <option value="name_asc">Nome A–Z</option>
            </select>
          </div>
        </div>

        <div className="overflow-x-auto max-h-[460px]">
          <table className="w-full text-xs text-left">
            <thead className="border-b border-slate-800 text-slate-400 sticky top-0 bg-[#121521]">
              <tr>
                <th className="py-2 pr-2">Qtà</th>
                <th className="py-2 px-2">Carta</th>
                <th className="py-2 px-2">Costo</th>
                <th className="py-2 px-2 text-center">💥 Impact</th>
                <th className="py-2 px-2 text-right">🕹️ Playability</th>
                <th className="py-2 px-2">Fonti Colore (Reali / Cons.)</th>
                <th className="py-2 pl-2 text-right">Prob. Pesca (T#)</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/70">
              {filteredRows.map((r) => (
                <tr key={r.name} className="hover:bg-white/5">
                  <td className="py-2 pr-2 font-mono text-slate-400">{r.qty}x</td>
                  <td className="py-2 px-2 font-medium text-slate-100">{r.name}</td>
                  <td className="py-2 px-2">
                    <ManaCost cost={r.manaCost} size="xs" />
                  </td>
                  <td className="py-2 px-2 text-center font-mono text-purple-300 font-semibold">
                    {r.impact.toFixed(1)}
                  </td>
                  <td className="py-2 px-2 text-right font-mono font-bold">
                    <span
                      className={
                        r.status === 'ottima'
                          ? 'text-emerald-300'
                          : r.status === 'buona'
                          ? 'text-amber-300'
                          : 'text-rose-300'
                      }
                    >
                      {r.probOnCurve}%
                    </span>
                  </td>
                  <td className="py-2 px-2">
                    <div className="flex flex-wrap gap-1.5">
                      {(['W', 'U', 'B', 'R', 'G'] as const)
                        .filter((c) => r.pips[c] > 0)
                        .map((c) => {
                          const real = r.colorSourcesReal[c];
                          const rec = r.colorSourcesRec[c];
                          const ok = real >= rec;
                          return (
                            <span
                              key={c}
                              className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-mono ${
                                ok ? 'bg-emerald-500/15 text-emerald-300' : 'bg-rose-500/15 text-rose-300'
                              }`}
                            >
                              <ManaPip symbol={c} size="xs" />
                              {real}/{rec}
                            </span>
                          );
                        })}
                    </div>
                  </td>
                  <td className="py-2 pl-2 text-right font-mono text-slate-300">
                    {r.probDrawByTurn}% <span className="text-slate-500">(T{r.turnToCast})</span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      {/* Interactive Metric Detail Modal (6-tab switcher!) */}
      {metricModal && (
        <div className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="vault-panel max-w-2xl w-full rounded-2xl p-5 space-y-4 text-xs">
            <div className="flex items-center justify-between border-b border-slate-800 pb-3">
              <h3 className="font-display text-lg font-bold text-white">Dettaglio Metriche EDHPowerLevel</h3>
              <button type="button" onClick={() => setMetricModal(null)} className="text-slate-400 hover:text-white">
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="flex flex-wrap gap-1.5">
              {metricCards.map((m) => (
                <button
                  key={m.key}
                  type="button"
                  onClick={() => setMetricModal(m.key)}
                  className={`px-2.5 py-1.5 rounded-lg font-semibold cursor-pointer ${
                    metricModal === m.key ? 'bg-indigo-600 text-white' : 'bg-slate-900 text-slate-400'
                  }`}
                >
                  {m.icon} {m.label}
                </button>
              ))}
            </div>

            <div className="p-4 rounded-xl bg-slate-900/80 border border-slate-800 space-y-3 leading-relaxed text-slate-300">
              {metricModal === 'power' && (
                <>
                  <div className="text-lg font-bold text-indigo-300">⚡ Power Level: {report.powerScore}/10 ({report.powerLabel})</div>
                  <p>Combina Efficiency ({report.efficiencyScore}), densità di Ramp ({report.rampCount}), Pescaggio ({report.drawCount}), Interazione ({report.removalCount + report.counterCount}) e Impact medio per carta.</p>
                </>
              )}
              {metricModal === 'tipping' && (
                <>
                  <div className="text-lg font-bold text-amber-300">⚖️ Tipping Point: CMC {report.tippingPointCmc}</div>
                  <p>È il costo di mana entro il quale il mazzo concentra almeno il <strong>65%</strong> del suo Impact totale non-terra. Più è basso (CMC 3–4), più il mazzo entra a regime velocemente.</p>
                </>
              )}
              {metricModal === 'efficiency' && (
                <>
                  <div className="text-lg font-bold text-sky-300">⏱️ Efficiency: {report.efficiencyScore}/10</div>
                  <p>Misura quanto snella è la curva (CMC medio {report.avgCmc.toFixed(2)}) rispetto alla giocabilità media in curva ({report.avgOnCurveProb}%).</p>
                </>
              )}
              {metricModal === 'impact' && (
                <>
                  <div className="text-lg font-bold text-purple-300">💥 Impact Totale: {report.totalImpact}</div>
                  <div className="font-semibold text-white pt-1">Top 5 Carte per Impact:</div>
                  <div className="space-y-1">
                    {report.topImpactCards.map((c) => (
                      <div key={c.name} className="flex justify-between px-2 py-1 rounded bg-slate-950">
                        <span>{c.name} (CMC {c.cmc})</span>
                        <strong className="text-purple-300">{c.impact}</strong>
                      </div>
                    ))}
                  </div>
                </>
              )}
              {metricModal === 'score' && (
                <>
                  <div className="text-lg font-bold text-emerald-300">🎯 EDH Score: {report.edhScore} / 1000</div>
                  <p>Punteggio normalizzato su base 1000 per confrontare rapidamente mazzi di archetipi diversi.</p>
                </>
              )}
              {metricModal === 'playability' && (
                <>
                  <div className="text-lg font-bold text-white">🕹️ Avg Playability: {report.avgOnCurveProb}%</div>
                  <div className="font-semibold text-rose-300 pt-1">4 Carte più Critiche in Curva:</div>
                  <div className="space-y-1">
                    {report.worstPlayabilityCards.map((c) => (
                      <div key={c.name} className="flex justify-between px-2 py-1 rounded bg-slate-950">
                        <span>{c.name} (CMC {c.cmc})</span>
                        <strong className="text-rose-300">{c.probOnCurve}%</strong>
                      </div>
                    ))}
                  </div>
                </>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

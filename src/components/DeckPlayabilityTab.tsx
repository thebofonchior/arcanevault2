import React, { useEffect, useMemo, useState } from 'react';
import { X, Info, Search, Loader2, Sparkles } from 'lucide-react';
import type { DeckRecord } from '../types/mtg';
import {
  FORMAT_RULES,
  computeDeckPlayabilityReport,
  computeInteractiveFloodScrew,
  recommendedSourcesForPips,
  type DeckPlayabilityReport,
} from '../lib/analytics';
import { getDeckComboSignature } from '../lib/spellbookCombos';
import {
  applyAnalyticsMetadataToDeck,
  fetchMissingAnalyticsMetadata,
  type AnalyticsCardMetadata,
} from '../lib/scryfall';
import { MANA_COLOR_NAMES, ManaCost, ManaPip } from './ManaSymbol';
import {
  GroupedPercentageBars,
  MultiStackedBarChart,
  ScatterPlotChart,
  StackedBarChart,
} from './SvgCharts';
import { FocusTrapDialog } from './FocusTrapDialog';

interface DeckPlayabilityTabProps {
  deck: DeckRecord;
  precomputedReport?: DeckPlayabilityReport;
}

type MetricKey = 'power' | 'tipping' | 'efficiency' | 'impact' | 'score' | 'playability';

export const DeckPlayabilityTab: React.FC<DeckPlayabilityTabProps> = ({
  deck,
  precomputedReport,
}) => {
  // In multiplayer Commander-family formats every player draws on Turn 1 (7 + T cards seen, matching analytics.ts)
  const defaultOnTheDraw =
    deck.format === 'Commander' ||
    deck.format === 'Pauper Commander' ||
    deck.format === 'Oathbreaker';
  const [onTheDraw, setOnTheDraw] = useState(() => defaultOnTheDraw);
  const [includeNonLandRamp, setIncludeNonLandRamp] = useState(true);

  useEffect(() => {
    setOnTheDraw(defaultOnTheDraw);
  }, [deck.id, defaultOnTheDraw]);

  // Auto-hydrate missing Scryfall EDHREC rank / USD price / produced_mana / reserved metadata
  const [metaMap, setMetaMap] = useState<Map<string, AnalyticsCardMetadata>>(() => new Map());
  const [hydratingMeta, setHydratingMeta] = useState(false);

  const deckSig = useMemo(() => {
    const base = getDeckComboSignature(deck);
    const prints = [
      ...(deck.commander ? [deck.commander] : []),
      ...(deck.partnerCommander ? [deck.partnerCommander] : []),
      ...(deck.mainboard || []),
    ]
      .map((c) => `${c.scryfallId || ''}:${c.setCode || ''}:${c.collectorNumber || ''}`)
      .sort()
      .join(',');
    return `${base}#${prints}`;
  }, [deck]);

  useEffect(() => {
    setMetaMap(new Map());
  }, [deck.id]);

  useEffect(() => {
    let active = true;
    const controller = new AbortController();
    setHydratingMeta(true);
    fetchMissingAnalyticsMetadata(deck, controller.signal)
      .then((map) => {
        if (active && map.size > 0) {
          setMetaMap((prev) => {
            const merged = new Map(prev);
            for (const [k, v] of map.entries()) merged.set(k, v);
            return merged;
          });
        }
      })
      .catch(() => {
        // Fallback estimates remain active if offline
      })
      .finally(() => {
        if (active) setHydratingMeta(false);
      });
    return () => {
      active = false;
      controller.abort();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [deckSig]);

  const enrichedDeck = useMemo(
    () => (metaMap.size > 0 ? applyAnalyticsMetadataToDeck(deck, metaMap) : deck),
    [deck, metaMap]
  );

  const report = useMemo(() => {
    if (
      precomputedReport &&
      metaMap.size === 0 &&
      onTheDraw === defaultOnTheDraw &&
      includeNonLandRamp === true
    ) {
      return precomputedReport;
    }
    return computeDeckPlayabilityReport(enrichedDeck, { onTheDraw, includeNonLandRamp });
  }, [precomputedReport, metaMap.size, enrichedDeck, onTheDraw, defaultOnTheDraw, includeNonLandRamp]);

  // Interactive Flood & Screw simulator controls (aligned with edhpowerlevel.com)
  const defaultTarget = Math.max(2, Math.min(7, Math.ceil(report.avgCmc || 3)));
  const [screwTolerance, setScrewTolerance] = useState(2);
  const [targetLands, setTargetLands] = useState<number>(defaultTarget);
  const [floodTolerance, setFloodTolerance] = useState(2);

  useEffect(() => {
    setTargetLands(Math.max(2, Math.min(7, Math.ceil(report.avgCmc || 3))));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [deck.id]);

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

  const floodScrew = useMemo(
    () =>
      computeInteractiveFloodScrew(
        report.totalDeckCards,
        report.manaProducingLandsInLibrary,
        screwTolerance,
        targetLands,
        floodTolerance,
        targetLands,
        onTheDraw
      ),
    [report.totalDeckCards, report.manaProducingLandsInLibrary, screwTolerance, targetLands, floodTolerance, onTheDraw]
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
        if (cardSort === 'prob_asc') {
          if (a.isLand !== b.isLand) return a.isLand ? 1 : -1;
          return a.probOnCurve - b.probOnCurve;
        }
        if (cardSort === 'prob_desc') {
          if (a.isLand !== b.isLand) return a.isLand ? 1 : -1;
          return b.probOnCurve - a.probOnCurve;
        }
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
      value: report.edhScore >= 1000 ? '10+/10' : `${report.powerScore.toFixed(2)}/10`,
      sub: report.powerLabel,
      color: 'text-indigo-300',
    },
    {
      key: 'tipping',
      icon: '⚖️',
      label: 'Tipping Point',
      value: `CMC ${report.tippingPointCmc}`,
      sub: '>65% Impact non-terre',
      color: 'text-amber-300',
    },
    {
      key: 'efficiency',
      icon: '⏱️',
      label: 'Efficiency',
      value: `${report.efficiencyScore.toFixed(2)}/10`,
      sub: `CMC medio ${report.avgCmc.toFixed(2)}`,
      color: 'text-sky-300',
    },
    {
      key: 'impact',
      icon: '💥',
      label: 'Impact Totale',
      value: report.totalImpact.toFixed(1),
      sub: `Magie ${report.nonLandImpact.toFixed(0)} • Terre ${(report.totalImpact - report.nonLandImpact).toFixed(0)}`,
      color: 'text-purple-300',
    },
    {
      key: 'score',
      icon: '🎯',
      label: 'EDH Score',
      value: `${report.edhScore}/1000`,
      sub: `Impact × ${report.efficiencyMultiplier.toFixed(2)}`,
      color: 'text-emerald-300',
    },
    {
      key: 'playability',
      icon: '🕹️',
      label: 'Avg Playability',
      value: `${report.avgOnCurveProb}%`,
      sub: `${report.totalLands} terre • ${report.nonLandManaProducers} prod.`,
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

  const targetOptionLabel = (v: number) => {
    const tags: string[] = [];
    if (v === report.tippingPointCmc) tags.push('Tipping Pt');
    if (v === Math.ceil(report.avgCmc)) tags.push('CMC Medio');
    if (report.commanderCmc > 0 && v === report.commanderCmc) tags.push('Comandante');
    return tags.length ? `${v} (${tags.join(', ')})` : String(v);
  };

  return (
    <div className="space-y-5">
      {/* Top Analysis Controls */}
      <div className="vault-panel rounded-2xl p-4 flex flex-wrap items-center justify-between gap-3 text-xs">
        <div className="flex flex-wrap items-center gap-3">
          <div className="inline-flex phone:grid phone:grid-cols-2 phone:w-full rounded-xl bg-slate-900 p-1 border border-slate-800">
            <button
              type="button"
              onClick={() => setOnTheDraw(false)}
              className={`px-3 py-1 mobile-tablet:py-2 rounded-lg font-semibold cursor-pointer ${
                !onTheDraw ? 'bg-indigo-600 text-white' : 'text-slate-400'
              }`}
            >
              On the Play (1v1)
            </button>
            <button
              type="button"
              onClick={() => setOnTheDraw(true)}
              className={`px-3 py-1 mobile-tablet:py-2 rounded-lg font-semibold cursor-pointer ${
                onTheDraw ? 'bg-indigo-600 text-white' : 'text-slate-400'
              }`}
            >
              Multiplayer / Draw (pesca T1)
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
              Includi Produttori Mana Non-Terra nei colori ({report.nonLandManaProducers} rilevati)
            </span>
          </label>
        </div>

        <div className="flex flex-wrap items-center gap-3 text-[11px] text-slate-400">
          {hydratingMeta ? (
            <span className="inline-flex items-center gap-1 text-indigo-300">
              <Loader2 className="w-3 h-3 animate-spin" /> Sync EDHREC Rank &amp; prezzi USD...
            </span>
          ) : report.hasFullScryfallMeta ? (
            <span className="inline-flex items-center gap-1 text-emerald-300">
              <Sparkles className="w-3 h-3" /> Dati Scryfall/EDHREC Live
            </span>
          ) : null}
          <span>
            Terre/MDFC: <strong className="text-white">{report.totalLands}</strong> • Produttori colore:{' '}
            <strong className="text-emerald-300">{report.effectiveManaSources}</strong>
          </span>
        </div>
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
          <div>
            <h2 className="font-display text-base font-bold text-white">
              🌊 Simulatore Interattivo Mana Screw vs Flood
            </h2>
            <p className="text-[11px] text-slate-400">
              Calcolato su <strong>{report.manaProducingLandsInLibrary} terre produttrici di mana (incl. MDFC)</strong>
              {report.totalLandsInLibrary > report.manaProducingLandsInLibrary
                ? ` (${report.totalLandsInLibrary - report.manaProducingLandsInLibrary} terre utility senza mana escluse)`
                : ''}{' '}
              e <strong>{Math.max(0, report.totalDeckCards - report.manaProducingLandsInLibrary)} altre carte</strong> nel grimorio.
            </p>
          </div>
          <div className="text-xs text-slate-400">
            Mano 7 tenibile (2–4 terre):{' '}
            <strong className="text-emerald-300">{report.probKeepableOpening}%</strong>{' '}
            {(deck.format === 'Commander' ||
              deck.format === 'Pauper Commander' ||
              deck.format === 'Oathbreaker' ||
              deck.format === 'Brawl' ||
              deck.format === 'Historic Brawl') && (
              <span className="text-slate-500">
                (con 1° Mulligan free: <strong className="text-emerald-200">{report.probKeepableWithFreeMulligan}%</strong>)
              </span>
            )}{' '}
            • 3 terre T3:{' '}
            <strong className="text-sky-300">{report.prob3LandsByT3}%</strong>
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
          <div className="p-3 rounded-xl bg-rose-500/10 border border-rose-500/25 flex flex-wrap items-center gap-2">
            <span className="text-rose-200 font-semibold">🔩 Mana Screw:</span>
            <span className="text-slate-300">mancare</span>
            <select
              aria-label="Tolleranza land drop mancati Mana Screw"
              value={screwTolerance}
              onChange={(e) => setScrewTolerance(Number(e.target.value))}
              className="px-2 py-1 rounded-lg bg-slate-900 border border-slate-700 text-white"
            >
              {[1, 2, 3, 4, 5].map((v) => (
                <option key={v} value={v}>
                  {v}+
                </option>
              ))}
            </select>
            <span className="text-slate-300">land drop prima di giocare</span>
            <select
              aria-label="Obiettivo terre Mana Screw"
              value={targetLands}
              onChange={(e) => setTargetLands(Number(e.target.value))}
              className="px-2 py-1 rounded-lg bg-slate-900 border border-slate-700 text-white max-w-full min-w-0"
            >
              {[1, 2, 3, 4, 5, 6, 7, 8].map((v) => (
                <option key={v} value={v}>
                  {targetOptionLabel(v)}
                </option>
              ))}
            </select>
            <span className="text-slate-300">terre</span>
            <strong className="ml-auto text-rose-300 font-mono">{floodScrew.screwPct}%</strong>
          </div>

          <div className="p-3 rounded-xl bg-amber-500/10 border border-amber-500/25 flex flex-wrap items-center gap-2">
            <span className="text-amber-200 font-semibold">🌊 Mana Flood:</span>
            <span className="text-slate-300">avere</span>
            <select
              aria-label="Terre extra tollerate Mana Flood"
              value={floodTolerance}
              onChange={(e) => setFloodTolerance(Number(e.target.value))}
              className="px-2 py-1 rounded-lg bg-slate-900 border border-slate-700 text-white"
            >
              {[1, 2, 3, 4, 5].map((v) => (
                <option key={v} value={v}>
                  +{v}
                </option>
              ))}
            </select>
            <span className="text-slate-300">terre extra in mano al Turno</span>
            <select
              aria-label="Turno obiettivo Mana Flood"
              value={targetLands}
              onChange={(e) => setTargetLands(Number(e.target.value))}
              className="px-2 py-1 rounded-lg bg-slate-900 border border-slate-700 text-white max-w-full min-w-0"
            >
              {[1, 2, 3, 4, 5, 6, 7, 8].map((v) => (
                <option key={v} value={v}>
                  T{targetOptionLabel(v)}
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
          <div className="flex flex-wrap justify-between gap-1 text-[11px] font-semibold">
            <span className="text-rose-300">🔩 Screw: {floodScrew.screwPct}%</span>
            <span className="text-emerald-300">🍬 Sweet Spot: {floodScrew.sweetSpotPct}%</span>
            <span className="text-amber-300">🌊 Flood: {floodScrew.floodPct}%</span>
          </div>
          <p className="text-[11px] text-slate-400">
            Sweet Spot ({floodScrew.sweetSpotPct}%): pescare almeno <strong>{targetLands}</strong> terre nei primi{' '}
            <strong>{floodScrew.screwTurns}</strong> turni, senza superare{' '}
            <strong>{targetLands + floodTolerance - 1}</strong> terre entro il Turno{' '}
            <strong>{targetLands}</strong>.
          </p>
        </div>
      </section>

      {/* 4 Analytics Charts Grid */}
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
              label: `${MANA_COLOR_NAMES[p.colorKey] || p.colorKey}${p.lowProducers ? ' ⚠️' : ''}`,
              icon: <ManaPip symbol={p.colorKey} size="sm" />,
              color: colorHex[p.colorKey],
              pipPct: p.pipPct,
              sourcePct: p.sourcePct,
            }))}
          />
          {report.pipVsSourcePct.some((p) => p.lowProducers) && (
            <p className="text-[11px] text-amber-300/90">
              ⚠️ I colori contrassegnati hanno una % di produttori inferiore alla % di simboli richiesti.
            </p>
          )}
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
            <div className="relative phone:w-full">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" aria-hidden="true" />
              <input
                type="text"
                aria-label="Cerca carta nella tabella giocabilità"
                value={cardSearch}
                onChange={(e) => setCardSearch(e.target.value)}
                placeholder="Cerca carta..."
                className="pl-8 pr-3 py-1.5 rounded-lg bg-slate-900 border border-slate-700 text-white w-44 phone:w-full"
              />
            </div>
            <select
              aria-label="Filtra categoria carte giocabilità"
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
              aria-label="Ordina tabella giocabilità"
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

        <div
          tabIndex={0}
          role="region"
          aria-label="Tabella giocabilità carta per carta"
          className="overflow-x-auto max-h-[460px] mobile-tablet:max-h-none av-table-scroll"
        >
          <table className="w-full text-xs text-left">
            <thead className="border-b border-slate-800 text-slate-400 sticky top-0 mobile-tablet:top-14 z-[4] bg-[#121521]">
              <tr>
                <th className="py-2 pr-2 whitespace-nowrap">Qtà</th>
                <th className="py-2 px-2 av-sticky-col mobile-tablet:min-w-[155px]">Carta</th>
                <th className="py-2 px-2 whitespace-nowrap">Costo</th>
                <th className="py-2 px-2 text-center whitespace-nowrap">💥 Impact</th>
                <th className="py-2 px-2 text-right whitespace-nowrap">🕹️ Playability</th>
                <th className="py-2 px-2 whitespace-nowrap">Fonti Colore (Reali / Cons.)</th>
                <th className="py-2 pl-2 text-right whitespace-nowrap">Prob. Pesca (T#)</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/70">
              {filteredRows.length === 0 ? (
                <tr>
                  <td colSpan={7} className="py-8 text-center text-slate-400">
                    Nessuna carta corrisponde ai filtri selezionati.
                  </td>
                </tr>
              ) : (
                filteredRows.map((r) => {
                  const fullCost = r.manaCost || '';
                  const costTokens = (fullCost.match(/\{([^}]+)\}/g) || []).map((t) =>
                    t.slice(1, -1).toUpperCase()
                  );
                  const hasStrictColorOrHybrid = (sym: 'W' | 'U' | 'B' | 'R' | 'G' | 'C') =>
                    costTokens.some((tok) => {
                      if (tok === sym) return true;
                      if (!tok.includes('/')) return false;
                      const parts = tok.split('/');
                      if (parts.includes('P') || parts.includes('2')) return false;
                      return parts.includes(sym);
                    });
                  const karstenForC = (pips: number, turn: number) => {
                    const p = Math.ceil(pips);
                    if (p <= 0) return 0;
                    const rule = FORMAT_RULES[deck.format] || FORMAT_RULES.Commander;
                    const cmdCount = (deck.commander ? 1 : 0) + (deck.partnerCommander ? 1 : 0);
                    const formatLibSize = rule.requiresCommander
                      ? Math.max(1, rule.minMain - Math.max(1, cmdCount))
                      : rule.minMain;
                    const effectiveSize = Math.max(formatLibSize, report.totalDeckCards);
                    return recommendedSourcesForPips(p, turn, effectiveSize);
                  };
                  return (
                    <tr key={r.id} className="hover:bg-white/5">
                      <td className="py-2 pr-2 font-mono text-slate-400">
                        {r.isCommander ? '👑' : `${r.qty}x`}
                      </td>
                      <td className="py-2 px-2 font-medium text-slate-100 av-sticky-col">{r.name}</td>
                      <td className="py-2 px-2">
                        <ManaCost cost={r.manaCost} size="xs" />
                      </td>
                      <td className="py-2 px-2 text-center font-mono text-purple-300 font-semibold">
                        {r.impact.toFixed(2)}
                      </td>
                      <td className="py-2 px-2 text-right font-mono font-bold">
                        {r.isLand ? (
                          <span className="text-slate-500">—</span>
                        ) : (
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
                        )}
                      </td>
                      <td className="py-2 px-2">
                        <div className="flex flex-wrap gap-1.5">
                          {(['W', 'U', 'B', 'R', 'G'] as const)
                            .filter((c) => r.pips[c] > 0)
                            .map((c) => {
                              const real = r.colorSourcesReal[c];
                              const rec = r.colorSourcesRec[c];
                              const optionalOnly = !hasStrictColorOrHybrid(c);
                              const ok = optionalOnly || real >= rec;
                              return (
                                <span
                                  key={c}
                                  title={optionalOnly ? 'Pagabile anche con vite/mana generico (Phyrexian/2-brid)' : undefined}
                                  className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-mono ${
                                    optionalOnly
                                      ? 'bg-slate-800 text-slate-300'
                                      : ok
                                      ? 'bg-emerald-500/15 text-emerald-300'
                                      : 'bg-rose-500/15 text-rose-300'
                                  }`}
                                >
                                  <ManaPip symbol={c} size="xs" />
                                  {real}/{rec}
                                </span>
                              );
                            })}
                          {r.pips.C > 0 && (() => {
                            // report.landSources.C already includes non-land {C} sources when includeNonLandRamp is enabled
                            const realC = Math.round(report.landSources.C || 0);
                            const recC = karstenForC(r.pips.C, r.turnToCast);
                            const optionalOnly = !hasStrictColorOrHybrid('C');
                            const okC = optionalOnly || realC >= recC;
                            return (
                              <span
                                key="C"
                                title={optionalOnly ? 'Pagabile anche con 2 vite (Phyrexian {C/P})' : undefined}
                                className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-mono ${
                                  optionalOnly
                                    ? 'bg-slate-800 text-slate-300'
                                    : okC
                                    ? 'bg-emerald-500/15 text-emerald-300'
                                    : 'bg-rose-500/15 text-rose-300'
                                }`}
                              >
                                <ManaPip symbol="C" size="xs" />
                                {realC}/{recC}
                              </span>
                            );
                          })()}
                        </div>
                      </td>
                      <td className="py-2 pl-2 text-right font-mono text-slate-300">
                        {r.isCommander ? (
                          <span className="text-amber-300">Zona Cmd</span>
                        ) : (
                          <>
                            {r.probDrawByTurn}% <span className="text-slate-500">(T{r.turnToCast})</span>
                          </>
                        )}
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </section>

      {/* Interactive Metric Detail Modal (6-tab switcher!) */}
      {metricModal && (
        <FocusTrapDialog
          aria-label="Dettaglio Metriche EDHPowerLevel"
          className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-4 av-modal-backdrop"
          onClick={() => setMetricModal(null)}
        >
          <div
            className="vault-panel max-w-2xl w-full max-h-[90vh] overflow-y-auto rounded-2xl p-5 space-y-4 text-xs av-modal-panel"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between gap-2 border-b border-slate-800 pb-3">
              <h3 className="font-display text-lg font-bold text-white">Dettaglio Metriche EDHPowerLevel</h3>
              <button
                type="button"
                aria-label="Chiudi"
                onClick={() => setMetricModal(null)}
                className="text-slate-400 hover:text-white cursor-pointer av-modal-close shrink-0"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="flex flex-wrap gap-1.5 av-scroll-tabs">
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
                  <div className="text-lg font-bold text-indigo-300">
                    ⚡ Power Level: {report.edhScore >= 1000 ? '10+' : report.powerScore.toFixed(2)}/10 ({report.powerLabel})
                  </div>
                  <p>
                    Calcolato applicando la curva di scoring ufficiale di <strong>EDHPowerLevel.com</strong> sull&apos;EDH Score ({report.edhScore}/1000):{' '}
                    <code className="text-indigo-200">[0, 250, 320, 350, 380, 420, 470, 560, 760, 890, 1000]</code>.
                  </p>
                </>
              )}
              {metricModal === 'tipping' && (
                <>
                  <div className="text-lg font-bold text-amber-300">⚖️ Tipping Point: CMC {report.tippingPointCmc}</div>
                  <p>
                    È la soglia di mana entro cui puoi lanciare carte che compongono oltre il <strong>65%</strong> dell&apos;Impact totale delle magie non-terra ({report.nonLandImpact.toFixed(1)}). Più è basso (CMC 2–3), più il mazzo entra a regime velocemente.
                  </p>
                </>
              )}
              {metricModal === 'efficiency' && (
                <>
                  <div className="text-lg font-bold text-sky-300">⏱️ Efficiency: {report.efficiencyScore.toFixed(2)}/10</div>
                  <p>
                    Formula EDHPowerLevel basata sulla media tra CMC medio ({report.avgCmc.toFixed(2)}) e Tipping Point ({report.tippingPointCmc}) rispetto all&apos;intervallo 1.75–6.0. Genera un moltiplicatore di efficienza pari a <strong>×{report.efficiencyMultiplier.toFixed(3)}</strong> (range 0.65–1.10).
                  </p>
                </>
              )}
              {metricModal === 'impact' && (
                <>
                  <div className="text-lg font-bold text-purple-300">💥 Impact Totale: {report.totalImpact.toFixed(1)}</div>
                  <p>
                    Ogni carta è valutata tramite curva di <strong>prezzo USD</strong> (peso 1.25, -80% per Reserved List) e <strong>EDHREC Rank</strong> (peso 0.75). Terre non-base ×0.6, terre base = 2.0, più gli override per free spells e staple.
                  </p>
                  <div className="font-semibold text-white pt-1">Top 5 Carte per Impact:</div>
                  <div className="space-y-1">
                    {report.topImpactCards.length === 0 ? (
                      <div className="text-slate-500 italic">Nessuna magia non-terra nel mazzo.</div>
                    ) : (
                      report.topImpactCards.map((c, idx) => (
                        <div key={`${c.name}-${idx}`} className="flex justify-between px-2 py-1 rounded bg-slate-950">
                          <span>{c.name} (CMC {c.cmc})</span>
                          <strong className="text-purple-300">{c.impact.toFixed(2)}</strong>
                        </div>
                      ))
                    )}
                  </div>
                </>
              )}
              {metricModal === 'score' && (
                <>
                  <div className="text-lg font-bold text-emerald-300">🎯 EDH Score: {report.edhScore} / 1000</div>
                  <p>
                    Risultato lineare combinato di <strong>Impact Totale ({report.totalImpact.toFixed(1)}) × Moltiplicatore Efficiency ({report.efficiencyMultiplier.toFixed(3)})</strong>. Un punteggio di 1000 corrisponde a un Power Level 10 (cEDH).
                  </p>
                </>
              )}
              {metricModal === 'playability' && (
                <>
                  <div className="text-lg font-bold text-white">🕹️ Avg Playability: {report.avgOnCurveProb}%</div>
                  <p>
                    Probabilità ipergeometrica composta di pescare abbastanza terre in curva ({report.totalLands} terre/MDFC nel mazzo) e i produttori di colore richiesti entro il turno pari al CMC. Non influenza il Power Level: serve a diagnosticare la manabase.
                  </p>
                  <div className="font-semibold text-rose-300 pt-1">4 Carte più Critiche in Curva:</div>
                  <div className="space-y-1">
                    {report.worstPlayabilityCards.length === 0 ? (
                      <div className="text-slate-500 italic">Nessuna magia non-terra nel mazzo.</div>
                    ) : (
                      report.worstPlayabilityCards.map((c, idx) => (
                        <div key={`${c.name}-${idx}`} className="flex justify-between px-2 py-1 rounded bg-slate-950">
                          <span>{c.name} (CMC {c.cmc})</span>
                          <strong className="text-rose-300">{c.probOnCurve}%</strong>
                        </div>
                      ))
                    )}
                  </div>
                </>
              )}
            </div>
          </div>
        </FocusTrapDialog>
      )}
    </div>
  );
};

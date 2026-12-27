import React, { useId, useState } from 'react';
import { useDeviceMode } from '../lib/useDeviceMode';

export interface StackedBarDatum {
  label: string;
  primary: number;
  secondary?: number;
  primaryLabel?: string;
  secondaryLabel?: string;
  highlight?: boolean;
}

export const StackedBarChart: React.FC<{
  data: StackedBarDatum[];
  primaryColor?: string;
  secondaryColor?: string;
  highlightColor?: string;
  height?: number;
  valueSuffix?: string;
}> = ({
  data,
  primaryColor = '#818cf8',
  secondaryColor = '#34d399',
  highlightColor = '#fbbf24',
  height = 190,
  valueSuffix = '',
}) => {
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);
  const { isMobileOrTablet } = useDeviceMode();
  const safeHoverIdx = hoverIdx !== null && hoverIdx < data.length ? hoverIdx : null;
  const maxVal = Math.max(
    1,
    ...data.map((d) => Math.max(0, Number(d.primary) || 0) + Math.max(0, Number(d.secondary) || 0))
  );
  const activeDatum = safeHoverIdx !== null ? data[safeHoverIdx] : null;
  const activeTotal = activeDatum
    ? Math.round((Math.max(0, Number(activeDatum.primary) || 0) + Math.max(0, Number(activeDatum.secondary) || 0)) * 10) / 10
    : 0;

  return (
    <div className="w-full select-none">
      <div className="relative" style={{ height }}>
        <div className="absolute inset-0 flex items-end justify-between gap-2 phone:gap-1 pt-5 pb-1 px-1">
          {data.map((d, idx) => {
            const rawPrimary = Math.max(0, Number(d.primary) || 0);
            const rawSecondary = Math.max(0, Number(d.secondary) || 0);
            const rawTotal = rawPrimary + rawSecondary;
            const total = Math.round(rawTotal * 10) / 10;
            const hTotal = Math.min(100, (rawTotal / maxVal) * 100);
            const hSec = rawTotal > 0 ? Math.min(100, Math.max(0, (rawSecondary / rawTotal) * 100)) : 0;
            const isHover = safeHoverIdx === idx;
            const barPrimaryColor = d.highlight ? highlightColor : primaryColor;
            return (
              <div
                key={`${d.label}-${idx}`}
                role={isMobileOrTablet ? 'button' : undefined}
                tabIndex={0}
                aria-label={`${d.label}: ${total}${valueSuffix}`}
                className="flex-1 h-full flex flex-col items-center justify-end group relative mobile-tablet:cursor-pointer focus-visible:outline focus-visible:outline-2 focus-visible:outline-indigo-400 focus-visible:outline-offset-2 rounded"
                onMouseEnter={() => setHoverIdx(idx)}
                onMouseLeave={() => setHoverIdx(null)}
                onFocus={() => setHoverIdx(idx)}
                onBlur={() => setHoverIdx(null)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    setHoverIdx((cur) => (cur === idx ? null : idx));
                  }
                }}
                onClick={() => isMobileOrTablet && setHoverIdx((cur) => (cur === idx ? null : idx))}
              >
                {isHover && !isMobileOrTablet && (
                  <div className="absolute -top-2 z-20 px-2 py-1 rounded bg-slate-950 border border-slate-700 text-[11px] text-slate-100 whitespace-nowrap shadow-lg pointer-events-none">
                    <strong>{d.label}</strong>: {total}
                    {valueSuffix}
                    {d.secondary !== undefined && (
                      <span className="text-slate-400">
                        {' '}
                        ({d.primaryLabel || 'A'}: {d.primary}, {d.secondaryLabel || 'B'}: {d.secondary})
                      </span>
                    )}
                  </div>
                )}
                <span className="text-[10px] font-semibold text-slate-300 mb-1 h-4 leading-4 shrink-0">
                  {total > 0 ? `${total}${valueSuffix}` : ''}
                </span>
                <div className="flex-1 w-full flex items-end justify-center min-h-0">
                  <div
                    className="w-full max-w-[38px] rounded-t-md overflow-hidden flex flex-col justify-end transition-all duration-200"
                    style={{
                      height: `${rawTotal > 0 ? Math.max(5, hTotal) : 0}%`,
                      opacity: safeHoverIdx === null || isHover ? 1 : 0.65,
                    }}
                  >
                    {rawSecondary > 0 ? (
                      <div
                        style={{ height: `${hSec}%`, backgroundColor: secondaryColor }}
                        className="w-full"
                      />
                    ) : null}
                    <div
                      style={{ height: `${Math.max(0, 100 - hSec)}%`, backgroundColor: barPrimaryColor }}
                      className="w-full"
                    />
                  </div>
                </div>
                <span
                  className={`text-[11px] mt-1.5 font-medium shrink-0 ${
                    d.highlight ? 'text-amber-300 font-bold' : 'text-slate-400'
                  }`}
                >
                  {d.label}
                </span>
              </div>
            );
          })}
        </div>
      </div>
      <div className="sr-only" aria-live="polite" aria-atomic="true">
        {activeDatum
          ? `${activeDatum.label}: ${activeTotal}${valueSuffix}${
              activeDatum.secondary !== undefined
                ? ` (${activeDatum.primaryLabel || 'A'}: ${activeDatum.primary}, ${activeDatum.secondaryLabel || 'B'}: ${activeDatum.secondary})`
                : ''
            }`
          : ''}
      </div>
      {isMobileOrTablet && activeDatum && (
        <div className="mt-1.5 px-2.5 py-1.5 rounded-lg bg-slate-950/90 border border-slate-700/80 text-[11px] text-slate-100 flex flex-wrap items-center justify-between gap-1">
          <span>
            <strong>{activeDatum.label}</strong>: {activeTotal}
            {valueSuffix}
          </span>
          {activeDatum.secondary !== undefined && (
            <span className="text-slate-400">
              {activeDatum.primaryLabel || 'A'}: {activeDatum.primary} · {activeDatum.secondaryLabel || 'B'}:{' '}
              {activeDatum.secondary}
            </span>
          )}
        </div>
      )}
    </div>
  );
};

export interface MultiSeriesBarDatum {
  label: string;
  segments: Array<{ key: string; value: number; color: string }>;
}

export const MultiStackedBarChart: React.FC<{
  data: MultiSeriesBarDatum[];
  height?: number;
}> = ({ data, height = 180 }) => {
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);
  const { isMobileOrTablet } = useDeviceMode();
  const safeHoverIdx = hoverIdx !== null && hoverIdx < data.length ? hoverIdx : null;
  const safeVal = (v: number) => (Number.isFinite(v) && v > 0 ? v : 0);
  const maxVal = Math.max(
    1,
    ...data.map((d) => d.segments.reduce((s, seg) => s + safeVal(seg.value), 0))
  );
  const activeBar = safeHoverIdx !== null ? data[safeHoverIdx] : null;
  const activeBarTotal = activeBar ? activeBar.segments.reduce((s, seg) => s + safeVal(seg.value), 0) : 0;
  const activeBarSegs = activeBar ? activeBar.segments.filter((s) => safeVal(s.value) > 0) : [];

  return (
    <div className="w-full select-none">
      <div className="relative" style={{ height }}>
        <div className="absolute inset-0 flex items-end justify-between gap-2 phone:gap-1 pt-5 pb-1 px-1">
          {data.map((d, idx) => {
            const total = d.segments.reduce((s, seg) => s + safeVal(seg.value), 0);
            const nonZeroSegs = d.segments.filter((s) => safeVal(s.value) > 0);
            const hTotal = Math.min(100, (total / maxVal) * 100);
            const isHover = safeHoverIdx === idx;
            return (
              <div
                key={`${d.label}-${idx}`}
                role={isMobileOrTablet ? 'button' : undefined}
                tabIndex={0}
                aria-label={`CMC ${d.label}: ${total}`}
                className="flex-1 h-full flex flex-col items-center justify-end relative mobile-tablet:cursor-pointer focus-visible:outline focus-visible:outline-2 focus-visible:outline-indigo-400 focus-visible:outline-offset-2 rounded"
                onMouseEnter={() => setHoverIdx(idx)}
                onMouseLeave={() => setHoverIdx(null)}
                onFocus={() => setHoverIdx(idx)}
                onBlur={() => setHoverIdx(null)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    setHoverIdx((cur) => (cur === idx ? null : idx));
                  }
                }}
                onClick={() => isMobileOrTablet && setHoverIdx((cur) => (cur === idx ? null : idx))}
              >
                {isHover && !isMobileOrTablet && (
                  <div className="absolute -top-2 z-20 px-2 py-1 rounded bg-slate-950 border border-slate-700 text-[10px] text-slate-100 whitespace-nowrap shadow-lg pointer-events-none">
                    <strong>CMC {d.label}</strong>: {total}
                    {nonZeroSegs.length > 0 && (
                      <span>
                        {' '}({nonZeroSegs.map((s) => `${s.key}: ${safeVal(s.value)}`).join(', ')})
                      </span>
                    )}
                  </div>
                )}
                <span className="text-[10px] font-semibold text-slate-300 mb-1 h-4 leading-4 shrink-0">
                  {total || ''}
                </span>
                <div className="flex-1 w-full flex items-end justify-center min-h-0">
                  <div
                    className="w-full max-w-[36px] rounded-t-md overflow-hidden flex flex-col-reverse"
                    style={{ height: `${total > 0 ? Math.max(5, hTotal) : 0}%` }}
                  >
                    {nonZeroSegs.map((seg) => (
                      <div
                        key={seg.key}
                        style={{
                          height: `${(safeVal(seg.value) / (total || 1)) * 100}%`,
                          backgroundColor: seg.color,
                        }}
                        className="w-full"
                      />
                    ))}
                  </div>
                </div>
                <span className="text-[11px] text-slate-400 mt-1.5 shrink-0">{d.label}</span>
              </div>
            );
          })}
        </div>
      </div>
      <div className="sr-only" aria-live="polite" aria-atomic="true">
        {activeBar ? `CMC ${activeBar.label}: ${activeBarTotal}` : ''}
      </div>
      {isMobileOrTablet && activeBar && (
        <div className="mt-1.5 px-2.5 py-1.5 rounded-lg bg-slate-950/90 border border-slate-700/80 text-[11px] text-slate-100 flex flex-wrap items-center gap-x-2 gap-y-0.5">
          <strong>
            CMC {activeBar.label}: {activeBarTotal}
          </strong>
          {activeBarSegs.length > 0 && (
            <span className="text-slate-400">
              {activeBarSegs.map((s) => `${s.key}: ${safeVal(s.value)}`).join(' · ')}
            </span>
          )}
        </div>
      )}
    </div>
  );
};

export interface ScatterPoint {
  x: number;
  y: number;
  label: string;
  sub?: string;
  color?: string;
}

export const ScatterPlotChart: React.FC<{
  points: ScatterPoint[];
  xLabel?: string;
  yLabel?: string;
  height?: number;
}> = ({ points, xLabel = 'CMC', yLabel = 'Impact', height = 190 }) => {
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);
  const { isMobileOrTablet } = useDeviceMode();
  const w = 440;
  const h = height;
  const padL = 34;
  const padR = 16;
  const padT = 16;
  const padB = 26;

  const safePoints = points.filter((p) => Number.isFinite(p.x) && Number.isFinite(p.y));
  const safeHoverIdx = hoverIdx !== null && hoverIdx < safePoints.length ? hoverIdx : null;
  const rawMaxX = Math.max(7, ...safePoints.map((p) => p.x));
  const maxX = Math.ceil(rawMaxX);
  const maxY = Math.max(10, ...safePoints.map((p) => p.y));
  const xTickStep = maxX > 11 ? Math.ceil(maxX / 10) : 1;
  const xTicks: number[] = [];
  for (let v = 0; v <= maxX; v += xTickStep) xTicks.push(v);
  if (xTicks[xTicks.length - 1] < maxX) xTicks.push(maxX);

  const activePointSummary =
    safeHoverIdx !== null && safePoints[safeHoverIdx]
      ? ` — ${safePoints[safeHoverIdx].label}: ${xLabel} ${safePoints[safeHoverIdx].x}, ${yLabel} ${safePoints[safeHoverIdx].y.toFixed(1)}`
      : '';

  return (
    <div className="relative w-full select-none">
      <svg
        role="img"
        tabIndex={0}
        aria-label={`Grafico a dispersione ${xLabel} vs ${yLabel} (${safePoints.length} punti)${activePointSummary}`}
        viewBox={`0 0 ${w} ${h}`}
        onBlur={() => setHoverIdx(null)}
        onKeyDown={(e) => {
          if (!safePoints.length) return;
          if (e.key === 'ArrowRight') {
            e.preventDefault();
            setHoverIdx((cur) => (cur === null ? 0 : (cur + 1) % safePoints.length));
          } else if (e.key === 'ArrowLeft') {
            e.preventDefault();
            setHoverIdx((cur) =>
              cur === null ? safePoints.length - 1 : (cur - 1 + safePoints.length) % safePoints.length
            );
          } else if (e.key === 'Escape') {
            setHoverIdx(null);
          }
        }}
        className="w-full h-auto overflow-visible rounded-lg focus-visible:outline focus-visible:outline-2 focus-visible:outline-indigo-400 focus-visible:outline-offset-2"
      >
        {[0, 0.25, 0.5, 0.75, 1].map((frac) => {
          const y = h - padB - frac * (h - padT - padB);
          return (
            <g key={frac}>
              <line x1={padL} y1={y} x2={w - padR} y2={y} stroke="#1f253a" strokeWidth="1" />
              <text x={padL - 5} y={y + 3} textAnchor="end" fontSize="9" fill="#64748b">
                {Math.round(frac * maxY)}
              </text>
            </g>
          );
        })}
        {xTicks.map((val) => {
          const x = padL + (Math.min(val, maxX) / maxX) * (w - padL - padR);
          return (
            <text key={val} x={x} y={h - 8} textAnchor="middle" fontSize="9" fill="#64748b">
              {val}
            </text>
          );
        })}
        {safePoints.map((pt, i) => {
          // Slight deterministic jitter so stacked CMC points stay visible
          const jitter = (((i * 37) % 11) - 5) * 0.045;
          const x = padL + (Math.max(0, Math.min(maxX, pt.x + jitter)) / maxX) * (w - padL - padR);
          const y = h - padB - (Math.max(0, pt.y) / maxY) * (h - padT - padB);
          const isHover = safeHoverIdx === i;
          return (
            <g
              key={`${pt.label}-${i}`}
              className="cursor-pointer"
              onMouseEnter={() => setHoverIdx(i)}
              onMouseLeave={() => setHoverIdx(null)}
              onClick={() => isMobileOrTablet && setHoverIdx((cur) => (cur === i ? null : i))}
            >
              {isMobileOrTablet && <circle cx={x} cy={y} r={14} fill="transparent" />}
              <circle
                cx={x}
                cy={y}
                r={isHover ? 6 : 3.8}
                fill={pt.color || '#818cf8'}
                fillOpacity={isHover ? 1 : 0.78}
                stroke={isHover ? '#fff' : '#0a0b10'}
                strokeWidth={isHover ? 1.8 : 0.8}
                className="transition-all"
              />
            </g>
          );
        })}
      </svg>
      <div className="sr-only" aria-live="polite" aria-atomic="true">
        {activePointSummary}
      </div>
      <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1 text-[10px] text-slate-400 px-1 mt-1">
        <span className="shrink-0">
          Assi: {xLabel} / {yLabel}
        </span>
        {safeHoverIdx !== null && safePoints[safeHoverIdx] ? (
          <span className="text-indigo-200 font-semibold min-w-0">
            {safePoints[safeHoverIdx].label} — {yLabel} {safePoints[safeHoverIdx].y.toFixed(1)} (CMC {safePoints[safeHoverIdx].x})
          </span>
        ) : (
          <span className="text-slate-500">
            {isMobileOrTablet ? 'Tocca i punti per il nome carta' : 'Passa sui punti per il nome carta'}
          </span>
        )}
      </div>
    </div>
  );
};

export interface GroupedPctItem {
  label: string;
  icon?: React.ReactNode;
  color: string;
  pipPct: number;
  sourcePct: number;
}

export const GroupedPercentageBars: React.FC<{ items: GroupedPctItem[] }> = ({ items }) => {
  if (items.length === 0) {
    return (
      <p className="text-xs text-slate-500 text-center py-4">
        Nessun simbolo di mana colorato rilevato (mazzo incolore).
      </p>
    );
  }
  return (
    <div className="space-y-2.5 text-xs">
      {items.map((item, idx) => {
        const pipPct = Number.isFinite(item.pipPct) ? Math.max(0, item.pipPct) : 0;
        const sourcePct = Number.isFinite(item.sourcePct) ? Math.max(0, item.sourcePct) : 0;
        return (
          <div key={`${item.label}-${idx}`} className="space-y-1">
            <div className="flex items-center justify-between text-[11px] gap-2">
              <span className="inline-flex items-center gap-2 font-bold text-slate-200 min-w-0">
                {item.icon ? <span className="shrink-0 inline-flex items-center">{item.icon}</span> : null}
                <span className="truncate">{item.label}</span>
              </span>
              <span className="text-slate-400 font-mono shrink-0">
                Pip <strong className="text-white">{pipPct.toFixed(0)}%</strong> vs Fonti{' '}
                <strong className="text-emerald-300">{sourcePct.toFixed(0)}%</strong>
              </span>
            </div>
            <div className="space-y-1">
              <div className="h-2 rounded-full bg-slate-800 overflow-hidden">
                <div
                  className="h-full rounded-full"
                  style={{ width: `${Math.min(100, pipPct)}%`, backgroundColor: item.color }}
                />
              </div>
              <div className="h-1.5 rounded-full bg-slate-800/80 overflow-hidden">
                <div
                  className="h-full rounded-full opacity-70"
                  style={{
                    width: `${Math.min(100, sourcePct)}%`,
                    backgroundColor: '#34d399',
                  }}
                />
              </div>
            </div>
          </div>
        );
      })}
    </div>
  );
};

export interface DonutDatum {
  label: string;
  icon?: React.ReactNode;
  value: number;
  color: string;
}

export const DonutChart: React.FC<{
  data: DonutDatum[];
  centerLabel?: string;
  centerSub?: string;
  size?: number;
  vertical?: boolean;
}> = ({ data, centerLabel, centerSub, size = 160, vertical = false }) => {
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);
  const { isMobileOrTablet } = useDeviceMode();
  const filtered = data.filter((d) => Number.isFinite(d.value) && d.value > 0);
  const safeHoverIdx = hoverIdx !== null && hoverIdx < filtered.length ? hoverIdx : null;
  const total = filtered.reduce((s, d) => s + d.value, 0);
  const r = 56;
  const c = 2 * Math.PI * r;

  let offset = 0;

  return (
    <div className={`flex ${vertical ? 'flex-col' : 'flex-col xl:flex-row'} items-center gap-4 min-w-0`}>
      <div className="relative shrink-0" style={{ width: size, height: size }}>
        <svg
          role="img"
          aria-label={centerSub ? `Grafico distribuzione ${centerSub}` : 'Grafico distribuzione'}
          viewBox="0 0 150 150"
          className="w-full h-full -rotate-90"
        >
          <circle cx="75" cy="75" r={r} fill="none" stroke="#1e2438" strokeWidth="18" />
          {filtered.map((d, idx) => {
            const frac = total > 0 ? d.value / total : 0;
            const dash = frac * c;
            const curOffset = offset;
            offset += dash;
            const active = safeHoverIdx === idx;
            return (
              <circle
                key={`${d.label}-${idx}`}
                cx="75"
                cy="75"
                r={r}
                fill="none"
                stroke={d.color}
                strokeWidth={active ? 22 : 18}
                strokeDasharray={`${dash} ${c - dash}`}
                strokeDashoffset={-curOffset}
                className="transition-all duration-200 cursor-pointer"
                onMouseEnter={() => setHoverIdx(idx)}
                onMouseLeave={() => setHoverIdx(null)}
                onClick={() => isMobileOrTablet && setHoverIdx((cur) => (cur === idx ? null : idx))}
              />
            );
          })}
        </svg>
        <div className="absolute inset-0 flex flex-col items-center justify-center text-center pointer-events-none px-4">
          <span className="text-lg font-bold text-white leading-tight">
            {safeHoverIdx !== null && filtered[safeHoverIdx] ? filtered[safeHoverIdx].value : centerLabel ?? total}
          </span>
          <span className="text-[11px] text-slate-400 truncate max-w-full">
            {safeHoverIdx !== null && filtered[safeHoverIdx] ? filtered[safeHoverIdx].label : centerSub || 'Totale'}
          </span>
        </div>
      </div>

      <div className="flex-1 w-full space-y-1.5 text-xs">
        {filtered.map((d, idx) => {
          const pct = total > 0 ? Math.round((d.value / total) * 100) : 0;
          return (
            <div
              key={`${d.label}-${idx}`}
              role={isMobileOrTablet ? 'button' : undefined}
              tabIndex={0}
              aria-label={`${d.label}: ${d.value} (${pct}%)`}
              className={`flex items-center justify-between gap-2 px-2 py-1 mobile-tablet:py-1.5 rounded transition mobile-tablet:cursor-pointer focus-visible:outline focus-visible:outline-2 focus-visible:outline-indigo-400 focus-visible:outline-offset-2 ${
                safeHoverIdx === idx ? 'bg-white/5' : ''
              }`}
              onMouseEnter={() => setHoverIdx(idx)}
              onMouseLeave={() => setHoverIdx(null)}
              onFocus={() => setHoverIdx(idx)}
              onBlur={() => setHoverIdx(null)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  setHoverIdx((cur) => (cur === idx ? null : idx));
                }
              }}
              onClick={() => isMobileOrTablet && setHoverIdx((cur) => (cur === idx ? null : idx))}
            >
              <span className="flex items-center gap-2 min-w-0">
                {d.icon ? (
                  <span className="shrink-0 inline-flex items-center">{d.icon}</span>
                ) : (
                  <span
                    className="w-2.5 h-2.5 rounded-full shrink-0"
                    style={{ backgroundColor: d.color }}
                  />
                )}
                <span className="text-slate-200 truncate">{d.label}</span>
              </span>
              <span className="text-slate-400 font-mono shrink-0">
                {d.value} <span className="text-slate-500">({pct}%)</span>
              </span>
            </div>
          );
        })}
        <div className="sr-only" aria-live="polite" aria-atomic="true">
          {safeHoverIdx !== null && filtered[safeHoverIdx]
            ? `${filtered[safeHoverIdx].label}: ${filtered[safeHoverIdx].value} (${total > 0 ? Math.round((filtered[safeHoverIdx].value / total) * 100) : 0}%)`
            : ''}
        </div>
        {!filtered.length && <p className="text-slate-500 text-center">Nessun dato</p>}
      </div>
    </div>
  );
};

export interface LinePoint {
  label: string;
  value: number;
  meta?: string;
}

export const AreaLineChart: React.FC<{
  points: LinePoint[];
  stroke?: string;
  valueFormatter?: (v: number) => string;
  height?: number;
}> = ({ points, stroke = '#818cf8', valueFormatter = (v) => String(v), height = 200 }) => {
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);
  const { isMobileOrTablet, isPhone } = useDeviceMode();
  const gradId = useId();
  const safeHoverIdx = hoverIdx !== null && hoverIdx < points.length ? hoverIdx : null;

  if (points.length === 0) {
    return (
      <div className="h-40 flex items-center justify-center text-sm text-slate-500">
        Nessuno storico disponibile ancora.
      </div>
    );
  }

  const w = isPhone ? 440 : 540;
  const h = height;
  const vals = points.map((p) => (Number.isFinite(p.value) ? p.value : 0));
  const rawMin = Math.min(...vals);
  const rawMax = Math.max(...vals);
  const isFlat = rawMax - rawMin < 1e-6;
  const padVal = isFlat
    ? Math.max(1, Math.abs(rawMax) * 0.1)
    : Math.max(1, (rawMax - rawMin) * 0.08);
  const minV = rawMin < 0 ? rawMin - padVal : Math.max(0, rawMin - padVal);
  const maxV = rawMax + padVal;
  const ySpan = Math.max(1e-6, maxV - minV);
  // Choose one uniform Y-axis scale for all ticks so adjacent labels never mix "9.800,00 €" and "10.7k"
  const axisMaxAbs = Math.max(Math.abs(minV), Math.abs(maxV));
  const sampleFormatted = valueFormatter(0);
  const isEurAxis = sampleFormatted.includes('€');
  const useMillionsAxis = axisMaxAbs >= 1_000_000;
  const useThousandsAxis = !useMillionsAxis && axisMaxAbs >= 10_000;
  const formatCompactY = (val: number): string => {
    if (useMillionsAxis) {
      const sign = val < 0 ? '-' : '';
      const num = (Math.abs(val) / 1_000_000).toFixed(1).replace('.', ',');
      return isEurAxis ? `${sign}${num}M €` : `${sign}${num}M`;
    }
    if (useThousandsAxis) {
      const sign = val < 0 ? '-' : '';
      const num = (Math.abs(val) / 1_000).toFixed(1).replace('.', ',');
      return isEurAxis ? `${sign}${num}k €` : `${sign}${num}k`;
    }
    return valueFormatter(val);
  };
  const maxYLabelLen = Math.max(
    ...[0, 0.5, 1].map((frac) => {
      const v = minV + frac * ySpan;
      const displayV = ySpan < 10 ? Math.round(v * 100) / 100 : Math.round(v);
      return formatCompactY(displayV).length;
    })
  );
  const padL = Math.max(64, Math.min(96, maxYLabelLen * (isPhone ? 7.2 : 6.2) + 14));
  const padR = 18;
  const padT = 18;
  const padB = 26;

  const coords = points.map((p, i) => {
    const val = Number.isFinite(p.value) ? p.value : 0;
    const x =
      points.length === 1
        ? (padL + w - padR) / 2
        : padL + (i / (points.length - 1)) * (w - padL - padR);
    const y = h - padB - ((val - minV) / ySpan) * (h - padT - padB);
    return { x, y, ...p, value: val };
  });

  const linePath = coords.map((pt, i) => `${i === 0 ? 'M' : 'L'} ${pt.x} ${pt.y}`).join(' ');
  const areaPath = `${linePath} L ${coords[coords.length - 1].x} ${h - padB} L ${coords[0].x} ${h - padB} Z`;

  const formatShortDateLabel = (iso: string) => {
    const parts = iso.split('-');
    return parts.length === 3 ? `${parts[2]}/${parts[1]}` : iso;
  };

  const activeLineSummary =
    safeHoverIdx !== null && coords[safeHoverIdx]
      ? ` — ${coords[safeHoverIdx].label}: ${valueFormatter(coords[safeHoverIdx].value)}`
      : '';

  return (
    <div className="relative w-full">
      <svg
        role="img"
        tabIndex={0}
        aria-label={`Grafico andamento storico (${coords.length} punti)${activeLineSummary}`}
        viewBox={`0 0 ${w} ${h}`}
        onBlur={() => setHoverIdx(null)}
        onKeyDown={(e) => {
          if (!coords.length) return;
          if (e.key === 'ArrowRight') {
            e.preventDefault();
            setHoverIdx((cur) => (cur === null ? 0 : (cur + 1) % coords.length));
          } else if (e.key === 'ArrowLeft') {
            e.preventDefault();
            setHoverIdx((cur) =>
              cur === null ? coords.length - 1 : (cur - 1 + coords.length) % coords.length
            );
          } else if (e.key === 'Escape') {
            setHoverIdx(null);
          }
        }}
        className="w-full h-auto overflow-visible rounded-lg focus-visible:outline focus-visible:outline-2 focus-visible:outline-indigo-400 focus-visible:outline-offset-2"
      >
        <defs>
          <linearGradient id={gradId} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor={stroke} stopOpacity="0.34" />
            <stop offset="100%" stopColor={stroke} stopOpacity="0.02" />
          </linearGradient>
        </defs>

        {/* Horizontal gridlines + Y-axis labels */}
        {[0, 0.5, 1].map((frac) => {
          const y = h - padB - frac * (h - padT - padB);
          const v = minV + frac * ySpan;
          const displayV = ySpan < 10 ? Math.round(v * 100) / 100 : Math.round(v);
          return (
            <g key={frac}>
              <line x1={padL} y1={y} x2={w - padR} y2={y} stroke="#20273d" strokeWidth="1" />
              <text x={padL - 6} y={y + 3} textAnchor="end" fontSize={isPhone ? '11' : '9'} fill="#64748b">
                {formatCompactY(displayV)}
              </text>
            </g>
          );
        })}

        {/* X-axis first, middle, last date labels */}
        {[0, Math.floor(coords.length / 2), coords.length - 1]
          .filter((idx, i, arr) => arr.indexOf(idx) === i && coords[idx])
          .map((idx) => (
            <text
              key={idx}
              x={coords[idx].x}
              y={h - 8}
              textAnchor="middle"
              fontSize={isPhone ? '11' : '9'}
              fill="#64748b"
            >
              {formatShortDateLabel(coords[idx].label)}
            </text>
          ))}

        <path d={areaPath} fill={`url(#${gradId})`} />
        <path d={linePath} fill="none" stroke={stroke} strokeWidth="2.5" strokeLinejoin="round" />
        {coords.map((pt, i) => (
          <g
            key={`${pt.label}-${i}`}
            className="cursor-pointer"
            onMouseEnter={() => setHoverIdx(i)}
            onMouseLeave={() => setHoverIdx(null)}
            onClick={() => isMobileOrTablet && setHoverIdx((cur) => (cur === i ? null : i))}
          >
            {isMobileOrTablet && <circle cx={pt.x} cy={pt.y} r={15} fill="transparent" />}
            <circle
              cx={pt.x}
              cy={pt.y}
              r={safeHoverIdx === i ? 6 : 3.5}
              fill={safeHoverIdx === i ? '#fff' : stroke}
              stroke={stroke}
              strokeWidth="2"
            />
          </g>
        ))}
      </svg>

      <div className="sr-only" aria-live="polite" aria-atomic="true">
        {activeLineSummary}
      </div>
      {safeHoverIdx !== null && coords[safeHoverIdx] && (
        <div className="mt-1 flex flex-wrap items-center justify-between gap-x-2 gap-y-0.5 text-xs text-slate-300 bg-slate-900/90 border border-slate-700/70 rounded px-2.5 py-1">
          <span>
            Data: <strong>{coords[safeHoverIdx].label}</strong>
            {coords[safeHoverIdx].meta && <span className="text-slate-400 ml-2">({coords[safeHoverIdx].meta})</span>}
          </span>
          <span className="text-emerald-300 font-semibold">{valueFormatter(coords[safeHoverIdx].value)}</span>
        </div>
      )}
    </div>
  );
};

export const HorizontalBars: React.FC<{
  items: Array<{ label: string; icon?: React.ReactNode; value: number; color?: string; sub?: string }>;
}> = ({ items }) => {
  const maxVal = Math.max(1, ...items.map((i) => Math.max(0, Number(i.value) || 0)));
  return (
    <div className="space-y-2.5">
      {items.map((item, idx) => {
        const val = Math.max(0, Number(item.value) || 0);
        const pct = val > 0 ? Math.min(100, Math.max(2, (val / maxVal) * 100)) : 0;
        return (
          <div key={`${item.label}-${idx}`} className="space-y-1">
            <div className="flex items-center justify-between text-xs gap-2">
              <span className="inline-flex items-center gap-2 text-slate-200 font-medium min-w-0">
                {item.icon ? <span className="shrink-0 inline-flex items-center">{item.icon}</span> : null}
                <span className="truncate">{item.label}</span>
              </span>
              <span className="text-slate-400 font-mono shrink-0">
                {Math.round(val * 10) / 10}{' '}
                {item.sub ? <span className="text-slate-500">{item.sub}</span> : null}
              </span>
            </div>
            <div className="h-2 rounded-full bg-slate-800/90 overflow-hidden">
              <div
                className="h-full rounded-full transition-all duration-300"
                style={{
                  width: `${pct}%`,
                  backgroundColor: item.color || '#818cf8',
                }}
              />
            </div>
          </div>
        );
      })}
    </div>
  );
};

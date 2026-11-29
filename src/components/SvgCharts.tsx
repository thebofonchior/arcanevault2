import React, { useState } from 'react';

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
  const maxVal = Math.max(1, ...data.map((d) => d.primary + (d.secondary || 0)));

  return (
    <div className="w-full select-none">
      <div className="relative" style={{ height }}>
        <div className="absolute inset-0 flex items-end justify-between gap-2 pt-6 pb-6 px-1">
          {data.map((d, idx) => {
            const total = Math.round((d.primary + (d.secondary || 0)) * 10) / 10;
            const hTotal = (total / maxVal) * 100;
            const hSec = total > 0 ? ((d.secondary || 0) / total) * 100 : 0;
            const isHover = hoverIdx === idx;
            const barPrimaryColor = d.highlight ? highlightColor : primaryColor;
            return (
              <div
                key={d.label}
                className="flex-1 h-full flex flex-col items-center justify-end group relative"
                onMouseEnter={() => setHoverIdx(idx)}
                onMouseLeave={() => setHoverIdx(null)}
              >
                {isHover && (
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
                <span className="text-[10px] font-semibold text-slate-300 mb-1">
                  {total > 0 ? `${total}${valueSuffix}` : ''}
                </span>
                <div
                  className="w-full max-w-[38px] rounded-t-md overflow-hidden flex flex-col justify-end transition-all duration-200"
                  style={{
                    height: `${Math.max(total > 0 ? 5 : 0, hTotal)}%`,
                    opacity: hoverIdx === null || isHover ? 1 : 0.65,
                  }}
                >
                  {d.secondary ? (
                    <div
                      style={{ height: `${hSec}%`, backgroundColor: secondaryColor }}
                      className="w-full"
                    />
                  ) : null}
                  <div
                    style={{ height: `${100 - hSec}%`, backgroundColor: barPrimaryColor }}
                    className="w-full"
                  />
                </div>
                <span
                  className={`text-[11px] mt-1.5 font-medium ${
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
  const maxVal = Math.max(
    1,
    ...data.map((d) => d.segments.reduce((s, seg) => s + seg.value, 0))
  );

  return (
    <div className="w-full select-none">
      <div className="relative" style={{ height }}>
        <div className="absolute inset-0 flex items-end justify-between gap-2 pt-6 pb-6 px-1">
          {data.map((d, idx) => {
            const total = d.segments.reduce((s, seg) => s + seg.value, 0);
            const hTotal = (total / maxVal) * 100;
            const isHover = hoverIdx === idx;
            return (
              <div
                key={d.label}
                className="flex-1 h-full flex flex-col items-center justify-end relative"
                onMouseEnter={() => setHoverIdx(idx)}
                onMouseLeave={() => setHoverIdx(null)}
              >
                {isHover && (
                  <div className="absolute -top-2 z-20 px-2 py-1 rounded bg-slate-950 border border-slate-700 text-[10px] text-slate-100 whitespace-nowrap shadow-lg pointer-events-none">
                    <strong>CMC {d.label}</strong>: {total} (
                    {d.segments
                      .filter((s) => s.value > 0)
                      .map((s) => `${s.key}: ${s.value}`)
                      .join(', ')}
                    )
                  </div>
                )}
                <span className="text-[10px] font-semibold text-slate-300 mb-1">{total || ''}</span>
                <div
                  className="w-full max-w-[36px] rounded-t-md overflow-hidden flex flex-col-reverse"
                  style={{ height: `${Math.max(total > 0 ? 5 : 0, hTotal)}%` }}
                >
                  {d.segments.map((seg) =>
                    seg.value > 0 ? (
                      <div
                        key={seg.key}
                        style={{
                          height: `${(seg.value / (total || 1)) * 100}%`,
                          backgroundColor: seg.color,
                        }}
                        className="w-full"
                      />
                    ) : null
                  )}
                </div>
                <span className="text-[11px] text-slate-400 mt-1.5">{d.label}</span>
              </div>
            );
          })}
        </div>
      </div>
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
  const w = 440;
  const h = height;
  const padL = 34;
  const padR = 16;
  const padT = 16;
  const padB = 26;

  const maxX = Math.max(7, ...points.map((p) => p.x));
  const maxY = Math.max(10, ...points.map((p) => p.y));

  return (
    <div className="relative w-full select-none">
      <svg viewBox={`0 0 ${w} ${h}`} className="w-full h-auto overflow-visible">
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
        {Array.from({ length: Math.min(12, Math.ceil(maxX) + 1) }).map((_, i) => {
          const x = padL + (i / maxX) * (w - padL - padR);
          return (
            <text key={i} x={x} y={h - 8} textAnchor="middle" fontSize="9" fill="#64748b">
              {i}
            </text>
          );
        })}
        {points.map((pt, i) => {
          // Slight deterministic jitter so stacked CMC points stay visible
          const jitter = (((i * 37) % 11) - 5) * 0.045;
          const x = padL + (Math.max(0, Math.min(maxX, pt.x + jitter)) / maxX) * (w - padL - padR);
          const y = h - padB - (pt.y / maxY) * (h - padT - padB);
          const isHover = hoverIdx === i;
          return (
            <circle
              key={`${pt.label}-${i}`}
              cx={x}
              cy={y}
              r={isHover ? 6 : 3.8}
              fill={pt.color || '#818cf8'}
              fillOpacity={isHover ? 1 : 0.78}
              stroke={isHover ? '#fff' : '#0a0b10'}
              strokeWidth={isHover ? 1.8 : 0.8}
              className="cursor-pointer transition-all"
              onMouseEnter={() => setHoverIdx(i)}
              onMouseLeave={() => setHoverIdx(null)}
            />
          );
        })}
      </svg>
      <div className="flex items-center justify-between text-[10px] text-slate-400 px-1 mt-1">
        <span>
          Assi: {xLabel} / {yLabel}
        </span>
        {hoverIdx !== null && points[hoverIdx] ? (
          <span className="text-indigo-200 font-semibold">
            {points[hoverIdx].label} — {yLabel} {points[hoverIdx].y.toFixed(1)} (CMC {points[hoverIdx].x})
          </span>
        ) : (
          <span className="text-slate-500">Passa sui punti per il nome carta</span>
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

export const GroupedPercentageBars: React.FC<{ items: GroupedPctItem[] }> = ({ items }) => (
  <div className="space-y-2.5 text-xs">
    {items.map((item) => (
      <div key={item.label} className="space-y-1">
        <div className="flex items-center justify-between text-[11px] gap-2">
          <span className="inline-flex items-center gap-2 font-bold text-slate-200 min-w-0">
            {item.icon ? <span className="shrink-0 inline-flex items-center">{item.icon}</span> : null}
            <span className="truncate">{item.label}</span>
          </span>
          <span className="text-slate-400 font-mono shrink-0">
            Pip <strong className="text-white">{item.pipPct.toFixed(0)}%</strong> vs Fonti{' '}
            <strong className="text-emerald-300">{item.sourcePct.toFixed(0)}%</strong>
          </span>
        </div>
        <div className="space-y-1">
          <div className="h-2 rounded-full bg-slate-800 overflow-hidden">
            <div
              className="h-full rounded-full"
              style={{ width: `${Math.min(100, item.pipPct)}%`, backgroundColor: item.color }}
            />
          </div>
          <div className="h-1.5 rounded-full bg-slate-800/80 overflow-hidden">
            <div
              className="h-full rounded-full opacity-70"
              style={{
                width: `${Math.min(100, item.sourcePct)}%`,
                backgroundColor: '#34d399',
              }}
            />
          </div>
        </div>
      </div>
    ))}
  </div>
);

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
  const filtered = data.filter((d) => d.value > 0);
  const total = filtered.reduce((s, d) => s + d.value, 0);
  const r = 56;
  const c = 2 * Math.PI * r;

  let offset = 0;

  return (
    <div className={`flex ${vertical ? 'flex-col' : 'flex-col xl:flex-row'} items-center gap-4 min-w-0`}>
      <div className="relative shrink-0" style={{ width: size, height: size }}>
        <svg viewBox="0 0 150 150" className="w-full h-full -rotate-90">
          <circle cx="75" cy="75" r={r} fill="none" stroke="#1e2438" strokeWidth="18" />
          {filtered.map((d, idx) => {
            const frac = total > 0 ? d.value / total : 0;
            const dash = frac * c;
            const curOffset = offset;
            offset += dash;
            const active = hoverIdx === idx;
            return (
              <circle
                key={d.label}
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
              />
            );
          })}
        </svg>
        <div className="absolute inset-0 flex flex-col items-center justify-center text-center pointer-events-none px-4">
          <span className="text-lg font-bold text-white leading-tight">
            {hoverIdx !== null && filtered[hoverIdx] ? filtered[hoverIdx].value : centerLabel ?? total}
          </span>
          <span className="text-[11px] text-slate-400 truncate max-w-full">
            {hoverIdx !== null && filtered[hoverIdx] ? filtered[hoverIdx].label : centerSub || 'Totale'}
          </span>
        </div>
      </div>

      <div className="flex-1 w-full space-y-1.5 text-xs">
        {filtered.map((d, idx) => {
          const pct = total > 0 ? Math.round((d.value / total) * 100) : 0;
          return (
            <div
              key={d.label}
              className={`flex items-center justify-between gap-2 px-2 py-1 rounded transition ${
                hoverIdx === idx ? 'bg-white/5' : ''
              }`}
              onMouseEnter={() => setHoverIdx(idx)}
              onMouseLeave={() => setHoverIdx(null)}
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

  if (points.length === 0) {
    return (
      <div className="h-40 flex items-center justify-center text-sm text-slate-500">
        Nessuno storico disponibile ancora.
      </div>
    );
  }

  const w = 540;
  const h = height;
  const padL = 52;
  const padR = 18;
  const padT = 18;
  const padB = 26;
  const vals = points.map((p) => p.value);
  const minV = Math.max(0, Math.min(...vals) * 0.94);
  const maxV = Math.max(...vals, minV + 1) * 1.06;

  const coords = points.map((p, i) => {
    const x =
      points.length === 1
        ? (padL + w - padR) / 2
        : padL + (i / (points.length - 1)) * (w - padL - padR);
    const y = h - padB - ((p.value - minV) / (maxV - minV || 1)) * (h - padT - padB);
    return { x, y, ...p };
  });

  const linePath = coords.map((pt, i) => `${i === 0 ? 'M' : 'L'} ${pt.x} ${pt.y}`).join(' ');
  const areaPath = `${linePath} L ${coords[coords.length - 1].x} ${h - padB} L ${coords[0].x} ${h - padB} Z`;

  const formatShortDateLabel = (iso: string) => {
    const parts = iso.split('-');
    return parts.length === 3 ? `${parts[2]}/${parts[1]}` : iso;
  };

  return (
    <div className="relative w-full">
      <svg viewBox={`0 0 ${w} ${h}`} className="w-full h-auto overflow-visible">
        <defs>
          <linearGradient id="avAreaGrad" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor={stroke} stopOpacity="0.34" />
            <stop offset="100%" stopColor={stroke} stopOpacity="0.02" />
          </linearGradient>
        </defs>

        {/* Horizontal gridlines + Y-axis labels */}
        {[0, 0.5, 1].map((frac) => {
          const y = h - padB - frac * (h - padT - padB);
          const v = minV + frac * (maxV - minV);
          return (
            <g key={frac}>
              <line x1={padL} y1={y} x2={w - padR} y2={y} stroke="#20273d" strokeWidth="1" />
              <text x={padL - 6} y={y + 3} textAnchor="end" fontSize="9" fill="#64748b">
                €{Math.round(v)}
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
              fontSize="9"
              fill="#64748b"
            >
              {formatShortDateLabel(coords[idx].label)}
            </text>
          ))}

        <path d={areaPath} fill="url(#avAreaGrad)" />
        <path d={linePath} fill="none" stroke={stroke} strokeWidth="2.5" strokeLinejoin="round" />
        {coords.map((pt, i) => (
          <g
            key={`${pt.label}-${i}`}
            className="cursor-pointer"
            onMouseEnter={() => setHoverIdx(i)}
            onMouseLeave={() => setHoverIdx(null)}
          >
            <circle
              cx={pt.x}
              cy={pt.y}
              r={hoverIdx === i ? 6 : 3.5}
              fill={hoverIdx === i ? '#fff' : stroke}
              stroke={stroke}
              strokeWidth="2"
            />
          </g>
        ))}
      </svg>

      {hoverIdx !== null && coords[hoverIdx] && (
        <div className="mt-1 flex items-center justify-between text-xs text-slate-300 bg-slate-900/90 border border-slate-700/70 rounded px-2.5 py-1">
          <span>
            Data: <strong>{coords[hoverIdx].label}</strong>
            {coords[hoverIdx].meta && <span className="text-slate-400 ml-2">({coords[hoverIdx].meta})</span>}
          </span>
          <span className="text-emerald-300 font-semibold">{valueFormatter(coords[hoverIdx].value)}</span>
        </div>
      )}
    </div>
  );
};

export const HorizontalBars: React.FC<{
  items: Array<{ label: string; icon?: React.ReactNode; value: number; color?: string; sub?: string }>;
}> = ({ items }) => {
  const maxVal = Math.max(1, ...items.map((i) => i.value));
  return (
    <div className="space-y-2.5">
      {items.map((item) => (
        <div key={item.label} className="space-y-1">
          <div className="flex items-center justify-between text-xs gap-2">
            <span className="inline-flex items-center gap-2 text-slate-200 font-medium min-w-0">
              {item.icon ? <span className="shrink-0 inline-flex items-center">{item.icon}</span> : null}
              <span className="truncate">{item.label}</span>
            </span>
            <span className="text-slate-400 font-mono shrink-0">
              {Math.round(item.value * 10) / 10}{' '}
              {item.sub ? <span className="text-slate-500">{item.sub}</span> : null}
            </span>
          </div>
          <div className="h-2 rounded-full bg-slate-800/90 overflow-hidden">
            <div
              className="h-full rounded-full transition-all duration-300"
              style={{
                width: `${Math.max(2, (item.value / maxVal) * 100)}%`,
                backgroundColor: item.color || '#818cf8',
              }}
            />
          </div>
        </div>
      ))}
    </div>
  );
};

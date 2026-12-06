import React from 'react';
import { extractManaSymbols } from '../lib/mtgUtils';

export const MANA_COLOR_NAMES: Record<string, string> = {
  W: 'Bianco',
  U: 'Blu',
  B: 'Nero',
  R: 'Rosso',
  G: 'Verde',
  C: 'Incolore',
  M: 'Multicolore',
};

const BASE_COLORS: Record<string, { bg: string; fg: string }> = {
  W: { bg: '#f8e7b9', fg: '#2b2416' },
  U: { bg: '#3b82f6', fg: '#eff6ff' },
  B: { bg: '#2c2436', fg: '#e9d5ff' },
  R: { bg: '#ef4444', fg: '#fef2f2' },
  G: { bg: '#22c55e', fg: '#052e16' },
  C: { bg: '#94a3b8', fg: '#0f172a' },
  T: { bg: '#cbd5e1', fg: '#0f172a' },
  Q: { bg: '#1e293b', fg: '#f8fafc' },
  E: { bg: '#38bdf8', fg: '#082f49' },
  S: { bg: '#e0f2fe', fg: '#0369a1' },
};

function renderVectorGlyph(sym: string): React.ReactNode {
  switch (sym) {
    case 'W': // Sun
      return (
        <svg aria-hidden="true" viewBox="0 0 24 24" className="w-[72%] h-[72%]" fill="currentColor">
          <circle cx="12" cy="12" r="4.6" />
          <path d="M12 1.8l1.3 3.7h-2.6L12 1.8zm0 20.4l-1.3-3.7h2.6L12 22.2zM1.8 12l3.7-1.3v2.6L1.8 12zm20.4 0l-3.7 1.3v-2.6L22.2 12zM4.8 4.8l3.5 1.7-1.8 1.8-1.7-3.5zm14.4 14.4l-3.5-1.7 1.8-1.8 1.7 3.5zm0-14.4l-1.7 3.5-1.8-1.8 3.5-1.7zM4.8 19.2l1.7-3.5 1.8 1.8-3.5 1.7z" />
        </svg>
      );
    case 'U': // Droplet
      return (
        <svg aria-hidden="true" viewBox="0 0 24 24" className="w-[70%] h-[70%]" fill="currentColor">
          <path d="M12 2.4C12 2.4 5.5 10.2 5.5 15a6.5 6.5 0 0013 0c0-4.8-6.5-12.6-6.5-12.6zm-2 14.8a3.2 3.2 0 01-1.9-2.8c0-.6.5-.9.9-.5.6.6 1.2 1.8 2 2.4.5.4.1 1.1-.5.9-.2 0-.4 0-.5 0z" />
        </svg>
      );
    case 'B': // Skull
      return (
        <svg aria-hidden="true" viewBox="0 0 24 24" className="w-[72%] h-[72%]" fill="currentColor">
          <path d="M12 2.8c-4.5 0-7.8 3.1-7.8 7.2 0 2.5 1.2 4.6 3.1 5.8v2.6c0 .9.7 1.6 1.6 1.6h6.2c.9 0 1.6-.7 1.6-1.6v-2.6c1.9-1.2 3.1-3.3 3.1-5.8 0-4.1-3.3-7.2-7.8-7.2zm-2.8 8.6a1.7 1.7 0 110-3.4 1.7 1.7 0 010 3.4zm5.6 0a1.7 1.7 0 110-3.4 1.7 1.7 0 010 3.4zm-3.8 4.4l1-2 1 2h-2z" />
        </svg>
      );
    case 'R': // Flame
      return (
        <svg aria-hidden="true" viewBox="0 0 24 24" className="w-[72%] h-[72%]" fill="currentColor">
          <path d="M13.2 2.3c.6 3.1-1.2 5.2-2.6 6.8-.9 1-1.4 2-1.1 3.1.2.8.9 1.2 1.5.7.9-.7 1.1-2 .9-3.2 2.6 1.5 5.4 4.3 5.4 7.7 0 3.1-2.5 5.3-5.8 5.3-3.5 0-6.2-2.5-6.2-6 0-3.7 2.8-6.6 5-9.5 1.1-1.4 2-3 2.9-4.9z" />
        </svg>
      );
    case 'G': // Tree
      return (
        <svg aria-hidden="true" viewBox="0 0 24 24" className="w-[72%] h-[72%]" fill="currentColor">
          <path d="M12 2.6c-2.6 0-4.6 1.8-4.9 4.2-1.8.6-3.1 2.3-3.1 4.3 0 2.4 1.9 4.4 4.3 4.5.8 0 1.6-.2 2.2-.6V20H8.8v1.6h6.4V20h-1.7v-5c.6.4 1.4.6 2.2.6 2.4-.1 4.3-2.1 4.3-4.5 0-2-1.3-3.7-3.1-4.3-.3-2.4-2.3-4.2-4.9-4.2z" />
        </svg>
      );
    case 'C': // Colorless diamond
      return (
        <svg aria-hidden="true" viewBox="0 0 24 24" className="w-[68%] h-[68%]" fill="currentColor">
          <path d="M12 2L20.5 12 12 22 3.5 12 12 2zm0 5.2L8 12l4 4.8 4-4.8-4-4.8z" />
        </svg>
      );
    case 'M': // Multicolor star
      return <span aria-hidden="true" className="leading-none">★</span>;
    case 'T': // Tap curved arrow
      return (
        <svg aria-hidden="true" viewBox="0 0 24 24" className="w-[74%] h-[74%]" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round">
          <path d="M5.5 13.5A6.5 6.5 0 0 1 17 8.5" />
          <polyline points="17.5 4.5 17.5 9.5 12.5 9.5" />
          <path d="M5.5 13.5v4" />
        </svg>
      );
    case 'Q': // Untap reverse curved arrow
      return (
        <svg aria-hidden="true" viewBox="0 0 24 24" className="w-[74%] h-[74%]" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round">
          <path d="M18.5 13.5A6.5 6.5 0 0 0 7 8.5" />
          <polyline points="6.5 4.5 6.5 9.5 11.5 9.5" />
          <path d="M18.5 13.5v4" />
        </svg>
      );
    case 'E': // Energy lightning bolt
      return (
        <svg aria-hidden="true" viewBox="0 0 24 24" className="w-[72%] h-[72%]" fill="currentColor">
          <path d="M13.5 2L5.5 13.5h5.5L9.8 22l8.7-11.5h-5.5L13.5 2z" />
        </svg>
      );
    case 'S': // Snow mana flake
      return (
        <svg aria-hidden="true" viewBox="0 0 24 24" className="w-[72%] h-[72%]" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round">
          <path d="M12 3v18M3 12h18M5.6 5.6l12.8 12.8M18.4 5.6L5.6 18.4" />
        </svg>
      );
    default:
      return <span aria-hidden="true" className="leading-none">{sym}</span>;
  }
}

export const ManaPip: React.FC<{ symbol: string; size?: 'xs' | 'sm' | 'md' | 'lg' }> = ({
  symbol,
  size = 'sm',
}) => {
  const clean = symbol.toUpperCase();
  const dim =
    size === 'xs'
      ? 'w-3.5 h-3.5 text-[9px]'
      : size === 'md'
      ? 'w-5 h-5 text-[11px]'
      : size === 'lg'
      ? 'w-6 h-6 text-xs'
      : 'w-4 h-4 text-[10px]';

  // Multicolor M badge
  if (clean === 'M') {
    return (
      <span
        role="img"
        aria-label="Multicolore"
        title="Multicolore"
        className={`inline-flex items-center justify-center rounded-full font-bold leading-none shadow-sm border border-amber-300/70 select-none ${dim}`}
        style={{
          background: 'conic-gradient(from 0deg, #f8e7b9, #3b82f6, #6b21a8, #ef4444, #22c55e, #f8e7b9)',
          color: '#0f172a',
        }}
      >
        <span aria-hidden="true">★</span>
      </span>
    );
  }

  // Phyrexian mana {W/P}, {U/P}, {B/P}, {R/P}, {G/P}, {C/P}, {P} and Hybrid Phyrexian {G/U/P}, {G/W/P}, {B/G/P}
  if (clean === 'P' || clean.endsWith('/P')) {
    const parts = clean.split('/').filter((p) => p !== 'P');
    if (parts.length === 2) {
      const left = BASE_COLORS[parts[0]] || { bg: '#cbd5e1', fg: '#0f172a' };
      const right = BASE_COLORS[parts[1]] || { bg: '#cbd5e1', fg: '#0f172a' };
      return (
        <span
          role="img"
          aria-label={`{${clean}} (Mana Ibrido Phyrexiano)`}
          title={`{${clean}} (Mana Ibrido Phyrexiano)`}
          className={`inline-flex items-center justify-center rounded-full font-bold leading-none shadow-sm border border-black/45 select-none ${dim}`}
          style={{
            background: `linear-gradient(135deg, ${left.bg} 50%, ${right.bg} 50%)`,
            color: left.fg,
          }}
        >
          <span aria-hidden="true">Φ</span>
        </span>
      );
    }
    const colKey = parts[0] || 'P';
    const col = BASE_COLORS[colKey] || { bg: '#cbd5e1', fg: '#0f172a' };
    return (
      <span
        role="img"
        aria-label={`{${clean}} (Mana Phyrexiano)`}
        title={`{${clean}} (Mana Phyrexiano)`}
        className={`inline-flex items-center justify-center rounded-full font-bold leading-none shadow-sm border border-black/45 select-none ${dim}`}
        style={{ backgroundColor: col.bg, color: col.fg }}
      >
        <span aria-hidden="true">Φ</span>
      </span>
    );
  }

  // Hybrid mana like W/U or 2/W
  if (clean.includes('/')) {
    const parts = clean.split('/');
    const left = BASE_COLORS[parts[0]] || { bg: '#cbd5e1', fg: '#0f172a' };
    const right = BASE_COLORS[parts[1]] || { bg: '#cbd5e1', fg: '#0f172a' };
    return (
      <span
        role="img"
        aria-label={`{${clean}}`}
        title={`{${clean}}`}
        className={`relative inline-flex items-center justify-center rounded-full font-extrabold leading-none shadow-sm border border-black/45 select-none overflow-hidden ${dim}`}
        style={{
          background: `linear-gradient(135deg, ${left.bg} 50%, ${right.bg} 50%)`,
        }}
      >
        <span
          className="absolute top-[7%] left-[7%] w-[48%] h-[48%] inline-flex items-center justify-center text-[0.58em]"
          style={{ color: left.fg }}
        >
          {renderVectorGlyph(parts[0])}
        </span>
        <span
          className="absolute bottom-[7%] right-[7%] w-[48%] h-[48%] inline-flex items-center justify-center text-[0.58em]"
          style={{ color: right.fg }}
        >
          {renderVectorGlyph(parts[1])}
        </span>
      </span>
    );
  }

  const style = BASE_COLORS[clean] || { bg: '#cbd5e1', fg: '#0f172a' };
  const label = MANA_COLOR_NAMES[clean] ? `${MANA_COLOR_NAMES[clean]} ({${clean}})` : `{${clean}}`;
  return (
    <span
      role="img"
      aria-label={label}
      title={`{${clean}}`}
      className={`inline-flex items-center justify-center rounded-full font-bold leading-none shadow-sm border border-black/35 select-none ${dim}`}
      style={{ backgroundColor: style.bg, color: style.fg }}
    >
      {renderVectorGlyph(clean)}
    </span>
  );
};

export const ManaCost: React.FC<{ cost?: string; size?: 'xs' | 'sm' | 'md' }> = ({
  cost,
  size = 'sm',
}) => {
  if (typeof cost !== 'string' || !cost) return null;
  const safeCost = cost.slice(0, 120);
  if (safeCost.includes('//')) {
    const halves = safeCost
      .split('//')
      .map((part) => extractManaSymbols(part))
      .filter((syms) => syms.length > 0);
    if (!halves.length) return null;
    return (
      <span className="inline-flex items-center gap-0.5 flex-wrap">
        {halves.map((syms, halfIdx) => (
          <React.Fragment key={halfIdx}>
            {halfIdx > 0 && (
              <span aria-hidden="true" className="text-[10px] font-mono text-slate-400 px-0.5 select-none">
                //
              </span>
            )}
            {syms.map((sym, idx) => (
              <ManaPip key={`${halfIdx}-${sym}-${idx}`} symbol={sym} size={size} />
            ))}
          </React.Fragment>
        ))}
      </span>
    );
  }
  const symbols = extractManaSymbols(safeCost);
  if (!symbols.length) return null;
  return (
    <span className="inline-flex items-center gap-0.5 flex-wrap">
      {symbols.map((sym, idx) => (
        <ManaPip key={`${sym}-${idx}`} symbol={sym} size={size} />
      ))}
    </span>
  );
};

export const ColorIdentityPips: React.FC<{ colors?: string[]; size?: 'xs' | 'sm' | 'md' }> = ({
  colors,
  size = 'xs',
}) => {
  const list = colors && colors.length ? colors : ['C'];
  return (
    <span className="inline-flex items-center gap-0.5">
      {list.map((c) => (
        <ManaPip key={c} symbol={c} size={size} />
      ))}
    </span>
  );
};

function renderInlineManaSegments(segment: string, keyPrefix: string, size: 'xs' | 'sm'): React.ReactNode[] {
  const parts = segment.split(/(\{[^}]+\})/g);
  return parts.map((part, idx) => {
    if (part.startsWith('{') && part.endsWith('}') && part.length > 2) {
      const inner = part.slice(1, -1).trim();
      if (inner) {
        return (
          <span key={`${keyPrefix}-m-${idx}`} className="inline-flex align-text-bottom mx-[1.5px]">
            <ManaPip symbol={inner} size={size} />
          </span>
        );
      }
    }
    return <React.Fragment key={`${keyPrefix}-t-${idx}`}>{part}</React.Fragment>;
  });
}

/**
 * Renders MTG Oracle text (or Scryfall ruling text) with inline SVG mana/tap symbols
 * and italicized reminder text in parentheses.
 */
export const OracleText: React.FC<{
  text?: string;
  size?: 'xs' | 'sm';
  className?: string;
}> = ({ text, size = 'xs', className = '' }) => {
  if (typeof text !== 'string' || !text) return null;
  const lines = text.slice(0, 4000).split('\n').slice(0, 80);

  return (
    <div className={`space-y-1.5 leading-relaxed ${className}`}>
      {lines.map((rawLine, lineIdx) => {
        const trimmed = rawLine.trim();
        if (!trimmed) return null;
        if (trimmed === '//') {
          return (
            <div key={lineIdx} className="flex items-center gap-2 py-0.5">
              <div className="h-px flex-1 bg-slate-700/80" />
              <span className="text-[10px] font-mono text-slate-500">//</span>
              <div className="h-px flex-1 bg-slate-700/80" />
            </div>
          );
        }

        // Italicize parenthetical reminder text while keeping inline mana symbols inside it
        const reminderParts = rawLine.split(/(\([^)]+\))/g);
        return (
          <p key={lineIdx} className="m-0">
            {reminderParts.map((chunk, cIdx) => {
              if (chunk.startsWith('(') && chunk.endsWith(')')) {
                return (
                  <span key={`${lineIdx}-r-${cIdx}`} className="italic text-slate-400">
                    {renderInlineManaSegments(chunk, `${lineIdx}-r-${cIdx}`, size)}
                  </span>
                );
              }
              return (
                <React.Fragment key={`${lineIdx}-n-${cIdx}`}>
                  {renderInlineManaSegments(chunk, `${lineIdx}-n-${cIdx}`, size)}
                </React.Fragment>
              );
            })}
          </p>
        );
      })}
    </div>
  );
};

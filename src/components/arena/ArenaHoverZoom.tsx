import React, { useEffect, useState } from 'react';
import { EyeOff } from 'lucide-react';
import { getCardImageUrl, handleCardImgError } from '../../lib/mtgUtils';
import {
  ARENA_KEYWORD_LABELS,
  extractCardKeywords,
  getPermanentEffectiveStats,
} from '../../lib/arenaEngine';
import type { ArenaCardSnapshot, ArenaPermanent } from '../../types/arena';

export interface ArenaHoverZoomTarget {
  card: ArenaCardSnapshot;
  perm?: ArenaPermanent;
  faceDownHidden?: boolean;
  commandTax?: number;
  zoneLabel?: string;
  anchorRect: {
    left: number;
    right: number;
    top: number;
    bottom: number;
    width: number;
    height: number;
  };
}

interface ArenaHoverZoomProps {
  target: ArenaHoverZoomTarget | null;
  onDismiss: () => void;
}

/**
 * High-resolution floating card zoom preview on mouse hover.
 * - Non-blocking (`pointer-events-none`) so card clicking/menu interactions never flicker
 * - Automatically shows BOTH faces side-by-side for Double-Faced Cards (DFCs)
 * - Smartly positioned away from the hovered card and clamped within the viewport
 * - Dismissible with `Escape` (WCAG 1.4.13)
 */
export const ArenaHoverZoom: React.FC<ArenaHoverZoomProps> = ({ target, onDismiss }) => {
  const [viewport, setViewport] = useState(() => ({
    w: typeof window !== 'undefined' ? window.innerWidth : 1280,
    h: typeof window !== 'undefined' ? window.innerHeight : 800,
  }));

  useEffect(() => {
    const onResize = () => {
      setViewport({ w: window.innerWidth, h: window.innerHeight });
    };
    window.addEventListener('resize', onResize, { passive: true });
    return () => window.removeEventListener('resize', onResize);
  }, []);

  useEffect(() => {
    if (!target) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onDismiss();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [target, onDismiss]);

  if (!target) return null;

  const { card, perm, faceDownHidden, commandTax, zoneLabel, anchorRect } = target;
  const hasBackFace = !faceDownHidden && Boolean(card.imageBack);
  const showDualDfc = hasBackFace && viewport.w >= 900;

  const singleW = viewport.w >= 1440 ? 290 : 264;
  const singleH = Math.round(singleW * 1.4);
  const dualW = showDualDfc ? 236 * 2 + 10 : singleW;
  const cardH = showDualDfc ? Math.round(236 * 1.4) : singleH;

  const kws = perm ? extractCardKeywords(card, perm.faceDown, perm.note) : extractCardKeywords(card, faceDownHidden);
  const stats = perm ? getPermanentEffectiveStats(perm) : null;
  const counterEntries = perm ? Object.entries(perm.counters || {}).filter(([, v]) => v > 0) : [];
  const hasFooter =
    Boolean(zoneLabel) ||
    Boolean(commandTax && commandTax > 0) ||
    Boolean(stats?.isCreature) ||
    counterEntries.length > 0 ||
    kws.length > 0 ||
    Boolean(perm?.note);

  const totalW = dualW + 16;
  const totalH = cardH + (hasFooter ? 58 : 16);
  const pad = 14;

  // Determine whether hovered card is inside the bottom dock tray
  const isInBottomDock = anchorRect.bottom > viewport.h - 230;

  let left: number;
  let top: number;

  if (isInBottomDock) {
    // Float cleanly directly above the dock card, centered horizontally on it
    const centerX = anchorRect.left + anchorRect.width / 2;
    left = Math.max(pad, Math.min(centerX - totalW / 2, viewport.w - totalW - pad));
    top = Math.max(pad, anchorRect.top - totalH - 18);
  } else {
    // Battlefield / Stack card: float to the right if room, else to the left, else best fit
    const spaceRight = viewport.w - anchorRect.right;
    const spaceLeft = anchorRect.left;
    if (spaceRight >= totalW + 18) {
      left = anchorRect.right + 14;
    } else if (spaceLeft >= totalW + 18) {
      left = anchorRect.left - totalW - 14;
    } else {
      left = spaceRight >= spaceLeft ? viewport.w - totalW - pad : pad;
    }
    const centerY = anchorRect.top + anchorRect.height / 2;
    top = Math.max(pad, Math.min(centerY - totalH / 2, viewport.h - totalH - pad));
  }

  const primaryUrl =
    perm?.flipped && card.imageBack ? card.imageBack : getCardImageUrl(card);
  const secondaryUrl =
    perm?.flipped && card.imageBack ? getCardImageUrl(card) : card.imageBack;

  return (
    <div
      role="tooltip"
      aria-live="off"
      style={{
        left: `${Math.round(left)}px`,
        top: `${Math.round(top)}px`,
        width: `${totalW}px`,
      }}
      className="fixed z-[110] pointer-events-none select-none rounded-2xl bg-[#0b0e1a]/96 border border-indigo-400/45 p-2 shadow-[0_24px_64px_-12px_rgba(0,0,0,0.92)] backdrop-blur-md transition-opacity duration-100"
    >
      {faceDownHidden ? (
        <div
          style={{ height: `${cardH}px` }}
          className="w-full rounded-xl bg-gradient-to-br from-slate-800 via-indigo-950 to-slate-950 border border-indigo-400/30 flex flex-col items-center justify-center p-5 text-center gap-2"
        >
          <EyeOff className="w-10 h-10 text-indigo-300" />
          <div className="font-display text-base font-bold text-white">Carta a faccia in giù</div>
          <p className="text-xs text-slate-300">
            Creatura 2/2 coperta (Morph / Manifest / Cloak). Identità protetta dal Fog-of-War.
          </p>
        </div>
      ) : perm?.isToken && !card.image ? (
        <div
          style={{ height: `${cardH}px` }}
          className="w-full rounded-xl bg-gradient-to-br from-emerald-950 via-slate-900 to-indigo-950 border border-emerald-400/45 p-5 flex flex-col justify-between text-left"
        >
          <div>
            <div className="text-[11px] font-bold uppercase tracking-wider text-emerald-300">Pedina (Token)</div>
            <div className="font-display text-xl font-bold text-white mt-1">{card.name}</div>
            <div className="text-xs text-slate-300 mt-0.5">{card.typeLine}</div>
          </div>
          {card.oracleText && (
            <p className="text-xs text-slate-200 leading-relaxed bg-black/35 rounded-xl p-3 border border-white/10">
              {card.oracleText}
            </p>
          )}
          {stats?.isCreature && (
            <div className="self-end px-3 py-1 rounded-xl bg-black/80 border border-emerald-400/50 font-mono text-lg font-extrabold text-emerald-200">
              {stats.power}/{stats.toughness}
            </div>
          )}
        </div>
      ) : (
        <div className={`flex items-start gap-2.5 ${showDualDfc ? 'justify-center' : ''}`}>
          <img
            src={primaryUrl}
            alt={card.name}
            onError={(e) => handleCardImgError(e, card.name, card.scryfallId)}
            style={{ width: `${showDualDfc ? 236 : singleW}px`, height: `${cardH}px` }}
            className="object-cover rounded-xl shadow-lg border border-white/10 bg-slate-950"
          />
          {showDualDfc && secondaryUrl && (
            <img
              src={secondaryUrl}
              alt={`${card.name} (Retro)`}
              onError={(e) => handleCardImgError(e, card.name, card.scryfallId)}
              style={{ width: '236px', height: `${cardH}px` }}
              className="object-cover rounded-xl shadow-lg border border-sky-400/35 bg-slate-950"
            />
          )}
        </div>
      )}

      {/* Compact live status bar underneath the zoomed card */}
      {hasFooter && (
        <div className="mt-1.5 px-1.5 flex flex-wrap items-center justify-between gap-1 text-[10px]">
          <div className="flex flex-wrap items-center gap-1 min-w-0">
            {zoneLabel && (
              <span className="px-1.5 py-0.5 rounded-md bg-slate-800/95 text-slate-300 font-semibold">
                {zoneLabel}
              </span>
            )}
            {Boolean(commandTax && commandTax > 0) && (
              <span className="px-1.5 py-0.5 rounded-md bg-amber-500/20 border border-amber-400/40 text-amber-200 font-bold">
                Tassa +{commandTax}
              </span>
            )}
            {counterEntries.slice(0, 3).map(([k, v]) => (
              <span
                key={k}
                className="px-1.5 py-0.5 rounded-md bg-indigo-500/25 border border-indigo-400/40 text-indigo-100 font-bold"
              >
                {k}: {v}
              </span>
            ))}
            {kws.slice(0, 3).map((kw) => (
              <span
                key={kw}
                className="px-1.5 py-0.5 rounded-md bg-slate-900 border border-slate-700 text-sky-200 font-semibold"
              >
                {ARENA_KEYWORD_LABELS[kw]}
              </span>
            ))}
            {perm?.note && (
              <span className="px-1.5 py-0.5 rounded-md bg-amber-500/20 text-amber-200 font-semibold">
                📝 {perm.note}
              </span>
            )}
          </div>
          {stats?.isCreature && (
            <span className="px-2 py-0.5 rounded-md bg-emerald-500/20 border border-emerald-400/45 font-mono font-extrabold text-emerald-200 shrink-0">
              {stats.power}/{stats.toughness}
            </span>
          )}
        </div>
      )}
    </div>
  );
};

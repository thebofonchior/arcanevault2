import React, { useId } from 'react';

interface MtgCardBackProps {
  className?: string;
  /** Subtle title for accessibility when rendered standalone */
  label?: string;
}

/**
 * Realistic classic tabletop Magic-style card back rendered as a crisp,
 * zero-latency, CSP-safe vector illustration.
 * Features the iconic matte black rim, marbled dark-brown leather border,
 * ornate bronze inner frame, deep cobalt-blue marbled oval, warm ochre
 * parchment medallion, sculpted gold-and-navy crest, bottom plaque, and the
 * 5 glossy 3D WUBRG mana spheres in clockwise pentagon order.
 */
export const MtgCardBack: React.FC<MtgCardBackProps> = ({
  className = 'w-full h-full',
  label = 'Retro carta Magic',
}) => {
  const uid = useId().replace(/[^a-zA-Z0-9_-]/g, '');
  const id = (name: string) => `${uid}_${name}`;

  // 5 WUBRG mana spheres in clockwise pentagon centered at (125, 212), radius 32
  const orbs = [
    { key: 'W', cx: 125.0, cy: 180.0, hi: '#fffdf2', mid: '#e8d8ab', dark: '#7c6a43', rim: '#f7ecc8' },
    { key: 'U', cx: 155.4, cy: 202.1, hi: '#7fd0ff', mid: '#1f74c9', dark: '#0a2952', rim: '#78c3f5' },
    { key: 'B', cx: 143.8, cy: 237.9, hi: '#8d8394', mid: '#3a3240', dark: '#110d14', rim: '#7b7085' },
    { key: 'R', cx: 106.2, cy: 237.9, hi: '#ff9675', mid: '#d13620', dark: '#5c0e06', rim: '#f0785a' },
    { key: 'G', cx: 94.6, cy: 202.1, hi: '#7ceb9a', mid: '#1f8a46', dark: '#083819', rim: '#6ad98a' },
  ];

  return (
    <svg
      viewBox="0 0 250 350"
      xmlns="http://www.w3.org/2000/svg"
      role="img"
      aria-label={label}
      preserveAspectRatio="xMidYMid slice"
      className={`block select-none ${className}`}
    >
      <defs>
        {/* Dark-brown marbled leather base gradient */}
        <linearGradient id={id('leatherBase')} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stopColor="#5d391c" />
          <stop offset="32%" stopColor="#462812" />
          <stop offset="68%" stopColor="#351d0c" />
          <stop offset="100%" stopColor="#241206" />
        </linearGradient>

        {/* Warm marbled leather mottling spots */}
        <radialGradient id={id('marbleA')} cx="24%" cy="18%" r="48%">
          <stop offset="0%" stopColor="#7a4c25" stopOpacity="0.58" />
          <stop offset="55%" stopColor="#523016" stopOpacity="0.22" />
          <stop offset="100%" stopColor="#221105" stopOpacity="0" />
        </radialGradient>
        <radialGradient id={id('marbleB')} cx="82%" cy="84%" r="52%">
          <stop offset="0%" stopColor="#6b411e" stopOpacity="0.5" />
          <stop offset="60%" stopColor="#3b200d" stopOpacity="0.2" />
          <stop offset="100%" stopColor="#1b0d04" stopOpacity="0" />
        </radialGradient>
        <radialGradient id={id('marbleC')} cx="78%" cy="15%" r="36%">
          <stop offset="0%" stopColor="#261306" stopOpacity="0.65" />
          <stop offset="100%" stopColor="#261306" stopOpacity="0" />
        </radialGradient>
        <radialGradient id={id('marbleD')} cx="18%" cy="82%" r="38%">
          <stop offset="0%" stopColor="#1f0e04" stopOpacity="0.6" />
          <stop offset="100%" stopColor="#1f0e04" stopOpacity="0" />
        </radialGradient>

        {/* Ornate antique bronze/gold border gradient */}
        <linearGradient id={id('bronzeFrame')} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stopColor="#d8aa63" />
          <stop offset="28%" stopColor="#9c6c31" />
          <stop offset="52%" stopColor="#e3bd78" />
          <stop offset="78%" stopColor="#7a5120" />
          <stop offset="100%" stopColor="#b88744" />
        </linearGradient>

        {/* Deep cobalt-blue marbled outer halo oval */}
        <radialGradient id={id('blueOval')} cx="44%" cy="34%" r="68%">
          <stop offset="0%" stopColor="#32669c" />
          <stop offset="42%" stopColor="#1c4069" />
          <stop offset="78%" stopColor="#102845" />
          <stop offset="100%" stopColor="#091628" />
        </radialGradient>
        <radialGradient id={id('blueCloudA')} cx="28%" cy="24%" r="44%">
          <stop offset="0%" stopColor="#5897d4" stopOpacity="0.38" />
          <stop offset="100%" stopColor="#1a3b61" stopOpacity="0" />
        </radialGradient>
        <radialGradient id={id('blueCloudB')} cx="74%" cy="76%" r="46%">
          <stop offset="0%" stopColor="#4c88c4" stopOpacity="0.3" />
          <stop offset="100%" stopColor="#0b1c30" stopOpacity="0" />
        </radialGradient>

        {/* Warm golden-ochre parchment center medallion */}
        <radialGradient id={id('tanOval')} cx="46%" cy="32%" r="68%">
          <stop offset="0%" stopColor="#e7c688" />
          <stop offset="38%" stopColor="#c99953" />
          <stop offset="76%" stopColor="#9c6c2d" />
          <stop offset="100%" stopColor="#6b4518" />
        </radialGradient>

        {/* Subtle warm inner sheen over tan parchment */}
        <linearGradient id={id('parchmentSheen')} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#fff2cf" stopOpacity="0.24" />
          <stop offset="45%" stopColor="#c9974e" stopOpacity="0" />
          <stop offset="100%" stopColor="#3b2209" stopOpacity="0.36" />
        </linearGradient>

        {/* Sculpted gold crest text gradient */}
        <linearGradient id={id('goldText')} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#fff3c4" />
          <stop offset="32%" stopColor="#e6b85c" />
          <stop offset="68%" stopColor="#b97f2b" />
          <stop offset="100%" stopColor="#7a4c13" />
        </linearGradient>

        {/* Metallic ribbon gradient */}
        <linearGradient id={id('ribbonGrad')} x1="0" y1="0" x2="1" y2="0">
          <stop offset="0%" stopColor="#162e4d" />
          <stop offset="50%" stopColor="#264f80" />
          <stop offset="100%" stopColor="#122640" />
        </linearGradient>

        {/* Individual 3D sphere radial gradients */}
        {orbs.map((o) => (
          <radialGradient key={o.key} id={id(`orb_${o.key}`)} cx="34%" cy="30%" r="68%">
            <stop offset="0%" stopColor={o.hi} />
            <stop offset="46%" stopColor={o.mid} />
            <stop offset="100%" stopColor={o.dark} />
          </radialGradient>
        ))}

        {/* Clip paths for marbled layers */}
        <clipPath id={id('leatherClip')}>
          <rect x="11" y="11" width="228" height="328" rx="9" />
        </clipPath>
        <clipPath id={id('blueOvalClip')}>
          <ellipse cx="125" cy="175" rx="95" ry="141" />
        </clipPath>
        <clipPath id={id('tanOvalClip')}>
          <ellipse cx="125" cy="175" rx="84" ry="129" />
        </clipPath>
      </defs>

      {/* 1. Classic Matte Black Outer Card Rim */}
      <rect x="0" y="0" width="250" height="350" fill="#0b0908" />
      <rect
        x="2"
        y="2"
        width="246"
        height="346"
        rx="12"
        fill="none"
        stroke="#1e1814"
        strokeWidth="1.2"
      />

      {/* 2. Marbled Dark-Brown Leather Frame */}
      <g clipPath={`url(#${id('leatherClip')})`}>
        <rect x="11" y="11" width="228" height="328" fill={`url(#${id('leatherBase')})`} />
        <rect x="11" y="11" width="228" height="328" fill={`url(#${id('marbleA')})`} />
        <rect x="11" y="11" width="228" height="328" fill={`url(#${id('marbleB')})`} />
        <rect x="11" y="11" width="228" height="328" fill={`url(#${id('marbleC')})`} />
        <rect x="11" y="11" width="228" height="328" fill={`url(#${id('marbleD')})`} />
        {/* Organic mottled leather grain patches */}
        <ellipse cx="52" cy="84" rx="44" ry="26" fill="#6b411e" opacity="0.22" />
        <ellipse cx="198" cy="112" rx="38" ry="48" fill="#1e0f05" opacity="0.28" />
        <ellipse cx="48" cy="264" rx="42" ry="34" fill="#6e4320" opacity="0.2" />
        <ellipse cx="196" cy="272" rx="44" ry="28" fill="#5e3718" opacity="0.22" />
      </g>

      {/* 3. Ornate Engraved Bronze Rectangular Frame & Corner Brackets */}
      <rect
        x="12"
        y="12"
        width="226"
        height="326"
        rx="8"
        fill="none"
        stroke="#170b04"
        strokeWidth="2.5"
      />
      <rect
        x="16.5"
        y="16.5"
        width="217"
        height="317"
        rx="6"
        fill="none"
        stroke={`url(#${id('bronzeFrame')})`}
        strokeWidth="2.2"
      />
      <rect
        x="21.5"
        y="21.5"
        width="207"
        height="307"
        rx="4"
        fill="none"
        stroke="#211106"
        strokeWidth="1.4"
      />

      {/* Four classic decorative corner rivets / filigree brackets */}
      {[
        { x: 25, y: 25 },
        { x: 225, y: 25 },
        { x: 25, y: 325 },
        { x: 225, y: 325 },
      ].map((pt, i) => (
        <g key={i}>
          <circle cx={pt.x} cy={pt.y} r="5.5" fill="#2a1609" stroke={`url(#${id('bronzeFrame')})`} strokeWidth="1.2" />
          <circle cx={pt.x} cy={pt.y} r="2.2" fill="#d9ad64" opacity="0.85" />
        </g>
      ))}

      {/* 4. Deep Cobalt-Blue Marbled Outer Oval Aura */}
      <g clipPath={`url(#${id('blueOvalClip')})`}>
        <ellipse cx="125" cy="175" rx="95" ry="141" fill={`url(#${id('blueOval')})`} />
        <ellipse cx="125" cy="175" rx="95" ry="141" fill={`url(#${id('blueCloudA')})`} />
        <ellipse cx="125" cy="175" rx="95" ry="141" fill={`url(#${id('blueCloudB')})`} />
        {/* Subtle luminous swirling veins inside blue halo */}
        <path
          d="M 48 110 Q 95 75 150 96 T 206 142"
          fill="none"
          stroke="#6fb3ee"
          strokeOpacity="0.18"
          strokeWidth="6"
        />
        <path
          d="M 44 236 Q 112 268 188 232"
          fill="none"
          stroke="#6fb3ee"
          strokeOpacity="0.16"
          strokeWidth="5"
        />
      </g>
      <ellipse
        cx="125"
        cy="175"
        rx="95"
        ry="141"
        fill="none"
        stroke="#0a1624"
        strokeWidth="3.2"
      />
      <ellipse
        cx="125"
        cy="175"
        rx="93.5"
        ry="139.5"
        fill="none"
        stroke="#6298c9"
        strokeOpacity="0.45"
        strokeWidth="1"
      />

      {/* 5. Warm Golden-Ochre Parchment Inner Oval Medallion */}
      <g clipPath={`url(#${id('tanOvalClip')})`}>
        <ellipse cx="125" cy="175" rx="84" ry="129" fill={`url(#${id('tanOval')})`} />
        <ellipse cx="125" cy="175" rx="84" ry="129" fill={`url(#${id('parchmentSheen')})`} />
        {/* Delicate classical background filigree compass arcs */}
        <ellipse
          cx="125"
          cy="175"
          rx="74"
          ry="118"
          fill="none"
          stroke="#5c3912"
          strokeOpacity="0.28"
          strokeWidth="1"
          strokeDasharray="3 3"
        />
        <circle
          cx="125"
          cy="212"
          r="46"
          fill="none"
          stroke="#593711"
          strokeOpacity="0.26"
          strokeWidth="1.2"
        />
      </g>
      {/* Double engraved bronze oval rim */}
      <ellipse
        cx="125"
        cy="175"
        rx="84"
        ry="129"
        fill="none"
        stroke="#2f1a08"
        strokeWidth="3.5"
      />
      <ellipse
        cx="125"
        cy="175"
        rx="82.5"
        ry="127.5"
        fill="none"
        stroke="#ebc986"
        strokeOpacity="0.72"
        strokeWidth="1.2"
      />
      <ellipse
        cx="125"
        cy="175"
        rx="79"
        ry="123.5"
        fill="none"
        stroke="#4f2e0e"
        strokeOpacity="0.65"
        strokeWidth="1"
      />

      {/* 6. Classic Sculpted Arched Crest (Gold Beveled Serif with Deep Navy Outline) */}
      <g>
        {/* Top ornamental flourish diamond */}
        <path
          d="M 125 60 L 132 68 L 125 76 L 118 68 Z"
          fill={`url(#${id('goldText')})`}
          stroke="#132945"
          strokeWidth="1.5"
        />
        <path
          d="M 80 68 Q 100 63 114 68 M 136 68 Q 150 63 170 68"
          fill="none"
          stroke="#4d2c0e"
          strokeWidth="1.3"
          strokeLinecap="round"
        />

        {/* Deep cast shadow behind main crest letters */}
        <text
          x="125"
          y="113"
          textAnchor="middle"
          fontFamily="Georgia, 'Times New Roman', serif"
          fontWeight="900"
          fontSize="31"
          letterSpacing="2.4"
          fill="#0c1c30"
          opacity="0.78"
        >
          ARCANE
        </text>
        {/* Navy stroke + gleaming gold embossed fill */}
        <text
          x="125"
          y="110.5"
          textAnchor="middle"
          fontFamily="Georgia, 'Times New Roman', serif"
          fontWeight="900"
          fontSize="31"
          letterSpacing="2.4"
          fill={`url(#${id('goldText')})`}
          stroke="#102642"
          strokeWidth="2.8"
          paintOrder="stroke fill"
        >
          ARCANE
        </text>

        {/* Classic dark-blue & gold sub-banner ribbon */}
        <path
          d="M 62 121 L 188 121 L 182 138 L 68 138 Z"
          fill={`url(#${id('ribbonGrad')})`}
          stroke="#d8ae64"
          strokeWidth="1.4"
        />
        <text
          x="125"
          y="133"
          textAnchor="middle"
          fontFamily="Georgia, 'Times New Roman', serif"
          fontWeight="700"
          fontSize="10.2"
          letterSpacing="2.8"
          fill="#f2d593"
        >
          THE VAULT
        </text>
      </g>

      {/* 7. Five Glossy 3D WUBRG Mana Spheres in Exact Clockwise Pentagon */}
      <g>
        {/* Subtle engraved pentagon ring connecting the 5 sockets */}
        <polygon
          points="125,180 155.4,202.1 143.8,237.9 106.2,237.9 94.6,202.1"
          fill="none"
          stroke="#593510"
          strokeOpacity="0.45"
          strokeWidth="1.1"
        />
        {/* Subtle inner centerpiece star */}
        <circle cx="125" cy="212" r="7.5" fill="#73491b" fillOpacity="0.35" stroke="#52310f" strokeWidth="1" />
        <circle cx="125" cy="212" r="2.6" fill="#e5be75" opacity="0.75" />

        {orbs.map((o) => (
          <g key={o.key}>
            {/* Recessed dark bevel socket */}
            <circle cx={o.cx} cy={o.cy + 1.2} r="13.2" fill="#231206" opacity="0.75" />
            <circle cx={o.cx} cy={o.cy} r="12.4" fill="#3b220d" stroke="#d5a659" strokeWidth="1.2" />
            {/* Glossy 3D mana orb */}
            <circle cx={o.cx} cy={o.cy} r="10.8" fill={`url(#${id(`orb_${o.key}`)})`} />
            {/* Specular upper-left glass highlight */}
            <ellipse
              cx={o.cx - 3.4}
              cy={o.cy - 3.6}
              rx="3.7"
              ry="2.3"
              transform={`rotate(-28 ${o.cx - 3.4} ${o.cy - 3.6})`}
              fill="#ffffff"
              opacity="0.72"
            />
            {/* Bottom rim bounce light */}
            <path
              d={`M ${o.cx - 5.5} ${o.cy + 5.6} A 8.5 8.5 0 0 0 ${o.cx + 5.5} ${o.cy + 5.6}`}
              fill="none"
              stroke={o.rim}
              strokeOpacity="0.55"
              strokeWidth="1.2"
              strokeLinecap="round"
            />
          </g>
        ))}
      </g>

      {/* 8. Classic Lower Dark-and-Gold Cartouche Plaque (DECKMASTER silhouette) */}
      <g>
        <rect
          x="74"
          y="269"
          width="102"
          height="22"
          rx="4"
          fill="#110c09"
          stroke={`url(#${id('bronzeFrame')})`}
          strokeWidth="1.7"
        />
        <rect
          x="77"
          y="272"
          width="96"
          height="16"
          rx="2.5"
          fill="none"
          stroke="#593a17"
          strokeWidth="0.8"
        />
        <text
          x="125"
          y="283.5"
          textAnchor="middle"
          fontFamily="Georgia, 'Times New Roman', serif"
          fontWeight="700"
          fontSize="8.8"
          letterSpacing="1.6"
          fill="#e7c37c"
        >
          ARCANE VAULT
        </text>
      </g>

      {/* Subtle top-to-bottom natural card finish vignette */}
      <rect
        x="0"
        y="0"
        width="250"
        height="350"
        fill="none"
        stroke="#000000"
        strokeOpacity="0.25"
        strokeWidth="4"
      />
    </svg>
  );
};

interface MtgCustomTokenFallbackProps {
  name: string;
  typeLine: string;
  colors?: string[];
  oracleText?: string;
  power?: string;
  toughness?: string;
  compact?: boolean;
  large?: boolean;
  showCenterBadge?: boolean;
  className?: string;
}

function getTokenFramePalette(colors?: string[]) {
  const c = (colors || []).filter((x) => ['W', 'U', 'B', 'R', 'G'].includes(x));
  if (c.length > 1) {
    return {
      outer: 'from-[#8c6a2b] via-[#594119] to-[#2e200b]',
      art: 'from-[#3a2b12] via-[#1f170b] to-[#120d06]',
      border: 'border-[#d6ae63]/65',
      accent: 'text-[#f3d796]',
    };
  }
  switch (c[0]) {
    case 'W':
      return {
        outer: 'from-[#d8cfb7] via-[#9e947d] to-[#575041]',
        art: 'from-[#423d31] via-[#24211a] to-[#14120e]',
        border: 'border-[#efe6cf]/70',
        accent: 'text-[#faf3de]',
      };
    case 'U':
      return {
        outer: 'from-[#285a8f] via-[#17395e] to-[#0b1e36]',
        art: 'from-[#183c63] via-[#0e233b] to-[#081322]',
        border: 'border-[#6cb2f5]/60',
        accent: 'text-[#bae0ff]',
      };
    case 'B':
      return {
        outer: 'from-[#3d3545] via-[#241f29] to-[#110e14]',
        art: 'from-[#282030] via-[#17121c] to-[#0b090e]',
        border: 'border-[#9989ab]/55',
        accent: 'text-[#dcd0eb]',
      };
    case 'R':
      return {
        outer: 'from-[#8f3020] via-[#5c1c12] to-[#2e0c07]',
        art: 'from-[#4f1910] via-[#2b0d08] to-[#170604]',
        border: 'border-[#eb7d63]/60',
        accent: 'text-[#ffd2c4]',
      };
    case 'G':
      return {
        outer: 'from-[#236139] via-[#154024] to-[#092112]',
        art: 'from-[#164226] via-[#0d2616] to-[#06140b]',
        border: 'border-[#65c986]/60',
        accent: 'text-[#c4f7d5]',
      };
    default:
      return {
        outer: 'from-[#6b7685] via-[#414a57] to-[#21262e]',
        art: 'from-[#2c3440] via-[#191e26] to-[#0e1117]',
        border: 'border-[#a5b3c4]/55',
        accent: 'text-[#e2e8f0]',
      };
  }
}

/**
 * Polished MTG-framed custom token card shown when a player spawns a custom
 * token without selecting an official Scryfall token artwork.
 */
export const MtgCustomTokenFallback: React.FC<MtgCustomTokenFallbackProps> = ({
  name,
  typeLine,
  colors,
  oracleText,
  power,
  toughness,
  compact = false,
  large = false,
  showCenterBadge = true,
  className = 'w-full h-full',
}) => {
  const palette = getTokenFramePalette(colors);
  const cleanType = typeLine.replace(/^Token\s+/i, '');

  return (
    <div
      className={`relative bg-[#0b0a09] p-[4%] flex flex-col text-left select-none ${className}`}
    >
      <div
        className={`w-full h-full rounded-[6px] bg-gradient-to-b ${palette.outer} border ${palette.border} p-[5%] flex flex-col gap-[4%] overflow-hidden`}
      >
        {/* Top Token Nameplate */}
        <div className="rounded-[4px] bg-black/75 border border-white/20 px-1.5 py-0.5 text-center shrink-0">
          <div
            className={`font-display font-bold text-white truncate leading-tight ${
              large ? 'text-sm' : compact ? 'text-[9px]' : 'text-[10px]'
            }`}
          >
            {name}
          </div>
        </div>

        {/* Center Arcane Art Window */}
        <div
          className={`relative flex-1 min-h-0 rounded-[4px] bg-gradient-to-br ${palette.art} border border-white/15 flex items-center justify-center overflow-hidden`}
        >
          <svg
            viewBox="0 0 100 100"
            className="w-4/5 h-4/5 opacity-25 pointer-events-none"
            aria-hidden="true"
          >
            <circle cx="50" cy="50" r="38" fill="none" stroke="currentColor" strokeWidth="1.5" className={palette.accent} />
            <polygon
              points="50,14 82,70 18,70"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.2"
              className={palette.accent}
            />
            <polygon
              points="50,86 18,30 82,30"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.2"
              className={palette.accent}
            />
          </svg>
          {showCenterBadge && (
            <span
              className={`absolute px-2 py-0.5 rounded-md bg-black/80 border border-white/20 text-white font-bold tracking-wide shadow-md ${
                large ? 'text-xs px-3 py-1' : 'text-[9px]'
              }`}
            >
              Token
            </span>
          )}
        </div>

        {/* Type Line Strip */}
        <div className="rounded-[3px] bg-black/70 border border-white/15 px-1.5 py-0.5 shrink-0">
          <div
            className={`truncate font-semibold ${palette.accent} ${
              large ? 'text-[11px]' : 'text-[8px]'
            }`}
          >
            {cleanType || 'Creature'}
          </div>
        </div>

        {/* Oracle Rules Box (only when present or large) */}
        {(oracleText || large) && (
          <div
            className={`rounded-[3px] bg-black/55 border border-white/10 px-1.5 py-1 text-slate-200 leading-snug shrink-0 ${
              large ? 'text-[11px] max-h-24 overflow-y-auto' : 'text-[8px] line-clamp-2'
            }`}
          >
            {oracleText || 'Pedina personalizzata'}
          </div>
        )}

        {/* Large preview P/T box (battlefield cards render their own live effective P/T badge) */}
        {large && power !== undefined && toughness !== undefined && power !== '' && (
          <div className="self-end mt-auto px-2.5 py-0.5 rounded-md bg-black/85 border border-white/25 font-mono text-sm font-extrabold text-white">
            {power}/{toughness}
          </div>
        )}
      </div>
    </div>
  );
};

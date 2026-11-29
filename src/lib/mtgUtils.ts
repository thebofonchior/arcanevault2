import type { CardCondition, DeckCard } from '../types/mtg';

export function generateId(prefix = 'id'): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `${prefix}_${crypto.randomUUID().replace(/-/g, '').slice(0, 14)}`;
  }
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 9)}`;
}

export function formatEur(value: number | undefined | null): string {
  const num = Number(value);
  if (!Number.isFinite(num)) return '€ 0,00';
  return new Intl.NumberFormat('it-IT', {
    style: 'currency',
    currency: 'EUR',
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(num);
}

export function normalizeCardName(name: string): string {
  return (name || '')
    .trim()
    .toLowerCase()
    .replace(/\s*\/\/\s*/g, ' // ')
    .replace(/\s+/g, ' ');
}

const BASIC_LAND_NAMES = new Set([
  'plains',
  'island',
  'swamp',
  'mountain',
  'forest',
  'wastes',
  'snow-covered plains',
  'snow-covered island',
  'snow-covered swamp',
  'snow-covered mountain',
  'snow-covered forest',
  'snow-covered wastes',
  'pianura',
  'isola',
  'palude',
  'montagna',
  'foresta',
]);

export function isBasicLandName(name?: string): boolean {
  if (!name) return false;
  return BASIC_LAND_NAMES.has(normalizeCardName(name.split('//')[0]));
}

/**
 * Classifies a card by its primary MTG type, prioritizing the FRONT face of MDFCs
 * and prioritizing 'Terre' for Artifact Lands / Enchantment Lands / Creature Lands.
 */
export function getPrimaryCardTypeLabel(typeLine?: string): string {
  const raw = (typeLine || '').trim();
  if (!raw) return 'Altro';
  const frontFace = raw.split('//')[0].toLowerCase();
  if (/\bland\b/.test(frontFace)) return 'Terre';
  if (/\bcreature\b/.test(frontFace)) return 'Creature';
  if (/\bplaneswalker\b/.test(frontFace)) return 'Planeswalker';
  if (/\binstant\b/.test(frontFace)) return 'Istantanei';
  if (/\bsorcery\b/.test(frontFace)) return 'Stregonerie';
  if (/\bartifact\b/.test(frontFace)) return 'Artefatti';
  if (/\benchantment\b/.test(frontFace)) return 'Incantesimi';
  if (/\bbattle\b/.test(frontFace)) return 'Battaglie';
  return 'Altro';
}

export function isLandCard(typeLine?: string): boolean {
  return getPrimaryCardTypeLabel(typeLine) === 'Terre';
}

export function getCardColorCategory(card: { colors?: string[]; colorIdentity?: string[] }): 'W' | 'U' | 'B' | 'R' | 'G' | 'C' | 'M' {
  const cols = (card.colors && card.colors.length ? card.colors : []).filter((c) =>
    ['W', 'U', 'B', 'R', 'G'].includes(c)
  );
  if (cols.length === 0) return 'C';
  if (cols.length > 1) return 'M';
  return cols[0] as 'W' | 'U' | 'B' | 'R' | 'G';
}

/**
 * Counts colored mana pips with v1 hybrid weighting:
 * - Standard `{U}` or Phyrexian `{U/P}` or twobrid `{2/U}` = 1.0 pip
 * - Hybrid `{W/U}` = 0.5 W + 0.5 U
 */
export function parseColoredManaPips(manaCost?: string): Record<'W' | 'U' | 'B' | 'R' | 'G' | 'C', number> {
  const counts = { W: 0, U: 0, B: 0, R: 0, G: 0, C: 0 };
  if (!manaCost) return counts;
  const matches = manaCost.match(/\{([^}]+)\}/g) || [];
  for (const token of matches) {
    const inner = token.slice(1, -1).toUpperCase();
    if (inner === 'W' || inner === 'U' || inner === 'B' || inner === 'R' || inner === 'G' || inner === 'C') {
      counts[inner] += 1;
      continue;
    }
    if (inner.includes('/')) {
      const parts = inner.split('/');
      const colorParts = parts.filter((p) => ['W', 'U', 'B', 'R', 'G'].includes(p)) as Array<
        'W' | 'U' | 'B' | 'R' | 'G'
      >;
      if (colorParts.length === 2) {
        counts[colorParts[0]] += 0.5;
        counts[colorParts[1]] += 0.5;
      } else if (colorParts.length === 1) {
        // Phyrexian {U/P} or 2/color {2/W}
        counts[colorParts[0]] += 1;
      }
    }
  }
  return counts;
}

export function extractManaSymbols(manaCost?: string): string[] {
  if (!manaCost) return [];
  const matches = manaCost.match(/\{([^}]+)\}/g) || [];
  return matches.map((m) => m.slice(1, -1).toUpperCase());
}

export type StrategicRole = 'land' | 'ramp' | 'draw' | 'removal' | 'counter' | 'wipe' | 'threat';

export const ROLE_LABELS: Record<StrategicRole, { label: string; icon: string; color: string }> = {
  land: { label: 'Terre', icon: '🏔️', color: '#a3e635' },
  ramp: { label: 'Ramp / Mana', icon: '💎', color: '#10b981' },
  draw: { label: 'Pescaggio', icon: '📖', color: '#38bdf8' },
  removal: { label: 'Rimozioni', icon: '🗡️', color: '#f43f5e' },
  counter: { label: 'Counter', icon: '🛡️', color: '#60a5fa' },
  wipe: { label: 'Board Wipe', icon: '💥', color: '#fb923c' },
  threat: { label: 'Minacce / Sinergie', icon: '⚔️', color: '#c084fc' },
};

export function inferCardStrategicRole(card: {
  typeLine?: string;
  oracleText?: string;
  cmc?: number;
}): StrategicRole {
  if (isLandCard(card.typeLine)) return 'land';
  const text = (card.oracleText || '').toLowerCase();
  const type = getPrimaryCardTypeLabel(card.typeLine);
  const cmc = Number(card.cmc || 0);

  if (/(destroy|exile) all (creatures|nonland permanents|artifacts|enchantments|permanents)|each creature gets -\d+\/-\d+|deals \d+ damage to each creature/.test(text)) {
    return 'wipe';
  }
  if (/counter target (spell|activated|triggered|noncreature|creature|instant|sorcery)/.test(text)) {
    return 'counter';
  }
  if (/(destroy|exile) target (creature|artifact|enchantment|permanent|nonland|planeswalker)|target creature gets -\d+\/-\d+|return target .* to its owner's hand/.test(text)) {
    return 'removal';
  }
  if (
    (type === 'Artefatti' && /add \{/.test(text) && cmc <= 3) ||
    /search your library for.*(basic |forest|plains|island|swamp|mountain|land).*onto the battlefield/.test(text) ||
    /create .* treasure token/.test(text) ||
    (/add \{[wubrgc]\}/.test(text) && cmc <= 2)
  ) {
    return 'ramp';
  }
  if (/draw (two|three|four|five|x|\d+) cards|whenever .* draw a card|you may draw a card|draw cards equal/.test(text)) {
    return 'draw';
  }
  return 'threat';
}

export function getCardCustomGroups(card: Pick<DeckCard, 'customGroup' | 'customGroups'>): string[] {
  const set = new Set<string>();
  if (Array.isArray(card.customGroups)) {
    for (const g of card.customGroups) {
      const clean = (g || '').trim();
      if (clean) set.add(clean);
    }
  }
  if (card.customGroup && card.customGroup.trim()) {
    set.add(card.customGroup.trim());
  }
  return Array.from(set);
}

export function buildCardmarketSearchUrl(cardName: string, setName?: string): string {
  const query = encodeURIComponent(cardName.split('//')[0].trim());
  const base = `https://www.cardmarket.com/it/Magic/Products/Search?searchString=${query}`;
  return setName ? `${base}&mode=gallery` : base;
}

export function buildEdhrecUrl(cardName: string): string {
  const slug = cardName
    .split('//')[0]
    .trim()
    .toLowerCase()
    .replace(/['’",.:!?]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');
  return `https://edhrec.com/cards/${slug}`;
}

export function computePriceDelta(current: number, baseline?: number, qty = 1): {
  diff: number;
  pct: number;
  hasDelta: boolean;
} {
  if (!baseline || baseline <= 0 || !Number.isFinite(current)) {
    return { diff: 0, pct: 0, hasDelta: false };
  }
  const diff = (current - baseline) * qty;
  const pct = ((current - baseline) / baseline) * 100;
  return {
    diff,
    pct,
    hasDelta: Math.abs(current - baseline) >= 0.01,
  };
}

export function getFallbackCardSvg(title = 'Arcane Vault'): string {
  const safe = (title || 'MTG Card')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .slice(0, 32);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="320" height="446" viewBox="0 0 320 446">
    <defs>
      <linearGradient id="g" x1="0" y1="0" x2="1" y2="1">
        <stop offset="0%" stop-color="#1b1f34"/>
        <stop offset="100%" stop-color="#0d0f1a"/>
      </linearGradient>
    </defs>
    <rect width="320" height="446" rx="18" fill="url(#g)" stroke="#3b4469" stroke-width="4"/>
    <rect x="18" y="20" width="284" height="406" rx="12" fill="none" stroke="#6366f1" stroke-opacity="0.35" stroke-width="2"/>
    <circle cx="160" cy="190" r="46" fill="#6366f1" fill-opacity="0.14" stroke="#818cf8" stroke-width="2"/>
    <text x="160" y="198" text-anchor="middle" fill="#a5b4fc" font-family="Georgia,serif" font-size="26" font-weight="bold">AV</text>
    <text x="160" y="286" text-anchor="middle" fill="#e2e8f0" font-family="sans-serif" font-size="16" font-weight="600">${safe}</text>
    <text x="160" y="314" text-anchor="middle" fill="#94a3b8" font-family="sans-serif" font-size="12">Immagine non disponibile</text>
  </svg>`;
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

const SCRYFALL_UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Resolves the best display image URL for any card record.
 * If `card.image` is missing (e.g. migrated v1 card), automatically constructs
 * a live Scryfall image redirect by scryfallId, set+collectorNumber, or name
 * instead of immediately showing a blank placeholder.
 */
export function getCardImageUrl(card: {
  name?: string;
  image?: string;
  scryfallId?: string;
  setCode?: string;
  collectorNumber?: string;
}): string {
  const raw = (card.image || '').trim();
  if (raw && /^https?:\/\//i.test(raw)) return raw;
  if (card.scryfallId && SCRYFALL_UUID_RE.test(card.scryfallId)) {
    return `https://api.scryfall.com/cards/${encodeURIComponent(card.scryfallId)}?format=image&version=normal`;
  }
  const set = (card.setCode || '').trim().toLowerCase();
  const cn = (card.collectorNumber || '').trim();
  if (set && set !== '???' && cn) {
    return `https://api.scryfall.com/cards/${encodeURIComponent(set)}/${encodeURIComponent(cn)}?format=image&version=normal`;
  }
  const cleanName = (card.name || '').split('//')[0].trim();
  if (cleanName) {
    if (set && set !== '???') {
      return `https://api.scryfall.com/cards/named?exact=${encodeURIComponent(cleanName)}&set=${encodeURIComponent(set)}&format=image&version=normal`;
    }
    return `https://api.scryfall.com/cards/named?fuzzy=${encodeURIComponent(cleanName)}&format=image&version=normal`;
  }
  return getFallbackCardSvg(card.name || 'Arcane Vault');
}

/** 3-tier self-healing card image onError handler (backup Scryfall redirect -> live fuzzy -> SVG) */
export function handleCardImgError(
  e: React.SyntheticEvent<HTMLImageElement>,
  cardName: string,
  scryfallId?: string
): void {
  const img = e.currentTarget;
  const cardKey = `${cardName}|${scryfallId || ''}`;
  if (img.dataset.errCard !== cardKey) {
    img.dataset.errCard = cardKey;
    img.dataset.errStep = '0';
  }
  const step = Number(img.dataset.errStep || '0');
  if (step === 0 && scryfallId && SCRYFALL_UUID_RE.test(scryfallId)) {
    const idUrl = `https://api.scryfall.com/cards/${encodeURIComponent(scryfallId)}?format=image&version=normal`;
    if (img.src !== idUrl) {
      img.dataset.errStep = '1';
      img.src = idUrl;
      return;
    }
  }
  if (step <= 1 && cardName) {
    const clean = cardName.split('//')[0].trim();
    const fuzzyUrl = `https://api.scryfall.com/cards/named?fuzzy=${encodeURIComponent(clean)}&format=image&version=normal`;
    if (img.src !== fuzzyUrl) {
      img.dataset.errStep = '2';
      img.src = fuzzyUrl;
      return;
    }
  }
  img.dataset.errStep = '3';
  img.src = getFallbackCardSvg(cardName);
}

export function downloadTextFile(filename: string, content: string, mime = 'text/plain;charset=utf-8'): void {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

export function formatShortDate(ts?: number): string {
  if (!ts) return '—';
  return new Date(ts).toLocaleDateString('it-IT', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  });
}

export const CONDITION_OPTIONS: Array<{ value: CardCondition; label: string }> = [
  { value: 'NM', label: 'NM — Near Mint' },
  { value: 'EX', label: 'EX — Excellent' },
  { value: 'GD', label: 'GD — Good' },
  { value: 'LP', label: 'LP — Light Played' },
  { value: 'PL', label: 'PL — Played' },
  { value: 'PO', label: 'PO — Poor' },
];

export const LANGUAGE_OPTIONS = [
  { value: 'IT', label: '🇮🇹 Italiano (IT)' },
  { value: 'EN', label: '🇬🇧 Inglese (EN)' },
  { value: 'JP', label: '🇯🇵 Giapponese (JP)' },
  { value: 'DE', label: '🇩🇪 Tedesco (DE)' },
  { value: 'FR', label: '🇫🇷 Francese (FR)' },
  { value: 'ES', label: '🇪🇸 Spagnolo (ES)' },
  { value: 'PT', label: '🇵🇹 Portoghese (PT)' },
  { value: 'KO', label: '🇰🇷 Coreano (KO)' },
  { value: 'RU', label: '🇷🇺 Russo (RU)' },
  { value: 'ZH', label: '🇨🇳 Cinese (ZH)' },
];

export const PRESET_CARD_TAGS = ['Trade', 'Da vendere', 'Prestata', 'Keep'];

export const ACCENT_COLORS: Array<{ id: string; label: string; hex: string }> = [
  { id: 'indigo', label: 'Indaco', hex: '#6366f1' },
  { id: 'amber', label: 'Ambra', hex: '#f59e0b' },
  { id: 'sky', label: 'Zaffiro', hex: '#0ea5e9' },
  { id: 'emerald', label: 'Smeraldo', hex: '#10b981' },
  { id: 'purple', label: 'Viola', hex: '#a855f7' },
  { id: 'rose', label: 'Rubino', hex: '#f43f5e' },
];

export function resolveColorHex(token?: string): string {
  if (!token) return '#6366f1';
  if (token.startsWith('#')) return token;
  const found = ACCENT_COLORS.find((c) => c.id === token.toLowerCase());
  return found ? found.hex : '#6366f1';
}

export const COLOR_LABELS: Record<string, { label: string; hex: string; bg: string; border: string }> = {
  W: { label: 'Bianco', hex: '#f8e7b9', bg: 'bg-amber-100/15 text-amber-100', border: 'border-amber-200/30' },
  U: { label: 'Blu', hex: '#60a5fa', bg: 'bg-sky-500/15 text-sky-300', border: 'border-sky-400/30' },
  B: { label: 'Nero', hex: '#a78bfa', bg: 'bg-purple-500/15 text-purple-300', border: 'border-purple-400/30' },
  R: { label: 'Rosso', hex: '#f87171', bg: 'bg-rose-500/15 text-rose-300', border: 'border-rose-400/30' },
  G: { label: 'Verde', hex: '#4ade80', bg: 'bg-emerald-500/15 text-emerald-300', border: 'border-emerald-400/30' },
  C: { label: 'Incolore', hex: '#94a3b8', bg: 'bg-slate-500/15 text-slate-300', border: 'border-slate-400/30' },
  M: { label: 'Multicolore', hex: '#fbbf24', bg: 'bg-amber-500/15 text-amber-300', border: 'border-amber-400/30' },
};

export const RARITY_LABELS: Record<string, { label: string; color: string; bg: string }> = {
  mythic: { label: 'Mitica', color: 'text-orange-400', bg: 'bg-orange-500/15 border-orange-500/35' },
  rare: { label: 'Rara', color: 'text-amber-300', bg: 'bg-amber-500/15 border-amber-500/35' },
  uncommon: { label: 'Non Comune', color: 'text-slate-200', bg: 'bg-slate-400/15 border-slate-400/35' },
  common: { label: 'Comune', color: 'text-slate-400', bg: 'bg-slate-700/30 border-slate-600/40' },
  special: { label: 'Speciale', color: 'text-fuchsia-300', bg: 'bg-fuchsia-500/15 border-fuchsia-500/35' },
  bonus: { label: 'Bonus', color: 'text-indigo-300', bg: 'bg-indigo-500/15 border-indigo-500/35' },
};

import type { CardCondition, DeckCard } from '../types/mtg';

/**
 * Current legality & B&R / Commander Game Changer epoch (WotC Dec 14, 2026 announcement).
 * Stored here to avoid circular imports between `scryfall.ts` and `analytics.ts`.
 */
export const LEGALITY_EPOCH = '2026-12-14';

export function generateId(prefix = 'id'): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `${prefix}_${crypto.randomUUID().replace(/-/g, '').slice(0, 14)}`;
  }
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 9)}`;
}

const EUR_FORMATTER = new Intl.NumberFormat('it-IT', {
  style: 'currency',
  currency: 'EUR',
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
  // Force thousands dot on 4-digit numbers too (CLDR it-IT defaults to min2, omitting dots on e.g. 8127,09)
  useGrouping: 'always',
} as unknown as Intl.NumberFormatOptions);

export function formatEur(value: number | undefined | null): string {
  const num = Number(value);
  if (!Number.isFinite(num)) return '€ 0,00';
  return EUR_FORMATTER.format(num);
}

export function sanitizeExternalUrl(url?: string | null): string | undefined {
  const raw = typeof url === 'string' ? url.trim() : '';
  if (!raw) return undefined;
  try {
    const parsed = new URL(raw);
    if (parsed.protocol === 'https:' && !parsed.username && !parsed.password) {
      return parsed.toString();
    }
  } catch {
    // invalid URL
  }
  return undefined;
}

export function sanitizeHttpsUrl(url?: string | null): string | undefined {
  const raw = typeof url === 'string' ? url.trim() : '';
  if (!raw) return undefined;
  try {
    const parsed = new URL(raw);
    if (parsed.protocol === 'https:' && !parsed.username && !parsed.password) {
      return parsed.toString();
    }
  } catch {
    // invalid URL
  }
  return undefined;
}

// Matches Firestore RE2 URL path/query/fragment character allowlist (rejects [], {}, ^, \, whitespace, control chars)
const SAFE_URL_SUFFIX_RE = /^[A-Za-z0-9._~:/?#!$&'()*+,;=%|-]*$/;

export function sanitizeDomainHttpsUrl(
  url: string | null | undefined,
  allowedDomains: readonly string[],
  exactHostOnly = false,
  requireNonEmptyPath = false
): string | undefined {
  const raw = typeof url === 'string' ? url.trim() : '';
  if (!raw || raw.length > 600) return undefined;
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== 'https:' || parsed.username || parsed.password || parsed.port) {
      return undefined;
    }
    const host = parsed.hostname.toLowerCase();
    if (!/^[a-z0-9.-]+$/.test(host)) return undefined;
    const ok = allowedDomains.some((d) => {
      const domain = d.toLowerCase();
      return exactHostOnly ? host === domain : host === domain || host.endsWith(`.${domain}`);
    });
    if (!ok) return undefined;
    const suffix = `${parsed.pathname}${parsed.search}${parsed.hash}`;
    if (requireNonEmptyPath && parsed.pathname.length <= 1) return undefined;
    if (!SAFE_URL_SUFFIX_RE.test(suffix)) return undefined;
    const out = parsed.toString();
    return out.length <= 600 ? out : undefined;
  } catch {
    return undefined;
  }
}

export const SCRYFALL_IMAGE_DOMAINS = [
  'cards.scryfall.io',
  'api.scryfall.com',
  'c1.scryfall.com',
  'c2.scryfall.com',
] as const;

export function sanitizeScryfallImageUrl(url?: string | null): string | undefined {
  return sanitizeDomainHttpsUrl(url, SCRYFALL_IMAGE_DOMAINS, true, true);
}

export function sanitizeCardmarketUrl(url?: string | null): string | undefined {
  return sanitizeDomainHttpsUrl(url, ['cardmarket.com']);
}

export function sanitizeEdhrecUrl(url?: string | null): string | undefined {
  return sanitizeDomainHttpsUrl(url, ['edhrec.com']);
}

const SCRYFALL_LANG_MAP: Record<string, string> = {
  it: 'IT',
  en: 'EN',
  de: 'DE',
  fr: 'FR',
  es: 'ES',
  pt: 'PT',
  ja: 'JP',
  ko: 'KR',
  ru: 'RU',
  zhs: 'CN',
  zht: 'CN',
};

export function mapScryfallLangToCardLanguage(lang?: string | null): string {
  const key = typeof lang === 'string' ? lang.trim().toLowerCase() : '';
  return Object.hasOwn(SCRYFALL_LANG_MAP, key) ? SCRYFALL_LANG_MAP[key] : 'EN';
}

/** Browser-safe AbortSignal timeout helper (fallback for Safari < 16 where AbortSignal.timeout is absent) */
export function createTimeoutSignal(
  ms: number,
  parentSignal?: AbortSignal
): { signal: AbortSignal; cleanup: () => void } {
  if (!parentSignal && typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function') {
    return { signal: AbortSignal.timeout(ms), cleanup: () => {} };
  }
  const ctrl = new AbortController();
  const onParentAbort = () => ctrl.abort(parentSignal?.reason);
  if (parentSignal) {
    if (parentSignal.aborted) {
      ctrl.abort(parentSignal.reason);
      return { signal: ctrl.signal, cleanup: () => {} };
    }
    parentSignal.addEventListener('abort', onParentAbort, { once: true });
  }
  const timer = setTimeout(() => ctrl.abort(new DOMException('Timeout', 'TimeoutError')), ms);
  return {
    signal: ctrl.signal,
    cleanup: () => {
      clearTimeout(timer);
      if (parentSignal) parentSignal.removeEventListener('abort', onParentAbort);
    },
  };
}

export function normalizeCardName(name: string): string {
  return (name || '')
    .trim()
    .replace(/[Ææ]/g, 'ae')
    .replace(/[Œœ]/g, 'oe')
    .replace(/[–—]/g, '-')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[’‘`´]/g, "'")
    .toLowerCase()
    .replace(/\s+\/\/\s+/g, ' // ')
    .replace(/\s+/g, ' ');
}

/**
 * Returns a normalized front-face alias ONLY for non-split double-faced / adventure cards.
 * Split cards (e.g., "Wear // Tear", "Fire // Ice") and single-face names with inline `//`
 * (e.g., "SP//dr, Piloted by Peni") must NEVER collapse to a partial substring.
 */
export function getFrontFaceLookupKey(name: string, layout?: string): string {
  const norm = normalizeCardName(name);
  if (!norm.includes(' // ')) return norm;
  if (layout === 'split' || layout === 'room' || layout === 'aftermath') return norm;
  const parts = norm.split(' // ').map((p) => p.trim()).filter(Boolean);
  if (parts.length !== 2) return norm;
  // Heuristic when layout is missing: classic split halves are short single/two-word titles (no commas)
  // while DFC/adventure names are usually longer or contain commas/articles; keep full key if short 1-word halves!
  if (!layout && parts[0].split(' ').length === 1 && parts[1].split(' ').length === 1) {
    return norm;
  }
  return parts[0];
}

const CONSTRUCTED_WUBRG = new Set<string>(['W', 'U', 'B', 'R', 'G']);

/**
 * Returns the list of WUBRG colors required to cast a spell in Constructed that are NOT in `allowedColors`.
 * Properly handles:
 * - Phyrexian mana (`{B/P}`, `{G/U/P}`) & Twobrid (`{2/W}`): payable with life/generic -> 0 required colors
 * - Hybrid mana (`{R/W}`): legal in Constructed if AT LEAST ONE color in the hybrid symbol is in `allowedColors`
 * - Zero-mana-cost spells (`Living End`, `Rograkh`, `Pact of Negation`): falls back to `card.colors`
 */
export function getConstructedOffColors(
  card: { manaCost?: string; colors?: string[] },
  allowedColors: Set<string>
): string[] {
  const manaStr = (card.manaCost || '').split(/\s+\/\/\s+/)[0].trim();
  const tokens = Array.from(manaStr.matchAll(/\{([^}]+)\}/g)).map((m) => m[1].toUpperCase());
  if (tokens.length > 0) {
    const missing = new Set<string>();
    for (const sym of tokens) {
      if (sym.includes('/P') || sym.startsWith('2/')) continue;
      const symColors = sym.split('/').filter((tok) => CONSTRUCTED_WUBRG.has(tok));
      if (symColors.length === 0) continue;
      if (symColors.length > 1) {
        if (!symColors.some((c) => allowedColors.has(c))) {
          for (const c of symColors) missing.add(c);
        }
      } else if (!allowedColors.has(symColors[0])) {
        missing.add(symColors[0]);
      }
    }
    return Array.from(missing);
  }
  const missing: string[] = [];
  if (Array.isArray(card.colors)) {
    for (const c of card.colors) {
      if (CONSTRUCTED_WUBRG.has(c) && !allowedColors.has(c)) {
        missing.push(c);
      }
    }
  }
  return missing;
}

/**
 * Punctuation- and diacritic-insensitive normalization for matching user search input
 * against card names, printed names, sets, oracle text, tags, and notes.
 */
export function normalizeSearchText(text: string): string {
  return (text || '')
    .trim()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[’‘`´']/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

/**
 * Matches a search query against a haystack using normalized substring OR all-words matching
 * (so "atraxa praetors voice" matches "Atraxa, Praetors' Voice" and "sol ring cmm" matches Sol Ring [CMM]).
 */
export function matchesSearchQuery(haystack: string, query: string): boolean {
  const normQ = normalizeSearchText(query);
  if (!normQ) return true;
  const normH = normalizeSearchText(haystack);
  if (normH.includes(normQ)) return true;
  const tokens = normQ.split(' ').filter(Boolean);
  return tokens.length > 1 && tokens.every((t) => normH.includes(t));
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
  'lande',
  'distesa',
  'distese',
  'pianura innevata',
  'isola innevata',
  'palude innevata',
  'montagna innevata',
  'foresta innevata',
  'lande innevate',
  'distesa innevata',
  'distese innevate',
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
  const raw = typeof typeLine === 'string' ? typeLine.trim() : '';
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
 * - Standard `{U}` or Phyrexian `{U/P}` or twobrid `{2/U}` = 1.0 pip (Phyrexian skipped when `options.ignorePhyrexian` is true)
 * - Hybrid `{W/U}` = 0.5 W + 0.5 U
 */
export function parseColoredManaPips(
  manaCost?: string,
  options?: { ignorePhyrexian?: boolean }
): Record<'W' | 'U' | 'B' | 'R' | 'G' | 'C', number> {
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
      if (options?.ignorePhyrexian && parts.includes('P')) {
        continue;
      }
      const colorParts = parts.filter((p) => ['W', 'U', 'B', 'R', 'G'].includes(p)) as Array<
        'W' | 'U' | 'B' | 'R' | 'G'
      >;
      if (colorParts.length === 2) {
        counts[colorParts[0]] += 0.5;
        counts[colorParts[1]] += 0.5;
      } else if (colorParts.length === 1 && parts.includes('C')) {
        // Colorless hybrid {C/W}, {C/U}, etc.
        counts[colorParts[0]] += 0.5;
        counts.C += 0.5;
      } else if (colorParts.length === 1) {
        // Phyrexian {U/P} or 2/color {2/W}
        counts[colorParts[0]] += 1;
      } else if (parts.includes('C')) {
        // Colorless Phyrexian {C/P} or {2/C}
        counts.C += 1;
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

export type ExtendedStrategicRole =
  | StrategicRole
  | 'protection'
  | 'tutor'
  | 'recursion';

export const ROLE_LABELS: Record<StrategicRole, { label: string; icon: string; color: string }> = {
  land: { label: 'Terre', icon: '🏔️', color: '#a3e635' },
  ramp: { label: 'Ramp / Mana', icon: '💎', color: '#10b981' },
  draw: { label: 'Pescaggio', icon: '📖', color: '#38bdf8' },
  removal: { label: 'Rimozioni', icon: '🗡️', color: '#f43f5e' },
  counter: { label: 'Counter', icon: '🛡️', color: '#60a5fa' },
  wipe: { label: 'Board Wipe', icon: '💥', color: '#fb923c' },
  threat: { label: 'Minacce / Sinergie', icon: '⚔️', color: '#c084fc' },
};

export const EXTENDED_ROLE_LABELS: Record<
  ExtendedStrategicRole,
  { label: string; icon: string; color: string }
> = {
  ...ROLE_LABELS,
  protection: { label: 'Protezione', icon: '✨', color: '#fbbf24' },
  tutor: { label: 'Tutori', icon: '🔍', color: '#a78bfa' },
  recursion: { label: 'Ricorsione', icon: '♻️', color: '#2dd4bf' },
};

export function isModalDfcLandHeuristic(card: {
  typeLine?: string;
  oracleText?: string;
  layout?: string;
}): boolean {
  if (card.layout && card.layout !== 'modal_dfc') return false;
  const tl = (card.typeLine || '').toLowerCase();
  if (!tl.includes('//')) return false;
  const parts = tl.split('//');
  const hasBackLand = parts.slice(1).some((p) => /\bland\b/.test(p));
  if (!hasBackLand) return false;
  if (card.layout === 'modal_dfc') return true;
  const frontType = parts[0] || '';
  const text = (card.oracleText || '').toLowerCase();
  // Match transform / transformed / transforms (e.g. LCI Gods "return it to the battlefield tapped and transformed")
  if (/\bbattle\b/.test(frontType) || /\btransform(?:ed|s)?\b|\bcraft with\b|\bconvert\b/.test(text)) {
    return false;
  }
  return true;
}

const KNOWN_DRAW_NAMES = new Set([
  'rhystic study',
  'mystic remora',
  'sylvan library',
  'necropotence',
  'the one ring',
  'esper sentinel',
  'phyrexian arena',
  'black market connections',
  'guardian project',
  'the great henge',
  'beast whisperer',
  'consecrated sphinx',
  'skullclamp',
  'trouble in pairs',
  "sensei's divining top",
  'brainstorm',
  'ponder',
  'preordain',
  'expressive iteration',
  "jeska's will",
  'ad nauseam',
  "bolas's citadel",
]);

const KNOWN_RAMP_NAMES = new Set([
  'sol ring',
  'arcane signet',
  'fellwar stone',
  'mana vault',
  'mana crypt',
  'chrome mox',
  'mox diamond',
  'mox amber',
  'mox opal',
  'lotus petal',
  'smothering tithe',
  'dockside extortionist',
  'exploration',
  'burgeoning',
  'azusa, lost but seeking',
  'dryad of the ilysian grove',
  'oracle of mul daya',
  'wayward swordtooth',
  'cultivate',
  "kodama's reach",
  'three visits',
  "nature's lore",
  'farseek',
  'rampant growth',
  'skyshroud claim',
  'chromatic lantern',
  'chromatic orrery',
  'carpet of flowers',
  'thran dynamo',
  'gilded lotus',
  'hedron archive',
  'mind stone',
  'thought vessel',
  "commander's sphere",
  'dark ritual',
  'cabal ritual',
  "jeska's will",
  'birds of paradise',
  'delighted halfling',
  'llanowar elves',
  'elvish mystic',
  'fyndhorn elves',
  'bloom tender',
  'faeburrow elder',
  'emerald medallion',
  'ruby medallion',
  'sapphire medallion',
  'jet medallion',
  'pearl medallion',
  "mirari's wake",
  'zendikar resurgent',
  'nyxbloom ancient',
  'mana reflection',
  'caged sun',
  'extraplanar lens',
  'gauntlet of power',
  'regal behemoth',
  'virtue of strength',
]);

const KNOWN_PROTECTION_NAMES = new Set([
  "teferi's protection",
  'heroic intervention',
  'flawless maneuver',
  'deflecting swat',
  'lightning greaves',
  'swiftfoot boots',
  'boros charm',
  'clever concealment',
  "akroma's will",
  'grand crescendo',
  'and they shall know no fear',
  "tamiyo's safekeeping",
  "tyvar's stand",
  'veil of summer',
  'mother of runes',
  'giver of runes',
  'skrelv, defector mite',
  'mithril coat',
  'darksteel plate',
]);

/**
 * Multi-role strategic classifier: a single card can cover multiple roles
 * (e.g. Jeska's Will -> ramp + draw; Farewell -> wipe; Bala Ged Recovery -> land + recursion).
 * Also honors explicit user custom groups when named with standard role keywords.
 */
export function inferCardStrategicRoles(card: {
  name?: string;
  typeLine?: string;
  oracleText?: string;
  cmc?: number;
  layout?: string;
  customGroup?: string;
  customGroups?: string[];
}): ExtendedStrategicRole[] {
  const roles = new Set<ExtendedStrategicRole>();
  const normName = normalizeCardName(card.name || '').split('//')[0].trim();
  const text = (card.oracleText || '').toLowerCase();
  const type = getPrimaryCardTypeLabel(card.typeLine);
  const cmc = Number(card.cmc || 0);
  const frontIsLand = isLandCard(card.typeLine);
  const isMdfcLand = !frontIsLand && isModalDfcLandHeuristic(card);

  if (frontIsLand || isMdfcLand) {
    roles.add('land');
  }

  // Respect user-defined custom groups as additional hints (prefix-friendly for Italian/English labels)
  const groups = getCardCustomGroups(card);
  for (const g of groups) {
    const gl = g.toLowerCase();
    // Only tag 'land' from custom groups if explicitly land/terre (NOT "Mana Base", which often holds mana rocks!)
    if (/\b(land|lands|terre|terra)\b/.test(gl) && (frontIsLand || isMdfcLand || !card.typeLine)) {
      roles.add('land');
    }
    if (/\b(ramp|mana|accel|tesor|treasure|rock)/.test(gl) && !frontIsLand) roles.add('ramp');
    if (/\b(draw|pesc|card advantage|cantrip|impulse)/.test(gl)) roles.add('draw');
    if (/\b(wipe|board ?wipe|wrath|sweeper|ira\b)/.test(gl)) roles.add('wipe');
    if (/\b(counter|negate|stack)/.test(gl)) roles.add('counter');
    if (/\b(removal|rimoz|interaction|interaz|spot)/.test(gl)) roles.add('removal');
    if (/\b(protect|protez|shield|salvezza)/.test(gl)) roles.add('protection');
    if (/\b(tutor|ricerca)/.test(gl)) roles.add('tutor');
    if (/\b(recurs|ricors|reanim|cimitero|graveyard)/.test(gl)) roles.add('recursion');
  }

  // Pure front-face lands only get custom-group hints + land (keeps mana base counts clean)
  if (frontIsLand) {
    return Array.from(roles);
  }

  // For MDFC lands, inspect ONLY front-face spell text across ALL roles so back-face land text never leaks!
  const spellText = isMdfcLand ? text.split(/\n\s*(?:---|\/\/)\s*\n|\s*\/\/\s*/)[0] : text;

  // 1. Board Wipes
  if (
    normName === "chandra's ignition" ||
    /(destroy|exile|return) all (creatures|nonland permanents|artifacts|enchantments|permanents|non-?[a-z]+ creatures)/.test(
      spellText
    ) ||
    /put all creatures on the bottom of their owners' libraries/.test(spellText) ||
    /return all nonland permanents target player controls to their owner's hand/.test(spellText) ||
    /(?:each player|then) sacrifices all creatures they control/.test(spellText) ||
    /(each|all) creatures? get[s]? -[x\d]+\/-[x\d]+/.test(spellText) ||
    /put (?:x|\d+) -1\/-1 counters? on each creature/.test(spellText) ||
    /deals (\d+|x) damage to each creature/.test(spellText) ||
    /deals damage equal to its power to each other creature/.test(spellText) ||
    /each player sacrifices (all|half|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|x|\d+) /.test(
      spellText
    ) ||
    /choose one or more —[^]*exile all/.test(spellText) ||
    (/overload/.test(spellText) &&
      (/(return|destroy|exile) target/.test(spellText) || /deals (?:\d+|x) damage to target creature/.test(spellText)))
  ) {
    roles.add('wipe');
  }

  // 2. Counterspells / Stack interaction
  if (
    /counter target (spell|activated|triggered|noncreature|creature|instant|sorcery|artifact|enchantment|ability)/.test(
      spellText
    ) ||
    /exile target spell/.test(spellText) ||
    /exile (?:any number of target|all other) spells/.test(spellText) ||
    /for each spell(?: and ability)?[^.\n]*counter it/.test(spellText) ||
    /return target [^.\n]{0,40}spell to its owner's hand/.test(spellText) ||
    /target [a-z ]*spell[\s\S]{0,80}puts? it on (?:the )?(?:top|bottom) of (?:its|their) (?:owner's )?library/.test(
      spellText
    ) ||
    /change the target(s)? of target spell/.test(spellText)
  ) {
    roles.add('counter');
  }

  // 3. Single-target Removal / Disruption (exclude self-blink/flicker spells like Ephemerate/Cloudshift)
  const isSelfBlinkOnly =
    /exile target (creature|permanent) you control[^.\n]*then return (it|that card) to the battlefield/.test(spellText);
  const isPhaseOutRemoval =
    /(?:target creature|enchanted (?:permanent|creature)) phases out until /.test(spellText) || normName === 'oubliette';
  if (
    normName === 'song of the dryads' ||
    isPhaseOutRemoval ||
    (!isSelfBlinkOnly &&
      /(destroy|exile) target (creature|artifact|enchantment|permanent|nonland|planeswalker|battle)/.test(spellText)) ||
    (!isSelfBlinkOnly &&
      /(destroy|exile) up to (one|two|three|\d+) target (creature|artifact|enchantment|permanent|nonland|planeswalker)/.test(
        spellText
      )) ||
    /target creature gets -[x\d]+\/-[x\d]+/.test(spellText) ||
    /return target (nonland |creature|artifact|enchantment|permanent)[^.\n]{0,80} to its owner's hand/.test(spellText) ||
    /(?:target [^.\n]{0,80}|owner of target [^.\n]{0,80})shuffles? it into (?:its|their)(?: owner's)? library/.test(spellText) ||
    /put target [^.\n]{0,80} on (top|the bottom) of its owner's library/.test(spellText) ||
    /target (opponent|player) sacrifices (a|an|two) (creature|permanent|nonland)/.test(spellText) ||
    /each opponent sacrifices (a|an) (creature|permanent|nonland)/.test(spellText) ||
    /deals (\d+|x) damage to (any target|target creature|target planeswalker|target creature or planeswalker)/.test(
      spellText
    ) ||
    /fights target creature|deals damage equal to its power to target creature/.test(spellText) ||
    (/enchant (?:creature|permanent)/.test(spellText) &&
      /loses all abilities|can't attack or block|is a (?:colorless )?forest land/.test(spellText))
  ) {
    roles.add('removal');
  }

  // 4. Ramp / Mana acceleration (inspects front-face spellText on MDFC lands!)
  const producesManaText =
    /add \{|add (?:up to )?(one|two|three|x|\d+) mana of any|any color in your commander|any color among|adds? an additional/.test(
      spellText
    );
  const isManaDoubler =
    /whenever you tap a [^.\n]{0,30}land for mana[^.\n]*add an additional|tap a permanent for mana[^.\n]*produces (?:twice|three times) as much/.test(
      spellText
    );
  const reducesSpellCost =
    /(?:[a-z'-]+ ){0,3}spells you cast cost \{\d+\} less to cast/.test(spellText);
  const extraLandDrop =
    /you may play an additional land|play (an )?additional lands?/.test(spellText) ||
    /put a(n)? (basic )?land card from your hand onto the battlefield/.test(spellText);
  const landRampSearch =
    /search your library for[^.\n]{0,100}(basic |forest|plains|island|swamp|mountain|land)[^.\n]{0,100}onto the battlefield/.test(
      spellText
    );
  const treasureGen =
    /create[^.\n]*treasure token/.test(spellText) &&
    (/you create[^.\n]*treasure token/.test(spellText) ||
      !/(?:its controller|that player|an? opponent|each opponent|opponents?|target player) (?:each )?creates?[^.\n]*treasure token/.test(
        spellText
      ));

  if (
    KNOWN_RAMP_NAMES.has(normName) ||
    isManaDoubler ||
    (type === 'Artefatti' && producesManaText && (cmc <= 4 || /add \{.\}\{.\}|three mana/.test(spellText))) ||
    (producesManaText && cmc <= 3) ||
    landRampSearch ||
    extraLandDrop ||
    treasureGen ||
    reducesSpellCost
  ) {
    roles.add('ramp');
  }

  // 5. Card Draw / Card Advantage
  // Require a comma before "draw a card" in triggered abilities so draw-trigger payoffs like
  // "Whenever you draw a card, ..." (Sheoldred, The Locust God, Queza, Chasm Skulker) are NOT misclassified as Card Draw.
  const standardDraw =
    (/draws? (two|three|four|five|six|seven|x|\d+) (additional )?cards/.test(spellText) &&
      !/\b(?:an? opponent|each opponent|target opponent|opponents?) draws? (two|three|four|five|six|seven|x|\d+) (additional )?cards/.test(
        spellText
      )) ||
    /whenever [^,.\n]*,[^.\n]*\bdraw a card\b/.test(spellText) ||
    /at the beginning of [^.\n]* draw (a|two|\d+) card/.test(spellText) ||
    /you may draw (a|two|three|x|\d+) card/.test(spellText) ||
    /draw (a card|cards) (equal|for each)/.test(spellText) ||
    /deals combat damage to a player[^.\n]*draw a card/.test(spellText);
  const impulseDraw =
    /exile the top (card|two|three|four|x|\d+)[^.\n]*of your library[^.\n]*(you may play|you may cast)/.test(
      spellText
    );
  const cantripOrFilter =
    (/look at the top (three|four|five|\d+) cards of your library/.test(spellText) &&
      /put (one|two|up to two|any number)[^.\n]*into your hand/.test(spellText)) ||
    (/reveal the top [^.\n]{0,80}put [^.\n]{0,80}into your hand/.test(spellText) && cmc <= 4);

  if (KNOWN_DRAW_NAMES.has(normName) || standardDraw || impulseDraw || cantripOrFilter) {
    roles.add('draw');
  }

  // 6. Protection / Defensive utility (exclude offensive phase-out removal like Oubliette)
  if (
    KNOWN_PROTECTION_NAMES.has(normName) ||
    isSelfBlinkOnly ||
    /gain(s)? (hexproof|indestructible|shroud|protection from)/.test(spellText) ||
    (/phases out/.test(spellText) && !isPhaseOutRemoval) ||
    /prevent all (combat )?damage that would be dealt to/.test(spellText) ||
    /(equipped|enchanted) creature has (hexproof|shroud|indestructible)/.test(spellText) ||
    /can't be the target of spells or abilities your opponents control/.test(spellText)
  ) {
    roles.add('protection');
  }

  // 7. Non-land Tutors (clause-level so cards with BOTH a basic-land search and a creature/nonland search like Traverse the Ulvenwald still qualify, while Tithe / Boreas Charger do not!)
  const tutorClauses = spellText.split(/(?:\r?\n|\.(?:\s+|$))/);
  const hasNonLandTutorClause = tutorClauses.some((clause) => {
    if (!/search your library(?: and\/or graveyard)? for (?:a|an|up to|any|two|three|four|five|\d+) /.test(clause)) {
      return false;
    }
    const isLandOnlySearch =
      /search your library(?: and\/or graveyard)? for (?:a number of |any number of |a |an |up to [a-z0-9 ]{1,24} )?(?:basic |snow |nonbasic )?(?:forest|plains|island|swamp|mountain|land|gate|desert|cave|locus|sphere|lair)s?\b/.test(
        clause
      ) && !/\b(?:creature|artifact|enchantment|instant|sorcery|planeswalker|battle|card with)\b/.test(clause);
    return !isLandOnlySearch;
  });
  if (hasNonLandTutorClause) {
    roles.add('tutor');
  }

  // 8. Graveyard Recursion
  if (
    /return target [^.\n]*card from your graveyard to (your hand|the battlefield)/.test(spellText) ||
    /return up to [^.\n]*from your graveyard to (your hand|the battlefield)/.test(spellText) ||
    /you may cast [^.\n]*from your graveyard/.test(spellText)
  ) {
    roles.add('recursion');
  }

  if (roles.size === 0) {
    roles.add('threat');
  }

  return Array.from(roles);
}

export function inferCardStrategicRole(card: {
  name?: string;
  typeLine?: string;
  oracleText?: string;
  cmc?: number;
  layout?: string;
  customGroup?: string;
  customGroups?: string[];
}): StrategicRole {
  if (isLandCard(card.typeLine)) return 'land';
  const roles = inferCardStrategicRoles(card);
  const priority: StrategicRole[] = ['wipe', 'counter', 'removal', 'ramp', 'draw', 'threat'];
  for (const p of priority) {
    if (roles.includes(p)) return p;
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

const CARDMARKET_LANGUAGE_IDS: Record<string, number> = {
  EN: 1,
  FR: 2,
  DE: 3,
  ES: 4,
  IT: 5,
  CN: 6,
  JP: 7,
  PT: 8,
  RU: 9,
  KR: 10,
};

/**
 * Vintage sets whose non-English printings (most notably Italian Legends / Leggende IT and The Dark IT)
 * have substantially different market valuations from English prints and lack per-language EUR pricing on Scryfall.
 */
const NON_ENGLISH_VINTAGE_PRICE_SETS = new Set(['LEG', 'DRK']);

export function isNonEnglishVintagePricingMismatch(setCode?: string, language?: string): boolean {
  const setUp = (setCode || '').trim().toUpperCase();
  const langUp = (language || '').trim().toUpperCase();
  if (!setUp || !langUp || langUp === 'EN') return false;
  return NON_ENGLISH_VINTAGE_PRICE_SETS.has(setUp);
}

export function buildCardmarketSearchUrl(
  cardName: string,
  setName?: string,
  layout?: string,
  language?: string,
  setCode?: string
): string {
  const parts = (cardName || '').split(/\s+\/\/\s+/).map((p) => p.trim()).filter(Boolean);
  const isShortSplit =
    parts.length === 2 &&
    parts[0].split(/\s+/).length === 1 &&
    parts[1].split(/\s+/).length === 1 &&
    parts[0].length <= 12 &&
    parts[1].length <= 12;
  const keepBothHalves =
    parts.length === 2 &&
    (layout === 'split' ||
      layout === 'aftermath' ||
      layout === 'room' ||
      /\broom\b/i.test(layout || '') ||
      isShortSplit);
  const cleanName = keepBothHalves ? `${parts[0]} // ${parts[1]}` : parts[0] || cardName.trim();
  const langUp = (language || '').trim().toUpperCase();
  const setUp = (setCode || '').trim().toUpperCase();
  const effectiveSetName =
    langUp === 'IT' && (setUp === 'LEG' || /^legends$/i.test((setName || '').trim()))
      ? 'Legends (Italian)'
      : langUp === 'IT' && (setUp === 'DRK' || /^the dark$/i.test((setName || '').trim()))
      ? 'The Dark (Italian)'
      : setName?.trim() || '';
  const fullQuery = effectiveSetName ? `${cleanName} ${effectiveSetName}` : cleanName;
  const query = encodeURIComponent(fullQuery);
  let url = `https://www.cardmarket.com/it/Magic/Products/Search?searchString=${query}`;
  if (effectiveSetName) url += '&mode=gallery';
  const langId = langUp ? CARDMARKET_LANGUAGE_IDS[langUp] : undefined;
  if (langId) url += `&language=${langId}`;
  return url;
}

export function buildEdhrecUrl(cardName: string, layout?: string): string {
  const parts = (cardName || '').split(/\s+\/\/\s+/).map((p) => p.trim()).filter(Boolean);
  const firstWord0 = parts[0]?.split(/\s+/)[0]?.toLowerCase() || '';
  const firstWord1 = parts[1]?.split(/\s+/)[0]?.toLowerCase() || '';
  const looksLikeClassicSplit =
    parts.length === 2 &&
    parts[0].length <= 12 &&
    parts[1].length <= 12 &&
    !parts[0].includes(',') &&
    !parts[1].includes(',') &&
    parts[0].split(/\s+/).length === 1 &&
    parts[1].split(/\s+/).length === 1 &&
    firstWord0 !== firstWord1;
  const useBothHalves =
    parts.length === 2 &&
    (layout === 'split' ||
      layout === 'aftermath' ||
      layout === 'room' ||
      /\broom\b/i.test(layout || '') ||
      (!layout && looksLikeClassicSplit));
  const raw = useBothHalves ? `${parts[0]} ${parts[1]}` : parts[0] || '';
  const slug = raw
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/['’‘",.:!?]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');
  return `https://edhrec.com/cards/${slug}`;
}

export function computePriceDelta(current: number, baseline?: number, qty = 1): {
  diff: number;
  pct: number;
  hasDelta: boolean;
} {
  if (
    baseline === undefined ||
    !Number.isFinite(baseline) ||
    baseline <= 0 ||
    !Number.isFinite(current) ||
    !Number.isFinite(qty)
  ) {
    return { diff: 0, pct: 0, hasDelta: false };
  }
  const diff = (current - baseline) * qty;
  const pct = ((current - baseline) / baseline) * 100;
  return {
    diff: Number.isFinite(diff) ? diff : 0,
    pct: Number.isFinite(pct) ? pct : 0,
    hasDelta: Math.abs(current - baseline) >= 0.01,
  };
}

export function getFallbackCardSvg(title = 'Arcane Vault'): string {
  const safe = (title || 'MTG Card')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '')
    .slice(0, 32)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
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
 * Supports optional `size` (`'thumb'` uses Scryfall `/small/` 146x204px for 32-48px list/table
 * thumbnails, saving 70-80% bandwidth vs full `'grid'`/`'normal'` images).
 */
export function getCardImageUrl(
  card: {
    name?: string;
    image?: string;
    scryfallId?: string;
    setCode?: string;
    collectorNumber?: string;
  },
  size: 'thumb' | 'grid' | 'display' = 'grid'
): string {
  const safeImg = sanitizeScryfallImageUrl(card.image);
  if (safeImg) {
    if (size === 'thumb') {
      // Rewrite cards.scryfall.io/{normal|large|border_crop}/... -> /small/... (always available on Scryfall CDN)
      if (/^https:\/\/cards\.scryfall\.io\/(?:normal|large|border_crop)\//i.test(safeImg)) {
        return safeImg.replace(
          /^https:\/\/cards\.scryfall\.io\/(?:normal|large|border_crop)\//i,
          'https://cards.scryfall.io/small/'
        );
      }
      if (/^https:\/\/api\.scryfall\.com\/.+[?&]version=(?:grid|normal|large)/i.test(safeImg)) {
        return safeImg.replace(/([?&]version=)(?:grid|normal|large)/i, '$1small');
      }
    }
    return safeImg;
  }
  const apiVer = size === 'thumb' ? 'small' : size === 'display' ? 'normal' : 'grid';
  if (card.scryfallId && SCRYFALL_UUID_RE.test(card.scryfallId)) {
    return `https://api.scryfall.com/cards/${encodeURIComponent(card.scryfallId)}?format=image&version=${apiVer}`;
  }
  const set = (card.setCode || '').trim().toLowerCase();
  const cn = (card.collectorNumber || '').trim();
  if (set && set !== '???' && cn) {
    return `https://api.scryfall.com/cards/${encodeURIComponent(set)}/${encodeURIComponent(cn)}?format=image&version=${apiVer}`;
  }
  const cleanName = (card.name || '').trim();
  if (cleanName) {
    if (set && set !== '???') {
      return `https://api.scryfall.com/cards/named?exact=${encodeURIComponent(cleanName)}&set=${encodeURIComponent(set)}&format=image&version=${apiVer}`;
    }
    return `https://api.scryfall.com/cards/named?fuzzy=${encodeURIComponent(cleanName)}&format=image&version=${apiVer}`;
  }
  return getFallbackCardSvg(card.name || 'Arcane Vault');
}

/** Multi-tier self-healing card image onError handler (WebP grid -> JPEG fallback -> fuzzy WebP -> SVG) */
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
  if (step >= 5) return;
  const hasValidId = Boolean(scryfallId && SCRYFALL_UUID_RE.test(scryfallId));
  const clean = (cardName || '').trim();
  if (step === 0 && hasValidId && scryfallId) {
    const idGridUrl = `https://api.scryfall.com/cards/${encodeURIComponent(scryfallId)}?format=image&version=grid`;
    if (img.src !== idGridUrl) {
      img.dataset.errStep = '1';
      img.src = idGridUrl;
      return;
    }
  }
  if (step <= 1 && hasValidId && scryfallId) {
    const idJpegUrl = `https://api.scryfall.com/cards/${encodeURIComponent(scryfallId)}?format=image&version=jpeg`;
    if (img.src !== idJpegUrl) {
      img.dataset.errStep = '2';
      img.src = idJpegUrl;
      return;
    }
  }
  if (step <= 2 && clean) {
    const fuzzyGridUrl = `https://api.scryfall.com/cards/named?fuzzy=${encodeURIComponent(clean)}&format=image&version=grid`;
    if (img.src !== fuzzyGridUrl) {
      img.dataset.errStep = '3';
      img.src = fuzzyGridUrl;
      return;
    }
  }
  if (step <= 3 && clean) {
    const fuzzyJpegUrl = `https://api.scryfall.com/cards/named?fuzzy=${encodeURIComponent(clean)}&format=image&version=jpeg`;
    if (img.src !== fuzzyJpegUrl) {
      img.dataset.errStep = '4';
      img.src = fuzzyJpegUrl;
      return;
    }
  }
  img.dataset.errStep = '5';
  img.src = getFallbackCardSvg(cardName);
}

export function downloadTextFile(filename: string, content: string, mime = 'text/plain;charset=utf-8'): void {
  if (typeof document === 'undefined' || typeof URL === 'undefined') return;
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}

export function formatShortDate(ts?: number): string {
  if (!ts || !Number.isFinite(ts)) return '—';
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleDateString('it-IT', {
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
  { value: 'MP', label: 'MP — Moderately Played' },
  { value: 'PL', label: 'PL — Played' },
  { value: 'HP', label: 'HP — Heavily Played' },
  { value: 'PO', label: 'PO — Poor' },
  { value: 'DMG', label: 'DMG — Damaged' },
];

export const LANGUAGE_OPTIONS = [
  { value: 'IT', label: '🇮🇹 Italiano (IT)' },
  { value: 'EN', label: '🇬🇧 Inglese (EN)' },
  { value: 'JP', label: '🇯🇵 Giapponese (JP)' },
  { value: 'DE', label: '🇩🇪 Tedesco (DE)' },
  { value: 'FR', label: '🇫🇷 Francese (FR)' },
  { value: 'ES', label: '🇪🇸 Spagnolo (ES)' },
  { value: 'PT', label: '🇵🇹 Portoghese (PT)' },
  { value: 'KR', label: '🇰🇷 Coreano (KR)' },
  { value: 'RU', label: '🇷🇺 Russo (RU)' },
  { value: 'CN', label: '🇨🇳 Cinese (CN)' },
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

const SAFE_HEX_COLOR_RE = /^#(?:[0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i;

export function resolveColorHex(token?: string): string {
  if (!token) return '#6366f1';
  const trimmed = token.trim();
  if (SAFE_HEX_COLOR_RE.test(trimmed)) return trimmed;
  const found = ACCENT_COLORS.find((c) => c.id === trimmed.toLowerCase());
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

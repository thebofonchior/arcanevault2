import type { DeckCard, DeckFormat, DeckRecord } from '../types/mtg';
import {
  LEGALITY_EPOCH,
  createTimeoutSignal,
  getCardCustomGroups,
  getFrontFaceLookupKey,
  getPrimaryCardTypeLabel,
  inferCardStrategicRole,
  isBasicLandName,
  isLandCard,
  isModalDfcLandHeuristic,
  normalizeCardName,
  parseColoredManaPips,
  sanitizeDomainHttpsUrl,
} from './mtgUtils';
import { throttledScryfallFetch } from './scryfall';

/** Latest MTG B&R / Commander Brackets & Game Changers ruleset epoch */
export { LEGALITY_EPOCH };

function safeQty(c: Pick<DeckCard, 'qty'>): number {
  return Math.max(1, Math.round(Number(c.qty) || 1));
}

// ============================================================
// Hypergeometric Math (memoized O(1) log-factorial lookup)
// ============================================================

const LOG_FACT_CACHE: number[] = [0, 0];
const MAX_FACTORIAL_N = 10000;

function logFactorial(n: number): number {
  if (!Number.isFinite(n)) return 0;
  const safeN = Math.max(0, Math.min(MAX_FACTORIAL_N, Math.floor(n)));
  for (let i = LOG_FACT_CACHE.length; i <= safeN; i++) {
    LOG_FACT_CACHE[i] = LOG_FACT_CACHE[i - 1] + Math.log(i);
  }
  return LOG_FACT_CACHE[safeN];
}

function logChoose(n: number, k: number): number {
  if (!Number.isFinite(n) || !Number.isFinite(k)) return -Infinity;
  const sn = Math.min(MAX_FACTORIAL_N, Math.floor(n));
  const sk = Math.floor(k);
  if (sk < 0 || sk > sn) return -Infinity;
  return logFactorial(sn) - logFactorial(sk) - logFactorial(sn - sk);
}

export function hypergeomExact(N: number, K: number, n: number, k: number): number {
  if (!Number.isFinite(N) || !Number.isFinite(K) || !Number.isFinite(n) || !Number.isFinite(k)) return 0;
  if (!Number.isInteger(k)) return 0;
  const sN = Math.min(MAX_FACTORIAL_N, Math.floor(N));
  const sK = Math.min(sN, Math.floor(K));
  const sn = Math.min(sN, Math.floor(n));
  const sk = k;
  if (sN <= 0 || sn < 0 || sK < 0 || sk < 0 || sk > sn || sk > sK || sn - sk > sN - sK) return 0;
  const logP = logChoose(sK, sk) + logChoose(sN - sK, sn - sk) - logChoose(sN, sn);
  return Math.max(0, Math.min(1, Math.exp(logP)));
}

export function hypergeomAtLeast(N: number, K: number, n: number, k: number): number {
  if (!Number.isFinite(N) || !Number.isFinite(K) || !Number.isFinite(n) || !Number.isFinite(k)) return 0;
  const sN = Math.min(MAX_FACTORIAL_N, Math.floor(N));
  const sK = Math.min(sN, Math.floor(K));
  const sn = Math.min(sN, Math.floor(n));
  if (sN <= 0 || sn < 0 || sK < 0) return 0;
  const minK = Math.ceil(k);
  if (minK <= 0) return 1;
  if (sK < minK || sn < minK) return 0;
  let sum = 0;
  const maxK = Math.min(sK, sn);
  for (let i = minK; i <= maxK; i++) {
    sum += hypergeomExact(sN, sK, sn, i);
  }
  return Math.max(0, Math.min(1, sum));
}

export function hypergeomAtMost(N: number, K: number, n: number, k: number): number {
  if (!Number.isFinite(N) || !Number.isFinite(K) || !Number.isFinite(n) || !Number.isFinite(k)) return 0;
  const maxK = Math.floor(k);
  if (maxK < 0) return 0;
  const sN = Math.min(MAX_FACTORIAL_N, Math.floor(N));
  const sK = Math.min(sN, Math.floor(K));
  const sn = Math.min(sN, Math.floor(n));
  if (sN <= 0 || sn < 0 || sK < 0) return 0;
  let sum = 0;
  for (let i = 0; i <= Math.min(maxK, sK, sn); i++) {
    sum += hypergeomExact(sN, sK, sn, i);
  }
  return Math.max(0, Math.min(1, sum));
}

// ============================================================
// Deck Format Rules, Color Identity & Banlist Validation (v1 parity!)
// ============================================================

export interface FormatRuleSpec {
  minMain: number;
  exactMain?: number;
  maxCopies: number;
  maxSideboard: number;
  requiresCommander: boolean;
  scryfallKey: string;
}

export const FORMAT_RULES: Record<DeckFormat, FormatRuleSpec> = {
  Commander: { minMain: 100, exactMain: 100, maxCopies: 1, maxSideboard: 0, requiresCommander: true, scryfallKey: 'commander' },
  'Historic Brawl': { minMain: 100, exactMain: 100, maxCopies: 1, maxSideboard: 0, requiresCommander: true, scryfallKey: 'brawl' },
  'Duel Commander': { minMain: 100, exactMain: 100, maxCopies: 1, maxSideboard: 0, requiresCommander: true, scryfallKey: 'duel' },
  'Pauper Commander': { minMain: 100, exactMain: 100, maxCopies: 1, maxSideboard: 0, requiresCommander: true, scryfallKey: 'paupercommander' },
  Brawl: { minMain: 60, exactMain: 60, maxCopies: 1, maxSideboard: 0, requiresCommander: true, scryfallKey: 'standardbrawl' },
  Oathbreaker: { minMain: 60, exactMain: 60, maxCopies: 1, maxSideboard: 0, requiresCommander: true, scryfallKey: 'oathbreaker' },
  Standard: { minMain: 60, maxCopies: 4, maxSideboard: 15, requiresCommander: false, scryfallKey: 'standard' },
  Modern: { minMain: 60, maxCopies: 4, maxSideboard: 15, requiresCommander: false, scryfallKey: 'modern' },
  Pioneer: { minMain: 60, maxCopies: 4, maxSideboard: 15, requiresCommander: false, scryfallKey: 'pioneer' },
  Pauper: { minMain: 60, maxCopies: 4, maxSideboard: 15, requiresCommander: false, scryfallKey: 'pauper' },
  Legacy: { minMain: 60, maxCopies: 4, maxSideboard: 15, requiresCommander: false, scryfallKey: 'legacy' },
  Vintage: { minMain: 60, maxCopies: 4, maxSideboard: 15, requiresCommander: false, scryfallKey: 'vintage' },
  Premodern: { minMain: 60, maxCopies: 4, maxSideboard: 15, requiresCommander: false, scryfallKey: 'premodern' },
  Casual: { minMain: 40, maxCopies: 4, maxSideboard: 15, requiresCommander: false, scryfallKey: '' },
};

export function isCommanderLikeFormat(format: DeckFormat | string): boolean {
  return getFormatRule(format).requiresCommander;
}

function extractSingleCardColorIdentity(card: DeckCard): string[] {
  if (card.colorIdentity && card.colorIdentity.length) {
    return ['W', 'U', 'B', 'R', 'G'].filter((c) => card.colorIdentity!.includes(c));
  }
  const s = new Set<string>();
  for (const c of card.colors || []) {
    if (['W', 'U', 'B', 'R', 'G'].includes(c)) s.add(c);
  }
  const pips = parseColoredManaPips(card.manaCost);
  for (const k of ['W', 'U', 'B', 'R', 'G'] as const) {
    if (pips[k] > 0) s.add(k);
  }
  // Parse colored mana symbols in oracle rules text (ignoring reminder text in parentheses like Extort)
  if (card.oracleText) {
    const noReminder = card.oracleText.replace(/\([^)]*\)/g, '');
    const oraclePips = parseColoredManaPips(noReminder);
    for (const k of ['W', 'U', 'B', 'R', 'G'] as const) {
      if (oraclePips[k] > 0) s.add(k);
    }
  }
  // Basic land subtypes grant color identity (Rule 903.5d)
  const tl = (card.typeLine || '').toLowerCase();
  if (/\bplains\b/.test(tl)) s.add('W');
  if (/\bisland\b/.test(tl)) s.add('U');
  if (/\bswamp\b/.test(tl)) s.add('B');
  if (/\bmountain\b/.test(tl)) s.add('R');
  if (/\bforest\b/.test(tl)) s.add('G');
  return ['W', 'U', 'B', 'R', 'G'].filter((x) => s.has(x));
}

function getFormatRule(format: DeckFormat | string): FormatRuleSpec {
  return Object.hasOwn(FORMAT_RULES, format)
    ? FORMAT_RULES[format as DeckFormat]
    : FORMAT_RULES.Casual;
}

const CHOOSE_A_COLOR_COMMANDERS = new Set([
  'the prismatic piper',
  'faceless one',
  'clara oswald',
]);

function isChooseAColorCommander(card: Pick<DeckCard, 'name' | 'oracleText'>): boolean {
  const norm = normalizeCardName(card.name);
  if (CHOOSE_A_COLOR_COMMANDERS.has(norm)) return true;
  const ot = (card.oracleText || '').toLowerCase();
  return /\bchoose a color\b/.test(ot) && /\bcommander\b/.test(ot);
}

export function getDeckColorIdentity(deck: DeckRecord): string[] {
  if (deck.commander || deck.partnerCommander) {
    const s = new Set<string>();
    // In Oathbreaker, `partnerCommander` holds the Signature Spell which must conform to the Planeswalker's identity
    // and never expands the deck's color identity.
    const cmds =
      deck.format === 'Oathbreaker'
        ? [...(deck.commander ? [deck.commander] : [])]
        : [
            ...(deck.commander ? [deck.commander] : []),
            ...(deck.partnerCommander ? [deck.partnerCommander] : []),
          ];
    let chooseColorSlots = 0;
    for (const cmd of cmds) {
      if (isChooseAColorCommander(cmd)) chooseColorSlots += 1;
      for (const c of extractSingleCardColorIdentity(cmd)) {
        s.add(c);
      }
    }
    // Support "Choose a color" commanders (The Prismatic Piper, Faceless One, Clara Oswald):
    // infer up to `chooseColorSlots` extra chosen colors from the mainboard without flagging false violations.
    if (chooseColorSlots > 0 && Array.isArray(deck.mainboard) && deck.mainboard.length > 0) {
      const extraCounts = new Map<string, number>();
      for (const c of deck.mainboard) {
        const qty = safeQty(c);
        for (const col of extractSingleCardColorIdentity(c)) {
          if (!s.has(col)) {
            extraCounts.set(col, (extraCounts.get(col) || 0) + qty);
          }
        }
      }
      const rankedExtras = Array.from(extraCounts.entries()).sort(
        (a, b) =>
          b[1] - a[1] ||
          ['W', 'U', 'B', 'R', 'G'].indexOf(a[0]) - ['W', 'U', 'B', 'R', 'G'].indexOf(b[0])
      );
      for (const [col] of rankedExtras.slice(0, chooseColorSlots)) {
        s.add(col);
      }
    }
    return ['W', 'U', 'B', 'R', 'G'].filter((x) => s.has(x));
  }
  if (deck.colorIdentity && deck.colorIdentity.length) {
    return ['W', 'U', 'B', 'R', 'G'].filter((x) => deck.colorIdentity!.includes(x));
  }
  const derived = new Set<string>();
  for (const c of deck.mainboard) {
    for (const col of extractSingleCardColorIdentity(c)) {
      derived.add(col);
    }
  }
  return ['W', 'U', 'B', 'R', 'G'].filter((x) => derived.has(x));
}

const UNLIMITED_COPIES_NAMES = new Set([
  'relentless rats',
  'rat colony',
  'shadowborn apostle',
  'persistent petitioners',
  "dragon's approach",
  'slime against humanity',
  'hare apparent',
  'tempest hawk',
  'templar knight',
  'cid, timeless artificer',
]);

export function getCardMaxCopiesOverride(
  card: Pick<DeckCard, 'name' | 'oracleText' | 'typeLine'>,
  formatDefault: number
): number {
  if (isBasicLandName(card.name)) return Infinity;
  if (card.typeLine && /\bbasic\b[^—-]*\bland\b/i.test(card.typeLine.split('//')[0])) return Infinity;
  const norm = normalizeCardName(card.name);
  if (UNLIMITED_COPIES_NAMES.has(norm)) return Infinity;
  if (norm === 'seven dwarves') return 7;
  if (norm === 'nazgul') return 9;
  const text = (card.oracleText || '').toLowerCase();
  if (/a deck can have any number of cards named/.test(text)) return Infinity;
  const upToMatch = text.match(
    /a deck can have up to (two|three|four|five|six|seven|eight|nine|ten|\d+) cards named/
  );
  if (upToMatch) {
    const wordMap: Record<string, number> = {
      two: 2,
      three: 3,
      four: 4,
      five: 5,
      six: 6,
      seven: 7,
      eight: 8,
      nine: 9,
      ten: 10,
    };
    const w = upToMatch[1];
    if (Object.hasOwn(wordMap, w)) return wordMap[w];
    const parsed = parseInt(w, 10);
    if (Number.isFinite(parsed) && parsed > 0) return parsed;
  }
  return formatDefault;
}

export function getMaxAllowedCopiesForCard(
  card: Pick<DeckCard, 'name' | 'oracleText' | 'legalities' | 'typeLine'>,
  format: DeckFormat
): number {
  const rule = getFormatRule(format);
  if (rule.scryfallKey && card.legalities?.[rule.scryfallKey] === 'restricted') {
    return 1;
  }
  return getCardMaxCopiesOverride(card, rule.maxCopies);
}

export interface CardLegalityIssue {
  colorViolation: boolean;
  banned: boolean;
  notLegal: boolean;
  restricted?: boolean;
  tooManyCopies: boolean;
}

function isBasicLandCard(card: Pick<DeckCard, 'name' | 'typeLine'>): boolean {
  if (isBasicLandName(card.name)) return true;
  return Boolean(card.typeLine && /\bbasic\b[^—-]*\bland\b/i.test(card.typeLine.split('//')[0]));
}

/**
 * CR 903.12e: In Brawl / Historic Brawl, a colorless commander deck may include
 * any number of basic lands of ONE chosen basic land type (W, U, B, R, or G).
 */
function getColorlessBrawlAllowedBasicColor(deck: DeckRecord): 'W' | 'U' | 'B' | 'R' | 'G' | null {
  if (deck.format !== 'Brawl' && deck.format !== 'Historic Brawl') return null;
  if (!(deck.commander || deck.partnerCommander || deck.colorIdentity)) return null;
  if (getDeckColorIdentity(deck).length > 0) return null;

  const counts = new Map<'W' | 'U' | 'B' | 'R' | 'G', number>();
  const firstOrder: Array<'W' | 'U' | 'B' | 'R' | 'G'> = [];
  for (const c of deck.mainboard || []) {
    if (!isBasicLandCard(c)) continue;
    const ci = extractSingleCardColorIdentity(c);
    if (ci.length === 1) {
      const col = ci[0] as 'W' | 'U' | 'B' | 'R' | 'G';
      if (!counts.has(col)) firstOrder.push(col);
      counts.set(col, (counts.get(col) || 0) + safeQty(c));
    }
  }
  let best: 'W' | 'U' | 'B' | 'R' | 'G' | null = null;
  let bestCount = -1;
  for (const col of firstOrder) {
    const qty = counts.get(col) || 0;
    if (qty > bestCount) {
      bestCount = qty;
      best = col;
    }
  }
  return best;
}

export function getCardLegalityIssues(
  card: DeckCard,
  deck: DeckRecord,
  options?: { isCommanderSlot?: boolean }
): CardLegalityIssue {
  const rule = getFormatRule(deck.format);
  const isCommanderSlot = options?.isCommanderSlot ?? Boolean(card.isCommander);
  let colorViolation = false;

  if (rule.requiresCommander && (deck.commander || deck.partnerCommander || deck.colorIdentity?.length)) {
    const allowed = new Set(getDeckColorIdentity(deck));
    const cardCi = extractSingleCardColorIdentity(card);
    for (const c of cardCi) {
      if (['W', 'U', 'B', 'R', 'G'].includes(c) && !allowed.has(c)) {
        colorViolation = true;
        break;
      }
    }
    // CR 903.12e: Colorless Brawl / Historic Brawl decks may run any number of ONE chosen colored basic land type
    if (
      colorViolation &&
      (deck.format === 'Brawl' || deck.format === 'Historic Brawl') &&
      allowed.size === 0 &&
      isBasicLandCard(card) &&
      cardCi.length === 1
    ) {
      const chosenBasic = getColorlessBrawlAllowedBasicColor(deck);
      if (chosenBasic === null || chosenBasic === cardCi[0]) {
        colorViolation = false;
      }
    }
  }

  let banned = false;
  let notLegal = false;
  let restricted = false;
  if (rule.scryfallKey && card.legalities) {
    const st = card.legalities[rule.scryfallKey];
    if (st === 'banned') banned = true;
    else if (st === 'not_legal') notLegal = true;
    else if (st === 'restricted') {
      // On Scryfall, `legalities.paupercommander === 'restricted'` means legal ONLY as Commander (Uncommon),
      // NOT legal inside the 99 (which must be printed at Common).
      if (deck.format === 'Pauper Commander' && !isCommanderSlot) {
        notLegal = true;
      } else {
        restricted = true;
      }
    }
  }

  const maxAllowed = restricted ? 1 : getCardMaxCopiesOverride(card, rule.maxCopies);
  const qty = safeQty(card);
  const tooManyCopies = qty > maxAllowed;
  return { colorViolation, banned, notLegal, restricted, tooManyCopies };
}

export interface DeckValidationResult {
  valid: boolean;
  errors: string[];
  warnings: string[];
}

/** CR 702.124m: A Doctor's companion can ONLY pair with a card whose ONLY creature types are Time Lord and Doctor (rejects Changelings) */
function isExactTimeLordDoctor(typeLineFront: string, oracleTextLower: string): boolean {
  if (/\bchangeling\b/.test(oracleTextLower)) return false;
  const dashIdx = typeLineFront.indexOf('—');
  const altDashIdx = dashIdx >= 0 ? dashIdx : typeLineFront.indexOf('-');
  if (altDashIdx < 0) return false;
  const subtypeStr = typeLineFront
    .slice(altDashIdx + 1)
    .trim()
    .toLowerCase();
  // Exact subtype check: only "time lord" and "doctor" (in any order) with no extra creature subtypes
  const normalized = subtypeStr.replace(/\btime\s+lord\b/, 'time_lord').replace(/\s+/g, ' ').trim();
  const tokens = normalized.split(' ').filter(Boolean);
  return tokens.length === 2 && tokens.includes('time_lord') && tokens.includes('doctor');
}

/**
 * Curated Duel Commander "Banned as Commander" list (updated Dec 2026 — 26 official restricted commanders:
 * Winota unbanned May 2026, Breya unbanned Nov 2025, Baral/Esior unbanned Sept 2025, Bruse Tarl/Jeska unbanned Feb 2022;
 * Nadu is full-banned on Scryfall `legalities.duel`).
 * Scryfall `legalities.duel` marks cards banned in the 99, while these are specifically banned in the Command Zone.
 */
export const DUEL_COMMANDER_BANNED_AS_COMMANDER = new Set(
  [
    'ajani, nacatl pariah',
    'arahbo, roar of the world',
    'derevi, empyrial tactician',
    'dihada, binder of wills',
    'edgar markov',
    'edric, spymaster of trest',
    'eris, roar of the storm',
    'ezio auditore da firenze',
    'hogaak, arisen necropolis',
    'inalla, archmage ritualist',
    'krark, the thumbless',
    'lumra, bellow of the woods',
    'minsc & boo, timeless heroes',
    'old stickfingers',
    'oloro, ageless ascetic',
    'omnath, locus of creation',
    'prime speaker vannifar',
    'raffine, scheming seer',
    'rograkh, son of rohgahh',
    'shorikai, genesis engine',
    'spider-man 2099',
    'tamiyo, inquisitive student',
    'the fantasticar',
    'urza, lord high artificer',
    'vial smasher the fierce',
    "yuriko, the tiger's shadow",
  ].map(normalizeCardName)
);

const KNOWN_COMPANION_NAMES = new Set(
  [
    'gyruda, doom of depths',
    'jegantha, the wellspring',
    'kaheera, the orphanguard',
    'keruga, the macrosage',
    'lurrus of the dream-den',
    'lutri, the spellchaser',
    'obosh, the preypiercer',
    'umori, the collector',
    'yorion, sky nomad',
    'zirda, the dawnwaker',
  ].map(normalizeCardName)
);

export function isCompanionCard(card: Pick<DeckCard, 'name' | 'oracleText'>): boolean {
  const norm = normalizeCardName(card.name);
  if (KNOWN_COMPANION_NAMES.has(norm)) return true;
  return /\bcompanion\s*[—-]/i.test(card.oracleText || '');
}

// CR 702: Strictly activated keyword abilities WITH their keyword-ability syntax (line-start/list + cost/number)
// so static/triggered payoffs mentioning "equip", "cycling", "crew", "regenerate", etc. (e.g. Puresteel Paladin,
// Fluctuator, Gavi, Kotori, Everlasting Torment) are NEVER falsely accepted as having activated abilities for Zirda!
const COMPANION_ACTIVATED_KEYWORDS_RX =
  /(?:^|\n|, )(?:[a-z]*cycling|basic landcycling|equip|crew|station|ninjutsu|commander ninjutsu|transmute|transfigure|aura swap|craft|level up|outlast|monstrosity|adapt|fortify|reconfigure|unearth|encore|embalm|eternalize|reinforce|scavenge|saddle|exhaust)(?:\s+(?:\{|[0-9]+|—|-|with\b|legendary\b|creature\b|historic\b|artifact\b))/im;

function cardHasActivatedAbility(card: DeckCard): boolean {
  if (isBasicLandCard(card)) return true;
  // CR 712.8a: In deck construction only front-face characteristics exist on DFCs
  const tl = (card.typeLine || '').split('//')[0].toLowerCase();
  if (/\b(plains|island|swamp|mountain|forest)\b/.test(tl)) return true;
  if (/\bplaneswalker\b/.test(tl)) return true;
  const rawFull = card.oracleText || '';
  if (!rawFull.trim()) return true; // Unhydrated oracle text: avoid false positives
  const rawFront = rawFull.split(/\n\s*\/\/\s*\n/)[0];
  // Strip reminder text (...) AND double-quoted granted abilities (e.g. Cryptolith Rite: Creatures have "{T}: Add...")
  const noReminderOrQuotes = rawFront
    .replace(/\([^)]*\)/g, '')
    .replace(/"[^"]*"|“[^”]*”/g, '');
  if (noReminderOrQuotes.includes(':')) return true;
  return COMPANION_ACTIVATED_KEYWORDS_RX.test(noReminderOrQuotes);
}

function validateCompanionDeckCondition(
  compNorm: string,
  compName: string,
  deck: DeckRecord,
  rule: FormatRuleSpec
): string | null {
  const startingDeck: DeckCard[] = [
    ...(deck.commander ? [deck.commander] : []),
    ...(deck.partnerCommander ? [deck.partnerCommander] : []),
    ...(deck.mainboard || []),
  ];
  const startingCount = startingDeck.reduce((s, c) => s + safeQty(c), 0);

  if (compNorm === 'yorion, sky nomad') {
    const required = rule.minMain + 20;
    if (startingCount < required) {
      return `Companion "${compName}" richiede almeno ${required} carte nel mazzo iniziale (attuali: ${startingCount}).`;
    }
    return null;
  }

  if (compNorm === 'lutri, the spellchaser') {
    const seenNonLand = new Map<string, number>();
    for (const c of startingDeck) {
      if (isLandCard(c.typeLine)) continue;
      const k = normalizeCardName(c.name);
      const total = (seenNonLand.get(k) || 0) + safeQty(c);
      seenNonLand.set(k, total);
      if (total > 1) {
        return `Companion "${compName}" richiede che ogni carta non terra abbia nome unico ("${c.name}" ha ${total} copie).`;
      }
    }
    return null;
  }

  if (compNorm === 'lurrus of the dream-den') {
    const offenders = startingDeck.filter((c) => {
      const tl = (c.typeLine || '').split('//')[0].toLowerCase();
      if (!tl && c.cmc === undefined) return false;
      if (/\b(instant|sorcery)\b/.test(tl) && !/\b(creature|artifact|enchantment|planeswalker|battle|land)\b/.test(tl)) {
        return false;
      }
      return Number(c.cmc ?? 0) > 2;
    });
    if (offenders.length > 0) {
      return `Companion "${compName}" richiede che ogni carta permanente nel mazzo iniziale abbia valore di mana ≤ 2 (violazioni: ${offenders.slice(0, 3).map((c) => c.name).join(', ')}${offenders.length > 3 ? ` +${offenders.length - 3}` : ''}).`;
    }
    return null;
  }

  if (compNorm === 'jegantha, the wellspring') {
    const offenders: string[] = [];
    for (const c of startingDeck) {
      const mc = (c.manaCost || '').trim();
      if (!mc) continue;
      const isBothHalves = c.layout === 'split' || c.layout === 'room' || c.layout === 'aftermath';
      const costToScan = isBothHalves ? mc : mc.split('//')[0];
      const tokens = costToScan.match(/\{[^}]+\}/g) || [];
      const seen = new Set<string>();
      for (const tok of tokens) {
        const key = tok.toUpperCase();
        if (seen.has(key)) {
          offenders.push(c.name);
          break;
        }
        seen.add(key);
      }
    }
    if (offenders.length > 0) {
      return `Companion "${compName}" vieta simboli di mana ripetuti nel costo di mana (violazioni: ${offenders.slice(0, 3).join(', ')}${offenders.length > 3 ? ` +${offenders.length - 3}` : ''}).`;
    }
    return null;
  }

  if (compNorm === 'obosh, the preypiercer') {
    const offenders = startingDeck.filter((c) => {
      if (isLandCard(c.typeLine)) return false;
      if (!c.typeLine && c.cmc === undefined) return false;
      const mv = Math.round(Number(c.cmc ?? 0));
      return mv % 2 === 0;
    });
    if (offenders.length > 0) {
      return `Companion "${compName}" richiede che ogni carta non terra abbia valore di mana DISPARI (violazioni: ${offenders.slice(0, 3).map((c) => c.name).join(', ')}${offenders.length > 3 ? ` +${offenders.length - 3}` : ''}).`;
    }
    return null;
  }

  if (compNorm === 'gyruda, doom of depths') {
    const offenders = startingDeck.filter((c) => {
      if (!c.typeLine && c.cmc === undefined) return false;
      const mv = Math.round(Number(c.cmc ?? 0));
      return mv % 2 !== 0;
    });
    if (offenders.length > 0) {
      return `Companion "${compName}" richiede che ogni carta nel mazzo iniziale abbia valore di mana PARI (violazioni: ${offenders.slice(0, 3).map((c) => c.name).join(', ')}${offenders.length > 3 ? ` +${offenders.length - 3}` : ''}).`;
    }
    return null;
  }

  if (compNorm === 'keruga, the macrosage') {
    const offenders = startingDeck.filter((c) => {
      if (isLandCard(c.typeLine)) return false;
      if (!c.typeLine && c.cmc === undefined) return false;
      return Number(c.cmc ?? 0) < 3;
    });
    if (offenders.length > 0) {
      return `Companion "${compName}" richiede che ogni carta non terra abbia valore di mana ≥ 3 (violazioni: ${offenders.slice(0, 3).map((c) => c.name).join(', ')}${offenders.length > 3 ? ` +${offenders.length - 3}` : ''}).`;
    }
    return null;
  }

  if (compNorm === 'umori, the collector') {
    const NONLAND_TYPES = ['artifact', 'battle', 'creature', 'enchantment', 'instant', 'kindred', 'tribal', 'planeswalker', 'sorcery'] as const;
    let shared: Set<string> | null = null;
    for (const c of startingDeck) {
      if (isLandCard(c.typeLine)) continue;
      const tl = (c.typeLine || '').split('//')[0].toLowerCase();
      if (!tl) continue;
      const cardTypes = new Set<string>();
      for (const t of NONLAND_TYPES) {
        if (new RegExp(`\\b${t}\\b`).test(tl)) {
          cardTypes.add(t === 'tribal' ? 'kindred' : t);
        }
      }
      if (cardTypes.size === 0) continue;
      if (shared === null) {
        shared = cardTypes;
      } else {
        for (const existing of Array.from(shared)) {
          if (!cardTypes.has(existing)) shared.delete(existing);
        }
      }
    }
    if (shared !== null && shared.size === 0) {
      return `Companion "${compName}" richiede che tutte le carte non terra nel mazzo iniziale condividano almeno un tipo di carta.`;
    }
    return null;
  }

  if (compNorm === 'kaheera, the orphanguard') {
    const offenders = startingDeck.filter((c) => {
      const tl = (c.typeLine || '').split('//')[0].toLowerCase();
      if (!/\bcreature\b/.test(tl)) return false;
      const ot = c.oracleText || '';
      if (/\bchangeling\b|is every creature type/i.test(ot)) return false;
      return !/\b(cat|elemental|nightmare|dinosaur|beast)\b/.test(tl);
    });
    if (offenders.length > 0) {
      return `Companion "${compName}" consente solo creature Gatto, Elementale, Incubo, Dinosauro o Bestia (violazioni: ${offenders.slice(0, 3).map((c) => c.name).join(', ')}${offenders.length > 3 ? ` +${offenders.length - 3}` : ''}).`;
    }
    return null;
  }

  if (compNorm === 'zirda, the dawnwaker') {
    const offenders = startingDeck.filter((c) => {
      const tl = (c.typeLine || '').split('//')[0].toLowerCase();
      if (!tl) return false;
      if (/\b(instant|sorcery)\b/.test(tl) && !/\b(creature|artifact|enchantment|planeswalker|battle|land)\b/.test(tl)) {
        return false;
      }
      return !cardHasActivatedAbility(c);
    });
    if (offenders.length > 0) {
      return `Companion "${compName}" richiede che ogni carta permanente nel mazzo iniziale abbia un'abilità attivata (violazioni: ${offenders.slice(0, 3).map((c) => c.name).join(', ')}${offenders.length > 3 ? ` +${offenders.length - 3}` : ''}).`;
    }
    return null;
  }

  return null;
}

function isDuelCommanderBannedAsCommander(name: string, layout?: string): boolean {
  const norm = normalizeCardName(name);
  if (DUEL_COMMANDER_BANNED_AS_COMMANDER.has(norm)) return true;
  const front = getFrontFaceLookupKey(name, layout);
  return DUEL_COMMANDER_BANNED_AS_COMMANDER.has(front);
}

/** Extracts front-face oracle text for DFCs, stripping Scryfall's `"CardName: "` face prefix so line-1 Partner matches. */
function extractFrontOracleForPartner(card: Pick<DeckCard, 'name' | 'oracleText'>): string {
  const raw = (card.oracleText || '').split(/\n\s*\/\/\s*\n/)[0].trim();
  if (!raw) return '';
  const frontName = (card.name || '').split('//')[0].trim();
  if (frontName) {
    const prefix = `${frontName.toLowerCase()}:`;
    if (raw.toLowerCase().startsWith(prefix)) {
      return raw.slice(prefix.length).trim().toLowerCase();
    }
  }
  return raw.toLowerCase();
}

export function validatePartnerPairing(primary: DeckCard, partner: DeckCard, format: DeckFormat): string | null {
  if (format === 'Oathbreaker') return null; // Signature Spell checked separately
  if (format === 'Brawl' || format === 'Historic Brawl') {
    return `Il formato ${format} consente un solo Comandante (Partner e Choose a Background non sono supportati su MTG Arena).`;
  }
  const ot1 = extractFrontOracleForPartner(primary);
  const ot2 = extractFrontOracleForPartner(partner);
  const tl1 = (primary.typeLine || '').split('//')[0].toLowerCase();
  const tl2 = (partner.typeLine || '').split('//')[0].toLowerCase();
  // Unhydrated oracle text: avoid false positives when card text hasn't been synced yet
  if (!ot1 || !ot2) return null;

  // Evaluate ALL valid pairing mechanisms before returning an error
  // (fixes cards with multiple partner abilities like Amy Pond: "Partner with Rory Williams" + "Doctor's companion")

  // 1. Choose a Background + Legendary Enchantment — Background
  // Distinguish non-creature Enchantment Backgrounds from creature commanders with subtype Background (Faceless One, CR 702.124k)
  const isEnchantmentBg1 = tl1.includes('background') && !tl1.includes('creature');
  const isEnchantmentBg2 = tl2.includes('background') && !tl2.includes('creature');
  const isBg1 = isEnchantmentBg1;
  const isBg2 = isEnchantmentBg2;
  if (isEnchantmentBg1 && !isEnchantmentBg2 && ot2.includes('choose a background')) return null;
  if (isEnchantmentBg2 && !isEnchantmentBg1 && ot1.includes('choose a background')) return null;

  // 2. Partner with <Name>
  const norm1 = normalizeCardName(primary.name.split('//')[0]);
  const norm2 = normalizeCardName(partner.name.split('//')[0]);
  const pw1 = ot1.match(/\bpartner with ([^\n(]+)/);
  const pw2 = ot2.match(/\bpartner with ([^\n(]+)/);
  if (pw1 && pw2) {
    const target1 = normalizeCardName(pw1[1].trim());
    const target2 = normalizeCardName(pw2[1].trim());
    if (target1 === norm2 && target2 === norm1) return null;
  }

  // 3. Generic Partner (Rule 702.124a: bare "Partner" keyword, not "Partner with" or "Partner—<tag>")
  const hasGenericPartner = (t: string) =>
    /(?:^|\n|, )partner(?:\s*\(|$|\r|\n)/m.test(t);
  if (hasGenericPartner(ot1) && hasGenericPartner(ot2)) return null;

  // 4. Friends forever (unifies legacy "Friends forever" and errata'd "Partner—Friends forever")
  const hasFriendsForever = (t: string) =>
    /\bfriends forever\b/.test(t) || /\bpartner\s*[—-]\s*friends forever\b/.test(t);
  if (hasFriendsForever(ot1) && hasFriendsForever(ot2)) return null;

  // 5. Doctor's companion + exact Time Lord Doctor (CR 702.124m)
  const hasDocComp1 = /doctor['’]s companion/.test(ot1);
  const hasDocComp2 = /doctor['’]s companion/.test(ot2);
  const isDoctor1 = isExactTimeLordDoctor(tl1, ot1);
  const isDoctor2 = isExactTimeLordDoctor(tl2, ot2);
  if ((hasDocComp1 && isDoctor2) || (hasDocComp2 && isDoctor1)) return null;

  // 6. Variant Partner—<Tag> (e.g., Partner—Character select, Partner—Survivors, Partner—Father & son)
  const var1 = ot1.match(/\bpartner\s*[—-]\s*([^\n(]+?)(?:\s*\(|\n|$)/m)?.[1]?.trim().replace(/\s+/g, ' ');
  const var2 = ot2.match(/\bpartner\s*[—-]\s*([^\n(]+?)(?:\s*\(|\n|$)/m)?.[1]?.trim().replace(/\s+/g, ' ');
  if (var1 && var2 && var1 === var2) return null;

  // Specific actionable error messages after all valid mechanisms failed
  if (isBg1 || isBg2) {
    const creatureCard = isBg2 ? primary : partner;
    const bgCard = isBg2 ? partner : primary;
    return `"${creatureCard.name}" non ha "Choose a Background" per essere abbinato a "${bgCard.name}".`;
  }
  if (pw1 || pw2) {
    return `"${primary.name}" e "${partner.name}" non corrispondono come coppia "Partner with".`;
  }
  return `La coppia "${primary.name}" + "${partner.name}" non possiede un'abilità Partner/Background compatibile in ${format}.`;
}

/**
 * Shared Commander eligibility check aligned with Edge of Eternities CR 903.3
 * (Legendary Vehicles & Spacecraft are eligible ONLY with printed power & toughness).
 */
export function isCardEligibleAsCommander(
  cmd: Pick<
    DeckCard,
    'name' | 'typeLine' | 'oracleText' | 'power' | 'toughness' | 'rarity' | 'scryfallId' | 'layout' | 'legalities'
  >,
  format: DeckFormat,
  isPartnerSlot = false,
  hasPrimaryCommander = false
): boolean {
  if (format === 'Duel Commander' && isDuelCommanderBannedAsCommander(cmd.name, cmd.layout)) {
    return false;
  }
  const tl = (cmd.typeLine || '').split('//')[0].toLowerCase();
  const ot = (cmd.oracleText || '').toLowerCase();
  if (!tl && !ot) return true; // Unhydrated card metadata: avoid false negatives
  const isLeg = tl.includes('legendary');
  const isCreature = tl.includes('creature');
  const isPw = tl.includes('planeswalker');
  const isBg = tl.includes('background');
  const isInstantOrSorcery = tl.includes('instant') || tl.includes('sorcery');
  const isVehicle = tl.includes('vehicle');
  const isSpacecraft = tl.includes('spacecraft');
  const hasPrintedPT = Boolean(cmd.power?.trim() && cmd.toughness?.trim());
  const hasHydratedStatMeta = cmd.power !== undefined || cmd.toughness !== undefined;
  // CR 903.3 (Edge of Eternities, July 2025): Legendary Vehicles & Spacecraft with printed P/T box are legal commanders
  const isEligibleVehicleOrSpacecraft =
    (isSpacecraft && hasPrintedPT) ||
    (isVehicle && (hasPrintedPT || !hasHydratedStatMeta));
  const canBeCmd =
    ot.includes('can be your commander') || normalizeCardName(cmd.name) === 'grist, the hunger tide';

  if (format === 'Oathbreaker') {
    return isPartnerSlot ? isInstantOrSorcery : isPw;
  }
  if (format === 'Pauper Commander') {
    // PDH (PDHRC + CR 903.3): Any creature/Vehicle/Spacecraft/Background with at least one Uncommon printing
    // is legal regardless of the selected printing's rarity (Scryfall marks Uncommon-only as 'restricted',
    // and cards printed at BOTH Common & Uncommon—including Rare/Mythic reprints like BFZ Zada or EMA Peregrine Drake—as 'legal').
    const pdhLegality = cmd.legalities?.paupercommander;
    if (pdhLegality === 'banned' || pdhLegality === 'not_legal') return false;
    const rarityOk =
      pdhLegality === 'restricted' ||
      pdhLegality === 'legal' ||
      cmd.rarity === 'uncommon' ||
      !cmd.rarity;
    if (isPartnerSlot && isBg && hasPrimaryCommander) {
      return rarityOk;
    }
    return (isCreature || isEligibleVehicleOrSpacecraft) && rarityOk;
  }
  if (format === 'Brawl' || format === 'Historic Brawl') {
    if (isPartnerSlot) return false;
    return canBeCmd || (isLeg && (isCreature || isPw || isEligibleVehicleOrSpacecraft));
  }
  // Commander & Duel Commander: Legendary Background is ONLY legal in the partner slot paired with a primary commander
  const bgAllowed = isBg && isPartnerSlot && hasPrimaryCommander;
  return canBeCmd || (isLeg && (isCreature || bgAllowed || isEligibleVehicleOrSpacecraft));
}

export function validateDeckRules(deck: DeckRecord): DeckValidationResult {
  const rule = getFormatRule(deck.format);
  const errors: string[] = [];
  const warnings: string[] = [];

  const cmdCount = (deck.commander ? 1 : 0) + (deck.partnerCommander ? 1 : 0);
  const mainCount = (deck.mainboard || []).reduce((s, c) => s + safeQty(c), 0) + cmdCount;
  const sideCount = (deck.sideboard || []).reduce((s, c) => s + safeQty(c), 0);

  if (deck.format === 'Oathbreaker') {
    if (!deck.commander) {
      errors.push("Manca l'Oathbreaker (Planeswalker richiesto nello slot Comandante in formato Oathbreaker).");
    }
    if (!deck.partnerCommander) {
      errors.push('Manca la Signature Spell (Istantaneo o Stregoneria richiesto in formato Oathbreaker).');
    }
  } else if (rule.requiresCommander && cmdCount === 0) {
    errors.push(`Manca il Comandante (richiesto in formato ${deck.format}).`);
  }
  if (rule.requiresCommander) {
    const checkCommanderEligibility = (
      cmd: DeckCard | null | undefined,
      label: string,
      isPartnerSlot: boolean
    ) => {
      if (!cmd) return;
      if (deck.format === 'Duel Commander' && isDuelCommanderBannedAsCommander(cmd.name, cmd.layout)) {
        errors.push(`${label} "${cmd.name}" è BANDITO come Comandante in Duel Commander.`);
        return;
      }
      const otherCmd = isPartnerSlot ? deck.commander : deck.partnerCommander;
      const isBgInPrimaryWithChooseBg =
        !isPartnerSlot &&
        Boolean(otherCmd) &&
        (cmd.typeLine || '').split('//')[0].toLowerCase().includes('background') &&
        extractFrontOracleForPartner(otherCmd!).includes('choose a background');
      const ok = isCardEligibleAsCommander(
        cmd,
        deck.format,
        isPartnerSlot || isBgInPrimaryWithChooseBg,
        Boolean(isPartnerSlot ? deck.commander : deck.partnerCommander)
      );
      if (!ok) {
        errors.push(
          deck.format === 'Oathbreaker' && isPartnerSlot
            ? `Signature Spell "${cmd.name}" deve essere un Istantaneo o una Stregoneria in formato Oathbreaker.`
            : `${label} "${cmd.name}" non è un Comandante legale per il formato ${deck.format}.`
        );
      } else if (
        deck.format === 'Pauper Commander' &&
        cmd.rarity &&
        cmd.rarity !== 'uncommon' &&
        cmd.legalities?.paupercommander === 'legal'
      ) {
        const rarityIt =
          cmd.rarity === 'common'
            ? 'Comune'
            : cmd.rarity === 'rare'
            ? 'Rara'
            : cmd.rarity === 'mythic'
            ? 'Mitica'
            : cmd.rarity;
        warnings.push(
          `${label} "${cmd.name}" usa una ristampa ${rarityIt}: verifica che la carta abbia almeno una stampa Non Comune per la legalità in Pauper Commander.`
        );
      }
    };
    checkCommanderEligibility(deck.commander, 'Comandante', false);
    checkCommanderEligibility(deck.partnerCommander, 'Partner', true);
    if (deck.commander && deck.partnerCommander) {
      const pairingError = validatePartnerPairing(deck.commander, deck.partnerCommander, deck.format);
      if (pairingError) {
        errors.push(pairingError);
      }
    }
  }
  if (rule.exactMain && mainCount !== rule.exactMain) {
    errors.push(`Mainboard ha ${mainCount} carte (richieste esattamente ${rule.exactMain} in ${deck.format}).`);
  } else if (mainCount < rule.minMain) {
    errors.push(`Mainboard ha ${mainCount} carte (minimo ${rule.minMain} in ${deck.format}).`);
  }

  // Always inspect sideboard for Companions (even if sideCount > 1 or oracleText is unhydrated!)
  const sideboardCards = deck.sideboard || [];
  const sideboardCompanions = sideboardCards.filter((sbCard) => isCompanionCard(sbCard));
  let hasSingleLegalCommanderCompanion = false;
  if (rule.requiresCommander && sideboardCompanions.length > 1) {
    errors.push(
      `Puoi dichiarare al massimo 1 Companion (trovati ${sideboardCompanions.length} nella Sideboard).`
    );
  }
  for (const sbCard of sideboardCompanions) {
    const compNorm = normalizeCardName(sbCard.name);
    if (deck.format === 'Oathbreaker') {
      errors.push(`Companion "${sbCard.name}" non è consentito in formato Oathbreaker.`);
      continue;
    }
    if (
      (deck.format === 'Commander' ||
        deck.format === 'Duel Commander' ||
        deck.format === 'Brawl' ||
        deck.format === 'Historic Brawl') &&
      compNorm === 'lutri, the spellchaser'
    ) {
      errors.push(
        deck.format === 'Commander'
          ? 'Lutri, the Spellchaser è legale nel mainboard o come Comandante (unban 9 Feb 2026), ma è BANDITO come Companion in Commander.'
          : `Lutri, the Spellchaser è BANDITO come Companion in ${deck.format}.`
      );
      continue;
    }
    if (rule.exactMain && compNorm === 'yorion, sky nomad') {
      errors.push(
        `Yorion, Sky Nomad non è legale come Companion in ${deck.format} (CR 903.5a: il mazzo deve avere esattamente ${rule.exactMain} carte).`
      );
      continue;
    }
    const companionViolation = validateCompanionDeckCondition(compNorm, sbCard.name, deck, rule);
    if (companionViolation) {
      // In Constructed formats with a multi-card sideboard, a card with Companion might simply be a regular sideboard card
      if (!rule.requiresCommander && sideCount > 1) {
        warnings.push(`${companionViolation} (Se non dichiarato come Companion, ignorare.)`);
      } else {
        errors.push(companionViolation);
      }
    } else if (rule.requiresCommander && sideCount === 1 && sideboardCards.length === 1) {
      hasSingleLegalCommanderCompanion = true;
    }
  }

  const soleOathbreakerCompanionFlagged =
    deck.format === 'Oathbreaker' &&
    sideCount === 1 &&
    sideboardCards.length === 1 &&
    sideboardCompanions.length === 1;

  if (sideCount > rule.maxSideboard && !hasSingleLegalCommanderCompanion && !soleOathbreakerCompanionFlagged) {
    if (deck.format !== 'Casual') {
      errors.push(`Sideboard ha ${sideCount} carte (massimo ${rule.maxSideboard} in ${deck.format}).`);
    } else {
      warnings.push(`Sideboard ha ${sideCount} carte (massimo ${rule.maxSideboard} in ${deck.format}).`);
    }
  }

  const copyCounts = new Map<string, { name: string; qty: number; maxAllowed: number; restricted: boolean }>();
  const allPlayedWithSlot: Array<{ card: DeckCard; isCommanderSlot: boolean }> = [
    ...(deck.commander ? [{ card: deck.commander, isCommanderSlot: true }] : []),
    ...(deck.partnerCommander ? [{ card: deck.partnerCommander, isCommanderSlot: true }] : []),
    ...(deck.mainboard || []).map((card) => ({ card, isCommanderSlot: false })),
    ...sideboardCards.map((card) => ({ card, isCommanderSlot: false })),
  ];

  // Build front-face canonical map so DFC full names ("Fable // Reflection") and front-face names ("Fable") share copy counts
  const frontFaceToFull = new Map<string, string>();
  for (const { card: c } of allPlayedWithSlot) {
    const full = normalizeCardName(c.name);
    const front = getFrontFaceLookupKey(c.name, c.layout);
    if (front && front !== full && !frontFaceToFull.has(front)) {
      frontFaceToFull.set(front, full);
    }
  }

  let colorOffenders = 0;
  let bannedCount = 0;
  let notLegalCount = 0;

  for (const { card: c, isCommanderSlot } of allPlayedWithSlot) {
    const rawNorm = normalizeCardName(c.name);
    const k = frontFaceToFull.get(rawNorm) || rawNorm;
    const issue = getCardLegalityIssues(c, deck, { isCommanderSlot });
    const cardMax = issue.restricted ? 1 : getCardMaxCopiesOverride(c, rule.maxCopies);
    if (!copyCounts.has(k)) {
      copyCounts.set(k, { name: c.name, qty: 0, maxAllowed: cardMax, restricted: Boolean(issue.restricted) });
    }
    const entry = copyCounts.get(k)!;
    entry.qty += safeQty(c);
    entry.maxAllowed = Math.min(entry.maxAllowed, cardMax);
    if (issue.restricted) entry.restricted = true;

    if (issue.colorViolation) colorOffenders++;
    if (issue.banned) bannedCount++;
    if (issue.notLegal) notLegalCount++;
  }

  for (const entry of copyCounts.values()) {
    if (entry.qty > entry.maxAllowed) {
      if (entry.restricted) {
        errors.push(`"${entry.name}" è LIMITATA (max 1x) in formato ${deck.format} (trovate ${entry.qty}x).`);
      } else {
        errors.push(`Troppe copie di "${entry.name}" (${entry.qty}x, max ${entry.maxAllowed}x in ${deck.format}).`);
      }
    }
  }
  if (colorOffenders > 0) {
    errors.push(`${colorOffenders} carte violano l'Identità Colore del Comandante.`);
  }
  if (bannedCount > 0) {
    errors.push(`${bannedCount} carte sono BANDITE in formato ${deck.format}.`);
  }
  if (notLegalCount > 0) {
    errors.push(`${notLegalCount} carte risultano non legali in formato ${deck.format}.`);
  }

  return { valid: errors.length === 0, errors, warnings };
}

// ============================================================
// Full EDHPowerLevel + Playability Engine (aligned with edhpowerlevel.com)
// ============================================================

const EDHPL_PRICE_CURVE = [0, 0.5, 1.5, 3.5, 6, 10, 15, 25, 40, 65, 100];
const EDHPL_POP_CURVE = [0, 8500, 13600, 17100, 19800, 21900, 23700, 25300, 26200, 26700, 27000];
const EDHPL_POWER_CURVE = [0, 250, 320, 350, 380, 420, 470, 560, 760, 890, 1000];
const EDHPL_LAND_FACTOR = 0.6;
const EDHPL_RESERVED_FACTOR = 0.2;
const EDHPL_FAVOR_PRICE = 0.25;
const EDHPL_CMC_FLOOR = 1.75;
const EDHPL_CMC_CEILING = 6;
const EDHPL_EFFICIENCY_MIN = 0.65;
const EDHPL_EFFICIENCY_MAX = 1.1;
const DEFAULT_USD_PER_EUR = 1 / 0.92;

interface EdhplCardOverride {
  producer?: Array<'W' | 'U' | 'B' | 'R' | 'G' | 'C'>;
  price?: number;
  cmc?: number;
  impact?: number;
  commanderImpact?: number;
}

const EDHPL_CARD_OVERRIDES: Record<string, EdhplCardOverride> = {
  // Commander impact multipliers
  'vivi ornitier': { commanderImpact: 3 },
  'korvold, fae-cursed king': { commanderImpact: 3 },
  'chulane, teller of tales': { commanderImpact: 3 },
  "yuriko, the tiger's shadow": { commanderImpact: 3 },
  "shirei, shizo's caretaker": { commanderImpact: 2.5 },
  'orvar, the all-form': { commanderImpact: 3 },
  'magda, brazen outlaw': { commanderImpact: 3.5 },
  'tergrid, god of fright': { commanderImpact: 2.5 },
  'winota, joiner of forces': { commanderImpact: 3 },
  'sisay, weatherlight captain': { commanderImpact: 4 },
  'urza, lord high artificer': { commanderImpact: 3 },
  'kinnan, bonder prodigy': { commanderImpact: 4 },
  'yedora, grave gardener': { commanderImpact: 2 },
  "kraum, ludevic's opus": { commanderImpact: 2 },
  'thrasios, triton hero': { commanderImpact: 3.5 },
  'tymna the weaver': { commanderImpact: 2 },
  'vial smasher the fierce': { commanderImpact: 2 },
  // Impact & price multipliers
  cataclysm: { impact: 1.7 },
  jokulhaups: { impact: 1.7 },
  'boom // bust': { impact: 1.7 },
  armageddon: { impact: 1.4 },
  'mystic remora': { price: 2 },
  'rest in peace': { price: 2.5 },
  'the one ring': { price: 0.8 },
  'sylvan library': { price: 0.6 },
  'ragavan, nimble pilferer': { price: 0.4 },
  'sol ring': { price: 8 },
  // Free spells & cost-reduction effective CMC overrides
  'fierce guardianship': { cmc: 0 },
  'deflecting swat': { cmc: 0 },
  'deadly rollick': { cmc: 0 },
  'flawless maneuver': { cmc: 0 },
  'obscuring haze': { cmc: 0 },
  'flare of denial': { cmc: 0 },
  'flare of fortitude': { cmc: 0 },
  'flare of duplication': { cmc: 0 },
  'flare of malice': { cmc: 0 },
  'flare of cultivation': { cmc: 0 },
  endurance: { cmc: 0 },
  solitude: { cmc: 0 },
  grief: { cmc: 0 },
  subtlety: { cmc: 0 },
  fury: { cmc: 0 },
  'force of vigor': { cmc: 0 },
  'force of negation': { cmc: 0 },
  'force of despair': { cmc: 0 },
  'force of virtue': { cmc: 0 },
  'force of rage': { cmc: 0 },
  'force of will': { cmc: 0 },
  misdirection: { cmc: 0 },
  submerge: { cmc: 0 },
  'snuff out': { cmc: 0 },
  daze: { cmc: 0 },
  foil: { cmc: 0 },
  gush: { cmc: 0 },
  shriekmaw: { cmc: 2 },
  'blasphemous act': { cmc: 3 },
  'the great henge': { cmc: 5 },
  vandalblast: { cmc: 3 },
  'cyclonic rift': { cmc: 5 },
  'everflowing chalice': { cmc: 2 },
  'dig through time': { cmc: 4 },
  'temporal trespass': { cmc: 7 },
  'treasure cruise': { cmc: 3 },
  'emrakul, the promised end': { cmc: 7 },
};

function getEdhplOverride(cardName: string): EdhplCardOverride | undefined {
  const full = normalizeCardName(cardName);
  if (Object.hasOwn(EDHPL_CARD_OVERRIDES, full)) return EDHPL_CARD_OVERRIDES[full];
  if (full.includes('//')) {
    const front = normalizeCardName(full.split('//')[0]);
    if (Object.hasOwn(EDHPL_CARD_OVERRIDES, front)) return EDHPL_CARD_OVERRIDES[front];
  }
  return undefined;
}

/** Piecewise linear curve scoring matching edhpowerlevel.com */
export function scoreOnCurve(value: number, curve: number[], weight = 1): number {
  if (!Number.isFinite(value) || value <= curve[0]) return 0;
  const lastIdx = curve.length - 1;
  if (value >= curve[lastIdx]) return lastIdx * weight;
  for (let i = 0; i < lastIdx; i++) {
    if (value >= curve[i] && value < curve[i + 1]) {
      const frac = (value - curve[i]) / (curve[i + 1] - curve[i]);
      return (i + frac) * weight;
    }
  }
  return 0;
}

function isMdfcLandCard(card: DeckCard): boolean {
  return isModalDfcLandHeuristic(card);
}

function isLandOrMdfcLand(card: DeckCard): boolean {
  return isLandCard(card.typeLine) || isMdfcLandCard(card);
}

export interface CardPlayabilityRow {
  id: string;
  name: string;
  qty: number;
  cmc: number;
  manaCost: string;
  isLand: boolean;
  isCommander?: boolean;
  pips: Record<'W' | 'U' | 'B' | 'R' | 'G' | 'C', number>;
  turnToCast: number;
  impact: number;
  probOnCurve: number; // 0..100
  probDrawByTurn: number; // 0..100
  colorSourcesReal: Record<'W' | 'U' | 'B' | 'R' | 'G', number>;
  colorSourcesRec: Record<'W' | 'U' | 'B' | 'R' | 'G', number>;
  status: 'ottima' | 'buona' | 'rischiosa';
}

export interface CustomGroupProbRow {
  groupName: string;
  color: string;
  count: number;
  singleDrawPct: number;
  probOpening7: number;
  probTurn3: number;
  probTurn5: number;
  probTurn8: number;
}

export interface PlayabilityOptions {
  onTheDraw?: boolean;
  includeNonLandRamp?: boolean;
}

export interface DeckPlayabilityReport {
  totalDeckCards: number;
  totalLands: number;
  totalLandsInLibrary: number;
  manaProducingLandsInLibrary: number;
  nonLandManaProducers: number;
  effectiveManaSources: number;
  totalNonLands: number;
  avgCmc: number;
  avgCmcWithLands: number;
  commanderCmc: number;
  hasFullScryfallMeta: boolean;
  curveBuckets: Array<{ label: string; creatures: number; nonCreatures: number; total: number }>;
  curveBy4Types: Array<{ label: string; creature: number; instant: number; sorcery: number; other: number }>;
  typeBreakdown: Array<{ label: string; count: number }>;
  pipCounts: Record<'W' | 'U' | 'B' | 'R' | 'G' | 'C', number>;
  landSources: Record<'W' | 'U' | 'B' | 'R' | 'G' | 'C', number>;
  pipVsSourcePct: Array<{
    colorKey: 'W' | 'U' | 'B' | 'R' | 'G';
    pipPct: number;
    sourcePct: number;
    pipCount: number;
    sourceCount: number;
    lowProducers: boolean;
  }>;

  // Opening & land drops
  prob3LandsByT3: number;
  prob4LandsByT4: number;
  probFloodOpening: number;
  probScrewOpening: number;
  probKeepableOpening: number;
  probKeepableWithFreeMulligan: number;

  // EDHPowerLevel 6-metric suite
  powerScore: number; // 0..10
  powerLabel: string;
  tippingPointCmc: number;
  efficiencyScore: number; // 0..10
  efficiencyMultiplier: number;
  totalImpact: number; // includes lands (matches edhpowerlevel.com)
  nonLandImpact: number;
  edhScore: number; // linear score (1000 = Power 10)
  avgOnCurveProb: number;
  impactByCmc: Array<{ label: string; impact: number; isTipping: boolean }>;
  scatterPoints: Array<{ x: number; y: number; label: string; color: string }>;
  topImpactCards: Array<{ name: string; impact: number; cmc: number }>;
  worstPlayabilityCards: Array<{ name: string; probOnCurve: number; cmc: number }>;

  // Strategic role counters
  rampCount: number;
  drawCount: number;
  removalCount: number;
  counterCount: number;
  boardWipeCount: number;

  cardRows: CardPlayabilityRow[];
  customGroupProbs: CustomGroupProbRow[];
  unassignedCustomCount: number;
}

/**
 * Interactive Mana Screw vs Sweet Spot vs Mana Flood probability (aligned with edhpowerlevel.com).
 * Uses ONLY actual lands (incl. MDFC lands) in the library, with a shared target land/turn
 * so Screw and Flood are strictly disjoint events and Sweet Spot = 100 - Screw - Flood is exact.
 */
export function computeInteractiveFloodScrew(
  N: number,
  totalLands: number,
  screwTolerance: number,
  targetLands: number,
  floodTolerance: number,
  _unusedExcessTurn?: number,
  onTheDraw = true
): { screwPct: number; sweetSpotPct: number; floodPct: number; screwTurns: number } {
  const safeN = Number.isFinite(N) ? Math.max(1, Math.round(N)) : 99;
  const K = Number.isFinite(totalLands) ? Math.min(safeN, Math.max(0, Math.round(totalLands))) : 0;
  const baseHand = onTheDraw ? 7 : 6;
  const target = Number.isFinite(targetLands) ? Math.max(1, Math.round(targetLands)) : 3;
  const sTol = Number.isFinite(screwTolerance) ? Math.max(1, Math.round(screwTolerance)) : 2;
  const fTol = Number.isFinite(floodTolerance) ? Math.max(1, Math.round(floodTolerance)) : 2;

  // Screw: failing to draw `target` lands within `target + sTol - 1` turns (missing sTol+ land drops)
  const screwTurns = target + sTol - 1;
  const nScrew = Math.min(safeN, baseHand + screwTurns);
  const screwProb = hypergeomAtMost(safeN, K, nScrew, Math.max(0, target - 1));

  // Flood: drawing `target + fTol` or more lands by turn `target` (having fTol+ excess lands in hand)
  const nFlood = Math.min(safeN, baseHand + target);
  const floodProb = hypergeomAtLeast(safeN, K, nFlood, target + fTol);

  const screwPct = Math.round(screwProb * 1000) / 10;
  const floodPct = Math.round(floodProb * 1000) / 10;
  const sweetSpotPct = Math.max(0, Math.round((100 - screwPct - floodPct) * 10) / 10);
  return { screwPct, sweetSpotPct, floodPct, screwTurns };
}

type BasicSubtype = 'plains' | 'island' | 'swamp' | 'mountain' | 'forest';
type ManaColor = 'W' | 'U' | 'B' | 'R' | 'G';
type ManaSymbol = ManaColor | 'C';

const BASIC_SUBTYPE_COLOR: Record<BasicSubtype, ManaColor> = {
  plains: 'W',
  island: 'U',
  swamp: 'B',
  mountain: 'R',
  forest: 'G',
};

const TYPED_FETCHLANDS: Record<
  string,
  { types: BasicSubtype[]; native: ManaColor[]; alsoColorless?: boolean }
> = {
  'arid mesa': { types: ['mountain', 'plains'], native: ['R', 'W'] },
  'bloodstained mire': { types: ['swamp', 'mountain'], native: ['B', 'R'] },
  'flooded strand': { types: ['plains', 'island'], native: ['W', 'U'] },
  'marsh flats': { types: ['plains', 'swamp'], native: ['W', 'B'] },
  'misty rainforest': { types: ['forest', 'island'], native: ['G', 'U'] },
  'polluted delta': { types: ['island', 'swamp'], native: ['U', 'B'] },
  'scalding tarn': { types: ['island', 'mountain'], native: ['U', 'R'] },
  'verdant catacombs': { types: ['swamp', 'forest'], native: ['B', 'G'] },
  'windswept heath': { types: ['forest', 'plains'], native: ['G', 'W'] },
  'wooded foothills': { types: ['mountain', 'forest'], native: ['R', 'G'] },
  'flood plain': { types: ['plains', 'island'], native: ['W', 'U'] },
  'bad river': { types: ['island', 'swamp'], native: ['U', 'B'] },
  'rocky tar pit': { types: ['swamp', 'mountain'], native: ['B', 'R'] },
  'mountain valley': { types: ['mountain', 'forest'], native: ['R', 'G'] },
  grasslands: { types: ['forest', 'plains'], native: ['G', 'W'] },
  'krosan verge': { types: ['forest', 'plains'], native: ['G', 'W'], alsoColorless: true },
};

const BASIC_ONLY_FETCHLANDS: Record<string, { alsoColorless: boolean }> = {
  'terramorphic expanse': { alsoColorless: false },
  'evolving wilds': { alsoColorless: false },
  'prismatic vista': { alsoColorless: false },
  'fabled passage': { alsoColorless: false },
  'ash barrens': { alsoColorless: true },
  'myriad landscape': { alsoColorless: true },
};

/**
 * Lands requiring bootstrap mana ({1}/{2} activation) or multi-land board state before producing colored mana.
 * Excluded from Turn-1 bootstrap sources (require at least 1 other land on board first).
 */
const ODYSSEY_FILTER_LANDS = new Set(
  [
    // Odyssey / Fallout {1} filter lands (cannot tap for mana on Turn 1 alone)
    'skycloud expanse',
    'darkwater catacombs',
    'shadowblood ridge',
    'mossfire valley',
    'sungrass prairie',
    'viridescent bog',
    'ferrous lake',
    'overflowing basin',
    'sunscorched divide',
    'desolate mire',
    // Shadowmoor / Eventide hybrid filter lands (produce only {C} on Turn 1; need colored mana to filter)
    'mystic gate',
    'sunken ruins',
    'graven cairns',
    'fire-lit thicket',
    'wooded bastion',
    'fetid heath',
    'cascade bluffs',
    'twilight mire',
    'rugged prairie',
    'flooded grove',
    // Activation-gated / board-gated mana lands (cannot bootstrap Turn 1 colored spells)
    'cabal coffers',
    'nykthos, shrine to nyx',
    'three tree city',
    'temple of the false god',
    'myriad landscape',
    'krosan verge',
  ].map(normalizeCardName)
);

interface DeckFetchTargets {
  typedLandColorsByBasicType: Record<BasicSubtype, Set<ManaColor>>;
  hasAnyTypedLand: boolean;
  basicLandColorsInDeck: Set<ManaColor>;
  hasColorlessBasic: boolean;
  hasAnyBasicLand: boolean;
  hydratedLandCards: number;
}

function buildDeckFetchTargets(cards: DeckCard[]): DeckFetchTargets {
  const typedLandColorsByBasicType: Record<BasicSubtype, Set<ManaColor>> = {
    plains: new Set(),
    island: new Set(),
    swamp: new Set(),
    mountain: new Set(),
    forest: new Set(),
  };
  let hasAnyTypedLand = false;
  const basicLandColorsInDeck = new Set<ManaColor>();
  let hasColorlessBasic = false;
  let hasAnyBasicLand = false;
  let hydratedLandCards = 0;

  for (const l of cards) {
    if (!isLandOrMdfcLand(l)) continue;
    const qty = safeQty(l);
    const tl = (l.typeLine || '').split('//')[0].toLowerCase();
    const text = (l.oracleText || '').toLowerCase();
    const norm = normalizeCardName(l.name.split('//')[0]);
    if (tl || text || (Array.isArray(l.producedMana) && l.producedMana.length > 0) || isBasicLandName(l.name)) {
      hydratedLandCards += qty;
    }

    const subtypes: BasicSubtype[] = [];
    if (/\bplains\b/.test(tl) || norm === 'plains' || norm === 'snow-covered plains' || norm === 'pianura' || norm === 'pianura innevata') {
      subtypes.push('plains');
    }
    if (/\bisland\b/.test(tl) || norm === 'island' || norm === 'snow-covered island' || norm === 'isola' || norm === 'isola innevata') {
      subtypes.push('island');
    }
    if (/\bswamp\b/.test(tl) || norm === 'swamp' || norm === 'snow-covered swamp' || norm === 'palude' || norm === 'palude innevata') {
      subtypes.push('swamp');
    }
    if (/\bmountain\b/.test(tl) || norm === 'mountain' || norm === 'snow-covered mountain' || norm === 'montagna' || norm === 'montagna innevata') {
      subtypes.push('mountain');
    }
    if (/\bforest\b/.test(tl) || norm === 'forest' || norm === 'snow-covered forest' || norm === 'foresta' || norm === 'foresta innevata') {
      subtypes.push('forest');
    }

    if (
      norm === 'wastes' ||
      norm === 'snow-covered wastes' ||
      norm === 'lande' ||
      norm === 'distesa' ||
      norm === 'distese' ||
      norm === 'lande innevate' ||
      norm === 'distesa innevata' ||
      norm === 'distese innevate'
    ) {
      hasColorlessBasic = true;
      hasAnyBasicLand = true;
    }

    if (subtypes.length > 0) {
      hasAnyTypedLand = true;
      const landColors = new Set<ManaColor>();
      for (const st of subtypes) landColors.add(BASIC_SUBTYPE_COLOR[st]);
      if (Array.isArray(l.producedMana)) {
        for (const col of l.producedMana) {
          if (col === 'W' || col === 'U' || col === 'B' || col === 'R' || col === 'G') landColors.add(col);
        }
      }
      if (/add[^.\n]*\{w\}/.test(text)) landColors.add('W');
      if (/add[^.\n]*\{u\}/.test(text)) landColors.add('U');
      if (/add[^.\n]*\{b\}/.test(text)) landColors.add('B');
      if (/add[^.\n]*\{r\}/.test(text)) landColors.add('R');
      if (/add[^.\n]*\{g\}/.test(text)) landColors.add('G');

      for (const st of subtypes) {
        for (const col of landColors) {
          typedLandColorsByBasicType[st].add(col);
        }
      }

      if (isBasicLandCard(l)) {
        hasAnyBasicLand = true;
        for (const st of subtypes) {
          basicLandColorsInDeck.add(BASIC_SUBTYPE_COLOR[st]);
        }
      }
    }
  }

  return {
    typedLandColorsByBasicType,
    hasAnyTypedLand,
    basicLandColorsInDeck,
    hasColorlessBasic,
    hasAnyBasicLand,
    hydratedLandCards,
  };
}

function getCardProducedColors(
  c: DeckCard,
  deckColors: Set<string>,
  hasExplicitIdentity = false,
  fetchTargets?: DeckFetchTargets
): ManaSymbol[] {
  const norm = normalizeCardName(c.name);
  const frontNorm = norm.includes('//') ? normalizeCardName(norm.split('//')[0]) : norm;

  // Urborg, Tomb of Yawgmoth & Yavimaya, Cradle of Growth make themselves Swamp/Forest regardless of deck identity
  if (norm === 'urborg, tomb of yawgmoth' || frontNorm === 'urborg, tomb of yawgmoth') {
    return ['B'];
  }
  if (norm === 'yavimaya, cradle of growth' || frontNorm === 'yavimaya, cradle of growth') {
    return ['G'];
  }

  const allowColor = (col: ManaColor) =>
    !(deckColors.size > 0 || hasExplicitIdentity) || deckColors.has(col);

  // Onslaught / Zendikar / Mirage typed fetchlands & Krosan Verge: inspect actual typed lands in the deck!
  const typedFetch = Object.hasOwn(TYPED_FETCHLANDS, norm) ? TYPED_FETCHLANDS[norm] : undefined;
  if (typedFetch) {
    const out = new Set<ManaSymbol>();
    if (typedFetch.alsoColorless) out.add('C');
    if (fetchTargets?.hasAnyTypedLand) {
      for (const st of typedFetch.types) {
        for (const col of fetchTargets.typedLandColorsByBasicType[st]) {
          if (allowColor(col)) out.add(col);
        }
      }
    } else if (!fetchTargets || fetchTargets.hydratedLandCards < 10) {
      // Partial / unhydrated decklist fallback: default to the fetchland's two native basic colors
      for (const col of typedFetch.native) {
        if (allowColor(col)) out.add(col);
      }
    }
    return Array.from(out);
  }

  // Basic-only fetchlands (Evolving Wilds, Prismatic Vista, Terramorphic Expanse, Fabled Passage, Ash Barrens, Myriad Landscape)
  const basicFetch = Object.hasOwn(BASIC_ONLY_FETCHLANDS, norm) ? BASIC_ONLY_FETCHLANDS[norm] : undefined;
  if (basicFetch) {
    const out = new Set<ManaSymbol>();
    if (basicFetch.alsoColorless) out.add('C');
    if (fetchTargets?.hasAnyBasicLand) {
      for (const col of fetchTargets.basicLandColorsInDeck) {
        if (allowColor(col)) out.add(col);
      }
      if (fetchTargets.hasColorlessBasic) out.add('C');
    } else if (!fetchTargets || fetchTargets.hydratedLandCards < 10) {
      if (!(hasExplicitIdentity && deckColors.size === 0)) {
        for (const col of ['W', 'U', 'B', 'R', 'G'] as const) {
          if (deckColors.size === 0 || deckColors.has(col)) out.add(col);
        }
      } else {
        out.add('C');
      }
    }
    return Array.from(out);
  }

  const ov = getEdhplOverride(c.name);
  if (ov?.producer) {
    if (deckColors.size > 0 || hasExplicitIdentity) {
      return ov.producer.filter((col) => col === 'C' || deckColors.has(col));
    }
    return ov.producer;
  }

  const extractFetchedLandColors = (
    landText: string
  ): ManaSymbol[] => {
    // Exclude land-destruction lands that let players search a replacement basic (Demolition Field, Field of Ruin, Ghost Quarter)
    if (/\bdestroy target (?:nonbasic )?land\b/.test(landText)) return [];
    const searchMatch = landText.match(/search your library for (?:a|an|up to two) ([^.\n]+)/);
    if (!searchMatch) return [];
    const clause = searchMatch[1];
    const isBasicOnlySearch = /\bbasic\b/.test(clause);
    const mentionedSubtypes: BasicSubtype[] = [];
    if (/\bplains\b/.test(clause)) mentionedSubtypes.push('plains');
    if (/\bisland\b/.test(clause)) mentionedSubtypes.push('island');
    if (/\bswamp\b/.test(clause)) mentionedSubtypes.push('swamp');
    if (/\bmountain\b/.test(clause)) mentionedSubtypes.push('mountain');
    if (/\bforest\b/.test(clause)) mentionedSubtypes.push('forest');

    if (mentionedSubtypes.length > 0) {
      if (isBasicOnlySearch) {
        if (fetchTargets?.hasAnyBasicLand) {
          return mentionedSubtypes
            .map((st) => BASIC_SUBTYPE_COLOR[st])
            .filter((col) => fetchTargets.basicLandColorsInDeck.has(col) && allowColor(col));
        }
        if (fetchTargets && fetchTargets.hydratedLandCards >= 10) return [];
        return mentionedSubtypes.map((st) => BASIC_SUBTYPE_COLOR[st]).filter(allowColor);
      }
      if (fetchTargets?.hasAnyTypedLand) {
        const colors = new Set<ManaColor>();
        for (const st of mentionedSubtypes) {
          for (const col of fetchTargets.typedLandColorsByBasicType[st]) {
            if (allowColor(col)) colors.add(col);
          }
        }
        return Array.from(colors);
      }
      if (fetchTargets && fetchTargets.hydratedLandCards >= 10) return [];
      return mentionedSubtypes.map((st) => BASIC_SUBTYPE_COLOR[st]).filter(allowColor);
    }
    if (/\bbasic land\b/.test(clause)) {
      if (fetchTargets?.hasAnyBasicLand) {
        const res: ManaSymbol[] = [];
        for (const col of fetchTargets.basicLandColorsInDeck) {
          if (allowColor(col)) res.push(col);
        }
        if (fetchTargets.hasColorlessBasic) res.push('C');
        return res;
      }
      if (fetchTargets && fetchTargets.hydratedLandCards >= 10) return [];
      if (hasExplicitIdentity && deckColors.size === 0) return [];
      const cols = (['W', 'U', 'B', 'R', 'G'] as const).filter(
        (col) => deckColors.size === 0 || deckColors.has(col)
      );
      return cols.length ? [...cols] : ['W', 'U', 'B', 'R', 'G'];
    }
    return [];
  };

  // Exclude one-shot Instants/Sorceries (Dark Ritual, Mana Drain, Deadly Dispute) and non-tap Treasure triggers
  // (Ragavan, Smothering Tithe) from repeatable permanent color sources so manabase stats aren't inflated.
  const isLand = isLandOrMdfcLand(c);
  const rawType = (c.typeLine || '').split('//')[0].toLowerCase();
  const rawText = (c.oracleText || '').toLowerCase();
  const isNonLandPermanentSource = (() => {
    if (isLand) return true;
    if (/\b(instant|sorcery)\b/.test(rawType)) return false;
    if (!rawText) return true;
    // Exclude one-shot self-sac mana rocks (Lotus Petal), one-shot hand-exile Spirit Guides
    // (Simian/Elvish Spirit Guide), and creature-sac altars unless the permanent also has a repeatable mana ability.
    const lines = rawText.split('\n').map((l) => l.trim()).filter(Boolean);
    const hasRepeatableManaAdd = lines.some(
      (line) =>
        /\badds?\s+(?:\{|one|two|three|x|\d+|an additional)/.test(line) &&
        !/\bsacrifice\b[^:]*:\s*add\b/.test(line) &&
        !/\bexile\b[^:]*from your hand[^:]*:\s*add\b/.test(line)
    );
    if (hasRepeatableManaAdd) return true;
    if (lines.some((line) => /\b(?:sacrifice|exile\b[^:]*from your hand)\b[^:]*:\s*add\b/.test(line))) return false;
    // Treasure-only triggers without direct mana-add (e.g. Ragavan, Smothering Tithe) are NOT reliable fixing sources
    if (/treasure token/.test(rawText)) return false;
    return true;
  })();

  if (!isLand && !isNonLandPermanentSource) {
    return [];
  }

  // Known utility lands that NEVER produce mana on their own (even when oracleText isn't hydrated yet)
  const NON_MANA_UTILITY_LANDS = new Set([
    'maze of ith',
    'dark depths',
    'glacial chasm',
    'the tabernacle at pendrell vale',
    'bazaar of baghdad',
    'diamond valley',
    'elephant graveyard',
    'eye of ugin',
    'halls of mist',
    'island of wak-wak',
    'oasis',
    'safe haven',
    "sorrow's path",
  ]);
  if (NON_MANA_UTILITY_LANDS.has(norm)) {
    return [];
  }

  // Prefer official Scryfall produced_mana when NON-EMPTY (filtered by deck identity so rainbow sources
  // never inflate off-color percentages). When Scryfall omits produced_mana (mapped to `[]` for conditional
  // producers like Exotic Orchard, Reflecting Pool, Nykthos, Cabal Coffers, or Capenna fetches), fall through
  // to oracle-text analysis (which still returns `[]` for non-mana lands like Maze of Ith / Dark Depths).
  if (Array.isArray(c.producedMana) && c.producedMana.length > 0) {
    const valid = c.producedMana.filter((x): x is ManaSymbol =>
      ['W', 'U', 'B', 'R', 'G', 'C'].includes(x)
    );
    const filteredValid =
      deckColors.size > 0 || hasExplicitIdentity
        ? valid.filter((col) => col === 'C' || deckColors.has(col))
        : valid;
    const landText = rawText;
    // Augment fetchlands (MH3 Landscapes / Panoramas with ['C']) with their fetched basic colors!
    const fetchedColors = isLand ? extractFetchedLandColors(landText) : [];
    if (fetchedColors.length > 0) {
      return Array.from(new Set([...filteredValid, ...fetchedColors]));
    }
    return filteredValid;
  }

  const text = (c.oracleText || '').toLowerCase();
  const type = (c.typeLine || '').toLowerCase();
  const ci = c.colorIdentity || [];
  const land = isLandOrMdfcLand(c);

  const isManaProducer =
    land ||
    /adds? \{/.test(text) ||
    /adds? an additional/.test(text) ||
    /adds? one mana of any/.test(text) ||
    /adds? two mana of any/.test(text) ||
    /adds? [a-z0-9]+ mana of (?:any|the chosen|that) color/.test(text);

  if (!isManaProducer) return [];

  if (
    text.includes('add one mana of any color') ||
    text.includes('add two mana of any') ||
    text.includes('any color in your commander') ||
    text.includes('any color among') ||
    text.includes('any type that a land') ||
    (text.includes('add') && (text.includes('of the chosen color') || text.includes('mana of that color'))) ||
    norm === 'command tower' ||
    norm === 'exotic orchard' ||
    norm === 'reflecting pool' ||
    norm === 'nykthos, shrine to nyx' ||
    norm === 'three tree city' ||
    norm === 'city of brass' ||
    norm === 'mana confluence' ||
    norm === 'path of ancestry' ||
    norm === 'arcane signet' ||
    norm === 'fellwar stone' ||
    norm === 'birds of paradise' ||
    norm === 'chromatic lantern'
  ) {
    if (hasExplicitIdentity && deckColors.size === 0) return [];
    const cols = (['W', 'U', 'B', 'R', 'G'] as const).filter(
      (col) => deckColors.size === 0 || deckColors.has(col)
    );
    return cols.length ? [...cols] : ['W', 'U', 'B', 'R', 'G'];
  }

  // Fetchlands (basic land or typed fetches like Capenna / Mirage fetches / MH3 Landscapes / Panoramas)
  if (land) {
    const fetchedColors = extractFetchedLandColors(text);
    if (fetchedColors.length > 0) {
      const outSet = new Set<ManaSymbol>(fetchedColors);
      if (/add[^.\n]*\{c\}/.test(text)) outSet.add('C');
      return Array.from(outSet);
    }
  }

  const out: ManaSymbol[] = [];
  const checks: Array<[ManaColor, RegExp, RegExp, string]> = [
    ['W', /add[^.\n]*\{w\}/, /\bplains\b/, 'W'],
    ['U', /add[^.\n]*\{u\}/, /\bisland\b/, 'U'],
    ['B', /add[^.\n]*\{b\}/, /\bswamp\b/, 'B'],
    ['R', /add[^.\n]*\{r\}/, /\bmountain\b/, 'R'],
    ['G', /add[^.\n]*\{g\}/, /\bforest\b/, 'G'],
  ];
  for (const [k, textRx, typeRx, ciKey] of checks) {
    if (textRx.test(text) || typeRx.test(type) || (land && !text && ci.includes(ciKey))) {
      out.push(k);
    }
  }
  const hasExplicitColorlessAdd = /add[^.\n]*\{c\}/.test(text);
  // Only default unhydrated lands (no oracle text) to {C}; lands with oracle text that never add mana (Maze of Ith, Dark Depths) produce nothing
  if (hasExplicitColorlessAdd || (out.length === 0 && land && !text)) {
    out.push('C');
  }
  return out;
}

function estimateManaColorSources(
  cards: DeckCard[],
  includeNonLandRamp: boolean,
  deckColors: Set<string>,
  hasExplicitIdentity = false
): {
  sources: Record<'W' | 'U' | 'B' | 'R' | 'G' | 'C', number>;
  producerCardTotal: number;
  nonLandProducers: number;
  cardProducedMap: Map<DeckCard, Set<'W' | 'U' | 'B' | 'R' | 'G' | 'C'>>;
} {
  const sources = { W: 0, U: 0, B: 0, R: 0, G: 0, C: 0 };
  let producerCardTotal = 0;
  let nonLandProducers = 0;
  const cardProducedMap = new Map<DeckCard, Set<'W' | 'U' | 'B' | 'R' | 'G' | 'C'>>();
  const fetchTargets = buildDeckFetchTargets(cards);

  for (const c of cards) {
    const qty = safeQty(c);
    const land = isLandOrMdfcLand(c);
    if (!land && !includeNonLandRamp) continue;

    const produced = getCardProducedColors(c, deckColors, hasExplicitIdentity, fetchTargets);
    if (produced.length === 0) continue;

    cardProducedMap.set(c, new Set(produced));
    if (!land) nonLandProducers += qty;
    producerCardTotal += qty;

    for (const col of produced) {
      sources[col] += qty;
    }
  }

  return { sources, producerCardTotal, nonLandProducers, cardProducedMap };
}

/** Fallback EDHREC rank estimate when Scryfall metadata hasn't been synced yet */
function estimateFallbackEdhrecRank(c: DeckCard, priceUsd: number): number {
  const role = inferCardStrategicRole(c);
  if (priceUsd >= 35) return 700;
  if (priceUsd >= 15) return 1800;
  if (priceUsd >= 6) return 4200;
  if (priceUsd >= 2) return 8500;
  if (role === 'ramp' || role === 'draw' || role === 'removal' || role === 'counter' || role === 'wipe') {
    return 6500;
  }
  const rar = (c.rarity || '').toLowerCase();
  if (rar === 'mythic') return 11000;
  if (rar === 'rare') return 14500;
  return 18500;
}

/**
 * Calculates single-copy Card Impact using the exact edhpowerlevel.com algorithm:
 * - Price curve (weight 1.25) + EDHREC popularity curve (weight 0.75)
 * - Reserved List -80% price adjustment (x0.2)
 * - Land & MDFC land x0.6 multiplier; Basic lands fixed at 2.0
 * - Card & commander overrides (Sol Ring, top commanders, MLD, etc.)
 */
function estimateCardImpact(c: DeckCard, isCommander = false): number {
  if (isBasicLandName(c.name)) return 2.0;

  const ov = getEdhplOverride(c.name);
  let priceUsd =
    typeof c.priceUsd === 'number' && c.priceUsd > 0
      ? c.priceUsd
      : Number(c.priceEur || 0) * DEFAULT_USD_PER_EUR;

  if (ov?.price !== undefined) {
    priceUsd *= ov.price;
  }
  if (c.reserved) {
    priceUsd *= EDHPL_RESERVED_FACTOR;
  }

  const edhrecRank =
    typeof c.edhrecRank === 'number' && c.edhrecRank > 0
      ? c.edhrecRank
      : estimateFallbackEdhrecRank(c, priceUsd);

  const priceScore = scoreOnCurve(priceUsd, EDHPL_PRICE_CURVE, 1 + EDHPL_FAVOR_PRICE);
  const popInput = Math.max(0, EDHPL_POP_CURVE[EDHPL_POP_CURVE.length - 1] - edhrecRank);
  const popScore = scoreOnCurve(popInput, EDHPL_POP_CURVE, 1 - EDHPL_FAVOR_PRICE);

  let impact = priceScore + popScore;

  if (ov?.impact !== undefined) {
    impact *= ov.impact;
  }
  if (isCommander && ov?.commanderImpact !== undefined) {
    impact *= ov.commanderImpact;
  }
  if (isLandOrMdfcLand(c)) {
    impact *= EDHPL_LAND_FACTOR;
  }

  return Math.round(Math.max(0.1, impact) * 100) / 100;
}

function computeManaCostMv(manaHalf: string): number {
  const matches = manaHalf.match(/\{([^}]+)\}/g) || [];
  let mv = 0;
  for (const token of matches) {
    const inner = token.slice(1, -1).toUpperCase();
    if (/^\d+$/.test(inner)) {
      mv += parseInt(inner, 10);
    } else if (inner === 'X' || inner === 'Y' || inner === 'Z') {
      mv += 0;
    } else if (inner.includes('/')) {
      const parts = inner.split('/');
      const numPart = parts.find((p) => /^\d+$/.test(p));
      mv += numPart ? parseInt(numPart, 10) : 1;
    } else {
      mv += 1;
    }
  }
  return mv;
}

function isSplitOrRoomCard(c: Pick<DeckCard, 'layout' | 'typeLine'>): boolean {
  return (
    c.layout === 'split' ||
    c.layout === 'room' ||
    /\broom\b/i.test((c.typeLine || '').split('//')[0])
  );
}

function getEffectiveCmc(c: DeckCard): number {
  if (isLandOrMdfcLand(c)) return 0;
  const ov = getEdhplOverride(c.name);
  if (ov?.cmc !== undefined) return ov.cmc;
  // For Split & Duskmourn Room cards (e.g. Wear // Tear, Funeral Room // Awakening Hall),
  // Scryfall's `cmc` is the sum of both halves/doors, while players cast the cheaper door on curve
  // (EXCEPT Aftermath splits, where only the front half is castable from hand).
  if (isSplitOrRoomCard(c) && c.manaCost && c.manaCost.includes('//')) {
    const halves = c.manaCost.split('//').map((h) => h.trim()).filter(Boolean);
    if (halves.length === 2) {
      const isAftermath = /\baftermath\b/i.test(c.oracleText || '');
      return isAftermath
        ? computeManaCostMv(halves[0])
        : Math.min(computeManaCostMv(halves[0]), computeManaCostMv(halves[1]));
    }
  }
  const n = Number(c.cmc ?? 0);
  if (!Number.isFinite(n)) return 0;
  return Math.max(0, Math.min(100, Math.round(n)));
}

function getPrimarySpellManaCost(c: Pick<DeckCard, 'manaCost' | 'layout' | 'oracleText' | 'typeLine'>): string {
  const manaCost = c.manaCost || '';
  if (!manaCost.includes('//')) return manaCost;
  const halves = manaCost.split('//').map((h) => h.trim()).filter(Boolean);
  if (halves.length === 2 && isSplitOrRoomCard(c) && !/\baftermath\b/i.test(c.oracleText || '')) {
    return computeManaCostMv(halves[0]) <= computeManaCostMv(halves[1]) ? halves[0] : halves[1];
  }
  return halves[0] || manaCost;
}

function parseFrontFaceManaPips(
  manaCost?: string,
  layout?: string,
  oracleText?: string,
  typeLine?: string
): Record<'W' | 'U' | 'B' | 'R' | 'G' | 'C', number> {
  if (!manaCost) return { W: 0, U: 0, B: 0, R: 0, G: 0, C: 0 };
  const primary = getPrimarySpellManaCost({ manaCost, layout, oracleText, typeLine });
  // Phyrexian mana ({B/P}, {G/U/P}, etc.) can be paid with 2 life and should not trigger missing-source alerts (e.g. Dismember in Mono-Red)
  return parseColoredManaPips(primary, { ignorePhyrexian: true });
}

/** Extract strict (non-Phyrexian) colored & {C} pips, hybrid pairs, and twobrid ({2/W}) options for castability math */
function parseCastabilityRequirements(manaCost?: string): {
  strictPips: Record<'W' | 'U' | 'B' | 'R' | 'G' | 'C', number>;
  hybridGroups: Map<string, { c1: 'W' | 'U' | 'B' | 'R' | 'G' | 'C'; c2: 'W' | 'U' | 'B' | 'R' | 'G' | 'C'; count: number }>;
  twobridPips: Record<'W' | 'U' | 'B' | 'R' | 'G' | 'C', number>;
  twobridCount: number;
  requiredLandsCmcReduction: number;
} {
  const strictPips = { W: 0, U: 0, B: 0, R: 0, G: 0, C: 0 };
  const hybridGroups = new Map<string, { c1: 'W' | 'U' | 'B' | 'R' | 'G' | 'C'; c2: 'W' | 'U' | 'B' | 'R' | 'G' | 'C'; count: number }>();
  const twobridPips = { W: 0, U: 0, B: 0, R: 0, G: 0, C: 0 };
  let twobridCount = 0;
  let requiredLandsCmcReduction = 0;
  if (!manaCost) return { strictPips, hybridGroups, twobridPips, twobridCount, requiredLandsCmcReduction };

  const front = manaCost.includes('//') ? manaCost.split('//')[0] : manaCost;
  const matches = front.match(/\{([^}]+)\}/g) || [];
  for (const token of matches) {
    const inner = token.slice(1, -1).toUpperCase();
    if (inner === 'W' || inner === 'U' || inner === 'B' || inner === 'R' || inner === 'G' || inner === 'C') {
      strictPips[inner] += 1;
      continue;
    }
    if (inner.includes('/')) {
      const parts = inner.split('/');
      // Phyrexian mana ({B/P}, {G/U/P}, {C/P}) can always be paid with 2 life -> no colored source required
      if (parts.includes('P')) {
        requiredLandsCmcReduction += 1;
        continue;
      }
      // Twobrid ({2/W}, {2/C}): castable EITHER for generic {2} OR for 1 matching colored mana (saving 1 total mana)
      if (parts.includes('2')) {
        const col = parts.find((p): p is ManaSymbol => ['W', 'U', 'B', 'R', 'G', 'C'].includes(p));
        if (col) {
          twobridPips[col] += 1;
          twobridCount += 1;
        }
        continue;
      }
      const cols = parts.filter((p): p is 'W' | 'U' | 'B' | 'R' | 'G' | 'C' =>
        ['W', 'U', 'B', 'R', 'G', 'C'].includes(p)
      );
      if (cols.length === 2) {
        const sorted = [cols[0], cols[1]].sort() as ['W' | 'U' | 'B' | 'R' | 'G' | 'C', 'W' | 'U' | 'B' | 'R' | 'G' | 'C'];
        const key = `${sorted[0]}/${sorted[1]}`;
        const prev = hybridGroups.get(key);
        if (prev) prev.count += 1;
        else hybridGroups.set(key, { c1: sorted[0], c2: sorted[1], count: 1 });
      }
    }
  }
  return { strictPips, hybridGroups, twobridPips, twobridCount, requiredLandsCmcReduction };
}

/**
 * Evaluates mana-source + color-pip castability using Hall's Marriage Theorem subset-union bounds
 * so overlapping hybrid pips (e.g. Ulalek `{C/W}{C/U}{C/B}{C/R}{C/G}`, Leyline of the Guildpact `{G/W}{G/U}{B/G}{R/G}`)
 * accurately enforce combined source counts across every subset of shared colors.
 */
function evaluateManaAndPipProbability(params: {
  manaNeeded: number;
  strictPips: Record<ManaSymbol, number>;
  hybridGroups: Map<string, { c1: ManaSymbol; c2: ManaSymbol; count: number }>;
  drawPoolN: number;
  drawPoolSeen: number;
  zeroManaSources: number;
  usableDependentTier1: number;
  usableDependentTier2: number;
  usableDependentTier3Plus?: number;
  eligibleEntries: Array<{ qty: number; prodSet: Set<ManaSymbol> }>;
}): number {
  const {
    manaNeeded,
    strictPips,
    hybridGroups,
    drawPoolN,
    drawPoolSeen,
    zeroManaSources,
    usableDependentTier1,
    usableDependentTier2,
    usableDependentTier3Plus = 0,
    eligibleEntries,
  } = params;

  // Exact tiered hypergeometric probability over:
  //   z  = lands + 0-CMC fast mana
  //   r1 = 1-CMC ramp & dependent filter lands (unlock at z >= 1)
  //   r2 = 2-CMC mana rocks (unlock at m1 = z + r1 >= 2)
  //   r3 = 3+-CMC mana rocks (unlock ONLY at m2 = m1 + r2 >= 3; cannot unlock from 2 lands!)
  // Strictly monotonic in (z, r1, r2, r3).
  let landProb = 1;
  const R2 = Math.min(Math.max(0, drawPoolN - zeroManaSources - usableDependentTier1), Math.max(0, usableDependentTier2));
  const R3 = Math.min(
    Math.max(0, drawPoolN - zeroManaSources - usableDependentTier1 - R2),
    Math.max(0, usableDependentTier3Plus)
  );
  if (manaNeeded > 0) {
    const Z = Math.min(drawPoolN, Math.max(0, zeroManaSources));
    const R1 = Math.min(Math.max(0, drawPoolN - Z), Math.max(0, usableDependentTier1));
    if (Z === 0) {
      landProb = 0;
    } else if (R1 === 0 && R2 === 0 && R3 === 0) {
      landProb = hypergeomAtLeast(drawPoolN, Z, drawPoolSeen, manaNeeded);
    } else {
      const denom = logChoose(drawPoolN, drawPoolSeen);
      const nonZ = drawPoolN - Z;
      const nonZR1 = drawPoolN - Z - R1;
      const nonZR1R2 = drawPoolN - Z - R1 - R2;
      const maxZ = Math.min(Z, drawPoolSeen);
      let acc = 0;
      for (let z = 1; z <= maxZ; z++) {
        if (z >= manaNeeded) {
          acc += hypergeomExact(drawPoolN, Z, drawPoolSeen, z);
          continue;
        }
        const remAfterZ = drawPoolSeen - z;
        if (remAfterZ < 0 || remAfterZ > nonZ) continue;
        const maxR1 = Math.min(R1, remAfterZ);
        const minR1 = Math.max(0, remAfterZ - nonZR1);
        for (let r1 = minR1; r1 <= maxR1; r1++) {
          const m1 = z + r1;
          const remAfterR1 = remAfterZ - r1;
          if (remAfterR1 < 0 || remAfterR1 > nonZR1) continue;
          const logPzr1 =
            logChoose(Z, z) + logChoose(R1, r1) + logChoose(nonZR1, remAfterR1) - denom;
          if (!Number.isFinite(logPzr1)) continue;
          const pzr1 = Math.exp(logPzr1);
          if (m1 >= manaNeeded) {
            acc += pzr1;
          } else if (m1 >= 2 && (R2 > 0 || (m1 >= 3 && R3 > 0))) {
            if (R3 === 0) {
              const needR2 = manaNeeded - m1;
              if (needR2 <= R2 && needR2 <= remAfterR1) {
                acc += pzr1 * hypergeomAtLeast(nonZR1, R2, remAfterR1, needR2);
              }
            } else {
              const maxR2 = Math.min(R2, remAfterR1);
              const minR2 = Math.max(0, remAfterR1 - nonZR1R2);
              for (let r2 = minR2; r2 <= maxR2; r2++) {
                const pR2Given = hypergeomExact(nonZR1, R2, remAfterR1, r2);
                if (pR2Given <= 0) continue;
                const m2 = m1 + r2;
                if (m2 >= manaNeeded) {
                  acc += pzr1 * pR2Given;
                } else if (m2 >= 3 && R3 > 0) {
                  const needR3 = manaNeeded - m2;
                  const remAfterR2 = remAfterR1 - r2;
                  if (needR3 <= R3 && needR3 <= remAfterR2) {
                    acc += pzr1 * pR2Given * hypergeomAtLeast(nonZR1R2, R3, remAfterR2, needR3);
                  }
                }
              }
            }
          }
        }
      }
      landProb = Math.max(0, Math.min(1, acc));
    }
  }

  const effectiveEntries = zeroManaSources === 0 ? [] : eligibleEntries;
  const groups: Array<{ colors: ManaSymbol[]; count: number }> = [];
  for (const { c1, c2, count } of hybridGroups.values()) {
    if (count > 0) groups.push({ colors: [c1, c2], count });
  }
  for (const col of ['W', 'U', 'B', 'R', 'G', 'C'] as const) {
    const req = Math.round(strictPips[col]);
    if (req > 0) groups.push({ colors: [col], count: req });
  }

  if (groups.length === 0) return landProb;

  const countUnionSources = (colorSet: Set<ManaSymbol>): number => {
    let total = 0;
    for (const entry of effectiveEntries) {
      for (const col of colorSet) {
        if (entry.prodSet.has(col)) {
          total += entry.qty;
          break;
        }
      }
    }
    return total;
  };

  const singletonProbs: number[] = [];
  let minSubsetBound = 1;
  let minBivarBound = 1;
  const totalUsableSources = Math.min(
    drawPoolN,
    Math.max(0, zeroManaSources + usableDependentTier1 + R2 + R3)
  );

  // Exact bivariate hypergeometric joint P(colorSources >= subsetReq AND totalManaSources >= manaNeeded)
  // Eliminates Fréchet min(P(A), P(B)) overestimates (up to +12% on splash-colored spells) while staying strictly monotonic.
  const exactBivariateJoint = (unionSrc: number, subsetReq: number): number => {
    const Kc = Math.min(totalUsableSources, Math.max(0, unionSrc));
    if (Kc < subsetReq) return 0;
    const Kother = Math.max(0, totalUsableSources - Kc);
    if (manaNeeded <= subsetReq || Kother === 0) {
      return hypergeomAtLeast(drawPoolN, Kc, drawPoolSeen, Math.max(subsetReq, manaNeeded));
    }
    const maxC = Math.min(Kc, drawPoolSeen);
    const remPool = drawPoolN - Kc;
    let joint = 0;
    for (let c = subsetReq; c <= maxC; c++) {
      const pC = hypergeomExact(drawPoolN, Kc, drawPoolSeen, c);
      if (pC <= 0) continue;
      const needOther = Math.max(0, manaNeeded - c);
      if (needOther === 0) {
        joint += pC;
      } else {
        const remSeen = drawPoolSeen - c;
        if (remSeen >= needOther && Kother >= needOther) {
          joint += pC * hypergeomAtLeast(remPool, Kother, remSeen, needOther);
        }
      }
    }
    return Math.max(0, Math.min(1, joint));
  };

  if (groups.length <= 8) {
    // Exact Hall's Marriage Theorem check over ALL non-empty subsets of pip groups (2^m - 1 <= 255)
    const totalMasks = 1 << groups.length;
    for (let mask = 1; mask < totalMasks; mask++) {
      let subsetReq = 0;
      const subsetColors = new Set<ManaSymbol>();
      let bitCount = 0;
      for (let i = 0; i < groups.length; i++) {
        if (mask & (1 << i)) {
          bitCount++;
          subsetReq += groups[i].count;
          for (const col of groups[i].colors) subsetColors.add(col);
        }
      }
      const unionSrc = countUnionSources(subsetColors);
      if (unionSrc < subsetReq) return 0;
      const pSub = hypergeomAtLeast(drawPoolN, Math.min(drawPoolN, unionSrc), drawPoolSeen, subsetReq);
      if (pSub < minSubsetBound) minSubsetBound = pSub;
      const pBivar = exactBivariateJoint(unionSrc, subsetReq);
      if (pBivar < minBivarBound) minBivarBound = pBivar;
      if (bitCount === 1) singletonProbs.push(pSub);
    }
  } else {
    // Fallback for exotic cards with >8 distinct pip groups: singletons + full union
    let allReq = 0;
    const allColors = new Set<ManaSymbol>();
    for (const g of groups) {
      allReq += g.count;
      const gSet = new Set(g.colors);
      for (const col of g.colors) allColors.add(col);
      const src = countUnionSources(gSet);
      if (src < g.count) return 0;
      const p = hypergeomAtLeast(drawPoolN, Math.min(drawPoolN, src), drawPoolSeen, g.count);
      singletonProbs.push(p);
      if (p < minSubsetBound) minSubsetBound = p;
      const pBivar = exactBivariateJoint(src, g.count);
      if (pBivar < minBivarBound) minBivarBound = pBivar;
    }
    const fullSrc = countUnionSources(allColors);
    if (fullSrc < allReq) return 0;
    const pFull = hypergeomAtLeast(drawPoolN, Math.min(drawPoolN, fullSrc), drawPoolSeen, allReq);
    if (pFull < minSubsetBound) minSubsetBound = pFull;
    const pFullBivar = exactBivariateJoint(fullSrc, allReq);
    if (pFullBivar < minBivarBound) minBivarBound = pFullBivar;
  }

  if (groups.length === 1) {
    return Math.min(landProb, minBivarBound);
  }
  const independentProd = singletonProbs.reduce((acc, p) => acc * p, 1);
  // Adjust for positive correlation from shared dual/rainbow lands:
  // - 0% shared sources (disjoint basics) -> independent product bound
  // - 100% shared sources (all duals/rainbows) -> Hall subset union bound is exact!
  let totalUnion = 0;
  let sharedSources = 0;
  for (const entry of effectiveEntries) {
    let matchedGroups = 0;
    for (const g of groups) {
      if (g.colors.some((col) => entry.prodSet.has(col))) matchedGroups++;
    }
    if (matchedGroups >= 1) totalUnion += entry.qty;
    if (matchedGroups >= 2) sharedSources += entry.qty;
  }
  const sharedRatio = totalUnion > 0 ? Math.min(1, sharedSources / totalUnion) : 0;
  const blendedMultiColorProb =
    independentProd + sharedRatio * Math.max(0, minSubsetBound - independentProd);
  return Math.min(landProb, minBivarBound, blendedMultiColorProb);
}

export function recommendedSourcesForPips(pips: number, turn: number, deckSize: number): number {
  if (pips <= 0) return 0;
  // Frank Karsten 2022 exact tables ("How Many Sources Do You Need to Consistently Cast Your Spells? A 2022 Update")
  // for 60-card Constructed AND 99-card Commander (interpolated in between).
  const clampedTurn = Math.max(1, Math.min(6, Math.round(turn)));
  let base60: number;
  let base99: number;
  if (pips === 1) {
    base60 = [0, 14, 13, 12, 10, 9, 9][clampedTurn];
    base99 = [0, 19, 19, 18, 16, 15, 14][clampedTurn];
  } else if (pips === 2) {
    base60 = [0, 22, 20, 18, 16, 15, 13][clampedTurn];
    base99 = [0, 35, 33, 29, 26, 23, 22][clampedTurn];
  } else if (pips === 3) {
    base60 = [0, 26, 24, 23, 20, 19, 17][clampedTurn];
    base99 = [0, 41, 39, 37, 33, 30, 28][clampedTurn];
  } else {
    base60 = [0, 29, 27, 25, 23, 21, 20][clampedTurn];
    base99 = [0, 46, 44, 41, 38, 35, 33][clampedTurn];
  }
  const safeSize = Math.max(1, Math.round(Number(deckSize) || 60));
  if (safeSize <= 60) {
    return Math.max(1, Math.round(base60 * (safeSize / 60)));
  }
  if (safeSize >= 99) {
    return Math.max(1, Math.round(base99 * (safeSize / 99)));
  }
  const t = (safeSize - 60) / (99 - 60);
  return Math.max(1, Math.round(base60 + t * (base99 - base60)));
}

export function computeDeckPlayabilityReport(
  deck: DeckRecord,
  options: PlayabilityOptions = {}
): DeckPlayabilityReport {
  // In multiplayer Commander-family formats (Commander, Pauper Commander, Oathbreaker), even the starting player draws on Turn 1 (7 + T cards seen)
  const onTheDraw =
    options.onTheDraw ??
    (deck.format === 'Commander' || deck.format === 'Pauper Commander' || deck.format === 'Oathbreaker');
  const includeNonLandRamp = options.includeNonLandRamp ?? true;

  const main = deck.mainboard || [];
  const commanders: DeckCard[] = [
    ...(deck.commander ? [deck.commander] : []),
    ...(deck.partnerCommander ? [deck.partnerCommander] : []),
  ];
  const commanderSet = new Set(commanders.map((c) => normalizeCardName(c.name)));
  const allCards: DeckCard[] = [...commanders, ...main];

  const totalDeckCards = main.reduce((s, c) => s + safeQty(c), 0);
  const N = Math.max(totalDeckCards, 1);

  const deckColorSet = new Set(getDeckColorIdentity(deck));

  let totalLands = 0;
  let totalLandsInLibrary = 0;
  let totalNonLands = 0;
  let cmcSum = 0;
  let metaHydratedCount = 0;
  let nonBasicCount = 0;

  const curveMap = new Map<number, { creatures: number; nonCreatures: number }>();
  const curve4Map = new Map<number, { creature: number; instant: number; sorcery: number; other: number }>();
  const impactByExactCmc = new Map<number, number>();
  const impactCmcBucketMap = new Map<number, number>();
  for (let i = 0; i <= 7; i++) {
    curveMap.set(i, { creatures: 0, nonCreatures: 0 });
    curve4Map.set(i, { creature: 0, instant: 0, sorcery: 0, other: 0 });
    impactCmcBucketMap.set(i, 0);
  }

  const typeMap = new Map<string, number>();
  const pipCounts = { W: 0, U: 0, B: 0, R: 0, G: 0, C: 0 };

  let rampCount = 0;
  let drawCount = 0;
  let removalCount = 0;
  let counterCount = 0;
  let boardWipeCount = 0;
  let nonLandImpact = 0;
  let landImpact = 0;
  let maxSpellCmc = 0;

  for (const c of main) {
    if (isLandOrMdfcLand(c)) {
      totalLandsInLibrary += safeQty(c);
    }
  }

  for (const c of allCards) {
    const qty = safeQty(c);
    const isCmd = commanderSet.has(normalizeCardName(c.name)) && Boolean(c.isCommander || commanders.includes(c));
    const typeLabel = getPrimaryCardTypeLabel(c.typeLine);
    typeMap.set(typeLabel, (typeMap.get(typeLabel) || 0) + qty);

    if (!isBasicLandName(c.name)) {
      nonBasicCount++;
      if (typeof c.edhrecRank === 'number' && c.edhrecRank > 0) {
        metaHydratedCount++;
      }
    }

    const imp = estimateCardImpact(c, isCmd);
    const land = isLandOrMdfcLand(c);

    if (land) {
      totalLands += qty;
      landImpact += imp * qty;
      // MDFC spell//lands also contribute their front spell's pips & strategic roles (parity with deckBalance.ts)
      if (isModalDfcLandHeuristic(c)) {
        const mdfcPips = parseFrontFaceManaPips(c.manaCost, c.layout, c.oracleText, c.typeLine);
        for (const k of ['W', 'U', 'B', 'R', 'G', 'C'] as const) {
          pipCounts[k] += mdfcPips[k] * qty;
        }
        const mdfcRole = inferCardStrategicRole(c);
        if (mdfcRole === 'ramp') rampCount += qty;
        else if (mdfcRole === 'draw') drawCount += qty;
        else if (mdfcRole === 'removal') removalCount += qty;
        else if (mdfcRole === 'counter') counterCount += qty;
        else if (mdfcRole === 'wipe') boardWipeCount += qty;
      }
    } else {
      totalNonLands += qty;
      const cmc = getEffectiveCmc(c);
      if (cmc > maxSpellCmc) maxSpellCmc = cmc;
      cmcSum += cmc * qty;
      const bucket = Math.min(7, cmc);

      const entry = curveMap.get(bucket)!;
      if (typeLabel === 'Creature') entry.creatures += qty;
      else entry.nonCreatures += qty;

      const entry4 = curve4Map.get(bucket)!;
      if (typeLabel === 'Creature') entry4.creature += qty;
      else if (typeLabel === 'Istantanei') entry4.instant += qty;
      else if (typeLabel === 'Stregonerie') entry4.sorcery += qty;
      else entry4.other += qty;

      nonLandImpact += imp * qty;
      impactByExactCmc.set(cmc, (impactByExactCmc.get(cmc) || 0) + imp * qty);
      impactCmcBucketMap.set(bucket, (impactCmcBucketMap.get(bucket) || 0) + imp * qty);

      // For Split/Adventure/Omen/Aftermath cards, include both castable halves in the deck pip distribution pie
      // (Room cards unlock one door on entry, so keep their minimum door to match playability curve)
      const useBothHalvesForPipPie =
        Boolean(c.manaCost?.includes('//')) &&
        (c.layout === 'split' ||
          c.layout === 'adventure' ||
          c.layout === 'omen' ||
          c.layout === 'aftermath');
      const pips = useBothHalvesForPipPie
        ? parseColoredManaPips(c.manaCost, { ignorePhyrexian: true })
        : parseFrontFaceManaPips(c.manaCost, c.layout, c.oracleText, c.typeLine);
      const hasPips = Object.values(pips).some((v) => v > 0);
      if (hasPips) {
        for (const k of ['W', 'U', 'B', 'R', 'G', 'C'] as const) {
          pipCounts[k] += pips[k] * qty;
        }
      } else if (!c.manaCost && c.colors?.length) {
        // Only fall back to c.colors when manaCost is absent (so {0} spells like Rograkh don't add phantom pips!)
        for (const col of c.colors) {
          if (col === 'W' || col === 'U' || col === 'B' || col === 'R' || col === 'G' || col === 'C') {
            pipCounts[col] += qty;
          }
        }
      }

      const role = inferCardStrategicRole(c);
      if (role === 'ramp') rampCount += qty;
      else if (role === 'draw') drawCount += qty;
      else if (role === 'removal') removalCount += qty;
      else if (role === 'counter') counterCount += qty;
      else if (role === 'wipe') boardWipeCount += qty;
    }
  }

  const totalImpact = nonLandImpact + landImpact;
  const hasFullScryfallMeta = nonBasicCount === 0 || metaHydratedCount / nonBasicCount >= 0.7;

  const hasExplicitIdentity = Boolean(deck.commander || deck.partnerCommander || deck.colorIdentity?.length);
  const { sources: landSources, nonLandProducers, cardProducedMap } = estimateManaColorSources(
    main,
    includeNonLandRamp,
    deckColorSet,
    hasExplicitIdentity
  );
  // Exclude non-mana utility lands (Maze of Ith, Dark Depths, Glacial Chasm, etc.) from screw/flood mana-land math
  let manaProducingLandsInLibrary = 0;
  for (const c of main) {
    if (isLandOrMdfcLand(c) && cardProducedMap.has(c)) {
      manaProducingLandsInLibrary += safeQty(c);
    }
  }
  const effectiveManaSources = Math.round((manaProducingLandsInLibrary + (includeNonLandRamp ? nonLandProducers : 0)) * 10) / 10;

  const avgCmc = totalNonLands > 0 ? cmcSum / totalNonLands : 0;
  const avgCmcWithLands = allCards.length > 0 ? cmcSum / Math.max(1, totalLands + totalNonLands) : 0;
  const commanderCmc = commanders.reduce((m, c) => Math.max(m, getEffectiveCmc(c)), 0);

  const baseHand = onTheDraw ? 7 : 6;
  const Klands = Math.min(N, manaProducingLandsInLibrary);
  const prob3LandsByT3 = totalDeckCards > 0 ? hypergeomAtLeast(N, Klands, Math.min(N, baseHand + 3), 3) * 100 : 0;
  const prob4LandsByT4 = totalDeckCards > 0 ? hypergeomAtLeast(N, Klands, Math.min(N, baseHand + 4), 4) * 100 : 0;
  const probFloodOpening = totalDeckCards > 0 ? hypergeomAtLeast(N, Klands, Math.min(N, 7), 5) * 100 : 0;
  const probScrewOpening =
    totalDeckCards > 0
      ? (hypergeomExact(N, Klands, Math.min(N, 7), 0) +
          hypergeomExact(N, Klands, Math.min(N, 7), 1)) *
        100
      : 0;
  const probKeepableOpening =
    totalDeckCards > 0
      ? (hypergeomExact(N, Klands, Math.min(N, 7), 2) +
          hypergeomExact(N, Klands, Math.min(N, 7), 3) +
          hypergeomExact(N, Klands, Math.min(N, 7), 4)) *
        100
      : 0;
  const pKeep1 = probKeepableOpening / 100;
  const probKeepableWithFreeMulligan =
    totalDeckCards > 0 ? (1 - (1 - pKeep1) * (1 - pKeep1)) * 100 : 0;

  // Tipping Point (exact edhpowerlevel.com: first CMC where cumulative non-land impact > 65%)
  let cumImp = 0;
  let tippingPointCmc = Math.max(1, Math.round(avgCmc));
  if (nonLandImpact > 0) {
    for (let i = 0; i <= Math.max(7, maxSpellCmc); i++) {
      cumImp += impactByExactCmc.get(i) || 0;
      if (cumImp > nonLandImpact * 0.65) {
        tippingPointCmc = i;
        break;
      }
    }
  }

  // Per-card Playability Table (includes commanders + mainboard, matching edhpowerlevel.com)
  const cardRows: CardPlayabilityRow[] = [];
  const scatterPoints: DeckPlayabilityReport['scatterPoints'] = [];
  let probSum = 0;
  let probWeight = 0;

  // Aggregate duplicate-printing rows in mainboard by card name so draw probabilities & playability rows are accurate
  const aggregatedMainMap = new Map<string, DeckCard>();
  for (const c of main) {
    const key = normalizeCardName(c.name);
    const qty = safeQty(c);
    const existing = aggregatedMainMap.get(key);
    if (!existing) {
      aggregatedMainMap.set(key, { ...c, qty });
    } else {
      existing.qty = safeQty(existing) + qty;
      if (!existing.manaCost && c.manaCost) existing.manaCost = c.manaCost;
      if (!existing.oracleText && c.oracleText) existing.oracleText = c.oracleText;
      if (!existing.typeLine && c.typeLine) existing.typeLine = c.typeLine;
      if (!existing.layout && c.layout) existing.layout = c.layout;
    }
  }

  const evalCards: Array<{ card: DeckCard; isCmd: boolean }> = [
    ...commanders.map((card) => ({ card, isCmd: true })),
    ...Array.from(aggregatedMainMap.values()).map((card) => ({ card, isCmd: false })),
  ];

  const producerMeta = Array.from(cardProducedMap.entries()).map(([prodCard, prodSet]) => ({
    card: prodCard,
    normName: normalizeCardName(prodCard.name),
    isLand: isLandOrMdfcLand(prodCard),
    isOdysseyFilterLand:
      isLandOrMdfcLand(prodCard) && ODYSSEY_FILTER_LANDS.has(normalizeCardName(prodCard.name)),
    cmc: getEffectiveCmc(prodCard),
    qty: safeQty(prodCard),
    prodSet,
  }));

  for (const { card: c, isCmd } of evalCards) {
    const rowQty = safeQty(c);
    const rowNorm = normalizeCardName(c.name);
    const land = isLandOrMdfcLand(c);
    const cmc = getEffectiveCmc(c);
    const primaryCost = getPrimarySpellManaCost(c);
    const pips = parseFrontFaceManaPips(c.manaCost, c.layout, c.oracleText, c.typeLine);
    const { strictPips, hybridGroups, twobridPips, twobridCount, requiredLandsCmcReduction } =
      parseCastabilityRequirements(primaryCost);
    const baseManaNeeded = Math.max(0, cmc - requiredLandsCmcReduction);
    // For Twobrid ({2/W}), discount the expected turn target when the deck has reliable sources (>= 4) for those colors
    let reliableTwobridDiscount = 0;
    if (twobridCount > 0) {
      for (const col of ['W', 'U', 'B', 'R', 'G', 'C'] as const) {
        if (twobridPips[col] > 0 && landSources[col] >= 4) {
          reliableTwobridDiscount += twobridPips[col];
        }
      }
    }
    const baseTurnFromMana =
      requiredLandsCmcReduction > 0 && baseManaNeeded > 0
        ? baseManaNeeded
        : Math.max(1, cmc - reliableTwobridDiscount);
    // X-spells (e.g. Torment of Hailfire {X}{B}{B}, Walking Ballista {X}{X}) are rarely cast for X=0:
    // bump BOTH turnTarget and effectiveManaNeeded so Walking Ballista never shows 100% in a 0-land deck
    // and Torment of Hailfire evaluates 4 mana by Turn 4 instead of 2 mana by Turn 4!
    const hasXPip = /\{X\}/i.test(primaryCost);
    const xTurnBump = hasXPip && baseTurnFromMana <= 2 ? 2 : 0;
    const effectiveManaNeeded =
      hasXPip && baseManaNeeded === 0
        ? 2
        : baseManaNeeded + xTurnBump;
    const turnTarget = Math.max(1, baseTurnFromMana + xTurnBump);
    const cardsSeen = Math.min(N, baseHand + turnTarget);
    const imp = estimateCardImpact(c, isCmd);

    let combined = 100;
    const colorSourcesReal = {
      W: Math.round(landSources.W),
      U: Math.round(landSources.U),
      B: Math.round(landSources.B),
      R: Math.round(landSources.R),
      G: Math.round(landSources.G),
    };
    // Recommend colored sources using strict pips AND hybrid pip requirements (so hybrid cards like Boros Reckoner never show real/0)
    const formatRule = getFormatRule(deck.format);
    const karstenDeckSize = Math.max(
      formatRule.requiresCommander ? Math.max(1, formatRule.minMain - commanders.length) : formatRule.minMain,
      N
    );
    const hybridCountByColor: Record<ManaColor, number> = { W: 0, U: 0, B: 0, R: 0, G: 0 };
    for (const hg of hybridGroups.values()) {
      if (hg.c1 !== 'C') hybridCountByColor[hg.c1] += hg.count;
      if (hg.c2 !== 'C') hybridCountByColor[hg.c2] += hg.count;
    }
    const recPipsFor = (col: ManaColor): number => {
      if (strictPips[col] > 0) return Math.ceil(strictPips[col] + hybridCountByColor[col] * 0.5);
      if (hybridCountByColor[col] > 0) return Math.max(1, Math.ceil(hybridCountByColor[col] * 0.5));
      return 0;
    };
    const colorSourcesRec = {
      W: recommendedSourcesForPips(recPipsFor('W'), turnTarget, karstenDeckSize),
      U: recommendedSourcesForPips(recPipsFor('U'), turnTarget, karstenDeckSize),
      B: recommendedSourcesForPips(recPipsFor('B'), turnTarget, karstenDeckSize),
      R: recommendedSourcesForPips(recPipsFor('R'), turnTarget, karstenDeckSize),
      G: recommendedSourcesForPips(recPipsFor('G'), turnTarget, karstenDeckSize),
    };

    if (!land) {
      if (
        effectiveManaNeeded === 0 &&
        ((getEdhplOverride(c.name)?.cmc === 0) ||
          (hybridGroups.size === 0 && Object.values(strictPips).every((v) => v === 0)))
      ) {
        combined = 100;
      } else {
        // Exclude non-land producers that cost >= turnTarget, dependent filter/gated lands on Turn 1, AND 1 copy of this card itself!
        // Separate bootstrap (lands + 0-CMC fast mana), tier-1 (1-CMC ramp & filter lands), tier-2 (2-CMC rocks), and tier-3+ (3+-CMC rocks).
        let eligibleBootstrapLands = 0;
        let eligibleOdysseyFilterLands = 0;
        let eligibleZeroCmcNonLand = 0;
        let eligibleTier1NonLand = 0;
        let eligibleTier2NonLand = 0;
        let eligibleTier3PlusNonLand = 0;
        const eligibleColorSources = { W: 0, U: 0, B: 0, R: 0, G: 0, C: 0 };
        const eligibleEntries: Array<{ qty: number; prodSet: Set<ManaSymbol> }> = [];
        let selfExcluded = false;
        for (const pm of producerMeta) {
          if (!pm.isLand && pm.cmc >= turnTarget) continue;
          if (pm.isOdysseyFilterLand && turnTarget <= 1) continue;
          let availQty = pm.qty;
          if (!isCmd && !selfExcluded && pm.normName === rowNorm) {
            availQty = Math.max(0, pm.qty - 1);
            selfExcluded = true;
          }
          if (availQty <= 0) continue;
          if (pm.isLand) {
            if (pm.isOdysseyFilterLand) eligibleOdysseyFilterLands += availQty;
            else eligibleBootstrapLands += availQty;
          } else if (pm.cmc === 0) {
            eligibleZeroCmcNonLand += availQty;
          } else if (pm.cmc === 1) {
            eligibleTier1NonLand += availQty;
          } else if (pm.cmc === 2) {
            eligibleTier2NonLand += availQty;
          } else {
            eligibleTier3PlusNonLand += availQty;
          }
          eligibleEntries.push({ qty: availQty, prodSet: pm.prodSet });
          for (const col of pm.prodSet) {
            eligibleColorSources[col] += availQty;
          }
        }

        // Conditional probability given we drew card c: remaining library has N-1 cards and cardsSeen-1 other cards
        const drawPoolN = !isCmd && N > 1 ? N - 1 : N;
        const drawPoolSeen = !isCmd && cardsSeen > 1 ? cardsSeen - 1 : cardsSeen;

        const zeroManaSources = Math.min(
          drawPoolN,
          Math.max(0, Math.round(eligibleBootstrapLands + (includeNonLandRamp ? eligibleZeroCmcNonLand : 0)))
        );
        const usableDependentTier1 =
          zeroManaSources > 0
            ? Math.min(
                Math.max(0, drawPoolN - zeroManaSources),
                Math.max(
                  0,
                  Math.round(eligibleOdysseyFilterLands + (includeNonLandRamp ? eligibleTier1NonLand : 0))
                )
              )
            : 0;
        const usableDependentTier2 =
          zeroManaSources > 0
            ? Math.min(
                Math.max(0, drawPoolN - zeroManaSources - usableDependentTier1),
                Math.max(0, Math.round(includeNonLandRamp ? eligibleTier2NonLand : 0))
              )
            : 0;
        const usableDependentTier3Plus =
          zeroManaSources > 0
            ? Math.min(
                Math.max(0, drawPoolN - zeroManaSources - usableDependentTier1 - usableDependentTier2),
                Math.max(0, Math.round(includeNonLandRamp ? eligibleTier3PlusNonLand : 0))
              )
            : 0;

        let rawProb = evaluateManaAndPipProbability({
          manaNeeded: effectiveManaNeeded,
          strictPips,
          hybridGroups,
          drawPoolN,
          drawPoolSeen,
          zeroManaSources,
          usableDependentTier1,
          usableDependentTier2,
          usableDependentTier3Plus,
          eligibleEntries,
        });

        // For Twobrid spells ({2/W}), also evaluate discounted colored paths and take the best feasible cast path!
        if (twobridCount > 0) {
          // Path A: Pay ALL twobrid pips with colored mana (maximum CMC discount)
          const fullColoredStrict: Record<ManaSymbol, number> = { ...strictPips };
          for (const col of ['W', 'U', 'B', 'R', 'G', 'C'] as const) {
            fullColoredStrict[col] += twobridPips[col];
          }
          const fullColoredProb = evaluateManaAndPipProbability({
            manaNeeded: Math.max(0, effectiveManaNeeded - twobridCount),
            strictPips: fullColoredStrict,
            hybridGroups,
            drawPoolN,
            drawPoolSeen,
            zeroManaSources,
            usableDependentTier1,
            usableDependentTier2,
            usableDependentTier3Plus,
            eligibleEntries,
          });
          if (fullColoredProb > rawProb) rawProb = fullColoredProb;

          // Path B: Pay ONLY twobrid pips whose color exists in this deck's eligible sources, paying {2} for off-color pips
          const availStrict: Record<ManaSymbol, number> = { ...strictPips };
          let availDiscount = 0;
          for (const col of ['W', 'U', 'B', 'R', 'G', 'C'] as const) {
            if (twobridPips[col] > 0 && eligibleColorSources[col] > 0) {
              availStrict[col] += twobridPips[col];
              availDiscount += twobridPips[col];
            }
          }
          if (availDiscount > 0 && availDiscount < twobridCount) {
            const partialColoredProb = evaluateManaAndPipProbability({
              manaNeeded: Math.max(0, effectiveManaNeeded - availDiscount),
              strictPips: availStrict,
              hybridGroups,
              drawPoolN,
              drawPoolSeen,
              zeroManaSources,
              usableDependentTier1,
              usableDependentTier2,
              usableDependentTier3Plus,
              eligibleEntries,
            });
            if (partialColoredProb > rawProb) rawProb = partialColoredProb;
          }
        }

        combined = Math.round(Math.max(0, Math.min(1, rawProb)) * 1000) / 10;
      }

      probSum += combined * rowQty;
      probWeight += rowQty;

      scatterPoints.push({
        x: Math.min(10, cmc),
        y: imp,
        label: c.name,
        color: combined >= 78 ? '#34d399' : combined >= 58 ? '#fbbf24' : '#f43f5e',
      });
    }

    const probDrawByTurn = isCmd
      ? 100
      : Math.round(hypergeomAtLeast(N, rowQty, Math.min(N, baseHand + turnTarget), 1) * 1000) / 10;
    const status: CardPlayabilityRow['status'] =
      combined >= 78 ? 'ottima' : combined >= 58 ? 'buona' : 'rischiosa';

    cardRows.push({
      id: `${isCmd ? 'cmd' : 'm'}_${c.id || c.name}`,
      name: c.name,
      qty: rowQty,
      cmc,
      manaCost: c.manaCost || '',
      isLand: land,
      isCommander: isCmd,
      pips,
      turnToCast: turnTarget,
      impact: imp,
      probOnCurve: combined,
      probDrawByTurn,
      colorSourcesReal,
      colorSourcesRec,
      status,
    });
  }

  const avgOnCurveProb = probWeight > 0 ? Math.round((probSum / probWeight) * 10) / 10 : 0;

  // Exact EDHPowerLevel derived metrics: Efficiency -> Score -> Power Level
  const gCurve = (avgCmc + tippingPointCmc) / 2;
  const effRatioRaw = (EDHPL_CMC_CEILING - gCurve) / (EDHPL_CMC_CEILING - EDHPL_CMC_FLOOR);
  const effRatioClamped = Math.max(0, Math.min(1, effRatioRaw));
  const efficiencyScore =
    totalNonLands === 0
      ? 0
      : Math.round(Math.max(0, Math.min(10, effRatioRaw * 10)) * 100) / 100;
  const efficiencyMultiplier =
    totalNonLands === 0
      ? 1
      : Math.round(
          (EDHPL_EFFICIENCY_MIN + (EDHPL_EFFICIENCY_MAX - EDHPL_EFFICIENCY_MIN) * effRatioClamped) *
            1000
        ) / 1000;

  // Scale non-100-card formats (60-card Constructed/Brawl/Oathbreaker) to 100-card impact equivalence
  // so EDHPL_POWER_CURVE doesn't underestimate 60-card decks by ~40%
  const deckFormatRule = getFormatRule(deck.format);
  const playedCardTotal = totalLands + totalNonLands;
  const impactScaleFactor =
    deckFormatRule.minMain < 100 && playedCardTotal >= 40 && playedCardTotal < 85
      ? 100 / playedCardTotal
      : 1;
  const edhScore = Math.max(0, Math.round(totalImpact * impactScaleFactor * efficiencyMultiplier));
  const powerScore =
    Math.round(Math.max(0, Math.min(10, scoreOnCurve(edhScore, EDHPL_POWER_CURVE, 1))) * 100) / 100;
  const powerLabel =
    powerScore >= 9
      ? 'Competitivo / cEDH'
      : powerScore >= 7.7
      ? 'Ottimizzato / High Power'
      : powerScore >= 6.7
      ? 'Upgraded / Forte'
      : powerScore >= 4.7
      ? 'Core / Precon Moderno'
      : 'Casual / Tematico';

  // Custom Groups draw probabilities (including empty defined groups + single-draw share + unassigned count!)
  const groupCounts = new Map<string, number>();
  for (const g of deck.customGroups || []) {
    groupCounts.set(g.name, 0);
  }
  let unassignedCustomCount = 0;
  for (const c of main) {
    const qty = safeQty(c);
    const groups = getCardCustomGroups(c);
    if (groups.length === 0) {
      unassignedCustomCount += qty;
    } else {
      for (const g of groups) {
        groupCounts.set(g, (groupCounts.get(g) || 0) + qty);
      }
    }
  }
  const colorByGroup = new Map((deck.customGroups || []).map((g) => [g.name, g.color || '#818cf8']));
  const customGroupProbs: CustomGroupProbRow[] = Array.from(groupCounts.entries())
    .map(([groupName, count]) => ({
      groupName,
      color: colorByGroup.get(groupName) || '#818cf8',
      count,
      singleDrawPct: Math.round((count / N) * 1000) / 10,
      probOpening7: Math.round(hypergeomAtLeast(N, count, Math.min(N, 7), 1) * 1000) / 10,
      probTurn3: Math.round(hypergeomAtLeast(N, count, Math.min(N, baseHand + 3), 1) * 1000) / 10,
      probTurn5: Math.round(hypergeomAtLeast(N, count, Math.min(N, baseHand + 5), 1) * 1000) / 10,
      probTurn8: Math.round(hypergeomAtLeast(N, count, Math.min(N, baseHand + 8), 1) * 1000) / 10,
    }))
    .sort((a, b) => b.count - a.count);

  // % of Mana Symbols vs % of Producers (normalized across active colors so off-color rainbow entries never distort ratios!)
  const activeColors = (['W', 'U', 'B', 'R', 'G'] as const).filter((k) => pipCounts[k] > 0);
  const totalColoredPips = Math.max(1, activeColors.reduce((s, k) => s + pipCounts[k], 0));
  const totalColoredSources = Math.max(
    1,
    activeColors.reduce((s, k) => s + landSources[k], 0)
  );
  const pipVsSourcePct = activeColors
    .map((k) => {
      const pipPct = (pipCounts[k] / totalColoredPips) * 100;
      const sourcePct = (landSources[k] / totalColoredSources) * 100;
      return {
        colorKey: k,
        pipPct,
        sourcePct,
        pipCount: Math.round(pipCounts[k] * 10) / 10,
        sourceCount: Math.round(landSources[k]),
        lowProducers: pipPct - sourcePct > 3,
      };
    });

  const topImpactCards = cardRows
    .filter((r) => !r.isLand)
    .slice()
    .sort((a, b) => b.impact - a.impact)
    .slice(0, 5)
    .map((r) => ({ name: r.name, impact: r.impact, cmc: r.cmc }));

  const worstPlayabilityCards = cardRows
    .filter((r) => !r.isLand)
    .slice()
    .sort((a, b) => a.probOnCurve - b.probOnCurve)
    .slice(0, 4)
    .map((r) => ({ name: r.name, probOnCurve: r.probOnCurve, cmc: r.cmc }));

  return {
    totalDeckCards,
    totalLands,
    totalLandsInLibrary,
    manaProducingLandsInLibrary,
    nonLandManaProducers: nonLandProducers,
    effectiveManaSources,
    totalNonLands,
    avgCmc: Math.round(avgCmc * 100) / 100,
    avgCmcWithLands: Math.round(avgCmcWithLands * 100) / 100,
    commanderCmc,
    hasFullScryfallMeta,
    curveBuckets: Array.from(curveMap.entries()).map(([cmc, v]) => ({
      label: cmc === 7 ? '7+' : String(cmc),
      creatures: v.creatures,
      nonCreatures: v.nonCreatures,
      total: v.creatures + v.nonCreatures,
    })),
    curveBy4Types: Array.from(curve4Map.entries()).map(([cmc, v]) => ({
      label: cmc === 7 ? '7+' : String(cmc),
      ...v,
    })),
    typeBreakdown: Array.from(typeMap.entries())
      .map(([label, count]) => ({ label, count }))
      .sort((a, b) => b.count - a.count),
    pipCounts,
    landSources,
    pipVsSourcePct,
    prob3LandsByT3: Math.round(prob3LandsByT3 * 10) / 10,
    prob4LandsByT4: Math.round(prob4LandsByT4 * 10) / 10,
    probFloodOpening: Math.round(probFloodOpening * 10) / 10,
    probScrewOpening: Math.round(probScrewOpening * 10) / 10,
    probKeepableOpening: Math.round(probKeepableOpening * 10) / 10,
    probKeepableWithFreeMulligan: Math.round(probKeepableWithFreeMulligan * 10) / 10,
    powerScore,
    powerLabel,
    tippingPointCmc,
    efficiencyScore,
    efficiencyMultiplier,
    totalImpact: Math.round(totalImpact * 10) / 10,
    nonLandImpact: Math.round(nonLandImpact * 10) / 10,
    edhScore,
    avgOnCurveProb,
    impactByCmc: Array.from(impactCmcBucketMap.entries()).map(([cmc, imp]) => ({
      label: cmc === 7 ? '7+' : String(cmc),
      impact: Math.round(imp * 10) / 10,
      isTipping: cmc === Math.min(7, tippingPointCmc),
    })),
    scatterPoints,
    topImpactCards,
    worstPlayabilityCards,
    rampCount,
    drawCount,
    removalCount,
    counterCount,
    boardWipeCount,
    cardRows: cardRows.sort((a, b) => a.probOnCurve - b.probOnCurve),
    customGroupProbs,
    unassignedCustomCount,
  };
}

// ============================================================
// Official WotC Commander Bracket Analyzer (Updated Dec 14, 2026 Overhaul!)
// ============================================================

export type GameChangerCategory =
  | 'permanent_fast_mana'
  | 'tutors'
  | 'disruption'
  | 'resource_advantage'
  | 'combo_pieces';

export const GAME_CHANGER_CATEGORY_LABELS: Record<GameChangerCategory, string> = {
  permanent_fast_mana: 'Permanent Fast Mana',
  tutors: 'Tutors',
  disruption: 'Disruption',
  resource_advantage: 'Resource Advantage',
  combo_pieces: 'Combo Pieces',
};

/**
 * Load-bearing Dec 14, 2026 Permanent Fast Mana Game Changers (12 cards).
 * Bracket 1–3 (Clash): 0 allowed. Bracket 4 (High-Power): max 3. Bracket 5 (Unlimited): unlimited.
 * Note: Sol Ring is explicitly exempt.
 */
export const PERMANENT_FAST_MANA_GC_LIST = [
  'Ancient Tomb',
  'Chrome Mox',
  "Gaea's Cradle",
  'Gemstone Caverns',
  'Grim Monolith',
  "Lion's Eye Diamond",
  'Mana Vault',
  "Mishra's Workshop",
  'Mox Amber',
  'Mox Diamond',
  'Mox Opal',
  "Serra's Sanctum",
] as const;

export const PERMANENT_FAST_MANA_GC = new Set(
  PERMANENT_FAST_MANA_GC_LIST.map(normalizeCardName)
);

export const COMMANDER_BRACKET_META: Record<
  1 | 2 | 3 | 4 | 5,
  { name: string; title: string; subtitle: string; pace: string; accentColor: string }
> = {
  1: {
    name: 'Exhibition',
    title: 'Bracket 1 — Exhibition',
    subtitle: 'Tematico, ultra-casual, focus sull’espressione creativa (0 GC, 0 combo 2 carte)',
    pace: '9+ turni',
    accentColor: '#38bdf8',
  },
  2: {
    name: 'Battlecruiser',
    title: 'Bracket 2 — Battlecruiser',
    subtitle: 'Commander classico incentrato sul board (0 GC, 0 Fast Mana GC, 0 combo 2 carte)',
    pace: '~8 turni',
    accentColor: '#4ade80',
  },
  3: {
    name: 'Clash',
    title: 'Bracket 3 — Clash',
    subtitle: 'Sinergico e reattivo (max 3 GC, 0 Permanent Fast Mana GC, 0 combo 2 carte, 0 MLD)',
    pace: '~7 turni',
    accentColor: '#fbbf24',
  },
  4: {
    name: 'High-Power',
    title: 'Bracket 4 — High-Power',
    subtitle: 'Alta potenza controllata (max 6 GC, max 3 Permanent Fast Mana GC, combo 2 carte OK, 0 MLD)',
    pace: '~5 turni',
    accentColor: '#f97316',
  },
  5: {
    name: 'Unlimited',
    title: 'Bracket 5 — Unlimited',
    subtitle: 'Nessun limite (GC, Permanent Fast Mana, MLD, combo e cEDH tutti consentiti)',
    pace: 'Qualsiasi turno',
    accentColor: '#f43f5e',
  },
};

/** Official Dec 14, 2026 Game Changer & Permanent Fast Mana limits per Commander Bracket */
export function getBracketGameChangerLimits(bracket: number): { maxTotal: number; maxFastMana: number } {
  const b = Math.max(1, Math.min(5, Math.round(Number(bracket) || 3)));
  if (b <= 2) return { maxTotal: 0, maxFastMana: 0 };
  if (b === 3) return { maxTotal: 3, maxFastMana: 0 };
  if (b === 4) return { maxTotal: 6, maxFastMana: 3 };
  return { maxTotal: Infinity, maxFastMana: Infinity };
}

/** Authoritative Dec 14, 2026 MTG Commander Brackets & 2026 B&R prompt rules (synced across Worker + BYOK clients) */
export const MTG_2026_BRACKET_PROMPT_RULES = `OFFICIAL WOTC COMMANDER BRACKETS & 2026 RULES (Dec 14, 2026 overhaul):
- Bracket 1 (Exhibition): 0 Game Changers, 0 Permanent Fast Mana GC, 0 two-card combos, 0 Mass Land Denial (MLD), 0 extra-turn chains.
- Bracket 2 (Battlecruiser): 0 Game Changers, 0 Permanent Fast Mana GC, 0 two-card combos, 0 MLD, 0 extra-turn chains.
- Bracket 3 (Clash): MAX 3 Game Changers total, STRICTLY 0 Permanent Fast Mana Game Changers, 0 two-card combos (3+ card combos OK), 0 MLD, 0 extra-turn chains.
- Bracket 4 (High-Power): MAX 6 Game Changers total, MAX 3 Permanent Fast Mana Game Changers, two-card combos allowed, 0 MLD.
- Bracket 5 (Unlimited / cEDH): Unlimited Game Changers, unlimited Permanent Fast Mana GC, MLD and cEDH combos allowed.
- The 12 Permanent Fast Mana Game Changers (0 allowed in B1-B3, max 3 in B4; Sol Ring is exempt): Ancient Tomb, Chrome Mox, Gaea's Cradle, Gemstone Caverns, Grim Monolith, Lion's Eye Diamond, Mana Vault, Mishra's Workshop, Mox Amber, Mox Diamond, Mox Opal, Serra's Sanctum.
- 2026 Commander Unbans: Biorhythm and Lutri, the Spellchaser (unbanned Feb 9, 2026; Lutri legal in the 99 / Command Zone, still banned as Companion); Griselbrand and Sylvan Primordial (unbanned Dec 14, 2026 as Game Changers).
- Edge of Eternities CR 903.3 (July 2025): Legendary Vehicles & Spacecraft with printed power/toughness are legal commanders.`;

/** Complete 59 official Game Changers (verified live on Scryfall `is:gamechanger` post-Dec 14, 2026) */
export const OFFICIAL_GAME_CHANGERS_BY_CATEGORY: Record<GameChangerCategory, readonly string[]> = {
  permanent_fast_mana: PERMANENT_FAST_MANA_GC_LIST,
  tutors: [
    'Crop Rotation',
    'Demonic Consultation',
    'Demonic Tutor',
    'Enlightened Tutor',
    'Entomb',
    'Gamble',
    'Gifts Ungiven',
    'Imperial Seal',
    'Intuition',
    'Mystical Tutor',
    'Natural Order',
    'Survival of the Fittest',
    'Tainted Pact',
    'Vampiric Tutor',
    'Worldly Tutor',
  ],
  disruption: [
    'Aura Shards',
    'Braids, Cabal Minion',
    'Cyclonic Rift',
    'Drannith Magistrate',
    'Farewell',
    'Fierce Guardianship',
    'Force of Will',
    'Glacial Chasm',
    'Grand Arbiter Augustin IV',
    'Humility',
    'Narset, Parter of Veils',
    'Notion Thief',
    'Opposition Agent',
    'Orcish Bowmasters',
    "Teferi's Protection",
    "Tergrid, God of Fright // Tergrid's Lantern",
    'The Tabernacle at Pendrell Vale',
  ],
  resource_advantage: [
    "Bolas's Citadel",
    'Field of the Dead',
    'Griselbrand',
    "Jeska's Will",
    'Mana Drain',
    'Necropotence',
    'Rhystic Study',
    'Seedborn Muse',
    'Smothering Tithe',
    'Sylvan Primordial',
    'The One Ring',
  ],
  combo_pieces: [
    'Ad Nauseam',
    'Displacer Kitten',
    "Thassa's Oracle",
    'Underworld Breach',
  ],
};

export const FALLBACK_GAME_CHANGERS_OFFICIAL_COUNT = Object.values(
  OFFICIAL_GAME_CHANGERS_BY_CATEGORY
).reduce((acc, arr) => acc + arr.length, 0);

const GC_CATEGORY_MAP = new Map<string, GameChangerCategory>();
const FALLBACK_GAME_CHANGERS = new Set<string>();
for (const [cat, list] of Object.entries(OFFICIAL_GAME_CHANGERS_BY_CATEGORY) as Array<
  [GameChangerCategory, readonly string[]]
>) {
  for (const name of list) {
    const norm = normalizeCardName(name);
    FALLBACK_GAME_CHANGERS.add(norm);
    GC_CATEGORY_MAP.set(norm, cat);
    if (norm.includes('//')) {
      const front = norm.split('//')[0].trim();
      FALLBACK_GAME_CHANGERS.add(front);
      GC_CATEGORY_MAP.set(front, cat);
    }
  }
}

export function getGameChangerCategory(name: string, layout?: string): GameChangerCategory | null {
  const norm = normalizeCardName(name);
  const direct = GC_CATEGORY_MAP.get(norm);
  if (direct) return direct;
  const front = getFrontFaceLookupKey(name, layout);
  return GC_CATEGORY_MAP.get(front) || null;
}

export function isPermanentFastManaGameChanger(name: string, layout?: string): boolean {
  const norm = normalizeCardName(name);
  if (PERMANENT_FAST_MANA_GC.has(norm)) return true;
  const front = getFrontFaceLookupKey(name, layout);
  return PERMANENT_FAST_MANA_GC.has(front);
}

export const MASS_LAND_DENIAL = new Set(
  [
    'armageddon', 'ravages of war', 'catastrophe', 'jokulhaups', 'obliterate', 'decree of annihilation',
    'ruination', 'blood moon', 'magus of the moon', 'back to basics', 'winter orb', 'static orb',
    'stasis', 'sunder', 'wake of destruction', 'boil', 'boiling seas', 'choke', 'global ruin',
    'impending disaster', 'devastation', 'epicenter', 'fall of the thran', 'keldon firebombers',
    'tectonic break', 'thoughts of ruin', 'worldfire', 'cataclysm',
    'contamination', 'hall of gemstone', 'harbinger of the seas', 'price of glory',
    'vorinclex, voice of hunger', 'boom // bust', 'desolation angel', 'death cloud', 'pox',
    'winter moon', 'hokori, dust drinker', 'rising waters', 'mana breach', 'overburden', 'ward of bones',
    'sway of the stars', 'storm cauldron', "urza's sylex", 'wildfire', 'burning of xinye',
    'destructive force', 'tsunami', 'flashfires', 'acid rain', 'apocalypse', 'worldslayer',
    'worldpurge', 'soulscour', 'restore balance',
    "razia's purification", 'magus of the balance', 'natural balance', 'dimensional breach',
    'land equilibrium', 'quicksilver fountain', 'gilt-leaf archdruid',
    'bearer of the heavens', 'ritual of subdual', 'naked singularity', 'reality twist',
  ].map(normalizeCardName)
);

export function isMassLandDenialCard(name: string, layout?: string): boolean {
  const norm = normalizeCardName(name);
  if (MASS_LAND_DENIAL.has(norm)) return true;
  const front = getFrontFaceLookupKey(name, layout);
  return MASS_LAND_DENIAL.has(front);
}

const EXTRA_TURNS = new Set(
  [
    'time warp', 'temporal manipulation', 'capture of jingzhou', 'nexus of fate', 'expropriate',
    'time stretch', 'temporal mastery', 'walk the aeons', 'beacon of tomorrows', "alrund's epiphany",
    "karn's temporal sundering", 'part the waterveil', 'savor the moment', 'temporal trespass',
    'time sieve', 'medomai the ageless', 'ichormoon gauntlet',
    'sage of hours', 'final fortune', 'last chance', "warrior's oath", 'notorious throng',
    'stitch in time', 'plea for power', 'timesifter', "ugin's nexus", 'lighthouse chronologist',
    'magosi, the waterveil', 'gonti\'s aether heart', 'second chance', 'seedtime',
  ].map(normalizeCardName)
);

const FAST_TUTORS = new Set(
  [
    'demonic tutor', 'vampiric tutor', 'imperial seal', 'mystical tutor', 'enlightened tutor',
    'worldly tutor', 'gamble', 'diabolic intent', 'grim tutor', "eladamri's call", 'chord of calling',
    'finale of devastation', "green sun's zenith", 'natural order', 'entomb', 'intuition',
    'fabricate', 'whir of invention', 'wishclaw talisman', 'beseech the mirror', 'idyllic tutor',
    'academy rector', 'arena rector', 'spellseeker', 'tribute mage', 'trinket mage', 'trophy mage',
    'imperial recruiter', 'recruiter of the guard', 'ranger-captain of eos', 'survival of the fittest',
    'fauna shaman', 'birthing pod', 'eldritch evolution', 'neoform', 'summoner\'s pact', 'tooth and nail',
    'defense of the heart', 'protean hulk', 'buried alive', 'unmarked grave', 'demonic consultation',
    'tainted pact', 'lim-dul\'s vault', 'personal tutor', 'merchant scroll', 'solve the equation',
    'mystical teachings', 'cruel tutor', 'diabolic tutor', 'sidisi, undead vizier', 'razaketh, the foulblooded',
    'vile entomber', 'oswald fiddlebender', 'transmute artifact', 'reshape', 'kuldotha forgemaster',
  ].map(normalizeCardName)
);

const FAST_MANA_AND_FREE_SPELLS = new Set(
  [
    'sol ring', 'mana vault', 'grim monolith', 'chrome mox', 'mox diamond', 'mox opal', 'mox amber',
    "lion's eye diamond", 'lotus petal', 'ancient tomb', "gaea's cradle", "serra's sanctum",
    'city of traitors', 'gemstone caverns', 'dark ritual', 'cabal ritual', 'culling the weak',
    "jeska's will", 'rite of flame', 'simian spirit guide', 'elvish spirit guide',
    'force of will', 'force of negation', 'fierce guardianship', 'deflecting swat', 'deadly rollick',
    'flawless maneuver', 'obscuring haze', 'pact of negation', 'mental misstep', 'force of vigor',
    'snuff out', 'submerge', 'daze',
  ].map(normalizeCardName)
);

const KNOWN_TWO_CARD_COMBOS: Array<[string, string, string, 'cedh' | 'early' | 'late']> = [
  ["thassa's oracle", 'demonic consultation', 'Vittoria istantanea a mazzo vuoto', 'cedh'],
  ["thassa's oracle", 'tainted pact', 'Vittoria istantanea a mazzo vuoto', 'cedh'],
  ['witherbloom apprentice', 'chain of smog', 'Drain infinito a costo 4', 'cedh'],
  ['food chain', 'squee, the immortal', 'Mana infinito per creature', 'cedh'],
  ['food chain', 'misthollow griffin', 'Mana infinito per creature', 'cedh'],
  ['dramatic reversal', 'isochron scepter', 'Mana e stappaggi infiniti', 'early'],
  ['basalt monolith', 'kinnan, bonder prodigy', 'Mana incolore infinito', 'early'],
  ['devoted druid', 'swift reconfiguration', 'Mana verde infinito', 'early'],
  ["painter's servant", 'grindstone', 'Macina istantanea del mazzo', 'early'],
  ['heliod, sun-crowned', 'walking ballista', 'Danni e punti vita infiniti', 'early'],
  ['kiki-jiki, mirror breaker', 'zealous conscripts', 'Pedine con rapidità infinite', 'late'],
  ['splinter twin', 'deceiver exarch', 'Pedine con rapidità infinite', 'early'],
  ['splinter twin', 'pestermite', 'Pedine con rapidità infinite', 'early'],
  ['exquisite blood', 'sanguine bond', 'Drain infinito di punti vita', 'late'],
  ['exquisite blood', 'vito, thorn of the dusk rose', 'Drain infinito di punti vita', 'late'],
  ['niv-mizzet, parun', 'curiosity', 'Pesca e danni pari al mazzo', 'late'],
  ['niv-mizzet, parun', 'ophidian eye', 'Pesca e danni pari al mazzo', 'late'],
  ['basalt monolith', 'rings of brighthearth', 'Mana incolore infinito', 'late'],
  ['mikaeus, the unhallowed', 'triskelion', 'Danni infiniti', 'late'],
  ['deadeye navigator', 'peregrine drake', 'Mana e flicker infiniti', 'late'],
  ['mindcrank', 'duskmantle guildmage', 'Macina e danni infiniti', 'early'],
  ['time sieve', 'thopter assembly', 'Turni extra infiniti', 'late'],
  ['sanguine bond', 'bloodthirsty conqueror', 'Drain infinito di punti vita', 'late'],
  ['exquisite blood', 'marauding blight-priest', 'Drain infinito di punti vita', 'late'],
  ['dualcaster mage', 'twinflame', 'Pedine con rapidità infinite', 'early'],
  ['dualcaster mage', 'heat shimmer', 'Pedine con rapidità infinite', 'early'],
];

let liveGameChangers: Set<string> | null = null;
let liveGameChangersOfficialCount = 0;

export function getKnownGameChangersSet(): Set<string> {
  return liveGameChangers || FALLBACK_GAME_CHANGERS;
}
let gcFetchPromise: Promise<Set<string>> | null = null;
let gcFetchGen = 0;

export async function fetchOfficialGameChangers(
  forceRefresh = false,
  signal?: AbortSignal
): Promise<Set<string>> {
  if (liveGameChangers && !forceRefresh) return liveGameChangers;
  if (!gcFetchPromise || forceRefresh) {
    const myGen = ++gcFetchGen;
    // Never bind the shared module fetch to an individual caller's AbortSignal (prevents Abort Poisoning / partial page-1 cache)
    gcFetchPromise = (async () => {
      try {
        const names = new Set<string>();
        let cardCount = 0;
        let url: string | null = 'https://api.scryfall.com/cards/search?q=is%3Agamechanger';
        let fetchedAllPages = false;
        let pages = 0;
        while (url && pages < 10) {
          pages++;
          if (!url.startsWith('https://api.scryfall.com/')) break;
          const timeout = createTimeoutSignal(12000);
          let res: Response;
          try {
            res = await throttledScryfallFetch(url, { signal: timeout.signal });
          } finally {
            timeout.cleanup();
          }
          if (!res.ok) {
            throw new Error(`Scryfall GC HTTP ${res.status}`);
          }
          const json: {
            data?: Array<{ name?: string; layout?: string }>;
            has_more?: boolean;
            next_page?: string;
          } = await res.json();
          if (Array.isArray(json.data)) {
            for (const c of json.data) {
              if (c.name) {
                cardCount++;
                names.add(normalizeCardName(c.name));
                if (c.name.includes('//') && c.layout !== 'split') {
                  names.add(normalizeCardName(c.name.split('//')[0]));
                }
              }
            }
          }
          url =
            json.has_more && typeof json.next_page === 'string' && json.next_page.startsWith('https://api.scryfall.com/')
              ? json.next_page
              : null;
          if (!url) {
            fetchedAllPages = true;
          }
        }
        if (fetchedAllPages && names.size > 0) {
          if (gcFetchGen === myGen) {
            liveGameChangers = names;
            liveGameChangersOfficialCount = cardCount;
          }
          return names;
        }
        if (gcFetchGen === myGen) gcFetchPromise = null;
        return liveGameChangers || FALLBACK_GAME_CHANGERS;
      } catch {
        if (gcFetchGen === myGen) gcFetchPromise = null;
        return liveGameChangers || FALLBACK_GAME_CHANGERS;
      }
    })();
  }
  const shared = gcFetchPromise;
  if (!signal) return shared;
  if (signal.aborted) return liveGameChangers || FALLBACK_GAME_CHANGERS;
  return new Promise<Set<string>>((resolve) => {
    const onAbort = () => resolve(liveGameChangers || FALLBACK_GAME_CHANGERS);
    signal.addEventListener('abort', onAbort, { once: true });
    shared.then(
      (res) => {
        signal.removeEventListener('abort', onAbort);
        resolve(res);
      },
      () => {
        signal.removeEventListener('abort', onAbort);
        resolve(liveGameChangers || FALLBACK_GAME_CHANGERS);
      }
    );
  });
}

export interface LiveBracketComboInput {
  cards: Array<{ name: string }>;
  requiresCount?: number;
  results: string[];
  bracketTag?: string;
  bracketInfo?: {
    code: 'E' | 'C' | 'O' | 'P' | 'S' | 'R' | 'B';
    tagName: string;
    allowedLabel: string;
  };
  url?: string;
}

export interface CommanderBracketComboEntry {
  cards: [string, string];
  description: string;
  tier: 'banned' | 'cedh' | 'early' | 'late' | 'casual';
  bracketLabel?: string;
  bracketTagName?: string;
  url?: string;
  source?: 'spellbook' | 'local';
}

export interface CommanderBracketReport {
  bracket: 1 | 2 | 3 | 4 | 5;
  /** True when the deck contains banned cards or banned combos (not legal in ANY Bracket, incl. Bracket 5). */
  isIllegal: boolean;
  /** Estimated bracket once banned cards/combos are removed. */
  legalBracketEstimate: 1 | 2 | 3 | 4 | 5;
  title: string;
  subtitle: string;
  pace: string;
  accentColor: string;
  reasons: string[];
  downgradeTips: string[];
  gameChangers: string[];
  permanentFastManaGc: string[];
  bannedCards: string[];
  hasBannedCards: boolean;
  mldCards: string[];
  extraTurnCards: string[];
  tutors: string[];
  fastManaAndFree: string[];
  twoCardCombos: CommanderBracketComboEntry[];
  isLiveGcSynced: boolean;
  gcDatabaseCount: number;
}

export function evaluateCommanderBracket(
  deck: DeckRecord,
  gcSet: Set<string> = liveGameChangers || FALLBACK_GAME_CHANGERS,
  liveCombos?: LiveBracketComboInput[]
): CommanderBracketReport {
  const sideboardCompanions = (deck.sideboard || []).filter((c) => isCompanionCard(c));
  const allCards: DeckCard[] = [
    ...(deck.commander ? [deck.commander] : []),
    ...(deck.partnerCommander ? [deck.partnerCommander] : []),
    ...(deck.mainboard || []),
    ...sideboardCompanions,
  ];

  const nameMap = new Map<string, DeckCard>();
  const uniqueCardsByNorm = new Map<string, DeckCard>();
  for (const c of allCards) {
    const norm = normalizeCardName(c.name);
    if (!uniqueCardsByNorm.has(norm)) uniqueCardsByNorm.set(norm, c);
    nameMap.set(norm, c);
    const frontKey = getFrontFaceLookupKey(c.name, c.layout);
    if (frontKey !== norm && !nameMap.has(frontKey)) nameMap.set(frontKey, c);
  }

  const gameChangers: string[] = [];
  const permanentFastManaGc: string[] = [];
  const mldCards: string[] = [];
  const extraTurnCards: string[] = [];
  const tutors: string[] = [];
  const fastManaAndFree: string[] = [];
  const bannedCards: string[] = [];
  const sideboardCompanionNorms = new Set(sideboardCompanions.map((c) => normalizeCardName(c.name)));
  if (sideboardCompanionNorms.has('lutri, the spellchaser')) {
    bannedCards.push('Lutri, the Spellchaser (Companion)');
  }

  for (const [norm, card] of uniqueCardsByNorm) {
    const frontNorm = getFrontFaceLookupKey(card.name, card.layout);
    const text = (card.oracleText || '').toLowerCase();
    const typeLow = (card.typeLine || '').toLowerCase();
    const cmdLeg = card.legalities?.commander;
    if ((cmdLeg === 'banned' || cmdLeg === 'not_legal') && !bannedCards.includes(card.name)) {
      bannedCards.push(cmdLeg === 'not_legal' ? `${card.name} (Non legale)` : card.name);
    }
    if (gcSet.has(norm) || gcSet.has(frontNorm)) {
      gameChangers.push(card.name);
      if (isPermanentFastManaGameChanger(card.name, card.layout)) {
        permanentFastManaGc.push(card.name);
      }
    }

    // MLD: curated list + oracle regex fallback (exclude single-player Planeswalker ultimates like Ajani Vengeant)
    const isSinglePlayerPwUlt =
      typeLow.includes('planeswalker') && /destroy all lands target player controls/.test(text);
    if (
      MASS_LAND_DENIAL.has(norm) ||
      MASS_LAND_DENIAL.has(frontNorm) ||
      (!isSinglePlayerPwUlt &&
        /(?:destroy all lands(?! target player controls)|each player sacrifices .{0,40} lands|lands don't untap during|can't untap more than one (?:nonbasic )?land)/.test(
          text
        ))
    ) {
      mldCards.push(card.name);
    }

    // Extra Turns: curated list + oracle regex fallback
    if (
      EXTRA_TURNS.has(norm) ||
      EXTRA_TURNS.has(frontNorm) ||
      /take an extra turn after this one|take two extra turns/.test(text)
    ) {
      extraTurnCards.push(card.name);
    }

    // Non-Land Tutors (informational only — WotC removed numeric tutor caps on Oct 21, 2025)
    const hasNonLandTutorClause = text
      .split(/(?:\r?\n|\.(?:\s+|$)|•)/)
      .some(
        (clause) =>
          /search your library for (?:a|an|two|three|four|any number of|up to) /.test(clause) &&
          !/search your library for (?:a |an |(?:two|three|four|any number of) |up to [a-z0-9 ]+ )?(?:basic |snow |nonbasic )?(?:forest|plains|island|swamp|mountain|land|gate|desert|cave|locus|sphere|lair)s?\b/.test(
            clause
          )
      );
    if (FAST_TUTORS.has(norm) || FAST_TUTORS.has(frontNorm) || hasNonLandTutorClause) {
      tutors.push(card.name);
    }

    if (FAST_MANA_AND_FREE_SPELLS.has(norm) || FAST_MANA_AND_FREE_SPELLS.has(frontNorm)) {
      fastManaAndFree.push(card.name);
    }
  }

  const tierRank: Record<CommanderBracketComboEntry['tier'], number> = {
    banned: 5,
    cedh: 4,
    early: 3,
    late: 2,
    casual: 1,
  };

  const twoCardMap = new Map<string, CommanderBracketComboEntry>();
  for (const [a, b, desc, tier] of KNOWN_TWO_CARD_COMBOS) {
    if (nameMap.has(a) && nameMap.has(b)) {
      const pairKey = [a, b].sort().join('|');
      // Dec 14, 2026: ALL 2-card combos are Bracket 4+ (High-Power / Unlimited)
      twoCardMap.set(pairKey, {
        cards: [nameMap.get(a)!.name, nameMap.get(b)!.name],
        description: desc,
        tier,
        bracketLabel: 'Bracket 4–5',
        bracketTagName: tier === 'late' ? 'High-Power' : 'Ruthless',
        source: 'local',
      });
    }
  }

  let hasBracket2LiveCombo = false;
  let hasBannedMultiCardCombo = false;
  let ruthlessMultiCardCount = 0;
  let spicyMultiCardCount = 0;
  if (Array.isArray(liveCombos)) {
    for (const lc of liveCombos) {
      if (!Array.isArray(lc.cards) || lc.cards.length < 2) continue;
      const code = lc.bracketInfo?.code || String(lc.bracketTag || '').trim().toUpperCase();
      const reqCount = lc.requiresCount ?? 0;

      // Account for Spellbook bracket tags even on 3-card combos or 1-generic-requirement combos
      if (lc.cards.length > 2 || reqCount > 0) {
        if (code === 'B') hasBannedMultiCardCombo = true;
        else if (code === 'R' && lc.cards.length <= 3 && reqCount <= 1) ruthlessMultiCardCount++;
        else if ((code === 'P' || code === 'S') && lc.cards.length <= 3 && reqCount <= 1) spicyMultiCardCount++;
        else if (code === 'C' || code === 'O' || code === 'P' || code === 'S') hasBracket2LiveCombo = true;
        continue;
      }

      const nA = normalizeCardName(lc.cards[0].name);
      const nB = normalizeCardName(lc.cards[1].name);
      if (!nA || !nB) continue;
      const pairKey = [nA, nB].sort().join('|');

      let liveTier: CommanderBracketComboEntry['tier'] = 'late';
      if (code === 'B') liveTier = 'banned';
      else if (code === 'R') liveTier = 'early';
      else if (code === 'S' || code === 'P') liveTier = 'late';
      else if (code === 'E' || code === 'C' || code === 'O') {
        liveTier = 'casual';
        if (code === 'C' || code === 'O') hasBracket2LiveCombo = true;
      }

      const existing = twoCardMap.get(pairKey);
      const localOutranksLive = Boolean(existing && tierRank[existing.tier] > tierRank[liveTier]);
      const finalTier = localOutranksLive ? existing!.tier : liveTier;
      const desc =
        (lc.results || []).filter(Boolean).slice(0, 3).join(' • ') ||
        existing?.description ||
        'Interazione / Loop';

      const finalBracketLabel =
        finalTier === 'banned'
          ? 'Non legale'
          : finalTier === 'casual'
          ? lc.bracketInfo?.allowedLabel || 'Bracket 1–5'
          : 'Bracket 4–5';

      const finalBracketTagName = localOutranksLive
        ? existing!.bracketTagName
        : lc.bracketInfo?.tagName || existing?.bracketTagName;

      twoCardMap.set(pairKey, {
        cards: [lc.cards[0].name, lc.cards[1].name],
        description: desc,
        tier: finalTier,
        bracketLabel: finalBracketLabel,
        bracketTagName: finalBracketTagName,
        url:
          sanitizeDomainHttpsUrl(lc.url, ['commanderspellbook.com']) ||
          sanitizeDomainHttpsUrl(existing?.url, ['commanderspellbook.com']),
        source: 'spellbook',
      });
    }
  }

  const twoCardCombos: CommanderBracketComboEntry[] = Array.from(twoCardMap.values()).sort(
    (a, b) => tierRank[b.tier] - tierRank[a.tier] || a.cards[0].localeCompare(b.cards[0])
  );

  const hasBannedCombo = hasBannedMultiCardCombo || twoCardCombos.some((c) => c.tier === 'banned');
  const hasBannedCards = bannedCards.length > 0;
  const hasCedhCombo = twoCardCombos.some((c) => c.tier === 'cedh');
  const hasRuthlessMultiCardCombo = ruthlessMultiCardCount > 0;
  const nonCasualTwoCardCombos = twoCardCombos.filter(
    (c) => c.tier === 'cedh' || c.tier === 'early' || c.tier === 'late'
  );
  const hasTwoCardComboForB4 = nonCasualTwoCardCombos.length > 0 || hasRuthlessMultiCardCombo;
  const nonLands = allCards.filter((c) => !isLandOrMdfcLand(c));
  const nonLandTotalQty = nonLands.reduce((s, c) => s + safeQty(c), 0);
  const avgCmc =
    nonLandTotalQty > 0
      ? nonLands.reduce((s, c) => s + getEffectiveCmc(c) * safeQty(c), 0) / nonLandTotalQty
      : 3;

  const reasons: string[] = [];
  const downgradeTips: string[] = [];
  let bracket: 1 | 2 | 3 | 4 | 5 = 2;

  if (hasBannedCards) {
    reasons.push(`MAZZO NON LEGALE: contiene carte BANDITE in Commander (${bannedCards.slice(0, 5).join(', ')}).`);
    downgradeTips.push(`Rimuovi le carte bandite (${bannedCards.slice(0, 5).join(', ')}) per rendere il mazzo legale in qualsiasi Bracket.`);
  }
  if (hasBannedCombo) {
    reasons.push('Contiene almeno una combo con carta BANDITA in Commander (non legale nei Bracket ufficiali).');
    if (!hasBannedCards) {
      downgradeTips.push('Rimuovi le carte bandite per rendere il mazzo legale in Commander.');
    }
  }

  const isIllegal = hasBannedCards || hasBannedCombo;
  // WotC explicitly exempts Sol Ring from Fast Mana bracket escalation
  const nonSolRingFastManaCount = fastManaAndFree.filter(
    (name) => normalizeCardName(name) !== 'sol ring'
  ).length;

  // Estimate legal bracket independent of banlist violations (so users see both Non Legale AND their underlying Bracket)
  let legalBracketEstimate: 1 | 2 | 3 | 4 | 5 = 2;
  if (
    gameChangers.length >= 7 ||
    permanentFastManaGc.length >= 4 ||
    mldCards.length > 0 ||
    (gameChangers.length >= 6 && tutors.length >= 4 && hasCedhCombo && avgCmc <= 2.4)
  ) {
    legalBracketEstimate = 5;
  } else if (
    gameChangers.length >= 4 ||
    permanentFastManaGc.length >= 1 ||
    hasTwoCardComboForB4 ||
    extraTurnCards.length >= 2
  ) {
    legalBracketEstimate = 4;
  } else if (
    gameChangers.length >= 1 ||
    spicyMultiCardCount > 0 ||
    extraTurnCards.length >= 1 ||
    nonSolRingFastManaCount >= 4
  ) {
    legalBracketEstimate = 3;
  } else if (
    !hasBracket2LiveCombo &&
    avgCmc >= 3.6 &&
    nonSolRingFastManaCount <= 1 &&
    nonLands.length >= 10
  ) {
    legalBracketEstimate = 1;
  } else {
    legalBracketEstimate = 2;
  }

  // Dec 14, 2026 WotC Official Brackets:
  // B5 Unlimited: >6 GC OR >3 Permanent Fast Mana GC OR MLD OR cEDH-density combo/fast-mana (still obeys Commander Banlist!)
  // B4 High-Power: 4–6 GC OR 1–3 Permanent Fast Mana GC OR any 2-card combo OR extra-turn chains (2+)
  // B3 Clash: 1–3 non-Fast-Mana GC (0 Permanent Fast Mana GC!) OR 3+ card spicy combo OR 1 extra turn OR >=4 fast mana/free spells
  // B1 Exhibition: 0 GC, 0 MLD, 0 combos, 0 extra turns, relaxed thematic curve (avg CMC >= 3.6, <=1 fast mana/free)
  // B2 Battlecruiser: 0 GC, 0 MLD, 0 2-card combos, 0 extra turns
  if (isIllegal || legalBracketEstimate === 5) {
    bracket = 5;
    if (gameChangers.length >= 7) {
      reasons.push(`${gameChangers.length} Game Changers (limite Bracket 4 High-Power: max 6).`);
      downgradeTips.push(
        `Taglia almeno ${gameChangers.length - 6} Game Changer (${gameChangers.slice(6).join(', ')}) per scendere a Bracket 4 (High-Power).`
      );
    }
    if (permanentFastManaGc.length >= 4) {
      reasons.push(
        `${permanentFastManaGc.length} Permanent Fast Mana Game Changers (${permanentFastManaGc.join(', ')}) — limite Bracket 4: max 3.`
      );
      downgradeTips.push(
        `Riduci i Permanent Fast Mana GC a massimo 3 (taglia ${permanentFastManaGc.slice(3).join(', ')}) per rientrare in Bracket 4.`
      );
    }
    if (mldCards.length > 0) {
      reasons.push(`Contiene Mass Land Denial (${mldCards.join(', ')}), permessa solo in Bracket 5 (Unlimited).`);
      downgradeTips.push(`Rimuovi le carte MLD (${mldCards.join(', ')}) per scendere a Bracket 4 o inferiore.`);
    }
    if (hasCedhCombo && avgCmc <= 2.4 && gameChangers.length >= 6 && tutors.length >= 4) {
      reasons.push(
        `Profilo Unlimited / cEDH: ${gameChangers.length} Game Changers, combo istantanea e curva ultra-bassa (${avgCmc.toFixed(2)}).`
      );
      downgradeTips.push('Rimuovi le combo cEDH di chiusura turno 2–4 (es. Thassa’s Oracle) per scendere a Bracket 4.');
    }
  } else if (legalBracketEstimate === 4) {
    bracket = 4;
    if (permanentFastManaGc.length >= 1) {
      reasons.push(
        `${permanentFastManaGc.length} Permanent Fast Mana Game Changer (${permanentFastManaGc.join(', ')}) — vietati in Bracket 3 (Clash), max 3 in Bracket 4 (High-Power).`
      );
      downgradeTips.push(
        `Rimuovi tutti i Permanent Fast Mana GC (${permanentFastManaGc.join(', ')}) per poter scendere a Bracket 3 (Clash).`
      );
    }
    if (gameChangers.length >= 4) {
      reasons.push(`${gameChangers.length} Game Changers totali (limite Bracket 3 Clash: max 3; Bracket 4 High-Power: max 6).`);
      const nonFastGc = gameChangers.filter((n) => !permanentFastManaGc.includes(n));
      const excessAfterRemovingFast = Math.max(0, nonFastGc.length - 3);
      if (excessAfterRemovingFast > 0) {
        downgradeTips.push(
          `Taglia almeno ${excessAfterRemovingFast} altri Game Changer (${nonFastGc.slice(3).join(', ')}) per rientrare nel tetto di 3 di Bracket 3.`
        );
      }
    }
    if (hasTwoCardComboForB4) {
      if (nonCasualTwoCardCombos.length > 0) {
        const casualCount = twoCardCombos.length - nonCasualTwoCardCombos.length;
        reasons.push(
          casualCount > 0
            ? `Contiene ${nonCasualTwoCardCombos.length} combo a 2 carte da Bracket 4–5 (su ${twoCardCombos.length} totali; dal 14/12/2026 consentite solo da Bracket 4 High-Power in su).`
            : `Contiene ${nonCasualTwoCardCombos.length} combo a 2 carte (dal 14/12/2026 consentite solo da Bracket 4 High-Power in su).`
        );
      }
      if (ruthlessMultiCardCount > 0) {
        reasons.push(`Contiene ${ruthlessMultiCardCount} combo multi-carta veloci (Ruthless, Commander Spellbook).`);
      }
      downgradeTips.push('Separa almeno un pezzo delle combo a 2 carte / Ruthless per scendere a Bracket 3 (Clash).');
    }
    if (extraTurnCards.length >= 2) {
      reasons.push(`Catene di turni extra rilevate (${extraTurnCards.length} carte).`);
      downgradeTips.push('Mantieni al massimo 1 carta di turno extra per scendere a Bracket 3 (Clash).');
    }
  } else if (legalBracketEstimate === 3) {
    bracket = 3;
    if (gameChangers.length >= 1) {
      reasons.push(`${gameChangers.length} Game Changer non-Fast-Mana (entro il limite di 3 per Bracket 3 Clash).`);
      downgradeTips.push(`Togli ${gameChangers.join(', ')} per scendere a Bracket 2 (Battlecruiser).`);
    }
    if (spicyMultiCardCount > 0) {
      reasons.push(`${spicyMultiCardCount} combo multi-carta da late-game (Spicy, Commander Spellbook).`);
      downgradeTips.push('Rimuovi le combo multi-carta da chiusura rapida per giocare a tavoli Bracket 2 (Battlecruiser).');
    }
    if (extraTurnCards.length >= 1) reasons.push(`${extraTurnCards.length} carta turno extra isolata senza catene.`);
    if (nonSolRingFastManaCount >= 4) reasons.push(`${nonSolRingFastManaCount} carte Fast Mana / Free Spells (Sol Ring escluso).`);
  } else if (legalBracketEstimate === 1) {
    bracket = 1;
    reasons.push(
      twoCardCombos.length > 0
        ? '0 Game Changers, 0 Permanent Fast Mana, 0 MLD e curva tematica rilassata (solo interazioni casual).'
        : '0 Game Changers, 0 Permanent Fast Mana, 0 MLD, 0 combo a 2 carte e curva tematica rilassata.'
    );
  } else {
    bracket = 2;
    reasons.push(
      twoCardCombos.length > 0
        ? '0 Game Changers, 0 Permanent Fast Mana e 0 MLD (solo interazioni casual): esperienza Battlecruiser.'
        : '0 Game Changers, 0 Permanent Fast Mana, 0 MLD e 0 combo a 2 carte: esperienza Battlecruiser.'
    );
  }

  const baseMeta = COMMANDER_BRACKET_META[bracket];
  const title = isIllegal ? 'Non Legale — Carte Bandite' : baseMeta.title;
  const subtitle = isIllegal
    ? `Non legale in alcun Bracket ufficiale (incluso Bracket 5 Unlimited). Senza carte bandite: ${COMMANDER_BRACKET_META[legalBracketEstimate].title}.`
    : baseMeta.subtitle;
  const pace = isIllegal ? 'Non legale in Commander' : baseMeta.pace;
  const accentColor = isIllegal ? '#f43f5e' : baseMeta.accentColor;

  return {
    bracket,
    isIllegal,
    legalBracketEstimate,
    title,
    subtitle,
    pace,
    accentColor,
    reasons,
    downgradeTips,
    gameChangers,
    permanentFastManaGc,
    bannedCards,
    hasBannedCards,
    mldCards,
    extraTurnCards,
    tutors,
    fastManaAndFree,
    twoCardCombos,
    isLiveGcSynced: liveGameChangers !== null,
    gcDatabaseCount:
      liveGameChangers !== null && liveGameChangersOfficialCount > 0
        ? liveGameChangersOfficialCount
        : FALLBACK_GAME_CHANGERS_OFFICIAL_COUNT,
  };
}

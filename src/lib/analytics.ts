import type { DeckCard, DeckFormat, DeckRecord } from '../types/mtg';
import {
  getCardCustomGroups,
  getPrimaryCardTypeLabel,
  inferCardStrategicRole,
  isBasicLandName,
  isLandCard,
  normalizeCardName,
  parseColoredManaPips,
} from './mtgUtils';

// ============================================================
// Hypergeometric Math
// ============================================================

function logFactorial(n: number): number {
  let s = 0;
  for (let i = 2; i <= n; i++) s += Math.log(i);
  return s;
}

function logChoose(n: number, k: number): number {
  if (k < 0 || k > n) return -Infinity;
  return logFactorial(n) - logFactorial(k) - logFactorial(n - k);
}

export function hypergeomExact(N: number, K: number, n: number, k: number): number {
  if (N <= 0 || n < 0 || K < 0 || k < 0 || k > n || k > K || n - k > N - K) return 0;
  const logP = logChoose(K, k) + logChoose(N - K, n - k) - logChoose(N, n);
  return Math.max(0, Math.min(1, Math.exp(logP)));
}

export function hypergeomAtLeast(N: number, K: number, n: number, k: number): number {
  if (k <= 0) return 1;
  if (K < k || n < k || N <= 0) return 0;
  let sum = 0;
  const maxK = Math.min(K, n);
  for (let i = k; i <= maxK; i++) {
    sum += hypergeomExact(N, K, n, i);
  }
  return Math.max(0, Math.min(1, sum));
}

export function hypergeomAtMost(N: number, K: number, n: number, k: number): number {
  if (k < 0) return 0;
  let sum = 0;
  for (let i = 0; i <= Math.min(k, K, n); i++) {
    sum += hypergeomExact(N, K, n, i);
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
  Brawl: { minMain: 60, exactMain: 60, maxCopies: 1, maxSideboard: 0, requiresCommander: true, scryfallKey: 'brawl' },
  Oathbreaker: { minMain: 60, exactMain: 60, maxCopies: 1, maxSideboard: 0, requiresCommander: true, scryfallKey: 'oathbreaker' },
  Standard: { minMain: 60, maxCopies: 4, maxSideboard: 15, requiresCommander: false, scryfallKey: 'standard' },
  Modern: { minMain: 60, maxCopies: 4, maxSideboard: 15, requiresCommander: false, scryfallKey: 'modern' },
  Pioneer: { minMain: 60, maxCopies: 4, maxSideboard: 15, requiresCommander: false, scryfallKey: 'pioneer' },
  Pauper: { minMain: 60, maxCopies: 4, maxSideboard: 15, requiresCommander: false, scryfallKey: 'pauper' },
  Legacy: { minMain: 60, maxCopies: 4, maxSideboard: 15, requiresCommander: false, scryfallKey: 'legacy' },
  Vintage: { minMain: 60, maxCopies: 4, maxSideboard: 15, requiresCommander: false, scryfallKey: 'vintage' },
  Casual: { minMain: 40, maxCopies: 4, maxSideboard: 15, requiresCommander: false, scryfallKey: '' },
};

export function getDeckColorIdentity(deck: DeckRecord): string[] {
  if (deck.commander || deck.partnerCommander) {
    const s = new Set<string>();
    for (const c of [...(deck.commander?.colorIdentity || []), ...(deck.partnerCommander?.colorIdentity || [])]) {
      if (['W', 'U', 'B', 'R', 'G'].includes(c)) s.add(c);
    }
    if (s.size > 0 || deck.commander) return ['W', 'U', 'B', 'R', 'G'].filter((x) => s.has(x));
  }
  if (deck.colorIdentity && deck.colorIdentity.length) return deck.colorIdentity;
  const derived = new Set<string>();
  for (const c of deck.mainboard) {
    for (const col of c.colorIdentity || c.colors || []) {
      if (['W', 'U', 'B', 'R', 'G'].includes(col)) derived.add(col);
    }
  }
  return ['W', 'U', 'B', 'R', 'G'].filter((x) => derived.has(x));
}

export interface CardLegalityIssue {
  colorViolation: boolean;
  banned: boolean;
  notLegal: boolean;
  tooManyCopies: boolean;
}

export function getCardLegalityIssues(card: DeckCard, deck: DeckRecord): CardLegalityIssue {
  const rule = FORMAT_RULES[deck.format] || FORMAT_RULES.Casual;
  let colorViolation = false;

  if (rule.requiresCommander && (deck.commander || deck.colorIdentity?.length)) {
    const allowed = new Set(getDeckColorIdentity(deck));
    const cardCi = card.colorIdentity?.length
      ? card.colorIdentity
      : card.colors?.length
      ? card.colors
      : Object.entries(parseColoredManaPips(card.manaCost))
          .filter(([k, v]) => k !== 'C' && v > 0)
          .map(([k]) => k);
    for (const c of cardCi) {
      if (['W', 'U', 'B', 'R', 'G'].includes(c) && !allowed.has(c)) {
        colorViolation = true;
        break;
      }
    }
  }

  let banned = false;
  let notLegal = false;
  if (rule.scryfallKey && card.legalities) {
    const st = card.legalities[rule.scryfallKey];
    if (st === 'banned') banned = true;
    else if (st === 'not_legal') notLegal = true;
  }

  const tooManyCopies = !isBasicLandName(card.name) && (card.qty || 1) > rule.maxCopies;
  return { colorViolation, banned, notLegal, tooManyCopies };
}

export interface DeckValidationResult {
  valid: boolean;
  errors: string[];
  warnings: string[];
}

export function validateDeckRules(deck: DeckRecord): DeckValidationResult {
  const rule = FORMAT_RULES[deck.format] || FORMAT_RULES.Casual;
  const errors: string[] = [];
  const warnings: string[] = [];

  const cmdCount = (deck.commander ? 1 : 0) + (deck.partnerCommander ? 1 : 0);
  const mainCount = deck.mainboard.reduce((s, c) => s + (c.qty || 1), 0) + cmdCount;
  const sideCount = deck.sideboard.reduce((s, c) => s + (c.qty || 1), 0);

  if (rule.requiresCommander && cmdCount === 0) {
    errors.push(`Manca il Comandante (richiesto in formato ${deck.format}).`);
  }
  if (rule.exactMain && mainCount !== rule.exactMain) {
    errors.push(`Mainboard ha ${mainCount} carte (richieste esattamente ${rule.exactMain} in ${deck.format}).`);
  } else if (mainCount < rule.minMain) {
    errors.push(`Mainboard ha ${mainCount} carte (minimo ${rule.minMain} in ${deck.format}).`);
  }
  if (sideCount > rule.maxSideboard) {
    warnings.push(`Sideboard ha ${sideCount} carte (massimo ${rule.maxSideboard} in ${deck.format}).`);
  }

  const copyCounts = new Map<string, { name: string; qty: number }>();
  const allPlayed = [
    ...(deck.commander ? [deck.commander] : []),
    ...(deck.partnerCommander ? [deck.partnerCommander] : []),
    ...deck.mainboard,
    ...deck.sideboard,
  ];

  let colorOffenders = 0;
  let bannedCount = 0;
  let notLegalCount = 0;

  for (const c of allPlayed) {
    const k = normalizeCardName(c.name);
    if (!copyCounts.has(k)) copyCounts.set(k, { name: c.name, qty: 0 });
    copyCounts.get(k)!.qty += c.qty || 1;

    const issue = getCardLegalityIssues(c, deck);
    if (issue.colorViolation) colorOffenders++;
    if (issue.banned) bannedCount++;
    if (issue.notLegal) notLegalCount++;
  }

  for (const entry of copyCounts.values()) {
    if (!isBasicLandName(entry.name) && entry.qty > rule.maxCopies) {
      errors.push(`Troppe copie di "${entry.name}" (${entry.qty}x, max ${rule.maxCopies}x in ${deck.format}).`);
    }
  }
  if (colorOffenders > 0) {
    errors.push(`${colorOffenders} carte violano l'Identità Colore del Comandante.`);
  }
  if (bannedCount > 0) {
    errors.push(`${bannedCount} carte sono BANDITE in formato ${deck.format}.`);
  }
  if (notLegalCount > 0) {
    warnings.push(`${notLegalCount} carte risultano non legali in formato ${deck.format}.`);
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
  // Fetch lands & basic search lands (treated as color producers on edhpowerlevel.com)
  'arid mesa': { producer: ['W', 'R', 'G', 'U', 'B'] },
  'bloodstained mire': { producer: ['W', 'R', 'G', 'U', 'B'] },
  'flooded strand': { producer: ['W', 'R', 'G', 'U', 'B'] },
  'marsh flats': { producer: ['W', 'R', 'G', 'U', 'B'] },
  'misty rainforest': { producer: ['W', 'R', 'G', 'U', 'B'] },
  'polluted delta': { producer: ['W', 'R', 'G', 'U', 'B'] },
  'scalding tarn': { producer: ['W', 'R', 'G', 'U', 'B'] },
  'verdant catacombs': { producer: ['W', 'R', 'G', 'U', 'B'] },
  'windswept heath': { producer: ['W', 'R', 'G', 'U', 'B'] },
  'wooded foothills': { producer: ['W', 'R', 'G', 'U', 'B'] },
  'terramorphic expanse': { producer: ['W', 'R', 'G', 'U', 'B'] },
  'evolving wilds': { producer: ['W', 'R', 'G', 'U', 'B'] },
  'prismatic vista': { producer: ['W', 'R', 'G', 'U', 'B'] },
  'fabled passage': { producer: ['W', 'R', 'G', 'U', 'B'] },
  'ash barrens': { producer: ['W', 'R', 'G', 'U', 'B', 'C'] },
  'krosan verge': { producer: ['W', 'R', 'G', 'U', 'B', 'C'] },
  'myriad landscape': { producer: ['W', 'R', 'G', 'U', 'B', 'C'] },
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
  if (EDHPL_CARD_OVERRIDES[full]) return EDHPL_CARD_OVERRIDES[full];
  if (full.includes('//')) {
    const front = normalizeCardName(full.split('//')[0]);
    if (EDHPL_CARD_OVERRIDES[front]) return EDHPL_CARD_OVERRIDES[front];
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
  const tl = (card.typeLine || '').toLowerCase();
  if (!tl.includes('//')) return false;
  const parts = tl.split('//');
  return parts.some((p) => /\bland\b/.test(p));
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
  const safeN = Math.max(1, N);
  const K = Math.min(safeN, Math.max(0, Math.round(totalLands)));
  const baseHand = onTheDraw ? 7 : 6;
  const target = Math.max(1, Math.round(targetLands));
  const sTol = Math.max(1, Math.round(screwTolerance));
  const fTol = Math.max(1, Math.round(floodTolerance));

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

function getCardProducedColors(
  c: DeckCard,
  deckColors: Set<string>
): Array<'W' | 'U' | 'B' | 'R' | 'G' | 'C'> {
  const ov = getEdhplOverride(c.name);
  if (ov?.producer) {
    return ov.producer;
  }

  // Prefer official Scryfall produced_mana when present
  if (Array.isArray(c.producedMana)) {
    const valid = c.producedMana.filter((x): x is 'W' | 'U' | 'B' | 'R' | 'G' | 'C' =>
      ['W', 'U', 'B', 'R', 'G', 'C'].includes(x)
    );
    if (valid.length > 0) return valid;
    // If Scryfall explicitly returned [], only fall through for lands with missing/special text
    if (!isLandOrMdfcLand(c)) return [];
  }

  const text = (c.oracleText || '').toLowerCase();
  const type = (c.typeLine || '').toLowerCase();
  const ci = c.colorIdentity || [];
  const land = isLandOrMdfcLand(c);
  const norm = normalizeCardName(c.name);

  const isManaProducer =
    land ||
    (/add \{/.test(text) || /add one mana of any/.test(text) || /add two mana of any/.test(text));

  if (!isManaProducer) return [];

  if (
    text.includes('add one mana of any color') ||
    text.includes('add two mana of any') ||
    text.includes('any color in your commander') ||
    text.includes('any color among') ||
    norm === 'command tower' ||
    norm === 'exotic orchard' ||
    norm === 'city of brass' ||
    norm === 'mana confluence' ||
    norm === 'path of ancestry' ||
    norm === 'arcane signet' ||
    norm === 'fellwar stone' ||
    norm === 'birds of paradise' ||
    norm === 'chromatic lantern'
  ) {
    const cols = (['W', 'U', 'B', 'R', 'G'] as const).filter(
      (col) => deckColors.size === 0 || deckColors.has(col)
    );
    return cols.length ? [...cols] : ['W', 'U', 'B', 'R', 'G'];
  }

  // Generic basic-land fetchers without explicit producedMana
  if (land && /search your library for a basic land/.test(text)) {
    const cols = (['W', 'U', 'B', 'R', 'G'] as const).filter(
      (col) => deckColors.size === 0 || deckColors.has(col)
    );
    return cols.length ? [...cols] : ['W', 'U', 'B', 'R', 'G'];
  }

  const out: Array<'W' | 'U' | 'B' | 'R' | 'G' | 'C'> = [];
  const checks: Array<['W' | 'U' | 'B' | 'R' | 'G', RegExp, string]> = [
    ['W', /add[^.\n]*\{w\}|\bplains\b/, 'W'],
    ['U', /add[^.\n]*\{u\}|\bisland\b/, 'U'],
    ['B', /add[^.\n]*\{b\}|\bswamp\b/, 'B'],
    ['R', /add[^.\n]*\{r\}|\bmountain\b/, 'R'],
    ['G', /add[^.\n]*\{g\}|\bforest\b/, 'G'],
  ];
  for (const [k, rx, ciKey] of checks) {
    if (rx.test(text) || rx.test(type) || (land && ci.includes(ciKey))) {
      out.push(k);
    }
  }
  if ((out.length === 0 && land) || /add[^.\n]*\{c\}/.test(text)) {
    out.push('C');
  }
  return out;
}

function estimateManaColorSources(
  cards: DeckCard[],
  includeNonLandRamp: boolean,
  deckColors: Set<string>
): {
  sources: Record<'W' | 'U' | 'B' | 'R' | 'G' | 'C', number>;
  producerCardTotal: number;
  nonLandProducers: number;
} {
  const sources = { W: 0, U: 0, B: 0, R: 0, G: 0, C: 0 };
  let producerCardTotal = 0;
  let nonLandProducers = 0;

  for (const c of cards) {
    const qty = c.qty || 1;
    const land = isLandOrMdfcLand(c);
    if (!land && !includeNonLandRamp) continue;

    const produced = getCardProducedColors(c, deckColors);
    if (produced.length === 0) continue;

    if (!land) nonLandProducers += qty;
    producerCardTotal += qty;

    for (const col of produced) {
      sources[col] += qty;
    }
  }

  return { sources, producerCardTotal, nonLandProducers };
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

function getEffectiveCmc(c: DeckCard): number {
  if (isLandOrMdfcLand(c)) return 0;
  const ov = getEdhplOverride(c.name);
  if (ov?.cmc !== undefined) return ov.cmc;
  return Math.max(0, Math.round(Number(c.cmc || 0)));
}

function parseFrontFaceManaPips(manaCost?: string): Record<'W' | 'U' | 'B' | 'R' | 'G' | 'C', number> {
  if (!manaCost) return { W: 0, U: 0, B: 0, R: 0, G: 0, C: 0 };
  const front = manaCost.includes('//') ? manaCost.split('//')[0] : manaCost;
  return parseColoredManaPips(front);
}

/** Extract distinct hybrid pairs like ['W', 'U'] from the front face mana cost for accurate playability */
function parseHybridPairs(manaCost?: string): Array<['W' | 'U' | 'B' | 'R' | 'G', 'W' | 'U' | 'B' | 'R' | 'G']> {
  if (!manaCost) return [];
  const front = manaCost.includes('//') ? manaCost.split('//')[0] : manaCost;
  const matches = front.match(/\{([^}]+)\}/g) || [];
  const pairs: Array<['W' | 'U' | 'B' | 'R' | 'G', 'W' | 'U' | 'B' | 'R' | 'G']> = [];
  for (const token of matches) {
    const inner = token.slice(1, -1).toUpperCase();
    if (!inner.includes('/')) continue;
    const cols = inner
      .split('/')
      .filter((p): p is 'W' | 'U' | 'B' | 'R' | 'G' => ['W', 'U', 'B', 'R', 'G'].includes(p));
    if (cols.length === 2) pairs.push([cols[0], cols[1]]);
  }
  return pairs;
}

function recommendedSourcesForPips(pips: number, turn: number, deckSize: number): number {
  if (pips <= 0) return 0;
  // Frank Karsten scaled for 60 or 99-card deck
  const scale = deckSize / 60;
  const base = pips === 1 ? (turn <= 1 ? 14 : turn === 2 ? 13 : 11) : pips === 2 ? (turn <= 2 ? 20 : 18) : 23;
  return Math.round(base * scale);
}

export function computeDeckPlayabilityReport(
  deck: DeckRecord,
  options: PlayabilityOptions = {}
): DeckPlayabilityReport {
  // In Commander multiplayer, even the starting player draws on Turn 1 (7 + T cards seen)
  const onTheDraw = options.onTheDraw ?? deck.format === 'Commander';
  const includeNonLandRamp = options.includeNonLandRamp ?? true;

  const main = deck.mainboard || [];
  const commanders: DeckCard[] = [
    ...(deck.commander ? [deck.commander] : []),
    ...(deck.partnerCommander ? [deck.partnerCommander] : []),
  ];
  const commanderSet = new Set(commanders.map((c) => normalizeCardName(c.name)));
  const allCards: DeckCard[] = [...commanders, ...main];

  const totalDeckCards = main.reduce((s, c) => s + (c.qty || 1), 0);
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
      totalLandsInLibrary += c.qty || 1;
    }
  }

  for (const c of allCards) {
    const qty = c.qty || 1;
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

      const pips = parseFrontFaceManaPips(c.manaCost);
      const hasPips = Object.values(pips).some((v) => v > 0);
      if (hasPips) {
        for (const k of ['W', 'U', 'B', 'R', 'G', 'C'] as const) {
          pipCounts[k] += pips[k] * qty;
        }
      } else if (c.colors?.length) {
        for (const col of c.colors) {
          if (col in pipCounts) pipCounts[col as keyof typeof pipCounts] += qty;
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

  const { sources: landSources, producerCardTotal, nonLandProducers } = estimateManaColorSources(
    main,
    includeNonLandRamp,
    deckColorSet
  );
  const effectiveManaSources = Math.round((totalLandsInLibrary + (includeNonLandRamp ? nonLandProducers : 0)) * 10) / 10;

  const avgCmc = totalNonLands > 0 ? cmcSum / totalNonLands : 0;
  const avgCmcWithLands = allCards.length > 0 ? cmcSum / Math.max(1, totalLands + totalNonLands) : 0;
  const commanderCmc = commanders.reduce((m, c) => Math.max(m, getEffectiveCmc(c)), 0);

  const baseHand = onTheDraw ? 7 : 6;
  const Klands = Math.min(N, totalLandsInLibrary);
  const prob3LandsByT3 = hypergeomAtLeast(N, Klands, Math.min(N, baseHand + 3), 3) * 100;
  const prob4LandsByT4 = hypergeomAtLeast(N, Klands, Math.min(N, baseHand + 4), 4) * 100;
  const probFloodOpening = hypergeomAtLeast(N, Klands, Math.min(N, 7), 5) * 100;
  const probScrewOpening =
    (hypergeomExact(N, Klands, Math.min(N, 7), 0) +
      hypergeomExact(N, Klands, Math.min(N, 7), 1)) *
    100;
  const probKeepableOpening =
    (hypergeomExact(N, Klands, Math.min(N, 7), 2) +
      hypergeomExact(N, Klands, Math.min(N, 7), 3) +
      hypergeomExact(N, Klands, Math.min(N, 7), 4)) *
    100;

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

  const evalCards: Array<{ card: DeckCard; isCmd: boolean }> = [
    ...commanders.map((card) => ({ card, isCmd: true })),
    ...main.map((card) => ({ card, isCmd: false })),
  ];

  for (const { card: c, isCmd } of evalCards) {
    const land = isLandOrMdfcLand(c);
    const cmc = getEffectiveCmc(c);
    const turnTarget = Math.max(1, cmc);
    const cardsSeen = Math.min(N, baseHand + cmc);
    const pips = parseFrontFaceManaPips(c.manaCost);
    const hybridPairs = parseHybridPairs(c.manaCost);
    const imp = estimateCardImpact(c, isCmd);

    let combined = 100;
    const colorSourcesReal = {
      W: Math.round(landSources.W),
      U: Math.round(landSources.U),
      B: Math.round(landSources.B),
      R: Math.round(landSources.R),
      G: Math.round(landSources.G),
    };
    const colorSourcesRec = {
      W: recommendedSourcesForPips(Math.ceil(pips.W), turnTarget, N),
      U: recommendedSourcesForPips(Math.ceil(pips.U), turnTarget, N),
      B: recommendedSourcesForPips(Math.ceil(pips.B), turnTarget, N),
      R: recommendedSourcesForPips(Math.ceil(pips.R), turnTarget, N),
      G: recommendedSourcesForPips(Math.ceil(pips.G), turnTarget, N),
    };

    if (!land) {
      if (cmc === 0) {
        combined = 100;
      } else {
        // Compound probability matching edhpowerlevel.com:
        // P(>= cmc lands in cardsSeen) * prod_c P(>= strictPips[c] producers in cardsSeen)
        const landProb = hypergeomAtLeast(N, Klands, cardsSeen, cmc);
        let colorProb = 1;

        // Subtract hybrid halves before checking strict colored pips so {W/U} isn't required to have BOTH W and U
        const strictPips = { ...pips };
        for (const [c1, c2] of hybridPairs) {
          strictPips[c1] = Math.max(0, strictPips[c1] - 0.5);
          strictPips[c2] = Math.max(0, strictPips[c2] - 0.5);
          const unionSources = Math.min(N, Math.round(landSources[c1] + landSources[c2]));
          colorProb *= hypergeomAtLeast(N, unionSources, cardsSeen, 1);
        }

        for (const col of ['W', 'U', 'B', 'R', 'G'] as const) {
          const req = Math.round(strictPips[col]);
          if (req > 0) {
            const pCol = hypergeomAtLeast(
              N,
              Math.min(N, Math.round(landSources[col])),
              cardsSeen,
              req
            );
            colorProb *= pCol;
          }
        }
        combined = Math.round(landProb * colorProb * 1000) / 10;
      }

      probSum += combined * (c.qty || 1);
      probWeight += c.qty || 1;

      scatterPoints.push({
        x: Math.min(10, cmc),
        y: imp,
        label: c.name,
        color: combined >= 78 ? '#34d399' : combined >= 58 ? '#fbbf24' : '#f43f5e',
      });
    }

    const probDrawByTurn = isCmd
      ? 100
      : Math.round(hypergeomAtLeast(N, c.qty || 1, Math.min(N, baseHand + turnTarget), 1) * 1000) / 10;
    const status: CardPlayabilityRow['status'] =
      combined >= 78 ? 'ottima' : combined >= 58 ? 'buona' : 'rischiosa';

    cardRows.push({
      id: `${isCmd ? 'cmd' : 'm'}_${c.id || c.name}`,
      name: c.name,
      qty: c.qty || 1,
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
  const effRatioClamped = Math.max(0, Math.min(1.15, effRatioRaw));
  const efficiencyScore = Math.round(Math.max(0, Math.min(10, effRatioRaw * 10)) * 100) / 100;
  const efficiencyMultiplier =
    Math.round(
      (EDHPL_EFFICIENCY_MIN + (EDHPL_EFFICIENCY_MAX - EDHPL_EFFICIENCY_MIN) * effRatioClamped) * 1000
    ) / 1000;

  const edhScore = Math.max(0, Math.round(totalImpact * efficiencyMultiplier));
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
    const groups = getCardCustomGroups(c);
    if (groups.length === 0) {
      unassignedCustomCount += c.qty || 1;
    } else {
      for (const g of groups) {
        groupCounts.set(g, (groupCounts.get(g) || 0) + (c.qty || 1));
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

  // % of Mana Symbols vs % of Producers (matching edhpowerlevel.com: only show colors with pips > 0!)
  const totalColoredPips = Math.max(1, pipCounts.W + pipCounts.U + pipCounts.B + pipCounts.R + pipCounts.G);
  const safeProducerTotal = Math.max(1, producerCardTotal);
  const pipVsSourcePct = (['W', 'U', 'B', 'R', 'G'] as const)
    .filter((k) => pipCounts[k] > 0)
    .map((k) => {
      const pipPct = (pipCounts[k] / totalColoredPips) * 100;
      const sourcePct = (landSources[k] / safeProducerTotal) * 100;
      return {
        colorKey: k,
        pipPct,
        sourcePct,
        pipCount: Math.round(pipCounts[k] * 10) / 10,
        sourceCount: Math.round(landSources[k]),
        lowProducers: pipPct > sourcePct,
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
// Official WotC Commander Bracket Analyzer (Brackets 1 – 5 — FULL v1 parity!)
// ============================================================

const FALLBACK_GAME_CHANGERS = new Set(
  [
    'ancient tomb', 'ad nauseam', "bolas's citadel", 'chrome mox', 'cyclonic rift', 'demonic tutor',
    'drannith magistrate', 'enlightened tutor', 'expropriate', 'fierce guardianship', 'force of will',
    "gaea's cradle", 'glacial chasm', 'grand arbiter augustin iv', 'grim monolith', 'imperial seal',
    "jeska's will", 'jin-gitaxias, core augur', 'kinnan, bonder prodigy', "lion's eye diamond",
    'mana vault', 'mox diamond', 'mystical tutor', 'opposition agent', 'rhystic study',
    "serra's sanctum", 'smothering tithe', 'survival of the fittest', 'tergrid, god of fright',
    "thassa's oracle", 'the one ring', 'the tabernacle at pendrell vale', 'trinisphere',
    'trouble in pairs', 'underworld breach', 'urza, lord high artificer', 'vampiric tutor',
    'vorinclex, voice of hunger', 'winota, joiner of forces', 'worldly tutor', "yawgmoth's will",
    'deflecting swat', 'crop rotation', 'gamble', 'gifts ungiven', 'intuition', 'necropotence',
    'notion thief', 'orcish bowmasters', 'panoptic mirror', 'seedborn muse', "teferi's protection",
    'aura shards', 'coalition victory', 'consecrated sphinx', 'field of the dead', 'food chain',
    'humility', "mishra's workshop", 'narset, parter of veils', 'natural order',
  ].map(normalizeCardName)
);

const MASS_LAND_DENIAL = new Set(
  [
    'armageddon', 'ravages of war', 'catastrophe', 'jokulhaups', 'obliterate', 'decree of annihilation',
    'ruination', 'blood moon', 'magus of the moon', 'back to basics', 'winter orb', 'static orb',
    'stasis', 'sunder', 'wake of destruction', 'boil', 'boiling seas', 'choke', 'global ruin',
    'impending disaster', 'devastation', 'epicenter', 'fall of the thran', 'keldon firebombers',
    'tectonic break', 'thoughts of ruin', 'worldfire', 'cataclysm', 'mycosynth lattice',
    'contamination', 'hall of gemstone', 'harbinger of the seas', 'hissing miasma', 'price of glory',
    'strip mine', 'wasteland', 'crucible of worlds', 'vorinclex, voice of hunger', 'jin-gitaxias, core augur',
  ].map(normalizeCardName)
);

const EXTRA_TURNS = new Set(
  [
    'time warp', 'temporal manipulation', 'capture of jingzhou', 'nexus of fate', 'expropriate',
    'time stretch', 'temporal mastery', 'walk the aeons', 'beacon of tomorrows', "alrund's epiphany",
    "karn's temporal sundering", 'part the waterveil', 'savor the moment', 'temporal trespass',
    'time sieve', 'emrakul, the promised end', 'medomai the ageless', 'ichormoon gauntlet',
    'sage of hours', 'final fortune', 'last chance', "warrior's oath", 'notorious throng',
    'stitch in time', 'plea for power', 'timesifter', "ugin's nexus", 'lighthouse chronologist',
    'magosi, the waterveil', 'gonti\'s aether heart', 'second chance', 'seedtime',
  ].map(normalizeCardName)
);

const FAST_TUTORS = new Set(
  [
    'demonic tutor', 'vampiric tutor', 'imperial seal', 'mystical tutor', 'enlightened tutor',
    'worldly tutor', 'gamble', 'diabolic intent', 'grim tutor', "eladamri's call", 'chord of calling',
    'finale of devastation', "green sun's zenith", 'natural order', 'entomb', 'intuition', 'tinker',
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
  ['underworld breach', "lion's eye diamond", 'Mana & storm infinito dal cimitero', 'cedh'],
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
  ['mikaeus, the unhallowed', 'walking ballista', 'Danni infiniti', 'late'],
  ['deadeye navigator', 'peregrine drake', 'Mana e flicker infiniti', 'late'],
  ['mindcrank', 'duskmantle guildmage', 'Macina e danni infiniti', 'early'],
  ['time sieve', 'thopter assembly', 'Turni extra infiniti', 'late'],
  ['sanguine bond', 'bloodthirsty conqueror', 'Drain infinito di punti vita', 'late'],
  ['exquisite blood', 'marauding blight-priest', 'Drain infinito di punti vita', 'late'],
  ['dualcaster mage', 'twinflame', 'Pedine con rapidità infinite', 'early'],
  ['dualcaster mage', 'heat shimmer', 'Pedine con rapidità infinite', 'early'],
];

let liveGameChangers: Set<string> | null = null;
let gcFetchPromise: Promise<Set<string>> | null = null;

export async function fetchOfficialGameChangers(forceRefresh = false): Promise<Set<string>> {
  if (liveGameChangers && !forceRefresh) return liveGameChangers;
  if (!gcFetchPromise || forceRefresh) {
    gcFetchPromise = (async () => {
      try {
        const names = new Set<string>(FALLBACK_GAME_CHANGERS);
        let url: string | null = 'https://api.scryfall.com/cards/search?q=is%3Agamechanger';
        while (url) {
          const res: Response = await fetch(url);
          if (!res.ok) break;
          const json: { data?: Array<{ name?: string }>; has_more?: boolean; next_page?: string } =
            await res.json();
          if (Array.isArray(json.data)) {
            for (const c of json.data) {
              if (c.name) {
                names.add(normalizeCardName(c.name));
                if (c.name.includes('//')) names.add(normalizeCardName(c.name.split('//')[0]));
              }
            }
          }
          url = json.has_more && json.next_page ? json.next_page : null;
        }
        liveGameChangers = names;
        return names;
      } catch {
        gcFetchPromise = null;
        return FALLBACK_GAME_CHANGERS;
      }
    })();
  }
  return gcFetchPromise;
}

export interface CommanderBracketReport {
  bracket: 1 | 2 | 3 | 4 | 5;
  title: string;
  subtitle: string;
  pace: string;
  accentColor: string;
  reasons: string[];
  downgradeTips: string[];
  gameChangers: string[];
  mldCards: string[];
  extraTurnCards: string[];
  tutors: string[];
  fastManaAndFree: string[];
  twoCardCombos: Array<{ cards: [string, string]; description: string; tier: 'cedh' | 'early' | 'late' }>;
  isLiveGcSynced: boolean;
  gcDatabaseCount: number;
}

export function evaluateCommanderBracket(
  deck: DeckRecord,
  gcSet: Set<string> = liveGameChangers || FALLBACK_GAME_CHANGERS
): CommanderBracketReport {
  const allCards: DeckCard[] = [
    ...(deck.commander ? [deck.commander] : []),
    ...(deck.partnerCommander ? [deck.partnerCommander] : []),
    ...(deck.mainboard || []),
  ];

  const nameMap = new Map<string, DeckCard>();
  const uniqueCardsByNorm = new Map<string, DeckCard>();
  for (const c of allCards) {
    const norm = normalizeCardName(c.name);
    if (!uniqueCardsByNorm.has(norm)) uniqueCardsByNorm.set(norm, c);
    nameMap.set(norm, c);
    if (norm.includes('//')) nameMap.set(norm.split('//')[0].trim(), c);
  }

  const gameChangers: string[] = [];
  const mldCards: string[] = [];
  const extraTurnCards: string[] = [];
  const tutors: string[] = [];
  const fastManaAndFree: string[] = [];

  for (const [norm, card] of uniqueCardsByNorm) {
    const frontNorm = norm.includes('//') ? norm.split('//')[0].trim() : norm;
    const text = (card.oracleText || '').toLowerCase();
    if (gcSet.has(norm) || gcSet.has(frontNorm)) gameChangers.push(card.name);

    // MLD: curated list + oracle regex fallback
    if (
      MASS_LAND_DENIAL.has(norm) ||
      MASS_LAND_DENIAL.has(frontNorm) ||
      /destroy all lands|each player sacrifices .* lands|lands don't untap during/.test(text)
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

    // Non-Land Tutors: curated list + oracle regex fallback
    if (
      FAST_TUTORS.has(norm) ||
      FAST_TUTORS.has(frontNorm) ||
      (/search your library for (a|an|up to) /.test(text) && !/search your library for (a |up to .*)?(basic )?(forest|plains|island|swamp|mountain|land)/.test(text))
    ) {
      tutors.push(card.name);
    }

    if (FAST_MANA_AND_FREE_SPELLS.has(norm) || FAST_MANA_AND_FREE_SPELLS.has(frontNorm)) {
      fastManaAndFree.push(card.name);
    }
  }

  const twoCardCombos: CommanderBracketReport['twoCardCombos'] = [];
  for (const [a, b, desc, tier] of KNOWN_TWO_CARD_COMBOS) {
    if (nameMap.has(a) && nameMap.has(b)) {
      twoCardCombos.push({
        cards: [nameMap.get(a)!.name, nameMap.get(b)!.name],
        description: desc,
        tier,
      });
    }
  }

  const hasCedhCombo = twoCardCombos.some((c) => c.tier === 'cedh');
  const hasEarlyCombo = twoCardCombos.some((c) => c.tier === 'early' || c.tier === 'cedh');
  const nonLands = allCards.filter((c) => !isLandCard(c.typeLine));
  const avgCmc =
    nonLands.length > 0
      ? nonLands.reduce((s, c) => s + Number(c.cmc || 0) * (c.qty || 1), 0) /
        nonLands.reduce((s, c) => s + (c.qty || 1), 0)
      : 3;

  const reasons: string[] = [];
  const downgradeTips: string[] = [];
  let bracket: 1 | 2 | 3 | 4 | 5 = 2;

  if (
    (gameChangers.length >= 6 && tutors.length >= 4 && hasCedhCombo && avgCmc <= 2.4) ||
    (gameChangers.length >= 8 && fastManaAndFree.length >= 6 && avgCmc <= 2.3)
  ) {
    bracket = 5;
    reasons.push(
      `${gameChangers.length} Game Changers + ${fastManaAndFree.length} Fast Mana/Free Spells + combo cEDH e curva ultra-bassa (${avgCmc.toFixed(2)}).`
    );
    downgradeTips.push('Rimuovi le combo di chiusura turno 2–4 (es. Thassa’s Oracle) per scendere a Bracket 4.');
  } else if (
    gameChangers.length >= 4 ||
    mldCards.length > 0 ||
    extraTurnCards.length >= 2 ||
    hasEarlyCombo ||
    tutors.length >= 5
  ) {
    bracket = 4;
    if (gameChangers.length >= 4) {
      reasons.push(`${gameChangers.length} Game Changers (limite Bracket 3: max 3).`);
      downgradeTips.push(`Taglia almeno ${gameChangers.length - 3} Game Changer (${gameChangers.slice(3).join(', ')}) per rientrare in Bracket 3.`);
    }
    if (mldCards.length > 0) {
      reasons.push(`Contiene Mass Land Denial (${mldCards.join(', ')}).`);
      downgradeTips.push(`Rimuovi le carte MLD (${mldCards.join(', ')}) per giocare in Bracket 3 o 2.`);
    }
    if (extraTurnCards.length >= 2) {
      reasons.push(`Catene di turni extra rilevate (${extraTurnCards.length} carte).`);
      downgradeTips.push('Mantieni al massimo 1 carta di turno extra per scendere a Bracket 3.');
    }
    if (hasEarlyCombo) {
      reasons.push('Contiene combo a 2 carte veloci (early-game).');
      downgradeTips.push('Separa almeno un pezzo delle combo a 2 carte veloci per scendere a Bracket 3.');
    }
    if (tutors.length >= 5) {
      reasons.push(`Alta densità di tutori non-terra (${tutors.length}).`);
      downgradeTips.push('Riduci i tutori non-terra sotto 4 per allinearti a Bracket 3.');
    }
  } else if (
    gameChangers.length >= 1 ||
    twoCardCombos.length > 0 ||
    tutors.length >= 2 ||
    extraTurnCards.length >= 1 ||
    fastManaAndFree.length >= 4
  ) {
    bracket = 3;
    if (gameChangers.length >= 1) {
      reasons.push(`${gameChangers.length} Game Changer (entro il limite di 3 per Bracket 3).`);
      downgradeTips.push(`Togli ${gameChangers.join(', ')} per scendere a Bracket 2 (Core/Precon).`);
    }
    if (twoCardCombos.length > 0) {
      reasons.push(`${twoCardCombos.length} combo a 2 carte da late-game.`);
      downgradeTips.push('Rimuovi le combo a 2 carte per giocare comodamente a tavoli Bracket 2.');
    }
    if (tutors.length >= 2) reasons.push(`${tutors.length} tutori non-terra presenti.`);
    if (extraTurnCards.length >= 1) reasons.push(`${extraTurnCards.length} carta turno extra senza catene.`);
    if (fastManaAndFree.length >= 4) reasons.push(`${fastManaAndFree.length} carte Fast Mana / Free Spells.`);
  } else if (avgCmc >= 3.6 && tutors.length === 0 && fastManaAndFree.length <= 1 && nonLands.length >= 10) {
    bracket = 1;
    reasons.push('Nessun Game Changer, nessun tutore veloce, nessuna combo a 2 carte e curva tematica rilassata.');
  } else {
    bracket = 2;
    reasons.push('Nessun Game Changer, niente MLD né combo a 2 carte: livello Core / Precon moderno.');
  }

  const metaByBracket: Record<
    1 | 2 | 3 | 4 | 5,
    { title: string; subtitle: string; pace: string; accentColor: string }
  > = {
    1: {
      title: 'Bracket 1 — Exhibition',
      subtitle: 'Tematico, ultra-casual, focus sull’espressione creativa',
      pace: '9+ turni',
      accentColor: '#38bdf8',
    },
    2: {
      title: 'Bracket 2 — Core',
      subtitle: 'Esperienza Commander classica / livello Precon moderno',
      pace: '8+ turni',
      accentColor: '#4ade80',
    },
    3: {
      title: 'Bracket 3 — Upgraded',
      subtitle: 'Potenziato (max 3 Game Changers, sinergie forti)',
      pace: '6–8 turni',
      accentColor: '#fbbf24',
    },
    4: {
      title: 'Bracket 4 — Optimized',
      subtitle: 'Alta potenza, niente limiti a Game Changers / MLD / combo',
      pace: '4–6 turni',
      accentColor: '#f97316',
    },
    5: {
      title: 'Bracket 5 — cEDH',
      subtitle: 'Commander competitivo orientato al metagame torneo',
      pace: '2–4 turni',
      accentColor: '#f43f5e',
    },
  };

  return {
    bracket,
    ...metaByBracket[bracket],
    reasons,
    downgradeTips,
    gameChangers,
    mldCards,
    extraTurnCards,
    tutors,
    fastManaAndFree,
    twoCardCombos,
    isLiveGcSynced: liveGameChangers !== null,
    gcDatabaseCount: gcSet.size,
  };
}

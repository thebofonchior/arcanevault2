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
// Full EDHPowerLevel + Playability Engine (v1 parity!)
// ============================================================

export interface CardPlayabilityRow {
  name: string;
  qty: number;
  cmc: number;
  manaCost: string;
  isLand: boolean;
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
  nonLandManaProducers: number;
  effectiveManaSources: number;
  totalNonLands: number;
  avgCmc: number;
  avgCmcWithLands: number;
  curveBuckets: Array<{ label: string; creatures: number; nonCreatures: number; total: number }>;
  curveBy4Types: Array<{ label: string; creature: number; instant: number; sorcery: number; other: number }>;
  typeBreakdown: Array<{ label: string; count: number }>;
  pipCounts: Record<'W' | 'U' | 'B' | 'R' | 'G' | 'C', number>;
  landSources: Record<'W' | 'U' | 'B' | 'R' | 'G' | 'C', number>;
  pipVsSourcePct: Array<{ colorKey: 'W' | 'U' | 'B' | 'R' | 'G'; pipPct: number; sourcePct: number }>;

  // Opening & land drops
  prob3LandsByT3: number;
  prob4LandsByT4: number;
  probFloodOpening: number;
  probScrewOpening: number;
  probKeepableOpening: number;

  // EDHPowerLevel 6-metric suite
  powerScore: number; // 1..10
  powerLabel: string;
  tippingPointCmc: number;
  efficiencyScore: number; // 1..10
  totalImpact: number;
  edhScore: number; // 0..1000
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

export function computeInteractiveFloodScrew(
  N: number,
  effectiveMana: number,
  missCount: number,
  targetLands: number,
  excessCount: number,
  excessTurn: number,
  onTheDraw = false
): { screwPct: number; sweetSpotPct: number; floodPct: number } {
  const safeN = Math.max(1, N);
  const K = Math.min(safeN, Math.round(effectiveMana));
  const extraDraw = onTheDraw ? 1 : 0;

  // Screw: drawing <= (targetLands - missCount) lands by turn targetLands
  const nScrew = Math.min(safeN, 6 + targetLands + extraDraw);
  const screwProb = hypergeomAtMost(safeN, K, nScrew, Math.max(0, targetLands - missCount));

  // Flood: drawing >= (excessTurn + excessCount) lands by excessTurn
  const nFlood = Math.min(safeN, 6 + excessTurn + extraDraw);
  const floodProb = hypergeomAtLeast(safeN, K, nFlood, excessTurn + excessCount);

  const screwPct = Math.round(screwProb * 1000) / 10;
  const floodPct = Math.round(floodProb * 1000) / 10;
  const sweetSpotPct = Math.max(0, Math.round((100 - screwPct - floodPct) * 10) / 10);
  return { screwPct, sweetSpotPct, floodPct };
}

function estimateManaColorSources(
  cards: DeckCard[],
  includeNonLandRamp: boolean
): {
  sources: Record<'W' | 'U' | 'B' | 'R' | 'G' | 'C', number>;
  nonLandProducers: number;
} {
  const sources = { W: 0, U: 0, B: 0, R: 0, G: 0, C: 0 };
  let nonLandProducers = 0;

  for (const c of cards) {
    const qty = c.qty || 1;
    const text = (c.oracleText || '').toLowerCase();
    const type = (c.typeLine || '').toLowerCase();
    const ci = c.colorIdentity || [];
    const land = isLandCard(c.typeLine);

    const isRampProducer =
      !land &&
      includeNonLandRamp &&
      Number(c.cmc || 0) <= 3 &&
      (/add \{/.test(text) || /add one mana of any/.test(text) || /search your library for.*land/.test(text));

    if (!land && !isRampProducer) continue;
    const weight = land ? qty : qty * 0.65;
    if (isRampProducer) nonLandProducers += qty;

    if (
      text.includes('add one mana of any color') ||
      text.includes('any color in your commander') ||
      normalizeCardName(c.name) === 'command tower' ||
      normalizeCardName(c.name) === 'exotic orchard' ||
      normalizeCardName(c.name) === 'city of brass' ||
      normalizeCardName(c.name) === 'mana confluence' ||
      normalizeCardName(c.name) === 'arcane signet'
    ) {
      sources.W += weight;
      sources.U += weight;
      sources.B += weight;
      sources.R += weight;
      sources.G += weight;
      continue;
    }

    let found = false;
    const checks: Array<[keyof typeof sources, RegExp, string]> = [
      ['W', /\{w\}|\bplains\b/, 'W'],
      ['U', /\{u\}|\bisland\b/, 'U'],
      ['B', /\{b\}|\bswamp\b/, 'B'],
      ['R', /\{r\}|\bmountain\b/, 'R'],
      ['G', /\{g\}|\bforest\b/, 'G'],
    ];
    for (const [k, rx, ciKey] of checks) {
      if (rx.test(text) || rx.test(type) || (land && ci.includes(ciKey))) {
        sources[k] += weight;
        found = true;
      }
    }
    if (!found || /\{c\}/.test(text)) {
      sources.C += weight;
    }
  }

  return { sources, nonLandProducers };
}

function estimateCardImpact(c: DeckCard): number {
  if (isLandCard(c.typeLine)) return 1.5;
  let score = 4.2;
  const role = inferCardStrategicRole(c);
  if (role === 'ramp' || role === 'draw') score += 2.2;
  else if (role === 'removal' || role === 'counter' || role === 'wipe') score += 1.9;
  else score += 1.2;

  const rar = (c.rarity || '').toLowerCase();
  if (rar === 'mythic') score += 1.4;
  else if (rar === 'rare') score += 0.9;
  else if (rar === 'uncommon') score += 0.4;

  const price = Number(c.priceEur || 0);
  if (price > 1) score += Math.min(2.8, Math.log10(price + 1) * 1.4);

  const cmc = Number(c.cmc || 0);
  if (cmc <= 2) score += 1.0;
  else if (cmc >= 6) score -= 0.4;

  return Math.round(Math.max(1, Math.min(12, score)) * 10) / 10;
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
  const onTheDraw = Boolean(options.onTheDraw);
  const includeNonLandRamp = options.includeNonLandRamp ?? true;

  const main = deck.mainboard || [];
  const allCards: DeckCard[] = [
    ...(deck.commander ? [deck.commander] : []),
    ...(deck.partnerCommander ? [deck.partnerCommander] : []),
    ...main,
  ];

  const totalDeckCards = main.reduce((s, c) => s + (c.qty || 1), 0);
  const N = Math.max(totalDeckCards, 1);

  let totalLands = 0;
  let totalNonLands = 0;
  let cmcSum = 0;

  const curveMap = new Map<number, { creatures: number; nonCreatures: number }>();
  const curve4Map = new Map<number, { creature: number; instant: number; sorcery: number; other: number }>();
  const impactCmcMap = new Map<number, number>();
  for (let i = 0; i <= 7; i++) {
    curveMap.set(i, { creatures: 0, nonCreatures: 0 });
    curve4Map.set(i, { creature: 0, instant: 0, sorcery: 0, other: 0 });
    impactCmcMap.set(i, 0);
  }

  const typeMap = new Map<string, number>();
  const pipCounts = { W: 0, U: 0, B: 0, R: 0, G: 0, C: 0 };

  let rampCount = 0;
  let drawCount = 0;
  let removalCount = 0;
  let counterCount = 0;
  let boardWipeCount = 0;
  let totalImpact = 0;

  for (const c of allCards) {
    const qty = c.qty || 1;
    const typeLabel = getPrimaryCardTypeLabel(c.typeLine);
    typeMap.set(typeLabel, (typeMap.get(typeLabel) || 0) + qty);

    if (isLandCard(c.typeLine)) {
      totalLands += qty;
    } else {
      totalNonLands += qty;
      const cmc = Math.max(0, Math.round(Number(c.cmc || 0)));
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

      const imp = estimateCardImpact(c);
      totalImpact += imp * qty;
      impactCmcMap.set(bucket, (impactCmcMap.get(bucket) || 0) + imp * qty);

      const pips = parseColoredManaPips(c.manaCost);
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

  const { sources: landSources, nonLandProducers } = estimateManaColorSources(main, includeNonLandRamp);
  const effectiveManaSources = Math.round((totalLands + (includeNonLandRamp ? nonLandProducers * 0.65 : 0)) * 10) / 10;

  const avgCmc = totalNonLands > 0 ? cmcSum / totalNonLands : 0;
  const avgCmcWithLands = allCards.length > 0 ? cmcSum / Math.max(1, totalLands + totalNonLands) : 0;

  const extraDraw = onTheDraw ? 1 : 0;
  const Kmana = Math.min(N, Math.round(effectiveManaSources));
  const prob3LandsByT3 = hypergeomAtLeast(N, Kmana, Math.min(N, 9 + extraDraw), 3) * 100;
  const prob4LandsByT4 = hypergeomAtLeast(N, Kmana, Math.min(N, 10 + extraDraw), 4) * 100;
  const probFloodOpening = hypergeomAtLeast(N, totalLands, Math.min(N, 7), 5) * 100;
  const probScrewOpening =
    (hypergeomExact(N, totalLands, Math.min(N, 7), 0) +
      hypergeomExact(N, totalLands, Math.min(N, 7), 1)) *
    100;
  const probKeepableOpening =
    (hypergeomExact(N, totalLands, Math.min(N, 7), 2) +
      hypergeomExact(N, totalLands, Math.min(N, 7), 3) +
      hypergeomExact(N, totalLands, Math.min(N, 7), 4)) *
    100;

  // Tipping Point (CMC reaching >= 65% cumulative non-land Impact)
  let cumImp = 0;
  let tippingPointCmc = 4;
  for (let i = 0; i <= 7; i++) {
    cumImp += impactCmcMap.get(i) || 0;
    if (totalImpact > 0 && cumImp / totalImpact >= 0.65) {
      tippingPointCmc = i;
      break;
    }
  }

  // Per-card Playability Table
  const cardRows: CardPlayabilityRow[] = [];
  const scatterPoints: DeckPlayabilityReport['scatterPoints'] = [];
  let probSum = 0;
  let probWeight = 0;

  for (const c of main) {
    const land = isLandCard(c.typeLine);
    const cmc = Math.max(0, Math.round(Number(c.cmc || 0)));
    const turnTarget = Math.max(1, cmc);
    const cardsSeen = Math.min(N, 6 + turnTarget + extraDraw);
    const pips = parseColoredManaPips(c.manaCost);
    const imp = estimateCardImpact(c);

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
      const landProb = cmc === 0 ? 1 : hypergeomAtLeast(N, Kmana, cardsSeen, cmc);
      let colorProb = 1;
      for (const col of ['W', 'U', 'B', 'R', 'G'] as const) {
        if (pips[col] > 0) {
          const pCol = hypergeomAtLeast(
            N,
            Math.min(N, Math.round(landSources[col])),
            cardsSeen,
            Math.ceil(pips[col])
          );
          colorProb *= pCol;
        }
      }
      combined = Math.round(landProb * colorProb * 1000) / 10;
      probSum += combined * (c.qty || 1);
      probWeight += c.qty || 1;

      scatterPoints.push({
        x: Math.min(7, cmc),
        y: imp,
        label: c.name,
        color: combined >= 78 ? '#34d399' : combined >= 58 ? '#fbbf24' : '#f43f5e',
      });
    }

    const probDrawByTurn = Math.round(hypergeomAtLeast(N, c.qty || 1, cardsSeen, 1) * 1000) / 10;
    const status: CardPlayabilityRow['status'] =
      combined >= 78 ? 'ottima' : combined >= 58 ? 'buona' : 'rischiosa';

    cardRows.push({
      name: c.name,
      qty: c.qty || 1,
      cmc,
      manaCost: c.manaCost || '',
      isLand: land,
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

  // EDHPowerLevel derived metrics
  const efficiencyScore =
    Math.round(
      Math.max(1, Math.min(10, 10 - Math.max(0, avgCmc - 1.8) * 1.9 + (avgOnCurveProb - 65) * 0.04)) *
        10
    ) / 10;

  let powerRaw = 3.8 + efficiencyScore * 0.28 + (totalImpact / Math.max(1, totalNonLands)) * 0.35;
  if (rampCount >= 10) powerRaw += 0.6;
  if (drawCount >= 10) powerRaw += 0.6;
  if (removalCount + counterCount >= 10) powerRaw += 0.5;
  const powerScore = Math.max(1, Math.min(10, Math.round(powerRaw * 10) / 10));
  const edhScore = Math.round(powerScore * 100);
  const powerLabel =
    powerScore >= 8.5
      ? 'Competitivo / cEDH'
      : powerScore >= 7
      ? 'Ottimizzato / High Power'
      : powerScore >= 5.5
      ? 'Focalizzato / Upgraded'
      : 'Casual / Precon';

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
      probTurn3: Math.round(hypergeomAtLeast(N, count, Math.min(N, 10), 1) * 1000) / 10,
      probTurn5: Math.round(hypergeomAtLeast(N, count, Math.min(N, 12), 1) * 1000) / 10,
      probTurn8: Math.round(hypergeomAtLeast(N, count, Math.min(N, 15), 1) * 1000) / 10,
    }))
    .sort((a, b) => b.count - a.count);

  const totalColoredPips = Math.max(1, pipCounts.W + pipCounts.U + pipCounts.B + pipCounts.R + pipCounts.G);
  const totalColoredSources = Math.max(
    1,
    landSources.W + landSources.U + landSources.B + landSources.R + landSources.G
  );
  const pipVsSourcePct = (['W', 'U', 'B', 'R', 'G'] as const)
    .filter((k) => pipCounts[k] > 0 || landSources[k] > 0)
    .map((k) => ({
      colorKey: k,
      pipPct: (pipCounts[k] / totalColoredPips) * 100,
      sourcePct: (landSources[k] / totalColoredSources) * 100,
    }));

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
    nonLandManaProducers: nonLandProducers,
    effectiveManaSources,
    totalNonLands,
    avgCmc: Math.round(avgCmc * 100) / 100,
    avgCmcWithLands: Math.round(avgCmcWithLands * 100) / 100,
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
    totalImpact: Math.round(totalImpact * 10) / 10,
    edhScore,
    avgOnCurveProb,
    impactByCmc: Array.from(impactCmcMap.entries()).map(([cmc, imp]) => ({
      label: cmc === 7 ? '7+' : String(cmc),
      impact: Math.round(imp * 10) / 10,
      isTipping: cmc === tippingPointCmc,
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
    'stitch in time', 'plea for power', 'timesifter', 'uggin\'s nexus', 'lighthouse chronologist',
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
  for (const c of allCards) {
    const norm = normalizeCardName(c.name);
    nameMap.set(norm, c);
    if (norm.includes('//')) nameMap.set(norm.split('//')[0].trim(), c);
  }

  const gameChangers: string[] = [];
  const mldCards: string[] = [];
  const extraTurnCards: string[] = [];
  const tutors: string[] = [];
  const fastManaAndFree: string[] = [];

  for (const [norm, card] of nameMap) {
    const text = (card.oracleText || '').toLowerCase();
    if (gcSet.has(norm)) gameChangers.push(card.name);

    // MLD: curated list + oracle regex fallback
    if (
      MASS_LAND_DENIAL.has(norm) ||
      /destroy all lands|each player sacrifices .* lands|lands don't untap during/.test(text)
    ) {
      mldCards.push(card.name);
    }

    // Extra Turns: curated list + oracle regex fallback
    if (EXTRA_TURNS.has(norm) || /take an extra turn after this one|take two extra turns/.test(text)) {
      extraTurnCards.push(card.name);
    }

    // Non-Land Tutors: curated list + oracle regex fallback
    if (
      FAST_TUTORS.has(norm) ||
      (/search your library for (a|an|up to) /.test(text) && !/search your library for (a |up to .*)?(basic )?(forest|plains|island|swamp|mountain|land)/.test(text))
    ) {
      tutors.push(card.name);
    }

    if (FAST_MANA_AND_FREE_SPELLS.has(norm)) {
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

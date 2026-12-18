import type { DeckCard, DeckFormat, DeckRecord } from '../types/mtg';
import {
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

/** Latest MTG B&R / Commander Brackets & Game Changers ruleset epoch */
export const LEGALITY_EPOCH = '2026-12-14';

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
    for (const cmd of cmds) {
      for (const c of extractSingleCardColorIdentity(cmd)) {
        s.add(c);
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
  const upToMatch = text.match(/a deck can have up to (seven|nine|\d+) cards named/);
  if (upToMatch) {
    const w = upToMatch[1];
    if (w === 'seven') return 7;
    if (w === 'nine') return 9;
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

export function getCardLegalityIssues(card: DeckCard, deck: DeckRecord): CardLegalityIssue {
  const rule = getFormatRule(deck.format);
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
  }

  let banned = false;
  let notLegal = false;
  let restricted = false;
  if (rule.scryfallKey && card.legalities) {
    const st = card.legalities[rule.scryfallKey];
    if (st === 'banned') banned = true;
    else if (st === 'not_legal') notLegal = true;
    else if (st === 'restricted') restricted = true;
  }

  const maxAllowed = restricted ? 1 : getCardMaxCopiesOverride(card, rule.maxCopies);
  const safeQty = Math.max(1, Math.round(Number(card.qty) || 1));
  const tooManyCopies = safeQty > maxAllowed;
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

function validatePartnerPairing(primary: DeckCard, partner: DeckCard, format: DeckFormat): string | null {
  if (format === 'Oathbreaker') return null; // Signature Spell checked separately
  const ot1 = (primary.oracleText || '').toLowerCase();
  const ot2 = (partner.oracleText || '').toLowerCase();
  const tl1 = (primary.typeLine || '').split('//')[0].toLowerCase();
  const tl2 = (partner.typeLine || '').split('//')[0].toLowerCase();
  // Unhydrated oracle text: avoid false positives when card text hasn't been synced yet
  if (!ot1 || !ot2) return null;

  // Evaluate ALL valid pairing mechanisms before returning an error
  // (fixes cards with multiple partner abilities like Amy Pond: "Partner with Rory Williams" + "Doctor's companion")

  // 1. Choose a Background + Legendary Enchantment — Background
  const isBg1 = tl1.includes('background');
  const isBg2 = tl2.includes('background');
  if (isBg1 && !isBg2 && ot2.includes('choose a background')) return null;
  if (isBg2 && !isBg1 && ot1.includes('choose a background')) return null;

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

  // 4. Friends forever
  if (/\bfriends forever\b/.test(ot1) && /\bfriends forever\b/.test(ot2)) return null;

  // 5. Doctor's companion + exact Time Lord Doctor (CR 702.124m)
  const hasDocComp1 = /doctor['’]s companion/.test(ot1);
  const hasDocComp2 = /doctor['’]s companion/.test(ot2);
  const isDoctor1 = isExactTimeLordDoctor(tl1, ot1);
  const isDoctor2 = isExactTimeLordDoctor(tl2, ot2);
  if ((hasDocComp1 && isDoctor2) || (hasDocComp2 && isDoctor1)) return null;

  // 6. Variant Partner—<Tag> (e.g., Partner—Character select, Partner—Survivors, Partner—Father & son)
  const var1 = ot1.match(/\bpartner[—-]([^\n(]+?)(?:\s*\(|\n|$)/m)?.[1]?.trim().replace(/\s+/g, ' ');
  const var2 = ot2.match(/\bpartner[—-]([^\n(]+?)(?:\s*\(|\n|$)/m)?.[1]?.trim().replace(/\s+/g, ' ');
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
  cmd: Pick<DeckCard, 'name' | 'typeLine' | 'oracleText' | 'power' | 'toughness' | 'rarity' | 'scryfallId' | 'layout'>,
  format: DeckFormat,
  isPartnerSlot = false,
  hasPrimaryCommander = false
): boolean {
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
  const hasHydratedStatMeta = Boolean(cmd.scryfallId || cmd.layout || cmd.power !== undefined || cmd.toughness !== undefined);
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
    // PDH: Any uncommon creature (legendary or non-legendary) is legal as Commander
    if (isPartnerSlot && isBg && hasPrimaryCommander) {
      return !cmd.rarity || cmd.rarity === 'uncommon';
    }
    return isCreature && (!cmd.rarity || cmd.rarity === 'uncommon');
  }
  if (format === 'Brawl' || format === 'Historic Brawl') {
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

  const safeQtyOf = (c: DeckCard) => Math.max(1, Math.round(Number(c.qty) || 1));
  const cmdCount = (deck.commander ? 1 : 0) + (deck.partnerCommander ? 1 : 0);
  const mainCount = (deck.mainboard || []).reduce((s, c) => s + safeQtyOf(c), 0) + cmdCount;
  const sideCount = (deck.sideboard || []).reduce((s, c) => s + safeQtyOf(c), 0);

  if (rule.requiresCommander && cmdCount === 0) {
    errors.push(`Manca il Comandante (richiesto in formato ${deck.format}).`);
  }
  if (deck.format === 'Oathbreaker' && deck.commander && !deck.partnerCommander) {
    errors.push('Manca la Signature Spell (Istantaneo o Stregoneria richiesto in formato Oathbreaker).');
  }
  if (rule.requiresCommander) {
    const checkCommanderEligibility = (
      cmd: DeckCard | null | undefined,
      label: string,
      isPartnerSlot: boolean
    ) => {
      if (!cmd) return;
      const ok = isCardEligibleAsCommander(cmd, deck.format, isPartnerSlot, Boolean(deck.commander));
      if (!ok) {
        errors.push(
          deck.format === 'Oathbreaker' && isPartnerSlot
            ? `Signature Spell "${cmd.name}" deve essere un Istantaneo o una Stregoneria in formato Oathbreaker.`
            : `${label} "${cmd.name}" non è un Comandante legale per il formato ${deck.format}.`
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
  if (sideCount > rule.maxSideboard) {
    const companionCard =
      rule.requiresCommander &&
      sideCount === 1 &&
      (deck.sideboard || []).length === 1 &&
      /\bcompanion\s*[—-]/i.test(deck.sideboard[0]?.oracleText || '')
        ? deck.sideboard[0]
        : null;
    if (companionCard) {
      const compNorm = normalizeCardName(companionCard.name);
      // Feb 9, 2026 WotC B&R: Lutri, the Spellchaser is legal in the 99 / Command Zone, but BANNED AS COMPANION in Commander
      if (deck.format === 'Commander' && compNorm === 'lutri, the spellchaser') {
        errors.push(
          'Lutri, the Spellchaser è legale nel mainboard o come Comandante (unban 9 Feb 2026), ma è BANDITO come Companion in Commander.'
        );
      }
      // CR 903.5a: Yorion requires 20 extra cards above starting deck size, impossible in exact-size formats (Commander/Brawl/Oathbreaker)
      if (rule.exactMain && compNorm === 'yorion, sky nomad') {
        errors.push(
          `Yorion, Sky Nomad non è legale come Companion in ${deck.format} (CR 903.5a: il mazzo deve avere esattamente ${rule.exactMain} carte).`
        );
      }
    } else {
      if (!rule.requiresCommander && deck.format !== 'Casual') {
        errors.push(`Sideboard ha ${sideCount} carte (massimo ${rule.maxSideboard} in ${deck.format}).`);
      } else {
        warnings.push(`Sideboard ha ${sideCount} carte (massimo ${rule.maxSideboard} in ${deck.format}).`);
      }
    }
  }

  const copyCounts = new Map<string, { name: string; qty: number; maxAllowed: number; restricted: boolean }>();
  const allPlayed = [
    ...(deck.commander ? [deck.commander] : []),
    ...(deck.partnerCommander ? [deck.partnerCommander] : []),
    ...(deck.mainboard || []),
    ...(deck.sideboard || []),
  ];

  // Build front-face canonical map so DFC full names ("Fable // Reflection") and front-face names ("Fable") share copy counts
  const frontFaceToFull = new Map<string, string>();
  for (const c of allPlayed) {
    const full = normalizeCardName(c.name);
    if (full.includes('//') && c.layout !== 'split') {
      const front = full.split('//')[0].trim();
      if (front && !frontFaceToFull.has(front)) frontFaceToFull.set(front, full);
    }
  }

  let colorOffenders = 0;
  let bannedCount = 0;
  let notLegalCount = 0;

  for (const c of allPlayed) {
    const rawNorm = normalizeCardName(c.name);
    const k = frontFaceToFull.get(rawNorm) || rawNorm;
    const issue = getCardLegalityIssues(c, deck);
    const cardMax = issue.restricted ? 1 : getCardMaxCopiesOverride(c, rule.maxCopies);
    if (!copyCounts.has(k)) {
      copyCounts.set(k, { name: c.name, qty: 0, maxAllowed: cardMax, restricted: Boolean(issue.restricted) });
    }
    const entry = copyCounts.get(k)!;
    entry.qty += safeQtyOf(c);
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
  'krosan verge': { producer: ['W', 'G', 'C'] },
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

function getCardProducedColors(
  c: DeckCard,
  deckColors: Set<string>,
  hasExplicitIdentity = false
): Array<'W' | 'U' | 'B' | 'R' | 'G' | 'C'> {
  const ov = getEdhplOverride(c.name);
  if (ov?.producer) {
    if (deckColors.size > 0 || hasExplicitIdentity) {
      return ov.producer.filter((col) => col === 'C' || deckColors.has(col));
    }
    return ov.producer;
  }

  const extractFetchedLandColors = (
    landText: string
  ): Array<'W' | 'U' | 'B' | 'R' | 'G'> => {
    // Exclude land-destruction lands that let players search a replacement basic (Demolition Field, Field of Ruin, Ghost Quarter)
    if (/\bdestroy target (?:nonbasic )?land\b/.test(landText)) return [];
    const searchMatch = landText.match(/search your library for (?:a|an|up to two) ([^.\n]+)/);
    if (!searchMatch) return [];
    const clause = searchMatch[1];
    const allowColor = (col: 'W' | 'U' | 'B' | 'R' | 'G') =>
      !(deckColors.size > 0 || hasExplicitIdentity) || deckColors.has(col);
    const specific: Array<'W' | 'U' | 'B' | 'R' | 'G'> = [];
    if (/\bplains\b/.test(clause) && allowColor('W')) specific.push('W');
    if (/\bisland\b/.test(clause) && allowColor('U')) specific.push('U');
    if (/\bswamp\b/.test(clause) && allowColor('B')) specific.push('B');
    if (/\bmountain\b/.test(clause) && allowColor('R')) specific.push('R');
    if (/\bforest\b/.test(clause) && allowColor('G')) specific.push('G');
    if (specific.length > 0) return specific;
    if (/\bbasic land\b/.test(clause)) {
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
    // Exclude one-shot self-sac mana rocks (Lotus Petal) and creature-sac altars (Ashnod's/Phyrexian Altar)
    // unless the permanent also has a repeatable tap/triggered mana ability.
    const lines = rawText.split('\n').map((l) => l.trim()).filter(Boolean);
    const hasRepeatableManaAdd = lines.some(
      (line) =>
        /\badd\s+(?:\{|one|two|three|x|\d+|an additional)/.test(line) &&
        !/\bsacrifice\b[^:]*:\s*add\b/.test(line)
    );
    if (hasRepeatableManaAdd) return true;
    if (lines.some((line) => /\bsacrifice\b[^:]*:\s*add\b/.test(line))) return false;
    // Treasure-only triggers without direct mana-add (e.g. Ragavan, Smothering Tithe) are NOT reliable fixing sources
    if (/treasure token/.test(rawText)) return false;
    return true;
  })();

  if (!isLand && !isNonLandPermanentSource) {
    return [];
  }

  // Prefer official Scryfall produced_mana when NON-EMPTY (filtered by deck identity so rainbow sources
  // never inflate off-color percentages). When Scryfall omits produced_mana (mapped to `[]` for conditional
  // producers like Exotic Orchard, Reflecting Pool, Nykthos, Cabal Coffers, or Capenna fetches), fall through
  // to oracle-text analysis (which still returns `[]` for non-mana lands like Maze of Ith / Dark Depths).
  if (Array.isArray(c.producedMana) && c.producedMana.length > 0) {
    const valid = c.producedMana.filter((x): x is 'W' | 'U' | 'B' | 'R' | 'G' | 'C' =>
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
  const norm = normalizeCardName(c.name);

  const isManaProducer =
    land ||
    /add \{/.test(text) ||
    /add one mana of any/.test(text) ||
    /add two mana of any/.test(text) ||
    /add [a-z0-9]+ mana of (?:any|the chosen|that) color/.test(text);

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
      const outSet = new Set<'W' | 'U' | 'B' | 'R' | 'G' | 'C'>(fetchedColors);
      if (/add[^.\n]*\{c\}/.test(text)) outSet.add('C');
      return Array.from(outSet);
    }
  }

  const out: Array<'W' | 'U' | 'B' | 'R' | 'G' | 'C'> = [];
  const checks: Array<['W' | 'U' | 'B' | 'R' | 'G', RegExp, RegExp, string]> = [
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

  for (const c of cards) {
    const qty = c.qty || 1;
    const land = isLandOrMdfcLand(c);
    if (!land && !includeNonLandRamp) continue;

    const produced = getCardProducedColors(c, deckColors, hasExplicitIdentity);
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

function getEffectiveCmc(c: DeckCard): number {
  if (isLandOrMdfcLand(c)) return 0;
  const ov = getEdhplOverride(c.name);
  if (ov?.cmc !== undefined) return ov.cmc;
  // For Split cards (e.g. Wear // Tear), Scryfall's `cmc` is the sum of both halves,
  // while players cast the cheaper half on curve — EXCEPT Aftermath splits (only front half is castable from hand).
  if (c.layout === 'split' && c.manaCost && c.manaCost.includes('//')) {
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

function getPrimarySpellManaCost(c: Pick<DeckCard, 'manaCost' | 'layout' | 'oracleText'>): string {
  const manaCost = c.manaCost || '';
  if (!manaCost.includes('//')) return manaCost;
  const halves = manaCost.split('//').map((h) => h.trim()).filter(Boolean);
  if (halves.length === 2 && c.layout === 'split' && !/\baftermath\b/i.test(c.oracleText || '')) {
    return computeManaCostMv(halves[0]) <= computeManaCostMv(halves[1]) ? halves[0] : halves[1];
  }
  return halves[0] || manaCost;
}

function parseFrontFaceManaPips(
  manaCost?: string,
  layout?: string,
  oracleText?: string
): Record<'W' | 'U' | 'B' | 'R' | 'G' | 'C', number> {
  if (!manaCost) return { W: 0, U: 0, B: 0, R: 0, G: 0, C: 0 };
  const primary = getPrimarySpellManaCost({ manaCost, layout, oracleText });
  return parseColoredManaPips(primary);
}

/** Extract strict (non-Phyrexian, non-twobrid) colored & {C} pips + non-Phyrexian hybrid pairs for castability math */
function parseCastabilityRequirements(manaCost?: string): {
  strictPips: Record<'W' | 'U' | 'B' | 'R' | 'G' | 'C', number>;
  hybridGroups: Map<string, { c1: 'W' | 'U' | 'B' | 'R' | 'G' | 'C'; c2: 'W' | 'U' | 'B' | 'R' | 'G' | 'C'; count: number }>;
  requiredLandsCmcReduction: number;
} {
  const strictPips = { W: 0, U: 0, B: 0, R: 0, G: 0, C: 0 };
  const hybridGroups = new Map<string, { c1: 'W' | 'U' | 'B' | 'R' | 'G' | 'C'; c2: 'W' | 'U' | 'B' | 'R' | 'G' | 'C'; count: number }>();
  let requiredLandsCmcReduction = 0;
  if (!manaCost) return { strictPips, hybridGroups, requiredLandsCmcReduction };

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
      // Twobrid ({2/W}) can be paid with generic {2} -> no strict colored pip required
      if (parts.includes('2')) continue;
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
  return { strictPips, hybridGroups, requiredLandsCmcReduction };
}

function recommendedSourcesForPips(pips: number, turn: number, deckSize: number): number {
  if (pips <= 0) return 0;
  // Extended Frank Karsten table (turns 1–6, 1–4 pips) scaled for 60 or 99-card deck
  const scale = deckSize / 60;
  const clampedTurn = Math.max(1, Math.min(6, Math.round(turn)));
  let base: number;
  if (pips === 1) {
    base = [0, 14, 13, 11, 10, 9, 8][clampedTurn];
  } else if (pips === 2) {
    base = [0, 22, 20, 18, 16, 15, 13][clampedTurn];
  } else if (pips === 3) {
    base = [0, 26, 24, 23, 20, 19, 17][clampedTurn];
  } else {
    base = [0, 29, 27, 25, 23, 21, 20][clampedTurn];
  }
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

  const safeQty = (c: DeckCard) => Math.max(1, Math.round(Number(c.qty) || 1));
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
      // MDFC spell//lands also contribute their front spell's pips & strategic roles (parity with deckBalance.ts)
      if (isModalDfcLandHeuristic(c)) {
        const mdfcPips = parseFrontFaceManaPips(c.manaCost, c.layout, c.oracleText);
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

      const pips = parseFrontFaceManaPips(c.manaCost, c.layout, c.oracleText);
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
  const effectiveManaSources = Math.round((totalLandsInLibrary + (includeNonLandRamp ? nonLandProducers : 0)) * 10) / 10;

  const avgCmc = totalNonLands > 0 ? cmcSum / totalNonLands : 0;
  const avgCmcWithLands = allCards.length > 0 ? cmcSum / Math.max(1, totalLands + totalNonLands) : 0;
  const commanderCmc = commanders.reduce((m, c) => Math.max(m, getEffectiveCmc(c)), 0);

  const baseHand = onTheDraw ? 7 : 6;
  const Klands = Math.min(N, totalLandsInLibrary);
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

  const producerMeta = Array.from(cardProducedMap.entries()).map(([prodCard, prodSet]) => ({
    card: prodCard,
    isLand: isLandOrMdfcLand(prodCard),
    cmc: getEffectiveCmc(prodCard),
    qty: safeQty(prodCard),
    prodSet,
  }));

  for (const { card: c, isCmd } of evalCards) {
    const land = isLandOrMdfcLand(c);
    const cmc = getEffectiveCmc(c);
    const primaryCost = getPrimarySpellManaCost(c);
    const pips = parseFrontFaceManaPips(c.manaCost, c.layout, c.oracleText);
    const { strictPips, hybridGroups, requiredLandsCmcReduction } = parseCastabilityRequirements(primaryCost);
    const effectiveManaNeeded = Math.max(0, cmc - requiredLandsCmcReduction);
    // For Phyrexian spells (e.g. Dismember {1}{B/P}{B/P}), effective turn target reflects actual mana paid (T1, not T3)
    const turnTarget = Math.max(1, requiredLandsCmcReduction > 0 && effectiveManaNeeded > 0 ? effectiveManaNeeded : cmc);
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
    // Recommend colored sources using strict (non-Phyrexian) pips so Dismember doesn't demand 20 black sources
    const colorSourcesRec = {
      W: recommendedSourcesForPips(Math.ceil(strictPips.W), turnTarget, N),
      U: recommendedSourcesForPips(Math.ceil(strictPips.U), turnTarget, N),
      B: recommendedSourcesForPips(Math.ceil(strictPips.B), turnTarget, N),
      R: recommendedSourcesForPips(Math.ceil(strictPips.R), turnTarget, N),
      G: recommendedSourcesForPips(Math.ceil(strictPips.G), turnTarget, N),
    };

    if (!land) {
      if (
        effectiveManaNeeded === 0 &&
        ((getEdhplOverride(c.name)?.cmc === 0) ||
          (hybridGroups.size === 0 && Object.values(strictPips).every((v) => v === 0)))
      ) {
        combined = 100;
      } else {
        // Exclude non-land producers that cost >= turnTarget AND exclude this card itself from helping cast itself!
        // Also track mana-producing lands + 0-CMC fast mana separately from CMC>=1 ramp (which requires >=1 land/0-CMC source to cast!)
        let eligibleManaLands = 0;
        let eligibleZeroCmcNonLand = 0;
        let eligiblePaidNonLand = 0;
        const eligibleColorSources = { W: 0, U: 0, B: 0, R: 0, G: 0, C: 0 };
        const eligibleEntries: Array<{ qty: number; prodSet: Set<'W' | 'U' | 'B' | 'R' | 'G' | 'C'> }> = [];
        for (const pm of producerMeta) {
          if (!pm.isLand && pm.cmc >= turnTarget) continue;
          const availQty = !isCmd && pm.card === c ? Math.max(0, pm.qty - 1) : pm.qty;
          if (availQty <= 0) continue;
          if (pm.isLand) {
            eligibleManaLands += availQty;
          } else if (pm.cmc === 0) {
            eligibleZeroCmcNonLand += availQty;
          } else {
            eligiblePaidNonLand += availQty;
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
          Math.max(0, Math.round(eligibleManaLands + (includeNonLandRamp ? eligibleZeroCmcNonLand : 0)))
        );
        // Paid ramp (Llanowar Elves, Arcane Signet) cannot cast anything without >=1 bootstrap mana source.
        // Exact joint probability: P(L + R >= m ∧ L >= 1) = P(L + R >= m) - P(L = 0 ∧ R >= m),
        // which is guaranteed strictly monotonic (>= P(L >= m)) and exact for multivariate hypergeometric draws.
        const usablePaidRamp =
          includeNonLandRamp && zeroManaSources > 0
            ? Math.min(Math.max(0, drawPoolN - zeroManaSources), Math.max(0, Math.round(eligiblePaidNonLand)))
            : 0;
        const totalManaK = Math.min(drawPoolN, zeroManaSources + usablePaidRamp);
        let landProb =
          effectiveManaNeeded > 0 ? hypergeomAtLeast(drawPoolN, totalManaK, drawPoolSeen, effectiveManaNeeded) : 1;
        if (effectiveManaNeeded > 0 && usablePaidRamp > 0) {
          const nonManaPool = Math.max(0, drawPoolN - zeroManaSources - usablePaidRamp);
          const maxR = Math.min(usablePaidRamp, drawPoolSeen);
          let pZeroBootstrapAndEnoughRamp = 0;
          if (effectiveManaNeeded <= maxR) {
            const denom = logChoose(drawPoolN, drawPoolSeen);
            for (let r = effectiveManaNeeded; r <= maxR; r++) {
              const rem = drawPoolSeen - r;
              if (rem >= 0 && rem <= nonManaPool) {
                const lp = logChoose(usablePaidRamp, r) + logChoose(nonManaPool, rem) - denom;
                if (Number.isFinite(lp)) {
                  pZeroBootstrapAndEnoughRamp += Math.exp(lp);
                }
              }
            }
          }
          landProb = Math.max(0, Math.min(1, landProb - pZeroBootstrapAndEnoughRamp));
        }
        // If zero bootstrap sources exist, no paid non-land producer can produce colored mana either!
        if (zeroManaSources === 0) {
          for (const col of ['W', 'U', 'B', 'R', 'G', 'C'] as const) {
            eligibleColorSources[col] = 0;
          }
          eligibleEntries.length = 0;
        }

        const colorProbs: number[] = [];
        const requiredColors = new Set<'W' | 'U' | 'B' | 'R' | 'G' | 'C'>();
        let totalRequiredColoredPips = 0;

        for (const { c1, c2, count } of hybridGroups.values()) {
          requiredColors.add(c1);
          requiredColors.add(c2);
          totalRequiredColoredPips += count;
          // Exact union count without double-counting dual/rainbow lands
          let unionSources = 0;
          for (const entry of eligibleEntries) {
            if (entry.prodSet.has(c1) || entry.prodSet.has(c2)) {
              unionSources += entry.qty;
            }
          }
          colorProbs.push(hypergeomAtLeast(drawPoolN, Math.min(drawPoolN, unionSources), drawPoolSeen, count));
        }

        for (const col of ['W', 'U', 'B', 'R', 'G', 'C'] as const) {
          const req = Math.round(strictPips[col]);
          if (req > 0) {
            requiredColors.add(col);
            totalRequiredColoredPips += req;
            const pCol = hypergeomAtLeast(
              drawPoolN,
              Math.min(drawPoolN, Math.round(eligibleColorSources[col])),
              drawPoolSeen,
              req
            );
            colorProbs.push(pCol);
          }
        }

        // Simultaneous multi-pip upper bound: N distinct colored pips require at least N distinct mana sources capable of those colors
        let unionRequiredSources = 0;
        if (requiredColors.size > 1 && totalRequiredColoredPips > 1) {
          for (const entry of eligibleEntries) {
            for (const rc of requiredColors) {
              if (entry.prodSet.has(rc)) {
                unionRequiredSources += entry.qty;
                break;
              }
            }
          }
        }

        let rawProb = landProb;
        if (colorProbs.length === 1) {
          // Single color requirement is a strict subset of having enough mana sources -> exact Fréchet upper bound min(landProb, pCol)
          rawProb = Math.min(landProb, colorProbs[0]);
        } else if (colorProbs.length > 1) {
          if (unionRequiredSources < totalRequiredColoredPips) {
            rawProb = 0;
          } else {
            const unionBound = hypergeomAtLeast(
              drawPoolN,
              Math.min(drawPoolN, unionRequiredSources),
              drawPoolSeen,
              totalRequiredColoredPips
            );
            const multiColorProb = colorProbs.reduce((acc, p) => acc * p, 1);
            rawProb = Math.min(landProb, unionBound, multiColorProb);
          }
        }
        combined = Math.round(Math.max(0, Math.min(1, rawProb)) * 1000) / 10;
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
    'Mana Drain',
    'Narset, Parter of Veils',
    'Notion Thief',
    'Opposition Agent',
    'Orcish Bowmasters',
    'Sylvan Primordial',
    "Teferi's Protection",
    "Tergrid, God of Fright // Tergrid's Lantern",
    'The Tabernacle at Pendrell Vale',
  ],
  resource_advantage: [
    'Ad Nauseam',
    "Bolas's Citadel",
    'Field of the Dead',
    'Griselbrand',
    "Jeska's Will",
    'Necropotence',
    'Rhystic Study',
    'Seedborn Muse',
    'Smothering Tithe',
    'The One Ring',
  ],
  combo_pieces: [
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

const MASS_LAND_DENIAL = new Set(
  [
    'armageddon', 'ravages of war', 'catastrophe', 'jokulhaups', 'obliterate', 'decree of annihilation',
    'ruination', 'blood moon', 'magus of the moon', 'back to basics', 'winter orb', 'static orb',
    'stasis', 'sunder', 'wake of destruction', 'boil', 'boiling seas', 'choke', 'global ruin',
    'impending disaster', 'devastation', 'epicenter', 'fall of the thran', 'keldon firebombers',
    'tectonic break', 'thoughts of ruin', 'worldfire', 'cataclysm',
    'contamination', 'hall of gemstone', 'harbinger of the seas', 'price of glory',
    'vorinclex, voice of hunger', 'boom // bust', 'desolation angel', 'death cloud', 'pox',
    'winter moon', 'hokori, dust drinker', 'rising waters', 'mana breach', 'overburden', 'ward of bones',
  ].map(normalizeCardName)
);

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
            res = await fetch(url, { signal: timeout.signal });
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
          } else {
            await new Promise((r) => setTimeout(r, 85));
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

  for (const [norm, card] of uniqueCardsByNorm) {
    const frontNorm = getFrontFaceLookupKey(card.name, card.layout);
    const text = (card.oracleText || '').toLowerCase();
    if (card.legalities?.commander === 'banned') bannedCards.push(card.name);
    if (gcSet.has(norm) || gcSet.has(frontNorm)) {
      gameChangers.push(card.name);
      if (isPermanentFastManaGameChanger(card.name, card.layout)) {
        permanentFastManaGc.push(card.name);
      }
    }

    // MLD: curated list + oracle regex fallback
    if (
      MASS_LAND_DENIAL.has(norm) ||
      MASS_LAND_DENIAL.has(frontNorm) ||
      /destroy all lands|each player sacrifices .{0,40} lands|lands don't untap during|can't untap more than one (?:nonbasic )?land/.test(text)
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
          /search your library for (?:a|an|up to) /.test(clause) &&
          !/search your library for (?:a |an |up to [a-z0-9 ]+ )?(?:basic |snow |nonbasic )?(?:forest|plains|island|swamp|mountain|land|gate|desert|cave|locus|sphere|lair)\b/.test(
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
  const nonLandTotalQty = nonLands.reduce((s, c) => s + Math.max(1, c.qty || 1), 0);
  const avgCmc =
    nonLandTotalQty > 0
      ? nonLands.reduce((s, c) => s + getEffectiveCmc(c) * Math.max(1, c.qty || 1), 0) / nonLandTotalQty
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

  // Dec 14, 2026 WotC Official Brackets:
  // B5 Unlimited: >6 GC OR >3 Permanent Fast Mana GC OR MLD OR cEDH-density combo/fast-mana
  // B4 High-Power: 4–6 GC OR 1–3 Permanent Fast Mana GC OR any 2-card combo OR extra-turn chains (2+)
  // B3 Clash: 1–3 non-Fast-Mana GC (0 Permanent Fast Mana GC!) OR 3+ card spicy combo OR 1 extra turn OR >=4 fast mana/free spells
  // B1 Exhibition: 0 GC, 0 MLD, 0 combos, 0 extra turns, relaxed thematic curve (avg CMC >= 3.6, <=1 fast mana/free)
  // B2 Battlecruiser: 0 GC, 0 MLD, 0 2-card combos, 0 extra turns
  if (
    gameChangers.length >= 7 ||
    permanentFastManaGc.length >= 4 ||
    mldCards.length > 0 ||
    (gameChangers.length >= 6 && tutors.length >= 4 && hasCedhCombo && avgCmc <= 2.4) ||
    (gameChangers.length >= 8 && fastManaAndFree.length >= 6 && avgCmc <= 2.3)
  ) {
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
    if (hasCedhCombo && avgCmc <= 2.4 && gameChangers.length >= 6) {
      reasons.push(
        `Profilo Unlimited / cEDH: ${gameChangers.length} Game Changers, combo istantanea e curva ultra-bassa (${avgCmc.toFixed(2)}).`
      );
      downgradeTips.push('Rimuovi le combo cEDH di chiusura turno 2–4 (es. Thassa’s Oracle) per scendere a Bracket 4.');
    }
  } else if (
    gameChangers.length >= 4 ||
    permanentFastManaGc.length >= 1 ||
    hasTwoCardComboForB4 ||
    extraTurnCards.length >= 2 ||
    hasBannedCombo
  ) {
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
        reasons.push(
          `Contiene ${nonCasualTwoCardCombos.length} combo a 2 carte (dal 14/12/2026 consentite solo da Bracket 4 High-Power in su).`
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
  } else if (
    gameChangers.length >= 1 ||
    spicyMultiCardCount > 0 ||
    extraTurnCards.length >= 1 ||
    fastManaAndFree.length >= 4
  ) {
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
    if (fastManaAndFree.length >= 4) reasons.push(`${fastManaAndFree.length} carte Fast Mana / Free Spells.`);
  } else if (
    !hasBracket2LiveCombo &&
    avgCmc >= 3.6 &&
    fastManaAndFree.length <= 1 &&
    nonLands.length >= 10
  ) {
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

  const metaByBracket: Record<
    1 | 2 | 3 | 4 | 5,
    { title: string; subtitle: string; pace: string; accentColor: string }
  > = {
    1: {
      title: 'Bracket 1 — Exhibition',
      subtitle: 'Tematico, ultra-casual, focus sull’espressione creativa (0 GC, 0 combo 2 carte)',
      pace: '9+ turni',
      accentColor: '#38bdf8',
    },
    2: {
      title: 'Bracket 2 — Battlecruiser',
      subtitle: 'Commander classico incentrato sul board (0 GC, 0 Fast Mana GC, 0 combo 2 carte)',
      pace: '~8 turni',
      accentColor: '#4ade80',
    },
    3: {
      title: 'Bracket 3 — Clash',
      subtitle: 'Sinergico e reattivo (max 3 GC, 0 Permanent Fast Mana GC, 0 combo 2 carte, 0 MLD)',
      pace: '~7 turni',
      accentColor: '#fbbf24',
    },
    4: {
      title: 'Bracket 4 — High-Power',
      subtitle: 'Alta potenza controllata (max 6 GC, max 3 Permanent Fast Mana GC, combo 2 carte OK, 0 MLD)',
      pace: '~5 turni',
      accentColor: '#f97316',
    },
    5: {
      title: 'Bracket 5 — Unlimited',
      subtitle: 'Nessun limite (GC, Permanent Fast Mana, MLD, combo e cEDH tutti consentiti)',
      pace: 'Qualsiasi turno',
      accentColor: '#f43f5e',
    },
  };

  return {
    bracket,
    ...metaByBracket[bracket],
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

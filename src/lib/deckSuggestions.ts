import type { CardRecord, DeckCard, DeckRecord, PriceSettings } from '../types/mtg';
import { FORMAT_RULES, getDeckColorIdentity, getMaxAllowedCopiesForCard } from './analytics';
import { isAlwaysTappedLand, type BalanceCategoryKey, type DeckBalanceReport } from './deckBalance';
import {
  buildSynergyScryfallClauses,
  extractDeckSynergyProfile,
  scoreCardSynergyWithProfile,
  type DeckSynergyProfile,
} from './deckSynergy';
import {
  generateId,
  inferCardStrategicRoles,
  isBasicLandName,
  isLandCard,
  isModalDfcLandHeuristic,
  matchesSearchQuery,
  normalizeCardName,
  parseColoredManaPips,
  type ExtendedStrategicRole,
} from './mtgUtils';
import {
  DEFAULT_PRICE_SETTINGS,
  scryfallToDeckCard,
  searchScryfall,
  type ScryfallCard,
} from './scryfall';

export interface SuggestionNeed {
  role: BalanceCategoryKey;
  color?: 'W' | 'U' | 'B' | 'R' | 'G';
}

export interface SmartCardSuggestion {
  id: string;
  name: string;
  source: 'vault' | 'scryfall';
  deckCardPayload: Omit<DeckCard, 'id'>;
  ownedQty: number;
  priceEur: number;
  cmc: number;
  manaCost?: string;
  typeLine?: string;
  image?: string;
  reason: string;
  roles: ExtendedStrategicRole[];
  synergyTags?: string[];
  synergyScore?: number;
}

const ROLE_TO_EXTENDED: Record<BalanceCategoryKey, ExtendedStrategicRole> = {
  lands: 'land',
  ramp: 'ramp',
  draw: 'draw',
  removal: 'removal',
  wipe: 'wipe',
  counter: 'counter',
  protection: 'protection',
};

const COLOR_NAME_IT: Record<'W' | 'U' | 'B' | 'R' | 'G', string> = {
  W: 'Bianco',
  U: 'Blu',
  B: 'Nero',
  R: 'Rosso',
  G: 'Verde',
};

export function getCardColorIdentityLoose(card: {
  colorIdentity?: string[];
  colors?: string[];
  manaCost?: string;
  oracleText?: string;
  typeLine?: string;
}): string[] {
  if (card.colorIdentity && card.colorIdentity.length > 0) {
    return card.colorIdentity.filter((c) => ['W', 'U', 'B', 'R', 'G'].includes(c));
  }
  const set = new Set<string>();
  for (const c of card.colors || []) {
    if (['W', 'U', 'B', 'R', 'G'].includes(c)) set.add(c);
  }
  const pips = parseColoredManaPips(card.manaCost);
  for (const k of ['W', 'U', 'B', 'R', 'G'] as const) {
    if (pips[k] > 0) set.add(k);
  }
  // Scan oracle text mana symbols (strip reminder text in parentheses per MTG CR 903.4c)
  const cleanOracle = (card.oracleText || '').replace(/\([^)]*\)/g, '');
  const oracleSymbols = cleanOracle.match(/\{([^}]+)\}/g) || [];
  for (const rawSym of oracleSymbols) {
    for (const part of rawSym.slice(1, -1).toUpperCase().split('/')) {
      if (['W', 'U', 'B', 'R', 'G'].includes(part)) set.add(part);
    }
  }
  const tl = (card.typeLine || '').toLowerCase();
  if (/\bplains\b/.test(tl)) set.add('W');
  if (/\bisland\b/.test(tl)) set.add('U');
  if (/\bswamp\b/.test(tl)) set.add('B');
  if (/\bmountain\b/.test(tl)) set.add('R');
  if (/\bforest\b/.test(tl)) set.add('G');
  return ['W', 'U', 'B', 'R', 'G'].filter((c) => set.has(c));
}

const BASIC_LAND_BY_COLOR_RX: Record<'W' | 'U' | 'B' | 'R' | 'G', RegExp> = {
  W: /\bplains\b/,
  U: /\bisland\b/,
  B: /\bswamp\b/,
  R: /\bmountain\b/,
  G: /\bforest\b/,
};

const COLOR_ADD_BY_COLOR_RX: Record<'W' | 'U' | 'B' | 'R' | 'G', RegExp> = {
  W: /add[^.\n]*\{w\}/,
  U: /add[^.\n]*\{u\}/,
  B: /add[^.\n]*\{b\}/,
  R: /add[^.\n]*\{r\}/,
  G: /add[^.\n]*\{g\}/,
};

function getSuggestionFormatRule(format: DeckRecord['format'] | string) {
  return Object.hasOwn(FORMAT_RULES, format)
    ? FORMAT_RULES[format as DeckRecord['format']]
    : FORMAT_RULES.Casual;
}

const uniqueVaultCache = new WeakMap<CardRecord[], Map<string, { card: CardRecord; totalQty: number }>>();
const ownedQtyCache = new WeakMap<CardRecord[], Map<string, number>>();

function getDeduplicatedVault(collection: CardRecord[]): Map<string, { card: CardRecord; totalQty: number }> {
  const cached = uniqueVaultCache.get(collection);
  if (cached) return cached;
  const uniqueVault = new Map<string, { card: CardRecord; totalQty: number }>();
  for (const c of collection) {
    const k = normalizeCardName(c.name);
    const prev = uniqueVault.get(k);
    if (!prev) {
      uniqueVault.set(k, { card: c, totalQty: c.qty || 1 });
    } else {
      prev.totalQty += c.qty || 1;
      prev.card = {
        ...prev.card,
        oracleText: prev.card.oracleText || c.oracleText,
        power: prev.card.power ?? c.power,
        toughness: prev.card.toughness ?? c.toughness,
        layout: prev.card.layout || c.layout,
        image: prev.card.image || c.image,
        imageBack: prev.card.imageBack || c.imageBack,
        typeLine: prev.card.typeLine || c.typeLine,
        manaCost: prev.card.manaCost || c.manaCost,
        legalities: prev.card.legalities || c.legalities,
      };
    }
  }
  uniqueVaultCache.set(collection, uniqueVault);
  return uniqueVault;
}

function getOwnedQtyMap(collection: CardRecord[]): Map<string, number> {
  const cached = ownedQtyCache.get(collection);
  if (cached) return cached;
  const ownedMap = new Map<string, number>();
  for (const c of collection) {
    const qty = c.qty || 1;
    for (const k of getCardNameKeys(c.name)) {
      ownedMap.set(k, (ownedMap.get(k) || 0) + qty);
    }
  }
  ownedQtyCache.set(collection, ownedMap);
  return ownedMap;
}

function cardProducesColorLoose(
  card: Pick<CardRecord, 'name' | 'typeLine' | 'oracleText' | 'colorIdentity'>,
  color: 'W' | 'U' | 'B' | 'R' | 'G'
): boolean {
  const text = (card.oracleText || '').toLowerCase();
  const type = (card.typeLine || '').toLowerCase();
  const norm = normalizeCardName(card.name);

  if (
    text.includes('add one mana of any color') ||
    text.includes('any color in your commander') ||
    norm === 'command tower' ||
    norm === 'exotic orchard' ||
    norm === 'city of brass' ||
    norm === 'mana confluence' ||
    norm === 'arcane signet' ||
    norm === 'fellwar stone'
  ) {
    return true;
  }

  if (COLOR_ADD_BY_COLOR_RX[color].test(text)) return true;
  if (BASIC_LAND_BY_COLOR_RX[color].test(type)) return true;
  // Detect fetchlands searching for a basic land or matching basic land type (exclude opponent land destruction like Demolition Field / Ghost Quarter)
  const isOpponentLandRemoval =
    /destroy target (?:nonbasic )?land an opponent controls|destroy target nonbasic land\b/.test(text);
  if (
    !isOpponentLandRemoval &&
    /search your library for (?:a|an) /.test(text) &&
    (/\bbasic land\b/.test(text) || BASIC_LAND_BY_COLOR_RX[color].test(text))
  ) {
    return true;
  }
  const hasLandRole = isLandCard(card.typeLine) || isModalDfcLandHeuristic(card);
  if (hasLandRole && !text && (card.colorIdentity || []).includes(color)) return true;
  return false;
}

function buildDeckCountsMap(deck: DeckRecord): Map<string, number> {
  const map = new Map<string, number>();
  const all = [
    ...(deck.commander ? [deck.commander] : []),
    ...(deck.partnerCommander ? [deck.partnerCommander] : []),
    ...deck.mainboard,
    ...(deck.sideboard || []),
  ];
  for (const c of all) {
    const k = normalizeCardName(c.name);
    const qty = c.qty || 1;
    map.set(k, (map.get(k) || 0) + qty);
    if (k.includes('//')) {
      const front = k.split('//')[0].trim();
      if (front && front !== k) {
        map.set(front, (map.get(front) || 0) + qty);
      }
    }
  }
  return map;
}

function getCardCastableColors(card: {
  colors?: string[];
  manaCost?: string;
  layout?: string;
}): string[] {
  const set = new Set<string>();
  const frontCost =
    card.manaCost && card.manaCost.includes('//') && card.layout !== 'split' && card.layout !== 'room'
      ? card.manaCost.split('//')[0]
      : card.manaCost;
  const pips = parseColoredManaPips(frontCost, { ignorePhyrexian: true });
  const hasFrontManaCost = Boolean(frontCost && /\{[^}]+\}/.test(frontCost));
  const isTransformOrMdfc = card.layout === 'transform' || card.layout === 'modal_dfc';
  // For Transform/MDFC with a printed front-face mana cost, rely on front-face castable pips so back-face colors
  // (e.g. Archangel Avacyn // Avacyn, the Purifier) don't falsely disqualify front-castable Constructed spells
  if (!(isTransformOrMdfc && hasFrontManaCost)) {
    for (const c of card.colors || []) {
      if (['W', 'U', 'B', 'R', 'G'].includes(c)) set.add(c);
    }
  }
  for (const k of ['W', 'U', 'B', 'R', 'G'] as const) {
    if (pips[k] > 0) set.add(k);
  }
  return ['W', 'U', 'B', 'R', 'G'].filter((c) => set.has(c));
}

function isCardLegalAndOnColor(
  card: {
    name: string;
    colorIdentity?: string[];
    colors?: string[];
    manaCost?: string;
    typeLine?: string;
    oracleText?: string;
    legalities?: Record<string, string>;
  },
  deck: DeckRecord,
  allowedColors: Set<string>,
  enforceColorIdentity: boolean
): boolean {
  const rule = getSuggestionFormatRule(deck.format);
  if (rule.scryfallKey && card.legalities) {
    const st = card.legalities[rule.scryfallKey];
    if (st === 'banned' || st === 'not_legal') return false;
    // Pauper Commander: `restricted` on Scryfall means legal ONLY as Commander (Uncommon), NOT legal in the 99
    if (deck.format === 'Pauper Commander' && st === 'restricted') return false;
  }

  if (enforceColorIdentity) {
    const ci = getCardColorIdentityLoose(card);
    for (const col of ci) {
      if (!allowedColors.has(col)) return false;
    }
  } else if (allowedColors.size > 0) {
    // For non-Commander Constructed formats, check castable spell colors (not Commander Color Identity),
    // so off-color activated abilities (e.g. Tasigur, Noble Hierarch, Kenrith) remain eligible!
    const isLand = isLandCard(card.typeLine) || isModalDfcLandHeuristic(card);
    const cols = isLand ? getCardColorIdentityLoose(card) : getCardCastableColors(card);
    for (const col of cols) {
      if (!allowedColors.has(col)) return false;
    }
  }

  return true;
}

export function getCardNameKeys(name: string): string[] {
  const norm = normalizeCardName(name);
  if (!norm) return [];
  if (norm.includes('//')) {
    const front = norm.split('//')[0].trim();
    if (front && front !== norm) return [norm, front];
  }
  return [norm];
}

function buildExclusionSet(excludeNames?: Iterable<string>): Set<string> {
  const set = new Set<string>();
  if (!excludeNames) return set;
  for (const raw of excludeNames) {
    for (const k of getCardNameKeys(raw)) {
      set.add(k);
    }
  }
  return set;
}

function isExcludedName(name: string, excludeSet: Set<string>): boolean {
  if (excludeSet.size === 0) return false;
  return getCardNameKeys(name).some((k) => excludeSet.has(k));
}

/**
 * Level 2 (Free / Instant): Finds cards already owned in the user's Vault collection
 * that legally fit the deck's format & color identity and fill the requested role/color need.
 */
export function findVaultSuggestionsForNeed(
  deck: DeckRecord,
  collection: CardRecord[],
  need: SuggestionNeed,
  options?: {
    limit?: number;
    excludeNames?: Iterable<string>;
    offset?: number;
    prioritizeSynergy?: boolean;
    synergyProfile?: DeckSynergyProfile;
  }
): SmartCardSuggestion[] {
  const limit = options?.limit ?? 14;
  const offset = Math.max(0, Math.floor(options?.offset ?? 0));
  const excludeSet = buildExclusionSet(options?.excludeNames);
  const prioritizeSynergy = options?.prioritizeSynergy !== false;
  const synergyProfile = prioritizeSynergy
    ? options?.synergyProfile || extractDeckSynergyProfile(deck)
    : null;
  const rule = getSuggestionFormatRule(deck.format);
  const deckColors = getDeckColorIdentity(deck);
  const allowedColors = new Set(deckColors);
  const enforceColorIdentity = Boolean(
    rule.requiresCommander && (deck.commander || deck.partnerCommander || deck.colorIdentity?.length)
  );
  const existingCounts = buildDeckCountsMap(deck);
  const targetRole = ROLE_TO_EXTENDED[need.role];

  // Memoized per-collection deduplication (avoids O(N) rebuilds on every need/page call)
  const uniqueVault = getDeduplicatedVault(collection);

  const scored: Array<{ item: SmartCardSuggestion; score: number }> = [];

  for (const [normName, { card, totalQty }] of uniqueVault) {
    if (isExcludedName(card.name, excludeSet)) continue;
    const frontNorm = normName.includes('//') ? normName.split('//')[0].trim() : normName;
    const inDeck = Math.max(existingCounts.get(normName) || 0, existingCounts.get(frontNorm) || 0);
    const basic = isBasicLandName(card.name);
    const maxAllowed = getMaxAllowedCopiesForCard(card, deck.format);
    if (!basic && inDeck >= maxAllowed) continue;
    if (basic && need.role !== 'lands') continue;
    // Skip basics for general lands unless specifically looking for a color source
    if (basic && !need.color) continue;

    if (!isCardLegalAndOnColor(card, deck, allowedColors, enforceColorIdentity)) continue;

    // Short-circuit land need before running full strategic role regexes on every non-land spell
    if (need.role === 'lands') {
      const cardIsLand = isLandCard(card.typeLine) || isModalDfcLandHeuristic(card);
      if (!cardIsLand) continue;
    }

    const roles = inferCardStrategicRoles(card);
    let matches = false;
    let reason = '';

    if (need.color && need.role === 'lands') {
      if (roles.includes('land') && cardProducesColorLoose(card, need.color)) {
        matches = true;
        reason = isLandCard(card.typeLine)
          ? `Terra nel tuo Vault che produce mana ${COLOR_NAME_IT[need.color]}`
          : `Terra MDFC nel tuo Vault che produce mana ${COLOR_NAME_IT[need.color]}`;
      }
    } else if (need.role === 'lands') {
      if (roles.includes('land')) {
        matches = true;
        reason = isLandCard(card.typeLine)
          ? 'Terra non-base già disponibile nel tuo Vault'
          : 'Terra MDFC flessibile già nel tuo Vault';
      }
    } else if (roles.includes(targetRole)) {
      matches = true;
      reason = `Copre il ruolo richiesto ed è già nel tuo Vault (${totalQty}x)`;
    }

    if (!matches) continue;

    const cmc = Number(card.cmc || 0);
    const priceEur = Number(card.priceEur || 0);
    const rarityBonus =
      card.rarity === 'mythic' ? 12 : card.rarity === 'rare' ? 8 : card.rarity === 'uncommon' ? 4 : 1;
    const synMatch = synergyProfile ? scoreCardSynergyWithProfile(card, synergyProfile) : { score: 0, matchedLabels: [] };
    // Favor deck-synergistic cards, low-CMC, untapped lands, multi-role utility, and staples
    let rankScore = rarityBonus + Math.min(25, priceEur * 1.4) + roles.length * 4 + synMatch.score * 2.5;
    if (need.role === 'lands') {
      // Use real always-tapped heuristic so Shocklands / Checklands / Bondlands aren't falsely penalized!
      const alwaysTapped = isAlwaysTappedLand(card);
      rankScore += alwaysTapped ? -6 : 14;
      if (basic) rankScore -= 12;
    } else {
      rankScore += Math.max(0, 18 - cmc * 3.5);
    }

    if (synMatch.matchedLabels.length > 0 && need.role !== 'lands') {
      reason = `Sinergia ${synMatch.matchedLabels.join(' · ')} — nel tuo Vault (${totalQty}x)`;
    } else if (synMatch.matchedLabels.length > 0 && need.role === 'lands') {
      reason = `${reason} · ${synMatch.matchedLabels[0]}`;
    }

    const extCard = card as CardRecord & Partial<Pick<DeckCard, 'producedMana' | 'reserved' | 'edhrecRank'>>;
    const deckCardPayload: Omit<DeckCard, 'id'> = {
      scryfallId: card.scryfallId,
      name: card.name,
      printedName: card.printedName,
      setCode: card.setCode,
      setName: card.setName,
      collectorNumber: card.collectorNumber,
      rarity: card.rarity,
      typeLine: card.typeLine,
      manaCost: card.manaCost,
      cmc: card.cmc,
      colors: card.colors,
      colorIdentity: card.colorIdentity,
      oracleText: card.oracleText,
      power: card.power,
      toughness: card.toughness,
      layout: card.layout,
      producedMana: extCard.producedMana,
      reserved: extCard.reserved,
      edhrecRank: extCard.edhrecRank,
      image: card.image,
      imageBack: card.imageBack,
      priceEur: card.priceEur,
      qty: 1,
      foil: card.foil,
      legalities: card.legalities,
      cardmarketUrl: card.cardmarketUrl,
      edhrecUrl: card.edhrecUrl,
    };

    scored.push({
      score: rankScore,
      item: {
        id: `vault_${card.id}`,
        name: card.name,
        source: 'vault',
        deckCardPayload,
        ownedQty: totalQty,
        priceEur,
        cmc,
        manaCost: card.manaCost,
        typeLine: card.typeLine,
        image: card.image,
        reason,
        roles,
        synergyTags: synMatch.matchedLabels.length > 0 ? synMatch.matchedLabels : undefined,
        synergyScore: synMatch.score > 0 ? synMatch.score : undefined,
      },
    });
  }

  const sorted = scored.sort(
    (a, b) => b.score - a.score || a.item.cmc - b.item.cmc || a.item.name.localeCompare(b.item.name)
  );
  const sliced = Number.isFinite(limit) ? sorted.slice(offset, offset + limit) : sorted.slice(offset);
  return sliced.map((s) => s.item);
}

// ============================================================
// Level 2 (Free / Live): Scryfall EDHREC Staple Suggestions
// ============================================================

interface CachedScryfallSuggestionPage {
  ts: number;
  data: ScryfallCard[];
  hasMore: boolean;
  /** 0 = effectivePrimary, 1 = effectiveFallback, 2 = broadest fallback */
  queryStage: 0 | 1 | 2;
}

const scryfallSuggestionCache = new Map<string, CachedScryfallSuggestionPage>();
const MAX_SUGGESTION_CACHE = 80;
const SUGGESTION_CACHE_TTL_MS = 10 * 60 * 1000;
const SUGGESTION_NEGATIVE_CACHE_TTL_MS = 60 * 1000;

export function clearScryfallSuggestionCache(): void {
  scryfallSuggestionCache.clear();
}

export function buildScryfallSuggestionQuery(
  deck: DeckRecord,
  need: SuggestionNeed,
  budgetMaxEur?: number | null,
  options?: {
    synergyMode?: boolean;
    synergyProfile?: DeckSynergyProfile;
  }
): { primary: string; fallback: string; synergyPrimary?: string } {
  const rule = getSuggestionFormatRule(deck.format);
  const deckColors = getDeckColorIdentity(deck);

  const parts: string[] = ['game:paper'];
  if (rule.scryfallKey) {
    parts.push(`f:${rule.scryfallKey}`);
  }
  if (deckColors.length > 0) {
    // Use Commander color identity (`id<=`) for Commander formats & lands; use castable colors (`c<=`) for Constructed spells
    const colorOp = rule.requiresCommander || need.role === 'lands' ? 'id<=' : 'c<=';
    parts.push(`${colorOp}${deckColors.join('').toLowerCase()}`);
  } else if (rule.requiresCommander && (deck.commander || deck.partnerCommander)) {
    parts.push('id=c');
  }
  if (budgetMaxEur !== undefined && budgetMaxEur !== null && Number.isFinite(budgetMaxEur) && budgetMaxEur > 0) {
    parts.push(`eur<=${Math.round(budgetMaxEur * 100) / 100}`);
  }

  const base = parts.join(' ');
  const profile = options?.synergyMode ? options.synergyProfile || extractDeckSynergyProfile(deck) : null;
  const synClauses = profile ? buildSynergyScryfallClauses(profile, need.role) : [];
  const synExpr = synClauses.length > 0 ? `(${synClauses.slice(0, 2).join(' or ')})` : '';

  if (need.role === 'lands') {
    if (need.color) {
      const col = need.color.toLowerCase();
      return {
        primary: `${base} t:land -t:basic produces:${col}`,
        fallback: `${base} t:land -t:basic o:"{${need.color}}"`,
        synergyPrimary: synExpr ? `${base} t:land -t:basic produces:${col} ${synExpr}` : undefined,
      };
    }
    return {
      primary: `${base} t:land -t:basic`,
      fallback: `${base} t:land`,
      synergyPrimary: synExpr ? `${base} t:land -t:basic ${synExpr}` : undefined,
    };
  }

  const otagMap: Record<Exclude<BalanceCategoryKey, 'lands'>, { otag: string; fallback: string }> = {
    ramp: {
      otag: 'otag:ramp -t:land mv<=4',
      fallback: '-t:land mv<=3 (o:"add {" or o:"search your library for a basic land")',
    },
    draw: {
      otag: 'otag:draw -t:land mv<=5',
      fallback: '-t:land mv<=4 (o:"draw two cards" or o:"draw a card")',
    },
    removal: {
      otag: 'otag:removal -t:land mv<=4',
      fallback: '-t:land mv<=3 (o:"destroy target" or o:"exile target")',
    },
    wipe: {
      otag: 'otag:board-wipe -t:land',
      fallback: '-t:land (o:"destroy all creatures" or o:"exile all" or o:"each creature gets -")',
    },
    counter: {
      otag: 'otag:counterspell -t:land mv<=4',
      fallback: '-t:land mv<=3 o:"counter target"',
    },
    protection: {
      otag: 'otag:protection -t:land mv<=4',
      fallback: '-t:land mv<=3 (o:"hexproof" or o:"indestructible" or o:"phases out")',
    },
  };

  const spec = otagMap[need.role];
  return {
    primary: `${base} ${spec.otag}`,
    fallback: `${base} ${spec.fallback}`,
    synergyPrimary: synExpr ? `${base} ${spec.otag} ${synExpr}` : undefined,
  };
}

export interface ScryfallSuggestionPageResult {
  suggestions: SmartCardSuggestion[];
  page: number;
  hasMore: boolean;
}

export async function fetchScryfallSuggestionPageForNeed(
  deck: DeckRecord,
  collection: CardRecord[],
  need: SuggestionNeed,
  options?: {
    budgetMaxEur?: number | null;
    priceSettings?: PriceSettings;
    page?: number;
    limit?: number;
    excludeNames?: Iterable<string>;
    signal?: AbortSignal;
    synergyMode?: boolean;
    synergyProfile?: DeckSynergyProfile;
  }
): Promise<ScryfallSuggestionPageResult> {
  const page = Math.max(1, Math.floor(options?.page ?? 1));
  const limit = options?.limit ?? Number.MAX_SAFE_INTEGER;
  const excludeSet = buildExclusionSet(options?.excludeNames);
  const priceSettings = options?.priceSettings || DEFAULT_PRICE_SETTINGS;
  const synergyMode = Boolean(options?.synergyMode);
  const synergyProfile = options?.synergyProfile || extractDeckSynergyProfile(deck);
  const { primary, fallback, synergyPrimary } = buildScryfallSuggestionQuery(deck, need, options?.budgetMaxEur, {
    synergyMode,
    synergyProfile,
  });

  const effectivePrimary = synergyMode && synergyPrimary ? synergyPrimary : primary;
  const effectiveFallback = synergyMode && synergyPrimary ? primary : fallback;

  const now = Date.now();
  const cacheKey = `${effectivePrimary}::p${page}`;
  const page1Cache = scryfallSuggestionCache.get(`${effectivePrimary}::p1`);
  const preferredStage: 0 | 1 | 2 =
    page > 1 && page1Cache && now - page1Cache.ts < SUGGESTION_CACHE_TTL_MS
      ? page1Cache.queryStage
      : 0;

  let rawCards: ScryfallCard[] = [];
  let hasMore = false;
  let resolvedStage: 0 | 1 | 2 = preferredStage;
  let hadNetworkError = false;
  const cached = scryfallSuggestionCache.get(cacheKey);
  const cacheTtl = cached && cached.data.length === 0 ? SUGGESTION_NEGATIVE_CACHE_TTL_MS : SUGGESTION_CACHE_TTL_MS;
  if (cached && now - cached.ts < cacheTtl) {
    rawCards = cached.data;
    hasMore = cached.hasMore;
    resolvedStage = cached.queryStage;
  } else {
    if (resolvedStage === 0) {
      try {
        const res = await searchScryfall(effectivePrimary, {
          page,
          order: 'edhrec',
          unique: 'cards',
          signal: options?.signal,
        });
        rawCards = res.data || [];
        hasMore = Boolean(res.has_more);
      } catch (err) {
        if (options?.signal?.aborted) throw err;
        hadNetworkError = true;
        rawCards = [];
        hasMore = false;
      }
    }
    if (rawCards.length === 0 && resolvedStage <= 1 && !options?.signal?.aborted && effectiveFallback !== effectivePrimary) {
      resolvedStage = 1;
      try {
        const fbRes = await searchScryfall(effectiveFallback, {
          page,
          order: 'edhrec',
          unique: 'cards',
          signal: options?.signal,
        });
        rawCards = fbRes.data || [];
        hasMore = Boolean(fbRes.has_more);
        if (rawCards.length > 0) hadNetworkError = false;
      } catch (err) {
        if (options?.signal?.aborted) throw err;
        hadNetworkError = true;
        rawCards = [];
        hasMore = false;
      }
    }
    if (rawCards.length === 0 && resolvedStage < 2 && effectiveFallback !== fallback && !options?.signal?.aborted) {
      resolvedStage = 2;
      try {
        const fbRes2 = await searchScryfall(fallback, {
          page,
          order: 'edhrec',
          unique: 'cards',
          signal: options?.signal,
        });
        rawCards = fbRes2.data || [];
        hasMore = Boolean(fbRes2.has_more);
        if (rawCards.length > 0) hadNetworkError = false;
      } catch (err) {
        if (options?.signal?.aborted) throw err;
        hadNetworkError = true;
        rawCards = [];
        hasMore = false;
      }
    }
    // Never negative-cache transient Scryfall 5xx / network failures for 60s
    if (!options?.signal?.aborted && !(rawCards.length === 0 && hadNetworkError)) {
      if (scryfallSuggestionCache.size >= MAX_SUGGESTION_CACHE) {
        const oldest = scryfallSuggestionCache.keys().next().value;
        if (oldest) scryfallSuggestionCache.delete(oldest);
      }
      scryfallSuggestionCache.set(cacheKey, { ts: now, data: rawCards, hasMore, queryStage: resolvedStage });
    }
  }

  const existingCounts = buildDeckCountsMap(deck);
  const ownedMap = getOwnedQtyMap(collection);

  const filterRawCardsToSuggestions = (cards: ScryfallCard[]): SmartCardSuggestion[] => {
    const list: SmartCardSuggestion[] = [];
    for (const sc of cards) {
      if (list.length >= limit) break;
      if (isExcludedName(sc.name, excludeSet)) continue;
      const norm = normalizeCardName(sc.name);
      const frontNorm = norm.includes('//') ? norm.split('//')[0].trim() : norm;
      const inDeck = Math.max(existingCounts.get(norm) || 0, existingCounts.get(frontNorm) || 0);
      const basic = isBasicLandName(sc.name);
      const payload = scryfallToDeckCard(sc, 1, priceSettings);
      if (deck.format === 'Pauper Commander' && sc.legalities?.paupercommander === 'restricted') {
        continue;
      }
      const maxAllowed = getMaxAllowedCopiesForCard(payload, deck.format);
      if (!basic && inDeck >= maxAllowed) continue;
      const ownedQty = Math.max(ownedMap.get(norm) || 0, ownedMap.get(frontNorm) || 0);
      const roles = inferCardStrategicRoles(payload);
      const synMatch = scoreCardSynergyWithProfile(payload, synergyProfile);
      const rankStr = sc.edhrec_rank
        ? `EDHREC #${sc.edhrec_rank.toLocaleString('it-IT')}`
        : 'Popolare su Scryfall';
      const baseReason = need.color
        ? `Fonte ${COLOR_NAME_IT[need.color]} consigliata (${rankStr})`
        : `Staple consigliata (${rankStr})`;

      list.push({
        id: `sf_${sc.id}`,
        name: sc.name,
        source: 'scryfall',
        deckCardPayload: payload,
        ownedQty,
        priceEur: payload.priceEur || 0,
        cmc: payload.cmc || 0,
        manaCost: payload.manaCost,
        typeLine: payload.typeLine,
        image: payload.image,
        reason:
          synMatch.matchedLabels.length > 0
            ? `Sinergia ${synMatch.matchedLabels.join(' · ')} (${rankStr})`
            : baseReason,
        roles,
        synergyTags: synMatch.matchedLabels.length > 0 ? synMatch.matchedLabels : undefined,
        synergyScore: synMatch.score > 0 ? synMatch.score : undefined,
      });
    }
    return list;
  };

  let out = filterRawCardsToSuggestions(rawCards);

  // If the resolved stage returned cards that were ALL already in deck or excluded, try ONLY broader stages not yet attempted.
  // Never overwrite the shared stage-0 cache entry when stage 0 actually returned rawCards (empty only due to deck-specific exclusions!).
  if (out.length === 0 && !options?.signal?.aborted) {
    const canOverwriteSharedCache = rawCards.length === 0;
    try {
      if (resolvedStage < 1 && effectiveFallback !== effectivePrimary) {
        const fbRes = await searchScryfall(effectiveFallback, {
          page,
          order: 'edhrec',
          unique: 'cards',
          signal: options?.signal,
        });
        const fbOut = filterRawCardsToSuggestions(fbRes.data || []);
        if (fbOut.length > 0) {
          out = fbOut;
          hasMore = Boolean(fbRes.has_more);
          if (canOverwriteSharedCache) {
            scryfallSuggestionCache.set(cacheKey, { ts: now, data: fbRes.data || [], hasMore, queryStage: 1 });
          }
        }
      }
      if (out.length === 0 && resolvedStage < 2 && effectiveFallback !== fallback && !options?.signal?.aborted) {
        const fbRes2 = await searchScryfall(fallback, {
          page,
          order: 'edhrec',
          unique: 'cards',
          signal: options?.signal,
        });
        const fbOut2 = filterRawCardsToSuggestions(fbRes2.data || []);
        if (fbOut2.length > 0) {
          out = fbOut2;
          hasMore = Boolean(fbRes2.has_more);
          if (canOverwriteSharedCache) {
            scryfallSuggestionCache.set(cacheKey, { ts: now, data: fbRes2.data || [], hasMore, queryStage: 2 });
          }
        }
      }
    } catch (err) {
      if (options?.signal?.aborted) throw err;
    }
  }

  if (synergyMode && out.length > 1) {
    out.sort((a, b) => (b.synergyScore || 0) - (a.synergyScore || 0));
  }

  return { suggestions: out, page, hasMore };
}

export async function fetchScryfallSuggestionsForNeed(
  deck: DeckRecord,
  collection: CardRecord[],
  need: SuggestionNeed,
  options?: {
    budgetMaxEur?: number | null;
    priceSettings?: PriceSettings;
    limit?: number;
    excludeNames?: Iterable<string>;
    signal?: AbortSignal;
  }
): Promise<SmartCardSuggestion[]> {
  const res = await fetchScryfallSuggestionPageForNeed(deck, collection, need, {
    ...options,
    page: 1,
    limit: options?.limit ?? 12,
  });
  return res.suggestions;
}

// ============================================================
// Slot Reconciliation, Per-Card Reroll & In-Deck Replacement
// ============================================================

/**
 * Reconciles the currently displayed suggestion slot IDs against the live eligible pool:
 * - Preserves surviving cards in their exact slot positions
 * - Replaces dropped slots (e.g. card added to deck or dismissed) in-place with the next unused card
 * - Tops up remaining slots up to `batchSize`
 */
export function reconcileVisibleSuggestionSlots(
  currentVisibleIds: string[],
  eligiblePool: SmartCardSuggestion[],
  batchSize: number
): SmartCardSuggestion[] {
  const safeBatch = Math.max(1, Math.floor(batchSize));
  const byId = new Map<string, SmartCardSuggestion>();
  for (const s of eligiblePool) {
    byId.set(s.id, s);
  }

  const usedIds = new Set<string>();
  const usedNameKeys = new Set<string>();
  const markUsed = (s: SmartCardSuggestion) => {
    usedIds.add(s.id);
    for (const k of getCardNameKeys(s.name)) usedNameKeys.add(k);
  };
  const isUsed = (s: SmartCardSuggestion) =>
    usedIds.has(s.id) || getCardNameKeys(s.name).some((k) => usedNameKeys.has(k));

  // Pass 1: preserve existing eligible slots at their original positions
  const slots: Array<SmartCardSuggestion | null> = [];
  for (const id of currentVisibleIds.slice(0, safeBatch)) {
    const found = byId.get(id);
    if (found && !isUsed(found)) {
      slots.push(found);
      markUsed(found);
    } else {
      slots.push(null);
    }
  }

  // Pass 2: fill vacant slots in-place using unused pool candidates
  let poolCursor = 0;
  const pickNextUnused = (): SmartCardSuggestion | null => {
    while (poolCursor < eligiblePool.length) {
      const cand = eligiblePool[poolCursor++];
      if (!isUsed(cand)) {
        markUsed(cand);
        return cand;
      }
    }
    return null;
  };

  const resolved: SmartCardSuggestion[] = [];
  for (const slot of slots) {
    if (slot) {
      resolved.push(slot);
    } else {
      const replacement = pickNextUnused();
      if (replacement) resolved.push(replacement);
    }
  }

  // Pass 3: top up to batchSize if we have fewer visible slots than batchSize
  while (resolved.length < safeBatch) {
    const next = pickNextUnused();
    if (!next) break;
    resolved.push(next);
  }

  return resolved;
}

/**
 * Replaces a single visible suggestion slot in-place with the next unused candidate
 * from `eligiblePoolAfterDismiss` (which should already exclude the dismissed card).
 */
export function replaceSingleSuggestionSlot(
  currentVisibleIds: string[],
  slotId: string,
  eligiblePoolAfterDismiss: SmartCardSuggestion[],
  batchSize: number
): { nextVisibleIds: string[]; replacement: SmartCardSuggestion | null } {
  const safeBatch = Math.max(1, Math.floor(batchSize));
  const byId = new Map<string, SmartCardSuggestion>();
  for (const s of eligiblePoolAfterDismiss) byId.set(s.id, s);

  const trimmed = currentVisibleIds.slice(0, safeBatch);
  const targetIdx = trimmed.indexOf(slotId);

  const keptIds = new Set<string>();
  const keptNameKeys = new Set<string>();
  for (const id of trimmed) {
    if (id === slotId) continue;
    const item = byId.get(id);
    if (item) {
      keptIds.add(item.id);
      for (const k of getCardNameKeys(item.name)) keptNameKeys.add(k);
    }
  }

  const replacement =
    eligiblePoolAfterDismiss.find(
      (cand) =>
        !keptIds.has(cand.id) && !getCardNameKeys(cand.name).some((k) => keptNameKeys.has(k))
    ) || null;

  if (targetIdx < 0) {
    const reconciled = reconcileVisibleSuggestionSlots(trimmed, eligiblePoolAfterDismiss, safeBatch);
    return { nextVisibleIds: reconciled.map((s) => s.id), replacement };
  }

  const next = [...trimmed];
  if (replacement) {
    next[targetIdx] = replacement.id;
  } else {
    next.splice(targetIdx, 1);
  }
  return { nextVisibleIds: next, replacement };
}

export interface DeckReplacementResult {
  nextDeck: DeckRecord;
  replacedCardName: string;
  addedCardName: string;
  movedToMaybeboard: boolean;
}

/**
 * Atomically replaces 1 copy of `targetMainboardCardId` in `deck.mainboard` with 1 copy of
 * `incomingCard`, optionally moving the replaced copy to `maybeboard` (default) or removing it.
 */
export function applyDeckCardReplacement(
  deck: DeckRecord,
  incomingCard: Omit<DeckCard, 'id'>,
  targetMainboardCardId: string,
  options?: { cutDestination?: 'maybeboard' | 'remove' }
): DeckReplacementResult {
  const targetIdx = deck.mainboard.findIndex((c) => c.id === targetMainboardCardId);
  if (targetIdx < 0) {
    throw new Error('Carta da sostituire non trovata nel Mainboard.');
  }

  const target = deck.mainboard[targetIdx];
  const targetKeys = new Set(getCardNameKeys(target.name));
  const incomingKeys = getCardNameKeys(incomingCard.name);
  if (incomingKeys.some((k) => targetKeys.has(k))) {
    throw new Error(`"${target.name}" è già la stessa carta proposta.`);
  }

  // Decrement 1 copy of the replaced card from mainboard
  const nextMain =
    (target.qty || 1) > 1
      ? deck.mainboard.map((c, idx) => (idx === targetIdx ? { ...c, qty: (c.qty || 1) - 1 } : c))
      : deck.mainboard.filter((_, idx) => idx !== targetIdx);

  // Check format copy limit against the deck AFTER removing 1 copy of the target
  const isBasic = isBasicLandName(incomingCard.name);
  if (!isBasic) {
    const remainingCounts = buildDeckCountsMap({ ...deck, mainboard: nextMain });
    const inDeck = Math.max(0, ...incomingKeys.map((k) => remainingCounts.get(k) || 0));
    const maxAllowed = getMaxAllowedCopiesForCard(incomingCard, deck.format);
    if (inDeck >= maxAllowed) {
      throw new Error(`"${incomingCard.name}" è già al limite di copie (${maxAllowed}x) nel mazzo.`);
    }
  }

  // Optionally move 1 copy of the replaced card to maybeboard (merging duplicates)
  const moveToMaybe = (options?.cutDestination ?? 'maybeboard') !== 'remove';
  const nextMaybe = [...(deck.maybeboard || [])];
  if (moveToMaybe) {
    const existingMaybeIdx = nextMaybe.findIndex((c) =>
      getCardNameKeys(c.name).some((k) => targetKeys.has(k))
    );
    if (existingMaybeIdx >= 0) {
      nextMaybe[existingMaybeIdx] = {
        ...nextMaybe[existingMaybeIdx],
        qty: (nextMaybe[existingMaybeIdx].qty || 1) + 1,
      };
    } else {
      nextMaybe.push({ ...target, id: generateId('dc'), qty: 1 });
    }
  }

  // Add 1 copy of the incoming card into mainboard (merging if another copy already exists)
  const existingIncomingIdx = nextMain.findIndex((c) =>
    getCardNameKeys(c.name).some((k) => incomingKeys.includes(k))
  );
  if (existingIncomingIdx >= 0) {
    nextMain[existingIncomingIdx] = {
      ...nextMain[existingIncomingIdx],
      qty: (nextMain[existingIncomingIdx].qty || 1) + 1,
    };
  } else {
    nextMain.push({ ...incomingCard, id: generateId('dc'), qty: 1 });
  }

  return {
    nextDeck: {
      ...deck,
      mainboard: nextMain,
      maybeboard: nextMaybe,
    },
    replacedCardName: target.name,
    addedCardName: incomingCard.name,
    movedToMaybeboard: moveToMaybe,
  };
}

export interface DeckSlotStatus {
  currentCount: number;
  targetCount: number;
  isExactFormat: boolean;
  freeSlots: number;
  overLimitCount: number;
  missingCommander: boolean;
  /** True only when the deck has reached or exceeded its format target size (accounting for missing commander slot) and has mainboard cards to swap */
  canOfferSwap: boolean;
}

/**
 * Computes how many main-deck cards (including Commander / Partner) the deck currently has
 * relative to its format's target size (e.g. 100 for Commander, 60 for Brawl/Constructed).
 */
export function getDeckSlotStatus(deck: DeckRecord): DeckSlotStatus {
  const rule = FORMAT_RULES[deck.format] || FORMAT_RULES.Casual;
  const targetCount = rule.exactMain ?? rule.minMain;
  const cmdCount = (deck.commander ? 1 : 0) + (deck.partnerCommander ? 1 : 0);
  // Oathbreaker always requires 2 Command Zone slots (Planeswalker + Signature Spell -> 58 mainboard cards)
  const requiredCmdSlots = deck.format === 'Oathbreaker' ? 2 : rule.requiresCommander ? 1 : 0;
  const reservedCommanderSlots = Math.max(0, requiredCmdSlots - cmdCount);
  const missingCommander = reservedCommanderSlots > 0;
  const mainCount = (deck.mainboard || []).reduce(
    (sum, c) => sum + Math.max(1, Math.round(Number(c.qty) || 1)),
    0
  );
  const currentCount = cmdCount + mainCount;
  const freeSlots = Math.max(0, targetCount - currentCount - reservedCommanderSlots);
  const overLimitCount = Math.max(0, currentCount - targetCount);
  return {
    currentCount,
    targetCount,
    isExactFormat: Boolean(rule.exactMain),
    freeSlots,
    overLimitCount,
    missingCommander,
    canOfferSwap:
      (currentCount >= targetCount || (missingCommander && mainCount >= targetCount - requiredCmdSlots)) &&
      (deck.mainboard?.length ?? 0) > 0,
  };
}

export interface SwapTargetGroups {
  cuts: Array<{ card: DeckCard; reasons: string[] }>;
  sameRole: DeckCard[];
  others: DeckCard[];
  all: DeckCard[];
}

export interface SuggestedSwapTarget {
  card: DeckCard;
  source: 'cut' | 'sameRole' | 'other';
  reasons: string[];
}

/**
 * Categorizes eligible Mainboard replacement targets for a suggested incoming card:
 * 1. Recommended cut candidates from the balance report
 * 2. Mainboard cards sharing the active strategic role
 * 3. All other Mainboard cards
 */
export function buildSwapTargetGroups(
  deck: DeckRecord,
  balanceReport: DeckBalanceReport,
  activeRole: BalanceCategoryKey,
  incomingCardName: string,
  searchQuery = ''
): SwapTargetGroups {
  const incomingKeys = new Set(getCardNameKeys(incomingCardName));
  const isSameCard = (c: DeckCard) => getCardNameKeys(c.name).some((k) => incomingKeys.has(k));

  const mainboardById = new Map<string, DeckCard>();
  for (const c of deck.mainboard) {
    if (!isSameCard(c)) mainboardById.set(c.id, c);
  }

  const q = searchQuery.trim();
  const matchesFilter = (c: DeckCard) => {
    if (!q) return true;
    return matchesSearchQuery(
      `${c.name} ${c.printedName || ''} ${c.typeLine || ''} ${c.oracleText || ''}`,
      q
    );
  };

  const usedIds = new Set<string>();
  const cuts: Array<{ card: DeckCard; reasons: string[] }> = [];
  for (const cand of balanceReport.cutCandidates) {
    const liveCard = mainboardById.get(cand.card.id);
    if (liveCard && !usedIds.has(liveCard.id) && matchesFilter(liveCard)) {
      usedIds.add(liveCard.id);
      cuts.push({ card: liveCard, reasons: cand.reasons });
    }
  }

  const roleCat = balanceReport.categories.find((cat) => cat.key === activeRole);
  const sameRole: DeckCard[] = [];
  for (const rc of roleCat?.cards || []) {
    const liveCard = mainboardById.get(rc.id);
    if (liveCard && !usedIds.has(liveCard.id) && matchesFilter(liveCard)) {
      usedIds.add(liveCard.id);
      sameRole.push(liveCard);
    }
  }

  const others: DeckCard[] = [];
  for (const c of mainboardById.values()) {
    if (!usedIds.has(c.id) && matchesFilter(c)) {
      others.push(c);
    }
  }
  others.sort((a, b) => (a.cmc ?? 0) - (b.cmc ?? 0) || a.name.localeCompare(b.name));

  const all = [...cuts.map((x) => x.card), ...sameRole, ...others];
  return { cuts, sameRole, others, all };
}

/**
 * Returns the primary default Mainboard card that would be pre-selected when replacing with
 * `incomingCardName`, matching the exact priority order of `buildSwapTargetGroups`.
 */
export function getDefaultSwapTarget(
  deck: DeckRecord,
  balanceReport: DeckBalanceReport,
  activeRole: BalanceCategoryKey,
  incomingCardName: string
): SuggestedSwapTarget | null {
  const groups = buildSwapTargetGroups(deck, balanceReport, activeRole, incomingCardName);
  if (groups.cuts.length > 0) {
    return {
      card: groups.cuts[0].card,
      source: 'cut',
      reasons: groups.cuts[0].reasons,
    };
  }
  if (groups.sameRole.length > 0) {
    return {
      card: groups.sameRole[0],
      source: 'sameRole',
      reasons: [],
    };
  }
  if (groups.others.length > 0) {
    return {
      card: groups.others[0],
      source: 'other',
      reasons: [],
    };
  }
  return null;
}

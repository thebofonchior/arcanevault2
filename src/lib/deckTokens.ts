import type { CardRecord, DeckCard, DeckRecord, PriceSettings } from '../types/mtg';
import {
  getFallbackCardSvg,
  normalizeCardName,
  sanitizeCardmarketUrl,
  sanitizeDomainHttpsUrl,
  sanitizeScryfallImageUrl,
} from './mtgUtils';
import {
  DEFAULT_PRICE_SETTINGS,
  extractScryfallBackImage,
  extractScryfallColors,
  extractScryfallImage,
  extractScryfallOracleId,
  extractScryfallOracleText,
  extractScryfallPriceEur,
  findResolvedCard,
  isAbortError,
  resolveScryfallBatch,
  resolveScryfallEntriesBatch,
  type BatchIdentifier,
  type ScryfallCard,
  type ScryfallRelatedCard,
} from './scryfall';
import { registerSessionCleanupHook } from './sessionCleanup';

export type DeckTokenCategory = 'creature' | 'noncreature' | 'emblem_marker';

export type DeckTokenSourceZone = 'commander' | 'mainboard' | 'sideboard' | 'maybeboard';

export interface DeckTokenProducer {
  cardId: string;
  name: string;
  printedName?: string;
  zone: DeckTokenSourceZone;
  qty: number;
  scryfallId?: string;
  image?: string;
}

export interface DeckTokenPrintingVariant {
  scryfallId: string;
  setCode: string;
  setName: string;
  collectorNumber?: string;
  image?: string;
  imageBack?: string;
  artist?: string;
  priceEur?: number;
  cardmarketUrl?: string;
  scryfallUri?: string;
  /** True when the printing is a clean single-faced token or a linked DFC token (preferred over extracted face of unrelated DFCs) */
  isCleanPrinting?: boolean;
}

export interface DeckTokenEntry {
  /** Stable deduplication key */
  key: string;
  /** Primary Scryfall UUID (preferred printing matching deck cards) */
  scryfallId: string;
  oracleId?: string;
  name: string;
  typeLine: string;
  category: DeckTokenCategory;
  power?: string;
  toughness?: string;
  loyalty?: string;
  colors: string[];
  oracleText?: string;
  image?: string;
  imageBack?: string;
  setCode?: string;
  setName?: string;
  collectorNumber?: string;
  artist?: string;
  priceEur?: number;
  cardmarketUrl?: string;
  scryfallUri?: string;
  isDoubleFaced: boolean;
  /** All cards in the deck that create or require this token/emblem/marker */
  producers: DeckTokenProducer[];
  /** Distinct artworks/printings found across the deck's cards */
  variants: DeckTokenPrintingVariant[];
}

export interface DeckTokensScanResult {
  deckSig: string;
  tokens: DeckTokenEntry[];
  scannedCardsCount: number;
  unresolvedCardsCount: number;
  fetchedAt: number;
}

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CACHE_TTL_MS = 30 * 60 * 1000;
const MAX_SOURCE_CACHE = 3000;
const MAX_TOKEN_DETAIL_CACHE = 1000;
const MAX_DECK_RESULT_CACHE = 80;

const sourceCardPartsCache = new Map<string, { ts: number; parts: ScryfallRelatedCard[] }>();
const tokenCardDetailCache = new Map<string, { ts: number; card: ScryfallCard }>();
const deckTokensResultCache = new Map<string, { ts: number; result: DeckTokensScanResult }>();

export function clearDeckTokensCache(): void {
  sourceCardPartsCache.clear();
  tokenCardDetailCache.clear();
  deckTokensResultCache.clear();
}

registerSessionCleanupHook(clearDeckTokensCache);

function setBoundedCache<K, V>(map: Map<K, V>, key: K, value: V, maxSize: number): void {
  if (map.has(key)) {
    map.delete(key);
  } else if (map.size >= maxSize) {
    const oldest = map.keys().next().value;
    if (oldest !== undefined) map.delete(oldest);
  }
  map.set(key, value);
}

function getSourceCardCacheKey(
  card: Pick<DeckCard, 'scryfallId' | 'setCode' | 'collectorNumber' | 'name'>
): string {
  if (card.scryfallId && UUID_REGEX.test(card.scryfallId)) {
    return `id:${card.scryfallId.toLowerCase()}`;
  }
  const set = card.setCode && card.setCode !== '???' ? card.setCode.trim().toLowerCase() : '';
  if (set && card.collectorNumber) {
    return `sc:${set}|${card.collectorNumber.trim().toLowerCase()}`;
  }
  if (set) {
    return `ns:${normalizeCardName(card.name)}|${set}`;
  }
  return `n:${normalizeCardName(card.name)}`;
}

function sanitizeScryfallPageUrl(url?: string | null): string | undefined {
  return sanitizeDomainHttpsUrl(url, ['scryfall.com']);
}

function isMarkerOrHelperTypeLine(typeLine?: string): boolean {
  const tl = (typeLine || '').trim().toLowerCase();
  if (!tl) return false;
  if (/\btoken\b/.test(tl) || /\bemblem\b/.test(tl) || /\bdungeon\b/.test(tl)) {
    return true;
  }
  // Scryfall helper/marker cards (The Monarch, Day // Night, The Initiative // Undercity,
  // City's Blessing, Energy Reserve, Radiation, Experience, Poison Counter, Start Your Engines! // Max Speed, etc.)
  if (
    tl === 'card' ||
    tl === 'card // card' ||
    /^card\s*\/\/\s*/.test(tl) ||
    /\s*\/\/\s*card$/.test(tl)
  ) {
    return true;
  }
  return false;
}

/**
 * Determines whether a Scryfall `all_parts` entry represents a token, emblem, dungeon,
 * or official game marker produced/used by `sourceCard` (excluding regular playable MTG cards
 * referenced by `combo_piece`, meld halves/results, and substitute checklist cards).
 */
export function isRelevantRelatedPart(
  part: ScryfallRelatedCard,
  sourceCard?: Pick<ScryfallCard, 'id' | 'name'>
): boolean {
  if (!part || !part.id || !part.name) return false;
  if (sourceCard?.id && part.id === sourceCard.id) return false;
  if (/\b(?:substitute|checklist)\s+card\b/i.test(part.name)) return false;

  const comp = (part.component || '').toLowerCase();
  if (comp === 'token') return true;

  if (comp === 'combo_piece') {
    if (
      sourceCard?.name &&
      normalizeCardName(part.name) === normalizeCardName(sourceCard.name)
    ) {
      return false;
    }
    return isMarkerOrHelperTypeLine(part.type_line);
  }

  return false;
}

/**
 * Classifies a resolved token/emblem/marker into a clean UI filter bucket.
 */
export function classifyDeckTokenCategory(
  typeLine: string,
  layout?: string
): DeckTokenCategory {
  const tl = (typeLine || '').trim().toLowerCase();
  if (
    layout === 'emblem' ||
    /\bemblem\b/.test(tl) ||
    /\bdungeon\b/.test(tl) ||
    tl === 'card' ||
    tl === 'card // card' ||
    /^card\s*\/\/\s*/.test(tl) ||
    /\s*\/\/\s*card$/.test(tl)
  ) {
    return 'emblem_marker';
  }
  if (/\bcreature\b/.test(tl)) {
    return 'creature';
  }
  if (/\btoken\b/.test(tl) || /\bartifact\b/.test(tl) || /\benchantment\b/.test(tl) || /\bland\b/.test(tl)) {
    return 'noncreature';
  }
  return 'emblem_marker';
}

interface ExtractedTokenFaceData {
  name: string;
  typeLine: string;
  power?: string;
  toughness?: string;
  loyalty?: string;
  colors: string[];
  oracleText?: string;
  image?: string;
  imageBack?: string;
  oracleId?: string;
  isDoubleFaced: boolean;
  isCleanPrinting: boolean;
}

function pickFaceImage(
  uris?: NonNullable<ScryfallCard['image_uris']>,
  size: 'grid' | 'display' = 'grid'
): string | undefined {
  if (!uris) return undefined;
  const candidate =
    size === 'display'
      ? uris.display || uris.large || uris.grid || uris.normal || uris.jpeg
      : uris.grid || uris.normal || uris.jpeg || uris.display || uris.large || uris.crop || uris.border_crop;
  return sanitizeScryfallImageUrl(candidate);
}

/**
 * Extracts effective token characteristics from a Scryfall token card.
 * Crucial MTG handling: Commander precons frequently print two UNRELATED tokens back-to-back
 * on a single `double_faced_token` (e.g., `Treasure // Zombie`). When `partName` does NOT
 * contain `//` and neither face transforms into the other (unlike `Incubator // Phyrexian`
 * or `Day // Night` or `The Initiative // Undercity`), we isolate ONLY the matching face!
 */
export function extractEffectiveTokenData(
  tokenCard: ScryfallCard,
  partName: string
): ExtractedTokenFaceData {
  const faces = Array.isArray(tokenCard.card_faces) ? tokenCard.card_faces : [];
  if (faces.length >= 2) {
    const cleanPart = (partName || '').trim();
    const partIsDfc = cleanPart.includes('//');
    const isTransformToken =
      tokenCard.layout === 'transform' ||
      tokenCard.layout === 'modal_dfc' ||
      faces.some((f) => /\btransform\b/i.test(f.oracle_text || ''));
    const face0Type = (faces[0]?.type_line || '').trim().toLowerCase();
    const face1Type = (faces[1]?.type_line || '').trim().toLowerCase();
    const isCardOrDungeon = (tl: string) => tl === 'card' || /\bdungeon\b/.test(tl);
    const bothSidesAreLinkedMarkers =
      !/\btoken\b/.test(face0Type) &&
      !/\btoken\b/.test(face1Type) &&
      isMarkerOrHelperTypeLine(face0Type) &&
      isMarkerOrHelperTypeLine(face1Type) &&
      (isCardOrDungeon(face0Type) || isCardOrDungeon(face1Type));

    if (!partIsDfc && !isTransformToken && !bothSidesAreLinkedMarkers) {
      const normPart = normalizeCardName(cleanPart);
      const matchedFace = faces.find(
        (f) => f.name && normalizeCardName(f.name) === normPart
      );
      if (matchedFace) {
        const faceImage =
          pickFaceImage(matchedFace.image_uris, 'grid') ||
          sanitizeScryfallImageUrl(extractScryfallImage(tokenCard, 'grid'));
        return {
          name: (matchedFace.name || cleanPart || tokenCard.name).trim(),
          typeLine: (matchedFace.type_line || tokenCard.type_line || 'Token').trim(),
          power: matchedFace.power ?? undefined,
          toughness: matchedFace.toughness ?? undefined,
          loyalty: matchedFace.loyalty ?? undefined,
          colors: Array.isArray(matchedFace.colors) ? matchedFace.colors.filter(Boolean) : [],
          oracleText: (matchedFace.oracle_text || '').trim() || undefined,
          image: faceImage,
          imageBack: undefined,
          oracleId: matchedFace.oracle_id || undefined,
          isDoubleFaced: false,
          isCleanPrinting: false,
        };
      }
    }

    const front = faces[0];
    const back = faces[1];
    const frontImg =
      pickFaceImage(front?.image_uris, 'grid') ||
      sanitizeScryfallImageUrl(extractScryfallImage(tokenCard, 'grid'));
    const backImg =
      pickFaceImage(back?.image_uris, 'grid') ||
      sanitizeScryfallImageUrl(extractScryfallBackImage(tokenCard));
    const combinedOracle = extractScryfallOracleText(tokenCard).trim() || undefined;
    const cols = extractScryfallColors(tokenCard);
    return {
      name: (tokenCard.name || cleanPart).trim(),
      typeLine: (tokenCard.type_line || [front?.type_line, back?.type_line].filter(Boolean).join(' // ') || 'Token').trim(),
      power: front?.power ?? back?.power ?? tokenCard.power ?? undefined,
      toughness: front?.toughness ?? back?.toughness ?? tokenCard.toughness ?? undefined,
      loyalty: front?.loyalty ?? back?.loyalty ?? tokenCard.loyalty ?? undefined,
      colors: cols,
      oracleText: combinedOracle,
      image: frontImg,
      imageBack: backImg,
      oracleId: extractScryfallOracleId(tokenCard),
      isDoubleFaced: Boolean(backImg),
      isCleanPrinting: true,
    };
  }

  return {
    name: (tokenCard.name || partName || 'Token').trim(),
    typeLine: (tokenCard.type_line || 'Token').trim(),
    power: tokenCard.power ?? undefined,
    toughness: tokenCard.toughness ?? undefined,
    loyalty: tokenCard.loyalty ?? undefined,
    colors: extractScryfallColors(tokenCard),
    oracleText: (extractScryfallOracleText(tokenCard) || '').trim() || undefined,
    image: sanitizeScryfallImageUrl(extractScryfallImage(tokenCard, 'grid')),
    imageBack: sanitizeScryfallImageUrl(extractScryfallBackImage(tokenCard)),
    oracleId: extractScryfallOracleId(tokenCard),
    isDoubleFaced: Boolean(sanitizeScryfallImageUrl(extractScryfallBackImage(tokenCard))),
    isCleanPrinting: true,
  };
}

/**
 * Builds a deterministic functional signature for deduplicating identical MTG tokens across sets.
 */
export function buildTokenFunctionalKey(data: {
  name: string;
  typeLine: string;
  power?: string;
  toughness?: string;
  loyalty?: string;
  colors?: string[];
  oracleText?: string;
}): string {
  const normName = normalizeCardName(data.name);
  const normType = normalizeCardName(data.typeLine);
  const normStats = `${(data.power || '').trim()}/${(data.toughness || '').trim()}/${(data.loyalty || '').trim()}`;
  const normColors = [...(data.colors || [])].map((c) => c.toUpperCase()).sort().join('');
  // Ignore parenthetical reminder text variance across printings while preserving all functional rules text
  const strippedOracle = (data.oracleText || '').replace(/\([^)]*\)/g, ' ');
  const normOracle = normalizeCardName(strippedOracle);
  return `${normName}|${normType}|${normStats}|${normColors}|${normOracle}`;
}

interface DeckCardWithZone {
  card: DeckCard;
  zone: DeckTokenSourceZone;
}

function collectDeckCardsWithZones(deck: DeckRecord): DeckCardWithZone[] {
  const out: DeckCardWithZone[] = [];
  if (deck.commander) out.push({ card: deck.commander, zone: 'commander' });
  if (deck.partnerCommander) out.push({ card: deck.partnerCommander, zone: 'commander' });
  for (const c of deck.mainboard || []) out.push({ card: c, zone: 'mainboard' });
  for (const c of deck.sideboard || []) out.push({ card: c, zone: 'sideboard' });
  for (const c of deck.maybeboard || []) out.push({ card: c, zone: 'maybeboard' });
  return out;
}

/**
 * Builds a stable signature for caching deck token scans across all zones.
 */
export function getDeckTokensSignature(deck: DeckRecord): string {
  const items = collectDeckCardsWithZones(deck);
  const tokens = items
    .map(
      ({ card, zone }) =>
        `${zone}:${getSourceCardCacheKey(card)}:${Math.max(1, Math.round(Number(card.qty) || 1))}`
    )
    .sort();
  return `${deck.id}|${tokens.join(';')}`;
}

/**
 * Synchronous lookup for a warm cached token scan result (avoids spinner flash on tab switch).
 */
export function getCachedDeckTokens(deck: DeckRecord): DeckTokensScanResult | null {
  const sig = getDeckTokensSignature(deck);
  const hit = deckTokensResultCache.get(sig);
  if (!hit) return null;
  if (Date.now() - hit.ts > CACHE_TTL_MS) {
    deckTokensResultCache.delete(sig);
    return null;
  }
  return hit.result;
}

const ZONE_PRIORITY: Record<DeckTokenSourceZone, number> = {
  commander: 0,
  mainboard: 1,
  sideboard: 2,
  maybeboard: 3,
};

const CATEGORY_PRIORITY: Record<DeckTokenCategory, number> = {
  creature: 0,
  noncreature: 1,
  emblem_marker: 2,
};

/**
 * Resolves all tokens, emblems, dungeons, and game markers produced by cards in a deck
 * using Scryfall's official `all_parts` metadata with batched `/cards/collection` requests
 * and three-tier session caching.
 */
export async function resolveDeckTokens(
  deck: DeckRecord,
  options?: {
    forceRefresh?: boolean;
    priceSettings?: PriceSettings;
    signal?: AbortSignal;
  }
): Promise<DeckTokensScanResult> {
  const forceRefresh = Boolean(options?.forceRefresh);
  const priceSettings = options?.priceSettings || DEFAULT_PRICE_SETTINGS;
  const signal = options?.signal;
  const deckSig = getDeckTokensSignature(deck);

  if (!forceRefresh) {
    const cached = getCachedDeckTokens(deck);
    if (cached) return cached;
  }

  const allWithZones = collectDeckCardsWithZones(deck);
  if (allWithZones.length === 0) {
    const empty: DeckTokensScanResult = {
      deckSig,
      tokens: [],
      scannedCardsCount: 0,
      unresolvedCardsCount: 0,
      fetchedAt: Date.now(),
    };
    setBoundedCache(deckTokensResultCache, deckSig, { ts: empty.fetchedAt, result: empty }, MAX_DECK_RESULT_CACHE);
    return empty;
  }

  const now = Date.now();
  const uniqueBySourceKey = new Map<string, DeckCard>();
  for (const { card } of allWithZones) {
    const key = getSourceCardCacheKey(card);
    if (!uniqueBySourceKey.has(key)) {
      uniqueBySourceKey.set(key, card);
    }
  }

  // Step 1: Resolve source cards not yet in `sourceCardPartsCache`
  const cardsToResolve: DeckCard[] = [];
  for (const [key, card] of uniqueBySourceKey.entries()) {
    const cached = !forceRefresh ? sourceCardPartsCache.get(key) : undefined;
    if (!cached || now - cached.ts > CACHE_TTL_MS) {
      cardsToResolve.push(card);
    }
  }

  let unresolvedCardsCount = 0;
  if (cardsToResolve.length > 0) {
    const lookup = await resolveScryfallEntriesBatch(cardsToResolve, {
      signal,
      allowPartialFailure: true,
    });
    const resolvedTs = Date.now();
    for (const card of cardsToResolve) {
      const key = getSourceCardCacheKey(card);
      const sc = findResolvedCard(card, lookup);
      if (!sc) {
        unresolvedCardsCount++;
        continue;
      }
      const relevantParts = Array.isArray(sc.all_parts)
        ? sc.all_parts.filter((part) => isRelevantRelatedPart(part, sc))
        : [];
      setBoundedCache(
        sourceCardPartsCache,
        key,
        { ts: resolvedTs, parts: relevantParts },
        MAX_SOURCE_CACHE
      );
    }
  }

  // Step 2: Gather all unique token UUIDs needed & map producer -> parts
  const neededTokenIds = new Set<string>();
  const cardPartsLinks: Array<{
    producer: DeckTokenProducer;
    part: ScryfallRelatedCard;
  }> = [];

  for (const { card, zone } of allWithZones) {
    const key = getSourceCardCacheKey(card);
    const cached = sourceCardPartsCache.get(key);
    if (!cached || cached.parts.length === 0) continue;
    const producer: DeckTokenProducer = {
      cardId: card.id,
      name: card.name,
      printedName: card.printedName,
      zone,
      qty: Math.max(1, Math.round(Number(card.qty) || 1)),
      scryfallId: card.scryfallId,
      image: card.image,
    };
    for (const part of cached.parts) {
      cardPartsLinks.push({ producer, part });
      if (UUID_REGEX.test(part.id)) {
        const cachedTok = !forceRefresh ? tokenCardDetailCache.get(part.id) : undefined;
        if (!cachedTok || now - cachedTok.ts > CACHE_TTL_MS) {
          neededTokenIds.add(part.id);
        }
      }
    }
  }

  // Step 3: Batch-fetch full Scryfall token details (artwork, P/T, colors, oracle text, prices, set)
  if (neededTokenIds.size > 0) {
    const batchIds: BatchIdentifier[] = Array.from(neededTokenIds).map((id) => ({ id }));
    try {
      const tokenCards = await resolveScryfallBatch(batchIds, undefined, signal);
      const fetchedTs = Date.now();
      for (const tc of tokenCards) {
        if (tc.id) {
          setBoundedCache(
            tokenCardDetailCache,
            tc.id,
            { ts: fetchedTs, card: tc },
            MAX_TOKEN_DETAIL_CACHE
          );
        }
      }
    } catch (err) {
      if (isAbortError(err)) throw err;
      // Non-fatal fallback: keep any part metadata already available even if token detail fetch partially fails
    }
  }

  // Step 4: Deduplicate tokens across sets/artworks while aggregating producers & printing variants
  const entriesByKey = new Map<string, DeckTokenEntry & { _primaryClean: boolean }>();
  const oracleToEntryKey = new Map<string, string>();

  for (const { producer, part } of cardPartsLinks) {
    const detail = tokenCardDetailCache.get(part.id)?.card;
    const extracted: ExtractedTokenFaceData = detail
      ? extractEffectiveTokenData(detail, part.name)
      : {
          name: part.name,
          typeLine: part.type_line || 'Token',
          colors: [],
          image: UUID_REGEX.test(part.id)
            ? `https://api.scryfall.com/cards/${encodeURIComponent(part.id)}?format=image&version=grid`
            : undefined,
          isDoubleFaced: false,
          isCleanPrinting: true,
        };

    const category = classifyDeckTokenCategory(extracted.typeLine, detail?.layout);
    const funcKey = buildTokenFunctionalKey(extracted);
    const matchedOracleKey =
      extracted.oracleId && extracted.isCleanPrinting
        ? oracleToEntryKey.get(extracted.oracleId)
        : undefined;
    const entryKey = matchedOracleKey || funcKey;
    if (extracted.oracleId && extracted.isCleanPrinting && !oracleToEntryKey.has(extracted.oracleId)) {
      oracleToEntryKey.set(extracted.oracleId, entryKey);
    }

    const priceEur = detail ? extractScryfallPriceEur(detail, false, priceSettings) : 0;
    const variant: DeckTokenPrintingVariant = {
      scryfallId: detail?.id || part.id,
      setCode: (detail?.set || '').toUpperCase(),
      setName: detail?.set_name || '',
      collectorNumber: detail?.collector_number,
      image: extracted.image,
      imageBack: extracted.imageBack,
      artist: detail?.artist,
      priceEur: priceEur > 0 ? priceEur : undefined,
      cardmarketUrl: sanitizeCardmarketUrl(detail?.purchase_uris?.cardmarket),
      scryfallUri: sanitizeScryfallPageUrl(detail?.scryfall_uri),
      isCleanPrinting: extracted.isCleanPrinting,
    };

    const existing = entriesByKey.get(entryKey);
    if (!existing) {
      entriesByKey.set(entryKey, {
        key: entryKey,
        scryfallId: variant.scryfallId,
        oracleId: extracted.oracleId,
        name: extracted.name,
        typeLine: extracted.typeLine,
        category,
        power: extracted.power,
        toughness: extracted.toughness,
        loyalty: extracted.loyalty,
        colors: extracted.colors,
        oracleText: extracted.oracleText,
        image: extracted.image,
        imageBack: extracted.imageBack,
        setCode: variant.setCode || undefined,
        setName: variant.setName || undefined,
        collectorNumber: variant.collectorNumber,
        artist: variant.artist,
        priceEur: variant.priceEur,
        cardmarketUrl: variant.cardmarketUrl,
        scryfallUri: variant.scryfallUri,
        isDoubleFaced: extracted.isDoubleFaced,
        producers: [{ ...producer }],
        variants: [variant],
        _primaryClean: extracted.isCleanPrinting,
      });
    } else {
      // Merge producer (deduplicate by normalized card name + zone, summing qty)
      const existingProducer = existing.producers.find(
        (p) =>
          p.zone === producer.zone &&
          (p.cardId === producer.cardId || normalizeCardName(p.name) === normalizeCardName(producer.name))
      );
      if (existingProducer) {
        if (existingProducer.cardId !== producer.cardId) {
          existingProducer.qty += producer.qty;
        }
      } else {
        existing.producers.push({ ...producer });
      }

      // Track distinct artwork/set printings
      const hasVariant = existing.variants.some((v) => v.scryfallId === variant.scryfallId);
      if (!hasVariant) {
        existing.variants.push(variant);
      }

      // Upgrade primary display printing when a cleaner single-faced or imaged printing appears
      const shouldUpgradePrimary =
        (!existing.image && Boolean(variant.image)) ||
        (!existing._primaryClean && Boolean(variant.isCleanPrinting) && Boolean(variant.image));
      if (shouldUpgradePrimary) {
        existing.scryfallId = variant.scryfallId;
        existing.image = variant.image;
        existing.imageBack = variant.imageBack;
        existing.isDoubleFaced = extracted.isDoubleFaced;
        existing.setCode = variant.setCode || existing.setCode;
        existing.setName = variant.setName || existing.setName;
        existing.collectorNumber = variant.collectorNumber || existing.collectorNumber;
        existing.artist = variant.artist || existing.artist;
        existing.cardmarketUrl = variant.cardmarketUrl || existing.cardmarketUrl;
        existing.scryfallUri = variant.scryfallUri || existing.scryfallUri;
        existing.priceEur = variant.priceEur ?? existing.priceEur;
        existing._primaryClean = Boolean(variant.isCleanPrinting);
      } else {
        if (!existing.cardmarketUrl && variant.cardmarketUrl) {
          existing.cardmarketUrl = variant.cardmarketUrl;
        }
        if (!existing.scryfallUri && variant.scryfallUri) {
          existing.scryfallUri = variant.scryfallUri;
        }
        if (!existing.priceEur && variant.priceEur) {
          existing.priceEur = variant.priceEur;
        }
      }
    }
  }

  const tokens: DeckTokenEntry[] = Array.from(entriesByKey.values())
    .map(({ _primaryClean: _, ...entry }) => {
      entry.producers.sort(
        (a, b) => ZONE_PRIORITY[a.zone] - ZONE_PRIORITY[b.zone] || a.name.localeCompare(b.name)
      );
      entry.variants.sort((a, b) => {
        if (a.scryfallId === entry.scryfallId) return -1;
        if (b.scryfallId === entry.scryfallId) return 1;
        return (a.setCode || '').localeCompare(b.setCode || '');
      });
      return entry;
    })
    .sort((a, b) => {
      const prodDiff = b.producers.length - a.producers.length;
      if (prodDiff !== 0) return prodDiff;
      const catDiff = CATEGORY_PRIORITY[a.category] - CATEGORY_PRIORITY[b.category];
      if (catDiff !== 0) return catDiff;
      return a.name.localeCompare(b.name);
    });

  const result: DeckTokensScanResult = {
    deckSig,
    tokens,
    scannedCardsCount: uniqueBySourceKey.size,
    unresolvedCardsCount,
    fetchedAt: Date.now(),
  };

  setBoundedCache(deckTokensResultCache, deckSig, { ts: result.fetchedAt, result }, MAX_DECK_RESULT_CACHE);
  return result;
}

/**
 * Filters a deck token scan by active deck zones (Commander & Mainboard are always active;
 * Sideboard and Maybeboard are toggleable). Returns new token entries with filtered producer lists.
 */
export function filterTokensByZones(
  tokens: DeckTokenEntry[],
  options: { includeSideboard: boolean; includeMaybeboard: boolean }
): DeckTokenEntry[] {
  const out: DeckTokenEntry[] = [];
  for (const tok of tokens) {
    const activeProducers = tok.producers.filter((p) => {
      if (p.zone === 'commander' || p.zone === 'mainboard') return true;
      if (p.zone === 'sideboard') return options.includeSideboard;
      if (p.zone === 'maybeboard') return options.includeMaybeboard;
      return false;
    });
    if (activeProducers.length === 0) continue;
    out.push({
      ...tok,
      producers: activeProducers,
    });
  }
  return out;
}

/**
 * Checks whether the user owns physical copies of a token/emblem/marker in their Vault collection.
 * Strictly guards against false positives on regular cards sharing a name (e.g. Tarmogoyf).
 */
export function findOwnedTokenQty(
  token: Pick<DeckTokenEntry, 'scryfallId' | 'name' | 'power' | 'toughness' | 'variants'>,
  collection: ReadonlyArray<
    Pick<CardRecord, 'scryfallId' | 'name' | 'typeLine' | 'power' | 'toughness' | 'qty'>
  >
): number {
  if (!collection.length) return 0;
  const variantIds = new Set<string>([
    token.scryfallId,
    ...(token.variants || []).map((v) => v.scryfallId),
  ]);
  const normTokenName = normalizeCardName(token.name);
  let total = 0;
  for (const card of collection) {
    const qty = Math.max(1, Math.round(Number(card.qty) || 1));
    if (card.scryfallId && variantIds.has(card.scryfallId)) {
      total += qty;
      continue;
    }
    const tl = (card.typeLine || '').toLowerCase();
    const isCollectionTokenLike =
      /\btoken\b/.test(tl) || /\bemblem\b/.test(tl) || /\bdungeon\b/.test(tl) || tl === 'card';
    if (!isCollectionTokenLike) continue;
    if (normalizeCardName(card.name) !== normTokenName) continue;
    if (
      token.power !== undefined &&
      token.toughness !== undefined &&
      card.power !== undefined &&
      card.toughness !== undefined &&
      (String(card.power) !== String(token.power) || String(card.toughness) !== String(token.toughness))
    ) {
      continue;
    }
    total += qty;
  }
  return total;
}

/**
 * Formats a clean copyable plain-text checklist of tokens & producers for deck prep or purchasing.
 */
export function formatDeckTokensChecklist(
  deckName: string,
  tokens: DeckTokenEntry[]
): string {
  const lines: string[] = [
    `Token & Pedine — ${deckName || 'Mazzo'} (${tokens.length})`,
    '',
  ];
  for (const tok of tokens) {
    const pt = tok.power && tok.toughness ? ` ${tok.power}/${tok.toughness}` : '';
    const col = tok.colors.length ? ` [${tok.colors.join('')}]` : '';
    const producersText = tok.producers.map((p) => p.name).join(', ');
    lines.push(`• ${tok.name}${pt}${col} — ${tok.typeLine}`);
    if (tok.oracleText) {
      lines.push(`  Testo: ${tok.oracleText.replace(/\s+/g, ' ').trim()}`);
    }
    lines.push(`  Prodotto da: ${producersText}`);
  }
  return lines.join('\n');
}

/**
 * Builds a standalone print-ready A4 HTML document (3x3 grid, 63×88mm standard MTG size with cut lines)
 * for printing physical token proxies.
 */
export function buildTokenProxyPrintHtml(
  deckName: string,
  items: Array<{ name: string; image?: string; scryfallId?: string; qty: number }>
): string {
  const escHtml = (s: string) =>
    s
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');

  const expanded: Array<{ name: string; imgUrl: string }> = [];
  for (const item of items) {
    const safeQty = Math.min(24, Math.max(0, Math.floor(Number(item.qty) || 0)));
    const safeImg =
      sanitizeScryfallImageUrl(item.image) ||
      (item.scryfallId && UUID_REGEX.test(item.scryfallId)
        ? `https://api.scryfall.com/cards/${encodeURIComponent(item.scryfallId)}?format=image&version=display`
        : getFallbackCardSvg(item.name));
    for (let i = 0; i < safeQty; i++) {
      expanded.push({ name: item.name, imgUrl: safeImg });
    }
  }

  const pages: string[] = [];
  for (let i = 0; i < expanded.length; i += 9) {
    const slice = expanded.slice(i, i + 9);
    const imgs = slice
      .map(
        (c) =>
          `<img src="${escHtml(c.imgUrl)}" data-fallback="${escHtml(getFallbackCardSvg(c.name))}" alt="${escHtml(c.name)}" referrerpolicy="no-referrer" onerror="this.onerror=null;this.src=this.dataset.fallback;" />`
      )
      .join('');
    pages.push(`<div class="page">${imgs}</div>`);
  }

  return `<!doctype html><html><head><meta charset="utf-8"><title>Proxy Token A4 - ${escHtml(deckName || 'Mazzo')}</title><style>@page{size:A4;margin:6mm}body{margin:0;background:#fff}.page{display:grid;grid-template-columns:repeat(3,63mm);gap:1.5mm;justify-content:center;page-break-after:always;break-after:page;padding-top:4mm}.page:last-child{page-break-after:auto;break-after:auto}img{width:63mm;height:88mm;object-fit:cover;border:0.25mm dashed #94a3b8;box-sizing:border-box}</style></head><body>${pages.join('')}</body></html>`;
}

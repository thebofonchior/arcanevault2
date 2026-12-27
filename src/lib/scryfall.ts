import type {
  CardRecord,
  DeckCard,
  DeckRecord,
  PriceSettings,
  PricesSnapshot,
  WishlistRecord,
} from '../types/mtg';
import {
  LEGALITY_EPOCH,
  createTimeoutSignal,
  isNonEnglishVintagePricingMismatch,
  normalizeCardName,
  normalizeSearchText,
  sanitizeExternalUrl,
} from './mtgUtils';
import { registerSessionCleanupHook } from './sessionCleanup';

export interface ScryfallRelatedCard {
  object?: string;
  id: string;
  component: string;
  name: string;
  type_line: string;
  uri: string;
}

export interface ScryfallCard {
  id: string;
  oracle_id?: string;
  lang?: string;
  name: string;
  printed_name?: string;
  set: string;
  set_name: string;
  set_type?: string;
  collector_number: string;
  rarity: string;
  type_line: string;
  mana_cost?: string;
  cmc: number;
  colors?: string[];
  color_identity?: string[];
  oracle_text?: string;
  power?: string;
  toughness?: string;
  loyalty?: string;
  artist?: string;
  released_at?: string;
  legalities?: Record<string, string>;
  prices?: {
    eur?: string | null;
    eur_foil?: string | null;
    eur_etched?: string | null;
    usd?: string | null;
    usd_foil?: string | null;
    usd_etched?: string | null;
  };
  purchase_uris?: {
    cardmarket?: string;
    tcgplayer?: string;
  };
  related_uris?: {
    edhrec?: string;
  };
  image_uris?: {
    // Scryfall Oct 14, 2026 WebP keys + renamed legacy JPEG key (preferred)
    thumb?: string;
    grid?: string;
    display?: string;
    crop?: string;
    art?: string;
    jpeg?: string;
    // Deprecated legacy keys (scheduled removal Jan 1, 2027)
    small?: string;
    normal?: string;
    large?: string;
    border_crop?: string;
    art_crop?: string;
  };
  card_faces?: Array<{
    name?: string;
    printed_name?: string;
    oracle_id?: string;
    mana_cost?: string;
    cmc?: number;
    type_line?: string;
    oracle_text?: string;
    power?: string;
    toughness?: string;
    loyalty?: string;
    colors?: string[];
    image_uris?: {
      thumb?: string;
      grid?: string;
      display?: string;
      crop?: string;
      art?: string;
      jpeg?: string;
      small?: string;
      normal?: string;
      large?: string;
      border_crop?: string;
      art_crop?: string;
    };
  }>;
  prints_search_uri?: string;
  scryfall_uri?: string;
  edhrec_rank?: number;
  reserved?: boolean;
  digital?: boolean;
  games?: string[];
  produced_mana?: string[];
  layout?: string;
  all_parts?: ScryfallRelatedCard[];
}

export interface ScryfallSearchResponse {
  data: ScryfallCard[];
  has_more: boolean;
  total_cards: number;
  next_page?: string;
}

import {
  DEFAULT_PRICE_SETTINGS,
  computePriceFromSnapshot,
  sanitizePricesSnapshot,
} from './priceUtils';
export { DEFAULT_PRICE_SETTINGS, computePriceFromSnapshot, sanitizePricesSnapshot };

export type ScryfallImageSize =
  | 'normal'
  | 'small'
  | 'art_crop'
  | 'grid'
  | 'thumb'
  | 'display'
  | 'crop'
  | 'art';

function pickScryfallImageFromUris(
  uris: ScryfallCard['image_uris'],
  size: ScryfallImageSize
): string | undefined {
  if (!uris) return undefined;
  switch (size) {
    case 'small':
    case 'thumb':
      return uris.thumb || uris.small || uris.grid || uris.normal || uris.jpeg;
    case 'art_crop':
    case 'art':
      return uris.art || uris.art_crop || uris.grid || uris.normal || uris.jpeg;
    case 'display':
      return uris.display || uris.large || uris.grid || uris.normal || uris.jpeg;
    case 'crop':
      return uris.crop || uris.border_crop || uris.grid || uris.normal || uris.jpeg;
    case 'grid':
    case 'normal':
    default:
      return uris.grid || uris.normal || uris.jpeg || uris.display || uris.large || uris.crop || uris.border_crop;
  }
}

export function extractScryfallImage(
  card: ScryfallCard,
  size: ScryfallImageSize = 'normal'
): string | undefined {
  return (
    pickScryfallImageFromUris(card.image_uris, size) ||
    pickScryfallImageFromUris(card.card_faces?.[0]?.image_uris, size)
  );
}

export function extractScryfallBackImage(card: ScryfallCard): string | undefined {
  return pickScryfallImageFromUris(card.card_faces?.[1]?.image_uris, 'grid');
}

export function extractPricesSnapshot(card: ScryfallCard): PricesSnapshot {
  return sanitizePricesSnapshot(card.prices) || {};
}

export function extractScryfallPriceEur(
  card: ScryfallCard,
  foil = false,
  settings: PriceSettings = DEFAULT_PRICE_SETTINGS
): number {
  return computePriceFromSnapshot(card.prices as PricesSnapshot | undefined, foil, settings);
}

export function extractScryfallManaCost(card: ScryfallCard): string {
  if (card.mana_cost) return card.mana_cost;
  if (card.card_faces?.length) {
    return card.card_faces
      .map((f) => f.mana_cost || '')
      .filter(Boolean)
      .join(' // ');
  }
  return '';
}

export function extractScryfallOracleText(card: ScryfallCard): string {
  if (card.oracle_text) return card.oracle_text;
  if (card.card_faces?.length) {
    return card.card_faces
      .map((f) => (f.name ? `${f.name}: ${f.oracle_text || ''}` : f.oracle_text || ''))
      .filter(Boolean)
      .join('\n//\n');
  }
  return '';
}

/**
 * Extracts card colors across single-faced and double-faced/reversible cards.
 * For Transform/Meld DFCs where top-level `colors` is omitted by Scryfall, uses front-face colors (CR 712.8a);
 * `color_identity` already tracks both faces for Commander identity.
 */
export function extractScryfallColors(card: ScryfallCard): string[] {
  if (Array.isArray(card.colors) && card.colors.length > 0) {
    return card.colors;
  }
  if (Array.isArray(card.card_faces) && card.card_faces.length > 0) {
    if (card.layout === 'transform' || card.layout === 'meld' || card.layout === 'modal_dfc') {
      return Array.isArray(card.card_faces[0]?.colors) ? card.card_faces[0].colors : [];
    }
    const seen = new Set<string>();
    for (const face of card.card_faces) {
      if (Array.isArray(face.colors)) {
        for (const col of face.colors) {
          if (col) seen.add(col);
        }
      }
    }
    if (seen.size > 0) return Array.from(seen);
  }
  return Array.isArray(card.colors) ? card.colors : [];
}

/**
 * Extracts mana value safely including `reversible_card` layouts where Scryfall places `cmc` on `card_faces[0]`.
 */
export function extractScryfallCmc(card: ScryfallCard): number {
  if (card.cmc !== undefined && card.cmc !== null && Number.isFinite(Number(card.cmc))) {
    return Number(card.cmc);
  }
  const faceCmc = card.card_faces?.[0]?.cmc;
  if (faceCmc !== undefined && faceCmc !== null && Number.isFinite(Number(faceCmc))) {
    return Number(faceCmc);
  }
  return 0;
}

/**
 * Extracts oracle_id safely including `reversible_card` layouts where Scryfall places `oracle_id` on `card_faces[0]`.
 */
export function extractScryfallOracleId(card: ScryfallCard): string | undefined {
  return card.oracle_id || card.card_faces?.[0]?.oracle_id || undefined;
}

export function scryfallToCardBase(
  card: ScryfallCard,
  foil = false,
  settings: PriceSettings = DEFAULT_PRICE_SETTINGS
): Omit<CardRecord, 'id' | 'addedAt' | 'albumId' | 'condition' | 'qty'> {
  const pricesSnapshot = extractPricesSnapshot(card);
  const priceEur = extractScryfallPriceEur(card, foil, settings);
  return {
    scryfallId: card.id,
    oracleId: extractScryfallOracleId(card),
    name: card.name,
    printedName: card.printed_name || card.card_faces?.[0]?.printed_name || undefined,
    setCode: (card.set || '???').toUpperCase(),
    setName: card.set_name,
    collectorNumber: card.collector_number,
    rarity: card.rarity,
    typeLine: card.type_line || card.card_faces?.[0]?.type_line || '',
    manaCost: extractScryfallManaCost(card),
    cmc: extractScryfallCmc(card),
    colors: extractScryfallColors(card),
    colorIdentity: card.color_identity || [],
    oracleText: extractScryfallOracleText(card),
    power: card.power ?? card.card_faces?.[0]?.power,
    toughness: card.toughness ?? card.card_faces?.[0]?.toughness,
    loyalty: card.loyalty ?? card.card_faces?.[0]?.loyalty,
    layout: card.layout,
    image: sanitizeExternalUrl(extractScryfallImage(card, 'normal')),
    imageBack: sanitizeExternalUrl(extractScryfallBackImage(card)),
    foil,
    priceEur,
    initialPrice: priceEur,
    pricesSnapshot,
    cardmarketUrl: sanitizeExternalUrl(card.purchase_uris?.cardmarket),
    edhrecUrl: sanitizeExternalUrl(card.related_uris?.edhrec),
    legalities: card.legalities,
  };
}

export function extractScryfallPriceUsd(card: ScryfallCard, foil = false): number | undefined {
  const snap = extractPricesSnapshot(card);
  const val = foil ? snap.usdFoil ?? snap.usd : snap.usd ?? snap.usdFoil;
  return val && val > 0 ? Number(val.toFixed(2)) : undefined;
}

export function scryfallToDeckCard(
  card: ScryfallCard,
  qty = 1,
  settings: PriceSettings = DEFAULT_PRICE_SETTINGS
): Omit<DeckCard, 'id'> {
  return {
    scryfallId: card.id,
    name: card.name,
    printedName: card.printed_name || card.card_faces?.[0]?.printed_name || undefined,
    setCode: (card.set || '???').toUpperCase(),
    setName: card.set_name,
    collectorNumber: card.collector_number,
    rarity: card.rarity,
    typeLine: card.type_line || card.card_faces?.[0]?.type_line || '',
    manaCost: extractScryfallManaCost(card),
    cmc: extractScryfallCmc(card),
    colors: extractScryfallColors(card),
    colorIdentity: card.color_identity || [],
    oracleText: extractScryfallOracleText(card),
    power: card.power ?? card.card_faces?.[0]?.power ?? undefined,
    toughness: card.toughness ?? card.card_faces?.[0]?.toughness ?? undefined,
    image: sanitizeExternalUrl(extractScryfallImage(card, 'normal')),
    imageBack: sanitizeExternalUrl(extractScryfallBackImage(card)),
    priceEur: extractScryfallPriceEur(card, false, settings),
    priceUsd: extractScryfallPriceUsd(card, false),
    edhrecRank: typeof card.edhrec_rank === 'number' ? card.edhrec_rank : undefined,
    reserved: Boolean(card.reserved),
    producedMana: Array.isArray(card.produced_mana) ? card.produced_mana : [],
    layout: card.layout,
    qty,
    legalities: card.legalities,
    cardmarketUrl: sanitizeExternalUrl(card.purchase_uris?.cardmarket),
    edhrecUrl: sanitizeExternalUrl(card.related_uris?.edhrec),
  };
}

export function scryfallToWishlistBase(
  card: ScryfallCard,
  wishlistId: string,
  qty = 1,
  settings: PriceSettings = DEFAULT_PRICE_SETTINGS,
  foil = false
): Omit<WishlistRecord, 'id' | 'addedAt'> {
  const pricesSnapshot = extractPricesSnapshot(card);
  const priceEur = extractScryfallPriceEur(card, foil, settings);
  return {
    scryfallId: card.id,
    name: card.name,
    printedName: card.printed_name || card.card_faces?.[0]?.printed_name || undefined,
    setCode: (card.set || '???').toUpperCase(),
    setName: card.set_name,
    collectorNumber: card.collector_number,
    rarity: card.rarity,
    typeLine: card.type_line || card.card_faces?.[0]?.type_line || '',
    manaCost: extractScryfallManaCost(card),
    cmc: extractScryfallCmc(card),
    colors: extractScryfallColors(card),
    colorIdentity: card.color_identity || [],
    oracleText: extractScryfallOracleText(card),
    image: sanitizeExternalUrl(extractScryfallImage(card, 'normal')),
    imageBack: sanitizeExternalUrl(extractScryfallBackImage(card)),
    foil,
    condition: 'NM',
    language: 'IT',
    qty,
    priceEur,
    initialPrice: priceEur,
    pricesSnapshot,
    cardmarketUrl: sanitizeExternalUrl(card.purchase_uris?.cardmarket),
    edhrecUrl: sanitizeExternalUrl(card.related_uris?.edhrec),
    legalities: card.legalities,
    wishlistId,
    priority: 'media',
  };
}

const delay = (ms: number): Promise<void> => new Promise<void>((r) => setTimeout(r, ms));

function makeAbortError(): Error {
  const err = new Error('Richiesta annullata');
  err.name = 'AbortError';
  return err;
}

export function isAbortError(err: unknown): boolean {
  return Boolean(
    err &&
      typeof err === 'object' &&
      ((err as { name?: string }).name === 'AbortError' ||
        (err as { code?: number }).code === 20)
  );
}

function delayWithAbort(ms: number, signal?: AbortSignal): Promise<void> {
  if (!signal) return delay(ms);
  if (signal.aborted) return Promise.reject(makeAbortError());
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(makeAbortError());
    };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

const SCRYFALL_MIN_INTERVAL_MS = 105;
let nextScryfallSlotMs = 0;

/** Propagate 429 Retry-After backoff globally so parallel callers respect Scryfall's cooldown */
function applyScryfallBackoff(waitMs: number): void {
  const target = Date.now() + Math.max(SCRYFALL_MIN_INTERVAL_MS, Math.min(10000, waitMs));
  if (target > nextScryfallSlotMs) {
    nextScryfallSlotMs = target;
  }
}

/**
 * Lightweight client-side pacer honoring Scryfall's <= 10 req/s (105ms) API etiquette
 * without starving parallel callers or advancing the global slot when aborted.
 */
async function waitScryfallSlot(signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) throw makeAbortError();
  const now = Date.now();
  const scheduled = Math.max(now, nextScryfallSlotMs);
  const reservedEnd = scheduled + SCRYFALL_MIN_INTERVAL_MS;
  nextScryfallSlotMs = reservedEnd;
  const waitMs = scheduled - now;
  if (waitMs > 0) {
    try {
      await delayWithAbort(waitMs, signal);
    } catch (err) {
      if (nextScryfallSlotMs === reservedEnd) {
        nextScryfallSlotMs = scheduled;
      }
      throw err;
    }
  }
  if (signal?.aborted) {
    if (nextScryfallSlotMs === reservedEnd) {
      nextScryfallSlotMs = scheduled;
    }
    throw makeAbortError();
  }
}

/**
 * Shared rate-limited fetch wrapper for all direct Scryfall REST endpoints
 * (e.g. Game Changers lookup, Daily Suggestions pool) so every module honors the 10 req/s pacer.
 */
export async function throttledScryfallFetch(url: string, init?: RequestInit): Promise<Response> {
  const signal = init?.signal ?? undefined;
  await waitScryfallSlot(signal);
  const res = await fetch(url, init);
  if (res.status === 429) {
    const retryAfter = parseFloat(res.headers.get('Retry-After') || '');
    const waitMs = Math.min(10000, Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1000 : 1000);
    applyScryfallBackoff(waitMs);
  }
  return res;
}

function createRequestSignal(callerSignal?: AbortSignal, timeoutMs = 12000): {
  signal: AbortSignal;
  cleanup: () => void;
} {
  if (!callerSignal) {
    return createTimeoutSignal(timeoutMs);
  }
  const controller = new AbortController();
  const onCallerAbort = () => controller.abort(callerSignal.reason);
  if (callerSignal.aborted) {
    controller.abort(callerSignal.reason);
    return { signal: controller.signal, cleanup: () => {} };
  }
  callerSignal.addEventListener('abort', onCallerAbort, { once: true });
  const timer = setTimeout(() => controller.abort(new Error('Timeout Scryfall')), timeoutMs);
  return {
    signal: controller.signal,
    cleanup: () => {
      clearTimeout(timer);
      callerSignal.removeEventListener('abort', onCallerAbort);
    },
  };
}

function escapeScryfallQuoted(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

/**
 * Normalizes smart quotes, typographic dashes, extra spaces, and single spaced slashes (" / " -> " // ")
 * before sending a card-name search to Scryfall.
 */
export function sanitizeCardSearchInput(raw: string): string {
  return (raw || '')
    .replace(/[’‘`´]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/[–—]/g, '-')
    .replace(/\s+\/\s+/g, ' // ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Strips common copy-pasted decklist/marketplace decorations from a card name:
 * leading quantities ("1x Sol Ring"), trailing set/collector ("Sol Ring (CMM) 410"),
 * foil markers ("*F*"), custom tags ("#Ramp"), and variant suffixes ("- Borderless").
 */
export function stripDecklistDecorations(raw: string): string {
  let s = sanitizeCardSearchInput(raw);
  // Leading copy quantity (1-99) only when followed by a letter (preserves cards like "1996 World Champion")
  s = s.replace(/^\d{1,2}\s*[xX×]?\s+(?=[A-Za-zÀ-ÿ'"!])/, '');
  // Strip inline tags like #Ramp or ^Have^
  s = s.replace(/\s+#\S+/g, '').replace(/\s+\^[^^]*\^/g, '');
  // Strip trailing foil/etched flags
  s = s.replace(/\s+\*[FE]\*\s*$/i, '');
  // Strip trailing set code + optional collector number: (CMM) 410 or [MH3] 123☆
  s = s.replace(/\s+[\[(][A-Za-z0-9]{2,6}[\])](?:\s+[A-Za-z0-9★☆†‡φ+-]+)?\s*$/, '');
  // Strip trailing marketplace finish/frame suffixes in parentheses OR after " - "
  s = s.replace(
    /\s+\((?:borderless|showcase|extended\s*art|full\s*art|retro\s*frame|foil(?:\s*etched)?|etched|promo|prerelease(?:\s*promo)?|surge\s*foil|textured\s*foil|serialized|alt(?:ernate)?\s*art|jp\s*alt|anime|halo\s*foil|confetti\s*foil|galaxy\s*foil|rainbow\s*foil|gilded\s*foil|step-and-compleat|oil\s*slick|double\s*rainbow|fracture\s*foil|mana\s*foil|raised\s*foil|first-place\s*foil|buy-a-box|bundle|box\s*topper|store\s*championship|planeswalker\s*stamp|the\s*list|oversized)\)\s*$/i,
    ''
  );
  s = s.replace(
    /\s+-\s+(?:borderless|showcase|extended\s*art|full\s*art|retro\s*frame|foil(?:\s*etched)?|etched|promo|prerelease|prerelease\s*promo|surge\s*foil|textured\s*foil|serialized|alt\s*art|alternate\s*art|jp\s*alt|anime|halo\s*foil|confetti\s*foil|galaxy\s*foil|rainbow\s*foil|gilded\s*foil|step-and-compleat|oil\s*slick)\b.*$/i,
    ''
  );
  return s.replace(/\s+/g, ' ').trim();
}

const SCRYFALL_BOOLEAN_WORDS = new Set(['or', 'and', 'not']);

/**
 * Builds a syntax-safe Scryfall query from a user-typed card name so that:
 * - boolean words inside card names ("Fight or Flight", "Stand or Fall", "Live or Die") are literal
 * - punctuation/operators (":", "/", "-", "!", "(", ")", '"', "=", "<", ">") never cause 400 errors
 * - split/DFC names with "//" stay intact
 * - omitted commas/apostrophes ("Atraxa Praetors Voice") still match via token search.
 */
export function buildSafeScryfallNameQuery(nameInput: string, extraFilter = ''): string {
  const clean = sanitizeCardSearchInput(nameInput);
  const suffix = extraFilter.trim();
  if (!clean) return suffix;

  let nameClause: string;
  // Unwrap balanced outer quotes (e.g. user typed `"Sol Ring"`) into an exact literal phrase instead of escaping them
  const outerQuoted = clean.length >= 3 && clean.startsWith('"') && clean.endsWith('"')
    ? clean.slice(1, -1).trim()
    : '';
  if (outerQuoted) {
    nameClause = `"${escapeScryfallQuoted(outerQuoted)}"`;
  } else if (clean.includes('//')) {
    nameClause = `"${escapeScryfallQuoted(clean)}"`;
  } else {
    const tokens = clean.split(' ').filter(Boolean);
    const safeTokens = tokens.map((tok) => {
      const lower = tok.toLowerCase();
      const needsQuoting =
        SCRYFALL_BOOLEAN_WORDS.has(lower) ||
        tok.startsWith('-') ||
        tok.startsWith('+') ||
        tok.startsWith('!') ||
        /[:/<>=()"{}\\]/.test(tok);
      return needsQuoting ? `"${escapeScryfallQuoted(tok)}"` : tok;
    });
    nameClause = safeTokens.join(' ');
  }

  return suffix ? `${nameClause} ${suffix}` : nameClause;
}

function getCardNameMatchScore(card: ScryfallCard, normQuery: string): number {
  if (!normQuery) return 4;
  const fullNames = [card.name, card.printed_name].filter((v): v is string => Boolean(v));
  const normFulls = fullNames.map((n) => normalizeSearchText(n));
  if (normFulls.some((n) => n === normQuery)) return 0;

  const faceNames: string[] = [];
  for (const n of fullNames) {
    if (n.includes('//')) {
      for (const part of n.split('//')) {
        if (part.trim()) faceNames.push(part.trim());
      }
    }
  }
  if (Array.isArray(card.card_faces)) {
    for (const face of card.card_faces) {
      if (face.name) faceNames.push(face.name);
      if (face.printed_name) faceNames.push(face.printed_name);
    }
  }
  const normFaces = faceNames.map((n) => normalizeSearchText(n));
  if (normFaces.some((n) => n === normQuery)) return 1;

  if (normFulls.some((n) => n.startsWith(normQuery)) || normFaces.some((n) => n.startsWith(normQuery))) {
    return 2;
  }
  if (normFulls.some((n) => n.includes(normQuery)) || normFaces.some((n) => n.includes(normQuery))) {
    return 3;
  }
  return 4;
}

/**
 * Ranks Scryfall search results so exact full-name and face-name matches always appear first,
 * preserving Scryfall's popularity order (order=edhrec) within each relevance tier.
 */
export function rankCardSearchResults(cards: ScryfallCard[], rawQuery: string): ScryfallCard[] {
  const normQ = normalizeSearchText(rawQuery);
  if (!normQ || cards.length <= 1) return cards;
  return [...cards].sort((a, b) => getCardNameMatchScore(a, normQ) - getCardNameMatchScore(b, normQ));
}

export async function searchScryfall(
  query: string,
  options?: {
    page?: number;
    order?: string;
    dir?: string;
    unique?: 'cards' | 'prints';
    includeMultilingual?: boolean;
    signal?: AbortSignal;
  }
): Promise<ScryfallSearchResponse> {
  if (options?.signal?.aborted) {
    throw makeAbortError();
  }
  const params = new URLSearchParams();
  params.set('q', query);
  if (options?.page && options.page > 1) params.set('page', String(options.page));
  if (options?.order) params.set('order', options.order);
  if (options?.dir) params.set('dir', options.dir);
  if (options?.unique) params.set('unique', options.unique);
  if (options?.includeMultilingual) params.set('include_multilingual', 'true');

  const url = `https://api.scryfall.com/cards/search?${params.toString()}`;
  let res: Response | null = null;
  let lastCleanup: (() => void) | null = null;
  for (let attempt = 1; attempt <= 3; attempt++) {
    if (options?.signal?.aborted) {
      throw makeAbortError();
    }
    await waitScryfallSlot(options?.signal);
    const { signal, cleanup } = createRequestSignal(options?.signal, 12000);
    lastCleanup = cleanup;
    try {
      res = await fetch(url, {
        headers: { Accept: 'application/json' },
        signal,
      });
    } catch (err) {
      cleanup();
      lastCleanup = null;
      if (options?.signal?.aborted) {
        throw makeAbortError();
      }
      if (attempt < 3) {
        await delayWithAbort(400 * attempt, options?.signal);
        continue;
      }
      throw err;
    }
    if (res.status === 429 || res.status >= 500) {
      cleanup();
      lastCleanup = null;
      const retryAfter = parseFloat(res.headers.get('Retry-After') || '');
      const waitMs = Math.min(5000, Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1000 : 400 * attempt);
      if (res.status === 429) applyScryfallBackoff(waitMs);
      if (attempt < 3) {
        await delayWithAbort(waitMs, options?.signal);
        continue;
      }
    }
    break;
  }
  try {
    if (!res) {
      throw new Error('Errore di rete verso Scryfall');
    }
    if (res.status === 404) {
      return { data: [], has_more: false, total_cards: 0 };
    }
    if (!res.ok) {
      const errBody = await res.json().catch(() => ({}));
      throw new Error(errBody?.details || `Errore Scryfall (${res.status})`);
    }
    const json = await res.json().catch(() => null);
    return {
      data: Array.isArray(json?.data) ? json.data : [],
      has_more: Boolean(json?.has_more),
      total_cards: Number(json?.total_cards || 0),
      next_page: typeof json?.next_page === 'string' ? json.next_page : undefined,
    };
  } finally {
    lastCleanup?.();
  }
}

export async function fetchCardNamedFuzzy(
  name: string,
  signal?: AbortSignal
): Promise<ScryfallCard | null> {
  const clean = sanitizeCardSearchInput(name);
  if (clean.length < 2) return null;
  if (signal?.aborted) throw makeAbortError();
  for (let attempt = 1; attempt <= 2; attempt++) {
    await waitScryfallSlot(signal);
    const { signal: reqSignal, cleanup } = createRequestSignal(signal, 8000);
    try {
      const res = await fetch(
        `https://api.scryfall.com/cards/named?fuzzy=${encodeURIComponent(clean)}`,
        { headers: { Accept: 'application/json' }, signal: reqSignal }
      );
      if (res.status === 429 && attempt < 2) {
        const retryAfter = parseFloat(res.headers.get('Retry-After') || '');
        const waitMs = Math.min(3000, Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1000 : 600);
        applyScryfallBackoff(waitMs);
        await delayWithAbort(waitMs, signal);
        continue;
      }
      if (!res.ok) return null;
      const json = (await res.json().catch(() => null)) as ScryfallCard | null;
      return json && typeof json.id === 'string' && typeof json.name === 'string' ? json : null;
    } catch (err) {
      if (signal?.aborted || isAbortError(err)) throw makeAbortError();
      return null;
    } finally {
      cleanup();
    }
  }
  return null;
}

const cardNameSearchCache = new Map<string, { ts: number; ttlMs: number; data: ScryfallCard[] }>();
const inFlightCardSearches = new Map<
  string,
  { promise: Promise<ScryfallCard[]>; controller: AbortController; waiters: number }
>();
const CARD_SEARCH_CACHE_TTL_MS = 2 * 60 * 1000;
const CARD_SEARCH_NEG_CACHE_TTL_MS = 30 * 1000;
const CARD_SEARCH_CACHE_MAX = 150;

export function clearCardSearchCache(): void {
  cardNameSearchCache.clear();
}

function getCachedCardSearch(key: string): ScryfallCard[] | null {
  const hit = cardNameSearchCache.get(key);
  if (!hit) return null;
  if (Date.now() - hit.ts > hit.ttlMs) {
    cardNameSearchCache.delete(key);
    return null;
  }
  return hit.data;
}

function setCachedCardSearch(key: string, data: ScryfallCard[]): void {
  if (cardNameSearchCache.size >= CARD_SEARCH_CACHE_MAX) {
    const first = cardNameSearchCache.keys().next().value;
    if (first) cardNameSearchCache.delete(first);
  }
  const ttlMs = data.length > 0 ? CARD_SEARCH_CACHE_TTL_MS : CARD_SEARCH_NEG_CACHE_TTL_MS;
  cardNameSearchCache.set(key, { ts: Date.now(), ttlMs, data });
}

function mergeUniqueCards(primary: ScryfallCard[], extra: ScryfallCard[]): ScryfallCard[] {
  const seen = new Set<string>();
  const out: ScryfallCard[] = [];
  for (const c of [...extra, ...primary]) {
    if (!seen.has(c.id)) {
      seen.add(c.id);
      out.push(c);
    }
  }
  return out;
}

function cardHasAnyPrice(card: ScryfallCard): boolean {
  const p = card.prices;
  if (!p) return false;
  return Boolean(
    (p.eur && Number(p.eur) > 0) ||
      (p.eur_foil && Number(p.eur_foil) > 0) ||
      (p.eur_etched && Number(p.eur_etched) > 0) ||
      (p.usd && Number(p.usd) > 0) ||
      (p.usd_foil && Number(p.usd_foil) > 0) ||
      (p.usd_etched && Number(p.usd_etched) > 0)
  );
}

/**
 * When Scryfall returns localized (e.g. Italian) cards with null prices, hydrate prices/purchase_uris
 * from their English counterparts in a single /cards/collection batch while preserving `printed_name` & `lang`.
 */
async function hydrateLocalizedCardPrices(
  cards: ScryfallCard[],
  signal?: AbortSignal
): Promise<ScryfallCard[]> {
  const needPrice = cards.filter((c) => c.lang && c.lang !== 'en' && !cardHasAnyPrice(c));
  if (needPrice.length === 0) return cards;
  try {
    const uniqueNames = Array.from(new Set(needPrice.map((c) => c.name))).slice(0, 40);
    const enCards = await resolveScryfallBatch(
      uniqueNames.map((name) => ({ name })),
      undefined,
      signal
    );
    if (enCards.length === 0) return cards;
    const enByNorm = new Map<string, ScryfallCard>();
    for (const ec of enCards) {
      enByNorm.set(normalizeCardName(ec.name), ec);
    }
    return cards.map((c) => {
      if (!c.lang || c.lang === 'en' || cardHasAnyPrice(c)) return c;
      const en = enByNorm.get(normalizeCardName(c.name));
      if (!en || !cardHasAnyPrice(en)) return c;
      return {
        ...c,
        prices: en.prices,
        purchase_uris: c.purchase_uris?.cardmarket ? c.purchase_uris : en.purchase_uris,
        related_uris: c.related_uris?.edhrec ? c.related_uris : en.related_uris,
        edhrec_rank: c.edhrec_rank ?? en.edhrec_rank,
      };
    });
  } catch (err) {
    if (isAbortError(err)) throw err;
    return cards;
  }
}

async function executeCardNameSearch(
  cleaned: string,
  extraFilter: string,
  includeMultilingualMode: 'auto' | 'always' | 'never',
  cacheKey: string,
  signal: AbortSignal
): Promise<ScryfallCard[]> {
  const initialMulti = includeMultilingualMode === 'always';
  const primaryQuery = buildSafeScryfallNameQuery(cleaned, extraFilter);
  let res = await searchScryfall(primaryQuery, {
    order: 'edhrec',
    includeMultilingual: initialMulti,
    signal,
  });

  let cards = res.data;
  let activeMulti = initialMulti;

  // Auto mode: fast English-first (accurate EUR prices + low latency), automatic multilingual fallback on 0 EN hits (e.g. Italian card names)
  if (cards.length === 0 && includeMultilingualMode === 'auto') {
    activeMulti = true;
    const multiRes = await searchScryfall(primaryQuery, {
      order: 'edhrec',
      includeMultilingual: true,
      signal,
    });
    cards = multiRes.data;
    res = multiRes;
  }

  // If a "//" quoted phrase had 0 hits (e.g. slight punctuation omission on a DFC), retry with safe tokens
  if (cards.length === 0 && cleaned.includes('//')) {
    const looseSplit = cleaned.replace(/\s*\/\/\s*/g, ' ').trim();
    if (looseSplit.length >= 2) {
      const looseRes = await searchScryfall(buildSafeScryfallNameQuery(looseSplit, extraFilter), {
        order: 'edhrec',
        includeMultilingual: activeMulti,
        signal,
      });
      cards = looseRes.data;
      res = looseRes;
    }
  }

  // Exact-match rescue: when Scryfall paginated results (has_more), ensure an exact full/face match is never buried
  const normQ = normalizeSearchText(cleaned);
  const hasExactHit = cards.some((c) => getCardNameMatchScore(c, normQ) <= 1);
  if (cards.length > 0 && !hasExactHit && res.has_more) {
    try {
      const exactQ = `!"${escapeScryfallQuoted(cleaned)}"${extraFilter ? ` ${extraFilter}` : ''}`;
      const exactRes = await searchScryfall(exactQ, {
        includeMultilingual: activeMulti,
        signal,
      });
      if (exactRes.data.length > 0) {
        cards = mergeUniqueCards(cards, exactRes.data);
      }
    } catch (err) {
      if (isAbortError(err)) throw err;
    }
  }

  // Zero-result progressive fallbacks
  if (cards.length === 0) {
    const fallbackMulti = includeMultilingualMode !== 'never';
    // 1. DFC / Split front face fallback
    if (cleaned.includes('//')) {
      const front = cleaned.split('//')[0].trim();
      if (front.length >= 2) {
        const frontRes = await searchScryfall(buildSafeScryfallNameQuery(front, extraFilter), {
          order: 'edhrec',
          includeMultilingual: fallbackMulti,
          signal,
        });
        cards = frontRes.data;
      }
    }

    // 2. Strip copy-pasted decklist/marketplace decorations ("1x Sol Ring (CMM)", "Name - Borderless")
    const stripped = stripDecklistDecorations(cleaned);
    if (cards.length === 0 && stripped.length >= 2 && stripped.toLowerCase() !== cleaned.toLowerCase()) {
      const strippedRes = await searchScryfall(buildSafeScryfallNameQuery(stripped, extraFilter), {
        order: 'edhrec',
        includeMultilingual: fallbackMulti,
        signal,
      });
      cards = strippedRes.data;
    }

    // 3. Fuzzy named endpoint fallback (handles typos & minor word mismatches)
    if (cards.length === 0) {
      const fuzzyCandidate = stripped.length >= 2 ? stripped : cleaned;
      const fuzzyCard = await fetchCardNamedFuzzy(fuzzyCandidate, signal);
      if (fuzzyCard) {
        const requiresPaper = /\bgame:paper\b/i.test(extraFilter);
        const nonPaperFilter = extraFilter.replace(/\bgame:paper\b/gi, '').replace(/\s+/g, ' ').trim();
        const isDigitalOnly =
          Boolean(fuzzyCard.digital) ||
          (Array.isArray(fuzzyCard.games) && fuzzyCard.games.length > 0 && !fuzzyCard.games.includes('paper'));
        if (nonPaperFilter || (requiresPaper && isDigitalOnly)) {
          try {
            const verified = await searchScryfall(
              `!"${escapeScryfallQuoted(fuzzyCard.name)}" ${extraFilter}`,
              { includeMultilingual: fallbackMulti, signal }
            );
            cards = verified.data;
          } catch (err) {
            if (isAbortError(err)) throw err;
          }
        } else {
          cards = [fuzzyCard];
        }
      }
    }

    // 4. Preserve game:paper when requested (never leak digital-only Alchemy/Arena cards into paper searches)
    if (cards.length === 0 && /\bgame:paper\b/i.test(extraFilter)) {
      const targetName = stripped.length >= 2 ? stripped : cleaned;
      if (targetName.includes('//')) {
        const frontTarget = targetName.split('//')[0].trim();
        if (frontTarget.length >= 2) {
          const frontPaperRes = await searchScryfall(buildSafeScryfallNameQuery(frontTarget, extraFilter), {
            order: 'edhrec',
            includeMultilingual: fallbackMulti,
            signal,
          });
          cards = frontPaperRes.data;
        }
      }
    }
  }

  const hydratedCards = await hydrateLocalizedCardPrices(cards, signal);
  const ranked = rankCardSearchResults(hydratedCards, stripDecklistDecorations(cleaned) || cleaned);
  setCachedCardSearch(cacheKey, ranked);
  return ranked;
}

/**
 * Resilient card-name search for all app search bars (Collection, Add Card modal, Deck builder, Trade, etc.):
 * - Defaults to fast English-first (accurate EUR prices) with automatic multilingual fallback for Italian names
 * - Hydrates English EUR prices onto localized Scryfall cards that lack price data
 * - Sanitizes Scryfall syntax tokens ("or", ":", "/", "-", quotes, smart apostrophes)
 * - Rescues exact full-name matches buried by popularity ordering (e.g. "Ice", "Fire", "Opt")
 * - Deduplicates concurrent identical searches, caches both hits and short-TTL misses, and honors AbortSignal.
 */
export async function searchCardsByName(
  rawQuery: string,
  options?: {
    extraFilter?: string;
    limit?: number;
    includeMultilingual?: boolean;
    signal?: AbortSignal;
  }
): Promise<ScryfallCard[]> {
  const cleaned = sanitizeCardSearchInput(rawQuery);
  if (cleaned.length < 2) return [];
  if (options?.signal?.aborted) throw makeAbortError();

  const extraFilter = (options?.extraFilter ?? 'game:paper').trim();
  const multiMode: 'auto' | 'always' | 'never' =
    options?.includeMultilingual === false
      ? 'never'
      : options?.includeMultilingual === true
      ? 'always'
      : 'auto';
  const limit = options?.limit;
  const cacheKey = `${extraFilter}|${multiMode}|${cleaned.toLowerCase()}`;

  const cached = getCachedCardSearch(cacheKey);
  if (cached) {
    return limit ? cached.slice(0, limit) : cached;
  }

  let entry = inFlightCardSearches.get(cacheKey);
  if (entry && entry.controller.signal.aborted) {
    inFlightCardSearches.delete(cacheKey);
    entry = undefined;
  }
  if (!entry) {
    const controller = new AbortController();
    const promise = executeCardNameSearch(
      cleaned,
      extraFilter,
      multiMode,
      cacheKey,
      controller.signal
    ).finally(() => {
      if (inFlightCardSearches.get(cacheKey)?.promise === promise) {
        inFlightCardSearches.delete(cacheKey);
      }
    });
    // Prevent unhandled rejection when all waiters cancel early
    promise.catch(() => {});
    entry = { promise, controller, waiters: 0 };
    inFlightCardSearches.set(cacheKey, entry);
  }

  entry.waiters += 1;
  const callerSignal = options?.signal;
  let released = false;
  const releaseWaiter = (cancelled: boolean) => {
    if (released) return;
    released = true;
    entry!.waiters = Math.max(0, entry!.waiters - 1);
    if (cancelled && entry!.waiters === 0) {
      // Remove synchronously before aborting so a concurrent caller never attaches to an aborted entry
      if (inFlightCardSearches.get(cacheKey) === entry) {
        inFlightCardSearches.delete(cacheKey);
      }
      entry!.controller.abort();
    }
  };

  const ranked = await new Promise<ScryfallCard[]>((resolve, reject) => {
    const onCallerAbort = () => {
      releaseWaiter(true);
      reject(makeAbortError());
    };
    if (callerSignal) {
      if (callerSignal.aborted) {
        onCallerAbort();
        return;
      }
      callerSignal.addEventListener('abort', onCallerAbort, { once: true });
    }
    entry!.promise.then(
      (data) => {
        callerSignal?.removeEventListener('abort', onCallerAbort);
        releaseWaiter(false);
        resolve(data);
      },
      (err) => {
        callerSignal?.removeEventListener('abort', onCallerAbort);
        releaseWaiter(false);
        reject(err);
      }
    );
  });

  return limit ? ranked.slice(0, limit) : ranked;
}

export async function autocompleteScryfall(query: string, callerSignal?: AbortSignal): Promise<string[]> {
  if (!query || query.trim().length < 2) return [];
  if (callerSignal?.aborted) throw makeAbortError();
  const { signal, cleanup } = createRequestSignal(callerSignal, 8000);
  try {
    await waitScryfallSlot(callerSignal);
    const res = await fetch(
      `https://api.scryfall.com/cards/autocomplete?q=${encodeURIComponent(query.trim())}`,
      { headers: { Accept: 'application/json' }, signal }
    );
    if (res.status === 429) {
      const retryAfter = parseFloat(res.headers.get('Retry-After') || '');
      applyScryfallBackoff(Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1000 : 1000);
      return [];
    }
    if (!res.ok) return [];
    const json = await res.json();
    return Array.isArray(json.data) ? json.data : [];
  } finally {
    cleanup();
  }
}

const MAX_PRINTING_PAGES = 4;
const printingsCache = new Map<string, { ts: number; data: ScryfallCard[] }>();
const PRINTINGS_CACHE_TTL_MS = 5 * 60 * 1000;
const PRINTINGS_CACHE_MAX = 120;

async function fetchPaginatedPrintingsQuery(
  query: string,
  signal?: AbortSignal
): Promise<ScryfallCard[]> {
  const all: ScryfallCard[] = [];
  for (let page = 1; page <= MAX_PRINTING_PAGES; page++) {
    const res = await searchScryfall(query, {
      unique: 'prints',
      order: 'released',
      dir: 'desc',
      page,
      signal,
    });
    if (res.data.length > 0) {
      all.push(...res.data);
    }
    if (!res.has_more || res.data.length === 0) break;
  }
  return all;
}

export async function fetchCardPrintings(
  cardName: string,
  signal?: AbortSignal
): Promise<ScryfallCard[]> {
  const fullClean = cardName.trim();
  const cacheKey = normalizeCardName(fullClean);
  const cached = cacheKey ? printingsCache.get(cacheKey) : undefined;
  if (cached && Date.now() - cached.ts < PRINTINGS_CACHE_TTL_MS) {
    return cached.data;
  }
  const qFull = `!"${escapeScryfallQuoted(fullClean)}" game:paper`;
  const fullPrints = await fetchPaginatedPrintingsQuery(qFull, signal);
  const resolved =
    fullPrints.length > 0 || !fullClean.includes('//')
      ? fullPrints
      : await fetchPaginatedPrintingsQuery(
          `!"${escapeScryfallQuoted(fullClean.split('//')[0].trim())}" game:paper`,
          signal
        );
  if (cacheKey && resolved.length > 0) {
    if (printingsCache.size >= PRINTINGS_CACHE_MAX) {
      const oldest = printingsCache.keys().next().value;
      if (oldest) printingsCache.delete(oldest);
    }
    printingsCache.set(cacheKey, { ts: Date.now(), data: resolved });
  }
  return resolved;
}

export interface ScryfallRuling {
  oracle_id: string;
  source: string;
  published_at: string;
  comment: string;
}

const rulingsCache = new Map<string, ScryfallRuling[]>();
const MAX_RULINGS_CACHE = 500;
const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function setRulingsCache(key: string, list: ScryfallRuling[]) {
  if (rulingsCache.size >= MAX_RULINGS_CACHE) {
    const first = rulingsCache.keys().next().value;
    if (first) rulingsCache.delete(first);
  }
  rulingsCache.set(key, list);
}

export async function fetchCardRulings(
  scryfallId?: string,
  cardName?: string,
  callerSignal?: AbortSignal
): Promise<ScryfallRuling[]> {
  if (callerSignal?.aborted) throw makeAbortError();
  const fullName = (cardName || '').trim();
  const frontName = fullName.split('//')[0].trim();
  const validUuid = scryfallId && UUID_REGEX.test(scryfallId) ? scryfallId : undefined;
  const cacheKey = (validUuid || fullName || frontName).toLowerCase();
  if (!cacheKey) return [];

  if (rulingsCache.has(cacheKey)) {
    return rulingsCache.get(cacheKey)!;
  }

  const rulingsUrl = validUuid ? `https://api.scryfall.com/cards/${validUuid}/rulings` : '';
  let lastNetworkError: Error | null = null;

  if (rulingsUrl) {
    for (let attempt = 1; attempt <= 2; attempt++) {
      await waitScryfallSlot(callerSignal);
      const { signal, cleanup } = createRequestSignal(callerSignal, 10000);
      try {
        const res = await fetch(rulingsUrl, {
          headers: { Accept: 'application/json' },
          signal,
        });
        if (res.ok) {
          const json = await res.json().catch(() => null);
          const list = (Array.isArray(json?.data) ? (json.data as ScryfallRuling[]) : []).sort((a, b) =>
            (b.published_at || '').localeCompare(a.published_at || '')
          );
          setRulingsCache(cacheKey, list);
          return list;
        }
        if (res.status === 429 || res.status >= 500) {
          const retryAfter = parseFloat(res.headers.get('Retry-After') || '');
          const waitMs = Math.min(4000, Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1000 : 600);
          if (res.status === 429) applyScryfallBackoff(waitMs);
          lastNetworkError = new Error(`Errore Scryfall (${res.status})`);
          if (attempt < 2) {
            await delayWithAbort(waitMs, callerSignal);
            continue;
          }
          // Do NOT hammer /cards/named after a 429/5xx on a valid UUID!
          throw lastNetworkError;
        }
        break;
      } catch (err) {
        if (callerSignal?.aborted || isAbortError(err)) throw makeAbortError();
        if (err === lastNetworkError) throw err;
        lastNetworkError = err instanceof Error ? err : new Error('Errore di rete verso Scryfall');
        break;
      } finally {
        cleanup();
      }
    }
  }

  if (!fullName) {
    if (lastNetworkError) throw lastNetworkError;
    return [];
  }

  // Try full card name first (preserves Split cards like "Wear // Tear"), then fall back to front face for DFCs
  const lookupCandidates =
    fullName.includes('//') && frontName && frontName !== fullName
      ? [fullName, frontName]
      : [fullName];

  let cardJson: { rulings_uri?: string; id?: string } | null = null;
  for (const candidate of lookupCandidates) {
    const { signal, cleanup } = createRequestSignal(callerSignal, 10000);
    try {
      await waitScryfallSlot(callerSignal);
      const namedRes = await fetch(
        `https://api.scryfall.com/cards/named?fuzzy=${encodeURIComponent(candidate)}`,
        { headers: { Accept: 'application/json' }, signal }
      );
      if (namedRes.ok) {
        cardJson = (await namedRes.json().catch(() => null)) as { rulings_uri?: string; id?: string } | null;
        if (cardJson) break;
      } else if (namedRes.status === 429 || namedRes.status >= 500) {
        if (namedRes.status === 429) {
          const retryAfter = parseFloat(namedRes.headers.get('Retry-After') || '');
          applyScryfallBackoff(Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1000 : 1000);
        }
        lastNetworkError = new Error(`Errore Scryfall (${namedRes.status})`);
      }
    } catch (err) {
      if (callerSignal?.aborted || isAbortError(err)) throw makeAbortError();
      lastNetworkError = err instanceof Error ? err : new Error('Errore di rete verso Scryfall');
    } finally {
      cleanup();
    }
  }

  if (!cardJson) {
    if (lastNetworkError) throw lastNetworkError;
    return [];
  }

  const rawUri = cardJson?.rulings_uri || '';
  const safeRulingsUri = rawUri.startsWith('https://api.scryfall.com/')
    ? rawUri
    : cardJson?.id && UUID_REGEX.test(cardJson.id)
    ? `https://api.scryfall.com/cards/${cardJson.id}/rulings`
    : '';
  if (!safeRulingsUri) return [];

  await waitScryfallSlot(callerSignal);
  const { signal: rSignal, cleanup: rCleanup } = createRequestSignal(callerSignal, 10000);
  try {
    const rRes = await fetch(safeRulingsUri, {
      headers: { Accept: 'application/json' },
      signal: rSignal,
    });
    if (rRes.status === 404) return [];
    if (rRes.status === 429) {
      const retryAfter = parseFloat(rRes.headers.get('Retry-After') || '');
      applyScryfallBackoff(Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1000 : 1000);
    }
    if (!rRes.ok) {
      throw new Error(`Errore Scryfall (${rRes.status})`);
    }
    const rJson = await rRes.json().catch(() => null);
    const list = (Array.isArray(rJson?.data) ? (rJson.data as ScryfallRuling[]) : []).sort((a, b) =>
      (b.published_at || '').localeCompare(a.published_at || '')
    );
    setRulingsCache(cacheKey, list);
    if (fullName) setRulingsCache(fullName.toLowerCase(), list);
    return list;
  } finally {
    rCleanup();
  }
}

export interface BatchIdentifier {
  id?: string;
  name?: string;
  set?: string;
  collector_number?: string;
}

export interface ResolvableEntry {
  scryfallId?: string;
  name: string;
  setCode?: string;
  collectorNumber?: string;
}

export interface ResolvedCardLookup {
  byId: Map<string, ScryfallCard>;
  bySetNum: Map<string, ScryfallCard>;
  byNameSet: Map<string, ScryfallCard>;
  byName: Map<string, ScryfallCard>;
  byFrontName?: Map<string, ScryfallCard>;
}

export function normalizeCollectorNumberForLookup(raw?: string): string {
  const trimmed = typeof raw === 'string' ? raw.trim() : '';
  if (!trimmed) return '';
  // Strip leading zeros on numeric/alphanumeric collector numbers ("0117" -> "117", "0025a" -> "25a"), preserving "0"
  return trimmed.replace(/^0+(?=\d)/, '');
}

function indexResolvedCards(cards: ScryfallCard[], target?: ResolvedCardLookup): ResolvedCardLookup {
  const lookup: ResolvedCardLookup = target || {
    byId: new Map(),
    bySetNum: new Map(),
    byNameSet: new Map(),
    byName: new Map(),
    byFrontName: new Map(),
  };
  if (!lookup.byFrontName) lookup.byFrontName = new Map();
  for (const sc of cards) {
    lookup.byId.set(sc.id, sc);
    if (sc.set && sc.collector_number) {
      const setLow = sc.set.toLowerCase();
      const cnLow = sc.collector_number.toLowerCase();
      const cnNorm = normalizeCollectorNumberForLookup(cnLow);
      lookup.bySetNum.set(`${setLow}|${cnLow}`, sc);
      if (cnNorm && cnNorm !== cnLow && !lookup.bySetNum.has(`${setLow}|${cnNorm}`)) {
        lookup.bySetNum.set(`${setLow}|${cnNorm}`, sc);
      }
    }
    const normFull = normalizeCardName(sc.name);
    const normFront = sc.name.includes('//') ? normalizeCardName(sc.name.split('//')[0]) : normFull;
    if (sc.set) {
      const fullSetKey = `${normFull}|${sc.set.toLowerCase()}`;
      if (!lookup.byNameSet.has(fullSetKey)) {
        lookup.byNameSet.set(fullSetKey, sc);
      }
      if (normFront !== normFull && !lookup.byNameSet.has(`${normFront}|${sc.set.toLowerCase()}`)) {
        lookup.byNameSet.set(`${normFront}|${sc.set.toLowerCase()}`, sc);
      }
    }
    if (!lookup.byName.has(normFull)) lookup.byName.set(normFull, sc);
    if (normFront !== normFull && !lookup.byFrontName.has(normFront)) {
      lookup.byFrontName.set(normFront, sc);
    }
    if (sc.printed_name) {
      const pn = normalizeCardName(sc.printed_name);
      if (!lookup.byName.has(pn)) lookup.byName.set(pn, sc);
    }
    const facePrinted = sc.card_faces?.[0]?.printed_name;
    if (facePrinted) {
      const fpn = normalizeCardName(facePrinted);
      if (!lookup.byFrontName.has(fpn)) lookup.byFrontName.set(fpn, sc);
    }
  }
  return lookup;
}

export type ResolvedCardMatchQuality =
  | 'exact_id'
  | 'exact_set_cn'
  | 'set_name_fallback'
  | 'name_fallback'
  | 'unmatched';

export interface ResolvedCardDetail {
  card?: ScryfallCard;
  matchQuality: ResolvedCardMatchQuality;
  cnNameMismatch?: boolean;
}

/**
 * Verifies that a Scryfall printing resolved by UUID or `{set, collector_number}` actually matches
 * the card name requested by the user/CSV, preventing silent corruption (e.g. wrong CSV collector
 * number turning "Sol Ring" into "Myriad Landscape").
 */
function cardMatchesEntryNameIfProvided(card: ScryfallCard, entryName?: string): boolean {
  const raw = (entryName || '').trim();
  if (!raw) return true;
  if (cardMatchesRequestedNameStrict(card, raw)) return true;
  const cleaned = stripDecklistDecorations(raw);
  if (cleaned && cleaned !== raw && cardMatchesRequestedNameStrict(card, cleaned)) return true;
  return false;
}

export function findResolvedCardDetailed(
  entry: ResolvableEntry,
  lookup: ResolvedCardLookup
): ResolvedCardDetail {
  let cnNameMismatch = false;
  const cleanName = stripDecklistDecorations(entry.name || '') || (entry.name || '').trim();

  if (entry.scryfallId && lookup.byId.has(entry.scryfallId)) {
    const byIdCard = lookup.byId.get(entry.scryfallId)!;
    if (cardMatchesEntryNameIfProvided(byIdCard, cleanName)) {
      return { card: byIdCard, matchQuality: 'exact_id' };
    }
    cnNameMismatch = true;
  }

  const setLow = entry.setCode && entry.setCode !== '???' ? entry.setCode.trim().toLowerCase() : '';
  if (setLow && entry.collectorNumber) {
    const rawCn = entry.collectorNumber.trim().toLowerCase();
    const normCn = normalizeCollectorNumberForLookup(rawCn);
    const bareCn = normCn.replace(/[★☆†‡]+$/u, '');
    const m =
      lookup.bySetNum.get(`${setLow}|${rawCn}`) ||
      (normCn ? lookup.bySetNum.get(`${setLow}|${normCn}`) : undefined) ||
      (bareCn ? lookup.bySetNum.get(`${setLow}|${bareCn}`) : undefined);
    if (m) {
      if (cardMatchesEntryNameIfProvided(m, cleanName)) {
        return { card: m, matchQuality: 'exact_set_cn' };
      }
      cnNameMismatch = true;
    }
  }

  const normFull = normalizeCardName(cleanName || entry.name);
  const normFront = normFull.includes('//') ? normalizeCardName(normFull.split('//')[0]) : normFull;
  const rawNormFull = normalizeCardName(entry.name);
  const rawNormFront = rawNormFull.includes('//') ? normalizeCardName(rawNormFull.split('//')[0]) : rawNormFull;

  if (setLow) {
    const m =
      lookup.byNameSet.get(`${normFull}|${setLow}`) ||
      lookup.byNameSet.get(`${normFront}|${setLow}`) ||
      lookup.byNameSet.get(`${rawNormFull}|${setLow}`) ||
      lookup.byNameSet.get(`${rawNormFront}|${setLow}`);
    if (m) {
      return { card: m, matchQuality: 'set_name_fallback', cnNameMismatch };
    }
  }

  const fallback =
    lookup.byName.get(normFull) ||
    lookup.byName.get(normFront) ||
    lookup.byName.get(rawNormFull) ||
    lookup.byName.get(rawNormFront) ||
    lookup.byFrontName?.get(normFull) ||
    lookup.byFrontName?.get(normFront) ||
    lookup.byFrontName?.get(rawNormFull) ||
    lookup.byFrontName?.get(rawNormFront);
  if (fallback) {
    return { card: fallback, matchQuality: 'name_fallback', cnNameMismatch };
  }
  return { card: undefined, matchQuality: 'unmatched', cnNameMismatch };
}

export function findResolvedCard(entry: ResolvableEntry, lookup: ResolvedCardLookup): ScryfallCard | undefined {
  return findResolvedCardDetailed(entry, lookup).card;
}

const VALID_SCRYFALL_SET_RE = /^[a-z0-9]{2,6}$/;

async function fetchCollectionChunkWithBisect(
  chunk: BatchIdentifier[],
  depth = 0,
  externalSignal?: AbortSignal
): Promise<{ cards: ScryfallCard[]; ok: boolean }> {
  let attempts = 0;
  while (attempts < 4) {
    if (externalSignal?.aborted) {
      throw externalSignal.reason || new DOMException('Aborted', 'AbortError');
    }
    attempts++;
    await waitScryfallSlot(externalSignal);
    const { signal: timeoutSig, cleanup } = createTimeoutSignal(15000);
    const combinedCtrl = externalSignal ? new AbortController() : null;
    const onAbort = () => combinedCtrl?.abort(externalSignal?.reason || timeoutSig.reason);
    if (combinedCtrl) {
      if (externalSignal!.aborted || timeoutSig.aborted) {
        onAbort();
      } else {
        externalSignal!.addEventListener('abort', onAbort, { once: true });
        timeoutSig.addEventListener('abort', onAbort, { once: true });
      }
    }
    const effectiveSignal = combinedCtrl ? combinedCtrl.signal : timeoutSig;
    try {
      const res = await fetch('https://api.scryfall.com/cards/collection', {
        method: 'POST',
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ identifiers: chunk }),
        signal: effectiveSignal,
      });
      if (res.status === 429 || res.status >= 500) {
        const retryAfter = parseFloat(res.headers.get('Retry-After') || '');
        const waitMs = Math.min(
          10000,
          Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1000 : 800 * attempts
        );
        if (res.status === 429) applyScryfallBackoff(waitMs);
        if (attempts < 4) {
          await delayWithAbort(waitMs, externalSignal);
          continue;
        }
        return { cards: [], ok: false };
      }
      if (res.ok) {
        const json = await res.json();
        return { cards: Array.isArray(json.data) ? json.data : [], ok: true };
      }
      if (res.status === 400 && chunk.length > 1 && depth < 7) {
        // Depth 7 (2^7 = 128 >= 75) guarantees isolating a single malformed identifier down to length 1.
        const mid = Math.floor(chunk.length / 2);
        const left = await fetchCollectionChunkWithBisect(chunk.slice(0, mid), depth + 1, externalSignal);
        const right = await fetchCollectionChunkWithBisect(chunk.slice(mid), depth + 1, externalSignal);
        return {
          cards: [...left.cards, ...right.cards],
          ok: left.ok || right.ok,
        };
      }
      if (res.status === 404 || res.status === 400) {
        return { cards: [], ok: true };
      }
      return { cards: [], ok: false };
    } catch (err) {
      // Only abort immediately when the CALLER cancelled; internal 15s timeout aborts should retry!
      if (externalSignal?.aborted) throw makeAbortError();
      if (attempts < 4) {
        await delayWithAbort(800 * attempts, externalSignal);
        continue;
      }
      return { cards: [], ok: false };
    } finally {
      cleanup();
      if (combinedCtrl) {
        externalSignal?.removeEventListener('abort', onAbort);
        timeoutSig.removeEventListener('abort', onAbort);
      }
    }
  }
  return { cards: [], ok: false };
}

/**
 * Low-level resilient POST /cards/collection chunked by 75 with 4x retry on 429, 5xx & network errors,
 * plus automatic binary bisection on HTTP 400 so one bad identifier never poisons the other 74 cards.
 */
export async function resolveScryfallBatch(
  identifiers: BatchIdentifier[],
  onProgress?: (done: number, total: number) => void,
  signal?: AbortSignal
): Promise<ScryfallCard[]> {
  const results: ScryfallCard[] = [];
  const CHUNK = 75;
  let failedChunks = 0;
  for (let i = 0; i < identifiers.length; i += CHUNK) {
    if (signal?.aborted) {
      throw signal.reason || new DOMException('Aborted', 'AbortError');
    }
    const chunk = identifiers.slice(i, i + CHUNK);
    let outcome = await fetchCollectionChunkWithBisect(chunk, 0, signal);
    if (!outcome.ok) {
      // Retry failed chunk once before failing loudly instead of silently dropping cards
      await delayWithAbort(500, signal);
      outcome = await fetchCollectionChunkWithBisect(chunk, 0, signal);
    }
    if (outcome.cards.length) results.push(...outcome.cards);
    if (!outcome.ok) failedChunks++;
    onProgress?.(Math.min(i + CHUNK, identifiers.length), identifiers.length);
    // waitScryfallSlot already paces every Scryfall HTTP request at 105ms; avoid redundant double-throttling!
  }
  if (identifiers.length > 0 && failedChunks > 0) {
    throw new Error('Scryfall non raggiungibile o temporaneamente sovraccarico. Riprova tra poco.');
  }
  return results;
}

function cardMatchesRequestedNameStrict(card: ScryfallCard, requestedName: string): boolean {
  const reqNorm = normalizeSearchText(requestedName);
  const reqFront = requestedName.includes('//')
    ? normalizeSearchText(requestedName.split('//')[0])
    : reqNorm;
  if (!reqNorm) return false;
  const candidates: string[] = [card.name];
  if (card.printed_name) candidates.push(card.printed_name);
  if (card.name.includes('//')) candidates.push(...card.name.split('//'));
  if (Array.isArray(card.card_faces)) {
    for (const f of card.card_faces) {
      if (f.name) candidates.push(f.name);
      if (f.printed_name) candidates.push(f.printed_name);
    }
  }
  return candidates.some((c) => {
    const cn = normalizeSearchText(c);
    return cn === reqNorm || cn === reqFront;
  });
}

export interface ScryfallBatchProgressDetail {
  phase: 'pass1' | 'pass15' | 'pass2' | 'pass3';
  done: number;
  total: number;
  overallPct: number;
}

export interface ResolveScryfallEntriesOptions {
  strict?: boolean;
  signal?: AbortSignal;
  /** Optional detailed progress callback spanning Pass 1, Pass 1.5, Pass 2, and Pass 3 (never freezes at 80%). */
  onPhaseProgress?: (detail: ScryfallBatchProgressDetail) => void;
  /** Allow partial batch recovery when a single Scryfall chunk fails after retries instead of aborting the whole import. */
  allowPartialFailure?: boolean;
}

/**
 * Full 3-pass resilient batch resolver:
 * Pass 1: exact printing (id -> set+normalized-cn -> name+set -> name) with strict setCode & name-consistency checks
 * Pass 1.5: `{ name, set }` retry whenever exact printing missed OR returned a different card name (prevents CN corruption!)
 * Pass 2: name-only retry (full + front face) for missed promos/variants
 * Pass 3: multilingual fallback (skipped when `options.strict === true`, e.g. AI Coach/Wizard verification)
 */
export async function resolveScryfallEntriesBatch(
  entries: ResolvableEntry[],
  onProgressOrOptions?: ((done: number, total: number) => void) | ResolveScryfallEntriesOptions,
  options?: ResolveScryfallEntriesOptions
): Promise<ResolvedCardLookup> {
  const onProgress = typeof onProgressOrOptions === 'function' ? onProgressOrOptions : undefined;
  const effectiveOptions =
    typeof onProgressOrOptions === 'object' && onProgressOrOptions !== null
      ? onProgressOrOptions
      : options;
  const signal = effectiveOptions?.signal;
  const onPhaseProgress = effectiveOptions?.onPhaseProgress;
  const allowPartialFailure = Boolean(effectiveOptions?.allowPartialFailure);

  const emitProgress = (
    phase: ScryfallBatchProgressDetail['phase'],
    done: number,
    total: number,
    rangeStart: number,
    rangeEnd: number
  ) => {
    const safeTotal = Math.max(1, total);
    const ratio = Math.min(1, Math.max(0, done / safeTotal));
    const overallPct = Math.round(rangeStart + ratio * (rangeEnd - rangeStart));
    onPhaseProgress?.({ phase, done, total: safeTotal, overallPct });
    if (onProgress) {
      onProgress(overallPct, 100);
    }
  };

  const runBatchSafe = async (
    ids: BatchIdentifier[],
    phase: ScryfallBatchProgressDetail['phase'],
    rangeStart: number,
    rangeEnd: number
  ): Promise<ScryfallCard[]> => {
    if (ids.length === 0) return [];
    const CHUNK = 75;
    const results: ScryfallCard[] = [];
    let failedChunks = 0;
    const totalChunks = Math.ceil(ids.length / CHUNK);
    for (let i = 0; i < ids.length; i += CHUNK) {
      if (signal?.aborted) {
        throw signal.reason || new DOMException('Aborted', 'AbortError');
      }
      const chunk = ids.slice(i, i + CHUNK);
      let outcome = await fetchCollectionChunkWithBisect(chunk, 0, signal);
      if (!outcome.ok) {
        await delayWithAbort(500, signal);
        outcome = await fetchCollectionChunkWithBisect(chunk, 0, signal);
      }
      if (outcome.cards.length) results.push(...outcome.cards);
      if (!outcome.ok) failedChunks++;
      emitProgress(phase, Math.min(i + CHUNK, ids.length), ids.length, rangeStart, rangeEnd);
      // waitScryfallSlot already paces every Scryfall HTTP request at 105ms; avoid redundant double-throttling!
    }
    if (ids.length > 0 && failedChunks > 0) {
      if (!allowPartialFailure || (failedChunks === totalChunks && results.length === 0)) {
        throw new Error('Scryfall non raggiungibile o temporaneamente sovraccarico. Riprova tra poco.');
      }
    }
    return results;
  };

  const identifiers: BatchIdentifier[] = [];
  const seen = new Set<string>();

  for (const e of entries) {
    // Strip marketplace decorations ("Sol Ring (Borderless)") while keeping Split/DFC "//" intact
    const fullName = stripDecklistDecorations(e.name || '') || (e.name || '').trim();
    const rawSetLow = e.setCode && e.setCode !== '???' ? e.setCode.trim().toLowerCase() : '';
    const setLow = VALID_SCRYFALL_SET_RE.test(rawSetLow) ? rawSetLow : '';
    const rawCn = typeof e.collectorNumber === 'string' ? e.collectorNumber.trim() : '';
    const cleanCn = normalizeCollectorNumberForLookup(rawCn);
    const validUuid = e.scryfallId && UUID_REGEX.test(e.scryfallId) ? e.scryfallId : undefined;
    if (validUuid) {
      const k = `id:${validUuid}`;
      if (!seen.has(k)) {
        seen.add(k);
        identifiers.push({ id: validUuid });
      }
    } else if (setLow && cleanCn) {
      const k = `sc:${setLow}|${cleanCn.toLowerCase()}`;
      if (!seen.has(k)) {
        seen.add(k);
        identifiers.push({ set: setLow, collector_number: cleanCn });
      }
    } else if (setLow && fullName) {
      const k = `ns:${normalizeCardName(fullName)}|${setLow}`;
      if (!seen.has(k)) {
        seen.add(k);
        identifiers.push({ name: fullName, set: setLow });
      }
    } else if (fullName) {
      const k = `n:${normalizeCardName(fullName)}`;
      if (!seen.has(k)) {
        seen.add(k);
        identifiers.push({ name: fullName });
      }
    }
  }

  const pass1Cards = await runBatchSafe(identifiers, 'pass1', 0, 65);
  const lookup = indexResolvedCards(pass1Cards);

  // Pass 1.5: preserve set printing via `{ name, set }` for entries whose exact printing missed Pass 1
  // OR whose collector_number matched a DIFFERENT card name (e.g. Dragon Shield / Sorted CN mismatch).
  const hasVerifiedExactPrintingMatch = (e: ResolvableEntry): boolean => {
    const cleanName = stripDecklistDecorations(e.name || '') || (e.name || '').trim();
    if (e.scryfallId && lookup.byId.has(e.scryfallId)) {
      if (cardMatchesEntryNameIfProvided(lookup.byId.get(e.scryfallId)!, cleanName)) return true;
    }
    const setLow = e.setCode && e.setCode !== '???' ? e.setCode.trim().toLowerCase() : '';
    if (setLow && e.collectorNumber) {
      const normCn = normalizeCollectorNumberForLookup(e.collectorNumber).toLowerCase();
      const rawCn = e.collectorNumber.trim().toLowerCase();
      const matched =
        lookup.bySetNum.get(`${setLow}|${rawCn}`) ||
        (normCn ? lookup.bySetNum.get(`${setLow}|${normCn}`) : undefined);
      if (matched && cardMatchesEntryNameIfProvided(matched, cleanName)) return true;
    }
    if (setLow) {
      const normFull = normalizeCardName(cleanName || e.name);
      const normFront = normFull.includes('//') ? normalizeCardName(normFull.split('//')[0]) : normFull;
      if (lookup.byNameSet.has(`${normFull}|${setLow}`) || lookup.byNameSet.has(`${normFront}|${setLow}`)) {
        return true;
      }
    }
    return false;
  };

  const pass15Ids: BatchIdentifier[] = [];
  const pass15Seen = new Set<string>();
  for (const e of entries) {
    if (hasVerifiedExactPrintingMatch(e)) continue;
    const fullName = stripDecklistDecorations(e.name || '') || (e.name || '').trim();
    const rawSetLow = e.setCode && e.setCode !== '???' ? e.setCode.trim().toLowerCase() : '';
    const setLow = VALID_SCRYFALL_SET_RE.test(rawSetLow) ? rawSetLow : '';
    if (!fullName || !setLow) continue;
    const nsKey = `ns:${normalizeCardName(fullName)}|${setLow}`;
    if (seen.has(nsKey) || pass15Seen.has(nsKey)) continue;
    pass15Seen.add(nsKey);
    pass15Ids.push({ name: fullName, set: setLow });
  }
  if (pass15Ids.length > 0) {
    const pass15Cards = await runBatchSafe(pass15Ids, 'pass15', 65, 78);
    indexResolvedCards(pass15Cards, lookup);
  } else {
    emitProgress('pass15', 1, 1, 65, 78);
  }

  // Pass 2: retry missed printings by full name AND front-face name (for DFCs where only front face is accepted)
  const missedNames = new Set<string>();
  for (const e of entries) {
    const cleanName = stripDecklistDecorations(e.name || '') || (e.name || '').trim();
    if (!findResolvedCard(e, lookup) && cleanName) {
      missedNames.add(cleanName);
      if (cleanName.includes('//')) {
        missedNames.add(cleanName.split('//')[0].trim());
      }
    }
  }
  if (missedNames.size > 0) {
    const pass2Ids = Array.from(missedNames).map((name) => ({ name }));
    const pass2Cards = await runBatchSafe(pass2Ids, 'pass2', 78, 88);
    indexResolvedCards(pass2Cards, lookup);
  } else {
    emitProgress('pass2', 1, 1, 78, 88);
  }

  // Pass 3: multilingual fallback for localized (e.g. Italian) card names.
  // Disabled when `strict: true` (AI verification) to prevent hallucinated names from matching unrelated cards!
  if (effectiveOptions?.strict) {
    emitProgress('pass3', 1, 1, 88, 100);
    return lookup;
  }

  const stillMissedByNorm = new Map<string, string>();
  for (const e of entries) {
    if (!findResolvedCard(e, lookup) && e.name.trim()) {
      const cleanName = stripDecklistDecorations(e.name) || e.name.trim();
      const normKey = normalizeCardName(cleanName);
      if (normKey && !stillMissedByNorm.has(normKey)) {
        stillMissedByNorm.set(normKey, cleanName);
      }
    }
  }
  const MAX_PASS3_ITEMS = 400;
  const stillMissed = Array.from(stillMissedByNorm.values()).slice(0, MAX_PASS3_ITEMS);
  if (stillMissed.length > 0) {
    let consecutiveNetworkErrors = 0;
    for (let idx = 0; idx < stillMissed.length; idx++) {
      const localName = stillMissed[idx];
      if (signal?.aborted) throw makeAbortError();
      emitProgress('pass3', idx, stillMissed.length, 88, 100);
      try {
        const res = await searchScryfall(`!"${escapeScryfallQuoted(localName)}"`, {
          unique: 'cards',
          includeMultilingual: true,
          signal,
        });
        consecutiveNetworkErrors = 0;
        const best = res.data.find((c) => cardMatchesRequestedNameStrict(c, localName)) || res.data[0];
        let matchedLocal: ScryfallCard | undefined;
        if (best && cardMatchesRequestedNameStrict(best, localName)) {
          matchedLocal = best;
        } else {
          // Looser localized fallback ONLY if returned card actually matches the requested printed/English name
          const loose = await searchScryfall(`"${escapeScryfallQuoted(localName.split('//')[0].trim())}"`, {
            unique: 'cards',
            includeMultilingual: true,
            signal,
          });
          matchedLocal = loose.data.find((c) => cardMatchesRequestedNameStrict(c, localName));
        }
        if (matchedLocal) {
          const [hydrated] = await hydrateLocalizedCardPrices([matchedLocal], signal);
          indexResolvedCards([hydrated], lookup);
          lookup.byName.set(normalizeCardName(localName), hydrated);
        }
        await delayWithAbort(95, signal);
      } catch (err) {
        if (signal?.aborted || isAbortError(err)) throw makeAbortError();
        consecutiveNetworkErrors++;
        if (consecutiveNetworkErrors >= 5) {
          // Scryfall is unreachable/throttling heavily: stop Pass 3 gracefully rather than freezing the UI
          break;
        }
      }
    }
  }
  emitProgress('pass3', Math.max(1, stillMissed.length), Math.max(1, stillMissed.length), 88, 100);

  return lookup;
}

/**
 * Syncs live EUR prices across Collection + Wishlist + ALL 4 Deck Zones in a single unified Scryfall batch!
 */
export async function syncAllVaultPrices(
  collection: CardRecord[],
  wishlist: WishlistRecord[],
  decks: DeckRecord[],
  priceSettings: PriceSettings = DEFAULT_PRICE_SETTINGS,
  onProgress?: (done: number, total: number) => void
): Promise<{ collection: CardRecord[]; wishlist: WishlistRecord[]; decks: DeckRecord[] }> {
  const allEntries: ResolvableEntry[] = [];
  for (const c of collection) allEntries.push(c);
  for (const w of wishlist) allEntries.push(w);
  for (const d of decks) {
    if (d.commander) allEntries.push(d.commander);
    if (d.partnerCommander) allEntries.push(d.partnerCommander);
    for (const c of d.mainboard) allEntries.push(c);
    for (const c of d.sideboard) allEntries.push(c);
    for (const c of d.maybeboard) allEntries.push(c);
  }

  if (!allEntries.length) {
    return { collection, wishlist, decks };
  }

  const lookup = await resolveScryfallEntriesBatch(allEntries, onProgress);

  const isPrintingMatch = (
    item: { scryfallId?: string; setCode?: string; collectorNumber?: string },
    match: ScryfallCard
  ): boolean => {
    if (item.scryfallId && item.scryfallId === match.id) return true;
    const itemSet = (item.setCode || '').trim().toUpperCase();
    const matchSet = (match.set || '').trim().toUpperCase();
    if (itemSet && itemSet !== '???' && matchSet && itemSet !== matchSet) {
      return false;
    }
    const itemCn = normalizeCollectorNumberForLookup(
      (item.collectorNumber || '').trim().toLowerCase().replace(/[★☆†‡]+$/g, '')
    );
    const matchCn = normalizeCollectorNumberForLookup(
      (match.collector_number || '').trim().toLowerCase().replace(/[★☆†‡]+$/g, '')
    );
    if (itemSet && itemSet !== '???' && itemCn && matchCn && itemCn !== matchCn) {
      return false;
    }
    return true;
  };

  const syncTs = Date.now();
  const shallowArrayEq = (a?: string[], b?: string[]): boolean => {
    if (a === b) return true;
    if (!a || !b || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
    return true;
  };
  const shallowRecordEq = (
    a?: Record<string, string | number | undefined>,
    b?: Record<string, string | number | undefined>
  ): boolean => {
    if (a === b) return true;
    if (!a || !b) return false;
    const keysA = Object.keys(a).filter((k) => a[k] !== undefined);
    const keysB = Object.keys(b).filter((k) => b[k] !== undefined);
    if (keysA.length !== keysB.length) return false;
    return keysA.every((k) => a[k] === b[k]);
  };

  const nextCollection = collection.map((c) => {
    const match = findResolvedCard(c, lookup);
    if (!match) return c;
    const exactPrinting = isPrintingMatch(c, match);
    const snap = extractPricesSnapshot(match);
    const hasSnap = Object.keys(snap).length > 0;
    // Never overwrite user-locked manual prices or Italian Legends / vintage non-EN custom valuations with English Scryfall prices
    const keepExistingPrice =
      Boolean(c.priceLocked) ||
      (isNonEnglishVintagePricingMismatch(c.setCode, c.language) && c.priceEur > 0);
    const newPrice = !keepExistingPrice && exactPrinting ? extractScryfallPriceEur(match, c.foil, priceSettings) : 0;
    const priceActuallyChanged = newPrice > 0 && Math.abs(newPrice - c.priceEur) >= 0.01;
    const nextScryfallId = exactPrinting ? match.id : c.scryfallId;
    const nextOracleId = extractScryfallOracleId(match) || c.oracleId;
    const nextPrintedName = c.printedName || match.printed_name || match.card_faces?.[0]?.printed_name || undefined;
    const nextImage = c.image || sanitizeExternalUrl(extractScryfallImage(match, 'normal'));
    const nextImageBack = c.imageBack || sanitizeExternalUrl(extractScryfallBackImage(match));
    const freshTypeLine = match.type_line || match.card_faces?.[0]?.type_line || '';
    const freshManaCost = extractScryfallManaCost(match);
    const freshCmc = extractScryfallCmc(match);
    const freshColors = extractScryfallColors(match);
    const freshCi = Array.isArray(match.color_identity) ? match.color_identity : [];
    const freshOracleText = extractScryfallOracleText(match);
    const freshPower = match.power ?? match.card_faces?.[0]?.power ?? undefined;
    const freshToughness = match.toughness ?? match.card_faces?.[0]?.toughness ?? undefined;
    const freshLoyalty = match.loyalty ?? match.card_faces?.[0]?.loyalty ?? undefined;
    // Prefer authoritative Scryfall Oracle fields so official errata (e.g. Tribal->Kindred) & stale imports self-heal
    const nextTypeLine = freshTypeLine || c.typeLine || '';
    const nextManaCost = freshManaCost || c.manaCost || '';
    const nextCmc = Number.isFinite(freshCmc) ? freshCmc : c.cmc || 0;
    const nextColors = freshColors.length || Array.isArray(match.colors) ? freshColors : c.colors || [];
    const nextColorIdentity = Array.isArray(match.color_identity) ? freshCi : c.colorIdentity || [];
    const nextOracleText = freshOracleText || c.oracleText || '';
    const nextPower = freshPower ?? c.power;
    const nextToughness = freshToughness ?? c.toughness;
    const nextLoyalty = freshLoyalty ?? c.loyalty;
    const nextLayout = match.layout || c.layout;
    const nextLegalities = match.legalities || c.legalities;
    const nextCardmarketUrl = exactPrinting
      ? sanitizeExternalUrl(match.purchase_uris?.cardmarket) || c.cardmarketUrl
      : c.cardmarketUrl;
    const nextEdhrecUrl = sanitizeExternalUrl(match.related_uris?.edhrec) || c.edhrecUrl;
    const nextPricesSnapshot = exactPrinting && hasSnap ? snap : c.pricesSnapshot;
    const nextInitialPrice =
      c.initialPrice !== undefined && Number.isFinite(c.initialPrice) ? c.initialPrice : c.priceEur || newPrice;
    const nextPreviousPrice = priceActuallyChanged && c.priceEur > 0 ? c.priceEur : c.previousPriceEur;
    const nextPriceEur = newPrice > 0 ? newPrice : c.priceEur;

    const changed =
      nextScryfallId !== c.scryfallId ||
      nextOracleId !== c.oracleId ||
      nextPrintedName !== c.printedName ||
      nextImage !== c.image ||
      nextImageBack !== c.imageBack ||
      nextTypeLine !== c.typeLine ||
      nextManaCost !== c.manaCost ||
      nextCmc !== c.cmc ||
      !shallowArrayEq(nextColors, c.colors) ||
      !shallowArrayEq(nextColorIdentity, c.colorIdentity) ||
      nextOracleText !== c.oracleText ||
      nextPower !== c.power ||
      nextToughness !== c.toughness ||
      nextLoyalty !== c.loyalty ||
      nextLayout !== c.layout ||
      !shallowRecordEq(nextLegalities, c.legalities) ||
      nextCardmarketUrl !== c.cardmarketUrl ||
      nextEdhrecUrl !== c.edhrecUrl ||
      !shallowRecordEq(
        nextPricesSnapshot as Record<string, number | undefined> | undefined,
        c.pricesSnapshot as Record<string, number | undefined> | undefined
      ) ||
      nextInitialPrice !== c.initialPrice ||
      nextPreviousPrice !== c.previousPriceEur ||
      nextPriceEur !== c.priceEur;

    if (!changed) return c;
    return {
      ...c,
      scryfallId: nextScryfallId,
      oracleId: nextOracleId,
      printedName: nextPrintedName,
      image: nextImage,
      imageBack: nextImageBack,
      typeLine: nextTypeLine,
      manaCost: nextManaCost,
      cmc: nextCmc,
      colors: nextColors,
      colorIdentity: nextColorIdentity,
      oracleText: nextOracleText,
      power: nextPower,
      toughness: nextToughness,
      loyalty: nextLoyalty,
      layout: nextLayout,
      legalities: nextLegalities,
      cardmarketUrl: nextCardmarketUrl,
      edhrecUrl: nextEdhrecUrl,
      pricesSnapshot: nextPricesSnapshot,
      initialPrice: nextInitialPrice,
      previousPriceEur: nextPreviousPrice,
      priceEur: nextPriceEur,
      updatedAt: syncTs,
    };
  });

  const nextWishlist = wishlist.map((w) => {
    const match = findResolvedCard(w, lookup);
    if (!match) return w;
    const exactPrinting = isPrintingMatch(w, match);
    const snap = extractPricesSnapshot(match);
    const hasSnap = Object.keys(snap).length > 0;
    const keepExistingPrice =
      Boolean(w.priceLocked) ||
      (isNonEnglishVintagePricingMismatch(w.setCode, w.language) && w.priceEur > 0);
    const newPrice = !keepExistingPrice && exactPrinting ? extractScryfallPriceEur(match, Boolean(w.foil), priceSettings) : 0;
    return {
      ...w,
      scryfallId: exactPrinting ? match.id : w.scryfallId,
      printedName: w.printedName || match.printed_name || match.card_faces?.[0]?.printed_name || undefined,
      image: w.image || sanitizeExternalUrl(extractScryfallImage(match, 'normal')),
      imageBack: w.imageBack || sanitizeExternalUrl(extractScryfallBackImage(match)),
      typeLine: match.type_line || match.card_faces?.[0]?.type_line || w.typeLine || '',
      manaCost: extractScryfallManaCost(match) || w.manaCost || '',
      cmc: Number.isFinite(extractScryfallCmc(match)) ? extractScryfallCmc(match) : w.cmc || 0,
      colors: Array.isArray(match.colors) || extractScryfallColors(match).length ? extractScryfallColors(match) : w.colors || [],
      colorIdentity: Array.isArray(match.color_identity) ? match.color_identity : w.colorIdentity || [],
      oracleText: extractScryfallOracleText(match) || w.oracleText || '',
      power: match.power ?? match.card_faces?.[0]?.power ?? w.power,
      toughness: match.toughness ?? match.card_faces?.[0]?.toughness ?? w.toughness,
      legalities: match.legalities || w.legalities,
      cardmarketUrl: exactPrinting ? sanitizeExternalUrl(match.purchase_uris?.cardmarket) || w.cardmarketUrl : w.cardmarketUrl,
      edhrecUrl: sanitizeExternalUrl(match.related_uris?.edhrec) || w.edhrecUrl,
      pricesSnapshot: exactPrinting && hasSnap ? snap : w.pricesSnapshot,
      initialPrice: w.initialPrice !== undefined && Number.isFinite(w.initialPrice) ? w.initialPrice : w.priceEur || newPrice,
      priceEur: newPrice > 0 ? newPrice : w.priceEur,
    };
  });

  const hydrateDeckCard = (dc: DeckCard): { card: DeckCard; changed: boolean } => {
    const match = findResolvedCard(dc, lookup);
    if (!match) return { card: dc, changed: false };
    const exactPrinting = isPrintingMatch(dc, match);
    const newPrice = exactPrinting ? extractScryfallPriceEur(match, Boolean(dc.foil), priceSettings) : 0;
    const newUsd = exactPrinting ? extractScryfallPriceUsd(match, Boolean(dc.foil)) : undefined;
    const nextScryfallId = exactPrinting ? match.id : dc.scryfallId;
    const nextPrintedName = dc.printedName || match.printed_name || match.card_faces?.[0]?.printed_name || undefined;
    const nextImage = dc.image || sanitizeExternalUrl(extractScryfallImage(match, 'normal'));
    const nextImageBack = dc.imageBack || sanitizeExternalUrl(extractScryfallBackImage(match));
    const nextTypeLine = match.type_line || match.card_faces?.[0]?.type_line || dc.typeLine || '';
    const nextManaCost = extractScryfallManaCost(match) || dc.manaCost || '';
    const nextCmc = Number.isFinite(extractScryfallCmc(match)) ? extractScryfallCmc(match) : dc.cmc || 0;
    const nextColors =
      Array.isArray(match.colors) || extractScryfallColors(match).length ? extractScryfallColors(match) : dc.colors || [];
    const nextColorIdentity = Array.isArray(match.color_identity) ? match.color_identity : dc.colorIdentity || [];
    const nextOracleText = extractScryfallOracleText(match) || dc.oracleText || '';
    const nextPower = match.power ?? match.card_faces?.[0]?.power ?? dc.power;
    const nextToughness = match.toughness ?? match.card_faces?.[0]?.toughness ?? dc.toughness;
    const nextLegalities = match.legalities || dc.legalities;
    const nextCardmarketUrl = exactPrinting
      ? sanitizeExternalUrl(match.purchase_uris?.cardmarket) || dc.cardmarketUrl
      : dc.cardmarketUrl;
    const nextEdhrecUrl = sanitizeExternalUrl(match.related_uris?.edhrec) || dc.edhrecUrl;
    const nextPriceEur = newPrice > 0 ? newPrice : dc.priceEur;
    const nextPriceUsd = newUsd ?? dc.priceUsd;
    const nextEdhrecRank = typeof match.edhrec_rank === 'number' ? match.edhrec_rank : dc.edhrecRank;
    const nextReserved = typeof match.reserved === 'boolean' ? match.reserved : dc.reserved;
    const nextProducedMana = Array.isArray(match.produced_mana) ? match.produced_mana : dc.producedMana ?? [];
    const nextLayout = match.layout || dc.layout;

    const changed =
      nextScryfallId !== dc.scryfallId ||
      nextPrintedName !== dc.printedName ||
      nextImage !== dc.image ||
      nextImageBack !== dc.imageBack ||
      nextTypeLine !== dc.typeLine ||
      nextManaCost !== dc.manaCost ||
      nextCmc !== dc.cmc ||
      !shallowArrayEq(nextColors, dc.colors) ||
      !shallowArrayEq(nextColorIdentity, dc.colorIdentity) ||
      nextOracleText !== dc.oracleText ||
      nextPower !== dc.power ||
      nextToughness !== dc.toughness ||
      !shallowRecordEq(nextLegalities, dc.legalities) ||
      nextCardmarketUrl !== dc.cardmarketUrl ||
      nextEdhrecUrl !== dc.edhrecUrl ||
      nextPriceEur !== dc.priceEur ||
      nextPriceUsd !== dc.priceUsd ||
      nextEdhrecRank !== dc.edhrecRank ||
      nextReserved !== dc.reserved ||
      !shallowArrayEq(nextProducedMana, dc.producedMana) ||
      nextLayout !== dc.layout;

    if (!changed) return { card: dc, changed: false };
    return {
      changed: true,
      card: {
        ...dc,
        scryfallId: nextScryfallId,
        printedName: nextPrintedName,
        image: nextImage,
        imageBack: nextImageBack,
        typeLine: nextTypeLine,
        manaCost: nextManaCost,
        cmc: nextCmc,
        colors: nextColors,
        colorIdentity: nextColorIdentity,
        oracleText: nextOracleText,
        power: nextPower,
        toughness: nextToughness,
        legalities: nextLegalities,
        cardmarketUrl: nextCardmarketUrl,
        edhrecUrl: nextEdhrecUrl,
        priceEur: nextPriceEur,
        priceUsd: nextPriceUsd,
        edhrecRank: nextEdhrecRank,
        reserved: nextReserved,
        producedMana: nextProducedMana,
        layout: nextLayout,
      },
    };
  };

  const nextDecks = decks.map((d) => {
    let deckChanged = d.legalityEpoch !== LEGALITY_EPOCH;
    const cmdRes = d.commander ? hydrateDeckCard(d.commander) : null;
    if (cmdRes?.changed) deckChanged = true;
    const partnerRes = d.partnerCommander ? hydrateDeckCard(d.partnerCommander) : null;
    if (partnerRes?.changed) deckChanged = true;
    const nextMain = d.mainboard.map((c) => {
      const r = hydrateDeckCard(c);
      if (r.changed) deckChanged = true;
      return r.card;
    });
    const nextSide = d.sideboard.map((c) => {
      const r = hydrateDeckCard(c);
      if (r.changed) deckChanged = true;
      return r.card;
    });
    const nextMaybe = d.maybeboard.map((c) => {
      const r = hydrateDeckCard(c);
      if (r.changed) deckChanged = true;
      return r.card;
    });
    if (!deckChanged) return d;
    return {
      ...d,
      commander: cmdRes ? cmdRes.card : null,
      partnerCommander: partnerRes ? partnerRes.card : null,
      mainboard: nextMain,
      sideboard: nextSide,
      maybeboard: nextMaybe,
      legalityEpoch: LEGALITY_EPOCH,
      updatedAt: syncTs,
    };
  });

  return { collection: nextCollection, wishlist: nextWishlist, decks: nextDecks };
}

export interface ScryfallSetInfo {
  code: string;
  name: string;
  released_at?: string;
  card_count?: number;
  set_type?: string;
}

let cachedSetsPromise: Promise<ScryfallSetInfo[]> | null = null;

export async function fetchScryfallSets(): Promise<ScryfallSetInfo[]> {
  if (!cachedSetsPromise) {
    cachedSetsPromise = (async () => {
      const { signal, cleanup } = createTimeoutSignal(12000);
      try {
        await waitScryfallSlot();
        const r = await fetch('https://api.scryfall.com/sets', {
          headers: { Accept: 'application/json' },
          signal,
        });
        if (r.status === 429) {
          const retryAfter = parseFloat(r.headers.get('Retry-After') || '');
          applyScryfallBackoff(Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1000 : 1000);
        }
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        const json = await r.json();
        if (!Array.isArray(json.data)) {
          cachedSetsPromise = null;
          return [];
        }
        return (json.data as ScryfallSetInfo[])
          .filter(
            (s) =>
              !['token', 'memorabilia', 'minigame', 'vanguard'].includes(s.set_type || '') &&
              Number(s.card_count || 0) > 0
          )
          .map((s) => ({
            code: s.code.toUpperCase(),
            name: s.name,
            released_at: s.released_at,
            card_count: s.card_count,
            set_type: s.set_type,
          }));
      } catch {
        cachedSetsPromise = null;
        return [];
      } finally {
        cleanup();
      }
    })();
  }
  return cachedSetsPromise;
}

export async function fetchSingleSetCardCount(setCode: string): Promise<{ name: string; cardCount: number } | null> {
  const { signal, cleanup } = createTimeoutSignal(10000);
  try {
    await waitScryfallSlot();
    const res = await fetch(`https://api.scryfall.com/sets/${encodeURIComponent(setCode.toLowerCase())}`, {
      headers: { Accept: 'application/json' },
      signal,
    });
    if (!res.ok) return null;
    const json = await res.json();
    return {
      name: json.name || setCode.toUpperCase(),
      cardCount: Number(json.card_count || 0),
    };
  } catch {
    return null;
  } finally {
    cleanup();
  }
}

export interface AnalyticsCardMetadata {
  edhrecRank?: number;
  priceUsd?: number;
  reserved?: boolean;
  producedMana?: string[];
  layout?: string;
  manaCost?: string;
  cmc?: number;
  typeLine?: string;
  colors?: string[];
  colorIdentity?: string[];
  oracleText?: string;
}

const analyticsMetaCache = new Map<string, { ts: number; data: AnalyticsCardMetadata }>();
const MAX_ANALYTICS_CACHE = 2000;
const ANALYTICS_META_TTL_MS = 30 * 60 * 1000;

export function clearAnalyticsMetaCache(): void {
  analyticsMetaCache.clear();
}

registerSessionCleanupHook(clearAnalyticsMetaCache);

function getCachedAnalyticsMeta(key: string): AnalyticsCardMetadata | undefined {
  const hit = analyticsMetaCache.get(key);
  if (!hit) return undefined;
  if (Date.now() - hit.ts > ANALYTICS_META_TTL_MS) {
    analyticsMetaCache.delete(key);
    return undefined;
  }
  return hit.data;
}

function getAnalyticsCardKey(c: Pick<DeckCard, 'scryfallId' | 'setCode' | 'collectorNumber' | 'name'>): string {
  if (c.scryfallId && UUID_REGEX.test(c.scryfallId)) return `id:${c.scryfallId}`;
  const set = c.setCode && c.setCode !== '???' ? c.setCode.toLowerCase() : '';
  if (set && c.collectorNumber) return `sc:${set}|${c.collectorNumber.toLowerCase()}`;
  if (set) return `ns:${normalizeCardName(c.name)}|${set}`;
  return `n:${normalizeCardName(c.name)}`;
}

/**
 * Fetches & caches Scryfall analytics metadata (edhrec_rank, prices.usd, reserved,
 * produced_mana, layout, mana_cost, type_line) for any cards in a deck that are missing them.
 * Used by DeckPlayabilityTab so existing decks immediately compute exact EDHPowerLevel scores.
 */
export async function fetchMissingAnalyticsMetadata(
  deck: DeckRecord,
  signal?: AbortSignal
): Promise<Map<string, AnalyticsCardMetadata>> {
  const cards: DeckCard[] = [
    ...(deck.commander ? [deck.commander] : []),
    ...(deck.partnerCommander ? [deck.partnerCommander] : []),
    ...(deck.mainboard || []),
  ];

  const missing: DeckCard[] = [];
  for (const c of cards) {
    const key = getAnalyticsCardKey(c);
    const tl = (c.typeLine || '').toLowerCase();
    const isBasicType = /\bbasic\b/.test(tl) && /\bland\b/.test(tl);
    const hasAll =
      (typeof c.edhrecRank === 'number' || isBasicType) &&
      typeof c.priceUsd === 'number' &&
      Array.isArray(c.producedMana) &&
      typeof c.reserved === 'boolean';
    if (!hasAll && !getCachedAnalyticsMeta(key)) {
      missing.push(c);
    }
  }

  if (missing.length > 0) {
    const lookup = await resolveScryfallEntriesBatch(missing, { signal });
    const now = Date.now();
    for (const c of missing) {
      const sc = findResolvedCard(c, lookup);
      if (!sc) continue;
      const key = getAnalyticsCardKey(c);
      const meta: AnalyticsCardMetadata = {
        edhrecRank: typeof sc.edhrec_rank === 'number' ? sc.edhrec_rank : undefined,
        priceUsd: extractScryfallPriceUsd(sc, false),
        reserved: Boolean(sc.reserved),
        producedMana: Array.isArray(sc.produced_mana) ? sc.produced_mana : [],
        layout: sc.layout,
        manaCost: extractScryfallManaCost(sc),
        cmc: extractScryfallCmc(sc),
        typeLine: sc.type_line || sc.card_faces?.[0]?.type_line || '',
        colors: extractScryfallColors(sc),
        colorIdentity: sc.color_identity || [],
        oracleText: extractScryfallOracleText(sc),
      };
      if (analyticsMetaCache.size >= MAX_ANALYTICS_CACHE) {
        const firstKey = analyticsMetaCache.keys().next().value;
        if (firstKey) analyticsMetaCache.delete(firstKey);
      }
      analyticsMetaCache.set(key, { ts: now, data: meta });
    }
  }

  const scoped = new Map<string, AnalyticsCardMetadata>();
  for (const c of cards) {
    const key = getAnalyticsCardKey(c);
    const cached = getCachedAnalyticsMeta(key);
    if (cached) {
      scoped.set(key, cached);
    } else {
      const nameKey = `n:${normalizeCardName(c.name)}`;
      const byName = getCachedAnalyticsMeta(nameKey);
      if (byName) scoped.set(nameKey, byName);
    }
  }
  return scoped;
}

export function applyAnalyticsMetadataToDeck(
  deck: DeckRecord,
  metaMap: Map<string, AnalyticsCardMetadata>
): DeckRecord {
  if (!metaMap.size) return deck;
  const enrich = (c: DeckCard): DeckCard => {
    const m =
      metaMap.get(getAnalyticsCardKey(c)) || metaMap.get(`n:${normalizeCardName(c.name)}`);
    if (!m) return c;
    return {
      ...c,
      edhrecRank: c.edhrecRank ?? m.edhrecRank,
      priceUsd: c.priceUsd ?? m.priceUsd,
      reserved: c.reserved ?? m.reserved,
      producedMana: c.producedMana ?? m.producedMana,
      layout: c.layout || m.layout,
      manaCost: c.manaCost || m.manaCost,
      cmc: c.cmc && c.cmc > 0 ? c.cmc : m.cmc ?? c.cmc,
      typeLine: c.typeLine || m.typeLine,
      colors: c.colors?.length ? c.colors : m.colors,
      colorIdentity: c.colorIdentity?.length ? c.colorIdentity : m.colorIdentity,
      oracleText: c.oracleText || m.oracleText,
    };
  };
  return {
    ...deck,
    commander: deck.commander ? enrich(deck.commander) : null,
    partnerCommander: deck.partnerCommander ? enrich(deck.partnerCommander) : null,
    mainboard: deck.mainboard.map(enrich),
  };
}

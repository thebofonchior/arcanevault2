import type {
  CardRecord,
  DeckCard,
  DeckRecord,
  PriceSettings,
  PricesSnapshot,
  WishlistRecord,
} from '../types/mtg';
import { normalizeCardName } from './mtgUtils';

export interface ScryfallCard {
  id: string;
  oracle_id?: string;
  name: string;
  printed_name?: string;
  set: string;
  set_name: string;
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
    usd?: string | null;
    usd_foil?: string | null;
  };
  purchase_uris?: {
    cardmarket?: string;
    tcgplayer?: string;
  };
  related_uris?: {
    edhrec?: string;
  };
  image_uris?: {
    small?: string;
    normal?: string;
    large?: string;
    border_crop?: string;
    art_crop?: string;
  };
  card_faces?: Array<{
    name?: string;
    printed_name?: string;
    mana_cost?: string;
    type_line?: string;
    oracle_text?: string;
    colors?: string[];
    image_uris?: {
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
  produced_mana?: string[];
  layout?: string;
}

export interface ScryfallSearchResponse {
  data: ScryfallCard[];
  has_more: boolean;
  total_cards: number;
  next_page?: string;
}

export const DEFAULT_PRICE_SETTINGS: PriceSettings = {
  priceSource: 'hybrid',
  usdToEurRate: 0.92,
  autoSyncEnabled: true,
  currency: 'EUR',
};

export function extractScryfallImage(
  card: ScryfallCard,
  size: 'normal' | 'small' | 'art_crop' = 'normal'
): string | undefined {
  if (card.image_uris?.[size]) return card.image_uris[size];
  if (card.image_uris?.normal) return card.image_uris.normal;
  if (card.image_uris?.large) return card.image_uris.large;
  if (card.image_uris?.border_crop) return card.image_uris.border_crop;
  if (card.card_faces?.[0]?.image_uris?.[size]) return card.card_faces[0].image_uris[size];
  if (card.card_faces?.[0]?.image_uris?.normal) return card.card_faces[0].image_uris.normal;
  return undefined;
}

export function extractScryfallBackImage(card: ScryfallCard): string | undefined {
  return (
    card.card_faces?.[1]?.image_uris?.normal ||
    card.card_faces?.[1]?.image_uris?.large ||
    undefined
  );
}

export function sanitizePricesSnapshot(raw: unknown): PricesSnapshot | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const obj = raw as Record<string, unknown>;
  const toNum = (v: unknown): number | undefined => {
    if (v === null || v === undefined || v === '') return undefined;
    const n = typeof v === 'number' ? v : parseFloat(String(v).replace(',', '.'));
    return Number.isFinite(n) && n > 0 ? n : undefined;
  };
  const snap: PricesSnapshot = {
    eur: toNum(obj.eur),
    eurFoil: toNum(obj.eurFoil ?? obj.eur_foil),
    usd: toNum(obj.usd),
    usdFoil: toNum(obj.usdFoil ?? obj.usd_foil),
  };
  if (!snap.eur && !snap.eurFoil && !snap.usd && !snap.usdFoil) return undefined;
  return snap;
}

export function extractPricesSnapshot(card: ScryfallCard): PricesSnapshot {
  return sanitizePricesSnapshot(card.prices) || {};
}

export function computePriceFromSnapshot(
  snap: PricesSnapshot | undefined,
  foil = false,
  settings: PriceSettings = DEFAULT_PRICE_SETTINGS
): number {
  const clean = sanitizePricesSnapshot(snap);
  if (!clean) return 0;
  const rate = Number(settings.usdToEurRate) > 0 ? Number(settings.usdToEurRate) : 0.92;
  const mode = settings.priceSource || 'hybrid';

  const cmVal = foil ? clean.eurFoil ?? clean.eur : clean.eur ?? clean.eurFoil;
  const tcgVal = foil ? clean.usdFoil ?? clean.usd : clean.usd ?? clean.usdFoil;

  if (mode === 'cardmarket_live') {
    return cmVal ? Number(cmVal.toFixed(2)) : 0;
  }
  if (mode === 'tcgplayer') {
    if (tcgVal) return Number((tcgVal * rate).toFixed(2));
    return cmVal ? Number(cmVal.toFixed(2)) : 0;
  }
  // hybrid: Cardmarket EUR first, fallback TCGplayer USD * rate
  if (cmVal) return Number(cmVal.toFixed(2));
  if (tcgVal) return Number((tcgVal * rate).toFixed(2));
  return 0;
}

export function extractScryfallPriceEur(
  card: ScryfallCard,
  foil = false,
  settings: PriceSettings = DEFAULT_PRICE_SETTINGS
): number {
  return computePriceFromSnapshot(extractPricesSnapshot(card), foil, settings);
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

export function scryfallToCardBase(
  card: ScryfallCard,
  foil = false,
  settings: PriceSettings = DEFAULT_PRICE_SETTINGS
): Omit<CardRecord, 'id' | 'addedAt' | 'albumId' | 'condition' | 'qty'> {
  const pricesSnapshot = extractPricesSnapshot(card);
  const priceEur = computePriceFromSnapshot(pricesSnapshot, foil, settings);
  return {
    scryfallId: card.id,
    oracleId: card.oracle_id,
    name: card.name,
    printedName: card.printed_name || card.card_faces?.[0]?.printed_name || undefined,
    setCode: (card.set || '???').toUpperCase(),
    setName: card.set_name,
    collectorNumber: card.collector_number,
    rarity: card.rarity,
    typeLine: card.type_line,
    manaCost: extractScryfallManaCost(card),
    cmc: card.cmc || 0,
    colors: card.colors || card.card_faces?.[0]?.colors || [],
    colorIdentity: card.color_identity || [],
    oracleText: extractScryfallOracleText(card),
    power: card.power,
    toughness: card.toughness,
    loyalty: card.loyalty,
    image: extractScryfallImage(card, 'normal'),
    imageBack: extractScryfallBackImage(card),
    foil,
    priceEur,
    initialPrice: priceEur,
    pricesSnapshot,
    cardmarketUrl: card.purchase_uris?.cardmarket,
    edhrecUrl: card.related_uris?.edhrec,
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
    typeLine: card.type_line,
    manaCost: extractScryfallManaCost(card),
    cmc: card.cmc || 0,
    colors: card.colors || card.card_faces?.[0]?.colors || [],
    colorIdentity: card.color_identity || [],
    oracleText: extractScryfallOracleText(card),
    image: extractScryfallImage(card, 'normal'),
    imageBack: extractScryfallBackImage(card),
    priceEur: extractScryfallPriceEur(card, false, settings),
    priceUsd: extractScryfallPriceUsd(card, false),
    edhrecRank: typeof card.edhrec_rank === 'number' ? card.edhrec_rank : undefined,
    reserved: Boolean(card.reserved),
    producedMana: Array.isArray(card.produced_mana) ? card.produced_mana : undefined,
    layout: card.layout,
    qty,
    legalities: card.legalities,
    cardmarketUrl: card.purchase_uris?.cardmarket,
    edhrecUrl: card.related_uris?.edhrec,
  };
}

export function scryfallToWishlistBase(
  card: ScryfallCard,
  wishlistId: string,
  qty = 1,
  settings: PriceSettings = DEFAULT_PRICE_SETTINGS
): Omit<WishlistRecord, 'id' | 'addedAt'> {
  const pricesSnapshot = extractPricesSnapshot(card);
  const priceEur = computePriceFromSnapshot(pricesSnapshot, false, settings);
  return {
    scryfallId: card.id,
    name: card.name,
    printedName: card.printed_name || card.card_faces?.[0]?.printed_name || undefined,
    setCode: (card.set || '???').toUpperCase(),
    setName: card.set_name,
    collectorNumber: card.collector_number,
    rarity: card.rarity,
    typeLine: card.type_line,
    manaCost: extractScryfallManaCost(card),
    cmc: card.cmc || 0,
    colors: card.colors || card.card_faces?.[0]?.colors || [],
    colorIdentity: card.color_identity || [],
    oracleText: extractScryfallOracleText(card),
    image: extractScryfallImage(card, 'normal'),
    imageBack: extractScryfallBackImage(card),
    foil: false,
    condition: 'NM',
    language: 'IT',
    qty,
    priceEur,
    initialPrice: priceEur,
    pricesSnapshot,
    cardmarketUrl: card.purchase_uris?.cardmarket,
    edhrecUrl: card.related_uris?.edhrec,
    legalities: card.legalities,
    wishlistId,
    priority: 'media',
  };
}

const delay = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function searchScryfall(
  query: string,
  options?: {
    page?: number;
    order?: string;
    dir?: string;
    unique?: 'cards' | 'prints';
    includeMultilingual?: boolean;
  }
): Promise<ScryfallSearchResponse> {
  const params = new URLSearchParams();
  params.set('q', query);
  if (options?.page && options.page > 1) params.set('page', String(options.page));
  if (options?.order) params.set('order', options.order);
  if (options?.dir) params.set('dir', options.dir);
  if (options?.unique) params.set('unique', options.unique);
  if (options?.includeMultilingual) params.set('include_multilingual', 'true');

  const res = await fetch(`https://api.scryfall.com/cards/search?${params.toString()}`);
  if (res.status === 404) {
    return { data: [], has_more: false, total_cards: 0 };
  }
  if (!res.ok) {
    const errBody = await res.json().catch(() => ({}));
    throw new Error(errBody.details || `Errore Scryfall (${res.status})`);
  }
  return res.json();
}

export async function autocompleteScryfall(query: string): Promise<string[]> {
  if (!query || query.trim().length < 2) return [];
  const res = await fetch(
    `https://api.scryfall.com/cards/autocomplete?q=${encodeURIComponent(query.trim())}`
  );
  if (!res.ok) return [];
  const json = await res.json();
  return Array.isArray(json.data) ? json.data : [];
}

export async function fetchCardPrintings(cardName: string): Promise<ScryfallCard[]> {
  const q = `!"${cardName.split('//')[0].trim()}" game:paper`;
  const res = await searchScryfall(q, { unique: 'prints', order: 'released', dir: 'desc' });
  return res.data;
}

export interface ScryfallRuling {
  oracle_id: string;
  source: string;
  published_at: string;
  comment: string;
}

const rulingsCache = new Map<string, ScryfallRuling[]>();
const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function fetchCardRulings(
  scryfallId?: string,
  cardName?: string
): Promise<ScryfallRuling[]> {
  const frontName = (cardName || '').split('//')[0].trim();
  const validUuid = scryfallId && UUID_REGEX.test(scryfallId) ? scryfallId : undefined;
  const cacheKey = (validUuid || frontName).toLowerCase();
  if (!cacheKey) return [];

  if (rulingsCache.has(cacheKey)) {
    return rulingsCache.get(cacheKey)!;
  }

  let rulingsUrl = validUuid ? `https://api.scryfall.com/cards/${validUuid}/rulings` : '';

  if (rulingsUrl) {
    try {
      const res = await fetch(rulingsUrl);
      if (res.ok) {
        const json = await res.json();
        const list = ((json.data || []) as ScryfallRuling[]).sort((a, b) =>
          (b.published_at || '').localeCompare(a.published_at || '')
        );
        rulingsCache.set(cacheKey, list);
        return list;
      }
    } catch {
      // Fallback to name lookup below
    }
  }

  if (!frontName) return [];

  const namedRes = await fetch(
    `https://api.scryfall.com/cards/named?fuzzy=${encodeURIComponent(frontName)}`
  );
  if (!namedRes.ok) return [];
  const cardJson = (await namedRes.json()) as { rulings_uri?: string; id?: string };
  const uri =
    cardJson.rulings_uri ||
    (cardJson.id ? `https://api.scryfall.com/cards/${cardJson.id}/rulings` : '');
  if (!uri) return [];

  const rRes = await fetch(uri);
  if (!rRes.ok) return [];
  const rJson = await rRes.json();
  const list = ((rJson.data || []) as ScryfallRuling[]).sort((a, b) =>
    (b.published_at || '').localeCompare(a.published_at || '')
  );
  rulingsCache.set(cacheKey, list);
  if (frontName) rulingsCache.set(frontName.toLowerCase(), list);
  return list;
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
}

function indexResolvedCards(cards: ScryfallCard[], target?: ResolvedCardLookup): ResolvedCardLookup {
  const lookup: ResolvedCardLookup = target || {
    byId: new Map(),
    bySetNum: new Map(),
    byNameSet: new Map(),
    byName: new Map(),
  };
  for (const sc of cards) {
    lookup.byId.set(sc.id, sc);
    if (sc.set && sc.collector_number) {
      lookup.bySetNum.set(`${sc.set.toLowerCase()}|${sc.collector_number.toLowerCase()}`, sc);
    }
    const normFull = normalizeCardName(sc.name);
    const normFront = sc.name.includes('//') ? normalizeCardName(sc.name.split('//')[0]) : normFull;
    if (sc.set) {
      lookup.byNameSet.set(`${normFull}|${sc.set.toLowerCase()}`, sc);
      lookup.byNameSet.set(`${normFront}|${sc.set.toLowerCase()}`, sc);
    }
    if (!lookup.byName.has(normFull)) lookup.byName.set(normFull, sc);
    if (!lookup.byName.has(normFront)) lookup.byName.set(normFront, sc);
    if (sc.printed_name) {
      lookup.byName.set(normalizeCardName(sc.printed_name), sc);
    }
  }
  return lookup;
}

export function findResolvedCard(entry: ResolvableEntry, lookup: ResolvedCardLookup): ScryfallCard | undefined {
  if (entry.scryfallId && lookup.byId.has(entry.scryfallId)) {
    return lookup.byId.get(entry.scryfallId);
  }
  const setLow = entry.setCode && entry.setCode !== '???' ? entry.setCode.toLowerCase() : '';
  if (setLow && entry.collectorNumber) {
    const m = lookup.bySetNum.get(`${setLow}|${entry.collectorNumber.toLowerCase()}`);
    if (m) return m;
  }
  const normFull = normalizeCardName(entry.name);
  const normFront = entry.name.includes('//') ? normalizeCardName(entry.name.split('//')[0]) : normFull;
  if (setLow) {
    const m = lookup.byNameSet.get(`${normFull}|${setLow}`) || lookup.byNameSet.get(`${normFront}|${setLow}`);
    if (m) return m;
  }
  return lookup.byName.get(normFull) || lookup.byName.get(normFront);
}

/**
 * Low-level resilient POST /cards/collection chunked by 75 with 4x retry on 429, 5xx & network errors.
 */
export async function resolveScryfallBatch(
  identifiers: BatchIdentifier[],
  onProgress?: (done: number, total: number) => void
): Promise<ScryfallCard[]> {
  const results: ScryfallCard[] = [];
  const CHUNK = 75;
  for (let i = 0; i < identifiers.length; i += CHUNK) {
    const chunk = identifiers.slice(i, i + CHUNK);
    let attempts = 0;
    while (attempts < 4) {
      attempts++;
      try {
        const res = await fetch('https://api.scryfall.com/cards/collection', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ identifiers: chunk }),
        });
        if (res.status === 429 || res.status >= 500) {
          const retryAfter = parseFloat(res.headers.get('Retry-After') || '');
          const waitMs = Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1000 : 800 * attempts;
          await delay(waitMs);
          continue;
        }
        if (res.ok) {
          const json = await res.json();
          if (Array.isArray(json.data)) {
            results.push(...json.data);
          }
        }
        break;
      } catch {
        if (attempts < 4) await delay(800 * attempts);
      }
    }
    onProgress?.(Math.min(i + CHUNK, identifiers.length), identifiers.length);
    if (i + CHUNK < identifiers.length) await delay(110);
  }
  return results;
}

/**
 * Full 3-pass v1-grade batch resolver:
 * Pass 1: exact printing (id -> set+cn -> name+set -> name)
 * Pass 2: name-only retry for missed promos/variants
 * Pass 3: multilingual fallback (Italian/localized names) for up to 15 remaining misses
 */
export async function resolveScryfallEntriesBatch(
  entries: ResolvableEntry[],
  onProgress?: (done: number, total: number) => void
): Promise<ResolvedCardLookup> {
  const identifiers: BatchIdentifier[] = [];
  const seen = new Set<string>();

  for (const e of entries) {
    const cleanName = e.name.split('//')[0].trim();
    const setLow = e.setCode && e.setCode !== '???' ? e.setCode.toLowerCase() : '';
    const validUuid = e.scryfallId && UUID_REGEX.test(e.scryfallId) ? e.scryfallId : undefined;
    if (validUuid) {
      const k = `id:${validUuid}`;
      if (!seen.has(k)) {
        seen.add(k);
        identifiers.push({ id: validUuid });
      }
    } else if (setLow && e.collectorNumber) {
      const k = `sc:${setLow}|${e.collectorNumber.toLowerCase()}`;
      if (!seen.has(k)) {
        seen.add(k);
        identifiers.push({ set: setLow, collector_number: e.collectorNumber });
      }
    } else if (setLow && cleanName) {
      const k = `ns:${normalizeCardName(cleanName)}|${setLow}`;
      if (!seen.has(k)) {
        seen.add(k);
        identifiers.push({ name: cleanName, set: setLow });
      }
    } else if (cleanName) {
      const k = `n:${normalizeCardName(cleanName)}`;
      if (!seen.has(k)) {
        seen.add(k);
        identifiers.push({ name: cleanName });
      }
    }
  }

  const pass1Cards = await resolveScryfallBatch(identifiers, onProgress);
  const lookup = indexResolvedCards(pass1Cards);

  // Pass 2: retry missed printings by name only
  const missedNames = new Set<string>();
  for (const e of entries) {
    if (!findResolvedCard(e, lookup) && e.name.trim()) {
      missedNames.add(e.name.split('//')[0].trim());
    }
  }
  if (missedNames.size > 0) {
    const pass2Ids = Array.from(missedNames).map((name) => ({ name }));
    const pass2Cards = await resolveScryfallBatch(pass2Ids);
    indexResolvedCards(pass2Cards, lookup);
  }

  // Pass 3: multilingual fallback for localized (e.g. Italian) card names
  const stillMissed: string[] = [];
  for (const e of entries) {
    if (!findResolvedCard(e, lookup) && e.name.trim()) {
      const n = e.name.split('//')[0].trim();
      if (!stillMissed.includes(n)) stillMissed.push(n);
    }
  }
  if (stillMissed.length > 0 && stillMissed.length <= 15 && entries.length <= 200) {
    for (const localName of stillMissed) {
      try {
        const res = await searchScryfall(`"${localName}"`, {
          unique: 'cards',
          includeMultilingual: true,
        });
        if (res.data[0]) {
          indexResolvedCards([res.data[0]], lookup);
          lookup.byName.set(normalizeCardName(localName), res.data[0]);
        }
        await delay(100);
      } catch {
        // ignore individual miss
      }
    }
  }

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

  const nextCollection = collection.map((c) => {
    const match = findResolvedCard(c, lookup);
    if (!match) return c;
    const snap = extractPricesSnapshot(match);
    const newPrice = computePriceFromSnapshot(snap, c.foil, priceSettings);
    return {
      ...c,
      scryfallId: match.id,
      oracleId: match.oracle_id || c.oracleId,
      printedName: c.printedName || match.printed_name || undefined,
      image: c.image || extractScryfallImage(match, 'normal'),
      imageBack: c.imageBack || extractScryfallBackImage(match),
      typeLine: c.typeLine || match.type_line,
      manaCost: c.manaCost || extractScryfallManaCost(match),
      cmc: c.cmc ?? match.cmc,
      colors: c.colors?.length ? c.colors : match.colors || [],
      colorIdentity: c.colorIdentity?.length ? c.colorIdentity : match.color_identity || [],
      oracleText: c.oracleText || extractScryfallOracleText(match),
      legalities: match.legalities || c.legalities,
      cardmarketUrl: match.purchase_uris?.cardmarket || c.cardmarketUrl,
      edhrecUrl: match.related_uris?.edhrec || c.edhrecUrl,
      pricesSnapshot: snap,
      initialPrice: c.initialPrice && c.initialPrice > 0 ? c.initialPrice : c.priceEur || newPrice,
      previousPriceEur: c.priceEur > 0 ? c.priceEur : c.previousPriceEur,
      priceEur: newPrice > 0 ? newPrice : c.priceEur,
      updatedAt: Date.now(),
    };
  });

  const nextWishlist = wishlist.map((w) => {
    const match = findResolvedCard(w, lookup);
    if (!match) return w;
    const snap = extractPricesSnapshot(match);
    const newPrice = computePriceFromSnapshot(snap, Boolean(w.foil), priceSettings);
    return {
      ...w,
      scryfallId: match.id,
      printedName: w.printedName || match.printed_name || undefined,
      image: w.image || extractScryfallImage(match, 'normal'),
      imageBack: w.imageBack || extractScryfallBackImage(match),
      typeLine: w.typeLine || match.type_line,
      manaCost: w.manaCost || extractScryfallManaCost(match),
      cmc: w.cmc ?? match.cmc,
      colors: w.colors?.length ? w.colors : match.colors || [],
      colorIdentity: w.colorIdentity?.length ? w.colorIdentity : match.color_identity || [],
      oracleText: w.oracleText || extractScryfallOracleText(match),
      legalities: match.legalities || w.legalities,
      cardmarketUrl: match.purchase_uris?.cardmarket || w.cardmarketUrl,
      edhrecUrl: match.related_uris?.edhrec || w.edhrecUrl,
      pricesSnapshot: snap,
      initialPrice: w.initialPrice && w.initialPrice > 0 ? w.initialPrice : w.priceEur || newPrice,
      priceEur: newPrice > 0 ? newPrice : w.priceEur,
    };
  });

  const hydrateDeckCard = (dc: DeckCard): DeckCard => {
    const match = findResolvedCard(dc, lookup);
    if (!match) return dc;
    const newPrice = extractScryfallPriceEur(match, Boolean(dc.foil), priceSettings);
    const newUsd = extractScryfallPriceUsd(match, Boolean(dc.foil));
    return {
      ...dc,
      scryfallId: match.id,
      printedName: dc.printedName || match.printed_name || undefined,
      image: dc.image || extractScryfallImage(match, 'normal'),
      imageBack: dc.imageBack || extractScryfallBackImage(match),
      typeLine: dc.typeLine || match.type_line,
      manaCost: dc.manaCost || extractScryfallManaCost(match),
      cmc: dc.cmc ?? match.cmc,
      colors: dc.colors?.length ? dc.colors : match.colors || [],
      colorIdentity: dc.colorIdentity?.length ? dc.colorIdentity : match.color_identity || [],
      oracleText: dc.oracleText || extractScryfallOracleText(match),
      legalities: match.legalities || dc.legalities,
      cardmarketUrl: match.purchase_uris?.cardmarket || dc.cardmarketUrl,
      edhrecUrl: match.related_uris?.edhrec || dc.edhrecUrl,
      priceEur: newPrice > 0 ? newPrice : dc.priceEur,
      priceUsd: newUsd ?? dc.priceUsd,
      edhrecRank: typeof match.edhrec_rank === 'number' ? match.edhrec_rank : dc.edhrecRank,
      reserved: typeof match.reserved === 'boolean' ? match.reserved : dc.reserved,
      producedMana: Array.isArray(match.produced_mana) ? match.produced_mana : dc.producedMana,
      layout: match.layout || dc.layout,
    };
  };

  const nextDecks = decks.map((d) => ({
    ...d,
    commander: d.commander ? hydrateDeckCard(d.commander) : null,
    partnerCommander: d.partnerCommander ? hydrateDeckCard(d.partnerCommander) : null,
    mainboard: d.mainboard.map(hydrateDeckCard),
    sideboard: d.sideboard.map(hydrateDeckCard),
    maybeboard: d.maybeboard.map(hydrateDeckCard),
    updatedAt: Date.now(),
  }));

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
    cachedSetsPromise = fetch('https://api.scryfall.com/sets')
      .then((r) => {
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        return r.json();
      })
      .then((json) => {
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
      })
      .catch(() => {
        cachedSetsPromise = null;
        return [];
      });
  }
  return cachedSetsPromise;
}

export async function fetchSingleSetCardCount(setCode: string): Promise<{ name: string; cardCount: number } | null> {
  try {
    const res = await fetch(`https://api.scryfall.com/sets/${encodeURIComponent(setCode.toLowerCase())}`);
    if (!res.ok) return null;
    const json = await res.json();
    return {
      name: json.name || setCode.toUpperCase(),
      cardCount: Number(json.card_count || 0),
    };
  } catch {
    return null;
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

const analyticsMetaCache = new Map<string, AnalyticsCardMetadata>();

/**
 * Fetches & caches Scryfall analytics metadata (edhrec_rank, prices.usd, reserved,
 * produced_mana, layout, mana_cost, type_line) for any cards in a deck that are missing them.
 * Used by DeckPlayabilityTab so existing decks immediately compute exact EDHPowerLevel scores.
 */
export async function fetchMissingAnalyticsMetadata(
  deck: DeckRecord
): Promise<Map<string, AnalyticsCardMetadata>> {
  const cards: DeckCard[] = [
    ...(deck.commander ? [deck.commander] : []),
    ...(deck.partnerCommander ? [deck.partnerCommander] : []),
    ...(deck.mainboard || []),
  ];

  const missing: DeckCard[] = [];
  for (const c of cards) {
    const key = normalizeCardName(c.name);
    const hasAll =
      (typeof c.edhrecRank === 'number' || c.typeLine?.toLowerCase().includes('basic land')) &&
      typeof c.priceUsd === 'number' &&
      Array.isArray(c.producedMana) &&
      typeof c.reserved === 'boolean';
    if (!hasAll && !analyticsMetaCache.has(key)) {
      missing.push(c);
    }
  }

  if (missing.length > 0) {
    const lookup = await resolveScryfallEntriesBatch(missing);
    for (const c of missing) {
      const sc = findResolvedCard(c, lookup);
      if (!sc) continue;
      const key = normalizeCardName(c.name);
      const meta: AnalyticsCardMetadata = {
        edhrecRank: typeof sc.edhrec_rank === 'number' ? sc.edhrec_rank : undefined,
        priceUsd: extractScryfallPriceUsd(sc, false),
        reserved: Boolean(sc.reserved),
        producedMana: Array.isArray(sc.produced_mana) ? sc.produced_mana : [],
        layout: sc.layout,
        manaCost: extractScryfallManaCost(sc),
        cmc: typeof sc.cmc === 'number' ? sc.cmc : undefined,
        typeLine: sc.type_line,
        colors: sc.colors || sc.card_faces?.[0]?.colors || [],
        colorIdentity: sc.color_identity || [],
        oracleText: extractScryfallOracleText(sc),
      };
      analyticsMetaCache.set(key, meta);
      const fullKey = normalizeCardName(sc.name);
      if (fullKey !== key) analyticsMetaCache.set(fullKey, meta);
    }
  }

  return new Map(analyticsMetaCache);
}

export function applyAnalyticsMetadataToDeck(
  deck: DeckRecord,
  metaMap: Map<string, AnalyticsCardMetadata>
): DeckRecord {
  if (!metaMap.size) return deck;
  const enrich = (c: DeckCard): DeckCard => {
    const m = metaMap.get(normalizeCardName(c.name));
    if (!m) return c;
    return {
      ...c,
      edhrecRank: c.edhrecRank ?? m.edhrecRank,
      priceUsd: c.priceUsd ?? m.priceUsd,
      reserved: c.reserved ?? m.reserved,
      producedMana: c.producedMana ?? m.producedMana,
      layout: c.layout || m.layout,
      manaCost: c.manaCost || m.manaCost,
      cmc: c.cmc ?? m.cmc,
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

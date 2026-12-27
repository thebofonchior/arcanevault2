import {
  collection,
  doc,
  getCountFromServer,
  getDoc,
  getDocFromServer,
  getDocs,
  getDocsFromServer,
  limit,
  onSnapshot,
  query,
  serverTimestamp,
  setDoc,
  deleteDoc,
  where,
  writeBatch,
  type DocumentData,
  type Unsubscribe,
} from 'firebase/firestore';
import { auth, db } from './firebase';
import {
  generateId,
  resolveColorHex,
  sanitizeCardmarketUrl,
  sanitizeEdhrecUrl,
  sanitizeScryfallImageUrl,
} from './mtgUtils';
import { DEFAULT_PRICE_SETTINGS, sanitizePricesSnapshot } from './priceUtils';
import { sanitizeParentLinks } from './folderTree';
import type {
  Album,
  CardRecord,
  CustomGroup,
  DeckCard,
  DeckFolder,
  DeckFormat,
  DeckRecord,
  PublicDeckShare,
  UserProfileMeta,
  ValueHistoryPoint,
  WishlistMeta,
  WishlistRecord,
} from '../types/mtg';

export const DEFAULT_ALBUMS: Album[] = [
  { id: 'album_main', name: 'Collezione Principale', description: 'Tutte le carte principali del tuo archivio', icon: '📚', color: '#6366f1' },
  { id: 'album_trades', name: 'Trade Binder', description: 'Carte pronte per scambi e vendite', icon: '🤝', color: '#10b981' },
];

export const DEFAULT_WISHLISTS: WishlistMeta[] = [
  { id: 'wish_main', name: 'Wishlist Principale', description: 'Carte desiderate e monitorate su Cardmarket', icon: '⭐', color: '#f59e0b' },
];

export const DEFAULT_PROFILE_META = (displayName = 'Collezionista', email = ''): UserProfileMeta => ({
  displayName: (String(displayName || 'Collezionista').trim().slice(0, 100)) || 'Collezionista',
  email: String(email || '').trim().slice(0, 200),
  albums: DEFAULT_ALBUMS,
  wishlists: DEFAULT_WISHLISTS,
  deckFolders: [],
  valueHistory: [],
  priceSettings: { ...DEFAULT_PRICE_SETTINGS },
  telemetryConsent: false,
  updatedAt: Date.now(),
});

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

/** Strip undefined fields & prototype-pollution keys deeply while preserving Date / Firestore FieldValue / Timestamp objects */
export function stripUndefined<T>(obj: T): T {
  if (obj === null || obj === undefined) return obj;
  if (obj instanceof Date) return obj;
  if (Array.isArray(obj)) {
    return obj
      .filter((item) => item !== undefined)
      .map((item) => stripUndefined(item)) as unknown as T;
  }
  if (typeof obj === 'object') {
    const proto = Object.getPrototypeOf(obj);
    if (proto !== null && proto !== Object.prototype) {
      return obj;
    }
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(obj as Record<string, unknown>)) {
      if (v !== undefined && !FORBIDDEN_KEYS.has(k)) {
        out[k] = stripUndefined(v);
      }
    }
    return out as T;
  }
  return obj;
}

const MAX_PRICE_EUR = 10_000_000;
const MAX_CMC = 1_000_000;
const MAX_EPOCH_MS = 8_640_000_000_000_000;
const PUBLIC_SHARE_ID_RE = /^[A-Za-z0-9_-]{6,64}$/;
const utf8Encoder = new TextEncoder();

export const MAX_JSON_BACKUP_MB = 200;
export const MAX_JSON_BACKUP_BYTES = MAX_JSON_BACKUP_MB * 1024 * 1024;
export const FIRESTORE_MAX_CARD_BATCH_OPS = 150;
export const FIRESTORE_MAX_DECK_BATCH_OPS = 25;
export const FIRESTORE_MAX_BATCH_BYTES = Math.floor(3.5 * 1024 * 1024);

export function shouldFlushFirestoreBatch(
  currentOps: number,
  currentBytes: number,
  nextItemBytes: number,
  maxOps = FIRESTORE_MAX_CARD_BATCH_OPS,
  maxBytes = FIRESTORE_MAX_BATCH_BYTES
): boolean {
  return currentOps > 0 && (currentOps >= maxOps || currentBytes + nextItemBytes > maxBytes);
}

export function chunkItemsByBatchLimits<T>(
  items: T[],
  estimateBytes: (item: T) => number,
  maxOps = FIRESTORE_MAX_CARD_BATCH_OPS,
  maxBytes = FIRESTORE_MAX_BATCH_BYTES
): T[][] {
  const chunks: T[][] = [];
  let current: T[] = [];
  let currentBytes = 0;

  for (const item of items) {
    const itemBytes = Math.max(1, estimateBytes(item));
    if (shouldFlushFirestoreBatch(current.length, currentBytes, itemBytes, maxOps, maxBytes)) {
      chunks.push(current);
      current = [];
      currentBytes = 0;
    }
    current.push(item);
    currentBytes += itemBytes;
  }

  if (current.length > 0) {
    chunks.push(current);
  }
  return chunks;
}

function estimateFirestorePayloadBytes(payload: unknown): number {
  try {
    // Account for Firestore Protobuf map/field-name wire overhead (~1.5x JSON UTF-8 + 512B document path/index envelope)
    return Math.ceil(utf8Encoder.encode(JSON.stringify(payload)).byteLength * 1.5) + 512;
  } catch {
    return 16 * 1024;
  }
}

interface PreparedSubcolDoc {
  id: string;
  payload: DocumentData;
}

async function commitPreparedChunkWithBisect(
  uid: string,
  subcol: 'cards' | 'wishlist' | 'decks',
  chunk: PreparedSubcolDoc[],
  depth = 0
): Promise<{ committed: number; failedIds: string[]; lastError: unknown }> {
  if (chunk.length === 0) return { committed: 0, failedIds: [], lastError: null };
  const batch = writeBatch(db);
  for (const entry of chunk) {
    batch.set(doc(db, 'users', uid, subcol, entry.id), entry.payload);
  }
  try {
    await batch.commit();
    return { committed: chunk.length, failedIds: [], lastError: null };
  } catch (err) {
    const code = (err as { code?: string })?.code || '';
    const isPerDocRejection =
      code === 'permission-denied' || code === 'invalid-argument' || code === 'failed-precondition';
    // Only bisect single-document rule/payload errors; never bisect network/quota outages across hundreds of writes
    if (isPerDocRejection && chunk.length > 1 && depth < 8) {
      const mid = Math.floor(chunk.length / 2);
      const left = await commitPreparedChunkWithBisect(uid, subcol, chunk.slice(0, mid), depth + 1);
      const right = await commitPreparedChunkWithBisect(uid, subcol, chunk.slice(mid), depth + 1);
      return {
        committed: left.committed + right.committed,
        failedIds: [...left.failedIds, ...right.failedIds],
        lastError: right.lastError ?? left.lastError ?? err,
      };
    }
    if (isPerDocRejection && chunk.length === 1) {
      return { committed: 0, failedIds: [chunk[0].id], lastError: err };
    }
    throw err;
  }
}

async function commitSanitizedSubcollectionBatches<T>(
  uid: string,
  subcol: 'cards' | 'wishlist' | 'decks',
  items: T[],
  prepare: (item: T) => { id: string; payload: DocumentData },
  maxOps: number,
  onProgress?: (done: number, total: number) => void
): Promise<void> {
  if (items.length === 0) return;

  const chunks: PreparedSubcolDoc[][] = [];
  let current: PreparedSubcolDoc[] = [];
  let currentBytes = 0;

  for (const item of items) {
    const prepared = prepare(item);
    const itemBytes = estimateFirestorePayloadBytes(prepared.payload);
    if (shouldFlushFirestoreBatch(current.length, currentBytes, itemBytes, maxOps, FIRESTORE_MAX_BATCH_BYTES)) {
      chunks.push(current);
      current = [];
      currentBytes = 0;
    }
    current.push(prepared);
    currentBytes += itemBytes;
  }
  if (current.length > 0) chunks.push(current);

  let committed = 0;
  const failedIds: string[] = [];
  let lastBisectError: unknown = null;

  for (const chunk of chunks) {
    const res = await commitPreparedChunkWithBisect(uid, subcol, chunk, 0);
    committed += res.committed;
    if (res.failedIds.length > 0) {
      failedIds.push(...res.failedIds);
      lastBisectError = res.lastError;
    }
    onProgress?.(Math.min(items.length, committed + failedIds.length), items.length);
  }

  if (failedIds.length > 0) {
    if (committed === 0) {
      throw lastBisectError instanceof Error
        ? lastBisectError
        : new Error('Errore salvataggio batch su Cloud Firestore.');
    }
    const partialErr = new Error(
      `Salvataggio parziale su Cloud Firestore (${committed} salvati, ${failedIds.length} non salvati).`
    ) as Error & { partialCommit?: boolean; failedIds?: string[]; committedCount?: number; cause?: unknown };
    partialErr.partialCommit = true;
    partialErr.failedIds = failedIds;
    partialErr.committedCount = committed;
    partialErr.cause = lastBisectError;
    throw partialErr;
  }
}

function clampFiniteNonNeg(val: unknown, max: number, fallback = 0): number {
  const n = Number(val);
  if (!Number.isFinite(n) || n < 0) return fallback;
  return Math.min(max, n);
}

function clampOptionalFiniteNonNeg(val: unknown, max: number): number | undefined {
  if (val === undefined || val === null || val === '') return undefined;
  const n = Number(val);
  if (!Number.isFinite(n) || n < 0) return undefined;
  return Math.min(max, n);
}

function clampOptionalString(val: unknown, maxLen: number): string | undefined {
  if (typeof val !== 'string' && typeof val !== 'number') return undefined;
  const s = String(val).trim();
  return s ? s.slice(0, maxLen) : undefined;
}

function clampScryfallUrl(val: unknown, maxLen = 600): string | undefined {
  const safe = sanitizeScryfallImageUrl(typeof val === 'string' ? val : undefined);
  return safe ? safe.slice(0, maxLen) : undefined;
}

function clampCardmarketUrl(val: unknown, maxLen = 600): string | undefined {
  const safe = sanitizeCardmarketUrl(typeof val === 'string' ? val : undefined);
  return safe ? safe.slice(0, maxLen) : undefined;
}

function clampEdhrecUrl(val: unknown, maxLen = 600): string | undefined {
  const safe = sanitizeEdhrecUrl(typeof val === 'string' ? val : undefined);
  return safe ? safe.slice(0, maxLen) : undefined;
}

function clampStringList(list: unknown, maxItems: number, maxItemLen: number): string[] | undefined {
  if (!Array.isArray(list)) return undefined;
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of list) {
    if (typeof item !== 'string') continue;
    const clean = item.trim().slice(0, maxItemLen);
    if (!clean || seen.has(clean)) continue;
    seen.add(clean);
    out.push(clean);
    if (out.length >= maxItems) break;
  }
  return out;
}

function clampLegalitiesMap(raw: unknown): Record<string, string> | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const out: Record<string, string> = {};
  let count = 0;
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof v !== 'string') continue;
    out[k.slice(0, 40)] = v.slice(0, 40);
    count++;
    if (count >= 40) break;
  }
  return count > 0 ? out : undefined;
}

function clampPricesSnapshotForFirestore(raw: unknown): CardRecord['pricesSnapshot'] {
  const snap = sanitizePricesSnapshot(raw);
  if (!snap) return undefined;
  const clampVal = (v: number | undefined): number | undefined =>
    v !== undefined && Number.isFinite(v) && v >= 0 ? Math.min(MAX_PRICE_EUR, v) : undefined;
  const out = {
    eur: clampVal(snap.eur),
    eurFoil: clampVal(snap.eurFoil),
    usd: clampVal(snap.usd),
    usdFoil: clampVal(snap.usdFoil),
    usdEtched: clampVal(snap.usdEtched),
  };
  if (
    out.eur === undefined &&
    out.eurFoil === undefined &&
    out.usd === undefined &&
    out.usdFoil === undefined &&
    out.usdEtched === undefined
  ) {
    return undefined;
  }
  return out;
}

function clampCondition(val: unknown): CardRecord['condition'] {
  const raw = typeof val === 'string' ? val.trim().slice(0, 16) : '';
  return (raw || 'NM') as CardRecord['condition'];
}

/**
 * Normalizes and clamps a CardRecord to 100% match `firestore.rules` `isValidVaultCardItem()`
 * (strict key allowlist, bounded qty/prices/strings/tags, HTTPS-only URLs, no Infinity/NaN).
 */
export function sanitizeCardForFirestore(card: CardRecord): CardRecord {
  const safeName = (typeof card.name === 'string' ? card.name.trim() : '').slice(0, 200) || 'Carta';
  const safeQty = Math.max(1, Math.min(9999, Math.round(Number(card.qty) || 1)));
  const safePrice = clampFiniteNonNeg(card.priceEur, MAX_PRICE_EUR, 0);
  const safeNotes = typeof card.notes === 'string' ? card.notes.slice(0, 2000) : undefined;
  const safeTags = clampStringList(card.tags, 50, 60);
  const safePricesSnap = clampPricesSnapshotForFirestore(card.pricesSnapshot);
  const safeLayout = clampOptionalString(card.layout, 40);
  return {
    id: sanitizeFirestoreDocId(card.id, 'card'),
    scryfallId: clampOptionalString(card.scryfallId, 64),
    oracleId: clampOptionalString(card.oracleId, 64),
    name: safeName,
    printedName: clampOptionalString(card.printedName, 200),
    setCode: ((typeof card.setCode === 'string' ? card.setCode.trim() : '') || '???').toUpperCase().slice(0, 20),
    setName: clampOptionalString(card.setName, 120),
    collectorNumber: clampOptionalString(card.collectorNumber, 30),
    rarity: clampOptionalString(card.rarity, 30),
    typeLine: clampOptionalString(card.typeLine, 200),
    manaCost: clampOptionalString(card.manaCost, 80),
    cmc: clampOptionalFiniteNonNeg(card.cmc, MAX_CMC),
    colors: clampStringList(card.colors, 10, 10),
    colorIdentity: clampStringList(card.colorIdentity, 10, 10),
    oracleText: typeof card.oracleText === 'string' ? card.oracleText.slice(0, 4000) : undefined,
    power: clampOptionalString(card.power, 20),
    toughness: clampOptionalString(card.toughness, 20),
    loyalty: clampOptionalString(card.loyalty, 20),
    ...(safeLayout ? { layout: safeLayout } : {}),
    image: clampScryfallUrl(card.image, 600),
    imageBack: clampScryfallUrl(card.imageBack, 600),
    foil: Boolean(card.foil),
    condition: clampCondition(card.condition),
    language: (clampOptionalString(card.language, 24) || 'IT').toUpperCase().slice(0, 16),
    qty: safeQty,
    priceEur: safePrice,
    initialPrice: clampOptionalFiniteNonNeg(card.initialPrice ?? safePrice, MAX_PRICE_EUR),
    previousPriceEur: clampOptionalFiniteNonNeg(card.previousPriceEur, MAX_PRICE_EUR),
    ...(card.priceLocked === true ? { priceLocked: true } : {}),
    pricesSnapshot: safePricesSnap,
    cardmarketUrl: clampCardmarketUrl(card.cardmarketUrl, 600),
    edhrecUrl: clampEdhrecUrl(card.edhrecUrl, 600),
    albumId: (typeof card.albumId === 'string' && card.albumId.trim() ? card.albumId.trim() : 'album_main').slice(0, 128),
    tags: safeTags,
    notes: safeNotes,
    legalities: clampLegalitiesMap(card.legalities),
    addedAt: clampFiniteNonNeg(card.addedAt, MAX_EPOCH_MS, Date.now()),
    updatedAt: clampOptionalFiniteNonNeg(card.updatedAt, MAX_EPOCH_MS),
  };
}

/**
 * Normalizes and clamps a WishlistRecord to 100% match `firestore.rules` `isValidVaultCardItem()`.
 */
export function sanitizeWishlistForFirestore(item: WishlistRecord): WishlistRecord {
  const safeName = (typeof item.name === 'string' ? item.name.trim() : '').slice(0, 200) || 'Carta';
  const safeQty = Math.max(1, Math.min(9999, Math.round(Number(item.qty) || 1)));
  const safePrice = clampFiniteNonNeg(item.priceEur, MAX_PRICE_EUR, 0);
  const safePriority =
    item.priority === 'alta' || item.priority === 'media' || item.priority === 'bassa'
      ? item.priority
      : 'media';
  const safePricesSnap = clampPricesSnapshotForFirestore(item.pricesSnapshot);
  const safeLayout = clampOptionalString(item.layout, 40);
  return {
    id: sanitizeFirestoreDocId(item.id, 'wish'),
    scryfallId: clampOptionalString(item.scryfallId, 64),
    name: safeName,
    printedName: clampOptionalString(item.printedName, 200),
    setCode: clampOptionalString(item.setCode, 20)?.toUpperCase(),
    setName: clampOptionalString(item.setName, 120),
    collectorNumber: clampOptionalString(item.collectorNumber, 30),
    rarity: clampOptionalString(item.rarity, 30),
    typeLine: clampOptionalString(item.typeLine, 200),
    manaCost: clampOptionalString(item.manaCost, 80),
    cmc: clampOptionalFiniteNonNeg(item.cmc, MAX_CMC),
    colors: clampStringList(item.colors, 10, 10),
    colorIdentity: clampStringList(item.colorIdentity, 10, 10),
    oracleText: typeof item.oracleText === 'string' ? item.oracleText.slice(0, 4000) : undefined,
    power: clampOptionalString(item.power, 20),
    toughness: clampOptionalString(item.toughness, 20),
    ...(safeLayout ? { layout: safeLayout } : {}),
    image: clampScryfallUrl(item.image, 600),
    imageBack: clampScryfallUrl(item.imageBack, 600),
    foil: item.foil !== undefined ? Boolean(item.foil) : undefined,
    condition: clampCondition(item.condition),
    language: (clampOptionalString(item.language, 24) || 'IT').toUpperCase().slice(0, 16),
    qty: safeQty,
    priceEur: safePrice,
    initialPrice: clampOptionalFiniteNonNeg(item.initialPrice ?? safePrice, MAX_PRICE_EUR),
    targetPriceEur: clampOptionalFiniteNonNeg(item.targetPriceEur, MAX_PRICE_EUR),
    ...(item.priceLocked === true ? { priceLocked: true } : {}),
    pricesSnapshot: safePricesSnap,
    cardmarketUrl: clampCardmarketUrl(item.cardmarketUrl, 600),
    edhrecUrl: clampEdhrecUrl(item.edhrecUrl, 600),
    legalities: clampLegalitiesMap(item.legalities),
    tags: clampStringList(item.tags, 50, 60),
    wishlistId: (typeof item.wishlistId === 'string' && item.wishlistId.trim() ? item.wishlistId.trim() : 'wish_main').slice(0, 128),
    priority: safePriority,
    notes: typeof item.notes === 'string' ? item.notes.slice(0, 2000) : undefined,
    addedAt: clampFiniteNonNeg(item.addedAt, MAX_EPOCH_MS, Date.now()),
  };
}

function sanitizeDeckCardEntry(c: DeckCard): DeckCard {
  const safeName = (typeof c.name === 'string' ? c.name.trim() : '').slice(0, 200) || 'Carta';
  // Explicitly pick allowlisted DeckCard keys so `firestore.rules` `isValidDeckCardMap` (<= 35 keys) can never reject stray fields
  return {
    id: sanitizeFirestoreDocId(c.id, 'dc'),
    scryfallId: clampOptionalString(c.scryfallId, 64),
    name: safeName,
    printedName: clampOptionalString(c.printedName, 200),
    setCode: clampOptionalString(c.setCode, 20)?.toUpperCase(),
    setName: clampOptionalString(c.setName, 120),
    collectorNumber: clampOptionalString(c.collectorNumber, 30),
    rarity: clampOptionalString(c.rarity, 30),
    typeLine: clampOptionalString(c.typeLine, 200),
    manaCost: clampOptionalString(c.manaCost, 80),
    cmc: clampOptionalFiniteNonNeg(c.cmc, MAX_CMC),
    colors: clampStringList(c.colors, 10, 10),
    colorIdentity: clampStringList(c.colorIdentity, 10, 10),
    oracleText: typeof c.oracleText === 'string' ? c.oracleText.slice(0, 4000) : undefined,
    power: clampOptionalString(c.power, 16),
    toughness: clampOptionalString(c.toughness, 16),
    image: clampScryfallUrl(c.image, 600),
    imageBack: clampScryfallUrl(c.imageBack, 600),
    priceEur: clampOptionalFiniteNonNeg(c.priceEur, MAX_PRICE_EUR),
    priceUsd: clampOptionalFiniteNonNeg(c.priceUsd, MAX_PRICE_EUR),
    edhrecRank: clampOptionalFiniteNonNeg(c.edhrecRank, 10_000_000),
    reserved: typeof c.reserved === 'boolean' ? c.reserved : undefined,
    producedMana: clampStringList(c.producedMana, 10, 10),
    layout: clampOptionalString(c.layout, 40),
    qty: Math.max(1, Math.min(999, Math.round(Number(c.qty) || 1))),
    foil: typeof c.foil === 'boolean' ? c.foil : undefined,
    isCommander: typeof c.isCommander === 'boolean' ? c.isCommander : undefined,
    legalities: clampLegalitiesMap(c.legalities),
    cardmarketUrl: clampCardmarketUrl(c.cardmarketUrl, 600),
    edhrecUrl: clampEdhrecUrl(c.edhrecUrl, 600),
    customGroup: clampOptionalString(c.customGroup, 60),
    customGroups: clampStringList(c.customGroups, 20, 60),
    notes: typeof c.notes === 'string' ? c.notes.slice(0, 500) : undefined,
  };
}

/**
 * Normalizes and clamps a DeckRecord to 100% match `firestore.rules` `isValidDeck()`.
 */
export function sanitizeDeckForFirestore(deck: DeckRecord): DeckRecord {
  const safeName = (typeof deck.name === 'string' ? deck.name.trim() : '').slice(0, 150) || 'Mazzo';
  const safeCustomGroups: CustomGroup[] = Array.isArray(deck.customGroups)
    ? deck.customGroups
        .filter((g): g is CustomGroup => Boolean(g && typeof g === 'object'))
        .slice(0, 100)
        .map((g) => ({
          id: sanitizeFirestoreDocId(g.id, 'cg'),
          name: (typeof g.name === 'string' ? g.name.trim() : 'Gruppo').slice(0, 60) || 'Gruppo',
          color: resolveColorHex(typeof g.color === 'string' ? g.color : '#818cf8'),
        }))
    : [];
  const safeVersions = Array.isArray(deck.versions)
    ? deck.versions
        .filter((v) => Boolean(v && typeof v === 'object'))
        .slice(0, 20)
        .map((v) => ({
          id: sanitizeFirestoreDocId(v.id, 'ver'),
          versionNumber: Math.max(1, Math.min(10_000, Math.round(Number(v.versionNumber) || 1))),
          createdAt: clampFiniteNonNeg(v.createdAt, MAX_EPOCH_MS, Date.now()),
          label: clampOptionalString(v.label, 80) || 'Snapshot',
          note: clampOptionalString(v.note, 300) || '',
          commander: v.commander ? sanitizeDeckCardEntry(v.commander) : null,
          partnerCommander: v.partnerCommander ? sanitizeDeckCardEntry(v.partnerCommander) : null,
          mainboard: Array.isArray(v.mainboard) ? v.mainboard.slice(0, 500).map(sanitizeDeckCardEntry) : [],
          sideboard: Array.isArray(v.sideboard) ? v.sideboard.slice(0, 150).map(sanitizeDeckCardEntry) : [],
          maybeboard: Array.isArray(v.maybeboard) ? v.maybeboard.slice(0, 300).map(sanitizeDeckCardEntry) : [],
          totalValueEur: clampFiniteNonNeg(v.totalValueEur, 10_000_000, 0),
          summary: v.summary && typeof v.summary === 'object'
            ? {
                totalCards: Math.max(0, Math.min(10_000, Math.round(Number(v.summary.totalCards) || 0))),
                added: clampStringList(v.summary.added, 200, 120) || [],
                removed: clampStringList(v.summary.removed, 200, 120) || [],
                changed: clampStringList(v.summary.changed, 200, 120) || [],
              }
            : { totalCards: 0, added: [], removed: [], changed: [] },
        }))
    : [];
  return compactDeckForStorage({
    id: sanitizeFirestoreDocId(deck.id, 'deck'),
    name: safeName,
    format: (String(deck.format || 'Commander').slice(0, 40) as DeckFormat),
    folderId: clampOptionalString(deck.folderId, 128),
    linkedAlbumId: clampOptionalString(deck.linkedAlbumId, 128),
    description: typeof deck.description === 'string' ? deck.description.slice(0, 4000) : '',
    coverImage: clampScryfallUrl(deck.coverImage, 600),
    colorIdentity: clampStringList(deck.colorIdentity, 10, 10),
    commander: deck.commander ? { ...sanitizeDeckCardEntry(deck.commander), qty: 1, isCommander: true } : null,
    partnerCommander: deck.partnerCommander
      ? { ...sanitizeDeckCardEntry(deck.partnerCommander), qty: 1, isCommander: true }
      : null,
    mainboard: Array.isArray(deck.mainboard) ? deck.mainboard.slice(0, 500).map(sanitizeDeckCardEntry) : [],
    sideboard: Array.isArray(deck.sideboard) ? deck.sideboard.slice(0, 150).map(sanitizeDeckCardEntry) : [],
    maybeboard: Array.isArray(deck.maybeboard) ? deck.maybeboard.slice(0, 300).map(sanitizeDeckCardEntry) : [],
    customGroups: safeCustomGroups,
    versions: safeVersions,
    isPublic: deck.isPublic !== undefined ? Boolean(deck.isPublic) : undefined,
    // Omit shareWithFriends when false so default decks remain compatible even with pre-friends Firestore rules
    shareWithFriends: deck.shareWithFriends === true ? true : undefined,
    shareId: clampOptionalString(deck.shareId, 64),
    legalityEpoch: clampOptionalString(deck.legalityEpoch, 32),
    createdAt: clampFiniteNonNeg(deck.createdAt, MAX_EPOCH_MS, Date.now()),
    updatedAt: clampFiniteNonNeg(deck.updatedAt, MAX_EPOCH_MS, Date.now()),
  });
}

/** Clamps UserProfileMeta patches strictly to `firestore.rules` `isValidProfileMeta()` allowlists & bounds */
export function sanitizeProfileMetaPatch(patch: Partial<UserProfileMeta>): Partial<UserProfileMeta> {
  const out: Partial<UserProfileMeta> = {};
  if (patch.displayName !== undefined) out.displayName = String(patch.displayName).trim().slice(0, 100);
  if (patch.nicknameConfirmed !== undefined) out.nicknameConfirmed = Boolean(patch.nicknameConfirmed);
  if (patch.email !== undefined) out.email = String(patch.email).trim().slice(0, 200);
  if (Array.isArray(patch.albums)) {
    const cleanAlbums = patch.albums
      .filter((a) => Boolean(a && typeof a === 'object'))
      .slice(0, 100)
      .map((a) => {
        const createdAt = clampOptionalFiniteNonNeg(a.createdAt, MAX_EPOCH_MS);
        const parentId = clampOptionalString(a.parentId, 128);
        return {
          id: sanitizeFirestoreDocId(a.id, 'album'),
          name: (String(a.name || 'Album').trim().slice(0, 80)) || 'Album',
          description: clampOptionalString(a.description, 300),
          icon: clampOptionalString(a.icon, 12),
          color: typeof a.color === 'string' && a.color.trim() ? resolveColorHex(a.color) : undefined,
          ...(parentId ? { parentId } : {}),
          ...(createdAt !== undefined ? { createdAt } : {}),
        };
      });
    out.albums = sanitizeParentLinks(cleanAlbums);
  }
  if (Array.isArray(patch.wishlists)) {
    out.wishlists = patch.wishlists
      .filter((w) => Boolean(w && typeof w === 'object'))
      .slice(0, 100)
      .map((w) => {
        const createdAt = clampOptionalFiniteNonNeg(w.createdAt, MAX_EPOCH_MS);
        return {
          id: sanitizeFirestoreDocId(w.id, 'wl'),
          name: (String(w.name || 'Wishlist').trim().slice(0, 80)) || 'Wishlist',
          description: clampOptionalString(w.description, 300),
          icon: clampOptionalString(w.icon, 12),
          color: typeof w.color === 'string' && w.color.trim() ? resolveColorHex(w.color) : undefined,
          ...(createdAt !== undefined ? { createdAt } : {}),
        };
      });
  }
  if (Array.isArray(patch.deckFolders)) {
    const cleanFolders = patch.deckFolders
      .filter((f) => Boolean(f && typeof f === 'object'))
      .slice(0, 100)
      .map((f) => {
        const parentId = clampOptionalString(f.parentId, 128);
        return {
          id: sanitizeFirestoreDocId(f.id, 'folder'),
          name: (String(f.name || 'Cartella').trim().slice(0, 80)) || 'Cartella',
          description: clampOptionalString(f.description, 300),
          icon: clampOptionalString(f.icon, 12),
          color: typeof f.color === 'string' && f.color.trim() ? resolveColorHex(f.color) : '#6366f1',
          ...(parentId ? { parentId } : {}),
        };
      });
    out.deckFolders = sanitizeParentLinks(cleanFolders);
  }
  if (Array.isArray(patch.valueHistory)) {
    out.valueHistory = patch.valueHistory
      .filter((p) => Boolean(p && typeof p === 'object' && typeof p.date === 'string' && p.date.trim()))
      .slice(-365)
      .map((p) => ({
        date: String(p.date).trim().slice(0, 32),
        totalValue: clampFiniteNonNeg(p.totalValue, 10_000_000, 0),
        totalCards: Math.round(clampFiniteNonNeg(p.totalCards, 10_000_000, 0)),
      }));
  }
  if (Array.isArray(patch.matchHistory)) {
    out.matchHistory = patch.matchHistory
      .filter((m) => Boolean(m && typeof m === 'object'))
      .slice(0, 250)
      .map((m) => ({
        id: sanitizeFirestoreDocId(m.id, 'match'),
        date: clampFiniteNonNeg(m.date, MAX_EPOCH_MS, Date.now()),
        format: (String(m.format || 'Commander').trim().slice(0, 40)) || 'Commander',
        winnerName: (String(m.winnerName || 'Sconosciuto').trim().slice(0, 60)) || 'Sconosciuto',
        winnerDeckId: clampOptionalString(m.winnerDeckId, 128),
        winnerDeckName: clampOptionalString(m.winnerDeckName, 150),
        turns: Math.max(1, Math.round(clampFiniteNonNeg(m.turns, 9999, 1))),
        durationSeconds: Math.round(clampFiniteNonNeg(m.durationSeconds, 86400 * 7, 0)),
        notes: clampOptionalString(m.notes, 500),
        players: Array.isArray(m.players)
          ? m.players
              .filter((p) => Boolean(p && typeof p === 'object'))
              .slice(0, 12)
              .map((p) => ({
                name: (String(p.name || 'Giocatore').trim().slice(0, 60)) || 'Giocatore',
                deckId: clampOptionalString(p.deckId, 128),
                deckName: clampOptionalString(p.deckName, 150),
                finalLife: Number.isFinite(Number(p.finalLife))
                  ? Math.max(-9999, Math.min(99999, Math.round(Number(p.finalLife))))
                  : 0,
                eliminated: Boolean(p.eliminated),
              }))
          : [],
      }));
  }
  if (patch.priceSettings && typeof patch.priceSettings === 'object' && !Array.isArray(patch.priceSettings)) {
    const ps = patch.priceSettings;
    const validSource =
      ps.priceSource === 'cardmarket_live' || ps.priceSource === 'hybrid' || ps.priceSource === 'tcgplayer'
        ? ps.priceSource
        : DEFAULT_PRICE_SETTINGS.priceSource;
    const rawRate = Number(ps.usdToEurRate);
    out.priceSettings = {
      priceSource: validSource,
      usdToEurRate:
        Number.isFinite(rawRate) && rawRate > 0 && rawRate <= 100
          ? rawRate
          : DEFAULT_PRICE_SETTINGS.usdToEurRate,
      autoSyncEnabled:
        typeof ps.autoSyncEnabled === 'boolean'
          ? ps.autoSyncEnabled
          : DEFAULT_PRICE_SETTINGS.autoSyncEnabled,
      autoSyncOnLoad:
        typeof ps.autoSyncOnLoad === 'boolean'
          ? ps.autoSyncOnLoad
          : DEFAULT_PRICE_SETTINGS.autoSyncOnLoad,
      lastSyncedAt: clampOptionalFiniteNonNeg(ps.lastSyncedAt, MAX_EPOCH_MS),
      currency: 'EUR',
    };
  }
  if (patch.telemetryConsent !== undefined) out.telemetryConsent = Boolean(patch.telemetryConsent);
  if (patch.telemetryConsentUpdatedAt !== undefined) {
    out.telemetryConsentUpdatedAt = clampFiniteNonNeg(patch.telemetryConsentUpdatedAt, MAX_EPOCH_MS, Date.now());
  }
  if (patch.migratedFromV1 !== undefined) out.migratedFromV1 = Boolean(patch.migratedFromV1);
  if (patch.updatedAt !== undefined) {
    out.updatedAt = clampFiniteNonNeg(patch.updatedAt, MAX_EPOCH_MS, Date.now());
  }
  // Enforce safe <720 KiB Firestore binary wire-size budget on meta/profile (well under 1 MiB ceiling)
  const MAX_PROFILE_WIRE_BYTES = 720 * 1024;
  if (estimateFirestoreWireBytes(out, 0) > MAX_PROFILE_WIRE_BYTES) {
    if (Array.isArray(out.matchHistory) && out.matchHistory.length > 0) {
      // matchHistory is newest-first: prune oldest entries from the tail until wire size fits
      const trimmed = [...out.matchHistory];
      while (trimmed.length > 0 && estimateFirestoreWireBytes({ ...out, matchHistory: trimmed }, 0) > MAX_PROFILE_WIRE_BYTES) {
        trimmed.pop();
      }
      out.matchHistory = trimmed;
    }
    if (Array.isArray(out.valueHistory) && out.valueHistory.length > 1 && estimateFirestoreWireBytes(out, 0) > MAX_PROFILE_WIRE_BYTES) {
      // valueHistory is oldest-first: prune oldest entries from the head
      const trimmed = [...out.valueHistory];
      while (trimmed.length > 1 && estimateFirestoreWireBytes({ ...out, valueHistory: trimmed }, 0) > MAX_PROFILE_WIRE_BYTES) {
        trimmed.shift();
      }
      out.valueHistory = trimmed;
    }
  }
  return out;
}

/** Ensures a Firestore document ID cannot traverse paths or violate Firestore reserved patterns */
export function sanitizeFirestoreDocId(raw: unknown, prefix: string): string {
  const s = typeof raw === 'string' ? raw.trim() : '';
  if (
    !s ||
    s.length > 128 ||
    s.includes('/') ||
    s === '.' ||
    s === '..' ||
    /^__.*__$/.test(s)
  ) {
    return generateId(prefix);
  }
  return s;
}

/** Slim down stored version snapshot cards while preserving essential analytics/legality fields */
function compactDeckCardForVersion(c: DeckCard, dropLegalities = false): DeckCard {
  return {
    id: sanitizeFirestoreDocId(c.id, 'dc'),
    scryfallId: clampOptionalString(c.scryfallId, 64),
    name: (typeof c.name === 'string' ? c.name.trim() : '').slice(0, 200) || 'Carta',
    printedName: clampOptionalString(c.printedName, 200),
    setCode: clampOptionalString(c.setCode, 20)?.toUpperCase(),
    collectorNumber: clampOptionalString(c.collectorNumber, 30),
    rarity: clampOptionalString(c.rarity, 30),
    typeLine: clampOptionalString(c.typeLine, 200),
    manaCost: clampOptionalString(c.manaCost, 80),
    cmc: clampOptionalFiniteNonNeg(c.cmc, MAX_CMC),
    colors: clampStringList(c.colors, 10, 10),
    colorIdentity: clampStringList(c.colorIdentity, 10, 10),
    oracleText: typeof c.oracleText === 'string' ? c.oracleText.slice(0, dropLegalities ? 240 : 4000) : undefined,
    image: clampScryfallUrl(c.image, 600),
    imageBack: clampScryfallUrl(c.imageBack, 600),
    priceEur: clampOptionalFiniteNonNeg(c.priceEur, MAX_PRICE_EUR),
    priceUsd: clampOptionalFiniteNonNeg(c.priceUsd, MAX_PRICE_EUR),
    edhrecRank: clampOptionalFiniteNonNeg(c.edhrecRank, 10_000_000),
    reserved: typeof c.reserved === 'boolean' ? c.reserved : undefined,
    producedMana: clampStringList(c.producedMana, 10, 10),
    layout: clampOptionalString(c.layout, 40),
    legalities: dropLegalities ? undefined : clampLegalitiesMap(c.legalities),
    qty: Math.max(1, Math.min(999, Math.round(Number(c.qty) || 1))),
    foil: typeof c.foil === 'boolean' ? c.foil : undefined,
    isCommander: typeof c.isCommander === 'boolean' ? c.isCommander : undefined,
    customGroup: clampOptionalString(c.customGroup, 60),
    customGroups: clampStringList(c.customGroups, 20, 60),
  };
}

/**
 * Estimates the Firestore binary Protobuf document wire size (in bytes) rather than raw JSON length.
 * Accounts for document name overhead (~128B), per-field key UTF-8 bytes + 1 byte, value bytes,
 * and ~16B structural framing per map/array entry (matching Firestore's documented size calculation).
 */
export function estimateFirestoreWireBytes(value: unknown, depth = 0): number {
  if (depth > 20) return 32;
  if (value === null || value === undefined) return 1;
  const t = typeof value;
  if (t === 'boolean') return 1;
  if (t === 'number') return 8;
  if (t === 'string') return utf8Encoder.encode(value as string).byteLength + 1;
  if (value instanceof Date) return 8;
  if (Array.isArray(value)) {
    let bytes = 8;
    for (let i = 0; i < value.length; i++) {
      bytes += 4 + estimateFirestoreWireBytes(value[i], depth + 1);
    }
    return bytes;
  }
  if (t === 'object') {
    let bytes = depth === 0 ? 160 : 16;
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (v === undefined) continue;
      bytes += utf8Encoder.encode(k).byteLength + 1 + 4 + estimateFirestoreWireBytes(v, depth + 1);
    }
    return bytes;
  }
  return 16;
}

function measureDeckWireBytes(obj: unknown): number {
  try {
    return estimateFirestoreWireBytes(obj, 0);
  } catch {
    return 0;
  }
}

export function compactDeckForStorage(deck: DeckRecord): DeckRecord {
  // 720 KiB estimated Firestore binary wire ceiling leaves ~300 KiB safety headroom below 1 MiB (1,048,576 B)
  const MAX_DOC_BYTES = 720 * 1024;
  const rawVersions = Array.isArray(deck.versions) ? deck.versions : [];
  const compactVersionsWith = (dropLegalities: boolean) =>
    rawVersions.slice(0, 20).map((v) => ({
      ...v,
      commander: v.commander ? compactDeckCardForVersion(v.commander, dropLegalities) : null,
      partnerCommander: v.partnerCommander ? compactDeckCardForVersion(v.partnerCommander, dropLegalities) : null,
      mainboard: Array.isArray(v.mainboard) ? v.mainboard.map((c) => compactDeckCardForVersion(c, dropLegalities)) : [],
      sideboard: Array.isArray(v.sideboard) ? v.sideboard.map((c) => compactDeckCardForVersion(c, dropLegalities)) : [],
      maybeboard: Array.isArray(v.maybeboard) ? v.maybeboard.map((c) => compactDeckCardForVersion(c, dropLegalities)) : [],
    }));

  let candidate: DeckRecord = { ...deck, versions: compactVersionsWith(false) };
  if (candidate.versions && candidate.versions.length > 0 && measureDeckWireBytes(candidate) > MAX_DOC_BYTES) {
    // First try stripping heavy legalities/long oracleText from historical snapshots before pruning versions
    candidate = { ...deck, versions: compactVersionsWith(true) };
  }
  while (candidate.versions && candidate.versions.length > 0) {
    if (measureDeckWireBytes(candidate) <= MAX_DOC_BYTES) break;
    candidate = { ...candidate, versions: candidate.versions.slice(0, -1) };
  }

  // If the base deck itself (even with 0 versions, e.g. 500 main + 300 maybeboard cards with full legalities/oracle)
  // exceeds Firestore's 1 MiB ceiling, progressively strip reconstructible metadata so writes never fail.
  if (measureDeckWireBytes(candidate) > MAX_DOC_BYTES) {
    const stripLegalities = (c: DeckCard): DeckCard => {
      const { legalities: _leg, ...rest } = c;
      return rest;
    };
    const slimCard = (c: DeckCard, maxOracle: number): DeckCard => {
      const { legalities: _leg, cardmarketUrl: _cm, edhrecUrl: _edh, setName: _sn, ...rest } = c;
      return {
        ...rest,
        oracleText: typeof rest.oracleText === 'string' ? rest.oracleText.slice(0, maxOracle) : undefined,
      };
    };

    // Pass 1: drop legalities from maybeboard & sideboard
    candidate = {
      ...candidate,
      maybeboard: candidate.maybeboard.map(stripLegalities),
      sideboard: candidate.sideboard.map(stripLegalities),
    };
    if (measureDeckWireBytes(candidate) > MAX_DOC_BYTES) {
      // Pass 2: slim maybeboard & sideboard cards (truncate oracleText)
      candidate = {
        ...candidate,
        maybeboard: candidate.maybeboard.map((c) => slimCard(c, 160)),
        sideboard: candidate.sideboard.map((c) => slimCard(c, 240)),
      };
    }
    if (measureDeckWireBytes(candidate) > MAX_DOC_BYTES) {
      // Pass 3: drop legalities from mainboard (still reconstructible via Scryfall price sync)
      candidate = {
        ...candidate,
        mainboard: candidate.mainboard.map(stripLegalities),
      };
    }
    if (measureDeckWireBytes(candidate) > MAX_DOC_BYTES) {
      // Pass 4: truncate long oracleText across mainboard/maybeboard/sideboard
      candidate = {
        ...candidate,
        mainboard: candidate.mainboard.map((c) => slimCard(c, 240)),
        sideboard: candidate.sideboard.map((c) => slimCard(c, 120)),
        maybeboard: candidate.maybeboard.map((c) => slimCard(c, 0)),
      };
    }
    if (measureDeckWireBytes(candidate) > MAX_DOC_BYTES) {
      // Pass 5: extreme fallback — drop oracleText on list entries to guarantee < 720 KiB wire size
      const minimalCard = (c: DeckCard): DeckCard => ({
        id: c.id,
        scryfallId: c.scryfallId,
        name: c.name,
        setCode: c.setCode,
        collectorNumber: c.collectorNumber,
        typeLine: c.typeLine,
        manaCost: c.manaCost,
        cmc: c.cmc,
        colors: c.colors,
        colorIdentity: c.colorIdentity,
        image: c.image,
        priceEur: c.priceEur,
        qty: c.qty,
        foil: c.foil,
        isCommander: c.isCommander,
        customGroup: c.customGroup,
        customGroups: c.customGroups,
      });
      candidate = {
        ...candidate,
        mainboard: candidate.mainboard.map(minimalCard),
        sideboard: candidate.sideboard.map(minimalCard),
        maybeboard: candidate.maybeboard.map(minimalCard),
      };
    }
    if (measureDeckWireBytes(candidate) > MAX_DOC_BYTES) {
      // Pass 6: ultra-slim fallback — drop image URLs & secondary arrays on maybeboard/sideboard so writes NEVER fail 1 MiB
      const ultraSlimCard = (c: DeckCard): DeckCard => ({
        id: c.id,
        scryfallId: c.scryfallId,
        name: c.name,
        setCode: c.setCode,
        cmc: c.cmc,
        qty: c.qty,
        foil: c.foil,
      });
      candidate = {
        ...candidate,
        maybeboard: candidate.maybeboard.map(ultraSlimCard),
        sideboard: candidate.sideboard.map(ultraSlimCard),
      };
      if (measureDeckWireBytes(candidate) > MAX_DOC_BYTES) {
        // Pass 7: extreme mainboard fallback (e.g. 500-card mainboard with heavy customGroups/URLs)
        candidate = {
          ...candidate,
          mainboard: candidate.mainboard.map(ultraSlimCard),
        };
      }
    }
  }
  return candidate;
}

/** Remove private fields (version history, maybeboard, personal notes, folderId) and pick only allowlisted keys before publishing */
export function sanitizeDeckForPublicShare(deck: DeckRecord): DeckRecord {
  const stripCardPrivate = (c: DeckCard): DeckCard => {
    const sanitized = sanitizeDeckCardEntry(c);
    const { notes: _notes, ...rest } = sanitized;
    return rest;
  };
  const safeCover = clampScryfallUrl(deck.coverImage, 600);
  const safeFormat = normalizeV1Format(typeof deck.format === 'string' ? deck.format : 'Commander');
  let candidate: DeckRecord = {
    id: sanitizeFirestoreDocId(deck.id, 'deck'),
    name: (typeof deck.name === 'string' ? deck.name.trim() : '').slice(0, 150) || 'Mazzo',
    format: safeFormat,
    description: typeof deck.description === 'string' ? deck.description.slice(0, 4000) : '',
    coverImage: safeCover,
    colorIdentity: clampStringList(deck.colorIdentity, 10, 10),
    commander: deck.commander ? { ...stripCardPrivate(deck.commander), qty: 1, isCommander: true } : null,
    partnerCommander: deck.partnerCommander
      ? { ...stripCardPrivate(deck.partnerCommander), qty: 1, isCommander: true }
      : null,
    mainboard: Array.isArray(deck.mainboard) ? deck.mainboard.filter((c) => Boolean(c && typeof c === 'object')).slice(0, 300).map(stripCardPrivate) : [],
    sideboard: Array.isArray(deck.sideboard) ? deck.sideboard.filter((c) => Boolean(c && typeof c === 'object')).slice(0, 100).map(stripCardPrivate) : [],
    maybeboard: [],
    customGroups: Array.isArray(deck.customGroups)
      ? deck.customGroups
          .filter((g) => Boolean(g && typeof g === 'object'))
          .slice(0, 50)
          .map((g) => ({
            id: sanitizeFirestoreDocId(g.id, 'cg'),
            name: (typeof g.name === 'string' ? g.name.trim() : 'Gruppo').slice(0, 60) || 'Gruppo',
            color: resolveColorHex(typeof g.color === 'string' ? g.color : '#818cf8'),
          }))
      : [],
    versions: [],
    isPublic: Boolean(deck.isPublic),
    shareId: clampOptionalString(deck.shareId, 64),
    createdAt: clampFiniteNonNeg(deck.createdAt, MAX_EPOCH_MS, Date.now()),
    updatedAt: clampFiniteNonNeg(deck.updatedAt, MAX_EPOCH_MS, Date.now()),
  };

  // Enforce safe <780 KiB budget (well under Firestore 1 MiB limit after Protobuf overhead) on large shared decks
  const MAX_SHARED_DECK_BYTES = 780 * 1024;
  if (estimateFirestorePayloadBytes(candidate) > MAX_SHARED_DECK_BYTES) {
    const stripLegalities = (c: DeckCard): DeckCard => {
      const { legalities: _l, ...rest } = c;
      return rest;
    };
    candidate = {
      ...candidate,
      mainboard: candidate.mainboard.map(stripLegalities),
      sideboard: candidate.sideboard.map(stripLegalities),
    };
  }
  if (estimateFirestorePayloadBytes(candidate) > MAX_SHARED_DECK_BYTES) {
    const trimHeavy = (c: DeckCard): DeckCard => {
      const { oracleText: _o, cardmarketUrl: _cm, edhrecUrl: _ed, imageBack: _ib, ...rest } = c;
      return rest;
    };
    candidate = {
      ...candidate,
      mainboard: candidate.mainboard.map(trimHeavy),
      sideboard: candidate.sideboard.map(trimHeavy),
    };
  }
  if (estimateFirestorePayloadBytes(candidate) > MAX_SHARED_DECK_BYTES) {
    const ultraSlim = (c: DeckCard): DeckCard => {
      const { customGroups: _cg, customGroup: _g, image: _im, ...rest } = c;
      return rest;
    };
    candidate = {
      ...candidate,
      mainboard: candidate.mainboard.map(ultraSlim),
      sideboard: candidate.sideboard.map(ultraSlim),
    };
  }
  return candidate;
}

export interface VaultSnapshotMeta {
  fromCache: boolean;
  hasPendingWrites: boolean;
  exists?: boolean;
}

export type VaultStreamKey = 'meta' | 'cards' | 'wishlist' | 'decks';

export interface VaultSubscriptionCallbacks {
  onMeta: (meta: UserProfileMeta, info?: VaultSnapshotMeta) => void;
  onCards: (cards: CardRecord[], info?: VaultSnapshotMeta) => void;
  onWishlist: (items: WishlistRecord[], info?: VaultSnapshotMeta) => void;
  onDecks: (decks: DeckRecord[], info?: VaultSnapshotMeta) => void;
  onStreamMeta?: (stream: VaultStreamKey, info: VaultSnapshotMeta) => void;
  onError: (err: Error, stream?: VaultStreamKey) => void;
}

export function translateFirestoreSyncError(err: unknown): string {
  const code = (err as { code?: string })?.code || '';
  const msg = (err as Error)?.message || '';
  if (code === 'permission-denied' || msg.includes('PERMISSION_DENIED') || msg.includes('Missing or insufficient permissions')) {
    return 'Permessi Firestore negati: verifica di aver effettuato l’accesso con l’account corretto o aggiorna le regole Firestore.';
  }
  if (code === 'unauthenticated') {
    return 'Sessione scaduta: esci e accedi nuovamente per sincronizzare con il Cloud.';
  }
  if (code === 'unavailable' || msg.includes('offline') || msg.includes('Failed to get document')) {
    return 'Server Firebase non raggiungibile: controlla la connessione internet e riprova.';
  }
  if (code === 'resource-exhausted') {
    return 'Quota Firestore temporaneamente esaurita. Riprova tra qualche minuto.';
  }
  return msg || 'Errore sincronizzazione Firestore.';
}

function parseProfileMetaDoc(
  data: Partial<UserProfileMeta>,
  displayName: string,
  email: string
): UserProfileMeta {
  const safeAlbums = data.albums?.length ? sanitizeParentLinks(data.albums) : DEFAULT_ALBUMS;
  const safeFolders = Array.isArray(data.deckFolders) ? sanitizeParentLinks(data.deckFolders) : [];
  return {
    ...DEFAULT_PROFILE_META(displayName, email),
    ...data,
    albums: safeAlbums,
    wishlists: data.wishlists?.length ? data.wishlists : DEFAULT_WISHLISTS,
    deckFolders: safeFolders,
    valueHistory: Array.isArray(data.valueHistory) ? data.valueHistory : [],
    matchHistory: Array.isArray(data.matchHistory) ? data.matchHistory : [],
    priceSettings: {
      ...DEFAULT_PRICE_SETTINGS,
      ...(data.priceSettings || {}),
    },
  };
}

function parseCardDoc(id: string, raw: CardRecord): CardRecord {
  const { layout: rawLayout, ...restRaw } = raw;
  const safeLayout = clampOptionalString(rawLayout, 40);
  return {
    ...restRaw,
    id,
    ...(safeLayout ? { layout: safeLayout } : {}),
    qty: Math.max(1, Math.min(9999, Math.round(Number(raw.qty) || 1))),
    cmc: Number.isFinite(Number(raw.cmc)) ? Math.max(0, Math.min(MAX_CMC, Number(raw.cmc))) : 0,
    priceEur: Number.isFinite(Number(raw.priceEur)) ? Math.max(0, Number(raw.priceEur)) : 0,
    initialPrice: parseFiniteNonNeg(raw.initialPrice),
    previousPriceEur: parseFiniteNonNeg(raw.previousPriceEur),
    pricesSnapshot: sanitizePricesSnapshot(raw.pricesSnapshot),
    image: clampScryfallUrl(raw.image, 600),
    imageBack: clampScryfallUrl(raw.imageBack, 600),
    cardmarketUrl: clampCardmarketUrl(raw.cardmarketUrl, 600),
    edhrecUrl: clampEdhrecUrl(raw.edhrecUrl, 600),
  };
}

function parseWishlistDoc(id: string, raw: WishlistRecord): WishlistRecord {
  return {
    ...raw,
    id,
    qty: Math.max(1, Math.min(9999, Math.round(Number(raw.qty) || 1))),
    priceEur: Number.isFinite(Number(raw.priceEur)) ? Math.max(0, Number(raw.priceEur)) : 0,
    initialPrice: parseFiniteNonNeg(raw.initialPrice),
    targetPriceEur: (() => {
      const t = parseFiniteNonNeg(raw.targetPriceEur);
      return t !== undefined && t > 0 ? t : undefined;
    })(),
    pricesSnapshot: sanitizePricesSnapshot(raw.pricesSnapshot),
    image: clampScryfallUrl(raw.image, 600),
    imageBack: clampScryfallUrl(raw.imageBack, 600),
    cardmarketUrl: clampCardmarketUrl(raw.cardmarketUrl, 600),
    edhrecUrl: clampEdhrecUrl(raw.edhrecUrl, 600),
  };
}

function parseDeckDoc(id: string, raw: DeckRecord, emptyMap: Map<string, string>): DeckRecord {
  return {
    ...raw,
    id,
    coverImage: clampScryfallUrl(raw.coverImage, 600),
    commander: raw.commander && typeof raw.commander === 'object' ? { ...normalizeV1DeckCard(raw.commander, emptyMap), isCommander: true } : null,
    partnerCommander: raw.partnerCommander && typeof raw.partnerCommander === 'object' ? { ...normalizeV1DeckCard(raw.partnerCommander, emptyMap), isCommander: true } : null,
    mainboard: Array.isArray(raw.mainboard) ? raw.mainboard.filter((c) => Boolean(c && typeof c === 'object')).map((c) => normalizeV1DeckCard(c, emptyMap)) : [],
    sideboard: Array.isArray(raw.sideboard) ? raw.sideboard.filter((c) => Boolean(c && typeof c === 'object')).map((c) => normalizeV1DeckCard(c, emptyMap)) : [],
    maybeboard: Array.isArray(raw.maybeboard) ? raw.maybeboard.filter((c) => Boolean(c && typeof c === 'object')).map((c) => normalizeV1DeckCard(c, emptyMap)) : [],
    customGroups: Array.isArray(raw.customGroups) ? raw.customGroups : [],
    versions: Array.isArray(raw.versions)
      ? raw.versions
          .filter((v) => Boolean(v && typeof v === 'object'))
          .map((v) => ({
            ...v,
            commander: v.commander ? compactDeckCardForVersion(v.commander, false) : null,
            partnerCommander: v.partnerCommander ? compactDeckCardForVersion(v.partnerCommander, false) : null,
            mainboard: Array.isArray(v.mainboard) ? v.mainboard.map((c) => compactDeckCardForVersion(c, false)) : [],
            sideboard: Array.isArray(v.sideboard) ? v.sideboard.map((c) => compactDeckCardForVersion(c, false)) : [],
            maybeboard: Array.isArray(v.maybeboard) ? v.maybeboard.map((c) => compactDeckCardForVersion(c, false)) : [],
          }))
      : [],
  };
}

export function subscribeUserVault(
  uid: string,
  displayName: string,
  email: string,
  cb: VaultSubscriptionCallbacks
): Unsubscribe {
  const unsubs: Unsubscribe[] = [];
  let cancelled = false;
  const metaOptions = { includeMetadataChanges: true };

  const metaRef = doc(db, 'users', uid, 'meta', 'profile');
  let metaHasExisted = false;
  let initialProfileCreated = false;
  unsubs.push(
    onSnapshot(
      metaRef,
      metaOptions,
      async (snap) => {
        if (cancelled) return;
        const info: VaultSnapshotMeta = {
          fromCache: Boolean(snap.metadata?.fromCache),
          hasPendingWrites: Boolean(snap.metadata?.hasPendingWrites),
          exists: snap.exists(),
        };
        if (snap.exists()) {
          metaHasExisted = true;
          const data = snap.data() as Partial<UserProfileMeta>;
          const preferredName =
            (auth.currentUser?.uid === uid && auth.currentUser.displayName?.trim()) || displayName;
          cb.onMeta(parseProfileMetaDoc(data, preferredName, email), info);
        } else {
          // Never overwrite existing store meta with defaults when the missing snapshot came from cold/offline cache
          if (info.fromCache) {
            cb.onStreamMeta?.('meta', info);
            return;
          }
          const preferredName =
            (auth.currentUser?.uid === uid && auth.currentUser.displayName?.trim()) || displayName;
          const initial = DEFAULT_PROFILE_META(preferredName, email);
          cb.onMeta(initial, info);
          // Never overwrite remote profile from an empty offline cache AND NEVER resurrect a profile
          // that previously existed in this session (e.g. deleted from another tab during GDPR Art. 17 erasure)
          if (!cancelled && !metaHasExisted && !initialProfileCreated) {
            initialProfileCreated = true;
            try {
              const fetchDoc = typeof getDocFromServer === 'function' ? getDocFromServer : getDoc;
              const serverSnap = await fetchDoc(metaRef);
              if (cancelled) return;
              const liveName =
                (auth.currentUser?.uid === uid && auth.currentUser.displayName?.trim()) ||
                preferredName;
              const freshInitial = DEFAULT_PROFILE_META(liveName, email);
              if (!serverSnap.exists()) {
                await setDoc(metaRef, stripUndefined(sanitizeProfileMetaPatch(freshInitial)), {
                  merge: true,
                });
              } else {
                // If registration concurrently patched displayName/nicknameConfirmed, only backfill missing defaults
                const existing = serverSnap.data() as Partial<UserProfileMeta>;
                const backfill: Partial<UserProfileMeta> = {};
                if (!Array.isArray(existing.albums) || existing.albums.length === 0) {
                  backfill.albums = freshInitial.albums;
                }
                if (!Array.isArray(existing.wishlists) || existing.wishlists.length === 0) {
                  backfill.wishlists = freshInitial.wishlists;
                }
                if (!Array.isArray(existing.deckFolders)) {
                  backfill.deckFolders = freshInitial.deckFolders;
                }
                if (!Array.isArray(existing.valueHistory)) {
                  backfill.valueHistory = freshInitial.valueHistory;
                }
                if (!existing.priceSettings) {
                  backfill.priceSettings = freshInitial.priceSettings;
                }
                if (existing.telemetryConsent === undefined) {
                  backfill.telemetryConsent = freshInitial.telemetryConsent;
                }
                if (!existing.email && freshInitial.email) {
                  backfill.email = freshInitial.email;
                }
                if (!existing.displayName && !existing.nicknameConfirmed) {
                  backfill.displayName = freshInitial.displayName;
                }
                if (Object.keys(backfill).length > 0) {
                  backfill.updatedAt = Date.now();
                  await setDoc(metaRef, stripUndefined(sanitizeProfileMetaPatch(backfill)), {
                    merge: true,
                  });
                }
              }
            } catch (e) {
              initialProfileCreated = false;
              if (!cancelled) cb.onError(e as Error, 'meta');
            }
          }
        }
      },
      (err) => {
        if (!cancelled) cb.onError(err, 'meta');
      }
    )
  );

  const cardsRef = collection(db, 'users', uid, 'cards');
  const cardsById = new Map<string, CardRecord>();
  let cardsInitialized = false;
  let cardsHadPendingWrites = false;
  unsubs.push(
    onSnapshot(
      cardsRef,
      metaOptions,
      (snap) => {
        if (cancelled) return;
        const info: VaultSnapshotMeta = {
          fromCache: Boolean(snap.metadata?.fromCache),
          hasPendingWrites: Boolean(snap.metadata?.hasPendingWrites),
        };
        const wasPending = cardsHadPendingWrites;
        cardsHadPendingWrites = info.hasPendingWrites;
        const changes = typeof snap.docChanges === 'function' ? snap.docChanges() : null;
        if (cardsInitialized && changes !== null && changes.length === 0 && !wasPending) {
          // Steady-state metadata-only transition (no pending writes transitioned out): avoid full re-parse.
          // When transitioning out of hasPendingWrites (true -> false), ALWAYS re-emit full collection so
          // any previously deferred/pending snapshot can never leave Zustand empty or stale!
          cb.onStreamMeta?.('cards', info);
          return;
        }
        if (cardsInitialized && changes !== null) {
          for (const ch of changes) {
            if (ch.type === 'removed') {
              cardsById.delete(ch.doc.id);
            } else {
              cardsById.set(ch.doc.id, parseCardDoc(ch.doc.id, ch.doc.data() as CardRecord));
            }
          }
        } else {
          cardsById.clear();
          snap.forEach((d) => {
            cardsById.set(d.id, parseCardDoc(d.id, d.data() as CardRecord));
          });
          cardsInitialized = true;
        }
        cb.onCards(Array.from(cardsById.values()), info);
      },
      (err) => {
        if (!cancelled) cb.onError(err, 'cards');
      }
    )
  );

  const wishRef = collection(db, 'users', uid, 'wishlist');
  const wishById = new Map<string, WishlistRecord>();
  let wishInitialized = false;
  let wishHadPendingWrites = false;
  unsubs.push(
    onSnapshot(
      wishRef,
      metaOptions,
      (snap) => {
        if (cancelled) return;
        const info: VaultSnapshotMeta = {
          fromCache: Boolean(snap.metadata?.fromCache),
          hasPendingWrites: Boolean(snap.metadata?.hasPendingWrites),
        };
        const wasPending = wishHadPendingWrites;
        wishHadPendingWrites = info.hasPendingWrites;
        const changes = typeof snap.docChanges === 'function' ? snap.docChanges() : null;
        if (wishInitialized && changes !== null && changes.length === 0 && !wasPending) {
          cb.onStreamMeta?.('wishlist', info);
          return;
        }
        if (wishInitialized && changes !== null) {
          for (const ch of changes) {
            if (ch.type === 'removed') {
              wishById.delete(ch.doc.id);
            } else {
              wishById.set(ch.doc.id, parseWishlistDoc(ch.doc.id, ch.doc.data() as WishlistRecord));
            }
          }
        } else {
          wishById.clear();
          snap.forEach((d) => {
            wishById.set(d.id, parseWishlistDoc(d.id, d.data() as WishlistRecord));
          });
          wishInitialized = true;
        }
        cb.onWishlist(Array.from(wishById.values()), info);
      },
      (err) => {
        if (!cancelled) cb.onError(err, 'wishlist');
      }
    )
  );

  const decksRef = collection(db, 'users', uid, 'decks');
  const decksById = new Map<string, DeckRecord>();
  let decksInitialized = false;
  let decksHadPendingWrites = false;
  unsubs.push(
    onSnapshot(
      decksRef,
      metaOptions,
      (snap) => {
        if (cancelled) return;
        const info: VaultSnapshotMeta = {
          fromCache: Boolean(snap.metadata?.fromCache),
          hasPendingWrites: Boolean(snap.metadata?.hasPendingWrites),
        };
        const wasPending = decksHadPendingWrites;
        decksHadPendingWrites = info.hasPendingWrites;
        const changes = typeof snap.docChanges === 'function' ? snap.docChanges() : null;
        if (decksInitialized && changes !== null && changes.length === 0 && !wasPending) {
          cb.onStreamMeta?.('decks', info);
          return;
        }
        const emptyMap = new Map<string, string>();
        if (decksInitialized && changes !== null) {
          for (const ch of changes) {
            if (ch.type === 'removed') {
              decksById.delete(ch.doc.id);
            } else {
              decksById.set(ch.doc.id, parseDeckDoc(ch.doc.id, ch.doc.data() as DeckRecord, emptyMap));
            }
          }
        } else {
          decksById.clear();
          snap.forEach((d) => {
            decksById.set(d.id, parseDeckDoc(d.id, d.data() as DeckRecord, emptyMap));
          });
          decksInitialized = true;
        }
        cb.onDecks(Array.from(decksById.values()), info);
      },
      (err) => {
        if (!cancelled) cb.onError(err, 'decks');
      }
    )
  );

  return () => {
    cancelled = true;
    for (const u of unsubs) u();
  };
}

/**
 * Fetches the authoritative vault state directly from Cloud Firestore servers (bypassing local IndexedDB cache).
 * Used for explicit sync verification and recovering from stalled mobile/desktop listeners.
 */
export async function fetchUserVaultFromServer(
  uid: string,
  displayName: string,
  email: string
): Promise<{
  meta: UserProfileMeta;
  metaExists: boolean;
  collection: CardRecord[];
  wishlist: WishlistRecord[];
  decks: DeckRecord[];
}> {
  const fetchDoc = typeof getDocFromServer === 'function' ? getDocFromServer : getDoc;
  const fetchDocs = typeof getDocsFromServer === 'function' ? getDocsFromServer : getDocs;

  const [metaSnap, cardsSnap, wishSnap, decksSnap] = await Promise.all([
    fetchDoc(doc(db, 'users', uid, 'meta', 'profile')),
    fetchDocs(collection(db, 'users', uid, 'cards')),
    fetchDocs(collection(db, 'users', uid, 'wishlist')),
    fetchDocs(collection(db, 'users', uid, 'decks')),
  ]);

  const metaExists = metaSnap.exists();
  const meta = metaExists
    ? parseProfileMetaDoc(metaSnap.data() as Partial<UserProfileMeta>, displayName, email)
    : DEFAULT_PROFILE_META(displayName, email);

  const cards: CardRecord[] = [];
  cardsSnap.forEach((d) => {
    cards.push(parseCardDoc(d.id, d.data() as CardRecord));
  });

  const wishlist: WishlistRecord[] = [];
  wishSnap.forEach((d) => {
    wishlist.push(parseWishlistDoc(d.id, d.data() as WishlistRecord));
  });

  const decks: DeckRecord[] = [];
  const emptyMap = new Map<string, string>();
  decksSnap.forEach((d) => {
    decks.push(parseDeckDoc(d.id, d.data() as DeckRecord, emptyMap));
  });

  return { meta, metaExists, collection: cards, wishlist, decks };
}

export async function saveProfileMeta(uid: string, meta: UserProfileMeta): Promise<void> {
  const ref = doc(db, 'users', uid, 'meta', 'profile');
  const safe = sanitizeProfileMetaPatch({ ...meta, updatedAt: Date.now() });
  await setDoc(ref, stripUndefined(safe), { merge: true });
}

export async function saveProfileMetaPatch(uid: string, patch: Partial<UserProfileMeta>): Promise<void> {
  const ref = doc(db, 'users', uid, 'meta', 'profile');
  const safe = sanitizeProfileMetaPatch({ ...patch, updatedAt: Date.now() });
  await setDoc(ref, stripUndefined(safe), { merge: true });
}

export async function upsertCard(
  uid: string,
  card: CardRecord,
  options?: { alreadySanitized?: boolean }
): Promise<void> {
  const safe = options?.alreadySanitized
    ? { ...card, updatedAt: card.updatedAt ?? Date.now() }
    : sanitizeCardForFirestore({ ...card, updatedAt: Date.now() });
  const ref = doc(db, 'users', uid, 'cards', safe.id);
  await setDoc(ref, stripUndefined(safe));
}

export async function upsertCardsBatch(
  uid: string,
  cards: CardRecord[],
  onProgress?: (done: number, total: number) => void,
  options?: { alreadySanitized?: boolean }
): Promise<void> {
  const now = Date.now();
  const skipSanitize = Boolean(options?.alreadySanitized);
  await commitSanitizedSubcollectionBatches(
    uid,
    'cards',
    cards,
    (c) => {
      const safe = skipSanitize
        ? { ...c, updatedAt: c.updatedAt ?? now }
        : sanitizeCardForFirestore({ ...c, updatedAt: now });
      return { id: safe.id, payload: stripUndefined(safe) };
    },
    FIRESTORE_MAX_CARD_BATCH_OPS,
    onProgress
  );
}

export async function deleteCardsBatch(uid: string, cardIds: string[]): Promise<void> {
  const CHUNK_SIZE = FIRESTORE_MAX_CARD_BATCH_OPS;
  for (let i = 0; i < cardIds.length; i += CHUNK_SIZE) {
    const slice = cardIds.slice(i, i + CHUNK_SIZE);
    const batch = writeBatch(db);
    for (const id of slice) {
      batch.delete(doc(db, 'users', uid, 'cards', id));
    }
    await batch.commit();
  }
}

export async function deleteWishlistBatch(uid: string, itemIds: string[]): Promise<void> {
  const CHUNK_SIZE = FIRESTORE_MAX_CARD_BATCH_OPS;
  for (let i = 0; i < itemIds.length; i += CHUNK_SIZE) {
    const slice = itemIds.slice(i, i + CHUNK_SIZE);
    const batch = writeBatch(db);
    for (const id of slice) {
      batch.delete(doc(db, 'users', uid, 'wishlist', id));
    }
    await batch.commit();
  }
}

export async function upsertWishlistItem(
  uid: string,
  item: WishlistRecord,
  options?: { alreadySanitized?: boolean }
): Promise<void> {
  const safe = options?.alreadySanitized ? item : sanitizeWishlistForFirestore(item);
  const ref = doc(db, 'users', uid, 'wishlist', safe.id);
  await setDoc(ref, stripUndefined(safe));
}

export async function upsertWishlistBatch(
  uid: string,
  items: WishlistRecord[],
  onProgress?: (done: number, total: number) => void,
  options?: { alreadySanitized?: boolean }
): Promise<void> {
  const skipSanitize = Boolean(options?.alreadySanitized);
  await commitSanitizedSubcollectionBatches(
    uid,
    'wishlist',
    items,
    (it) => {
      const safe = skipSanitize ? it : sanitizeWishlistForFirestore(it);
      return { id: safe.id, payload: stripUndefined(safe) };
    },
    FIRESTORE_MAX_CARD_BATCH_OPS,
    onProgress
  );
}

export async function deleteWishlistItem(uid: string, itemId: string): Promise<void> {
  await deleteDoc(doc(db, 'users', uid, 'wishlist', itemId));
}

export async function upsertDeck(
  uid: string,
  deck: DeckRecord,
  options?: { alreadySanitized?: boolean }
): Promise<void> {
  const safe = options?.alreadySanitized
    ? { ...deck, updatedAt: deck.updatedAt ?? Date.now() }
    : sanitizeDeckForFirestore({ ...deck, updatedAt: Date.now() });
  const ref = doc(db, 'users', uid, 'decks', safe.id);
  await setDoc(ref, stripUndefined(safe));
}

export async function upsertDecksBatch(
  uid: string,
  decks: DeckRecord[],
  onProgress?: (done: number, total: number) => void,
  options?: { alreadySanitized?: boolean }
): Promise<void> {
  // Decks can be up to 850 KB each: enforce both op-count and byte-size batch ceilings safely under Firestore's 10 MiB limit
  const now = Date.now();
  const skipSanitize = Boolean(options?.alreadySanitized);
  await commitSanitizedSubcollectionBatches(
    uid,
    'decks',
    decks,
    (d) => {
      const safe = skipSanitize
        ? { ...d, updatedAt: d.updatedAt ?? now }
        : sanitizeDeckForFirestore({ ...d, updatedAt: now });
      return { id: safe.id, payload: stripUndefined(safe) };
    },
    FIRESTORE_MAX_DECK_BATCH_OPS,
    onProgress
  );
}

export async function deleteDeckDoc(uid: string, deckId: string): Promise<void> {
  await deleteDoc(doc(db, 'users', uid, 'decks', deckId));
}

export async function deletePublicDeckShareDoc(shareId: string, ignoreMissing = false): Promise<void> {
  if (!shareId) return;
  const ref = doc(db, 'public_decks', shareId);
  try {
    await deleteDoc(ref);
  } catch (err) {
    const code = (err as { code?: string })?.code || '';
    if (code === 'not-found') {
      return;
    }
    if (code === 'permission-denied') {
      try {
        const fetchDoc = typeof getDocFromServer === 'function' ? getDocFromServer : getDoc;
        const snap = await fetchDoc(ref);
        if (!snap.exists()) return;
      } catch (checkErr) {
        const checkCode = (checkErr as { code?: string })?.code || '';
        // Only swallow permission-denied/not-found when ignoreMissing is requested; NEVER swallow transient network errors!
        if (ignoreMissing && (checkCode === 'not-found' || checkCode === 'permission-denied')) {
          return;
        }
        throw checkErr;
      }
    }
    throw err;
  }
}

export interface AtomicVaultOpUnit {
  upsertCards?: CardRecord[];
  deleteCardIds?: string[];
  upsertWishlist?: WishlistRecord[];
  deleteWishlistIds?: string[];
}

export async function commitAtomicVaultOps(
  uid: string,
  ops: AtomicVaultOpUnit & {
    /** Optional atomic groups (e.g. each duplicate merge group kept together in the same Firestore batch) */
    opGroups?: AtomicVaultOpUnit[];
    alreadySanitized?: boolean;
  }
): Promise<void> {
  const now = Date.now();
  const MAX_BATCH_OPS = 450;
  const skipSanitize = Boolean(ops.alreadySanitized);

  if (Array.isArray(ops.opGroups) && ops.opGroups.length > 0) {
    let batch = writeBatch(db);
    let batchOps = 0;
    let batchBytes = 0;
    let committedBatches = 0;

    const tagPartialError = (err: unknown) => {
      if (committedBatches > 0 && err && typeof err === 'object') {
        (err as { partialCommit?: boolean }).partialCommit = true;
      }
      return err;
    };

    const flush = async () => {
      if (batchOps === 0) return;
      try {
        await batch.commit();
        committedBatches++;
      } catch (err) {
        throw tagPartialError(err);
      }
      batch = writeBatch(db);
      batchOps = 0;
      batchBytes = 0;
    };

    for (const group of ops.opGroups) {
      const upCards = (group.upsertCards || []).map((c) => {
        const safe = skipSanitize
          ? { ...c, updatedAt: c.updatedAt ?? now }
          : sanitizeCardForFirestore({ ...c, updatedAt: now });
        return { id: safe.id, payload: stripUndefined(safe) };
      });
      const delCards = group.deleteCardIds || [];
      const upWish = (group.upsertWishlist || []).map((w) => {
        const safe = skipSanitize ? w : sanitizeWishlistForFirestore(w);
        return { id: safe.id, payload: stripUndefined(safe) };
      });
      const delWish = group.deleteWishlistIds || [];
      const groupOpCount = upCards.length + delCards.length + upWish.length + delWish.length;
      if (groupOpCount === 0) continue;

      const groupBytes =
        upCards.reduce((sum, item) => sum + estimateFirestorePayloadBytes(item.payload), 0) +
        upWish.reduce((sum, item) => sum + estimateFirestorePayloadBytes(item.payload), 0) +
        (delCards.length + delWish.length) * 256;

      if (groupOpCount > MAX_BATCH_OPS || groupBytes > FIRESTORE_MAX_BATCH_BYTES) {
        // Extremely large single group (>450 ops): flush previous batch then write safely in chunks
        await flush();
        try {
          if (upCards.length) {
            await upsertCardsBatch(
              uid,
              group.upsertCards || [],
              (done) => {
                if (done > 0) committedBatches++;
              },
              { alreadySanitized: skipSanitize }
            );
            committedBatches++;
          }
          if (upWish.length) {
            await upsertWishlistBatch(
              uid,
              group.upsertWishlist || [],
              (done) => {
                if (done > 0) committedBatches++;
              },
              { alreadySanitized: skipSanitize }
            );
            committedBatches++;
          }
          if (delCards.length) {
            for (let i = 0; i < delCards.length; i += 400) {
              const b = writeBatch(db);
              for (const id of delCards.slice(i, i + 400)) {
                b.delete(doc(db, 'users', uid, 'cards', id));
              }
              await b.commit();
              committedBatches++;
            }
          }
          if (delWish.length) {
            for (let i = 0; i < delWish.length; i += 400) {
              const b = writeBatch(db);
              for (const id of delWish.slice(i, i + 400)) {
                b.delete(doc(db, 'users', uid, 'wishlist', id));
              }
              await b.commit();
              committedBatches++;
            }
          }
        } catch (err) {
          throw tagPartialError(err);
        }
        continue;
      }

      if (
        batchOps > 0 &&
        (batchOps + groupOpCount > MAX_BATCH_OPS || batchBytes + groupBytes > FIRESTORE_MAX_BATCH_BYTES)
      ) {
        await flush();
      }
      for (const item of upCards) {
        batch.set(doc(db, 'users', uid, 'cards', item.id), item.payload);
      }
      for (const id of delCards) {
        batch.delete(doc(db, 'users', uid, 'cards', id));
      }
      for (const item of upWish) {
        batch.set(doc(db, 'users', uid, 'wishlist', item.id), item.payload);
      }
      for (const id of delWish) {
        batch.delete(doc(db, 'users', uid, 'wishlist', id));
      }
      batchOps += groupOpCount;
      batchBytes += groupBytes;
    }

    await flush();
    return;
  }

  const upCards = ops.upsertCards || [];
  const delCards = ops.deleteCardIds || [];
  const upWish = ops.upsertWishlist || [];
  const delWish = ops.deleteWishlistIds || [];
  const totalOps = upCards.length + delCards.length + upWish.length + delWish.length;
  if (totalOps === 0) return;

  const preparedCards = upCards.map((c) => {
    const safe = skipSanitize
      ? { ...c, updatedAt: c.updatedAt ?? now }
      : sanitizeCardForFirestore({ ...c, updatedAt: now });
    return { id: safe.id, payload: stripUndefined(safe) };
  });
  const preparedWish = upWish.map((w) => {
    const safe = skipSanitize ? w : sanitizeWishlistForFirestore(w);
    return { id: safe.id, payload: stripUndefined(safe) };
  });
  const estimatedBytes =
    preparedCards.reduce((sum, x) => sum + estimateFirestorePayloadBytes(x.payload), 0) +
    preparedWish.reduce((sum, x) => sum + estimateFirestorePayloadBytes(x.payload), 0) +
    (delCards.length + delWish.length) * 256;

  if (totalOps <= MAX_BATCH_OPS && estimatedBytes <= FIRESTORE_MAX_BATCH_BYTES) {
    const batch = writeBatch(db);
    for (const item of preparedCards) {
      batch.set(doc(db, 'users', uid, 'cards', item.id), item.payload);
    }
    for (const id of delCards) {
      batch.delete(doc(db, 'users', uid, 'cards', id));
    }
    for (const item of preparedWish) {
      batch.set(doc(db, 'users', uid, 'wishlist', item.id), item.payload);
    }
    for (const id of delWish) {
      batch.delete(doc(db, 'users', uid, 'wishlist', id));
    }
    await batch.commit();
    return;
  }

  // Multi-batch flat fallback: tag `err.partialCommit = true` if any earlier batch already committed
  let committedAny = false;
  const tagPartialError = (err: unknown) => {
    if (committedAny && err && typeof err === 'object') {
      (err as { partialCommit?: boolean }).partialCommit = true;
    }
    return err;
  };
  try {
    if (upCards.length) {
      await upsertCardsBatch(
        uid,
        upCards,
        (done) => {
          if (done > 0) committedAny = true;
        },
        { alreadySanitized: skipSanitize }
      );
      committedAny = true;
    }
    if (upWish.length) {
      await upsertWishlistBatch(
        uid,
        upWish,
        (done) => {
          if (done > 0) committedAny = true;
        },
        { alreadySanitized: skipSanitize }
      );
      committedAny = true;
    }
    if (delCards.length) {
      const CHUNK = 400;
      for (let i = 0; i < delCards.length; i += CHUNK) {
        const batch = writeBatch(db);
        for (const id of delCards.slice(i, i + CHUNK)) {
          batch.delete(doc(db, 'users', uid, 'cards', id));
        }
        await batch.commit();
        committedAny = true;
      }
    }
    if (delWish.length) {
      const CHUNK = 400;
      for (let i = 0; i < delWish.length; i += CHUNK) {
        const batch = writeBatch(db);
        for (const id of delWish.slice(i, i + CHUNK)) {
          batch.delete(doc(db, 'users', uid, 'wishlist', id));
        }
        await batch.commit();
        committedAny = true;
      }
    }
  } catch (err) {
    throw tagPartialError(err);
  }
}

export async function clearUserSubcollection(
  uid: string,
  subcol: 'cards' | 'wishlist' | 'decks'
): Promise<void> {
  const fetchDocs = typeof getDocsFromServer === 'function' ? getDocsFromServer : getDocs;
  const colRef = collection(db, 'users', uid, subcol);
  // Paginate in 400-doc chunks so huge collections never load unbounded documents into memory
  const MAX_PASSES = 200;
  let finished = false;
  for (let pass = 0; pass < MAX_PASSES; pass++) {
    const snap = await fetchDocs(query(colRef, limit(400)));
    if (!snap.docs.length) {
      finished = true;
      break;
    }
    const batch = writeBatch(db);
    for (const d of snap.docs) {
      batch.delete(d.ref);
    }
    await batch.commit();
    if (snap.docs.length < 400) {
      finished = true;
      break;
    }
  }
  if (!finished) {
    const probe = await fetchDocs(query(colRef, limit(1)));
    if (probe.docs.length > 0) {
      throw new Error(
        `Eliminazione della raccolta "${subcol}" incompleta dopo ${MAX_PASSES} batch: riprova per completare la cancellazione.`
      );
    }
  }
}

export async function deleteObsoleteSubcollectionDocs(
  uid: string,
  subcol: 'cards' | 'wishlist' | 'decks',
  keepIds: Set<string>
): Promise<void> {
  const fetchDocs = typeof getDocsFromServer === 'function' ? getDocsFromServer : getDocs;
  const snap = await fetchDocs(collection(db, 'users', uid, subcol));
  const toDelete = snap.docs.map((d) => d.id).filter((id) => !keepIds.has(id));
  const CHUNK = 400;
  for (let i = 0; i < toDelete.length; i += CHUNK) {
    const batch = writeBatch(db);
    for (const id of toDelete.slice(i, i + CHUNK)) {
      batch.delete(doc(db, 'users', uid, subcol, id));
    }
    await batch.commit();
  }
}

export async function publishDeckShare(
  uid: string,
  ownerName: string,
  deck: DeckRecord
): Promise<string> {
  if ((deck.mainboard || []).length > 300) {
    throw new Error('Un mazzo pubblico può contenere al massimo 300 righe nel mainboard.');
  }
  if ((deck.sideboard || []).length > 100) {
    throw new Error('Un mazzo pubblico può contenere al massimo 100 righe nella sideboard.');
  }
  const candidateShareId = typeof deck.shareId === 'string' ? deck.shareId.trim() : '';
  const shareId = PUBLIC_SHARE_ID_RE.test(candidateShareId) ? candidateShareId : generateId('share');
  const now = Date.now();
  const updatedDeck: DeckRecord = sanitizeDeckForFirestore({
    ...deck,
    name: (deck.name || 'Mazzo').trim().slice(0, 150) || 'Mazzo',
    isPublic: true,
    shareId,
    updatedAt: now,
  });
  const payload = {
    shareId,
    ownerUid: uid,
    ownerName: (ownerName || 'Collezionista').slice(0, 100),
    deck: sanitizeDeckForPublicShare(updatedDeck),
    updatedAt: serverTimestamp(),
  };
  const batch = writeBatch(db);
  batch.set(doc(db, 'public_decks', shareId), stripUndefined(payload));
  batch.set(doc(db, 'users', uid, 'decks', updatedDeck.id), stripUndefined(updatedDeck));
  await batch.commit();
  return shareId;
}

/** Updates only the public snapshot document so private deck saves are never blocked by public-share rules */
export async function syncPublicDeckShareOnly(
  uid: string,
  ownerName: string,
  deck: DeckRecord
): Promise<void> {
  const cleanShareId = typeof deck.shareId === 'string' ? deck.shareId.trim() : '';
  if (!cleanShareId || !PUBLIC_SHARE_ID_RE.test(cleanShareId)) return;
  if ((deck.mainboard || []).length > 300) {
    throw new Error('Un mazzo pubblico può contenere al massimo 300 righe nel mainboard.');
  }
  if ((deck.sideboard || []).length > 100) {
    throw new Error('Un mazzo pubblico può contenere al massimo 100 righe nella sideboard.');
  }
  const payload = {
    shareId: cleanShareId,
    ownerUid: uid,
    ownerName: (ownerName || 'Collezionista').slice(0, 100),
    deck: sanitizeDeckForPublicShare({ ...deck, shareId: cleanShareId }),
    updatedAt: serverTimestamp(),
  };
  await setDoc(doc(db, 'public_decks', cleanShareId), stripUndefined(payload));
}

export async function unpublishDeckShare(uid: string, deck: DeckRecord): Promise<void> {
  const safeDeck = sanitizeDeckForFirestore({
    ...deck,
    isPublic: false,
    shareId: undefined,
    updatedAt: Date.now(),
  });
  if (deck.shareId) {
    // Atomic unpublish: delete public_decks/{shareId} + clear isPublic/shareId on private deck in one batch
    const batch = writeBatch(db);
    batch.delete(doc(db, 'public_decks', deck.shareId));
    batch.set(doc(db, 'users', uid, 'decks', safeDeck.id), stripUndefined(safeDeck));
    try {
      await batch.commit();
      return;
    } catch (err) {
      const code = (err as { code?: string })?.code || '';
      if (code === 'not-found' || code === 'permission-denied') {
        // Check if public_decks doc is already gone before falling back to private deck update
        await deletePublicDeckShareDoc(deck.shareId, false);
        await setDoc(doc(db, 'users', uid, 'decks', safeDeck.id), stripUndefined(safeDeck));
        return;
      }
      throw err;
    }
  }
  await setDoc(doc(db, 'users', uid, 'decks', safeDeck.id), stripUndefined(safeDeck));
}

export async function deleteDeckWithShare(uid: string, deckId: string, shareId?: string): Promise<void> {
  if (shareId) {
    const batch = writeBatch(db);
    batch.delete(doc(db, 'public_decks', shareId));
    batch.delete(doc(db, 'users', uid, 'decks', deckId));
    try {
      await batch.commit();
      return;
    } catch (err) {
      const code = (err as { code?: string })?.code || '';
      if (code === 'not-found' || code === 'permission-denied') {
        await deletePublicDeckShareDoc(shareId, false);
        await deleteDoc(doc(db, 'users', uid, 'decks', deckId));
        return;
      }
      throw err;
    }
  }
  await deleteDoc(doc(db, 'users', uid, 'decks', deckId));
}

export async function fetchPublicDeck(shareId: string): Promise<PublicDeckShare | null> {
  const cleanId = (shareId || '').trim();
  if (!PUBLIC_SHARE_ID_RE.test(cleanId)) return null;
  const snap = await getDoc(doc(db, 'public_decks', cleanId));
  if (!snap.exists()) return null;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const raw = snap.data() as Record<string, any>;
  if (!raw || typeof raw !== 'object' || !raw.deck || typeof raw.deck !== 'object') {
    return null;
  }
  const d = raw.deck;
  const emptyMap = new Map<string, string>();
  const stripNotesOnRead = (c: unknown): DeckCard => {
    const normalized = normalizeV1DeckCard(c, emptyMap);
    const { notes: _notes, ...rest } = normalized;
    return rest;
  };
  const mainboard = Array.isArray(d.mainboard)
    ? d.mainboard.slice(0, 300).filter((c: unknown) => Boolean(c && typeof c === 'object')).map(stripNotesOnRead)
    : [];
  const sideboard = Array.isArray(d.sideboard)
    ? d.sideboard.slice(0, 100).filter((c: unknown) => Boolean(c && typeof c === 'object')).map(stripNotesOnRead)
    : [];
  const commander = d.commander && typeof d.commander === 'object'
    ? { ...stripNotesOnRead(d.commander), qty: 1, isCommander: true }
    : null;
  const partnerCommander = d.partnerCommander && typeof d.partnerCommander === 'object'
    ? { ...stripNotesOnRead(d.partnerCommander), qty: 1, isCommander: true }
    : null;

  const rawUpdatedAt = raw.updatedAt;
  const parsedUpdatedAt =
    rawUpdatedAt && typeof rawUpdatedAt.toMillis === 'function'
      ? rawUpdatedAt.toMillis()
      : Number(rawUpdatedAt) || Date.now();

  return {
    shareId: String(raw.shareId || cleanId),
    ownerUid: String(raw.ownerUid || ''),
    ownerName: String(raw.ownerName || 'Collezionista').slice(0, 100),
    updatedAt: parsedUpdatedAt,
    deck: {
      id: sanitizeFirestoreDocId(d.id, 'deck'),
      name: String(d.name || 'Mazzo Condiviso').slice(0, 150),
      format: normalizeV1Format(d.format),
      description: typeof d.description === 'string' ? d.description.slice(0, 4000) : '',
      coverImage: clampScryfallUrl(d.coverImage, 600) || commander?.image || mainboard[0]?.image || undefined,
      colorIdentity: Array.isArray(d.colorIdentity)
        ? d.colorIdentity.filter((c: unknown): c is string => typeof c === 'string' && ['W', 'U', 'B', 'R', 'G'].includes(c))
        : undefined,
      commander,
      partnerCommander,
      mainboard,
      sideboard,
      maybeboard: [],
      customGroups: Array.isArray(d.customGroups)
        ? d.customGroups
            .slice(0, 50)
            .filter((g: unknown): g is Record<string, unknown> => Boolean(g && typeof g === 'object'))
            .map((g: Record<string, unknown>) => ({
              id: sanitizeFirestoreDocId(g.id, 'cg'),
              name: String(g.name || 'Gruppo').slice(0, 60),
              color: resolveColorHex(g.color ? String(g.color) : '#818cf8'),
            }))
        : [],
      versions: [],
      isPublic: true,
      shareId: String(raw.shareId || cleanId),
      createdAt: Number(d.createdAt) || Date.now(),
      updatedAt: Number(d.updatedAt) || Date.now(),
    },
  };
}

export function normalizeV1Format(raw?: unknown): DeckFormat {
  const map: Record<string, DeckFormat> = {
    commander: 'Commander',
    edh: 'Commander',
    standard: 'Standard',
    modern: 'Modern',
    pioneer: 'Pioneer',
    pauper: 'Pauper',
    legacy: 'Legacy',
    vintage: 'Vintage',
    brawl: 'Brawl',
    'historic brawl': 'Historic Brawl',
    historicbrawl: 'Historic Brawl',
    'duel commander': 'Duel Commander',
    duel: 'Duel Commander',
    'pauper commander': 'Pauper Commander',
    paupercommander: 'Pauper Commander',
    pdh: 'Pauper Commander',
    premodern: 'Premodern',
    oathbreaker: 'Oathbreaker',
    casual: 'Casual',
  };
  const key = typeof raw === 'string' ? raw.trim().toLowerCase() : 'commander';
  return Object.prototype.hasOwnProperty.call(map, key) ? map[key] : 'Commander';
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function normalizeV1DeckCard(raw: any, groupIdToName: Map<string, string>): DeckCard {
  const groupNames = new Set<string>();
  if (Array.isArray(raw?.customGroups)) {
    for (const g of raw.customGroups) {
      if (typeof g === 'string' && g.trim()) groupNames.add(g.trim().slice(0, 60));
    }
  }
  if (Array.isArray(raw?.customGroupIds)) {
    for (const gid of raw.customGroupIds) {
      if (typeof gid !== 'string' && typeof gid !== 'number') continue;
      const resolved = groupIdToName.get(String(gid));
      if (resolved) groupNames.add(resolved.slice(0, 60));
    }
  }
  if (typeof raw?.customGroupId === 'string' || typeof raw?.customGroupId === 'number') {
    const resolved = groupIdToName.get(String(raw.customGroupId));
    if (resolved) groupNames.add(resolved.slice(0, 60));
  }
  if (typeof raw?.customGroup === 'string' && raw.customGroup.trim()) {
    groupNames.add(raw.customGroup.trim().slice(0, 60));
  }
  const cgList = Array.from(groupNames).slice(0, 20);

  const rawName = typeof raw?.name === 'string' ? raw.name.trim().slice(0, 200) : '';
  const rawTypeLine =
    typeof raw?.typeLine === 'string'
      ? raw.typeLine.slice(0, 200)
      : typeof raw?.type === 'string'
      ? raw.type.slice(0, 200)
      : '';
  const rawManaCost =
    typeof raw?.manaCost === 'string'
      ? raw.manaCost.slice(0, 80)
      : typeof raw?.mana_cost === 'string'
      ? raw.mana_cost.slice(0, 80)
      : '';
  const rawOracle =
    typeof raw?.oracleText === 'string'
      ? raw.oracleText.slice(0, 4000)
      : typeof raw?.oracle_text === 'string'
      ? raw.oracle_text.slice(0, 4000)
      : '';
  const rawSetCode =
    typeof raw?.setCode === 'string'
      ? raw.setCode.trim().toUpperCase().slice(0, 20)
      : typeof raw?.set === 'string'
      ? raw.set.trim().toUpperCase().slice(0, 20)
      : undefined;

  return {
    id: sanitizeFirestoreDocId(raw?.id, 'dc'),
    scryfallId: clampOptionalString(raw?.scryfallId ?? raw?.scryfall_id, 64),
    name: rawName || 'Carta',
    printedName: clampOptionalString(raw?.printedName, 200),
    setCode: rawSetCode || undefined,
    setName: clampOptionalString(raw?.setName, 120),
    collectorNumber: clampOptionalString(raw?.collectorNumber, 30),
    rarity: clampOptionalString(raw?.rarity, 30),
    typeLine: rawTypeLine,
    manaCost: rawManaCost,
    cmc: Number.isFinite(Number(raw?.cmc)) ? Math.max(0, Math.min(MAX_CMC, Number(raw?.cmc))) : 0,
    colors: clampStringList(raw?.colors, 10, 10) || [],
    colorIdentity: clampStringList(raw?.colorIdentity ?? raw?.color_identity, 10, 10) || [],
    oracleText: rawOracle,
    power: clampOptionalString(raw?.power, 16),
    toughness: clampOptionalString(raw?.toughness, 16),
    image: clampScryfallUrl(raw?.image ?? raw?.imageUrl, 600),
    imageBack: clampScryfallUrl(raw?.imageBack ?? raw?.backImageUrl, 600),
    priceEur: Math.max(0, Math.min(MAX_PRICE_EUR, Number(raw?.priceEur ?? raw?.price ?? 0) || 0)),
    priceUsd: clampOptionalFiniteNonNeg(raw?.priceUsd, MAX_PRICE_EUR),
    edhrecRank: clampOptionalFiniteNonNeg(raw?.edhrecRank, 10_000_000),
    reserved: typeof raw?.reserved === 'boolean' ? raw.reserved : undefined,
    producedMana: clampStringList(raw?.producedMana ?? raw?.produced_mana, 10, 10),
    layout: clampOptionalString(raw?.layout, 40),
    qty: Math.max(1, Math.min(999, Math.round(Number(raw?.qty) || 1))),
    foil: Boolean(raw?.foil),
    isCommander: Boolean(raw?.isCommander),
    legalities: clampLegalitiesMap(raw?.legalities),
    cardmarketUrl: clampCardmarketUrl(raw?.cardmarketUrl, 600),
    edhrecUrl: clampEdhrecUrl(raw?.edhrecUrl, 600),
    customGroup: cgList[0],
    customGroups: cgList.length ? cgList : undefined,
    notes: typeof raw?.notes === 'string' ? raw.notes.slice(0, 500) : undefined,
  };
}

export function validateBackupPayload(rawJson: unknown): { valid: boolean; reason?: string } {
  if (!rawJson || typeof rawJson !== 'object' || Array.isArray(rawJson)) {
    return { valid: false, reason: 'Il file JSON non è un oggetto valido.' };
  }
  const obj = rawJson as Record<string, unknown>;
  if (obj.meta !== undefined && (typeof obj.meta !== 'object' || obj.meta === null || Array.isArray(obj.meta))) {
    return { valid: false, reason: 'La sezione "meta" del backup non è un oggetto valido.' };
  }
  const isPlainObj = (v: unknown) => Boolean(v && typeof v === 'object' && !Array.isArray(v));
  const checkArraySection = (arr: unknown, label: string): string | null => {
    if (arr === undefined) return null;
    if (!Array.isArray(arr)) return `La sezione "${label}" del backup non è un array valido.`;
    if (arr.length > 0 && !arr.some(isPlainObj)) {
      return `La sezione "${label}" contiene solo elementi non validi: ripristino annullato per evitare la perdita dei dati esistenti.`;
    }
    return null;
  };
  const colErr = checkArraySection(obj.collection, 'collection');
  if (colErr) return { valid: false, reason: colErr };
  const wishErr = checkArraySection(obj.wishlist, 'wishlist');
  if (wishErr) return { valid: false, reason: wishErr };
  const decksErr = checkArraySection(obj.decks, 'decks');
  if (decksErr) return { valid: false, reason: decksErr };

  const hasArraySection =
    Array.isArray(obj.collection) ||
    Array.isArray(obj.wishlist) ||
    Array.isArray(obj.decks);
  const rawMeta =
    obj.meta !== undefined && typeof obj.meta === 'object' && obj.meta !== null && !Array.isArray(obj.meta)
      ? (obj.meta as Record<string, unknown>)
      : null;
  const hasKnownMetaSection = Boolean(
    rawMeta &&
      (Array.isArray(rawMeta.albums) ||
        Array.isArray(rawMeta.wishlists) ||
        Array.isArray(rawMeta.deckFolders) ||
        Array.isArray(rawMeta.valueHistory) ||
        Array.isArray(rawMeta.matchHistory) ||
        (rawMeta.priceSettings !== undefined &&
          typeof rawMeta.priceSettings === 'object' &&
          rawMeta.priceSettings !== null &&
          !Array.isArray(rawMeta.priceSettings)))
  );
  if (!hasArraySection && !hasKnownMetaSection) {
    return {
      valid: false,
      reason: 'Il file JSON non sembra un backup valido di Arcane Vault (mancano collection, wishlist, decks o meta valida).',
    };
  }
  return { valid: true };
}

function parseFiniteNonNeg(val: unknown): number | undefined {
  if (val === undefined || val === null || val === '') return undefined;
  const n = Number(val);
  return Number.isFinite(n) && n >= 0 ? n : undefined;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function normalizeBackupOrV1Data(data: Record<string, any>, fallbackMeta: UserProfileMeta): {
  meta: UserProfileMeta;
  cards: CardRecord[];
  wishlist: WishlistRecord[];
  decks: DeckRecord[];
} {
  const safeData = data && typeof data === 'object' && !Array.isArray(data) ? data : {};
  const rawMeta =
    safeData.meta && typeof safeData.meta === 'object' && !Array.isArray(safeData.meta)
      ? safeData.meta
      : safeData;
  const dedupId = (seen: Set<string>, rawId: unknown, prefix: string): string => {
    let id = sanitizeFirestoreDocId(rawId, prefix);
    while (seen.has(id)) {
      id = generateId(prefix);
    }
    seen.add(id);
    return id;
  };

  const seenAlbumIds = new Set<string>();
  const albumIdMap = new Map<string, string>();
  const rawParsedAlbums: Album[] =
    Array.isArray(rawMeta.albums) && rawMeta.albums.length
      ? rawMeta.albums
          .filter((a: unknown): a is Record<string, unknown> => Boolean(a && typeof a === 'object'))
          .slice(0, 100)
          .map((a: Record<string, unknown>) => {
            const rawId = typeof a.id === 'string' ? a.id.trim() : '';
            const finalId = dedupId(seenAlbumIds, a.id, 'album');
            if (rawId && !albumIdMap.has(rawId)) albumIdMap.set(rawId, finalId);
            const createdAt = clampOptionalFiniteNonNeg(a.createdAt, MAX_EPOCH_MS);
            const parentId = typeof a.parentId === 'string' && a.parentId.trim() ? a.parentId.trim().slice(0, 128) : undefined;
            return {
              id: finalId,
              name: String(a.name || '').trim().slice(0, 80) || 'Album',
              description: a.description ? String(a.description).trim().slice(0, 300) || undefined : undefined,
              icon: a.icon ? String(a.icon).trim().slice(0, 12) || '📚' : '📚',
              color: resolveColorHex(a.color ? String(a.color) : undefined),
              ...(parentId ? { parentId } : {}),
              ...(createdAt !== undefined ? { createdAt } : {}),
            };
          })
      : fallbackMeta.albums;
  const remappedAlbums: Album[] = rawParsedAlbums.map((a) => {
    if (!a.parentId) return a;
    const mapped = albumIdMap.get(a.parentId) || a.parentId;
    return mapped === a.parentId ? a : { ...a, parentId: mapped };
  });
  const albums: Album[] = sanitizeParentLinks(remappedAlbums);

  const seenWishMetaIds = new Set<string>();
  const wishIdMap = new Map<string, string>();
  const wishlists: WishlistMeta[] =
    Array.isArray(rawMeta.wishlists) && rawMeta.wishlists.length
      ? rawMeta.wishlists
          .filter((w: unknown): w is Record<string, unknown> => Boolean(w && typeof w === 'object'))
          .slice(0, 100)
          .map((w: Record<string, unknown>) => {
            const rawId = typeof w.id === 'string' ? w.id.trim() : '';
            const finalId = dedupId(seenWishMetaIds, w.id, 'wish');
            if (rawId && !wishIdMap.has(rawId)) wishIdMap.set(rawId, finalId);
            const createdAt = clampOptionalFiniteNonNeg(w.createdAt, MAX_EPOCH_MS);
            return {
              id: finalId,
              name: String(w.name || '').trim().slice(0, 80) || 'Wishlist',
              description: w.description ? String(w.description).trim().slice(0, 300) || undefined : undefined,
              icon: w.icon ? String(w.icon).trim().slice(0, 12) || '⭐' : '⭐',
              color: resolveColorHex(w.color ? String(w.color) : '#f59e0b'),
              ...(createdAt !== undefined ? { createdAt } : {}),
            };
          })
      : fallbackMeta.wishlists;

  const seenFolderIds = new Set<string>();
  const folderIdMap = new Map<string, string>();
  const rawParsedFolders: DeckFolder[] = Array.isArray(rawMeta.deckFolders)
    ? rawMeta.deckFolders
        .filter((f: unknown): f is Record<string, unknown> => Boolean(f && typeof f === 'object'))
        .slice(0, 100)
        .map((f: Record<string, unknown>) => {
          const rawId = typeof f.id === 'string' ? f.id.trim() : '';
          const finalId = dedupId(seenFolderIds, f.id, 'folder');
          if (rawId && !folderIdMap.has(rawId)) folderIdMap.set(rawId, finalId);
          const parentId = typeof f.parentId === 'string' && f.parentId.trim() ? f.parentId.trim().slice(0, 128) : undefined;
          const icon = typeof f.icon === 'string' && f.icon.trim() ? f.icon.trim().slice(0, 12) : undefined;
          return {
            id: finalId,
            name: String(f.name || '').trim().slice(0, 80) || 'Cartella',
            description: f.description ? String(f.description).trim().slice(0, 300) || undefined : undefined,
            ...(icon ? { icon } : {}),
            color: resolveColorHex(f.color ? String(f.color) : '#a855f7'),
            ...(parentId ? { parentId } : {}),
          };
        })
    : fallbackMeta.deckFolders;
  const remappedFolders: DeckFolder[] = rawParsedFolders.map((f) => {
    if (!f.parentId) return f;
    const mapped = folderIdMap.get(f.parentId) || f.parentId;
    return mapped === f.parentId ? f : { ...f, parentId: mapped };
  });
  const deckFolders: DeckFolder[] = sanitizeParentLinks(remappedFolders);

  const validAlbumIds = new Set(albums.map((a) => a.id));
  const validWishIds = new Set(wishlists.map((w) => w.id));
  const validFolderIds = new Set(deckFolders.map((f) => f.id));

  const valueHistory: ValueHistoryPoint[] = Array.isArray(rawMeta.valueHistory)
    ? rawMeta.valueHistory
        .filter((p: unknown) => Boolean(p && typeof p === 'object'))
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        .map((p: any) => ({
          date: String(p.date || '').slice(0, 32),
          totalValue: clampFiniteNonNeg(p.totalValue ?? p.value, 10_000_000, 0),
          totalCards: Math.round(clampFiniteNonNeg(p.totalCards ?? p.cards, 10_000_000, 0)),
        }))
        .filter((p: ValueHistoryPoint) => Boolean(p.date))
        .slice(-365)
    : fallbackMeta.valueHistory;

  const defaultAlbumId = albums[0]?.id || 'album_main';
  const defaultWishId = wishlists[0]?.id || 'wish_main';

  const rawCards = Array.isArray(safeData.collection)
    ? safeData.collection.filter((c: unknown) => Boolean(c && typeof c === 'object'))
    : [];
  const rawWish = Array.isArray(safeData.wishlist)
    ? safeData.wishlist.filter((w: unknown) => Boolean(w && typeof w === 'object'))
    : [];
  const rawDecks = Array.isArray(safeData.decks)
    ? safeData.decks.filter((d: unknown) => Boolean(d && typeof d === 'object'))
    : [];

  const seenCardIds = new Set<string>();
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const cards: CardRecord[] = rawCards.map((c: any) => {
    const priceEur = clampFiniteNonNeg(c.priceEur ?? c.price, MAX_PRICE_EUR, 0);
    const parsedInit = parseFiniteNonNeg(c.initialPrice);
    const parsedPrev = parseFiniteNonNeg(c.previousPriceEur);
    const initPrice = parsedInit !== undefined ? parsedInit : parsedPrev !== undefined ? parsedPrev : priceEur;
    const cmcParsed = parseFiniteNonNeg(c.cmc);
    const rawAlbumId = typeof c.albumId === 'string' ? c.albumId.trim() : '';
    const mappedAlbumId = albumIdMap.get(rawAlbumId) || rawAlbumId;
    const safeAlbumId = validAlbumIds.has(mappedAlbumId) ? mappedAlbumId : defaultAlbumId;
    return sanitizeCardForFirestore({
      id: dedupId(seenCardIds, c.id, 'card'),
      scryfallId: clampOptionalString(c.scryfallId ?? c.scryfall_id, 64),
      oracleId: clampOptionalString(c.oracleId ?? c.oracle_id, 64),
      name: (typeof c.name === 'string' ? c.name.trim() : '') || 'Carta Sconosciuta',
      printedName: clampOptionalString(c.printedName, 200),
      setCode: String(c.setCode || c.set || '???').toUpperCase(),
      setName: clampOptionalString(c.setName ?? c.set_name, 120),
      collectorNumber: clampOptionalString(c.collectorNumber ?? c.collector_number, 30),
      rarity: clampOptionalString(c.rarity, 30) || 'common',
      typeLine: clampOptionalString(c.typeLine ?? c.type_line ?? c.type, 200) || '',
      manaCost: clampOptionalString(c.manaCost ?? c.mana_cost, 80) || '',
      cmc: cmcParsed !== undefined ? Math.min(MAX_CMC, cmcParsed) : 0,
      ...(clampOptionalString(c.layout, 40) ? { layout: clampOptionalString(c.layout, 40) } : {}),
      colors: Array.isArray(c.colors) ? c.colors.filter((x: unknown) => typeof x === 'string') : [],
      colorIdentity: Array.isArray(c.colorIdentity || c.color_identity)
        ? (c.colorIdentity || c.color_identity).filter((x: unknown) => typeof x === 'string')
        : [],
      oracleText: typeof (c.oracleText || c.oracle_text) === 'string' ? c.oracleText || c.oracle_text : '',
      power: clampOptionalString(c.power, 20),
      toughness: clampOptionalString(c.toughness, 20),
      loyalty: clampOptionalString(c.loyalty, 20),
      image: clampScryfallUrl(c.image || c.imageUrl, 600),
      imageBack: clampScryfallUrl(c.imageBack || c.backImageUrl, 600),
      foil: Boolean(c.foil),
      condition: (c.condition as CardRecord['condition']) || 'NM',
      language: (clampOptionalString(c.language, 16) || 'IT').toUpperCase(),
      qty: Math.max(1, Math.min(9999, Math.round(Number(c.qty ?? c.quantity) || 1))),
      priceEur,
      initialPrice: initPrice,
      previousPriceEur: parsedPrev !== undefined ? parsedPrev : initPrice,
      ...(c.priceLocked === true ? { priceLocked: true } : {}),
      pricesSnapshot: sanitizePricesSnapshot(c.pricesSnapshot ?? c.prices),
      cardmarketUrl: clampCardmarketUrl(c.cardmarketUrl, 600),
      edhrecUrl: clampEdhrecUrl(c.edhrecUrl, 600),
      legalities: c.legalities && typeof c.legalities === 'object' && !Array.isArray(c.legalities) ? c.legalities : undefined,
      albumId: safeAlbumId,
      tags: Array.isArray(c.tags) ? c.tags.filter((t: unknown) => typeof t === 'string').slice(0, 50) : [],
      notes: typeof c.notes === 'string' ? c.notes.slice(0, 2000) : '',
      addedAt: clampFiniteNonNeg(c.addedAt, Number.MAX_SAFE_INTEGER, Date.now()),
      updatedAt: Date.now(),
    });
  });

  const seenWishIds = new Set<string>();
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const wishlist: WishlistRecord[] = rawWish.map((w: any) => {
    const priceEur = clampFiniteNonNeg(w.priceEur ?? w.price, MAX_PRICE_EUR, 0);
    const parsedInit = parseFiniteNonNeg(w.initialPrice);
    const initPrice = parsedInit !== undefined ? parsedInit : priceEur;
    const targetParsed = parseFiniteNonNeg(w.targetPriceEur);
    const rawWishId = typeof w.wishlistId === 'string' ? w.wishlistId.trim() : '';
    const mappedWishId = wishIdMap.get(rawWishId) || rawWishId;
    const safeWishId = validWishIds.has(mappedWishId) ? mappedWishId : defaultWishId;
    return sanitizeWishlistForFirestore({
      id: dedupId(seenWishIds, w.id, 'wish'),
      scryfallId: clampOptionalString(w.scryfallId, 64),
      name: (typeof w.name === 'string' ? w.name.trim() : '') || 'Carta Wishlist',
      printedName: clampOptionalString(w.printedName, 200),
      setCode: clampOptionalString(w.setCode, 20)?.toUpperCase(),
      setName: clampOptionalString(w.setName, 120),
      collectorNumber: clampOptionalString(w.collectorNumber ?? w.collector_number, 30),
      rarity: clampOptionalString(w.rarity, 30),
      typeLine: clampOptionalString(w.typeLine ?? w.type, 200),
      manaCost: clampOptionalString(w.manaCost, 80),
      cmc: parseFiniteNonNeg(w.cmc),
      colors: Array.isArray(w.colors) ? w.colors.filter((x: unknown) => typeof x === 'string') : [],
      colorIdentity: Array.isArray(w.colorIdentity) ? w.colorIdentity.filter((x: unknown) => typeof x === 'string') : [],
      oracleText: typeof w.oracleText === 'string' ? w.oracleText : undefined,
      power: clampOptionalString(w.power, 20),
      toughness: clampOptionalString(w.toughness, 20),
      ...(clampOptionalString(w.layout, 40) ? { layout: clampOptionalString(w.layout, 40) } : {}),
      image: clampScryfallUrl(w.image || w.imageUrl, 600),
      imageBack: clampScryfallUrl(w.imageBack || w.backImageUrl, 600),
      foil: Boolean(w.foil),
      condition: (w.condition as WishlistRecord['condition']) || 'NM',
      language: (clampOptionalString(w.language, 16) || 'IT').toUpperCase(),
      qty: Math.max(1, Math.min(9999, Math.round(Number(w.qty) || 1))),
      priceEur,
      initialPrice: initPrice,
      targetPriceEur: targetParsed && targetParsed > 0 ? targetParsed : undefined,
      ...(w.priceLocked === true ? { priceLocked: true } : {}),
      pricesSnapshot: sanitizePricesSnapshot(w.pricesSnapshot ?? w.prices),
      cardmarketUrl: clampCardmarketUrl(w.cardmarketUrl, 600),
      edhrecUrl: clampEdhrecUrl(w.edhrecUrl, 600),
      legalities: w.legalities && typeof w.legalities === 'object' && !Array.isArray(w.legalities) ? w.legalities : undefined,
      tags: Array.isArray(w.tags) ? w.tags.filter((t: unknown) => typeof t === 'string').slice(0, 50) : [],
      wishlistId: safeWishId,
      priority: (w.priority as WishlistRecord['priority']) || 'media',
      notes: typeof w.notes === 'string' ? w.notes.slice(0, 2000) : '',
      addedAt: clampFiniteNonNeg(w.addedAt, Number.MAX_SAFE_INTEGER, Date.now()),
    });
  });

  const seenDeckIds = new Set<string>();
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const decks: DeckRecord[] = rawDecks.map((d: any) => {
    const customGroups: CustomGroup[] = Array.isArray(d.customGroups)
      ? d.customGroups
          .filter((g: unknown): g is Record<string, unknown> => Boolean(g && typeof g === 'object'))
          .slice(0, 100)
          .map((g: Record<string, unknown>) => ({
            id: sanitizeFirestoreDocId(g.id, 'cg'),
            name: String(g.name || 'Gruppo').slice(0, 60),
            color: resolveColorHex(g.color ? String(g.color) : '#818cf8'),
          }))
      : [];
    const groupMap = new Map(customGroups.map((g) => [g.id, g.name]));

    let commander: DeckCard | null = null;
    let partnerCommander: DeckCard | null = null;

    if (Array.isArray(d.commander)) {
      if (d.commander[0] && typeof d.commander[0] === 'object') {
        commander = { ...normalizeV1DeckCard(d.commander[0], groupMap), qty: 1, isCommander: true };
      }
      if (d.commander[1] && typeof d.commander[1] === 'object') {
        partnerCommander = { ...normalizeV1DeckCard(d.commander[1], groupMap), qty: 1, isCommander: true };
      }
    } else if (d.commander && typeof d.commander === 'object') {
      commander = { ...normalizeV1DeckCard(d.commander, groupMap), qty: 1, isCommander: true };
    }
    if (!partnerCommander && d.partnerCommander && typeof d.partnerCommander === 'object') {
      partnerCommander = { ...normalizeV1DeckCard(d.partnerCommander, groupMap), qty: 1, isCommander: true };
    }

    const mainboard = Array.isArray(d.mainboard)
      ? d.mainboard.filter((c: unknown) => Boolean(c && typeof c === 'object')).slice(0, 500).map((c: unknown) => normalizeV1DeckCard(c, groupMap))
      : [];
    const sideboard = Array.isArray(d.sideboard)
      ? d.sideboard.filter((c: unknown) => Boolean(c && typeof c === 'object')).slice(0, 150).map((c: unknown) => normalizeV1DeckCard(c, groupMap))
      : [];
    const maybeboard = Array.isArray(d.maybeboard)
      ? d.maybeboard.filter((c: unknown) => Boolean(c && typeof c === 'object')).slice(0, 300).map((c: unknown) => normalizeV1DeckCard(c, groupMap))
      : [];

    const versions = Array.isArray(d.versions)
      ? d.versions
          .slice(0, 20)
          .filter((v: unknown) => Boolean(v && typeof v === 'object'))
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          .map((v: any, idx: number) => ({
            id: sanitizeFirestoreDocId(v.id, 'ver'),
            versionNumber: Math.max(1, Math.round(clampFiniteNonNeg(v.versionNumber, 10000, idx + 1))),
            label: typeof v.label === 'string' ? v.label.slice(0, 80) : undefined,
            note: typeof v.note === 'string' ? v.note.slice(0, 300) : undefined,
            createdAt: clampFiniteNonNeg(v.createdAt, Number.MAX_SAFE_INTEGER, Date.now()),
            commander: v.commander && typeof v.commander === 'object' ? { ...normalizeV1DeckCard(v.commander, groupMap), qty: 1, isCommander: true } : null,
            partnerCommander: v.partnerCommander && typeof v.partnerCommander === 'object' ? { ...normalizeV1DeckCard(v.partnerCommander, groupMap), qty: 1, isCommander: true } : null,
            mainboard: Array.isArray(v.mainboard) ? v.mainboard.filter((c: unknown) => Boolean(c && typeof c === 'object')).map((c: unknown) => normalizeV1DeckCard(c, groupMap)) : [],
            sideboard: Array.isArray(v.sideboard) ? v.sideboard.filter((c: unknown) => Boolean(c && typeof c === 'object')).map((c: unknown) => normalizeV1DeckCard(c, groupMap)) : [],
            maybeboard: Array.isArray(v.maybeboard) ? v.maybeboard.filter((c: unknown) => Boolean(c && typeof c === 'object')).map((c: unknown) => normalizeV1DeckCard(c, groupMap)) : [],
            totalValueEur: parseFiniteNonNeg(v.totalValueEur),
            summary: v.summary && typeof v.summary === 'object'
              ? {
                  totalCards: Math.round(clampFiniteNonNeg(v.summary.totalCards, 10000, 0)),
                  added: Array.isArray(v.summary.added) ? v.summary.added.filter((x: unknown): x is string => typeof x === 'string').slice(0, 200).map((s: string) => s.slice(0, 120)) : [],
                  removed: Array.isArray(v.summary.removed) ? v.summary.removed.filter((x: unknown): x is string => typeof x === 'string').slice(0, 200).map((s: string) => s.slice(0, 120)) : [],
                  changed: Array.isArray(v.summary.changed) ? v.summary.changed.filter((x: unknown): x is string => typeof x === 'string').slice(0, 200).map((s: string) => s.slice(0, 120)) : [],
                }
              : undefined,
          }))
      : [];

    const rawFolderId = typeof d.folderId === 'string' ? d.folderId.trim() : '';
    const mappedFolderId = folderIdMap.get(rawFolderId) || rawFolderId;
    const rawLinkedAlbumId = typeof d.linkedAlbumId === 'string' ? d.linkedAlbumId.trim() : '';
    const mappedLinkedAlbumId = albumIdMap.get(rawLinkedAlbumId) || rawLinkedAlbumId;
    const sanitizedDeck = sanitizeDeckForFirestore({
      id: dedupId(seenDeckIds, d.id, 'deck'),
      name: (typeof d.name === 'string' ? d.name.trim() : '') || 'Mazzo Importato',
      format: normalizeV1Format(d.format),
      folderId: validFolderIds.has(mappedFolderId) ? mappedFolderId : undefined,
      linkedAlbumId: validAlbumIds.has(mappedLinkedAlbumId) ? mappedLinkedAlbumId : undefined,
      description: typeof (d.description || d.notes) === 'string' ? String(d.description || d.notes).slice(0, 4000) : '',
      coverImage: clampScryfallUrl(d.coverImage, 600) || commander?.image || mainboard[0]?.image || undefined,
      colorIdentity: Array.isArray(d.colorIdentity) ? d.colorIdentity.filter((c: unknown) => typeof c === 'string') : undefined,
      commander,
      partnerCommander,
      mainboard,
      sideboard,
      maybeboard,
      customGroups,
      versions,
      isPublic: false,
      shareWithFriends: false,
      createdAt: clampFiniteNonNeg(d.createdAt, Number.MAX_SAFE_INTEGER, Date.now()),
      updatedAt: Date.now(),
    });
    return {
      ...sanitizedDeck,
      isPublic: false,
      shareWithFriends: false,
    };
  });

  const hasRawPs =
    rawMeta.priceSettings &&
    typeof rawMeta.priceSettings === 'object' &&
    !Array.isArray(rawMeta.priceSettings);
  const basePs = fallbackMeta.priceSettings || DEFAULT_PRICE_SETTINGS;
  const rawPs = hasRawPs ? rawMeta.priceSettings : {};
  const validPriceSource = ['cardmarket_live', 'hybrid', 'tcgplayer'].includes(String(rawPs.priceSource))
    ? (rawPs.priceSource as UserProfileMeta['priceSettings']['priceSource'])
    : basePs.priceSource;
  const rawRate = Number(rawPs.usdToEurRate);
  const safePriceSettings: UserProfileMeta['priceSettings'] = {
    priceSource: validPriceSource,
    usdToEurRate: Number.isFinite(rawRate) && rawRate > 0.1 && rawRate < 10 ? rawRate : basePs.usdToEurRate,
    autoSyncEnabled: typeof rawPs.autoSyncEnabled === 'boolean' ? rawPs.autoSyncEnabled : basePs.autoSyncEnabled,
    autoSyncOnLoad: typeof rawPs.autoSyncOnLoad === 'boolean' ? rawPs.autoSyncOnLoad : basePs.autoSyncOnLoad,
    lastSyncedAt: Number.isFinite(Number(rawPs.lastSyncedAt)) ? Number(rawPs.lastSyncedAt) : basePs.lastSyncedAt,
    currency: 'EUR',
  };

  const safeMatchHistory = Array.isArray(rawMeta.matchHistory)
    ? rawMeta.matchHistory
        .slice(0, 200)
        .filter((m: unknown) => Boolean(m && typeof m === 'object'))
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        .map((m: any) => ({
          id: sanitizeFirestoreDocId(m.id, 'match'),
          date: clampFiniteNonNeg(m.date, Number.MAX_SAFE_INTEGER, Date.now()),
          format: String(m.format || 'Commander').slice(0, 40),
          players: Array.isArray(m.players)
            ? m.players
                .slice(0, 12)
                .filter((p: unknown) => Boolean(p && typeof p === 'object'))
                // eslint-disable-next-line @typescript-eslint/no-explicit-any
                .map((p: any) => ({
                  name: String(p.name || 'Giocatore').slice(0, 80),
                  deckId: typeof p.deckId === 'string' ? p.deckId.slice(0, 128) : undefined,
                  deckName: typeof p.deckName === 'string' ? p.deckName.slice(0, 150) : undefined,
                  finalLife: Number.isFinite(Number(p.finalLife)) ? Math.max(-9999, Math.min(99999, Math.round(Number(p.finalLife)))) : 0,
                  eliminated: Boolean(p.eliminated),
                }))
            : [],
          winnerName: String(m.winnerName || 'Sconosciuto').slice(0, 80),
          winnerDeckId: typeof m.winnerDeckId === 'string' ? m.winnerDeckId.slice(0, 128) : undefined,
          winnerDeckName: typeof m.winnerDeckName === 'string' ? m.winnerDeckName.slice(0, 150) : undefined,
          turns: Math.max(1, Math.round(clampFiniteNonNeg(m.turns, 9999, 1))),
          durationSeconds: Math.round(clampFiniteNonNeg(m.durationSeconds, 86400 * 7, 0)),
          notes: typeof m.notes === 'string' ? m.notes.slice(0, 1000) : undefined,
        }))
    : fallbackMeta.matchHistory;

  return {
    meta: {
      ...fallbackMeta,
      albums,
      wishlists,
      deckFolders,
      valueHistory,
      matchHistory: safeMatchHistory,
      priceSettings: safePriceSettings,
      updatedAt: Date.now(),
    },
    cards,
    wishlist,
    decks,
  };
}

/**
 * GDPR Art. 17 self-service erasure: removes all user subcollections (cards, wishlist, decks),
 * any published public_decks shares owned by this user, user_presence/{uid}, and users/{uid}/meta/profile.
 */
export async function deleteUserProfileAndAccountData(
  uid: string,
  knownShareIds: string[] = []
): Promise<void> {
  if (!uid) return;
  const shareIds = new Set<string>(knownShareIds.filter(Boolean));
  const fetchDocs = typeof getDocsFromServer === 'function' ? getDocsFromServer : getDocs;
  let preFetchedDeckRefs: Array<ReturnType<typeof doc>> | null = null;
  try {
    const decksSnap = await fetchDocs(collection(db, 'users', uid, 'decks'));
    preFetchedDeckRefs = [];
    for (const d of decksSnap.docs) {
      preFetchedDeckRefs.push(d.ref);
      const sid = d.data()?.shareId;
      if (typeof sid === 'string' && sid.trim()) {
        shareIds.add(sid.trim());
      }
    }
  } catch (err) {
    const code = (err as { code?: string })?.code || '';
    if (code !== 'not-found') throw err;
  }

  // Also query `public_decks` owned by this user directly (paginated until empty) so >500 or orphaned shares
  // are always discovered and deleted even when `users/{uid}/decks` was already cleared.
  if (typeof where === 'function' && typeof query === 'function') {
    for (let page = 0; page < 20; page++) {
      let ownedPublicSnap;
      try {
        ownedPublicSnap = await fetchDocs(
          query(collection(db, 'public_decks'), where('ownerUid', '==', uid), limit(400))
        );
      } catch (err) {
        const code = (err as { code?: string })?.code || '';
        if (code === 'not-found' || code === 'failed-precondition') break;
        throw err;
      }
      if (!ownedPublicSnap || ownedPublicSnap.docs.length === 0) break;
      const batch = writeBatch(db);
      for (const pubDoc of ownedPublicSnap.docs) {
        batch.delete(pubDoc.ref);
        shareIds.delete(pubDoc.id);
      }
      await batch.commit();
      if (ownedPublicSnap.docs.length < 400) break;
    }
  }

  const remainingShareIds = Array.from(shareIds);
  for (let i = 0; i < remainingShareIds.length; i += 400) {
    for (const sid of remainingShareIds.slice(i, i + 400)) {
      await deletePublicDeckShareDoc(sid, true);
    }
  }

  await clearUserSubcollection(uid, 'cards');
  await clearUserSubcollection(uid, 'wishlist');
  if (preFetchedDeckRefs !== null) {
    for (let i = 0; i < preFetchedDeckRefs.length; i += 400) {
      const batch = writeBatch(db);
      for (const ref of preFetchedDeckRefs.slice(i, i + 400)) {
        batch.delete(ref);
      }
      await batch.commit();
    }
  } else {
    await clearUserSubcollection(uid, 'decks');
  }

  const deleteOptionalDoc = async (ref: ReturnType<typeof doc>) => {
    try {
      await deleteDoc(ref);
    } catch (err) {
      const code = (err as { code?: string })?.code || '';
      if (code === 'not-found') return;
      throw err;
    }
  };

  await deleteOptionalDoc(doc(db, 'user_presence', uid));
  await deleteOptionalDoc(doc(db, 'users', uid, 'meta', 'companion'));
  await deleteOptionalDoc(doc(db, 'users', uid, 'meta', 'profile'));
}

export type CompanionManaPoolPayload = Record<'W' | 'U' | 'B' | 'R' | 'G' | 'C', number>;

export interface CompanionCloudPlayerPayload {
  id: string;
  name: string;
  color: string;
  life: number;
  poison: number;
  energy: number;
  experience: number;
  commanderTax: number;
  commanderTaxB?: number;
  storm: number;
  rad?: number;
  ringLevel?: number;
  speed?: number;
  dungeonRoom?: string | null;
  station?: number;
  ascend: boolean;
  commanderDamage: Record<string, number>;
  tokens: {
    treasure: number;
    clue: number;
    food: number;
    blood: number;
    map?: number;
    junk?: number;
    powerstone?: number;
    lander?: number;
    heartwood?: number;
    creature: number;
  };
  deckId?: string;
  deckName?: string;
  commanderImage?: string;
  friendUid?: string;
}

export interface CompanionCloudPayload {
  presetKey: string;
  startingLife: number;
  players: Array<CompanionCloudPlayerPayload | Record<string, unknown>>;
  turnNumber?: number;
  activePlayerIdx?: number;
  firstPlayerIdx?: number | null;
  cmdDamageReducesLife?: boolean;
  tabletopRotate?: boolean;
  monarchId?: string | null;
  initiativeId?: string | null;
  dayNight?: 'day' | 'night' | null;
  manaPool?: CompanionManaPoolPayload;
  gameEpoch?: number;
  updatedAt: number;
}

function sanitizeCompanionManaPool(raw: unknown): CompanionManaPoolPayload | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const r = raw as Record<string, unknown>;
  const clampPool = (v: unknown) => Math.max(0, Math.min(999, Math.round(Number(v) || 0)));
  return {
    W: clampPool(r.W),
    U: clampPool(r.U),
    B: clampPool(r.B),
    R: clampPool(r.R),
    G: clampPool(r.G),
    C: clampPool(r.C),
  };
}

export function sanitizeCompanionPlayerPayload(
  raw: Record<string, unknown>,
  idx: number,
  fallbackLife: number = 40
): CompanionCloudPlayerPayload {
  const rawCmdDmg =
    raw.commanderDamage && typeof raw.commanderDamage === 'object' && !Array.isArray(raw.commanderDamage)
      ? (raw.commanderDamage as Record<string, unknown>)
      : {};
  const cleanCmdDmg: Record<string, number> = {};
  for (const [k, v] of Object.entries(rawCmdDmg).slice(0, 20)) {
    const n = Number(v);
    if (k && k.length <= 64 && Number.isFinite(n) && n >= 0) {
      cleanCmdDmg[k] = Math.min(999, Math.round(n));
    }
  }
  const rawTokens =
    raw.tokens && typeof raw.tokens === 'object' && !Array.isArray(raw.tokens)
      ? (raw.tokens as Record<string, unknown>)
      : {};
  const cleanTokens = {
    treasure: Math.max(0, Math.min(999, Math.round(Number(rawTokens.treasure) || 0))),
    clue: Math.max(0, Math.min(999, Math.round(Number(rawTokens.clue) || 0))),
    food: Math.max(0, Math.min(999, Math.round(Number(rawTokens.food) || 0))),
    blood: Math.max(0, Math.min(999, Math.round(Number(rawTokens.blood) || 0))),
    map: Math.max(0, Math.min(999, Math.round(Number(rawTokens.map) || 0))),
    junk: Math.max(0, Math.min(999, Math.round(Number(rawTokens.junk) || 0))),
    powerstone: Math.max(0, Math.min(999, Math.round(Number(rawTokens.powerstone) || 0))),
    lander: Math.max(0, Math.min(999, Math.round(Number(rawTokens.lander) || 0))),
    heartwood: Math.max(0, Math.min(999, Math.round(Number(rawTokens.heartwood) || 0))),
    creature: Math.max(0, Math.min(999, Math.round(Number(rawTokens.creature) || 0))),
  };
  const clampOptInt = (val: unknown, min: number, max: number): number | undefined => {
    if (val === undefined || val === null || val === '') return undefined;
    const n = Number(val);
    if (!Number.isFinite(n)) return undefined;
    return Math.max(min, Math.min(max, Math.round(n)));
  };
  const cleanDungeonRoom: string | null | undefined =
    raw.dungeonRoom === null
      ? null
      : typeof raw.dungeonRoom === 'string'
        ? raw.dungeonRoom.trim().slice(0, 80) || null
        : undefined;

  return {
    id: clampOptionalString(raw.id, 64) || `p_${idx + 1}`,
    name: clampOptionalString(raw.name, 60) || `Giocatore ${idx + 1}`,
    color: clampOptionalString(raw.color, 32) || '#6366f1',
    life: Math.max(
      -9999,
      Math.min(
        9999,
        Math.round(Number.isFinite(Number(raw.life)) ? Number(raw.life) : fallbackLife)
      )
    ),
    poison: Math.max(0, Math.min(999, Math.round(Number(raw.poison) || 0))),
    energy: Math.max(0, Math.min(999, Math.round(Number(raw.energy) || 0))),
    experience: Math.max(0, Math.min(999, Math.round(Number(raw.experience) || 0))),
    commanderTax: Math.max(0, Math.min(99, Math.round(Number(raw.commanderTax) || 0))),
    commanderTaxB: clampOptInt(raw.commanderTaxB, 0, 99),
    storm: Math.max(0, Math.min(999, Math.round(Number(raw.storm) || 0))),
    rad: clampOptInt(raw.rad, 0, 999),
    ringLevel: clampOptInt(raw.ringLevel, 0, 4),
    speed: clampOptInt(raw.speed, 0, 4),
    dungeonRoom: cleanDungeonRoom,
    station: clampOptInt(raw.station, 0, 999),
    ascend: Boolean(raw.ascend),
    commanderDamage: cleanCmdDmg,
    tokens: cleanTokens,
    deckId: clampOptionalString(raw.deckId, 300),
    deckName: clampOptionalString(raw.deckName, 200),
    commanderImage: clampScryfallUrl(raw.commanderImage, 600),
    friendUid: clampOptionalString(raw.friendUid, 128),
  };
}

export function subscribeCompanionState(
  uid: string,
  onData: (
    payload: CompanionCloudPayload | null,
    fromCache: boolean,
    meta?: VaultSnapshotMeta
  ) => void,
  onError?: (err: Error) => void
): Unsubscribe {
  const ref = doc(db, 'users', uid, 'meta', 'companion');
  return onSnapshot(
    ref,
    { includeMetadataChanges: true },
    (snap) => {
      const fromCache = Boolean(snap.metadata?.fromCache);
      const meta: VaultSnapshotMeta = {
        fromCache,
        hasPendingWrites: Boolean(snap.metadata?.hasPendingWrites),
        exists: snap.exists(),
      };
      if (!snap.exists()) {
        onData(null, fromCache, meta);
        return;
      }
      const raw = snap.data() as Record<string, unknown>;
      const rawTs = raw.updatedAt as { toMillis?: () => number } | number | undefined;
      const updatedAt =
        rawTs && typeof rawTs === 'object' && typeof rawTs.toMillis === 'function'
          ? rawTs.toMillis()
          : Number(rawTs) || 0;
      const startingLife = Math.max(1, Math.min(1000, Math.round(Number(raw.startingLife) || 40)));
      const parsedPlayers = Array.isArray(raw.players)
        ? raw.players
            .slice(0, 6)
            .filter((p): p is Record<string, unknown> => Boolean(p && typeof p === 'object'))
            .map((p, idx) => sanitizeCompanionPlayerPayload(p, idx, startingLife))
        : [];
      const dayNight: 'day' | 'night' | null | undefined =
        raw.dayNight === 'day' || raw.dayNight === 'night'
          ? raw.dayNight
          : raw.dayNight === null
            ? null
            : undefined;
      const manaPool = sanitizeCompanionManaPool(raw.manaPool);
      const firstPlayerIdx: number | null | undefined =
        raw.firstPlayerIdx === null
          ? null
          : raw.firstPlayerIdx !== undefined && Number.isFinite(Number(raw.firstPlayerIdx))
            ? Math.max(0, Math.min(Math.max(0, parsedPlayers.length - 1), Math.round(Number(raw.firstPlayerIdx))))
            : undefined;
      const gameEpoch =
        raw.gameEpoch !== undefined && Number.isFinite(Number(raw.gameEpoch))
          ? Math.max(0, Math.min(1_000_000, Math.round(Number(raw.gameEpoch))))
          : undefined;

      onData(
        {
          presetKey: typeof raw.presetKey === 'string' ? raw.presetKey.slice(0, 40) : 'commander',
          startingLife,
          players: parsedPlayers,
          turnNumber: Number.isFinite(Number(raw.turnNumber)) ? Math.max(1, Math.min(9999, Math.round(Number(raw.turnNumber)))) : 1,
          activePlayerIdx: Number.isFinite(Number(raw.activePlayerIdx))
            ? Math.max(0, Math.min(Math.max(0, parsedPlayers.length - 1), Math.round(Number(raw.activePlayerIdx))))
            : 0,
          ...(firstPlayerIdx !== undefined ? { firstPlayerIdx } : {}),
          cmdDamageReducesLife: typeof raw.cmdDamageReducesLife === 'boolean' ? raw.cmdDamageReducesLife : true,
          tabletopRotate: typeof raw.tabletopRotate === 'boolean' ? raw.tabletopRotate : false,
          monarchId: typeof raw.monarchId === 'string' ? raw.monarchId.slice(0, 64) : null,
          initiativeId: typeof raw.initiativeId === 'string' ? raw.initiativeId.slice(0, 64) : null,
          ...(dayNight !== undefined ? { dayNight } : {}),
          ...(manaPool ? { manaPool } : {}),
          ...(gameEpoch !== undefined ? { gameEpoch } : {}),
          updatedAt,
        },
        fromCache,
        meta
      );
    },
    (err) => {
      onError?.(err);
    }
  );
}

export async function saveCompanionStateCloud(
  uid: string,
  payload: CompanionCloudPayload
): Promise<void> {
  if (!uid || !Array.isArray(payload.players) || payload.players.length === 0) return;
  const startingLife = Math.max(1, Math.min(1000, Math.round(Number(payload.startingLife) || 40)));
  const safePlayers = payload.players
    .slice(0, 6)
    .map((p, idx) => sanitizeCompanionPlayerPayload(p as Record<string, unknown>, idx, startingLife));
  const dayNight: 'day' | 'night' | null | undefined =
    payload.dayNight === 'day' || payload.dayNight === 'night'
      ? payload.dayNight
      : payload.dayNight === null
        ? null
        : undefined;
  const manaPool = sanitizeCompanionManaPool(payload.manaPool);
  const firstPlayerIdx: number | null | undefined =
    payload.firstPlayerIdx === null
      ? null
      : payload.firstPlayerIdx !== undefined && Number.isFinite(Number(payload.firstPlayerIdx))
        ? Math.max(0, Math.min(Math.max(0, safePlayers.length - 1), Math.round(Number(payload.firstPlayerIdx))))
        : undefined;
  const gameEpoch =
    payload.gameEpoch !== undefined && Number.isFinite(Number(payload.gameEpoch))
      ? Math.max(0, Math.min(1_000_000, Math.round(Number(payload.gameEpoch))))
      : undefined;

  const cleanPayload = {
    presetKey: clampOptionalString(payload.presetKey, 40) || 'commander',
    startingLife,
    players: safePlayers,
    turnNumber: Math.max(1, Math.min(9999, Math.round(Number(payload.turnNumber) || 1))),
    activePlayerIdx: Math.max(0, Math.min(Math.max(0, safePlayers.length - 1), Math.round(Number(payload.activePlayerIdx) || 0))),
    ...(firstPlayerIdx !== undefined ? { firstPlayerIdx } : {}),
    cmdDamageReducesLife: Boolean(payload.cmdDamageReducesLife),
    tabletopRotate: Boolean(payload.tabletopRotate),
    monarchId: typeof payload.monarchId === 'string' ? payload.monarchId.slice(0, 64) : null,
    initiativeId: typeof payload.initiativeId === 'string' ? payload.initiativeId.slice(0, 64) : null,
    ...(dayNight !== undefined ? { dayNight } : {}),
    ...(manaPool ? { manaPool } : {}),
    ...(gameEpoch !== undefined ? { gameEpoch } : {}),
    updatedAt: serverTimestamp(),
  };
  await setDoc(doc(db, 'users', uid, 'meta', 'companion'), stripUndefined(cleanPayload));
}

export async function getUserCardsCount(uid: string): Promise<number> {
  const colRef = collection(db, 'users', uid, 'cards');
  if (typeof getCountFromServer === 'function') {
    const agg = await getCountFromServer(colRef);
    return agg.data().count;
  }
  const snap = await getDocs(colRef);
  return snap.size;
}

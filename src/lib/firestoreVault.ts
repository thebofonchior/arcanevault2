import {
  collection,
  doc,
  getDoc,
  getDocFromServer,
  getDocs,
  getDocsFromServer,
  onSnapshot,
  serverTimestamp,
  setDoc,
  deleteDoc,
  writeBatch,
  type DocumentData,
  type Unsubscribe,
} from 'firebase/firestore';
import { db } from './firebase';
import {
  generateId,
  resolveColorHex,
  sanitizeCardmarketUrl,
  sanitizeEdhrecUrl,
  sanitizeScryfallImageUrl,
} from './mtgUtils';
import { DEFAULT_PRICE_SETTINGS, sanitizePricesSnapshot } from './scryfall';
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
  displayName,
  email,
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
const utf8Encoder = new TextEncoder();

export const MAX_JSON_BACKUP_MB = 200;
export const MAX_JSON_BACKUP_BYTES = MAX_JSON_BACKUP_MB * 1024 * 1024;
export const FIRESTORE_MAX_CARD_BATCH_OPS = 400;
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
    return utf8Encoder.encode(JSON.stringify(payload)).byteLength + 256;
  } catch {
    return 16 * 1024;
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

  let batch = writeBatch(db);
  let batchOps = 0;
  let batchBytes = 0;
  let committed = 0;

  for (const item of items) {
    const { id, payload } = prepare(item);
    const itemBytes = estimateFirestorePayloadBytes(payload);
    if (shouldFlushFirestoreBatch(batchOps, batchBytes, itemBytes, maxOps, FIRESTORE_MAX_BATCH_BYTES)) {
      await batch.commit();
      committed += batchOps;
      onProgress?.(committed, items.length);
      batch = writeBatch(db);
      batchOps = 0;
      batchBytes = 0;
    }
    batch.set(doc(db, 'users', uid, subcol, id), payload);
    batchOps++;
    batchBytes += itemBytes;
  }

  if (batchOps > 0) {
    await batch.commit();
    committed += batchOps;
    onProgress?.(committed, items.length);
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
  if (typeof val !== 'string') return undefined;
  const s = val.trim();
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
  };
  if (
    out.eur === undefined &&
    out.eurFoil === undefined &&
    out.usd === undefined &&
    out.usdFoil === undefined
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
    image: clampScryfallUrl(card.image, 600),
    imageBack: clampScryfallUrl(card.imageBack, 600),
    foil: Boolean(card.foil),
    condition: clampCondition(card.condition),
    language: (clampOptionalString(card.language, 16) || 'IT').toUpperCase(),
    qty: safeQty,
    priceEur: safePrice,
    initialPrice: clampOptionalFiniteNonNeg(card.initialPrice ?? safePrice, MAX_PRICE_EUR),
    previousPriceEur: clampOptionalFiniteNonNeg(card.previousPriceEur, MAX_PRICE_EUR),
    pricesSnapshot: safePricesSnap,
    cardmarketUrl: clampCardmarketUrl(card.cardmarketUrl, 600),
    edhrecUrl: clampEdhrecUrl(card.edhrecUrl, 600),
    albumId: (typeof card.albumId === 'string' && card.albumId.trim() ? card.albumId.trim() : 'album_main').slice(0, 128),
    tags: safeTags,
    notes: safeNotes,
    legalities: clampLegalitiesMap(card.legalities),
    addedAt: clampFiniteNonNeg(card.addedAt, Number.MAX_SAFE_INTEGER, Date.now()),
    updatedAt: clampOptionalFiniteNonNeg(card.updatedAt, Number.MAX_SAFE_INTEGER),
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
    image: clampScryfallUrl(item.image, 600),
    imageBack: clampScryfallUrl(item.imageBack, 600),
    foil: item.foil !== undefined ? Boolean(item.foil) : undefined,
    condition: clampCondition(item.condition),
    language: (clampOptionalString(item.language, 16) || 'IT').toUpperCase(),
    qty: safeQty,
    priceEur: safePrice,
    initialPrice: clampOptionalFiniteNonNeg(item.initialPrice ?? safePrice, MAX_PRICE_EUR),
    targetPriceEur: clampOptionalFiniteNonNeg(item.targetPriceEur, MAX_PRICE_EUR),
    pricesSnapshot: safePricesSnap,
    cardmarketUrl: clampCardmarketUrl(item.cardmarketUrl, 600),
    edhrecUrl: clampEdhrecUrl(item.edhrecUrl, 600),
    legalities: clampLegalitiesMap(item.legalities),
    tags: clampStringList(item.tags, 50, 60),
    wishlistId: (typeof item.wishlistId === 'string' && item.wishlistId.trim() ? item.wishlistId.trim() : 'wish_main').slice(0, 128),
    priority: safePriority,
    notes: typeof item.notes === 'string' ? item.notes.slice(0, 2000) : undefined,
    addedAt: clampFiniteNonNeg(item.addedAt, Number.MAX_SAFE_INTEGER, Date.now()),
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
          ...v,
          label: clampOptionalString(v.label, 80),
          note: clampOptionalString(v.note, 300),
        }))
    : [];
  return compactDeckForStorage({
    id: sanitizeFirestoreDocId(deck.id, 'deck'),
    name: safeName,
    format: (String(deck.format || 'Commander').slice(0, 40) as DeckFormat),
    folderId: clampOptionalString(deck.folderId, 128),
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
    createdAt: clampFiniteNonNeg(deck.createdAt, Number.MAX_SAFE_INTEGER, Date.now()),
    updatedAt: clampFiniteNonNeg(deck.updatedAt, Number.MAX_SAFE_INTEGER, Date.now()),
  });
}

/** Clamps UserProfileMeta patches to `firestore.rules` `isValidProfileMeta()` limits */
export function sanitizeProfileMetaPatch(patch: Partial<UserProfileMeta>): Partial<UserProfileMeta> {
  const out: Partial<UserProfileMeta> = {};
  if (patch.displayName !== undefined) out.displayName = String(patch.displayName).trim().slice(0, 100);
  if (patch.nicknameConfirmed !== undefined) out.nicknameConfirmed = Boolean(patch.nicknameConfirmed);
  if (patch.email !== undefined) out.email = String(patch.email).trim().slice(0, 200);
  if (patch.albums !== undefined) {
    out.albums = patch.albums.slice(0, 100).map((a) => ({
      ...a,
      id: sanitizeFirestoreDocId(a.id, 'album'),
      name: (a.name || 'Album').trim().slice(0, 80) || 'Album',
      description: clampOptionalString(a.description, 300),
    }));
  }
  if (patch.wishlists !== undefined) {
    out.wishlists = patch.wishlists.slice(0, 100).map((w) => ({
      ...w,
      id: sanitizeFirestoreDocId(w.id, 'wl'),
      name: (w.name || 'Wishlist').trim().slice(0, 80) || 'Wishlist',
      description: clampOptionalString(w.description, 300),
    }));
  }
  if (patch.deckFolders !== undefined) {
    out.deckFolders = patch.deckFolders.slice(0, 100).map((f) => ({
      ...f,
      id: sanitizeFirestoreDocId(f.id, 'folder'),
      name: (f.name || 'Cartella').trim().slice(0, 80) || 'Cartella',
      description: clampOptionalString(f.description, 300),
    }));
  }
  if (patch.valueHistory !== undefined) {
    out.valueHistory = patch.valueHistory.slice(-365);
  }
  if (patch.matchHistory !== undefined) {
    out.matchHistory = patch.matchHistory.slice(0, 250).map((m) => ({
      ...m,
      format: String(m.format || 'Commander').slice(0, 40),
      winnerName: String(m.winnerName || 'Sconosciuto').slice(0, 60),
      notes: clampOptionalString(m.notes, 500),
      players: Array.isArray(m.players)
        ? m.players.slice(0, 12).map((p) => ({
            ...p,
            name: String(p.name || 'Giocatore').slice(0, 60),
            deckName: clampOptionalString(p.deckName, 150),
          }))
        : [],
    }));
  }
  if (patch.priceSettings !== undefined) out.priceSettings = patch.priceSettings;
  if (patch.telemetryConsent !== undefined) out.telemetryConsent = Boolean(patch.telemetryConsent);
  if (patch.telemetryConsentUpdatedAt !== undefined) {
    out.telemetryConsentUpdatedAt = clampFiniteNonNeg(patch.telemetryConsentUpdatedAt, Number.MAX_SAFE_INTEGER, Date.now());
  }
  if (patch.migratedFromV1 !== undefined) out.migratedFromV1 = Boolean(patch.migratedFromV1);
  if (patch.updatedAt !== undefined) {
    out.updatedAt = clampFiniteNonNeg(patch.updatedAt, Number.MAX_SAFE_INTEGER, Date.now());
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
function compactDeckCardForVersion(c: DeckCard): DeckCard {
  return {
    id: c.id,
    scryfallId: c.scryfallId,
    name: c.name,
    printedName: c.printedName,
    setCode: c.setCode,
    collectorNumber: c.collectorNumber,
    rarity: c.rarity,
    typeLine: c.typeLine,
    manaCost: c.manaCost,
    cmc: c.cmc,
    colors: c.colors,
    colorIdentity: c.colorIdentity,
    oracleText: c.oracleText,
    image: clampScryfallUrl(c.image, 600),
    imageBack: clampScryfallUrl(c.imageBack, 600),
    priceEur: c.priceEur,
    priceUsd: c.priceUsd,
    edhrecRank: c.edhrecRank,
    reserved: c.reserved,
    producedMana: c.producedMana,
    layout: c.layout,
    legalities: c.legalities,
    qty: Math.max(1, Math.min(999, Math.round(Number(c.qty) || 1))),
    foil: c.foil,
    isCommander: c.isCommander,
    customGroup: c.customGroup,
    customGroups: c.customGroups,
  };
}

export function compactDeckForStorage(deck: DeckRecord): DeckRecord {
  const MAX_DOC_BYTES = 850 * 1024; // Safe headroom under Firestore 1 MiB limit
  const rawVersions = Array.isArray(deck.versions) ? deck.versions : [];
  const compactVersions = rawVersions.slice(0, 20).map((v) => ({
    ...v,
    commander: v.commander ? compactDeckCardForVersion(v.commander) : null,
    partnerCommander: v.partnerCommander ? compactDeckCardForVersion(v.partnerCommander) : null,
    mainboard: Array.isArray(v.mainboard) ? v.mainboard.map(compactDeckCardForVersion) : [],
    sideboard: Array.isArray(v.sideboard) ? v.sideboard.map(compactDeckCardForVersion) : [],
    maybeboard: Array.isArray(v.maybeboard) ? v.maybeboard.map(compactDeckCardForVersion) : [],
  }));

  let candidate: DeckRecord = { ...deck, versions: compactVersions };
  while (candidate.versions && candidate.versions.length > 0) {
    try {
      const size = utf8Encoder.encode(JSON.stringify(candidate)).byteLength;
      if (size <= MAX_DOC_BYTES) break;
    } catch {
      break;
    }
    candidate = { ...candidate, versions: candidate.versions.slice(0, -1) };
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
  return {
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
    createdAt: clampFiniteNonNeg(deck.createdAt, Number.MAX_SAFE_INTEGER, Date.now()),
    updatedAt: clampFiniteNonNeg(deck.updatedAt, Number.MAX_SAFE_INTEGER, Date.now()),
  };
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
  return {
    ...DEFAULT_PROFILE_META(displayName, email),
    ...data,
    albums: data.albums?.length ? data.albums : DEFAULT_ALBUMS,
    wishlists: data.wishlists?.length ? data.wishlists : DEFAULT_WISHLISTS,
    deckFolders: Array.isArray(data.deckFolders) ? data.deckFolders : [],
    valueHistory: Array.isArray(data.valueHistory) ? data.valueHistory : [],
    matchHistory: Array.isArray(data.matchHistory) ? data.matchHistory : [],
    priceSettings: {
      ...DEFAULT_PRICE_SETTINGS,
      ...(data.priceSettings || {}),
    },
  };
}

function parseCardDoc(id: string, raw: CardRecord): CardRecord {
  return {
    ...raw,
    id,
    qty: Math.max(1, Math.min(9999, Math.round(Number(raw.qty) || 1))),
    cmc: Number.isFinite(Number(raw.cmc)) ? Math.max(0, Number(raw.cmc)) : 0,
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
            commander: v.commander ? compactDeckCardForVersion(v.commander) : null,
            partnerCommander: v.partnerCommander ? compactDeckCardForVersion(v.partnerCommander) : null,
            mainboard: Array.isArray(v.mainboard) ? v.mainboard.map(compactDeckCardForVersion) : [],
            sideboard: Array.isArray(v.sideboard) ? v.sideboard.map(compactDeckCardForVersion) : [],
            maybeboard: Array.isArray(v.maybeboard) ? v.maybeboard.map(compactDeckCardForVersion) : [],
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
          const data = snap.data() as Partial<UserProfileMeta>;
          cb.onMeta(parseProfileMetaDoc(data, displayName, email), info);
        } else {
          const initial = DEFAULT_PROFILE_META(displayName, email);
          cb.onMeta(initial, info);
          // Never overwrite remote profile from an empty offline cache before server confirms non-existence
          if (!info.fromCache && !cancelled) {
            try {
              await setDoc(metaRef, stripUndefined(initial), { merge: true });
            } catch (e) {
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
        const list: CardRecord[] = [];
        snap.forEach((d) => {
          list.push(parseCardDoc(d.id, d.data() as CardRecord));
        });
        cb.onCards(list, info);
      },
      (err) => {
        if (!cancelled) cb.onError(err, 'cards');
      }
    )
  );

  const wishRef = collection(db, 'users', uid, 'wishlist');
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
        const list: WishlistRecord[] = [];
        snap.forEach((d) => {
          list.push(parseWishlistDoc(d.id, d.data() as WishlistRecord));
        });
        cb.onWishlist(list, info);
      },
      (err) => {
        if (!cancelled) cb.onError(err, 'wishlist');
      }
    )
  );

  const decksRef = collection(db, 'users', uid, 'decks');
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
        const list: DeckRecord[] = [];
        const emptyMap = new Map<string, string>();
        snap.forEach((d) => {
          list.push(parseDeckDoc(d.id, d.data() as DeckRecord, emptyMap));
        });
        cb.onDecks(list, info);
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

export async function upsertCard(uid: string, card: CardRecord): Promise<void> {
  const safe = sanitizeCardForFirestore({ ...card, updatedAt: Date.now() });
  const ref = doc(db, 'users', uid, 'cards', safe.id);
  await setDoc(ref, stripUndefined(safe));
}

export async function upsertCardsBatch(
  uid: string,
  cards: CardRecord[],
  onProgress?: (done: number, total: number) => void
): Promise<void> {
  const now = Date.now();
  await commitSanitizedSubcollectionBatches(
    uid,
    'cards',
    cards,
    (c) => {
      const safe = sanitizeCardForFirestore({ ...c, updatedAt: now });
      return { id: safe.id, payload: stripUndefined(safe) };
    },
    FIRESTORE_MAX_CARD_BATCH_OPS,
    onProgress
  );
}

export async function deleteCardsBatch(uid: string, cardIds: string[]): Promise<void> {
  const CHUNK_SIZE = 400;
  for (let i = 0; i < cardIds.length; i += CHUNK_SIZE) {
    const slice = cardIds.slice(i, i + CHUNK_SIZE);
    const batch = writeBatch(db);
    for (const id of slice) {
      batch.delete(doc(db, 'users', uid, 'cards', id));
    }
    await batch.commit();
  }
}

export async function upsertWishlistItem(uid: string, item: WishlistRecord): Promise<void> {
  const safe = sanitizeWishlistForFirestore(item);
  const ref = doc(db, 'users', uid, 'wishlist', safe.id);
  await setDoc(ref, stripUndefined(safe));
}

export async function upsertWishlistBatch(
  uid: string,
  items: WishlistRecord[],
  onProgress?: (done: number, total: number) => void
): Promise<void> {
  await commitSanitizedSubcollectionBatches(
    uid,
    'wishlist',
    items,
    (it) => {
      const safe = sanitizeWishlistForFirestore(it);
      return { id: safe.id, payload: stripUndefined(safe) };
    },
    FIRESTORE_MAX_CARD_BATCH_OPS,
    onProgress
  );
}

export async function deleteWishlistItem(uid: string, itemId: string): Promise<void> {
  await deleteDoc(doc(db, 'users', uid, 'wishlist', itemId));
}

export async function upsertDeck(uid: string, deck: DeckRecord): Promise<void> {
  const safe = sanitizeDeckForFirestore({ ...deck, updatedAt: Date.now() });
  const ref = doc(db, 'users', uid, 'decks', safe.id);
  await setDoc(ref, stripUndefined(safe));
}

export async function upsertDecksBatch(
  uid: string,
  decks: DeckRecord[],
  onProgress?: (done: number, total: number) => void
): Promise<void> {
  // Decks can be up to 850 KB each: enforce both op-count and byte-size batch ceilings safely under Firestore's 10 MiB limit
  const now = Date.now();
  await commitSanitizedSubcollectionBatches(
    uid,
    'decks',
    decks,
    (d) => {
      const safe = sanitizeDeckForFirestore({ ...d, updatedAt: now });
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
    if (ignoreMissing || code === 'not-found') {
      return;
    }
    if (code === 'permission-denied') {
      try {
        const snap = await getDoc(ref);
        if (!snap.exists()) return;
      } catch {
        // Fall through and rethrow original delete error
      }
    }
    throw err;
  }
}

export async function commitAtomicVaultOps(
  uid: string,
  ops: {
    upsertCards?: CardRecord[];
    deleteCardIds?: string[];
    upsertWishlist?: WishlistRecord[];
    deleteWishlistIds?: string[];
  }
): Promise<void> {
  const now = Date.now();
  const upCards = ops.upsertCards || [];
  const delCards = ops.deleteCardIds || [];
  const upWish = ops.upsertWishlist || [];
  const delWish = ops.deleteWishlistIds || [];
  const totalOps = upCards.length + delCards.length + upWish.length + delWish.length;
  if (totalOps === 0) return;

  if (totalOps <= 450) {
    const batch = writeBatch(db);
    for (const c of upCards) {
      const safe = sanitizeCardForFirestore({ ...c, updatedAt: now });
      batch.set(doc(db, 'users', uid, 'cards', safe.id), stripUndefined(safe));
    }
    for (const id of delCards) {
      batch.delete(doc(db, 'users', uid, 'cards', id));
    }
    for (const w of upWish) {
      const safe = sanitizeWishlistForFirestore(w);
      batch.set(doc(db, 'users', uid, 'wishlist', safe.id), stripUndefined(safe));
    }
    for (const id of delWish) {
      batch.delete(doc(db, 'users', uid, 'wishlist', id));
    }
    await batch.commit();
    return;
  }

  if (upCards.length) await upsertCardsBatch(uid, upCards);
  if (upWish.length) await upsertWishlistBatch(uid, upWish);
  if (delCards.length) await deleteCardsBatch(uid, delCards);
  if (delWish.length) {
    const CHUNK = 400;
    for (let i = 0; i < delWish.length; i += CHUNK) {
      const batch = writeBatch(db);
      for (const id of delWish.slice(i, i + CHUNK)) {
        batch.delete(doc(db, 'users', uid, 'wishlist', id));
      }
      await batch.commit();
    }
  }
}

export async function clearUserSubcollection(
  uid: string,
  subcol: 'cards' | 'wishlist' | 'decks'
): Promise<void> {
  const fetchDocs = typeof getDocsFromServer === 'function' ? getDocsFromServer : getDocs;
  const snap = await fetchDocs(collection(db, 'users', uid, subcol));
  const ids = snap.docs.map((d) => d.id);
  const CHUNK = 400;
  for (let i = 0; i < ids.length; i += CHUNK) {
    const batch = writeBatch(db);
    for (const id of ids.slice(i, i + CHUNK)) {
      batch.delete(doc(db, 'users', uid, subcol, id));
    }
    await batch.commit();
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
  const shareId = deck.shareId || generateId('share');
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
  if (!deck.shareId) return;
  if ((deck.mainboard || []).length > 300) {
    throw new Error('Un mazzo pubblico può contenere al massimo 300 righe nel mainboard.');
  }
  if ((deck.sideboard || []).length > 100) {
    throw new Error('Un mazzo pubblico può contenere al massimo 100 righe nella sideboard.');
  }
  const payload = {
    shareId: deck.shareId,
    ownerUid: uid,
    ownerName: (ownerName || 'Collezionista').slice(0, 100),
    deck: sanitizeDeckForPublicShare(deck),
    updatedAt: serverTimestamp(),
  };
  await setDoc(doc(db, 'public_decks', deck.shareId), stripUndefined(payload));
}

export async function unpublishDeckShare(uid: string, deck: DeckRecord): Promise<void> {
  if (deck.shareId) {
    // Propagate errors so the UI never falsely shows "Private" while public_decks/{shareId} still exists
    await deletePublicDeckShareDoc(deck.shareId, false);
  }
  await upsertDeck(uid, { ...deck, isPublic: false, shareId: undefined, updatedAt: Date.now() });
}

export async function fetchPublicDeck(shareId: string): Promise<PublicDeckShare | null> {
  const cleanId = (shareId || '').trim();
  if (!/^[A-Za-z0-9_-]{6,64}$/.test(cleanId)) return null;
  const snap = await getDoc(doc(db, 'public_decks', cleanId));
  if (!snap.exists()) return null;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const raw = snap.data() as Record<string, any>;
  if (!raw || typeof raw !== 'object' || !raw.deck || typeof raw.deck !== 'object') {
    return null;
  }
  const d = raw.deck;
  const emptyMap = new Map<string, string>();
  const mainboard = Array.isArray(d.mainboard)
    ? d.mainboard.slice(0, 300).filter((c: unknown) => Boolean(c && typeof c === 'object')).map((c: unknown) => normalizeV1DeckCard(c, emptyMap))
    : [];
  const sideboard = Array.isArray(d.sideboard)
    ? d.sideboard.slice(0, 100).filter((c: unknown) => Boolean(c && typeof c === 'object')).map((c: unknown) => normalizeV1DeckCard(c, emptyMap))
    : [];
  const commander = d.commander && typeof d.commander === 'object'
    ? { ...normalizeV1DeckCard(d.commander, emptyMap), qty: 1, isCommander: true }
    : null;
  const partnerCommander = d.partnerCommander && typeof d.partnerCommander === 'object'
    ? { ...normalizeV1DeckCard(d.partnerCommander, emptyMap), qty: 1, isCommander: true }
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
    cmc: Number.isFinite(Number(raw?.cmc)) ? Math.max(0, Math.min(100, Number(raw?.cmc))) : 0,
    colors: clampStringList(raw?.colors, 10, 10) || [],
    colorIdentity: clampStringList(raw?.colorIdentity ?? raw?.color_identity, 10, 10) || [],
    oracleText: rawOracle,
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
          rawMeta.priceSettings !== null))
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
  const safeData = data && typeof data === 'object' ? data : {};
  const rawMeta = safeData.meta && typeof safeData.meta === 'object' ? safeData.meta : safeData;
  const dedupId = (seen: Set<string>, rawId: unknown, prefix: string): string => {
    let id = sanitizeFirestoreDocId(rawId, prefix);
    while (seen.has(id)) {
      id = generateId(prefix);
    }
    seen.add(id);
    return id;
  };

  const seenAlbumIds = new Set<string>();
  const albums: Album[] =
    Array.isArray(rawMeta.albums) && rawMeta.albums.length
      ? rawMeta.albums
          .filter((a: unknown): a is Record<string, unknown> => Boolean(a && typeof a === 'object'))
          .slice(0, 100)
          .map((a: Record<string, unknown>) => ({
            id: dedupId(seenAlbumIds, a.id, 'album'),
            name: String(a.name || 'Album').slice(0, 80),
            description: a.description ? String(a.description).slice(0, 300) : undefined,
            icon: a.icon ? String(a.icon).slice(0, 12) : '📚',
            color: resolveColorHex(a.color ? String(a.color) : undefined),
          }))
      : fallbackMeta.albums;

  const seenWishMetaIds = new Set<string>();
  const wishlists: WishlistMeta[] =
    Array.isArray(rawMeta.wishlists) && rawMeta.wishlists.length
      ? rawMeta.wishlists
          .filter((w: unknown): w is Record<string, unknown> => Boolean(w && typeof w === 'object'))
          .slice(0, 100)
          .map((w: Record<string, unknown>) => ({
            id: dedupId(seenWishMetaIds, w.id, 'wish'),
            name: String(w.name || 'Wishlist').slice(0, 80),
            description: w.description ? String(w.description).slice(0, 300) : undefined,
            icon: w.icon ? String(w.icon).slice(0, 12) : '⭐',
            color: resolveColorHex(w.color ? String(w.color) : '#f59e0b'),
          }))
      : fallbackMeta.wishlists;

  const seenFolderIds = new Set<string>();
  const deckFolders: DeckFolder[] = Array.isArray(rawMeta.deckFolders)
    ? rawMeta.deckFolders
        .filter((f: unknown): f is Record<string, unknown> => Boolean(f && typeof f === 'object'))
        .slice(0, 100)
        .map((f: Record<string, unknown>) => ({
          id: dedupId(seenFolderIds, f.id, 'folder'),
          name: String(f.name || 'Cartella').slice(0, 80),
          description: f.description ? String(f.description).slice(0, 300) : undefined,
          color: resolveColorHex(f.color ? String(f.color) : '#a855f7'),
        }))
    : fallbackMeta.deckFolders;

  const validAlbumIds = new Set(albums.map((a) => a.id));
  const validWishIds = new Set(wishlists.map((w) => w.id));
  const validFolderIds = new Set(deckFolders.map((f) => f.id));

  const valueHistory: ValueHistoryPoint[] = Array.isArray(rawMeta.valueHistory)
    ? rawMeta.valueHistory
        .filter((p: unknown) => Boolean(p && typeof p === 'object'))
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        .map((p: any) => ({
          date: String(p.date || ''),
          totalValue: Number(p.totalValue ?? p.value ?? 0) || 0,
          totalCards: Number(p.totalCards ?? p.cards ?? 0) || 0,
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
    const priceEur = Math.max(0, Number(c.priceEur ?? c.price ?? 0) || 0);
    const parsedInit = parseFiniteNonNeg(c.initialPrice);
    const parsedPrev = parseFiniteNonNeg(c.previousPriceEur);
    const initPrice = parsedInit !== undefined ? parsedInit : parsedPrev !== undefined ? parsedPrev : priceEur;
    const cmcParsed = parseFiniteNonNeg(c.cmc);
    const rawAlbumId = typeof c.albumId === 'string' ? c.albumId : '';
    const safeAlbumId = validAlbumIds.has(rawAlbumId) ? rawAlbumId : defaultAlbumId;
    return {
      id: dedupId(seenCardIds, c.id, 'card'),
      scryfallId: c.scryfallId || c.scryfall_id || undefined,
      oracleId: c.oracleId || c.oracle_id || undefined,
      name: String(c.name || 'Carta Sconosciuta').slice(0, 200),
      printedName: c.printedName || undefined,
      setCode: String(c.setCode || c.set || '???').toUpperCase(),
      setName: c.setName || c.set_name || undefined,
      collectorNumber: c.collectorNumber || c.collector_number || undefined,
      rarity: c.rarity || 'common',
      typeLine: c.typeLine || c.type_line || c.type || '',
      manaCost: c.manaCost || c.mana_cost || '',
      cmc: cmcParsed !== undefined ? Math.min(100, cmcParsed) : 0,
      colors: Array.isArray(c.colors) ? c.colors.filter((x: unknown) => typeof x === 'string') : [],
      colorIdentity: Array.isArray(c.colorIdentity || c.color_identity)
        ? (c.colorIdentity || c.color_identity).filter((x: unknown) => typeof x === 'string')
        : [],
      oracleText: typeof (c.oracleText || c.oracle_text) === 'string' ? c.oracleText || c.oracle_text : '',
      image: clampScryfallUrl(c.image || c.imageUrl, 600),
      imageBack: clampScryfallUrl(c.imageBack || c.backImageUrl, 600),
      foil: Boolean(c.foil),
      condition: (c.condition as CardRecord['condition']) || 'NM',
      language: c.language || 'IT',
      qty: Math.max(1, Math.min(9999, Math.round(Number(c.qty ?? c.quantity) || 1))),
      priceEur,
      initialPrice: initPrice,
      previousPriceEur: parsedPrev !== undefined ? parsedPrev : initPrice,
      pricesSnapshot: sanitizePricesSnapshot(c.pricesSnapshot ?? c.prices),
      cardmarketUrl: clampCardmarketUrl(c.cardmarketUrl, 600),
      edhrecUrl: clampEdhrecUrl(c.edhrecUrl, 600),
      legalities: c.legalities && typeof c.legalities === 'object' && !Array.isArray(c.legalities) ? c.legalities : undefined,
      albumId: safeAlbumId,
      tags: Array.isArray(c.tags) ? c.tags.filter((t: unknown) => typeof t === 'string').slice(0, 30) : [],
      notes: typeof c.notes === 'string' ? c.notes.slice(0, 1000) : '',
      addedAt: Number(c.addedAt) || Date.now(),
      updatedAt: Date.now(),
    };
  });

  const seenWishIds = new Set<string>();
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const wishlist: WishlistRecord[] = rawWish.map((w: any) => {
    const priceEur = Math.max(0, Number(w.priceEur ?? w.price ?? 0) || 0);
    const parsedInit = parseFiniteNonNeg(w.initialPrice);
    const initPrice = parsedInit !== undefined ? parsedInit : priceEur;
    const targetParsed = parseFiniteNonNeg(w.targetPriceEur);
    const rawWishId = typeof w.wishlistId === 'string' ? w.wishlistId : '';
    const safeWishId = validWishIds.has(rawWishId) ? rawWishId : defaultWishId;
    return {
      id: dedupId(seenWishIds, w.id, 'wish'),
      scryfallId: w.scryfallId || undefined,
      name: String(w.name || 'Carta Wishlist').slice(0, 200),
      printedName: w.printedName || undefined,
      setCode: w.setCode ? String(w.setCode).toUpperCase() : undefined,
      setName: w.setName || undefined,
      collectorNumber: w.collectorNumber || undefined,
      rarity: w.rarity || undefined,
      typeLine: w.typeLine || w.type || undefined,
      manaCost: w.manaCost || undefined,
      cmc: parseFiniteNonNeg(w.cmc),
      colors: Array.isArray(w.colors) ? w.colors.filter((x: unknown) => typeof x === 'string') : [],
      colorIdentity: Array.isArray(w.colorIdentity) ? w.colorIdentity.filter((x: unknown) => typeof x === 'string') : [],
      oracleText: typeof w.oracleText === 'string' ? w.oracleText : undefined,
      image: clampScryfallUrl(w.image || w.imageUrl, 600),
      imageBack: clampScryfallUrl(w.imageBack || w.backImageUrl, 600),
      foil: Boolean(w.foil),
      condition: (w.condition as WishlistRecord['condition']) || 'NM',
      language: w.language || 'IT',
      qty: Math.max(1, Math.min(9999, Math.round(Number(w.qty) || 1))),
      priceEur,
      initialPrice: initPrice,
      targetPriceEur: targetParsed && targetParsed > 0 ? targetParsed : undefined,
      pricesSnapshot: sanitizePricesSnapshot(w.pricesSnapshot ?? w.prices),
      cardmarketUrl: clampCardmarketUrl(w.cardmarketUrl, 600),
      edhrecUrl: clampEdhrecUrl(w.edhrecUrl, 600),
      legalities: w.legalities && typeof w.legalities === 'object' && !Array.isArray(w.legalities) ? w.legalities : undefined,
      tags: Array.isArray(w.tags) ? w.tags.filter((t: unknown) => typeof t === 'string').slice(0, 30) : [],
      wishlistId: safeWishId,
      priority: (w.priority as WishlistRecord['priority']) || 'media',
      notes: typeof w.notes === 'string' ? w.notes.slice(0, 1000) : '',
      addedAt: Number(w.addedAt) || Date.now(),
    };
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
            versionNumber: Math.max(1, Math.round(Number(v.versionNumber) || idx + 1)),
            label: typeof v.label === 'string' ? v.label.slice(0, 80) : undefined,
            note: typeof v.note === 'string' ? v.note.slice(0, 300) : undefined,
            createdAt: Number(v.createdAt) || Date.now(),
            commander: v.commander && typeof v.commander === 'object' ? { ...normalizeV1DeckCard(v.commander, groupMap), qty: 1, isCommander: true } : null,
            partnerCommander: v.partnerCommander && typeof v.partnerCommander === 'object' ? { ...normalizeV1DeckCard(v.partnerCommander, groupMap), qty: 1, isCommander: true } : null,
            mainboard: Array.isArray(v.mainboard) ? v.mainboard.filter((c: unknown) => Boolean(c && typeof c === 'object')).map((c: unknown) => normalizeV1DeckCard(c, groupMap)) : [],
            sideboard: Array.isArray(v.sideboard) ? v.sideboard.filter((c: unknown) => Boolean(c && typeof c === 'object')).map((c: unknown) => normalizeV1DeckCard(c, groupMap)) : [],
            maybeboard: Array.isArray(v.maybeboard) ? v.maybeboard.filter((c: unknown) => Boolean(c && typeof c === 'object')).map((c: unknown) => normalizeV1DeckCard(c, groupMap)) : [],
            totalValueEur: parseFiniteNonNeg(v.totalValueEur),
            summary: v.summary && typeof v.summary === 'object'
              ? {
                  totalCards: Math.max(0, Math.round(Number(v.summary.totalCards) || 0)),
                  added: Array.isArray(v.summary.added) ? v.summary.added.filter((x: unknown) => typeof x === 'string') : [],
                  removed: Array.isArray(v.summary.removed) ? v.summary.removed.filter((x: unknown) => typeof x === 'string') : [],
                  changed: Array.isArray(v.summary.changed) ? v.summary.changed.filter((x: unknown) => typeof x === 'string') : [],
                }
              : undefined,
          }))
      : [];

    const rawFolderId = typeof d.folderId === 'string' ? d.folderId : '';
    return {
      id: dedupId(seenDeckIds, d.id, 'deck'),
      name: String(d.name || 'Mazzo Importato').slice(0, 150),
      format: normalizeV1Format(d.format),
      folderId: validFolderIds.has(rawFolderId) ? rawFolderId : undefined,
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
      createdAt: Number(d.createdAt) || Date.now(),
      updatedAt: Date.now(),
    };
  });

  const rawPs = rawMeta.priceSettings && typeof rawMeta.priceSettings === 'object' ? rawMeta.priceSettings : {};
  const validPriceSource = ['cardmarket_live', 'hybrid', 'tcgplayer'].includes(String(rawPs.priceSource))
    ? (rawPs.priceSource as UserProfileMeta['priceSettings']['priceSource'])
    : DEFAULT_PRICE_SETTINGS.priceSource;
  const rawRate = Number(rawPs.usdToEurRate);
  const safePriceSettings: UserProfileMeta['priceSettings'] = {
    priceSource: validPriceSource,
    usdToEurRate: Number.isFinite(rawRate) && rawRate > 0.1 && rawRate < 10 ? rawRate : DEFAULT_PRICE_SETTINGS.usdToEurRate,
    autoSyncEnabled: typeof rawPs.autoSyncEnabled === 'boolean' ? rawPs.autoSyncEnabled : DEFAULT_PRICE_SETTINGS.autoSyncEnabled,
    autoSyncOnLoad: typeof rawPs.autoSyncOnLoad === 'boolean' ? rawPs.autoSyncOnLoad : undefined,
    lastSyncedAt: Number.isFinite(Number(rawPs.lastSyncedAt)) ? Number(rawPs.lastSyncedAt) : undefined,
    currency: 'EUR',
  };

  const safeMatchHistory = Array.isArray(rawMeta.matchHistory)
    ? rawMeta.matchHistory
        .slice(0, 200)
        .filter((m: unknown) => Boolean(m && typeof m === 'object'))
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        .map((m: any) => ({
          id: sanitizeFirestoreDocId(m.id, 'match'),
          date: Number(m.date) || Date.now(),
          format: String(m.format || 'Commander'),
          players: Array.isArray(m.players)
            ? m.players
                .filter((p: unknown) => Boolean(p && typeof p === 'object'))
                // eslint-disable-next-line @typescript-eslint/no-explicit-any
                .map((p: any) => ({
                  name: String(p.name || 'Giocatore'),
                  deckId: typeof p.deckId === 'string' ? p.deckId : undefined,
                  deckName: typeof p.deckName === 'string' ? p.deckName : undefined,
                  finalLife: Number.isFinite(Number(p.finalLife)) ? Number(p.finalLife) : 0,
                  eliminated: Boolean(p.eliminated),
                }))
            : [],
          winnerName: String(m.winnerName || 'Sconosciuto'),
          winnerDeckId: typeof m.winnerDeckId === 'string' ? m.winnerDeckId : undefined,
          winnerDeckName: typeof m.winnerDeckName === 'string' ? m.winnerDeckName : undefined,
          turns: Math.max(1, Math.round(Number(m.turns) || 1)),
          durationSeconds: Math.max(0, Math.round(Number(m.durationSeconds) || 0)),
          notes: typeof m.notes === 'string' ? m.notes : undefined,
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
  try {
    const fetchDocs = typeof getDocsFromServer === 'function' ? getDocsFromServer : getDocs;
    const decksSnap = await fetchDocs(collection(db, 'users', uid, 'decks'));
    for (const d of decksSnap.docs) {
      const sid = d.data()?.shareId;
      if (typeof sid === 'string' && sid.trim()) {
        shareIds.add(sid.trim());
      }
    }
  } catch {
    // Continue with known share IDs
  }

  for (const sid of shareIds) {
    await deletePublicDeckShareDoc(sid, true);
  }

  await clearUserSubcollection(uid, 'cards');
  await clearUserSubcollection(uid, 'wishlist');
  await clearUserSubcollection(uid, 'decks');

  try {
    await deleteDoc(doc(db, 'user_presence', uid));
  } catch {
    // Presence doc may not exist if telemetry opt-in was never enabled
  }

  try {
    await deleteDoc(doc(db, 'users', uid, 'meta', 'companion'));
  } catch {
    // Companion doc may not exist
  }

  try {
    await deleteDoc(doc(db, 'users', uid, 'meta', 'profile'));
  } catch (err) {
    const code = (err as { code?: string })?.code || '';
    if (code !== 'not-found') throw err;
  }
}

export interface CompanionCloudPayload {
  presetKey: string;
  startingLife: number;
  players: Array<Record<string, unknown>>;
  turnNumber?: number;
  activePlayerIdx?: number;
  cmdDamageReducesLife?: boolean;
  tabletopRotate?: boolean;
  monarchId?: string | null;
  initiativeId?: string | null;
  updatedAt: number;
}

export function subscribeCompanionState(
  uid: string,
  onData: (payload: CompanionCloudPayload | null, fromCache: boolean) => void
): Unsubscribe {
  const ref = doc(db, 'users', uid, 'meta', 'companion');
  return onSnapshot(
    ref,
    { includeMetadataChanges: true },
    (snap) => {
      const fromCache = Boolean(snap.metadata?.fromCache);
      if (!snap.exists()) {
        onData(null, fromCache);
        return;
      }
      const raw = snap.data() as Record<string, unknown>;
      const rawTs = raw.updatedAt as { toMillis?: () => number } | number | undefined;
      const updatedAt =
        rawTs && typeof rawTs === 'object' && typeof rawTs.toMillis === 'function'
          ? rawTs.toMillis()
          : Number(rawTs) || 0;
      onData(
        {
          presetKey: typeof raw.presetKey === 'string' ? raw.presetKey.slice(0, 40) : 'commander',
          startingLife: Math.max(1, Math.min(1000, Math.round(Number(raw.startingLife) || 40))),
          players: Array.isArray(raw.players) ? (raw.players as Array<Record<string, unknown>>).slice(0, 6) : [],
          turnNumber: Number.isFinite(Number(raw.turnNumber)) ? Math.max(1, Math.min(9999, Math.round(Number(raw.turnNumber)))) : 1,
          activePlayerIdx: Number.isFinite(Number(raw.activePlayerIdx)) ? Math.max(0, Math.min(5, Math.round(Number(raw.activePlayerIdx)))) : 0,
          cmdDamageReducesLife: typeof raw.cmdDamageReducesLife === 'boolean' ? raw.cmdDamageReducesLife : true,
          tabletopRotate: typeof raw.tabletopRotate === 'boolean' ? raw.tabletopRotate : false,
          monarchId: typeof raw.monarchId === 'string' ? raw.monarchId.slice(0, 64) : null,
          initiativeId: typeof raw.initiativeId === 'string' ? raw.initiativeId.slice(0, 64) : null,
          updatedAt,
        },
        fromCache
      );
    },
    () => {
      // Non-fatal: Companion remains fully functional offline via localStorage
    }
  );
}

export async function saveCompanionStateCloud(
  uid: string,
  payload: CompanionCloudPayload
): Promise<void> {
  if (!uid || !Array.isArray(payload.players) || payload.players.length === 0) return;
  const safePlayers = payload.players.slice(0, 6).map((p, idx) => {
    const rawCmdDmg =
      p.commanderDamage && typeof p.commanderDamage === 'object' && !Array.isArray(p.commanderDamage)
        ? (p.commanderDamage as Record<string, unknown>)
        : {};
    const cleanCmdDmg: Record<string, number> = {};
    for (const [k, v] of Object.entries(rawCmdDmg).slice(0, 20)) {
      const n = Number(v);
      if (k && k.length <= 64 && Number.isFinite(n) && n >= 0) {
        cleanCmdDmg[k] = Math.min(999, Math.round(n));
      }
    }
    const rawTokens =
      p.tokens && typeof p.tokens === 'object' && !Array.isArray(p.tokens)
        ? (p.tokens as Record<string, unknown>)
        : {};
    const cleanTokens = {
      treasure: Math.max(0, Math.min(999, Math.round(Number(rawTokens.treasure) || 0))),
      clue: Math.max(0, Math.min(999, Math.round(Number(rawTokens.clue) || 0))),
      food: Math.max(0, Math.min(999, Math.round(Number(rawTokens.food) || 0))),
      blood: Math.max(0, Math.min(999, Math.round(Number(rawTokens.blood) || 0))),
      creature: Math.max(0, Math.min(999, Math.round(Number(rawTokens.creature) || 0))),
    };
    return {
      id: clampOptionalString(p.id, 64) || `p_${idx + 1}`,
      name: clampOptionalString(p.name, 60) || `Giocatore ${idx + 1}`,
      color: clampOptionalString(p.color, 40) || '#6366f1',
      life: Math.max(
        -9999,
        Math.min(
          9999,
          Math.round(
            Number.isFinite(Number(p.life))
              ? Number(p.life)
              : Number.isFinite(Number(payload.startingLife))
              ? Number(payload.startingLife)
              : 40
          )
        )
      ),
      poison: Math.max(0, Math.min(999, Math.round(Number(p.poison) || 0))),
      energy: Math.max(0, Math.min(999, Math.round(Number(p.energy) || 0))),
      experience: Math.max(0, Math.min(999, Math.round(Number(p.experience) || 0))),
      commanderTax: Math.max(0, Math.min(99, Math.round(Number(p.commanderTax) || 0))),
      storm: Math.max(0, Math.min(999, Math.round(Number(p.storm) || 0))),
      ascend: Boolean(p.ascend),
      commanderDamage: cleanCmdDmg,
      tokens: cleanTokens,
      deckId: clampOptionalString(p.deckId, 300),
      deckName: clampOptionalString(p.deckName, 200),
      commanderImage: clampScryfallUrl(p.commanderImage, 600),
      friendUid: clampOptionalString(p.friendUid, 128),
    };
  });
  const cleanPayload: CompanionCloudPayload = {
    presetKey: clampOptionalString(payload.presetKey, 40) || 'commander',
    startingLife: Math.max(1, Math.min(1000, Math.round(Number(payload.startingLife) || 40))),
    players: safePlayers,
    turnNumber: Math.max(1, Math.min(9999, Math.round(Number(payload.turnNumber) || 1))),
    activePlayerIdx: Math.max(0, Math.min(Math.max(0, safePlayers.length - 1), Math.round(Number(payload.activePlayerIdx) || 0))),
    cmdDamageReducesLife: Boolean(payload.cmdDamageReducesLife),
    tabletopRotate: Boolean(payload.tabletopRotate),
    monarchId: typeof payload.monarchId === 'string' ? payload.monarchId.slice(0, 64) : null,
    initiativeId: typeof payload.initiativeId === 'string' ? payload.initiativeId.slice(0, 64) : null,
    updatedAt: Math.max(1, Math.round(Number(payload.updatedAt) || Date.now())),
  };
  await setDoc(doc(db, 'users', uid, 'meta', 'companion'), stripUndefined(cleanPayload));
}

export async function getUserCardsCount(uid: string): Promise<number> {
  const snap = await getDocs(collection(db, 'users', uid, 'cards'));
  return snap.size;
}

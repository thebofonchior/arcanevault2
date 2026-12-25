import { getSubtreeIds } from './folderTree';
import { normalizeCardName, sanitizeScryfallImageUrl } from './mtgUtils';
import type { Album, CardRecord, DeckFormat, DeckRecord, WishlistRecord } from '../types/mtg';
import type {
  FriendBundleData,
  FriendDecksIndexPayload,
  FriendSharedCard,
  FriendSharedDeckSummary,
  FriendSharedWishlistItem,
  FriendTradeBinderPayload,
  FriendTradeMatchSummary,
  FriendWishlistPayload,
  FriendshipRecord,
  TradeMatchItem,
} from '../types/friends';

/** Unambiguous uppercase alphanumeric alphabet (excludes 0/O, 1/I/L) */
const FRIEND_CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
export const FRIEND_CODE_REGEX = /^AV-[A-HJ-KM-NP-Z2-9]{4}-[A-HJ-KM-NP-Z2-9]{4}$/;
export const PENDING_INVITE_STORAGE_KEY = 'arcane_vault_pending_friend_invite_v1';
export const MAX_SHARED_CARDS_PER_PAYLOAD = 1500;
export const MAX_SHARED_DECKS_IN_INDEX = 100;
const MAX_PAYLOAD_BYTES = 750 * 1024; // Safe headroom under Firestore 1 MiB document ceiling
const utf8Encoder = new TextEncoder();

export const ALLOWED_FRIEND_FORMATS: DeckFormat[] = [
  'Commander',
  'Standard',
  'Modern',
  'Pioneer',
  'Pauper',
  'Legacy',
  'Vintage',
  'Brawl',
  'Historic Brawl',
  'Duel Commander',
  'Pauper Commander',
  'Premodern',
  'Oathbreaker',
  'Casual',
];

export function generateFriendCode(): string {
  const len = FRIEND_CODE_ALPHABET.length;
  const maxUnbiased = Math.floor(256 / len) * len; // Rejection sampling threshold eliminates modulo bias
  const chars: string[] = [];
  const hasCrypto =
    typeof globalThis.crypto !== 'undefined' && typeof globalThis.crypto.getRandomValues === 'function';
  while (chars.length < 8) {
    const buf = new Uint8Array(16);
    if (hasCrypto) {
      globalThis.crypto.getRandomValues(buf);
    } else {
      for (let i = 0; i < buf.length; i++) {
        buf[i] = Math.floor(Math.random() * 256);
      }
    }
    for (let i = 0; i < buf.length && chars.length < 8; i++) {
      if (buf[i] < maxUnbiased) {
        chars.push(FRIEND_CODE_ALPHABET[buf[i] % len]);
      }
    }
  }
  const raw = chars.join('');
  return `AV-${raw.slice(0, 4)}-${raw.slice(4, 8)}`;
}

export function normalizeFriendCode(input: string): string {
  const cleaned = String(input || '')
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '');
  const body = cleaned.startsWith('AV') && cleaned.length === 10 ? cleaned.slice(2) : cleaned;
  if (body.length === 8) {
    return `AV-${body.slice(0, 4)}-${body.slice(4, 8)}`;
  }
  return String(input || '').trim().toUpperCase();
}

export function isValidFriendCode(code: string): boolean {
  return FRIEND_CODE_REGEX.test(normalizeFriendCode(code));
}

export function buildFriendshipPairId(uidA: string, uidB: string): string {
  const a = String(uidA || '').trim();
  const b = String(uidB || '').trim();
  if (!a || !b || a === b) {
    throw new Error('Impossibile creare una coppia amicizia con UID mancanti o identici.');
  }
  return a < b ? `${a}_${b}` : `${b}_${a}`;
}

export function getSortedUserPair(uidA: string, uidB: string): [string, string] {
  const a = String(uidA || '').trim();
  const b = String(uidB || '').trim();
  return a < b ? [a, b] : [b, a];
}

export function getOtherFriendUid(friendship: FriendshipRecord, myUid: string): string {
  return friendship.users[0] === myUid ? friendship.users[1] : friendship.users[0];
}

export function getOtherFriendName(friendship: FriendshipRecord, myUid: string): string {
  if (friendship.requesterUid === myUid) {
    return friendship.recipientName || 'Collezionista';
  }
  return friendship.requesterName || 'Collezionista';
}

export function buildFriendInviteUrl(code: string, origin?: string): string {
  const normalized = normalizeFriendCode(code);
  const base =
    origin ||
    (typeof window !== 'undefined' && window.location?.origin ? window.location.origin : '');
  return `${base}/friends?invite=${encodeURIComponent(normalized)}`;
}

export function parseInviteCodeFromSearch(search: string): string | null {
  try {
    const params = new URLSearchParams(search);
    const raw = params.get('invite') || params.get('code') || '';
    if (!raw) return null;
    const normalized = normalizeFriendCode(raw);
    return isValidFriendCode(normalized) ? normalized : null;
  } catch {
    return null;
  }
}

const PENDING_INVITE_TTL_MS = 30 * 60 * 1000;

export function readPendingFriendInvite(): string | null {
  const parseStoredInvite = (raw: string | null, storage: Storage | null): string | null => {
    if (!raw) return null;
    try {
      const parsed = JSON.parse(raw) as { code?: string; savedAt?: number };
      if (parsed?.savedAt && Date.now() - parsed.savedAt > PENDING_INVITE_TTL_MS) {
        try {
          storage?.removeItem(PENDING_INVITE_STORAGE_KEY);
        } catch {
          // ignore
        }
        return null;
      }
      if (parsed?.code && isValidFriendCode(parsed.code)) {
        return normalizeFriendCode(parsed.code);
      }
    } catch {
      if (isValidFriendCode(raw)) return normalizeFriendCode(raw);
    }
    return null;
  };
  try {
    if (typeof sessionStorage !== 'undefined') {
      const code = parseStoredInvite(sessionStorage.getItem(PENDING_INVITE_STORAGE_KEY), sessionStorage);
      if (code) return code;
    }
  } catch {
    // ignore
  }
  try {
    if (typeof localStorage !== 'undefined') {
      const code = parseStoredInvite(localStorage.getItem(PENDING_INVITE_STORAGE_KEY), localStorage);
      if (code) return code;
    }
  } catch {
    // ignore
  }
  return null;
}

export function clearPendingFriendInvite(): void {
  try {
    if (typeof sessionStorage !== 'undefined') sessionStorage.removeItem(PENDING_INVITE_STORAGE_KEY);
  } catch {
    // ignore
  }
  try {
    if (typeof localStorage !== 'undefined') localStorage.removeItem(PENDING_INVITE_STORAGE_KEY);
  } catch {
    // ignore
  }
}

/**
 * Resolves the configured Trade Binder album ID with privacy fail-closed parity against `buildTradeBinderPayload`:
 * if the user has albums defined and the explicit `tradeBinderAlbumId` was deleted/missing, returns empty `albumId`
 * instead of silently falling back to `albums[0]` (the private main collection!).
 */
export function resolveEffectiveTradeBinderAlbumId(
  albums: Album[],
  tradeBinderAlbumId = 'album_trades'
): { albumId: string; albumName: string } {
  const requestedId = tradeBinderAlbumId || 'album_trades';
  const explicitAlbum = albums.find((a) => a.id === requestedId);
  if (albums.length > 0 && !explicitAlbum) {
    return { albumId: '', albumName: 'Trade Binder' };
  }
  const albumId = explicitAlbum?.id || requestedId;
  const albumName = (explicitAlbum?.name || 'Trade Binder').trim().slice(0, 80) || 'Trade Binder';
  return { albumId, albumName };
}

function estimatePayloadBytes(obj: unknown): number {
  try {
    return utf8Encoder.encode(JSON.stringify(obj)).byteLength;
  } catch {
    return MAX_PAYLOAD_BYTES + 1;
  }
}

function clampPrice(v: unknown): number {
  const n = Number(v);
  if (!Number.isFinite(n) || n < 0) return 0;
  return Math.min(10_000_000, Math.round(n * 100) / 100);
}

/**
 * Builds a sanitized, privacy-safe Trade Binder snapshot (excludes personal notes, initialPrice, previousPriceEur,
 * oracleText, legalities, and cards outside the chosen trade album).
 */
export function buildTradeBinderPayload(
  ownerUid: string,
  collection: CardRecord[],
  albums: Album[],
  tradeBinderAlbumId = 'album_trades'
): FriendTradeBinderPayload {
  // Privacy fail-closed: if the user has albums defined and the configured tradeBinderAlbumId
  // no longer exists, NEVER silently fall back to albums[0] (`album_main`, private collection)!
  const requestedId = tradeBinderAlbumId || 'album_trades';
  const explicitAlbum = albums.find((a) => a.id === requestedId);
  if (albums.length > 0 && !explicitAlbum) {
    return {
      ownerUid,
      albumName: 'Trade Binder',
      items: [],
      totalCopies: 0,
      truncated: false,
      updatedAt: Date.now(),
    };
  }
  const effectiveAlbumId = explicitAlbum?.id || requestedId;
  const albumName = (explicitAlbum?.name || 'Trade Binder').trim().slice(0, 80) || 'Trade Binder';
  const tradeAlbumTree = albums.length > 0 ? getSubtreeIds(albums, effectiveAlbumId) : new Set([effectiveAlbumId]);

  const matching = collection
    .filter((c) => tradeAlbumTree.has(c.albumId || '') && (c.qty || 0) > 0)
    .sort((a, b) => (b.priceEur || 0) - (a.priceEur || 0) || a.name.localeCompare(b.name));

  const items: FriendSharedCard[] = [];
  let truncated = false;
  let runningBytes = 256;

  for (const c of matching) {
    if (items.length >= MAX_SHARED_CARDS_PER_PAYLOAD) {
      truncated = true;
      break;
    }
    const safeImg = sanitizeScryfallImageUrl(c.image);
    const safeCondition = (typeof c.condition === 'string' ? c.condition.trim().slice(0, 16) : '') || 'NM';
    const entry: FriendSharedCard = {
      id: String(c.id || '').slice(0, 128),
      ...(c.scryfallId ? { scryfallId: String(c.scryfallId).slice(0, 64) } : {}),
      ...(c.oracleId ? { oracleId: String(c.oracleId).slice(0, 64) } : {}),
      name: (c.name || 'Carta').trim().slice(0, 200) || 'Carta',
      ...(c.printedName ? { printedName: String(c.printedName).trim().slice(0, 200) } : {}),
      setCode: ((c.setCode || '???').trim().toUpperCase().slice(0, 20)) || '???',
      ...(c.setName ? { setName: String(c.setName).trim().slice(0, 120) } : {}),
      ...(c.collectorNumber ? { collectorNumber: String(c.collectorNumber).trim().slice(0, 30) } : {}),
      ...(c.rarity ? { rarity: String(c.rarity).trim().slice(0, 30) } : {}),
      ...(c.typeLine ? { typeLine: String(c.typeLine).trim().slice(0, 160) } : {}),
      ...(safeImg ? { image: safeImg.slice(0, 600) } : {}),
      foil: Boolean(c.foil),
      condition: safeCondition as FriendSharedCard['condition'],
      ...(c.language ? { language: String(c.language).trim().toUpperCase().slice(0, 16) } : {}),
      qty: Math.max(1, Math.min(9999, Math.round(Number(c.qty) || 1))),
      priceEur: clampPrice(c.priceEur),
    };
    const entryBytes = estimatePayloadBytes(entry) + 4;
    if (runningBytes + entryBytes > MAX_PAYLOAD_BYTES) {
      truncated = true;
      break;
    }
    runningBytes += entryBytes;
    items.push(entry);
  }

  const totalCopies = Math.min(1_000_000, items.reduce((sum, item) => sum + item.qty, 0));
  return {
    ownerUid,
    albumName,
    items,
    totalCopies,
    truncated,
    updatedAt: Date.now(),
  };
}

/**
 * Builds a sanitized Wishlist snapshot for friends (excludes personal notes, targetPriceEur, and initialPrice).
 */
export function buildWishlistSharePayload(
  ownerUid: string,
  wishlist: WishlistRecord[]
): FriendWishlistPayload {
  const priorityWeight = (p?: string): number => (p === 'alta' ? 0 : p === 'media' ? 1 : 2);
  const sorted = [...wishlist]
    .filter((w) => (w.qty || 0) > 0)
    .sort(
      (a, b) =>
        priorityWeight(a.priority) - priorityWeight(b.priority) ||
        (b.priceEur || 0) - (a.priceEur || 0) ||
        a.name.localeCompare(b.name)
    );

  const items: FriendSharedWishlistItem[] = [];
  let truncated = false;
  let runningBytes = 256;

  for (const w of sorted) {
    if (items.length >= MAX_SHARED_CARDS_PER_PAYLOAD) {
      truncated = true;
      break;
    }
    const safePriority =
      w.priority === 'alta' || w.priority === 'media' || w.priority === 'bassa'
        ? w.priority
        : 'media';
    const safeImg = sanitizeScryfallImageUrl(w.image);
    const safeCondition = (typeof w.condition === 'string' ? w.condition.trim().slice(0, 16) : '') || 'NM';
    const entry: FriendSharedWishlistItem = {
      id: String(w.id || '').slice(0, 128),
      ...(w.scryfallId ? { scryfallId: String(w.scryfallId).slice(0, 64) } : {}),
      name: (w.name || 'Carta').trim().slice(0, 200) || 'Carta',
      ...(w.printedName ? { printedName: String(w.printedName).trim().slice(0, 200) } : {}),
      ...(w.setCode ? { setCode: String(w.setCode).trim().toUpperCase().slice(0, 20) } : {}),
      ...(w.setName ? { setName: String(w.setName).trim().slice(0, 120) } : {}),
      ...(w.collectorNumber ? { collectorNumber: String(w.collectorNumber).trim().slice(0, 30) } : {}),
      ...(w.rarity ? { rarity: String(w.rarity).trim().slice(0, 30) } : {}),
      ...(w.typeLine ? { typeLine: String(w.typeLine).trim().slice(0, 160) } : {}),
      ...(safeImg ? { image: safeImg.slice(0, 600) } : {}),
      ...(w.foil !== undefined ? { foil: Boolean(w.foil) } : {}),
      condition: safeCondition as FriendSharedWishlistItem['condition'],
      ...(w.language ? { language: String(w.language).trim().toUpperCase().slice(0, 16) } : {}),
      qty: Math.max(1, Math.min(9999, Math.round(Number(w.qty) || 1))),
      priceEur: clampPrice(w.priceEur),
      priority: safePriority,
    };
    const entryBytes = estimatePayloadBytes(entry) + 4;
    if (runningBytes + entryBytes > MAX_PAYLOAD_BYTES) {
      truncated = true;
      break;
    }
    runningBytes += entryBytes;
    items.push(entry);
  }

  const totalCopies = Math.min(1_000_000, items.reduce((sum, item) => sum + item.qty, 0));
  return {
    ownerUid,
    items,
    totalCopies,
    truncated,
    updatedAt: Date.now(),
  };
}

export function isDeckVisibleToFriends(deck: DeckRecord): boolean {
  return Boolean(deck.shareWithFriends || deck.isPublic);
}

/** Decks eligible for friend sharing (respects Firestore 300 main / 100 side limits so index & docs always match) */
export function selectEligibleFriendSharedDecks(decks: DeckRecord[]): DeckRecord[] {
  return decks
    .filter(
      (d) =>
        isDeckVisibleToFriends(d) &&
        (d.mainboard || []).length <= 300 &&
        (d.sideboard || []).length <= 100
    )
    .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))
    .slice(0, MAX_SHARED_DECKS_IN_INDEX);
}

export function buildDecksIndexPayload(
  ownerUid: string,
  decks: DeckRecord[]
): FriendDecksIndexPayload {
  const sharedDecks = selectEligibleFriendSharedDecks(decks);

  const safeFinitePrice = (v: unknown): number => {
    const n = Number(v);
    return Number.isFinite(n) && n > 0 ? n : 0;
  };
  const safeDeckQty = (v: unknown): number => {
    const n = Number(v);
    return Number.isFinite(n) && n > 0 ? Math.max(1, Math.min(9999, Math.round(n))) : 1;
  };

  const summaries: FriendSharedDeckSummary[] = sharedDecks.map((d) => {
    const cmdCount = (d.commander ? 1 : 0) + (d.partnerCommander ? 1 : 0);
    const mainCount = (d.mainboard || []).reduce((s, c) => s + safeDeckQty(c.qty), 0);
    const totalCards = Math.round(cmdCount + mainCount);
    const estimatedValueEur = clampPrice(
      safeFinitePrice(d.commander?.priceEur) +
        safeFinitePrice(d.partnerCommander?.priceEur) +
        [...(d.mainboard || []), ...(d.sideboard || [])].reduce(
          (s, c) => s + safeFinitePrice(c.priceEur) * safeDeckQty(c.qty),
          0
        )
    );
    const safeCover = sanitizeScryfallImageUrl(d.coverImage || d.commander?.image || d.mainboard?.[0]?.image);
    const safeCmdImg = sanitizeScryfallImageUrl(d.commander?.image);
    let dedupColors =
      Array.isArray(d.colorIdentity) && d.colorIdentity.length > 0
        ? Array.from(new Set(d.colorIdentity.filter((c) => ['W', 'U', 'B', 'R', 'G'].includes(c)))).slice(0, 5)
        : undefined;
    if (!dedupColors || dedupColors.length === 0) {
      const derived = new Set<string>();
      const sources =
        d.commander || d.partnerCommander
          ? [
              ...(d.commander ? [d.commander] : []),
              ...(d.format !== 'Oathbreaker' && d.partnerCommander ? [d.partnerCommander] : []),
            ]
          : d.mainboard || [];
      for (const card of sources) {
        for (const c of card.colorIdentity || card.colors || []) {
          if (['W', 'U', 'B', 'R', 'G'].includes(c)) derived.add(c);
        }
      }
      if (derived.size > 0) {
        dedupColors = ['W', 'U', 'B', 'R', 'G'].filter((c) => derived.has(c));
      }
    }
    const rawUpdated = Number(d.updatedAt);
    const safeUpdatedAt =
      Number.isFinite(rawUpdated) && rawUpdated >= 0
        ? Math.min(8_640_000_000_000_000, Math.round(rawUpdated))
        : Date.now();
    const safeFormat: DeckFormat = d.format
      ? ALLOWED_FRIEND_FORMATS.includes(d.format)
        ? d.format
        : 'Casual'
      : 'Commander';
    return {
      id: String(d.id).slice(0, 128),
      name: (d.name || 'Mazzo').trim().slice(0, 150) || 'Mazzo',
      format: safeFormat,
      ...(d.description ? { description: String(d.description).trim().slice(0, 400) } : {}),
      ...(safeCover ? { coverImage: safeCover.slice(0, 600) } : {}),
      ...(dedupColors ? { colorIdentity: dedupColors } : {}),
      ...(d.commander?.name ? { commanderName: String(d.commander.name).slice(0, 200) } : {}),
      ...(safeCmdImg ? { commanderImage: safeCmdImg.slice(0, 600) } : {}),
      ...(d.partnerCommander?.name ? { partnerCommanderName: String(d.partnerCommander.name).slice(0, 200) } : {}),
      totalCards: Math.max(0, Math.min(9999, totalCards)),
      estimatedValueEur,
      isPublic: Boolean(d.isPublic),
      ...(d.isPublic && d.shareId ? { shareId: String(d.shareId).slice(0, 64) } : {}),
      updatedAt: safeUpdatedAt,
    };
  });

  return {
    ownerUid,
    decks: summaries,
    updatedAt: Date.now(),
  };
}

function getCanonicalCardKey(name: string): string {
  const full = normalizeCardName(name);
  if (!full) return '';
  if (full.includes('//')) {
    const front = full.split('//')[0].trim();
    if (front) return front;
  }
  return full;
}

function isExactPrintMatch(
  wish: { setCode?: string; foil?: boolean; collectorNumber?: string },
  card: { setCode?: string; foil?: boolean; collectorNumber?: string }
): boolean {
  const wishSet = (wish.setCode || '').trim().toUpperCase();
  const cardSet = (card.setCode || '').trim().toUpperCase();
  if (!wishSet || wishSet === '???' || !cardSet || cardSet === '???') return false;
  if (wishSet !== cardSet) return false;
  if (wish.foil !== undefined && Boolean(wish.foil) !== Boolean(card.foil)) return false;
  const normCn = (v?: string) => (v || '').trim().toLowerCase().replace(/^0+(?=\d)/, '').replace(/[★☆†‡]+$/, '');
  const wishCn = normCn(wish.collectorNumber);
  const cardCn = normCn(card.collectorNumber);
  if (wishCn && cardCn && wishCn !== cardCn) return false;
  return true;
}

function priorityRank(p?: string): number {
  if (p === 'alta') return 0;
  if (p === 'media') return 1;
  return 2;
}

interface IndexedWishGroup<T> {
  wish: T;
  wishes: T[];
  totalWantedQty: number;
}

function indexWishlistByKey<
  T extends { name: string; qty?: number; priority?: string }
>(list: T[]): Map<string, IndexedWishGroup<T>> {
  const map = new Map<string, IndexedWishGroup<T>>();
  for (const w of list) {
    const rawQty = Number(w.qty);
    if (!Number.isFinite(rawQty) || rawQty <= 0) continue;
    const qty = Math.max(1, Math.min(9999, Math.round(rawQty)));
    const k = getCanonicalCardKey(w.name);
    if (!k) continue;
    const existing = map.get(k);
    if (!existing) {
      map.set(k, { wish: w, wishes: [w], totalWantedQty: qty });
    } else {
      existing.totalWantedQty += qty;
      existing.wishes.push(w);
      if (priorityRank(w.priority) < priorityRank(existing.wish.priority)) {
        existing.wish = w;
      }
    }
  }
  return map;
}

function computeFriendTradeMatchesWithIndexes(params: {
  friendUid: string;
  friendName: string;
  myWishByKey: Map<string, IndexedWishGroup<WishlistRecord>>;
  myTradeBinder: CardRecord[];
  friendTradeBinder?: FriendSharedCard[] | null;
  friendWishlist?: FriendSharedWishlistItem[] | null;
}): FriendTradeMatchSummary {
  const {
    friendUid,
    friendName,
    myWishByKey,
    myTradeBinder,
    friendTradeBinder,
    friendWishlist,
  } = params;

  const friendHasByDedup = new Map<string, TradeMatchItem>();
  for (const fc of friendTradeBinder || []) {
    const fcRawQty = Number(fc.qty);
    if (!Number.isFinite(fcRawQty) || fcRawQty <= 0) continue;
    const fcQty = Math.max(1, Math.min(9999, Math.round(fcRawQty)));
    const matchedKey = getCanonicalCardKey(fc.name);
    const matchedEntry = matchedKey ? myWishByKey.get(matchedKey) : undefined;
    if (!matchedEntry) continue;
    const { wish: matchedWish, wishes: matchedWishes, totalWantedQty } = matchedEntry;
    const exactMatchWish = matchedWishes.find((w) => isExactPrintMatch(w, fc));
    const displayWish = exactMatchWish || matchedWish;
    const normCn = (fc.collectorNumber || '').trim().toLowerCase();
    const dedupKey = `${matchedKey}|${(fc.setCode || '').trim().toUpperCase()}|${normCn}|${fc.foil ? '1' : '0'}|${(fc.condition || '').trim().toUpperCase()}|${(fc.language || '').trim().toUpperCase()}`;
    const incomingPrice = clampPrice(fc.priceEur) || (exactMatchWish ? clampPrice(displayWish.priceEur) : 0);
    const existingItem = friendHasByDedup.get(dedupKey);
    if (existingItem) {
      existingItem.availableQty += fcQty;
      if (existingItem.priceEur <= 0 && incomingPrice > 0) existingItem.priceEur = incomingPrice;
      if (!existingItem.image && (fc.image || displayWish.image)) {
        existingItem.image = fc.image || displayWish.image;
      }
      continue;
    }

    friendHasByDedup.set(dedupKey, {
      normalizedName: matchedKey,
      cardName: fc.name,
      printedName: fc.printedName || displayWish.printedName,
      image: fc.image || displayWish.image,
      setCode: fc.setCode,
      setName: fc.setName,
      collectorNumber: fc.collectorNumber,
      foil: fc.foil,
      condition: fc.condition,
      language: fc.language,
      availableQty: fcQty,
      wantedQty: totalWantedQty,
      priceEur: incomingPrice,
      priority: displayWish.priority,
      targetPriceEur: displayWish.targetPriceEur,
      exactPrintMatch: Boolean(exactMatchWish),
    });
  }
  const friendHasForMe: TradeMatchItem[] = Array.from(friendHasByDedup.values());

  // 2. Cards I have in my Trade Binder that match friend's Wishlist (summing wantedQty across duplicate rows)
  const friendWishByKey = indexWishlistByKey(friendWishlist || []);

  const iHaveByDedup = new Map<string, TradeMatchItem>();
  if (friendWishByKey.size > 0) {
    for (const mc of myTradeBinder) {
      const mcRawQty = Number(mc.qty);
      if (!Number.isFinite(mcRawQty) || mcRawQty <= 0) continue;
      const mcQty = Math.max(1, Math.min(9999, Math.round(mcRawQty)));
      const matchedKey = getCanonicalCardKey(mc.name);
      const matchedEntry = matchedKey ? friendWishByKey.get(matchedKey) : undefined;
      if (!matchedEntry) continue;
      const { wish: matchedWish, wishes: matchedWishes, totalWantedQty } = matchedEntry;
      const exactMatchWish = matchedWishes.find((w) => isExactPrintMatch(w, mc));
      const displayWish = exactMatchWish || matchedWish;
      const normCn = (mc.collectorNumber || '').trim().toLowerCase();
      const dedupKey = `${matchedKey}|${(mc.setCode || '').trim().toUpperCase()}|${normCn}|${mc.foil ? '1' : '0'}|${(mc.condition || '').trim().toUpperCase()}|${(mc.language || '').trim().toUpperCase()}`;
      const incomingPrice = clampPrice(mc.priceEur) || (exactMatchWish ? clampPrice(displayWish.priceEur) : 0);
      const existingItem = iHaveByDedup.get(dedupKey);
      if (existingItem) {
        existingItem.availableQty += mcQty;
        if (existingItem.priceEur <= 0 && incomingPrice > 0) existingItem.priceEur = incomingPrice;
        if (!existingItem.image && (mc.image || displayWish.image)) {
          existingItem.image = mc.image || displayWish.image;
        }
        continue;
      }

      iHaveByDedup.set(dedupKey, {
        normalizedName: matchedKey,
        cardName: mc.name,
        printedName: mc.printedName || displayWish.printedName,
        image: mc.image || displayWish.image,
        setCode: mc.setCode,
        setName: mc.setName,
        collectorNumber: mc.collectorNumber,
        foil: mc.foil,
        condition: mc.condition,
        language: mc.language,
        availableQty: mcQty,
        wantedQty: totalWantedQty,
        priceEur: incomingPrice,
        priority: displayWish.priority,
        exactPrintMatch: Boolean(exactMatchWish),
      });
    }
  }
  const iHaveForFriend: TradeMatchItem[] = Array.from(iHaveByDedup.values());

  // Strict weak ordering: compute a single canonical sort price per (priority, exactPrintMatch, normalizedName) group
  // so cross-card comparisons are 100% transitive while keeping cheapest non-exact printings first within each card!
  const sortTradeMatchList = (list: TradeMatchItem[]): void => {
    const groupKey = (m: TradeMatchItem) =>
      `${priorityRank(m.priority)}|${m.exactPrintMatch ? '1' : '0'}|${m.normalizedName}`;
    const canonicalPriceByGroup = new Map<string, number>();
    for (const item of list) {
      const gk = groupKey(item);
      const prev = canonicalPriceByGroup.get(gk);
      if (prev === undefined) {
        canonicalPriceByGroup.set(gk, item.priceEur);
      } else if (!item.exactPrintMatch) {
        if (item.priceEur < prev) canonicalPriceByGroup.set(gk, item.priceEur);
      } else if (item.priceEur > prev) {
        canonicalPriceByGroup.set(gk, item.priceEur);
      }
    }
    list.sort((a, b) => {
      const prioDiff = priorityRank(a.priority) - priorityRank(b.priority);
      if (prioDiff !== 0) return prioDiff;
      const exactDiff = Number(Boolean(b.exactPrintMatch)) - Number(Boolean(a.exactPrintMatch));
      if (exactDiff !== 0) return exactDiff;
      const groupPriceA = canonicalPriceByGroup.get(groupKey(a)) ?? a.priceEur;
      const groupPriceB = canonicalPriceByGroup.get(groupKey(b)) ?? b.priceEur;
      if (groupPriceB !== groupPriceA) return groupPriceB - groupPriceA;
      const nameGroupDiff = a.normalizedName.localeCompare(b.normalizedName);
      if (nameGroupDiff !== 0) return nameGroupDiff;
      // Within the same card group: cheapest printing first for non-exact matches, highest first for exact
      const intraPriceDiff = !a.exactPrintMatch ? a.priceEur - b.priceEur : b.priceEur - a.priceEur;
      if (intraPriceDiff !== 0) return intraPriceDiff;
      return a.cardName.localeCompare(b.cardName);
    });
  };

  sortTradeMatchList(friendHasForMe);
  sortTradeMatchList(iHaveForFriend);

  const totalValueFriendHasEur = computeCappedTradeMatchesTotalEur(friendHasForMe);
  const totalValueIHaveEur = computeCappedTradeMatchesTotalEur(iHaveForFriend);

  return {
    friendUid,
    friendName,
    friendHasForMe,
    iHaveForFriend,
    totalValueFriendHasEur,
    totalValueIHaveEur,
    isMutualMatch: friendHasForMe.length > 0 && iHaveForFriend.length > 0,
  };
}

/**
 * Computes two-way trade matches between the current user's Trade Binder / Wishlist
 * and a single friend's shared Trade Binder / Wishlist.
 */
export function computeFriendTradeMatches(params: {
  friendUid: string;
  friendName: string;
  myTradeBinder: CardRecord[];
  myWishlist: WishlistRecord[];
  friendTradeBinder?: FriendSharedCard[] | null;
  friendWishlist?: FriendSharedWishlistItem[] | null;
}): FriendTradeMatchSummary {
  return computeFriendTradeMatchesWithIndexes({
    friendUid: params.friendUid,
    friendName: params.friendName,
    myWishByKey: indexWishlistByKey(params.myWishlist),
    myTradeBinder: params.myTradeBinder,
    friendTradeBinder: params.friendTradeBinder,
    friendWishlist: params.friendWishlist,
  });
}

export function computeAllTradeMatches(params: {
  myUid: string;
  acceptedFriendships: FriendshipRecord[];
  friendBundles: Record<string, FriendBundleData>;
  myTradeBinder: CardRecord[];
  myWishlist: WishlistRecord[];
}): FriendTradeMatchSummary[] {
  const myWishByKey = indexWishlistByKey(params.myWishlist);
  const results: FriendTradeMatchSummary[] = [];
  for (const fs of params.acceptedFriendships) {
    const fUid = getOtherFriendUid(fs, params.myUid);
    if (!Object.hasOwn(params.friendBundles, fUid)) continue;
    const bundle = params.friendBundles[fUid];
    if (!bundle) continue;
    const friendName = bundle.profile?.displayName || getOtherFriendName(fs, params.myUid);
    const summary = computeFriendTradeMatchesWithIndexes({
      friendUid: fUid,
      friendName,
      myWishByKey,
      myTradeBinder: params.myTradeBinder,
      friendTradeBinder: bundle.profile?.shareTradeBinder ? bundle.tradeBinder?.items : [],
      friendWishlist: bundle.profile?.shareWishlist ? bundle.wishlist?.items : [],
    });
    if (summary.friendHasForMe.length > 0 || summary.iHaveForFriend.length > 0) {
      results.push(summary);
    }
  }
  results.sort(
    (a, b) =>
      Number(b.isMutualMatch) - Number(a.isMutualMatch) ||
      b.friendHasForMe.length + b.iHaveForFriend.length - (a.friendHasForMe.length + a.iHaveForFriend.length) ||
      b.totalValueFriendHasEur + b.totalValueIHaveEur - (a.totalValueFriendHasEur + a.totalValueIHaveEur)
  );
  return results;
}

/** Caps counted copies per canonical card name to `wantedQty` across multiple printings & DFC name variants so EUR total never overcounts */
export function computeCappedTradeMatchesTotalEur(items: TradeMatchItem[]): number {
  const remainingNeed = new Map<string, number>();
  let total = 0;
  for (const m of items) {
    const canonicalKey = getCanonicalCardKey(m.normalizedName || m.cardName);
    if (!canonicalKey) continue;
    const safeWanted = Number.isFinite(Number(m.wantedQty)) ? Math.max(0, Number(m.wantedQty)) : 0;
    const safeAvail = Number.isFinite(Number(m.availableQty)) ? Math.max(0, Number(m.availableQty)) : 0;
    const need = remainingNeed.has(canonicalKey)
      ? remainingNeed.get(canonicalKey)!
      : safeWanted;
    if (need <= 0) continue;
    const take = Math.min(safeAvail, need);
    total += clampPrice(m.priceEur) * take;
    remainingNeed.set(canonicalKey, need - take);
  }
  return Math.round(total * 100) / 100;
}

/** Deterministic lightweight fingerprint used to debounce automatic snapshot sync */
export function computeTradeBinderFingerprint(
  collection: CardRecord[],
  albums: Album[],
  tradeBinderAlbumId: string
): string {
  const { albumId: effectiveAlbumId, albumName } = resolveEffectiveTradeBinderAlbumId(
    albums,
    tradeBinderAlbumId
  );
  const parts = effectiveAlbumId
    ? collection
        .filter((c) => c.albumId === effectiveAlbumId && (c.qty || 0) > 0)
        .map(
          (c) =>
            `${c.id}:${c.name}:${c.printedName || ''}:${c.setCode}:${c.collectorNumber || ''}:${c.language || ''}:${c.qty}:${c.foil ? 1 : 0}:${c.condition}:${Math.round((c.priceEur || 0) * 100)}:${c.image || ''}`
        )
        .sort()
    : [];
  return `${effectiveAlbumId}|${albumName}|${parts.join('|')}`;
}

export function computeWishlistFingerprint(wishlist: WishlistRecord[]): string {
  const parts = wishlist
    .filter((w) => (w.qty || 0) > 0)
    .map(
      (w) =>
        `${w.id}:${w.name}:${w.printedName || ''}:${w.setCode || ''}:${w.collectorNumber || ''}:${w.condition || ''}:${w.language || ''}:${w.qty}:${w.foil ? 1 : 0}:${w.priority || 'media'}:${Math.round((w.priceEur || 0) * 100)}:${w.image || ''}`
    )
    .sort();
  return parts.join('|');
}

export function computeSharedDecksFingerprint(decks: DeckRecord[], ownerName: string): string {
  const parts = selectEligibleFriendSharedDecks(decks)
    .map(
      (d) =>
        `${d.id}:${d.name}:${d.format}:${d.updatedAt}:${d.isPublic ? 1 : 0}:${d.shareWithFriends ? 1 : 0}:${(d.mainboard || []).length}:${(d.sideboard || []).length}`
    )
    .sort();
  return `${ownerName}|${parts.join('|')}`;
}

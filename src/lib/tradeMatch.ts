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
export const FRIEND_CODE_REGEX = /^AV-[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}$/;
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
  'Oathbreaker',
  'Casual',
];

export function generateFriendCode(): string {
  const bytes = new Uint8Array(8);
  if (typeof globalThis.crypto !== 'undefined' && typeof globalThis.crypto.getRandomValues === 'function') {
    globalThis.crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i++) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }
  let raw = '';
  for (let i = 0; i < 8; i++) {
    raw += FRIEND_CODE_ALPHABET[bytes[i] % FRIEND_CODE_ALPHABET.length];
  }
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
  try {
    if (typeof sessionStorage !== 'undefined') {
      const ss = sessionStorage.getItem(PENDING_INVITE_STORAGE_KEY);
      if (ss && isValidFriendCode(ss)) return normalizeFriendCode(ss);
    }
  } catch {
    // ignore
  }
  try {
    if (typeof localStorage !== 'undefined') {
      const raw = localStorage.getItem(PENDING_INVITE_STORAGE_KEY);
      if (raw) {
        try {
          const parsed = JSON.parse(raw) as { code?: string; savedAt?: number };
          if (parsed?.savedAt && Date.now() - parsed.savedAt > PENDING_INVITE_TTL_MS) {
            try {
              localStorage.removeItem(PENDING_INVITE_STORAGE_KEY);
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
      }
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

/** Resolves a valid Trade Binder album ID, falling back gracefully if a custom album was deleted */
export function resolveEffectiveTradeBinderAlbumId(
  albums: Album[],
  tradeBinderAlbumId = 'album_trades'
): { albumId: string; albumName: string } {
  const targetAlbum =
    albums.find((a) => a.id === tradeBinderAlbumId) ||
    albums.find((a) => a.id === 'album_trades') ||
    albums[0];
  const albumId = targetAlbum?.id || 'album_trades';
  const albumName = (targetAlbum?.name || 'Trade Binder').trim().slice(0, 80) || 'Trade Binder';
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
  const { albumId: effectiveAlbumId, albumName } = resolveEffectiveTradeBinderAlbumId(
    albums,
    tradeBinderAlbumId
  );

  const matching = collection
    .filter((c) => c.albumId === effectiveAlbumId && (c.qty || 0) > 0)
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

  const summaries: FriendSharedDeckSummary[] = sharedDecks.map((d) => {
    const cmdCount = (d.commander ? 1 : 0) + (d.partnerCommander ? 1 : 0);
    const mainCount = (d.mainboard || []).reduce((s, c) => s + Math.max(1, Math.round(Number(c.qty) || 1)), 0);
    const totalCards = Math.round(cmdCount + mainCount);
    const estimatedValueEur = clampPrice(
      (d.commander?.priceEur || 0) +
        (d.partnerCommander?.priceEur || 0) +
        [...(d.mainboard || []), ...(d.sideboard || [])].reduce(
          (s, c) => s + (c.priceEur || 0) * Math.max(1, Math.round(Number(c.qty) || 1)),
          0
        )
    );
    const safeCover = sanitizeScryfallImageUrl(d.coverImage || d.commander?.image || d.mainboard?.[0]?.image);
    const safeCmdImg = sanitizeScryfallImageUrl(d.commander?.image);
    const dedupColors = Array.isArray(d.colorIdentity)
      ? Array.from(new Set(d.colorIdentity.filter((c) => ['W', 'U', 'B', 'R', 'G'].includes(c)))).slice(0, 5)
      : undefined;
    const rawUpdated = Number(d.updatedAt);
    const safeUpdatedAt = Number.isFinite(rawUpdated) && rawUpdated >= 0 ? rawUpdated : Date.now();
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
  const wishCn = (wish.collectorNumber || '').trim().toLowerCase();
  const cardCn = (card.collectorNumber || '').trim().toLowerCase();
  if (wishCn && cardCn && wishCn !== cardCn) return false;
  return true;
}

function priorityRank(p?: string): number {
  if (p === 'alta') return 0;
  if (p === 'media') return 1;
  return 2;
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
  const {
    friendUid,
    friendName,
    myTradeBinder,
    myWishlist,
    friendTradeBinder,
    friendWishlist,
  } = params;

  // 1. Cards friend has in Trade Binder that match my Wishlist (summing wantedQty across wishlists)
  const myWishByKey = new Map<string, { wish: WishlistRecord; totalWantedQty: number }>();
  for (const w of myWishlist) {
    const qty = Math.max(1, Math.round(Number(w.qty) || 1));
    const k = getCanonicalCardKey(w.name);
    if (!k) continue;
    const existing = myWishByKey.get(k);
    if (!existing) {
      myWishByKey.set(k, { wish: w, totalWantedQty: qty });
    } else {
      existing.totalWantedQty += qty;
      if (priorityRank(w.priority) < priorityRank(existing.wish.priority)) {
        existing.wish = w;
      }
    }
  }

  const friendHasByDedup = new Map<string, TradeMatchItem>();
  for (const fc of friendTradeBinder || []) {
    if ((fc.qty || 0) <= 0) continue;
    const matchedKey = getCanonicalCardKey(fc.name);
    const matchedEntry = matchedKey ? myWishByKey.get(matchedKey) : undefined;
    if (!matchedEntry) continue;
    const { wish: matchedWish, totalWantedQty } = matchedEntry;
    const dedupKey = `${matchedKey}|${(fc.setCode || '').toUpperCase()}|${fc.collectorNumber || ''}|${fc.foil ? '1' : '0'}|${fc.condition || ''}|${(fc.language || '').toUpperCase()}`;
    const existingItem = friendHasByDedup.get(dedupKey);
    if (existingItem) {
      existingItem.availableQty += Math.max(1, Math.round(Number(fc.qty) || 1));
      continue;
    }

    friendHasByDedup.set(dedupKey, {
      normalizedName: matchedKey,
      cardName: fc.name,
      printedName: fc.printedName || matchedWish.printedName,
      image: fc.image || matchedWish.image,
      setCode: fc.setCode,
      setName: fc.setName,
      collectorNumber: fc.collectorNumber,
      foil: fc.foil,
      condition: fc.condition,
      language: fc.language,
      availableQty: Math.max(1, Math.round(Number(fc.qty) || 1)),
      wantedQty: totalWantedQty,
      priceEur: fc.priceEur || matchedWish.priceEur || 0,
      priority: matchedWish.priority,
      targetPriceEur: matchedWish.targetPriceEur,
      exactPrintMatch: isExactPrintMatch(matchedWish, fc),
    });
  }
  const friendHasForMe: TradeMatchItem[] = Array.from(friendHasByDedup.values());

  // 2. Cards I have in my Trade Binder that match friend's Wishlist (summing wantedQty across duplicate rows)
  const friendWishByKey = new Map<string, { wish: FriendSharedWishlistItem; totalWantedQty: number }>();
  for (const fw of friendWishlist || []) {
    const qty = Math.max(1, Math.round(Number(fw.qty) || 1));
    const k = getCanonicalCardKey(fw.name);
    if (!k) continue;
    const existing = friendWishByKey.get(k);
    if (!existing) {
      friendWishByKey.set(k, { wish: fw, totalWantedQty: qty });
    } else {
      existing.totalWantedQty += qty;
      if (priorityRank(fw.priority) < priorityRank(existing.wish.priority)) {
        existing.wish = fw;
      }
    }
  }

  const iHaveByDedup = new Map<string, TradeMatchItem>();
  for (const mc of myTradeBinder) {
    if ((mc.qty || 0) <= 0) continue;
    const matchedKey = getCanonicalCardKey(mc.name);
    const matchedEntry = matchedKey ? friendWishByKey.get(matchedKey) : undefined;
    if (!matchedEntry) continue;
    const { wish: matchedWish, totalWantedQty } = matchedEntry;
    const dedupKey = `${matchedKey}|${(mc.setCode || '').toUpperCase()}|${mc.collectorNumber || ''}|${mc.foil ? '1' : '0'}|${mc.condition || ''}|${(mc.language || '').toUpperCase()}`;
    const existingItem = iHaveByDedup.get(dedupKey);
    if (existingItem) {
      existingItem.availableQty += Math.max(1, Math.round(Number(mc.qty) || 1));
      continue;
    }

    iHaveByDedup.set(dedupKey, {
      normalizedName: matchedKey,
      cardName: mc.name,
      printedName: mc.printedName || matchedWish.printedName,
      image: mc.image || matchedWish.image,
      setCode: mc.setCode,
      setName: mc.setName,
      collectorNumber: mc.collectorNumber,
      foil: mc.foil,
      condition: mc.condition,
      language: mc.language,
      availableQty: Math.max(1, Math.round(Number(mc.qty) || 1)),
      wantedQty: totalWantedQty,
      priceEur: mc.priceEur || matchedWish.priceEur || 0,
      priority: matchedWish.priority,
      exactPrintMatch: isExactPrintMatch(matchedWish, mc),
    });
  }
  const iHaveForFriend: TradeMatchItem[] = Array.from(iHaveByDedup.values());

  const sortMatches = (a: TradeMatchItem, b: TradeMatchItem) =>
    priorityRank(a.priority) - priorityRank(b.priority) ||
    Number(Boolean(b.exactPrintMatch)) - Number(Boolean(a.exactPrintMatch)) ||
    b.priceEur - a.priceEur ||
    a.cardName.localeCompare(b.cardName);

  friendHasForMe.sort(sortMatches);
  iHaveForFriend.sort(sortMatches);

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

export function computeAllTradeMatches(params: {
  myUid: string;
  acceptedFriendships: FriendshipRecord[];
  friendBundles: Record<string, FriendBundleData>;
  myTradeBinder: CardRecord[];
  myWishlist: WishlistRecord[];
}): FriendTradeMatchSummary[] {
  const results: FriendTradeMatchSummary[] = [];
  for (const fs of params.acceptedFriendships) {
    const fUid = getOtherFriendUid(fs, params.myUid);
    const bundle = params.friendBundles[fUid];
    if (!bundle) continue;
    const friendName = bundle.profile?.displayName || getOtherFriendName(fs, params.myUid);
    const summary = computeFriendTradeMatches({
      friendUid: fUid,
      friendName,
      myTradeBinder: params.myTradeBinder,
      myWishlist: params.myWishlist,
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
    const need = remainingNeed.has(canonicalKey)
      ? remainingNeed.get(canonicalKey)!
      : Math.max(0, m.wantedQty);
    if (need <= 0) continue;
    const take = Math.min(Math.max(0, m.availableQty), need);
    total += (m.priceEur || 0) * take;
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
  const parts = collection
    .filter((c) => c.albumId === effectiveAlbumId && (c.qty || 0) > 0)
    .map(
      (c) =>
        `${c.id}:${c.name}:${c.printedName || ''}:${c.setCode}:${c.collectorNumber || ''}:${c.language || ''}:${c.qty}:${c.foil ? 1 : 0}:${c.condition}:${Math.round((c.priceEur || 0) * 100)}:${c.image || ''}`
    )
    .sort();
  return `${effectiveAlbumId}|${albumName}|${parts.join('|')}`;
}

export function computeWishlistFingerprint(wishlist: WishlistRecord[]): string {
  const parts = wishlist
    .filter((w) => (w.qty || 0) > 0)
    .map(
      (w) =>
        `${w.id}:${w.name}:${w.printedName || ''}:${w.setCode || ''}:${w.condition || ''}:${w.language || ''}:${w.qty}:${w.foil ? 1 : 0}:${w.priority || 'media'}:${Math.round((w.priceEur || 0) * 100)}:${w.image || ''}`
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

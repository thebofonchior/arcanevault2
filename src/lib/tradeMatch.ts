import { normalizeCardName, sanitizeHttpsUrl } from './mtgUtils';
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
  const targetAlbum =
    albums.find((a) => a.id === tradeBinderAlbumId) ||
    albums.find((a) => a.id === 'album_trades');
  const effectiveAlbumId = targetAlbum?.id || tradeBinderAlbumId || 'album_trades';
  const albumName = (targetAlbum?.name || 'Trade Binder').trim().slice(0, 80) || 'Trade Binder';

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
      ...(sanitizeHttpsUrl(c.image) ? { image: sanitizeHttpsUrl(c.image)!.slice(0, 600) } : {}),
      foil: Boolean(c.foil),
      condition: c.condition || 'NM',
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

  const totalCopies = items.reduce((sum, item) => sum + item.qty, 0);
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
    const entry: FriendSharedWishlistItem = {
      id: String(w.id || '').slice(0, 128),
      ...(w.scryfallId ? { scryfallId: String(w.scryfallId).slice(0, 64) } : {}),
      name: (w.name || 'Carta').trim().slice(0, 200) || 'Carta',
      ...(w.printedName ? { printedName: String(w.printedName).trim().slice(0, 200) } : {}),
      ...(w.setCode ? { setCode: String(w.setCode).trim().toUpperCase().slice(0, 20) } : {}),
      ...(w.setName ? { setName: String(w.setName).trim().slice(0, 120) } : {}),
      ...(w.rarity ? { rarity: String(w.rarity).trim().slice(0, 30) } : {}),
      ...(w.typeLine ? { typeLine: String(w.typeLine).trim().slice(0, 160) } : {}),
      ...(sanitizeHttpsUrl(w.image) ? { image: sanitizeHttpsUrl(w.image)!.slice(0, 600) } : {}),
      ...(w.foil !== undefined ? { foil: Boolean(w.foil) } : {}),
      condition: w.condition || 'NM',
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

  const totalCopies = items.reduce((sum, item) => sum + item.qty, 0);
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

export function buildDecksIndexPayload(
  ownerUid: string,
  decks: DeckRecord[]
): FriendDecksIndexPayload {
  const sharedDecks = decks
    .filter(isDeckVisibleToFriends)
    .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))
    .slice(0, MAX_SHARED_DECKS_IN_INDEX);

  const summaries: FriendSharedDeckSummary[] = sharedDecks.map((d) => {
    const cmdCount = (d.commander ? 1 : 0) + (d.partnerCommander ? 1 : 0);
    const mainCount = (d.mainboard || []).reduce((s, c) => s + (c.qty || 1), 0);
    const totalCards = cmdCount + mainCount;
    const estimatedValueEur = clampPrice(
      (d.commander?.priceEur || 0) +
        (d.partnerCommander?.priceEur || 0) +
        [...(d.mainboard || []), ...(d.sideboard || [])].reduce(
          (s, c) => s + (c.priceEur || 0) * (c.qty || 1),
          0
        )
    );
    const safeCover = sanitizeHttpsUrl(d.coverImage || d.commander?.image || d.mainboard?.[0]?.image);
    const safeCmdImg = sanitizeHttpsUrl(d.commander?.image);
    return {
      id: String(d.id).slice(0, 128),
      name: (d.name || 'Mazzo').trim().slice(0, 150) || 'Mazzo',
      format: d.format || 'Commander',
      ...(d.description ? { description: String(d.description).trim().slice(0, 400) } : {}),
      ...(safeCover ? { coverImage: safeCover.slice(0, 600) } : {}),
      ...(Array.isArray(d.colorIdentity)
        ? { colorIdentity: d.colorIdentity.filter((c) => ['W', 'U', 'B', 'R', 'G'].includes(c)).slice(0, 5) }
        : {}),
      ...(d.commander?.name ? { commanderName: String(d.commander.name).slice(0, 200) } : {}),
      ...(safeCmdImg ? { commanderImage: safeCmdImg.slice(0, 600) } : {}),
      ...(d.partnerCommander?.name ? { partnerCommanderName: String(d.partnerCommander.name).slice(0, 200) } : {}),
      totalCards: Math.max(0, Math.min(9999, totalCards)),
      estimatedValueEur,
      isPublic: Boolean(d.isPublic),
      ...(d.isPublic && d.shareId ? { shareId: String(d.shareId).slice(0, 64) } : {}),
      updatedAt: Number(d.updatedAt) || Date.now(),
    };
  });

  return {
    ownerUid,
    decks: summaries,
    updatedAt: Date.now(),
  };
}

function getCardNameKeys(name: string): string[] {
  const full = normalizeCardName(name);
  if (!full) return [];
  const keys = [full];
  if (name.includes('//')) {
    const front = normalizeCardName(name.split('//')[0]);
    if (front && front !== full) keys.push(front);
  }
  return keys;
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

  // 1. Cards friend has in Trade Binder that match my Wishlist
  const myWishByKey = new Map<string, WishlistRecord>();
  for (const w of myWishlist) {
    for (const k of getCardNameKeys(w.name)) {
      const existing = myWishByKey.get(k);
      if (!existing || priorityRank(w.priority) < priorityRank(existing.priority)) {
        myWishByKey.set(k, w);
      }
    }
  }

  const friendHasForMe: TradeMatchItem[] = [];
  const seenFriendHas = new Set<string>();
  for (const fc of friendTradeBinder || []) {
    if ((fc.qty || 0) <= 0) continue;
    let matchedWish: WishlistRecord | undefined;
    let matchedKey = '';
    for (const k of getCardNameKeys(fc.name)) {
      const candidate = myWishByKey.get(k);
      if (candidate) {
        matchedWish = candidate;
        matchedKey = k;
        break;
      }
    }
    if (!matchedWish) continue;
    const dedupKey = `${matchedKey}|${fc.setCode || ''}|${fc.foil ? '1' : '0'}|${fc.condition || ''}`;
    if (seenFriendHas.has(dedupKey)) continue;
    seenFriendHas.add(dedupKey);

    const sameSet = !matchedWish.setCode || !fc.setCode || matchedWish.setCode.toUpperCase() === fc.setCode.toUpperCase();
    const sameFoil = matchedWish.foil === undefined || Boolean(matchedWish.foil) === Boolean(fc.foil);
    friendHasForMe.push({
      normalizedName: matchedKey,
      cardName: fc.name,
      printedName: fc.printedName || matchedWish.printedName,
      image: fc.image || matchedWish.image,
      setCode: fc.setCode,
      setName: fc.setName,
      foil: fc.foil,
      condition: fc.condition,
      language: fc.language,
      availableQty: fc.qty,
      wantedQty: matchedWish.qty || 1,
      priceEur: fc.priceEur || matchedWish.priceEur || 0,
      priority: matchedWish.priority,
      targetPriceEur: matchedWish.targetPriceEur,
      exactPrintMatch: Boolean(sameSet && sameFoil && matchedWish.setCode),
    });
  }

  // 2. Cards I have in my Trade Binder that match friend's Wishlist
  const friendWishByKey = new Map<string, FriendSharedWishlistItem>();
  for (const fw of friendWishlist || []) {
    for (const k of getCardNameKeys(fw.name)) {
      const existing = friendWishByKey.get(k);
      if (!existing || priorityRank(fw.priority) < priorityRank(existing.priority)) {
        friendWishByKey.set(k, fw);
      }
    }
  }

  const iHaveForFriend: TradeMatchItem[] = [];
  const seenIHave = new Set<string>();
  for (const mc of myTradeBinder) {
    if ((mc.qty || 0) <= 0) continue;
    let matchedWish: FriendSharedWishlistItem | undefined;
    let matchedKey = '';
    for (const k of getCardNameKeys(mc.name)) {
      const candidate = friendWishByKey.get(k);
      if (candidate) {
        matchedWish = candidate;
        matchedKey = k;
        break;
      }
    }
    if (!matchedWish) continue;
    const dedupKey = `${matchedKey}|${mc.setCode || ''}|${mc.foil ? '1' : '0'}|${mc.condition || ''}`;
    if (seenIHave.has(dedupKey)) continue;
    seenIHave.add(dedupKey);

    const sameSet = !matchedWish.setCode || !mc.setCode || matchedWish.setCode.toUpperCase() === mc.setCode.toUpperCase();
    const sameFoil = matchedWish.foil === undefined || Boolean(matchedWish.foil) === Boolean(mc.foil);
    iHaveForFriend.push({
      normalizedName: matchedKey,
      cardName: mc.name,
      printedName: mc.printedName || matchedWish.printedName,
      image: mc.image || matchedWish.image,
      setCode: mc.setCode,
      setName: mc.setName,
      foil: mc.foil,
      condition: mc.condition,
      language: mc.language,
      availableQty: mc.qty,
      wantedQty: matchedWish.qty || 1,
      priceEur: mc.priceEur || matchedWish.priceEur || 0,
      priority: matchedWish.priority,
      exactPrintMatch: Boolean(sameSet && sameFoil && matchedWish.setCode),
    });
  }

  const sortMatches = (a: TradeMatchItem, b: TradeMatchItem) =>
    priorityRank(a.priority) - priorityRank(b.priority) ||
    b.priceEur - a.priceEur ||
    a.cardName.localeCompare(b.cardName);

  friendHasForMe.sort(sortMatches);
  iHaveForFriend.sort(sortMatches);

  const totalValueFriendHasEur = friendHasForMe.reduce(
    (sum, m) => sum + m.priceEur * Math.min(m.availableQty, m.wantedQty),
    0
  );
  const totalValueIHaveEur = iHaveForFriend.reduce(
    (sum, m) => sum + m.priceEur * Math.min(m.availableQty, m.wantedQty),
    0
  );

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

/** Deterministic lightweight fingerprint used to debounce automatic snapshot sync */
export function computeTradeBinderFingerprint(
  collection: CardRecord[],
  albums: Album[],
  tradeBinderAlbumId: string
): string {
  const albumName = albums.find((a) => a.id === tradeBinderAlbumId)?.name || 'Trade Binder';
  const parts = collection
    .filter((c) => c.albumId === tradeBinderAlbumId && (c.qty || 0) > 0)
    .map((c) => `${c.id}:${c.name}:${c.setCode}:${c.qty}:${c.foil ? 1 : 0}:${c.condition}:${Math.round((c.priceEur || 0) * 100)}`)
    .sort();
  return `${tradeBinderAlbumId}|${albumName}|${parts.join('|')}`;
}

export function computeWishlistFingerprint(wishlist: WishlistRecord[]): string {
  const parts = wishlist
    .filter((w) => (w.qty || 0) > 0)
    .map((w) => `${w.id}:${w.name}:${w.setCode || ''}:${w.qty}:${w.foil ? 1 : 0}:${w.priority || 'media'}:${Math.round((w.priceEur || 0) * 100)}`)
    .sort();
  return parts.join('|');
}

export function computeSharedDecksFingerprint(decks: DeckRecord[], ownerName: string): string {
  const parts = decks
    .filter(isDeckVisibleToFriends)
    .map((d) => `${d.id}:${d.name}:${d.format}:${d.updatedAt}:${d.isPublic ? 1 : 0}:${d.shareWithFriends ? 1 : 0}:${d.mainboard.length}:${d.sideboard.length}`)
    .sort();
  return `${ownerName}|${parts.join('|')}`;
}

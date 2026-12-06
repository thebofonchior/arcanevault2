import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  onSnapshot,
  query,
  setDoc,
  where,
  writeBatch,
  type Unsubscribe,
} from 'firebase/firestore';
import { db } from './firebase';
import { sanitizeDeckForPublicShare, sanitizeFirestoreDocId, stripUndefined } from './firestoreVault';
import { resolveColorHex, sanitizeHttpsUrl } from './mtgUtils';
import {
  ALLOWED_FRIEND_FORMATS,
  buildDecksIndexPayload,
  buildFriendshipPairId,
  buildTradeBinderPayload,
  buildWishlistSharePayload,
  generateFriendCode,
  getSortedUserPair,
  isDeckVisibleToFriends,
  isValidFriendCode,
  normalizeFriendCode,
} from './tradeMatch';
import type { Album, CardRecord, DeckFormat, DeckRecord, WishlistRecord } from '../types/mtg';
import type {
  FriendBundleData,
  FriendCodeRecord,
  FriendDecksIndexPayload,
  FriendFullDeckShare,
  FriendPrivacySettings,
  FriendProfileRecord,
  FriendTradeBinderPayload,
  FriendWishlistPayload,
  FriendshipRecord,
} from '../types/friends';

const VALID_FORMAT_SET = new Set<string>(ALLOWED_FRIEND_FORMATS);

function clampDisplayName(name?: string): string {
  const clean = String(name || '').trim().slice(0, 100);
  return clean || 'Collezionista';
}

function sanitizeFormats(formats?: DeckFormat[]): DeckFormat[] {
  if (!Array.isArray(formats)) return [];
  const out: DeckFormat[] = [];
  const seen = new Set<string>();
  for (const f of formats) {
    if (typeof f === 'string' && VALID_FORMAT_SET.has(f) && !seen.has(f)) {
      seen.add(f);
      out.push(f as DeckFormat);
      if (out.length >= 10) break;
    }
  }
  return out;
}

export function sanitizeFriendProfileRecord(
  uid: string,
  raw: Partial<FriendProfileRecord>,
  fallbackName = 'Collezionista'
): FriendProfileRecord {
  const code = raw.friendCode && isValidFriendCode(raw.friendCode)
    ? normalizeFriendCode(raw.friendCode)
    : generateFriendCode();
  return {
    uid,
    displayName: clampDisplayName(raw.displayName || fallbackName),
    friendCode: code,
    bio: typeof raw.bio === 'string' ? raw.bio.trim().slice(0, 160) : '',
    favoriteFormats: sanitizeFormats(raw.favoriteFormats),
    shareDecks: Boolean(raw.shareDecks),
    shareTradeBinder: Boolean(raw.shareTradeBinder),
    shareWishlist: Boolean(raw.shareWishlist),
    tradeBinderAlbumId:
      typeof raw.tradeBinderAlbumId === 'string' && raw.tradeBinderAlbumId.trim()
        ? raw.tradeBinderAlbumId.trim().slice(0, 128)
        : 'album_trades',
    sharedDecksCount: Math.max(0, Math.min(200, Math.round(Number(raw.sharedDecksCount) || 0))),
    sharedTradeCount: Math.max(0, Math.min(5000, Math.round(Number(raw.sharedTradeCount) || 0))),
    sharedWishlistCount: Math.max(0, Math.min(5000, Math.round(Number(raw.sharedWishlistCount) || 0))),
    updatedAt: Date.now(),
  };
}

function parseFriendProfileDoc(uid: string, raw: Record<string, unknown>): FriendProfileRecord {
  return {
    uid: typeof raw.uid === 'string' ? raw.uid : uid,
    displayName: clampDisplayName(typeof raw.displayName === 'string' ? raw.displayName : undefined),
    friendCode: typeof raw.friendCode === 'string' ? raw.friendCode : '',
    bio: typeof raw.bio === 'string' ? raw.bio.slice(0, 160) : '',
    favoriteFormats: sanitizeFormats(raw.favoriteFormats as DeckFormat[] | undefined),
    shareDecks: Boolean(raw.shareDecks),
    shareTradeBinder: Boolean(raw.shareTradeBinder),
    shareWishlist: Boolean(raw.shareWishlist),
    tradeBinderAlbumId:
      typeof raw.tradeBinderAlbumId === 'string' && raw.tradeBinderAlbumId.trim()
        ? raw.tradeBinderAlbumId.trim().slice(0, 128)
        : 'album_trades',
    sharedDecksCount: Math.max(0, Math.round(Number(raw.sharedDecksCount) || 0)),
    sharedTradeCount: Math.max(0, Math.round(Number(raw.sharedTradeCount) || 0)),
    sharedWishlistCount: Math.max(0, Math.round(Number(raw.sharedWishlistCount) || 0)),
    updatedAt: Number(raw.updatedAt) || Date.now(),
  };
}

function parseFriendshipDoc(id: string, raw: Record<string, unknown>): FriendshipRecord | null {
  if (!Array.isArray(raw.users) || raw.users.length !== 2) return null;
  const u0 = String(raw.users[0] || '');
  const u1 = String(raw.users[1] || '');
  if (!u0 || !u1) return null;
  const status = raw.status;
  if (status !== 'pending' && status !== 'accepted' && status !== 'blocked') return null;
  return {
    pairId: typeof raw.pairId === 'string' ? raw.pairId : id,
    users: [u0, u1],
    requesterUid: String(raw.requesterUid || u0),
    recipientUid: String(raw.recipientUid || u1),
    status,
    blockedBy: typeof raw.blockedBy === 'string' ? raw.blockedBy : '',
    requesterName: clampDisplayName(typeof raw.requesterName === 'string' ? raw.requesterName : undefined),
    recipientName: clampDisplayName(typeof raw.recipientName === 'string' ? raw.recipientName : undefined),
    createdAt: Number(raw.createdAt) || Date.now(),
    updatedAt: Number(raw.updatedAt) || Date.now(),
  };
}

export function subscribeFriendships(
  uid: string,
  onData: (items: FriendshipRecord[]) => void,
  onError?: (err: Error) => void
): Unsubscribe {
  const q = query(collection(db, 'friendships'), where('users', 'array-contains', uid));
  return onSnapshot(
    q,
    (snap) => {
      const list: FriendshipRecord[] = [];
      snap.forEach((d) => {
        const parsed = parseFriendshipDoc(d.id, d.data() as Record<string, unknown>);
        if (parsed) list.push(parsed);
      });
      list.sort((a, b) => b.updatedAt - a.updatedAt);
      onData(list);
    },
    (err) => {
      onError?.(err);
    }
  );
}

export function subscribeMyFriendProfile(
  uid: string,
  onData: (profile: FriendProfileRecord | null) => void,
  onError?: (err: Error) => void
): Unsubscribe {
  return onSnapshot(
    doc(db, 'friend_profiles', uid),
    (snap) => {
      if (!snap.exists()) {
        onData(null);
        return;
      }
      onData(parseFriendProfileDoc(uid, snap.data() as Record<string, unknown>));
    },
    (err) => {
      onError?.(err);
    }
  );
}

/**
 * Ensures the verified user has a `friend_profiles/{uid}` document and an active `friend_codes/{code}` lookup doc.
 * Retries up to 3 times if a generated code collides.
 */
export async function ensureUserFriendProfile(
  uid: string,
  displayName: string
): Promise<FriendProfileRecord> {
  const safeName = clampDisplayName(displayName);
  const profileRef = doc(db, 'friend_profiles', uid);
  const existing = await getDoc(profileRef);
  if (existing.exists()) {
    const parsed = parseFriendProfileDoc(uid, existing.data() as Record<string, unknown>);
    if (parsed.friendCode && isValidFriendCode(parsed.friendCode)) {
      // Ensure lookup code doc exists (self-heal if previously deleted)
      const codeRef = doc(db, 'friend_codes', parsed.friendCode);
      try {
        const codeSnap = await getDoc(codeRef);
        if (!codeSnap.exists()) {
          const codeDoc: FriendCodeRecord = {
            code: parsed.friendCode,
            uid,
            displayName: parsed.displayName,
            updatedAt: Date.now(),
          };
          await setDoc(codeRef, stripUndefined(codeDoc));
        }
      } catch {
        // Non-fatal if code doc check fails transiently
      }
      return parsed;
    }
  }

  let lastErr: unknown = null;
  for (let attempt = 0; attempt < 3; attempt++) {
    const code = generateFriendCode();
    const now = Date.now();
    const profile = sanitizeFriendProfileRecord(
      uid,
      {
        uid,
        displayName: safeName,
        friendCode: code,
        bio: '',
        favoriteFormats: [],
        shareDecks: false,
        shareTradeBinder: false,
        shareWishlist: false,
        tradeBinderAlbumId: 'album_trades',
        sharedDecksCount: 0,
        sharedTradeCount: 0,
        sharedWishlistCount: 0,
        updatedAt: now,
      },
      safeName
    );
    const codeDoc: FriendCodeRecord = {
      code,
      uid,
      displayName: safeName,
      updatedAt: now,
    };
    try {
      const batch = writeBatch(db);
      batch.set(doc(db, 'friend_codes', code), stripUndefined(codeDoc));
      batch.set(profileRef, stripUndefined(profile));
      await batch.commit();
      return profile;
    } catch (err) {
      lastErr = err;
    }
  }
  throw lastErr || new Error('Impossibile generare il Codice Amico. Riprova.');
}

export async function regenerateUserFriendCode(
  uid: string,
  currentProfile: FriendProfileRecord
): Promise<FriendProfileRecord> {
  const oldCode = currentProfile.friendCode;
  const safeName = clampDisplayName(currentProfile.displayName);

  let lastErr: unknown = null;
  for (let attempt = 0; attempt < 3; attempt++) {
    const newCode = generateFriendCode();
    if (newCode === oldCode) continue;
    const now = Date.now();
    const updatedProfile = sanitizeFriendProfileRecord(
      uid,
      { ...currentProfile, friendCode: newCode, updatedAt: now },
      safeName
    );
    const newCodeDoc: FriendCodeRecord = {
      code: newCode,
      uid,
      displayName: safeName,
      updatedAt: now,
    };
    try {
      const batch = writeBatch(db);
      batch.set(doc(db, 'friend_codes', newCode), stripUndefined(newCodeDoc));
      batch.set(doc(db, 'friend_profiles', uid), stripUndefined(updatedProfile));
      if (oldCode && isValidFriendCode(oldCode)) {
        batch.delete(doc(db, 'friend_codes', normalizeFriendCode(oldCode)));
      }
      await batch.commit();
      return updatedProfile;
    } catch (err) {
      lastErr = err;
    }
  }
  throw lastErr || new Error('Impossibile rigenerare il Codice Amico.');
}

export async function lookupFriendCode(rawCode: string): Promise<FriendCodeRecord | null> {
  const code = normalizeFriendCode(rawCode);
  if (!isValidFriendCode(code)) return null;
  const snap = await getDoc(doc(db, 'friend_codes', code));
  if (!snap.exists()) return null;
  const raw = snap.data() as Record<string, unknown>;
  if (typeof raw.uid !== 'string' || !raw.uid) return null;
  return {
    code: typeof raw.code === 'string' ? raw.code : code,
    uid: raw.uid,
    displayName: clampDisplayName(typeof raw.displayName === 'string' ? raw.displayName : undefined),
    updatedAt: Number(raw.updatedAt) || Date.now(),
  };
}

export async function sendFriendRequestToTarget(params: {
  myUid: string;
  myDisplayName: string;
  targetUid: string;
  targetDisplayName: string;
}): Promise<FriendshipRecord> {
  const { myUid, myDisplayName, targetUid, targetDisplayName } = params;
  if (!myUid || !targetUid) {
    throw new Error('Utente non valido.');
  }
  if (myUid === targetUid) {
    throw new Error('Non puoi aggiungere te stesso come amico.');
  }

  const pairId = buildFriendshipPairId(myUid, targetUid);
  const ref = doc(db, 'friendships', pairId);

  let existing: FriendshipRecord | null = null;
  try {
    const snap = await getDoc(ref);
    if (snap.exists()) {
      existing = parseFriendshipDoc(snap.id, snap.data() as Record<string, unknown>);
    }
  } catch (err) {
    const code = (err as { code?: string })?.code || '';
    if (code !== 'permission-denied') throw err;
  }

  if (existing) {
    if (existing.status === 'accepted') {
      throw new Error(`Sei già amico di ${targetDisplayName}.`);
    }
    if (existing.status === 'pending') {
      if (existing.requesterUid === myUid) {
        throw new Error(`Hai già inviato una richiesta a ${targetDisplayName}.`);
      }
      throw new Error(`${targetDisplayName} ti ha già inviato una richiesta: accettala nella sezione Richieste!`);
    }
    if (existing.status === 'blocked') {
      if (existing.blockedBy === myUid) {
        throw new Error('Hai bloccato questo utente. Sbloccalo prima di inviare una nuova richiesta.');
      }
      throw new Error('Impossibile inviare la richiesta a questo utente.');
    }
  }

  const now = Date.now();
  const users = getSortedUserPair(myUid, targetUid);
  const record: FriendshipRecord = {
    pairId,
    users,
    requesterUid: myUid,
    recipientUid: targetUid,
    status: 'pending',
    blockedBy: '',
    requesterName: clampDisplayName(myDisplayName),
    recipientName: clampDisplayName(targetDisplayName),
    createdAt: now,
    updatedAt: now,
  };

  await setDoc(ref, stripUndefined(record));
  return record;
}

export async function acceptFriendRequest(
  friendship: FriendshipRecord,
  myUid: string,
  myDisplayName: string
): Promise<void> {
  if (friendship.status !== 'pending' || friendship.recipientUid !== myUid) {
    throw new Error('Solo il destinatario può accettare questa richiesta.');
  }
  const updated: FriendshipRecord = {
    ...friendship,
    status: 'accepted',
    blockedBy: '',
    recipientName: clampDisplayName(myDisplayName),
    updatedAt: Date.now(),
  };
  await setDoc(doc(db, 'friendships', friendship.pairId), stripUndefined(updated));
}

export async function deleteFriendshipDoc(pairId: string): Promise<void> {
  if (!pairId) return;
  await deleteDoc(doc(db, 'friendships', pairId));
}

export async function blockFriendshipUser(
  friendship: FriendshipRecord,
  myUid: string
): Promise<void> {
  const updated: FriendshipRecord = {
    ...friendship,
    status: 'blocked',
    blockedBy: myUid,
    updatedAt: Date.now(),
  };
  await setDoc(doc(db, 'friendships', friendship.pairId), stripUndefined(updated));
}

async function safeDeleteDoc(pathSegments: [string, ...string[]]): Promise<void> {
  try {
    await deleteDoc(doc(db, ...pathSegments));
  } catch (err) {
    const code = (err as { code?: string })?.code || '';
    if (code !== 'not-found' && code !== 'permission-denied') {
      throw err;
    }
  }
}

async function clearUserFriendSharedDecks(uid: string, keepIds?: Set<string>): Promise<void> {
  try {
    const snap = await getDocs(collection(db, 'friend_shares', uid, 'decks'));
    const toDelete = snap.docs
      .map((d) => d.id)
      .filter((id) => !keepIds || !keepIds.has(id));
    const CHUNK = 400;
    for (let i = 0; i < toDelete.length; i += CHUNK) {
      const batch = writeBatch(db);
      for (const id of toDelete.slice(i, i + CHUNK)) {
        batch.delete(doc(db, 'friend_shares', uid, 'decks', id));
      }
      await batch.commit();
    }
  } catch (err) {
    const code = (err as { code?: string })?.code || '';
    if (code !== 'not-found' && code !== 'permission-denied') throw err;
  }
}

/**
 * Syncs the owner's opt-in shared snapshots (`trade_binder`, `wishlist`, `decks_index`, and individual `decks/*`)
 * to match their current privacy toggles, deleting any disabled snapshots immediately for GDPR data minimization.
 */
export async function syncFriendShareSnapshots(params: {
  uid: string;
  profile: FriendProfileRecord;
  collection: CardRecord[];
  wishlist: WishlistRecord[];
  decks: DeckRecord[];
  albums: Album[];
  targets?: {
    tradeBinder?: boolean;
    wishlist?: boolean;
    decks?: boolean;
  };
}): Promise<FriendProfileRecord> {
  const { uid, profile, collection: cards, wishlist, decks, albums, targets } = params;
  const syncTrade = targets ? Boolean(targets.tradeBinder) : true;
  const syncWish = targets ? Boolean(targets.wishlist) : true;
  const syncDecks = targets ? Boolean(targets.decks) : true;

  let sharedTradeCount = profile.sharedTradeCount;
  let sharedWishlistCount = profile.sharedWishlistCount;
  let sharedDecksCount = profile.sharedDecksCount;

  if (syncTrade) {
    if (profile.shareTradeBinder) {
      const payload = buildTradeBinderPayload(uid, cards, albums, profile.tradeBinderAlbumId);
      await setDoc(doc(db, 'friend_shares', uid, 'payloads', 'trade_binder'), stripUndefined(payload));
      sharedTradeCount = payload.items.length;
    } else {
      await safeDeleteDoc(['friend_shares', uid, 'payloads', 'trade_binder']);
      sharedTradeCount = 0;
    }
  }

  if (syncWish) {
    if (profile.shareWishlist) {
      const payload = buildWishlistSharePayload(uid, wishlist);
      await setDoc(doc(db, 'friend_shares', uid, 'payloads', 'wishlist'), stripUndefined(payload));
      sharedWishlistCount = payload.items.length;
    } else {
      await safeDeleteDoc(['friend_shares', uid, 'payloads', 'wishlist']);
      sharedWishlistCount = 0;
    }
  }

  if (syncDecks) {
    if (profile.shareDecks) {
      const eligible = decks.filter(isDeckVisibleToFriends).slice(0, 100);
      const indexPayload = buildDecksIndexPayload(uid, eligible);
      await setDoc(doc(db, 'friend_shares', uid, 'payloads', 'decks_index'), stripUndefined(indexPayload));

      const keepIds = new Set<string>();
      const now = Date.now();
      for (const d of eligible) {
        if ((d.mainboard || []).length > 300 || (d.sideboard || []).length > 100) continue;
        const deckId = sanitizeFirestoreDocId(d.id, 'deck');
        keepIds.add(deckId);
        const fullShare: FriendFullDeckShare = {
          deckId,
          ownerUid: uid,
          ownerName: clampDisplayName(profile.displayName),
          deck: sanitizeDeckForPublicShare(d),
          updatedAt: now,
        };
        await setDoc(doc(db, 'friend_shares', uid, 'decks', deckId), stripUndefined(fullShare));
      }
      await clearUserFriendSharedDecks(uid, keepIds);
      sharedDecksCount = indexPayload.decks.length;
    } else {
      await safeDeleteDoc(['friend_shares', uid, 'payloads', 'decks_index']);
      await clearUserFriendSharedDecks(uid);
      sharedDecksCount = 0;
    }
  }

  const nextProfile = sanitizeFriendProfileRecord(uid, {
    ...profile,
    sharedTradeCount,
    sharedWishlistCount,
    sharedDecksCount,
    updatedAt: Date.now(),
  });
  await setDoc(doc(db, 'friend_profiles', uid), stripUndefined(nextProfile));
  return nextProfile;
}

export async function updateFriendPrivacySettings(params: {
  uid: string;
  currentProfile: FriendProfileRecord;
  patch: Partial<FriendPrivacySettings>;
  collection: CardRecord[];
  wishlist: WishlistRecord[];
  decks: DeckRecord[];
  albums: Album[];
}): Promise<FriendProfileRecord> {
  const { uid, currentProfile, patch, collection: cards, wishlist, decks, albums } = params;
  const merged = sanitizeFriendProfileRecord(uid, {
    ...currentProfile,
    ...(patch.shareDecks !== undefined ? { shareDecks: patch.shareDecks } : {}),
    ...(patch.shareTradeBinder !== undefined ? { shareTradeBinder: patch.shareTradeBinder } : {}),
    ...(patch.shareWishlist !== undefined ? { shareWishlist: patch.shareWishlist } : {}),
    ...(patch.tradeBinderAlbumId !== undefined ? { tradeBinderAlbumId: patch.tradeBinderAlbumId } : {}),
    ...(patch.bio !== undefined ? { bio: patch.bio } : {}),
    ...(patch.favoriteFormats !== undefined ? { favoriteFormats: patch.favoriteFormats } : {}),
    updatedAt: Date.now(),
  });

  // Persist profile toggles FIRST so Firestore rules allow/deny reads immediately
  await setDoc(doc(db, 'friend_profiles', uid), stripUndefined(merged));

  const tradeChanged =
    patch.shareTradeBinder !== undefined ||
    (patch.tradeBinderAlbumId !== undefined && merged.shareTradeBinder);
  const wishChanged = patch.shareWishlist !== undefined;
  const decksChanged = patch.shareDecks !== undefined;

  if (!tradeChanged && !wishChanged && !decksChanged) {
    return merged;
  }

  return syncFriendShareSnapshots({
    uid,
    profile: merged,
    collection: cards,
    wishlist,
    decks,
    albums,
    targets: {
      tradeBinder: tradeChanged,
      wishlist: wishChanged,
      decks: decksChanged,
    },
  });
}

export async function syncFriendDisplayName(
  uid: string,
  newDisplayName: string
): Promise<void> {
  if (!uid) return;
  const safeName = clampDisplayName(newDisplayName);
  const profileRef = doc(db, 'friend_profiles', uid);
  try {
    const snap = await getDoc(profileRef);
    if (!snap.exists()) return;
    const current = parseFriendProfileDoc(uid, snap.data() as Record<string, unknown>);
    const now = Date.now();
    const updatedProfile = sanitizeFriendProfileRecord(uid, {
      ...current,
      displayName: safeName,
      updatedAt: now,
    });
    const batch = writeBatch(db);
    batch.set(profileRef, stripUndefined(updatedProfile));
    if (current.friendCode && isValidFriendCode(current.friendCode)) {
      const codeDoc: FriendCodeRecord = {
        code: current.friendCode,
        uid,
        displayName: safeName,
        updatedAt: now,
      };
      batch.set(doc(db, 'friend_codes', current.friendCode), stripUndefined(codeDoc));
    }
    await batch.commit();

    // Best-effort update own cached name inside non-blocked friendships
    try {
      const fsSnap = await getDocs(
        query(collection(db, 'friendships'), where('users', 'array-contains', uid))
      );
      const fsBatch = writeBatch(db);
      let ops = 0;
      for (const d of fsSnap.docs) {
        const parsed = parseFriendshipDoc(d.id, d.data() as Record<string, unknown>);
        if (!parsed || parsed.status === 'blocked') continue;
        const patched: FriendshipRecord = {
          ...parsed,
          requesterName: parsed.requesterUid === uid ? safeName : parsed.requesterName,
          recipientName: parsed.recipientUid === uid ? safeName : parsed.recipientName,
          updatedAt: now,
        };
        fsBatch.set(doc(db, 'friendships', d.id), stripUndefined(patched));
        ops++;
        if (ops >= 400) break;
      }
      if (ops > 0) await fsBatch.commit();
    } catch {
      // Non-fatal
    }
  } catch {
    // Non-fatal if user hasn't enabled social profile or email isn't verified yet
  }
}

export async function fetchFriendBundle(friendUid: string): Promise<FriendBundleData> {
  const empty: FriendBundleData = {
    profile: null,
    decksIndex: null,
    tradeBinder: null,
    wishlist: null,
    loadedAt: Date.now(),
  };
  if (!friendUid) return empty;

  let profile: FriendProfileRecord | null = null;
  try {
    const snap = await getDoc(doc(db, 'friend_profiles', friendUid));
    if (snap.exists()) {
      profile = parseFriendProfileDoc(friendUid, snap.data() as Record<string, unknown>);
    }
  } catch {
    return empty;
  }

  if (!profile) return empty;

  const [decksRes, tradeRes, wishRes] = await Promise.all([
    profile.shareDecks
      ? getDoc(doc(db, 'friend_shares', friendUid, 'payloads', 'decks_index')).catch(() => null)
      : Promise.resolve(null),
    profile.shareTradeBinder
      ? getDoc(doc(db, 'friend_shares', friendUid, 'payloads', 'trade_binder')).catch(() => null)
      : Promise.resolve(null),
    profile.shareWishlist
      ? getDoc(doc(db, 'friend_shares', friendUid, 'payloads', 'wishlist')).catch(() => null)
      : Promise.resolve(null),
  ]);

  const decksIndex: FriendDecksIndexPayload | null =
    decksRes && decksRes.exists()
      ? (decksRes.data() as FriendDecksIndexPayload)
      : null;
  const tradeBinder: FriendTradeBinderPayload | null =
    tradeRes && tradeRes.exists()
      ? (tradeRes.data() as FriendTradeBinderPayload)
      : null;
  const wishlist: FriendWishlistPayload | null =
    wishRes && wishRes.exists()
      ? (wishRes.data() as FriendWishlistPayload)
      : null;

  return {
    profile,
    decksIndex,
    tradeBinder,
    wishlist,
    loadedAt: Date.now(),
  };
}

export async function fetchFriendFullDeck(
  friendUid: string,
  deckId: string
): Promise<FriendFullDeckShare | null> {
  if (!friendUid || !deckId) return null;
  const snap = await getDoc(doc(db, 'friend_shares', friendUid, 'decks', deckId));
  if (!snap.exists()) return null;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const raw = snap.data() as Record<string, any>;
  if (!raw || !raw.deck || typeof raw.deck !== 'object') return null;
  const d = raw.deck;
  const safeDeck: DeckRecord = {
    id: sanitizeFirestoreDocId(d.id || deckId, 'deck'),
    name: String(d.name || 'Mazzo Condiviso').slice(0, 150),
    format: VALID_FORMAT_SET.has(String(d.format)) ? (d.format as DeckFormat) : 'Commander',
    description: typeof d.description === 'string' ? d.description.slice(0, 4000) : '',
    coverImage: sanitizeHttpsUrl(d.coverImage),
    colorIdentity: Array.isArray(d.colorIdentity)
      ? d.colorIdentity.filter((c: unknown): c is string => typeof c === 'string' && ['W', 'U', 'B', 'R', 'G'].includes(c))
      : undefined,
    commander: d.commander && typeof d.commander === 'object' ? { ...d.commander, qty: 1, isCommander: true } : null,
    partnerCommander:
      d.partnerCommander && typeof d.partnerCommander === 'object'
        ? { ...d.partnerCommander, qty: 1, isCommander: true }
        : null,
    mainboard: Array.isArray(d.mainboard) ? d.mainboard.slice(0, 300) : [],
    sideboard: Array.isArray(d.sideboard) ? d.sideboard.slice(0, 100) : [],
    maybeboard: [],
    customGroups: Array.isArray(d.customGroups)
      ? d.customGroups.slice(0, 50).map((g: Record<string, unknown>) => ({
          id: sanitizeFirestoreDocId(g.id, 'cg'),
          name: String(g.name || 'Gruppo').slice(0, 60),
          color: resolveColorHex(typeof g.color === 'string' ? g.color : '#818cf8'),
        }))
      : [],
    versions: [],
    isPublic: Boolean(d.isPublic),
    shareWithFriends: true,
    shareId: typeof d.shareId === 'string' ? d.shareId : undefined,
    createdAt: Number(d.createdAt) || Date.now(),
    updatedAt: Number(d.updatedAt) || Date.now(),
  };

  return {
    deckId: String(raw.deckId || deckId),
    ownerUid: String(raw.ownerUid || friendUid),
    ownerName: clampDisplayName(typeof raw.ownerName === 'string' ? raw.ownerName : undefined),
    deck: safeDeck,
    updatedAt: Number(raw.updatedAt) || Date.now(),
  };
}

/**
 * GDPR Art. 17 complete social erasure: deletes friend code lookup, all friend share payloads & deck snapshots,
 * friend_profiles/{uid}, and all friendships the user is allowed to delete (excluding blocks placed by others).
 */
export async function deleteUserSocialData(uid: string): Promise<void> {
  if (!uid) return;

  // 1. Read friendCode before removing profile
  let friendCode = '';
  try {
    const profSnap = await getDoc(doc(db, 'friend_profiles', uid));
    if (profSnap.exists()) {
      const code = profSnap.data()?.friendCode;
      if (typeof code === 'string' && isValidFriendCode(code)) {
        friendCode = normalizeFriendCode(code);
      }
    }
  } catch {
    // Continue cleanup
  }

  // 2. Delete friend_codes/{code}
  if (friendCode) {
    await safeDeleteDoc(['friend_codes', friendCode]);
  }

  // 3. Delete all friend_shares/{uid}/decks/* and payloads/*
  await clearUserFriendSharedDecks(uid);
  await safeDeleteDoc(['friend_shares', uid, 'payloads', 'trade_binder']);
  await safeDeleteDoc(['friend_shares', uid, 'payloads', 'wishlist']);
  await safeDeleteDoc(['friend_shares', uid, 'payloads', 'decks_index']);

  // 4. Delete friend_profiles/{uid}
  await safeDeleteDoc(['friend_profiles', uid]);

  // 5. Delete friendships where user is allowed (never attempts to unblock a block set by another user)
  try {
    const fsSnap = await getDocs(
      query(collection(db, 'friendships'), where('users', 'array-contains', uid))
    );
    const deletableIds: string[] = [];
    for (const d of fsSnap.docs) {
      const data = d.data() as Record<string, unknown>;
      if (data.status === 'blocked' && data.blockedBy !== uid) continue;
      deletableIds.push(d.id);
    }
    const CHUNK = 400;
    for (let i = 0; i < deletableIds.length; i += CHUNK) {
      const batch = writeBatch(db);
      for (const id of deletableIds.slice(i, i + CHUNK)) {
        batch.delete(doc(db, 'friendships', id));
      }
      await batch.commit();
    }
  } catch {
    // Best-effort cleanup
  }
}

import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocFromServer,
  getDocs,
  getDocsFromServer,
  onSnapshot,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  writeBatch,
  type Unsubscribe,
} from 'firebase/firestore';
import { db } from './firebase';
import {
  FIRESTORE_MAX_BATCH_BYTES,
  chunkItemsByBatchLimits,
  normalizeV1DeckCard,
  normalizeV1Format,
  sanitizeDeckForPublicShare,
  sanitizeFirestoreDocId,
  stripUndefined,
} from './firestoreVault';
import { resolveColorHex, sanitizeScryfallImageUrl } from './mtgUtils';
import {
  ALLOWED_FRIEND_FORMATS,
  buildDecksIndexPayload,
  buildFriendshipPairId,
  buildTradeBinderPayload,
  buildWishlistSharePayload,
  generateFriendCode,
  getSortedUserPair,
  isValidFriendCode,
  normalizeFriendCode,
  selectEligibleFriendSharedDecks,
} from './tradeMatch';
import type { Album, CardRecord, DeckFormat, DeckRecord, WishlistRecord } from '../types/mtg';
import type {
  FriendBundleData,
  FriendCodeRecord,
  FriendDecksIndexPayload,
  FriendFullDeckShare,
  FriendPrivacySettings,
  FriendProfileRecord,
  FriendSharedCard,
  FriendSharedDeckSummary,
  FriendSharedWishlistItem,
  FriendTradeBinderPayload,
  FriendWishlistPayload,
  FriendshipRecord,
} from '../types/friends';

const VALID_FORMAT_SET = new Set<string>(ALLOWED_FRIEND_FORMATS);

/**
 * Deterministic safe deck document ID matching `firestore.rules` `friend_shares` regex `^[A-Za-z0-9_-]{1,128}$`.
 * Exported and shared with `FriendsSyncTracker` so fingerprint comparison and writes never drift.
 */
export function toSafeFriendDeckId(rawId: unknown): string {
  const base = sanitizeFirestoreDocId(rawId, 'deck');
  if (/^[A-Za-z0-9_-]{1,128}$/.test(base)) return base;
  // Append deterministic 32-bit FNV-1a suffix so distinct raw IDs (e.g. "deck.1" vs "deck 1") never collide
  let h = 2166136261;
  for (let i = 0; i < base.length; i++) {
    h ^= base.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  const suffix = `_${(h >>> 0).toString(36)}`;
  const cleaned = base.replace(/[^A-Za-z0-9_-]+/g, '_').slice(0, 128 - suffix.length);
  return cleaned ? `${cleaned}${suffix}` : sanitizeFirestoreDocId('', 'deck');
}

function parseTimestampMs(val: unknown): number {
  if (val && typeof val === 'object' && typeof (val as { toMillis?: () => number }).toMillis === 'function') {
    const ms = (val as { toMillis: () => number }).toMillis();
    if (Number.isFinite(ms) && ms > 0) return ms;
  }
  const n = Number(val);
  return Number.isFinite(n) && n > 0 ? n : Date.now();
}

function getDocPreferServer(ref: ReturnType<typeof doc>) {
  return typeof getDocFromServer === 'function' ? getDocFromServer(ref) : getDoc(ref);
}

function getDocsPreferServer(ref: ReturnType<typeof collection> | ReturnType<typeof query>) {
  return typeof getDocsFromServer === 'function' ? getDocsFromServer(ref) : getDocs(ref);
}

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
    updatedAt: parseTimestampMs(raw.updatedAt),
  };
}

function parseFriendshipDoc(id: string, raw: Record<string, unknown>): FriendshipRecord | null {
  if (!Array.isArray(raw.users) || raw.users.length !== 2) return null;
  const u0 = String(raw.users[0] || '');
  const u1 = String(raw.users[1] || '');
  if (!u0 || !u1) return null;
  const status = raw.status;
  if (status !== 'pending' && status !== 'accepted' && status !== 'blocked') return null;
  const inviteCode =
    typeof raw.inviteCode === 'string' && isValidFriendCode(raw.inviteCode)
      ? normalizeFriendCode(raw.inviteCode)
      : undefined;
  return {
    pairId: typeof raw.pairId === 'string' ? raw.pairId : id,
    users: [u0, u1],
    requesterUid: String(raw.requesterUid || u0),
    recipientUid: String(raw.recipientUid || u1),
    status,
    blockedBy: typeof raw.blockedBy === 'string' ? raw.blockedBy : '',
    requesterName: clampDisplayName(typeof raw.requesterName === 'string' ? raw.requesterName : undefined),
    recipientName: clampDisplayName(typeof raw.recipientName === 'string' ? raw.recipientName : undefined),
    ...(inviteCode ? { inviteCode } : {}),
    createdAt: parseTimestampMs(raw.createdAt),
    updatedAt: parseTimestampMs(raw.updatedAt),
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
    { includeMetadataChanges: true },
    (snap) => {
      if (!snap.exists()) {
        // Never report missing profile from cold/offline local cache before server confirms non-existence!
        // Prevents cross-device overwrites that would wipe PC bio/settings and orphan friend_codes.
        if (snap.metadata?.fromCache) {
          return;
        }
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
 * Checks authoritative server state first (`getDocFromServer`) so cold mobile cache never overwrites an existing PC profile.
 */
export async function ensureUserFriendProfile(
  uid: string,
  displayName: string
): Promise<FriendProfileRecord> {
  const safeName = clampDisplayName(displayName);
  const profileRef = doc(db, 'friend_profiles', uid);
  const existing = await getDocPreferServer(profileRef);
  if (existing.exists()) {
    const parsed = parseFriendProfileDoc(uid, existing.data() as Record<string, unknown>);
    if (parsed.friendCode && isValidFriendCode(parsed.friendCode)) {
      // Ensure lookup code doc exists (self-heal if previously deleted)
      const codeRef = doc(db, 'friend_codes', parsed.friendCode);
      try {
        const codeSnap = await getDocPreferServer(codeRef);
        if (!codeSnap.exists()) {
          const codeDoc: FriendCodeRecord = {
            code: parsed.friendCode,
            uid,
            displayName: parsed.displayName,
            updatedAt: Date.now(),
          };
          await setDoc(
            codeRef,
            stripUndefined({ ...codeDoc, updatedAt: serverTimestamp() })
          );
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
      batch.set(
        doc(db, 'friend_codes', code),
        stripUndefined({ ...codeDoc, updatedAt: serverTimestamp() })
      );
      batch.set(
        profileRef,
        stripUndefined({ ...profile, updatedAt: serverTimestamp() })
      );
      await batch.commit();
      return profile;
    } catch (err) {
      lastErr = err;
      // Re-check server profile in case another device created it concurrently
      try {
        const recheck = await getDocPreferServer(profileRef);
        if (recheck.exists()) {
          const parsed = parseFriendProfileDoc(uid, recheck.data() as Record<string, unknown>);
          if (parsed.friendCode && isValidFriendCode(parsed.friendCode)) {
            return parsed;
          }
        }
      } catch {
        // Continue retry loop
      }
    }
  }
  throw lastErr || new Error('Impossibile generare il Codice Amico. Riprova.');
}

export async function regenerateUserFriendCode(
  uid: string,
  currentProfile: FriendProfileRecord
): Promise<FriendProfileRecord> {
  // Read authoritative server profile first so stale local friendCode cannot fail atomic rotation
  let baseProfile = currentProfile;
  try {
    const freshSnap = await getDocPreferServer(doc(db, 'friend_profiles', uid));
    if (freshSnap.exists()) {
      baseProfile = parseFriendProfileDoc(uid, freshSnap.data() as Record<string, unknown>);
    }
  } catch {
    // Proceed with currentProfile if transient read fails
  }

  let safeName = clampDisplayName(baseProfile.displayName);

  // Verify whether old code doc exists before deleting (matches hardened `resource != null` rule)
  let oldCodeExists = false;
  let normalizedOldCode =
    baseProfile.friendCode && isValidFriendCode(baseProfile.friendCode)
      ? normalizeFriendCode(baseProfile.friendCode)
      : '';
  if (normalizedOldCode) {
    const oldSnap = await getDocPreferServer(doc(db, 'friend_codes', normalizedOldCode));
    oldCodeExists = oldSnap.exists();
  }

  let lastErr: unknown = null;
  for (let attempt = 0; attempt < 3; attempt++) {
    const newCode = generateFriendCode();
    if (newCode === normalizedOldCode) continue;
    const now = Date.now();
    const updatedProfile = sanitizeFriendProfileRecord(
      uid,
      { ...baseProfile, friendCode: newCode, updatedAt: now },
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
      batch.set(
        doc(db, 'friend_codes', newCode),
        stripUndefined({ ...newCodeDoc, updatedAt: serverTimestamp() })
      );
      batch.set(
        doc(db, 'friend_profiles', uid),
        stripUndefined({ ...updatedProfile, updatedAt: serverTimestamp() })
      );
      if (normalizedOldCode && oldCodeExists) {
        batch.delete(doc(db, 'friend_codes', normalizedOldCode));
      }
      await batch.commit();
      return updatedProfile;
    } catch (err) {
      lastErr = err;
      // Re-fetch authoritative server profile in case another device rotated friendCode mid-flight
      try {
        const freshProf = await getDocPreferServer(doc(db, 'friend_profiles', uid));
        if (freshProf.exists()) {
          baseProfile = parseFriendProfileDoc(uid, freshProf.data() as Record<string, unknown>);
          safeName = clampDisplayName(baseProfile.displayName);
          normalizedOldCode =
            baseProfile.friendCode && isValidFriendCode(baseProfile.friendCode)
              ? normalizeFriendCode(baseProfile.friendCode)
              : '';
        }
      } catch {
        // keep previous baseProfile on transient read failure
      }
      // Re-verify oldCodeExists against the refreshed code before retrying
      if (normalizedOldCode) {
        try {
          const freshOld = await getDocPreferServer(doc(db, 'friend_codes', normalizedOldCode));
          oldCodeExists = freshOld.exists();
        } catch {
          // keep previous state on transient read failure
        }
      } else {
        oldCodeExists = false;
      }
    }
  }
  throw lastErr || new Error('Impossibile rigenerare il Codice Amico.');
}

export async function lookupFriendCode(rawCode: string): Promise<FriendCodeRecord | null> {
  const code = normalizeFriendCode(rawCode);
  if (!isValidFriendCode(code)) return null;
  const snap = await getDocPreferServer(doc(db, 'friend_codes', code));
  if (!snap.exists()) return null;
  const raw = snap.data() as Record<string, unknown>;
  if (typeof raw.uid !== 'string' || !raw.uid) return null;
  return {
    code: typeof raw.code === 'string' ? raw.code : code,
    uid: raw.uid,
    displayName:
      typeof raw.displayName === 'string' && raw.displayName.length > 0 && raw.displayName.length <= 100
        ? raw.displayName
        : clampDisplayName(typeof raw.displayName === 'string' ? raw.displayName : undefined),
    updatedAt: parseTimestampMs(raw.updatedAt),
  };
}

export async function sendFriendRequestToTarget(params: {
  myUid: string;
  myDisplayName: string;
  targetUid: string;
  targetDisplayName: string;
  inviteCode?: string;
}): Promise<FriendshipRecord> {
  const { myUid, myDisplayName, targetUid, targetDisplayName, inviteCode } = params;
  if (!myUid || !targetUid) {
    throw new Error('Utente non valido.');
  }
  if (myUid === targetUid) {
    throw new Error('Non puoi aggiungere te stesso come amico.');
  }
  const normalizedInviteCode = inviteCode && isValidFriendCode(inviteCode) ? normalizeFriendCode(inviteCode) : undefined;
  if (!normalizedInviteCode) {
    throw new Error('È necessario un Codice Amico valido per inviare una richiesta di amicizia.');
  }

  const pairId = buildFriendshipPairId(myUid, targetUid);
  const ref = doc(db, 'friendships', pairId);

  let existing: FriendshipRecord | null = null;
  try {
    const snap = await getDocPreferServer(ref);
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
    inviteCode: normalizedInviteCode,
    createdAt: now,
    updatedAt: now,
  };

  try {
    await setDoc(
      ref,
      stripUndefined({
        ...record,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      })
    );
  } catch (err) {
    const code = (err as { code?: string })?.code || '';
    if (code === 'permission-denied') {
      // Handle simultaneous mutual friend request or race where friendship doc already exists
      try {
        const racedSnap = await getDocPreferServer(ref);
        if (racedSnap.exists()) {
          const raced = parseFriendshipDoc(racedSnap.id, racedSnap.data() as Record<string, unknown>);
          if (raced) {
            if (raced.status === 'accepted') {
              throw new Error(`Sei già amico di ${targetDisplayName}.`);
            }
            if (raced.status === 'pending') {
              if (raced.requesterUid === myUid) {
                throw new Error(`Hai già inviato una richiesta a ${targetDisplayName}.`);
              }
              throw new Error(`${targetDisplayName} ti ha già inviato una richiesta: accettala nella sezione Richieste!`);
            }
            if (raced.status === 'blocked') {
              throw new Error(
                raced.blockedBy === myUid
                  ? 'Hai bloccato questo utente. Sbloccalo prima di inviare una nuova richiesta.'
                  : 'Impossibile inviare la richiesta a questo utente.'
              );
            }
          }
        }
      } catch (innerErr) {
        if (innerErr instanceof Error && !((innerErr as { code?: string }).code)) {
          throw innerErr;
        }
      }
      throw new Error('Impossibile inviare la richiesta: controlla se esiste già una richiesta o verifica il tuo account.');
    }
    throw err;
  }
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
  await updateDoc(doc(db, 'friendships', friendship.pairId), {
    status: 'accepted',
    blockedBy: '',
    recipientName: clampDisplayName(myDisplayName),
    updatedAt: serverTimestamp(),
  });
}

export async function deleteFriendshipDoc(pairId: string): Promise<void> {
  if (!pairId) return;
  await deleteDoc(doc(db, 'friendships', pairId));
}

export async function blockFriendshipUser(
  friendship: FriendshipRecord,
  myUid: string
): Promise<void> {
  if (friendship.status === 'pending' && friendship.requesterUid === myUid) {
    throw new Error('Per annullare una richiesta inviata, usa "Annulla richiesta" invece di bloccare.');
  }
  await updateDoc(doc(db, 'friendships', friendship.pairId), {
    status: 'blocked',
    blockedBy: myUid,
    updatedAt: serverTimestamp(),
  });
}

async function safeDeleteDoc(
  pathSegments: [string, ...string[]],
  strictForErasure = false
): Promise<void> {
  const ref = doc(db, ...pathSegments);
  try {
    await deleteDoc(ref);
  } catch (err) {
    const code = (err as { code?: string })?.code || '';
    if (code === 'not-found') return;
    if (code === 'permission-denied') {
      if (!strictForErasure) return;
      try {
        const snap = await getDocPreferServer(ref);
        if (!snap.exists()) return;
      } catch (checkErr) {
        const checkCode = (checkErr as { code?: string })?.code || '';
        // Only treat as absent when Firestore explicitly reports missing or non-readable (not transient network failures)
        if (checkCode === 'permission-denied' || checkCode === 'not-found') {
          return;
        }
        throw checkErr;
      }
    }
    throw err;
  }
}

async function clearUserFriendSharedDecks(
  uid: string,
  keepIds?: Set<string>,
  strictForErasure = false
): Promise<void> {
  try {
    const snap = await getDocsPreferServer(collection(db, 'friend_shares', uid, 'decks'));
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
    if (code === 'not-found') return;
    if (!strictForErasure && code === 'permission-denied') return;
    throw err;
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
      await setDoc(
        doc(db, 'friend_shares', uid, 'payloads', 'trade_binder'),
        stripUndefined({ ...payload, updatedAt: serverTimestamp() })
      );
      sharedTradeCount = payload.items.length;
    } else {
      await safeDeleteDoc(['friend_shares', uid, 'payloads', 'trade_binder']);
      sharedTradeCount = 0;
    }
  }

  if (syncWish) {
    if (profile.shareWishlist) {
      const payload = buildWishlistSharePayload(uid, wishlist);
      await setDoc(
        doc(db, 'friend_shares', uid, 'payloads', 'wishlist'),
        stripUndefined({ ...payload, updatedAt: serverTimestamp() })
      );
      sharedWishlistCount = payload.items.length;
    } else {
      await safeDeleteDoc(['friend_shares', uid, 'payloads', 'wishlist']);
      sharedWishlistCount = 0;
    }
  }

  if (syncDecks) {
    if (profile.shareDecks) {
      // Filter <=300 main / <=100 side AND sort by updatedAt DESC BEFORE slicing to 100 so index & docs 100% match.
      // Also enforce firestore.rules friend_shares deckId regex ^[A-Za-z0-9_-]{1,128}$ so deck.id == deckId passes cleanly.
      const eligible = selectEligibleFriendSharedDecks(decks).map((d) => ({
        ...d,
        id: toSafeFriendDeckId(d.id),
      }));
      const indexPayload = buildDecksIndexPayload(uid, eligible);
      const ownerName = clampDisplayName(profile.displayName);

      // Diff against existing shared deck docs to avoid rewriting all up to 100 decks on every 1-card edit
      // AND reuse the fetched IDs to prune removed decks without a second full subcollection read!
      const existingDeckMeta = new Map<string, { deckUpdatedAt: number; ownerName: string }>();
      let existingDeckSnapLoaded = false;
      try {
        const existingSnap = await getDocsPreferServer(collection(db, 'friend_shares', uid, 'decks'));
        existingDeckSnapLoaded = true;
        for (const docSnap of existingSnap.docs) {
          const data = docSnap.data() as Record<string, unknown>;
          const dObj = data.deck && typeof data.deck === 'object' ? (data.deck as Record<string, unknown>) : null;
          existingDeckMeta.set(docSnap.id, {
            deckUpdatedAt: Number(dObj?.updatedAt) || 0,
            ownerName: typeof data.ownerName === 'string' ? data.ownerName : '',
          });
        }
      } catch {
        // Fallback: write all eligible decks if pre-read fails
      }

      const keepIds = new Set<string>(eligible.map((d) => d.id));
      const utf8 = new TextEncoder();
      const decksToWrite: Array<{ deckId: string; payload: Record<string, unknown>; bytes: number }> = [];

      for (const d of eligible) {
        const deckId = d.id;
        const prevMeta = existingDeckMeta.get(deckId);
        const sanitizedDeck = sanitizeDeckForPublicShare(d);
        if (
          prevMeta &&
          prevMeta.deckUpdatedAt > 0 &&
          prevMeta.deckUpdatedAt === sanitizedDeck.updatedAt &&
          prevMeta.ownerName === ownerName
        ) {
          continue;
        }
        const rawPayload = stripUndefined({
          deckId,
          ownerUid: uid,
          ownerName,
          deck: sanitizedDeck,
          updatedAt: serverTimestamp(),
        });
        let bytes = 8192;
        try {
          bytes = utf8.encode(JSON.stringify(sanitizedDeck)).byteLength + 1024;
        } catch {
          bytes = 32768;
        }
        decksToWrite.push({ deckId, payload: rawPayload, bytes });
      }

      // Write deck docs FIRST using byte-bounded batches (<= 20 docs AND <= 3.5 MiB), THEN publish decks_index
      // so friends never see a dangling deckId in decks_index before its document exists!
      const batches = chunkItemsByBatchLimits(
        decksToWrite,
        (item) => item.bytes,
        20,
        FIRESTORE_MAX_BATCH_BYTES
      );
      for (const chunk of batches) {
        const batch = writeBatch(db);
        for (const item of chunk) {
          batch.set(doc(db, 'friend_shares', uid, 'decks', item.deckId), item.payload);
        }
        await batch.commit();
      }

      await setDoc(
        doc(db, 'friend_shares', uid, 'payloads', 'decks_index'),
        stripUndefined({ ...indexPayload, updatedAt: serverTimestamp() })
      );
      if (existingDeckSnapLoaded) {
        const obsoleteDeckIds = Array.from(existingDeckMeta.keys()).filter((id) => !keepIds.has(id));
        for (let i = 0; i < obsoleteDeckIds.length; i += 400) {
          const batch = writeBatch(db);
          for (const oldId of obsoleteDeckIds.slice(i, i + 400)) {
            batch.delete(doc(db, 'friend_shares', uid, 'decks', oldId));
          }
          await batch.commit();
        }
      } else {
        await clearUserFriendSharedDecks(uid, keepIds);
      }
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
  // Partial update of counts ONLY — never full-doc setDoc with a captured profile, so concurrent
  // privacy opt-outs, displayName changes, or friendCode rotations can NEVER be reverted!
  const countsChanged =
    sharedTradeCount !== profile.sharedTradeCount ||
    sharedWishlistCount !== profile.sharedWishlistCount ||
    sharedDecksCount !== profile.sharedDecksCount;
  if (countsChanged) {
    try {
      await updateDoc(doc(db, 'friend_profiles', uid), {
        sharedTradeCount: nextProfile.sharedTradeCount,
        sharedWishlistCount: nextProfile.sharedWishlistCount,
        sharedDecksCount: nextProfile.sharedDecksCount,
        updatedAt: serverTimestamp(),
      });
    } catch (err) {
      const code = (err as { code?: string })?.code || '';
      if (code !== 'not-found') throw err;
    }
  }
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

  // Persist ONLY the patched privacy fields via updateDoc so concurrent friendCode rotations
  // or displayName changes from another tab can NEVER be clobbered (fallback to setDoc only if missing).
  const partialPatch: Record<string, unknown> = {
    updatedAt: serverTimestamp(),
  };
  if (patch.shareDecks !== undefined) partialPatch.shareDecks = merged.shareDecks;
  if (patch.shareTradeBinder !== undefined) partialPatch.shareTradeBinder = merged.shareTradeBinder;
  if (patch.shareWishlist !== undefined) partialPatch.shareWishlist = merged.shareWishlist;
  if (patch.tradeBinderAlbumId !== undefined) partialPatch.tradeBinderAlbumId = merged.tradeBinderAlbumId;
  if (patch.bio !== undefined) partialPatch.bio = merged.bio;
  if (patch.favoriteFormats !== undefined) partialPatch.favoriteFormats = merged.favoriteFormats;

  let effectiveMerged = merged;
  const profileRef = doc(db, 'friend_profiles', uid);
  try {
    await updateDoc(profileRef, partialPatch);
  } catch (err) {
    const code = (err as { code?: string })?.code || '';
    if (code === 'not-found') {
      // firestore.rules enforces 1:1 atomic creation of friend_codes/{code} + friend_profiles/{uid}
      const codeDoc: FriendCodeRecord = {
        code: effectiveMerged.friendCode,
        uid,
        displayName: effectiveMerged.displayName,
        updatedAt: Date.now(),
      };
      try {
        const batch = writeBatch(db);
        batch.set(
          doc(db, 'friend_codes', effectiveMerged.friendCode),
          stripUndefined({ ...codeDoc, updatedAt: serverTimestamp() })
        );
        batch.set(
          profileRef,
          stripUndefined({ ...effectiveMerged, updatedAt: serverTimestamp() })
        );
        await batch.commit();
      } catch {
        const ensured = await ensureUserFriendProfile(uid, effectiveMerged.displayName);
        effectiveMerged = sanitizeFriendProfileRecord(uid, {
          ...ensured,
          ...(patch.shareDecks !== undefined ? { shareDecks: patch.shareDecks } : {}),
          ...(patch.shareTradeBinder !== undefined ? { shareTradeBinder: patch.shareTradeBinder } : {}),
          ...(patch.shareWishlist !== undefined ? { shareWishlist: patch.shareWishlist } : {}),
          ...(patch.tradeBinderAlbumId !== undefined ? { tradeBinderAlbumId: patch.tradeBinderAlbumId } : {}),
          ...(patch.bio !== undefined ? { bio: patch.bio } : {}),
          ...(patch.favoriteFormats !== undefined ? { favoriteFormats: patch.favoriteFormats } : {}),
          updatedAt: Date.now(),
        });
        await updateDoc(profileRef, partialPatch);
      }
    } else {
      throw err;
    }
  }

  const tradeChanged =
    patch.shareTradeBinder !== undefined ||
    (patch.tradeBinderAlbumId !== undefined && effectiveMerged.shareTradeBinder);
  const wishChanged = patch.shareWishlist !== undefined;
  const decksChanged = patch.shareDecks !== undefined;

  if (!tradeChanged && !wishChanged && !decksChanged) {
    return effectiveMerged;
  }

  return syncFriendShareSnapshots({
    uid,
    profile: effectiveMerged,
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
    const snap = await getDocPreferServer(profileRef);
    if (!snap.exists()) return;
    const current = parseFriendProfileDoc(uid, snap.data() as Record<string, unknown>);
    const batch = writeBatch(db);
    batch.update(profileRef, {
      displayName: safeName,
      updatedAt: serverTimestamp(),
    });
    if (current.friendCode && isValidFriendCode(current.friendCode)) {
      batch.set(
        doc(db, 'friend_codes', current.friendCode),
        stripUndefined({
          code: current.friendCode,
          uid,
          displayName: safeName,
          updatedAt: serverTimestamp(),
        })
      );
    }
    await batch.commit();

    // Best-effort per-doc partial update of own cached name inside accepted friendships
    // (matches firestore.rules branch (c) which restricts display-name sync to status == 'accepted')
    try {
      const fsSnap = await getDocsPreferServer(
        query(collection(db, 'friendships'), where('users', 'array-contains', uid))
      );
      const targets: Array<{ id: string; field: 'requesterName' | 'recipientName' }> = [];
      for (const d of fsSnap.docs) {
        const parsed = parseFriendshipDoc(d.id, d.data() as Record<string, unknown>);
        if (!parsed || parsed.status !== 'accepted') continue;
        targets.push({
          id: d.id,
          field: parsed.requesterUid === uid ? 'requesterName' : 'recipientName',
        });
        if (targets.length >= 200) break;
      }
      const CONCURRENCY = 10;
      for (let i = 0; i < targets.length; i += CONCURRENCY) {
        const slice = targets.slice(i, i + CONCURRENCY);
        await Promise.allSettled(
          slice.map((t) =>
            updateDoc(doc(db, 'friendships', t.id), {
              [t.field]: safeName,
              updatedAt: serverTimestamp(),
            })
          )
        );
      }
    } catch {
      // Non-fatal
    }
  } catch {
    // Non-fatal if user hasn't enabled social profile or email isn't verified yet
  }
}

function sanitizeSharedCardItem(raw: unknown): FriendSharedCard | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const name = typeof r.name === 'string' ? r.name.trim().slice(0, 200) : '';
  if (!name) return null;
  const safeImg = sanitizeScryfallImageUrl(typeof r.image === 'string' ? r.image : undefined);
  const cond = typeof r.condition === 'string' ? r.condition.trim().slice(0, 16) : '';
  return {
    id: typeof r.id === 'string' ? r.id.slice(0, 128) : name,
    ...(typeof r.scryfallId === 'string' && r.scryfallId ? { scryfallId: r.scryfallId.slice(0, 64) } : {}),
    ...(typeof r.oracleId === 'string' && r.oracleId ? { oracleId: r.oracleId.slice(0, 64) } : {}),
    name,
    ...(typeof r.printedName === 'string' && r.printedName ? { printedName: r.printedName.trim().slice(0, 200) } : {}),
    setCode: typeof r.setCode === 'string' && r.setCode.trim() ? r.setCode.trim().toUpperCase().slice(0, 20) : '???',
    ...(typeof r.setName === 'string' && r.setName ? { setName: r.setName.trim().slice(0, 150) } : {}),
    ...(typeof r.collectorNumber === 'string' && r.collectorNumber ? { collectorNumber: r.collectorNumber.trim().slice(0, 30) } : {}),
    ...(typeof r.rarity === 'string' && r.rarity ? { rarity: r.rarity.trim().slice(0, 30) } : {}),
    ...(typeof r.typeLine === 'string' && r.typeLine ? { typeLine: r.typeLine.trim().slice(0, 200) } : {}),
    ...(safeImg ? { image: safeImg.slice(0, 600) } : {}),
    foil: Boolean(r.foil),
    condition: (cond || 'NM') as FriendSharedCard['condition'],
    ...(typeof r.language === 'string' && r.language ? { language: r.language.trim().toUpperCase().slice(0, 16) } : {}),
    qty: Math.max(1, Math.min(9999, Math.round(Number(r.qty) || 1))),
    priceEur: Math.max(0, Math.min(10_000_000, Number(r.priceEur) || 0)),
  };
}

function sanitizeSharedWishlistItem(raw: unknown): FriendSharedWishlistItem | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const name = typeof r.name === 'string' ? r.name.trim().slice(0, 200) : '';
  if (!name) return null;
  const safeImg = sanitizeScryfallImageUrl(typeof r.image === 'string' ? r.image : undefined);
  const cond = typeof r.condition === 'string' ? r.condition.trim().slice(0, 16) : '';
  const prio = r.priority === 'alta' || r.priority === 'media' || r.priority === 'bassa' ? r.priority : 'media';
  return {
    id: typeof r.id === 'string' ? r.id.slice(0, 128) : name,
    ...(typeof r.scryfallId === 'string' && r.scryfallId ? { scryfallId: r.scryfallId.slice(0, 64) } : {}),
    name,
    ...(typeof r.printedName === 'string' && r.printedName ? { printedName: r.printedName.trim().slice(0, 200) } : {}),
    ...(typeof r.setCode === 'string' && r.setCode.trim() ? { setCode: r.setCode.trim().toUpperCase().slice(0, 20) } : {}),
    ...(typeof r.setName === 'string' && r.setName ? { setName: r.setName.trim().slice(0, 150) } : {}),
    ...(typeof r.collectorNumber === 'string' && r.collectorNumber ? { collectorNumber: r.collectorNumber.trim().slice(0, 30) } : {}),
    ...(typeof r.rarity === 'string' && r.rarity ? { rarity: r.rarity.trim().slice(0, 30) } : {}),
    ...(typeof r.typeLine === 'string' && r.typeLine ? { typeLine: r.typeLine.trim().slice(0, 200) } : {}),
    ...(safeImg ? { image: safeImg.slice(0, 600) } : {}),
    ...(typeof r.foil === 'boolean' ? { foil: r.foil } : {}),
    ...(cond ? { condition: cond as FriendSharedWishlistItem['condition'] } : {}),
    ...(typeof r.language === 'string' && r.language ? { language: r.language.trim().toUpperCase().slice(0, 16) } : {}),
    qty: Math.max(1, Math.min(9999, Math.round(Number(r.qty) || 1))),
    priceEur: Math.max(0, Math.min(10_000_000, Number(r.priceEur) || 0)),
    priority: prio,
  };
}

function sanitizeSharedDeckSummary(raw: unknown): FriendSharedDeckSummary | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const id = typeof r.id === 'string' ? r.id.trim().slice(0, 128) : '';
  const name = typeof r.name === 'string' ? r.name.trim().slice(0, 150) : '';
  if (!id || !name) return null;
  const safeCover = sanitizeScryfallImageUrl(typeof r.coverImage === 'string' ? r.coverImage : undefined);
  const safeCmdImg = sanitizeScryfallImageUrl(typeof r.commanderImage === 'string' ? r.commanderImage : undefined);
  return {
    id,
    name,
    format: normalizeV1Format(r.format),
    ...(typeof r.description === 'string' && r.description ? { description: r.description.slice(0, 400) } : {}),
    ...(safeCover ? { coverImage: safeCover.slice(0, 600) } : {}),
    ...(Array.isArray(r.colorIdentity)
      ? { colorIdentity: r.colorIdentity.filter((c): c is string => typeof c === 'string' && ['W', 'U', 'B', 'R', 'G'].includes(c)).slice(0, 5) }
      : {}),
    ...(typeof r.commanderName === 'string' && r.commanderName ? { commanderName: r.commanderName.slice(0, 200) } : {}),
    ...(safeCmdImg ? { commanderImage: safeCmdImg.slice(0, 600) } : {}),
    ...(typeof r.partnerCommanderName === 'string' && r.partnerCommanderName ? { partnerCommanderName: r.partnerCommanderName.slice(0, 200) } : {}),
    totalCards: Math.max(0, Math.min(9999, Math.round(Number(r.totalCards) || 0))),
    estimatedValueEur: Math.max(0, Math.min(10_000_000, Number(r.estimatedValueEur) || 0)),
    isPublic: Boolean(r.isPublic),
    ...(typeof r.shareId === 'string' && r.shareId ? { shareId: r.shareId.slice(0, 64) } : {}),
    updatedAt: parseTimestampMs(r.updatedAt),
  };
}

export async function fetchFriendBundle(friendUid: string, forceServer = false): Promise<FriendBundleData> {
  const empty: FriendBundleData = {
    profile: null,
    decksIndex: null,
    tradeBinder: null,
    wishlist: null,
    loadedAt: Date.now(),
  };
  if (!friendUid) return empty;
  const readDoc = forceServer ? getDocPreferServer : getDoc;

  let profile: FriendProfileRecord | null = null;
  try {
    const snap = await readDoc(doc(db, 'friend_profiles', friendUid));
    if (snap.exists()) {
      profile = parseFriendProfileDoc(friendUid, snap.data() as Record<string, unknown>);
    }
  } catch (err) {
    const code = (err as { code?: string })?.code || '';
    if (code === 'permission-denied' || code === 'not-found') {
      return empty;
    }
    // Rethrow transient network/timeout errors so caller doesn't cache an empty bundle for 60s
    throw err;
  }

  if (!profile) return empty;

  const readOptionalShare = async (ref: ReturnType<typeof doc>) => {
    try {
      return await readDoc(ref);
    } catch (err) {
      const code = (err as { code?: string })?.code || '';
      if (code === 'permission-denied' || code === 'not-found') return null;
      throw err;
    }
  };

  const [decksRes, tradeRes, wishRes] = await Promise.all([
    profile.shareDecks
      ? readOptionalShare(doc(db, 'friend_shares', friendUid, 'payloads', 'decks_index'))
      : Promise.resolve(null),
    profile.shareTradeBinder
      ? readOptionalShare(doc(db, 'friend_shares', friendUid, 'payloads', 'trade_binder'))
      : Promise.resolve(null),
    profile.shareWishlist
      ? readOptionalShare(doc(db, 'friend_shares', friendUid, 'payloads', 'wishlist'))
      : Promise.resolve(null),
  ]);

  let decksIndex: FriendDecksIndexPayload | null = null;
  if (decksRes && decksRes.exists()) {
    const raw = decksRes.data() as Record<string, unknown>;
    const decksList = Array.isArray(raw.decks)
      ? raw.decks.slice(0, 100).map(sanitizeSharedDeckSummary).filter((d): d is FriendSharedDeckSummary => d !== null)
      : [];
    decksIndex = {
      ownerUid: typeof raw.ownerUid === 'string' ? raw.ownerUid : friendUid,
      decks: decksList,
      updatedAt: parseTimestampMs(raw.updatedAt),
    };
  }

  let tradeBinder: FriendTradeBinderPayload | null = null;
  if (tradeRes && tradeRes.exists()) {
    const raw = tradeRes.data() as Record<string, unknown>;
    const items = Array.isArray(raw.items)
      ? raw.items.slice(0, 1500).map(sanitizeSharedCardItem).filter((c): c is FriendSharedCard => c !== null)
      : [];
    tradeBinder = {
      ownerUid: typeof raw.ownerUid === 'string' ? raw.ownerUid : friendUid,
      albumName: typeof raw.albumName === 'string' && raw.albumName.trim() ? raw.albumName.trim().slice(0, 80) : 'Trade Binder',
      items,
      totalCopies: items.reduce((s, i) => s + i.qty, 0),
      truncated: Boolean(raw.truncated),
      updatedAt: parseTimestampMs(raw.updatedAt),
    };
  }

  let wishlist: FriendWishlistPayload | null = null;
  if (wishRes && wishRes.exists()) {
    const raw = wishRes.data() as Record<string, unknown>;
    const items = Array.isArray(raw.items)
      ? raw.items.slice(0, 1500).map(sanitizeSharedWishlistItem).filter((c): c is FriendSharedWishlistItem => c !== null)
      : [];
    wishlist = {
      ownerUid: typeof raw.ownerUid === 'string' ? raw.ownerUid : friendUid,
      items,
      totalCopies: items.reduce((s, i) => s + i.qty, 0),
      truncated: Boolean(raw.truncated),
      updatedAt: parseTimestampMs(raw.updatedAt),
    };
  }

  return {
    profile,
    decksIndex,
    tradeBinder,
    wishlist,
    loadedAt: Date.now(),
  };
}

/**
 * Lightweight fetch for Companion / deck picker: reads ONLY `friend_profiles/{uid}` and
 * (when enabled) `decks_index`, skipping heavy `trade_binder` & `wishlist` payloads.
 */
export async function fetchFriendDecksOnly(
  friendUid: string,
  forceServer = false
): Promise<{ profile: FriendProfileRecord | null; decksIndex: FriendDecksIndexPayload | null }> {
  if (!friendUid) return { profile: null, decksIndex: null };
  const readDoc = forceServer ? getDocPreferServer : getDoc;
  let profile: FriendProfileRecord | null = null;
  try {
    const snap = await readDoc(doc(db, 'friend_profiles', friendUid));
    if (snap.exists()) {
      profile = parseFriendProfileDoc(friendUid, snap.data() as Record<string, unknown>);
    }
  } catch (err) {
    const code = (err as { code?: string })?.code || '';
    if (code === 'permission-denied' || code === 'not-found') {
      return { profile: null, decksIndex: null };
    }
    throw err;
  }
  if (!profile || !profile.shareDecks) {
    return { profile, decksIndex: null };
  }
  let decksIndex: FriendDecksIndexPayload | null = null;
  try {
    const decksRes = await readDoc(doc(db, 'friend_shares', friendUid, 'payloads', 'decks_index'));
    if (decksRes.exists()) {
      const raw = decksRes.data() as Record<string, unknown>;
      const decksList = Array.isArray(raw.decks)
        ? raw.decks
            .slice(0, 100)
            .map(sanitizeSharedDeckSummary)
            .filter((d): d is FriendSharedDeckSummary => d !== null)
        : [];
      decksIndex = {
        ownerUid: typeof raw.ownerUid === 'string' ? raw.ownerUid : friendUid,
        decks: decksList,
        updatedAt: parseTimestampMs(raw.updatedAt),
      };
    }
  } catch (err) {
    const code = (err as { code?: string })?.code || '';
    if (code !== 'permission-denied' && code !== 'not-found') throw err;
  }
  return { profile, decksIndex };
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
  const emptyMap = new Map<string, string>();
  const stripNotesOnRead = (c: unknown) => {
    const normalized = normalizeV1DeckCard(c, emptyMap);
    const { notes: _notes, ...rest } = normalized;
    return rest;
  };
  const mainboard = Array.isArray(d.mainboard)
    ? d.mainboard
        .slice(0, 300)
        .filter((c: unknown) => Boolean(c && typeof c === 'object'))
        .map(stripNotesOnRead)
    : [];
  const sideboard = Array.isArray(d.sideboard)
    ? d.sideboard
        .slice(0, 100)
        .filter((c: unknown) => Boolean(c && typeof c === 'object'))
        .map(stripNotesOnRead)
    : [];
  const commander =
    d.commander && typeof d.commander === 'object'
      ? { ...stripNotesOnRead(d.commander), qty: 1, isCommander: true }
      : null;
  const partnerCommander =
    d.partnerCommander && typeof d.partnerCommander === 'object'
      ? { ...stripNotesOnRead(d.partnerCommander), qty: 1, isCommander: true }
      : null;

  const safeDeck: DeckRecord = {
    id: sanitizeFirestoreDocId(d.id || deckId, 'deck'),
    name: typeof d.name === 'string' && d.name.trim() ? d.name.trim().slice(0, 150) : 'Mazzo Condiviso',
    format: normalizeV1Format(d.format),
    description: typeof d.description === 'string' ? d.description.slice(0, 4000) : '',
    coverImage: sanitizeScryfallImageUrl(typeof d.coverImage === 'string' ? d.coverImage : undefined) || commander?.image || mainboard[0]?.image,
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
            name: typeof g.name === 'string' && g.name.trim() ? g.name.trim().slice(0, 60) : 'Gruppo',
            color: resolveColorHex(typeof g.color === 'string' ? g.color : '#818cf8'),
          }))
      : [],
    versions: [],
    isPublic: Boolean(d.isPublic),
    shareWithFriends: true,
    shareId: typeof d.shareId === 'string' ? d.shareId.slice(0, 64) : undefined,
    createdAt: parseTimestampMs(d.createdAt),
    updatedAt: parseTimestampMs(d.updatedAt),
  };

  return {
    deckId: typeof raw.deckId === 'string' ? raw.deckId : deckId,
    ownerUid: typeof raw.ownerUid === 'string' ? raw.ownerUid : friendUid,
    ownerName: clampDisplayName(typeof raw.ownerName === 'string' ? raw.ownerName : undefined),
    deck: safeDeck,
    updatedAt: parseTimestampMs(raw.updatedAt),
  };
}

/**
 * GDPR Art. 17 complete social erasure: deletes friend code lookup, all friend share payloads & deck snapshots,
 * friend_profiles/{uid}, and all friendships the user is allowed to delete (excluding blocks placed by others).
 */
export async function deleteUserSocialData(uid: string): Promise<void> {
  if (!uid) return;

  // 1. Read friendCode from authoritative server before removing profile (propagate real network errors)
  let friendCode = '';
  try {
    const profSnap = await getDocPreferServer(doc(db, 'friend_profiles', uid));
    if (profSnap.exists()) {
      const code = profSnap.data()?.friendCode;
      if (typeof code === 'string' && isValidFriendCode(code)) {
        friendCode = normalizeFriendCode(code);
      }
    }
  } catch (err) {
    const code = (err as { code?: string })?.code || '';
    if (code !== 'not-found' && code !== 'permission-denied') throw err;
  }

  // 2. Delete all friend_shares/{uid}/decks/* and payloads/*
  await clearUserFriendSharedDecks(uid, undefined, true);
  await safeDeleteDoc(['friend_shares', uid, 'payloads', 'trade_binder'], true);
  await safeDeleteDoc(['friend_shares', uid, 'payloads', 'wishlist'], true);
  await safeDeleteDoc(['friend_shares', uid, 'payloads', 'decks_index'], true);

  // 3. Delete friend_codes/{code} + friend_profiles/{uid} atomically in one writeBatch (fallback to safeDeleteDoc)
  if (friendCode) {
    try {
      const batch = writeBatch(db);
      batch.delete(doc(db, 'friend_codes', friendCode));
      batch.delete(doc(db, 'friend_profiles', uid));
      await batch.commit();
    } catch {
      await safeDeleteDoc(['friend_codes', friendCode], true);
      await safeDeleteDoc(['friend_profiles', uid], true);
    }
  } else {
    await safeDeleteDoc(['friend_profiles', uid], true);
  }

  // 5. Delete friendships where user is allowed (never attempts to unblock a block set by another user).
  // For friendships blocked by the other user, best-effort GDPR Art. 17 anonymization of our own cached name.
  const fsSnap = await getDocsPreferServer(
    query(collection(db, 'friendships'), where('users', 'array-contains', uid))
  );
  const deletableIds: string[] = [];
  const anonymizeTargets: Array<{ id: string; field: 'requesterName' | 'recipientName' }> = [];
  for (const d of fsSnap.docs) {
    const data = d.data() as Record<string, unknown>;
    if (data.status === 'blocked' && data.blockedBy !== uid) {
      const field =
        data.requesterUid === uid
          ? 'requesterName'
          : data.recipientUid === uid
            ? 'recipientName'
            : null;
      if (field) {
        anonymizeTargets.push({ id: d.id, field });
      }
      continue;
    }
    deletableIds.push(d.id);
  }
  if (anonymizeTargets.length > 0) {
    const CONCURRENCY = 10;
    for (let i = 0; i < anonymizeTargets.length; i += CONCURRENCY) {
      const slice = anonymizeTargets.slice(i, i + CONCURRENCY);
      await Promise.allSettled(
        slice.map((t) =>
          updateDoc(doc(db, 'friendships', t.id), {
            [t.field]: 'Utente eliminato',
            updatedAt: serverTimestamp(),
          })
        )
      );
    }
  }
  const CHUNK = 400;
  for (let i = 0; i < deletableIds.length; i += CHUNK) {
    const batch = writeBatch(db);
    for (const id of deletableIds.slice(i, i + CHUNK)) {
      batch.delete(doc(db, 'friendships', id));
    }
    await batch.commit();
  }

  // 6. GDPR Art. 17: delete all online Arena challenge invites sent or received by this user
  const { deleteUserArenaInvites } = await import('./arenaInvitesService');
  await deleteUserArenaInvites(uid);
}

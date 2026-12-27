import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocFromServer,
  getDocs,
  getDocsFromServer,
  limit,
  onSnapshot,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  writeBatch,
  type Unsubscribe,
} from 'firebase/firestore';
import { db } from './firebase';
import { stripUndefined } from './firestoreVault';
import { generateId } from './mtgUtils';
import {
  ARENA_ALLOWED_FORMATS,
  isValidArenaRoomCode,
  normalizeArenaRoomCode,
} from './arenaRoomCode';
import type { ArenaInviteRecord } from '../types/arena';
import type { DeckFormat } from '../types/mtg';

const INVITE_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours

function parseTimestampMs(val: unknown): number {
  if (val && typeof val === 'object' && typeof (val as { toMillis?: () => number }).toMillis === 'function') {
    const ms = (val as { toMillis: () => number }).toMillis();
    if (Number.isFinite(ms) && ms > 0) return ms;
  }
  const n = Number(val);
  return Number.isFinite(n) && n > 0 ? n : Date.now();
}

function getDocsPreferServer(q: ReturnType<typeof query>) {
  return typeof getDocsFromServer === 'function' ? getDocsFromServer(q) : getDocs(q);
}

function getDocPreferServer(ref: ReturnType<typeof doc>) {
  return typeof getDocFromServer === 'function' ? getDocFromServer(ref) : getDoc(ref);
}

function parseArenaInviteDoc(id: string, raw: Record<string, unknown>): ArenaInviteRecord | null {
  if (!raw || typeof raw !== 'object') return null;
  const roomCode = normalizeArenaRoomCode(typeof raw.roomCode === 'string' ? raw.roomCode : '');
  if (!isValidArenaRoomCode(roomCode)) return null;
  const hostUid = typeof raw.hostUid === 'string' ? raw.hostUid : '';
  const recipientUid = typeof raw.recipientUid === 'string' ? raw.recipientUid : '';
  if (!hostUid || !recipientUid) return null;
  const status = raw.status;
  if (status !== 'pending' && status !== 'accepted' && status !== 'declined' && status !== 'cancelled') {
    return null;
  }
  const format =
    typeof raw.format === 'string' && ARENA_ALLOWED_FORMATS.has(raw.format)
      ? (raw.format as DeckFormat)
      : 'Commander';

  return {
    id: typeof raw.id === 'string' ? raw.id : id,
    roomCode,
    hostUid,
    hostName: typeof raw.hostName === 'string' && raw.hostName.trim() ? raw.hostName.trim().slice(0, 100) : 'Amico',
    recipientUid,
    recipientName:
      typeof raw.recipientName === 'string' && raw.recipientName.trim()
        ? raw.recipientName.trim().slice(0, 100)
        : 'Amico',
    format,
    maxPlayers: Math.max(2, Math.min(4, Math.round(Number(raw.maxPlayers) || 2))),
    hostDeckName:
      typeof raw.hostDeckName === 'string' && raw.hostDeckName.trim()
        ? raw.hostDeckName.trim().slice(0, 140)
        : undefined,
    status,
    createdAt: parseTimestampMs(raw.createdAt),
    updatedAt: parseTimestampMs(raw.updatedAt),
    expireAt: parseTimestampMs(raw.expireAt),
  };
}

export function subscribeIncomingArenaInvites(
  uid: string,
  onData: (invites: ArenaInviteRecord[]) => void,
  onError?: (err: Error) => void
): Unsubscribe {
  const q = query(
    collection(db, 'arena_invites'),
    where('recipientUid', '==', uid),
    where('status', '==', 'pending'),
    orderBy('expireAt', 'desc'),
    limit(50)
  );
  return onSnapshot(
    q,
    (snap) => {
      const now = Date.now();
      const list: ArenaInviteRecord[] = [];
      snap.forEach((d) => {
        const parsed = parseArenaInviteDoc(d.id, d.data() as Record<string, unknown>);
        if (parsed && parsed.status === 'pending' && parsed.expireAt > now) {
          list.push(parsed);
        }
      });
      list.sort((a, b) => b.createdAt - a.createdAt);
      onData(list);
    },
    (err) => {
      onError?.(err);
    }
  );
}

export function subscribeOutgoingArenaInvites(
  uid: string,
  onData: (invites: ArenaInviteRecord[]) => void,
  onError?: (err: Error) => void
): Unsubscribe {
  const q = query(
    collection(db, 'arena_invites'),
    where('hostUid', '==', uid),
    orderBy('createdAt', 'desc'),
    limit(50)
  );
  return onSnapshot(
    q,
    (snap) => {
      const now = Date.now();
      const list: ArenaInviteRecord[] = [];
      snap.forEach((d) => {
        const parsed = parseArenaInviteDoc(d.id, d.data() as Record<string, unknown>);
        if (parsed && parsed.expireAt > now) {
          list.push(parsed);
        }
      });
      list.sort((a, b) => b.createdAt - a.createdAt);
      onData(list.slice(0, 25));
    },
    (err) => {
      onError?.(err);
    }
  );
}

export async function sendArenaChallengeInvite(params: {
  roomCode: string;
  hostUid: string;
  hostName: string;
  recipientUid: string;
  recipientName: string;
  format: DeckFormat;
  maxPlayers: number;
  hostDeckName?: string;
}): Promise<ArenaInviteRecord> {
  const roomCode = normalizeArenaRoomCode(params.roomCode);
  if (!isValidArenaRoomCode(roomCode)) {
    throw new Error('Codice stanza Arena non valido.');
  }
  if (!params.hostUid || !params.recipientUid || params.hostUid === params.recipientUid) {
    throw new Error('Destinatario sfida non valido.');
  }
  const now = Date.now();
  const id = generateId('ainv').replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 64);
  const safeFormat: DeckFormat = ARENA_ALLOWED_FORMATS.has(params.format) ? params.format : 'Commander';
  const maxPlayers = Math.max(2, Math.min(4, Math.round(Number(params.maxPlayers) || 2)));
  const hostName = String(params.hostName || 'Giocatore').trim().slice(0, 100) || 'Giocatore';
  const recipientName = String(params.recipientName || 'Amico').trim().slice(0, 100) || 'Amico';
  const hostDeckName = params.hostDeckName ? String(params.hostDeckName).trim().slice(0, 140) : undefined;
  const expireDate = new Date(now + INVITE_TTL_MS);

  const record: ArenaInviteRecord = {
    id,
    roomCode,
    hostUid: params.hostUid,
    hostName,
    recipientUid: params.recipientUid,
    recipientName,
    format: safeFormat,
    maxPlayers,
    ...(hostDeckName ? { hostDeckName } : {}),
    status: 'pending',
    createdAt: now,
    updatedAt: now,
    expireAt: expireDate.getTime(),
  };

  await setDoc(
    doc(db, 'arena_invites', id),
    stripUndefined({
      ...record,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
      expireAt: expireDate,
    })
  );

  return record;
}

export async function respondToArenaInvite(
  inviteId: string,
  status: 'accepted' | 'declined' | 'cancelled'
): Promise<void> {
  if (!inviteId) return;
  await updateDoc(doc(db, 'arena_invites', inviteId), {
    status,
    updatedAt: serverTimestamp(),
  });
}

export async function deleteArenaInvite(inviteId: string): Promise<void> {
  if (!inviteId) return;
  await deleteDoc(doc(db, 'arena_invites', inviteId));
}

/**
 * GDPR Art. 17 complete erasure of all Arena invites sent or received by `uid`.
 * Uses per-doc fallback on batch permission-denied so a concurrently expired/deleted invite
 * never aborts the entire 400-op deletion batch, and probes for leftovers after max pages.
 */
export async function deleteUserArenaInvites(uid: string): Promise<void> {
  if (!uid) return;
  const ignoreNotFound = (err: unknown) => {
    const code = (err as { code?: string })?.code || '';
    if (code === 'not-found') return null;
    throw err;
  };
  const MAX_PAGES = 20;
  let reachedMaxPages = false;
  for (let page = 0; page < MAX_PAGES; page++) {
    const ids = new Set<string>();
    const [sentSnap, recvSnap] = await Promise.all([
      getDocsPreferServer(query(collection(db, 'arena_invites'), where('hostUid', '==', uid), limit(400))).catch(ignoreNotFound),
      getDocsPreferServer(query(collection(db, 'arena_invites'), where('recipientUid', '==', uid), limit(400))).catch(ignoreNotFound),
    ]);
    if (sentSnap) {
      for (const d of sentSnap.docs) ids.add(d.id);
    }
    if (recvSnap) {
      for (const d of recvSnap.docs) ids.add(d.id);
    }
    const allIds = Array.from(ids);
    if (allIds.length === 0) break;
    const CHUNK = 400;
    for (let i = 0; i < allIds.length; i += CHUNK) {
      const slice = allIds.slice(i, i + CHUNK);
      const batch = writeBatch(db);
      for (const id of slice) {
        batch.delete(doc(db, 'arena_invites', id));
      }
      try {
        await batch.commit();
      } catch (err) {
        const code = (err as { code?: string })?.code || '';
        if (code !== 'permission-denied' && code !== 'not-found') throw err;
        // A concurrently TTL-expired or counterparty-deleted invite triggers resource == null -> permission-denied.
        // Fall back to per-doc delete and confirm absence so GDPR erasure succeeds cleanly.
        for (const id of slice) {
          const ref = doc(db, 'arena_invites', id);
          try {
            await deleteDoc(ref);
          } catch (singleErr) {
            const singleCode = (singleErr as { code?: string })?.code || '';
            if (singleCode === 'not-found') continue;
            if (singleCode === 'permission-denied') {
              const checkSnap = await getDocPreferServer(ref).catch(() => null);
              if (!checkSnap || !checkSnap.exists()) continue;
            }
            throw singleErr;
          }
        }
      }
    }
    const moreRemaining = (sentSnap?.docs.length || 0) >= 400 || (recvSnap?.docs.length || 0) >= 400;
    if (!moreRemaining) break;
    if (page === MAX_PAGES - 1) reachedMaxPages = true;
  }
  if (reachedMaxPages) {
    const [remSent, remRecv] = await Promise.all([
      getDocsPreferServer(query(collection(db, 'arena_invites'), where('hostUid', '==', uid), limit(1))).catch(ignoreNotFound),
      getDocsPreferServer(query(collection(db, 'arena_invites'), where('recipientUid', '==', uid), limit(1))).catch(ignoreNotFound),
    ]);
    if ((remSent?.docs.length || 0) > 0 || (remRecv?.docs.length || 0) > 0) {
      throw new Error('Cancellazione inviti Arena incompleta: riprova per eliminare gli elementi residui.');
    }
  }
}

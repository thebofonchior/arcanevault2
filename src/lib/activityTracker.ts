import {
  collection,
  deleteDoc,
  doc,
  getDocs,
  limit,
  onSnapshot,
  orderBy,
  query,
  setDoc,
  where,
  writeBatch,
  type Unsubscribe,
} from 'firebase/firestore';
import { db } from './firebase';
import { stripUndefined } from './firestoreVault';
import { generateId, sanitizeHttpsUrl } from './mtgUtils';
import type {
  ActivityCategory,
  ActivityLogRecord,
  DeviceType,
  PresenceStatus,
  UserPresenceRecord,
} from '../types/monitoring';

export const PRESENCE_HEARTBEAT_MS = 45_000;
export const PRESENCE_IDLE_AFTER_MS = 180_000; // 3 minutes without interaction -> idle
export const PRESENCE_OFFLINE_THRESHOLD_MS = 115_000; // > 2.5 heartbeats without update -> offline
export const ACTIVITY_LOG_TTL_MS = 14 * 24 * 60 * 60 * 1000; // 14-day retention TTL

let tabSessionId = generateId('sess');
let tabSessionStartedAt = Date.now();
let lastPresenceSnapshot: UserPresenceRecord | null = null;
let lastActivitySignature = '';
let lastActivitySignatureAt = 0;
let liveDetailOverride: { path: string; detail: string } | null = null;
let telemetryConsentEnabled = false;

export function setTelemetryConsentRuntime(enabled: boolean): void {
  telemetryConsentEnabled = Boolean(enabled);
  if (!telemetryConsentEnabled) {
    lastPresenceSnapshot = null;
    liveDetailOverride = null;
  }
}

export function isTelemetryConsentEnabled(): boolean {
  return telemetryConsentEnabled;
}

export function getTabSessionId(): string {
  return tabSessionId;
}

export function resetTabSession(): void {
  tabSessionId = generateId('sess');
  tabSessionStartedAt = Date.now();
  lastPresenceSnapshot = null;
  lastActivitySignature = '';
  lastActivitySignatureAt = 0;
  liveDetailOverride = null;
}

export function setLiveContextDetail(path: string, detail?: string): void {
  if (!telemetryConsentEnabled) return;
  const clean = clampOptionalString(detail, 250);
  if (!clean) {
    if (liveDetailOverride?.path === path) liveDetailOverride = null;
    return;
  }
  liveDetailOverride = { path, detail: clean };
  if (lastPresenceSnapshot && lastPresenceSnapshot.currentPath === path) {
    const now = Date.now();
    lastPresenceSnapshot = {
      ...lastPresenceSnapshot,
      currentDetail: clean,
      lastSeenAt: now,
      updatedAt: now,
      status: 'online',
    };
    void setDoc(
      doc(db, 'user_presence', lastPresenceSnapshot.uid),
      stripUndefined(lastPresenceSnapshot)
    ).catch(() => {});
  }
}

export function getLiveContextDetailForPath(path: string): string | undefined {
  if (liveDetailOverride && liveDetailOverride.path === path) {
    return liveDetailOverride.detail;
  }
  return undefined;
}

export function getTabSessionStartedAt(): number {
  return tabSessionStartedAt;
}

export function clampString(value: string | undefined | null, maxLen: number): string {
  if (!value) return '';
  return String(value).trim().slice(0, maxLen);
}

export function clampOptionalString(
  value: string | undefined | null,
  maxLen: number
): string | undefined {
  const clean = clampString(value, maxLen);
  return clean.length > 0 ? clean : undefined;
}

export function clampInt(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.max(min, Math.min(max, Math.round(value)));
}

export function detectDeviceType(width?: number): DeviceType {
  const w =
    typeof width === 'number'
      ? width
      : typeof window !== 'undefined'
        ? window.innerWidth
        : 1280;
  if (w < 768) return 'mobile';
  if (w < 1024) return 'tablet';
  return 'desktop';
}

export function getCurrentViewportString(): string {
  if (typeof window === 'undefined') return 'unknown';
  return `${Math.round(window.innerWidth)}x${Math.round(window.innerHeight)}`.slice(0, 40);
}

export function getCurrentPathname(): string {
  if (typeof window === 'undefined') return '/';
  return clampString(window.location.pathname || '/', 200) || '/';
}

export interface RouteDescriptor {
  section: string;
  detail?: string;
}

export function describeRoute(
  pathname: string,
  decks: Array<{ id: string; name: string; format?: string }> = []
): RouteDescriptor {
  const path = (pathname || '/').trim();
  if (path === '/' || path === '') {
    return { section: 'Home', detail: 'Dashboard principale' };
  }
  if (path.startsWith('/collection')) {
    return { section: 'Collezione', detail: 'Gestione carte e album' };
  }
  if (path === '/decks/ai-builder') {
    return { section: 'AI Deck Builder', detail: 'Creazione mazzo assistita' };
  }
  if (path.startsWith('/decks/')) {
    const rawSegment = path.slice('/decks/'.length).split('/')[0] || '';
    let deckId = rawSegment;
    try {
      deckId = decodeURIComponent(rawSegment);
    } catch {
      // Keep raw segment if URL contains malformed percent-encoding
    }
    const deck = decks.find((d) => d.id === deckId);
    // Data minimization (GDPR Art. 5(1)(c)): never expose private deck names or raw IDs in telemetry
    return {
      section: 'Dettaglio Mazzo',
      detail: deck?.format ? `Editor mazzo (${deck.format})` : 'Editor mazzo',
    };
  }
  if (path.startsWith('/decks')) {
    return { section: 'Mazzi', detail: 'Elenco mazzi e cartelle' };
  }
  if (path.startsWith('/search')) {
    return { section: 'Ricerca Scryfall', detail: 'Ricerca carte globale' };
  }
  if (path.startsWith('/wishlist')) {
    return { section: 'Wishlist', detail: 'Monitoraggio carte desiderate' };
  }
  if (path.startsWith('/companion')) {
    return { section: 'Companion', detail: 'Segnapunti partita dal vivo' };
  }
  if (path.startsWith('/friends')) {
    return { section: 'Amici', detail: 'Lista amici e scambi' };
  }
  if (path.startsWith('/stats')) {
    return { section: 'Statistiche', detail: 'Analisi valore e distribuzione' };
  }
  if (path.startsWith('/import-export')) {
    return { section: 'Importa / Esporta', detail: 'Backup e importazione liste' };
  }
  if (path.startsWith('/admin')) {
    return { section: 'Monitoraggio Live', detail: 'Dashboard Admin' };
  }
  if (path.startsWith('/share/')) {
    return { section: 'Mazzo Condiviso', detail: 'Link pubblico' };
  }
  return { section: path };
}

/**
 * Computes the effective live presence state using both explicit status and heartbeat freshness.
 * Prevents "ghost online" users if a browser tab closes abruptly without firing pagehide.
 */
export function computeEffectivePresenceStatus(
  record: Pick<UserPresenceRecord, 'status' | 'lastSeenAt'>,
  nowMs = Date.now()
): PresenceStatus {
  if (record.status === 'offline') return 'offline';
  const age = Math.max(0, nowMs - (record.lastSeenAt || 0));
  if (age >= PRESENCE_OFFLINE_THRESHOLD_MS) return 'offline';
  if (record.status === 'idle') return 'idle';
  return 'online';
}

const relativeTimeFormatter =
  typeof Intl !== 'undefined' && typeof Intl.RelativeTimeFormat === 'function'
    ? new Intl.RelativeTimeFormat('it', { numeric: 'auto' })
    : null;

export function formatRelativeTimeIt(timestamp: number, nowMs = Date.now()): string {
  if (!timestamp || !Number.isFinite(timestamp)) return 'mai';
  const diffSec = Math.round((timestamp - nowMs) / 1000);
  const absSec = Math.abs(diffSec);
  if (absSec < 8) return 'adesso';

  if (relativeTimeFormatter) {
    if (absSec < 60) return relativeTimeFormatter.format(diffSec, 'second');
    const diffMin = Math.round(diffSec / 60);
    if (Math.abs(diffMin) < 60) return relativeTimeFormatter.format(diffMin, 'minute');
    const diffHour = Math.round(diffMin / 60);
    if (Math.abs(diffHour) < 24) return relativeTimeFormatter.format(diffHour, 'hour');
    const diffDay = Math.round(diffHour / 24);
    if (Math.abs(diffDay) < 30) return relativeTimeFormatter.format(diffDay, 'day');
    const diffMonth = Math.round(diffDay / 30);
    return relativeTimeFormatter.format(diffMonth, 'month');
  }

  if (absSec < 60) return `${absSec}s fa`;
  const min = Math.round(absSec / 60);
  if (min < 60) return `${min}m fa`;
  const hrs = Math.round(min / 60);
  if (hrs < 24) return `${hrs}h fa`;
  return `${Math.round(hrs / 24)}g fa`;
}

export function formatSessionDuration(startedAt: number, endAt = Date.now()): string {
  const diffMs = Math.max(0, endAt - startedAt);
  const totalMin = Math.floor(diffMs / 60_000);
  if (totalMin < 1) return '< 1m';
  if (totalMin < 60) return `${totalMin}m`;
  const hours = Math.floor(totalMin / 60);
  const remMin = totalMin % 60;
  return remMin > 0 ? `${hours}h ${remMin}m` : `${hours}h`;
}

export interface PresenceWriteInput {
  uid: string;
  email: string;
  displayName: string;
  photoUrl?: string | null;
  status: PresenceStatus;
  currentPath: string;
  currentSection: string;
  currentDetail?: string;
  lastAction?: string;
  lastActionAt?: number;
  cardsCount: number;
  decksCount: number;
  wishlistCount: number;
}

export function buildSafePresencePayload(
  input: PresenceWriteInput,
  nowMs = Date.now()
): UserPresenceRecord {
  const safePhoto = sanitizeHttpsUrl(input.photoUrl || undefined);
  // Normalize private deck/share path segments so raw IDs are minimized in presence records
  const normalizedPath =
    input.currentPath.startsWith('/decks/') && input.currentPath !== '/decks/ai-builder'
      ? '/decks/[redacted]'
      : input.currentPath.startsWith('/share/')
      ? '/share/[redacted]'
      : input.currentPath || '/';
  return {
    uid: clampString(input.uid, 128),
    email: clampString(input.email, 200),
    displayName: clampString(input.displayName || input.email?.split('@')[0] || 'Collezionista', 100),
    photoUrl: safePhoto ? clampOptionalString(safePhoto, 500) : undefined,
    status: input.status,
    currentPath: clampString(normalizedPath, 200) || '/',
    currentSection: clampString(input.currentSection || 'Home', 150) || 'Home',
    currentDetail: clampOptionalString(input.currentDetail, 250),
    lastAction: clampOptionalString(
      input.lastAction ?? lastPresenceSnapshot?.lastAction,
      250
    ),
    lastActionAt:
      input.lastActionAt ?? lastPresenceSnapshot?.lastActionAt ?? undefined,
    lastSeenAt: nowMs,
    sessionStartedAt: tabSessionStartedAt,
    cardsCount: clampInt(input.cardsCount, 0, 1_000_000),
    decksCount: clampInt(input.decksCount, 0, 10_000),
    wishlistCount: clampInt(input.wishlistCount, 0, 100_000),
    deviceType: detectDeviceType(),
    viewport: getCurrentViewportString(),
    sessionId: clampString(tabSessionId, 80),
    updatedAt: nowMs,
  };
}

export async function writeUserPresence(input: PresenceWriteInput): Promise<void> {
  if (!telemetryConsentEnabled || !input.uid) return;
  const payload = buildSafePresencePayload(input);
  lastPresenceSnapshot = payload;
  try {
    await setDoc(doc(db, 'user_presence', payload.uid), stripUndefined(payload));
  } catch {
    // Non-fatal: telemetry must never disrupt user workflows
  }
}

export async function markUserOffline(uid?: string): Promise<void> {
  if (!telemetryConsentEnabled) return;
  const targetUid = uid || lastPresenceSnapshot?.uid;
  if (!targetUid || !lastPresenceSnapshot || lastPresenceSnapshot.uid !== targetUid) return;
  const now = Date.now();
  const offlinePayload: UserPresenceRecord = {
    ...lastPresenceSnapshot,
    status: 'offline',
    lastSeenAt: now,
    updatedAt: now,
  };
  lastPresenceSnapshot = offlinePayload;
  try {
    await setDoc(doc(db, 'user_presence', targetUid), stripUndefined(offlinePayload));
  } catch {
    // Non-fatal best-effort offline transition
  }
}

export async function deleteOwnUserPresence(uid: string): Promise<void> {
  if (!uid) return;
  if (lastPresenceSnapshot?.uid === uid) {
    lastPresenceSnapshot = null;
  }
  try {
    await deleteDoc(doc(db, 'user_presence', uid));
  } catch {
    // Ignore if document does not exist or rules disallow
  }
}

export interface LogActivityInput {
  uid: string;
  email: string;
  displayName: string;
  category: ActivityCategory;
  action: string;
  summary: string;
  detail?: string;
  path?: string;
  /** Optional: also update the user's live presence lastAction immediately */
  syncPresenceAction?: boolean;
}

export function buildSafeActivityPayload(
  input: LogActivityInput,
  eventId = generateId('evt'),
  nowMs = Date.now()
): ActivityLogRecord {
  const rawPath = input.path || getCurrentPathname();
  const safePath =
    rawPath.startsWith('/decks/') && rawPath !== '/decks/ai-builder'
      ? '/decks/[redacted]'
      : rawPath.startsWith('/share/')
      ? '/share/[redacted]'
      : rawPath;
  return {
    id: clampString(eventId, 80),
    uid: clampString(input.uid, 128),
    email: clampString(input.email, 200),
    displayName: clampString(input.displayName || input.email?.split('@')[0] || 'Collezionista', 100),
    category: input.category,
    action: clampString(input.action, 60) || 'event',
    summary: clampString(input.summary, 250) || 'Attività utente',
    detail: clampOptionalString(input.detail, 300),
    path: clampString(safePath, 200) || '/',
    sessionId: clampString(tabSessionId, 80),
    timestamp: nowMs,
    expireAt: new Date(nowMs + ACTIVITY_LOG_TTL_MS),
  };
}

export async function logUserActivity(input: LogActivityInput): Promise<void> {
  if (!telemetryConsentEnabled || !input.uid) return;
  const now = Date.now();

  // Deduplicate identical rapid-fire events (e.g., double navigation or repeated clicks within 2s)
  const sig = `${input.uid}|${input.category}|${input.action}|${input.summary}|${input.detail || ''}`;
  if (sig === lastActivitySignature && now - lastActivitySignatureAt < 2000) {
    return;
  }
  lastActivitySignature = sig;
  lastActivitySignatureAt = now;

  const payload = buildSafeActivityPayload(input, generateId('evt'), now);

  if (lastPresenceSnapshot && lastPresenceSnapshot.uid === input.uid) {
    lastPresenceSnapshot = {
      ...lastPresenceSnapshot,
      lastAction: clampOptionalString(payload.summary, 250),
      lastActionAt: now,
      lastSeenAt: now,
      updatedAt: now,
      status: 'online',
    };
  }

  try {
    await setDoc(doc(db, 'activity_logs', payload.id), stripUndefined(payload));
    if (
      input.syncPresenceAction !== false &&
      lastPresenceSnapshot &&
      lastPresenceSnapshot.uid === input.uid
    ) {
      await setDoc(
        doc(db, 'user_presence', input.uid),
        stripUndefined(lastPresenceSnapshot)
      );
    }
  } catch {
    // Non-fatal: telemetry must never interrupt user actions
  }
}

export function subscribeAllUserPresence(
  onData: (users: UserPresenceRecord[]) => void,
  onError: (err: Error) => void
): Unsubscribe {
  const ref = collection(db, 'user_presence');
  return onSnapshot(
    ref,
    (snap) => {
      const list: UserPresenceRecord[] = [];
      snap.forEach((d) => {
        const raw = d.data() as Partial<UserPresenceRecord>;
        list.push({
          uid: raw.uid || d.id,
          email: String(raw.email || ''),
          displayName: String(raw.displayName || raw.email?.split('@')[0] || 'Utente'),
          photoUrl: sanitizeHttpsUrl(raw.photoUrl),
          status:
            raw.status === 'online' || raw.status === 'idle' || raw.status === 'offline'
              ? raw.status
              : 'offline',
          currentPath: String(raw.currentPath || '/'),
          currentSection: String(raw.currentSection || 'Home'),
          currentDetail: raw.currentDetail ? String(raw.currentDetail) : undefined,
          lastAction: raw.lastAction ? String(raw.lastAction) : undefined,
          lastActionAt: Number.isFinite(Number(raw.lastActionAt))
            ? Number(raw.lastActionAt)
            : undefined,
          lastSeenAt: Number(raw.lastSeenAt) || 0,
          sessionStartedAt: Number(raw.sessionStartedAt) || Number(raw.lastSeenAt) || 0,
          cardsCount: Number(raw.cardsCount) || 0,
          decksCount: Number(raw.decksCount) || 0,
          wishlistCount: Number(raw.wishlistCount) || 0,
          deviceType:
            raw.deviceType === 'mobile' || raw.deviceType === 'tablet' || raw.deviceType === 'desktop'
              ? raw.deviceType
              : 'desktop',
          viewport: String(raw.viewport || ''),
          sessionId: String(raw.sessionId || ''),
          updatedAt: Number(raw.updatedAt) || Number(raw.lastSeenAt) || 0,
        });
      });
      onData(list);
    },
    (err) => onError(err)
  );
}

export function subscribeActivityLogs(
  maxLogs: number,
  onData: (logs: ActivityLogRecord[]) => void,
  onError: (err: Error) => void
): Unsubscribe {
  const q = query(
    collection(db, 'activity_logs'),
    orderBy('timestamp', 'desc'),
    limit(Math.max(10, Math.min(500, maxLogs)))
  );
  return onSnapshot(
    q,
    (snap) => {
      const list: ActivityLogRecord[] = [];
      snap.forEach((d) => {
        const raw = d.data() as Partial<ActivityLogRecord>;
        list.push({
          id: raw.id || d.id,
          uid: String(raw.uid || ''),
          email: String(raw.email || ''),
          displayName: String(raw.displayName || raw.email?.split('@')[0] || 'Utente'),
          category: (raw.category as ActivityCategory) || 'navigation',
          action: String(raw.action || 'event'),
          summary: String(raw.summary || ''),
          detail: raw.detail ? String(raw.detail) : undefined,
          path: String(raw.path || '/'),
          sessionId: String(raw.sessionId || ''),
          timestamp: Number(raw.timestamp) || 0,
        });
      });
      onData(list);
    },
    (err) => onError(err)
  );
}

export async function deleteActivityLogsBatch(eventIds: string[]): Promise<void> {
  if (!eventIds.length) return;
  const CHUNK_SIZE = 400;
  for (let i = 0; i < eventIds.length; i += CHUNK_SIZE) {
    const slice = eventIds.slice(i, i + CHUNK_SIZE);
    const batch = writeBatch(db);
    for (const id of slice) {
      batch.delete(doc(db, 'activity_logs', id));
    }
    await batch.commit();
  }
}

export async function deleteActivityLogsOlderThan(cutoffMs: number, maxBatches = 15): Promise<number> {
  let totalDeleted = 0;
  for (let pass = 0; pass < maxBatches; pass++) {
    const q = query(
      collection(db, 'activity_logs'),
      where('timestamp', '<', cutoffMs),
      limit(400)
    );
    const snap = await getDocs(q);
    if (!snap.docs.length) break;
    const batch = writeBatch(db);
    for (const d of snap.docs) {
      batch.delete(d.ref);
    }
    await batch.commit();
    totalDeleted += snap.docs.length;
    if (snap.docs.length < 400) break;
  }
  return totalDeleted;
}

export async function deleteAllActivityLogs(maxBatches = 25): Promise<number> {
  let totalDeleted = 0;
  for (let pass = 0; pass < maxBatches; pass++) {
    const q = query(collection(db, 'activity_logs'), limit(400));
    const snap = await getDocs(q);
    if (!snap.docs.length) break;
    const batch = writeBatch(db);
    for (const d of snap.docs) {
      batch.delete(d.ref);
    }
    await batch.commit();
    totalDeleted += snap.docs.length;
    if (snap.docs.length < 400) break;
  }
  return totalDeleted;
}

export async function deleteUserPresenceDoc(uid: string): Promise<void> {
  if (!uid) return;
  await deleteDoc(doc(db, 'user_presence', uid));
}

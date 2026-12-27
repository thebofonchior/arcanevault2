import {
  collection,
  deleteDoc,
  doc,
  getDocs,
  getDocsFromServer,
  limit,
  onSnapshot,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  where,
  writeBatch,
  type Unsubscribe,
} from 'firebase/firestore';
import { db } from './firebase';
import { stripUndefined } from './firestoreVault';
import { generateId } from './mtgUtils';
import type {
  ActivityCategory,
  ActivityLogRecord,
  DeviceType,
  PresenceStatus,
  UserPresenceRecord,
} from '../types/monitoring';

export const PRESENCE_HEARTBEAT_MS = 150_000;
export const PRESENCE_IDLE_AFTER_MS = 180_000; // 3 minutes without interaction -> idle
export const PRESENCE_OFFLINE_THRESHOLD_MS = 375_000; // > 2.5 heartbeats without update -> offline (active tab)
export const PRESENCE_IDLE_OFFLINE_THRESHOLD_MS = 30 * 60_000; // 30 minutes idle without heartbeat -> offline
export const ACTIVITY_LOG_TTL_MS = 14 * 24 * 60 * 60 * 1000; // 14-day retention TTL
const TAB_SESSION_MAX_AGE_MS = 29 * 24 * 60 * 60 * 1000; // Refresh before firestore.rules 30-day sessionStartedAt floor

const FIRESTORE_GOOGLE_AVATAR_RE =
  /^https:\/\/([a-z0-9-]+\.)*googleusercontent\.com\/[A-Za-z0-9._~:/?#!$&'()*+,;=%|-]+$/;

/** Restrict presence avatars strictly to trusted Google avatar HTTPS hosts (exact parity with firestore.rules RE2 & CSP) */
export function sanitizeGoogleAvatarUrl(raw?: string | null): string | undefined {
  if (!raw || typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 500 || trimmed.includes('@')) return undefined;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:' || parsed.username || parsed.password || parsed.port) return undefined;
    const host = parsed.hostname.toLowerCase();
    if (host !== 'googleusercontent.com' && !host.endsWith('.googleusercontent.com')) {
      return undefined;
    }
    const serialized = parsed.toString();
    if (serialized.length > 500 || !FIRESTORE_GOOGLE_AVATAR_RE.test(serialized)) {
      return undefined;
    }
    return serialized;
  } catch {
    return undefined;
  }
}

export function normalizeTelemetryPath(rawPath?: string | null): string {
  const path = (rawPath || '/').trim() || '/';
  if (path.startsWith('/decks/') && path !== '/decks/ai-builder') {
    return '/decks/[redacted]';
  }
  if (path.startsWith('/share/')) {
    return '/share/[redacted]';
  }
  if (path.startsWith('/arena/')) {
    return '/arena/[redacted]';
  }
  return clampString(path, 200) || '/';
}

function parseFirestoreMillis(val: unknown): number {
  if (val && typeof val === 'object' && typeof (val as { toMillis?: () => number }).toMillis === 'function') {
    const ms = (val as { toMillis: () => number }).toMillis();
    if (Number.isFinite(ms) && ms > 0) return ms;
  }
  const n = Number(val);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

let tabSessionId = generateId('sess');
let tabSessionStartedAt = Date.now();
let presenceServerStampedSessionKey = '';
let lastPresenceSnapshot: UserPresenceRecord | null = null;
let lastActivitySignature = '';
let lastActivitySignatureAt = 0;
let liveDetailOverride: { path: string; detail: string } | null = null;
let lastDetailWriteAt = 0;
let telemetryConsentEnabled = false;
let presenceRevokeGen = 0;
const LIVE_DETAIL_MIN_INTERVAL_MS = 10_000;

function ensureFreshTabSession(nowMs = Date.now()): void {
  if (nowMs - tabSessionStartedAt >= TAB_SESSION_MAX_AGE_MS) {
    // Rotate sessionId together with sessionStartedAt to satisfy firestore.rules sessionStartedAt immutability per sessionId
    tabSessionId = generateId('sess');
    tabSessionStartedAt = nowMs;
    if (lastPresenceSnapshot) {
      lastPresenceSnapshot = {
        ...lastPresenceSnapshot,
        sessionId: clampString(tabSessionId, 80),
        sessionStartedAt: tabSessionStartedAt,
      };
    }
  }
}

async function writePresenceDocGuarded(
  uid: string,
  snapshot: UserPresenceRecord,
  gen: number,
  touchLastActionAt = false
): Promise<void> {
  if (!telemetryConsentEnabled || presenceRevokeGen !== gen || !uid) return;
  const sessionKey = `${uid}|${snapshot.sessionId}`;
  const isFirstForSession = presenceServerStampedSessionKey !== sessionKey;
  try {
    // Use serverTimestamp() for sessionStartedAt (first write per session) and lastActionAt (when touched),
    // and merge on subsequent heartbeats so slightly skewed device clocks (> +5m) never hit permission-denied!
    const {
      sessionStartedAt: _clientSessionStart,
      lastActionAt: _clientLastActionAt,
      ...restSnapshot
    } = snapshot;
    const wirePayload = stripUndefined({
      ...restSnapshot,
      ...(isFirstForSession ? { sessionStartedAt: serverTimestamp() } : {}),
      ...(touchLastActionAt && snapshot.lastActionAt !== undefined
        ? { lastActionAt: serverTimestamp() }
        : {}),
      lastSeenAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    if (isFirstForSession) {
      await setDoc(doc(db, 'user_presence', uid), wirePayload);
      presenceServerStampedSessionKey = sessionKey;
    } else {
      await setDoc(doc(db, 'user_presence', uid), wirePayload, { merge: true });
    }
    // If consent was revoked or deleteOwnUserPresence ran while this write was on the wire,
    // immediately remove the document so an in-flight write can NEVER resurrect user_presence/{uid}.
    if (presenceRevokeGen !== gen && !telemetryConsentEnabled) {
      await deleteDoc(doc(db, 'user_presence', uid)).catch(() => {});
    }
  } catch (err) {
    // If the presence doc was deleted (e.g. by admin) or rejected during merge, clear the stamp cache
    // so the next write performs a full create with fresh serverTimestamp() sessionStartedAt.
    const code = (err as { code?: string })?.code || '';
    if (code === 'permission-denied' || code === 'not-found') {
      if (presenceServerStampedSessionKey === sessionKey) {
        presenceServerStampedSessionKey = '';
      }
    }
    // Non-fatal: telemetry must never disrupt user workflows
  }
}

export function setTelemetryConsentRuntime(enabled: boolean): void {
  const next = Boolean(enabled);
  telemetryConsentEnabled = next;
  if (!next) {
    presenceRevokeGen++;
    presenceServerStampedSessionKey = '';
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
  presenceServerStampedSessionKey = '';
  lastPresenceSnapshot = null;
  lastActivitySignature = '';
  lastActivitySignatureAt = 0;
  liveDetailOverride = null;
}

export function setLiveContextDetail(path: string, detail?: string): void {
  if (!telemetryConsentEnabled) return;
  const normPath = normalizeTelemetryPath(path);
  const clean = clampOptionalString(detail, 250);
  if (!clean) {
    if (liveDetailOverride?.path === normPath) liveDetailOverride = null;
    return;
  }
  liveDetailOverride = { path: normPath, detail: clean };
  if (lastPresenceSnapshot && lastPresenceSnapshot.currentPath === normPath) {
    const now = Date.now();
    ensureFreshTabSession(now);
    const detailChanged = lastPresenceSnapshot.currentDetail !== clean;
    lastPresenceSnapshot = {
      ...lastPresenceSnapshot,
      currentDetail: clean,
      lastSeenAt: now,
      updatedAt: now,
      status: 'online',
    };
    // Throttle detail-only presence writes (>= 10s) to protect Spark quota and use serverTimestamp()
    if (detailChanged && now - lastDetailWriteAt >= LIVE_DETAIL_MIN_INTERVAL_MS) {
      lastDetailWriteAt = now;
      lastPresenceWriteAt = now;
      const gen = presenceRevokeGen;
      void writePresenceDocGuarded(lastPresenceSnapshot.uid, lastPresenceSnapshot, gen);
    }
  }
}

export function getLiveContextDetailForPath(path: string): string | undefined {
  const normPath = normalizeTelemetryPath(path);
  if (liveDetailOverride && liveDetailOverride.path === normPath) {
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
  if (path.startsWith('/arena')) {
    return { section: 'Arena Online', detail: 'Sfide Magic online con amici' };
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
  if (record.status === 'idle') {
    return age >= PRESENCE_IDLE_OFFLINE_THRESHOLD_MS ? 'offline' : 'idle';
  }
  if (age >= PRESENCE_OFFLINE_THRESHOLD_MS) return 'offline';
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
  const safePhoto = sanitizeGoogleAvatarUrl(input.photoUrl);
  // Normalize private deck/share path segments so raw IDs are minimized in presence records
  const normalizedPath = normalizeTelemetryPath(input.currentPath);
  return {
    uid: clampString(input.uid, 128),
    email: clampString(input.email, 254),
    displayName:
      clampString(input.displayName || input.email?.split('@')[0] || 'Collezionista', 100) ||
      'Collezionista',
    photoUrl: safePhoto ? clampOptionalString(safePhoto, 500) : undefined,
    status: input.status,
    currentPath: normalizedPath,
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

let lastPresenceWriteAt = 0;
const PRESENCE_SYNC_MIN_INTERVAL_MS = 20_000;

export async function writeUserPresence(input: PresenceWriteInput): Promise<void> {
  if (!telemetryConsentEnabled || !input.uid) return;
  const gen = presenceRevokeGen;
  const now = Date.now();
  ensureFreshTabSession(now);
  const payload = buildSafePresencePayload(input, now);
  lastPresenceSnapshot = payload;
  lastPresenceWriteAt = now;
  await writePresenceDocGuarded(payload.uid, payload, gen);
}

export async function markUserOffline(uid?: string): Promise<void> {
  if (!telemetryConsentEnabled) return;
  const gen = presenceRevokeGen;
  const targetUid = uid || lastPresenceSnapshot?.uid;
  if (!targetUid || !lastPresenceSnapshot || lastPresenceSnapshot.uid !== targetUid) return;
  const now = Date.now();
  ensureFreshTabSession(now);
  const offlinePayload: UserPresenceRecord = {
    ...lastPresenceSnapshot,
    status: 'offline',
    lastSeenAt: now,
    updatedAt: now,
  };
  lastPresenceSnapshot = offlinePayload;
  await writePresenceDocGuarded(targetUid, offlinePayload, gen);
}

export async function deleteOwnUserPresence(uid: string): Promise<void> {
  if (!uid) return;
  presenceRevokeGen++;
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
  const safePath = normalizeTelemetryPath(input.path || getCurrentPathname());
  return {
    id: clampString(eventId, 80),
    uid: clampString(input.uid, 128),
    email: clampString(input.email, 254),
    displayName:
      clampString(input.displayName || input.email?.split('@')[0] || 'Collezionista', 100) ||
      'Collezionista',
    category: input.category,
    action: clampString(input.action, 60) || 'event',
    summary: clampString(input.summary, 250) || 'Attività utente',
    detail: clampOptionalString(input.detail, 300),
    path: safePath,
    sessionId: clampString(tabSessionId, 80),
    timestamp: nowMs,
    expireAt: new Date(nowMs + ACTIVITY_LOG_TTL_MS),
  };
}

export async function logUserActivity(input: LogActivityInput): Promise<void> {
  if (!telemetryConsentEnabled || !input.uid) return;
  const gen = presenceRevokeGen;
  const now = Date.now();
  ensureFreshTabSession(now);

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
    // GDPR data minimization: omit plaintext email on live activity_logs writes (optional in firestore.rules)
    // and use serverTimestamp() to prevent clock-skew permission-denied and future-pinning
    const { email: _omittedEmail, ...minimizedPayload } = payload;
    await setDoc(
      doc(db, 'activity_logs', payload.id),
      stripUndefined({ ...minimizedPayload, timestamp: serverTimestamp() })
    );
  } catch {
    // Non-fatal: e.g. unverified email or offline
  }

  if (
    telemetryConsentEnabled &&
    presenceRevokeGen === gen &&
    input.syncPresenceAction !== false &&
    lastPresenceSnapshot &&
    lastPresenceSnapshot.uid === input.uid &&
    now - lastPresenceWriteAt >= PRESENCE_SYNC_MIN_INTERVAL_MS
  ) {
    lastPresenceWriteAt = now;
    await writePresenceDocGuarded(input.uid, lastPresenceSnapshot, gen, true);
  }
}

export function subscribeAllUserPresence(
  onData: (users: UserPresenceRecord[]) => void,
  onError: (err: Error) => void
): Unsubscribe {
  const q = query(
    collection(db, 'user_presence'),
    orderBy('lastSeenAt', 'desc'),
    limit(250)
  );
  return onSnapshot(
    q,
    (snap) => {
      const list: UserPresenceRecord[] = [];
      snap.forEach((d) => {
        const raw = d.data() as Partial<UserPresenceRecord>;
        const lastSeenAt = parseFirestoreMillis(raw.lastSeenAt);
        list.push({
          uid: raw.uid || d.id,
          email: String(raw.email || ''),
          displayName: String(raw.displayName || raw.email?.split('@')[0] || 'Utente'),
          photoUrl: sanitizeGoogleAvatarUrl(raw.photoUrl),
          status:
            raw.status === 'online' || raw.status === 'idle' || raw.status === 'offline'
              ? raw.status
              : 'offline',
          currentPath: String(raw.currentPath || '/'),
          currentSection: String(raw.currentSection || 'Home'),
          currentDetail: raw.currentDetail ? String(raw.currentDetail) : undefined,
          lastAction: raw.lastAction ? String(raw.lastAction) : undefined,
          lastActionAt: parseFirestoreMillis(raw.lastActionAt) || undefined,
          lastSeenAt,
          sessionStartedAt: parseFirestoreMillis(raw.sessionStartedAt) || lastSeenAt,
          cardsCount: Number(raw.cardsCount) || 0,
          decksCount: Number(raw.decksCount) || 0,
          wishlistCount: Number(raw.wishlistCount) || 0,
          deviceType:
            raw.deviceType === 'mobile' || raw.deviceType === 'tablet' || raw.deviceType === 'desktop'
              ? raw.deviceType
              : 'desktop',
          viewport: String(raw.viewport || ''),
          sessionId: String(raw.sessionId || ''),
          updatedAt: parseFirestoreMillis(raw.updatedAt) || lastSeenAt,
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
          timestamp: parseFirestoreMillis(raw.timestamp),
        });
      });
      onData(list);
    },
    (err) => onError(err)
  );
}

export async function deleteActivityLogsBatch(eventIds: string[]): Promise<number> {
  if (!eventIds.length) return 0;
  const CHUNK_SIZE = 400;
  let totalDeleted = 0;
  for (let i = 0; i < eventIds.length; i += CHUNK_SIZE) {
    const slice = eventIds.slice(i, i + CHUNK_SIZE);
    const batch = writeBatch(db);
    for (const id of slice) {
      batch.delete(doc(db, 'activity_logs', id));
    }
    await batch.commit();
    totalDeleted += slice.length;
  }
  return totalDeleted;
}

/**
 * GDPR Art. 7(3) consent revocation & Art. 17 self-erasure on Firebase Spark Free Plan:
 * deletes all `activity_logs` documents owned by `uid` (allowed by owner-scoped rule).
 */
export async function deleteOwnActivityLogs(uid: string, maxBatches = 100): Promise<number> {
  if (!uid) return 0;
  const fetchDocs = typeof getDocsFromServer === 'function' ? getDocsFromServer : getDocs;
  let totalDeleted = 0;
  let finished = false;
  for (let pass = 0; pass < maxBatches; pass++) {
    const q = query(
      collection(db, 'activity_logs'),
      where('uid', '==', uid),
      limit(400)
    );
    const snap = await fetchDocs(q);
    if (!snap.docs.length) {
      finished = true;
      break;
    }
    const batch = writeBatch(db);
    for (const d of snap.docs) {
      batch.delete(d.ref);
    }
    await batch.commit();
    totalDeleted += snap.docs.length;
    if (snap.docs.length < 400) {
      finished = true;
      break;
    }
  }
  if (!finished) {
    const probe = await fetchDocs(
      query(collection(db, 'activity_logs'), where('uid', '==', uid), limit(1))
    );
    if (probe.docs.length > 0) {
      throw new Error(
        `Rimozione log attività incompleta dopo ${maxBatches} batch (${totalDeleted} eliminati): riprova per completare la cancellazione GDPR.`
      );
    }
  }
  return totalDeleted;
}

export async function deleteActivityLogsOlderThan(cutoffMs: number, maxBatches = 15): Promise<number> {
  let totalDeleted = 0;
  let remainingBatches = maxBatches;
  // Query both Firestore Timestamp (serverTimestamp writes) and legacy numeric-ms timestamp documents
  const cutoffs: Array<Date | number> = [new Date(cutoffMs), cutoffMs];
  for (const cutoffValue of cutoffs) {
    for (let pass = 0; pass < remainingBatches; pass++) {
      const q = query(
        collection(db, 'activity_logs'),
        where('timestamp', '<', cutoffValue),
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
      remainingBatches--;
      if (snap.docs.length < 400 || remainingBatches <= 0) break;
    }
    if (remainingBatches <= 0) break;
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

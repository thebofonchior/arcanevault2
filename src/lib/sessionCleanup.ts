/**
 * Lightweight, zero-heavy-dependency client session cache cleanup & cross-tab
 * session synchronization (used on sign-out, account switch, and GDPR Art. 17 deletion).
 */

const SESSION_CHANNEL_NAME = 'arcane-vault-session';
const SESSION_FALLBACK_KEY = 'av2_session_event_v1';

const LOCAL_EXACT_KEYS = [
  'arcane_vault_gemini_api_key',
  'arcane_vault_gemini_model',
  'av2_deck_bracket_combos_v1',
  'av2_pending_friend_invite',
  'arcane_vault_pending_friend_invite_v1',
];

const LOCAL_KEY_PREFIXES = [
  'arcane_vault_ai_review_v1_',
  'arcane_vault_ai_review_v2_',
  'arcane_vault_companion_v2',
  'av2_friends_synced_fp_v1_',
  'av2_friends_synced_fp_v2_',
];

const SESSION_EXACT_KEYS = [
  'av2_pending_friend_invite',
  'arcane_vault_pending_friend_invite_v1',
];

const cleanupHooks = new Set<() => void>();

export function registerSessionCleanupHook(hook: () => void): () => void {
  cleanupHooks.add(hook);
  return () => {
    cleanupHooks.delete(hook);
  };
}

export function clearAllClientSessionStorage(): void {
  try {
    if (typeof localStorage !== 'undefined') {
      for (const k of LOCAL_EXACT_KEYS) {
        localStorage.removeItem(k);
      }
      const toRemove: string[] = [];
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        // Preserve local Demo Companion match state when signing out of a real account
        if (k === 'arcane_vault_companion_v2_demo') continue;
        if (k && LOCAL_KEY_PREFIXES.some((prefix) => k.startsWith(prefix))) {
          toRemove.push(k);
        }
      }
      for (const k of toRemove) {
        localStorage.removeItem(k);
      }
    }
  } catch {
    // Ignore storage restriction errors
  }

  try {
    if (typeof sessionStorage !== 'undefined') {
      for (const k of SESSION_EXACT_KEYS) {
        sessionStorage.removeItem(k);
      }
    }
  } catch {
    // Ignore storage restriction errors
  }

  for (const hook of cleanupHooks) {
    try {
      hook();
    } catch {
      // Non-fatal
    }
  }
}

export interface CrossTabSessionEvent {
  type: 'account-deleting' | 'account-deleted' | 'signed-out';
  uid?: string;
  ts: number;
  eventId?: string;
}

let sessionEventCounter = 0;

export function broadcastSessionEvent(
  type: CrossTabSessionEvent['type'],
  uid?: string
): void {
  const ts = Date.now();
  const eventId = `${ts}_${++sessionEventCounter}_${Math.random().toString(36).slice(2, 8)}`;
  const payload: CrossTabSessionEvent = { type, uid, ts, eventId };
  try {
    if (typeof BroadcastChannel !== 'undefined') {
      const ch = new BroadcastChannel(SESSION_CHANNEL_NAME);
      ch.postMessage(payload);
      ch.close();
    }
  } catch {
    // Fall back to storage event
  }
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(SESSION_FALLBACK_KEY, JSON.stringify(payload));
      localStorage.removeItem(SESSION_FALLBACK_KEY);
    }
  } catch {
    // Ignore storage restrictions
  }
}

export function subscribeSessionEvents(
  handler: (event: CrossTabSessionEvent) => void
): () => void {
  let channel: BroadcastChannel | null = null;
  const handledEventKeys = new Set<string>();

  const dispatch = (raw: unknown) => {
    if (!raw || typeof raw !== 'object') return;
    const evt = raw as Partial<CrossTabSessionEvent>;
    if (
      evt.type !== 'account-deleting' &&
      evt.type !== 'account-deleted' &&
      evt.type !== 'signed-out'
    ) {
      return;
    }
    const ts = Number(evt.ts) || Date.now();
    const dedupKey =
      typeof evt.eventId === 'string' && evt.eventId
        ? evt.eventId
        : `${evt.type}:${evt.uid || ''}:${ts}`;
    // Deduplicate when both BroadcastChannel and storage event fire without dropping same-ms distinct events
    if (handledEventKeys.has(dedupKey)) return;
    handledEventKeys.add(dedupKey);
    if (handledEventKeys.size > 64) {
      const oldest = handledEventKeys.values().next().value;
      if (oldest) handledEventKeys.delete(oldest);
    }
    handler({
      type: evt.type,
      uid: typeof evt.uid === 'string' ? evt.uid : undefined,
      ts,
      eventId: typeof evt.eventId === 'string' ? evt.eventId : undefined,
    });
  };

  try {
    if (typeof BroadcastChannel !== 'undefined') {
      channel = new BroadcastChannel(SESSION_CHANNEL_NAME);
      channel.onmessage = (e) => dispatch(e.data);
    }
  } catch {
    channel = null;
  }

  const onStorage = (e: StorageEvent) => {
    if (e.key !== SESSION_FALLBACK_KEY || !e.newValue) return;
    try {
      dispatch(JSON.parse(e.newValue));
    } catch {
      // Ignore malformed storage payload
    }
  };

  if (typeof window !== 'undefined') {
    window.addEventListener('storage', onStorage);
  }

  return () => {
    try {
      channel?.close();
    } catch {
      // ignore
    }
    if (typeof window !== 'undefined') {
      window.removeEventListener('storage', onStorage);
    }
  };
}

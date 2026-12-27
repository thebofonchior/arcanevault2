import { initializeApp, getApps } from 'firebase/app';
import {
  getAuth,
  EmailAuthProvider,
  GoogleAuthProvider,
  signInWithEmailAndPassword,
  createUserWithEmailAndPassword,
  signInWithPopup,
  signInWithRedirect,
  getRedirectResult,
  reauthenticateWithCredential,
  reauthenticateWithPopup,
  sendPasswordResetEmail,
  sendEmailVerification,
  deleteUser,
  updateProfile,
  signOut,
  type User,
} from 'firebase/auth';
import {
  initializeFirestore,
  persistentLocalCache,
  persistentMultipleTabManager,
  getFirestore,
  enableNetwork,
  disableNetwork,
  waitForPendingWrites,
  terminate,
  clearIndexedDbPersistence,
  type Firestore,
} from 'firebase/firestore';

const ENV_FIREBASE_API_KEY = (import.meta.env.VITE_FIREBASE_API_KEY || '').trim();
const ENV_FIREBASE_AUTH_DOMAIN = (import.meta.env.VITE_FIREBASE_AUTH_DOMAIN || '').trim();
const ENV_FIREBASE_PROJECT_ID = (import.meta.env.VITE_FIREBASE_PROJECT_ID || '').trim();
const ENV_FIREBASE_STORAGE_BUCKET = (import.meta.env.VITE_FIREBASE_STORAGE_BUCKET || '').trim();
const ENV_FIREBASE_MESSAGING_SENDER_ID = (import.meta.env.VITE_FIREBASE_MESSAGING_SENDER_ID || '').trim();
const ENV_FIREBASE_APP_ID = (import.meta.env.VITE_FIREBASE_APP_ID || '').trim();
const ENV_FIREBASE_RECAPTCHA_SITE_KEY = (import.meta.env.VITE_FIREBASE_RECAPTCHA_SITE_KEY || '').trim();

/** True when all mandatory Firebase client variables are explicitly configured */
export const IS_FIREBASE_CONFIGURED = Boolean(
  ENV_FIREBASE_API_KEY && ENV_FIREBASE_PROJECT_ID && ENV_FIREBASE_APP_ID
);

/** Retained for backwards compatibility: true when Firebase env variables are missing */
export const IS_USING_FALLBACK_FIREBASE_CONFIG = !IS_FIREBASE_CONFIGURED;

export const FIREBASE_CONFIG = {
  apiKey: ENV_FIREBASE_API_KEY,
  authDomain: ENV_FIREBASE_AUTH_DOMAIN,
  projectId: ENV_FIREBASE_PROJECT_ID,
  storageBucket: ENV_FIREBASE_STORAGE_BUCKET,
  messagingSenderId: ENV_FIREBASE_MESSAGING_SENDER_ID,
  appId: ENV_FIREBASE_APP_ID,
  measurementId: import.meta.env.VITE_FIREBASE_MEASUREMENT_ID || undefined,
};

if (!IS_FIREBASE_CONFIGURED && typeof window !== 'undefined') {
  console.error(
    '[ArcaneVault] Configurazione Firebase mancante: imposta VITE_FIREBASE_API_KEY, VITE_FIREBASE_PROJECT_ID e VITE_FIREBASE_APP_ID.'
  );
}

const app = getApps().length ? getApps()[0] : initializeApp(FIREBASE_CONFIG);

export const auth = getAuth(app);

function createFirestoreInstance(): Firestore {
  try {
    return initializeFirestore(app, {
      localCache: persistentLocalCache({
        tabManager: persistentMultipleTabManager(),
      }),
      experimentalAutoDetectLongPolling: true,
    });
  } catch {
    try {
      // Fallback to memory cache while still preserving auto-detected long polling (safari/corporate proxies)
      return initializeFirestore(app, {
        experimentalAutoDetectLongPolling: true,
      });
    } catch {
      return getFirestore(app);
    }
  }
}

export let db: Firestore = createFirestoreInstance();

let firestoreLifecyclePromise: Promise<void> | null = null;
let pendingCacheClearPromise: Promise<void> | null = null;
let appCheckInitPromise: Promise<{ getToken: (forceRefresh?: boolean) => Promise<{ token: string }> } | null> | null = null;

function ensureAppCheckInitialized(): Promise<{ getToken: (forceRefresh?: boolean) => Promise<{ token: string }> } | null> {
  if (!IS_FIREBASE_CONFIGURED || !ENV_FIREBASE_RECAPTCHA_SITE_KEY || typeof window === 'undefined') {
    return Promise.resolve(null);
  }
  if (!appCheckInitPromise) {
    appCheckInitPromise = (async () => {
      const mod = await import('firebase/app-check');
      const ac = mod.initializeAppCheck(app, {
        provider: new mod.ReCaptchaV3Provider(ENV_FIREBASE_RECAPTCHA_SITE_KEY),
        isTokenAutoRefreshEnabled: true,
      });
      return {
        getToken: (force = false) => mod.getToken(ac, force),
      };
    })().catch(() => {
      // Reset on transient offline/network error so a single failure never poisons App Check for the session
      appCheckInitPromise = null;
      return null;
    });
  }
  return appCheckInitPromise;
}

/**
 * Optional opt-in Firebase App Check (ReCaptchaV3Provider) boot initializer when
 * VITE_FIREBASE_RECAPTCHA_SITE_KEY is configured. Safe no-op when unconfigured or non-browser.
 */
export function initAppCheckIfConfigured(): void {
  if (!IS_FIREBASE_CONFIGURED || !ENV_FIREBASE_RECAPTCHA_SITE_KEY || typeof window === 'undefined') {
    return;
  }
  void ensureAppCheckInitialized();
}

// Eagerly boot App Check when configured so early Firestore/Worker requests carry valid App Check tokens
initAppCheckIfConfigured();

/**
 * Optional opt-in Firebase App Check (ReCaptchaV3Provider) when VITE_FIREBASE_RECAPTCHA_SITE_KEY is configured.
 * Dynamically imported so builds without a site key pay zero extra bundle bytes.
 */
export async function getAppCheckTokenBestEffort(forceRefresh = false): Promise<string | null> {
  if (!IS_FIREBASE_CONFIGURED || !ENV_FIREBASE_RECAPTCHA_SITE_KEY || typeof window === 'undefined') {
    return null;
  }
  try {
    const handle = await ensureAppCheckInitialized();
    if (!handle) return null;
    const res = await handle.getToken(forceRefresh);
    return res?.token || null;
  } catch {
    return null;
  }
}

/**
 * Waits until any in-flight Firestore terminate / IndexedDB cache clear lifecycle transition completes
 * and a live `db` instance is ready, preventing calls on a terminated Firestore handle.
 */
export async function waitForFirestoreReady(): Promise<void> {
  while (firestoreLifecyclePromise) {
    try {
      await firestoreLifecyclePromise;
    } catch {
      // Non-fatal
    }
  }
}

async function terminateWithTimeout(instance: Firestore, timeoutMs = 3000): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  const termPromise = terminate(instance).then(
    () => true,
    () => true
  );
  try {
    return await Promise.race([
      termPromise,
      new Promise<boolean>((resolve) => {
        timer = setTimeout(() => resolve(false), timeoutMs);
      }),
    ]);
  } finally {
    if (timer !== null) clearTimeout(timer);
  }
}

async function deleteFirestoreIndexedDbFallback(): Promise<void> {
  if (typeof indexedDB === 'undefined') return;
  const idb = indexedDB as IDBFactory & {
    databases?: () => Promise<Array<{ name?: string }>>;
  };
  const names = new Set<string>();
  if (ENV_FIREBASE_PROJECT_ID) {
    names.add(`firestore/[DEFAULT]/${ENV_FIREBASE_PROJECT_ID}/main`);
  }
  if (typeof idb.databases === 'function') {
    let listTimer: ReturnType<typeof setTimeout> | null = null;
    const list = await Promise.race<Array<{ name?: string }>>([
      idb.databases().catch(() => []),
      new Promise<Array<{ name?: string }>>((resolve) => {
        listTimer = setTimeout(() => resolve([]), 400);
      }),
    ]);
    if (listTimer !== null) clearTimeout(listTimer);
    for (const entry of list) {
      if (entry?.name && entry.name.startsWith('firestore/')) {
        names.add(entry.name);
      }
    }
  }
  await Promise.all(
    Array.from(names).map(
      (name) =>
        new Promise<void>((resolve) => {
          let done = false;
          let fallbackTimer: ReturnType<typeof setTimeout> | null = null;
          const finish = () => {
            if (done) return;
            done = true;
            if (fallbackTimer !== null) {
              clearTimeout(fallbackTimer);
              fallbackTimer = null;
            }
            resolve();
          };
          fallbackTimer = setTimeout(finish, 600);
          try {
            const req = indexedDB.deleteDatabase(name);
            req.onsuccess = finish;
            req.onerror = finish;
            // Give secondary tabs a short window to terminate(db) before giving up on blocked
            req.onblocked = () => {
              if (fallbackTimer !== null) clearTimeout(fallbackTimer);
              fallbackTimer = setTimeout(finish, 600);
            };
          } catch {
            finish();
          }
        })
    )
  );
}

/**
 * Terminates this tab's Firestore handle without touching IndexedDB so another tab executing
 * GDPR deletion / logout can delete IndexedDB cleanly without hitting `onblocked`, then
 * re-initializes a fresh Firestore handle for future logins in this tab.
 * Unified behind `firestoreLifecyclePromise` so `waitForFirestoreReady()` prevents terminated-`db` races.
 */
export async function terminateFirestoreForCrossTabCleanup(): Promise<void> {
  if (firestoreLifecyclePromise) {
    await firestoreLifecyclePromise;
    return;
  }
  let runPromise: Promise<void> = Promise.resolve();
  runPromise = (async () => {
    try {
      const prevDb = db;
      let terminated = false;
      try {
        terminated = await terminateWithTimeout(prevDb, 3000);
        if (!terminated) {
          // Give IndexedDB lock release an extra window so createFirestoreInstance never re-binds a terminating handle
          await new Promise<void>((resolve) => setTimeout(resolve, 1200));
        }
      } finally {
        // Yield long enough for the deleting tab's clearIndexedDbPersistence / deleteDatabase (600+600ms) to finish cleanly
        await new Promise<void>((resolve) => setTimeout(resolve, 1400));
        try {
          db = createFirestoreInstance();
        } catch {
          // Non-fatal
        }
      }
    } catch {
      // Non-fatal
    } finally {
      if (firestoreLifecyclePromise === runPromise) {
        firestoreLifecyclePromise = null;
      }
    }
  })();
  firestoreLifecyclePromise = runPromise;
  return runPromise;
}

/**
 * Scrubs local Firestore IndexedDB caches on logout, account switch, and GDPR Art. 17 deletion
 * by terminating the active Firestore handle first so `clearIndexedDbPersistence` / `deleteDatabase`
 * does not deadlock on `onblocked`, then re-initializing a clean Firestore instance.
 * Serialized behind `firestoreLifecyclePromise` so concurrent callers wait cleanly.
 */
export async function clearFirestoreLocalCacheBestEffort(): Promise<void> {
  if (pendingCacheClearPromise) {
    return pendingCacheClearPromise;
  }
  const priorLifecycle = firestoreLifecyclePromise;
  let runPromise: Promise<void> = Promise.resolve();
  runPromise = (async () => {
    try {
      if (priorLifecycle) {
        await priorLifecycle.catch(() => undefined);
      }
      const prevDb = db;
      try {
        const terminated = await terminateWithTimeout(prevDb, 3000);
        if (!terminated) {
          await new Promise<void>((resolve) => setTimeout(resolve, 600));
        }
        // Race clearIndexedDbPersistence against a hard 1500ms timeout so cross-tab onblocked NEVER deadlocks!
        let clearTimer: ReturnType<typeof setTimeout> | null = null;
        const clearOutcome = await Promise.race<'completed' | 'error' | 'timeout'>([
          clearIndexedDbPersistence(prevDb).then(
            () => 'completed' as const,
            () => 'error' as const
          ),
          new Promise<'timeout'>((resolve) => {
            clearTimer = setTimeout(() => resolve('timeout'), 1500);
          }),
        ]);
        if (clearTimer !== null) clearTimeout(clearTimer);
        if (clearOutcome !== 'completed') {
          await deleteFirestoreIndexedDbFallback();
        }
      } finally {
        // Re-initialize live ES module binding so subsequent logins in the same tab ALWAYS work cleanly
        db = createFirestoreInstance();
      }
    } catch {
      // Non-fatal
    } finally {
      if (pendingCacheClearPromise === runPromise) {
        pendingCacheClearPromise = null;
      }
      if (firestoreLifecyclePromise === runPromise) {
        firestoreLifecyclePromise = null;
      }
    }
  })();
  pendingCacheClearPromise = runPromise;
  firestoreLifecyclePromise = runPromise;
  return runPromise;
}

async function raceWithTimeout(promise: Promise<unknown>, timeoutMs: number): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  try {
    await Promise.race([
      promise.catch(() => undefined),
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, timeoutMs);
      }),
    ]);
  } finally {
    if (timer !== null) clearTimeout(timer);
  }
}

/**
 * Ensures Firestore's network transport is active (essential after mobile Safari/PWA
 * backgrounding or Wi-Fi/cellular switches where WebChannel streams can silently stall).
 * When `resetConnection` is true, cycles disableNetwork -> enableNetwork to drop dead sockets
 * while bounding each step so a stalled IndexedDB multi-tab lock never hangs or leaves db offline.
 */
export async function reconnectFirestoreNetwork(resetConnection = false): Promise<void> {
  if (!IS_FIREBASE_CONFIGURED) return;
  try {
    await waitForFirestoreReady();
    if (resetConnection && typeof disableNetwork === 'function') {
      try {
        await raceWithTimeout(disableNetwork(db), 4000);
      } finally {
        if (typeof enableNetwork === 'function') {
          await raceWithTimeout(enableNetwork(db), 4000);
        }
      }
      return;
    }
    if (typeof enableNetwork === 'function') {
      await raceWithTimeout(enableNetwork(db), 4000);
    }
  } catch {
    // Non-fatal: caller handles subsequent read/write errors
  }
}

/**
 * Waits until all locally queued IndexedDB writes have been acknowledged by the Firestore backend,
 * bounded by a timeout so offline clients never hang indefinitely.
 */
export async function flushPendingFirestoreWrites(timeoutMs = 15000): Promise<boolean> {
  if (!IS_FIREBASE_CONFIGURED || typeof waitForPendingWrites !== 'function') return true;
  let timer: ReturnType<typeof setTimeout> | null = null;
  try {
    await waitForFirestoreReady();
    const flushed = await Promise.race<boolean>([
      waitForPendingWrites(db).then(() => true),
      new Promise<boolean>((resolve) => {
        timer = setTimeout(() => resolve(false), timeoutMs);
      }),
    ]);
    return flushed;
  } catch {
    return false;
  } finally {
    if (timer !== null) clearTimeout(timer);
  }
}

const googleProvider = new GoogleAuthProvider();
googleProvider.setCustomParameters({ prompt: 'select_account' });

function assertFirebaseConfigured(): void {
  if (!IS_FIREBASE_CONFIGURED && typeof window !== 'undefined') {
    const err = new Error(
      'Configurazione Firebase non presente in questa build. Contatta l’amministratore o usa la Modalità Demo.'
    ) as Error & { code?: string };
    err.code = 'auth/configuration-not-found';
    throw err;
  }
}

function isSameOriginAuthDomain(): boolean {
  if (typeof window === 'undefined') return false;
  return Boolean(ENV_FIREBASE_AUTH_DOMAIN && ENV_FIREBASE_AUTH_DOMAIN === window.location.hostname);
}

function isStandalonePwa(): boolean {
  if (typeof window === 'undefined') return false;
  return (
    window.matchMedia?.('(display-mode: standalone)').matches === true ||
    Boolean((window.navigator as { standalone?: boolean }).standalone)
  );
}

export async function loginWithEmail(email: string, password: string): Promise<User> {
  assertFirebaseConfigured();
  const cred = await signInWithEmailAndPassword(auth, email.trim(), password);
  return cred.user;
}

export type RegisteredUser = User & { verificationEmailSent?: boolean };

let lastRegistrationVerificationSent = true;

export function wasLastRegistrationVerificationEmailSent(): boolean {
  return lastRegistrationVerificationSent;
}

export async function registerWithEmail(
  email: string,
  password: string,
  displayName: string
): Promise<RegisteredUser> {
  assertFirebaseConfigured();
  const cleanName = displayName.trim();
  const cred = await createUserWithEmailAndPassword(auth, email.trim(), password);
  if (cleanName) {
    await updateProfile(cred.user, { displayName: cleanName });
    try {
      await cred.user.reload();
    } catch {
      // ignore non-fatal reload error
    }
  }
  let verificationEmailSent = false;
  try {
    await sendEmailVerification(cred.user);
    verificationEmailSent = true;
  } catch {
    verificationEmailSent = false;
    // Non-fatal: user can request verification email again from account settings
  }
  lastRegistrationVerificationSent = verificationEmailSent;
  try {
    Object.defineProperty(cred.user, 'verificationEmailSent', {
      value: verificationEmailSent,
      configurable: true,
      enumerable: false,
      writable: true,
    });
  } catch {
    // Ignore if User instance is sealed/frozen
  }
  return cred.user as RegisteredUser;
}

export async function loginWithGoogle(): Promise<User | null> {
  assertFirebaseConfigured();
  // Use redirect in standalone PWA ONLY when authDomain is same-origin (proxied via /__/auth/*),
  // otherwise third-party storage partitioning (ITP/ETP) breaks cross-origin redirect flows.
  if (isStandalonePwa() && isSameOriginAuthDomain()) {
    await signInWithRedirect(auth, googleProvider);
    return null;
  }
  try {
    const cred = await signInWithPopup(auth, googleProvider);
    return cred.user;
  } catch (err) {
    const code = (err as { code?: string })?.code || '';
    if (
      (code === 'auth/popup-blocked' ||
        code === 'auth/operation-not-supported-in-this-environment') &&
      isSameOriginAuthDomain()
    ) {
      await signInWithRedirect(auth, googleProvider);
      return null;
    }
    if (code === 'auth/popup-blocked') {
      const popupErr = new Error(
        'Popup Google bloccato dal browser. Consenti i popup per questo sito e riprova.'
      ) as Error & { code?: string };
      popupErr.code = 'auth/popup-blocked';
      throw popupErr;
    }
    throw err;
  }
}

export async function resolveGoogleRedirectResult(): Promise<{
  user: User | null;
  error?: string;
}> {
  if (!IS_FIREBASE_CONFIGURED) return { user: null };
  try {
    const res = await getRedirectResult(auth);
    return { user: res?.user ?? null };
  } catch (err) {
    return {
      user: null,
      error: translateFirebaseAuthError(err),
    };
  }
}

export function getCurrentUserAuthProviders(): string[] {
  const user = auth.currentUser;
  if (!user || !Array.isArray(user.providerData)) return [];
  return user.providerData
    .map((p) => p?.providerId)
    .filter((id): id is string => typeof id === 'string' && id.length > 0);
}

async function isServerAuthRecent(user: User, maxAgeSeconds: number): Promise<boolean> {
  // Prefer server-issued JWT claims (`iat` vs `auth_time`) to avoid client clock skew
  if (typeof user.getIdTokenResult === 'function') {
    try {
      const tokenResult = await user.getIdTokenResult(true);
      const claims = (tokenResult?.claims || {}) as Record<string, unknown>;
      const authTime = Number(claims.auth_time);
      const issuedAt = Number(claims.iat);
      if (Number.isFinite(authTime) && authTime > 0 && Number.isFinite(issuedAt) && issuedAt >= authTime) {
        return issuedAt - authTime <= maxAgeSeconds;
      }
    } catch {
      // Fall back to metadata check below
    }
  }
  const lastSignInRaw = user.metadata?.lastSignInTime;
  const lastSignInMs = lastSignInRaw ? Date.parse(lastSignInRaw) : NaN;
  return Number.isFinite(lastSignInMs) && Date.now() - lastSignInMs <= maxAgeSeconds * 1000;
}

/**
 * Forces a fresh credential verification right before sensitive operations (e.g. Art. 17 account deletion)
 * so Firestore data is NEVER wiped if Firebase Auth would reject `deleteUser` with `auth/requires-recent-login`.
 */
export async function reauthenticateCurrentUser(password?: string): Promise<void> {
  assertFirebaseConfigured();
  const user = auth.currentUser;
  if (!user) {
    throw new Error('Devi essere autenticato per completare questa operazione.');
  }
  const providers = getCurrentUserAuthProviders();
  const hasPassword = providers.includes('password') && Boolean(user.email);
  const hasGoogle = providers.includes('google.com');
  const rawPassword = typeof password === 'string' ? password : '';

  // Never .trim() passwords — leading/trailing spaces are valid password characters!
  if (hasPassword && rawPassword.length > 0 && user.email) {
    const cred = EmailAuthProvider.credential(user.email, rawPassword);
    await reauthenticateWithCredential(user, cred);
    return;
  }
  if (hasPassword && !hasGoogle) {
    const err = new Error(
      'Inserisci la tua password attuale per confermare l’identità prima dell’eliminazione.'
    ) as Error & { code?: string };
    err.code = 'auth/requires-recent-login';
    throw err;
  }
  if (hasGoogle) {
    try {
      await reauthenticateWithPopup(user, googleProvider);
      return;
    } catch (popupErr) {
      const code = (popupErr as { code?: string })?.code || '';
      const popupBlocked =
        code === 'auth/popup-blocked' ||
        code === 'auth/operation-not-supported-in-this-environment' ||
        code === 'auth/web-storage-unsupported';
      if (!popupBlocked) {
        throw popupErr;
      }
      // Mobile PWA fallback: verify server-issued auth_time within 4 minutes (immune to client clock skew)
      if (await isServerAuthRecent(user, 4 * 60)) {
        return;
      }
      const err = new Error(
        'Su PWA mobile il popup Google è bloccato dal browser: esci, accedi nuovamente con Google e riprova l’eliminazione entro 4 minuti.'
      ) as Error & { code?: string };
      err.code = 'auth/requires-recent-login';
      throw err;
    }
  }
  // Fallback for unknown providers: enforce a strict 2-minute server recent login check
  if (!(await isServerAuthRecent(user, 2 * 60))) {
    const err = new Error(
      'Per sicurezza, esci e accedi nuovamente prima di eliminare definitivamente l’account.'
    ) as Error & { code?: string };
    err.code = 'auth/requires-recent-login';
    throw err;
  }
}

export async function sendCurrentUserVerificationEmail(): Promise<void> {
  assertFirebaseConfigured();
  if (!auth.currentUser) {
    throw new Error('Devi essere autenticato per verificare la tua email.');
  }
  await sendEmailVerification(auth.currentUser);
}

export async function reloadCurrentAuthUser(): Promise<User | null> {
  if (!auth.currentUser) return null;
  await auth.currentUser.reload();
  try {
    await auth.currentUser.getIdToken(true);
  } catch {
    // non-fatal
  }
  return auth.currentUser;
}

export async function deleteCurrentAuthUser(): Promise<void> {
  if (!auth.currentUser) {
    throw new Error('Nessun account autenticato da eliminare.');
  }
  await deleteUser(auth.currentUser);
}

export async function resetPassword(email: string): Promise<void> {
  assertFirebaseConfigured();
  await sendPasswordResetEmail(auth, email.trim());
}

export async function logoutUser(): Promise<void> {
  await signOut(auth);
}

export async function getCurrentAuthToken(forceRefresh = false): Promise<string | null> {
  try {
    if (!auth.currentUser || typeof auth.currentUser.getIdToken !== 'function') {
      return null;
    }
    return await auth.currentUser.getIdToken(forceRefresh);
  } catch {
    return null;
  }
}

export async function updateAuthDisplayName(displayName: string): Promise<void> {
  const clean = displayName.trim();
  if (auth.currentUser && clean) {
    await updateProfile(auth.currentUser, { displayName: clean });
  }
}

export function translateFirebaseAuthError(err: unknown): string {
  const code = (err as { code?: string })?.code || '';
  switch (code) {
    case 'auth/invalid-email':
      return 'Indirizzo email non valido.';
    case 'auth/user-not-found':
    case 'auth/wrong-password':
    case 'auth/invalid-credential':
      return 'Email o password non corretti.';
    case 'auth/email-already-in-use':
      return 'Impossibile completare la registrazione con questa email. Se hai già un account, prova ad accedere.';
    case 'auth/weak-password':
      return 'La password deve avere almeno 8 caratteri.';
    case 'auth/too-many-requests':
      return 'Troppi tentativi ravvicinati. Attendi qualche minuto e riprova.';
    case 'auth/operation-not-allowed':
    case 'auth/configuration-not-found':
      return 'Metodo di accesso momentaneamente non disponibile. Riprova più tardi o usa la Modalità Demo.';
    case 'auth/unauthorized-domain':
      return 'Accesso non disponibile su questo dominio. Contatta l’amministratore del servizio.';
    case 'auth/popup-closed-by-user':
      return 'Finestra di accesso Google chiusa prima del completamento.';
    case 'auth/popup-blocked':
      return 'Popup bloccato dal browser. Consenti i popup per questo sito o riprova.';
    case 'auth/cancelled-popup-request':
      return 'Richiesta di accesso interrotta da un nuovo tentativo.';
    case 'auth/account-exists-with-different-credential':
      return 'Esiste già un account registrato con questa email usando un altro metodo di accesso.';
    case 'auth/requires-recent-login':
      return 'Per sicurezza, conferma le credenziali o accedi nuovamente prima di eliminare l’account.';
    case 'auth/network-request-failed':
      return 'Errore di rete: controlla la connessione internet.';
    default:
      return 'Errore di autenticazione. Riprova tra qualche istante.';
  }
}

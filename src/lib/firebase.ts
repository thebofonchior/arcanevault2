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
  type Firestore,
} from 'firebase/firestore';

const ENV_FIREBASE_API_KEY = (import.meta.env.VITE_FIREBASE_API_KEY || '').trim();
const ENV_FIREBASE_AUTH_DOMAIN = (import.meta.env.VITE_FIREBASE_AUTH_DOMAIN || '').trim();
const ENV_FIREBASE_PROJECT_ID = (import.meta.env.VITE_FIREBASE_PROJECT_ID || '').trim();
const ENV_FIREBASE_STORAGE_BUCKET = (import.meta.env.VITE_FIREBASE_STORAGE_BUCKET || '').trim();
const ENV_FIREBASE_MESSAGING_SENDER_ID = (import.meta.env.VITE_FIREBASE_MESSAGING_SENDER_ID || '').trim();
const ENV_FIREBASE_APP_ID = (import.meta.env.VITE_FIREBASE_APP_ID || '').trim();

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

let dbInstance: Firestore;
try {
  dbInstance = initializeFirestore(app, {
    localCache: persistentLocalCache({
      tabManager: persistentMultipleTabManager(),
    }),
    experimentalAutoDetectLongPolling: true,
  });
} catch {
  dbInstance = getFirestore(app);
}
export const db = dbInstance;

/**
 * Ensures Firestore's network transport is active (essential after mobile Safari/PWA
 * backgrounding or Wi-Fi/cellular switches where WebChannel streams can silently stall).
 * When `resetConnection` is true, cycles disableNetwork -> enableNetwork to drop dead sockets.
 */
export async function reconnectFirestoreNetwork(resetConnection = false): Promise<void> {
  if (!IS_FIREBASE_CONFIGURED) return;
  try {
    if (resetConnection && typeof disableNetwork === 'function') {
      await disableNetwork(db);
    }
    if (typeof enableNetwork === 'function') {
      await enableNetwork(db);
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

export async function registerWithEmail(
  email: string,
  password: string,
  displayName: string
): Promise<User> {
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
  try {
    await sendEmailVerification(cred.user);
  } catch {
    // Non-fatal: user can request verification email again from account settings
  }
  return cred.user;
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
      code === 'auth/popup-blocked' ||
      code === 'auth/operation-not-supported-in-this-environment'
    ) {
      await signInWithRedirect(auth, googleProvider);
      return null;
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
  if (providers.includes('password') && user.email) {
    const cleanPass = (password || '').trim();
    if (!cleanPass) {
      const err = new Error(
        'Inserisci la tua password attuale per confermare l’identità prima dell’eliminazione.'
      ) as Error & { code?: string };
      err.code = 'auth/requires-recent-login';
      throw err;
    }
    const cred = EmailAuthProvider.credential(user.email, cleanPass);
    await reauthenticateWithCredential(user, cred);
    return;
  }
  if (providers.includes('google.com')) {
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
      // Mobile PWA fallback: if Google sign-in happened within the last 4 minutes, Firebase Auth accepts deleteUser directly
      const lastSignInRaw = user.metadata?.lastSignInTime;
      const lastSignInMs = lastSignInRaw ? Date.parse(lastSignInRaw) : NaN;
      if (Number.isFinite(lastSignInMs) && Date.now() - lastSignInMs <= 4 * 60 * 1000) {
        return;
      }
      const err = new Error(
        'Su PWA mobile il popup Google è bloccato dal browser: esci, accedi nuovamente con Google e riprova l’eliminazione entro 4 minuti.'
      ) as Error & { code?: string };
      err.code = 'auth/requires-recent-login';
      throw err;
    }
  }
  // Fallback for unknown providers: enforce a strict 2-minute recent login check
  const lastSignInRaw = user.metadata?.lastSignInTime;
  const lastSignInMs = lastSignInRaw ? Date.parse(lastSignInRaw) : NaN;
  if (!Number.isFinite(lastSignInMs) || Date.now() - lastSignInMs > 2 * 60 * 1000) {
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
      return 'Popup bloccato dal browser. Reindirizzamento in corso per completare l’accesso.';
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

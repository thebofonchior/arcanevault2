import { initializeApp, getApps } from 'firebase/app';
import {
  getAuth,
  GoogleAuthProvider,
  signInWithEmailAndPassword,
  createUserWithEmailAndPassword,
  signInWithPopup,
  signInWithRedirect,
  getRedirectResult,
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
  type Firestore,
} from 'firebase/firestore';

const ENV_FIREBASE_PROJECT_ID = import.meta.env.VITE_FIREBASE_PROJECT_ID || '';

/** True when Firebase env variables were not explicitly configured and dev fallback is active */
export const IS_USING_FALLBACK_FIREBASE_CONFIG = !ENV_FIREBASE_PROJECT_ID;

export const FIREBASE_CONFIG = {
  apiKey: import.meta.env.VITE_FIREBASE_API_KEY || 'AIzaSyAwwbxVadlmiSX7Ydb3v9emfyjsTKGVWXo',
  authDomain: import.meta.env.VITE_FIREBASE_AUTH_DOMAIN || 'test-3f434.firebaseapp.com',
  projectId: ENV_FIREBASE_PROJECT_ID || 'test-3f434',
  storageBucket: import.meta.env.VITE_FIREBASE_STORAGE_BUCKET || 'test-3f434.firebasestorage.app',
  messagingSenderId: import.meta.env.VITE_FIREBASE_MESSAGING_SENDER_ID || '881032252137',
  appId: import.meta.env.VITE_FIREBASE_APP_ID || '1:881032252137:web:2eeab8d9c7922f4a543e78',
  measurementId: import.meta.env.VITE_FIREBASE_MEASUREMENT_ID || undefined,
};

const app = getApps().length ? getApps()[0] : initializeApp(FIREBASE_CONFIG);

export const auth = getAuth(app);

let dbInstance: Firestore;
try {
  dbInstance = initializeFirestore(app, {
    localCache: persistentLocalCache({
      tabManager: persistentMultipleTabManager(),
    }),
  });
} catch {
  dbInstance = getFirestore(app);
}
export const db = dbInstance;

const googleProvider = new GoogleAuthProvider();
googleProvider.setCustomParameters({ prompt: 'select_account' });

function isStandalonePwa(): boolean {
  if (typeof window === 'undefined') return false;
  return (
    window.matchMedia?.('(display-mode: standalone)').matches === true ||
    Boolean((window.navigator as { standalone?: boolean }).standalone)
  );
}

export async function loginWithEmail(email: string, password: string): Promise<User> {
  const cred = await signInWithEmailAndPassword(auth, email.trim(), password);
  return cred.user;
}

export async function registerWithEmail(
  email: string,
  password: string,
  displayName: string
): Promise<User> {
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
  if (isStandalonePwa()) {
    await signInWithRedirect(auth, googleProvider);
    return null;
  }
  try {
    const cred = await signInWithPopup(auth, googleProvider);
    return cred.user;
  } catch (err) {
    const code = (err as { code?: string })?.code || '';
    if (code === 'auth/popup-blocked') {
      await signInWithRedirect(auth, googleProvider);
      return null;
    }
    throw err;
  }
}

export async function resolveGoogleRedirectResult(): Promise<User | null> {
  try {
    const res = await getRedirectResult(auth);
    return res?.user ?? null;
  } catch {
    return null;
  }
}

export async function sendCurrentUserVerificationEmail(): Promise<void> {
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
      return 'Per sicurezza, esci e accedi nuovamente prima di eliminare l’account.';
    case 'auth/network-request-failed':
      return 'Errore di rete: controlla la connessione internet.';
    default:
      return 'Errore di autenticazione. Riprova tra qualche istante.';
  }
}

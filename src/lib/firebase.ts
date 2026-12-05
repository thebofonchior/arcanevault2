import { initializeApp, getApps } from 'firebase/app';
import {
  getAuth,
  GoogleAuthProvider,
  signInWithEmailAndPassword,
  createUserWithEmailAndPassword,
  signInWithPopup,
  sendPasswordResetEmail,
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

export const FIREBASE_CONFIG = {
  apiKey: import.meta.env.VITE_FIREBASE_API_KEY || 'AIzaSyAwwbxVadlmiSX7Ydb3v9emfyjsTKGVWXo',
  authDomain: import.meta.env.VITE_FIREBASE_AUTH_DOMAIN || 'test-3f434.firebaseapp.com',
  projectId: import.meta.env.VITE_FIREBASE_PROJECT_ID || 'test-3f434',
  storageBucket: import.meta.env.VITE_FIREBASE_STORAGE_BUCKET || 'test-3f434.firebasestorage.app',
  messagingSenderId: import.meta.env.VITE_FIREBASE_MESSAGING_SENDER_ID || '881032252137',
  appId: import.meta.env.VITE_FIREBASE_APP_ID || '1:881032252137:web:2eeab8d9c7922f4a543e78',
  measurementId: import.meta.env.VITE_FIREBASE_MEASUREMENT_ID || 'G-BFJZ2Y19M3',
};

export const LEGACY_V1_APP_ID = 'arcane-vault-mtg';
export const LEGACY_V1_DEFAULT_VAULT_ID = 'archivio_principale';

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
  return cred.user;
}

export async function loginWithGoogle(): Promise<User> {
  const cred = await signInWithPopup(auth, googleProvider);
  return cred.user;
}

export async function resetPassword(email: string): Promise<void> {
  await sendPasswordResetEmail(auth, email.trim());
}

export async function logoutUser(): Promise<void> {
  await signOut(auth);
}

export async function getCurrentAuthToken(): Promise<string | null> {
  try {
    if (!auth.currentUser || typeof auth.currentUser.getIdToken !== 'function') {
      return null;
    }
    return await auth.currentUser.getIdToken();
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
      return 'La password deve avere almeno 6 caratteri.';
    case 'auth/too-many-requests':
      return 'Troppi tentativi ravvicinati. Attendi qualche minuto e riprova.';
    case 'auth/operation-not-allowed':
      return 'Metodo di accesso non abilitato su Firebase Console (Authentication → Sign-in method). Puoi comunque usare la Modalità Demo!';
    case 'auth/unauthorized-domain':
      return 'Dominio non autorizzato in Firebase Authentication (aggiungilo in Authentication → Settings → Authorized domains).';
    case 'auth/popup-closed-by-user':
      return 'Finestra di accesso Google chiusa prima del completamento.';
    case 'auth/network-request-failed':
      return 'Errore di rete: controlla la connessione internet.';
    default:
      return 'Errore di autenticazione. Riprova tra qualche istante.';
  }
}

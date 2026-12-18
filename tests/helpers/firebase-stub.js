export const initializeApp = () => ({});
export const getApps = () => [];
export const getAuth = () => ({ currentUser: null });
export const onAuthStateChanged = (_auth, cb) => {
  if (typeof cb === 'function') cb(null);
  return () => {};
};
export const onIdTokenChanged = (_auth, cb) => {
  if (typeof cb === 'function') cb(null);
  return () => {};
};
export class GoogleAuthProvider {
  setCustomParameters() {}
}
export class EmailAuthProvider {
  static credential(email, password) {
    return { providerId: 'password', email, password };
  }
}
const mockUser = () => ({
  uid: 'test-uid',
  email: 'test@example.com',
  displayName: 'Test User',
  providerData: [{ providerId: 'password' }],
  getIdToken: async () => 'test-token',
  getIdTokenResult: async () => ({
    claims: {
      auth_time: Math.floor(Date.now() / 1000) - 30,
      iat: Math.floor(Date.now() / 1000) - 30,
    },
  }),
  reload: async () => {},
});
export const signInWithEmailAndPassword = async () => ({ user: mockUser() });
export const createUserWithEmailAndPassword = async () => ({ user: mockUser() });
export const signInWithPopup = async () => ({ user: mockUser() });
export const signInWithRedirect = async () => {};
export const getRedirectResult = async () => null;
export const reauthenticateWithPopup = async () => ({ user: mockUser() });
export const reauthenticateWithCredential = async () => ({ user: mockUser() });
export const sendPasswordResetEmail = async () => {};
export const sendEmailVerification = async () => {};
export const deleteUser = async () => {};
export const updateProfile = async () => {};
export const signOut = async () => {};
export const initializeFirestore = () => ({});
export const persistentLocalCache = () => ({});
export const persistentMultipleTabManager = () => ({});
export const getFirestore = () => ({});
export const enableNetwork = async () => {};
export const disableNetwork = async () => {};
export const waitForPendingWrites = async () => {};
export const terminate = async () => {};
export const clearIndexedDbPersistence = async () => {};
export const serverTimestamp = () => new Date();
export const collection = () => ({});
export const doc = () => ({});
export const query = () => ({});
export const orderBy = () => ({});
export const where = () => ({});
export const limit = () => ({});
export const getDoc = async () => ({ exists: () => false });
export const getDocFromServer = async () => ({ exists: () => false });
export const getDocs = async () => ({ docs: [], size: 0, forEach: () => {} });
export const getDocsFromServer = async () => ({ docs: [], size: 0, forEach: () => {} });
export const getCountFromServer = async () => ({ data: () => ({ count: 0 }) });
export const initializeAppCheck = () => ({});
export class ReCaptchaV3Provider {
  constructor(siteKey) {
    this.siteKey = siteKey;
  }
}
export const getToken = async () => ({ token: '' });
export const onSnapshot = () => () => {};
export const setDoc = async () => {};
export const updateDoc = async () => {};
export const deleteDoc = async () => {};
export const writeBatch = () => ({
  set: () => {},
  update: () => {},
  delete: () => {},
  commit: async () => {},
});

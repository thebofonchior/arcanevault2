export const initializeApp = () => ({});
export const getApps = () => [];
export const getAuth = () => ({ currentUser: null });
export const onAuthStateChanged = (_auth, cb) => {
  if (typeof cb === 'function') cb(null);
  return () => {};
};
export class GoogleAuthProvider {
  setCustomParameters() {}
}
const mockUser = () => ({
  uid: 'test-uid',
  email: 'test@example.com',
  displayName: 'Test User',
  getIdToken: async () => 'test-token',
  reload: async () => {},
});
export const signInWithEmailAndPassword = async () => ({ user: mockUser() });
export const createUserWithEmailAndPassword = async () => ({ user: mockUser() });
export const signInWithPopup = async () => ({ user: mockUser() });
export const signInWithRedirect = async () => {};
export const getRedirectResult = async () => null;
export const sendPasswordResetEmail = async () => {};
export const sendEmailVerification = async () => {};
export const deleteUser = async () => {};
export const updateProfile = async () => {};
export const signOut = async () => {};
export const initializeFirestore = () => ({});
export const persistentLocalCache = () => ({});
export const persistentMultipleTabManager = () => ({});
export const getFirestore = () => ({});
export const collection = () => ({});
export const doc = () => ({});
export const query = () => ({});
export const orderBy = () => ({});
export const where = () => ({});
export const limit = () => ({});
export const getDoc = async () => ({ exists: () => false });
export const getDocs = async () => ({ docs: [], size: 0 });
export const onSnapshot = () => () => {};
export const setDoc = async () => {};
export const deleteDoc = async () => {};
export const writeBatch = () => ({
  set: () => {},
  delete: () => {},
  commit: async () => {},
});

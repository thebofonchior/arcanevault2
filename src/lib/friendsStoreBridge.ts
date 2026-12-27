import type { FriendsStoreHook } from '../store/useFriendsStore';

let loadedFriendsStore: FriendsStoreHook | null = null;

export function registerFriendsStore(store: FriendsStoreHook): void {
  loadedFriendsStore = store;
}

export function getLoadedFriendsStore(): FriendsStoreHook | null {
  return loadedFriendsStore;
}

export async function loadFriendsStore(): Promise<FriendsStoreHook> {
  if (loadedFriendsStore) return loadedFriendsStore;
  const mod = await import('../store/useFriendsStore');
  loadedFriendsStore = mod.useFriendsStore;
  return mod.useFriendsStore;
}

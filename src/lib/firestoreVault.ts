import {
  collection,
  doc,
  getDoc,
  getDocs,
  onSnapshot,
  setDoc,
  deleteDoc,
  writeBatch,
  type Unsubscribe,
} from 'firebase/firestore';
import { db, LEGACY_V1_APP_ID, LEGACY_V1_DEFAULT_VAULT_ID } from './firebase';
import { generateId, resolveColorHex } from './mtgUtils';
import { DEFAULT_PRICE_SETTINGS, sanitizePricesSnapshot } from './scryfall';
import type {
  Album,
  CardRecord,
  CustomGroup,
  DeckCard,
  DeckFolder,
  DeckFormat,
  DeckRecord,
  PublicDeckShare,
  UserProfileMeta,
  ValueHistoryPoint,
  WishlistMeta,
  WishlistRecord,
} from '../types/mtg';

export const DEFAULT_ALBUMS: Album[] = [
  { id: 'album_main', name: 'Collezione Principale', description: 'Tutte le carte principali del tuo archivio', icon: '📚', color: '#6366f1' },
  { id: 'album_trades', name: 'Trade Binder', description: 'Carte pronte per scambi e vendite', icon: '🤝', color: '#10b981' },
];

export const DEFAULT_WISHLISTS: WishlistMeta[] = [
  { id: 'wish_main', name: 'Wishlist Principale', description: 'Carte desiderate e monitorate su Cardmarket', icon: '⭐', color: '#f59e0b' },
];

export const DEFAULT_PROFILE_META = (displayName = 'Collezionista', email = ''): UserProfileMeta => ({
  displayName,
  email,
  albums: DEFAULT_ALBUMS,
  wishlists: DEFAULT_WISHLISTS,
  deckFolders: [],
  valueHistory: [],
  priceSettings: { ...DEFAULT_PRICE_SETTINGS },
  updatedAt: Date.now(),
});

/** Strip undefined fields deeply so Firestore never throws on undefined values */
export function stripUndefined<T>(obj: T): T {
  if (obj === null || obj === undefined) return obj;
  if (Array.isArray(obj)) {
    return obj.map((item) => stripUndefined(item)) as unknown as T;
  }
  if (typeof obj === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(obj as Record<string, unknown>)) {
      if (v !== undefined) {
        out[k] = stripUndefined(v);
      }
    }
    return out as T;
  }
  return obj;
}

export interface VaultSubscriptionCallbacks {
  onMeta: (meta: UserProfileMeta) => void;
  onCards: (cards: CardRecord[]) => void;
  onWishlist: (items: WishlistRecord[]) => void;
  onDecks: (decks: DeckRecord[]) => void;
  onError: (err: Error) => void;
}

export function subscribeUserVault(
  uid: string,
  displayName: string,
  email: string,
  cb: VaultSubscriptionCallbacks
): Unsubscribe {
  const unsubs: Unsubscribe[] = [];

  const metaRef = doc(db, 'users', uid, 'meta', 'profile');
  unsubs.push(
    onSnapshot(
      metaRef,
      async (snap) => {
        if (snap.exists()) {
          const data = snap.data() as Partial<UserProfileMeta>;
          cb.onMeta({
            ...DEFAULT_PROFILE_META(displayName, email),
            ...data,
            albums: data.albums?.length ? data.albums : DEFAULT_ALBUMS,
            wishlists: data.wishlists?.length ? data.wishlists : DEFAULT_WISHLISTS,
            deckFolders: Array.isArray(data.deckFolders) ? data.deckFolders : [],
            valueHistory: Array.isArray(data.valueHistory) ? data.valueHistory : [],
            matchHistory: Array.isArray(data.matchHistory) ? data.matchHistory : [],
            priceSettings: {
              ...DEFAULT_PRICE_SETTINGS,
              ...(data.priceSettings || {}),
            },
          });
        } else {
          const initial = DEFAULT_PROFILE_META(displayName, email);
          cb.onMeta(initial);
          try {
            await setDoc(metaRef, stripUndefined(initial));
          } catch (e) {
            cb.onError(e as Error);
          }
        }
      },
      (err) => cb.onError(err)
    )
  );

  const cardsRef = collection(db, 'users', uid, 'cards');
  unsubs.push(
    onSnapshot(
      cardsRef,
      (snap) => {
        const list: CardRecord[] = [];
        snap.forEach((d) => {
          const raw = d.data() as CardRecord;
          list.push({
            ...raw,
            id: d.id,
            qty: Math.max(1, Number(raw.qty) || 1),
            cmc: Number(raw.cmc) || 0,
            priceEur: Number(raw.priceEur) || 0,
            initialPrice: raw.initialPrice !== undefined ? Number(raw.initialPrice) || 0 : undefined,
            previousPriceEur: raw.previousPriceEur !== undefined ? Number(raw.previousPriceEur) || 0 : undefined,
            pricesSnapshot: sanitizePricesSnapshot(raw.pricesSnapshot),
          });
        });
        cb.onCards(list);
      },
      (err) => cb.onError(err)
    )
  );

  const wishRef = collection(db, 'users', uid, 'wishlist');
  unsubs.push(
    onSnapshot(
      wishRef,
      (snap) => {
        const list: WishlistRecord[] = [];
        snap.forEach((d) => {
          const raw = d.data() as WishlistRecord;
          list.push({
            ...raw,
            id: d.id,
            qty: Math.max(1, Number(raw.qty) || 1),
            priceEur: Number(raw.priceEur) || 0,
            initialPrice: raw.initialPrice !== undefined ? Number(raw.initialPrice) || 0 : undefined,
            targetPriceEur: raw.targetPriceEur !== undefined && Number(raw.targetPriceEur) > 0
              ? Number(raw.targetPriceEur)
              : undefined,
            pricesSnapshot: sanitizePricesSnapshot(raw.pricesSnapshot),
          });
        });
        cb.onWishlist(list);
      },
      (err) => cb.onError(err)
    )
  );

  const decksRef = collection(db, 'users', uid, 'decks');
  unsubs.push(
    onSnapshot(
      decksRef,
      (snap) => {
        const list: DeckRecord[] = [];
        snap.forEach((d) => {
          const raw = d.data() as DeckRecord;
          list.push({
            ...raw,
            id: d.id,
            mainboard: Array.isArray(raw.mainboard) ? raw.mainboard : [],
            sideboard: Array.isArray(raw.sideboard) ? raw.sideboard : [],
            maybeboard: Array.isArray(raw.maybeboard) ? raw.maybeboard : [],
            customGroups: Array.isArray(raw.customGroups) ? raw.customGroups : [],
            versions: Array.isArray(raw.versions) ? raw.versions : [],
          });
        });
        cb.onDecks(list);
      },
      (err) => cb.onError(err)
    )
  );

  return () => {
    for (const u of unsubs) u();
  };
}

export async function saveProfileMeta(uid: string, meta: UserProfileMeta): Promise<void> {
  const ref = doc(db, 'users', uid, 'meta', 'profile');
  await setDoc(ref, stripUndefined({ ...meta, updatedAt: Date.now() }), { merge: true });
}

export async function upsertCard(uid: string, card: CardRecord): Promise<void> {
  const ref = doc(db, 'users', uid, 'cards', card.id);
  await setDoc(ref, stripUndefined({ ...card, updatedAt: Date.now() }));
}

export async function upsertCardsBatch(uid: string, cards: CardRecord[]): Promise<void> {
  const CHUNK_SIZE = 400;
  for (let i = 0; i < cards.length; i += CHUNK_SIZE) {
    const slice = cards.slice(i, i + CHUNK_SIZE);
    const batch = writeBatch(db);
    for (const c of slice) {
      const ref = doc(db, 'users', uid, 'cards', c.id);
      batch.set(ref, stripUndefined({ ...c, updatedAt: Date.now() }));
    }
    await batch.commit();
  }
}

export async function deleteCardsBatch(uid: string, cardIds: string[]): Promise<void> {
  const CHUNK_SIZE = 400;
  for (let i = 0; i < cardIds.length; i += CHUNK_SIZE) {
    const slice = cardIds.slice(i, i + CHUNK_SIZE);
    const batch = writeBatch(db);
    for (const id of slice) {
      batch.delete(doc(db, 'users', uid, 'cards', id));
    }
    await batch.commit();
  }
}

export async function upsertWishlistItem(uid: string, item: WishlistRecord): Promise<void> {
  const ref = doc(db, 'users', uid, 'wishlist', item.id);
  await setDoc(ref, stripUndefined(item));
}

export async function upsertWishlistBatch(uid: string, items: WishlistRecord[]): Promise<void> {
  const CHUNK_SIZE = 400;
  for (let i = 0; i < items.length; i += CHUNK_SIZE) {
    const slice = items.slice(i, i + CHUNK_SIZE);
    const batch = writeBatch(db);
    for (const it of slice) {
      batch.set(doc(db, 'users', uid, 'wishlist', it.id), stripUndefined(it));
    }
    await batch.commit();
  }
}

export async function deleteWishlistItem(uid: string, itemId: string): Promise<void> {
  await deleteDoc(doc(db, 'users', uid, 'wishlist', itemId));
}

export async function upsertDeck(uid: string, deck: DeckRecord): Promise<void> {
  const ref = doc(db, 'users', uid, 'decks', deck.id);
  await setDoc(ref, stripUndefined({ ...deck, updatedAt: Date.now() }));
}

export async function upsertDecksBatch(uid: string, decks: DeckRecord[]): Promise<void> {
  const CHUNK_SIZE = 400;
  for (let i = 0; i < decks.length; i += CHUNK_SIZE) {
    const slice = decks.slice(i, i + CHUNK_SIZE);
    const batch = writeBatch(db);
    for (const d of slice) {
      batch.set(doc(db, 'users', uid, 'decks', d.id), stripUndefined({ ...d, updatedAt: Date.now() }));
    }
    await batch.commit();
  }
}

export async function deleteDeckDoc(uid: string, deckId: string): Promise<void> {
  await deleteDoc(doc(db, 'users', uid, 'decks', deckId));
}

export async function clearUserSubcollection(
  uid: string,
  subcol: 'cards' | 'wishlist' | 'decks'
): Promise<void> {
  const snap = await getDocs(collection(db, 'users', uid, subcol));
  const ids = snap.docs.map((d) => d.id);
  const CHUNK = 400;
  for (let i = 0; i < ids.length; i += CHUNK) {
    const batch = writeBatch(db);
    for (const id of ids.slice(i, i + CHUNK)) {
      batch.delete(doc(db, 'users', uid, subcol, id));
    }
    await batch.commit();
  }
}

export async function publishDeckShare(
  uid: string,
  ownerName: string,
  deck: DeckRecord
): Promise<string> {
  const shareId = deck.shareId || generateId('share');
  const updatedDeck: DeckRecord = {
    ...deck,
    isPublic: true,
    shareId,
    updatedAt: Date.now(),
  };
  const payload: PublicDeckShare = {
    shareId,
    ownerUid: uid,
    ownerName: ownerName || 'Collezionista',
    deck: updatedDeck,
    updatedAt: Date.now(),
  };
  await setDoc(doc(db, 'public_decks', shareId), stripUndefined(payload));
  await upsertDeck(uid, updatedDeck);
  return shareId;
}

export async function unpublishDeckShare(uid: string, deck: DeckRecord): Promise<void> {
  if (deck.shareId) {
    try {
      await deleteDoc(doc(db, 'public_decks', deck.shareId));
    } catch {
      // Ignore if already removed
    }
  }
  await upsertDeck(uid, { ...deck, isPublic: false, updatedAt: Date.now() });
}

export async function fetchPublicDeck(shareId: string): Promise<PublicDeckShare | null> {
  const snap = await getDoc(doc(db, 'public_decks', shareId));
  if (!snap.exists()) return null;
  return snap.data() as PublicDeckShare;
}

function normalizeV1Format(raw?: string): DeckFormat {
  const map: Record<string, DeckFormat> = {
    commander: 'Commander',
    edh: 'Commander',
    standard: 'Standard',
    modern: 'Modern',
    pioneer: 'Pioneer',
    pauper: 'Pauper',
    legacy: 'Legacy',
    vintage: 'Vintage',
    brawl: 'Brawl',
    oathbreaker: 'Oathbreaker',
    casual: 'Casual',
  };
  return map[String(raw || 'commander').toLowerCase()] || 'Commander';
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function normalizeV1DeckCard(raw: any, groupIdToName: Map<string, string>): DeckCard {
  const groupNames = new Set<string>();
  if (Array.isArray(raw.customGroups)) {
    for (const g of raw.customGroups) {
      if (g) groupNames.add(String(g));
    }
  }
  if (Array.isArray(raw.customGroupIds)) {
    for (const gid of raw.customGroupIds) {
      const resolved = groupIdToName.get(String(gid));
      if (resolved) groupNames.add(resolved);
    }
  }
  if (raw.customGroupId) {
    const resolved = groupIdToName.get(String(raw.customGroupId));
    if (resolved) groupNames.add(resolved);
  }
  if (raw.customGroup) {
    groupNames.add(String(raw.customGroup));
  }
  const cgList = Array.from(groupNames);

  return {
    id: String(raw.id || generateId('dc')),
    scryfallId: raw.scryfallId || raw.scryfall_id || undefined,
    name: String(raw.name || 'Carta'),
    printedName: raw.printedName || undefined,
    setCode: raw.setCode || raw.set ? String(raw.setCode || raw.set).toUpperCase() : undefined,
    setName: raw.setName || undefined,
    collectorNumber: raw.collectorNumber || undefined,
    rarity: raw.rarity || undefined,
    typeLine: raw.typeLine || raw.type || '',
    manaCost: raw.manaCost || raw.mana_cost || '',
    cmc: Number(raw.cmc || 0),
    colors: Array.isArray(raw.colors) ? raw.colors : [],
    colorIdentity: Array.isArray(raw.colorIdentity) ? raw.colorIdentity : [],
    oracleText: raw.oracleText || '',
    image: raw.image || raw.imageUrl || undefined,
    imageBack: raw.imageBack || raw.backImageUrl || undefined,
    priceEur: Number(raw.priceEur ?? raw.price ?? 0) || 0,
    qty: Math.max(1, Number(raw.qty || 1)),
    foil: Boolean(raw.foil),
    isCommander: Boolean(raw.isCommander),
    legalities: raw.legalities || undefined,
    cardmarketUrl: raw.cardmarketUrl || undefined,
    edhrecUrl: raw.edhrecUrl || undefined,
    customGroup: cgList[0],
    customGroups: cgList.length ? cgList : undefined,
    notes: raw.notes || undefined,
  };
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function normalizeBackupOrV1Data(data: Record<string, any>, fallbackMeta: UserProfileMeta): {
  meta: UserProfileMeta;
  cards: CardRecord[];
  wishlist: WishlistRecord[];
  decks: DeckRecord[];
} {
  const rawMeta = data.meta || data;
  const albums: Album[] =
    Array.isArray(rawMeta.albums) && rawMeta.albums.length
      ? rawMeta.albums.map((a: Record<string, unknown>) => ({
          id: String(a.id || generateId('album')),
          name: String(a.name || 'Album'),
          description: a.description ? String(a.description) : undefined,
          icon: a.icon ? String(a.icon) : '📚',
          color: resolveColorHex(a.color ? String(a.color) : undefined),
        }))
      : fallbackMeta.albums;

  const wishlists: WishlistMeta[] =
    Array.isArray(rawMeta.wishlists) && rawMeta.wishlists.length
      ? rawMeta.wishlists.map((w: Record<string, unknown>) => ({
          id: String(w.id || generateId('wish')),
          name: String(w.name || 'Wishlist'),
          description: w.description ? String(w.description) : undefined,
          icon: w.icon ? String(w.icon) : '⭐',
          color: resolveColorHex(w.color ? String(w.color) : '#f59e0b'),
        }))
      : fallbackMeta.wishlists;

  const deckFolders: DeckFolder[] = Array.isArray(rawMeta.deckFolders)
    ? rawMeta.deckFolders.map((f: Record<string, unknown>) => ({
        id: String(f.id || generateId('folder')),
        name: String(f.name || 'Cartella'),
        description: f.description ? String(f.description) : undefined,
        color: resolveColorHex(f.color ? String(f.color) : '#a855f7'),
      }))
    : fallbackMeta.deckFolders;

  const valueHistory: ValueHistoryPoint[] = Array.isArray(rawMeta.valueHistory)
    ? rawMeta.valueHistory
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        .map((p: any) => ({
          date: String(p.date || ''),
          totalValue: Number(p.totalValue ?? p.value ?? 0) || 0,
          totalCards: Number(p.totalCards ?? p.cards ?? 0) || 0,
        }))
        .filter((p: ValueHistoryPoint) => Boolean(p.date))
    : fallbackMeta.valueHistory;

  const defaultAlbumId = albums[0]?.id || 'album_main';
  const defaultWishId = wishlists[0]?.id || 'wish_main';

  const rawCards = Array.isArray(data.collection) ? data.collection : [];
  const rawWish = Array.isArray(data.wishlist) ? data.wishlist : [];
  const rawDecks = Array.isArray(data.decks) ? data.decks : [];

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const cards: CardRecord[] = rawCards.map((c: any) => {
    const priceEur = Number(c.priceEur ?? c.price ?? 0) || 0;
    const initPrice = Number(c.initialPrice ?? c.previousPriceEur ?? priceEur) || priceEur;
    return {
      id: String(c.id || generateId('card')),
      scryfallId: c.scryfallId || c.scryfall_id || undefined,
      oracleId: c.oracleId || c.oracle_id || undefined,
      name: String(c.name || 'Carta Sconosciuta'),
      printedName: c.printedName || undefined,
      setCode: String(c.setCode || c.set || '???').toUpperCase(),
      setName: c.setName || c.set_name || undefined,
      collectorNumber: c.collectorNumber || c.collector_number || undefined,
      rarity: c.rarity || 'common',
      typeLine: c.typeLine || c.type_line || c.type || '',
      manaCost: c.manaCost || c.mana_cost || '',
      cmc: Number(c.cmc || 0),
      colors: Array.isArray(c.colors) ? c.colors : [],
      colorIdentity: Array.isArray(c.colorIdentity || c.color_identity)
        ? c.colorIdentity || c.color_identity
        : [],
      oracleText: c.oracleText || c.oracle_text || '',
      image: c.image || c.imageUrl || undefined,
      imageBack: c.imageBack || c.backImageUrl || undefined,
      foil: Boolean(c.foil),
      condition: (c.condition as CardRecord['condition']) || 'NM',
      language: c.language || 'IT',
      qty: Math.max(1, Number(c.qty || c.quantity || 1)),
      priceEur,
      initialPrice: initPrice,
      previousPriceEur:
        c.previousPriceEur !== undefined &&
        c.previousPriceEur !== null &&
        Number.isFinite(Number(c.previousPriceEur))
          ? Number(c.previousPriceEur)
          : initPrice,
      pricesSnapshot: sanitizePricesSnapshot(c.pricesSnapshot ?? c.prices),
      cardmarketUrl: c.cardmarketUrl || undefined,
      edhrecUrl: c.edhrecUrl || undefined,
      legalities: c.legalities || undefined,
      albumId: String(c.albumId || defaultAlbumId),
      tags: Array.isArray(c.tags) ? c.tags : [],
      notes: c.notes || '',
      addedAt: Number(c.addedAt || Date.now()),
      updatedAt: Date.now(),
    };
  });

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const wishlist: WishlistRecord[] = rawWish.map((w: any) => {
    const priceEur = Number(w.priceEur ?? w.price ?? 0) || 0;
    const initPrice = Number(w.initialPrice ?? priceEur) || priceEur;
    return {
      id: String(w.id || generateId('wish')),
      scryfallId: w.scryfallId || undefined,
      name: String(w.name || 'Carta Wishlist'),
      printedName: w.printedName || undefined,
      setCode: w.setCode ? String(w.setCode).toUpperCase() : undefined,
      setName: w.setName || undefined,
      collectorNumber: w.collectorNumber || undefined,
      rarity: w.rarity || undefined,
      typeLine: w.typeLine || w.type || undefined,
      manaCost: w.manaCost || undefined,
      cmc: w.cmc !== undefined ? Number(w.cmc) : undefined,
      colors: Array.isArray(w.colors) ? w.colors : [],
      colorIdentity: Array.isArray(w.colorIdentity) ? w.colorIdentity : [],
      oracleText: w.oracleText || undefined,
      image: w.image || w.imageUrl || undefined,
      imageBack: w.imageBack || w.backImageUrl || undefined,
      foil: Boolean(w.foil),
      condition: (w.condition as WishlistRecord['condition']) || 'NM',
      language: w.language || 'IT',
      qty: Math.max(1, Number(w.qty || 1)),
      priceEur,
      initialPrice: initPrice,
      targetPriceEur: w.targetPriceEur ? Number(w.targetPriceEur) : undefined,
      pricesSnapshot: sanitizePricesSnapshot(w.pricesSnapshot ?? w.prices),
      cardmarketUrl: w.cardmarketUrl || undefined,
      edhrecUrl: w.edhrecUrl || undefined,
      legalities: w.legalities || undefined,
      tags: Array.isArray(w.tags) ? w.tags : [],
      wishlistId: String(w.wishlistId || defaultWishId),
      priority: (w.priority as WishlistRecord['priority']) || 'media',
      notes: w.notes || '',
      addedAt: Number(w.addedAt || Date.now()),
    };
  });

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const decks: DeckRecord[] = rawDecks.map((d: any) => {
    const customGroups: CustomGroup[] = Array.isArray(d.customGroups)
      ? d.customGroups.map((g: Record<string, unknown>) => ({
          id: String(g.id || generateId('cg')),
          name: String(g.name || 'Gruppo'),
          color: resolveColorHex(g.color ? String(g.color) : '#818cf8'),
        }))
      : [];
    const groupMap = new Map(customGroups.map((g) => [g.id, g.name]));

    let commander: DeckCard | null = null;
    let partnerCommander: DeckCard | null = null;

    if (Array.isArray(d.commander)) {
      if (d.commander[0]) commander = { ...normalizeV1DeckCard(d.commander[0], groupMap), isCommander: true };
      if (d.commander[1]) partnerCommander = { ...normalizeV1DeckCard(d.commander[1], groupMap), isCommander: true };
    } else if (d.commander && typeof d.commander === 'object') {
      commander = { ...normalizeV1DeckCard(d.commander, groupMap), isCommander: true };
      if (d.partnerCommander && typeof d.partnerCommander === 'object') {
        partnerCommander = { ...normalizeV1DeckCard(d.partnerCommander, groupMap), isCommander: true };
      }
    }

    const mainboard = Array.isArray(d.mainboard)
      ? d.mainboard.map((c: unknown) => normalizeV1DeckCard(c, groupMap))
      : [];
    const sideboard = Array.isArray(d.sideboard)
      ? d.sideboard.map((c: unknown) => normalizeV1DeckCard(c, groupMap))
      : [];
    const maybeboard = Array.isArray(d.maybeboard)
      ? d.maybeboard.map((c: unknown) => normalizeV1DeckCard(c, groupMap))
      : [];

    return {
      id: String(d.id || generateId('deck')),
      name: String(d.name || 'Mazzo Importato'),
      format: normalizeV1Format(d.format),
      folderId: d.folderId || undefined,
      description: d.description || d.notes || '',
      coverImage: d.coverImage || commander?.image || mainboard[0]?.image || undefined,
      colorIdentity: Array.isArray(d.colorIdentity) ? d.colorIdentity : undefined,
      commander,
      partnerCommander,
      mainboard,
      sideboard,
      maybeboard,
      customGroups,
      versions: Array.isArray(d.versions) ? d.versions : [],
      isPublic: false,
      createdAt: Number(d.createdAt || Date.now()),
      updatedAt: Date.now(),
    };
  });

  return {
    meta: {
      ...fallbackMeta,
      albums,
      wishlists,
      deckFolders,
      valueHistory,
      matchHistory: Array.isArray(rawMeta.matchHistory) ? rawMeta.matchHistory : fallbackMeta.matchHistory,
      priceSettings: {
        ...DEFAULT_PRICE_SETTINGS,
        ...(rawMeta.priceSettings || {}),
      },
      updatedAt: Date.now(),
    },
    cards,
    wishlist,
    decks,
  };
}

export interface LegacyMigrationResult {
  cardsCount: number;
  wishlistCount: number;
  decksCount: number;
  albumsCount: number;
  wishlistsCount: number;
}

/**
 * FIXED v1 -> v2 Migration:
 * Correctly reads `collectionChunkCount`, `wishlistChunkCount`, `decksChunkCount` (AND fallback `collectionChunks` etc.),
 * handles inline `data.decks` when `decksChunkCount === 0`, and converts all v1 fields accurately!
 */
export async function migrateLegacyV1VaultToUser(
  uid: string,
  vaultId = LEGACY_V1_DEFAULT_VAULT_ID,
  currentMeta: UserProfileMeta
): Promise<LegacyMigrationResult> {
  const cleanVaultId = (vaultId || LEGACY_V1_DEFAULT_VAULT_ID).trim();
  const rootRef = doc(db, 'artifacts', LEGACY_V1_APP_ID, 'public', 'data', 'vaults', cleanVaultId);
  const rootSnap = await getDoc(rootRef);
  if (!rootSnap.exists()) {
    throw new Error(`Archivio v1 "${cleanVaultId}" non trovato su Firestore.`);
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const data = rootSnap.data() as Record<string, any>;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let rawCards: any[] = [];
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let rawWish: any[] = [];
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let rawDecks: any[] = [];

  if (data.storageVersion === 2) {
    const chunksCol = collection(db, 'artifacts', LEGACY_V1_APP_ID, 'public', 'data', 'vault_chunks');
    const colCount = Number(data.collectionChunkCount ?? data.collectionChunks ?? 0);
    const wishCount = Number(data.wishlistChunkCount ?? data.wishlistChunks ?? 0);
    const deckCount = Number(data.decksChunkCount ?? data.decksChunks ?? 0);

    const readChunks = async (prefix: string, count: number) => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const out: any[] = [];
      for (let i = 0; i < count; i++) {
        const cSnap = await getDoc(doc(chunksCol, `${cleanVaultId}__${prefix}_${i}`));
        if (cSnap.exists()) {
          const items = cSnap.data()?.items;
          if (Array.isArray(items)) out.push(...items);
        }
      }
      return out;
    };

    const [colItems, wishItems, deckChunkItems] = await Promise.all([
      colCount > 0 ? readChunks('col', colCount) : Promise.resolve(Array.isArray(data.collection) ? data.collection : []),
      wishCount > 0 ? readChunks('wish', wishCount) : Promise.resolve(Array.isArray(data.wishlist) ? data.wishlist : []),
      deckCount > 0 ? readChunks('deck', deckCount) : Promise.resolve(Array.isArray(data.decks) ? data.decks : []),
    ]);

    rawCards = colItems;
    rawWish = wishItems;
    rawDecks = deckChunkItems;
  } else {
    rawCards = Array.isArray(data.collection) ? data.collection : [];
    rawWish = Array.isArray(data.wishlist) ? data.wishlist : [];
    rawDecks = Array.isArray(data.decks) ? data.decks : [];
  }

  const normalized = normalizeBackupOrV1Data(
    {
      ...data,
      collection: rawCards,
      wishlist: rawWish,
      decks: rawDecks,
    },
    currentMeta
  );

  await saveProfileMeta(uid, {
    ...normalized.meta,
    migratedFromV1: true,
    updatedAt: Date.now(),
  });

  if (normalized.cards.length) await upsertCardsBatch(uid, normalized.cards);
  if (normalized.wishlist.length) await upsertWishlistBatch(uid, normalized.wishlist);
  if (normalized.decks.length) await upsertDecksBatch(uid, normalized.decks);

  return {
    cardsCount: normalized.cards.length,
    wishlistCount: normalized.wishlist.length,
    decksCount: normalized.decks.length,
    albumsCount: normalized.meta.albums.length,
    wishlistsCount: normalized.meta.wishlists.length,
  };
}

export async function getUserCardsCount(uid: string): Promise<number> {
  const snap = await getDocs(collection(db, 'users', uid, 'cards'));
  return snap.size;
}

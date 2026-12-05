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
import { generateId, resolveColorHex, sanitizeExternalUrl } from './mtgUtils';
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

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

/** Strip undefined fields & prototype-pollution keys deeply while preserving Date objects */
export function stripUndefined<T>(obj: T): T {
  if (obj === null || obj === undefined) return obj;
  if (obj instanceof Date) return obj;
  if (Array.isArray(obj)) {
    return obj
      .filter((item) => item !== undefined)
      .map((item) => stripUndefined(item)) as unknown as T;
  }
  if (typeof obj === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(obj as Record<string, unknown>)) {
      if (v !== undefined && !FORBIDDEN_KEYS.has(k)) {
        out[k] = stripUndefined(v);
      }
    }
    return out as T;
  }
  return obj;
}

/** Ensures a Firestore document ID cannot traverse paths or violate Firestore reserved patterns */
export function sanitizeFirestoreDocId(raw: unknown, prefix: string): string {
  const s = typeof raw === 'string' ? raw.trim() : '';
  if (
    !s ||
    s.length > 128 ||
    s.includes('/') ||
    s === '.' ||
    s === '..' ||
    /^__.*__$/.test(s)
  ) {
    return generateId(prefix);
  }
  return s;
}

/** Slim down stored version snapshot cards while preserving essential analytics/legality fields */
function compactDeckCardForVersion(c: DeckCard): DeckCard {
  return {
    id: c.id,
    scryfallId: c.scryfallId,
    name: c.name,
    printedName: c.printedName,
    setCode: c.setCode,
    collectorNumber: c.collectorNumber,
    rarity: c.rarity,
    typeLine: c.typeLine,
    manaCost: c.manaCost,
    cmc: c.cmc,
    colors: c.colors,
    colorIdentity: c.colorIdentity,
    oracleText: c.oracleText,
    image: sanitizeExternalUrl(c.image),
    imageBack: sanitizeExternalUrl(c.imageBack),
    priceEur: c.priceEur,
    priceUsd: c.priceUsd,
    edhrecRank: c.edhrecRank,
    reserved: c.reserved,
    producedMana: c.producedMana,
    layout: c.layout,
    legalities: c.legalities,
    qty: Math.max(1, Math.min(999, Math.round(Number(c.qty) || 1))),
    foil: c.foil,
    isCommander: c.isCommander,
    customGroup: c.customGroup,
    customGroups: c.customGroups,
  };
}

export function compactDeckForStorage(deck: DeckRecord): DeckRecord {
  const MAX_DOC_BYTES = 850 * 1024; // Safe headroom under Firestore 1 MiB limit
  const rawVersions = Array.isArray(deck.versions) ? deck.versions : [];
  const compactVersions = rawVersions.slice(0, 20).map((v) => ({
    ...v,
    commander: v.commander ? compactDeckCardForVersion(v.commander) : null,
    partnerCommander: v.partnerCommander ? compactDeckCardForVersion(v.partnerCommander) : null,
    mainboard: Array.isArray(v.mainboard) ? v.mainboard.map(compactDeckCardForVersion) : [],
    sideboard: Array.isArray(v.sideboard) ? v.sideboard.map(compactDeckCardForVersion) : [],
    maybeboard: Array.isArray(v.maybeboard) ? v.maybeboard.map(compactDeckCardForVersion) : [],
  }));

  let candidate: DeckRecord = { ...deck, versions: compactVersions };
  while (candidate.versions && candidate.versions.length > 0) {
    try {
      const size = new TextEncoder().encode(JSON.stringify(candidate)).byteLength;
      if (size <= MAX_DOC_BYTES) break;
    } catch {
      break;
    }
    candidate = { ...candidate, versions: candidate.versions.slice(0, -1) };
  }
  return candidate;
}

/** Remove private fields (version history, maybeboard, personal notes, folderId) and pick only allowlisted keys before publishing */
export function sanitizeDeckForPublicShare(deck: DeckRecord): DeckRecord {
  const stripCardPrivate = (c: DeckCard): DeckCard => {
    const { notes: _notes, ...rest } = c;
    return rest;
  };
  const safeCover = sanitizeExternalUrl(deck.coverImage);
  return {
    id: deck.id,
    name: (deck.name || 'Mazzo').trim().slice(0, 150) || 'Mazzo',
    format: deck.format,
    description: typeof deck.description === 'string' ? deck.description.slice(0, 4000) : '',
    coverImage: safeCover ? safeCover.slice(0, 500) : undefined,
    colorIdentity: Array.isArray(deck.colorIdentity) ? deck.colorIdentity.slice(0, 10) : undefined,
    commander: deck.commander ? stripCardPrivate(deck.commander) : null,
    partnerCommander: deck.partnerCommander ? stripCardPrivate(deck.partnerCommander) : null,
    mainboard: (deck.mainboard || []).slice(0, 300).map(stripCardPrivate),
    sideboard: (deck.sideboard || []).slice(0, 100).map(stripCardPrivate),
    maybeboard: [],
    customGroups: Array.isArray(deck.customGroups) ? deck.customGroups.slice(0, 100) : [],
    versions: [],
    isPublic: Boolean(deck.isPublic),
    shareId: deck.shareId,
    createdAt: deck.createdAt,
    updatedAt: deck.updatedAt,
  };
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
  let cancelled = false;

  const metaRef = doc(db, 'users', uid, 'meta', 'profile');
  unsubs.push(
    onSnapshot(
      metaRef,
      async (snap) => {
        if (cancelled) return;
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
          // Never overwrite remote profile from an empty offline cache before server confirms non-existence
          if (!snap.metadata.fromCache && !cancelled) {
            try {
              await setDoc(metaRef, stripUndefined(initial), { merge: true });
            } catch (e) {
              if (!cancelled) cb.onError(e as Error);
            }
          }
        }
      },
      (err) => {
        if (!cancelled) cb.onError(err);
      }
    )
  );

  const cardsRef = collection(db, 'users', uid, 'cards');
  unsubs.push(
    onSnapshot(
      cardsRef,
      (snap) => {
        if (cancelled) return;
        const list: CardRecord[] = [];
        snap.forEach((d) => {
          const raw = d.data() as CardRecord;
          list.push({
            ...raw,
            id: d.id,
            qty: Math.max(1, Math.min(9999, Math.round(Number(raw.qty) || 1))),
            cmc: Number.isFinite(Number(raw.cmc)) ? Math.max(0, Number(raw.cmc)) : 0,
            priceEur: Number.isFinite(Number(raw.priceEur)) ? Math.max(0, Number(raw.priceEur)) : 0,
            initialPrice: parseFiniteNonNeg(raw.initialPrice),
            previousPriceEur: parseFiniteNonNeg(raw.previousPriceEur),
            pricesSnapshot: sanitizePricesSnapshot(raw.pricesSnapshot),
            image: sanitizeExternalUrl(raw.image),
            imageBack: sanitizeExternalUrl(raw.imageBack),
            cardmarketUrl: sanitizeExternalUrl(raw.cardmarketUrl),
            edhrecUrl: sanitizeExternalUrl(raw.edhrecUrl),
          });
        });
        cb.onCards(list);
      },
      (err) => {
        if (!cancelled) cb.onError(err);
      }
    )
  );

  const wishRef = collection(db, 'users', uid, 'wishlist');
  unsubs.push(
    onSnapshot(
      wishRef,
      (snap) => {
        if (cancelled) return;
        const list: WishlistRecord[] = [];
        snap.forEach((d) => {
          const raw = d.data() as WishlistRecord;
          list.push({
            ...raw,
            id: d.id,
            qty: Math.max(1, Math.min(9999, Math.round(Number(raw.qty) || 1))),
            priceEur: Number.isFinite(Number(raw.priceEur)) ? Math.max(0, Number(raw.priceEur)) : 0,
            initialPrice: parseFiniteNonNeg(raw.initialPrice),
            targetPriceEur: (() => {
              const t = parseFiniteNonNeg(raw.targetPriceEur);
              return t !== undefined && t > 0 ? t : undefined;
            })(),
            pricesSnapshot: sanitizePricesSnapshot(raw.pricesSnapshot),
            image: sanitizeExternalUrl(raw.image),
            imageBack: sanitizeExternalUrl(raw.imageBack),
            cardmarketUrl: sanitizeExternalUrl(raw.cardmarketUrl),
            edhrecUrl: sanitizeExternalUrl(raw.edhrecUrl),
          });
        });
        cb.onWishlist(list);
      },
      (err) => {
        if (!cancelled) cb.onError(err);
      }
    )
  );

  const decksRef = collection(db, 'users', uid, 'decks');
  unsubs.push(
    onSnapshot(
      decksRef,
      (snap) => {
        if (cancelled) return;
        const list: DeckRecord[] = [];
        const emptyMap = new Map<string, string>();
        snap.forEach((d) => {
          const raw = d.data() as DeckRecord;
          list.push({
            ...raw,
            id: d.id,
            coverImage: sanitizeExternalUrl(raw.coverImage),
            commander: raw.commander && typeof raw.commander === 'object' ? { ...normalizeV1DeckCard(raw.commander, emptyMap), isCommander: true } : null,
            partnerCommander: raw.partnerCommander && typeof raw.partnerCommander === 'object' ? { ...normalizeV1DeckCard(raw.partnerCommander, emptyMap), isCommander: true } : null,
            mainboard: Array.isArray(raw.mainboard) ? raw.mainboard.filter((c) => Boolean(c && typeof c === 'object')).map((c) => normalizeV1DeckCard(c, emptyMap)) : [],
            sideboard: Array.isArray(raw.sideboard) ? raw.sideboard.filter((c) => Boolean(c && typeof c === 'object')).map((c) => normalizeV1DeckCard(c, emptyMap)) : [],
            maybeboard: Array.isArray(raw.maybeboard) ? raw.maybeboard.filter((c) => Boolean(c && typeof c === 'object')).map((c) => normalizeV1DeckCard(c, emptyMap)) : [],
            customGroups: Array.isArray(raw.customGroups) ? raw.customGroups : [],
            versions: Array.isArray(raw.versions)
              ? raw.versions
                  .filter((v) => Boolean(v && typeof v === 'object'))
                  .map((v) => ({
                    ...v,
                    commander: v.commander ? compactDeckCardForVersion(v.commander) : null,
                    partnerCommander: v.partnerCommander ? compactDeckCardForVersion(v.partnerCommander) : null,
                    mainboard: Array.isArray(v.mainboard) ? v.mainboard.map(compactDeckCardForVersion) : [],
                    sideboard: Array.isArray(v.sideboard) ? v.sideboard.map(compactDeckCardForVersion) : [],
                    maybeboard: Array.isArray(v.maybeboard) ? v.maybeboard.map(compactDeckCardForVersion) : [],
                  }))
              : [],
          });
        });
        cb.onDecks(list);
      },
      (err) => {
        if (!cancelled) cb.onError(err);
      }
    )
  );

  return () => {
    cancelled = true;
    for (const u of unsubs) u();
  };
}

export async function saveProfileMeta(uid: string, meta: UserProfileMeta): Promise<void> {
  const ref = doc(db, 'users', uid, 'meta', 'profile');
  await setDoc(ref, stripUndefined({ ...meta, updatedAt: Date.now() }), { merge: true });
}

export async function saveProfileMetaPatch(uid: string, patch: Partial<UserProfileMeta>): Promise<void> {
  const ref = doc(db, 'users', uid, 'meta', 'profile');
  await setDoc(ref, stripUndefined({ ...patch, updatedAt: Date.now() }), { merge: true });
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
  const compact = compactDeckForStorage({ ...deck, updatedAt: Date.now() });
  await setDoc(ref, stripUndefined(compact));
}

export async function upsertDecksBatch(uid: string, decks: DeckRecord[]): Promise<void> {
  // Decks can be 100-300 KB each: keep batch size conservative to stay well under Firestore 10 MiB limit
  const CHUNK_SIZE = 25;
  for (let i = 0; i < decks.length; i += CHUNK_SIZE) {
    const slice = decks.slice(i, i + CHUNK_SIZE);
    const batch = writeBatch(db);
    for (const d of slice) {
      const compact = compactDeckForStorage({ ...d, updatedAt: Date.now() });
      batch.set(doc(db, 'users', uid, 'decks', d.id), stripUndefined(compact));
    }
    await batch.commit();
  }
}

export async function deleteDeckDoc(uid: string, deckId: string): Promise<void> {
  await deleteDoc(doc(db, 'users', uid, 'decks', deckId));
}

export async function deletePublicDeckShareDoc(shareId: string, ignoreMissing = false): Promise<void> {
  if (!shareId) return;
  const ref = doc(db, 'public_decks', shareId);
  try {
    await deleteDoc(ref);
  } catch (err) {
    const code = (err as { code?: string })?.code || '';
    if (ignoreMissing || code === 'not-found') {
      return;
    }
    if (code === 'permission-denied') {
      try {
        const snap = await getDoc(ref);
        if (!snap.exists()) return;
      } catch {
        // Fall through and rethrow original delete error
      }
    }
    throw err;
  }
}

export async function commitAtomicVaultOps(
  uid: string,
  ops: {
    upsertCards?: CardRecord[];
    deleteCardIds?: string[];
    upsertWishlist?: WishlistRecord[];
    deleteWishlistIds?: string[];
  }
): Promise<void> {
  const now = Date.now();
  const upCards = ops.upsertCards || [];
  const delCards = ops.deleteCardIds || [];
  const upWish = ops.upsertWishlist || [];
  const delWish = ops.deleteWishlistIds || [];
  const totalOps = upCards.length + delCards.length + upWish.length + delWish.length;
  if (totalOps === 0) return;

  if (totalOps <= 450) {
    const batch = writeBatch(db);
    for (const c of upCards) {
      batch.set(doc(db, 'users', uid, 'cards', c.id), stripUndefined({ ...c, updatedAt: now }));
    }
    for (const id of delCards) {
      batch.delete(doc(db, 'users', uid, 'cards', id));
    }
    for (const w of upWish) {
      batch.set(doc(db, 'users', uid, 'wishlist', w.id), stripUndefined(w));
    }
    for (const id of delWish) {
      batch.delete(doc(db, 'users', uid, 'wishlist', id));
    }
    await batch.commit();
    return;
  }

  if (upCards.length) await upsertCardsBatch(uid, upCards);
  if (upWish.length) await upsertWishlistBatch(uid, upWish);
  if (delCards.length) await deleteCardsBatch(uid, delCards);
  if (delWish.length) {
    const CHUNK = 400;
    for (let i = 0; i < delWish.length; i += CHUNK) {
      const batch = writeBatch(db);
      for (const id of delWish.slice(i, i + CHUNK)) {
        batch.delete(doc(db, 'users', uid, 'wishlist', id));
      }
      await batch.commit();
    }
  }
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

export async function deleteObsoleteSubcollectionDocs(
  uid: string,
  subcol: 'cards' | 'wishlist' | 'decks',
  keepIds: Set<string>
): Promise<void> {
  const snap = await getDocs(collection(db, 'users', uid, subcol));
  const toDelete = snap.docs.map((d) => d.id).filter((id) => !keepIds.has(id));
  const CHUNK = 400;
  for (let i = 0; i < toDelete.length; i += CHUNK) {
    const batch = writeBatch(db);
    for (const id of toDelete.slice(i, i + CHUNK)) {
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
  if ((deck.mainboard || []).length > 300) {
    throw new Error('Un mazzo pubblico può contenere al massimo 300 righe nel mainboard.');
  }
  if ((deck.sideboard || []).length > 100) {
    throw new Error('Un mazzo pubblico può contenere al massimo 100 righe nella sideboard.');
  }
  const shareId = deck.shareId || generateId('share');
  const now = Date.now();
  const updatedDeck: DeckRecord = compactDeckForStorage({
    ...deck,
    name: (deck.name || 'Mazzo').trim().slice(0, 150) || 'Mazzo',
    isPublic: true,
    shareId,
    updatedAt: now,
  });
  const payload: PublicDeckShare = {
    shareId,
    ownerUid: uid,
    ownerName: (ownerName || 'Collezionista').slice(0, 100),
    deck: sanitizeDeckForPublicShare(updatedDeck),
    updatedAt: now,
  };
  const batch = writeBatch(db);
  batch.set(doc(db, 'public_decks', shareId), stripUndefined(payload));
  batch.set(doc(db, 'users', uid, 'decks', updatedDeck.id), stripUndefined(updatedDeck));
  await batch.commit();
  return shareId;
}

export async function unpublishDeckShare(uid: string, deck: DeckRecord): Promise<void> {
  if (deck.shareId) {
    // Propagate errors so the UI never falsely shows "Private" while public_decks/{shareId} still exists
    await deletePublicDeckShareDoc(deck.shareId, false);
  }
  await upsertDeck(uid, { ...deck, isPublic: false, shareId: undefined, updatedAt: Date.now() });
}

export async function fetchPublicDeck(shareId: string): Promise<PublicDeckShare | null> {
  const cleanId = (shareId || '').trim();
  if (!/^[A-Za-z0-9_-]{6,64}$/.test(cleanId)) return null;
  const snap = await getDoc(doc(db, 'public_decks', cleanId));
  if (!snap.exists()) return null;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const raw = snap.data() as Record<string, any>;
  if (!raw || typeof raw !== 'object' || !raw.deck || typeof raw.deck !== 'object') {
    return null;
  }
  const d = raw.deck;
  const emptyMap = new Map<string, string>();
  const mainboard = Array.isArray(d.mainboard)
    ? d.mainboard.slice(0, 300).filter((c: unknown) => Boolean(c && typeof c === 'object')).map((c: unknown) => normalizeV1DeckCard(c, emptyMap))
    : [];
  const sideboard = Array.isArray(d.sideboard)
    ? d.sideboard.slice(0, 100).filter((c: unknown) => Boolean(c && typeof c === 'object')).map((c: unknown) => normalizeV1DeckCard(c, emptyMap))
    : [];
  const commander = d.commander && typeof d.commander === 'object'
    ? { ...normalizeV1DeckCard(d.commander, emptyMap), qty: 1, isCommander: true }
    : null;
  const partnerCommander = d.partnerCommander && typeof d.partnerCommander === 'object'
    ? { ...normalizeV1DeckCard(d.partnerCommander, emptyMap), qty: 1, isCommander: true }
    : null;

  return {
    shareId: String(raw.shareId || cleanId),
    ownerUid: String(raw.ownerUid || ''),
    ownerName: String(raw.ownerName || 'Collezionista').slice(0, 100),
    updatedAt: Number(raw.updatedAt) || Date.now(),
    deck: {
      id: sanitizeFirestoreDocId(d.id, 'deck'),
      name: String(d.name || 'Mazzo Condiviso').slice(0, 150),
      format: normalizeV1Format(d.format),
      description: typeof d.description === 'string' ? d.description.slice(0, 1000) : '',
      coverImage: sanitizeExternalUrl(d.coverImage) || commander?.image || mainboard[0]?.image || undefined,
      colorIdentity: Array.isArray(d.colorIdentity)
        ? d.colorIdentity.filter((c: unknown): c is string => typeof c === 'string' && ['W', 'U', 'B', 'R', 'G'].includes(c))
        : undefined,
      commander,
      partnerCommander,
      mainboard,
      sideboard,
      maybeboard: [],
      customGroups: Array.isArray(d.customGroups)
        ? d.customGroups
            .slice(0, 50)
            .filter((g: unknown): g is Record<string, unknown> => Boolean(g && typeof g === 'object'))
            .map((g: Record<string, unknown>) => ({
              id: sanitizeFirestoreDocId(g.id, 'cg'),
              name: String(g.name || 'Gruppo').slice(0, 60),
              color: resolveColorHex(g.color ? String(g.color) : '#818cf8'),
            }))
        : [],
      versions: [],
      isPublic: true,
      shareId: String(raw.shareId || cleanId),
      createdAt: Number(d.createdAt) || Date.now(),
      updatedAt: Number(d.updatedAt) || Date.now(),
    },
  };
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
    id: sanitizeFirestoreDocId(raw?.id, 'dc'),
    scryfallId: raw?.scryfallId || raw?.scryfall_id || undefined,
    name: String(raw?.name || 'Carta').slice(0, 200),
    printedName: raw?.printedName || undefined,
    setCode: raw?.setCode || raw?.set ? String(raw.setCode || raw.set).toUpperCase() : undefined,
    setName: raw?.setName || undefined,
    collectorNumber: raw?.collectorNumber || undefined,
    rarity: raw?.rarity || undefined,
    typeLine: raw?.typeLine || raw?.type || '',
    manaCost: raw?.manaCost || raw?.mana_cost || '',
    cmc: Number.isFinite(Number(raw?.cmc)) ? Math.max(0, Math.min(100, Number(raw?.cmc))) : 0,
    colors: Array.isArray(raw?.colors) ? raw.colors.filter((c: unknown) => typeof c === 'string') : [],
    colorIdentity: Array.isArray(raw?.colorIdentity || raw?.color_identity)
      ? (raw.colorIdentity || raw.color_identity).filter((c: unknown) => typeof c === 'string')
      : [],
    oracleText:
      typeof (raw?.oracleText || raw?.oracle_text) === 'string'
        ? raw.oracleText || raw.oracle_text
        : '',
    image: sanitizeExternalUrl(raw?.image || raw?.imageUrl),
    imageBack: sanitizeExternalUrl(raw?.imageBack || raw?.backImageUrl),
    priceEur: Math.max(0, Number(raw?.priceEur ?? raw?.price ?? 0) || 0),
    priceUsd: parseFiniteNonNeg(raw?.priceUsd),
    edhrecRank: parseFiniteNonNeg(raw?.edhrecRank),
    reserved: typeof raw?.reserved === 'boolean' ? raw.reserved : undefined,
    producedMana: Array.isArray(raw?.producedMana || raw?.produced_mana)
      ? (raw.producedMana || raw.produced_mana).filter((m: unknown) => typeof m === 'string')
      : undefined,
    layout: typeof raw?.layout === 'string' ? raw.layout : undefined,
    qty: Math.max(1, Math.min(999, Math.round(Number(raw?.qty) || 1))),
    foil: Boolean(raw?.foil),
    isCommander: Boolean(raw?.isCommander),
    legalities: raw?.legalities && typeof raw.legalities === 'object' && !Array.isArray(raw.legalities) ? raw.legalities : undefined,
    cardmarketUrl: sanitizeExternalUrl(raw?.cardmarketUrl),
    edhrecUrl: sanitizeExternalUrl(raw?.edhrecUrl),
    customGroup: cgList[0],
    customGroups: cgList.length ? cgList : undefined,
    notes: typeof raw?.notes === 'string' ? raw.notes : undefined,
  };
}

export function validateBackupPayload(rawJson: unknown): { valid: boolean; reason?: string } {
  if (!rawJson || typeof rawJson !== 'object' || Array.isArray(rawJson)) {
    return { valid: false, reason: 'Il file JSON non è un oggetto valido.' };
  }
  const obj = rawJson as Record<string, unknown>;
  const hasArraySection =
    Array.isArray(obj.collection) ||
    Array.isArray(obj.wishlist) ||
    Array.isArray(obj.decks);
  const rawMeta =
    obj.meta !== undefined && typeof obj.meta === 'object' && obj.meta !== null && !Array.isArray(obj.meta)
      ? (obj.meta as Record<string, unknown>)
      : null;
  const hasKnownMetaSection = Boolean(
    rawMeta &&
      (Array.isArray(rawMeta.albums) ||
        Array.isArray(rawMeta.wishlists) ||
        Array.isArray(rawMeta.deckFolders) ||
        Array.isArray(rawMeta.valueHistory) ||
        Array.isArray(rawMeta.matchHistory) ||
        (rawMeta.priceSettings !== undefined &&
          typeof rawMeta.priceSettings === 'object' &&
          rawMeta.priceSettings !== null))
  );
  if (!hasArraySection && !hasKnownMetaSection) {
    return {
      valid: false,
      reason: 'Il file JSON non sembra un backup valido di Arcane Vault (mancano collection, wishlist, decks o meta valida).',
    };
  }
  return { valid: true };
}

function parseFiniteNonNeg(val: unknown): number | undefined {
  if (val === undefined || val === null || val === '') return undefined;
  const n = Number(val);
  return Number.isFinite(n) && n >= 0 ? n : undefined;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function normalizeBackupOrV1Data(data: Record<string, any>, fallbackMeta: UserProfileMeta): {
  meta: UserProfileMeta;
  cards: CardRecord[];
  wishlist: WishlistRecord[];
  decks: DeckRecord[];
} {
  const safeData = data && typeof data === 'object' ? data : {};
  const rawMeta = safeData.meta && typeof safeData.meta === 'object' ? safeData.meta : safeData;
  const dedupId = (seen: Set<string>, rawId: unknown, prefix: string): string => {
    let id = sanitizeFirestoreDocId(rawId, prefix);
    while (seen.has(id)) {
      id = generateId(prefix);
    }
    seen.add(id);
    return id;
  };

  const seenAlbumIds = new Set<string>();
  const albums: Album[] =
    Array.isArray(rawMeta.albums) && rawMeta.albums.length
      ? rawMeta.albums
          .filter((a: unknown): a is Record<string, unknown> => Boolean(a && typeof a === 'object'))
          .map((a: Record<string, unknown>) => ({
            id: dedupId(seenAlbumIds, a.id, 'album'),
            name: String(a.name || 'Album').slice(0, 80),
            description: a.description ? String(a.description).slice(0, 300) : undefined,
            icon: a.icon ? String(a.icon).slice(0, 12) : '📚',
            color: resolveColorHex(a.color ? String(a.color) : undefined),
          }))
      : fallbackMeta.albums;

  const seenWishMetaIds = new Set<string>();
  const wishlists: WishlistMeta[] =
    Array.isArray(rawMeta.wishlists) && rawMeta.wishlists.length
      ? rawMeta.wishlists
          .filter((w: unknown): w is Record<string, unknown> => Boolean(w && typeof w === 'object'))
          .map((w: Record<string, unknown>) => ({
            id: dedupId(seenWishMetaIds, w.id, 'wish'),
            name: String(w.name || 'Wishlist').slice(0, 80),
            description: w.description ? String(w.description).slice(0, 300) : undefined,
            icon: w.icon ? String(w.icon).slice(0, 12) : '⭐',
            color: resolveColorHex(w.color ? String(w.color) : '#f59e0b'),
          }))
      : fallbackMeta.wishlists;

  const seenFolderIds = new Set<string>();
  const deckFolders: DeckFolder[] = Array.isArray(rawMeta.deckFolders)
    ? rawMeta.deckFolders
        .filter((f: unknown): f is Record<string, unknown> => Boolean(f && typeof f === 'object'))
        .map((f: Record<string, unknown>) => ({
          id: dedupId(seenFolderIds, f.id, 'folder'),
          name: String(f.name || 'Cartella').slice(0, 80),
          description: f.description ? String(f.description).slice(0, 300) : undefined,
          color: resolveColorHex(f.color ? String(f.color) : '#a855f7'),
        }))
    : fallbackMeta.deckFolders;

  const validAlbumIds = new Set(albums.map((a) => a.id));
  const validWishIds = new Set(wishlists.map((w) => w.id));
  const validFolderIds = new Set(deckFolders.map((f) => f.id));

  const valueHistory: ValueHistoryPoint[] = Array.isArray(rawMeta.valueHistory)
    ? rawMeta.valueHistory
        .filter((p: unknown) => Boolean(p && typeof p === 'object'))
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

  const rawCards = Array.isArray(safeData.collection)
    ? safeData.collection.filter((c: unknown) => Boolean(c && typeof c === 'object'))
    : [];
  const rawWish = Array.isArray(safeData.wishlist)
    ? safeData.wishlist.filter((w: unknown) => Boolean(w && typeof w === 'object'))
    : [];
  const rawDecks = Array.isArray(safeData.decks)
    ? safeData.decks.filter((d: unknown) => Boolean(d && typeof d === 'object'))
    : [];

  const seenCardIds = new Set<string>();
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const cards: CardRecord[] = rawCards.map((c: any) => {
    const priceEur = Math.max(0, Number(c.priceEur ?? c.price ?? 0) || 0);
    const parsedInit = parseFiniteNonNeg(c.initialPrice);
    const parsedPrev = parseFiniteNonNeg(c.previousPriceEur);
    const initPrice = parsedInit !== undefined ? parsedInit : parsedPrev !== undefined ? parsedPrev : priceEur;
    const cmcParsed = parseFiniteNonNeg(c.cmc);
    const rawAlbumId = typeof c.albumId === 'string' ? c.albumId : '';
    const safeAlbumId = validAlbumIds.has(rawAlbumId) ? rawAlbumId : defaultAlbumId;
    return {
      id: dedupId(seenCardIds, c.id, 'card'),
      scryfallId: c.scryfallId || c.scryfall_id || undefined,
      oracleId: c.oracleId || c.oracle_id || undefined,
      name: String(c.name || 'Carta Sconosciuta').slice(0, 200),
      printedName: c.printedName || undefined,
      setCode: String(c.setCode || c.set || '???').toUpperCase(),
      setName: c.setName || c.set_name || undefined,
      collectorNumber: c.collectorNumber || c.collector_number || undefined,
      rarity: c.rarity || 'common',
      typeLine: c.typeLine || c.type_line || c.type || '',
      manaCost: c.manaCost || c.mana_cost || '',
      cmc: cmcParsed !== undefined ? Math.min(100, cmcParsed) : 0,
      colors: Array.isArray(c.colors) ? c.colors.filter((x: unknown) => typeof x === 'string') : [],
      colorIdentity: Array.isArray(c.colorIdentity || c.color_identity)
        ? (c.colorIdentity || c.color_identity).filter((x: unknown) => typeof x === 'string')
        : [],
      oracleText: typeof (c.oracleText || c.oracle_text) === 'string' ? c.oracleText || c.oracle_text : '',
      image: sanitizeExternalUrl(c.image || c.imageUrl),
      imageBack: sanitizeExternalUrl(c.imageBack || c.backImageUrl),
      foil: Boolean(c.foil),
      condition: (c.condition as CardRecord['condition']) || 'NM',
      language: c.language || 'IT',
      qty: Math.max(1, Math.min(9999, Math.round(Number(c.qty ?? c.quantity) || 1))),
      priceEur,
      initialPrice: initPrice,
      previousPriceEur: parsedPrev !== undefined ? parsedPrev : initPrice,
      pricesSnapshot: sanitizePricesSnapshot(c.pricesSnapshot ?? c.prices),
      cardmarketUrl: sanitizeExternalUrl(c.cardmarketUrl),
      edhrecUrl: sanitizeExternalUrl(c.edhrecUrl),
      legalities: c.legalities && typeof c.legalities === 'object' && !Array.isArray(c.legalities) ? c.legalities : undefined,
      albumId: safeAlbumId,
      tags: Array.isArray(c.tags) ? c.tags.filter((t: unknown) => typeof t === 'string') : [],
      notes: typeof c.notes === 'string' ? c.notes : '',
      addedAt: Number(c.addedAt) || Date.now(),
      updatedAt: Date.now(),
    };
  });

  const seenWishIds = new Set<string>();
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const wishlist: WishlistRecord[] = rawWish.map((w: any) => {
    const priceEur = Math.max(0, Number(w.priceEur ?? w.price ?? 0) || 0);
    const parsedInit = parseFiniteNonNeg(w.initialPrice);
    const initPrice = parsedInit !== undefined ? parsedInit : priceEur;
    const targetParsed = parseFiniteNonNeg(w.targetPriceEur);
    const rawWishId = typeof w.wishlistId === 'string' ? w.wishlistId : '';
    const safeWishId = validWishIds.has(rawWishId) ? rawWishId : defaultWishId;
    return {
      id: dedupId(seenWishIds, w.id, 'wish'),
      scryfallId: w.scryfallId || undefined,
      name: String(w.name || 'Carta Wishlist').slice(0, 200),
      printedName: w.printedName || undefined,
      setCode: w.setCode ? String(w.setCode).toUpperCase() : undefined,
      setName: w.setName || undefined,
      collectorNumber: w.collectorNumber || undefined,
      rarity: w.rarity || undefined,
      typeLine: w.typeLine || w.type || undefined,
      manaCost: w.manaCost || undefined,
      cmc: parseFiniteNonNeg(w.cmc),
      colors: Array.isArray(w.colors) ? w.colors.filter((x: unknown) => typeof x === 'string') : [],
      colorIdentity: Array.isArray(w.colorIdentity) ? w.colorIdentity.filter((x: unknown) => typeof x === 'string') : [],
      oracleText: typeof w.oracleText === 'string' ? w.oracleText : undefined,
      image: sanitizeExternalUrl(w.image || w.imageUrl),
      imageBack: sanitizeExternalUrl(w.imageBack || w.backImageUrl),
      foil: Boolean(w.foil),
      condition: (w.condition as WishlistRecord['condition']) || 'NM',
      language: w.language || 'IT',
      qty: Math.max(1, Math.min(9999, Math.round(Number(w.qty) || 1))),
      priceEur,
      initialPrice: initPrice,
      targetPriceEur: targetParsed && targetParsed > 0 ? targetParsed : undefined,
      pricesSnapshot: sanitizePricesSnapshot(w.pricesSnapshot ?? w.prices),
      cardmarketUrl: sanitizeExternalUrl(w.cardmarketUrl),
      edhrecUrl: sanitizeExternalUrl(w.edhrecUrl),
      legalities: w.legalities && typeof w.legalities === 'object' && !Array.isArray(w.legalities) ? w.legalities : undefined,
      tags: Array.isArray(w.tags) ? w.tags.filter((t: unknown) => typeof t === 'string') : [],
      wishlistId: safeWishId,
      priority: (w.priority as WishlistRecord['priority']) || 'media',
      notes: typeof w.notes === 'string' ? w.notes : '',
      addedAt: Number(w.addedAt) || Date.now(),
    };
  });

  const seenDeckIds = new Set<string>();
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const decks: DeckRecord[] = rawDecks.map((d: any) => {
    const customGroups: CustomGroup[] = Array.isArray(d.customGroups)
      ? d.customGroups
          .filter((g: unknown): g is Record<string, unknown> => Boolean(g && typeof g === 'object'))
          .map((g: Record<string, unknown>) => ({
            id: sanitizeFirestoreDocId(g.id, 'cg'),
            name: String(g.name || 'Gruppo'),
            color: resolveColorHex(g.color ? String(g.color) : '#818cf8'),
          }))
      : [];
    const groupMap = new Map(customGroups.map((g) => [g.id, g.name]));

    let commander: DeckCard | null = null;
    let partnerCommander: DeckCard | null = null;

    if (Array.isArray(d.commander)) {
      if (d.commander[0] && typeof d.commander[0] === 'object') {
        commander = { ...normalizeV1DeckCard(d.commander[0], groupMap), qty: 1, isCommander: true };
      }
      if (d.commander[1] && typeof d.commander[1] === 'object') {
        partnerCommander = { ...normalizeV1DeckCard(d.commander[1], groupMap), qty: 1, isCommander: true };
      }
    } else if (d.commander && typeof d.commander === 'object') {
      commander = { ...normalizeV1DeckCard(d.commander, groupMap), qty: 1, isCommander: true };
    }
    if (!partnerCommander && d.partnerCommander && typeof d.partnerCommander === 'object') {
      partnerCommander = { ...normalizeV1DeckCard(d.partnerCommander, groupMap), qty: 1, isCommander: true };
    }

    const mainboard = Array.isArray(d.mainboard)
      ? d.mainboard.filter((c: unknown) => Boolean(c && typeof c === 'object')).map((c: unknown) => normalizeV1DeckCard(c, groupMap))
      : [];
    const sideboard = Array.isArray(d.sideboard)
      ? d.sideboard.filter((c: unknown) => Boolean(c && typeof c === 'object')).map((c: unknown) => normalizeV1DeckCard(c, groupMap))
      : [];
    const maybeboard = Array.isArray(d.maybeboard)
      ? d.maybeboard.filter((c: unknown) => Boolean(c && typeof c === 'object')).map((c: unknown) => normalizeV1DeckCard(c, groupMap))
      : [];

    const versions = Array.isArray(d.versions)
      ? d.versions
          .slice(0, 20)
          .filter((v: unknown) => Boolean(v && typeof v === 'object'))
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          .map((v: any, idx: number) => ({
            id: sanitizeFirestoreDocId(v.id, 'ver'),
            versionNumber: Math.max(1, Math.round(Number(v.versionNumber) || idx + 1)),
            label: typeof v.label === 'string' ? v.label.slice(0, 80) : undefined,
            note: typeof v.note === 'string' ? v.note.slice(0, 300) : undefined,
            createdAt: Number(v.createdAt) || Date.now(),
            commander: v.commander && typeof v.commander === 'object' ? { ...normalizeV1DeckCard(v.commander, groupMap), qty: 1, isCommander: true } : null,
            partnerCommander: v.partnerCommander && typeof v.partnerCommander === 'object' ? { ...normalizeV1DeckCard(v.partnerCommander, groupMap), qty: 1, isCommander: true } : null,
            mainboard: Array.isArray(v.mainboard) ? v.mainboard.filter((c: unknown) => Boolean(c && typeof c === 'object')).map((c: unknown) => normalizeV1DeckCard(c, groupMap)) : [],
            sideboard: Array.isArray(v.sideboard) ? v.sideboard.filter((c: unknown) => Boolean(c && typeof c === 'object')).map((c: unknown) => normalizeV1DeckCard(c, groupMap)) : [],
            maybeboard: Array.isArray(v.maybeboard) ? v.maybeboard.filter((c: unknown) => Boolean(c && typeof c === 'object')).map((c: unknown) => normalizeV1DeckCard(c, groupMap)) : [],
            totalValueEur: parseFiniteNonNeg(v.totalValueEur),
            summary: v.summary && typeof v.summary === 'object'
              ? {
                  totalCards: Math.max(0, Math.round(Number(v.summary.totalCards) || 0)),
                  added: Array.isArray(v.summary.added) ? v.summary.added.filter((x: unknown) => typeof x === 'string') : [],
                  removed: Array.isArray(v.summary.removed) ? v.summary.removed.filter((x: unknown) => typeof x === 'string') : [],
                  changed: Array.isArray(v.summary.changed) ? v.summary.changed.filter((x: unknown) => typeof x === 'string') : [],
                }
              : undefined,
          }))
      : [];

    const rawFolderId = typeof d.folderId === 'string' ? d.folderId : '';
    return {
      id: dedupId(seenDeckIds, d.id, 'deck'),
      name: String(d.name || 'Mazzo Importato').slice(0, 150),
      format: normalizeV1Format(d.format),
      folderId: validFolderIds.has(rawFolderId) ? rawFolderId : undefined,
      description: typeof (d.description || d.notes) === 'string' ? String(d.description || d.notes) : '',
      coverImage: sanitizeExternalUrl(d.coverImage) || commander?.image || mainboard[0]?.image || undefined,
      colorIdentity: Array.isArray(d.colorIdentity) ? d.colorIdentity.filter((c: unknown) => typeof c === 'string') : undefined,
      commander,
      partnerCommander,
      mainboard,
      sideboard,
      maybeboard,
      customGroups,
      versions,
      isPublic: false,
      createdAt: Number(d.createdAt) || Date.now(),
      updatedAt: Date.now(),
    };
  });

  const rawPs = rawMeta.priceSettings && typeof rawMeta.priceSettings === 'object' ? rawMeta.priceSettings : {};
  const validPriceSource = ['cardmarket_live', 'hybrid', 'tcgplayer'].includes(String(rawPs.priceSource))
    ? (rawPs.priceSource as UserProfileMeta['priceSettings']['priceSource'])
    : DEFAULT_PRICE_SETTINGS.priceSource;
  const rawRate = Number(rawPs.usdToEurRate);
  const safePriceSettings: UserProfileMeta['priceSettings'] = {
    priceSource: validPriceSource,
    usdToEurRate: Number.isFinite(rawRate) && rawRate > 0.1 && rawRate < 10 ? rawRate : DEFAULT_PRICE_SETTINGS.usdToEurRate,
    autoSyncEnabled: typeof rawPs.autoSyncEnabled === 'boolean' ? rawPs.autoSyncEnabled : DEFAULT_PRICE_SETTINGS.autoSyncEnabled,
    autoSyncOnLoad: typeof rawPs.autoSyncOnLoad === 'boolean' ? rawPs.autoSyncOnLoad : undefined,
    lastSyncedAt: Number.isFinite(Number(rawPs.lastSyncedAt)) ? Number(rawPs.lastSyncedAt) : undefined,
    currency: 'EUR',
  };

  const safeMatchHistory = Array.isArray(rawMeta.matchHistory)
    ? rawMeta.matchHistory
        .slice(0, 200)
        .filter((m: unknown) => Boolean(m && typeof m === 'object'))
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        .map((m: any) => ({
          id: sanitizeFirestoreDocId(m.id, 'match'),
          date: Number(m.date) || Date.now(),
          format: String(m.format || 'Commander'),
          players: Array.isArray(m.players)
            ? m.players
                .filter((p: unknown) => Boolean(p && typeof p === 'object'))
                // eslint-disable-next-line @typescript-eslint/no-explicit-any
                .map((p: any) => ({
                  name: String(p.name || 'Giocatore'),
                  deckId: typeof p.deckId === 'string' ? p.deckId : undefined,
                  deckName: typeof p.deckName === 'string' ? p.deckName : undefined,
                  finalLife: Number.isFinite(Number(p.finalLife)) ? Number(p.finalLife) : 0,
                  eliminated: Boolean(p.eliminated),
                }))
            : [],
          winnerName: String(m.winnerName || 'Sconosciuto'),
          winnerDeckId: typeof m.winnerDeckId === 'string' ? m.winnerDeckId : undefined,
          winnerDeckName: typeof m.winnerDeckName === 'string' ? m.winnerDeckName : undefined,
          turns: Math.max(1, Math.round(Number(m.turns) || 1)),
          durationSeconds: Math.max(0, Math.round(Number(m.durationSeconds) || 0)),
          notes: typeof m.notes === 'string' ? m.notes : undefined,
        }))
    : fallbackMeta.matchHistory;

  return {
    meta: {
      ...fallbackMeta,
      albums,
      wishlists,
      deckFolders,
      valueHistory,
      matchHistory: safeMatchHistory,
      priceSettings: safePriceSettings,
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
  if (!cleanVaultId || cleanVaultId.includes('/') || cleanVaultId === '.' || cleanVaultId === '..' || cleanVaultId.length > 128) {
    throw new Error('ID archivio v1 non valido.');
  }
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
    const colCount = Math.min(500, Math.max(0, Number(data.collectionChunkCount ?? data.collectionChunks ?? 0) || 0));
    const wishCount = Math.min(500, Math.max(0, Number(data.wishlistChunkCount ?? data.wishlistChunks ?? 0) || 0));
    const deckCount = Math.min(500, Math.max(0, Number(data.decksChunkCount ?? data.decksChunks ?? 0) || 0));

    const readChunks = async (prefix: string, count: number) => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const out: any[] = [];
      const CONCURRENCY = 6;
      for (let i = 0; i < count; i += CONCURRENCY) {
        const batchIdx = Array.from({ length: Math.min(CONCURRENCY, count - i) }, (_, k) => i + k);
        const snaps = await Promise.all(
          batchIdx.map((idx) => getDoc(doc(chunksCol, `${cleanVaultId}__${prefix}_${idx}`)))
        );
        for (const cSnap of snaps) {
          if (cSnap.exists()) {
            const items = cSnap.data()?.items;
            if (Array.isArray(items)) out.push(...items);
          }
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

  if (normalized.cards.length) await upsertCardsBatch(uid, normalized.cards);
  if (normalized.wishlist.length) await upsertWishlistBatch(uid, normalized.wishlist);
  if (normalized.decks.length) await upsertDecksBatch(uid, normalized.decks);

  // Mark migratedFromV1 only after all data batches succeeded
  await saveProfileMeta(uid, {
    ...normalized.meta,
    migratedFromV1: true,
    updatedAt: Date.now(),
  });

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

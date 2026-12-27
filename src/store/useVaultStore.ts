import { create } from 'zustand';
import type { User } from 'firebase/auth';
import {
  auth,
  clearFirestoreLocalCacheBestEffort,
  deleteCurrentAuthUser,
  flushPendingFirestoreWrites,
  reauthenticateCurrentUser,
  reconnectFirestoreNetwork,
  terminateFirestoreForCrossTabCleanup,
  updateAuthDisplayName,
  waitForFirestoreReady,
} from '../lib/firebase';
import type {
  Album,
  CardRecord,
  DeckCard,
  DeckFolder,
  DeckRecord,
  DeckVersionSnapshot,
  DeckZone,
  MatchHistoryEntry,
  PriceSettings,
  ToastItem,
  UserProfileMeta,
  WishlistMeta,
  WishlistRecord,
} from '../types/mtg';
import {
  DEFAULT_ALBUMS,
  DEFAULT_PROFILE_META,
  DEFAULT_WISHLISTS,
  clearUserSubcollection,
  commitAtomicVaultOps,
  deleteCardsBatch,
  deleteDeckWithShare,
  deleteObsoleteSubcollectionDocs,
  deletePublicDeckShareDoc,
  deleteUserProfileAndAccountData,
  deleteWishlistBatch,
  deleteWishlistItem,
  fetchUserVaultFromServer,
  normalizeBackupOrV1Data,
  publishDeckShare,
  sanitizeCardForFirestore,
  sanitizeDeckForFirestore,
  sanitizeFirestoreDocId,
  sanitizeProfileMetaPatch,
  sanitizeWishlistForFirestore,
  saveProfileMeta,
  saveProfileMetaPatch,
  stripUndefined,
  subscribeUserVault,
  syncPublicDeckShareOnly,
  translateFirestoreSyncError,
  unpublishDeckShare,
  upsertCard,
  upsertCardsBatch,
  upsertDeck,
  upsertDecksBatch,
  upsertWishlistBatch,
  upsertWishlistItem,
  validateBackupPayload,
  type AtomicVaultOpUnit,
  type VaultSnapshotMeta,
} from '../lib/firestoreVault';
import { LEGALITY_EPOCH, generateId, isNonEnglishVintagePricingMismatch, normalizeCardName } from '../lib/mtgUtils';
import {
  removeFolderAndReparentChildren,
  sanitizeParentLinks,
  wouldCreateFolderCycle,
} from '../lib/folderTree';
import {
  deleteOwnActivityLogs,
  deleteOwnUserPresence,
  logUserActivity,
  resetTabSession,
  setTelemetryConsentRuntime,
} from '../lib/activityTracker';
import {
  broadcastSessionEvent,
  clearAllClientSessionStorage,
} from '../lib/sessionCleanup';
import { getLoadedFriendsStore, loadFriendsStore } from '../lib/friendsStoreBridge';
import type { ActivityCategory } from '../types/monitoring';

const DEMO_STORAGE_KEY = 'arcane_vault_v2_demo_state_v1';

interface DemoSeedPayload {
  meta: UserProfileMeta;
  collection: CardRecord[];
  wishlist: WishlistRecord[];
  decks: DeckRecord[];
}

export function createDemoSeed(): DemoSeedPayload {
  const now = Date.now();
  const demoCards: CardRecord[] = [
    {
      id: 'demo_sol_ring',
      name: 'Sol Ring',
      printedName: 'Anello Solare',
      setCode: 'CMM',
      setName: 'Commander Masters',
      collectorNumber: '410',
      rarity: 'uncommon',
      typeLine: 'Artifact',
      manaCost: '{1}',
      cmc: 1,
      colors: [],
      colorIdentity: [],
      oracleText: '{T}: Add {C}{C}.',
      image: 'https://api.scryfall.com/cards/named?exact=Sol+Ring&set=cmm&format=image&version=grid',
      foil: false,
      condition: 'NM',
      language: 'IT',
      qty: 3,
      priceEur: 1.45,
      initialPrice: 1.25,
      previousPriceEur: 1.25,
      albumId: 'album_main',
      tags: ['Ramp', 'Staple'],
      addedAt: now - 86400000 * 10,
    },
    {
      id: 'demo_rhystic_study',
      name: 'Rhystic Study',
      printedName: 'Studio Ristico',
      setCode: 'WOT',
      setName: 'Wilds of Eldraine: Enchanting Tales',
      collectorNumber: '25',
      rarity: 'mythic',
      typeLine: 'Enchantment',
      manaCost: '{2}{U}',
      cmc: 3,
      colors: ['U'],
      colorIdentity: ['U'],
      oracleText: 'Whenever an opponent casts a spell, you may draw a card unless that player pays {1}.',
      image: 'https://api.scryfall.com/cards/named?exact=Rhystic+Study&set=wot&format=image&version=grid',
      foil: true,
      condition: 'NM',
      language: 'EN',
      qty: 1,
      priceEur: 42.9,
      initialPrice: 36.0,
      previousPriceEur: 38.5,
      albumId: 'album_main',
      tags: ['Card Draw', 'Keep'],
      addedAt: now - 86400000 * 7,
    },
    {
      id: 'demo_atraxa',
      name: "Atraxa, Praetors' Voice",
      setCode: '2XM',
      setName: 'Double Masters',
      collectorNumber: '190',
      rarity: 'mythic',
      typeLine: 'Legendary Creature — Phyrexian Angel Horror',
      manaCost: '{G}{W}{U}{B}',
      cmc: 4,
      colors: ['W', 'U', 'B', 'G'],
      colorIdentity: ['W', 'U', 'B', 'G'],
      oracleText: 'Flying, vigilance, deathtouch, lifelink. At the beginning of your end step, proliferate.',
      image: 'https://api.scryfall.com/cards/named?exact=Atraxa,+Praetors%27+Voice&set=2xm&format=image&version=grid',
      foil: true,
      condition: 'NM',
      language: 'EN',
      qty: 1,
      priceEur: 19.8,
      initialPrice: 22.0,
      previousPriceEur: 21.0,
      albumId: 'album_main',
      tags: ['Commander'],
      addedAt: now - 86400000 * 5,
    },
    {
      id: 'demo_swords',
      name: 'Swords to Plowshares',
      printedName: 'Da Spade a Spighe!',
      setCode: 'CMR',
      setName: 'Commander Legends',
      collectorNumber: '387',
      rarity: 'uncommon',
      typeLine: 'Instant',
      manaCost: '{W}',
      cmc: 1,
      colors: ['W'],
      colorIdentity: ['W'],
      oracleText: 'Exile target creature. Its controller gains life equal to its power.',
      image: 'https://api.scryfall.com/cards/named?exact=Swords+to+Plowshares&set=cmr&format=image&version=grid',
      foil: false,
      condition: 'EX',
      language: 'IT',
      qty: 2,
      priceEur: 1.6,
      initialPrice: 1.5,
      previousPriceEur: 1.5,
      albumId: 'album_main',
      tags: ['Rimozione'],
      addedAt: now - 86400000 * 4,
    },
    {
      id: 'demo_arcane_signet',
      name: 'Arcane Signet',
      printedName: 'Sigillo Arcano',
      setCode: 'ELD',
      setName: 'Throne of Eldraine',
      collectorNumber: '331',
      rarity: 'common',
      typeLine: 'Artifact',
      manaCost: '{2}',
      cmc: 2,
      colors: [],
      colorIdentity: [],
      oracleText: "{T}: Add one mana of any color in your commander's color identity.",
      image: 'https://api.scryfall.com/cards/named?exact=Arcane+Signet&set=eld&format=image&version=grid',
      foil: false,
      condition: 'NM',
      language: 'IT',
      qty: 2,
      priceEur: 0.95,
      initialPrice: 0.95,
      previousPriceEur: 0.95,
      albumId: 'album_trades',
      tags: ['Trade', 'Ramp'],
      addedAt: now - 86400000 * 3,
    },
    {
      id: 'demo_command_tower',
      name: 'Command Tower',
      printedName: 'Torre di Comando',
      setCode: 'CMM',
      setName: 'Commander Masters',
      collectorNumber: '420',
      rarity: 'common',
      typeLine: 'Land',
      manaCost: '',
      cmc: 0,
      colors: [],
      colorIdentity: [],
      oracleText: "{T}: Add one mana of any color in your commander's color identity.",
      image: 'https://api.scryfall.com/cards/named?exact=Command+Tower&set=cmm&format=image&version=grid',
      foil: false,
      condition: 'NM',
      language: 'IT',
      qty: 4,
      priceEur: 0.4,
      initialPrice: 0.4,
      albumId: 'album_main',
      tags: ['Mana Base'],
      addedAt: now - 86400000 * 2,
    },
  ];

  const demoWish: WishlistRecord[] = [
    {
      id: 'demo_wish_1',
      name: 'Cyclonic Rift',
      setCode: 'RVR',
      setName: 'Ravnica Remastered',
      rarity: 'rare',
      typeLine: 'Instant',
      manaCost: '{1}{U}',
      cmc: 2,
      colors: ['U'],
      colorIdentity: ['U'],
      image: 'https://api.scryfall.com/cards/named?exact=Cyclonic+Rift&set=rvr&format=image&version=grid',
      condition: 'NM',
      language: 'EN',
      qty: 1,
      priceEur: 28.5,
      initialPrice: 34.0,
      targetPriceEur: 30.0,
      wishlistId: 'wish_main',
      priority: 'alta',
      addedAt: now - 86400000 * 2,
    },
    {
      id: 'demo_wish_2',
      name: 'Smothering Tithe',
      setCode: 'CMM',
      setName: 'Commander Masters',
      rarity: 'rare',
      typeLine: 'Enchantment',
      manaCost: '{3}{W}',
      cmc: 4,
      colors: ['W'],
      colorIdentity: ['W'],
      image: 'https://api.scryfall.com/cards/named?exact=Smothering+Tithe&set=cmm&format=image&version=grid',
      condition: 'NM',
      language: 'EN',
      qty: 1,
      priceEur: 22.0,
      initialPrice: 27.5,
      targetPriceEur: 23.0,
      wishlistId: 'wish_main',
      priority: 'media',
      addedAt: now - 86400000 * 4,
    },
  ];

  const demoDecks: DeckRecord[] = [
    {
      id: 'demo_deck_atraxa',
      name: 'Atraxa Proliferate Demo',
      format: 'Commander',
      description: 'Mazzo dimostrativo per esplorare Arcane Vault 2.0 (Bracket, Curva, EDHPowerLevel, Gruppi Custom, Goldfish).',
      coverImage: demoCards[2].image,
      colorIdentity: ['W', 'U', 'B', 'G'],
      commander: {
        id: 'd_cmd_1',
        name: "Atraxa, Praetors' Voice",
        setCode: '2XM',
        typeLine: demoCards[2].typeLine,
        manaCost: demoCards[2].manaCost,
        cmc: 4,
        colors: demoCards[2].colors,
        colorIdentity: demoCards[2].colorIdentity,
        oracleText: demoCards[2].oracleText,
        image: demoCards[2].image,
        priceEur: 19.8,
        qty: 1,
        isCommander: true,
      },
      mainboard: [
        {
          id: 'd_c1',
          name: 'Sol Ring',
          setCode: 'CMM',
          typeLine: 'Artifact',
          manaCost: '{1}',
          cmc: 1,
          colors: [],
          colorIdentity: [],
          oracleText: '{T}: Add {C}{C}.',
          image: demoCards[0].image,
          priceEur: 1.45,
          qty: 1,
          customGroups: ['Ramp'],
        },
        {
          id: 'd_c2',
          name: 'Arcane Signet',
          setCode: 'ELD',
          typeLine: 'Artifact',
          manaCost: '{2}',
          cmc: 2,
          colors: [],
          colorIdentity: [],
          oracleText: "{T}: Add one mana of any color in your commander's color identity.",
          image: demoCards[4].image,
          priceEur: 0.95,
          qty: 1,
          customGroups: ['Ramp'],
        },
        {
          id: 'd_c3',
          name: 'Rhystic Study',
          setCode: 'WOT',
          typeLine: 'Enchantment',
          manaCost: '{2}{U}',
          cmc: 3,
          colors: ['U'],
          colorIdentity: ['U'],
          oracleText: 'Whenever an opponent casts a spell, you may draw a card unless that player pays {1}.',
          image: demoCards[1].image,
          priceEur: 42.9,
          qty: 1,
          customGroups: ['Card Draw'],
        },
        {
          id: 'd_c4',
          name: 'Swords to Plowshares',
          setCode: 'CMR',
          typeLine: 'Instant',
          manaCost: '{W}',
          cmc: 1,
          colors: ['W'],
          colorIdentity: ['W'],
          oracleText: 'Exile target creature. Its controller gains life equal to its power.',
          image: demoCards[3].image,
          priceEur: 1.6,
          qty: 1,
          customGroups: ['Rimozione'],
        },
        {
          id: 'd_c5',
          name: 'Command Tower',
          setCode: 'CMM',
          typeLine: 'Land',
          manaCost: '',
          cmc: 0,
          colors: [],
          colorIdentity: [],
          oracleText: "{T}: Add one mana of any color in your commander's color identity.",
          image: demoCards[5].image,
          priceEur: 0.4,
          qty: 1,
        },
      ],
      sideboard: [],
      maybeboard: [],
      customGroups: [
        { id: 'cg_ramp', name: 'Ramp', color: '#10b981' },
        { id: 'cg_draw', name: 'Card Draw', color: '#38bdf8' },
        { id: 'cg_rem', name: 'Rimozione', color: '#f43f5e' },
      ],
      versions: [],
      createdAt: now - 86400000 * 3,
      updatedAt: now,
    },
  ];

  const today = new Date(now).toISOString().slice(0, 10);
  const dayMinus = (days: number) => new Date(now - days * 86400000).toISOString().slice(0, 10);
  const demoTotalValue = Number(
    demoCards.reduce((sum, c) => sum + (c.priceEur || 0) * (c.qty || 1), 0).toFixed(2)
  );
  const demoTotalCards = demoCards.reduce((sum, c) => sum + (c.qty || 1), 0);
  const meta: UserProfileMeta = {
    ...DEFAULT_PROFILE_META('Modalità Demo', 'demo@arcanevault.local'),
    valueHistory: [
      { date: dayMinus(30), totalValue: 64.5, totalCards: 11 },
      { date: dayMinus(14), totalValue: 70.1, totalCards: demoTotalCards },
      { date: today, totalValue: demoTotalValue, totalCards: demoTotalCards },
    ],
  };

  return { meta, collection: demoCards, wishlist: demoWish, decks: demoDecks };
}

function loadDemoState(): DemoSeedPayload {
  try {
    const raw = localStorage.getItem(DEMO_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<DemoSeedPayload>;
      if (parsed && Array.isArray(parsed.collection) && parsed.meta) {
        return {
          meta: parsed.meta,
          collection: parsed.collection,
          wishlist: Array.isArray(parsed.wishlist) ? parsed.wishlist : [],
          decks: Array.isArray(parsed.decks) ? parsed.decks : [],
        };
      }
    }
  } catch {
    // fallback
  }
  const seed = createDemoSeed();
  try {
    localStorage.setItem(DEMO_STORAGE_KEY, JSON.stringify(seed));
  } catch {
    // ignore
  }
  return seed;
}

let demoPersistTimer: ReturnType<typeof setTimeout> | null = null;
let demoQuotaWarned = false;
let pendingDemoPayload: DemoSeedPayload | null = null;
let demoPagehideHookAttached = false;

function writeDemoStateNow(state: DemoSeedPayload, onQuotaExceeded?: () => void) {
  try {
    localStorage.setItem(DEMO_STORAGE_KEY, JSON.stringify(state));
  } catch (err) {
    const isQuota =
      err instanceof DOMException &&
      (err.name === 'QuotaExceededError' || err.name === 'NS_ERROR_DOM_QUOTA_REACHED');
    if (isQuota && !demoQuotaWarned) {
      demoQuotaWarned = true;
      onQuotaExceeded?.();
    }
  }
}

function flushPendingDemoState(onQuotaExceeded?: () => void) {
  if (demoPersistTimer !== null) {
    clearTimeout(demoPersistTimer);
    demoPersistTimer = null;
  }
  if (pendingDemoPayload) {
    const payload = pendingDemoPayload;
    pendingDemoPayload = null;
    writeDemoStateNow(payload, onQuotaExceeded);
  }
}

function resetDemoPersistenceOnExit() {
  flushPendingDemoState();
  pendingDemoPayload = null;
  demoQuotaWarned = false;
}

function persistDemoState(state: DemoSeedPayload, onQuotaExceeded?: () => void) {
  pendingDemoPayload = state;
  if (!demoPagehideHookAttached && typeof window !== 'undefined') {
    demoPagehideHookAttached = true;
    window.addEventListener('pagehide', () => flushPendingDemoState());
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'hidden') {
          flushPendingDemoState();
        }
      });
    }
  }
  if (demoPersistTimer !== null) {
    clearTimeout(demoPersistTimer);
  }
  demoPersistTimer = setTimeout(() => {
    demoPersistTimer = null;
    flushPendingDemoState(onQuotaExceeded);
  }, 400);
}

function shallowStringArrayEqual(a?: readonly string[], b?: readonly string[]): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function shallowStringRecordEqual(
  a?: Readonly<Record<string, string>>,
  b?: Readonly<Record<string, string>>
): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  const keysA = Object.keys(a);
  const keysB = Object.keys(b);
  if (keysA.length !== keysB.length) return false;
  for (let i = 0; i < keysA.length; i++) {
    const k = keysA[i];
    if (!Object.prototype.hasOwnProperty.call(b, k) || a[k] !== b[k]) return false;
  }
  return true;
}

function shallowEqualFlatObject(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false;
  const recA = a as Record<string, unknown>;
  const recB = b as Record<string, unknown>;
  const keysA = Object.keys(recA);
  const keysB = Object.keys(recB);
  if (keysA.length !== keysB.length) return false;
  for (let i = 0; i < keysA.length; i++) {
    const k = keysA[i];
    if (!Object.prototype.hasOwnProperty.call(recB, k) || recA[k] !== recB[k]) return false;
  }
  return true;
}

function stabilizeFlatArray<T extends object>(prev: T[], next: T[]): T[] {
  if (prev === next) return prev;
  if (prev.length !== next.length) return next;
  for (let i = 0; i < prev.length; i++) {
    if (!shallowEqualFlatObject(prev[i], next[i])) return next;
  }
  return prev;
}

function stabilizeMatchHistory(
  prev: MatchHistoryEntry[] | undefined,
  next: MatchHistoryEntry[] | undefined
): MatchHistoryEntry[] | undefined {
  if (prev === next) return prev;
  if (!prev || !next || prev.length !== next.length) return next;
  for (let i = 0; i < prev.length; i++) {
    const a = prev[i];
    const b = next[i];
    if (
      a.id !== b.id ||
      a.date !== b.date ||
      a.format !== b.format ||
      a.winnerName !== b.winnerName ||
      a.winnerDeckId !== b.winnerDeckId ||
      a.winnerDeckName !== b.winnerDeckName ||
      a.turns !== b.turns ||
      a.durationSeconds !== b.durationSeconds ||
      a.notes !== b.notes ||
      a.players.length !== b.players.length
    ) {
      return next;
    }
    for (let j = 0; j < a.players.length; j++) {
      if (!shallowEqualFlatObject(a.players[j], b.players[j])) return next;
    }
  }
  return prev;
}

/**
 * Preserves stable references for unchanged nested objects/arrays inside `UserProfileMeta` so a
 * `valueHistory` or `updatedAt` snapshot tick does NOT trigger re-renders across subscribers of
 * `s.meta.priceSettings`, `s.meta.albums`, `s.meta.wishlists`, `s.meta.deckFolders`, or `s.meta.matchHistory`.
 */
function stabilizeProfileMetaRefs(prev: UserProfileMeta, next: UserProfileMeta): UserProfileMeta {
  const priceSettings = shallowEqualFlatObject(prev.priceSettings, next.priceSettings)
    ? prev.priceSettings
    : next.priceSettings;
  const albums = stabilizeFlatArray(prev.albums, next.albums);
  const wishlists = stabilizeFlatArray(prev.wishlists, next.wishlists);
  const deckFolders = stabilizeFlatArray(prev.deckFolders, next.deckFolders);
  const valueHistory = stabilizeFlatArray(prev.valueHistory, next.valueHistory);
  const matchHistory = stabilizeMatchHistory(prev.matchHistory, next.matchHistory);

  if (
    prev.displayName === next.displayName &&
    prev.nicknameConfirmed === next.nicknameConfirmed &&
    prev.email === next.email &&
    prev.albums === albums &&
    prev.wishlists === wishlists &&
    prev.deckFolders === deckFolders &&
    prev.valueHistory === valueHistory &&
    prev.matchHistory === matchHistory &&
    prev.priceSettings === priceSettings &&
    prev.telemetryConsent === next.telemetryConsent &&
    prev.telemetryConsentUpdatedAt === next.telemetryConsentUpdatedAt &&
    prev.migratedFromV1 === next.migratedFromV1 &&
    prev.updatedAt === next.updatedAt
  ) {
    return prev;
  }

  return {
    ...next,
    albums,
    wishlists,
    deckFolders,
    valueHistory,
    matchHistory,
    priceSettings,
  };
}

function mergeDistinctNotes(existingNotes?: string, incomingNotes?: string): string | undefined {
  const a = existingNotes?.trim() || '';
  const b = incomingNotes?.trim() || '';
  if (!a) return b ? b.slice(0, 2000) : existingNotes;
  if (!b || a === b) return existingNotes;
  return `${a} | ${b}`.slice(0, 2000);
}

/** 7-field deduplication key matching v1 exactly */
function getCardDedupKey(c: Pick<CardRecord, 'name' | 'setCode' | 'collectorNumber' | 'foil' | 'condition' | 'language' | 'albumId'>): string {
  return [
    normalizeCardName(c.name),
    (c.setCode || '').toUpperCase(),
    (c.collectorNumber || '').trim().toLowerCase(),
    c.foil ? '1' : '0',
    c.condition || 'NM',
    (c.language || 'IT').toUpperCase(),
    c.albumId || 'album_main',
  ].join('|');
}

export interface VaultStreamSyncInfo {
  received: boolean;
  fromCache: boolean;
  hasPendingWrites: boolean;
  errored?: boolean;
}

export type VaultSyncStatus =
  | 'idle'
  | 'syncing'
  | 'synced'
  | 'pending'
  | 'offline'
  | 'error'
  | 'demo';

export function deriveVaultSyncState(
  streams: Record<'meta' | 'cards' | 'wishlist' | 'decks', VaultStreamSyncInfo>
): {
  syncStatus: 'syncing' | 'synced' | 'pending' | 'offline' | 'error';
  syncFromCache: boolean;
  syncHasPendingWrites: boolean;
} {
  const list = Object.values(streams);
  const receivedList = list.filter((s) => s.received);
  const syncHasPendingWrites = receivedList.some((s) => s.hasPendingWrites);
  const syncFromCache = receivedList.some((s) => s.fromCache);
  if (list.some((s) => s.errored)) {
    return { syncStatus: 'error', syncFromCache, syncHasPendingWrites };
  }
  if (receivedList.length === 0) {
    return { syncStatus: 'syncing', syncFromCache: false, syncHasPendingWrites: false };
  }
  if (syncHasPendingWrites) {
    return { syncStatus: 'pending', syncFromCache, syncHasPendingWrites: true };
  }
  if (syncFromCache) {
    return { syncStatus: 'offline', syncFromCache: true, syncHasPendingWrites: false };
  }
  const allReceived = list.every((s) => s.received);
  return {
    syncStatus: allReceived ? 'synced' : 'syncing',
    syncFromCache: false,
    syncHasPendingWrites: false,
  };
}

export interface VaultState {
  authReady: boolean;
  authRefreshNonce: number;
  emailVerified: boolean;
  metaHydrated: boolean;
  user: User | null;
  authRedirectError: string | null;
  isDemo: boolean;
  syncStatus: VaultSyncStatus;
  syncFromCache: boolean;
  syncHasPendingWrites: boolean;
  lastServerSyncAt: number | null;
  manualSyncRunning: boolean;
  syncError: string | null;

  // Global price sync state
  priceSyncRunning: boolean;
  priceSyncProgress: string;

  meta: UserProfileMeta;
  collection: CardRecord[];
  wishlist: WishlistRecord[];
  decks: DeckRecord[];
  toasts: ToastItem[];

  _unsubscribeVault: (() => void) | null;

  // Auth & lifecycle
  setAuthUser: (user: User | null) => void;
  detachVaultListeners: () => void;
  detachForCrossTabAccountDeletion: (uid?: string) => void;
  setAuthRedirectError: (msg: string | null) => void;
  forceCloudSync: (options?: { silent?: boolean; resetConnection?: boolean }) => Promise<boolean>;
  enterDemoMode: () => void;
  exitDemoMode: () => void;

  // Toasts
  addToast: (message: string, type?: ToastItem['type']) => void;
  removeToast: (id: string) => void;

  // Global Price Sync
  runGlobalPriceSync: (silent?: boolean) => Promise<void>;
  updatePriceSettings: (patch: Partial<PriceSettings>) => Promise<void>;

  // Collection CRUD
  addCard: (card: Omit<CardRecord, 'id' | 'addedAt'> & { id?: string }) => Promise<void>;
  addCardsBulk: (
    cards: CardRecord[],
    onProgress?: (done: number, total: number) => void
  ) => Promise<void>;
  updateCard: (card: CardRecord) => Promise<void>;
  deleteCards: (cardIds: string[]) => Promise<void>;
  moveCardsToAlbum: (cardIds: string[], albumId: string) => Promise<void>;
  addCardsToWishlistBulk: (cardIds: string[], wishlistId?: string) => Promise<number>;
  mergeDuplicateGroups: (groups: CardRecord[][]) => Promise<number>;
  applyTradeToCollection: (
    given: Array<{ cardId: string; qty: number }>,
    received: Array<Omit<CardRecord, 'id' | 'addedAt'>>
  ) => Promise<void>;

  // Albums / Wishlists / Folders / Meta / Privacy
  saveMeta: (patch: Partial<UserProfileMeta>, options?: { silent?: boolean }) => Promise<void>;
  setNickname: (nickname: string) => Promise<void>;
  setTelemetryConsent: (enabled: boolean) => Promise<void>;
  deleteUserAccount: (password?: string) => Promise<void>;
  addAlbum: (album: Omit<Album, 'id'>) => Promise<Album>;
  updateAlbum: (album: Album) => Promise<void>;
  clearAlbumCards: (albumId: string) => Promise<void>;
  deleteAlbum: (albumId: string) => Promise<void>;
  addWishlistMeta: (wl: Omit<WishlistMeta, 'id'>) => Promise<WishlistMeta>;
  updateWishlistMeta: (wl: WishlistMeta) => Promise<void>;
  deleteWishlistMeta: (wishlistId: string) => Promise<void>;
  addDeckFolder: (folder: Omit<DeckFolder, 'id'>, assignDeckIds?: string[]) => Promise<DeckFolder>;
  updateDeckFolder: (folder: DeckFolder, assignDeckIds?: string[]) => Promise<void>;
  deleteDeckFolder: (folderId: string) => Promise<void>;
  recordValueSnapshot: () => Promise<void>;
  recordMatchHistory: (entry: Omit<MatchHistoryEntry, 'id'>) => Promise<void>;
  deleteMatchHistory: (matchId: string) => Promise<void>;

  // Wishlist CRUD
  addWishlistItem: (item: Omit<WishlistRecord, 'id' | 'addedAt'>) => Promise<void>;
  addWishlistBulk: (
    items: WishlistRecord[],
    onProgress?: (done: number, total: number) => void
  ) => Promise<void>;
  updateWishlistItem: (item: WishlistRecord) => Promise<void>;
  deleteWishlistItem: (itemId: string) => Promise<void>;
  deleteWishlistBatch: (itemIds: string[]) => Promise<void>;
  clearWishlist: (wishlistId?: string) => Promise<number>;
  moveWishlistToCollection: (itemId: string, albumId?: string) => Promise<void>;
  moveWishlistItemsToCollectionBulk: (
    itemIds: string[],
    albumId?: string,
    options?: { removeFromWishlist?: boolean }
  ) => Promise<number>;
  moveCollectionCardToWishlist: (cardId: string, wishlistId?: string) => Promise<void>;

  // Decks CRUD
  createDeck: (deck: Omit<DeckRecord, 'id' | 'createdAt' | 'updatedAt'>) => Promise<DeckRecord>;
  saveDeck: (deck: DeckRecord) => Promise<void>;
  duplicateDeck: (deckId: string) => Promise<DeckRecord | null>;
  deleteDeck: (deckId: string) => Promise<void>;
  addCardToDeck: (deckId: string, card: Omit<DeckCard, 'id'>, zone?: DeckZone) => Promise<void>;
  saveDeckVersion: (deckId: string, label?: string, note?: string) => Promise<void>;
  restoreDeckVersion: (deckId: string, versionId: string) => Promise<void>;
  deleteDeckVersion: (deckId: string, versionId: string) => Promise<void>;
  publishDeck: (deckId: string) => Promise<string | null>;
  unpublishDeck: (deckId: string) => Promise<void>;
  toggleDeckFriendsShare: (deckId: string, enabled?: boolean) => Promise<boolean>;
  assembleDeckToAlbum: (options: {
    deckId: string;
    targetAlbumId?: string | null;
    newAlbum?: {
      name: string;
      description?: string;
      color?: string;
      icon?: string;
      parentId?: string;
    };
    includeSideboard?: boolean;
    addMissingToWishlist?: boolean;
    targetWishlistId?: string;
  }) => Promise<{
    albumId: string;
    albumName: string;
    movedCopies: number;
    alreadyInTargetCopies: number;
    missingCopies: number;
    wishlistAddedCount: number;
    wishlistSkippedCount: number;
  }>;
  disassembleDeckAlbum: (options: {
    deckId?: string;
    sourceAlbumId: string;
    destinationAlbumId?: string | null;
    createDefaultUnsortedAlbum?: boolean;
    deleteEmptyDeckAlbum?: boolean;
  }) => Promise<{
    movedCopies: number;
    movedRecords: number;
    destinationAlbumId: string;
    destinationAlbumName: string;
    deletedSourceAlbum: boolean;
  }>;

  // Backup / Restore / Reset
  restoreJsonBackup: (
    rawJson: Record<string, unknown>,
    onProgress?: (pct: number, label: string) => void
  ) => Promise<{ cards: number; wishlist: number; decks: number }>;
  clearAllCollection: () => Promise<void>;
  loadDemoDataIntoVault: () => Promise<void>;
}

function rollbackByIds<T extends { id: string }>(
  current: T[],
  affectedIds: Set<string>,
  previousSnapshot: T[]
): T[] {
  const prevById = new Map(previousSnapshot.map((item) => [item.id, item]));
  const result: T[] = [];
  const seen = new Set<string>();
  for (const item of current) {
    if (affectedIds.has(item.id)) {
      const orig = prevById.get(item.id);
      if (orig) {
        result.push(orig);
        seen.add(orig.id);
      }
    } else {
      result.push(item);
      seen.add(item.id);
    }
  }
  for (const id of affectedIds) {
    if (!seen.has(id)) {
      const orig = prevById.get(id);
      if (orig) result.push(orig);
    }
  }
  return result;
}

export const SYNC_RUBBER_BAND_GRACE_MS = 2500;

/**
 * Pure anti-rubber-banding predicate: returns true when an incoming Firestore `onSnapshot`
 * should be deferred instead of immediately overwriting optimistic Zustand state.
 * Never defers the initial hydration snapshot (`isStreamHydrated === false`) when no write
 * is in flight in this tab, so reloading with pending IndexedDB writes never leaves the UI empty.
 */
export function shouldDeferRemoteSnapshot(
  inFlightWrites: number,
  hasPendingWrites: boolean,
  nowMs: number,
  graceUntilMs: number,
  isStreamHydrated = true
): boolean {
  if (!isStreamHydrated && inFlightWrites === 0) {
    return false;
  }
  return inFlightWrites > 0 || hasPendingWrites || nowMs < graceUntilMs;
}

/**
 * Pure helper deciding whether a server-fetched stream can safely hydrate local Zustand state
 * during a partial recovery (when `waitForPendingWrites` timed out on another/stalled stream):
 * hydrates whenever the stream has no pending local writes, was never hydrated yet, or is
 * locally empty while Cloud has data — while preserving non-empty streams with pending local edits.
 */
export function shouldRecoverStreamFromServer(
  streamHasPendingWrites: boolean,
  isStreamHydrated: boolean,
  localCount: number,
  serverCount: number
): boolean {
  if (!streamHasPendingWrites) return true;
  if (!isStreamHydrated) return true;
  return localCount === 0 && serverCount > 0;
}

export const useVaultStore = create<VaultState>((set, get) => {
  type VaultStreamKey = 'meta' | 'cards' | 'wishlist' | 'decks';
  const inFlightMoveIds = new Set<string>();
  const inFlightAssembleDeckIds = new Set<string>();
  const inFlightDisassembleAlbumIds = new Set<string>();
  const deckSaveLogTimestamps = new Map<string, number>();
  const deckSaveRevisions = new Map<string, number>();
  const entityMutationRevisions = new Map<string, number>();
  const toastTimers = new Map<string, ReturnType<typeof setTimeout>>();
  const inFlightStreamWrites: Record<VaultStreamKey, number> = {
    meta: 0,
    cards: 0,
    wishlist: 0,
    decks: 0,
  };
  const streamGraceUntil: Record<VaultStreamKey, number> = {
    meta: 0,
    cards: 0,
    wishlist: 0,
    decks: 0,
  };
  const streamGraceTimers: Record<VaultStreamKey, ReturnType<typeof setTimeout> | null> = {
    meta: null,
    cards: null,
    wishlist: null,
    decks: null,
  };
  const deferredSnapshots: {
    meta: { data: UserProfileMeta; info?: VaultSnapshotMeta; sessionId: number } | null;
    cards: { data: CardRecord[]; info?: VaultSnapshotMeta; sessionId: number } | null;
    wishlist: { data: WishlistRecord[]; info?: VaultSnapshotMeta; sessionId: number } | null;
    decks: { data: DeckRecord[]; info?: VaultSnapshotMeta; sessionId: number } | null;
  } = {
    meta: null,
    cards: null,
    wishlist: null,
    decks: null,
  };
  const priorDeferredSnapshots: typeof deferredSnapshots = {
    meta: null,
    cards: null,
    wishlist: null,
    decks: null,
  };
  let activeVaultSessionId = 0;
  let activeCriticalOpsCount = 0;
  let listenersPausedForRestore = false;
  let listenerAttachPendingSessionId: number | null = null;
  let restoreRunning = false;
  let localMutationEpoch = 0;
  let snapshotTimer: ReturnType<typeof setTimeout> | null = null;
  let snapshotSessionAtSchedule = -1;
  let snapshotVisibilityHookAttached = false;
  let streamSyncState: Record<'meta' | 'cards' | 'wishlist' | 'decks', VaultStreamSyncInfo> = {
    meta: { received: false, fromCache: false, hasPendingWrites: false, errored: false },
    cards: { received: false, fromCache: false, hasPendingWrites: false, errored: false },
    wishlist: { received: false, fromCache: false, hasPendingWrites: false, errored: false },
    decks: { received: false, fromCache: false, hasPendingWrites: false, errored: false },
  };
  let streamHydrated: Record<VaultStreamKey, boolean> = {
    meta: false,
    cards: false,
    wishlist: false,
    decks: false,
  };

  const bumpMutationEpoch = () => {
    localMutationEpoch++;
  };

  const bumpEntityRevisions = (keys: Iterable<string>): Map<string, number> => {
    const revs = new Map<string, number>();
    for (const k of keys) {
      const next = (entityMutationRevisions.get(k) || 0) + 1;
      entityMutationRevisions.set(k, next);
      revs.set(k, next);
    }
    return revs;
  };

  const filterUnchangedRevisionIds = (prefix: string, revs: Map<string, number>): Set<string> => {
    const safeIds = new Set<string>();
    for (const [key, rev] of revs) {
      if (entityMutationRevisions.get(key) === rev) {
        safeIds.add(key.slice(prefix.length));
      }
    }
    return safeIds;
  };

  const clearToastTimer = (id: string) => {
    const timer = toastTimers.get(id);
    if (timer !== undefined) {
      clearTimeout(timer);
      toastTimers.delete(id);
    }
  };

  const clearAllToastTimers = () => {
    for (const timer of toastTimers.values()) {
      clearTimeout(timer);
    }
    toastTimers.clear();
  };

  const cancelPendingSnapshotTimer = () => {
    if (snapshotTimer !== null) {
      clearTimeout(snapshotTimer);
      snapshotTimer = null;
    }
  };

  const resetStreamSyncState = () => {
    streamSyncState = {
      meta: { received: false, fromCache: false, hasPendingWrites: false, errored: false },
      cards: { received: false, fromCache: false, hasPendingWrites: false, errored: false },
      wishlist: { received: false, fromCache: false, hasPendingWrites: false, errored: false },
      decks: { received: false, fromCache: false, hasPendingWrites: false, errored: false },
    };
    streamHydrated = {
      meta: false,
      cards: false,
      wishlist: false,
      decks: false,
    };
  };

  const applyStreamMetadata = (
    key: 'meta' | 'cards' | 'wishlist' | 'decks',
    info?: VaultSnapshotMeta
  ) => {
    streamSyncState[key] = {
      received: true,
      fromCache: Boolean(info?.fromCache),
      hasPendingWrites: Boolean(info?.hasPendingWrites),
      errored: false,
    };
    const derived = deriveVaultSyncState(streamSyncState);
    return {
      ...derived,
      ...(derived.syncStatus === 'synced' ? { lastServerSyncAt: Date.now() } : {}),
      // Never mask an active error on another stream when a healthy stream emits
      ...(derived.syncStatus === 'error' ? {} : { syncError: null }),
    };
  };

  const flushDeferredSnapshot = (stream: VaultStreamKey) => {
    const timer = streamGraceTimers[stream];
    if (timer !== null) {
      clearTimeout(timer);
      streamGraceTimers[stream] = null;
    }
    const now = Date.now();
    if (inFlightStreamWrites[stream] > 0) return;
    if (now < streamGraceUntil[stream]) {
      const waitMs = Math.max(50, streamGraceUntil[stream] - now + 40);
      streamGraceTimers[stream] = setTimeout(() => flushDeferredSnapshot(stream), waitMs);
      return;
    }
    const pending = deferredSnapshots[stream];
    deferredSnapshots[stream] = null;
    if (!pending || pending.sessionId !== activeVaultSessionId) return;
    if (stream === 'cards') {
      streamHydrated.cards = true;
      set({
        collection: pending.data as CardRecord[],
        ...applyStreamMetadata('cards', pending.info),
      });
    } else if (stream === 'wishlist') {
      streamHydrated.wishlist = true;
      set({
        wishlist: pending.data as WishlistRecord[],
        ...applyStreamMetadata('wishlist', pending.info),
      });
    } else if (stream === 'decks') {
      streamHydrated.decks = true;
      set({
        decks: pending.data as DeckRecord[],
        ...applyStreamMetadata('decks', pending.info),
      });
    } else if (stream === 'meta') {
      const syncPatch = applyStreamMetadata('meta', pending.info);
      const confirmedMeta =
        pending.info === undefined || pending.info.exists !== false || !pending.info.fromCache;
      if (confirmedMeta) streamHydrated.meta = true;
      set((st) => ({
        meta: stabilizeProfileMetaRefs(st.meta, pending.data as UserProfileMeta),
        metaHydrated: confirmedMeta ? true : st.metaHydrated,
        ...syncPatch,
      }));
    }
  };

  const scheduleDeferredFlush = (stream: VaultStreamKey) => {
    if (streamGraceTimers[stream] !== null) {
      clearTimeout(streamGraceTimers[stream]!);
    }
    const waitMs = Math.max(80, streamGraceUntil[stream] - Date.now() + 40);
    streamGraceTimers[stream] = setTimeout(() => flushDeferredSnapshot(stream), waitMs);
  };

  const beginStreamWrite = (stream: VaultStreamKey) => {
    if (inFlightStreamWrites[stream] === 0 && deferredSnapshots[stream] !== null) {
      priorDeferredSnapshots[stream] = deferredSnapshots[stream] as never;
    }
    inFlightStreamWrites[stream] += 1;
    streamGraceUntil[stream] = Date.now() + SYNC_RUBBER_BAND_GRACE_MS;
    deferredSnapshots[stream] = null;
  };

  const endStreamWrite = (stream: VaultStreamKey, sessionId?: number, extendGrace = true) => {
    if (sessionId !== undefined && sessionId !== activeVaultSessionId) return;
    if (inFlightStreamWrites[stream] <= 0) return;
    inFlightStreamWrites[stream] -= 1;
    if (extendGrace) {
      streamGraceUntil[stream] = Math.max(
        streamGraceUntil[stream],
        Date.now() + SYNC_RUBBER_BAND_GRACE_MS
      );
      if (inFlightStreamWrites[stream] === 0) {
        priorDeferredSnapshots[stream] = null;
      }
    } else if (inFlightStreamWrites[stream] === 0) {
      // Failed write: do not drop a remote snapshot deferred just before this failed mutation
      if (deferredSnapshots[stream] === null && priorDeferredSnapshots[stream] !== null) {
        deferredSnapshots[stream] = priorDeferredSnapshots[stream] as never;
      }
      priorDeferredSnapshots[stream] = null;
      streamGraceUntil[stream] = 0;
    }
    if (inFlightStreamWrites[stream] === 0 && deferredSnapshots[stream] !== null) {
      scheduleDeferredFlush(stream);
    }
  };

  const clearAllSyncGuards = () => {
    for (const k of ['meta', 'cards', 'wishlist', 'decks'] as const) {
      inFlightStreamWrites[k] = 0;
      streamGraceUntil[k] = 0;
      deferredSnapshots[k] = null;
      priorDeferredSnapshots[k] = null;
      if (streamGraceTimers[k] !== null) {
        clearTimeout(streamGraceTimers[k]!);
        streamGraceTimers[k] = null;
      }
    }
  };

  const attachVaultListeners = (
    uid: string,
    fallbackName: string,
    fallbackEmail: string,
    sessionId: number
  ) => {
    const prev = get()._unsubscribeVault;
    if (prev) prev();
    const unsub = subscribeUserVault(uid, fallbackName, fallbackEmail, {
      onMeta: (meta, info) => {
        if (activeVaultSessionId !== sessionId) return;
        const syncPatch = applyStreamMetadata('meta', info);
        // Only mark metaHydrated when doc exists or server confirmed non-existence (never from empty offline cache)
        const confirmedMeta = info === undefined || info.exists !== false || !info.fromCache;
        if (
          shouldDeferRemoteSnapshot(
            inFlightStreamWrites.meta,
            Boolean(info?.hasPendingWrites),
            Date.now(),
            streamGraceUntil.meta,
            streamHydrated.meta
          )
        ) {
          if (!info?.hasPendingWrites) {
            deferredSnapshots.meta = { data: meta, info, sessionId };
            if (inFlightStreamWrites.meta === 0) scheduleDeferredFlush('meta');
          }
          set((st) => ({
            metaHydrated: confirmedMeta ? true : st.metaHydrated,
            ...syncPatch,
          }));
          return;
        }
        if (confirmedMeta) streamHydrated.meta = true;
        set((st) => ({
          meta: stabilizeProfileMetaRefs(st.meta, meta),
          metaHydrated: confirmedMeta ? true : st.metaHydrated,
          ...syncPatch,
        }));
      },
      onCards: (collection, info) => {
        if (activeVaultSessionId !== sessionId) return;
        const syncPatch = applyStreamMetadata('cards', info);
        if (
          shouldDeferRemoteSnapshot(
            inFlightStreamWrites.cards,
            Boolean(info?.hasPendingWrites),
            Date.now(),
            streamGraceUntil.cards,
            streamHydrated.cards
          )
        ) {
          if (!info?.hasPendingWrites) {
            deferredSnapshots.cards = { data: collection, info, sessionId };
            if (inFlightStreamWrites.cards === 0) scheduleDeferredFlush('cards');
          }
          set(syncPatch);
          return;
        }
        streamHydrated.cards = true;
        set({
          collection,
          ...syncPatch,
        });
      },
      onWishlist: (wishlist, info) => {
        if (activeVaultSessionId !== sessionId) return;
        const syncPatch = applyStreamMetadata('wishlist', info);
        if (
          shouldDeferRemoteSnapshot(
            inFlightStreamWrites.wishlist,
            Boolean(info?.hasPendingWrites),
            Date.now(),
            streamGraceUntil.wishlist,
            streamHydrated.wishlist
          )
        ) {
          if (!info?.hasPendingWrites) {
            deferredSnapshots.wishlist = { data: wishlist, info, sessionId };
            if (inFlightStreamWrites.wishlist === 0) scheduleDeferredFlush('wishlist');
          }
          set(syncPatch);
          return;
        }
        streamHydrated.wishlist = true;
        set({
          wishlist,
          ...syncPatch,
        });
      },
      onDecks: (decks, info) => {
        if (activeVaultSessionId !== sessionId) return;
        const syncPatch = applyStreamMetadata('decks', info);
        if (
          shouldDeferRemoteSnapshot(
            inFlightStreamWrites.decks,
            Boolean(info?.hasPendingWrites),
            Date.now(),
            streamGraceUntil.decks,
            streamHydrated.decks
          )
        ) {
          if (!info?.hasPendingWrites) {
            deferredSnapshots.decks = { data: decks, info, sessionId };
            if (inFlightStreamWrites.decks === 0) scheduleDeferredFlush('decks');
          }
          set(syncPatch);
          return;
        }
        streamHydrated.decks = true;
        set({
          decks,
          ...syncPatch,
        });
      },
      onStreamMeta: (stream, info) => {
        if (activeVaultSessionId !== sessionId) return;
        set(applyStreamMetadata(stream, info));
      },
      onError: (err, stream) => {
        if (activeVaultSessionId !== sessionId) return;
        console.error('[ArcaneVault Firestore Sync Error]', err);
        if (stream) {
          streamSyncState[stream] = { ...streamSyncState[stream], errored: true };
        } else {
          streamSyncState.meta.errored = true;
        }
        set({
          syncStatus: 'error',
          syncError: translateFirestoreSyncError(err),
        });
      },
    });
    set({ _unsubscribeVault: unsub });
  };

  const cleanupClientSessionCaches = () => {
    cancelPendingSnapshotTimer();
    clearAllToastTimers();
    clearAllSyncGuards();
    clearAllClientSessionStorage();
    resetTabSession();
    setTelemetryConsentRuntime(false);
    deckSaveLogTimestamps.clear();
    deckSaveRevisions.clear();
    entityMutationRevisions.clear();
  };

  const trackActivity = (
    category: ActivityCategory,
    action: string,
    summary: string,
    detail?: string
  ) => {
    const s = get();
    if (!s.user || !s.user.emailVerified || s.isDemo || !s.metaHydrated || s.meta.telemetryConsent !== true) return;
    const displayName =
      s.meta.displayName ||
      s.user.displayName ||
      s.user.email?.split('@')[0] ||
      'Collezionista';
    void logUserActivity({
      uid: s.user.uid,
      email: s.user.email || '',
      displayName,
      category,
      action,
      summary,
      detail,
    });
  };

  const syncDemoIfNeeded = () => {
    const s = get();
    if (s.isDemo) {
      persistDemoState(
        {
          meta: s.meta,
          collection: s.collection,
          wishlist: s.wishlist,
          decks: s.decks,
        },
        () => {
          get().addToast(
            'Spazio locale del browser esaurito in Modalità Demo: esporta un backup JSON per non perdere modifiche.',
            'warning'
          );
        }
      );
    }
  };

  const bumpTodaySnapshot = async () => {
    const s = get();
    // Never write a snapshot before remote meta & cards have hydrated (prevents wiping profile or recording 0€ history!)
    if (s.user && (!s.metaHydrated || !streamHydrated.cards)) return;
    const today = new Date().toISOString().slice(0, 10);
    const totalValue = Number(
      s.collection.reduce((sum, c) => sum + (c.priceEur || 0) * (c.qty || 1), 0).toFixed(2)
    );
    const totalCards = s.collection.reduce((sum, c) => sum + (c.qty || 1), 0);
    const prev = s.meta.valueHistory.find((p) => p.date === today);
    if (prev && prev.totalValue === totalValue && prev.totalCards === totalCards) return;
    const filtered = s.meta.valueHistory.filter((p) => p.date !== today);
    const nextHistory = [...filtered, { date: today, totalValue, totalCards }].slice(-365);
    try {
      await s.saveMeta({ valueHistory: nextHistory }, { silent: true });
    } catch {
      // Non-fatal: snapshot history failure must never fail a completed card mutation
    }
  };

  const flushScheduledTodaySnapshot = () => {
    if (snapshotTimer === null) return;
    clearTimeout(snapshotTimer);
    snapshotTimer = null;
    if (activeVaultSessionId !== snapshotSessionAtSchedule) return;
    void bumpTodaySnapshot();
  };

  const scheduleTodaySnapshot = () => {
    snapshotSessionAtSchedule = activeVaultSessionId;
    cancelPendingSnapshotTimer();
    if (!snapshotVisibilityHookAttached && typeof document !== 'undefined') {
      snapshotVisibilityHookAttached = true;
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'hidden') {
          flushScheduledTodaySnapshot();
        }
      });
    }
    snapshotTimer = setTimeout(() => {
      snapshotTimer = null;
      if (activeVaultSessionId !== snapshotSessionAtSchedule) return;
      void bumpTodaySnapshot();
    }, 1500);
  };

  return {
    authReady: false,
    authRefreshNonce: 0,
    emailVerified: false,
    metaHydrated: false,
    user: null,
    authRedirectError: null,
    isDemo: false,
    syncStatus: 'idle',
    syncFromCache: false,
    syncHasPendingWrites: false,
    lastServerSyncAt: null,
    manualSyncRunning: false,
    syncError: null,
    priceSyncRunning: false,
    priceSyncProgress: '',
    meta: DEFAULT_PROFILE_META(),
    collection: [],
    wishlist: [],
    decks: [],
    toasts: [],
    _unsubscribeVault: null,

    addToast: (message, type = 'info') => {
      const id = generateId('toast');
      set((s) => {
        if (s.toasts.length >= 5) {
          for (const evicted of s.toasts.slice(0, s.toasts.length - 4)) {
            clearToastTimer(evicted.id);
          }
        }
        return { toasts: [...s.toasts.slice(-4), { id, message, type }] };
      });
      const timer = setTimeout(() => {
        toastTimers.delete(id);
        set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) }));
      }, 4200);
      toastTimers.set(id, timer);
    },

    removeToast: (id) => {
      clearToastTimer(id);
      set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) }));
    },

    setAuthRedirectError: (msg) => set({ authRedirectError: msg }),

    detachVaultListeners: () => {
      listenerAttachPendingSessionId = null;
      const prevUnsub = get()._unsubscribeVault;
      if (prevUnsub) prevUnsub();
      if (get()._unsubscribeVault !== null) {
        set({ _unsubscribeVault: null });
      }
    },

    detachForCrossTabAccountDeletion: (uid) => {
      const cur = get();
      // Guard unauthenticated tabs (e.g. viewing /share/:shareId) and different-account/demo tabs from terminating db
      if (uid && cur.user?.uid !== uid) return;
      listenerAttachPendingSessionId = null;
      const prevUnsub = cur._unsubscribeVault;
      if (prevUnsub) prevUnsub();
      const resetSession = ++activeVaultSessionId;
      clearAllSyncGuards();
      resetStreamSyncState();
      cleanupClientSessionCaches();
      getLoadedFriendsStore()?.getState().stopListening();
      void import('./useArenaStore')
        .then((m) => {
          if (activeVaultSessionId === resetSession) m.useArenaStore.getState().reset();
        })
        .catch(() => {});
      void terminateFirestoreForCrossTabCleanup();
      set({
        authReady: true,
        emailVerified: false,
        metaHydrated: false,
        user: null,
        isDemo: false,
        syncStatus: 'idle',
        syncFromCache: false,
        syncHasPendingWrites: false,
        lastServerSyncAt: null,
        manualSyncRunning: false,
        priceSyncRunning: false,
        priceSyncProgress: '',
        syncError: null,
        meta: DEFAULT_PROFILE_META(),
        collection: [],
        wishlist: [],
        decks: [],
        toasts: [],
        _unsubscribeVault: null,
      });
    },

    setAuthUser: (user) => {
      const prevState = get();
      const prevUid = prevState.user?.uid ?? null;

      // Same authenticated UID refreshed in place (e.g. after email verification reload or while restore/attach is pending):
      // update user + bump authRefreshNonce WITHOUT tearing down & re-reading all 4 Firestore collections!
      if (
        user &&
        prevUid === user.uid &&
        !prevState.isDemo &&
        (prevState._unsubscribeVault !== null ||
          listenersPausedForRestore ||
          listenerAttachPendingSessionId === activeVaultSessionId)
      ) {
        set((st) => ({
          authReady: true,
          user,
          emailVerified: Boolean(user.emailVerified),
          authRefreshNonce: st.authRefreshNonce + 1,
        }));
        return;
      }

      const prevUnsub = prevState._unsubscribeVault;
      if (prevUnsub) prevUnsub();
      listenerAttachPendingSessionId = null;
      const sessionId = ++activeVaultSessionId;
      resetStreamSyncState();

      if (!user) {
        if (get().isDemo) {
          set({ authReady: true, user: null, emailVerified: false, _unsubscribeVault: null, priceSyncRunning: false, priceSyncProgress: '' });
          return;
        }
        cleanupClientSessionCaches();
        getLoadedFriendsStore()?.getState().reset();
        void import('./useArenaStore')
          .then((m) => {
            if (activeVaultSessionId === sessionId) m.useArenaStore.getState().reset();
          })
          .catch(() => {});
        if (prevUid) {
          void clearFirestoreLocalCacheBestEffort();
        }
        set((st) => ({
          authReady: true,
          authRefreshNonce: st.authRefreshNonce + 1,
          emailVerified: false,
          metaHydrated: false,
          user: null,
          syncStatus: 'idle',
          syncFromCache: false,
          syncHasPendingWrites: false,
          lastServerSyncAt: null,
          manualSyncRunning: false,
          priceSyncRunning: false,
          priceSyncProgress: '',
          syncError: null,
          meta: DEFAULT_PROFILE_META(),
          collection: [],
          wishlist: [],
          decks: [],
          toasts: [],
          _unsubscribeVault: null,
        }));
        return;
      }

      const switchingAccount = prevState.isDemo || (prevUid !== null && prevUid !== user.uid);
      const needsCacheScrub = prevUid !== null && prevUid !== user.uid;
      if (prevState.isDemo) {
        resetDemoPersistenceOnExit();
      }
      if (switchingAccount) {
        cleanupClientSessionCaches();
        getLoadedFriendsStore()?.getState().reset();
        void import('./useArenaStore')
          .then((m) => {
            if (activeVaultSessionId === sessionId) m.useArenaStore.getState().reset();
          })
          .catch(() => {});
      }
      const fallbackName = user.displayName || user.email?.split('@')[0] || 'Collezionista';
      const fallbackEmail = user.email || '';

      set((st) => ({
        authReady: true,
        authRefreshNonce: st.authRefreshNonce + 1,
        emailVerified: Boolean(user.emailVerified),
        metaHydrated: false,
        user,
        isDemo: false,
        priceSyncRunning: false,
        priceSyncProgress: '',
        syncStatus: 'syncing',
        syncFromCache: false,
        syncHasPendingWrites: false,
        ...(switchingAccount ? { lastServerSyncAt: null } : {}),
        manualSyncRunning: false,
        syncError: null,
        _unsubscribeVault: null,
        ...(switchingAccount
          ? {
              meta: DEFAULT_PROFILE_META(fallbackName, fallbackEmail),
              collection: [],
              wishlist: [],
              decks: [],
              toasts: [],
            }
          : {}),
      }));

      // ALWAYS wait for any in-flight Firestore terminate/cache-scrub lifecycle transition (even when
      // prevUid === null after a quick sign-out -> sign-in!) BEFORE attaching listeners on the live db handle.
      listenerAttachPendingSessionId = sessionId;
      const readyPromise = needsCacheScrub
        ? clearFirestoreLocalCacheBestEffort()
        : waitForFirestoreReady();
      void readyPromise.finally(() => {
        if (listenerAttachPendingSessionId === sessionId) {
          listenerAttachPendingSessionId = null;
        }
        if (activeVaultSessionId !== sessionId || get().user?.uid !== user.uid || get().isDemo) {
          return;
        }
        attachVaultListeners(user.uid, fallbackName, fallbackEmail, sessionId);
      });
    },

    forceCloudSync: async (options = {}) => {
      const { silent = false, resetConnection = false } = options;
      const s = get();
      if (!s.user || s.isDemo || s.manualSyncRunning || activeCriticalOpsCount > 0) return false;
      if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        const offlineMsg = 'Dispositivo offline: impossibile contattare Firebase Cloud.';
        set({ syncStatus: 'offline', syncFromCache: true });
        if (!silent) get().addToast(offlineMsg, 'warning');
        return false;
      }
      const uid = s.user.uid;
      const sessionId = activeVaultSessionId;
      const startEpoch = localMutationEpoch;
      const fallbackName = s.user.displayName || s.user.email?.split('@')[0] || 'Collezionista';
      const fallbackEmail = s.user.email || '';

      set({ manualSyncRunning: true, syncStatus: 'syncing', syncError: null });
      try {
        await reconnectFirestoreNetwork(resetConnection);
        const flushed = await flushPendingFirestoreWrites(15000);
        if (activeVaultSessionId !== sessionId || get().user?.uid !== uid || get().isDemo) {
          return false;
        }
        if (!flushed) {
          const pendingMsg =
            'Alcune modifiche locali non sono ancora state confermate dal Cloud. Controlla la connessione e riprova.';
          const hadErroredStream = Object.values(streamSyncState).some((st) => st.errored);
          let recoveredCardsCount = 0;
          let recoveredDecksCount = 0;
          // Even when an unrelated/stalled local write hasn't flushed yet, try reading from the server
          // to recover any unhydrated/empty Cloud streams without clobbering streams with local pending edits!
          let fetchTimer: ReturnType<typeof setTimeout> | null = null;
          try {
            const serverFetch = fetchUserVaultFromServer(uid, fallbackName, fallbackEmail);
            serverFetch.catch(() => {});
            const fresh = await Promise.race<Awaited<ReturnType<typeof fetchUserVaultFromServer>> | null>([
              serverFetch,
              new Promise<null>((resolve) => {
                fetchTimer = setTimeout(() => resolve(null), 12_000);
              }),
            ]);
            if (
              fresh &&
              activeVaultSessionId === sessionId &&
              get().user?.uid === uid &&
              !get().isDemo
            ) {
              const cur = get();
              const recoverMeta =
                !streamSyncState.meta.hasPendingWrites || !streamHydrated.meta || !cur.metaHydrated;
              const recoverCards = shouldRecoverStreamFromServer(
                streamSyncState.cards.hasPendingWrites,
                streamHydrated.cards,
                cur.collection.length,
                fresh.collection.length
              );
              const recoverWishlist = shouldRecoverStreamFromServer(
                streamSyncState.wishlist.hasPendingWrites,
                streamHydrated.wishlist,
                cur.wishlist.length,
                fresh.wishlist.length
              );
              const recoverDecks = shouldRecoverStreamFromServer(
                streamSyncState.decks.hasPendingWrites,
                streamHydrated.decks,
                cur.decks.length,
                fresh.decks.length
              );
              if (recoverCards && cur.collection.length === 0 && fresh.collection.length > 0) {
                recoveredCardsCount = fresh.collection.length;
              }
              if (recoverDecks && cur.decks.length === 0 && fresh.decks.length > 0) {
                recoveredDecksCount = fresh.decks.length;
              }
              if (recoverMeta) {
                streamHydrated.meta = true;
                if (!streamSyncState.meta.hasPendingWrites) {
                  streamSyncState.meta = { received: true, fromCache: false, hasPendingWrites: false, errored: false };
                }
              }
              if (recoverCards) {
                streamHydrated.cards = true;
                if (!streamSyncState.cards.hasPendingWrites) {
                  streamSyncState.cards = { received: true, fromCache: false, hasPendingWrites: false, errored: false };
                }
              }
              if (recoverWishlist) {
                streamHydrated.wishlist = true;
                if (!streamSyncState.wishlist.hasPendingWrites) {
                  streamSyncState.wishlist = { received: true, fromCache: false, hasPendingWrites: false, errored: false };
                }
              }
              if (recoverDecks) {
                streamHydrated.decks = true;
                if (!streamSyncState.decks.hasPendingWrites) {
                  streamSyncState.decks = { received: true, fromCache: false, hasPendingWrites: false, errored: false };
                }
              }
              set((st) => ({
                ...(recoverMeta
                  ? {
                      meta: stabilizeProfileMetaRefs(st.meta, fresh.meta),
                      metaHydrated: true,
                    }
                  : {}),
                ...(recoverCards ? { collection: fresh.collection } : {}),
                ...(recoverWishlist ? { wishlist: fresh.wishlist } : {}),
                ...(recoverDecks ? { decks: fresh.decks } : {}),
              }));
            }
          } catch {
            // Best-effort server recovery when pending writes are still flushing
          } finally {
            if (fetchTimer !== null) clearTimeout(fetchTimer);
          }
          if (activeVaultSessionId !== sessionId || get().user?.uid !== uid || get().isDemo) {
            return false;
          }
          const flushedAfterRecovery = await flushPendingFirestoreWrites(1500);
          if (activeVaultSessionId !== sessionId || get().user?.uid !== uid || get().isDemo) {
            return false;
          }
          if (hadErroredStream || resetConnection) {
            attachVaultListeners(uid, fallbackName, fallbackEmail, sessionId);
          }
          if (flushedAfterRecovery) {
            streamSyncState = {
              meta: { received: true, fromCache: false, hasPendingWrites: false, errored: false },
              cards: { received: true, fromCache: false, hasPendingWrites: false, errored: false },
              wishlist: { received: true, fromCache: false, hasPendingWrites: false, errored: false },
              decks: { received: true, fromCache: false, hasPendingWrites: false, errored: false },
            };
            set({
              syncStatus: 'synced',
              syncFromCache: false,
              syncHasPendingWrites: false,
              lastServerSyncAt: Date.now(),
              syncError: null,
            });
            if (!silent) {
              get().addToast(
                `Vault sincronizzato dal Cloud (${get().collection.length} carte · ${get().decks.length} mazzi)!`,
                'success'
              );
            }
            return true;
          }
          set({
            syncStatus: 'pending',
            syncHasPendingWrites: true,
            syncError: pendingMsg,
          });
          if (!silent) {
            if (recoveredCardsCount > 0 || recoveredDecksCount > 0) {
              get().addToast(
                `Collezione recuperata dal Cloud (${recoveredCardsCount} carte · ${recoveredDecksCount} mazzi). Alcune modifiche locali sono ancora in invio.`,
                'warning'
              );
            } else {
              get().addToast(pendingMsg, 'warning');
            }
          }
          return false;
        }

        const fresh = await fetchUserVaultFromServer(uid, fallbackName, fallbackEmail);
        if (activeVaultSessionId !== sessionId || get().user?.uid !== uid || get().isDemo) {
          return false;
        }
        if (!fresh.metaExists && !get().metaHydrated) {
          await saveProfileMeta(uid, fresh.meta);
        }
        // Re-check after awaits: if a local mutation happened in flight, avoid clobbering optimistic state
        const hadErroredStream = Object.values(streamSyncState).some((st) => st.errored);
        if (localMutationEpoch === startEpoch) {
          streamSyncState = {
            meta: { received: true, fromCache: false, hasPendingWrites: false, errored: false },
            cards: { received: true, fromCache: false, hasPendingWrites: false, errored: false },
            wishlist: { received: true, fromCache: false, hasPendingWrites: false, errored: false },
            decks: { received: true, fromCache: false, hasPendingWrites: false, errored: false },
          };
          streamHydrated = {
            meta: true,
            cards: true,
            wishlist: true,
            decks: true,
          };
          set((st) => ({
            meta: stabilizeProfileMetaRefs(st.meta, fresh.meta),
            metaHydrated: true,
            collection: fresh.collection,
            wishlist: fresh.wishlist,
            decks: fresh.decks,
            syncStatus: 'synced',
            syncFromCache: false,
            syncHasPendingWrites: false,
            lastServerSyncAt: Date.now(),
            syncError: null,
          }));
        } else {
          streamHydrated.meta = true;
          const derived = deriveVaultSyncState(streamSyncState);
          set({
            metaHydrated: true,
            ...derived,
            ...(derived.syncStatus === 'synced' ? { lastServerSyncAt: Date.now() } : {}),
            ...(derived.syncStatus === 'error' ? {} : { syncError: null }),
          });
        }
        // Re-subscribe live listeners if any stream died with onError or a full connection reset was requested
        if (hadErroredStream || resetConnection) {
          attachVaultListeners(uid, fallbackName, fallbackEmail, sessionId);
        }
        // Only re-attach Friends listeners on explicit reset/error (avoid unnecessary Spark read bursts)
        const friendsStore = getLoadedFriendsStore();
        if (friendsStore) {
          const fStore = friendsStore.getState();
          if (fStore.listeningUid === uid && (resetConnection || fStore.error || fStore.profileError)) {
            fStore.stopListening();
            fStore.startListening(uid);
          }
        }
        if (!silent) {
          get().addToast(
            `Vault sincronizzato dal Cloud (${fresh.collection.length} carte · ${fresh.decks.length} mazzi)!`,
            'success'
          );
        }
        return true;
      } catch (err) {
        if (activeVaultSessionId !== sessionId || get().user?.uid !== uid || get().isDemo) {
          return false;
        }
        console.error('[ArcaneVault Force Cloud Sync Error]', err);
        const msg = translateFirestoreSyncError(err);
        set({
          syncStatus: 'error',
          syncError: msg,
        });
        if (!silent) {
          get().addToast(msg, 'error');
        }
        return false;
      } finally {
        if (activeVaultSessionId === sessionId) {
          set({ manualSyncRunning: false });
        }
      }
    },

    enterDemoMode: () => {
      listenerAttachPendingSessionId = null;
      const prevUnsub = get()._unsubscribeVault;
      if (prevUnsub) prevUnsub();
      const demoSession = ++activeVaultSessionId;
      clearAllSyncGuards();
      resetStreamSyncState();
      entityMutationRevisions.clear();
      deckSaveRevisions.clear();
      cleanupClientSessionCaches();
      getLoadedFriendsStore()?.getState().reset();
      void import('./useArenaStore')
        .then((m) => {
          if (activeVaultSessionId === demoSession) m.useArenaStore.getState().reset();
        })
        .catch(() => {});
      const demo = loadDemoState();
      set({
        authReady: true,
        emailVerified: false,
        metaHydrated: true,
        user: null,
        isDemo: true,
        syncStatus: 'demo',
        syncFromCache: false,
        syncHasPendingWrites: false,
        lastServerSyncAt: null,
        manualSyncRunning: false,
        priceSyncRunning: false,
        priceSyncProgress: '',
        syncError: null,
        meta: demo.meta,
        collection: demo.collection,
        wishlist: demo.wishlist,
        decks: demo.decks,
        _unsubscribeVault: null,
      });
      get().addToast('Modalità Demo attiva (dati salvati nel browser)', 'info');
    },

    exitDemoMode: () => {
      resetDemoPersistenceOnExit();
      listenerAttachPendingSessionId = null;
      activeVaultSessionId++;
      clearAllSyncGuards();
      resetStreamSyncState();
      cleanupClientSessionCaches();
      set({
        isDemo: false,
        emailVerified: false,
        metaHydrated: false,
        syncStatus: 'idle',
        syncFromCache: false,
        syncHasPendingWrites: false,
        lastServerSyncAt: null,
        manualSyncRunning: false,
        priceSyncRunning: false,
        priceSyncProgress: '',
        syncError: null,
        collection: [],
        wishlist: [],
        decks: [],
        toasts: [],
        meta: DEFAULT_PROFILE_META(),
      });
    },

    /** FIXED: Syncs Collection + Wishlist + Decks and REPLACES records (never doubles quantities!) */
    runGlobalPriceSync: async (silent = false) => {
      const s = get();
      if (s.priceSyncRunning) return;
      if (!s.collection.length && !s.wishlist.length && !s.decks.length) {
        if (!silent) s.addToast('Nessuna carta da aggiornare.', 'info');
        return;
      }

      const startUid = s.user?.uid ?? null;
      const startDemo = s.isDemo;
      if (startUid && !startDemo && typeof navigator !== 'undefined' && navigator.onLine === false) {
        if (!silent) {
          s.addToast('Dispositivo offline: impossibile aggiornare i prezzi su Cloud adesso.', 'warning');
        }
        return;
      }
      const sessionId = activeVaultSessionId;
      // Do NOT increment activeCriticalOpsCount here: a stalled price sync must NEVER block forceCloudSync ("Riprova Sync")!
      set({ priceSyncRunning: true, priceSyncProgress: 'Connessione a Scryfall...' });
      try {
        const { syncAllVaultPrices } = await import('../lib/scryfall');
        const res = await syncAllVaultPrices(
          s.collection,
          s.wishlist,
          s.decks,
          s.meta.priceSettings,
          (done, total) => {
            if (activeVaultSessionId === sessionId) {
              set({ priceSyncProgress: `Scryfall ${done}/${total}...` });
            }
          }
        );

        // Abort commit if user logged out or switched demo/account mode mid-sync
        const latest = get();
        if (
          activeVaultSessionId !== sessionId ||
          (latest.user?.uid ?? null) !== startUid ||
          latest.isDemo !== startDemo
        ) {
          return;
        }

        // Merge ONLY price/Scryfall metadata fields onto latest records so concurrent user edits are preserved
        const prevCollection = latest.collection;
        const prevWishlist = latest.wishlist;
        const prevDecks = latest.decks;

        const colById = new Map(res.collection.map((c) => [c.id, c]));
        const changedCards: CardRecord[] = [];
        const mergedCollection = latest.collection.map((cur) => {
          const upd = colById.get(cur.id);
          if (!upd) return cur;
          // Allow newly-hydrated scryfallId (when cur.scryfallId was previously absent) while protecting mid-sync edits
          const identityUnchanged =
            cur.foil === upd.foil &&
            cur.setCode === upd.setCode &&
            (!cur.scryfallId || cur.scryfallId === upd.scryfallId);
          const preserveLockedPrice =
            Boolean(cur.priceLocked) ||
            (isNonEnglishVintagePricingMismatch(cur.setCode, cur.language) && cur.priceEur > 0);
          const candidate: CardRecord = {
            ...cur,
            scryfallId: cur.scryfallId || upd.scryfallId,
            oracleId: cur.oracleId || upd.oracleId,
            printedName: cur.printedName || upd.printedName,
            image: cur.image || upd.image,
            imageBack: cur.imageBack || upd.imageBack,
            typeLine: cur.typeLine || upd.typeLine,
            manaCost: cur.manaCost || upd.manaCost,
            cmc: cur.cmc !== undefined && cur.cmc > 0 ? cur.cmc : (upd.cmc ?? cur.cmc ?? 0),
            colors: cur.colors?.length ? cur.colors : upd.colors,
            colorIdentity: cur.colorIdentity?.length ? cur.colorIdentity : upd.colorIdentity,
            oracleText: cur.oracleText || upd.oracleText,
            legalities: upd.legalities || cur.legalities,
            cardmarketUrl: upd.cardmarketUrl || cur.cardmarketUrl,
            edhrecUrl: upd.edhrecUrl || cur.edhrecUrl,
            ...(identityUnchanged && !preserveLockedPrice
              ? {
                  pricesSnapshot: upd.pricesSnapshot || cur.pricesSnapshot,
                  previousPriceEur: upd.previousPriceEur ?? cur.previousPriceEur,
                  initialPrice:
                    cur.initialPrice !== undefined && cur.initialPrice > 0
                      ? cur.initialPrice
                      : upd.priceEur > 0
                        ? upd.priceEur
                        : cur.initialPrice,
                  priceEur: upd.priceEur > 0 ? upd.priceEur : cur.priceEur,
                }
              : {}),
          };
          const effectivePriceChanged =
            Math.abs((candidate.priceEur || 0) - (cur.priceEur || 0)) >= 0.01;
          const pricesSnapshotChanged =
            JSON.stringify(candidate.pricesSnapshot || null) !== JSON.stringify(cur.pricesSnapshot || null);
          const modified =
            candidate.scryfallId !== cur.scryfallId ||
            candidate.oracleId !== cur.oracleId ||
            candidate.printedName !== cur.printedName ||
            candidate.image !== cur.image ||
            candidate.imageBack !== cur.imageBack ||
            candidate.typeLine !== cur.typeLine ||
            candidate.manaCost !== cur.manaCost ||
            candidate.cmc !== cur.cmc ||
            candidate.oracleText !== cur.oracleText ||
            candidate.cardmarketUrl !== cur.cardmarketUrl ||
            candidate.edhrecUrl !== cur.edhrecUrl ||
            effectivePriceChanged ||
            candidate.initialPrice !== cur.initialPrice ||
            candidate.previousPriceEur !== cur.previousPriceEur ||
            pricesSnapshotChanged ||
            !shallowStringArrayEqual(candidate.colors, cur.colors) ||
            !shallowStringArrayEqual(candidate.colorIdentity, cur.colorIdentity) ||
            !shallowStringRecordEqual(candidate.legalities, cur.legalities);
          if (!modified) return cur;
          const next = { ...candidate, updatedAt: Date.now() };
          changedCards.push(next);
          return next;
        });

        const wishById = new Map(res.wishlist.map((w) => [w.id, w]));
        const changedWishlist: WishlistRecord[] = [];
        const mergedWishlist = latest.wishlist.map((cur) => {
          const upd = wishById.get(cur.id);
          if (!upd) return cur;
          const identityUnchanged =
            Boolean(cur.foil) === Boolean(upd.foil) &&
            (cur.setCode || '') === (upd.setCode || '') &&
            (!cur.scryfallId || cur.scryfallId === upd.scryfallId);
          const preserveLockedWishPrice =
            Boolean(cur.priceLocked) ||
            (isNonEnglishVintagePricingMismatch(cur.setCode, cur.language) && cur.priceEur > 0);
          const candidate: WishlistRecord = {
            ...cur,
            scryfallId: cur.scryfallId || upd.scryfallId,
            printedName: cur.printedName || upd.printedName,
            image: cur.image || upd.image,
            imageBack: cur.imageBack || upd.imageBack,
            typeLine: cur.typeLine || upd.typeLine,
            manaCost: cur.manaCost || upd.manaCost,
            cmc: cur.cmc !== undefined && cur.cmc > 0 ? cur.cmc : (upd.cmc ?? cur.cmc ?? 0),
            colors: cur.colors?.length ? cur.colors : upd.colors,
            colorIdentity: cur.colorIdentity?.length ? cur.colorIdentity : upd.colorIdentity,
            oracleText: cur.oracleText || upd.oracleText,
            legalities: upd.legalities || cur.legalities,
            cardmarketUrl: upd.cardmarketUrl || cur.cardmarketUrl,
            edhrecUrl: upd.edhrecUrl || cur.edhrecUrl,
            ...(identityUnchanged && !preserveLockedWishPrice
              ? {
                  pricesSnapshot: upd.pricesSnapshot || cur.pricesSnapshot,
                  initialPrice:
                    cur.initialPrice !== undefined && cur.initialPrice > 0
                      ? cur.initialPrice
                      : upd.priceEur > 0
                        ? upd.priceEur
                        : cur.initialPrice,
                  priceEur: upd.priceEur > 0 ? upd.priceEur : cur.priceEur,
                }
              : {}),
          };
          const effectiveWishPriceChanged =
            Math.abs((candidate.priceEur || 0) - (cur.priceEur || 0)) >= 0.01;
          const wishSnapshotChanged =
            JSON.stringify(candidate.pricesSnapshot || null) !== JSON.stringify(cur.pricesSnapshot || null);
          const modified =
            candidate.scryfallId !== cur.scryfallId ||
            candidate.printedName !== cur.printedName ||
            candidate.image !== cur.image ||
            candidate.imageBack !== cur.imageBack ||
            candidate.typeLine !== cur.typeLine ||
            candidate.manaCost !== cur.manaCost ||
            candidate.cmc !== cur.cmc ||
            candidate.oracleText !== cur.oracleText ||
            candidate.cardmarketUrl !== cur.cardmarketUrl ||
            candidate.edhrecUrl !== cur.edhrecUrl ||
            effectiveWishPriceChanged ||
            candidate.initialPrice !== cur.initialPrice ||
            wishSnapshotChanged ||
            !shallowStringArrayEqual(candidate.colors, cur.colors) ||
            !shallowStringArrayEqual(candidate.colorIdentity, cur.colorIdentity) ||
            !shallowStringRecordEqual(candidate.legalities, cur.legalities);
          if (!modified) return cur;
          changedWishlist.push(candidate);
          return candidate;
        });

        // For decks: merge hydrated card prices/metadata onto latest deck cards without overwriting concurrent deck edits!
        const hydratedDeckCardById = new Map<string, DeckCard>();
        const hydratedDeckCardByName = new Map<string, DeckCard>();
        for (const rd of res.decks) {
          const allRc = [
            ...(rd.commander ? [rd.commander] : []),
            ...(rd.partnerCommander ? [rd.partnerCommander] : []),
            ...rd.mainboard,
            ...rd.sideboard,
            ...rd.maybeboard,
          ];
          for (const rc of allRc) {
            hydratedDeckCardById.set(`${rd.id}:${rc.id}`, rc);
            const nk = `${normalizeCardName(rc.name)}|${(rc.setCode || '').toUpperCase()}|${Boolean(rc.foil) ? 1 : 0}`;
            if (!hydratedDeckCardByName.has(nk)) hydratedDeckCardByName.set(nk, rc);
          }
        }
        const mergeDeckCardPrice = (deckId: string, curCard: DeckCard): DeckCard => {
          const upd =
            hydratedDeckCardById.get(`${deckId}:${curCard.id}`) ||
            hydratedDeckCardByName.get(
              `${normalizeCardName(curCard.name)}|${(curCard.setCode || '').toUpperCase()}|${Boolean(curCard.foil) ? 1 : 0}`
            );
          if (!upd) return curCard;
          const identityUnchanged =
            Boolean(curCard.foil) === Boolean(upd.foil) &&
            (!curCard.setCode || curCard.setCode.toUpperCase() === (upd.setCode || '').toUpperCase()) &&
            (!curCard.scryfallId || curCard.scryfallId === upd.scryfallId);
          const candidate: DeckCard = {
            ...curCard,
            scryfallId: curCard.scryfallId || upd.scryfallId,
            printedName: curCard.printedName || upd.printedName,
            image: curCard.image || upd.image,
            imageBack: curCard.imageBack || upd.imageBack,
            typeLine: curCard.typeLine || upd.typeLine,
            manaCost: curCard.manaCost || upd.manaCost,
            cmc: curCard.cmc !== undefined && curCard.cmc > 0 ? curCard.cmc : (upd.cmc ?? curCard.cmc ?? 0),
            colors: curCard.colors?.length ? curCard.colors : upd.colors,
            colorIdentity: curCard.colorIdentity?.length ? curCard.colorIdentity : upd.colorIdentity,
            oracleText: curCard.oracleText || upd.oracleText,
            legalities: upd.legalities || curCard.legalities,
            cardmarketUrl: upd.cardmarketUrl || curCard.cardmarketUrl,
            edhrecUrl: upd.edhrecUrl || curCard.edhrecUrl,
            ...(identityUnchanged
              ? {
                  priceEur: upd.priceEur && upd.priceEur > 0 ? upd.priceEur : curCard.priceEur,
                  priceUsd: upd.priceUsd ?? curCard.priceUsd,
                }
              : {}),
            edhrecRank: upd.edhrecRank ?? curCard.edhrecRank,
            reserved: upd.reserved ?? curCard.reserved,
            producedMana: upd.producedMana ?? curCard.producedMana,
            layout: upd.layout || curCard.layout,
          };
          const modified =
            candidate.scryfallId !== curCard.scryfallId ||
            candidate.printedName !== curCard.printedName ||
            candidate.image !== curCard.image ||
            candidate.imageBack !== curCard.imageBack ||
            candidate.typeLine !== curCard.typeLine ||
            candidate.manaCost !== curCard.manaCost ||
            candidate.cmc !== curCard.cmc ||
            candidate.oracleText !== curCard.oracleText ||
            candidate.cardmarketUrl !== curCard.cardmarketUrl ||
            candidate.edhrecUrl !== curCard.edhrecUrl ||
            candidate.priceEur !== curCard.priceEur ||
            candidate.priceUsd !== curCard.priceUsd ||
            candidate.edhrecRank !== curCard.edhrecRank ||
            candidate.reserved !== curCard.reserved ||
            candidate.layout !== curCard.layout ||
            !shallowStringArrayEqual(candidate.colors, curCard.colors) ||
            !shallowStringArrayEqual(candidate.colorIdentity, curCard.colorIdentity) ||
            !shallowStringArrayEqual(candidate.producedMana, curCard.producedMana) ||
            !shallowStringRecordEqual(candidate.legalities, curCard.legalities);
          return modified ? candidate : curCard;
        };

        const resDeckById = new Map(res.decks.map((d) => [d.id, d]));
        const changedDecks: DeckRecord[] = [];
        const mergedDecks = latest.decks.map((cur) => {
          const syncedDeck = resDeckById.get(cur.id);
          const nextEpoch = syncedDeck?.legalityEpoch || LEGALITY_EPOCH;
          const nextCmd = cur.commander ? mergeDeckCardPrice(cur.id, cur.commander) : null;
          const nextPartner = cur.partnerCommander ? mergeDeckCardPrice(cur.id, cur.partnerCommander) : null;
          let deckChanged =
            nextCmd !== cur.commander ||
            nextPartner !== cur.partnerCommander ||
            (Boolean(syncedDeck?.legalityEpoch) && cur.legalityEpoch !== nextEpoch);
          const nextMain = cur.mainboard.map((c) => {
            const m = mergeDeckCardPrice(cur.id, c);
            if (m !== c) deckChanged = true;
            return m;
          });
          const nextSide = cur.sideboard.map((c) => {
            const m = mergeDeckCardPrice(cur.id, c);
            if (m !== c) deckChanged = true;
            return m;
          });
          const nextMaybe = cur.maybeboard.map((c) => {
            const m = mergeDeckCardPrice(cur.id, c);
            if (m !== c) deckChanged = true;
            return m;
          });
          if (!deckChanged) return cur;
          const nextDeck: DeckRecord = {
            ...cur,
            commander: nextCmd,
            partnerCommander: nextPartner,
            mainboard: nextMain,
            sideboard: nextSide,
            maybeboard: nextMaybe,
            legalityEpoch: nextEpoch,
            updatedAt: Date.now(),
          };
          changedDecks.push(nextDeck);
          return nextDeck;
        });

        bumpMutationEpoch();
        const cardRevs = bumpEntityRevisions(changedCards.map((c) => `card:${c.id}`));
        const wishRevs = bumpEntityRevisions(changedWishlist.map((w) => `wish:${w.id}`));
        const deckRevs = new Map<string, number>();
        for (const d of changedDecks) {
          const nextRev = (deckSaveRevisions.get(d.id) || 0) + 1;
          deckSaveRevisions.set(d.id, nextRev);
          deckRevs.set(d.id, nextRev);
        }
        set({
          collection: mergedCollection,
          wishlist: mergedWishlist,
          decks: mergedDecks,
          priceSyncProgress: 'Salvataggio su Cloud...',
        });

        const nextSettings: PriceSettings = {
          ...latest.meta.priceSettings,
          lastSyncedAt: Date.now(),
        };

        if (latest.user) {
          let cardsWriteEnded = false;
          let wishWriteEnded = false;
          let decksWriteEnded = false;
          const finishStreamWrites = (extendGrace = true) => {
            if (changedCards.length && !cardsWriteEnded) {
              cardsWriteEnded = true;
              endStreamWrite('cards', sessionId, extendGrace);
            }
            if (changedWishlist.length && !wishWriteEnded) {
              wishWriteEnded = true;
              endStreamWrite('wishlist', sessionId, extendGrace);
            }
            if (changedDecks.length && !decksWriteEnded) {
              decksWriteEnded = true;
              endStreamWrite('decks', sessionId, extendGrace);
            }
          };

          if (changedCards.length) beginStreamWrite('cards');
          if (changedWishlist.length) beginStreamWrite('wishlist');
          if (changedDecks.length) beginStreamWrite('decks');

          let cloudTimedOut = false;
          const cloudWriteWork = (async () => {
            await reconnectFirestoreNetwork(false);
            if (changedCards.length) await upsertCardsBatch(latest.user!.uid, changedCards);
            if (changedWishlist.length) await upsertWishlistBatch(latest.user!.uid, changedWishlist);
            if (changedDecks.length) await upsertDecksBatch(latest.user!.uid, changedDecks);
          })();
          // Swallow late rejections if timeout already resolved the UI wait
          cloudWriteWork.catch(() => {});

          let writeTimer: ReturnType<typeof setTimeout> | null = null;
          try {
            const outcome = await Promise.race<'ok' | 'timeout'>([
              cloudWriteWork.then(() => 'ok' as const),
              new Promise<'timeout'>((resolve) => {
                writeTimer = setTimeout(() => resolve('timeout'), 25_000);
              }),
            ]);
            if (outcome === 'timeout') {
              cloudTimedOut = true;
            }
          } catch (writeErr) {
            if (activeVaultSessionId === sessionId) {
              const cardRollbackIds = filterUnchangedRevisionIds('card:', cardRevs);
              const wishRollbackIds = filterUnchangedRevisionIds('wish:', wishRevs);
              const deckRollbackIds = new Set<string>();
              for (const [id, rev] of deckRevs) {
                if (deckSaveRevisions.get(id) === rev) deckRollbackIds.add(id);
              }
              set((st) => ({
                collection: cardRollbackIds.size
                  ? rollbackByIds(st.collection, cardRollbackIds, prevCollection)
                  : st.collection,
                wishlist: wishRollbackIds.size
                  ? rollbackByIds(st.wishlist, wishRollbackIds, prevWishlist)
                  : st.wishlist,
                decks: deckRollbackIds.size
                  ? rollbackByIds(st.decks, deckRollbackIds, prevDecks)
                  : st.decks,
              }));
            }
            throw writeErr;
          } finally {
            if (writeTimer !== null) clearTimeout(writeTimer);
            finishStreamWrites(true);
          }

          if (cloudTimedOut) {
            if (activeVaultSessionId === sessionId) {
              set({
                syncStatus: 'pending',
                syncHasPendingWrites: true,
              });
              if (!silent) {
                get().addToast(
                  'Prezzi aggiornati in locale: invio al Cloud ancora in corso. Premi "In invio" in alto se la connessione resta bloccata.',
                  'warning'
                );
              }
            }
            return;
          }

          // Also keep public deck shares aligned with updated prices (without rewriting private deck doc)
          for (const d of changedDecks) {
            if (d.isPublic && d.shareId) {
              try {
                await syncPublicDeckShareOnly(latest.user.uid, latest.meta.displayName, d);
              } catch {
                // Non-fatal for global sync
              }
            }
          }
        }

        // Verify session has not changed during cloud writes before writing meta/snapshot
        const afterWrites = get();
        if (
          activeVaultSessionId !== sessionId ||
          (afterWrites.user?.uid ?? null) !== startUid ||
          afterWrites.isDemo !== startDemo
        ) {
          return;
        }

        // Bound meta & valueHistory persistence so a stalled Firestore socket never traps the UI on "Salvataggio su Cloud..."
        let metaTimer: ReturnType<typeof setTimeout> | null = null;
        const metaSaveWork = (async () => {
          await get().saveMeta({ priceSettings: nextSettings });
          await bumpTodaySnapshot();
        })();
        metaSaveWork.catch(() => {});
        let metaTimedOut = false;
        try {
          const metaOutcome = await Promise.race<'ok' | 'timeout'>([
            metaSaveWork.then(() => 'ok' as const),
            new Promise<'timeout'>((resolve) => {
              metaTimer = setTimeout(() => resolve('timeout'), 15_000);
            }),
          ]);
          if (metaOutcome === 'timeout') {
            metaTimedOut = true;
          }
        } finally {
          if (metaTimer !== null) clearTimeout(metaTimer);
        }
        if (metaTimedOut) {
          if (activeVaultSessionId === sessionId) {
            set({
              syncStatus: 'pending',
              syncHasPendingWrites: true,
            });
          }
          return;
        }
        syncDemoIfNeeded();

        const alertCount = mergedWishlist.filter((w) => {
          if (!(w.priceEur > 0)) return false;
          const underTarget = Boolean(w.targetPriceEur && w.targetPriceEur > 0 && w.priceEur <= w.targetPriceEur);
          const base = w.initialPrice && w.initialPrice > 0 ? w.initialPrice : w.priceEur;
          const bigDrop = base > 0 && w.priceEur <= base * 0.9;
          return underTarget || bigDrop;
        }).length;

        if (!silent) {
          get().addToast('Prezzi EUR aggiornati su Collezione, Wishlist e Mazzi!', 'success');
        }
        trackActivity(
          'price_sync',
          'price_sync_complete',
          'Prezzi EUR aggiornati su tutto il Vault',
          `${mergedCollection.length} carte · ${mergedWishlist.length} wishlist · ${mergedDecks.length} mazzi`
        );
        if (alertCount > 0) {
          get().addToast(
            `🔔 ${alertCount} cart${alertCount === 1 ? 'a' : 'e'} in Wishlist sotto prezzo target o in calo ≥10%!`,
            'warning'
          );
        }
      } catch (err) {
        if (!silent) {
          get().addToast((err as Error).message || 'Errore durante aggiornamento prezzi', 'error');
        }
      } finally {
        if (activeVaultSessionId === sessionId) {
          set({ priceSyncRunning: false, priceSyncProgress: '' });
        }
      }
    },

    updatePriceSettings: async (patch) => {
      const s = get();
      await s.saveMeta({
        priceSettings: {
          ...s.meta.priceSettings,
          ...patch,
        },
      });
    },

    addCard: async (raw) => {
      const s = get();
      const prevCollection = s.collection;
      const now = Date.now();
      const safeQty = Math.max(1, Math.min(9999, Math.round(Number(raw.qty) || 1)));
      const normalizedSetCode = (raw.setCode || '???').toUpperCase();
      const normalizedLang = (raw.language || 'IT').toUpperCase();
      const key = getCardDedupKey({
        name: raw.name,
        setCode: normalizedSetCode,
        collectorNumber: raw.collectorNumber,
        foil: Boolean(raw.foil),
        condition: raw.condition || 'NM',
        language: normalizedLang,
        albumId: raw.albumId || 'album_main',
      });
      const existing = s.collection.find((c) => getCardDedupKey(c) === key);

      let target: CardRecord;
      if (existing) {
        const nextQty = Math.min(9999, existing.qty + safeQty);
        const existingInit = existing.initialPrice ?? existing.priceEur ?? 0;
        const incomingInit = raw.initialPrice ?? raw.priceEur ?? 0;
        const weightedInit =
          nextQty > 0
            ? Math.round(((existingInit * existing.qty + incomingInit * safeQty) / nextQty) * 100) / 100
            : existingInit;
        target = sanitizeCardForFirestore({
          ...existing,
          qty: nextQty,
          priceEur: !existing.priceLocked && raw.priceEur > 0 ? raw.priceEur : existing.priceEur,
          initialPrice: weightedInit,
          pricesSnapshot: !existing.priceLocked ? (raw.pricesSnapshot || existing.pricesSnapshot) : existing.pricesSnapshot,
          scryfallId: existing.scryfallId || raw.scryfallId,
          oracleId: existing.oracleId || raw.oracleId,
          printedName: existing.printedName || raw.printedName,
          setName: existing.setName || raw.setName,
          rarity: existing.rarity || raw.rarity,
          typeLine: existing.typeLine || raw.typeLine,
          manaCost: existing.manaCost || raw.manaCost,
          cmc: existing.cmc !== undefined && existing.cmc > 0 ? existing.cmc : (raw.cmc ?? existing.cmc),
          colors: existing.colors?.length ? existing.colors : raw.colors,
          colorIdentity: existing.colorIdentity?.length ? existing.colorIdentity : raw.colorIdentity,
          oracleText: existing.oracleText || raw.oracleText,
          legalities: existing.legalities || raw.legalities,
          cardmarketUrl: existing.cardmarketUrl || raw.cardmarketUrl,
          edhrecUrl: existing.edhrecUrl || raw.edhrecUrl,
          image: raw.image || existing.image,
          imageBack: raw.imageBack || existing.imageBack,
          tags: Array.from(new Set([...(existing.tags || []), ...(raw.tags || [])])).slice(0, 50),
          notes: mergeDistinctNotes(existing.notes, raw.notes),
          updatedAt: now,
        });
        set((st) => ({
          collection: st.collection.map((c) => (c.id === existing.id ? target : c)),
        }));
      } else {
        target = sanitizeCardForFirestore({
          ...raw,
          id: raw.id ? sanitizeFirestoreDocId(raw.id, 'card') : generateId('card'),
          qty: safeQty,
          setCode: normalizedSetCode,
          language: normalizedLang,
          initialPrice: raw.initialPrice ?? raw.priceEur,
          addedAt: now,
          updatedAt: now,
        });
        set((st) => ({ collection: [target, ...st.collection] }));
      }

      bumpMutationEpoch();
      const revs = bumpEntityRevisions([`card:${target.id}`]);
      const sessionId = activeVaultSessionId;
      if (s.user) {
        let ok = false;
        beginStreamWrite('cards');
        try {
          await upsertCard(s.user.uid, target, { alreadySanitized: true });
          ok = true;
        } catch (err) {
          console.error('[ArcaneVault Cloud Write Error: addCard]', err);
          if (activeVaultSessionId === sessionId) {
            const rollbackIds = filterUnchangedRevisionIds('card:', revs);
            if (rollbackIds.size > 0) {
              set((st) => ({
                collection: rollbackByIds(st.collection, rollbackIds, prevCollection),
              }));
            }
          }
          get().addToast(translateFirestoreSyncError(err), 'error');
          throw err;
        } finally {
          endStreamWrite('cards', sessionId, ok);
        }
      } else {
        syncDemoIfNeeded();
      }
      if (activeVaultSessionId !== sessionId) return;
      scheduleTodaySnapshot();
      trackActivity(
        'collection',
        'card_add',
        `Aggiunta carta in Collezione (x${safeQty})`,
        target.foil ? 'Foil' : undefined
      );
    },

    addCardsBulk: async (cards, onProgress) => {
      const s = get();
      if (!cards.length) return;
      const now = Date.now();
      const prevCollection = s.collection;
      // Preserve ALL pre-existing cards (even if two share a dedup key) without ever dropping duplicates
      const nextCollection = [...s.collection];
      const existingIds = new Set(nextCollection.map((c) => c.id));
      const firstIndexByKey = new Map<string, number>();
      for (let i = 0; i < nextCollection.length; i++) {
        const k = getCardDedupKey(nextCollection[i]);
        if (!firstIndexByKey.has(k)) {
          firstIndexByKey.set(k, i);
        }
      }
      const changedById = new Map<string, CardRecord>();

      for (const incoming of cards) {
        const safeQty = Math.max(1, Math.min(9999, Math.round(Number(incoming.qty) || 1)));
        const normalizedSetCode = (incoming.setCode || '???').toUpperCase();
        const normalizedLang = (incoming.language || 'IT').toUpperCase();
        const key = getCardDedupKey({
          name: incoming.name,
          setCode: normalizedSetCode,
          collectorNumber: incoming.collectorNumber,
          foil: Boolean(incoming.foil),
          condition: incoming.condition || 'NM',
          language: normalizedLang,
          albumId: incoming.albumId || 'album_main',
        });
        const existingIdx = firstIndexByKey.get(key);
        if (existingIdx !== undefined) {
          const prev = nextCollection[existingIdx];
          const nextQty = Math.min(9999, prev.qty + safeQty);
          const prevInit = prev.initialPrice ?? prev.priceEur ?? 0;
          const incInit = incoming.initialPrice ?? incoming.priceEur ?? 0;
          const weightedInit =
            nextQty > 0
              ? Math.round(((prevInit * prev.qty + incInit * safeQty) / nextQty) * 100) / 100
              : prevInit;
          const merged = sanitizeCardForFirestore({
            ...prev,
            qty: nextQty,
            priceEur: !prev.priceLocked && incoming.priceEur > 0 ? incoming.priceEur : prev.priceEur,
            initialPrice: weightedInit,
            pricesSnapshot: !prev.priceLocked ? (incoming.pricesSnapshot || prev.pricesSnapshot) : prev.pricesSnapshot,
            scryfallId: prev.scryfallId || incoming.scryfallId,
            oracleId: prev.oracleId || incoming.oracleId,
            printedName: prev.printedName || incoming.printedName,
            setName: prev.setName || incoming.setName,
            rarity: prev.rarity || incoming.rarity,
            typeLine: prev.typeLine || incoming.typeLine,
            manaCost: prev.manaCost || incoming.manaCost,
            cmc: prev.cmc !== undefined && prev.cmc > 0 ? prev.cmc : (incoming.cmc ?? prev.cmc),
            colors: prev.colors?.length ? prev.colors : incoming.colors,
            colorIdentity: prev.colorIdentity?.length ? prev.colorIdentity : incoming.colorIdentity,
            oracleText: prev.oracleText || incoming.oracleText,
            legalities: prev.legalities || incoming.legalities,
            cardmarketUrl: prev.cardmarketUrl || incoming.cardmarketUrl,
            edhrecUrl: prev.edhrecUrl || incoming.edhrecUrl,
            image: incoming.image || prev.image,
            imageBack: incoming.imageBack || prev.imageBack,
            tags: Array.from(new Set([...(prev.tags || []), ...(incoming.tags || [])])).slice(0, 50),
            notes: mergeDistinctNotes(prev.notes, incoming.notes),
            updatedAt: now,
          });
          nextCollection[existingIdx] = merged;
          changedById.set(merged.id, merged);
        } else {
          const candidateId = incoming.id ? sanitizeFirestoreDocId(incoming.id, 'card') : '';
          const freshId =
            candidateId && !existingIds.has(candidateId) ? candidateId : generateId('card');
          existingIds.add(freshId);
          const fresh = sanitizeCardForFirestore({
            ...incoming,
            id: freshId,
            qty: safeQty,
            setCode: normalizedSetCode,
            language: normalizedLang,
            initialPrice: incoming.initialPrice ?? incoming.priceEur,
            addedAt: incoming.addedAt || now,
            updatedAt: now,
          });
          firstIndexByKey.set(key, nextCollection.length);
          nextCollection.push(fresh);
          changedById.set(fresh.id, fresh);
        }
      }

      const affectedIds = new Set(changedById.keys());
      bumpMutationEpoch();
      const revs = bumpEntityRevisions(Array.from(affectedIds, (id) => `card:${id}`));
      const sessionId = activeVaultSessionId;
      set({ collection: nextCollection });
      if (s.user) {
        let ok = false;
        beginStreamWrite('cards');
        try {
          await upsertCardsBatch(s.user.uid, Array.from(changedById.values()), onProgress, {
            alreadySanitized: true,
          });
          ok = true;
        } catch (err) {
          console.error('[ArcaneVault Cloud Write Error: addCardsBulk]', err);
          if (activeVaultSessionId === sessionId) {
            const rollbackIds = filterUnchangedRevisionIds('card:', revs);
            if (rollbackIds.size > 0) {
              set((st) => ({
                collection: rollbackByIds(st.collection, rollbackIds, prevCollection),
              }));
            }
          }
          get().addToast(translateFirestoreSyncError(err), 'error');
          throw err;
        } finally {
          endStreamWrite('cards', sessionId, ok);
        }
      } else {
        onProgress?.(changedById.size, changedById.size);
        syncDemoIfNeeded();
      }
      if (activeVaultSessionId !== sessionId) return;
      scheduleTodaySnapshot();
      trackActivity(
        'collection',
        'cards_bulk_add',
        `Aggiunte ${cards.length} righe in Collezione`
      );
    },

    updateCard: async (card) => {
      const s = get();
      const prevCollection = s.collection;
      const updated = sanitizeCardForFirestore({ ...card, updatedAt: Date.now() });
      bumpMutationEpoch();
      const revs = bumpEntityRevisions([`card:${updated.id}`]);
      const sessionId = activeVaultSessionId;
      set((st) => ({
        collection: st.collection.map((c) => (c.id === updated.id ? updated : c)),
      }));
      if (s.user) {
        let ok = false;
        beginStreamWrite('cards');
        try {
          await upsertCard(s.user.uid, updated, { alreadySanitized: true });
          ok = true;
        } catch (err) {
          if (activeVaultSessionId === sessionId) {
            const rollbackIds = filterUnchangedRevisionIds('card:', revs);
            if (rollbackIds.size > 0) {
              set((st) => ({
                collection: rollbackByIds(st.collection, rollbackIds, prevCollection),
              }));
            }
          }
          get().addToast('Errore aggiornamento carta su Cloud.', 'error');
          throw err;
        } finally {
          endStreamWrite('cards', sessionId, ok);
        }
      } else {
        syncDemoIfNeeded();
      }
      if (activeVaultSessionId !== sessionId) return;
      scheduleTodaySnapshot();
      trackActivity(
        'collection',
        'card_update',
        'Modificata carta in Collezione',
        `Qty ${updated.qty} · ${updated.condition}`
      );
    },

    deleteCards: async (cardIds) => {
      const s = get();
      if (!cardIds.length) return;
      const prevCollection = s.collection;
      const idSet = new Set(cardIds);
      bumpMutationEpoch();
      const revs = bumpEntityRevisions(Array.from(idSet, (id) => `card:${id}`));
      const sessionId = activeVaultSessionId;
      set((st) => ({ collection: st.collection.filter((c) => !idSet.has(c.id)) }));
      if (s.user) {
        let ok = false;
        beginStreamWrite('cards');
        try {
          await deleteCardsBatch(s.user.uid, cardIds);
          ok = true;
        } catch (err) {
          if (activeVaultSessionId === sessionId) {
            const rollbackIds = filterUnchangedRevisionIds('card:', revs);
            if (rollbackIds.size > 0) {
              set((st) => ({
                collection: rollbackByIds(st.collection, rollbackIds, prevCollection),
              }));
            }
          }
          get().addToast('Errore eliminazione carte su Cloud.', 'error');
          throw err;
        } finally {
          endStreamWrite('cards', sessionId, ok);
        }
      } else {
        syncDemoIfNeeded();
      }
      if (activeVaultSessionId !== sessionId) return;
      scheduleTodaySnapshot();
      trackActivity(
        'collection',
        'cards_delete',
        cardIds.length === 1
          ? 'Eliminata 1 carta dalla Collezione'
          : `Eliminate ${cardIds.length} carte dalla Collezione`
      );
    },

    moveCardsToAlbum: async (cardIds, albumId) => {
      const s = get();
      const prevCollection = s.collection;
      const idSet = new Set(cardIds);
      const now = Date.now();
      const keptByKey = new Map<string, number>();
      const working: CardRecord[] = [];
      for (const c of s.collection) {
        if (!idSet.has(c.id)) {
          const k = getCardDedupKey(c);
          if (!keptByKey.has(k)) keptByKey.set(k, working.length);
          working.push(c);
        }
      }
      const upsertedMap = new Map<string, CardRecord>();
      const deletedIds: string[] = [];
      for (const c of s.collection) {
        if (!idSet.has(c.id)) continue;
        if (c.albumId === albumId) {
          const k = getCardDedupKey(c);
          if (!keptByKey.has(k)) keptByKey.set(k, working.length);
          working.push(c);
          continue;
        }
        const moved = sanitizeCardForFirestore({ ...c, albumId, updatedAt: now });
        const destKey = getCardDedupKey(moved);
        const existingIdx = keptByKey.get(destKey);
        if (existingIdx !== undefined) {
          const prev = working[existingIdx];
          const nextQty = Math.min(9999, prev.qty + moved.qty);
          const prevInit = prev.initialPrice ?? prev.priceEur ?? 0;
          const movedInit = moved.initialPrice ?? moved.priceEur ?? 0;
          const weightedInit =
            nextQty > 0
              ? Math.round(((prevInit * prev.qty + movedInit * moved.qty) / nextQty) * 100) / 100
              : prevInit;
          const merged = sanitizeCardForFirestore({
            ...prev,
            qty: nextQty,
            initialPrice: weightedInit,
            tags: Array.from(new Set([...(prev.tags || []), ...(moved.tags || [])])).slice(0, 50),
            notes: mergeDistinctNotes(prev.notes, moved.notes),
            updatedAt: now,
          });
          working[existingIdx] = merged;
          upsertedMap.set(merged.id, merged);
          deletedIds.push(moved.id);
        } else {
          keptByKey.set(destKey, working.length);
          working.push(moved);
          upsertedMap.set(moved.id, moved);
        }
      }
      const changed = Array.from(upsertedMap.values());
      const affectedIds = [...changed.map((c) => c.id), ...deletedIds];
      if (!affectedIds.length) return;
      bumpMutationEpoch();
      const revs = bumpEntityRevisions(affectedIds.map((id) => `card:${id}`));
      const sessionId = activeVaultSessionId;
      set({ collection: working });
      if (s.user) {
        beginStreamWrite('cards');
        try {
          await commitAtomicVaultOps(s.user.uid, {
            upsertCards: changed,
            deleteCardIds: deletedIds,
            alreadySanitized: true,
          });
        } catch (err) {
          if (activeVaultSessionId === sessionId) {
            if ((err as { partialCommit?: boolean })?.partialCommit) {
              void get().forceCloudSync({ silent: true });
            } else {
              const rollbackIds = filterUnchangedRevisionIds('card:', revs);
              if (rollbackIds.size > 0) {
                set((st) => ({
                  collection: rollbackByIds(st.collection, rollbackIds, prevCollection),
                }));
              }
            }
          }
          get().addToast('Errore spostamento carte su Cloud.', 'error');
          throw err;
        } finally {
          endStreamWrite('cards', sessionId);
        }
      } else {
        syncDemoIfNeeded();
      }
    },

    addCardsToWishlistBulk: async (cardIds, wishlistId) => {
      const s = get();
      if (!cardIds.length) return 0;
      const idSet = new Set(cardIds);
      const selected = s.collection.filter((c) => idSet.has(c.id));
      if (!selected.length) return 0;
      const wlId = wishlistId || s.meta.wishlists[0]?.id || 'wish_main';
      const now = Date.now();
      const toAdd: WishlistRecord[] = selected.map((c) => ({
        id: generateId('wish'),
        scryfallId: c.scryfallId,
        name: c.name,
        printedName: c.printedName,
        setCode: c.setCode,
        setName: c.setName,
        collectorNumber: c.collectorNumber,
        rarity: c.rarity,
        typeLine: c.typeLine,
        manaCost: c.manaCost,
        cmc: c.cmc,
        colors: c.colors,
        colorIdentity: c.colorIdentity,
        oracleText: c.oracleText,
        power: c.power,
        toughness: c.toughness,
        layout: c.layout,
        image: c.image,
        imageBack: c.imageBack,
        foil: Boolean(c.foil),
        condition: c.condition || 'NM',
        language: c.language || 'EN',
        qty: Math.max(1, Math.min(9999, Math.round(Number(c.qty) || 1))),
        priceEur: c.priceEur || 0,
        initialPrice: c.priceEur || 0,
        priceLocked: c.priceLocked,
        pricesSnapshot: c.pricesSnapshot,
        cardmarketUrl: c.cardmarketUrl,
        edhrecUrl: c.edhrecUrl,
        legalities: c.legalities,
        tags: c.tags,
        notes: c.notes,
        wishlistId: wlId,
        priority: 'media',
        addedAt: now,
      }));
      await get().addWishlistBulk(toAdd);
      return toAdd.length;
    },

    mergeDuplicateGroups: async (groups) => {
      const s = get();
      const prevCollection = s.collection;
      const latestById = new Map(s.collection.map((c) => [c.id, c]));
      const seenCardIds = new Set<string>();
      const toUpsert: CardRecord[] = [];
      const toDelete: string[] = [];
      const opGroups: AtomicVaultOpUnit[] = [];

      for (const rawGroup of groups) {
        // Resolve fresh records from current store and prevent overlapping IDs across groups
        const group: CardRecord[] = [];
        for (const item of rawGroup) {
          if (seenCardIds.has(item.id)) continue;
          const fresh = latestById.get(item.id);
          if (!fresh) continue;
          seenCardIds.add(fresh.id);
          group.push(fresh);
        }
        if (group.length < 2) continue;

        const [primary, ...rest] = group;
        const totalQty = Math.min(9999, group.reduce((sum, c) => sum + (c.qty || 1), 0));
        const mergedTags = Array.from(new Set(group.flatMap((c) => c.tags || []))).slice(0, 50);
        const mergedNotes = Array.from(
          new Set(group.map((c) => c.notes?.trim()).filter((n): n is string => Boolean(n)))
        )
          .join(' | ')
          .slice(0, 2000);
        const bestPrice =
          primary.priceEur > 0
            ? primary.priceEur
            : Math.max(0, ...group.map((c) => Number(c.priceEur) || 0));

        // Weighted average initialPrice across all copies with known cost basis
        let weightedCost = 0;
        let costQty = 0;
        for (const c of group) {
          const unitCost =
            c.initialPrice !== undefined && c.initialPrice > 0
              ? c.initialPrice
              : c.priceEur > 0
                ? c.priceEur
                : 0;
          if (unitCost > 0) {
            const q = c.qty || 1;
            weightedCost += unitCost * q;
            costQty += q;
          }
        }
        const mergedInitialPrice =
          costQty > 0 ? Number((weightedCost / costQty).toFixed(2)) : primary.initialPrice ?? bestPrice;

        const merged = sanitizeCardForFirestore({
          ...primary,
          qty: totalQty,
          priceEur: bestPrice,
          initialPrice: mergedInitialPrice,
          pricesSnapshot: primary.pricesSnapshot || group.find((c) => c.pricesSnapshot)?.pricesSnapshot,
          scryfallId: primary.scryfallId || group.find((c) => c.scryfallId)?.scryfallId,
          oracleId: primary.oracleId || group.find((c) => c.oracleId)?.oracleId,
          printedName: primary.printedName || group.find((c) => c.printedName)?.printedName,
          setName: primary.setName || group.find((c) => c.setName)?.setName,
          rarity: primary.rarity || group.find((c) => c.rarity)?.rarity,
          typeLine: primary.typeLine || group.find((c) => c.typeLine)?.typeLine,
          manaCost: primary.manaCost || group.find((c) => c.manaCost)?.manaCost,
          cmc:
            primary.cmc !== undefined && primary.cmc > 0
              ? primary.cmc
              : group.find((c) => c.cmc !== undefined && c.cmc > 0)?.cmc ?? primary.cmc,
          colors: primary.colors?.length ? primary.colors : group.find((c) => c.colors?.length)?.colors,
          colorIdentity: primary.colorIdentity?.length
            ? primary.colorIdentity
            : group.find((c) => c.colorIdentity?.length)?.colorIdentity,
          oracleText: primary.oracleText || group.find((c) => c.oracleText)?.oracleText,
          legalities: primary.legalities || group.find((c) => c.legalities)?.legalities,
          cardmarketUrl: primary.cardmarketUrl || group.find((c) => c.cardmarketUrl)?.cardmarketUrl,
          edhrecUrl: primary.edhrecUrl || group.find((c) => c.edhrecUrl)?.edhrecUrl,
          image: primary.image || group.find((c) => c.image)?.image,
          imageBack: primary.imageBack || group.find((c) => c.imageBack)?.imageBack,
          tags: mergedTags,
          notes: mergedNotes || primary.notes,
          updatedAt: Date.now(),
        });
        const restIds = rest.map((r) => r.id);
        toUpsert.push(merged);
        toDelete.push(...restIds);
        opGroups.push({ upsertCards: [merged], deleteCardIds: restIds });
      }

      if (!toDelete.length) return 0;
      const delSet = new Set(toDelete);
      const upMap = new Map(toUpsert.map((u) => [u.id, u]));
      const affectedIds = new Set([...toDelete, ...toUpsert.map((u) => u.id)]);
      bumpMutationEpoch();
      const revs = bumpEntityRevisions(Array.from(affectedIds, (id) => `card:${id}`));
      const sessionId = activeVaultSessionId;

      set((st) => ({
        collection: st.collection
          .filter((c) => !delSet.has(c.id))
          .map((c) => upMap.get(c.id) || c),
      }));

      if (s.user) {
        let ok = false;
        beginStreamWrite('cards');
        try {
          await commitAtomicVaultOps(s.user.uid, { opGroups, alreadySanitized: true });
          ok = true;
        } catch (err) {
          if (activeVaultSessionId === sessionId) {
            if ((err as { partialCommit?: boolean })?.partialCommit) {
              // At least one Firestore batch already committed: reconcile with authoritative server state
              void get().forceCloudSync({ silent: true });
            } else {
              const rollbackIds = filterUnchangedRevisionIds('card:', revs);
              if (rollbackIds.size > 0) {
                set((st) => ({
                  collection: rollbackByIds(st.collection, rollbackIds, prevCollection),
                }));
              }
            }
          }
          get().addToast('Errore unione duplicati su Cloud. Riprova.', 'error');
          throw err;
        } finally {
          endStreamWrite('cards', sessionId, ok);
        }
      } else {
        syncDemoIfNeeded();
      }
      if (activeVaultSessionId !== sessionId) return toDelete.length;
      scheduleTodaySnapshot();
      trackActivity(
        'collection',
        'cards_merge_duplicates',
        `Uniti ${toDelete.length} duplicati in Collezione`
      );
      return toDelete.length;
    },

    applyTradeToCollection: async (given, received) => {
      const s = get();
      const prevCollection = s.collection;
      const now = Date.now();
      const givenByCardId = new Map<string, number>();
      for (const g of given) {
        const q = Math.max(0, Math.round(Number(g.qty) || 0));
        if (q > 0) {
          givenByCardId.set(g.cardId, (givenByCardId.get(g.cardId) || 0) + q);
        }
      }

      const deletedIdSet = new Set<string>();
      const changedById = new Map<string, CardRecord>();
      const workingCollection: CardRecord[] = [];

      for (const card of s.collection) {
        const qtyToGive = givenByCardId.get(card.id) || 0;
        if (qtyToGive <= 0) {
          workingCollection.push(card);
          continue;
        }
        const remaining = (card.qty || 1) - qtyToGive;
        if (remaining <= 0) {
          deletedIdSet.add(card.id);
        } else {
          const updated = sanitizeCardForFirestore({ ...card, qty: remaining, updatedAt: now });
          workingCollection.push(updated);
          changedById.set(updated.id, updated);
        }
      }

      if (received.length) {
        const existingIds = new Set(workingCollection.map((c) => c.id));
        const firstIndexByKey = new Map<string, number>();
        for (let i = 0; i < workingCollection.length; i++) {
          const k = getCardDedupKey(workingCollection[i]);
          if (!firstIndexByKey.has(k)) firstIndexByKey.set(k, i);
        }
        for (const r of received) {
          const safeQty = Math.max(1, Math.min(9999, Math.round(Number(r.qty) || 1)));
          const normalized: CardRecord = {
            ...r,
            id: generateId('card'),
            qty: safeQty,
            setCode: (r.setCode || '???').toUpperCase(),
            language: (r.language || 'IT').toUpperCase(),
            initialPrice: r.initialPrice ?? r.priceEur,
            addedAt: now,
            updatedAt: now,
          };
          const key = getCardDedupKey(normalized);
          const existingIdx = firstIndexByKey.get(key);
          if (existingIdx !== undefined) {
            const prev = workingCollection[existingIdx];
            const nextQty = Math.min(9999, prev.qty + safeQty);
            const prevInit = prev.initialPrice ?? prev.priceEur ?? 0;
            const incInit = normalized.initialPrice ?? normalized.priceEur ?? 0;
            const weightedInit =
              nextQty > 0
                ? Math.round(((prevInit * prev.qty + incInit * safeQty) / nextQty) * 100) / 100
                : prevInit;
            const merged = sanitizeCardForFirestore({
              ...prev,
              qty: nextQty,
              priceEur: !prev.priceLocked && normalized.priceEur > 0 ? normalized.priceEur : prev.priceEur,
              initialPrice: weightedInit,
              pricesSnapshot: !prev.priceLocked
                ? (normalized.pricesSnapshot || prev.pricesSnapshot)
                : prev.pricesSnapshot,
              scryfallId: prev.scryfallId || normalized.scryfallId,
              image: normalized.image || prev.image,
              imageBack: normalized.imageBack || prev.imageBack,
              tags: Array.from(new Set([...(prev.tags || []), ...(normalized.tags || [])])).slice(0, 50),
              notes: mergeDistinctNotes(prev.notes, normalized.notes),
              updatedAt: now,
            });
            workingCollection[existingIdx] = merged;
            changedById.set(merged.id, merged);
          } else {
            let freshId = normalized.id;
            while (existingIds.has(freshId) || deletedIdSet.has(freshId)) {
              freshId = generateId('card');
            }
            existingIds.add(freshId);
            const fresh = sanitizeCardForFirestore({ ...normalized, id: freshId });
            firstIndexByKey.set(key, workingCollection.length);
            workingCollection.push(fresh);
            changedById.set(fresh.id, fresh);
          }
        }
      }

      const affectedIds = new Set([...changedById.keys(), ...deletedIdSet]);
      bumpMutationEpoch();
      const revs = bumpEntityRevisions(Array.from(affectedIds, (id) => `card:${id}`));
      const sessionId = activeVaultSessionId;
      set({ collection: workingCollection });
      if (s.user) {
        let ok = false;
        beginStreamWrite('cards');
        try {
          await commitAtomicVaultOps(s.user.uid, {
            upsertCards: Array.from(changedById.values()),
            deleteCardIds: Array.from(deletedIdSet),
            alreadySanitized: true,
          });
          ok = true;
        } catch (err) {
          if (activeVaultSessionId === sessionId) {
            if ((err as { partialCommit?: boolean })?.partialCommit) {
              // Multi-batch trade partially committed: reconcile with authoritative server state
              void get().forceCloudSync({ silent: true });
              get().addToast(
                'Scambio salvato solo parzialmente su Cloud: sincronizzazione automatica in corso.',
                'warning'
              );
            } else {
              const rollbackIds = filterUnchangedRevisionIds('card:', revs);
              if (rollbackIds.size > 0) {
                set((st) => ({
                  collection: rollbackByIds(st.collection, rollbackIds, prevCollection),
                }));
              }
              get().addToast('Errore registrazione scambio su Cloud. Nessuna modifica salvata.', 'error');
            }
          }
          throw err;
        } finally {
          endStreamWrite('cards', sessionId, ok);
        }
      } else {
        syncDemoIfNeeded();
      }
      if (activeVaultSessionId !== sessionId) return;
      scheduleTodaySnapshot();
      trackActivity(
        'collection',
        'trade_apply',
        `Registrato scambio (-${given.length} / +${received.length})`
      );
    },

    saveMeta: async (patch, options) => {
      const s = get();
      // Never write partial updates to Firestore before remote meta has hydrated — THROW so callers don't show fake success toasts!
      if (s.user && !s.metaHydrated) {
        const msg = 'Profilo Cloud non ancora sincronizzato: attendi la connessione prima di salvare.';
        if (!options?.silent) s.addToast(msg, 'warning');
        throw new Error(msg);
      }
      const prevMeta = s.meta;
      const safePatch = sanitizeProfileMetaPatch(patch);
      const patchedKeys = Object.keys(safePatch) as Array<keyof UserProfileMeta>;
      bumpMutationEpoch();
      const metaRevs = bumpEntityRevisions(patchedKeys.map((k) => `meta:${k}`));
      const sessionId = activeVaultSessionId;
      const nextMeta: UserProfileMeta = {
        ...s.meta,
        ...safePatch,
        updatedAt: Date.now(),
      };
      set({ meta: nextMeta });
      if (s.user) {
        let ok = false;
        beginStreamWrite('meta');
        try {
          await saveProfileMetaPatch(s.user.uid, safePatch);
          ok = true;
        } catch (err) {
          if (activeVaultSessionId === sessionId) {
            // Targeted rollback of only the patched keys whose revision hasn't been superseded by a newer write
            set((st) => {
              const reverted = { ...st.meta };
              let anyReverted = false;
              for (const k of patchedKeys) {
                if (entityMutationRevisions.get(`meta:${k}`) === metaRevs.get(`meta:${k}`)) {
                  (reverted as Record<string, unknown>)[k] = prevMeta[k];
                  anyReverted = true;
                }
              }
              return anyReverted ? { meta: reverted } : {};
            });
          }
          if (!options?.silent) get().addToast('Errore salvataggio profilo su Cloud.', 'error');
          throw err;
        } finally {
          endStreamWrite('meta', sessionId, ok);
        }
      } else {
        syncDemoIfNeeded();
      }
    },

    setNickname: async (nickname) => {
      const clean = nickname.trim();
      if (!clean) return;
      const sessionId = activeVaultSessionId;
      await get().saveMeta({ displayName: clean, nicknameConfirmed: true });
      if (activeVaultSessionId !== sessionId) return;
      try {
        await updateAuthDisplayName(clean);
      } catch {
        // Non-fatal: Firestore profile meta is already saved
      }
      const latest = get();
      const currentUser = latest.user;
      if (currentUser?.emailVerified && activeVaultSessionId === sessionId) {
        void import('../lib/friendsService')
          .then((m) => m.syncFriendDisplayName(currentUser.uid, clean))
          .catch(() => {});
        const publishedDecks = latest.decks.filter((d) => d.isPublic && d.shareId);
        if (publishedDecks.length > 0) {
          void Promise.allSettled(
            publishedDecks.map((d) => syncPublicDeckShareOnly(currentUser.uid, clean, d))
          );
        }
      }
      get().addToast(`Nickname impostato: ${clean}`, 'success');
      trackActivity('profile', 'nickname_change', 'Nickname aggiornato');
    },

    setTelemetryConsent: async (enabled) => {
      const s = get();
      const sessionId = activeVaultSessionId;
      const next = Boolean(enabled);
      // On opt-out, halt all runtime presence/activity writes BEFORE persisting meta so no in-flight write races cleanup
      if (!next) {
        setTelemetryConsentRuntime(false);
      }
      try {
        await s.saveMeta({
          telemetryConsent: next,
          telemetryConsentUpdatedAt: Date.now(),
        });
      } catch (err) {
        if (!next && activeVaultSessionId === sessionId) {
          setTelemetryConsentRuntime(Boolean(get().meta.telemetryConsent));
        }
        throw err;
      }
      if (activeVaultSessionId !== sessionId) return;
      setTelemetryConsentRuntime(next);
      let cleanupWarning = false;
      if (!next && s.user) {
        try {
          await deleteOwnUserPresence(s.user.uid);
        } catch (err) {
          console.error('[ArcaneVault Telemetry Cleanup Error: presence]', err);
          cleanupWarning = true;
        }
        // GDPR Art. 7(3) instant erasure of own diagnostic logs on Firebase Spark Free Plan
        try {
          await deleteOwnActivityLogs(s.user.uid);
        } catch (err) {
          console.error('[ArcaneVault Telemetry Cleanup Error: activity_logs]', err);
          cleanupWarning = true;
        }
      }
      if (activeVaultSessionId !== sessionId) return;
      if (!next && cleanupWarning) {
        get().addToast(
          'Diagnostica disattivata, ma la rimozione immediata di alcuni log Cloud non è riuscita. Riprova quando sei online.',
          'warning'
        );
      } else {
        get().addToast(
          next
            ? 'Diagnostica e presenza live attivate.'
            : 'Diagnostica disattivata: presenza e log diagnostici rimossi.',
          'info'
        );
      }
    },

    deleteUserAccount: async (password?: string) => {
      const s = get();
      if (!s.user) {
        throw new Error('Devi essere autenticato per eliminare l’account.');
      }
      // Step 1: Force fresh re-authentication BEFORE detaching listeners or wiping ANY Firestore data
      await reauthenticateCurrentUser(password);

      const uid = s.user.uid;
      const shareIds = s.decks
        .map((d) => d.shareId)
        .filter((id): id is string => Boolean(id));

      // Notify all other open tabs of this account to stop listeners/telemetry immediately before deletion starts
      broadcastSessionEvent('account-deleting', uid);
      activeCriticalOpsCount++;

      const prevUnsub = s._unsubscribeVault;
      if (prevUnsub) prevUnsub();
      const deleteSession = ++activeVaultSessionId;
      clearAllSyncGuards();
      resetStreamSyncState();
      cancelPendingSnapshotTimer();
      set({ _unsubscribeVault: null });

      setTelemetryConsentRuntime(false);
      getLoadedFriendsStore()?.getState().stopListening();
      void import('./useArenaStore')
        .then((m) => {
          if (activeVaultSessionId === deleteSession) m.useArenaStore.getState().reset();
        })
        .catch(() => {});
      let startedDestructiveWipe = false;
      let wipedFirestoreData = false;
      try {
        // Flip flag BEFORE the first Firestore delete so partial failure can NEVER re-attach subscribeUserVault
        // and resurrect a blank meta/profile document!
        startedDestructiveWipe = true;
        // Erase own diagnostic logs on Spark plan before deleting Auth user (do NOT swallow permission/network errors)
        await deleteOwnActivityLogs(uid);
        const { deleteUserSocialData } = await import('../lib/friendsService');
        await deleteUserSocialData(uid);
        await deleteUserProfileAndAccountData(uid, shareIds);
        wipedFirestoreData = true;
        await deleteCurrentAuthUser();
      } catch (err) {
        if (!startedDestructiveWipe && auth.currentUser) {
          get().setAuthUser(auth.currentUser);
          throw err;
        }
        // Destructive wipe already started or completed: scrub local memory/caches without resurrecting meta/profile
        // and keep `user` so the user can immediately retry "Elimina account" to finalize deletion.
        cleanupClientSessionCaches();
        await clearFirestoreLocalCacheBestEffort();
        set({
          metaHydrated: false,
          syncStatus: 'idle',
          syncFromCache: false,
          syncHasPendingWrites: false,
          lastServerSyncAt: null,
          meta: DEFAULT_PROFILE_META(),
          collection: [],
          wishlist: [],
          decks: [],
          toasts: [],
          _unsubscribeVault: null,
        });
        const code = (err as { code?: string })?.code || '';
        const finalMsg = wipedFirestoreData
          ? code === 'auth/requires-recent-login'
            ? 'Tutti i dati Cloud del tuo Vault sono già stati eliminati, ma la sessione di autenticazione è scaduta prima di rimuovere le credenziali. Ripeti subito "Elimina account" (o riesegui il login e riprova) per completare la chiusura dell’account.'
            : 'Tutti i dati Cloud del tuo Vault sono già stati eliminati, ma la rimozione finale delle credenziali Auth non è riuscita. Ripeti "Elimina account" per completare la cancellazione.'
          : 'Eliminazione dei dati Cloud interrotta prima del completamento. Verifica la connessione e ripeti subito "Elimina account" per completare la rimozione.';
        const wrapped = new Error(finalMsg) as Error & { code?: string };
        if (code) wrapped.code = code;
        throw wrapped;
      } finally {
        activeCriticalOpsCount = Math.max(0, activeCriticalOpsCount - 1);
      }
      broadcastSessionEvent('account-deleted', uid);
      cleanupClientSessionCaches();
      await clearFirestoreLocalCacheBestEffort();

      set({
        authReady: true,
        emailVerified: false,
        metaHydrated: false,
        user: null,
        isDemo: false,
        syncStatus: 'idle',
        syncFromCache: false,
        syncHasPendingWrites: false,
        lastServerSyncAt: null,
        manualSyncRunning: false,
        priceSyncRunning: false,
        priceSyncProgress: '',
        syncError: null,
        meta: DEFAULT_PROFILE_META(),
        collection: [],
        wishlist: [],
        decks: [],
        toasts: [],
        _unsubscribeVault: null,
      });
    },

    addAlbum: async (album) => {
      const s = get();
      if (s.meta.albums.length >= 100) {
        s.addToast('Hai raggiunto il limite massimo di 100 album.', 'warning');
        throw new Error('Limite massimo di 100 album raggiunto.');
      }
      const rawParent = typeof album.parentId === 'string' ? album.parentId.trim() : '';
      const validParentId =
        rawParent && s.meta.albums.some((a) => a.id === rawParent) ? rawParent : undefined;
      const created: Album = {
        ...album,
        id: generateId('album'),
        name: (album.name || 'Album').trim().slice(0, 80) || 'Album',
        description: album.description?.trim().slice(0, 300) || undefined,
        ...(validParentId ? { parentId: validParentId } : { parentId: undefined }),
        createdAt: Date.now(),
      };
      if (!created.parentId) delete created.parentId;
      await s.saveMeta({ albums: sanitizeParentLinks([...s.meta.albums, created]) });
      trackActivity('collection', 'album_create', 'Creato nuovo album');
      return created;
    },

    updateAlbum: async (album) => {
      const s = get();
      const rawParent = typeof album.parentId === 'string' ? album.parentId.trim() : '';
      const safeParent =
        rawParent &&
        s.meta.albums.some((a) => a.id === rawParent) &&
        !wouldCreateFolderCycle(s.meta.albums, album.id, rawParent)
          ? rawParent
          : undefined;
      const normalized: Album = {
        ...album,
        name: (album.name || 'Album').trim().slice(0, 80) || 'Album',
        description: album.description?.trim().slice(0, 300) || undefined,
      };
      if (safeParent) normalized.parentId = safeParent;
      else delete normalized.parentId;
      await s.saveMeta({
        albums: sanitizeParentLinks(s.meta.albums.map((a) => (a.id === album.id ? normalized : a))),
      });
    },

    clearAlbumCards: async (albumId) => {
      const s = get();
      const ids = s.collection.filter((c) => c.albumId === albumId).map((c) => c.id);
      if (ids.length) await s.deleteCards(ids);
    },

    deleteAlbum: async (albumId) => {
      const sessionId = activeVaultSessionId;
      const s = get();
      if (s.meta.albums.length <= 1) {
        s.addToast('Devi mantenere almeno un album.', 'warning');
        return;
      }
      const { remaining: remainingAlbums, fallbackParentId } = removeFolderAndReparentChildren(
        s.meta.albums,
        albumId
      );
      // Privacy guard FIRST: if the deleted album was shared as Friends Trade Binder, disable sharing
      // BEFORE removing the album so FriendsSyncTracker can NEVER publish another album (like album_main)!
      const fState = getLoadedFriendsStore()?.getState();
      const wasSharedTradeAlbum = Boolean(
        s.user?.emailVerified && fState?.myProfile?.tradeBinderAlbumId === albumId
      );
      if (wasSharedTradeAlbum && s.user && fState) {
        const wasSharing = Boolean(fState.myProfile?.shareTradeBinder);
        const nextTradeAlbumId = remainingAlbums[0]?.id || 'album_trades';
        try {
          await fState.updatePrivacy({
            uid: s.user.uid,
            displayName: s.meta.displayName,
            patch: {
              tradeBinderAlbumId: nextTradeAlbumId,
              ...(wasSharing ? { shareTradeBinder: false } : {}),
            },
            collection: s.collection,
            wishlist: s.wishlist,
            decks: s.decks,
            albums: remainingAlbums,
          });
          if (wasSharing && activeVaultSessionId === sessionId) {
            get().addToast(
              'Condivisione Trade Binder disattivata per privacy dopo l’eliminazione dell’album: seleziona un nuovo album in Amici.',
              'warning'
            );
          }
        } catch {
          if (wasSharing) {
            throw new Error(
              'Impossibile disattivare la condivisione del Trade Binder online. Riprova quando sei connesso per proteggere la privacy.'
            );
          }
        }
        if (activeVaultSessionId !== sessionId) return;
      }
      const curState = get();
      const { remaining: preMoveRemaining, fallbackParentId: latestFallbackParentId } =
        removeFolderAndReparentChildren(curState.meta.albums, albumId);
      const fallbackId =
        latestFallbackParentId ||
        fallbackParentId ||
        preMoveRemaining[0]?.id ||
        DEFAULT_ALBUMS[0].id;
      const affectedIds = curState.collection.filter((c) => c.albumId === albumId).map((c) => c.id);
      if (affectedIds.length) {
        await curState.moveCardsToAlbum(affectedIds, fallbackId);
        if (activeVaultSessionId !== sessionId) return;
      }
      // Clear linkedAlbumId on any decks that pointed to the deleted album
      const decksToUnlink = get().decks.filter((d) => d.linkedAlbumId === albumId);
      if (decksToUnlink.length) {
        const unlinked = decksToUnlink.map((d) => ({
          ...d,
          linkedAlbumId: undefined,
          updatedAt: Date.now(),
        }));
        const unlinkedById = new Map(unlinked.map((d) => [d.id, d]));
        for (const d of unlinked) {
          deckSaveRevisions.set(d.id, (deckSaveRevisions.get(d.id) || 0) + 1);
        }
        bumpMutationEpoch();
        set((st) => ({
          decks: st.decks.map((d) => unlinkedById.get(d.id) || d),
        }));
        if (get().user) {
          beginStreamWrite('decks');
          try {
            await upsertDecksBatch(get().user!.uid, unlinked);
          } catch {
            // Non-blocking: album removal still proceeds safely
          } finally {
            endStreamWrite('decks', sessionId);
          }
        } else {
          syncDemoIfNeeded();
        }
        if (activeVaultSessionId !== sessionId) return;
      }
      // Recompute fresh remaining albums right before saveMeta so concurrent album additions/deletions aren't clobbered
      const { remaining: freshRemaining } = removeFolderAndReparentChildren(
        get().meta.albums,
        albumId
      );
      if (freshRemaining.length === 0) {
        get().addToast('Devi mantenere almeno un album.', 'warning');
        return;
      }
      await get().saveMeta({ albums: freshRemaining });
    },

    addWishlistMeta: async (wl) => {
      const s = get();
      if (s.meta.wishlists.length >= 100) {
        s.addToast('Hai raggiunto il limite massimo di 100 wishlist.', 'warning');
        throw new Error('Limite massimo di 100 wishlist raggiunto.');
      }
      const created: WishlistMeta = {
        ...wl,
        id: generateId('wl'),
        name: (wl.name || 'Wishlist').trim().slice(0, 80) || 'Wishlist',
        description: wl.description?.trim().slice(0, 300) || undefined,
        createdAt: Date.now(),
      };
      await s.saveMeta({ wishlists: [...s.meta.wishlists, created] });
      return created;
    },

    updateWishlistMeta: async (wl) => {
      const s = get();
      await s.saveMeta({
        wishlists: s.meta.wishlists.map((w) => (w.id === wl.id ? wl : w)),
      });
    },

    deleteWishlistMeta: async (wishlistId) => {
      const s = get();
      if (s.meta.wishlists.length <= 1) {
        s.addToast('Devi mantenere almeno una wishlist.', 'warning');
        return;
      }
      const prevWishlist = s.wishlist;
      const fallback = s.meta.wishlists.find((w) => w.id !== wishlistId) || DEFAULT_WISHLISTS[0];
      const affected = s.wishlist
        .filter((i) => i.wishlistId === wishlistId)
        .map((i) => sanitizeWishlistForFirestore({ ...i, wishlistId: fallback.id }));
      const affectedIds = new Set(affected.map((i) => i.id));
      bumpMutationEpoch();
      const revs = bumpEntityRevisions(Array.from(affectedIds, (id) => `wish:${id}`));
      const sessionId = activeVaultSessionId;
      set((st) => ({
        wishlist: st.wishlist.map((i) =>
          i.wishlistId === wishlistId ? { ...i, wishlistId: fallback.id } : i
        ),
      }));
      if (s.user && affected.length) {
        beginStreamWrite('wishlist');
        try {
          await upsertWishlistBatch(s.user.uid, affected, undefined, { alreadySanitized: true });
        } catch (err) {
          if (activeVaultSessionId === sessionId) {
            const rollbackIds = filterUnchangedRevisionIds('wish:', revs);
            if (rollbackIds.size > 0) {
              set((st) => ({
                wishlist: rollbackByIds(st.wishlist, rollbackIds, prevWishlist),
              }));
            }
          }
          get().addToast('Errore spostamento carte della wishlist su Cloud.', 'error');
          throw err;
        } finally {
          endStreamWrite('wishlist', sessionId);
        }
      }
      if (activeVaultSessionId !== sessionId) return;
      const freshRemainingWishlists = get().meta.wishlists.filter((w) => w.id !== wishlistId);
      if (freshRemainingWishlists.length === 0) {
        get().addToast('Devi mantenere almeno una wishlist.', 'warning');
        return;
      }
      await get().saveMeta({ wishlists: freshRemainingWishlists });
    },

    addDeckFolder: async (folder, assignDeckIds) => {
      const s = get();
      const sessionId = activeVaultSessionId;
      if (s.meta.deckFolders.length >= 100) {
        s.addToast('Hai raggiunto il limite massimo di 100 cartelle mazzi.', 'warning');
        throw new Error('Limite massimo di 100 cartelle raggiunto.');
      }
      const rawParent = typeof folder.parentId === 'string' ? folder.parentId.trim() : '';
      const validParentId =
        rawParent && s.meta.deckFolders.some((f) => f.id === rawParent) ? rawParent : undefined;
      const created: DeckFolder = {
        ...folder,
        id: generateId('folder'),
        name: (folder.name || 'Cartella').trim().slice(0, 80) || 'Cartella',
        description: folder.description?.trim().slice(0, 300) || undefined,
        ...(validParentId ? { parentId: validParentId } : {}),
      };
      if (!created.parentId) delete created.parentId;
      await s.saveMeta({ deckFolders: sanitizeParentLinks([...s.meta.deckFolders, created]) });
      if (activeVaultSessionId !== sessionId) return created;
      if (assignDeckIds && assignDeckIds.length > 0) {
        const latest = get();
        const prevDecks = latest.decks;
        const assignSet = new Set(assignDeckIds);
        const changedDecks: DeckRecord[] = [];
        const nextDecks = latest.decks.map((d) => {
          if (!assignSet.has(d.id) || d.folderId === created.id) return d;
          const u = { ...d, folderId: created.id, updatedAt: Date.now() };
          changedDecks.push(u);
          return u;
        });
        if (changedDecks.length) {
          const deckRevs = new Map<string, number>();
          for (const d of changedDecks) {
            const r = (deckSaveRevisions.get(d.id) || 0) + 1;
            deckSaveRevisions.set(d.id, r);
            deckRevs.set(d.id, r);
          }
          bumpMutationEpoch();
          set({ decks: nextDecks });
          if (latest.user) {
            beginStreamWrite('decks');
            try {
              await upsertDecksBatch(latest.user.uid, changedDecks);
            } catch (err) {
              if (activeVaultSessionId === sessionId) {
                const rollbackIds = new Set<string>();
                for (const [id, r] of deckRevs) {
                  if (deckSaveRevisions.get(id) === r) rollbackIds.add(id);
                }
                if (rollbackIds.size > 0) {
                  set((st) => ({
                    decks: rollbackByIds(st.decks, rollbackIds, prevDecks),
                  }));
                }
              }
              get().addToast('Errore assegnazione mazzi alla nuova cartella su Cloud.', 'error');
              throw err;
            } finally {
              endStreamWrite('decks', sessionId);
            }
          } else {
            syncDemoIfNeeded();
          }
        }
      }
      return created;
    },

    updateDeckFolder: async (folder, assignDeckIds) => {
      const s = get();
      const sessionId = activeVaultSessionId;
      const rawParent = typeof folder.parentId === 'string' ? folder.parentId.trim() : '';
      const safeParent =
        rawParent &&
        s.meta.deckFolders.some((f) => f.id === rawParent) &&
        !wouldCreateFolderCycle(s.meta.deckFolders, folder.id, rawParent)
          ? rawParent
          : undefined;
      const normalized: DeckFolder = {
        ...folder,
        name: (folder.name || 'Cartella').trim().slice(0, 80) || 'Cartella',
        description: folder.description?.trim().slice(0, 300) || undefined,
      };
      if (safeParent) normalized.parentId = safeParent;
      else delete normalized.parentId;
      await s.saveMeta({
        deckFolders: sanitizeParentLinks(
          s.meta.deckFolders.map((f) => (f.id === folder.id ? normalized : f))
        ),
      });
      if (activeVaultSessionId !== sessionId) return;
      if (assignDeckIds) {
        // Read latest decks after saveMeta completes
        const latest = get();
        const prevDecks = latest.decks;
        const assignSet = new Set(assignDeckIds);
        const changedDecks: DeckRecord[] = [];
        const nextDecks = latest.decks.map((d) => {
          const shouldHave = assignSet.has(d.id);
          const hasNow = d.folderId === folder.id;
          if (shouldHave && !hasNow) {
            const u = { ...d, folderId: folder.id, updatedAt: Date.now() };
            changedDecks.push(u);
            return u;
          }
          if (!shouldHave && hasNow) {
            const u = { ...d, folderId: undefined, updatedAt: Date.now() };
            changedDecks.push(u);
            return u;
          }
          return d;
        });
        if (changedDecks.length) {
          const deckRevs = new Map<string, number>();
          for (const d of changedDecks) {
            const r = (deckSaveRevisions.get(d.id) || 0) + 1;
            deckSaveRevisions.set(d.id, r);
            deckRevs.set(d.id, r);
          }
          bumpMutationEpoch();
          set({ decks: nextDecks });
          if (latest.user) {
            beginStreamWrite('decks');
            try {
              await upsertDecksBatch(latest.user.uid, changedDecks);
            } catch (err) {
              if (activeVaultSessionId === sessionId) {
                const rollbackIds = new Set<string>();
                for (const [id, r] of deckRevs) {
                  if (deckSaveRevisions.get(id) === r) rollbackIds.add(id);
                }
                if (rollbackIds.size > 0) {
                  set((st) => ({
                    decks: rollbackByIds(st.decks, rollbackIds, prevDecks),
                  }));
                }
              }
              get().addToast('Errore aggiornamento cartella mazzi su Cloud.', 'error');
              throw err;
            } finally {
              endStreamWrite('decks', sessionId);
            }
          } else {
            syncDemoIfNeeded();
          }
        }
      }
    },

    deleteDeckFolder: async (folderId) => {
      const s = get();
      const { fallbackParentId } = removeFolderAndReparentChildren(s.meta.deckFolders, folderId);
      const prevDecks = s.decks;
      const changed: DeckRecord[] = [];
      const nextDecks = s.decks.map((d) => {
        if (d.folderId !== folderId) return d;
        const u = { ...d, folderId: fallbackParentId, updatedAt: Date.now() };
        changed.push(u);
        return u;
      });
      const sessionId = activeVaultSessionId;
      if (changed.length) {
        const deckRevs = new Map<string, number>();
        for (const d of changed) {
          const r = (deckSaveRevisions.get(d.id) || 0) + 1;
          deckSaveRevisions.set(d.id, r);
          deckRevs.set(d.id, r);
        }
        bumpMutationEpoch();
        set({ decks: nextDecks });
        if (s.user) {
          beginStreamWrite('decks');
          try {
            await upsertDecksBatch(s.user.uid, changed);
          } catch (err) {
            if (activeVaultSessionId === sessionId) {
              const rollbackIds = new Set<string>();
              for (const [id, r] of deckRevs) {
                if (deckSaveRevisions.get(id) === r) rollbackIds.add(id);
              }
              if (rollbackIds.size > 0) {
                set((st) => ({
                  decks: rollbackByIds(st.decks, rollbackIds, prevDecks),
                }));
              }
            }
            get().addToast('Errore rimozione cartella mazzi su Cloud.', 'error');
            throw err;
          } finally {
            endStreamWrite('decks', sessionId);
          }
        }
      }
      if (activeVaultSessionId !== sessionId) return;
      const { remaining: freshRemaining } = removeFolderAndReparentChildren(
        get().meta.deckFolders,
        folderId
      );
      await get().saveMeta({ deckFolders: freshRemaining });
      syncDemoIfNeeded();
    },

    recordValueSnapshot: async () => {
      await bumpTodaySnapshot();
    },

    recordMatchHistory: async (entry) => {
      const s = get();
      const created: MatchHistoryEntry = {
        ...entry,
        id: generateId('match'),
      };
      const prev = Array.isArray(s.meta.matchHistory) ? s.meta.matchHistory : [];
      await s.saveMeta({ matchHistory: [created, ...prev].slice(0, 200) });
      s.addToast(`Partita registrata! Vincitore: ${entry.winnerName}`, 'success');
      trackActivity(
        'companion',
        'match_record',
        `Partita registrata (${entry.players?.length || 0} giocatori)`,
        entry.format
      );
    },

    deleteMatchHistory: async (matchId) => {
      const s = get();
      const prev = Array.isArray(s.meta.matchHistory) ? s.meta.matchHistory : [];
      await s.saveMeta({ matchHistory: prev.filter((m) => m.id !== matchId) });
      s.addToast('Partita rimossa dallo storico', 'info');
    },

    addWishlistItem: async (raw) => {
      const s = get();
      const prevWishlist = s.wishlist;
      const safeQty = Math.max(1, Math.min(9999, Math.round(Number(raw.qty) || 1)));
      const wlId = raw.wishlistId || s.meta.wishlists[0]?.id || 'wish_main';
      const cond = raw.condition || 'NM';
      const lang = (raw.language || 'IT').toUpperCase();
      const cn = (raw.collectorNumber || '').trim().toLowerCase();
      const existing = s.wishlist.find(
        (w) =>
          w.wishlistId === wlId &&
          normalizeCardName(w.name) === normalizeCardName(raw.name) &&
          (w.setCode || '').toUpperCase() === (raw.setCode || '').toUpperCase() &&
          (w.collectorNumber || '').trim().toLowerCase() === cn &&
          Boolean(w.foil) === Boolean(raw.foil) &&
          (w.condition || 'NM') === cond &&
          (w.language || 'IT').toUpperCase() === lang
      );

      let target: WishlistRecord;
      if (existing) {
        target = sanitizeWishlistForFirestore({
          ...existing,
          qty: Math.min(9999, (existing.qty || 1) + safeQty),
          priceEur: !existing.priceLocked && raw.priceEur > 0 ? raw.priceEur : existing.priceEur,
          targetPriceEur: raw.targetPriceEur ?? existing.targetPriceEur,
          pricesSnapshot: !existing.priceLocked ? (raw.pricesSnapshot || existing.pricesSnapshot) : existing.pricesSnapshot,
          scryfallId: existing.scryfallId || raw.scryfallId,
          image: raw.image || existing.image,
          imageBack: raw.imageBack || existing.imageBack,
          tags: Array.from(new Set([...(existing.tags || []), ...(raw.tags || [])])).slice(0, 50),
          notes: mergeDistinctNotes(existing.notes, raw.notes),
        });
        set((st) => ({
          wishlist: st.wishlist.map((w) => (w.id === existing.id ? target : w)),
        }));
      } else {
        target = sanitizeWishlistForFirestore({
          ...raw,
          qty: safeQty,
          id: generateId('wish'),
          wishlistId: wlId,
          initialPrice: raw.initialPrice ?? raw.priceEur,
          condition: cond,
          language: lang,
          addedAt: Date.now(),
        });
        set((st) => ({ wishlist: [target, ...st.wishlist] }));
      }

      bumpMutationEpoch();
      const revs = bumpEntityRevisions([`wish:${target.id}`]);
      const sessionId = activeVaultSessionId;
      if (s.user) {
        beginStreamWrite('wishlist');
        try {
          await upsertWishlistItem(s.user.uid, target, { alreadySanitized: true });
        } catch (err) {
          if (activeVaultSessionId === sessionId) {
            const rollbackIds = filterUnchangedRevisionIds('wish:', revs);
            if (rollbackIds.size > 0) {
              set((st) => ({
                wishlist: rollbackByIds(st.wishlist, rollbackIds, prevWishlist),
              }));
            }
          }
          get().addToast('Errore salvataggio wishlist su Cloud.', 'error');
          throw err;
        } finally {
          endStreamWrite('wishlist', sessionId);
        }
      } else {
        syncDemoIfNeeded();
      }
      trackActivity(
        'wishlist',
        'wishlist_add',
        `Aggiunta carta in Wishlist (x${safeQty})`
      );
    },

    addWishlistBulk: async (items, onProgress) => {
      const s = get();
      if (!items.length) return;
      const now = Date.now();
      const prevWishlist = s.wishlist;
      const nextWishlist = [...s.wishlist];
      const existingIds = new Set(nextWishlist.map((w) => w.id));
      const firstIndexByKey = new Map<string, number>();
      const makeKey = (w: Pick<WishlistRecord, 'wishlistId' | 'name' | 'setCode' | 'collectorNumber' | 'foil' | 'condition' | 'language'>) =>
        `${w.wishlistId || 'wish_main'}|${normalizeCardName(w.name)}|${(w.setCode || '').toUpperCase()}|${(w.collectorNumber || '').trim().toLowerCase()}|${w.foil ? 1 : 0}|${w.condition || 'NM'}|${(w.language || 'IT').toUpperCase()}`;
      for (let i = 0; i < nextWishlist.length; i++) {
        const k = makeKey(nextWishlist[i]);
        if (!firstIndexByKey.has(k)) firstIndexByKey.set(k, i);
      }
      const changedById = new Map<string, WishlistRecord>();
      for (const inc of items) {
        const safeQty = Math.max(1, Math.min(9999, Math.round(Number(inc.qty) || 1)));
        const k = makeKey(inc);
        const existingIdx = firstIndexByKey.get(k);
        if (existingIdx !== undefined) {
          const prev = nextWishlist[existingIdx];
          const merged = sanitizeWishlistForFirestore({
            ...prev,
            qty: Math.min(9999, (prev.qty || 1) + safeQty),
            priceEur: !prev.priceLocked && inc.priceEur > 0 ? inc.priceEur : prev.priceEur,
            targetPriceEur: inc.targetPriceEur ?? prev.targetPriceEur,
            pricesSnapshot: !prev.priceLocked ? (inc.pricesSnapshot || prev.pricesSnapshot) : prev.pricesSnapshot,
            scryfallId: prev.scryfallId || inc.scryfallId,
            image: inc.image || prev.image,
            imageBack: inc.imageBack || prev.imageBack,
            tags: Array.from(new Set([...(prev.tags || []), ...(inc.tags || [])])).slice(0, 50),
            notes: mergeDistinctNotes(prev.notes, inc.notes),
          });
          nextWishlist[existingIdx] = merged;
          changedById.set(merged.id, merged);
        } else {
          const candidateId = inc.id ? sanitizeFirestoreDocId(inc.id, 'wish') : '';
          const freshId = candidateId && !existingIds.has(candidateId) ? candidateId : generateId('wish');
          existingIds.add(freshId);
          const fresh = sanitizeWishlistForFirestore({
            ...inc,
            id: freshId,
            qty: safeQty,
            addedAt: inc.addedAt || now,
          });
          firstIndexByKey.set(k, nextWishlist.length);
          nextWishlist.push(fresh);
          changedById.set(fresh.id, fresh);
        }
      }
      const affectedIds = new Set(changedById.keys());
      bumpMutationEpoch();
      const revs = bumpEntityRevisions(Array.from(affectedIds, (id) => `wish:${id}`));
      const sessionId = activeVaultSessionId;
      set({ wishlist: nextWishlist });
      if (s.user) {
        beginStreamWrite('wishlist');
        try {
          await upsertWishlistBatch(s.user.uid, Array.from(changedById.values()), onProgress, {
            alreadySanitized: true,
          });
        } catch (err) {
          if (activeVaultSessionId === sessionId) {
            const rollbackIds = filterUnchangedRevisionIds('wish:', revs);
            if (rollbackIds.size > 0) {
              set((st) => ({
                wishlist: rollbackByIds(st.wishlist, rollbackIds, prevWishlist),
              }));
            }
          }
          get().addToast('Errore salvataggio wishlist su Cloud.', 'error');
          throw err;
        } finally {
          endStreamWrite('wishlist', sessionId);
        }
      } else {
        onProgress?.(changedById.size, changedById.size);
        syncDemoIfNeeded();
      }
    },

    updateWishlistItem: async (item) => {
      const s = get();
      const prevWishlist = s.wishlist;
      const safeItem = sanitizeWishlistForFirestore(item);
      bumpMutationEpoch();
      const revs = bumpEntityRevisions([`wish:${safeItem.id}`]);
      const sessionId = activeVaultSessionId;
      set((st) => ({
        wishlist: st.wishlist.map((w) => (w.id === safeItem.id ? safeItem : w)),
      }));
      if (s.user) {
        beginStreamWrite('wishlist');
        try {
          await upsertWishlistItem(s.user.uid, safeItem, { alreadySanitized: true });
        } catch (err) {
          if (activeVaultSessionId === sessionId) {
            const rollbackIds = filterUnchangedRevisionIds('wish:', revs);
            if (rollbackIds.size > 0) {
              set((st) => ({
                wishlist: rollbackByIds(st.wishlist, rollbackIds, prevWishlist),
              }));
            }
          }
          get().addToast('Errore aggiornamento wishlist su Cloud.', 'error');
          throw err;
        } finally {
          endStreamWrite('wishlist', sessionId);
        }
      } else {
        syncDemoIfNeeded();
      }
    },

    deleteWishlistItem: async (itemId) => {
      const s = get();
      const prevWishlist = s.wishlist;
      bumpMutationEpoch();
      const revs = bumpEntityRevisions([`wish:${itemId}`]);
      const sessionId = activeVaultSessionId;
      set((st) => ({ wishlist: st.wishlist.filter((w) => w.id !== itemId) }));
      if (s.user) {
        beginStreamWrite('wishlist');
        try {
          await deleteWishlistItem(s.user.uid, itemId);
        } catch (err) {
          if (activeVaultSessionId === sessionId) {
            const rollbackIds = filterUnchangedRevisionIds('wish:', revs);
            if (rollbackIds.size > 0) {
              set((st) => ({
                wishlist: rollbackByIds(st.wishlist, rollbackIds, prevWishlist),
              }));
            }
          }
          get().addToast('Errore eliminazione carta dalla wishlist.', 'error');
          throw err;
        } finally {
          endStreamWrite('wishlist', sessionId);
        }
      } else {
        syncDemoIfNeeded();
      }
      trackActivity('wishlist', 'wishlist_delete', 'Rimossa carta dalla Wishlist');
    },

    deleteWishlistBatch: async (itemIds) => {
      const s = get();
      if (!itemIds.length) return;
      const prevWishlist = s.wishlist;
      const idSet = new Set(itemIds);
      bumpMutationEpoch();
      const revs = bumpEntityRevisions(Array.from(idSet, (id) => `wish:${id}`));
      const sessionId = activeVaultSessionId;
      set((st) => ({ wishlist: st.wishlist.filter((w) => !idSet.has(w.id)) }));
      if (s.user) {
        beginStreamWrite('wishlist');
        try {
          await deleteWishlistBatch(s.user.uid, Array.from(idSet));
        } catch (err) {
          if (activeVaultSessionId === sessionId) {
            const rollbackIds = filterUnchangedRevisionIds('wish:', revs);
            if (rollbackIds.size > 0) {
              set((st) => ({
                wishlist: rollbackByIds(st.wishlist, rollbackIds, prevWishlist),
              }));
            }
          }
          get().addToast('Errore eliminazione massiva dalla wishlist.', 'error');
          throw err;
        } finally {
          endStreamWrite('wishlist', sessionId);
        }
      } else {
        syncDemoIfNeeded();
      }
      trackActivity(
        'wishlist',
        'wishlist_bulk_delete',
        `Rimosse ${idSet.size} carte dalla Wishlist`
      );
    },

    clearWishlist: async (wishlistId) => {
      const s = get();
      const ids =
        !wishlistId || wishlistId === 'ALL'
          ? s.wishlist.map((w) => w.id)
          : s.wishlist.filter((w) => w.wishlistId === wishlistId).map((w) => w.id);
      if (!ids.length) return 0;
      await get().deleteWishlistBatch(ids);
      return ids.length;
    },

    moveWishlistItemsToCollectionBulk: async (itemIds, albumId, options) => {
      const s = get();
      if (!itemIds.length) return 0;
      const idSet = new Set(itemIds);
      const selected = s.wishlist.filter((w) => idSet.has(w.id));
      if (!selected.length) return 0;
      const removeFromWishlist = options?.removeFromWishlist !== false;
      const targetAlbumId = albumId || s.meta.albums[0]?.id || 'album_main';
      const now = Date.now();
      const prevCollection = s.collection;
      const prevWishlist = s.wishlist;
      const nextCollection = [...s.collection];
      const existingIds = new Set(nextCollection.map((c) => c.id));
      const firstIndexByKey = new Map<string, number>();
      for (let i = 0; i < nextCollection.length; i++) {
        const k = getCardDedupKey(nextCollection[i]);
        if (!firstIndexByKey.has(k)) firstIndexByKey.set(k, i);
      }
      const changedCardsById = new Map<string, CardRecord>();

      for (const item of selected) {
        const safeQty = Math.max(1, Math.min(9999, Math.round(Number(item.qty) || 1)));
        const incoming: CardRecord = {
          id: generateId('card'),
          scryfallId: item.scryfallId,
          name: item.name,
          printedName: item.printedName,
          setCode: (item.setCode || '???').toUpperCase(),
          setName: item.setName,
          collectorNumber: item.collectorNumber,
          rarity: item.rarity,
          typeLine: item.typeLine,
          manaCost: item.manaCost,
          cmc: item.cmc,
          colors: item.colors,
          colorIdentity: item.colorIdentity,
          oracleText: item.oracleText,
          power: item.power,
          toughness: item.toughness,
          layout: item.layout,
          image: item.image,
          imageBack: item.imageBack,
          foil: Boolean(item.foil),
          condition: item.condition || 'NM',
          language: (item.language || 'EN').toUpperCase(),
          qty: safeQty,
          priceEur: item.priceEur || 0,
          initialPrice: item.priceEur || 0,
          priceLocked: item.priceLocked,
          pricesSnapshot: item.pricesSnapshot,
          cardmarketUrl: item.cardmarketUrl,
          edhrecUrl: item.edhrecUrl,
          legalities: item.legalities,
          tags: item.tags,
          albumId: targetAlbumId,
          notes: item.notes,
          addedAt: now,
          updatedAt: now,
        };
        const key = getCardDedupKey(incoming);
        const existingIdx = firstIndexByKey.get(key);
        if (existingIdx !== undefined) {
          const prev = nextCollection[existingIdx];
          const nextQty = Math.min(9999, prev.qty + safeQty);
          const prevInit = prev.initialPrice ?? prev.priceEur ?? 0;
          const incInit = incoming.initialPrice ?? incoming.priceEur ?? 0;
          const weightedInit =
            nextQty > 0
              ? Math.round(((prevInit * prev.qty + incInit * safeQty) / nextQty) * 100) / 100
              : prevInit;
          const merged = sanitizeCardForFirestore({
            ...prev,
            qty: nextQty,
            priceEur: !prev.priceLocked && incoming.priceEur > 0 ? incoming.priceEur : prev.priceEur,
            initialPrice: weightedInit,
            pricesSnapshot: !prev.priceLocked ? (incoming.pricesSnapshot || prev.pricesSnapshot) : prev.pricesSnapshot,
            scryfallId: prev.scryfallId || incoming.scryfallId,
            layout: prev.layout || incoming.layout,
            power: prev.power ?? incoming.power,
            toughness: prev.toughness ?? incoming.toughness,
            image: incoming.image || prev.image,
            imageBack: incoming.imageBack || prev.imageBack,
            tags: Array.from(new Set([...(prev.tags || []), ...(incoming.tags || [])])).slice(0, 50),
            notes: mergeDistinctNotes(prev.notes, incoming.notes),
            updatedAt: now,
          });
          nextCollection[existingIdx] = merged;
          changedCardsById.set(merged.id, merged);
        } else {
          let freshId = incoming.id;
          while (existingIds.has(freshId)) freshId = generateId('card');
          existingIds.add(freshId);
          const fresh = sanitizeCardForFirestore({ ...incoming, id: freshId });
          firstIndexByKey.set(key, nextCollection.length);
          nextCollection.push(fresh);
          changedCardsById.set(fresh.id, fresh);
        }
      }

      const deleteWishIds = removeFromWishlist ? selected.map((w) => w.id) : [];
      const deleteWishSet = new Set(deleteWishIds);
      bumpMutationEpoch();
      const cardRevs = bumpEntityRevisions(Array.from(changedCardsById.keys(), (id) => `card:${id}`));
      const wishRevs = bumpEntityRevisions(deleteWishIds.map((id) => `wish:${id}`));
      const sessionId = activeVaultSessionId;

      set((st) => ({
        collection: nextCollection,
        ...(removeFromWishlist
          ? { wishlist: st.wishlist.filter((w) => !deleteWishSet.has(w.id)) }
          : {}),
      }));

      if (s.user) {
        beginStreamWrite('cards');
        if (removeFromWishlist) beginStreamWrite('wishlist');
        try {
          await commitAtomicVaultOps(s.user.uid, {
            upsertCards: Array.from(changedCardsById.values()),
            deleteWishlistIds: deleteWishIds,
            alreadySanitized: true,
          });
        } catch (err) {
          if (activeVaultSessionId === sessionId) {
            if ((err as { partialCommit?: boolean })?.partialCommit) {
              void get().forceCloudSync({ silent: true });
            } else {
              const cardRollbackIds = filterUnchangedRevisionIds('card:', cardRevs);
              const wishRollbackIds = filterUnchangedRevisionIds('wish:', wishRevs);
              set((st) => ({
                collection: cardRollbackIds.size
                  ? rollbackByIds(st.collection, cardRollbackIds, prevCollection)
                  : st.collection,
                wishlist: wishRollbackIds.size
                  ? rollbackByIds(st.wishlist, wishRollbackIds, prevWishlist)
                  : st.wishlist,
              }));
            }
          }
          get().addToast('Errore spostamento massivo da Wishlist a Collezione.', 'error');
          throw err;
        } finally {
          endStreamWrite('cards', sessionId);
          if (removeFromWishlist) endStreamWrite('wishlist', sessionId);
        }
      } else {
        syncDemoIfNeeded();
      }
      if (activeVaultSessionId !== sessionId) return selected.length;
      scheduleTodaySnapshot();
      trackActivity(
        'collection',
        'wishlist_bulk_to_collection',
        `${removeFromWishlist ? 'Spostate' : 'Copiate'} ${selected.length} carte da Wishlist a Collezione`
      );
      return selected.length;
    },

    moveWishlistToCollection: async (itemId, albumId) => {
      const lockKey = `w2c:${itemId}`;
      if (inFlightMoveIds.has(lockKey)) return;
      const s = get();
      const item = s.wishlist.find((w) => w.id === itemId);
      if (!item) return;
      inFlightMoveIds.add(lockKey);
      const prevCollection = s.collection;
      const prevWishlist = s.wishlist;
      try {
        const now = Date.now();
        const safeQty = Math.max(1, Math.min(9999, Math.round(Number(item.qty) || 1)));
        const incoming: CardRecord = {
          id: generateId('card'),
          scryfallId: item.scryfallId,
          name: item.name,
          printedName: item.printedName,
          setCode: (item.setCode || '???').toUpperCase(),
          setName: item.setName,
          collectorNumber: item.collectorNumber,
          rarity: item.rarity,
          typeLine: item.typeLine,
          manaCost: item.manaCost,
          cmc: item.cmc,
          colors: item.colors,
          colorIdentity: item.colorIdentity,
          oracleText: item.oracleText,
          power: item.power,
          toughness: item.toughness,
          layout: item.layout,
          image: item.image,
          imageBack: item.imageBack,
          foil: Boolean(item.foil),
          condition: item.condition || 'NM',
          language: (item.language || 'EN').toUpperCase(),
          qty: safeQty,
          priceEur: item.priceEur || 0,
          initialPrice: item.priceEur || 0,
          priceLocked: item.priceLocked,
          pricesSnapshot: item.pricesSnapshot,
          cardmarketUrl: item.cardmarketUrl,
          edhrecUrl: item.edhrecUrl,
          legalities: item.legalities,
          tags: item.tags,
          albumId: albumId || s.meta.albums[0]?.id || 'album_main',
          notes: item.notes,
          addedAt: now,
          updatedAt: now,
        };
        const key = getCardDedupKey(incoming);
        const existing = s.collection.find((c) => getCardDedupKey(c) === key);
        const target: CardRecord = existing
          ? (() => {
              const nextQty = Math.min(9999, existing.qty + safeQty);
              const existingInit = existing.initialPrice ?? existing.priceEur ?? 0;
              const incInit = incoming.initialPrice ?? incoming.priceEur ?? 0;
              const weightedInit =
                nextQty > 0
                  ? Math.round(((existingInit * existing.qty + incInit * safeQty) / nextQty) * 100) / 100
                  : existingInit;
              return sanitizeCardForFirestore({
                ...existing,
                qty: nextQty,
                priceEur: !existing.priceLocked && incoming.priceEur > 0 ? incoming.priceEur : existing.priceEur,
                initialPrice: weightedInit,
                pricesSnapshot: !existing.priceLocked ? (incoming.pricesSnapshot || existing.pricesSnapshot) : existing.pricesSnapshot,
                scryfallId: existing.scryfallId || incoming.scryfallId,
                layout: existing.layout || incoming.layout,
                power: existing.power ?? incoming.power,
                toughness: existing.toughness ?? incoming.toughness,
                image: incoming.image || existing.image,
                imageBack: incoming.imageBack || existing.imageBack,
                tags: Array.from(new Set([...(existing.tags || []), ...(incoming.tags || [])])).slice(0, 50),
                notes: mergeDistinctNotes(existing.notes, incoming.notes),
                updatedAt: now,
              });
            })()
          : sanitizeCardForFirestore(incoming);

        bumpMutationEpoch();
        const cardRevs = bumpEntityRevisions([`card:${target.id}`]);
        const wishRevs = bumpEntityRevisions([`wish:${itemId}`]);
        const sessionId = activeVaultSessionId;
        set((st) => ({
          collection: existing
            ? st.collection.map((c) => (c.id === existing.id ? target : c))
            : [target, ...st.collection],
          wishlist: st.wishlist.filter((w) => w.id !== itemId),
        }));

        if (s.user) {
          beginStreamWrite('cards');
          beginStreamWrite('wishlist');
          try {
            await commitAtomicVaultOps(s.user.uid, {
              upsertCards: [target],
              deleteWishlistIds: [itemId],
              alreadySanitized: true,
            });
          } catch (err) {
            if (activeVaultSessionId === sessionId) {
              const cardRollbackIds = filterUnchangedRevisionIds('card:', cardRevs);
              const wishRollbackIds = filterUnchangedRevisionIds('wish:', wishRevs);
              set((st) => ({
                collection: cardRollbackIds.size
                  ? rollbackByIds(st.collection, cardRollbackIds, prevCollection)
                  : st.collection,
                wishlist: wishRollbackIds.size
                  ? rollbackByIds(st.wishlist, wishRollbackIds, prevWishlist)
                  : st.wishlist,
              }));
            }
            get().addToast('Errore spostamento carta in Collezione. Riprova.', 'error');
            throw err;
          } finally {
            endStreamWrite('cards', sessionId);
            endStreamWrite('wishlist', sessionId);
          }
        } else {
          syncDemoIfNeeded();
        }
        if (activeVaultSessionId !== sessionId) return;
        await bumpTodaySnapshot();
        trackActivity(
          'collection',
          'wishlist_to_collection',
          `Spostata carta da Wishlist a Collezione (x${safeQty})`
        );
        get().addToast(`"${item.name}" spostata in Collezione!`, 'success');
      } finally {
        inFlightMoveIds.delete(lockKey);
      }
    },

    moveCollectionCardToWishlist: async (cardId, wishlistId) => {
      const lockKey = `c2w:${cardId}`;
      if (inFlightMoveIds.has(lockKey)) return;
      const s = get();
      const c = s.collection.find((x) => x.id === cardId);
      if (!c) return;
      inFlightMoveIds.add(lockKey);
      const prevCollection = s.collection;
      const prevWishlist = s.wishlist;
      try {
        const now = Date.now();
        const safeQty = Math.max(1, Math.min(9999, Math.round(Number(c.qty) || 1)));
        const wlId = wishlistId || s.meta.wishlists[0]?.id || 'wish_main';
        const cond = c.condition || 'NM';
        const lang = (c.language || 'IT').toUpperCase();
        const cn = (c.collectorNumber || '').trim().toLowerCase();
        const existing = s.wishlist.find(
          (w) =>
            w.wishlistId === wlId &&
            normalizeCardName(w.name) === normalizeCardName(c.name) &&
            (w.setCode || '').toUpperCase() === (c.setCode || '').toUpperCase() &&
            (w.collectorNumber || '').trim().toLowerCase() === cn &&
            Boolean(w.foil) === Boolean(c.foil) &&
            (w.condition || 'NM') === cond &&
            (w.language || 'IT').toUpperCase() === lang
        );
        const target: WishlistRecord = existing
          ? sanitizeWishlistForFirestore({
              ...existing,
              qty: Math.min(9999, (existing.qty || 1) + safeQty),
              priceEur: !existing.priceLocked && c.priceEur > 0 ? c.priceEur : existing.priceEur,
              pricesSnapshot: !existing.priceLocked ? (c.pricesSnapshot || existing.pricesSnapshot) : existing.pricesSnapshot,
              scryfallId: existing.scryfallId || c.scryfallId,
              image: c.image || existing.image,
              imageBack: c.imageBack || existing.imageBack,
              tags: Array.from(new Set([...(existing.tags || []), ...(c.tags || [])])).slice(0, 50),
              notes: mergeDistinctNotes(existing.notes, c.notes),
            })
          : sanitizeWishlistForFirestore({
              id: generateId('wish'),
              scryfallId: c.scryfallId,
              name: c.name,
              printedName: c.printedName,
              setCode: c.setCode,
              setName: c.setName,
              collectorNumber: c.collectorNumber,
              rarity: c.rarity,
              typeLine: c.typeLine,
              manaCost: c.manaCost,
              cmc: c.cmc,
              colors: c.colors,
              colorIdentity: c.colorIdentity,
              oracleText: c.oracleText,
              power: c.power,
              toughness: c.toughness,
              layout: c.layout,
              image: c.image,
              imageBack: c.imageBack,
              foil: c.foil,
              condition: cond,
              language: lang,
              qty: safeQty,
              priceEur: c.priceEur || 0,
              initialPrice: c.priceEur || 0,
              priceLocked: c.priceLocked,
              pricesSnapshot: c.pricesSnapshot,
              cardmarketUrl: c.cardmarketUrl,
              edhrecUrl: c.edhrecUrl,
              legalities: c.legalities,
              tags: c.tags,
              notes: c.notes,
              wishlistId: wlId,
              priority: 'media',
              addedAt: now,
            });

        bumpMutationEpoch();
        const cardRevs = bumpEntityRevisions([`card:${cardId}`]);
        const wishRevs = bumpEntityRevisions([`wish:${target.id}`]);
        const sessionId = activeVaultSessionId;
        set((st) => ({
          wishlist: existing
            ? st.wishlist.map((w) => (w.id === existing.id ? target : w))
            : [target, ...st.wishlist],
          collection: st.collection.filter((x) => x.id !== cardId),
        }));

        if (s.user) {
          beginStreamWrite('cards');
          beginStreamWrite('wishlist');
          try {
            await commitAtomicVaultOps(s.user.uid, {
              upsertWishlist: [target],
              deleteCardIds: [cardId],
              alreadySanitized: true,
            });
          } catch (err) {
            if (activeVaultSessionId === sessionId) {
              const cardRollbackIds = filterUnchangedRevisionIds('card:', cardRevs);
              const wishRollbackIds = filterUnchangedRevisionIds('wish:', wishRevs);
              set((st) => ({
                collection: cardRollbackIds.size
                  ? rollbackByIds(st.collection, cardRollbackIds, prevCollection)
                  : st.collection,
                wishlist: wishRollbackIds.size
                  ? rollbackByIds(st.wishlist, wishRollbackIds, prevWishlist)
                  : st.wishlist,
              }));
            }
            get().addToast('Errore spostamento carta in Wishlist. Riprova.', 'error');
            throw err;
          } finally {
            endStreamWrite('cards', sessionId);
            endStreamWrite('wishlist', sessionId);
          }
        } else {
          syncDemoIfNeeded();
        }
        if (activeVaultSessionId !== sessionId) return;
        await bumpTodaySnapshot();
        trackActivity(
          'wishlist',
          'collection_to_wishlist',
          `Spostata carta da Collezione a Wishlist (x${safeQty})`
        );
        get().addToast(`"${c.name}" spostata in Wishlist!`, 'success');
      } finally {
        inFlightMoveIds.delete(lockKey);
      }
    },

    createDeck: async (raw) => {
      const s = get();
      const prevDecks = s.decks;
      const safeName = (raw.name || 'Nuovo Mazzo').trim().slice(0, 150) || 'Nuovo Mazzo';
      const deck: DeckRecord = sanitizeDeckForFirestore({
        ...raw,
        name: safeName,
        id: generateId('deck'),
        mainboard: raw.mainboard || [],
        sideboard: raw.sideboard || [],
        maybeboard: raw.maybeboard || [],
        customGroups: raw.customGroups || [],
        versions: raw.versions || [],
        createdAt: Date.now(),
        updatedAt: Date.now(),
      });
      bumpMutationEpoch();
      const sessionId = activeVaultSessionId;
      const rev = (deckSaveRevisions.get(deck.id) || 0) + 1;
      deckSaveRevisions.set(deck.id, rev);
      set((st) => ({ decks: [deck, ...st.decks] }));
      if (s.user) {
        let ok = false;
        beginStreamWrite('decks');
        try {
          await upsertDeck(s.user.uid, deck, { alreadySanitized: true });
          ok = true;
        } catch (err) {
          console.error('[ArcaneVault Cloud Write Error: createDeck]', err);
          if (activeVaultSessionId === sessionId && deckSaveRevisions.get(deck.id) === rev) {
            set((st) => ({
              decks: rollbackByIds(st.decks, new Set([deck.id]), prevDecks),
            }));
          }
          get().addToast(translateFirestoreSyncError(err), 'error');
          throw err;
        } finally {
          endStreamWrite('decks', sessionId, ok);
        }
      } else {
        syncDemoIfNeeded();
      }
      if (activeVaultSessionId !== sessionId) return deck;
      trackActivity('deck', 'deck_create', 'Creato nuovo mazzo', deck.format);
      return deck;
    },

    saveDeck: async (deck) => {
      const s = get();
      const prevDecks = s.decks;
      const safeName = (deck.name || 'Mazzo').trim().slice(0, 150) || 'Mazzo';
      const updated: DeckRecord = sanitizeDeckForFirestore({
        ...deck,
        name: safeName,
        updatedAt: Date.now(),
      });
      bumpMutationEpoch();
      const sessionId = activeVaultSessionId;
      const rev = (deckSaveRevisions.get(updated.id) || 0) + 1;
      deckSaveRevisions.set(updated.id, rev);
      set((st) => ({
        decks: st.decks.map((d) => (d.id === updated.id ? updated : d)),
      }));
      if (s.user) {
        // Save private deck first so public-share constraints (e.g. >300 rows or unverified email) never block private edits
        let ok = false;
        beginStreamWrite('decks');
        try {
          await upsertDeck(s.user.uid, updated, { alreadySanitized: true });
          ok = true;
        } catch (err) {
          console.error('[ArcaneVault Cloud Write Error: saveDeck]', err);
          if (activeVaultSessionId === sessionId && deckSaveRevisions.get(updated.id) === rev) {
            set((st) => ({
              decks: rollbackByIds(st.decks, new Set([updated.id]), prevDecks),
            }));
          }
          get().addToast(translateFirestoreSyncError(err), 'error');
          throw err;
        } finally {
          endStreamWrite('decks', sessionId, ok);
        }
        if (
          updated.isPublic &&
          updated.shareId &&
          activeVaultSessionId === sessionId &&
          deckSaveRevisions.get(updated.id) === rev
        ) {
          try {
            await syncPublicDeckShareOnly(s.user.uid, get().meta.displayName, updated);
          } catch (pubErr) {
            get().addToast(
              (pubErr as Error)?.message ||
                'Mazzo privato salvato, ma impossibile aggiornare il link pubblico condiviso.',
              'warning'
            );
          }
        }
        if (
          updated.shareWithFriends &&
          activeVaultSessionId === sessionId &&
          deckSaveRevisions.get(updated.id) === rev &&
          ((updated.mainboard || []).length > 300 || (updated.sideboard || []).length > 100)
        ) {
          get().addToast(
            'Mazzo salvato, ma supera il limite di condivisione Amici (max 300 righe mainboard / 100 sideboard): gli amici non vedranno le carte in eccesso.',
            'warning'
          );
        }
      } else {
        syncDemoIfNeeded();
      }
      const now = Date.now();
      const lastLogged = deckSaveLogTimestamps.get(updated.id) || 0;
      if (now - lastLogged >= 6000) {
        deckSaveLogTimestamps.set(updated.id, now);
        const totalCards =
          (updated.commander ? 1 : 0) +
          (updated.partnerCommander ? 1 : 0) +
          updated.mainboard.reduce((sum, c) => sum + (c.qty || 1), 0);
        trackActivity(
          'deck',
          'deck_save',
          'Aggiornato mazzo',
          `${updated.format} · ${totalCards} carte`
        );
      }
    },

    duplicateDeck: async (deckId) => {
      const s = get();
      const src = s.decks.find((d) => d.id === deckId);
      if (!src) return null;
      const baseName = src.name.trim().slice(0, 142).trim() || 'Mazzo';
      const cloned = await s.createDeck({
        ...structuredClone(src),
        name: `${baseName} (Copia)`,
        linkedAlbumId: undefined,
        isPublic: false,
        shareWithFriends: false,
        shareId: undefined,
        versions: [],
      });
      s.addToast(`Mazzo "${cloned.name}" duplicato!`, 'success');
      return cloned;
    },

    deleteDeck: async (deckId) => {
      const s = get();
      const prevDecks = s.decks;
      const deck = s.decks.find((d) => d.id === deckId);
      bumpMutationEpoch();
      const sessionId = activeVaultSessionId;
      const rev = (deckSaveRevisions.get(deckId) || 0) + 1;
      deckSaveRevisions.set(deckId, rev);
      set((st) => ({ decks: st.decks.filter((d) => d.id !== deckId) }));
      if (s.user) {
        let ok = false;
        beginStreamWrite('decks');
        try {
          await deleteDeckWithShare(s.user.uid, deckId, deck?.shareId);
          ok = true;
        } catch (err) {
          if (activeVaultSessionId === sessionId && deckSaveRevisions.get(deckId) === rev) {
            set((st) => ({
              decks: rollbackByIds(st.decks, new Set([deckId]), prevDecks),
            }));
          }
          get().addToast('Errore eliminazione mazzo su Cloud.', 'error');
          throw err;
        } finally {
          endStreamWrite('decks', sessionId, ok);
        }
        if (
          activeVaultSessionId === sessionId &&
          s.user.emailVerified &&
          (deck?.isPublic || deck?.shareWithFriends)
        ) {
          const fState = getLoadedFriendsStore()?.getState();
          if (fState?.myProfile?.shareDecks) {
            const latest = get();
            void fState
              .syncShares({
                uid: s.user.uid,
                collection: latest.collection,
                wishlist: latest.wishlist,
                decks: latest.decks,
                albums: latest.meta.albums,
                targets: { decks: true },
              })
              .catch(() => {});
          }
        }
      } else {
        syncDemoIfNeeded();
      }
      if (activeVaultSessionId !== sessionId) return;
      trackActivity('deck', 'deck_delete', 'Eliminato mazzo', deck?.format);
    },

    addCardToDeck: async (deckId, rawCard, zone = 'mainboard') => {
      const s = get();
      const deck = s.decks.find((d) => d.id === deckId);
      if (!deck) return;
      const safeQty = Math.max(1, Math.min(999, Math.round(Number(rawCard.qty) || 1)));
      const list = [...(deck[zone] || [])];
      const targetNorm = normalizeCardName(rawCard.name);
      const targetFront = targetNorm.includes('//') ? targetNorm.split('//')[0].trim() : targetNorm;
      const idx = list.findIndex((c) => {
        const cn = normalizeCardName(c.name);
        const cf = cn.includes('//') ? cn.split('//')[0].trim() : cn;
        return cn === targetNorm || cf === targetFront;
      });
      if (idx >= 0) {
        list[idx] = { ...list[idx], qty: Math.min(999, list[idx].qty + safeQty) };
      } else {
        list.push({ ...rawCard, id: generateId('dc'), qty: safeQty });
      }
      await s.saveDeck({ ...deck, [zone]: list });
    },

    saveDeckVersion: async (deckId, label, note) => {
      const s = get();
      const deck = s.decks.find((d) => d.id === deckId);
      if (!deck) return;
      const prevVersions = deck.versions || [];
      const last = prevVersions[0];
      const nextNum = (last?.versionNumber || 0) + 1;

      const toMap = (
        cards: DeckCard[],
        prefix = ''
      ): Map<string, { qty: number; label: string }> => {
        const m = new Map<string, { qty: number; label: string }>();
        for (const c of cards) {
          const k = `${prefix}${normalizeCardName(c.name)}`;
          const prev = m.get(k);
          const displayLabel = prefix ? `${prefix}${c.name}` : c.name;
          m.set(k, {
            qty: (prev?.qty || 0) + (c.qty || 1),
            label: prev?.label || displayLabel,
          });
        }
        return m;
      };

      const mergeZoneMaps = (
        commander: DeckCard | null | undefined,
        partner: DeckCard | null | undefined,
        mainboard: DeckCard[],
        sideboard: DeckCard[],
        maybeboard: DeckCard[] = []
      ) => {
        const out = new Map<string, { qty: number; label: string }>();
        const cmds = [...(commander ? [commander] : []), ...(partner ? [partner] : [])];
        for (const [k, v] of toMap(cmds, '[CMD] ')) out.set(k, v);
        for (const [k, v] of toMap(mainboard)) out.set(k, v);
        for (const [k, v] of toMap(sideboard, '[SB] ')) out.set(k, v);
        for (const [k, v] of toMap(maybeboard, '[MB] ')) out.set(k, v);
        return out;
      };

      const curMap = mergeZoneMaps(
        deck.commander,
        deck.partnerCommander,
        deck.mainboard,
        deck.sideboard,
        deck.maybeboard
      );
      const prevMap = last
        ? mergeZoneMaps(
            last.commander,
            last.partnerCommander,
            last.mainboard,
            last.sideboard,
            last.maybeboard || []
          )
        : new Map<string, { qty: number; label: string }>();
      const added: string[] = [];
      const removed: string[] = [];
      const changed: string[] = [];

      if (last) {
        for (const [key, { qty: q, label: displayName }] of curMap) {
          const pq = prevMap.get(key)?.qty || 0;
          if (pq === 0) added.push(`+${q} ${displayName}`);
          else if (pq !== q) changed.push(`${displayName}: ${pq}→${q}`);
        }
        for (const [key, { qty: pq, label: displayName }] of prevMap) {
          if (!curMap.has(key)) removed.push(`-${pq} ${displayName}`);
        }
      }

      const totalCards =
        (deck.commander ? 1 : 0) +
        (deck.partnerCommander ? 1 : 0) +
        deck.mainboard.reduce((sum, c) => sum + (c.qty || 1), 0);

      const totalValueEur =
        (deck.commander?.priceEur || 0) +
        (deck.partnerCommander?.priceEur || 0) +
        [...deck.mainboard, ...deck.sideboard].reduce((sum, c) => sum + (c.priceEur || 0) * (c.qty || 1), 0);

      const snapshot: DeckVersionSnapshot = {
        id: generateId('ver'),
        versionNumber: nextNum,
        label: label || `v${nextNum}`,
        note: note || '',
        createdAt: Date.now(),
        commander: deck.commander ? structuredClone(deck.commander) : null,
        partnerCommander: deck.partnerCommander ? structuredClone(deck.partnerCommander) : null,
        mainboard: structuredClone(deck.mainboard),
        sideboard: structuredClone(deck.sideboard),
        maybeboard: structuredClone(deck.maybeboard),
        totalValueEur,
        summary: { totalCards, added, removed, changed },
      };

      await s.saveDeck({
        ...deck,
        versions: [snapshot, ...prevVersions].slice(0, 20),
      });
      s.addToast(`Versione ${snapshot.label} salvata!`, 'success');
    },

    restoreDeckVersion: async (deckId, versionId) => {
      const s = get();
      const deck = s.decks.find((d) => d.id === deckId);
      if (!deck) return;
      const target = (deck.versions || []).find((v) => v.id === versionId);
      if (!target) return;
      const restoredCmd = target.commander ? structuredClone(target.commander) : null;
      const restoredPartner = target.partnerCommander ? structuredClone(target.partnerCommander) : null;
      const restoredMain = structuredClone(target.mainboard);
      const restoredSide = structuredClone(target.sideboard);
      const restoredMaybe = structuredClone(target.maybeboard);

      // Recompute colorIdentity, coverImage, and ensure any customGroups referenced by restored cards exist
      const colorSet = new Set<string>();
      const idSource = [
        ...(restoredCmd ? [restoredCmd] : []),
        ...(restoredPartner ? [restoredPartner] : []),
        ...(restoredCmd || restoredPartner ? [] : restoredMain),
      ];
      for (const c of idSource) {
        for (const col of c.colorIdentity || c.colors || []) {
          if (['W', 'U', 'B', 'R', 'G'].includes(col)) colorSet.add(col);
        }
      }
      const restoredIdentity = ['W', 'U', 'B', 'R', 'G'].filter((c) => colorSet.has(c));
      const existingGroupNames = new Set((deck.customGroups || []).map((g) => g.name));
      const mergedGroups = [...(deck.customGroups || [])];
      for (const c of [...restoredMain, ...restoredSide, ...restoredMaybe]) {
        for (const gName of c.customGroups || (c.customGroup ? [c.customGroup] : [])) {
          if (gName && !existingGroupNames.has(gName) && mergedGroups.length < 100) {
            existingGroupNames.add(gName);
            mergedGroups.push({ id: generateId('cg'), name: gName.slice(0, 60), color: '#818cf8' });
          }
        }
      }
      await s.saveDeck({
        ...deck,
        commander: restoredCmd,
        partnerCommander: restoredPartner,
        mainboard: restoredMain,
        sideboard: restoredSide,
        maybeboard: restoredMaybe,
        colorIdentity: idSource.length > 0 ? restoredIdentity : deck.colorIdentity,
        coverImage: restoredCmd?.image || restoredMain[0]?.image || deck.coverImage,
        customGroups: mergedGroups,
      });
      s.addToast(`Ripristinata versione ${target.label || `v${target.versionNumber}`}`, 'success');
    },

    deleteDeckVersion: async (deckId, versionId) => {
      const s = get();
      const deck = s.decks.find((d) => d.id === deckId);
      if (!deck) return;
      await s.saveDeck({
        ...deck,
        versions: (deck.versions || []).filter((v) => v.id !== versionId),
      });
      s.addToast('Versione eliminata.', 'info');
    },

    publishDeck: async (deckId) => {
      const s = get();
      const deck = s.decks.find((d) => d.id === deckId);
      if (!deck) return null;
      if (!s.user) {
        s.addToast('Accedi con il tuo account Firebase per generare un link pubblico condivisibile.', 'warning');
        return null;
      }
      if (!s.user.emailVerified) {
        s.addToast('Verifica prima il tuo indirizzo email dalle impostazioni Account & Privacy per condividere un mazzo pubblicamente.', 'warning');
        return null;
      }
      const sessionId = activeVaultSessionId;
      const rev = (deckSaveRevisions.get(deckId) || 0) + 1;
      deckSaveRevisions.set(deckId, rev);
      bumpMutationEpoch();
      let ok = false;
      beginStreamWrite('decks');
      let shareId: string;
      try {
        shareId = await publishDeckShare(s.user.uid, s.meta.displayName, deck);
        ok = true;
      } finally {
        endStreamWrite('decks', sessionId, ok);
      }
      if (activeVaultSessionId !== sessionId) return shareId;
      if (deckSaveRevisions.get(deckId) === rev) {
        const publishedAt = Date.now();
        set((st) => ({
          decks: st.decks.map((d) =>
            d.id === deckId ? { ...d, isPublic: true, shareId, updatedAt: publishedAt } : d
          ),
        }));
      }
      s.addToast('Link pubblico generato e aggiornato!', 'success');
      trackActivity('deck', 'deck_publish', 'Pubblicato link mazzo', deck.format);
      return shareId;
    },

    unpublishDeck: async (deckId) => {
      const s = get();
      const deck = s.decks.find((d) => d.id === deckId);
      if (!deck || !s.user) return;
      const sessionId = activeVaultSessionId;
      const rev = (deckSaveRevisions.get(deckId) || 0) + 1;
      deckSaveRevisions.set(deckId, rev);
      bumpMutationEpoch();
      let ok = false;
      beginStreamWrite('decks');
      try {
        await unpublishDeckShare(s.user.uid, deck);
        ok = true;
      } finally {
        endStreamWrite('decks', sessionId, ok);
      }
      if (activeVaultSessionId !== sessionId) return;
      if (deckSaveRevisions.get(deckId) === rev) {
        const unpublishedAt = Date.now();
        set((st) => ({
          decks: st.decks.map((d) =>
            d.id === deckId ? { ...d, isPublic: false, shareId: undefined, updatedAt: unpublishedAt } : d
          ),
        }));
      }
      if (s.user.emailVerified && !deck.shareWithFriends) {
        const fState = getLoadedFriendsStore()?.getState();
        if (fState?.myProfile?.shareDecks) {
          const latest = get();
          void fState
            .syncShares({
              uid: s.user.uid,
              collection: latest.collection,
              wishlist: latest.wishlist,
              decks: latest.decks,
              albums: latest.meta.albums,
              targets: { decks: true },
            })
            .catch(() => {});
        }
      }
      s.addToast('Condivisione pubblica disattivata.', 'info');
      trackActivity('deck', 'deck_unpublish', 'Disattivata condivisione mazzo', deck.format);
    },

    toggleDeckFriendsShare: async (deckId, enabled) => {
      const s = get();
      const sessionId = activeVaultSessionId;
      const deck = s.decks.find((d) => d.id === deckId);
      if (!deck) return false;
      if (!s.user) {
        s.addToast('Accedi con un account Firebase per condividere mazzi con i tuoi amici.', 'warning');
        return false;
      }
      if (!s.user.emailVerified) {
        s.addToast('Verifica prima il tuo indirizzo email dalle impostazioni Account & Privacy per usare le funzioni Amici.', 'warning');
        return false;
      }
      const next = enabled !== undefined ? Boolean(enabled) : !deck.shareWithFriends;
      if (next && ((deck.mainboard || []).length > 300 || (deck.sideboard || []).length > 100)) {
        s.addToast('Un mazzo condiviso con amici può contenere al massimo 300 righe in mainboard e 100 in sideboard.', 'warning');
        return false;
      }
      const updatedDeck: DeckRecord = { ...deck, shareWithFriends: next, updatedAt: Date.now() };
      await s.saveDeck(updatedDeck);
      if (activeVaultSessionId !== sessionId) return false;

      const latest = get();
      const friendsState = (await loadFriendsStore()).getState();
      if (activeVaultSessionId !== sessionId) return false;
      try {
        if (next) {
          const currentProfile =
            friendsState.myProfile ||
            (await friendsState.ensureProfile(s.user.uid, latest.meta.displayName));
          if (activeVaultSessionId !== sessionId) return false;
          if (!currentProfile.shareDecks) {
            await friendsState.updatePrivacy({
              uid: s.user.uid,
              displayName: latest.meta.displayName,
              patch: { shareDecks: true },
              collection: latest.collection,
              wishlist: latest.wishlist,
              decks: latest.decks,
              albums: latest.meta.albums,
            });
            if (activeVaultSessionId === sessionId) {
              s.addToast('Mazzo visibile ai tuoi amici! (Condivisione mazzi amici attivata)', 'success');
            }
          } else {
            await friendsState.syncShares({
              uid: s.user.uid,
              collection: latest.collection,
              wishlist: latest.wishlist,
              decks: latest.decks,
              albums: latest.meta.albums,
              targets: { decks: true },
            });
            if (activeVaultSessionId === sessionId) {
              s.addToast('Mazzo condiviso con i tuoi amici!', 'success');
            }
          }
        } else {
          const activeProfile =
            friendsState.myProfile ||
            (await friendsState.ensureProfile(s.user.uid, latest.meta.displayName).catch(() => null));
          if (activeVaultSessionId !== sessionId) return false;
          if (activeProfile?.shareDecks) {
            await friendsState.syncShares({
              uid: s.user.uid,
              collection: latest.collection,
              wishlist: latest.wishlist,
              decks: latest.decks,
              albums: latest.meta.albums,
              targets: { decks: true },
            });
          }
          if (activeVaultSessionId === sessionId) {
            s.addToast(
              deck.isPublic
                ? 'Spunta "Solo Amici" rimossa (il mazzo resta visibile finché è Pubblico).'
                : 'Mazzo rimosso dalla condivisione con gli amici.',
              'info'
            );
          }
        }
      } catch (err) {
        // Roll back ONLY the private shareWithFriends flag on the latest deck state so concurrent edits are preserved
        if (activeVaultSessionId === sessionId) {
          try {
            const latestDeck = get().decks.find((d) => d.id === deckId) || deck;
            await get().saveDeck({ ...latestDeck, shareWithFriends: deck.shareWithFriends });
          } catch {
            // Best-effort rollback
          }
          s.addToast('Errore sincronizzazione condivisione Amici. Riprova.', 'error');
        }
        throw err;
      }
      return next;
    },

    assembleDeckToAlbum: async (options) => {
      if (inFlightAssembleDeckIds.has(options.deckId)) {
        throw new Error('Montaggio già in corso per questo mazzo.');
      }
      inFlightAssembleDeckIds.add(options.deckId);
      const sessionId = activeVaultSessionId;
      try {
      const initial = get();
      const deck = initial.decks.find((d) => d.id === options.deckId);
      if (!deck) {
        throw new Error('Mazzo non trovato.');
      }

      // 1. Resolve or create target collection album (fail explicitly if an existing targetAlbumId was deleted remotely)
      let targetAlbum: Album | undefined;
      let createdNewAlbum = false;

      if (options.targetAlbumId) {
        targetAlbum = initial.meta.albums.find((a) => a.id === options.targetAlbumId);
        if (!targetAlbum) {
          throw new Error('La cartella di destinazione selezionata non esiste più. Scegline un’altra.');
        }
      } else {
        const albumName =
          (options.newAlbum?.name || deck.name || 'Mazzo').trim().slice(0, 80) || 'Mazzo';
        targetAlbum = await initial.addAlbum({
          name: albumName,
          description:
            options.newAlbum?.description?.trim() ||
            `Cartella fisica del mazzo ${deck.name} (${deck.format})`,
          color: options.newAlbum?.color || '#6366f1',
          icon: options.newAlbum?.icon || '🃏',
          parentId: options.newAlbum?.parentId || undefined,
        });
        createdNewAlbum = true;
        if (activeVaultSessionId !== sessionId) {
          return {
            albumId: targetAlbum.id,
            albumName: targetAlbum.name,
            movedCopies: 0,
            alreadyInTargetCopies: 0,
            missingCopies: 0,
            wishlistAddedCount: 0,
            wishlistSkippedCount: 0,
          };
        }
      }

      // 2. Compute exact atomic assembly plan (splits & merges coupled inside connected atomicGroups)
      const latest = get();
      const freshDeck = latest.decks.find((d) => d.id === options.deckId) || deck;
      const otherDeckAlbumIds = new Set(
        latest.decks
          .filter(
            (d) =>
              d.id !== freshDeck.id &&
              d.linkedAlbumId &&
              d.linkedAlbumId !== targetAlbum!.id
          )
          .map((d) => d.linkedAlbumId!)
      );

      const {
        bindAtomicGroupsTargetAlbum,
        buildMissingWishlistRecords,
        planDeckAssemblyFromCollection,
      } = await import('../lib/deckCollectionSync');

      const plan = planDeckAssemblyFromCollection({
        deck: freshDeck,
        collection: latest.collection,
        targetAlbumId: createdNewAlbum ? null : targetAlbum.id,
        otherDeckAlbumIds,
        includeSideboard: options.includeSideboard !== false,
      });

      const boundGroups = bindAtomicGroupsTargetAlbum(plan.atomicGroups, targetAlbum.id);
      const opGroups: AtomicVaultOpUnit[] = boundGroups.map((g) => ({
        upsertCards: g.upserts.map((c) => sanitizeCardForFirestore(c)),
        deleteCardIds: g.deleteIds,
      }));
      const boundCards = opGroups.flatMap((g) => g.upsertCards || []);
      const deleteIdSet = new Set(opGroups.flatMap((g) => g.deleteCardIds || []));

      // 3. Persist collection mutations atomically via commitAtomicVaultOps (never splits a pair across batches!)
      if (boundCards.length > 0 || deleteIdSet.size > 0) {
        const prevCollection = latest.collection;
        const boundById = new Map(boundCards.map((c) => [c.id, c]));
        const existingIds = new Set(prevCollection.map((c) => c.id));
        const nextCollection = prevCollection
          .filter((c) => !deleteIdSet.has(c.id))
          .map((c) => boundById.get(c.id) || c);
        for (const c of boundCards) {
          if (!existingIds.has(c.id) && !deleteIdSet.has(c.id)) nextCollection.push(c);
        }
        const touchedIds = Array.from(new Set([...boundCards.map((c) => c.id), ...deleteIdSet]));
        bumpMutationEpoch();
        const revs = bumpEntityRevisions(touchedIds.map((id) => `card:${id}`));
        set({ collection: nextCollection });

        if (latest.user) {
          beginStreamWrite('cards');
          try {
            await commitAtomicVaultOps(latest.user.uid, {
              opGroups,
              alreadySanitized: true,
            });
          } catch (err) {
            if (activeVaultSessionId === sessionId) {
              const partialCommit = Boolean((err as { partialCommit?: boolean })?.partialCommit);
              if (partialCommit) {
                void get().forceCloudSync({ silent: true });
              } else {
                const rollbackIds = filterUnchangedRevisionIds('card:', revs);
                if (rollbackIds.size > 0) {
                  set((st) => ({
                    collection: rollbackByIds(st.collection, rollbackIds, prevCollection),
                  }));
                }
              }
            }
            get().addToast('Errore spostamento carte nella cartella del mazzo su Cloud.', 'error');
            throw err;
          } finally {
            endStreamWrite('cards', sessionId);
          }
        } else {
          syncDemoIfNeeded();
        }
        if (activeVaultSessionId !== sessionId) {
          return {
            albumId: targetAlbum.id,
            albumName: targetAlbum.name,
            movedCopies: plan.moveTotalCopies,
            alreadyInTargetCopies: plan.alreadyInTargetCopies,
            missingCopies: plan.missingTotalCopies,
            wishlistAddedCount: 0,
            wishlistSkippedCount: 0,
          };
        }
        scheduleTodaySnapshot();
      }

      // 4. Link deck privately (avoiding unnecessary public_decks rewrite when only linkedAlbumId changes)
      const deckStateBeforeLink = get();
      const deckToLink = deckStateBeforeLink.decks.find((d) => d.id === freshDeck.id);
      if (deckToLink && deckToLink.linkedAlbumId !== targetAlbum.id) {
        const prevDecks = deckStateBeforeLink.decks;
        const linkedDeck = sanitizeDeckForFirestore({
          ...deckToLink,
          linkedAlbumId: targetAlbum.id,
          updatedAt: Date.now(),
        });
        const rev = (deckSaveRevisions.get(linkedDeck.id) || 0) + 1;
        deckSaveRevisions.set(linkedDeck.id, rev);
        bumpMutationEpoch();
        set((st) => ({
          decks: st.decks.map((d) => (d.id === linkedDeck.id ? linkedDeck : d)),
        }));
        if (deckStateBeforeLink.user) {
          beginStreamWrite('decks');
          try {
            await upsertDeck(deckStateBeforeLink.user.uid, linkedDeck, { alreadySanitized: true });
          } catch (err) {
            if (activeVaultSessionId === sessionId && deckSaveRevisions.get(linkedDeck.id) === rev) {
              set((st) => ({
                decks: rollbackByIds(st.decks, new Set([linkedDeck.id]), prevDecks),
              }));
            }
            get().addToast('Errore collegamento cartella mazzo su Cloud.', 'error');
            throw err;
          } finally {
            endStreamWrite('decks', sessionId);
          }
        } else {
          syncDemoIfNeeded();
        }
        if (activeVaultSessionId !== sessionId) {
          return {
            albumId: targetAlbum.id,
            albumName: targetAlbum.name,
            movedCopies: plan.moveTotalCopies,
            alreadyInTargetCopies: plan.alreadyInTargetCopies,
            missingCopies: plan.missingTotalCopies,
            wishlistAddedCount: 0,
            wishlistSkippedCount: 0,
          };
        }
      }

      // 5. Optionally add missing cards to selected wishlist
      let wishlistAddedCount = 0;
      let wishlistSkippedCount = 0;
      if (options.addMissingToWishlist && plan.missing.length > 0) {
        const afterMove = get();
        const wlId = options.targetWishlistId || afterMove.meta.wishlists[0]?.id || 'wish_main';
        const { records, skippedAlreadyInWishlist } = buildMissingWishlistRecords(
          plan.missing,
          wlId,
          afterMove.wishlist
        );
        wishlistSkippedCount = skippedAlreadyInWishlist;
        if (records.length > 0) {
          await afterMove.addWishlistBulk(records);
          wishlistAddedCount = records.length;
        }
      }

      if (activeVaultSessionId === sessionId) {
        trackActivity(
          'deck',
          'deck_assemble',
          `Montato mazzo in cartella (${plan.moveTotalCopies} copie spostate)`
        );
      }

      return {
        albumId: targetAlbum.id,
        albumName: targetAlbum.name,
        movedCopies: plan.moveTotalCopies,
        alreadyInTargetCopies: plan.alreadyInTargetCopies,
        missingCopies: plan.missingTotalCopies,
        wishlistAddedCount,
        wishlistSkippedCount,
      };
      } finally {
        inFlightAssembleDeckIds.delete(options.deckId);
      }
    },

    disassembleDeckAlbum: async (options) => {
      if (inFlightDisassembleAlbumIds.has(options.sourceAlbumId)) {
        throw new Error('Smontaggio già in corso per questa cartella.');
      }
      inFlightDisassembleAlbumIds.add(options.sourceAlbumId);
      const sessionId = activeVaultSessionId;

      try {
        const initial = get();
        const sourceAlbum = initial.meta.albums.find((a) => a.id === options.sourceAlbumId);
        if (!sourceAlbum) {
          throw new Error('Cartella del mazzo non trovata.');
        }

        const willDeleteSource = Boolean(options.deleteEmptyDeckAlbum);

        // 0. Privacy guard FIRST (before creating "Da smistare" or moving any cards!)
        // If sourceAlbum is the active Friends Trade Binder and will be deleted, disable sharing upfront.
        if (willDeleteSource && initial.user?.emailVerified) {
          const fState = getLoadedFriendsStore()?.getState();
          if (fState?.myProfile?.tradeBinderAlbumId === sourceAlbum.id) {
            const wasSharing = Boolean(fState.myProfile.shareTradeBinder);
            const { remaining: remAlbums } = removeFolderAndReparentChildren(
              initial.meta.albums,
              sourceAlbum.id
            );
            const nextTradeAlbumId = remAlbums[0]?.id || 'album_trades';
            try {
              await fState.updatePrivacy({
                uid: initial.user.uid,
                displayName: initial.meta.displayName,
                patch: {
                  tradeBinderAlbumId: nextTradeAlbumId,
                  ...(wasSharing ? { shareTradeBinder: false } : {}),
                },
                collection: initial.collection,
                wishlist: initial.wishlist,
                decks: initial.decks,
                albums: remAlbums,
              });
              if (wasSharing && activeVaultSessionId === sessionId) {
                get().addToast(
                  'Condivisione Trade Binder disattivata per privacy prima dello smontaggio dell’album.',
                  'warning'
                );
              }
            } catch {
              if (wasSharing) {
                throw new Error(
                  'Impossibile disattivare la condivisione del Trade Binder online. Riprova quando sei connesso per proteggere la privacy.'
                );
              }
            }
            if (activeVaultSessionId !== sessionId) {
              return {
                movedCopies: 0,
                movedRecords: 0,
                destinationAlbumId: '',
                destinationAlbumName: '',
                deletedSourceAlbum: false,
              };
            }
          }
        }

        // 1. Resolve or create destination album (defaults to "Da smistare")
        const freshInitial = get();
        let destAlbum: Album | undefined =
          options.destinationAlbumId && options.destinationAlbumId !== sourceAlbum.id
            ? freshInitial.meta.albums.find((a) => a.id === options.destinationAlbumId)
            : undefined;

        const {
          DEFAULT_UNSORTED_ALBUM_NAME,
          planDisassembleMerge,
        } = await import('../lib/deckCollectionSync');

        if (!destAlbum && options.createDefaultUnsortedAlbum !== false) {
          const unsortedNorm = DEFAULT_UNSORTED_ALBUM_NAME.toLowerCase();
          destAlbum = freshInitial.meta.albums.find(
            (a) => a.id !== sourceAlbum.id && a.name.trim().toLowerCase() === unsortedNorm
          );
          if (!destAlbum) {
            if (sourceAlbum.name.trim().toLowerCase() === unsortedNorm) {
              destAlbum = freshInitial.meta.albums.find((a) => a.id !== sourceAlbum.id);
            } else {
              destAlbum = await freshInitial.addAlbum({
                name: DEFAULT_UNSORTED_ALBUM_NAME,
                description: 'Carte rimosse da mazzi smontati, pronte da riorganizzare',
                icon: '📥',
                color: '#f59e0b',
              });
              if (activeVaultSessionId !== sessionId) {
                return {
                  movedCopies: 0,
                  movedRecords: 0,
                  destinationAlbumId: destAlbum.id,
                  destinationAlbumName: destAlbum.name,
                  deletedSourceAlbum: false,
                };
              }
            }
          }
        }

        if (!destAlbum) {
          destAlbum = get().meta.albums.find((a) => a.id !== sourceAlbum.id);
        }
        if (!destAlbum) {
          throw new Error('Impossibile smontare: crea prima un altro album di destinazione.');
        }

        // 2. Move & merge all cards currently in sourceAlbum into destAlbum atomically (zero duplicate stacks!)
        const latest = get();
        const cardsInDeckAlbum = latest.collection.filter((c) => c.albumId === sourceAlbum.id);
        const destExistingCards = latest.collection.filter((c) => c.albumId === destAlbum!.id);
        const mergePlan = planDisassembleMerge(cardsInDeckAlbum, destExistingCards, destAlbum.id);
        const { movedCopies, movedRecords } = mergePlan;

        if (movedRecords > 0) {
          const opGroups: AtomicVaultOpUnit[] = mergePlan.atomicGroups.map((g) => ({
            upsertCards: g.upserts.map((c) => sanitizeCardForFirestore(c)),
            deleteCardIds: g.deleteIds,
          }));
          const upsertedCards = opGroups.flatMap((g) => g.upsertCards || []);
          const deleteIdSet = new Set(opGroups.flatMap((g) => g.deleteCardIds || []));
          const upsertedById = new Map(upsertedCards.map((c) => [c.id, c]));
          const prevCollection = latest.collection;
          const nextCollection = prevCollection
            .filter((c) => !deleteIdSet.has(c.id))
            .map((c) => upsertedById.get(c.id) || c);
          const touchedIds = Array.from(new Set([...upsertedCards.map((c) => c.id), ...deleteIdSet]));
          bumpMutationEpoch();
          const revs = bumpEntityRevisions(touchedIds.map((id) => `card:${id}`));
          set({ collection: nextCollection });

          if (latest.user) {
            beginStreamWrite('cards');
            try {
              await commitAtomicVaultOps(latest.user.uid, {
                opGroups,
                alreadySanitized: true,
              });
            } catch (err) {
              if (activeVaultSessionId === sessionId) {
                const partialCommit = Boolean((err as { partialCommit?: boolean })?.partialCommit);
                if (partialCommit) {
                  void get().forceCloudSync({ silent: true });
                } else {
                  const rollbackIds = filterUnchangedRevisionIds('card:', revs);
                  if (rollbackIds.size > 0) {
                    set((st) => ({
                      collection: rollbackByIds(st.collection, rollbackIds, prevCollection),
                    }));
                  }
                }
              }
              get().addToast('Errore spostamento carte durante lo smontaggio su Cloud.', 'error');
              throw err;
            } finally {
              endStreamWrite('cards', sessionId);
            }
          } else {
            syncDemoIfNeeded();
          }
          if (activeVaultSessionId !== sessionId) {
            return {
              movedCopies,
              movedRecords,
              destinationAlbumId: destAlbum.id,
              destinationAlbumName: destAlbum.name,
              deletedSourceAlbum: false,
            };
          }
        }

        // 3. Delete empty source album if requested (deleteAlbum ALSO unlinks all decks pointing to sourceAlbumId
        //    in one single batch!). When deleteEmptyDeckAlbum is false, keep the empty album linked to the deck
        //    so the user can re-assemble into it with 1 click.
        let deletedSourceAlbum = false;
        if (willDeleteSource) {
          const afterMove = get();
          const stillHasCards = afterMove.collection.some((c) => c.albumId === sourceAlbum.id);
          if (!stillHasCards && afterMove.meta.albums.length > 1) {
            await afterMove.deleteAlbum(sourceAlbum.id);
            deletedSourceAlbum = true;
          }
        }

        trackActivity(
          'deck',
          'deck_disassemble',
          `Smontato mazzo (${movedCopies} copie spostate in ${destAlbum.name})`
        );

        return {
          movedCopies,
          movedRecords,
          destinationAlbumId: destAlbum.id,
          destinationAlbumName: destAlbum.name,
          deletedSourceAlbum,
        };
      } finally {
        inFlightDisassembleAlbumIds.delete(options.sourceAlbumId);
      }
    },

    restoreJsonBackup: async (rawJson, onProgress) => {
      if (restoreRunning) {
        throw new Error('Un ripristino del backup è già in corso. Attendi il completamento.');
      }
      onProgress?.(5, 'Validazione e normalizzazione backup...');
      const validation = validateBackupPayload(rawJson);
      if (!validation.valid) {
        throw new Error(validation.reason || 'Backup JSON non valido.');
      }
      const s = get();
      const startUid = s.user?.uid ?? null;
      const startDemo = s.isDemo;
      const sessionId = activeVaultSessionId;
      const hasCollection = Array.isArray(rawJson.collection);
      const hasWishlist = Array.isArray(rawJson.wishlist);
      const hasDecks = Array.isArray(rawJson.decks);
      const hasMeta =
        Boolean(rawJson.meta && typeof rawJson.meta === 'object' && !Array.isArray(rawJson.meta)) ||
        Array.isArray(rawJson.albums) ||
        Array.isArray(rawJson.wishlists) ||
        Array.isArray(rawJson.deckFolders) ||
        Array.isArray(rawJson.valueHistory) ||
        Array.isArray(rawJson.matchHistory) ||
        Boolean(rawJson.priceSettings && typeof rawJson.priceSettings === 'object' && !Array.isArray(rawJson.priceSettings));

      const oldShareIdsSet = new Set<string>(
        hasDecks ? s.decks.map((d) => d.shareId).filter((id): id is string => Boolean(id)) : []
      );
      if (s.user && !s.metaHydrated && hasMeta) {
        throw new Error('Attendi il caricamento del profilo Cloud prima di ripristinare il backup.');
      }
      const normalized = normalizeBackupOrV1Data(rawJson, s.meta);

      restoreRunning = true;
      activeCriticalOpsCount++;
      let pausedListenersForRestore = false;
      const fallbackName = s.user?.displayName || s.user?.email?.split('@')[0] || 'Collezionista';
      const fallbackEmail = s.user?.email || '';
      try {
        const ensureSameSession = () => {
          const cur = get();
          if (
            activeVaultSessionId !== sessionId ||
            (cur.user?.uid ?? null) !== startUid ||
            cur.isDemo !== startDemo
          ) {
            throw new Error('Sessione cambiata durante il ripristino del backup.');
          }
        };

        if (s.user) {
          // If decks stream has not confirmed from server yet (unreceived OR cache-only), discover server shareIds
          // before overwriting so cross-device public_decks shares are never orphaned!
          if (hasDecks && (!streamSyncState.decks.received || streamSyncState.decks.fromCache)) {
            try {
              const serverSnap = await fetchUserVaultFromServer(s.user.uid, fallbackName, fallbackEmail);
              ensureSameSession();
              for (const d of serverSnap.decks) {
                if (d.shareId) oldShareIdsSet.add(d.shareId);
              }
            } catch (err) {
              if (err instanceof Error && err.message.includes('Sessione cambiata')) throw err;
              // Best-effort share cleanup discovery
            }
          }
          // Pause live Firestore snapshots during bulk upload+prune to avoid hundreds of intermediate re-renders
          const activeUnsub = get()._unsubscribeVault;
          if (activeUnsub) {
            activeUnsub();
            set({ _unsubscribeVault: null });
            pausedListenersForRestore = true;
            listenersPausedForRestore = true;
          }
          await reconnectFirestoreNetwork(false);
          ensureSameSession();
          const cardsTotal = hasCollection ? normalized.cards.length : 0;
          const wishTotal = hasWishlist ? normalized.wishlist.length : 0;
          const decksTotal = hasDecks ? normalized.decks.length : 0;
          const totalDocs = cardsTotal + wishTotal + decksTotal;
          let uploadedBase = 0;

          const reportUpload = (doneInSection: number, label: string) => {
            const pct =
              totalDocs > 0
                ? 10 + Math.round(((uploadedBase + doneInSection) / totalDocs) * 75)
                : 85;
            onProgress?.(Math.min(85, pct), label);
          };

          // Safe write-before-delete order: upload ONLY sections present in backup, then prune obsolete IDs in those sections only!
          if (hasCollection && normalized.cards.length) {
            reportUpload(0, `Caricamento collezione (0/${cardsTotal})...`);
            await upsertCardsBatch(
              s.user.uid,
              normalized.cards,
              (done, total) => {
                reportUpload(done, `Caricamento collezione (${done}/${total})...`);
              },
              { alreadySanitized: true }
            );
            ensureSameSession();
            uploadedBase += cardsTotal;
          }
          if (hasWishlist && normalized.wishlist.length) {
            reportUpload(0, `Caricamento wishlist (0/${wishTotal})...`);
            await upsertWishlistBatch(
              s.user.uid,
              normalized.wishlist,
              (done, total) => {
                reportUpload(done, `Caricamento wishlist (${done}/${total})...`);
              },
              { alreadySanitized: true }
            );
            ensureSameSession();
            uploadedBase += wishTotal;
          }
          if (hasDecks && normalized.decks.length) {
            reportUpload(0, `Caricamento mazzi (0/${decksTotal})...`);
            await upsertDecksBatch(
              s.user.uid,
              normalized.decks,
              (done, total) => {
                reportUpload(done, `Caricamento mazzi (${done}/${total})...`);
              },
              { alreadySanitized: true }
            );
            ensureSameSession();
            uploadedBase += decksTotal;
          }
          if (hasMeta) {
            onProgress?.(88, 'Salvataggio profilo e impostazioni...');
            await saveProfileMeta(s.user.uid, normalized.meta);
            ensureSameSession();
          }

          const pruneOps: Promise<void>[] = [];
          if (hasCollection) {
            const cardIds = new Set(normalized.cards.map((c) => c.id));
            pruneOps.push(deleteObsoleteSubcollectionDocs(s.user.uid, 'cards', cardIds));
          }
          if (hasWishlist) {
            const wishIds = new Set(normalized.wishlist.map((w) => w.id));
            pruneOps.push(deleteObsoleteSubcollectionDocs(s.user.uid, 'wishlist', wishIds));
          }
          if (hasDecks) {
            const deckIds = new Set(normalized.decks.map((d) => d.id));
            pruneOps.push(deleteObsoleteSubcollectionDocs(s.user.uid, 'decks', deckIds));
          }
          if (pruneOps.length) {
            onProgress?.(92, 'Pulizia dati precedenti su Cloud...');
            await Promise.all(pruneOps);
            ensureSameSession();
          }

          // Clean up orphaned public deck shares only if decks were replaced
          const oldShareIds = Array.from(oldShareIdsSet);
          if (oldShareIds.length) {
            onProgress?.(96, 'Aggiornamento link condivisi...');
            await Promise.all(oldShareIds.map((sid) => deletePublicDeckShareDoc(sid, true)));
            ensureSameSession();
          }

          onProgress?.(97, 'Verifica conferma salvataggio su Cloud...');
          const flushed = await flushPendingFirestoreWrites(20000);
          ensureSameSession();
          if (!flushed) {
            set({ syncStatus: 'pending', syncHasPendingWrites: true });
            get().addToast(
              'Backup salvato in locale: conferma Cloud ancora in corso. Controlla la connessione o premi "Forza sincronizzazione Cloud".',
              'warning'
            );
          }
        }

        ensureSameSession();
        onProgress?.(98, 'Aggiornamento Vault locale...');
        const cleanMeta = stripUndefined(normalized.meta);
        const cleanCards = stripUndefined(normalized.cards);
        const cleanWishlist = stripUndefined(normalized.wishlist);
        const cleanDecks = stripUndefined(normalized.decks);

        bumpMutationEpoch();
        for (const [k, v] of entityMutationRevisions) {
          entityMutationRevisions.set(k, v + 1);
        }
        for (const [k, v] of deckSaveRevisions) {
          deckSaveRevisions.set(k, v + 1);
        }
        // On partial backup restoring meta without decks/collection/wishlist, prune dangling albumId/folderId/wishlistId references
        let cleanedExistingDecks: DeckRecord[] | null = null;
        let cleanedExistingCards: CardRecord[] | null = null;
        let cleanedExistingWishlist: WishlistRecord[] | null = null;
        if (hasMeta) {
          const validRestoredAlbumIds = new Set(cleanMeta.albums.map((a) => a.id));
          const validRestoredFolderIds = new Set(cleanMeta.deckFolders.map((f) => f.id));
          const validRestoredWishIds = new Set(cleanMeta.wishlists.map((w) => w.id));
          const fallbackAlbumId = cleanMeta.albums[0]?.id || 'album_main';
          const fallbackWishId = cleanMeta.wishlists[0]?.id || 'wish_main';

          if (!hasDecks) {
            const currentDecks = get().decks;
            const mutatedExisting: DeckRecord[] = [];
            cleanedExistingDecks = currentDecks.map((d) => {
              const badFolder = Boolean(d.folderId && !validRestoredFolderIds.has(d.folderId));
              const badLinked = Boolean(d.linkedAlbumId && !validRestoredAlbumIds.has(d.linkedAlbumId));
              if (!badFolder && !badLinked) return d;
              const fixed = {
                ...d,
                ...(badFolder ? { folderId: undefined } : {}),
                ...(badLinked ? { linkedAlbumId: undefined } : {}),
                updatedAt: Date.now(),
              };
              mutatedExisting.push(fixed);
              return fixed;
            });
            if (mutatedExisting.length > 0 && s.user) {
              beginStreamWrite('decks');
              void upsertDecksBatch(s.user.uid, mutatedExisting)
                .catch(() => {})
                .finally(() => endStreamWrite('decks', sessionId));
            }
          }
          if (!hasCollection) {
            const mutatedCards: CardRecord[] = [];
            cleanedExistingCards = get().collection.map((c) => {
              if (c.albumId && validRestoredAlbumIds.has(c.albumId)) return c;
              const fixed = sanitizeCardForFirestore({ ...c, albumId: fallbackAlbumId, updatedAt: Date.now() });
              mutatedCards.push(fixed);
              return fixed;
            });
            if (mutatedCards.length > 0 && s.user) {
              beginStreamWrite('cards');
              void upsertCardsBatch(s.user.uid, mutatedCards, undefined, { alreadySanitized: true })
                .catch(() => {})
                .finally(() => endStreamWrite('cards', sessionId));
            }
          }
          if (!hasWishlist) {
            const mutatedWish: WishlistRecord[] = [];
            cleanedExistingWishlist = get().wishlist.map((w) => {
              if (w.wishlistId && validRestoredWishIds.has(w.wishlistId)) return w;
              const fixed = sanitizeWishlistForFirestore({ ...w, wishlistId: fallbackWishId });
              mutatedWish.push(fixed);
              return fixed;
            });
            if (mutatedWish.length > 0 && s.user) {
              beginStreamWrite('wishlist');
              void upsertWishlistBatch(s.user.uid, mutatedWish, undefined, { alreadySanitized: true })
                .catch(() => {})
                .finally(() => endStreamWrite('wishlist', sessionId));
            }
          }
        }
        set({
          ...(hasMeta ? { meta: cleanMeta } : {}),
          ...(hasCollection
            ? { collection: cleanCards }
            : cleanedExistingCards
              ? { collection: cleanedExistingCards }
              : {}),
          ...(hasWishlist
            ? { wishlist: cleanWishlist }
            : cleanedExistingWishlist
              ? { wishlist: cleanedExistingWishlist }
              : {}),
          ...(hasDecks
            ? { decks: cleanDecks }
            : cleanedExistingDecks
              ? { decks: cleanedExistingDecks }
              : {}),
        });
        if (!s.user) {
          syncDemoIfNeeded();
        } else if (s.user.emailVerified) {
          // Privacy guard after restore: disable trade binder sharing if restored albums no longer contain it,
          // and immediately sync friend_shares so deleted/unpublished decks don't linger if user logs out quickly.
          const fState = getLoadedFriendsStore()?.getState();
          const fProfile = fState?.myProfile;
          if (fState && fProfile) {
            const restoredAlbums = hasMeta ? cleanMeta.albums : get().meta.albums;
            const restoredCardsList = hasCollection ? cleanCards : get().collection;
            const restoredWishList = hasWishlist ? cleanWishlist : get().wishlist;
            const restoredDecksList = hasDecks ? cleanDecks : get().decks;
            const missingTradeAlbum =
              fProfile.shareTradeBinder &&
              !restoredAlbums.some((a) => a.id === fProfile.tradeBinderAlbumId);
            if (missingTradeAlbum) {
              void fState
                .updatePrivacy({
                  uid: s.user.uid,
                  displayName: get().meta.displayName,
                  patch: {
                    shareTradeBinder: false,
                    tradeBinderAlbumId: restoredAlbums[0]?.id || 'album_trades',
                  },
                  collection: restoredCardsList,
                  wishlist: restoredWishList,
                  decks: restoredDecksList,
                  albums: restoredAlbums,
                })
                .catch(() => {});
            } else if (fProfile.shareDecks || fProfile.shareTradeBinder || fProfile.shareWishlist) {
              void fState
                .syncShares({
                  uid: s.user.uid,
                  collection: restoredCardsList,
                  wishlist: restoredWishList,
                  decks: restoredDecksList,
                  albums: restoredAlbums,
                  targets: {
                    tradeBinder: hasCollection || hasMeta,
                    wishlist: hasWishlist,
                    decks: hasDecks,
                  },
                })
                .catch(() => {});
            }
          }
        }
        const restoredCards = hasCollection ? normalized.cards.length : 0;
        const restoredWish = hasWishlist ? normalized.wishlist.length : 0;
        const restoredDecks = hasDecks ? normalized.decks.length : 0;
        trackActivity(
          'import_export',
          'backup_restore',
          `Ripristinato backup JSON (${restoredCards} carte, ${restoredDecks} mazzi)`
        );
        onProgress?.(100, 'Ripristino completato!');
        return {
          cards: restoredCards,
          wishlist: restoredWish,
          decks: restoredDecks,
        };
      } finally {
        restoreRunning = false;
        activeCriticalOpsCount = Math.max(0, activeCriticalOpsCount - 1);
        if (pausedListenersForRestore) {
          listenersPausedForRestore = false;
        }
        if (
          pausedListenersForRestore &&
          s.user &&
          activeVaultSessionId === sessionId &&
          (get().user?.uid ?? null) === startUid &&
          !get().isDemo
        ) {
          attachVaultListeners(s.user.uid, fallbackName, fallbackEmail, sessionId);
        }
      }
    },

    clearAllCollection: async () => {
      const s = get();
      const prevCollection = s.collection;
      const allIds = new Set(prevCollection.map((c) => c.id));
      bumpMutationEpoch();
      const revs = bumpEntityRevisions(Array.from(allIds, (id) => `card:${id}`));
      const sessionId = activeVaultSessionId;
      set({ collection: [] });
      if (s.user) {
        beginStreamWrite('cards');
        try {
          await clearUserSubcollection(s.user.uid, 'cards');
        } catch (err) {
          if (activeVaultSessionId === sessionId) {
            const rollbackIds = filterUnchangedRevisionIds('card:', revs);
            if (rollbackIds.size > 0) {
              set((st) => ({
                collection: rollbackByIds(st.collection, rollbackIds, prevCollection),
              }));
            }
          }
          get().addToast('Errore svuotamento collezione su Cloud.', 'error');
          throw err;
        } finally {
          endStreamWrite('cards', sessionId);
        }
      } else {
        syncDemoIfNeeded();
      }
      if (activeVaultSessionId !== sessionId) return;
      await bumpTodaySnapshot();
      trackActivity('collection', 'collection_clear', 'Svuotata intera Collezione');
    },

    loadDemoDataIntoVault: async () => {
      const s = get();
      const sessionId = activeVaultSessionId;
      const seed = createDemoSeed();
      const mainAlbumId = s.meta.albums[0]?.id || 'album_main';
      const tradeAlbumId = s.meta.albums.find((a) => a.id === 'album_trades')?.id || mainAlbumId;
      const mainWishId = s.meta.wishlists[0]?.id || 'wish_main';

      // Always generate fresh IDs and map to actual existing albums/wishlists
      const freshCards: CardRecord[] = seed.collection.map((c) => ({
        ...c,
        id: generateId('card'),
        albumId: c.albumId === 'album_trades' ? tradeAlbumId : mainAlbumId,
      }));
      const freshWish: WishlistRecord[] = seed.wishlist.map((w) => ({
        ...w,
        id: generateId('wish'),
        wishlistId: mainWishId,
      }));

      await get().addCardsBulk(freshCards);
      if (activeVaultSessionId !== sessionId) return;
      await get().addWishlistBulk(freshWish);
      if (activeVaultSessionId !== sessionId) return;
      for (const d of seed.decks) {
        if (activeVaultSessionId !== sessionId) return;
        await get().createDeck(d);
      }
      if (activeVaultSessionId === sessionId) {
        get().addToast('Dati dimostrativi caricati nel Vault!', 'success');
      }
    },
  };
});

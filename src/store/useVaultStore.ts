import { create } from 'zustand';
import type { User } from 'firebase/auth';
import { updateAuthDisplayName } from '../lib/firebase';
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
  deleteCardsBatch,
  deleteDeckDoc,
  deleteWishlistItem,
  normalizeBackupOrV1Data,
  publishDeckShare,
  saveProfileMeta,
  subscribeUserVault,
  unpublishDeckShare,
  upsertCard,
  upsertCardsBatch,
  upsertDeck,
  upsertDecksBatch,
  upsertWishlistBatch,
  upsertWishlistItem,
} from '../lib/firestoreVault';
import { generateId, normalizeCardName } from '../lib/mtgUtils';
import { syncAllVaultPrices } from '../lib/scryfall';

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
      image: 'https://cards.scryfall.io/normal/front/2/d/2d47121d-8b90-4d8a-9dd4-2d374f0af0c5.jpg',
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
      image: 'https://cards.scryfall.io/normal/front/d/6/d6914dba-0d27-4055-ac34-b3ebf5802221.jpg',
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
      image: 'https://cards.scryfall.io/normal/front/d/0/d0d33d52-3d28-4635-b985-51e126289259.jpg',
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
      image: 'https://cards.scryfall.io/normal/front/b/1/b16321b6-3e28-424b-ac72-9f8cc4ed6459.jpg',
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
      image: 'https://api.scryfall.com/cards/named?exact=Arcane+Signet&set=eld&format=image&version=normal',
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
      image: 'https://cards.scryfall.io/normal/front/1/2/129d1bbd-83ad-4953-bf6d-b55989b2529c.jpg',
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
      image: 'https://cards.scryfall.io/normal/front/d/f/dfb7c4b9-f2f4-4d4e-baf2-86551c8150fe.jpg',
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
      image: 'https://cards.scryfall.io/normal/front/8/6/861b5889-0183-4bee-afeb-a4b2aa700a8e.jpg',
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

  const today = new Date().toISOString().slice(0, 10);
  const meta: UserProfileMeta = {
    ...DEFAULT_PROFILE_META('Modalità Demo', 'demo@arcanevault.local'),
    valueHistory: [
      { date: '2026-11-01', totalValue: 64.5, totalCards: 11 },
      { date: '2026-11-15', totalValue: 70.1, totalCards: 13 },
      { date: today, totalValue: 74.1, totalCards: 13 },
    ],
  };

  return { meta, collection: demoCards, wishlist: demoWish, decks: demoDecks };
}

function loadDemoState(): DemoSeedPayload {
  try {
    const raw = localStorage.getItem(DEMO_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as DemoSeedPayload;
      if (parsed && Array.isArray(parsed.collection) && parsed.meta) {
        return parsed;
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

function persistDemoState(state: DemoSeedPayload) {
  try {
    localStorage.setItem(DEMO_STORAGE_KEY, JSON.stringify(state));
  } catch {
    // ignore
  }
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

export interface VaultState {
  authReady: boolean;
  metaHydrated: boolean;
  user: User | null;
  isDemo: boolean;
  syncStatus: 'idle' | 'syncing' | 'synced' | 'error' | 'demo';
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
  addCardsBulk: (cards: CardRecord[]) => Promise<void>;
  updateCard: (card: CardRecord) => Promise<void>;
  deleteCards: (cardIds: string[]) => Promise<void>;
  moveCardsToAlbum: (cardIds: string[], albumId: string) => Promise<void>;
  mergeDuplicateGroups: (groups: CardRecord[][]) => Promise<number>;
  applyTradeToCollection: (
    given: Array<{ cardId: string; qty: number }>,
    received: Array<Omit<CardRecord, 'id' | 'addedAt'>>
  ) => Promise<void>;

  // Albums / Wishlists / Folders / Meta
  saveMeta: (patch: Partial<UserProfileMeta>) => Promise<void>;
  setNickname: (nickname: string) => Promise<void>;
  addAlbum: (album: Omit<Album, 'id'>) => Promise<Album>;
  updateAlbum: (album: Album) => Promise<void>;
  clearAlbumCards: (albumId: string) => Promise<void>;
  deleteAlbum: (albumId: string) => Promise<void>;
  addWishlistMeta: (wl: Omit<WishlistMeta, 'id'>) => Promise<WishlistMeta>;
  updateWishlistMeta: (wl: WishlistMeta) => Promise<void>;
  deleteWishlistMeta: (wishlistId: string) => Promise<void>;
  addDeckFolder: (folder: Omit<DeckFolder, 'id'>) => Promise<DeckFolder>;
  updateDeckFolder: (folder: DeckFolder, assignDeckIds?: string[]) => Promise<void>;
  deleteDeckFolder: (folderId: string) => Promise<void>;
  recordValueSnapshot: () => Promise<void>;
  recordMatchHistory: (entry: Omit<MatchHistoryEntry, 'id'>) => Promise<void>;
  deleteMatchHistory: (matchId: string) => Promise<void>;

  // Wishlist CRUD
  addWishlistItem: (item: Omit<WishlistRecord, 'id' | 'addedAt'>) => Promise<void>;
  addWishlistBulk: (items: WishlistRecord[]) => Promise<void>;
  updateWishlistItem: (item: WishlistRecord) => Promise<void>;
  deleteWishlistItem: (itemId: string) => Promise<void>;
  moveWishlistToCollection: (itemId: string, albumId?: string) => Promise<void>;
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

  // Backup / Restore / Reset
  restoreJsonBackup: (rawJson: Record<string, unknown>) => Promise<{ cards: number; wishlist: number; decks: number }>;
  clearAllCollection: () => Promise<void>;
  loadDemoDataIntoVault: () => Promise<void>;
}

export const useVaultStore = create<VaultState>((set, get) => {
  const syncDemoIfNeeded = () => {
    const s = get();
    if (s.isDemo) {
      persistDemoState({
        meta: s.meta,
        collection: s.collection,
        wishlist: s.wishlist,
        decks: s.decks,
      });
    }
  };

  const bumpTodaySnapshot = async () => {
    const s = get();
    const today = new Date().toISOString().slice(0, 10);
    const totalValue = Number(
      s.collection.reduce((sum, c) => sum + (c.priceEur || 0) * (c.qty || 1), 0).toFixed(2)
    );
    const totalCards = s.collection.reduce((sum, c) => sum + (c.qty || 1), 0);
    const prev = s.meta.valueHistory.find((p) => p.date === today);
    if (prev && prev.totalValue === totalValue && prev.totalCards === totalCards) return;
    const filtered = s.meta.valueHistory.filter((p) => p.date !== today);
    const nextHistory = [...filtered, { date: today, totalValue, totalCards }].slice(-180);
    await s.saveMeta({ valueHistory: nextHistory });
  };

  return {
    authReady: false,
    metaHydrated: false,
    user: null,
    isDemo: false,
    syncStatus: 'idle',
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
      set((s) => ({ toasts: [...s.toasts.slice(-4), { id, message, type }] }));
      setTimeout(() => {
        set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) }));
      }, 4200);
    },

    removeToast: (id) => set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) })),

    setAuthUser: (user) => {
      const prevUnsub = get()._unsubscribeVault;
      if (prevUnsub) prevUnsub();

      if (!user) {
        if (get().isDemo) {
          set({ authReady: true, user: null, _unsubscribeVault: null });
          return;
        }
        set({
          authReady: true,
          metaHydrated: false,
          user: null,
          syncStatus: 'idle',
          syncError: null,
          meta: DEFAULT_PROFILE_META(),
          collection: [],
          wishlist: [],
          decks: [],
          _unsubscribeVault: null,
        });
        return;
      }

      set({
        authReady: true,
        metaHydrated: false,
        user,
        isDemo: false,
        syncStatus: 'syncing',
        syncError: null,
      });

      const unsub = subscribeUserVault(
        user.uid,
        user.displayName || user.email?.split('@')[0] || 'Collezionista',
        user.email || '',
        {
          onMeta: (meta) => set({ meta, metaHydrated: true, syncStatus: 'synced', syncError: null }),
          onCards: (collection) => set({ collection, syncStatus: 'synced' }),
          onWishlist: (wishlist) => set({ wishlist, syncStatus: 'synced' }),
          onDecks: (decks) => set({ decks, syncStatus: 'synced' }),
          onError: (err) => {
            set({
              syncStatus: 'error',
              syncError: err.message || 'Errore sincronizzazione Firestore',
            });
          },
        }
      );

      set({ _unsubscribeVault: unsub });
    },

    enterDemoMode: () => {
      const prevUnsub = get()._unsubscribeVault;
      if (prevUnsub) prevUnsub();
      const demo = loadDemoState();
      set({
        authReady: true,
        metaHydrated: true,
        user: null,
        isDemo: true,
        syncStatus: 'demo',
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
      set({
        isDemo: false,
        metaHydrated: false,
        syncStatus: 'idle',
        collection: [],
        wishlist: [],
        decks: [],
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

      set({ priceSyncRunning: true, priceSyncProgress: 'Connessione a Scryfall...' });
      try {
        const res = await syncAllVaultPrices(
          s.collection,
          s.wishlist,
          s.decks,
          s.meta.priceSettings,
          (done, total) => set({ priceSyncProgress: `Scryfall ${done}/${total}...` })
        );

        // Abort commit if user logged out or switched demo/account mode mid-sync
        const latest = get();
        if ((latest.user?.uid ?? null) !== startUid || latest.isDemo !== startDemo) {
          return;
        }

        // Merge updated records by ID so concurrent edits/additions/deletions during sync are preserved
        const colById = new Map(res.collection.map((c) => [c.id, c]));
        const mergedCollection = latest.collection.map((cur) => {
          const upd = colById.get(cur.id);
          return upd ? { ...upd, qty: cur.qty, albumId: cur.albumId, tags: cur.tags, notes: cur.notes } : cur;
        });

        const wishById = new Map(res.wishlist.map((w) => [w.id, w]));
        const mergedWishlist = latest.wishlist.map((cur) => {
          const upd = wishById.get(cur.id);
          return upd ? { ...upd, qty: cur.qty, wishlistId: cur.wishlistId, priority: cur.priority, targetPriceEur: cur.targetPriceEur } : cur;
        });

        const deckById = new Map(res.decks.map((d) => [d.id, d]));
        const mergedDecks = latest.decks.map((cur) => deckById.get(cur.id) || cur);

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
          if (mergedCollection.length) await upsertCardsBatch(latest.user.uid, mergedCollection);
          if (mergedWishlist.length) await upsertWishlistBatch(latest.user.uid, mergedWishlist);
          if (mergedDecks.length) await upsertDecksBatch(latest.user.uid, mergedDecks);
        }

        await get().saveMeta({ priceSettings: nextSettings });
        await bumpTodaySnapshot();
        syncDemoIfNeeded();

        const alertCount = mergedWishlist.filter((w) => {
          const underTarget = Boolean(w.targetPriceEur && w.targetPriceEur > 0 && w.priceEur <= w.targetPriceEur);
          const base = w.initialPrice && w.initialPrice > 0 ? w.initialPrice : w.priceEur;
          const bigDrop = base > 0 && w.priceEur <= base * 0.9;
          return underTarget || bigDrop;
        }).length;

        if (!silent) {
          get().addToast('Prezzi EUR aggiornati su Collezione, Wishlist e Mazzi!', 'success');
        }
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
        set({ priceSyncRunning: false, priceSyncProgress: '' });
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
      const incoming: CardRecord = {
        ...raw,
        id: raw.id || generateId('card'),
        setCode: (raw.setCode || '???').toUpperCase(),
        language: raw.language || 'IT',
        initialPrice: raw.initialPrice ?? raw.priceEur,
        addedAt: Date.now(),
        updatedAt: Date.now(),
      };
      const key = getCardDedupKey(incoming);
      const existing = s.collection.find((c) => getCardDedupKey(c) === key);

      let target: CardRecord;
      if (existing) {
        target = {
          ...existing,
          qty: existing.qty + (incoming.qty || 1),
          priceEur: incoming.priceEur > 0 ? incoming.priceEur : existing.priceEur,
          image: incoming.image || existing.image,
          imageBack: incoming.imageBack || existing.imageBack,
          tags: Array.from(new Set([...(existing.tags || []), ...(incoming.tags || [])])),
          updatedAt: Date.now(),
        };
        set((st) => ({
          collection: st.collection.map((c) => (c.id === existing.id ? target : c)),
        }));
      } else {
        target = incoming;
        set((st) => ({ collection: [target, ...st.collection] }));
      }

      if (s.user) {
        await upsertCard(s.user.uid, target);
      } else {
        syncDemoIfNeeded();
      }
      await bumpTodaySnapshot();
    },

    addCardsBulk: async (cards) => {
      const s = get();
      if (!cards.length) return;
      const byKey = new Map<string, CardRecord>();
      for (const c of s.collection) {
        byKey.set(getCardDedupKey(c), c);
      }
      const changedById = new Map<string, CardRecord>();
      for (const incoming of cards) {
        const normalized: CardRecord = {
          ...incoming,
          setCode: (incoming.setCode || '???').toUpperCase(),
          language: incoming.language || 'IT',
          initialPrice: incoming.initialPrice ?? incoming.priceEur,
        };
        const key = getCardDedupKey(normalized);
        const prev = byKey.get(key);
        if (prev) {
          const merged: CardRecord = {
            ...prev,
            qty: prev.qty + normalized.qty,
            priceEur: normalized.priceEur > 0 ? normalized.priceEur : prev.priceEur,
            image: normalized.image || prev.image,
            imageBack: normalized.imageBack || prev.imageBack,
            tags: Array.from(new Set([...(prev.tags || []), ...(normalized.tags || [])])),
            updatedAt: Date.now(),
          };
          byKey.set(key, merged);
          changedById.set(merged.id, merged);
        } else {
          const fresh: CardRecord = {
            ...normalized,
            id: normalized.id || generateId('card'),
            addedAt: normalized.addedAt || Date.now(),
            updatedAt: Date.now(),
          };
          byKey.set(key, fresh);
          changedById.set(fresh.id, fresh);
        }
      }

      set({ collection: Array.from(byKey.values()) });
      if (s.user) {
        await upsertCardsBatch(s.user.uid, Array.from(changedById.values()));
      } else {
        syncDemoIfNeeded();
      }
      await bumpTodaySnapshot();
    },

    updateCard: async (card) => {
      const s = get();
      const updated = { ...card, updatedAt: Date.now() };
      set((st) => ({
        collection: st.collection.map((c) => (c.id === updated.id ? updated : c)),
      }));
      if (s.user) {
        await upsertCard(s.user.uid, updated);
      } else {
        syncDemoIfNeeded();
      }
      await bumpTodaySnapshot();
    },

    deleteCards: async (cardIds) => {
      const s = get();
      if (!cardIds.length) return;
      const idSet = new Set(cardIds);
      set((st) => ({ collection: st.collection.filter((c) => !idSet.has(c.id)) }));
      if (s.user) {
        await deleteCardsBatch(s.user.uid, cardIds);
      } else {
        syncDemoIfNeeded();
      }
      await bumpTodaySnapshot();
    },

    moveCardsToAlbum: async (cardIds, albumId) => {
      const s = get();
      const idSet = new Set(cardIds);
      const changed: CardRecord[] = [];
      const next = s.collection.map((c) => {
        if (!idSet.has(c.id)) return c;
        const u = { ...c, albumId, updatedAt: Date.now() };
        changed.push(u);
        return u;
      });
      set({ collection: next });
      if (s.user && changed.length) {
        await upsertCardsBatch(s.user.uid, changed);
      } else {
        syncDemoIfNeeded();
      }
    },

    mergeDuplicateGroups: async (groups) => {
      const s = get();
      const toUpsert: CardRecord[] = [];
      const toDelete: string[] = [];

      for (const group of groups) {
        if (group.length < 2) continue;
        const [primary, ...rest] = group;
        const totalQty = group.reduce((sum, c) => sum + (c.qty || 1), 0);
        const mergedTags = Array.from(new Set(group.flatMap((c) => c.tags || [])));
        const mergedNotes = group
          .map((c) => c.notes?.trim())
          .filter(Boolean)
          .join(' | ');
        const merged: CardRecord = {
          ...primary,
          qty: totalQty,
          tags: mergedTags,
          notes: mergedNotes || primary.notes,
          updatedAt: Date.now(),
        };
        toUpsert.push(merged);
        for (const r of rest) toDelete.push(r.id);
      }

      if (!toDelete.length) return 0;
      const delSet = new Set(toDelete);
      const upMap = new Map(toUpsert.map((u) => [u.id, u]));

      set((st) => ({
        collection: st.collection
          .filter((c) => !delSet.has(c.id))
          .map((c) => upMap.get(c.id) || c),
      }));

      if (s.user) {
        await upsertCardsBatch(s.user.uid, toUpsert);
        await deleteCardsBatch(s.user.uid, toDelete);
      } else {
        syncDemoIfNeeded();
      }
      return toDelete.length;
    },

    applyTradeToCollection: async (given, received) => {
      const s = get();
      const givenByCardId = new Map<string, number>();
      for (const g of given) {
        givenByCardId.set(g.cardId, (givenByCardId.get(g.cardId) || 0) + Math.max(0, g.qty || 0));
      }

      const toUpdate: CardRecord[] = [];
      const toDelete: string[] = [];

      for (const [cardId, qtyToGive] of givenByCardId) {
        if (qtyToGive <= 0) continue;
        const found = s.collection.find((c) => c.id === cardId);
        if (!found) continue;
        const remaining = (found.qty || 1) - qtyToGive;
        if (remaining <= 0) toDelete.push(found.id);
        else toUpdate.push({ ...found, qty: remaining, updatedAt: Date.now() });
      }

      if (toDelete.length) await get().deleteCards(toDelete);
      if (toUpdate.length) {
        const upMap = new Map(toUpdate.map((u) => [u.id, u]));
        set((st) => ({
          collection: st.collection.map((c) => upMap.get(c.id) || c),
        }));
        if (s.user) await upsertCardsBatch(s.user.uid, toUpdate);
      }

      if (received.length) {
        const fresh: CardRecord[] = received.map((r) => ({
          ...r,
          id: generateId('card'),
          addedAt: Date.now(),
          updatedAt: Date.now(),
        }));
        await get().addCardsBulk(fresh);
      }
      await bumpTodaySnapshot();
      syncDemoIfNeeded();
    },

    saveMeta: async (patch) => {
      const s = get();
      const nextMeta: UserProfileMeta = {
        ...s.meta,
        ...patch,
        updatedAt: Date.now(),
      };
      set({ meta: nextMeta });
      if (s.user) {
        await saveProfileMeta(s.user.uid, nextMeta);
      } else {
        syncDemoIfNeeded();
      }
    },

    setNickname: async (nickname) => {
      const clean = nickname.trim();
      if (!clean) return;
      await get().saveMeta({ displayName: clean, nicknameConfirmed: true });
      try {
        await updateAuthDisplayName(clean);
      } catch {
        // Non-fatal: Firestore profile meta is already saved
      }
      get().addToast(`Nickname impostato: ${clean}`, 'success');
    },

    addAlbum: async (album) => {
      const created: Album = { ...album, id: generateId('album'), createdAt: Date.now() };
      const s = get();
      await s.saveMeta({ albums: [...s.meta.albums, created] });
      return created;
    },

    updateAlbum: async (album) => {
      const s = get();
      await s.saveMeta({
        albums: s.meta.albums.map((a) => (a.id === album.id ? album : a)),
      });
    },

    clearAlbumCards: async (albumId) => {
      const s = get();
      const ids = s.collection.filter((c) => c.albumId === albumId).map((c) => c.id);
      if (ids.length) await s.deleteCards(ids);
    },

    deleteAlbum: async (albumId) => {
      const s = get();
      if (s.meta.albums.length <= 1) {
        s.addToast('Devi mantenere almeno un album.', 'warning');
        return;
      }
      const fallback = s.meta.albums.find((a) => a.id !== albumId) || DEFAULT_ALBUMS[0];
      const affectedIds = s.collection.filter((c) => c.albumId === albumId).map((c) => c.id);
      if (affectedIds.length) {
        await s.moveCardsToAlbum(affectedIds, fallback.id);
      }
      await get().saveMeta({ albums: get().meta.albums.filter((a) => a.id !== albumId) });
    },

    addWishlistMeta: async (wl) => {
      const created: WishlistMeta = { ...wl, id: generateId('wl'), createdAt: Date.now() };
      const s = get();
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
      const fallback = s.meta.wishlists.find((w) => w.id !== wishlistId) || DEFAULT_WISHLISTS[0];
      const affected = s.wishlist
        .filter((i) => i.wishlistId === wishlistId)
        .map((i) => ({ ...i, wishlistId: fallback.id }));
      set((st) => ({
        wishlist: st.wishlist.map((i) =>
          i.wishlistId === wishlistId ? { ...i, wishlistId: fallback.id } : i
        ),
      }));
      if (s.user && affected.length) {
        await upsertWishlistBatch(s.user.uid, affected);
      }
      await get().saveMeta({ wishlists: get().meta.wishlists.filter((w) => w.id !== wishlistId) });
    },

    addDeckFolder: async (folder) => {
      const created: DeckFolder = { ...folder, id: generateId('folder') };
      const s = get();
      await s.saveMeta({ deckFolders: [...s.meta.deckFolders, created] });
      return created;
    },

    updateDeckFolder: async (folder, assignDeckIds) => {
      const s = get();
      await s.saveMeta({
        deckFolders: s.meta.deckFolders.map((f) => (f.id === folder.id ? folder : f)),
      });
      if (assignDeckIds) {
        const assignSet = new Set(assignDeckIds);
        const changedDecks: DeckRecord[] = [];
        const nextDecks = s.decks.map((d) => {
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
          set({ decks: nextDecks });
          if (s.user) await upsertDecksBatch(s.user.uid, changedDecks);
          else syncDemoIfNeeded();
        }
      }
    },

    deleteDeckFolder: async (folderId) => {
      const s = get();
      const changed: DeckRecord[] = [];
      const nextDecks = s.decks.map((d) => {
        if (d.folderId !== folderId) return d;
        const u = { ...d, folderId: undefined, updatedAt: Date.now() };
        changed.push(u);
        return u;
      });
      if (changed.length) {
        set({ decks: nextDecks });
        if (s.user) await upsertDecksBatch(s.user.uid, changed);
      }
      await get().saveMeta({ deckFolders: get().meta.deckFolders.filter((f) => f.id !== folderId) });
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
    },

    deleteMatchHistory: async (matchId) => {
      const s = get();
      const prev = Array.isArray(s.meta.matchHistory) ? s.meta.matchHistory : [];
      await s.saveMeta({ matchHistory: prev.filter((m) => m.id !== matchId) });
      s.addToast('Partita rimossa dallo storico', 'info');
    },

    addWishlistItem: async (raw) => {
      const s = get();
      const wlId = raw.wishlistId || s.meta.wishlists[0]?.id || 'wish_main';
      const existing = s.wishlist.find(
        (w) =>
          w.wishlistId === wlId &&
          normalizeCardName(w.name) === normalizeCardName(raw.name) &&
          (w.setCode || '').toUpperCase() === (raw.setCode || '').toUpperCase() &&
          Boolean(w.foil) === Boolean(raw.foil)
      );

      let target: WishlistRecord;
      if (existing) {
        target = {
          ...existing,
          qty: (existing.qty || 1) + (raw.qty || 1),
          priceEur: raw.priceEur > 0 ? raw.priceEur : existing.priceEur,
          image: raw.image || existing.image,
        };
        set((st) => ({
          wishlist: st.wishlist.map((w) => (w.id === existing.id ? target : w)),
        }));
      } else {
        target = {
          ...raw,
          id: generateId('wish'),
          wishlistId: wlId,
          initialPrice: raw.initialPrice ?? raw.priceEur,
          condition: raw.condition || 'NM',
          language: raw.language || 'IT',
          addedAt: Date.now(),
        };
        set((st) => ({ wishlist: [target, ...st.wishlist] }));
      }

      if (s.user) {
        await upsertWishlistItem(s.user.uid, target);
      } else {
        syncDemoIfNeeded();
      }
    },

    addWishlistBulk: async (items) => {
      const s = get();
      if (!items.length) return;
      const byKey = new Map<string, WishlistRecord>();
      const makeKey = (w: WishlistRecord) =>
        `${w.wishlistId}|${normalizeCardName(w.name)}|${(w.setCode || '').toUpperCase()}|${w.foil ? 1 : 0}`;
      for (const w of s.wishlist) byKey.set(makeKey(w), w);
      const changedById = new Map<string, WishlistRecord>();
      for (const inc of items) {
        const k = makeKey(inc);
        const prev = byKey.get(k);
        if (prev) {
          const merged = { ...prev, qty: (prev.qty || 1) + (inc.qty || 1) };
          byKey.set(k, merged);
          changedById.set(merged.id, merged);
        } else {
          const fresh = { ...inc, id: inc.id || generateId('wish'), addedAt: inc.addedAt || Date.now() };
          byKey.set(k, fresh);
          changedById.set(fresh.id, fresh);
        }
      }
      set({ wishlist: Array.from(byKey.values()) });
      if (s.user) await upsertWishlistBatch(s.user.uid, Array.from(changedById.values()));
      else syncDemoIfNeeded();
    },

    updateWishlistItem: async (item) => {
      const s = get();
      set((st) => ({
        wishlist: st.wishlist.map((w) => (w.id === item.id ? item : w)),
      }));
      if (s.user) {
        await upsertWishlistItem(s.user.uid, item);
      } else {
        syncDemoIfNeeded();
      }
    },

    deleteWishlistItem: async (itemId) => {
      const s = get();
      set((st) => ({ wishlist: st.wishlist.filter((w) => w.id !== itemId) }));
      if (s.user) {
        await deleteWishlistItem(s.user.uid, itemId);
      } else {
        syncDemoIfNeeded();
      }
    },

    moveWishlistToCollection: async (itemId, albumId) => {
      const s = get();
      const item = s.wishlist.find((w) => w.id === itemId);
      if (!item) return;
      await s.addCard({
        scryfallId: item.scryfallId,
        name: item.name,
        printedName: item.printedName,
        setCode: item.setCode || '???',
        setName: item.setName,
        collectorNumber: item.collectorNumber,
        rarity: item.rarity,
        typeLine: item.typeLine,
        manaCost: item.manaCost,
        cmc: item.cmc,
        colors: item.colors,
        colorIdentity: item.colorIdentity,
        oracleText: item.oracleText,
        image: item.image,
        imageBack: item.imageBack,
        foil: Boolean(item.foil),
        condition: item.condition || 'NM',
        language: item.language || 'IT',
        qty: item.qty || 1,
        priceEur: item.priceEur || 0,
        initialPrice: item.priceEur || 0,
        pricesSnapshot: item.pricesSnapshot,
        cardmarketUrl: item.cardmarketUrl,
        edhrecUrl: item.edhrecUrl,
        legalities: item.legalities,
        tags: item.tags,
        albumId: albumId || s.meta.albums[0]?.id || 'album_main',
        notes: item.notes,
      });
      await s.deleteWishlistItem(itemId);
      s.addToast(`"${item.name}" spostata in Collezione!`, 'success');
    },

    moveCollectionCardToWishlist: async (cardId, wishlistId) => {
      const s = get();
      const c = s.collection.find((x) => x.id === cardId);
      if (!c) return;
      await s.addWishlistItem({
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
        image: c.image,
        imageBack: c.imageBack,
        foil: c.foil,
        condition: c.condition,
        language: c.language || 'IT',
        qty: c.qty || 1,
        priceEur: c.priceEur || 0,
        initialPrice: c.priceEur || 0,
        pricesSnapshot: c.pricesSnapshot,
        cardmarketUrl: c.cardmarketUrl,
        edhrecUrl: c.edhrecUrl,
        legalities: c.legalities,
        tags: c.tags,
        notes: c.notes,
        wishlistId: wishlistId || s.meta.wishlists[0]?.id || 'wish_main',
        priority: 'media',
      });
      await s.deleteCards([cardId]);
      s.addToast(`"${c.name}" spostata in Wishlist!`, 'success');
    },

    createDeck: async (raw) => {
      const s = get();
      const deck: DeckRecord = {
        ...raw,
        id: generateId('deck'),
        mainboard: raw.mainboard || [],
        sideboard: raw.sideboard || [],
        maybeboard: raw.maybeboard || [],
        customGroups: raw.customGroups || [],
        versions: raw.versions || [],
        createdAt: Date.now(),
        updatedAt: Date.now(),
      };
      set((st) => ({ decks: [deck, ...st.decks] }));
      if (s.user) {
        await upsertDeck(s.user.uid, deck);
      } else {
        syncDemoIfNeeded();
      }
      return deck;
    },

    saveDeck: async (deck) => {
      const s = get();
      const updated: DeckRecord = { ...deck, updatedAt: Date.now() };
      set((st) => ({
        decks: st.decks.map((d) => (d.id === updated.id ? updated : d)),
      }));
      if (s.user) {
        await upsertDeck(s.user.uid, updated);
        if (updated.isPublic && updated.shareId) {
          await publishDeckShare(s.user.uid, s.meta.displayName, updated);
        }
      } else {
        syncDemoIfNeeded();
      }
    },

    duplicateDeck: async (deckId) => {
      const s = get();
      const src = s.decks.find((d) => d.id === deckId);
      if (!src) return null;
      const cloned = await s.createDeck({
        ...structuredClone(src),
        name: `${src.name} (Copia)`,
        isPublic: false,
        shareId: undefined,
        versions: [],
      });
      s.addToast(`Mazzo "${cloned.name}" duplicato!`, 'success');
      return cloned;
    },

    deleteDeck: async (deckId) => {
      const s = get();
      const deck = s.decks.find((d) => d.id === deckId);
      set((st) => ({ decks: st.decks.filter((d) => d.id !== deckId) }));
      if (s.user) {
        if (deck?.isPublic && deck.shareId) {
          await unpublishDeckShare(s.user.uid, deck);
        }
        await deleteDeckDoc(s.user.uid, deckId);
      } else {
        syncDemoIfNeeded();
      }
    },

    addCardToDeck: async (deckId, rawCard, zone = 'mainboard') => {
      const s = get();
      const deck = s.decks.find((d) => d.id === deckId);
      if (!deck) return;
      const list = [...(deck[zone] || [])];
      const idx = list.findIndex((c) => normalizeCardName(c.name) === normalizeCardName(rawCard.name));
      if (idx >= 0) {
        list[idx] = { ...list[idx], qty: list[idx].qty + (rawCard.qty || 1) };
      } else {
        list.push({ ...rawCard, id: generateId('dc'), qty: rawCard.qty || 1 });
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

      const toMap = (cards: DeckCard[]) => {
        const m = new Map<string, number>();
        for (const c of cards) {
          const k = normalizeCardName(c.name);
          m.set(k, (m.get(k) || 0) + (c.qty || 1));
        }
        return m;
      };

      const curMap = toMap(deck.mainboard);
      const prevMap = last ? toMap(last.mainboard) : new Map<string, number>();
      const added: string[] = [];
      const removed: string[] = [];
      const changed: string[] = [];

      if (last) {
        for (const [name, q] of curMap) {
          const pq = prevMap.get(name) || 0;
          if (pq === 0) added.push(`+${q} ${name}`);
          else if (pq !== q) changed.push(`${name}: ${pq}→${q}`);
        }
        for (const [name, pq] of prevMap) {
          if (!curMap.has(name)) removed.push(`-${pq} ${name}`);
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
        versions: [snapshot, ...prevVersions].slice(0, 30),
      });
      s.addToast(`Versione ${snapshot.label} salvata!`, 'success');
    },

    restoreDeckVersion: async (deckId, versionId) => {
      const s = get();
      const deck = s.decks.find((d) => d.id === deckId);
      if (!deck) return;
      const target = (deck.versions || []).find((v) => v.id === versionId);
      if (!target) return;
      await s.saveDeck({
        ...deck,
        commander: target.commander ? structuredClone(target.commander) : null,
        partnerCommander: target.partnerCommander ? structuredClone(target.partnerCommander) : null,
        mainboard: structuredClone(target.mainboard),
        sideboard: structuredClone(target.sideboard),
        maybeboard: structuredClone(target.maybeboard),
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
      const shareId = await publishDeckShare(s.user.uid, s.meta.displayName, deck);
      set((st) => ({
        decks: st.decks.map((d) => (d.id === deckId ? { ...d, isPublic: true, shareId } : d)),
      }));
      s.addToast('Link pubblico generato e aggiornato!', 'success');
      return shareId;
    },

    unpublishDeck: async (deckId) => {
      const s = get();
      const deck = s.decks.find((d) => d.id === deckId);
      if (!deck || !s.user) return;
      await unpublishDeckShare(s.user.uid, deck);
      set((st) => ({
        decks: st.decks.map((d) => (d.id === deckId ? { ...d, isPublic: false } : d)),
      }));
      s.addToast('Condivisione pubblica disattivata.', 'info');
    },

    restoreJsonBackup: async (rawJson) => {
      const s = get();
      const normalized = normalizeBackupOrV1Data(rawJson, s.meta);
      set({
        meta: normalized.meta,
        collection: normalized.cards,
        wishlist: normalized.wishlist,
        decks: normalized.decks,
      });

      if (s.user) {
        await Promise.all([
          clearUserSubcollection(s.user.uid, 'cards'),
          clearUserSubcollection(s.user.uid, 'wishlist'),
          clearUserSubcollection(s.user.uid, 'decks'),
        ]);
        await saveProfileMeta(s.user.uid, normalized.meta);
        if (normalized.cards.length) await upsertCardsBatch(s.user.uid, normalized.cards);
        if (normalized.wishlist.length) await upsertWishlistBatch(s.user.uid, normalized.wishlist);
        if (normalized.decks.length) await upsertDecksBatch(s.user.uid, normalized.decks);
      } else {
        syncDemoIfNeeded();
      }
      return {
        cards: normalized.cards.length,
        wishlist: normalized.wishlist.length,
        decks: normalized.decks.length,
      };
    },

    clearAllCollection: async () => {
      const s = get();
      set({ collection: [] });
      if (s.user) {
        await clearUserSubcollection(s.user.uid, 'cards');
      } else {
        syncDemoIfNeeded();
      }
      await bumpTodaySnapshot();
    },

    loadDemoDataIntoVault: async () => {
      const seed = createDemoSeed();
      await get().addCardsBulk(seed.collection);
      await get().addWishlistBulk(seed.wishlist);
      for (const d of seed.decks) {
        await get().createDeck(d);
      }
      get().addToast('Dati dimostrativi caricati nel Vault!', 'success');
    },
  };
});

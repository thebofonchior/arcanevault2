export type CardCondition = 'NM' | 'EX' | 'GD' | 'LP' | 'PL' | 'PO' | 'MP' | 'HP' | 'DMG';

export type DeckZone = 'mainboard' | 'sideboard' | 'maybeboard';

export type DeckFormat =
  | 'Commander'
  | 'Historic Brawl'
  | 'Duel Commander'
  | 'Pauper Commander'
  | 'Standard'
  | 'Modern'
  | 'Pioneer'
  | 'Pauper'
  | 'Legacy'
  | 'Vintage'
  | 'Premodern'
  | 'Brawl'
  | 'Oathbreaker'
  | 'Casual';

export type PriceSourceMode = 'cardmarket_live' | 'hybrid' | 'tcgplayer';

export interface PricesSnapshot {
  eur?: number;
  eurFoil?: number;
  usd?: number;
  usdFoil?: number;
  usdEtched?: number;
}

export interface CardRecord {
  id: string;
  scryfallId?: string;
  oracleId?: string;
  name: string;
  printedName?: string;
  setCode: string;
  setName?: string;
  collectorNumber?: string;
  rarity?: string;
  typeLine?: string;
  manaCost?: string;
  cmc?: number;
  colors?: string[];
  colorIdentity?: string[];
  oracleText?: string;
  power?: string;
  toughness?: string;
  loyalty?: string;
  layout?: string;
  image?: string;
  imageBack?: string;
  foil: boolean;
  condition: CardCondition;
  language?: string;
  qty: number;
  priceEur: number;
  initialPrice?: number;
  previousPriceEur?: number;
  priceLocked?: boolean;
  pricesSnapshot?: PricesSnapshot;
  cardmarketUrl?: string;
  edhrecUrl?: string;
  albumId: string;
  tags?: string[];
  notes?: string;
  legalities?: Record<string, string>;
  addedAt: number;
  updatedAt?: number;
}

export interface WishlistRecord {
  id: string;
  scryfallId?: string;
  name: string;
  printedName?: string;
  setCode?: string;
  setName?: string;
  collectorNumber?: string;
  rarity?: string;
  typeLine?: string;
  manaCost?: string;
  cmc?: number;
  colors?: string[];
  colorIdentity?: string[];
  oracleText?: string;
  power?: string;
  toughness?: string;
  layout?: string;
  image?: string;
  imageBack?: string;
  foil?: boolean;
  condition?: CardCondition;
  language?: string;
  qty: number;
  priceEur: number;
  initialPrice?: number;
  targetPriceEur?: number;
  priceLocked?: boolean;
  pricesSnapshot?: PricesSnapshot;
  cardmarketUrl?: string;
  edhrecUrl?: string;
  legalities?: Record<string, string>;
  tags?: string[];
  wishlistId: string;
  priority?: 'alta' | 'media' | 'bassa';
  notes?: string;
  addedAt: number;
}

export interface Album {
  id: string;
  name: string;
  icon?: string;
  color?: string;
  description?: string;
  parentId?: string;
  createdAt?: number;
}

export interface WishlistMeta {
  id: string;
  name: string;
  icon?: string;
  color?: string;
  description?: string;
  createdAt?: number;
}

export interface DeckFolder {
  id: string;
  name: string;
  description?: string;
  color?: string;
  icon?: string;
  parentId?: string;
}

export interface CustomGroup {
  id: string;
  name: string;
  color?: string;
}

export interface DeckCard {
  id: string;
  scryfallId?: string;
  name: string;
  printedName?: string;
  setCode?: string;
  setName?: string;
  collectorNumber?: string;
  rarity?: string;
  typeLine?: string;
  manaCost?: string;
  cmc?: number;
  colors?: string[];
  colorIdentity?: string[];
  oracleText?: string;
  power?: string;
  toughness?: string;
  image?: string;
  imageBack?: string;
  priceEur?: number;
  priceUsd?: number;
  edhrecRank?: number;
  reserved?: boolean;
  producedMana?: string[];
  layout?: string;
  qty: number;
  foil?: boolean;
  isCommander?: boolean;
  legalities?: Record<string, string>;
  cardmarketUrl?: string;
  edhrecUrl?: string;
  /** Single primary custom group (legacy compat) */
  customGroup?: string;
  /** Multiple custom groups supported */
  customGroups?: string[];
  notes?: string;
}

export interface DeckVersionSnapshot {
  id: string;
  versionNumber: number;
  label?: string;
  note?: string;
  createdAt: number;
  commander?: DeckCard | null;
  partnerCommander?: DeckCard | null;
  mainboard: DeckCard[];
  sideboard: DeckCard[];
  maybeboard: DeckCard[];
  totalValueEur?: number;
  summary?: {
    totalCards: number;
    added: string[];
    removed: string[];
    changed: string[];
  };
}

export interface DeckRecord {
  id: string;
  name: string;
  format: DeckFormat;
  folderId?: string;
  linkedAlbumId?: string;
  description?: string;
  coverImage?: string;
  colorIdentity?: string[];
  commander?: DeckCard | null;
  partnerCommander?: DeckCard | null;
  mainboard: DeckCard[];
  sideboard: DeckCard[];
  maybeboard: DeckCard[];
  customGroups?: CustomGroup[];
  versions?: DeckVersionSnapshot[];
  isPublic?: boolean;
  shareWithFriends?: boolean;
  shareId?: string;
  legalityEpoch?: string;
  createdAt: number;
  updatedAt: number;
}

export interface ValueHistoryPoint {
  date: string; // YYYY-MM-DD
  totalValue: number;
  totalCards: number;
}

export interface PriceSettings {
  priceSource: PriceSourceMode;
  usdToEurRate: number;
  autoSyncEnabled: boolean;
  autoSyncOnLoad?: boolean;
  lastSyncedAt?: number;
  currency: 'EUR';
}

export interface MatchHistoryPlayer {
  name: string;
  deckId?: string;
  deckName?: string;
  finalLife: number;
  eliminated?: boolean;
}

export interface MatchHistoryEntry {
  id: string;
  date: number;
  format: string;
  players: MatchHistoryPlayer[];
  winnerName: string;
  winnerDeckId?: string;
  winnerDeckName?: string;
  turns: number;
  durationSeconds: number;
  notes?: string;
}

export interface UserProfileMeta {
  displayName: string;
  nicknameConfirmed?: boolean;
  email: string;
  albums: Album[];
  wishlists: WishlistMeta[];
  deckFolders: DeckFolder[];
  valueHistory: ValueHistoryPoint[];
  matchHistory?: MatchHistoryEntry[];
  priceSettings: PriceSettings;
  telemetryConsent?: boolean;
  telemetryConsentUpdatedAt?: number;
  migratedFromV1?: boolean;
  updatedAt: number;
}

export interface PublicDeckShare {
  shareId: string;
  ownerUid: string;
  ownerName: string;
  deck: DeckRecord;
  updatedAt: number;
}

export interface ToastItem {
  id: string;
  message: string;
  type: 'info' | 'success' | 'warning' | 'error';
}

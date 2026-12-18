import type { CardCondition, DeckFormat, DeckRecord } from './mtg';

export type FriendshipStatus = 'pending' | 'accepted' | 'blocked';

export interface FriendCodeRecord {
  code: string;
  uid: string;
  displayName: string;
  updatedAt: number;
}

export interface FriendshipRecord {
  pairId: string;
  users: [string, string];
  requesterUid: string;
  recipientUid: string;
  status: FriendshipStatus;
  blockedBy: string;
  requesterName: string;
  recipientName: string;
  inviteCode?: string;
  createdAt: number;
  updatedAt: number;
}

export interface FriendPrivacySettings {
  shareDecks: boolean;
  shareTradeBinder: boolean;
  shareWishlist: boolean;
  tradeBinderAlbumId: string;
  bio: string;
  favoriteFormats: DeckFormat[];
}

export interface FriendProfileRecord {
  uid: string;
  displayName: string;
  friendCode: string;
  bio: string;
  favoriteFormats: DeckFormat[];
  shareDecks: boolean;
  shareTradeBinder: boolean;
  shareWishlist: boolean;
  tradeBinderAlbumId: string;
  sharedDecksCount: number;
  sharedTradeCount: number;
  sharedWishlistCount: number;
  updatedAt: number;
}

export interface FriendSharedCard {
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
  image?: string;
  foil: boolean;
  condition: CardCondition;
  language?: string;
  qty: number;
  priceEur: number;
}

export interface FriendSharedWishlistItem {
  id: string;
  scryfallId?: string;
  name: string;
  printedName?: string;
  setCode?: string;
  setName?: string;
  collectorNumber?: string;
  rarity?: string;
  typeLine?: string;
  image?: string;
  foil?: boolean;
  condition?: CardCondition;
  language?: string;
  qty: number;
  priceEur: number;
  priority?: 'alta' | 'media' | 'bassa';
}

export interface FriendSharedDeckSummary {
  id: string;
  name: string;
  format: DeckFormat;
  description?: string;
  coverImage?: string;
  colorIdentity?: string[];
  commanderName?: string;
  commanderImage?: string;
  partnerCommanderName?: string;
  totalCards: number;
  estimatedValueEur: number;
  isPublic?: boolean;
  shareId?: string;
  updatedAt: number;
}

export interface FriendTradeBinderPayload {
  ownerUid: string;
  albumName: string;
  items: FriendSharedCard[];
  totalCopies: number;
  truncated?: boolean;
  updatedAt: number;
}

export interface FriendWishlistPayload {
  ownerUid: string;
  items: FriendSharedWishlistItem[];
  totalCopies: number;
  truncated?: boolean;
  updatedAt: number;
}

export interface FriendDecksIndexPayload {
  ownerUid: string;
  decks: FriendSharedDeckSummary[];
  updatedAt: number;
}

export interface FriendFullDeckShare {
  deckId: string;
  ownerUid: string;
  ownerName: string;
  deck: DeckRecord;
  updatedAt: number;
}

export interface TradeMatchItem {
  normalizedName: string;
  cardName: string;
  printedName?: string;
  image?: string;
  setCode?: string;
  setName?: string;
  collectorNumber?: string;
  foil?: boolean;
  condition?: CardCondition;
  language?: string;
  availableQty: number;
  wantedQty: number;
  priceEur: number;
  priority?: 'alta' | 'media' | 'bassa';
  targetPriceEur?: number;
  exactPrintMatch: boolean;
}

export interface FriendTradeMatchSummary {
  friendUid: string;
  friendName: string;
  friendHasForMe: TradeMatchItem[];
  iHaveForFriend: TradeMatchItem[];
  totalValueFriendHasEur: number;
  totalValueIHaveEur: number;
  isMutualMatch: boolean;
}

export interface FriendBundleData {
  profile: FriendProfileRecord | null;
  decksIndex: FriendDecksIndexPayload | null;
  tradeBinder: FriendTradeBinderPayload | null;
  wishlist: FriendWishlistPayload | null;
  loadedAt: number;
}

export type PresenceStatus = 'online' | 'idle' | 'offline';

export type DeviceType = 'desktop' | 'tablet' | 'mobile';

export type ActivityCategory =
  | 'auth'
  | 'navigation'
  | 'collection'
  | 'deck'
  | 'wishlist'
  | 'search'
  | 'companion'
  | 'import_export'
  | 'price_sync'
  | 'profile';

export interface UserPresenceRecord {
  uid: string;
  email: string;
  displayName: string;
  photoUrl?: string;
  status: PresenceStatus;
  currentPath: string;
  currentSection: string;
  currentDetail?: string;
  lastAction?: string;
  lastActionAt?: number;
  lastSeenAt: number;
  sessionStartedAt: number;
  cardsCount: number;
  decksCount: number;
  wishlistCount: number;
  deviceType: DeviceType;
  viewport: string;
  sessionId: string;
  updatedAt: number;
}

export interface ActivityLogRecord {
  id: string;
  uid: string;
  email: string;
  displayName: string;
  category: ActivityCategory;
  action: string;
  summary: string;
  detail?: string;
  path: string;
  sessionId: string;
  timestamp: number;
  expireAt?: Date;
}

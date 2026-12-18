import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { checkIsAdminUser, isAdminClaims, isAdminEmail, isAdminUser } from '../src/lib/adminConfig';
import {
  PRESENCE_OFFLINE_THRESHOLD_MS,
  buildSafeActivityPayload,
  buildSafePresencePayload,
  computeEffectivePresenceStatus,
  describeRoute,
  detectDeviceType,
  formatRelativeTimeIt,
  formatSessionDuration,
  getTabSessionId,
  resetTabSession,
} from '../src/lib/activityTracker';
import { stripUndefined } from '../src/lib/firestoreVault';

const PRESENCE_REQUIRED_KEYS = [
  'uid',
  'email',
  'displayName',
  'status',
  'currentPath',
  'currentSection',
  'lastSeenAt',
  'sessionStartedAt',
  'cardsCount',
  'decksCount',
  'wishlistCount',
  'deviceType',
  'viewport',
  'sessionId',
  'updatedAt',
];

const PRESENCE_ALLOWED_KEYS = new Set([
  ...PRESENCE_REQUIRED_KEYS,
  'photoUrl',
  'currentDetail',
  'lastAction',
  'lastActionAt',
]);

const ACTIVITY_REQUIRED_KEYS = [
  'id',
  'uid',
  'email',
  'displayName',
  'category',
  'action',
  'summary',
  'path',
  'sessionId',
  'timestamp',
];

const ACTIVITY_ALLOWED_KEYS = new Set([...ACTIVITY_REQUIRED_KEYS, 'detail', 'expireAt']);

describe('10. Real-Time Admin Monitoring & Activity Tracker', () => {
  it('authorizes admin strictly via verified Custom Claims without hardcoded personal emails', async () => {
    // Zero personal emails hardcoded by default
    assert.equal(isAdminEmail('owner@example.com'), false);
    assert.equal(isAdminEmail('other@gmail.com'), false);
    assert.equal(isAdminEmail(null), false);

    assert.equal(isAdminClaims({ admin: true, email_verified: true }), true);
    assert.equal(isAdminClaims({ admin: true }), false);
    assert.equal(isAdminClaims({ admin: true, email_verified: false }), false);
    assert.equal(isAdminClaims({ admin: false, email_verified: true }), false);
    assert.equal(isAdminClaims(null), false);

    assert.equal(isAdminUser({ email: 'admin@example.com', emailVerified: true, adminClaim: true }), true);
    assert.equal(isAdminUser({ email: 'admin@example.com', emailVerified: false, adminClaim: true }), false);
    assert.equal(isAdminUser({ email: 'someone@gmail.com', emailVerified: true }), false);
    assert.equal(isAdminUser(null), false);

    const mockAdminUser = {
      email: 'admin@example.com',
      emailVerified: true,
      getIdTokenResult: async () => ({ claims: { admin: true, email_verified: true } }),
    } as never;
    const mockRegularUser = {
      email: 'user@example.com',
      emailVerified: true,
      getIdTokenResult: async () => ({ claims: {} }),
    } as never;
    assert.equal(await checkIsAdminUser(mockAdminUser), true);
    assert.equal(await checkIsAdminUser(mockRegularUser), false);
  });

  it('describes app routes with GDPR data minimization (redacts private deck names on /decks/:deckId)', () => {
    const decks = [{ id: 'deck_atraxa', name: 'Atraxa Superfriends', format: 'Commander' }];

    assert.equal(describeRoute('/', decks).section, 'Home');
    assert.equal(describeRoute('/collection', decks).section, 'Collezione');
    assert.equal(describeRoute('/decks/ai-builder', decks).section, 'AI Deck Builder');

    const detail = describeRoute('/decks/deck_atraxa', decks);
    assert.equal(detail.section, 'Dettaglio Mazzo');
    assert.equal(detail.detail, 'Editor mazzo (Commander)');
    assert.equal(detail.section.includes('Atraxa'), false);

    assert.equal(describeRoute('/search', decks).section, 'Ricerca Scryfall');
    assert.equal(describeRoute('/companion', decks).section, 'Companion');
    assert.equal(describeRoute('/admin', decks).section, 'Monitoraggio Live');
  });

  it('computes effective live presence status and marks stale heartbeats offline automatically', () => {
    const now = 1_700_000_000_000;
    assert.equal(
      computeEffectivePresenceStatus({ status: 'online', lastSeenAt: now - 10_000 }, now),
      'online'
    );
    assert.equal(
      computeEffectivePresenceStatus({ status: 'idle', lastSeenAt: now - 30_000 }, now),
      'idle'
    );
    assert.equal(
      computeEffectivePresenceStatus(
        { status: 'online', lastSeenAt: now - PRESENCE_OFFLINE_THRESHOLD_MS - 1000 },
        now
      ),
      'offline'
    );
    assert.equal(
      computeEffectivePresenceStatus({ status: 'offline', lastSeenAt: now - 1000 }, now),
      'offline'
    );
  });

  it('builds presence payloads strictly matching firestore.rules schema, clamping lengths/numbers and enforcing HTTPS photoUrl', () => {
    const payload = stripUndefined(
      buildSafePresencePayload(
        {
          uid: 'uid_123',
          email: 'player@example.com',
          displayName: 'A'.repeat(180),
          photoUrl: 'http://insecure.example/avatar.png',
          status: 'online',
          currentPath: '/' + 'x'.repeat(260),
          currentSection: 'S'.repeat(220),
          currentDetail: 'D'.repeat(300),
          lastAction: 'L'.repeat(300),
          lastActionAt: 1_700_000_000_000,
          cardsCount: 9_999_999,
          decksCount: -5,
          wishlistCount: 42,
        },
        1_700_000_000_000
      )
    );

    const keys = Object.keys(payload);
    for (const reqKey of PRESENCE_REQUIRED_KEYS) {
      assert.ok(keys.includes(reqKey), `Missing required presence key: ${reqKey}`);
    }
    for (const key of keys) {
      assert.ok(PRESENCE_ALLOWED_KEYS.has(key), `Unexpected presence key: ${key}`);
    }

    assert.equal(payload.displayName.length, 100);
    assert.equal(payload.photoUrl, undefined);
    assert.equal(payload.currentPath.length, 200);
    assert.equal(payload.currentSection.length, 150);
    assert.equal(payload.currentDetail?.length, 250);
    assert.equal(payload.lastAction?.length, 250);
    assert.equal(payload.cardsCount, 1_000_000);
    assert.equal(payload.decksCount, 0);
    assert.equal(payload.wishlistCount, 42);
    assert.ok(payload.sessionId.length >= 4 && payload.sessionId.length <= 80);
  });

  it('builds activity log payloads strictly matching firestore.rules schema, TTL expireAt, and ID regex', () => {
    const payload = stripUndefined(
      buildSafeActivityPayload(
        {
          uid: 'uid_123',
          email: 'player@example.com',
          displayName: 'Planeswalker',
          category: 'deck',
          action: 'deck_create',
          summary: 'Creato mazzo: ' + 'M'.repeat(300),
          detail: 'D'.repeat(400),
          path: '/decks/deck_1',
        },
        'evt_test123456',
        1_700_000_000_000
      )
    );

    assert.match(payload.id, /^[A-Za-z0-9_-]{6,80}$/);
    const keys = Object.keys(payload);
    for (const reqKey of ACTIVITY_REQUIRED_KEYS) {
      assert.ok(keys.includes(reqKey), `Missing required activity key: ${reqKey}`);
    }
    for (const key of keys) {
      assert.ok(ACTIVITY_ALLOWED_KEYS.has(key), `Unexpected activity key: ${key}`);
    }

    assert.equal(payload.path, '/decks/[redacted]');
    assert.equal(payload.summary.length, 250);
    assert.equal(payload.detail?.length, 300);
    assert.ok(payload.timestamp > 0);
    assert.ok(payload.expireAt instanceof Date);
    assert.ok(payload.expireAt.getTime() > payload.timestamp);
  });

  it('formats Italian relative timestamps, session durations, and device types cleanly', () => {
    const now = 1_700_000_000_000;
    assert.equal(formatRelativeTimeIt(now - 2_000, now), 'adesso');
    assert.equal(formatSessionDuration(now - 20_000, now), '< 1m');
    assert.equal(formatSessionDuration(now - 15 * 60_000, now), '15m');
    assert.equal(formatSessionDuration(now - 95 * 60_000, now), '1h 35m');
    assert.equal(detectDeviceType(390), 'mobile');
    assert.equal(detectDeviceType(820), 'tablet');
    assert.equal(detectDeviceType(1440), 'desktop');
  });

  it('handles malformed percent-encoding in describeRoute without throwing and rotates tab sessionId on resetTabSession', () => {
    const res = describeRoute('/decks/%E0%A4%A', []);
    assert.equal(typeof res.section, 'string');
    assert.ok(res.section.length > 0);

    const idBefore = getTabSessionId();
    resetTabSession();
    const idAfter = getTabSessionId();
    assert.notEqual(idBefore, idAfter);
    assert.ok(idAfter.length >= 4 && idAfter.length <= 80);
  });
});

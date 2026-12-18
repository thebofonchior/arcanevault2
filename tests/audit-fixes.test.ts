import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { webcrypto } from 'node:crypto';

import {
  getPrimaryCardTypeLabel,
  mapScryfallLangToCardLanguage,
  sanitizeCardmarketUrl,
  sanitizeEdhrecUrl,
  sanitizeHttpsUrl,
  sanitizeScryfallImageUrl,
} from '../src/lib/mtgUtils';
import {
  normalizeV1DeckCard,
  normalizeV1Format,
} from '../src/lib/firestoreVault';
import {
  buildSafeActivityPayload,
  buildSafePresencePayload,
  describeRoute,
} from '../src/lib/activityTracker';
import { checkIsAdminUser, isAdminEmail } from '../src/lib/adminConfig';
import { deriveVaultSyncState } from '../src/store/useVaultStore';
import {
  PENDING_INVITE_STORAGE_KEY,
  clearPendingFriendInvite,
  computeCappedTradeMatchesTotalEur,
  computeFriendTradeMatches,
  readPendingFriendInvite,
  resolveEffectiveTradeBinderAlbumId,
  selectEligibleFriendSharedDecks,
} from '../src/lib/tradeMatch';
import { computeDeckBalanceReport } from '../src/lib/deckBalance';
import {
  extractDeckSynergyProfile,
  scoreCardSynergyWithProfile,
} from '../src/lib/deckSynergy';
import {
  applyDeckCardReplacement,
  buildScryfallSuggestionQuery,
  getDeckSlotStatus,
} from '../src/lib/deckSuggestions';
import {
  clearAiReviewCache,
  resetAiBaseUrlCache,
  runAiDeckReview,
  simulateSwapsImpact,
  verifySwapsWithScryfall,
  type VerifiedAiSwap,
} from '../src/lib/aiDeckCoach';
import {
  generateVerifiedAiDeck,
  getDefaultSlotsForFormat,
  isEligibleCommanderForFormat,
} from '../src/lib/aiDeckWizard';
import {
  computeDeckPlayabilityReport,
  evaluateCommanderBracket,
  getMaxAllowedCopiesForCard,
} from '../src/lib/analytics';
import type { Album, DeckCard, DeckRecord, WishlistRecord } from '../src/types/mtg';
import type { FriendSharedCard } from '../src/types/friends';
// @ts-expect-error Worker is plain JS ESM
import worker from '../proxy/spellbook-worker.js';

function makeDeckCard(overrides: Partial<DeckCard> = {}): DeckCard {
  return {
    id: overrides.id || `dc_${Math.random().toString(36).slice(2, 8)}`,
    name: overrides.name || 'Sol Ring',
    qty: overrides.qty ?? 1,
    cmc: overrides.cmc ?? 1,
    typeLine: overrides.typeLine ?? 'Artifact',
    manaCost: overrides.manaCost ?? '{1}',
    colors: overrides.colors ?? [],
    colorIdentity: overrides.colorIdentity ?? [],
    oracleText: overrides.oracleText ?? '',
    priceEur: overrides.priceEur ?? 1,
    legalities: overrides.legalities ?? { commander: 'legal', modern: 'legal', standard: 'legal' },
    ...overrides,
  };
}

function makeDeck(overrides: Partial<DeckRecord> = {}): DeckRecord {
  return {
    id: overrides.id || 'deck_audit_test',
    name: overrides.name || 'Audit Test Deck',
    format: overrides.format || 'Commander',
    mainboard: overrides.mainboard || [],
    sideboard: overrides.sideboard || [],
    maybeboard: overrides.maybeboard || [],
    createdAt: Date.now(),
    updatedAt: Date.now(),
    ...overrides,
  };
}

function b64url(buf: Uint8Array | string): string {
  const raw = typeof buf === 'string' ? Buffer.from(buf, 'utf8') : Buffer.from(buf);
  return raw.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

let sharedKeyPromise: Promise<{
  privateKey: CryptoKey;
  kid: string;
  jwks: { keys: Array<JsonWebKey & { kid: string; use: string; alg: string }> };
}> | null = null;

function getSharedTestKey() {
  if (!sharedKeyPromise) {
    sharedKeyPromise = (async () => {
      const kp = await webcrypto.subtle.generateKey(
        {
          name: 'RSASSA-PKCS1-v1_5',
          modulusLength: 2048,
          publicExponent: new Uint8Array([1, 0, 1]),
          hash: 'SHA-256',
        },
        true,
        ['sign', 'verify']
      );
      const pubJwk = await webcrypto.subtle.exportKey('jwk', kp.publicKey);
      const kid = 'kid_audit_shared_suite';
      return {
        privateKey: kp.privateKey,
        kid,
        jwks: { keys: [{ ...pubJwk, kid, use: 'sig', alg: 'RS256' }] },
      };
    })();
  }
  return sharedKeyPromise;
}

async function createSignedJwt(sub = 'uid_audit_user') {
  const { privateKey, kid, jwks } = await getSharedTestKey();
  const nowSec = Math.floor(Date.now() / 1000);
  const header = { alg: 'RS256', typ: 'JWT', kid };
  const payload = {
    aud: 'prod-vault-project',
    iss: 'https://securetoken.google.com/prod-vault-project',
    sub,
    email: 'auditor@example.com',
    email_verified: true,
    iat: nowSec - 10,
    auth_time: nowSec - 10,
    exp: nowSec + 3600,
  };
  const signingInput = `${b64url(JSON.stringify(header))}.${b64url(JSON.stringify(payload))}`;
  const sig = await webcrypto.subtle.sign(
    'RSASSA-PKCS1-v1_5',
    privateKey,
    new TextEncoder().encode(signingInput)
  );
  return {
    token: `${signingInput}.${b64url(new Uint8Array(sig))}`,
    jwks,
  };
}

describe('23. Security, Sanitizers, GDPR & Config Hardening', () => {
  it('enforces domain-pinned HTTPS sanitizers and rejects credentials or foreign hosts', () => {
    assert.equal(
      sanitizeScryfallImageUrl('https://cards.scryfall.io/normal/front/a/b/abc.jpg'),
      'https://cards.scryfall.io/normal/front/a/b/abc.jpg'
    );
    assert.equal(
      sanitizeScryfallImageUrl('https://api.scryfall.com/cards/123?format=image'),
      'https://api.scryfall.com/cards/123?format=image'
    );
    assert.equal(sanitizeScryfallImageUrl('https://evil.example/tracker.png'), undefined);
    assert.equal(sanitizeScryfallImageUrl('http://cards.scryfall.io/normal/front/a/b/abc.jpg'), undefined);
    assert.equal(sanitizeScryfallImageUrl('https://user:pass@cards.scryfall.io/a.jpg'), undefined);
    assert.equal(sanitizeScryfallImageUrl('javascript:alert(1)'), undefined);

    assert.equal(
      sanitizeCardmarketUrl('https://www.cardmarket.com/en/Magic/Products/Singles?searchString=Sol+Ring'),
      'https://www.cardmarket.com/en/Magic/Products/Singles?searchString=Sol+Ring'
    );
    assert.equal(sanitizeCardmarketUrl('https://cardmarket.com.evil.example/phish'), undefined);

    assert.equal(
      sanitizeEdhrecUrl('https://edhrec.com/commanders/atraxa-praetors-voice'),
      'https://edhrec.com/commanders/atraxa-praetors-voice'
    );
    assert.equal(sanitizeEdhrecUrl('https://evil-edhrec.example/cards/sol-ring'), undefined);

    assert.equal(sanitizeHttpsUrl('https://secret:token@example.com/path'), undefined);
    assert.equal(sanitizeHttpsUrl('https://example.com/ok'), 'https://example.com/ok');
  });

  it('guards normalizeV1Format against prototype keys and normalizeV1DeckCard against non-string inputs', () => {
    assert.equal(normalizeV1Format('constructor'), 'Commander');
    assert.equal(normalizeV1Format('__proto__'), 'Commander');
    assert.equal(normalizeV1Format('toString'), 'Commander');
    assert.equal(normalizeV1Format('hasOwnProperty'), 'Commander');
    assert.equal(normalizeV1Format('edh'), 'Commander');
    assert.equal(normalizeV1Format('modern'), 'Modern');
    assert.equal(normalizeV1Format('casual'), 'Casual');

    const malformed = normalizeV1DeckCard(
      {
        name: { malicious: true },
        typeLine: 12345,
        manaCost: ['{G}'],
        image: 'https://evil.example/pixel.png',
        qty: 2,
      },
      new Map()
    );
    assert.equal(malformed.name, 'Carta');
    assert.equal(malformed.typeLine, '');
    assert.equal(malformed.manaCost, '');
    assert.equal(malformed.image, undefined);
    assert.equal(getPrimaryCardTypeLabel(12345 as unknown as string), 'Altro');
  });

  it('redacts secret /share/<id> paths in activity tracker presence and audit payloads', () => {
    const desc = describeRoute('/share/secret-token-xyz-987', []);
    assert.equal(desc.section, 'Mazzo Condiviso');

    const presence = buildSafePresencePayload({
      uid: 'uid_privacy',
      email: 'user@example.com',
      displayName: 'User',
      status: 'online',
      currentPath: '/share/secret-token-xyz-987?ref=abc',
      currentSection: desc.section,
      lastSeenAt: Date.now(),
      sessionStartedAt: Date.now(),
      cardsCount: 10,
      decksCount: 1,
      wishlistCount: 2,
      deviceType: 'desktop',
      viewport: '1440x900',
      sessionId: 'sess_1',
    });
    assert.equal(presence.currentPath, '/share/[redacted]');
    assert.equal(presence.currentPath.includes('secret-token'), false);

    const activity = buildSafeActivityPayload({
      uid: 'uid_privacy',
      email: 'user@example.com',
      displayName: 'User',
      category: 'navigation',
      action: 'page_view',
      summary: 'Aperta pagina condivisa',
      path: '/share/secret-token-xyz-987',
      sessionId: 'sess_1',
    });
    assert.equal(activity.path, '/share/[redacted]');
    assert.equal(activity.path.includes('secret-token'), false);
  });

  it('enforces custom-claims-only admin check with no email allowlist bypass', async () => {
    assert.equal(isAdminEmail('admin@arcanevault.app'), false);
    const verifiedAdmin = {
      email: 'admin@arcanevault.app',
      emailVerified: true,
      getIdTokenResult: async (force?: boolean) => ({
        claims: { admin: true, email_verified: true, refreshed: Boolean(force) },
      }),
    } as never;
    const unverifiedAdmin = {
      email: 'admin@arcanevault.app',
      emailVerified: false,
      getIdTokenResult: async () => ({ claims: { admin: true, email_verified: false } }),
    } as never;
    assert.equal(await checkIsAdminUser(verifiedAdmin, true), true);
    assert.equal(await checkIsAdminUser(unverifiedAdmin, true), false);
  });

  it('verifies security, CSP parity, PWA build-hash stamp, and hardened firestore.rules', () => {
    const root = process.cwd();
    const headers = fs.readFileSync(path.join(root, 'public', '_headers'), 'utf8');
    const firebaseJson = fs.readFileSync(path.join(root, 'firebase.json'), 'utf8');
    const swJs = fs.readFileSync(path.join(root, 'public', 'sw.js'), 'utf8');
    const rules = fs.readFileSync(path.join(root, 'firestore.rules'), 'utf8');

    // CSP parity across Cloudflare _headers and firebase.json
    assert.ok(headers.includes("worker-src 'self'"));
    assert.ok(headers.includes("manifest-src 'self'"));
    assert.ok(firebaseJson.includes("worker-src 'self'"));
    assert.ok(firebaseJson.includes("manifest-src 'self'"));

    // SW build-hash placeholder + safe asset error handling
    assert.ok(swJs.includes('__SW_BUILD_HASH__'));
    assert.ok(swJs.includes('.catch('));

    // Hardened Firestore rules: Companion cloud sync, recent timestamp skew, inviteCode & atomic friend_codes
    assert.ok(rules.includes('match /users/{userId}/meta/companion'));
    assert.ok(rules.includes('function isValidCompanionState'));
    assert.ok(rules.includes('function isRecentMillisOrServerTimestamp'));
    assert.ok(rules.includes('inviteCode'));
    assert.ok(rules.includes('resource != null'));
    assert.ok(rules.includes('resource.data.uid == request.auth.uid'));
    assert.ok(rules.includes('getAfter(/databases/$(database)/documents/friend_profiles/$(request.auth.uid)).data.friendCode == code'));
  });
});

describe('24. Cross-Device Cloud Sync, Friends System & Trade Match Engine', () => {
  it('surfaces error status in deriveVaultSyncState if any listener stream errored', () => {
    const state = deriveVaultSyncState({
      meta: { received: true, fromCache: false, hasPendingWrites: false, errored: false },
      cards: { received: true, fromCache: false, hasPendingWrites: true, errored: false },
      wishlist: { received: false, fromCache: false, hasPendingWrites: false, errored: true },
      decks: { received: true, fromCache: false, hasPendingWrites: false, errored: false },
    });
    assert.equal(state.syncStatus, 'error');
    assert.equal(state.syncHasPendingWrites, true);
  });

  it('fails closed when configured Trade Binder album was deleted (never leaks private album_main)', () => {
    const albums: Album[] = [
      { id: 'album_main', name: 'Collezione Principale', color: '#6366f1', icon: 'layers', createdAt: 1 },
      { id: 'album_trades', name: 'Trade Binder', color: '#10b981', icon: 'repeat', createdAt: 2 },
    ];
    assert.equal(resolveEffectiveTradeBinderAlbumId(albums, 'album_trades').albumId, 'album_trades');
    assert.equal(resolveEffectiveTradeBinderAlbumId(albums, '').albumId, 'album_trades');
    // Explicitly configured album deleted -> fails closed (empty albumId) to match buildTradeBinderPayload
    assert.equal(resolveEffectiveTradeBinderAlbumId(albums, 'album_deleted_xyz').albumId, '');
    assert.equal(resolveEffectiveTradeBinderAlbumId([albums[0]], 'album_deleted_xyz').albumId, '');
  });

  it('filters oversized >300-card decks and picks top 100 most recently updated in selectEligibleFriendSharedDecks', () => {
    const oversized = makeDeck({
      id: 'deck_huge',
      shareWithFriends: true,
      updatedAt: 9_999_999,
      mainboard: Array.from({ length: 305 }, (_, i) => makeDeckCard({ id: `c_${i}`, name: `Card ${i}` })),
    });
    const normalDecks = Array.from({ length: 110 }, (_, i) =>
      makeDeck({
        id: `deck_${i}`,
        shareWithFriends: true,
        updatedAt: 1000 + i,
        mainboard: [makeDeckCard({ id: `m_${i}`, name: 'Sol Ring' })],
      })
    );
    const selected = selectEligibleFriendSharedDecks([oversized, ...normalDecks]);
    assert.equal(selected.length, 100);
    assert.equal(selected.some((d) => d.id === 'deck_huge'), false);
    assert.equal(selected[0].id, 'deck_109');
    assert.equal(selected[99].id, 'deck_10');
  });

  it('sums duplicate wishlist entries, keeps distinct trade printings separate, and caps total EUR to wantedQty', () => {
    // Duplicate wishlist entries for the same card (2 + 1 = 3 total wanted)
    const myWishlist: WishlistRecord[] = [
      { id: 'w1', name: 'Rhystic Study', qty: 2, targetPrice: 40, priority: 'high', addedAt: 1 },
      { id: 'w2', name: 'rhystic study', qty: 1, targetPrice: 35, priority: 'medium', addedAt: 2 },
    ];

    // Friend has two distinct printings (IT #45 and EN #25) each qty 2, worth €30 and €40
    const friendTradeBinder: FriendSharedCard[] = [
      {
        id: 'fc1',
        name: 'Rhystic Study',
        setCode: 'PCY',
        collectorNumber: '45',
        language: 'IT',
        foil: false,
        condition: 'NM',
        qty: 2,
        priceEur: 30,
      },
      {
        id: 'fc2',
        name: 'Rhystic Study',
        setCode: 'WOT',
        collectorNumber: '25',
        language: 'EN',
        foil: false,
        condition: 'NM',
        qty: 2,
        priceEur: 40,
      },
    ];

    const summary = computeFriendTradeMatches({
      friendUid: 'uid_b',
      friendName: 'Bob',
      myTradeBinder: [],
      myWishlist,
      friendTradeBinder,
      friendWishlist: null,
    });

    // Both distinct printings preserved (2 rows) and both reflect summed wantedQty = 3
    assert.equal(summary.friendHasForMe.length, 2);
    assert.equal(summary.friendHasForMe[0].wantedQty, 3);
    assert.equal(summary.friendHasForMe[1].wantedQty, 3);
    // Capped EUR total uses cheapest-first for non-exact printings of the same card:
    // 2 * 30 + 1 * 40 = 100 (capped at 3 copies wanted, NOT 2*40 + 1*30 = 110 or 2*40 + 2*30 = 140)
    const capped = computeCappedTradeMatchesTotalEur(summary.friendHasForMe);
    assert.equal(capped, 100);
    assert.equal(summary.totalValueFriendHasEur, 100);
  });

  it('reads pending invite from localStorage fallback with TTL enforcement and clears cleanly', () => {
    const g = globalThis as Record<string, unknown>;
    const origSession = Object.getOwnPropertyDescriptor(g, 'sessionStorage');
    const origLocal = Object.getOwnPropertyDescriptor(g, 'localStorage');
    const sessionStore = new Map<string, string>();
    const localStore = new Map<string, string>();
    const makeStorage = (map: Map<string, string>) => ({
      getItem: (k: string) => map.get(k) ?? null,
      setItem: (k: string, v: string) => map.set(k, v),
      removeItem: (k: string) => map.delete(k),
    });
    Object.defineProperty(g, 'sessionStorage', { value: makeStorage(sessionStore), configurable: true });
    Object.defineProperty(g, 'localStorage', { value: makeStorage(localStore), configurable: true });

    try {
      // Fresh entry only in localStorage (e.g. after mobile OAuth redirect / new tab)
      localStore.set(
        PENDING_INVITE_STORAGE_KEY,
        JSON.stringify({ code: 'AV-7K4M-9P2X', savedAt: Date.now() - 60_000 })
      );
      assert.equal(readPendingFriendInvite(), 'AV-7K4M-9P2X');

      clearPendingFriendInvite();
      assert.equal(localStore.has(PENDING_INVITE_STORAGE_KEY), false);

      // Expired entry (>30m) is purged and ignored
      localStore.set(
        PENDING_INVITE_STORAGE_KEY,
        JSON.stringify({ code: 'AV-7K4M-9P2X', savedAt: Date.now() - 45 * 60_000 })
      );
      assert.equal(readPendingFriendInvite(), null);
      assert.equal(localStore.has(PENDING_INVITE_STORAGE_KEY), false);
    } finally {
      if (origSession) Object.defineProperty(g, 'sessionStorage', origSession);
      else delete g.sessionStorage;
      if (origLocal) Object.defineProperty(g, 'localStorage', origLocal);
      else delete g.localStorage;
    }
  });

  it('maps Scryfall language codes consistently to UI LANGUAGE_OPTIONS codes', () => {
    assert.equal(mapScryfallLangToCardLanguage('pt'), 'PT');
    assert.equal(mapScryfallLangToCardLanguage('zhs'), 'CN');
    assert.equal(mapScryfallLangToCardLanguage('zht'), 'CN');
    assert.equal(mapScryfallLangToCardLanguage('ja'), 'JP');
    assert.equal(mapScryfallLangToCardLanguage('ko'), 'KR');
    assert.equal(mapScryfallLangToCardLanguage('ru'), 'RU');
    assert.equal(mapScryfallLangToCardLanguage('it'), 'IT');
    assert.equal(mapScryfallLangToCardLanguage('en'), 'EN');
  });
});

describe('25. Cloudflare Worker Hardening, AI Coach, Balance, Synergy & Wizard', () => {
  it('blocks concurrent Promise.all bursts past AI_DAILY_LIMIT via synchronous per-isolate KV reservation', async () => {
    const { token, jwks } = await createSignedJwt('uid_burst_user');
    const origFetch = globalThis.fetch;

    // Async KV mock with artificial latency to maximize race-condition pressure
    const kvMap = new Map<string, string>();
    const mockKv = {
      get: async (key: string) => {
        await new Promise((r) => setTimeout(r, 15));
        return kvMap.get(key) ?? null;
      },
      put: async (key: string, value: string) => {
        await new Promise((r) => setTimeout(r, 15));
        kvMap.set(key, value);
      },
    };

    let geminiCalls = 0;
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('securetoken@system.gserviceaccount.com')) {
        return new Response(JSON.stringify(jwks), {
          status: 200,
          headers: { 'Content-Type': 'application/json', 'Cache-Control': 'max-age=3600' },
        });
      }
      if (url.includes('generativelanguage.googleapis.com')) {
        geminiCalls++;
        return new Response(
          JSON.stringify({
            id: `int_${geminiCalls}`,
            outputs: [{ type: 'text', text: JSON.stringify({ answer: 'Ok', suggestedCards: [] }) }],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response('{}', { status: 404 });
    }) as typeof fetch;

    try {
      const env = {
        FIREBASE_PROJECT_ID: 'prod-vault-project',
        GEMINI_API_KEY: 'test-key',
        AI_DAILY_LIMIT: '2',
        RATE_LIMIT_KV: mockKv,
      };
      const fire = () =>
        worker.fetch(
          new Request('https://arcanevault.example/api/ai/deck-followup', {
            method: 'POST',
            headers: {
              Origin: 'https://arcanevault.example',
              Authorization: `Bearer ${token}`,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({
              deck: { name: 'Burst Deck', format: 'Commander', colorIdentity: ['G'], cards: ['1x Sol Ring'] },
              question: 'Domanda rapida?',
              history: [],
            }),
          }),
          env
        );

      // Fire 5 parallel requests simultaneously against limit = 2
      const responses = await Promise.all([fire(), fire(), fire(), fire(), fire()]);
      const statuses = responses.map((r) => r.status).sort();
      const okCount = statuses.filter((s) => s === 200).length;
      const limitedCount = statuses.filter((s) => s === 429).length;
      assert.equal(okCount, 2, `Expected exactly 2 allowed requests, got statuses: ${statuses.join(',')}`);
      assert.equal(limitedCount, 3, `Expected 3 rate-limited 429 responses, got statuses: ${statuses.join(',')}`);
      assert.equal(geminiCalls, 2);
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  it('rejects vault_only review with empty vaultPool (HTTP 400) before burning KV quota or Gemini', async () => {
    const { token, jwks } = await createSignedJwt('uid_vault_empty');
    const origFetch = globalThis.fetch;
    let kvPuts = 0;
    let geminiCalls = 0;

    const mockKv = {
      get: async () => null,
      put: async () => {
        kvPuts++;
      },
    };

    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('securetoken@system.gserviceaccount.com')) {
        return new Response(JSON.stringify(jwks), {
          status: 200,
          headers: { 'Content-Type': 'application/json', 'Cache-Control': 'max-age=3600' },
        });
      }
      if (url.includes('generativelanguage.googleapis.com')) {
        geminiCalls++;
      }
      return new Response('{}', { status: 404 });
    }) as typeof fetch;

    try {
      const res = await worker.fetch(
        new Request('https://arcanevault.example/api/ai/deck-review', {
          method: 'POST',
          headers: {
            Origin: 'https://arcanevault.example',
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            deck: { name: 'Deck', format: 'Commander', colorIdentity: ['U'], cards: ['1x Island'] },
            goal: 'vault_only',
            vaultPool: [],
          }),
        }),
        {
          FIREBASE_PROJECT_ID: 'prod-vault-project',
          GEMINI_API_KEY: 'test-key',
          RATE_LIMIT_KV: mockKv,
        }
      );
      assert.equal(res.status, 400);
      assert.equal(kvPuts, 0);
      assert.equal(geminiCalls, 0);
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  it('prevents Worker swap-reroll from returning excluded/off-color cards (returns swap: null if unrepairable)', async () => {
    const { token, jwks } = await createSignedJwt('uid_reroll_guard');
    const origFetch = globalThis.fetch;

    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('securetoken@system.gserviceaccount.com')) {
        return new Response(JSON.stringify(jwks), {
          status: 200,
          headers: { 'Content-Type': 'application/json', 'Cache-Control': 'max-age=3600' },
        });
      }
      if (url.includes('generativelanguage.googleapis.com')) {
        return new Response(
          JSON.stringify({
            id: 'int_bad',
            outputs: [
              {
                type: 'text',
                text: JSON.stringify({
                  swap: {
                    cut: 'Weak Card',
                    add: 'Counterspell',
                    category: 'Rimozioni',
                    reason: 'Blue counter in mono-red',
                    priority: 'high',
                  },
                  note: 'Proposta',
                }),
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (url.includes('api.scryfall.com/cards/collection')) {
        return new Response(
          JSON.stringify({
            data: [
              {
                name: 'Counterspell',
                type_line: 'Instant',
                color_identity: ['U'],
                legalities: { commander: 'legal' },
                prices: { eur: '1.00' },
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response('{}', { status: 404 });
    }) as typeof fetch;

    try {
      const res = await worker.fetch(
        new Request('https://arcanevault.example/api/ai/swap-reroll', {
          method: 'POST',
          headers: {
            Origin: 'https://arcanevault.example',
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            deck: {
              name: 'Mono Red',
              format: 'Commander',
              commanderName: 'Krenko, Mob Boss',
              colorIdentity: ['R'],
              cards: ['1x Weak Card'],
            },
            rejectedSwap: { cut: 'Weak Card', add: 'Chaos Warp', category: 'Rimozioni', reason: 'Test' },
            rejectReason: 'Altra opzione',
            excludeAddNames: ['Chaos Warp'],
          }),
        }),
        { FIREBASE_PROJECT_ID: 'prod-vault-project', GEMINI_API_KEY: 'test-key' }
      );
      assert.equal(res.status, 200);
      const json = (await res.json()) as { swap: unknown; note?: string };
      assert.equal(json.swap, null, 'Off-color unrepairable reroll must return swap: null');
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  it('rejects duplicating a formatted Commander in Worker deck-review and reports honest verifiedOnServer=false on Scryfall outage', async () => {
    const { token, jwks } = await createSignedJwt('uid_cmd_dup_guard');
    const origFetch = globalThis.fetch;

    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('securetoken@system.gserviceaccount.com')) {
        return new Response(JSON.stringify(jwks), {
          status: 200,
          headers: { 'Content-Type': 'application/json', 'Cache-Control': 'max-age=3600' },
        });
      }
      if (url.includes('generativelanguage.googleapis.com')) {
        // Propose adding the Commander again!
        return new Response(
          JSON.stringify({
            id: 'int_cmd_dup',
            outputs: [
              {
                type: 'text',
                text: JSON.stringify({
                  archetype: 'Proliferate',
                  overallAssessment: 'Test',
                  strengths: ['Forte'],
                  weaknesses: ['Lento'],
                  priorityActions: ['Accelera'],
                  swaps: [
                    {
                      cut: 'Weak Card',
                      add: "Atraxa, Praetors' Voice",
                      category: 'Sinergia',
                      reason: 'Duplicato errato del comandante',
                      priority: 'high',
                    },
                  ],
                  mulliganTips: 'Tieni 3 terre.',
                }),
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (url.includes('api.scryfall.com/cards/collection')) {
        // Simulate Scryfall outage to verify honest verifiedOnServer=false
        return new Response('Service Unavailable', { status: 503 });
      }
      return new Response('{}', { status: 404 });
    }) as typeof fetch;

    try {
      const res = await worker.fetch(
        new Request('https://arcanevault.example/api/ai/deck-review', {
          method: 'POST',
          headers: {
            Origin: 'https://arcanevault.example',
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            deck: {
              name: 'Atraxa Superfriends',
              format: 'Commander',
              commander: "1x Atraxa, Praetors' Voice ({G}{W}{U}{B}, CMC 4) [Legendary Creature — Phyrexian Angel] — Flying, vigilance, deathtouch, lifelink",
              commanderName: "Atraxa, Praetors' Voice",
              colorIdentity: ['W', 'U', 'B', 'G'],
              cards: ['1x Weak Card'],
            },
            analysisMode: 'deep',
          }),
        }),
        { FIREBASE_PROJECT_ID: 'prod-vault-project', GEMINI_API_KEY: 'test-key' }
      );
      assert.equal(res.status, 200);
      const json = (await res.json()) as {
        meta?: { verifiedOnServer?: boolean };
        review?: { swaps?: Array<{ add?: string }> };
      };
      // Commander duplicate must be caught and filtered out even during Scryfall outage, and verifiedOnServer must be false!
      assert.equal(json.meta?.verifiedOnServer, false);
      assert.equal(
        (json.review?.swaps || []).some((s) => s.add?.toLowerCase().includes('atraxa')),
        false,
        'Formatted commander must never be proposed as an add swap'
      );
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  it('enforces Seven Dwarves/Relentless Rats copy limits, sideboard counting, hallucinated cut flagging, and combo pruning in AI Coach', async () => {
    const deck = makeDeck({
      format: 'Commander',
      commander: makeDeckCard({
        id: 'cmd',
        name: 'Krenko, Mob Boss',
        typeLine: 'Legendary Creature — Goblin Warrior',
        colors: ['R'],
        colorIdentity: ['R'],
      }),
      mainboard: [
        makeDeckCard({ id: 'c1', name: 'Seven Dwarves', qty: 6, colors: ['R'], colorIdentity: ['R'], typeLine: 'Creature — Dwarf' }),
        makeDeckCard({ id: 'c2', name: 'Kiki-Jiki, Mirror Breaker', qty: 1, colors: ['R'], colorIdentity: ['R'], typeLine: 'Legendary Creature' }),
        makeDeckCard({ id: 'c3', name: 'Zealous Conscripts', qty: 1, colors: ['R'], colorIdentity: ['R'], typeLine: 'Creature' }),
      ],
      sideboard: [
        makeDeckCard({ id: 'sb1', name: 'Chaos Warp', qty: 1, colors: ['R'], colorIdentity: ['R'], typeLine: 'Instant' }),
      ],
    });

    assert.equal(getMaxAllowedCopiesForCard({ name: 'Seven Dwarves' }, 'Commander'), 7);
    assert.equal(getMaxAllowedCopiesForCard({ name: 'Nazgûl' }, 'Commander'), 9);
    assert.equal(getMaxAllowedCopiesForCard({ name: 'Relentless Rats' }, 'Commander'), Infinity);

    const origFetch = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/cards/collection')) {
        return new Response(
          JSON.stringify({
            data: [
              {
                id: 'sc-sd',
                name: 'Seven Dwarves',
                type_line: 'Creature — Dwarf',
                mana_cost: '{1}{R}',
                cmc: 2,
                colors: ['R'],
                color_identity: ['R'],
                oracle_text: 'A deck can have up to seven cards named Seven Dwarves.',
                legalities: { commander: 'legal' },
                prices: { eur: '0.50' },
              },
              {
                id: 'sc-cw',
                name: 'Chaos Warp',
                type_line: 'Instant',
                mana_cost: '{2}{R}',
                cmc: 3,
                colors: ['R'],
                color_identity: ['R'],
                oracle_text: 'The owner of target permanent shuffles it into their library.',
                legalities: { commander: 'legal' },
                prices: { eur: '1.20' },
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response('{}', { status: 404 });
    }) as typeof fetch;

    try {
      const verified = await verifySwapsWithScryfall(
        deck,
        [],
        [
          { cut: 'Nonexistent Hallucinated Card', add: 'Seven Dwarves', category: 'Sinergia', reason: '7th copy', priority: 'medium' },
          { cut: 'Zealous Conscripts', add: 'Chaos Warp', category: 'Rimozioni', reason: 'Already in sideboard', priority: 'high' },
        ],
        { preferredSource: 'eur', usdToEurRate: 0.92 }
      );
      // 7th Seven Dwarves is ALLOWED (6 < 7), and hallucinated cutName is flagged with cutCard=undefined + legalityOk=false
      const dwarvesSwap = verified.find((s) => s.addName === 'Seven Dwarves');
      assert.ok(dwarvesSwap);
      assert.equal(dwarvesSwap.alreadyInDeck, false);
      assert.equal(dwarvesSwap.cutCard, undefined);
      assert.equal(dwarvesSwap.legalityOk, false);
      assert.ok(dwarvesSwap.legalityWarning?.toLowerCase().includes('non trovata'));

      // Chaos Warp in sideboard is detected as already at copy limit (1/1 in Commander)
      const warpSwap = verified.find((s) => s.addName === 'Chaos Warp');
      assert.ok(warpSwap);
      assert.equal(warpSwap.alreadyInDeck, true);
    } finally {
      globalThis.fetch = origFetch;
    }

    // simulateSwapsImpact must prune broken Spellbook combos so Bracket drops when combo piece is cut
    const spellbookReport = {
      included: [
        {
          id: 'combo_kiki',
          cards: [
            { name: 'Kiki-Jiki, Mirror Breaker', inDeck: true },
            { name: 'Zealous Conscripts', inDeck: true },
          ],
          missingCards: [],
          identity: ['R'],
          results: ['Infinite creature tokens'],
          steps: 'Tap Kiki-Jiki targeting Conscripts',
          bracketTag: 'R',
          bracketInfo: {
            code: 'R' as const,
            tagName: 'Ruthless',
            minBracket: 4 as const,
            allowedBrackets: [4, 5] as Array<1 | 2 | 3 | 4 | 5>,
            allowedLabel: 'B4–B5',
            badgeLabel: 'Ruthless',
            description: 'Early 2-card infinite combo',
            tone: 'rose' as const,
          },
          url: 'https://commanderspellbook.com/combo/kiki',
        },
      ],
      almostIncluded: [],
      scannedAt: Date.now(),
      source: 'spellbook-live' as const,
    };
    const fakeSwap: VerifiedAiSwap = {
      id: 'sw1',
      cutName: 'Kiki-Jiki, Mirror Breaker',
      cutCard: deck.mainboard.find((c) => c.name === 'Kiki-Jiki, Mirror Breaker'),
      addName: 'Lightning Bolt',
      category: 'Rimozioni',
      reason: 'Cut combo piece',
      priority: 'media',
      verifiedOnScryfall: true,
      legalityOk: true,
      ownedQty: 0,
      alreadyInDeck: false,
      addCard: makeDeckCard({
        id: 'bolt',
        name: 'Lightning Bolt',
        typeLine: 'Instant',
        manaCost: '{R}',
        cmc: 1,
        colors: ['R'],
        colorIdentity: ['R'],
      }),
    };
    const dupCutSwap: VerifiedAiSwap = {
      ...fakeSwap,
      id: 'sw2',
      addName: 'Abrade',
      addCard: makeDeckCard({
        id: 'abrade',
        name: 'Abrade',
        typeLine: 'Instant',
        manaCost: '{1}{R}',
        cmc: 2,
        colors: ['R'],
        colorIdentity: ['R'],
      }),
    };
    const playBefore = computeDeckPlayabilityReport(deck);
    const balBefore = computeDeckBalanceReport(deck);
    const bracketBefore = evaluateCommanderBracket(deck, new Set(), spellbookReport.included);
    assert.ok(bracketBefore.bracket >= 4, `Expected Ruthless 2-card combo to raise bracketBefore >= 4, got ${bracketBefore.bracket}`);
    const sim = simulateSwapsImpact(deck, [fakeSwap, dupCutSwap], {
      archetype: 'midrange',
      playabilityBefore: playBefore,
      balanceBefore: balBefore,
      bracketBefore,
      gcSet: new Set(),
      comboScan: spellbookReport,
    });
    // Kiki-Jiki was cut, so the early 2-card combo is pruned and Bracket drops cleanly!
    assert.ok((sim.bracketAfter ?? 5) < bracketBefore.bracket, `Expected bracket to drop from ${bracketBefore.bracket}, got ${sim.bracketAfter}`);
    // Second swap trying to cut the already-depleted 1-of Kiki-Jiki is safely skipped!
    assert.equal(sim.appliedCount, 1);
  });

  it('handles CRLF (\\r\\n\\r\\n) SSE framing cleanly in runAiDeckReview', async () => {
    clearAiReviewCache();
    resetAiBaseUrlCache();
    const origFetch = globalThis.fetch;
    const origWindow = (globalThis as Record<string, unknown>).window;
    (globalThis as Record<string, unknown>).window = { location: { origin: 'https://arcanevault.example' } };

    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/api/ai/status')) {
        return new Response(JSON.stringify({ ok: true, configured: true, requiresAuth: false }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.includes('/api/ai/deck-review')) {
        const ssePayload =
          'event: stage\r\ndata: {"stage":"thinking","message":"Analisi..."}\r\n\r\n' +
          'event: done\r\ndata: ' +
          JSON.stringify({
            ok: true,
            model: 'gemini-4-hydrogen',
            meta: { verifiedOnServer: true },
            review: {
              verdict: 'Burn Solido',
              strategySummary: 'Aggro veloce con spari diretti',
              strengths: ['Veloce'],
              weaknesses: ['Poche pescate'],
              swaps: [],
            },
          }) +
          '\r\n\r\n';
        return new Response(ssePayload, {
          status: 200,
          headers: { 'Content-Type': 'text/event-stream' },
        });
      }
      return new Response('{}', { status: 404 });
    }) as typeof fetch;

    try {
      const deck = makeDeck({
        format: 'Modern',
        mainboard: [makeDeckCard({ name: 'Lightning Bolt', qty: 4, colors: ['R'], colorIdentity: ['R'] })],
      });
      const balance = computeDeckBalanceReport(deck);
      const playability = computeDeckPlayabilityReport(deck);
      const stages: string[] = [];
      const res = await runAiDeckReview(deck, [], balance, playability, null, {
        goal: 'balanced',
        archetype: 'aggro',
        preferVault: false,
        forceRefresh: true,
        analysisMode: 'deep',
        onProgress: (p) => stages.push(p.stage),
      });
      assert.equal(res.verdict, 'Burn Solido');
      assert.ok(stages.includes('thinking'));
    } finally {
      globalThis.fetch = origFetch;
      (globalThis as Record<string, unknown>).window = origWindow;
    }
  });

  it('short-circuits empty deck balance, scores tribal payoffs order-independently, and handles Time Lord / Werewolf / irregular plurals', () => {
    const emptyBalance = computeDeckBalanceReport(makeDeck({ mainboard: [] }));
    assert.equal(emptyBalance.score, 0);
    assert.equal(emptyBalance.issues.length, 0);

    // Order independence: payoff card BEFORE creatures vs AFTER creatures yields identical tribal synergy
    const payoff = makeDeckCard({
      id: 'payoff',
      name: 'Howlpack Piper',
      typeLine: 'Creature — Human Werewolf',
      oracleText: 'Whenever another Werewolf you control enters, draw a card.',
      colors: ['G'],
      colorIdentity: ['G'],
    });
    const fillerWolves = Array.from({ length: 12 }, (_, i) =>
      makeDeckCard({
        id: `w_${i}`,
        name: `Werewolf ${i}`,
        typeLine: 'Creature — Werewolf',
        colors: ['G'],
        colorIdentity: ['G'],
      })
    );
    const profileFirst = extractDeckSynergyProfile(makeDeck({ mainboard: [payoff, ...fillerWolves] }));
    const profileLast = extractDeckSynergyProfile(makeDeck({ mainboard: [...fillerWolves, payoff] }));
    assert.equal(profileFirst.primaryTribes[0], 'Werewolf');
    assert.equal(profileLast.primaryTribes[0], 'Werewolf');

    // Italian prompt alias 'lupi mannari'
    const profileWithItHint = extractDeckSynergyProfile(
      makeDeck({ mainboard: [] }),
      'Voglio sinergie con lupi mannari'
    );
    assert.ok(profileWithItHint.primaryTribes.includes('Werewolf'));
    const wolfBoost = scoreCardSynergyWithProfile(
      { name: 'Tovolar', typeLine: 'Legendary Creature — Werewolf', oracleText: '' },
      profileWithItHint
    );
    assert.ok(wolfBoost.score > 0);

    // Multi-word subtype Time Lord gets quoted in Scryfall query
    const timeLords = Array.from({ length: 12 }, (_, i) =>
      makeDeckCard({
        id: `tl_${i}`,
        name: `The ${i}th Doctor`,
        typeLine: 'Legendary Creature — Time Lord Doctor',
        colors: ['U'],
        colorIdentity: ['U'],
      })
    );
    const tlDeck = makeDeck({
      commander: timeLords[0],
      mainboard: timeLords.slice(1),
    });
    const tlProfile = extractDeckSynergyProfile(tlDeck);
    assert.ok(tlProfile.primaryTribes.includes('Time Lord'));
    const q = buildScryfallSuggestionQuery(
      tlDeck,
      { role: 'ramp', label: 'Ramp', reason: 'Test' },
      null,
      { synergyMode: true, synergyProfile: tlProfile }
    );
    assert.ok(q.synergyPrimary?.includes('t:"time lord"'), `Expected quoted multi-word tribe in query: ${q.synergyPrimary}`);
  });

  it('reserves missingCommander slot in getDeckSlotStatus and allows Seven Dwarves replacement up to 7x', () => {
    // 99 mainboard cards + NO commander in Commander format => 0 free slots, canOfferSwap = true, missingCommander = true
    const deckNoCmd = makeDeck({
      format: 'Commander',
      commander: undefined,
      mainboard: Array.from({ length: 99 }, (_, i) => makeDeckCard({ id: `c_${i}`, name: `Card ${i}` })),
    });
    const status = getDeckSlotStatus(deckNoCmd);
    assert.equal(status.missingCommander, true);
    assert.equal(status.freeSlots, 0);
    assert.equal(status.canOfferSwap, true);

    // applyDeckCardReplacement allows 7th copy of Seven Dwarves in Commander
    const dwarvesDeck = makeDeck({
      format: 'Commander',
      mainboard: [
        makeDeckCard({ id: 'sd', name: 'Seven Dwarves', qty: 6 }),
        makeDeckCard({ id: 'cut', name: 'Bad Card', qty: 1 }),
      ],
    });
    const rep = applyDeckCardReplacement(
      dwarvesDeck,
      { name: 'Seven Dwarves', qty: 1, typeLine: 'Creature — Dwarf', cmc: 2 },
      'cut'
    );
    assert.equal(rep.nextDeck.mainboard.find((c) => c.name === 'Seven Dwarves')?.qty, 7);
  });

  it('infers Constructed basic land colors from inserted cards instead of filling Wastes, and checks Brawl commander eligibility', async () => {
    // Brawl allows Planeswalker commanders; Commander requires creature (or explicit text)
    assert.equal(
      isEligibleCommanderForFormat({ typeLine: 'Legendary Planeswalker — Liliana' }, 'Brawl'),
      true
    );
    assert.equal(
      isEligibleCommanderForFormat({ typeLine: 'Legendary Planeswalker — Liliana' }, 'Commander'),
      false
    );
    assert.equal(
      isEligibleCommanderForFormat(
        {
          typeLine: 'Legendary Planeswalker — Nahiri',
          oracleText: 'Nahiri, the Lithomancer can be your commander.',
        },
        'Commander'
      ),
      true
    );

    // Constructed wizard with colors: [] must infer Red from Lightning Bolt -> Mountain (NOT Wastes!)
    resetAiBaseUrlCache();
    const origFetch = globalThis.fetch;
    const origWindow = (globalThis as Record<string, unknown>).window;
    (globalThis as Record<string, unknown>).window = { location: { origin: 'https://arcanevault.example' } };

    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/api/ai/status')) {
        return new Response(JSON.stringify({ ok: true, configured: true, requiresAuth: false }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.includes('/api/ai/deck-wizard')) {
        return new Response(
          JSON.stringify({
            ok: true,
            model: 'gemini-4-hydrogen',
            result: {
              deckName: 'Modern Red Burn',
              commanderName: '',
              strategyNotes: 'Burn',
              cards: [
                { name: 'Lightning Bolt', qty: 4, role: 'Rimozioni' },
                { name: 'Goblin Guide', qty: 4, role: 'Creature' },
              ],
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (url.includes('/cards/collection')) {
        return new Response(
          JSON.stringify({
            data: [
              {
                id: 'bolt-id',
                name: 'Lightning Bolt',
                set: 'lea',
                set_name: 'Alpha',
                collector_number: '161',
                rarity: 'common',
                type_line: 'Instant',
                mana_cost: '{R}',
                cmc: 1,
                colors: ['R'],
                color_identity: ['R'],
                legalities: { modern: 'legal' },
              },
              {
                id: 'guide-id',
                name: 'Goblin Guide',
                set: 'zen',
                set_name: 'Zendikar',
                collector_number: '126',
                rarity: 'rare',
                type_line: 'Creature — Goblin Scout',
                mana_cost: '{R}',
                cmc: 1,
                colors: ['R'],
                color_identity: ['R'],
                legalities: { modern: 'legal' },
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (url.includes('/cards/search')) {
        return new Response(JSON.stringify({ data: [] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response('{}', { status: 404 });
    }) as typeof fetch;

    try {
      const res = await generateVerifiedAiDeck({
        deckName: 'Modern Red Burn',
        format: 'Modern',
        colors: [], // Unspecified colors on Constructed format!
        archetype: 'aggro',
        budgetTier: 'budget',
        winCondition: 'Burn diretto',
        theme: 'Mono Red Burn',
        slots: getDefaultSlotsForFormat('Modern', 'aggro'),
        mustInclude: [],
        notes: '',
        vaultMode: 'any',
        collection: [],
      });
      const names = res.deck.mainboard.map((c) => c.name);
      assert.ok(names.includes('Mountain'), `Expected inferred Mountain basic lands, got: ${names.join(', ')}`);
      assert.equal(names.includes('Wastes'), false, 'Should NOT fall back to Wastes when red spells exist');
    } finally {
      globalThis.fetch = origFetch;
      (globalThis as Record<string, unknown>).window = origWindow;
    }
  });
});

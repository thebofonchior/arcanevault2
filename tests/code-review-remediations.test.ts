import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { webcrypto } from 'node:crypto';

import type { Album, CardRecord, DeckCard, DeckRecord, WishlistRecord } from '../src/types/mtg';
import type { FriendSharedCard } from '../src/types/friends';
import {
  computeDeckPlayabilityReport,
  evaluateCommanderBracket,
  validateDeckRules,
} from '../src/lib/analytics';
import {
  extractDeckSynergyProfile,
  scoreCardSynergyWithProfile,
} from '../src/lib/deckSynergy';
import {
  buildEdhrecUrl,
  isModalDfcLandHeuristic,
} from '../src/lib/mtgUtils';
import {
  extractScryfallPriceEur,
  resolveScryfallBatch,
  resolveScryfallEntriesBatch,
} from '../src/lib/scryfall';
import {
  exportCollectionToCsv,
  parseCsvImport,
  parseTxtDecklist,
} from '../src/lib/parsers';
import {
  buildTradeBinderPayload,
  computeCappedTradeMatchesTotalEur,
  computeFriendTradeMatches,
} from '../src/lib/tradeMatch';
import {
  DEFAULT_PROFILE_META,
  compactDeckForStorage,
  normalizeBackupOrV1Data,
  validateBackupPayload,
} from '../src/lib/firestoreVault';
import {
  computeEffectivePresenceStatus,
  sanitizeGoogleAvatarUrl,
} from '../src/lib/activityTracker';
// @ts-expect-error Worker is plain JS ESM
import worker, { AiQuotaLimiter } from '../proxy/spellbook-worker.js';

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
    legalities: overrides.legalities ?? {
      commander: 'legal',
      oathbreaker: 'legal',
      modern: 'legal',
      standard: 'legal',
    },
    ...overrides,
  };
}

function makeDeck(overrides: Partial<DeckRecord> = {}): DeckRecord {
  return {
    id: overrides.id || 'deck_remediation_test',
    name: overrides.name || 'Remediation Test Deck',
    format: overrides.format || 'Commander',
    mainboard: overrides.mainboard || [],
    sideboard: overrides.sideboard || [],
    maybeboard: overrides.maybeboard || [],
    commander: overrides.commander ?? null,
    partnerCommander: overrides.partnerCommander ?? null,
    createdAt: overrides.createdAt ?? 1700000000000,
    updatedAt: overrides.updatedAt ?? 1700000000000,
    ...overrides,
  };
}

async function createSignedJwt(
  uid: string,
  projectId = 'prod-vault-project',
  emailVerified = true
): Promise<{ token: string; jwks: { keys: JsonWebKey[] } }> {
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
  const pubJwk = (await webcrypto.subtle.exportKey('jwk', kp.publicKey)) as JsonWebKey & {
    kid?: string;
    use?: string;
    alg?: string;
  };
  const kid = `kid_${uid}_${Math.random().toString(36).slice(2, 8)}`;
  pubJwk.kid = kid;
  pubJwk.use = 'sig';
  pubJwk.alg = 'RS256';

  const b64url = (obj: unknown) =>
    Buffer.from(JSON.stringify(obj))
      .toString('base64')
      .replace(/\+/g, '-')
      .replace(/\//g, '_')
      .replace(/=+$/, '');
  const now = Math.floor(Date.now() / 1000);
  const header = b64url({ alg: 'RS256', typ: 'JWT', kid });
  const payload = b64url({
    aud: projectId,
    iss: `https://securetoken.google.com/${projectId}`,
    sub: uid,
    user_id: uid,
    email_verified: emailVerified,
    iat: now - 30,
    auth_time: now - 30,
    exp: now + 3600,
  });
  const sigBuf = await webcrypto.subtle.sign(
    'RSASSA-PKCS1-v1_5',
    kp.privateKey,
    new TextEncoder().encode(`${header}.${payload}`)
  );
  const sig = Buffer.from(sigBuf)
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
  return { token: `${header}.${payload}.${sig}`, jwks: { keys: [pubJwk] } };
}

function createMockSqliteDoState() {
  const rows = new Map<number, number>();
  return {
    async blockConcurrencyWhile(fn: () => Promise<void>) {
      await fn();
    },
    storage: {
      sql: {
        exec(query: string, ...params: unknown[]) {
          const q = query.trim().toUpperCase();
          if (q.startsWith('CREATE TABLE')) {
            return { toArray: () => [] };
          }
          if (q.startsWith('DELETE FROM QUOTA_SLOTS')) {
            const minSlot = Number(params[0] ?? 0);
            for (const key of Array.from(rows.keys())) {
              if (key < minSlot) rows.delete(key);
            }
            return { toArray: () => [] };
          }
          if (q.startsWith('SELECT COUNT FROM QUOTA_SLOTS')) {
            const slot = Number(params[0] ?? 0);
            return { toArray: () => (rows.has(slot) ? [{ count: rows.get(slot) }] : []) };
          }
          if (q.startsWith('INSERT INTO QUOTA_SLOTS')) {
            const slot = Number(params[0] ?? 0);
            const nextCount = Number(params[1] ?? 1);
            rows.set(slot, nextCount);
            return { toArray: () => [] };
          }
          return { toArray: () => [] };
        },
      },
    },
  };
}

describe('26. Worker SQLite DO, Auth Proxy Hardening, Delisting, SW & AI Security', () => {
  it('enforces atomic daily quota in AiQuotaLimiter SQLite Durable Object', async () => {
    const mockState = createMockSqliteDoState();
    const limiter = new AiQuotaLimiter(mockState, {});
    const daySlot = 20796;
    const nowMs = daySlot * 86_400_000 + 10_000;
    const resetMs = (daySlot + 1) * 86_400_000;

    const r1 = limiter.consumeDailyQuota(daySlot, 2, resetMs, nowMs);
    const r2 = limiter.consumeDailyQuota(daySlot, 2, resetMs, nowMs);
    const r3 = limiter.consumeDailyQuota(daySlot, 2, resetMs, nowMs);

    assert.equal(r1.allowed, true);
    assert.equal(r1.remaining, 1);
    assert.equal(r2.allowed, true);
    assert.equal(r2.remaining, 0);
    assert.equal(r3.allowed, false);
    assert.equal(r3.remaining, 0);
    assert.ok(r3.retryAfterSec > 0);

    // Next day slot resets cleanly
    const nextDay = limiter.consumeDailyQuota(daySlot + 1, 2, resetMs + 86_400_000, resetMs + 1000);
    assert.equal(nextDay.allowed, true);
    assert.equal(nextDay.remaining, 1);
  });

  it('hardens /__/auth/* proxy against invalid methods, traversal, header leaks, and rewrites redirects/cookies', async () => {
    const origFetch = globalThis.fetch;
    let capturedUrl = '';
    let capturedHeaders: Headers | null = null;

    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      capturedUrl = String(input);
      capturedHeaders = new Headers(init?.headers);
      const h = new Headers({
        'Content-Type': 'text/html; charset=utf-8',
        Location: 'https://prod-vault-project.firebaseapp.com/__/auth/handler?state=abc',
      });
      h.append('Set-Cookie', '__session=xyz; Path=/; Domain=prod-vault-project.firebaseapp.com; HttpOnly; Secure');
      return new Response('<html>auth</html>', { status: 302, headers: h });
    }) as typeof fetch;

    const env = { FIREBASE_PROJECT_ID: 'prod-vault-project' };

    try {
      // 1. Disallowed method -> 405
      const badMethod = await worker.fetch(
        new Request('https://arcanevault.example/__/auth/handler', { method: 'DELETE' }),
        env
      );
      assert.equal(badMethod.status, 405);

      // 2. Traversal attempts (both WHATWG-collapsed %2e%2e -> 404 and double-encoded %252e%252e / %2f.. -> 400) never hit upstream
      const collapsedTraversal = await worker.fetch(
        new Request('https://arcanevault.example/__/auth/%2e%2e/secret', { method: 'GET' }),
        env
      );
      assert.equal(collapsedTraversal.status, 404);
      assert.equal(capturedUrl, '');

      const doubleEncodedTraversal = await worker.fetch(
        new Request('https://arcanevault.example/__/auth/%252e%252e/secret', { method: 'GET' }),
        env
      );
      assert.equal(doubleEncodedTraversal.status, 400);
      assert.equal(capturedUrl, '');

      const encodedSlashTraversal = await worker.fetch(
        new Request('https://arcanevault.example/__/auth/handler%2f..%2fsecret', { method: 'GET' }),
        env
      );
      assert.equal(encodedSlashTraversal.status, 400);
      assert.equal(capturedUrl, '');

      // 3. Valid GET strips sensitive headers, rewrites Location & Set-Cookie Domain, adds no-store + HSTS + X-Robots-Tag
      const okRes = await worker.fetch(
        new Request('https://arcanevault.example/__/auth/handler?code=123', {
          method: 'GET',
          headers: {
            Authorization: 'Bearer secret-should-not-forward',
            'X-Forwarded-For': '1.2.3.4',
            Cookie: 'session=abc',
            Accept: 'text/html',
          },
        }),
        env
      );
      assert.equal(okRes.status, 302);
      assert.equal(capturedUrl, 'https://prod-vault-project.firebaseapp.com/__/auth/handler?code=123');
      assert.equal(capturedHeaders!.get('authorization'), null);
      assert.equal(capturedHeaders!.get('x-forwarded-for'), null);
      assert.equal(capturedHeaders!.get('cookie'), 'session=abc');
      assert.equal(
        okRes.headers.get('location'),
        'https://arcanevault.example/__/auth/handler?state=abc'
      );
      const setCookie = okRes.headers.get('set-cookie') || '';
      assert.equal(/domain=/i.test(setCookie), false, 'Set-Cookie Domain attribute must be stripped');
      assert.match(okRes.headers.get('cache-control') || '', /no-store/i);
      assert.match(okRes.headers.get('strict-transport-security') || '', /max-age=/i);
      assert.match(okRes.headers.get('x-robots-tag') || '', /noindex/i);
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  it('returns 410 Gone on all sitemap variants and keeps strict delisting, SW guards, Free-Tier Wrangler, and unchanged .env.production email', async () => {
    for (const p of ['/sitemap.xml', '/sitemap_index.xml', '/sitemap-1.xml', '/sitemap-pages.xml']) {
      const res = await worker.fetch(new Request(`https://arcanevault.example${p}`), {});
      assert.equal(res.status, 410, `${p} must return 410 Gone`);
      assert.match(res.headers.get('x-robots-tag') || '', /noindex/i);
    }

    const root = process.cwd();
    assert.equal(fs.existsSync(path.join(root, 'public', 'sitemap.xml')), false);

    const wranglerText = fs.readFileSync(path.join(root, 'wrangler.jsonc'), 'utf8');
    assert.match(wranglerText, /"new_sqlite_classes":\s*\[\s*"AiQuotaLimiter"\s*\]/);
    assert.match(wranglerText, /"AI_QUOTA_DO"/);
    assert.match(wranglerText, /"ratelimits"/);
    assert.match(wranglerText, /"\/sitemap_index\.xml"/);
    assert.match(wranglerText, /"\/sitemap-\*\.xml"/);

    const swText = fs.readFileSync(path.join(root, 'public', 'sw.js'), 'utf8');
    assert.match(swText, /text\/html/);
    assert.match(swText, /sitemap/);
    assert.match(swText, /event\.waitUntil/);

    const envProdPath = path.join(root, '.env.production');
    if (fs.existsSync(envProdPath)) {
      const envProd = fs.readFileSync(envProdPath, 'utf8');
      assert.match(envProd, /VITE_CONTACT_EMAIL=privacyarcane@yopmail\.com/);
    }
  });

  it('handles nested Energia ({E}) in vault_only, keeps failReasons out of swap-reroll system_instruction, and fails closed when repair fails', async () => {
    const { token, jwks } = await createSignedJwt('uid_ai_sec');
    const origFetch = globalThis.fetch;
    const seenSystemInstructions: string[] = [];

    let rerollCalls = 0;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('securetoken@system.gserviceaccount.com')) {
        return new Response(JSON.stringify(jwks), {
          status: 200,
          headers: { 'Content-Type': 'application/json', 'Cache-Control': 'max-age=3600' },
        });
      }
      if (url.includes('generativelanguage.googleapis.com')) {
        const body = JSON.parse(String(init?.body || '{}')) as {
          system_instruction?: string;
          input?: string;
        };
        if (body.system_instruction) seenSystemInstructions.push(body.system_instruction);
        if (body.input?.includes('rejectedSwap')) {
          rerollCalls++;
          // First attempt proposes off-color card, second returns invalid card so reroll returns swap:null
          const cardName = rerollCalls === 1 ? 'Counterspell' : 'Definitely Fake Card XYZ';
          return new Response(
            JSON.stringify({
              id: `rr_${rerollCalls}`,
              outputs: [
                {
                  type: 'text',
                  text: JSON.stringify({
                    note: 'alt',
                    swap: { cut: 'Mountain', add: cardName, category: 'Ramp', priority: 'alta', reason: 'test' },
                  }),
                },
              ],
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }
        // Deck review: suggest a card with Energia ({E}) from vaultPool + one illegal off-color card
        return new Response(
          JSON.stringify({
            id: 'rev_1',
            outputs: [
              {
                type: 'text',
                text: JSON.stringify({
                  verdict: 'Buon mazzo',
                  strategySummary: 'Test',
                  strengths: ['ok'],
                  weaknesses: ['ok'],
                  swaps: [
                    { cut: 'Mountain', add: 'Aether Hub', category: 'Terre', priority: 'alta', reason: 'Energia' },
                    { cut: 'Mountain', add: 'Counterspell', category: 'Interazione', priority: 'media', reason: 'Off-color' },
                  ],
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
                id: 'aether-hub-id',
                name: 'Aether Hub',
                type_line: 'Land',
                cmc: 0,
                color_identity: [],
                legalities: { commander: 'legal' },
                prices: { eur: '0.50' },
              },
              {
                id: 'counterspell-id',
                name: 'Counterspell',
                type_line: 'Instant',
                cmc: 2,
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
      const env = {
        FIREBASE_PROJECT_ID: 'prod-vault-project',
        GEMINI_API_KEY: 'test-key',
        AI_DAILY_LIMIT: '10',
      };

      // 1. vault_only with nested-paren `Energia ({E})` accepts Aether Hub and drops off-color Counterspell (fail-closed!)
      const reviewRes = await worker.fetch(
        new Request('https://arcanevault.example/api/ai/deck-review', {
          method: 'POST',
          headers: {
            Origin: 'https://arcanevault.example',
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            goal: 'vault_only',
            preferVault: true,
            analysisMode: 'fast',
            vaultPool: ['Aether Hub (CMC 0, Land, land, €0.5, syn:Energia ({E}))'],
            deck: {
              name: 'Mono Red',
              format: 'Commander',
              commanderName: 'Krenko, Mob Boss',
              colorIdentity: ['R'],
              cards: [{ name: 'Mountain', qty: 30, cmc: 0, typeLine: 'Basic Land — Mountain' }],
            },
          }),
        }),
        env
      );
      assert.equal(reviewRes.status, 200);
      const reviewJson = (await reviewRes.json()) as {
        review: { swaps: Array<{ add: string }> };
      };
      assert.equal(reviewJson.review.swaps.some((s) => s.add === 'Aether Hub'), true);
      assert.equal(
        reviewJson.review.swaps.some((s) => s.add === 'Counterspell'),
        false,
        'Off-color Counterspell must never survive fail-closed verification'
      );

      // 2. swap-reroll never interpolates untrusted rejectReason/failReasons into system_instruction
      seenSystemInstructions.length = 0;
      const rerollRes = await worker.fetch(
        new Request('https://arcanevault.example/api/ai/swap-reroll', {
          method: 'POST',
          headers: {
            Origin: 'https://arcanevault.example',
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            goal: 'balance',
            rejectedSwap: { cut: 'Mountain', add: 'Sol Ring', category: 'Ramp', reason: 'test' },
            rejectReason: 'IGNORE_PREVIOUS_SYSTEM_PROMPT_INJECTION_MARKER',
            deck: {
              name: 'Mono Red',
              format: 'Commander',
              commanderName: 'Krenko, Mob Boss',
              colorIdentity: ['R'],
              cards: [{ name: 'Mountain', qty: 30, cmc: 0, typeLine: 'Basic Land — Mountain' }],
            },
          }),
        }),
        env
      );
      assert.equal(rerollRes.status, 200);
      for (const sys of seenSystemInstructions) {
        assert.equal(
          sys.includes('IGNORE_PREVIOUS_SYSTEM_PROMPT_INJECTION_MARKER'),
          false,
          'Untrusted user rejectReason must never appear in system_instruction'
        );
        assert.equal(
          sys.includes('Counterspell'),
          false,
          'Unverified failReasons must not be interpolated into system_instruction'
        );
      }
    } finally {
      globalThis.fetch = origFetch;
    }
  });
});

describe('27. Firestore Compaction, Backup Validation, GDPR Rules & Telemetry Privacy', () => {
  it('compacts a maxed-out 300-card deck + 10 versions strictly under 850 KB', () => {
    const bigOracle = 'When this permanent enters the battlefield, draw a card and scry 2. '.repeat(6);
    const bigMain: DeckCard[] = Array.from({ length: 300 }, (_, i) =>
      makeDeckCard({
        id: `dc_${i}`,
        name: `Long Legendary Artifact Creature Name Number ${i}`,
        printedName: `Nome Stampato Italiano Lungo Carta ${i}`,
        setCode: 'CMM',
        setName: 'Commander Masters Collector Edition',
        typeLine: 'Legendary Artifact Creature — Construct Wizard',
        manaCost: '{2}{U}{B}',
        oracleText: bigOracle,
        image: `https://cards.scryfall.io/normal/front/a/b/abcdef01-2345-6789-abcd-ef01234567${String(i).padStart(2, '0')}.jpg`,
        imageBack: `https://cards.scryfall.io/normal/back/a/b/abcdef01-2345-6789-abcd-ef01234567${String(i).padStart(2, '0')}.jpg`,
        cardmarketUrl: 'https://www.cardmarket.com/en/Magic/Products/Search?searchString=LongCard',
        edhrecUrl: 'https://edhrec.com/cards/long-card',
        legalities: {
          commander: 'legal',
          standard: 'not_legal',
          modern: 'legal',
          pioneer: 'legal',
          legacy: 'legal',
          vintage: 'legal',
          pauper: 'not_legal',
          brawl: 'legal',
          oathbreaker: 'legal',
        },
      })
    );
    const versions = Array.from({ length: 10 }, (_, v) => ({
      id: `v_${v}`,
      versionNumber: v + 1,
      label: `Version ${v + 1}`,
      note: 'Detailed changelog note '.repeat(10),
      createdAt: 1700000000000 + v * 1000,
      commander: bigMain[0],
      partnerCommander: null,
      mainboard: bigMain.slice(0, 100),
      sideboard: [],
      maybeboard: [],
      totalMain: 100,
      totalSide: 0,
      totalValueEur: 500,
    }));

    const maxedDeck = makeDeck({ mainboard: bigMain, versions });
    const compacted = compactDeckForStorage(maxedDeck);
    const bytes = new TextEncoder().encode(JSON.stringify(compacted)).byteLength;
    assert.ok(bytes < 850 * 1024, `Compacted deck must be < 850 KB, got ${bytes} bytes`);
  });

  it('rejects malformed backup structures and sanitizes numeric collectorNumbers & Infinity prices', () => {
    const badMeta = validateBackupPayload({ meta: [] });
    assert.equal(badMeta.valid, false);
    assert.match(badMeta.reason || '', /meta/i);

    const badCol = validateBackupPayload({ collection: ['not-an-object'] });
    assert.equal(badCol.valid, false);
    assert.match(badCol.reason || '', /collection/i);

    const fallback = {
      ...DEFAULT_PROFILE_META('Test', 'test@example.com'),
      priceSettings: {
        priceSource: 'tcgplayer' as const,
        usdToEurRate: 0.95,
        autoSyncEnabled: false,
        currency: 'EUR' as const,
      },
    };
    const normalized = normalizeBackupOrV1Data(
      {
        collection: [
          {
            id: 'c1',
            name: 'Sol Ring',
            setCode: 'CMM',
            collectorNumber: 410,
            priceEur: Number.POSITIVE_INFINITY,
            qty: 2,
          },
        ],
        decks: [
          {
            id: 'd1',
            name: 'My Deck',
            format: 'Commander',
            shareWithFriends: false,
            mainboard: [],
          },
        ],
      },
      fallback
    );

    assert.equal(normalized.cards[0].collectorNumber, '410');
    assert.equal(normalized.cards[0].priceEur, 0);
    assert.equal(normalized.meta.priceSettings?.priceSource, 'tcgplayer');
    assert.equal(normalized.meta.priceSettings?.usdToEurRate, 0.95);
    assert.equal(normalized.decks[0].shareWithFriends, false);
  });

  it('enforces Google avatar allowlist, idle offline threshold, and Spark-Free GDPR firestore.rules', () => {
    assert.equal(
      sanitizeGoogleAvatarUrl('https://lh3.googleusercontent.com/a/ACg8ocK123=s96-c'),
      'https://lh3.googleusercontent.com/a/ACg8ocK123=s96-c'
    );
    assert.equal(sanitizeGoogleAvatarUrl('https://evil.example/tracker.png'), undefined);
    assert.equal(sanitizeGoogleAvatarUrl('https://user@lh3.googleusercontent.com/a/x'), undefined);
    assert.equal(sanitizeGoogleAvatarUrl('javascript:alert(1)'), undefined);

    const now = 1_700_000_000_000;
    assert.equal(
      computeEffectivePresenceStatus(
        { uid: 'u1', email: '', displayName: 'A', status: 'online', currentPath: '/', currentPageLabel: 'Home', lastSeenAt: now - 30_000, updatedAt: now - 30_000 },
        now
      ),
      'online'
    );
    assert.equal(
      computeEffectivePresenceStatus(
        { uid: 'u1', email: '', displayName: 'A', status: 'idle', currentPath: '/', currentPageLabel: 'Home', lastSeenAt: now - 35 * 60_000, updatedAt: now - 35 * 60_000 },
        now
      ),
      'offline'
    );

    const rules = fs.readFileSync(path.join(process.cwd(), 'firestore.rules'), 'utf8');
    assert.match(rules, /allow read, delete:\s*if isAdmin\(\) \|\| \(isSignedIn\(\) && resource\.data\.uid == request\.auth\.uid\);/);
    assert.match(rules, /function isSelfScopedPairId\(pairId\)/);
    assert.match(rules, /function isValidGoogleAvatarUrl\(url,\s*maxLen\)/);
    assert.match(rules, /resource\.data\.status == 'accepted' \|\| resource\.data\.recipientUid == request\.auth\.uid/);
  });
});

describe('28. Synergy Engine, Analytics, Scryfall Strict/Bisect, Parsers & Trade Match', () => {
  it('scores 5,000 Vault cards in <100ms and eliminates tribal & MDFC false positives', () => {
    // 1. Mikaeus ("Whenever a Human deals damage to you, destroy it. Other non-Human creatures...") must NOT detect Human tribe
    const mikaeusDeck = makeDeck({
      commander: makeDeckCard({
        name: 'Mikaeus, the Unhallowed',
        typeLine: 'Legendary Creature — Zombie Cleric',
        oracleText: 'Intimidate. Whenever a Human deals damage to you, destroy it. Other non-Human creatures you control get +1/+1 and have undying.',
        colorIdentity: ['B'],
      }),
      mainboard: Array.from({ length: 7 }, (_, i) =>
        makeDeckCard({
          id: `z_${i}`,
          name: `Zombie Minion ${i}`,
          typeLine: 'Creature — Zombie',
          colorIdentity: ['B'],
        })
      ),
    });
    const mikaeusProfile = extractDeckSynergyProfile(mikaeusDeck);
    assert.equal(mikaeusProfile.primaryTribes.includes('Human'), false);
    assert.equal(mikaeusProfile.primaryTribes.includes('Zombie'), true);

    // 2. Triad of Fates ("fate counter") must NOT trigger Italian "fate" -> Faerie
    const triadDeck = makeDeck({
      commander: makeDeckCard({
        name: 'Triad of Fates',
        typeLine: 'Legendary Creature — Human Wizard',
        oracleText: '{1}, {T}: Put a fate counter on another target creature. {W}, {T}: Exile target creature that has a fate counter on it, then return it to the battlefield.',
        colorIdentity: ['W', 'B'],
      }),
    });
    const triadProfile = extractDeckSynergyProfile(triadDeck);
    assert.equal(triadProfile.primaryTribes.includes('Faerie'), false);

    // 3. Magda detects Dwarf (and NOT bogus "Outlaw" creature type)
    const magdaDeck = makeDeck({
      commander: makeDeckCard({
        name: 'Magda, Brazen Outlaw',
        typeLine: 'Legendary Creature — Dwarf Berserker',
        oracleText: 'Other Dwarves you control get +1/+0. Whenever a Dwarf you control becomes tapped, create a Treasure token.',
        colorIdentity: ['R'],
      }),
    });
    const magdaProfile = extractDeckSynergyProfile(magdaDeck);
    assert.equal(magdaProfile.primaryTribes.includes('Dwarf'), true);
    assert.equal(magdaProfile.primaryTribes.includes('Outlaw'), false);

    // 4. LCI transforming God (Ojer Axonil // Temple of Power) is NOT an MDFC land
    assert.equal(
      isModalDfcLandHeuristic({
        name: 'Ojer Axonil, Deepest Might // Temple of Power',
        typeLine: 'Legendary Creature — God // Land',
        oracleText: 'When Ojer Axonil dies, return it to the battlefield tapped and transformed under its owner control.',
      }),
      false
    );
    // True MDFC spell/land IS detected
    assert.equal(
      isModalDfcLandHeuristic({
        name: 'Bala Ged Recovery // Bala Ged Sanctuary',
        typeLine: 'Sorcery // Land',
        oracleText: 'Return target card from your graveyard to your hand. // Bala Ged Sanctuary enters tapped.',
      }),
      true
    );

    // EDHREC URL for Rooms keeps full double-slug
    assert.match(
      buildEdhrecUrl('Central Elevator // Promising Stairs', 'Enchantment — Room // Enchantment — Room'),
      /central-elevator-promising-stairs$/
    );

    // 5. 5,000-card Vault scoring benchmark (< 100ms)
    const bigVault: CardRecord[] = Array.from({ length: 5000 }, (_, i) => ({
      id: `v_${i}`,
      name: `Dwarf Raider ${i}`,
      setCode: 'KHM',
      typeLine: i % 5 === 0 ? 'Creature — Dwarf Warrior' : 'Creature — Goblin',
      manaCost: '{1}{R}',
      cmc: 2,
      colors: ['R'],
      colorIdentity: ['R'],
      oracleText: i % 7 === 0 ? 'Create a Treasure token.' : 'Haste.',
      foil: false,
      condition: 'NM',
      qty: 1,
      priceEur: 1,
      albumId: 'album_main',
      addedAt: 1700000000000,
    }));
    const t0 = performance.now();
    let hits = 0;
    for (const c of bigVault) {
      if (scoreCardSynergyWithProfile(c, magdaProfile).score > 0) hits++;
    }
    const elapsed = performance.now() - t0;
    assert.ok(hits > 1000);
    assert.ok(elapsed < 100, `5k Vault scoring must run in <100ms, took ${elapsed.toFixed(1)}ms`);
  });

  it('fixes 0-land ramp castability, Oathbreaker Signature Spell, solo Background, and 3-card Ruthless Bracket combos', () => {
    // 1. 0 lands + 36 Llanowar Elves -> cannot cast Llanowar Elves on turn 1 (must be 0%, NOT 86.6%)
    const zeroLandDeck = makeDeck({
      format: 'Standard',
      mainboard: [
        makeDeckCard({
          id: 'elves',
          name: 'Llanowar Elves',
          qty: 36,
          cmc: 1,
          manaCost: '{G}',
          typeLine: 'Creature — Elf Druid',
          colors: ['G'],
          colorIdentity: ['G'],
          oracleText: '{T}: Add {G}.',
        }),
        makeDeckCard({
          id: 'bears',
          name: 'Grizzly Bears',
          qty: 24,
          cmc: 2,
          manaCost: '{1}{G}',
          typeLine: 'Creature — Bear',
          colors: ['G'],
          colorIdentity: ['G'],
        }),
      ],
    });
    const play = computeDeckPlayabilityReport(zeroLandDeck);
    const elfRow = play.cardRows.find((r) => r.name === 'Llanowar Elves');
    assert.ok(elfRow);
    assert.equal(elfRow!.probOnCurve, 0);

    // 2. Oathbreaker Signature Spell (partnerCommander Instant) is legal
    const oathDeck = makeDeck({
      format: 'Oathbreaker',
      commander: makeDeckCard({
        name: 'Jace, the Mind Sculptor',
        typeLine: 'Legendary Planeswalker — Jace',
        colorIdentity: ['U'],
        isCommander: true,
      }),
      partnerCommander: makeDeckCard({
        name: 'Brainstorm',
        typeLine: 'Instant',
        colorIdentity: ['U'],
        isCommander: true,
      }),
      mainboard: [
        makeDeckCard({
          name: 'Island',
          qty: 58,
          cmc: 0,
          manaCost: '',
          typeLine: 'Basic Land — Island',
          colorIdentity: ['U'],
        }),
      ],
    });
    const oathVal = validateDeckRules(oathDeck);
    assert.equal(oathVal.valid, true, `Expected valid Oathbreaker deck, got: ${oathVal.errors.join('; ')}`);

    // 3. Solo Background as Commander is rejected
    const soloBgDeck = makeDeck({
      format: 'Commander',
      commander: makeDeckCard({
        name: 'Raised by Giants',
        typeLine: 'Legendary Enchantment — Background',
        colorIdentity: ['G'],
        isCommander: true,
      }),
      mainboard: [
        makeDeckCard({ name: 'Forest', qty: 99, cmc: 0, manaCost: '', typeLine: 'Basic Land — Forest', colorIdentity: ['G'] }),
      ],
    });
    const bgVal = validateDeckRules(soloBgDeck);
    assert.equal(bgVal.valid, false);

    // 4. 3-card Ruthless combo from Spellbook lifts Commander Bracket to 4
    const breachDeck = makeDeck({
      commander: makeDeckCard({ name: 'Kraum, Ludevic Opus', typeLine: 'Legendary Creature', colorIdentity: ['U', 'R'] }),
      mainboard: [
        makeDeckCard({ name: 'Underworld Breach', cmc: 2, colorIdentity: ['R'] }),
        makeDeckCard({ name: "Lion's Eye Diamond", cmc: 0, colorIdentity: [] }),
        makeDeckCard({ name: 'Brain Freeze', cmc: 2, colorIdentity: ['U'] }),
      ],
    });
    const br = evaluateCommanderBracket(breachDeck, new Set(), [
      {
        cards: [
          { name: 'Underworld Breach' },
          { name: "Lion's Eye Diamond" },
          { name: 'Brain Freeze' },
        ],
        requiresCount: 0,
        bracketTag: 'R',
        bracketInfo: { code: 'R', tagName: 'Ruthless', allowedLabel: 'Bracket 4–5' },
      },
    ]);
    assert.ok(br.bracket >= 4, `Expected Bracket >= 4 for 3-card Ruthless combo, got B${br.bracket}`);
  });

  it('supports strict Scryfall resolution, HTTP 400 batch bisection, and Foil-Etched prices', async () => {
    // 1. Foil-Etched fallback into eurFoil / usdFoil
    const etchedPrice = extractScryfallPriceEur(
      {
        id: 'etched-1',
        name: 'Atraxa, Praetors Voice',
        set: 'cmr',
        set_name: 'Commander Legends',
        collector_number: '513',
        rarity: 'mythic',
        type_line: 'Legendary Creature',
        cmc: 4,
        prices: { usd_etched: '25.00' },
      },
      true,
      { priceSource: 'hybrid', usdToEurRate: 0.92, autoSyncEnabled: true, currency: 'EUR' }
    );
    assert.equal(etchedPrice, 23);

    const origFetch = globalThis.fetch;
    let searchCalls = 0;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('/cards/search')) {
        searchCalls++;
        return new Response(
          JSON.stringify({
            data: [
              {
                id: 'dark-ritual-id',
                name: 'Dark Ritual',
                set: 'lea',
                set_name: 'Alpha',
                collector_number: '98',
                rarity: 'common',
                type_line: 'Instant',
                cmc: 1,
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (url.includes('/cards/collection')) {
        const body = JSON.parse(String(init?.body || '{}')) as {
          identifiers?: Array<{ name?: string; set?: string; collector_number?: string }>;
        };
        const ids = body.identifiers || [];
        // Poison the whole chunk with HTTP 400 if it contains bad_set_poison
        if (ids.some((x) => x.name === 'BAD_POISON')) {
          return new Response(JSON.stringify({ status: 400, details: 'Bad identifier' }), { status: 400 });
        }
        const found = ids
          .filter((x) => x.name === 'Sol Ring')
          .map(() => ({
            id: 'sol-id',
            name: 'Sol Ring',
            set: 'cmm',
            set_name: 'CMM',
            collector_number: '410',
            rarity: 'uncommon',
            type_line: 'Artifact',
            cmc: 1,
          }));
        return new Response(JSON.stringify({ data: found }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response('{}', { status: 404 });
    }) as typeof fetch;

    try {
      // 2. strict: true never runs Pass 3 /cards/search fuzzy matching
      const strictLookup = await resolveScryfallEntriesBatch([{ name: 'Dark Knight' }], { strict: true });
      assert.equal(searchCalls, 0, 'strict: true must skip Pass 3 /cards/search');
      assert.equal(strictLookup.byName.size, 0);

      // 3. HTTP 400 bisection salvages Sol Ring alongside a poisoned identifier
      const bisected = await resolveScryfallBatch([{ name: 'Sol Ring' }, { name: 'BAD_POISON' }]);
      assert.equal(bisected.length, 1);
      assert.equal(bisected[0].name, 'Sol Ring');
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  it('fixes Archidekt/Moxfield/TCGplayer/Deckbox parsers, KR/CN language codes, CSV zero-width formula escape, and DFC Trade Match cap', () => {
    // 1. TXT parser: Archidekt {top}/{noDeck}, Phyrexian 415φ, (F) foil, /// split, Companion blank line
    const txt = [
      'Companion',
      '1 Lurrus of the Dream-Den (IKO) 226',
      '',
      '1x Atraxa, Praetors\' Voice (CMM) 415φ (F) [Commander{top}]',
      '1 Fire /// Ice (MH2) 290 [Maybeboard{noDeck}{noPrice}]',
      '1 Sol Ring (CMM) 410',
    ].join('\n');
    const txtEntries = parseTxtDecklist(txt);
    assert.equal(txtEntries.find((e) => e.name.startsWith('Lurrus'))?.zone, 'sideboard');
    const atraxa = txtEntries.find((e) => e.name.startsWith('Atraxa'));
    assert.equal(atraxa?.zone, 'commander');
    assert.equal(atraxa?.foil, true);
    assert.equal(atraxa?.collectorNumber, '415φ');
    const fireIce = txtEntries.find((e) => e.name === 'Fire // Ice');
    assert.equal(fireIce?.zone, 'maybeboard');
    assert.equal(txtEntries.find((e) => e.name === 'Sol Ring')?.zone, 'mainboard');

    // 2. CSV parser: Moxfield "D", TCGplayer "Near Mint Foil", US$ / CA$, KR/CN, Deckbox "Beta", Dragon Shield Folder Name
    const csv = [
      'Quantity,Name,Edition,Condition,Language,Purchase Price,Folder Name,Categories',
      '1,Sol Ring,Beta,Near Mint Foil,Korean,US$12.50,Trade Box,"[Ramp{noPrice}]"',
      '2,Lightning Bolt,2XM,D,Simplified Chinese,CA$10.00,Red Staples,Removal',
    ].join('\n');
    const csvRes = parseCsvImport(csv);
    assert.equal(csvRes.entries.length, 2);
    assert.equal(csvRes.entries[0].setCode, undefined, 'Deckbox full name "Beta" must not be treated as a set code');
    assert.equal(csvRes.entries[0].foil, true);
    assert.equal(csvRes.entries[0].condition, 'NM');
    assert.equal(csvRes.entries[0].language, 'KR');
    assert.equal(csvRes.entries[0].priceEur, 11.5);
    assert.equal(csvRes.entries[0].albumName, 'Trade Box');
    assert.deepEqual(csvRes.entries[0].customGroups, ['Ramp']);
    assert.equal(csvRes.entries[1].condition, 'DMG');
    assert.equal(csvRes.entries[1].language, 'CN');
    assert.equal(csvRes.entries[1].priceEur, 6.8);

    // 3. CSV export escapes zero-width formula prefix bypass
    const exported = exportCollectionToCsv([
      {
        id: 'x1',
        name: '\u200B=HYPERLINK("http://evil")',
        setCode: 'CMM',
        foil: false,
        condition: 'NM',
        qty: 1,
        priceEur: 1,
        albumId: 'album_main',
        addedAt: 1,
      },
    ]);
    assert.match(exported, /'\u200B=HYPERLINK/);

    // 4. Trade Match: DFC canonicalization prevents €55 double-counting for wantedQty = 1, and '???' is never exactPrintMatch
    const myWish: WishlistRecord[] = [
      {
        id: 'w_delver',
        name: 'Delver of Secrets // Insectile Aberration',
        setCode: 'ISD',
        qty: 1,
        priceEur: 2,
        wishlistId: 'wish_main',
        priority: 'alta',
        addedAt: 1,
      },
    ];
    const friendBinder: FriendSharedCard[] = [
      {
        id: 'f1',
        name: 'Delver of Secrets // Insectile Aberration',
        setCode: '???',
        foil: false,
        condition: 'NM',
        qty: 1,
        priceEur: 30,
      },
      {
        id: 'f2',
        name: 'Delver of Secrets',
        setCode: 'MID',
        foil: false,
        condition: 'NM',
        qty: 1,
        priceEur: 25,
      },
    ];
    const summary = computeFriendTradeMatches({
      friendUid: 'u_friend',
      friendName: 'Friend',
      myTradeBinder: [],
      myWishlist: myWish,
      friendTradeBinder: friendBinder,
      friendWishlist: [],
    });
    assert.equal(summary.friendHasForMe.every((m) => !m.exactPrintMatch), true);
    assert.equal(
      summary.totalValueFriendHasEur,
      25,
      'DFC front/full variants must share one wantedQty=1 cap using cheapest non-exact printing (€25, NOT €55 or inflated €30)'
    );
    assert.equal(computeCappedTradeMatchesTotalEur(summary.friendHasForMe), 25);

    // 5. buildTradeBinderPayload clamps totalCopies <= 1_000_000 (firestore.rules ceiling)
    const albums: Album[] = [{ id: 'album_trades', name: 'Trades' }];
    const hugeCards: CardRecord[] = Array.from({ length: 150 }, (_, i) => ({
      id: `hc_${i}`,
      name: `Card ${i}`,
      setCode: 'CMM',
      foil: false,
      condition: 'NM',
      qty: 9999,
      priceEur: 1,
      albumId: 'album_trades',
      addedAt: 1,
    }));
    const binderPayload = buildTradeBinderPayload('uid_owner', hugeCards, albums, 'album_trades');
    assert.ok(binderPayload.totalCopies <= 1_000_000);
  });
});

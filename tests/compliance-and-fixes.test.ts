import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { webcrypto } from 'node:crypto';

import {
  exportCollectionToCsv,
  parseCsvImport,
  parseTxtDecklist,
} from '../src/lib/parsers';
import {
  buildCardmarketSearchUrl,
  buildEdhrecUrl,
  inferCardStrategicRoles,
  isBasicLandName,
  sanitizeHttpsUrl,
} from '../src/lib/mtgUtils';
import {
  computeDeckPlayabilityReport,
  evaluateCommanderBracket,
  hypergeomAtLeast,
  hypergeomAtMost,
  validateDeckRules,
} from '../src/lib/analytics';
import { findVaultSuggestionsForNeed } from '../src/lib/deckSuggestions';
import {
  findDeckCombosSpellbook,
  getDeckComboSignature,
} from '../src/lib/spellbookCombos';
import {
  clearLocalGeminiKey,
  getLocalGeminiKey,
  setLocalGeminiKey,
} from '../src/lib/aiDeckCoach';
import {
  DEFAULT_PROFILE_META,
  normalizeBackupOrV1Data,
  sanitizeCardForFirestore,
  sanitizeDeckForFirestore,
  sanitizeWishlistForFirestore,
  stripUndefined,
} from '../src/lib/firestoreVault';
import {
  isTelemetryConsentEnabled,
  setTelemetryConsentRuntime,
} from '../src/lib/activityTracker';
import { createDemoSeed, useVaultStore } from '../src/store/useVaultStore';
import type { CardRecord, DeckCard, DeckRecord } from '../src/types/mtg';
// @ts-expect-error Worker is plain JS ESM
import worker from '../proxy/spellbook-worker.js';

function makeCard(overrides: Partial<DeckCard> = {}): DeckCard {
  return {
    id: overrides.id || `c_${Math.random().toString(36).slice(2, 8)}`,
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
    id: overrides.id || 'deck_compliance_test',
    name: overrides.name || 'Compliance Test Deck',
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

async function createSignedFirebaseJwt(claimsPatch: Record<string, unknown> = {}) {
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
  const kid = `kid_${Math.random().toString(36).slice(2, 10)}`;
  const nowSec = Math.floor(Date.now() / 1000);
  const header = { alg: 'RS256', typ: 'JWT', kid };
  const payload = {
    aud: 'prod-vault-project',
    iss: 'https://securetoken.google.com/prod-vault-project',
    sub: 'uid_verified_user',
    email: 'player@example.com',
    email_verified: true,
    iat: nowSec - 10,
    auth_time: nowSec - 10,
    exp: nowSec + 3600,
    ...claimsPatch,
  };
  const signingInput = `${b64url(JSON.stringify(header))}.${b64url(JSON.stringify(payload))}`;
  const sig = await webcrypto.subtle.sign(
    'RSASSA-PKCS1-v1_5',
    kp.privateKey,
    new TextEncoder().encode(signingInput)
  );
  return {
    token: `${signingInput}.${b64url(new Uint8Array(sig))}`,
    jwk: { ...pubJwk, kid, use: 'sig', alg: 'RS256' },
  };
}

describe('19. Deep Audit Bug Fixes & Official Publication Compliance', () => {
  it('fixes Moxfield blank-line Commander zone leak, currency conversion, Deckbox Edition, counted headers, and Scryfall ID CSV round-trip', () => {
    const moxTxt = [
      'Commander',
      '1 Atraxa, Praetors\' Voice',
      '',
      '1 Sol Ring',
      '1 Fire / Ice',
      'Wincons (2)',
      '1 Craterhoof Behemoth',
    ].join('\n');
    const parsedEntries = parseTxtDecklist(moxTxt);
    const commanders = parsedEntries.filter((c) => c.zone === 'commander');
    const mainboard = parsedEntries.filter((c) => c.zone === 'mainboard');
    assert.deepEqual(commanders.map((c) => c.name), ["Atraxa, Praetors' Voice"]);
    assert.ok(mainboard.some((c) => c.name === 'Sol Ring'));
    assert.ok(mainboard.some((c) => c.name === 'Fire // Ice'));
    assert.ok(mainboard.some((c) => c.name === 'Craterhoof Behemoth'));
    assert.equal(mainboard.some((c) => c.name.includes('Wincons')), false);

    // Deckbox full-word Edition name ("Mirage") must NOT be truncated to 3-letter garbage set code,
    // and GBP/CHF/USD currency columns must convert accurately into EUR.
    const csv = [
      'Count,Name,Edition,Card Number,Condition,Foil,Purchase price,Purchase price currency,Scryfall ID',
      '1,Dark Ritual,Mirage,114,Near Mint,surgefoil,10.00,GBP,11111111-1111-1111-1111-111111111111',
      '2,Sol Ring,CMM,410,NM,,5.00,USD,22222222-2222-2222-2222-222222222222',
    ].join('\n');
    const parsedCsv = parseCsvImport(csv);
    assert.equal(parsedCsv.entries.length, 2);
    assert.equal(parsedCsv.entries[0].setCode, undefined);
    assert.equal(parsedCsv.entries[0].foil, true);
    assert.equal(parsedCsv.entries[0].priceEur, 11.7); // 10 GBP * 1.17
    assert.equal(parsedCsv.entries[0].scryfallId, '11111111-1111-1111-1111-111111111111');
    assert.equal(parsedCsv.entries[1].setCode, 'CMM');
    assert.equal(parsedCsv.entries[1].priceEur, 4.6); // 5 USD * 0.92

    const exported = exportCollectionToCsv(
      [
        {
          id: 'c1',
          scryfallId: '11111111-1111-1111-1111-111111111111',
          name: 'Sol Ring',
          setCode: 'CMM',
          collectorNumber: '410',
          foil: false,
          condition: 'NM',
          language: 'IT',
          qty: 1,
          priceEur: 1.5,
          albumId: 'album_main',
          addedAt: Date.now(),
        },
      ],
      [{ id: 'album_main', name: 'Principale' }]
    );
    assert.ok(exported.includes('Scryfall ID'));
    assert.ok(exported.includes('11111111-1111-1111-1111-111111111111'));
  });

  it('fixes MTG utility edge cases: Italian Wastes, Ephemerate blink, Chaos Warp, Cardmarket setName, EDHREC MDFC/Aftermath, HTTPS-only URLs', () => {
    assert.equal(isBasicLandName('Distese'), true);
    assert.equal(isBasicLandName('Distese Innevate'), true);

    const blinkRoles = inferCardStrategicRoles(
      makeCard({
        name: 'Ephemerate',
        typeLine: 'Instant',
        manaCost: '{W}',
        oracleText: 'Exile target creature you control, then return it to the battlefield under its owner\'s control. Rebound',
      })
    );
    assert.equal(blinkRoles.includes('removal'), false);
    assert.equal(blinkRoles.includes('protection'), true);

    const chaosRoles = inferCardStrategicRoles(
      makeCard({
        name: 'Chaos Warp',
        typeLine: 'Instant',
        manaCost: '{2}{R}',
        oracleText: 'The owner of target permanent shuffles it into their library, then reveals the top card of their library.',
      })
    );
    assert.equal(chaosRoles.includes('removal'), true);

    const cmUrl = buildCardmarketSearchUrl('Sol Ring', 'Commander Masters');
    assert.ok(cmUrl.includes('Commander+Masters') || cmUrl.includes('Commander%20Masters'));

    assert.equal(
      buildEdhrecUrl('Commit // Memory', 'aftermath'),
      'https://edhrec.com/cards/commit-memory'
    );
    assert.equal(
      buildEdhrecUrl('Malakir Rebirth // Malakir Mire', 'modal_dfc'),
      'https://edhrec.com/cards/malakir-rebirth'
    );

    assert.equal(sanitizeHttpsUrl('https://example.com/a.png'), 'https://example.com/a.png');
    assert.equal(sanitizeHttpsUrl('http://example.com/a.png'), undefined);
    assert.equal(sanitizeHttpsUrl('javascript:alert(1)'), undefined);
  });

  it('fixes analytics math: hypergeom N<=0, Templar Knight, Commander eligibility, Demolition Field, 1 Command Tower multi-pip, Emrakul Bracket', () => {
    assert.equal(hypergeomAtLeast(0, 0, 7, 1), 0);
    assert.equal(hypergeomAtMost(0, 0, 7, 0), 0);

    // Sol Ring cannot be a Commander; Templar Knight allows unlimited copies
    const badCmdDeck = makeDeck({
      format: 'Commander',
      commander: makeCard({ name: 'Sol Ring', typeLine: 'Artifact', isCommander: true }),
      mainboard: [
        makeCard({ name: 'Templar Knight', typeLine: 'Creature — Human Knight', qty: 10, cmc: 2, manaCost: '{1}{W}', colorIdentity: ['W'] }),
      ],
    });
    const validation = validateDeckRules(badCmdDeck);
    assert.ok(validation.errors.some((e) => e.toLowerCase().includes('non è un comandante legale')));
    assert.equal(validation.errors.some((e) => e.includes('Templar Knight') && e.includes('troppe')), false);

    // Demolition Field destroys target nonbasic land (opponent's) -> must NOT count as colored fetchland
    // 1 single Command Tower CANNOT simultaneously produce both {W} and {U} for a {W}{U} spell -> probOnCurve must be 0%!
    const oneTowerDeck = makeDeck({
      format: 'Commander',
      commander: makeCard({ name: 'Grand Arbiter Augustin IV', typeLine: 'Legendary Creature', colorIdentity: ['W', 'U'], cmc: 4 }),
      mainboard: [
        makeCard({
          name: 'Command Tower',
          typeLine: 'Land',
          cmc: 0,
          producedMana: ['W', 'U'],
          oracleText: '{T}: Add one mana of any color in your commander\'s color identity.',
        }),
        makeCard({
          name: 'Demolition Field',
          typeLine: 'Land',
          cmc: 0,
          producedMana: ['C'],
          oracleText: '{T}: Add {C}. {2}, {T}, Sacrifice Demolition Field: Destroy target nonbasic land an opponent controls. Its controller may search their library for a basic land card.',
        }),
        makeCard({
          name: 'Dovin\'s Veto',
          typeLine: 'Instant',
          cmc: 2,
          manaCost: '{W}{U}',
          colors: ['W', 'U'],
          colorIdentity: ['W', 'U'],
        }),
        ...Array.from({ length: 57 }, (_, i) =>
          makeCard({ id: `fill_${i}`, name: `Filler ${i}`, typeLine: 'Artifact', cmc: 3, manaCost: '{3}' })
        ),
      ],
    });
    const play = computeDeckPlayabilityReport(oneTowerDeck);
    assert.equal(play.landSources.W, 1);
    assert.equal(play.landSources.U, 1);
    const veto = play.cardRows.find((r) => r.name === "Dovin's Veto");
    assert.equal(veto?.probOnCurve, 0);

    // Emrakul, the Promised End is NOT an extra turn spell
    const emrakulDeck = makeDeck({
      format: 'Commander',
      commander: makeCard({ name: 'Kozilek', typeLine: 'Legendary Creature', colorIdentity: [], cmc: 10 }),
      mainboard: [makeCard({ name: 'Emrakul, the Promised End', typeLine: 'Legendary Creature — Eldrazi', cmc: 13 })],
    });
    const bracket = evaluateCommanderBracket(emrakulDeck);
    assert.equal(bracket.extraTurnCards.length, 0);
  });

  it('excludes off-color Kenrith from Mono-White vault suggestions and keeps Ghave combo result & qty combo signature accurate', async () => {
    const monoWhiteDeck = makeDeck({
      format: 'Commander',
      colorIdentity: ['W'],
      commander: makeCard({ name: 'Giada, Font of Hope', colorIdentity: ['W'], isCommander: true }),
      mainboard: [makeCard({ name: 'Sol Ring' })],
    });
    const vault: CardRecord[] = [
      {
        id: 'kenrith',
        name: 'Kenrith, the Returned King',
        setCode: 'ELD',
        typeLine: 'Legendary Creature — Human Noble',
        manaCost: '{4}{W}',
        cmc: 5,
        colors: ['W'],
        colorIdentity: [], // Missing colorIdentity -> must still be detected via oracleText symbols!
        oracleText: '{3}{U}: Target player draws a card. {4}{B}: Put target creature card from a graveyard onto the battlefield.',
        foil: false,
        condition: 'NM',
        qty: 1,
        priceEur: 2,
        albumId: 'album_main',
        addedAt: Date.now(),
      },
    ];
    const suggestions = findVaultSuggestionsForNeed(monoWhiteDeck, vault, { role: 'draw' });
    assert.equal(suggestions.some((s) => s.name === 'Kenrith, the Returned King'), false);

    // Combo signature includes card qty
    const d1 = makeDeck({ id: 'sig_d', mainboard: [makeCard({ name: 'Sol Ring', qty: 1 })] });
    const d2 = makeDeck({ id: 'sig_d', mainboard: [makeCard({ name: 'Sol Ring', qty: 2 })] });
    assert.notEqual(getDeckComboSignature(d1), getDeckComboSignature(d2));

    // Curated Ghave + Ashnod's Altar + Cathars' Crusade combo accurately reports ETB/death loop (not false infinite mana)
    const origFetch = globalThis.fetch;
    globalThis.fetch = (async () => {
      throw new Error('offline');
    }) as typeof fetch;
    try {
      const ghaveDeck = makeDeck({
        id: 'ghave_test',
        commander: makeCard({ name: 'Ghave, Guru of Spores', colorIdentity: ['W', 'B', 'G'], isCommander: true }),
        mainboard: [
          makeCard({ name: "Ashnod's Altar" }),
          makeCard({ name: "Cathars' Crusade" }),
        ],
      });
      const res = await findDeckCombosSpellbook(ghaveDeck, true);
      const combo = res.included.find((c) => c.id === 'loc_ghave_ashnod');
      assert.ok(combo, 'Expected curated Ghave combo match');
      assert.equal(combo.results.some((r) => /mana infinito/i.test(r)), false);
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  it('enforces Worker Interactions API (store:false, Api-Revision), email_verified 403, KV persistent rate limit, daily quota, and HSTS', async () => {
    const origFetch = globalThis.fetch;
    const { token: verifiedToken, jwk: jwkOk } = await createSignedFirebaseJwt({ email_verified: true, sub: 'uid_kv_test' });
    const { token: unverifiedToken, jwk: jwkUnver } = await createSignedFirebaseJwt({ email_verified: false, sub: 'uid_unverified' });

    const kvMap = new Map<string, string>();
    const mockKv = {
      get: async (k: string) => kvMap.get(k) ?? null,
      put: async (k: string, v: string) => {
        kvMap.set(k, v);
      },
    };

    let capturedGeminiUrl = '';
    let capturedHeaders: Record<string, string> = {};
    let capturedBody: Record<string, unknown> = {};

    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('securetoken@system.gserviceaccount.com')) {
        return new Response(JSON.stringify({ keys: [jwkOk, jwkUnver] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.includes('generativelanguage.googleapis.com/v1/interactions')) {
        capturedGeminiUrl = url;
        capturedHeaders = (init?.headers || {}) as Record<string, string>;
        capturedBody = JSON.parse(String(init?.body || '{}'));
        return new Response(
          JSON.stringify({
            steps: [
              {
                type: 'model_output',
                content: [
                  {
                    type: 'text',
                    text: JSON.stringify({
                      verdict: 'Ottimo mazzo',
                      strategySummary: 'Sinergia solida',
                      strengths: ['Ramp veloce'],
                      weaknesses: ['Poche rimozioni'],
                      swaps: [],
                    }),
                  },
                ],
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
        GEMINI_API_KEY: 'test-server-secret',
        AI_DAILY_LIMIT: '1',
        RATE_LIMIT_KV: mockKv,
      };

      // 1. Unverified email -> 403 EMAIL_NOT_VERIFIED
      const reqUnver = new Request('https://arcanevault.example/api/ai/deck-review', {
        method: 'POST',
        headers: {
          Origin: 'https://arcanevault.example',
          Authorization: `Bearer ${unverifiedToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ deck: { name: 'Test', format: 'Commander', cards: ['1x Sol Ring'] } }),
      });
      const resUnver = await worker.fetch(reqUnver, env);
      assert.equal(resUnver.status, 403);
      const unverJson = (await resUnver.json()) as { error?: string };
      assert.equal(unverJson.error, 'EMAIL_NOT_VERIFIED');
      assert.ok(resUnver.headers.get('Strict-Transport-Security')?.includes('max-age=31536000'));

      // 2. Verified email -> 200 via Gemini Interactions API (store: false, no temperature)
      const reqOk = new Request('https://arcanevault.example/api/ai/deck-review', {
        method: 'POST',
        headers: {
          Origin: 'https://arcanevault.example',
          Authorization: `Bearer ${verifiedToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ deck: { name: 'Test', format: 'Commander', cards: ['1x Sol Ring'] } }),
      });
      const resOk = await worker.fetch(reqOk, env);
      assert.equal(resOk.status, 200);
      assert.equal(capturedGeminiUrl, 'https://generativelanguage.googleapis.com/v1/interactions');
      assert.equal(capturedHeaders['Api-Revision'], '2026-05-20');
      assert.equal(capturedBody.store, false);
      assert.equal(capturedBody.model, 'gemini-4-hydrogen');
      const genCfg = (capturedBody.generation_config as Record<string, unknown>) || {};
      assert.equal('temperature' in genCfg, false);
      assert.equal(genCfg.thinking_level, 'medium');
      assert.equal(genCfg.max_output_tokens, 65536);
      assert.equal(resOk.headers.get('X-RateLimit-Remaining'), '0');
      assert.ok(kvMap.size > 0, 'Expected Cloudflare KV buckets to be persisted');

      // 3. Second call same day hits AI_DAILY_LIMIT=1 -> 429
      const reqOver = new Request('https://arcanevault.example/api/ai/deck-review', {
        method: 'POST',
        headers: {
          Origin: 'https://arcanevault.example',
          Authorization: `Bearer ${verifiedToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ deck: { name: 'Test', format: 'Commander', cards: ['1x Sol Ring'] } }),
      });
      const resOver = await worker.fetch(reqOver, env);
      assert.equal(resOver.status, 429);
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  it('enforces GDPR privacy, no localStorage Gemini secret, backup clamping, demo value accuracy, wishlist CN dedup, and maybeboard version diffs', async () => {
    // 1. Gemini key NEVER written to localStorage
    const store = new Map<string, string>();
    (globalThis as Record<string, unknown>).localStorage = {
      get length() { return store.size; },
      key: (i: number) => Array.from(store.keys())[i] ?? null,
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => { store.set(k, String(v)); },
      removeItem: (k: string) => { store.delete(k); },
      clear: () => { store.clear(); },
    };
    setLocalGeminiKey('secret-ephemeral-key');
    assert.equal(getLocalGeminiKey(), 'secret-ephemeral-key');
    assert.equal(store.has('arcane_vault_gemini_api_key'), false);
    clearLocalGeminiKey();
    assert.equal(getLocalGeminiKey(), '');

    // 2. Telemetry opt-in is OFF by default
    setTelemetryConsentRuntime(false);
    assert.equal(isTelemetryConsentEnabled(), false);

    // 3. Backup normalization clamps array & string lengths to firestore.rules limits
    const hugeBackup = normalizeBackupOrV1Data(
      {
        meta: {
          albums: Array.from({ length: 150 }, (_, i) => ({ id: `a_${i}`, name: `Album ${i}` })),
          valueHistory: Array.from({ length: 420 }, (_, i) => ({ date: `2026-01-${i}`, totalValue: 10, totalCards: 5 })),
        },
        decks: [
          {
            id: 'd1',
            name: 'Big Deck',
            description: 'X'.repeat(5000),
            mainboard: Array.from({ length: 600 }, (_, i) => ({ name: `Card ${i}`, qty: 1 })),
          },
        ],
      },
      DEFAULT_PROFILE_META()
    );
    assert.equal(hugeBackup.meta.albums.length, 100);
    assert.equal(hugeBackup.meta.valueHistory.length, 365);
    assert.equal(hugeBackup.decks[0].description?.length, 4000);
    assert.equal(hugeBackup.decks[0].mainboard.length, 500);

    // 4. Demo seed latest valueHistory matches sum of demo cards exactly
    const seed = createDemoSeed();
    const expectedSum = Number(
      seed.collection.reduce((s, c) => s + c.priceEur * c.qty, 0).toFixed(2)
    );
    const latestHist = seed.meta.valueHistory[seed.meta.valueHistory.length - 1];
    assert.equal(latestHist.totalValue, expectedSum);
    assert.equal(seed.meta.telemetryConsent, false);

    // 5. Wishlist dedup preserves distinct collectorNumber printings & saveDeckVersion tracks maybeboard
    const prevState = useVaultStore.getState();
    try {
      useVaultStore.getState().enterDemoMode();
      useVaultStore.setState({ wishlist: [] });
      await useVaultStore.getState().addWishlistItem({
        name: 'Sol Ring',
        setCode: 'CMM',
        collectorNumber: '410',
        qty: 1,
        priceEur: 1.5,
        wishlistId: 'wish_main',
      });
      await useVaultStore.getState().addWishlistItem({
        name: 'Sol Ring',
        setCode: 'CMM',
        collectorNumber: '703',
        qty: 1,
        priceEur: 12.0,
        wishlistId: 'wish_main',
      });
      assert.equal(useVaultStore.getState().wishlist.length, 2);

      const deck = await useVaultStore.getState().createDeck({
        name: 'Maybeboard Diff',
        format: 'Commander',
        mainboard: [makeCard({ name: 'Sol Ring' })],
        sideboard: [],
        maybeboard: [],
      });
      await useVaultStore.getState().saveDeckVersion(deck.id, 'v1');
      await useVaultStore.getState().saveDeck({
        ...useVaultStore.getState().decks.find((d) => d.id === deck.id)!,
        maybeboard: [makeCard({ name: 'Rhystic Study' })],
      });
      await useVaultStore.getState().saveDeckVersion(deck.id, 'v2');
      const v2 = useVaultStore.getState().decks.find((d) => d.id === deck.id)!.versions![0];
      assert.ok(v2.summary?.added.some((line) => line.includes('[MB]') && line.includes('Rhystic Study')));
    } finally {
      useVaultStore.setState(prevState);
    }
  });

  it('verifies static official publication artifacts (firestore.rules, _headers, manifest, sw.js, robots.txt)', () => {
    const root = process.cwd();
    const rules = fs.readFileSync(path.join(root, 'firestore.rules'), 'utf8');
    assert.equal(/@gmail\.com/i.test(rules), false, 'Personal email must not appear in firestore.rules');
    assert.ok(rules.includes('request.auth.token.admin == true'));
    assert.ok(rules.includes('expireAt'));
    assert.match(rules, /match \/users\/\{userId\}\/meta\/profile[\s\S]*allow delete: if isOwner\(userId\)/);
    assert.match(rules, /match \/user_presence\/\{userId\}[\s\S]*allow delete: if isOwner\(userId\) \|\| isAdmin\(\)/);

    const headers = fs.readFileSync(path.join(root, 'public/_headers'), 'utf8');
    assert.ok(headers.includes('Strict-Transport-Security:'));
    assert.ok(headers.includes('X-Robots-Tag: noindex, nofollow, noarchive, nosnippet, noimageindex'));
    assert.ok(headers.includes('! Cache-Control'));
    assert.ok(headers.includes('Cache-Control: no-cache, no-store, must-revalidate'));

    const manifest = JSON.parse(fs.readFileSync(path.join(root, 'public/manifest.webmanifest'), 'utf8'));
    assert.equal(manifest.lang, 'it');
    assert.ok(manifest.icons.some((i: { sizes?: string; purpose?: string }) => i.sizes === '192x192' && i.purpose === 'any'));
    assert.ok(manifest.icons.some((i: { sizes?: string; purpose?: string }) => i.sizes === '512x512' && i.purpose === 'maskable'));
    assert.equal(manifest.icons.some((i: { purpose?: string }) => i.purpose === 'any maskable'), false);

    const sw = fs.readFileSync(path.join(root, 'public/sw.js'), 'utf8');
    assert.ok(sw.includes("url.pathname.startsWith('/api/')"));
    assert.ok(sw.includes("url.pathname.startsWith('/__/')"));

    const robots = fs.readFileSync(path.join(root, 'public/robots.txt'), 'utf8');
    assert.ok(robots.includes('Disallow: /api/'));
    assert.ok(robots.includes('User-agent: GPTBot'));
    assert.ok(robots.includes('Disallow: /'));

    for (const png of ['icon-192.png', 'icon-512.png', 'icon-maskable-512.png', 'apple-touch-icon.png', 'og-image.png']) {
      const stat = fs.statSync(path.join(root, 'public', png));
      assert.ok(stat.size > 500, `Expected non-empty PNG asset public/${png}`);
    }
  });
});

describe('20. Complete Delisting, Worker Hardening, Firestore Sanitization & Stability', () => {
  it('enforces complete delisting across sitemap, HTML, headers, firebase.json, and all Worker responses', async () => {
    const root = process.cwd();
    assert.equal(fs.existsSync(path.join(root, 'public/sitemap.xml')), false, 'public/sitemap.xml must be deleted');

    const indexHtml = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
    assert.ok(indexHtml.includes('name="robots" content="noindex, nofollow, noarchive, nosnippet, noimageindex"'));
    assert.ok(indexHtml.includes('name="googlebot" content="noindex, nofollow, noarchive, nosnippet, noimageindex"'));
    assert.equal(indexHtml.includes('rel="canonical"'), false, 'canonical must be removed while delisted');
    assert.equal(indexHtml.includes('og:url'), false, 'OpenGraph discovery tags must be removed while delisted');

    const fbJson = fs.readFileSync(path.join(root, 'firebase.json'), 'utf8');
    assert.ok(fbJson.includes('noindex, nofollow, noarchive, nosnippet, noimageindex'));

    // Worker /sitemap.xml must return 410 Gone with X-Robots-Tag even when ASSETS binding is present
    const sitemapRes = await worker.fetch(
      new Request('https://arcanevault.example/sitemap.xml', { method: 'GET' }),
      { ASSETS: { fetch: async () => new Response('<html>SPA</html>', { status: 200 }) } }
    );
    assert.equal(sitemapRes.status, 410);
    assert.ok(sitemapRes.headers.get('X-Robots-Tag')?.includes('noindex, nofollow, noarchive'));

    // Every Worker response (200 status, 403 origin, 404 unknown, 405 method, 204 OPTIONS, 500 unhandled) must emit X-Robots-Tag
    const statusRes = await worker.fetch(
      new Request('https://arcanevault.example/api/ai/status', {
        method: 'GET',
        headers: { Origin: 'https://arcanevault.example' },
      }),
      {}
    );
    assert.ok(statusRes.headers.get('X-Robots-Tag')?.includes('noindex, nofollow, noarchive'));
    const statusBody = (await statusRes.json()) as Record<string, unknown>;
    assert.equal('model' in statusBody, false, 'Unauthenticated /api/ai/status must not expose internal model names');

    const forbiddenRes = await worker.fetch(
      new Request('https://arcanevault.example/api/ai/deck-review', {
        method: 'POST',
        headers: { Origin: 'https://evil.example' },
      }),
      {}
    );
    assert.equal(forbiddenRes.status, 403);
    assert.ok(forbiddenRes.headers.get('X-Robots-Tag')?.includes('noindex, nofollow, noarchive'));

    const notFoundRes = await worker.fetch(
      new Request('https://arcanevault.example/api/does-not-exist', {
        method: 'GET',
        headers: { Origin: 'https://arcanevault.example' },
      }),
      {}
    );
    assert.equal(notFoundRes.status, 404);
    assert.ok(notFoundRes.headers.get('X-Robots-Tag')?.includes('noindex, nofollow, noarchive'));

    const errorBoundaryRes = await worker.fetch(
      new Request('https://arcanevault.example/app', { method: 'GET' }),
      {
        ASSETS: {
          fetch: async () => {
            throw new Error('simulated assets failure');
          },
        },
      }
    );
    assert.equal(errorBoundaryRes.status, 500);
    assert.ok(errorBoundaryRes.headers.get('X-Robots-Tag')?.includes('noindex, nofollow, noarchive'));
  });

  it('prevents Worker KV quota burn on 400 errors, uses 1 KV write per valid AI call, fails closed without FIREBASE_PROJECT_ID, and proxies /__/auth/*', async () => {
    const origFetch = globalThis.fetch;
    const { token, jwk } = await createSignedFirebaseJwt({ email_verified: true, sub: 'uid_quota_guard' });
    let kvPuts = 0;
    const kvMap = new Map<string, string>();
    const mockKv = {
      get: async (k: string) => kvMap.get(k) ?? null,
      put: async (k: string, v: string) => {
        kvPuts++;
        kvMap.set(k, v);
      },
    };

    let proxiedAuthUrl = '';
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('securetoken@system.gserviceaccount.com')) {
        return new Response(JSON.stringify({ keys: [jwk] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.includes('generativelanguage.googleapis.com/v1/interactions')) {
        return new Response(
          JSON.stringify({
            steps: [
              {
                type: 'model_output',
                content: [
                  {
                    type: 'text',
                    text: JSON.stringify({
                      verdict: 'Ok',
                      strategySummary: 'Solid',
                      strengths: ['A'],
                      weaknesses: ['B'],
                      swaps: [],
                    }),
                  },
                ],
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (url.includes('.firebaseapp.com/__/auth/')) {
        proxiedAuthUrl = url;
        return new Response('<html>auth handler</html>', {
          status: 200,
          headers: { 'Content-Type': 'text/html' },
        });
      }
      return new Response('{}', { status: 404 });
    }) as typeof fetch;

    try {
      // 1. Fail-closed when FIREBASE_PROJECT_ID is omitted (no legacy project fallback)
      const noProjRes = await worker.fetch(
        new Request('https://arcanevault.example/api/ai/deck-review', {
          method: 'POST',
          headers: {
            Origin: 'https://arcanevault.example',
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ deck: { cards: ['1x Sol Ring'] } }),
        }),
        { GEMINI_API_KEY: 'secret', RATE_LIMIT_KV: mockKv }
      );
      assert.equal(noProjRes.status, 503);
      assert.equal(kvPuts, 0);

      const env = {
        FIREBASE_PROJECT_ID: 'prod-vault-project',
        GEMINI_API_KEY: 'secret',
        AI_DAILY_LIMIT: '1',
        RATE_LIMIT_KV: mockKv,
      };

      // 2. Malformed JSON (400) must NOT burn daily KV quota
      const badJsonRes = await worker.fetch(
        new Request('https://arcanevault.example/api/ai/deck-review', {
          method: 'POST',
          headers: {
            Origin: 'https://arcanevault.example',
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/json',
          },
          body: '{broken-json',
        }),
        env
      );
      assert.equal(badJsonRes.status, 400);
      assert.equal(kvPuts, 0, 'Malformed 400 request must not write to KV or consume daily quota');

      // 3. Valid call succeeds and performs EXACTLY 1 KV write (not 4)
      const okRes = await worker.fetch(
        new Request('https://arcanevault.example/api/ai/deck-review', {
          method: 'POST',
          headers: {
            Origin: 'https://arcanevault.example',
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ deck: { name: 'Deck', format: 'Commander', cards: ['1x Sol Ring'] } }),
        }),
        env
      );
      assert.equal(okRes.status, 200);
      assert.equal(kvPuts, 1, 'Expected exactly 1 KV write per valid AI request');

      // 4. Same-origin /__/auth/* reverse proxy forwards to configured firebaseapp.com with X-Robots-Tag
      const authProxyRes = await worker.fetch(
        new Request('https://arcanevault.example/__/auth/handler?state=abc', { method: 'GET' }),
        { FIREBASE_PROJECT_ID: 'arcane-vault-prod' }
      );
      assert.equal(authProxyRes.status, 200);
      assert.equal(proxiedAuthUrl, 'https://arcane-vault-prod.firebaseapp.com/__/auth/handler?state=abc');
      assert.ok(authProxyRes.headers.get('X-Robots-Tag')?.includes('noindex, nofollow, noarchive'));
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  it('clamps Card/Wishlist/Deck fields to firestore.rules bounds (including Infinity), preserves FieldValue in stripUndefined, and verifies hardened rules/CSS/SW', () => {
    const root = process.cwd();
    const clampedCard = sanitizeCardForFirestore({
      id: 'bad/id',
      name: 'X'.repeat(300),
      setCode: 'cmm',
      foil: false,
      condition: 'NM',
      qty: 50000,
      priceEur: Infinity,
      initialPrice: Number('1e309'),
      cmc: Infinity,
      image: 'http://insecure.example/img.png',
      notes: 'N'.repeat(3000),
      tags: Array.from({ length: 80 }, (_, i) => `tag_${i}`),
      albumId: 'album_main',
      addedAt: Date.now(),
    });
    assert.equal(clampedCard.name.length, 200);
    assert.equal(clampedCard.qty, 9999);
    assert.equal(clampedCard.priceEur, 0);
    assert.equal(clampedCard.initialPrice, undefined);
    assert.equal(clampedCard.cmc, undefined);
    assert.equal(clampedCard.image, undefined);
    assert.equal(clampedCard.notes?.length, 2000);
    assert.equal(clampedCard.tags?.length, 50);

    const clampedWish = sanitizeWishlistForFirestore({
      id: 'w1',
      name: 'Y'.repeat(250),
      qty: 99999,
      priceEur: 99_999_999,
      targetPriceEur: Infinity,
      wishlistId: 'wish_main',
      notes: 'M'.repeat(2500),
      addedAt: Date.now(),
    });
    assert.equal(clampedWish.name.length, 200);
    assert.equal(clampedWish.qty, 9999);
    assert.equal(clampedWish.priceEur, 10_000_000);
    assert.equal(clampedWish.targetPriceEur, undefined);
    assert.equal(clampedWish.notes?.length, 2000);

    const clampedDeck = sanitizeDeckForFirestore(
      makeDeck({
        name: 'D'.repeat(200),
        description: 'Z'.repeat(5000),
        coverImage: 'http://cleartext.example/a.jpg',
        mainboard: Array.from({ length: 550 }, (_, i) => makeCard({ id: `c_${i}`, name: `Card ${i}`, qty: 5000 })),
      })
    );
    assert.equal(clampedDeck.name.length, 150);
    assert.equal(clampedDeck.description?.length, 4000);
    assert.equal(clampedDeck.coverImage, undefined);
    assert.equal(clampedDeck.mainboard.length, 500);
    assert.equal(clampedDeck.mainboard[0].qty, 999);

    // stripUndefined preserves non-plain class instances (e.g. Firestore FieldValue / serverTimestamp)
    class FakeFieldValue {
      _methodName = 'serverTimestamp';
    }
    const sentinel = new FakeFieldValue();
    const cleaned = stripUndefined({ updatedAt: sentinel, dropMe: undefined });
    assert.equal(cleaned.updatedAt, sentinel);
    assert.equal('dropMe' in cleaned, false);

    // Vault suggestion dedup merges oracleText and image instead of dropping one
    const monoWhite = makeDeck({
      format: 'Commander',
      colorIdentity: ['W'],
      commander: makeCard({ name: 'Giada, Font of Hope', colorIdentity: ['W'], isCommander: true }),
      mainboard: [],
    });
    const dupVault: CardRecord[] = [
      {
        id: 'v1',
        name: 'Swords to Plowshares',
        setCode: 'CMR',
        typeLine: 'Instant',
        manaCost: '{W}',
        cmc: 1,
        colors: ['W'],
        colorIdentity: ['W'],
        oracleText: 'Exile target creature. Its controller gains life equal to its power.',
        image: undefined,
        foil: false,
        condition: 'NM',
        qty: 1,
        priceEur: 1,
        albumId: 'album_main',
        addedAt: Date.now(),
      },
      {
        id: 'v2',
        name: 'Swords to Plowshares',
        setCode: 'ICE',
        typeLine: 'Instant',
        manaCost: '{W}',
        cmc: 1,
        colors: ['W'],
        colorIdentity: ['W'],
        oracleText: '',
        image: 'https://cards.scryfall.io/normal/front/s/t/stp.jpg',
        foil: false,
        condition: 'NM',
        qty: 2,
        priceEur: 1,
        albumId: 'album_main',
        addedAt: Date.now(),
      },
    ];
    const remSuggestions = findVaultSuggestionsForNeed(monoWhite, dupVault, { role: 'removal' });
    const stp = remSuggestions.find((x) => x.name === 'Swords to Plowshares');
    assert.ok(stp, 'Merged duplicate card must retain oracleText to match removal role');
    assert.equal(stp.image, 'https://cards.scryfall.io/normal/front/s/t/stp.jpg');
    assert.equal(stp.ownedQty, 3);

    // Verify hardened firestore.rules, CSS layer override fix, and Service Worker offline fallback
    const rules = fs.readFileSync(path.join(root, 'firestore.rules'), 'utf8');
    assert.ok(rules.includes('affectedKeys().hasOnly(profileMetaAllowedKeys())'));
    assert.ok(rules.includes('isValidOptionalHttpsUrl'));
    assert.equal(rules.includes('https?://'), false, 'Cleartext http:// URL regex must not remain in firestore.rules');
    assert.match(rules, /isValidActivityLog[\s\S]*'expireAt'[\s\S]*data\.expireAt is timestamp/);
    assert.equal(rules.includes("!('expireAt' in data)"), false, 'activity_logs.expireAt must be mandatory');

    const css = fs.readFileSync(path.join(root, 'src/index.css'), 'utf8');
    assert.ok(css.includes('.av-hit-expand:not(.absolute):not(.fixed)'));

    const sw = fs.readFileSync(path.join(root, 'public/sw.js'), 'utf8');
    assert.ok(sw.includes('status: 503'), 'Service Worker must return valid offline Response fallback');
  });
});

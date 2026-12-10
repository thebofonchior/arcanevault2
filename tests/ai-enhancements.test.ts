import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { webcrypto } from 'node:crypto';

import {
  extractDeckSynergyProfile,
  scoreCardSynergyWithProfile,
} from '../src/lib/deckSynergy';
import {
  buildScryfallSuggestionQuery,
  findVaultSuggestionsForNeed,
} from '../src/lib/deckSuggestions';
import {
  buildCompactAiDeckPayload,
  extractInteractionsJsonText,
  runAiDeckReview,
  simulateSwapsImpact,
  verifySwapsWithScryfall,
  resetAiBaseUrlCache,
  type VerifiedAiSwap,
} from '../src/lib/aiDeckCoach';
import {
  generateVerifiedAiDeck,
  getDefaultSlotsForFormat,
  refineDraftDeckWithAi,
} from '../src/lib/aiDeckWizard';
import {
  computeDeckPlayabilityReport,
  evaluateCommanderBracket,
} from '../src/lib/analytics';
import { computeDeckBalanceReport } from '../src/lib/deckBalance';
import type { CardRecord, DeckCard, DeckRecord } from '../types/mtg';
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
    id: overrides.id || 'deck_ai_enh_test',
    name: overrides.name || 'Edgar Vampires',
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

async function createSignedJwt(sub = 'uid_ai_enh_user') {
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
    sub,
    email: 'tester@example.com',
    email_verified: true,
    iat: nowSec - 10,
    auth_time: nowSec - 10,
    exp: nowSec + 3600,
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

describe('21. AI Assistant Enhancements (A + B + C, Free-Tier Safe)', () => {
  it('profiles tribal & mechanical synergies accurately and boosts synergistic Vault & Scryfall Level 2 suggestions', () => {
    const edgarDeck = makeDeck({
      name: 'Edgar Markov Aristocrats',
      commander: makeCard({
        name: 'Edgar Markov',
        typeLine: 'Legendary Creature — Vampire Knight',
        manaCost: '{3}{R}{W}{B}',
        cmc: 6,
        colorIdentity: ['W', 'B', 'R'],
        oracleText:
          'Eminence — Whenever you cast another Vampire spell, if Edgar Markov is in the command zone or on the battlefield, create a 1/1 black Vampire creature token. Whenever Edgar Markov attacks, put a +1/+1 counter on each Vampire you control.',
        isCommander: true,
      }),
      mainboard: [
        makeCard({
          name: 'Blood Artist',
          typeLine: 'Creature — Vampire',
          manaCost: '{1}{B}',
          cmc: 2,
          colorIdentity: ['B'],
          oracleText: 'Whenever Blood Artist or another creature dies, target player loses 1 life and you gain 1 life.',
        }),
        makeCard({
          name: 'Viscera Seer',
          typeLine: 'Creature — Vampire Wizard',
          manaCost: '{B}',
          cmc: 1,
          colorIdentity: ['B'],
          oracleText: 'Sacrifice a creature: Scry 1.',
        }),
      ],
    });

    const profile = extractDeckSynergyProfile(edgarDeck);
    assert.ok(profile.primaryTribes.includes('Vampire'), `Expected Vampire tribe, got ${profile.primaryTribes}`);
    assert.ok(
      profile.themes.some((t) => t.key === 'tokens' || t.key === 'aristocrats' || t.key === 'counters'),
      'Expected token/aristocrats/counters theme'
    );

    // Synergy scoring: Twilight Prophet (Vampire draw) must outrank expensive generic off-theme draw
    const vault: CardRecord[] = [
      {
        id: 'v_generic',
        name: 'Phyrexian Arena',
        setCode: 'ONE',
        typeLine: 'Enchantment',
        manaCost: '{1}{B}{B}',
        cmc: 3,
        colors: ['B'],
        colorIdentity: ['B'],
        rarity: 'rare',
        oracleText: 'At the beginning of your upkeep, you draw a card and you lose 1 life.',
        legalities: { commander: 'legal' },
        foil: false,
        condition: 'NM',
        qty: 1,
        priceEur: 12,
        albumId: 'a1',
        addedAt: Date.now(),
      },
      {
        id: 'v_vampire_draw',
        name: 'Champion of Dusk',
        setCode: 'LCC',
        typeLine: 'Creature — Vampire Knight',
        manaCost: '{3}{B}{B}',
        cmc: 5,
        colors: ['B'],
        colorIdentity: ['B'],
        rarity: 'rare',
        oracleText: 'When Champion of Dusk enters, you draw X cards and you lose X life, where X is the number of Vampires you control.',
        legalities: { commander: 'legal' },
        foil: false,
        condition: 'NM',
        qty: 1,
        priceEur: 0.4,
        albumId: 'a1',
        addedAt: Date.now(),
      },
    ];

    const synMatch = scoreCardSynergyWithProfile(vault[1], profile);
    assert.ok(synMatch.score >= 14, `Expected strong tribal synergy score, got ${synMatch.score}`);

    const vaultSuggestions = findVaultSuggestionsForNeed(edgarDeck, vault, { role: 'draw' });
    assert.equal(vaultSuggestions[0]?.name, 'Champion of Dusk');
    assert.ok(vaultSuggestions[0]?.synergyTags?.some((t) => t.includes('Vampire')));

    // Synergy Scryfall query includes vampire clause
    const q = buildScryfallSuggestionQuery(edgarDeck, { role: 'draw' }, 5, { synergyMode: true });
    assert.ok(q.synergyPrimary?.includes('t:vampire'), `Expected vampire Scryfall query, got ${q.synergyPrimary}`);
    assert.ok(q.synergyPrimary?.includes('eur<=5'));
  });

  it('builds rich Coach payload, verifies budget/Bracket/combo/lock warnings, and simulates accurate Before/After impact', async () => {
    const deck = makeDeck({
      format: 'Commander',
      commander: makeCard({
        name: 'Vito, Thorn of the Dusk Rose',
        typeLine: 'Legendary Creature — Vampire Cleric',
        manaCost: '{2}{B}',
        cmc: 3,
        colorIdentity: ['B'],
        oracleText: 'Whenever you gain life, target opponent loses that much life. {3}{B}{B}: Creatures you control gain lifelink until end of turn.',
        isCommander: true,
      }),
      mainboard: [
        makeCard({
          name: 'Exquisite Blood',
          typeLine: 'Enchantment',
          manaCost: '{4}{B}',
          cmc: 5,
          colorIdentity: ['B'],
          oracleText: 'Whenever an opponent loses life, you gain that much life.',
          priceEur: 25,
        }),
        makeCard({
          name: 'Overcosted Beater',
          typeLine: 'Creature — Demon',
          manaCost: '{5}{B}{B}',
          cmc: 7,
          colorIdentity: ['B'],
          oracleText: 'Flying',
          priceEur: 0.2,
        }),
        ...Array.from({ length: 34 }, (_, i) =>
          makeCard({
            id: `swamp_${i}`,
            name: 'Swamp',
            typeLine: 'Basic Land — Swamp',
            cmc: 0,
            manaCost: '',
            colorIdentity: ['B'],
            producedMana: ['B'],
          })
        ),
      ],
    });

    const play = computeDeckPlayabilityReport(deck);
    const gcSet = new Set(['demonic tutor', 'rhystic study']);
    const bracket = evaluateCommanderBracket(deck, gcSet);
    const balance = computeDeckBalanceReport(deck, {
      archetype: 'midrange',
      playabilityReport: play,
      bracketReport: bracket,
    });

    const comboScan = {
      included: [
        {
          id: 'c1',
          cards: [
            { name: 'Vito, Thorn of the Dusk Rose', inDeck: true },
            { name: 'Exquisite Blood', inDeck: true },
          ],
          missingCards: [],
          identity: ['B'],
          results: ['Drain infinito'],
          steps: 'Loop',
          bracketInfo: {
            code: 'S' as const,
            tagName: 'Spicy',
            minBracket: 3 as const,
            allowedBrackets: [3, 4, 5] as Array<1 | 2 | 3 | 4 | 5>,
            allowedLabel: 'Bracket 3–5',
            badgeLabel: 'Bracket 3–5',
            description: '',
            tone: 'orange' as const,
          },
          url: 'https://commanderspellbook.com',
        },
      ],
      almostIncluded: [],
      scannedAt: Date.now(),
      source: 'local-fallback' as const,
    };

    const payload = buildCompactAiDeckPayload(deck, [], balance, play, bracket, {
      goal: 'bracket',
      archetype: 'midrange',
      analysisMode: 'deep',
      targetBracket: 2,
      preferVault: true,
      budgetMaxEur: 5,
      userNotes: 'Mantieni tema Vampiri',
      lockedCardNames: ['Exquisite Blood'],
      comboScan,
      gcSet,
    });

    assert.ok(payload.deck.commander?.includes('Whenever you gain life'));
    assert.ok(payload.playabilitySummary.totalLands === 34);
    assert.ok(payload.combosSummary?.included.length === 1);
    assert.deepEqual(payload.lockedCards, ['Exquisite Blood']);
    assert.equal(payload.analysisMode, 'deep');

    // Verify swaps with mocked Scryfall batch: Demonic Tutor is GC & >€5, Exquisite Blood is locked + combo piece
    const origFetch = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/cards/collection')) {
        return new Response(
          JSON.stringify({
            data: [
              {
                id: 'dt-id',
                name: 'Demonic Tutor',
                set: 'cmm',
                set_name: 'CMM',
                collector_number: '150',
                rarity: 'rare',
                type_line: 'Sorcery',
                mana_cost: '{1}{B}',
                cmc: 2,
                colors: ['B'],
                color_identity: ['B'],
                oracle_text: 'Search your library for a card, put that card into your hand, then shuffle.',
                legalities: { commander: 'legal' },
                prices: { eur: '35.00' },
              },
              {
                id: 'sign-id',
                name: 'Sign in Blood',
                set: 'sta',
                set_name: 'STA',
                collector_number: '32',
                rarity: 'uncommon',
                type_line: 'Sorcery',
                mana_cost: '{B}{B}',
                cmc: 2,
                colors: ['B'],
                color_identity: ['B'],
                oracle_text: 'Target player draws two cards and loses 2 life.',
                legalities: { commander: 'legal' },
                prices: { eur: '0.60' },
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
          {
            cut: 'Exquisite Blood',
            add: 'Demonic Tutor',
            category: 'Tutore',
            priority: 'alta',
            reason: 'Trova qualsiasi carta',
          },
          {
            cut: 'Overcosted Beater',
            add: 'Sign in Blood',
            category: 'Pescata',
            priority: 'alta',
            reason: 'Abbassa la curva e aggiunge pescata',
          },
        ],
        { priceSource: 'hybrid', usdToEurRate: 0.92, autoSyncEnabled: true, currency: 'EUR' },
        {
          budgetMaxEur: 5,
          goal: 'bracket',
          targetBracket: 2,
          currentBracket: 2,
          existingGameChangers: [],
          gcSet,
          comboScan,
          lockedCardNames: ['Exquisite Blood'],
        }
      );

      const dtSwap = verified.find((s) => s.addName === 'Demonic Tutor');
      assert.ok(dtSwap?.budgetWarning, 'Expected budget warning on €35 Demonic Tutor');
      assert.ok(dtSwap?.bracketWarning, 'Expected Bracket 2 Game Changer warning on Demonic Tutor');
      assert.ok(dtSwap?.lockedWarning, 'Expected locked card warning on Exquisite Blood');
      assert.ok(dtSwap?.comboWarning, 'Expected combo break warning on Exquisite Blood');

      // Clean swap (Sign in Blood) should sort ahead of warned swap and lower avgCmc in Before/After simulation!
      assert.equal(verified[0]?.addName, 'Sign in Blood');
      const sim = simulateSwapsImpact(deck, [verified[0] as VerifiedAiSwap], {
        archetype: 'midrange',
        playabilityBefore: play,
        balanceBefore: balance,
        bracketBefore: bracket,
        gcSet,
        comboScan,
      });
      assert.equal(sim.appliedCount, 1);
      assert.ok(sim.avgCmcAfter < sim.avgCmcBefore, `Expected avgCmc drop: ${sim.avgCmcBefore} -> ${sim.avgCmcAfter}`);
      assert.equal(sim.estimatedOutOfPocketEur, 0.6);
      assert.ok(sim.roleDeltas.some((d) => d.key === 'draw' && d.delta === 1));
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  it('runs Worker Deep Mode Retrieval-First + SSE Streaming + Verify-and-Repair with 1 KV write and dynamic cut enum', async () => {
    const origFetch = globalThis.fetch;
    const { token, jwk } = await createSignedJwt('uid_deep_sse');
    let kvWrites = 0;
    const kvStore = new Map<string, string>();
    const mockKv = {
      get: async (k: string) => kvStore.get(k) ?? null,
      put: async (k: string, v: string) => {
        kvWrites++;
        kvStore.set(k, v);
      },
    };

    const geminiRequests: Array<Record<string, unknown>> = [];
    const scryfallSearchUrls: string[] = [];

    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('securetoken@system.gserviceaccount.com')) {
        return new Response(JSON.stringify({ keys: [jwk] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.includes('api.scryfall.com/cards/search')) {
        scryfallSearchUrls.push(url);
        return new Response(
          JSON.stringify({
            data: [
              {
                id: 'sf-read',
                name: 'Read the Bones',
                type_line: 'Sorcery',
                mana_cost: '{2}{B}',
                cmc: 3,
                color_identity: ['B'],
                oracle_text: 'Scry 2, then you draw two cards. You lose 2 life.',
                legalities: { commander: 'legal' },
                prices: { eur: '0.25' },
                edhrec_rank: 250,
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (url.includes('api.scryfall.com/cards/collection')) {
        const body = JSON.parse(String(init?.body || '{}')) as { identifiers?: Array<{ name?: string }> };
        const names = (body.identifiers || []).map((x) => x.name);
        const data: Array<Record<string, unknown>> = [];
        for (const n of names) {
          if (n === 'Mana Crypt') {
            data.push({
              id: 'crypt',
              name: 'Mana Crypt',
              type_line: 'Artifact',
              mana_cost: '{0}',
              cmc: 0,
              color_identity: [],
              oracle_text: '{T}: Add {C}{C}.',
              legalities: { commander: 'banned' },
              prices: { eur: '150.00' },
            });
          } else if (n === 'Read the Bones') {
            data.push({
              id: 'rtb',
              name: 'Read the Bones',
              type_line: 'Sorcery',
              mana_cost: '{2}{B}',
              cmc: 3,
              color_identity: ['B'],
              oracle_text: 'Scry 2, then you draw two cards. You lose 2 life.',
              legalities: { commander: 'legal' },
              prices: { eur: '0.25' },
            });
          } else if (n === 'Night\'s Whisper') {
            data.push({
              id: 'nw',
              name: "Night's Whisper",
              type_line: 'Sorcery',
              mana_cost: '{1}{B}',
              cmc: 2,
              color_identity: ['B'],
              oracle_text: 'You draw two cards and you lose 2 life.',
              legalities: { commander: 'legal' },
              prices: { eur: '0.50' },
            });
          }
        }
        return new Response(JSON.stringify({ data }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.includes('generativelanguage.googleapis.com/v1/interactions')) {
        const body = JSON.parse(String(init?.body || '{}')) as Record<string, unknown>;
        geminiRequests.push(body);
        const callIdx = geminiRequests.length;
        // Call 1: Deep Planner
        if (callIdx === 1) {
          return new Response(
            JSON.stringify({
              steps: [
                {
                  type: 'model_output',
                  content: [
                    {
                      type: 'text',
                      text: JSON.stringify({
                        diagnosedGameplan: 'Mono-Black Vampires',
                        priorityGaps: ['Pescata'],
                        weakestCards: ['Bad Demon'],
                        scryfallQueries: [{ purpose: 'Draw', query: 'otag:draw mv<=3' }],
                        lookupCardNames: ["Night's Whisper"],
                      }),
                    },
                  ],
                },
              ],
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }
        // Call 2: Deep Synthesis (intentionally proposes 1 banned card + 1 legal card to trigger Verify-and-Repair!)
        if (callIdx === 2) {
          return new Response(
            JSON.stringify({
              steps: [
                {
                  type: 'model_output',
                  content: [
                    {
                      type: 'text',
                      text: JSON.stringify({
                        verdict: 'Analisi profonda completa',
                        strategySummary: 'Potenzia pescata e curva',
                        detectedGameplan: 'Lifedrain',
                        manabaseAssessment: 'Solida',
                        netRoleDelta: '+2 Pescata',
                        strengths: ['Identità chiara'],
                        weaknesses: ['Poca pescata'],
                        swaps: [
                          {
                            cut: 'Bad Demon',
                            add: 'Mana Crypt', // BANNED -> must be caught & repaired!
                            category: 'Ramp',
                            priority: 'alta',
                            reason: 'Ramp veloce',
                          },
                          {
                            cut: 'Slow Zombie',
                            add: 'Read the Bones', // LEGAL & in budget
                            category: 'Pescata',
                            priority: 'alta',
                            reason: 'Pescata economica',
                          },
                        ],
                      }),
                    },
                  ],
                },
              ],
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }
        // Call 3: Auto-Repair replaces banned Mana Crypt with legal Night's Whisper
        return new Response(
          JSON.stringify({
            steps: [
              {
                type: 'model_output',
                content: [
                  {
                    type: 'text',
                    text: JSON.stringify({
                      replacements: [
                        {
                          cut: 'Bad Demon',
                          add: "Night's Whisper",
                          category: 'Pescata',
                          priority: 'alta',
                          reason: 'Sostituto legale ed economico',
                        },
                      ],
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
        GEMINI_API_KEY: 'test-key',
        AI_DAILY_LIMIT: '10',
        RATE_LIMIT_KV: mockKv,
      };
      const req = new Request('https://arcanevault.example/api/ai/deck-review', {
        method: 'POST',
        headers: {
          Origin: 'https://arcanevault.example',
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
          Accept: 'text/event-stream',
        },
        body: JSON.stringify({
          goal: 'upgrade',
          analysisMode: 'deep',
          budgetMaxEur: 5,
          stream: true,
          lockedCards: ['Protected Vampire'],
          deck: {
            name: 'Vito Test',
            format: 'Commander',
            colorIdentity: ['B'],
            commander: 'Vito, Thorn of the Dusk Rose',
            cards: [
              { name: 'Protected Vampire', qty: 1, cmc: 2 },
              { name: 'Bad Demon', qty: 1, cmc: 7 },
              { name: 'Slow Zombie', qty: 1, cmc: 5 },
            ],
          },
        }),
      });

      const res = await worker.fetch(req, env);
      assert.equal(res.status, 200);
      assert.ok(res.headers.get('Content-Type')?.includes('text/event-stream'));
      assert.ok(res.headers.get('X-Robots-Tag')?.includes('noindex'));

      const sseText = await res.text();
      assert.ok(sseText.includes('event: stage'), 'Expected stage SSE events');
      assert.ok(sseText.includes('event: done'), 'Expected done SSE event');
      assert.equal(kvWrites, 1, 'Deep mode + repair must still consume EXACTLY 1 KV write');

      // Check Scryfall query was safely sandboxed to format + color + budget
      assert.equal(scryfallSearchUrls.length, 1);
      const decodedSfUrl = decodeURIComponent(scryfallSearchUrls[0]);
      assert.ok(decodedSfUrl.includes('f:commander'));
      assert.ok(decodedSfUrl.includes('id<=b'));
      assert.ok(decodedSfUrl.includes('eur<=5'));

      // Check Synthesis call used thinking_level='high' and dynamic cut enum EXCLUDING Protected Vampire!
      const synthCall = geminiRequests[1];
      assert.equal(synthCall.store, false);
      assert.equal((synthCall.generation_config as Record<string, unknown>).thinking_level, 'high');
      const synthSchema = (synthCall.response_format as { schema?: { properties?: { swaps?: { items?: { properties?: { cut?: { enum?: string[] } } } } } } })?.schema;
      const cutEnum = synthSchema?.properties?.swaps?.items?.properties?.cut?.enum || [];
      assert.ok(cutEnum.includes('Bad Demon'));
      assert.equal(cutEnum.includes('Protected Vampire'), false, 'Locked card must be excluded from cut enum');

      // Parse done payload and verify banned Mana Crypt was auto-repaired into Night's Whisper!
      const doneMatch = sseText.match(/event: done\ndata: (.+)\n/);
      assert.ok(doneMatch, 'Expected parseable done SSE payload');
      const doneData = JSON.parse(doneMatch[1]) as {
        review: { swaps: Array<{ add: string }> };
        meta: { repairedCount: number; retrievedCount: number; verifiedOnServer: boolean };
      };
      assert.equal(doneData.meta.repairedCount, 1);
      assert.ok(doneData.meta.retrievedCount >= 2);
      assert.equal(doneData.meta.verifiedOnServer, true);
      assert.equal(doneData.review.swaps.some((s) => s.add === 'Mana Crypt'), false);
      assert.equal(doneData.review.swaps.some((s) => s.add === "Night's Whisper"), true);
      assert.equal(doneData.review.swaps.some((s) => s.add === 'Read the Bones'), true);
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  it('supports /api/ai/swap-reroll and /api/ai/deck-followup endpoints with auth, store:false, and X-Robots-Tag', async () => {
    const origFetch = globalThis.fetch;
    const { token, jwk } = await createSignedJwt('uid_reroll_followup');
    const capturedBodies: Array<Record<string, unknown>> = [];

    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('securetoken@system.gserviceaccount.com')) {
        return new Response(JSON.stringify({ keys: [jwk] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.includes('generativelanguage.googleapis.com/v1/interactions')) {
        const body = JSON.parse(String(init?.body || '{}')) as Record<string, unknown>;
        capturedBodies.push(body);
        if (capturedBodies.length === 1) {
          return new Response(
            JSON.stringify({
              steps: [
                {
                  type: 'model_output',
                  content: [
                    {
                      type: 'text',
                      text: JSON.stringify({
                        note: 'Alternativa economica trovata',
                        swap: {
                          cut: 'Weak Card',
                          add: 'Village Rites',
                          category: 'Pescata',
                          priority: 'alta',
                          reason: 'Pescata a costo 1 sinergica con sacrificio',
                        },
                      }),
                    },
                  ],
                },
              ],
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }
        return new Response(
          JSON.stringify({
            steps: [
              {
                type: 'model_output',
                content: [
                  {
                    type: 'text',
                    text: JSON.stringify({
                      answer: 'Village Rites funziona benissimo con le pedine di Edgar.',
                      suggestedCards: [{ name: 'Corrupted Conviction', note: 'Copia ridondante a costo 1' }],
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
        GEMINI_API_KEY: 'test-key',
      };
      const rerollRes = await worker.fetch(
        new Request('https://arcanevault.example/api/ai/swap-reroll', {
          method: 'POST',
          headers: {
            Origin: 'https://arcanevault.example',
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            deck: { name: 'Deck', format: 'Commander', colorIdentity: ['B'], cards: ['1x Weak Card'] },
            rejectedSwap: { cut: 'Weak Card', add: 'Rhystic Study', category: 'Pescata', reason: 'Draw' },
            rejectReason: 'Troppo cara',
            keepSameCut: true,
          }),
        }),
        env
      );
      assert.equal(rerollRes.status, 200);
      assert.ok(rerollRes.headers.get('X-Robots-Tag')?.includes('noindex'));
      const rerollJson = (await rerollRes.json()) as { swap?: { add?: string } };
      assert.equal(rerollJson.swap?.add, 'Village Rites');

      const followupRes = await worker.fetch(
        new Request('https://arcanevault.example/api/ai/deck-followup', {
          method: 'POST',
          headers: {
            Origin: 'https://arcanevault.example',
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            deck: { name: 'Deck', format: 'Commander', colorIdentity: ['B'], cards: ['1x Weak Card'] },
            question: 'Come funziona Village Rites qui?',
            history: [],
          }),
        }),
        env
      );
      assert.equal(followupRes.status, 200);
      const fJson = (await followupRes.json()) as { answer?: string; suggestedCards?: Array<{ name: string }> };
      assert.ok(fJson.answer?.includes('Village Rites'));
      assert.equal(fJson.suggestedCards?.[0]?.name, 'Corrupted Conviction');
      assert.ok(capturedBodies.every((b) => b.store === false));
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  it('fills discarded non-land slots in AI Deck Wizard using Vault/Scryfall roles instead of inflating basic lands, and enriches refine context', async () => {
    resetAiBaseUrlCache();
    const origFetch = globalThis.fetch;
    const origWindow = (globalThis as Record<string, unknown>).window;
    (globalThis as Record<string, unknown>).window = { location: { origin: 'https://arcanevault.example' } };

    let refinePromptSent = '';
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('/api/ai/status')) {
        return new Response(JSON.stringify({ ok: true, configured: true, requiresAuth: false }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.includes('/api/ai/deck-wizard')) {
        const body = JSON.parse(String(init?.body || '{}')) as { mode?: string };
        if (body.mode === 'generate') {
          return new Response(
            JSON.stringify({
              ok: true,
              model: 'gemini-4-hydrogen',
              result: {
                deckName: 'Mono Green Ramp',
                commanderName: 'Selvala, Heart of the Wilds',
                strategyNotes: 'Ramp veloce',
                cards: [
                  { name: 'Forest', qty: 36, role: 'Terre' },
                  { name: 'Hallucinated Card XYZ', qty: 1, role: 'Ramp' }, // Discarded -> should be filled by non-land Vault card!
                ],
              },
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }
        if (body.mode === 'refine') {
          refinePromptSent = String(init?.body || '');
          return new Response(
            JSON.stringify({
              ok: true,
              model: 'gemini-4-hydrogen',
              result: { summary: 'Ok', replacements: [] },
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }
      }
      if (url.includes('/cards/collection')) {
        return new Response(
          JSON.stringify({
            data: [
              {
                id: 'forest-id',
                name: 'Forest',
                set: 'm21',
                set_name: 'M21',
                collector_number: '272',
                rarity: 'common',
                type_line: 'Basic Land — Forest',
                cmc: 0,
                colors: [],
                color_identity: ['G'],
                legalities: { commander: 'legal' },
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response('{}', { status: 404 });
    }) as typeof fetch;

    try {
      const selvala = makeCard({
        name: 'Selvala, Heart of the Wilds',
        typeLine: 'Legendary Creature — Elf Scout',
        manaCost: '{1}{G}{G}',
        cmc: 3,
        colorIdentity: ['G'],
        oracleText: 'Whenever another creature enters, its controller may draw a card if its power is greater than each other creature\'s power. {G}, {T}: Add X mana in any combination of colors, where X is the greatest power among creatures you control.',
        isCommander: true,
      });
      const vault: CardRecord[] = [
        {
          id: 'v_llanowar',
          name: 'Llanowar Elves',
          setCode: 'FDN',
          typeLine: 'Creature — Elf Druid',
          manaCost: '{G}',
          cmc: 1,
          colors: ['G'],
          colorIdentity: ['G'],
          oracleText: '{T}: Add {G}.',
          legalities: { commander: 'legal' },
          foil: false,
          condition: 'NM',
          qty: 1,
          priceEur: 0.2,
          albumId: 'a1',
          addedAt: Date.now(),
        },
        {
          id: 'v_beast_whisperer',
          name: 'Beast Whisperer',
          setCode: 'CLB',
          typeLine: 'Creature — Elf Druid',
          manaCost: '{2}{G}{G}',
          cmc: 4,
          colors: ['G'],
          colorIdentity: ['G'],
          oracleText: 'Whenever you cast a creature spell, draw a card.',
          legalities: { commander: 'legal' },
          foil: false,
          condition: 'NM',
          qty: 1,
          priceEur: 1.5,
          albumId: 'a1',
          addedAt: Date.now(),
        },
      ];

      const gen = await generateVerifiedAiDeck({
        deckName: 'Selvala',
        format: 'Commander',
        commander: selvala,
        colors: ['G'],
        archetype: 'ramp',
        budgetTier: 'budget',
        winCondition: 'Big creatures',
        theme: 'Elfi Ramp',
        slots: getDefaultSlotsForFormat('Commander', 'ramp'),
        mustInclude: [],
        notes: '',
        vaultMode: 'maximize',
        collection: vault,
      });

      assert.ok((gen.stats.autoFilledNonLands || 0) >= 2, 'Expected non-land Vault cards to fill missing spell slots');
      assert.ok(gen.deck.mainboard.some((c) => c.name === 'Llanowar Elves'));
      assert.ok(gen.deck.mainboard.some((c) => c.name === 'Beast Whisperer'));
      assert.equal(gen.deck.mainboard.reduce((s, c) => s + c.qty, 0), 99);

      await refineDraftDeckWithAi({
        deck: gen.deck,
        instruction: 'Aggiungi più pescata',
        collection: vault,
        vaultMode: 'maximize',
        archetype: 'ramp',
      });
      assert.ok(refinePromptSent.includes('commanderOracle'), 'Expected full commanderOracle in Wizard refine payload');
      assert.ok(refinePromptSent.includes('balanceSummary'), 'Expected balanceSummary in Wizard refine payload');
    } finally {
      globalThis.fetch = origFetch;
      (globalThis as Record<string, unknown>).window = origWindow;
      resetAiBaseUrlCache();
    }
  });

  it('streams SSE events cleanly through runAiDeckReview and fires onProgress stages', async () => {
    resetAiBaseUrlCache();
    const origFetch = globalThis.fetch;
    const origWindow = (globalThis as Record<string, unknown>).window;
    (globalThis as Record<string, unknown>).window = { location: { origin: 'https://arcanevault.example' } };

    const seenStages: string[] = [];
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/api/ai/status')) {
        return new Response(
          JSON.stringify({ ok: true, configured: true, requiresAuth: false, capabilities: { stream: true, deepMode: true } }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (url.includes('/api/ai/deck-review')) {
        const sse = [
          'event: stage\ndata: {"stage":"planning","message":"Fase 1"}\n\n',
          'event: stage\ndata: {"stage":"retrieving","message":"Fase 2"}\n\n',
          'event: done\ndata: {"ok":true,"model":"gemini-4-hydrogen","meta":{"mode":"deep","retrievedCount":12,"repairedCount":0,"verifiedOnServer":true},"review":{"verdict":"Ottimo","strategySummary":"Ok","strengths":["S1"],"weaknesses":["W1"],"swaps":[]}}\n\n',
        ].join('');
        return new Response(sse, {
          status: 200,
          headers: { 'Content-Type': 'text/event-stream; charset=utf-8' },
        });
      }
      return new Response(JSON.stringify({ data: [] }), { status: 200 });
    }) as typeof fetch;

    try {
      const deck = makeDeck({ mainboard: [makeCard({ name: 'Sol Ring' })] });
      const play = computeDeckPlayabilityReport(deck);
      const bal = computeDeckBalanceReport(deck, { playabilityReport: play });
      const res = await runAiDeckReview(deck, [], bal, play, null, {
        goal: 'upgrade',
        archetype: 'balanced',
        analysisMode: 'deep',
        preferVault: false,
        forceRefresh: true,
        onProgress: (ev) => seenStages.push(ev.stage),
      });
      assert.equal(res.modelUsed, 'gemini-4-hydrogen');
      assert.equal(res.meta?.mode, 'deep');
      assert.equal(res.meta?.retrievedCount, 12);
      assert.ok(seenStages.includes('planning'));
      assert.ok(seenStages.includes('retrieving'));
    } finally {
      globalThis.fetch = origFetch;
      (globalThis as Record<string, unknown>).window = origWindow;
      resetAiBaseUrlCache();
    }
  });

  it('streams /api/ai/deck-wizard via SSE safely on Free Tier (single JSON upstream + keepalive SSE downstream) and supports opt-in upstream SSE', async () => {
    const origFetch = globalThis.fetch;
    const capturedCalls: Array<Record<string, unknown>> = [];

    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('generativelanguage.googleapis.com/v1/interactions')) {
        const body = JSON.parse(String(init?.body || '{}')) as Record<string, unknown>;
        capturedCalls.push(body);
        const deckJson = JSON.stringify({
          deckName: 'Vampires Mardu',
          commanderName: 'Edgar Markov',
          strategyNotes: 'Piano aggro tribale Vampiri.',
          cards: [
            { name: 'Swamp', qty: 36, role: 'Terre' },
            { name: 'Sol Ring', qty: 1, role: 'Ramp' },
          ],
        });
        if (body.stream === true) {
          const half = Math.floor(deckJson.length / 2);
          const upstreamSse = [
            'event: interaction.created\r\ndata: {"interaction":{"id":"int_1","status":"in_progress"},"event_type":"interaction.created"}\r\n\r\n',
            'event: step.start\r\ndata: {"index":0,"step":{"type":"thought"},"event_type":"step.start"}\r\n\r\n',
            'event: step.delta\r\ndata: {"index":0,"delta":{"type":"thought_signature","signature":"sig"},"event_type":"step.delta"}\r\n\r\n',
            'event: step.stop\r\ndata: {"index":0,"event_type":"step.stop"}\r\n\r\n',
            'event: step.start\r\ndata: {"index":1,"step":{"type":"model_output"},"event_type":"step.start"}\r\n\r\n',
            `event: step.delta\r\ndata: ${JSON.stringify({ index: 1, delta: { type: 'text', text: deckJson.slice(0, half) }, event_type: 'step.delta' })}\r\n\r\n`,
            `event: step.delta\r\ndata: ${JSON.stringify({ index: 1, delta: { type: 'text', text: deckJson.slice(half) }, event_type: 'step.delta' })}\r\n\r\n`,
            'event: step.stop\r\ndata: {"index":1,"event_type":"step.stop"}\r\n\r\n',
            'event: interaction.completed\r\ndata: {"interaction":{"id":"int_1","status":"completed"},"event_type":"interaction.completed"}\r\n\r\n',
            'event: done\r\ndata: [DONE]\r\n\r\n',
          ].join('');
          return new Response(upstreamSse, {
            status: 200,
            headers: { 'Content-Type': 'text/event-stream; charset=utf-8' },
          });
        }
        return new Response(
          JSON.stringify({
            status: 'completed',
            steps: [{ type: 'model_output', content: [{ type: 'text', text: deckJson }] }],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response('{}', { status: 404 });
    }) as typeof fetch;

    try {
      const env = {
        ALLOW_UNAUTHENTICATED_AI: 'true',
        GEMINI_API_KEY: 'test-key',
      };
      // 1) Default Free-Tier safe path: SSE downstream + single JSON upstream (zero per-token CPU storm)
      const res = await worker.fetch(
        new Request('https://arcanevault.example/api/ai/deck-wizard', {
          method: 'POST',
          headers: {
            Origin: 'https://arcanevault.example',
            'Content-Type': 'application/json',
            Accept: 'text/event-stream, application/json',
          },
          body: JSON.stringify({
            mode: 'generate',
            stream: true,
            format: 'Commander',
            theme: 'Vampiri & Lifedrain',
            colors: [],
            enforceColorless: false,
            archetype: 'aggro',
            budgetTier: 'budget',
            targetBracket: 3,
            slots: getDefaultSlotsForFormat('Commander', 'aggro'),
          }),
        }),
        env
      );

      assert.equal(res.status, 200);
      assert.ok(res.headers.get('Content-Type')?.includes('text/event-stream'));
      assert.equal(res.headers.get('X-Accel-Buffering'), 'no');
      const sseText = await res.text();
      assert.ok(sseText.includes('"stage":"reasoning"'), 'Expected initial reasoning stage event');
      assert.ok(sseText.includes('event: done'), 'Expected done SSE event');

      const doneMatch = sseText.match(/event: done\ndata: (.+)\n/);
      assert.ok(doneMatch);
      const doneData = JSON.parse(doneMatch[1]) as { model: string; result: { deckName: string; cards: unknown[] } };
      assert.equal(doneData.model, 'gemini-4-hydrogen');
      assert.equal(doneData.result.deckName, 'Vampires Mardu');
      assert.equal(doneData.result.cards.length, 2);

      const req0 = capturedCalls[0];
      assert.equal(req0.stream, undefined, 'Free-tier default must use non-streaming JSON upstream to avoid 10ms CPU exhaustion');
      assert.equal(req0.store, false);
      const genCfg = req0.generation_config as Record<string, unknown>;
      assert.equal(genCfg.thinking_level, 'medium');
      assert.equal(genCfg.max_output_tokens, 65536);
      const sys = String(req0.system_instruction || '');
      assert.ok(sys.includes('Colori liberi'), 'Empty colors without commander must NOT force Incolore');
      assert.equal(sys.includes('Identità colore rigorosa: Incolore'), false);
      assert.ok(sys.includes('al massimo €15'), 'Expected concrete budget cap in generate prompt');
      const roleEnum = (
        req0.response_format as {
          schema?: { properties?: { cards?: { items?: { properties?: { role?: { enum?: string[] } } } } } };
        }
      )?.schema?.properties?.cards?.items?.properties?.role?.enum;
      assert.ok(Array.isArray(roleEnum) && roleEnum.includes('Terre') && roleEnum.includes('Sinergia'));

      // 2) Opt-in upstream SSE mode (Workers Paid) still streams thinking + writing stage events cleanly
      const optInRes = await worker.fetch(
        new Request('https://arcanevault.example/api/ai/deck-wizard', {
          method: 'POST',
          headers: {
            Origin: 'https://arcanevault.example',
            'Content-Type': 'application/json',
            Accept: 'text/event-stream, application/json',
          },
          body: JSON.stringify({
            mode: 'generate',
            stream: true,
            format: 'Commander',
            theme: 'Vampiri & Lifedrain',
            colors: [],
            archetype: 'aggro',
            budgetTier: 'budget',
            targetBracket: 3,
            slots: getDefaultSlotsForFormat('Commander', 'aggro'),
          }),
        }),
        { ...env, ENABLE_UPSTREAM_GEMINI_SSE: 'true' }
      );
      const optInText = await optInRes.text();
      assert.ok(optInText.includes('"stage":"thinking"'), 'Expected thinking stage event in opt-in upstream SSE');
      assert.ok(optInText.includes('"stage":"writing"'), 'Expected writing stage event in opt-in upstream SSE');
      assert.equal(capturedCalls[1].stream, true);
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  it('scales fallback thinking to medium with 65536 tokens on incomplete primary output and honors colorless + refine constraints', async () => {
    const origFetch = globalThis.fetch;
    const capturedCalls: Array<Record<string, unknown>> = [];

    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('generativelanguage.googleapis.com/v1/interactions')) {
        const body = JSON.parse(String(init?.body || '{}')) as Record<string, unknown>;
        capturedCalls.push(body);
        if (capturedCalls.length === 1) {
          // Primary returns truncated incomplete output
          return new Response(
            JSON.stringify({
              status: 'incomplete',
              steps: [{ type: 'model_output', content: [{ type: 'text', text: '{"deckName":"Truncated' }] }],
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }
        if (capturedCalls.length === 2) {
          // Fallback succeeds cleanly
          return new Response(
            JSON.stringify({
              status: 'completed',
              steps: [
                {
                  type: 'model_output',
                  content: [
                    {
                      type: 'text',
                      text: JSON.stringify({
                        deckName: 'Kozilek Colorless',
                        commanderName: 'Kozilek, the Great Distortion',
                        strategyNotes: 'Ramp artefatti incolore.',
                        cards: [{ name: 'Wastes', qty: 36, role: 'Terre' }],
                      }),
                    },
                  ],
                },
              ],
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }
        // Call 3: refine check
        return new Response(
          JSON.stringify({
            status: 'completed',
            steps: [
              {
                type: 'model_output',
                content: [
                  {
                    type: 'text',
                    text: JSON.stringify({ summary: 'Rifinito', replacements: [] }),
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
        ALLOW_UNAUTHENTICATED_AI: 'true',
        GEMINI_API_KEY: 'test-key',
      };
      const genRes = await worker.fetch(
        new Request('https://arcanevault.example/api/ai/deck-wizard', {
          method: 'POST',
          headers: {
            Origin: 'https://arcanevault.example',
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            mode: 'generate',
            format: 'Commander',
            commanderName: 'Kozilek, the Great Distortion',
            colors: [],
            enforceColorless: true,
            archetype: 'ramp',
            budgetTier: 'ultra_budget',
            targetBracket: 2,
            slots: getDefaultSlotsForFormat('Commander', 'ramp'),
          }),
        }),
        env
      );
      assert.equal(genRes.status, 200);
      const genJson = (await genRes.json()) as { model: string; result: { deckName: string } };
      assert.equal(genJson.model, 'gemini-3.5-flash-lite');
      assert.equal(genJson.result.deckName, 'Kozilek Colorless');

      assert.equal(capturedCalls.length, 2);
      assert.equal((capturedCalls[0].generation_config as Record<string, unknown>).thinking_level, 'medium');
      assert.equal((capturedCalls[1].generation_config as Record<string, unknown>).thinking_level, 'medium');
      assert.equal((capturedCalls[1].generation_config as Record<string, unknown>).max_output_tokens, 65536);
      assert.ok(String(capturedCalls[0].system_instruction || '').includes('Identità colore rigorosa: Incolore'));

      // Verify refine honors budgetTier and targetBracket in Worker prompt
      const refRes = await worker.fetch(
        new Request('https://arcanevault.example/api/ai/deck-wizard', {
          method: 'POST',
          headers: {
            Origin: 'https://arcanevault.example',
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            mode: 'refine',
            format: 'Commander',
            commanderName: 'Edgar Markov',
            colors: ['W', 'B', 'R'],
            budgetTier: 'ultra_budget',
            targetBracket: 2,
            instruction: 'Rendi il mazzo più economico',
            currentCards: ['1x Sol Ring'],
          }),
        }),
        env
      );
      assert.equal(refRes.status, 200);
      const refCall = capturedCalls[2];
      const refSys = String(refCall.system_instruction || '');
      const refInput = String(refCall.input || '');
      assert.ok(refSys.includes('Ultra-Budget'), 'Expected budget tier rule in refine system instruction');
      assert.ok(refSys.includes('COMMANDER BRACKETS'), 'Expected WotC Bracket rules in refine system instruction');
      assert.ok(refInput.includes('"budgetTier":"ultra_budget"'));
      assert.ok(refInput.includes('"targetBracket":2'));

      // Verify extractInteractionsJsonText extracts only trailing consecutive model_output run
      const multiStep = extractInteractionsJsonText({
        steps: [
          { type: 'model_output', content: [{ type: 'text', text: '{"stale":true}' }] },
          { type: 'thought', content: [{ type: 'text', text: 'rethinking' }] },
          { type: 'model_output', content: [{ type: 'text', text: '{"final":' }] },
          { type: 'model_output', content: [{ type: 'text', text: 'true}' }] },
        ],
      });
      assert.equal(multiStep, '{"final":true}');
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  it('consumes SSE stages and done payload cleanly in generateVerifiedAiDeck client transport', async () => {
    resetAiBaseUrlCache();
    const origFetch = globalThis.fetch;
    const origWindow = (globalThis as Record<string, unknown>).window;
    (globalThis as Record<string, unknown>).window = { location: { origin: 'https://arcanevault.example' } };
    const progressMsgs: string[] = [];

    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/api/ai/status')) {
        return new Response(
          JSON.stringify({ ok: true, configured: true, requiresAuth: false, capabilities: { stream: true } }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (url.includes('/api/ai/deck-wizard')) {
        const sse = [
          ': keepalive\r\n\r\n',
          'event: stage\r\ndata: {"stage":"thinking","message":"Ragionamento profondo..."}\r\n\r\n',
          'event: stage\r\ndata: {"stage":"writing","message":"Scrittura lista..."}\r\n\r\n',
          'event: done\r\ndata: {"ok":true,"model":"gemini-4-hydrogen","result":{"deckName":"Mono Red","commanderName":"Krenko, Mob Boss","strategyNotes":"Goblin aggro.","cards":[{"name":"Mountain","qty":34,"role":"Terre"}]}}\r\n\r\n',
        ].join('');
        return new Response(sse, {
          status: 200,
          headers: { 'Content-Type': 'text/event-stream; charset=utf-8' },
        });
      }
      if (url.includes('/cards/collection')) {
        return new Response(
          JSON.stringify({
            data: [
              {
                id: 'mtn-id',
                name: 'Mountain',
                set: 'fdn',
                set_name: 'FDN',
                collector_number: '279',
                rarity: 'common',
                type_line: 'Basic Land — Mountain',
                cmc: 0,
                colors: [],
                color_identity: ['R'],
                legalities: { commander: 'legal' },
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response('{}', { status: 404 });
    }) as typeof fetch;

    try {
      const krenko = makeCard({
        name: 'Krenko, Mob Boss',
        typeLine: 'Legendary Creature — Goblin Warrior',
        manaCost: '{2}{R}{R}',
        cmc: 4,
        colorIdentity: ['R'],
        isCommander: true,
      });
      const res = await generateVerifiedAiDeck({
        deckName: 'Mono Red',
        format: 'Commander',
        commander: krenko,
        colors: ['R'],
        archetype: 'aggro',
        budgetTier: 'budget',
        winCondition: 'Goblin tokens',
        theme: 'Goblin',
        slots: getDefaultSlotsForFormat('Commander', 'aggro'),
        mustInclude: [],
        notes: '',
        vaultMode: 'ignore',
        collection: [],
        onProgress: (msg) => progressMsgs.push(msg),
      });
      assert.equal(res.modelUsed, 'gemini-4-hydrogen');
      assert.equal(res.deck.name, 'Mono Red');
      assert.ok(progressMsgs.includes('Ragionamento profondo...'));
      assert.ok(progressMsgs.includes('Scrittura lista...'));
    } finally {
      globalThis.fetch = origFetch;
      (globalThis as Record<string, unknown>).window = origWindow;
      resetAiBaseUrlCache();
    }
  });
});

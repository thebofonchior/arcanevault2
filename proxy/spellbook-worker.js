/**
 * Cloudflare Worker (integrato via wrangler.jsonc su arcanevault2.ricfio90.workers.dev
 * oppure deployabile anche come Worker standalone) per fare da proxy server-side
 * verso https://backend.commanderspellbook.com/find-my-combos/ senza blocchi CORS.
 */

function buildCorsHeaders(origin) {
  return {
    'Access-Control-Allow-Origin': origin || '*',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Accept',
    'Access-Control-Max-Age': '86400',
    Vary: 'Origin',
  };
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const origin = request.headers.get('Origin') || '';
    const isSpellbookApi =
      url.pathname === '/api/spellbook/find-my-combos' ||
      url.pathname === '/api/spellbook/find-my-combos/' ||
      !env?.ASSETS;

    if (!isSpellbookApi && env?.ASSETS) {
      return env.ASSETS.fetch(request);
    }

    const corsHeaders = buildCorsHeaders(origin);

    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: corsHeaders });
    }

    if (request.method === 'GET' || request.method === 'HEAD') {
      return new Response(
        request.method === 'HEAD'
          ? null
          : JSON.stringify({
              ok: true,
              service: 'arcane-vault-spellbook-proxy',
              endpoint: '/api/spellbook/find-my-combos/',
            }),
        {
          status: 200,
          headers: { ...corsHeaders, 'Content-Type': 'application/json' },
        }
      );
    }

    if (request.method !== 'POST') {
      return new Response(JSON.stringify({ error: 'Method not allowed' }), {
        status: 405,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }

    try {
      const body = await request.text();
      const upstream = await fetch('https://backend.commanderspellbook.com/find-my-combos/', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          'User-Agent': 'ArcaneVault/2.0',
        },
        body,
      });

      const data = await upstream.text();
      return new Response(data, {
        status: upstream.status,
        headers: {
          ...corsHeaders,
          'Content-Type': upstream.headers.get('Content-Type') || 'application/json',
        },
      });
    } catch (err) {
      return new Response(JSON.stringify({ error: 'Upstream Spellbook error', detail: String(err) }), {
        status: 502,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }
  },
};

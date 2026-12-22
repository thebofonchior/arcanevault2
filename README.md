# Arcane Vault 2.0

Applicazione web per la gestione di collezioni, wishlist, deckbuilding avanzato e partite dal vivo di **Magic: The Gathering**, realizzata con React, TypeScript, Vite, Tailwind CSS, **Cloudflare Workers (Static Assets + API Proxy)** e **Firebase** (Authentication e Cloud Firestore).

---

## Prerequisiti

- **Node.js** (v22+ consigliata) e **npm**
- **Wrangler CLI** (per deploy su Cloudflare Workers: `npx wrangler`)
- **Firebase CLI** (per deploy delle regole Firestore: `npx firebase-tools`)

---

## Installazione e sviluppo locale

1. Installa le dipendenze:

```bash
npm install
```

2. Copia `.env.example` in `.env.local` e compila le variabili `VITE_FIREBASE_*` del tuo progetto Firebase (`arcane-vault-prod` o ambiente dev). L'app non contiene credenziali di fallback hardcoded.

3. Avvia il server di sviluppo:

```bash
npm run dev
```

---

## Configurazione Firebase & Firestore

Nella **Firebase Console** (progetto configurato in `.firebaserc`):

1. **Authentication → Sign-in method**: abilita *Email/Password* e *Google*.
2. **Authentication → Settings → Authorized domains**: registra il dominio di produzione (`arcanevault2.arcanevault-app.workers.dev` o dominio custom).
3. **Cloud Firestore**:
   - Pubblica le regole di sicurezza con:
     ```bash
     firebase deploy --only firestore:rules
     ```
   - Abilita la **Firestore TTL Policy** sui campi:
     - `activity_logs.expireAt` (cancellazione automatica dei log diagnostici opt-in dopo 14 giorni)
     - `arena_invites.expireAt` (cancellazione automatica degli inviti di sfida online scaduti dopo 24 ore)
4. **Ruolo Admin**: l'accesso alla dashboard `/admin` è controllato tramite Firebase Auth Custom Claim `admin: true` (nessuna email hardcoded).

---

## Deploy su Cloudflare Workers (Frontend + API Same-Origin)

L'applicazione frontend (`dist/`), il proxy API (`/api/ai/*`, `/api/spellbook/*`, `/__/auth/*`) e le stanze multiplayer WebSocket dell'**Arena Online** (`/api/arena/*` su SQLite Durable Object `ArenaRoom`) sono serviti same-origin tramite `wrangler.jsonc` e `proxy/spellbook-worker.js`.

1. Configura il secret Gemini sul Worker (mai nel repository):

```bash
npx wrangler secret put GEMINI_API_KEY
```

2. Esegui test e build di produzione:

```bash
npm test
npm run build
```

3. Effettua il deploy su Cloudflare Workers:

```bash
npx wrangler deploy
```

---

## Stato Delisting (Private Beta)

Il sito è configurato per rimanere **completamente delistato** dai motori di ricerca:
- `public/_headers`, `firebase.json` e **tutte** le risposte del Worker Cloudflare emettono `X-Robots-Tag: noindex, nofollow, noarchive, nosnippet, noimageindex`.
- `index.html` imposta `<meta name="robots">` e `<meta name="googlebot">` con le medesime direttive e omette `canonical`/OpenGraph.
- `public/sitemap.xml` è rimosso e il Worker risponde `410 Gone` a `/sitemap.xml` (evitando il fallback SPA 200).
- `public/robots.txt` consente ai crawler di ricerca di leggere gli header `noindex` per la rimozione attiva di eventuali URL residui, bloccando al contempo `/api/`, `/__/` e i principali bot di scraping/addestramento AI.

---

## Riepilogo comandi principali

| Comando | Descrizione |
| --- | --- |
| `npm install` | Installa le dipendenze |
| `npm run dev` | Avvia l'app in modalità sviluppo |
| `npm test` | Esegue la suite completa di test unitari, sicurezza e delisting |
| `npm run build` | Type-check TypeScript + build produzione in `dist/` |
| `npm run preview` | Anteprima locale della cartella `dist/` |
| `npx wrangler deploy` | Pubblica frontend Static Assets + Worker API su Cloudflare |
| `firebase deploy --only firestore:rules` | Pubblica le regole di sicurezza Firestore |

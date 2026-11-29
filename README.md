# Arcane Vault 2.0

Applicazione web per la gestione di collezioni, wishlist e deckbuilding di **Magic: The Gathering**, realizzata con React, TypeScript, Vite, Tailwind CSS e Firebase (Hosting, Authentication e Cloud Firestore).

---

## Prerequisiti

Prima di iniziare, assicurati di avere installato:

- **Node.js** (v18 o superiore, consigliata LTS) e **npm**
- **Firebase CLI** (installabile globalmente oppure eseguibile tramite `npx`):

```bash
npm install -g firebase-tools
```

---

## Installazione e sviluppo locale

1. Installa le dipendenze del progetto:

```bash
npm install
```

2. Avvia il server di sviluppo locale:

```bash
npm run dev
```

---

## Configurazione Firebase (opzionale)

Il progetto è già collegato al progetto Firebase di default (`test-3f434`) definito in `.firebaserc`, con configurazione di fallback in `src/lib/firebase.ts`.

Se vuoi puntare a un **altro progetto Firebase**:

1. Aggiorna l'ID progetto in `.firebaserc` (oppure usa `firebase use <PROJECT_ID>`).
2. Crea un file `.env.local` nella root del progetto con le credenziali della tua Web App Firebase:

```env
VITE_FIREBASE_API_KEY=...
VITE_FIREBASE_AUTH_DOMAIN=...
VITE_FIREBASE_PROJECT_ID=...
VITE_FIREBASE_STORAGE_BUCKET=...
VITE_FIREBASE_MESSAGING_SENDER_ID=...
VITE_FIREBASE_APP_ID=...
VITE_FIREBASE_MEASUREMENT_ID=...
```

3. Nella **Firebase Console** verifica che siano attivi:
   - **Authentication → Sign-in method**: *Email/Password* e *Google*
   - **Authentication → Settings → Authorized domains**: aggiungi il dominio di produzione se usi un dominio personalizzato
   - **Firestore Database**: database inizializzato

---

## Build di produzione

Per eseguire il controllo dei tipi TypeScript (`tsc -b`) e generare il bundle ottimizzato nella cartella `dist/`:

```bash
npm run build
```

Puoi verificare localmente il risultato della build prima del deploy con:

```bash
npm run preview
```

---

## Deploy su Firebase

### 1. Accesso a Firebase CLI

Effettua il login con il tuo account Google (necessario solo la prima volta):

```bash
firebase login
```

Verifica di essere sul progetto corretto:

```bash
firebase use
```

*(Per cambiare progetto: `firebase use <PROJECT_ID>`.)*

### 2. Build e deploy completo (Hosting + Regole Firestore)

Esegui sempre la build prima di pubblicare, poi lancia il deploy:

```bash
npm run build
firebase deploy
```

Questo comando pubblica:
- i file statici della cartella `dist/` su **Firebase Hosting** (con rewrite SPA su `/index.html` configurato in `firebase.json`);
- le regole di sicurezza definite in `firestore.rules` su **Cloud Firestore**.

### 3. Deploy parziale (solo Hosting o solo Firestore Rules)

Se hai modificato solo il frontend:

```bash
npm run build
firebase deploy --only hosting
```

Se hai modificato solo `firestore.rules`:

```bash
firebase deploy --only firestore:rules
```

### 4. Anteprima su canale temporaneo (opzionale)

Per testare una build online su un URL temporaneo prima di pubblicarla in produzione:

```bash
npm run build
firebase hosting:channel:deploy preview
```

---

## Proxy Rilevatore Combo (Commander Spellbook in produzione)

L'API `https://backend.commanderspellbook.com/find-my-combos/` autorizza via CORS solo `http://localhost:*` e alcuni domini partner: quando l'app è pubblicata su Firebase Hosting (`*.web.app`), le chiamate dirette dal browser vengono bloccate per CORS (l'app passa automaticamente al motore combo locale integrato).

Per riattivare la scansione live completa (35.000+ combo) in produzione **gratuitamente**:

1. Vai su [Cloudflare Workers](https://dash.cloudflare.com) → **Workers & Pages** → **Create Worker**.
2. Incolla il contenuto di `proxy/spellbook-worker.js` e clicca **Deploy**.
3. Aggiungi l'URL del Worker in `.env.production` (già configurato di default nel progetto):
   ```env
   VITE_SPELLBOOK_PROXY_URL=https://arcanevault2.ricfio90.workers.dev/api/spellbook/find-my-combos/
   ```
4. Ricompila e pubblica su Firebase Hosting:
   ```bash
   npm run build
   firebase deploy --only hosting
   ```

---

## Riepilogo comandi principali

| Comando | Descrizione |
| --- | --- |
| `npm install` | Installa le dipendenze |
| `npm run dev` | Avvia l'app in modalità sviluppo |
| `npm run build` | Type-check TypeScript + build produzione in `dist/` |
| `npm run preview` | Anteprima locale della cartella `dist/` |
| `firebase login` | Autenticazione su Firebase CLI |
| `firebase deploy` | Pubblica Hosting e regole Firestore |
| `firebase deploy --only hosting` | Pubblica solo il frontend su Firebase Hosting |
| `firebase deploy --only firestore:rules` | Pubblica solo le regole di sicurezza Firestore |

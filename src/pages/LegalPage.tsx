import React from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { ArrowLeft, FileText, Scale, Shield, Sparkles } from 'lucide-react';

type LegalTab = 'privacy' | 'terms' | 'legal';

const CONTACT_EMAIL =
  (import.meta.env?.VITE_CONTACT_EMAIL as string | undefined)?.trim() ||
  'privacy@arcanevault.app';

export const LegalPage: React.FC<{ initialTab?: LegalTab }> = ({ initialTab }) => {
  const location = useLocation();
  const navigate = useNavigate();

  const activeTab: LegalTab =
    initialTab ||
    (location.pathname.startsWith('/terms')
      ? 'terms'
      : location.pathname.startsWith('/legal')
      ? 'legal'
      : 'privacy');

  const tabs: Array<{ id: LegalTab; to: string; label: string; icon: React.ComponentType<{ className?: string }> }> = [
    { id: 'privacy', to: '/privacy', label: 'Privacy Policy (GDPR)', icon: Shield },
    { id: 'terms', to: '/terms', label: 'Termini di Servizio', icon: FileText },
    { id: 'legal', to: '/legal', label: 'Note Legali & Fan Content', icon: Scale },
  ];

  return (
    <div className="min-h-screen mobile-tablet:min-h-dvh bg-[#0a0b10] text-slate-200 px-4 py-6 sm:py-10 av-safe-all">
      <div className="max-w-3xl mx-auto space-y-6">
        {/* Header */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <button
            type="button"
            onClick={() => {
              const histIdx = (window.history.state as { idx?: number } | null)?.idx;
              if (typeof histIdx === 'number' && histIdx > 0) navigate(-1);
              else navigate('/');
            }}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-slate-900 border border-slate-800 hover:border-indigo-500/40 text-xs text-slate-300 hover:text-white transition cursor-pointer"
          >
            <ArrowLeft className="w-3.5 h-3.5" /> Torna indietro
          </button>
          <Link
            to="/"
            className="inline-flex items-center gap-2 font-display font-bold text-base text-white hover:text-indigo-200 transition"
          >
            <span className="w-8 h-8 rounded-xl bg-indigo-500/20 border border-indigo-400/40 flex items-center justify-center">
              <Sparkles className="w-4 h-4 text-indigo-300" />
            </span>
            Arcane Vault <span className="text-indigo-400 text-xs font-sans">2.0</span>
          </Link>
        </div>

        {/* Section Tabs */}
        <nav
          aria-label="Documenti legali"
          className="grid grid-cols-1 sm:grid-cols-3 gap-1.5 p-1.5 rounded-2xl bg-slate-900/90 border border-slate-800"
        >
          {tabs.map(({ id, to, label, icon: Icon }) => {
            const active = activeTab === id;
            return (
              <Link
                key={id}
                to={to}
                aria-current={active ? 'page' : undefined}
                className={`px-3 py-2.5 rounded-xl text-xs font-semibold flex items-center justify-center gap-1.5 transition ${
                  active
                    ? 'bg-indigo-600 text-white shadow'
                    : 'text-slate-400 hover:text-white hover:bg-white/5'
                }`}
              >
                <Icon className="w-3.5 h-3.5 shrink-0" />
                {label}
              </Link>
            );
          })}
        </nav>

        {/* Main Card */}
        <article className="vault-panel rounded-2xl p-6 sm:p-8 space-y-6 text-sm text-slate-300 leading-relaxed">
          {activeTab === 'privacy' && (
            <>
              <header className="space-y-1 border-b border-slate-800 pb-4">
                <h1 className="font-display text-2xl font-bold text-white">
                  Informativa sulla Privacy (GDPR)
                </h1>
                <p className="text-xs text-slate-400">
                  Ai sensi dell’art. 13 del Regolamento (UE) 2016/679 (GDPR) · Ultimo aggiornamento: 2026
                </p>
              </header>

              <section className="space-y-2">
                <h2 className="font-display text-base font-bold text-white">1. Titolare del trattamento</h2>
                <p className="text-xs sm:text-sm text-slate-300">
                  Arcane Vault 2.0 è un’applicazione web indipendente dedicata alla gestione di collezioni e mazzi di Magic: The Gathering. Per qualsiasi richiesta relativa alla protezione dei dati personali o all’esercizio dei tuoi diritti GDPR puoi contattare il titolare all’indirizzo:{' '}
                  <a href={`mailto:${CONTACT_EMAIL}`} className="text-indigo-300 hover:underline">
                    {CONTACT_EMAIL}
                  </a>
                  .
                </p>
              </section>

              <section className="space-y-2">
                <h2 className="font-display text-base font-bold text-white">2. Dati raccolti e finalità</h2>
                <ul className="list-disc pl-5 space-y-1.5 text-xs sm:text-sm">
                  <li>
                    <strong>Dati di account (Firebase Authentication):</strong> indirizzo email, identificativo univoco (UID), nome visualizzato/nickname e foto profilo (se accedi con Google), trattati esclusivamente per erogare il servizio e autenticare il tuo archivio (art. 6(1)(b) GDPR).
                  </li>
                  <li>
                    <strong>Dati della collezione e dei mazzi (Cloud Firestore):</strong> carte, album, wishlist, mazzi, versioni salvate, storico partite Companion e impostazioni prezzi salvati nel tuo spazio privato.
                  </li>
                  <li>
                    <strong>Mazzi condivisi pubblicamente:</strong> solo quando scegli esplicitamente di attivare la condivisione pubblica di un mazzo, il nome del mazzo, la lista (esclusa maybeboard, note personali delle carte e cronologia versioni) e il tuo nickname diventano accessibili a chiunque disponga del link univoco.
                  </li>
                  <li>
                    <strong>Lista Amici, Codice Amico e condivisioni playgroup (Opt-In):</strong> se utilizzi la sezione Amici, viene generato un Codice Amico casuale e rigenerabile (senza mai esporre il tuo indirizzo email). Tutte le condivisioni verso gli amici accettati (mazzi abilitati, Trade Binder, Wishlist, bio e formati preferiti) sono disattivate per impostazione predefinita: vengono create e sincronizzate solo se attivate esplicitamente e rimosse subito alla disattivazione o alla cancellazione dell’account (art. 17 GDPR).
                  </li>
                  <li>
                    <strong>Arena Online Multiplayer (tavoli WebSocket e inviti amici):</strong> quando crei o accedi a una stanza online, lo stato temporaneo della partita (nickname, mazzo selezionato, azioni di gioco, chat ed emote di tavolo) viene gestito in un Cloudflare SQLite Durable Object isolato per stanza e cancellato automaticamente dopo 6 ore di inattività. Gli inviti di sfida tra amici accettati sono salvati nella raccolta Firestore <code className="text-indigo-300">arena_invites</code> con scadenza automatica TTL di 24 ore e vengono eliminati alla cancellazione dell’account (art. 17 GDPR).
                  </li>
                  <li>
                    <strong>Diagnostica e presenza live (strettamente Opt-In — art. 6(1)(a) GDPR):</strong> disattivata per impostazione predefinita. Solo se attivi volontariamente l’opzione nelle impostazioni <em>Account &amp; Privacy</em> vengono registrati nelle raccolte <code className="text-indigo-300">user_presence</code> e <code className="text-indigo-300">activity_logs</code> per il monitoraggio amministrativo il tuo indirizzo <code className="text-indigo-300">email</code>, l’eventuale avatar Google (<code className="text-indigo-300">photoUrl</code>, se presente), i conteggi di carte in collezione, mazzi e wishlist, lo stato di sessione e log tecnici minimizzati (senza query di ricerca né titoli di mazzi privati), conservati per un massimo di 14 giorni tramite policy di scadenza TTL e con rimozione immediata dello stato presenza alla revoca.
                  </li>
                </ul>
              </section>

              <section className="space-y-2">
                <h2 className="font-display text-base font-bold text-white">
                  3. Funzionalità di Intelligenza Artificiale (Google Gemini)
                </h2>
                <p className="text-xs sm:text-sm">
                  Quando avvii volontariamente il <strong>Deck Coach AI</strong> o l’<strong>AI Deck Builder</strong>, i dati del mazzo (lista carte, formato, archetipo, preferenze ed eventuale sottoinsieme di carte idonee del Vault) vengono trasmessi tramite il nostro proxy server-side protetto a Google Gemini API con parametro <code className="text-indigo-300">store: false</code> (nessuna conservazione server-side dello stato conversazionale lato API). Non vengono inviati il tuo indirizzo email né credenziali personali nei prompt AI.
                </p>
              </section>

              <section className="space-y-2">
                <h2 className="font-display text-base font-bold text-white">
                  4. Sub-responsabili e servizi terzi
                </h2>
                <ul className="list-disc pl-5 space-y-1.5 text-xs sm:text-sm">
                  <li>
                    <strong>Google Firebase (Google LLC / Google Ireland Ltd):</strong> autenticazione e database cloud Firestore.
                  </li>
                  <li>
                    <strong>Cloudflare, Inc.:</strong> distribuzione dell’applicazione web (CDN/Workers), proxy API server-side e stanze multiplayer temporanee Arena Online su Durable Objects (cancellazione automatica dopo 6h di inattività).
                  </li>
                  <li>
                    <strong>Google Gemini API:</strong> elaborazione on-demand delle richieste AI.
                  </li>
                  <li>
                    <strong>Google Fonts &amp; Google reCAPTCHA (ove attivo App Check):</strong> erogazione dei font tipografici dell’interfaccia e protezione anti-abuso opzionale per gli endpoint AI.
                  </li>
                  <li>
                    <strong>Scryfall LLC &amp; Commander Spellbook:</strong> interrogati per metadati carte, immagini, prezzi indicativi e combo senza trasmettere dati identificativi del tuo account.
                  </li>
                </ul>
              </section>

              <section className="space-y-2">
                <h2 className="font-display text-base font-bold text-white">
                  5. Cookie e archiviazione locale (Local Storage / IndexedDB)
                </h2>
                <p className="text-xs sm:text-sm">
                  Arcane Vault 2.0 <strong>non utilizza cookie di profilazione, pubblicitari o tracker analytics di terze parti</strong>. L’applicazione impiega esclusivamente archiviazione tecnica strettamente necessaria (IndexedDB/Local Storage) per mantenere attiva la sessione di accesso Firebase, abilitare la cache offline di Firestore, salvare la Modalità Demo locale e memorizzare preferenze dell’interfaccia.
                </p>
              </section>

              <section className="space-y-2">
                <h2 className="font-display text-base font-bold text-white">
                  6. Conservazione e diritti dell’utente (Art. 15–22 GDPR)
                </h2>
                <p className="text-xs sm:text-sm">
                  I dati del tuo Vault sono conservati finché mantieni attivo l’account. Hai il diritto di:
                </p>
                <ul className="list-disc pl-5 space-y-1 text-xs sm:text-sm">
                  <li>
                    <strong>Portabilità (Art. 20):</strong> esportare in qualsiasi momento tutta la tua collezione, wishlist e mazzi in formato JSON o CSV dalla sezione <em>Importa / Esporta</em>.
                  </li>
                  <li>
                    <strong>Revoca del consenso (Art. 7(3)):</strong> disattivare in un clic la diagnostica live dalle impostazioni <em>Account &amp; Privacy</em>.
                  </li>
                  <li>
                    <strong>Cancellazione completa (Art. 17 — Diritto all’oblio):</strong> eliminare autonomamente e definitivamente il tuo account e tutti i dati associati (collezione, wishlist, mazzi, link condivisi, profilo amici, stato presenza, log diagnostici tecnici e profilo) dalle impostazioni <em>Account &amp; Privacy</em> previa verifica dell’identità. Eventuali log diagnostici residui non eliminabili in caso di errore di rete scadono comunque automaticamente entro 14 giorni tramite policy TTL.
                  </li>
                  <li>
                    <strong>Reclamo:</strong> proporre reclamo all’Autorità Garante per la protezione dei dati personali competente.
                  </li>
                </ul>
              </section>
            </>
          )}

          {activeTab === 'terms' && (
            <>
              <header className="space-y-1 border-b border-slate-800 pb-4">
                <h1 className="font-display text-2xl font-bold text-white">
                  Termini di Servizio
                </h1>
                <p className="text-xs text-slate-400">
                  Condizioni di utilizzo di Arcane Vault 2.0 · Ultimo aggiornamento: 2026
                </p>
              </header>

              <section className="space-y-2">
                <h2 className="font-display text-base font-bold text-white">1. Oggetto del servizio</h2>
                <p className="text-xs sm:text-sm">
                  Arcane Vault 2.0 è uno strumento gratuito per catalogare collezioni di carte Magic: The Gathering, costruire e analizzare mazzi, gestire wishlist e tenere traccia delle partite dal vivo. Il servizio è fornito «così com’è» (<em>as is</em>) senza garanzie di disponibilità ininterrotta.
                </p>
              </section>

              <section className="space-y-2">
                <h2 className="font-display text-base font-bold text-white">2. Account e uso corretto</h2>
                <ul className="list-disc pl-5 space-y-1.5 text-xs sm:text-sm">
                  <li>Sei responsabile della riservatezza delle credenziali del tuo account e dei contenuti che scegli di rendere pubblici tramite i link di condivisione mazzi.</li>
                  <li>Alcune funzionalità avanzate (strumenti AI e pubblicazione link condivisi) richiedono un indirizzo email verificato e sono soggette a limiti di utilizzo anti-abuso (rate limit e quota giornaliera).</li>
                  <li>È vietato automatizzare richieste massive, tentare di aggirare limiti di quota o pubblicare contenuti illeciti o offensivi tramite nomi/descrizioni di mazzi condivisi.</li>
                </ul>
              </section>

              <section className="space-y-2">
                <h2 className="font-display text-base font-bold text-white">
                  3. Prezzi di mercato e valutazioni non vincolanti
                </h2>
                <p className="text-xs sm:text-sm">
                  I prezzi mostrati nell’applicazione (Cardmarket EUR, TCGplayer USD convertiti in EUR) provengono dall’API pubblica di Scryfall e rappresentano stime storiche o medie indicative. Non costituiscono offerte di vendita, consulenza finanziaria o valutazioni garantite. Verifica sempre il prezzo aggiornato direttamente sul marketplace prima di concludere acquisti o scambi.
                </p>
              </section>

              <section className="space-y-2">
                <h2 className="font-display text-base font-bold text-white">
                  4. Analisi AI, Commander Brackets e legalità tornei
                </h2>
                <p className="text-xs sm:text-sm">
                  I suggerimenti generati dagli strumenti AI, le stime dei Commander Brackets, le probabilità ipergeometriche e i controlli di legalità sono strumenti di supporto al deckbuilding e possono contenere imprecisioni. Prima di partecipare a tornei ufficiali, verifica sempre le liste bandite e le regole aggiornate presso Wizards of the Coast.
                </p>
              </section>

              <section className="space-y-2">
                <h2 className="font-display text-base font-bold text-white">5. Backup dei dati</h2>
                <p className="text-xs sm:text-sm">
                  Pur adottando l’infrastruttura cloud Google Firebase per la persistenza, consigliamo di effettuare periodicamente un backup locale in JSON/CSV dalla sezione <em>Importa / Esporta</em>. La Modalità Demo salva i dati esclusivamente nel browser locale e può essere azzerata svuotando i dati del browser.
                </p>
              </section>
            </>
          )}

          {activeTab === 'legal' && (
            <>
              <header className="space-y-1 border-b border-slate-800 pb-4">
                <h1 className="font-display text-2xl font-bold text-white">
                  Note Legali &amp; Fan Content Policy
                </h1>
                <p className="text-xs text-slate-400">
                  Marchi registrati, licenze e attribuzioni di terze parti
                </p>
              </header>

              <section className="p-4 rounded-xl bg-indigo-950/35 border border-indigo-500/30 space-y-2">
                <h2 className="font-display text-base font-bold text-indigo-200">
                  Wizards of the Coast — Fan Content Policy
                </h2>
                <p className="text-xs sm:text-sm text-slate-200">
                  Arcane Vault 2.0 è un contenuto fan non ufficiale consentito ai sensi della{' '}
                  <a
                    href="https://company.wizards.com/en/legal/fancontentpolicy"
                    target="_blank"
                    rel="noopener noreferrer"
                    className="text-indigo-300 underline"
                  >
                    Fan Content Policy
                  </a>
                  . Non approvato né sponsorizzato da Wizards. Parti dei materiali utilizzati sono proprietà di Wizards of the Coast. ©Wizards of the Coast LLC.
                </p>
                <p className="text-xs text-slate-400 italic">
                  Arcane Vault 2.0 is unofficial Fan Content permitted under the Fan Content Policy. Not approved/endorsed by Wizards. Portions of the materials used are property of Wizards of the Coast. ©Wizards of the Coast LLC.
                </p>
              </section>

              <section className="space-y-2">
                <h2 className="font-display text-base font-bold text-white">
                  Attribuzioni e non affiliazione
                </h2>
                <ul className="list-disc pl-5 space-y-1.5 text-xs sm:text-sm">
                  <li>
                    <strong>Magic: The Gathering</strong>, i simboli di mana, i nomi delle espansioni, i testi Oracle e le illustrazioni delle carte sono copyright e marchi registrati di <strong>Wizards of the Coast LLC</strong>, controllata di Hasbro, Inc.
                  </li>
                  <li>
                    <strong>Scryfall:</strong> i metadati delle carte, le immagini, i ruling ufficiali e le quotazioni aggregate sono forniti tramite l’API pubblica di{' '}
                    <a
                      href="https://scryfall.com"
                      target="_blank"
                      rel="noopener noreferrer"
                      className="text-indigo-300 underline"
                    >
                      Scryfall LLC
                    </a>
                    . Arcane Vault 2.0 non è affiliato né sponsorizzato da Scryfall.
                  </li>
                  <li>
                    <strong>Commander Spellbook &amp; EDHREC:</strong> il rilevamento combo e i collegamenti statistici rimandano a{' '}
                    <a
                      href="https://commanderspellbook.com"
                      target="_blank"
                      rel="noopener noreferrer"
                      className="text-indigo-300 underline"
                    >
                      Commander Spellbook
                    </a>{' '}
                    ed{' '}
                    <a
                      href="https://edhrec.com"
                      target="_blank"
                      rel="noopener noreferrer"
                      className="text-indigo-300 underline"
                    >
                      EDHREC
                    </a>
                    , progetti indipendenti non affiliati ad Arcane Vault 2.0.
                  </li>
                  <li>
                    <strong>Marketplace e formati di importazione:</strong> Cardmarket, TCGplayer, Moxfield, Archidekt, ManaBox, Deckbox e Dragon Shield sono marchi dei rispettivi proprietari; la compatibilità con i relativi file CSV/TXT e i collegamenti di ricerca non implicano alcuna partnership o affiliazione.
                  </li>
                </ul>
              </section>
            </>
          )}
        </article>
      </div>
    </div>
  );
};

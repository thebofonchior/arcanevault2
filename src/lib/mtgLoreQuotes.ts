export interface MtgLoreQuote {
  text: string;
  author: string;
}

/**
 * Curated collection of 55 iconic Magic: The Gathering flavor texts and lore quotes
 * spanning Dominaria, Ravnica, Innistrad, Phyrexia, Theros, Zendikar, Tarkir & beyond.
 */
export const MTG_LORE_QUOTES: MtgLoreQuote[] = [
  // Classic & Staples
  { text: 'La grandezza, a qualsiasi costo.', author: 'Dark Confidant' },
  {
    text: 'Gli amici ti insegnano ciò che vuoi sapere. I nemici ciò che devi sapere.',
    author: 'Rhystic Study',
  },
  {
    text: 'Perduto nel tempo è l’artefice dell’Anello Solare, ma la sua luce arde ancora.',
    author: 'Sol Ring',
  },
  {
    text: 'È stato probabilmente un incantesimo trascurabile... ma non lo sapremo mai.',
    author: 'Ertai · Counterspell',
  },
  {
    text: 'Combattere il fuoco con il fuoco? Dovresti combattere tutto con il fuoco.',
    author: 'Jaya Ballard, Maga del Fuoco',
  },
  {
    text: 'Un’arena forgiata nel dolore, dove ogni goccia di sangue compra un segreto.',
    author: 'Phyrexian Arena',
  },
  {
    text: 'Un solo lampo basta a ricordare ai mortali quanto sia fragile la pietra.',
    author: 'Lightning Bolt',
  },
  {
    text: 'Una spada spezzata può ancora arare un campo, ma il sangue sulla lama resta per sempre.',
    author: 'Swords to Plowshares',
  },
  {
    text: 'Chi osa cercare il sapere proibito scopre presto che anche il sapere cerca lui.',
    author: 'Demonic Tutor',
  },
  {
    text: 'Nessun prezzo è troppo alto quando in gioco c’è la sopravvivenza del mondo.',
    author: 'Force of Will',
  },
  {
    text: 'Un solo istante sottratto al flusso del tempo può riscrivere un’intera era.',
    author: 'Time Walk',
  },
  {
    text: 'Quando l’oscurità concede un dono, non chiede monete: chiede un debito eterno.',
    author: 'Dark Ritual',
  },
  {
    text: 'L’intelletto non conosce sonno quando la sete di potere brucia nelle vene.',
    author: 'Necropotence',
  },
  {
    text: 'Un osso spezzato per ogni ramoscello spezzato.',
    author: 'Elfi di Llanowar',
  },
  {
    text: 'Fblthp aveva sempre odiato la folla.',
    author: 'Totally Lost · Ravnica',
  },
  {
    text: 'Rifuggi l’ira degli dèi, perché il loro giudizio non distingue l’innocente dal colpevole.',
    author: 'Wrath of God',
  },
  {
    text: 'Dove la terra respira, la vita trabocca senza chiedere permesso.',
    author: 'Culla di Gea',
  },
  {
    text: 'Una sola mente, mille artigli, un unico battito.',
    author: 'Regina dei Tramutanti',
  },
  {
    text: 'Ogni sentiero nel Multiverso conduce al potere, se hai il coraggio di percorrerlo.',
    author: 'Torre di Comando',
  },
  {
    text: 'La scelta giusta è raramente la più semplice, ma è sempre quella che conta.',
    author: 'Ponder',
  },

  // Planeswalkers Iconici
  {
    text: 'Non si possiede mai davvero il potere. Lo si strappa soltanto all’eternità.',
    author: 'Nicol Bolas',
  },
  {
    text: 'La scintilla accende la mente, ma è la memoria dei piani a forgiare il destino.',
    author: 'Urza, Planeswalker',
  },
  {
    text: 'Ogni incantesimo lascia un’eco nell’etere. Basta sapere dove ascoltare.',
    author: 'Jace Beleren',
  },
  {
    text: 'Chi controlla il tempo non teme mai l’esito della battaglia.',
    author: 'Teferi, Arcimago di Zhalfir',
  },
  {
    text: 'Ogni vittoria ha un prezzo. Io preferisco pagarlo in anticipo.',
    author: 'Liliana Vess',
  },
  {
    text: 'Non serve comprendere la tempesta per avere il coraggio di scatenarla.',
    author: 'Chandra Nalaar',
  },
  {
    text: 'La natura non dimentica e non perdona: semplicemente cresce sopra le rovine.',
    author: 'Nissa Revane',
  },
  {
    text: 'I secoli passano, gli imperi cadono, ma un patto di sangue non scade mai.',
    author: 'Sorin Markov',
  },
  {
    text: 'La mia mente è un caveau che nemmeno i millenni riescono a forzare.',
    author: 'Karn, Golem d’Argento',
  },
  {
    text: 'La vera forza non è ciò che distruggi, ma ciò che riesci a proteggere.',
    author: 'Ajani Criniera d’Oro',
  },
  {
    text: 'Se un solo scudo regge contro l’oscurità, allora la speranza non è perduta.',
    author: 'Gideon Jura',
  },
  {
    text: 'Non importa quante volte cadi nel regno dei morti: importa quante volte ti rialzi.',
    author: 'Elspeth Tirel',
  },
  {
    text: 'I mondi nascono dal caos, ma sopravvivono solo grazie all’equilibrio.',
    author: 'Ugin, lo Spirito Drago',
  },
  {
    text: 'La pietra ricorda ogni ferita inflitta al suo piano.',
    author: 'Nahiri, la Litomante',
  },
  {
    text: 'La preda corre, il cacciatore attende: la foresta decide chi resta in piedi.',
    author: 'Garruk Lingua Selvaggia',
  },
  {
    text: 'L’acciaio obbedisce, la carne tradisce.',
    author: 'Tezzeret, Cercatore di Eterio',
  },
  {
    text: 'Le storie sono l’unica magia capace di sopravvivere perfino ai loro autori.',
    author: 'Tamiyo, Saggia della Luna',
  },
  {
    text: 'Quando i draghi solcano il cielo, i re imparano di nuovo a guardare in alto.',
    author: 'Sarkhan Vol',
  },

  // Ravnica & Gilde
  {
    text: 'Alcuni tesori non sono fatti per l’ombra: attendono solo una mente degna.',
    author: 'Niv-Mizzet, il Mentefiamma',
  },
  {
    text: 'Il miglior segreto non è quello custodito in una cassaforte, ma quello di cui nessuno sospetta l’esistenza.',
    author: 'Lazav · Casata Dimir',
  },
  {
    text: 'La giustizia senza spada è solo una preghiera sussurrata al vento.',
    author: 'Aurelia · Legione Boros',
  },
  {
    text: 'La morte non è la fine del contratto: è solo la clausola più interessante.',
    author: 'Teysa Karlov · Sindacato Orzhov',
  },
  {
    text: 'Dalla cenere e dalla decomposizione nasce sempre il raccolto più rigoglioso.',
    author: 'Vraska · Sciame Golgari',
  },
  {
    text: 'Se la legge è perfetta, il disordine non ha alcuno spazio in cui respirare.',
    author: 'Senato Azorius · Ravnica',
  },
  {
    text: 'Non chiamatelo caos: chiamatelo spettacolo.',
    author: 'Culto di Rakdos',
  },
  {
    text: 'La natura è una bozza affascinante; noi ci limitiamo a completarla.',
    author: 'Alleanza Simic',
  },
  {
    text: 'Non è una città finché non la riduciamo di nuovo in macerie.',
    author: 'Borborygmos · Clan Gruul',
  },

  // Phyrexia, Innistrad, Theros & Eldrazi
  {
    text: 'Tutto sarà Uno. Nella perfezione di Phyrexia non esistono più crepe.',
    author: 'Elesh Norn, Grande Cenobita',
  },
  {
    text: 'Il progresso non conosce pietà, né limiti alla propria curiosità.',
    author: 'Jin-Gitaxias, Augure del Nucleo',
  },
  {
    text: 'La perfezione non è un dono degli angeli: è l’opera paziente della carne e dell’acciaio.',
    author: 'Atraxa, Voce dei Pretori',
  },
  {
    text: 'Dove giunge la mia luce, la notte impara di nuovo ad avere paura.',
    author: 'Avacyn, Angelo della Speranza',
  },
  {
    text: 'I mortali inventano gli dèi per dare un nome a ciò che non comprendono.',
    author: 'Kruphix, Dio degli Orizzonti',
  },
  {
    text: 'Quando l’Eternità Cieca si apre, anche le montagne diventano polvere.',
    author: 'Ulamog · Zendikar',
  },
  {
    text: 'Io sono l’inizio e la fine, il silenzio dopo ogni incantesimo.',
    author: 'Emrakul, la Fine Promessa',
  },
  {
    text: 'Custodisci la luce finché puoi: nei piani più oscuri è l’unica mappa rimasta.',
    author: 'Serra, Creatrice del Reame',
  },
];

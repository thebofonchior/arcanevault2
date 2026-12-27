import type { Album, CardCondition, CardRecord, DeckRecord, DeckZone } from '../types/mtg';
import { formatEur, getPrimaryCardTypeLabel } from './mtgUtils';
import { getFolderPathLabel } from './folderTree';

export interface ParsedCardEntry {
  name: string;
  qty: number;
  scryfallId?: string;
  setCode?: string;
  collectorNumber?: string;
  foil?: boolean;
  condition?: CardCondition;
  language?: string;
  priceEur?: number;
  purchasePriceEur?: number;
  albumName?: string;
  notes?: string;
  zone: DeckZone | 'commander';
  customGroups?: string[];
}

export interface UnifiedImportParseResult {
  entries: ParsedCardEntry[];
  isCsv: boolean;
  recognizedCols: string[];
  rejectedReason?: string;
}

/**
 * True RFC-4180 character-by-character CSV parser supporting embedded newlines inside quoted fields.
 */
export function parseCsvMatrix(
  rawText: string,
  overrideDelimiter?: string
): { rows: string[][]; delimiter: string } {
  let clean = rawText.replace(/^\uFEFF/, '');
  let forcedDelimiter: string | null = overrideDelimiter || null;
  // Support Excel `sep=,` / `sep=;` / `sep=\t` directive on the first non-empty line
  const sepMatch = clean.match(/^(?:[ \t]*\r?\n)*sep=(.|\\t)[ \t]*(?:\r?\n|$)/i);
  if (sepMatch) {
    const rawDelim = sepMatch[1];
    if (rawDelim === ',' || rawDelim === ';' || rawDelim === '\t') {
      forcedDelimiter = rawDelim;
    } else if (rawDelim.toLowerCase() === '\\t') {
      forcedDelimiter = '\t';
    }
    clean = clean.slice(sepMatch[0].length);
  }

  const firstNonEmptyLine =
    clean.split(/\r\n|\r|\n/).find((l) => l.trim().length > 0) || clean;
  // Strip quoted segments before counting delimiters so commas inside quoted headers/names never skew delimiter detection
  const unquotedHeader = firstNonEmptyLine.replace(/"(?:""|[^"])*"/g, '');
  const commaCount = (unquotedHeader.match(/,/g) || []).length;
  const semiCount = (unquotedHeader.match(/;/g) || []).length;
  const tabCount = (unquotedHeader.match(/\t/g) || []).length;
  const delimiter =
    forcedDelimiter ||
    (tabCount > commaCount && tabCount > semiCount ? '\t' : semiCount > commaCount ? ';' : ',');

  const rows: string[][] = [];
  let row: string[] = [];
  let cur = '';
  let inQuotes = false;
  let quoteStartIdx = -1;

  for (let i = 0; i < clean.length; i++) {
    const ch = clean[i];
    if (ch === '"') {
      if (inQuotes) {
        if (clean[i + 1] === '"') {
          cur += '"';
          i++;
        } else {
          inQuotes = false;
          quoteStartIdx = -1;
        }
      } else if (cur.trim().length === 0) {
        // RFC-4180 (tolerant of leading spaces before opening quote): start quoted field; preserve mid-field quotes in card names
        cur = '';
        inQuotes = true;
        quoteStartIdx = i;
      } else {
        cur += '"';
      }
    } else if (ch === delimiter && !inQuotes) {
      row.push(cur.trim());
      cur = '';
    } else if ((ch === '\n' || ch === '\r') && !inQuotes) {
      if (ch === '\r' && clean[i + 1] === '\n') i++;
      row.push(cur.trim());
      if (row.some((cell) => cell !== '')) rows.push(row);
      row = [];
      cur = '';
    } else {
      cur += ch;
    }
  }
  // Malformed CSV unclosed-quote recovery: if an unclosed quote swallowed multiple rows, re-parse from that quote as literal text
  // without splitting quoted commas inside subsequent valid quoted cells on the same line!
  if (inQuotes && quoteStartIdx >= 0 && /\r|\n/.test(cur)) {
    const tail = clean.slice(quoteStartIdx + 1);
    const tailLines = tail.split(/\r\n|\r|\n/);
    if (tailLines.length > 1) {
      const firstLine = tailLines[0];
      const firstDelimIdx = firstLine.indexOf(delimiter);
      if (firstDelimIdx < 0) {
        row.push(`"${firstLine}`.trim());
      } else {
        row.push(`"${firstLine.slice(0, firstDelimIdx)}`.trim());
        const restOfFirstLine = firstLine.slice(firstDelimIdx + 1);
        if (restOfFirstLine === '') {
          row.push('');
        } else {
          const parsedRest = parseCsvMatrix(restOfFirstLine, delimiter).rows[0] || [];
          for (const cell of parsedRest) row.push(cell);
        }
      }
      if (row.some((cell) => cell !== '')) rows.push(row);
      // Parse remaining lines normally preserving the original file delimiter
      for (let li = 1; li < tailLines.length; li++) {
        const line = tailLines[li];
        if (!line.trim()) continue;
        const parsedLine = parseCsvMatrix(line, delimiter).rows;
        for (const r of parsedLine) rows.push(r);
      }
      return { rows, delimiter };
    }
  }
  if (cur.length > 0 || row.length > 0) {
    row.push(cur.trim());
    if (row.some((cell) => cell !== '')) rows.push(row);
  }
  return { rows, delimiter };
}

function normHeader(h: string): string {
  return (h || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]/g, '');
}

function normalizeCondition(raw?: string): CardCondition {
  const up = (raw || '')
    .trim()
    .toUpperCase()
    .replace(/_/g, ' ')
    .replace(/\s+(?:NON[-\s]?FOIL|FOIL|ETCHED)\b/g, '')
    .replace(/[+-]+$/g, '')
    .trim();
  if (!up) return 'NM';
  if (
    up === 'NM' ||
    up === 'M' ||
    up === 'MT' ||
    up.includes('NEAR MINT') ||
    up === 'MINT' ||
    up.includes('PERFETT') ||
    up.includes('COME NUOV')
  ) {
    return 'NM';
  }
  if (up === 'EX' || up.includes('EXCELLENT') || up.includes('ECCELLENT')) return 'EX';
  if (
    up === 'LP' ||
    up === 'SP' ||
    up.includes('SLIGHTLY') ||
    up.includes('LIGHT') ||
    up.includes('OTTIM') ||
    up.includes('LEGGERMENTE GIOCAT')
  ) {
    return 'LP';
  }
  if (up === 'GD' || up.includes('GOOD') || up.includes('BUON')) return 'GD';
  if (up === 'MP' || up.includes('MODERATE') || up.includes('DISCRET')) return 'MP';
  if (up === 'HP' || up.includes('HEAV') || up.includes('MOLTO GIOCAT')) return 'HP';
  if (up === 'PL' || up.includes('PLAYED') || up.includes('GIOCAT')) return 'PL';
  if (up === 'PO' || up.includes('POOR') || up.includes('SCARS')) return 'PO';
  if (
    up === 'DMG' ||
    up === 'D' ||
    up.includes('DAMAG') ||
    up.includes('DANNEGGIAT') ||
    up.includes('ROVINAT')
  ) {
    return 'DMG';
  }
  return 'NM';
}

function normalizeLanguage(raw?: string): string {
  const up = (raw || '').trim().toUpperCase();
  if (!up) return 'IT';
  if (up.startsWith('IT')) return 'IT';
  if (up.startsWith('EN') || up.startsWith('ING')) return 'EN';
  if (up.startsWith('JA') || up.startsWith('JP') || up.startsWith('GIAP')) return 'JP';
  if (up.startsWith('DE') || up.startsWith('GER') || up.startsWith('TED')) return 'DE';
  if (up.startsWith('FR')) return 'FR';
  if (up.startsWith('ES') || up.startsWith('SP')) return 'ES';
  if (up.startsWith('PT') || up.startsWith('POR')) return 'PT';
  if (up === 'KR' || up.startsWith('KO') || up.startsWith('COR')) return 'KR';
  if (up.startsWith('RU')) return 'RU';
  if (
    up === 'CN' ||
    up.startsWith('ZH') ||
    up.startsWith('CH') ||
    up.startsWith('CIN') ||
    up.includes('CHINESE') ||
    up.includes('CINESE')
  ) {
    return 'CN';
  }
  return up.slice(0, 2);
}

function parsePrice(raw?: string, currencyHint?: string, usdToEurRate = 0.92): number | undefined {
  if (!raw) return undefined;
  const rawUpper = `${raw} ${currencyHint || ''}`.toUpperCase();
  const isCad = /\bCAD\b|CA\$/.test(rawUpper);
  const isAud = /\bAUD\b|AU\$/.test(rawUpper);
  const isUsd = (!isCad && !isAud && raw.includes('$')) || /\bUSD\b|US\$/.test(rawUpper);
  const isGbp = raw.includes('£') || /\bGBP\b/.test(rawUpper);
  const isChf = /\bCHF\b/.test(rawUpper);
  let cleaned = raw
    .replace(/(?:US|CA|AU)\$/gi, '')
    .replace(/\b(?:EUR|USD|CAD|AUD|GBP|CHF)\b/gi, '')
    .replace(/[€$£\s]/g, '');
  if (!cleaned) return undefined;
  const lastComma = cleaned.lastIndexOf(',');
  const lastDot = cleaned.lastIndexOf('.');
  if (lastComma >= 0 && lastDot >= 0) {
    if (lastComma > lastDot) {
      // European format e.g. 1.250,50
      cleaned = cleaned.replace(/\./g, '').replace(',', '.');
    } else {
      // US format e.g. 1,250.50
      cleaned = cleaned.replace(/,/g, '');
    }
  } else if (lastComma >= 0) {
    // Distinguish US thousands like "1,200" or "12,500" from EU decimal like "0,050" or "12,50"
    if (/^[1-9]\d{0,2}(,\d{3})+$/.test(cleaned)) {
      cleaned = cleaned.replace(/,/g, '');
    } else {
      cleaned = cleaned.replace(',', '.');
    }
  } else if (lastDot >= 0 && /^[1-9]\d{0,2}(\.\d{3}){2,}$/.test(cleaned)) {
    // Multi-dot EU millions e.g. "1.250.000" -> "1250000" (matches priceUtils.ts)
    cleaned = cleaned.replace(/\./g, '');
  }
  let num = parseFloat(cleaned);
  if (!Number.isFinite(num) || num < 0) return undefined;
  const safeUsdRate = Number.isFinite(usdToEurRate) && usdToEurRate > 0.1 && usdToEurRate < 10 ? usdToEurRate : 0.92;
  if (isCad) num = Math.round(num * 0.68 * 100) / 100;
  else if (isAud) num = Math.round(num * 0.61 * 100) / 100;
  else if (isUsd) num = Math.round(num * safeUsdRate * 100) / 100;
  else if (isGbp) num = Math.round(num * 1.17 * 100) / 100;
  else if (isChf) num = Math.round(num * 1.04 * 100) / 100;
  return Math.min(10_000_000, num);
}

const HEADER_ALIASES = {
  name: ['name', 'cardname', 'simplename', 'nome', 'carta', 'nomecarta', 'productname', 'card', 'title', 'englishname', 'localname', 'nomeitaliano'],
  qty: ['quantity', 'count', 'qty', 'qta', 'tradelistcount', 'amount', 'quantita', 'copies'],
  set: ['setcode', 'editioncode', 'set', 'edition', 'edizione', 'codiceset', 'expansioncode'],
  collectorNumber: ['collectornumber', 'cardnumber', 'collector', 'number', 'cn', 'numero'],
  foil: ['foil', 'finish', 'printing', 'isfoil', 'premium'],
  condition: ['condition', 'condizione'],
  language: ['language', 'lang', 'lingua'],
  price: ['currentprice', 'priceeur', 'marketprice', 'purchaseprice', 'myprice', 'price', 'prezzo', 'pricebought', 'eur', 'value', 'avg'],
  purchasePrice: ['purchaseprice', 'pricebought', 'cost'],
  currency: ['purchasepricecurrency', 'currency', 'valuta'],
  scryfallId: ['scryfallid', 'scryfall', 'idscryfall'],
  zone: ['board', 'section', 'zone', 'zona', 'sideboarded'],
  categories: ['category', 'categories', 'tags', 'tag', 'group', 'groups'],
  album: ['album', 'listname', 'binder', 'bindername', 'folder', 'foldername', 'collectionname'],
  notes: ['notes', 'note', 'comment', 'comments'],
};

const VARIANT_TERM_SRC =
  '(?:borderless|showcase|extended\\s*art|full\\s*art|retro\\s*frame|non[-\\s]?foil|foil(?:\\s*etched)?|etched|promo|prerelease(?:\\s*promo)?|surge\\s*foil|textured\\s*foil|serialized|alt(?:ernate)?\\s*art|jp\\s*alt|anime|halo\\s*foil|confetti\\s*foil|galaxy\\s*foil|rainbow\\s*foil|gilded\\s*foil|step-and-compleat|oil\\s*slick|double\\s*rainbow|fracture\\s*foil|mana\\s*foil|raised\\s*foil|first-place\\s*foil|jp\\s*showcase|buy-a-box|bundle|box\\s*topper|store\\s*championship|planeswalker\\s*stamp|list|the\\s*list|oversized)';
const KNOWN_VARIANT_SUFFIX_RE = new RegExp(
  `\\s*(?:\\(${VARIANT_TERM_SRC}(?:[\\s,/+-]+${VARIANT_TERM_SRC}){0,3}\\)|\\s+-\\s+${VARIANT_TERM_SRC}\\b.*)$`,
  'i'
);

/** Common Dragon Shield / Sorted / Deckbox / MTGO set code aliases -> Scryfall set codes */
const SET_CODE_ALIASES: Record<string, string> = {
  DAR: 'DOM',
  CONF: 'CON',
  NEM: 'NMS',
  FBB: '3ED',
  FWB: '3ED',
  '4BB': '4BB',
  MYB: 'MB1',
  PLST: 'PLST',
  TSB: 'TSB',
  CM1: 'CM1',
  PMEI: 'PMEI',
  PRE: 'PMEI',
  FNM: 'PFNM',
  MPR: 'PMPR',
  JR: 'PJGP',
  GURU: 'PGRU',
  APAC: 'PALP',
  EURO: 'PELP',
  MED: 'MED',
  MS2: 'MPS',
  MS3: 'MP2',
  EXP: 'EXP',
  MPS: 'MPS',
  MP2: 'MP2',
  // Dragon Shield / Sorted Extras sheet codes (X + 3-letter set code)
  XDMR: 'DMR',
  XONE: 'ONE',
  XBRO: 'BRO',
  XMOM: 'MOM',
  XWOE: 'WOE',
  XLCI: 'LCI',
  XMKM: 'MKM',
  XOTJ: 'OTJ',
  XMH3: 'MH3',
  XBLB: 'BLB',
  XDSK: 'DSK',
  XFDN: 'FDN',
  XDFT: 'DFT',
  XTDM: 'TDM',
  XFIN: 'FIN',
  XEOE: 'EOE',
  XSPM: 'SPM',
  XTLA: 'TLA',
  XCMM: 'CMM',
  XLTR: 'LTR',
  X2X2: '2X2',
  XMH2: 'MH2',
  XNEO: 'NEO',
  XCLB: 'CLB',
  XSNC: 'SNC',
  XDMU: 'DMU',
};

function normalizeCsvCardName(raw: string): { cleanName: string; variantImpliesFoil: boolean } {
  let s = raw
    .replace(/[’‘`´]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/[–—]/g, '-')
    .replace(/\s+\/\s+/g, ' // ')
    .replace(/\s+/g, ' ')
    .trim();
  let variantImpliesFoil = false;
  for (let i = 0; i < 3; i++) {
    const m = s.match(KNOWN_VARIANT_SUFFIX_RE);
    if (!m) break;
    if (/\b(?:foil|etched)\b/i.test(m[0]) && !/\bnon[-\s]?foil\b/i.test(m[0])) {
      variantImpliesFoil = true;
    }
    const next = s.slice(0, m.index).trim();
    if (!next || next === s) break;
    s = next;
  }
  return { cleanName: s, variantImpliesFoil };
}

function normalizeImportedSetCode(raw: string, setColHeader: string): string | undefined {
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  // Avoid treating full English expansion words in Deckbox `Edition` column (e.g. "Beta", "Mirage", "Alpha") as set codes
  const looksLikeFullEditionWord = setColHeader === 'edition' && /^[A-Z][a-z]{3,}$/.test(trimmed);
  if (looksLikeFullEditionWord) return undefined;
  if (!/^[A-Za-z0-9]{2,6}$/.test(trimmed)) return undefined;
  const upper = trimmed.toUpperCase();
  if (Object.hasOwn(SET_CODE_ALIASES, upper)) {
    return SET_CODE_ALIASES[upper];
  }
  return upper;
}

const SCRYFALL_UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const CSV_FORMULA_PREFIX_RE =
  /^[\s\r\n\u0000-\u001F\u007F-\u009F\u00AD\u200B-\u200F\u202A-\u202E\u2060\u2066-\u2069\uFEFF]*[=+\-@|\t\r]/;

function unescapeFormulaPrefix(val: string): string {
  return val.replace(
    /^'(?=[\s\r\n\u0000-\u001F\u007F-\u009F\u00AD\u200B-\u200F\u202A-\u202E\u2060\u2066-\u2069\uFEFF]*[=+\-@|\t\r])/,
    ''
  );
}

/**
 * Exact-alias CSV parser (prevents `Set Name` from ever matching `Name` or `Set Code`!).
 */
export function parseCsvImport(
  text: string,
  preParsedRows?: string[][],
  options?: { usdToEurRate?: number }
): { entries: ParsedCardEntry[]; recognizedCols: string[] } {
  const rows = preParsedRows || parseCsvMatrix(text).rows;
  if (rows.length < 2) return { entries: [], recognizedCols: [] };

  const headersNorm = rows[0].map(normHeader);
  const findExact = (aliases: string[]) => {
    for (const alias of aliases) {
      const idx = headersNorm.indexOf(alias);
      if (idx >= 0) return idx;
    }
    return -1;
  };

  const nameIdx = findExact(HEADER_ALIASES.name);
  const simpleNameIdx = headersNorm.indexOf('simplename');
  if (nameIdx < 0) return { entries: [], recognizedCols: [] };

  const qtyIdx = findExact(HEADER_ALIASES.qty);
  const setIdx = findExact(HEADER_ALIASES.set);
  const numIdx = findExact(HEADER_ALIASES.collectorNumber);
  const foilIdx = findExact(HEADER_ALIASES.foil);
  const condIdx = findExact(HEADER_ALIASES.condition);
  const langIdx = findExact(HEADER_ALIASES.language);
  const priceIdx = findExact(HEADER_ALIASES.price);
  const purchasePriceIdx = findExact(HEADER_ALIASES.purchasePrice);
  const currencyIdx = findExact(HEADER_ALIASES.currency);
  const sfIdIdx = findExact(HEADER_ALIASES.scryfallId);
  const zoneIdx = findExact(HEADER_ALIASES.zone);
  const catIdx = findExact(HEADER_ALIASES.categories);
  const albumIdx = findExact(HEADER_ALIASES.album);
  const notesIdx = findExact(HEADER_ALIASES.notes);
  const setColHeader = setIdx >= 0 ? headersNorm[setIdx] : '';

  const recognizedCols: string[] = ['Nome'];
  if (qtyIdx >= 0) recognizedCols.push('Quantità');
  if (setIdx >= 0) recognizedCols.push('Set');
  if (numIdx >= 0) recognizedCols.push('Numero');
  if (foilIdx >= 0) recognizedCols.push('Foil');
  if (condIdx >= 0) recognizedCols.push('Condizione');
  if (langIdx >= 0) recognizedCols.push('Lingua');
  if (priceIdx >= 0) recognizedCols.push('Prezzo');
  if (sfIdIdx >= 0) recognizedCols.push('Scryfall ID');
  if (zoneIdx >= 0) recognizedCols.push('Zona');
  if (catIdx >= 0) recognizedCols.push('Categorie');
  if (albumIdx >= 0) recognizedCols.push('Album');
  if (notesIdx >= 0) recognizedCols.push('Note');

  const entries: ParsedCardEntry[] = [];
  for (let i = 1; i < rows.length; i++) {
    const cols = rows[i];
    // parseCsvMatrix already strips RFC-4180 quotes: preserve legitimate quotes/apostrophes in card names!
    // When both `Simple Name` and `Name` columns exist (e.g. Cardmarket/Deckbox), prefer non-empty `Simple Name`.
    const simpleName =
      simpleNameIdx >= 0 ? unescapeFormulaPrefix((cols[simpleNameIdx] || '').trim()).trim() : '';
    const primaryName = unescapeFormulaPrefix((cols[nameIdx] || '').trim()).trim();
    const rawName = simpleName || primaryName;
    if (!rawName) continue;
    const { cleanName: name, variantImpliesFoil } = normalizeCsvCardName(rawName);
    if (!name) continue;

    let qty = 1;
    if (qtyIdx >= 0) {
      const rawQty = (cols[qtyIdx] || '').trim();
      if (rawQty !== '') {
        const parsedQty = parseInt(rawQty, 10);
        if (Number.isFinite(parsedQty) && parsedQty <= 0) continue; // Skip 0-quantity rows
        qty = Number.isFinite(parsedQty) ? Math.min(9999, parsedQty) : 1;
      }
    }
    const setRaw = setIdx >= 0 ? (cols[setIdx] || '').trim() : '';
    const setCode = normalizeImportedSetCode(setRaw, setColHeader);
    const rawCollector = numIdx >= 0 ? unescapeFormulaPrefix((cols[numIdx] || '').trim()).replace(/^#/, '').trim() : '';
    const collectorNumber = rawCollector
      ? rawCollector.replace(/^([A-Za-z0-9★☆†‡φ+\-]+)\s*\/\s*\d+$/, '$1')
      : undefined;
    const sfRaw = sfIdIdx >= 0 ? (cols[sfIdIdx] || '').trim() : '';
    const scryfallId = sfRaw && SCRYFALL_UUID_RE.test(sfRaw) ? sfRaw : undefined;

    const foilRaw = foilIdx >= 0 ? (cols[foilIdx] || '').trim().toLowerCase() : '';
    const condRaw = condIdx >= 0 ? (cols[condIdx] || '').trim().toLowerCase() : '';
    const foilFromCol =
      ['foil', 'true', 'yes', 'y', '1', 'etched', 'si', 'sì', 'f'].includes(foilRaw) ||
      (/(?:^|[^a-z])(?:[a-z]*)(?:foil|etched)\b/.test(foilRaw) && !/\bnon[-\s]?foil\b/.test(foilRaw));
    const foilFromCondition =
      Boolean(condRaw) && /\b(?:foil|etched)\b/.test(condRaw) && !/\bnon[-\s]?foil\b/.test(condRaw);
    const foil = foilFromCol || foilFromCondition || variantImpliesFoil;
    const condition = condIdx >= 0 ? normalizeCondition(cols[condIdx]) : 'NM';
    const rawLangCell = langIdx >= 0 ? (cols[langIdx] || '').trim() : '';
    const language = rawLangCell ? normalizeLanguage(rawLangCell) : undefined;
    const currencyRaw = currencyIdx >= 0 ? (cols[currencyIdx] || '').trim() : undefined;
    const priceHeader = priceIdx >= 0 ? headersNorm[priceIdx] : '';
    const currencyHeader = currencyIdx >= 0 ? headersNorm[currencyIdx] : '';
    // Never apply `Purchase price currency` (e.g. USD) to an explicit EUR column or unrelated market price column
    const priceCurrencyHint =
      priceHeader === 'priceeur' || priceHeader === 'eur'
        ? undefined
        : currencyHeader === 'purchasepricecurrency' &&
          purchasePriceIdx >= 0 &&
          priceIdx !== purchasePriceIdx
        ? undefined
        : currencyRaw;
    const parsedCurrentPrice =
      priceIdx >= 0 ? parsePrice(cols[priceIdx], priceCurrencyHint, options?.usdToEurRate) : undefined;
    // When ManaBox/Dragon Shield exports only `Purchase price`, `priceIdx === purchasePriceIdx`: still preserve `purchasePriceEur`!
    const parsedPurchasePrice =
      purchasePriceIdx >= 0
        ? purchasePriceIdx === priceIdx
          ? parsedCurrentPrice
          : parsePrice(cols[purchasePriceIdx], currencyRaw, options?.usdToEurRate)
        : undefined;
    const priceEur =
      parsedCurrentPrice !== undefined && parsedCurrentPrice > 0
        ? parsedCurrentPrice
        : parsedPurchasePrice !== undefined && parsedPurchasePrice > 0
        ? parsedPurchasePrice
        : parsedCurrentPrice ?? parsedPurchasePrice;
    const purchasePriceEur =
      parsedPurchasePrice !== undefined && parsedPurchasePrice > 0 ? parsedPurchasePrice : undefined;
    const albumName = albumIdx >= 0 ? unescapeFormulaPrefix((cols[albumIdx] || '').trim()).trim() || undefined : undefined;
    const notes = notesIdx >= 0 ? unescapeFormulaPrefix((cols[notesIdx] || '').trim()).trim() || undefined : undefined;

    let zone: ParsedCardEntry['zone'] = 'mainboard';
    const zRaw = zoneIdx >= 0 ? (cols[zoneIdx] || '').trim().toLowerCase() : '';
    if (zRaw.includes('commander') || zRaw.includes('comandante')) zone = 'commander';
    else if (zRaw.includes('side') || (zoneIdx >= 0 && headersNorm[zoneIdx] === 'sideboarded' && ['yes', 'true', '1', 'y'].includes(zRaw))) zone = 'sideboard';
    else if (zRaw.includes('maybe') || zRaw.includes('consider')) zone = 'maybeboard';

    let customGroups: string[] | undefined;
    if (catIdx >= 0 && cols[catIdx]) {
      const cleanedCatsRaw = unescapeFormulaPrefix(cols[catIdx])
        .trim()
        .replace(/^\[(.*)\]$/, '$1');
      const cats = cleanedCatsRaw
        .split(/[,|;]/)
        .map((s) => unescapeFormulaPrefix(s.trim()).replace(/\{[^}]*\}/g, '').trim())
        .filter(Boolean);
      const exactZoneCat = cats.find((c) => {
        const lc = c.toLowerCase();
        return lc === 'commander' || lc === 'comandante' || lc === 'sideboard' || lc === 'maybeboard' || lc === 'considering';
      });
      if (zoneIdx < 0 && exactZoneCat) {
        const lc = exactZoneCat.toLowerCase();
        if (lc === 'commander' || lc === 'comandante') zone = 'commander';
        else if (lc === 'sideboard') zone = 'sideboard';
        else zone = 'maybeboard';
      }
      const nonZoneCats = cats.filter((c) => {
        const lc = c.toLowerCase();
        return lc !== 'commander' && lc !== 'comandante' && lc !== 'sideboard' && lc !== 'maybeboard' && lc !== 'considering';
      });
      if (nonZoneCats.length) customGroups = nonZoneCats;
    }

    entries.push({
      name,
      qty,
      scryfallId,
      setCode,
      collectorNumber,
      foil,
      condition,
      language,
      priceEur,
      ...(purchasePriceEur !== undefined ? { purchasePriceEur } : {}),
      albumName,
      notes,
      zone,
      customGroups,
    });
  }

  return { entries, recognizedCols };
}

/**
 * Parses Moxfield / Arena / MTGO / Archidekt TXT decklists with sections,
 * Archidekt ^Have^ tags, etched foils, #CustomGroups, SB:, *CMDR*, and # comments.
 */
const TXT_IGNORED_CATEGORY_HEADERS = new Set([
  'creature',
  'creatures',
  'creature spells',
  'land',
  'lands',
  'basic lands',
  'nonbasic lands',
  'instant',
  'instants',
  'sorcery',
  'sorceries',
  'instants & sorceries',
  'instants and sorceries',
  'artifact',
  'artifacts',
  'enchantment',
  'enchantments',
  'artifacts & enchantments',
  'artifacts and enchantments',
  'planeswalker',
  'planeswalkers',
  'battle',
  'battles',
  'spell',
  'spells',
  'noncreature spells',
  'other spells',
  'other',
  'tokens',
  'ramp',
  'removal',
  'draw',
  'card draw',
  'board wipes',
  'wipes',
  'protection',
  'tutors',
  'terre',
  'istantanei',
  'stregonerie',
  'artefatti',
  'incantesimi',
  'battaglie',
]);

const ARCHIDEKT_CATEGORY_WORDS = new Set([
  'commander',
  'comandante',
  'sideboard',
  'maybeboard',
  'considering',
  'ramp',
  'draw',
  'removal',
  'wipe',
  'wipes',
  'land',
  'lands',
  'creature',
  'creatures',
  'artifact',
  'artifacts',
  'enchantment',
  'enchantments',
  'instant',
  'instants',
  'sorcery',
  'sorceries',
  'planeswalker',
  'planeswalkers',
  'protection',
  'tutor',
  'tutors',
  'synergy',
  'interaction',
  'finisher',
  'wincon',
  'combo',
  'recursion',
  'card draw',
  'board wipe',
  'terre',
  'rimozioni',
  'pescata',
  'protezione',
  'sinergia',
]);

export function parseTxtDecklist(text: string): ParsedCardEntry[] {
  const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/);
  const entries: ParsedCardEntry[] = [];
  let currentZone: ParsedCardEntry['zone'] = 'mainboard';
  let seenCommanderCards = false;
  let seenCompanionCards = false;
  let inMetadataSection = false;
  let inCompanionSection = false;
  const companionNamesSeen = new Set<string>();

  for (const rawLine of lines) {
    const line = rawLine.trim().slice(0, 500);
    if (!line) {
      inMetadataSection = false;
      // Moxfield / MTGA plain exports put a blank line after `Commander\n1 Atraxa` or `Companion\n1 Lurrus`
      if (currentZone === 'commander' && seenCommanderCards) {
        currentZone = 'mainboard';
      } else if (inCompanionSection && seenCompanionCards) {
        currentZone = 'mainboard';
      }
      inCompanionSection = false;
      continue;
    }

    // Recognize section headers with optional leading "//", optional count like "Sideboard (15)" or trailing ":"
    const headerCandidate = line
      .replace(/^\/\/\s*/, '')
      .replace(/\s*\(\d+\)\s*$/, '')
      .replace(/:$/, '')
      .trim()
      .toLowerCase();

    if (headerCandidate === 'commander' || headerCandidate === 'comandante' || headerCandidate === 'cmd') {
      currentZone = 'commander';
      seenCommanderCards = false;
      inMetadataSection = false;
      inCompanionSection = false;
      continue;
    }
    if (headerCandidate === 'deck' || headerCandidate === 'mainboard' || headerCandidate === 'main' || headerCandidate === 'mazzo') {
      currentZone = 'mainboard';
      inMetadataSection = false;
      inCompanionSection = false;
      continue;
    }
    if (headerCandidate === 'companion' || headerCandidate === 'compagno') {
      currentZone = 'sideboard';
      seenCompanionCards = false;
      inMetadataSection = false;
      inCompanionSection = true;
      continue;
    }
    if (headerCandidate === 'sideboard' || headerCandidate === 'side' || headerCandidate === 'sb') {
      currentZone = 'sideboard';
      inMetadataSection = false;
      inCompanionSection = false;
      continue;
    }
    if (headerCandidate === 'maybeboard' || headerCandidate === 'maybe' || headerCandidate === 'considering') {
      currentZone = 'maybeboard';
      inMetadataSection = false;
      inCompanionSection = false;
      continue;
    }
    if (headerCandidate === 'about') {
      inMetadataSection = true;
      inCompanionSection = false;
      continue;
    }
    const BASIC_LAND_LINE_RE = /^(?:snow-covered\s+)?(?:plains|island|swamp|mountain|forest|wastes)\s*\(\d+\)\s*$/i;
    if (
      !/^\d/.test(line) &&
      !BASIC_LAND_LINE_RE.test(line) &&
      (TXT_IGNORED_CATEGORY_HEADERS.has(headerCandidate) || /\s\(\d+\)\s*$/.test(line))
    ) {
      continue;
    }

    if (inMetadataSection || line.startsWith('//') || line.startsWith('--') || line.startsWith('#')) {
      continue;
    }

    let lineZone = currentZone;
    let body = line;
    if (/^sb:\s*/i.test(body)) {
      lineZone = 'sideboard';
      body = body.replace(/^sb:\s*/i, '');
    }

    // Strip Archidekt trailing collection tags like ^Have,#37d67a^
    body = body.replace(/\s+\^[^^]+\^\s*$/, '').trim();

    // Normalize collector number prefixed with `#` right after (SET) / [SET] (e.g. "(CMM) #410") before #Tag parsing
    body = body.replace(/(\([A-Za-z0-9]{2,6}\)|\[[A-Za-z0-9]{2,6}\])\s+#([A-Za-z0-9★☆†‡φ+\-]+\*?)(?=\s|$)/, '$1 $2');

    // Extract inline Moxfield/Archidekt custom group tags including multi-word Moxfield tags like "#Card Draw #Board Wipe"
    // without swallowing trailing Archidekt [Category] brackets!
    const customGroups: string[] = [];
    const firstHashIdx = body.search(/\s+#!?[^\s#]/);
    if (firstHashIdx >= 0) {
      const beforeTags = body.slice(0, firstHashIdx).trim();
      const tagTail = body.slice(firstHashIdx).trim();
      let tagTailForTags = tagTail;
      let trailingBracketSuffix = '';
      const bracketInTail = tagTailForTags.match(/\s*(\[[^\]]+\])\s*$/);
      if (bracketInTail) {
        trailingBracketSuffix = bracketInTail[1];
        tagTailForTags = tagTailForTags.slice(0, tagTailForTags.length - bracketInTail[0].length).trim();
      }
      // Preserve any trailing markers (*F*, *CMDR*, [Category]) that appear after tags
      const cleanedTagTail = tagTailForTags
        .replace(/\*CMDR\*/gi, '')
        .replace(/\*[fFeE]\*/g, '')
        .trim();
      for (const rawTag of cleanedTagTail.split(/\s+#!?/)) {
        const cleanTag = rawTag.replace(/^#!?/, '').replace(/_/g, ' ').trim();
        if (cleanTag) customGroups.push(cleanTag);
      }
      // Keep any *CMDR*, *F*, or [Category] markers that were inside the tag tail so they still register
      const preservedFlags: string[] = [];
      if (/\*CMDR\*/i.test(tagTailForTags)) preservedFlags.push('*CMDR*');
      if (/\*[fFeE]\*/.test(tagTailForTags)) preservedFlags.push('*F*');
      if (trailingBracketSuffix) preservedFlags.push(trailingBracketSuffix);
      body = [beforeTags, ...preservedFlags].filter(Boolean).join(' ').trim();
    }

    // Detect *CMDR* and Foil/Etched markers (including trailing `410*` or ` *` notation)
    let foil = false;
    if (/\*CMDR\*/i.test(body)) {
      lineZone = 'commander';
      body = body.replace(/\*CMDR\*/gi, '').trim();
    }
    if (/\*[fFeE]\*|\([fFeE]\)|\[[fFeE]\]|\(foil\)|\[foil\]|\(etched\)|\[etched\]/i.test(body)) {
      foil = true;
      body = body.replace(/\*[fFeE]\*|\([fFeE]\)|\[[fFeE]\]|\(foil\)|\[foil\]|\(etched\)|\[etched\]/gi, '').trim();
    }
    if (/\*(?=\s+(?:\[|$))|\*$/.test(body)) {
      foil = true;
      body = body.replace(/\*(?=\s+(?:\[|$))|\*$/g, '').trim();
    }

    const applyArchidektCategories = (rawCatsStr: string) => {
      const tokens = rawCatsStr
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      for (const rawTok of tokens) {
        const hasNoDeckFlag = /\{noDeck\}/i.test(rawTok);
        const cat = rawTok.replace(/\{[^}]*\}/g, '').trim();
        if (hasNoDeckFlag && lineZone === 'mainboard') {
          lineZone = 'maybeboard';
        }
        if (!cat) continue;
        const lc = cat.toLowerCase();
        if (lc === 'commander' || lc === 'comandante') lineZone = 'commander';
        else if (lc === 'sideboard') lineZone = 'sideboard';
        else if (lc === 'maybeboard' || lc === 'considering') lineZone = 'maybeboard';
        else customGroups.push(cat);
      }
    };

    // Extract Archidekt trailing [Category,Tag] brackets:
    // 1) When a (SET) code precedes them, e.g. "1x Sol Ring (cmm) 410 [Ramp,Artifact]" or "[Commander{top}]"
    const archBracketMatch = body.match(/^(.+?\([A-Za-z0-9]{2,6}\)(?:\s+[A-Za-z0-9★☆†‡φ+\-]+)?)\s+\[([^\]]+)\]\s*$/);
    if (archBracketMatch) {
      body = archBracketMatch[1].trim();
      applyArchidektCategories(archBracketMatch[2]);
    } else {
      // 2) Without (SET), e.g. "1x Sol Ring [Ramp,Artifact]" or "1x Sol Ring [Commander{top}]" (preserving "[2XM]" set codes)
      const trailingBracket = body.match(/^(.+?)\s+\[([^\]]+)\]\s*$/);
      if (trailingBracket) {
        const content = trailingBracket[2].trim();
        const cleanedContent = content.replace(/\{[^}]*\}/g, '').trim();
        const isLikelySetCode =
          !content.includes('{') &&
          /^[A-Z0-9]{2,6}$/.test(content) &&
          !ARCHIDEKT_CATEGORY_WORDS.has(content.toLowerCase());
        const isCategoryBracket =
          !isLikelySetCode &&
          (content.includes(',') ||
            content.includes(' ') ||
            content.includes('{') ||
            cleanedContent.length > 6 ||
            ARCHIDEKT_CATEGORY_WORDS.has(cleanedContent.toLowerCase()));
        if (isCategoryBracket) {
          body = trailingBracket[1].trim();
          applyArchidektCategories(content);
        }
      }
    }

    // Match: "2x Sol Ring (CMM) 410", "100 Island", "1 Lightning Bolt (M10) 146/249", or "1 Atraxa [2XM] 190★"
    // Require matching bracket delimiters ((SET) or [SET]) and explicit `x` for 4+ digit quantities so "1996 World Champion" stays intact.
    const match = body.match(
      /^(?:(?:(\d+)\s*[xX×]|(\d{1,3}))\s+)?(.+?)(?:\s+(?:\(([A-Za-z0-9]{2,6})\)|\[([A-Za-z0-9]{2,6})\])(?:\s+([A-Za-z0-9★☆†‡φ+\-/]+))?)?$/
    );
    if (!match) continue;

    const rawQtyStr = match[1] ?? match[2];
    if (rawQtyStr !== undefined && parseInt(rawQtyStr, 10) <= 0) continue;
    let qty = rawQtyStr ? Math.max(1, Math.min(9999, parseInt(rawQtyStr, 10))) : 1;
    // Normalize single-slash or triple-slash split/DFC cards (e.g. "Fire / Ice" or "Fire /// Ice" -> "Fire // Ice")
    const name = match[3].trim().replace(/\s+\/{1,3}\s+/g, ' // ');
    const rawSet = match[4] || match[5];
    const NON_SET_PAREN_TAGS = new Set([
      'PROMO',
      'LIST',
      'RETRO',
      'ANIME',
      'SURGE',
      'HALO',
      'ALT',
      'FULL',
      'FOIL',
      'ETCHED',
      'IT',
      'EN',
      'DE',
      'FR',
      'ES',
      'JP',
      'PT',
      'RU',
      'KR',
      'CN',
    ]);
    const upperSet = rawSet ? rawSet.toUpperCase() : undefined;
    const isVariantOrLangTag = Boolean(upperSet && NON_SET_PAREN_TAGS.has(upperSet));
    const setCode =
      upperSet && !isVariantOrLangTag
        ? Object.hasOwn(SET_CODE_ALIASES, upperSet)
          ? SET_CODE_ALIASES[upperSet]
          : upperSet
        : undefined;
    // Strip "/Total" suffix on collector numbers (e.g. "146/249" -> "146") so Scryfall Pass 1 matches exact printing
    const rawCnToken = !isVariantOrLangTag && match[6] ? match[6].trim() : undefined;
    const collectorNumber = rawCnToken ? rawCnToken.replace(/\/\d+$/, '') : undefined;
    const detectedLangFromTag =
      isVariantOrLangTag && upperSet && ['IT', 'EN', 'DE', 'FR', 'ES', 'JP', 'PT', 'RU', 'KR', 'CN'].includes(upperSet)
        ? upperSet
        : undefined;

    if (!name) continue;
    if (lineZone === 'commander') seenCommanderCards = true;
    const normKey = name.toLowerCase();
    if (inCompanionSection) {
      seenCompanionCards = true;
      companionNamesSeen.add(normKey);
    } else if (lineZone === 'sideboard' && companionNamesSeen.has(normKey)) {
      // MTG Arena exports list the Companion in BOTH `Companion` and `Sideboard` — deduplicate 1 copy
      companionNamesSeen.delete(normKey);
      if (qty <= 1) continue;
      qty -= 1;
    }
    entries.push({
      name,
      qty,
      setCode,
      collectorNumber,
      foil,
      language: detectedLangFromTag,
      condition: 'NM',
      zone: lineZone,
      customGroups: customGroups.length ? customGroups : undefined,
    });
  }

  return entries;
}

/**
 * Safely auto-detects CSV vs TXT (NEVER breaks on TXT lines containing commas in card names!).
 * Rejects JSON objects/arrays explicitly so backup JSON files aren't misparsed as TXT card names.
 */
export function parseImportContentAuto(
  rawText: string,
  filename = '',
  options?: { usdToEurRate?: number }
): UnifiedImportParseResult {
  const trimmed = rawText.replace(/^\uFEFF/, '').trim();
  if (/\.json$/i.test(filename) || trimmed.startsWith('{') || trimmed.startsWith('[')) {
    try {
      const parsed = JSON.parse(trimmed);
      if (parsed && typeof parsed === 'object') {
        return {
          entries: [],
          isCsv: false,
          recognizedCols: [],
          rejectedReason:
            'Hai incollato o caricato un contenuto in formato JSON. Per ripristinare un backup Arcane Vault, usa la sezione "Ripristino Backup JSON" qui sotto.',
        };
      }
    } catch {
      if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
        return {
          entries: [],
          isCsv: false,
          recognizedCols: [],
          rejectedReason:
            'Il testo sembra un oggetto JSON non valido come lista CSV/TXT. Usa il formato lista carte o la sezione Ripristino Backup JSON.',
        };
      }
    }
  }

  const isExplicitTxt = /\.(txt|dec|mwdeck)$/i.test(filename);
  if (!isExplicitTxt) {
    const { rows } = parseCsvMatrix(rawText);
    if (rows.length >= 2 && rows[0].length >= 2) {
      const csvRes = parseCsvImport(rawText, rows, options);
      if (csvRes.entries.length > 0) {
        return { entries: csvRes.entries, isCsv: true, recognizedCols: csvRes.recognizedCols };
      }
    }
  }
  const txtEntries = parseTxtDecklist(rawText);
  return { entries: txtEntries, isCsv: false, recognizedCols: [] };
}

export function exportDeckToTxt(deck: DeckRecord): string {
  const out: string[] = [];
  const mainboard = Array.isArray(deck.mainboard) ? deck.mainboard : [];
  const sideboard = Array.isArray(deck.sideboard) ? deck.sideboard : [];
  const maybeboard = Array.isArray(deck.maybeboard) ? deck.maybeboard : [];
  const formatLine = (c: {
    name: string;
    qty?: number;
    setCode?: string;
    collectorNumber?: string;
    foil?: boolean;
    customGroups?: string[];
    customGroup?: string;
  }, fixedQty?: number) => {
    const qty = fixedQty ?? c.qty ?? 1;
    const cleanSet = c.setCode && c.setCode !== '???' ? c.setCode : '';
    const setPart = cleanSet ? ` (${cleanSet})${c.collectorNumber ? ` ${c.collectorNumber}` : ''}` : '';
    const foilPart = c.foil ? ' *F*' : '';
    const groups = Array.from(
      new Set([
        ...(Array.isArray(c.customGroups) ? c.customGroups : []),
        ...(c.customGroup ? [c.customGroup] : []),
      ].map((g) => g.trim()).filter(Boolean))
    );
    const groupPart = groups.length
      ? ' ' + groups.map((g) => `#${g.replace(/\s+/g, '_')}`).join(' ')
      : '';
    return `${qty} ${c.name}${setPart}${foilPart}${groupPart}`;
  };

  if (deck.commander || deck.partnerCommander) {
    out.push('Commander');
    if (deck.commander) out.push(formatLine(deck.commander, 1));
    if (deck.partnerCommander) out.push(formatLine(deck.partnerCommander, 1));
    out.push('');
  }
  out.push('Deck');
  for (const c of mainboard) {
    out.push(formatLine(c));
  }
  if (sideboard.length) {
    out.push('', 'Sideboard');
    for (const c of sideboard) {
      out.push(formatLine(c));
    }
  }
  if (maybeboard.length) {
    out.push('', 'Maybeboard');
    for (const c of maybeboard) {
      out.push(formatLine(c));
    }
  }
  return out.join('\n');
}

export function exportDeckToChatSummary(
  deck: DeckRecord,
  stats: { avgCmc: number; totalLands: number; powerScore: number; bracket?: number }
): string {
  const mainboard = Array.isArray(deck.mainboard) ? deck.mainboard : [];
  const sideboard = Array.isArray(deck.sideboard) ? deck.sideboard : [];
  const totalMain =
    (deck.commander ? 1 : 0) +
    (deck.partnerCommander ? 1 : 0) +
    mainboard.reduce((s, c) => s + (c.qty || 1), 0);
  const totalValue =
    (deck.commander?.priceEur || 0) +
    (deck.partnerCommander?.priceEur || 0) +
    [...mainboard, ...sideboard].reduce((s, c) => s + (c.priceEur || 0) * (c.qty || 1), 0);

  const safeAvgCmc = Number.isFinite(stats.avgCmc) ? stats.avgCmc : 0;
  const safePowerScore = Number.isFinite(stats.powerScore) ? stats.powerScore : 0;
  const commanderNames = [deck.commander?.name, deck.partnerCommander?.name].filter(Boolean);

  const lines: string[] = [
    `🃏 *${deck.name}* (${deck.format})`,
    commanderNames.length > 0 ? `👑 Comandante: ${commanderNames.join(' + ')}` : '',
    `📊 ${totalMain} carte • ${stats.totalLands} terre • CMC medio ${safeAvgCmc.toFixed(2)}`,
    `⚡ Power Level: ${safePowerScore}/10${stats.bracket ? ` • 🏆 Bracket ${stats.bracket}` : ''} • 💶 Stima: ${formatEur(totalValue)}`,
    '',
  ].filter((x, idx) => idx === 4 || Boolean(x));

  const byType = new Map<string, typeof mainboard>();
  for (const c of mainboard) {
    const t = getPrimaryCardTypeLabel(c.typeLine);
    if (!byType.has(t)) byType.set(t, []);
    byType.get(t)!.push(c);
  }

  for (const [type, cards] of byType.entries()) {
    const cnt = cards.reduce((s, c) => s + (c.qty || 1), 0);
    lines.push(`*${type} (${cnt})*`);
    for (const c of cards.sort((a, b) => a.name.localeCompare(b.name))) {
      lines.push(`• ${c.qty || 1}x ${c.name}`);
    }
    lines.push('');
  }

  return lines.join('\n').trim();
}

export function escapeCsvCell(v: unknown): string {
  let s = String(v ?? '');
  // Prevent CSV formula injection in Excel/LibreOffice (including zero-width, Unicode bidi & control char bypasses)
  if (CSV_FORMULA_PREFIX_RE.test(s)) {
    s = `'${s}`;
  }
  return /[",\n\r;\t]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function exportCollectionToCsv(cards: CardRecord[], albums: Album[] = []): string {
  const albumById = new Map(albums.map((a) => [a.id, getFolderPathLabel(albums, a.id) || a.name]));
  const esc = escapeCsvCell;
  const header = [
    'Quantity',
    'Name',
    'Set Code',
    'Collector Number',
    'Scryfall ID',
    'Condition',
    'Language',
    'Foil',
    'Price EUR',
    'Album',
    'Rarity',
    'Type',
    'Tags',
    'Notes',
  ];
  const rows = cards.map((c) =>
    [
      c.qty,
      c.name,
      c.setCode,
      c.collectorNumber || '',
      c.scryfallId || '',
      c.condition,
      c.language || 'IT',
      c.foil ? 'foil' : 'normal',
      (Number.isFinite(Number(c.priceEur)) ? Number(c.priceEur) : 0).toFixed(2),
      albumById.get(c.albumId) || c.albumId,
      c.rarity || '',
      c.typeLine || '',
      (c.tags || []).join('|'),
      c.notes || '',
    ]
      .map(esc)
      .join(',')
  );
  return `\uFEFF${[header.join(','), ...rows].join('\n')}`;
}

export const SAMPLE_COLLECTION_CSV = `Quantity,Name,Set,Condition,Language,Foil,Price
1,Sol Ring,CMM,NM,IT,normal,1.50
1,Rhystic Study,WOT,NM,EN,foil,42.00
4,Lightning Bolt,2X2,EX,IT,normal,1.20`;

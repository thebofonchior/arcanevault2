import type { Album, CardCondition, CardRecord, DeckRecord, DeckZone } from '../types/mtg';
import { formatEur, getPrimaryCardTypeLabel } from './mtgUtils';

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
  zone: DeckZone | 'commander';
  customGroups?: string[];
}

export interface UnifiedImportParseResult {
  entries: ParsedCardEntry[];
  isCsv: boolean;
  recognizedCols: string[];
}

/**
 * True RFC-4180 character-by-character CSV parser supporting embedded newlines inside quoted fields.
 */
export function parseCsvMatrix(rawText: string): { rows: string[][]; delimiter: string } {
  const clean = rawText.replace(/^\uFEFF/, '');
  const firstLineEnd = clean.indexOf('\n');
  const firstLine = firstLineEnd >= 0 ? clean.slice(0, firstLineEnd) : clean;
  const commaCount = (firstLine.match(/,/g) || []).length;
  const semiCount = (firstLine.match(/;/g) || []).length;
  const tabCount = (firstLine.match(/\t/g) || []).length;
  const delimiter = tabCount > commaCount && tabCount > semiCount ? '\t' : semiCount > commaCount ? ';' : ',';

  const rows: string[][] = [];
  let row: string[] = [];
  let cur = '';
  let inQuotes = false;

  for (let i = 0; i < clean.length; i++) {
    const ch = clean[i];
    if (ch === '"') {
      if (inQuotes && clean[i + 1] === '"') {
        cur += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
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
  const up = (raw || '').trim().toUpperCase().replace(/_/g, ' ');
  if (!up) return 'NM';
  if (up === 'NM' || up === 'M' || up === 'MT' || up.includes('NEAR MINT') || up === 'MINT') return 'NM';
  if (up === 'EX' || up.includes('EXCELLENT')) return 'EX';
  if (up === 'GD' || up === 'MP' || up.includes('GOOD') || up.includes('MODERATE')) return 'GD';
  if (up === 'LP' || up === 'SP' || up.includes('LIGHT')) return 'LP';
  if (up === 'PL' || up === 'HP' || up.includes('HEAV') || up.includes('PLAYED')) return 'PL';
  if (up === 'PO' || up === 'DMG' || up.includes('POOR') || up.includes('DAMAG')) return 'PO';
  return 'NM';
}

function normalizeLanguage(raw?: string): string {
  const up = (raw || '').trim().toUpperCase();
  if (!up) return 'IT';
  if (up.startsWith('IT')) return 'IT';
  if (up.startsWith('EN') || up.startsWith('ING')) return 'EN';
  if (up.startsWith('JA') || up.startsWith('JP')) return 'JP';
  if (up.startsWith('DE') || up.startsWith('GER') || up.startsWith('TED')) return 'DE';
  if (up.startsWith('FR')) return 'FR';
  if (up.startsWith('ES') || up.startsWith('SP')) return 'ES';
  if (up.startsWith('PT') || up.startsWith('POR')) return 'PT';
  if (up.startsWith('KO')) return 'KO';
  if (up.startsWith('RU')) return 'RU';
  if (up.startsWith('ZH') || up.startsWith('CH') || up.startsWith('ZHS') || up.startsWith('ZHT')) return 'ZH';
  return up.slice(0, 2);
}

function parsePrice(raw?: string): number | undefined {
  if (!raw) return undefined;
  let cleaned = raw.replace(/[€$£\s]/g, '');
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
    cleaned = cleaned.replace(',', '.');
  }
  const num = parseFloat(cleaned);
  return Number.isFinite(num) && num > 0 ? num : undefined;
}

const HEADER_ALIASES = {
  name: ['name', 'cardname', 'nome', 'carta', 'nomecarta', 'productname', 'card', 'title', 'englishname', 'localname', 'nomeitaliano'],
  qty: ['quantity', 'count', 'qty', 'qta', 'tradelistcount', 'amount', 'quantita', 'copies'],
  set: ['setcode', 'editioncode', 'set', 'edition', 'edizione', 'codiceset', 'expansioncode'],
  collectorNumber: ['collectornumber', 'cardnumber', 'number', 'cn', 'numero'],
  foil: ['foil', 'finish', 'printing', 'isfoil'],
  condition: ['condition', 'condizione'],
  language: ['language', 'lang', 'lingua'],
  price: ['purchaseprice', 'priceeur', 'price', 'prezzo', 'pricebought', 'eur', 'value', 'avg'],
  scryfallId: ['scryfallid', 'scryfall', 'idscryfall'],
  zone: ['board', 'section', 'zone', 'zona', 'category', 'categories'],
};

/**
 * Exact-alias CSV parser (prevents `Set Name` from ever matching `Name` or `Set Code`!).
 */
export function parseCsvImport(text: string): { entries: ParsedCardEntry[]; recognizedCols: string[] } {
  const { rows } = parseCsvMatrix(text);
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
  if (nameIdx < 0) return { entries: [], recognizedCols: [] };

  const qtyIdx = findExact(HEADER_ALIASES.qty);
  const setIdx = findExact(HEADER_ALIASES.set);
  const numIdx = findExact(HEADER_ALIASES.collectorNumber);
  const foilIdx = findExact(HEADER_ALIASES.foil);
  const condIdx = findExact(HEADER_ALIASES.condition);
  const langIdx = findExact(HEADER_ALIASES.language);
  const priceIdx = findExact(HEADER_ALIASES.price);
  const sfIdIdx = findExact(HEADER_ALIASES.scryfallId);
  const zoneIdx = findExact(HEADER_ALIASES.zone);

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

  const entries: ParsedCardEntry[] = [];
  for (let i = 1; i < rows.length; i++) {
    const cols = rows[i];
    const name = (cols[nameIdx] || '').replace(/^["']|["']$/g, '').trim();
    if (!name) continue;

    const qty = qtyIdx >= 0 ? Math.max(1, parseInt(cols[qtyIdx] || '1', 10) || 1) : 1;
    const setRaw = setIdx >= 0 ? (cols[setIdx] || '').trim() : '';
    const setCode = /^[A-Za-z0-9]{2,6}$/.test(setRaw) ? setRaw.toUpperCase() : undefined;
    const collectorNumber = numIdx >= 0 ? (cols[numIdx] || '').trim() || undefined : undefined;
    const scryfallId = sfIdIdx >= 0 ? (cols[sfIdIdx] || '').trim() || undefined : undefined;

    const foilRaw = foilIdx >= 0 ? (cols[foilIdx] || '').trim().toLowerCase() : '';
    const foil = ['foil', 'true', 'yes', 'y', '1', 'etched', 'si', 'sì', 'f'].includes(foilRaw);
    const condition = condIdx >= 0 ? normalizeCondition(cols[condIdx]) : 'NM';
    const language = langIdx >= 0 ? normalizeLanguage(cols[langIdx]) : 'IT';
    const priceEur = priceIdx >= 0 ? parsePrice(cols[priceIdx]) : undefined;

    let zone: ParsedCardEntry['zone'] = 'mainboard';
    const zRaw = zoneIdx >= 0 ? (cols[zoneIdx] || '').toLowerCase() : '';
    if (zRaw.includes('commander') || zRaw.includes('comandante')) zone = 'commander';
    else if (zRaw.includes('side')) zone = 'sideboard';
    else if (zRaw.includes('maybe') || zRaw.includes('consider')) zone = 'maybeboard';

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
      zone,
    });
  }

  return { entries, recognizedCols };
}

/**
 * Parses Moxfield / Arena / MTGO / Archidekt TXT decklists with sections,
 * Archidekt ^Have^ tags, etched foils, #CustomGroups, SB:, *CMDR*, and # comments.
 */
export function parseTxtDecklist(text: string): ParsedCardEntry[] {
  const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/);
  const entries: ParsedCardEntry[] = [];
  let currentZone: ParsedCardEntry['zone'] = 'mainboard';

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith('//') || line.startsWith('--') || line.startsWith('#')) continue;

    const lower = line.toLowerCase().replace(/:$/, '').trim();
    if (lower === 'commander' || lower === 'comandante' || lower === 'cmd') {
      currentZone = 'commander';
      continue;
    }
    if (lower === 'deck' || lower === 'mainboard' || lower === 'main' || lower === 'mazzo') {
      currentZone = 'mainboard';
      continue;
    }
    if (lower === 'sideboard' || lower === 'side' || lower === 'sb') {
      currentZone = 'sideboard';
      continue;
    }
    if (lower === 'maybeboard' || lower === 'maybe' || lower === 'considering') {
      currentZone = 'maybeboard';
      continue;
    }
    if (lower === 'companion' || lower === 'compagno' || lower === 'about') {
      continue;
    }

    let lineZone = currentZone;
    let body = line;
    if (/^sb:\s*/i.test(body)) {
      lineZone = 'sideboard';
      body = body.replace(/^sb:\s*/i, '');
    }

    // Strip Archidekt trailing collection tags like ^Have,#Tag^
    body = body.replace(/\s+\^[^^]+\^\s*$/, '').trim();

    // Extract inline Moxfield/Archidekt custom group tags like #Ramp #!Card_Draw
    const customGroups: string[] = [];
    body = body
      .replace(/\s+#!?([^\s#]+)/g, (_, tag: string) => {
        customGroups.push(tag.replace(/_/g, ' '));
        return '';
      })
      .trim();

    // Detect *CMDR* and Foil/Etched markers
    let foil = false;
    if (/\*CMDR\*/i.test(body)) {
      lineZone = 'commander';
      body = body.replace(/\*CMDR\*/gi, '').trim();
    }
    if (/\*[fFeE]\*|\(foil\)|\[foil\]|\(etched\)|\[etched\]/i.test(body)) {
      foil = true;
      body = body.replace(/\*[fFeE]\*|\(foil\)|\[foil\]|\(etched\)|\[etched\]/gi, '').trim();
    }

    // Match: "2x Sol Ring (CMM) 410" or "1 Atraxa, Praetors' Voice [2XM] 190★"
    const match = body.match(
      /^(?:(\d+)\s*[xX×]?\s+)?(.+?)(?:\s+[\(\[]([A-Za-z0-9]{2,6})[\)\]]\s*([A-Za-z0-9★†‡\-]+)?)?$/
    );
    if (!match) continue;

    const qty = match[1] ? Math.max(1, parseInt(match[1], 10)) : 1;
    const name = match[2].trim();
    const setCode = match[3] ? match[3].toUpperCase() : undefined;
    const collectorNumber = match[4] ? match[4].trim() : undefined;

    if (!name) continue;
    entries.push({
      name,
      qty,
      setCode,
      collectorNumber,
      foil,
      language: 'IT',
      condition: 'NM',
      zone: lineZone,
      customGroups: customGroups.length ? customGroups : undefined,
    });
  }

  return entries;
}

/**
 * Safely auto-detects CSV vs TXT (NEVER breaks on TXT lines containing commas in card names!).
 */
export function parseImportContentAuto(rawText: string, filename = ''): UnifiedImportParseResult {
  const isExplicitTxt = /\.(txt|dec|mwdeck)$/i.test(filename);
  if (!isExplicitTxt) {
    const csvRes = parseCsvImport(rawText);
    if (csvRes.entries.length > 0) {
      return { entries: csvRes.entries, isCsv: true, recognizedCols: csvRes.recognizedCols };
    }
  }
  const txtEntries = parseTxtDecklist(rawText);
  return { entries: txtEntries, isCsv: false, recognizedCols: [] };
}

export function exportDeckToTxt(deck: DeckRecord): string {
  const out: string[] = [];
  if (deck.commander) {
    out.push('Commander');
    out.push(`1 ${deck.commander.name}${deck.commander.setCode ? ` (${deck.commander.setCode})` : ''}`);
    if (deck.partnerCommander) {
      out.push(`1 ${deck.partnerCommander.name}${deck.partnerCommander.setCode ? ` (${deck.partnerCommander.setCode})` : ''}`);
    }
    out.push('');
  }
  out.push('Deck');
  for (const c of deck.mainboard) {
    out.push(`${c.qty} ${c.name}${c.setCode ? ` (${c.setCode})` : ''}${c.foil ? ' *F*' : ''}`);
  }
  if (deck.sideboard.length) {
    out.push('', 'Sideboard');
    for (const c of deck.sideboard) {
      out.push(`${c.qty} ${c.name}${c.setCode ? ` (${c.setCode})` : ''}`);
    }
  }
  if (deck.maybeboard.length) {
    out.push('', 'Maybeboard');
    for (const c of deck.maybeboard) {
      out.push(`${c.qty} ${c.name}${c.setCode ? ` (${c.setCode})` : ''}`);
    }
  }
  return out.join('\n');
}

export function exportDeckToChatSummary(
  deck: DeckRecord,
  stats: { avgCmc: number; totalLands: number; powerScore: number; bracket?: number }
): string {
  const totalMain =
    (deck.commander ? 1 : 0) +
    (deck.partnerCommander ? 1 : 0) +
    deck.mainboard.reduce((s, c) => s + (c.qty || 1), 0);
  const totalValue =
    (deck.commander?.priceEur || 0) +
    (deck.partnerCommander?.priceEur || 0) +
    [...deck.mainboard, ...deck.sideboard].reduce((s, c) => s + (c.priceEur || 0) * (c.qty || 1), 0);

  const lines: string[] = [
    `🃏 *${deck.name}* (${deck.format})`,
    deck.commander
      ? `👑 Comandante: ${deck.commander.name}${deck.partnerCommander ? ` + ${deck.partnerCommander.name}` : ''}`
      : '',
    `📊 ${totalMain} carte • ${stats.totalLands} terre • CMC medio ${stats.avgCmc.toFixed(2)}`,
    `⚡ Power Level: ${stats.powerScore}/10${stats.bracket ? ` • 🏆 Bracket ${stats.bracket}` : ''} • 💶 Stima: ${formatEur(totalValue)}`,
    '',
  ].filter((x, idx) => idx === 4 || Boolean(x));

  const byType = new Map<string, typeof deck.mainboard>();
  for (const c of deck.mainboard) {
    const t = getPrimaryCardTypeLabel(c.typeLine);
    if (!byType.has(t)) byType.set(t, []);
    byType.get(t)!.push(c);
  }

  for (const [type, cards] of byType.entries()) {
    const cnt = cards.reduce((s, c) => s + c.qty, 0);
    lines.push(`*${type} (${cnt})*`);
    for (const c of cards.sort((a, b) => a.name.localeCompare(b.name))) {
      lines.push(`• ${c.qty}x ${c.name}`);
    }
    lines.push('');
  }

  return lines.join('\n').trim();
}

export function exportCollectionToCsv(cards: CardRecord[], albums: Album[] = []): string {
  const albumById = new Map(albums.map((a) => [a.id, a.name]));
  const esc = (v: unknown) => {
    const s = String(v ?? '');
    return /[",\n;]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const header = [
    'Quantity',
    'Name',
    'Set Code',
    'Collector Number',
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
      c.condition,
      c.language || 'IT',
      c.foil ? 'foil' : 'normal',
      (c.priceEur || 0).toFixed(2),
      albumById.get(c.albumId) || c.albumId,
      c.rarity || '',
      c.typeLine || '',
      (c.tags || []).join('|'),
      c.notes || '',
    ]
      .map(esc)
      .join(',')
  );
  return [header.join(','), ...rows].join('\n');
}

export const SAMPLE_COLLECTION_CSV = `Quantity,Name,Set,Condition,Language,Foil,Price
1,Sol Ring,CMM,NM,IT,normal,1.50
1,Rhystic Study,WOT,NM,EN,foil,42.00
4,Lightning Bolt,2X2,EX,IT,normal,1.20`;

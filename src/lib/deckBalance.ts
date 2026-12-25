import type { DeckCard, DeckFormat, DeckRecord } from '../types/mtg';
import {
  computeDeckPlayabilityReport,
  getDeckColorIdentity,
  validateDeckRules,
  type CommanderBracketReport,
  type DeckPlayabilityReport,
} from './analytics';
import {
  EXTENDED_ROLE_LABELS,
  inferCardStrategicRoles,
  isBasicLandName,
  isLandCard,
  isModalDfcLandHeuristic,
  normalizeCardName,
  type ExtendedStrategicRole,
  type StrategicRole,
} from './mtgUtils';

export type DeckArchetype = 'balanced' | 'aggro' | 'midrange' | 'control' | 'combo' | 'ramp';

export const ARCHETYPE_LABELS: Record<
  DeckArchetype,
  { label: string; icon: string; desc: string }
> = {
  balanced: {
    label: 'Bilanciato',
    icon: '⚖️',
    desc: 'Target classici versatili per un mazzo equilibrato',
  },
  aggro: {
    label: 'Aggro',
    icon: '⚡',
    desc: 'Curva bassa, meno terre/wipe, più pressione nei primi turni',
  },
  midrange: {
    label: 'Midrange',
    icon: '🛡️',
    desc: 'Valore costante, buona interazione, minacce efficienti',
  },
  control: {
    label: 'Control',
    icon: '❄️',
    desc: 'Più terre, rimozioni, counter, board wipe e motori di pescata',
  },
  combo: {
    label: 'Combo',
    icon: '♾️',
    desc: 'Curva snella, massima pescata, ramp veloce e protezione',
  },
  ramp: {
    label: 'Ramp / Big Mana',
    icon: '🌱',
    desc: 'Base terre solida, forte accelerazione e payoff ad alto CMC',
  },
};

export type BalanceCategoryKey =
  | 'lands'
  | 'ramp'
  | 'draw'
  | 'removal'
  | 'wipe'
  | 'counter'
  | 'protection';

export type BalanceCategoryStatus = 'low' | 'ok' | 'high';

export interface BalanceCategoryMetric {
  key: BalanceCategoryKey;
  label: string;
  icon: string;
  color: string;
  count: number;
  min: number;
  ideal: number;
  max: number;
  optional?: boolean;
  status: BalanceCategoryStatus;
  cards: DeckCard[];
  builderRoleFilter?: StrategicRole;
  hint: string;
}

export type BalanceIssueSeverity = 'error' | 'warn' | 'info' | 'ok';

export interface BalanceIssue {
  id: string;
  severity: BalanceIssueSeverity;
  domain: 'roles' | 'mana' | 'curve' | 'bracket' | 'legality';
  title: string;
  detail: string;
  actionableRole?: BalanceCategoryKey;
  actionableColor?: 'W' | 'U' | 'B' | 'R' | 'G';
  relatedCards?: string[];
}

export interface CutCandidate {
  card: DeckCard;
  reasons: string[];
  score: number; // higher = stronger candidate to cut
  probOnCurve?: number;
  impact?: number;
}

export interface DeckBalanceReport {
  score: number; // 0..100
  grade: 'S' | 'A' | 'B' | 'C' | 'D';
  summaryLabel: string;
  archetype: DeckArchetype;
  formatCategory: 'commander100' | 'singleton60' | 'constructed60' | 'casual40';
  categories: BalanceCategoryMetric[];
  issues: BalanceIssue[];
  cutCandidates: CutCandidate[];
  tutorsCount: number;
  tutorsCards: DeckCard[];
  recursionCount: number;
  recursionCards: DeckCard[];
  tappedLandsCount: number;
  tappedLandsPct: number;
  earlyPlaysCount: number;
  highCmcCount: number;
  recommendedLands: { min: number; ideal: number; max: number };
  deckColors: Array<'W' | 'U' | 'B' | 'R' | 'G'>;
}

function getFormatCategory(format: DeckFormat): DeckBalanceReport['formatCategory'] {
  if (
    format === 'Commander' ||
    format === 'Historic Brawl' ||
    format === 'Duel Commander' ||
    format === 'Pauper Commander'
  ) {
    return 'commander100';
  }
  if (format === 'Brawl' || format === 'Oathbreaker') return 'singleton60';
  if (format === 'Casual') return 'casual40';
  return 'constructed60';
}

export function isAlwaysTappedLand(card: Pick<DeckCard, 'name' | 'typeLine' | 'oracleText' | 'layout'>): boolean {
  const isFrontLand = isLandCard(card.typeLine);
  const isMdfcBackLand = !isFrontLand && isModalDfcLandHeuristic(card);
  if (!isFrontLand && !isMdfcBackLand) return false;
  if (isBasicLandName(card.name)) return false;
  const rawText = (card.oracleText || '').toLowerCase();
  const text = isMdfcBackLand && rawText.includes('//') ? rawText.split('//').slice(1).join(' ') : rawText;
  if (!text) return false;

  // Inspect ONLY sentences/lines mentioning "enters (the battlefield) tapped" so unrelated
  // triggered abilities (e.g. Field of the Dead's "If you control seven or more lands...") don't mask tapped entry!
  const sentences = text
    .split(/(?:\r?\n|\.(?:\s+|$))/)
    .map((s) => s.trim())
    .filter(Boolean);
  const tappedSentences = sentences.filter((s) => /enters (?:the battlefield )?tapped/.test(s));

  if (tappedSentences.length === 0) {
    // Slow fetchlands (Evolving Wilds, Terramorphic Expanse, Streets of New Capenna fetches like Brokers Hideout)
    // cannot tap for mana themselves and only fetch a tapped basic land (exclude Fabled Passage which conditionally untaps it).
    const tapsForMana = /\{t\}[^.\n]*add\b/.test(text);
    const fetchesTappedOnly =
      /search your library for (?:a|an) [^.\n]*(?:land|plains|island|swamp|mountain|forest)[^.\n]*put it onto the battlefield tapped/.test(text) &&
      !/untap that land|untap it/.test(text);
    return !tapsForMana && fetchesTappedOnly;
  }

  // Also check explicit "as ~ enters, you may pay 2 life / reveal..." clauses (shock/reveal/bolt MDFC lands),
  // optional copy lands (Vesuva), or Crumbling Vestige-style lands that generate immediate mana on ETB!
  const hasAsEntersUntappedClause = sentences.some(
    (s) =>
      /you may pay [23] life|as .{0,60} enters.{0,60}reveal|you may have .{0,60} enter (?:untapped|as a copy)/.test(
        s
      ) || /when .{0,60} enters(?: the battlefield)?, add (?:one mana|\{[wubrgc]\})/.test(s)
  );
  if (hasAsEntersUntappedClause) return false;

  const isConditionalTapped = tappedSentences.every((s) =>
    /unless |if you control|if you have two or more opponents|if an opponent|if it's/.test(s)
  );
  return !isConditionalTapped;
}

function computeTargetRange(
  key: BalanceCategoryKey,
  formatCat: DeckBalanceReport['formatCategory'],
  archetype: DeckArchetype,
  avgCmc: number,
  rampCount: number,
  hasBlue: boolean
): { min: number; ideal: number; max: number; optional?: boolean } {
  const safeAvgCmc = Number.isFinite(avgCmc) && avgCmc > 0 ? avgCmc : 3.0;

  if (formatCat === 'commander100') {
    const landShift =
      archetype === 'aggro'
        ? -2
        : archetype === 'combo'
        ? -2
        : archetype === 'control'
        ? 1
        : archetype === 'ramp'
        ? 2
        : 0;
    const rampAdjust = Math.min(3.5, Math.max(0, rampCount - 8) * 0.3);
    const idealLands = Math.max(
      31,
      Math.min(41, Math.round(31.5 + safeAvgCmc * 1.9 + landShift - rampAdjust))
    );

    switch (key) {
      case 'lands':
        return { min: Math.max(30, idealLands - 2), ideal: idealLands, max: Math.min(43, idealLands + 2) };
      case 'ramp':
        if (archetype === 'ramp') return { min: 13, ideal: 15, max: 20 };
        if (archetype === 'aggro') return { min: 6, ideal: 8, max: 12 };
        if (archetype === 'combo') return { min: 10, ideal: 12, max: 16 };
        return { min: 9, ideal: 11, max: 15 };
      case 'draw':
        if (archetype === 'control') return { min: 11, ideal: 13, max: 18 };
        if (archetype === 'combo') return { min: 10, ideal: 12, max: 18 };
        if (archetype === 'aggro') return { min: 7, ideal: 9, max: 14 };
        return { min: 9, ideal: 11, max: 16 };
      case 'removal':
        if (archetype === 'control') return { min: 9, ideal: 11, max: 16 };
        if (archetype === 'aggro') return { min: 5, ideal: 7, max: 11 };
        return { min: 7, ideal: 9, max: 13 };
      case 'wipe':
        if (archetype === 'control') return { min: 4, ideal: 5, max: 8 };
        if (archetype === 'aggro') return { min: 0, ideal: 1, max: 3, optional: true };
        if (archetype === 'combo') return { min: 1, ideal: 2, max: 4 };
        return { min: 2, ideal: 3, max: 5 };
      case 'counter':
        if (!hasBlue) return { min: 0, ideal: 0, max: 5, optional: true };
        if (archetype === 'control') return { min: 6, ideal: 8, max: 14 };
        if (archetype === 'combo') return { min: 4, ideal: 6, max: 10 };
        return { min: 2, ideal: 4, max: 8, optional: archetype === 'aggro' };
      case 'protection':
        if (archetype === 'aggro' || archetype === 'combo') return { min: 3, ideal: 4, max: 8 };
        return { min: 2, ideal: 3, max: 7, optional: archetype === 'control' };
    }
  }

  if (formatCat === 'singleton60') {
    const landShift = archetype === 'aggro' ? -2 : archetype === 'control' || archetype === 'ramp' ? 1 : 0;
    const idealLands = Math.max(20, Math.min(27, Math.round(19.5 + safeAvgCmc * 1.4 + landShift)));
    switch (key) {
      case 'lands':
        return { min: idealLands - 1, ideal: idealLands, max: idealLands + 2 };
      case 'ramp':
        if (archetype === 'ramp') return { min: 8, ideal: 10, max: 14 };
        if (archetype === 'aggro') return { min: 3, ideal: 5, max: 8 };
        return { min: 5, ideal: 7, max: 10 };
      case 'draw':
        return { min: 5, ideal: 7, max: 11 };
      case 'removal':
        return { min: archetype === 'control' ? 7 : 5, ideal: archetype === 'control' ? 9 : 6, max: 12 };
      case 'wipe':
        return { min: archetype === 'aggro' ? 0 : 1, ideal: archetype === 'control' ? 3 : 2, max: 4, optional: archetype === 'aggro' };
      case 'counter':
        if (!hasBlue) return { min: 0, ideal: 0, max: 4, optional: true };
        return { min: archetype === 'control' ? 4 : 2, ideal: archetype === 'control' ? 6 : 3, max: 9, optional: archetype !== 'control' };
      case 'protection':
        return { min: 1, ideal: 2, max: 5, optional: true };
    }
  }

  if (formatCat === 'casual40') {
    const idealLands = Math.max(14, Math.min(19, Math.round(14 + safeAvgCmc * 1.0 + (archetype === 'aggro' ? -1 : 0))));
    switch (key) {
      case 'lands':
        return { min: idealLands - 1, ideal: idealLands, max: idealLands + 1 };
      case 'ramp':
        return { min: archetype === 'ramp' ? 4 : 0, ideal: archetype === 'ramp' ? 5 : 2, max: 7, optional: archetype !== 'ramp' };
      case 'draw':
        return { min: 2, ideal: 4, max: 8 };
      case 'removal':
        return { min: 3, ideal: 5, max: 8 };
      case 'wipe':
        return { min: 0, ideal: 1, max: 3, optional: true };
      case 'counter':
        return { min: 0, ideal: hasBlue ? 2 : 0, max: 6, optional: true };
      case 'protection':
        return { min: 0, ideal: 1, max: 4, optional: true };
    }
  }

  // Standard / Modern / Pioneer / Pauper / Legacy / Vintage (60 cards)
  const landShift =
    archetype === 'aggro'
      ? -3
      : archetype === 'combo'
      ? -2
      : archetype === 'control'
      ? 2
      : archetype === 'ramp'
      ? 1
      : 0;
  const idealLands = Math.max(18, Math.min(27, Math.round(18.5 + safeAvgCmc * 1.8 + landShift)));

  switch (key) {
    case 'lands':
      return { min: idealLands - 1, ideal: idealLands, max: idealLands + 2 };
    case 'ramp':
      if (archetype === 'ramp') return { min: 8, ideal: 10, max: 14 };
      return { min: 0, ideal: 2, max: 8, optional: true };
    case 'draw':
      if (archetype === 'control' || archetype === 'combo') return { min: 6, ideal: 8, max: 14 };
      if (archetype === 'aggro') return { min: 2, ideal: 4, max: 8, optional: true };
      return { min: 4, ideal: 6, max: 12 };
    case 'removal':
      if (archetype === 'control') return { min: 8, ideal: 10, max: 16 };
      if (archetype === 'combo') return { min: 2, ideal: 4, max: 8, optional: true };
      return { min: 4, ideal: 7, max: 12 };
    case 'wipe':
      if (archetype === 'control') return { min: 3, ideal: 4, max: 6 };
      return { min: 0, ideal: 1, max: 4, optional: true };
    case 'counter':
      if (!hasBlue) return { min: 0, ideal: 0, max: 4, optional: true };
      if (archetype === 'control') return { min: 6, ideal: 8, max: 14 };
      return { min: 0, ideal: 4, max: 10, optional: true };
    case 'protection':
      return { min: 0, ideal: 2, max: 6, optional: true };
  }
}

export function computeDeckBalanceReport(
  deck: DeckRecord,
  options?: {
    archetype?: DeckArchetype;
    playabilityReport?: DeckPlayabilityReport;
    bracketReport?: CommanderBracketReport | null;
  }
): DeckBalanceReport {
  const archetype: DeckArchetype = options?.archetype || 'balanced';
  const formatCategory = getFormatCategory(deck.format);
  const report = options?.playabilityReport || computeDeckPlayabilityReport(deck);
  const bracketReport = options?.bracketReport ?? null;
  const validation = validateDeckRules(deck);

  const deckColors = getDeckColorIdentity(deck).filter((c): c is 'W' | 'U' | 'B' | 'R' | 'G' =>
    ['W', 'U', 'B', 'R', 'G'].includes(c)
  );
  const hasBlue = deckColors.includes('U');

  const commanders: DeckCard[] = [
    ...(deck.commander ? [deck.commander] : []),
    ...(deck.partnerCommander ? [deck.partnerCommander] : []),
  ];
  const main = deck.mainboard || [];
  const allPlayed: DeckCard[] = [...commanders, ...main];

  // Multi-role bucketing (a single card can contribute to multiple categories)
  const roleBuckets: Record<ExtendedStrategicRole, { count: number; cards: DeckCard[] }> = {
    land: { count: 0, cards: [] },
    ramp: { count: 0, cards: [] },
    draw: { count: 0, cards: [] },
    removal: { count: 0, cards: [] },
    counter: { count: 0, cards: [] },
    wipe: { count: 0, cards: [] },
    protection: { count: 0, cards: [] },
    tutor: { count: 0, cards: [] },
    recursion: { count: 0, cards: [] },
    threat: { count: 0, cards: [] },
  };

  const rowByNorm = new Map(
    report.cardRows.filter((r) => !r.isCommander).map((r) => [normalizeCardName(r.name), r])
  );
  const allRowByNorm = new Map(report.cardRows.map((r) => [normalizeCardName(r.name), r]));

  let tappedLandsCount = 0;
  let earlyPlaysCount = 0;
  let highCmcCount = 0;
  const actualLandCards: DeckCard[] = [];
  const rolesByCard = new Map<DeckCard, ExtendedStrategicRole[]>();

  for (const c of allPlayed) {
    const qty = Math.max(1, c.qty || 1);
    const roles = inferCardStrategicRoles(c);
    rolesByCard.set(c, roles);
    for (const r of roles) {
      roleBuckets[r].count += qty;
      roleBuckets[r].cards.push(c);
    }

    if (isAlwaysTappedLand(c)) {
      tappedLandsCount += qty;
    }

    const row = allRowByNorm.get(normalizeCardName(c.name));
    const isActualLand = row ? row.isLand : roles.includes('land');
    if (isActualLand) {
      actualLandCards.push(c);
    } else {
      const effectiveCmc = row ? row.cmc : Math.round(Number(c.cmc || 0));
      const isXSpell = /\{X\}/i.test(c.manaCost || '');
      // Exclude {X} spells (e.g. Walking Ballista, Torment of Hailfire) from early T1–T2 plays
      if (effectiveCmc >= 0 && effectiveCmc <= 2 && !isXSpell) earlyPlaysCount += qty;
      if (effectiveCmc >= 5) highCmcCount += qty;
    }
  }

  // Keep landCount strictly tied to actual lands + MDFC lands (never inflated by custom group names)
  const landCount = report.totalLands;
  const tappedLandsPct =
    landCount > 0 ? Math.round((tappedLandsCount / landCount) * 1000) / 10 : 0;

  const categoryDefs: Array<{
    key: BalanceCategoryKey;
    roleKey: ExtendedStrategicRole;
    builderRoleFilter?: StrategicRole;
    label: string;
    hint: string;
  }> = [
    {
      key: 'lands',
      roleKey: 'land',
      builderRoleFilter: 'land',
      label: 'Terre (incl. MDFC)',
      hint: 'Target adattato al CMC medio, formato e accelerazione del mazzo.',
    },
    {
      key: 'ramp',
      roleKey: 'ramp',
      builderRoleFilter: 'ramp',
      label: 'Ramp & Accelerazione',
      hint: 'Rocce mana, dork, land ramp, tesori, terre extra e riduttori di costo.',
    },
    {
      key: 'draw',
      roleKey: 'draw',
      builderRoleFilter: 'draw',
      label: 'Pescata & Card Advantage',
      hint: 'Motori di pescata, impulse draw rosso, cantrip e selezione mano.',
    },
    {
      key: 'removal',
      roleKey: 'removal',
      builderRoleFilter: 'removal',
      label: 'Rimozioni Singole',
      hint: 'Risposte mirate a creature, artefatti, incantesimi e planeswalker.',
    },
    {
      key: 'wipe',
      roleKey: 'wipe',
      builderRoleFilter: 'wipe',
      label: 'Board Wipe',
      hint: 'Reset globali del tavolo per recuperare da posizioni di svantaggio.',
    },
    {
      key: 'counter',
      roleKey: 'counter',
      builderRoleFilter: 'counter',
      label: 'Counter & Stack',
      hint: hasBlue
        ? 'Interazione in pila per proteggere il tuo piano o fermare chiusure.'
        : 'Opzionale nei mazzi senza Blu (U).',
    },
    {
      key: 'protection',
      roleKey: 'protection',
      label: 'Protezione',
      hint: 'Hexproof, indistruttibile, phasing o difese per comandante e board.',
    },
  ];

  const categories: BalanceCategoryMetric[] = categoryDefs.map((def) => {
    const target = computeTargetRange(
      def.key,
      formatCategory,
      archetype,
      report.avgCmc,
      roleBuckets.ramp.count,
      hasBlue
    );
    const count = def.key === 'lands' ? landCount : roleBuckets[def.roleKey].count;
    let status: BalanceCategoryStatus = 'ok';
    if (!target.optional && count < target.min) status = 'low';
    else if (count > target.max) status = 'high';

    const meta = EXTENDED_ROLE_LABELS[def.roleKey];
    return {
      key: def.key,
      label: def.label,
      icon: meta.icon,
      color: meta.color,
      count,
      min: target.min,
      ideal: target.ideal,
      max: target.max,
      optional: target.optional,
      status,
      cards: def.key === 'lands' ? actualLandCards : roleBuckets[def.roleKey].cards,
      builderRoleFilter: def.builderRoleFilter,
      hint: def.hint,
    };
  });

  const recommendedLands = categories.find((c) => c.key === 'lands')!;
  const issues: BalanceIssue[] = [];
  let penalty = 0;

  // Short-circuit diagnostics for completely empty decks (avoid noisy false-positive errors)
  if (report.totalDeckCards === 0) {
    return {
      score: 0,
      grade: 'D',
      summaryLabel: 'Mazzo vuoto',
      archetype,
      formatCategory,
      categories,
      issues: [],
      cutCandidates: [],
      tutorsCount: 0,
      tutorsCards: [],
      recursionCount: 0,
      recursionCards: [],
      tappedLandsCount: 0,
      tappedLandsPct: 0,
      earlyPlaysCount: 0,
      highCmcCount: 0,
      recommendedLands: {
        min: recommendedLands.min,
        ideal: recommendedLands.ideal,
        max: recommendedLands.max,
      },
      deckColors,
    };
  }

  // 1. Legality issues
  if (!validation.valid && validation.errors.length > 0) {
    issues.push({
      id: 'legality_errors',
      severity: 'error',
      domain: 'legality',
      title: `Regole formato ${deck.format} non soddisfatte`,
      detail: validation.errors.slice(0, 2).join(' '),
    });
    penalty += Math.min(22, validation.errors.length * 8);
  }

  // 2. Role imbalances
  for (const cat of categories) {
    if (cat.status === 'low') {
      const gap = cat.min - cat.count;
      const severe =
        (cat.key === 'lands' && gap >= 3) ||
        (cat.key === 'draw' && gap >= 4) ||
        (cat.key === 'ramp' && gap >= 4 && formatCategory === 'commander100');
      issues.push({
        id: `role_low_${cat.key}`,
        severity: severe ? 'error' : 'warn',
        domain: cat.key === 'lands' ? 'mana' : 'roles',
        title: `${cat.label} sotto soglia (${cat.count} / ${cat.min}–${cat.max})`,
        detail:
          cat.key === 'lands'
            ? `Con CMC medio ${report.avgCmc.toFixed(2)} servono circa ${cat.ideal} terre (mancano almeno ${gap}). Rischio mana screw alto.`
            : `Aggiungi ~${gap}–${Math.max(gap, cat.ideal - cat.count)} carte di tipo ${cat.label.toLowerCase()} per maggiore costanza.`,
        actionableRole: cat.key,
      });
      penalty += severe ? 12 : 6;
    } else if (cat.status === 'high') {
      const excess = cat.count - cat.max;
      issues.push({
        id: `role_high_${cat.key}`,
        severity: cat.key === 'lands' && excess >= 4 ? 'warn' : 'info',
        domain: cat.key === 'lands' ? 'mana' : 'roles',
        title: `${cat.label} sopra la media (${cat.count} vs max consigliato ${cat.max})`,
        detail:
          cat.key === 'lands'
            ? `Hai ${excess} terre oltre la soglia consigliata (${cat.ideal}): valuta di convertirne alcune in magie o terre utility/MDFC.`
            : `Pacchetto molto carico (+${excess} oltre il range): verifica di non togliere spazio alle minacce/wincon.`,
      });
      penalty += cat.key === 'lands' ? 6 : 2;
    }
  }

  // 3. Mana Color Pip vs Source imbalances (from analytics.ts!)
  const COLOR_IT: Record<'W' | 'U' | 'B' | 'R' | 'G', string> = {
    W: 'Bianco',
    U: 'Blu',
    B: 'Nero',
    R: 'Rosso',
    G: 'Verde',
  };
  for (const cStat of report.pipVsSourcePct) {
    const diff = Math.round((cStat.pipPct - cStat.sourcePct) * 10) / 10;
    if (diff >= 6) {
      issues.push({
        id: `color_gap_${cStat.colorKey}`,
        severity: diff >= 12 ? 'error' : 'warn',
        domain: 'mana',
        title: `Poche fonti di mana ${COLOR_IT[cStat.colorKey]} (${cStat.sourceCount} fonti)`,
        detail: `Il ${COLOR_IT[cStat.colorKey]} rappresenta il ${Math.round(cStat.pipPct)}% dei simboli di costo ma solo il ${Math.round(cStat.sourcePct)}% delle tue fonti.`,
        actionableRole: 'lands',
        actionableColor: cStat.colorKey,
      });
      penalty += diff >= 12 ? 9 : 5;
    }
  }

  // 4. Opening hand Screw / Flood / Tapped lands
  if (report.totalDeckCards >= 35) {
    if (report.probScrewOpening >= 24) {
      issues.push({
        id: 'mana_screw_risk',
        severity: 'warn',
        domain: 'mana',
        title: `Alto rischio Mana Screw in apertura (${report.probScrewOpening}%)`,
        detail: `Solo il ${report.probKeepableOpening}% delle mani da 7 ha 2–4 terre. Aggiungere 2–3 terre/MDFC stabilizza l'early game.`,
        actionableRole: 'lands',
      });
      penalty += 6;
    } else if (report.probFloodOpening >= 14) {
      issues.push({
        id: 'mana_flood_risk',
        severity: 'info',
        domain: 'mana',
        title: `Rischio Mana Flood elevato (${report.probFloodOpening}% con 5+ terre in mano 7)`,
        detail: `Valuta terre con cycling, utility lands o MDFC per ridurre le pescate morte a partita avanzata.`,
      });
      penalty += 3;
    }
  }

  if (landCount >= 12 && tappedLandsPct >= 38) {
    issues.push({
      id: 'tapped_lands_high',
      severity: tappedLandsPct >= 52 ? 'warn' : 'info',
      domain: 'mana',
      title: `Manabase lenta: ${tappedLandsCount} terre entrano sempre tappate (${tappedLandsPct}%)`,
      detail: `Troppe terre tappate rallentano il mazzo di ~1 turno. Sostituiscine alcune con terre base, pain lands, check lands o bond lands.`,
      actionableRole: 'lands',
    });
    penalty += tappedLandsPct >= 52 ? 7 : 3;
  }

  // 5. Curve & Playability diagnostics
  const maxRecommendedCmc =
    formatCategory === 'commander100'
      ? archetype === 'aggro'
        ? 2.9
        : archetype === 'ramp'
        ? 4.1
        : 3.6
      : archetype === 'aggro'
      ? 2.2
      : 3.1;

  const archetypeLabel = Object.hasOwn(ARCHETYPE_LABELS, archetype)
    ? ARCHETYPE_LABELS[archetype].label
    : ARCHETYPE_LABELS.midrange.label;

  if (report.totalNonLands >= 15 && report.avgCmc > maxRecommendedCmc) {
    issues.push({
      id: 'curve_heavy',
      severity: report.avgCmc > maxRecommendedCmc + 0.5 ? 'warn' : 'info',
      domain: 'curve',
      title: `Curva di mana pesante (CMC medio ${report.avgCmc.toFixed(2)})`,
      detail: `Per un mazzo ${archetypeLabel} in ${deck.format}, conviene restare sotto ${maxRecommendedCmc.toFixed(1)} di CMC medio. Ci sono ${highCmcCount} magie a costo 5+.`,
    });
    penalty += 5;
  }

  const minEarly =
    formatCategory === 'commander100' ? (archetype === 'aggro' ? 18 : 11) : formatCategory === 'casual40' ? 6 : 10;
  if (report.totalNonLands >= 20 && earlyPlaysCount < minEarly) {
    issues.push({
      id: 'early_plays_low',
      severity: 'warn',
      domain: 'curve',
      title: `Poche giocate nei primi turni (${earlyPlaysCount} magie a CMC 0–2)`,
      detail: `Con poche carte a basso costo rischi di restare fermo ai turni 1–2. Punta ad almeno ${minEarly} magie a CMC 0–2 (ramp, cantrip, rimozioni leggere).`,
      actionableRole: 'ramp',
    });
    penalty += 5;
  }

  const criticalCards = report.cardRows.filter((r) => !r.isLand && r.probOnCurve < 58);
  const criticalCopies = criticalCards.reduce((sum, r) => sum + Math.max(1, r.qty || 1), 0);
  if (criticalCopies >= 4) {
    issues.push({
      id: 'playability_critical',
      severity: criticalCopies >= 10 ? 'warn' : 'info',
      domain: 'curve',
      title: `${criticalCopies} carte difficili da lanciare in curva (<58%)`,
      detail: `Carte più critiche: ${criticalCards
        .slice(0, 4)
        .map((c) => `${c.name} (${c.probOnCurve}%)`)
        .join(', ')}. Verifica simboli doppi/tripli o fonti colore.`,
      relatedCards: criticalCards.slice(0, 6).map((c) => c.name),
    });
    penalty += criticalCopies >= 10 ? 6 : 3;
  }

  // 6. Bracket coherence (Commander only — Dec 14, 2026 rules: no numeric tutor cap, MLD = B5, all 2-card combos = B4+)
  if (deck.format === 'Commander' && bracketReport) {
    const hasHardB4Reason =
      bracketReport.hasBannedCards ||
      bracketReport.mldCards.length > 0 ||
      bracketReport.twoCardCombos.some(
        (c) => c.tier === 'banned' || c.tier === 'early' || c.tier === 'cedh' || c.tier === 'late'
      ) ||
      bracketReport.reasons.some((r) => r.toLowerCase().includes('bannat')) ||
      bracketReport.extraTurnCards.length >= 2 ||
      bracketReport.permanentFastManaGc.length >= 2;
    if (
      bracketReport.bracket === 4 &&
      !hasHardB4Reason &&
      bracketReport.downgradeTips.length > 0 &&
      bracketReport.gameChangers.length <= 4 &&
      bracketReport.permanentFastManaGc.length <= 1
    ) {
      const borderlineTitle =
        bracketReport.permanentFastManaGc.length === 1 && bracketReport.gameChangers.length <= 3
          ? `Bracket 4 "di confine" (1 Permanent Fast Mana GC: ${bracketReport.permanentFastManaGc[0]})`
          : `Bracket 4 "di confine" (${bracketReport.gameChangers.length} Game Changer)`;
      issues.push({
        id: 'bracket_borderline',
        severity: 'info',
        domain: 'bracket',
        title: borderlineTitle,
        detail: bracketReport.downgradeTips[0],
      });
    }
  }

  // Add positive confirmations when key pillars are solid
  if (recommendedLands.status === 'ok' && report.probKeepableOpening >= 68) {
    issues.push({
      id: 'ok_manabase',
      severity: 'ok',
      domain: 'mana',
      title: `Base terre equilibrata (${landCount} terre • ${report.probKeepableOpening}% mani tenibili)`,
      detail: `Ottima distribuzione rispetto al CMC medio (${report.avgCmc.toFixed(2)}) e al profilo ${archetypeLabel}.`,
    });
  }
  const interactionTotal =
    roleBuckets.removal.count + roleBuckets.counter.count + roleBuckets.wipe.count;
  if (interactionTotal >= (formatCategory === 'commander100' ? 11 : 7)) {
    issues.push({
      id: 'ok_interaction',
      severity: 'ok',
      domain: 'roles',
      title: `Pacchetto interazione solido (${interactionTotal} risposte totali)`,
      detail: `${roleBuckets.removal.count} rimozioni singole, ${roleBuckets.wipe.count} board wipe, ${roleBuckets.counter.count} counter.`,
    });
  }

  // Sort issues by severity: error -> warn -> info -> ok
  const sevRank: Record<BalanceIssueSeverity, number> = { error: 0, warn: 1, info: 2, ok: 3 };
  issues.sort((a, b) => sevRank[a.severity] - sevRank[b.severity]);

  // Compute cut candidates from mainboard non-lands (reuse cached roles from pass 1; deduplicate multiple printings of the same card)
  const cutCandidates: CutCandidate[] = [];
  const seenCutNorms = new Set<string>();
  const highCmcCutThreshold = archetype === 'ramp' ? 8 : 6;

  for (const c of main) {
    const norm = normalizeCardName(c.name);
    if (seenCutNorms.has(norm)) continue;
    const roles = rolesByCard.get(c) || inferCardStrategicRoles(c);
    const row = rowByNorm.get(norm);
    if (row ? row.isLand : isLandCard(c.typeLine) || roles.includes('land')) continue;
    const isUtility = roles.some((r) =>
      ['ramp', 'draw', 'removal', 'wipe', 'counter', 'protection', 'tutor'].includes(r)
    );
    const cmc = row ? row.cmc : Number(c.cmc || 0);
    const prob = row?.probOnCurve;
    const imp = row?.impact;
    const reasons: string[] = [];
    let cutScore = 0;

    if (prob !== undefined && prob < 55) {
      reasons.push(`Giocabilità in curva molto bassa (${prob}%)`);
      cutScore += prob < 42 ? 42 : 28;
    }
    if (cmc >= highCmcCutThreshold && !isUtility) {
      reasons.push(`CMC elevato (${cmc}) senza ruolo di supporto/risposta`);
      cutScore += cmc >= highCmcCutThreshold + 1 ? 26 : 18;
    }
    if (report.hasFullScryfallMeta && imp !== undefined && imp < 3.6 && !isUtility) {
      reasons.push(`Impact basso (${imp.toFixed(1)}) rispetto al resto del mazzo`);
      cutScore += 22;
    }
    if (cmc >= 4 && roles.length === 1 && roles[0] === 'threat' && prob !== undefined && prob < 65) {
      reasons.push(`Difficile da lanciare in curva (T${Math.round(cmc)}) per il valore offerto`);
      cutScore += 16;
    }

    if (cutScore >= 24 && reasons.length > 0) {
      seenCutNorms.add(norm);
      cutCandidates.push({
        card: c,
        reasons,
        score: cutScore,
        probOnCurve: prob,
        impact: imp,
      });
    }
  }
  cutCandidates.sort((a, b) => b.score - a.score || (b.card.cmc || 0) - (a.card.cmc || 0));

  // Final Health Score (0..100)
  const rawScore = report.totalDeckCards === 0 ? 0 : Math.max(15, Math.min(100, Math.round(100 - penalty)));
  const grade: DeckBalanceReport['grade'] =
    rawScore >= 90 ? 'S' : rawScore >= 78 ? 'A' : rawScore >= 65 ? 'B' : rawScore >= 50 ? 'C' : 'D';
  const summaryLabel =
    report.totalDeckCards === 0
      ? 'Mazzo vuoto'
      : rawScore >= 90
      ? 'Bilanciamento Eccellente'
      : rawScore >= 78
      ? 'Mazzo Solido'
      : rawScore >= 65
      ? 'Buona Base — Qualche Ritocco'
      : rawScore >= 50
      ? 'Squilibri da Correggere'
      : 'Richiede Ribilanciamento';

  return {
    score: rawScore,
    grade,
    summaryLabel,
    archetype,
    formatCategory,
    categories,
    issues,
    cutCandidates: cutCandidates.slice(0, 8),
    tutorsCount: roleBuckets.tutor.count,
    tutorsCards: roleBuckets.tutor.cards,
    recursionCount: roleBuckets.recursion.count,
    recursionCards: roleBuckets.recursion.cards,
    tappedLandsCount,
    tappedLandsPct,
    earlyPlaysCount,
    highCmcCount,
    recommendedLands: {
      min: recommendedLands.min,
      ideal: recommendedLands.ideal,
      max: recommendedLands.max,
    },
    deckColors,
  };
}

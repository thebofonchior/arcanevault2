import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  Swords,
  Dices,
  BookOpen,
  Trophy,
  RotateCcw,
  Maximize2,
  Minimize2,
  FlipVertical2,
  Play,
  Pause,
  SkipForward,
  Crown,
  Compass,
  Skull,
  Zap,
  Sparkles,
  Wind,
  Coins,
  Settings2,
  Trash2,
  Plus,
  Minus,
  Landmark,
  Clock,
  Layers,
  ChevronDown,
  ChevronUp,
  Users,
  Sun,
  Moon,
  Flame,
  Radiation,
  Gauge,
  Undo2,
  Orbit,
} from 'lucide-react';
import { useVaultStore } from '../store/useVaultStore';
import { useFriendsStore } from '../store/useFriendsStore';
import { waitForFirestoreReady } from '../lib/firebase';
import {
  saveCompanionStateCloud,
  subscribeCompanionState,
  type CompanionCloudPayload,
} from '../lib/firestoreVault';
import { getOtherFriendName, getOtherFriendUid } from '../lib/tradeMatch';
import {
  formatShortDate,
  getCardImageUrl,
  resolveColorHex,
  sanitizeScryfallImageUrl,
} from '../lib/mtgUtils';
import { useDeviceMode } from '../lib/useDeviceMode';
import {
  QuickCardLookupModal,
  SaveMatchModal,
  TabletopToolsModal,
  type SimpleTablePlayer,
} from '../components/CompanionToolsModals';
import { ConfirmModal } from '../components/ConfirmModal';
import { registerSessionCleanupHook } from '../lib/sessionCleanup';

type FormatPresetKey = 'commander' | 'standard' | 'brawl' | 'thg' | 'oathbreaker' | 'pauper_commander';

interface FormatPreset {
  key: FormatPresetKey;
  label: string;
  startingLife: number;
  defaultPlayers: number;
  isCommander: boolean;
  /** Whether combat damage from a single commander is lethal (false in Brawl CR 903.12 and Oathbreaker) */
  hasCommanderDamage: boolean;
  /** Lethal combat damage threshold from a single commander (21 in Commander, 16 in Pauper Commander) */
  cmdDamageLethal: number;
  /** Lethal poison counter threshold (10 normally, 15 in Two-Headed Giant CR 810.8d) */
  poisonLethal: number;
}

const FORMAT_PRESETS: FormatPreset[] = [
  { key: 'commander', label: 'Commander', startingLife: 40, defaultPlayers: 4, isCommander: true, hasCommanderDamage: true, cmdDamageLethal: 21, poisonLethal: 10 },
  { key: 'standard', label: 'Standard / Modern', startingLife: 20, defaultPlayers: 2, isCommander: false, hasCommanderDamage: false, cmdDamageLethal: 21, poisonLethal: 10 },
  { key: 'brawl', label: 'Brawl', startingLife: 25, defaultPlayers: 2, isCommander: true, hasCommanderDamage: false, cmdDamageLethal: 21, poisonLethal: 10 },
  { key: 'thg', label: 'Two-Headed Giant', startingLife: 30, defaultPlayers: 2, isCommander: false, hasCommanderDamage: false, cmdDamageLethal: 21, poisonLethal: 15 },
  { key: 'oathbreaker', label: 'Oathbreaker', startingLife: 20, defaultPlayers: 4, isCommander: true, hasCommanderDamage: false, cmdDamageLethal: 21, poisonLethal: 10 },
  { key: 'pauper_commander', label: 'Pauper Commander', startingLife: 30, defaultPlayers: 4, isCommander: true, hasCommanderDamage: true, cmdDamageLethal: 16, poisonLethal: 10 },
];

const PLAYER_ACCENTS = [
  '#818cf8', // Indigo
  '#34d399', // Emerald
  '#f472b6', // Pink
  '#fbbf24', // Amber
  '#38bdf8', // Sky
  '#f87171', // Rose
  '#a78bfa', // Violet
];

interface CompanionTokens {
  treasure: number;
  clue: number;
  food: number;
  blood: number;
  creature: number;
  lander: number;
  heartwood: number;
  map: number;
  junk: number;
  powerstone: number;
}

interface CompanionManaPool {
  W: number;
  U: number;
  B: number;
  R: number;
  G: number;
  C: number;
}

function createEmptyManaPool(): CompanionManaPool {
  return { W: 0, U: 0, B: 0, R: 0, G: 0, C: 0 };
}

const DUNGEON_TRACKS = [
  '',
  'Undercity: Ingresso Segreto',
  'Undercity: Fucina / Pozzo Perduto',
  'Undercity: Trappola / Arena / Scorta',
  'Undercity: Archivi / Catacombe',
  'Undercity: Trono del Morto Tre Volte',
  'Phandelver: Ingresso della Caverna',
  'Phandelver: Tana dei Goblin / Miniera',
  'Phandelver: Pozzo / Magazzino / Pozza',
  'Phandelver: Tempio di Dumathoin',
  'Tomb of Annihilation: Trapped Entry',
  'Tomb of Annihilation: Veils of Fear / Oubliette',
  'Tomb of Annihilation: Sandfall Cell',
  'Tomb of Annihilation: Cradle of the Death God',
  'Dungeon of the Mad Mage: Yawning Portal',
  'Dungeon of the Mad Mage: Dungeon Level',
  'Dungeon of the Mad Mage: Goblin Bazaar / Twisted Caverns',
  'Dungeon of the Mad Mage: Lost Level',
  "Dungeon of the Mad Mage: Runestone Caverns / Muiral's Graveyard",
  'Dungeon of the Mad Mage: Deep Mines',
  "Dungeon of the Mad Mage: Mad Wizard's Lair",
] as const;

interface CompanionPlayer {
  id: string;
  name: string;
  friendUid?: string;
  color: string;
  deckId?: string;
  deckName?: string;
  commanderImage?: string;
  life: number;
  poison: number;
  commanderTax: number;
  commanderTaxB?: number;
  energy: number;
  experience: number;
  storm: number;
  rad?: number;
  ringLevel?: number;
  speed?: number;
  dungeonRoom?: string;
  station?: number;
  ascend: boolean;
  commanderDamage: Record<string, number>;
  tokens: CompanionTokens;
}

interface CompanionSavedState {
  presetKey: FormatPresetKey;
  startingLife: number;
  tabletopRotate: boolean;
  cmdDamageReducesLife: boolean;
  turnCount: number;
  firstPlayerIdx?: number;
  activePlayerIdx: number;
  monarchId: string | null;
  initiativeId: string | null;
  stormCount?: number;
  dayNight?: 'day' | 'night' | null;
  manaPool?: CompanionManaPool;
  gameEpoch?: number;
  timerMode: 'stopwatch' | 'round50';
  timerSeconds: number;
  players: CompanionPlayer[];
  updatedAt?: number;
}

interface CompanionUndoSnapshot {
  players: CompanionPlayer[];
  turnCount: number;
  activePlayerIdx: number;
  firstPlayerIdx?: number;
  monarchId: string | null;
  initiativeId: string | null;
  stormCount?: number;
  dayNight?: 'day' | 'night' | null;
  manaPool?: CompanionManaPool;
}

const MAX_UNDO_SNAPSHOTS = 30;

type CompanionBoardState = Omit<CompanionSavedState, 'timerSeconds'>;

const LEGACY_STORAGE_KEY = 'arcane_vault_companion_v2';

function getCompanionStorageKey(uid?: string, isDemo?: boolean): string {
  if (isDemo) return `${LEGACY_STORAGE_KEY}_demo`;
  if (uid) return `${LEGACY_STORAGE_KEY}_${uid}`;
  return LEGACY_STORAGE_KEY;
}

function createEmptyTokens(): CompanionTokens {
  return {
    treasure: 0,
    clue: 0,
    food: 0,
    blood: 0,
    creature: 0,
    lander: 0,
    heartwood: 0,
    map: 0,
    junk: 0,
    powerstone: 0,
  };
}

function buildPlayers(
  count: number,
  startingLife: number,
  ownerName: string,
  prevPlayers?: CompanionPlayer[]
): CompanionPlayer[] {
  return Array.from({ length: count }, (_, idx) => {
    const prev = prevPlayers?.[idx];
    return {
      id: prev?.id || `p_${idx + 1}`,
      name: prev?.name || (idx === 0 ? ownerName || 'Giocatore 1' : `Giocatore ${idx + 1}`),
      friendUid: prev?.friendUid,
      color: prev?.color || PLAYER_ACCENTS[idx % PLAYER_ACCENTS.length],
      deckId: prev?.deckId,
      deckName: prev?.deckName,
      commanderImage: prev?.commanderImage,
      life: startingLife,
      poison: 0,
      commanderTax: 0,
      commanderTaxB: 0,
      energy: 0,
      experience: 0,
      storm: 0,
      rad: 0,
      ringLevel: 0,
      speed: 0,
      dungeonRoom: '',
      station: 0,
      ascend: false,
      commanderDamage: {},
      tokens: createEmptyTokens(),
    };
  });
}

function safeNum(val: unknown, fallback: number): number {
  const n = Number(val);
  return Number.isFinite(n) ? n : fallback;
}

function sanitizeLoadedPlayer(p: unknown, idx: number, fallbackLife = 40): CompanionPlayer {
  const rec = p && typeof p === 'object' ? (p as Record<string, unknown>) : {};
  const rawCmdDmg =
    rec.commanderDamage && typeof rec.commanderDamage === 'object' && !Array.isArray(rec.commanderDamage)
      ? (rec.commanderDamage as Record<string, unknown>)
      : {};
  const cleanCmdDmg: Record<string, number> = {};
  for (const [k, v] of Object.entries(rawCmdDmg).slice(0, 20)) {
    const n = Number(v);
    if (k && k.length <= 64 && Number.isFinite(n) && n >= 0) {
      cleanCmdDmg[k] = Math.min(999, Math.round(n));
    }
  }
  const rawTokens =
    rec.tokens && typeof rec.tokens === 'object' && !Array.isArray(rec.tokens)
      ? (rec.tokens as Record<string, unknown>)
      : {};
  return {
    id: typeof rec.id === 'string' && rec.id.trim() ? rec.id.slice(0, 64) : `p_${idx + 1}`,
    name: typeof rec.name === 'string' && rec.name.trim() ? rec.name.slice(0, 60) : `Giocatore ${idx + 1}`,
    friendUid: typeof rec.friendUid === 'string' && rec.friendUid.trim() ? rec.friendUid.slice(0, 128) : undefined,
    color:
      typeof rec.color === 'string' && rec.color.trim()
        ? resolveColorHex(rec.color)
        : PLAYER_ACCENTS[idx % PLAYER_ACCENTS.length],
    deckId: typeof rec.deckId === 'string' && rec.deckId.trim() ? rec.deckId.slice(0, 300) : undefined,
    deckName: typeof rec.deckName === 'string' && rec.deckName.trim() ? rec.deckName.slice(0, 200) : undefined,
    commanderImage: sanitizeScryfallImageUrl(typeof rec.commanderImage === 'string' ? rec.commanderImage : undefined),
    life: Math.max(-9999, Math.min(9999, Math.round(safeNum(rec.life, fallbackLife)))),
    poison: Math.max(0, Math.min(999, Math.round(safeNum(rec.poison, 0)))),
    commanderTax: Math.max(0, Math.min(99, Math.round(safeNum(rec.commanderTax, 0)))),
    commanderTaxB: Math.max(0, Math.min(99, Math.round(safeNum(rec.commanderTaxB, 0)))),
    energy: Math.max(0, Math.min(999, Math.round(safeNum(rec.energy, 0)))),
    experience: Math.max(0, Math.min(999, Math.round(safeNum(rec.experience, 0)))),
    storm: Math.max(0, Math.min(999, Math.round(safeNum(rec.storm, 0)))),
    rad: Math.max(0, Math.min(999, Math.round(safeNum(rec.rad, 0)))),
    ringLevel: Math.max(0, Math.min(4, Math.round(safeNum(rec.ringLevel, 0)))),
    speed: Math.max(0, Math.min(4, Math.round(safeNum(rec.speed, 0)))),
    dungeonRoom: typeof rec.dungeonRoom === 'string' ? rec.dungeonRoom.slice(0, 80) : '',
    station: Math.max(0, Math.min(999, Math.round(safeNum(rec.station, 0)))),
    ascend: Boolean(rec.ascend),
    commanderDamage: cleanCmdDmg,
    tokens: {
      treasure: Math.max(0, Math.min(999, Math.round(safeNum(rawTokens.treasure, 0)))),
      clue: Math.max(0, Math.min(999, Math.round(safeNum(rawTokens.clue, 0)))),
      food: Math.max(0, Math.min(999, Math.round(safeNum(rawTokens.food, 0)))),
      blood: Math.max(0, Math.min(999, Math.round(safeNum(rawTokens.blood, 0)))),
      creature: Math.max(0, Math.min(999, Math.round(safeNum(rawTokens.creature, 0)))),
      lander: Math.max(0, Math.min(999, Math.round(safeNum(rawTokens.lander, 0)))),
      heartwood: Math.max(0, Math.min(999, Math.round(safeNum(rawTokens.heartwood, 0)))),
      map: Math.max(0, Math.min(999, Math.round(safeNum(rawTokens.map, 0)))),
      junk: Math.max(0, Math.min(999, Math.round(safeNum(rawTokens.junk, 0)))),
      powerstone: Math.max(0, Math.min(999, Math.round(safeNum(rawTokens.powerstone, 0)))),
    },
  };
}

function sanitizeManaPool(raw: unknown): CompanionManaPool {
  const rec = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  return {
    W: Math.max(0, Math.min(999, Math.round(safeNum(rec.W, 0)))),
    U: Math.max(0, Math.min(999, Math.round(safeNum(rec.U, 0)))),
    B: Math.max(0, Math.min(999, Math.round(safeNum(rec.B, 0)))),
    R: Math.max(0, Math.min(999, Math.round(safeNum(rec.R, 0)))),
    G: Math.max(0, Math.min(999, Math.round(safeNum(rec.G, 0)))),
    C: Math.max(0, Math.min(999, Math.round(safeNum(rec.C, 0)))),
  };
}

function hydrateStateFromCloud(
  cloud: CompanionCloudPayload,
  current: CompanionBoardState
): CompanionBoardState {
  const validPreset = (FORMAT_PRESETS.some((f) => f.key === cloud.presetKey)
    ? cloud.presetKey
    : 'commander') as FormatPresetKey;
  const startingLife = Math.max(1, Math.min(1000, Math.round(safeNum(cloud.startingLife, 40))));
  const safePlayers = Array.isArray(cloud.players)
    ? cloud.players.slice(0, 6).map((p, idx) => sanitizeLoadedPlayer(p, idx, startingLife))
    : [];
  if (safePlayers.length < 2) return current;
  const validIds = new Set(safePlayers.map((p) => p.id));
  const cloudStorm = Math.max(0, ...safePlayers.map((p) => p.storm || 0));
  const rawFirst =
    cloud.firstPlayerIdx === null || cloud.firstPlayerIdx === undefined
      ? 0
      : safeNum(cloud.firstPlayerIdx, 0);
  return {
    presetKey: validPreset,
    startingLife,
    tabletopRotate: Boolean(cloud.tabletopRotate),
    cmdDamageReducesLife:
      typeof cloud.cmdDamageReducesLife === 'boolean' ? cloud.cmdDamageReducesLife : true,
    turnCount: Math.max(1, Math.min(9999, Math.round(safeNum(cloud.turnNumber, 1)))),
    firstPlayerIdx: Math.min(safePlayers.length - 1, Math.max(0, Math.round(rawFirst))),
    activePlayerIdx: Math.min(
      safePlayers.length - 1,
      Math.max(0, Math.round(safeNum(cloud.activePlayerIdx, 0)))
    ),
    monarchId:
      typeof cloud.monarchId === 'string' && validIds.has(cloud.monarchId) ? cloud.monarchId : null,
    initiativeId:
      typeof cloud.initiativeId === 'string' && validIds.has(cloud.initiativeId)
        ? cloud.initiativeId
        : null,
    stormCount: cloudStorm,
    dayNight: cloud.dayNight === 'day' || cloud.dayNight === 'night' ? cloud.dayNight : null,
    manaPool: cloud.manaPool ? sanitizeManaPool(cloud.manaPool) : createEmptyManaPool(),
    gameEpoch: Math.max(0, Math.min(1_000_000, Math.round(safeNum(cloud.gameEpoch, 0)))),
    timerMode: current.timerMode,
    players: safePlayers,
    updatedAt: Math.max(1, Math.round(safeNum(cloud.updatedAt, Date.now()))),
  };
}

function toCompanionCloudPayload(s: CompanionBoardState, updatedAt: number): CompanionCloudPayload {
  const globalStorm = Math.max(0, Math.min(999, Math.round(safeNum(s.stormCount, 0))));
  const safePlayers = s.players.slice(0, 6);
  const clampedActiveIdx = Math.min(
    Math.max(0, safePlayers.length - 1),
    Math.max(0, Math.round(safeNum(s.activePlayerIdx, 0)))
  );
  const clampedFirstIdx = Math.min(
    Math.max(0, safePlayers.length - 1),
    Math.max(0, Math.round(safeNum(s.firstPlayerIdx, 0)))
  );
  return {
    presetKey: s.presetKey,
    startingLife: s.startingLife,
    players: safePlayers.map((p, idx) => ({
      id: p.id,
      name: p.name,
      color: p.color,
      life: Math.max(-9999, Math.min(9999, Math.round(safeNum(p.life, s.startingLife)))),
      poison: Math.max(0, Math.min(999, Math.round(safeNum(p.poison, 0)))),
      energy: Math.max(0, Math.min(999, Math.round(safeNum(p.energy, 0)))),
      experience: Math.max(0, Math.min(999, Math.round(safeNum(p.experience, 0)))),
      commanderTax: Math.max(0, Math.min(99, Math.round(safeNum(p.commanderTax, 0)))),
      commanderTaxB: Math.max(0, Math.min(99, Math.round(safeNum(p.commanderTaxB, 0)))),
      // Sync global turn storm count via active player's `storm` field for full Firestore rules compatibility
      storm: idx === clampedActiveIdx ? globalStorm : 0,
      rad: Math.max(0, Math.min(999, Math.round(safeNum(p.rad, 0)))),
      ringLevel: Math.max(0, Math.min(4, Math.round(safeNum(p.ringLevel, 0)))),
      speed: Math.max(0, Math.min(4, Math.round(safeNum(p.speed, 0)))),
      dungeonRoom: p.dungeonRoom ? p.dungeonRoom.slice(0, 80) : null,
      station: Math.max(0, Math.min(999, Math.round(safeNum(p.station, 0)))),
      ascend: p.ascend,
      commanderDamage: p.commanderDamage,
      tokens: {
        treasure: p.tokens.treasure,
        clue: p.tokens.clue,
        food: p.tokens.food,
        blood: p.tokens.blood,
        map: p.tokens.map,
        junk: p.tokens.junk,
        powerstone: p.tokens.powerstone,
        lander: p.tokens.lander,
        heartwood: p.tokens.heartwood,
        creature: p.tokens.creature,
      },
      deckId: p.deckId,
      deckName: p.deckName,
      commanderImage: p.commanderImage,
      friendUid: p.friendUid,
    })),
    turnNumber: s.turnCount,
    activePlayerIdx: clampedActiveIdx,
    firstPlayerIdx: clampedFirstIdx,
    cmdDamageReducesLife: s.cmdDamageReducesLife,
    tabletopRotate: s.tabletopRotate,
    monarchId: s.monarchId,
    initiativeId: s.initiativeId,
    dayNight: s.dayNight === 'day' || s.dayNight === 'night' ? s.dayNight : null,
    manaPool: sanitizeManaPool(s.manaPool),
    gameEpoch: Math.max(0, Math.min(1_000_000, Math.round(safeNum(s.gameEpoch, 0)))),
    updatedAt,
  };
}

function loadInitialState(ownerName: string, storageKey: string): CompanionSavedState {
  try {
    // Strictly isolate state per account/demo key (no cross-account fallback to global legacy key)
    const raw = localStorage.getItem(storageKey);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<CompanionSavedState>;
      if (parsed && Array.isArray(parsed.players) && parsed.players.length >= 2) {
        const startingLife = Math.max(1, Math.min(1000, Math.round(safeNum(parsed.startingLife, 40))));
        const safePlayers = parsed.players
          .slice(0, 6)
          .map((p, idx) => sanitizeLoadedPlayer(p, idx, startingLife));
        const validIds = new Set(safePlayers.map((p) => p.id));
        const validPreset = (FORMAT_PRESETS.some((f) => f.key === parsed.presetKey)
          ? parsed.presetKey
          : 'commander') as FormatPresetKey;
        return {
          presetKey: validPreset,
          startingLife,
          tabletopRotate: Boolean(parsed.tabletopRotate),
          cmdDamageReducesLife:
            typeof parsed.cmdDamageReducesLife === 'boolean' ? parsed.cmdDamageReducesLife : true,
          turnCount: Math.max(1, Math.min(9999, Math.round(safeNum(parsed.turnCount, 1)))),
          firstPlayerIdx: Math.min(
            safePlayers.length - 1,
            Math.max(0, Math.round(safeNum(parsed.firstPlayerIdx, 0)))
          ),
          activePlayerIdx: Math.min(
            safePlayers.length - 1,
            Math.max(0, Math.round(safeNum(parsed.activePlayerIdx, 0)))
          ),
          monarchId:
            typeof parsed.monarchId === 'string' && validIds.has(parsed.monarchId)
              ? parsed.monarchId
              : null,
          initiativeId:
            typeof parsed.initiativeId === 'string' && validIds.has(parsed.initiativeId)
              ? parsed.initiativeId
              : null,
          stormCount: Math.max(
            0,
            Math.min(
              999,
              Math.round(
                safeNum(
                  parsed.stormCount,
                  Math.max(0, ...safePlayers.map((p) => p.storm || 0))
                )
              )
            )
          ),
          dayNight: parsed.dayNight === 'day' || parsed.dayNight === 'night' ? parsed.dayNight : null,
          manaPool: sanitizeManaPool(parsed.manaPool),
          gameEpoch: Math.max(0, Math.min(1_000_000, Math.round(safeNum(parsed.gameEpoch, 0)))),
          timerMode: parsed.timerMode === 'round50' ? 'round50' : 'stopwatch',
          timerSeconds: Math.max(0, Math.round(safeNum(parsed.timerSeconds, 0))),
          players: safePlayers,
          updatedAt: Math.max(0, Math.round(safeNum(parsed.updatedAt, 0))),
        };
      }
    }
  } catch {
    // Fallback to clean state
  }
  return {
    presetKey: 'commander',
    startingLife: 40,
    tabletopRotate: false,
    cmdDamageReducesLife: true,
    turnCount: 1,
    firstPlayerIdx: 0,
    activePlayerIdx: 0,
    monarchId: null,
    initiativeId: null,
    stormCount: 0,
    dayNight: null,
    manaPool: createEmptyManaPool(),
    gameEpoch: 0,
    timerMode: 'stopwatch',
    timerSeconds: 0,
    players: buildPlayers(4, 40, ownerName),
    updatedAt: 0,
  };
}

function isPlayerEliminated(p: CompanionPlayer, preset: FormatPreset): { eliminated: boolean; reason?: string } {
  if (p.life <= 0) return { eliminated: true, reason: '0 Vite' };
  if (p.poison >= preset.poisonLethal) {
    return { eliminated: true, reason: `${preset.poisonLethal} Veleno` };
  }
  if (preset.hasCommanderDamage) {
    const maxCmd = Math.max(0, ...Object.values(p.commanderDamage || {}));
    if (maxCmd >= preset.cmdDamageLethal) {
      return { eliminated: true, reason: `${preset.cmdDamageLethal} Danni Cmd` };
    }
  }
  return { eliminated: false };
}

function formatTimer(totalSec: number, mode: 'stopwatch' | 'round50'): string {
  const display = mode === 'round50' ? Math.max(0, 50 * 60 - totalSec) : totalSec;
  const mins = Math.floor(display / 60);
  const secs = display % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

/** Canonical signature of cloud-persisted gameplay fields so React StrictMode remounts & remote snapshots never trigger spurious cloud writes */
function serializeCompanionCloudSignature(board: CompanionBoardState): string {
  const payload = toCompanionCloudPayload(board, 0);
  return JSON.stringify({ ...payload, updatedAt: 0 });
}

/** Isolated 1Hz timer text leaf so ticking every second never re-renders the full 2,200-line CompanionPage */
const MatchTimerText: React.FC<{
  mode: 'stopwatch' | 'round50';
  getSeconds: () => number;
  subscribe: (fn: (sec: number) => void) => () => void;
}> = React.memo(({ mode, getSeconds, subscribe }) => {
  const [sec, setSec] = useState<number>(() => getSeconds());
  useEffect(() => {
    setSec(getSeconds());
    return subscribe(setSec);
  }, [getSeconds, subscribe]);
  return <>{formatTimer(sec, mode)}</>;
});
MatchTimerText.displayName = 'MatchTimerText';

export const CompanionPage: React.FC = () => {
  const { isMobileOrTablet, isPhone, isLandscape } = useDeviceMode();
  const [fullscreenControlsOpen, setFullscreenControlsOpen] = useState(false);
  const user = useVaultStore((s) => s.user);
  const emailVerified = useVaultStore((s) => s.emailVerified);
  const isDemo = useVaultStore((s) => s.isDemo);
  const decks = useVaultStore((s) => s.decks);
  const metaDisplayName = useVaultStore((s) => s.meta.displayName);
  const metaMatchHistory = useVaultStore((s) => s.meta.matchHistory);
  const metaHydrated = useVaultStore((s) => s.metaHydrated);
  const recordMatchHistory = useVaultStore((s) => s.recordMatchHistory);
  const deleteMatchHistory = useVaultStore((s) => s.deleteMatchHistory);
  const addToast = useVaultStore((s) => s.addToast);

  const friendships = useFriendsStore((s) => s.friendships);
  const friendBundles = useFriendsStore((s) => s.friendBundles);
  const loadFriendBundle = useFriendsStore((s) => s.loadFriendBundle);
  const loadAllAcceptedFriendDecksOnly = useFriendsStore((s) => s.loadAllAcceptedFriendDecksOnly);

  const acceptedFriends = useMemo(() => {
    if (isDemo || !user) return [];
    return friendships
      .filter((f) => f.status === 'accepted')
      .map((f) => {
        const uid = getOtherFriendUid(f, user.uid);
        const bundle = friendBundles[uid];
        const name = bundle?.profile?.displayName || getOtherFriendName(f, user.uid);
        const sharedDecks =
          bundle?.profile?.shareDecks && bundle.decksIndex?.decks ? bundle.decksIndex.decks : [];
        return { uid, name, sharedDecks, shareDecksEnabled: Boolean(bundle?.profile?.shareDecks) };
      });
  }, [isDemo, user, friendships, friendBundles]);

  const storageKey = getCompanionStorageKey(user?.uid, isDemo);
  const ownerName = metaDisplayName || 'Giocatore 1';
  const matchHistory = useMemo(
    () => (Array.isArray(metaMatchHistory) ? metaMatchHistory : []),
    [metaMatchHistory]
  );

  const [sectionTab, setSectionTab] = useState<'table' | 'history'>('table');
  const [initialSaved] = useState<CompanionSavedState>(() => loadInitialState(ownerName, storageKey));
  const [state, setState] = useState<CompanionBoardState>(() => {
    const { timerSeconds: _ts, ...board } = initialSaved;
    return board;
  });
  const [undoStack, setUndoStack] = useState<CompanionUndoSnapshot[]>([]);
  const [cloudListenerNonce, setCloudListenerNonce] = useState(0);
  const hasHydratedCloudRef = useRef<boolean>((initialSaved.updatedAt || 0) > 0);
  const cloudListenerErroredRef = useRef<boolean>(false);
  const timerSecondsRef = useRef<number>(initialSaved.timerSeconds);
  const [hasTimerElapsed, setHasTimerElapsed] = useState<boolean>(() => initialSaved.timerSeconds > 0);
  const [saveMatchDurationSec, setSaveMatchDurationSec] = useState<number>(0);
  const sessionClearedRef = useRef(false);
  const timerSubscribersRef = useRef<Set<(sec: number) => void>>(new Set());
  const subscribeTimer = React.useCallback((fn: (sec: number) => void) => {
    timerSubscribersRef.current.add(fn);
    return () => {
      timerSubscribersRef.current.delete(fn);
    };
  }, []);
  const getTimerSeconds = React.useCallback(() => timerSecondsRef.current, []);
  const updateTimerSeconds = React.useCallback((nextSec: number, persistNow = false) => {
    timerSecondsRef.current = nextSec;
    setHasTimerElapsed((prev) => (prev === (nextSec > 0) ? prev : nextSec > 0));
    timerSubscribersRef.current.forEach((fn) => fn(nextSec));
    if (persistNow && !sessionClearedRef.current) {
      try {
        localStorage.setItem(
          latestKeyRef.current,
          JSON.stringify({ ...latestStateRef.current, timerSeconds: nextSec })
        );
      } catch {
        // Ignore storage quota errors
      }
    }
  }, []);
  const [timerRunning, setTimerRunning] = useState(false);
  const [fullscreen, setFullscreen] = useState(false);
  const prevStorageKeyRef = useRef(storageKey);
  const pendingHydrateBoardRef = useRef<CompanionBoardState | null>(null);

  // Lock background page scroll via a dedicated class on <html> so it never collides with useModalFocusTrap's body.style.overflow!
  useEffect(() => {
    if (!fullscreen || typeof document === 'undefined') return;
    document.documentElement.classList.add('av-fullscreen-lock');
    return () => {
      document.documentElement.classList.remove('av-fullscreen-lock');
    };
  }, [fullscreen]);

  // Sync Player 1 default name once Firestore profile hydrates
  useEffect(() => {
    if (!metaHydrated || !metaDisplayName) return;
    setState((prev) => {
      if (!prev.players[0]) return prev;
      const curName = prev.players[0].name;
      if (curName === 'Collezionista' || curName === 'Giocatore 1') {
        const nextPlayers = [...prev.players];
        nextPlayers[0] = { ...nextPlayers[0], name: metaDisplayName };
        return { ...prev, players: nextPlayers };
      }
      return prev;
    });
  }, [metaHydrated, metaDisplayName]);

  // Per-player expandable drawers
  const [openCmdPanelId, setOpenCmdPanelId] = useState<string | null>(null);
  const [showExtendedCmdSources, setShowExtendedCmdSources] = useState(false);
  const [openTokensId, setOpenTokensId] = useState<string | null>(null);
  const [openSettingsId, setOpenSettingsId] = useState<string | null>(null);
  const [openExtrasId, setOpenExtrasId] = useState<string | null>(null);
  const [manaBarOpen, setManaBarOpen] = useState(false);

  // Recent life delta pills (e.g. "-4", "+5") auto-clearing after 2.4s
  const [recentDeltas, setRecentDeltas] = useState<Record<string, number>>({});
  const deltaTimersRef = useRef<Record<string, number>>({});

  // Tool modals
  const [toolsOpen, setToolsOpen] = useState(false);
  const [lookupOpen, setLookupOpen] = useState(false);
  const [saveMatchOpen, setSaveMatchOpen] = useState(false);
  const [confirmResetOpen, setConfirmResetOpen] = useState(false);
  const [deleteMatchId, setDeleteMatchId] = useState<string | null>(null);

  const preset = FORMAT_PRESETS.find((f) => f.key === state.presetKey) || FORMAT_PRESETS[0];

  // Persist live tabletop state without 1Hz localStorage thrashing or cloud-sync starvation while timer runs
  const latestStateRef = useRef<CompanionBoardState>(state);
  const timerModeRef = useRef<'stopwatch' | 'round50'>(state.timerMode);
  const latestKeyRef = useRef(storageKey);
  const localSaveTimerRef = useRef<number | null>(null);
  const cloudSaveTimerRef = useRef<number | null>(null);
  const pendingCloudPushRef = useRef<{ uid: string; payload: CompanionCloudPayload } | null>(null);
  const lastSyncedCloudSigRef = useRef<string>(serializeCompanionCloudSignature(state));
  const lastAppliedCloudTsRef = useRef<number>(state.updatedAt || 0);

  useEffect(() => {
    latestStateRef.current = {
      ...state,
      updatedAt: Math.max(state.updatedAt || 0, latestStateRef.current.updatedAt || 0),
    };
    timerModeRef.current = state.timerMode;
  }, [state]);

  // Guard against post-logout / GDPR Art. 17 unmount resurrection of player/deck names in localStorage or Cloud
  useEffect(() => {
    sessionClearedRef.current = false;
    return registerSessionCleanupHook(() => {
      sessionClearedRef.current = true;
      pendingCloudPushRef.current = null;
      if (localSaveTimerRef.current !== null) {
        window.clearTimeout(localSaveTimerRef.current);
        localSaveTimerRef.current = null;
      }
      if (cloudSaveTimerRef.current !== null) {
        window.clearTimeout(cloudSaveTimerRef.current);
        cloudSaveTimerRef.current = null;
      }
    });
  }, [storageKey]);

  const flushPendingCloudPush = () => {
    if (cloudSaveTimerRef.current !== null) {
      window.clearTimeout(cloudSaveTimerRef.current);
      cloudSaveTimerRef.current = null;
    }
    if (sessionClearedRef.current) {
      pendingCloudPushRef.current = null;
      return;
    }
    const pending = pendingCloudPushRef.current;
    if (!pending) return;
    pendingCloudPushRef.current = null;
    void saveCompanionStateCloud(pending.uid, pending.payload).catch(() => {
      // Non-fatal: localStorage remains authoritative offline
    });
  };

  // Preload accepted friends' shared decks (decks-only: skips heavy trade_binder & wishlist reads)
  useEffect(() => {
    if (isDemo || !user || !emailVerified || acceptedFriends.length === 0) return;
    void loadAllAcceptedFriendDecksOnly(user.uid);
  }, [isDemo, user, emailVerified, acceptedFriends.length, loadAllAcceptedFriendDecksOnly]);

  // Cross-device Companion Cloud Sync (users/{uid}/meta/companion) with cache guard & automatic error recovery
  useEffect(() => {
    if (isDemo || !user?.uid) return;
    const uid = user.uid;
    const activeKey = getCompanionStorageKey(uid, false);
    cloudListenerErroredRef.current = false;
    let alive = true;
    let unsub: (() => void) | null = null;

    void waitForFirestoreReady().finally(() => {
      if (!alive) return;
      unsub = subscribeCompanionState(
      uid,
      (remote, fromCache, snapMeta) => {
        if (!alive) return;
        cloudListenerErroredRef.current = false;
        const isFromCache = snapMeta?.fromCache ?? fromCache;
        if (snapMeta?.hasPendingWrites) return;
        if (isFromCache && hasHydratedCloudRef.current) return;
        if (!isFromCache) {
          hasHydratedCloudRef.current = true;
        }
        if (!remote || remote.players.length < 2) return;
        const localTs = Math.max(latestStateRef.current.updatedAt || 0, lastAppliedCloudTsRef.current);
        const localEpoch = latestStateRef.current.gameEpoch || 0;
        const remoteEpoch = remote.gameEpoch ?? 0;
        const shouldApply =
          remoteEpoch > localEpoch ||
          (remoteEpoch === localEpoch && remote.updatedAt > localTs);
        if (shouldApply) {
          hasHydratedCloudRef.current = true;
          lastAppliedCloudTsRef.current = Math.max(remote.updatedAt, localTs);
          pendingCloudPushRef.current = null;
          if (cloudSaveTimerRef.current !== null) {
            window.clearTimeout(cloudSaveTimerRef.current);
            cloudSaveTimerRef.current = null;
          }
          const merged = hydrateStateFromCloud(remote, latestStateRef.current);
          lastSyncedCloudSigRef.current = serializeCompanionCloudSignature(merged);
          latestStateRef.current = merged;
          if (remoteEpoch > localEpoch) {
            setUndoStack([]);
          }
          try {
            localStorage.setItem(
              activeKey,
              JSON.stringify({ ...merged, timerSeconds: timerSecondsRef.current })
            );
          } catch {
            // Ignore storage quota errors
          }
          setState(merged);
        }
      },
      () => {
        if (!alive) return;
        cloudListenerErroredRef.current = true;
      }
    );
    });

    const tryReattachIfErrored = () => {
      if (cloudListenerErroredRef.current) {
        cloudListenerErroredRef.current = false;
        setCloudListenerNonce((n) => n + 1);
      }
    };
    const onVisibility = () => {
      if (document.visibilityState === 'visible') {
        tryReattachIfErrored();
      }
    };
    window.addEventListener('online', tryReattachIfErrored);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      alive = false;
      unsub?.();
      window.removeEventListener('online', tryReattachIfErrored);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [isDemo, user?.uid, cloudListenerNonce]);

  useEffect(() => {
    if (prevStorageKeyRef.current !== storageKey) {
      if (localSaveTimerRef.current !== null) {
        window.clearTimeout(localSaveTimerRef.current);
        localSaveTimerRef.current = null;
      }
      if (!sessionClearedRef.current) {
        flushPendingCloudPush();
        // Flush previous user's state under the previous key before switching
        try {
          localStorage.setItem(
            prevStorageKeyRef.current,
            JSON.stringify({ ...latestStateRef.current, timerSeconds: timerSecondsRef.current })
          );
        } catch {
          // Ignore storage quota errors
        }
      }
      sessionClearedRef.current = false;
      const next = loadInitialState(ownerName, storageKey);
      const { timerSeconds: nextSec, ...nextBoard } = next;
      prevStorageKeyRef.current = storageKey;
      latestKeyRef.current = storageKey;
      latestStateRef.current = nextBoard;
      pendingHydrateBoardRef.current = nextBoard;
      hasHydratedCloudRef.current = (nextBoard.updatedAt || 0) > 0;
      lastAppliedCloudTsRef.current = nextBoard.updatedAt || 0;
      lastSyncedCloudSigRef.current = serializeCompanionCloudSignature(nextBoard);
      setUndoStack([]);
      setTimerRunning(false);
      updateTimerSeconds(nextSec, false);
      setState(nextBoard);
    }
  }, [storageKey, ownerName, updateTimerSeconds]);

  // Persist on real gameplay mutations ONLY (decoupled from 1Hz timer ticks and StrictMode-safe!)
  useEffect(() => {
    // Guard against same-commit account-switch race where `storageKey` changed but `state` is still User A's board
    if (pendingHydrateBoardRef.current !== null) {
      if (state !== pendingHydrateBoardRef.current) return;
      pendingHydrateBoardRef.current = null;
    }
    const targetKey = storageKey;
    const currentCloudSig = serializeCompanionCloudSignature(state);
    const isInitialOrRemote = currentCloudSig === lastSyncedCloudSigRef.current;

    const mutationTs = isInitialOrRemote
      ? Math.max(state.updatedAt || 0, latestStateRef.current.updatedAt || 0, lastAppliedCloudTsRef.current)
      : Date.now();
    const snapBoard: CompanionBoardState = {
      ...state,
      updatedAt: Math.max(state.updatedAt || 0, latestStateRef.current.updatedAt || 0, mutationTs),
    };
    if (!isInitialOrRemote) {
      lastSyncedCloudSigRef.current = currentCloudSig;
      lastAppliedCloudTsRef.current = snapBoard.updatedAt || mutationTs;
      latestStateRef.current = snapBoard;
    }

    if (localSaveTimerRef.current !== null) {
      window.clearTimeout(localSaveTimerRef.current);
    }
    localSaveTimerRef.current = window.setTimeout(() => {
      localSaveTimerRef.current = null;
      if (sessionClearedRef.current || latestKeyRef.current !== targetKey) return;
      try {
        localStorage.setItem(
          targetKey,
          JSON.stringify({ ...snapBoard, timerSeconds: timerSecondsRef.current })
        );
      } catch {
        // Ignore storage quota errors
      }
    }, 800);

    if (!isInitialOrRemote && !isDemo && user?.uid && !sessionClearedRef.current) {
      const targetUid = user.uid;
      const payload = toCompanionCloudPayload(snapBoard, snapBoard.updatedAt || Date.now());
      pendingCloudPushRef.current = { uid: targetUid, payload };
      if (cloudSaveTimerRef.current !== null) {
        window.clearTimeout(cloudSaveTimerRef.current);
      }
      cloudSaveTimerRef.current = window.setTimeout(() => {
        cloudSaveTimerRef.current = null;
        if (latestKeyRef.current !== targetKey) return;
        const activePending = pendingCloudPushRef.current;
        if (!activePending || activePending.uid !== targetUid) return;
        pendingCloudPushRef.current = null;
        void saveCompanionStateCloud(targetUid, activePending.payload).catch(() => {
          // Non-fatal: localStorage remains authoritative offline
        });
      }, 1500);
    }

    return () => {
      if (localSaveTimerRef.current !== null) {
        window.clearTimeout(localSaveTimerRef.current);
        localSaveTimerRef.current = null;
      }
    };
  }, [state, storageKey, isDemo, user?.uid]);

  // Persist timer immediately when paused
  useEffect(() => {
    if (timerRunning || sessionClearedRef.current) return;
    try {
      localStorage.setItem(
        latestKeyRef.current,
        JSON.stringify({ ...latestStateRef.current, timerSeconds: timerSecondsRef.current })
      );
    } catch {
      // Ignore storage quota errors
    }
  }, [timerRunning]);

  // Flush local storage & any pending cloud sync on unmount, pagehide, or visibilitychange (hidden)
  useEffect(() => {
    const flush = () => {
      if (sessionClearedRef.current) return;
      try {
        localStorage.setItem(
          latestKeyRef.current,
          JSON.stringify({ ...latestStateRef.current, timerSeconds: timerSecondsRef.current })
        );
      } catch {
        // Ignore storage quota errors
      }
      flushPendingCloudPush();
    };
    const onVisibilityHide = () => {
      if (document.visibilityState === 'hidden') {
        flush();
      }
    };
    window.addEventListener('pagehide', flush);
    document.addEventListener('visibilitychange', onVisibilityHide);
    return () => {
      window.removeEventListener('pagehide', flush);
      document.removeEventListener('visibilitychange', onVisibilityHide);
      flush();
    };
  }, []);

  // Screen Wake Lock while in Fullscreen or while Match Timer is running (with in-flight guard & OS-release recovery)
  const wakeLockActive = fullscreen || timerRunning;
  useEffect(() => {
    if (!wakeLockActive || typeof navigator === 'undefined') return;
    type WakeLockSentinelLike = {
      released?: boolean;
      release: () => Promise<void>;
      addEventListener?: (type: string, listener: () => void) => void;
      removeEventListener?: (type: string, listener: () => void) => void;
    };
    const wakeLockApi = (
      navigator as Navigator & {
        wakeLock?: { request: (type: 'screen') => Promise<WakeLockSentinelLike> };
      }
    ).wakeLock;
    if (!wakeLockApi || typeof wakeLockApi.request !== 'function') return;

    let active = true;
    let inFlight = false;
    let sentinel: WakeLockSentinelLike | null = null;

    const handleSentinelRelease = () => {
      sentinel = null;
      if (active && document.visibilityState === 'visible') {
        void acquire();
      }
    };

    const detachSentinel = () => {
      if (!sentinel) return;
      const old = sentinel;
      sentinel = null;
      old.removeEventListener?.('release', handleSentinelRelease);
      void old.release().catch(() => {});
    };

    const acquire = async () => {
      if (!active || inFlight || sentinel || document.visibilityState !== 'visible') return;
      inFlight = true;
      try {
        const nextSentinel = await wakeLockApi.request('screen');
        if (!active || document.visibilityState !== 'visible') {
          void nextSentinel.release().catch(() => {});
          return;
        }
        sentinel = nextSentinel;
        sentinel.addEventListener?.('release', handleSentinelRelease);
      } catch {
        // Non-fatal: browser policy, low power mode, or hidden tab
      } finally {
        inFlight = false;
      }
    };

    const onVisibilityWake = () => {
      if (document.visibilityState === 'visible') {
        void acquire();
      } else {
        detachSentinel();
      }
    };

    void acquire();
    document.addEventListener('visibilitychange', onVisibilityWake);
    return () => {
      active = false;
      document.removeEventListener('visibilitychange', onVisibilityWake);
      detachSentinel();
    };
  }, [wakeLockActive]);

  // Escape exits fullscreen when no modal is open
  useEffect(() => {
    if (!fullscreen) return;
    const onKey = (e: KeyboardEvent) => {
      if (
        e.key === 'Escape' &&
        !toolsOpen &&
        !lookupOpen &&
        !saveMatchOpen &&
        !confirmResetOpen &&
        !deleteMatchId
      ) {
        setFullscreen(false);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [fullscreen, toolsOpen, lookupOpen, saveMatchOpen, confirmResetOpen, deleteMatchId]);

  // Match timer tick (updates isolated leaf subscribers without re-rendering CompanionPage at 1Hz!)
  useEffect(() => {
    if (!timerRunning) return;
    const id = window.setInterval(() => {
      const cur = timerSecondsRef.current;
      if (timerModeRef.current === 'round50' && cur >= 50 * 60) {
        setTimerRunning(false);
        return;
      }
      const next = cur + 1;
      updateTimerSeconds(next, next % 15 === 0);
      if (timerModeRef.current === 'round50' && next >= 50 * 60) {
        setTimerRunning(false);
      }
    }, 1000);
    return () => window.clearInterval(id);
  }, [timerRunning, updateTimerSeconds]);

  // Cleanup delta timers on unmount
  const clearAllDeltaTimers = () => {
    for (const t of Object.values(deltaTimersRef.current)) {
      window.clearTimeout(t);
    }
    deltaTimersRef.current = {};
  };

  useEffect(() => {
    return () => {
      clearAllDeltaTimers();
    };
  }, []);

  const bumpRecentDelta = (playerId: string, delta: number) => {
    setRecentDeltas((prev) => ({ ...prev, [playerId]: (prev[playerId] || 0) + delta }));
    if (deltaTimersRef.current[playerId]) {
      window.clearTimeout(deltaTimersRef.current[playerId]);
    }
    deltaTimersRef.current[playerId] = window.setTimeout(() => {
      setRecentDeltas((prev) => {
        const next = { ...prev };
        delete next[playerId];
        return next;
      });
    }, 2400);
  };

  const snapshotOfBoard = (s: CompanionBoardState): CompanionUndoSnapshot => ({
    players: s.players.map((p) => ({
      ...p,
      commanderDamage: { ...p.commanderDamage },
      tokens: { ...p.tokens },
    })),
    turnCount: s.turnCount,
    activePlayerIdx: s.activePlayerIdx,
    firstPlayerIdx: s.firstPlayerIdx,
    monarchId: s.monarchId,
    initiativeId: s.initiativeId,
    stormCount: s.stormCount,
    dayNight: s.dayNight ?? null,
    manaPool: s.manaPool ? { ...s.manaPool } : createEmptyManaPool(),
  });

  const undoStackRef = useRef(undoStack);
  useEffect(() => {
    undoStackRef.current = undoStack;
  }, [undoStack]);

  const applyGameplayState = (
    updater: (prev: CompanionBoardState) => CompanionBoardState,
    recordUndo = true
  ) => {
    const prev = latestStateRef.current;
    const next = updater(prev);
    if (next === prev) return;
    if (recordUndo) {
      const snap = snapshotOfBoard(prev);
      const nextStack = [...undoStackRef.current.slice(-(MAX_UNDO_SNAPSHOTS - 1)), snap];
      undoStackRef.current = nextStack;
      setUndoStack(nextStack);
    }
    latestStateRef.current = next;
    setState(next);
  };

  const handleUndo = () => {
    const curStack = undoStackRef.current;
    if (curStack.length === 0) return;
    const last = curStack[curStack.length - 1];
    const nextStack = curStack.slice(0, -1);
    undoStackRef.current = nextStack;
    setUndoStack(nextStack);
    clearAllDeltaTimers();
    setRecentDeltas({});
    const prev = latestStateRef.current;
    const restored: CompanionBoardState = {
      ...prev,
      players: last.players,
      turnCount: last.turnCount,
      activePlayerIdx: Math.min(last.players.length - 1, Math.max(0, last.activePlayerIdx)),
      firstPlayerIdx:
        last.firstPlayerIdx !== undefined
          ? Math.min(last.players.length - 1, Math.max(0, last.firstPlayerIdx))
          : prev.firstPlayerIdx,
      monarchId: last.monarchId,
      initiativeId: last.initiativeId,
      stormCount: last.stormCount ?? 0,
      dayNight: last.dayNight ?? null,
      manaPool: last.manaPool ? { ...last.manaPool } : createEmptyManaPool(),
    };
    latestStateRef.current = restored;
    setState(restored);
  };

  const updatePlayer = (
    playerId: string,
    updater: (p: CompanionPlayer) => CompanionPlayer,
    recordUndo = true
  ) => {
    applyGameplayState(
      (prev) => ({
        ...prev,
        players: prev.players.map((p) => (p.id === playerId ? updater(p) : p)),
      }),
      recordUndo
    );
  };

  const adjustLife = (playerId: string, delta: number) => {
    updatePlayer(playerId, (p) => ({ ...p, life: p.life + delta }));
    bumpRecentDelta(playerId, delta);
  };

  const adjustCommanderDamage = (targetPlayerId: string, sourcePlayerId: string, delta: number) => {
    const curState = latestStateRef.current;
    const targetPlayer = curState.players.find((p) => p.id === targetPlayerId);
    if (!targetPlayer) return;
    const cur = targetPlayer.commanderDamage[sourcePlayerId] || 0;
    const nextVal = Math.max(0, Math.min(999, cur + delta));
    const appliedDiff = nextVal - cur;
    if (appliedDiff === 0) return;

    const lifeDelta = curState.cmdDamageReducesLife ? -appliedDiff : 0;
    applyGameplayState((prev) => ({
      ...prev,
      players: prev.players.map((p) => {
        if (p.id !== targetPlayerId) return p;
        const c = p.commanderDamage[sourcePlayerId] || 0;
        const nv = Math.max(0, Math.min(999, c + delta));
        const diff = nv - c;
        if (diff === 0) return p;
        return {
          ...p,
          life: p.life + (prev.cmdDamageReducesLife ? -diff : 0),
          commanderDamage: { ...p.commanderDamage, [sourcePlayerId]: nv },
        };
      }),
    }));
    if (lifeDelta !== 0) {
      bumpRecentDelta(targetPlayerId, lifeDelta);
    }
  };

  const applyFormatPreset = (key: FormatPresetKey) => {
    const target = FORMAT_PRESETS.find((f) => f.key === key) || FORMAT_PRESETS[0];
    setTimerRunning(false);
    updateTimerSeconds(0, true);
    clearAllDeltaTimers();
    setRecentDeltas({});
    undoStackRef.current = [];
    setUndoStack([]);
    applyGameplayState(
      (prev) => ({
        ...prev,
        presetKey: target.key,
        startingLife: target.startingLife,
        turnCount: 1,
        firstPlayerIdx: 0,
        activePlayerIdx: 0,
        monarchId: null,
        initiativeId: null,
        stormCount: 0,
        dayNight: null,
        manaPool: createEmptyManaPool(),
        gameEpoch: ((prev.gameEpoch || 0) >= 1_000_000 ? 1 : (prev.gameEpoch || 0) + 1),
        players: buildPlayers(target.defaultPlayers, target.startingLife, ownerName, prev.players),
      }),
      false
    );
    setOpenCmdPanelId(null);
    setOpenTokensId(null);
    setOpenExtrasId(null);
    setOpenSettingsId(null);
    addToast(`Tavolo impostato su ${target.label} (${target.startingLife} vite)`, 'info');
  };

  const setPlayerCount = (count: number) => {
    applyGameplayState((prev) => {
      if (prev.players.length === count) return prev;
      const nextPlayersRaw: CompanionPlayer[] = Array.from({ length: count }, (_, idx) => {
        const existing = prev.players[idx];
        if (existing) return existing;
        return {
          id: `p_${idx + 1}`,
          name: idx === 0 ? ownerName || 'Giocatore 1' : `Giocatore ${idx + 1}`,
          color: PLAYER_ACCENTS[idx % PLAYER_ACCENTS.length],
          life: prev.startingLife,
          poison: 0,
          commanderTax: 0,
          commanderTaxB: 0,
          energy: 0,
          experience: 0,
          storm: 0,
          rad: 0,
          ringLevel: 0,
          speed: 0,
          dungeonRoom: '',
          station: 0,
          ascend: false,
          commanderDamage: {},
          tokens: createEmptyTokens(),
        };
      });
      const validIds = new Set(nextPlayersRaw.map((p) => p.id));
      const nextPlayers = nextPlayersRaw.map((p) => {
        const prunedCmdDmg: Record<string, number> = {};
        for (const [srcId, dmg] of Object.entries(p.commanderDamage || {})) {
          const baseSrcId = srcId.endsWith('_b') ? srcId.slice(0, -2) : srcId;
          if (validIds.has(baseSrcId)) prunedCmdDmg[srcId] = dmg;
        }
        return { ...p, commanderDamage: prunedCmdDmg };
      });
      return {
        ...prev,
        firstPlayerIdx: Math.min(prev.firstPlayerIdx ?? 0, count - 1),
        activePlayerIdx: Math.min(prev.activePlayerIdx, count - 1),
        monarchId: prev.monarchId && validIds.has(prev.monarchId) ? prev.monarchId : null,
        initiativeId: prev.initiativeId && validIds.has(prev.initiativeId) ? prev.initiativeId : null,
        players: nextPlayers,
      };
    });
  };

  const resetGameConfirmed = () => {
    setTimerRunning(false);
    updateTimerSeconds(0, true);
    clearAllDeltaTimers();
    undoStackRef.current = [];
    setUndoStack([]);
    applyGameplayState(
      (prev) => ({
        ...prev,
        turnCount: 1,
        firstPlayerIdx: 0,
        activePlayerIdx: 0,
        monarchId: null,
        initiativeId: null,
        stormCount: 0,
        dayNight: null,
        manaPool: createEmptyManaPool(),
        gameEpoch: ((prev.gameEpoch || 0) >= 1_000_000 ? 1 : (prev.gameEpoch || 0) + 1),
        players: prev.players.map((p) => ({
          ...p,
          life: prev.startingLife,
          poison: 0,
          commanderTax: 0,
          commanderTaxB: 0,
          energy: 0,
          experience: 0,
          storm: 0,
          rad: 0,
          ringLevel: 0,
          speed: 0,
          dungeonRoom: '',
          station: 0,
          ascend: false,
          commanderDamage: {},
          tokens: createEmptyTokens(),
        })),
      }),
      false
    );
    setRecentDeltas({});
    setOpenCmdPanelId(null);
    setOpenTokensId(null);
    setOpenExtrasId(null);
    setConfirmResetOpen(false);
    addToast('Nuova partita iniziata!', 'success');
  };

  const passTurn = () => {
    applyGameplayState((prev) => {
      const total = prev.players.length;
      if (total === 0) return prev;
      const curPreset = FORMAT_PRESETS.find((f) => f.key === prev.presetKey) || FORMAT_PRESETS[0];
      const aliveFlags = prev.players.map((p) => !isPlayerEliminated(p, curPreset).eliminated);
      if (!aliveFlags.some(Boolean)) return prev;

      const startIdx = Math.min(total - 1, Math.max(0, prev.firstPlayerIdx ?? 0));
      let nextIdx = prev.activePlayerIdx;
      let crossedStart = false;

      for (let step = 0; step < total; step++) {
        nextIdx = (nextIdx + 1) % total;
        if (nextIdx === startIdx) crossedStart = true;
        if (aliveFlags[nextIdx]) break;
      }

      return {
        ...prev,
        activePlayerIdx: nextIdx,
        turnCount: crossedStart ? prev.turnCount + 1 : prev.turnCount,
        // Reset global Storm count (CR 702.40a) and unspent mana pool between turns
        stormCount: 0,
        manaPool: createEmptyManaPool(),
        players: prev.players.map((p) => (p.storm > 0 ? { ...p, storm: 0 } : p)),
      };
    });
  };

  const linkFriendToPlayer = (playerId: string, friendUid: string) => {
    if (!friendUid) {
      updatePlayer(playerId, (p) => ({
        ...p,
        friendUid: undefined,
        ...(p.deckId?.startsWith('friend:')
          ? { deckId: undefined, deckName: undefined, commanderImage: undefined }
          : {}),
      }));
      return;
    }
    const friend = acceptedFriends.find((f) => f.uid === friendUid);
    if (!friend) return;
    void loadFriendBundle(friendUid);
    updatePlayer(playerId, (p) => ({
      ...p,
      name: friend.name,
      friendUid: friend.uid,
      ...(p.friendUid !== friend.uid
        ? { deckId: undefined, deckName: undefined, commanderImage: undefined }
        : {}),
    }));
  };

  const openSettingsFriendUid = openSettingsId
    ? state.players.find((x) => x.id === openSettingsId)?.friendUid || null
    : null;

  useEffect(() => {
    if (!openSettingsFriendUid || isDemo || !user) return;
    void loadFriendBundle(openSettingsFriendUid);
  }, [openSettingsFriendUid, isDemo, user, loadFriendBundle]);

  const linkDeckToPlayer = (playerId: string, deckId: string) => {
    if (!deckId) {
      updatePlayer(playerId, (p) => ({
        ...p,
        deckId: undefined,
        deckName: undefined,
        commanderImage: undefined,
      }));
      return;
    }
    if (deckId.startsWith('friend:')) {
      const parts = deckId.split(':');
      const fUid = parts[1];
      const fDeckId = parts.slice(2).join(':');
      const fDeck = friendBundles[fUid]?.decksIndex?.decks?.find((d) => d.id === fDeckId);
      if (!fDeck) return;
      updatePlayer(playerId, (p) => ({
        ...p,
        deckId,
        deckName: fDeck.name,
        commanderImage: sanitizeScryfallImageUrl(fDeck.commanderImage || fDeck.coverImage),
      }));
      return;
    }
    const deck = decks.find((d) => d.id === deckId);
    if (!deck) return;
    const coverImg = deck.commander
      ? getCardImageUrl(deck.commander)
      : deck.coverImage || (deck.mainboard[0] ? getCardImageUrl(deck.mainboard[0]) : undefined);
    updatePlayer(playerId, (p) => ({
      ...p,
      deckId: deck.id,
      deckName: deck.name,
      commanderImage: coverImg,
    }));
  };

  const simplePlayers: SimpleTablePlayer[] = useMemo(
    () =>
      state.players.map((p) => ({
        id: p.id,
        name: p.name,
        color: p.color,
        deckId: p.deckId,
        deckName: p.deckName,
        life: p.life,
        eliminated: isPlayerEliminated(p, preset).eliminated,
      })),
    [state.players, preset]
  );

  // Match History Analytics
  const historyStats = useMemo(() => {
    const total = matchHistory.length;
    const normOwner = ownerName.trim().toLowerCase();
    const myWins = matchHistory.filter((m) => {
      const winnerNorm = String(m?.winnerName || '').trim().toLowerCase();
      if (!winnerNorm) return false;
      const playersArr = Array.isArray(m?.players) ? m.players : [];
      const ownerInMatch = playersArr.some(
        (pl) => String(pl?.name || '').trim().toLowerCase() === normOwner
      );
      if (ownerInMatch || !playersArr.length) {
        return winnerNorm === normOwner;
      }
      // Resilient fallback if the user later changed their profile displayName: Seat 1 is the host player
      const seat1Norm = String(playersArr[0]?.name || '').trim().toLowerCase();
      return Boolean(seat1Norm && winnerNorm === seat1Norm);
    }).length;
    const avgDuration = total
      ? Math.round(matchHistory.reduce((s, m) => s + (Number(m?.durationSeconds) || 0), 0) / total)
      : 0;

    const deckMap = new Map<string, { id: string; name: string; played: number; wins: number }>();
    for (const m of matchHistory) {
      const winnerNorm = String(m?.winnerName || '').trim().toLowerCase();
      let creditedWinForMatch = false;
      for (const pl of Array.isArray(m?.players) ? m.players : []) {
        if (!pl || (!pl.deckId && !pl.deckName)) continue;
        // Exclude opponent friend decks from the user's personal Vault deck winrate stats
        if (typeof pl.deckId === 'string' && pl.deckId.startsWith('friend:')) continue;
        const key = pl.deckId || pl.deckName || '';
        const cur = deckMap.get(key) || {
          id: key,
          name: pl.deckName || 'Mazzo',
          played: 0,
          wins: 0,
        };
        cur.played += 1;
        const plNameNorm = String(pl.name || '').trim().toLowerCase();
        const isWinnerPlayer = Boolean(winnerNorm && plNameNorm === winnerNorm);
        const deckMatches = !m.winnerDeckId
          ? !pl.deckId || m.winnerDeckName === pl.deckName
          : m.winnerDeckId === pl.deckId;
        if (!creditedWinForMatch && isWinnerPlayer && deckMatches) {
          cur.wins += 1;
          creditedWinForMatch = true;
        }
        deckMap.set(key, cur);
      }
    }
    const deckStats = Array.from(deckMap.values()).sort(
      (a, b) => b.wins - a.wins || b.played - a.played
    );

    return {
      total,
      myWins,
      winrate: total > 0 ? Math.round((myWins / total) * 100) : 0,
      avgDuration,
      topDeck: deckStats[0] || null,
      deckStats,
    };
  }, [matchHistory, ownerName]);

  const topRowCount = Math.floor(state.players.length / 2);
  const isSingleColumnPortraitStack = isPhone && !isLandscape && state.players.length > 2;
  const gridColsClass =
    state.players.length === 2
      ? state.tabletopRotate
        ? 'grid-cols-1 w-full max-w-2xl mx-auto'
        : 'grid-cols-1 md:grid-cols-2 max-md:landscape:grid-cols-2'
      : state.players.length === 5
      ? 'grid-cols-1 md:grid-cols-6 max-md:landscape:grid-cols-6'
      : state.players.length === 6
      ? 'grid-cols-1 md:grid-cols-3 max-md:landscape:grid-cols-3'
      : 'grid-cols-1 md:grid-cols-2 max-md:landscape:grid-cols-2';

  const containerClasses = fullscreen
    ? 'fixed inset-0 z-50 bg-[#080a10] p-3 sm:p-4 overflow-y-auto flex flex-col gap-3 mobile-tablet:h-dvh mobile-tablet:min-h-dvh mobile-tablet:overscroll-contain av-safe-all'
    : 'space-y-4';

  return (
    <div className={containerClasses}>
      {/* Top Bar: Title & Mode Tabs (hidden title in fullscreen for max tabletop room) */}
      {!fullscreen && (
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="font-display text-2xl font-bold text-white flex items-center gap-2">
              <Swords className="w-6 h-6 text-indigo-400" /> Companion da Tavolo
            </h1>
            <p className="text-xs text-slate-400">
              Segnapunti Commander &amp; MTG, Danni da Comandante, Dadi, Ruling al volo e Storico Partite collegato ai tuoi Mazzi.
            </p>
          </div>

          <div
            role="tablist"
            aria-label="Sezioni Companion"
            className="inline-flex rounded-xl bg-slate-900/90 p-1 border border-slate-800 text-xs"
          >
            <button
              type="button"
              role="tab"
              aria-selected={sectionTab === 'table'}
              onClick={() => setSectionTab('table')}
              className={`px-3.5 py-1.5 rounded-lg font-semibold flex items-center gap-1.5 cursor-pointer transition ${
                sectionTab === 'table'
                  ? 'bg-indigo-600 text-white shadow'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              <Swords className="w-3.5 h-3.5" /> Plancia Tavolo
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={sectionTab === 'history'}
              onClick={() => setSectionTab('history')}
              className={`px-3.5 py-1.5 rounded-lg font-semibold flex items-center gap-1.5 cursor-pointer transition ${
                sectionTab === 'history'
                  ? 'bg-amber-600 text-white shadow'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              <Trophy className="w-3.5 h-3.5" /> Storico Partite
              {matchHistory.length > 0 && (
                <span className="px-1.5 py-0.5 rounded-full bg-black/25 text-[10px] font-mono">
                  {matchHistory.length}
                </span>
              )}
            </button>
          </div>
        </div>
      )}

      {sectionTab === 'table' || fullscreen ? (
        <>
          {/* Compact Fullscreen Mini-Bar on Mobile/Tablet */}
          {fullscreen && isMobileOrTablet && !fullscreenControlsOpen && (
            <div className="vault-panel rounded-2xl px-3 py-2 flex flex-wrap items-center justify-between gap-2 text-xs shrink-0">
              <div className="flex items-center gap-2">
                <span className="font-mono font-bold text-white">T{state.turnCount}</span>
                <button
                  type="button"
                  onClick={passTurn}
                  className="px-2.5 py-1.5 rounded-lg bg-indigo-500/25 border border-indigo-400/40 text-indigo-200 font-semibold flex items-center gap-1 cursor-pointer"
                >
                  Passa <SkipForward className="w-3.5 h-3.5" />
                </button>
                <span className="font-mono text-slate-300 text-[11px]">
                  <MatchTimerText
                    mode={state.timerMode}
                    getSeconds={getTimerSeconds}
                    subscribe={subscribeTimer}
                  />
                </span>
              </div>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  disabled={undoStack.length === 0}
                  onClick={handleUndo}
                  aria-label="Annulla ultima azione"
                  title={undoStack.length > 0 ? `Annulla (${undoStack.length})` : 'Nessuna azione da annullare'}
                  className="px-2 py-1.5 rounded-lg bg-slate-900 border border-slate-700 text-slate-200 disabled:opacity-35 font-semibold flex items-center gap-1 cursor-pointer disabled:cursor-not-allowed"
                >
                  <Undo2 className="w-3.5 h-3.5" /> Annulla
                </button>
                <button
                  type="button"
                  onClick={() => setToolsOpen(true)}
                  aria-label="Dadi e Moneta"
                  className="p-2 rounded-lg bg-indigo-500/15 border border-indigo-400/35 text-indigo-200 cursor-pointer"
                >
                  <Dices className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  onClick={() => applyGameplayState((p) => ({ ...p, tabletopRotate: !p.tabletopRotate }), false)}
                  aria-label="Ruota 180 gradi"
                  className={`p-2 rounded-lg border cursor-pointer ${
                    state.tabletopRotate
                      ? 'bg-emerald-500/20 border-emerald-400/45 text-emerald-200'
                      : 'bg-slate-900 border-slate-700 text-slate-300'
                  }`}
                >
                  <FlipVertical2 className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  onClick={() => setFullscreenControlsOpen(true)}
                  className="px-2.5 py-1.5 rounded-lg bg-slate-800 text-slate-200 font-semibold flex items-center gap-1 cursor-pointer"
                >
                  Menu <ChevronDown className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setFullscreen(false);
                    setFullscreenControlsOpen(false);
                  }}
                  aria-label="Esci da Schermo Intero"
                  className="p-2 rounded-lg bg-slate-900 border border-slate-700 text-slate-200 cursor-pointer"
                >
                  <Minimize2 className="w-4 h-4" />
                </button>
              </div>
            </div>
          )}

          {/* Compact Tabletop Control Strip */}
          {(!fullscreen || !isMobileOrTablet || fullscreenControlsOpen) && (
          <div className="vault-panel rounded-2xl p-3 flex flex-wrap items-center justify-between gap-2.5 text-xs">
            {/* Left: Format & Players */}
            <div className="flex flex-wrap items-center gap-1.5">
              <select
                value={state.presetKey}
                onChange={(e) => applyFormatPreset(e.target.value as FormatPresetKey)}
                aria-label="Formato partita"
                className="px-2.5 py-1.5 mobile-tablet:py-2 rounded-xl bg-slate-900 border border-slate-700 text-slate-100 font-semibold cursor-pointer"
              >
                {FORMAT_PRESETS.map((f) => (
                  <option key={f.key} value={f.key}>
                    {f.label} ({f.startingLife})
                  </option>
                ))}
              </select>

              <div
                role="group"
                aria-label="Numero giocatori"
                className="inline-flex rounded-xl bg-slate-900 border border-slate-800 p-0.5"
              >
                {[2, 3, 4, 5, 6].map((cnt) => (
                  <button
                    key={cnt}
                    type="button"
                    aria-pressed={state.players.length === cnt}
                    onClick={() => setPlayerCount(cnt)}
                    className={`px-2 py-1 mobile-tablet:px-2.5 mobile-tablet:py-1.5 rounded-lg font-bold transition cursor-pointer ${
                      state.players.length === cnt
                        ? 'bg-indigo-600 text-white'
                        : 'text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    {cnt}P
                  </button>
                ))}
              </div>

              {/* Turn Counter + Pass Turn */}
              <div className="inline-flex items-center gap-1 px-2.5 py-1 rounded-xl bg-slate-900 border border-slate-800">
                <span className="text-slate-400">Turno</span>
                <strong className="font-mono text-white text-sm">{state.turnCount}</strong>
                <button
                  type="button"
                  onClick={passTurn}
                  title="Passa al turno del giocatore successivo"
                  className="ml-1 px-2 py-0.5 mobile-tablet:px-2.5 mobile-tablet:py-1.5 rounded-lg bg-indigo-500/20 hover:bg-indigo-500/35 border border-indigo-400/30 text-indigo-200 font-semibold flex items-center gap-1 cursor-pointer"
                >
                  Passa <SkipForward className="w-3 h-3" />
                </button>
              </div>

              {/* Match Timer */}
              <div className="inline-flex items-center gap-1 px-2.5 py-1 rounded-xl bg-slate-900 border border-slate-800">
                <Clock className="w-3.5 h-3.5 text-slate-400" />
                <button
                  type="button"
                  onClick={() =>
                    applyGameplayState(
                      (p) => ({
                        ...p,
                        timerMode: p.timerMode === 'stopwatch' ? 'round50' : 'stopwatch',
                      }),
                      false
                    )
                  }
                  title="Clicca per alternare Cronometro / Round 50 min"
                  className="font-mono font-bold text-slate-200 hover:text-white cursor-pointer mobile-tablet:py-1"
                >
                  <MatchTimerText
                    mode={state.timerMode}
                    getSeconds={getTimerSeconds}
                    subscribe={subscribeTimer}
                  />
                </button>
                <button
                  type="button"
                  onClick={() => {
                    if (!timerRunning && state.timerMode === 'round50' && timerSecondsRef.current >= 50 * 60) {
                      updateTimerSeconds(0, true);
                    }
                    setTimerRunning((r) => !r);
                  }}
                  title={timerRunning ? 'Pausa timer' : 'Avvia timer'}
                  aria-label={timerRunning ? 'Pausa timer' : 'Avvia timer'}
                  className="p-1 mobile-tablet:p-2 rounded-lg hover:bg-white/10 text-indigo-300 cursor-pointer"
                >
                  {timerRunning ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
                </button>
                {hasTimerElapsed && (
                  <button
                    type="button"
                    onClick={() => {
                      setTimerRunning(false);
                      updateTimerSeconds(0, true);
                    }}
                    title="Azzera timer"
                    aria-label="Azzera timer"
                    className="p-1 mobile-tablet:p-2 rounded-lg hover:bg-white/10 text-slate-400 hover:text-white cursor-pointer"
                  >
                    <RotateCcw className="w-3 h-3" />
                  </button>
                )}
              </div>

              {/* Global Storm Counter (CR 702.40a: resets on Pass Turn) */}
              <div
                className={`inline-flex items-center gap-1 px-2 py-1 rounded-xl border ${
                  (state.stormCount || 0) > 0
                    ? 'bg-sky-500/15 border-sky-400/40 text-sky-200'
                    : 'bg-slate-900 border-slate-800 text-slate-300'
                }`}
                title="Contatore Storm globale del turno (si azzera passando turno — CR 702.40a)"
              >
                <Wind className="w-3.5 h-3.5 text-sky-300" />
                <span className="hidden sm:inline text-slate-400">Storm</span>
                <button
                  type="button"
                  aria-label="Riduci Storm globale"
                  onClick={() =>
                    applyGameplayState((p) => ({ ...p, stormCount: Math.max(0, (p.stormCount || 0) - 1) }))
                  }
                  className="px-1 hover:text-white font-bold cursor-pointer"
                >
                  -
                </button>
                <strong className="font-mono text-white">{state.stormCount || 0}</strong>
                <button
                  type="button"
                  aria-label="Aumenta Storm globale"
                  onClick={() =>
                    applyGameplayState((p) => ({ ...p, stormCount: Math.min(999, (p.stormCount || 0) + 1) }))
                  }
                  className="px-1 hover:text-white font-bold cursor-pointer"
                >
                  +
                </button>
              </div>

              {/* Day / Night Global Toggle */}
              <button
                type="button"
                onClick={() =>
                  applyGameplayState((p) => ({
                    ...p,
                    dayNight: p.dayNight === null || p.dayNight === undefined ? 'day' : p.dayNight === 'day' ? 'night' : null,
                  }))
                }
                title="Alterna stato Giorno / Notte (Daybound / Nightbound)"
                className={`px-2.5 py-1.5 mobile-tablet:py-2 rounded-xl border font-semibold inline-flex items-center gap-1 cursor-pointer transition ${
                  state.dayNight === 'day'
                    ? 'bg-amber-500/20 border-amber-400/45 text-amber-200'
                    : state.dayNight === 'night'
                    ? 'bg-indigo-500/25 border-indigo-400/45 text-indigo-200'
                    : 'bg-slate-900 border-slate-800 text-slate-400 hover:text-slate-200'
                }`}
              >
                {state.dayNight === 'night' ? (
                  <>
                    <Moon className="w-3.5 h-3.5" /> Notte
                  </>
                ) : state.dayNight === 'day' ? (
                  <>
                    <Sun className="w-3.5 h-3.5" /> Giorno
                  </>
                ) : (
                  <>
                    <Sun className="w-3.5 h-3.5 opacity-60" /> G/N
                  </>
                )}
              </button>

              {/* Floating Mana Pool Toggle */}
              {(() => {
                const mp = state.manaPool || createEmptyManaPool();
                const totalMana = mp.W + mp.U + mp.B + mp.R + mp.G + mp.C;
                return (
                  <button
                    type="button"
                    onClick={() => setManaBarOpen((o) => !o)}
                    title="Mana Pool galleggiante (W/U/B/R/G/C — si svuota passando turno)"
                    className={`px-2.5 py-1.5 mobile-tablet:py-2 rounded-xl border font-semibold inline-flex items-center gap-1 cursor-pointer transition ${
                      manaBarOpen || totalMana > 0
                        ? 'bg-fuchsia-500/20 border-fuchsia-400/45 text-fuchsia-200'
                        : 'bg-slate-900 border-slate-800 text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    <Flame className="w-3.5 h-3.5" /> Mana{totalMana > 0 ? ` (${totalMana})` : ''}
                  </button>
                );
              })()}
            </div>

            {/* Right: Undo, Tools, Quick Lookup, Rotation, Fullscreen, Save & Reset */}
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                disabled={undoStack.length === 0}
                onClick={handleUndo}
                title={
                  undoStack.length > 0
                    ? `Annulla ultima modifica (${undoStack.length}/${MAX_UNDO_SNAPSHOTS})`
                    : 'Nessuna azione da annullare'
                }
                aria-label="Annulla ultima azione"
                className="px-2.5 py-1.5 mobile-tablet:py-2 rounded-xl bg-slate-900 hover:bg-slate-800 border border-slate-700 text-slate-200 disabled:opacity-40 font-semibold flex items-center gap-1.5 cursor-pointer disabled:cursor-not-allowed"
              >
                <Undo2 className="w-3.5 h-3.5" /> Annulla
                {undoStack.length > 0 && (
                  <span className="font-mono text-[10px] text-slate-400">({undoStack.length})</span>
                )}
              </button>

              <button
                type="button"
                onClick={() => setToolsOpen(true)}
                className="px-2.5 py-1.5 mobile-tablet:py-2 rounded-xl bg-indigo-500/15 hover:bg-indigo-500/25 border border-indigo-400/35 text-indigo-200 font-semibold flex items-center gap-1.5 cursor-pointer"
              >
                <Dices className="w-3.5 h-3.5" /> Dadi &amp; Moneta
              </button>

              <button
                type="button"
                onClick={() => setLookupOpen(true)}
                className="px-2.5 py-1.5 mobile-tablet:py-2 rounded-xl bg-purple-500/15 hover:bg-purple-500/25 border border-purple-400/35 text-purple-200 font-semibold flex items-center gap-1.5 cursor-pointer"
              >
                <BookOpen className="w-3.5 h-3.5" /> Carte &amp; Ruling
              </button>

              <button
                type="button"
                onClick={() => applyGameplayState((p) => ({ ...p, tabletopRotate: !p.tabletopRotate }), false)}
                title="Ruota di 180° la fila superiore per giocare su tablet/telefono al centro del tavolo"
                className={`px-2.5 py-1.5 mobile-tablet:py-2 rounded-xl border font-semibold flex items-center gap-1 cursor-pointer transition ${
                  state.tabletopRotate
                    ? 'bg-emerald-500/20 border-emerald-400/45 text-emerald-200'
                    : 'bg-slate-900 border-slate-700 text-slate-300 hover:text-white'
                }`}
              >
                <FlipVertical2 className="w-3.5 h-3.5" /> 180°
              </button>

              <button
                type="button"
                onClick={() => {
                  setFullscreen((f) => {
                    if (f) setFullscreenControlsOpen(false);
                    return !f;
                  });
                }}
                title={fullscreen ? 'Esci da Schermo Intero' : 'Modalità Schermo Intero'}
                className="px-2.5 py-1.5 mobile-tablet:py-2 rounded-xl bg-slate-900 hover:bg-slate-800 border border-slate-700 text-slate-300 hover:text-white flex items-center gap-1 cursor-pointer"
              >
                {fullscreen ? <Minimize2 className="w-3.5 h-3.5" /> : <Maximize2 className="w-3.5 h-3.5" />}
                <span className="hidden sm:inline">{fullscreen ? 'Esci' : 'Full'}</span>
              </button>

              <button
                type="button"
                onClick={() => {
                  setSaveMatchDurationSec(timerSecondsRef.current);
                  setSaveMatchOpen(true);
                }}
                className="px-2.5 py-1.5 mobile-tablet:py-2 rounded-xl bg-amber-500/20 hover:bg-amber-500/30 border border-amber-400/40 text-amber-200 font-semibold flex items-center gap-1.5 cursor-pointer"
              >
                <Trophy className="w-3.5 h-3.5" /> Salva Partita
              </button>

              <button
                type="button"
                onClick={() => setConfirmResetOpen(true)}
                title="Azzera vite e inizia nuova partita"
                aria-label="Azzera vite e inizia nuova partita"
                className="p-1.5 mobile-tablet:p-2 rounded-xl bg-slate-900 hover:bg-rose-500/20 border border-slate-700 hover:border-rose-500/40 text-slate-400 hover:text-rose-200 cursor-pointer"
              >
                <RotateCcw className="w-4 h-4" />
              </button>

              {fullscreen && isMobileOrTablet && (
                <button
                  type="button"
                  onClick={() => setFullscreenControlsOpen(false)}
                  className="px-2.5 py-2 rounded-xl bg-slate-800 text-slate-200 font-semibold flex items-center gap-1 cursor-pointer"
                >
                  <ChevronUp className="w-3.5 h-3.5" /> Riduci
                </button>
              )}
            </div>
          </div>
          )}

          {/* Expandable Global Floating Mana Pool Bar */}
          {manaBarOpen && (() => {
            const mp = state.manaPool || createEmptyManaPool();
            const MANA_DEFS: Array<{ key: keyof CompanionManaPool; label: string; cls: string }> = [
              { key: 'W', label: 'W', cls: 'border-amber-200/40 bg-amber-100/10 text-amber-100' },
              { key: 'U', label: 'U', cls: 'border-sky-400/40 bg-sky-500/15 text-sky-200' },
              { key: 'B', label: 'B', cls: 'border-purple-400/40 bg-purple-900/35 text-purple-200' },
              { key: 'R', label: 'R', cls: 'border-rose-400/40 bg-rose-500/15 text-rose-200' },
              { key: 'G', label: 'G', cls: 'border-emerald-400/40 bg-emerald-500/15 text-emerald-200' },
              { key: 'C', label: 'C', cls: 'border-slate-500/40 bg-slate-700/30 text-slate-200' },
            ];
            return (
              <div className="vault-panel rounded-2xl p-2.5 flex flex-wrap items-center justify-between gap-2 text-xs">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="text-[11px] font-semibold text-fuchsia-200 mr-1">Mana Pool:</span>
                  {MANA_DEFS.map(({ key, label, cls }) => (
                    <div key={key} className={`inline-flex items-center gap-1 px-2 py-1 rounded-lg border ${cls}`}>
                      <span className="font-mono font-bold text-[11px]">{label}</span>
                      <button
                        type="button"
                        aria-label={`Riduci mana ${label}`}
                        onClick={() =>
                          applyGameplayState((prev) => {
                            const cur = prev.manaPool || createEmptyManaPool();
                            if (cur[key] <= 0) return prev;
                            return { ...prev, manaPool: { ...cur, [key]: Math.max(0, cur[key] - 1) } };
                          })
                        }
                        className="w-5 h-5 rounded bg-black/30 hover:bg-black/50 font-bold cursor-pointer"
                      >
                        -
                      </button>
                      <span className="w-5 text-center font-mono font-bold">{mp[key]}</span>
                      <button
                        type="button"
                        aria-label={`Aumenta mana ${label}`}
                        onClick={() =>
                          applyGameplayState((prev) => {
                            const cur = prev.manaPool || createEmptyManaPool();
                            return { ...prev, manaPool: { ...cur, [key]: Math.min(999, cur[key] + 1) } };
                          })
                        }
                        className="w-5 h-5 rounded bg-black/30 hover:bg-black/50 font-bold cursor-pointer"
                      >
                        +
                      </button>
                    </div>
                  ))}
                </div>
                <button
                  type="button"
                  onClick={() => applyGameplayState((prev) => ({ ...prev, manaPool: createEmptyManaPool() }))}
                  className="px-2.5 py-1 rounded-lg bg-slate-900 hover:bg-slate-800 border border-slate-700 text-slate-300 text-[11px] cursor-pointer"
                >
                  Svuota Mana
                </button>
              </div>
            );
          })()}

          {/* Player Tabletop Grid */}
          <div className={`grid ${gridColsClass} gap-4 flex-1`}>
            {state.players.map((p, idx) => {
              const elim = isPlayerEliminated(p, preset);
              const isActiveTurn = idx === state.activePlayerIdx;
              const isMonarch = state.monarchId === p.id;
              const isInitiative = state.initiativeId === p.id;
              const rotated = state.tabletopRotate && !isSingleColumnPortraitStack && idx < topRowCount;
              const delta = recentDeltas[p.id];
              const opponents = state.players.filter((o) => o.id !== p.id);
              const totalCmdTaken = Object.values(p.commanderDamage || {}).reduce((s, v) => s + v, 0);
              const maxCmdTaken = Math.max(0, ...Object.values(p.commanderDamage || {}));
              const totalTokens = Object.values(p.tokens).reduce((s, v) => s + v, 0);
              const spanClass =
                state.players.length === 3 && idx === 0
                  ? 'md:col-span-2 max-md:landscape:col-span-2'
                  : state.players.length === 5
                  ? idx < topRowCount
                    ? 'md:col-span-3 max-md:landscape:col-span-3'
                    : 'md:col-span-2 max-md:landscape:col-span-2'
                  : '';

              return (
                <div
                  key={p.id}
                  style={{
                    borderColor: isActiveTurn ? p.color : undefined,
                  }}
                  className={`relative rounded-2xl overflow-hidden border transition-all flex flex-col justify-between min-h-[275px] phone:min-h-[210px] ${
                    fullscreen ? 'mobile-tablet:min-h-0' : ''
                  } ${spanClass} select-none ${
                    rotated ? 'rotate-180' : ''
                  } ${
                    elim.eliminated
                      ? 'border-rose-500/50 bg-rose-950/20 opacity-80'
                      : isActiveTurn
                      ? 'ring-2 ring-white/15 bg-slate-900/95 shadow-2xl'
                      : 'border-slate-800 bg-slate-900/85'
                  }`}
                >
                  {/* Optional Commander Art Backdrop */}
                  {(() => {
                    const safeBackdrop = sanitizeScryfallImageUrl(p.commanderImage);
                    if (!safeBackdrop) return null;
                    return (
                      <div
                        className="absolute inset-0 bg-cover bg-center opacity-20 pointer-events-none"
                        style={{
                          backgroundImage: `url("${safeBackdrop.replace(/\\/g, '%5C').replace(/"/g, '%22')}")`,
                        }}
                      />
                    );
                  })()}
                  <div
                    className="absolute inset-0 pointer-events-none"
                    style={{
                      background: `linear-gradient(180deg, ${p.color}22 0%, rgba(10,12,20,0.82) 55%, rgba(10,12,20,0.96) 100%)`,
                    }}
                  />

                  {/* Top Accent Strip */}
                  <div className="relative z-10 h-1.5 w-full" style={{ backgroundColor: p.color }} />

                  {/* Card Header */}
                  <div className="relative z-10 px-4 pt-3 pb-1 flex items-center justify-between gap-2">
                    <div className="min-w-0 flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => applyGameplayState((prev) => ({ ...prev, activePlayerIdx: idx }))}
                        title="Imposta come giocatore attivo"
                        aria-label={`Imposta ${p.name} come giocatore attivo`}
                        className={`w-2.5 h-2.5 av-hit-expand rounded-full shrink-0 cursor-pointer transition ${
                          isActiveTurn ? 'scale-125 ring-4 ring-white/20' : 'opacity-45 hover:opacity-100'
                        }`}
                        style={{ backgroundColor: p.color }}
                      />
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <span className="font-display text-base font-bold text-white truncate">
                            {p.name}
                          </span>
                          {isActiveTurn && !elim.eliminated && (
                            <span className="px-1.5 py-0.5 rounded bg-indigo-500/25 border border-indigo-400/40 text-indigo-200 text-[9px] font-bold uppercase">
                              Turno
                            </span>
                          )}
                          {isMonarch && (
                            <span className="px-1.5 py-0.5 rounded bg-amber-500/25 border border-amber-400/40 text-amber-200 text-[9px] font-bold">
                              👑 Monarca
                            </span>
                          )}
                          {isInitiative && (
                            <span className="px-1.5 py-0.5 rounded bg-emerald-500/25 border border-emerald-400/40 text-emerald-200 text-[9px] font-bold">
                              🗺️ Iniziativa
                            </span>
                          )}
                          {p.ascend && (
                            <span className="px-1.5 py-0.5 rounded bg-yellow-500/20 border border-yellow-400/40 text-yellow-200 text-[9px] font-bold">
                              🏛️ Ascend
                            </span>
                          )}
                          {(p.ringLevel || 0) > 0 && (
                            <span className="px-1.5 py-0.5 rounded bg-amber-500/20 border border-amber-400/40 text-amber-200 text-[9px] font-bold">
                              💍 Anello {p.ringLevel}/4
                            </span>
                          )}
                          {(p.rad || 0) > 0 && (
                            <span className="px-1.5 py-0.5 rounded bg-lime-500/20 border border-lime-400/40 text-lime-200 text-[9px] font-bold">
                              ☢️ {p.rad} Rad
                            </span>
                          )}
                          {(p.speed || 0) > 0 && (
                            <span className="px-1.5 py-0.5 rounded bg-orange-500/20 border border-orange-400/40 text-orange-200 text-[9px] font-bold">
                              🏁 Speed {p.speed === 4 ? 'MAX' : p.speed}
                            </span>
                          )}
                          {(p.station || 0) > 0 && (
                            <span className="px-1.5 py-0.5 rounded bg-cyan-500/20 border border-cyan-400/40 text-cyan-200 text-[9px] font-bold">
                              🛸 Station {p.station}
                            </span>
                          )}
                          {p.dungeonRoom && (
                            <span className="px-1.5 py-0.5 rounded bg-teal-500/20 border border-teal-400/40 text-teal-200 text-[9px] font-bold truncate max-w-[140px]" title={p.dungeonRoom}>
                              🏰 {p.dungeonRoom.replace(/^[^:]+:\s*/, '')}
                            </span>
                          )}
                          {elim.eliminated && (
                            <span className="px-2 py-0.5 rounded-full bg-rose-600/80 text-white text-[10px] font-bold uppercase">
                              ☠️ Eliminato ({elim.reason})
                            </span>
                          )}
                        </div>
                        {p.deckName && (
                          <div className="text-[11px] text-slate-300/80 truncate flex items-center gap-1">
                            <Layers className="w-3 h-3 text-indigo-300 shrink-0" />
                            <span className="truncate">{p.deckName}</span>
                          </div>
                        )}
                      </div>
                    </div>

                    <button
                      type="button"
                      onClick={() => setOpenSettingsId((cur) => (cur === p.id ? null : p.id))}
                      title="Amico, nome giocatore, colore e collegamento mazzo"
                      aria-label={`Impostazioni ${p.name}`}
                      className={`p-1.5 mobile-tablet:p-2.5 rounded-xl border transition cursor-pointer shrink-0 ${
                        openSettingsId === p.id
                          ? 'bg-indigo-600 border-indigo-400 text-white'
                          : 'bg-black/35 border-slate-700/80 text-slate-300 hover:text-white'
                      }`}
                    >
                      <Settings2 className="w-4 h-4" />
                    </button>
                  </div>

                  {/* Expandable Player Settings (Friend Picker, Name, Deck Link, Accent Color) */}
                  {openSettingsId === p.id && (() => {
                    const linkedFriend = p.friendUid
                      ? acceptedFriends.find((f) => f.uid === p.friendUid) || null
                      : null;
                    const linkedFriendDecks = linkedFriend?.sharedDecks || [];
                    const deckKnownInOptions =
                      !p.deckId ||
                      decks.some((d) => d.id === p.deckId) ||
                      linkedFriendDecks.some((d) => `friend:${linkedFriend?.uid}:${d.id}` === p.deckId);
                    return (
                    <div className="relative z-10 mx-4 my-1.5 p-3 rounded-xl bg-slate-950/90 border border-slate-700 space-y-2.5 text-xs">
                      <div>
                        <div className="flex items-center justify-between gap-2 mb-1">
                          <label
                            htmlFor={`friend-select-${p.id}`}
                            className="flex items-center gap-1 text-[10px] text-sky-300 font-semibold"
                          >
                            <Users className="w-3 h-3" aria-hidden="true" />
                            Scegli Amico dal Playgroup ({acceptedFriends.length})
                          </label>
                          {!isDemo && user && (
                            <Link
                              to="/friends"
                              className="text-[10px] text-indigo-300 hover:text-indigo-200 hover:underline font-semibold"
                            >
                              {acceptedFriends.length > 0 ? 'Gestisci →' : 'Aggiungi amici →'}
                            </Link>
                          )}
                        </div>
                        {acceptedFriends.length > 0 || Boolean(p.friendUid) ? (
                          <select
                            id={`friend-select-${p.id}`}
                            aria-label={`Seleziona amico per ${p.name}`}
                            value={p.friendUid || ''}
                            onChange={(e) => linkFriendToPlayer(p.id, e.target.value)}
                            className="w-full px-2.5 py-1.5 rounded-lg bg-slate-900 border border-sky-500/40 text-white"
                          >
                            <option value="">— Giocatore personalizzato —</option>
                            {p.friendUid && !acceptedFriends.some((f) => f.uid === p.friendUid) && (
                              <option value={p.friendUid}>
                                {p.name} (amico non più in lista)
                              </option>
                            )}
                            {acceptedFriends.map((f) => (
                              <option key={f.uid} value={f.uid}>
                                {f.name}
                                {f.sharedDecks.length > 0 ? ` (${f.sharedDecks.length} mazzi)` : ''}
                              </option>
                            ))}
                          </select>
                        ) : (
                          <div className="px-2.5 py-2 rounded-lg bg-slate-900/80 border border-slate-800 text-[11px] text-slate-400 flex flex-wrap items-center justify-between gap-2">
                            <span>
                              {isDemo || !user
                                ? 'Accedi con un account Firebase per selezionare amici dal tuo playgroup.'
                                : !emailVerified
                                ? 'Verifica la tua email per abilitare la Lista Amici.'
                                : 'Nessun amico ancora in lista: aggiungine uno per caricare nome e mazzi qui.'}
                            </span>
                            {!isDemo && user && (
                              <Link
                                to="/friends"
                                className="px-2.5 py-1 rounded-md bg-indigo-600/25 hover:bg-indigo-600/40 border border-indigo-400/40 text-indigo-200 text-[10px] font-semibold shrink-0"
                              >
                                Apri Amici
                              </Link>
                            )}
                          </div>
                        )}
                      </div>
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                        <div>
                          <label htmlFor={`player-name-${p.id}`} className="block text-[10px] text-slate-400 mb-1">
                            Nome Giocatore
                          </label>
                          <input
                            id={`player-name-${p.id}`}
                            aria-label={`Nome giocatore ${idx + 1}`}
                            type="text"
                            maxLength={60}
                            value={p.name}
                            onChange={(e) =>
                              updatePlayer(
                                p.id,
                                (cur) => ({
                                  ...cur,
                                  name: e.target.value,
                                  friendUid: undefined,
                                  ...(cur.deckId?.startsWith('friend:')
                                    ? { deckId: undefined, deckName: undefined, commanderImage: undefined }
                                    : {}),
                                }),
                                false
                              )
                            }
                            className="w-full px-2.5 py-1.5 rounded-lg bg-slate-900 border border-slate-700 text-white"
                          />
                        </div>
                        <div>
                          <label htmlFor={`player-deck-${p.id}`} className="block text-[10px] text-slate-400 mb-1">
                            {linkedFriend && linkedFriendDecks.length > 0
                              ? `Mazzo di ${linkedFriend.name} o Vault`
                              : `Collega Mazzo dal Vault (${decks.length})`}
                          </label>
                          <select
                            id={`player-deck-${p.id}`}
                            aria-label={`Collega mazzo per ${p.name}`}
                            value={p.deckId || ''}
                            onChange={(e) => linkDeckToPlayer(p.id, e.target.value)}
                            className="w-full px-2.5 py-1.5 rounded-lg bg-slate-900 border border-slate-700 text-white"
                          >
                            <option value="">— Nessun mazzo collegato —</option>
                            {p.deckId && !deckKnownInOptions && (
                              <option value={p.deckId}>
                                {p.deckName || 'Mazzo collegato'}
                              </option>
                            )}
                            {linkedFriend && linkedFriendDecks.length > 0 && (
                              <optgroup label={`Mazzi condivisi di ${linkedFriend.name}`}>
                                {linkedFriendDecks.map((fd) => (
                                  <option key={`friend:${linkedFriend.uid}:${fd.id}`} value={`friend:${linkedFriend.uid}:${fd.id}`}>
                                    {fd.name} ({fd.format})
                                  </option>
                                ))}
                              </optgroup>
                            )}
                            <optgroup label="I tuoi Mazzi del Vault">
                              {decks.map((d) => (
                                <option key={d.id} value={d.id}>
                                  {d.name} ({d.format})
                                </option>
                              ))}
                            </optgroup>
                          </select>
                        </div>
                      </div>
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="text-[10px] text-slate-400">Colore:</span>
                          {PLAYER_ACCENTS.map((hex) => (
                            <button
                              key={hex}
                              type="button"
                              aria-label={`Colore ${hex}`}
                              onClick={() => updatePlayer(p.id, (cur) => ({ ...cur, color: hex }))}
                              className={`w-5 h-5 mobile-tablet:w-7 mobile-tablet:h-7 rounded-full cursor-pointer transition ${
                                p.color === hex ? 'ring-2 ring-white scale-110' : 'opacity-70 hover:opacity-100'
                              }`}
                              style={{ backgroundColor: hex }}
                            />
                          ))}
                        </div>
                        <button
                          type="button"
                          onClick={() => setOpenSettingsId(null)}
                          className="px-2.5 py-1 mobile-tablet:px-3.5 mobile-tablet:py-2 rounded-lg bg-indigo-600 text-white text-[11px] font-semibold cursor-pointer"
                        >
                          Fatto
                        </button>
                      </div>
                    </div>
                    );
                  })()}

                  {/* Center Life Total + Big Tactile Controls */}
                  <div className="relative z-10 px-4 max-lg:px-3 py-3 flex items-center justify-between gap-2 sm:gap-4 max-lg:md:gap-2">
                    <div
                      className={`flex gap-1.5 ${
                        state.players.length >= 5
                          ? 'flex-col'
                          : 'flex-col sm:flex-row max-lg:md:flex-col'
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() => adjustLife(p.id, -5)}
                        aria-label={`Togli 5 vite a ${p.name}`}
                        className="w-12 h-11 sm:w-13 sm:h-14 max-lg:md:w-12 max-lg:md:h-11 rounded-xl bg-rose-500/15 hover:bg-rose-500/30 active:scale-95 border border-rose-500/35 text-rose-200 font-mono font-bold text-sm transition cursor-pointer touch-manipulation"
                      >
                        -5
                      </button>
                      <button
                        type="button"
                        onClick={() => adjustLife(p.id, -1)}
                        aria-label={`Togli 1 vita a ${p.name}`}
                        className="w-12 h-12 sm:w-14 sm:h-14 max-lg:md:w-12 max-lg:md:h-12 rounded-xl bg-slate-800/90 hover:bg-rose-500/25 active:scale-95 border border-slate-700 hover:border-rose-400/40 text-white font-mono font-black text-xl flex items-center justify-center transition cursor-pointer touch-manipulation"
                      >
                        <Minus className="w-5 h-5" />
                      </button>
                    </div>

                    <div className="text-center relative px-2 min-w-0">
                      {delta !== undefined && delta !== 0 && (
                        <span
                          className={`absolute -top-5 left-1/2 -translate-x-1/2 px-2 py-0.5 rounded-full text-xs font-mono font-bold shadow ${
                            delta > 0
                              ? 'bg-emerald-500/25 text-emerald-200 border border-emerald-400/40'
                              : 'bg-rose-500/25 text-rose-200 border border-rose-400/40'
                          }`}
                        >
                          {delta > 0 ? `+${delta}` : delta}
                        </span>
                      )}
                      <div
                        className={`font-display ${
                          state.players.length >= 5
                            ? 'text-5xl xl:text-6xl'
                            : 'text-6xl sm:text-7xl max-lg:md:text-6xl'
                        } font-black tracking-tight leading-none ${
                          p.life <= 0
                            ? 'text-rose-400'
                            : p.life <= 5
                            ? 'text-amber-300'
                            : 'text-white'
                        }`}
                      >
                        {p.life}
                      </div>
                    </div>

                    <div
                      className={`flex gap-1.5 ${
                        state.players.length >= 5
                          ? 'flex-col'
                          : 'flex-col sm:flex-row max-lg:md:flex-col'
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() => adjustLife(p.id, 1)}
                        aria-label={`Aggiungi 1 vita a ${p.name}`}
                        className="w-12 h-12 sm:w-14 sm:h-14 max-lg:md:w-12 max-lg:md:h-12 rounded-xl bg-slate-800/90 hover:bg-emerald-500/25 active:scale-95 border border-slate-700 hover:border-emerald-400/40 text-white font-mono font-black text-xl flex items-center justify-center transition cursor-pointer touch-manipulation"
                      >
                        <Plus className="w-5 h-5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => adjustLife(p.id, 5)}
                        aria-label={`Aggiungi 5 vite a ${p.name}`}
                        className="w-12 h-11 sm:w-13 sm:h-14 max-lg:md:w-12 max-lg:md:h-11 rounded-xl bg-emerald-500/15 hover:bg-emerald-500/30 active:scale-95 border border-emerald-500/35 text-emerald-200 font-mono font-bold text-sm transition cursor-pointer touch-manipulation"
                      >
                        +5
                      </button>
                    </div>
                  </div>

                  {/* Expandable Commander Damage Matrix */}
                  {preset.hasCommanderDamage && openCmdPanelId === p.id && (() => {
                    const hasAnyExtended =
                      showExtendedCmdSources ||
                      (p.commanderDamage[p.id] || 0) > 0 ||
                      (p.commanderDamage[`${p.id}_b`] || 0) > 0 ||
                      opponents.some((o) => (p.commanderDamage[`${o.id}_b`] || 0) > 0);
                    const cmdSources: Array<{ key: string; label: string; color: string }> = [
                      ...opponents.map((opp) => ({ key: opp.id, label: opp.name, color: opp.color })),
                      ...(hasAnyExtended
                        ? [
                            ...opponents.map((opp) => ({
                              key: `${opp.id}_b`,
                              label: `${opp.name} (Partner B)`,
                              color: opp.color,
                            })),
                            { key: p.id, label: `${p.name} (Proprio Cmd)`, color: p.color },
                            { key: `${p.id}_b`, label: `${p.name} (Proprio Partner B)`, color: p.color },
                          ]
                        : []),
                    ];
                    return (
                    <div className="relative z-10 mx-3 mb-2 p-2.5 rounded-xl bg-slate-950/95 border border-indigo-500/35 space-y-2 text-xs">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="font-bold text-indigo-200 text-[11px] flex items-center gap-1">
                          <Swords className="w-3.5 h-3.5" /> Danni da Comandante subiti (letale: {preset.cmdDamageLethal})
                        </span>
                        <div className="flex items-center gap-2.5">
                          <button
                            type="button"
                            onClick={() => setShowExtendedCmdSources((v) => !v)}
                            className={`px-1.5 py-0.5 rounded border text-[10px] font-semibold cursor-pointer ${
                              hasAnyExtended
                                ? 'bg-indigo-500/20 border-indigo-400/40 text-indigo-200'
                                : 'bg-slate-900 border-slate-700 text-slate-400 hover:text-slate-200'
                            }`}
                            title="Mostra danni da Partner B e dal proprio Comandante (es. se rubato — CR 903.10a)"
                          >
                            {hasAnyExtended ? 'Nascondi Partner/Self' : '+ Partner / Self'}
                          </button>
                          <label className="inline-flex items-center gap-1 text-[10px] text-slate-300 cursor-pointer">
                            <input
                              type="checkbox"
                              checked={state.cmdDamageReducesLife}
                              onChange={(e) =>
                                applyGameplayState(
                                  (prev) => ({
                                    ...prev,
                                    cmdDamageReducesLife: e.target.checked,
                                  }),
                                  false
                                )
                              }
                              className="accent-indigo-500 mobile-tablet:w-4 mobile-tablet:h-4"
                            />
                            Scala vita
                          </label>
                        </div>
                      </div>
                      <div className="grid grid-cols-1 sm:grid-cols-2 max-lg:md:grid-cols-1 gap-1.5">
                        {cmdSources.map((src) => {
                          const dmg = p.commanderDamage[src.key] || 0;
                          const lethal = dmg >= preset.cmdDamageLethal;
                          const warnThreshold = Math.max(10, preset.cmdDamageLethal - 6);
                          return (
                            <div
                              key={src.key}
                              className={`px-2 py-1.5 rounded-lg border flex items-center justify-between gap-1.5 ${
                                lethal
                                  ? 'bg-rose-500/20 border-rose-500/50 text-rose-100'
                                  : 'bg-slate-900 border-slate-800 text-slate-200'
                              }`}
                            >
                              <span className="truncate text-[11px] font-medium flex items-center gap-1.5 min-w-0">
                                <span
                                  className="w-2 h-2 rounded-full shrink-0"
                                  style={{ backgroundColor: src.color }}
                                />
                                <span className="truncate">{src.label}</span>
                              </span>
                              <div className="flex items-center gap-1 shrink-0">
                                <button
                                  type="button"
                                  aria-label={`Riduci di 5 danni comandante da ${src.label}`}
                                  onClick={() => adjustCommanderDamage(p.id, src.key, -5)}
                                  className="px-1.5 h-6 av-stepper-btn rounded bg-slate-800/80 hover:bg-slate-700 text-[10px] font-mono font-bold text-slate-300 cursor-pointer"
                                >
                                  -5
                                </button>
                                <button
                                  type="button"
                                  aria-label={`Riduci danni comandante da ${src.label}`}
                                  onClick={() => adjustCommanderDamage(p.id, src.key, -1)}
                                  className="w-6 h-6 av-stepper-btn rounded bg-slate-800 hover:bg-slate-700 font-bold cursor-pointer"
                                >
                                  -
                                </button>
                                <span
                                  className={`w-7 text-center font-mono font-bold ${
                                    lethal ? 'text-rose-300' : dmg >= warnThreshold ? 'text-amber-300' : 'text-white'
                                  }`}
                                >
                                  {dmg}
                                </span>
                                <button
                                  type="button"
                                  aria-label={`Aumenta danni comandante da ${src.label}`}
                                  onClick={() => adjustCommanderDamage(p.id, src.key, 1)}
                                  className="w-6 h-6 av-stepper-btn rounded bg-slate-800 hover:bg-rose-500/40 font-bold cursor-pointer"
                                >
                                  +
                                </button>
                                <button
                                  type="button"
                                  aria-label={`Aumenta di 5 danni comandante da ${src.label}`}
                                  onClick={() => adjustCommanderDamage(p.id, src.key, 5)}
                                  className="px-1.5 h-6 av-stepper-btn rounded bg-rose-500/15 hover:bg-rose-500/35 text-[10px] font-mono font-bold text-rose-200 cursor-pointer"
                                >
                                  +5
                                </button>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                    );
                  })()}

                  {/* Expandable Quick Tokens Strip */}
                  {openTokensId === p.id && (
                    <div className="relative z-10 mx-3 mb-2 p-2.5 rounded-xl bg-slate-950/95 border border-amber-500/35 space-y-1.5 text-xs">
                      <div className="text-[10px] font-bold uppercase tracking-wider text-amber-300">
                        🪙 Pedine Rapide
                      </div>
                      <div className="grid grid-cols-2 sm:grid-cols-5 max-lg:sm:grid-cols-3 gap-1.5">
                        {(
                          [
                            ['treasure', '🪙 Tesori'],
                            ['clue', '🔎 Indizi'],
                            ['food', '🍎 Cibo'],
                            ['blood', '🩸 Sangue'],
                            ['map', '🗺️ Map'],
                            ['junk', '⚙️ Junk'],
                            ['powerstone', '💎 Powerstone'],
                            ['lander', '🚀 Lander'],
                            ['heartwood', '🌿 Heartwood'],
                            ['creature', '⚔️ 1/1'],
                          ] as const
                        ).map(([tk, label]) => (
                          <div
                            key={tk}
                            className="p-1.5 rounded-lg bg-slate-900 border border-slate-800 flex flex-col items-center gap-1"
                          >
                            <span className="text-[10px] text-slate-300 whitespace-nowrap">{label}</span>
                            <div className="flex items-center gap-1">
                              <button
                                type="button"
                                aria-label={`Riduci pedina ${label} di ${p.name}`}
                                onClick={() =>
                                  updatePlayer(p.id, (cur) => ({
                                    ...cur,
                                    tokens: { ...cur.tokens, [tk]: Math.max(0, cur.tokens[tk] - 1) },
                                  }))
                                }
                                className="w-5 h-5 av-stepper-btn rounded bg-slate-800 hover:bg-slate-700 font-bold cursor-pointer"
                              >
                                -
                              </button>
                              <span className="w-5 text-center font-mono font-bold text-white">
                                {p.tokens[tk]}
                              </span>
                              <button
                                type="button"
                                aria-label={`Aumenta pedina ${label} di ${p.name}`}
                                onClick={() =>
                                  updatePlayer(p.id, (cur) => ({
                                    ...cur,
                                    tokens: { ...cur.tokens, [tk]: Math.min(999, cur.tokens[tk] + 1) },
                                  }))
                                }
                                className="w-5 h-5 av-stepper-btn rounded bg-slate-800 hover:bg-amber-600/40 font-bold cursor-pointer"
                              >
                                +
                              </button>
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  {/* Expandable Extra Counters (Energy, Experience, Rad, Ring, Speed, Station, Partner B Tax, Dungeon, Monarch, Initiative, Ascend) */}
                  {openExtrasId === p.id && (
                    <div className="relative z-10 mx-3 mb-2 p-2.5 rounded-xl bg-slate-950/95 border border-purple-500/35 space-y-2 text-xs">
                      <div className="grid grid-cols-2 sm:grid-cols-3 gap-1.5">
                        {(
                          [
                            ['energy', '⚡ Energia', p.energy, 1, 999],
                            ['experience', '✨ Esp.', p.experience, 1, 999],
                            ['rad', '☢️ Rad', p.rad || 0, 1, 999],
                            ['ringLevel', '💍 Anello', p.ringLevel || 0, 1, 4],
                            ['speed', '🏁 Speed', p.speed || 0, 1, 4],
                            ['station', '🛸 Station', p.station || 0, 1, 999],
                            ...(preset.isCommander
                              ? ([
                                  [
                                    'commanderTaxB',
                                    preset.key === 'oathbreaker' ? '📜 Tax Sig.' : '👑 Tax B',
                                    p.commanderTaxB || 0,
                                    2,
                                    99,
                                  ],
                                ] as const)
                              : []),
                          ] as const
                        ).map(([field, label, val, step, maxVal]) => (
                          <div
                            key={field}
                            className="p-1.5 rounded-lg bg-slate-900 border border-slate-800 flex flex-col items-center gap-1"
                          >
                            <span className="text-[10px] text-slate-300">{label}</span>
                            <div className="flex items-center gap-1">
                              <button
                                type="button"
                                aria-label={`Riduci ${label}`}
                                onClick={() =>
                                  updatePlayer(p.id, (cur) => ({
                                    ...cur,
                                    [field]: Math.max(0, (Number(cur[field]) || 0) - step),
                                  }))
                                }
                                className="w-5 h-5 av-stepper-btn rounded bg-slate-800 hover:bg-slate-700 font-bold cursor-pointer"
                              >
                                -
                              </button>
                              <span className="w-7 text-center font-mono font-bold text-white">
                                {field === 'commanderTaxB' ? `+${val}` : field === 'speed' && val === 4 ? 'MAX' : val}
                              </span>
                              <button
                                type="button"
                                aria-label={`Aumenta ${label}`}
                                onClick={() =>
                                  updatePlayer(p.id, (cur) => ({
                                    ...cur,
                                    [field]: Math.min(maxVal, (Number(cur[field]) || 0) + step),
                                  }))
                                }
                                className="w-5 h-5 av-stepper-btn rounded bg-slate-800 hover:bg-purple-600/40 font-bold cursor-pointer"
                              >
                                +
                              </button>
                            </div>
                          </div>
                        ))}
                      </div>

                      {/* Dungeon / Undercity Room Selector */}
                      <div className="flex items-center gap-2">
                        <label htmlFor={`dungeon-${p.id}`} className="text-[10px] text-slate-400 shrink-0">
                          🏰 Dungeon:
                        </label>
                        <select
                          id={`dungeon-${p.id}`}
                          value={p.dungeonRoom || ''}
                          onChange={(e) =>
                            updatePlayer(p.id, (cur) => ({ ...cur, dungeonRoom: e.target.value }))
                          }
                          className="flex-1 min-w-0 px-2 py-1 rounded-lg bg-slate-900 border border-slate-800 text-[11px] text-slate-200"
                        >
                          <option value="">— Nessuno —</option>
                          {DUNGEON_TRACKS.filter(Boolean).map((room) => (
                            <option key={room} value={room}>
                              {room}
                            </option>
                          ))}
                        </select>
                      </div>

                      <div className="flex flex-wrap gap-1.5">
                        <button
                          type="button"
                          onClick={() =>
                            applyGameplayState((prev) => ({
                              ...prev,
                              monarchId: prev.monarchId === p.id ? null : p.id,
                            }))
                          }
                          className={`flex-1 py-1.5 mobile-tablet:py-2 px-2 rounded-lg border text-[11px] font-semibold flex items-center justify-center gap-1 cursor-pointer ${
                            isMonarch
                              ? 'bg-amber-500/25 border-amber-400/50 text-amber-200'
                              : 'bg-slate-900 border-slate-800 text-slate-300 hover:text-white'
                          }`}
                        >
                          <Crown className="w-3.5 h-3.5" /> Monarca
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            applyGameplayState((prev) => ({
                              ...prev,
                              initiativeId: prev.initiativeId === p.id ? null : p.id,
                            }))
                          }
                          className={`flex-1 py-1.5 mobile-tablet:py-2 px-2 rounded-lg border text-[11px] font-semibold flex items-center justify-center gap-1 cursor-pointer ${
                            isInitiative
                              ? 'bg-emerald-500/25 border-emerald-400/50 text-emerald-200'
                              : 'bg-slate-900 border-slate-800 text-slate-300 hover:text-white'
                          }`}
                        >
                          <Compass className="w-3.5 h-3.5" /> Iniziativa
                        </button>
                        <button
                          type="button"
                          onClick={() => updatePlayer(p.id, (cur) => ({ ...cur, ascend: !cur.ascend }))}
                          className={`flex-1 py-1.5 mobile-tablet:py-2 px-2 rounded-lg border text-[11px] font-semibold flex items-center justify-center gap-1 cursor-pointer ${
                            p.ascend
                              ? 'bg-yellow-500/25 border-yellow-400/50 text-yellow-200'
                              : 'bg-slate-900 border-slate-800 text-slate-300 hover:text-white'
                          }`}
                        >
                          <Landmark className="w-3.5 h-3.5" /> Ascend
                        </button>
                      </div>
                    </div>
                  )}

                  {/* Bottom Quick Counter Bar */}
                  <div className="relative z-10 px-3 pb-3 pt-1 flex flex-wrap items-center gap-1.5 text-[11px]">
                    {/* Commander Damage Toggle (only in formats with lethal Commander Damage: Commander 21, PDH 16) */}
                    {preset.hasCommanderDamage && (
                      <button
                        type="button"
                        onClick={() => setOpenCmdPanelId((cur) => (cur === p.id ? null : p.id))}
                        className={`px-2 py-1 mobile-tablet:px-2.5 mobile-tablet:py-2 rounded-lg border font-semibold inline-flex items-center gap-1 cursor-pointer transition ${
                          openCmdPanelId === p.id || maxCmdTaken >= preset.cmdDamageLethal
                            ? 'bg-rose-500/20 border-rose-400/45 text-rose-200'
                            : totalCmdTaken > 0
                            ? 'bg-indigo-500/20 border-indigo-400/40 text-indigo-200'
                            : 'bg-black/40 border-slate-800 text-slate-300 hover:border-slate-600'
                        }`}
                      >
                        <Swords className="w-3 h-3" /> Cmd {maxCmdTaken > 0 ? `${maxCmdTaken}/${preset.cmdDamageLethal}` : '0'}
                      </button>
                    )}

                    {/* Poison Inline Stepper */}
                    <div
                      className={`inline-flex items-center gap-1 px-2 py-1 rounded-lg border ${
                        p.poison >= preset.poisonLethal
                          ? 'bg-emerald-500/25 border-emerald-400/50 text-emerald-200'
                          : p.poison > 0
                          ? 'bg-emerald-500/15 border-emerald-500/35 text-emerald-300'
                          : 'bg-black/40 border-slate-800 text-slate-300'
                      }`}
                      title={`Segnalini Veleno (letale a ${preset.poisonLethal})`}
                    >
                      <Skull className="w-3 h-3" />
                      <button
                        type="button"
                        aria-label={`Riduci veleno ${p.name}`}
                        onClick={() =>
                          updatePlayer(p.id, (cur) => ({ ...cur, poison: Math.max(0, cur.poison - 1) }))
                        }
                        className="px-1 mobile-tablet:px-2 mobile-tablet:py-1 hover:text-white font-bold cursor-pointer"
                      >
                        -
                      </button>
                      <span className="font-mono font-bold">
                        {p.poison}
                        {preset.poisonLethal !== 10 ? `/${preset.poisonLethal}` : ''}
                      </span>
                      <button
                        type="button"
                        aria-label={`Aumenta veleno ${p.name}`}
                        disabled={p.poison >= 999}
                        onClick={() => updatePlayer(p.id, (cur) => ({ ...cur, poison: Math.min(999, cur.poison + 1) }))}
                        className="px-1 mobile-tablet:px-2 mobile-tablet:py-1 hover:text-white disabled:opacity-40 font-bold cursor-pointer"
                      >
                        +
                      </button>
                    </div>

                    {/* Commander Tax Inline Stepper */}
                    {preset.isCommander && (
                      <div
                        className={`inline-flex items-center gap-1 px-2 py-1 rounded-lg border ${
                          p.commanderTax > 0 || (p.commanderTaxB || 0) > 0
                            ? 'bg-amber-500/15 border-amber-500/35 text-amber-200'
                            : 'bg-black/40 border-slate-800 text-slate-300'
                        }`}
                        title="Tassa del Comandante (+2 per lancio)"
                      >
                        <Crown className="w-3 h-3" />
                        <button
                          type="button"
                          aria-label={`Riduci tassa comandante ${p.name}`}
                          onClick={() =>
                            updatePlayer(p.id, (cur) => ({
                              ...cur,
                              commanderTax: Math.max(0, cur.commanderTax - 2),
                            }))
                          }
                          className="px-1 mobile-tablet:px-2 mobile-tablet:py-1 hover:text-white font-bold cursor-pointer"
                        >
                          -
                        </button>
                        <span className="font-mono font-bold">
                          +{p.commanderTax}
                          {(p.commanderTaxB || 0) > 0 ? `/+${p.commanderTaxB}` : ''}
                        </span>
                        <button
                          type="button"
                          aria-label={`Aumenta tassa comandante ${p.name}`}
                          onClick={() =>
                            updatePlayer(p.id, (cur) => ({
                              ...cur,
                              commanderTax: Math.min(99, cur.commanderTax + 2),
                            }))
                          }
                          className="px-1 mobile-tablet:px-2 mobile-tablet:py-1 hover:text-white font-bold cursor-pointer"
                        >
                          +
                        </button>
                      </div>
                    )}

                    {/* Quick Tokens Toggle */}
                    <button
                      type="button"
                      onClick={() => setOpenTokensId((cur) => (cur === p.id ? null : p.id))}
                      className={`px-2 py-1 mobile-tablet:px-2.5 mobile-tablet:py-2 rounded-lg border font-semibold inline-flex items-center gap-1 cursor-pointer transition ${
                        openTokensId === p.id || totalTokens > 0
                          ? 'bg-amber-500/20 border-amber-400/40 text-amber-200'
                          : 'bg-black/40 border-slate-800 text-slate-300 hover:border-slate-600'
                      }`}
                    >
                      <Coins className="w-3 h-3" /> Pedine{totalTokens > 0 ? ` (${totalTokens})` : ''}
                    </button>

                    {/* Extras Toggle (Energy, Exp, Rad, Ring, Speed, Station, Partner Tax, Dungeon, Monarch, Initiative, Ascend) */}
                    <button
                      type="button"
                      onClick={() => setOpenExtrasId((cur) => (cur === p.id ? null : p.id))}
                      className={`px-2 py-1 mobile-tablet:px-2.5 mobile-tablet:py-2 rounded-lg border font-semibold inline-flex items-center gap-1 cursor-pointer transition ${
                        openExtrasId === p.id ||
                        p.energy > 0 ||
                        p.experience > 0 ||
                        (p.rad || 0) > 0 ||
                        (p.ringLevel || 0) > 0 ||
                        (p.speed || 0) > 0 ||
                        (p.station || 0) > 0 ||
                        Boolean(p.dungeonRoom) ||
                        isMonarch ||
                        isInitiative ||
                        p.ascend
                          ? 'bg-purple-500/20 border-purple-400/40 text-purple-200'
                          : 'bg-black/40 border-slate-800 text-slate-300 hover:border-slate-600'
                      }`}
                    >
                      <Zap className="w-3 h-3" />
                      {p.energy > 0 && <span className="font-mono">{p.energy}E</span>}
                      {p.experience > 0 && (
                        <span className="inline-flex items-center gap-0.5 font-mono">
                          <Sparkles className="w-2.5 h-2.5" />
                          {p.experience}
                        </span>
                      )}
                      {(p.rad || 0) > 0 && (
                        <span className="inline-flex items-center gap-0.5 font-mono">
                          <Radiation className="w-2.5 h-2.5" />
                          {p.rad}
                        </span>
                      )}
                      {(p.speed || 0) > 0 && (
                        <span className="inline-flex items-center gap-0.5 font-mono">
                          <Gauge className="w-2.5 h-2.5" />
                          {p.speed}
                        </span>
                      )}
                      {(p.station || 0) > 0 && (
                        <span className="inline-flex items-center gap-0.5 font-mono">
                          <Orbit className="w-2.5 h-2.5" />
                          {p.station}
                        </span>
                      )}
                      {p.energy === 0 &&
                        p.experience === 0 &&
                        (p.rad || 0) === 0 &&
                        (p.speed || 0) === 0 &&
                        (p.station || 0) === 0 && <span>Stati</span>}
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </>
      ) : (
        /* ============================================================
         * Match History & Per-Deck Winrate Sub-Tab
         * ============================================================ */
        <div className="space-y-5">
          {/* KPI Summary */}
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
            <div className="vault-panel rounded-2xl p-4">
              <div className="text-[11px] text-slate-400">Partite Registrate</div>
              <div className="font-display text-2xl font-bold text-white mt-0.5">
                {historyStats.total}
              </div>
            </div>
            <div className="vault-panel rounded-2xl p-4">
              <div className="text-[11px] text-slate-400">Winrate ({ownerName})</div>
              <div className="font-display text-2xl font-bold text-emerald-300 mt-0.5">
                {historyStats.winrate}%{' '}
                <span className="text-xs font-normal text-slate-400">
                  ({historyStats.myWins}W)
                </span>
              </div>
            </div>
            <div className="vault-panel rounded-2xl p-4">
              <div className="text-[11px] text-slate-400">Mazzo più Vincente</div>
              <div className="font-display text-base font-bold text-amber-300 mt-1 truncate">
                {historyStats.topDeck
                  ? `${historyStats.topDeck.name} (${historyStats.topDeck.wins}W/${historyStats.topDeck.played})`
                  : '—'}
              </div>
            </div>
            <div className="vault-panel rounded-2xl p-4">
              <div className="text-[11px] text-slate-400">Durata Media</div>
              <div className="font-display text-2xl font-bold text-indigo-300 mt-0.5">
                {historyStats.avgDuration > 0 ? `${Math.floor(historyStats.avgDuration / 60)} min` : '—'}
              </div>
            </div>
          </div>

          {/* Per-Deck Winrate Table */}
          {historyStats.deckStats.length > 0 && (
            <section className="vault-panel rounded-2xl p-5 space-y-3">
              <h2 className="font-display text-base font-bold text-white">
                📊 Winrate per Mazzo
              </h2>
              <div
                tabIndex={0}
                role="region"
                aria-label="Winrate per mazzo"
                className="overflow-x-auto av-table-scroll"
              >
                <table className="w-full text-xs text-left">
                  <thead className="border-b border-slate-800 text-slate-400">
                    <tr>
                      <th scope="col" className="py-2 pr-3 whitespace-nowrap">Mazzo</th>
                      <th scope="col" className="py-2 px-3 text-center whitespace-nowrap">Giocate</th>
                      <th scope="col" className="py-2 px-3 text-center whitespace-nowrap">Vittorie</th>
                      <th scope="col" className="py-2 pl-3 text-right whitespace-nowrap">Winrate</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/70">
                    {historyStats.deckStats.map((d) => {
                      const wr = d.played > 0 ? Math.round((d.wins / d.played) * 100) : 0;
                      return (
                        <tr key={d.id} className="hover:bg-white/5">
                          <td className="py-2.5 pr-3 font-semibold text-white">{d.name}</td>
                          <td className="py-2.5 px-3 text-center font-mono text-slate-300">{d.played}</td>
                          <td className="py-2.5 px-3 text-center font-mono text-emerald-300 font-bold">
                            {d.wins}
                          </td>
                          <td className="py-2.5 pl-3 text-right font-mono font-bold text-indigo-300">
                            {wr}%
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </section>
          )}

          {/* Chronological Match Log */}
          <section className="vault-panel rounded-2xl p-5 phone:p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="font-display text-base font-bold text-white">
                🏆 Registro Serate ({matchHistory.length})
              </h2>
              <button
                type="button"
                onClick={() => {
                  setSectionTab('table');
                  setSaveMatchDurationSec(timerSecondsRef.current);
                  setSaveMatchOpen(true);
                }}
                className="px-3 py-1.5 mobile-tablet:py-2 rounded-xl bg-amber-600 hover:bg-amber-500 text-white text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" /> Registra Partita Attuale
              </button>
            </div>

            {matchHistory.length === 0 ? (
              <div className="py-10 text-center text-sm text-slate-500 space-y-1">
                <p className="text-slate-300 font-medium">Nessuna partita registrata ancora</p>
                <p className="text-xs">
                  Gioca una partita dalla <strong>Plancia Tavolo</strong> e clicca <strong>Salva Partita</strong> al termine per tracciare vittorie e winrate dei tuoi mazzi!
                </p>
              </div>
            ) : (
              <div className="space-y-2.5">
                {matchHistory.map((m) => (
                  <div
                    key={m.id}
                    className="p-3.5 rounded-xl bg-slate-900/85 border border-slate-800 space-y-2 text-xs"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="px-2 py-0.5 rounded-full bg-amber-500/20 border border-amber-400/40 text-amber-200 font-bold">
                          🏆 {m.winnerName}
                          {m.winnerDeckName ? ` (${m.winnerDeckName})` : ''}
                        </span>
                        <span className="px-2 py-0.5 rounded bg-slate-800 text-slate-300 font-medium">
                          {m.format}
                        </span>
                        <span className="text-slate-400 font-mono">
                          {m.turns} turni • {Math.floor((m.durationSeconds || 0) / 60)}m
                        </span>
                      </div>
                      <div className="flex items-center gap-2">
                        <span className="text-[11px] text-slate-500 font-mono">
                          {formatShortDate(m.date)}
                        </span>
                        <button
                          type="button"
                          onClick={() => setDeleteMatchId(m.id)}
                          title="Elimina partita"
                          aria-label="Elimina partita"
                          className="p-1 mobile-tablet:p-2 rounded-lg text-slate-500 hover:text-rose-300 hover:bg-rose-500/10 cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>

                    <div className="flex flex-wrap gap-1.5">
                      {m.players.map((pl, pIdx) => {
                        const isWinnerRow =
                          String(pl.name || '').trim().toLowerCase() ===
                            String(m.winnerName || '').trim().toLowerCase() &&
                          (!m.winnerDeckId || pl.deckId === m.winnerDeckId);
                        return (
                          <span
                            key={pIdx}
                            className={`px-2 py-0.5 rounded-lg border text-[11px] ${
                              isWinnerRow
                                ? 'bg-emerald-500/15 border-emerald-500/35 text-emerald-200'
                                : 'bg-slate-950/70 border-slate-800 text-slate-400'
                            }`}
                          >
                            {pl.name}
                            {pl.deckName ? ` · ${pl.deckName}` : ''} (❤️ {pl.finalLife})
                          </span>
                        );
                      })}
                    </div>

                    {m.notes && (
                      <p className="text-[11px] text-slate-300 italic bg-slate-950/50 rounded-lg px-2.5 py-1.5 border border-slate-800/80">
                        «{m.notes}»
                      </p>
                    )}
                  </div>
                ))}
              </div>
            )}
          </section>
        </div>
      )}

      {/* Modals (conditionally mounted when open) */}
      {toolsOpen && (
        <TabletopToolsModal
          open={true}
          players={simplePlayers}
          onClose={() => setToolsOpen(false)}
          onSelectFirstPlayer={(idx) =>
            applyGameplayState((prev) => ({ ...prev, firstPlayerIdx: idx, activePlayerIdx: idx }))
          }
        />
      )}

      {lookupOpen && <QuickCardLookupModal open={true} onClose={() => setLookupOpen(false)} />}

      {saveMatchOpen && (
        <SaveMatchModal
          open={true}
          formatLabel={preset.label}
          players={simplePlayers}
          turns={state.turnCount}
          durationSeconds={saveMatchDurationSec}
          onClose={() => setSaveMatchOpen(false)}
          onSave={recordMatchHistory}
        />
      )}

      {confirmResetOpen && (
        <ConfirmModal
          open={true}
          title="Nuova Partita"
          message={`Vuoi azzerare tutte le vite a ${state.startingLife}, rimuovere veleno, danni da comandante e pedine mantenendo i giocatori e i mazzi collegati?`}
          confirmLabel="Inizia Nuova Partita"
          onConfirm={resetGameConfirmed}
          onCancel={() => setConfirmResetOpen(false)}
        />
      )}

      {Boolean(deleteMatchId) && (
        <ConfirmModal
          open={true}
          title="Elimina Partita"
          message="Sei sicuro di voler rimuovere questa partita dallo storico?"
          confirmLabel="Elimina"
          onConfirm={async () => {
            const idToDel = deleteMatchId;
            setDeleteMatchId(null);
            if (!idToDel) return;
            try {
              await deleteMatchHistory(idToDel);
            } catch {
              // Error toast already emitted by useVaultStore.deleteMatchHistory
            }
          }}
          onCancel={() => setDeleteMatchId(null)}
        />
      )}
    </div>
  );
};

import type {
  ArenaActionPayload,
  ArenaCardSnapshot,
  ArenaCombatOutcome,
  ArenaDeckInput,
  ArenaKeyword,
  ArenaManaPool,
  ArenaPermanent,
  ArenaPhase,
  ArenaProjectedState,
  ArenaRoomSettings,
  DeckRecordForArena,
} from '../src/types/arena';
import type { DeckFormat } from '../src/types/mtg';

export declare const ARENA_PHASES: readonly ArenaPhase[];
export declare const ARENA_PHASE_LABELS: Record<ArenaPhase, string>;
export declare const ARENA_PHASE_SHORT_LABELS: Record<ArenaPhase, string>;
export declare const ARENA_ALLOWED_FORMATS: Set<string>;
export declare const ARENA_PLAYER_COLORS: readonly string[];
export declare const ARENA_ROOM_CODE_ALPHABET: string;
export declare const ARENA_ROOM_CODE_RE: RegExp;

export type ArenaInternalState = Record<string, unknown> & ArenaProjectedState;

export declare function createEmptyManaPool(): ArenaManaPool;
export declare function normalizeArenaRoomCode(raw?: string | null): string;
export declare function isValidArenaRoomCode(raw?: string | null): boolean;
export declare function generateArenaRoomCode(rng?: () => number): string;
export declare function sanitizeArenaImageUrl(raw?: string | null): string | undefined;
export declare function getFormatRuleDefaults(format?: DeckFormat | string): ArenaRoomSettings;
export declare function isLandTypeLine(typeLine?: string): boolean;
export declare function isCreatureTypeLine(typeLine?: string): boolean;
export declare function isInstantOrSorceryTypeLine(typeLine?: string): boolean;
export declare function isPlaneswalkerTypeLine(typeLine?: string): boolean;
export declare function isMdfcLandCard(card?: Partial<ArenaCardSnapshot> | null): boolean;
export declare function extractCardKeywords(
  card?: Partial<ArenaCardSnapshot> | null,
  faceDown?: boolean,
  note?: string
): ArenaKeyword[];
export declare function parseNumericStat(raw?: string | number | null): number;
export declare function getPermanentEffectiveStats(perm: ArenaPermanent): {
  isCreature: boolean;
  power: number;
  toughness: number;
};
export declare function sanitizeArenaCardSnapshot(raw: unknown): ArenaCardSnapshot | null;
export declare function sanitizeArenaDeckInput(rawDeck: unknown): ArenaDeckInput | null;
export declare function convertDeckRecordToArenaDeck(deck: DeckRecordForArena): ArenaDeckInput | null;

export declare function createArenaRoomState(
  options?: {
    roomCode?: string;
    format?: DeckFormat;
    startingLife?: number;
    maxPlayers?: number;
    cmdDamageReducesLife?: boolean;
    hostUid?: string;
    hostName?: string;
    hostDeck?: ArenaDeckInput | null;
    soloMode?: boolean;
  },
  nowMs?: number
): ArenaInternalState;

export declare function joinArenaRoom(
  state: ArenaInternalState,
  params: { uid: string; name: string; deck?: ArenaDeckInput | null },
  nowMs?: number
): { ok: boolean; error?: string; reconnected?: boolean };

export declare function setArenaPlayerConnection(
  state: ArenaInternalState,
  uid: string,
  connected: boolean,
  nowMs?: number
): boolean;

export declare function applyArenaAction(
  state: ArenaInternalState,
  actorUid: string,
  action: ArenaActionPayload,
  nowMs?: number
): { ok: boolean; error?: string };

export declare function computeCombatOutcome(state: ArenaProjectedState): ArenaCombatOutcome;

export declare function arrangePlayerBattlefield(
  player: { battlefield?: ArenaPermanent[] },
  mode?: 'auto' | 'stack_same'
): void;

export declare function projectArenaStateForViewer(
  state: ArenaInternalState,
  viewerUid: string,
  nowMs?: number
): ArenaProjectedState;

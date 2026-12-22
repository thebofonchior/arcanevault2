import type { DeckFormat, DeckRecord } from './mtg';

export type ArenaPhase =
  | 'untap'
  | 'upkeep'
  | 'draw'
  | 'main1'
  | 'combat_begin'
  | 'combat_attackers'
  | 'combat_blockers'
  | 'combat_damage'
  | 'main2'
  | 'end';

export type ArenaRoomStatus = 'lobby' | 'playing' | 'finished';

export type ArenaZoneName =
  | 'library'
  | 'hand'
  | 'battlefield'
  | 'graveyard'
  | 'exile'
  | 'command';

export type ArenaMoveDestination =
  | 'hand'
  | 'battlefield'
  | 'battlefield_tapped'
  | 'graveyard'
  | 'exile'
  | 'exile_face_down'
  | 'command'
  | 'library_top'
  | 'library_bottom';

export type ArenaManaColor = 'W' | 'U' | 'B' | 'R' | 'G' | 'C';

export type ArenaManaPool = Record<ArenaManaColor, number>;

export type ArenaKeyword =
  | 'flying'
  | 'reach'
  | 'first_strike'
  | 'double_strike'
  | 'deathtouch'
  | 'lifelink'
  | 'trample'
  | 'vigilance'
  | 'haste'
  | 'indestructible'
  | 'menace'
  | 'defender'
  | 'hexproof'
  | 'ward'
  | 'flash';

export interface ArenaCardSnapshot {
  id: string;
  scryfallId?: string;
  name: string;
  printedName?: string;
  typeLine: string;
  manaCost?: string;
  cmc: number;
  colors: string[];
  colorIdentity: string[];
  oracleText?: string;
  power?: string;
  toughness?: string;
  loyalty?: string;
  image?: string;
  imageBack?: string;
  layout?: string;
  isCommander?: boolean;
  isToken?: boolean;
}

export interface ArenaDeckInput {
  id: string;
  name: string;
  format: DeckFormat;
  commander?: ArenaCardSnapshot | null;
  partnerCommander?: ArenaCardSnapshot | null;
  mainboard: Array<ArenaCardSnapshot & { qty: number }>;
}

export interface ArenaCardInstance {
  uid: string;
  ownerUid: string;
  card: ArenaCardSnapshot;
  isCommander?: boolean;
  revealed?: boolean;
  faceDown?: boolean;
}

export interface ArenaHiddenCardPlaceholder {
  uid: string;
  ownerUid: string;
  hidden: true;
  revealed?: false;
  faceDown?: boolean;
}

export type ArenaVisibleHandCard = ArenaCardInstance | ArenaHiddenCardPlaceholder;

export type ArenaPermanentRow = 'lands' | 'creatures' | 'other';

export interface ArenaPermanent {
  uid: string;
  ownerUid: string;
  controllerUid: string;
  card: ArenaCardSnapshot;
  isCommander?: boolean;
  isToken?: boolean;
  tapped: boolean;
  summoningSick: boolean;
  flipped: boolean;
  faceDown: boolean;
  playedAsLand: boolean;
  row: ArenaPermanentRow;
  counters: Record<string, number>;
  note?: string;
  attachedTo?: string | null;
  posX?: number;
  posY?: number;
  zIndex?: number;
  enteredTurn: number;
}

export interface ArenaPendingReveal {
  mode: 'scry' | 'surveil' | 'look' | 'tutor';
  cards: ArenaCardInstance[];
  requestedCount: number;
  createdAt: number;
}

export interface ArenaPlayerState {
  uid: string;
  name: string;
  seatIndex: number;
  color: string;
  connected: boolean;
  ready: boolean;
  isDummy?: boolean;
  deckId?: string;
  deckName?: string;
  deckFormat?: DeckFormat;
  commanderName?: string;
  commanderImage?: string;
  deckCardCount: number;
  life: number;
  poison: number;
  energy: number;
  experience: number;
  rad: number;
  storm: number;
  manaPool: ArenaManaPool;
  commanderDamage: Record<string, number>;
  commandCastCounts: Record<string, number>;
  mulligans: number;
  mulliganDone: boolean;
  pendingBottomCount: number;
  landPlayedThisTurn: number;
  revealTopLibrary: boolean;
  eliminated: boolean;
  conceded: boolean;
  eliminationReason?: string;
  handCount: number;
  libraryCount: number;
  topLibraryCard: ArenaCardInstance | null;
  hand: ArenaVisibleHandCard[];
  battlefield: ArenaPermanent[];
  graveyard: ArenaCardInstance[];
  exile: ArenaVisibleHandCard[];
  commandZone: ArenaCardInstance[];
  pendingReveal: ArenaPendingReveal | null;
}

export interface ArenaStackItem {
  id: string;
  kind: 'spell' | 'ability';
  controllerUid: string;
  controllerName: string;
  ownerUid: string;
  cardInstance?: ArenaCardInstance | null;
  label: string;
  targetDesc?: string;
  sourceZone?: ArenaZoneName;
  faceDown?: boolean;
  createdAt: number;
}

export interface ArenaCombatAttacker {
  attackerUid: string;
  controllerUid: string;
  defenderUid: string;
}

export interface ArenaCombatBlocker {
  blockerUid: string;
  controllerUid: string;
  attackerUid: string;
  order: number;
}

export interface ArenaCombatState {
  attackers: ArenaCombatAttacker[];
  blockers: ArenaCombatBlocker[];
  damageApplied: boolean;
}

export interface ArenaCombatOutcome {
  lifeDeltas: Record<string, number>;
  commanderDamageDeltas: Array<{
    targetUid: string;
    sourceKey: string;
    sourceName: string;
    amount: number;
  }>;
  dyingPermanentUids: string[];
  summaryLines: string[];
}

export interface ArenaPing {
  id: string;
  byUid: string;
  byName: string;
  byColor: string;
  targetType: 'permanent' | 'stack' | 'player' | 'zone';
  targetId: string;
  label?: string;
  createdAt: number;
  expiresAt: number;
}

export interface ArenaLogEntry {
  id: string;
  ts: number;
  kind: 'system' | 'action' | 'combat' | 'chat' | 'emote' | 'dice' | 'ping';
  actorUid?: string;
  actorName?: string;
  actorColor?: string;
  text: string;
}

export interface ArenaRoomSettings {
  format: DeckFormat;
  startingLife: number;
  maxPlayers: number;
  cmdDamageReducesLife: boolean;
  hasCommanderDamage: boolean;
  cmdDamageLethal: number;
  poisonLethal: number;
  freeFirstMulligan: boolean;
}

export interface ArenaProjectedState {
  roomCode: string;
  status: ArenaRoomStatus;
  soloMode: boolean;
  hostUid: string;
  createdAt: number;
  startedAt: number | null;
  finishedAt: number | null;
  turnStartedAt: number | null;
  updatedAt: number;
  revision: number;
  settings: ArenaRoomSettings;
  turnNumber: number;
  firstSeatIndex: number;
  activeSeatIndex: number;
  prioritySeatIndex: number;
  phase: ArenaPhase;
  monarchUid: string | null;
  initiativeUid: string | null;
  dayNight: 'day' | 'night' | null;
  winnerUid: string | null;
  winnerName: string | null;
  players: ArenaPlayerState[];
  stack: ArenaStackItem[];
  combat: ArenaCombatState;
  pings: ArenaPing[];
  log: ArenaLogEntry[];
  viewerUid: string;
}

export interface ArenaInviteRecord {
  id: string;
  roomCode: string;
  hostUid: string;
  hostName: string;
  recipientUid: string;
  recipientName: string;
  format: DeckFormat;
  maxPlayers: number;
  hostDeckName?: string;
  status: 'pending' | 'accepted' | 'declined' | 'cancelled';
  createdAt: number;
  updatedAt: number;
  expireAt: number;
}

export type ArenaActionPayload =
  | { type: 'select_deck'; deck: ArenaDeckInput }
  | { type: 'set_ready'; ready: boolean }
  | {
      type: 'update_room_settings';
      format?: DeckFormat;
      startingLife?: number;
      maxPlayers?: number;
      cmdDamageReducesLife?: boolean;
    }
  | { type: 'kick_player'; targetUid: string }
  | { type: 'start_game' }
  | { type: 'rematch' }
  | { type: 'leave_room' }
  | { type: 'mulligan' }
  | { type: 'mulligan_bottom'; cardUid: string }
  | { type: 'keep_hand' }
  | { type: 'next_phase' }
  | { type: 'set_phase'; phase: ArenaPhase }
  | { type: 'pass_turn' }
  | { type: 'pass_priority' }
  | {
      type: 'cast_spell';
      cardUid: string;
      fromZone?: 'hand' | 'command' | 'graveyard' | 'exile';
      targetDesc?: string;
      bypassStack?: boolean;
      asLand?: boolean;
      faceDown?: boolean;
    }
  | { type: 'add_ability_to_stack'; label: string; sourceCardUid?: string; targetDesc?: string }
  | { type: 'resolve_stack_top' }
  | { type: 'counter_stack_item'; stackId: string }
  | { type: 'toggle_attacker'; permanentUid: string; defenderUid?: string }
  | { type: 'clear_attackers' }
  | { type: 'assign_blocker'; blockerUid: string; attackerUid: string | null }
  | { type: 'apply_combat_damage' }
  | { type: 'skip_combat_damage' }
  | { type: 'draw_cards'; count?: number }
  | { type: 'mill_cards'; count?: number }
  | { type: 'shuffle_library' }
  | { type: 'toggle_reveal_top' }
  | { type: 'toggle_reveal_hand'; cardUid?: string }
  | {
      type: 'move_card';
      cardUid: string;
      fromZone: ArenaZoneName;
      toZone: ArenaMoveDestination;
      revealed?: boolean;
    }
  | { type: 'tap_permanent'; permanentUid: string; tapped?: boolean }
  | { type: 'untap_all' }
  | { type: 'modify_counter'; permanentUid: string; counterType: string; delta: number }
  | { type: 'set_permanent_note'; permanentUid: string; note: string }
  | { type: 'flip_permanent'; permanentUid: string }
  | { type: 'toggle_face_down'; permanentUid: string }
  | { type: 'change_controller'; permanentUid: string; newControllerUid: string }
  | {
      type: 'create_token';
      name: string;
      typeLine?: string;
      power?: string;
      toughness?: string;
      colors?: string[];
      oracleText?: string;
      image?: string;
      scryfallId?: string;
      count?: number;
      tapped?: boolean;
    }
  | { type: 'delete_token'; permanentUid: string }
  | {
      type: 'move_permanent_pos';
      permanentUid: string;
      posX: number;
      posY: number;
      bringToFront?: boolean;
    }
  | { type: 'arrange_battlefield'; mode?: 'auto' | 'stack_same' }
  | { type: 'attach_permanent'; permanentUid: string; targetPermanentUid: string | null }
  | { type: 'start_scry'; count?: number; mode?: 'scry' | 'surveil' | 'look' }
  | {
      type: 'resolve_scry';
      topUids: string[];
      bottomUids: string[];
      graveyardUids?: string[];
    }
  | { type: 'start_tutor' }
  | {
      type: 'resolve_tutor';
      cardUid: string | null;
      destination?: 'hand' | 'battlefield' | 'battlefield_tapped' | 'library_top' | 'graveyard';
      reveal?: boolean;
      shuffle?: boolean;
    }
  | { type: 'cancel_library_modal' }
  | { type: 'adjust_life'; targetUid?: string; delta: number }
  | { type: 'set_life'; targetUid?: string; life: number }
  | {
      type: 'adjust_player_counter';
      targetUid?: string;
      counter: 'poison' | 'energy' | 'experience' | 'rad' | 'storm';
      delta: number;
    }
  | {
      type: 'adjust_commander_damage';
      targetUid?: string;
      sourceKey: string;
      sourceName?: string;
      delta: number;
      alsoReduceLife?: boolean;
    }
  | { type: 'adjust_mana'; color: ArenaManaColor; delta: number }
  | { type: 'clear_mana' }
  | { type: 'set_monarch'; uid: string | null }
  | { type: 'set_initiative'; uid: string | null }
  | { type: 'set_day_night'; value: 'day' | 'night' | null }
  | {
      type: 'ping_target';
      targetType: 'permanent' | 'stack' | 'player' | 'zone';
      targetId: string;
      label?: string;
    }
  | { type: 'send_chat'; text: string; isEmote?: boolean }
  | { type: 'roll_dice'; sides?: number; count?: number }
  | { type: 'flip_coin'; count?: number }
  | { type: 'high_roll' }
  | { type: 'concede' }
  | { type: 'declare_winner'; winnerUid: string }
  | { type: 'add_dummy_opponent'; name?: string }
  | { type: 'remove_dummy_opponent'; targetUid: string };

export type DeckRecordForArena = Pick<
  DeckRecord,
  'id' | 'name' | 'format' | 'commander' | 'partnerCommander' | 'mainboard'
>;

import React, { useEffect, useRef, useState } from 'react';
import { Plus, RefreshCw, SkipForward, RotateCcw, Undo2, Crown, Skull } from 'lucide-react';
import type { DeckCard, DeckFormat, DeckRecord } from '../types/mtg';
import {
  getCardImageUrl,
  getPrimaryCardTypeLabel,
  handleCardImgError,
  isLandCard,
  isModalDfcLandHeuristic,
} from '../lib/mtgUtils';
import { isCompanionCard } from '../lib/analytics';
import { useVaultStore } from '../store/useVaultStore';

/**
 * CR 103.5c + Arena Brawl Bo1: Multiplayer formats (Commander, Pauper Commander, Oathbreaker)
 * and Arena Brawl grant 1 free London Mulligan. 1v1 Duel Commander does NOT grant a free mulligan.
 */
function hasFreeFirstMulligan(format: DeckFormat): boolean {
  return (
    format === 'Commander' ||
    format === 'Pauper Commander' ||
    format === 'Oathbreaker' ||
    format === 'Brawl' ||
    format === 'Historic Brawl'
  );
}

/** CR 103.8c: Only multiplayer formats draw on Turn 1 for the starting player (Brawl/Historic Brawl are 1v1). */
function hasMultiplayerT1Draw(format: DeckFormat): boolean {
  return format === 'Commander' || format === 'Pauper Commander' || format === 'Oathbreaker';
}

interface GoldfishCardInstance {
  uid: string;
  card: DeckCard;
  isCommander?: boolean;
}

interface GoldfishPermanent extends GoldfishCardInstance {
  tapped: boolean;
  playedAsLand: boolean;
}

interface GoldfishState {
  library: DeckCard[];
  hand: GoldfishCardInstance[];
  battlefield: GoldfishPermanent[];
  graveyard: GoldfishCardInstance[];
  commandZone: GoldfishCardInstance[];
  companion: GoldfishCardInstance | null;
  mulligans: number;
  /** London Mulligan (CR 103.5): cards remaining to place on bottom of library before starting play */
  pendingBottomCount: number;
  /** Commander / Signature Spell cast counts for +2 Commander Tax tracking (CR 903.8) */
  commandCastCounts: Record<string, number>;
  turn: number;
  t1MultiplayerDrew: boolean;
  landPlayedCountThisTurn: number;
}

function buildInitialState(deck: DeckRecord, mullCount: number): GoldfishState {
  const expanded: GoldfishCardInstance[] = [];
  const MAX_SIM_CARDS = 600;
  for (const c of deck.mainboard) {
    const copies = Math.max(1, Math.min(100, Math.round(Number(c.qty) || 1)));
    for (let i = 0; i < copies; i++) {
      if (expanded.length >= MAX_SIM_CARDS) break;
      expanded.push({ uid: `${c.id}_${i}_${Math.random().toString(36).slice(2, 7)}`, card: c });
    }
    if (expanded.length >= MAX_SIM_CARDS) break;
  }
  for (let i = expanded.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [expanded[i], expanded[j]] = [expanded[j], expanded[i]];
  }

  const freeFirstMull = hasFreeFirstMulligan(deck.format);
  const safeMull = Math.min(freeFirstMull ? 7 : 6, Math.max(0, mullCount));
  // London Mulligan (CR 103.5): ALWAYS draw 7 cards, then place `effectivePenalty` cards on bottom of library!
  // Multiplayer Commander/PDH/Oathbreaker & Brawl grant 1 free mulligan back to 7; 1v1 Duel Commander does NOT.
  const effectivePenalty = freeFirstMull ? Math.max(0, safeMull - 1) : safeMull;
  const drawSize = Math.min(expanded.length, 7);
  const pendingBottomCount = Math.min(Math.max(0, drawSize - 1), effectivePenalty);

  const commandZone: GoldfishCardInstance[] = [];
  if (deck.commander) {
    commandZone.push({ uid: `cmd_${deck.commander.id}`, card: deck.commander, isCommander: true });
  }
  if (deck.partnerCommander) {
    commandZone.push({
      uid: `partner_${deck.partnerCommander.id}`,
      card: deck.partnerCommander,
      isCommander: true,
    });
  }

  const companionCard = (deck.sideboard || []).find((c) => isCompanionCard(c)) || null;
  const companion: GoldfishCardInstance | null = companionCard
    ? { uid: `comp_${companionCard.id}`, card: companionCard }
    : null;

  return {
    hand: expanded.slice(0, drawSize),
    library: expanded.slice(drawSize).map((x) => x.card),
    battlefield: [],
    graveyard: [],
    commandZone,
    companion,
    mulligans: safeMull,
    pendingBottomCount,
    commandCastCounts: {},
    turn: 1,
    t1MultiplayerDrew: false,
    landPlayedCountThisTurn: 0,
  };
}

export const DeckGoldfishTab: React.FC<{ deck: DeckRecord }> = ({ deck }) => {
  const addToast = useVaultStore((s) => s.addToast);
  const [sim, setSim] = useState<GoldfishState>(() => buildInitialState(deck, 0));

  const deckListSig = `${deck.id}|${deck.format}|${deck.commander?.name || ''}|${deck.partnerCommander?.name || ''}|${(deck.sideboard || [])
    .filter((c) => isCompanionCard(c))
    .map((c) => c.name)
    .sort()
    .join(',')}|${(deck.mainboard || [])
    .map((c) => `${c.name}:${c.qty || 1}`)
    .sort()
    .join('|')}`;
  const prevDeckListSigRef = useRef(deckListSig);
  const bottomedUidsRef = useRef<Set<string>>(new Set());
  const remainingBottomRef = useRef<number>(sim.pendingBottomCount);

  useEffect(() => {
    remainingBottomRef.current = sim.pendingBottomCount;
  }, [sim.pendingBottomCount]);

  useEffect(() => {
    if (prevDeckListSigRef.current === deckListSig) return;
    prevDeckListSigRef.current = deckListSig;
    const nextState = buildInitialState(deck, 0);
    bottomedUidsRef.current.clear();
    remainingBottomRef.current = nextState.pendingBottomCount;
    setSim(nextState);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [deckListSig]);

  const dealHand = (mullCount: number) => {
    const nextState = buildInitialState(deck, mullCount);
    bottomedUidsRef.current.clear();
    remainingBottomRef.current = nextState.pendingBottomCount;
    setSim(nextState);
  };

  const drawOne = (isT1MultiplayerDraw = false) => {
    if (sim.pendingBottomCount > 0) {
      addToast(
        `Completa prima il London Mulligan: metti ${sim.pendingBottomCount} ${
          sim.pendingBottomCount === 1 ? 'carta' : 'carte'
        } in fondo al grimorio.`,
        'warning'
      );
      return;
    }
    if (!sim.library.length) {
      addToast('Grimorio esaurito!', 'warning');
      return;
    }
    setSim((prev) => {
      if (prev.pendingBottomCount > 0 || !prev.library.length) return prev;
      const nextCard = prev.library[0];
      return {
        ...prev,
        ...(isT1MultiplayerDraw ? { t1MultiplayerDrew: true } : {}),
        library: prev.library.slice(1),
        hand: [
          ...prev.hand,
          { uid: `${nextCard.id}_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`, card: nextCard },
        ],
      };
    });
  };

  const pullCompanionToHand = () => {
    if (sim.pendingBottomCount > 0) {
      addToast('Completa prima il London Mulligan.', 'warning');
      return;
    }
    if (!sim.companion) return;
    const compName = sim.companion.card.name;
    setSim((prev) => {
      if (!prev.companion || prev.pendingBottomCount > 0) return prev;
      return {
        ...prev,
        companion: null,
        hand: [...prev.hand, prev.companion],
      };
    });
    addToast(`"${compName}" aggiunto in mano pagando {3} (Companion).`, 'info');
  };

  const nextTurn = () => {
    if (sim.pendingBottomCount > 0) {
      addToast(
        `Completa prima il London Mulligan: metti ${sim.pendingBottomCount} ${
          sim.pendingBottomCount === 1 ? 'carta' : 'carte'
        } in fondo al grimorio.`,
        'warning'
      );
      return;
    }
    const isEmpty = !sim.library.length;
    setSim((prev) => {
      if (prev.pendingBottomCount > 0) return prev;
      const untappedBf = prev.battlefield.map((p) => ({ ...p, tapped: false }));
      if (!prev.library.length) {
        return {
          ...prev,
          battlefield: untappedBf,
          turn: prev.turn + 1,
          landPlayedCountThisTurn: 0,
        };
      }
      const nextCard = prev.library[0];
      return {
        ...prev,
        battlefield: untappedBf,
        turn: prev.turn + 1,
        landPlayedCountThisTurn: 0,
        library: prev.library.slice(1),
        hand: [
          ...prev.hand,
          { uid: `${nextCard.id}_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`, card: nextCard },
        ],
      };
    });
    if (isEmpty) {
      addToast('Grimorio esaurito!', 'warning');
    }
  };

  const putOnBottomFromHand = (uid: string) => {
    if (remainingBottomRef.current <= 0 || bottomedUidsRef.current.has(uid)) return;
    const entry = sim.hand.find((x) => x.uid === uid);
    if (!entry) return;
    bottomedUidsRef.current.add(uid);
    remainingBottomRef.current = Math.max(0, remainingBottomRef.current - 1);
    setSim((prev) => {
      const target = prev.hand.find((x) => x.uid === uid);
      if (!target || prev.pendingBottomCount <= 0) return prev;
      return {
        ...prev,
        hand: prev.hand.filter((x) => x.uid !== uid),
        library: [...prev.library, target.card],
        pendingBottomCount: Math.max(0, prev.pendingBottomCount - 1),
      };
    });
    addToast(`"${entry.card.name}" messa in fondo al grimorio (London Mulligan).`, 'info');
  };

  const playFromHand = (uid: string, forceLand = false) => {
    if (sim.pendingBottomCount > 0) {
      putOnBottomFromHand(uid);
      return;
    }
    const entrySnapshot = sim.hand.find((x) => x.uid === uid);
    if (!entrySnapshot) return;
    // Compute toast payload BEFORE setSim so the state updater remains 100% pure in React 19 StrictMode
    const asLandSnap = forceLand || isLandCard(entrySnapshot.card.typeLine);
    const typeLabelSnap = getPrimaryCardTypeLabel(entrySnapshot.card.typeLine);
    let toastPayload: { message: string; type: 'warning' | 'info' } | null = null;
    if (asLandSnap && sim.landPlayedCountThisTurn > 0) {
      toastPayload = {
        message: 'Nota: hai già giocato una terra in questo turno!',
        type: 'warning',
      };
    } else if (!asLandSnap && (typeLabelSnap === 'Istantanei' || typeLabelSnap === 'Stregonerie')) {
      toastPayload = {
        message: `Lanciata "${entrySnapshot.card.name}" → Cimitero`,
        type: 'info',
      };
    }

    setSim((prev) => {
      const entry = prev.hand.find((x) => x.uid === uid);
      if (!entry) return prev;
      const asLand = forceLand || isLandCard(entry.card.typeLine);
      const typeLabel = getPrimaryCardTypeLabel(entry.card.typeLine);
      const nextLandCount = asLand ? prev.landPlayedCountThisTurn + 1 : prev.landPlayedCountThisTurn;
      const nextHand = prev.hand.filter((x) => x.uid !== uid);
      if (!asLand && (typeLabel === 'Istantanei' || typeLabel === 'Stregonerie')) {
        return {
          ...prev,
          hand: nextHand,
          graveyard: [entry, ...prev.graveyard],
          landPlayedCountThisTurn: nextLandCount,
        };
      }
      return {
        ...prev,
        hand: nextHand,
        battlefield: [
          ...prev.battlefield,
          {
            uid: entry.uid,
            card: entry.card,
            isCommander: entry.isCommander,
            tapped: false,
            playedAsLand: asLand,
          },
        ],
        landPlayedCountThisTurn: nextLandCount,
      };
    });

    if (toastPayload) {
      addToast(toastPayload.message, toastPayload.type);
    }
  };

  const castFromCommandZone = (uid: string) => {
    if (sim.pendingBottomCount > 0) {
      addToast(
        `Completa prima il London Mulligan: metti ${sim.pendingBottomCount} ${
          sim.pendingBottomCount === 1 ? 'carta' : 'carte'
        } in fondo al grimorio.`,
        'warning'
      );
      return;
    }
    const cmdSnap = sim.commandZone.find((c) => c.uid === uid);
    if (!cmdSnap) return;
    const isSpell =
      deck.format === 'Oathbreaker' &&
      (getPrimaryCardTypeLabel(cmdSnap.card.typeLine) === 'Istantanei' ||
        getPrimaryCardTypeLabel(cmdSnap.card.typeLine) === 'Stregonerie');
    const prevCasts = sim.commandCastCounts[uid] || 0;
    const taxNote = prevCasts > 0 ? ` (+${prevCasts * 2} tassa comandante)` : '';

    setSim((prev) => {
      if (prev.pendingBottomCount > 0) return prev;
      const cmd = prev.commandZone.find((c) => c.uid === uid);
      if (!cmd) return prev;
      const nextCounts = { ...prev.commandCastCounts, [uid]: (prev.commandCastCounts[uid] || 0) + 1 };
      if (isSpell) {
        // Oathbreaker Signature Spell resolves and returns directly to Command Zone with +2 tax (CR 906)
        return {
          ...prev,
          commandCastCounts: nextCounts,
        };
      }
      return {
        ...prev,
        commandZone: prev.commandZone.filter((c) => c.uid !== uid),
        battlefield: [
          ...prev.battlefield,
          { uid: cmd.uid, card: cmd.card, isCommander: true, tapped: false, playedAsLand: false },
        ],
        commandCastCounts: nextCounts,
      };
    });

    if (isSpell) {
      addToast(`Lanciata Signature Spell "${cmdSnap.card.name}"${taxNote} → torna in Zona di Comando`, 'info');
    } else if (prevCasts > 0) {
      addToast(`Lanciato "${cmdSnap.card.name}"${taxNote}`, 'info');
    }
  };

  const toggleTap = (uid: string) => {
    setSim((prev) => ({
      ...prev,
      battlefield: prev.battlefield.map((p) => (p.uid === uid ? { ...p, tapped: !p.tapped } : p)),
    }));
  };

  const returnFromBattlefield = (uid: string) => {
    setSim((prev) => {
      const target = prev.battlefield.find((p) => p.uid === uid);
      if (!target) return prev;
      const nextBf = prev.battlefield.filter((p) => p.uid !== uid);
      if (target.isCommander) {
        return {
          ...prev,
          battlefield: nextBf,
          commandZone: [...prev.commandZone, { uid: target.uid, card: target.card, isCommander: true }],
        };
      }
      // MTG CR 305.2: returning a land to hand NEVER refunds the land drop played this turn
      return {
        ...prev,
        battlefield: nextBf,
        hand: [...prev.hand, { uid: target.uid, card: target.card }],
      };
    });
  };

  const sendToGraveyard = (uid: string) => {
    setSim((prev) => {
      const target = prev.battlefield.find((p) => p.uid === uid);
      if (!target) return prev;
      const nextBf = prev.battlefield.filter((p) => p.uid !== uid);
      return {
        ...prev,
        battlefield: nextBf,
        graveyard: [{ uid: target.uid, card: target.card, isCommander: target.isCommander }, ...prev.graveyard],
      };
    });
  };

  const returnCommanderToHand = (uid: string) => {
    setSim((prev) => {
      const target = prev.battlefield.find((p) => p.uid === uid);
      if (!target) return prev;
      const nextBf = prev.battlefield.filter((p) => p.uid !== uid);
      return {
        ...prev,
        battlefield: nextBf,
        hand: [...prev.hand, { uid: target.uid, card: target.card, isCommander: target.isCommander }],
      };
    });
  };

  const { library, hand, battlefield, graveyard, commandZone, companion, mulligans, pendingBottomCount, commandCastCounts, turn, t1MultiplayerDrew } = sim;
  const freeFirstMull = hasFreeFirstMulligan(deck.format);
  const landsOnBoard = battlefield.filter((p) => p.playedAsLand).length;
  const nonLandsOnBoard = battlefield.length - landsOnBoard;
  const landsInHand = hand.filter((h) => isLandCard(h.card.typeLine) || isModalDfcLandHeuristic(h.card)).length;
  const spellsInHand = hand.length - landsInHand;
  const totalDeckPool = library.length + hand.length + battlefield.length + graveyard.length;
  const maxMulligans = freeFirstMull ? 7 : 6;
  const nextPenalty = freeFirstMull ? Math.max(0, mulligans) : mulligans + 1;
  const nextMullSize = Math.min(totalDeckPool, Math.max(1, 7 - nextPenalty));
  const canMulligan = totalDeckPool > 0 && mulligans < maxMulligans;

  return (
    <div className="space-y-4">
      {/* HUD & Controls */}
      <div className="vault-panel rounded-2xl p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-3 text-xs">
            <span className="px-2.5 py-1 rounded-lg bg-indigo-500/20 text-indigo-200 font-bold">
              Turno {turn}
            </span>
            <span className="text-slate-300">
              Terre in campo: <strong className="text-emerald-300">{landsOnBoard}</strong>
            </span>
            <span className="text-slate-300">
              Permanenti: <strong className="text-white">{nonLandsOnBoard}</strong>
            </span>
            <span className="text-slate-300">
              Cimitero: <strong className="text-purple-300">{graveyard.length}</strong>
            </span>
            <span className="text-slate-400">
              Grimorio: <strong className="text-slate-200">{library.length}</strong>
            </span>
          </div>

          <div className="flex flex-wrap gap-2 text-xs">
            <button
              type="button"
              disabled={pendingBottomCount > 0}
              title={
                pendingBottomCount > 0
                  ? 'Completa prima il London Mulligan mettendo le carte in fondo al grimorio'
                  : undefined
              }
              onClick={nextTurn}
              className="px-3.5 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 disabled:opacity-45 disabled:cursor-not-allowed text-white font-semibold flex items-center gap-1.5 cursor-pointer"
            >
              <SkipForward className="w-3.5 h-3.5" /> Turno Successivo
            </button>
            <button
              type="button"
              disabled={pendingBottomCount > 0}
              title={
                pendingBottomCount > 0
                  ? 'Completa prima il London Mulligan mettendo le carte in fondo al grimorio'
                  : undefined
              }
              onClick={() => drawOne(false)}
              className="px-3 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 disabled:opacity-45 disabled:cursor-not-allowed text-slate-200 font-semibold flex items-center gap-1 cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" /> Pesca Carta
            </button>
            {turn === 1 && !t1MultiplayerDrew && hasMultiplayerT1Draw(deck.format) && (
              <button
                type="button"
                disabled={pendingBottomCount > 0 || library.length === 0}
                title="In Commander Multiplayer anche il primo giocatore pesca al Turno 1 (8ª carta)"
                onClick={() => drawOne(true)}
                className="px-3 py-2 rounded-xl bg-sky-500/20 hover:bg-sky-500/35 disabled:opacity-45 disabled:cursor-not-allowed border border-sky-400/40 text-sky-200 font-semibold flex items-center gap-1 cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" /> Pesca T1 (8ª)
              </button>
            )}
            <button
              type="button"
              onClick={() =>
                setSim((prev) => ({
                  ...prev,
                  battlefield: prev.battlefield.map((p) => ({ ...p, tapped: false })),
                }))
              }
              className="px-3 py-2 rounded-xl bg-emerald-600/20 hover:bg-emerald-600/35 border border-emerald-500/35 text-emerald-200 font-semibold flex items-center gap-1 cursor-pointer"
            >
              <RotateCcw className="w-3.5 h-3.5" /> STAPPA Tutto
            </button>
            <button
              type="button"
              disabled={!canMulligan}
              onClick={() => dealHand(mulligans + 1)}
              className="px-3 py-2 rounded-xl bg-amber-500/20 hover:bg-amber-500/30 disabled:opacity-40 border border-amber-500/40 text-amber-200 font-semibold cursor-pointer"
            >
              {freeFirstMull && mulligans === 0
                ? 'London Mulligan Gratis (7)'
                : `London Mulligan (tieni ${nextMullSize})`}
            </button>
            <button
              type="button"
              onClick={() => dealHand(0)}
              className="px-3 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-300 flex items-center gap-1 cursor-pointer"
            >
              <RefreshCw className="w-3.5 h-3.5" /> Nuova Mano
            </button>
          </div>
        </div>
      </div>

      {/* Command Zone & Companion */}
      {(commandZone.length > 0 || companion) && (
        <section className="vault-panel rounded-2xl p-4 border border-amber-500/30 space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-xs font-bold uppercase text-amber-300 flex items-center gap-1.5">
              <Crown className="w-3.5 h-3.5" /> Zona di Comando ({commandZone.length}{companion ? ' + Companion' : ''})
            </h3>
            <span className="text-[11px] text-slate-400">
              <span className="mobile-tablet:hidden">Clicca per lanciare il Comandante o prendere il Companion</span>
              <span className="hidden mobile-tablet:inline">Tocca per lanciare il Comandante o prendere il Companion</span>
            </span>
          </div>
          <div className="flex flex-wrap gap-2.5">
            {commandZone.map(({ uid, card }) => (
              <button
                key={uid}
                type="button"
                disabled={pendingBottomCount > 0}
                title={
                  pendingBottomCount > 0
                    ? 'Completa prima il London Mulligan mettendo le carte in fondo al grimorio'
                    : undefined
                }
                onClick={() => castFromCommandZone(uid)}
                className="w-28 group text-left rounded-xl bg-amber-500/10 border border-amber-400/40 hover:border-amber-300 disabled:opacity-45 disabled:cursor-not-allowed p-1.5 transition flex flex-col gap-1 cursor-pointer"
              >
                <img
                  src={getCardImageUrl(card)}
                  alt={card.name}
                  loading="lazy"
                  decoding="async"
                  onError={(e) => handleCardImgError(e, card.name, card.scryfallId)}
                  className="w-full aspect-[5/7] object-cover rounded-lg group-hover:scale-[1.03] transition"
                />
                <span className="text-[10px] font-semibold text-amber-100 truncate w-full text-center">
                  {card.name}
                  {(commandCastCounts[uid] || 0) > 0 && ` (+${(commandCastCounts[uid] || 0) * 2})`}
                </span>
              </button>
            ))}
            {companion && (
              <button
                key={companion.uid}
                type="button"
                disabled={pendingBottomCount > 0}
                title="Paga {3} per aggiungere il Companion in mano"
                onClick={pullCompanionToHand}
                className="w-28 group text-left rounded-xl bg-fuchsia-500/10 border border-fuchsia-400/40 hover:border-fuchsia-300 disabled:opacity-45 disabled:cursor-not-allowed p-1.5 transition flex flex-col gap-1 cursor-pointer"
              >
                <img
                  src={getCardImageUrl(companion.card)}
                  alt={companion.card.name}
                  loading="lazy"
                  decoding="async"
                  onError={(e) => handleCardImgError(e, companion.card.name, companion.card.scryfallId)}
                  className="w-full aspect-[5/7] object-cover rounded-lg group-hover:scale-[1.03] transition"
                />
                <span className="text-[10px] font-semibold text-fuchsia-200 truncate w-full text-center">
                  Companion ({`{3}`})
                </span>
              </button>
            )}
          </div>
        </section>
      )}

      {/* Hand */}
      <section className="vault-panel rounded-2xl p-4 space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-xs font-bold uppercase text-indigo-300">
            🖐️ Mano ({hand.length}) — {landsInHand} terre/MDFC, {spellsInHand} magie
          </h3>
          <span className="text-[11px] text-slate-400">
            {pendingBottomCount > 0 ? (
              <strong className="text-amber-300">
                London Mulligan: scegli {pendingBottomCount} {pendingBottomCount === 1 ? 'carta' : 'carte'} da mettere in fondo al grimorio
              </strong>
            ) : (
              <>
                <span className="mobile-tablet:hidden">Clicca una carta per giocarla</span>
                <span className="hidden mobile-tablet:inline">Tocca una carta per giocarla</span>
              </>
            )}
          </span>
        </div>
        <div className="grid grid-cols-2 sm:grid-cols-4 md:grid-cols-7 max-lg:md:grid-cols-4 gap-2.5">
          {hand.map(({ uid, card }) => {
            const mdfc = !isLandCard(card.typeLine) && isModalDfcLandHeuristic(card);
            return (
              <div
                key={uid}
                className={`group rounded-xl bg-slate-900/80 border p-1.5 transition flex flex-col gap-1 ${
                  pendingBottomCount > 0
                    ? 'border-amber-400/60 hover:border-amber-300'
                    : 'border-slate-800 hover:border-indigo-400'
                }`}
              >
                <button
                  type="button"
                  onClick={() => playFromHand(uid, false)}
                  className="text-left flex flex-col gap-1 cursor-pointer"
                >
                  <img
                    src={getCardImageUrl(card)}
                    alt={card.name}
                    loading="lazy"
                    decoding="async"
                    onError={(e) => handleCardImgError(e, card.name, card.scryfallId)}
                    className="w-full aspect-[5/7] object-cover rounded-lg group-hover:scale-[1.03] transition"
                  />
                  <span className="text-[10px] font-semibold text-slate-200 truncate w-full text-center">
                    {pendingBottomCount > 0 ? `↓ In fondo: ${card.name}` : card.name}
                  </span>
                </button>
                {mdfc && pendingBottomCount === 0 && (
                  <button
                    type="button"
                    onClick={() => playFromHand(uid, true)}
                    className="w-full py-0.5 mobile-tablet:py-2 rounded-md bg-emerald-600/25 hover:bg-emerald-600/40 border border-emerald-500/40 text-emerald-200 text-[9px] mobile-tablet:text-[10px] font-bold cursor-pointer"
                  >
                    🏔️ Gioca Terra
                  </button>
                )}
              </div>
            );
          })}
        </div>
      </section>

      {/* Battlefield */}
      <section className="vault-panel rounded-2xl p-4 space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-xs font-bold uppercase text-emerald-300">
            ⚔️ Campo di Battaglia ({battlefield.length})
          </h3>
          <span className="text-[11px] text-slate-400">
            <span className="mobile-tablet:hidden">Clicca un permanente per TAP/UNTAP</span>
            <span className="hidden mobile-tablet:inline">Tocca un permanente per TAP/UNTAP</span>
          </span>
        </div>
        {battlefield.length === 0 ? (
          <p className="text-xs text-slate-500 py-5 text-center">
            Nessun permanente in campo. Clicca le carte in mano per calare terre e magie.
          </p>
        ) : (
          <div className="grid grid-cols-3 sm:grid-cols-5 md:grid-cols-8 max-lg:md:grid-cols-5 gap-3">
            {battlefield.map((perm) => (
              <div key={perm.uid} className="relative group flex flex-col gap-1 items-center">
                <button
                  type="button"
                  aria-pressed={perm.tapped}
                  aria-label={`${perm.card.name} — ${perm.tapped ? 'STAPpa' : 'TAPpa'}`}
                  onClick={() => toggleTap(perm.uid)}
                  className={`w-full rounded-xl overflow-hidden border transition duration-200 cursor-pointer ${
                    perm.tapped
                      ? 'rotate-12 opacity-60 border-amber-400/60 scale-95'
                      : perm.isCommander
                      ? 'border-amber-400/70 hover:border-amber-300'
                      : 'border-emerald-500/35 hover:border-indigo-400'
                  }`}
                >
                  <img
                    src={getCardImageUrl(perm.card)}
                    alt={perm.card.name}
                    loading="lazy"
                    decoding="async"
                    onError={(e) => handleCardImgError(e, perm.card.name, perm.card.scryfallId)}
                    className="w-full aspect-[5/7] object-cover"
                  />
                </button>
                <div className="absolute top-1 right-1 flex gap-1 opacity-85 sm:opacity-0 sm:group-hover:opacity-100 sm:focus-within:opacity-100 av-touch-reveal transition">
                  <button
                    type="button"
                    aria-label={perm.isCommander ? 'Rimetti in Zona di Comando' : 'Riprendi in mano'}
                    title={perm.isCommander ? 'Rimetti in Zona di Comando' : 'Riprendi in mano'}
                    onClick={() => returnFromBattlefield(perm.uid)}
                    className="p-1 mobile-tablet:p-2 rounded-md bg-black/80 text-slate-200 hover:text-white cursor-pointer"
                  >
                    {perm.isCommander ? <Crown className="w-3 h-3 mobile-tablet:w-3.5 mobile-tablet:h-3.5 text-amber-300" /> : <Undo2 className="w-3 h-3 mobile-tablet:w-3.5 mobile-tablet:h-3.5" />}
                  </button>
                  {perm.isCommander && (
                    <button
                      type="button"
                      aria-label="Riprendi Comandante in mano"
                      title="Riprendi Comandante in mano"
                      onClick={() => returnCommanderToHand(perm.uid)}
                      className="p-1 mobile-tablet:p-2 rounded-md bg-black/80 text-slate-200 hover:text-white cursor-pointer"
                    >
                      <Undo2 className="w-3 h-3 mobile-tablet:w-3.5 mobile-tablet:h-3.5" />
                    </button>
                  )}
                  <button
                    type="button"
                    aria-label="Manda al Cimitero"
                    title="Manda al Cimitero"
                    onClick={() => sendToGraveyard(perm.uid)}
                    className="p-1 mobile-tablet:p-2 rounded-md bg-black/80 text-purple-300 hover:text-white cursor-pointer"
                  >
                    <Skull className="w-3 h-3 mobile-tablet:w-3.5 mobile-tablet:h-3.5" />
                  </button>
                </div>
                <span className="text-[10px] text-slate-300 truncate w-full text-center">
                  {perm.tapped ? '↻ ' : ''}
                  {perm.playedAsLand && !isLandCard(perm.card.typeLine) ? '🏔️ ' : ''}
                  {perm.card.name}
                </span>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Graveyard */}
      {graveyard.length > 0 && (
        <section className="vault-panel rounded-2xl p-4 space-y-2">
          <h3 className="text-xs font-bold uppercase text-purple-300">
            🪦 Cimitero ({graveyard.length})
          </h3>
          <div className="flex flex-wrap gap-1.5 text-xs">
            {graveyard.map(({ uid, card }) => (
              <span
                key={uid}
                className="px-2.5 py-1 rounded-lg bg-purple-500/15 border border-purple-400/30 text-purple-200"
              >
                {card.name}
              </span>
            ))}
          </div>
        </section>
      )}
    </div>
  );
};

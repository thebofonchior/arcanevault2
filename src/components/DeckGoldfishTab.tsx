import React, { useEffect, useRef, useState } from 'react';
import { Plus, RefreshCw, SkipForward, RotateCcw, Undo2, Crown, Skull } from 'lucide-react';
import type { DeckCard, DeckRecord } from '../types/mtg';
import {
  getCardImageUrl,
  getPrimaryCardTypeLabel,
  handleCardImgError,
  isLandCard,
} from '../lib/mtgUtils';
import { useVaultStore } from '../store/useVaultStore';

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
  mulligans: number;
  turn: number;
  landPlayedUidsThisTurn: string[];
}

function isMdfcLand(card: DeckCard): boolean {
  if (isLandCard(card.typeLine)) return false;
  if (card.layout && card.layout !== 'modal_dfc') return false;
  const tl = (card.typeLine || '').toLowerCase();
  if (!tl.includes('//')) return false;
  const parts = tl.split('//');
  const hasBackLand = parts.slice(1).some((p) => /\bland\b/.test(p));
  if (!hasBackLand) return false;
  if (card.layout === 'modal_dfc') return true;
  const frontType = parts[0] || '';
  const text = (card.oracleText || '').toLowerCase();
  return !/\bbattle\b/.test(frontType) && !/\btransform\b|\bcraft with\b|\bconvert\b/.test(text);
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

  const isCommander = deck.format === 'Commander' || deck.format === 'Brawl' || deck.format === 'Oathbreaker';
  const safeMull = Math.min(isCommander ? 7 : 6, Math.max(0, mullCount));
  // Commander / multiplayer grants 1 free mulligan back to 7
  const effectivePenalty = isCommander ? Math.max(0, safeMull - 1) : safeMull;
  const drawSize = Math.min(expanded.length, Math.max(1, 7 - effectivePenalty));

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

  return {
    hand: expanded.slice(0, drawSize),
    library: expanded.slice(drawSize).map((x) => x.card),
    battlefield: [],
    graveyard: [],
    commandZone,
    mulligans: safeMull,
    turn: 1,
    landPlayedUidsThisTurn: [],
  };
}

export const DeckGoldfishTab: React.FC<{ deck: DeckRecord }> = ({ deck }) => {
  const addToast = useVaultStore((s) => s.addToast);
  const [sim, setSim] = useState<GoldfishState>(() => buildInitialState(deck, 0));

  const deckListSig = `${deck.id}|${deck.format}|${deck.commander?.name || ''}|${deck.partnerCommander?.name || ''}|${(deck.mainboard || [])
    .map((c) => `${c.name}:${c.qty || 1}`)
    .sort()
    .join('|')}`;
  const prevDeckListSigRef = useRef(deckListSig);

  useEffect(() => {
    if (prevDeckListSigRef.current === deckListSig) return;
    prevDeckListSigRef.current = deckListSig;
    setSim(buildInitialState(deck, 0));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [deckListSig]);

  const dealHand = (mullCount: number) => {
    setSim(buildInitialState(deck, mullCount));
  };

  const drawOne = () => {
    if (!sim.library.length) {
      addToast('Grimorio esaurito!', 'warning');
      return;
    }
    setSim((prev) => {
      if (!prev.library.length) return prev;
      const nextCard = prev.library[0];
      return {
        ...prev,
        library: prev.library.slice(1),
        hand: [
          ...prev.hand,
          { uid: `${nextCard.id}_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`, card: nextCard },
        ],
      };
    });
  };

  const nextTurn = () => {
    const isEmpty = !sim.library.length;
    setSim((prev) => {
      const untappedBf = prev.battlefield.map((p) => ({ ...p, tapped: false }));
      if (!prev.library.length) {
        return {
          ...prev,
          battlefield: untappedBf,
          turn: prev.turn + 1,
          landPlayedUidsThisTurn: [],
        };
      }
      const nextCard = prev.library[0];
      return {
        ...prev,
        battlefield: untappedBf,
        turn: prev.turn + 1,
        landPlayedUidsThisTurn: [],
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

  const playFromHand = (uid: string, forceLand = false) => {
    const entrySnapshot = sim.hand.find((x) => x.uid === uid);
    if (!entrySnapshot) return;
    let toastPayload: { message: string; type: 'warning' | 'info' } | null = null;

    setSim((prev) => {
      const entry = prev.hand.find((x) => x.uid === uid);
      if (!entry) return prev;
      const asLand = forceLand || isLandCard(entry.card.typeLine);
      const typeLabel = getPrimaryCardTypeLabel(entry.card.typeLine);
      if (asLand && prev.landPlayedUidsThisTurn.length > 0) {
        toastPayload = {
          message: 'Nota: hai già giocato una terra in questo turno!',
          type: 'warning',
        };
      } else if (!asLand && (typeLabel === 'Istantanei' || typeLabel === 'Stregonerie')) {
        toastPayload = {
          message: `Lanciata "${entry.card.name}" → Cimitero`,
          type: 'info',
        };
      }
      const nextLandUids = asLand ? [...prev.landPlayedUidsThisTurn, entry.uid] : prev.landPlayedUidsThisTurn;
      const nextHand = prev.hand.filter((x) => x.uid !== uid);
      if (!asLand && (typeLabel === 'Istantanei' || typeLabel === 'Stregonerie')) {
        return {
          ...prev,
          hand: nextHand,
          graveyard: [entry, ...prev.graveyard],
          landPlayedUidsThisTurn: nextLandUids,
        };
      }
      return {
        ...prev,
        hand: nextHand,
        battlefield: [
          ...prev.battlefield,
          { uid: entry.uid, card: entry.card, tapped: false, playedAsLand: asLand },
        ],
        landPlayedUidsThisTurn: nextLandUids,
      };
    });

    queueMicrotask(() => {
      if (toastPayload) addToast(toastPayload.message, toastPayload.type);
    });
  };

  const castFromCommandZone = (uid: string) => {
    setSim((prev) => {
      const cmd = prev.commandZone.find((c) => c.uid === uid);
      if (!cmd) return prev;
      return {
        ...prev,
        commandZone: prev.commandZone.filter((c) => c.uid !== uid),
        battlefield: [
          ...prev.battlefield,
          { uid: cmd.uid, card: cmd.card, isCommander: true, tapped: false, playedAsLand: false },
        ],
      };
    });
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
      const nextLandUids = prev.landPlayedUidsThisTurn.filter((id) => id !== uid);
      if (target.isCommander) {
        return {
          ...prev,
          battlefield: nextBf,
          commandZone: [...prev.commandZone, { uid: target.uid, card: target.card, isCommander: true }],
        };
      }
      return {
        ...prev,
        battlefield: nextBf,
        hand: [...prev.hand, { uid: target.uid, card: target.card }],
        landPlayedUidsThisTurn: nextLandUids,
      };
    });
  };

  const sendToGraveyard = (uid: string) => {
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
      return {
        ...prev,
        battlefield: nextBf,
        graveyard: [{ uid: target.uid, card: target.card }, ...prev.graveyard],
      };
    });
  };

  const { library, hand, battlefield, graveyard, commandZone, mulligans, turn } = sim;
  const isCommanderFormat =
    deck.format === 'Commander' || deck.format === 'Brawl' || deck.format === 'Oathbreaker';
  const landsOnBoard = battlefield.filter((p) => p.playedAsLand).length;
  const nonLandsOnBoard = battlefield.length - landsOnBoard;
  const landsInHand = hand.filter((h) => isLandCard(h.card.typeLine) || isMdfcLand(h.card)).length;
  const spellsInHand = hand.length - landsInHand;
  const totalDeckPool = library.length + hand.length + battlefield.length + graveyard.length;
  const maxMulligans = isCommanderFormat ? 7 : 6;
  const nextPenalty = isCommanderFormat ? Math.max(0, mulligans) : mulligans + 1;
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
              onClick={nextTurn}
              className="px-3.5 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white font-semibold flex items-center gap-1.5 cursor-pointer"
            >
              <SkipForward className="w-3.5 h-3.5" /> Turno Successivo
            </button>
            <button
              type="button"
              onClick={drawOne}
              className="px-3 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 font-semibold flex items-center gap-1 cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" /> Pesca Carta
            </button>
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
              {isCommanderFormat && mulligans === 0
                ? 'Mulligan Gratis (a 7)'
                : `Mulligan (a ${nextMullSize})`}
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

      {/* Command Zone */}
      {commandZone.length > 0 && (
        <section className="vault-panel rounded-2xl p-4 border border-amber-500/30 space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-xs font-bold uppercase text-amber-300 flex items-center gap-1.5">
              <Crown className="w-3.5 h-3.5" /> Zona di Comando ({commandZone.length})
            </h3>
            <span className="text-[11px] text-slate-400">
              <span className="mobile-tablet:hidden">Clicca per lanciare il Comandante</span>
              <span className="hidden mobile-tablet:inline">Tocca per lanciare il Comandante</span>
            </span>
          </div>
          <div className="flex flex-wrap gap-2.5">
            {commandZone.map(({ uid, card }) => (
              <button
                key={uid}
                type="button"
                onClick={() => castFromCommandZone(uid)}
                className="w-28 group text-left rounded-xl bg-amber-500/10 border border-amber-400/40 hover:border-amber-300 p-1.5 transition flex flex-col gap-1 cursor-pointer"
              >
                <img
                  src={getCardImageUrl(card)}
                  alt={card.name}
                  onError={(e) => handleCardImgError(e, card.name, card.scryfallId)}
                  className="w-full aspect-[5/7] object-cover rounded-lg group-hover:scale-[1.03] transition"
                />
                <span className="text-[10px] font-semibold text-amber-100 truncate w-full text-center">
                  {card.name}
                </span>
              </button>
            ))}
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
            <span className="mobile-tablet:hidden">Clicca una carta per giocarla</span>
            <span className="hidden mobile-tablet:inline">Tocca una carta per giocarla</span>
          </span>
        </div>
        <div className="grid grid-cols-2 sm:grid-cols-4 md:grid-cols-7 max-lg:md:grid-cols-4 gap-2.5">
          {hand.map(({ uid, card }) => {
            const mdfc = isMdfcLand(card);
            return (
              <div
                key={uid}
                className="group rounded-xl bg-slate-900/80 border border-slate-800 hover:border-indigo-400 p-1.5 transition flex flex-col gap-1"
              >
                <button
                  type="button"
                  onClick={() => playFromHand(uid, false)}
                  className="text-left flex flex-col gap-1 cursor-pointer"
                >
                  <img
                    src={getCardImageUrl(card)}
                    alt={card.name}
                    onError={(e) => handleCardImgError(e, card.name, card.scryfallId)}
                    className="w-full aspect-[5/7] object-cover rounded-lg group-hover:scale-[1.03] transition"
                  />
                  <span className="text-[10px] font-semibold text-slate-200 truncate w-full text-center">
                    {card.name}
                  </span>
                </button>
                {mdfc && (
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
                  {!perm.isCommander && (
                    <button
                      type="button"
                      aria-label="Manda al Cimitero"
                      title="Manda al Cimitero"
                      onClick={() => sendToGraveyard(perm.uid)}
                      className="p-1 mobile-tablet:p-2 rounded-md bg-black/80 text-purple-300 hover:text-white cursor-pointer"
                    >
                      <Skull className="w-3 h-3 mobile-tablet:w-3.5 mobile-tablet:h-3.5" />
                    </button>
                  )}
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

import React, { useEffect, useState } from 'react';
import { Plus, RefreshCw, SkipForward, RotateCcw, Undo2 } from 'lucide-react';
import type { DeckCard, DeckRecord } from '../types/mtg';
import {
  getCardImageUrl,
  getPrimaryCardTypeLabel,
  handleCardImgError,
  isLandCard,
} from '../lib/mtgUtils';
import { useVaultStore } from '../store/useVaultStore';

interface GoldfishPermanent {
  uid: string;
  card: DeckCard;
  tapped: boolean;
}

export const DeckGoldfishTab: React.FC<{ deck: DeckRecord }> = ({ deck }) => {
  const addToast = useVaultStore((s) => s.addToast);

  const [library, setLibrary] = useState<DeckCard[]>([]);
  const [hand, setHand] = useState<Array<{ uid: string; card: DeckCard }>>([]);
  const [battlefield, setBattlefield] = useState<GoldfishPermanent[]>([]);
  const [graveyard, setGraveyard] = useState<Array<{ uid: string; card: DeckCard }>>([]);
  const [mulligans, setMulligans] = useState(0);
  const [turn, setTurn] = useState(1);
  const [landPlayedThisTurn, setLandPlayedThisTurn] = useState(false);

  const dealHand = (mullCount: number) => {
    const expanded: Array<{ uid: string; card: DeckCard }> = [];
    for (const c of deck.mainboard) {
      for (let i = 0; i < (c.qty || 1); i++) {
        expanded.push({ uid: `${c.id}_${i}_${Math.random().toString(36).slice(2, 6)}`, card: c });
      }
    }
    for (let i = expanded.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [expanded[i], expanded[j]] = [expanded[j], expanded[i]];
    }
    const drawSize = Math.max(1, 7 - mullCount);
    setHand(expanded.slice(0, drawSize));
    setLibrary(expanded.slice(drawSize).map((x) => x.card));
    setBattlefield([]);
    setGraveyard([]);
    setMulligans(mullCount);
    setTurn(1);
    setLandPlayedThisTurn(false);
  };

  useEffect(() => {
    dealHand(0);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [deck.id]);

  const drawOne = () => {
    if (!library.length) {
      addToast('Grimorio esaurito!', 'warning');
      return;
    }
    const nextCard = library[0];
    setHand((h) => [...h, { uid: `${nextCard.id}_${Date.now()}_${Math.random()}`, card: nextCard }]);
    setLibrary((lib) => lib.slice(1));
  };

  const nextTurn = () => {
    setBattlefield((bf) => bf.map((p) => ({ ...p, tapped: false })));
    setTurn((t) => t + 1);
    setLandPlayedThisTurn(false);
    drawOne();
  };

  const playFromHand = (uid: string) => {
    const entry = hand.find((x) => x.uid === uid);
    if (!entry) return;
    const typeLabel = getPrimaryCardTypeLabel(entry.card.typeLine);

    if (isLandCard(entry.card.typeLine)) {
      if (landPlayedThisTurn) {
        addToast('Nota: hai già giocato una terra in questo turno!', 'warning');
      }
      setLandPlayedThisTurn(true);
    }

    setHand((h) => h.filter((x) => x.uid !== uid));

    if (typeLabel === 'Istantanei' || typeLabel === 'Stregonerie') {
      setGraveyard((g) => [entry, ...g]);
      addToast(`Lanciata "${entry.card.name}" → Cimitero`, 'info');
    } else {
      setBattlefield((bf) => [...bf, { uid: entry.uid, card: entry.card, tapped: false }]);
    }
  };

  const toggleTap = (uid: string) => {
    setBattlefield((bf) =>
      bf.map((p) => (p.uid === uid ? { ...p, tapped: !p.tapped } : p))
    );
  };

  const returnToHand = (uid: string) => {
    const target = battlefield.find((p) => p.uid === uid);
    if (!target) return;
    setBattlefield((bf) => bf.filter((p) => p.uid !== uid));
    setHand((h) => [...h, { uid: target.uid, card: target.card }]);
  };

  const landsOnBoard = battlefield.filter((p) => isLandCard(p.card.typeLine)).length;
  const nonLandsOnBoard = battlefield.length - landsOnBoard;
  const landsInHand = hand.filter((h) => isLandCard(h.card.typeLine)).length;
  const spellsInHand = hand.length - landsInHand;
  const nextMullSize = Math.max(1, 7 - (mulligans + 1));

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
              onClick={() => setBattlefield((bf) => bf.map((p) => ({ ...p, tapped: false })))}
              className="px-3 py-2 rounded-xl bg-emerald-600/20 hover:bg-emerald-600/35 border border-emerald-500/35 text-emerald-200 font-semibold flex items-center gap-1 cursor-pointer"
            >
              <RotateCcw className="w-3.5 h-3.5" /> STAPPA Tutto
            </button>
            <button
              type="button"
              onClick={() => dealHand(mulligans + 1)}
              className="px-3 py-2 rounded-xl bg-amber-500/20 hover:bg-amber-500/30 border border-amber-500/40 text-amber-200 font-semibold cursor-pointer"
            >
              Mulligan (a {nextMullSize})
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

      {/* Hand */}
      <section className="vault-panel rounded-2xl p-4 space-y-2.5">
        <div className="flex items-center justify-between">
          <h3 className="text-xs font-bold uppercase text-indigo-300">
            🖐️ Mano ({hand.length}) — {landsInHand} terre, {spellsInHand} magie
          </h3>
          <span className="text-[11px] text-slate-400">Clicca una carta per giocarla</span>
        </div>
        <div className="grid grid-cols-2 sm:grid-cols-4 md:grid-cols-7 gap-2.5">
          {hand.map(({ uid, card }) => (
            <button
              key={uid}
              type="button"
              onClick={() => playFromHand(uid)}
              className="group text-left rounded-xl bg-slate-900/80 border border-slate-800 hover:border-indigo-400 p-1.5 transition flex flex-col gap-1 cursor-pointer"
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
          ))}
        </div>
      </section>

      {/* Battlefield */}
      <section className="vault-panel rounded-2xl p-4 space-y-2.5">
        <div className="flex items-center justify-between">
          <h3 className="text-xs font-bold uppercase text-emerald-300">
            ⚔️ Campo di Battaglia ({battlefield.length})
          </h3>
          <span className="text-[11px] text-slate-400">Clicca un permanente per TAP/UNTAP</span>
        </div>
        {battlefield.length === 0 ? (
          <p className="text-xs text-slate-500 py-5 text-center">
            Nessun permanente in campo. Clicca le carte in mano per calare terre e magie.
          </p>
        ) : (
          <div className="grid grid-cols-3 sm:grid-cols-5 md:grid-cols-8 gap-3">
            {battlefield.map((perm) => (
              <div key={perm.uid} className="relative group flex flex-col gap-1 items-center">
                <button
                  type="button"
                  onClick={() => toggleTap(perm.uid)}
                  className={`w-full rounded-xl overflow-hidden border transition duration-200 cursor-pointer ${
                    perm.tapped
                      ? 'rotate-12 opacity-60 border-amber-400/60 scale-95'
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
                <button
                  type="button"
                  title="Riprendi in mano"
                  onClick={() => returnToHand(perm.uid)}
                  className="absolute top-1 right-1 p-1 rounded-md bg-black/80 text-slate-200 hover:text-white opacity-0 group-hover:opacity-100 transition cursor-pointer"
                >
                  <Undo2 className="w-3 h-3" />
                </button>
                <span className="text-[10px] text-slate-300 truncate w-full text-center">
                  {perm.tapped ? '↻ ' : ''}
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

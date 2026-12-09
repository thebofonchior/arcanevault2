import React, { useEffect, useRef, useState } from 'react';
import {
  X,
  Dices,
  Coins,
  Users,
  Search,
  Loader2,
  Trophy,
  Save,
  RotateCw,
  Check,
} from 'lucide-react';
import type { MatchHistoryEntry, MatchHistoryPlayer } from '../types/mtg';
import {
  extractScryfallBackImage,
  extractScryfallImage,
  extractScryfallManaCost,
  extractScryfallOracleText,
  isAbortError,
  searchCardsByName,
  type ScryfallCard,
} from '../lib/scryfall';
import { getFallbackCardSvg, handleCardImgError } from '../lib/mtgUtils';
import { useDeviceMode } from '../lib/useDeviceMode';
import { useModalFocusTrap } from '../lib/useModalFocusTrap';
import { ManaCost } from './ManaSymbol';
import { CardRulingsPanel } from './CardRulingsPanel';

export interface SimpleTablePlayer {
  id: string;
  name: string;
  color: string;
  deckId?: string;
  deckName?: string;
  life: number;
  eliminated: boolean;
}

/* ============================================================
 * 1. Tabletop Dice, Coin Flip & First Player Picker Modal
 * ============================================================ */
export const TabletopToolsModal: React.FC<{
  open: boolean;
  players: SimpleTablePlayer[];
  onClose: () => void;
  onSelectFirstPlayer: (playerIndex: number) => void;
}> = ({ open, players, onClose, onSelectFirstPlayer }) => {
  const [tab, setTab] = useState<'dice' | 'coin' | 'starter'>('dice');
  const [lastRoll, setLastRoll] = useState<{ label: string; value: number; max: number } | null>(null);
  const [rollHistory, setRollHistory] = useState<string[]>([]);
  const [highRolls, setHighRolls] = useState<Array<{ id: string; name: string; color: string; val: number }>>([]);
  const [coinResults, setCoinResults] = useState<Array<'Testa' | 'Croce'>>([]);
  const [chosenStarterIdx, setChosenStarterIdx] = useState<number | null>(null);
  const { isMobileOrTablet } = useDeviceMode();
  const panelRef = useRef<HTMLDivElement | null>(null);
  useModalFocusTrap(open, panelRef);

  useEffect(() => {
    if (!open) {
      setHighRolls([]);
      setChosenStarterIdx(null);
      return;
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open) return null;

  const rollDie = (sides: number) => {
    const val = Math.floor(Math.random() * sides) + 1;
    setLastRoll({ label: `d${sides}`, value: val, max: sides });
    setRollHistory((prev) => [`d${sides} → ${val}`, ...prev].slice(0, 12));
  };

  const rollHighRollAll = () => {
    if (!players.length) return;
    const results = players.map((p) => ({
      id: p.id,
      name: p.name,
      color: p.color,
      val: Math.floor(Math.random() * 20) + 1,
    }));
    setHighRolls(results);
    const top = Math.max(...results.map((r) => r.val));
    const winners = results.filter((r) => r.val === top).map((r) => r.name);
    setRollHistory((prev) => [`High Roll d20 → ${winners.join(' & ')} (${top})`, ...prev].slice(0, 12));
  };

  const flipCoins = (count: number) => {
    const res: Array<'Testa' | 'Croce'> = Array.from({ length: count }, () =>
      Math.random() < 0.5 ? 'Testa' : 'Croce'
    );
    setCoinResults(res);
    const heads = res.filter((x) => x === 'Testa').length;
    setRollHistory((prev) =>
      [
        count === 1 ? `Moneta → ${res[0]}` : `${count} Monete → ${heads} Testa, ${count - heads} Croce`,
        ...prev,
      ].slice(0, 12)
    );
  };

  const pickRandomStarter = () => {
    if (!players.length) return;
    const idx = Math.floor(Math.random() * players.length);
    setChosenStarterIdx(idx);
    onSelectFirstPlayer(idx);
    setRollHistory((prev) => [`Primo Giocatore → ${players[idx].name}`, ...prev].slice(0, 12));
  };

  const maxHighRoll = highRolls.length ? Math.max(...highRolls.map((r) => r.val)) : 0;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Strumenti da Tavolo"
      onClick={(e) => {
        if (e.target === e.currentTarget && isMobileOrTablet) onClose();
      }}
      className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-4 av-modal-backdrop"
    >
      <div ref={panelRef} className="vault-panel w-full max-w-lg rounded-2xl p-5 space-y-4 shadow-2xl av-modal-panel">
        <div className="flex items-center justify-between gap-2 border-b border-slate-800 pb-3">
          <h2 className="font-display text-lg font-bold text-white flex items-center gap-2 min-w-0">
            <Dices className="w-5 h-5 text-indigo-400 shrink-0" /> Strumenti da Tavolo
          </h2>
          <button
            type="button"
            aria-label="Chiudi"
            onClick={onClose}
            className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-white/10 cursor-pointer av-modal-close shrink-0"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="grid grid-cols-3 gap-1.5 p-1 rounded-xl bg-slate-900/90 border border-slate-800 text-xs">
          <button
            type="button"
            onClick={() => setTab('dice')}
            className={`py-2 rounded-lg font-semibold flex items-center justify-center gap-1.5 cursor-pointer ${
              tab === 'dice' ? 'bg-indigo-600 text-white' : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            <Dices className="w-3.5 h-3.5" /> Dadi
          </button>
          <button
            type="button"
            onClick={() => setTab('coin')}
            className={`py-2 rounded-lg font-semibold flex items-center justify-center gap-1.5 cursor-pointer ${
              tab === 'coin' ? 'bg-amber-600 text-white' : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            <Coins className="w-3.5 h-3.5" /> Moneta
          </button>
          <button
            type="button"
            onClick={() => setTab('starter')}
            className={`py-2 rounded-lg font-semibold flex items-center justify-center gap-1.5 cursor-pointer ${
              tab === 'starter' ? 'bg-emerald-600 text-white' : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            <Users className="w-3.5 h-3.5" /> Chi Inizia?
          </button>
        </div>

        {tab === 'dice' && (
          <div className="space-y-4">
            <div className="grid grid-cols-5 gap-2">
              {[4, 6, 8, 12, 20].map((sides) => (
                <button
                  key={sides}
                  type="button"
                  onClick={() => rollDie(sides)}
                  className="py-3 rounded-xl bg-slate-900 hover:bg-indigo-600/25 border border-slate-700 hover:border-indigo-400/50 text-sm font-bold text-white transition cursor-pointer"
                >
                  d{sides}
                </button>
              ))}
            </div>

            {lastRoll && (
              <div className="p-4 rounded-2xl bg-indigo-500/10 border border-indigo-400/30 text-center space-y-1">
                <div className="text-[11px] uppercase tracking-wider text-indigo-300 font-semibold">
                  Risultato {lastRoll.label}
                </div>
                <div className="font-display text-5xl font-black text-white">
                  {lastRoll.value}
                  {lastRoll.value === lastRoll.max && (
                    <span className="ml-2 text-base text-amber-300 align-middle">★ Critico!</span>
                  )}
                </div>
              </div>
            )}

            <div className="pt-2 border-t border-slate-800 space-y-2.5">
              <button
                type="button"
                onClick={rollHighRollAll}
                className="w-full py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-semibold cursor-pointer"
              >
                🎲 High Roll (d20 per tutti i giocatori)
              </button>
              {highRolls.length > 0 && (
                <div className="grid grid-cols-2 gap-2">
                  {highRolls.map((r) => {
                    const isWin = r.val === maxHighRoll;
                    return (
                      <div
                        key={r.id}
                        className={`px-3 py-2 rounded-xl border flex items-center justify-between text-xs ${
                          isWin
                            ? 'bg-emerald-500/15 border-emerald-400/45 text-emerald-100'
                            : 'bg-slate-900/80 border-slate-800 text-slate-300'
                        }`}
                      >
                        <span className="truncate font-semibold">{r.name}</span>
                        <span className="font-mono font-black text-base">
                          {r.val} {isWin ? '👑' : ''}
                        </span>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        )}

        {tab === 'coin' && (
          <div className="space-y-4">
            <div className="grid grid-cols-4 phone:grid-cols-2 gap-2">
              {[1, 2, 5, 10].map((n) => (
                <button
                  key={n}
                  type="button"
                  onClick={() => flipCoins(n)}
                  className="py-2.5 rounded-xl bg-amber-500/15 hover:bg-amber-500/25 border border-amber-500/35 text-amber-200 text-xs font-bold cursor-pointer"
                >
                  {n === 1 ? '🪙 1 Moneta' : `🪙 ${n}x`}
                </button>
              ))}
            </div>

            {coinResults.length > 0 && (
              <div className="p-4 rounded-2xl bg-slate-900/90 border border-slate-800 space-y-3 text-center">
                <div className="flex items-center justify-center gap-4 text-sm font-bold">
                  <span className="text-amber-300">
                    Testa: {coinResults.filter((x) => x === 'Testa').length}
                  </span>
                  <span className="text-slate-600">•</span>
                  <span className="text-indigo-300">
                    Croce: {coinResults.filter((x) => x === 'Croce').length}
                  </span>
                </div>
                <div className="flex flex-wrap justify-center gap-1.5">
                  {coinResults.map((c, idx) => (
                    <span
                      key={idx}
                      className={`px-2.5 py-1 rounded-full text-xs font-bold border ${
                        c === 'Testa'
                          ? 'bg-amber-500/20 border-amber-400/40 text-amber-200'
                          : 'bg-indigo-500/20 border-indigo-400/40 text-indigo-200'
                      }`}
                    >
                      {c}
                    </span>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}

        {tab === 'starter' && (
          <div className="space-y-4 text-center">
            <button
              type="button"
              onClick={pickRandomStarter}
              className="w-full py-3 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-sm font-bold shadow-lg shadow-emerald-600/20 cursor-pointer"
            >
              🎯 Estrai Primo Giocatore Casuale
            </button>

            {chosenStarterIdx !== null && players[chosenStarterIdx] && (
              <div className="p-5 rounded-2xl bg-emerald-500/15 border border-emerald-400/40 space-y-1">
                <div className="text-[11px] uppercase tracking-wider text-emerald-300 font-semibold">
                  Inizia la partita
                </div>
                <div className="font-display text-2xl font-black text-white">
                  👑 {players[chosenStarterIdx].name}
                </div>
                <p className="text-[11px] text-emerald-200/80">
                  Evidenziato automaticamente come giocatore attivo sul tavolo.
                </p>
              </div>
            )}
          </div>
        )}

        {rollHistory.length > 0 && (
          <div className="pt-2 border-t border-slate-800 space-y-1.5">
            <div className="text-[10px] uppercase tracking-wider text-slate-500 font-semibold">
              Ultimi lanci
            </div>
            <div className="flex flex-wrap gap-1.5">
              {rollHistory.map((h, i) => (
                <span
                  key={i}
                  className="px-2 py-0.5 rounded bg-slate-900 border border-slate-800 text-[11px] font-mono text-slate-300"
                >
                  {h}
                </span>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  );
};

/* ============================================================
 * 2. Quick In-Game Card & Official Rulings Lookup Modal
 * ============================================================ */
export const QuickCardLookupModal: React.FC<{
  open: boolean;
  onClose: () => void;
}> = ({ open, onClose }) => {
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<ScryfallCard[]>([]);
  const [loading, setLoading] = useState(false);
  const [searched, setSearched] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [selected, setSelected] = useState<ScryfallCard | null>(null);
  const [flipped, setFlipped] = useState(false);
  const { isMobileOrTablet, isTouchDevice } = useDeviceMode();
  const panelRef = useRef<HTMLDivElement | null>(null);
  useModalFocusTrap(open, panelRef);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  useEffect(() => {
    if (!open) {
      setQuery('');
      setResults([]);
      setSelected(null);
      setFlipped(false);
      setLoading(false);
      setSearched(false);
      setSearchError(null);
      return;
    }
    const q = query.trim();
    if (q.length < 2) {
      setResults([]);
      setLoading(false);
      setSearched(false);
      setSearchError(null);
      return;
    }
    let alive = true;
    const controller = new AbortController();
    const timer = setTimeout(async () => {
      setLoading(true);
      setSearchError(null);
      try {
        const list = await searchCardsByName(q, {
          extraFilter: 'game:paper',
          limit: 12,
          includeMultilingual: true,
          signal: controller.signal,
        });
        if (alive) {
          setResults(list);
          setSearched(true);
        }
      } catch (err) {
        if (!alive || isAbortError(err)) return;
        setResults([]);
        setSearched(true);
        setSearchError((err as Error).message || 'Impossibile interrogare Scryfall.');
      } finally {
        if (alive) setLoading(false);
      }
    }, 320);
    return () => {
      alive = false;
      clearTimeout(timer);
      controller.abort();
    };
  }, [query, open]);

  if (!open) return null;

  const backImg = selected ? extractScryfallBackImage(selected) : undefined;
  const shownImg = selected
    ? flipped && backImg
      ? backImg
      : extractScryfallImage(selected, 'normal') || getFallbackCardSvg(selected.name)
    : '';
  const oracleText = selected ? extractScryfallOracleText(selected) : '';

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Ricerca Rapida Carte e Ruling"
      onClick={(e) => {
        if (e.target === e.currentTarget && isMobileOrTablet) onClose();
      }}
      className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-3 sm:p-4 av-modal-backdrop"
    >
      <div ref={panelRef} className="vault-panel w-full max-w-3xl max-h-[90vh] rounded-2xl overflow-hidden flex flex-col shadow-2xl av-modal-shell">
        <div className="px-5 py-4 phone:px-4 phone:py-3 border-b border-slate-800 flex items-center justify-between gap-3 shrink-0">
          <div className="min-w-0">
            <h2 className="font-display text-lg phone:text-base font-bold text-white">
              📜 Ricerca Rapida Carte &amp; Ruling al Tavolo
            </h2>
            <p className="text-[11px] text-slate-400">
              Cerca in italiano o inglese per consultare testo Oracle e Ruling ufficiali senza uscire dalla partita.
            </p>
          </div>
          <button
            type="button"
            aria-label="Chiudi"
            onClick={onClose}
            className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-white/10 cursor-pointer av-modal-close shrink-0"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="p-4 phone:p-3 border-b border-slate-800 shrink-0">
          <div className="relative">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              autoFocus={!isTouchDevice}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Es. Rhystic Study, Spighe in Vomeri, Humility, Blood Moon..."
              className="w-full pl-9 pr-10 py-2.5 rounded-xl bg-slate-900 border border-slate-700 focus:border-indigo-500 focus:outline-none text-sm text-white"
            />
            {loading && (
              <Loader2 className="w-4 h-4 animate-spin text-indigo-400 absolute right-3 top-1/2 -translate-y-1/2" />
            )}
          </div>

          {searchError && (
            <div className="mt-2 px-3 py-1.5 rounded-lg bg-rose-500/15 border border-rose-500/35 text-xs text-rose-200">
              {searchError}
            </div>
          )}

          {!loading && !searchError && searched && results.length === 0 && (
            <div className="mt-2 text-xs text-slate-400">
              Nessuna carta trovata per &ldquo;{query.trim()}&rdquo;.
            </div>
          )}

          {results.length > 0 && (
            <div className="mt-2.5 flex flex-wrap gap-1.5 max-h-28 overflow-y-auto phone:flex-nowrap phone:overflow-x-auto phone:max-h-none av-scroll-tabs">
              {results.map((c) => {
                const active = selected?.id === c.id;
                return (
                  <button
                    key={c.id}
                    type="button"
                    onClick={() => {
                      setSelected(c);
                      setFlipped(false);
                    }}
                    className={`px-2.5 py-1 rounded-lg text-xs border flex items-center gap-1.5 transition cursor-pointer ${
                      active
                        ? 'bg-indigo-600 border-indigo-400 text-white font-semibold'
                        : 'bg-slate-900/90 border-slate-800 hover:border-indigo-500/40 text-slate-200'
                    }`}
                  >
                    <span>{c.printed_name || c.name}</span>
                    <ManaCost cost={extractScryfallManaCost(c)} size="xs" />
                  </button>
                );
              })}
            </div>
          )}
        </div>

        <div className="p-5 phone:p-4 phone:pb-[max(1.25rem,env(safe-area-inset-bottom,0px))] overflow-y-auto flex-1">
          {!selected ? (
            <div className="py-12 text-center text-sm text-slate-500 space-y-1">
              <p className="text-slate-300 font-medium">Digita il nome di una carta per consultare Oracle e Ruling</p>
              <p className="text-xs">La partita in corso resta intatta in background.</p>
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-[210px_1fr] gap-5">
              <div className="flex flex-col items-center gap-2">
                <img
                  key={shownImg}
                  src={shownImg}
                  alt={selected.name}
                  onError={(e) => handleCardImgError(e, selected.name, selected.id)}
                  className="w-full max-w-[210px] phone:max-w-[150px] aspect-[5/7] object-cover rounded-xl shadow-2xl"
                />
                {backImg && (
                  <button
                    type="button"
                    onClick={() => setFlipped((f) => !f)}
                    className="w-full py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs text-slate-200 flex items-center justify-center gap-1 cursor-pointer"
                  >
                    <RotateCw className="w-3.5 h-3.5" /> Gira Carta
                  </button>
                )}
                <div className="w-full text-center text-[11px] text-slate-400">
                  <div className="font-bold text-white">{selected.printed_name || selected.name}</div>
                  <div>{selected.type_line}</div>
                  <div className="mt-1 flex justify-center">
                    <ManaCost cost={extractScryfallManaCost(selected)} size="sm" />
                  </div>
                </div>
              </div>

              <div className="min-w-0">
                <CardRulingsPanel
                  key={selected.id}
                  scryfallId={selected.id}
                  cardName={selected.name}
                  oracleText={oracleText}
                  active={Boolean(selected)}
                />
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

/* ============================================================
 * 3. Save Match Result to Vault Match History Modal
 * ============================================================ */
export const SaveMatchModal: React.FC<{
  open: boolean;
  formatLabel: string;
  players: SimpleTablePlayer[];
  turns: number;
  durationSeconds: number;
  onClose: () => void;
  onSave: (entry: Omit<MatchHistoryEntry, 'id'>) => Promise<void>;
}> = ({ open, formatLabel, players, turns, durationSeconds, onClose, onSave }) => {
  const [winnerId, setWinnerId] = useState('');
  const [notes, setNotes] = useState('');
  const [saving, setSaving] = useState(false);

  const [saveError, setSaveError] = useState<string | null>(null);
  const { isMobileOrTablet } = useDeviceMode();
  const panelRef = useRef<HTMLDivElement | null>(null);
  useModalFocusTrap(open, panelRef);

  useEffect(() => {
    if (!open || !players.length) return;
    const alive = players.filter((p) => !p.eliminated);
    const pool = alive.length > 0 ? alive : players;
    const best =
      alive.length === 1
        ? alive[0]
        : [...pool].sort((a, b) => b.life - a.life)[0];
    setWinnerId(best?.id || players[0].id);
    setNotes('');
    setSaveError(null);
    // Initialize only when modal opens so live match timer ticks never wipe user input
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !saving) onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, saving, onClose]);

  if (!open) return null;

  const winner = players.find((p) => p.id === winnerId) || players[0];

  const handleConfirm = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!winner || saving) return;
    setSaving(true);
    setSaveError(null);
    try {
      const mappedPlayers: MatchHistoryPlayer[] = players.map((p) => ({
        name: p.name,
        deckId: p.deckId,
        deckName: p.deckName,
        finalLife: p.life,
        eliminated: p.eliminated,
      }));
      await onSave({
        date: Date.now(),
        format: formatLabel,
        players: mappedPlayers,
        winnerName: winner.name,
        winnerDeckId: winner.deckId,
        winnerDeckName: winner.deckName,
        turns,
        durationSeconds,
        notes: notes.trim() || undefined,
      });
      onClose();
    } catch (err) {
      setSaveError((err as Error).message || 'Errore durante il salvataggio della partita.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Registra Esito Partita"
      onClick={(e) => {
        if (e.target === e.currentTarget && isMobileOrTablet && !saving) onClose();
      }}
      className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-4 av-modal-backdrop"
    >
      <div ref={panelRef} className="vault-panel w-full max-w-md rounded-2xl p-5 space-y-4 shadow-2xl av-modal-panel">
        <div className="flex items-center justify-between gap-2 border-b border-slate-800 pb-3">
          <h2 className="font-display text-lg font-bold text-white flex items-center gap-2 min-w-0">
            <Trophy className="w-5 h-5 text-amber-400 shrink-0" /> Registra Esito Partita
          </h2>
          <button
            type="button"
            aria-label="Chiudi"
            disabled={saving}
            onClick={onClose}
            className="p-1.5 rounded-lg text-slate-400 hover:text-white cursor-pointer disabled:opacity-40 av-modal-close shrink-0"
          >
            <X className="w-4 h-4 mobile-tablet:w-5 mobile-tablet:h-5" />
          </button>
        </div>

        <form onSubmit={handleConfirm} className="space-y-4 text-xs">
          <div className="flex flex-wrap gap-2 text-[11px] text-slate-300">
            <span className="px-2.5 py-1 rounded-lg bg-slate-900 border border-slate-800">
              Formato: <strong className="text-white">{formatLabel}</strong>
            </span>
            <span className="px-2.5 py-1 rounded-lg bg-slate-900 border border-slate-800">
              Turni: <strong className="text-white">{turns}</strong>
            </span>
            <span className="px-2.5 py-1 rounded-lg bg-slate-900 border border-slate-800">
              Durata:{' '}
              <strong className="text-white">
                {Math.floor(durationSeconds / 60)}m {durationSeconds % 60}s
              </strong>
            </span>
          </div>

          <div className="space-y-1.5">
            <label className="block text-slate-400 font-semibold">Chi ha vinto la partita?</label>
            <div className="space-y-1.5">
              {players.map((p) => {
                const isSel = p.id === winner?.id;
                return (
                  <button
                    key={p.id}
                    type="button"
                    disabled={saving}
                    onClick={() => setWinnerId(p.id)}
                    className={`w-full px-3 py-2.5 rounded-xl border flex items-center justify-between text-left transition cursor-pointer disabled:opacity-60 ${
                      isSel
                        ? 'bg-amber-500/15 border-amber-400/50 text-amber-100'
                        : 'bg-slate-900/80 border-slate-800 hover:border-slate-700 text-slate-300'
                    }`}
                  >
                    <div className="min-w-0">
                      <div className="font-semibold flex items-center gap-1.5">
                        {isSel && <Check className="w-3.5 h-3.5 text-amber-300" />}
                        <span className="truncate">{p.name}</span>
                      </div>
                      {p.deckName && (
                        <div className="text-[10px] text-slate-400 truncate">🃏 {p.deckName}</div>
                      )}
                    </div>
                    <span className="font-mono font-bold text-slate-200 shrink-0 ml-2">
                      ❤️ {p.life}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>

          <div>
            <label className="block text-slate-400 mb-1">Note serata / Carta MVP (opzionale)</label>
            <textarea
              rows={2}
              maxLength={500}
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="Es. Chiusa di turno 7 con combo Quirion Ranger + Ashaya..."
              className="w-full px-3 py-2 rounded-xl bg-slate-900 border border-slate-700 text-xs text-white"
            />
          </div>

          {saveError && (
            <div className="p-2.5 rounded-xl bg-rose-500/15 border border-rose-500/40 text-xs text-rose-200">
              {saveError}
            </div>
          )}

          <div className="flex flex-wrap justify-end gap-2 pt-2 border-t border-slate-800 av-modal-footer">
            <button
              type="button"
              disabled={saving}
              onClick={onClose}
              className="px-3.5 py-2 rounded-xl bg-slate-800 text-slate-300 cursor-pointer disabled:opacity-40"
            >
              Annulla
            </button>
            <button
              type="submit"
              disabled={saving}
              className="px-4 py-2 rounded-xl bg-amber-600 hover:bg-amber-500 text-white font-semibold flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
            >
              <Save className="w-3.5 h-3.5" /> {saving ? 'Salvataggio...' : 'Salva nello Storico'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};

import React, { useEffect, useId, useMemo, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  Check,
  Coins,
  Crown,
  Dices,
  Eye,
  Flame,
  FlipHorizontal2,
  Hand,
  Layers,
  Loader2,
  Minus,
  Plus,
  Radiation,
  RotateCcw,
  Search,
  Shuffle,
  Skull,
  Sparkles,
  Target,
  Trophy,
  X,
  Zap,
} from 'lucide-react';
import { FocusTrapDialog } from '../FocusTrapDialog';
import { ManaCost, ManaPip, OracleText } from '../ManaSymbol';
import { getCardImageUrl, handleCardImgError, sanitizeScryfallImageUrl } from '../../lib/mtgUtils';
import {
  ARENA_KEYWORD_LABELS,
  ARENA_TOKEN_PRESETS,
  extractCardKeywords,
  getPermanentEffectiveStats,
  searchScryfallTokens,
  type ScryfallTokenSearchResult,
} from '../../lib/arenaEngine';
import { MtgCardBack, MtgCustomTokenFallback } from './MtgCardBack';
import type {
  ArenaActionPayload,
  ArenaCardInstance,
  ArenaPendingReveal,
  ArenaPermanent,
  ArenaPlayerState,
  ArenaProjectedState,
} from '../../types/arena';
import type { MatchHistoryEntry } from '../../types/mtg';

// ============================================================
// 1. SCRY / SURVEIL / LOOK TOP MODAL
// ============================================================
export const ArenaScryModal: React.FC<{
  pending: ArenaPendingReveal;
  onResolve: (topUids: string[], bottomUids: string[], graveyardUids: string[]) => void;
  onCancel: () => void;
}> = ({ pending, onResolve, onCancel }) => {
  const titleId = useId();
  const isSurveil = pending.mode === 'surveil';
  const [buckets, setBuckets] = useState<Record<string, 'top' | 'bottom' | 'graveyard'>>(() => {
    const init: Record<string, 'top' | 'bottom' | 'graveyard'> = {};
    for (const c of pending.cards) init[c.uid] = 'top';
    return init;
  });
  const [order, setOrder] = useState<string[]>(() => pending.cards.map((c) => c.uid));

  const cardByUid = useMemo(() => new Map(pending.cards.map((c) => [c.uid, c])), [pending.cards]);

  const moveOrder = (uid: string, dir: -1 | 1) => {
    setOrder((prev) => {
      const idx = prev.indexOf(uid);
      if (idx === -1) return prev;
      const nextIdx = idx + dir;
      if (nextIdx < 0 || nextIdx >= prev.length) return prev;
      const copy = [...prev];
      [copy[idx], copy[nextIdx]] = [copy[nextIdx], copy[idx]];
      return copy;
    });
  };

  const handleConfirm = () => {
    const topUids = order.filter((id) => buckets[id] === 'top');
    const bottomUids = order.filter((id) => buckets[id] === 'bottom');
    const gyUids = order.filter((id) => buckets[id] === 'graveyard');
    onResolve(topUids, bottomUids, gyUids);
  };

  const title =
    pending.mode === 'surveil'
      ? `Sorvegliare ${pending.cards.length} (Surveil)`
      : pending.mode === 'look'
        ? `Prime ${pending.cards.length} carte del Grimorio`
        : `Profetizzare ${pending.cards.length} (Scry)`;

  return (
    <FocusTrapDialog
      open={true}
      onEscape={onCancel}
      aria-labelledby={titleId}
      className="fixed inset-0 z-[90] bg-black/80 backdrop-blur-sm flex items-center justify-center p-4"
    >
      <div className="w-full max-w-3xl max-h-[90vh] overflow-y-auto rounded-2xl vault-panel border border-indigo-500/40 p-5 space-y-4">
        <div className="flex items-center justify-between gap-2">
          <div>
            <h2 id={titleId} className="font-display text-lg font-bold text-white flex items-center gap-2">
              <Eye className="w-5 h-5 text-indigo-400" /> {title}
            </h2>
            <p className="text-xs text-slate-400">
              Solo tu puoi vedere queste carte. Scegli per ognuna se rimetterla in cima, in fondo
              {isSurveil ? ' o al cimitero' : ''}.
            </p>
          </div>
          <button
            type="button"
            onClick={onCancel}
            aria-label="Chiudi finestra Scry"
            className="p-2 rounded-xl text-slate-400 hover:text-white hover:bg-white/10 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-3">
          {order.map((uid, idx) => {
            const inst = cardByUid.get(uid);
            if (!inst) return null;
            const dest = buckets[uid] || 'top';
            return (
              <div
                key={uid}
                className={`rounded-xl p-2.5 border transition space-y-2 ${
                  dest === 'top'
                    ? 'bg-indigo-500/10 border-indigo-400/50'
                    : dest === 'bottom'
                      ? 'bg-amber-500/10 border-amber-400/50'
                      : 'bg-purple-500/10 border-purple-400/50'
                }`}
              >
                <div className="flex items-center justify-between text-[11px] text-slate-300">
                  <span className="font-bold">#{idx + 1}</span>
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      disabled={idx === 0}
                      onClick={() => moveOrder(uid, -1)}
                      aria-label="Sposta prima"
                      className="p-1 rounded bg-slate-800 hover:bg-slate-700 disabled:opacity-30 cursor-pointer"
                    >
                      <ArrowUp className="w-3 h-3" />
                    </button>
                    <button
                      type="button"
                      disabled={idx === order.length - 1}
                      onClick={() => moveOrder(uid, 1)}
                      aria-label="Sposta dopo"
                      className="p-1 rounded bg-slate-800 hover:bg-slate-700 disabled:opacity-30 cursor-pointer"
                    >
                      <ArrowDown className="w-3 h-3" />
                    </button>
                  </div>
                </div>
                <img
                  src={getCardImageUrl(inst.card)}
                  alt={inst.card.name}
                  onError={(e) => handleCardImgError(e, inst.card.name, inst.card.scryfallId)}
                  className="w-full aspect-[5/7] object-cover rounded-lg"
                />
                <div className="text-xs font-semibold text-white truncate text-center">
                  {inst.card.printedName || inst.card.name}
                </div>
                <div className={`grid gap-1 text-[11px] ${isSurveil ? 'grid-cols-3' : 'grid-cols-2'}`}>
                  <button
                    type="button"
                    onClick={() => setBuckets((b) => ({ ...b, [uid]: 'top' }))}
                    className={`py-1.5 rounded-lg font-semibold cursor-pointer ${
                      dest === 'top'
                        ? 'bg-indigo-600 text-white'
                        : 'bg-slate-800 text-slate-300 hover:bg-slate-700'
                    }`}
                  >
                    Cima
                  </button>
                  <button
                    type="button"
                    onClick={() => setBuckets((b) => ({ ...b, [uid]: 'bottom' }))}
                    className={`py-1.5 rounded-lg font-semibold cursor-pointer ${
                      dest === 'bottom'
                        ? 'bg-amber-600 text-white'
                        : 'bg-slate-800 text-slate-300 hover:bg-slate-700'
                    }`}
                  >
                    Fondo
                  </button>
                  {isSurveil && (
                    <button
                      type="button"
                      onClick={() => setBuckets((b) => ({ ...b, [uid]: 'graveyard' }))}
                      className={`py-1.5 rounded-lg font-semibold cursor-pointer ${
                        dest === 'graveyard'
                          ? 'bg-purple-600 text-white'
                          : 'bg-slate-800 text-slate-300 hover:bg-slate-700'
                      }`}
                    >
                      Cimit.
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>

        <div className="flex justify-end gap-2 pt-2 border-t border-slate-800">
          <button
            type="button"
            onClick={onCancel}
            className="px-4 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-semibold cursor-pointer"
          >
            Annulla
          </button>
          <button
            type="button"
            onClick={handleConfirm}
            className="px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
          >
            <Check className="w-4 h-4" /> Conferma Ordine
          </button>
        </div>
      </div>
    </FocusTrapDialog>
  );
};

// ============================================================
// 2. TUTOR / LIBRARY SEARCH MODAL (Fast Multi-Field Filter + 1-Click Dest & Shuffle)
// ============================================================
type TutorTypeFilter = 'all' | 'land' | 'creature' | 'spell' | 'artifact' | 'enchantment' | 'planeswalker';
type TutorSortMode = 'name' | 'cmc' | 'deck';

const ITALIAN_TYPE_QUERY_ALIASES: Record<string, string> = {
  terra: 'land',
  terre: 'land',
  creatura: 'creature',
  creature: 'creature',
  artefatto: 'artifact',
  artefatti: 'artifact',
  incantesimo: 'enchantment',
  incantesimi: 'enchantment',
  istantaneo: 'instant',
  istantanei: 'instant',
  stregoneria: 'sorcery',
  stregonerie: 'sorcery',
  leggendaria: 'legendary',
  leggendario: 'legendary',
  base: 'basic',
};

function matchesTutorTypeFilter(typeLine: string, filter: TutorTypeFilter): boolean {
  if (filter === 'all') return true;
  const tl = typeLine.toLowerCase();
  switch (filter) {
    case 'land':
      return /\b(land|terra)\b/.test(tl);
    case 'creature':
      return /\b(creature|creatura)\b/.test(tl);
    case 'spell':
      return /\b(instant|sorcery|istantaneo|stregoneria)\b/.test(tl);
    case 'artifact':
      return /\b(artifact|artefatto)\b/.test(tl);
    case 'enchantment':
      return /\b(enchantment|incantesimo)\b/.test(tl);
    case 'planeswalker':
      return /\bplaneswalker\b/.test(tl);
    default:
      return true;
  }
}

export const ArenaTutorModal: React.FC<{
  pending: ArenaPendingReveal;
  onResolve: (params: {
    cardUid: string | null;
    destination: 'hand' | 'battlefield' | 'battlefield_tapped' | 'library_top' | 'graveyard';
    reveal: boolean;
    shuffle: boolean;
  }) => void;
  onCancel: () => void;
}> = ({ pending, onResolve, onCancel }) => {
  const titleId = useId();
  const [search, setSearch] = useState('');
  const [typeFilter, setTypeFilter] = useState<TutorTypeFilter>('all');
  const [sortMode, setSortMode] = useState<TutorSortMode>('name');
  const [selectedUid, setSelectedUid] = useState<string | null>(null);
  const [dest, setDest] = useState<'hand' | 'battlefield' | 'battlefield_tapped' | 'library_top' | 'graveyard'>('hand');
  const [reveal, setReveal] = useState(true);
  const [shuffle, setShuffle] = useState(true);

  const typeCounts = useMemo(() => {
    const counts: Record<TutorTypeFilter, number> = {
      all: pending.cards.length,
      land: 0,
      creature: 0,
      spell: 0,
      artifact: 0,
      enchantment: 0,
      planeswalker: 0,
    };
    for (const inst of pending.cards) {
      const tl = inst.card.typeLine || '';
      if (matchesTutorTypeFilter(tl, 'land')) counts.land++;
      if (matchesTutorTypeFilter(tl, 'creature')) counts.creature++;
      if (matchesTutorTypeFilter(tl, 'spell')) counts.spell++;
      if (matchesTutorTypeFilter(tl, 'artifact')) counts.artifact++;
      if (matchesTutorTypeFilter(tl, 'enchantment')) counts.enchantment++;
      if (matchesTutorTypeFilter(tl, 'planeswalker')) counts.planeswalker++;
    }
    return counts;
  }, [pending.cards]);

  const filtered = useMemo(() => {
    const rawQ = search.trim().toLowerCase();
    const tokens = rawQ ? rawQ.split(/\s+/).filter(Boolean) : [];
    const list = pending.cards.filter((inst) => {
      if (!matchesTutorTypeFilter(inst.card.typeLine || '', typeFilter)) return false;
      if (tokens.length === 0) return true;
      const haystack = `${inst.card.name} ${inst.card.printedName || ''} ${inst.card.typeLine || ''} ${
        inst.card.oracleText || ''
      } ${inst.card.manaCost || ''}`.toLowerCase();
      return tokens.every((tok) => {
        if (haystack.includes(tok)) return true;
        const alias = ITALIAN_TYPE_QUERY_ALIASES[tok];
        return Boolean(alias && haystack.includes(alias));
      });
    });

    if (sortMode === 'deck') return list;
    return [...list].sort((a, b) => {
      if (sortMode === 'cmc') {
        return (a.card.cmc ?? 0) - (b.card.cmc ?? 0) || a.card.name.localeCompare(b.card.name);
      }
      return a.card.name.localeCompare(b.card.name);
    });
  }, [pending.cards, search, typeFilter, sortMode]);

  const selectedCard = useMemo(
    () => (selectedUid ? pending.cards.find((c) => c.uid === selectedUid) || null : null),
    [pending.cards, selectedUid]
  );

  const filterChips: Array<{ key: TutorTypeFilter; label: string }> = [
    { key: 'all', label: 'Tutte' },
    { key: 'land', label: 'Terre' },
    { key: 'creature', label: 'Creature' },
    { key: 'spell', label: 'Ist./Streg.' },
    { key: 'artifact', label: 'Artefatti' },
    { key: 'enchantment', label: 'Incantesimi' },
    { key: 'planeswalker', label: 'PW' },
  ];

  const sendCard = (
    cardUid: string,
    targetDest: 'hand' | 'battlefield' | 'battlefield_tapped' | 'library_top' | 'graveyard'
  ) => {
    onResolve({ cardUid, destination: targetDest, reveal, shuffle });
  };

  return (
    <FocusTrapDialog
      open={true}
      onEscape={onCancel}
      aria-labelledby={titleId}
      className="fixed inset-0 z-[90] bg-black/80 backdrop-blur-sm flex items-center justify-center p-3 sm:p-4"
    >
      <div className="w-full max-w-5xl max-h-[92vh] flex flex-col rounded-2xl vault-panel border border-sky-500/40 p-4 sm:p-5 gap-3">
        {/* Header */}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 id={titleId} className="font-display text-lg font-bold text-white flex items-center gap-2">
              <Search className="w-5 h-5 text-sky-400" /> Cerca nel Mazzo / Tutor ({filtered.length} / {pending.cards.length})
            </h2>
            <p className="text-xs text-slate-400">
              Cerca per nome, tipo o testo abilità. Doppio clic per spostare subito nella destinazione scelta.
            </p>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => onResolve({ cardUid: null, destination: dest, reveal: false, shuffle: true })}
              className="px-3 py-1.5 rounded-xl bg-emerald-600/20 hover:bg-emerald-600/35 border border-emerald-500/40 text-emerald-200 text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
            >
              <Shuffle className="w-3.5 h-3.5" /> Rimescola Mazzo
            </button>
            <button
              type="button"
              onClick={onCancel}
              aria-label="Chiudi Tutor"
              className="p-2 rounded-xl text-slate-400 hover:text-white hover:bg-white/10 cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Search + Sort + Default Double-Click Dest + Flags */}
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative flex-1 min-w-[220px]">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="search"
              autoFocus
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Nome carta, tipo o effetto (es. Sol Ring, Terra, Island, draw, counter, destroy)..."
              className="w-full pl-9 pr-3 py-2 rounded-xl bg-slate-950 border border-slate-700 focus:border-sky-400 text-xs text-white outline-none"
            />
          </div>
          <select
            value={sortMode}
            onChange={(e) => setSortMode(e.target.value as TutorSortMode)}
            aria-label="Ordina carte nel mazzo"
            className="px-2.5 py-2 rounded-xl bg-slate-950 border border-slate-700 text-xs text-slate-200"
          >
            <option value="name">Ordine: A–Z</option>
            <option value="cmc">Ordine: Mana ↑</option>
          </select>
          <select
            value={dest}
            onChange={(e) => setDest(e.target.value as typeof dest)}
            aria-label="Destinazione predefinita"
            className="px-2.5 py-2 rounded-xl bg-slate-950 border border-slate-700 text-xs text-white"
          >
            <option value="hand">Doppio clic → Mano</option>
            <option value="battlefield">Doppio clic → Campo (STAP)</option>
            <option value="battlefield_tapped">Doppio clic → Campo (TAP)</option>
            <option value="library_top">Doppio clic → Cima Mazzo</option>
            <option value="graveyard">Doppio clic → Cimitero</option>
          </select>
          <label className="flex items-center gap-1.5 text-xs text-slate-300 cursor-pointer px-2 py-1.5 rounded-xl bg-slate-900/90 border border-slate-800">
            <input
              type="checkbox"
              checked={reveal}
              onChange={(e) => setReveal(e.target.checked)}
              className="accent-indigo-500"
            />
            Rivela
          </label>
          <label className="flex items-center gap-1.5 text-xs text-slate-300 cursor-pointer px-2 py-1.5 rounded-xl bg-slate-900/90 border border-slate-800">
            <input
              type="checkbox"
              checked={shuffle}
              onChange={(e) => setShuffle(e.target.checked)}
              className="accent-emerald-500"
            />
            Rimescola dopo
          </label>
        </div>

        {/* Quick Type Filter Pills */}
        <div className="flex flex-wrap items-center gap-1.5">
          {filterChips.map((chip) => {
            const qty = typeCounts[chip.key];
            if (chip.key !== 'all' && qty === 0) return null;
            const active = typeFilter === chip.key;
            return (
              <button
                key={chip.key}
                type="button"
                onClick={() => setTypeFilter(chip.key)}
                className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold transition cursor-pointer ${
                  active
                    ? 'bg-sky-600 text-white shadow'
                    : 'bg-slate-900/90 hover:bg-slate-800 border border-slate-800 text-slate-300'
                }`}
              >
                {chip.label} <span className="opacity-75">({qty})</span>
              </button>
            );
          })}
          {(search.trim() || typeFilter !== 'all') && (
            <button
              type="button"
              onClick={() => {
                setSearch('');
                setTypeFilter('all');
              }}
              className="px-2 py-1 rounded-lg text-[11px] text-amber-300 hover:bg-amber-500/15 cursor-pointer"
            >
              Reset filtri
            </button>
          )}
        </div>

        {/* Cards Grid */}
        <div className="flex-1 min-h-[240px] overflow-y-auto grid grid-cols-2 sm:grid-cols-4 md:grid-cols-5 lg:grid-cols-6 gap-2.5 pr-1">
          {filtered.map((inst) => {
            const active = selectedUid === inst.uid;
            return (
              <button
                key={inst.uid}
                type="button"
                onClick={() => setSelectedUid(active ? null : inst.uid)}
                onDoubleClick={() => sendCard(inst.uid, dest)}
                className={`group text-left rounded-xl p-1.5 border transition flex flex-col gap-1 cursor-pointer ${
                  active
                    ? 'bg-sky-600/25 border-sky-400 ring-2 ring-sky-400/60'
                    : 'bg-slate-900/80 border-slate-800 hover:border-slate-500'
                }`}
              >
                <div className="relative w-full aspect-[5/7] rounded-lg overflow-hidden bg-slate-950">
                  <img
                    src={getCardImageUrl(inst.card)}
                    alt={inst.card.name}
                    loading="lazy"
                    onError={(e) => handleCardImgError(e, inst.card.name, inst.card.scryfallId)}
                    className="w-full h-full object-cover group-hover:scale-[1.03] transition duration-150"
                  />
                  {inst.card.manaCost && (
                    <div className="absolute top-1 right-1 px-1 py-0.5 rounded bg-black/80 border border-white/10 pointer-events-none flex items-center">
                      <ManaCost cost={inst.card.manaCost} size="xs" />
                    </div>
                  )}
                </div>
                <span className="text-[10px] font-semibold text-white truncate w-full">
                  {inst.card.printedName || inst.card.name}
                </span>
                <span className="text-[9px] text-slate-400 truncate w-full">{inst.card.typeLine}</span>
              </button>
            );
          })}
          {filtered.length === 0 && (
            <div className="col-span-full py-12 text-center text-xs text-slate-500">
              Nessuna carta trovata nel mazzo con questi filtri.
            </div>
          )}
        </div>

        {/* Footer: 1-Click Direct Destinations for Selected Card */}
        <div className="flex flex-wrap items-center justify-between gap-2 pt-2.5 border-t border-slate-800">
          <div className="flex items-center gap-2 min-w-0">
            <button
              type="button"
              onClick={() => onResolve({ cardUid: null, destination: dest, reveal: false, shuffle })}
              className="px-3 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-semibold flex items-center gap-1.5 cursor-pointer shrink-0"
            >
              <Shuffle className="w-3.5 h-3.5" /> Chiudi {shuffle ? 'e Rimescola' : ''}
            </button>
            {selectedCard && (
              <span className="text-xs text-sky-200 font-semibold truncate hidden sm:inline">
                Selezionata: {selectedCard.card.printedName || selectedCard.card.name}
              </span>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-1.5 text-xs">
            <button
              type="button"
              disabled={!selectedUid}
              onClick={() => selectedUid && sendCard(selectedUid, 'hand')}
              className="px-3 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 disabled:opacity-35 text-white font-semibold flex items-center gap-1 cursor-pointer"
            >
              <Hand className="w-3.5 h-3.5" /> In Mano
            </button>
            <button
              type="button"
              disabled={!selectedUid}
              onClick={() => selectedUid && sendCard(selectedUid, 'battlefield')}
              className="px-3 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 disabled:opacity-35 text-white font-semibold flex items-center gap-1 cursor-pointer"
            >
              <Layers className="w-3.5 h-3.5" /> Campo
            </button>
            <button
              type="button"
              disabled={!selectedUid}
              onClick={() => selectedUid && sendCard(selectedUid, 'battlefield_tapped')}
              className="px-2.5 py-2 rounded-xl bg-emerald-800/80 hover:bg-emerald-700 disabled:opacity-35 text-emerald-100 font-semibold cursor-pointer"
            >
              Campo TAP
            </button>
            <button
              type="button"
              disabled={!selectedUid}
              onClick={() => selectedUid && sendCard(selectedUid, 'library_top')}
              className="px-2.5 py-2 rounded-xl bg-sky-700/80 hover:bg-sky-600 disabled:opacity-35 text-sky-100 font-semibold cursor-pointer"
            >
              Cima
            </button>
            <button
              type="button"
              disabled={!selectedUid}
              onClick={() => selectedUid && sendCard(selectedUid, 'graveyard')}
              className="px-2.5 py-2 rounded-xl bg-purple-700/80 hover:bg-purple-600 disabled:opacity-35 text-purple-100 font-semibold cursor-pointer"
            >
              Cimit.
            </button>
          </div>
        </div>
      </div>
    </FocusTrapDialog>
  );
};

// ============================================================
// 3. TOKEN CREATOR MODAL (Official Scryfall Art + Quick Presets + Custom)
// ============================================================
const TOKEN_COLOR_OPTIONS = ['W', 'U', 'B', 'R', 'G'] as const;

export const ArenaTokenModal: React.FC<{
  open: boolean;
  onCreate: (action: Extract<ArenaActionPayload, { type: 'create_token' }>) => void;
  onClose: () => void;
}> = ({ open, onCreate, onClose }) => {
  const titleId = useId();
  const [searchQuery, setSearchQuery] = useState('');
  const [searchResults, setSearchResults] = useState<ScryfallTokenSearchResult[]>([]);
  const [searchLoading, setSearchLoading] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [name, setName] = useState('Pedina Creatura');
  const [typeLine, setTypeLine] = useState('Token Creature');
  const [power, setPower] = useState('1');
  const [toughness, setToughness] = useState('1');
  const [oracleText, setOracleText] = useState('');
  const [customColors, setCustomColors] = useState<string[]>([]);
  const [count, setCount] = useState(1);
  const [tapped, setTapped] = useState(false);

  useEffect(() => {
    if (!open) return;
    const trimmed = searchQuery.trim();
    if (trimmed.length < 2) {
      setSearchResults([]);
      setSearchError(null);
      setSearchLoading(false);
      return;
    }

    const ctrl = new AbortController();
    setSearchLoading(true);
    setSearchError(null);
    const timer = window.setTimeout(() => {
      searchScryfallTokens(trimmed, ctrl.signal)
        .then((res) => {
          setSearchResults(res);
          setSearchLoading(false);
        })
        .catch((err) => {
          if (ctrl.signal.aborted) return;
          setSearchResults([]);
          setSearchError(err instanceof Error ? err.message : 'Errore ricerca Scryfall');
          setSearchLoading(false);
        });
    }, 300);

    return () => {
      window.clearTimeout(timer);
      ctrl.abort();
    };
  }, [open, searchQuery]);

  if (!open) return null;

  const toggleCustomColor = (c: string) => {
    setCustomColors((prev) => (prev.includes(c) ? prev.filter((x) => x !== c) : [...prev, c]));
  };

  return (
    <FocusTrapDialog
      open={true}
      onEscape={onClose}
      aria-labelledby={titleId}
      className="fixed inset-0 z-[90] bg-black/80 backdrop-blur-sm flex items-center justify-center p-4"
    >
      <div className="w-full max-w-4xl max-h-[90vh] overflow-y-auto rounded-2xl vault-panel border border-emerald-500/35 p-5 space-y-4">
        {/* Header + Global Quantity / Tapped Controls */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 id={titleId} className="font-display text-lg font-bold text-white flex items-center gap-2">
              <Sparkles className="w-5 h-5 text-emerald-400" /> Crea Pedina (Token Ufficiali MTG)
            </h2>
            <p className="text-xs text-slate-400">
              Cerca qualsiasi token ufficiale con artwork Scryfall, oppure scegli tra i preset rapidi.
            </p>
          </div>
          <div className="flex items-center gap-2.5 text-xs">
            <label className="text-slate-300 flex items-center gap-1.5">
              Qtà:
              <input
                type="number"
                min={1}
                max={20}
                value={count}
                onChange={(e) => setCount(Math.max(1, Math.min(20, Number(e.target.value) || 1)))}
                className="w-14 px-2 py-1 rounded-lg bg-slate-950 border border-slate-700 text-white text-center font-mono font-bold"
              />
            </label>
            <label className="text-slate-300 flex items-center gap-1.5 cursor-pointer px-2 py-1 rounded-lg bg-slate-900 border border-slate-700">
              <input
                type="checkbox"
                checked={tapped}
                onChange={(e) => setTapped(e.target.checked)}
                className="accent-emerald-500"
              />
              Entra TAP
            </label>
            <button
              type="button"
              onClick={onClose}
              aria-label="Chiudi crea pedina"
              className="p-2 rounded-xl text-slate-400 hover:text-white hover:bg-white/10 cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Live Official Scryfall Token Search */}
        <div className="space-y-2.5">
          <div className="relative">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="search"
              autoFocus
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Cerca qualsiasi pedina ufficiale Scryfall (es. Ape, Eldrazi Spawn, Scion, Vampiro, Angelo, Tesoro)..."
              className="w-full pl-9 pr-9 py-2.5 rounded-xl bg-slate-950 border border-slate-700 focus:border-sky-400 text-xs text-white outline-none"
            />
            {searchLoading && (
              <Loader2 className="w-4 h-4 text-sky-400 animate-spin absolute right-3 top-1/2 -translate-y-1/2" />
            )}
          </div>

          {searchQuery.trim().length >= 2 && (
            <div className="space-y-2">
              <div className="text-[11px] font-bold uppercase tracking-wider text-sky-300">
                Risultati Scryfall {searchResults.length > 0 ? `(${searchResults.length})` : ''}
              </div>
              {searchError ? (
                <div className="text-xs text-rose-300 bg-rose-950/30 border border-rose-500/30 rounded-xl p-3">
                  Impossibile interrogare Scryfall al momento ({searchError}). Puoi usare i preset qui sotto o creare una pedina personalizzata.
                </div>
              ) : !searchLoading && searchResults.length === 0 ? (
                <div className="text-xs text-slate-400 bg-slate-900/70 border border-slate-800 rounded-xl p-3">
                  Nessuna pedina ufficiale trovata per &ldquo;{searchQuery.trim()}&rdquo;. Prova il nome inglese o crea una pedina personalizzata sotto.
                </div>
              ) : (
                <div className="grid grid-cols-2 sm:grid-cols-4 md:grid-cols-5 gap-2.5 max-h-[300px] overflow-y-auto pr-1">
                  {searchResults.map((tok) => (
                    <button
                      key={`${tok.scryfallId}-${tok.name}`}
                      type="button"
                      onClick={() => {
                        onCreate({
                          type: 'create_token',
                          name: tok.name,
                          typeLine: tok.typeLine,
                          power: tok.power,
                          toughness: tok.toughness,
                          colors: tok.colors,
                          oracleText: tok.oracleText,
                          image: tok.image,
                          scryfallId: tok.scryfallId,
                          count,
                          tapped,
                        });
                        onClose();
                      }}
                      className="group text-left rounded-xl p-1.5 bg-slate-900/90 hover:bg-sky-500/15 border border-slate-800 hover:border-sky-400 transition cursor-pointer flex flex-col gap-1"
                    >
                      <div className="relative w-full aspect-[5/7] rounded-lg overflow-hidden bg-slate-950 border border-slate-700/80">
                        <img
                          src={tok.image}
                          alt={tok.name}
                          loading="lazy"
                          onError={(e) => handleCardImgError(e, tok.name, tok.scryfallId)}
                          className="w-full h-full object-cover group-hover:scale-[1.03] transition duration-150"
                        />
                        <span className="absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 px-2 py-0.5 rounded bg-black/80 border border-white/15 text-white text-[9px] font-bold pointer-events-none">
                          Token
                        </span>
                        {tok.power && tok.toughness && (
                          <span className="absolute bottom-1 right-1 px-1.5 py-0.5 rounded bg-black/90 border border-slate-600 text-white font-mono text-[10px] font-extrabold pointer-events-none">
                            {tok.power}/{tok.toughness}
                          </span>
                        )}
                      </div>
                      <div className="text-[11px] font-semibold text-white truncate px-0.5">{tok.name}</div>
                      <div className="text-[9px] text-slate-400 truncate px-0.5">
                        {tok.setName || tok.typeLine.replace(/^Token\s+/i, '')}
                      </div>
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>

        {/* Quick Presets with Official Full-Art Token Previews */}
        <div className="space-y-2">
          <div className="text-[11px] font-bold uppercase tracking-wider text-slate-400">
            Pedine Rapide ({ARENA_TOKEN_PRESETS.length} con artwork ufficiale)
          </div>
          <div className="grid grid-cols-3 sm:grid-cols-4 md:grid-cols-6 lg:grid-cols-8 gap-2">
            {ARENA_TOKEN_PRESETS.map((tp) => (
              <button
                key={tp.id}
                type="button"
                onClick={() => {
                  onCreate({
                    type: 'create_token',
                    name: tp.name,
                    typeLine: tp.typeLine,
                    power: tp.power,
                    toughness: tp.toughness,
                    colors: tp.colors,
                    oracleText: tp.oracleText,
                    image: tp.image,
                    scryfallId: tp.scryfallId,
                    count,
                    tapped,
                  });
                  onClose();
                }}
                className="group rounded-xl p-1 bg-slate-900/90 hover:bg-sky-500/15 border border-slate-800 hover:border-sky-400 text-left transition cursor-pointer flex flex-col gap-1"
              >
                <div className="relative w-full aspect-[5/7] rounded-lg overflow-hidden bg-slate-950 border border-slate-700/80">
                  <img
                    src={tp.image}
                    alt={tp.name}
                    loading="lazy"
                    onError={(e) => handleCardImgError(e, tp.name, tp.scryfallId)}
                    className="w-full h-full object-cover group-hover:scale-[1.04] transition duration-150"
                  />
                  <span className="absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 px-1.5 py-0.5 rounded bg-black/80 border border-white/15 text-white text-[8px] font-bold pointer-events-none">
                    Token
                  </span>
                  {tp.power && tp.toughness && (
                    <span className="absolute bottom-1 right-1 px-1 py-0.5 rounded bg-black/90 border border-slate-600 text-white font-mono text-[9px] font-extrabold leading-none pointer-events-none">
                      {tp.power}/{tp.toughness}
                    </span>
                  )}
                </div>
                <div className="text-[10px] font-semibold text-white truncate text-center px-0.5">
                  {tp.name}
                </div>
              </button>
            ))}
          </div>
        </div>

        {/* Custom Token Form */}
        <form
          className="p-3.5 rounded-xl bg-slate-900/80 border border-slate-800 space-y-2.5 text-xs"
          onSubmit={(e) => {
            e.preventDefault();
            onCreate({
              type: 'create_token',
              name: name.trim() || 'Pedina',
              typeLine: typeLine.trim() || 'Token Creature',
              power: power.trim() || undefined,
              toughness: toughness.trim() || undefined,
              colors: customColors,
              oracleText: oracleText.trim() || undefined,
              count,
              tapped,
            });
            onClose();
          }}
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-bold uppercase tracking-wider text-slate-400 text-[11px]">
              Pedina Personalizzata
            </span>
            <div className="flex items-center gap-1">
              <span className="text-[10px] text-slate-400 mr-1">Colori:</span>
              {TOKEN_COLOR_OPTIONS.map((c) => {
                const active = customColors.includes(c);
                return (
                  <button
                    key={c}
                    type="button"
                    onClick={() => toggleCustomColor(c)}
                    className={`p-0.5 rounded-full border transition cursor-pointer ${
                      active
                        ? 'border-sky-400 ring-2 ring-sky-400/50 scale-110'
                        : 'border-slate-700 opacity-55 hover:opacity-100'
                    }`}
                    title={`Colore ${c}`}
                  >
                    <ManaPip symbol={c} size="xs" />
                  </button>
                );
              })}
            </div>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
            <input
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Nome (es. Costrutto)"
              className="px-3 py-2 rounded-xl bg-slate-950 border border-slate-700 text-white"
            />
            <input
              type="text"
              value={typeLine}
              onChange={(e) => setTypeLine(e.target.value)}
              placeholder="Tipo (es. Token Artifact Creature)"
              className="px-3 py-2 rounded-xl bg-slate-950 border border-slate-700 text-white"
            />
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
            <input
              type="text"
              value={power}
              onChange={(e) => setPower(e.target.value)}
              placeholder="Forza (es. 2)"
              className="px-3 py-2 rounded-xl bg-slate-950 border border-slate-700 text-white"
            />
            <input
              type="text"
              value={toughness}
              onChange={(e) => setToughness(e.target.value)}
              placeholder="Costit. (es. 2)"
              className="px-3 py-2 rounded-xl bg-slate-950 border border-slate-700 text-white"
            />
            <input
              type="text"
              value={oracleText}
              onChange={(e) => setOracleText(e.target.value)}
              placeholder="Abilità (es. Flying, Lifelink)"
              className="col-span-2 px-3 py-2 rounded-xl bg-slate-950 border border-slate-700 text-white"
            />
          </div>
          <div className="flex justify-end">
            <button
              type="submit"
              className="px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-semibold flex items-center gap-1.5 cursor-pointer"
            >
              <Plus className="w-4 h-4" /> Crea {count}× Pedina Personalizzata
            </button>
          </div>
        </form>
      </div>
    </FocusTrapDialog>
  );
};

// ============================================================
// 4. GRAVEYARD / EXILE ZONE VIEWER MODAL
// ============================================================
export const ArenaZoneViewerModal: React.FC<{
  player: ArenaPlayerState;
  zone: 'graveyard' | 'exile';
  isMine: boolean;
  onAction: (action: ArenaActionPayload) => void;
  onInspect: (cardInst: ArenaCardInstance) => void;
  onClose: () => void;
}> = ({ player, zone, isMine, onAction, onInspect, onClose }) => {
  const titleId = useId();
  const [search, setSearch] = useState('');
  const rawList = zone === 'graveyard' ? player.graveyard : player.exile;
  const visibleCards = useMemo(() => {
    const q = search.trim().toLowerCase();
    return rawList.filter((item) => {
      if (!('card' in item)) return !q;
      if (!q) return true;
      return (
        item.card.name.toLowerCase().includes(q) ||
        (item.card.printedName || '').toLowerCase().includes(q) ||
        item.card.typeLine.toLowerCase().includes(q)
      );
    });
  }, [rawList, search]);

  return (
    <FocusTrapDialog
      open={true}
      onEscape={onClose}
      aria-labelledby={titleId}
      className="fixed inset-0 z-[90] bg-black/80 backdrop-blur-sm flex items-center justify-center p-4"
    >
      <div className="w-full max-w-4xl max-h-[88vh] flex flex-col rounded-2xl vault-panel border border-purple-500/35 p-5 gap-3.5">
        <div className="flex items-center justify-between gap-2">
          <h2 id={titleId} className="font-display text-lg font-bold text-white flex items-center gap-2">
            {zone === 'graveyard' ? (
              <Skull className="w-5 h-5 text-purple-400" />
            ) : (
              <Sparkles className="w-5 h-5 text-sky-400" />
            )}
            {zone === 'graveyard' ? 'Cimitero' : 'Esilio'} di {player.name} ({rawList.length})
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Chiudi visualizzazione zona"
            className="p-2 rounded-xl text-slate-400 hover:text-white hover:bg-white/10 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <input
          type="search"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Filtra carte..."
          className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-700 text-xs text-white"
        />

        <div className="flex-1 overflow-y-auto grid grid-cols-2 sm:grid-cols-4 md:grid-cols-5 gap-2.5">
          {visibleCards.map((item) => {
            if (!('card' in item)) {
              return (
                <div
                  key={item.uid}
                  className="relative rounded-xl overflow-hidden border border-slate-700 aspect-[5/7] shadow-lg"
                >
                  <MtgCardBack label="Carta esiliata coperta" />
                  <span className="absolute inset-x-2 bottom-2 py-0.5 rounded bg-black/80 border border-white/15 text-center text-[10px] font-semibold text-amber-100">
                    Esiliata coperta
                  </span>
                </div>
              );
            }
            return (
              <div
                key={item.uid}
                className="rounded-xl bg-slate-900/90 border border-slate-800 p-1.5 flex flex-col gap-1.5"
              >
                <button
                  type="button"
                  onClick={() => onInspect(item)}
                  className="cursor-pointer group"
                >
                  <img
                    src={getCardImageUrl(item.card)}
                    alt={item.card.name}
                    loading="lazy"
                    onError={(e) => handleCardImgError(e, item.card.name, item.card.scryfallId)}
                    className="w-full aspect-[5/7] object-cover rounded-lg group-hover:scale-[1.02] transition"
                  />
                </button>
                <div className="text-[10px] font-semibold text-white truncate text-center">
                  {item.card.printedName || item.card.name}
                </div>
                {isMine && (
                  <div className="grid grid-cols-2 gap-1 text-[10px]">
                    <button
                      type="button"
                      onClick={() =>
                        onAction({
                          type: 'move_card',
                          cardUid: item.uid,
                          fromZone: zone,
                          toZone: 'hand',
                        })
                      }
                      className="py-1 rounded-lg bg-indigo-600/25 hover:bg-indigo-600/45 text-indigo-200 font-semibold flex items-center justify-center gap-0.5 cursor-pointer"
                    >
                      <Hand className="w-3 h-3" /> Mano
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        onAction({
                          type: 'move_card',
                          cardUid: item.uid,
                          fromZone: zone,
                          toZone: 'battlefield',
                        })
                      }
                      className="py-1 rounded-lg bg-emerald-600/25 hover:bg-emerald-600/45 text-emerald-200 font-semibold flex items-center justify-center gap-0.5 cursor-pointer"
                    >
                      <Layers className="w-3 h-3" /> Campo
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        onAction({
                          type: 'cast_spell',
                          cardUid: item.uid,
                          fromZone: zone,
                        })
                      }
                      className="py-1 rounded-lg bg-amber-600/25 hover:bg-amber-600/45 text-amber-200 font-semibold flex items-center justify-center gap-0.5 cursor-pointer"
                    >
                      <Flame className="w-3 h-3" /> Lancia
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        onAction({
                          type: 'move_card',
                          cardUid: item.uid,
                          fromZone: zone,
                          toZone: zone === 'graveyard' ? 'exile' : 'graveyard',
                        })
                      }
                      className="py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 font-semibold cursor-pointer"
                    >
                      {zone === 'graveyard' ? 'Esilia' : 'Cimit.'}
                    </button>
                  </div>
                )}
              </div>
            );
          })}
          {visibleCards.length === 0 && (
            <div className="col-span-full py-10 text-center text-xs text-slate-500">
              Nessuna carta in questa zona.
            </div>
          )}
        </div>
      </div>
    </FocusTrapDialog>
  );
};

// ============================================================
// 5. CARD ZOOM INSPECTOR MODAL
// ============================================================
export const ArenaCardZoomModal: React.FC<{
  item: ArenaPermanent | ArenaCardInstance | null;
  onPing?: () => void;
  onClose: () => void;
}> = ({ item, onPing, onClose }) => {
  const titleId = useId();
  const [showBack, setShowBack] = useState(false);

  useEffect(() => {
    setShowBack(false);
  }, [item?.uid]);

  if (!item) return null;
  const isPerm = 'controllerUid' in item;
  const card = item.card;
  const safeImageBack = sanitizeScryfallImageUrl(card.imageBack);
  const hasBack = Boolean(safeImageBack);
  const showingBack = (isPerm && item.flipped) !== showBack;
  const imgUrl = showingBack && safeImageBack ? safeImageBack : getCardImageUrl(card);
  const kws = extractCardKeywords(card, isPerm ? item.faceDown : false, isPerm ? item.note : '');
  const stats = isPerm ? getPermanentEffectiveStats(item) : null;

  return (
    <FocusTrapDialog
      open={true}
      onEscape={onClose}
      aria-labelledby={titleId}
      className="fixed inset-0 z-[95] bg-black/80 backdrop-blur-sm flex items-center justify-center p-4"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="w-full max-w-2xl rounded-2xl vault-panel border border-indigo-500/40 p-5 grid grid-cols-1 sm:grid-cols-[240px_1fr] gap-5">
        <div className="space-y-2">
          {isPerm && item.faceDown && card.name === 'Carta a faccia in giù' ? (
            <div className="w-full aspect-[5/7] rounded-xl overflow-hidden shadow-xl border border-amber-500/35">
              <MtgCardBack label="Carta a faccia in giù" />
            </div>
          ) : isPerm && item.isToken && !card.image ? (
            <div className="w-full aspect-[5/7] rounded-xl overflow-hidden shadow-xl border border-slate-700">
              <MtgCustomTokenFallback
                name={card.name}
                typeLine={card.typeLine}
                colors={card.colors}
                oracleText={card.oracleText}
                power={stats?.isCreature ? String(stats.power) : card.power}
                toughness={stats?.isCreature ? String(stats.toughness) : card.toughness}
                large
              />
            </div>
          ) : (
            <img
              src={imgUrl}
              alt={card.name}
              onError={(e) => handleCardImgError(e, card.name, card.scryfallId)}
              className="w-full aspect-[5/7] object-cover rounded-xl shadow-xl border border-slate-700"
            />
          )}
          {hasBack && (
            <button
              type="button"
              onClick={() => setShowBack((s) => !s)}
              className="w-full py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-xs text-sky-200 font-semibold flex items-center justify-center gap-1.5 cursor-pointer"
            >
              <FlipHorizontal2 className="w-3.5 h-3.5" /> Mostra {showingBack ? 'Fronte' : 'Retro'}
            </button>
          )}
        </div>

        <div className="flex flex-col justify-between gap-3 min-w-0">
          <div className="space-y-2.5">
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <h2 id={titleId} className="font-display text-lg font-bold text-white leading-tight">
                  {card.printedName || card.name}
                </h2>
                {card.printedName && card.printedName !== card.name && (
                  <div className="text-xs text-slate-400">{card.name}</div>
                )}
              </div>
              <button
                type="button"
                onClick={onClose}
                aria-label="Chiudi anteprima carta"
                className="p-1.5 rounded-xl text-slate-400 hover:text-white hover:bg-white/10 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="flex flex-wrap items-center gap-2 text-xs">
              <span className="text-slate-300 font-medium">{card.typeLine}</span>
              {card.manaCost && <ManaCost cost={card.manaCost} size="sm" />}
            </div>

            {kws.length > 0 && (
              <div className="flex flex-wrap gap-1">
                {kws.map((kw) => (
                  <span
                    key={kw}
                    className="px-2 py-0.5 rounded-full bg-indigo-500/20 border border-indigo-400/35 text-indigo-200 text-[10px] font-bold"
                  >
                    {ARENA_KEYWORD_LABELS[kw]}
                  </span>
                ))}
              </div>
            )}

            {card.oracleText && (
              <div className="p-3 rounded-xl bg-slate-950/80 border border-slate-800 text-xs text-slate-200 leading-relaxed max-h-52 overflow-y-auto">
                <OracleText text={card.oracleText} />
              </div>
            )}

            {(stats?.isCreature || (card.power && card.toughness)) && (
              <div className="inline-flex items-center gap-2 px-3 py-1 rounded-xl bg-emerald-500/15 border border-emerald-500/35 text-xs font-mono font-bold text-emerald-200">
                Forza / Costituzione:{' '}
                {stats?.isCreature ? `${stats.power}/${stats.toughness}` : `${card.power}/${card.toughness}`}
              </div>
            )}
          </div>

          <div className="flex justify-end gap-2 pt-2 border-t border-slate-800">
            {onPing && (
              <button
                type="button"
                onClick={() => {
                  onPing();
                  onClose();
                }}
                className="px-3.5 py-2 rounded-xl bg-amber-500/20 hover:bg-amber-500/30 border border-amber-400/40 text-amber-200 text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
              >
                <Target className="w-3.5 h-3.5" /> Ping / Bersaglia
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-white text-xs font-semibold cursor-pointer"
            >
              Chiudi
            </button>
          </div>
        </div>
      </div>
    </FocusTrapDialog>
  );
};

// ============================================================
// 6. COMMANDER DAMAGE & PLAYER COUNTERS MODAL
// ============================================================
export const ArenaPlayerCountersModal: React.FC<{
  state: ArenaProjectedState;
  targetPlayer: ArenaPlayerState;
  onAction: (action: ArenaActionPayload) => void;
  onClose: () => void;
}> = ({ state, targetPlayer, onAction, onClose }) => {
  const titleId = useId();
  const canEditTarget =
    targetPlayer.uid === state.viewerUid || Boolean(state.soloMode && targetPlayer.isDummy);
  const commanders = useMemo(() => {
    const out: Array<{ key: string; name: string; ownerName: string }> = [];
    const seen = new Set<string>();
    const playerNameByUid = new Map(state.players.map((p) => [p.uid, p.name]));
    for (const p of state.players) {
      const visibleExileCmds = p.exile.filter(
        (e): e is ArenaCardInstance => 'card' in e && Boolean(e.isCommander)
      );
      const visibleHandCmds = p.hand.filter(
        (h): h is ArenaCardInstance => 'card' in h && Boolean(h.isCommander)
      );
      const all: Array<{ ownerUid: string; card: { name: string } }> = [
        ...p.commandZone,
        ...p.battlefield.filter((b) => b.isCommander),
        ...p.graveyard.filter((g) => g.isCommander),
        ...visibleExileCmds,
        ...visibleHandCmds,
      ];
      for (const item of all) {
        const key = `${item.ownerUid}:${item.card.name}`;
        if (!seen.has(key)) {
          seen.add(key);
          out.push({
            key,
            name: item.card.name,
            ownerName: playerNameByUid.get(item.ownerUid) || p.name,
          });
        }
      }
      if (p.commanderName && !seen.has(`${p.uid}:${p.commanderName}`)) {
        const fallbackKey = `${p.uid}:${p.commanderName}`;
        seen.add(fallbackKey);
        out.push({ key: fallbackKey, name: p.commanderName, ownerName: p.name });
      }
    }
    // Preserve any commander that already dealt damage even if tucked into library or hidden zone
    for (const key of Object.keys(targetPlayer.commanderDamage || {})) {
      if (seen.has(key)) continue;
      seen.add(key);
      const sep = key.indexOf(':');
      const ownerUid = sep >= 0 ? key.slice(0, sep) : '';
      const cmdName = sep >= 0 ? key.slice(sep + 1) : key;
      out.push({
        key,
        name: cmdName || 'Comandante',
        ownerName: playerNameByUid.get(ownerUid) || 'Giocatore',
      });
    }
    return out;
  }, [state.players, targetPlayer.commanderDamage]);

  const counters = [
    { key: 'poison' as const, label: `Veleno (letale ${state.settings.poisonLethal})`, icon: Skull, val: targetPlayer.poison, color: 'text-emerald-300' },
    { key: 'energy' as const, label: 'Energia', icon: Zap, val: targetPlayer.energy, color: 'text-sky-300' },
    { key: 'experience' as const, label: 'Esperienza', icon: Sparkles, val: targetPlayer.experience, color: 'text-amber-300' },
    { key: 'rad' as const, label: 'Radiazioni (Rad)', icon: Radiation, val: targetPlayer.rad, color: 'text-lime-300' },
    { key: 'storm' as const, label: 'Storm (Magie turno)', icon: Flame, val: targetPlayer.storm, color: 'text-rose-300' },
  ];

  return (
    <FocusTrapDialog
      open={true}
      onEscape={onClose}
      aria-labelledby={titleId}
      className="fixed inset-0 z-[90] bg-black/80 backdrop-blur-sm flex items-center justify-center p-4"
    >
      <div className="w-full max-w-lg max-h-[88vh] overflow-y-auto rounded-2xl vault-panel border border-amber-500/35 p-5 space-y-4">
        <div className="flex items-center justify-between">
          <h2 id={titleId} className="font-display text-lg font-bold text-white flex items-center gap-2">
            <Crown className="w-5 h-5 text-amber-400" /> Segnalini &amp; Comandante — {targetPlayer.name}
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Chiudi segnalini giocatore"
            className="p-2 rounded-xl text-slate-400 hover:text-white hover:bg-white/10 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {!canEditTarget && (
          <div className="px-3 py-2 rounded-xl bg-slate-900/90 border border-slate-700/80 text-[11px] text-slate-400">
            Visualizzazione in sola lettura — in partita online ogni giocatore aggiorna i propri segnalini e danni da comandante subiti.
          </div>
        )}

        {/* Special Counters */}
        <div className="space-y-2">
          {counters.map(({ key, label, icon: Icon, val, color }) => (
            <div
              key={key}
              className="flex items-center justify-between px-3 py-2 rounded-xl bg-slate-900/90 border border-slate-800 text-xs"
            >
              <span className={`flex items-center gap-2 font-semibold ${color}`}>
                <Icon className="w-4 h-4" /> {label}
              </span>
              <div className="flex items-center gap-2">
                {canEditTarget && (
                  <button
                    type="button"
                    aria-label={`Riduci ${label}`}
                    onClick={() =>
                      onAction({
                        type: 'adjust_player_counter',
                        targetUid: targetPlayer.uid,
                        counter: key,
                        delta: -1,
                      })
                    }
                    className="p-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 cursor-pointer"
                  >
                    <Minus className="w-3.5 h-3.5" />
                  </button>
                )}
                <span className="w-8 text-center font-mono font-bold text-white text-sm">{val}</span>
                {canEditTarget && (
                  <button
                    type="button"
                    aria-label={`Aumenta ${label}`}
                    onClick={() =>
                      onAction({
                        type: 'adjust_player_counter',
                        targetUid: targetPlayer.uid,
                        counter: key,
                        delta: 1,
                      })
                    }
                    className="p-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white cursor-pointer"
                  >
                    <Plus className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
            </div>
          ))}
        </div>

        {/* Commander Damage */}
        {state.settings.hasCommanderDamage && (
          <div className="space-y-2 pt-2 border-t border-slate-800">
            <div className="text-xs font-bold uppercase tracking-wider text-amber-300">
              Danni da Comandante subiti (Letale: {state.settings.cmdDamageLethal})
            </div>
            {commanders.length === 0 ? (
              <p className="text-xs text-slate-500">Nessun comandante registrato sui mazzi di questo tavolo.</p>
            ) : (
              commanders.map((cmd) => {
                const dmg = targetPlayer.commanderDamage[cmd.key] || 0;
                const pct = Math.min(100, Math.round((dmg / state.settings.cmdDamageLethal) * 100));
                return (
                  <div
                    key={cmd.key}
                    className="p-3 rounded-xl bg-slate-900/90 border border-slate-800 space-y-1.5 text-xs"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="min-w-0">
                        <div className="font-semibold text-white truncate">{cmd.name}</div>
                        <div className="text-[10px] text-slate-400">di {cmd.ownerName}</div>
                      </div>
                      <div className="flex items-center gap-1.5 shrink-0">
                        {canEditTarget && (
                          <button
                            type="button"
                            onClick={() =>
                              onAction({
                                type: 'adjust_commander_damage',
                                targetUid: targetPlayer.uid,
                                sourceKey: cmd.key,
                                sourceName: cmd.name,
                                delta: -1,
                              })
                            }
                            className="px-2 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 cursor-pointer"
                          >
                            -1
                          </button>
                        )}
                        <span className="w-10 text-center font-mono font-bold text-amber-300 text-sm">
                          {dmg}
                        </span>
                        {canEditTarget && (
                          <button
                            type="button"
                            onClick={() =>
                              onAction({
                                type: 'adjust_commander_damage',
                                targetUid: targetPlayer.uid,
                                sourceKey: cmd.key,
                                sourceName: cmd.name,
                                delta: 1,
                              })
                            }
                            className="px-2 py-1 rounded-lg bg-amber-600 hover:bg-amber-500 text-white font-bold cursor-pointer"
                          >
                            +1
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() =>
                            onAction({
                              type: 'adjust_commander_damage',
                              targetUid: targetPlayer.uid,
                              sourceKey: cmd.key,
                              sourceName: cmd.name,
                              delta: 5,
                            })
                          }
                          className="px-2 py-1 rounded-lg bg-rose-600/80 hover:bg-rose-500 text-white font-bold cursor-pointer"
                        >
                          +5
                        </button>
                      </div>
                    </div>
                    <div className="h-1.5 rounded-full bg-slate-800 overflow-hidden">
                      <div
                        className={`h-full transition-all ${
                          dmg >= state.settings.cmdDamageLethal ? 'bg-rose-500' : 'bg-amber-400'
                        }`}
                        style={{ width: `${pct}%` }}
                      />
                    </div>
                  </div>
                );
              })
            )}
          </div>
        )}

        {/* Monarch / Initiative */}
        <div className="flex flex-wrap gap-2 pt-2 border-t border-slate-800 text-xs">
          <button
            type="button"
            onClick={() =>
              onAction({
                type: 'set_monarch',
                uid: state.monarchUid === targetPlayer.uid ? null : targetPlayer.uid,
              })
            }
            className={`flex-1 py-2 px-3 rounded-xl font-semibold border cursor-pointer ${
              state.monarchUid === targetPlayer.uid
                ? 'bg-amber-500/25 border-amber-400 text-amber-100'
                : 'bg-slate-900 border-slate-700 text-slate-300 hover:border-amber-400/50'
            }`}
          >
            👑 {state.monarchUid === targetPlayer.uid ? 'Togli Monarca' : 'Assegna Monarca'}
          </button>
          <button
            type="button"
            onClick={() =>
              onAction({
                type: 'set_initiative',
                uid: state.initiativeUid === targetPlayer.uid ? null : targetPlayer.uid,
              })
            }
            className={`flex-1 py-2 px-3 rounded-xl font-semibold border cursor-pointer ${
              state.initiativeUid === targetPlayer.uid
                ? 'bg-emerald-500/25 border-emerald-400 text-emerald-100'
                : 'bg-slate-900 border-slate-700 text-slate-300 hover:border-emerald-400/50'
            }`}
          >
            🧭 {state.initiativeUid === targetPlayer.uid ? 'Togli Iniziativa' : 'Assegna Iniziativa'}
          </button>
        </div>
      </div>
    </FocusTrapDialog>
  );
};

// ============================================================
// 7. DICE, COIN & TABLETOP TOOLS MODAL
// ============================================================
export const ArenaDiceModal: React.FC<{
  open: boolean;
  onAction: (action: ArenaActionPayload) => void;
  onClose: () => void;
}> = ({ open, onAction, onClose }) => {
  const titleId = useId();
  if (!open) return null;

  const dice = [4, 6, 8, 10, 12, 20, 100];

  return (
    <FocusTrapDialog
      open={true}
      onEscape={onClose}
      aria-labelledby={titleId}
      className="fixed inset-0 z-[90] bg-black/80 backdrop-blur-sm flex items-center justify-center p-4"
    >
      <div className="w-full max-w-md rounded-2xl vault-panel border border-indigo-500/40 p-5 space-y-4">
        <div className="flex items-center justify-between">
          <h2 id={titleId} className="font-display text-lg font-bold text-white flex items-center gap-2">
            <Dices className="w-5 h-5 text-indigo-400" /> Dadi, Moneta &amp; Sorteggio
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Chiudi dadi"
            className="p-2 rounded-xl text-slate-400 hover:text-white hover:bg-white/10 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <p className="text-xs text-slate-400">
          Ogni lancio viene eseguito sul server e pubblicato subito nel Registro Azioni per tutti i giocatori.
        </p>

        <div className="grid grid-cols-4 gap-2">
          {dice.map((sides) => (
            <button
              key={sides}
              type="button"
              onClick={() => {
                onAction({ type: 'roll_dice', sides, count: 1 });
                onClose();
              }}
              className="py-3 rounded-xl bg-slate-900 hover:bg-indigo-600/25 border border-slate-700 hover:border-indigo-400/60 text-sm font-mono font-bold text-white cursor-pointer transition"
            >
              d{sides}
            </button>
          ))}
          <button
            type="button"
            onClick={() => {
              onAction({ type: 'flip_coin', count: 1 });
              onClose();
            }}
            className="py-3 rounded-xl bg-amber-500/15 hover:bg-amber-500/30 border border-amber-400/45 text-xs font-bold text-amber-200 flex items-center justify-center gap-1 cursor-pointer"
          >
            <Coins className="w-4 h-4" /> Moneta
          </button>
        </div>

        <button
          type="button"
          onClick={() => {
            onAction({ type: 'high_roll' });
            onClose();
          }}
          className="w-full py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-semibold flex items-center justify-center gap-2 cursor-pointer"
        >
          <Dices className="w-4 h-4" /> High-Roll (d20 per tutti i giocatori)
        </button>
      </div>
    </FocusTrapDialog>
  );
};

// ============================================================
// 8. ADD ABILITY TO STACK MODAL
// ============================================================
export const ArenaStackAbilityModal: React.FC<{
  open: boolean;
  onAdd: (label: string, targetDesc?: string) => void;
  onClose: () => void;
}> = ({ open, onAdd, onClose }) => {
  const titleId = useId();
  const [label, setLabel] = useState('');
  const [targetDesc, setTargetDesc] = useState('');
  if (!open) return null;

  return (
    <FocusTrapDialog
      open={true}
      onEscape={onClose}
      aria-labelledby={titleId}
      className="fixed inset-0 z-[90] bg-black/80 backdrop-blur-sm flex items-center justify-center p-4"
    >
      <form
        className="w-full max-w-md rounded-2xl vault-panel border border-indigo-500/40 p-5 space-y-3.5 text-xs"
        onSubmit={(e) => {
          e.preventDefault();
          if (!label.trim()) return;
          onAdd(label.trim(), targetDesc.trim() || undefined);
          setLabel('');
          setTargetDesc('');
          onClose();
        }}
      >
        <div className="flex items-center justify-between">
          <h2 id={titleId} className="font-display text-base font-bold text-white flex items-center gap-2">
            <Flame className="w-4 h-4 text-amber-400" /> Aggiungi Abilità in Pila
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Chiudi aggiungi abilità"
            className="p-1.5 rounded-xl text-slate-400 hover:text-white cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <input
          type="text"
          autoFocus
          required
          maxLength={140}
          value={label}
          onChange={(e) => setLabel(e.target.value)}
          placeholder="Es. Innesco Rhystic Study, Attivata Boseiju..."
          className="w-full px-3 py-2.5 rounded-xl bg-slate-950 border border-slate-700 text-white"
        />
        <input
          type="text"
          maxLength={140}
          value={targetDesc}
          onChange={(e) => setTargetDesc(e.target.value)}
          placeholder="Bersaglio opzionale (es. Sol Ring di Marco)"
          className="w-full px-3 py-2.5 rounded-xl bg-slate-950 border border-slate-700 text-white"
        />

        <div className="flex justify-end gap-2 pt-1">
          <button
            type="button"
            onClick={onClose}
            className="px-3.5 py-2 rounded-xl bg-slate-800 text-slate-300 font-semibold cursor-pointer"
          >
            Annulla
          </button>
          <button
            type="submit"
            className="px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white font-semibold cursor-pointer"
          >
            Metti in Pila
          </button>
        </div>
      </form>
    </FocusTrapDialog>
  );
};

// ============================================================
// 9. MATCH SUMMARY & SAVE HISTORY MODAL
// ============================================================
export const ArenaMatchSummaryModal: React.FC<{
  state: ArenaProjectedState;
  isHost: boolean;
  saved: boolean;
  onSaveHistory: (entry: Omit<MatchHistoryEntry, 'id'>) => Promise<void>;
  onRematch: () => void;
  onExit: () => void;
}> = ({ state, isHost, saved, onSaveHistory, onRematch, onExit }) => {
  const titleId = useId();
  const [saving, setSaving] = useState(false);
  const [notes, setNotes] = useState('');

  const durationSeconds =
    state.startedAt && state.finishedAt
      ? Math.max(1, Math.round((state.finishedAt - state.startedAt) / 1000))
      : state.startedAt
        ? Math.max(1, Math.round((Date.now() - state.startedAt) / 1000))
        : 60;

  const winnerPlayer = state.players.find((p) => p.uid === state.winnerUid) || null;

  const handleSave = async () => {
    if (saving || saved) return;
    setSaving(true);
    try {
      const noteText = `[Arena Online · ${state.roomCode}]${notes.trim() ? ` ${notes.trim()}` : ''}`;
      await onSaveHistory({
        date: state.finishedAt || Date.now(),
        format: state.settings.format,
        players: state.players.map((p) => ({
          name: p.name,
          deckId: p.deckId,
          deckName: p.deckName,
          finalLife: p.life,
          eliminated: p.eliminated,
        })),
        winnerName: state.winnerName || winnerPlayer?.name || 'Pareggio',
        winnerDeckId: winnerPlayer?.deckId,
        winnerDeckName: winnerPlayer?.deckName,
        turns: Math.max(1, state.turnNumber),
        durationSeconds,
        notes: noteText.slice(0, 280),
      });
    } finally {
      setSaving(false);
    }
  };

  return (
    <FocusTrapDialog
      open={true}
      onEscape={onExit}
      aria-labelledby={titleId}
      className="fixed inset-0 z-[92] bg-black/80 backdrop-blur-sm flex items-center justify-center p-4"
    >
      <div className="w-full max-w-lg rounded-2xl vault-panel border border-amber-400/50 p-6 space-y-4 text-center">
        <div className="mx-auto w-14 h-14 rounded-2xl bg-amber-500/20 border border-amber-400/50 flex items-center justify-center">
          <Trophy className="w-7 h-7 text-amber-300" />
        </div>
        <div className="space-y-1">
          <h2 id={titleId} className="font-display text-2xl font-bold text-white">
            {state.winnerName ? `Vince ${state.winnerName}!` : 'Partita Terminata'}
          </h2>
          <p className="text-xs text-slate-400">
            {state.settings.format} · {state.turnNumber} turni · {Math.floor(durationSeconds / 60)}m{' '}
            {durationSeconds % 60}s
          </p>
        </div>

        <div className="space-y-1.5 text-left">
          {state.players.map((p) => (
            <div
              key={p.uid}
              className={`px-3 py-2 rounded-xl border text-xs flex items-center justify-between ${
                p.uid === state.winnerUid
                  ? 'bg-emerald-500/15 border-emerald-400/50 text-emerald-100'
                  : 'bg-slate-900/80 border-slate-800 text-slate-300'
              }`}
            >
              <div>
                <div className="font-semibold">
                  {p.uid === state.winnerUid ? '🏆 ' : ''}
                  {p.name}
                </div>
                {p.deckName && <div className="text-[10px] text-slate-400">{p.deckName}</div>}
              </div>
              <div className="text-right font-mono">
                <div className="font-bold">❤️ {p.life}</div>
                {p.eliminationReason && (
                  <div className="text-[10px] text-rose-300">{p.eliminationReason}</div>
                )}
              </div>
            </div>
          ))}
        </div>

        {!state.soloMode && (
          <div className="space-y-2 text-left">
            <input
              type="text"
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              maxLength={180}
              placeholder="Nota opzionale per lo storico (es. chiusura di combo al turno 7)..."
              className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-700 text-xs text-white"
            />
            <button
              type="button"
              disabled={saving || saved}
              onClick={handleSave}
              className={`w-full py-2.5 rounded-xl text-xs font-semibold flex items-center justify-center gap-2 cursor-pointer transition ${
                saved
                  ? 'bg-emerald-500/20 border border-emerald-400/40 text-emerald-200'
                  : 'bg-amber-600 hover:bg-amber-500 text-white'
              }`}
            >
              <Check className="w-4 h-4" />
              {saved ? 'Salvata nello Storico Partite!' : saving ? 'Salvataggio...' : 'Salva nello Storico Partite & V/S Amici'}
            </button>
          </div>
        )}

        <div className="flex flex-wrap gap-2 pt-1">
          {isHost && (
            <button
              type="button"
              onClick={onRematch}
              className="flex-1 py-2.5 px-4 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-semibold flex items-center justify-center gap-1.5 cursor-pointer"
            >
              <RotateCcw className="w-4 h-4" /> Rivincita
            </button>
          )}
          <button
            type="button"
            onClick={onExit}
            className="flex-1 py-2.5 px-4 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-semibold cursor-pointer"
          >
            Torna alla Lobby Arena
          </button>
        </div>
      </div>
    </FocusTrapDialog>
  );
};

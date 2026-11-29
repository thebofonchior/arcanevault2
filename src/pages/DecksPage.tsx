import React, { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import {
  Plus,
  Layers,
  FolderPlus,
  Upload,
  Trash2,
  Globe,
  Trophy,
  X,
  Loader2,
  Scale,
  ShoppingCart,
  Edit3,
  ArrowLeft,
  Crown,
  Search,
} from 'lucide-react';
import { useVaultStore } from '../store/useVaultStore';
import type { DeckCard, DeckFolder, DeckFormat } from '../types/mtg';
import {
  ACCENT_COLORS,
  formatEur,
  generateId,
  getFallbackCardSvg,
  handleCardImgError,
  resolveColorHex,
} from '../lib/mtgUtils';
import { evaluateCommanderBracket, getDeckColorIdentity } from '../lib/analytics';
import { parseImportContentAuto } from '../lib/parsers';
import {
  findResolvedCard,
  resolveScryfallEntriesBatch,
  scryfallToDeckCard,
  searchScryfall,
  type ScryfallCard,
} from '../lib/scryfall';
import { ColorIdentityPips, ManaPip } from '../components/ManaSymbol';
import { DeckCompareModal } from '../components/DeckCompareModal';
import { ShoppingListModal } from '../components/ShoppingListModal';
import { ConfirmModal } from '../components/ConfirmModal';

const FORMATS: DeckFormat[] = [
  'Commander',
  'Standard',
  'Modern',
  'Pioneer',
  'Pauper',
  'Legacy',
  'Vintage',
  'Brawl',
  'Oathbreaker',
  'Casual',
];

export const DecksPage: React.FC = () => {
  const navigate = useNavigate();
  const decks = useVaultStore((s) => s.decks);
  const collection = useVaultStore((s) => s.collection);
  const folders = useVaultStore((s) => s.meta.deckFolders);
  const priceSettings = useVaultStore((s) => s.meta.priceSettings);
  const createDeck = useVaultStore((s) => s.createDeck);
  const saveDeck = useVaultStore((s) => s.saveDeck);
  const deleteDeck = useVaultStore((s) => s.deleteDeck);
  const addDeckFolder = useVaultStore((s) => s.addDeckFolder);
  const updateDeckFolder = useVaultStore((s) => s.updateDeckFolder);
  const deleteDeckFolder = useVaultStore((s) => s.deleteDeckFolder);
  const addToast = useVaultStore((s) => s.addToast);

  const [activeFolder, setActiveFolder] = useState<string>('ALL');
  const [dragDeckId, setDragDeckId] = useState<string | null>(null);
  const [dragOverFolderId, setDragOverFolderId] = useState<string | null>(null);

  // Modals
  const [newModal, setNewModal] = useState(false);
  const [compareOpen, setCompareOpen] = useState(false);
  const [wantsOpen, setWantsOpen] = useState(false);
  const [folderModalOpen, setFolderModalOpen] = useState(false);
  const [editingFolder, setEditingFolder] = useState<DeckFolder | null>(null);
  const [confirmState, setConfirmState] = useState<{
    title: string;
    message: string;
    onConfirm: () => void;
  } | null>(null);

  // Folder Modal Form
  const [fName, setFName] = useState('');
  const [fDesc, setFDesc] = useState('');
  const [fColor, setFColor] = useState('#a855f7');
  const [fDeckIds, setFDeckIds] = useState<string[]>([]);

  // New Deck + Integrated Commander Picker + Optional Import Form
  const [name, setName] = useState('');
  const [format, setFormat] = useState<DeckFormat>('Commander');
  const [folderId, setFolderId] = useState('');
  const [description, setDescription] = useState('');
  const [colorIdentity, setColorIdentity] = useState<string[]>([]);
  const [pickedCommanders, setPickedCommanders] = useState<DeckCard[]>([]);
  const [cmdQuery, setCmdQuery] = useState('');
  const [cmdResults, setCmdResults] = useState<ScryfallCard[]>([]);
  const [cmdLoading, setCmdLoading] = useState(false);
  const [initialListText, setInitialListText] = useState('');
  const [initialListFilename, setInitialListFilename] = useState('');
  const [creating, setCreating] = useState(false);

  // Live Commander search (is:commander multilingual)
  useEffect(() => {
    if (!newModal || cmdQuery.trim().length < 2) {
      setCmdResults([]);
      return;
    }
    let alive = true;
    const t = setTimeout(async () => {
      setCmdLoading(true);
      try {
        const res = await searchScryfall(`${cmdQuery.trim()} is:commander game:paper`, {
          order: 'edhrec',
          includeMultilingual: true,
        });
        if (alive) setCmdResults(res.data.slice(0, 8));
      } catch {
        if (alive) setCmdResults([]);
      } finally {
        if (alive) setCmdLoading(false);
      }
    }, 300);
    return () => {
      alive = false;
      clearTimeout(t);
    };
  }, [cmdQuery, newModal]);

  const ownedCommanderMatches = useMemo(() => {
    if (cmdQuery.trim().length < 2) return [];
    const q = cmdQuery.trim().toLowerCase();
    return collection
      .filter(
        (c) =>
          (c.typeLine || '').toLowerCase().includes('legendary') &&
          `${c.name} ${c.printedName || ''}`.toLowerCase().includes(q)
      )
      .slice(0, 4);
  }, [collection, cmdQuery]);

  const filteredDecks = useMemo(() => {
    return decks.filter((d) => {
      if (activeFolder === 'ALL') return true;
      if (activeFolder === 'UNFILED') return !d.folderId;
      return d.folderId === activeFolder;
    });
  }, [decks, activeFolder]);

  const unfiledCount = useMemo(() => decks.filter((d) => !d.folderId).length, [decks]);
  const activeFolderObj = folders.find((f) => f.id === activeFolder) || null;

  const openNewDeckModal = (defaultFolderId = '') => {
    setName('');
    setFormat('Commander');
    setFolderId(defaultFolderId || (activeFolder !== 'ALL' && activeFolder !== 'UNFILED' ? activeFolder : ''));
    setDescription('');
    setColorIdentity([]);
    setPickedCommanders([]);
    setCmdQuery('');
    setInitialListText('');
    setInitialListFilename('');
    setNewModal(true);
  };

  const openFolderModal = (folder: DeckFolder | null) => {
    setEditingFolder(folder);
    setFName(folder?.name || '');
    setFDesc(folder?.description || '');
    setFColor(resolveColorHex(folder?.color || '#a855f7'));
    setFDeckIds(folder ? decks.filter((d) => d.folderId === folder.id).map((d) => d.id) : []);
    setFolderModalOpen(true);
  };

  const handleSaveFolder = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!fName.trim()) return;
    if (editingFolder) {
      await updateDeckFolder(
        { ...editingFolder, name: fName.trim(), description: fDesc.trim(), color: fColor },
        fDeckIds
      );
      addToast(`Cartella "${fName.trim()}" aggiornata!`, 'success');
    } else {
      const created = await addDeckFolder({
        name: fName.trim(),
        description: fDesc.trim(),
        color: fColor,
      });
      if (fDeckIds.length) {
        await updateDeckFolder(created, fDeckIds);
      }
      addToast(`Cartella "${created.name}" creata!`, 'success');
    }
    setFolderModalOpen(false);
  };

  const pickCommanderCard = (dc: DeckCard) => {
    if (pickedCommanders.length >= 2) {
      addToast('Massimo 2 Comandanti (Comandante + Partner).', 'warning');
      return;
    }
    const next = [...pickedCommanders, { ...dc, qty: 1, isCommander: true }];
    setPickedCommanders(next);
    const mergedCi = Array.from(
      new Set(next.flatMap((c) => c.colorIdentity || c.colors || []))
    ).filter((x) => ['W', 'U', 'B', 'R', 'G'].includes(x));
    setColorIdentity(mergedCi);
    if (!name.trim()) setName(dc.name);
    setCmdQuery('');
    setCmdResults([]);
  };

  const handleCreateDeck = async (e: React.FormEvent) => {
    e.preventDefault();
    setCreating(true);
    try {
      let commander: DeckCard | null = pickedCommanders[0] || null;
      let partnerCommander: DeckCard | null = pickedCommanders[1] || null;
      const mainboard: DeckCard[] = [];
      const sideboard: DeckCard[] = [];
      const maybeboard: DeckCard[] = [];
      const groupSet = new Set<string>(['Ramp', 'Card Draw', 'Rimozione']);

      if (initialListText.trim()) {
        const parsed = parseImportContentAuto(initialListText, initialListFilename);
        if (parsed.entries.length > 0) {
          const lookup = await resolveScryfallEntriesBatch(parsed.entries);
          for (const p of parsed.entries) {
            const sc = findResolvedCard(p, lookup);
            const item: DeckCard = sc
              ? {
                  ...scryfallToDeckCard(sc, p.qty, priceSettings),
                  id: generateId('dc'),
                  foil: p.foil,
                  customGroups: p.customGroups,
                }
              : {
                  id: generateId('dc'),
                  name: p.name,
                  setCode: p.setCode,
                  qty: p.qty,
                  foil: p.foil,
                  customGroups: p.customGroups,
                };
            p.customGroups?.forEach((g) => groupSet.add(g));

            if (p.zone === 'commander') {
              if (!commander) commander = { ...item, qty: 1, isCommander: true };
              else if (!partnerCommander) partnerCommander = { ...item, qty: 1, isCommander: true };
              else mainboard.push(item);
            } else if (p.zone === 'sideboard') {
              sideboard.push(item);
            } else if (p.zone === 'maybeboard') {
              maybeboard.push(item);
            } else {
              mainboard.push(item);
            }
          }
        }
      }

      const finalName = name.trim() || commander?.name || 'Nuovo Mazzo';
      const created = await createDeck({
        name: finalName,
        format,
        folderId: folderId || undefined,
        description: description.trim(),
        colorIdentity: colorIdentity.length ? colorIdentity : undefined,
        coverImage: commander?.image || mainboard[0]?.image,
        commander,
        partnerCommander,
        mainboard,
        sideboard,
        maybeboard,
        customGroups: Array.from(groupSet).map((g, i) => ({
          id: generateId('cg'),
          name: g,
          color: ['#10b981', '#38bdf8', '#f43f5e', '#a855f7', '#fbbf24'][i % 5],
        })),
      });

      setNewModal(false);
      addToast(`Mazzo "${created.name}" creato e salvato!`, 'success');
      navigate(`/decks/${created.id}`);
    } catch (err) {
      addToast((err as Error).message || 'Errore durante la creazione del mazzo.', 'error');
    } finally {
      setCreating(false);
    }
  };

  const handleDropOnFolder = async (targetFolderId: string | undefined) => {
    setDragOverFolderId(null);
    if (!dragDeckId) return;
    const deck = decks.find((d) => d.id === dragDeckId);
    setDragDeckId(null);
    if (!deck || deck.folderId === targetFolderId) return;
    await saveDeck({ ...deck, folderId: targetFolderId });
    addToast(`"${deck.name}" spostato!`, 'success');
  };

  return (
    <div className="space-y-5">
      {/* Header */}
      <div className="vault-panel rounded-2xl p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="font-display text-xl sm:text-2xl font-bold text-white flex items-center gap-2">
              <Layers className="w-6 h-6 text-indigo-400" /> I tuoi Mazzi
            </h1>
            <p className="text-xs text-slate-400">
              Trascina i mazzi sulle cartelle per organizzarli, confronta liste o genera la lista Cardmarket consolidata.
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            {decks.length >= 2 && (
              <button
                type="button"
                onClick={() => setCompareOpen(true)}
                className="px-3 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
              >
                <Scale className="w-3.5 h-3.5 text-indigo-300" /> Confronta Mazzi
              </button>
            )}
            <button
              type="button"
              onClick={() => setWantsOpen(true)}
              className="px-3 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
            >
              <ShoppingCart className="w-3.5 h-3.5 text-amber-300" /> Lista Cardmarket
            </button>
            <button
              type="button"
              onClick={() => openFolderModal(null)}
              className="px-3 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
            >
              <FolderPlus className="w-3.5 h-3.5 text-purple-300" /> Nuova Cartella
            </button>
            <button
              type="button"
              onClick={() => openNewDeckModal()}
              className="px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
            >
              <Plus className="w-4 h-4" /> Nuovo Mazzo / Importa
            </button>
          </div>
        </div>

        {/* Filter pills incl. Senza Cartella */}
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <button
            type="button"
            onClick={() => setActiveFolder('ALL')}
            className={`px-3 py-1.5 rounded-xl font-semibold border cursor-pointer ${
              activeFolder === 'ALL'
                ? 'bg-indigo-600/25 border-indigo-500 text-indigo-100'
                : 'bg-slate-900 border-slate-800 text-slate-400'
            }`}
          >
            🌐 Tutti ({decks.length})
          </button>
          <button
            type="button"
            onDragOver={(e) => {
              e.preventDefault();
              setDragOverFolderId('UNFILED');
            }}
            onDragLeave={() => setDragOverFolderId(null)}
            onDrop={() => handleDropOnFolder(undefined)}
            onClick={() => setActiveFolder('UNFILED')}
            className={`px-3 py-1.5 rounded-xl font-semibold border cursor-pointer ${
              activeFolder === 'UNFILED' || dragOverFolderId === 'UNFILED'
                ? 'bg-indigo-600/25 border-indigo-400 text-indigo-100'
                : 'bg-slate-900 border-slate-800 text-slate-400'
            }`}
          >
            ⚔️ Senza Cartella ({unfiledCount})
          </button>
        </div>

        {/* Visual Folder Cards Shelf (with Drag & Drop!) */}
        {activeFolder === 'ALL' && folders.length > 0 && (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3 pt-1">
            {folders.map((f) => {
              const fDecks = decks.filter((d) => d.folderId === f.id);
              const fVal = fDecks.reduce(
                (sum, d) =>
                  sum +
                  (d.commander?.priceEur || 0) +
                  (d.partnerCommander?.priceEur || 0) +
                  [...d.mainboard, ...d.sideboard].reduce((s, c) => s + (c.priceEur || 0) * (c.qty || 1), 0),
                0
              );
              const isOver = dragOverFolderId === f.id;
              return (
                <div
                  key={f.id}
                  onDragOver={(e) => {
                    e.preventDefault();
                    setDragOverFolderId(f.id);
                  }}
                  onDragLeave={() => setDragOverFolderId(null)}
                  onDrop={() => handleDropOnFolder(f.id)}
                  onClick={() => setActiveFolder(f.id)}
                  className={`rounded-2xl bg-slate-900/85 border overflow-hidden transition cursor-pointer ${
                    isOver
                      ? 'border-indigo-400 ring-2 ring-indigo-500/50 scale-[1.01]'
                      : 'border-slate-800 hover:border-indigo-500/50'
                  }`}
                >
                  <div className="h-1.5 w-full" style={{ backgroundColor: resolveColorHex(f.color) }} />
                  <div className="p-3.5 flex items-center justify-between gap-2">
                    <div className="min-w-0">
                      <div className="font-display text-sm font-bold text-white truncate">
                        📁 {f.name}
                      </div>
                      {f.description && (
                        <div className="text-[11px] text-slate-400 truncate">{f.description}</div>
                      )}
                      <div className="text-xs text-slate-300 mt-1">
                        {fDecks.length} mazz{fDecks.length === 1 ? 'o' : 'i'} •{' '}
                        <strong className="text-emerald-300">{formatEur(fVal)}</strong>
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        openFolderModal(f);
                      }}
                      className="p-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 cursor-pointer"
                    >
                      <Edit3 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}

        {/* Active Folder Banner */}
        {activeFolderObj && (
          <div
            className="rounded-2xl bg-slate-900/90 border border-slate-800 p-4 flex flex-wrap items-center justify-between gap-3"
            style={{ borderLeftWidth: 4, borderLeftColor: resolveColorHex(activeFolderObj.color) }}
          >
            <div>
              <button
                type="button"
                onClick={() => setActiveFolder('ALL')}
                className="text-xs text-indigo-300 hover:underline flex items-center gap-1 cursor-pointer"
              >
                <ArrowLeft className="w-3.5 h-3.5" /> Tutte le Cartelle
              </button>
              <div className="font-display text-lg font-bold text-white">📁 {activeFolderObj.name}</div>
              {activeFolderObj.description && (
                <div className="text-xs text-slate-400">{activeFolderObj.description}</div>
              )}
            </div>
            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => openNewDeckModal(activeFolderObj.id)}
                className="px-3 py-1.5 rounded-xl bg-indigo-600 text-white text-xs font-semibold cursor-pointer"
              >
                + Nuovo Mazzo qui
              </button>
              <button
                type="button"
                onClick={() => openFolderModal(activeFolderObj)}
                className="px-3 py-1.5 rounded-xl bg-slate-800 text-slate-200 text-xs cursor-pointer"
              >
                ✎ Modifica
              </button>
              <button
                type="button"
                onClick={() =>
                  setConfirmState({
                    title: 'Elimina Cartella',
                    message: `Eliminare la cartella "${activeFolderObj.name}"? I mazzi al suo interno resteranno intatti (senza cartella).`,
                    onConfirm: async () => {
                      await deleteDeckFolder(activeFolderObj.id);
                      setActiveFolder('ALL');
                      setConfirmState(null);
                    },
                  })
                }
                className="px-3 py-1.5 rounded-xl bg-rose-500/15 border border-rose-500/35 text-rose-300 text-xs cursor-pointer"
              >
                ✕ Elimina
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Deck Cards Grid */}
      {filteredDecks.length === 0 ? (
        <div className="vault-panel rounded-2xl p-12 text-center space-y-3">
          <p className="text-slate-300 font-medium">Nessun mazzo presente in questa vista.</p>
          <button
            type="button"
            onClick={() => openNewDeckModal()}
            className="px-4 py-2 rounded-xl bg-indigo-600 text-white text-xs font-semibold cursor-pointer"
          >
            + Crea il tuo primo mazzo
          </button>
        </div>
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
          {filteredDecks.map((d) => {
            const totalCards =
              (d.commander ? 1 : 0) +
              (d.partnerCommander ? 1 : 0) +
              d.mainboard.reduce((s, c) => s + (c.qty || 1), 0);
            const totalPrice =
              (d.commander?.priceEur || 0) +
              (d.partnerCommander?.priceEur || 0) +
              [...d.mainboard, ...d.sideboard].reduce((s, c) => s + (c.priceEur || 0) * (c.qty || 1), 0);
            const bracket = d.format === 'Commander' ? evaluateCommanderBracket(d) : null;
            const ci = getDeckColorIdentity(d);
            const cover = d.coverImage || d.commander?.image || d.mainboard[0]?.image;

            return (
              <div
                key={d.id}
                draggable
                onDragStart={() => setDragDeckId(d.id)}
                onDragEnd={() => {
                  setDragDeckId(null);
                  setDragOverFolderId(null);
                }}
                className="vault-panel rounded-2xl overflow-hidden hover:border-indigo-500/50 transition flex flex-col"
              >
                <Link to={`/decks/${d.id}`} className="relative h-40 bg-slate-900 overflow-hidden block group">
                  <img
                    src={cover || getFallbackCardSvg(d.name)}
                    alt={d.name}
                    onError={(e) => handleCardImgError(e, d.commander?.name || d.name, d.commander?.scryfallId)}
                    className="w-full h-full object-cover object-top opacity-75 group-hover:scale-105 transition duration-300"
                  />
                  <div className="absolute inset-0 bg-gradient-to-t from-[#0d0f17] via-[#0d0f17]/45 to-transparent" />
                  <div className="absolute top-2.5 left-2.5 right-2.5 flex items-center justify-between gap-1.5">
                    <div className="flex items-center gap-1.5 flex-wrap">
                      <span className="px-2 py-0.5 rounded-md bg-black/75 border border-slate-700 text-[10px] font-bold text-indigo-200">
                        {d.format}
                      </span>
                      {bracket && (
                        <span
                          className="px-2 py-0.5 rounded-md bg-black/75 border text-[10px] font-bold flex items-center gap-1"
                          style={{ borderColor: bracket.accentColor, color: bracket.accentColor }}
                        >
                          <Trophy className="w-2.5 h-2.5" /> B{bracket.bracket}
                        </span>
                      )}
                      {d.isPublic && (
                        <span className="px-2 py-0.5 rounded-md bg-emerald-600/80 text-[10px] font-bold text-white flex items-center gap-1">
                          <Globe className="w-2.5 h-2.5" /> Pubblico
                        </span>
                      )}
                    </div>
                    {ci.length > 0 && (
                      <div className="px-1.5 py-0.5 rounded-full bg-black/65">
                        <ColorIdentityPips colors={ci} size="xs" />
                      </div>
                    )}
                  </div>
                  <div className="absolute bottom-2.5 left-3 right-3">
                    <h2 className="font-display text-lg font-bold text-white truncate">{d.name}</h2>
                    {d.commander && (
                      <p className="text-[11px] text-slate-300 truncate">
                        👑 {d.commander.name}
                        {d.partnerCommander ? ` + ${d.partnerCommander.name}` : ''}
                      </p>
                    )}
                  </div>
                </Link>

                <div className="p-3.5 space-y-2.5 flex-1 flex flex-col justify-between border-t border-slate-800/80 text-xs">
                  {d.description && (
                    <p className="text-[11px] text-slate-400 line-clamp-2">{d.description}</p>
                  )}

                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-3 text-slate-400">
                      <span>
                        <strong className="text-slate-100">{totalCards}</strong> carte
                      </span>
                      <span className="text-emerald-300 font-bold">{formatEur(totalPrice)}</span>
                    </div>

                    <div className="flex items-center gap-1.5">
                      {folders.length > 0 && (
                        <select
                          value={d.folderId || ''}
                          onChange={(e) => saveDeck({ ...d, folderId: e.target.value || undefined })}
                          className="px-2 py-1 rounded-lg bg-slate-900 border border-slate-700 text-[10px] text-slate-300 max-w-[110px]"
                        >
                          <option value="">Senza cartella</option>
                          {folders.map((f) => (
                            <option key={f.id} value={f.id}>
                              📁 {f.name}
                            </option>
                          ))}
                        </select>
                      )}
                      <Link
                        to={`/decks/${d.id}`}
                        className="px-3 py-1.5 rounded-lg bg-indigo-600/25 hover:bg-indigo-600/40 text-indigo-200 font-semibold"
                      >
                        Apri
                      </Link>
                      <button
                        type="button"
                        onClick={() =>
                          setConfirmState({
                            title: 'Elimina Mazzo',
                            message: `Sei sicuro di voler eliminare definitivamente il mazzo "${d.name}"?`,
                            onConfirm: async () => {
                              await deleteDeck(d.id);
                              setConfirmState(null);
                            },
                          })
                        }
                        className="p-1.5 rounded-lg text-slate-500 hover:text-rose-400 hover:bg-rose-500/10 cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* New Deck + Commander Picker + Initial Import Modal */}
      {newModal && (
        <div className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-3 sm:p-4">
          <form
            onSubmit={handleCreateDeck}
            className="vault-panel w-full max-w-2xl max-h-[92vh] overflow-y-auto rounded-2xl p-5 space-y-4"
          >
            <div className="flex items-center justify-between border-b border-slate-800 pb-3">
              <h2 className="font-display text-lg font-bold text-white">Nuovo Mazzo / Importa Lista</h2>
              <button type="button" onClick={() => setNewModal(false)} className="text-slate-400 hover:text-white">
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
              <div className="sm:col-span-1">
                <label className="block text-slate-400 mb-1">Nome Mazzo</label>
                <input
                  type="text"
                  autoFocus
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="Es. Atraxa Proliferate"
                  className="w-full px-3 py-2 rounded-xl bg-slate-900 border border-slate-700 text-white"
                />
              </div>
              <div>
                <label className="block text-slate-400 mb-1">Formato</label>
                <select
                  value={format}
                  onChange={(e) => setFormat(e.target.value as DeckFormat)}
                  className="w-full px-3 py-2 rounded-xl bg-slate-900 border border-slate-700 text-white"
                >
                  {FORMATS.map((f) => (
                    <option key={f} value={f}>
                      {f}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-slate-400 mb-1">Cartella</label>
                <select
                  value={folderId}
                  onChange={(e) => setFolderId(e.target.value)}
                  className="w-full px-3 py-2 rounded-xl bg-slate-900 border border-slate-700 text-white"
                >
                  <option value="">Nessuna</option>
                  {folders.map((f) => (
                    <option key={f.id} value={f.id}>
                      📁 {f.name}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            {/* Commander / Partner Picker (up to 2) */}
            {(format === 'Commander' || format === 'Brawl' || format === 'Oathbreaker') && (
              <div className="p-3.5 rounded-xl bg-slate-900/80 border border-amber-500/25 space-y-2.5 text-xs">
                <div className="font-bold text-amber-300 flex items-center gap-1.5">
                  <Crown className="w-4 h-4" /> Scegli Comandante (+ Partner opzionale)
                </div>

                {pickedCommanders.length > 0 && (
                  <div className="flex flex-wrap gap-2">
                    {pickedCommanders.map((cmd, idx) => (
                      <div
                        key={cmd.id}
                        className="flex items-center gap-2 px-2.5 py-1.5 rounded-xl bg-amber-500/15 border border-amber-500/35 text-amber-100"
                      >
                        <img
                          src={cmd.image || getFallbackCardSvg(cmd.name)}
                          alt={cmd.name}
                          className="w-6 h-8 rounded object-cover"
                        />
                        <span className="font-semibold">
                          {idx === 0 ? '👑' : '🤝'} {cmd.name}
                        </span>
                        <button
                          type="button"
                          onClick={() => setPickedCommanders((prev) => prev.filter((x) => x.id !== cmd.id))}
                          className="text-amber-300 hover:text-white cursor-pointer"
                        >
                          <X className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    ))}
                  </div>
                )}

                <div className="relative">
                  <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={cmdQuery}
                    onChange={(e) => setCmdQuery(e.target.value)}
                    placeholder="Cerca creatura leggendaria / comandante (Collezione + Scryfall)..."
                    className="w-full pl-8 pr-8 py-2 rounded-xl bg-slate-950 border border-slate-700 text-white"
                  />
                  {cmdLoading && (
                    <Loader2 className="w-3.5 h-3.5 animate-spin text-indigo-400 absolute right-3 top-1/2 -translate-y-1/2" />
                  )}
                </div>

                {(ownedCommanderMatches.length > 0 || cmdResults.length > 0) && (
                  <div className="max-h-44 overflow-y-auto divide-y divide-slate-800 rounded-xl bg-slate-950 border border-slate-800">
                    {ownedCommanderMatches.map((c) => (
                      <button
                        key={`own_${c.id}`}
                        type="button"
                        onClick={() =>
                          pickCommanderCard({
                            id: generateId('cmd'),
                            scryfallId: c.scryfallId,
                            name: c.name,
                            setCode: c.setCode,
                            typeLine: c.typeLine,
                            manaCost: c.manaCost,
                            cmc: c.cmc,
                            colors: c.colors,
                            colorIdentity: c.colorIdentity,
                            oracleText: c.oracleText,
                            image: c.image,
                            imageBack: c.imageBack,
                            priceEur: c.priceEur,
                            qty: 1,
                            isCommander: true,
                          })
                        }
                        className="w-full p-2 text-left hover:bg-white/5 flex items-center justify-between gap-2 cursor-pointer"
                      >
                        <span className="font-semibold text-white truncate">{c.printedName || c.name}</span>
                        <span className="px-2 py-0.5 rounded bg-emerald-500/20 text-emerald-300 text-[10px] font-bold shrink-0">
                          ✓ In Collezione
                        </span>
                      </button>
                    ))}
                    {cmdResults.map((sc) => (
                      <button
                        key={sc.id}
                        type="button"
                        onClick={() =>
                          pickCommanderCard({
                            ...scryfallToDeckCard(sc, 1, priceSettings),
                            id: generateId('cmd'),
                            isCommander: true,
                          })
                        }
                        className="w-full p-2 text-left hover:bg-white/5 flex items-center justify-between gap-2 cursor-pointer"
                      >
                        <span className="text-slate-200 truncate">{sc.printed_name || sc.name}</span>
                        <ColorIdentityPips colors={sc.color_identity} size="xs" />
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}

            {/* Color Identity Checkboxes */}
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <span className="text-slate-400">Identità Colore:</span>
              {(['W', 'U', 'B', 'R', 'G'] as const).map((col) => {
                const on = colorIdentity.includes(col);
                return (
                  <button
                    key={col}
                    type="button"
                    onClick={() =>
                      setColorIdentity((prev) =>
                        prev.includes(col) ? prev.filter((x) => x !== col) : [...prev, col]
                      )
                    }
                    className={`p-1 rounded-lg border cursor-pointer ${
                      on ? 'bg-indigo-600/35 border-indigo-400' : 'bg-slate-900 border-slate-800 opacity-60'
                    }`}
                  >
                    <ManaPip symbol={col} size="md" />
                  </button>
                );
              })}
            </div>

            <div className="text-xs">
              <label className="block text-slate-400 mb-1">Descrizione / Note</label>
              <input
                type="text"
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="Strategia, combo principali, piano di gioco..."
                className="w-full px-3 py-2 rounded-xl bg-slate-900 border border-slate-700 text-white"
              />
            </div>

            {/* Integrated Optional TXT/CSV List Import */}
            <div className="space-y-2 pt-2 border-t border-slate-800 text-xs">
              <label className="text-slate-300 font-semibold flex items-center gap-1.5">
                <Upload className="w-3.5 h-3.5 text-emerald-400" /> Importa lista iniziale (opzionale — .TXT / .CSV)
              </label>
              <input
                type="file"
                accept=".txt,.csv,.dec,.mwdeck"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  if (!file) return;
                  setInitialListFilename(file.name);
                  if (!name) setName(file.name.replace(/\.(txt|csv|dec|mwdeck)$/i, ''));
                  const r = new FileReader();
                  r.onload = () => setInitialListText(String(r.result || ''));
                  r.readAsText(file);
                }}
                className="block w-full text-xs text-slate-300 file:mr-3 file:py-1.5 file:px-3 file:rounded-lg file:border-0 file:bg-indigo-600/25 file:text-indigo-200"
              />
              <textarea
                rows={5}
                value={initialListText}
                onChange={(e) => setInitialListText(e.target.value)}
                placeholder={`Lascia vuoto per iniziare da zero, oppure incolla:\nCommander\n1 Atraxa, Praetors' Voice\n\nDeck\n1 Sol Ring #Ramp`}
                className="w-full p-2.5 rounded-xl bg-slate-900 border border-slate-700 font-mono text-slate-100"
              />
            </div>

            <div className="flex justify-end gap-2 pt-2 border-t border-slate-800">
              <button
                type="button"
                onClick={() => setNewModal(false)}
                className="px-4 py-2 rounded-xl bg-slate-800 text-xs text-slate-300 cursor-pointer"
              >
                Annulla
              </button>
              <button
                type="submit"
                disabled={creating}
                className="px-5 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
              >
                {creating && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                {creating ? 'Creazione & Risoluzione Scryfall...' : 'Crea Mazzo'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Create / Edit Folder Modal with Multi-Deck Picker */}
      {folderModalOpen && (
        <div className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-4">
          <form onSubmit={handleSaveFolder} className="vault-panel max-w-md w-full rounded-2xl p-5 space-y-4 text-xs">
            <div className="flex items-center justify-between border-b border-slate-800 pb-3">
              <h3 className="font-display text-lg font-bold text-white">
                {editingFolder ? 'Modifica Cartella Mazzi' : 'Nuova Cartella Mazzi'}
              </h3>
              <button type="button" onClick={() => setFolderModalOpen(false)} className="text-slate-400 hover:text-white">
                <X className="w-5 h-5" />
              </button>
            </div>

            <div>
              <label className="block text-slate-400 mb-1">Nome Cartella *</label>
              <input
                type="text"
                required
                autoFocus
                value={fName}
                onChange={(e) => setFName(e.target.value)}
                placeholder="Es. Commander Bracket 3"
                className="w-full px-3 py-2 rounded-xl bg-slate-900 border border-slate-700 text-sm text-white"
              />
            </div>

            <div>
              <label className="block text-slate-400 mb-1">Descrizione</label>
              <input
                type="text"
                value={fDesc}
                onChange={(e) => setFDesc(e.target.value)}
                className="w-full px-3 py-2 rounded-xl bg-slate-900 border border-slate-700 text-white"
              />
            </div>

            <div>
              <label className="block text-slate-400 mb-1.5">Colore</label>
              <div className="flex flex-wrap gap-1.5">
                {ACCENT_COLORS.map((c) => (
                  <button
                    key={c.id}
                    type="button"
                    onClick={() => setFColor(c.hex)}
                    className={`px-2.5 py-1 rounded-lg border flex items-center gap-1 cursor-pointer ${
                      fColor === c.hex ? 'border-white text-white bg-white/10' : 'border-slate-700 text-slate-400'
                    }`}
                  >
                    <span className="w-2.5 h-2.5 rounded-full" style={{ backgroundColor: c.hex }} />
                    {c.label}
                  </button>
                ))}
              </div>
            </div>

            {decks.length > 0 && (
              <div>
                <label className="block text-slate-400 mb-1">Assegna Mazzi ({fDeckIds.length})</label>
                <div className="max-h-40 overflow-y-auto space-y-1 p-2 rounded-xl bg-slate-900 border border-slate-800">
                  {decks.map((d) => {
                    const checked = fDeckIds.includes(d.id);
                    return (
                      <label key={d.id} className="flex items-center gap-2 p-1 rounded hover:bg-white/5 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() =>
                            setFDeckIds((prev) =>
                              prev.includes(d.id) ? prev.filter((x) => x !== d.id) : [...prev, d.id]
                            )
                          }
                        />
                        <span className="text-slate-200 truncate">{d.name}</span>
                      </label>
                    );
                  })}
                </div>
              </div>
            )}

            <div className="flex justify-end gap-2 pt-2 border-t border-slate-800">
              <button
                type="button"
                onClick={() => setFolderModalOpen(false)}
                className="px-4 py-2 rounded-xl bg-slate-800 text-slate-300 cursor-pointer"
              >
                Annulla
              </button>
              <button
                type="submit"
                className="px-4 py-2 rounded-xl bg-indigo-600 text-white font-semibold cursor-pointer"
              >
                Salva Cartella
              </button>
            </div>
          </form>
        </div>
      )}

      <DeckCompareModal open={compareOpen} onClose={() => setCompareOpen(false)} />
      <ShoppingListModal open={wantsOpen} initialDeckId="ALL" onClose={() => setWantsOpen(false)} />
      <ConfirmModal
        open={Boolean(confirmState)}
        title={confirmState?.title || ''}
        message={confirmState?.message || ''}
        confirmLabel="Elimina"
        onConfirm={() => confirmState?.onConfirm()}
        onCancel={() => setConfirmState(null)}
      />
    </div>
  );
};

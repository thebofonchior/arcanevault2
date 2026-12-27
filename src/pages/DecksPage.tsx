import React, { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from 'react';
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
  Wand2,
  Users,
  Package,
} from 'lucide-react';
import { useVaultStore } from '../store/useVaultStore';
import {
  flattenFolderTreeOptions,
  getDirectChildren,
  getFolderBreadcrumbs,
  getFolderPathLabel,
  getSubtreeIds,
} from '../lib/folderTree';
import type { DeckCard, DeckFolder, DeckFormat } from '../types/mtg';
import {
  ACCENT_COLORS,
  formatEur,
  generateId,
  getCardImageUrl,
  getFallbackCardSvg,
  handleCardImgError,
  matchesSearchQuery,
  normalizeCardName,
  resolveColorHex,
  sanitizeScryfallImageUrl,
} from '../lib/mtgUtils';
import {
  evaluateCommanderBracket,
  fetchOfficialGameChangers,
  getDeckColorIdentity,
  isCardEligibleAsCommander,
  isCommanderLikeFormat,
  type LiveBracketComboInput,
} from '../lib/analytics';
import {
  findDeckCombosSpellbook,
  getCachedLiveCombosForBracket,
  getDeckComboSignature,
} from '../lib/spellbookCombos';
import { parseImportContentAuto } from '../lib/parsers';
import {
  extractScryfallPriceEur,
  findResolvedCard,
  isAbortError,
  resolveScryfallEntriesBatch,
  scryfallToDeckCard,
  searchCardsByName,
  type ScryfallCard,
} from '../lib/scryfall';
import { ColorIdentityPips, MANA_COLOR_NAMES, ManaPip } from '../components/ManaSymbol';
const DeckCompareModal = lazy(() =>
  import('../components/DeckCompareModal').then((m) => ({ default: m.DeckCompareModal }))
);
const ShoppingListModal = lazy(() =>
  import('../components/ShoppingListModal').then((m) => ({ default: m.ShoppingListModal }))
);
import { ConfirmModal } from '../components/ConfirmModal';
import { FocusTrapDialog } from '../components/FocusTrapDialog';
import { useDeviceMode } from '../lib/useDeviceMode';

const FORMATS: DeckFormat[] = [
  'Commander',
  'Historic Brawl',
  'Duel Commander',
  'Pauper Commander',
  'Standard',
  'Modern',
  'Pioneer',
  'Pauper',
  'Legacy',
  'Vintage',
  'Premodern',
  'Brawl',
  'Oathbreaker',
  'Casual',
];

export const DecksPage: React.FC = () => {
  const navigate = useNavigate();
  const decks = useVaultStore((s) => s.decks);
  const collection = useVaultStore((s) => s.collection);
  const albums = useVaultStore((s) => s.meta.albums);
  const folders = useVaultStore((s) => s.meta.deckFolders);
  const metaHydrated = useVaultStore((s) => s.metaHydrated);
  const priceSettings = useVaultStore((s) => s.meta.priceSettings);
  const createDeck = useVaultStore((s) => s.createDeck);
  const saveDeck = useVaultStore((s) => s.saveDeck);
  const deleteDeck = useVaultStore((s) => s.deleteDeck);
  const addDeckFolder = useVaultStore((s) => s.addDeckFolder);
  const updateDeckFolder = useVaultStore((s) => s.updateDeckFolder);
  const deleteDeckFolder = useVaultStore((s) => s.deleteDeckFolder);
  const addToast = useVaultStore((s) => s.addToast);

  const [activeFolder, setActiveFolder] = useState<string>('ALL');
  const [includeSubfolders, setIncludeSubfolders] = useState<boolean>(true);
  const [dragDeckId, setDragDeckId] = useState<string | null>(null);
  const [dragOverFolderId, setDragOverFolderId] = useState<string | null>(null);
  const [gcSet, setGcSet] = useState<Set<string> | undefined>(undefined);
  const [liveCombosBySig, setLiveCombosBySig] = useState<Record<string, LiveBracketComboInput[]>>({});
  const createDeckAbortRef = useRef<AbortController | null>(null);
  const { isMobileOrTablet, isTouchDevice } = useDeviceMode();

  useEffect(() => {
    return () => {
      createDeckAbortRef.current?.abort();
    };
  }, []);

  useEffect(() => {
    let alive = true;
    fetchOfficialGameChangers()
      .then((s) => {
        if (alive) setGcSet(s);
      })
      .catch(() => {
        // non-fatal: local curated fallback applies automatically
      });
    return () => {
      alive = false;
    };
  }, []);

  const commanderDeckSigs = useMemo(
    () =>
      decks
        .filter((d) => d.format === 'Commander' && (d.commander || d.mainboard.length > 0))
        .map((d) => getDeckComboSignature(d))
        .join(';;'),
    [decks]
  );

  useEffect(() => {
    const commanderDecks = decks.filter(
      (d) => d.format === 'Commander' && (d.commander || d.mainboard.length > 0)
    );
    if (commanderDecks.length === 0) return;

    // 1. Hydrate immediately from memory / localStorage cache
    const cachedUpdates: Record<string, LiveBracketComboInput[]> = {};
    const toScan: typeof commanderDecks = [];
    for (const d of commanderDecks) {
      const sig = getDeckComboSignature(d);
      const cached = getCachedLiveCombosForBracket(d);
      if (cached !== undefined) {
        cachedUpdates[sig] = cached;
      } else {
        toScan.push(d);
      }
    }
    if (Object.keys(cachedUpdates).length > 0) {
      setLiveCombosBySig((prev) => ({ ...prev, ...cachedUpdates }));
    }
    if (toScan.length === 0) return;

    // 2. Scan uncached Commander decks in background (capped per mount with spacing to avoid 429 bursts)
    let alive = true;
    (async () => {
      const batch = toScan.slice(0, 5);
      for (let i = 0; i < batch.length; i++) {
        if (!alive) break;
        const d = batch[i];
        try {
          const res = await findDeckCombosSpellbook(d, false);
          if (alive && res.source === 'spellbook-live') {
            const sig = getDeckComboSignature(d);
            setLiveCombosBySig((prev) => ({ ...prev, [sig]: res.included }));
          }
        } catch {
          // ignore individual deck scan failure
        }
        if (i < batch.length - 1 && alive) {
          await new Promise((r) => window.setTimeout(r, 400));
        }
      }
    })();

    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [commanderDeckSigs]);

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
  const [fParentId, setFParentId] = useState('');
  const [fDeckIds, setFDeckIds] = useState<string[]>([]);
  const [savingFolder, setSavingFolder] = useState(false);
  const createdFolderRef = useRef<DeckFolder | null>(null);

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

  const mountedRef = useRef(true);
  const importReaderRef = useRef<FileReader | null>(null);
  const abortImportReader = useCallback(() => {
    const reader = importReaderRef.current;
    if (!reader) return;
    reader.onload = null;
    reader.onerror = null;
    try {
      reader.abort();
    } catch {
      // ignore abort state errors
    }
    importReaderRef.current = null;
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      abortImportReader();
    };
  }, [abortImportReader]);

  useEffect(() => {
    if (!newModal) abortImportReader();
  }, [newModal, abortImportReader]);

  useEffect(() => {
    if (
      metaHydrated &&
      activeFolder !== 'ALL' &&
      activeFolder !== 'UNFILED' &&
      !folders.some((f) => f.id === activeFolder)
    ) {
      setActiveFolder('ALL');
    }
  }, [metaHydrated, activeFolder, folders]);

  useEffect(() => {
    if (!newModal) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !creating) setNewModal(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [newModal, creating]);

  useEffect(() => {
    if (!folderModalOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !savingFolder) setFolderModalOpen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [folderModalOpen, savingFolder]);

  // Live Commander search (format-aware multilingual)
  useEffect(() => {
    if (!newModal || cmdQuery.trim().length < 2) {
      setCmdResults([]);
      setCmdLoading(false);
      return;
    }
    let alive = true;
    const controller = new AbortController();
    const extraFilter =
      format === 'Oathbreaker'
        ? 't:planeswalker game:paper'
        : format === 'Brawl' || format === 'Historic Brawl'
        ? 'is:brawler game:paper'
        : format === 'Pauper Commander'
        ? 't:creature r:uncommon game:paper'
        : 'is:commander game:paper';
    const t = setTimeout(async () => {
      setCmdLoading(true);
      try {
        const list = await searchCardsByName(cmdQuery, {
          extraFilter,
          limit: 8,
          includeMultilingual: true,
          signal: controller.signal,
        });
        if (alive) setCmdResults(list);
      } catch (err) {
        if (!alive || isAbortError(err)) return;
        setCmdResults([]);
      } finally {
        if (alive) setCmdLoading(false);
      }
    }, 300);
    return () => {
      alive = false;
      clearTimeout(t);
      controller.abort();
    };
  }, [cmdQuery, newModal, format]);

  const ownedCommanderMatches = useMemo(() => {
    if (cmdQuery.trim().length < 2) return [];
    const q = cmdQuery.trim();
    return collection
      .filter(
        (c) =>
          isCardEligibleAsCommander(c, format) &&
          matchesSearchQuery(`${c.name} ${c.printedName || ''}`, q)
      )
      .slice(0, 4);
  }, [collection, cmdQuery, format]);

  const folderTreeOptions = useMemo(() => flattenFolderTreeOptions(folders), [folders]);

  const folderModalParentOptions = useMemo(
    () => flattenFolderTreeOptions(folders, editingFolder?.id || null),
    [folders, editingFolder?.id]
  );

  const rootFolders = useMemo(() => getDirectChildren(folders, null), [folders]);

  const activeFolderChildren = useMemo(
    () =>
      activeFolder !== 'ALL' && activeFolder !== 'UNFILED'
        ? getDirectChildren(folders, activeFolder)
        : [],
    [folders, activeFolder]
  );

  const activeFolderBreadcrumbs = useMemo(
    () =>
      activeFolder !== 'ALL' && activeFolder !== 'UNFILED'
        ? getFolderBreadcrumbs(folders, activeFolder)
        : [],
    [folders, activeFolder]
  );

  const activeFolderSubtreeIds = useMemo(
    () =>
      activeFolder !== 'ALL' && activeFolder !== 'UNFILED'
        ? getSubtreeIds(folders, activeFolder)
        : null,
    [folders, activeFolder]
  );

  const validAlbumIds = useMemo(() => new Set(albums.map((a) => a.id)), [albums]);
  const validFolderIds = useMemo(() => new Set(folders.map((f) => f.id)), [folders]);
  const folderPathById = useMemo(
    () => new Map(folders.map((f) => [f.id, getFolderPathLabel(folders, f.id) || f.name])),
    [folders]
  );

  const filteredDecks = useMemo(() => {
    return decks.filter((d) => {
      if (activeFolder === 'ALL') return true;
      if (activeFolder === 'UNFILED') return !d.folderId || !validFolderIds.has(d.folderId);
      if (includeSubfolders && activeFolderSubtreeIds) {
        return Boolean(d.folderId && activeFolderSubtreeIds.has(d.folderId));
      }
      return d.folderId === activeFolder;
    });
  }, [decks, activeFolder, includeSubfolders, activeFolderSubtreeIds, validFolderIds]);

  const deckSummaries = useMemo(() => {
    const map = new Map<
      string,
      {
        totalCards: number;
        totalPrice: number;
        bracket: ReturnType<typeof evaluateCommanderBracket> | null;
        ci: string[];
        cover?: string;
      }
    >();
    for (const d of decks) {
      const totalCards =
        (d.commander ? 1 : 0) +
        (d.partnerCommander ? 1 : 0) +
        d.mainboard.reduce((s, c) => s + (c.qty || 1), 0);
      const totalPrice =
        (d.commander?.priceEur || 0) +
        (d.partnerCommander?.priceEur || 0) +
        [...d.mainboard, ...d.sideboard].reduce(
          (s, c) => s + (c.priceEur || 0) * (c.qty || 1),
          0
        );
      const deckSig = d.format === 'Commander' ? getDeckComboSignature(d) : '';
      const deckLiveCombos = deckSig
        ? liveCombosBySig[deckSig] ?? getCachedLiveCombosForBracket(d)
        : undefined;
      const bracket =
        d.format === 'Commander' ? evaluateCommanderBracket(d, gcSet, deckLiveCombos) : null;
      const ci = getDeckColorIdentity(d);
      const cover = d.coverImage || d.commander?.image || d.mainboard[0]?.image;
      map.set(d.id, { totalCards, totalPrice, bracket, ci, cover });
    }
    return map;
  }, [decks, gcSet, liveCombosBySig]);

  const folderStatsById = useMemo(() => {
    const directMap = new Map<string, { count: number; totalPrice: number }>();
    for (const d of decks) {
      if (!d.folderId) continue;
      const summary = deckSummaries.get(d.id);
      const prev = directMap.get(d.folderId) || { count: 0, totalPrice: 0 };
      prev.count += 1;
      prev.totalPrice += summary?.totalPrice || 0;
      directMap.set(d.folderId, prev);
    }
    const treeMap = new Map<string, { count: number; totalPrice: number; subCount: number }>();
    for (const f of folders) {
      const sub = getSubtreeIds(folders, f.id);
      let count = 0;
      let totalPrice = 0;
      for (const id of sub) {
        const direct = directMap.get(id);
        if (direct) {
          count += direct.count;
          totalPrice += direct.totalPrice;
        }
      }
      treeMap.set(f.id, { count, totalPrice, subCount: Math.max(0, sub.size - 1) });
    }
    return treeMap;
  }, [decks, deckSummaries, folders]);

  const unfiledCount = useMemo(
    () => decks.filter((d) => !d.folderId || !validFolderIds.has(d.folderId)).length,
    [decks, validFolderIds]
  );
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

  const openFolderModal = (folder: DeckFolder | null, defaultParentId = '') => {
    createdFolderRef.current = null;
    setEditingFolder(folder);
    setFName(folder?.name || '');
    setFDesc(folder?.description || '');
    setFColor(resolveColorHex(folder?.color || '#a855f7'));
    setFParentId(folder ? folder.parentId || '' : defaultParentId || '');
    setFDeckIds(folder ? decks.filter((d) => d.folderId === folder.id).map((d) => d.id) : []);
    setFolderModalOpen(true);
  };

  const handleSaveFolder = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!fName.trim() || savingFolder) return;
    setSavingFolder(true);
    try {
      const targetExisting = editingFolder || createdFolderRef.current;
      if (targetExisting) {
        await updateDeckFolder(
          {
            ...targetExisting,
            name: fName.trim().slice(0, 80),
            description: fDesc.trim().slice(0, 300),
            color: fColor,
            parentId: fParentId || undefined,
          },
          fDeckIds
        );
        addToast(
          editingFolder
            ? `Cartella "${fName.trim().slice(0, 80)}" aggiornata!`
            : `Cartella "${fName.trim().slice(0, 80)}" creata!`,
          'success'
        );
      } else {
        const created = await addDeckFolder(
          {
            name: fName.trim().slice(0, 80),
            description: fDesc.trim().slice(0, 300),
            color: fColor,
            parentId: fParentId || undefined,
          },
          fDeckIds.length ? fDeckIds : undefined
        );
        createdFolderRef.current = created;
        addToast(`Cartella "${created.name}" creata!`, 'success');
      }
      createdFolderRef.current = null;
      setFolderModalOpen(false);
    } catch {
      // Error toast already emitted by useVaultStore
    } finally {
      setSavingFolder(false);
    }
  };

  const pickCommanderCard = (dc: DeckCard) => {
    const supportsPartnerSlot =
      format === 'Commander' ||
      format === 'Duel Commander' ||
      format === 'Pauper Commander' ||
      format === 'Oathbreaker';
    const maxCmd = supportsPartnerSlot ? 2 : 1;
    if (pickedCommanders.length >= maxCmd) {
      addToast(
        maxCmd === 2
          ? 'Massimo 2 Comandanti (Comandante + Partner).'
          : `Il formato ${format} supporta 1 solo Comandante.`,
        'warning'
      );
      return;
    }
    if (pickedCommanders.some((c) => normalizeCardName(c.name) === normalizeCardName(dc.name))) {
      addToast(`"${dc.name}" è già selezionato come Comandante.`, 'warning');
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
    if (creating) return;
    setCreating(true);
    try {
      const supportsCommander = isCommanderLikeFormat(format);
      const supportsPartnerSlot =
        format === 'Commander' ||
        format === 'Duel Commander' ||
        format === 'Pauper Commander' ||
        format === 'Oathbreaker';
      let commander: DeckCard | null = supportsCommander ? pickedCommanders[0] || null : null;
      let partnerCommander: DeckCard | null = supportsPartnerSlot ? pickedCommanders[1] || null : null;
      const mainboard: DeckCard[] = [];
      const sideboard: DeckCard[] = [];
      const maybeboard: DeckCard[] = [];
      const groupSet = new Set<string>(['Ramp', 'Card Draw', 'Rimozione']);

      if (initialListText.trim()) {
        const parsed = parseImportContentAuto(initialListText, initialListFilename);
        if (parsed.entries.length > 0) {
          const controller = new AbortController();
          createDeckAbortRef.current?.abort();
          createDeckAbortRef.current = controller;
          const lookup = await resolveScryfallEntriesBatch(parsed.entries, { signal: controller.signal });
          if (controller.signal.aborted) return;
          const pushOrMerge = (list: DeckCard[], card: DeckCard) => {
            const key = normalizeCardName(card.name);
            const idx = list.findIndex((c) => normalizeCardName(c.name) === key);
            if (idx >= 0) {
              const mergedGroups = Array.from(
                new Set([...(list[idx].customGroups || []), ...(card.customGroups || [])])
              );
              list[idx] = {
                ...list[idx],
                qty: Math.min(999, (list[idx].qty || 1) + (card.qty || 1)),
                customGroups: mergedGroups.length ? mergedGroups : list[idx].customGroups,
                customGroup: mergedGroups[0] || list[idx].customGroup,
              };
            } else {
              list.push(card);
            }
          };

          for (const p of parsed.entries) {
            const sc = findResolvedCard(p, lookup);
            const baseCard = sc ? scryfallToDeckCard(sc, p.qty, priceSettings) : null;
            const foilAwarePrice =
              sc && p.foil
                ? extractScryfallPriceEur(sc, true, priceSettings) || baseCard?.priceEur || 0
                : baseCard?.priceEur || 0;
            const item: DeckCard = baseCard
              ? {
                  ...baseCard,
                  id: generateId('dc'),
                  foil: p.foil,
                  priceEur: foilAwarePrice,
                  customGroups: p.customGroups,
                  customGroup: p.customGroups?.[0],
                }
              : {
                  id: generateId('dc'),
                  name: p.name,
                  setCode: p.setCode,
                  qty: p.qty,
                  foil: p.foil,
                  customGroups: p.customGroups,
                  customGroup: p.customGroups?.[0],
                };
            p.customGroups?.forEach((g) => groupSet.add(g));

            const normItem = normalizeCardName(item.name);
            const samePrimary = Boolean(commander && normalizeCardName(commander.name) === normItem);
            const samePartner = Boolean(
              partnerCommander && normalizeCardName(partnerCommander.name) === normItem
            );

            if (p.zone === 'commander') {
              if (!supportsCommander) {
                pushOrMerge(mainboard, item);
              } else if (samePrimary || samePartner) {
                // Already picked via modal or duplicate line in list — avoid promoting to Partner
              } else if (!commander) {
                commander = { ...item, qty: 1, isCommander: true };
              } else if (supportsPartnerSlot && !partnerCommander) {
                partnerCommander = { ...item, qty: 1, isCommander: true };
              } else {
                pushOrMerge(mainboard, item);
              }
            } else if (p.zone === 'sideboard') {
              pushOrMerge(sideboard, item);
            } else if (p.zone === 'maybeboard') {
              pushOrMerge(maybeboard, item);
            } else {
              // Avoid duplicating picked commander/partner inside mainboard on Commander-like formats
              if (supportsCommander && (samePrimary || samePartner)) continue;
              pushOrMerge(mainboard, item);
            }
          }
        }
      }

      const derivedCi = colorIdentity.length
        ? colorIdentity.filter((c) => ['W', 'U', 'B', 'R', 'G'].includes(c))
        : getDeckColorIdentity({
            format,
            commander,
            partnerCommander,
            mainboard,
            sideboard,
            maybeboard,
            id: '',
            name: '',
            createdAt: 0,
            updatedAt: 0,
          });
      const finalName = (name.trim() || commander?.name || 'Nuovo Mazzo').slice(0, 150);
      const created = await createDeck({
        name: finalName,
        format,
        folderId: folderId || undefined,
        description: description.trim().slice(0, 4000),
        colorIdentity: derivedCi.length ? derivedCi : undefined,
        coverImage: sanitizeScryfallImageUrl(commander?.image || mainboard[0]?.image),
        commander,
        partnerCommander,
        mainboard,
        sideboard,
        maybeboard,
        customGroups: Array.from(groupSet)
          .slice(0, 100)
          .map((g, i) => ({
            id: generateId('cg'),
            name: g.slice(0, 60),
            color: ['#10b981', '#38bdf8', '#f43f5e', '#a855f7', '#fbbf24'][i % 5],
          })),
      });

      setNewModal(false);
      addToast(`Mazzo "${created.name}" creato e salvato!`, 'success');
      navigate(`/decks/${encodeURIComponent(created.id)}`);
    } catch {
      // Error toast already emitted by useVaultStore.createDeck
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
    try {
      await saveDeck({ ...deck, folderId: targetFolderId });
      addToast(`"${deck.name}" spostato!`, 'success');
    } catch (err) {
      addToast((err as Error).message || 'Errore spostamento mazzo nella cartella.', 'error');
    }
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
              {isTouchDevice
                ? 'Organizza i mazzi nelle cartelle, confronta liste o genera la lista Cardmarket consolidata.'
                : 'Trascina i mazzi sulle cartelle per organizzarli, confronta liste o genera la lista Cardmarket consolidata.'}
            </p>
          </div>
          <div className="flex flex-wrap gap-2 phone:w-full av-scroll-tabs">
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
              onClick={() => openFolderModal(null, activeFolderObj ? activeFolderObj.id : '')}
              className="px-3 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
            >
              <FolderPlus className="w-3.5 h-3.5 text-purple-300" />{' '}
              {activeFolderObj ? 'Nuova Sottocartella' : 'Nuova Cartella'}
            </button>
            <Link
              to="/decks/ai-builder"
              className="px-4 py-2 rounded-xl bg-gradient-to-r from-indigo-600 to-purple-600 hover:from-indigo-500 hover:to-purple-500 text-white text-xs font-semibold flex items-center gap-1.5 shadow shadow-indigo-500/25"
            >
              <Wand2 className="w-4 h-4" /> Crea Guidato (AI)
            </Link>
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
            onDragLeave={(e) => {
              if (!e.currentTarget.contains(e.relatedTarget as Node)) setDragOverFolderId(null);
            }}
            onDrop={(e) => {
              e.preventDefault();
              void handleDropOnFolder(undefined);
            }}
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
        {activeFolder === 'ALL' && rootFolders.length > 0 && (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3 pt-1">
            {rootFolders.map((f) => {
              const stats = folderStatsById.get(f.id) || { count: 0, totalPrice: 0, subCount: 0 };
              const isOver = dragOverFolderId === f.id;
              return (
                <div
                  key={f.id}
                  onDragOver={(e) => {
                    e.preventDefault();
                    setDragOverFolderId(f.id);
                  }}
                  onDragLeave={(e) => {
                    if (!e.currentTarget.contains(e.relatedTarget as Node)) setDragOverFolderId(null);
                  }}
                  onDrop={(e) => {
                    e.preventDefault();
                    void handleDropOnFolder(f.id);
                  }}
                  className={`rounded-2xl bg-slate-900/85 border overflow-hidden transition ${
                    isOver
                      ? 'border-indigo-400 ring-2 ring-indigo-500/50 scale-[1.01]'
                      : 'border-slate-800 hover:border-indigo-500/50'
                  }`}
                >
                  <div className="h-1.5 w-full" style={{ backgroundColor: resolveColorHex(f.color) }} />
                  <div className="p-3.5 flex items-center justify-between gap-2">
                    <button
                      type="button"
                      aria-label={`Apri cartella ${f.name} (${stats.count} ${stats.count === 1 ? 'mazzo' : 'mazzi'})`}
                      onClick={() => setActiveFolder(f.id)}
                      className="min-w-0 flex-1 text-left cursor-pointer rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-400"
                    >
                      <div className="font-display text-sm font-bold text-white truncate">
                        📁 {f.name}
                      </div>
                      {f.description && (
                        <div className="text-[11px] text-slate-400 truncate">{f.description}</div>
                      )}
                      <div className="text-xs text-slate-300 mt-1 flex flex-wrap items-center gap-2">
                        <span>
                          {stats.count} mazz{stats.count === 1 ? 'o' : 'i'} •{' '}
                          <strong className="text-emerald-300">{formatEur(stats.totalPrice)}</strong>
                        </span>
                        {stats.subCount > 0 && (
                          <span className="px-1.5 py-0.5 rounded bg-indigo-500/15 border border-indigo-500/30 text-indigo-200 text-[10px] font-semibold">
                            📂 {stats.subCount} sottocartell{stats.subCount === 1 ? 'a' : 'e'}
                          </span>
                        )}
                      </div>
                    </button>
                    <button
                      type="button"
                      aria-label={`Modifica cartella ${f.name}`}
                      onClick={() => openFolderModal(f)}
                      className="p-1.5 mobile-tablet:p-2.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 cursor-pointer shrink-0"
                    >
                      <Edit3 className="w-3.5 h-3.5 mobile-tablet:w-4 mobile-tablet:h-4" aria-hidden="true" />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}

        {/* Active Folder Banner + Subfolders Shelf */}
        {activeFolderObj && (
          <div className="space-y-3">
            <div
              className="rounded-2xl bg-slate-900/90 border border-slate-800 p-4 flex flex-wrap items-center justify-between gap-3"
              style={{ borderLeftWidth: 4, borderLeftColor: resolveColorHex(activeFolderObj.color) }}
            >
              <div className="space-y-1 min-w-0">
                <nav aria-label="Percorso cartella mazzi" className="flex flex-wrap items-center gap-1 text-xs text-slate-400">
                  <button
                    type="button"
                    onClick={() => setActiveFolder('ALL')}
                    className="text-indigo-300 hover:underline inline-flex items-center gap-1 cursor-pointer mobile-tablet:py-1"
                  >
                    <ArrowLeft className="w-3.5 h-3.5" /> Tutte le Cartelle
                  </button>
                  {activeFolderBreadcrumbs.slice(0, -1).map((crumb) => (
                    <React.Fragment key={crumb.id}>
                      <span className="text-slate-600">/</span>
                      <button
                        type="button"
                        onDragOver={(e) => {
                          e.preventDefault();
                          setDragOverFolderId(crumb.id);
                        }}
                        onDragLeave={(e) => {
                          if (!e.currentTarget.contains(e.relatedTarget as Node)) setDragOverFolderId(null);
                        }}
                        onDrop={(e) => {
                          e.preventDefault();
                          void handleDropOnFolder(crumb.id);
                        }}
                        onClick={() => setActiveFolder(crumb.id)}
                        className={`text-indigo-300 hover:underline cursor-pointer truncate max-w-[160px] rounded px-1 ${
                          dragOverFolderId === crumb.id ? 'bg-indigo-600/35 ring-1 ring-indigo-400' : ''
                        }`}
                      >
                        {crumb.name}
                      </button>
                    </React.Fragment>
                  ))}
                </nav>
                <div className="font-display text-lg font-bold text-white">📁 {activeFolderObj.name}</div>
                {activeFolderObj.description && (
                  <div className="text-xs text-slate-400">{activeFolderObj.description}</div>
                )}
              </div>
              <div className="flex flex-wrap gap-2">
                {activeFolderChildren.length > 0 && (
                  <button
                    type="button"
                    aria-pressed={includeSubfolders}
                    onClick={() => setIncludeSubfolders((v) => !v)}
                    className={`px-3 py-1.5 mobile-tablet:py-2 rounded-xl text-xs font-semibold border cursor-pointer ${
                      includeSubfolders
                        ? 'bg-indigo-600/25 border-indigo-400/60 text-indigo-100'
                        : 'bg-slate-800 border-slate-700 text-slate-300'
                    }`}
                  >
                    {includeSubfolders ? '📂 Include sottocartelle ✓' : '📂 Solo questa cartella'}
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => openFolderModal(null, activeFolderObj.id)}
                  className="px-3 py-1.5 mobile-tablet:py-2 rounded-xl bg-purple-600/25 hover:bg-purple-600/35 border border-purple-500/40 text-purple-100 text-xs font-semibold cursor-pointer"
                >
                  + Sottocartella
                </button>
                <button
                  type="button"
                  onClick={() => openNewDeckModal(activeFolderObj.id)}
                  className="px-3 py-1.5 mobile-tablet:py-2 rounded-xl bg-indigo-600 text-white text-xs font-semibold cursor-pointer"
                >
                  + Nuovo Mazzo qui
                </button>
                <button
                  type="button"
                  onClick={() => openFolderModal(activeFolderObj)}
                  className="px-3 py-1.5 mobile-tablet:py-2 rounded-xl bg-slate-800 text-slate-200 text-xs cursor-pointer"
                >
                  ✎ Modifica
                </button>
                <button
                  type="button"
                  onClick={() =>
                    setConfirmState({
                      title: 'Elimina Cartella',
                      message: `Eliminare la cartella "${activeFolderObj.name}"? I mazzi e le eventuali sottocartelle al suo interno resteranno intatti (spostati nella cartella padre o senza cartella).`,
                      onConfirm: async () => {
                        const deletingId = activeFolderObj.id;
                        const parentAfter = activeFolderObj.parentId || 'ALL';
                        setActiveFolder(parentAfter);
                        try {
                          await deleteDeckFolder(deletingId);
                        } catch {
                          // Error toast already emitted by useVaultStore; restore folder selection
                          setActiveFolder(deletingId);
                        } finally {
                          setConfirmState(null);
                        }
                      },
                    })
                  }
                  className="px-3 py-1.5 mobile-tablet:py-2 rounded-xl bg-rose-500/15 border border-rose-500/35 text-rose-300 text-xs cursor-pointer"
                >
                  ✕ Elimina
                </button>
              </div>
            </div>

            {/* Direct Subfolders inside Active Deck Folder */}
            {activeFolderChildren.length > 0 && (
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5">
                {activeFolderChildren.map((sub) => {
                  const stats = folderStatsById.get(sub.id) || { count: 0, totalPrice: 0, subCount: 0 };
                  const isOver = dragOverFolderId === sub.id;
                  return (
                    <div
                      key={sub.id}
                      onDragOver={(e) => {
                        e.preventDefault();
                        setDragOverFolderId(sub.id);
                      }}
                      onDragLeave={(e) => {
                        if (!e.currentTarget.contains(e.relatedTarget as Node)) setDragOverFolderId(null);
                      }}
                      onDrop={(e) => {
                        e.preventDefault();
                        void handleDropOnFolder(sub.id);
                      }}
                      className={`rounded-xl bg-slate-900/75 border overflow-hidden transition ${
                        isOver
                          ? 'border-indigo-400 ring-2 ring-indigo-500/50 scale-[1.01]'
                          : 'border-slate-800 hover:border-indigo-500/50'
                      }`}
                    >
                      <div className="h-1 w-full" style={{ backgroundColor: resolveColorHex(sub.color) }} />
                      <div className="p-3 flex items-center justify-between gap-2">
                        <button
                          type="button"
                          onClick={() => setActiveFolder(sub.id)}
                          className="min-w-0 flex-1 text-left cursor-pointer rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-400"
                        >
                          <div className="font-display text-xs font-bold text-white truncate">
                            📂 {sub.name}
                          </div>
                          {sub.description && (
                            <div className="text-[10px] text-slate-400 truncate">{sub.description}</div>
                          )}
                          <div className="text-[11px] text-slate-300 mt-0.5 flex flex-wrap items-center gap-1.5">
                            <span>
                              {stats.count} mazz{stats.count === 1 ? 'o' : 'i'} •{' '}
                              <strong className="text-emerald-300">{formatEur(stats.totalPrice)}</strong>
                            </span>
                            {stats.subCount > 0 && (
                              <span className="px-1.5 py-0.5 rounded bg-indigo-500/15 text-indigo-200 text-[10px]">
                                +{stats.subCount}
                              </span>
                            )}
                          </div>
                        </button>
                        <button
                          type="button"
                          aria-label={`Modifica sottocartella ${sub.name}`}
                          onClick={() => openFolderModal(sub)}
                          className="p-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 cursor-pointer shrink-0"
                        >
                          <Edit3 className="w-3.5 h-3.5" aria-hidden="true" />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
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
            const summary = deckSummaries.get(d.id)!;
            const { totalCards, totalPrice, bracket, ci, cover } = summary;

            return (
              <div
                key={d.id}
                draggable={!isTouchDevice}
                onDragStart={() => setDragDeckId(d.id)}
                onDragEnd={() => {
                  setDragDeckId(null);
                  setDragOverFolderId(null);
                }}
                className="vault-panel rounded-2xl overflow-hidden hover:border-indigo-500/50 transition flex flex-col"
              >
                <Link to={`/decks/${encodeURIComponent(d.id)}`} className="relative h-40 bg-slate-900 overflow-hidden block group">
                  <img
                    src={sanitizeScryfallImageUrl(cover) || getFallbackCardSvg(d.name)}
                    alt={d.name}
                    loading="lazy"
                    decoding="async"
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
                          title={bracket.title}
                          className="px-2 py-0.5 rounded-md bg-black/75 border text-[10px] font-bold flex items-center gap-1"
                          style={{ borderColor: bracket.accentColor, color: bracket.accentColor }}
                        >
                          <Trophy className="w-2.5 h-2.5" /> {bracket.isIllegal ? 'Non Legale' : `B${bracket.bracket}`}
                        </span>
                      )}
                      {d.isPublic && (
                        <span className="px-2 py-0.5 rounded-md bg-emerald-600/80 text-[10px] font-bold text-white flex items-center gap-1">
                          <Globe className="w-2.5 h-2.5" aria-hidden="true" /> Pubblico
                        </span>
                      )}
                      {d.shareWithFriends && !d.isPublic && (
                        <span className="px-2 py-0.5 rounded-md bg-sky-600/85 text-[10px] font-bold text-white flex items-center gap-1">
                          <Users className="w-2.5 h-2.5" aria-hidden="true" /> Amici
                        </span>
                      )}
                      {d.linkedAlbumId && validAlbumIds.has(d.linkedAlbumId) && (
                        <span
                          title="Mazzo montato fisicamente in una cartella della Collezione"
                          className="px-2 py-0.5 rounded-md bg-amber-500/85 text-[10px] font-bold text-slate-950 flex items-center gap-1"
                        >
                          <Package className="w-2.5 h-2.5" aria-hidden="true" /> Montato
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

                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-3 text-slate-400">
                      <span>
                        <strong className="text-slate-100">{totalCards}</strong> carte
                      </span>
                      <span className="text-emerald-300 font-bold">{formatEur(totalPrice)}</span>
                    </div>

                    <div className="flex items-center gap-1.5 mobile-tablet:gap-2">
                      {folders.length > 0 && (
                        <select
                          aria-label={`Cartella per ${d.name}`}
                          value={d.folderId || ''}
                          onChange={async (e) => {
                            try {
                              await saveDeck({ ...d, folderId: e.target.value || undefined });
                            } catch {
                              // Error toast already emitted by useVaultStore.saveDeck
                            }
                          }}
                          className="px-2 py-1 mobile-tablet:py-1.5 rounded-lg bg-slate-900 border border-slate-700 text-[10px] text-slate-300 max-w-[110px] mobile-tablet:max-w-[140px]"
                        >
                          <option value="">Senza cartella</option>
                          {folderTreeOptions.map(({ item: f, pathLabel }) => (
                            <option key={f.id} value={f.id}>
                              📁 {pathLabel}
                            </option>
                          ))}
                        </select>
                      )}
                      <Link
                        to={`/decks/${encodeURIComponent(d.id)}`}
                        className="px-3 py-1.5 mobile-tablet:py-2 rounded-lg bg-indigo-600/25 hover:bg-indigo-600/40 text-indigo-200 font-semibold"
                      >
                        Apri
                      </Link>
                      <button
                        type="button"
                        aria-label={`Elimina mazzo ${d.name}`}
                        onClick={() =>
                          setConfirmState({
                            title: 'Elimina Mazzo',
                            message: `Sei sicuro di voler eliminare definitivamente il mazzo "${d.name}"?`,
                            onConfirm: async () => {
                              try {
                                await deleteDeck(d.id);
                              } catch {
                                // Error toast already emitted by useVaultStore.deleteDeck
                              } finally {
                                setConfirmState(null);
                              }
                            },
                          })
                        }
                        className="p-1.5 mobile-tablet:p-2.5 rounded-lg text-slate-500 hover:text-rose-400 hover:bg-rose-500/10 cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5 mobile-tablet:w-4 mobile-tablet:h-4" />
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
        <FocusTrapDialog
          aria-label="Nuovo Mazzo / Importa Lista"
          onClick={(e) => {
            if (e.target === e.currentTarget && isMobileOrTablet && !creating) setNewModal(false);
          }}
          className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-3 sm:p-4 av-modal-backdrop"
        >
          <form
            onSubmit={handleCreateDeck}
            className="vault-panel w-full max-w-2xl max-h-[92vh] overflow-y-auto rounded-2xl p-5 space-y-4 av-modal-panel"
          >
            <div className="flex items-center justify-between gap-2 border-b border-slate-800 pb-3">
              <h2 className="font-display text-lg font-bold text-white">Nuovo Mazzo / Importa Lista</h2>
              <button
                type="button"
                aria-label="Chiudi"
                disabled={creating}
                onClick={() => setNewModal(false)}
                className="text-slate-400 hover:text-white disabled:opacity-40 cursor-pointer av-modal-close shrink-0"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
              <div className="sm:col-span-1">
                <label className="block text-slate-400 mb-1">Nome Mazzo</label>
                <input
                  type="text"
                  aria-label="Nome Mazzo"
                  autoFocus={!isTouchDevice}
                  maxLength={150}
                  disabled={creating}
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="Es. Atraxa Proliferate"
                  className="w-full px-3 py-2 rounded-xl bg-slate-900 border border-slate-700 text-white disabled:opacity-50"
                />
              </div>
              <div>
                <label className="block text-slate-400 mb-1">Formato</label>
                <select
                  aria-label="Formato nuovo mazzo"
                  disabled={creating}
                  value={format}
                  onChange={(e) => {
                    const nextFmt = e.target.value as DeckFormat;
                    setFormat(nextFmt);
                    let nextCmds = pickedCommanders;
                    const nextSupportsPartner =
                      nextFmt === 'Commander' ||
                      nextFmt === 'Duel Commander' ||
                      nextFmt === 'Pauper Commander' ||
                      nextFmt === 'Oathbreaker';
                    if (!isCommanderLikeFormat(nextFmt)) {
                      nextCmds = [];
                    } else if (!nextSupportsPartner && pickedCommanders.length > 1) {
                      nextCmds = pickedCommanders.slice(0, 1);
                    }
                    if (nextCmds !== pickedCommanders) {
                      setPickedCommanders(nextCmds);
                      const nextColors = Array.from(
                        new Set(nextCmds.flatMap((c) => c.colorIdentity || c.colors || []))
                      ).filter((x) => ['W', 'U', 'B', 'R', 'G'].includes(x));
                      setColorIdentity(nextColors);
                    }
                  }}
                  className="w-full px-3 py-2 rounded-xl bg-slate-900 border border-slate-700 text-white disabled:opacity-50"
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
                  aria-label="Cartella nuovo mazzo"
                  value={folderId}
                  onChange={(e) => setFolderId(e.target.value)}
                  className="w-full px-3 py-2 rounded-xl bg-slate-900 border border-slate-700 text-white"
                >
                  <option value="">Nessuna</option>
                  {folderTreeOptions.map(({ item: f, pathLabel }) => (
                    <option key={f.id} value={f.id}>
                      📁 {pathLabel}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            {/* Commander / Partner Picker (up to 2) */}
            {isCommanderLikeFormat(format) && (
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
                          src={getCardImageUrl(cmd)}
                          alt={cmd.name}
                          onError={(e) => handleCardImgError(e, cmd.name, cmd.scryfallId)}
                          className="w-6 h-8 rounded object-cover"
                        />
                        <span className="font-semibold">
                          {idx === 0 ? '👑' : '🤝'} {cmd.name}
                        </span>
                        <button
                          type="button"
                          aria-label={`Rimuovi comandante ${cmd.name}`}
                          onClick={() => {
                            const nextCmds = pickedCommanders.filter((x) => x.id !== cmd.id);
                            setPickedCommanders(nextCmds);
                            const nextColors = Array.from(
                              new Set(nextCmds.flatMap((c) => c.colorIdentity || c.colors || []))
                            ).filter((col) => ['W', 'U', 'B', 'R', 'G'].includes(col));
                            setColorIdentity(nextColors);
                          }}
                          className="text-amber-300 hover:text-white cursor-pointer av-hit-expand mobile-tablet:p-1"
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
                    aria-label="Cerca comandante o creatura leggendaria"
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
                            printedName: c.printedName,
                            setCode: c.setCode,
                            setName: c.setName,
                            collectorNumber: c.collectorNumber,
                            rarity: c.rarity,
                            typeLine: c.typeLine,
                            manaCost: c.manaCost,
                            cmc: c.cmc,
                            colors: c.colors,
                            colorIdentity: c.colorIdentity,
                            oracleText: c.oracleText,
                            image: c.image,
                            imageBack: c.imageBack,
                            priceEur: c.priceEur,
                            legalities: c.legalities,
                            cardmarketUrl: c.cardmarketUrl,
                            edhrecUrl: c.edhrecUrl,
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
                    aria-label={`Identità colore ${MANA_COLOR_NAMES[col] || col}`}
                    aria-pressed={on}
                    onClick={() =>
                      setColorIdentity((prev) =>
                        prev.includes(col) ? prev.filter((x) => x !== col) : [...prev, col]
                      )
                    }
                    className={`p-1 mobile-tablet:p-2 rounded-lg border cursor-pointer ${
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
                aria-label="Descrizione e note del mazzo"
                maxLength={4000}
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
                aria-label="Carica file lista mazzo TXT o CSV"
                accept=".txt,.csv,.dec,.mwdeck,text/plain,text/csv"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  e.target.value = '';
                  if (!file) return;
                  if (file.size > 5 * 1024 * 1024) {
                    addToast('File troppo grande (massimo 5 MB).', 'warning');
                    return;
                  }
                  abortImportReader();
                  setInitialListFilename(file.name);
                  if (!name) setName(file.name.replace(/\.(txt|csv|dec|mwdeck)$/i, ''));
                  const r = new FileReader();
                  importReaderRef.current = r;
                  r.onload = () => {
                    if (!mountedRef.current || importReaderRef.current !== r) return;
                    importReaderRef.current = null;
                    setInitialListText(String(r.result || ''));
                  };
                  r.onerror = () => {
                    if (!mountedRef.current || importReaderRef.current !== r) return;
                    importReaderRef.current = null;
                    addToast('Errore lettura file selezionato.', 'error');
                  };
                  r.readAsText(file);
                }}
                className="block w-full text-xs text-slate-300 file:mr-3 file:py-1.5 file:px-3 file:rounded-lg file:border-0 file:bg-indigo-600/25 file:text-indigo-200"
              />
              <textarea
                rows={5}
                aria-label="Lista carte iniziale da importare"
                value={initialListText}
                onChange={(e) => setInitialListText(e.target.value)}
                placeholder={`Lascia vuoto per iniziare da zero, oppure incolla:\nCommander\n1 Atraxa, Praetors' Voice\n\nDeck\n1 Sol Ring #Ramp`}
                className="w-full p-2.5 rounded-xl bg-slate-900 border border-slate-700 font-mono text-slate-100"
              />
            </div>

            <div className="flex flex-wrap justify-end gap-2 pt-2 border-t border-slate-800 av-modal-footer">
              <button
                type="button"
                disabled={creating}
                onClick={() => setNewModal(false)}
                className="px-4 py-2 rounded-xl bg-slate-800 text-xs text-slate-300 disabled:opacity-40 cursor-pointer"
              >
                Annulla
              </button>
              <button
                type="submit"
                disabled={creating}
                className="px-5 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 text-white text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
              >
                {creating && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                {creating ? 'Creazione & Risoluzione Scryfall...' : 'Crea Mazzo'}
              </button>
            </div>
          </form>
        </FocusTrapDialog>
      )}

      {/* Create / Edit Folder Modal with Multi-Deck Picker */}
      {folderModalOpen && (
        <FocusTrapDialog
          aria-label={editingFolder ? 'Modifica Cartella Mazzi' : 'Nuova Cartella Mazzi'}
          onClick={(e) => {
            if (e.target === e.currentTarget && isMobileOrTablet && !savingFolder) setFolderModalOpen(false);
          }}
          className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-4 av-modal-backdrop"
        >
          <form onSubmit={handleSaveFolder} className="vault-panel max-w-md w-full rounded-2xl p-5 space-y-4 text-xs av-modal-panel">
            <div className="flex items-center justify-between gap-2 border-b border-slate-800 pb-3">
              <h3 className="font-display text-lg font-bold text-white">
                {editingFolder ? 'Modifica Cartella Mazzi' : 'Nuova Cartella Mazzi'}
              </h3>
              <button
                type="button"
                aria-label="Chiudi"
                disabled={savingFolder}
                onClick={() => setFolderModalOpen(false)}
                className="text-slate-400 hover:text-white disabled:opacity-40 cursor-pointer av-modal-close shrink-0"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div>
              <label className="block text-slate-400 mb-1">Nome Cartella *</label>
              <input
                type="text"
                aria-label="Nome Cartella"
                required
                maxLength={80}
                disabled={savingFolder}
                autoFocus={!isTouchDevice}
                value={fName}
                onChange={(e) => setFName(e.target.value)}
                placeholder="Es. Commander Bracket 3"
                className="w-full px-3 py-2 rounded-xl bg-slate-900 border border-slate-700 text-sm text-white disabled:opacity-50"
              />
            </div>

            <div>
              <label className="block text-slate-400 mb-1">Descrizione</label>
              <input
                type="text"
                aria-label="Descrizione Cartella"
                maxLength={300}
                disabled={savingFolder}
                value={fDesc}
                onChange={(e) => setFDesc(e.target.value)}
                className="w-full px-3 py-2 rounded-xl bg-slate-900 border border-slate-700 text-white disabled:opacity-50"
              />
            </div>

            {folderModalParentOptions.length > 0 && (
              <div>
                <label className="block text-slate-400 mb-1">Cartella Padre (opzionale)</label>
                <select
                  aria-label="Cartella padre"
                  disabled={savingFolder}
                  value={fParentId}
                  onChange={(e) => setFParentId(e.target.value)}
                  className="w-full px-3 py-2 rounded-xl bg-slate-900 border border-slate-700 text-white disabled:opacity-50"
                >
                  <option value="">Nessuna (livello principale)</option>
                  {folderModalParentOptions.map(({ item: f, pathLabel }) => (
                    <option key={f.id} value={f.id}>
                      📁 {pathLabel}
                    </option>
                  ))}
                </select>
                <p className="text-[11px] text-slate-500 mt-1">
                  Es. crea sottocartelle come Finiti / Bracket 3, WIP, Test...
                </p>
              </div>
            )}

            <div>
              <label className="block text-slate-400 mb-1.5">Colore</label>
              <div className="flex flex-wrap gap-1.5">
                {ACCENT_COLORS.map((c) => (
                  <button
                    key={c.id}
                    type="button"
                    disabled={savingFolder}
                    onClick={() => setFColor(c.hex)}
                    className={`px-2.5 py-1 mobile-tablet:py-2 rounded-lg border flex items-center gap-1 cursor-pointer disabled:opacity-50 ${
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
                    const currentFolderPath =
                      d.folderId && d.folderId !== editingFolder?.id
                        ? folderPathById.get(d.folderId)
                        : undefined;
                    return (
                      <label key={d.id} className="flex items-center justify-between gap-2 p-1 mobile-tablet:p-2 rounded hover:bg-white/5 cursor-pointer">
                        <span className="flex items-center gap-2 min-w-0">
                          <input
                            type="checkbox"
                            disabled={savingFolder}
                            checked={checked}
                            className="mobile-tablet:w-4 mobile-tablet:h-4 shrink-0"
                            onChange={() =>
                              setFDeckIds((prev) =>
                                prev.includes(d.id) ? prev.filter((x) => x !== d.id) : [...prev, d.id]
                              )
                            }
                          />
                          <span className="text-slate-200 truncate">{d.name}</span>
                        </span>
                        {currentFolderPath && (
                          <span className="text-[10px] px-1.5 py-0.5 rounded bg-slate-800 text-slate-400 truncate max-w-[140px] shrink-0">
                            📁 {currentFolderPath}
                          </span>
                        )}
                      </label>
                    );
                  })}
                </div>
              </div>
            )}

            <div className="flex flex-wrap justify-end gap-2 pt-2 border-t border-slate-800 av-modal-footer">
              <button
                type="button"
                disabled={savingFolder}
                onClick={() => setFolderModalOpen(false)}
                className="px-4 py-2 rounded-xl bg-slate-800 text-slate-300 disabled:opacity-40 cursor-pointer"
              >
                Annulla
              </button>
              <button
                type="submit"
                disabled={savingFolder}
                className="px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 text-white font-semibold cursor-pointer"
              >
                {savingFolder ? 'Salvataggio...' : 'Salva Cartella'}
              </button>
            </div>
          </form>
        </FocusTrapDialog>
      )}

      {compareOpen && (
        <Suspense fallback={null}>
          <DeckCompareModal open={true} onClose={() => setCompareOpen(false)} />
        </Suspense>
      )}
      {wantsOpen && (
        <Suspense fallback={null}>
          <ShoppingListModal open={true} initialDeckId="ALL" onClose={() => setWantsOpen(false)} />
        </Suspense>
      )}
      {confirmState && (
        <ConfirmModal
          open={true}
          title={confirmState.title}
          message={confirmState.message}
          confirmLabel="Elimina"
          onConfirm={() => confirmState.onConfirm()}
          onCancel={() => setConfirmState(null)}
        />
      )}
    </div>
  );
};

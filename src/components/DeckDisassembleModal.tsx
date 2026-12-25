import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import { AlertTriangle, ArrowRightLeft, Loader2, PackageOpen, Trash2, X } from 'lucide-react';
import type { Album, DeckRecord } from '../types/mtg';
import { useVaultStore } from '../store/useVaultStore';
import { useFriendsStore } from '../store/useFriendsStore';
import { useDeviceMode } from '../lib/useDeviceMode';
import { formatEur } from '../lib/mtgUtils';
import { flattenFolderTreeOptions, getDirectChildren } from '../lib/folderTree';
import { DEFAULT_UNSORTED_ALBUM_NAME } from '../lib/deckCollectionSync';

export interface DeckDisassembleModalProps {
  open: boolean;
  deck?: DeckRecord | null;
  /** Locked source album (e.g. deck's linkedAlbum or opened from a specific Collection album). When null/omitted, lets the user pick which folder to disassemble. */
  sourceAlbum?: Album | null;
  onClose: () => void;
  /** Optional shortcut to switch into DeckAssemblyModal when a deck isn't mounted in a collection folder yet. */
  onRequestAssembly?: () => void;
  onCompleted?: (result: {
    movedCopies: number;
    destinationAlbumId: string;
    destinationAlbumName: string;
    deletedSourceAlbum: boolean;
  }) => void;
}

const CREATE_DEFAULT_UNSORTED_SENTINEL = '__CREATE_DA_SMISTARE__';

function isSystemOrUnsortedAlbum(album: Album): boolean {
  return (
    album.id === 'album_main' ||
    album.id === 'album_trades' ||
    album.name.trim().toLowerCase() === DEFAULT_UNSORTED_ALBUM_NAME.toLowerCase()
  );
}

/**
 * Native `<dialog className="vault-modal">` modal for disassembling a physical deck/collection album:
 * moves (and merges) all cards out of the chosen collection folder into "Da smistare" (auto-created if missing)
 * or any user-selected album, keeping any saved decklist intact.
 */
export const DeckDisassembleModal: React.FC<DeckDisassembleModalProps> = ({
  open,
  deck = null,
  sourceAlbum = null,
  onClose,
  onRequestAssembly,
  onCompleted,
}) => {
  const albums = useVaultStore((s) => s.meta.albums);
  const collection = useVaultStore((s) => s.collection);
  const disassembleDeckAlbum = useVaultStore((s) => s.disassembleDeckAlbum);
  const addToast = useVaultStore((s) => s.addToast);
  const tradeBinderAlbumId = useFriendsStore((s) =>
    s.myProfile?.shareTradeBinder ? s.myProfile.tradeBinderAlbumId : undefined
  );
  const { isMobileOrTablet, isTouchDevice } = useDeviceMode();

  const [selectedSourceId, setSelectedSourceId] = useState<string>('');
  const [destChoice, setDestChoice] = useState<string>('');
  const [deleteEmptyAlbum, setDeleteEmptyAlbum] = useState<boolean>(false);
  const [busy, setBusy] = useState<boolean>(false);

  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const mountedRef = useRef(true);
  const initializedKeyRef = useRef<string | null>(null);
  const executingSourceRef = useRef<Album | null>(null);

  const titleId = useId();
  const sourceSelectId = useId();
  const destSelectId = useId();

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const albumDirectCopies = useMemo(() => {
    const map = new Map<string, number>();
    for (const c of collection) {
      const aid = c.albumId || 'album_main';
      map.set(aid, (map.get(aid) || 0) + (c.qty || 1));
    }
    return map;
  }, [collection]);

  const flattenedAlbums = useMemo(() => flattenFolderTreeOptions(albums), [albums]);

  const { customSourceOptions, systemSourceOptions } = useMemo(() => {
    const custom: typeof flattenedAlbums = [];
    const system: typeof flattenedAlbums = [];
    for (const opt of flattenedAlbums) {
      if (isSystemOrUnsortedAlbum(opt.item)) {
        system.push(opt);
      } else {
        custom.push(opt);
      }
    }
    return { customSourceOptions: custom, systemSourceOptions: system };
  }, [flattenedAlbums]);

  const activeSourceAlbum: Album | null =
    sourceAlbum ||
    executingSourceRef.current ||
    (selectedSourceId ? albums.find((a) => a.id === selectedSourceId) || null : null);

  const computeDefaultsForSource = (
    src: Album | null,
    latestAlbums: Album[],
    sharedTradeId: string | undefined
  ) => {
    if (!src) {
      return { dest: '', deleteEmpty: false };
    }
    const unsortedNorm = DEFAULT_UNSORTED_ALBUM_NAME.toLowerCase();
    const srcIsUnsorted = src.name.trim().toLowerCase() === unsortedNorm;
    const foundUnsorted =
      latestAlbums.find((a) => a.id !== src.id && a.name.trim().toLowerCase() === unsortedNorm) ||
      null;
    const destOpts = flattenFolderTreeOptions(latestAlbums).filter(({ item }) => item.id !== src.id);
    const allowCreate = !foundUnsorted && !srcIsUnsorted && latestAlbums.length < 100;
    const subCount = getDirectChildren(latestAlbums, src.id).length;
    const isProtected =
      src.id === 'album_main' ||
      src.id === 'album_trades' ||
      (Boolean(sharedTradeId) && src.id === sharedTradeId) ||
      subCount > 0;

    return {
      dest: foundUnsorted
        ? foundUnsorted.id
        : allowCreate
          ? CREATE_DEFAULT_UNSORTED_SENTINEL
          : destOpts[0]?.item.id || '',
      deleteEmpty: !isProtected,
    };
  };

  // Initialize defaults ONLY on open transition (or switching locked sourceAlbum while NOT busy).
  // CRITICAL: Do NOT depend on `albums` — creating "Da smistare" mid-flight must NEVER reset `busy` or user choices!
  const initKey = sourceAlbum ? `locked:${sourceAlbum.id}` : `select:${deck?.id || 'none'}`;
  useEffect(() => {
    if (!open) {
      initializedKeyRef.current = null;
      executingSourceRef.current = null;
      return;
    }
    if (busy || initializedKeyRef.current === initKey) return;
    initializedKeyRef.current = initKey;

    const state = useVaultStore.getState();
    const latestAlbums = state.meta.albums;
    let initialSource: Album | null = sourceAlbum;

    if (!initialSource) {
      const latestCopies = new Map<string, number>();
      for (const c of state.collection) {
        const aid = c.albumId || 'album_main';
        latestCopies.set(aid, (latestCopies.get(aid) || 0) + (c.qty || 1));
      }
      const customAlbums = latestAlbums.filter((a) => !isSystemOrUnsortedAlbum(a));
      const deckNameNorm = deck?.name.trim().toLowerCase() || '';
      const byExactName = deckNameNorm
        ? customAlbums.find((a) => a.name.trim().toLowerCase() === deckNameNorm) || null
        : null;
      const firstCustomWithCards =
        customAlbums.find((a) => (latestCopies.get(a.id) || 0) > 0) || null;
      initialSource = byExactName || firstCustomWithCards || customAlbums[0] || null;
      setSelectedSourceId(initialSource?.id || '');
    }

    const defaults = computeDefaultsForSource(initialSource, latestAlbums, tradeBinderAlbumId);
    setDestChoice(defaults.dest);
    setDeleteEmptyAlbum(defaults.deleteEmpty);
    setBusy(false);
  }, [open, initKey, sourceAlbum, deck?.name, tradeBinderAlbumId, busy]);

  const sourceIsUnsortedNamed = Boolean(
    activeSourceAlbum &&
      activeSourceAlbum.name.trim().toLowerCase() === DEFAULT_UNSORTED_ALBUM_NAME.toLowerCase()
  );
  const sourceSubfolders = useMemo(
    () => (activeSourceAlbum ? getDirectChildren(albums, activeSourceAlbum.id) : []),
    [albums, activeSourceAlbum]
  );
  const atAlbumLimit = albums.length >= 100;

  const existingUnsorted = useMemo(
    () =>
      activeSourceAlbum
        ? albums.find(
            (a) =>
              a.id !== activeSourceAlbum.id &&
              a.name.trim().toLowerCase() === DEFAULT_UNSORTED_ALBUM_NAME.toLowerCase()
          ) || null
        : null,
    [albums, activeSourceAlbum]
  );

  const destinationOptions = useMemo(
    () =>
      activeSourceAlbum
        ? flattenedAlbums.filter(({ item }) => item.id !== activeSourceAlbum.id)
        : [],
    [flattenedAlbums, activeSourceAlbum]
  );

  const canAutoCreateUnsorted = Boolean(
    activeSourceAlbum && !existingUnsorted && !sourceIsUnsortedNamed && !atAlbumLimit
  );

  // If a remote snapshot deletes the chosen source album while idle in selectable-source mode, clear selection
  useEffect(() => {
    if (!open || busy || sourceAlbum) return;
    if (selectedSourceId && !albums.some((a) => a.id === selectedSourceId)) {
      setSelectedSourceId('');
    }
  }, [open, busy, sourceAlbum, selectedSourceId, albums]);

  // Keep destChoice valid while idle if a remote snapshot deletes the chosen destination album
  useEffect(() => {
    if (!open || busy || !activeSourceAlbum) return;
    if (destChoice === CREATE_DEFAULT_UNSORTED_SENTINEL) {
      if (!canAutoCreateUnsorted) {
        setDestChoice(existingUnsorted?.id || destinationOptions[0]?.item.id || '');
      }
      return;
    }
    if (
      !destChoice ||
      destChoice === activeSourceAlbum.id ||
      !destinationOptions.some((o) => o.item.id === destChoice)
    ) {
      setDestChoice(
        existingUnsorted?.id ||
          (canAutoCreateUnsorted ? CREATE_DEFAULT_UNSORTED_SENTINEL : destinationOptions[0]?.item.id || '')
      );
    }
  }, [open, busy, activeSourceAlbum, destChoice, canAutoCreateUnsorted, existingUnsorted?.id, destinationOptions]);

  useEffect(() => {
    const dlg = dialogRef.current;
    if (!dlg) return;
    if (open) {
      if (!dlg.open) {
        try {
          dlg.showModal();
        } catch {
          // Ignore if already open
        }
      }
    } else if (dlg.open) {
      dlg.close();
    }
  }, [open]);

  const cardsInSource = useMemo(
    () => (activeSourceAlbum ? collection.filter((c) => c.albumId === activeSourceAlbum.id) : []),
    [collection, activeSourceAlbum]
  );
  const totalCopies = useMemo(
    () => cardsInSource.reduce((s, c) => s + (c.qty || 1), 0),
    [cardsInSource]
  );
  const totalValue = useMemo(
    () => cardsInSource.reduce((s, c) => s + (c.priceEur || 0) * (c.qty || 1), 0),
    [cardsInSource]
  );

  const handleSelectSource = (nextId: string) => {
    setSelectedSourceId(nextId);
    const nextAlbum = albums.find((a) => a.id === nextId) || null;
    const defaults = computeDefaultsForSource(nextAlbum, albums, tradeBinderAlbumId);
    setDestChoice(defaults.dest);
    setDeleteEmptyAlbum(defaults.deleteEmpty);
  };

  const handleCancel = (e: React.SyntheticEvent<HTMLDialogElement>) => {
    e.preventDefault();
    if (!busy) onClose();
  };

  const handleNativeClose = () => {
    if (busy) {
      const dlg = dialogRef.current;
      if (dlg && !dlg.open) {
        try {
          dlg.showModal();
        } catch {
          // ignore
        }
      }
      return;
    }
    if (open) onClose();
  };

  const handleBackdropClick = (e: React.MouseEvent<HTMLDialogElement>) => {
    if (e.target === dialogRef.current && isMobileOrTablet && !busy) {
      onClose();
    }
  };

  const isLinkedToThisDeck = Boolean(
    deck && activeSourceAlbum && deck.linkedAlbumId === activeSourceAlbum.id
  );
  const isSharedTradeSource = Boolean(
    activeSourceAlbum && tradeBinderAlbumId && activeSourceAlbum.id === tradeBinderAlbumId
  );

  const handleConfirm = async () => {
    if (busy) return;
    const targetSource = activeSourceAlbum;
    if (!targetSource) {
      addToast('Seleziona prima la cartella da smontare.', 'warning');
      return;
    }
    const createDefault = destChoice === CREATE_DEFAULT_UNSORTED_SENTINEL;
    if (!createDefault && (!destChoice || destChoice === targetSource.id)) {
      addToast('Seleziona un album di destinazione.', 'warning');
      return;
    }
    if (totalCopies === 0 && !deleteEmptyAlbum) {
      addToast('La cartella è già vuota: spunta "Elimina la cartella vuota" oppure seleziona un’altra cartella.', 'warning');
      return;
    }
    executingSourceRef.current = targetSource;
    setBusy(true);
    try {
      const res = await disassembleDeckAlbum({
        deckId: deck?.id,
        sourceAlbumId: targetSource.id,
        destinationAlbumId: createDefault ? null : destChoice,
        createDefaultUnsortedAlbum: createDefault,
        deleteEmptyDeckAlbum: targetSource.id === 'album_main' ? false : deleteEmptyAlbum,
      });
      const subject = deck ? 'Mazzo smontato' : 'Cartella smontata';
      addToast(
        res.movedCopies > 0
          ? `${subject}: ${res.movedCopies} copie spostate in "${res.destinationAlbumName}"!`
          : res.deletedSourceAlbum
            ? `Cartella vuota "${targetSource.name}" eliminata${isLinkedToThisDeck ? ' e scollegata' : ''}.`
            : isLinkedToThisDeck
              ? `Cartella "${targetSource.name}" svuotata (resta collegata al mazzo).`
              : `Cartella "${targetSource.name}" svuotata.`,
        'success'
      );
      onCompleted?.(res);
      onClose();
    } catch (err) {
      const msg = (err as Error).message || 'Errore durante lo smontaggio.';
      if (!msg.includes('Limite massimo di 100 album')) {
        addToast(msg, 'error');
      }
    } finally {
      executingSourceRef.current = null;
      if (mountedRef.current) setBusy(false);
    }
  };

  if (!open) return null;

  const hasValidDest = Boolean(
    activeSourceAlbum &&
      (destChoice === CREATE_DEFAULT_UNSORTED_SENTINEL ||
        (Boolean(destChoice) && destChoice !== activeSourceAlbum.id))
  );
  const canSubmit = Boolean(activeSourceAlbum && hasValidDest && (totalCopies > 0 || deleteEmptyAlbum));

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby={titleId}
      onCancel={handleCancel}
      onClose={handleNativeClose}
      onClick={handleBackdropClick}
      className="vault-modal vault-panel max-w-lg w-[min(32rem,calc(100vw-2rem))] max-h-[90dvh] border border-slate-700/80 shadow-2xl"
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void handleConfirm();
        }}
        className="flex flex-col max-h-[90dvh] min-h-0"
      >
        {/* Header */}
        <div className="flex items-center justify-between gap-3 px-5 py-4 border-b border-slate-800 shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-9 h-9 rounded-xl bg-amber-500/20 text-amber-300 flex items-center justify-center shrink-0">
              <PackageOpen className="w-5 h-5" aria-hidden="true" />
            </div>
            <div className="min-w-0">
              <h2 id={titleId} className="font-display text-base font-bold text-white truncate">
                {deck ? 'Smonta Mazzo' : 'Smonta Cartella'}
              </h2>
              <p className="text-[11px] text-slate-400 truncate">
                {activeSourceAlbum
                  ? `Cartella: “${activeSourceAlbum.name}”${deck ? ` · Mazzo: "${deck.name}"` : ''}`
                  : deck
                    ? `Mazzo: "${deck.name}" · Scegli cartella da smontare`
                    : 'Sposta le carte in “Da smistare”'}
              </p>
            </div>
          </div>
          <button
            type="button"
            disabled={busy}
            aria-label="Chiudi"
            onClick={onClose}
            className="text-slate-400 hover:text-white disabled:opacity-40 cursor-pointer av-modal-close shrink-0"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Body */}
        <div className="p-5 overflow-y-auto space-y-4 text-xs flex-1 min-h-0">
          {/* Selectable source album UI when deck is not linked to a collection folder yet */}
          {!sourceAlbum && (
            <div className="space-y-3">
              {customSourceOptions.length === 0 ? (
                <div className="p-3.5 rounded-xl bg-indigo-500/10 border border-indigo-500/30 space-y-2.5">
                  <p className="text-indigo-100 leading-relaxed">
                    Questo mazzo non è ancora collegato a una cartella dedicata della Collezione.
                    Per gestire un mazzo fisicamente, crea prima la sua cartella con{' '}
                    <strong className="text-white">Sposta da Collezione</strong>, oppure seleziona manualmente un album qui sotto.
                  </p>
                  {onRequestAssembly && (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={onRequestAssembly}
                      className="px-3 py-2 rounded-xl bg-emerald-600/25 hover:bg-emerald-600/35 border border-emerald-500/45 text-emerald-100 font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                    >
                      <ArrowRightLeft className="w-3.5 h-3.5 text-emerald-300" aria-hidden="true" />
                      Sposta prima da Collezione →
                    </button>
                  )}
                </div>
              ) : (
                <div className="p-3 rounded-xl bg-slate-900/80 border border-slate-800 flex flex-wrap items-center justify-between gap-2">
                  <span className="text-[11px] text-slate-300 leading-relaxed">
                    Questo mazzo non ha una cartella collegata: scegli quale cartella della Collezione contiene le sue carte.
                  </span>
                  {onRequestAssembly && (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={onRequestAssembly}
                      className="text-[11px] text-emerald-300 hover:text-emerald-200 hover:underline font-semibold cursor-pointer shrink-0"
                    >
                      Monta da Collezione →
                    </button>
                  )}
                </div>
              )}

              <div>
                <label htmlFor={sourceSelectId} className="block text-slate-300 font-semibold mb-1.5">
                  Cartella della Collezione da smontare
                </label>
                <select
                  id={sourceSelectId}
                  disabled={busy}
                  value={selectedSourceId}
                  onChange={(e) => handleSelectSource(e.target.value)}
                  className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-700 text-xs text-white"
                >
                  <option value="">— Seleziona una cartella —</option>
                  {customSourceOptions.length > 0 && (
                    <optgroup label="Cartelle personalizzate">
                      {customSourceOptions.map(({ item, pathLabel }) => (
                        <option key={item.id} value={item.id}>
                          {item.icon || '📁'} {pathLabel} ({albumDirectCopies.get(item.id) || 0} copie)
                        </option>
                      ))}
                    </optgroup>
                  )}
                  {systemSourceOptions.length > 0 && (
                    <optgroup label="Album predefiniti">
                      {systemSourceOptions.map(({ item, pathLabel }) => (
                        <option key={item.id} value={item.id}>
                          {item.icon || '📚'} {pathLabel} ({albumDirectCopies.get(item.id) || 0} copie)
                        </option>
                      ))}
                    </optgroup>
                  )}
                </select>
              </div>
            </div>
          )}

          {activeSourceAlbum && (
            <>
              <div className="p-3.5 rounded-xl bg-slate-900/85 border border-slate-800 space-y-1">
                <div className="text-slate-300">
                  Carte attualmente nella cartella:{' '}
                  <strong className="text-white">
                    {totalCopies} copie ({cardsInSource.length} righe)
                  </strong>{' '}
                  • <strong className="text-emerald-300">{formatEur(totalValue)}</strong>
                </div>
                <p className="text-[11px] text-slate-400 leading-relaxed">
                  Tutte le carte dirette verranno spostate (e fuse con eventuali copie identiche) nella cartella scelta qui sotto.
                  {deck ? (
                    <>
                      {' '}
                      <strong className="text-slate-200">La lista digitale del mazzo resterà salvata e intatta</strong> nella sezione Mazzi.
                    </>
                  ) : null}
                </p>
              </div>

              {activeSourceAlbum.id === 'album_main' && (
                <div className="p-3 rounded-xl bg-amber-500/10 border border-amber-500/35 text-amber-200 flex items-start gap-2">
                  <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-amber-300" aria-hidden="true" />
                  <span>
                    Questa è la tua <strong>{activeSourceAlbum.name}</strong>: lo smontaggio sposterà tutte le{' '}
                    <strong>{totalCopies}</strong> copie presenti al suo interno.
                  </span>
                </div>
              )}

              {isSharedTradeSource && (
                <div className="p-3 rounded-xl bg-amber-500/10 border border-amber-500/35 text-amber-200 flex items-start gap-2">
                  <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-amber-300" aria-hidden="true" />
                  <span>
                    Questa cartella è condivisa come <strong>Trade Binder</strong> con gli amici: se scegli di eliminarla,
                    la condivisione verrà disattivata automaticamente per privacy.
                  </span>
                </div>
              )}

              {sourceSubfolders.length > 0 && (
                <div className="p-3 rounded-xl bg-indigo-500/10 border border-indigo-500/30 text-indigo-200 text-[11px]">
                  Questa cartella contiene{' '}
                  <strong>
                    {sourceSubfolders.length} sottocartell{sourceSubfolders.length === 1 ? 'a' : 'e'}
                  </strong>
                  : verranno spostate solo le carte dirette di &ldquo;{activeSourceAlbum.name}&rdquo; (le sottocartelle resteranno intatte).
                </div>
              )}

              <div>
                <label htmlFor={destSelectId} className="block text-slate-300 font-semibold mb-1.5">
                  Cartella di destinazione
                </label>
                <select
                  id={destSelectId}
                  disabled={busy || !hasValidDest}
                  value={destChoice}
                  onChange={(e) => setDestChoice(e.target.value)}
                  className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-700 text-xs text-white"
                >
                  {canAutoCreateUnsorted && (
                    <option value={CREATE_DEFAULT_UNSORTED_SENTINEL}>
                      📥 Crea automaticamente &ldquo;{DEFAULT_UNSORTED_ALBUM_NAME}&rdquo; (Consigliato)
                    </option>
                  )}
                  {destinationOptions.map(({ item, pathLabel }) => (
                    <option key={item.id} value={item.id}>
                      {item.icon || '📚'} {pathLabel}
                      {existingUnsorted?.id === item.id ? ' (Predefinita)' : ''}
                    </option>
                  ))}
                </select>
                {atAlbumLimit && !existingUnsorted && !sourceIsUnsortedNamed && (
                  <p className="text-[11px] text-amber-300 mt-1">
                    Hai già 100 album (limite massimo): scegli un album esistente come destinazione.
                  </p>
                )}
              </div>

              <label
                className={`flex items-start gap-2.5 p-3 rounded-xl bg-slate-900/60 border border-slate-800 ${
                  activeSourceAlbum.id === 'album_main' ? 'opacity-55 cursor-not-allowed' : 'cursor-pointer'
                }`}
              >
                <input
                  type="checkbox"
                  disabled={busy || activeSourceAlbum.id === 'album_main'}
                  checked={activeSourceAlbum.id === 'album_main' ? false : deleteEmptyAlbum}
                  onChange={(e) => setDeleteEmptyAlbum(e.target.checked)}
                  className="mt-0.5"
                />
                <span className="text-slate-300 leading-relaxed">
                  <strong className="text-white flex items-center gap-1">
                    <Trash2 className="w-3.5 h-3.5 text-rose-300" aria-hidden="true" />
                    Elimina la cartella vuota &ldquo;{activeSourceAlbum.name}&rdquo; dopo lo smontaggio
                  </strong>
                  <span className="block text-[11px] text-slate-400 mt-0.5">
                    {activeSourceAlbum.id === 'album_main'
                      ? 'L’album principale della Collezione non può essere eliminato.'
                      : isLinkedToThisDeck
                      ? 'Se deselezionato, la cartella rimarrà vuota e collegata al mazzo, pronta per rimontarlo con 1 click.'
                      : 'Se deselezionato, la cartella rimarrà vuota nella Collezione.'}
                  </span>
                </span>
              </label>
            </>
          )}
        </div>

        {/* Footer */}
        <div className="px-5 py-3.5 border-t border-slate-800 flex flex-wrap items-center justify-end gap-2 shrink-0 bg-slate-950/40">
          <button
            type="button"
            autoFocus={!isTouchDevice}
            disabled={busy}
            onClick={onClose}
            className="px-4 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-xs font-semibold text-slate-200 disabled:opacity-40 cursor-pointer"
          >
            Annulla
          </button>
          <button
            type="submit"
            disabled={busy || !canSubmit}
            className="px-4 py-2 rounded-xl bg-amber-600 hover:bg-amber-500 text-white text-xs font-semibold flex items-center gap-1.5 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
          >
            {busy && <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />}
            {busy
              ? 'Smontaggio...'
              : !activeSourceAlbum
                ? 'Seleziona Cartella'
                : totalCopies > 0
                  ? `Smonta (${totalCopies} copie)`
                  : deleteEmptyAlbum
                    ? isLinkedToThisDeck
                      ? 'Elimina e Scollega'
                      : 'Elimina Cartella Vuota'
                    : 'Nessuna carta da spostare'}
          </button>
        </div>
      </form>
    </dialog>
  );
};

import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import { AlertTriangle, Loader2, PackageOpen, Trash2, X } from 'lucide-react';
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
  sourceAlbum: Album;
  onClose: () => void;
  onCompleted?: (result: {
    movedCopies: number;
    destinationAlbumId: string;
    destinationAlbumName: string;
    deletedSourceAlbum: boolean;
  }) => void;
}

const CREATE_DEFAULT_UNSORTED_SENTINEL = '__CREATE_DA_SMISTARE__';

/**
 * Native `<dialog className="vault-modal">` modal for disassembling a physical deck album:
 * moves (and merges) all cards out of the deck's collection folder into "Da smistare" (auto-created if missing)
 * or any user-selected album, keeping the saved decklist intact.
 */
export const DeckDisassembleModal: React.FC<DeckDisassembleModalProps> = ({
  open,
  deck = null,
  sourceAlbum,
  onClose,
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

  const sourceIsUnsortedNamed =
    sourceAlbum.name.trim().toLowerCase() === DEFAULT_UNSORTED_ALBUM_NAME.toLowerCase();
  const sourceSubfolders = useMemo(
    () => getDirectChildren(albums, sourceAlbum.id),
    [albums, sourceAlbum.id]
  );
  const isProtectedSource =
    sourceAlbum.id === 'album_main' ||
    (Boolean(tradeBinderAlbumId) && sourceAlbum.id === tradeBinderAlbumId) ||
    sourceSubfolders.length > 0;
  const atAlbumLimit = albums.length >= 100;

  const existingUnsorted = useMemo(
    () =>
      albums.find(
        (a) =>
          a.id !== sourceAlbum.id &&
          a.name.trim().toLowerCase() === DEFAULT_UNSORTED_ALBUM_NAME.toLowerCase()
      ) || null,
    [albums, sourceAlbum.id]
  );

  const destinationOptions = useMemo(
    () => flattenFolderTreeOptions(albums).filter(({ item }) => item.id !== sourceAlbum.id),
    [albums, sourceAlbum.id]
  );

  const canAutoCreateUnsorted = !existingUnsorted && !sourceIsUnsortedNamed && !atAlbumLimit;

  const [destChoice, setDestChoice] = useState<string>(
    existingUnsorted
      ? existingUnsorted.id
      : canAutoCreateUnsorted
        ? CREATE_DEFAULT_UNSORTED_SENTINEL
        : destinationOptions[0]?.item.id || ''
  );
  const [deleteEmptyAlbum, setDeleteEmptyAlbum] = useState<boolean>(!isProtectedSource);
  const [busy, setBusy] = useState<boolean>(false);

  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const mountedRef = useRef(true);
  const initializedForIdRef = useRef<string | null>(null);
  const titleId = useId();
  const destSelectId = useId();

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  // Initialize defaults ONLY on open transition (or switching sourceAlbum while NOT busy).
  // CRITICAL: Do NOT depend on `existingUnsorted?.id` or `albums` — creating "Da smistare" mid-flight
  // must NEVER reset `busy` or flip `deleteEmptyAlbum` back to true!
  useEffect(() => {
    if (!open) {
      initializedForIdRef.current = null;
      return;
    }
    if (busy || initializedForIdRef.current === sourceAlbum.id) return;
    initializedForIdRef.current = sourceAlbum.id;

    const latestAlbums = useVaultStore.getState().meta.albums;
    const foundUnsorted =
      latestAlbums.find(
        (a) =>
          a.id !== sourceAlbum.id &&
          a.name.trim().toLowerCase() === DEFAULT_UNSORTED_ALBUM_NAME.toLowerCase()
      ) || null;
    const destOpts = flattenFolderTreeOptions(latestAlbums).filter(
      ({ item }) => item.id !== sourceAlbum.id
    );
    const allowCreate = !foundUnsorted && !sourceIsUnsortedNamed && latestAlbums.length < 100;
    const subCount = getDirectChildren(latestAlbums, sourceAlbum.id).length;
    const isProtected =
      sourceAlbum.id === 'album_main' ||
      (Boolean(tradeBinderAlbumId) && sourceAlbum.id === tradeBinderAlbumId) ||
      subCount > 0;

    setDestChoice(
      foundUnsorted
        ? foundUnsorted.id
        : allowCreate
          ? CREATE_DEFAULT_UNSORTED_SENTINEL
          : destOpts[0]?.item.id || ''
    );
    setDeleteEmptyAlbum(!isProtected);
    setBusy(false);
  }, [open, sourceAlbum.id, sourceIsUnsortedNamed, tradeBinderAlbumId, busy]);

  // Keep destChoice valid while idle if a remote snapshot deletes the chosen destination album
  useEffect(() => {
    if (!open || busy) return;
    if (destChoice === CREATE_DEFAULT_UNSORTED_SENTINEL) {
      if (!canAutoCreateUnsorted) {
        setDestChoice(existingUnsorted?.id || destinationOptions[0]?.item.id || '');
      }
      return;
    }
    if (destChoice && !destinationOptions.some((o) => o.item.id === destChoice)) {
      setDestChoice(
        existingUnsorted?.id ||
          (canAutoCreateUnsorted ? CREATE_DEFAULT_UNSORTED_SENTINEL : destinationOptions[0]?.item.id || '')
      );
    }
  }, [open, busy, destChoice, canAutoCreateUnsorted, existingUnsorted?.id, destinationOptions]);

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
    () => collection.filter((c) => c.albumId === sourceAlbum.id),
    [collection, sourceAlbum.id]
  );
  const totalCopies = useMemo(
    () => cardsInSource.reduce((s, c) => s + (c.qty || 1), 0),
    [cardsInSource]
  );
  const totalValue = useMemo(
    () => cardsInSource.reduce((s, c) => s + (c.priceEur || 0) * (c.qty || 1), 0),
    [cardsInSource]
  );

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

  const handleConfirm = async () => {
    if (busy) return;
    const createDefault = destChoice === CREATE_DEFAULT_UNSORTED_SENTINEL;
    if (!createDefault && !destChoice) {
      addToast('Seleziona un album di destinazione.', 'warning');
      return;
    }
    setBusy(true);
    try {
      const res = await disassembleDeckAlbum({
        deckId: deck?.id,
        sourceAlbumId: sourceAlbum.id,
        destinationAlbumId: createDefault ? null : destChoice,
        createDefaultUnsortedAlbum: createDefault,
        deleteEmptyDeckAlbum: deleteEmptyAlbum,
      });
      addToast(
        res.movedCopies > 0
          ? `Mazzo smontato: ${res.movedCopies} copie spostate in "${res.destinationAlbumName}"!`
          : res.deletedSourceAlbum
            ? `Cartella vuota "${sourceAlbum.name}" eliminata e scollegata.`
            : `Cartella "${sourceAlbum.name}" svuotata (resta collegata al mazzo).`,
        'success'
      );
      onCompleted?.(res);
      onClose();
    } catch (err) {
      const msg = (err as Error).message || 'Errore durante lo smontaggio del mazzo.';
      if (!msg.includes('Limite massimo di 100 album')) {
        addToast(msg, 'error');
      }
    } finally {
      if (mountedRef.current) setBusy(false);
    }
  };

  if (!open) return null;

  const canSubmit = destChoice === CREATE_DEFAULT_UNSORTED_SENTINEL || Boolean(destChoice);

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
                Smonta Mazzo
              </h2>
              <p className="text-[11px] text-slate-400 truncate">
                Cartella: &ldquo;{sourceAlbum.name}&rdquo;
                {deck ? ` · Mazzo: "${deck.name}"` : ''}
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
          <div className="p-3.5 rounded-xl bg-slate-900/85 border border-slate-800 space-y-1">
            <div className="text-slate-300">
              Carte attualmente nella cartella del mazzo:{' '}
              <strong className="text-white">
                {totalCopies} copie ({cardsInSource.length} righe)
              </strong>{' '}
              • <strong className="text-emerald-300">{formatEur(totalValue)}</strong>
            </div>
            <p className="text-[11px] text-slate-400 leading-relaxed">
              Tutte le carte verranno spostate (e fuse con eventuali copie identiche) nella cartella scelta qui sotto.{' '}
              <strong className="text-slate-200">La lista digitale del mazzo resterà salvata e intatta</strong> nella sezione Mazzi.
            </p>
          </div>

          {sourceAlbum.id === 'album_main' && (
            <div className="p-3 rounded-xl bg-amber-500/10 border border-amber-500/35 text-amber-200 flex items-start gap-2">
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-amber-300" aria-hidden="true" />
              <span>
                Questa è la tua <strong>{sourceAlbum.name}</strong>: lo smontaggio sposterà tutte le{' '}
                <strong>{totalCopies}</strong> copie presenti al suo interno.
              </span>
            </div>
          )}

          {sourceSubfolders.length > 0 && (
            <div className="p-3 rounded-xl bg-indigo-500/10 border border-indigo-500/30 text-indigo-200 text-[11px]">
              Questa cartella contiene <strong>{sourceSubfolders.length} sottocartell{sourceSubfolders.length === 1 ? 'a' : 'e'}</strong>:
              verranno spostate solo le carte dirette di &ldquo;{sourceAlbum.name}&rdquo; (le sottocartelle resteranno intatte).
            </div>
          )}

          <div>
            <label htmlFor={destSelectId} className="block text-slate-300 font-semibold mb-1.5">
              Cartella di destinazione
            </label>
            <select
              id={destSelectId}
              disabled={busy || !canSubmit}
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

          <label className="flex items-start gap-2.5 p-3 rounded-xl bg-slate-900/60 border border-slate-800 cursor-pointer">
            <input
              type="checkbox"
              disabled={busy}
              checked={deleteEmptyAlbum}
              onChange={(e) => setDeleteEmptyAlbum(e.target.checked)}
              className="mt-0.5"
            />
            <span className="text-slate-300 leading-relaxed">
              <strong className="text-white flex items-center gap-1">
                <Trash2 className="w-3.5 h-3.5 text-rose-300" aria-hidden="true" />
                Elimina la cartella vuota &ldquo;{sourceAlbum.name}&rdquo; dopo lo smontaggio
              </strong>
              <span className="block text-[11px] text-slate-400 mt-0.5">
                Se deselezionato, la cartella rimarrà vuota e collegata al mazzo, pronta per rimontarlo con 1 click.
              </span>
            </span>
          </label>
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
            className="px-4 py-2 rounded-xl bg-amber-600 hover:bg-amber-500 text-white text-xs font-semibold flex items-center gap-1.5 disabled:opacity-40 cursor-pointer"
          >
            {busy && <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />}
            {busy
              ? 'Smontaggio...'
              : totalCopies > 0
                ? `Smonta (${totalCopies} copie)`
                : deleteEmptyAlbum
                  ? 'Elimina e Scollega'
                  : 'Conferma'}
          </button>
        </div>
      </form>
    </dialog>
  );
};

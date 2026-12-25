import React, { useEffect, useRef, useState } from 'react';
import { BookOpen, ExternalLink, Loader2, Scale, AlertCircle } from 'lucide-react';
import { fetchCardRulings, type ScryfallRuling } from '../lib/scryfall';
import { OracleText } from './ManaSymbol';

interface CardRulingsPanelProps {
  scryfallId?: string;
  cardName: string;
  oracleText?: string;
  active: boolean;
  onCountLoaded?: (count: number) => void;
}

function formatRulingDate(iso?: string): string {
  if (!iso) return '—';
  const parts = iso.split('-');
  if (parts.length === 3) return `${parts[2]}/${parts[1]}/${parts[0]}`;
  return iso;
}

export const CardRulingsPanel: React.FC<CardRulingsPanelProps> = ({
  scryfallId,
  cardName,
  oracleText,
  active,
  onCountLoaded,
}) => {
  const [rulings, setRulings] = useState<ScryfallRuling[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loadedKey, setLoadedKey] = useState('');
  const loadedKeyRef = useRef('');
  const lastRetryRef = useRef(0);
  const rulingsCountRef = useRef(0);
  const [retryToken, setRetryToken] = useState(0);

  const targetKey = `${scryfallId || ''}|${cardName}`;

  useEffect(() => {
    if (!active || !cardName) {
      setLoading(false);
      return;
    }
    if (loadedKeyRef.current === targetKey && lastRetryRef.current === retryToken) {
      setLoading(false);
      onCountLoaded?.(rulingsCountRef.current);
      return;
    }
    let alive = true;
    const controller = new AbortController();
    lastRetryRef.current = retryToken;
    if (loadedKeyRef.current !== targetKey) {
      setRulings([]);
    }
    setLoading(true);
    setError(null);

    fetchCardRulings(scryfallId, cardName, controller.signal)
      .then((list) => {
        if (!alive || controller.signal.aborted) return;
        loadedKeyRef.current = targetKey;
        rulingsCountRef.current = list.length;
        setRulings(list);
        setLoadedKey(targetKey);
        onCountLoaded?.(list.length);
      })
      .catch(() => {
        if (!alive || controller.signal.aborted) return;
        setError('Impossibile contattare Scryfall per i ruling. Controlla la connessione e riprova.');
      })
      .finally(() => {
        if (alive && !controller.signal.aborted) setLoading(false);
      });

    return () => {
      alive = false;
      controller.abort();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, scryfallId, cardName, targetKey, retryToken]);

  const escapedQueryName = cardName
    .split('//')[0]
    .trim()
    .replace(/\\/g, '\\\\')
    .replace(/"/g, '\\"');
  const scryfallSearchUrl = `https://scryfall.com/search?q=%21%22${encodeURIComponent(
    escapedQueryName
  )}%22`;

  return (
    <div className="space-y-3 text-xs">
      {/* Full Oracle Text Card */}
      {oracleText && (
        <div className="p-3 rounded-xl bg-slate-900/90 border border-slate-800 space-y-1.5">
          <div className="text-[10px] font-bold uppercase tracking-wider text-indigo-300 flex items-center gap-1.5">
            <BookOpen className="w-3.5 h-3.5" /> Testo Oracle
          </div>
          <OracleText text={oracleText} size="xs" className="text-slate-200" />
        </div>
      )}

      {/* Official Rulings Section */}
      <div className="space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="text-[11px] font-bold uppercase tracking-wider text-amber-300 flex items-center gap-1.5">
            <Scale className="w-3.5 h-3.5 shrink-0" /> Ruling Ufficiali WotC / Scryfall
            {!loading && loadedKey === targetKey && (
              <span className="px-1.5 py-0.5 rounded-full bg-amber-500/15 border border-amber-400/30 text-amber-200 text-[10px] font-mono">
                {rulings.length}
              </span>
            )}
          </div>
          <a
            href={scryfallSearchUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="text-[11px] text-indigo-300 hover:text-indigo-200 inline-flex items-center gap-1 shrink-0 mobile-tablet:py-1.5 mobile-tablet:px-2"
          >
            Scryfall <ExternalLink className="w-3 h-3" />
          </a>
        </div>

        {loading ? (
          <div className="p-6 rounded-xl bg-slate-900/70 border border-slate-800 flex items-center justify-center gap-2 text-slate-400">
            <Loader2 className="w-4 h-4 animate-spin text-indigo-400" />
            Caricamento ruling ufficiali da Scryfall...
          </div>
        ) : error ? (
          <div className="p-3 rounded-xl bg-rose-500/10 border border-rose-500/30 text-rose-200 flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <AlertCircle className="w-4 h-4 shrink-0" />
              <span>{error}</span>
            </div>
            <button
              type="button"
              onClick={() => setRetryToken((n) => n + 1)}
              className="px-2.5 py-1 rounded-lg bg-rose-500/20 hover:bg-rose-500/35 text-rose-100 text-[11px] font-semibold shrink-0 cursor-pointer"
            >
              Riprova
            </button>
          </div>
        ) : rulings.length === 0 ? (
          <div className="p-4 rounded-xl bg-slate-900/70 border border-slate-800 text-slate-400 text-center space-y-1">
            <p className="font-medium text-slate-300">Nessun ruling speciale registrato</p>
            <p className="text-[11px] text-slate-500">
              Wizards of the Coast non ha pubblicato note di regolamento aggiuntive per questa carta: fa fede il testo Oracle standard.
            </p>
          </div>
        ) : (
          <div className="space-y-2 max-h-[340px] overflow-y-auto pr-1 av-untrap-scroll">
            {rulings.map((r, idx) => (
              <div
                key={`${r.published_at}-${idx}`}
                className="p-3 rounded-xl bg-slate-900/85 border border-slate-800/90 space-y-1.5"
              >
                <div className="flex items-center justify-between gap-2 text-[10px]">
                  <span
                    className={`px-1.5 py-0.5 rounded font-bold uppercase ${
                      r.source === 'wotc'
                        ? 'bg-indigo-500/20 text-indigo-200 border border-indigo-400/30'
                        : 'bg-slate-800 text-slate-300 border border-slate-700'
                    }`}
                  >
                    {r.source === 'wotc' ? 'WotC Official' : r.source}
                  </span>
                  <span className="font-mono text-slate-400">{formatRulingDate(r.published_at)}</span>
                </div>
                <OracleText text={r.comment} size="xs" className="text-slate-200 leading-relaxed" />
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
};

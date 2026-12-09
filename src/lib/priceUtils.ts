import type { PriceSettings, PricesSnapshot } from '../types/mtg';

export const DEFAULT_PRICE_SETTINGS: PriceSettings = {
  priceSource: 'hybrid',
  usdToEurRate: 0.92,
  autoSyncEnabled: true,
  currency: 'EUR',
};

export function sanitizePricesSnapshot(raw: unknown): PricesSnapshot | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const obj = raw as Record<string, unknown>;
  const toNum = (v: unknown): number | undefined => {
    if (v === null || v === undefined || v === '') return undefined;
    const n = typeof v === 'number' ? v : parseFloat(String(v).replace(',', '.'));
    return Number.isFinite(n) && n > 0 ? n : undefined;
  };
  // Include Foil-Etched prices (eur_etched / usd_etched) as fallback inside foil slots
  // so Foil-Etched cards never collapse to €0.00 while staying 100% compatible with firestore.rules
  const snap: PricesSnapshot = {
    eur: toNum(obj.eur),
    eurFoil: toNum(obj.eurFoil ?? obj.eur_foil ?? obj.eurEtched ?? obj.eur_etched),
    usd: toNum(obj.usd),
    usdFoil: toNum(obj.usdFoil ?? obj.usd_foil ?? obj.usdEtched ?? obj.usd_etched),
  };
  if (!snap.eur && !snap.eurFoil && !snap.usd && !snap.usdFoil) return undefined;
  return snap;
}

export function computePriceFromSnapshot(
  snap: PricesSnapshot | undefined,
  foil = false,
  settings: PriceSettings = DEFAULT_PRICE_SETTINGS
): number {
  const clean = sanitizePricesSnapshot(snap);
  if (!clean) return 0;
  const rateRaw = Number(settings.usdToEurRate);
  const rate = Number.isFinite(rateRaw) && rateRaw > 0 && rateRaw < 100 ? rateRaw : 0.92;
  const mode = settings.priceSource || 'hybrid';

  if (mode === 'cardmarket_live') {
    const cmVal = foil ? clean.eurFoil ?? clean.eur : clean.eur ?? clean.eurFoil;
    return cmVal ? Number(cmVal.toFixed(2)) : 0;
  }
  if (mode === 'tcgplayer') {
    const tcgExact = foil ? clean.usdFoil : clean.usd;
    if (tcgExact) return Number((tcgExact * rate).toFixed(2));
    const cmExact = foil ? clean.eurFoil : clean.eur;
    if (cmExact) return Number(cmExact.toFixed(2));
    const tcgCross = foil ? clean.usd : clean.usdFoil;
    if (tcgCross) return Number((tcgCross * rate).toFixed(2));
    const cmCross = foil ? clean.eur : clean.eurFoil;
    return cmCross ? Number(cmCross.toFixed(2)) : 0;
  }
  // hybrid: prioritize matching finish (Cardmarket EUR -> TCGplayer USD * rate) before cross-finish fallback
  if (foil) {
    if (clean.eurFoil) return Number(clean.eurFoil.toFixed(2));
    if (clean.usdFoil) return Number((clean.usdFoil * rate).toFixed(2));
    if (clean.eur) return Number(clean.eur.toFixed(2));
    if (clean.usd) return Number((clean.usd * rate).toFixed(2));
    return 0;
  }
  if (clean.eur) return Number(clean.eur.toFixed(2));
  if (clean.usd) return Number((clean.usd * rate).toFixed(2));
  if (clean.eurFoil) return Number(clean.eurFoil.toFixed(2));
  if (clean.usdFoil) return Number((clean.usdFoil * rate).toFixed(2));
  return 0;
}

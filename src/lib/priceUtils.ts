import type { PriceSettings, PricesSnapshot } from '../types/mtg';

export const DEFAULT_PRICE_SETTINGS: PriceSettings = {
  priceSource: 'hybrid',
  usdToEurRate: 0.92,
  autoSyncEnabled: true,
  currency: 'EUR',
};

const MAX_SAFE_PRICE_EUR = 10_000_000;

function parseSafePositivePrice(v: unknown): number | undefined {
  if (typeof v === 'number') {
    return Number.isFinite(v) && v > 0 ? Math.min(MAX_SAFE_PRICE_EUR, v) : undefined;
  }
  if (typeof v !== 'string') return undefined;
  let cleaned = v
    .trim()
    .replace(/(?:US|CA|AU)\$/gi, '')
    .replace(/\b(?:EUR|USD|GBP)\b/gi, '')
    .replace(/[€$£\s\u00A0]/g, '');
  if (!cleaned) return undefined;
  // Handle both EU ("1.250,50", "1.250.000") and US ("1,250.50") thousands/decimal formats accurately
  // Never misclassify 3-decimal floats like "0.050" or "1.500" as thousands!
  if (/^[1-9]\d{0,2}(\.\d{3})+(,\d+)$/.test(cleaned) || /^[1-9]\d{0,2}(\.\d{3}){2,}$/.test(cleaned)) {
    cleaned = cleaned.replace(/\./g, '').replace(',', '.');
  } else if (/^[1-9]\d{0,2}(,\d{3})+(\.\d+)?$/.test(cleaned)) {
    cleaned = cleaned.replace(/,/g, '');
  } else if (cleaned.includes(',') && cleaned.includes('.')) {
    if (cleaned.lastIndexOf(',') > cleaned.lastIndexOf('.')) {
      cleaned = cleaned.replace(/\./g, '').replace(',', '.');
    } else {
      cleaned = cleaned.replace(/,/g, '');
    }
  } else if (cleaned.includes(',')) {
    cleaned = cleaned.replace(',', '.');
  }
  const n = Number(cleaned);
  return Number.isFinite(n) && n > 0 ? Math.min(MAX_SAFE_PRICE_EUR, n) : undefined;
}

function roundSafePrice(val: number): number {
  if (!Number.isFinite(val) || val <= 0) return 0;
  return Math.min(MAX_SAFE_PRICE_EUR, Math.round(val * 100) / 100);
}

export function sanitizePricesSnapshot(raw: unknown): PricesSnapshot | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const obj = raw as Record<string, unknown>;
  const usdEtchedVal =
    parseSafePositivePrice(obj.usdEtched) ?? parseSafePositivePrice(obj.usd_etched);
  // Evaluate each candidate individually so 0 / "" / "0.00" never short-circuit Foil-Etched fallback
  const snap: PricesSnapshot = {
    eur: parseSafePositivePrice(obj.eur),
    eurFoil:
      parseSafePositivePrice(obj.eurFoil) ??
      parseSafePositivePrice(obj.eur_foil) ??
      parseSafePositivePrice(obj.eurEtched) ??
      parseSafePositivePrice(obj.eur_etched),
    usd: parseSafePositivePrice(obj.usd),
    usdFoil:
      parseSafePositivePrice(obj.usdFoil) ??
      parseSafePositivePrice(obj.usd_foil) ??
      usdEtchedVal,
    ...(usdEtchedVal !== undefined ? { usdEtched: usdEtchedVal } : {}),
  };
  if (!snap.eur && !snap.eurFoil && !snap.usd && !snap.usdFoil && !snap.usdEtched) return undefined;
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
    if (foil) {
      if (clean.eurFoil) return roundSafePrice(clean.eurFoil);
      // Prioritize Foil-Etched USD converted to EUR before falling back to non-foil EUR
      if (clean.usdEtched) return roundSafePrice(clean.usdEtched * rate);
      if (clean.eur) return roundSafePrice(clean.eur);
      return 0;
    }
    const cmVal = clean.eur ?? clean.eurFoil;
    if (cmVal) return roundSafePrice(cmVal);
    if (clean.usdEtched) return roundSafePrice(clean.usdEtched * rate);
    return 0;
  }
  if (mode === 'tcgplayer') {
    const tcgExact = foil ? clean.usdFoil : clean.usd;
    if (tcgExact) return roundSafePrice(tcgExact * rate);
    const cmExact = foil ? clean.eurFoil : clean.eur;
    if (cmExact) return roundSafePrice(cmExact);
    const tcgCross = foil ? clean.usd : clean.usdFoil;
    if (tcgCross) return roundSafePrice(tcgCross * rate);
    const cmCross = foil ? clean.eur : clean.eurFoil;
    return cmCross ? roundSafePrice(cmCross) : 0;
  }
  // hybrid: prioritize matching finish (Cardmarket EUR -> TCGplayer USD * rate) before cross-finish fallback
  if (foil) {
    if (clean.eurFoil) return roundSafePrice(clean.eurFoil);
    if (clean.usdFoil) return roundSafePrice(clean.usdFoil * rate);
    if (clean.eur) return roundSafePrice(clean.eur);
    if (clean.usd) return roundSafePrice(clean.usd * rate);
    return 0;
  }
  if (clean.eur) return roundSafePrice(clean.eur);
  if (clean.usd) return roundSafePrice(clean.usd * rate);
  if (clean.eurFoil) return roundSafePrice(clean.eurFoil);
  if (clean.usdFoil) return roundSafePrice(clean.usdFoil * rate);
  return 0;
}

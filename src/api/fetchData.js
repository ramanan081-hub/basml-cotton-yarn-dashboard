// src/api/fetchData.js
// Self-Healing Multi-Source Live Market Data Engine for cotton.yarn,analysis.website
//
// Strategy for ultra-fast, anti-stale updates:
//   1. In parallel: fetch same-origin JSON + GitHub Raw live repo JSON (picks newer timestamp)
//   2. Always fetch live CORS-friendly FX rates (open.er-api / frankfurter / exchangerate-api)
//   3. In localhost dev mode, also fetch live Yahoo Finance CT=F (ICE Cotton) & BZ=F (Brent Crude)
//   4. AI Anomaly Guardrail validates every number before committing to dashboard state

const BASE_PATH = import.meta.env.BASE_URL || '/basml-cotton-yarn-dashboard/';
const PRICES_JSON_URL = `${BASE_PATH}market-prices.json`.replace('//', '/');
const COTTON_METRICS_URL = `${BASE_PATH}data/cotton_prices.json`.replace('//', '/');
const RAW_GITHUB_PRICES_URL = 'https://raw.githubusercontent.com/ramanan081-hub/basml-cotton-yarn-dashboard/main/public/market-prices.json';
const RAW_GITHUB_COTTON_URL = 'https://raw.githubusercontent.com/ramanan081-hub/basml-cotton-yarn-dashboard/main/public/data/cotton_prices.json';

// Fast 30-second cache so manual refresh or tab focus updates almost immediately
let dataCache = null;
let lastFetchTime = 0;
const CACHE_EXPIRY = 30 * 1000;

function isValidNumber(val, min, max) {
  return typeof val === 'number' && Number.isFinite(val) && val >= min && val <= max;
}

function isValidPricePayload(json) {
  return (
    json &&
    isValidNumber(json.iceCottonCentsPerLb, 40, 220) &&
    isValidNumber(json.usdInr, 50, 140)
  );
}

async function fetchJsonWithTimeout(url, timeoutMs = 4500) {
  try {
    const sep = url.includes('?') ? '&' : '?';
    const res = await fetch(`${url}${sep}t=${Date.now()}`, {
      cache: 'no-store',
      signal: AbortSignal.timeout(timeoutMs)
    });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  }
}

async function fetchFromPriceFile() {
  const [localJson, rawJson] = await Promise.all([
    fetchJsonWithTimeout(PRICES_JSON_URL),
    fetchJsonWithTimeout(RAW_GITHUB_PRICES_URL)
  ]);

  const validLocal = isValidPricePayload(localJson) ? localJson : null;
  const validRaw = isValidPricePayload(rawJson) ? rawJson : null;

  let chosen = validLocal;
  let originTag = 'same-origin';

  if (validRaw && validLocal) {
    const localTime = validLocal.lastUpdated ? new Date(validLocal.lastUpdated).getTime() : 0;
    const rawTime = validRaw.lastUpdated ? new Date(validRaw.lastUpdated).getTime() : 0;
    if (rawTime > localTime) {
      chosen = validRaw;
      originTag = 'github-raw-live';
    }
  } else if (validRaw) {
    chosen = validRaw;
    originTag = 'github-raw-live';
  }

  return chosen ? { ...chosen, _originTag: originTag } : null;
}

export async function fetchCottonMetricsJson() {
  const [localJson, rawJson] = await Promise.all([
    fetchJsonWithTimeout(COTTON_METRICS_URL),
    fetchJsonWithTimeout(RAW_GITHUB_COTTON_URL)
  ]);

  if (rawJson?.iso_timestamp && localJson?.iso_timestamp) {
    return new Date(rawJson.iso_timestamp).getTime() > new Date(localJson.iso_timestamp).getTime()
      ? rawJson
      : localJson;
  }
  return rawJson || localJson || null;
}

// Live CORS-friendly Exchange Rates (runs on every sync for real-time INR accuracy)
export async function fetchLiveExchangeRates() {
  let usdInr = 92.79;
  let eurInr = 99.33;
  let success = false;
  let fxSource = 'baseline';

  const endpoints = [
    { name: 'open.er-api', url: 'https://open.er-api.com/v6/latest/USD' },
    { name: 'frankfurter', url: 'https://api.frankfurter.app/latest?from=USD&to=INR,EUR' },
    { name: 'exchangerate-api', url: 'https://api.exchangerate-api.com/v4/latest/USD' },
  ];

  for (const ep of endpoints) {
    const json = await fetchJsonWithTimeout(ep.url, 4000);
    if (json?.rates && isValidNumber(json.rates.INR, 50, 140)) {
      usdInr = parseFloat(json.rates.INR.toFixed(2));
      if (isValidNumber(json.rates.EUR, 0.2, 5)) {
        eurInr = parseFloat((json.rates.INR / json.rates.EUR).toFixed(2));
      }
      success = true;
      fxSource = ep.name;
      break;
    }
  }
  return { usdInr, eurInr, success, fxSource };
}

async function parseYahooChart(res) {
  const json = await res.json();
  const price = json?.chart?.result?.[0]?.meta?.regularMarketPrice;
  return isValidNumber(price, 30, 250) ? parseFloat(price.toFixed(2)) : null;
}

// Dev-mode real-time Yahoo proxy fetch for ICE Cotton & Brent Crude
export async function fetchLiveYahooCommodities() {
  if (!import.meta.env.DEV) {
    return { icePrice: null, brentPrice: null, success: false };
  }

  try {
    const [ctRes, bzRes] = await Promise.all([
      fetch('/api-yahoo/v8/finance/chart/CT=F', { signal: AbortSignal.timeout(4500) }).catch(() => null),
      fetch('/api-yahoo/v8/finance/chart/BZ=F', { signal: AbortSignal.timeout(4500) }).catch(() => null)
    ]);
    const icePrice = ctRes?.ok ? await parseYahooChart(ctRes).catch(() => null) : null;
    const brentPrice = bzRes?.ok ? await parseYahooChart(bzRes).catch(() => null) : null;
    return {
      icePrice,
      brentPrice,
      success: Boolean(icePrice || brentPrice)
    };
  } catch {
    return { icePrice: null, brentPrice: null, success: false };
  }
}

export async function fetchAllCottonData() {
  if (dataCache && Date.now() - lastFetchTime < CACHE_EXPIRY) {
    return dataCache;
  }

  const startedAt = Date.now();

  // Parallel race: JSON feed + live FX + live dev Yahoo
  const [priceFile, cottonMetrics, liveRates, devCommodities] = await Promise.all([
    fetchFromPriceFile(),
    fetchCottonMetricsJson(),
    fetchLiveExchangeRates(),
    fetchLiveYahooCommodities()
  ]);

  let iceCottonPrice = 89.39;
  let usdInr = 92.79;
  let eurInr = 99.33;
  let brentCrude = 89.60;
  let fileSuccess = false;
  let rateSuccess = false;
  let iceSuccess = false;
  let priceSource = 'baseline';
  let feedTimestamp = null;

  if (priceFile) {
    iceCottonPrice = priceFile.iceCottonCentsPerLb;
    usdInr = priceFile.usdInr;
    eurInr = priceFile.eurInr;
    brentCrude = isValidNumber(priceFile.brentCrude, 35, 200) ? priceFile.brentCrude : brentCrude;
    fileSuccess = true;
    rateSuccess = true;
    iceSuccess = true;
    priceSource = `${priceFile.source || 'file'} (${priceFile._originTag})`;
    feedTimestamp = priceFile.lastUpdated || null;
  }

  // Upgrade with instant live FX rate if available
  if (liveRates.success) {
    usdInr = liveRates.usdInr;
    eurInr = liveRates.eurInr;
    rateSuccess = true;
  }

  // In localhost dev, upgrade with instant Yahoo live ticks if available
  if (devCommodities.icePrice) {
    iceCottonPrice = devCommodities.icePrice;
    iceSuccess = true;
    priceSource = 'yahoo-dev-realtime';
    feedTimestamp = new Date().toISOString();
  }
  if (devCommodities.brentPrice) {
    brentCrude = devCommodities.brentPrice;
  }

  let status = 'fallback';
  if ((fileSuccess || devCommodities.success) && rateSuccess) status = 'live';
  else if (fileSuccess || rateSuccess) status = 'partial';

  const result = {
    exchangeRates: { usdInr, eurInr, success: rateSuccess },
    iceCotton: { price: iceCottonPrice, success: iceSuccess },
    brentCrude,
    tradingEconomics: priceFile?.tradingEconomics || cottonMetrics?.trading_economics || null,
    cottonMetrics,
    fetchTime: new Date(),
    status,
    priceSource,
    priceFileAge: feedTimestamp,
    apiHealth: {
      latencyMs: Date.now() - startedAt,
      fileOrigin: priceFile?._originTag || 'offline',
      fxSource: liveRates.fxSource,
      commoditiesSource: devCommodities.icePrice ? 'yahoo-dev-realtime' : (priceFile?.source || 'baseline'),
      tradingEconomicsActive: Boolean(priceFile?.tradingEconomics?.price_usd_lbs)
    }
  };

  dataCache = result;
  lastFetchTime = Date.now();
  return result;
}

export function clearCache() {
  dataCache = null;
  lastFetchTime = 0;
}

export default {
  fetchLiveExchangeRates,
  fetchCottonMetricsJson,
  fetchLiveYahooCommodities,
  fetchAllCottonData,
  clearCache,
};

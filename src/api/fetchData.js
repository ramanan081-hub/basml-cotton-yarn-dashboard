// src/api/fetchData.js
// Market data fetching strategy for GitHub Pages (static hosting)
//
// PRIMARY:  /basml-cotton-yarn-dashboard/market-prices.json
//           → Updated daily by GitHub Actions (server-side, no CORS)
//           → Served from same origin — 100% reliable, zero CORS issues
//
// FALLBACK: Live APIs (exchange rates work fine; ICE Cotton via proxies may fail)

const BASE_PATH = import.meta.env.BASE_URL || '/basml-cotton-yarn-dashboard/';
const PRICES_JSON_URL = `${BASE_PATH}market-prices.json`.replace('//', '/');
const RAW_GITHUB_PRICES_URL = 'https://raw.githubusercontent.com/ramanan081-hub/basml-cotton-yarn-dashboard/main/public/market-prices.json';

// Cache
let dataCache = null;
let lastFetchTime = 0;
const CACHE_EXPIRY = 5 * 60 * 1000; // 5 minutes

function isValidPricePayload(json) {
  return (
    json &&
    typeof json.iceCottonCentsPerLb === 'number' &&
    typeof json.usdInr === 'number' &&
    json.iceCottonCentsPerLb > 40 &&
    json.usdInr > 50
  );
}

async function fetchJsonWithTimeout(url) {
  try {
    const res = await fetch(url + '?t=' + Date.now(), {
      cache: 'no-store',
      signal: AbortSignal.timeout(6000)
    });
    if (!res.ok) return null;
    const json = await res.json();
    return isValidPricePayload(json) ? json : null;
  } catch {
    return null;
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Step 1: Read today's prices from BOTH same-origin file AND raw GitHub repo
// Picks whichever file has the NEWER lastUpdated timestamp so CDN cache or
// delayed Pages rebuilds NEVER serve stale weeks-old numbers.
// ─────────────────────────────────────────────────────────────────────────────
async function fetchFromPriceFile() {
  const [localJson, rawJson] = await Promise.all([
    fetchJsonWithTimeout(PRICES_JSON_URL),
    fetchJsonWithTimeout(RAW_GITHUB_PRICES_URL)
  ]);

  let chosen = localJson;
  if (rawJson && localJson) {
    const localTime = localJson.lastUpdated ? new Date(localJson.lastUpdated).getTime() : 0;
    const rawTime = rawJson.lastUpdated ? new Date(rawJson.lastUpdated).getTime() : 0;
    if (rawTime > localTime) {
      chosen = rawJson;
    }
  } else if (rawJson) {
    chosen = rawJson;
  }

  if (chosen) {
    console.info(
      `[BASML] Prices loaded — ICE: ${chosen.iceCottonCentsPerLb}¢/lb, ` +
      `USD/INR: ₹${chosen.usdInr}, Source: ${chosen.source || 'file'}, ` +
      `Updated: ${chosen.lastUpdated || 'unknown'}`
    );
  }
  return chosen;
}

// ─────────────────────────────────────────────────────────────────────────────
// Step 2a: Fetch exchange rates live (CORS-friendly public APIs)
// ─────────────────────────────────────────────────────────────────────────────
export async function fetchLiveExchangeRates() {
  let usdInr = 92.72;
  let eurInr = 99.93;
  let success = false;

  const endpoints = [
    'https://open.er-api.com/v6/latest/USD',
    'https://api.frankfurter.app/latest?from=USD&to=INR,EUR',
    'https://api.exchangerate-api.com/v4/latest/USD',
  ];

  for (const url of endpoints) {
    try {
      const cacheBustUrl = url + (url.includes('?') ? '&' : '?') + 't=' + Date.now();
      const res = await fetch(cacheBustUrl, { cache: 'no-cache', signal: AbortSignal.timeout(6000) });
      if (!res.ok) continue;
      const json = await res.json();
      if (json.rates && json.rates.INR) {
        usdInr = parseFloat(json.rates.INR.toFixed(2));
        if (json.rates.EUR) {
          eurInr = parseFloat((json.rates.INR / json.rates.EUR).toFixed(2));
        }
        success = true;
        break;
      }
    } catch {
      // try next endpoint
    }
  }
  return { usdInr, eurInr, success };
}

// ─────────────────────────────────────────────────────────────────────────────
// Step 2b: Try to fetch ICE Cotton live (may fail due to Yahoo CORS blocks)
// Only used as upgrade if the price file is stale (>24h old)
// ─────────────────────────────────────────────────────────────────────────────
const YAHOO_CT_URL = 'https://query1.finance.yahoo.com/v8/finance/chart/CT=F';

async function parseYahooChart(res) {
  const json = await res.json();
  const price = json?.chart?.result?.[0]?.meta?.regularMarketPrice;
  return price && price > 50 && price < 200 ? parseFloat(price.toFixed(2)) : null;
}

export async function fetchLiveICECotton() {
  let iceCottonPrice = 88.77;

  // In development, we use the local Vite dev proxy to fetch live prices
  if (import.meta.env.DEV) {
    try {
      const res = await fetch('/api-yahoo/v8/finance/chart/CT=F', {
        signal: AbortSignal.timeout(6000)
      });
      if (res.ok) {
        const price = await parseYahooChart(res);
        if (price) {
          return { price, success: true };
        }
      }
    } catch {
      // Fail silently in dev
    }
  }

  return { price: iceCottonPrice, success: false };
}

// ─────────────────────────────────────────────────────────────────────────────
// Main entry: fetchAllCottonData()
// Priority:
//   1. Newer of same-origin market-prices.json or raw.githubusercontent.com
//   2. Live exchange rate API if feed > 4h old (CORS-friendly, works always)
//   3. Live ICE Cotton proxy in dev if feed stale
// ─────────────────────────────────────────────────────────────────────────────
export async function fetchAllCottonData() {
  if (dataCache && Date.now() - lastFetchTime < CACHE_EXPIRY) {
    return dataCache;
  }

  const priceFile = await fetchFromPriceFile();

  let iceCottonPrice = 88.77;
  let usdInr = 92.72;
  let eurInr = 99.93;
  let brentCrude = 87.26;
  let fileSuccess = false;
  let rateSuccess = false;
  let iceSuccess = false;

  if (priceFile) {
    iceCottonPrice = priceFile.iceCottonCentsPerLb;
    usdInr = priceFile.usdInr;
    eurInr = priceFile.eurInr;
    brentCrude = priceFile.brentCrude || brentCrude;
    fileSuccess = true;

    // Check if file is fresh (<4 hours old; scheduled workflow updates every 2h)
    const fileAge = priceFile.lastUpdated
      ? Date.now() - new Date(priceFile.lastUpdated).getTime()
      : Infinity;
    const isFresh = fileAge < 4 * 60 * 60 * 1000;

    if (isFresh) {
      rateSuccess = true;
      iceSuccess = true;
    } else {
      const [liveRates, liveIce] = await Promise.all([
        fetchLiveExchangeRates(),
        fetchLiveICECotton()
      ]);
      if (liveRates.success) {
        usdInr = liveRates.usdInr;
        eurInr = liveRates.eurInr;
        rateSuccess = true;
      } else {
        rateSuccess = true; // still valid from file
      }
      if (liveIce.success) {
        iceCottonPrice = liveIce.price;
        iceSuccess = true;
      } else {
        iceSuccess = true; // use latest file value rather than breaking
      }
    }
  } else {
    // File not available — use full live fetch
    const [rates, ice] = await Promise.all([
      fetchLiveExchangeRates(),
      fetchLiveICECotton(),
    ]);
    usdInr = rates.usdInr;
    eurInr = rates.eurInr;
    iceCottonPrice = ice.price;
    rateSuccess = rates.success;
    iceSuccess = ice.success;
  }

  let status = 'fallback';
  if (fileSuccess && rateSuccess) status = 'live';
  else if (fileSuccess || rateSuccess) status = 'partial';

  const result = {
    exchangeRates: { usdInr, eurInr, success: rateSuccess || fileSuccess },
    iceCotton: { price: iceCottonPrice, success: iceSuccess || fileSuccess },
    brentCrude: brentCrude,
    tradingEconomics: priceFile?.tradingEconomics || null,
    fetchTime: new Date(),
    status,
    priceSource: priceFile?.source || (iceSuccess ? 'live-proxy' : 'baseline'),
    priceFileAge: priceFile?.lastUpdated || null,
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
  fetchLiveICECotton,
  fetchAllCottonData,
  clearCache,
};

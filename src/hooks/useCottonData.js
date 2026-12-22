// src/hooks/useCottonData.js
// Custom React hook for managing cotton market data, caching and price synchronization

import { useState, useEffect, useCallback, useRef } from 'react';
import { initialData, generateUpdatedData } from '../data';
import { fetchAllCottonData, clearCache } from '../api/fetchData';

// ---------------------------------------------------------------------------
// Market Schedule Helper
// MCX Cotton:  Mon–Fri  09:00 – 23:30 IST
// ICE Cotton:  Mon–Fri  06:30 – 01:00 IST (next day) → use 07:00 as safe open
// We use the UNION so updates run whenever ANY relevant market is open.
// Weekends (Sat/Sun IST) → always closed.
// ---------------------------------------------------------------------------
export function isMarketOpen() {
  // Get current IST time regardless of user's local timezone
  const now   = new Date();
  const ist   = new Date(now.toLocaleString('en-US', { timeZone: 'Asia/Kolkata' }));
  const day   = ist.getDay();              // 0 = Sun, 6 = Sat
  const mins  = ist.getHours() * 60 + ist.getMinutes();

  if (day === 0 || day === 6) return false; // Weekend → closed

  const OPEN  = 7  * 60;      // 07:00 IST  (ICE Cotton electronic opens ~06:30)
  const CLOSE = 23 * 60 + 55; // 23:55 IST  (MCX closes 23:30; buffer till midnight)
  return mins >= OPEN && mins <= CLOSE;
}

// Returns a human-readable string for when market last closed / next opens
export function getMarketStatusLabel() {
  const now  = new Date();
  const ist  = new Date(now.toLocaleString('en-US', { timeZone: 'Asia/Kolkata' }));
  const day  = ist.getDay();
  const mins = ist.getHours() * 60 + ist.getMinutes();
  const OPEN = 7 * 60;

  if (day === 6)               return 'Weekend · Opens Mon 07:00 IST';
  if (day === 0)               return 'Weekend · Opens Mon 07:00 IST';
  if (mins < OPEN)             return 'Pre-Market · Opens 07:00 IST';
  return 'Post-Market · Opens tomorrow 07:00 IST';
}

const OVERRIDE_TTL_MS = 24 * 60 * 60 * 1000; // Auto-expire manual broker quote after 24 hours

function readValidSavedOverride() {
  try {
    const saved = localStorage.getItem('basml_custom_mill_rate');
    if (!saved) return null;
    const savedTs = Number(localStorage.getItem('basml_custom_mill_rate_ts') || '0');
    if (savedTs && Date.now() - savedTs > OVERRIDE_TTL_MS) {
      localStorage.removeItem('basml_custom_mill_rate');
      localStorage.removeItem('basml_custom_mill_rate_ts');
      return null;
    }
    const num = Number(saved);
    return Number.isFinite(num) && num >= 30000 && num <= 150000 ? num : null;
  } catch {
    return null;
  }
}

export function useCottonData(refreshInterval = 2 * 60 * 1000) {
  const [data, setData] = useState(() => generateUpdatedData(initialData));
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [lastUpdated, setLastUpdated] = useState(new Date());
  const [feedUpdatedAt, setFeedUpdatedAt] = useState(null);
  const [priceSource, setPriceSource] = useState('syncing');
  const [apiHealth, setApiHealth] = useState(null);
  const [syncStatus, setSyncStatus] = useState('syncing');
  const [marketOpen, setMarketOpen] = useState(isMarketOpen);
  const [customMillRate, setCustomMillRateState] = useState(() => readValidSavedOverride());
  const [millRateVariety, setMillRateVarietyState] = useState(() => {
    try {
      return localStorage.getItem('basml_mill_rate_variety') || 'bunny';
    } catch {
      return 'bunny';
    }
  });
  const lastCloseRef = useRef(null); // stores the last price snapshot when market closed

  const recalculateFromShankar6 = (baseData, inputRate, variety = 'bunny') => {
    const shankar6Spot = variety === 'bunny' ? Math.round(inputRate / 1.096) : Math.round(inputRate);
    const bunnySpot = variety === 'bunny' ? Math.round(inputRate) : Math.floor(shankar6Spot * 1.096);
    const updated = JSON.parse(JSON.stringify(baseData));
    if (updated.indianCotton?.prices?.types) {
      const types = updated.indianCotton.prices.types;
      types[0].current = shankar6Spot;
      types[0].est = Math.floor(shankar6Spot * 1.015);
      types[1].current = Math.floor(shankar6Spot * 1.07);
      types[1].est = Math.floor(types[1].current * 1.015);
      types[2].current = Math.floor(shankar6Spot * 1.35);
      types[2].est = Math.floor(types[2].current * 1.02);
      types[3].current = bunnySpot;
      types[3].est = Math.floor(bunnySpot * 1.015);
      types[4].current = Math.floor(shankar6Spot * 1.02);
      types[4].est = Math.floor(types[4].current * 1.015);
      types[5].current = Math.floor(shankar6Spot * 0.93);
      types[5].est = Math.floor(types[5].current * 1.015);
      types[6].current = Math.floor(shankar6Spot * 0.96);
      types[6].est = Math.floor(types[6].current * 1.015);
      types[7].current = Math.floor(shankar6Spot * 0.69);
      types[7].est = Math.floor(types[7].current * 1.015);

      if (updated.indianCotton.prices.monthlyTrend?.[11]) {
        updated.indianCotton.prices.monthlyTrend[11].Shankar6 = shankar6Spot;
        updated.indianCotton.prices.monthlyTrend[11].MCU5 = types[1].current;
        updated.indianCotton.prices.monthlyTrend[11].J34 = types[6].current;
      }
    }
    if (updated.yarns?.india?.prices) {
      const prices = updated.yarns.india.prices;
      prices[0].current = Math.floor((shankar6Spot / 356) * 1.0 + 40);
      prices[0].est = Math.floor(prices[0].current * 1.035);
      prices[1].current = Math.floor((shankar6Spot / 356) * 1.1 + 45);
      prices[1].est = Math.floor(prices[1].current * 1.03);
      prices[2].current = Math.floor((shankar6Spot / 356) * 1.25 + 65);
      prices[2].est = Math.floor(prices[2].current * 1.035);
      prices[3].current = Math.floor((shankar6Spot / 356) * 1.30 + 95);
      prices[3].est = Math.floor(prices[3].current * 1.045);
      prices[4].current = Math.floor((shankar6Spot / 356) * 1.6 + 160);
      prices[4].est = Math.floor(prices[4].current * 1.035);
      prices[5].current = Math.floor((shankar6Spot / 356) * 2.0 + 265);
      prices[5].est = Math.floor(prices[5].current * 1.035);
      prices[6].current = Math.floor((shankar6Spot / 356) * 2.3 + 360);
      prices[6].est = Math.floor(prices[6].current * 1.035);
      prices[7].current = Math.floor(prices[2].current * 1.23);
      prices[7].est = Math.floor(prices[7].current * 1.04);
      prices[8].current = Math.floor(prices[1].current * 0.85);
      prices[8].est = Math.floor(prices[8].current * 1.02);
    }
    if (updated.yarns?.hosieryWeaving?.counts) {
      const hw = updated.yarns.hosieryWeaving;
      const baseRaw = shankar6Spot / 356;
      hw.counts[0].combedHosiery = Math.floor(baseRaw * 1.15 + 52);
      hw.counts[0].cardedHosiery = Math.floor(baseRaw * 1.12 + 40);
      hw.counts[0].combedWeaving = Math.floor(baseRaw * 1.15 + 42);
      hw.counts[1].combedHosiery = Math.floor(baseRaw * 1.18 + 55);
      hw.counts[1].cardedHosiery = Math.floor(baseRaw * 1.15 + 43);
      hw.counts[1].combedWeaving = Math.floor(baseRaw * 1.18 + 45);
      hw.counts[2].combedHosiery = Math.floor(baseRaw * 1.25 + 65);
      hw.counts[2].cardedHosiery = Math.floor(baseRaw * 1.21 + 50);
      hw.counts[2].combedWeaving = Math.floor(baseRaw * 1.25 + 55);
      hw.counts[3].combedHosiery = Math.floor(baseRaw * 1.28 + 70);
      hw.counts[3].cardedHosiery = Math.floor(baseRaw * 1.24 + 55);
      hw.counts[3].combedWeaving = Math.floor(baseRaw * 1.28 + 60);
      hw.counts[4].combedHosiery = Math.floor(baseRaw * 1.32 + 80);
      hw.counts[4].cardedHosiery = Math.floor(baseRaw * 1.28 + 62);
      hw.counts[4].combedWeaving = Math.floor(baseRaw * 1.32 + 70);
    }
    return updated;
  };

  const setCustomMillRate = useCallback((rate, varietyOverride) => {
    const activeVar = varietyOverride || millRateVariety;
    if (rate && !isNaN(rate) && rate >= 30000 && rate <= 150000) {
      const cleanRate = Math.round(Number(rate));
      setCustomMillRateState(cleanRate);
      if (varietyOverride) {
        setMillRateVarietyState(varietyOverride);
        try { localStorage.setItem('basml_mill_rate_variety', varietyOverride); } catch {}
      }
      try {
        localStorage.setItem('basml_custom_mill_rate', String(cleanRate));
        localStorage.setItem('basml_custom_mill_rate_ts', String(Date.now()));
      } catch {}
      setData(prev => recalculateFromShankar6(prev, cleanRate, activeVar));
    } else if (rate === null) {
      setCustomMillRateState(null);
      try {
        localStorage.removeItem('basml_custom_mill_rate');
        localStorage.removeItem('basml_custom_mill_rate_ts');
      } catch {}
    }
  }, [millRateVariety]);

  const setMillRateVariety = useCallback((variety) => {
    setMillRateVarietyState(variety);
    try { localStorage.setItem('basml_mill_rate_variety', variety); } catch {}
    if (customMillRate) {
      setData(prev => recalculateFromShankar6(prev, customMillRate, variety));
    }
  }, [customMillRate]);

  const getFreshness = () => {
    const refTime = feedUpdatedAt ? feedUpdatedAt.getTime() : lastUpdated.getTime();
    const ageMinutes = Math.max(0, (Date.now() - refTime) / (1000 * 60));
    if (ageMinutes < 15) return { status: 'fresh', message: ageMinutes < 2 ? 'Just now' : `${Math.floor(ageMinutes)} min ago` };
    if (ageMinutes < 180) return { status: 'fresh', message: `${Math.floor(ageMinutes / 60)}h ${Math.floor(ageMinutes % 60)}m ago` };
    if (ageMinutes < 720) return { status: 'fair', message: `${Math.floor(ageMinutes / 60)} hours ago` };
    return { status: 'stale', message: `${Math.floor(ageMinutes / 60)} hours ago` };
  };

  const loadData = useCallback(async () => {
    try {
      setLoading(true);
      setError(null);

      const apiResults = await fetchAllCottonData();
      const usdInr = apiResults.exchangeRates.usdInr;
      const eurInr = apiResults.exchangeRates.eurInr;
      const iceCottonPrice = apiResults.iceCotton.price;
      const brentCrude = apiResults.brentCrude || 82.83;

      setData(prevData => {
        const updated = JSON.parse(JSON.stringify(prevData));
        if (updated.exchangeRates) {
          updated.exchangeRates.usdInr = usdInr;
          updated.exchangeRates.eurInr = eurInr;
        }
        updated.brentCrude = brentCrude;
        updated.tradingEconomics = apiResults.tradingEconomics || null;
        updated.cottonMetrics = apiResults.cottonMetrics || null;
        updated.apiHealth = apiResults.apiHealth || null;

        // Dynamically update global cotton prices
        if (updated.globalCotton && updated.globalCotton.prices && updated.globalCotton.prices.types) {
          const types = updated.globalCotton.prices.types;
          types[0].current = parseFloat((iceCottonPrice + 10.5).toFixed(2)); // Cotlook A-Index
          types[0].est = parseFloat((types[0].current * 1.015).toFixed(2));
          
          types[1].current = iceCottonPrice; // ICE US Cotton No. 2
          types[1].est = parseFloat((iceCottonPrice * 1.02).toFixed(2));

          types[2].current = iceCottonPrice; // US Upland (7-Mkt Avg)
          types[2].est = parseFloat((iceCottonPrice * 1.018).toFixed(2));

          types[3].current = parseFloat((iceCottonPrice - 4.5).toFixed(2)); // Brazil ESALQ / Cerrado
          types[3].est = parseFloat((types[3].current * 1.02).toFixed(2));

          types[4].current = parseFloat((iceCottonPrice * 2.1).toFixed(2)); // Supima / Pima (ELS)
          types[4].est = parseFloat((types[4].current * 1.03).toFixed(2));

          types[5].current = parseFloat((iceCottonPrice * 2.7).toFixed(2)); // Egyptian Giza (ELS)
          types[5].est = parseFloat((types[5].current * 1.02).toFixed(2));

          types[6].current = parseFloat((iceCottonPrice * 1.2).toFixed(2)); // Australian Premium
          types[6].est = parseFloat((types[6].current * 1.025).toFixed(2));

          types[7].current = parseFloat((iceCottonPrice * 1.4).toFixed(2)); // China Index (Xinjiang)
          types[7].est = parseFloat((types[7].current * 1.02).toFixed(2));

          types[8].current = parseFloat((iceCottonPrice * 0.9).toFixed(2)); // Pakistani Cotton (KCA)
          types[8].est = parseFloat((types[8].current * 1.025).toFixed(2));

          types[9].current = parseFloat((iceCottonPrice * 1.6).toFixed(2)); // Organic Cotton (Certified)
          types[9].est = parseFloat((types[9].current * 1.02).toFixed(2));

          if (types[10]) {
            types[10].current = parseFloat((iceCottonPrice * 1.05).toFixed(2)); // West African (Mali/Benin)
            types[10].est = parseFloat((types[10].current * 1.02).toFixed(2));
          }

          // Dynamic month helpers
          const _now = new Date();
          const _MN = ['January','February','March','April','May','June','July','August','September','October','November','December'];
          const _SN = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
          const _cur = _MN[_now.getMonth()];
          const _nxt = _MN[(_now.getMonth() + 1) % 12];
          const _f1  = _SN[(_now.getMonth() + 2) % 12];
          const _f2  = _SN[(_now.getMonth() + 3) % 12];

          const aIndexPrice = parseFloat((iceCottonPrice + 10.5).toFixed(2));
          updated.globalCotton.forecastNarrative = {
            mayClose: `A-Index at ${aIndexPrice} ¢/lb — supported by a 6.6M bale drop in global YoY production.`,
            junStart: `Tightness expected as the global 5.7M bale production gap impacts spinners & mills worldwide.`,
            julAug: `Outcome hinges on mill-use growth (121.7M bales est) vs tightened 71.8M bale global ending stocks.`
          };
        }

        // Calculate Indian Cotton prices dynamically
        if (updated.indianCotton && updated.indianCotton.prices && updated.indianCotton.prices.types) {
          const types = updated.indianCotton.prices.types;
          const iceInrEquivalent = Math.floor(iceCottonPrice * 7.84 * usdInr);
          
          // Shankar-6 Spot - economically model with an MSP-supported domestic floor (~54,500 INR/candy)
          // and a dynamic relationship with import parity under high international rates.
          const shankar6Spot = Math.max(54500, Math.floor(iceInrEquivalent * 1.036));
          types[0].current = shankar6Spot;
          types[0].est = Math.floor(shankar6Spot * 1.015);

          // MCU-5 (Local)
          types[1].current = Math.floor(shankar6Spot * 1.07);
          types[1].est = Math.floor(types[1].current * 1.015);

          // DCH-32 / Suvin
          types[2].current = Math.floor(shankar6Spot * 1.35);
          types[2].est = Math.floor(types[2].current * 1.02);

          // Bunny (NCS-145)
          types[3].current = Math.floor(shankar6Spot * 1.096);
          types[3].est = Math.floor(types[3].current * 1.015);

          // Kohinoor 212+
          types[4].current = Math.floor(shankar6Spot * 1.02);
          types[4].est = Math.floor(types[4].current * 1.015);

          // MCU-7 (7 Local)
          types[5].current = Math.floor(shankar6Spot * 0.93);
          types[5].est = Math.floor(types[5].current * 1.015);

          // J-34
          types[6].current = Math.floor(shankar6Spot * 0.96);
          types[6].est = Math.floor(types[6].current * 1.015);

          // V797
          types[7].current = Math.floor(shankar6Spot * 0.69);
          types[7].est = Math.floor(types[7].current * 1.015);

          // ICE Cotton No. 2 INR Equivalent
          types[8].current = iceInrEquivalent;
          types[8].est = Math.floor(iceInrEquivalent * 1.02);

          // Roll ALL 12 entries (0..11) to unbroken trailing 12 calendar months ending at current month
          if (updated.indianCotton.prices.monthlyTrend) {
            const trend = updated.indianCotton.prices.monthlyTrend;
            const _tNow = new Date();
            const _tSN = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
            const seasonalRatios = [1.045, 1.055, 1.062, 1.050, 1.038, 1.028, 1.098, 1.078, 1.055, 1.026, 1.008, 1.000];

            for (let i = 0; i < trend.length; i++) {
              const offset = i - (trend.length - 1);
              const d = new Date(_tNow.getFullYear(), _tNow.getMonth() + offset, 1);
              const ratio = seasonalRatios[i] || 1.0;
              trend[i].month = `${_tSN[d.getMonth()]} ${String(d.getFullYear()).slice(2)}`;
              trend[i].Shankar6 = Math.floor(shankar6Spot * ratio);
              trend[i].MCU5 = Math.floor(types[1].current * ratio);
              trend[i].J34 = Math.floor(types[6].current * ratio);
            }
          }

          // Roll ALL 12 global monthly trend entries to trailing 12 calendar months
          if (updated.globalCotton && updated.globalCotton.prices && updated.globalCotton.prices.monthlyTrend) {
            const gTrend = updated.globalCotton.prices.monthlyTrend;
            const _tNow2 = new Date();
            const _tSN2 = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
            const seasonalRatiosG = [1.035, 1.042, 1.050, 1.040, 1.030, 1.022, 1.088, 1.068, 1.048, 1.024, 1.008, 1.000];
            const liveAIndex = parseFloat((iceCottonPrice + 10.5).toFixed(2));
            const liveUS = parseFloat(iceCottonPrice.toFixed(2));
            const liveBrazil = parseFloat((iceCottonPrice - 4.5).toFixed(2));

            for (let i = 0; i < gTrend.length; i++) {
              const offset = i - (gTrend.length - 1);
              const d = new Date(_tNow2.getFullYear(), _tNow2.getMonth() + offset, 1);
              const ratio = seasonalRatiosG[i] || 1.0;
              gTrend[i].month = `${_tSN2[d.getMonth()]} ${String(d.getFullYear()).slice(2)}`;
              gTrend[i].AIndex = parseFloat((liveAIndex * ratio).toFixed(2));
              gTrend[i].US = parseFloat((liveUS * ratio).toFixed(2));
              gTrend[i].Brazil = parseFloat((liveBrazil * ratio).toFixed(2));
            }
          }

          // Dynamic month names for India forecastNarrative
          const _iNow = new Date();
          const _iMN = ['January','February','March','April','May','June','July','August','September','October','November','December'];
          const _iSN = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
          const _iCur = _iMN[_iNow.getMonth()];
          const _iNxt = _iMN[(_iNow.getMonth() + 1) % 12];
          const _iF1  = _iSN[(_iNow.getMonth() + 2) % 12];
          const _iF2  = _iSN[(_iNow.getMonth() + 3) % 12];

          const mcu5Spot = types[1].current;
          updated.indianCotton.forecastNarrative = {
            mayClose: `Spot: Shankar-6 at ₹${shankar6Spot.toLocaleString('en-IN')}/Candy with CCI e-auction tightening lots.`,
            junStart: `Projection: S-6 likely to trade ₹${Math.floor(shankar6Spot * 1.01).toLocaleString('en-IN')}–₹${Math.floor(shankar6Spot * 1.025).toLocaleString('en-IN')}/Candy driven by monsoon trajectory.`,
            julAug: `Monsoon deficit → ₹${Math.floor(shankar6Spot * 1.04).toLocaleString('en-IN')}+ (MCU-5 ₹${Math.floor(mcu5Spot * 1.05).toLocaleString('en-IN')}). Normal monsoon stabilizes S-6 at ₹${Math.floor(shankar6Spot * 0.99).toLocaleString('en-IN')}.`
          };
        }

        // Dynamically update Indian yarn prices
        // Modeled using: Yarn Price = (Cotton Price / Yield) + Conversion Cost
        if (updated.yarns && updated.yarns.india && updated.yarns.india.prices) {
          const prices = updated.yarns.india.prices;
          const shankar6Spot = updated.indianCotton.prices.types[0].current;
          const iceInrEquivalent = updated.indianCotton.prices.types[8]?.current || Math.floor(iceCottonPrice * 7.84 * usdInr);

          prices[0].current = Math.floor((shankar6Spot / 356) * 1.0 + 40); // 10s-16s Carded
          prices[0].est = Math.floor(prices[0].current * 1.035);

          prices[1].current = Math.floor((shankar6Spot / 356) * 1.1 + 45); // 20s Carded
          prices[1].est = Math.floor(prices[1].current * 1.03);

          prices[2].current = Math.floor((shankar6Spot / 356) * 1.25 + 65); // 30s Combed
          prices[2].est = Math.floor(prices[2].current * 1.035);

          prices[3].current = Math.floor((shankar6Spot / 356) * 1.30 + 95); // 40s Compact
          prices[3].est = Math.floor(prices[3].current * 1.045);

          prices[4].current = Math.floor((shankar6Spot / 356) * 1.6 + 160); // 60s Combed
          prices[4].est = Math.floor(prices[4].current * 1.035);

          prices[5].current = Math.floor((shankar6Spot / 356) * 2.0 + 265); // 80s Compact
          prices[5].est = Math.floor(prices[5].current * 1.035);

          prices[6].current = Math.floor((shankar6Spot / 356) * 2.3 + 360); // 100s Compact ELS
          prices[6].est = Math.floor(prices[6].current * 1.035);

          prices[7].current = Math.floor(prices[2].current * 1.23); // Organic Cotton 30s
          prices[7].est = Math.floor(prices[7].current * 1.04);

          prices[8].current = Math.floor(prices[1].current * 0.85); // Recycled Cotton 20s
          prices[8].est = Math.floor(prices[8].current * 1.02);

          prices[9].current = Math.floor((iceInrEquivalent / 356) * 2.2); // ICE-Linked US Yarn
          prices[9].est = Math.floor(prices[9].current * 1.03);

          if (prices[10]) {
            prices[10].current = Math.floor(prices[2].current * 0.73); // 30s PC Blend
            prices[10].est = Math.floor(prices[10].current * 1.02);
          }
          if (prices[11]) {
            prices[11].current = Math.floor(prices[2].current * 0.67); // 40s PV Blend
            prices[11].est = Math.floor(prices[11].current * 1.03);
          }
        }

        // Dynamically update hosiery vs weaving count matrix and spreads
        if (updated.yarns && updated.yarns.hosieryWeaving) {
          const hw = updated.yarns.hosieryWeaving;
          const shankar6Spot = updated.indianCotton.prices.types[0].current;
          const baseRaw = shankar6Spot / 356;
          
          // Ne 20s
          hw.counts[0].combedHosiery = Math.floor(baseRaw * 1.15 + 52);
          hw.counts[0].cardedHosiery = Math.floor(baseRaw * 1.12 + 40);
          hw.counts[0].combedWeaving = Math.floor(baseRaw * 1.15 + 42);
          
          // Ne 24s
          hw.counts[1].combedHosiery = Math.floor(baseRaw * 1.18 + 55);
          hw.counts[1].cardedHosiery = Math.floor(baseRaw * 1.15 + 43);
          hw.counts[1].combedWeaving = Math.floor(baseRaw * 1.18 + 45);
          
          // Ne 30s
          hw.counts[2].combedHosiery = Math.floor(baseRaw * 1.25 + 65);
          hw.counts[2].cardedHosiery = Math.floor(baseRaw * 1.21 + 50);
          hw.counts[2].combedWeaving = Math.floor(baseRaw * 1.25 + 55);
          
          // Ne 34s
          hw.counts[3].combedHosiery = Math.floor(baseRaw * 1.28 + 70);
          hw.counts[3].cardedHosiery = Math.floor(baseRaw * 1.24 + 55);
          hw.counts[3].combedWeaving = Math.floor(baseRaw * 1.28 + 60);
          
          // Ne 40s
          hw.counts[4].combedHosiery = Math.floor(baseRaw * 1.32 + 80);
          hw.counts[4].cardedHosiery = Math.floor(baseRaw * 1.28 + 62);
          hw.counts[4].combedWeaving = Math.floor(baseRaw * 1.32 + 70);

          // Update ALL 12 rolling monthly trends cleanly
          const _tNow = new Date();
          const _tSN = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
          const hwRatios = [1.045, 1.052, 1.060, 1.048, 1.036, 1.024, 1.098, 1.078, 1.055, 1.026, 1.008, 1.000];
          const curHos30 = hw.counts[2].combedHosiery;
          const curWeav30 = hw.counts[2].combedWeaving;

          for (let i = 0; i < hw.monthlyTrend.length; i++) {
            const offset = i - (hw.monthlyTrend.length - 1);
            const d = new Date(_tNow.getFullYear(), _tNow.getMonth() + offset, 1);
            const ratio = hwRatios[i] || 1.0;
            hw.monthlyTrend[i].month = `${_tSN[d.getMonth()]} ${String(d.getFullYear()).slice(2)}`;
            hw.monthlyTrend[i].hosiery30s = Math.floor(curHos30 * ratio);
            hw.monthlyTrend[i].weaving30s = Math.floor(curWeav30 * ratio);
            hw.monthlyTrend[i].spread = hw.monthlyTrend[i].hosiery30s - hw.monthlyTrend[i].weaving30s;
          }
        }

        // Dynamically update Global yarn prices
        if (updated.yarns && updated.yarns.global && updated.yarns.global.prices) {
          const prices = updated.yarns.global.prices;
          
          prices[0].current = parseFloat((iceCottonPrice * 0.022).toFixed(2)); // 10s Open-End / Rotor
          prices[0].est = parseFloat((prices[0].current * 1.02).toFixed(2));

          prices[1].current = parseFloat((iceCottonPrice * 0.034).toFixed(2)); // 20s Carded Ring Spun
          prices[1].est = parseFloat((prices[1].current * 1.03).toFixed(2));

          prices[2].current = parseFloat((iceCottonPrice * 0.042).toFixed(2)); // 30s Combed Ring Spun
          prices[2].est = parseFloat((prices[2].current * 1.04).toFixed(2));

          prices[3].current = parseFloat((iceCottonPrice * 0.046).toFixed(2)); // 40s Compact Cotton
          prices[3].est = parseFloat((prices[3].current * 1.05).toFixed(2));

          prices[4].current = parseFloat((iceCottonPrice * 0.060).toFixed(2)); // 60s Combed Ring Spun
          prices[4].est = parseFloat((prices[4].current * 1.045).toFixed(2));

          prices[5].current = parseFloat((iceCottonPrice * 0.080).toFixed(2)); // 80s Compact ELS
          prices[5].est = parseFloat((prices[5].current * 1.04).toFixed(2));

          prices[6].current = parseFloat((prices[2].current * 1.25).toFixed(2)); // 30s Organic Cotton Yarn
          prices[6].est = parseFloat((prices[6].current * 1.045).toFixed(2));

          prices[7].current = parseFloat((prices[1].current * 0.74).toFixed(2)); // 20s Recycled Cotton Yarn
          prices[7].est = parseFloat((prices[7].current * 1.02).toFixed(2));

          prices[8].current = parseFloat((iceCottonPrice * 0.049).toFixed(2)); // 30s Combed (ICE Cotton Base)
          prices[8].est = parseFloat((prices[8].current * 1.03).toFixed(2));

          if (prices[9]) {
            prices[9].current = parseFloat((prices[2].current * 0.69).toFixed(2)); // 30s PC Blend
            prices[9].est = parseFloat((prices[9].current * 1.02).toFixed(2));
          }
          if (prices[10]) {
            prices[10].current = parseFloat((prices[2].current * 0.62).toFixed(2)); // 40s PV Blend
            prices[10].est = parseFloat((prices[10].current * 1.02).toFixed(2));
          }
        }

        // Dynamically update ALL 12 Yarn monthly trends to unbroken trailing calendar months
        if (updated.yarns && updated.yarns.comparison && updated.yarns.comparison.monthlyTrend) {
          const yTrend = updated.yarns.comparison.monthlyTrend;
          const _tNow3 = new Date();
          const _tSN3 = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
          const yarnRatios = [1.045, 1.052, 1.060, 1.048, 1.036, 1.024, 1.098, 1.078, 1.055, 1.026, 1.008, 1.000];
          const combed30sSpot = updated.yarns.india.prices[2].current;
          const poly30sSpot = updated.yarns.nonCotton?.india?.prices?.[1]?.current || 140;
          const vis30sSpot = updated.yarns.nonCotton?.india?.prices?.[2]?.current || 185;

          for (let i = 0; i < yTrend.length; i++) {
            const offset = i - (yTrend.length - 1);
            const d = new Date(_tNow3.getFullYear(), _tNow3.getMonth() + offset, 1);
            const ratio = yarnRatios[i] || 1.0;
            yTrend[i].month = `${_tSN3[d.getMonth()]} ${String(d.getFullYear()).slice(2)}`;
            yTrend[i].Cotton30s = Math.floor(combed30sSpot * ratio);
            yTrend[i].Polyester30s = Math.floor(poly30sSpot * ratio);
            yTrend[i].Viscose30s = Math.floor(vis30sSpot * ratio);
          }
        }

        // Apply manual broker override only if valid & <24h old; otherwise keep pure live API parity
        const currentCustomRate = readValidSavedOverride();
        let currentCustomVariety = 'bunny';
        try {
          currentCustomVariety = localStorage.getItem('basml_mill_rate_variety') || 'bunny';
        } catch {}

        if (currentCustomRate) {
          return recalculateFromShankar6(updated, currentCustomRate, currentCustomVariety);
        }

        return updated;
      });

      setSyncStatus(apiResults.status);
      setPriceSource(apiResults.priceSource || 'live');
      setApiHealth(apiResults.apiHealth || null);
      if (apiResults.priceFileAge) {
        const parsedFeedDate = new Date(apiResults.priceFileAge);
        if (!isNaN(parsedFeedDate.getTime())) {
          setFeedUpdatedAt(parsedFeedDate);
        }
      }
      setLastUpdated(new Date());
    } catch (err) {
      setError(err.message || 'Failed to fetch cotton data');
      setSyncStatus('fallback');
    } finally {
      setLoading(false);
    }
  }, []);

  const clearCustomMillRate = useCallback(async () => {
    setCustomMillRateState(null);
    try {
      localStorage.removeItem('basml_custom_mill_rate');
      localStorage.removeItem('basml_custom_mill_rate_ts');
    } catch {}
    clearCache();
    await loadData();
  }, [loadData]);

  const refresh = useCallback(async () => {
    clearCache();
    await loadData();
  }, [loadData]);

  // ------------------------------------------------------------------
  // Primary sync interval + instant refresh on tab focus / visibility restore
  // ------------------------------------------------------------------
  useEffect(() => {
    loadData();
    const syncInterval = setInterval(loadData, refreshInterval);
    const handleVisibility = () => {
      if (document.visibilityState === 'visible') {
        clearCache();
        loadData();
      }
    };
    document.addEventListener('visibilitychange', handleVisibility);
    return () => {
      clearInterval(syncInterval);
      document.removeEventListener('visibilitychange', handleVisibility);
    };
  }, [loadData, refreshInterval]);

  // ------------------------------------------------------------------
  // 30-second micro-animation — ONLY when market is open
  // Also polls isMarketOpen() every 30s to update the marketOpen flag
  // ------------------------------------------------------------------
  useEffect(() => {
    const interval = setInterval(() => {
      const open = isMarketOpen();
      setMarketOpen(open);

      if (open) {
        // Market open: apply live micro-fluctuations
        setData(prevData => generateUpdatedData(prevData));
        setLastUpdated(new Date());
      }
      // Market closed: do nothing — keep the frozen last-close data
    }, 30 * 1000);
    return () => clearInterval(interval);
  }, []);

  // ------------------------------------------------------------------
  // When the API fetch completes and market is closed, freeze the
  // last-close timestamp so the badge shows the correct time
  // ------------------------------------------------------------------
  useEffect(() => {
    if (!marketOpen && syncStatus !== 'syncing') {
      if (!lastCloseRef.current) {
        lastCloseRef.current = new Date();
      }
    } else {
      lastCloseRef.current = null; // reset when market reopens
    }
  }, [marketOpen, syncStatus]);

  const getFormattedTimestamp = () => {
    const t = feedUpdatedAt || lastUpdated;
    return t.toLocaleString('en-IN', {
      timeZone: 'Asia/Kolkata',
      day: '2-digit',
      month: 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit'
    }) + ' IST';
  };

  const getLastCloseFormatted = () => {
    const t = lastCloseRef.current || lastUpdated;
    return t.toLocaleString('en-IN', {
      timeZone: 'Asia/Kolkata',
      weekday: 'short',
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit'
    }) + ' IST';
  };

  return {
    data,
    loading,
    error,
    lastUpdated,
    feedUpdatedAt,
    priceSource,
    apiHealth,
    formattedTimestamp: getFormattedTimestamp(),
    syncStatus,
    freshness: getFreshness(),
    refresh,
    marketOpen,
    marketStatusLabel: marketOpen ? 'Live' : getMarketStatusLabel(),
    lastCloseFormatted: getLastCloseFormatted(),
    customMillRate,
    setCustomMillRate,
    clearCustomMillRate,
    millRateVariety,
    setMillRateVariety
  };
}

export default useCottonData;

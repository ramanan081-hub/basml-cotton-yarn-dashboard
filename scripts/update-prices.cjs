const fs = require('fs');
const path = require('path');
const http = require('https');

// Helper to fetch JSON from a URL
function fetchJson(url) {
  return new Promise((resolve, reject) => {
    const options = {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36'
      }
    };
    http.get(url, options, (res) => {
      let data = '';
      res.on('data', (chunk) => { data += chunk; });
      res.on('end', () => {
        try {
          const json = JSON.parse(data);
          resolve(json);
        } catch (e) {
          reject(new Error(`Failed to parse JSON: ${e.message}`));
        }
      });
    }).on('error', (err) => {
      reject(err);
    });
  });
}

// Scrape Yahoo Finance price
async function getYahooPrice(symbol) {
  try {
    const json = await fetchJson(`https://query1.finance.yahoo.com/v8/finance/chart/${symbol}`);
    const price = json?.chart?.result?.[0]?.meta?.regularMarketPrice;
    if (price && price > 10 && price < 300) {
      return parseFloat(price.toFixed(2));
    }
  } catch (e) {
    console.error(`[Scraper] Error fetching Yahoo Finance for ${symbol}:`, e.message);
  }
  return null;
}

// Fetch TradingEconomics Cotton Commodity info (https://tradingeconomics.com/commodity/cotton)
async function getTradingEconomicsCotton() {
  try {
    const html = await new Promise((resolve, reject) => {
      const options = {
        headers: {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
          'Accept-Language': 'en-US,en;q=0.9'
        }
      };
      http.get('https://tradingeconomics.com/commodity/cotton', options, (res) => {
        let body = '';
        res.on('data', (chunk) => { body += chunk; });
        res.on('end', () => resolve(body));
      }).on('error', reject);
    });

    const descMatch = html.match(/<meta[^>]+name=["']description["'][^>]+content=["']([^"]+)["']/i);
    let summary = descMatch ? descMatch[1].replace(/&#39;/g, "'").split('Cotton - values, historical data')[0].trim() : null;
    const priceMatch = (summary || html).match(/(\d{2,3}\.\d{1,2})\s*USd\/Lbs/i);
    const priceUsdLbs = priceMatch ? parseFloat(priceMatch[1]) : null;
    const dayMatch = summary ? summary.match(/(up|down)\s+(\d+(?:\.\d+)?)%\s+from\s+the\s+previous\s+day/i) : null;
    const monthMatch = summary ? summary.match(/over\s+the\s+past\s+month[^%]{0,80}?(risen|fallen|up|down)\s+(\d+(?:\.\d+)?)%/i) : null;
    const yearMatch = summary ? summary.match(/is\s+(up|down)\s+(\d+(?:\.\d+)?)%\s+compared\s+to\s+the\s+same\s+time\s+last\s+year/i) : null;

    if (priceUsdLbs || summary) {
      return {
        source: 'TradingEconomics',
        url: 'https://tradingeconomics.com/commodity/cotton',
        price_usd_lbs: priceUsdLbs,
        daily_change_pct: dayMatch ? parseFloat(((dayMatch[1].toLowerCase() === 'down' ? -1 : 1) * parseFloat(dayMatch[2])).toFixed(2)) : null,
        monthly_change_pct: monthMatch ? parseFloat(((monthMatch[1].toLowerCase() === 'down' || monthMatch[1].toLowerCase() === 'fallen' ? -1 : 1) * parseFloat(monthMatch[2])).toFixed(2)) : null,
        yearly_change_pct: yearMatch ? parseFloat(((yearMatch[1].toLowerCase() === 'down' ? -1 : 1) * parseFloat(yearMatch[2])).toFixed(2)) : null,
        summary
      };
    }
  } catch (e) {
    console.error('[Scraper] TradingEconomics fetch error:', e.message);
  }
  return null;
}

// Scrape Stooq Cotton price
async function getStooqCottonPrice() {
  try {
    const json = await fetchJson('https://stooq.com/q/l/?s=ct.f&f=sd2t2ohlcvp&h&e=json');
    const price = json?.symbols?.[0]?.close;
    if (price && price > 50 && price < 200) {
      return parseFloat(parseFloat(price).toFixed(2));
    }
  } catch (e) {
    console.error('[Scraper] Error fetching Stooq for ct.f:', e.message);
  }
  return null;
}

// Fetch fallback exchange rates from open.er-api.com
async function getFallbackExchangeRates() {
  try {
    const json = await fetchJson('https://open.er-api.com/v6/latest/USD');
    if (json?.rates && json.rates.INR) {
      const usdInr = parseFloat(json.rates.INR.toFixed(2));
      let eurInr = 90.70;
      if (json.rates.EUR) {
        eurInr = parseFloat((json.rates.INR / json.rates.EUR).toFixed(2));
      }
      return { usdInr, eurInr, success: true };
    }
  } catch (e) {
    console.error('[Scraper] Error fetching fallback ER API:', e.message);
  }
  return null;
}

async function run() {
  console.log('[Scraper] Starting market prices update...');
  
  // 1. Fetch Exchange Rates
  let usdInr = await getYahooPrice('INR=X');
  let eurInr = await getYahooPrice('EURINR=X');
  let erSource = 'yahoo-finance-live';
  
  if (!usdInr || !eurInr) {
    console.log('[Scraper] Yahoo Finance rates failed, trying fallback er-api...');
    const fallbackRates = await getFallbackExchangeRates();
    if (fallbackRates && fallbackRates.success) {
      usdInr = usdInr || fallbackRates.usdInr;
      eurInr = eurInr || fallbackRates.eurInr;
      erSource = 'er-api-fallback';
    }
  }
  
  // Apply final baseline fallbacks if both failed
  usdInr = usdInr || 84.35;
  eurInr = eurInr || 90.70;
  console.log(`[Scraper] Exchange rates resolved: USD/INR=${usdInr}, EUR/INR=${eurInr} (Source: ${erSource})`);

  // 2. Fetch ICE Cotton price
  const now = new Date();
  const yearStr = now.getUTCFullYear().toString();
  const yy = yearStr.slice(-2); // e.g., '26'
  const decSymbol = `CTZ${yy}.NYB`;
  const currentMonth = now.getUTCMonth() + 1; // 1-12
  
  let iceCottonPrice = null;
  let iceSource = 'none';

  // Check continuous contract CT=F first (tracks active front-month benchmark like TradingEconomics)
  console.log('[Scraper] Fetching continuous contract CT=F...');
  iceCottonPrice = await getYahooPrice('CT=F');
  if (iceCottonPrice) {
    iceSource = 'yahoo-CT=F';
  }

  // Fallback to Dec contract if CT=F failed
  if (!iceCottonPrice) {
    console.log(`[Scraper] Trying Dec contract ${decSymbol} as fallback...`);
    iceCottonPrice = await getYahooPrice(decSymbol);
    if (iceCottonPrice) {
      iceSource = `yahoo-${decSymbol}`;
    }
  }

  // Try TradingEconomics before falling back to Stooq
  const teData = await getTradingEconomicsCotton();
  if (!iceCottonPrice && teData?.price_usd_lbs) {
    console.log('[Scraper] Using TradingEconomics Cotton price...');
    iceCottonPrice = teData.price_usd_lbs;
    iceSource = 'tradingeconomics-live';
  }

  // Try Stooq as final API fallback
  if (!iceCottonPrice) {
    console.log('[Scraper] Yahoo Cotton failed, trying Stooq...');
    iceCottonPrice = await getStooqCottonPrice();
    if (iceCottonPrice) {
      iceSource = 'stooq-live';
    }
  }

  // Final fallback to baseline
  if (!iceCottonPrice) {
    iceCottonPrice = 88.78;
    iceSource = 'baseline-fallback';
  }
  // 2. Fetch Brent Crude price
  let brentCrude = await getYahooPrice('BZ=F');
  if (!brentCrude) {
    console.log('[Scraper] Yahoo Brent crude failed, using baseline fallback...');
    brentCrude = 87.23;
  }
  console.log(`[Scraper] Brent Crude price resolved: $${brentCrude} / bbl`);

  const iceParityCandy = Math.round(iceCottonPrice * 7.84 * usdInr);
  const shankar6Spot = Math.max(54500, Math.floor(iceParityCandy * 1.036));
  const bunnySpot = Math.floor(shankar6Spot * 1.096);
  const mcu5Spot = Math.floor(shankar6Spot * 1.07);

  // 3. Write output JSON
  const data = {
    iceCottonCentsPerLb: iceCottonPrice,
    usdInr: usdInr,
    eurInr: eurInr,
    brentCrude: brentCrude,
    bunnyCandyInr: bunnySpot,
    shankar6CandyInr: shankar6Spot,
    tradingEconomics: teData,
    lastUpdated: now.toISOString(),
    source: iceSource,
    erSource: erSource,
    note: 'Auto-updated every 2 hours by GitHub Actions (Yahoo Finance + TradingEconomics + Open ER-API).'
  };

  const outputPath = path.join(__dirname, '..', 'public', 'market-prices.json');
  fs.writeFileSync(outputPath, JSON.stringify(data, null, 2), 'utf8');
  console.log(`[Scraper] Successfully wrote market-prices.json to ${outputPath}`);

  // Also write cotton_prices.json for live dashboard consumption & physical yarn metrics
  const cleanCotton30s = Number(((shankar6Spot / (355.62 * 0.80)) - 12.0).toFixed(2));
  const cleanCotton20s = Number((shankar6Spot / (355.62 * 0.91)).toFixed(2));
  const cleanCotton40s = Number(((shankar6Spot / (355.62 * 0.77)) - 14.0).toFixed(2));
  const bunnyClean30s = Number(((bunnySpot / (355.62 * 0.81)) - 12.0).toFixed(2));

  const cottonPricesOutput = {
    last_updated: now.toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short' }) + ' IST',
    iso_timestamp: now.toISOString(),
    primary_focus_variety: 'Bunny (NCS-145 / MECH-1)',
    usd_inr: usdInr,
    eur_inr: eurInr,
    brent_crude: brentCrude,
    ice_cotton_cents: iceCottonPrice,
    ice_parity_candy: iceParityCandy,
    bunny_spot: bunnySpot,
    shankar6_spot: shankar6Spot,
    mcu5_spot: mcu5Spot,
    msp_floor: 61500,
    trading_economics: teData,
    yarn_metrics: {
      "20s_carded": {
        name: "20s Carded Cotton Yarn",
        clean_cotton: cleanCotton20s,
        conversion: 42.0,
        total_cost: Number((cleanCotton20s + 42.0).toFixed(2)),
        market_price: Math.floor((shankar6Spot / 356) * 1.1 + 45)
      },
      "30s_combed": {
        name: "30s Combed Cotton Yarn",
        clean_cotton: cleanCotton30s,
        conversion: 62.0,
        total_cost: Number((cleanCotton30s + 62.0).toFixed(2)),
        market_price: Math.floor((shankar6Spot / 356) * 1.25 + 65)
      },
      "bunny_30s_combed": {
        name: "30s Combed (Bunny NCS-145 Feed)",
        clean_cotton: bunnyClean30s,
        conversion: 62.0,
        total_cost: Number((bunnyClean30s + 62.0).toFixed(2)),
        market_price: Math.floor((shankar6Spot / 356) * 1.25 + 69)
      },
      "40s_compact": {
        name: "40s Compact Cotton Yarn",
        clean_cotton: cleanCotton40s,
        conversion: 92.0,
        total_cost: Number((cleanCotton40s + 92.0).toFixed(2)),
        market_price: Math.floor((shankar6Spot / 356) * 1.3 + 95)
      }
    }
  };

  const dataDir = path.join(__dirname, '..', 'public', 'data');
  if (!fs.existsSync(dataDir)) {
    fs.mkdirSync(dataDir, { recursive: true });
  }
  fs.writeFileSync(path.join(dataDir, 'cotton_prices.json'), JSON.stringify(cottonPricesOutput, null, 2), 'utf8');
  fs.writeFileSync(path.join(__dirname, '..', 'public', 'cotton_prices.json'), JSON.stringify(cottonPricesOutput, null, 2), 'utf8');
  console.log('[Scraper] Successfully wrote cotton_prices.json to public/ and public/data/');
}

run().catch((err) => {
  console.error('[Scraper] Fatal error:', err);
  process.exit(1);
});

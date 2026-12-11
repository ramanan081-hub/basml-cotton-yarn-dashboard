// src/utils/cottonMathEngine.js
// Advanced Industrial Textile Math & Financial Indicators Engine
// Grounded in standard Indian & Global Spinning Mill Procurement Protocols

export const CONSTANTS = {
  CANDY_KG: 355.62,
  BALE_KG: 170.0,
  KG_TO_LBS: 2.20462,
  BALES_PER_CANDY: 355.62 / 170.0, // 2.09188
  DEFAULT_USD_INR: 94.66,
  DEFAULT_SHANKAR6_CANDY: 58300
};

// -----------------------------------------------------------------------------
// 1. Precise Commodity Unit Conversions
// -----------------------------------------------------------------------------
export function candyToBale(candyPrice) {
  if (!candyPrice) return 0;
  return Math.round(candyPrice / CONSTANTS.BALES_PER_CANDY);
}

export function candyToKg(candyPrice) {
  if (!candyPrice) return 0;
  return parseFloat((candyPrice / CONSTANTS.CANDY_KG).toFixed(2));
}

export function kgToCandy(kgPrice) {
  if (!kgPrice) return 0;
  return Math.round(kgPrice * CONSTANTS.CANDY_KG);
}

export function candyToCentsPerLb(candyPrice, usdInr = CONSTANTS.DEFAULT_USD_INR) {
  if (!candyPrice || !usdInr) return 0;
  const priceKgUsd = (candyPrice / CONSTANTS.CANDY_KG) / usdInr;
  const centsPerLb = (priceKgUsd / CONSTANTS.KG_TO_LBS) * 100;
  return parseFloat(centsPerLb.toFixed(2));
}

export function centsPerLbToCandy(cents, usdInr = CONSTANTS.DEFAULT_USD_INR) {
  if (!cents || !usdInr) return 0;
  const priceKgUsd = (cents / 100) * CONSTANTS.KG_TO_LBS;
  const priceKgInr = priceKgUsd * usdInr;
  return Math.round(priceKgInr * CONSTANTS.CANDY_KG);
}

export function formatUnit(value, unit = 'candy') {
  switch (unit) {
    case 'bale':
      return `₹${Math.round(value / CONSTANTS.BALES_PER_CANDY).toLocaleString('en-IN')}/Bale`;
    case 'kg':
      return `₹${(value / CONSTANTS.CANDY_KG).toFixed(2)}/Kg`;
    case 'cents':
      return `${candyToCentsPerLb(value)}¢/lb`;
    case 'candy':
    default:
      return `₹${Math.round(value).toLocaleString('en-IN')}/Candy`;
  }
}

// -----------------------------------------------------------------------------
// 2. Spinning Mill Conversion & Realization Margins
// -----------------------------------------------------------------------------
export function calculateSpinningEconomics({
  rawCandyPrice = 58300,
  yarnSellingPriceKg = 275,
  count = 30,
  yarnType = 'combed',
  powerLaborCost = 85,
  wasteRecoveryPriceKg = 52
}) {
  const cottonKgCost = rawCandyPrice / CONSTANTS.CANDY_KG; // e.g. ~₹163.9/kg

  // Waste percentage by category
  let wastePct = 14.5; // Standard 30s combed
  if (yarnType === 'carded') wastePct = 8.5;
  else if (yarnType === 'compact') wastePct = 16.0;
  else if (count >= 60) wastePct = 18.5;

  // Cotton required to spin 1 kg yarn
  const cottonRequiredKg = 1 / (1 - wastePct / 100); // e.g. ~1.17 kg cotton for 1 kg yarn
  const grossCottonCost = cottonRequiredKg * cottonKgCost;

  // Waste (Comber Noil / Droppings) recovered and sold
  const wasteProducedKg = cottonRequiredKg - 1.0;
  const wasteCredit = wasteProducedKg * wasteRecoveryPriceKg;

  // Net raw material cost
  const netRawMaterialCost = grossCottonCost - wasteCredit;

  // Total production cost
  const totalProductionCost = netRawMaterialCost + powerLaborCost;

  // Margins
  const grossMarginKg = yarnSellingPriceKg - netRawMaterialCost;
  const netMarginKg = yarnSellingPriceKg - totalProductionCost;
  const marginPercent = parseFloat(((netMarginKg / yarnSellingPriceKg) * 100).toFixed(1));

  // Spindle output per 8-hour shift for 30s count ~ 95 grams
  const gramsPerSpindleShift = Math.max(45, Math.min(220, Math.round(2850 / count)));
  const kgPerSpindleDay = (gramsPerSpindleShift * 3) / 1000;
  const netMarginPerSpindleDay = parseFloat((netMarginKg * kgPerSpindleDay).toFixed(1));

  return {
    rawCandyPrice,
    cottonKgCost: parseFloat(cottonKgCost.toFixed(2)),
    wastePct,
    cottonRequiredKg: parseFloat(cottonRequiredKg.toFixed(3)),
    grossCottonCost: parseFloat(grossCottonCost.toFixed(2)),
    wasteCredit: parseFloat(wasteCredit.toFixed(2)),
    netRawMaterialCost: parseFloat(netRawMaterialCost.toFixed(2)),
    conversionCost: powerLaborCost,
    totalProductionCost: parseFloat(totalProductionCost.toFixed(2)),
    yarnSellingPriceKg,
    grossMarginKg: parseFloat(grossMarginKg.toFixed(2)),
    netMarginKg: parseFloat(netMarginKg.toFixed(2)),
    marginPercent,
    gramsPerSpindleShift,
    netMarginPerSpindleDay
  };
}

// -----------------------------------------------------------------------------
// 3. Financial Indicators Engine (DMA, Bollinger Bands, Volatility)
// -----------------------------------------------------------------------------
export function calculateSMA(dataList, period = 20, key = 'price') {
  if (!dataList || dataList.length === 0) return [];
  const result = [];
  for (let i = 0; i < dataList.length; i++) {
    if (i < period - 1) {
      result.push(null);
    } else {
      let sum = 0;
      for (let j = i - period + 1; j <= i; j++) {
        sum += dataList[j][key];
      }
      result.push(Math.round(sum / period));
    }
  }
  return result;
}

export function calculateBollingerBands(dataList, period = 20, multiplier = 2, key = 'price') {
  if (!dataList || dataList.length === 0) return [];
  const smas = calculateSMA(dataList, period, key);

  return dataList.map((item, i) => {
    const sma = smas[i];
    if (sma === null) {
      return {
        ...item,
        dma20: null,
        upperBand: null,
        lowerBand: null,
        bandwidth: null
      };
    }

    let varianceSum = 0;
    for (let j = i - period + 1; j <= i; j++) {
      varianceSum += Math.pow(dataList[j][key] - sma, 2);
    }
    const stdDev = Math.sqrt(varianceSum / period);
    const upper = Math.round(sma + multiplier * stdDev);
    const lower = Math.round(sma - multiplier * stdDev);
    const bandwidth = parseFloat((((upper - lower) / sma) * 100).toFixed(2));

    return {
      ...item,
      dma20: sma,
      upperBand: upper,
      lowerBand: lower,
      bandwidth
    };
  });
}

// -----------------------------------------------------------------------------
// 4. Autonomous AI Tactical Signal & Hedging Recommendation Engine
// -----------------------------------------------------------------------------
export function generateVarietySignal({
  varietyName = 'Shankar-6',
  currentPrice = 58300,
  dma20 = 58100,
  dma50 = 59200,
  upperBand = 60500,
  lowerBand = 56800,
  importParityCandy = 61200
}) {
  const discountVsImport = importParityCandy - currentPrice;
  const isBelow20DMA = currentPrice < dma20;
  const isNearLowerBand = currentPrice <= lowerBand * 1.02;
  const isNearUpperBand = currentPrice >= upperBand * 0.98;

  let signal = 'HOLD';
  let badgeColor = 'amber';
  let directive = 'Maintain normal 25-day buffer stock; purchase strictly against immediate spinning lot contracts.';
  let actionTitle = 'Tactical Neutral / Hold';

  if (isNearLowerBand || (discountVsImport > 2500 && currentPrice < dma50)) {
    signal = 'STRONG BUY';
    badgeColor = 'emerald';
    actionTitle = 'Value Procurement Opportunity';
    directive = `Spot price is at an exceptional discount to import parity (₹${discountVsImport.toLocaleString('en-IN')} below US/Brazil landed cost) and testing lower volatility support. Recommend booking 45-60 days physical inventory.`;
  } else if (isNearUpperBand || currentPrice > dma20 * 1.05) {
    signal = 'HEDGE / DEFENSIVE';
    badgeColor = 'rose';
    actionTitle = 'Elevated Risk / Hedging Trigger';
    directive = `Spot levels are overextended above 20-DMA with resistance near upper volatility band. Recommend hedging remaining 40% open inventory with MCX Cotton futures and booking forward yarn sales.`;
  }

  return {
    varietyName,
    currentPrice,
    signal,
    badgeColor,
    actionTitle,
    directive,
    discountVsImport,
    isBelow20DMA
  };
}

export default {
  CONSTANTS,
  candyToBale,
  candyToKg,
  kgToCandy,
  candyToCentsPerLb,
  centsPerLbToCandy,
  formatUnit,
  calculateSpinningEconomics,
  calculateSMA,
  calculateBollingerBands,
  generateVarietySignal
};

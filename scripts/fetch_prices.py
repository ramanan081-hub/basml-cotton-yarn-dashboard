# scripts/fetch_prices.py
# BASML Automated Cotton & Yarn Market Price Fetcher
# Pulls live data from Yahoo Finance (CT=F, INR=X, BZ=F), Open ER-API, and TradingEconomics.com

import json
import os
import re
import html as html_lib
from datetime import datetime, timezone
import urllib.request

HEADERS = {
    "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36",
    "Accept-Language": "en-US,en;q=0.9",
}


def fetch_text(url, timeout=8):
    try:
        req = urllib.request.Request(url, headers=HEADERS)
        with urllib.request.urlopen(req, timeout=timeout) as response:
            return response.read().decode("utf-8", errors="ignore")
    except Exception:
        return None


def fetch_json(url, timeout=8):
    raw = fetch_text(url, timeout=timeout)
    if not raw:
        return None
    try:
        return json.loads(raw)
    except Exception:
        return None


def get_yahoo_price(symbol):
    data = fetch_json(f"https://query1.finance.yahoo.com/v8/finance/chart/{symbol}")
    try:
        price = data["chart"]["result"][0]["meta"]["regularMarketPrice"]
        if price and 10 < float(price) < 400:
            return round(float(price), 2)
    except Exception:
        pass
    return None


def fetch_trading_economics_cotton():
    """
    Collects live cotton CFD price, % changes, and macro commentary from:
    https://tradingeconomics.com/commodity/cotton
    """
    page_html = fetch_text("https://tradingeconomics.com/commodity/cotton", timeout=10)
    if not page_html:
        return None

    result = {
        "source": "TradingEconomics",
        "url": "https://tradingeconomics.com/commodity/cotton",
        "price_usd_lbs": None,
        "daily_change_pct": None,
        "monthly_change_pct": None,
        "yearly_change_pct": None,
        "summary": None,
    }

    meta_match = re.search(
        r'<meta[^>]+name=["\']description["\'][^>]+content=["\'](.*?)["\']',
        page_html,
        re.I | re.S,
    )
    desc_text = ""
    if meta_match:
        desc_text = html_lib.unescape(meta_match.group(1)).strip()
        # Clean trailing meta attributes if unclosed
        desc_text = desc_text.split("Cotton - values, historical data")[0].strip().rstrip('"')
        result["summary"] = desc_text

    # Parse values from description, e.g.:
    # "Cotton fell to 88.78 USd/Lbs on December 11, 2026, down 2.75% from the previous day. Over the past month, Cotton's price has risen 7.60%, and is up 39.09% compared to the same time last year..."
    price_m = re.search(r"(\d{2,3}\.\d{1,2})\s*USd/Lbs", desc_text or page_html, re.I)
    if price_m:
        val = float(price_m.group(1))
        if 40 < val < 220:
            result["price_usd_lbs"] = round(val, 2)

    day_m = re.search(r"(up|down)\s+(\d+(?:\.\d+)?)%\s+from\s+the\s+previous\s+day", desc_text, re.I)
    if day_m:
        sign = -1 if day_m.group(1).lower() == "down" else 1
        result["daily_change_pct"] = round(sign * float(day_m.group(2)), 2)

    month_m = re.search(
        r"(?:over\s+the\s+past\s+month[^%]{0,80}?)(risen|fallen|up|down)\s+(\d+(?:\.\d+)?)%",
        desc_text,
        re.I,
    )
    if month_m:
        direction = month_m.group(1).lower()
        num = float(month_m.group(2))
        sign = -1 if direction in ("down", "fallen") else 1
        result["monthly_change_pct"] = round(sign * num, 2)

    year_m = re.search(r"is\s+(up|down)\s+(\d+(?:\.\d+)?)%\s+compared\s+to\s+the\s+same\s+time\s+last\s+year", desc_text, re.I)
    if year_m:
        sign = -1 if year_m.group(1).lower() == "down" else 1
        result["yearly_change_pct"] = round(sign * float(year_m.group(2)), 2)

    return result if result["price_usd_lbs"] or result["summary"] else None


def fetch_live_market_data():
    now_local = datetime.now()
    now_utc = datetime.now(timezone.utc)
    timestamp = now_local.strftime("%d %b %Y, %I:%M %p IST")
    iso_time = now_utc.strftime("%Y-%m-%dT%H:%M:%SZ")

    # 1. Fetch live USD/INR & EUR/INR exchange rates
    usd_inr = get_yahoo_price("INR=X")
    eur_inr = get_yahoo_price("EURINR=X")
    er_source = "yahoo-finance-live"

    rates_data = fetch_json("https://open.er-api.com/v6/latest/USD")
    if rates_data and "rates" in rates_data:
        er_inr = float(rates_data["rates"].get("INR", 0))
        er_eur = float(rates_data["rates"].get("EUR", 0))
        if not usd_inr and er_inr > 50:
            usd_inr = round(er_inr, 2)
            er_source = "open.er-api-live"
        if not eur_inr and er_inr > 50 and er_eur > 0:
            eur_inr = round(er_inr / er_eur, 2)

    if not usd_inr or usd_inr < 50:
        usd_inr = 92.84
        er_source = "baseline-fallback"
    if not eur_inr or eur_inr < 50:
        eur_inr = 104.50

    # 2. Fetch live ICE Cotton Futures (Yahoo Finance) + TradingEconomics Cotton
    te_data = fetch_trading_economics_cotton()
    ice_cents = get_yahoo_price("CT=F")
    ice_source = "yahoo-CT=F"

    if not ice_cents:
        yy = str(now_utc.year)[-2:]
        ice_cents = get_yahoo_price(f"CTZ{yy}.NYB")
        if ice_cents:
            ice_source = f"yahoo-CTZ{yy}.NYB"

    if not ice_cents and te_data and te_data.get("price_usd_lbs"):
        ice_cents = te_data["price_usd_lbs"]
        ice_source = "tradingeconomics-live"

    if not ice_cents:
        ice_cents = 88.75
        ice_source = "baseline-fallback"

    # 3. Fetch Brent Crude
    brent_crude = get_yahoo_price("BZ=F") or 87.42

    # 4. Indian Spot Parity Calculations (aligned with useCottonData.js)
    # Parity Formula: ICE (c/lb) * 7.84 * USD_INR
    ice_parity_candy = round(ice_cents * 7.84 * usd_inr)

    # Shankar-6 domestic spot parity (with MSP floor support)
    shankar6_spot = round(max(54500, ice_parity_candy * 1.036))
    # Bunny (NCS-145 / MECH-1) — Priority Mill Variety (Telangana / Maharashtra / MP)
    bunny_spot = round(shankar6_spot * 1.096)
    mcu5_spot = round(shankar6_spot * 1.07)
    dch32_spot = round(shankar6_spot * 1.35)
    kohinoor_spot = round(shankar6_spot * 1.02)
    j34_spot = round(shankar6_spot * 0.96)

    # 5. Calculate Yarn Physical Manufacturing Costs (SITRA & SIMA Norms)
    # Primary calculation on Shankar-6 benchmark + Dedicated Bunny (NCS-145) 30s/40s costing
    clean_cotton_20s = round(shankar6_spot / (355.62 * 0.91), 2)
    clean_cotton_30s = round((shankar6_spot / (355.62 * 0.80)) - 12.0, 2)
    clean_cotton_40s = round((shankar6_spot / (355.62 * 0.77)) - 14.0, 2)
    clean_cotton_60s = round((mcu5_spot / (355.62 * 0.76)) - 15.0, 2)

    bunny_clean_30s = round((bunny_spot / (355.62 * 0.81)) - 12.0, 2)  # Bunny lower noil waste
    bunny_clean_40s = round((bunny_spot / (355.62 * 0.78)) - 14.0, 2)

    yarn_30s_market = round((shankar6_spot / 356) * 1.25 + 65)
    yarn_20s_market = round((shankar6_spot / 356) * 1.10 + 45)
    yarn_40s_market = round((shankar6_spot / 356) * 1.30 + 95)
    yarn_60s_market = round((shankar6_spot / 356) * 1.60 + 160)

    yarn_costs = {
        "20s_carded": {
            "name": "20s Carded Cotton Yarn",
            "clean_cotton": clean_cotton_20s,
            "conversion": 42.0,
            "total_cost": round(clean_cotton_20s + 42.0, 2),
            "market_price": yarn_20s_market,
            "net_margin": round(yarn_20s_market - (clean_cotton_20s + 42.0), 2),
        },
        "30s_combed": {
            "name": "30s Combed Cotton Yarn",
            "clean_cotton": clean_cotton_30s,
            "conversion": 62.0,
            "total_cost": round(clean_cotton_30s + 62.0, 2),
            "market_price": yarn_30s_market,
            "net_margin": round(yarn_30s_market - (clean_cotton_30s + 62.0), 2),
        },
        "bunny_30s_combed": {
            "name": "30s Combed (Bunny NCS-145 Feed)",
            "clean_cotton": bunny_clean_30s,
            "conversion": 62.0,
            "total_cost": round(bunny_clean_30s + 62.0, 2),
            "market_price": yarn_30s_market + 4,
            "net_margin": round((yarn_30s_market + 4) - (bunny_clean_30s + 62.0), 2),
        },
        "40s_compact": {
            "name": "40s Compact Cotton Yarn",
            "clean_cotton": clean_cotton_40s,
            "conversion": 92.0,
            "total_cost": round(clean_cotton_40s + 92.0, 2),
            "market_price": yarn_40s_market,
            "net_margin": round(yarn_40s_market - (clean_cotton_40s + 92.0), 2),
        },
        "bunny_40s_compact": {
            "name": "40s Compact (Bunny NCS-145 Feed)",
            "clean_cotton": bunny_clean_40s,
            "conversion": 92.0,
            "total_cost": round(bunny_clean_40s + 92.0, 2),
            "market_price": yarn_40s_market + 5,
            "net_margin": round((yarn_40s_market + 5) - (bunny_clean_40s + 92.0), 2),
        },
        "60s_combed": {
            "name": "60s Combed Cotton Yarn",
            "clean_cotton": clean_cotton_60s,
            "conversion": 120.0,
            "total_cost": round(clean_cotton_60s + 120.0, 2),
            "market_price": yarn_60s_market,
            "net_margin": round(yarn_60s_market - (clean_cotton_60s + 120.0), 2),
        },
    }

    output = {
        "last_updated": timestamp,
        "iso_timestamp": iso_time,
        "primary_focus_variety": "Bunny (NCS-145 / MECH-1)",
        "usd_inr": usd_inr,
        "eur_inr": eur_inr,
        "brent_crude": brent_crude,
        "ice_cotton_cents": ice_cents,
        "ice_parity_candy": ice_parity_candy,
        "bunny_spot": bunny_spot,
        "shankar6_spot": shankar6_spot,
        "mcu5_spot": mcu5_spot,
        "dch32_spot": dch32_spot,
        "kohinoor_spot": kohinoor_spot,
        "j34_spot": j34_spot,
        "msp_floor": 61500,
        "trading_economics": te_data,
        "yarn_metrics": yarn_costs,
        "source": f"{ice_source} + TradingEconomics + OpenER + SITRA Costing",
    }

    market_prices_data = {
        "iceCottonCentsPerLb": ice_cents,
        "usdInr": usd_inr,
        "eurInr": eur_inr,
        "brentCrude": brent_crude,
        "bunnyCandyInr": bunny_spot,
        "shankar6CandyInr": shankar6_spot,
        "tradingEconomics": te_data,
        "lastUpdated": iso_time,
        "source": ice_source,
        "erSource": er_source,
        "note": "Auto-updated every 2 hours by GitHub Actions (Yahoo Finance + TradingEconomics + Open ER-API).",
    }

    base_dir = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    public_dir = os.path.join(base_dir, "public")
    data_dir = os.path.join(public_dir, "data")
    os.makedirs(data_dir, exist_ok=True)

    with open(os.path.join(data_dir, "cotton_prices.json"), "w", encoding="utf-8") as f:
        json.dump(output, f, indent=2)

    with open(os.path.join(public_dir, "cotton_prices.json"), "w", encoding="utf-8") as f:
        json.dump(output, f, indent=2)

    with open(os.path.join(public_dir, "market-prices.json"), "w", encoding="utf-8") as f:
        json.dump(market_prices_data, f, indent=2)

    # 4. Append/update real daily historical time-series ledger (public/data/history.json)
    history_path = os.path.join(data_dir, "history.json")
    today_key = now_local.strftime("%Y-%m-%d")
    history_entries = []
    if os.path.exists(history_path):
        try:
            with open(history_path, "r", encoding="utf-8") as hf:
                loaded = json.load(hf)
                if isinstance(loaded, list):
                    history_entries = loaded
        except Exception:
            history_entries = []

    today_record = {
        "date": today_key,
        "updated_ist": timestamp,
        "ice_cents": ice_cents,
        "te_usd_lbs": te_data.get("price_usd_lbs") if te_data else ice_cents,
        "usd_inr": usd_inr,
        "brent_crude": brent_crude,
        "bunny_spot": bunny_spot,
        "shankar6_spot": shankar6_spot,
        "mcu5_spot": mcu5_spot,
        "yarn_30s_combed_cost": yarn_costs["30s_combed"]["total_cost"],
        "yarn_30s_combed_market": yarn_costs["30s_combed"]["market_price"],
    }
    history_entries = [e for e in history_entries if e.get("date") != today_key]
    history_entries.append(today_record)
    history_entries = sorted(history_entries, key=lambda x: x.get("date", ""))[-365:]
    with open(history_path, "w", encoding="utf-8") as hf:
        json.dump(history_entries, hf, indent=2)

    print(f"SUCCESS: Updated market files & history.json ({len(history_entries)} days) at {timestamp}")
    print(f"USD/INR: {usd_inr} ({er_source}) | ICE: {ice_cents} c/lb ({ice_source}) | Brent: ${brent_crude}")
    if te_data:
        print(f"TradingEconomics: {te_data.get('price_usd_lbs')} USd/Lbs | Day: {te_data.get('daily_change_pct')}% | Month: {te_data.get('monthly_change_pct')}% | YoY: {te_data.get('yearly_change_pct')}%")
    print(f"Bunny (NCS-145): Rs {bunny_spot}/Cd | Shankar-6: Rs {shankar6_spot}/Cd")


if __name__ == "__main__":
    fetch_live_market_data()

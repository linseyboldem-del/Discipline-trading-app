"""
MT5 -> Discipline bridge (v3).

  * Streams live bid/ask every TICK_SECONDS for your core pairs PLUS whatever instrument you
    open in the Terminal (the backend tells the bridge what to stream, so every symbol on your
    broker is available without editing this file).
  * Pushes candles for your scanner pairs and for any chart you have open.
  * Sends the full instrument catalog (forex, indices, metals, energies, crypto, stocks) so the
    Terminal can list and search everything your broker offers.
  * Sends contract specs (tick size/value, lot step) so lot sizing and P&L match your broker.

Candle timestamps are sent exactly as MT5 reports them (broker server time).
Opening an instrument in the Terminal adds it to MT5's Market Watch (that is how MT5 streams it).
"""

import os
import time
from datetime import datetime, timezone

import requests
from dotenv import load_dotenv

try:
    import MetaTrader5 as mt5
except ImportError:  # lets the file be imported for tests without MT5
    mt5 = None

load_dotenv()

BACKEND_URL = os.getenv("BACKEND_URL", "http://localhost:8787").rstrip("/")
SCANNER_INGEST_KEY = os.getenv("SCANNER_INGEST_KEY")

# Core pairs: always streamed + scanned. Must match your broker's symbol names.
PAIRS = ["GOLD", "EURUSD", "GBPUSD", "USDJPY", "US30Cash", "Nasdaq", "BTCUSD", "GER40Cash"]
TIMEFRAMES = ["D1", "H4", "H1", "M15", "M5"]

TICK_SECONDS = 2
CANDLE_SECONDS = 15
SPEC_SECONDS = 300
CATALOG_SECONDS = 600
BACKFILL_CANDLES = 600   # first pass per symbol/timeframe
LIVE_CANDLES = 3         # every later pass
MAX_STREAM = 40


def tf_map():
    return {
        "D1": mt5.TIMEFRAME_D1, "H4": mt5.TIMEFRAME_H4, "H1": mt5.TIMEFRAME_H1,
        "M15": mt5.TIMEFRAME_M15, "M5": mt5.TIMEFRAME_M5,
    }


def rates_to_candles(rates):
    return [
        {
            "time": datetime.fromtimestamp(int(r["time"]), tz=timezone.utc).isoformat(),
            "open": float(r["open"]), "high": float(r["high"]),
            "low": float(r["low"]), "close": float(r["close"]),
            "volume": float(r["tick_volume"]),
        }
        for r in rates
    ]


def collect_ticks(m, pairs):
    out = []
    for pair in pairs:
        t = m.symbol_info_tick(pair)
        if t is None or not t.bid or not t.ask:
            continue
        out.append({"pair": pair, "bid": float(t.bid), "ask": float(t.ask), "time": int(t.time)})
    return out


def collect_specs(m, pairs):
    out = []
    for pair in pairs:
        info = m.symbol_info(pair)
        if info is None:
            continue
        tick_value = getattr(info, "trade_tick_value", 0) or 0
        tick_size = getattr(info, "trade_tick_size", 0) or 0
        if tick_value <= 0 or tick_size <= 0:
            continue
        out.append({
            "pair": pair, "tick_size": float(tick_size), "tick_value": float(tick_value),
            "digits": int(info.digits), "volume_min": float(info.volume_min),
            "volume_step": float(info.volume_step), "volume_max": float(info.volume_max),
        })
    return out


def collect_catalog(m):
    syms = m.symbols_get() or []
    out = []
    for s in syms:
        # trade_mode 0 = disabled on the server; skip those
        if getattr(s, "trade_mode", 4) == 0:
            continue
        out.append({"symbol": s.name, "path": getattr(s, "path", "") or "",
                    "description": getattr(s, "description", "") or "", "digits": int(getattr(s, "digits", 2))})
    return out


def collect_candles(m, wanted, count_for):
    """wanted: iterable of (pair, timeframe). count_for(pair, tf) -> how many candles."""
    tfs = tf_map()
    batch = []
    for pair, label in wanted:
        if label not in tfs:
            continue
        rates = m.copy_rates_from_pos(pair, tfs[label], 0, count_for(pair, label))
        if rates is None or len(rates) == 0:
            continue
        batch.append({"pair": pair, "timeframe": label, "candles": rates_to_candles(rates)})
    return batch


def chunk_batch(batch, max_candles=400):
    """Split a batch so no single request is large."""
    out, cur, n = [], [], 0
    for item in batch:
        candles = item["candles"]
        for i in range(0, len(candles), max_candles):
            part = candles[i:i + max_candles]
            if n + len(part) > max_candles and cur:
                out.append(cur)
                cur, n = [], 0
            cur.append({"pair": item["pair"], "timeframe": item["timeframe"], "candles": part})
            n += len(part)
    if cur:
        out.append(cur)
    return out


def post(session, path, payload, timeout=20):
    r = session.post(f"{BACKEND_URL}{path}", json=payload, timeout=timeout)
    r.raise_for_status()
    return r.json()


def push_catalog(session, m):
    cat = collect_catalog(m)
    for i in range(0, len(cat), 250):
        post(session, "/api/terminal/ingest/catalog", {"symbols": cat[i:i + 250], "reset": i == 0}, timeout=30)
    return len(cat)


def main():
    if not SCANNER_INGEST_KEY:
        raise SystemExit("SCANNER_INGEST_KEY is not set. Add it to python-bridge/.env")
    if mt5 is None:
        raise SystemExit("MetaTrader5 package missing. Run: pip install MetaTrader5")

    session = requests.Session()
    session.headers.update({"X-Scanner-Key": SCANNER_INGEST_KEY})

    print(f"Discipline bridge v3 -> {BACKEND_URL}")
    print(f"Core pairs: {', '.join(PAIRS)} | ticks every {TICK_SECONDS}s")

    connected = False
    selected = set()
    backfilled = set()
    want = {"symbols": [], "candles": [], "needSpecs": [], "needCatalog": True}
    last_spec = last_candle = last_catalog = 0.0
    printed_ok = False

    while True:
        loop_start = time.time()
        try:
            if not connected:
                if not mt5.initialize():
                    print("MT5 initialize() failed:", mt5.last_error(), "- is MetaTrader 5 open? Retrying in 10s")
                    time.sleep(10)
                    continue
                selected.clear()
                connected = True
                print("Connected to MT5.")

            core = list(dict.fromkeys(PAIRS + want.get("scanPairs", [])))
            symbols = list(dict.fromkeys(core + [s for s in want.get("symbols", [])]))[:MAX_STREAM]
            fresh = [s for s in symbols if s not in selected]
            for s in fresh:
                if mt5.symbol_select(s, True):
                    selected.add(s)
                else:
                    print(f"  ! cannot select {s}: {mt5.last_error()} (check the symbol name in MT5 Market Watch)")
                    selected.add(s)  # do not retry every loop

            payload = {"quotes": collect_ticks(mt5, symbols), "bridge": "v3"}
            need = set(want.get("needSpecs", [])) | set(fresh)
            if loop_start - last_spec >= SPEC_SECONDS or need:
                targets = symbols if loop_start - last_spec >= SPEC_SECONDS else [s for s in symbols if s in need]
                payload["specs"] = collect_specs(mt5, targets)
                if loop_start - last_spec >= SPEC_SECONDS:
                    last_spec = loop_start
            if payload["quotes"]:
                want = post(session, "/api/terminal/ingest/ticks", payload, timeout=10).get("want", want)
                if not printed_ok:
                    print(f"Streaming {len(payload['quotes'])} symbols to the Terminal.")
                    printed_ok = True
            else:
                print("No ticks received (MT5 not logged in, or market closed).")
                if mt5.terminal_info() is None:
                    connected = False

            if want.get("needCatalog") or loop_start - last_catalog >= CATALOG_SECONDS:
                n = push_catalog(session, mt5)
                last_catalog = loop_start
                print(f"Instrument catalog sent: {n} symbols.")

            if loop_start - last_candle >= CANDLE_SECONDS:
                wanted = {(p, tf) for p in core for tf in TIMEFRAMES}
                wanted |= {(c["pair"], c["timeframe"]) for c in want.get("candles", [])}
                batch = collect_candles(mt5, sorted(wanted), lambda p, tf: LIVE_CANDLES if (p, tf) in backfilled else BACKFILL_CANDLES)
                total = 0
                for part in chunk_batch(batch):
                    total += post(session, "/api/terminal/ingest/candles", {"batch": part}, timeout=60).get("ingested", 0)
                for item in batch:
                    backfilled.add((item["pair"], item["timeframe"]))
                if total > 50:
                    print(f"[{datetime.now():%H:%M:%S}] candles pushed: {total}")
                last_candle = loop_start

        except requests.RequestException as e:
            print(f"[{datetime.now():%H:%M:%S}] push failed: {e}")
        except Exception as e:  # keep the bridge alive no matter what
            print(f"[{datetime.now():%H:%M:%S}] error: {e}")
            connected = False

        time.sleep(max(0.2, TICK_SECONDS - (time.time() - loop_start)))


if __name__ == "__main__":
    main()

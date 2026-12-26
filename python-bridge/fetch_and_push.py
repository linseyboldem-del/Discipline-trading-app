"""
MT5 -> Discipline bridge (v2: live ticks for the Terminal + candles for charts/scanner).

What it pushes
  * every TICK_SECONDS : live bid/ask for each pair  -> /api/terminal/ingest/ticks
  * every CANDLE_SECONDS: newest candles (all timeframes) -> /api/terminal/ingest/candles
  * on start + every 5 min: contract specs (tick size/value, lot step) so lot sizing and P&L
    match your broker.
It keeps ONE MT5 connection open (no more connect/disconnect every cycle).

Note: candle timestamps are sent exactly as MT5 reports them (broker server time),
the same as before, so the scanner's stored history stays consistent.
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

# Must match your broker's symbol names and the pairs in Settings -> Scanner.
PAIRS = ["GOLD", "EURUSD", "GBPUSD", "US30Cash", "Nasdaq", "BTCUSD", "GER40Cash"]
TIMEFRAMES = ["D1", "H4", "H1", "M15", "M5"]

TICK_SECONDS = 2
CANDLE_SECONDS = 15
SPEC_SECONDS = 300
BACKFILL_CANDLES = 300   # first pass
LIVE_CANDLES = 3         # every later pass (just the forming + latest closed candles)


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
        out.append({
            "pair": pair,
            "tick_size": float(info.trade_tick_size),
            "tick_value": float(tick_value),
            "digits": int(info.digits),
            "volume_min": float(info.volume_min),
            "volume_step": float(info.volume_step),
            "volume_max": float(info.volume_max),
        })
    return out


def collect_candles(m, pairs, timeframes, count):
    tfs = tf_map()
    batch = []
    for pair in pairs:
        for label in timeframes:
            rates = m.copy_rates_from_pos(pair, tfs[label], 0, count)
            if rates is None or len(rates) == 0:
                continue
            batch.append({"pair": pair, "timeframe": label, "candles": rates_to_candles(rates)})
    return batch


def chunk_batch(batch, max_candles=400):
    """Split a batch so no single request is large (the backend's JSON limit is ~100 KB)."""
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


def main():
    if not SCANNER_INGEST_KEY:
        raise SystemExit("SCANNER_INGEST_KEY is not set. Add it to python-bridge/.env")
    if mt5 is None:
        raise SystemExit("MetaTrader5 package missing. Run: pip install MetaTrader5")

    session = requests.Session()
    session.headers.update({"X-Scanner-Key": SCANNER_INGEST_KEY})

    print(f"Discipline bridge v2 -> {BACKEND_URL}")
    print(f"Pairs: {', '.join(PAIRS)} | ticks every {TICK_SECONDS}s | candles every {CANDLE_SECONDS}s")

    connected = False
    backfilled = False
    last_spec = last_candle = 0.0

    while True:
        loop_start = time.time()
        try:
            if not connected:
                if not mt5.initialize():
                    print("MT5 initialize() failed:", mt5.last_error(), "- retrying in 10s")
                    time.sleep(10)
                    continue
                for p in PAIRS:
                    if not mt5.symbol_select(p, True):
                        print(f"  ! cannot select {p}: {mt5.last_error()} (check the symbol name in MT5 Market Watch)")
                connected = True
                print("Connected to MT5.")

            payload = {"quotes": collect_ticks(mt5, PAIRS)}
            if loop_start - last_spec >= SPEC_SECONDS:
                payload["specs"] = collect_specs(mt5, PAIRS)
                last_spec = loop_start
            if payload["quotes"]:
                post(session, "/api/terminal/ingest/ticks", payload, timeout=10)
            else:
                print("No ticks (market closed or MT5 disconnected from broker).")
                if mt5.terminal_info() is None:
                    connected = False

            if loop_start - last_candle >= CANDLE_SECONDS:
                count = LIVE_CANDLES if backfilled else BACKFILL_CANDLES
                batch = collect_candles(mt5, PAIRS, TIMEFRAMES, count)
                if batch:
                    total = 0
                    for part in chunk_batch(batch):
                        res = post(session, "/api/terminal/ingest/candles", {"batch": part}, timeout=60)
                        total += res.get("ingested", 0)
                    if not backfilled:
                        print(f"Backfill done: {total} candles.")
                        backfilled = True
                last_candle = loop_start

        except requests.RequestException as e:
            print(f"[{datetime.now():%H:%M:%S}] push failed: {e}")
        except Exception as e:  # keep the bridge alive no matter what
            print(f"[{datetime.now():%H:%M:%S}] error: {e}")
            connected = False

        time.sleep(max(0.2, TICK_SECONDS - (time.time() - loop_start)))


if __name__ == "__main__":
    main()

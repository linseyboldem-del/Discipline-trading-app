"""
MT5 -> Discipline bridge (v4).

  * v4 adds ORDER EXECUTION: when you arm an MT5 account in the app, accepted orders are sent to
    your terminal here. Live (real-money) accounts are refused unless you ALSO set ALLOW_LIVE=1
    in python-bridge/.env. Demo accounts need nothing extra.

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
import re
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
# After a restart the database already holds the history, so the first pass only fills the gap.
# Set FULL_BACKFILL=1 in .env once to upload deep history (a new pair, or an empty database).
FULL_BACKFILL = os.getenv("FULL_BACKFILL", "0") == "1"
BACKFILL_CANDLES = 3000 if FULL_BACKFILL else 600
BACKFILL_M15 = int(os.getenv("BACKFILL_M15", "15000" if FULL_BACKFILL else "1500"))  # full run: ~5 months of M15 for the Backtest
CHUNKS_PER_LOOP = 3      # candle uploads per loop, so live prices keep flowing during an upload
LIVE_CANDLES = 3         # every later pass
MAX_STREAM = 60
SELECT_RETRY_SECONDS = 30
MAGIC = 770077
MT5_PATH = os.getenv("MT5_PATH", "").strip().strip('"')               # full path to the terminal64.exe of the broker you want (e.g. XM)
MT5_SERVER_CONTAINS = [x.strip() for x in os.getenv("MT5_SERVER_CONTAINS", "").lower().split(",") if x.strip()]  # blank = any broker. Otherwise only servers containing one of these words (e.g. "xm,hfm,exness")
MT5_LOGIN = [x.strip() for x in os.getenv("MT5_LOGIN", "").split(",") if x.strip()]  # optional: only these account numbers (comma separated); blank = any
ALLOW_LIVE = os.getenv("ALLOW_LIVE", "") == "1"   # second lock for real-money accounts
# Local safety limits: they live on YOUR computer, so even a stolen key or a hacked server cannot make the bridge exceed them.
MAX_LOTS = float(os.getenv("MAX_LOTS", "2.0") or 2.0)                    # refuse any single order bigger than this (raise it in .env when your account grows)
MAX_OPENS_PER_HOUR = int(os.getenv("MAX_OPENS_PER_HOUR", "30") or 30)    # refuse to open more than this many positions per hour
_open_times = []
RETCODE_OK = 10009
RETCODE_PLACED = 10008  # some brokers answer a resting order with 'placed' instead of 'done'


# ---- Broker symbol names ---------------------------------------------------------------------------------------
# The app keeps ONE set of names (XM style: GOLD, US30Cash, Nasdaq, GER40Cash ...). Every broker spells them differently
# (XAUUSD, US30, NAS100, EURUSD.m, EURUSDm ...). resolve() finds the broker's own name so any MT5 broker works; the data is
# still stored and shown under the app's name.
ALIASES = {
    "GOLD": ["GOLD", "XAUUSD"], "XAUUSD": ["XAUUSD", "GOLD"],
    "SILVER": ["SILVER", "XAGUSD"], "XAGUSD": ["XAGUSD", "SILVER"],
    "US30Cash": ["US30Cash", "US30", "DJ30", "WS30", "DJI30", "USA30", "DOW30"], "US30": ["US30", "US30Cash", "DJ30", "WS30", "DJI30", "USA30"],
    "Nasdaq": ["Nasdaq", "NAS100", "USTEC", "US100", "NDX100", "USTECH100", "NQ100"], "NAS100": ["NAS100", "Nasdaq", "USTEC", "US100", "NDX100"],
    "GER40Cash": ["GER40Cash", "GER40", "DE40", "DAX40", "DE30", "GER30", "DAX"], "GER40": ["GER40", "GER40Cash", "DE40", "DAX40", "DE30"],
    "US500Cash": ["US500Cash", "US500", "SPX500", "SP500", "USSPX500"], "US500": ["US500", "US500Cash", "SPX500", "SP500"],
    "UK100Cash": ["UK100Cash", "UK100", "FTSE100"], "BTCUSD": ["BTCUSD", "BTCUSDT", "BITCOIN"], "ETHUSD": ["ETHUSD", "ETHUSDT", "ETHEREUM"],
    "OILCash": ["OILCash", "USOIL", "WTI", "XTIUSD", "CL-OIL"],
}
_RES = {}
_NAMES = {}


def reset_symbols():
    _RES.clear()
    _NAMES.clear()


def _broker_names(m):
    if not _NAMES:
        for x in (m.symbols_get() or []):
            if getattr(x, "trade_mode", 4) != 0:
                _NAMES[x.name.upper()] = x.name
    return _NAMES


def resolve(m, app_sym):
    """App symbol name -> this broker's own symbol name (unchanged if nothing matches, so the old behaviour is kept)."""
    if not app_sym:
        return app_sym
    if app_sym in _RES:
        return _RES[app_sym]
    names = _broker_names(m)
    if not names:
        return app_sym  # catalogue not readable yet: do not cache a guess
    cands = list(dict.fromkeys([app_sym] + ALIASES.get(app_sym, [])))
    found = None
    for c in cands:  # 1) exact name (any letter case)
        if c.upper() in names:
            found = names[c.upper()]
            break
    if not found:  # 2) name plus a broker suffix such as .m  m  +  #  .raw  _i
        for c in cands:
            rx = re.compile("^" + re.escape(c) + r"[._\-#+]?[A-Za-z0-9]{0,3}$", re.I)
            hits = sorted((n for n in names.values() if rx.match(n)), key=len)
            if hits:
                found = hits[0]
                break
    _RES[app_sym] = found or app_sym
    if found and found != app_sym:
        print(f"  symbol {app_sym} -> {found} on this broker")
    return _RES[app_sym]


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
        t = m.symbol_info_tick(resolve(m, pair))
        if t is None or not t.bid or not t.ask:
            continue
        out.append({"pair": pair, "bid": float(t.bid), "ask": float(t.ask), "time": int(t.time)})
    return out


def collect_specs(m, pairs):
    out = []
    for pair in pairs:
        info = m.symbol_info(resolve(m, pair))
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
        rates = m.copy_rates_from_pos(resolve(m, pair), tfs[label], 0, count_for(pair, label))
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


NEWS_FEEDS = ["https://nfs.faireconomy.media/ff_calendar_thisweek.json", "https://nfs.faireconomy.media/ff_calendar_nextweek.json"]


def push_news(session):
    """Fetch the free economic-calendar feed from THIS PC (Render's shared IP gets rate-limited) and hand it to the backend."""
    sent = 0
    for url in NEWS_FEEDS:
        try:
            r = requests.get(url, timeout=15, headers={"User-Agent": "Mozilla/5.0 (compatible; discipline-bridge)"})
            if r.status_code != 200:
                print(f"  ! calendar feed {url.rsplit('/', 1)[-1]} answered {r.status_code}")
                continue
            raw = r.json()
            if isinstance(raw, list) and raw:
                sent += post(session, "/api/terminal/ingest/news", {"raw": raw}, timeout=30).get("ingested", 0)
        except Exception as e:
            print(f"  ! calendar feed failed: {e}")
    return sent


def push_catalog(session, m):
    cat = collect_catalog(m)
    for i in range(0, len(cat), 250):
        post(session, "/api/terminal/ingest/catalog", {"symbols": cat[i:i + 250], "reset": i == 0}, timeout=30)
    return len(cat)


# ---------------------------------------------------------------- account + execution
def account_payload(m):
    a = m.account_info()
    if a is None:
        return None
    modes = {getattr(m, "ACCOUNT_TRADE_MODE_DEMO", 0): "demo", getattr(m, "ACCOUNT_TRADE_MODE_REAL", 2): "real"}
    ti = m.terminal_info()
    return {
        "login": a.login, "server": a.server, "name": a.name, "currency": a.currency, "leverage": a.leverage,
        "balance": float(a.balance), "equity": float(a.equity), "trade_mode": modes.get(a.trade_mode, "contest"),
        "trade_allowed": bool(a.trade_allowed and (ti.trade_allowed if ti else False)),
    }


def parse_iso(t):
    return datetime.fromisoformat(str(t).replace("Z", "+00:00"))


def filling_for(m, symbol):
    info = m.symbol_info(symbol)
    fm = info.filling_mode if info else 0
    if fm & 1:
        return m.ORDER_FILLING_FOK
    if fm & 2:
        return m.ORDER_FILLING_IOC
    return m.ORDER_FILLING_RETURN


def deal_pnl(m, deal):
    """Profit of a closing deal including its commission/swap/fee plus its share of the entry commission."""
    total = float(deal.profit) + float(deal.commission) + float(deal.swap) + float(getattr(deal, "fee", 0.0))
    ins = [d for d in (m.history_deals_get(position=deal.position_id) or []) if d.entry == m.DEAL_ENTRY_IN]
    if ins and float(ins[0].volume) > 0:
        total += float(ins[0].commission) * (float(deal.volume) / float(ins[0].volume))
    return round(total, 2)


def refuse(cmd, why):
    print(f"  ! REFUSED {cmd.get('type')} {cmd.get('symbol', '')}: {why}")
    return {"id": cmd["id"], "ok": False, "error": why}


def execute(m, cmd, acct, now=None):
    """Run one command from the app. Every safety check lives here, on your own computer."""
    now = now or datetime.now(timezone.utc)
    try:
        if parse_iso(cmd["expires_at"]) <= now:
            return refuse(cmd, "Command expired before it reached MT5. Nothing was sent.")
    except Exception:
        return refuse(cmd, "Command had no valid expiry. Nothing was sent.")
    if acct is None:
        return refuse(cmd, "MT5 has no logged-in account.")
    if str(acct["login"]) != str(cmd.get("login")):
        return refuse(cmd, f"MT5 is logged into {acct['login']} but the order was for {cmd.get('login')}.")
    if acct["trade_mode"] == "real":
        if not ALLOW_LIVE:
            return refuse(cmd, "Real-money account. Set ALLOW_LIVE=1 in python-bridge/.env to allow live orders.")
        if cmd.get("live") is not True:
            return refuse(cmd, "Real-money account, but the app did not unlock live trading.")
    elif cmd.get("live") is True:
        return refuse(cmd, "The app expected a live account but MT5 reports a demo account.")
    if not acct["trade_allowed"]:
        return refuse(cmd, "AutoTrading is disabled in MT5. Press the AutoTrading button in the toolbar.")

    t = cmd.get("type")
    if t in ("open", "pending_open"):
        try:
            lots = float(cmd.get("volume"))
        except (TypeError, ValueError):
            return refuse(cmd, "Order has no valid volume. Nothing was sent.")
        if not (lots > 0) or lots > MAX_LOTS:
            return refuse(cmd, f"Order size {cmd.get('volume')} lots is above the bridge limit of {MAX_LOTS}. Raise MAX_LOTS in python-bridge/.env only if that size is intended.")
        cutoff = now.timestamp() - 3600
        while _open_times and _open_times[0] < cutoff:
            _open_times.pop(0)
        if len(_open_times) >= MAX_OPENS_PER_HOUR:
            return refuse(cmd, f"More than {MAX_OPENS_PER_HOUR} orders in an hour. Bridge paused new orders (MAX_OPENS_PER_HOUR in .env).")
        _open_times.append(now.timestamp())
    try:
        sym = resolve(m, cmd.get("symbol"))
        if t == "open":
            m.symbol_select(sym, True)
            info, tick = m.symbol_info(sym), m.symbol_info_tick(sym)
            if info is None or tick is None:
                return refuse(cmd, f"No price for {sym} in MT5.")
            buy = cmd["side"] == "buy"
            step = info.volume_step or 0.01
            vol = round(round(float(cmd["volume"]) / step) * step, 8)
            req = {
                "action": m.TRADE_ACTION_DEAL, "symbol": sym, "volume": vol,
                "type": m.ORDER_TYPE_BUY if buy else m.ORDER_TYPE_SELL, "price": tick.ask if buy else tick.bid,
                "sl": round(float(cmd["sl"]), info.digits), "deviation": 20, "magic": MAGIC,
                "comment": f"disc {cmd.get('comment', '')}"[:30], "type_time": m.ORDER_TIME_GTC, "type_filling": filling_for(m, sym),
            }
            if cmd.get("tp"):
                req["tp"] = round(float(cmd["tp"]), info.digits)
            res = m.order_send(req)
            if res is None:
                return refuse(cmd, f"order_send failed: {m.last_error()}")
            if res.retcode != RETCODE_OK:
                return refuse(cmd, f"MT5 rejected it: {res.retcode} {res.comment}")
            deals = m.history_deals_get(ticket=res.deal) or []
            ticket = deals[0].position_id if deals else res.order
            print(f"  > OPENED {cmd['side'].upper()} {vol} {sym} @ {res.price} ticket {ticket} (account {acct['login']})")
            return {"id": cmd["id"], "ok": True, "ticket": int(ticket), "price": float(res.price), "volume": float(res.volume or vol)}

        if t == "pending_open":
            # a resting LIMIT / STOP order. Demo accounts only: the bridge refuses it on a real-money account whatever the app says.
            if acct["trade_mode"] == "real":
                return refuse(cmd, "Resting orders are not allowed on a real-money account.")
            m.symbol_select(sym, True)
            info, tick = m.symbol_info(sym), m.symbol_info_tick(sym)
            if info is None or tick is None:
                return refuse(cmd, f"No price for {sym} in MT5.")
            buy = cmd["side"] == "buy"
            kind = cmd.get("order_type")
            if kind not in ("limit", "stop"):
                return refuse(cmd, f"Unknown pending order type {kind}")
            price = round(float(cmd["price"]), info.digits)
            # the order must rest on the correct side of the market, or MT5 would fill it at once (or reject it)
            ref_ask, ref_bid = tick.ask, tick.bid
            if (kind == "limit" and ((buy and price >= ref_ask) or (not buy and price <= ref_bid))) or (kind == "stop" and ((buy and price <= ref_ask) or (not buy and price >= ref_bid))):
                return refuse(cmd, f"The {kind} price {price} is on the wrong side of the current price ({ref_bid}/{ref_ask}). Nothing was sent.")
            otype = {("buy", "limit"): m.ORDER_TYPE_BUY_LIMIT, ("sell", "limit"): m.ORDER_TYPE_SELL_LIMIT,
                     ("buy", "stop"): m.ORDER_TYPE_BUY_STOP, ("sell", "stop"): m.ORDER_TYPE_SELL_STOP}[("buy" if buy else "sell", kind)]
            step = info.volume_step or 0.01
            vol = round(round(float(cmd["volume"]) / step) * step, 8)
            req = {
                "action": m.TRADE_ACTION_PENDING, "symbol": sym, "volume": vol, "type": otype, "price": price,
                "sl": round(float(cmd["sl"]), info.digits), "deviation": 20, "magic": MAGIC,
                "comment": f"disc {cmd.get('comment', '')}"[:30], "type_time": m.ORDER_TIME_GTC, "type_filling": m.ORDER_FILLING_RETURN,
            }
            if cmd.get("tp"):
                req["tp"] = round(float(cmd["tp"]), info.digits)
            res = m.order_send(req)
            if res is None:
                return refuse(cmd, f"order_send failed: {m.last_error()}")
            if res.retcode not in (RETCODE_OK, RETCODE_PLACED):
                return refuse(cmd, f"MT5 rejected the pending order: {res.retcode} {res.comment}")
            print(f"  > PENDING {cmd['side'].upper()} {kind.upper()} {vol} {sym} @ {price} order {res.order} (account {acct['login']})")
            return {"id": cmd["id"], "ok": True, "order": int(res.order), "price": price, "volume": vol}

        if t == "cancel_order":
            orders = m.orders_get(ticket=int(cmd["order"]))
            if not orders:
                return refuse(cmd, "Order not found in MT5 (it may have just filled or expired).")
            res = m.order_send({"action": m.TRADE_ACTION_REMOVE, "order": int(cmd["order"])})
            if res is None or res.retcode not in (RETCODE_OK, RETCODE_PLACED):
                return refuse(cmd, f"MT5 rejected the cancel: {getattr(res, 'retcode', '')} {getattr(res, 'comment', m.last_error())}")
            print(f"  > CANCELLED order {cmd['order']}")
            return {"id": cmd["id"], "ok": True}

        if t in ("close", "modify"):
            pos = m.positions_get(ticket=int(cmd["ticket"]))
            if not pos:
                return refuse(cmd, "Position not found in MT5 (already closed?).")
            pos = pos[0]
            info = m.symbol_info(pos.symbol)
            if t == "modify":
                req = {"action": m.TRADE_ACTION_SLTP, "position": pos.ticket, "symbol": pos.symbol,
                       "sl": round(float(cmd["sl"]), info.digits), "tp": round(float(cmd["tp"]), info.digits) if cmd.get("tp") else 0.0, "magic": MAGIC}
                res = m.order_send(req)
                if res is None or res.retcode != RETCODE_OK:
                    return refuse(cmd, f"MT5 rejected the change: {getattr(res, 'retcode', '')} {getattr(res, 'comment', m.last_error())}")
                print(f"  > MODIFIED ticket {pos.ticket}: SL {req['sl']} TP {req['tp']}")
                return {"id": cmd["id"], "ok": True}
            tick = m.symbol_info_tick(pos.symbol)
            vol = min(float(cmd.get("volume") or pos.volume), float(pos.volume))
            was_buy = pos.type == m.POSITION_TYPE_BUY
            req = {
                "action": m.TRADE_ACTION_DEAL, "symbol": pos.symbol, "volume": vol, "position": pos.ticket,
                "type": m.ORDER_TYPE_SELL if was_buy else m.ORDER_TYPE_BUY, "price": tick.bid if was_buy else tick.ask,
                "deviation": 20, "magic": MAGIC, "comment": "disc close", "type_time": m.ORDER_TIME_GTC, "type_filling": filling_for(m, pos.symbol),
            }
            res = m.order_send(req)
            if res is None:
                return refuse(cmd, f"order_send failed: {m.last_error()}")
            if res.retcode != RETCODE_OK:
                return refuse(cmd, f"MT5 rejected the close: {res.retcode} {res.comment}")
            deals = m.history_deals_get(ticket=res.deal) or []
            profit = deal_pnl(m, deals[0]) if deals else 0.0
            print(f"  > CLOSED {vol} {pos.symbol} ticket {pos.ticket} @ {res.price} pnl {profit}")
            return {"id": cmd["id"], "ok": True, "price": float(res.price), "profit": profit, "volume": vol}
        return refuse(cmd, f"Unknown command type {t}")
    except Exception as e:  # never crash the bridge on one bad order
        return refuse(cmd, f"Bridge error: {e}")


def collect_closed(m, tickets):
    """Positions the app is tracking that no longer exist in MT5 (SL/TP hit, or closed by hand)."""
    out = []
    for t in tickets:
        try:
            if m.positions_get(ticket=int(t)):
                continue
            deals = m.history_deals_get(position=int(t)) or []
            outs = [d for d in deals if d.entry in (m.DEAL_ENTRY_OUT, m.DEAL_ENTRY_OUT_BY, m.DEAL_ENTRY_INOUT)]
            if not outs:
                continue
            last = sorted(outs, key=lambda d: d.time_msc)[-1]
            reason = "sl" if last.reason == m.DEAL_REASON_SL else "tp" if last.reason == m.DEAL_REASON_TP else "manual"
            out.append({"ticket": int(t), "price": float(last.price), "profit": deal_pnl(m, last), "reason": reason})
        except Exception as e:
            print(f"  ! could not check ticket {t}: {e}")
    return out


def collect_order_events(m, orders):
    """What happened to resting orders the app is tracking: still working (no event), filled, cancelled or expired."""
    out = []
    for o in orders:
        try:
            if m.orders_get(ticket=int(o)):
                continue  # still resting
            hist = m.history_orders_get(ticket=int(o)) or []
            if not hist:
                continue
            h = hist[0]
            if h.state == m.ORDER_STATE_FILLED or h.state == m.ORDER_STATE_PARTIAL:
                pos_id = int(h.position_id)
                deals = [d for d in (m.history_deals_get(position=pos_id) or []) if d.entry == m.DEAL_ENTRY_IN]
                price = float(deals[0].price) if deals else float(h.price_current or h.price_open)
                vol = sum(float(d.volume) for d in deals) if deals else float(h.volume_initial)
                out.append({"order": int(o), "state": "filled", "ticket": pos_id, "price": price, "volume": vol})
            elif h.state == m.ORDER_STATE_EXPIRED:
                out.append({"order": int(o), "state": "expired"})
            elif h.state in (m.ORDER_STATE_CANCELED, m.ORDER_STATE_REJECTED):
                out.append({"order": int(o), "state": "cancelled"})
        except Exception as e:
            print(f"  ! could not check order {o}: {e}")
    return out


def main():
    if not SCANNER_INGEST_KEY:
        raise SystemExit("SCANNER_INGEST_KEY is not set. Add it to python-bridge/.env")
    if len(SCANNER_INGEST_KEY) < 32 or "change-me" in SCANNER_INGEST_KEY:
        raise SystemExit("SCANNER_INGEST_KEY is too short or still the example text. Use 40+ random characters (the same value on Render).")
    if not BACKEND_URL.startswith("https://") and not BACKEND_URL.startswith(("http://localhost", "http://127.0.0.1")):
        raise SystemExit("BACKEND_URL must start with https:// (a plain http address would send your key in the clear).")
    if mt5 is None:
        raise SystemExit("MetaTrader5 package missing. Run: pip install MetaTrader5")

    session = requests.Session()
    session.headers.update({"X-Scanner-Key": SCANNER_INGEST_KEY})

    print(f"Discipline bridge v4 -> {BACKEND_URL} | live (real money) orders: {'ALLOWED' if ALLOW_LIVE else 'blocked'}")
    print(f"Core pairs: {', '.join(PAIRS)} | ticks every {TICK_SECONDS}s")

    connected = False
    selected = set()
    failed = {}
    pending_results = []
    done_ids = set()
    backfilled = set()
    want = {"symbols": [], "candles": [], "needSpecs": [], "needCatalog": True}
    last_spec = last_candle = last_catalog = 0.0
    last_news = -99999.0
    printed_ok = False
    queue = []          # candle chunks waiting to be uploaded
    queue_total = 0

    while True:
        loop_start = time.time()
        try:
            if not connected:
                if MT5_PATH and not os.path.isfile(MT5_PATH):
                    print(f"MT5_PATH does not exist: {MT5_PATH}")
                    print("  Fix it: in PowerShell run  Get-Process terminal64 | Select-Object Id, Path  and copy the XM line into python-bridge/.env. Retrying in 15s")
                    time.sleep(15)
                    continue
                ok = mt5.initialize(path=MT5_PATH) if MT5_PATH else mt5.initialize()
                if not ok:
                    print("MT5 initialize() failed:", mt5.last_error(), "- is MetaTrader 5 open? Retrying in 10s")
                    if MT5_PATH:
                        print(f"  (using MT5_PATH = {MT5_PATH})")
                    time.sleep(10)
                    continue
                ai = mt5.account_info()
                srv = (getattr(ai, "server", "") or "") if ai else ""
                lg = str(getattr(ai, "login", "")) if ai else ""
                wrong = (MT5_SERVER_CONTAINS and not any(w in srv.lower() for w in MT5_SERVER_CONTAINS)) or (MT5_LOGIN and lg not in MT5_LOGIN)
                if wrong:
                    print(f"WRONG ACCOUNT: MT5 is logged into {lg} on '{srv}', but you asked for "
                          f"{'a server containing ' + ' or '.join(map(repr, MT5_SERVER_CONTAINS)) if MT5_SERVER_CONTAINS else ''}{' login ' + ' or '.join(MT5_LOGIN) if MT5_LOGIN else ''}.")
                    print("  Nothing will be streamed. Log into an allowed broker in that terminal, point MT5_PATH at its terminal64.exe, or add the broker to MT5_SERVER_CONTAINS in python-bridge/.env (leave it blank to allow any broker). Retrying in 15s")
                    mt5.shutdown()
                    time.sleep(15)
                    continue
                selected.clear()
                reset_symbols()
                connected = True
                print(f"Connected to MT5: account {lg} on {srv}.")

            core = list(dict.fromkeys(PAIRS + want.get("scanPairs", [])))
            symbols = list(dict.fromkeys(core + [s for s in want.get("symbols", [])]))[:MAX_STREAM]
            fresh = [s for s in symbols if s not in selected and loop_start - failed.get(s, 0) >= SELECT_RETRY_SECONDS]
            for s in fresh:
                rs = resolve(mt5, s)
                info = mt5.symbol_info(rs)
                if mt5.symbol_select(rs, True) or (info is not None and info.visible):
                    selected.add(s)
                    failed.pop(s, None)
                else:
                    first = s not in failed
                    failed[s] = loop_start
                    if first:
                        near = [x.name for x in (mt5.symbols_get(group=f"*{s[:4]}*") or [])][:5]  # broker has no symbol like this one
                        print(f"  ! cannot select {s}: {mt5.last_error()}. Similar names on your broker: {near or 'none'}")

            acct = account_payload(mt5)
            payload = {"quotes": collect_ticks(mt5, symbols), "bridge": "v4"}
            if acct:
                payload["account"] = acct
            if pending_results:
                payload["results"] = list(pending_results)
            tracked = want.get("watchTickets", [])
            if tracked:
                closed_deals = collect_closed(mt5, tracked)
                if closed_deals:
                    payload["closed_deals"] = closed_deals
            watched_orders = want.get("watchOrders", [])
            if watched_orders:
                order_events = collect_order_events(mt5, watched_orders)
                if order_events:
                    payload["order_events"] = order_events
            need = set(want.get("needSpecs", [])) | set(fresh)
            if loop_start - last_spec >= SPEC_SECONDS or need:
                targets = symbols if loop_start - last_spec >= SPEC_SECONDS else [s for s in symbols if s in need]
                payload["specs"] = collect_specs(mt5, targets)
                if loop_start - last_spec >= SPEC_SECONDS:
                    last_spec = loop_start
            if payload["quotes"] or pending_results:
                want = post(session, "/api/terminal/ingest/ticks", payload, timeout=10).get("want", want)
                pending_results.clear()
                for cmd in want.get("commands", []):
                    if cmd["id"] in done_ids:
                        continue
                    done_ids.add(cmd["id"])
                    print(f"[{datetime.now():%H:%M:%S}] order from app: {cmd.get('type')} {cmd.get('symbol', '')}")
                    pending_results.append(execute(mt5, cmd, acct))
                want["commands"] = []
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

            if loop_start - last_news >= 1800:
                n = push_news(session)
                if n:
                    print(f"[{datetime.now():%H:%M:%S}] economic calendar pushed: {n} events")
                last_news = loop_start

            if not queue and loop_start - last_candle >= CANDLE_SECONDS:
                wanted = {(p, tf) for p in core for tf in TIMEFRAMES}
                wanted |= {(c["pair"], c["timeframe"]) for c in want.get("candles", [])}
                batch = collect_candles(mt5, sorted(wanted), lambda p, tf: LIVE_CANDLES if (p, tf) in backfilled else (BACKFILL_M15 if tf == "M15" else BACKFILL_CANDLES))
                queue = list(chunk_batch(batch))
                queue_total = 0
                for item in batch:
                    backfilled.add((item["pair"], item["timeframe"]))
                last_candle = loop_start
            sent_now = 0
            while queue and sent_now < CHUNKS_PER_LOOP:
                part = queue[0]
                queue_total += post(session, "/api/terminal/ingest/candles", {"batch": part}, timeout=60).get("ingested", 0)
                queue.pop(0)
                sent_now += 1
                if not queue and queue_total > 50:
                    print(f"[{datetime.now():%H:%M:%S}] candles pushed: {queue_total}")

        except requests.RequestException as e:
            code = getattr(getattr(e, "response", None), "status_code", None)
            hint = {401: " (wrong SCANNER_INGEST_KEY: it must match Render exactly)", 503: " (the server rejected its own key setting: set a new strong SCANNER_INGEST_KEY on Render and here)", 429: " (too many wrong keys, wait 10 minutes)"}.get(code, "")
            print(f"[{datetime.now():%H:%M:%S}] push failed: {e}{hint}")
        except Exception as e:  # keep the bridge alive no matter what
            print(f"[{datetime.now():%H:%M:%S}] error: {e}")
            connected = False

        time.sleep(0.2 if pending_results else max(0.2, TICK_SECONDS - (time.time() - loop_start)))


if __name__ == "__main__":
    main()

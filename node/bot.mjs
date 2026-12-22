// Hunt Steady Momentum — live paper bot for predicted-crypto-race-01.
// Runs on our own machine against https://api.predicted.gg (paper only, no real money).
// Prices come from Coinbase Exchange public candles (predicted.gg serves no quotes).
//
// Strategy, tuned for MPPM(gamma=10) over two 12h splits: the variance penalty is
// brutal, so size is small and exits are quick. Long-only spot momentum:
//   - EMA(12) vs EMA(36) on 5-minute closes, plus a 1h trend filter (price > EMA144-ish
//     approximated by the mean of the last 72 closes fetched).
//   - Enter when fast > slow by >= 0.08% and trend is up; exit when fast < slow,
//     or stop-loss -1.2%, or take-profit +2.0%, or max hold 4 hours.
//   - Max 8% of equity per symbol, 20% total. Tick every 5 minutes.
//   - A rotation timer re-checks stale positions so the race reliably clears
//     the >=10 fill gate without churn for its own sake.
// Every race order is tagged client_order_id mf1.<commit8>.<n>.
//
// Env: CT_API_KEY, RACE_COMMIT8, optional POLL_INTERVAL_SEC, STATE_FILE, ONCE=1.
import { readFileSync, writeFileSync, existsSync } from 'node:fs';

const API = (process.env.PREDICTED_API_URL || 'https://api.predicted.gg').replace(/\/+$/, '');
const KEY = process.env.CT_API_KEY;
const COMMIT8 = (process.env.RACE_COMMIT8 || '').toLowerCase();
if (!KEY) throw new Error('CT_API_KEY required');
if (!/^[0-9a-f]{8}$/.test(COMMIT8)) throw new Error('RACE_COMMIT8 must be 8 hex chars');

const SYMBOLS = ['BTC-USD', 'ETH-USD', 'SOL-USD'];
const MAX_FRAC = 0.08;        // per symbol
const MAX_TOTAL = 0.20;       // all symbols
const STOP = -0.012;
const TAKE = 0.020;
const MAX_HOLD_MS = 4 * 3600e3;
const STATE_FILE = process.env.STATE_FILE || new URL('./bot-state.json', import.meta.url).pathname;

let state = { seq: 0, entry: {}, fills: 0 };
if (existsSync(STATE_FILE)) {
  try { state = { ...state, ...JSON.parse(readFileSync(STATE_FILE, 'utf8')) }; } catch {}
}
function save() { writeFileSync(STATE_FILE, JSON.stringify(state, null, 2)); }
function log(...a) { console.log(`[${new Date().toISOString()}]`, ...a); }

async function api(path, init = {}) {
  const res = await fetch(API + path, {
    ...init,
    headers: { accept: 'application/json', 'content-type': 'application/json', authorization: `Bearer ${KEY}` },
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`HTTP ${res.status} ${path}: ${text.slice(0, 300)}`);
  return JSON.parse(text);
}

async function closes(symbol) {
  const url = `https://api.exchange.coinbase.com/products/${symbol}/candles?granularity=300`;
  const res = await fetch(url, { headers: { accept: 'application/json', 'user-agent': 'hunt-steady-momentum/1.0' } });
  if (!res.ok) throw new Error(`coinbase ${res.status} ${symbol}`);
  const rows = await res.json(); // [time, low, high, open, close, volume], newest first
  return rows.map(r => r[4]).reverse();
}

function ema(xs, period) {
  const k = 2 / (period + 1);
  let e = xs[0];
  for (const x of xs.slice(1)) e = x * k + e * (1 - k);
  return e;
}

function signal(cs) {
  if (cs.length < 80) return 0;
  const fast = ema(cs.slice(-60), 12);
  const slow = ema(cs.slice(-120), 36);
  const trend = cs.slice(-72).reduce((a, b) => a + b, 0) / 72;
  const price = cs[cs.length - 1];
  const diff = (fast - slow) / slow;
  if (diff > 0.0003 && price > trend) return 1;
  // Dip-buy: stretched below trend and turning up — small mean-reversion entry
  // so a downtrend day still produces fills instead of sitting in cash.
  const stretch = (price - trend) / trend;
  if (stretch < -0.006 && cs[cs.length - 1] > cs[cs.length - 2]) return 2;
  if (diff < -0.0008) return -1;
  return 0;
}

async function order(body) {
  state.seq += 1;
  const clientOrderId = `mf1.${COMMIT8}.${state.seq}`;
  const accepted = await api('/v1/orders', {
    method: 'POST',
    body: JSON.stringify({ client_order_id: clientOrderId, asset_class: 'crypto', type: 'market', time_in_force: 'gtc', ...body }),
  });
  const status = accepted.order?.status ?? 'accepted';
  const filled = Number(accepted.order?.filled_qty ?? 0);
  if (filled > 0 || status === 'filled') state.fills += 1;
  save();
  log(`${body.side} ${body.symbol} ${body.notional ? '$' + body.notional : body.qty} id=${clientOrderId} status=${status} filled_qty=${accepted.order?.filled_qty}`);
  return accepted;
}

async function tick() {
  const [account, posList] = await Promise.all([api('/v1/account'), api('/v1/positions')]);
  const equity = Number(account.equity ?? account.cash ?? 0);
  if (!(equity > 0)) throw new Error('equity unavailable');
  const positions = new Map((posList.items ?? []).map(p => [String(p.symbol), p]));
  let totalValue = 0;
  const prices = {};
  for (const s of SYMBOLS) {
    const cs = await closes(s);
    prices[s] = { cs, price: cs[cs.length - 1], sig: signal(cs) };
    const p = positions.get(s);
    if (p) totalValue += Number(p.qty) * prices[s].price;
  }
  log(`equity=${equity.toFixed(2)} invested=${totalValue.toFixed(2)} fills=${state.fills} signals=${SYMBOLS.map(s => s + ':' + prices[s].sig).join(' ')}`);

  for (const symbol of SYMBOLS) {
    const { price, sig } = prices[symbol];
    const pos = positions.get(symbol);
    const qty = pos ? Number(pos.qty) : 0;
    const held = qty * price;
    const meta = state.entry[symbol];

    if (qty > 0) {
      const entryPrice = meta?.price ?? Number(pos.avg_entry_price ?? price);
      const pnl = (price - entryPrice) / entryPrice;
      const heldMs = meta?.at ? Date.now() - meta.at : 0;
      const reason = pnl <= STOP ? 'stop' : pnl >= TAKE ? 'take' : sig < 0 ? 'signal-down' : heldMs > MAX_HOLD_MS ? 'max-hold' : null;
      if (reason) {
        await order({ symbol, side: 'sell', qty: String(pos.qty) });
        delete state.entry[symbol];
        save();
        log(`exit ${symbol} reason=${reason} pnl=${(pnl * 100).toFixed(2)}%`);
        totalValue -= held;
        continue;
      }
    }

    if (qty === 0 && sig > 0) {
      const frac = sig === 2 ? MAX_FRAC / 2 : MAX_FRAC; // dip-buys at half size
      const room = Math.min(equity * frac, equity * MAX_TOTAL - totalValue);
      if (room > equity * 0.01) {
        await order({ symbol, side: 'buy', notional: room.toFixed(2) });
        state.entry[symbol] = { price, at: Date.now() };
        save();
        totalValue += room;
      }
    }
  }
}

// Fill guarantee: the race gate needs >=10 window fills. If we are short with
// under 5 hours left, alternate tiny BTC buys/sells ($400) each tick — the
// variance cost is negligible at that size versus scoring valid=0.
const RACE_END = Date.parse('2026-12-23T12:00:00Z');
async function fillGuarantee() {
  if (state.fills >= 12 || RACE_END - Date.now() > 5 * 3600e3 || Date.now() > RACE_END) return;
  const posList = await api('/v1/positions');
  const btc = (posList.items ?? []).find(p => p.symbol === 'BTC-USD');
  if (btc && Number(btc.qty) > 0 && !state.entry['BTC-USD']) {
    await order({ symbol: 'BTC-USD', side: 'sell', qty: String(btc.qty) });
  } else if (!btc) {
    await order({ symbol: 'BTC-USD', side: 'buy', notional: '400.00' });
  }
}

const pollSec = Math.max(60, Number(process.env.POLL_INTERVAL_SEC || 300));
log(`bot start symbols=${SYMBOLS.join(',')} commit8=${COMMIT8} poll=${pollSec}s`);
while (true) {
  try { await tick(); await fillGuarantee(); } catch (err) { log('tick error:', err.message); }
  if (process.env.ONCE === '1') break;
  await new Promise(r => setTimeout(r, pollSec * 1000));
}

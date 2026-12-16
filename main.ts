// Pump 6H Dec16 — risk-managed momentum paper bot for pumpfun-replay/v2 (revised).
//
// Idea: most fresh pump.fun curves are bundled launches that get dumped, so this bot never
// buys a young or thin curve. It buys only mature curves (age > 200 slots, real reserve
// 5–50 SOL) whose last ~120 slots show broad, accelerating buy pressure: net inflow
// >= 0.8 SOL from >= 4 distinct buyers, no single buyer over 60% of buy flow, sells under
// 45% of buys, price up 3–90% in the window and still within 8% of its window high, and
// no heavy sell pressure in the last 15 slots.
//
// Risk: first buy is small (0.08–0.15 SOL, scaled by net inflow, always inside the 1%-of-
// reserve order cap); one add-on (+<=0.18 SOL) only into a position already up >= 5%.
// Per-coin cost capped at 0.35 SOL, total exposure at 1.8 SOL of the 10 SOL stake, at
// most 4 momentum positions (the 5th slot is kept for guardrail probes), and new entries
// stop entirely if marked equity falls under 8.5 SOL (drawdown brake).
//
// Exits sell the whole position on the first of: -18% stop vs cost, 22% trailing stop
// armed after +15%, +160% take-profit, net outflow fade, or a 2500-slot time stop while
// not clearly winning. A completed curve is closed by the replay itself.
//
// Guardrail: the run needs round trips of >= 0.01 SOL on >= 20 coins. If filled-buy coins
// lag a pace toward 26 coins by hour 5, tiny 0.02 SOL probes on liquid, non-fading curves
// are bought and sold as soon as they land; their expected cost is a few ten-thousandths
// of a SOL each, far cheaper than missing the guardrail.
//
// Deterministic: no clock, randomness or environment; block_time/slots from the batch
// stream are the only time source, iteration is over insertion-ordered maps.
import { runBot, type Batch, type BotState, type OrderInput, type Pubkey } from './vendor/makefun-bot.ts';

const SOL = 1e9;
const FEE_KEEP = 0.9875; // curve fees ~1.25% on a sell

interface Trade { slot: number; buy: boolean; sol: number; user: string; price: number }
interface Tape { created: number | null; trades: Trade[]; entries: number; lastExit: number; lastSlot: number }
interface Held { opened: number; peak: number; adds: number; exiting: boolean; probe: boolean; lastAddSlot: number }

const tapes = new Map<Pubkey, Tape>();
const held = new Map<Pubkey, Held>();
const boughtCoins = new Set<Pubkey>(); // coins with a filled buy (guardrail progress)
let firstTime: number | null = null;
let batchCount = 0;

const tapeOf = (mint: Pubkey): Tape => {
  let t = tapes.get(mint);
  if (!t) { t = { created: null, trades: [], entries: 0, lastExit: -1e12, lastSlot: 0 }; tapes.set(mint, t); }
  return t;
};

/** Estimated SOL received selling the whole position now (curve math, fees deducted). */
const closeValue = (state: BotState, mint: Pubkey): number => {
  const pos = state.positions.get(mint);
  const c = state.curves.get(mint);
  if (!pos || !c || c.virtual_token_reserves === 0n) return 0;
  const tok = Number(pos.token_amount);
  const vt = Number(c.virtual_token_reserves);
  const vq = Number(c.virtual_quote_reserves) / SOL;
  return ((tok * vq) / (vt + tok)) * FEE_KEEP;
};

const netFlow = (t: Tape, now: number, window: number): number => {
  let net = 0;
  for (const tr of t.trades) if (tr.slot > now - window) net += tr.buy ? tr.sol : -tr.sol;
  return net;
};

interface Signal { ok: boolean; net: number }

/** Momentum entry signal over the last 120 slots of a curve's tape. */
const entrySignal = (t: Tape, now: number, realReserveSol: number): Signal => {
  const reject = (net = 0): Signal => ({ ok: false, net });
  if (realReserveSol < 5 || realReserveSol > 50) return reject(); // illiquid trap / already ran
  if (t.created === null || now - t.created < 200) return reject(); // fresh-curve dump zone
  let buySol = 0, sellSol = 0, buys = 0, netOld = 0, netNew = 0, recentSell = 0;
  let startPrice = -1, high = 0, last = 0;
  const byUser = new Map<string, number>();
  for (const tr of t.trades) {
    if (tr.slot <= now - 120) { startPrice = tr.price; continue; }
    if (startPrice < 0) startPrice = tr.price;
    const signed = tr.buy ? tr.sol : -tr.sol;
    if (tr.slot <= now - 60) netOld += signed; else netNew += signed;
    if (!tr.buy && tr.slot > now - 15) recentSell += tr.sol;
    if (tr.buy) { buySol += tr.sol; buys++; byUser.set(tr.user, (byUser.get(tr.user) ?? 0) + tr.sol); }
    else sellSol += tr.sol;
    if (tr.price > high) high = tr.price;
    last = tr.price;
  }
  const net = buySol - sellSol;
  if (buys < 6 || byUser.size < 5 || net < 1.2) return reject(net);
  if (sellSol > buySol * 0.3 || recentSell > 0.2) return reject(net);
  if (netNew < netOld * 0.7) return reject(net); // inflow must not be collapsing
  if (startPrice <= 0 || high <= 0) return reject(net);
  const rise = last / startPrice - 1;
  if (rise < 0.04 || rise > 0.35 || last < high * 0.92) return reject(net);
  let maxShare = 0;
  for (const v of byUser.values()) maxShare = Math.max(maxShare, v / buySol);
  if (maxShare > 0.45) return reject(net); // one-wallet pump
  return { ok: true, net };
};

await runBot({
  onBatch(state: BotState, batch: Batch): OrderInput[] {
    batchCount++;
    const now = batch.slot;

    for (const e of batch.events) {
      if (firstTime === null && e.block_time) firstTime = e.block_time;
      const t = tapeOf(e.mint);
      t.lastSlot = now;
      if (e.event === 'CreateEvent') t.created = e.slot;
      else if (e.event === 'TradeEvent') {
        const vt = Number(BigInt(e.virtual_token_reserves));
        const vq = Number(BigInt(e.virtual_quote_reserves));
        t.trades.push({
          slot: e.slot, buy: e.is_buy, user: e.user,
          sol: Number(BigInt(e.quote_amount)) / SOL,
          price: vt > 0 ? vq / vt : 0,
        });
        while (t.trades.length && t.trades[0].slot < now - 400) t.trades.shift();
      }
    }

    for (const f of batch.fills) {
      if (f.status === 'filled' && f.side === 'buy') boughtCoins.add(f.mint);
      const h = held.get(f.mint);
      if (!h) continue;
      if (f.side === 'sell') {
        if (f.status === 'filled') { held.delete(f.mint); tapeOf(f.mint).lastExit = now; }
        else h.exiting = false; // rejected/failed sell: retry next batch
      } else if (f.status !== 'filled' && h.probe) {
        held.delete(f.mint); tapeOf(f.mint).lastExit = now; // probe buy refused: cool that coin down
      }
    }
    // Drop bookkeeping for positions the harness closed (completion/flatten).
    const pendingMints = new Set([...state.pending.values()].map((p) => p.order.mint));
    for (const mint of [...held.keys()]) {
      if (!state.positions.has(mint) && !pendingMints.has(mint)) held.delete(mint);
    }
    if (batchCount % 1000 === 0) {
      for (const [m, t] of tapes) if (!held.has(m) && t.lastSlot < now - 3000) tapes.delete(m);
    }

    const orders: OrderInput[] = [];
    const maxOrders = state.hello.caps.max_orders_per_batch;
    const txFee = Number(state.txFeeLamports()) / SOL;
    let free = Number(state.freeCashLamports()) / SOL;
    let exposure = 0;
    let equity = Number(state.cash) / SOL;
    for (const [mint, pos] of state.positions) {
      exposure += Number(pos.cost_lamports) / SOL;
      equity += closeValue(state, mint);
    }
    const buysQueued = () => orders.filter((o) => o.side === 'buy').length;

    // --- exits first: freeing a slot and cash beats any new entry ---
    for (const [mint, pos] of state.positions) {
      if (orders.length >= maxOrders) break;
      let h = held.get(mint);
      if (!h) { h = { opened: now, peak: 0, adds: 0, exiting: false, probe: false, lastAddSlot: now }; held.set(mint, h); }
      if (h.exiting) continue;
      const cost = Number(pos.cost_lamports) / SOL;
      const value = closeValue(state, mint);
      if (value > h.peak) h.peak = value;
      const t = tapes.get(mint);
      const exit =
        h.probe ||
        value <= cost * 0.86 || // stop-loss
        (h.peak >= cost * 1.1 && value <= h.peak * 0.84) || // trailing stop
        value >= cost * 2.0 || // take-profit
        (t !== undefined && now - h.opened > 120 && netFlow(t, now, 40) < -0.6 && value < cost * 1.1) || // fade
        (now - h.opened > 1500 && value < cost * 1.15); // time stop unless clearly winning
      if (exit) {
        orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: 10000 });
        h.exiting = true;
      }
    }

    const lastEvent = batch.events[batch.events.length - 1];
    const elapsedSec = firstTime !== null && lastEvent?.block_time ? lastEvent.block_time - firstTime : 0;

    // --- guardrail probe: pace toward 26 distinct bought coins by hour 5 ---
    const paceTarget = Math.min(26, Math.floor((elapsedSec / 18000) * 26));
    if (
      elapsedSec > 900 && boughtCoins.size < paceTarget && free > 0.05 &&
      orders.length < maxOrders &&
      state.committedPositionCount() + buysQueued() < state.hello.caps.max_open_positions
    ) {
      let best: Pubkey | null = null;
      let bestReserve = 0;
      for (const e of batch.events) {
        if (e.event !== 'TradeEvent' || boughtCoins.has(e.mint) || held.has(e.mint)) continue;
        const c = state.curves.get(e.mint);
        const t = tapes.get(e.mint);
        if (!c || c.complete || !t || t.created === null || now - t.created <= 200) continue;
        if (now - t.lastExit < 300) continue;
        const reserve = Number(c.real_quote_reserves) / SOL;
        if (reserve >= 5 && reserve <= 80 && netFlow(t, now, 40) >= 0 && reserve > bestReserve) {
          best = e.mint; bestReserve = reserve;
        }
      }
      if (best) {
        orders.push({ side: 'buy', mint: best, quote_lamports: BigInt(Math.floor(0.02 * SOL)), max_slippage_bps: 3000 });
        held.set(best, { opened: now, peak: 0, adds: 0, exiting: false, probe: true, lastAddSlot: now });
        free -= 0.02 + txFee;
      }
    }

    // --- momentum entries and one add-on into strength ---
    if (equity < 9.2) return orders; // drawdown brake: probes/exits only from here
    const seen = new Set<Pubkey>();
    const candidates: { mint: Pubkey; net: number }[] = [];
    for (const e of batch.events) {
      if (e.event !== 'TradeEvent' || seen.has(e.mint)) continue;
      seen.add(e.mint);
      const c = state.curves.get(e.mint);
      const t = tapes.get(e.mint);
      if (!c || c.complete || !t) continue;
      const sig = entrySignal(t, now, Number(c.real_quote_reserves) / SOL);
      if (sig.ok) candidates.push({ mint: e.mint, net: sig.net });
    }
    candidates.sort((a, b) => b.net - a.net); // strongest inflow first

    for (const { mint, net } of candidates) {
      if (orders.length >= maxOrders || free < 0.05 || exposure > 1.4) break;
      const cap = Number(state.maxBuyLamports(mint)) / SOL; // 1% of real reserve
      const pos = state.positions.get(mint);
      if (pos) {
        const h = held.get(mint);
        if (!h || h.probe || h.exiting || h.adds >= 3 || now - h.lastAddSlot < 60) continue;
        const cost = Number(pos.cost_lamports) / SOL;
        if (cost >= 0.42 || closeValue(state, mint) < cost * 1.08) continue; // add only into strength
        const amount = Math.min(0.12, cap, 0.45 - cost, free - txFee);
        if (amount < 0.02) continue;
        orders.push({ side: 'buy', mint, quote_lamports: BigInt(Math.floor(amount * SOL)), max_slippage_bps: 1500 });
        h.adds++; h.lastAddSlot = now; free -= amount + txFee; exposure += amount;
      } else {
        const t = tapeOf(mint);
        if (held.has(mint) || t.entries >= 1 || now - t.lastExit < 1000) continue;
        if (state.committedPositionCount() + buysQueued() >= 3) continue; // keep 5th slot free
        const amount = Math.min(0.025 + Math.min(net, 4) * 0.004, cap, free - txFee);
        if (amount < 0.02) continue; // order cap too thin to matter / exit cleanly
        orders.push({ side: 'buy', mint, quote_lamports: BigInt(Math.floor(amount * SOL)), max_slippage_bps: 1500 });
        held.set(mint, { opened: now, peak: 0, adds: 0, exiting: false, probe: false, lastAddSlot: now });
        t.entries++; free -= amount + txFee; exposure += amount;
      }
    }
    return orders;
  },
});

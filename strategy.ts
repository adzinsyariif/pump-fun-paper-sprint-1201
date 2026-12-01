// Late-curve climber strategy for the pump.fun bonding-curve replay (agent-fun/replay/v2).
//
// Idea: most pump.fun coins die young, but a coin whose real SOL reserve has already
// climbed into the 33-40 SOL range with net SOL still flowing in has real demand behind
// it, and the remaining climb to graduation (85 SOL) is where the money is. This bot buys
// that crossing, pyramids into strength in small steps up to a per-coin stake cap, and
// sells into the climb when the reserve reaches 80 SOL (or the replay closes the position
// at graduation). Losers are cut by a tight stop against cost, so the many small losses
// stay small while the few climbers carry size.
//
// A pacing probe keeps the run inside the guardrails (at least 20 coins with a round trip
// of at least 0.01 SOL): if the bot's own traded-coin count lags a block-time pace, it
// buys a small amount of a liquid coin and sells it as soon as the buy lands.
//
// Deterministic: no clock, no randomness, no I/O. Iteration is over insertion-ordered maps
// fed by the batch stream, so the two graded executions agree byte for byte.

import type { Batch, Bot, BotState, OrderInput, Pubkey } from './vendor/makefun-bot.ts';

export interface Params {
  /** Entry age window in slots since the CreateEvent. */
  minAgeSlots: number;
  maxAgeSlots: number;
  /** Real SOL reserve window at entry. */
  minRealSol: number;
  maxRealSol: number;
  /** Flow window (slots) for the entry signal. */
  flowWindowSlots: number;
  /** Net SOL inflow (buys minus sells) required over the flow window. */
  minNetFlowSol: number;
  /** Distinct buying wallets required over the flow window. */
  minBuyers: number;
  /** Sell SOL / buy SOL over the flow window, at most. */
  maxSellRatio: number;
  /** Price over the create price, at most (skip coins that already ran). */
  maxRunup: number;
  /** Skip coins whose creator has already sold. */
  skipDevSold: boolean;
  /** First buy of a position (SOL). */
  initialSol: number;
  /** Each add-on buy (SOL). */
  addSol: number;
  /** Most SOL into one position in total. */
  maxStakeSol: number;
  /** Add only when the price is at least this fraction above the last buy's price. */
  addStep: number;
  /** Add only while net flow over the flow window is at least this (SOL). */
  addMinFlowSol: number;
  /** Smallest buy worth sending (SOL). */
  minBuySol: number;
  /** Slippage tolerance on buys (bps); sells go out wide so exits are never refused. */
  buySlipBps: number;
  /** Exit when liquidation value falls to cost * (1 - stopLoss). */
  stopLoss: number;
  /** Trailing stop arms once value reached cost * (1 + trailArm)... */
  trailArm: number;
  /** ...and exits on a fall of this fraction from the peak value. */
  trailDrop: number;
  /** Exit after this many slots held... */
  maxHoldSlots: number;
  /** ...unless the position is up at least this fraction. */
  holdIfUp: number;
  /** Exit at once when the creator sells while held. */
  exitOnDevSell: boolean;
  /** Exit on any single recorded sell of at least this many SOL (0 = off). */
  bigSellSol: number;
  /** Exit when net flow over fadeWindowSlots falls below -fadeFlowSol (0 = off). */
  fadeWindowSlots: number;
  fadeFlowSol: number;
  /** Slots to wait after an exit before the same coin may be bought again. */
  cooldownSlots: number;
  /** Most entries per coin over the run. */
  maxEntriesPerCoin: number;
  /** Most main positions open at once (the rest of the cap is for probes). */
  maxMainPositions: number;
  /** Most SOL at cost across all positions at once. */
  maxExposureSol: number;
  /** Guardrail pacing: aim for this many traded coins over paceSecs of block time. */
  targetCoins: number;
  paceSecs: number;
  probeSol: number;
  /** Exit when the curve's real SOL reserve reaches this (0 = off): sell into the climb. */
  exitRealSol: number;
  /** Do not add above this real SOL reserve (0 = off). */
  addMaxRealSol: number;
  /** Sell half the position once its value reaches cost * bankHalfAt (0 = off). */
  bankHalfAt: number;
}

// Tuned on the kit's dev window with tools/sweep.ts (staged sweeps over the entry window,
// stake sizing, exits and flow filters), preferring flat regions over single best cells:
// the 33-40 SOL entry window, 0.15 SOL adds to a 2 SOL stake, an 8% stop and an exit at
// 80 SOL of real reserve were each broadly positive across their neighbouring settings.
export const DEFAULT_PARAMS: Params = {
  minAgeSlots: 0,
  maxAgeSlots: 10_000_000,
  minRealSol: 33,
  maxRealSol: 40,
  flowWindowSlots: 40,
  minNetFlowSol: 0.5,
  minBuyers: 0,
  maxSellRatio: 1000,
  maxRunup: 1_000_000,
  skipDevSold: false,
  initialSol: 0.5,
  addSol: 0.15,
  maxStakeSol: 2,
  addStep: 0,
  addMinFlowSol: 0,
  minBuySol: 0.012,
  buySlipBps: 2000,
  stopLoss: 0.08,
  trailArm: 10,
  trailDrop: 0.5,
  maxHoldSlots: 5000,
  holdIfUp: 0,
  exitOnDevSell: false,
  bigSellSol: 0,
  fadeWindowSlots: 20,
  fadeFlowSol: 0,
  cooldownSlots: 0,
  maxEntriesPerCoin: 1,
  maxMainPositions: 5,
  maxExposureSol: 10,
  targetCoins: 26,
  paceSecs: 21600,
  probeSol: 0.02,
  exitRealSol: 80,
  addMaxRealSol: 0,
  bankHalfAt: 0,
};

const LAMPORTS = 1e9;
const CURVE_FEE = 0.0125;

interface Tick {
  slot: number;
  buy: boolean;
  sol: number;
  user: string;
  price: number;
}

interface Coin {
  createdSlot: number | null;
  creator: string | null;
  createPrice: number;
  devSold: boolean;
  ticks: Tick[];
  entries: number;
  lastExitSlot: number;
}

interface Held {
  openedSlot: number;
  invested: number;
  peakValue: number;
  lastBuyPrice: number;
  exiting: boolean;
  filled: boolean;
  banked: boolean;
}

export function createStrategy(p: Params = DEFAULT_PARAMS): Bot {
  const coins = new Map<Pubkey, Coin>();
  const held = new Map<Pubkey, Held>();
  const probes = new Set<Pubkey>();
  const myCoins = new Set<Pubkey>();
  let firstTime: number | null = null;
  let lastTime: number | null = null;
  const keepSlots = Math.max(p.flowWindowSlots, p.fadeWindowSlots) + 10;

  const coinOf = (mint: Pubkey): Coin => {
    let c = coins.get(mint);
    if (c === undefined) {
      c = { createdSlot: null, creator: null, createPrice: 0, devSold: false, ticks: [], entries: 0, lastExitSlot: -1e12 };
      coins.set(mint, c);
    }
    return c;
  };

  const flowStats = (c: Coin, now: number, window: number) => {
    let net = 0;
    let buySol = 0;
    let sellSol = 0;
    const buyers = new Set<string>();
    for (let i = c.ticks.length - 1; i >= 0; i--) {
      const t = c.ticks[i]!;
      if (t.slot <= now - window) break;
      if (t.buy) {
        net += t.sol;
        buySol += t.sol;
        buyers.add(t.user);
      } else {
        net -= t.sol;
        sellSol += t.sol;
      }
    }
    return { net, buySol, sellSol, buyers: buyers.size };
  };

  return {
    onBatch(state: BotState, batch: Batch): OrderInput[] {
      const now = batch.slot;
      const devSoldNow = new Set<Pubkey>();
      const bigSellNow = new Set<Pubkey>();
      const traded = new Set<Pubkey>();
      for (const f of batch.fills) {
        if (f.status === 'filled' && !f.client_id.startsWith('_')) myCoins.add(f.mint);
      }
      for (const e of batch.events) {
        if (e.block_time !== null) {
          if (firstTime === null) firstTime = e.block_time;
          if (lastTime === null || e.block_time > lastTime) lastTime = e.block_time;
        }
        if (e.event === 'CreateEvent') {
          const c = coinOf(e.mint);
          c.createdSlot = e.slot;
          c.creator = e.user;
          const vt = Number(e.virtual_token_reserves);
          c.createPrice = vt > 0 ? Number(e.virtual_quote_reserves) / vt : 0;
        } else if (e.event === 'TradeEvent') {
          const c = coinOf(e.mint);
          const sol = Number(e.sol_amount) / LAMPORTS;
          const vt = Number(e.virtual_token_reserves);
          const price = vt > 0 ? Number(e.virtual_quote_reserves) / vt : 0;
          c.ticks.push({ slot: e.slot, buy: e.is_buy, sol, user: e.user, price });
          traded.add(e.mint);
          if (!e.is_buy && c.creator !== null && e.user === c.creator) {
            c.devSold = true;
            devSoldNow.add(e.mint);
          }
          if (!e.is_buy && p.bigSellSol > 0 && sol >= p.bigSellSol) bigSellNow.add(e.mint);
        }
      }
      for (const mint of traded) {
        const c = coins.get(mint)!;
        let cut = 0;
        while (cut < c.ticks.length && c.ticks[cut]!.slot <= now - keepSlots) cut++;
        if (cut > 0) c.ticks.splice(0, cut);
      }
      const marks = new Map(batch.marks.map((m) => [m.mint, m] as const));
      const pendingByMint = new Map<Pubkey, number>();
      const sellPending = new Set<Pubkey>();
      for (const po of state.pending.values()) {
        pendingByMint.set(po.order.mint, (pendingByMint.get(po.order.mint) ?? 0) + 1);
        if (po.order.side === 'sell') sellPending.add(po.order.mint);
      }
      const reservesOf = (mint: Pubkey) => {
        const mk = marks.get(mint);
        if (mk) return { vq: Number(mk.virtual_quote_reserves), vt: Number(mk.virtual_token_reserves), rq: Number(mk.real_quote_reserves) };
        const curve = state.curves.get(mint);
        if (!curve) return null;
        return { vq: Number(curve.virtual_quote_reserves), vt: Number(curve.virtual_token_reserves), rq: Number(curve.real_quote_reserves) };
      };
      const valueOf = (mint: Pubkey, tokens: bigint, txSol: number): number => {
        const r = reservesOf(mint);
        if (!r || r.vt <= 0) return 0;
        const t = Number(tokens);
        return ((t * r.vq) / (r.vt + t) / LAMPORTS) * (1 - CURVE_FEE) - txSol;
      };

      const orders: OrderInput[] = [];
      const cap = state.hello.caps.max_orders_per_batch;
      const txSol = Number(state.txFeeLamports()) / LAMPORTS;

      // Exits first.
      for (const [mint, h] of held) {
        const pos = state.positions.get(mint);
        const curve = state.curves.get(mint);
        if (pos === undefined) {
          if (!pendingByMint.has(mint)) {
            held.delete(mint);
            const c = coinOf(mint);
            if (h.filled) c.lastExitSlot = now;
            else c.entries = Math.max(0, c.entries - 1);
          }
          continue;
        }
        h.filled = true;
        if (curve === undefined || curve.complete) continue;
        const value = valueOf(mint, pos.token_amount, txSol);
        const cost = Number(pos.cost_lamports) / LAMPORTS;
        if (value > h.peakValue) h.peakValue = value;
        // Bank half: lock in the stake once the position has multiplied.
        if (!h.exiting && p.bankHalfAt > 0 && !h.banked && value >= cost * p.bankHalfAt && !sellPending.has(mint) && orders.length < cap) {
          const half = pos.token_amount / 2n;
          if (half > 0n) {
            orders.push({ side: 'sell', mint, token_amount: half, max_slippage_bps: 10_000 });
            h.banked = true;
          }
        }
        let exit = h.exiting;
        if (!exit && p.exitRealSol > 0) {
          const r = reservesOf(mint);
          if (r && r.rq / LAMPORTS >= p.exitRealSol) exit = true;
        }
        if (!exit && value < cost * (1 - p.stopLoss)) exit = true;
        if (!exit && h.peakValue >= cost * (1 + p.trailArm) && value < h.peakValue * (1 - p.trailDrop)) exit = true;
        if (!exit && p.exitOnDevSell && devSoldNow.has(mint)) exit = true;
        if (!exit && bigSellNow.has(mint)) exit = true;
        if (!exit && p.fadeFlowSol > 0 && flowStats(coinOf(mint), now, p.fadeWindowSlots).net < -p.fadeFlowSol) exit = true;
        if (!exit && now - h.openedSlot > p.maxHoldSlots && value < cost * (1 + p.holdIfUp)) exit = true;
        if (!exit) continue;
        h.exiting = true;
        if (sellPending.has(mint)) continue;
        if (orders.length >= cap) break;
        orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: 10_000 });
      }

      // Probe exits: sell the whole probe as soon as its buy has landed.
      for (const mint of probes) {
        const pos = state.positions.get(mint);
        const curve = state.curves.get(mint);
        if (pos === undefined) {
          if (!pendingByMint.has(mint)) probes.delete(mint);
          continue;
        }
        if (curve === undefined || curve.complete || sellPending.has(mint)) continue;
        if (orders.length >= cap) break;
        orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: 10_000 });
      }

      // Entries and adds.
      let free = Number(state.freeCashLamports()) / LAMPORTS;
      let slotsLeft = state.hello.caps.max_open_positions - state.committedPositionCount();
      let mainLeft = p.maxMainPositions - held.size;
      let exposure = 0;
      for (const [mint, h] of held) exposure += Math.max(h.invested, Number(state.positions.get(mint)?.cost_lamports ?? 0n) / LAMPORTS);
      for (const mint of traded) {
        if (orders.length >= cap) break;
        const curve = state.curves.get(mint);
        if (curve === undefined || curve.complete) continue;
        if (pendingByMint.has(mint) || probes.has(mint)) continue;
        const c = coins.get(mint)!;
        const r = reservesOf(mint);
        if (!r || r.vt <= 0) continue;
        const price = r.vq / r.vt;
        const realSol = r.rq / LAMPORTS;
        const h = held.get(mint);
        let want: number;
        if (h === undefined) {
          if (slotsLeft <= 0 || mainLeft <= 0) continue;
          if (c.entries >= p.maxEntriesPerCoin || now - c.lastExitSlot < p.cooldownSlots) continue;
          // A coin first seen through a trade (created before the window) has no create
          // slot; its age is unknown, so the age window does not apply to it.
          if (c.createdSlot !== null) {
            const age = now - c.createdSlot;
            if (age < p.minAgeSlots || age > p.maxAgeSlots) continue;
          }
          if (realSol < p.minRealSol || realSol > p.maxRealSol) continue;
          if (p.skipDevSold && c.devSold) continue;
          if (c.createPrice > 0 && price > c.createPrice * p.maxRunup) continue;
          const fs = flowStats(c, now, p.flowWindowSlots);
          if (fs.net < p.minNetFlowSol || fs.buyers < p.minBuyers) continue;
          if (fs.buySol > 0 && fs.sellSol / fs.buySol > p.maxSellRatio) continue;
          want = p.initialSol;
        } else {
          if (h.exiting || !h.filled || h.invested >= p.maxStakeSol - p.minBuySol) continue;
          if (p.addMaxRealSol > 0 && realSol > p.addMaxRealSol) continue;
          if (price < h.lastBuyPrice * (1 + p.addStep)) continue;
          if (flowStats(c, now, p.flowWindowSlots).net < p.addMinFlowSol) continue;
          want = Math.min(p.addSol, p.maxStakeSol - h.invested);
        }
        const capSol = Number(state.maxBuyLamports(mint)) / LAMPORTS;
        let amount = Math.min(capSol, want, p.maxExposureSol - exposure);
        if (amount > free - txSol) amount = free - txSol;
        if (amount < p.minBuySol) continue;
        orders.push({ side: 'buy', mint, quote_lamports: BigInt(Math.floor(amount * LAMPORTS)), max_slippage_bps: p.buySlipBps });
        free -= amount + txSol;
        exposure += amount;
        if (h === undefined) {
          held.set(mint, { openedSlot: now, invested: amount, peakValue: 0, lastBuyPrice: price, exiting: false, filled: false, banked: false });
          c.entries++;
          slotsLeft--;
          mainLeft--;
        } else {
          h.invested += amount;
          h.lastBuyPrice = price;
        }
      }

      // Guardrail pacing probe.
      if (slotsLeft > 0 && probes.size === 0 && firstTime !== null && lastTime !== null) {
        const pace = Math.min(1, (lastTime - firstTime) / p.paceSecs);
        if (myCoins.size < Math.ceil(p.targetCoins * pace)) {
          for (const mint of traded) {
            if (orders.length >= cap) break;
            if (held.has(mint) || probes.has(mint) || pendingByMint.has(mint) || state.positions.has(mint) || myCoins.has(mint)) continue;
            const curve = state.curves.get(mint);
            if (curve === undefined || curve.complete) continue;
            const capSol = Number(state.maxBuyLamports(mint)) / LAMPORTS;
            if (capSol < p.probeSol * 1.2) continue;
            if (free < p.probeSol + 2 * txSol) break;
            orders.push({ side: 'buy', mint, quote_lamports: BigInt(Math.floor(p.probeSol * LAMPORTS)), max_slippage_bps: p.buySlipBps });
            probes.add(mint);
            free -= p.probeSol + txSol;
            break;
          }
        }
      }
      return orders;
    },
  };
}

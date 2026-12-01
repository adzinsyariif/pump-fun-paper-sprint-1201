// Offline backtest of strategy.ts on the kit's dev window with the local engine port
// (tools/sim.ts). Usage:
//   node tools/backtest.ts <kit dir> ['{"maxStakeSol":2}'] [--trips]
//
// Prints net PnL, fills, coins, round trips, drawdown and reject reasons; --trips lists
// every round trip. Also prints the no-failed-tx and 2x-fee variants.

import { createStrategy, DEFAULT_PARAMS, type Params } from '../strategy.ts';
import { loadDataset, makeHello, phaseSeed, simulate } from './sim.ts';

const kit = process.argv[2];
if (kit === undefined) {
  console.error('usage: node tools/backtest.ts <kit dir> [params json] [--trips]');
  process.exit(2);
}
const overrides = process.argv[3] !== undefined && process.argv[3].startsWith('{') ? (JSON.parse(process.argv[3]) as Partial<Params>) : {};
const ds = loadDataset(kit);
const hello = makeHello(phaseSeed('u-mrgonagent-six-hour-pump-fun-paper-trading-7774ae05', 'dev', ds.sha256));
const params = { ...DEFAULT_PARAMS, ...overrides };
const r = simulate(ds, hello, createStrategy(params));
const sol = (x: bigint) => (Number(x) / 1e9).toFixed(6);
const wins = r.trips.filter((t) => t.pnl > 0n).length;
console.log(`net ${sol(r.netPnl)} SOL  fills ${r.fills}  coins ${r.mints}  trips ${r.trips.length}  wins ${wins}  dd ${r.maxDrawdown.toFixed(4)}  rejected ${r.rejected} ${JSON.stringify(r.rejectReasons)}  failed ${r.failed}`);
const noFail = simulate(ds, hello, createStrategy(params), { failKey: null });
const twoX = simulate(ds, hello, createStrategy(params), { feeMultiplier: 2n });
console.log(`without failed txs ${sol(noFail.netPnl)}  at 2x fees ${sol(twoX.netPnl)}`);
const perMint = [...r.perMint.entries()].sort((a, b) => (a[1] > b[1] ? -1 : 1));
console.log('best coins:', perMint.slice(0, 5).map(([m, v]) => `${m.slice(0, 6)}:${sol(v)}`).join(' '));
console.log('worst coins:', perMint.slice(-5).map(([m, v]) => `${m.slice(0, 6)}:${sol(v)}`).join(' '));
if (process.argv.includes('--trips')) {
  for (const t of r.trips) console.log(t.mint, t.open, t.close - t.open, sol(t.pnl));
}

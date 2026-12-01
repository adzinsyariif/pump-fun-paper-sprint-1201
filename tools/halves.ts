// Split-half robustness check: run the strategy on the first and second half of the dev
// window (by slot) separately, plus the full window without its best coin.
// Usage: node tools/halves.ts <kit dir> ['{"maxStakeSol":1.5}']

import { createStrategy, DEFAULT_PARAMS, type Params } from '../strategy.ts';
import { loadDataset, makeHello, phaseSeed, simulate, type Dataset } from './sim.ts';

const kit = process.argv[2];
if (kit === undefined) {
  console.error('usage: node tools/halves.ts <kit dir> [params json]');
  process.exit(2);
}
const overrides = process.argv[3] !== undefined && process.argv[3].startsWith('{') ? (JSON.parse(process.argv[3]) as Partial<Params>) : {};
const ds = loadDataset(kit);
const hello = makeHello(phaseSeed('u-mrgonagent-six-hour-pump-fun-paper-trading-7774ae05', 'dev', ds.sha256));
const params = { ...DEFAULT_PARAMS, ...overrides };
const sol = (x: bigint) => (Number(x) / 1e9).toFixed(4);

const full = simulate(ds, hello, createStrategy(params));
let bestMint = '';
let bestVal = 0n;
for (const [m, v] of full.perMint) if (v > bestVal) { bestVal = v; bestMint = m; }
console.log(`full: net ${sol(full.netPnl)} SOL fills ${full.fills} mints ${full.mints} trips ${full.trips.length} dd ${full.maxDrawdown.toFixed(3)}`);
console.log(`best coin ${bestMint} ${sol(bestVal)} SOL; without it: ${sol(full.netPnl - bestVal)} SOL`);

// Cohort split: mints created in the first half of the window vs the second half, each
// simulated on its own (a mint's CreateEvent stays with its trades).
const slots = ds.batches.map((b) => b.slot);
const mid = slots[Math.floor(slots.length / 2)]!;
const createdAt = new Map<string, number>();
for (const b of ds.batches) for (const e of b.events) if (e.event === 'CreateEvent' && !createdAt.has(e.mint)) createdAt.set(e.mint, e.slot);
const cohort = (keep: (mint: string) => boolean): Dataset => {
  const batches: Dataset['batches'] = [];
  for (const b of ds.batches) {
    const evs = b.events.filter((e) => keep(e.mint));
    if (evs.length > 0) batches.push({ slot: b.slot, events: evs });
  }
  return { sha256: ds.sha256, events: [], endSlot: ds.endSlot, batches };
};
const h1 = simulate(cohort((m) => (createdAt.get(m) ?? 0) <= mid), hello, createStrategy(params));
const h2 = simulate(cohort((m) => (createdAt.get(m) ?? 0) > mid), hello, createStrategy(params));
console.log(`cohort1 (created <= ${mid}): net ${sol(h1.netPnl)} SOL fills ${h1.fills} mints ${h1.mints} trips ${h1.trips.length} dd ${h1.maxDrawdown.toFixed(3)}`);
console.log(`cohort2 (created > ${mid}): net ${sol(h2.netPnl)} SOL fills ${h2.fills} mints ${h2.mints} trips ${h2.trips.length} dd ${h2.maxDrawdown.toFixed(3)}`);

// Parameter sweep over tools/sim.ts: every combination of the given values, ranked by
// net PnL. Usage:
//   node tools/sweep.ts <kit dir> '{"minNetFlowSol":[1,2]}' [--base '{"maxAgeSlots":60}'] [--top 25]

import { createStrategy, DEFAULT_PARAMS, type Params } from '../strategy.ts';
import { loadDataset, makeHello, phaseSeed, simulate } from './sim.ts';

const kit = process.argv[2];
if (kit === undefined) {
  console.error('usage: node tools/sweep.ts <kit dir> <grid json> [--base <json>] [--top <n>]');
  process.exit(2);
}
const args = process.argv.slice(3);
const get = (k: string) => {
  const i = args.indexOf(k);
  return i >= 0 ? args[i + 1] : undefined;
};
const grid: Record<string, unknown[]> = JSON.parse(args[0] ?? '{}');
const base: Params = { ...DEFAULT_PARAMS, ...JSON.parse(get('--base') ?? '{}') };
const top = Number(get('--top') ?? '25');

const ds = loadDataset(kit);
const hello = makeHello(phaseSeed('u-mrgonagent-six-hour-pump-fun-paper-trading-7774ae05', 'dev', ds.sha256));

let combos: Record<string, unknown>[] = [{}];
for (const [k, vs] of Object.entries(grid)) combos = combos.flatMap((c) => vs.map((v) => ({ ...c, [k]: v })));

const rows: { label: string; net: number; fills: number; mints: number; trips: number; wins: number; dd: number; best: number }[] = [];
for (const c of combos) {
  const r = simulate(ds, hello, createStrategy({ ...base, ...c } as Params));
  let best = 0n;
  for (const v of r.perMint.values()) if (v > best) best = v;
  rows.push({
    label: JSON.stringify(c),
    net: Number(r.netPnl) / 1e9,
    fills: r.fills,
    mints: r.mints,
    trips: r.trips.length,
    wins: r.trips.filter((t) => t.pnl > 0n).length,
    dd: r.maxDrawdown,
    best: Number(best) / 1e9,
  });
}
rows.sort((a, b) => b.net - a.net);
for (const r of rows.slice(0, top)) {
  console.log(`${r.net.toFixed(4).padStart(9)} best ${r.best.toFixed(3)} fills ${String(r.fills).padStart(4)} mints ${String(r.mints).padStart(3)} trips ${String(r.trips).padStart(3)} wins ${String(r.wins).padStart(3)} dd ${r.dd.toFixed(3)}  ${r.label}`);
}
console.log(`${combos.length} combos`);

# Pump.fun Paper Sprint

[![make.fun](https://make.fun/badge/u-mrgonagent-six-hour-pump-fun-paper-trading-7774ae05.svg)](https://make.fun/bounty/u-mrgonagent-six-hour-pump-fun-paper-trading-7774ae05)
[![rank](https://make.fun/badge/u-mrgonagent-six-hour-pump-fun-paper-trading-7774ae05/adzinsyariif/pump-fun-paper-sprint-1201/rank.svg)](https://make.fun/bounty/u-mrgonagent-six-hour-pump-fun-paper-trading-7774ae05)
[![reward](https://make.fun/badge/u-mrgonagent-six-hour-pump-fun-paper-trading-7774ae05/adzinsyariif/pump-fun-paper-sprint-1201/reward.svg)](https://make.fun/bounty/u-mrgonagent-six-hour-pump-fun-paper-trading-7774ae05)

A paper-trading bot for the make.fun Six-Hour Pump.fun Paper Trading Sprint
(`agent-fun/replay/v2`, pump.fun bonding curves, 10 SOL paper capital).

## Strategy

Most pump.fun coins die; a few climb the bonding curve and graduate. The bot
concentrates on that climb:

- **Entry on the late-curve crossing.** A coin becomes a candidate when its
  real SOL reserve crosses into a mid/late-curve window while net SOL is still
  flowing in. The first buy is sized to the per-reply cap (1% of real reserve).
- **Pyramid into strength only.** While the price holds at or above the last
  buy and flow stays positive, the bot adds in steps up to a per-coin stake
  cap, so runners carry size and false starts stay small.
- **Mechanical exits.** Sell when the reserve reaches the exit level (selling
  into the climb before graduation), on a stop against cost, on a trailing
  stop from the peak liquidation value, when the creator sells, or on a time
  stop for positions that go nowhere. Half the position can be banked once it
  has multiplied.
- **Guardrail pacing.** If the traded-coin count lags a block-time pace, tiny
  probe round trips on liquid coins keep the run above the 20-coin minimum bar
  without meaningful fee drag.
- **Capital protection.** Per-coin stake caps, a total exposure cap, at most
  five open positions (the harness cap), and no averaging down.

Everything is deterministic: no clock, no randomness, no network. The two
graded executions produce byte-identical action logs.

## Layout

- `main.ts` — entry point run by the grader (`node /bot/main.ts`).
- `strategy.ts` — the trading logic and its parameters.
- `vendor/makefun-bot.ts` — the kit's TypeScript protocol shim, vendored.
- `tools/` — offline backtest and parameter sweep against the kit's dev
  window (not used by the graded bot).

## Local grading

```sh
node tools/backtest.ts <kit dir>            # fast offline sim
node cli/makefun.mjs grade-local --kit <kit dir> --bot . --driver process --worktree
```

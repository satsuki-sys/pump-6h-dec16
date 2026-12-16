# Pump 6H Dec16

[![make.fun](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-dec-16-46375911.svg)](https://make.fun/c/u-bryanphan-pump-fun-6h-paper-sprint-dec-16-46375911)
[![rank](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-dec-16-46375911/satsuki-sys/pump-6h-dec16/rank.svg)](https://make.fun/c/u-bryanphan-pump-fun-6h-paper-sprint-dec-16-46375911)
[![reward](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-dec-16-46375911/satsuki-sys/pump-6h-dec16/reward.svg)](https://make.fun/c/u-bryanphan-pump-fun-6h-paper-sprint-dec-16-46375911)

Risk-managed momentum paper-trading bot for the make.fun pump.fun 6-hour replay
(`pumpfun-replay/v2`, 10 SOL paper capital, ranked by net PnL). Paper money only.

## Strategy

- Never buys young (<300 slots) or thin (real reserve outside 3–70 SOL) curves — the
  bundled-launch dump zone.
- Buys only broad, accelerating buy pressure over the last ~120 slots: net inflow
  ≥0.8 SOL from ≥4 distinct buyers, no wallet over 60% of buy flow, sells under 45%
  of buys, price up 3–90% and near its window high.
- Small first buy (0.08–0.15 SOL, inside the 1%-of-reserve order cap), one add-on
  only into a position already up ≥5%. Per-coin cap 0.35 SOL, total exposure cap
  1.8 SOL, max 4 momentum positions, entries halt if marked equity drops under 8.5 SOL.
- Exits: −18% stop-loss, 22% trailing stop armed after +15%, +160% take-profit,
  net-outflow fade, and a time stop.
- Guardrail pacing: tiny 0.02 SOL probes on liquid curves if distinct bought coins
  lag the pace toward 26 by hour 5 (guardrail: ≥20 coins, ≥0.01 SOL round trips).

Deterministic: no clock, randomness, network or environment reads. Run by the grader
as `node main.ts` (Node ≥22.18) speaking `agent-fun/replay/v2` on stdin/stdout via the
vendored kit SDK shim in `vendor/makefun-bot.ts`.

Competition: https://make.fun/c/u-bryanphan-pump-fun-6h-paper-sprint-dec-16-46375911

Join make.fun with my referral link: https://make.fun/r/27qytqes

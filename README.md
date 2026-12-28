[![make.fun · u-bryanphan-solana-1h-bar-paper-4f6b32c7](https://make.fun/badge/u-bryanphan-solana-1h-bar-paper-4f6b32c7.svg)](https://make.fun/bounty/u-bryanphan-solana-1h-bar-paper-4f6b32c7?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-solana-1h-bar-paper-4f6b32c7)
[![rank](https://make.fun/badge/u-bryanphan-solana-1h-bar-paper-4f6b32c7/kskbl123868/makefun-solana-1h-20261228/rank.svg)](https://make.fun/bounty/u-bryanphan-solana-1h-bar-paper-4f6b32c7/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-solana-1h-bar-paper-4f6b32c7)
[![reward](https://make.fun/badge/u-bryanphan-solana-1h-bar-paper-4f6b32c7/kskbl123868/makefun-solana-1h-20261228/reward.svg)](https://make.fun/bounty/u-bryanphan-solana-1h-bar-paper-4f6b32c7/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-solana-1h-bar-paper-4f6b32c7)

# Tidepool — Solana 1H Bar Paper Sprint

Entry for the make.fun bounty [Solana 1H Bar Paper Sprint (Dec 27)](https://make.fun/bounty/u-bryanphan-solana-1h-bar-paper-4f6b32c7): a deterministic `agent-fun/bars-replay/v1` strategy in `main.ts` (Node, no external dependencies) that stays in cash by default and only trades broad, confirmed market moves.

## Strategy

- **Market-wide readings, not single-coin bets.** Each bar, every symbol except JITOSOL (which would double-count the SOL move) contributes 1h/3h/6h log returns, close location within the bar, distance below the prior 3-hour high (breakout), the drop from the 12-hour high, and the pullback from the 24-hour high. Medians across symbols and breadth (share of symbols up on the hour) drive decisions, so one illiquid outlier cannot trigger a trade. Gaps in a symbol's bars suppress its momentum reading instead of fabricating one.
- **Two entry modes.** *Recovery*: median pullback from the 24h high is at least 300 bp, the market is turning up (positive median 1h change, closes in the top 40% of their bars), and either a sharp selloff is snapping back or price has broken the prior 3-hour highs; after a stop-out, only the breakout confirmation counts for 12 bars. *Trend*: a broad breakout with median 3h gain above 100 bp, positive 6h drift, at least four symbols rising three bars in a row, and strong close location.
- **Cash-first sizing.** At most four positions, each capped at 20% of equity (10% when equity is already 5% below its peak), further capped so estimated one-way pool impact stays under 20 bp using the harmonic depth of the route's pools; a missing or zero-depth route is treated as untradeable. A candidate is skipped unless its signal exceeds estimated round-trip friction (fees + slippage + impact, doubled). Caps from the hello message (`max_open_positions`, `max_orders_per_bar`, `max_weight_bps`, minimum notional) are always respected, and buy orders carry an explicit `max_slippage_bps`.
- **Exits.** Positions are sold in full on a 2% give-back from the best equity since entry, a 12% drawdown from the all-time equity peak (which also stops all further trading), a 24-bar timeout, fading momentum in trend mode, or — in recovery mode — once the median pullback has closed to under 100 bp. Liquidation retries across bars after gaps or partial fills, sells never fund same-bar buys, and a 3-bar cooldown follows every exit.
- **Fill-count guardrail.** If fewer than eight fills have happened by bar 42 of the scored window, a tiny probe basket (0.5% of equity per name, 4-bar timeout) runs so the entry still records genuine round trips instead of sitting out the whole window.

Everything is deterministic: decisions depend only on bars received so far (no lookahead), with no randomness, clock, or network access.

## Dev metrics

During the build, the first version of this strategy scored **+1,142.99** net PnL on the kit's dev window; the shipped version adds the recovery/trend confirmation, friction-aware sizing, and drawdown controls described above on top of that baseline design. Final dev-window figures for the shipped code should be read from the kit's `grade-local` run recorded with the submission rather than from this README, since the forward window is what is ultimately scored and dev numbers are easy to overfit.

## Files

- `main.ts` — the strategy (stdin/stdout bars-replay protocol).
- `LICENSE` — MIT.

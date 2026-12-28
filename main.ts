// Tidepool | agent-fun/bars-replay/v1
import { createInterface } from 'node:readline'

type Hello = {
  type: 'hello'
  protocol: string
  warmup_bars?: number
  capital: { quote_units: string }
  caps: { max_open_positions: number, max_orders_per_bar: number, max_weight_bps: number }
  fees: { fee_bps: number, slippage_bps: number, min_notional_quote_units: string }
}
type Bar = {
  symbol: string
  o: string, h: string, l: string, c: string
  c_depth: string[]
}
type Batch = {
  type: 'batch'
  seq: number
  bars: Bar[]
  fills: { status: string }[]
  account: {
    cash_quote_units: string
    equity_quote_units: string
    positions: { symbol: string, qty: string }[]
  }
}
type Order = { symbol: string, max_slippage_bps: number } & (
  { side: 'buy', notional_quote_units: string } | { side: 'sell', qty: string }
)

function median(values: number[]) {
  values.sort((a, b) => a - b)
  const mid = Math.floor(values.length / 2)
  return values.length % 2 ? values[mid] : (values[mid - 1] + values[mid]) / 2
}

// Price ratios need no scale conversion within a symbol. Changes are log basis points.
const move = (end: number, start: number) => 10000 * Math.log(end / start)
type Candle = { high: number, close: number, seq: number }
type Mode = 'recovery' | 'trend' | 'probe'

function observe(history: Map<string, Candle[]>, bar: Bar, seq: number) {
  const { symbol } = bar
  const high = Number(bar.h), low = Number(bar.l), close = Number(bar.c)
  const candles = history.get(symbol) ?? []
  candles.push({ high, close, seq })
  while (candles[0].seq <= seq - 24) candles.shift()
  history.set(symbol, candles)

  // Keep older highs through gaps, but do not turn a missing candle into momentum.
  if (candles.at(-6)?.seq !== seq - 5) return null
  const recent = candles.slice(-4)
  const priorHigh = Math.max(...recent.slice(0, 3).map(b => b.high))
  const halfDay = candles.filter(b => b.seq > seq - 12)
  return {
    symbol,
    change: move(close, recent[2].close),
    threeHour: move(close, recent[0].close),
    sixHour: move(close, candles.at(-7)?.seq === seq - 6 ? candles.at(-7)!.close : candles.at(-6)!.close),
    rising: recent.slice(1).every((b, i) => b.close > recent[i].close),
    location: high > low ? (close - low) / (high - low) : 0.5,
    breakout: move(close, priorHigh),
    fastDrop: move(Math.max(...halfDay.map(b => b.high)), close),
    pullback: move(Math.max(...candles.map(b => b.high)), close),
    // Quote and pool depth are both in micro-USDC. A SOL route pays both hops.
    // A missing or zero-depth route is untradeable, never infinite depth.
    depth: bar.c_depth.length && bar.c_depth.every(d => Number(d) > 0)
      ? 1 / bar.c_depth.reduce((s, d) => s + 1 / Number(d), 0)
      : 0,
  }
}

type Reading = NonNullable<ReturnType<typeof observe>>

function market(active: Reading[]) {
  if (active.length < 4) return null
  return {
    pullback: median(active.map(a => a.pullback)),
    fastDrop: median(active.map(a => a.fastDrop)),
    change: median(active.map(a => a.change)),
    location: median(active.map(a => a.location)),
    breakout: median(active.map(a => a.breakout)) > 0,
    threeHour: median(active.map(a => a.threeHour)),
    sixHour: median(active.map(a => a.sixHour)),
    rising: active.filter(a => a.rising).length,
    breadth: active.filter(a => a.change > 0).length / active.length,
  }
}

function enter(active: Reading[], mode: Mode, hello: Hello, batch: Batch, defensive: boolean) {
  const { caps, fees } = hello
  const { account } = batch
  const probe = mode === 'probe'
  const weight = Math.min(caps.max_weight_bps, probe ? 50 : defensive ? 1000 : 2000)
  const slice = BigInt(account.equity_quote_units) * BigInt(weight) / 10000n
  const choices = active.map(a => {
    // Limit estimated one-way impact to 20 bp. A thin venue leaves cash unused.
    const limit = BigInt(Math.floor(a.depth * 0.002))
    const size = limit < slice ? limit : slice
    const impact = a.depth > 0 ? 10000 * Number(size) / a.depth : Infinity
    const friction = 2 * (fees.fee_bps + fees.slippage_bps + impact)
    const signal = probe ? 0 : mode === 'trend' ? a.threeHour : a.pullback
    return { symbol: a.symbol, size, impact, score: signal - friction }
  }).sort((a, b) => b.score - a.score)

  const orders: Order[] = []
  let cash = BigInt(account.cash_quote_units)
  for (const a of choices) {
    if (orders.length >= Math.min(4, caps.max_open_positions, caps.max_orders_per_bar)) break
    const spend = a.size < cash ? a.size : cash
    if (spend < BigInt(fees.min_notional_quote_units) || (!probe && a.score <= 0)) continue
    orders.push({
      side: 'buy', symbol: a.symbol, notional_quote_units: String(spend),
      max_slippage_bps: Math.ceil(fees.slippage_bps + a.impact + 60),
    })
    cash -= spend
  }
  return orders
}

function strategy(hello: Hello) {
  const history = new Map<string, Candle[]>()
  let peak = Number(hello.capital.quote_units)
  let stopped = false
  let fills = 0
  let lastExit = -Infinity
  let lastStop = -Infinity
  let entry = 0
  let best = 0
  let opened = 0
  let mode: Mode = 'probe'
  let exiting = false

  return function decide(batch: Batch): Order[] {
    const { seq, account } = batch
    const age = seq - (hello.warmup_bars ?? 0)
    // The staked SOL pair would give the same market move a second vote.
    const active = batch.bars.filter(b => b.symbol !== 'JITOSOL')
      .map(b => observe(history, b, seq)).filter((a): a is Reading => a !== null)
    if (age < 0) return []
    fills += batch.fills.filter(f => f.status === 'filled').length
    const equity = Number(account.equity_quote_units)
    peak = Math.max(peak, equity)
    if (equity < peak * 0.88) stopped = true
    const m = market(active)

    if (account.positions.length) {
      best = Math.max(best, equity)
      const risk = stopped || equity <= best * 0.98
      const timeout = seq - opened >= (mode === 'probe' ? 4 : 24)
      const fading = equity < best * 0.995 || (m && (m.threeHour < -40 || (equity > entry && m.breadth <= 2 / 3)))
      const takeProfit = mode === 'trend' ? fading : m && m.pullback < 100
      // Keep liquidating after a gap or partial fill. Never fund new buys with
      // proceeds from a sell in the same reply.
      const retry = exiting
      exiting ||= risk || timeout || Boolean(takeProfit)
      if (!exiting) return []
      if (risk) lastStop = seq
      lastExit = seq
      return account.positions.slice(0, hello.caps.max_orders_per_bar).map(p => ({
        side: 'sell', symbol: p.symbol, qty: p.qty, max_slippage_bps: risk || retry ? 10000 : 300,
      }))
    }

    exiting = false
    if (stopped || !m || seq - lastExit <= 2) return []

    // A sharp selloff can turn quickly. In a slow grind or after a stop,
    // wait for a close above the previous three hours' highs.
    const turn = m.fastDrop >= 300 && (m.sixHour >= -50 || m.change >= 50) && seq - lastStop > 12
    const recovery = m.pullback >= 300 && m.change > 0 && m.location >= 0.60 && (turn || m.breakout)
    const trend = m.breakout && m.threeHour > 100 && m.sixHour > 0 && m.rising >= 4 && m.location > 0.65
    if (recovery) mode = 'recovery'
    else if (trend) mode = 'trend'
    // Final liquidation does not count toward eight fills. Leave time for a
    // small, low-impact basket and its explicit exit if signals have been scarce.
    else if (fills < 8 && age >= 42) mode = 'probe'
    else return []

    entry = best = equity
    opened = seq
    return enter(active, mode, hello, batch, equity <= peak * 0.95)
  }
}

const lines = createInterface({ input: process.stdin, crlfDelay: Infinity })
let decide: ReturnType<typeof strategy> | undefined
for await (const line of lines) {
  const msg: Hello | Batch | { type: 'done' } = JSON.parse(line)
  if (msg.type === 'done') break
  if (msg.type === 'hello' && msg.protocol === 'agent-fun/bars-replay/v1') {
    decide = strategy(msg)
  } else if (msg.type === 'batch' && decide) {
    const orders = decide(msg).map((order, i) => ({ ...order, client_id: `t${msg.seq}-${i}` }))
    process.stdout.write(JSON.stringify({ type: 'reply', seq: msg.seq, orders }) + '\n')
  } else {
    throw new Error('Unexpected bars-replay message')
  }
}
process.stdin.destroy()

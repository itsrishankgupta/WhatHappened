// coingecko: token names, liquidity, prices then and now, and who a wallet paid
import type { Env } from './rpc.ts'
import { WSOL } from './programs.ts'

const PRO = 'https://pro-api.coingecko.com/api/v3'
const DEMO = 'https://api.coingecko.com/api/v3'

const cache = new Map<string, { until: number; value: Promise<unknown> }>()

export class CgError extends Error {}

async function cg<T>(env: Env, path: string, ttlSec: number): Promise<T> {
  const hit = cache.get(path)
  if (hit && hit.until > Date.now()) return hit.value as Promise<T>
  const value = (async () => {
    const demo = env.COINGECKO_PLAN === 'demo'
    const headers: Record<string, string> = { accept: 'application/json' }
    if (env.COINGECKO_API_KEY) headers[demo ? 'x-cg-demo-api-key' : 'x-cg-pro-api-key'] = env.COINGECKO_API_KEY
    for (let attempt = 0; ; attempt++) {
      const res = await fetch((demo || !env.COINGECKO_API_KEY ? DEMO : PRO) + path, { headers })
      if (res.status === 429 && attempt < 3) {
        await new Promise((r) => setTimeout(r, 1500 * (attempt + 1)))
        continue
      }
      if (!res.ok) throw new CgError(`coingecko ${res.status} on ${path.split('?')[0]}`)
      return (await res.json()) as T
    }
  })()
  cache.set(path, { until: Date.now() + ttlSec * 1000, value })
  value.catch(() => cache.delete(path))
  return value
}

export type TokenInfo = {
  mint: string
  name: string | null
  symbol: string | null
  decimals: number | null
  coinId: string | null
  reserveUsd: number | null
  priceUsd: number | null
}

const num = (v: unknown) => (v == null || v === '' ? null : Number(v))

// up to 30 tokens per call
export async function tokenInfo(env: Env, mints: string[]): Promise<Map<string, TokenInfo>> {
  const out = new Map<string, TokenInfo>()
  const list = [...new Set(mints)]
  for (let i = 0; i < list.length; i += 30) {
    const chunk = list.slice(i, i + 30).sort()
    type R = { data: { attributes: Record<string, any> }[] }
    const r = await cg<R>(env, `/onchain/networks/solana/tokens/multi/${chunk.join(',')}`, 600).catch(() => ({ data: [] }) as R)
    for (const { attributes: a } of r.data) {
      out.set(a.address, {
        mint: a.address,
        name: a.name ?? null,
        symbol: a.symbol ?? null,
        decimals: a.decimals ?? null,
        coinId: a.address === WSOL ? 'solana' : (a.coingecko_coin_id ?? null),
        reserveUsd: num(a.total_reserve_in_usd),
        priceUsd: num(a.price_usd),
      })
    }
  }
  return out
}

export type Price = { v: number; how: 'hour' | 'minute'; at: number } // at = unix seconds of the price used

type Series = [number, number][]

// one call per coin for all the times we need (hourly points, 5 minute if it's the last day)
export async function coinPriceAt(env: Env, coinId: string, times: number[], cur: string): Promise<Map<number, Price>> {
  const out = new Map<number, Price>()
  if (!times.length) return out
  const sorted = [...new Set(times)].sort((a, b) => a - b)
  const windows: number[][] = []
  for (const t of sorted) {
    const w = windows[windows.length - 1]
    if (w && t - w[0] < 85 * 86400) w.push(t)
    else windows.push([t])
  }
  for (const w of windows) {
    // round the edges so the same wallet hits the cache next time
    const from = Math.floor((w[0] - 3 * 3600) / 3600) * 3600
    const to = Math.ceil((w[w.length - 1] + 3 * 3600) / 3600) * 3600
    const r = await cg<{ prices: Series }>(
      env,
      `/coins/${coinId}/market_chart/range?vs_currency=${cur}&from=${from}&to=${Math.min(to, Math.floor(Date.now() / 1000))}`,
      to > Date.now() / 1000 - 86400 ? 300 : 86400,
    ).catch(() => ({ prices: [] as Series }))
    for (const t of w) {
      let best: [number, number] | null = null
      for (const p of r.prices) if (!best || Math.abs(p[0] / 1000 - t) < Math.abs(best[0] / 1000 - t)) best = p
      if (best && Math.abs(best[0] / 1000 - t) <= 2 * 3600) out.set(t, { v: best[1], how: 'hour', at: Math.round(best[0] / 1000) })
    }
  }
  return out
}

// small tokens: the token's main pool, the minute it happened, in usd
export async function poolUsdAt(env: Env, mint: string, t: number): Promise<{ usd: number; at: number } | null> {
  type R = { data?: { attributes?: { ohlcv_list?: number[][] } } }
  const r = await cg<R>(
    env,
    `/onchain/networks/solana/tokens/${mint}/ohlcv/minute?aggregate=1&before_timestamp=${t + 60}&limit=1&currency=usd`,
    86400,
  ).catch(() => null)
  const c = r?.data?.attributes?.ohlcv_list?.[0]
  if (!c) return null
  // a candle from long before means nobody traded it then, don't pretend
  if (t - c[0] > 6 * 3600) return null
  return { usd: c[4], at: c[0] }
}

export async function priceNow(env: Env, coinIds: string[], cur: string): Promise<Map<string, number>> {
  const ids = [...new Set([...coinIds, 'usd-coin'])].sort()
  const out = new Map<string, number>()
  for (let i = 0; i < ids.length; i += 100) {
    const r = await cg<Record<string, Record<string, number>>>(env, `/simple/price?ids=${ids.slice(i, i + 100).join(',')}&vs_currencies=${cur}`, 120).catch(() => ({}))
    for (const [id, v] of Object.entries(r)) if (v[cur] != null) out.set(id, v[cur])
  }
  return out
}

export type Transfer = { time: number; direction: 'in' | 'out'; from: string; to: string; symbol: string | null; amount: number | null }

// who the wallet really sent to or got from (coingecko onchain wallet transfers, max 30 days a call)
// complete = false when there were more than 300 in the window and we stopped
export async function walletTransfers(env: Env, wallet: string, from: number, to: number, ttl = 3600): Promise<{ rows: Transfer[]; complete: boolean }> {
  const out: Transfer[] = []
  let complete = true
  let cursor: string | null = null
  for (let page = 0; page < 3; page++) {
    type R = { data?: { attributes: Record<string, any> }[]; meta?: { next_cursor?: string | null } }
    const path: string =
      `/onchain/networks/solana/wallets/${wallet}/transfers?from=${from}&to=${to}&per_page=100` + (cursor ? `&cursor=${encodeURIComponent(cursor)}` : '')
    const r: R | null = await cg<R>(env, path, ttl).catch(() => null)
    if (!r) complete = false
    for (const { attributes: a } of r?.data ?? []) {
      out.push({
        time: Math.round(Date.parse(a.block_timestamp) / 1000),
        direction: a.direction,
        from: a.from_address,
        to: a.to_address,
        symbol: a.symbol ?? null,
        amount: num(a.amount),
      })
    }
    cursor = r?.meta?.next_cursor ?? null
    if (!cursor) break
  }
  return { rows: out, complete: complete && !cursor }
}

// before you pay: is this the address you paid last time, a fake copy of it, or someone new?
import { PublicKey } from '@solana/web3.js'
import { extractFacts } from './facts.ts'
import { walletTransfers, type Transfer } from './coingecko.ts'
import { getSignatures, getTx, mapLimit, rpc, type Env } from './rpc.ts'
import { TOKEN_2022, TOKEN_PROGRAM, USDC, USDT, WSOL } from './programs.ts'

const DAY = 86400
const WINDOW = 29 * DAY // coingecko answers at most 30 days a call
const WINDOWS = 12 // about a year

export type Paid = { to: string; time: number; amount: number | null; symbol: string | null }
export type Verdict = 'self' | 'coin' | 'app' | 'tokenaccount' | 'fake' | 'paid' | 'spammer' | 'unused' | 'new'

// wallets show an address as its first and last few letters, and that's all a fake needs to copy
export function copies(a: string, b: string) {
  return a !== b && a.slice(0, 3) === b.slice(0, 3) && a.slice(-3) === b.slice(-3)
}

const TICKER: Record<string, string> = { [USDC]: 'USDC', [USDT]: 'USDT', [WSOL]: 'SOL' }

// the last few payments straight from the chain. a fake can show up seconds after you pay,
// long before any index has the payment
export async function recentPaid(env: Env, wallet: string, n = 12): Promise<Paid[]> {
  const sigs = await getSignatures(env, wallet, n).catch(() => [])
  const txs = await mapLimit(sigs.filter((s) => !s.err), 4, (s) => getTx(env, s.signature).catch(() => null))
  const out: Paid[] = []
  for (const tx of txs) {
    if (!tx?.meta) continue
    try {
      const f = extractFacts(tx, wallet)
      const c = f.tokens.find((t) => t.raw < 0n)
      for (const to of f.sentTo)
        out.push({ to, time: f.time ?? 0, amount: c ? Number(-c.raw) / 10 ** c.decimals : f.sol < 0n ? Number(-f.sol) / 1e9 : null, symbol: c ? (TICKER[c.mint] ?? null) : 'SOL' })
    } catch {}
  }
  return out
}

// whole minutes so a second look is free. never ahead of the clock, coingecko refuses that
const minute = () => Math.floor(Date.now() / 60_000) * 60

export async function paidHistory(env: Env, wallet: string) {
  // only the newest window moves, the older ones stay put for an hour so they come from cache
  const now = minute()
  const top = Math.floor(now / 3600) * 3600
  const spans = Array.from({ length: WINDOWS }, (_, i) => ({ from: top - (i + 1) * WINDOW, to: i ? top - i * WINDOW : now }))
  const [recent, ...parts] = await Promise.all([recentPaid(env, wallet), ...spans.map((s, i) => walletTransfers(env, wallet, s.from, s.to, i ? 3600 : 60))])
  const rows: Paid[] = parts.flatMap((p) => p.rows.filter((t) => t.direction === 'out' && t.to && t.to !== wallet)).map((t) => ({ to: t.to, time: t.time, amount: t.amount, symbol: t.symbol }))
  for (const r of recent) if (!rows.some((x) => x.to === r.to && Math.abs(x.time - r.time) < 5)) rows.push(r)
  rows.sort((a, b) => b.time - a.time)
  return { rows, complete: parts.every((p) => p.complete), since: spans[WINDOWS - 1].from }
}

export function judge(rows: Paid[], to: string) {
  const mine = rows.filter((r) => r.to === to)
  const twins = rows.filter((r) => copies(r.to, to))
  // paid both by mistake once? the one paid more often is the real one
  if (twins.length && twins.length >= mine.length) return { verdict: 'fake' as const, hits: twins, real: twins[0].to }
  if (mine.length) return { verdict: 'paid' as const, hits: mine, real: to }
  return null
}

// an address that mostly sends crumbs is fishing for copy mistakes
export function crumbs(rows: Transfer[]) {
  const outs = rows.filter((t) => t.direction === 'out' && t.amount != null)
  const tiny = outs.filter((t) => (t.symbol === 'SOL' ? t.amount! < 0.0001 : /^(USDC|USDT)$/.test(t.symbol ?? '') && t.amount! < 0.01))
  const people = new Set(tiny.map((t) => t.to)).size
  return { times: tiny.length, people, spammer: tiny.length >= 3 && tiny.length >= outs.length * 0.6 }
}

type Account = { executable: boolean; owner: string; lamports: number; data: { parsed?: { type: string; info: Record<string, any> } } | unknown[] } | null

async function whatIs(env: Env, address: string): Promise<{ kind: 'wallet' | 'unused' | 'coin' | 'app' | 'tokenaccount'; owner?: string; lamports: number }> {
  const { value: a } = await rpc<{ value: Account }>(env, 'getAccountInfo', [address, { encoding: 'jsonParsed', commitment: 'confirmed' }])
  if (!a) return { kind: PublicKey.isOnCurve(new PublicKey(address).toBytes()) ? 'unused' : 'app', lamports: 0 }
  if (a.executable) return { kind: 'app', lamports: a.lamports }
  if (a.owner === TOKEN_PROGRAM || a.owner === TOKEN_2022) {
    const p = Array.isArray(a.data) ? null : a.data.parsed
    if (p?.type === 'mint') return { kind: 'coin', lamports: a.lamports }
    return { kind: 'tokenaccount', owner: p?.info.owner, lamports: a.lamports }
  }
  return { kind: a.owner === '11111111111111111111111111111111' ? 'wallet' : 'app', lamports: a.lamports }
}

export async function checkAddress(env: Env, to: string, wallet?: string) {
  const now = minute()
  const [what, history, ...theirs] = await Promise.all([
    whatIs(env, to),
    wallet && wallet !== to ? paidHistory(env, wallet) : null,
    ...[0, 1, 2].map((i) => walletTransfers(env, to, now - (i + 1) * WINDOW, now - i * WINDOW, 600)),
  ])
  const sent = crumbs(theirs.flatMap((t) => t.rows))
  const base = { to, wallet: wallet ?? null, crumbs: sent, owner: what.owner ?? null, since: history?.since ?? null, complete: history?.complete ?? null, looked: history?.rows.length ?? 0 }
  const say = (verdict: Verdict, more: { real?: string; times?: number; last?: Paid; first?: Paid } = {}) => ({ ...base, verdict, real: null, times: 0, last: null, first: null, ...more })

  if (wallet === to) return say('self')
  if (what.kind === 'coin' || what.kind === 'tokenaccount') return say(what.kind)
  const j = history && judge(history.rows, to)
  if (j) return say(j.verdict, { real: j.real, times: j.hits.length, last: j.hits[0], first: j.hits[j.hits.length - 1] })
  if (sent.spammer) return say('spammer')
  if (what.kind === 'app') return say('app')
  return say(what.kind === 'unused' ? 'unused' : 'new')
}

import { extractFacts, type Facts, type RawTx } from './facts.ts'
import { describe, short, type Lookup, type Story } from './describe.ts'
import { coinPriceAt, poolUsdAt, priceNow, tokenInfo, walletTransfers, type Price, type TokenInfo } from './coingecko.ts'
import { getSignatures, getTx, mapLimit, rpc, type Env } from './rpc.ts'
import { reclaimableNow, scanRent } from './rent.ts'
import { USDC, USDT, WSOL } from './programs.ts'

const LAMPORTS = 1e9

type Meta = { name?: string; symbol?: string }

// names for tokens coingecko doesn't know (mostly spam). helius only
async function assetNames(env: Env, mints: string[]): Promise<Map<string, Meta>> {
  const out = new Map<string, Meta>()
  if (!env.HELIUS_RPC_URL || !mints.length) return out
  for (let i = 0; i < mints.length; i += 100) {
    type A = { id: string; content?: { metadata?: { name?: string; symbol?: string } } } | null
    const r = await rpc<A[]>(env, 'getAssetBatch', [{ ids: mints.slice(i, i + 100) }] as any).catch(() => [] as A[])
    for (const a of r ?? []) if (a?.content?.metadata) out.set(a.id, { name: a.content.metadata.name, symbol: a.content.metadata.symbol })
  }
  return out
}

export type Sources = { coin: Set<string>; pool: Set<string> }

export async function buildLookup(env: Env, facts: Facts[], cur: string, reclaim = new Map<string, number>()) {
  const mints = new Set<string>([WSOL])
  for (const f of facts) {
    for (const c of f.tokens) mints.add(c.mint)
    for (const o of f.opened) mints.add(o.mint)
    for (const c of f.closed) mints.add(c.mint)
  }
  const infos = await tokenInfo(env, [...mints])
  const unknown = [...mints].filter((m) => !infos.get(m)?.symbol)
  const metas = await assetNames(env, unknown)

  const coinOf = (mint: string) => (mint === WSOL ? 'solana' : infos.get(mint)?.coinId ?? null)
  const priced = (mint: string) => mint === WSOL || coinOf(mint) != null || (infos.get(mint)?.reserveUsd ?? 0) >= 1000

  // which prices do we need, at which times
  const coinTimes = new Map<string, number[]>()
  const poolAsks: { mint: string; t: number }[] = []
  for (const f of facts) {
    if (f.time == null) continue
    const need = new Set([WSOL, ...f.tokens.map((c) => c.mint)])
    for (const mint of need) {
      if (!priced(mint)) continue
      const id = coinOf(mint)
      if (id) coinTimes.set(id, [...(coinTimes.get(id) ?? []), f.time])
      else poolAsks.push({ mint, t: f.time })
    }
  }
  if (poolAsks.length) coinTimes.set('usd-coin', [...(coinTimes.get('usd-coin') ?? []), ...poolAsks.map((a) => a.t)])

  const thenMap = new Map<string, Price>()
  const coinSeries = new Map<string, Map<number, Price>>()
  await mapLimit([...coinTimes], 4, async ([id, times]) => coinSeries.set(id, await coinPriceAt(env, id, times, cur)))
  for (const f of facts) {
    if (f.time == null) continue
    for (const mint of [WSOL, ...f.tokens.map((c) => c.mint)]) {
      const id = coinOf(mint)
      const p = id ? coinSeries.get(id)?.get(f.time) : undefined
      if (p) thenMap.set(`${mint}|${f.time}`, p)
    }
  }
  await mapLimit(poolAsks, 6, async ({ mint, t }) => {
    const usd = await poolUsdAt(env, mint, t)
    const fx = coinSeries.get('usd-coin')?.get(t)
    if (usd && fx) thenMap.set(`${mint}|${t}`, { v: usd.usd * fx.v, how: 'minute', at: usd.at })
  })

  const ids = [...mints].map(coinOf).filter((x): x is string => !!x)
  const nowCoin = await priceNow(env, ids, cur)
  const usdNow = nowCoin.get('usd-coin')
  const nowMap = new Map<string, number>()
  for (const mint of mints) {
    const id = coinOf(mint)
    if (id && nowCoin.has(id)) nowMap.set(mint, nowCoin.get(id)!)
    else if (priced(mint) && infos.get(mint)?.priceUsd != null && usdNow) nowMap.set(mint, infos.get(mint)!.priceUsd! * usdNow)
  }

  const lookup: Lookup = {
    cur,
    info: (m) => infos.get(m),
    meta: (m) => metas.get(m),
    then: (m, t) => thenMap.get(`${m}|${t}`),
    now: (m) => nowMap.get(m),
    reclaimable: (a) => reclaim.get(a),
  }
  const sources = {
    coin: new Set([...coinTimes.keys(), ...ids]),
    pool: new Set(poolAsks.map((a) => a.mint)),
  }
  return { lookup, infos, sources }
}

// the person behind a transaction: the fee payer, unless an app paid the fee for them (gasless)
export function whoseTx(tx: RawTx): string {
  const keys = tx.transaction.message.accountKeys
  const payer = keys[0].pubkey
  const signers = keys.filter((k) => k.signer).map((k) => k.pubkey)
  if (signers.length === 1) return payer
  const owners = new Set([...(tx.meta?.preTokenBalances ?? []), ...(tx.meta?.postTokenBalances ?? [])].map((b) => b.owner))
  return signers.find((s) => s !== payer && owners.has(s)) ?? payer
}

export class NotFound extends Error {}

function tinySend(f: Facts) {
  if (!f.ok || !f.sentTo.length || f.sol > 0n || f.sol <= -10_000n) return false
  // crumbs of sol, or under one cent of a dollar coin
  return f.tokens.every((c) => (c.mint === USDC || c.mint === USDT) && c.raw < 0n && -c.raw < 10_000n)
}

// wallets that took part, so the page can ask "which one is you?"
function parties(tx: RawTx): string[] {
  const keys = tx.transaction.message.accountKeys
  const out = new Set(keys.filter((k) => k.signer).map((k) => k.pubkey))
  for (const b of [...(tx.meta?.preTokenBalances ?? []), ...(tx.meta?.postTokenBalances ?? [])]) if (b.owner) out.add(b.owner)
  const all = [...(tx.transaction.message.instructions ?? []), ...(tx.meta?.innerInstructions ?? []).flatMap((i) => i.instructions)]
  for (const ix of all) {
    const p = ix.parsed && typeof ix.parsed === 'object' ? ix.parsed : null
    if (ix.program === 'system' && p?.type === 'transfer') out.add(p.info.destination)
  }
  return [...out].slice(0, 8)
}

// known = addresses this wallet paid a moment ago, before coingecko has them
export async function explainTx(env: Env, sig: string, opts: { as?: string; cur?: string; known?: string[]; tx?: RawTx } = {}) {
  const { as, known = [] } = opts
  const cur = opts.cur ?? 'usd'
  const tx = opts.tx ?? (await getTx(env, sig))
  if (!tx || !tx.meta) throw new NotFound('Transaction not found on Solana mainnet. Check the signature, or wait a few seconds if it is brand new.')
  let wallet = as ?? whoseTx(tx)
  let facts = extractFacts(tx, wallet)
  // a spammer paid for this and only sent crumbs: the person pasting it is the one who got them
  if (!as && tinySend(facts)) {
    wallet = facts.sentTo[0]
    facts = extractFacts(tx, wallet)
  }
  const reclaim = await reclaimableNow(env, wallet, facts.opened.map((o) => o.account))
  const { lookup, sources } = await buildLookup(env, [facts], cur, reclaim)
  const story = describe(facts, lookup)
  if (story.kind === 'dust' && story.from) {
    const twin = known.find((k) => looksLike(k, story.from!))
    if (twin) applyTwin(story, twin)
    else await lookalikesFromHistory(env, wallet, [story])
  }
  return {
    cur,
    wallet,
    parties: parties(tx),
    story,
    solNow: lookup.now(WSOL) ?? null,
    sources: { coin: [...sources.coin], pool: [...sources.pool] },
  }
}

export async function explainWallet(env: Env, address: string, opts: { limit?: number; before?: string; cur?: string } = {}) {
  const { limit = 25, before, cur = 'usd' } = opts
  const sigs = await getSignatures(env, address, limit, before)
  const txs = await mapLimit(sigs, 4, (s) => getTx(env, s.signature).catch(() => null))
  const facts: Facts[] = []
  for (const tx of txs) {
    if (!tx?.meta) continue
    try {
      facts.push(extractFacts(tx, address))
    } catch {
      // skip the odd one we can't read, the list still makes sense without it
    }
  }
  const rent = await scanRent(env, address)
  const reclaim = new Map(rent.accounts.map((a) => [a.account, a.back]))
  const { lookup, sources } = await buildLookup(env, facts, cur, reclaim)
  const stories = facts.map((f) => describe(f, lookup))
  markLookalikes(stories)
  await lookalikesFromHistory(env, address, stories)

  const solNow = lookup.now(WSOL) ?? null
  const fees = stories.reduce((s, x) => s + (x.fee?.value ?? 0), 0)
  const backValue = solNow != null ? (rent.back / LAMPORTS) * solNow : null
  const careful = stories.filter((s) => s.tag === 'careful').length
  const oldest = stories.length ? stories[stories.length - 1].time : null
  return {
    cur,
    address,
    count: stories.length,
    oldest,
    more: sigs.length === limit ? sigs[sigs.length - 1].signature : null,
    summary: { fees, backLamports: rent.back, backValue, backAccounts: rent.accounts.length, careful },
    stories,
    solNow,
    sources: { coin: [...sources.coin], pool: [...sources.pool] },
  }
}

// a tiny transfer from an address that starts and ends like one you really dealt with
export const looksLike = (a: string, b: string) => a !== b && a.slice(0, 4) === b.slice(0, 4) && a.slice(-4) === b.slice(-4)

function applyTwin(s: Story, twin: string) {
  if (!s.from || s.flags.some((f) => f.startsWith('lookalike:'))) return
  s.flags.push('lookalike:' + twin)
  s.sentence = s.sentence.replace(`from ${short(s.from)}`, `from a fake copy of ${short(twin)}`)
  s.extra.push(`You really dealt with ${short(twin)}. This one only copies its first and last 4 characters, so it looks the same in a short list.`)
}

export function markLookalikes(stories: Story[]) {
  const real = new Set<string>()
  for (const s of stories) {
    if (s.kind === 'receive' && s.from) real.add(s.from)
    if (s.kind === 'send' && s.to) real.add(s.to)
  }
  for (const s of stories) {
    if (s.kind !== 'dust' || !s.from) continue
    const twin = [...real].find((r) => looksLike(r, s.from!))
    if (twin) applyTwin(s, twin)
  }
}

// older history from coingecko, for the crumbs we couldn't match from the page itself
export async function lookalikesFromHistory(env: Env, wallet: string, stories: Story[]) {
  const open = stories.filter((s) => s.kind === 'dust' && s.from && s.time && !s.flags.some((f) => f.startsWith('lookalike:')))
  if (!open.length) return
  // coingecko gives at most 30 days per call: the 29 days before the newest crumb
  const newest = Math.max(...open.map((s) => s.time!))
  const { rows: transfers } = await walletTransfers(env, wallet, newest - 29 * 86400, Math.min(newest + 3600, Math.floor(Date.now() / 1000)))
  const crumbs = new Set(open.map((s) => s.from!))
  const real = new Set<string>()
  for (const t of transfers) {
    if (t.direction === 'out' && !crumbs.has(t.to)) real.add(t.to)
    if (t.direction === 'in' && !crumbs.has(t.from) && (t.amount ?? 0) >= 0.01) real.add(t.from)
  }
  for (const s of open) {
    const twin = [...real].find((r) => looksLike(r, s.from!))
    if (twin) applyTwin(s, twin)
  }
}

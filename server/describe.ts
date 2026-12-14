// facts + prices -> the three lines a person reads. fixed sentences, numbers filled in
import type { Change, Facts, FailReason } from './facts.ts'
import type { Price, TokenInfo } from './coingecko.ts'
import { USDC, USDT, WSOL } from './programs.ts'
import { impostorOf } from './impostor.ts'

export type Lookup = {
  info(mint: string): TokenInfo | undefined
  meta(mint: string): { name?: string; symbol?: string } | undefined
  then(mint: string, t: number): Price | undefined
  now(mint: string): number | undefined // rupees for one whole token
  reclaimable(account: string): number | undefined // lamports that can come back today
}

export type Kind = 'failed' | 'swap' | 'send' | 'receive' | 'spam' | 'dust' | 'open' | 'close' | 'reclaim' | 'deposit' | 'fee' | 'other'
export type Tag = 'fine' | 'back' | 'careful'

export type Story = {
  sig: string
  time: number | null
  ok: boolean
  kind: Kind
  sentence: string
  extra: string[]
  money: { label: string; then: number | null; now: number | null; how: Price['how'] | null } | null
  tag: Tag
  tagText: string
  tagWhy: string
  fee: { sol: number; inr: number | null } | null
  app: string | null
  from: string | null
  to: string | null
  backNow: number // lamports this transaction's accounts can still give back
  flags: string[]
}

const LAMPORTS = 1e9
const DUST_LAMPORTS = 10_000n

export const short = (a: string) => `${a.slice(0, 4)}…${a.slice(-4)}`

export function fmtNum(n: number): string {
  const a = Math.abs(n)
  if (a === 0) return '0'
  if (a >= 1000) return Math.round(a).toLocaleString('en-IN')
  if (a >= 1) return Number(a.toFixed(a >= 100 ? 1 : 2)).toLocaleString('en-IN', { maximumFractionDigits: 2 })
  // small numbers: 3 significant digits, never 1e-9 style
  return new Intl.NumberFormat('en-IN', { maximumSignificantDigits: 3 }).format(a)
}

export function fmtInr(n: number | null): string {
  if (n == null) return 'no price'
  const a = Math.abs(n)
  if (a > 0 && a < 0.01) return 'less than ₹0.01'
  const digits = a < 10 ? 2 : 0
  return '₹' + a.toLocaleString('en-IN', { minimumFractionDigits: digits, maximumFractionDigits: digits })
}

const sol = (lamports: number | bigint) => fmtNum(Number(lamports) / LAMPORTS)

const FAIL: Record<FailReason, string> = {
  slippage: 'the price moved more than you allowed',
  funds: "there wasn't enough balance for it",
  compute: 'it ran out of computing room on the network',
  expired: 'it took too long and expired',
  other: 'the app turned it down',
}

const TRADING = /Jupiter|Raydium|Orca|Meteora|pump|PumpSwap|Phoenix|OpenBook|Lifinity|SolFi|ZeroFi|Obric|Tessera|Humidifi|DFlow|OKX/i
const AD = /https?:|www\.|\.(com|io|xyz|net|org|app|fun)\b|claim|airdrop|reward|visit|bonus|gift/i

function appLabel(app: string | undefined): string | null {
  if (!app) return null
  return app.startsWith('program:') ? null : app
}

export function describe(f: Facts, look: Lookup): Story {
  const rawSymbol = (mint: string) => (look.info(mint)?.symbol ?? look.meta(mint)?.symbol ?? '').trim()
  const fakeOf = (mint: string) => (mint === WSOL ? null : impostorOf(mint, rawSymbol(mint), !!look.info(mint)?.coinId))
  const symbol = (mint: string) => {
    if (mint === WSOL) return 'SOL'
    const fake = fakeOf(mint)
    if (fake) return `a fake "${fake}"`
    const s = rawSymbol(mint)
    return s ? s : `an unknown token (${short(mint)})`
  }
  const name = (mint: string) => look.info(mint)?.name ?? look.meta(mint)?.name ?? ''
  const junk = (mint: string) => {
    if (mint === WSOL || mint === USDC || mint === USDT) return false
    const i = look.info(mint)
    if (i?.coinId) return false
    return !(i?.reserveUsd != null && i.reserveUsd >= 1000)
  }
  // for "a new ___ account" lines
  const accountName = (mint: string) => {
    const s = symbol(mint)
    return s.startsWith('a fake') ? s.slice(2) : s.startsWith('an unknown') ? 'unknown token' : s
  }
  const amount = (c: Change) => {
    const n = Math.abs(Number(c.raw)) / 10 ** c.decimals
    const s = symbol(c.mint)
    return s.startsWith('an unknown') || s.startsWith('a fake') ? `${fmtNum(n)} of ${s}` : `${fmtNum(n)} ${s}`
  }
  const join = (xs: string[]) => (xs.length <= 1 ? xs.join('') : xs.slice(0, -1).join(', ') + ' and ' + xs[xs.length - 1])
  const value = (c: Change) => {
    const units = Math.abs(Number(c.raw)) / 10 ** c.decimals
    const t = f.time != null ? look.then(c.mint, f.time) : undefined
    const n = look.now(c.mint)
    return { then: t ? units * t.inr : null, now: n != null ? units * n : null, how: t?.how ?? null }
  }

  const assets: Change[] = []
  if (f.sol >= 1000n || f.sol <= -1000n) assets.push({ mint: WSOL, raw: f.sol, decimals: 9 })
  for (const c of f.tokens) {
    const fee = f.feeInTokens.find((x) => x.mint === c.mint)
    const raw = fee && c.raw < 0n ? c.raw + fee.raw : c.raw
    if (raw !== 0n) assets.push({ ...c, raw })
  }
  const ins = assets.filter((c) => c.raw > 0n)
  const outs = assets.filter((c) => c.raw < 0n)

  const app = f.apps[0]
  const named = appLabel(app)
  const from = f.receivedFrom[0] ?? null
  const solThen = f.time != null ? look.then(WSOL, f.time)?.inr ?? null : null
  const feeLamports = f.fee + f.tips
  const fee = feeLamports > 0 ? { sol: feeLamports / LAMPORTS, inr: solThen != null ? (feeLamports / LAMPORTS) * solThen : null } : null

  const story: Story = {
    sig: f.sig,
    time: f.time,
    ok: f.ok,
    kind: 'other',
    sentence: '',
    extra: [],
    money: null,
    tag: 'fine',
    tagText: 'Nothing to do.',
    tagWhy: '',
    fee,
    app: named,
    from,
    to: f.sentTo[0] ?? null,
    backNow: 0,
    flags: [],
  }

  const tinyIncoming =
    !f.walletSigned &&
    ((ins.length === 0 && f.sol > 0n && f.sol < DUST_LAMPORTS) ||
      (ins.length > 0 && outs.length === 0 && ins.every((c) => (c.mint === WSOL ? c.raw < DUST_LAMPORTS : (value(c).now ?? Infinity) < 1))))

  if (!f.ok) {
    story.kind = 'failed'
    const what = named && TRADING.test(named) ? 'swap' : 'transaction'
    story.sentence = `This ${what} failed because ${FAIL[f.failReason ?? 'other']}. Nothing moved.`
    story.tagWhy = f.fee > 0 ? 'You only paid the network fee.' : 'You paid nothing for it.'
  } else if (tinyIncoming) {
    story.kind = 'dust'
    const what = ins.length ? join(ins.map(amount)) : `${sol(f.sol)} SOL`
    story.sentence = `Someone sent you a tiny amount, ${what}${from ? `, from ${short(from)}` : ''}.`
    story.tag = 'careful'
    story.tagText = 'Careful: this is look-alike spam.'
    story.tagWhy = "Its address is made to look like one you know. Never copy an address from your history."
  } else if (ins.length && outs.length) {
    story.kind = 'swap'
    story.sentence = `You swapped ${join(outs.map(amount))} for ${join(ins.map(amount))}${named ? ` on ${named}` : ''}.`
    const main = ins.reduce((a, b) => ((value(b).then ?? 0) > (value(a).then ?? 0) ? b : a))
    const v = value(main)
    story.money = { label: `${symbol(main.mint)} you got`, ...v }
  } else if (outs.length) {
    story.kind = 'send'
    const to = f.sentTo.length === 1 ? ` to ${short(f.sentTo[0])}` : f.sentTo.length > 1 ? ` to ${f.sentTo.length} addresses` : ''
    story.sentence = `You sent ${join(outs.map(amount))}${to}.`
    const main = outs[0]
    story.money = { label: `${symbol(main.mint)} you sent`, ...value(main) }
  } else if (ins.length) {
    const spam = ins.filter((c) => junk(c.mint))
    if (spam.length === ins.length) {
      story.kind = 'spam'
      story.sentence = `Someone sent you ${join(ins.map(amount))}. It has no real buyers, so it's worth nothing.`
      story.tag = 'careful'
      const ad = ins.some((c) => AD.test(name(c.mint) + ' ' + symbol(c.mint)))
      story.tagText = 'Careful: ignore it.'
      story.tagWhy = ad
        ? "Its name points you to a website. That site is a trap that empties wallets. Don't open it."
        : "Spam tokens like this lead to fake websites. Don't open any link in its name."
    } else {
      story.kind = 'receive'
      story.sentence = `You received ${join(ins.map(amount))}${from ? ` from ${short(from)}` : ''}.`
      const main = ins.find((c) => !junk(c.mint)) ?? ins[0]
      story.money = { label: `${symbol(main.mint)} you got`, ...value(main) }
    }
  } else if (f.sol > 0n && f.sol < 1000n && !f.walletSigned) {
    story.kind = 'dust'
    story.sentence = `Someone sent you a tiny amount, ${sol(f.sol)} SOL${from ? `, from ${short(from)}` : ''}.`
    story.tag = 'careful'
    story.tagText = 'Careful: this is look-alike spam.'
    story.tagWhy = "Its address is made to look like one you know. Never copy an address from your history."
  } else if (f.closed.some((c) => c.to === f.wallet)) {
    story.kind = 'close'
    const back = f.closed.filter((c) => c.to === f.wallet)
    const total = back.reduce((s, c) => s + c.rent, 0)
    const crumbs = f.burned.length > 0
    story.sentence =
      back.length === 1
        ? `${crumbs ? 'Your' : 'An empty'} ${accountName(back[0].mint)} account was closed. ${sol(total)} SOL of rent came back to you.`
        : `${back.length} ${crumbs ? '' : 'empty '}token accounts were closed. ${sol(total)} SOL of rent came back to you.`
    story.money = { label: 'Rent that came back', ...value({ mint: WSOL, raw: BigInt(total), decimals: 9 }) }
    story.tagWhy = 'You already got it back.'
  } else if (f.excessBack > 0) {
    story.kind = 'reclaim'
    story.sentence = `Extra rent came back from your token accounts: ${sol(f.excessBack)} SOL.`
    story.money = { label: 'Rent that came back', ...value({ mint: WSOL, raw: BigInt(f.excessBack), decimals: 9 }) }
    story.tagWhy = 'You already got it back.'
  } else if (f.opened.length) {
    story.kind = 'open'
  } else if (f.appDeposits > 0) {
    story.kind = 'deposit'
    story.sentence = `You put ${sol(f.appDeposits)} SOL into an account ${named ?? 'an app'} opened. Apps usually give it back when that account closes.`
    story.money = { label: 'Deposit', ...value({ mint: WSOL, raw: BigInt(f.appDeposits), decimals: 9 }) }
  } else if (f.fee > 0 || f.walletSigned) {
    story.kind = 'fee'
    story.sentence = `You used ${named ?? 'an app'}. Nothing moved except the network fee.`
  } else if (named === 'Compressed NFT' && !f.walletSigned) {
    // free nfts dropped into wallets are nearly always bait for a fake claim site
    story.kind = 'spam'
    story.sentence = 'Someone sent you a free NFT. Almost all of these are spam.'
    story.tag = 'careful'
    story.tagText = 'Careful: ignore it.'
    story.tagWhy = "Free NFTs like this usually point to a fake 'claim' website that empties wallets. Don't open links in it."
  } else {
    story.kind = 'other'
    story.sentence = named
      ? `${named} did something that touched your wallet, but nothing moved in or out.`
      : 'An app touched your wallet, but nothing moved in or out.'
  }

  if (f.burned.length && f.ok) {
    const crumbs = join(f.burned.map((c) => amount({ ...c, raw: -c.raw })))
    story.extra.push(`Its last ${crumbs} was burned first, because an account only closes when it is empty.`)
  }
  if (f.feeInTokens.length && f.ok) {
    story.extra.push(`The app that paid the network fee for you took ${join(f.feeInTokens.map((c) => amount({ ...c, raw: -c.raw })))} for it.`)
  }

  // accounts opened along the way hold rent, and sometimes it can come back now
  const opened = f.opened.filter((o) => o.mint !== WSOL || o.rent > 0)
  if (opened.length) {
    const rent = opened.reduce((s, o) => s + o.rent, 0)
    const payer = opened[0].paidBy
    const who = payer === f.wallet ? '' : payer ? ` (${short(payer)} paid it)` : ''
    const line =
      opened.length === 1
        ? `A new ${accountName(opened[0].mint)} account was opened in your wallet, holding ${sol(rent)} SOL as rent${who}.`
        : `${opened.length} new token accounts were opened in your wallet, holding ${sol(rent)} SOL as rent${who}.`
    if (story.kind === 'open') {
      story.sentence = line
      story.money = { label: 'Rent held', ...value({ mint: WSOL, raw: BigInt(rent), decimals: 9 }) }
    } else if (story.kind !== 'spam' && story.kind !== 'dust' && story.kind !== 'failed') {
      story.extra.push(line)
    }
  }
  if (story.kind !== 'close' && f.closed.some((c) => c.to === f.wallet)) {
    const back = f.closed.filter((c) => c.to === f.wallet).reduce((s, c) => s + c.rent, 0)
    story.extra.push(`An empty account was closed too, and ${sol(back)} SOL of rent came back.`)
  }

  const fakes = [...new Set(f.tokens.map((c) => fakeOf(c.mint)).filter((x): x is string => !!x))]
  if (fakes.length && f.ok) {
    story.flags.push(...fakes.map((x) => 'impostor:' + x))
    story.tag = 'careful'
    story.tagText = `Careful: this is not real ${fakes.join(' or ')}.`
    story.tagWhy = `Its name copies ${fakes.join(' and ')}, but the real one has a single official address on Solana and this isn't it. Nobody will pay real money for it.`
    story.money = null
  }

  for (const o of f.opened) story.backNow += look.reclaimable(o.account) ?? 0
  if (story.backNow > 0 && story.tag !== 'careful') {
    const inr = look.now(WSOL)
    story.tag = 'back'
    story.tagText = `Money you can get back: ${inr != null ? fmtInr((story.backNow / LAMPORTS) * inr) : `${sol(story.backNow)} SOL`}`
    story.tagWhy = 'That account still holds rent you can take back.'
  }
  return story
}

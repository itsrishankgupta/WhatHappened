// add a wallet once, get a plain message each time money moves. telegram or browser. read-only
import { PublicKey } from '@solana/web3.js'
import { explainTx, looksLike } from './explain.ts'
import { short, type Story } from './describe.ts'
import { extractFacts } from './facts.ts'
import { copies, judge, paidHistory, recentPaid } from './before.ts'
import { getSignatures, getTx, rpc, type Env } from './rpc.ts'
import { sendPush, type PushEnv, type PushSub } from './push.ts'
import { TOKEN_2022, TOKEN_PROGRAM } from './programs.ts'
import { COINS } from '../site/js/coins.js'
import { curForLocale, money, okCur } from '../site/js/money.js'

export type Store = {
  get(key: string): Promise<string | null>
  put(key: string, value: string): Promise<void>
  delete(key: string): Promise<void>
  many?(keys: string[]): Promise<(string | null)[]>
  once?(key: string, seconds: number): Promise<boolean> // true the first time only
}
// whoever listens to the chain for us: a websocket at home, a helius webhook when hosted
export type Hooks = { add(addresses: string[]): Promise<void>; remove(addresses: string[]): Promise<void> }

export type WatchEnv = Env &
  PushEnv & {
    TELEGRAM_BOT_TOKEN?: string
    TELEGRAM_SECRET?: string // checked on every telegram update
    HELIUS_HOOK_SECRET?: string // checked on every helius delivery
    HELIUS_WEBHOOK_ID?: string
    SITE_URL?: string
    WATCH?: Store
  }

type Person = { cur: string; wallets: string[]; push?: PushSub }
export type Note = { title: string; body: string; url: string; tone: 'fine' | 'careful'; quiet: boolean }

const ADDR = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/
const DOLLARS = new Set(Object.values(COINS))
const MAX_WALLETS = 3
const MAX_ACCOUNTS = 150

const parse = <T>(s: string | null, fallback: T): T => {
  try {
    return s ? (JSON.parse(s) as T) : fallback
  } catch {
    return fallback
  }
}

// works locally without a real kv
export function memoryStore(): Store {
  const m = new Map<string, string>()
  return { get: async (k) => m.get(k) ?? null, put: async (k, v) => void m.set(k, v), delete: async (k) => void m.delete(k) }
}

async function telegram(env: WatchEnv, method: string, body: unknown) {
  if (!env.TELEGRAM_BOT_TOKEN) {
    console.log('[telegram dry run]', method, JSON.stringify(body))
    return null
  }
  const r = await fetch(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/${method}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
  return r.json().catch(() => null)
}

const html = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
const say = (env: WatchEnv, chat: number, text: string, quiet = false) =>
  telegram(env, 'sendMessage', { chat_id: chat, text, parse_mode: 'HTML', disable_web_page_preview: true, disable_notification: quiet })

const noDot = (s: string) => s.replace(/\.$/, '')

// the history line under a payment. null when we couldn't tell
export type PaidBefore = { verdict: 'fake'; real: string } | { verdict: 'paid'; times: number } | { verdict: 'first' } | null

// null = not worth a buzz. it's still in the wallet's list
export function compose(s: Story, ctx: { wallet: string; site: string; cur: string; before?: PaidBefore }): Note | null {
  const url = `${ctx.site}/tx/${s.sig}?as=${ctx.wallet}`
  const worth = s.money?.now != null ? `Worth ${money(s.money.now, ctx.cur)}.` : ''
  const note = (title: string, body: (string | false | undefined)[], more: Partial<Note> = {}): Note => ({ title, body: body.filter(Boolean).join(' '), url, tone: 'fine', quiet: false, ...more })
  const twin = s.flags.find((f) => f.startsWith('lookalike:'))?.slice(10)

  if (twin && s.from)
    return note(`Careful: a fake copy of ${short(twin)} just showed up`, [`It sent you a crumb so you copy its address by mistake. Don't copy any address from your history.`], { tone: 'careful' })
  if (s.flags.some((f) => f.startsWith('impostor:'))) return note(noDot(s.tagText), [s.sentence, 'Ignore it, nobody pays real money for it.'], { tone: 'careful' })
  if (s.kind === 'failed') {
    const why = s.sentence.match(/failed because (.+?)\. Nothing/)?.[1]
    return note("That didn't go through. Your money is safe", [why && `Reason: ${why}.`, s.fee ? 'Only the small network fee was taken.' : '', 'You can try again.'])
  }
  if (s.kind === 'send') {
    const b = ctx.before
    if (b?.verdict === 'fake') return note('Careful: you just paid a fake copy', [`You usually pay ${short(b.real)}. This went to ${short(s.to ?? '')}, which only looks like it. It can't be pulled back. Don't pay it again.`], { tone: 'careful' })
    const known = b?.verdict === 'paid' ? `You've paid this address ${b.times === 1 ? 'once' : `${b.times} times`} before.` : b?.verdict === 'first' ? "It's your first payment to this address." : ''
    return note(noDot(s.sentence), ['It arrived.', worth, known])
  }
  if (s.kind === 'receive') return note(noDot(s.sentence), [worth, 'Nothing to do.'])
  if (s.kind === 'swap') return note(noDot(s.sentence), [worth, 'Nothing to do.'])
  if (s.kind === 'spam') return note('Ignore this: spam coin', [s.sentence, "Don't open any link in its name."], { tone: 'careful', quiet: true })
  if (s.kind === 'close' || s.kind === 'reclaim' || s.kind === 'deposit') return note(noDot(s.sentence), [], { quiet: true })
  return null // crumbs from strangers, app plumbing
}

// dollar coins first, then whatever the wallet holds, then the empty ones
async function tokenAccounts(env: Env, owner: string): Promise<string[]> {
  type Row = { pubkey: string; account: { data: [string, string] } }
  const lists = await Promise.all(
    [TOKEN_PROGRAM, TOKEN_2022].map((programId) =>
      rpc<{ value: Row[] }>(env, 'getTokenAccountsByOwner', [owner, { programId }, { encoding: 'base64', dataSlice: { offset: 0, length: 72 }, commitment: 'confirmed' }]).catch(() => ({ value: [] as Row[] })),
    ),
  )
  const rank = (r: Row) => {
    const d = Buffer.from(r.account.data[0], 'base64')
    if (DOLLARS.has(new PublicKey(d.subarray(0, 32)).toBase58())) return 0
    return d.readBigUInt64LE(64) > 0n ? 1 : 2
  }
  return lists
    .flatMap((l) => l.value.map((v) => ({ key: v.pubkey, rank: rank(v) })))
    .sort((x, y) => x.rank - y.rank)
    .map((x) => x.key)
    .slice(0, MAX_ACCOUNTS)
}

export class WatchError extends Error {}

// someone paying you usdc doesn't mention your wallet at all, only your usdc account.
// so we listen to the wallet and every token account it has
export async function addWatch(env: WatchEnv, hooks: Hooks, who: string, wallet: string, opts: { cur: string; push?: PushSub }) {
  const store = env.WATCH!
  const p = parse<Person>(await store.get(`who:${who}`), { cur: opts.cur, wallets: [] })
  p.cur = opts.cur
  if (opts.push) p.push = opts.push
  if (!p.wallets.includes(wallet)) {
    if (p.wallets.length >= MAX_WALLETS) throw new WatchError(`You already get messages for ${MAX_WALLETS} wallets. Stop one first.`)
    const sigs = await getSignatures(env, wallet, 100)
    const span = sigs.length === 100 ? (sigs[0].blockTime ?? 0) - (sigs[99].blockTime ?? 0) : Infinity
    if (span < 6 * 3600) throw new WatchError('This wallet moves too often for messages. It looks like a bot or an exchange.')
    p.wallets.push(wallet)
  }
  await store.put(`who:${who}`, JSON.stringify(p))
  const watchers = parse<string[]>(await store.get(`wallet:${wallet}`), [])
  if (!watchers.includes(who)) await store.put(`wallet:${wallet}`, JSON.stringify([...watchers, who]))
  const all = [wallet, ...(await tokenAccounts(env, wallet))]
  await store.put(`accounts:${wallet}`, JSON.stringify(all))
  await hooks.add(all)
}

export async function dropWatch(env: WatchEnv, hooks: Hooks, who: string, only?: string) {
  const store = env.WATCH!
  const p = parse<Person | null>(await store.get(`who:${who}`), null)
  if (!p) return
  for (const w of p.wallets.filter((x) => !only || x === only)) {
    const left = parse<string[]>(await store.get(`wallet:${w}`), []).filter((x) => x !== who)
    if (left.length) await store.put(`wallet:${w}`, JSON.stringify(left))
    else {
      await hooks.remove(parse<string[]>(await store.get(`accounts:${w}`), [w]))
      await store.delete(`wallet:${w}`)
      await store.delete(`accounts:${w}`)
    }
  }
  const rest = only ? p.wallets.filter((x) => x !== only) : []
  if (rest.length) await store.put(`who:${who}`, JSON.stringify({ ...p, wallets: rest }))
  else await store.delete(`who:${who}`)
}

export async function watching(env: WatchEnv, who: string): Promise<string[]> {
  return parse<Person>(await env.WATCH!.get(`who:${who}`), { cur: 'usd', wallets: [] }).wallets
}

async function send(env: WatchEnv, hooks: Hooks, who: string, p: Person, note: Note) {
  if (who.startsWith('tg:')) {
    await say(env, Number(who.slice(3)), `<b>${html(note.title)}</b>\n${html(note.body)}\n\n<a href="${html(note.url)}">See it</a>`, note.quiet)
  } else if (p.push) {
    if (note.quiet) return
    const alive = await sendPush(env, p.push, note)
    if (!alive) await dropWatch(env, hooks, who)
  }
}

export async function noteFor(env: WatchEnv, sig: string, wallet: string, cur: string, tx = undefined as Awaited<ReturnType<typeof getTx>> | undefined): Promise<Note | null> {
  const r = await explainTx(env, sig, { as: wallet, cur, tx: tx ?? undefined })
  const s = r.story
  let before: PaidBefore = null
  if (s.kind === 'dust' && s.from && !s.flags.length) {
    // a fake can land 4 seconds after you pay, so ask the chain who you just paid
    const twin = (await recentPaid(env, wallet)).find((p) => looksLike(p.to, s.from!))
    if (twin) s.flags.push('lookalike:' + twin.to)
  } else if (s.kind === 'send' && s.to) {
    const h = await paidHistory(env, wallet).catch(() => null)
    const older = h?.rows.filter((x) => x.time < (s.time ?? Infinity) - 1)
    const j = older && judge(older, s.to)
    if (j?.verdict === 'fake' && copies(j.real, s.to)) before = { verdict: 'fake', real: j.real }
    else if (j?.verdict === 'paid') before = { verdict: 'paid', times: j.hits.length }
    else if (h?.complete) before = { verdict: 'first' }
  }
  return compose(s, { wallet, site: env.SITE_URL ?? '', cur, before })
}

// the same payment can reach us twice (wallet and token account, or a webhook retry)
const done = new Map<string, number>()
function firstTime(key: string) {
  const now = Date.now()
  if (done.size > 2000) for (const [k, t] of done) if (now - t > 600_000) done.delete(k)
  if (done.has(key)) return false
  done.set(key, now)
  return true
}

// a transaction touched something we listen to
export async function deliver(env: WatchEnv, hooks: Hooks, sig: string) {
  if (!env.WATCH) return 0
  let tx = await getTx(env, sig).catch(() => null)
  for (let i = 0; !tx && i < 10; i++) {
    await new Promise((r) => setTimeout(r, 300))
    tx = await getTx(env, sig).catch(() => null)
  }
  if (!tx?.meta) return 0
  const keys = tx.transaction.message.accountKeys
  const touched = new Set<string>(keys.map((k) => k.pubkey))
  const balances = [...(tx.meta.preTokenBalances ?? []), ...(tx.meta.postTokenBalances ?? [])]
  for (const b of balances) if (b.owner) touched.add(b.owner)
  let sent = 0
  const all = [...touched]
  const store = env.WATCH
  const lists = await (store.many ? store.many(all.map((a) => `wallet:${a}`)) : Promise.all(all.map((a) => store.get(`wallet:${a}`))))
  for (const [i, wallet] of all.entries()) {
    const watchers = parse<string[]>(lists[i], [])
    if (!watchers.length || !firstTime(`${sig}|${wallet}`)) continue
    // two servers can get the same delivery, only one should speak
    if (store.once && !(await store.once(`sent:${sig}:${wallet}`, 3600))) continue
    // a new token account opened? listen to that one too
    const known = parse<string[]>(await env.WATCH.get(`accounts:${wallet}`), [])
    const fresh = [...new Set(balances.filter((b) => b.owner === wallet).map((b) => keys[b.accountIndex].pubkey))].filter((a) => !known.includes(a))
    if (fresh.length && known.length < MAX_ACCOUNTS) {
      await env.WATCH.put(`accounts:${wallet}`, JSON.stringify([...known, ...fresh]))
      await hooks.add(fresh)
    }
    const people = await Promise.all(watchers.map(async (who) => ({ who, p: parse<Person | null>(await env.WATCH!.get(`who:${who}`), null) })))
    const notes = new Map<string, Promise<Note | null>>()
    for (const { who, p } of people) {
      if (!p) continue
      if (!notes.has(p.cur)) notes.set(p.cur, noteFor(env, sig, wallet, p.cur, tx))
      const note = await notes.get(p.cur)!.catch((e) => (console.error('note', e), null))
      if (!note) continue
      await send(env, hooks, who, p, note)
      sent++
    }
  }
  return sent
}

// what the last payment would have looked like, so people see a real message right away
export async function lastNote(env: WatchEnv, wallet: string, cur: string): Promise<Note | null> {
  for (const s of (await getSignatures(env, wallet, 8)).slice(0, 8)) {
    const tx = await getTx(env, s.signature).catch(() => null)
    if (!tx?.meta) continue
    const f = extractFacts(tx, wallet)
    if (!f.ok || (!f.sentTo.length && !f.receivedFrom.length && !f.tokens.length)) continue
    const note = await noteFor(env, s.signature, wallet, cur, tx).catch(() => null)
    if (note && !note.quiet) return note
  }
  return null
}

// telegram updates: /start, /start <address>, /start <address>_inr, a pasted address, /list, /stop
export async function onTelegram(env: WatchEnv, hooks: Hooks, update: any) {
  const msg = update?.message
  const chat: number | undefined = msg?.chat?.id
  const text: string = (msg?.text ?? '').trim()
  if (!chat || !text || !env.WATCH) return
  const who = `tg:${chat}`
  const [cmd, arg = ''] = text.split(/\s+/, 2)
  const [maybe, curArg] = (cmd === '/start' ? arg : text).split('_')

  if (ADDR.test(maybe)) {
    const cur = curArg ? okCur(curArg) : curForLocale(msg.from?.language_code)
    try {
      await addWatch(env, hooks, who, maybe, { cur })
    } catch (e) {
      return say(env, chat, e instanceof WatchError ? e.message : "I couldn't read that wallet just now. Try again in a minute.")
    }
    await say(env, chat, `<b>Done. I'm watching ${short(maybe)}.</b>\nGive me a minute to start. After that, you'll hear it here in plain words each time money moves. I can only read, never move your money.`)
    const last = await lastNote(env, maybe, cur).catch(() => null)
    if (last) await say(env, chat, `Your last one would have looked like this:\n\n<b>${html(last.title)}</b>\n${html(last.body)}`, true)
    return
  }
  if (cmd === '/stop') {
    await dropWatch(env, hooks, who)
    return say(env, chat, 'Stopped. No more messages.')
  }
  if (cmd === '/list') {
    const mine = await watching(env, who)
    return say(env, chat, mine.length ? `Watching ${mine.map(short).join(', ')}` : 'Not watching any wallet yet. Send me your Solana address.')
  }
  return say(env, chat, '<b>Send me your Solana wallet address.</b>\nI will message you in plain words each time money moves. I can only read, and I will never ask for your recovery phrase.')
}

// a helius delivery: one or more transactions touching what we listen to
export async function onHelius(env: WatchEnv, hooks: Hooks, body: unknown) {
  let sent = 0
  for (const item of (Array.isArray(body) ? body : [body]) as any[]) {
    const sig: string | undefined = item?.signature ?? item?.transaction?.signatures?.[0]
    if (sig) sent += await deliver(env, hooks, sig)
  }
  return sent
}

// hosted: helius calls us, so keep its address list in step with who is watching
export function heliusHooks(env: WatchEnv): Hooks {
  const key = env.HELIUS_RPC_URL?.match(/api-key=([A-Za-z0-9-]+)/)?.[1]
  const id = env.HELIUS_WEBHOOK_ID
  const url = `https://api-mainnet.helius-rpc.com/v0/webhooks/${id}?api-key=${key}`
  async function edit(change: (list: Set<string>) => void) {
    if (!key || !id) return console.log('[helius dry run] no webhook id yet')
    const w = await (await fetch(url)).json()
    const list = new Set<string>(w.accountAddresses ?? [])
    change(list)
    const body = { webhookURL: w.webhookURL, transactionTypes: w.transactionTypes, webhookType: w.webhookType, authHeader: w.authHeader, accountAddresses: [...list] }
    const r = await fetch(url, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
    if (!r.ok) throw new Error(`helius webhook ${r.status}`)
  }
  return { add: (xs) => edit((l) => xs.forEach((x) => l.add(x))), remove: (xs) => edit((l) => xs.forEach((x) => l.delete(x))) }
}

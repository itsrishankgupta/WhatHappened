// telegram watch: someone sends the bot a wallet address, helius tells us when that wallet
// has a new transaction, we explain it and send one plain message. read-only, never signs.
import { explainTx } from './explain.ts'
import { fmtInr, short, type Story } from './describe.ts'
import { getTx, type Env } from './rpc.ts'

export type Store = {
  get(key: string): Promise<string | null>
  put(key: string, value: string): Promise<void>
  delete(key: string): Promise<void>
}

export type WatchEnv = Env & {
  TELEGRAM_BOT_TOKEN?: string
  TELEGRAM_SECRET?: string // checked on every telegram update
  HELIUS_HOOK_SECRET?: string // checked on every helius delivery
  HELIUS_WEBHOOK_ID?: string
  SITE_URL?: string
  WATCH?: Store
}

const ADDR = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/
const MAX_PER_CHAT = 3

const json = <T>(s: string | null, fallback: T): T => {
  try {
    return s ? (JSON.parse(s) as T) : fallback
  } catch {
    return fallback
  }
}

// works locally without a real kv
export function memoryStore(): Store {
  const m = new Map<string, string>()
  return {
    get: async (k) => m.get(k) ?? null,
    put: async (k, v) => void m.set(k, v),
    delete: async (k) => void m.delete(k),
  }
}

async function telegram(env: WatchEnv, method: string, body: unknown) {
  if (!env.TELEGRAM_BOT_TOKEN) {
    console.log('[telegram dry run]', method, JSON.stringify(body))
    return null
  }
  const r = await fetch(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/${method}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
  return r.json().catch(() => null)
}

const say = (env: WatchEnv, chat: number, text: string) =>
  telegram(env, 'sendMessage', { chat_id: chat, text, parse_mode: 'HTML', disable_web_page_preview: true })

const html = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

// one message per transaction. careful first, because that's the one that can't wait
export function message(s: Story, wallet: string, site: string): string {
  const link = `${site}/tx/${s.sig}?as=${wallet}`
  const money = s.money && (s.money.then != null || s.money.now != null) ? `${s.money.label}: ${fmtInr(s.money.then)} then, ${fmtInr(s.money.now)} now.` : ''
  const lines =
    s.tag === 'careful'
      ? [`<b>${html(s.tagText)}</b>`, html(s.sentence), html(s.tagWhy)]
      : [`<b>${html(s.sentence)}</b>`, ...s.extra.map(html), html(money), `${html(s.tagText)}${s.tagWhy ? ' ' + html(s.tagWhy) : ''}`]
  return [...lines.filter(Boolean), '', `Wallet ${short(wallet)}. <a href="${link}">See it in WhatHappened</a>`].join('\n')
}

// telegram updates: /start, /start <address>, a pasted address, /list, /stop
export async function onTelegram(env: WatchEnv, update: any, hooks: { addAddress(a: string): Promise<void>; removeAddress(a: string): Promise<void> }) {
  const msg = update?.message
  const chat: number | undefined = msg?.chat?.id
  const text: string = (msg?.text ?? '').trim()
  if (!chat || !text || !env.WATCH) return
  const store = env.WATCH
  const mine = json<string[]>(await store.get(`chat:${chat}`), [])

  const [cmd, arg] = text.split(/\s+/, 2)
  const address = ADDR.test(text) ? text : cmd === '/start' && arg && ADDR.test(arg) ? arg : null

  if (address) {
    if (!mine.includes(address)) {
      if (mine.length >= MAX_PER_CHAT) return say(env, chat, `You're already watching ${MAX_PER_CHAT} wallets. Send /stop to clear them first.`)
      mine.push(address)
      await store.put(`chat:${chat}`, JSON.stringify(mine))
      const chats = json<number[]>(await store.get(`wallet:${address}`), [])
      if (!chats.includes(chat)) chats.push(chat)
      await store.put(`wallet:${address}`, JSON.stringify(chats))
      await hooks.addAddress(address)
    }
    return say(
      env,
      chat,
      [
        `<b>Watching ${short(address)}.</b>`,
        'Every time something happens in this wallet, I will tell you in plain words and rupees. If a fake copy of an address you paid shows up, you hear it first.',
        'I can only read. I can never move your money, and I will never ask for your recovery phrase.',
        `<a href="${env.SITE_URL ?? ''}/wallet/${address}">See this wallet now</a>`,
      ].join('\n\n'),
    )
  }
  if (cmd === '/stop') {
    for (const a of mine) {
      const chats = json<number[]>(await store.get(`wallet:${a}`), []).filter((c) => c !== chat)
      if (chats.length) await store.put(`wallet:${a}`, JSON.stringify(chats))
      else {
        await store.delete(`wallet:${a}`)
        await hooks.removeAddress(a)
      }
    }
    await store.delete(`chat:${chat}`)
    return say(env, chat, 'Stopped. I am not watching any wallet for you now.')
  }
  if (cmd === '/list') {
    return say(env, chat, mine.length ? `Watching: ${mine.map(short).join(', ')}` : 'Not watching any wallet yet. Send me a Solana wallet address.')
  }
  return say(
    env,
    chat,
    'Send me a Solana wallet address (it starts with letters and numbers, about 44 long). I will tell you in plain words, in rupees, every time something happens in it.\n\nRead-only: I can never move your money.',
  )
}

// a helius delivery: one or more transactions touching watched wallets
export async function onHelius(env: WatchEnv, body: unknown) {
  if (!env.WATCH) return { sent: 0 }
  const items = Array.isArray(body) ? body : [body]
  const site = env.SITE_URL ?? ''
  let sent = 0
  for (const item of items as any[]) {
    const sig: string | undefined = item?.signature ?? item?.transaction?.signatures?.[0]
    if (!sig) continue
    // read it back ourselves in the shape our explainer knows (jsonParsed)
    const tx = await getTx(env, sig).catch(() => null)
    if (!tx?.meta) continue
    const touched = new Set<string>(tx.transaction.message.accountKeys.map((k) => k.pubkey))
    for (const b of [...(tx.meta.preTokenBalances ?? []), ...(tx.meta.postTokenBalances ?? [])]) if (b.owner) touched.add(b.owner)
    for (const wallet of touched) {
      const chats = json<number[]>(await env.WATCH.get(`wallet:${wallet}`), [])
      if (!chats.length) continue
      const r = await explainTx(env, sig, wallet).catch(() => null)
      if (!r) continue
      const text = message(r.story, wallet, site)
      for (const chat of chats) {
        await say(env, chat, text)
        sent++
      }
    }
  }
  return { sent }
}

// helius webhook address list, kept in step with who is watching
export function heliusHooks(env: WatchEnv) {
  const key = env.HELIUS_RPC_URL?.match(/api-key=([A-Za-z0-9-]+)/)?.[1]
  const id = env.HELIUS_WEBHOOK_ID
  const url = (path: string) => `https://api-mainnet.helius-rpc.com/v0/webhooks${path}?api-key=${key}`
  async function edit(change: (list: string[]) => string[]) {
    if (!key || !id) return console.log('[helius dry run] no webhook id yet')
    const current = await (await fetch(url(`/${id}`))).json()
    const list = change(current.accountAddresses ?? [])
    await fetch(url(`/${id}`), {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ webhookURL: current.webhookURL, transactionTypes: current.transactionTypes, webhookType: current.webhookType, authHeader: current.authHeader, accountAddresses: list }),
    })
  }
  return {
    addAddress: (a: string) => edit((l) => (l.includes(a) ? l : [...l, a])),
    removeAddress: (a: string) => edit((l) => l.filter((x) => x !== a)),
  }
}

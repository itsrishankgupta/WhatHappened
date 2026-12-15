// http layer. same code runs on a worker or behind server/dev.ts
import { explainTx, explainWallet, NotFound } from './explain.ts'
import { short } from './describe.ts'
import { checkAddress, paidHistory } from './before.ts'
import { accepts } from './accepts.ts'
import { buildPayment, PayError, payStatus } from './pay.ts'
import { b64u, okSub } from './push.ts'
import { money, okCur } from '../site/js/money.js'
import { buildRentBack } from './rent.ts'
import { CgError } from './coingecko.ts'
import { RpcError, type Env } from './rpc.ts'
import { addWatch, dropWatch, heliusHooks, lastNote, onHelius, onTelegram, watching, WatchError, type Hooks, type WatchEnv } from './watch.ts'

type WorkerEnv = WatchEnv & { ASSETS?: { fetch: (r: Request) => Promise<Response> }; TELEGRAM_BOT_USERNAME?: string; HOOKS?: Hooks }
type Ctx = { waitUntil(p: Promise<unknown>): void }

const SIG = /^[1-9A-HJ-NP-Za-km-z]{64,90}$/
const SAMPLE = '5RZgGbVz7mg38AyRJSrJLPZxm2hqQiaVVrCddVFWwPCV'
const ADDR = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/

const json = (body: unknown, status = 200, maxAge = 0) =>
  new Response(JSON.stringify(body, (_k, v) => (typeof v === 'bigint' ? v.toString() : v)), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': maxAge ? `public, max-age=${maxAge}` : 'no-store',
    },
  })

// the same transaction is often asked twice in a row (link preview, then the page)
const recent = new Map<string, { until: number; value: Promise<Awaited<ReturnType<typeof explainTx>>> }>()
function explainCached(env: Env, sig: string, as: string | undefined, cur: string) {
  const key = `${sig}|${as ?? ''}|${cur}`
  const hit = recent.get(key)
  if (hit && hit.until > Date.now()) return hit.value
  const value = explainTx(env, sig, { as, cur })
  recent.set(key, { until: Date.now() + 120_000, value })
  value.catch(() => recent.delete(key))
  if (recent.size > 500) recent.delete(recent.keys().next().value!)
  return value
}

const attr = (s: string) => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;')
const withTimeout = <T,>(p: Promise<T>, ms: number) =>
  Promise.race([p, new Promise<never>((_, rej) => setTimeout(() => rej(new Error('slow')), ms))])

// fills the page title and link preview with the real sentence, for whatsapp, x and telegram
async function page(req: Request, url: URL, env: WorkerEnv): Promise<Response> {
  const base = await env.ASSETS!.fetch(new Request(new URL('/', url), req))
  let html = await base.text()
  let title: string | null = null
  let desc: string | null = null
  let image = '/img/og.png'
  const tx = url.pathname.match(/^\/tx\/([1-9A-HJ-NP-Za-km-z]{64,90})\/?$/)
  const wallet = url.pathname.match(/^\/wallet\/([1-9A-HJ-NP-Za-km-z]{32,44})\/?$/)
  if (tx) {
    const as = url.searchParams.get('as') ?? undefined
    const r = await withTimeout(explainCached(env, tx[1], as && ADDR.test(as) ? as : undefined, okCur(url.searchParams.get('cur'))), 6000).catch(() => null)
    if (r) {
      const s = r.story
      const m = s.money
      title = s.sentence
      desc = [m ? `${m.label}: ${money(m.then, r.cur)} then, ${money(m.now, r.cur)} now.` : '', s.tagText].filter(Boolean).join(' ')
      image = s.tag === 'careful' ? '/img/og-careful.png' : s.ok && s.kind === 'send' ? '/img/og-fine.png' : '/img/og.png'
    }
  } else if (wallet) {
    title = `What happened in wallet ${short(wallet[1])}`
    desc = 'Every payment in plain words, and what it was worth then and now.'
  }
  if (title) {
    html = html
      .replace(/<title>[^<]*<\/title>/, () => `<title>${attr(title!)}</title>`)
      .replace(/(<meta property="og:title" content=")[^"]*/, (_m, head) => head + attr(title!))
  }
  if (desc) {
    html = html
      .replace(/(<meta property="og:description" content=")[^"]*/, (_m, head) => head + attr(desc!))
      .replace(/(<meta name="description" content=")[^"]*/, (_m, head) => head + attr(desc!))
  }
  html = html
    .replace(/(<meta property="og:image" content=")[^"]*/, (_m, head) => head + `${url.origin}${image}`)
    .replace('</head>', () => `<meta property="og:url" content="${attr(url.href)}">\n</head>`)
  return new Response(html, { headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'public, max-age=300' } })
}

const hooksFor = (env: WorkerEnv) => env.HOOKS ?? heliusHooks(env)

// what the page sends: payments to build, and browsers that want messages
async function post(req: Request, url: URL, env: WorkerEnv): Promise<Response> {
  const b = (await req.json().catch(() => null)) as any
  if (!b) return json({ error: 'Bad request.' }, 400)
  try {
    if (url.pathname === '/api/pay') {
      if (![b.from, b.to].every((a) => typeof a === 'string' && ADDR.test(a)) || !(b.mint === 'SOL' || ADDR.test(b.mint)) || typeof b.amount !== 'string') return json({ error: 'Something is missing from this payment.' }, 400)
      if (b.from === b.to) return json({ error: "That's your own address." }, 400)
      // checked again here, so a payment to a fake can't be built by skipping the page
      const c = await checkAddress(env, b.to, b.from)
      if (['fake', 'spammer', 'coin', 'tokenaccount', 'app'].includes(c.verdict)) return json({ error: "This address didn't pass the check, so no payment was made.", verdict: c.verdict }, 409)
      return json(await buildPayment(env, b))
    }
    if (url.pathname === '/api/messages') {
      if (!env.WATCH) return json({ error: 'Messages are not set up on this server.' }, 503)
      if (!okSub(b.sub)) return json({ error: "This browser's notification details look wrong." }, 400)
      const who = 'web:' + b64u(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(b.sub.endpoint)))).slice(0, 32)
      if (b.stop) {
        await dropWatch(env, hooksFor(env), who)
        return json({ on: false })
      }
      if (typeof b.wallet !== 'string' || !ADDR.test(b.wallet)) return json({ error: "That doesn't look like a Solana address." }, 400)
      const cur = okCur(b.cur)
      if (b.again && (await watching(env, who)).includes(b.wallet)) return json({ on: true })
      await addWatch(env, hooksFor(env), who, b.wallet, { cur, push: { endpoint: b.sub.endpoint, keys: { p256dh: b.sub.keys.p256dh, auth: b.sub.keys.auth } } })
      return json({ on: true })
    }
    return json({ error: 'not found' }, 404)
  } catch (e) {
    if (e instanceof PayError || e instanceof WatchError) return json({ error: e.message }, 400)
    if (e instanceof RpcError) return json({ error: 'The Solana network did not answer. Try again in a moment.' }, 502)
    console.error(e)
    return json({ error: 'Something went wrong on our side.' }, 500)
  }
}

async function api(url: URL, env: WorkerEnv): Promise<Response> {
  const [, , kind, id, extra] = url.pathname.split('/')
  const cur = okCur(url.searchParams.get('cur'))
  try {
    if (kind === 'check' && id && ADDR.test(id)) {
      const wallet = url.searchParams.get('wallet') || undefined
      if (wallet && !ADDR.test(wallet)) return json({ error: 'Your wallet address looks wrong.' }, 400)
      const r = json(await checkAddress(env, id, wallet))
      // the two sample buttons ask the same thing every time, let the cdn answer
      if (wallet === SAMPLE) r.headers.set('cache-control', 'public, max-age=60, s-maxage=600, stale-while-revalidate=86400')
      return r
    }
    // the page asks for this as soon as it knows your wallet, so the first check is quick
    if (kind === 'warm' && id && ADDR.test(id)) return json({ payments: (await paidHistory(env, id)).rows.length })
    if (kind === 'last' && id && ADDR.test(id)) return json({ last: await lastNote(env, id, cur) })
    if (kind === 'accepts' && id && (id === 'SOL' || ADDR.test(id))) {
      const symbol = (url.searchParams.get('symbol') ?? '').replace(/[^A-Za-z0-9$]/g, '').slice(0, 12)
      return json({ exchanges: await accepts(id, symbol) }, 200, 600)
    }
    if (kind === 'status' && id && SIG.test(id)) return json(await payStatus(env, id))
    if (kind === 'tx' && id && SIG.test(id)) {
      const as = url.searchParams.get('as') ?? undefined
      if (as && !ADDR.test(as)) return json({ error: 'That wallet address looks wrong.' }, 400)
      return json(await explainCached(env, id, as, cur), 200, 120)
    }
    if (kind === 'wallet' && id && ADDR.test(id)) {
      const limit = Math.min(Math.max(Number(url.searchParams.get('limit') ?? 25) || 25, 5), 50)
      const before = url.searchParams.get('before') ?? undefined
      if (before && !SIG.test(before)) return json({ error: 'Bad page marker.' }, 400)
      return json(await explainWallet(env, id, { limit, before, cur }), 200, 60)
    }
    if (kind === 'rent' && id && ADDR.test(id) && !extra) {
      return json(await buildRentBack(env, id, cur))
    }
    // heard = last time the watcher called us
    if (kind === 'health') return json({ ok: true, rpc: env.HELIUS_RPC_URL ? 'helius' : 'public', coingecko: !!env.COINGECKO_API_KEY, heard: (await env.WATCH?.get('heard').catch(() => null)) ?? null })
    return json({ error: "That doesn't look like a Solana transaction or wallet address." }, 400)
  } catch (e) {
    if (e instanceof NotFound) return json({ error: e.message }, 404)
    if (e instanceof RpcError) return json({ error: 'The Solana network did not answer. Try again in a moment.', detail: e.message }, 502)
    if (e instanceof CgError) return json({ error: 'Prices are not available right now. Try again in a moment.', detail: e.message }, 502)
    console.error(e)
    return json({ error: 'Something went wrong on our side.' }, 500)
  }
}

// answer telegram and helius at once, do the work after
function later(ctx: Ctx | undefined, work: Promise<unknown>) {
  const safe = work.catch((e) => console.error('watch', e))
  if (ctx) ctx.waitUntil(safe)
  return new Response('ok')
}

export default {
  async fetch(req: Request, env: WorkerEnv, ctx?: Ctx): Promise<Response> {
    const url = new URL(req.url)
    if (req.method === 'POST' && url.pathname === '/tg') {
      if (!env.TELEGRAM_SECRET || req.headers.get('x-telegram-bot-api-secret-token') !== env.TELEGRAM_SECRET) return new Response('no', { status: 401 })
      const update = await req.json().catch(() => null)
      return later(ctx, onTelegram(env, hooksFor(env), update))
    }
    if (req.method === 'POST' && url.pathname === '/hook') {
      if (!env.HELIUS_HOOK_SECRET || req.headers.get('authorization') !== env.HELIUS_HOOK_SECRET) return new Response('no', { status: 401 })
      const body = await req.json().catch(() => null)
      return later(ctx, Promise.all([onHelius(env, hooksFor(env), body), env.WATCH?.put('heard', new Date().toISOString())]))
    }
    if (url.pathname === '/api/config') return json({ bot: env.TELEGRAM_BOT_USERNAME ?? null, push: env.WATCH && env.VAPID_PRIVATE_KEY ? env.VAPID_PUBLIC_KEY : null }, 200, 300)
    if (url.pathname.startsWith('/api/')) {
      if (req.method === 'POST') return post(req, url, env)
      if (req.method !== 'GET') return json({ error: 'GET only' }, 405)
      return api(url, env)
    }
    if (env.ASSETS) {
      // the page itself handles /tx/... and /wallet/..., the server only fills in the preview
      if (url.pathname === '/' || url.pathname === '/index.html' || /^\/(tx|wallet)\//.test(url.pathname) || url.pathname === '/after') return page(req, url, env)
      return env.ASSETS.fetch(req)
    }
    return new Response('not found', { status: 404 })
  },
}

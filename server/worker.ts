// http layer. same code runs on a worker or behind server/dev.ts
import { explainTx, explainWallet, NotFound } from './explain.ts'
import { fmtInr, short } from './describe.ts'
import { buildRentBack } from './rent.ts'
import { CgError } from './coingecko.ts'
import { RpcError, type Env } from './rpc.ts'
import { heliusHooks, onHelius, onTelegram, type WatchEnv } from './watch.ts'

type WorkerEnv = WatchEnv & { ASSETS?: { fetch: (r: Request) => Promise<Response> }; TELEGRAM_BOT_USERNAME?: string }
type Ctx = { waitUntil(p: Promise<unknown>): void }

const SIG = /^[1-9A-HJ-NP-Za-km-z]{64,90}$/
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
function explainCached(env: Env, sig: string, as?: string) {
  const key = `${sig}|${as ?? ''}`
  const hit = recent.get(key)
  if (hit && hit.until > Date.now()) return hit.value
  const value = explainTx(env, sig, as)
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
    const r = await withTimeout(explainCached(env, tx[1], as && ADDR.test(as) ? as : undefined), 6000).catch(() => null)
    if (r) {
      const s = r.story
      const m = s.money
      title = s.sentence
      desc = [m ? `${m.label}: ${fmtInr(m.then)} then, ${fmtInr(m.now)} now.` : '', s.tagText].filter(Boolean).join(' ')
      image = `/img/og-${s.tag}.png`
    }
  } else if (wallet) {
    title = `What happened in wallet ${short(wallet[1])}`
    desc = 'Every transaction in plain words, what it was worth in rupees then and now, and rent you can get back.'
  }
  if (title) {
    html = html
      .replace(/<title>[^<]*<\/title>/, `<title>${attr(title)} | WhatHappened</title>`)
      .replace(/(<meta property="og:title" content=")[^"]*/, `$1${attr(title)}`)
  }
  if (desc) {
    html = html
      .replace(/(<meta property="og:description" content=")[^"]*/, `$1${attr(desc)}`)
      .replace(/(<meta name="description" content=")[^"]*/, `$1${attr(desc)}`)
  }
  html = html
    .replace(/(<meta property="og:image" content=")[^"]*/, `$1${url.origin}${image}`)
    .replace('</head>', `<meta property="og:url" content="${attr(url.href)}">\n</head>`)
  return new Response(html, { headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'public, max-age=300' } })
}

async function api(url: URL, env: Env): Promise<Response> {
  const [, , kind, id, extra] = url.pathname.split('/')
  try {
    if (kind === 'tx' && id && SIG.test(id)) {
      const as = url.searchParams.get('as') ?? undefined
      if (as && !ADDR.test(as)) return json({ error: 'That wallet address looks wrong.' }, 400)
      return json(await explainCached(env, id, as), 200, 120)
    }
    if (kind === 'wallet' && id && ADDR.test(id)) {
      const limit = Math.min(Math.max(Number(url.searchParams.get('limit') ?? 25) || 25, 5), 50)
      const before = url.searchParams.get('before') ?? undefined
      if (before && !SIG.test(before)) return json({ error: 'Bad page marker.' }, 400)
      return json(await explainWallet(env, id, limit, before), 200, 60)
    }
    if (kind === 'rent' && id && ADDR.test(id) && !extra) {
      return json(await buildRentBack(env, id))
    }
    if (kind === 'health') return json({ ok: true, rpc: env.HELIUS_RPC_URL ? 'helius' : 'public', coingecko: !!env.COINGECKO_API_KEY })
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
      return later(ctx, onTelegram(env, update, heliusHooks(env)))
    }
    if (req.method === 'POST' && url.pathname === '/hook') {
      if (!env.HELIUS_HOOK_SECRET || req.headers.get('authorization') !== env.HELIUS_HOOK_SECRET) return new Response('no', { status: 401 })
      const body = await req.json().catch(() => null)
      return later(ctx, onHelius(env, body))
    }
    if (url.pathname === '/api/config') return json({ bot: env.TELEGRAM_BOT_USERNAME ?? null }, 200, 300)
    if (url.pathname.startsWith('/api/')) {
      if (req.method !== 'GET') return json({ error: 'GET only' }, 405)
      return api(url, env)
    }
    if (env.ASSETS) {
      // the page itself handles /tx/... and /wallet/..., the server only fills in the preview
      if (url.pathname === '/' || url.pathname === '/index.html' || /^\/(tx|wallet)\//.test(url.pathname)) return page(req, url, env)
      return env.ASSETS.fetch(req)
    }
    return new Response('not found', { status: 404 })
  },
}

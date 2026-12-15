// local run: npm run dev, then open http://localhost:8787
import { createServer } from 'node:http'
import { readFile } from 'node:fs/promises'
import { extname, join, normalize } from 'node:path'
import worker from './worker.ts'
import { deliver, memoryStore, onTelegram, type WatchEnv } from './watch.ts'
import { liveHooks } from './live.ts'

const PORT = Number(process.env.PORT ?? 8787)
const SITE = new URL('../site/', import.meta.url).pathname

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.json': 'application/json',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
}

const assets = {
  async fetch(req: Request) {
    let path = decodeURIComponent(new URL(req.url).pathname)
    if (path.endsWith('/')) path += 'index.html'
    const file = normalize(join(SITE, path))
    if (!file.startsWith(SITE)) return new Response('no', { status: 403 })
    try {
      const body = await readFile(file)
      return new Response(body, { headers: { 'content-type': TYPES[extname(file)] ?? 'application/octet-stream', 'cache-control': 'no-store' } })
    } catch {
      return new Response('not found', { status: 404 })
    }
  },
}

const pick = (...names: string[]) => Object.fromEntries(names.map((n) => [n, process.env[n]]))
const env: WatchEnv & { ASSETS: typeof assets } = {
  ...pick('HELIUS_RPC_URL', 'COINGECKO_API_KEY', 'COINGECKO_PLAN', 'TELEGRAM_BOT_TOKEN', 'TELEGRAM_BOT_USERNAME', 'TELEGRAM_SECRET', 'HELIUS_HOOK_SECRET', 'HELIUS_WEBHOOK_ID', 'VAPID_PUBLIC_KEY', 'VAPID_PRIVATE_KEY', 'VAPID_SUBJECT'),
  SITE_URL: process.env.SITE_URL ?? `http://localhost:${PORT}`,
  WATCH: memoryStore(),
  ASSETS: assets,
}
const hooks = liveHooks(env, (sig) => {
  const t = Date.now()
  deliver(env, hooks, sig)
    .then((n) => n && console.log(`${n} message${n > 1 ? 's' : ''} for ${sig.slice(0, 8)} in ${((Date.now() - t) / 1000).toFixed(1)}s`))
    .catch((e) => console.error('deliver', e))
})

// telegram can't call localhost, so ask it instead
async function poll() {
  const base = `https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}`
  let offset = 0
  for (;;) {
    const r: any = await fetch(`${base}/getUpdates?timeout=25&offset=${offset}`).then((x) => x.json()).catch(() => null)
    if (!r?.ok) await new Promise((x) => setTimeout(x, 3000))
    for (const u of r?.result ?? []) {
      offset = u.update_id + 1
      onTelegram(env, hooks, u).catch((e) => console.error('telegram', e))
    }
  }
}
if (env.TELEGRAM_BOT_TOKEN && !env.HELIUS_WEBHOOK_ID) poll()

createServer(async (req, res) => {
  const chunks: Buffer[] = []
  for await (const c of req) chunks.push(c as Buffer)
  const body = req.method === 'GET' || req.method === 'HEAD' ? undefined : Buffer.concat(chunks)
  const headers = new Headers()
  for (const [k, v] of Object.entries(req.headers)) if (typeof v === 'string') headers.set(k, v)
  const r = await worker.fetch(
    new Request(`http://localhost:${PORT}${req.url}`, { method: req.method, headers, body }),
    { ...env, HOOKS: hooks },
    { waitUntil: () => {} },
  )
  res.writeHead(r.status, Object.fromEntries(r.headers))
  res.end(Buffer.from(await r.arrayBuffer()))
}).listen(PORT, () => console.log(`whathappened on http://localhost:${PORT}`))

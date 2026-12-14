// local run: npm run dev, then open http://localhost:8787
import { createServer } from 'node:http'
import { readFile } from 'node:fs/promises'
import { extname, join, normalize } from 'node:path'
import worker from './worker.ts'
import { memoryStore } from './watch.ts'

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

const store = memoryStore()
const pending: Promise<unknown>[] = []

createServer(async (req, res) => {
  const chunks: Buffer[] = []
  for await (const c of req) chunks.push(c as Buffer)
  const body = req.method === 'GET' || req.method === 'HEAD' ? undefined : Buffer.concat(chunks)
  const headers = new Headers()
  for (const [k, v] of Object.entries(req.headers)) if (typeof v === 'string') headers.set(k, v)
  const r = await worker.fetch(
    new Request(`http://localhost:${PORT}${req.url}`, { method: req.method, headers, body }),
    {
      HELIUS_RPC_URL: process.env.HELIUS_RPC_URL,
      COINGECKO_API_KEY: process.env.COINGECKO_API_KEY,
      COINGECKO_PLAN: process.env.COINGECKO_PLAN,
      TELEGRAM_BOT_TOKEN: process.env.TELEGRAM_BOT_TOKEN,
      TELEGRAM_BOT_USERNAME: process.env.TELEGRAM_BOT_USERNAME,
      TELEGRAM_SECRET: process.env.TELEGRAM_SECRET,
      HELIUS_HOOK_SECRET: process.env.HELIUS_HOOK_SECRET,
      HELIUS_WEBHOOK_ID: process.env.HELIUS_WEBHOOK_ID,
      SITE_URL: process.env.SITE_URL ?? `http://localhost:${PORT}`,
      WATCH: store,
      ASSETS: assets,
    },
    { waitUntil: (p) => void pending.push(p) },
  )
  res.writeHead(r.status, Object.fromEntries(r.headers))
  res.end(Buffer.from(await r.arrayBuffer()))
}).listen(PORT, () => console.log(`whathappened on http://localhost:${PORT}`))

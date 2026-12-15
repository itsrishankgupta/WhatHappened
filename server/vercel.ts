// the same app behind a vercel function
import type { IncomingMessage, ServerResponse } from 'node:http'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import worker from './worker.ts'
import { memoryStore } from './watch.ts'
import { redisStore } from './redis.ts'

const e = process.env
const site = `https://${e.VERCEL_PROJECT_PRODUCTION_URL ?? e.VERCEL_URL}`
const env = {
  ...(e as Record<string, string | undefined>),
  SITE_URL: e.SITE_URL ?? site,
  WATCH: e.KV_REST_API_URL && e.KV_REST_API_TOKEN ? redisStore(e.KV_REST_API_URL, e.KV_REST_API_TOKEN) : memoryStore(),
  // only the page itself comes through here, every other file is served by vercel
  ASSETS: { fetch: async () => new Response(await readFile(join(process.cwd(), 'index.html')), { headers: { 'content-type': 'text/html; charset=utf-8' } }) },
}

// lets the function finish its work after it has answered telegram or helius
type Ctx = { waitUntil?: (p: Promise<unknown>) => void }
const context = (): Ctx => (globalThis as any)[Symbol.for('@vercel/request-context')]?.get?.() ?? {}

export default async function handler(req: IncomingMessage, res: ServerResponse) {
  const chunks: Buffer[] = []
  for await (const c of req) chunks.push(c as Buffer)
  const headers = new Headers()
  for (const [k, v] of Object.entries(req.headers)) if (typeof v === 'string') headers.set(k, v)
  const body = req.method === 'GET' || req.method === 'HEAD' ? undefined : Buffer.concat(chunks)
  const later: Promise<unknown>[] = []
  const wait = context().waitUntil
  const r = await worker.fetch(new Request(new URL(req.url ?? '/', site), { method: req.method, headers, body }), env, { waitUntil: (p) => void (wait ? wait(p) : later.push(p)) })
  // no way to run after the answer here? then answer last
  await Promise.all(later)
  res.writeHead(r.status, Object.fromEntries(r.headers))
  res.end(Buffer.from(await r.arrayBuffer()))
}

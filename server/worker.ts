// http layer. same code runs on a worker or behind server/dev.ts
import { explainTx, explainWallet, NotFound } from './explain.ts'
import { buildRentBack } from './rent.ts'
import { CgError } from './coingecko.ts'
import { RpcError, type Env } from './rpc.ts'

type WorkerEnv = Env & { ASSETS?: { fetch: (r: Request) => Promise<Response> } }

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

async function api(url: URL, env: Env): Promise<Response> {
  const [, , kind, id, extra] = url.pathname.split('/')
  try {
    if (kind === 'tx' && id && SIG.test(id)) {
      const as = url.searchParams.get('as') ?? undefined
      if (as && !ADDR.test(as)) return json({ error: 'That wallet address looks wrong.' }, 400)
      return json(await explainTx(env, id, as), 200, 120)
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

export default {
  async fetch(req: Request, env: WorkerEnv): Promise<Response> {
    const url = new URL(req.url)
    if (url.pathname.startsWith('/api/')) {
      if (req.method !== 'GET') return json({ error: 'GET only' }, 405)
      return api(url, env)
    }
    if (env.ASSETS) {
      // the page handles /tx/... and /wallet/... itself
      if (/^\/(tx|wallet)\//.test(url.pathname)) return env.ASSETS.fetch(new Request(new URL('/', url), req))
      return env.ASSETS.fetch(req)
    }
    return new Response('not found', { status: 404 })
  },
}

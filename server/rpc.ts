// tiny solana json-rpc client. helius if a key is set, public node if not
import type { RawTx } from './facts.ts'

export type Env = { HELIUS_RPC_URL?: string; COINGECKO_API_KEY?: string; COINGECKO_PLAN?: string }

const PUBLIC = 'https://api.mainnet-beta.solana.com'

// free plans allow ~10 requests a second, so keep a few in flight and retry 429s
let inFlight = 0
const queue: (() => void)[] = []
const MAX = 4
async function slot<T>(fn: () => Promise<T>): Promise<T> {
  if (inFlight >= MAX) await new Promise<void>((r) => queue.push(r))
  inFlight++
  try {
    return await fn()
  } finally {
    inFlight--
    queue.shift()?.()
  }
}

export class RpcError extends Error {}

export function rpcUrl(env: Env) {
  return env.HELIUS_RPC_URL || PUBLIC
}

export async function rpc<T>(env: Env, method: string, params: unknown[]): Promise<T> {
  const url = rpcUrl(env)
  for (let attempt = 0; ; attempt++) {
    const res = await slot(() =>
      fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
      }),
    )
    if ((res.status === 429 || res.status >= 500) && attempt < 4) {
      await new Promise((r) => setTimeout(r, 600 * (attempt + 1)))
      continue
    }
    const body = (await res.json().catch(() => null)) as { result?: T; error?: { message: string } } | null
    if (!body) throw new RpcError(`${method}: bad response (${res.status})`)
    if (body.error) {
      if (attempt < 4 && /rate|too many/i.test(body.error.message)) {
        await new Promise((r) => setTimeout(r, 600 * (attempt + 1)))
        continue
      }
      throw new RpcError(`${method}: ${body.error.message}`)
    }
    return body.result as T
  }
}

export function getTx(env: Env, sig: string) {
  return rpc<RawTx | null>(env, 'getTransaction', [
    sig,
    { encoding: 'jsonParsed', maxSupportedTransactionVersion: 0, commitment: 'confirmed' },
  ])
}

export type SigInfo = { signature: string; blockTime: number | null; err: unknown }

export function getSignatures(env: Env, address: string, limit: number, before?: string) {
  return rpc<SigInfo[]>(env, 'getSignaturesForAddress', [address, { limit, ...(before ? { before } : {}) }])
}

// run fn over items, a few at a time, keep order
export async function mapLimit<A, B>(items: A[], limit: number, fn: (a: A) => Promise<B>): Promise<B[]> {
  const out: B[] = new Array(items.length)
  let i = 0
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (i < items.length) {
        const k = i++
        out[k] = await fn(items[k])
      }
    }),
  )
  return out
}

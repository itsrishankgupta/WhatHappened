// the hosted store: redis over plain http (upstash), same three calls as the one in memory
import type { Store } from './watch.ts'

export function redisStore(url: string, token: string): Store {
  async function run<T>(...cmd: (string | number)[]): Promise<T> {
    const r = await fetch(url, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify(cmd) })
    const body = (await r.json().catch(() => null)) as { result?: T; error?: string } | null
    if (!r.ok || !body || body.error) throw new Error(`redis ${cmd[0]}: ${body?.error ?? r.status}`)
    return body.result as T
  }
  return {
    get: (k) => run<string | null>('GET', k),
    put: async (k, v) => void (await run('SET', k, v)),
    delete: async (k) => void (await run('DEL', k)),
    many: (ks) => run<(string | null)[]>('MGET', ...ks),
    once: async (k, seconds) => (await run<string | null>('SET', k, '1', 'NX', 'EX', seconds)) === 'OK',
  }
}

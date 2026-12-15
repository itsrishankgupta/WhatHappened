// listens to the chain over one websocket. for running at home, where helius can't call us
import { rpcUrl, type Env } from './rpc.ts'
import type { Hooks } from './watch.ts'

export function liveHooks(env: Env, onSig: (sig: string) => void): Hooks {
  const want = new Set<string>()
  const subOf = new Map<string, number>() // address -> subscription
  const asked = new Map<number, string>()
  let ws: WebSocket | null = null
  let id = 0
  let full = false
  let ping: ReturnType<typeof setInterval> | undefined

  const ask = (address: string) => {
    asked.set(++id, address)
    ws!.send(JSON.stringify({ jsonrpc: '2.0', id, method: 'logsSubscribe', params: [{ mentions: [address] }, { commitment: 'confirmed' }] }))
  }
  function open() {
    if (ws || !want.size) return
    ws = new WebSocket(rpcUrl(env).replace(/^http/, 'ws'))
    ws.onopen = () => {
      for (const a of want) ask(a)
      ping = setInterval(() => ws?.readyState === 1 && ws.send(JSON.stringify({ jsonrpc: '2.0', id: ++id, method: 'getHealth' })), 30_000)
    }
    ws.onmessage = (m) => {
      const d = JSON.parse(String(m.data))
      if (d.id && asked.has(d.id)) {
        if (typeof d.result === 'number') subOf.set(asked.get(d.id)!, d.result)
        else {
          // helius caps how many we can hold on one connection. the wallet itself always goes first
          want.delete(asked.get(d.id)!)
          if (!full) console.error(`live: listening to ${subOf.size} accounts, no room for more (${d.error?.message})`)
          full = true
        }
        asked.delete(d.id)
      }
      const sig = d.params?.result?.value?.signature
      if (sig) onSig(sig)
    }
    ws.onclose = () => {
      clearInterval(ping)
      ws = null
      subOf.clear()
      asked.clear()
      if (want.size) setTimeout(open, 1500)
    }
    ws.onerror = () => ws?.close()
  }
  return {
    async add(xs) {
      const fresh = xs.filter((x) => !want.has(x))
      fresh.forEach((x) => want.add(x))
      if (ws?.readyState === 1) fresh.forEach(ask)
      else open()
    },
    async remove(xs) {
      for (const x of xs) {
        want.delete(x)
        const sub = subOf.get(x)
        if (sub != null && ws?.readyState === 1) ws.send(JSON.stringify({ jsonrpc: '2.0', id: ++id, method: 'logsUnsubscribe', params: [sub] }))
        subOf.delete(x)
      }
      if (!want.size) ws?.close()
    },
  }
}

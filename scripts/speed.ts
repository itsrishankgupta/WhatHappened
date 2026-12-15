// how long from a real payment landing to our message being ready?
// listens to live transfers of the quieter dollar coins, explains each one, prints the delays
import { explainTx } from '../server/explain.ts'
import { getTx } from '../server/rpc.ts'

const env = { HELIUS_RPC_URL: process.env.HELIUS_RPC_URL, COINGECKO_API_KEY: process.env.COINGECKO_API_KEY }
const want = Number(process.argv[2] ?? 12)
const limit = Number(process.argv[3] ?? 90)
const MINTS = {
  PYUSD: '2b1kV6DkPAnxd5ixfnxCpjxmKwqjjaYmCZfHsFu24GXo',
  EURC: 'HzwqbKZw8HxMN6bF2yFZNrht3c2iXXzkKcFu7uBEDKtr',
  USDG: '2u1tszSeqZ3qBWF3uNGPFc8TzMk2tdiwknnRMWGWjGWH',
}
const ws = new WebSocket(env.HELIUS_RPC_URL!.replace('https', 'wss'))
type Row = { heard: number; read: number; ready: number }
const rows: Row[] = []
let busy = false
let heardAll = 0

const done = (code: number) => {
  if (rows.length) {
    const mid = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)].toFixed(1)
    const total = rows.map((r) => r.heard + r.ready)
    console.log(`n=${rows.length}. median: heard ${mid(rows.map((r) => r.heard))}s, total ${mid(total)}s. slowest ${Math.max(...total).toFixed(1)}s`)
  }
  console.log('events', heardAll)
  process.exit(code)
}

ws.onopen = () =>
  Object.values(MINTS).forEach((m, i) => ws.send(JSON.stringify({ jsonrpc: '2.0', id: i + 1, method: 'logsSubscribe', params: [{ mentions: [m] }, { commitment: 'confirmed' }] })))
ws.onclose = (e) => console.log('ws closed', e.code, e.reason)
ws.onmessage = async (m) => {
  const v = JSON.parse(String(m.data)).params?.result?.value
  if (!v) return
  heardAll++
  if (v.err || busy) return
  const logs: string[] = v.logs
  if (!logs.some((l) => /Instruction: Transfer/.test(l)) || logs.length > 20) return
  busy = true
  const heard = Date.now()
  let tries = 0
  let tx = await getTx(env, v.signature).catch(() => null)
  while (!tx && tries++ < 20) {
    await new Promise((r) => setTimeout(r, 200))
    tx = await getTx(env, v.signature).catch(() => null)
  }
  const read = Date.now()
  const r = await explainTx(env, v.signature).catch((e) => void console.log('explain', e.message))
  const ready = Date.now()
  if (tx?.blockTime && r) {
    const row = { heard: heard / 1000 - tx.blockTime, read: (read - heard) / 1000, ready: (ready - heard) / 1000 }
    rows.push(row)
    console.log(`heard ${row.heard.toFixed(1)}s after the block, read +${row.read.toFixed(2)}s (${tries} retries), ready +${row.ready.toFixed(2)}s  ${r.story.kind}`)
  }
  busy = false
  if (rows.length >= want) done(0)
}
setTimeout(() => done(1), limit * 1000)

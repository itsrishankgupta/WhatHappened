// does this exchange take this exact coin on solana? from each exchange's own public list.
// sending one they don't take can mean the money is stuck, or gone
type Row = { symbol: string; mint: string | null; open: boolean }
type Source = { name: string; url: string; read(body: any): Row[] }

const SOURCES: Source[] = [
  {
    name: 'Coinbase',
    url: 'https://api.exchange.coinbase.com/currencies',
    read: (body) =>
      body.flatMap((c: any) =>
        (c.supported_networks ?? [])
          .filter((n: any) => n.id === 'solana')
          .map((n: any) => ({ symbol: c.id, mint: n.contract_address || null, open: n.status === 'online' && c.status === 'online' })),
      ),
  },
  {
    name: 'Gate',
    url: 'https://api.gateio.ws/api/v4/spot/currencies',
    read: (body) =>
      body.flatMap((c: any) => (c.chains ?? []).filter((n: any) => /^SOL/i.test(n.name)).map((n: any) => ({ symbol: c.currency.split('_')[0], mint: n.addr || null, open: !n.deposit_disabled }))),
  },
  {
    name: 'HTX',
    url: 'https://api.huobi.pro/v2/reference/currencies',
    read: (body) =>
      (body.data ?? []).flatMap((c: any) =>
        (c.chains ?? [])
          .filter((n: any) => /sol/i.test(`${n.baseChain ?? ''} ${n.chain} ${n.displayName}`))
          .map((n: any) => ({ symbol: String(c.currency).toUpperCase(), mint: n.contractAddress || null, open: n.depositStatus === 'allowed' })),
      ),
  },
]

const HOUR = 3600_000
const cache = new Map<string, { at: number; rows: Promise<Row[]> }>()
function load(s: Source) {
  const hit = cache.get(s.name)
  if (hit && Date.now() - hit.at < HOUR) return hit.rows
  const rows = fetch(s.url, { signal: AbortSignal.timeout(9000), headers: { accept: 'application/json', 'user-agent': 'whathappened' } }).then(async (r) => {
    if (!r.ok) throw new Error(`${s.name} ${r.status}`)
    const list = s.read(await r.json())
    if (!list.length) throw new Error(`${s.name} sent an empty list`)
    return list
  })
  cache.set(s.name, { at: Date.now(), rows })
  rows.catch(() => cache.delete(s.name))
  return rows
}

export type Answer = 'yes' | 'no' | 'paused' | 'unknown'

export function answer(rows: Row[], mint: string, symbol: string): Answer {
  const sol = mint === 'SOL'
  // coinbase writes some addresses in lower case
  const same = rows.filter((r) => (sol ? r.symbol === 'SOL' : r.mint?.toLowerCase() === mint.toLowerCase()))
  if (same.length) return same.some((r) => r.open) ? 'yes' : 'paused'
  // listed under this name but with no address given, so we can't be sure
  if (rows.some((r) => r.symbol === symbol.toUpperCase() && !r.mint)) return 'unknown'
  return 'no'
}

export async function accepts(mint: string, symbol: string) {
  return Promise.all(
    SOURCES.map(async (s) => ({
      name: s.name,
      source: s.url,
      answer: await load(s).then((rows) => answer(rows, mint, symbol)).catch((): Answer => 'unknown'),
    })),
  )
}

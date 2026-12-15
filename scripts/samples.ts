// saves real results for the sample buttons, so they open even without api keys
// run: npm run samples
import { writeFile } from 'node:fs/promises'
import { explainTx, explainWallet } from '../server/explain.ts'
import { walletTransfers } from '../server/coingecko.ts'
import { noteFor } from '../server/watch.ts'

const env = { HELIUS_RPC_URL: process.env.HELIUS_RPC_URL, COINGECKO_API_KEY: process.env.COINGECKO_API_KEY }
const WALLET = '5RZgGbVz7mg38AyRJSrJLPZxm2hqQiaVVrCddVFWwPCV'
const TXS: [string, string | null][] = [
  ['4zGvx2JuHLdQq9NSmeK77sLk7xnxjR6RN4mS997crbVFZz2ExCt1Fzc744jNvpyEPAAQffeP4JCX9tWAFzMF2zQ4', null],
  ['3hVHxdemptRF55pJatBfCfcT4REABjAKWbY76sS5CGzSCD5B4TVcCKv5bbuUw2nZUQNrnig37nEYahbj8RBbcp1U', WALLET],
  ['45CUAiCKb5jHW5bx2RwqJSXB8VQ7ja8iHrBA4qQs9DdsY3d38Tppey6fNJU8sobJA98UkwUsDpkByXmFsPbSvQhb', null],
  ['36Vf36LTR7qbKj8GFkbN4gSktfytwzBtQsPsHGDobmvtspJhqLzjnFC7MrAyBRaaPbuiDGmCtZNPQdnTgrGHm85k', WALLET],
]

const items = []
for (const [sig, as] of TXS) {
  items.push({ api: `/api/tx/${sig}${as ? `?as=${as}` : ''}`, data: await explainTx(env, sig, { as: as ?? undefined }) })
  console.log('tx', sig.slice(0, 8), 'ok')
}
const w = await explainWallet(env, WALLET)
items.push({ api: `/api/wallet/${WALLET}`, data: w })
console.log('wallet ok', w.count, 'transactions')

// the real look-alike attack on 19 oct, straight from coingecko's wallet transfers
const caseFrom = Date.UTC(2026, 9, 19, 11, 55) / 1000
const { rows: transfers } = await walletTransfers(env, WALLET, caseFrom, caseFrom + 15 * 60)
const story = transfers.filter((t) => t.from.startsWith('CT6H') || t.to.startsWith('CT6H')).sort((a, b) => a.time - b.time)
items.push({ api: 'case:lookalike-19-oct', data: { wallet: WALLET, real: 'CT6H5VCxS1wmdjDJYFG4a4fsNMPeLFwKgUXZP2KZBosi', transfers: story } })
console.log('case ok', story.length, 'transfers')

// what our messages would have said about four real payments
const PAYMENTS: [string, string][] = [
  ['5kBhteJFZTezxmUTRKCddrkP7k25WgseHBpUZnJ8NoSAQUKiShBQpfxZRBeynH3Mh5BFuVUykcbqqTRuTFTpu6GR', WALLET],
  [TXS[1][0], WALLET],
  ['2yZ789PDv7ePhKBP1yyAE7hUgdTbKx9h6ReC8oTAyjo5scp2fEueckjUeEhnWiyGM4Ect9gVDsK9BnoQxDw6SoEX', WALLET],
  [TXS[2][0], (items[2].data as { wallet: string }).wallet],
]
const messages = []
for (const [sig, who] of PAYMENTS) {
  const n = await noteFor(env, sig, who, 'usd')
  if (!n) throw new Error('no message for ' + sig)
  messages.push(n)
  console.log('message:', n.title, '/', n.body)
}

const out = { savedAt: new Date().toISOString(), note: 'Real mainnet data, saved by scripts/samples.ts. Sample wallets are public and not linked to the author.', items, messages }
await writeFile(new URL('../site/data/samples.json', import.meta.url), JSON.stringify(out, (_k, v) => (typeof v === 'bigint' ? v.toString() : v)))
console.log('saved site/data/samples.json')

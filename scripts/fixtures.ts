// saves real transactions for the tests. run once: node --env-file=.env scripts/fixtures.ts
import { writeFile, mkdir } from 'node:fs/promises'
import { getTx } from '../server/rpc.ts'

const env = { HELIUS_RPC_URL: process.env.HELIUS_RPC_URL }
const SIGS: Record<string, string> = {
  swap: '4zGvx2JuHLdQq9NSmeK77sLk7xnxjR6RN4mS997crbVFZz2ExCt1Fzc744jNvpyEPAAQffeP4JCX9tWAFzMF2zQ4',
  lookalike: '3hVHxdemptRF55pJatBfCfcT4REABjAKWbY76sS5CGzSCD5B4TVcCKv5bbuUw2nZUQNrnig37nEYahbj8RBbcp1U',
  failed: '45CUAiCKb5jHW5bx2RwqJSXB8VQ7ja8iHrBA4qQs9DdsY3d38Tppey6fNJU8sobJA98UkwUsDpkByXmFsPbSvQhb',
  opened: '36Vf36LTR7qbKj8GFkbN4gSktfytwzBtQsPsHGDobmvtspJhqLzjnFC7MrAyBRaaPbuiDGmCtZNPQdnTgrGHm85k',
  dust: '526AYGbD6TiFwkomLi5hZ5Kni8KVp1ofi17deyta3vHrsiG4QJriujzcK3emYVcoDan4BAf6DqBaWe7zUFAqgCkA',
}
for (const extra of process.argv.slice(2)) {
  const [name, sig] = extra.split('=')
  SIGS[name] = sig
}
const dir = new URL('../test/fixtures/', import.meta.url)
await mkdir(dir, { recursive: true })
for (const [name, sig] of Object.entries(SIGS)) {
  const tx = await getTx(env, sig)
  if (!tx) throw new Error('missing ' + name)
  await writeFile(new URL(`${name}.json`, dir), JSON.stringify(tx))
  console.log('saved', name)
}

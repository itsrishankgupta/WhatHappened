// makes the key pair browser notifications need and adds it to .env (git-ignored). run once: npm run keys
import { appendFile, readFile } from 'node:fs/promises'
import { b64u } from '../server/push.ts'

const file = new URL('../.env', import.meta.url)
const now = await readFile(file, 'utf8').catch(() => '')
if (/^VAPID_PRIVATE_KEY=.+/m.test(now)) {
  console.log('already there, nothing changed')
} else {
  const pair = (await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign'])) as CryptoKeyPair
  const pub = b64u(new Uint8Array((await crypto.subtle.exportKey('raw', pair.publicKey)) as ArrayBuffer))
  const priv = (await crypto.subtle.exportKey('jwk', pair.privateKey)).d
  await appendFile(file, `${now.endsWith('\n') || !now ? '' : '\n'}VAPID_PUBLIC_KEY=${pub}\nVAPID_PRIVATE_KEY=${priv}\n`)
  console.log('added to .env')
}

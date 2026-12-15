// browser notifications: vapid (rfc 8292) and message encryption (rfc 8291) with plain webcrypto,
// so it runs on node and on a worker
export type PushSub = { endpoint: string; keys: { p256dh: string; auth: string } }
export type PushEnv = { VAPID_PUBLIC_KEY?: string; VAPID_PRIVATE_KEY?: string; VAPID_SUBJECT?: string }

type Bytes = Uint8Array<ArrayBuffer>
const te = new TextEncoder()
export const b64u = (b: Uint8Array) => btoa(String.fromCharCode(...b)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
export const unb64u = (s: string): Bytes => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0))
const join = (...parts: Uint8Array[]): Bytes => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0))
  let at = 0
  for (const p of parts) (out.set(p, at), (at += p.length))
  return out
}

const EC = { name: 'ECDH', namedCurve: 'P-256' }
const jwk = (pub: Uint8Array, d?: string) => ({ kty: 'EC', crv: 'P-256', x: b64u(pub.slice(1, 33)), y: b64u(pub.slice(33, 65)), ...(d ? { d } : {}) })

async function hkdf(secret: Bytes, salt: Bytes, info: Bytes, bytes: number): Promise<Bytes> {
  const key = await crypto.subtle.importKey('raw', secret, 'HKDF', false, ['deriveBits'])
  return new Uint8Array(await crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt, info }, key, bytes * 8))
}

// fixed = only for the test, it needs the same key and salt as the rfc example
export async function encrypt(sub: PushSub, text: string, fixed?: { pub: string; priv: string; salt: string }): Promise<Bytes> {
  const theirs = unb64u(sub.keys.p256dh)
  const auth = unb64u(sub.keys.auth)
  let priv: CryptoKey
  let pub: Bytes
  if (fixed) {
    pub = unb64u(fixed.pub)
    priv = await crypto.subtle.importKey('jwk', jwk(pub, fixed.priv), EC, false, ['deriveBits'])
  } else {
    const pair = (await crypto.subtle.generateKey(EC, true, ['deriveBits'])) as CryptoKeyPair
    priv = pair.privateKey
    pub = new Uint8Array((await crypto.subtle.exportKey('raw', pair.publicKey)) as ArrayBuffer)
  }
  const peer = await crypto.subtle.importKey('raw', theirs, EC, false, [])
  const shared = new Uint8Array(await crypto.subtle.deriveBits({ name: 'ECDH', public: peer }, priv, 256))
  const ikm = await hkdf(shared, auth, join(te.encode('WebPush: info\0'), theirs, pub), 32)
  const salt = fixed ? unb64u(fixed.salt) : crypto.getRandomValues(new Uint8Array(16))
  const cek = await hkdf(ikm, salt, te.encode('Content-Encoding: aes128gcm\0') as Bytes, 16)
  const nonce = await hkdf(ikm, salt, te.encode('Content-Encoding: nonce\0') as Bytes, 12)
  const key = await crypto.subtle.importKey('raw', cek, 'AES-GCM', false, ['encrypt'])
  const body = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce }, key, join(te.encode(text), new Uint8Array([2]))))
  return join(salt, new Uint8Array([0, 0, 16, 0, pub.length]), pub, body)
}

async function vapid(env: PushEnv, endpoint: string) {
  const enc = (o: unknown) => b64u(te.encode(JSON.stringify(o)))
  const head = `${enc({ typ: 'JWT', alg: 'ES256' })}.${enc({ aud: new URL(endpoint).origin, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: env.VAPID_SUBJECT ?? 'https://example.com' })}`
  const key = await crypto.subtle.importKey('jwk', jwk(unb64u(env.VAPID_PUBLIC_KEY!), env.VAPID_PRIVATE_KEY!), { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign'])
  const sig = new Uint8Array(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, te.encode(head)))
  return `vapid t=${head}.${b64u(sig)}, k=${env.VAPID_PUBLIC_KEY}`
}

// only real push services, so nobody can point our server at some other address
const HOSTS = /(^|\.)(fcm\.googleapis\.com|push\.services\.mozilla\.com|push\.apple\.com|notify\.windows\.com)$/
export function okSub(s: any): s is PushSub {
  try {
    const u = new URL(s.endpoint)
    return u.protocol === 'https:' && HOSTS.test(u.hostname) && unb64u(s.keys.p256dh).length === 65 && unb64u(s.keys.auth).length === 16
  } catch {
    return false
  }
}

// false = the browser dropped this subscription, forget it
export async function sendPush(env: PushEnv, sub: PushSub, payload: unknown): Promise<boolean> {
  if (!env.VAPID_PUBLIC_KEY || !env.VAPID_PRIVATE_KEY) return true
  const r = await fetch(sub.endpoint, {
    method: 'POST',
    headers: { authorization: await vapid(env, sub.endpoint), 'content-encoding': 'aes128gcm', 'content-type': 'application/octet-stream', ttl: '86400', urgency: 'high' },
    body: await encrypt(sub, JSON.stringify(payload)),
  })
  if (!r.ok && r.status !== 404 && r.status !== 410) console.error('push', r.status, (await r.text()).slice(0, 200))
  return r.status !== 404 && r.status !== 410
}

import { curForLocale, money as money0, num as num0, okCur } from './money.js'

export const short = (a) => (a ? `${a.slice(0, 4)}…${a.slice(-4)}` : '')

const esc0 = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }
export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => esc0[c])

// your currency: what you picked, else what your phone says
const zone = Intl.DateTimeFormat().resolvedOptions().timeZone
const stored = (k) => {
  try {
    return localStorage.getItem(k)
  } catch {
    return null
  }
}
const lang = typeof navigator === 'undefined' ? 'en' : navigator.language
export const cur = () => (stored('cur') ? okCur(stored('cur')) : curForLocale(lang, zone))
export const money = (n) => money0(n, cur())
export const num = (n) => num0(n, cur())
export const sol = (lamports) => num(lamports / 1e9)

export function when(t) {
  if (!t) return ''
  return new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit', hour12: true }).format(t * 1000)
}
export function day(t) {
  if (!t) return ''
  return new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }).format(t * 1000)
}

const B58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz'
export function b58(bytes) {
  let n = 0n
  for (const b of bytes) n = (n << 8n) + BigInt(b)
  let out = ''
  while (n > 0n) {
    out = B58[Number(n % 58n)] + out
    n /= 58n
  }
  for (const b of bytes) {
    if (b !== 0) break
    out = '1' + out
  }
  return out
}

// a transaction, wallet or explorer link pasted in any shape
export function parse(text) {
  const s = String(text ?? '').trim()
  if (!s) return null
  const tx = s.match(/(?:tx|transaction|signature)s?\/([1-9A-HJ-NP-Za-km-z]{64,90})/)
  if (tx) return { kind: 'tx', id: tx[1] }
  const acc = s.match(/(?:account|address|wallet|portfolio|profile)\/([1-9A-HJ-NP-Za-km-z]{32,44})(?![1-9A-HJ-NP-Za-km-z])/)
  if (acc) return { kind: 'wallet', id: acc[1] }
  const bits = (s.match(/[1-9A-HJ-NP-Za-km-z]{32,90}/g) || []).sort((a, b) => b.length - a.length)
  const t = bits[0]
  if (!t) return null
  if (t.length >= 64) return { kind: 'tx', id: t }
  if (t.length <= 44) return { kind: 'wallet', id: t }
  return null
}

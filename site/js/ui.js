// small things every screen uses
import { face } from './mascot.js'
import { cur, esc, short } from './format.js'

export const view = document.getElementById('view')
export const faces = (root = document) => root.querySelectorAll('[data-face]').forEach((el) => (el.innerHTML = face(el.dataset.face)))
export const $ = (id) => document.getElementById(id)

export const ADDR = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/

export const keep = {
  get(k) {
    try {
      return localStorage.getItem(k)
    } catch {
      return null
    }
  },
  set(k, v) {
    try {
      v == null ? localStorage.removeItem(k) : localStorage.setItem(k, v)
    } catch {}
  },
}

// names you give people stay in this browser
export const names = () => {
  try {
    return JSON.parse(keep.get('names') || '{}')
  } catch {
    return {}
  }
}
export function setName(address, name) {
  const all = names()
  if (name) all[address] = name.slice(0, 24)
  else delete all[address]
  keep.set('names', JSON.stringify(all))
}
export const called = (a) => names()[a] ?? short(a)
// "You sent 20 USDC to CT6H…Bosi" reads better as "to Mum"
export const withNames = (text) => Object.entries(names()).reduce((s, [a, n]) => s.replaceAll(short(a), n), text)

export async function api(path, body) {
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), 45000)
  const url = body ? path : path + (path.includes('?') ? '&' : '?') + 'cur=' + cur()
  try {
    const r = await fetch(url, body ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal: ctrl.signal } : { signal: ctrl.signal })
    const out = await r.json().catch(() => ({}))
    if (!r.ok) throw Object.assign(new Error(out.error || 'Something went wrong. Try again.'), { status: r.status, body: out })
    return out
  } finally {
    clearTimeout(timer)
  }
}

// the two addresses under each other, with the letters that differ marked
export function twins(real, fake) {
  const mark = (a, b) => [...a].map((c, i) => (c === b[i] ? esc(c) : `<mark>${esc(c)}</mark>`)).join('')
  return `<div class="twins">
    <div class="real"><span>Real</span><code>${mark(real, fake)}</code></div>
    <div class="fake"><span>Fake</span><code>${mark(fake, real)}</code></div>
  </div>`
}

// four letters at a time, easy to read out on the phone
export const groups = (a) => `<code class="groups">${a.match(/.{1,4}/g).map((g) => `<span>${esc(g)}</span>`).join('')}</code>`

// keeps CT6H…Bosi on one line
export const line = (text) => esc(withNames(text)).replace(/\w{4}…\w{4}/g, '<span class="nb">$&</span>')

export const bubble = (n) => `<div class="bubble ${n.tone === 'careful' ? 'careful' : ''}"><span class="face" data-face="${n.tone === 'careful' ? 'careful' : 'happy'}"></span><div><b>${line(n.title)}</b><p>${line(n.body)}</p></div></div>`

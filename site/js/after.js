// after you pay: turn on messages once, and see what one looks like
import { $, ADDR, api, bubble, faces, keep, view } from './ui.js'
import { cur, esc, parse, short } from './format.js'

const unkey = (s) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0))
const canPush = () => 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window
const iphone = /iPhone|iPad/.test(navigator.userAgent)

let cfg = null
const config = async () => (cfg ??= await fetch('/api/config').then((r) => r.json()).catch(() => ({})))

async function current() {
  if (!canPush()) return null
  const reg = await navigator.serviceWorker.getRegistration('/')
  return (await reg?.pushManager.getSubscription()) ?? null
}

// the browser remembers it's on. make sure the server does too
export async function resume() {
  const wallet = keep.get('messages')
  const sub = wallet && (await current().catch(() => null))
  if (sub) api('/api/messages', { sub: sub.toJSON(), wallet, cur: cur(), again: true }).catch(() => {})
}

export async function showAfter(go) {
  document.title = 'WhatHappened: a plain message when money moves'
  view.innerHTML = `
  <section class="grid two">
    <div>
      <h1>Money moved? <em>You'll know.</em></h1>
      <form class="card ask" id="msg" novalidate>
        <textarea id="mine" rows="2" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="Paste your address" aria-label="Your Solana address">${esc(keep.get('me') ?? '')}</textarea>
        <div id="msgAct"></div>
        <button class="plain-link" type="button" id="past">See what already happened</button>
      </form>
      <div id="msgOut" class="result"></div>
    </div>
    <aside class="card black feed"><span class="face perch" data-face="happy"></span><p class="muted">Sample messages, from real payments</p><div id="feed"></div></aside>
  </section>`
  faces(view)
  const read = () => {
    const p = parse($('mine').value)
    if (p?.kind !== 'wallet' || !ADDR.test(p.id)) {
      out('stop', "That doesn't look like a Solana address.")
      return null
    }
    $('mine').value = p.id
    keep.set('me', p.id)
    return p.id
  }
  const out = (tone, title, text = '', note) => {
    $('msgOut').innerHTML = `<section class="card say ${tone}"><span class="face" data-face="${tone === 'stop' ? 'careful' : 'happy'}"></span><div><h2>${esc(title)}</h2>${text ? `<p>${esc(text)}</p>` : ''}${note ? `<p class="small">Your last one would have said:</p>${bubble(note)}` : ''}</div></section>`
    faces($('msgOut'))
  }
  $('past').onclick = () => {
    const p = parse($('mine').value)
    if (p) go(p.kind === 'tx' ? `/tx/${p.id}` : `/wallet/${p.id}`)
    else out('stop', 'Paste your address first.')
  }
  $('msg').addEventListener('submit', (e) => e.preventDefault())

  fetch('/data/samples.json').then((r) => r.json()).then((d) => {
    $('feed').innerHTML = (d.messages ?? []).map(bubble).join('')
    faces($('feed'))
  }).catch(() => {})

  const c = await config()
  const draw = async () => {
    const on = keep.get('messages')
    const sub = await current()
    const act = $('msgAct')
    if (!act) return
    if (on && sub) {
      act.innerHTML = `<p class="on-line">On for ${esc(short(on))}</p><button class="pill soft wide" type="button" id="off">Stop messages</button>`
      $('off').onclick = async () => {
        await api('/api/messages', { sub: sub.toJSON(), stop: true }).catch(() => {})
        keep.set('messages', null)
        $('msgOut').innerHTML = ''
        draw()
      }
      return
    }
    const web = c.push && canPush()
    act.innerHTML = `
      ${web ? '<button class="pill black big wide" type="button" id="on">Message me here</button>' : ''}
      ${c.bot ? `<button class="pill ${web ? 'soft' : 'black'} big wide" type="button" id="tg">Message me on Telegram</button>` : ''}
      ${!web && iphone ? '<p class="small muted">On iPhone: tap Share, then Add to Home Screen, and open it from there.</p>' : ''}
      ${!web && !iphone && !c.bot ? '<p class="small muted">This browser can\'t show messages.</p>' : ''}`
    if ($('tg')) $('tg').onclick = () => {
      const a = read()
      if (a) window.open(`https://t.me/${c.bot}?start=${a}_${cur()}`, '_blank', 'noopener')
    }
    if ($('on')) $('on').onclick = async () => {
      const a = read()
      if (!a) return
      const btn = $('on')
      btn.disabled = true
      btn.textContent = 'Turning on…'
      setTimeout(() => btn.isConnected && (btn.textContent = 'Still turning on, first time is slow…'), 5000)
      try {
        if ((await Notification.requestPermission()) !== 'granted') throw new Error('Your browser blocked messages. Allow them in its settings, then try again.')
        const reg = await navigator.serviceWorker.register('/sw.js')
        await navigator.serviceWorker.ready
        const s = (await reg.pushManager.getSubscription()) ?? (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: unkey(c.push) }))
        await api('/api/messages', { sub: s.toJSON(), wallet: a, cur: cur() })
        keep.set('messages', a)
        const text = 'Give it a minute to start. After that, you get a message here each time money moves.'
        out('go', "It's on.", text)
        api(`/api/last/${a}`).then((r) => r.last && $('msgOut')?.innerText.startsWith("It's on") && out('go', "It's on.", text, r.last)).catch(() => {})
      } catch (e) {
        out('stop', "Couldn't turn it on.", e.message)
      }
      draw()
    }
  }
  draw()
}

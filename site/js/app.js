import { moodFor } from './mascot.js'
import { $, api, called, faces, keep, line, twins, view } from './ui.js'
import { cur, day, esc, money, num, short, sol, when } from './format.js'
import { CURRENCIES } from './money.js'
import { showBefore } from './before.js'
import { resume, showAfter } from './after.js'
import * as W from './wallet.js'

// saved real results, so the sample still opens if the live api is down or has no key
let saved = null
const loadSaved = () => (saved ??= fetch('/data/samples.json').then((r) => (r.ok ? r.json() : null)).catch(() => null))
async function apiOrSaved(path) {
  try {
    return { data: await api(path), savedAt: null }
  } catch (e) {
    if (e.status === 404 || e.status === 400) throw e
    const d = await loadSaved()
    const hit = d?.items?.find((i) => i.api === path)?.data
    if (hit) return { data: hit, savedAt: d.savedAt }
    throw e
  }
}

function go(path) {
  history.pushState(null, '', path)
  route()
  window.scrollTo(0, 0)
}
document.addEventListener('click', (e) => {
  const a = e.target.closest('a[data-link]')
  if (!a || e.metaKey || e.ctrlKey || e.shiftKey) return
  const u = new URL(a.href)
  if (u.origin !== location.origin) return
  e.preventDefault()
  go(u.pathname + u.search + u.hash)
})
window.addEventListener('popstate', route)

function route() {
  const p = location.pathname
  const tx = p.match(/^\/tx\/([1-9A-HJ-NP-Za-km-z]{64,90})\/?$/)
  const w = p.match(/^\/wallet\/([1-9A-HJ-NP-Za-km-z]{32,44})\/?$/)
  const after = tx || w || /^\/after\/?$/.test(p)
  document.querySelectorAll('[data-tab]').forEach((a) => a.toggleAttribute('aria-current', (a.dataset.tab === 'after') === !!after))
  if (tx) return showTx(tx[1], new URLSearchParams(location.search).get('as'))
  if (w) return showWallet(w[1])
  if (after) return showAfter(go)
  showBefore(go)
}

const sel = $('cur')
sel.innerHTML = Object.entries(CURRENCIES).map(([k, [code, name]]) => `<option value="${k}" title="${name}">${code}</option>`).join('')
sel.value = cur()
sel.addEventListener('change', () => (keep.set('cur', sel.value), route()))

function loading(text) {
  view.innerHTML = `<div class="loading"><span class="face" data-face="curious"></span><p>${esc(text)}</p></div>`
  faces(view)
}
function oops(err) {
  view.innerHTML = `<section class="card say stop"><span class="face" data-face="careful"></span><div><h2>${esc(err.message || 'Something went wrong.')}</h2><a class="pill black" href="/" data-link>Back</a></div></section>`
  faces(view)
}
const savedLine = (t) => (t ? `<p class="small muted">Live data didn't load. This is a saved copy from ${day(Date.parse(t) / 1000)}.</p>` : '')

// one payment, also the receipt you can send to someone
async function showTx(sig, as) {
  loading('Reading this payment…')
  let r
  try {
    r = await apiOrSaved(`/api/tx/${sig}${as ? `?as=${as}` : ''}`)
  } catch (e) {
    return oops(e)
  }
  const { data: d, savedAt } = r
  const s = d.story
  document.title = s.sentence
  const twin = s.flags.find((f) => f.startsWith('lookalike:'))?.slice(10)
  const extra = twin ? s.extra.filter((x) => !x.includes('first and last')) : s.extra
  const tone = s.tag === 'careful' ? 'stop' : 'go'
  const title = s.kind === 'failed' ? 'It didn\'t go through. Your money is safe.' : s.sentence

  view.innerHTML = `
  ${savedLine(savedAt)}
  <section class="grid two">
    <article class="card story">
      <div class="story-head"><span class="face" data-face="${moodFor(s.tag)}"></span><div class="when">${esc(when(s.time))}${s.app ? `<br>${esc(s.app)}` : ''}</div></div>
      <p class="sentence">${line(title)}</p>
      ${s.kind === 'failed' ? `<p class="extra">${esc(s.sentence)}</p>` : ''}
      ${extra.map((x) => `<p class="extra">${line(x)}</p>`).join('')}
      ${moneyBlock(s)}
      ${s.tag === 'careful' ? `<div class="note ${tone}"><b>${esc(s.tagText)}</b><p>${esc(s.tagWhy)}</p>${twin && s.from ? twins(twin, s.from) : ''}</div>` : ''}
      ${s.tag === 'back' ? `<div class="note go"><b>${esc(s.tagText)}</b><a class="pill go" href="/wallet/${d.wallet}#rent" data-link>Get it back</a></div>` : ''}
      <div class="actions">
        <button class="pill black" id="share" type="button">Send this receipt</button>
        <a class="pill soft" href="/wallet/${d.wallet}" data-link>All payments</a>
      </div>
    </article>
    <aside class="card facts">
      <ul>
        ${s.to ? `<li><span>To</span><code>${esc(s.to)}</code></li>` : ''}
        ${s.from && s.from !== s.to ? `<li><span>From</span><code>${esc(s.from)}</code></li>` : ''}
        <li><span>Fee</span><b>${s.fee ? money(s.fee.value) : 'None for you'}</b></li>
        <li><span>Proof</span><a href="https://solscan.io/tx/${sig}" target="_blank" rel="noopener">See it on Solscan</a></li>
        ${s.money ? `<li><span>Prices</span><a href="https://www.coingecko.com/?utm_source=whathappened&utm_medium=referral" target="_blank" rel="noopener">Data provided by Coingecko</a></li>` : ''}
      </ul>
      ${partiesBlock(d, sig)}
    </aside>
  </section>`
  faces(view)
  $('share').addEventListener('click', async (e) => {
    const url = location.href
    try {
      if (navigator.share) await navigator.share({ text: s.sentence, url })
      else {
        await navigator.clipboard.writeText(url)
        e.target.textContent = 'Link copied'
      }
    } catch {}
  })
}

function moneyBlock(s) {
  const m = s.money
  if (!m || (m.then == null && m.now == null)) return ''
  // money you sent is gone, its price today is not your loss
  if (s.kind === 'send') return `<div class="money one"><div><span>Worth then</span><b>${money(m.then ?? m.now)}</b></div></div>`
  const diff = m.then > 0 && m.now != null ? m.now - m.then : 0
  const pct = m.then > 0 ? Math.abs(diff / m.then) * 100 : 0
  const change = pct < 0.5 ? '' : `<i class="${diff > 0 ? 'up' : 'down'}">${diff > 0 ? '+' : '-'}${money(Math.abs(diff))}</i>`
  return `<div class="money"><div><span>Then</span><b>${money(m.then)}</b></div><div class="now"><span>Now</span><b>${money(m.now)}</b>${change}</div></div>`
}

function partiesBlock(d, sig) {
  const others = (d.parties || []).filter((p) => p !== d.wallet).slice(0, 5)
  if (!others.length) return ''
  return `<p class="small muted">Not your side? Pick yours.</p><div class="who">${[d.wallet, ...others]
    .map((p) => `<a href="/tx/${sig}?as=${p}" data-link ${p === d.wallet ? 'aria-current="true"' : ''}>${esc(called(p))}</a>`)
    .join('')}</div>`
}

async function showWallet(addr) {
  loading('Reading this wallet…')
  let r
  try {
    r = await apiOrSaved(`/api/wallet/${addr}`)
  } catch (e) {
    return oops(e)
  }
  const { data: w, savedAt } = r
  const stories = [...w.stories]
  const sum = w.summary
  const fakes = stories.filter((s) => s.flags.some((f) => /^(lookalike|impostor):/.test(f))).length
  const head = fakes
    ? ['careful', `<em class="bad">${fakes} ${fakes === 1 ? 'fake' : 'fakes'}</em> in this wallet's history. Never copy an address from it.`]
    : sum.careful
      ? ['careful', `<em class="bad">${sum.careful} spam</em>. Ignore ${sum.careful === 1 ? 'it' : 'them'}. Nothing else needs you.`]
      : ['happy', 'Nothing here needs you.']
  document.title = `Wallet ${short(addr)}`
  view.innerHTML = `
  ${savedLine(savedAt)}
  <section class="wallet-head"><span class="face" data-face="${head[0]}"></span><div><span class="muted">${esc(called(addr))}</span><h1>${head[1]}</h1></div></section>
  <section class="grid two">
    <div class="card list-card">
      <div class="filters" role="group" aria-label="Show">
        <button class="pill soft" type="button" data-f="all" aria-pressed="true">All</button>
        <button class="pill soft" type="button" data-f="paid" aria-pressed="false">Payments</button>
        ${sum.careful ? '<button class="pill soft" type="button" data-f="careful" aria-pressed="false">Careful</button>' : ''}
      </div>
      <ul class="rows" id="rows"></ul>
      ${w.more ? '<button class="pill soft wide" id="more" type="button">Show older</button>' : ''}
    </div>
    <div class="side">
      <section class="card black"><h2>Hear about the next one</h2><p class="muted">One plain message when money moves.</p><a class="pill white" href="/after" data-link id="msgMe">Turn on messages</a></section>
      ${sum.backLamports > 0 ? rentIntro(sum) : ''}
    </div>
  </section>`
  faces(view)
  $('msgMe').addEventListener('click', () => keep.get('me') || keep.set('me', addr))

  let filter = 'all'
  const draw = () => {
    const list = stories.filter((s) => filter === 'all' || (filter === 'paid' ? ['send', 'receive', 'failed'].includes(s.kind) : s.tag === 'careful'))
    $('rows').innerHTML = list.map((s) => row(s, addr)).join('') || '<li class="muted empty">None in this list.</li>'
    faces($('rows'))
  }
  draw()
  view.querySelectorAll('[data-f]').forEach((b) =>
    b.addEventListener('click', () => {
      filter = b.dataset.f
      view.querySelectorAll('[data-f]').forEach((x) => x.setAttribute('aria-pressed', String(x === b)))
      draw()
    }),
  )
  let more = w.more
  $('more')?.addEventListener('click', async (e) => {
    const btn = e.currentTarget
    btn.disabled = true
    btn.textContent = 'Reading…'
    try {
      const older = await api(`/api/wallet/${addr}?before=${more}`)
      stories.push(...older.stories)
      more = older.more
      draw()
      if (!more) return btn.remove()
      btn.textContent = 'Show older'
    } catch (err) {
      btn.textContent = err.message
    }
    btn.disabled = false
  })
  if (sum.backLamports > 0) rentFlow(addr)
  if (location.hash === '#rent') $('rent')?.scrollIntoView()
}

function row(s, addr) {
  const v = s.money?.now != null ? money(s.money.now) : ''
  return `<li><a href="/tx/${s.sig}?as=${addr}" data-link class="${s.tag === 'careful' ? 'bad' : ''}">
    <span class="face" data-face="${moodFor(s.tag)}"></span>
    <span class="s">${line(s.sentence)}</span>
    <span class="d">${esc(when(s.time))}</span>
    <span class="v">${v}</span>
  </a></li>`
}

// the deposit solana keeps in every token account, when it can come out
function rentIntro(sum) {
  return `<section class="card rent" id="rent">
    <p class="muted">Deposit you can take back</p>
    <p class="rent-big">${money(sum.backValue)}</p>
    <div id="rentBox"><button class="pill black" id="rentCheck" type="button">Get it back</button></div>
  </section>`
}

function rentAction(a) {
  if (a.action === 'close') return '(empty, closes)'
  if (a.action === 'excess') return '(stays open)'
  const crumb = num(Number(a.burn.raw) / 10 ** a.burn.decimals)
  return `(burns the last ${crumb} ${esc(a.symbol || '')}, ${money(a.burn.value)}, then closes)`
}

function rentFlow(addr) {
  const box = () => document.getElementById('rentBox')
  document.getElementById('rentCheck')?.addEventListener('click', () => preview())

  async function preview() {
    box().innerHTML = '<p class="muted">Testing it on a copy of the network…</p>'
    let p
    try {
      p = await api(`/api/rent/${addr}`)
    } catch (e) {
      box().innerHTML = `<p>${esc(e.message)}</p>`
      return
    }
    const tx = p.txs[0]
    if (!tx) {
      box().innerHTML = '<p>Nothing to take back right now.</p>'
      return
    }
    const net = tx.balanceAfter != null ? tx.balanceAfter - p.balanceBefore : tx.back - p.fee
    box().innerHTML = `
      ${tx.ok ? '<span class="tested">Tested on a copy of the network. It works.</span>' : '<p class="ok-line">The test run failed, so we are not offering it.</p>'}
      <p class="gain">+${sol(net)} SOL${p.solPrice != null ? ` <span class="muted" style="font-size:0.6em">${money((net / 1e9) * p.solPrice)}</span>` : ''}</p>
      <p class="small muted" style="margin:0 0 10px">After the ${sol(p.fee)} SOL network fee.</p>
      <details><summary>See the ${tx.accounts.length} accounts</summary><ul class="list">${tx.accounts
        .map((a) => `<li><span>${esc(a.symbol || short(a.mint))} ${rentAction(a)}</span><span>${sol(a.back)} SOL</span></li>`)
        .join('')}</ul>${p.accountsTotal > tx.accounts.length ? `<p>This covers the ${tx.accounts.length} biggest. Run it again for the other ${p.accountsTotal - tx.accounts.length}.</p>` : ''}</details>
      ${tx.ok ? '<div class="actions" id="rentAct"><button class="pill black" id="connect" type="button">Connect wallet to get it back</button></div>' : ''}
      <p class="small muted">Only this wallet's owner can sign. The SOL goes back to the same wallet.</p>`
    document.getElementById('connect')?.addEventListener('click', pick)
  }

  function pick() {
    const act = document.getElementById('rentAct')
    const list = W.wallets()
    if (!list.length) {
      const links = W.phoneLinks(location.href)
      act.innerHTML = `<p class="small" style="margin:0 0 8px">No wallet in this browser. On a phone, open this page in your wallet app:</p>
        <div class="actions" style="margin-top:0">${links.map((l) => `<a class="pill white" href="${l.href}">${l.name}</a>`).join('')}</div>`
      return
    }
    act.innerHTML = list.map((w, i) => `<button class="pill white" type="button" data-w="${i}">${esc(w.name)}</button>`).join('')
    act.querySelectorAll('[data-w]').forEach((b) => b.addEventListener('click', () => connectWith(list[Number(b.dataset.w)])))
  }

  async function connectWith(w) {
    const act = document.getElementById('rentAct')
    let account
    try {
      account = await W.connect(w)
    } catch {
      act.innerHTML = '<p>You cancelled in your wallet. Nothing happened.</p>'
      return
    }
    if (!account || account.address !== addr) {
      act.innerHTML = `<p>You connected ${esc(short(account?.address))}, but this page is for ${esc(short(addr))}. Only its owner can take this back.</p>
        <p class="small"><a href="/wallet/${esc(account?.address ?? '')}" data-link>Open your own wallet instead</a></p>`
      return
    }
    act.innerHTML = `<button class="pill go big" id="sign" type="button">Get it back</button>`
    document.getElementById('sign').addEventListener('click', async (e) => {
      const btn = e.currentTarget
      btn.disabled = true
      btn.textContent = 'Check your wallet…'
      try {
        const fresh = await api(`/api/rent/${addr}`) // fresh blockhash, fresh test run
        const tx = fresh.txs[0]
        if (!tx?.ok) throw new Error('The test run failed just now, so nothing was sent.')
        const sig = await W.signAndSend(w, account, tx.base64)
        act.innerHTML = `<p class="ok-line">Done. It's on Solana.</p><p><a href="https://solscan.io/tx/${sig}" target="_blank" rel="noopener">See it on Solscan</a> or <a href="/tx/${sig}?as=${addr}" data-link>read it here</a>.</p>`
      } catch (err) {
        const msg = /reject|cancel|denied|declined/i.test(String(err?.message)) ? 'You cancelled in your wallet. Nothing was sent.' : err.message
        act.innerHTML = `<p>${esc(msg)}</p>`
      }
    })
  }
}


faces()
route()
resume()

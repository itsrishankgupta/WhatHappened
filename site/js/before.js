// before you pay: paste an address, get one clear answer, pay from here
import { $, ADDR, api, called, faces, groups, keep, names, setName, twins, view } from './ui.js'
import { day, esc, num, parse, short, sol } from './format.js'
import { COINS } from './coins.js'
import * as W from './wallet.js'

// a real public wallet that got hit on 19 oct 2026, so anyone can try it
const SAMPLE = { me: '5RZgGbVz7mg38AyRJSrJLPZxm2hqQiaVVrCddVFWwPCV', real: 'CT6H5VCxS1wmdjDJYFG4a4fsNMPeLFwKgUXZP2KZBosi', fake: 'CT6HWiSvPX5AZgW7z83ghJK4m3ium3z8ia8mx9BbBosi' }

let me = null // whose history we compare with
let sample = false
let wallet = null // { w, account } once connected
let coin = 'USDC'
let amount = ''

export function showBefore(go) {
  const q = new URLSearchParams(location.search)
  sample = false
  me = ADDR.test(q.get('me') ?? '') ? q.get('me') : keep.get('me')
  if (COINS[q.get('coin')]) coin = q.get('coin')
  if (/^\d{1,12}(\.\d{1,9})?$/.test(q.get('amount') ?? '')) amount = q.get('amount')
  document.title = 'WhatHappened: check before you pay'
  view.innerHTML = `
  <section class="grid two">
    <div>
      <h1>Paying someone? <em>Check first.</em></h1>
      <form class="card ask" id="ask" novalidate>
        <textarea id="to" rows="2" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="Paste their address" aria-label="Their Solana address"></textarea>
        <div class="mine" id="mine"></div>
        <button class="pill black big wide" type="submit">Check this address</button>
        <div class="tries"><span class="muted">Try</span><button class="pill soft" type="button" data-try="fake">a fake one</button><button class="pill soft" type="button" data-try="real">a real one</button></div>
      </form>
      <div id="result" class="result"></div>
    </div>
    <aside class="card black spot" id="spot">
      <span class="face perch" data-face="curious"></span>
      <p class="ask-q">Which one is the scammer?</p>
      <button class="row" type="button"><code>${short(SAMPLE.real)}</code></button>
      <button class="row" type="button"><code>${short(SAMPLE.fake)}</code></button>
      <div id="spotOut"></div>
    </aside>
  </section>`
  drawMine()
  faces(view)

  $('ask').addEventListener('submit', (e) => {
    e.preventDefault()
    const p = parse($('to').value)
    if (!p) return bad("That doesn't look like a Solana address. It's 32 to 44 letters and numbers.")
    if (p.kind === 'tx') return go(`/tx/${p.id}`)
    $('to').value = p.id
    check(p.id)
  })
  view.querySelectorAll('[data-try]').forEach((b) =>
    b.addEventListener('click', () => {
      sample = true
      me = SAMPLE.me
      drawMine()
      $('to').value = SAMPLE[b.dataset.try]
      check($('to').value)
    }),
  )
  $('spot').querySelectorAll('.row').forEach((b, i) => b.addEventListener('click', () => reveal(b, i)))
  const to = q.get('to')
  if (to && ADDR.test(to)) {
    $('to').value = to
    check(to)
  }
}

function reveal(btn, i) {
  $('spot').querySelectorAll('.row').forEach((r, k) => (r.disabled = true, r.classList.add(k ? 'is-fake' : 'is-real')))
  $('spot').querySelector('.face').dataset.face = 'careful'
  faces($('spot'))
  $('spotOut').innerHTML = `<p class="spot-say">${i ? 'Right, the second one.' : 'That was the real one.'} Your wallet shows them the same.</p>${twins(SAMPLE.real, SAMPLE.fake)}<p class="muted small" id="spotTime"></p>`
  fetch('/data/samples.json').then((r) => r.json()).then((d) => {
    const t = d.items.find((x) => x.api === 'case:lookalike-19-oct')?.data.transfers
    const fake = t?.find((x) => x.direction === 'in' && x.from === SAMPLE.fake)
    const paid = t?.findLast((x) => x.direction === 'out' && x.to === SAMPLE.real && x.time <= fake.time)
    if (paid && fake && $('spotTime')) $('spotTime').textContent = `A real wallet, 19 Oct 2026. The fake showed up ${fake.time - paid.time} seconds after a ${num(paid.amount)} ${paid.symbol} payment.`
  }).catch(() => {})
}

// whose past payments to compare with
let warmed = null
function drawMine(open = false) {
  const el = $('mine')
  if (me && me !== warmed) api(`/api/warm/${(warmed = me)}`).catch(() => (warmed = null))
  if (me && !open) {
    el.innerHTML = `<span class="chip on">${sample ? 'Sample wallet' : 'My wallet'} ${esc(short(me))}<button type="button" aria-label="Change" id="mineX">Change</button></span>`
    $('mineX').onclick = () => drawMine(true)
    return
  }
  el.innerHTML = `<label class="mine-in"><input id="mineIn" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="My own address" aria-label="My own address"></label><button class="pill soft" type="button" id="mineGo">Connect</button>`
  $('mineIn').addEventListener('change', (e) => {
    const p = parse(e.target.value)
    if (p?.kind !== 'wallet') return
    setMe(p.id)
  })
  $('mineGo').onclick = async () => {
    const c = await connect($('mine'))
    if (c) setMe(c.account.address)
  }
}
function setMe(a) {
  me = a
  sample = false
  keep.set('me', a)
  drawMine()
}

const bad = (text) => {
  $('result').innerHTML = `<div class="card say stop"><p>${esc(text)}</p></div>`
}

const times = (n) => (n === 1 ? 'once' : n === 2 ? 'twice' : `${n} times`)
const paidLine = (p) => `${p.amount != null ? `${num(p.amount)} ${esc(p.symbol ?? '')} on ` : ''}${day(p.time)}`

// verdict -> colour, face, headline, one line
function words(c) {
  const name = names()[c.to]
  switch (c.verdict) {
    case 'paid':
      return ['go', 'happy', name ? `Yes, this is ${esc(name)}.` : "Yes. You've paid this one before.", `Paid <b>${times(c.times)}</b>. Last: ${paidLine(c.last)}.`]
    case 'fake':
      return ['stop', 'careful', 'Stop. This is a fake.', `It copies <b>${esc(called(c.real))}</b>, who you paid ${times(c.times)}. Last: ${paidLine(c.last)}.`]
    case 'spammer':
      return ['stop', 'careful', 'Stop. This address is a scammer.', `It sent crumbs <b>${num(c.crumbs.times)} times</b> in 3 months. Scammers do that so you copy their address.`]
    case 'coin':
      return ['stop', 'careful', "Stop. That's a coin, not a person.", 'Money sent here is lost. Ask for their wallet address.']
    case 'app':
      return ['stop', 'careful', "Stop. That's an app, not a person.", 'Money sent here can be lost. Ask for their wallet address.']
    case 'tokenaccount':
      return ['stop', 'careful', "That's not a full wallet address.", c.owner ? `It belongs to ${esc(short(c.owner))}. Pay that one.` : 'Ask for their wallet address.']
    case 'self':
      return ['plain', 'curious', "That's your own address.", '']
    case 'unused':
      return ['plain', 'curious', 'Nobody has used this address yet.', 'It can still be right, if their wallet is new. Read it out to them:']
    default:
      return ['plain', 'curious', me ? "You haven't paid this one before." : 'No scam signs. But is it them?', me ? `Not in the last year. Read it out to them:` : 'Add your own address to check who you paid before. Or read it out to them:']
  }
}

async function check(to) {
  const box = $('result')
  box.innerHTML = `<div class="card say plain wait"><span class="face" data-face="curious"></span><div><h2>Checking…</h2></div></div>`
  faces(box)
  box.scrollIntoView({ behavior: 'smooth', block: 'nearest' })
  let c
  try {
    c = await api(`/api/check/${to}${me ? `?wallet=${me}` : ''}`)
  } catch (e) {
    return bad(e.message)
  }
  draw(c)
}

function draw(c) {
  const box = $('result')
  const [tone, mood, title, line] = words(c)
  const payable = ['paid', 'new', 'unused'].includes(c.verdict)
  const ask = c.verdict === 'new' || c.verdict === 'unused'
  box.innerHTML = `
    <section class="card say ${tone}">
      <span class="face" data-face="${mood}"></span>
      <div>
        <h2>${title}</h2>
        ${line ? `<p>${line}</p>` : ''}
        ${c.verdict === 'fake' ? twins(c.real, c.to) : ''}
        ${ask ? groups(c.to) : ''}
        ${c.verdict === 'fake' ? `<button class="pill black" type="button" data-go="${c.real}">Pay the real one</button>` : ''}
        ${c.verdict === 'tokenaccount' && c.owner ? `<button class="pill black" type="button" data-go="${c.owner}">Check that one</button>` : ''}
        ${payable ? `<form class="name" id="name"><input maxlength="24" placeholder="Name it, like Mum" aria-label="Name this address" value="${esc(names()[c.to] ?? '')}"><button class="pill soft" type="submit">Save</button></form>` : ''}
        ${c.wallet && c.complete === false ? '<p class="small muted">This wallet is very busy, so we only saw part of its year.</p>' : ''}
      </div>
    </section>
    ${payable ? payCard(c) : ''}`
  faces(box)
  box.querySelectorAll('[data-go]').forEach((b) => b.addEventListener('click', () => (($('to').value = b.dataset.go), check(b.dataset.go))))
  $('name')?.addEventListener('submit', (e) => {
    e.preventDefault()
    setName(c.to, e.target.querySelector('input').value.trim())
    draw(c)
  })
  if (payable) payFlow(c)
}

function payCard(c) {
  return `
    <section class="card black pay">
      <p class="muted">Pay ${esc(called(c.to))}</p>
      <label class="amount"><input id="amt" inputmode="decimal" autocomplete="off" placeholder="0" aria-label="Amount" value="${esc(amount)}"><span id="unit">${coin}</span></label>
      <div class="coins" id="coins">${Object.keys(COINS).map((k) => `<button type="button" aria-pressed="${k === coin}" data-coin="${k}">${k}</button>`).join('')}</div>
      <div id="payAct"><button class="pill go big wide" id="payGo" type="button">Pay from my wallet</button></div>
      <div class="ex" id="ex"></div>
    </section>`
}

const SAY = { yes: 'Takes it', no: "Doesn't take it", paused: 'Paused now', unknown: 'Check there' }
async function exchanges() {
  const asked = coin
  const el = $('ex')
  const r = await api(`/api/accepts/${COINS[coin]}?symbol=${coin}`).catch(() => null)
  if (!r || asked !== coin || !el.isConnected) return
  el.innerHTML = `<p class="muted small">On an exchange? ${coin} on Solana:</p><div class="exs">${r.exchanges.map((x) => `<div class="${x.answer}"><b>${esc(x.name)}</b><span>${SAY[x.answer]}</span></div>`).join('')}</div>`
}

function payFlow(c) {
  const inp = $('amt')
  const fit = () => (inp.style.width = `${Math.max(1, inp.value.length || 1) + 0.15}ch`)
  fit()
  inp.addEventListener('input', () => {
    inp.value = inp.value.replace(',', '.').replace(/[^\d.]/g, '').replace(/(\..*)\./g, '$1')
    amount = inp.value
    fit()
  })
  $('coins').addEventListener('click', (e) => {
    const k = e.target.closest('[data-coin]')?.dataset.coin
    if (!k) return
    coin = k
    $('unit').textContent = k
    $('coins').querySelectorAll('button').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.coin === k)))
    exchanges()
  })
  exchanges()
  $('payGo').addEventListener('click', () => pay(c))
}

// returns { w, account } or null, and draws the choice of wallets where it's told to
function connect(el) {
  const list = W.wallets()
  const here = new URL(location.href)
  here.search = new URLSearchParams({ ...(parse($('to')?.value)?.kind === 'wallet' ? { to: parse($('to').value).id } : {}), ...(amount ? { amount } : {}), coin }).toString()
  if (!list.length) {
    el.innerHTML = `<p class="small">Open this page in your wallet app:</p><div class="actions">${W.phoneLinks(here.href).map((l) => `<a class="pill white" href="${l.href}">${l.name}</a>`).join('')}</div>`
    return Promise.resolve(null)
  }
  const use = async (w) => {
    const account = await W.connect(w).catch(() => null)
    if (account) {
      wallet = { w, account }
      W.onAccount(w, (a) => wallet?.w === w && (wallet.account = a))
    }
    return account ? wallet : null
  }
  if (wallet) return Promise.resolve(wallet)
  if (list.length === 1) return use(list[0])
  return new Promise((done) => {
    el.innerHTML = `<div class="actions">${list.map((w, i) => `<button class="pill white" type="button" data-w="${i}">${esc(w.name)}</button>`).join('')}</div>`
    el.querySelectorAll('[data-w]').forEach((b) => b.addEventListener('click', async () => done(await use(list[b.dataset.w]))))
  })
}

async function pay(c) {
  const act = $('payAct')
  const again = (text) => {
    act.innerHTML = `${text ? `<p class="pay-say">${esc(text)}</p>` : ''}<button class="pill go big wide" id="payGo" type="button">Pay from my wallet</button>`
    $('payGo').addEventListener('click', () => pay(c))
  }
  if (!(Number(amount) > 0)) {
    $('amt').focus()
    return again('Type how much first.')
  }
  const got = await connect(act)
  if (!got) return W.wallets().length ? again('You cancelled in your wallet. Nothing was sent.') : undefined
  const from = got.account.address
  if (from === c.to) {
    // paying yourself: their wallet is open on the account they want to pay
    W.disconnect(got.w)
    wallet = null
    return again('Your wallet is open on this same account. Switch to your other account, then try again.')
  }
  if (from !== me) {
    // different wallet than the one we compared with: check again with the right history first
    setMe(from)
    const fresh = await api(`/api/check/${c.to}?wallet=${from}`).catch(() => null)
    if (fresh && fresh.verdict !== c.verdict) {
      draw(fresh)
      return
    }
  }
  act.innerHTML = '<p class="pay-say">Testing it first…</p>'
  let built
  try {
    built = await api('/api/pay', { from, to: c.to, mint: COINS[coin], amount })
  } catch (e) {
    return again(e.message)
  }
  act.innerHTML = `<p class="pay-say">Tested, it works. Approve it in your wallet.</p><p class="small muted">Fee ${sol(built.fee)} SOL.${built.opens ? ` They have never held ${esc(coin)}, so ${sol(built.opens)} SOL more opens it for them.` : ''}</p>`
  let sig
  try {
    sig = await W.signAndSend(got.w, got.account, built.base64)
  } catch (e) {
    return again(/reject|cancel|denied|declined/i.test(String(e?.message)) ? 'You cancelled in your wallet. Nothing was sent.' : "Your wallet couldn't send it. Nothing was sent.")
  }
  const t = Date.now()
  act.innerHTML = '<p class="pay-say">Sent. Waiting for it to arrive…</p>'
  for (let i = 0; i < 60; i++) {
    const s = await api(`/api/status/${sig}`).catch(() => null)
    if (s?.state === 'arrived') {
      const secs = Math.max(1, Math.round((Date.now() - t) / 1000))
      view.querySelector('.pay').outerHTML = `<section class="card say go"><span class="face" data-face="happy"></span><div><h2>It arrived.</h2><p>${esc(called(c.to))} got <b>${esc(amount)} ${esc(coin)}</b>, in ${secs} second${secs === 1 ? '' : 's'}.</p><a class="pill black" href="/tx/${sig}?as=${from}" data-link>See the receipt</a></div></section>`
      faces(view)
      amount = ''
      return
    }
    if (s?.state === 'failed') return again("It didn't go through. Your money is safe, only the small fee was taken.")
    await new Promise((r) => setTimeout(r, 900))
  }
  act.innerHTML = `<p class="pay-say">Not confirmed yet. Don't pay again until you've looked: <a href="/tx/${sig}?as=${from}" data-link>check this payment</a>.</p>`
}

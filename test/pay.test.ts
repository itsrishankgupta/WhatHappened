// the checks around a payment. offline, addresses are public ones from the real case on 19 oct 2026
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { copies, crumbs, judge, type Paid } from '../server/before.ts'
import { answer } from '../server/accepts.ts'
import { toRaw } from '../server/pay.ts'
import { compose } from '../server/watch.ts'
import { b64u, encrypt, okSub } from '../server/push.ts'
import { curForLocale, money } from '../site/js/money.js'
import type { Story } from '../server/describe.ts'

const REAL = 'CT6H5VCxS1wmdjDJYFG4a4fsNMPeLFwKgUXZP2KZBosi'
const FAKE = 'CT6HWiSvPX5AZgW7z83ghJK4m3ium3z8ia8mx9BbBosi'
const OTHER = 'Gzn6fbrn11cd61iH4mgQvtmf4PHmeMCRn8msU4hjpty8'
const ME = '5RZgGbVz7mg38AyRJSrJLPZxm2hqQiaVVrCddVFWwPCV'
const paid = (to: string, time: number): Paid => ({ to, time, amount: 10, symbol: 'USDC' })

test('real, fake and new addresses', () => {
  const rows = [paid(REAL, 300), paid(REAL, 100), paid(OTHER, 50)]
  assert.ok(copies(REAL, FAKE))
  assert.ok(!copies(REAL, REAL))
  assert.ok(!copies(REAL, OTHER))
  const yes = judge(rows, REAL)
  assert.equal(yes?.verdict, 'paid')
  assert.equal(yes?.hits.length, 2)
  const no = judge(rows, FAKE)
  assert.equal(no?.verdict, 'fake')
  assert.equal(no?.real, REAL)
  assert.equal(judge(rows, ME), null)
})

test('a fake you already paid once is still a fake', () => {
  const rows = [paid(FAKE, 400), paid(REAL, 300), paid(REAL, 100)]
  assert.equal(judge(rows, FAKE)?.verdict, 'fake')
  assert.equal(judge(rows, REAL)?.verdict, 'paid')
})

test('crumb senders', () => {
  const t = (to: string, amount: number, symbol = 'USDC') => ({ time: 1, direction: 'out' as const, from: FAKE, to, symbol, amount })
  assert.equal(crumbs([t('a', 0.001), t('b', 0.001), t('c', 0.001)]).spammer, true)
  assert.equal(crumbs([t('a', 0.001), t('b', 20), t('c', 35), t('d', 12)]).spammer, false)
  assert.equal(crumbs([t('a', 0.000001, 'SOL')]).spammer, false)
})

test('does the exchange take it', () => {
  const rows = [
    { symbol: 'USDC', mint: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v', open: true },
    { symbol: 'BONK', mint: 'dezxaz8z7pnrnrjjz3wxborgixca6xjnb7yab1ppb263', open: false },
    { symbol: 'EURC', mint: null, open: true },
    { symbol: 'SOL', mint: null, open: true },
  ]
  assert.equal(answer(rows, 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v', 'USDC'), 'yes')
  assert.equal(answer(rows, 'DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263', 'BONK'), 'paused')
  assert.equal(answer(rows, 'HzwqbKZw8HxMN6bF2yFZNrht3c2iXXzkKcFu7uBEDKtr', 'EURC'), 'unknown')
  assert.equal(answer(rows, 'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB', 'USDT'), 'no')
  assert.equal(answer(rows, 'SOL', 'SOL'), 'yes')
})

test('amounts never go through floats', () => {
  assert.equal(toRaw('12.5', 6), 12_500_000n)
  assert.equal(toRaw('0.1', 9), 100_000_000n)
  assert.equal(toRaw('9007199254740993.', 0), 0n + 9007199254740993n)
  for (const bad of ['', '-1', '1e5', '1,000', '0', '0.0000001', 'abc']) assert.throws(() => toRaw(bad, 6))
})

const story = (s: Partial<Story>): Story => ({
  sig: 'x', time: 1, ok: true, kind: 'send', sentence: 'You sent 20 USDC to CT6H…Bosi.', extra: [], money: { label: '', then: 20, now: 20, how: 'hour' }, tag: 'fine', tagText: 'Nothing to do.', tagWhy: '', fee: { sol: 0, value: 0 }, app: null, from: null, to: REAL, backNow: 0, flags: [], ...s,
})
const ctx = { wallet: ME, site: 'https://x', cur: 'usd' }

test('what the messages say', () => {
  assert.deepEqual(compose(story({}), { ...ctx, before: { verdict: 'paid', times: 3 } }), {
    title: 'You sent 20 USDC to CT6H…Bosi', body: "It arrived. Worth $20.00. You've paid this address 3 times before.", url: `https://x/tx/x?as=${ME}`, tone: 'fine', quiet: false,
  })
  assert.match(compose(story({ to: FAKE }), { ...ctx, before: { verdict: 'fake', real: REAL } })!.title, /you just paid a fake copy/)
  const failed = compose(story({ kind: 'failed', sentence: "This transaction failed because there wasn't enough balance for it. Nothing moved." }), ctx)!
  assert.equal(failed.title, "That didn't go through. Your money is safe")
  assert.match(failed.body, /Reason: there wasn't enough balance for it\./)
  assert.match(compose(story({ kind: 'dust', from: FAKE, flags: ['lookalike:' + REAL] }), ctx)!.title, /fake copy of CT6H…Bosi just showed up/)
  assert.equal(compose(story({ kind: 'dust', from: FAKE }), ctx), null)
})

test('notification encryption matches the example in rfc 8291', async () => {
  const sub = { endpoint: 'https://fcm.googleapis.com/x', keys: { p256dh: 'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4', auth: 'BTBZMqHH6r4Tts7J_aSIgg' } }
  const out = await encrypt(sub, 'When I grow up, I want to be a watermelon', {
    pub: 'BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8',
    priv: 'yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw',
    salt: 'DGv6ra1nlYgDCS1FRnbzlw',
  })
  assert.equal(b64u(out), 'DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN')
  assert.ok(okSub(sub))
  assert.ok(!okSub({ ...sub, endpoint: 'https://evil.example/x' }))
})

test('money in your own currency', () => {
  assert.equal(money(1853.4, 'inr'), '₹1,853')
  assert.equal(money(20, 'usd'), '$20.00')
  assert.equal(money(0.001, 'usd'), 'less than $0.01')
  assert.equal(money(null, 'usd'), 'no price')
  assert.equal(curForLocale('en-IN'), 'inr')
  assert.equal(curForLocale('en-US', 'Asia/Kolkata'), 'inr')
  assert.equal(curForLocale('en'), 'usd')
})

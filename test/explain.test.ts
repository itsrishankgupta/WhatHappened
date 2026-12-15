// runs offline on real saved transactions, with made-up test prices
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { extractFacts, b58decode, type RawTx } from '../server/facts.ts'
import { describe, type Lookup } from '../server/describe.ts'
import { money, num } from '../site/js/money.js'
import { markLookalikes, whoseTx } from '../server/explain.ts'
import { USDC, WSOL } from '../server/programs.ts'
import { parse, b58 } from '../site/js/format.js'

const W = '5RZgGbVz7mg38AyRJSrJLPZxm2hqQiaVVrCddVFWwPCV'
const JUP = 'JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN'
const tx = (name: string) => JSON.parse(readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), 'utf8')) as RawTx

// test prices in rupees, not real ones
const PRICES: Record<string, number> = { [WSOL]: 5000, [USDC]: 90, [JUP]: 18 }
function look(opts: { symbols?: Record<string, string>; unlisted?: Record<string, string>; reclaim?: Record<string, number> } = {}): Lookup {
  const symbols: Record<string, string> = { [USDC]: 'USDC', [JUP]: 'JUP', ...opts.symbols }
  return {
    cur: 'inr',
    info: (m) =>
      symbols[m]
        ? { mint: m, name: symbols[m], symbol: symbols[m], decimals: null, coinId: 'test-' + m.slice(0, 4), reserveUsd: 1e6, priceUsd: 1 }
        : opts.unlisted?.[m]
          ? { mint: m, name: opts.unlisted[m], symbol: opts.unlisted[m], decimals: null, coinId: null, reserveUsd: 0, priceUsd: null }
          : undefined,
    meta: () => undefined,
    then: (m) => (PRICES[m] ? { v: PRICES[m], how: 'hour', at: 0 } : undefined),
    now: (m) => PRICES[m],
    reclaimable: (a) => opts.reclaim?.[a],
  }
}

test('a jupiter swap', () => {
  const f = extractFacts(tx('swap'), W)
  assert.equal(f.ok, true)
  assert.equal(f.sol, 0n) // only the fee moved, and that's counted apart
  assert.ok(f.fee > 0)
  const s = describe(f, look())
  assert.equal(s.kind, 'swap')
  assert.match(s.sentence, /^You swapped 800 USDC for 4,10\d JUP on Jupiter\.$/)
  assert.equal(s.tag, 'fine')
  assert.ok(s.money && s.money.label === 'JUP you got' && s.money.then! > 70000)
})

test('a swap that failed because the price moved', () => {
  const raw = tx('failed')
  const f = extractFacts(raw, whoseTx(raw))
  assert.equal(f.ok, false)
  assert.equal(f.failReason, 'slippage')
  const s = describe(f, look())
  assert.equal(s.kind, 'failed')
  assert.equal(s.sentence, 'This swap failed because the price moved more than you allowed. Nothing moved.')
  assert.equal(s.tagWhy, 'You only paid the network fee.')
})

test('a swap that opened a token account, with rent that can come back', () => {
  const raw = tx('opened')
  const f = extractFacts(raw, W)
  assert.equal(f.opened.length, 1)
  assert.equal(f.opened[0].paidBy, W)
  assert.equal(f.sol, 0n) // the rent is not a swap amount
  const huma = f.opened[0].mint
  const s = describe(f, look({ symbols: { [huma]: 'HUMA' }, reclaim: { [f.opened[0].account]: 733965 } }))
  assert.equal(s.kind, 'swap')
  assert.match(s.extra[0], /^A new HUMA account was opened in your wallet, holding 0\.00149 SOL as rent\.$/)
  assert.equal(s.tag, 'back')
  assert.equal(s.tagText, 'Money you can get back: ₹3.67')
})

test('crumbs of sol from a stranger are look-alike spam', () => {
  const raw = tx('dust')
  assert.notEqual(whoseTx(raw), W) // the spammer paid for it
  const s = describe(extractFacts(raw, W), look())
  assert.equal(s.kind, 'dust')
  assert.equal(s.tag, 'careful')
  assert.match(s.sentence, /^Someone sent you a tiny amount, 0\.000001 SOL, from CT6H…Bosi\.$/)
})

test('a look-alike gets matched to the real address it copies', () => {
  const s = describe(extractFacts(tx('lookalike'), W), look())
  assert.equal(s.kind, 'dust')
  const real = 'CT6H5VCxS1wmdjDJYFG4a4fsNMPeLFwKgUXZP2KZBosi'
  const send = { ...s, sig: 'x', kind: 'send' as const, tag: 'fine' as const, from: null, to: real, flags: [], extra: [] }
  markLookalikes([send, s])
  assert.ok(s.flags.includes('lookalike:' + real))
  assert.match(s.sentence, /from a fake copy of CT6H…Bosi\./)
})

test('gasless send: the small fee slice is not a second recipient', () => {
  const f = extractFacts(tx('gasless'), W)
  assert.equal(f.fee, 0)
  assert.equal(f.feeInTokens.length, 1)
  assert.equal(f.sentTo.length, 1)
  const s = describe(f, look())
  assert.match(s.sentence, /^You sent [\d,.]+ USDC to HUVd…LehR\.$/)
  assert.match(s.extra.join(' '), /The app that paid the network fee for you took [\d.]+ USDC for it\./)
})

test('a market maker that pays the fee and takes the whole amount is a swap, not a fee', () => {
  const f = extractFacts(tx('rfq'), W)
  assert.equal(f.feeInTokens.length, 0)
  const s = describe(f, look())
  assert.equal(s.kind, 'swap')
  assert.match(s.sentence, /^You swapped 1,000 USDC for 17\.2\d SOL\.$/)
})

test('numbers read the indian way and never in 1e-9 style', () => {
  assert.equal(num(127421, 'inr'), '1,27,421')
  assert.equal(num(1e-9, 'inr'), '0.000000001')
  assert.equal(num(0.0014894, 'inr'), '0.00149')
  assert.equal(money(184720.4, 'inr'), '₹1,84,720')
  assert.equal(money(3.6, 'inr'), '₹3.60')
  assert.equal(money(0.004, 'inr'), 'less than ₹0.01')
  assert.equal(money(null, 'inr'), 'no price')
})

test('paste box understands links, signatures and addresses', () => {
  const sig = '4zGvx2JuHLdQq9NSmeK77sLk7xnxjR6RN4mS997crbVFZz2ExCt1Fzc744jNvpyEPAAQffeP4JCX9tWAFzMF2zQ4'
  assert.deepEqual(parse(`https://solscan.io/tx/${sig}`), { kind: 'tx', id: sig })
  assert.deepEqual(parse(`https://explorer.solana.com/tx/${sig}?cluster=mainnet-beta`), { kind: 'tx', id: sig })
  assert.deepEqual(parse(`  ${sig}  `), { kind: 'tx', id: sig })
  assert.deepEqual(parse(`https://solscan.io/account/${W}#portfolio`), { kind: 'wallet', id: W })
  assert.deepEqual(parse(W), { kind: 'wallet', id: W })
  assert.equal(parse('hello there'), null)
})

test('base58 both ways', () => {
  const sig = '4zGvx2JuHLdQq9NSmeK77sLk7xnxjR6RN4mS997crbVFZz2ExCt1Fzc744jNvpyEPAAQffeP4JCX9tWAFzMF2zQ4'
  assert.equal(b58(b58decode(sig)), sig)
  assert.equal(b58decode('1112').length, 4)
})

// two rent-backs i really did on mainnet. addresses, signature and time are swapped for made-up ones
const ME = '3DJPxyPDH3gtkcaoDS3pbUeuJHQF4EkWimJMVSXyQG71'

test('a rent-back: an empty account closed', () => {
  const f = extractFacts(tx('closed'), ME)
  assert.equal(f.closed.length, 1)
  assert.equal(f.closed[0].rent, 754475)
  const s = describe(f, look())
  assert.equal(s.kind, 'close')
  assert.equal(s.sentence, 'An empty USDC account was closed. 0.000754 SOL of rent came back to you.')
})

test('a rent-back with a crumb: burned first, then closed, not "sent"', () => {
  const f = extractFacts(tx('burnclose'), ME)
  assert.equal(f.burned.length, 1)
  assert.equal(f.burned[0].raw, 1n)
  assert.equal(f.tokens.length, 0) // the burn is not a token leaving to someone
  assert.equal(f.sentTo.length, 0)
  assert.equal(f.fee, 5133) // our own small speed-up fee, kept by phantom
  const s = describe(f, look())
  assert.equal(s.kind, 'close')
  assert.equal(s.sentence, 'Your USDC account was closed. 0.000754 SOL of rent came back to you.')
  assert.equal(s.extra[0], 'Its last 0.000001 USDC was burned first, because an account only closes when it is empty.')
})

const FAKER = 'JCJVrxXRF6cvfox2KF572ssh3mZh2iGh3KsWV2CWxArV'

test('a token named with look-alike letters is called a fake, never "USDT"', () => {
  const f = extractFacts(tx('fakeswap'), FAKER)
  const fake = f.tokens[0].mint
  const s = describe(f, look({ unlisted: { [fake]: 'ՍՏⅮТ' } }))
  assert.equal(s.tag, 'careful')
  assert.equal(s.sentence, 'You swapped 0.00262 SOL for 1,26,07,15,079 of a fake "USDT".')
  assert.match(s.extra[0], /^A new fake "USDT" account was opened/)
  assert.equal(s.tagText, 'Careful: this is not real USDT.')
  assert.ok(!s.sentence.includes('ՍՏⅮТ'))
})

test('sending a fake coin is flagged too, and real names are left alone', () => {
  const f = extractFacts(tx('fakesend'), FAKER)
  const fake = f.tokens[0].mint
  const s = describe(f, look({ unlisted: { [fake]: 'ՍЅᎠТ' } }))
  assert.equal(s.tag, 'careful')
  assert.match(s.sentence, /^You sent 30,000 of a fake "USDT" to BMHG…vmod\.$/)
  const real = describe(f, look({ symbols: { [fake]: 'wUSDT' } }))
  assert.notEqual(real.tag, 'careful')
})

// finds solana wallets the standard way (phantom, solflare, backpack all do this)
import { b58 } from './format.js'

const found = []
const listeners = new Set()

function register(...wallets) {
  for (const w of wallets) if (!found.includes(w)) found.push(w)
  for (const fn of listeners) fn()
  return () => {}
}
window.addEventListener('wallet-standard:register-wallet', (e) => {
  try {
    e.detail({ register })
  } catch {}
})
try {
  window.dispatchEvent(new CustomEvent('wallet-standard:app-ready', { detail: { register } }))
} catch {}

export function wallets() {
  return found.filter(
    (w) =>
      (w.chains || []).some((c) => c.startsWith('solana:')) &&
      w.features?.['standard:connect'] &&
      w.features?.['solana:signAndSendTransaction'],
  )
}

export const onWallets = (fn) => listeners.add(fn)

export async function connect(w) {
  const r = await w.features['standard:connect'].connect()
  return (r?.accounts ?? w.accounts ?? [])[0] ?? null
}

// the person switched account in their wallet
export const onAccount = (w, fn) => w.features['standard:events']?.on('change', (e) => e.accounts?.[0] && fn(e.accounts[0]))

export const disconnect = (w) => w.features['standard:disconnect']?.disconnect().catch(() => {})

export async function signAndSend(w, account, base64) {
  const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0))
  const [res] = await w.features['solana:signAndSendTransaction'].signAndSendTransaction({
    account,
    chain: 'solana:mainnet',
    transaction: bytes,
  })
  return b58(res.signature)
}

// on a phone there is no extension, so open this page inside the wallet app's browser
export function phoneLinks(url) {
  const u = encodeURIComponent(url)
  const ref = encodeURIComponent(location.origin)
  return [
    { name: 'Phantom', href: `https://phantom.app/ul/browse/${u}?ref=${ref}` },
    { name: 'Solflare', href: `https://solflare.com/ul/v1/browse/${u}?ref=${ref}` },
  ]
}

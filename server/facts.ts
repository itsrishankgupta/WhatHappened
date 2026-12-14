// turns one raw transaction (getTransaction, jsonParsed) into plain facts about one wallet.
// no network here, so it can be tested on saved transactions.
import { CORE, TIP_ACCOUNTS, WSOL, appName } from './programs.ts'

export type TokenBalance = {
  accountIndex: number
  mint: string
  owner?: string
  programId?: string
  uiTokenAmount: { amount: string; decimals: number }
}

export type Ix = {
  programId: string
  program?: string
  parsed?: { type: string; info: Record<string, any> } | string
  accounts?: string[]
  data?: string
}

export type RawTx = {
  slot: number
  blockTime: number | null
  meta: {
    err: unknown
    fee: number
    preBalances: number[]
    postBalances: number[]
    preTokenBalances?: TokenBalance[] | null
    postTokenBalances?: TokenBalance[] | null
    innerInstructions?: { index: number; instructions: Ix[] }[] | null
    logMessages?: string[] | null
  } | null
  transaction: {
    signatures: string[]
    message: {
      accountKeys: { pubkey: string; signer: boolean; writable: boolean }[]
      instructions: Ix[]
    }
  }
}

export type Change = { mint: string; raw: bigint; decimals: number }

export type FailReason = 'slippage' | 'funds' | 'compute' | 'expired' | 'other'

export type Facts = {
  sig: string
  time: number | null
  ok: boolean
  failReason: FailReason | null
  wallet: string
  feePayer: string
  walletSigned: boolean
  fee: number // lamports this wallet paid as network fee
  tips: number // lamports this wallet paid as jito tips
  sol: bigint // real sol change in lamports, wrapped sol included, fee/rent/tips taken out
  tokens: Change[] // other tokens, net change for this wallet
  opened: { account: string; mint: string; rent: number; paidBy: string | null }[]
  closed: { account: string; mint: string; rent: number; to: string | null }[]
  appDeposits: number // lamports the wallet put into accounts an app opened (mostly refundable)
  excessBack: number // lamports back from WithdrawExcessLamports
  feeInTokens: Change[] // gasless: what the app that paid the sol fee took in tokens instead
  burned: Change[] // tokens the wallet destroyed on purpose (crumbs burned before closing an account)
  sentTo: string[]
  receivedFrom: string[]
  apps: string[] // names, or 'program:<id>' when we don't know it
}

const info = (ix: Ix) => (ix.parsed && typeof ix.parsed === 'object' ? ix.parsed : null)

export function failReason(err: unknown, logs: string[]): FailReason {
  const text = (JSON.stringify(err) + ' ' + logs.join(' ')).toLowerCase()
  // jupiter returns custom error 6001 (0x1771) for slippage
  if (text.includes('slippage') || text.includes('0x1771') || text.includes('"custom":6001')) return 'slippage'
  if (text.includes('insufficient')) return 'funds'
  if (text.includes('exceeded cus') || text.includes('computationalbudgetexceeded') || text.includes('compute units')) return 'compute'
  if (text.includes('blockhash')) return 'expired'
  return 'other'
}

const B58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz'
export function b58decode(s: string): Uint8Array {
  let n = 0n
  for (const c of s) {
    const v = B58.indexOf(c)
    if (v < 0) throw new Error('bad base58')
    n = n * 58n + BigInt(v)
  }
  const bytes: number[] = []
  while (n > 0n) {
    bytes.unshift(Number(n & 255n))
    n >>= 8n
  }
  for (const c of s) {
    if (c !== '1') break
    bytes.unshift(0)
  }
  return Uint8Array.from(bytes)
}

export function extractFacts(tx: RawTx, wallet: string): Facts {
  const meta = tx.meta
  if (!meta) throw new Error('transaction has no meta')
  const keys = tx.transaction.message.accountKeys.map((k) => k.pubkey)
  const wi = keys.indexOf(wallet)
  const pre = meta.preBalances
  const post = meta.postBalances
  const feePayer = keys[0]
  const fee = feePayer === wallet ? meta.fee : 0
  const logs = meta.logMessages ?? []
  const ok = meta.err == null

  const outer = tx.transaction.message.instructions
  const all: Ix[] = [...outer]
  for (const inner of meta.innerInstructions ?? []) all.push(...inner.instructions)

  // who opened and who closed which account in this transaction
  const created = new Map<string, string>() // account -> payer
  const createdLamports = new Map<string, number>()
  const closedTo = new Map<string, string>()
  for (const ix of all) {
    const p = info(ix)
    if (!p) continue
    if (ix.program === 'system' && (p.type === 'createAccount' || p.type === 'createAccountWithSeed')) {
      created.set(p.info.newAccount, p.info.source ?? p.info.base)
      createdLamports.set(p.info.newAccount, Number(p.info.lamports ?? 0))
    }
    if (ix.program === 'spl-associated-token-account' && (p.type === 'create' || p.type === 'createIdempotent')) {
      if (!created.has(p.info.account) && pre[keys.indexOf(p.info.account)] === 0) created.set(p.info.account, p.info.source)
    }
    if ((ix.program === 'spl-token' || ix.program === 'spl-token-2022') && p.type === 'closeAccount') {
      closedTo.set(p.info.account, p.info.destination)
    }
  }
  const transient = new Set([...created.keys()].filter((a) => closedTo.has(a)))

  const preTb = meta.preTokenBalances ?? []
  const postTb = meta.postTokenBalances ?? []
  const ownerOf = new Map<string, string>()
  for (const b of [...preTb, ...postTb]) if (b.owner) ownerOf.set(keys[b.accountIndex], b.owner)
  const mine = (b: TokenBalance) => b.owner === wallet

  // net token change per mint for this wallet
  const net = new Map<string, Change>()
  const add = (b: TokenBalance, sign: 1n | -1n) => {
    const c = net.get(b.mint) ?? { mint: b.mint, raw: 0n, decimals: b.uiTokenAmount.decimals }
    c.raw += sign * BigInt(b.uiTokenAmount.amount)
    net.set(b.mint, c)
  }
  for (const b of preTb) if (mine(b)) add(b, -1n)
  for (const b of postTb) if (mine(b)) add(b, 1n)

  const preIdx = new Set(preTb.filter(mine).map((b) => b.accountIndex))
  const postIdx = new Set(postTb.filter(mine).map((b) => b.accountIndex))

  const opened: Facts['opened'] = []
  for (const b of postTb) {
    if (!mine(b) || preIdx.has(b.accountIndex) || pre[b.accountIndex] !== 0) continue
    const acc = keys[b.accountIndex]
    if (transient.has(acc)) continue
    const wrapped = b.mint === WSOL ? Number(b.uiTokenAmount.amount) : 0
    opened.push({ account: acc, mint: b.mint, rent: post[b.accountIndex] - wrapped, paidBy: created.get(acc) ?? null })
  }
  const closed: Facts['closed'] = []
  for (const b of preTb) {
    if (!mine(b) || postIdx.has(b.accountIndex) || post[b.accountIndex] !== 0) continue
    const acc = keys[b.accountIndex]
    if (transient.has(acc)) continue
    const wrapped = b.mint === WSOL ? Number(b.uiTokenAmount.amount) : 0
    closed.push({ account: acc, mint: b.mint, rent: pre[b.accountIndex] - wrapped, to: closedTo.get(acc) ?? null })
  }

  // sol the wallet put into other new accounts (app state, positions). usually comes back later
  let appDeposits = 0
  const openedSet = new Set(opened.map((o) => o.account))
  for (const [acc, payer] of created) {
    if (payer !== wallet || transient.has(acc) || openedSet.has(acc)) continue
    if (ownerOf.get(acc) === wallet) continue
    appDeposits += createdLamports.get(acc) ?? 0
  }

  // WithdrawExcessLamports (token program instruction 38) pays the extra rent to a destination
  let excessBack = 0
  for (const ix of all) {
    if (ix.parsed || !ix.data || !ix.accounts) continue
    if (!ix.programId.startsWith('Token')) continue
    let data: Uint8Array
    try {
      data = b58decode(ix.data)
    } catch {
      continue
    }
    if (data[0] !== 38 || ix.accounts[1] !== wallet) continue
    const si = keys.indexOf(ix.accounts[0])
    if (si >= 0) excessBack += pre[si] - post[si]
  }

  // burned on purpose is not sent anywhere, so keep it out of the token changes
  const burned: Change[] = []
  for (const ix of all) {
    const p = info(ix)
    if (!p || (ix.program !== 'spl-token' && ix.program !== 'spl-token-2022') || (p.type !== 'burn' && p.type !== 'burnChecked')) continue
    const src = p.info.account as string
    if ((ownerOf.get(src) ?? p.info.authority) !== wallet) continue
    const bal = [...preTb, ...postTb].find((b) => keys[b.accountIndex] === src)
    const mint = p.info.mint ?? bal?.mint
    const decimals = p.info.tokenAmount?.decimals ?? bal?.uiTokenAmount.decimals
    if (!mint || decimals == null) continue
    const raw = BigInt(p.info.tokenAmount?.amount ?? p.info.amount ?? 0)
    const c = burned.find((x) => x.mint === mint)
    if (c) c.raw += raw
    else burned.push({ mint, raw, decimals })
    const n = net.get(mint)
    if (n) n.raw += raw
  }

  let tips = 0
  const feeInTokens: Change[] = []
  const sentTo = new Set<string>()
  const receivedFrom = new Set<string>()
  for (const ix of all) {
    const p = info(ix)
    if (!p) continue
    if (ix.program === 'system' && p.type === 'transfer') {
      const { source, destination, lamports } = p.info
      if (source === wallet && TIP_ACCOUNTS.has(destination)) tips += Number(lamports)
      else if (source === wallet && destination !== wallet && ownerOf.get(destination) !== wallet && !created.has(destination)) sentTo.add(destination)
      else if (destination === wallet && source !== wallet) receivedFrom.add(source)
    }
    if ((ix.program === 'spl-token' || ix.program === 'spl-token-2022') && (p.type === 'transfer' || p.type === 'transferChecked')) {
      const src = p.info.source as string
      const dst = p.info.destination as string
      const srcOwner = ownerOf.get(src) ?? p.info.authority ?? p.info.multisigAuthority
      const dstOwner = ownerOf.get(dst) ?? dst
      if (srcOwner === wallet && dstOwner === feePayer && feePayer !== wallet) {
        const bal = [...preTb, ...postTb].find((b) => keys[b.accountIndex] === src)
        const mint = p.info.mint ?? bal?.mint
        const decimals = p.info.tokenAmount?.decimals ?? bal?.uiTokenAmount.decimals
        const raw = BigInt(p.info.tokenAmount?.amount ?? p.info.amount ?? 0)
        if (mint && decimals != null) {
          const c = feeInTokens.find((x) => x.mint === mint)
          if (c) c.raw += raw
          else feeInTokens.push({ mint, raw, decimals })
        }
      } else if (srcOwner === wallet && dstOwner !== wallet) sentTo.add(dstOwner)
      else if (dstOwner === wallet && srcOwner && srcOwner !== wallet) receivedFrom.add(srcOwner)
    }
  }

  // only a small slice counts as the fee. a market maker that pays the fee and takes the whole
  // amount is the other side of a swap, not a fee
  for (const fee of [...feeInTokens]) {
    const out = -(net.get(fee.mint)?.raw ?? 0n)
    if (out <= 0n || fee.raw * 20n > out) {
      feeInTokens.splice(feeInTokens.indexOf(fee), 1)
      sentTo.add(feePayer)
    }
  }

  const rentPaid = opened.filter((o) => o.paidBy === wallet).reduce((s, o) => s + o.rent, 0)
  const rentBack = closed.filter((c) => c.to === wallet).reduce((s, c) => s + c.rent, 0)
  const nativeDelta = wi >= 0 ? post[wi] - pre[wi] : 0
  const wsol = net.get(WSOL)?.raw ?? 0n
  net.delete(WSOL)
  const sol = BigInt(nativeDelta + fee + rentPaid + appDeposits + tips - rentBack - excessBack) + wsol

  const apps: string[] = []
  const pick = (list: Ix[]) => {
    for (const ix of list) {
      if (CORE.has(ix.programId)) continue
      const name = appName(ix.programId) ?? `program:${ix.programId}`
      if (!apps.includes(name)) apps.push(name)
    }
  }
  pick(outer)
  if (!apps.length) pick(all)

  return {
    sig: tx.transaction.signatures[0],
    time: tx.blockTime,
    ok,
    failReason: ok ? null : failReason(meta.err, logs),
    wallet,
    feePayer,
    walletSigned: tx.transaction.message.accountKeys.some((k) => k.pubkey === wallet && k.signer),
    fee,
    tips,
    sol,
    tokens: [...net.values()].filter((c) => c.raw !== 0n),
    opened,
    closed,
    appDeposits,
    excessBack,
    feeInTokens,
    burned,
    sentTo: [...sentTo],
    receivedFrom: [...receivedFrom],
    apps,
  }
}

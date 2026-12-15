// rent you can take back: close empty token accounts, burn a crumb worth under ₹1 and close,
// and pull the extra rent out of accounts opened before the rent cut (SIMD-0437,
// WithdrawExcessLamports). nothing else.
import { ComputeBudgetProgram, PublicKey, Transaction, TransactionInstruction } from '@solana/web3.js'
import { rpc, type Env } from './rpc.ts'
import { TOKEN_2022, TOKEN_PROGRAM } from './programs.ts'
import { priceNow, tokenInfo } from './coingecko.ts'

const CLOSE = 9
const BURN_CHECKED = 15
const WITHDRAW_EXCESS = 38
// a swap with "max" often leaves one tiny unit behind, and that locks the whole rent
const CRUMB_INR = 1
const FEE = 5000 // one signature
const PER_TX = 20
// a small speed-up fee of our own. without one, phantom adds its own (it added 75,000 lamports in our test)
const MICRO_LAMPORTS_PER_CU = 100_000

export type RentAccount = {
  account: string
  mint: string
  program: string
  action: 'close' | 'excess' | 'burn'
  back: number // lamports
  burn?: { raw: string; decimals: number; inr: number; value?: number | null }
  symbol?: string | null
}

// rupees for one whole token, only for real tokens (listed, or with real buyers)
type Prices = Map<string, number>

async function pricesFor(env: Env, mints: string[]): Promise<Prices> {
  const out: Prices = new Map()
  if (!mints.length) return out
  const infos = await tokenInfo(env, mints).catch(() => new Map())
  const ids = [...infos.values()].map((i) => i.coinId).filter((x): x is string => !!x)
  const now = await priceNow(env, ids, 'inr').catch(() => new Map<string, number>())
  const fx = now.get('usd-coin')
  for (const [mint, i] of infos) {
    if (i.coinId && now.has(i.coinId)) out.set(mint, now.get(i.coinId)!)
    else if ((i.reserveUsd ?? 0) >= 1000 && i.priceUsd != null && fx) out.set(mint, i.priceUsd * fx)
  }
  return out
}

type Parsed = {
  pubkey: string
  account: {
    lamports: number
    space?: number
    owner: string
    data: { parsed?: { info: Record<string, any> }; space?: number }
  }
}

const minCache = new Map<number, Promise<number>>()
function minRent(env: Env, size: number) {
  if (!minCache.has(size)) minCache.set(size, rpc<number>(env, 'getMinimumBalanceForRentExemption', [size]))
  return minCache.get(size)!
}

async function judge(env: Env, owner: string, a: Parsed, prices: Prices): Promise<RentAccount | null> {
  const info = a.account.data.parsed?.info
  if (!info || info.owner !== owner) return null
  if (info.state === 'frozen') return null
  const amount = BigInt(info.tokenAmount?.amount ?? '0')
  const program = a.account.owner
  // token-2022 accounts holding withheld fees can't close until those are harvested
  const withheld = (info.extensions ?? []).some((e: any) => e.extension === 'transferFeeAmount' && Number(e.state?.withheldAmount ?? 0) > 0)
  if (amount === 0n) {
    if (withheld) return null
    if (info.closeAuthority && info.closeAuthority !== owner) return null
    return { account: a.pubkey, mint: info.mint, program, action: 'close', back: a.account.lamports }
  }
  // wrapped sol can't use the excess instruction, and we never unwrap someone's sol for them
  if (info.isNative) return null
  const decimals = Number(info.tokenAmount?.decimals ?? 0)
  const perToken = prices.get(info.mint)
  const closable = !withheld && (!info.closeAuthority || info.closeAuthority === owner) && !info.delegate
  if (perToken != null && closable) {
    const inr = (Number(amount) / 10 ** decimals) * perToken
    if (inr < CRUMB_INR) {
      return { account: a.pubkey, mint: info.mint, program, action: 'burn', back: a.account.lamports, burn: { raw: amount.toString(), decimals, inr } }
    }
  }
  const size = a.account.space ?? a.account.data.space ?? 165
  const min = await minRent(env, size)
  const extra = a.account.lamports - min
  if (extra <= 0) return null
  return { account: a.pubkey, mint: info.mint, program, action: 'excess', back: extra }
}

export async function scanRent(env: Env, owner: string) {
  const lists = await Promise.all(
    [TOKEN_PROGRAM, TOKEN_2022].map((programId) =>
      rpc<{ value: Parsed[] }>(env, 'getTokenAccountsByOwner', [owner, { programId }, { encoding: 'jsonParsed', commitment: 'confirmed' }]),
    ),
  )
  const all = lists.flatMap((l) => l.value)
  const holding = all.filter((a) => a.account.data.parsed?.info?.tokenAmount?.amount !== '0').map((a) => a.account.data.parsed!.info.mint as string)
  const prices = await pricesFor(env, [...new Set(holding)])
  const judged = (await Promise.all(all.map((a) => judge(env, owner, a, prices)))).filter((x): x is RentAccount => !!x)
  judged.sort((a, b) => b.back - a.back)
  return {
    accounts: judged,
    back: judged.reduce((s, a) => s + a.back, 0),
    tokenAccounts: all.length,
  }
}

// for one transaction: can the accounts it opened give anything back today?
export async function reclaimableNow(env: Env, owner: string, accounts: string[]) {
  const out = new Map<string, number>()
  if (!accounts.length) return out
  const r = await rpc<{ value: (Parsed['account'] | null)[] }>(env, 'getMultipleAccounts', [accounts, { encoding: 'jsonParsed', commitment: 'confirmed' }])
  const mints = r.value.map((acc) => acc?.data.parsed?.info?.mint).filter((m): m is string => !!m)
  const prices = await pricesFor(env, [...new Set(mints)])
  await Promise.all(
    r.value.map(async (acc, i) => {
      if (!acc) return
      const j = await judge(env, owner, { pubkey: accounts[i], account: acc }, prices)
      if (j) out.set(accounts[i], j.back)
    }),
  )
  return out
}

function instructions(a: RentAccount, owner: PublicKey): TransactionInstruction[] {
  const program = new PublicKey(a.program)
  const account = new PublicKey(a.account)
  const back = (code: number) =>
    new TransactionInstruction({
      programId: program,
      keys: [
        { pubkey: account, isSigner: false, isWritable: true },
        { pubkey: owner, isSigner: false, isWritable: true }, // the sol goes back to the owner, nowhere else
        { pubkey: owner, isSigner: true, isWritable: false },
      ],
      data: Buffer.from([code]),
    })
  if (a.action === 'excess') return [back(WITHDRAW_EXCESS)]
  if (a.action === 'close') return [back(CLOSE)]
  const data = Buffer.alloc(10)
  data[0] = BURN_CHECKED
  data.writeBigUInt64LE(BigInt(a.burn!.raw), 1)
  data[9] = a.burn!.decimals
  const burn = new TransactionInstruction({
    programId: program,
    keys: [
      { pubkey: account, isSigner: false, isWritable: true },
      { pubkey: new PublicKey(a.mint), isSigner: false, isWritable: true },
      { pubkey: owner, isSigner: true, isWritable: false },
    ],
    data,
  })
  return [burn, back(CLOSE)]
}

type Sim = { err: unknown; logs: string[] | null; unitsConsumed?: number; accounts?: ({ lamports: number } | null)[] | null }

async function simulate(env: Env, b64: string, owner: string) {
  const r = await rpc<{ value: Sim }>(env, 'simulateTransaction', [
    b64,
    { encoding: 'base64', sigVerify: false, replaceRecentBlockhash: true, commitment: 'confirmed', accounts: { encoding: 'base64', addresses: [owner] } },
  ])
  return r.value
}

// builds the transactions (unsigned) and checks each one on a simulation first
export async function buildRentBack(env: Env, owner: string, cur = 'usd') {
  const scan = await scanRent(env, owner)
  const names = await tokenInfo(env, scan.accounts.slice(0, 60).map((a) => a.mint)).catch(() => new Map())
  for (const a of scan.accounts) a.symbol = names.get(a.mint)?.symbol ?? null
  const ownerKey = new PublicKey(owner)
  const before = await rpc<{ value: number }>(env, 'getBalance', [owner, { commitment: 'confirmed' }])
  const { value: bh } = await rpc<{ value: { blockhash: string; lastValidBlockHeight: number } }>(env, 'getLatestBlockhash', [{ commitment: 'confirmed' }])

  const txs: { base64: string; accounts: RentAccount[]; back: number; fee: number; ok: boolean; error: string | null; balanceAfter: number | null }[] = []
  const build = (batch: RentAccount[], budget?: { units: number }) => {
    const tx = new Transaction({ feePayer: ownerKey, blockhash: bh.blockhash, lastValidBlockHeight: bh.lastValidBlockHeight })
    if (budget) {
      tx.add(ComputeBudgetProgram.setComputeUnitLimit({ units: budget.units }))
      tx.add(ComputeBudgetProgram.setComputeUnitPrice({ microLamports: MICRO_LAMPORTS_PER_CU }))
    }
    for (const a of batch) tx.add(...instructions(a, ownerKey))
    return tx.serialize({ requireAllSignatures: false, verifySignatures: false }).toString('base64')
  }
  let pool = scan.accounts.filter((a) => a.back > FEE)
  // one transaction for now, the biggest ones first. the page offers "again" for the rest
  for (let tries = 0; tries < 4 && pool.length; tries++) {
    const batch: RentAccount[] = []
    let room = 26 // account keys that fit comfortably in one transaction
    for (const a of pool) {
      const need = a.action === 'burn' ? 2 : 1
      if (need > room || batch.length >= PER_TX) break
      batch.push(a)
      room -= need
    }
    // first run measures the work, so the speed-up fee pays for exactly that much
    const probe = await simulate(env, build(batch), owner)
    const probeErr = probe.err as { InstructionError?: [number, unknown] } | null
    if (probeErr?.InstructionError) {
      // drop the account that failed and try again (a burn is two instructions)
      let ix = probeErr.InstructionError[0]
      const bad = batch.find((a) => (ix -= a.action === 'burn' ? 2 : 1) < 0)
      pool = pool.filter((a) => a !== bad)
      continue
    }
    const units = Math.ceil((probe.unitsConsumed ?? 2000 + 3000 * batch.length) * 1.25) + 1000
    const base64 = build(batch, { units })
    const sim = await simulate(env, base64, owner)
    const err = sim.err
    const fee = FEE + Math.ceil((units * MICRO_LAMPORTS_PER_CU) / 1_000_000)
    txs.push({
      base64,
      accounts: batch,
      back: batch.reduce((s, a) => s + a.back, 0),
      fee,
      ok: !err,
      error: err ? JSON.stringify(err) : null,
      balanceAfter: sim.accounts?.[0]?.lamports ?? null,
    })
    break
  }
  const none = () => new Map<string, number>()
  const now = await priceNow(env, ['solana'], cur).catch(none)
  const inr = cur === 'inr' ? now : await priceNow(env, ['solana'], 'inr').catch(none)
  const solPrice = now.get('solana') ?? null
  const perInr = solPrice != null && inr.get('solana') ? solPrice / inr.get('solana')! : null
  for (const t of txs) for (const a of t.accounts) if (a.burn) a.burn.value = perInr != null ? a.burn.inr * perInr : null
  return {
    owner,
    cur,
    solPrice,
    balanceBefore: before.value,
    fee: txs[0]?.fee ?? FEE,
    totalBack: scan.back,
    accountsTotal: scan.accounts.length,
    txs,
  }
}

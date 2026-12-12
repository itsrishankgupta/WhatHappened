// rent you can take back: close empty token accounts, and pull the extra rent out of
// accounts opened before the rent cut (SIMD-0437, WithdrawExcessLamports). nothing else.
import { PublicKey, Transaction, TransactionInstruction } from '@solana/web3.js'
import { rpc, type Env } from './rpc.ts'
import { TOKEN_2022, TOKEN_PROGRAM } from './programs.ts'
import { inrNow, tokenInfo } from './coingecko.ts'

const CLOSE = 9
const WITHDRAW_EXCESS = 38
const FEE = 5000 // one signature
const PER_TX = 20

export type RentAccount = {
  account: string
  mint: string
  program: string
  action: 'close' | 'excess'
  back: number // lamports
  symbol?: string | null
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

async function judge(env: Env, owner: string, a: Parsed): Promise<RentAccount | null> {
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
  const judged = (await Promise.all(all.map((a) => judge(env, owner, a)))).filter((x): x is RentAccount => !!x)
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
  await Promise.all(
    r.value.map(async (acc, i) => {
      if (!acc) return
      const j = await judge(env, owner, { pubkey: accounts[i], account: acc })
      if (j) out.set(accounts[i], j.back)
    }),
  )
  return out
}

function instruction(a: RentAccount, owner: PublicKey) {
  return new TransactionInstruction({
    programId: new PublicKey(a.program),
    keys: [
      { pubkey: new PublicKey(a.account), isSigner: false, isWritable: true },
      { pubkey: owner, isSigner: false, isWritable: true }, // the sol goes back to the owner, nowhere else
      { pubkey: owner, isSigner: true, isWritable: false },
    ],
    data: Buffer.from([a.action === 'close' ? CLOSE : WITHDRAW_EXCESS]),
  })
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
export async function buildRentBack(env: Env, owner: string) {
  const scan = await scanRent(env, owner)
  const names = await tokenInfo(env, scan.accounts.slice(0, 60).map((a) => a.mint)).catch(() => new Map())
  for (const a of scan.accounts) a.symbol = names.get(a.mint)?.symbol ?? null
  const ownerKey = new PublicKey(owner)
  const before = await rpc<{ value: number }>(env, 'getBalance', [owner, { commitment: 'confirmed' }])
  const { value: bh } = await rpc<{ value: { blockhash: string; lastValidBlockHeight: number } }>(env, 'getLatestBlockhash', [{ commitment: 'confirmed' }])

  const txs: { base64: string; accounts: RentAccount[]; back: number; ok: boolean; error: string | null; balanceAfter: number | null }[] = []
  let pool = scan.accounts.filter((a) => a.back > FEE)
  // one transaction for now, the biggest ones first. the page offers "again" for the rest
  for (let tries = 0; tries < 4 && pool.length; tries++) {
    const batch = pool.slice(0, PER_TX)
    const tx = new Transaction({ feePayer: ownerKey, blockhash: bh.blockhash, lastValidBlockHeight: bh.lastValidBlockHeight })
    for (const a of batch) tx.add(instruction(a, ownerKey))
    const base64 = tx.serialize({ requireAllSignatures: false, verifySignatures: false }).toString('base64')
    const sim = await simulate(env, base64, owner)
    const err = sim.err as { InstructionError?: [number, unknown] } | null
    if (err?.InstructionError) {
      // drop the account that failed and try again
      const bad = batch[err.InstructionError[0]]
      pool = pool.filter((a) => a !== bad)
      continue
    }
    const back = batch.reduce((s, a) => s + a.back, 0)
    txs.push({
      base64,
      accounts: batch,
      back,
      ok: !err,
      error: err ? JSON.stringify(err) : null,
      balanceAfter: sim.accounts?.[0]?.lamports ?? null,
    })
    break
  }
  const solInr = (await inrNow(env, ['solana']).catch(() => new Map<string, number>())).get('solana') ?? null
  return {
    owner,
    solInr,
    balanceBefore: before.value,
    fee: FEE,
    totalBack: scan.back,
    accountsTotal: scan.accounts.length,
    txs,
  }
}

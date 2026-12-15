// builds the payment for an address we just checked, so nobody has to copy one from their history.
// unsigned: only the person's own wallet can send it
import { ComputeBudgetProgram, PublicKey, SystemProgram, Transaction, TransactionInstruction } from '@solana/web3.js'
import { rpc, type Env } from './rpc.ts'
import { TOKEN_2022, TOKEN_PROGRAM } from './programs.ts'

const ATA = new PublicKey('ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL')
const MICRO_LAMPORTS_PER_CU = 100_000

export class PayError extends Error {}

const ataOf = (owner: PublicKey, mint: PublicKey, program: PublicKey) => PublicKey.findProgramAddressSync([owner.toBuffer(), program.toBuffer(), mint.toBuffer()], ATA)[0]

// "12.5" -> 12500000n, no floats near money
export function toRaw(amount: string, decimals: number): bigint {
  const m = amount.trim().match(/^(\d{1,18})(?:\.(\d*))?$/)
  if (!m) throw new PayError('Type an amount like 20 or 12.5.')
  const frac = m[2] ?? ''
  if (frac.length > decimals && /[1-9]/.test(frac.slice(decimals))) throw new PayError(`This coin has only ${decimals} decimals.`)
  const raw = BigInt(m[1] + frac.slice(0, decimals).padEnd(decimals, '0'))
  if (raw === 0n) throw new PayError('Type an amount above zero.')
  return raw
}

type Sim = { err: any; logs: string[] | null; unitsConsumed?: number }

export async function buildPayment(env: Env, ask: { from: string; to: string; mint: string; amount: string }) {
  const from = new PublicKey(ask.from)
  const to = new PublicKey(ask.to)
  const ixs: TransactionInstruction[] = []
  let opens = 0

  if (ask.mint === 'SOL') {
    ixs.push(SystemProgram.transfer({ fromPubkey: from, toPubkey: to, lamports: toRaw(ask.amount, 9) }))
  } else {
    const mint = new PublicKey(ask.mint)
    const { value: m } = await rpc<{ value: any }>(env, 'getAccountInfo', [ask.mint, { encoding: 'jsonParsed', commitment: 'confirmed' }])
    if (m?.data?.parsed?.type !== 'mint' || ![TOKEN_PROGRAM, TOKEN_2022].includes(m.owner)) throw new PayError("That isn't a coin on Solana.")
    const program = new PublicKey(m.owner)
    const decimals: number = m.data.parsed.info.decimals
    const raw = toRaw(ask.amount, decimals)
    const source = ataOf(from, mint, program)
    const dest = ataOf(to, mint, program)
    const { value } = await rpc<{ value: any[] }>(env, 'getMultipleAccounts', [[source.toBase58(), dest.toBase58()], { encoding: 'jsonParsed', commitment: 'confirmed' }])
    const have = BigInt(value[0]?.data?.parsed?.info?.tokenAmount?.amount ?? '0')
    if (have < raw) throw new PayError(`You have ${Number(have) / 10 ** decimals} of this coin, not enough for that.`)
    if (!value[1]) {
      opens = await rpc<number>(env, 'getMinimumBalanceForRentExemption', [m.owner === TOKEN_2022 ? 182 : 165])
      ixs.push(
        new TransactionInstruction({
          programId: ATA,
          keys: [
            { pubkey: from, isSigner: true, isWritable: true },
            { pubkey: dest, isSigner: false, isWritable: true },
            { pubkey: to, isSigner: false, isWritable: false },
            { pubkey: mint, isSigner: false, isWritable: false },
            { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
            { pubkey: program, isSigner: false, isWritable: false },
          ],
          data: Buffer.from([1]), // create only if it isn't there
        }),
      )
    }
    const data = Buffer.alloc(10)
    data[0] = 12 // TransferChecked
    data.writeBigUInt64LE(raw, 1)
    data[9] = decimals
    ixs.push(
      new TransactionInstruction({
        programId: program,
        keys: [
          { pubkey: source, isSigner: false, isWritable: true },
          { pubkey: mint, isSigner: false, isWritable: false },
          { pubkey: dest, isSigner: false, isWritable: true },
          { pubkey: from, isSigner: true, isWritable: false },
        ],
        data,
      }),
    )
  }

  const { value: bh } = await rpc<{ value: { blockhash: string; lastValidBlockHeight: number } }>(env, 'getLatestBlockhash', [{ commitment: 'confirmed' }])
  const build = (units?: number) => {
    const tx = new Transaction({ feePayer: from, blockhash: bh.blockhash, lastValidBlockHeight: bh.lastValidBlockHeight })
    if (units) tx.add(ComputeBudgetProgram.setComputeUnitLimit({ units }), ComputeBudgetProgram.setComputeUnitPrice({ microLamports: MICRO_LAMPORTS_PER_CU }))
    return tx.add(...ixs).serialize({ requireAllSignatures: false, verifySignatures: false }).toString('base64')
  }
  const simulate = async (b64: string) =>
    (await rpc<{ value: Sim }>(env, 'simulateTransaction', [b64, { encoding: 'base64', sigVerify: false, replaceRecentBlockhash: true, commitment: 'confirmed' }])).value
  const probe = await simulate(build())
  if (probe.err) throw new PayError(why(probe))
  const units = Math.ceil((probe.unitsConsumed ?? 60_000) * 1.25) + 1000
  const base64 = build(units)
  const sim = await simulate(base64)
  if (sim.err) throw new PayError(why(sim))
  return { base64, fee: 5000 + Math.ceil((units * MICRO_LAMPORTS_PER_CU) / 1_000_000), opens, lastValidBlockHeight: bh.lastValidBlockHeight }
}

function why(s: Sim) {
  const text = JSON.stringify(s.err) + (s.logs ?? []).join(' ')
  if (/insufficient lamports|InsufficientFunds|AccountNotFound|InvalidAccountForFee/i.test(text)) return 'Not enough SOL in your wallet for this payment and its fee.'
  return 'The test run failed, so nothing was sent.'
}

// processed, then confirmed. null = the network hasn't seen it yet
export async function payStatus(env: Env, sig: string) {
  const { value } = await rpc<{ value: ({ err: unknown; confirmationStatus: string } | null)[] }>(env, 'getSignatureStatuses', [[sig]])
  const s = value[0]
  if (!s) return { state: 'waiting' as const }
  if (s.err) return { state: 'failed' as const }
  return { state: s.confirmationStatus === 'processed' ? ('waiting' as const) : ('arrived' as const) }
}

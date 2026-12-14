// token names that copy a big coin with letters from other alphabets (ՍՏⅮТ is not USDT)
import { USDC, USDT, WSOL } from './programs.ts'

// letters that look latin but aren't: cyrillic, greek, armenian, cherokee and friends
const LOOKS: Record<string, string> = {
  А: 'A', В: 'B', С: 'C', Е: 'E', Н: 'H', І: 'I', Ј: 'J', К: 'K', М: 'M', О: 'O', Р: 'P', Ѕ: 'S', Т: 'T', Х: 'X', У: 'Y', Ԁ: 'D', Ԛ: 'Q', Ԝ: 'W',
  а: 'a', с: 'c', е: 'e', о: 'o', р: 'p', ѕ: 's', х: 'x', у: 'y', і: 'i', ј: 'j', ԁ: 'd',
  Α: 'A', Β: 'B', Ε: 'E', Ζ: 'Z', Η: 'H', Ι: 'I', Κ: 'K', Μ: 'M', Ν: 'N', Ο: 'O', Ρ: 'P', Τ: 'T', Υ: 'Y', Χ: 'X', ο: 'o', ν: 'v',
  Ս: 'U', Տ: 'S', Օ: 'O', Ո: 'N', Ⴝ: 'S', ս: 'u', օ: 'o',
  Ꭰ: 'D', Ꭱ: 'R', Ꭲ: 'T', Ꭺ: 'A', Ᏼ: 'B', Ꮯ: 'C', Ꭼ: 'E', Ꮋ: 'H', Ꭻ: 'J', Ꮶ: 'K', Ꮮ: 'L', Ꮇ: 'M', Ꮲ: 'P', Ꮪ: 'S', Ꮩ: 'V', Ꮃ: 'W', Ꮤ: 'W', Ꮖ: 'I', Ꮓ: 'Z',
  '0': 'O',
}

export function skeleton(s: string): string {
  // nfkc turns fullwidth letters and roman numerals (Ⅾ) into plain ones
  return [...s.normalize('NFKC')].map((c) => LOOKS[c] ?? c).join('').toUpperCase().replace(/[^A-Z]/g, '')
}

const REAL: Record<string, string> = { USDT: USDT, USDC: USDC, SOL: WSOL }

// returns the coin it pretends to be, or null
export function impostorOf(mint: string, symbol: string | null | undefined, listed: boolean): string | null {
  if (!symbol || listed) return null
  const real = REAL[skeleton(symbol)]
  return real && real !== mint ? skeleton(symbol) : null
}

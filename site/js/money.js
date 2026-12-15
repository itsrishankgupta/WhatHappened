// money and numbers, used by the page and the server
export const CURRENCIES = {
  usd: ['USD', 'US dollar'],
  inr: ['INR', 'Indian rupee'],
  eur: ['EUR', 'Euro'],
  gbp: ['GBP', 'British pound'],
  php: ['PHP', 'Philippine peso'],
  idr: ['IDR', 'Indonesian rupiah'],
  vnd: ['VND', 'Vietnamese dong'],
  brl: ['BRL', 'Brazilian real'],
  mxn: ['MXN', 'Mexican peso'],
  try: ['TRY', 'Turkish lira'],
  pkr: ['PKR', 'Pakistani rupee'],
  aed: ['AED', 'UAE dirham'],
  sgd: ['SGD', 'Singapore dollar'],
  cad: ['CAD', 'Canadian dollar'],
  aud: ['AUD', 'Australian dollar'],
}
const REGION = { IN: 'inr', GB: 'gbp', PH: 'php', ID: 'idr', VN: 'vnd', BR: 'brl', MX: 'mxn', TR: 'try', PK: 'pkr', AE: 'aed', SG: 'sgd', CA: 'cad', AU: 'aud' }
const EURO = ['DE', 'FR', 'ES', 'IT', 'NL', 'PT', 'IE', 'AT', 'BE', 'FI', 'GR']

export const okCur = (c) => (c && Object.hasOwn(CURRENCIES, String(c).toLowerCase()) ? String(c).toLowerCase() : 'usd')

export function curForLocale(locale, zone) {
  if (zone === 'Asia/Kolkata' || zone === 'Asia/Calcutta') return 'inr'
  const region = String(locale ?? '').split('-').pop().toUpperCase()
  return REGION[region] ?? (EURO.includes(region) ? 'eur' : 'usd')
}

const fmts = new Map()
function fmt(cur, digits) {
  const key = cur + digits
  if (!fmts.has(key)) {
    fmts.set(
      key,
      new Intl.NumberFormat(cur === 'inr' ? 'en-IN' : 'en-US', {
        style: 'currency',
        currency: CURRENCIES[cur][0],
        currencyDisplay: ['mxn', 'cad', 'aud', 'sgd'].includes(cur) ? 'symbol' : 'narrowSymbol',
        minimumFractionDigits: digits,
        maximumFractionDigits: digits,
      }),
    )
  }
  return fmts.get(key)
}

// rupees read fine without paise, dollars don't
const BIG = { inr: 10, php: 100, try: 100, mxn: 100, pkr: 10, idr: 1, vnd: 1 }
export function money(n, cur = 'usd') {
  if (n == null) return 'no price'
  const c = okCur(cur)
  const a = Math.abs(n)
  if (a > 0 && a < 0.01) return `less than ${fmt(c, 2).format(0.01)}`
  return fmt(c, a >= (BIG[c] ?? 1000) ? 0 : 2).format(a)
}

export function num(n, cur = 'usd') {
  const locale = okCur(cur) === 'inr' ? 'en-IN' : 'en-US'
  const a = Math.abs(n)
  if (a === 0) return '0'
  if (a >= 1000) return Math.round(a).toLocaleString(locale)
  if (a >= 1) return a.toLocaleString(locale, { maximumFractionDigits: a >= 100 ? 1 : 2 })
  return new Intl.NumberFormat(locale, { maximumSignificantDigits: 3 }).format(a)
}

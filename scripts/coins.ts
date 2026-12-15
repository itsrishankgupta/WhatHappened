// are the coin addresses we pay with the official ones? asks coingecko. run: npm run coins
import { COINS } from '../site/js/coins.js'

const IDS: Record<string, string> = { USDC: 'usd-coin', USDT: 'tether', PYUSD: 'paypal-usd', USDG: 'global-dollar', EURC: 'euro-coin' }
let bad = 0
for (const [symbol, id] of Object.entries(IDS)) {
  const r = await fetch(`https://pro-api.coingecko.com/api/v3/coins/${id}?localization=false&tickers=false&market_data=false&community_data=false&developer_data=false`, {
    headers: { 'x-cg-pro-api-key': process.env.COINGECKO_API_KEY ?? '' },
  })
  const official = (await r.json()).platforms?.solana
  const ok = official === COINS[symbol]
  if (!ok) bad++
  console.log(symbol, ok ? 'ok' : `WRONG, coingecko says ${official}`)
}
process.exit(bad ? 1 : 0)

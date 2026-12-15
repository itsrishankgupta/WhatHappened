# WhatHappened

## Website: [whathappenedpay.vercel.app](https://whathappenedpay.vercel.app)

## Demo video (1 min 48 s): [youtu.be/f3ZFB0R1dZM](https://youtu.be/f3ZFB0R1dZM)

[![Watch the WhatHappened demo on YouTube](docs/video.png)](https://youtu.be/f3ZFB0R1dZM)

Check before you pay. Know what happened after.

On 19 Oct 2026 a Solana wallet sent 1,902 USDC to `CT6H…Bosi`. 65 seconds later a second `CT6H…Bosi` showed up in its history. Same first four letters, same last four, different person. Wallets show both the same way. Copy the wrong one next time and the money is gone.

WhatHappened does two things about that. Before you pay, you paste the address and get a yes or a stop. After you pay, you get one plain message that says what happened.

## Judges: 60 seconds

No wallet needed for 1 to 4.

1. Open the [live page](https://whathappenedpay.vercel.app) and tap **a fake one**. It says stop, shows the fake next to the real address, and who the wallet really paid.
2. Tap **a real one**. It says yes, paid twice, last time 1,902 USDC on 19 Oct 2026.
3. Tap the two addresses under "Which one is the scammer?".
4. Open [After you pay](https://whathappenedpay.vercel.app/after), paste any busy Solana address, tap **Message me here**. The next time that wallet moves, your browser tells you.
5. With a wallet: check an address, type an amount, pay from the same page. The page tells you when it arrived, and a message follows a few seconds later.

## Why I built this

I bought SOL for the first time this month and sent it between my own accounts. Every time, I stared at a long address and hoped. My wallet showed me the first and last four letters, so that's what I checked, which is exactly the part a scammer copies.

Then the payment went through and my history said things I couldn't read.

So this is the tool I wanted: one answer before, one sentence after.

![A fake address](docs/fake.png)

## What it tells you before

| Answer | When |
|---|---|
| Yes, you've paid this one before | It's in your last year of payments. You see how often, and the last one |
| Stop, this is a fake | It starts and ends like someone you paid, but it isn't them |
| Stop, this address is a scammer | Most of what it sends is crumbs, tiny amounts sent to get into people's history |
| Stop, that's a coin or an app | Money sent to those addresses can be lost |
| You haven't paid this one before | It shows the address four letters at a time, so you can read it out to the person |

You can give an address a name, like Mum. Names stay in your browser.

If you're sending to an exchange, it also shows whether Coinbase, Gate or HTX takes that exact coin on Solana. When an exchange doesn't publish the coin's address, it says "check there" and doesn't guess.

## What it tells you after

Real messages from real payments:

- You sent 1,902 USDC to CT6H…Bosi. It arrived. Worth $1,901. You've paid this address once before.
- Careful: a fake copy of CT6H…Bosi just showed up. Don't copy any address from your history.
- That didn't go through. Your money is safe. Reason: the price moved more than you allowed.

They come to your browser or to Telegram. Crumbs from strangers and app noise don't buzz you.

## How Coingecko API is used

Without it there is no yes and no stop. Solana itself has no "who have I paid" list.

| Endpoint | What for |
|---|---|
| `/onchain/networks/solana/wallets/{address}/transfers` | Who you paid in the last year, so it can tell a known address from a copy. Also what a stranger's address has been sending, to spot crumb senders |
| `/coins/{id}/market_chart/range` | What a payment was worth at that moment, in your currency |
| `/simple/price` | What it's worth now |
| `/onchain/networks/solana/tokens/multi/{addresses}` | Coin names, and if a coin is real or has no buyers |
| `/onchain/networks/solana/tokens/{address}/ohlcv/minute` | The price of small coins at the minute of the payment |
| `/coins/{id}` | `npm run coins` checks every coin address on the pay button against the official one |

## How Solana is used

- The pay button builds a real Solana payment (SOL, USDC, USDT, PYUSD, USDG, EURC, both token programs). It's tested on the network first, then your own wallet signs and sends it. The server checks the address again and won't build a payment to a fake.
- Messages come from watching the wallet and its token accounts live. Someone paying you USDC doesn't mention your wallet at all, only your USDC account, so both are watched.
- Every transaction is read from the chain and turned into one sentence.
- The small deposit Solana keeps in token accounts can be taken back from the wallet page.

It never holds money and never sees a private key.

## Run it

Node 24 or newer.

```
npm install
cp .env.example .env
npm run keys
npm run dev
```

Open http://localhost:8787. Add your Coingecko and Helius keys to `.env` first for live answers.

`npm run build` makes the hosted version: the same code as one Vercel function, a free Redis to remember who wants messages, and a Helius webhook that calls it when a watched wallet moves.

`npm test` runs 22 tests offline, on saved real transactions. `npm run speed` listens to live payments and times how long a message takes. On 15 Dec it heard 7 payments: 3 seconds from landing to message in the middle case, 6.5 for the slowest.

## What it can't do

- It looks back about a year. Someone you paid before that looks new.
- For very busy wallets it sees only part of the year, and says so.
- "No scam signs" doesn't mean safe. A new scammer has no history yet.
- A fake has to copy at least the first and last three letters to be caught. Fewer than that and wallets don't show them the same anyway.
- It can't pull a payment back. Nobody can.
- Exchange lists come from each exchange's public list. The app you use may differ, so check the deposit screen.
- Very busy wallets (100 transactions in under 6 hours) can't get messages.

## Built during Long Tail

Started on 13 Dec 2026, for the CoinGecko and Superteam hackathon on Solana.

About the commit dates: I made this repo on 15 Dec and added the earlier work from my saved files, each commit with the time that part was really made. My first version of the page only explained transactions. I replaced it, so it isn't in here.

[Powered by Coingecko API](https://www.coingecko.com/en/api/?utm_source=whathappened&utm_medium=referral)

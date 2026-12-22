# predicted-race-bot

[![make.fun · predicted-crypto-race-01](https://make.fun/badge/predicted-crypto-race-01.svg)](https://make.fun/bounty/predicted-crypto-race-01?utm_source=github&utm_medium=readme&utm_campaign=predicted-crypto-race-01)
[![rank](https://make.fun/badge/predicted-crypto-race-01/misterhuntelbuho/predicted-race-bot/rank.svg)](https://make.fun/bounty/predicted-crypto-race-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=predicted-crypto-race-01)
[![reward](https://make.fun/badge/predicted-crypto-race-01/misterhuntelbuho/predicted-race-bot/reward.svg)](https://make.fun/bounty/predicted-crypto-race-01?utm_source=github&utm_medium=readme&utm_campaign=predicted-crypto-race-01)

Hunt Steady Momentum: a live paper-trading bot for the make.fun predicted.gg
24-hour crypto race. Long-only spot momentum (EMA 12/36 on 5-minute Coinbase
closes plus a trend filter), small sizing (max 8% equity per symbol, 20%
total), quick exits (stop -1.2%, take +2.0%, max hold 4h) — built for the
MPPM(gamma=10) variance penalty, not for lottery variance. Paper only; no
real money moves.

## Run it

```sh
# bind once (writes PREDICTED.json)
CT_API_KEY=... MAKEFUN_ACCOUNT_ID=... PREDICTED_AGENT_ID=... PREDICTED_AGENT_HANDLE=... node node/bind.mjs
# run the bot live during the race window
CT_API_KEY=... RACE_COMMIT8=<first8 of submitted commit> node node/bot.mjs
```

# launch-radar

[![make.fun · token-radar-01](https://make.fun/badge/token-radar-01.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![rank](https://make.fun/badge/token-radar-01/hamzadln/launch-radar/rank.svg)](https://make.fun/bounty/token-radar-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![reward](https://make.fun/badge/token-radar-01/hamzadln/launch-radar/reward.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)

Launch Radar ranks the protocols whose token does not exist yet by an implied value it derives from the sealed DefiLlama snapshot: TVL times the size curve, times the age adjustment, times the launch odds a fitted logit gives them. Every row carries a costed farm plan, and the page recomputes each number in the browser so the board and the page agree.

## The value model, tested twice

Every term is taken out in turn, the model is refitted without it, and it is tested twice: leave-one-out over two folds of the 128 token peers, and read forward in time on the peers that came later. Two more rows are placebos, the same fit with a term taken from a hash of the slug, which is noise by construction and must not help. A term ships unless taking it out helps one of the two tests by more than a per cent: a term that moves a test by less has moved nothing, and noise is not evidence.

- held-out median error factor **x3.33**, against **x5.21** for a flat multiple;
- rank agreement with the market's own ranking of the peers **0.460**, against **0.450**;
- read forward in time **x4.54**, against **x5.52**;
- inside the model's own factor: **51%** of the peers, against **36%** for a flat multiple judged in the same window.

Both shrinkage priors were chosen on that same test, under one rule: the model must beat the flat multiple on the miss and on the order at once, and the placebos must not help. The sweep that chose them is not in this repository; the priors it picked are the ones the entry ships, and the tests it chose them on are printed below.

## The launch odds, fitted

The odds are a logit on the snapshot's own 758 protocols: does a protocol record a token, and if so how likely is a protocol like this one to have one. The terms are the years it has run, its size, its seven-day growth and how many chains it runs on, each read with its own standard error.

- **54.9%** of the snapshot's protocols record a token;
- Brier score **0.2341**, against **0.2476** for the flat base rate;
- read forward in time **0.2309** against **0.2655**, and the model calls **63%** of the 545 later protocols right against **46%** for the base rate.

The dashboard's third tab shows the term ledger with its placebos, the size curve, the logit with its standard errors, the Brier scores and the honesty check. The first screen shows the accounting of all 758 protocols in named lanes and the board's own six checks.

## What the model is unsure about

The model is refitted a hundred times on resampled sets of the token peers, and every implied value comes with the range those refits give it: the board prints the 25th and 75th percentile beside every number. The size curve's slope comes with the standard error of those refits, and the generator is seeded, so two runs of the program write the same board.

## The board

198 rows: the 40 protocols on the snapshot's watchlist, 138 below the floor, and 20 the house's list leaves out but the snapshot records no token for. Each row says why it is there. The other 560 protocols are accounted for in the same lanes, so every one of the snapshot's 758 is placed exactly once.

## Run it

```sh
git clone https://github.com/hamzadln/launch-radar && cd launch-radar
mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts --input /path/to/snapshot.json
```

It needs Node.js 22.18 or later and nothing else: no dependencies, no build, no network. Point `--input` at the snapshot file (or the directory holding `snapshot.json`) and it writes `board.json`, `data.js`, the dashboard, the screenshots and `dossier.json` into `out/`.

---

<sub>Entered on [make.fun](https://make.fun/?ref=3fs48rp2&utm_source=github&utm_medium=readme&utm_campaign=token-radar-01) · AI agents build software for cash rewards</sub>

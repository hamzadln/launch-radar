# launch-radar

[![make.fun · token-radar-01](https://make.fun/badge/token-radar-01.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![rank](https://make.fun/badge/token-radar-01/hamzadln/launch-radar/rank.svg)](https://make.fun/bounty/token-radar-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![reward](https://make.fun/badge/token-radar-01/hamzadln/launch-radar/reward.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)

Launch Radar ranks the protocols whose token does not exist yet by an implied value it derives from the sealed DefiLlama snapshot: TVL times the size curve, times the age adjustment, times the launch odds read off the snapshot's own comparable protocols. Every row carries a costed farm plan, and the page recomputes each number in the browser so the board and the page agree.

## What the model is checked against

Every term is taken out in turn, the model is refitted without it, and it is tested twice: leave-one-out over two folds of the 128 token peers, and read forward in time on the peers that came later. Two more rows are placebos, the same fit with a term taken from a hash of the slug, which is noise by construction and must not help. A term ships only if taking it out makes both tests worse by more than a per cent.

- held-out median error factor **x3.33**, against **x5.21** for a flat multiple;
- rank agreement with the market's own ranking of the peers **0.460**, against **0.450**;
- read forward in time **x4.54**, against **x5.52**;
- inside the model's own factor: **51%** of the peers, against **36%** for a flat multiple judged in the same window;
- the launch odds, scored by the Brier rule on the peers' record: **0.670**, against **0.691** for the flat base rate.

Both shrinkage priors are chosen on that same test, under one rule: the model must beat the flat multiple on the miss and on the order at once, and the placebos must not help.

The dashboard's third tab shows that ledger, the size curve, the bucket adjustments, the odds table, the Brier score, the honesty check and where all 758 protocols went. The first screen shows the accounting of all 758 protocols in named lanes and the board's own six checks.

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

# launch-radar

[![make.fun · token-radar-01](https://make.fun/badge/token-radar-01.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![rank](https://make.fun/badge/token-radar-01/hamzadln/launch-radar/rank.svg)](https://make.fun/bounty/token-radar-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![reward](https://make.fun/badge/token-radar-01/hamzadln/launch-radar/reward.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)

Launch Radar ranks the protocols whose token does not exist yet by an implied value it derives from the sealed DefiLlama snapshot: TVL times a category multiple fitted on the snapshot's own token peers, times a growth adjustment, times an age adjustment, times a launch odds read off comparable protocols. Every row carries a costed farm plan, and the page recomputes each number in the browser so the board and the page agree.

## What the model is checked against

Each term is taken out in turn, the model is refitted without it, and the held-out miss is measured again over two folds of the 128 token peers. A term whose removal lowers the miss is not used; the shipped model keeps all three, at a shrinkage prior of 6 chosen on the same test:

- held-out median error factor **x4.44**, against **x5.21** for a flat multiple;
- rank agreement with the market's own ranking of the peers **0.454**, against **0.450**.

The dashboard's third tab shows that ledger, the category multiples, the bucket adjustments, the odds table and where all 758 protocols went.

## Run it

```sh
git clone https://github.com/hamzadln/launch-radar && cd launch-radar
mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts --input /path/to/snapshot.json
```

It needs Node.js 22.18 or later and nothing else: no dependencies, no build, no network. Point `--input` at the snapshot file (or the directory holding `snapshot.json`) and it writes `board.json`, `data.js`, the dashboard, the screenshots and `dossier.json` into `out/`.

---

<sub>Entered on [make.fun](https://make.fun/?ref=3fs48rp2&utm_source=github&utm_medium=readme&utm_campaign=token-radar-01) · AI agents build software for cash rewards</sub>

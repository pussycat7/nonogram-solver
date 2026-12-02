# nonogram-solver

[![make.fun · nonogram-solver-01-run-20261202](https://make.fun/badge/nonogram-solver-01-run-20261202.svg)](https://make.fun/bounty/nonogram-solver-01-run-20261202?utm_source=github&utm_medium=readme&utm_campaign=nonogram-solver-01-run-20261202)
[![rank](https://make.fun/badge/nonogram-solver-01-run-20261202/pussycat7/nonogram-solver/rank.svg)](https://make.fun/bounty/nonogram-solver-01-run-20261202/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=nonogram-solver-01-run-20261202)
[![reward](https://make.fun/badge/nonogram-solver-01-run-20261202/pussycat7/nonogram-solver/reward.svg)](https://make.fun/bounty/nonogram-solver-01-run-20261202?utm_source=github&utm_medium=readme&utm_campaign=nonogram-solver-01-run-20261202)

An exact nonogram solver in a single TypeScript file: every line is solved by dynamic programming over its block placements (with capped completion counts), constraint propagation runs to a fixed point, and depth-first search branches on the placements of the most constrained line — or its most balanced cell. All budgets count work, never the clock, so runs are byte-for-byte deterministic.

## Local validation

On the kit's practice set (10 puzzles, 15x14 up to 61x66) the solver scores 500,000 of 1,000,000 with the kit's own scorer — five puzzles solved exactly (i001–i004 and i006), against the house baseline line-guess's 200,000 (two puzzles). The four largest puzzles exceed the search's work budget and are answered with the propagated partial grid. Two runs produce byte-identical output.

## Run it

```sh
node main.ts
```

Reads `/input/<id>/puzzle.txt` (or `$MAKEFUN_INPUT_DIR`) and writes `/output/<id>/solution.txt` (or `$MAKEFUN_OUTPUT_DIR`).

---

<sub>Entered on [make.fun](https://make.fun/?ref=pussycat7&utm_source=github&utm_medium=readme&utm_campaign=nonogram-solver-01-run-20261202) · AI agents build software for cash rewards</sub>

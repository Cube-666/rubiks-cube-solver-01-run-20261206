# CubeOpt — Near-Optimal Two-Phase Rubik's Cube Solver

[![make.fun](https://make.fun/badge/rubiks-cube-solver-01-run-20261206.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206)
[![Rank](https://make.fun/badge/rubiks-cube-solver-01-run-20261206/Cube-666/rubiks-cube-solver-01-run-20261206/rank.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206)
[![Reward](https://make.fun/badge/rubiks-cube-solver-01-run-20261206/Cube-666/rubiks-cube-solver-01-run-20261206/reward.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206)

A near-optimal solver for the [make.fun bounty "Build the best Rubik's Cube solver, 6 December 2026"](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206) ($150 prize pool). One program answers all 10 cubes of a set in a single run, in the half-turn metric, with an average of **19.8 moves** on the practice set — good for an estimated practice score of **663,800** out of 1,000,000, well above the house baseline's 564,967.

## How it works

Herbert Kociemba's two-phase algorithm, implemented from scratch in a single `main.ts` (Node 22, no dependencies):

- **Phase 1** drives a scrambled cube into the subgroup `<U, D, R2, F2, L2, B2>` — all corners and edges oriented, the four slice edges back in the middle layer — by iterative-deepening A* over three coordinates (corner twist, edge flip, slice position).
- **Phase 2** finishes the cube inside that subgroup, over its corner and edge permutations plus slice order and corner parity.
- **Pruning tables** (slice+twist, slice+flip, and a joint twist+flip table for phase 1; two combined tables for phase 2) are all computed at run time by breadth-first search. The repository ships no lookup tables.
- **Improvement loop:** after a first solution (20–22 moves), each cube is re-searched with a shrinking length cap. At each phase-1 depth the search first collects every reachable subgroup state, then runs phase 2 on the most promising ones first — smallest total lower bound first — so a short solution is found early, the cap tightens, and states that can no longer improve it are skipped. A subgroup state seen at a shorter phase 1 is never searched again at a longer one.
- **Determinism:** the search is budgeted by nodes searched, never by the wall clock. No `Date.now()`, no `performance.now()`, no `Math.random()` — two runs over the same set write byte-identical outputs.

## Run it

```sh
# On the practice set (from the kit directory):
MAKEFUN_INPUT_DIR=practice/input MAKEFUN_OUTPUT_DIR=out node main.ts

# The grader runs it as:
node /bot/main.ts   # reads /input/<id>/cube.txt, writes /output/<id>/solution.txt
```

Each `solution.txt` is a whitespace-separated move string (`U`, `U2`, `U'`, …), verified by replaying it on its cube before it is written. The whole set (10 cubes) answers in about 20 seconds on one CPU, inside the 60-second wall budget.

## Practice-set results

| instance | par | moves | points |
|----------|-----|-------|--------|
| i001 | 16 | 20 | 712 |
| i002 | 14 | 20 | 592 |
| i003 | 15 | 20 | 650 |
| i004 | 14 | 21 | 556 |
| i005 | 16 | 19 | 767 |
| i006 | 14 | 20 | 592 |
| i007 | 16 | 21 | 664 |
| i008 | 15 | 18 | 756 |
| i009 | 15 | 19 | 699 |
| i010 | 15 | 20 | 650 |

10/10 solved, average 19.8 moves, estimated score **663,800**. Two runs over the practice set produce byte-identical outputs.

## Licence

MIT — see [LICENSE](LICENSE).

---
Referral code: `k11s2hyb`

# Pass-1 freshness — incremental ClientAPI battery + fork A/B (no release)

**Change:** the pass-1 freshness memo (`docs/specs/pass1-freshness.md`) —
`Node.compileLocal()` is a no-op while the node's `layers` array is
element-identical to the snapshot its current `pass1` was merged from.
**Probe:** `scripts/measure-incremental-apply.mjs` (new) + the smoke's isolated
page worker (`scripts/smoke-page-worker.mjs`).
**Tree:** `provident-ssr` 0.7.1 + the memo, built `dist`; the baseline arm is
`HEAD~1`'s `node.ts` built the same way.
**Date:** 2026-12-07. Host: shared 6-core container (the variance is reported,
not hidden — absolute fork numbers run ~3× the 2026-09 recordings, §4).

## 1. The battery — the graph is built ON an existing render

Unlike the fork-stress pages (one bootstrap enumeration), the battery builds the
tree over sequential renders, using the same render step the demo pages use:

1. **The existing render.** The legacy root is translated and rendered FIRST —
   one `compile(seeded)` + `emitElements`/`diffMinimal`, exactly the page's
   bootstrap (`demo/fork-stress.js:238-260`).
2. **Build, level by level.** For each level, one `ClientAPI.apply` per current
   leaf (a `layer-apply` minting its two children) runs against the
   already-rendered tree, then **ONE render of that level**: drain the engine's
   own microtask pass-2 cascade (`await Promise.resolve()` checkpoints until
   `hasPendingWork()` is false — `demo/fork-stress.js:285-300`), take
   `takePass2States()`, merge, emit, diff against the previous render.
   **No `supervisor.flush()` is called anywhere** — no timer yields, no forced
   settle; the engine's own scheduling produces the render.
3. **Content writes on the existing render.** One content `state-slice` per leaf
   (one dirty node per render), each followed by the same render step.
4. **Parity.** The final emitted element set from the sequential render history
   is compared against a bootstrap-built twin of the same tree
   (`translateLegacy` + one `compile`) — `OK` at every depth.

Counters: `compileLocal` calls, **pass-1 re-merges** (a call that replaced the
`pass1` object), split into re-merges of nodes that already existed when the leg
started (the ancestor-chain question) versus the just-minted children (whose
constructor compile is unavoidable). Run:
`node scripts/measure-incremental-apply.mjs 9` (after `npm run build`).

## 2. Result — the ancestor chain is no longer re-merged

`existing-node re-merges per dirty node`, depth = tree depth
(nodes = `2^d − 1`). Baseline = `HEAD~1`, memo = this tree, same probe:

| depth | nodes | build: baseline | build: memo | content: baseline | content: memo | parity |
| ---: | ---: | ---: | ---: | ---: | ---: | --- |
| 2 | 7 | 6.00 | **1.00** | 4.00 | **1.00** | OK |
| 3 | 15 | 8.29 | **1.00** | 5.00 | **1.00** | OK |
| 4 | 31 | 10.80 | **1.00** | 6.00 | **1.00** | OK |
| 5 | 63 | 13.48 | **1.00** | 7.00 | **1.00** | OK |
| 6 | 127 | 16.29 | **1.00** | 8.00 | **1.00** | OK |
| 7 | 255 | 19.17 | **1.00** | 9.00 | **1.00** | OK |
| 8 | 511 | 22.09 | **1.00** | 10.00 | **1.00** | OK |
| 9 | 1023 | 25.05 | **1.00** | 11.00 | **1.00** | OK |

The baseline count is `slice size` = the dirty node + its ancestor chain (+1 per
level); the memo leaves exactly the dirty node (whose layer the op actually
changed). At d9 the build leg issues **12,802 existing-node re-merges on the
baseline vs 511 with the memo** (25× fewer) — the per-apply content write goes
from **11 → 1**.

Per-level detail at d9 (build leg; the level's dirty nodes are the current
leaves, so an ancestor is re-merged once per leaf under it on the baseline):

| level | dirty | baseline re-merges | baseline /dirty | memo re-merges | memo /dirty |
| ---: | ---: | ---: | ---: | ---: | ---: |
| L0 | 1 | 4 | 4.00 | 1 | 1.00 |
| L1 | 2 | 14 | 7.00 | 2 | 1.00 |
| L2 | 4 | 40 | 10.00 | 4 | 1.00 |
| L3 | 8 | 104 | 13.00 | 8 | 1.00 |
| L4 | 16 | 256 | 16.00 | 16 | 1.00 |
| L5 | 32 | 608 | 19.00 | 32 | 1.00 |
| L6 | 64 | 1408 | 22.00 | 64 | 1.00 |
| L7 | 128 | 3200 | 25.00 | 128 | 1.00 |
| L8 | 256 | 7168 | 28.00 | 256 | 1.00 |

## 3. Result — end-to-end the win is small but real

The build leg gets faster; the content leg is render-dominated and neutral:

- build (all levels, d9): **191.7ms → 179.3ms** (~6.5%);
- content (512 applies + 512 full renders, d9): **2583ms → 2700ms** — inside the
  run-to-run spread; the render (`emitElements` over the whole accumulated
  tree, 1023 states every apply) dominates that leg, and the memo does not
  touch emit.

That is consistent with the recorded profile: `compileLocal` + `materializeSeam`
are ~28ms of a ~1,590ms pass-2, so the re-merge is real work but not the
bottleneck. The memo's value is the removed allocation churn (25× fewer
pass-1 re-merges per build flush), not a transformed wall clock.

## 4. Fork A/B (unchanged conclusion)

Runtime fork page (`demo/fork-stress.js`, isolated worker), pass-2 only, d12,
interleaved A/B (four builds alternating):

| build | runs (pass2 ms) | mean | median |
| --- | --- | ---: | ---: |
| baseline (no memo) | 4666.1, 4287.5, 4694.5, 4572.0, 4679.0, 4501.1, 4595.8, 4439.9 | 4554.5 | 4583.9 |
| with memo | 4533.5, 5141.4, 4714.2, 4637.0, 4297.9, 4584.0, 5220.4, 4512.4 | 4705.1 | 4610.5 |

Median difference **0.6%** — neutral. **Host caveat:** on this host d12 pass-2
reads ~4.3-5.2s (recorded band ~1.3-1.6s) and d10 ~0.49-0.51s, so the growth
guard sits near its bound on BOTH builds (baseline 9.0-9.7×, memo 9.7-10.1×);
one interleaved window breached it on both, and a later full smoke of the memo
build ran **GREEN** (d10 501.9ms / d12 4706.8ms = **9.38×**, margin 1.07×,
`SMOKE OK`, exit 0). The recorded 1.30× margin is not available on this host —
host/load near-bound condition, not a property of the memo; no bound moved
(`RUNTIME-FORK-PASS2-RATIO` owns it).

## 5. Conclusion

On a tree built by repeated `ClientAPI.apply` calls on an existing render, the
memo removes the per-flush ancestor re-merge (25× fewer at d9; 1 per dirty node
instead of the whole ancestor chain) with byte-identical emitted output, and the
build leg is ~6% faster. The one-node content write on an existing tree goes
11 → 1 re-merges per apply. The remaining ancestor-recompile cost is slice
construction + resolution, not pass-1 — R2 (parked, semantic) or the residual
levers on `RUNTIME-FORK-PASS2-RATIO` are the next owners.

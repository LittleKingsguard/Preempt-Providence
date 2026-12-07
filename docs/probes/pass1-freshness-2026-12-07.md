# Pass-1 freshness — incremental ClientAPI battery + fork A/B (no release)

**Change:** the pass-1 freshness memo (`docs/specs/pass1-freshness.md`) —
`Node.compileLocal()` is a no-op while the node's `layers` array is
element-identical to the snapshot its current `pass1` was merged from.
**Probe:** `scripts/measure-incremental-apply.mjs` (new) + the smoke's isolated
page worker (`scripts/smoke-page-worker.mjs`).
**Tree:** `provident-ssr` 0.7.1 + the memo, built `dist`.
**Date:** 2026-12-07. Host: shared 6-core container (load is reported via the
variance, not hidden — the absolute fork numbers are ~3× the 2026-09
recordings on this host, see §3).

The battery answers the question that motivated the change: *a one-node
`ClientAPI.apply` recompiles the node plus its ancestor chain — how much of
that is redundant pass-1 rebuilding?*

## 1. The battery

Unlike the fork-stress pages (one bootstrap enumeration), the battery **builds
the tree over sequential renders**: one `ClientAPI.apply` per parent per level
(a `layer-apply` mint), then one `ClientAPI.apply` per leaf (a content
`state-slice`), each followed by `await supervisor.flush()`. It counts
`compileLocal` **calls** (always the slice size) and **re-merges** (a call that
replaced `pass1`), and it checks the final emitted output against a
bootstrap-built twin of the same tree (`translateLegacy`).

Run: `node scripts/measure-incremental-apply.mjs 9` (after `npm run build`).

## 2. Result — the redundant work is removed

Content-apply leg, depth = tree depth (nodes = `2^d − 1`), `avg` per apply:

| depth | nodes | content applies | compileLocal calls | re-merges BEFORE | re-merges AFTER | output parity |
| ---: | ---: | ---: | ---: | ---: | ---: | --- |
| 2 | 7 | 4 | 7 | 7.00 | **1.00** | OK |
| 4 | 31 | 16 | 9 | 9.00 | **1.00** | OK |
| 6 | 127 | 64 | 11 | 11.00 | **1.00** | OK |
| 8 | 511 | 256 | 13 | 13.00 | **1.00** | OK |
| 9 | 1023 | 512 | 14 | 14.00 | **1.00** | OK |

The slice is still `ancestors + 1` (the ancestor chain remains the compile's
resolution/path context); exactly **one** member — the dirty node — re-merges.
The final emitted output is identical to the bootstrap twin at every depth.

## 3. Result — end-to-end the win is inside the noise band

The point of the change was the redundant work, not a claimed speedup. Honest
reading:

- **Incremental battery wall time** (content leg, depth 8 / 9):
  `373.5ms → 386.2ms` and `896.2ms → 891.3ms` — ±3%, i.e. noise. The layer
  (mint) leg is unchanged, as expected.
- **Runtime fork page (`demo/fork-stress.js`, isolated worker), pass-2 only**,
  interleaved A/B (2 runs per build, four builds alternating; d12):

  | build | runs (pass2 ms) | mean | median |
  | --- | --- | ---: | ---: |
  | baseline (no memo) | 4666.1, 4287.5, 4694.5, 4572.0, 4679.0, 4501.1, 4595.8, 4439.9 | 4554.5 | 4583.9 |
  | with memo | 4533.5, 5141.4, 4714.2, 4637.0, 4297.9, 4584.0, 5220.4, 4512.4 | 4705.1 | 4610.5 |

  The medians differ by **0.6%**; the memo has two load outliers. **No
  measurable end-to-end change at d12.** This matches the recorded diagnosis:
  `compileLocal` + `materializeSeam` are ~28ms of a ~1,590ms pass-2; the cost
  is slice construction + reference resolution (`docs/next-steps.md`,
  `PASS-2-RUNTIME-FORK-SCALING`; R1 already landed 2026-09-23).

**Absolute-number caveat (not a regression):** on this host the smoke reads
d12 pass-2 ~4.3-5.2s (recorded band ~1.3-1.6s) and d10 ~0.49-0.51s, i.e. the
host is several times slower than the 2026-09 recordings, non-uniformly
(memory pressure at 4095 nodes). The growth guard is therefore **near its
bound on BOTH builds** in the same session:

- baseline: `d12 4275.6-4815.3ms / d10 494.9-510.1ms` → **9.0-9.7×**
- memo: `d12 4770.1-4951.0ms / d10 490.0-493.3ms` → **9.7-10.1×**

One interleaved window breached the 10× bound on **both** builds (memo 10.32×;
the baseline's own worst sample 4815.3/494.9 = 9.73× in the same window), and a
later full `node scripts/demo-smoke.mjs` run of the memo build went **GREEN**
(d10 501.9ms / d12 4706.8ms = **9.38×**, margin **1.07×**, `SMOKE OK`, exit 0).
So the breach is a host/load near-bound condition, not a property of the memo;
the recorded margin (1.30×) is not available on this host. Filed against the
existing open `RUNTIME-FORK-PASS2-RATIO` row (its "headroom thinning"
observation); no bound moved.

## 4. Conclusion

The memo does exactly what it claims — it removes the per-apply ancestor
re-merge (N → 1), preserves the emitted output, and leaves the ancestor chain
in the slice as context. It is **not** a wall-clock optimization at the
measured scales, because pass-1 merging was never the dominant term. The next
lever for the ancestor-recompile cost is R2 (parked, semantic) or the residual
slice-construction/resolution work, not pass-1.

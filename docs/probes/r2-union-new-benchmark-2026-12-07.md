# R2 re-review against the incremental-apply benchmark (cost model, no release)

**Probe:** `scripts/measure-r2-union-new-benchmark.mjs` (new; imports the built
`dist`). **Tree:** `provident-ssr` 0.7.2 + the pass-1 freshness memo.
**Date:** 2026-12-07. **Gate record:** `docs/specs/r2-dirty-coalescing-review.md`
(addendum §"✎ RE-REVIEWED 2026-12-07").

This answers one question: **does the new benchmark change the R2
(dirty-set coalescing) cost/benefit case?** It does not test equivalence — the
union's semantic divergences (gate S1-S8) are untouched by any measurement here.

## 1. The shape the new benchmark adds

`scripts/measure-incremental-apply.mjs` builds the tree the way a host does:
root rendered first, then one `ClientAPI.apply` per parent per level, **one
render per level** (the engine's own microtask drain + `takePass2States`, no
`flush()`). Each level's flush therefore carries a real **multi-dirty
generation**: 1, 2, 4, … 256 dirty nodes in one flush at d9 — which is exactly
the generation shape R2 is aimed at, and much larger than Stage 0's synthetic
41-dirty histogram (`docs/probes/r2-dirty-coalescing-2026-12-06.md` §1).

## 2. Measured cost arms (same dirty set, settled graph, medians of 5)

Both arms run after the real flush has settled, so neither pays the flush; the
arms alternate to keep the JIT symmetric.

| level | dirty | union slice | Σ focused-slice visits | per-focus | union | per-focus / union |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| L0 | 1 | 1 | 1 | 0.03ms | 0.03ms | 1.17× |
| L2 | 4 | 7 | 12 | 0.27ms | 0.12ms | 2.25× |
| L4 | 16 | 31 | 80 | 0.47ms | 0.17ms | 2.81× |
| L6 | 64 | 127 | 448 | 3.84ms | 0.88ms | 4.38× |
| L7 | 128 | 255 | 1024 | 7.54ms | 2.51ms | 3.00× |
| L8 | 256 | 511 | 2304 | 14.40ms | 4.26ms | **3.38×** |

The union is **3-4.4× cheaper on the compile arm** once the generation is
large, matching the visit ratio (2,304 vs 511 at L8 = 4.5×) less a constant
per-compile overhead. Small generations are not worth it (1-1.4× up to L1).

## 3. Does that change the Stage 0 conclusion?

**No — it sharpens it in the same direction.** The union is a real compile-arm
win at high dirty counts, but it remains a **minority of the flush**:

- the real per-focus flush at those levels (memo build) is L6 15.6ms /
  L7 38.9ms / L8 72.9ms (`docs/probes/pass1-freshness-2026-12-07.md` §2);
- the warm-arm saving of `per-focus − union` is 2.96 / 5.03 / 10.14ms at
  L6/L7/L8 — **≈19% / 13% / 14%** of the flush, an upper-bound estimate
  (the arms are warm; the flush's first-run compile is not);
- the rest is slice construction, `materializeSeam`, `recordResolved`, state
  grouping and the flush machinery — untouched by R2.

This is the same verdict as Stage 0 (union 0.5-1.7ms vs per-focus 1.9-6.4ms,
end-to-end a minority of a 9.3-18.7ms flush), now measured on a realistic
256-dirty generation.

## 4. Two things the benchmark changes about the R2 case

1. **Applicability is stronger than Stage 0 suggested.** Stage 0 saw only its
   synthetic 41-dirty family shape (`flushes = [41]`) and noted "no multi-dirty
   path flush observed". The sequential-apply shape produces multi-dirty
   generations up to 256 as a *normal host pattern* — R2's target exists in
   practice, not only in a contrived 41-dirty loop.
2. **The pass-1 freshness memo absorbs part of the union's old advantage.**
   Stage 0 ran on 0.7.0 (pre-memo), where the per-focus arm re-merged every
   ancestor slice per dirty node. Post-memo both arms re-merge **once per dirty
   node** (the union compiles 256 nodes and re-merges 256; per-focus 256 × 1),
   so the remaining union advantage is resolution/emission dedup only — which
   is what the 3.4× measures. The 8.97× oracle remains unsupported.

## 5. What is NOT changed (and still gates R2)

- **The semantic divergences S1-S8 stand.** A union slice changes every
  slice-scoped gate (`valueRecord` consumption, `fallbackTermination`,
  last-wins, the `after-compile` interleave, the placement skip) — and the
  benchmark's union is *larger* than a focused slice (the whole tree at L8), so
  the exposure grows with the generation, it does not shrink.
- **The downstream "pays twice" observation stands.** The battery has no
  downstream host loop, so it cannot speak to the downstream's own compile loop
  plus the queued engine flush.
- **R2 remains PARKED** pending the owner's semantic/determinism ruling
  (`docs/pending.md` `PASS-2-BOUND-CHOICE`; gate
  `docs/specs/r2-dirty-coalescing-review.md`). This review supplies the cost
  evidence; it does not rule.

## 6. Verdict

Against the new benchmark, R2 is a **3-4× compile-arm win in large multi-dirty
generations, ≈13-19% of the flush at those levels, with unchanged semantic
risk and unchanged downstream ambiguity**. That is a defensible efficiency
case on the *cost* side — stronger than Stage 0's for applicability, weaker
than the 8.97× oracle — but it does not resolve the gate's real question
(family-mode pass-2 semantics and determinism), which stays with the owner.

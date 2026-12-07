# R2 Stage 0 — measurement report (no release)

**Probe:** `scripts/measure-pass2-dirty.mjs` (no `src/**` change; imports the built
`dist/index.js`). **Tree:** `provident-ssr` 0.7.0. **Date:** 2026-12-06.
**Gate:** `docs/specs/r2-dirty-coalescing-review.md` §4 (Stage 0). The probe answers the four
Stage-0 questions; it does not assert a bound. Numbers are best-of-3 for the isolated cost
arms and single-run for the host/engine split, on a loaded 6-core host (the variance is
reported, not hidden).

## 1. Dirty-ids-per-flush histogram

- **41-dirty family shape** (5 containers × 41 leaves; 41 leaves marked with a `state-slice`):
  `flushes = [41]` on all three runs. One flush carries the 41 dirty ids.
- **d10/d12 page bootstrap:** the smoke profile records `passes=1` — the derived pages are
  one bootstrap enumeration pass over 23 real nodes. There is no multi-dirty command loop on
  the page; the 41-dirty host shape is the target and is what the probe measures.

## 2. Union-vs-per-focus deep diff

- **S1 (valueRecord + target in a disjoint subtree):** **1 node differs** on all three runs.
  The per-focus compile emits the `valueRecord` (`node-718`, `state: 'in-tree'`); the union
  compile drops it and warns:

  ```
  value-record-drop at root/node-717/node-718: runtime-minted value record "a" is consumed
  in this compile slice — not rendered as an element
  ```

  The union slice is 5 nodes. This is the verified S1 semantic divergence, reproduced live.
- **Benign control (chain-only siblings, no target/provider):** **0 nodes differ** — the diff
  is not universal; it is the slice-composition-dependent class.

## 3. Cost (41-dirty shallow family shape; best-of-3 per arm, three runs)

| Arm | Run 1 | Run 2 | Run 3 |
|---|---|---|---|
| k per-focus compiles | 2.1 ms | 6.4 ms | 1.9 ms |
| `focusedSliceFor` × k alone | 0.1 ms | 0.1 ms | 0.1 ms |
| one union compile, ⋃ `focusedSliceFor` | 0.7 ms | 1.7 ms | 0.7 ms |
| purpose-built union builder | 0.1 ms | 0.1 ms | 0.1 ms |
| one union compile, purpose-built slice | 0.6 ms | 0.7 ms | 0.5 ms |

The union compile is **~2-3× faster than the per-focus compiles** on this shape. The
`focusedSliceFor` and builder costs are ~0.1 ms — negligible here because the slices are
small (43-node union). The union is not automatically faster when the per-focus slices are
small; the purpose-built builder is the shape that can win on a deep tree, and that shape was
not measured here.

## 4. Downstream split (host loop vs queued engine flush; 41 dirty leaves)

| Arm | Run 1 | Run 2 | Run 3 |
|---|---|---|---|
| host's per-dirty compile loop (`runtime.ts:855-871` shape) | 2.6 ms | 1.4 ms | 1.8 ms |
| queued engine flush (same dirtied set) | 13.9 ms | 18.7 ms | 9.3 ms |
| both (the "pays twice" total) | 16.5 ms | 20.1 ms | 11.1 ms |

The host loop and the engine flush are **both real**. The engine flush is much larger than
the host loop because it also does `pass2States`/`storeResolved` (write-through), phase
handlers, the event path and the flush boundary; the per-focus compiles are only a minority of
it. An engine-only R2 leaves the host half; a host-only R2 leaves the engine half.

## Reading (Stage 0 verdict input)

1. **The 8.97× oracle is not reproduced on the 41-dirty shallow shape.** The union compile
   saves ~1.2-4.7 ms of compile time, but the flush total is 9.3-18.7 ms; the end-to-end
   candidate saving is a minority of the flush, not 8.97×. The oracle was a model for the
   d12 hub-less 4094-dirty shape, not this one.
2. **The S1 semantic divergence is real and stable.** The union drops a `valueRecord` the
   per-focus compile emits; the benign control is empty. Any family union is a contract
   change, not a parity optimization.
3. **The "pays twice" finding is real.** The host loop (1.4-2.6 ms) and the queued engine flush
   (9.3-18.7 ms) both run on the same dirtied set.
4. **The path-mode multi-dirty target was not observed.** The derived pages are one bootstrap
   pass; the probe's 41-dirty shape is family mode. Stage 1 (path/placement member dedupe) is
   **not triggered** by these measurements.
5. **The remaining measured redundancy is the d12 page's 12.4× visits** (a different shape and
   a different statistic), not the 41-dirty compile count.

**Stage 0 exit:** R2-A (per-flush union) is **not justified by the measured win** on the
downstream-shaped graph; the family union remains a semantic/determinism contract question,
and the path-mode dedupe has no measured multi-dirty path flush to target. The host-side union
probe (option D) and R3 (slice construction) / D-33 (read cost) remain the cheaper next
questions. No release is indicated.

**Probe caveat:** the host/engine split is single-run and load-sensitive (the three runs
bracket 11.1-20.1 ms); the cost arms are best-of-3. The probe is a measurement, not a bound.

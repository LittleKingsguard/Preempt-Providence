# Pass-1 freshness (the compile-local memo)

Status: **LANDED 2026-12-07** (`X.X.Y` patch class; no public export, no
serialized-doc or emitted-output change). Red set:
`tests/unit/pass1-freshness.test.ts` PF-1..PF-9. Probe:
`scripts/measure-incremental-apply.mjs`; measurements
`docs/probes/pass1-freshness-2026-12-07.md`.

## 1. The invariant

`Node.compileLocal()` derives `pass1` (type/props/css/content/handlers/derived)
as a **pure function of two inputs**:

1. `this.base` — frozen at construction and never reassigned (`readonly`,
   `Object.freeze`), and
2. the ordered `this.layers` array — the merge is base-seeded and
   later-layers-win per key.

Therefore the merged `pass1` is **fresh iff the layer array the last merge saw
is element-identical to the current one**. `compileLocal()` returns without
rebuilding when that holds.

## 2. The freshness key

A shallow snapshot of the layer array taken at the end of every merge
(`pass1From`). The comparison is `length` + per-index object identity, in
order. This is sound because every layer mutation in the engine is one of:

- push (length changes),
- `splice` / `filter` reassignment (length and/or identities change),
- index replacement with a NEW layer object (identity changes),
- whole-array reset (identities change).

An in-place field write on an already-merged layer object would NOT be seen,
so it is **forbidden by this contract**: add or replace the layer instead.
The `layers` array is read-only outside `node.ts` (audited: the only external
access is `translate.ts`'s read); no in-place layer-field write exists in
`src/**`.

`base`'s nested objects are only shallow-frozen; the contract treats the base
record as immutable after construction (no site in `src/**` writes it).

## 3. Why this is not a semantic cache

The memo does **not** cache pass-2. Resolution, bindings, path keys, seam
materialization and `children`/`state` reads still run for every slice member
on every compile, so:

- a changed provider value still re-resolves every consumer,
- a moved/attached/detached child is still visible (the family walk reads
  anchors, not `pass1`),
- the DEFECT #27 handlers clear and the seam layers still land (they are layer
  mutations),
- `compile(slice)`'s ancestor members are still **context**: they are present
  for resolution and path construction, they are just no longer re-merged when
  nothing changed.

## 4. Fail-states the red set pins

| Case | State | Assertion |
| --- | --- | --- |
| PF-1 | leaf `state-slice` content write + flush | leaf `pass1` re-merges; `root`/`mid` `props` keep object identity |
| PF-2 | two compiles, no mutation between | every slice member keeps its `pass1` |
| PF-3 | leaf `props.<key>` slice write | write lands on the leaf; ancestors keep identity |
| PF-4 | `addLayer` with an EXISTING id (same index) | replacement is seen (identity, not length) |
| PF-5 | `removeLayersForSource` | removed props disappear |
| PF-6 | handlers write + DEFECT #27 clear | clear still wins through the memo |
| PF-7 | repeated compiles | identical `actionable` signature (output parity) |
| PF-8 | child attached after a warm compile | new child appears (anchors are not memoized) |
| PF-9 | `clone()` | clone's own `pass1` carries the source layers; later source writes do not bleed in |

PF-1..PF-3 are the honest RED set against the pre-memo engine (every compile
rebuilt every slice member). PF-4..PF-9 are over-caching tripwires.

## 5. Non-goals

- No pass-2 / `CompiledState` memo and no dirty-set coalescing (R2 remains
  PARKED, `docs/specs/r2-dirty-coalescing-review.md`).
- No change to `compile(slice)`'s membership, `focusNodeId` warning scoping,
  `materializeSeam`, or the supervisor's per-dirty compile loop.

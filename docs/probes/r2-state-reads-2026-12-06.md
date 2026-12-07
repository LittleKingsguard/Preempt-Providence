# R2/D-33 read census — downstream-shaped graph (2026-12-06)

**Probe:** `scripts/measure-state-reads.mjs` (no `src/**` change; built `dist/index.js`).
**Graph:** 206 nodes, 41 dirty leaves spread across depths 2-9 (the downstream's 6-10 band),
8 internal levels × 24 leaves + 5 extra. **Arms:** the current per-focus compile (the engine
flush / host loop) vs one union compile over the purpose-built union slice (Stage 0's shape).
The D-33 memo and the R2 union are **not in the tree** (both parked); these are the current
0.7.0 counts and the union comparison.

## Counts

| Counter | per-focus compile (current) | one union compile |
|---|---|---|
| `state` getter calls | **540** | **100** |
| `stateFrom` recursive hops | **1,405** | **365** |
| `pathKey` getter calls | **270** | **50** |
| `pathKeyFrom` recursive hops | **1,135** | **315** |
| `stateChildAnchor` scans | **1,405** | **365** |

Per-focus / union ratio: **5.40×** on `state` calls, **3.85×** on `stateFrom` hops.

## Reading

- The current per-focus compile performs **540 `state` reads + 270 `pathKey` reads** and
  **1,405 `stateFrom` hops + 1,135 `pathKeyFrom` hops** on this graph. That is the uncached
  read cost of the 41-dirty compile.
- A **D-33 memo** does **not** reduce the getter CALL count: each `makeCs` and each
  `pathKeyFrom` terminal still asks for the getter. It removes the repeated **walks** — after
  the first read per node per structural epoch, the getter returns a cached value and the
  `stateFrom`/`pathKeyFrom` hops collapse toward the distinct-node count (≈50 nodes here, the
  union size) rather than the 1,405/1,135 repeated hops.
- An **R2 union** reduces both the calls and the hops (to the union's 100/365) because it
  compiles the 50-node union once instead of the 41 per-focus slices.
- The 1,405 hops is the D-33 target's actual size on this graph; the 540 getter calls are the
  ceiling any getter-level cache can reach (it still serves every call).

**Caveat:** the graph is synthetic but downstream-shaped (206 nodes / 41 dirty / depth 2-9);
the real app's slice sizes and sibling fan-out differ. The numbers are a census, not a bound.

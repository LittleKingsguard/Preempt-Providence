# `STATE-MEMO-STRUCTURAL-EPOCH` — `Node.state` / `Node.pathKey` memoization

**Status: PROCEED-AS-RESHAPED.** Step 3 of the three-agent gate (AGENTS.md item 9)
for the proposal filed against upstream row `D33-STATE-RESOLUTION-UNCACHED`
(`docs/defects.md`; `docs/pending.md` §"FILED 2026-12-06 — D-33"; handoff
`docs/HANDOFF.md` Issue 9). Downstream record:
`Provident-Electron/strata/records/module-render-surface.md` §"The state-resolution
hot path" (`D-33`; host half `D-491`).
Date: 2026-12-06. Tree read: `provident-ssr` 0.7.0 (`package.json:3`).
Gate provenance: three-agent gate; step 1 validity **implementable-with-blockers**,
step 2 critique **no verdict, four strongest attacks (F1/F2/F5/F10-F11)**. This
step weighs both and lands a narrower shape than either.

---

## 1. Status

**PROCEED-AS-RESHAPED.** The read is genuinely uncached, genuinely upstream-owned,
and genuinely hot on two independent profiles (the downstream's 53 ms `stateFrom`
on one click; the engine's own d12 stress page, `stateFrom` 74.4 ms +
`pathKeyFrom` 30.5 ms, `docs/next-steps.md:823`). The as-stated shape — "memoize
`Node.state` for the current attach generation" — is directionally right but
under-specified in three load-bearing places (the `destroyed` half, the `pathKey`
half, and the "bump at every state-affecting mutation" invariant the codebase does
not have), and its stated alternative (a one-pass resolver) is the wrong next
move. The reshaped contract below is smaller than the proposal, closes the two
silent-staleness traps, and adds the enforcement the proposal assumes but cannot
get for free.

**The proposal is not rejected.** The engine is the right owner (the getter is the
engine's; D-5/D-52 refuse the downstream patch), and the node's derived state is
the right layer (a per-compile memo cannot help — the multiplier is 41 *separate*
compiles, see §5).

---

## 2. What the proposal asks (corrected wording)

> Memoize a node's resolved `state` **and** its `pathKey` per **module-global
> structural epoch**. The epoch is a monotonic counter in a leaf module, bumped by
> the engine at every write that can change the state/parent chain — anchor
> add/remove, `Link` add/remove/destroy, the four raw writes in `detachNodeSafe`,
> `Node.orphan`, `reconcileParentTargets`, and the two `destroyed = true` writes. It
> is **not** bumped by content/props/css/handlers/hooks writes,
> `markDirty`/`markRemote`/`markPass2`, pipeline applies, or the sweep's
> *scheduling*. Cache entries live in a leaf-module `WeakMap`; `get state()` keeps
> `if (this.destroyed) return 'destroyed'` as its first statement. Reads of `state`,
> `isInTree`, `parent`-derived `pathKey`, `compile`'s `makeCs`, the emit liveness
> filter and the registry sweep all see identical values to today's uncached walk.

Corrected against the filed wording:

- **"current attach generation"** is not a term the engine has. The key is a
  *structural epoch*, global, not per scope and not per node (§4.1).
- **"`destroy`"** is not one event. `Node.destroy()` (`node.ts:956-958`) only calls
  `destroyLinks()`; the flag is written at exactly two sites, `node.ts:980`
  (`markDestroyed`) and `registry.ts:405` (`finalizeDestroyed`). Both need the bump;
  neither is an anchor event.
- **"not on … pipeline applies"** is right but incomplete: the invariant also must
  survive `materializeSeam`'s *reads* on every compile, and is only violated by its
  *writes*, which are idempotent (§5, corrected F6).
- **The alternative is dropped**, not deferred: a one-pass resolver threaded through
  `compile` relocates the invalidation problem into the pass that mutates the graph
  mid-slice (`node.ts:1380`), and it cannot serve the scattered reads (emit, sweep,
  dispatch, `client.ts`, `debug.ts`, `legacy-handlers.ts`). A write-back *inside one
  walk* is retained as a v1.1 option (§4.6) but is not part of the v1 contract.

---

## 3. Feasibility verdict

**PROCEED-AS-RESHAPED.** No structural obstacle: the seam is one getter, one leaf
module, eight bump sites, no signature change, no public-surface change, no
`CompiledState` change, and an acyclic import graph (`link.ts:1-2` imports only
types/errors; `registry.ts:14-18` imports node/link as types only; the new leaf
module imports only types).

**The reshaped contract (v1), in one paragraph.** A leaf module
`src/core/state-cache.ts` holds `epoch`, `bumpStateEpoch()`,
`WeakMap<Node, {epoch, value}>`, hit/miss/bump counters, and a verification switch.
`get state()` short-circuits `destroyed` first, then returns the cached value when
`entry.epoch === epoch`, else computes the existing `stateFrom` walk and stores it
for that node only. `get pathKey()` is memoized under the same epoch, **getter-only,
never written back**. `bumpStateEpoch()` is called at eight audited sites. Two
mechanisms enforce the closed list: an env-gated verification mode that recomputes
on every hit and throws on mismatch, and a `srcSites()`-style source-scan guard
(`tests/unit/no-clone-invariants.test.ts:725`) over `src/**` with a pinned
allow-list. The contract docs are amended in the same pass. Version `0.7.1`
(`X.X.Y`, defect patch) **iff** nothing is added to `src/index.ts`.

---

## 4. The smallest correct increment

### 4.1 Epoch granularity — one module-global counter

Global is the only unconditionally sound key, and it is sound for two reasons, not
one:

1. **Cross-scope edges exist.** `Link` carries no scope; `attach` has no scope
   guard; translate's parent anchors have no owner. A per-scope epoch misses a
   change propagated through a shared/hub Link. A per-node epoch needs up- *and*
   down-propagation with a full anchor scan per node — more than recomputing.
2. **`pathKey` is hierarchical.** A reparent changes every descendant's `pathKey`
   (`node.ts:737-743` concatenates the ancestor chain). Subtree-wide invalidation
   under a per-node key would need a descendant walk; the global epoch gets it for
   free. This argument is independent of (1) and neither prior pass made it.

Cost is performance-only (a structural op in one graph drops another graph's
entries). Monotonic, never reset, never compared for ordering — only
`entry.epoch === epoch`.

### 4.2 Cache home — leaf-module `WeakMap`, not a `Node` field

| | WeakMap in `state-cache.ts` | `_stateCache` field on `Node` |
|---|---|---|
| Serialization / `clone()` / `Object.keys(node)` | untouched **by construction** | needs assertions added (`serialize.ts:143-180`, `translate.ts:872-918`, `node.ts:891-954`) |
| Fresh objects (`clone`, `_restoreBase` seeds `new Node(...)`, `supervisor.ts:1303-1306`) | cold automatically | must be reset at every construction path |
| Hidden class of the hottest object | unchanged | one more field |
| Per-hit cost | one hash lookup (~20-40 ns) | property read (~2 ns) |
| Import edge | `link.ts`/`ops.ts`/`registry.ts`/`supervisor.ts` → leaf module (no runtime imports) | none |

The hit cost is 0.2-2% of the unit it removes (2-14 µs, §5). Choose the `WeakMap`.
The epoch lives in the same module — one new file, not two.

### 4.3 Bump set — eight sites, bump-before-write

Uniform rule: **bump at entry of the mutating function, before its first write.**
Double bumps (e.g. `Node.addAnchor` → `Link.addAnchor`) are harmless because the
counter is only ever compared for equality; over-invalidation on a throwing
validation is harmless for the same reason.

| # | Site | Why it is on the list |
|---|---|---|
| 1 | `Link.addAnchor` (`link.ts:71-110`, push at `:109`) | the single choke point for every anchor addition (constructor `node.ts:569`, `reconcileParentTargets :2134/:2141`, `materializeSeam :1897/:1912/:1930`, `adoptDefChildren :2062`, translate seeding, `bindings.ts:352/355`, `ops.ts`) |
| 2 | `Link.removeAnchor` (`link.ts:112-136`, splice at `:135`) | every anchor removal except the raw ones below |
| 3 | `Link.destroy` (`link.ts:159-177`, `:161` + `:170`) | bypasses `removeAnchor`; splices **both** sides. Unconditional bump — do not gate on `anchors.length` |
| 4 | `detachNodeSafe` (`ops.ts:84-105`, raw writes `:92/:94/:101/:103`) | the most common state mutation after `addAnchor`; used by `detach`, `move`, layer teardown, `rows-clear`, `rows-mint` remove-missing, `teardownMinted` |
| 5 | `Node.orphan` (`node.ts:1738-1744`, `:1742`) | `linkOf(...).removeAnchor` bumps, then the node-side splice is raw; one entry bump covers both |
| 6 | `reconcileParentTargets` (`node.ts:2113-2146`) | `pa.target = resolved` (`:2126`) has no primitive. Today every resolved child also transits `Link.addAnchor`, so this bump is redundant — keep it as defence-in-depth and as the site the red test targets |
| 7 | `Node.markDestroyed` (`node.ts:979-982`) | bare `destroyed = true`; invalidates every **descendant** |
| 8 | `finalizeDestroyed` (`registry.ts:403-406`) | the async sweep's bare write; same reason |

Explicitly **not** bumped: `applySlice`/`applyHookSlice` (`node.ts:1623-1723`),
`compileLocal` (`:1080-1146`), `markDirty`/`markRemote`/`markPass2`/`scheduleSweep`,
`Link.setOrder` (order is not a state input), `binding.target` writes in
`translate.ts:1049-1051` (a local plan object, not an anchor), and every read path.

### 4.4 `destroyed` handling — both, not either

- The getter's `if (this.destroyed) return 'destroyed'` stays **first**
  (`node.ts:624`), before the epoch check. This makes the terminal `'destroyed'`
  value uncacheable-and-always-right and makes a cached entry on a dead node
  harmless.
- The two flag writes bump, because the *descendants* of a destroyed node must move
  `'in-tree' → 'unplaced'` (`node.ts:639`), and the short-circuit cannot see that.
  Without #7/#8 the cache serves `'in-tree'` for live descendants of a swept node —
  the loudest failure mode in the audit (leak / dead element still emitted).

Do **not** add a `destroyedAtCompute` field: with the short-circuit first it can
never fire.

### 4.5 `pathKey` — in scope, getter-only

In scope. `get pathKey()` (`node.ts:727-729`) → `pathKeyFrom` (`:737-743`)
allocates a `Set`, reads `this.parent` per level (itself `childAnchor()` +
`anchorsOf('parent')[0]`, `node.ts:653-661`) and reads `state` at the terminal. It
is read per compiled state (`makeCs :1335`), per loop drop (`:1420-1421`) and in
`warnValueRecordDrop` — the same inputs and the same epoch as `state`. On the
engine's own d12 profile it is **41% of the `stateFrom` cost**
(`docs/next-steps.md:823`: `stateFrom` 74.4 ms, `pathKeyFrom` 30.5 ms). Leaving it
out would leave roughly 40% of the target untouched and would be an odd place to
stop.

**But it must not be written back.** `pathKeyFrom` returns `this.id` on a repeated
id (`:738`), so on a cyclic parent chain the string depends on where the walk
started. Worked example: for a cycle `A → B → A` entered from a descendant `D`, the
walk yields `A = 'A/B/A'`, `B = 'A/B'`; `B`'s own `get pathKey` yields `'B/A/B'`.
Writing the walk's intermediate values back would poison `B`. `state` has no such
problem (every node on a cycle is `'unplaced'` from any entry point), which is
exactly why the write-back is sound for one and not the other. **Getter-only, same
epoch, separate commit, its own parity test.**

### 4.6 The write-back — v1.1, P1-gated, never for `pathKey`

Step 1's write-back is **correct for `state`**. Verified:

- `stateFrom` follows a single successor per node (`linkOf(child).anchorsOf('parent')[0]`
  → `stateChildAnchor()` of the owner, `node.ts:630-647`), so the chain from any
  node is a suffix of the chain from any of its descendants: the terminal value is
  identical, hence every intermediate's own `state` equals the value computed at
  the end.
- Every owner on the walk was tested `!owner.destroyed` before recursion (`:639`),
  so every write-back target is non-destroyed *at write time*. The destroyed owner
  itself must be skipped (its getter short-circuits to `'destroyed'`).
- On a cycle, every node on the cycle *and every prefix leading into it* resolves
  `'unplaced'` (the `seen` repeat is reachable from any entry point), so writing
  `'unplaced'` to all visited nodes is exact.
- Implementation constraint: the visited set must be **object identity**
  (`Set<Node>`), not the id-keyed `seen` — ids are not process-unique and two
  objects sharing one id can sit on one chain.

**Why it is not v1.** It buys the residual only. On the target shape (206 nodes, 41
dirtied, depth 6-10, epoch stable across the 41 compiles) the getter cache alone
takes the hop count from ~read-count × depth to ~distinct-nodes × depth; the
write-back then takes it to ~distinct-nodes. That is ~8× on a residual that is
already ~6% of the original 53 ms — and it is the only part carrying a multi-node
correctness invariant. Land it when the P1 instrumented run shows the residual
matters. Never for `pathKey`.

### 4.7 Enforcement — verification mode + source-scan guard (both mandatory)

1. **Verification mode.** `PP_STATE_CACHE_VERIFY=1` read at module load (precedent:
   `setCompilePassLogging`, `debug.ts:12`) plus an internal setter for tests. On
   every **hit**, recompute uncached and `throw` on mismatch. Runs with the full
   suite, `npm run typecheck`, `npm run demo:smoke`. This is the only mechanism that
   catches a missed bump at runtime; the suite must be run with it on for the
   landing pass.
2. **Source-scan guard.** A `srcSites()`-style test over `src/**` (precedent
   `tests/unit/no-clone-invariants.test.ts:725`) whose match set for the patterns
   below equals a pinned allow-list. Include `options.seam =` in the pattern set:
   `stateChildAnchor` reads `a.options.seam !== undefined` (`node.ts:615-619`), so
   **deleting that field from a live anchor changes state** without any anchor
   add/remove. No such write exists today (`bindings.ts:333,348` set it on a fresh
   options object before `addAnchor`), so the list is complete — but the guard must
   close the hole or a future refactor reopens it silently.

```
patterns: \.anchors\.(push|splice|length\s*=)   // 8 sites
          \.target\s*=\s*[^=]                  // 3 sites (node.ts:567, :2126; tests)
          \.link\s*=\s*[^=]                    // 1 site  (node.ts:2140)
          \.options\.seam\s*=\s*[^=]           // 0 sites today
          destroyed\s*=\s*true                 // 2 sites
```

### 4.8 Scope cuts (each is a deliberate decision, not an omission)

| Cut | Why |
|---|---|
| One-pass resolver threaded through `compile` | relocates invalidation into the pass that mutates mid-slice (`node.ts:1380`); cannot serve emit/sweep/dispatch |
| Per-scope / per-node epoch | unsound (§4.1) |
| Caching `stateChildAnchor` / `parent` / `children` / `isInTree` | `isInTree` falls out of `state`; the rest are not the measured cost |
| Per-compile memo inside `compile` | the multiplier is 41 separate compiles; each call re-warms |
| `serializeNode`'s hard-coded `state: 'in-tree'` (`serialize.ts:145`) | separate defect; a serialize-based parity test is vacuous either way |
| Routing the five engine bypasses through a new `setParentTarget()`/`detachAnchorLocal()` primitive | larger refactor; would also migrate 5 test fixtures. Direct bumps + guard is equally enforceable and smaller. Follow-on, not v1 |
| Iterative rewrite of `stateFrom` (unbounded recursion; `depth` unused, `node.ts:630/644`) | pre-existing, separate defect row; do not bundle |
| Any new export in `src/index.ts` | it would move the release from `X.X.Y` to `X.Y.X` |

---

## 5. Gaps + costs/benefits

### 5.1 Expected win, stated honestly

| Shape | What it removes | Expected effect on the 53 ms |
|---|---|---|
| Getter cache, stable global epoch (`state`) | the **repeat-read multiplier**: ~3,280 reads over 206 nodes at ~14 µs/read (depth 8 × the `anchorsOf('parent')` filter, measured 1.78 µs/hop at 402 anchors) | dominant term; residual ≈ one walk per distinct node per epoch ≈ 206 × 14 µs ≈ **3 ms** |
| + `pathKey` cache | the other O(depth) walk under the same key (41% of the state cost on the engine profile) | removes a separately material term (its downstream share is unmeasured) |
| + in-walk write-back (`state` only) | the residual depth factor: `distinct × depth → distinct` | ~3 ms → **~0.5 ms** |

**The engine must not promise "53 ms → 1 ms".** The downstream number is a
`stateFrom` self-time from a profile that has not been re-taken; the read count, hop
count and family-link fan-out on the *downstream* graph are unmeasured. P1 (below)
is the precondition for any published number. What the design can assert is the
*shape*: reads become O(1) after the first per epoch, and the epoch is stable across
a command's compile loop.

### 5.2 Benefits

- Output-preserving; no `CompiledState`, wire, `ApplyStatus`, journal or
  serialization change. No public API change.
- Helps every host, not one: `stateFrom` is 74.4 ms on the engine's own d12 page.
- Compounds with, and is independent of, the two larger engine candidates already
  filed (`docs/next-steps.md:834-843` R1 slice-scoped `fitReference`, R2 dirty-set
  coalescing) — it touches neither.
- The `pathKey` half also de-risks future identity work (pathKey is the identity
  key).

### 5.3 Costs / risks

| Item | Cost / risk | Mitigation |
|---|---|---|
| Invalidation discipline is a list, not an invariant | the codebase has **no** single structural write path (13 direct writes, §5.4); a missed bump is silent today | verification mode (on in CI for the landing pass) + source-scan guard |
| Hit path overhead | ~20-40 ns per read vs 2-14 µs saved | measured-safe; counters expose it |
| Cross-graph invalidation | a structural op in one graph drops another's entries (perf only) | recorded in the decision row |
| Contract weakening | `contract.md:208` / `node.md:214` currently guarantee *stronger* ("derived per call, never stored"); the new guarantee is "memoized per structural epoch, bumped by the closed list; out-of-contract structural writes undefined" | amend the owning docs (§6.4); the source-scan guard is what makes the "closed list" claim true |
| Test fixtures that write raw | `tests/unit/render.test.ts:151,:604`; `derived.test.ts:299-301`; `legacy-shape-ops.test.ts:284-288,:322-324` mutate `.target` / `.anchors.splice` directly | they warm nothing before writing, so verification mode does not fire; if one ever does, migrate it to the primitive — do not add a private cache-clear |
| Smoke numerics move | the printed d12 totals and the growth-guard envelope will shift; the derived 2.5× pins are one-sided (`demo-smoke.mjs:1149` `ratio > 2.5`) so a speedup cannot trip them | re-record the envelope; report the differential, do not ignore it (AGENTS item 4) |
| Version | `X.X.Y` only if `src/index.ts` is untouched | keep counters/bumps deep-import-only |

### 5.4 Verification of the 13 direct writes (the closed-list evidence)

`grep '\.anchors\.(push|splice|length *=)|\.target *=|\.link *='` over `src/**`
returns exactly: `ops.ts:92,94,101,103`; `link.ts:109,135,161,170`;
`node.ts:567,1047,1055,1742,2126,2139,2140`; `supervisor.ts:1840` (plus three
`binding.target` writes in `translate.ts:1049-1051` that are not anchors).
`destroyed = true` returns exactly `node.ts:980` and `registry.ts:405`. Eight bumps
cover that set; the guard pins it.

---

## 6. Reconciliation of the two passes

### 6.1 Verified (both passes, confirmed against the code)

| Claim | Verdict | Where |
|---|---|---|
| `serializeNode` hard-codes `state: 'in-tree'`; a serialize-based parity test is vacuous | **TRUE** | `serialize.ts:143-145` |
| `nodeToLegacy` never reads `.state` | **TRUE** | no `.state` occurrence in `translate.ts` |
| `diffMinimal` does not read `node.state`; emit does | **TRUE** | `render.ts:56-96`; `render-helpers.ts:544-547` |
| `Node.destroy()` does not set `destroyed`; `markDestroyed` and `finalizeDestroyed` do; the sweep is async | **TRUE** | `node.ts:956-958`; `node.ts:980`; `registry.ts:403-406`; `registry.ts:288-298` + `setTimeout` at `:285` |
| `detachNodeSafe` raw-splices four arrays; `Link.destroy` splices both sides; `reconcileParentTargets` rewrites `pa.target`/`a.link` | **TRUE** | `ops.ts:92,94,101,103`; `link.ts:161,170`; `node.ts:2126,2139,2140` |
| The downstream compiles once per dirtied id; `focusedSliceFor` = ancestor path + subtree | **TRUE** | `Provident-Electron/src/renderer/runtime.ts:855-861`; `supervisor.ts:98-137` |
| Engine read budget ~2-8 reads/node/turn | **TRUE** (3 by default: `makeCs` `:1338`, `pathKey` terminal `:741`, emit `:546`; the debug map `:1172` is gated) | `node.ts:1333-1349`; `render-helpers.ts:546` |
| `get pathKey()` is an uncached O(depth) walk calling `state` at the terminal | **TRUE** | `node.ts:727-743` (`:741`) |
| `anchorsOf('parent')` is a filter over the whole link array | **TRUE** | `link.ts:51-53` |
| Global epoch is the only cheap sound granularity | **TRUE** (two reasons, §4.1) | cross-scope edges; `pathKey` hierarchy |
| `contract.md:208` and `node.md` §1.1/§5 say "derived per call, never stored" | **TRUE**, and `node.md:156` ("no independent write path") is **already false** | `contract.md:208`; `node.md:156,214,291,420` |

### 6.2 Corrected — claims that are WRONG

1. **Step 2 F2:** "`supervisor.ts:1683`" is listed as a bare `destroyed` write. It
   is a call to `target.markDestroyed()` (`supervisor.ts:1683`). There are
   **exactly two** bare writes (`node.ts:980`, `registry.ts:405`). Correct fact:
   the audit set is 2, not 3.
2. **Step 2 F6:** "a bump inside `materializeSeam` fires on every node on every
   compile." **False as a property of the design.** `materializeSeam` is *called*
   for every viable/seam-bearing node every compile (`node.ts:1380`), but its
   writes are idempotent and gated: `hasSeamParentFor` (`:1892/:1927/:1943-1948`),
   content-equality (`:1860`), `adoptDefChildren`'s already-adopted skip (`:2053`),
   and the reversion only for anchors that no longer exist (`:1807-1811`). With
   bumps at the mutation sites — which F6 itself recommends — an unchanged compile
   bumps **zero** times. F6's *recommendation* is right; its *premise* is wrong.
3. **Step 2 F11:** "the same epoch covers [`pathKey`] for free" in the sense of a
   shared write-back. **Wrong.** `pathKey` is start-dependent on a cyclic parent
   chain (§4.5); a write-back poisons intermediates. Getter-only is correct; the
   write-back is not.
4. **Step 2 F5:** "a one-pass resolver can be worse than no cache (node A resolved
   before node B's seam re-homes A's edge → A's pre-materialization value served)."
   True only for a resolver whose memo survives a materialization **without**
   invalidation, or for a compile-threaded map. Step 1's write-back is inside one
   walk, which cannot interleave with a `materializeSeam`. The real F5 cost is
   hit-rate churn across compiles, not wrong output — and the churn is confined to
   the *first* compile of a turn.
5. **Step 1 §3 (and §6 framing):** "a per-node cache with no ancestor consultation …
   realistic saving ≈50%". True for *one* pass with one read per node (`402 reads →
   201 walks`). **It undersells the getter cache by an order of magnitude on the
   target workload**, where 41 compiles re-read the same nodes under one stable
   epoch: ~3,280 reads → ~206 walks. The 50% figure is the *single-pass whole-tree
   compile* case (the smoke's shape), not the downstream's shape.
6. **Step 1 §0 / §3: "the leaf module is right, but not for the cycle reason."**
   Correct — but neither pass noticed the stronger, independent reason: `pathKey`
   is *hierarchical*, so invalidation must be subtree-wide. That is the second
   pillar of the global-epoch decision.
7. **Both passes:** neither listed `anchor.options.seam` **presence** as a state
   input (`node.ts:615-619`) distinct from an anchor add/remove. No live write
   exists today (`bindings.ts:333,348`), so the list is complete — but it is a
   latent hole the guard must cover.
8. **Downstream record (not either pass):** `module-render-surface.md:277-278` says
   the **diff** reads `state`. It does not (`render.ts:56-96`). The record's owning
   pass should correct that line; it also under-states the emit half (one
   `isInTree` filter pass, not per-op).

### 6.3 Overreach

- **Step 2 F1:** "rewrite the five engine bypasses through a new `Node` primitive
  (`detachAnchorLocal`/`setParentTarget`)." This is a bigger refactor than the
  defect requires, it changes an internal primitive surface, and it forces five
  test fixtures to move. Direct bumps at the audited sites plus the source-scan
  guard gives the same enforcement at a fraction of the diff. Keep the primitive as
  a follow-on.
- **Step 1 §6:** proposing the write-back as "strictly better than (a) as stated"
  overstates it. It is strictly *faster* on the residual and strictly *riskier*; on
  the measured shape the residual is ~6%. Correct framing: v1 ships the getter
  cache; the write-back is a measured follow-on.
- **Step 1's red set** omits the two `destroyed` writes' *descendant* observable (it
  lists "both destroy branches" but as `node → 'destroyed'`, which is already right
  without any bump). The test that matters reads a **descendant**.
- **Step 2's red set** omits the anti-no-op compile (zero bumps on an unchanged
  slice) and the negative control that proves verification mode is armed.

### 6.4 Where they agree, and it is the substance

Both agree on: the global epoch; the leaf module; `destroyed`-first in the getter
plus bumps at both flag writes; `detachNodeSafe` and `Link.destroy` as traps; the
`reconcileParentTargets` narrow path; the vacuity of serialize-based parity;
verification mode; the source-scan guard; `pathKey` as a candidate; and "do not
report D-33 fixed on parity alone." They disagree only on *which* half of the win is
load-bearing (write-back vs getter), and that disagreement dissolves once the two
workloads are separated: single-pass whole-tree compile (write-back matters) vs
41-compile command loop (getter matters). The downstream is the second.

---

## 7. Open questions for the owner

1. **Write-back in v1 or v1.1?** Recommendation: **v1.1**, gated on P1. Evidence: the
   getter cache already removes the repeat-read multiplier (~93% of the hop
   reduction on the 41-compile shape); the write-back's residual is ~3 ms of 53 ms
   and carries the only multi-node invariant (§4.6).
2. **Is `pathKey` in scope?** Recommendation: **yes**, same unit, separate commit,
   getter-only. Evidence: `pathKeyFrom` 30.5 ms vs `stateFrom` 74.4 ms on the
   engine's d12 profile (`docs/next-steps.md:823`), read per compiled state
   (`node.ts:1335`), same epoch, same inputs. Without it roughly 40% of the measured
   state cost stays.
3. **Version class.** `0.7.1` (`X.X.Y` defect patch) **iff** `src/index.ts` gains
   nothing. Counters and the verify setter stay deep-import-only. Confirm.
4. **Primitive vs direct bumps.** Confirm v1 = eight direct bumps + guard, and that
   the `setParentTarget`/`detachAnchorLocal` primitive is a separate follow-on (it
   would also migrate `render.test.ts:151,:604`, `derived.test.ts:299-301`,
   `legacy-shape-ops.test.ts:284-288`).
5. **Contract wording.** `contract.md:208` and `node.md:214` must change from
   "derived per call, never stored" to the epoch-memoized guarantee;
   `node.md:156`/`:291`/`:420` (FS-9 "direct write … impossible") are **already
   false** and must be corrected to name the audited site list. The cache's
   guarantee is only as good as that list being true — do you accept the doc
   correction as part of this unit? (It is not a semver event: behaviour is
   unchanged.)
6. **Host bypass becomes silently stale.** Today a host writing
   `node.anchors`/`anchor.target` is merely out-of-contract; afterwards it may read
   a **stale** state. Options: (a) document "undefined, may be stale" + guard;
   (b) dev-only Proxy on `Link.anchors`; (c) a public `node.invalidateState()` (a
   public-surface addition → `X.Y.X`). Recommendation: (a) now, (b) only on a
   consumer request.
7. **Smoke numerics.** The d12 totals and the `[runtime-fork:growth]` envelope will
   move; the 2.5× derived pins are one-sided and cannot trip on a speedup. Confirm
   the re-record duty (AGENTS item 4) and that a *differential* win is reported
   rather than silently absorbed.
8. **`stateFrom` recursion.** Unbounded (no depth cap; `depth` is threaded but never
   compared, `node.ts:630/644`). Separate defect row, not this unit — confirm, so
   the memo is not credited with a fix it does not make.

---

## 8. Acceptance / red-test list

Prefix `SC-`. All are observable through the public `Node` surface (or the deep
module for counters). Ids are stable so the spec and the test file can share the
table.

| Id | Asserts | Kills |
|---|---|---|
| **SC-1** | The scripted parity scenario (seed → attach → compile/seam → move → content writes → destroy) runs with `PP_STATE_CACHE_VERIFY=1` and never throws; every node's `state` after **every** op equals the uncached walk | any missed bump, broadly |
| **SC-2** | Cache is active and bounded: read every node twice with no structural op → second pass has `misses` delta 0 and `hits` delta = n | a "cache never hits" no-op |
| **SC-3** | Non-structural writes do **not** invalidate: warm, apply content/props/css/handlers/hooks `state-slice` + `markDirty`, re-read → value unchanged **and** `misses` delta 0 | over-invalidation |
| **SC-4** | Reparent trap: on an **already-reconciled** graph (so `famLink !== link`), warm, resolve a string parent / re-home onto a family link, re-read → correct value, `misses` > 0 | `Node.addAnchor`-only bump sets |
| **SC-5** | detach / attach / move: warm → `detach` → `'unplaced'` → re-attach → `'in-tree'`; the detach half is the trap | `detachNodeSafe` bypass |
| **SC-6** | Both destroy branches, observed on a **descendant**: (a) `markDestroyed()` via `{kind:'destroy'}` on a `runtimeMinted` node; (b) `destroy()` + sweep drain → `finalizeDestroyed`. Node → `'destroyed'`, descendant → `'unplaced'` | the silent sweep leak |
| **SC-7** | Seam materialization: def-root/def-child `'prototype'` before, `'in-tree'`/carrier after `compile`; warm before, mutate, re-read | mid-compile churn served stale |
| **SC-8** | Cycle: C9(a) (`tests/unit/node.test.ts:628`) → both `'unplaced'`, no throw; warm and re-read → same | a cycle turning into a stack overflow or a stale value |
| **SC-9** | clone-instance: warm source, `inherited.link.destroy()` + `copy.anchors.splice` + attach → clone `'in-tree'`, source unchanged | `supervisor.ts:1840` bypass |
| **SC-10** | Restore/`_restoreBase`: warm, restore, new seeded instance correct, pre-base node `'destroyed'`/evicted, no cache carried onto new objects | identity reuse |
| **SC-11** | Cross-graph: same ids in two graphs; structural op in B; A's reads correct (correctness only, not cache survival) | per-scope epoch |
| **SC-12** | Journal/status parity: `ApplyStatus`, journal and `dirtied` byte-identical to a golden from the pre-change build; `state-slice` on `state` still `no-usable-state` (`supervisor.ts:1623`, `:2028`) | observable drift |
| **SC-13** | Source-scan guard: the `srcSites()` match set over `src/**` for the five patterns (§4.7) equals the pinned allow-list; a new direct write fails | future bypass |
| **SC-14** | Anti-no-op: `compile` of an unchanged N-node slice bumps the epoch **0** times; one anchor add bumps ≥ 1 | bump-per-visit noise that would zero the hit rate |
| **SC-15** | `pathKey` parity: memoized === uncached `pathKeyFrom` across attach/move/destroy/content-write; `forkKey`/wire set byte-identical | pathKey staleness (the hierarchy trap) |
| **SC-16** | Negative control: with verification on, a deliberately stale entry produced by a raw test-only structural write makes the next read **throw** | a verification mode that is not armed (green suite proving nothing) |

**Vacuous — named so they are not written:**

- two identical `expect(node.state)` reads with no counter (`SC-2` is the real form);
- `expect(walkCount).toBeGreaterThan(0)`;
- a hit counter incremented before the lookup;
- any wall-clock threshold;
- parity routed through `serializeNode` (`state: 'in-tree'` hard-coded,
  `serialize.ts:145`) or `nodeToLegacy` (no state read);
- asserting an exact epoch value;
- a `console.log`-only witness;
- a single-read-per-node check on a depth-0 node.

**Process note (AGENTS item 8).** This change is output-preserving, so classic
red-first is not directly expressible. The red is (a) the **diagnostic seam** —
`SC-2`/`SC-3`/`SC-14` fail while no cache exists, and `SC-16` fails until
verification is armed — and (b) the **mutation set** `SC-4`/`SC-5`/`SC-6`/`SC-9`,
which must fail against a naive bump policy (bump only in `Link.addAnchor`/
`Node.removeAnchor`). Write the tests first, run them against the naive policy, then
implement.

---

## 9. Sources

**Seam and algorithm.** `src/core/node.ts:623-628` (`get state`), `:630-647`
(`stateFrom`; `:639` destroyed owner; `:644` recursion), `:609-621`
(`stateChildAnchor`; `:615-619` seam read), `:649-651` (`isInTree`), `:653-661`
(`parent`), `:727-743` (`pathKey`; `:741` terminal state), `:1333-1349` (`makeCs`;
`:1335` pathKey, `:1338` state, `:1345-1346` parent/children), `:1172` (debug-gated
state map), `:1596` (path-state).

**Mutations.** `src/core/node.ts:956-958` (`destroy`), `:960-977` (`destroyLinks`),
`:979-982` (`markDestroyed`), `:988-1049` (`addAnchor`; `:1026-1027` placeholder link
destroy; `:1046-1047` push), `:1051-1057` (`removeAnchor`), `:1738-1744` (`orphan`),
`:2113-2146` (`reconcileParentTargets`; `:2126`, `:2139`, `:2140`), `:1358-1382`
(compile loop; `:1380` `materializeSeam`), `:1794-1939` (`materializeSeam`;
`:1807-1811` reversion, `:1860`, `:1892-1898`, `:1927-1936`), `:1943-1948`
(`hasSeamParentFor`), `:2042-2066` (`adoptDefChildren`; `:2053`, `:2059`, `:2062`).
`src/core/link.ts:51-53` (`anchorsOf`), `:71-110` (`addAnchor`; `:109`), `:112-136`
(`removeAnchor`; `:135`), `:138-157` (`setOrder`), `:159-177` (`destroy`; `:161`,
`:170`). `src/core/ops.ts:84-105` (`detachNodeSafe`). `src/core/registry.ts:288-298`
(sweep), `:403-406` (`finalizeDestroyed`), `:422`, `:434` (state reads).
`src/core/supervisor.ts:1298-1310` (restore re-seeds `new Node`), `:1671-1695`
(destroy op; `:1683` `markDestroyed`), `:1836-1844` (clone-instance raw splice).
`src/core/bindings.ts:333,348` (options.seam set pre-`addAnchor`).

**Readers / observables.** `src/core/render-helpers.ts:544-547` (emit liveness);
`src/core/render.ts:56-96` (`diffMinimal`, no state); `src/core/serialize.ts:143-145`
(hard-coded `state: 'in-tree'`), `:600`; `src/core/translate.ts:872-918`
(`nodeToLegacy`, no state); `src/core/supervisor.ts:538`, `:612`, `:1322`, `:1623`,
`:2028`; `src/core/registry.ts:295`, `:371`; `src/core/client.ts:63`;
`src/core/debug.ts:23`; `src/core/legacy-handlers.ts:215`.

**Contracts to amend.** `docs/specs/contract.md:208`; `docs/specs/node.md:156`,
`:214`, `:291`, `:420` (FS-9). Tracker rows: `docs/defects.md`
`D33-STATE-RESOLUTION-UNCACHED`, `docs/pending.md` §"FILED 2026-12-06 — D-33",
`docs/HANDOFF.md` Issue 9; new `docs/decisions.md` row `STATE-MEMO-STRUCTURAL-EPOCH`;
`docs/skills/designing-pages.md` §11 coverage matrix (+ §12 if a demo pins it);
`docs/releases.md` on the cut (AGENTS item 12 UR-5).

**Precedents.** `src/core/debug.ts:12` (`setCompilePassLogging` — env/setter flag);
`src/core/render-helpers.ts:98` (`findElScanCount`), `src/core/registry.ts:399`
(`finalizeHookCount`) — internal counters; `tests/unit/no-clone-invariants.test.ts:725`
(`srcSites` source scan); `tests/unit/node.test.ts:628` (C9(a) circle);
`tests/unit/render.test.ts:151,:604`, `tests/unit/derived.test.ts:299-301`,
`tests/unit/legacy-shape-ops.test.ts:284-288,:322-324` (test-side direct writes).

**Profiles.** `docs/next-steps.md:823` (`stateFrom` 74.4 ms, `pathKeyFrom` 30.5 ms at
d12), `:834-843` (R1/R2 candidates; R2 is a contract-shape change needing its own
gate). Downstream: `Provident-Electron/src/renderer/runtime.ts:18`, `:855-861`;
`src/core/supervisor.ts:98-137` (`focusedSliceFor`);
`Provident-Electron/strata/records/module-render-surface.md:250-305` (the filed
report; `:277-278` carries the diff/emit inaccuracy noted in §6.2).

**Version.** `package.json:3` (`0.7.0`); `docs/decisions.md` `VERSIONING-SCHEME`
(`X.X.Y` = defect patch).

**Landing duties.** TDD red→green per §8; `npm test` (two phases),
`npm run typecheck`, `npm run demo:smoke`; re-record the d12 totals and the
`[runtime-fork:growth]` envelope; run the suite + smoke once with
`PP_STATE_CACHE_VERIFY=1`; archive the gate record per AGENTS item 6.

# R2 union — implementation contract (branch `r2-union`)

Status: **GO (owner 2026-12-07)** — `docs/decisions.md` `R2-UNION-GO`. This is
the implementation contract for the family-mode union. It is a **branch**
change: `main` stays untouched until the branch is green. **No version bump.**

Gate record: `docs/specs/r2-dirty-coalescing-review.md` (§2.1-§2.3, the
2026-12-07 addenda). Cost evidence:
`docs/probes/r2-union-new-benchmark-2026-12-07.md`. Skip prerequisite:
`docs/defects.md` `PLACEMENT-SKIP-STILL-RENDERS`.

> **✎ LANDED 2026-12-07 on branch `r2-union`** (not merged to `main`; no version
> bump). The §3 red set is written first (`tests/unit/r2-union.test.ts`, R2-U1..
> R2-U10 + the held skip-defect cases), then the implementation: `§2.1` reason-aware
> dirty tracking + the depth/id pin (`runPass2AndFlush`), `§2.2` the skip pre-pass
> (pre-flush `resolvedStates` snapshot, up-front trigger consumption, grouped-store
> deletion, survivor-only phase loops), `§2.3` the partition (union / placement /
> path), `§2.4` the union compile + grouped store, `§2.5` the survivor phase/event
> loops, `§2.6` the leaf `src/core/compile-focus.ts` (focus set + silenced count)
> with the additive `Supervisor.takeSilencedWarnings()`, `§2.7` the reachability
> gates in `Node.compile` (consumption/seam) and `resolve.ts` `fallbackTermination`
> (the per-focus path unchanged). `docs/defects.md`
> `PLACEMENT-SKIP-STILL-RENDERS` is FIXED by the same pass.

## 1. Non-negotiable invariants

1. **The per-focus path is byte-identical.** With a single focus (no union),
   `runPass2AndFlush` must produce exactly the states, events and phase calls it
   produces today. The union is additive.
2. **No public API change.** `Node.compile`'s options, `CompileResult`,
   `CompiledState`, `ClientAPI` and `src/index.ts` are unchanged. The focus set
   and the silenced count live in a **leaf module** (the `state-cache.ts`
   precedent: no index export).
3. **Resolution is reachability-scoped** (a disjoint consumer never consumes a
   provider). Applies to the union path only; the per-focus path keeps its
   slice-wide gates.
4. **A skipped placement node is not updated** (owner ruling): no
   `pass2States`/`resolvedStates`/`__setResolved` write (even as another focus's
   context), no render, no events, no `after-compile`, **no `after-render`**.
5. **No test is weakened.** A genuinely wrong test is reported, not edited to
   pass. Wall-clock assertions are not introduced.

## 2. Design

### 2.1 Reason-aware dirty tracking + pinned order (B1, B3)

- `Supervisor` keeps `pass2Dirty: Set<NodeId>` and adds
  `nonPlacementDirty: Set<NodeId>`.
- `markPass2(id, trigger?)`: with a trigger → `pendingTriggers.set(id, trigger)`;
  without → `nonPlacementDirty.add(id)`. (A node can be in both.)
- At the start of `runPass2AndFlush`:
  - snapshot + clear `pass2Dirty`; snapshot + clear `nonPlacementDirty`;
  - order the dirty ids by **ancestor depth ascending, then id**
    (`depth = number of parent hops`; compute once into a map);
  - the same order drives the compile groups, `after-compile`, event pushes and
    `after-render`.

### 2.2 Skip pre-pass (B1 / the held defect)

Before **any** compile, and against the **pre-flush** `resolvedStates`
snapshot:

```
skip = { id in ordered :
          node exists && !node.destroyed &&
          trigger = pendingTriggers.get(id), trigger?.kind === 'placement' &&
          node.anchors.some(a => a.role === 'content') &&
          !nonPlacement.has(id) &&
          placementChangeIrrelevant(node, activePlacementOf(resolvedStates.get(id) ?? []), trigger.linkName) }
```

Then **delete every ordered id from `pendingTriggers`** (consume up front;
leaving one keeps `hasPendingWork()` true). A skipped node never enters the
compile loops, the grouped store, the phase loops or the event pushes.

### 2.3 Partition (B2)

Survivors = ordered minus skip minus destroyed/missing. With
`compileMode === 'family'`:

- **union group** = survivors that are **not** placement-routed
  (`!node.anchors.some(a => a.role === 'content')`);
- **placement group** = survivors that **are** placement-routed → each keeps
  `node.compilePath()` (node-local, E2E-2).

With `compileMode === 'path'`: every survivor keeps `compilePathSlice(node)`
(Stage 1 is later; do not coalesce path mode).

### 2.4 The union compile

- Build `unionSlice` = the union of `focusedSliceFor(node)` over the union
  group, **ordered by depth then id** (dedupe by id). The conditional provider
  universe (added once when a survivor's path carries a target and its hub does
  not answer) is **name-scoped to the union's target names** — a provider whose
  source/duplex name no union target names can never be consulted by any
  resolution arm (all query by name), so adding it is pure read volume (FR-16
  Finding 1; consumer probe: 211 of 223 live nodes read to emit 9; red set
  `tests/unit/union-slice-scope.test.ts`).
- Set the leaf module's focus set to the union group's ids, call
  `unionGroup[0].compile(unionSlice)` **once**, then clear the focus set.
- `groupByNode(cr.actionable)` → **delete every skip id** (defensive; they are
  not in the union group but may be context members) → store
  (`pass2States`, `storeResolved`, `__setResolved`).
- Placement group: per node, `node.compilePath()`, same grouped store.
- Path mode: per node as today.

### 2.5 Phases, events, after-render

After all compiles and stores:

- for each survivor **in pinned order**: `runPhaseOnNode('after-compile', node)`;
  push that survivor's `state`/`diagnostic` events from its compile result
  (union: filter `cr.actionable` by `nodeId`; placement/path: the per-node
  result) — **exactly the existing event payloads and order**;
- `events.flush(tick)`;
- for each survivor in pinned order, `!destroyed` → `after-render`.

Skipped nodes get none of these. The broader phase READ view (all survivors'
fresh states) is accepted (`R2-UNION-GO`); mutations remain unsupported.

### 2.6 Focus module (B5)

New leaf `src/core/compile-focus.ts` (types-only imports; no index export):

```
setCompileFocus(ids: ReadonlySet<NodeId> | null): void
compileFocus(): ReadonlySet<NodeId> | null
bumpSilencedWarnings(n = 1): void
takeSilencedWarnings(): number   // read-and-reset
resetCompileFocusForTests(): void
```

`Node.compile`'s `shouldWarn(node)` becomes: if `compileFocus() !== null` →
`focus.has(node.id)`; else today's `focusNodeId` logic (unchanged). At every
warning site gated by `shouldWarn`, a suppressed warning calls
`bumpSilencedWarnings()` — the **occurrence** count, independent of the
module-level dedup. `Supervisor` gets an additive
`takeSilencedWarnings(): number`.

### 2.7 Reachability-scoped gates (S1/S2/S3)

Active **only when `compileFocus() !== null`** (the union compile). The
per-focus path keeps today's `hasAnyTarget` / `consumedNames` /
`isResolutionParticipant` / `seamConsumedNames` computation byte-identically.

- Build `targetsByName: Map<string, Node[]>` (and a seam variant) once from the
  union slice's anchors.
- `related(T, P)` = `T` is an ancestor of `P` **or** `T` is in `P`'s subtree
  (walk `T`'s parent chain for the descendant case, `P`'s for the ancestor
  case; stop at the slice root).
- A runtime `valueRecord` `X` (name `a`) is **consumed** iff ∃ target
  `T ∈ targetsByName[a]` with `related(T, X)`; only then may it be dropped +
  warned. The same relation scopes the seam set.
- `fallbackTermination` is given the same relation: only a path-related
  provider can supply a drop reason; a disjoint provider does not change
  `none`→`term`.

Complexity: O(valueRecords × targets(name) × depth). Acceptable for v1; note it
in the source comment. Do not change the per-focus path.

## 2A. Amendment (owner rulings 2026-12-07): the union is FOCUS-ONLY

**What changed from §2.4–§2.6 as first written.** The union's first landing had a
non-focus slice member contribute *states*: `compile` materialized seams, ran the
emit gate and `resolveArms`/`makeCs` for every member, and the grouped store
wrote them all. Both owner rulings forbid that — *"if it's not updating, it
shouldn't render"* and *"the ancestors' HTML doesn't change"*: a non-focus member
is **context only**.

- `Node.compile` (union path only, `compileFocus() !== null`): all members still
  get `compileLocal` + the `viable`/`kinds` classification (needed for gating and
  arm termination), and a non-focus member contributes **no** `materializeSeam`,
  no emit gate, no `makeCs`/`resolveArms`, and **no `actionable`/`dropped`
  entry**. It is resolution input only.
- The classification warning (`circular-source` in the viable loop) stays
  reachable for a context member — it is a cheap graph fact, and it is where the
  §2.6 focus gate's silenced count is observed.
- Consequence: the union stores **only focus members**, so **no ancestor is
  overwritten** and the renderer is handed only changed states.
- Justification (why no context member can need the seam install/reversion): a
  removed/added seam anchor or any structural change **dirties** the node, so it
  is a survivor — hence a focus member (`tests/unit/r2-union.test.ts` R2-U11).

**Re-pointed acceptance cases (recorded reasons, no weakening).**

- **R2-U4** — the old assertion "the union stores the ancestor's full-context
  value" encoded the mechanism this amendment removes (it *was* the S4 overwrite
  and the d12 cost). The contract is now: (1) the union's **focus** states equal a
  full-tree `compile(allNodes)` oracle for those nodes, in either insertion
  order; (2) a **non-focus ancestor's stored states are UNTOUCHED** by the union
  flush; (3) the **single-focus** path still stores its slice members exactly as
  before (including the pre-existing partial-slice ancestor overwrite — R2-U4b).
- **R2-U9** — under focus-only a context member never reaches a warning site, so
  the "silenced" count is 0 for the unresolved case (previously 2): the case now
  pins the focus-only property (no context state/drop/warning), the 0 count, a
  no-focus control, and — to keep the §2.6 mechanism non-vacuous — a suppressed
  **loop-classification** occurrence (a non-focus cyclic pair) that is silenced
  *and counted*, with its drop entries withheld.

**Measured effect (quiet host, alternating A/B vs the pre-union commit, 2 runs
each):** d10 pass-2 **358.0/367.5 → 226.6/230.0 ms**; d12 pass-2
**3254.7/3008.2 → 2367.8/2434.4 ms** (−25%). The growth guard then reads
**8.99×** (the `npm test` phase-B run — d12 2114.3 ms at d10 235.2 ms),
**9.29×** (demo:smoke) and **10.34×** (a second demo:smoke on the same host) —
i.e. it **straddles the 10× bound** rather than failing structurally: the d12
target (materially below ~2.7 s) is met, but the amendment also lowers the d10
arm (to ~230 ms), so the ratio hovers at the bound.

### 2B. The union slice build (owner-directed cost step, 2026-12-07)

The remaining term was the per-survivor `focusedSliceFor` call in the union slice
build. **Profiled first** (temporary instrumentation of `runPass2AndFlush`,
reverted byte-identical before the change; one page run per depth through
`scripts/smoke-page-worker.mjs`):

| depth | pass-2 | union slice build | union `compile` | store | calls | Σ slice lengths | max slice |
|---|---|---|---|---|---|---|---|
| d10 | 227.0 ms | **114.3 ms (50%)** | 39.0 ms (17%) | 2.1 ms | 1144 | 11 368 | 11 |
| d12 | 2377.9 ms | **1503.7 ms (63%)** | 247.9 ms (10%) | 5.2 ms | 4216 | 50 280 | 13 |

The SCAN was the cost, not the result: 4216 calls × all 4095 registry nodes
(≈17.3 M iterations of `set.has` + the provider predicate in
`focusedSliceFor`'s universe pass) while the returned slices were only ~11–13
nodes — the universe predicate matched almost nothing on this page.

**The fix (§2.4, union only):** `Supervisor.unionSliceFor(nodes)` builds the
union slice **once** — each survivor's ancestor-chain + subtree closure merged by
id (no universe), then, if ANY survivor's walk path carries a target and its hub
does not answer for a consumed name (exactly `focusedSliceFor`'s condition,
evaluated per survivor over the same closure), the source/duplex provider
universe is added **once**; the result is pinned by depth then id as before. The
SET is identical to `∪ focusedSliceFor(node)`; only the construction is deduped.
`focusedSliceFor` (the per-focus path) is **untouched**.

**Measured after (quiet host):** d12 pass-2 **0.88–0.94 s** (smoke),
**1.09–1.24 s** (A/B); growth guard **5.56×–6.60×** across every run (see §2A/§4).

## 3. Red list (write first, run, report red)

`tests/unit/r2-union.test.ts` (or `tests/integration/` if the fixtures need a
real supervisor):

- **R2-U1** (S1) two dirty nodes: `X` a runtime `valueRecord` providing `"a"`,
  no reachable consumer; `Y` has a target `"a"` in a **disjoint** subtree →
  union keeps `X` rendered, **no** `value-record-drop`, `X` stays in
  `takePass2States`; a per-focus control with `Y`'s slice shows today's
  behavior.
- **R2-U2** (S2) the focus's own disposition is unchanged by a disjoint
  consumer of its name.
- **R2-U3** (S3) a disjoint provider does not change a consumer's drop reason;
  a reachable (ancestor/subtree) provider still does.
- **R2-U4** (S4/order) a multi-dirty flush produces the **same** `pass2States`
  map (keys + values) for reversed insertion orders; the union's stored
  ancestor value equals a full-tree `compile(allNodes)` oracle for the same
  node.
- **R2-U5** (skip) irrelevant placement trigger: no state event, no
  `after-compile`, **no `after-render`**, stored states unchanged, absent from
  `takePass2States`, no re-emit.
- **R2-U6** (skip reasoning) a node dirtied by an irrelevant placement change
  **and** a content write still updates; `chosenName === null` still updates.
- **R2-U7** (skip snapshot) two dirty placement nodes whose states would refresh
  each other decide from the pre-flush snapshot, in both insertion orders.
- **R2-U8** (partition, B2) one family non-placement dirty node + one
  placement-routed dirty node + (path mode) one path dirty node in one flush:
  each compiled by its own path; the union has only the first.
- **R2-U9** (S8) union focus set: survivors warn, non-survivors are silenced and
  the silenced count reflects the suppressed occurrences; `takeSilencedWarnings`
  resets.
- **R2-U10** (parity) per-focus behavior is byte-identical: a single-focus flush
  produces the same states/events/phases as `main` (capture the current
  behavior in the test before the change).

## 4. Green gate

- Target suite green; then `npm test` (phases A + B), `npm run typecheck`,
  `npm run demo:smoke` (record the growth ratio and any host-load caveat).
- If a test genuinely encodes the pre-change behavior, report it and re-point
  it **with a recorded reason** — never weaken it.
- Report: red set, implementation summary, green results, any residual.

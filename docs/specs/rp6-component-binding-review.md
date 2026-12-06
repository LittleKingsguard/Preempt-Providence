# RP-6 — incremental component binding for the incremental mint path

**Status:** GATE COMPLETE 2026-12-06 — verdict **PROCEED-AS-RESHAPED**. This is the
three-agent review required by AGENTS.md item 9 (step 1 validity, step 2
critique, step 3 change-analysis). **Read-only: no engine byte moved, no test
written.** Implementation remains behind the user's go-ahead and the normal
red-first chain (item 8).

- **Proposal source:** `docs/HANDOFF.md` Issue 8; `docs/defects.md` row
  `RP-6-COMPONENT-BINDING-NOT-CARRIED`; `docs/pending.md` §"FILED 2026-12-06".
- **Downstream record:** `Provident-Electron/strata/records/module-render-surface.md`
  §"The component-binding gap — RP-6".
- **Owning gap (verified):** a node minted by the incremental path
  (`layer-apply` / `rows-mint`) cannot carry a legacy `component` binding; the
  downstream `flatNodes` strips it silently.

---

## 1. What the proposal asks (corrected wording)

The filed request asks for an **incremental component-binding capability**, so
that a node minted at runtime by the incremental path can carry a legacy
`component` binding. The three candidate shapes are:

- **(a)** a new **managed op**;
- **(b)** a **public live-node anchor API**;
- **(c)** an extension of **`layer-apply` seed declarations**.

It also asks that the legacy plan be **reused, not reimplemented**, and that the
downstream obtain provider-target/component-link validation,
`SsrHost.mirrorForest` parity, and an acceptance row `RP-6`.

The spec must adopt these corrections:

1. **"Compile-time linking" is wrong.** Binding **creation** is translate-time
   (`translateNodeData` calls `planBindings` before construction,
   `translate.ts:918-924`, and `applyPlans` after construction, `:1015`).
   Binding **resolution** is compile-time (pass 1/2). RP-6 is a
   **binding-CREATION** gap on runtime-minted nodes, not a resolution gap
   (`HANDOFF.md` Issue 8 already says this).
2. **The real binding shape is `{reference, target?, value?}`** — not
   `{target: 'zone-format'}`. `target` is a **local injection path** on the
   host (`docs/specs/translate.md` §2.1), never a component name. K3 requires a
   non-empty string `reference` (`translate.ts:613-618`); `{target:
   'zone-format'}` is K3-vacuous and `zone-format` is not a known target path
   (`:587`), so the plan would warn `component-binding-empty` and/or
   `component-target-gap` and **create nothing** — the exact silent-success
   class RP-6 is filed against.
3. **"Per-node `component`/binding declarations" conflates three shapes.**
   `component` is a legacy envelope field deliberately absent from
   `NodeBaseData` (`types.ts:345`); `AnchorDecl` is `{role, target, options?}`
   with **no value** (`types.ts:301`); a binding declaration (reference +
   optional target + optional value) is a third shape.
4. **"Provider-target validation" has no upstream analogue.** `classifyTarget`
   is **warn + skip**, not validation (`translate.ts:498-589`). A missing
   provider is a legal unresolved state (`docs/specs/node.md` FS-8;
   `translate.md` §2.1), and `linkFor` creates Links on demand with no name
   validation (`translate.ts:192-204`). The op can validate **shape**, not
   **reachability** (§4, Q3).
5. **`SsrHost.mirrorForest` parity is downstream.** `mirrorForest` and
   `flatNodes` live in `Provident-Electron`. Upstream supplies the op and its
   contract; it cannot supply downstream parity.
6. **The plan is four steps, not one.** `planBindings` → `classifyTarget`
   inside it → `mergeSynthesized` → `new Node`; then `applyPlans`;
   `mintDefPrototypes` is a separate call (`translate.ts:921-924`, `:1015`,
   `:1020`). Handler registration happens during **planning** (`:659`).
   "Reuse `planBindings` + `applyPlans`" is correct in principle but
   insufficient alone (Q2, G4).

---

## 2. Feasibility verdict

**PROCEED-AS-RESHAPED.**

The problem is real, upstream-owned, and at the right layer. The capability is
implementable **only** as a new, post-mint, journaled managed op that runs an
**extracted pure binding planner** and lands the plan's synthesized `derived`
on the node as a **removable layer**. The proposal as written is not
implementable because:

- shape (c) is blocked by the data model (`AnchorDecl` has no value) **and** is
  contrary to a recorded ruling that a new op should carry its own
  mint-with-anchors contract rather than amend A5
  (`docs/specs/hooks-array-injection-review.md:141`);
- shape (b) bypasses the managed channel — no journal, undo, dirty sweep or
  replay gate; the `api.md` §1 ENTRY pin exists to prevent exactly that
  (`docs/specs/ops.md:330`);
- `rows-mint` is not a clean twin: its nodes are `valueRecord` rows with
  no-promotion teardown (`ops.ts:511`, `:879-889`), and a `component` row key is
  not reserved (`ops.ts:475`) — it would become a **source anchor named
  `"component"`** carrying the binding object (`ops.ts:518-523`);
- the reuse instruction, taken literally, would create an
  `ops → translate → node → ops` import cycle and would run an impure planner
  (handler registration, def-prototype minting) inside an apply-time op;
- the plan's **synthesized derived** is not applied by `applyPlans`, so "just
  add an anchor after mint" reproduces the silent-success bug;
- def-prototype minting at runtime is a **second component construction site**
  and violates the no-clone census contract
  (`docs/specs/no-clone-invariants.md:503-525`).

**Reshaped contract (one paragraph):** add one managed op, `component-bind`,
that binds **one live node** (minted or authored) to one or more legacy
component declarations. It plans via a **pure** extracted planner (no handler
registration, no def-prototype minting), refuses every declaration outside a
narrow v1 vocabulary with a **coded rejection** (no warn-and-continue), applies
the plan's anchors and its synthesized `derived.props.<k>` /
`derived.css.classes` as **one node-local layer per binding set**, journals the
layer ids, runs the **mint-side consumer walk** for created source/duplex
anchors, and is **exactly undone** by removing those layers. The binding is
**runtime-only until the node is promoted**; no serialization/reverse promise
is made for unpromoted minted nodes. v1 **refuses** seam targets
(`type`/`content`/`children`), handler targets, unprepared def-shaped provider
values, dotted references, and blocked css targets. The downstream must change
`flatNodes`, the binding shape it emits, and the forest topology;
`mirrorForest` parity remains a downstream item.

---

## 3. The smallest correct increment

### 3.1 Shape and home

**Op shape (internal, `types.ts`):**

```ts
interface ComponentBindOp {
  kind: 'component-bind'
  node: Node
  /** Caller-supplied, unique per node + binding set. The idempotency key
   *  (same id = OO-2-style no-op) and the undo handle. */
  layerId: string
  /** One legacy binding or the K7 array form, exactly the translate shape. */
  component: LegacyComponentBinding | LegacyComponentBinding[]
  sourceName?: string
}
```

Wire form: `{kind:'component-bind', node: NodeRef, layerId: string, component: ...}`.
No new `NodeBaseData` field; no `AnchorDecl` amendment; no `layer-apply` change.

**Where it lives:**

- `src/core/bindings.ts` (new): `LegacyComponentBinding`, `BindingPlan`,
  `classifyTarget`, `mergeSynthesized`/`mergeDecl`, **pure** `planBindings`
  (returns plans + the handler-registration facts, does not perform them),
  `applyPlans` (anchors + values).
- `src/core/translate.ts`: imports `bindings.ts`; performs handler registration
  explicitly from the returned facts; keeps `mintDefPrototypes`
  (translate-only).
- `src/core/ops.ts`: `bindComponent(op, ctx)` next to
  `layerApply`/`placementAttach`.
- `src/core/supervisor.ts`: apply case, replay gate, undo branch, consumer
  walk, cross-graph guard, node-less gate.
- `src/core/types.ts`: op/wire unions, `ApplyErrorCode` additions,
  `ApplyStatus` unchanged.
- `docs/specs/ops.md`, `api.md`, `translate.md`, `node.md`, `serialize.md`,
  `decisions.md`, `defects.md`.

This removes the cycle: `bindings.ts` imports only types and (type-only)
`Node`; `translate.ts` and `ops.ts` both import it; `translate.ts` keeps the
def-prototype construction site.

### 3.2 What it reuses

- **Target classification** (`classifyTarget`) — unchanged for the admitted
  subset.
- **`bindings.<ref>` synthesis** — `plan.synthesized`, applied as the node's
  layer `derived`; `node.derived` is passed as `authoredDerived` so
  authored-derived-wins is preserved.
- **Anchor/value creation** (`applyPlans`) — source/target/duplex +
  `options.applyPath`/`seam`/`handlerEvent`/`handlerPhase`; `source`/`duplex`
  `value` set exactly as translate does.
- **K8 duplicate semantics** — same reference/target guards, but **rejection**
  rather than warn+skip (§3.4).
- **Mint-side consumer walk** — the `rows-mint` shape
  (`supervisor.ts:1930-1951`), keyed on the created source/duplex anchors.
- **`removeLayer` exact inverse** — the bind layer carries
  `anchors: AnchorDecl[]`, so `removeLayer(layerId)` removes the generating
  anchors (`node.ts:775-783`) and recomputes the derived without them.

### 3.3 What it refuses (v1 scope cuts)

| Cut | Status | Why |
|---|---|---|
| **No runtime `mintDefPrototypes`** | **MANDATORY** | It is the one component construction site (`no-clone-invariants.md:503`); the registry **set-replaces** (`registry.ts:181-197`), so a second mint orphans prior prototypes; the pins are user-ratified (`hooks-array-injection-review.md:129-131`). |
| **Def-shaped provider values** | **MANDATORY: never mint; allow only an already-prepared reference** | `isDefShapedValue` (`resolve.ts:64-70`). The no-clone violation is runtime MINTING, not the existence of a def-shaped value. Allow when `defPrototypesFor(link).length > 0` (the authored document prepared it); otherwise reject `component-def-unprepared`. Blanket refusal is an acceptable simpler cut, but it is a **choice**, not a necessity, and it blocks the record's own `{reference:'<def>', target:'type'}` example. |
| **No seam targets** (`type`/`content`/`children`) | **MANDATORY** | Seam materialization is document-scoped: `materializeSeam` reads registries populated only by translate (`node.ts:1889-1937`); a seam anchor on an unprepared ref is silently inert — the same silent class. Coded `component-seam-unprepared` (or a single `component-target-unsupported`). |
| **No handler targets** (`handlers.*`, `afterAssembly`) | **MANDATORY** | `planBindings` registers handler defs during planning (`translate.ts:659`); handler defs are runtime-only and per-scope (`registry.ts:86-91`); a rejected op would leave residue, violating no-partial-application (`ops.md:232`, G7). |
| **No dotted references / blocked css targets** | **MANDATORY** | K8 recognition gaps: no apply seam; translate warns+skips. The op should refuse rather than pretend. Coded `component-target-unsupported` / `component-reference-dotted`. |
| **Only `props.<key>` and `css.classes` apply paths** | **MANDATORY** | The only implemented apply seams (`translate.md` §2.1). |
| **Exact-inverse undo** | **MANDATORY** | A new public op must not silently inherit "undo is a no-op"; the layer-per-bind shape makes the inverse cheap. |
| **Atomic pre-flight** | **MANDATORY** | The downstream's complaint is silent partial application; validate every declaration, node liveness, duplicate, def-shape, target class, and `validateDerived` **before** the first mutation. |
| **Mint-side consumer walk** | **MANDATORY** | A created provider anchor must dirty existing consumers or the op reports `applied` on stale states (`supervisor.ts:1881-1885` vs `:1930-1951`). |
| **Coded rejection, not warn+skip** | **MANDATORY** | The op is a new surface; translate's TR-F2 tolerance is a document contract, not an op contract. |
| **Declared runtime-only persistence** | **MANDATORY** | Minted nodes are serialize-excluded (`serialize.ts:152`, `:218-226`); def prototypes/handlers have no restore story. The spec must say "runtime-only until promotion." |
| **Provider/reachability validation** | **OPTIONAL** | The op can validate **shape**, never **reachability**: a sibling/cross-pane provider cannot resolve (`resolve.ts:167-248`; `resolvePathTargets` is self + path ancestors only, `:279-302`). Document a topology requirement in the acceptance row instead. |
| **Batch/multi-node op** | **OPTIONAL** | Single-node is the smallest correct increment; the downstream already issues N `move` ops, so N binds are consistent. A batch op is a later optimization. |

### 3.4 Behaviour and errors

1. **Gate:** `op.node` must resolve to a live, non-destroyed node. Reuse
   `unknown-node` / `no-usable-state`. Resolve the hub as
   `node.hubFor ?? ctx.hub`; `link-config` if neither exists (the
   `placement-attach` precedent, `supervisor.ts:1728-1729`).
2. **Idempotency:** if the node already carries `layerId`, return `applied`
   with no mutation (replay/retry safe), matching OO-2 (`ops.ts:172`).
3. **Pre-flight:** normalize `component` (single/array; `null`/`undefined`/`[]`
   = empty list); reject every non-admitted binding before mutation; reject
   duplicate `reference` and duplicate `target` against existing anchors and
   the incoming set; call `validateDerived` on the planned layer's derived.
4. **Apply:** for each admitted plan, `applyPlans`-equivalent anchor creation
   (values included), then ONE `addLayer({id: layerId, sourceName, anchors:
   decls, derived: synthesizedOnly})`. The layer's `anchors` are the undo
   handle; `derived` is the plan's synthesized declaration only (authored
   derived wins already handled by `classifyTarget`).
5. **Dirty:** `markPass2(node.id)`; for each created source/duplex anchor, walk
   `a.link.anchorsOf('target')` and `markPass2(consumer.id)` (scope-filtered,
   the `undoStateSlice` precedent at `supervisor.ts:2349-2358`); return
   `dirtied`.
6. **Journal:** `{status:'applied', dirtied, layers:[layerId],
   created:[{role,target}]}`; replay gate: all recorded layers exist on the
   node → skip. Undo: `node.removeLayer(layer.id)` per recorded layer;
   `markPass2(node)` + consumer walk.
7. **New `ApplyErrorCode` members:** `component-binding-invalid` (K3 /
   non-object / dotted reference), `component-target-unsupported`
   (seam/handler/blocked/gap), `component-def-unprepared`,
   `component-duplicate-reference`, `component-duplicate-target`. Do **not**
   reuse translate's warn codes as apply errors without recording the mapping.

### 3.5 What the downstream must also change

- **Binding shape:** emit `{reference, target?}` / `{reference, value,
  target?}` — never `{target:'zone-format'}`.
- **Topology:** a consumer resolves only against itself, a descendant in its
  compile slice, or a path ancestor (`resolve.ts:211-247`, `:279-302`). A
  **provider in a sibling pane cannot resolve**, with or without the op. The
  downstream must place the provider on the consumer's ancestor chain, a
  descendant, or the same node (duplex), and assert **after** its `move` calls
  — `applyForest` mints flat then moves (`ssr-host.ts:99-117`).
- **`flatNodes`:** stop stripping `component`; carry it into the bind op (or
  refuse by name until the op is adopted).
- **`mirrorForest`:** parity must be stated as a downstream contract — what the
  main twin is expected to resolve, given it is a root-only document
  (`ssr-host.ts:17-23`); the upstream review cannot prove it.

---

## 4. Gaps + costs/benefits

| # | Gap / cost | Evidence | Disposition in the reshaped contract |
|---|---|---|---|
| G1 | The plan is private (`planBindings`, `classifyTarget`, `applyPlans`, `mergeSynthesized`, `BindingPlan`); `LegacyComponentBinding` is declared in `translate.ts:75`. | `translate.ts:463, 498, 597, 677, 719, 762` | Extract to `bindings.ts`; move/duplicate the type into the core type surface; keep `mintDefPrototypes` in translate. |
| G2 | `ops → translate` would close `translate → node → ops → translate`; `node.ts` explicitly forbids importing translate (`node.ts:22-23`). | same | The extraction is mandatory, not a nicety; `bindings.ts` must not import translate. |
| G3 | `planBindings` has a planning side effect (`registerHandlerDef`). | `translate.ts:659`; `registry.ts:86-91` | Split planning from registration; v1 refuses handler targets so the op never registers. |
| G4 | `applyPlans` does not synthesize `bindings.<ref>` derived; the consumer's prop/class stays absent. | `translate.ts:918-924` (plan before construction) vs `:719-734` (anchors only) | The op must add the synthesized `derived` as a layer; the acceptance test asserts the **baked** prop/class, not anchor existence. |
| G5 | Target anchors are not deduped by `addAnchor` (only source/duplex are, `node.ts:1002-1013`); a replay would duplicate. | same | Op-level idempotency gate on `layerId` + pre-flight duplicate-target rejection. |
| G6 | Def-prototype minting is a second construction site; the registry **set-replaces**. | `no-clone-invariants.md:503-525`; `registry.ts:181-197` | v1 never mints; unprepared def-shaped values are refused, prepared ones are allowed. |
| G7 | Handler defs are runtime-only and per-scope; a rejected op can leave one registered. | `translate.ts:659`; `serialize.md` §4 | v1 refuses handler targets; planning is pure. |
| G8 | `layer-apply` marks only the target + minted nodes, not existing consumers. | `supervisor.ts:1881-1885` vs `:1930-1951` | The new op runs the mint-side consumer walk. |
| G9 | A destroyed provider's component anchors are not removed (`destroyLinks` handles child/content/container only). | `node.ts:960-977` | Not a v1 blocker; record the residual (the Link grows across churn). It yields **`unresolved-reference`**, not a drop (§5.2). |
| G10 | `removeLayer` removes only the layer's own decl anchors and promotes surviving minted nodes. | `node.ts:775-783`, `:835-867` | The bind layer carries its anchors, so its own inverse is exact. Removing the **creator's** `layer-apply` layer does **not** remove a binding on a promoted child — document that the binding follows the child, not the creator. |
| G11 | Runtime bindings are serialize-excluded; def prototypes/handlers have no restore story. | `serialize.ts:152`, `:218-226`; `hooks-array-injection-review.md:402-408` | Declare runtime-only until promotion. |
| G12 | Reverse emission drops a name-target anchor with no `applyPath` when a provider coexists, and reverse-excludes unpromoted minted nodes. | `translate.ts:1316-1353`, `:1405-1413` | Document: a promoted node reverses its `component` binding (synthesized derived stripped by `translate.ts:1230-1250`); an unpromoted node does not. |
| G13 | The public op union widens `StructuralOp['kind']`, which types the structure event. | `events.ts:13` | Consumer-visible type change; `X.Y.X` version class (`docs/pending.md` §"FILED 2026-12-06 — RP-6"). |
| G14 | `api.md` is already stale: its op union omits `layer-apply`/`rows-mint`/`rows-clear`, and its `ApplyError` list omits their codes. | `api.md:78-99` | The spec pass must repair the owning doc before adding a member (do not stack a new member on a stale union). |
| G15 | Per-node same-name providers are quadratic in resolution and only warn at 2×. | `resolve.ts:263-265`, `:413-428` | Price it; require unique reference names per node for value providers; add a states-per-consumer census row to the demo. |
| G16 | The growth guard measures the fork-stress family, not a component-bound forest. | `decisions.md` `RUNTIME-FORK-GROWTH-GUARD` | No protection here; the new demo must pin its own compile/emit totals. |

**Benefits.** One managed, journaled, replayable, exactly-undoable
binding-creation surface. The downstream can stop stripping `component`, can
validate loudly, and can bind a runtime forest without re-translating the whole
document. The plan is reused, so the v1 vocabulary cannot fork from translate.

**Costs.** A planner extraction (cycle-safe), a new op kind and error codes, a
journal gate and undo branch, a dirty walk, a public type-surface widening, and
doc ripple across `ops.md`/`api.md`/`translate.md`/`node.md`/`serialize.md`/
`decisions.md`/`defects.md`/skills. Plus a demo and census pin. This is an
`X.Y.X` feature, not a patch.

**Better/cheaper alternatives.**

- **(e) Do nothing / downstream refuses by name.** The acceptance row currently
  passes on a loud refusal (`module-render-surface.md` §"Acceptance row"). Zero engine cost,
  honest. The downstream loses incremental component bindings but can route
  component-bearing forests through `translateLegacy` (the static path already
  works, `runtime.ts:172`). If D-483's incremental requirement is soft, this is
  the right call.
- **(f) Static-path fallback.** The downstream merges the forest into the
  authored envelope and re-translates. Correct, but O(document) per revision;
  the downstream deliberately avoids this.
- **(g) Raw `addAnchor` API.** Cheapest to write, dishonest: no journal/undo/
  dirty/replay, and no synthesis. Reject.

The reshaped op is justified **only if** the owner confirms D-483 needs
incremental binding creation (Q1). Otherwise PARK.

---

## 5. Reconciliation of the two passes

### 5.1 Claims independently verified as correct

1. **`fitReference` consults the per-name Link only in `fallbackTermination`;
   resolution is path-scoped; a sibling provider cannot resolve.** Verified.
   `fitReference` checks own anchors, slice-bounded descendants, then viable
   ancestors; only the last line calls `fallbackTermination`
   (`resolve.ts:205-248`). That function reads the hub Link but **skips viable
   providers** (`:167-190`), returning only `term`/`none`; `focusedSliceFor`
   suppresses the provider-universe sweep when the hub answers
   (`supervisor.ts:117-134`). `resolvePathTargets` is self + path ancestors only
   (`resolve.ts:279-302`). The rows fan-out works because the consumer is the
   ancestor (`hooks-array.test.ts:285-286`). A cross-pane sibling provider
   silently yields `unresolved-reference`.
2. **The def-prototype registry is set-replace, not append.** Verified:
   `scope.defPrototypes.set(link, protos)` and
   `scope.defRootPrototypes.set(link, root)` (`registry.ts:181-197`). A runtime
   `mintDefPrototypes` per bind call would overwrite the per-name entry.
3. **`applyPlans` alone does not synthesize `bindings.<ref>` derived.**
   Verified: translation plans **before construction** and merges into the base
   (`translate.ts:918-924`); `applyPlans` only adds anchors and values
   (`:719-734`); `state-slice` cannot target `derived.*` (`types.ts:243`).
4. **`removeLayer` cannot unwind a binding created on a minted child via the
   creator's layer.** Verified: `removeLayer` walks the removed layer's own
   decls and removes matching anchors **from that node** (`node.ts:775-783`),
   then `teardownMinted` promotes survivors (`:835-867`).
5. **`AnchorDecl` cannot carry a provider value; shape (c) is blocked.**
   Verified: `AnchorDecl` is `{role, target, options?}` (`types.ts:301`);
   `materializeAnchors` never sets values (`node.ts:1757-1783`).
6. **`layer-apply` half-mints before the validating `addLayer`, and a destroyed
   target escapes as a plain throw.** Verified: mint/register/attach loop first,
   then `target.addLayer(...)` (`ops.ts:179-198`); `addLayer` calls
   `ensureWritable`, which throws a plain `Error` (`node.ts:2092-2094`);
   `apply` rethrows non-coded errors (`supervisor.ts:2005-2016`); the
   destroyed-target guard covers `rows-mint`/`rows-clear` only
   (`:1500-1512`), not `layer-apply` (`:1866-1872`).
7. **`removeLayer`/`teardownMinted` promotes survivors.** Verified
   (`node.ts:854-857`).
8. **The downstream strips `component` in both twins, and the Supervisor is
   hub-less.** Verified (`render-pipeline.ts:132-142`; `ssr-host.ts:71-83`;
   `runtime.ts:176`; `supervisor.ts:331-334`). A bind op using `this.hub` alone
   would create private Links; use `node.hubFor ?? ctx.hub`.
9. **The acceptance row passes on refusal.** Verified
   (`module-render-surface.md` §"Acceptance row").

### 5.2 Claims corrected by this gate

**WRONG-1 — the destroyed-provider consequence.** Step 2 (finding #5, second
half) said a destroyed provider's stale anchor makes `fallbackTermination`
classify the name as `term`, so consumers **drop their arm**. **False.**
`chainKindOf` on a destroyed provider returns `unplaced` (its child edge is
dissolved by `destroyLinks`, `node.ts:960-977`), and `isViable` treats an
**unplaced self-provider with a source/duplex anchor** as viable
(`resolve.ts:148-154`) — and `destroyLinks` does **not** remove source/duplex
anchors. `fallbackTermination` therefore **skips** it, yielding no hit and no
term, so the consumer records **`unresolved-reference`**, not a drop. The leak
is real (the source anchor stays on the shared Link and the Link grows across
churn); the drop consequence is not. (`destroyed-owner` at `resolve.ts:139` is
a different case — a destroyed ancestor in a family chain, not a destroyed
provider.)

**WRONG-2 — candidate-shape labels.** Step 1 labeled the **post-mint op** as
"shape (b)" and a **new mint op** as "shape (a)". The filed request's (a) is
the new managed op, (b) the public live-node API, (c) the `layer-apply` seed
extension. The analysis is right; the labels are wrong. This record uses the
filed labels.

**WRONG-3 — blanket def-value refusal.** Step 2 (finding #1) stated "refuse
def-shaped provider values" as an absolute v1 rule. The no-clone violation is
runtime **minting**, not the existence of a def-shaped value. A def-shaped
value whose reference is **already registered** by the authored document
(`defPrototypesFor(link).length > 0`) needs **no** new construction and is the
normal D-483 case. The corrected v1 rule (adopted in §3.3): **never mint; allow
a prepared reference, reject an unprepared one** (`component-def-unprepared`).
Blanket refusal remains an acceptable simpler scope cut, but it is a choice,
not a necessity, and it blocks the record's own example.

**WRONG-4 — "the op payload must carry `value`" is half the requirement.** The
op must carry the **synthesized derived** too. A value-bearing provider with a
`props.<k>` target needs both the anchor value and the
`derived.props.<k> = {$:'bindings.<ref>'}` read.

### 5.3 Overreach and misses

- **Step 1 overreaches** by naming a "pure planning seam" as a prerequisite but
  not naming the cycle. Step 2 correctly identifies the `ops → translate` cycle
  and the `api.md` staleness.
- **Step 1 misses** the topology constraint: it treats "provider-target
  validation" as a policy choice but does not state that a sibling provider
  **cannot resolve**. Step 2's finding #3 is the load-bearing correction.
- **Step 2 overreaches** in finding #5's drop consequence (WRONG-1) and in
  finding #1's blanket def-value refusal (WRONG-3).
- **Both passes miss** `component: []` / `null` parity: `planBindings` treats
  `[]` as a valid empty list and `null`/`undefined` as absent
  (`translate.ts:605-608`). The op must accept `[]` and no-op, not invent a new
  rejection.
- **Both passes miss** that `layer-apply`'s `decls` materialize via
  `materializeAnchors`, which routes string targets through `node.hub` — and
  `layerApply` passes `target.hubFor ?? ctx.hub`. The new op must use the same
  hub rule, not `this.hub`.

---

## 6. Open questions for the owner

1. **Does D-483 actually require incremental binding creation, or can
   component-bearing forests go through `translateLegacy`?** The acceptance row
   passes on refusal (`module-render-surface.md` §"Acceptance row"), and the static path
   already plans bindings (`runtime.ts:172`). If the static fallback is
   acceptable, **PARK**; the op is an `X.Y.X` cost with no proven consumer.
   Evidence: `docs/pending.md` §"FILED 2026-12-06 — RP-6"; `HANDOFF.md` Issue 8.
2. **Is the planner extraction approved as the reuse mechanism?** The
   alternative (op imports `translate.ts`) creates
   `translate → node → ops → translate`; `node.ts:22-23` explicitly forbids
   importing translate. Evidence: `translate.ts:463-817`; `ops.ts:1-8`;
   `node.ts:22-23`. (Recommended: yes, `src/core/bindings.ts`.)
3. **What does "provider-target validation" mean, given resolution is
   topology-scoped?** The op can validate shape (reference, target class,
   duplicates) but **not** reachability: a sibling provider cannot resolve
   (`resolve.ts:205-248`, `:279-302`). Confirm the acceptance row pins a
   resolvable topology (provider ancestor/descendant/same-node) and asserts
   **after** the downstream `move`s (`ssr-host.ts:99-117`).
4. **Def-shaped provider values: blanket refusal, or refuse only when
   unprepared?** The no-clone pin forbids runtime minting
   (`no-clone-invariants.md:503-525`; `registry.ts:181-197`). Allowing an
   already-registered reference avoids minting and preserves the
   `{reference:'<def>', target:'type'}` case; blanket refusal is simpler but
   blocks the record's own example. Which is v1?
5. **Seam targets: v1 refusal, or a later gate?** Seam materialization needs
   translate-time prototypes and a whole-document `seamRefs` scan
   (`translate.ts:825-860`; `node.ts:1889-1937`). Confirm v1 is non-seam only.
   If the owner wants `type`/`children` in v1, that is a separate user-ratified
   amendment with a registry-reuse guard and a census update.
6. **Undo: exact inverse via the bind layer, or documented no-op?** The
   reshaped contract proposes exact inverse (`removeLayer` per recorded layer).
   The per-kind table currently documents `layer-apply` as a no-op
   (`ops.md:333`); a new op should not inherit that silently. Confirm exact
   inverse.
7. **Atomicity boundary: is a separate bind op after `layer-apply` acceptable,
   or must binding be atomic with the mint?** The downstream already does
   `layer-apply` + `move` as separate ops (`ssr-host.ts:97-117`;
   `render-pipeline.ts:234-257`). A separate bind op is consistent; an atomic
   mint+bind is a larger shape (and shape (c) is blocked).
8. **Persistence: is runtime-only acceptable?** Minted nodes are
   serialize-excluded (`serialize.ts:152`, `:218-226`); handler defs are
   runtime-only; def prototypes are census-dependent. If D-483 needs bindings
   to survive save/restore, this is a much larger change than an op (a
   batch-record analogue). Confirm runtime-only.
9. **Version class and public type ripple:** the op widens
   `StructuralOp['kind']`, which types `PreemptEvent` (`events.ts:13`). Confirm
   `X.Y.X` and that consumer exhaustive switches are allowed to break (the
   `docs/pending.md` §"FILED 2026-12-06 — RP-6" version note).
10. **Downstream ownership of `mirrorForest` parity:** upstream cannot prove
    the main twin resolves the binding; the twin is a root-only document
    (`ssr-host.ts:17-23`). Confirm the parity statement is a downstream
    contract with its own test.

---

## 7. Acceptance / red-test list

Each case asserts **observable behaviour**, not internal state. Red-first: write
these before implementation; run and report the failing set; then implement.

| ID | Drive | Assertion |
|---|---|---|
| `RP6-R1` | Mint a node via `layer-apply`, then `component-bind` `{reference:'theme', value:'dark', target:'props.mode'}`; compile | The node's compiled `props.mode` is `'dark'`; the provider anchor has `value:'dark'`; the synthesized `derived.props.mode = {$:'bindings.theme'}` is present before the bake and stripped on reverse; the op reports `applied` and `dirtied` contains the node. |
| `RP6-R2` | Same as R1 with `target:'css.classes'` and a consumer | The consumer's compiled `css.classes` **appends** the resolved value; reverse emits `target:'css.classes'` and strips the synthesized derived; no duplicate derived key on re-translate. |
| `RP6-R3` | Pre-existing consumer of `theme`; then bind a new provider on a minted node | The existing consumer's id is in `dirtied` and its next flush sees the new provider (the mint-side walk). A second compile without the walk (control) stays stale. |
| `RP6-R4` | `component-bind` a consumer `{reference:'theme', target:'props.mode'}` on a minted child; then `removeLayer(bindLayerId)` | The anchor and the synthesized derived are gone; `node.derived.props.mode` is absent; `undo()` of the journaled op yields the same state (exact inverse); the report's `scheduledDirtied` includes the node. |
| `RP6-R5` | Replay the journal after `component-bind` | No duplicate anchors (especially target anchors), no duplicate derived keys; the replay gate skips the already-applied entry; page state is unchanged. |
| `RP6-R6` | `component-bind` with `{target:'zone-format'}` | `rejected` with `component-binding-invalid` (K3); **zero** anchors created; no partial layer; graph unchanged. |
| `RP6-R7` | `component-bind` with a def-shaped value `{reference:'card', value:{type:'div', content:'x'}, target:'type'}` | Unprepared reference → `rejected` with `component-def-unprepared`; **no** prototype minted; `defPrototypesFor` unchanged; no census growth. Prepared reference (authored doc registered it) → accepted without minting. |
| `RP6-R8` | `component-bind` with a seam target (`type`/`content`/`children`) | `rejected` with `component-seam-unprepared`; no seam layer, no inert anchor. |
| `RP6-R9` | `component-bind` on a destroyed node / unknown id | `no-usable-state` / `unknown-node`; no throw escapes `applyCommand`; no node minted or mutated. |
| `RP6-R10` | `component-bind` with two bindings sharing a reference, or two sharing a target | `rejected` with `component-duplicate-reference` / `component-duplicate-target`; keep-first is **not** silently applied; graph unchanged. |
| `RP6-R11` | `component-bind` on a node whose `hubFor` is undefined and the supervisor has no hub | `rejected` with `link-config`; no private Link created. |
| `RP6-R12` | Two isolated graph scopes, one hub; bind in A, inspect B | A's binding is invisible/foreign to B; B's compile and census are unchanged; the consumer walk does not leak a cross-graph id into A's `dirtied`. |
| `RP6-R13` | `component: []` and `component: null` | Accepted; `applied` with no layers and no warnings; no new rejection class. |
| `RP6-R14` | Reverse round-trip of a **promoted** minted node with a binding | `nodeToLegacy` emits `{reference, target, value?}`; re-translate via `translateLegacy` reproduces the same anchors and synthesized derived; an **unpromoted** node remains reverse-excluded (documented runtime-only). |
| `RP6-R15` | Downstream topology: provider and consumer as **siblings** under a common parent; bind both, compile after the `move`s | The consumer reports `unresolved-reference` (documented; the op is `applied` but resolution is path-scoped). The acceptance row must **not** claim resolution for this topology. |
| `RP6-R16` | Downstream topology: provider on the consumer's ancestor chain (or same node duplex); bind, compile after `move`s | The consumer resolves the value/class; the emitted document contains it; `SsrHost.mirrorForest` (downstream test, if adopted) shows the same. |
| `RP6-R17` | `component-bind` then `layer-apply` teardown of the creator (remove creator layer) | The surviving minted child keeps its binding (promotion semantics documented); a doomed child's anchors are **not** removed by the creator's teardown (recorded residual; assert the leak, do not assert a clean sweep). |

---

## 8. Sources (file:line)

**Ops / types**

- `src/core/types.ts:234` — `StructuralOp` union; `:265` — wire union;
  `:270-276` — `ApplyStatus`/`ApplyErrorCode`; `:243` — `targetProp` union (no
  `derived.*`); `:301` — `AnchorDecl` (no value); `:316-336` — `NodeLayer`
  (anchors/derived/value); `:345` — `NodeBaseData` (no `component`); `:357` —
  `NodeData` alias; `:173-183` — `RowsMintOp` (`mintKind`).
- `src/core/ops.ts:125-146` — `placementAttach` precedent; `:170-199` —
  `layerApply` (mint then `addLayer`; A5 anchors veto; OO-2 no-op); `:475` —
  `RESERVED_CONSTRUCTION_KEYS`; `:478-531` — `mintRowNode` (valueRecord, row
  fields as source anchors); `:633` — destroy; `:610` — `execute` dispatch.
- `src/core/node.ts:22-23` — no `translate` import; `:745-762` —
  `addLayer`/`ensureWritable`; `:764-792` — `removeLayer` (decls → anchors,
  then teardown); `:794-817` — `removeLayersForSource`; `:835-867` —
  `teardownMinted` (promotion); `:879-889` — `rowsTeardown` (no promotion);
  `:960-977` — `destroyLinks` (component/source/duplex out of scope);
  `:988-1049` — `addAnchor` (source/duplex dedup only); `:1072-1078` —
  `reconcileAnchors`; `:1119-1132` — layer derived merge; `:1757-1783` —
  `materializeAnchors`; `:1889-1937` — `materializeSeam` (registries; empty =
  no-op); `:2092-2094` — `ensureWritable` plain throw.
- `src/core/translate.ts:75` — `LegacyComponentBinding`; `:463-478` —
  `BindingPlan`; `:492` — `CSS_BLOCKED_TARGETS`; `:498-589` —
  `classifyTarget`; `:597-673` — `planBindings` (K3/K8; `:659` handler
  registration); `:677-714` — `mergeSynthesized`/`mergeDecl`; `:719-734` —
  `applyPlans`; `:762-819` — `mintDefPrototypes`; `:825-871` —
  `collectSeamRefs`; `:918-924` — plan before construction; `:1015-1020` —
  applyPlans + mint; `:1214-1254` — reverse derived strip; `:1316-1353` —
  reverse component emission; `:1405-1413` — reverse-exclusion/preserve.
- `src/core/registry.ts:86-91` — `registerHandlerDef` (per-scope set);
  `:181-197` — def-prototype registries (set-replace); `:219-226` —
  `defNameForLink`.
- `src/core/resolve.ts:64-70` — `isDefShapedValue`; `:102-111` — `providersOn`;
  `:126-156` — `chainKindOf`/`isViable`; `:167-203` — `fallbackTermination`
  (skips viable); `:205-248` — `fitReference`; `:279-302` —
  `resolvePathTargets` (self + path ancestors); `:263-265` — fan-out warn;
  `:413-428` — arm fork.
- `src/core/supervisor.ts:117-134` — `focusedSliceFor` provider-universe
  suppression; `:331-334` — constructor (`hub=null`); `:1465-1512` — apply
  gate/rows destroyed guard; `:1860-1885` — layer-apply (target + minted only);
  `:1887-1967` — rows-mint + mint-side walk; `:2005-2016` — catch (rethrow
  non-coded); `:2023-2127` — replay; `:2069-2082` — replay gates; `:2175-2302`
  — undo; `:2205-2295` — per-kind undo; `:2349-2358` — scope-filtered consumer
  walk.
- `src/core/serialize.ts:152` — children exclude derived; `:218-226` —
  `serializeSlice` excludes `originLayer`/`runtimeMinted`; `:560-601` —
  `reRegisterDefPrototypes`.
- `src/core/events.ts:13` — `structure.op: StructuralOp['kind']`.

**Specs / decisions / records**

- `docs/specs/ops.md:195-215` — OO-1..OO-7; `:232` — no partial application;
  `:330-333` — journal/undo table (`layer-apply` no-op); `:295` — post-dirty
  sweep.
- `docs/specs/translate.md:300-345` — §2.1 target table (props/css/handlers/
  component); `:436`, `:500`, `:662`, `:676` — K3/K7/K8/TR-H2/TR-H10.
- `docs/specs/node.md:353` — resolution table; `:405-425` — FS-8 (unresolved is
  legal).
- `docs/specs/api.md:78-99` — op union + `ApplyError` (stale: omits
  `layer-apply`/`rows-mint`/`rows-clear`).
- `docs/specs/no-clone-invariants.md:503-525` — one component construction
  site; `:250-261` — resolution + seam, no mint/copy.
- `docs/specs/hooks-array-injection-review.md:129-141` — user-ratified pins;
  the new op carries its own mint-with-anchors contract; `:402-408` — no
  `loadState` re-mint hook; `:485-500` — census/pricing.
- `docs/decisions.md` — `RUNTIME-FORK-GROWTH-GUARD`;
  `DESTROY-DISSOLVE-PLACEMENT-ANCHORS`.
- `docs/pending.md` §"FILED 2026-12-06 — RP-6" — the filed request + `X.Y.X`.
- `docs/defects.md` row `RP-6-COMPONENT-BINDING-NOT-CARRIED`.
- `docs/HANDOFF.md` Issue 8 — the four-field handoff; the
  `createBindingAnchors` correction.
- `tests/unit/legacy-shape-ops.test.ts:472-700` — layer-apply O1-O9 (anchors
  veto, teardown, idempotency).
- `tests/unit/hooks-array.test.ts:285-286` — consumer-is-ancestor topology.
- `tests/unit/multi-graph-isolation.test.ts:106-210` — cross-graph mint/rows/
  clone guards.
- Downstream: `Provident-Electron/src/main/ssr-host.ts:17-23`, `:71-126`;
  `src/renderer/render-pipeline.ts:132-142`, `:234-257`;
  `src/renderer/runtime.ts:172-176`;
  `strata/records/module-render-surface.md` §"Acceptance row".

---

**Bottom line.** RP-6 is a real upstream capability gap, and the managed op is
the right layer. The proposal as written is not implementable: the binding
shape is wrong, shape (c) is blocked by `AnchorDecl` and a recorded ruling, the
plan is private/impure, runtime prototype minting violates the no-clone census
contract, and `applyPlans` alone does not synthesize the consumer's derived.
The smallest correct increment is a post-mint, journaled `component-bind` op
over an extracted pure planner, landing anchors + synthesized derived as one
removable layer, with v1 refusing seam/handler/unprepared-def/dotted/blocked
targets, exact-inverse undo, atomic pre-flight, and a mint-side consumer walk.
The downstream must change the binding shape, the forest topology, `flatNodes`,
and own `mirrorForest` parity. If the owner does not need incremental binding
creation, the honest alternative is to **refuse component-bearing forests by
name** and route them through `translateLegacy` — the acceptance row already
passes on that.

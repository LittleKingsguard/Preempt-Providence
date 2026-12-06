# `component-bind` — incremental component binding (RP-6 v1)

**Status:** **LANDED 2026-12-06** — implements the reshaped contract of
`docs/specs/rp6-component-binding-review.md` (gate **PROCEED-AS-RESHAPED**).
Owner go-ahead 2026-12-06 ("implement reshaped v1, red-first"). Version
class **`X.Y.X`**; this spec does not cut the release.

**Landing record (2026-12-06).** Red set
`tests/unit/component-bind.test.ts` RP6-R1..R17: **20/20 green**, controls
RP6-R13a/RP6-R13b included. `RP6-R11` required one owner-approved
fixture-baseline correction: its `DEFAULT_SCOPE.registered.size` baseline was
captured BEFORE the test's own `new Node(...)` (the constructor calls
`registerNode`, `node.ts:544` → `registry.ts:271-275`), so it measured
construction + bind instead of the bind delta; the assertion is unchanged and
the baseline now sits AFTER construction. Validation trio: `npm test`
(phase A 95 files / 1558 passed + 9 skipped; phase B 2 files / 14 passed),
`npm run typecheck` clean, `npm run demo:smoke` exit 0 (growth guard
pass2-ratio 8.31× < 10× bound, margin 1.20×).

- **Gap:** `RP-6-COMPONENT-BINDING-NOT-CARRIED` (`docs/defects.md`).
- **Gate:** `docs/specs/rp6-component-binding-review.md` (three-agent, AGENTS.md
  item 9). The review's **Q1** is answered by the owner's go-ahead: implement.
- **Downstream:** `Provident-Electron/strata/records/module-render-surface.md`
  §"The component-binding gap — RP-6".

## 1. Purpose and non-goals

**Purpose.** Give the incremental mint path a lawful way to create a legacy
`component` binding on a **live node** (minted by `layer-apply`/`rows-mint`, or
authored), reusing the translate-time binding plan. One managed op, one
node-local removable layer per binding set.

**Non-goals (v1).**

- No `component` member on `NodeBaseData`; no change to `layer-apply` /
  `rows-mint`; no `AnchorDecl.value` amendment.
- No runtime def-prototype minting. A def-shaped value is admitted only when
  the reference is already prepared by the authored document.
- No seam targets (`type`/`content`/`children`), no handler targets
  (`handlers.*`, `afterAssembly`), no dotted references, no blocked css targets.
- No persistence/restore promise for an unpromoted minted node. Runtime-only
  until promotion.
- No `SsrHost.mirrorForest` parity (downstream).

## 2. Public surface

### 2.1 Op shape (`src/core/types.ts`)

```ts
export interface ComponentBindOp {
  kind: 'component-bind'
  node: Node
  /** Caller-supplied, unique per node + binding set. Idempotency key
   *  (same id = no-op) and undo handle. */
  layerId: string
  /** One legacy binding or the K7 array form — exactly the translate shape. */
  component: LegacyComponentBinding | LegacyComponentBinding[]
  sourceName?: string
}

export interface WireComponentBindOp {
  kind: 'component-bind'
  node: NodeRef
  layerId: string
  component: LegacyComponentBinding | LegacyComponentBinding[]
  sourceName?: string
}
```

Add `ComponentBindOp` to `StructuralOp` and `WireComponentBindOp` to
`WireStructuralOp`. The op carries `node`, so it passes the supervisor's
node-less gate and the existing cross-graph guard without new exemptions.

### 2.2 Errors (`ApplyErrorCode`)

Add exactly these members:

| Code | Trigger |
|---|---|
| `component-binding-invalid` | `component` is not a binding/array of bindings; an entry is not an object; `reference` is absent/empty/non-string; `reference` is dotted (no `bindings.<ref>` synthesis). |
| `component-target-unsupported` | A target outside the v1 vocabulary: seam (`type`/`content`/`children`), handler (`handlers.*`), blocked css (`css`, `css.id`, `css.style`), dotted/empty `props.*`, malformed `props` forms, any unknown target. |
| `component-def-unprepared` | A def-shaped provider `value` whose reference has no prepared def prototype in the node's graph scope. |
| `component-duplicate-reference` | The incoming set names the same `reference` twice, or the node already carries a source/duplex/target anchor for that reference. |
| `component-duplicate-target` | The incoming set names the same `target` twice, or the node already carries a target anchor with that target string. |

`ApplyStatus` is unchanged. The op either applies or rejects; it never applies
with a silent skip.

### 2.3 Module boundary

`src/core/bindings.ts` (new) owns:

- `LegacyComponentBinding` (moved from `translate.ts`; `translate.ts`
  re-exports it so the public type surface is unchanged).
- `BindingPlan`, `classifyTarget`, `mergeSynthesized`, `mergeDecl`,
  `planBindings`, `applyPlans`.

It must **not** import `translate.ts`. `translate.ts` imports it and keeps
`mintDefPrototypes` and the handler-registration act.

`planBindings` becomes **pure**: it returns the handler-def facts instead of
registering them.

```ts
export interface PlannedHandlerDef {
  reference: string
  def: { name: string; body: string; format: 'legacy' | 'modern' }
}

export function planBindings(
  component: unknown,
  authoredDerived: DerivedDecl | undefined,
  warnings: TranslatedWarning[],
  path: string,
): { plans: BindingPlan[]; count: number; handlerDefs: PlannedHandlerDef[] }
```

`translateNodeData` registers each returned `handlerDefs` entry with
`registerHandlerDef(reference, def, graphScope)` at the same point it does
today. This is a behaviour-preserving refactor: every `component-*` warn code
and string stays byte-identical (TR-F2 containment).

## 3. Op semantics

`bindComponent(op, ctx)` in `src/core/ops.ts`, dispatched by
`Supervisor.apply` and by `execute`.

### 3.1 Gate and idempotency

1. `op.node` must be a real, live `Node`; otherwise `unknown-node` /
   `no-usable-state` (destroyed). Never throw a plain `Error` past `apply`.
2. `hub = op.node.hubFor ?? ctx.hub`; if both absent, `link-config` (the
   `placement-attach` precedent).
3. If `node.layers` already holds `op.layerId`, return
   `{status:'applied', dirtied:[]}` with **no mutation** (OO-2-style; replay
   and retry safe).
4. `component` normalisation: `undefined`/`null`/`[]` → applied, no layer, no
   warning. A non-array non-object → `component-binding-invalid`.

### 3.2 Pre-flight (atomic; before the first mutation)

1. Call `planBindings(op.component, node.derived, warnings, 'component-bind')`.
   **Note:** `node.derived` is the pre-op merged derived (base + prior layers);
   using it implements authored-derived-wins. Because duplicate targets are
   rejected, a prior bind layer cannot silently suppress a new synthesis.
2. Reject every plan outside the v1 vocabulary:
   - `plan.seam !== undefined` → `component-target-unsupported`.
   - `plan.handlerEvent !== undefined || plan.handlerPhase !== undefined` →
     `component-target-unsupported`.
   - any `handlerDefs` entry → `component-target-unsupported` (v1 never
     registers a handler def).
   - a plan with no `applyPath` and no `synthesized`:
     - if the binding declared a `target` → `component-target-unsupported`
       (a recognition-only gap);
     - if the binding declared **no** `target` (a provider-only source/duplex)
       → admitted; the anchor is the whole binding (no apply path is expected).
   - the only admitted apply paths are `props.<key>` and `css.classes`.
3. A def-shaped provider value (`isDefShapedValue(plan.value)`, `resolve.ts`)
   whose reference has no prepared prototype in `node.graphScope` (i.e.
   `defPrototypesFor(link, scope).length === 0 && defRootPrototypeFor(link,
   scope) === undefined`) → `component-def-unprepared`. A prepared reference is
   admitted **without minting**.
4. Duplicate checks: against the incoming set (`reference`, `target`) and
   against `node.anchors` (source/duplex/target by reference; target by target
   string) → the two duplicate codes.
5. Build the layer's `derived` from `mergeSynthesized(undefined, plans)`
   (synthesized only; authored wins already applied by `classifyTarget`).
   Call `validateDerived(derived)` before mutation; a throw is contained as
   `component-binding-invalid`.
6. No mutation has happened yet.

### 3.3 Apply

1. `decls: AnchorDecl[]` — one per plan: `{role: plan.role, target:
   plan.reference, options}` where `options` carries `applyPath`/`seam`/
   `handlerEvent`/`handlerPhase` exactly as `applyPlans` does today.
2. `node.addLayer({ id: op.layerId, sourceName: op.sourceName ?? 'component-bind',
   anchors: decls, derived })`. `addLayer` validates before mutating; its
   `reconcileAnchors` materialises the anchors through `materializeAnchors` and
   dedups role+target (pre-flight guarantees none pre-exist). The layer's
   `anchors` are the exact undo handle.
3. For each plan with `value !== undefined`, find the materialised anchor
   (`role === 'source' || role === 'duplex'`, `target === plan.reference`) and
   set `anchor.value = plan.value`. This mirrors `applyPlans` and cannot throw.
4. `markPass2(node.id)`; for each created source/duplex anchor, walk
   `anchor.link.anchorsOf('target')` and `markPass2(consumer.owner.id)`
   (scope-filtered). Return the deduped `dirtied` set.

### 3.4 Journal, replay, undo

- Journal result: `{status:'applied', dirtied, layers:[op.layerId],
  created:[{role, reference}]}`.
- Replay: re-running the op is a no-op because the layer exists (§3.1.3). No
  duplicate anchors, no duplicate derived keys.
- Undo: `node.removeLayer(op.layerId)` (removes the generating anchors and
  recompiles without the synthesized derived), then `markPass2(node.id)` and
  the consumer walk. Exact inverse for the op's own layer. Removing the
  **creator's** `layer-apply` layer is a different act: a promoted child keeps
  its binding (documented).
- Re-do: re-applies the same layerId.

### 3.5 Persistence and reverse

- A runtime binding on an origin-owned/unpromoted node is **runtime-only**:
  `serializeSlice` excludes the node, and `nodeToLegacy` reverse-excludes it.
- A promoted node (the `layer-apply` teardown's survivor branch) becomes
  authored content and reverses its `component` binding; the synthesized
  `derived` is stripped by the existing N1 key+shape rule
  (`translate.ts` N1 key+shape strip). This spec adds no new reverse rule.

## 4. Downstream obligations (not implemented here)

1. Emit `{reference, target?, value?}` — never `{target:'zone-format'}`.
2. Pin a resolvable topology: provider on the consumer's ancestor chain, a
   descendant, or the same node (duplex); assert after the pipeline's `move`s.
   A sibling/cross-pane provider cannot resolve (`resolve.ts:205-248`,
   `:279-302`).
3. Stop stripping `component` in `flatNodes`; map it into the op.
4. Own `SsrHost.mirrorForest` parity (root-only twin; separate test).

## 5. Acceptance rows (red-first; `tests/unit/component-bind.test.ts`)

Every row asserts **observable behaviour**, never internal state.

| ID | Drive | Assertion |
|---|---|---|
| `RP6-R1` | Mint a node, then bind `{reference:'theme', value:'dark', target:'props.mode'}`; compile | The compiled `props.mode` is `'dark'`; the provider anchor holds `'dark'`; the synthesized `derived.props.mode = {$:'bindings.theme'}` exists before the bake; `applied` and `dirtied` includes the node. |
| `RP6-R2` | Bind a consumer target `{reference:'theme', target:'props.mode'}`; provide the value on an ancestor; compile | The consumer's compiled `props.mode` is the provider value. Reverse round-trip emits the binding and strips the synthesized derived. |
| `RP6-R3` | Bind `{reference:'theme', value:{...}, target:'css.classes'}`; compile | The compiled `css.classes` appends the resolved value; reverse emits `target:'css.classes'`. |
| `RP6-R4` | A pre-existing consumer of `theme`; bind a new provider on a minted node | The consumer id is in `dirtied`; its next flush sees the value (mint-side walk). |
| `RP6-R5` | Bind, then `undo()` the journal entry | The anchor and synthesized derived are gone; `node.derived` has no synthesized key; state equals pre-op. |
| `RP6-R6` | Replay the journal after a bind | No duplicate anchors (especially targets), no duplicate derived keys; the layer no-op gate returns `applied`; state unchanged. |
| `RP6-R7` | `{target:'zone-format'}` (no reference) | `rejected` with `component-binding-invalid`; zero anchors; no layer. |
| `RP6-R8` | A seam target (`type`/`content`/`children`) | `rejected` with `component-target-unsupported`; no seam layer, no inert anchor. |
| `RP6-R9` | A handler target (`handlers.click` / `afterAssembly`) | `rejected` with `component-target-unsupported`; no handler def registered. |
| `RP6-R10` | A def-shaped value on an **unprepared** reference | `rejected` with `component-def-unprepared`; no prototype minted; `defPrototypesFor` unchanged. |
| `RP6-R11` | A def-shaped value on an **authored-prepared** reference | Accepted without minting; the reference is bound and resolves. |
| `RP6-R12` | Two bindings sharing a reference, or sharing a target | `rejected` with `component-duplicate-reference` / `component-duplicate-target`; graph unchanged. |
| `RP6-R13` | Bind on a destroyed node / unknown id | `no-usable-state` / `unknown-node`; no throw escapes `apply`; no mutation. |
| `RP6-R14` | `component: []` / `null` | `applied`; no layer, no anchors, no warning. |
| `RP6-R15` | Node without `hubFor` and a supervisor without a hub | `rejected` with `link-config`; no private Link. |
| `RP6-R16` | Two isolated graph scopes, one hub; bind in A, inspect B | A's binding is invisible/foreign to B; B's compile/census unchanged; no cross-graph id in A's `dirtied`. |
| `RP6-R17` | `component-bind` then `layer-apply` teardown of the creator | A surviving minted child keeps its binding (promotion); a doomed child's anchors are **not** removed by the creator's teardown (recorded residual; assert the leak, do not assert a clean sweep). |

## 6. Owner defaults recorded by this spec

The gate left ten questions. The owner's go-ahead ("implement reshaped v1")
resolves them to the review's recommended defaults: **Q1** implement;
**Q2** extract `bindings.ts`; **Q3** shape validation only, topology pinned by
the downstream; **Q4** prepared-def allowed, unprepared rejected; **Q5**
non-seam v1; **Q6** exact inverse; **Q7** separate bind op (not atomic with the
mint); **Q8** runtime-only until promotion; **Q9** `X.Y.X`; **Q10** downstream
owns `mirrorForest` parity. Any change to these is a new decision row.

# Preempt — Current Rendering Process Notes

Analysis of the existing front-end in `Projects/Preempt` (`src/` for client code, `server/src/` for SSR), traced from browser load to final painted DOM. Intended as the baseline reference for the Preempt-Providence rewrite.

All paths below reference the **Preempt** repo unless noted.

---

## 1. End-to-end flow (bird's eye)

```
Browser request /content/:id
  -> Traefik -> Express SSR (server/src/routes/ssr.ts)
  -> Content.getWithTemplate() fetches template + payload from Postgres, populates
     components/handlers from DB (server/src/utils/templateUtils|contentUtils)
  -> sends dist/index.html with:
       * <script id="preempt-initial-data">  (template, content, clientConfig JSON)
       * optional SSR-generated HTML (only if server config runInstantiation=true)
  -> browser loads /src/main.ts (Vite module)
       * reads preempt-initial-data OR fetches /api/content/:id
       * new Template(data.template)
       * Supervisor.process(pipelineConfig, template, data.content)
  -> Supervisor runs the 0–10 worker pipeline until queues drain
  -> ClientElementCreationWorker creates/patches HTMLElements
  -> ClientTreeAssemblyWorker mounts+orders them into #app
  -> Supervisor.monitor() -> "monitoring" stage (reactive event loop)
```

---

## 2. Bootstrap — from browser load

### 2.1 `index.html`
- Empty `<div id="app"></div>` mount and `<script type="module" src="/src/main.ts">`.
- Markers injected by SSR (see 2.3): `<!-- HEADERS_INJECT -->`.

### 2.2 SSR (server) — `server/src/routes/ssr.ts`
- Auth via `authenticateToken` (Keycloak JWT), device/theme tags resolved.
- `Content.getWithTemplate()` (`server/src/models/content.ts`) loads the content row, resolves template (tag-aware: device/theme/editor), then:
  - `populateTemplate()` / `populateContent()` inject DB-stored **handler bodies** and **component values** into the JSON payloads as `{ reference, value }` entries (RBAC-level checks may replace bodies with stubs).
- `renderAndSendHtml()`:
  - Serves `dist/index.html`;
  - injects `<script id="preempt-initial-data" type="application/json">` containing `{ template, content, clientConfig }` (this is the client's primary data source — good hydration seam);
  - if DB `server_config` has `runInstantiation=true`, runs the **same Supervisor pipeline** server-side and puts the resulting HTML string inside `<div id="app">` before sending (SSR path);
  - `clientConfig` flips the flags back on for the client (e.g. `runAssembly: !server.runAssembly`) so the client re-runs what SSR skipped.

### 2.3 Client entry — `src/main.ts`
1. `clientAPI.getInitialData()` (`ClientAPI.getInitialData`) parses `#preempt-initial-data`.
   - **If present**: merges `data.clientConfig` into default `PipelineConfig`.
   - **If absent** (dev / static serving): shows a placeholder and fetches `/api/content/1` (+`?tags=dark-mode` if OS prefers dark), expecting `{ template, content }`.
2. Copies globals: `window.Preempt.templateData/contentData/pipelineConfig`, `window.Preempt.Supervisor/WebSocketClient/clientAPI/Template`.
3. `new Template(data.template)` then `await Supervisor.process(config, template, data.content)`.

> Legacy note: `main.ts` passes the raw `template` payload straight to `Template`, while `ssr.ts` wraps it with `{ root: ... }` when absent. Library templates are stored already wrapped in `root`; older `src/mockData.json` uses a bare-node shape. The rewrite must normalize one template envelope.

## 3. Data model

### 3.1 Raw JSON types — `src/types/NodeSchema.ts`
- `NodeData`: fundamental node schema — `type`, `placement`, `component`, `content`, `children`, `props`, `handlers`, `css` (`id/classes/style/cssDef`), `versions`.
- `TemplateData` = `{ root: NodeData, children?, component? }`.
- `ContentPayload` = `{ metadata?, userData?, component?, content: NodeData[] }`.
- `ComponentBinding` = `{ reference, target?, value? }` — the reusable-bindings vocabulary.
- `PlacementConfig` = `{ placementName?, targetPlacement?, activePlacement? }`.
- `HandlerDef` = `{ name, event?|phase?, body }`.

### 3.2 OOP classes (per-node value objects)
- **Node** — virtual DOM node (see §5).
- **Props / Css / StyleNode / Handler / Placement / Component** — small domain objects attached to a Node, each with `clone()/delete()/merge()`.
- **Payload / Template** — containers for ContentPayload and TemplateData; both construct child Nodes.
- **NodeLayer / CompiledState** — layer stack + cached compile result (see §5.2).

### 3.3 Stage vocabulary — `src/types/Pipeline.ts`
`PipelineConfig` gates the whole pipeline: `runInstantiation, runAssembly, runPreprocessing, runValidation, runRendering, runPostprocessing, runMonitoring` (+ `isValidationRun`).

`PipelineStage` strings are the canonical identifiers (see `PhaseRegistry`).

## 4. Orchestrator — `src/core/Supervisor.ts`

### 4.1 Construction (per-process singleton)
- Chooses Client vs SSR rendering pair based on `typeof window === 'undefined' || process.env.IS_SSR_TEST`:
  - SSR → `SSRElementCreationWorker` + `SSRTreeAssemblyWorker`;
  - Client → `ClientElementCreationWorker` + `ClientTreeAssemblyWorker`.
- Holds all workers; sets mount ID, looks up `#app` DOM; attaches it to the root Node.

### 4.2 `Supervisor.process(config, template, content, serverApi?)`
- Creates/updates singleton, `contentData = Set<Payload>` (from `ContentPayload[]`), copies `userData` from first payload.
- Sets `root.css.id = root.props.id = mountElementId` and `rootNode.element = #app`.
- Runs `runPipeline()`; if config says monitoring → `monitor()`, else `close()`.

### 4.3 `runPipeline()` — priority queue drain
- Runs "instantiation" once (nominal — the real Node construction happens in `new Template()`/`new Payload()`, see §6), then fires `afterInstantiate` handlers.
- Loops: scans phases 0→10, picks the **lowest** phase with queued events, locks all lower phases (`Supervisor.lockPhase`), processes its whole queue, restarts scan. Repeats until no worker `hasEvents()`.
- Phase locking (static `activeLockedPhases`) — special rules lock validation/rendering during their own passes, plus "backward chaining" where locking slot assembly (5) also locks componentRouting (3) + componentAssembly (4).

### 4.4 `emitToPhase(caller,node,phase)` / `emitToPhaseName`
- Routes node into a worker's queue; `schedulePipeline()` batches via microtask. If Supervisor doesn't exist yet, emissions buffer in `pendingEmits` and flush after construction (`flushPendingEmits`).
- Nodes are individually queued (decentralized, "atomic message passing") — no monolithic top-down tree walk.

### 4.5 Lifecycle telemetry
- `PipelineObserver`s get `onStageStart/onStageComplete/onError` events.
- `executeHandlers(phase, context)` fires node lifecycle handlers (`before/after*` hooks) on root + content nodes.

## 5. Node internals — `src/core/Node.ts`

### 5.1 Construction / hydration
- Raw `NodeData` → a `Node` with `_data` (immutable) + `_baseCanon`; auto-generates `props.id`/`css.id` (`preempt-node-<hash>`) unless explicit IDs given.
- **Strong hydration seam**: on the client, constructor looks up the DOM element by `css.id` (`document.getElementById`) and reuses it (`node.element`). This is what makes SSR→client hydration cheap — see §9.
- Nodes created with `isInTree=true` and `phase<=validation` emit themselves to Validation early (auto-emit).
- `children`, `handlers`, `component`, `placement` are recursively constructed on birth (when `phase` is 0/99/EMIT_NONE).

### 5.2 Layer stack & lazy compilation
- Every mutation (base schema, placement, components, handlers, `receiveNextState`) becomes a `NodeLayer(targetProp, sourceName, mode('replace'|'append'|'replaceAll'), value, phase)`.
- `addLayer/removeLayer/removeLayersForSource` maintain a per-property map; `compile()` merges layers into a `CompiledState` (used by all getters: `node.type/props/css/content/children/handlers/placement/component`). Cache is invalidated by `invalidateCompileCache()`.
- This is the "idempotent layering" mechanism; the rewrite should generalize it beyond props/css (goal #2).

### 5.3 `receiveNextState(partial)` — atomic updates (the reactivity path)
- Validates against phase/property locks (`Supervisor.isPropertyLocked`), rejects `placement` mutation through this route.
- Merges `props`/`css` via `Props.merge`/`Css.merge`; binds `component`/`handlers` via merge; otherwise sets `data[key]`, computes min target phase via `propertyToPhaseMap`, emits to the computed phase AND always re-emits to validation.
- Locks: props/css are locked after validation; type locked after element creation; used by ClientAPI/WebSockets/handlers.

### 5.4 Cloning / deletion
- `clone()` deep-clones layers + children (cycle-safe), maintaining tree membership rules; used by placements, component injection, snapshots, `Template.clone`.
- `delete()` unregisters placements, deletes children / style / components / handlers, removes DOM.

## 6. Pipeline workers (Phases 0–10)

Phase numbers are resolved via `PhaseRegistry` (`src/core/PhaseRegistry.ts`) — **the registry map is canon**. The JSDoc in the worker files and older docs (e.g. `docs/skills/overview.md`) are stale and should be fixed to match, not the other way around:

| Phase | Stage name (`PipelineStage`) | Worker file |
| ---- | ---- | ---- |
| 0 | `instantiation` | `InstantiationWorker` |
| 1 | `targetPlacementResolution` (alias `placement`) | `TargetPlacementResolverWorker` |
| 2 | `placementAssembly` | `PlacementAssemblyWorker` |
| 3 | `componentRouting` | `ComponentRoutingWorker` |
| 4 | `componentAssembly` | `ComponentAssemblyWorker` |
| 5 | `slotAssembly` | `SlotAssemblyWorker` |
| 6 | `preprocessing` | `PreprocessingWorker` |
| 7 | `validation` | `ValidationWorker` |
| 8 | `elementCreation` | `ClientElementCreationWorker` / `SSRElementCreationWorker` |
| 9 | `treeAssembly` | `ClientTreeAssemblyWorker` / `SSRTreeAssemblyWorker` |
| 10 | `postprocessing` | `PostprocessingWorker` |

Notes:
- **Numeric phase invocation is an anti-pattern.** Phase **names** are the public/API surface (`PipelineStage`, `emitToPhaseName`, `PhaseRegistry.getPhaseNumber`). Numeric IDs are retained only as an internal data implementation to simplify lock-order comparisons (e.g. `componentAssembly (4) < validation (7)`) — callers must never hardcode numbers.
- **Stale docs**: most worker JSDoc / top-level docs describe a phase numbering that does not match `PhaseRegistry`; the registry is canon and those comments should be corrected in the rewrite.
- Workers use `hasEvents()` + `processQueue()`; the queue is a `Set<Node>`. BaseWorker catches per-node errors so a bad handler doesn't kill the pipeline.

### 6.1 Phase 0 — Instantiation (rebuild manager)
The original "construct nodes from JSON" purpose is **obsolete**: constructor event emission (`new Node` → auto-emit) already handles first-pass construction. Phase 0's current intended role is a **rebuild manager** — re-instantiating/regenerating existing nodes when structure changes (e.g. `InstantiationWorker.regenerateNode()` = export JSON → `new Node` → delete old; `Component.delete()` → `receiveNextState({}, 0)`), updating `lastCompletedPhase`. On first load the work happens eagerly in `new Template()`/`new Payload()` which is why it looks vestigial.

### 6.2 Phases 1–2 — Placement (layout composition)
- `Placement` (src/core/Placement.ts) is the dual registry:
  - `Placement.placementMap` — drop-zone providers (`placementName`) → Placements
  - `sourcePlacements` — content requests (`targetPlacement`) → Placements
- `append()` fires: `placementName` → emit host to phase 2; `targetPlacement` → emit host to phase 1.
- Phase 1 (`TargetPlacementResolverWorker`): match content `targetPlacement` against registered drop-zones → set `activePlacement`.
- Phase 2 (`PlacementAssemblyWorker`): for each host placement with a name, look up source placements that matched, then `placement.placeInto(sourceNode)` — **clones** the source content node into the host container, records the clone in `placement._referencingNodes`, stored as a `children` layer under `placement:<slot>`.
- Deletion: `placement.delete()` unregisters from maps and deletes all placed clones.

### 6.3 Phases 3–5 — Components (binding resolution)
- `Component` (src/core/Component.ts) = `{ reference, value, target? }`; instantiation caches prototype nodes in `Component.nodeCache` (singleton host → ref → prototypeNodes).
- `Handler` (src/core/Handler.ts) wraps `{name, event|phase, body}` and compiles `new Function` on body setter.
- Phase 3 (`ComponentRoutingWorker`): reads per-node `WorkerMessage` instructions; routes `createdNew`→ phase 4 if targeting `type`, else phase 5; cascades `updatedSource` to children.
- Phase 4 (`ComponentAssemblyWorker`): resolves `type` components via `resolveValue()+buildLayerMap(phase, 'type')` (structural sub-tree injection); applies layers to host via `addLayer(map)`; emits `updatedSource` events to referencing nodes; guarded against ancestor loops by `Component.isAppliedInAncestors`.
- Phase 5 (`SlotAssemblyWorker`): applies every non-type binding → `buildLayerMap` for `content`/`children`/`handlers`/`props.*`/`css.*`; `afterAssembly` handler fixture.
- **`value` semantics**: if `Component.value` is set, it IS its own source provider; else it searches `sourceComponents` up through the tree to find a definition (`resolveBinding`).

### 6.6 Phase 6 — Preprocessing
Runs lifecycle hooks: `beforePreprocess`/`afterPreprocess` on matching nodes.

### 6.7 Phase 7 — Validation (compiled state + schema)
- `node.compile()` → `CompiledState`; `ValidationWorker.validateNode`:
  - requires `node.type`; checks `Node.REQUIRED_PROPS_MAP` per-tag map (e.g. `<img>` must have `src`/`alt`);
  - validates each `StyleNode` (selector + styles).
- On success: `lastCompletedPhase = 7` and **auto-emits to phase 8** — all in-tree nodes must flow through validation before rendering (nothing bypasses it).
- `isInTree` is recomputed from the parent here.

### 6.8 Phase 8 – Element creation (CLIENT vs SSR)
- **Client `ClientElementCreationWorker`**: creates/reuses the native `HTMLElement` (matches tag name for reuse), applies props via `setAttribute`, css id/classes/style, binds event handlers via `addEventListener` (for `on*`/raw event names), hides empty placement containers (`display:none`), sets text content, and special-cases input value/`Node.globalMetadata`. After the queue drains, `renderStyles()` injects `StyleNode.cssDefs` into `<style id="preempt-dynamic-styles">`.
- **SSR `SSRElementCreationWorker`**: produces an HTML fragment descriptor `{ openTag, closeTag, contentText, isVoid }` from props/css/handlers (event handlers inlined as `on…="…"`), stored on `(node as any).ssrElement`.

### 6.9 Phase 9 – Tree assembly (CLIENT vs SSR)
- **Client `ClientTreeAssemblyWorker`**: `assembleTree(node)` appends/reorders its children into its own `el`, removes stale DOM children, then mounts the node into the parent's element at the correct index (or into `#app` when it's the tree root).
- **SSR `SSRTreeAssemblyWorker`**: final `renderToString(root)` recursion concatenates fragments plus a prefixed `<style>preempt-dynamic-styles</style>`; writes the result into `supervisor.ssrResult`.
- Fires `afterRender` handlers.

### 6.10 Phase 10 – Postprocessing
Runs `before/afterPostprocess` handlers; ends the pipeline when monitoring is off.

## 7. Client reactivity (after first paint)

- `Supervisor.monitor()` → state `'monitoring'`, fires `beforeMonitor`.
- `ClientAPI` (`src/core/ClientAPI.ts`) — exposed to handlers as `context.clientAPI`:
  - **`modifyNode(partial, targetNode)`** → `targetNode.receiveNextState()` → queue → relevant worker → re-render just that subtree (atomic reactivity; no full rerun).
  - **`fetchContent({url,batchLabel,query,placements})`** → fetch → normalize → `Supervisor.injectContent()`.
  - **`addContentNodes(nodes, batchId)`** → payload wrapper → inject.
  - **`fetchHandlers(...)`** → fetches handler bodies from `/api/handlers`, binds to node, re-runs pipeline.
  - **`getHandler(key, node)`** — upward tree search or compiled-handler cache; **`compileHandler(name, body)`** runtime compilation.

- `Supervisor.injectContent(payload)` merges payloads (dedup via `batchLabel`) into `contentData`, then `schedulePipeline()` microtask re-run; existing node placements/replacements are preserved.
- `Supervisor.rerun(config)` — full re-instantiation of the pipeline (Reset flags, `StyleNode.clear()`, `Placement.restoreAll()`, then re-pipeline). Kept as fallback; anti-pattern for standard updates per docs.
- `WebSocketClient` (`src/core/WebSocketClient.ts`) — subscribes topics, auto-reconnect; wire for real-time DB events (not wired up in the demo client folder by the basic app at this point).

## 8. Observations & rewrite-relevant gaps

### 8.1 Specific legacy code instances (anti-patterns to eliminate)

1. **Invoking phases by number** — unsupported and should not remain possible. Only phase *names* (`PipelineStage`) may be used by callers (`emitToPhaseName`, `PhaseRegistry.getPhaseNumber`). Numeric IDs survive only as internal data for lock-order comparisons (e.g. `componentAssembly (4) < validation (7)`). Numeric-phase call sites to audit: `Supervisor.emitToPhase(caller, node, phaseId)` and any literal numeric IDs baked into workers/builders (e.g. `receiveNextState({}, 0)`).

2. **Direct assignment of values onto a Node** — should not be possible, yet JS permits it. Instances to harden:
   - `Object.assign(refNode, nextStatePayload)` in `ComponentAssemblyWorker.processNode` (source-component cascade);
   - `(this as any)[key] = nextState[key]` / `node.data[key] = ...` in `Node.receiveNextState` (immutable `data` getter can be bypassed);
   - `(node as any).ssrElement = ...` in `SSRElementCreationWorker`;
   - `rootNode.css = ...` / `rootNode.props = ...` in `Supervisor.process`.
   All mutations must route through `addLayer()`/`merge()`/`setter` APIs, never raw field writes.

3. **`receiveNextState` inside the pipeline** — primary use case is triggering updates **from handlers and the Client API** (post-pipeline reactivity), not pipeline internals. Instances that currently call it from pipeline/worker contexts: `Component.delete()` → `receiveNextState({}, 0)`, `Placement.delete()` → `receiveNextState({}, 1)`, plus the `Object.assign` cascade above. The rebuild-manager phase (Phase 0) should own these instead.

### 8.2 Confirmed observations (correct as written)

- **Phase model drift** (line 127 fix): the `PhaseRegistry` map is canon; stale docstrings in worker files and `docs/skills/overview.md` must be corrected to match, not the code altered to match them.
- **Template envelope shapes diverge**: library templates use `{root}`, `mockData.json` uses a bare Node shape; unify the Template data contract (this matches the legacy note in §2.3, line 54).
- **Cross-cutting global registries**: `Node.REQUIRED_PROPS_MAP` and `ValidationWorker.validateNode` hardcode per-tag required props; validators are scattered across `Node`, `StyleNode`, and `Component`. Data-driven validation could be abstracted (goal #2).
- **`activeLockedPhases` is global/cross-node state**; a reset or a heavy rerun can interact in surprising ways. Consider per-node or per-cycle locking.
- **SSR vs client parity is config-dependent**: SSR only renders when the DB `server_config.runInstantiation` is set; the client always self-paints from `preempt-initial-data`. For the fresh-env rewrite (goal #1), drop legacy server-only fragments and standardize on one client pipeline with a single renderer interface.

### 8.3 Intentional behaviors (do NOT remove)

- **Phase 0's original purpose is obsolete** (constructor emission replaces it); its *current intended role* is the **rebuild manager** for regenerating/restructuring nodes — preserve this role, don't delete the phase.
- **`receiveNextState` and component layers hard-block `placement` target-zone mutation** as an **anti-looping feature** — placement changes must go through a forward tree rebuild. Keep this safeguard.

### 8.4 Specific implementation pain points (candidates for the architecture rewrite)

1. **Parent-setter auto-update fights layer batching.** `Node.parent` *setter* (`src/core/Node.ts`) performs `newParent.addLayer(new NodeLayer('children', childKey, 'append', [this]))` as a hidden side effect. So a **structural operation** (clone, placement, deep merge) that reparents nodes injects independent `children` layers into the parent's layer stack *outside the batch/operation context*, interleaving with the operation's own layering. This breaks batching assumptions (batches that expect to own their parent-link updates) and makes rolls/merges order-sensitive. Fix direction: parentage via a structured operation/transaction that also updates the parent's children layer in the same batch, never as a setter side effect.

2. **Parentage falsy-signal ambiguity.** Three distinct states share two falsy values:
   - **Component prototype nodes**: `new Node(item, undefined, EMIT_NONE, false)` — `parent === undefined`, not in tree;
   - **Unplaced prototype content nodes**: `new Node(item, undefined, 0)` — `parent === undefined`, not in tree;
   - **Root node**: `new Node(rootData, null, 0, true)` — `parent === null`, **in tree**.
   The code toggles between `if (node.parent)` truthiness, `parent === undefined`, `parent === null`, and `isInTree()` logic (Node.ts constructor + tree-membership detection, Validation "pre-launch"/"launch" checks, Placement processing). Since both falsy values carry distinct meaning (`undefined` = detached/prototype, `null` = in-tree root), truthiness checks produce ambiguous signals and `undefined` is overloaded between "component prototype" and "unplaced content". Fix: a single explicit `nodeState` discriminator (e.g. `'component-prototype' | 'unplaced' | 'in-tree'`) instead of testing `parent` truthiness or comparing to `undefined`.

3. **Clone functions invoked with inconsistent control-argument arities.** Clone signatures have drifted across types and callers:
   - `Node.clone(ignorePropsWildcard, shallowCopyProps, newParent, phase, isComponent, actor)` — full signature;
   - `Component.clone(ignoreProps, newParent, phase, actor)`, `Handler.clone(newParent, phase, actor)`, `Props.clone(ignoreProps, newParent, actor)`, `Css.clone(ignoreProps, node, actor)`, `Payload.clone(ignoreProps, actor)`;
   - `CloneUtils.cloneDomainObject` dispatches by `constructor.name`/arity and calls through with *its own* positional assumptions (e.g. `handler.clone(newParent || undefined, phase)` drops `actor`; `node.clone(ignoreProps, [], newParent, phase, false, actor)` hard-codes the `false`).
   
   Callers and the dispatcher must agree on each type's signature; today outer code frequently omits optional args (e.g. `Component.cloneNode` → `node.clone([], ['element','_referencingNodes'], referencingNode, targetPhase)`), so the same semantic argument lands in different positions depending on call site, and sparse-arg clones produce subtly wrong structures. Fix: a single per-type clone signature (`clone(actor, options)`), with `CloneUtils` built on named options instead of positional arity.

## 9. File reference index (Preempt repo)

| Concern | File |
| --- | --- |
| Browser entry | `src/index.html`, `src/main.ts` |
| SSR server route | `server/src/routes/ssr.ts` |
| Supervisor | `src/core/Supervisor.ts` |
| Workers | `src/core/workers/*.ts` |
| Phase map | `src/core/PhaseRegistry.ts` |
| Node | `src/core/Node.ts`, `NodeLayer.ts`, `CompiledState.ts` |
| Domain objects | `Props.ts`, `Css.ts`, `StyleNode.ts`, `Placement.ts`, `Component.ts`, `Handler.ts`, `Payload.ts`, `Template.ts` |
| Client API | `src/core/ClientAPI.ts` |
| WS | `src/core/WebSocketClient.ts` |
| Types | `src/types/NodeSchema.ts`, `src/types/Pipeline.ts` |
| DB population | `server/src/models/content.ts`, `utils/contentUtils.ts`, `utils/templateUtils.ts` |
| Architecture docs | `docs/rendering_architecture_spec.md`, `docs/skills/overview.md` |
| Test suites | `tests/*` and `server/tests/*` (Vitest) |

## 10. Rewrite architecture proposal (extensibility-first)

North star: **adding a new node type, prop, or phase should be a one-commit change, and adding a new story in the engine must not force edits outside its own module.** The pillars below are each aimed to delete a class of cross-cutting edits from §8/§8.4.

**Reading order** — Pillar G (§10.8) is the bottom substrate: the graph/`Link`/`Anchor` model supersedes the local `parent` field, so read it first; A–F are phrased against it.

### 10.1 Pillar A — Node lifecycle state (derived from the graph, not a stored field)

§8.4 #2's falsy `parent` probes die **twice**: not only is `parent` unambiguous, it is no longer a stored field at all. `NodeState` becomes a *derived* fact of the anchor graph (§10.8), refreshed per `compile(slice)` — never written by hand, never set by ops:

```ts
type NodeState = 'prototype' | 'unplaced' | 'in-tree' | 'destroyed'
```

- `prototype` — the node's `'parent'` anchor terminates (directly or through its chain) at a `'component'` anchor → canonical template spec;
- `unplaced` — no `'parent'`-role anchor chain at all → instantiated but not yet placed;
- `in-tree` — `'parent'`-anchor chain terminates at a `'rootNode'` anchor attached **directly to the supervisor** (root node) → no `parent === null` corner case exists;
- `destroyed` — all its links dissolved (`link.destroy()` / dissolve op); a teardown tombstone.

State **transitions are side effects of graph ops** (§10.2, §10.8), not direct field writes: the "transition map" *is* the set of legal `Link`/`Anchor` mutations, enforced through `LinkConfig`. Validity, placement-eligibility, and "launchable" checks read the single derived state — no value ever requires comparing `parent` truthiness in user code.

### 10.2 Pillar B — Structural operations as graph transactions (replaces setter side effects)

Kill the `parent`-setter's hidden `addLayer('children', …, 'append')` (§8.4 #1) at the root: there is no `parent` setter because there is no `parent` field. All reparenting/placement recursion flows through one graph-op type, executed over `Link`+`Anchor` with `LinkConfig` enforcement (§10.8):

```ts
type StructuralOp =
  | { kind: 'attach'; node; to: Node; zone?: string; priority?: number }    // make/reuse 'parent-child' Link, add child anchor
  | { kind: 'detach'; node; from?: Link }                                    // removeAnchor; a LinkConfigError may escalate to destroy()
  | { kind: 'move'; node; to: { parent: Node; priority?: number } }          // reanchor: same Link or new 'parent-child' Link
  | { kind: 'clone-instance'; source: Prototype; slot: PlacePointer; priority?: number }  // clone subtree + its link family
  | { kind: 'destroy'; node }                                                // dissolve the node's links (§10.8.1 erase semantics)

type MutationOp = StructuralOp | { kind: 'state-slice'; node; mutation: LayerMutationList; actor }
// 'state-slice' (S2.1): the successor to receiveNextState — runs synchronously
// (compileLocal) + queued pass-2, and joins the same replayable journal.
```

- Each op is an ordered list of anchor/link mutations executed against the graph — attaching a child means creating/reusing the parent's side anchor (the family `'parent'` anchor) and adding the child's `'child'` anchor with its `priority` on that same `'parent-child'` `Link` (S-R3.13). Batch bookkeeping = the op list; rejected writes surface as actionable `LinkConfigError`s (§10.8.1), never partial state.
- `Node.parent` is only a **getter** (S-R2.1): reads the ≤1 `'child'` anchor → its `Link` → the Link's `'parent'` anchor → that anchor's node. `children` likewise compiles from the node's own `'parent'` anchor's family Link child priorities, never read from a stored array.
- Ops stay named and replayable (event-sourcing style) → undo/redo for free.

Extensibility win: `Placement`, clone-into-zone, and component instantiation all decompose into `attach`+`clone-instance` on `'parent-child'` Links, and adding a new structure op is a new `kind` + one executor writing anchors.

### 10.3 Pillar C — Uniform worker contract + registry-owned phases

Replace ad-hoc worker/docstring drift (§2.2, §8.2) with a single interface:

```ts
interface PhaseWorker {
  order: number
  emission(node: Node, ctx: PipelineContext): Promise<EmissionResult> | EmissionResult
  afterEach(node: Node, prev: Node, ctx): void
}
```

- `PhaseRegistry` becomes the sole artifact defining order, `name→worker` binding, locking order, and (auto-generated) docs.
- Numerical phase IDs are derived from `order` at runtime, never hard-coded in callers; `emitToPhaseName` is the only entry point.
- Restrict mini commentary ("preprocessing/validation/…") to the registry entry; docstrings in workers no longer need to mirror the map.
- Workers consume **graph-resolved** nodes: each phase run is bounded by the `compile(slice)` entry point that produced it — root-out deep on bootstrap, node-local on event emission (§10.6, §10.8 compile). A worker never re-derives tree membership or order from `parent`; it reads the compiled slice passed in `ctx`.
- **Locking — decided (Option B, per-slice re-entrant, unlock-at-final-resolution)**: roughly the reverse of today's global `activeLockedPhases`. A lock is acquired per slice-root; a nested emission on the already-active chain is **deferred to the microtask queue**; a **recursion-depth cap** (visit set + max depth) is the loop-safety trip that §7's e2e loop probes exercise. **Unlock (S2.3)** is allowed only once the slice has fully resolved — every render emitted (or dropped); nothing mid-processing.

Extensibility win: adding a phase = registering one object. The "map vs docstring" drift class (§8.2) is gone at the root cause.

### 10.4 Pillar D — Options-object clone (kills positional arity)

Replace the disjoint clone signatures (§8.4 #3) with one call shape across all builders — and **copy-by-default**:

```ts
node.clone(actor)                          // copies base state + layers + anchors by default
node.clone(actor, { ignore: ['x'] })       // options are for deviations, not the norm
```

- **Default clone = base + layers + anchor profile (S1.4)**; no options required for the normal path.
- `CloneUtils` keeps a `Map<ConstructorName | RefKind, CloneFn>` (explicit registry, no `constructor.name`/arity probing). `Link`/`Anchor` get their own registered fns, so a deep clone recreates the whole family.
- Cloning derives a fresh `'parent-child'` priority anchor, component `referenceName` role links (source/target/duplex), etc. — **options auto-derive where possible**.
- **`_referencingNodes` removed (S2.2)** — references are anchors; nothing persists the legacy injection registry in clone or elsewhere.

### 10.5 Pillar E — Data-driven validation (replaces hard-coded validator chains)

`Node.REQUIRED_PROPS_MAP` + per-tag `validateNode` chains become *schema data*, resolved by tag at runtime:

```ts
const QRCODE_SCHEMA = {
  required: ['content', 'handlers'],
  validate: { content: v => typeof v === 'string', … },
}
```

- Validators are registered by `Tag` (or `Prop`) in one file; `Node`/`StyleNode`/`Component` no longer hold bespoke validation branches.
- **Structural invariants are *not* validation-Pillar E's job anymore**: parent-child counts, unique `priority`, and role whitelists live under `LinkConfig` enforcement (§10.8.1) at the mutation boundary; Pillar E validates node *content/props/values* against tag schemas. The two never step on each other — E cannot break a link invariant, `LinkConfig` cannot reject a value.
- Adding a new tag type = one schema row (+ optional validator fn). No edits in `Node.ts`, `ValidationWorker`, or the domain classes.

### 10.6 Pillar F — One renderer, declarative render ops

Bridge over the SSR/client divergence (§8.2) with a single `RenderAdapter` interface:

```ts
interface RenderAdapter<P, E> {
  createEl(type: string, wire: NodeRef): P
  setProp(wire, name, val): void
  appendChild(owner, child): void
  hydrate(rootWire, vdom): void
}
```

- Pipeline emits **declarative render ops** (tree diff), and adapters map them to DOM / snapshot / canvas.
- SSR/client use the same pipeline; the only config difference is *which* adapter and whether persistence runs — dropping server-only fragments permanently.
- **Ops are emitted at two scopes**: a **root-out deep compile** (bootstrap/reconcile full tree) and **node-local compiles** for the event-emission path. A handler-caused re-render should re-resolve only the affected node/subtree and emit only the diffed minimal-element ops — no full graph walk per update.
- **State round-trips to the existing JSON schemas (decided)**: compiled node state — including its anchor/link form — serializes back to the current `NodeSchema` shape (`preempt-initial-data`, mock data, SSR brush). The pipeline output is a first-class JSON document, never an in-object proxy; anchors serialize as typed refs (`role` + `target` id/name + `options`), so SSR/full-snapshot and client hydrate consume the same format.

### 10.7 Extensibility "headline" test

A self-serving metric demonstrating success: after the rewrite, each task should be one commit of one file without touching shared modules:

| You want to… | Currently touches | After rewrite |
| --- | --- | --- |
| Add a new phase | PhaseRegistry + a worker + any numeric callers + docstrings | One `PhaseWorker` entry |
| Insert a new worker **in the middle** of a phase set | PhaseRegistry + renumber all downstream workers + numeric callers + docstrings | register the worker in the map between `PreprocessingWorker` and `ValidationWorker` — nobody downstream renumbers |
| Add a new required-prop rule | `REQUIRED_PROPS_MAP` + validators in `Node`/`StyleNode`/`Component` | one schema file |
| Add a new domain object w/ clone | `CloneUtils` arity dispatch + every object's signature | register `clone` in one map |
| Enable a new tree op / reparent | `parent` setter + batch/nodes | one graph-op `kind` + its `LinkConfig` (no local-parent writes anywhere) |
| Rename/document phases | edit docs + code | registry generates docs |

### 10.8 Pillar G — Graph-derived parentage (Link + Anchor, replaces local `parent`)

Strongest form of Pillar B: **store no structural relationship on the node at all**. Parentage is inferred from the graph the node participates in, rather than re-written into every node's local fields.

- `Link` = the edge class (pairs with `Node` and its helper classes), owning a relationship. A `Link` is a **collection of anchors** (not necessarily binary) with **query helpers** and a **`config`** it enforces. Two canonical shapes:
  - `'parent-child'` — **exactly one `parent` anchor + one-to-many `child` anchors** with unique `priority`/`order`;
  - `'component'` / `'placement'` — **source/target tracking maps** (see §10.8.2).
  ```ts
  interface LinkConfig {
    name: 'parent-child' | 'component' | 'placement' | …  // prototype/assembly compose from these
    parent: { count: 1 }            // parent-child only
    children: { min: 1; max: Infinity; orderKey: 'unique' }
    roles: Array<'parent' | 'child' | 'source' | 'target' | 'duplex' | 'container' | 'content' | 'component'> // roles this link admits (S-R3.9; P3 §1.1: 'placement' renamed 'container', consumer role 'content' added)
  }
  interface Link {
    id: string
    config: LinkConfig
    anchors: Anchor[]
    anchorsOf(role: Role, target?: AnchorTarget): Anchor[] // find by type / target / options
    parents(): Anchor[]; children(): Anchor[]; sources(): Anchor[]; targets(): Anchor[]
    addAnchor(a: Anchor): void   /* rejects with LinkConfigError if it violates config */
    removeAnchor(a: Anchor): void
    setOrder(a: Anchor, priority: number): void     // rejects on duplicate/range-out
    destroy(): void              /* dispose the link; see retry/erase semantics §10.8.1 */
  }
  class LinkConfigError extends Error {
    code: 'unique-order' | 'count-exceeded' | 'count-underflow' | 'role-mismatch' | …
    linkId: string; config: LinkConfig {Serializer}
    detail: {
      intendedAnchor?: { role; target; options }
      conflicting: Array<Anchor>   // e.g. the anchor(s) already holding the requested order
      currentCell: Array<Anchor>   // full current state for caller inspection
    }
  }
  ```
- `Anchor` = the helper value on a node describing "this node at one end of a `Link`". Anchors **live on-node** as `node.anchors: Anchor[]`, but the **canon is the layer stack** (which may carry `AnchorLayer`s): `compileLocal` reconciles the node's behavior *including its anchors* against the current layer stack, and those reconciled anchors are what any walk reads. No independent write path besides the layers (S-R3.8 confirmed). Each `Anchor` back-references its `Link`. **Role holders (S-R2.1):** `anchorsOf('parent')` returns the anchor that defines *this node AS A PARENT* — a parent holds the single `'parent'` anchor on its family `Link`; each child holds its single `'child'` anchor on that same `Link`. The `node.parent` getter reads the ≤1 `'child'` anchor → its `link` → the link's `parent` anchor → its node. A tree anchor sits on its family `'parent-child'` `Link` (the edge lives on the `Link`, reached via `anchor.link`); its `target` is the resolved owner from the union below — never the `Link` itself (C2):
  ```ts
  type AnchorTarget = Node | 'rootNode' | 'component' | 'contentNodes' | string /* referenceName token (§10.8.2) */
  type Role = 'parent' | 'child' | 'source' | 'target' | 'duplex' | 'container' | 'content' | 'component'   // P3 §1.1 role rename
  interface AnchorOptions { /* child anchors carry priority/order */ priority?: number; order?: number }
  interface Anchor { role: Role; target: AnchorTarget; options: AnchorOptions; link: Link }
  ```
  **Anchors added by compilation (S-R2.9, S-R3.12 confirmed):** an `AnchorLayer` (a `NodeLayer` carrying anchors) lets a resolving component (e.g. a `'type'` component) add anchors/component-maps to the node. The rule generalizes to **any effect that adds anchors — including a new layer**: added anchors are populated by a **new post-processing step** (the dirty-queued post-op sweep, §10.8.4), never inside the compile pass that created them. The layer is **traceable back to the generating anchor** and removed with it (idempotent).
  **Writes that violate `config` throw the specific `LinkConfigError`** — carrying the failing `code`, the offending `intendedAnchor`, and the `conflicting`/`currentCell` anchors — so callers can react (see §10.8.1).
- A node is a child of `P` iff the graph resolves to: an anchor directly attached to `P` with role `'parent'`, anchoring a `Link` whose `children` includes an anchor with role `'child'` held by that node. The family edge as a single object is established/disestablished atomically (including adding/removing one child anchor) — never two independent field writes on both nodes (this is exactly the §8.4 #1 double-consistency bug, now structurally impossible).
- Ordering of a parent's children is carried by each **child anchor's `priority`/`order` key in `options`** — `config.children.order='unique'` enforces uniqueness; compile sorts by that key across one or more `Link`s to synthesize the `children` layer; never a stored array.
- The three special parentage cases from §8.4 #2 stop smuggling through falsy values:
  - a **prototype's** parent-**link** (its ≤1 `'child'` anchor → its `Link` → the `'parent'` anchor) has the family `'parent'` anchor target `'component'` (attached to the component prototype) → `prototype`;
  - the **root's** parent-**link** has its `'parent'` anchor target `'rootNode'` (**not** a node) → unambiguous `root`;
  - everything with **no `'child'` anchor, or whose parent-link chain terminates at no permanent owner** (the root's chain is fine because it legitimately ends at `'rootNode'` — C1) and not inside a prototype → `unplaced`. No `parent === null` vs `parent === undefined` ambiguity anywhere.
- Components and placements resolve in the same manner — resolution = presence/absence of their anchors/links (`container`/`content` anchors reflect the zone registry and its routing requests, P3 §1.1; `component` anchor reflects the aggregation target), as a plain graph query (§10.8.2).
- `Supervisor.compile()` becomes strictly a graph resolution: walk from the supervisor's root anchor outward through links; local state (`in-tree`/`unplaced`/`prototype`, parenting, order) is *derived*, immutable-within-compile, and impossible to desynchronize.
- **Root-out deep compile is one option, not the only one.** A **node-local compile** stays in the model for the event-emission system's cheap minimal-element updates: resolve only the affected node/subtree's slice of the graph (its anchors, links, and the ancestors needed for source/duplex borrow) and emit diffed render ops just for that slice (§10.6) — no full supervisor walk per update. The graph model keeps both viable: the same `compile(slice)` primitive, parameterized by an entry point (root anchor vs. a node's anchors).

### 10.8.1 Rejection → retry / erase semantics

Rejections are **structured and actionable**, never silent:

- **`LinkConfigError` carries verbose data**: `code`, `linkId`, serialized `config`, plus `detail.intendedAnchor`, `detail.conflicting` (the anchors blocking the operation), and `detail.currentCell` (full current anchor set of the link). The caller can read the conflicting order/state and retry without guessing.
- **Retry (e.g. insert child)**: `addAnchor`/`setOrder` throws `code: 'unique-order'` with `conflicting` — caller reads the existing `priority`/`order`, picks a fresh one (e.g. max+1), and retries. Loop-safe and graceful; the failed write left the link untouched.
- **Erase (e.g. remove parent)**: `removeAnchor(parentAnchor)` would drop the parent count to zero → throws `code: 'count-underflow'`. The caller can then call **`link.destroy()`** — a *deliberate* wipe that disposes the whole link and **orphans its child anchors** (their nodes drop to `state: 'unplaced'`). This is the intended "remove parent → destroy link → children orphaned" flow, done in one clean step rather than a sequence of partially-rejected writes.
- **No partial application**: every rejecting method leaves the link in its pre-call state (enforcement is atomic with validation).
- **Orphans are transient; cascade-destroy is async (S-R2.3).** A node that lost its parent-link (its `'child'` anchor dissolved) is left **`unplaced`** — transient, still a valid attach target. Cascade destruction is scheduled **asynchronously** (the post-op microtask sweep) and fires only for nodes that still resolve to **no permanent owner** at sweep time — root node, component prototype, or the `contentNodes` array (S-R2.2). Re-`attach`ing synchronously resolves the tree before the sweep runs and blocks destruction.

### 10.8.2 Component & placement source/target maps

`Link` tracks **component** (and placement) resolution maps via directional anchor roles:

- Roles `'source'`, `'target'`, `'duplex'` joined to anchor targets by `referenceName`: **all components with the same `referenceName` share one `Link`**, each anchoring as either `source`, `target`, or `duplex`.
  - `source` — a component *provides* its resolved value/content;
  - `target` — a component *consumes* a value with that `referenceName` (waits until a source is present);
  - `duplex` — **one anchor carrying BOTH a target and a value** (self-providing consumer; mirrors legacy `Component.isAppliedInAncestors`).
- **Compile-time resolve = populate the node's OWN targets first (S-R2.6).** Compiling a node means: "populate our declared target anchors, using source component providers, using the **value of the first source** we can find." The search base is the node itself — **if the node already carries a source/value anchor for that `referenceName`, it resolves at itself (depth 0), before any walk.** Only unresolved targets then walk **toward the root**, taking the **first** `source`/`duplex` match — nearest shadows far; a root-level component is only used if nothing closer exists. A `target` with no match on the way up → unresolved-reference compile state with a clear code.
- **Placement ≠ component (S-R2.8).** Two distinct behaviors: component resolution = the `source`/`target`/`duplex` maps above; **placement** = a two-sided role pair on the **shared per-name placement Link** — the ZONE REGISTRY (P3 §1.1/§2.1): `'container'`-role anchors (producers; legacy `placementName`, the `'placement'` role renamed) OFFER a zone, `'content'`-role anchors (consumers; minted from legacy `targetPlacement: string[]`, preference-ordered) REQUEST routing into every zone of the matched name. Resolution shares the borrow algorithm but NOT the component role semantics. **REVISED (P3 — supersedes S3.6):** legacy `Placement*` IS carried over — the consumer feed (`targetPlacement`) is implemented; static multiplicity is path-multiplicative (one path-state per zone of the chosen name, P3 §1.2/§2).
- Same invariants apply through `LinkConfig` (`roles` whitelist, `count`); the unresolved-target state above is part of that `config`, not a validation-layer catch.
- **Multiple nodes may share a `referenceName`/`placementName` — the compiler forks.** Every candidate resolution is a separate **compiled state, identified by its path back to the root node**. If a fork-arm's path **does not terminate at the root**, the arm returns **no actionable compiled state** and is dropped, never rendered: **loop-terminated arms log a `circular-source` warning (S-R2.5)**, prototype-terminated arms fail compile silently. Actionable forks render; ambiguous-but-terminating cases therefore surface as *multiple valid states* rather than an arbitrary pick (§10.8.4). **P3 §2 (implemented):** for PLACEMENT the fork is static — the path-enumeration compile mode (`compilePath`) walks both edge kinds toward root (placement edges + family edges, per-walk visit set P3 §1.4) and produces one state per (node, path-to-root) — the fork-stress tree's 4095 states from 23 nodes, `forkKey = pathKey` on every state, no `#<i>` arms (P3 §2.2/§10.ab; the runtime page's after-compile expansion stays the documented alternative — P3 §9-Q4).

### 10.8.3 Anchor/edge storage summary

| Concept | Living location | Owned by |
| --- | --- | --- |
| `Anchor` | `node.anchors: Anchor[]` (decided) | the node, back-ref to `Link` |
| `Link.anchors` | the link's anchor set | `Link` |
| parent–child | 1 link = 1 parent anchor + ≥1 child | `LinkConfig 'parent-child'` |
| component refs | 1 link per `referenceName` | `LinkConfig 'component'`, roles source/target/duplex |
| placement | the per-name placement Link — the ZONE REGISTRY: `'container'` producers + `'content'` consumers on the shared per-name Link (P3 §1.1/§2.1; was "resolution link at the zone") | `LinkConfig 'placement'`, roles container/content |

### 10.8.4 Two-phase compile: local state first, remote walks second

`compile()` splits into two strictly-ordered passes so a batch of local mutations lands **before** any walk reads them (no half-remote views):

```ts
compile(slice) {
  // PASS 1 — locally-dependent values, no traversal
  slice.forEach(node => compileLocal(node))   // props/css/content/type from layers +
                                               // node.anchors[] (the anchor array is this
                                               // node's OWN local data, maintained here)
  // PASS 2 — remote-dependent values via walks
  slice.forEach(node => compileRemote(node))  // parent (≤1 'child' anchor → its Link →
                                               // the 'parent' anchor → its node), children
                                               // order (parent's family Link child-anchor
                                               // priorities), component bindings (referenceName
                                               // source/duplex borrow up the chain)
}
```

- **Pass 1 `compileLocal`** reconciles the node against its **own layer stack** (the canon, S-R3.8): prop/css/content/type derived from `NodeLayer`s, and the **anchor array** — anchors are materialized from the layers (which may include `AnchorLayer`s), each anchor carrying role/target/options/link. All inputs are local, so `compileLocal` needs no walk; cost scales with the node's own layers + anchor count.
- **Pass 2 `compileRemote`** performs the walks for values that *depend on other nodes' state*: `parent` (via the parent-role anchor's Link), `children` (aggregate the parent Link's child anchors, ordered by `priority`), and component/placement bindings (walk toward root, borrow encountered `source`/`duplex` `referenceName` values — §10.8.2). It only runs after pass 1 so the anchor arrays it reads are current.
- **Why separate**: a node-local update (`state-slice` from a handler or `ClientAPI.apply`, the `receiveNextState` successor) runs pass 1 on just that node + a *bounded* pass 2 (its ancestor chain for parent/bindings), producing the cheap minimal-element render (§10.6, §10.8 compile bullet). A root-out deep compile runs pass 1 on the whole slice, then pass 2 as one coherent walk. Interleaving would force every node-local update to re-derive remote values on stale anchors.
- **Dirty propagation — post-op, microtask-backed (decided)**: pass 1 runs synchronously inside the structural op; the dependents whose *remote* values changed (A's children, C's parent/bindings) are marked dirty and their **pass 2 is scheduled on the existing render microtask queue**. Synchronous propagation is out — we coalesce: everyone dirtied by a batch request compiles remote in the same sweep, right before the render emit. One microtask per tick; no whole-tree recompile, no mid-op walk.
- **Forked compiled states (§10.8.2)**: pass 2 may branch into multiple compiled states when several sources/placements share a name — each fork is **keyed by its path back to the root node** (`root / a / b …`). Arm disposition: an arm that terminates at a permanent owner other than the root (component prototype, `contentNodes`) or is prototype-tailed **fails silently and contributes no actionable state** (S-R2.5); only a **looped** arm logs a `circular-source` warning. A coerced pick is never synthesized. **P3 §2 (implemented):** for PLACEMENT the fork is STATIC — the `compilePath` path-enumeration mode walks both edge kinds toward root (per-walk visit set, P3 §1.4) and mints one state per (node, path-to-root) with `forkKey = pathKey` on every path-state, children attached at mint time (P3 §2.3); the two per-node focused / root-out scopes stay for the non-placement world (P3 §2.1 — a third mode, not a replacement).

Trade-offs to lock down before adoption:
1. **O(1) `parent` access** — **decided**: anchors materialize on the node (`node.anchors: Anchor[]`, one local write per node only when *its own* reconciled anchors change); add a per-parent link index only if hot-path reads need it.
2. **Single-parent invariant — decided**: a tree-participating node carries **≤1 `'child'`-role anchor** (its own in-tree edge, one per node, user-confirmed) and **exactly one `'parent'`-role anchor only when it has ≥1 child** (the family side of its own `'parent-child'` link, S-R2.1); `'component'`/`'placement'` anchors are additional peripheral edges (mirrors today's `_referencingNodes`, `Component.isAppliedInAncestors`).
3. **Migration**: snapshots/mock data and the `parent` getter stay (derived from anchors) while ops migrate to graph ops; the setter is removed so nothing can write contradictory state.
4. `Link` + `Anchor` should participate in the clone/options machinery (§10.4) and schema validation (§10.5) so the graph objects aren't second-class citizens.

| Layer | Renders as `Link/Anchor` | Maps to |
| --- | --- | --- |
| Supervisor | root `'parent'` anchor → `'rootNode'` system target | `rootNode` |
| Component | prototype `parent` anchor → `'component'` | component resolution |
| Node | child/parent link | `children[]` (compiled), `parent` getter |

## 10.9 Reviewer resolutions ledger (Step-3 pass 1)

Per-finding decisions from the reviewer audit; IDs match the emitted list. All
fold INTO the pillars above on the next consistency pass.

| ID | Decision (user-confirmed) |
| --- | --- |
| S1.1 | **Anchor-derived tree is canon.** A compile attempt on a node that is **not in-tree returns no usable compiled state** (not a partial state). `NodeState` = derived, compile-gated; a parentless/node whose chain doesn't reach a permanent owner is not "usable" even if tagged `unplaced`. |
| S1.2 | **Cascade destruction.** A node whose links dissolve **cascade-destroys** every descendant that cannot resolve a path to a permanent owner (the root node, a component prototype, or the `contentNodes` array — S-R2.2). `destroyed` is the terminal outcome of that cascade, not a stored tombstone. |
| S1.3 | **Anchors are on-node, layer-derived (S-R3.8 confirmed).** `node.anchors: Anchor[]` is a reconciled materialization on the node; the **canon is the layer stack** (which may carry `AnchorLayer`s), and `compileLocal` reconciles the node's behavior *including its anchors* against the current layer stack — no independent write path. Anchors are *graph structure*, not an independent state writer; the node's *values* come from its layers. |
| S1.4 | **Clone defaults: copy base, layers, anchors.** `node.clone(actor)` copies base state + layers + anchor profile by default; **options are not needed** for the normal path (auto-derived). |
| S2.1 | **Decided (a)**: `receiveNextState` is absorbed as a **`state-slice` MutationOp** — synchronous compileLocal + deferred pass-2, journaled with the structural ops for replay/undo; handlers/ClientAPI call **`ClientAPI.apply(nodeRef, mutation)`** (the public surface, which journals through `supervisor.apply`, S-R3.11). In-tree gating (S1.1) applies: not-in-tree → no usable state. |
| S2.2 | **`_referencingNodes` removed** — anchors replace it entirely; nothing in Pillar D or §10.8 keeps a shallow-copy naming of the legacy registry. |
| S2.3 | **Unlock only after final resolution.** A consumed slice stays locked through render/processing; `unlock` is only allowed once the slice has fully resolved (all forks emitted/dropped). |
| S3.1 | **Unique per-node IDs** are generated at creation; fork states de-duplicate and serialise via them (no phantom coalescing), plus path-key traces. |
| S3.2 | **priority re-sort = append max+1.** No reindexing by default; collisions throw `unique-order`; explicit `setOrder` retries at max+1. |
| S3.3 | **Link destroys itself and cascades to anchors**; parent/child participants call link destruction. Nodes **cascade-delete** when they can't resolve a path to a permanent owner — the root node, a component prototype, or the `contentNodes` array (S-R2.2; "persistence" removed, S-R3.7). Covers both parent-first and child-first underflow cases. |
| S3.4 | **Compile-time tree traversal loop detection** doubles as op-time guard: `attach`/`move` run the same detector off the destination's parent-chain; a detected cycle rolls the op back (test-and-rollback). |
| S3.5 | **Prototype and loop both fail compile** — both are non-actionable, same outcome; no per-cause warning channel required. **SUPERSEDED by S-R2.5** (S-R3.6): prototype-terminated arms fail silently; loop-terminated arms log `circular-source` — a per-cause channel was added. |
| S3.6 | **Placement is attachment/compile only — no legacy `Placement`.** Legacy placement (parse/config) is not carried over; placement is expressed as `'parent-child'`/`'placement'`-role anchors via attach + compile. `Placement`/`PlacementConfig`/`placement` schema legacy footnotes are removed references for the rewrite. **REVISED (P3 §1.1 — superseded):** the legacy consumer feed IS carried over — `targetPlacement: string[]` mints ordered `'content'` anchors on the shared per-name placement Link (the `'placement'` producer role renamed `'container'`), and the path-enumeration compile resolves them statically (placement-path-spec §1.1/§1.2/§2.1). |
| S4.1 | **Depth-0 self-resolution, not a failure.** A node with a `duplex` anchor (both `target` and `value` for the same `referenceName`) resolves **at itself — the search base at its own node — before any upward walk (S-R2.6).** Two same-`referenceName` components splitting target/value resolve by closest-first; same-node pairs resolve at depth 0. |
| S4.2 | **Client re-resolves.** After hydrate the client **re-resolves** from the serialized anchors (re-runs same pipeline) rather than materializing shipped forks blindly. SSR and client run the same resolve-on-anchors pipeline; SSR emits HTML, client re-resolves. |
| S4.3 | **PARKED** — whether the legacy `run*` config gates survive/re-exported is deferred; Pillar F currently says "adapter + persistence flags" only. |

### §10.9 addendum — reviewer round-2 resolutions (S-R2.x)

| ID | Decision (user-confirmed) |
| --- | --- |
| S-R2.1 | **Role-holder convention**: `anchorsOf('parent')` returns "this node **as a parent**" — the single `'parent'` anchor on its family `Link`. `node.parent` getter = ≤1 `'child'` anchor → its `Link` → the Link's `parent` anchor → its node. |
| S-R2.2 | **Permanent owners**: surviving nodes = the root node, a component prototype, or the **`contentNodes`** content array (stores template/content-payload unplaced nodes) — `'contentNodes'` added to `AnchorTarget`. |
| S-R2.3 | **`unplaced` is transient; cascade-destroy is async** (outstanding post-op microtask sweep). Synchronous `attach` before the sweep resolves the tree and prevents destruction. |
| S-R2.5 | **Loop-terminated fork-arms warn** (`circular-source`); prototype-terminated arms fail compile silently. |
| S-R2.6 | **Duplex = one anchor carrying BOTH target and value.** Resolve = populate the node's OWN targets; if the node already has a source for the `referenceName` it resolves at depth 0 (itself) before any upward walk. |
| S-R2.8 | **Placement ≠ component** (distinct behaviors): component = `source`/`target`/`duplex` maps; placement = two-sided roles (`'container'` producer / `'content'` consumer) on the shared per-name placement Link — the ZONE REGISTRY — resolved by the path-enumeration compile (P3 §1.1/§2.1; REVISED from the earlier `'placement'`-role-anchor-on-the-zone's-family-Link-via-attach + compile wording), sharing the borrow algorithm, not the role semantics. |
| S-R2.9 | **Anchor layers**: an `AnchorLayer` (`NodeLayer` carrying anchors) lets a resolving component (e.g. `'type'`) inject additional anchors/component-maps so a second compile pass populates them — **idempotent** (traceable back to the generating anchor, removed with it). |

### §10.9 addendum — reviewer round-3 resolutions (S-R3.x)

Round-3 found drift from earlier decisions rather than new design gaps. All rows folded into the pillars above on this pass; the three flags originally marked *(interpretive)* (S-R3.8/10/12) are now **user-confirmed** at the next gate.

| ID | Resolution (applied) |
| --- | --- |
| S-R3.1 | §10.2 `node.parent` getter now reads the ≤1 `'child'` anchor → its `Link` → the `'parent'` anchor → its node (S-R2.1). |
| S-R3.2 | `compileRemote` parent derivation starts at the `'child'` anchor, not `anchorsOf('parent')`. |
| S-R3.3 | Fork-arm disposition consolidated (§10.8.4): prototype/`contentNodes`-terminated arms **fail silently**; only looped arms log `circular-source`. |
| S-R3.4 | Single-parent invariant corrected: ≤1 `'child'` anchor per node; exactly one `'parent'` anchor **only when the node has ≥1 child**. |
| S-R3.5 | Special-parentage bullets (§10.8, §10.8.1) reworded to "parent-link / `'child'` anchor" terminology so a leaf node isn't misclassified `unplaced`. |
| S-R3.6 | S3.5 formally **superseded** by S-R2.5. |
| S-R3.7 | Permanent owners collapse to **root node / component prototype / `contentNodes` array**; "persistence" dropped, singular "contentNode" fixed. |
| S-R3.8 | **Confirmed (user): canon is the layer stack.** Anchors live on the node, but the source of truth is the **layer stack** (which can include `AnchorLayer`s). `compileLocal` **reconciles the node's behavior — including its anchors — against the current layer stack**; the on-node `Anchor[]` is reconciled materialization, not an independent write path. |
| S-R3.9 | `LinkConfig.roles` union widened to include `'placement'` / `'component'`; **P3 §1.1 (implemented):** the union now carries `'container'` / `'content'` / `'component'` — the legacy `'placement'` member is renamed `'container'` and the consumer role `'content'` added (`DEFAULT_PLACEMENT.roles = ['container', 'content']`, link.ts:23-26). |
| S-R3.10 | **Confirmed (user): correct.** Non-root owner-terminated arms drop silently (`contentNodes` → not-in-tree per S1.1, no actionable state); fork path-keys are only material for actionable, root-terminated forks. |
| S-R3.11 | Canonical entry is `ClientAPI.apply(nodeRef, mutation)`, journaling through `supervisor.apply`. |
| S-R3.12 | **Confirmed (user): correct, and broadened.** Injected/materialized anchors are populated by a **new dirty sweep** — and this holds for **any effect that adds anchors, including a new layer**, not just `AnchorLayer`s. |
| S-R3.13 | `attach` also creates/reuses the addend's family `'parent'` anchor when it has no children yet (satisfies `count: 1`). |

### §10.9 addendum — cross-spec review resolutions (S-R4.x)

Round-4 reviewer compared the 7 parallel-written `docs/specs/*.md` against canon. 5 must-fix + 7 clarify; the mechanical alignments (X.1, X.2, X.3, X.6, X.7, X.9, X.10, X.11, X.12) were folded into the specs directly. The three design calls below are **user-decided**.

| ID | Decision (user-confirmed) |
| --- | --- |
| S-R4.1 | **Placement-target-blocked surface**: synchronous `apply` rejection (`'placement-target-blocked'`) is the canonical **actionable** path — caller reads the conflict and retries (matches §10.8.1 retry/erase). If the op is accepted but a **later compile pass** fails, the emission **also drops** as a default result. Both surfaces exist; the rejection is the actionable one. |
| S-R4.2 | **Single-parent violation**: attaching a node that already holds a `'child'` anchor **fails explicitly and verbosely** — a dedicated error (e.g. `'single-parent'`) at op validation, cross-link; NOT silently treated as `move`, NOT a per-link `count-exceeded`. Caller must `move`/`detach` first. |
| S-R4.3 | **Unresolved-reference disposition**: if the compile still produces a **viable state**, **log a warning and render the node's own state anyway** — the node is not dropped and not hidden; the unresolved binding is simply absent and flagged. |

(DOC-DEBT, tracked in `docs/pending.md` — "Pillar A–G doc-debt fold"): fold Pillar A–G (§10.1–§10.8) back into `docs/skills/overview.md` and `docs/rendering_architecture_spec.md` once the design congeals. **Gate:** the fold is NOT priority — §10 here is the live canon and every `docs/specs/*.md` derivative cites §10 directly (not the two target files); the fold only matters if a reader needs a single consolidated architecture doc. Whichever pass does it must sweep the §10 citations across `docs/specs/*.md` + `docs/skills/designing-pages.md` + `docs/framework-feature-summary.md` + the migration guide so nothing still points at a moved section. Repeat of the same marker at §10.9-end (line ~1300) is the same item.

### §10.9 addendum — adapter-layer review resolutions (S-R5.x)

Round-5 reviewer audited the concrete render-adapter spec (`docs/specs/adapters.md`,
created as the Step-4 gate for `src/core/adapters.ts` / `render-helpers.ts`). 18 findings;
all 18 resolutions below are **user-confirmed**. Folds into Pillar F on the next
consistency pass.

| ID | Decision (user-confirmed) |
| --- | --- |
| S-R5.1 | **Cross-batch set contract**: `set` ops target wires created in this **or a prior** batch; the adapter's persistent `wires`/`fragments` map is the resolution contract (node-local in-place updates never re-create, §10.10.4). |
| S-R5.2 | **forkKey on render ops**: `RenderOp` create/set/remove and `MinimalElement` gain optional `forkKey`; adapters key entries by `wireKey(wire, forkKey)` composite so actionable fork arms stay mounted and addressable (both arms render; no clobber; e2e two-creates assertion kept). `applyOps` forwards the op's forkKey via a structural cast (abstract `RenderAdapter` methods stay forkKey-less; concrete signatures are the authorized superset). |
| S-R5.3 | **Functional hydrate seam**: `css.id` reuse is functional — hydrate validates ids against `mount.querySelector`, marks them reused, and the matched element is targeted (never re-created); legacy §6.8 tag-match reuse is PARKED. |
| S-R5.4 | **`treeSig` sorted keys**: canonical PAR-5 signature stringifies with sorted object keys (stable under set-op arrival order) and includes `forkKey`. |
| S-R5.5 | **`styles` op supersedes demo skip**: `applyOps` invokes `adapter.styles?.(cssDefs)` when exposed; the demo's skip is superseded. |
| S-R5.6 | **cssDef channel**: cssDefs flow through the `styles` op ONLY; `minimalFromState` excludes `css.cssDef` (never a `css:cssDef` set-prop) — no double emission into the single `<style id="preempt-dynamic-styles">` element. |
| S-R5.7 | **undefined-valued set drops**: DOM `removeAttribute`/reset per key; SSR omits the attribute (and removes it from the ordered attr map); `text` undefined → empty. Identical across adapters (parity); `on:<event>` listener-removal is a documented DOM/SSR divergence — **CLOSED 2026-08-20** (the retained-handler-map un-park: the DOM adapter now `removeEventListener`s the exact retained fn, converging with the SSR attr-drop; see docs/specs/retained-handler-map-review.md, decisions.md RETAINED-HANDLER-MAP). |
| S-R5.8 | **`FragmentDescriptor` private side-state**: ordered attr map + childrenHtml are private (`SSRFragmentState`); public shape stays `{ openTag, closeTag, contentText, isVoid }`. |
| S-R5.9 | **Root-first emit (R-ORD-8)**: within one emit batch the actionable `next` array is root-first (every node's `create` precedes its descendants'), so the SSR root = first-created wire; root-removed → `toString()` = styles prefix only. |
| S-R5.10 | **applyOps cross-batch probe**: `'wires' in adapter` runtime probe over the `wireKey`-keyed map; adapters without a map skip (same as unknown-wire). |
| S-R5.11 | **TYP-F1 not a vitest unit**: the lib gate is a one-time build/CI check (compile `adapters.ts` under both libs); `CSSStyleSheet` not required. |
| S-R5.12 | **Repo-global `lib: ["ES2022","DOM"]` accepted**; tsconfig change lands with the `adapters.ts` commit. |
| S-R5.13 | **Test env**: replicate + extend the demo-smoke `El` shim (document.head + manual listener dispatch); DOM-F2 (no-document throw) split into a stubbed-global `describe`; devDependency only with Architect gate. |
| S-R5.14 | **NVA-3 scoped to missing wires**; the documented constructor throw (DOM-F2) is not forbidden. |

## 10.10 Feature-completeness decisions (S5 phase) — DECIDED

Feature-gap work closing the original-project parity holes found in the
sanity checks: legacy data schemas, event handlers, phase handlers. Each
carries a `DECIDED:` record; reviewers verify against these + the specs.

### 10.10.1 Legacy schema translation layer (DECIDED)

- **DECIDED:** the rebuild keeps its own anchors-first serialized node shape
  (`id` + `anchors[]` typed refs; children derived, never stored). Original
  `/Preempt` NodeSchema JSON is therefore translated AT THE BOUNDARY, not
  parsed directly: `src/core/translate.ts` maps
  `TemplateData/ContentPayload/NodeData/ComponentBinding/PlacementConfig/
  HandlerDef/run* gates` onto live nodes (component binding → `target`
  anchor, placement config → `'container'`/`'content'` anchors on the shared
  per-name placement Link — P3 §1.1, REVISED from the earlier "placement
  config → `placement` anchor", children arrays → parent-
  child anchors in array order, handlers carried on the node, `run*` gates →
  `{adapter,persistence}`).
- **DECIDED:** the root node stores its OWN default children
  (`template.root.children`, attached in-tree via parent-child anchors).
  `template.children` and content-payload items are the content nodes —
  **contentNodes-owned**: each content root receives the `contentNodes`
  permanent-owner parent anchor at translate (placement-path-spec §10.ad/
  F-13), so content roots are family-'in-tree' (node.ts:213) yet the token
  terminates the compile walk (never actionable until a real parent edge
  supersedes the token on attach — the F-13 re-verification of the
  legacy-bootstrap "attach makes content render" e2e). `nodeToLegacy` STRIPS
  the minted token anchor on reverse (round-trips stay clean). Payload
  `metadata`/`userData` surface on the translated result (first payload
  wins), not on nodes. (REVISES the earlier "UNPLACED content nodes with NO
  parent anchor" wording — superseded by the P3 minting.)
- **DECIDED (P3 placement feed — placement-path-spec §1.1/§1.2/§2.5/§6.2):**
  `targetPlacement` is `string[]` and mints ONE ORDERED `content` anchor per
  requested name on the shared per-name placement Link (preference order
  preserved through serialization — content anchors are excluded from the
  serialize target sort); `activePlacement` is DERIVED (`string` type, never
  minted — the reverse emits the derived read); `#`-containing names warn
  `placement-name-invalid` + skip; duplicated names in the list warn
  `placement-duplicate-reference` (keep-first — K8-class guard); a bare
  string (old mis-typed shape) coerces to `[string]` with
  `placement-string-coerced`; the interim `component-target-placement`
  ignore-warn (NP13/AP5) is REMOVED.
- **DECIDED (Unit 5 — resolve-side first-match, §1.2/§2.5/Q8):** the
  preference-ordered first-match prunes the COMPILED node's own `content`
  anchors only — `compilePath` keeps exactly the walks whose first hop is
  the chosen name (the most preferred name with a root-viable container);
  later names are never consulted (silent — no drops, no warnings), names
  with no viable container are skipped, a whole-array miss forks nothing.
  Intermediate walk hops keep walking ALL their edges (family + every
  content anchor) — the R2.2 sibling-shared census (4095 = Σ 2^k) is a
  fan-out over the chosen name's zones, so the fork-stress fixture must be
  the R2.2 topology (both level-(k−1) prototypes own ONE name; consumers
  target it) — the earlier per-slot zone-name fixture undercounts to 2049
  and was corrected in path-enum.test.ts. `activePlacement` = the chosen
  name (the state's own first placement hop's zone) is SET on every
  placement-routed path-state (never authored); the derived `placement`
  root's per-path read of it (derived.ts §2.3) is a later unit. Per-path
  component resolution is Q8 path-only: own → path ancestors (nearest-wins,
  ≤1 hit per name per path, never the family chain beyond the path);
  unresolved names record `unresolved-reference` per state. The silent-abort
  RELEVANCE PREDICATE is `placementChangeIrrelevant(node, chosenName,
  changedLinkName)` in resolve.ts: irrelevant (⇒ abort: no states, no
  events) exactly when the changed link is NOT the chosen name and ranks
  BELOW it in the ordered request list; Unit 6 wires the trigger identity
  (`{ kind: 'placement', linkName, direction }`) through supervisor.apply
  into this predicate before `node.compilePath`.
- **DECIDED:** the translated tree is a normal graph — it compiles, forks,
  and serializes through the existing pipeline; no legacy code path survives
  past translation (PAR-4).

### 10.10.2 Event handlers (DECIDED)

- **DECIDED:** `HandlerDef` gains `event?` and `phase?`; a node's compiled
  `handlers` are dispatched by `dispatchEvent(node, ctx, event, ...args)`
  (event OR name match) and `dispatchPhase(node, ctx, phase)`.
- **DECIDED:** the handler context (`makeHandlerContext(supervisor,
  clientAPI)`) exposes exactly the managed channel `ctx.clientAPI` (apply/
  getState), the supervisor, and tree search: `getNode`, `allNodes`,
  `ancestorsOf`, `descendantsOf`.
- **DECIDED (variant A — handler visibility of the node):** `dispatchPhase`/
  `dispatchEvent` enrich the context per dispatch with `node` (the node
  being dispatched) and `states` (its last-known resolved states — THIS
  pass's states at after-compile) via a fresh scoped copy; the shared base
  context is never mutated. An after-compile body can therefore identify
  and act on ITS OWN node through the managed channel (`ctx.node` +
  `ctx.clientAPI.apply`). The fork-stress `stress-expand` body became fully
  self-contained: no (layer, slot) closure, no page-side pending queue —
  each clone expands itself once, marker-guarded, O(1) per firing (the
  27.9s scan regression it replaced remains the cautionary tale). Pinned by
  tests/unit/handlers.test.ts + tests/unit/phases.test.ts.
- **DECIDED:** handler bodies that throw are CONTAINED — the error is
  returned in the result list, never propagated into compile/render (same
  containment policy as PhaseWorker per-node errors).
- **DECIDED:** a component may provide a phase/event handler as its source
  value; the consumer wires the component-provided handler onto its own
  handler list (component defs carry behavior), and the after-compile phase
  dispatches it once the consumer compiles — e.g. a user-info panel whose
  provider resolves a handler that populates its descendants (welcome text /
  login button) from session state.
- **DECIDED (legacy LOADABLE handlers):** a legacy `handler.body` shipped as
  a STRING (function source — the backend loads handler definitions from the
  DB as text) is instantiated into a live function at the translate boundary
  (`new Function(\`return (${src})\`)`, throws when the source does not
  evaluate to a function). `reverseTranslate` ships live bodies back as
  their source string (`fn.toString()`; native/bound code omitted) so the
  envelope round-trips. **Security: `new Function` executes arbitrary code —
  the backend/DB layer that stores loadable handlers must gate writes to
  admin/trusted-developer only; the renderer performs no authorization of
  its own.** Pinned by tests/unit/translate.test.ts (string → function
  instantiation, non-function source rejection, reverse source round-trip).

### 10.10.3 Phase-based handlers (DECIDED)

- **DECIDED:** three pipeline phases, minimum:
  - `before-compile` — dispatched in `Supervisor.apply` on the op node
    BEFORE the op executes (observes the pre-op state);
  - `after-compile` — dispatched in the pass-2 flush immediately after
    `compile(slice)`, BEFORE any state/diagnostic events are pushed
    ("after compile / before render");
  - `after-render` — dispatched after the tick's events have flushed
    (destroyed nodes skip).
- **DECIDED:** ordering within one apply+flush cycle is strictly
  `before-compile → after-compile → state-event(s) → after-render`;
  `Supervisor.runPhase(phase, nodeId?)` also allows manual dispatch (single
  node or all registered).
- **DECIDED:** the pass-2 (compile + `after-compile` + `after-render`) runs
  regardless of whether an EventBridge is attached — only the event
  push/flush is gated on `events`.

### 10.10.4 S1.1 carve-out — self-providing unplaced nodes (DECIDED)

- **DECIDED:** S1.1 (not-in-tree ⇒ no usable state) is carved out ONLY for
  nodes that self-provide a resolved referenceName (`source`/`duplex`
  anchor): such unplaced content nodes resolve depth-0 (S-R2.6) and yield a
  compiled state. Pure consumers (target-only) stay dropped until placed.
  **P3 §2.4 (implemented):** the `selfProviding` branch grows a
  `placementRouted` sibling — a node whose placement path enumerates to
  `'rootNode'` is viable output (its path-states are actionable); the
  ancestor-name veto (§1.3) + per-walk visit set (§1.4) guard the paths.
  (P3 note: with the contentNodes-ownership minting, TRANSLATE-produced
  content roots are family-'in-tree' and never reach this branch — the
  token terminates the compile walk as owner-terminated, placement-path-spec
  §2.4; the carve-out now covers only non-translate unplaced nodes.)
- **DECIDED:** `CompiledState.state` reflects the node's DERIVED state
  (`node.state`), never a hardcoded `'in-tree'` — a self-providing unplaced
  node compiles with `state: 'unplaced'`, keeping the label honest.
- **DECIDED:** pass-2 is BOUNDED (render.md §4): for an atomic update the
  compile slice is the changed node's walk path — itself, its ancestor
  chain, its subtree — plus every source/duplex-bearing node (the fallback
  universe for prototype/owner-terminated arms). Resolution walks are
  graph-based (own → descendants → ancestors), so unrelated nodes are
  neither recompiled nor re-flagged; `compile(slice, { focusNodeId })`
  additionally scopes console warnings to the changed node, so a dangling
  reference elsewhere in the tree is never re-logged by unrelated updates.
- **DECIDED (the per-name Link is the provider registry — no universe sweep):**
  arm-termination consults the per-name component Link DIRECTLY: anchors
  carry an `owner` backref (Node.addAnchor), so the link enumerates the
  provider NODES relevant for a target (§10.8.2's "plain graph query"), and
  each provider's chain kind is classified on demand (resolve.ts
  `chainKindOf`, mirroring chainRoot's termination rules). Shared-hub trees
  therefore never sweep providers into the pass-2 slice — `focusedSliceFor`
  is the walk path only (target-gated). The source/duplex-bearing universe
  sweep survives ONLY for hub-less trees (same-name anchors on private
  links — the fixture/fresh-hub case), still target-gated + lazily
  materialized. Measured: the earlier values/link-only d12 O(n²) (4094
  dirty nodes × 4095-node slices, ~137s browser / ~13s shim) is structurally
  gone — d12 link ~8.7s shim, all pages 0 failed. Pinned by
  tests/unit/node.test.ts C7b (prototype-terminated found through the Link
  with the provider OUTSIDE the slice) + tests/unit/phases.test.ts
  (shared-hub slice = walk path only; hub-less sweep preserved).
- **DECIDED (payload drop semantics, origin-aware):** the root node and the
  content/component arrays are the SOURCES OF TRUTH for graph access.
  Payload-owned nodes are registered (`registerContentNode` in registry.ts);
  while owned, an unplaced or placement-detached content node PERSISTS in the
  background (placement may return) — the sweep skips content nodes. Dropping
  a payload unregisters its roots, so even PLACED content is destroyed with
  it. Handler-created nodes (no payload basis) are discarded once they lose
  root visibility (detach → sweep destroy). An explicit `destroy` op
  unregisters content too, so it finalizes.
- **DECIDED (dev aid):** `src/core/debug.ts` provides a gated
  compile-pass logger (`setCompilePassLogging(true)`, off by default). Each
  `compile(slice)` pass prints one `[compile]` info line with the processed
  node ids + derived states (+ `focus=` when focused), so dirty-node
  isolation is verifiable in the browser console — the demo page enables it
  and exposes `window.setCompilePassLogging` for toggling.
- **DECIDED (incremental render):** the demo's re-render never compiles
  after bootstrap. `Supervisor.takePass2States()` hands the renderer the
  `CompiledState`s pass-2 already produced (grouped per node, fork arms
  preserved; a later dirty node's compile REPLACES the walk-path copy an
  ancestor's pass produced). With the flush awaited, every dirty node's
  compile has resolved — the renderer merges the fresh states into a
  per-node cache and diffs the element set, without a single render-side
  compile. The only full-depth compile is the bootstrap pass; every update
  is a 3–7-node focused pass, each node compiled exactly once. Direct

### 10.10.5 Single-method fork-stress-data variants + recursive def chains (DECIDED)

- **DECIDED:** the data-driven fork-stress pages gain SINGLE-METHOD d12
  variants (`fork-stress-data-{placement,values,link}-d12.html`, spec
  `docs/specs/fork-stress-data.md` §4): `forkStressLegacyData(depth, method)`
  emits the same two-prototypes-per-layer envelope with `stress:kind` =
  method for EVERY layer, and the component SOURCES the two component
  methods need AS DATA — `component: { reference: 'values-<layer>.<slot>',
  value: 'value-<SLOT>-<layer>' }` (values) or `component: { reference:
  'link-<layer>', value: <def> }` (link). The page adapts chain naming
  (`L<k>:<method>`), layer-plan, `stress:kind` checks, and banner
  (`Fork Stress (data: <method>) — depth 12`). The default (no method)
  keeps the four-mechanism cycle-label pages byte-for-byte.
- **DECIDED (legacy source attachment — translate.md §2):** a legacy
  component binding that carries a VALUE is a PROVIDER, not a parked
  binding hint: `component: { reference, value }` (no `target`) translates
  to a `source` anchor; plain `reference` stays a `target` consumer.
  **AMENDED (K1–K8 kernel, landed — supersedes the pre-kernel duplex
  reading):** `{ reference, value, target }` is NO LONGER a two-name duplex
  — `target` is the LOCAL apply path (flat `props.<key>`; synthesized
  `derived.props.<k> = { $: 'bindings.<ref>' }`, self-provider ⇒ own
  value), the anchor persists it on `options.applyPath`, `component`
  accepts a binding ARRAY (K7), and `reverseTranslate` emits `target`
  back only when the apply path exists (K5; the two-name duplex anchor
  shape is runtime-only and legacy-unexpressible). `Node.clone` carries
  provider VALUES onto the clone (same convention as `hydrateAnchor`), so
  a cloned data-declared provider resolves depth-0 at itself (S-R2.6) —
  the fork-stress-data pages rely on this: the page never attaches a
  single anchor (core-only + legacy data, as intended).
- **DECIDED (emitter recursion):** `emitElements` (render-helpers) emits a
  def-covered consumer's `defChildren` UNCONDITIONALLY — the covered-skip
  only suppresses the consumer's STANDALONE element. A def-covered consumer
  that is itself a def consumer (link-only chains — every level re-types
  the next) must still emit its own re-typed children, or the whole subtree
  below layer 2 vanishes from the element set. Pinned by
  `tests/unit/render.test.ts` (recursive link-only chain); single-level
  def coverage (no double-emit) is unchanged.
- **DECIDED:** with all sources declared on the PROTOTYPES, the root of
  every data-driven fork-stress page carries no anchors and is emitted like
  any other node — the nesting check walks from the root element and
  expects 2^depth − 1 elements for every variant (no provider-root
  carve-out needed).
- **DECIDED (incremental render, direct mutations):** Direct payload
  mutations (append/refresh/drop attach anchors outside the
  supervisor's dirty set) recompile only the changed zone's focused slice
  (`focusedSliceFor`) and prune departed states. (The feature-matrix page
  previously deviated by recompiling the whole graph per update — its TODO
  is now resolved to this contract.)
- **DECIDED (no redundant re-appends, focus guard, ORD-H6):** `diffMinimal`
  emits `append(owner, child)` only when the child's order changed versus the
  previous render (D5) or the child was created/re-created this pass. The old
  "re-append every child in order" behavior made a real DOM detach+re-insert
  every already-attached child on every keystroke — the focused markdown
  editor was physically relocated and blurred even though the element object
  survived (the headless shim's wire-identity check never saw it). Reorders
  still re-append in compiled order; unchanged orders emit no appends.
- **DECIDED (in-place render, focus retention):** updates to a rendered
  element never destroy/replace it — `diffMinimal` emits only `set` ops for
  changed props on existing wires (D4), never `create`/`remove`. The
  markdown editor → display e2e/demo pins this: typing updates the editor
  source and the display's after-compile handler re-parses `**bold**` into
  structured nodes, asserting element-object identity across renders (a
  replaced element would lose focus). Form elements take `text` through
  `.value` (focus-safe), and `on:<event>` bindings forward the real DOM
  event object — the demo maps `domEvent.type` to the `HandlerDef.event`
  name and `domEvent.target.value` to the handler arg (earlier bug: the
  event OBJECT was passed as the event name, so real typing/clicks never
  matched a handler).
- **DECIDED (feature-matrix emission, PAR-5 shared emit):** the feature-matrix
  page and the server builder share ONE emitter (`src/core/render-helpers.ts`
  `emitElements` — canonical home, imported from `dist/core/*`)
  so in-browser render data ≡ server render data. Fork arms are wired
  `<nodeId>#<i>`; a parent whose `childOrder` references a forked node id
  adopts the arm wires (in arm order) so `diffMinimal` attaches every arm.
  Elaboration (archived 2026-08-15: archive/reviews/2026-08-15/feature-matrix-review.md §4.1): a forked node NEVER emits an
  element for its base id `node-X` — only the `<nodeId>#<i>` arms, all leaves.
  The emitter MUST expand a forked-child reference in a parent's `childOrder`
  into the arm wires in arm order; leaving the base id would make `diffMinimal`
  look for a wire that no element creates and silently attach no arm (the
  original "fork arms not rendered" bug). The parent adopts ALL arms as direct
  children (no per-fork wrapper element); adopting exactly ONE arm via a
  `#<i>`-specific reference is NOT supported by the emit layer.
  Parity compares emission minus `on:*` bindings (handler wiring is
  runtime-only, SER-F1). Runtime-created demo nodes (websocket append,
  refreshed article) use explicit wire ids (`rt-*`) — `mintNodeId()` is a
  process-global counter, so in the headless smoke (all demo modules in one
  process) it could collide with seeded serialized wires (uniqueness scope
  verified + documented in node.md §4.1).
- **DECIDED (core applyOps is cross-batch):** `src/core/render-helpers.ts`
  `applyOps` resolves an append's owner/child (and removes) from the
  adapter's persistent `wires` map when not created in the current op batch —
  incremental diffs re-append to elements created in earlier renders, and the
  headless `El` shim mirrors real-DOM move semantics + parent detach on
  `remove()` so dropped payload wires leave the DOM.
- **DECIDED (SSR floating fragments + forkKey, adapters.md §4.6):** actionable
  fork-arm `CompiledState`s carry a distinct `forkKey` (= the arm's materialized
  `pathKey`, S-R3.10) forwarded by `minimalFromState`/`diffMinimal` onto
  `create`/`set`/`remove` ops, so fork arms stay distinct `(wire, forkKey)`
  entries at both adapters (PAR-6) — no last-write-wins clobber, no duplicated
  children. `SSRFragmentAdapter.toString()` additionally serializes created-but-
  never-appended fragments (creation order) after the root subtree, matching
  `DomAdapter`'s mount-top-level surface for the SAME op stream (PAR-5, SSR-F4
  class) — e.g. actionable descendants of consumed providers, or fork arms whose
  parent wire is not actionable. Fully-connected streams are unchanged (FRG-H26).
- **DECIDED (mode-toggle demo page, adapter modes):** `demo/mode-toggle.html`
  serves the SAME feature-matrix document through three adapter modes selected
  by a toggle bar (`?mode=ssr|client|markdown`). **This is a demo-page TEST
  CASE, NOT expected real-world behavior** — no production app switches one
  document between adapters on a single URL; the page is a comparative test
  fixture for the three adapter surfaces. `scripts/mode-toggle-page.mjs`
  (shared by build-demo.mjs static default + serve-demo.mjs per-mode) embeds
  BOTH mode payloads in EVERY build — the FULL html from the real
  `SSRFragmentAdapter` (raw string in a `text/plain` script for inspection +
  a parsed mount) and the RAW markdown editor source — so `?mode=` switching
  works under any static serve; `data-mode` + section `hidden` state control
  which is revealed. All three modes drive the identical shared harness
  `demo/lib/feature-matrix-tests.js` (the feature-matrix page's checks), plus
  mode-specific assertions: SSR verifies root-first full html + every key
  PRESENTATION id (props.id — not node refs) + well-formedness via a
  stack-based `validateHtmlShape` scan mirroring the e2e validator
  (tests/e2e/ssr-html-validity-helpers.ts); markdown verifies the raw source
  is embedded AND the live display re-parsed the (by-then-edited) content,
  then restores the editor to the shipped source so the section's live
  display matches its raw source. Headless coverage: `scripts/demo-smoke.mjs`
  imports `demo/mode-toggle.js?mode=…` as three cache-busted module instances,
  asserting a zero-failure banner per mode. Session defect review + the
  authoring/browser-realism rules derived from it: `archive/reviews/2026-08-15/2026-08-15-session-defect-review.md`,
  folded into `docs/skills/designing-pages.md` §14.
- **DECIDED (fork-stress demo, runtime child-creation stress test):**
  `demo/fork-stress-d{2,4,6,8,9,10,11,12}.html` stress-tests the forking
  render system by
  building a binary tree layer by layer, each layer adding exactly 2 children
  per node through one of the four runtime child-creation mechanisms, cycling:
  placement → component values → component link → idempotent handler → repeats
  with different placement/component names. Depth d has layers 1..d−1 (layer k
  has 2^k nodes, total 2^d − 1). The page uses ONLY core (`dist/core/*`) and
  handler code — the serializable part (L1 placement, L2 values, L3 link) is
  shipped in `preempt-initial-data`; the browser module drives runtime layers
  (L4 handler, L5 placement, L6 values, L7 link, … up to L11) via the
  `attach` op,
  component sources/targets, and idempotent `after-compile` handlers. The
  handler layer is guarded by its layer marker (`stress:handler`): it only
  adds children when no child with that marker exists — the default guard
  against after-assembly loops. Core `emitElements` gained the two component
  binding interpretations this needs: scalar resolved bindings render as
  element content (values layer) and a definition-object binding
  (`{type, children:[{bind,type}]}`) re-types a slice of the consumer's real
  children (prototype-as-child link layer, `childOffset`), preserving each
  real child's OWN authored css/props. Every node renders its
  `stress:layers` chain (depth + tree-back-to-root) AND a css style where
  each level changes a DIFFERENT property (background-color, border-style,
  border-width, text-decoration, cycling) with a value per sibling slot — the
  css stressor uses the DEMO-ONLY `levelCss` helper
  (`demo/fork-stress-fixture.js`), NOT a core API (uniqueness is a global
  index → hue/padding pair; css serialization ships only id/classes/style/
  cssDef, so the `stress:kind` marker lives in props). Spec:
  `docs/specs/fork-stress.md`; harness checks in `demo/fork-stress.js`.
- **DECIDED (fork-stress DATA-DRIVEN variant, prototype-driven assembly):**
  `demo/fork-stress-data-d{2,4,6,8,9,10,11,12}.html` proves the same deep
  binary stress tree can be assembled from a LEGACY envelope alone
  (`forkStressLegacyData(depth)` — root + TWO prototype nodes per layer, one
  per sibling slot; `preempt-initial-data` carries the legacy format, NOT a
  serialized anchor document; `translateLegacy` parses it). Handlers are
  declared BY NAME in the data (`handlers: [{ name: 'stress-expand',
  phase: 'after-compile' }]`); the page module supplies the body per name
  and installs it on each prototype via `addLayer` (the clone inherits the
  prototype's layers, so the body runs on every clone's after-compile).
  Since variant A the body is SELF-CONTAINED via `c.node` (reads its own
  layer, expands itself, marker-guarded — no pending queue, no closure).
  NOTE: legacy bodies CAN also ship as function-source STRINGS (translate.ts
  instantiates them) — this page still uses body-by-name because the body
  must reach the page-side prototype registry; a data-carried string body
  could not, without falling back to per-call graph scans (the 27.9s
  regression lesson). The page kicks off layer 1 by cloning the
  prototypes onto the root with the `clone-instance` op
  (`clientAPI.apply(id, { kind: 'clone-instance', source, slot, priority })` —
  the supervisor registers + attaches + marks the copy pass-2 dirty); each
  clone's own after-compile then clones the next layer's prototypes under it
  (recursive assembly, `stress:layers` chain + `stress:expanded` marker set
  on the clone via a state-slice apply). HandlerContext carries no current
  node, so the body (closed over its prototype) expands every PENDING clone
  of its (layer, slot) — a page-side registry fed from the clone-instance
  `dirtied` ids keeps every after-compile call O(1) (no graph scan; the first
  clone's pass expands a whole layer, re-runs no-op — idempotency). The page
  is CORE-ONLY (no demo-fixtures); the only shared helpers are the pure
  data-derivation `levelCss`/`cssPropForLevel`/`LAYER_METHODS`. Render is
  bootstrap-compile-once + `takePass2States` consumption (the incremental
  contract). Spec: `docs/specs/fork-stress-data.md`; harness checks in
  `demo/fork-stress-data.js` (self-verifying: 8 checks, zero-failure banner).
- **DECIDED (diffMinimal is O(N), never O(N²) — ORD-P1):** the tree diff
  must not scan `next` per prev wire (remove pass) nor rebuild the D5
  order-signature map per element. Both are now hoisted: `present` (Set of
  next wires) for removes, and one order-signature map per side built once.
  A quadratic `diffMinimal` made the 4095-node stress render spend ~900ms in
  diff (scaling 3.5→32→546ms for 255/1023/4095); the O(N) form is 0.6→1.3→
  9.9ms — ~90× at depth 12, and total render dropped 2634→1493ms (imperative)
  / 558→3.6ms diff (data-driven). Guarded by `tests/unit/render.test.ts`
  ORD-P1 (4× input must cost < 8× time — quadratic measured 17×).
- **DECIDED (memoized root-first chainRoot, compile-horizon):** the
  parent-chain classification in `compile(slice)` is memoized and
  order-independent (three phases: A — unconditional local kinds; B —
  chain-walk with a per-walk `seen` set for any parent whose kind is
  unknown, in or out of slice; C — memoized propagation). **Acyclic parent
  chains have NO depth cap** — the only loop signal on the parent chain is a
  revisit. `MAX_COMPILE_DEPTH` (still 8) is re-scoped to the **resolution
  recursion** cap (`resolveNames`/`continueArm`) only; `compileRemote`'s
  walk gate is removed as consistency cleanup. Real cycles (A→B→A) still
  drop as `loop` + `circular-source` at op time (FS-5) and compile time
   (FS-7). Fork-stress depths 9-12 become compilable (L8/L9/L10/L11 layers
   actionable; depth-12 needs a longer smoke settle). Landed via the
   subagents workflow: spec `archive/reviews/2026-08-15/2026-08-15-compile-horizon-review.md` §6
   (reviewer loop exit criteria met); TestWriter red set + Implementer per
   that spec's §6.4/§6.5.
- **DECIDED (derived state, variant D — docs/specs/derived-state.md):**
  node data may declare props DERIVED from the node's own compiled state
  (`derived: { props: { <key>: <expr> } }` — a JSON-only, whitelisted-path
  DSL: literals, `{ $: '<root>.<key>' }` reads, `$concat`/`$if`/`$eq`/`$gt`;
  roots are props/bindings/content/type/pathKey/children.length/
  unresolved.length/placement). `applyDerived` bakes the evaluated props
  into every compiled state (clone-before-merge — the pass-1 canon is never
  mutated), validated at every declaration boundary (`derived-invalid`),
  and the RULE ships in all data boundaries (serializeSlice/parseNodeState,
  legacy baseFrom/reverseTranslate — layers have no legacy home, so the
  round-trip is value-equivalent). Derived props live in the compiled
  state only — never pass-1 `node.props` — and re-derive deterministically
  on every pass. Cross-node derived reads are OUT of scope (§6): the
  fork-stress `stress:layers` chain stays managed-channel based.
- **DECIDED (fork-stress-data adopts derived `stress:expanded` — §9.2):**
  the data-driven fork-stress demo replaces the `stress:expanded` marker op
  with the derived declaration
  `{ $if: { cond: { $gt: [{ $: 'children.length' }, 0] }, then: true,
  else: false } }` on the prototypes (clones inherit it via baseFrom →
  Node.clone). Four coordinated changes, pinned in derived-state.md §9.2:
  (a) the PARENT sets the CHILDREN's `stress:layers` chain at creation
  (right after each `clone-instance` op — the copy is in-tree, both pass-2
  marks coalesce into one flush; the kickoff sets the L1 chains the same
  way); (b) NO self-ops at all — the body's guard is `children.length`-only
  and it applies no op to itself, so each clone fires once per flush and is
  never re-dirtied (handlerCalls 4094 at d12, half the marker era's 8188;
  the clone's state-with-children publishes through the CHILDREN's focused
  passes — `pass2States.set` replaces the parent's state, after-compile
  dispatches only on the dirty node); (c) leaf clones hit the deepest-layer
  return before any op — no re-dirty, no loop; (d) the idempotency check
  reads `stress:expanded` from the RESOLVED state
   (`supervisor.getResolvedStates(id)[0].props`), not pass-1 `n.props`.
   demo/components.js `expandState` bake port (spec §9.1) is PARKED (no
   `prop:data-resolution` derivation yet) — expandState stays emit-time.

### 10.10.6 Live-prod legacy-shape decisions D1–D8 (DECIDED, 2026-08-14)

From the `live-prod/placeholderLanding` render-comparison loop (findings +
user dispositions: `live-prod/placeholderLanding/FINDINGS.md`; the envelope
itself `live-prod/placeholderLanding/placeholderLanding.json`, top-level
`content` already re-expressed to the canonical array form AND the four
subtree-delivering `target: "content"` bindings re-expressed to
`target: "children"` (root.children[0]/[1]/[3] → navBar/header/footer
wrappers + the header-def p → articleSubtitle; the h1's `target: "content"`
articleTitle tag stays content — a text-delivery test feature with no def).
**SPEC-ENCODED (2026-08-14) — the engine fix pass is PENDING; the Step-3
review round (29 findings) rulings F7/F13/F15/F16/F17/F18/F19/F20 are
incorporated below.** Each disposition
is recorded here and encoded in the specs listed.

- **DECIDED (D1 — placement ARRAY canonical):** legacy `NodeData.placement`
  is `PlacementConfig[]`; the array is the CANONICAL form and translate maps
  EVERY array entry through the existing single-entry logic (container
  minting from `placementName`, ordered content anchors from
  `targetPlacement`, `#`-validation, string coercion; NO translate-time
  ancestor veto claimed — the veto is op-time only today, F3). The
  single-object form stays accepted as a convenience. An array must never
  silently no-op: `placement: []` is a legal empty list (no warn); a
  non-object entry (`[null]`, `["x"]`) or a non-array non-object value warns
  `placement-entry-invalid` + skips that entry. REVERSE (F2): one flat
  merged object per node (`placementName` + `targetPlacement: string[]` in
  mint order); the `placement` ARRAY only for multi-producer nodes (2+
  container anchors); re-translate anchor-identical. Encoding:
  `docs/specs/translate.md` §1 (§2 mapping rows, TR-H3/TR-H11),
  `docs/specs/payload.md` §4/R-H7.
- **DECIDED (D2 — content array-only):** `doc.content` is `ContentPayload[]`
  ONLY; ANY non-array shape — the obsolete single-payload OBJECT form
  `{content, metadata}` (old `core/Supervisor.ts:428`), a string, null,
  number, boolean (F5) — warns the new K4 code `payload-shape-obsolete`
  and is SKIPPED — never silently dropped. The live envelope was re-expressed
  to the array form as a DATA fix (already applied). Encoding:
  `docs/specs/translate.md` §1/§3/TR-H13/TR-F2; `docs/specs/payload.md` §4
  (reverse never emits the object form).
- **DECIDED (D3 — css.style object serialization):** translate serializes a
  legacy `css.style` OBJECT (`Record<string,string>`, old `core/Css.ts:18`)
  into a CSS string the adapters/parser interpret — kebab-case keys
  (vendor-prefixed included), `k: v;` form; grammar pinned (F8): split on
  the FIRST `:`, `;` splits entries except inside `url(...)`, numbers
  stringified, `{}` → `''`. `reverseTranslate` ALWAYS parses the string
  back to the object — NO provenance tracking (F7): string-authored styles
  become objects on save (legacy format is object-native, accepted). The
  raw object never flows to the adapters' `String(val)`
  (the `[object Object]` defect class). Encoding: `docs/specs/translate.md`
  §1/§2/TR-H12; `docs/specs/adapters.md` §3.2/§4.2 boundary contract;
  `docs/specs/payload.md` §4/R-H6.
- **DECIDED (D4 — cssDef → real stylesheet rules):** `css.cssDef`
  (`StyleNode[]`) emits as REAL stylesheet rules (`{selector}{serialized
  styles}`, nested media-query values serialized recursively) via the
  existing `styles` RenderOp + adapter `styles()` channel (the generation
  side previously did not exist): rule-signature dedup (never the same rule
  twice across the whole render) and ACTIONABLE-states-only ownership (F10 —
  no rules from dropped/owner-terminated/token-owned/unplaced arms), and a
  cssDef-less render emits NO `styles` op (F11 — no empty `<style>` block).
  Encoding:
  `docs/specs/render.md` §3.1/§3.4.1/§10.6; `docs/specs/adapters.md`
  §3.3/§4.5 (per-adapter dedup, DOM-H29/FRG-H27).
- **DECIDED (D5 — no dual-parse of content):** legacy `nodeData.content` was
  parsed as EITHER text OR children (when the value was NodeData); that
  dual-parse was a confusion hazard, was discontinued, and is NOT to be
  reimplemented. `nodeData.content` matches ONLY the text field;
  `nodeData.children` (and component links targeting it) contain ONLY child
  nodes; a NON-ARRAY `children` value warns `children-shape-invalid` +
  the field is skipped (F14). A `target: 'content'` binding delivers the
  def's TEXT content — the def's `content` field value → the consumer's
  content slot (NOT `scalarBinding`, F13);
  child delivery happens through the D7 anchor-layer seam. Encoding:
  `docs/specs/translate.md` §1/§2/TR-H14; `docs/specs/payload.md` §4.
- **DECIDED (D6 — handler-def misparse PARKED as TODO):** legacy handler
  defs stored as `template.component` values `{name, body}` are misparsed as
  component SOURCE anchors and die silently (never HandlerDefs; the
  `handler-phase-unknown` guard never fires). Handler implementation changed
  for understood reasons; the gap is accepted and parked as a TODO — no fix,
  no new warn code. Encoding: `docs/specs/handlers.md` §6 (TODO marker).
- **DECIDED (D7 — anchor-layer seam; F13/F15/F16/F17/F18/F19/F20 applied):**
  a consumer carrying `{target: 'type' | 'content' | 'children',
  reference: X}` whose def resolves (a value-carrying source anchor) receives
  the def's CHILDREN links + PLACEMENT links as an ANCHOR LAYER materialized
  by compileLocal (`addLayer` + `reconcileAnchors`), the child links
  materializing FROM the def children PRE-MINTED at translate as out-of-tree
  `'component'`-token prototype nodes (registered, census-visible, minted
  ids — F16). **AMENDED (delivery-shape ruling 2026-08-14):** the def's ROOT
  element is pre-minted as a `'component'`-token prototype TOO (the def-root
  — def type + css incl. cssDef rules + the child links to the def-children
  prototypes; its cssDef rules join the deduped styles block once it has a
  renderable compiled state, D4 interplay). The seam target string persists
  on the anchor options
  (`options.seam = 'type' | 'content' | 'children'` via BindingPlan →
  applyPlans — F17). DELIVERY SHAPES: `content` delivers the def's
  TEXT only (unchanged); `children` = SHELL + DEF-ROOT CHILD — the consumer
  STAYS a distinct element (the wrapper shell div) CONTAINING the def-root
  element (`div > nav.nav-bar > [logo, links, auth]`, def type + css) — the
  re-expressed envelope authors the four subtree wrappers as
  `target: 'children'`; `type` = SHELL COLLAPSE — the consumer's element
  BECOMES the def's element (def type + css; the current empty-host def-fill
  is correct for type-targets; `target: 'type'` is the legacy form of the
  fork-suite values method). The
  PARENT anchor of each passed child link sits ON THE RESOLVED NODE (for
  `children`-targets the DEF-ROOT is the resolved node: `defRoot.addAnchor(
  'parent', defRoot, { seam: true }, link)` and the consumer's seam child
  link points at the def-root; for `type`-targets the consumer is the
  resolved node: `consumer.addAnchor('parent', consumer, { seam: true },
  link)` — target =
  self, F15/F19) — never on the def side, never carried as layer data. The
  consumer's OWN family parent edge is untouched (`clone()`-style skip);
  `familyLinkFor` filters `options.seam` parent anchors and returns the
  family link (F19). **Intended-behavior note:** a def referenced
  more than once may give its children (and, for `children`-targets, the
  def-root) MULTIPLE LEGAL PARENTS — the
  single-parent guards are SCOPED via a role-scoped `addAnchor` exemption
  for layer-materialized child anchors carrying the seam flag (F15):
  family attach ops keep the `SingleParentError`/`'single-parent'` gate
  (G25 stays). Path enumeration (F18): seam-wired def children enumerate via
  their PRIMARY family path; seam links are excluded from the path-walk's
  parent selection. Reverse (F20): seam-wired def children are NOT emitted
  as the consumer's authored `data.children` — they stay in the def's JSON
  home. Encoding: `docs/specs/translate.md` §2/§2.1/TR-H15/TR-H16;
  `docs/specs/ops.md` §2.7/§7 G23–G29; `docs/specs/render.md` §3.4.2 SED-1..3
  /§10.7; `docs/specs/placement-path-spec.md`
  §10.ag (placement links in the layer; F18 enumeration rule).
- **DECIDED (DEFECT #25 — the SED-1 `'type'`-target collapse IS the def's element, 2026-08-19):**
  the shell-collapse emits the def's authored DATA — type + css + content + props (the def wins over a
  same-named consumer prop; the consumer's own scalar binding wins over the def content when both
  exist). Both collapse branches (the top-level `emitOne` `seam === 'type'` and the nested
  `emitDefChildTree` SED-1) surface `def.content` → `text` and `def.props` → `prop:*`; pre-fix only
  type + css surfaced and the live crafted nav links rendered EMPTY + href-less (P-EMIT-11
  red→green; adapted live render confirmed: Admin / Edit Mode / Create Article now emit nested
  `<a>` with text + href). Spec letter: designing-pages.md §2 seam targets; docs/defects.md
  DEFECT #25.
- **DECIDED (DEFECT #24 — seam-resolved def subtrees REALIZE in-tree for RESOLUTION only, 2026-08-19):**
  a children-target seam under an IN-TREE consumer makes the def-root/def-children realize in-tree
  via `stateChildAnchor()` (resolution follows the seam child edge when the primary
  'component'-token edge is dead — the primary edge stays the family-census + reversion edge, so
  G26 and DEFECT #10 reversion stay intact; unresolved defs stay `'prototype'`). Seam-delivered def
  nodes are CARRIERS, not emitters: `compilePath` suppresses their standalone actionable (the
  def-fill `emitDefRootElement`/`emitDefChildTree` ships the authored truth — no double-element),
  and the children-target seam NO LONGER COPIES the def child's `container`/`content` anchors onto
  the def-root (a redundant zone host forked a phantom placement route). Placed packets targeting
  def-internal drop-zones now enumerate + emit (P-EMIT-8). Census re-shape: legacy-shape in-tree
  11→14, prototypes 6→3 (states 12 / elements 16 unchanged). Encoding: `docs/specs/placement-path-
  spec.md` §10.ag; archive/defects/2026-08-19/2026-08-19-defect-24-def-internal-dropzone.md.
- **DECIDED (D8 — def children out-of-tree, pre-minted):** a source anchor's
  def value's children are OUT-OF-TREE `'component'`-token prototypes
  PRE-MINTED at translate (F16): never emitted by
  the HOST node (the current emitOne def-chain clobber — real child wires
  re-typed/aliased on count mismatch — is the defect). The ONLY emit-time
  def-chain case is the fork-stress link method where `def.children` 1:1
  covers the node's real children at offset 0 (prototype-as-child) AND the
  def originates from the link method (never a seam-target def — F23);
  NO synthetic `${wire}:${bind}` wires are emitted (F22); everything else
  materializes through the D7 seam when wired by component assembly.
  Encoding: `docs/specs/render.md` §3.4.2/§10.6 DFC-1..3;
  `docs/specs/translate.md` §2 (D8 row); `docs/specs/ops.md` §2.7 (D8 note).
- **DECIDED (DETACHED INITIAL-BUILD BATCH — A, 2026-08-16):** the `DomAdapter`
  gains `beginBatch()`/`endBatch()`; the first-render `applyOps` runs inside
  the pair so created elements stay out of the live mount (the append ops
  nest the tree detached; `endBatch` mounts only the unparented roots —
  one live-tree attachment per root instead of the create-then-move churn
  on the 4095-element fork pages). Adapter-level only — the RenderOp stream
  is unchanged (the set-batching variant stays parked, pending.md). Tests:
  adapters.test.ts DOM-B1..B4. Encoding: adapters.md §3.5b; decisions.md
  DETACHED INITIAL-BUILD BATCH row; designing-pages §14.8 lesson.
- **DECIDED (AUTH-SEAM — the def phase handler copies to the TYPE-target
  consumer; N5 carve-out for afterAssembly, 2026-08-16):**
  `handlers.afterAssembly` is the ONE legacy lifecycle name with a semantic
  home in the 3-phase set — a component binding
  `{target: 'handlers.afterAssembly', reference: X}` maps to the
  `after-compile` PHASE (the binding plans `handlerPhase: 'after-compile'`
  on the anchor — `AnchorOptions.handlerPhase`; the consumer's ASSEMBLY is
  its after-compile pass). The other legacy lifecycle names
  (beforeAssembly, beforeRender, …) still warn `handler-phase-unknown` +
  skip (N5 stands for them). **Consumer-copy model:** the def-root never
  executes handlers — it is token-terminated, never compiles on its own,
  and the harness's phase dispatch runs on in-tree nodes only — so the
  def's compiled phase-handler entries COPY onto the TYPE-target consumer
  (the `seam-handlers-def` layer, replace-in-place idempotent, merged
  beside the consumer's own `seam-handlers` layer by compileLocal's
  append-with-override). **Def-children re-homing:** when the def carries a
  phase binding, the consumer RE-HOMES the def-root's family children —
  the def child's PRIMARY family edge moves from the def-root's family link
  (dissolved via `Link.destroy`, the S-R3.4 min-1-bypassing mechanism) to
  the consumer's family link (the adopted child anchor carries the seam
  flag — G24 multi-parent admission). The adopted children are genuinely
  IN-TREE (their state walks to the consumer → root — the legacy write
  surface `clientAPI.apply` state-slice/destroy works on them) and marked
  `runtimeMinted` (reverse-excluded like clone-instances — the authored
  truth is the def's children data). The seam parent anchors stay excluded
  from the family walk (ALS-5 untouched); the adopted child appears in
  `consumer.children` via the NEW family edge — the AUTH-SEAM carve-out to
  the G27/F18 letter ("a seam-wired def child never appears in
  consumer.children" stays true for the seam edge). **Retention destroy:**
  runtime-minted nodes use `markDestroyed` instead of `destroy`/
  `destroyLinks` — the family edge stays (the walk keeps the slot —
  `children[i]` positions stable, siblings' shared family link untouched)
  while the compile drops the node (destroyed ⇒ no states from the node itself);
  the EMIT side prunes the destroyed adopted def child (DEFECT #20 FIXED
  2026-08-16 — `defChildPruned` at every def-fill zip site + the blocked-def/
  nodeById reTyped loop skips destroyed childNodes and filters their wires
  out of the consumer's childOrder — tests N4/N5; the node's family subtree
  (def grandchildren) drops out, state 'unplaced');
  authored in-tree nodes keep the edge-dissolving destroy. **LegacyNodeView
  gains `id`:** the live node's id STRING — the honest reference for
  `clientAPI.apply(id, …)`; a string, never a Node reference (the "exposes
  no node reference" rule preserved). **NESTED consumers (def-in-def,
  2026-08-16):** a nested seam consumer in a PROTOTYPE chain (the auth div
  inside the nav def's children — family child of the nav def-root
  prototype, never viable) installs the seam the same way: the seam
  install (handler layer copy + def-children family adoption + seam-link
  reversion) runs for every SEAM-BEARING node regardless of viability
  (the compile's per-node gate now materializes seam-bearers before the
  viability continue); runtime-minted adopted def children are mutable
  even in a prototype chain (the state-slice gate rejects only non-in-tree
  non-runtimeMinted nodes — the def DATA is the authored truth, the
  runtime instance is the delivered component); the def-fill emit sources
  type/content from the mutated proto pass1 when the proto carries the
  copied phase-handler layer (falling back to the def spec data). Encoding:
  `docs/decisions.md` (AUTH-SEAM row), `docs/specs/handlers.md` §6,
  `docs/specs/translate.md` §2.1; tests: legacy-bridge.test.ts AUTH-SEAM
  (AU1-AU3 + N1-N5) + legacy-shape-translate H4 update.

- **DECIDED (blind test #5 proofreader pins — 2026-08-16):**
  (1) `receiveNextState({children: []})` is NOT a teardown — on a
  layer-bearing node it is the OO-2 idempotent no-op; on a layer-less node
  it applies an EMPTY layer that blocks later mints; the teardown
  (removeLayer) is engine-side only, no legacy body op kind invokes it
  (op kinds: state-slice/destroy/layer-apply/attach/detach/move/
  clone-instance/placement-attach). (2) The layer-apply mint is ONE LEVEL —
  a minted NodeData's nested `children` are silently dropped; an `anchors`
  field warns `layer-apply-anchors-rejected` + is stripped (OO-3). (3)
  Def-CHILD `handlers.<event>` bindings are INERT (planned-but-inert, the
  S45 standing surprise — pinned, never dispatch; the def-root binding is
  the only def-side wiring). (4) Def GRANDchildren of an adopted def child
  render only while the adopted parent is in-tree + actionable (a
  retention-destroyed adopted def child still emits its OWN element via the
  blocked-def/nodeById path — destroyed flag ignored — while its subtree
  drops). (5) The AUTH-SEAM type-target consumer emits the BLOCKED-DEF
  shape (own element, own authored type + css — the SED-1 def-css merge
  does not fire; the def's classes are not findable on the consumer). (6)
  The userData capture is automatic at translate (module slot) — the engine
  Supervisor has no userData member/constructor option; manual assignment
  on the engine object is a harmless no-op for bodies. Encoding:
  `docs/specs/handlers.md` §6, `docs/specs/ops.md` §2.8 OO-7,
  `docs/specs/render.md` SED-1, `docs/decisions.md` AUTH-SEAM row,
  `docs/defects.md` (OPEN standing surprise + #15 row).

(DOC-DEBT, tracked in `docs/pending.md` — "Pillar A–G doc-debt fold"): same
marker as §10.9 (line ~581) — fold Pillar A–G (§10.1–§10.8) into
`docs/skills/overview.md` + `docs/rendering_architecture_spec.md` once the
design congeals; §10 here stays the live canon until then, and the sweep
list (specs + skill + summary + migration citations) is recorded there.

### 10.10.7 Object emission seam — NP5/NP9 JSON string encoding + N3 null passthrough (DECIDED, 2026-08-19)

- **DECIDED:** a plain-OBJECT value reaching a string bake at the emission
  layer serializes as `JSON.stringify` instead of `String()`'s literal
  `[object Object]`. The seam is a single helper, `bakeValue(v)`
  (`src/core/render-helpers.ts`): plain objects (`typeof v === 'object'`,
  non-null, non-array) → `JSON.stringify(v)`; scalars and arrays keep the
  existing coercion. It applies at every object-prone bake — `adapters.ts`
  `escapeText`/`escapeAttr`, `DomAdapter.setProp` (text/form, css.* branches,
  prop/attr), `SSRFragmentAdapter.setProp` (text + cssDef), and the
  `render-helpers.ts` def-content bakes (def.content / spec.content /
  seam-resolved nested.content, incl. the seam 'content'/'type' delivery
  shapes). `ruleBody` (`render-helpers.ts`) is UNCHANGED — nested CSS objects
  recurse into block rules before any scalar bake; `css:classes` arrays keep
  their `join(' ')` path.
- **DECIDED (N3 — null passthrough, follow-up to NP5/NP9, user directive
  2026-08-19):** an AUTHORED-PRESENT null now survives the derived seam as
  `key: null` instead of being dropped. `applyDerived` (`derived.ts`)
  distinguishes authored-present-null (a LITERAL `null` declaration, or a
  `$` read of a PRESENT-null `bindings.<k>`/`props.<k>` slot —
  `nullIsAuthored`/`pathSourcePresent`) from COMPUTED/MISSING null (a falsy
  `$if` without `else`, a missing source, a `$gt` non-match) — computed/
  missing nulls keep the historical omit (DV-F2/DV-H11 "missing → omitted"
  contract UNCHANGED). The carried `key: null` bakes through `bakeValue`
  (`String(null)` = the JSON string `"null"`), OTGE-consistent with the
  object seam. Tests: `tests/unit/derived.test.ts` DV-N3 ×5 (present-null
  binding survives, missing omits, literal-null declaration carries,
  computed `$if`-null omits, minimalFromState emits `prop:flag: null`);
  `tests/unit/adapters.test.ts` DOM-N3 + FRG-N3 attr pin. Encoding:
  `docs/decisions.md` (OTGE/NULL-PASSTHROUGH row), `docs/specs/translate.md`
  "Accepted emission-layer gaps", `docs/pending.md` (emission-gap row —
  NP5/NP9 + N3 now RESOLVED).

### 10.10.8 File css-family target disposition — css.classes append seam; the rest blocked (DECIDED, 2026-08-20)

- **DECIDED: `component[].target` vocabulary finalization (user directives
  2026-08-20):** `css.classes` is the ONLY css-family deep-injection seam —
  flat form only, planned like the flat `props.<key>` seam
  (`applyPath: 'css.classes'` + synthesized `derived.css.classes =
  { $: 'bindings.<ref>' }`, `classifyTarget` translate.ts). The compiled bake
  APPENDS: `applyDerived` (`derived.ts`) merges host-then-injected onto
  `cs.css.classes` (a scalar coerces to one class, an array appends in order,
  a missing/null source keeps the authored list) and `node.ts`
  `applyDerivedBake` lands the result at all three bake sites (clone-before-
  merge preserved). The new `css.<field>` derived root (`validatePath`,
  `validateDerived`, `pathValue`) enables readback; `DerivedDecl` gains `css`.
- **DECIDED (blocked):** the other css targets are BLOCKED (`component-target-
  skipped`, warn + skip never throw): `css` (whole dict — batch css flows via
  `target:'type'` → the def prototype, SED-1 def-fill ships def type + classes
  + cssDef), `css.id` (explicitly never set by component), `css.style` and
  `css.style.<prop>` (no inline-style write seam; regex member route included).
  `handlers` (whole-dict) and `component` (nested-binding) are NOT legacy
  import targets at all — their bare forms fall to the generic not-known gap
  warn (`handlers.<event>` member seam + the type-seam prototype cover the real
  uses). `css.`/`css.<member>.` trailing-dot forms are syntax edges (empty
  sub-element — not valid labels). Reverse: the synthesized `css.classes` key
  is stripped (N1 extension) and `target: 'css.classes'` emitted from the
  applyPath; authored `css` derived keys re-emit. Tests: translate.test.ts K8
  block/seam/edges, derived.test.ts DV-C1, reverse.test.ts N1 css.classes.
  Encoding: `docs/decisions.md` CSS-CLASSES row, `docs/specs/translate.md`
  §2.1 register.

### 10.10.9 Event-dispatch engine entry — `Supervisor.dispatchEvent` (DECIDED, 2026-08-20 — Phase A)

- **DECIDED: `Supervisor.dispatchEvent(target, event, ...args)` — the EVENT
  sibling of `runPhase` (supervisor.ts).** Target = Node instance / nodeId /
  wire string; wire resolution = full-string `nodes.get` first, then the
  first-`#` prefix (fork-arm wire `<nodeId>#<i>`, render-helpers §4.1; a
  `#`-bearing nodeId wins via the full-string lookup); fork-arm targets
  dispatch the NODE once, all arms in `ctx.states`. Returns the contained
  `HandlerResult[]` — `[]` for unknown/destroyed/unplaced targets (mirror of
  `runPhase`'s unknown-id no-op, but events RETURN results) and for a nested
  dispatch of the same `(node, event)`. Pins: it is a TRIGGER, never a
  journal entry (replay re-runs effects, never bodies); it never drains
  pass-2 states, never flushes applies (the microtask flush owns a body's
  `clientAPI.apply` effects) and never emits EventBridge events — a host
  awaits the flush before asserting; NO propagation (target handlers only);
  same-(node,event) reentrancy no-ops via the `dispatchingEvents` guard (key
  `event:<event>:<nodeId>`, a different event is not blocked). `ClientAPI`
  stays the 2-method surface; the `DomAdapter.onEvent` seam stays the
  page-side path (decoupling pin). Three-agent gate: ADAPT-AND-PROCEED in
  phases (docs/specs/event-dispatch-wiring-review.md); user go-ahead
  2026-08-20. Tests: tests/unit/phases.test.ts "Supervisor event dispatch"
  block (10). Encoding: `docs/decisions.md` EVENT-DISPATCH-WIRING row,
  `docs/specs/handlers.md` §3, `docs/specs/adapters.md` §3.2 note,
  `docs/skills/designing-pages.md` §11/§12.
  - **Phase B** (the formal SSR synthetic-event contract — producing-process-
    keeps-graph + fragment-as-addressable-metadata, parity harness, no render
    change) and **Phase C** (the MCP/Electron endpoint — parked spec-only:
    structured-clone args, idempotent `requestId`, flush-before-response,
    `{results, dirtied}`) are later user gates (docs/pending.md).

### 10.10.10 Undo/redo/replay host-report — `UndoRedoReport` + stack accessors (DECIDED, 2026-08-26)

- **DECIDED: `Supervisor.undo()/redo()/replay()` return an `UndoRedoReport`
  (`{status: 'applied'|'no-op'|'base-boundary', scheduledDirtied,
  stackTopKind?, redoTopKind?, baseBoundary}`) + read-only stack accessors
  (`undoDepth`/`redoDepth`/`undoTopKind`/`redoTopKind`/`undoBaseBoundary`).**
  A host can now faithfully report status / dirtied / stack-top-kind after
  these ops (previously `void` + private stacks — docs/defects.md
  UNDO-REDO-REPORT). **D1** — `scheduledDirtied` is the markPass2-SCHEDULED
  (pending-flush) set from `pass2Dirty`, NOT re-rendered states (undo/redo/
  replay never call `flush()`); a host awaiting settled states uses
  `flush()`+`takePass2States()` (the dispatchAndReport precedent). **D2** —
  `baseBoundary` is distinct from an empty stack: the base marker is never in
  the undoStack (truncated at condense), so an empty stack with a base present
  is the guarded boundary, not "nothing to undo". **D3** — a real
  `applied|no-op|base-boundary` status distinguishes the silent no-op branches
  (empty stack, `!node`, unresolved/destroyed target, terminal destroy).
  **D4** — the accessors are read-only snapshots (depths/top-kinds as copies);
  raw `JournalEntry[]` are NEVER exposed (they hold live Node refs + snapshot
  payloads). **D5** — source-compatible: `void`→report breaks no caller (no
  caller used the return). Three-agent gate PASS-WITH-CHANGES
  (docs/specs/undo-redo-report-review.md); user go-ahead 2026-08-26. TDD:
  tests/unit/undo-redo-report.test.ts (12, red→green); trio green 1219.
  **ADVERSARIAL pass (2026-08-26 — archive/findings/2026-08-26/2026-08-26-undo-
  redo-report-adversarial-findings.md) FIXED 13 genuine defects** via
  tests/unit/undo-redo-report-adversarial.test.ts (12, red→green): ISO-1 (the
  undo consumer walk is scope-filtered — a graph-B id never leaks into graph-A's
  host-visible `scheduledDirtied`), UR-6 (redo of a FAILED re-apply reports
  `no-op` + does not re-push the entry), UR-7 (replay clears the redoStack on
  EVERY replay, not just base — a stale redo no longer double-applies), UR-2/3/4
  (the report now includes the reused/creator/detached ids in `scheduledDirtied`),
  MAL-1..6 (malformed state-slice/layer-apply/attach/destroy/replay ops are
  CONTAINED `malformed-op` rejections — never an uncaught TypeError escaping the
  managed channel). Trio green 1231 + smoke OK (derived-fork pins within 2.5×,
  runtime within the 3× tripwire).
  Encoding: `docs/decisions.md` UNDO-REDO-REPORT row, `docs/specs/ops.md` §6
  Host report row, `docs/specs/undo-redo-report.md`.

### 10.10.11 BARE-TEXT-EMIT — the bare `text` child node + its emit rule (DECIDED, 2026-08-31; contract FOLDED into the behaviour specs 2026-09-22)

- **DECIDED: a `text` child node renders its escaped text with NO wrapper
  element, positioned by `childOrder` (Shape A1).** A node authored
  `{type:'text', content:'…'}` is a real DOM `Text` node in the wires map on the
  client and a fragment descriptor with `isText: true` + empty
  `openTag`/`closeTag` on the server. `[text, strong, text]` renders
  `A <strong>bold</strong> text`. A2 (parent-owned text runs) REJECTED — it
  recreates the `bodyRuns` cross-node coupling. Three-agent gate
  PROCEED-AS-RESHAPED (docs/specs/bare-text-emit-review.md).
- **DECIDED: the emit rule is CONTENT-ONLY and it is a SILENT FILTER.**
  `emitOne`'s `s.type === 'text'` early return (`src/core/render-helpers.ts:
  1155-1162`) emits ONLY `props['text']`
  (`scalarBinding(s.bindings) ?? s.content`), performs no `prop:`/`css:`/`on:`/
  `data:` mapping, skips `stampNodeId`, and hard-codes `childOrder: []` — so an
  auto-minted `props.id` is never rendered. **There is NO emit-time
  `text-content-only` warn**: that warn is TRANSLATE-time and legacy-JSON-only
  (`translate.ts:956-958`); a programmatic `text` node warns never (N6).
- **DECIDED: the adapter cascade is CONTAINED.** DOM `createEl` mints
  `document.createTextNode('')` (shim fallback: a `span`) BEFORE the
  `dataset.wire` write, which would throw on a `Text`; `setProp` guards every
  non-`text` name on a `nodeType === 3` owner with an early return, and writes
  `el.data = bakeValue(val)` for the `text` name. SSR: `isVoid = isText ? true :
  isVoid`, `childHtml` returns `contentText` alone for an `isText` child, and the
  `isText` case is EXCLUDED from the void rule — with the consequence that a
  `text` node as the SSR ROOT serializes `''` (the `rootHtml` void branch; pinned
  as intended, not a defect).
- **DECIDED: the `text`-node content-only rule applies to `>=0.4.0 <1.0.0`**,
  with the 1.0.0 revisit (XOR render enforcement + `bodyRuns` removal +
  the producer-migration guide).
- **DECIDED (2026-09-22 — the item-6 archival FOLD, docs/specs/ur-2026-09-17-review.md
  §4 UR-1 / §7 AC-1..AC-12):** the contract now lives in the BEHAVIOUR specs —
  `docs/specs/render.md` §3.2b (the register entry + `BT-REG-1`/`BT-EMIT-1..7`,
  the OWNING rule), `docs/specs/adapters.md` §3.1 step 0 / §3.2 Text-owner rows /
  §3.2 silent-filter note / §4.1 / §4.3 / §4.4 / §6 (SSR-F5) / §10.1 DOM-H31 /
  §10.2 FRG-H14/FRG-H28/FRG-H29, `docs/specs/node.md` §2.1 (the type register).
  The five pre-0.4.0 DENIALS are retired with SUPERSEDED annotations, never
  deleted: `docs/specs/content-xor-children-review.md` §2 + its PARK row,
  `docs/specs/eng-inline-order.md` §9b,
  `docs/use-case-placement-native-interleave.md` §5b, the
  `docs/decisions.md` CONTENT-XOR-CHILDREN row, `docs/pending.md`.
- **DECIDED (2026-09-22, UR-2): `bodyRuns` removability is VERSIONED — branch
  (b), removed at the 1.0.0 major.** The shipped `bodyruns-deprecated` warn
  ("removed at the next major") STANDS; `bodyRuns` is deprecated-but-present for
  `>=0.4.0 <1.0.0` (uniform with the W2/W3 annotations — the `bodyruns-deprecated`
  warn is a 0.4.0 addition, so the lower bound is 0.4.0 everywhere; adversarial
  audit finding 9) and is NOT redundant (it is the sole carrier of the
  parent-scalar-content interleave). `docs/decisions.md`
  BODYRUNS-REMOVABILITY row.
- **DEFERRED (recorded, NOT built):** `content-with-children-recommended`
  (`translate.ts:965-970`, comment-only — N5) and the XOR render enforcement —
  both land at the 1.0.0 major with the migration guide
  (`docs/decisions.md` BARE-TEXT-EMIT + CONTENT-XOR-FREE-PARENT-NO-OP rows;
  `docs/pending.md` 1.0.0-XOR batch row).
- **Encoding:** `docs/decisions.md` BARE-TEXT-EMIT row,
  `docs/specs/bare-text-emit-review.md` (§3 carries the enforcement-site
  ERRATUM), `docs/specs/render.md` §3.2b, `docs/specs/adapters.md`
  §3.1/§3.2/§4.1/§4.3/§4.4/§6/§10, `docs/specs/node.md` §2.1,
  `tests/unit/bare-text-emit.test.ts` + `tests/unit/bare-text-warns.test.ts`.
  Trio green at landing: 1275.

### 10.10.12 BODYRUNS-DROP-DIAGNOSTICS — the emit-boundary drop diagnostic + the C2 containment clamp (DECIDED, 2026-09-22 — W4 LANDED)

- **DECIDED (user ruling, UR-3(b) Q2 option (i)): the diagnostic channel is
  `console.warn` at the emit resolver** (`src/core/ops.ts:401` precedent), NOT a
  `RenderWarning[]` return/out-param (an own-gate public-surface widening) and
  **NOT** in the adapters (they stay pure silent consumers — NVA-3,
  `docs/specs/adapters.md:561`; a diagnostic there would fire once per DOM rebuild
  and once per SSR re-materialize). Message shape
  `[bodyruns] <code> at <elementWire>: <detail>`. Codes:
  `bodyruns-child-unresolved`, `bodyruns-child-duplicate` (with the `<n>` count),
  `text-node-children-ignored` (with the `children`/`bodyRuns`/`children+bodyRuns`
  literal). Warn-never-throw, everywhere.
- **DECIDED: the C4 repetition bound is a MODULE-level signature-dedup set, never
  cleared per pass** — key `` `${code}\u0000${elementWire}\u0000${value}` ``, short
  strings only (no graph references; the `findElScans` module-state discipline).
  The per-`emitElements`-call set is **REJECTED**: `emitElements` runs once per
  render pass (a live editor renders per keystroke), so a per-call bound is exactly
  the P2 flood hazard. Consequence: **one warn per distinct signature for the life
  of the process** — precisely: **one warn per `(code, elementWire, value)` per
  PROCESS, never per document** (the wire is not document-scoped), so a host
  rendering several documents in one process can be **silently denied a diagnostic
  it never saw** (a collision across documents is reachable when the wire/id values
  come from a loaded/serialized payload) and the set **grows unbounded — no clamp**.
  **This is the recorded residual R-W4-5** (spec §9.6b + §3 C4's hazard block; parked
  in `docs/pending.md`; tracked in `docs/defects.md`): the behaviour matches this
  clause, and a host needing per-document completeness must route/wrap
  `console.warn` per document or accept the suppression — never read an absent line
  as "nothing was dropped". It cannot trip `warningsMain === 0` — that value is
  `translated.warnings.length` (the K4 translate channel), not a console counter —
  and no census/derived-fork guard changes (no new `MinimalElement` field, no extra
  ops, no per-element scan).
- **DECIDED: the C2 containment clamp is a `childOrder` MEMBERSHIP test**
  (`childWires.has(globalWire)`), **never** a `nodeById` membership test. A run
  whose only index resolution lies outside the element's own final `childOrder` is
  **DROPPED + warned**, never rewritten to the foreign wire (defect **N1**: the DOM
  `appendChild` MOVES the foreign element; SSR DUPLICATES its HTML).
- **DECIDED (the one place the implementation had to CHOOSE — spec §9.3):** C1's
  step order is own-child local map first, **except** that a contained global
  candidate which is a def-fill **synthetic** wire (no `nodeById` entry) resolves
  first. Rationale: the def-fill element's `childOrder` carries BOTH the synthetic
  def-child wire and the same child's real path-state wire (the landed GREEN control
  **A+6b**), so local-first resolves to the wrong, twice-materialized child and
  re-breaks the 0.3.2 def-fill contract. Recorded as defect row **W4-SPEC-1** and
  as an explicit `AMENDED 2026-09-22 (W4)` marker on the spec's C2 precedence pin.
  **SCOPE (recorded by the gate-8 doc review, W4 audit finding 2):** the exception
  fires **only** where the local map is structurally BLIND (the contained candidate
  has no `nodeById` entry), so it is **NOT** a general defeat of the local-first pin;
  its one consequence is that the synthetic branch returns **before** the C3
  duplicate check, so A+6b emits **0** diagnostics and that count is pinned as a
  regression guard (spec §8.1 A+6b; the warn-on-the-synthetic-branch alternative is
  recorded as an open choice, spec §3 C2).
- **DECIDED: the C5 `text`-node trigger is the DROP CRITERION** — authored
  `children` (non-empty) **or** a `{ child }` run — never the run count /
  `isInterleaving` (a normalization flag): a childless, `{ child }`-free multi-`{ text }`
  node drops nothing and stays silent.
- **Residuals carried:** R-A1 (the `:234` empty-map bail's dead half — W4 anchor;
  pre-W4 it was `:188`), R-W4-1 (an authored-id ref naming a fork arm's BASE node
  cannot resolve — a single run cannot name all adopted arms (`:716-720`) and the
  base wire is foreign; dropped + warned, C3 already specifies it; the author-facing
  workaround — name the explicit arm wire — is now in
  `docs/skills/designing-pages.md` §2), R-W4-2 (four §5 register rows are unsatisfiable
  as generated — TEST/ORACLE defects ORACLE-1..4; **RESOLVED W5, test-side**),
  R-W4-3 (`A+7a`'s silence half is now false by contract — a test re-point is pending;
  **RESOLVED W5, test-side**), R-W4-4 (`package.json` stays
  0.5.0; the 0.5.1 bump + the `docs/releases.md` row are the release pass's item),
  **R-W4-5 (the C4 dedup is PROCESS-level, never per document — one warn per
  `(code, wire, id)` per process; a second document can be silently denied a
  diagnostic, and the set grows unbounded with no clamp. SPEC-PERMITTED —
  observability/documentation debt, not a code bug; spec §9.6b + §3 C4, parked in
  `docs/pending.md`, tracked in `docs/defects.md`).**
- **Encoding:** `docs/specs/bodyruns-drop-diagnostics.md` **§9** (the implementation
  record: clause→code map, exact templates, the dedup key, the choice, the flip, the
  oracle findings), §1.1 rows W4-1/W4-2 **+ the gate-8 row G8-W4**, §3 C1/C2 `AMENDED
  2026-09-22 (W4)` markers, §3 C3's corrected **resolvable** duplicate trigger, §3 C4's
  R-W4-5 hazard block, §5 + §8.1 re-points, **§8.4's harness invariants H1/H2**,
  **§9.6b (R-W4-5)**; `docs/decisions.md` BODYRUNS-DROP-DIAGNOSTICS row +
  **BODYRUNS-DIAGNOSTIC-DEDUP-SCOPE (R-W4-5)**; `docs/defects.md` FIXED row
  BODYRUNS-DROP-DIAGNOSTICS (closes N1/N2/N3) + OPEN rows W4-SPEC-1 / R-W4-5 (+ the
  parallel-harness row SMOKE-TRIPWIRE-INERT) + the W5-FIXED ORACLE-1..4 /
  W4-A+7A-REPOINT / **N4**; `docs/skills/designing-pages.md` §2 + §11. Code (W4 anchors,
  re-derived 2026-09-22): `src/core/render-helpers.ts:158-190` (the diagnostic channel)
  / `:206-305` (the resolver) + `:1242-1275` (`emitOne`'s `text` clause). Suite at
  landing: **1314 passing / 5 failing** (the 5 = the 4 oracle rows + the A+7a flip);
  after the W5 test-side re-point: **1319 / 0**; after the blind-greens set: **1340 / 0**.
  typecheck + build clean. **`demo:smoke` — ⚠ see the harness correction below.**
- **✎ SMOKE HARNESS CORRECTION (2026-09-22 — parallel unit, independent of this
  landing; cross-referenced, not fixed here):** the `demo:smoke` SMOKE-OK line recorded
  at landing was read with the **runtime 3× tripwire structurally INERT** — the guard
  compared `d12Totals['placement']` (populated only by the DERIVED loop) against the
  placement-derived baseline, i.e. derived-vs-derived (~1.0× by construction), so the
  RUNTIME `fork-stress-d12.html` page was never measured against it. The repaired
  harness now reads the runtime total and **prints it every run**
  (`[runtime-fork:tripwire]`); the honest runtime:derived reading at d12 is
  **9.4-10.4×** (3 runs), so the **3× tripwire now FAILS** and the 3× BOUND (or the
  pass-2 cost it exposes — `docs/pending.md:45`) is a supervisor/user decision that was
  deliberately **NOT** re-baselined. **✎ SUPERSEDED 2026-09-23 (record kept):**
  the guard was subsequently **RETIRED and REPLACED** by the user's ruling — the
  cross-family operand pair was ruled a **mis-scoped comparison** (page totals
  over different construction methods) and the live failing scaling signal is now
  the runtime-vs-runtime **`runtime-fork-growth-guard`** (`docs/decisions.md`
  RUNTIME-FORK-GROWTH-GUARD, superseding RUNTIME-FORK-TRIPWIRE-BOUND); the
  `[runtime-fork:tripwire]` line survives as an **INFORMATIONAL** print and
  `npm run demo:smoke` is GREEN. The unit evidence below is unaffected.
  **Consequence for this unit's evidence:** the
  derived-fork per-region pins (all inside the asserted 2.5×) and `warningsMain === 0`
  remain valid — the diagnostic is not on the hot path of a page with no drops — but
  **any runtime-ratio/tripwire reading is unusable until the bound is decided.**
  Row: `docs/defects.md` OPEN **SMOKE-TRIPWIRE-INERT**; `AGENTS.md` item 4's HARNESS
  CORRECTION block.

### 10.10.13 VALUE-PROVIDER-RENDER-DISPOSITION — an AUTHORED provider IS an element; only runtime-minted VALUE RECORDS are dropped as values, and the residual drop WARNS (DECIDED, 2026-11-13 — LANDED)

- **DECIDED (the owner's ruling, 2026-11-13 — the PROVENANCE RULE): an
  AUTHORED provider consumed by name in the compile slice IS an ordinary
  ELEMENT and renders** (with its children nested under it — they are no
  longer orphaned/flattened and the parent's `childOrder` entry resolves to a
  real wire). **Only a RUNTIME-MINTED value record is dropped as a value.**
  The emit gate's drop is therefore `hasAnyTarget && isResolutionParticipant(node)
  && !seamExempt && node.valueRecord === true`, with the seam test **HOISTED
  into a local and evaluated BEFORE any provenance test** (§2 C1 / AM-2):
  `adoptDefChildren` sets `runtimeMinted` on children that **are** elements and
  the `[6]` root-clobber pin (`tests/e2e/legacy-shape.test.ts:357-363`) depends
  on the exemption, so a conjunction that reads the marker first is a contract
  violation even when the outputs coincide. Scope is honest: the rule releases
  in-tree **family-tree** providers only — a content-root provider is still
  dropped EARLIER as `owner-terminated`, children under a minted parent still
  flatten, and **no position index is supplied** (§2 C5), so a downstream
  position-based styling need stays **UNMET**.
- **DECIDED: the discriminator is a DEDICATED `valueRecord: boolean` field on
  `Node` (default `false`)**, set at the value-record mint sites and by nothing
  else — `mintRowNode` (`src/core/ops.ts:499-511`; one write covers both the
  batch path `:350` and the keyed path `:440`) — preserved by keyed reuse
  (`reconcileRowFields` reconciles in place and never re-mints), copied by
  `clone()` (beside `runtimeMinted`, `src/core/node.ts:904-910`), **KEPT by
  survivor promotion** (which clears `originLayer` only), and **never
  serialized** (`parseNodeState` is an explicit key whitelist — a crafted
  document cannot set `valueRecord`/`originLayer`/`runtimeMinted`, so a
  `loadState`-seeded provider is AUTHORED and renders). `layerApply` is **not**
  a mint site (its A5 veto rejects seeded `anchors`), stated so that a future
  "set it everywhere a node is minted" reflex is a contract violation, not an
  interpretation. **`originLayer` was REJECTED** as the discriminator: it
  already means teardown ownership and promotion CLEARS it, so an
  `originLayer`-keyed rule would materialise a promoted raw data row as an
  element — exactly the outcome `rowsTeardown`'s no-promotion override forbids.
  **`runtimeMinted` was REJECTED**: `adoptDefChildren` sets it on children that
  ARE elements, and it already carries reverse (`translate.ts:1459`), serialize
  (`serialize.ts:123`, `:190`) and destroy-retention (`registry.ts:418-429`)
  semantics — keying render disposition on it would make seam adopter children
  vanish and entangle four unrelated contracts. The minimal alternative
  `runtimeMinted && !adoptedDefChild` is on record with its cost (no such
  discriminator exists; the seam child anchor at `node.ts:1870` is its only
  trace, and it cannot separate an adopted def child from a clone).
- **DECIDED: the residual drop is DIAGNOSED, and the channel is `console.warn`
  ONLY** — code `value-record-drop`, message
  `value-record-drop at <pathKey>: runtime-minted value record "<name>" is
  consumed in this compile slice — not rendered as an element` (the compile
  gate's existing `code at pathKey` shape; `<name>` = the FIRST consumed
  `source`/`duplex` name in anchor order, deterministic). **No `ArmDropReason`
  member** (the union is closed — `docs/specs/contract.md:92` +
  `docs/specs/node.md:109-111`), **no `CompileResult.warnings` code** (that
  union is closed too, `types.ts:299`, and ~20 `warnings).toEqual([])`
  assertions hold it), and **no `dropped` entry** — so FS-1's
  `dropped`-completeness half (`docs/specs/node.md:412`) is **NOT discharged**
  (`R-VPD-4`; the spec carries an explicit "not discharged by this unit" note
  on FS-1, and the warn must never be read as a substitute). Dedup is a
  **module-level, NEVER-cleared** `` `${code}\u0000${nodeId}\u0000${name}` ``
  set — exactly the C4 shape of §10.10.12 above, as recorded in
  `docs/decisions.md:41` — the emit is wrapped in the existing
  `shouldWarn(node)` focus gate (`node.ts:1048-1049`) so a pass-2 compile whose
  `focusNodeId` is a descendant stays quiet, and **R-W4-5 is INHERITED
  VERBATIM**: one warn per `(code, nodeId, name)` per **PROCESS**, never per
  document — a second document in one process can be silently denied a
  diagnostic it never saw, the set is **unbounded (no clamp)**, and an absent
  line must NEVER be read as "nothing was dropped". Recorded visibility limit
  (`R-VPD-5`): `demo/fork-stress.js:239` silences `console.warn` for that
  page's bootstrap render window, so the diagnostic is not observable there —
  no demo may be altered to work around it and no test may assert warn counts
  through that window. Channel choice is the §10.10.12 precedent (widening the
  return surface as an own-gate `X.Y.X` public-surface change was already
  rejected once for the identical problem class).
- **DECIDED: implementation site = the `compile()` emit gate ONLY — never
  translate time, never graph mutation.** A hard constraint WITH its rationale:
  the drop existed only at the emit gate, which is why `reverseTranslate` /
  `serializeNode` output is unaffected (their exclusions key on
  `originLayer`/`runtimeMinted` — `translate.ts:1447-1466`,
  `serialize.ts:123`/`:190`); a graph-level "fix" (minting, re-parenting or
  flagging nodes at compile time) would change reversed envelopes and break
  `demo/translate-showcase`'s K5/N1 round-trip and
  `tests/unit/reverse.test.ts:180`. Also unchanged by this unit: the mixed
  provider+consumer node keeps emitting **per arm** (its state count is fixed
  by its arm count — never a second standalone state), `compilePath()` (which
  never had the drop), the `dropped` array and its closed reason union, and
  every public signature — so the landing is an **`X.X.Y` defect patch
  (`0.5.2`)**, not a minor.
- **DECIDED: the drift's ROOT CAUSE was a MISSING DECISION ROW, and that is
  what this entry exists to close.** The predicate shipped in the **initial
  commit `996ca7f` (2026-08-10) with no decision record and no spec clause**;
  the justification text (*"a value holder, never an element"*) was written
  into the code five days later in **`6eb1cb4` (2026-08-15)**, after Blind test
  #1 classified an author's surprise as a data error (row **F3**, class
  *"A (data, semi-surprising)"*, of
  `archive/findings/2026-08-15/2026-08-15-test-findings.md`). **No decision row
  for the old behaviour ever existed** (grep over `docs/decisions.md` for
  `VALUE-PROVIDER` / `value-provider` / `provider-render` returned nothing
  before this pass), while `docs/specs/node.md:288` stated its OPPOSITE the
  whole time (*"`in-tree` … fully actionable (the only render-eligible
  state)"*) — so `docs/skills/designing-pages.md` §14.10 item 1 became the
  ONLY normative author-facing statement of the drop, i.e. the docs taught the
  defect, and a blind test had already reclassified the symptom as author
  error. The repo also SHIPPED it in a tracked artefact:
  `demo/feature-showcase.expected.html` carried **zero** occurrences of
  `showcase-root` before this pass (it now reads
  `<app id="showcase-root">4242<header …` — the §4.1 regeneration). **Lesson,
  recorded for future units: a behaviour with no decision row has no owner —
  it drifts against the specs and then gets documented as intended.**
- **Encoding:** `docs/decisions.md` VALUE-PROVIDER-RENDER-DISPOSITION row;
  `docs/specs/value-provider-render-disposition.md` (§2 C1–C5, §3
  FS-VPD-1…10, §4 re-pins, §5 rewrite list, §6 AM-1…AM-8, §7 residuals
  R-VPD-1…5, §8 register `VPD-1…VPD-12`); `docs/specs/node.md` §7.1 `in-tree`
  row (true again for authored nodes, with the residual exception) + FS-1's
  "not discharged" note; `docs/skills/designing-pages.md` §11 (the contract
  row), §12 (`hooks-scenarios` / `rows-scenarios` page descriptions) + §14.10
  item 1; `docs/defects.md` (the FIXED row + the three residual OPEN rows);
  code `src/core/node.ts` (the marker + the emit gate + the diagnostic) and
  `src/core/ops.ts` (`mintRowNode`); tests
  `tests/unit/value-provider-render-disposition.test.ts` (12/12) plus the
  contract-mandated re-pins `tests/unit/render.test.ts` (FRK-H1,
  `actionable` 1 → 2) and `tests/unit/pass2-fit-reference-scope.test.ts`
  (`FROZEN_GOLDEN` + 4 `slot` provider states); demo rewrites
  `demo/hooks-scenarios.js`, `demo/rows-scenarios.js`,
  `demo/translate-showcase.js` + `demo/translate-showcase.template.html`,
  `demo/fork-stress.js`, `tests/unit/hooks.test.ts` (comment only). **Guards
  UNMOVED:** the
  runtime-vs-runtime growth guard (10×), the derived `2.5×` per-REGION pins,
  the rows census / fan-out (the marker falsifier) and `warningsMain === 0`.

### 10.10.x — RESTORE-REFUSES-NOT-EMPTIES (2026-11-23)

- **DECIDED: a condensed-base restore that cannot complete REFUSES before the
  eviction and keeps the graph; the swallow is gone.** The recorded defect
  (`docs/defects.md` **RESTORE-SEAM-STRIP-MISS-TOTAL-LOSS** (b), FIXED) was
  measured on the canonical host recipe: `_restoreBase` evicted every pre-base
  node **before** it knew the snapshot could be re-seeded, and `replay()`'s
  base branch wrapped the call in a bare `catch {}` — so a failure left
  **`allNodes() === 0`, `replay().status === 'applied'`, and zero
  diagnostics**. Silent total graph loss on a documented-legal shape.
- **DECIDED: the preflight is DATA-ONLY, and that is a contract, not an
  optimisation.** It runs `loadState` plus `_baseSnapshotRefusal` (node-id
  uniqueness across the shipped entries; census membership for every
  `doc.defPrototypes` `nodeId`) BEFORE `drainPendingDestroy` and the eviction
  loops. It may not construct: `new Node` calls `registerNode`, so a scratch
  build before the eviction would clobber `scope.byId` for a colliding id and
  mis-resolve family parents — **a mutating preflight is not a preflight.**
  One exemption is itself contract: the template id may appear once among the
  content ids, because `condense()`'s census IS `allNodes()` (the root ships in
  `content` by construction on every healthy condense).
- **DECIDED: `'no-op'` is the refused-restore status, and no vocabulary is
  added.** `_restoreBase` returns whether the graph was RESTORED; `replay()`
  maps a refusal to `report('no-op', dirtied)` and **stops there** — the
  post-base journal entries are NOT re-applied, because a refused base leaves
  the graph at its PRE-base state and re-applying them is a double apply
  (rows-mint is not idempotent). Exactly one diagnostic per refusal
  (`restore-refused-invalid-snapshot:` / `restore-failed:`), never both.
- **The defect row's stated mechanism was FALSE and is corrected in place.**
  The row claimed `serializeSlice`'s C2 strip is keyed on the derived `state`
  and therefore ships a seam-wired def-root's anchor; the code keys on
  **registry-census membership** (`prototypeInstances.has(kid)`), so the strip
  works and `reRegisterDefPrototypes` passes. The measured chain is a
  **duplicated seed**: the seam flip makes the def-root derive `'in-tree'`, a
  host following the pinned `state !== 'prototype'` registration filter
  registers it, the node is then in **both** `allNodes()` and the def-prototype
  registry, and `condense()`'s census is a **plain concat with no dedupe** —
  measured content ids `[node-1, node-2, node-3, node-4, node-5, node-4,
  node-3]`, so `reconcileParentTargets` → `Link.addAnchor` throws
  `LinkConfigError: unique-order` after the eviction. That producer defect is
  re-filed OPEN as **`CONDENSE-CENSUS-NO-DEDUPE`** and is the next unit; the
  swallow fixed here is what made it fatal.
- **Residuals, accepted and named:** a post-eviction throw the data preflight
  cannot foresee (the post-seed `state === 'prototype'` tripwire — unreachable
  today — and any construction/rows-mint failure) is **loud-but-empty** rather
  than loud-and-kept; closing it needs the recipe to seed into a scratch scope,
  a contract change. A base marker with no `snapshot` now also reports
  `'no-op'` and skips the post-base re-applies.
- **Encoding:** `docs/decisions.md` **`RESTORE-REFUSES-NOT-EMPTIES`**;
  `docs/defects.md` (the corrected FIXED row + the new OPEN
  `CONDENSE-CENSUS-NO-DEDUPE`); `docs/specs/undo-redo-report.md` **U19**
  (re-specified); `docs/specs/serialize.md` (the C2 clause, corrected to
  census membership); `docs/skills/designing-pages.md` §5.4 limit 6 + §11;
  `docs/releases.md` 0.6.0 item (10); code `src/core/supervisor.ts`
  (`_restoreBase` step 0b + `_baseSnapshotRefusal` + `replay`'s base branch);
  red set `tests/e2e/restore-refusal.test.ts` (RR-1 defect, RR-2 control).
  **Trio:** `npm test` phase A 1502/1502 + phase B 14/14, `npm run typecheck`
  clean, `npm run demo:smoke` exit 0 (growth guard inside bound).

### 10.10.x — CSS-STYLE-STATE-BOUNDARY (2026-12-01)

- **DECIDED: `node.css.style` is ALWAYS CSS text, and the css STATE boundary
  is the single normaliser.** `Node.compileLocal`'s css merge (`src/core/node.ts`,
  the sole writer of `pass1`) runs the total `normalizeStyleValue` from the
  leaf `src/core/style.ts`; translate is ONE early writer, not the only one.
  Every writer crosses the boundary (constructor seed, `addLayer`, `applySlice`,
  `layer-apply`/`rows-mint`, `clone`, `removeLayer`, every `loadState`
  consumer). Declared domain: `string | plain object of string|number|boolean`;
  a string is byte-identical; unrepresentable values (null/array/function/
  nested/`null`-prototype/throwing `toString`) land `''` + one
  `css-style-value-invalid` warn naming the node and offending keys, **never a
  throw**. The slice LAYER may keep the raw object while state holds text;
  `{}` → `''` is EMPTY-OWNER-harmonised with authored `{}`; `--x` custom
  properties are preserved (`parseStyle`, added to F7); the adapters stay pure
  consumers (a raw object there is a contract violation, JSON-baked by
  `bakeValue`, never normalised).
- **Encoding:** contract + red set (R1–R17, 25 cases green) + trio + residuals:
  `docs/specs/an51-css-style-object-review.md` §"LANDED 2026-12-01" +
  §"LANDING-REVIEW CLOSURE". Decision row `docs/decisions.md`
  **`CSS-STYLE-STATE-BOUNDARY`** (D3 EXTENDED); the defect rows FIXED in
  `docs/defects.md` (`CSS-STYLE-OBJECT-STATE-BOUNDARY`, plus the closure's
  `CSS-STYLE-EMIT-FALLBACK-UNNORMALISED` and `LEGACY-CSSVALUE-THROW-UNCONTAINED`)
  and the PARKED `CSS-STYLE-MODE-APPEND` (`docs/pending.md`). Version class
  `X.X.Y` → **cut as `0.6.2` (TAGGED, PUBLISH OWED: `package.json` is `0.6.2`,
  the release commit is tagged `v0.6.2`, the `docs/releases.md` row exists and its
  registry cells read NOT PUBLISHED — the publish stopped at `EOTP` (2FA auth-and-writes; `npm whoami` is green) on 2026-12-01).**
- **DECIDED (landing-review closure, 2026-12-01):** the class of un-normalised
  payload fallbacks is CLOSED — the emit-side arms `render-helpers.ts:983`
  (def-ROOT), `:1077` (def-CHILD), `:1131` (nested seam `'type'`), `:1384`
  (SED-1) and `:1485` (path-emit) all normalise `style`, and the legacy
  bridge's TWO divergent pre-serialisers (`cssValue`, `nodeDataFrom`'s style
  write) are DELETED, so `Node.compileLocal` is the ONLY style normaliser.
  R9's comment/scope is corrected (it pins the TOP-LEVEL `:1384` arm, not the
  nested `:1131` arm — that one is pinned by R15d); the cost sentence now says
  `typeof` per NON-STRING style plus a bounded per-compile re-serialisation
  for object-authored styles (≈+30% on the review's 2000-node × 5-compile
  probe; no memoisation — an invalidation hazard for in-place layer edits);
  the "moved VERBATIM" claim is corrected (the `--` guards came with site 5,
  and `kebabKey('--x')` was already `'--x'` — the `-x` corruption was the READ
  side `camelKey`).

### 10.10.x — STATE-MEMO-STRUCTURAL-EPOCH (2026-12-06)

- **DECIDED: `Node.state` / `Node.pathKey` are memoized per node per
  module-global structural epoch, and the getter still returns the uncached
  walk's value.** A leaf `src/core/state-cache.ts` (types-only imports — no
  cycle) holds the monotonic `epoch`, object-identity `WeakMap` entries
  `{epoch, value}`, hit/miss/bump counters and a verification switch
  (`PP_STATE_CACHE_VERIFY=1` at module load; `setStateCacheVerification` for
  tests). `get state()` keeps `destroyed` first (terminal, never memoized),
  then serves the epoch-equal entry or computes the existing `stateFrom` walk
  and stores it; `get pathKey()` is the same shape and **getter-only** — the
  write-back is unsound because `pathKeyFrom` is start-dependent on a cyclic
  parent chain. `stateFrom`/`pathKeyFrom` are unchanged; the `state` in-walk
  write-back stays the measured v1.1 option.
- **The closed bump list (bump BEFORE the write; double bumps harmless):**
  `Link.addAnchor` / `Link.removeAnchor` / `Link.destroy`, `detachNodeSafe`,
  `Node.orphan`, `reconcileParentTargets`, `Node.markDestroyed`,
  `finalizeDestroyed`. NOT bumped: content/props/css/handlers/hooks writes,
  `markDirty`/`markRemote`/`markPass2`/`scheduleSweep`, `Link.setOrder`,
  pipeline applies, reads. An out-of-contract host structural write is
  undefined and may read stale. The list is enforced by the verification
  recount-on-hit and the SC-13 `srcSites()` guard over `src/**`.
- **Encoding:** contract + red set (SC-1…SC-16, 16/16) + trio + the
  `PP_STATE_CACHE_VERIFY=1` rerun: `docs/specs/state-memo.md` §5/§7. Decision
  row `docs/decisions.md` **`STATE-MEMO-STRUCTURAL-EPOCH`** (contract by
  reference, never restated there); the defect row
  `D33-STATE-RESOLUTION-UNCACHED` is FIXED; the `docs/pending.md` D-33 item is
  LANDED. Version class `X.X.Y` (`0.7.1`) iff `src/index.ts` gains nothing —
  **no cut in this pass** (`package.json` stays `0.7.0`). Naive-policy
  correction recorded in the decision row: SC-4/SC-9 do not discriminate
  against a bump-only `Link.addAnchor` policy (the re-home and the slot attach
  both call it; the clone is cold); SC-5/SC-6 do.

### 10.10.x — PASS1-FRESHNESS-MEMO (2026-12-07)

- **DECIDED: `Node.compileLocal()` is a no-op while the node's `layers` array
  is element-identical to the snapshot its current `pass1` was merged from.**
  `pass1` is a pure function of the frozen `base` + the ordered `layers`, so
  the snapshot (`pass1From`, taken at the end of every merge) is a sound
  freshness key: push / splice / filter-reassignment / index replacement /
  whole-array reset all change length or element identity. **In-place
  mutation of an already-merged layer object is forbidden** by the contract —
  add or replace the layer instead (audited: no `src/**` site does it, and
  `layers` is read-only outside `node.ts`). `base` is `readonly` +
  `Object.freeze` and never reassigned; its nested records are treated as
  immutable.
- **Why:** `compile(slice)` calls `compileLocal()` on EVERY slice member, and
  the focused slice is the dirty node plus its ancestor chain
  (`focusedSliceFor`), so a one-node write re-merged the whole ancestor chain's
  pass-1 (13-14 nodes at d8-d12). The ancestors are CONTEXT (resolution +
  path construction), not recompute targets.
- **Not a pass-2 cache:** resolution, bindings, `pathKey`, seam
  materialization and the family (`children`) walk are NOT memoized — a
  changed provider, a moved child or a structural edit still re-derives. R2
  (dirty-set coalescing) stays PARKED.
- **Encoding:** contract + red set (PF-1…PF-9, 9/9) + trio:
  `docs/specs/pass1-freshness.md`; measurements
  `docs/probes/pass1-freshness-2026-12-07.md` (the new incremental ClientAPI
  battery `scripts/measure-incremental-apply.mjs`); decision row
  `docs/decisions.md` **`PASS1-FRESHNESS-MEMO`**; defect row
  `docs/defects.md` `PASS1-ANCESTOR-REMERGE` FIXED. **Honest result:** the
  redundant re-merge is gone (existing-node re-merges 6-25 → 1 per dirty node;
  d9 build leg 12,802 → 511) and the d9 build leg is ~6.5% faster, but the end-to-end win is small
  the noise band — pass-1 merging was never the bottleneck. Version class
  `X.X.Y`; **no cut in this pass** (`package.json` stays `0.7.1`).

### 10.10.x — AFTER-COMPILE-NO-MUTATION-GUARANTEE (2026-12-07)

- **DECIDED (owner ruling): running `after-compile` is supported; relying on a
  MUTATION from it being visible to another dirty node's compile in the SAME
  pass-2 flush is not.** The phase keeps its documented slot and ordering
  (after `compile(slice)`, before the tick's events, `after-render` after the
  events — `docs/specs/handlers.md` §4/H-H10). A body may still call
  `ctx.clientAPI.apply`; the write is journaled/applied and its pass-2 effects
  land in a **subsequent** flush. Whether a later dirty node in the *same*
  flush observes it is implementation detail: today the per-dirty loop
  (`supervisor.ts:861-940`) may expose it, a coalesced/union flush would not.
  Pre-render host work belongs in `before-compile` or the op; the T7
  populate-descendants pattern is "mutate now, render on the next flush".
  Not enforced today (no rejection/warn) — containment is a separate decision.
- **Consequence for R2:** gate S5 and the mutation half of S7 are withdrawn as
  parity blockers; the acceptance cases R2-S6/S8 are re-scoped to the
  documented non-guarantee + robustness. The remaining gating set is S1/S2
  (emitted set), S3/S4 (resolution order/determinism), S6 (placement-skip phase
  halves), S8 (warning scoping).
- **Encoding:** owning spec note `docs/specs/handlers.md` §4; decision row
  `docs/decisions.md` **`AFTER-COMPILE-NO-MUTATION-GUARANTEE`**; author rule
  `docs/skills/designing-pages.md` §6; R2 gate record §2.1/§8 + the 2026-12-07
  addendum; `docs/pending.md` R2 row. **No code change.**

### 10.10.x — PLACEMENT-SKIP-IS-NOT-AN-UPDATE (2026-12-07)

- **DECIDED (owner ruling): a node whose pass-2 update is aborted by the placement
  silent-abort predicate is NOT updated in that tick — so it must not render and
  must not fire any phase.** Required: no state regeneration, no
  `pass2States`/`resolvedStates`/`__setResolved` write (including when the node
  appears as a context member of another focus's slice), no re-emit, no
  `state`/`diagnostic` events, no `after-compile`, **no `after-render`**.
- **Also pinned:** the skip is **reason-aware** (only when the placement trigger
  is the node's ONLY pending dirty reason — `pendingTriggers` alone cannot tell);
  relevance is evaluated against the **pre-flush** `resolvedStates` snapshot.
- **Current gap (OPEN defect `PLACEMENT-SKIP-STILL-RENDERS`):** the supervisor
  still stores every grouped slice member (context refresh → re-emit) and runs
  `after-render` over the original dirty list. Fix shape: pre-compute the skip
  set, consume all triggers up front, add a non-placement reason set in
  `markPass2`, drop skip ids from `grouped` before storing, exclude them from
  `after-render`. No public API; `X.X.Y`; post-0.7.2.
- **Encoding:** decision `docs/decisions.md` **`PLACEMENT-SKIP-IS-NOT-AN-UPDATE`**;
  defect row `docs/defects.md` `PLACEMENT-SKIP-STILL-RENDERS`; R2 gate record §2.1
  S6 + §2.2; `docs/pending.md` R2 row. **No code change in this pass.**

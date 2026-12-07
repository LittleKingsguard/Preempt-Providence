# Provident-Electron → Preempt-Providence Issue Handoff

This is the issue-handoff document (AGENTS.md item 7): the finished catalogue
of requirement gaps / defects discovered while consuming `provident-ssr` as an
Electron/MCP host. Each row is an issue candidate for the ORIGINAL project
(`Preempt-Providence`, adjacent folder). This repo does NOT fix the package —
the fix shapes below are upstream-owned.

Full catalogue: `docs/defects.md` (this file is the handoff assembly; defects.md
is the living tracker). Where relevant, "consumer workaround" = what
Provident-Electron does today so the gap is not blocking.

> **✎ SCOPE NOTE 2026-09-23 (doc housekeeping):** `docs/defects.md` is cited
> **BY ROW NAME** throughout this file and never by line — the tracker is
> re-ordered every pass and its line numbers drift (the 2026-09-23 pass re-homed
> nine closed/superseded rows out of its OPEN table into the labelled
> `## MOVED OUT OF OPEN 2026-09-23` block). The rows below that were the
> **upstream fix shapes for this handoff's REQ-GAP items** are recorded in
> `docs/defects.md`'s FIXED / ARCHIVED sections.

---

## Issue 1 — REQ-GAP-1: inline handler bodies default to MODERN; the legacy `(event, context)` stub is not the synthetic-event default

- **Observed symptom**: A handler authored as an inline `handlers: [...]` body
  in the legacy `(event, context)` convention ran with WRONG argument order on
  `Supervisor.dispatchEvent` — the body received the HandlerContext as its
  `event` param, so `context.clientAPI` was undefined and the body threw
  (contained). The Phase B contract (ssr-synthetic-event.md §2.3) says the
  synthetic event runs "the engine stub (`event.value = args[0]`, `event.type =
  event`)" — an MCP/Electron host cannot rely on that for inline-authored
  handlers.
- **Reproduction**: `translateLegacy({template:{root:{type:'div',handlers:[
  {name:'x', event:'click', body:'function(event,context){…}'}]}}})` → dispatch
  with args. The body's `event` is the scoped HandlerContext, `context` is
  undefined unless `format:'legacy'` is authored.
- **Suspected root cause**: translate.ts FORMAT MARKER — inline `handlers`
  bodies default to `'modern'` (unwrapped, `(ctx, ...args)`); the legacy
  `(event, context)` wrapper is installed ONLY for the seam/component-binding
  form (`target:'handlers.<event>` + `{name, body}` value, seam default legacy)
  or an explicit `format: 'legacy'`.
- **Proposed fix shape (upstream)**: (a) document the split explicitly in
  ssr-synthetic-event.md + handlers.md (inline default = modern; the legacy
  stub is the wrapped-handler path only); (b) OR expose a handler introspection
  helper (`handler.format` / `sourceBody` already exist) so a host can detect
  the convention before dispatching.
- **Consumer workaround**: demo bodies authored in the modern `(ctx, value)`
  convention (the upstream feature-showcase precedent).

## Issue 2 — REQ-GAP-2: runtime lookup is nodeId/wire-scoped; css.id is a render attribute only

- **Observed symptom**: `context.tree.getNode('counter')` returned undefined and
  `clientAPI.apply('counter', …)` rejected (`unknown-node`) — 'counter' is an
  authored css.id, not the minted nodeId. The Phase B "ergonomic css.id → node"
  targeting (ssr-synthetic-event.md §2.2) is therefore HOST-side today; a
  handler body cannot reach a sibling by css.id.
- **Reproduction**: any handler body doing `ctx.tree.getNode(<cssId>)` /
  `clientAPI.apply(<cssId>, …)`.
- **Suspected root cause**: `Supervisor.getNode` / `ClientAPI.apply` /
  `dispatchEvent` resolve the minted nodeId/wire only; css.id never enters the
  runtime lookup surface.
- **Proposed fix shape (upstream)**: add a documented lookup on the public
  surface (`Supervisor.findByCssId(id)` or a generic `findNode(predicate)`) +
  pin in ssr-synthetic-event.md that the css.id→node mapping is host-side.
- **Consumer workaround**: the renderer Runtime's target resolver maps css.id →
  nodeId (both vocabularies accepted by `provident.dispatch`).

## Issue 3 — REQ-GAP-3: two "id" vocabularies + an auto-mint collide in emitted HTML

- **Observed symptom**: `node.props.id` is auto-minted to `preempt-node-<id>`
  when absent (node.ts `ensureAutoIds`); both `props.id` and an authored
  `css.id` emit as the same rendered `id` attribute. An agent reading rendered
  HTML cannot tell which id a dispatch target should use; `props.id` (demo
  targeting) and `css.id` (Phase B ergonomic vocabulary) are different
  concepts with no canonical "the rendered id".
- **Reproduction**: render any node with an authored css.id and no props.id;
  the emitted `id` attribute is the auto-mint, and an authored props.id on
  another node collides with a css.id-only reader's expectation.
- **Suspected root cause**: two independent id systems + an auto-mint fill.
- **Proposed fix shape (upstream)**: (a) document the auto-mint in
  translate.md/node.md; (b) consider a single DOM/SSR `data-node-id` attribute
  (would need a decision — the "no render change" Phase B pin applies);
  (c) a host-side listing helper is the minimum viable answer.
- **Consumer workaround**: `provident.list_targets` reports nodeId + cssId +
  propsId per node.

## Issue 4 — REQ-GAP-4: `Supervisor.dispatchEvent` returns no apply/dirtied info; the host derives it from the journal

- **Observed symptom**: For the Phase C `{results, dirtied}` shape, the host
  must diff the unbounded `journal` (no "since X" query) to learn what a
  dispatch mutated. `requestId` idempotency is entirely host-side (the
  `dispatchingEvents` guard is per-dispatch reentrancy only).
- **Reproduction**: two separate `dispatchEvent` calls with the same logical
  request re-fire (no cross-call idempotency); `dirtied` is not returned.
- **Suspected root cause**: Phase A pins dispatch as a trigger with no apply
  reporting.
- **Proposed fix shape (upstream)**: when Phase C lands, pin the `{results,
  dirtied}` derivation (journal-snapshot vs `takePass2States`) and whether
  idempotency is engine or host concern; document the recommended host pattern
  in ssr-synthetic-event.md §3.
- **Consumer workaround**: the renderer Runtime implements requestId dedup +
  journal-derived dirtied.

## Issue 5 — REQ-GAP-5: dispatch never re-renders; the re-emit loop is host-built boilerplate

- **Observed symptom**: Documented (Phase A: never flush/emit) but there is no
  one-call convenience for a non-DOM host wanting "dispatch → flush →
  re-render → observe". Every MCP host re-implements the render() loop
  (emitElements → diffMinimal → applyOps on both adapters).
- **Reproduction**: any non-DOM host calling `dispatchEvent` then expecting the
  HTML to reflect the mutation (it does not until the host re-emits).
- **Suspected root cause**: no host-facing runtime helper exists.
- **Proposed fix shape (upstream)**: extract/publish the canonical
  "producing-process render loop" as a documented host utility (or a future
  companion package); pin the re-emit-on-demand contract in ssr-synthetic-event.md
  §2.4.
- **Consumer workaround**: the renderer Runtime's `render()` after each flush.

## Issue 6 — REQ-GAP-6: `DomAdapter` requires a DOM at construction

- **Observed symptom**: `new DomAdapter(mount)` throws when `document` is
  undefined (adapters.ts). The Electron MAIN process is not a DOM, so the full
  synthetic-event + rendered-HTML MCP surface must live in the renderer; the
  IPC bridge is mandatory.
- **Reproduction**: construct `DomAdapter` in a Node/Electron-main context.
- **Suspected root cause**: designed browser-only (correct).
- **Proposed fix shape (upstream)**: document the constraint in
  adapters.md/serialize.md ("non-DOM hosts must use SSRFragmentAdapter +
  producing-process graph").
- **Consumer workaround**: graph + DomAdapter in the renderer; MCP server in
  main; IPC bridge (this repo's architecture).

## Issue 7 — REQ-GAP-7: strict CSP silently skips function-STRING handler bodies

- **Observed symptom**: Under a strict `script-src 'self'` CSP, every
  function-STRING handler body is SILENTLY SKIPPED at translate — the node
  compiles with `handlers: []`, `dispatchEvent` returns `[]`, the page renders
  dead. No error surfaces to the host (the translate warning is contained).
- **Reproduction**: load a provident-ssr page (data-only envelope with string
  bodies) in a CSP-enforced document without `'unsafe-eval'`; dispatch any
  event.
- **Suspected root cause**: `instantiateHandlerBody` uses `new Function` at
  translate (translate.ts); CSP blocks eval and the error is caught + skipped
  (`handler-body-invalid` warn).
- **Proposed fix shape (upstream)**: (a) document in translate.md/handlers.md
  that function-SOURCE bodies require eval / are CSP-incompatible without
  `'unsafe-eval'`; (b) surface skipped handlers programmatically (the
  `TranslatedTree.warnings` exists — pin that hosts must read it to detect
  silently skipped handlers).
- **Consumer workaround**: the renderer CSP allows `'unsafe-eval'` (trusted app
  data). The app's Runtime could also read `translateLegacy` warnings and
  surface them through MCP — a future nicety (next-steps item).

---

## Issue 8 — RP-6 (2026-12-06): the incremental mint path carries no component binding

> **✎ LANDED 2026-12-06 (upstream).** The engine half shipped: the journaled
> `component-bind` op + the extracted pure planner (`src/core/bindings.ts`) —
> `docs/specs/component-bind.md` (RP6-R1..R17, 20/20; trio green),
> `docs/decisions.md` `COMPONENT-BIND-INCREMENTAL`, `docs/defects.md`
> `RP-6-COMPONENT-BINDING-NOT-CARRIED` (upstream LANDED / downstream OPEN).
> The analysis below is the FILED, PRE-LANDING reading; its "no component
> analogue" statements are historical. **Still open (downstream):** map
> `component` in `flatNodes` into the op, provider-target validation,
> `SsrHost.mirrorForest` parity, the downstream proof row, and the interim
> refuse-by-name rule.

- **Observed symptom.** A host that applies a render forest incrementally (the
  downstream foundation pipeline, `D-483`) drops every forest node's
  `component` binding. The nodes mint and render, but the provider/consumer
  edge is never created, so the consumer's derived value/class is absent. The
  drop is silent: no refusal, no warn, and the apply still reports the revision
  as applied. The downstream strips the field in two places —
  `src/renderer/render-pipeline.ts` and the main twin `src/main/ssr-host.ts`
  (`flatNodes`: `const { children, component, ...rest } = node`).
- **Reproduction.** Author a pane/stage forest node carrying a **valid** legacy
  binding — `component: { reference: '<def>', target: 'type' }`, or
  `{ reference: 'theme', value: 'dark', target: 'props.mode' }` — and apply it
  through the incremental path (`layer-apply` + `move` + `destroy`). The node
  is minted and addressable; its component edge is not. **Do not use
  `{ target: 'zone-format' }`:** K3 requires a non-empty `reference`, and
  `target` is a local injection path, not a component name, so that shape is
  vacuous and creates nothing. The static path works because
  `Runtime.contribute` merges the forest into the authored envelope and runs
  `translateLegacy`, which plans the bindings.
- **The resolvability constraint (gate finding).** Resolution is path-scoped
  (self → descendants → path ancestors); a provider in a *sibling* pane cannot
  resolve, with or without the op (`resolve.ts:205-248`, `:279-302`). The
  acceptance row must pin a resolvable topology and assert **after** the
  downstream `move`s.
- **Suspected root cause.** `translateLegacy` is the only path that turns a
  legacy `component` value into anchors: `translateNodeData` calls
  `planBindings` + `applyPlans` (`src/core/bindings.ts`, since the 2026-12-06
  extraction) to
  create the source/target/duplex anchors on the per-name component Link
  (`hub.linkFor(reference, 'component')`). The incremental applier uses
  `layer-apply` (`src/core/ops.ts:170`), whose mint is `new Node(NodeBaseData)`
  family children only; an `anchors` field is rejected
  (`layer-apply-anchors-rejected`) and `NodeBaseData` has no `component` member
  (`src/core/types.ts:345`). A `component` passed through would land inertly in
  `node.base` — never an anchor, and never reverse-emitted (`nodeToLegacy`
  whitelists base members). `layer-apply`'s `decls` can materialize anchors on
  the TARGET node (`materializeAnchors` → `addAnchor`), but not on the minted
  children, and a decl carries no provider value.
- **The parity, stated precisely.** Authored *placement* links are also created
  at translate time. What placements additionally have is an apply-time op,
  `placement-attach` (`src/core/ops.ts:125`), which mints/ensures
  `content`/`container` anchors on live nodes. No component analogue exists in
  the op union (`state-slice` / `destroy` / `layer-apply` / `attach` / `detach`
  / `move` / `clone-instance` / `placement-attach` / `rows-mint` /
  `rows-clear`). **So the gap is in the incremental MINT path, not in
  resolution:** once anchors exist, component resolution runs in compile
  (pass 1/2) like any binding. Moving the binding plan out of translate is not
  the fix; an incremental bind op is.
- **Correction to the filed analysis.** There is no `createBindingAnchors`
  symbol in the tree. The anchor-creating function is `applyPlans`
  (`src/core/bindings.ts`); `planBindings` builds the plans. The
  fix must reuse THAT pair, because the plan also owns target classification
  (`classifyTarget`), `bindings.<ref>` derived synthesis, def-prototype minting
  (`mintDefPrototypes`) and handler-def registration — none of which a bare
  `addAnchor` call reproduces.
- **Proposed fix shape (upstream).** (1) An incremental op that mints nodes
  with per-node `component`/binding declarations, or a public live-node API for
  adding source/target/duplex component anchors, reusing `planBindings` +
  `applyPlans`. (2) Pipeline mapping of `component` into that op, with
  provider-target and component-link validation. (3) Parity in the main SSR
  twin (`SsrHost.mirrorForest`), which uses the same `flatNodes`. (4) A row
  proving a component-bound pane forest applies incrementally and resolves its
  derived class/value. Until then the downstream should refuse a
  component-bearing forest by name rather than silently mint without it.
- **Record.** Downstream `Provident-Electron`
  `strata/records/module-render-surface.md` (`RP-6`); upstream OPEN row
  `RP-6-COMPONENT-BINDING-NOT-CARRIED` in `docs/defects.md`; pending feature
  request in `docs/pending.md`. **Gate 2026-12-06 (three-agent, AGENTS.md item
  9): PROCEED-AS-RESHAPED** — `docs/specs/rp6-component-binding-review.md`. The
  reshaped v1 is a post-mint, journaled `component-bind` op over an extracted
  **pure** planner, landing anchors + the synthesized `derived` as one
  removable layer; non-seam/handler targets only; never mint runtime def
  prototypes (allow only an authored-prepared reference); exact-inverse undo;
  atomic pre-flight; mint-side consumer walk; runtime-only until promotion.
  **Owner Q1 decides:** implement if D-483 needs incremental binding creation,
  otherwise PARK and refuse component-bearing forests by name.

## Issue 9 — D-33 (2026-12-06): `Node.state` is uncached; `stateFrom` re-walks the parent chain per read

- **Observed symptom.** A 206-node graph with 41 dirtied nodes and a depth of
  6-10 spends **53 ms in `stateFrom`** on one click (downstream CPU profile),
  while the same switch through `provident.dispatch` is cheaper; the app's own
  work is 2-4 ms. This is the engine's tree-state resolution, re-derived on
  every read.
- **Reproduction.** Downstream: a CDP press on the demo's `#inc` profiled
  **79.29 ms of `stateFrom` self time**; the host half (one whole-graph census
  per listed node) was fixed at `D-491`, after which the same click measures
  **1.13 ms**. The downstream's `element.click()` reproducer does **not**
  dispatch `pointerdown`, so its 53 ms is the engine's render path, not the
  host census; a real human press pays both.
- **Suspected root cause.** `src/core/node.ts:623-647`: `get state()` calls
  `stateChildAnchor()` (an `anchors` scan) and `stateFrom(child, 0, new Set())`
  — a fresh `Set` and a full parent-chain walk on every read. `isInTree` is
  `state === 'in-tree'`, so each separate read re-walks. The readers are the
  dispatch paths (`supervisor.ts:538`, `:612`, `:1623`, `:2028`), the compile
  pass (`node.ts:1172`, `:1338`, `:1596`), the emit liveness filter
  (`render-helpers.ts:544-547`) and `get pathKey()`'s terminal read
  (`node.ts:741`). **`diffMinimal` does not read it** (`render.ts:56-96`).
  There is no memoization in `0.7.0`. **Gate corrections (2026-12-06):**
  `serializeNode` hard-codes `state: 'in-tree'` (`serialize.ts:145`), so a
  serialize-based parity test is vacuous; `Node.destroy()` does not set
  `destroyed` — the flag is written only at `node.ts:980` (`markDestroyed`) and
  `registry.ts:405` (`finalizeDestroyed`); and `pathKeyFrom` (30.5 ms vs
  `stateFrom` 74.4 ms on the engine's d12 profile) is a second uncached
  O(depth) walk under the same inputs.
- **The invalidation trap any cache must cover.** The state depends on the
  ancestor chain, and not every state-affecting mutation goes through
  `addAnchor`: `reconcileParentTargets` (`node.ts:2113-2146`) **directly**
  rewrites `pa.target` and re-homes the child anchor onto another `Link` (no
  add/remove event), and `destroy`/`Link.destroy` dissolve child edges. An
  epoch bumped only in `addAnchor`/`removeAnchor` would serve stale states
  after a seed/reparent.
- **Proposed fix shape (upstream).** A **module-global structural epoch** + a
  leaf-module `WeakMap` memo for **both** `Node.state` and `Node.pathKey`.
  `get state()` keeps `destroyed` first, then returns the cached value when
  `entry.epoch === epoch`. Eight audited bump sites (bump before the write):
  `Link.addAnchor`/`removeAnchor`/`destroy`, `detachNodeSafe`, `Node.orphan`,
  `reconcileParentTargets`, `Node.markDestroyed`, `finalizeDestroyed` — **not**
  content/props/css/handlers writes, dirty turns or pipeline applies.
  `pathKey` is **getter-only** (a write-back is unsound on a cyclic parent
  chain); the `state` in-walk write-back is a measured v1.1. The one-pass
  resolver is **rejected** (compile materializes seams mid-slice). Enforcement:
  `PP_STATE_CACHE_VERIFY=1` recount-on-hit + a `srcSites()` source-scan guard
  over the five raw-write patterns. The contract amendments (`contract.md:208`,
  `node.md:156/214/291/420`) land in the same pass. The app-side lever (node
  count/depth) is the downstream's.
- **Record.** Downstream `Provident-Electron`
  `strata/records/module-render-surface.md` §"The state-resolution hot path"
  (`D-33`; host half `D-491`); upstream OPEN row
  `D33-STATE-RESOLUTION-UNCACHED` in `docs/defects.md`; pending performance
  item in `docs/pending.md`. **Gate 2026-12-06 (three-agent, item 9):
  PROCEED-AS-RESHAPED** — `docs/specs/d33-state-memoization-review.md`; version
  `0.7.1` (`X.X.Y`) iff `src/index.ts` gains nothing. The reshaped v1 is
  narrower than the filed wording; see the review's §4 and Q1-Q8.

## Handoff mechanics

- The upstream project receives these as issues (symptom / reproduction / root
  cause / proposed fix shape above). File them against
  `github.com/LittleKingsguard/Preempt-Providence` (or the project's chosen
  tracker).
- None of these require a behavior change in THIS repo to unblock; the consumer
  workarounds are in place.
- Environment-only findings (Node 18 vs Electron 43 tooling, ESM-main CJS
  requirement, MCP SDK stateless-HTTP wiring) are NOT package defects — they are
  recorded in `docs/decisions.md` / `docs/pending.md` for this repo's own
  maintenance.

## Verified state (the workarounds ARE proven)

- Unit: `tests/runtime.test.ts` (7) — green.
- MCP e2e (both transports, standalone server): `tests/mcp-stdio-e2e.test.mjs`
  — green (all four tools over stdio AND Streamable HTTP).
- Real-Electron e2e: MCP client → HTTP → IPC → renderer graph — dispatch on
  `inc` mutates the graph + re-renders (live DOM + SSR), `dirtied` reported,
  `requestId` dedup works, `event.value` echo works.
- Trio (this repo's gate): **✎ REFRESHED 2026-09-23** — `npm test` is now **two
  sequential Vitest phases** (see AGENTS.md item 4): phase A **1430 passed / 0
  failed (81 files)**, phase B **13 passed (2 files)**, exit 0; `npm run
  typecheck` clean; `npm run build` clean. `npm run demo:smoke` is **GREEN**
  (exit 0, 34 guard entries, 0 failures) — the failing cross-family tripwire was
  retired in favour of the runtime-vs-runtime growth guard
  (`docs/decisions.md` `RUNTIME-FORK-GROWTH-GUARD`). **The readings above in this
  section are historical and are kept as the workaround-proof record.**
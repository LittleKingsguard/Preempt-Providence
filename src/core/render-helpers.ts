import type { ForkPathKey, MinimalElement, RenderAdapter, RenderOp } from './render.js'
import { diffMinimal } from './render.js'
import type { Anchor, CompiledState, NodeRef } from './types.js'
import type { Node } from './node.js'
import { kebabKey } from './translate.js'
// AN-51 §5.5 — the total `css.style` normaliser for the seam's PAYLOAD
// fallback (the leaf module — this edge adds no cycle).
import { normalizeStyleValue } from './style.js'
import { defPrototypesFor, defRootPrototypeFor, DEFAULT_SCOPE } from './registry.js'
import type { GraphScope } from './registry.js'
import { providerValueFromLink } from './resolve.js'
import { encodeRuns, decodeRuns, isBodyEncoded, type BodyRun } from './body-runs.js'

/** D4/STL-1 — serialize one css.cssDef value (a `StyleNode[]` or a single
 *  StyleNode `{selector, styles}`) into RULE STRINGS `{selector}{kebab-case
 *  k: v; styles}`. A NESTED `styles` value (the media-query form
 *  `{'.a': {...}}`) serializes recursively as nested `{selector}{…}` blocks
 *  inside the outer rule. Non-array/non-object cssDef values (a stray string
 *  like `'.x{}'`) contribute no rules. */
export function cssDefRules(cssDef: unknown): string[] {
  const entries = Array.isArray(cssDef)
    ? cssDef
    : cssDef !== null && typeof cssDef === 'object'
      ? [cssDef]
      : []
  const out: string[] = []
  for (const raw of entries) {
    if (raw === null || typeof raw !== 'object') continue
    const entry = raw as { selector?: unknown; styles?: unknown }
    const sel = typeof entry.selector === 'string' ? entry.selector : ''
    const styles = entry.styles
    if (styles === null || typeof styles !== 'object' || Array.isArray(styles)) continue
    out.push(`${sel}{${ruleBody(styles as Record<string, unknown>)}}`)
  }
  return out
}

/** STL-1 — the rule body: scalar entries serialize kebab-case `k: v;` (the
 *  outer rule's form); a NESTED value serializes recursively as
 *  `{selector}{k:v;…}` blocks (the media-query form, no outer spacing). */
function ruleBody(styles: Record<string, unknown>, top = true): string {
  let scalars = ''
  let nested = ''
  for (const [k, v] of Object.entries(styles)) {
    if (v !== null && typeof v === 'object') {
      nested += `${k}{${ruleBody(v as Record<string, unknown>, false)}}`
    } else {
      scalars += top ? `${kebabKey(k)}: ${String(v)};` : `${kebabKey(k)}:${String(v)};`
    }
  }
  return scalars + nested
}

export interface MinimalElementSource {
  nodeId: string
  pathKey?: ForkPathKey
  type: string
  props?: Record<string, unknown>
  css?: Record<string, unknown>
  content?: unknown
  bodyRuns?: BodyRun[]
  children?: string[]
  forkKey?: ForkPathKey
}

export interface RenderTree {
  wire: string
  type: string
  props: Record<string, unknown>
  children: RenderTree[]
  forkKey?: ForkPathKey
}

/** Composite (NodeRef, forkKey) table key: bare `wire`, or `wire + '\x00' + forkKey`. */
export function wireKey(wire: NodeRef, forkKey?: ForkPathKey): string {
  return forkKey === undefined ? wire : `${wire}\x00${forkKey}`
}

/** NP5/NP9 (user DECIDED 2026-08-19 — JSON string encoding) — the
 *  OBJECT-EMISSION seam: a plain-OBJECT value reaching a string bake
 *  serializes as `JSON.stringify` (stable, lossless text) instead of
 *  `String()`'s literal `[object Object]`. Scalars and arrays keep the
 *  existing coercion (css:classes arrays are joined before this; ruleBody
 *  handles nested CSS objects recursively — never through this helper). */
export function bakeValue(v: unknown): string {
  if (v !== null && typeof v === 'object' && !Array.isArray(v)) return JSON.stringify(v)
  return String(v)
}

/** DEFECT #22 (2026-08-16) — the bare-wire prefix-scan counter: findEl's
 *  bare fallback iterates the whole store (O(n) per lookup) — composite-keyed
 *  path-states + bare append wires made the initial renders O(n²) (the
 *  Firefox-profiler findEl hotspot; the derived pages' apply ≈ 1.2s in the
 *  shim). The applyOps/treeFromOps O(1) bare indexes keep the count linear;
 *  this diagnostic pins the regression class deterministically (no timing). */
let findElScans = 0

export function findElScanCount(): number {
  return findElScans
}

/** ForkKey-aware element lookup: exact (wire, forkKey) match first, then —
 *  for a BARE wire (append/remove ops carry the arm wire without its
 *  forkKey, render.ts:57/71) — any element stored under `wireKey(wire, …)`
 *  (DEFECT #1 completion: fork arms reach the adapter's wires map under
 *  composite keys, so bare-wire ops must resolve them by prefix). */
export function findEl<P>(
  stores: Array<Map<string, P> | undefined>,
  wire: NodeRef,
  forkKey?: ForkPathKey,
): P | undefined {
  const exact = wireKey(wire, forkKey)
  for (const store of stores) {
    const hit = store?.get(exact)
    if (hit !== undefined) return hit
  }
  if (forkKey !== undefined) return undefined
  const prefix = `${wire}\x00`
  for (const store of stores) {
    if (!store) continue
    for (const [k, v] of store) {
      findElScans += 1
      if (k.startsWith(prefix)) return v
    }
  }
  return undefined
}

/** P3 §2.2 path-state test: identity = pathKey ALONE — `forkKey === pathKey`
 *  and the key carries NO arm-suffix grammar. The only other forkKey-bearing
 *  states are component fork arms, whose keys always contain `#f:`; placement
 *  pathKeys are `#`-free by the `placement-name-invalid`/`#`-check guards
 *  (§1.3). The root path-state ('root') and family-first path-states count. */
export function isPathState(s: { pathKey?: ForkPathKey; forkKey?: ForkPathKey }): boolean {
  return s.forkKey !== undefined && s.pathKey === s.forkKey && !s.pathKey.includes('#')
}

/** Wire scheme (§4.1): path-states emit on their pathKey wire (identity =
 *  pathKey alone); everything else emits on the nodeId wire (component fork
 *  arms get the `nodeId#<i>` suffix at emitOne). */
function pathWireOf(s: { nodeId: string; pathKey?: ForkPathKey; forkKey?: ForkPathKey }): string {
  return isPathState(s) ? s.pathKey! : s.nodeId
}

/** ENG-INLINE-ORDER — a `bodyRuns` array is "interleaving" (and must be
 *  encoded) when it has ≥2 runs OR any `{ child }` run. A single `{ text }`
 *  run NORMALIZES to the scalar `content` path (byte-identical, no encode). */
function isInterleaving(runs: BodyRun[] | undefined): boolean {
  if (!runs || runs.length === 0) return false
  if (runs.length > 1) return true
  return 'child' in runs[0]!
}

/** ENG-INLINE-ORDER — emit the run-encoded STRING as `props['text']` when
 *  interleaving is present; otherwise fall through to the scalar path. */
function emitTextProp(props: Record<string, unknown>, content: unknown, bodyRuns: BodyRun[] | undefined): void {
  if (isInterleaving(bodyRuns)) props['text'] = encodeRuns(bodyRuns!)
  else if (content !== undefined) props['text'] = content
}

/** BODYRUNS-DROP-DIAGNOSTICS §3 C3/C4 (W4, 0.5.1) — the emit-boundary
 *  diagnostic channel: `console.warn` ONLY (the `ops.ts:401` precedent; the K4
 *  `translated.warnings` array is a DIFFERENT seam and is never touched — the
 *  smoke's `warningsMain === 0` is that array). Never a throw (§3 C3), and the
 *  adapters stay pure silent consumers (NVA-3, `adapters.md:561`).
 *
 *  C4 — the REPETITION BOUND (hazard P2): `emitElements` runs once per render
 *  pass (a live editor renders per keystroke), so an unguarded diagnostic would
 *  re-print the same line every pass. The dedup set is MODULE-level and is
 *  NEVER cleared per pass (the per-`emitElements`-call set is REJECTED in §3 C4
 *  — it bounds only within a pass, which is exactly the per-keystroke hazard).
 *  It holds SIGNATURES only (short strings) — never element/node/run objects,
 *  so it retains no graph references (the `findElScans` module-state
 *  discipline). Signature = `` `${code}\u0000${elementWire}\u0000${value}` ``,
 *  where `value` is the run's authored-id value (or the literal `children` for
 *  the §3 C5 `text`-node clause). */
const emitDiagnosticSignatures = new Set<string>()

/** BODYRUNS-DROP-DIAGNOSTICS §3 C3 — one `console.warn` per diagnostic
 *  signature, message shape `[bodyruns] <code> at <elementWire>: <detail>`
 *  (the `translate.ts:227-232` precedent). Deterministic + contained: a repeat
 *  signature is silently suppressed (C4), never re-warned, never thrown. */
function warnBodyRunsDiagnostic(
  code: string,
  elementWire: string,
  value: string,
  detail: string,
): void {
  const signature = `${code}\u0000${elementWire}\u0000${value}`
  if (emitDiagnosticSignatures.has(signature)) return
  emitDiagnosticSignatures.add(signature)
  console.warn(`[bodyruns] ${code} at ${elementWire}: ${detail}`)
}

/** ENG-BODYRUNS-WIRE-REF (2026-08-31 — gate §3 approved shape) — a POST-EMIT
 *  pass that rewrites `bodyRuns` `{ child: <authoredId> }` runs to the child's
 *  MINTED WIRE, using the element's OWN final `childOrder` (the H2/order-
 *  faithful set — so a run can NEVER reference a non-child) + nodeById (a
 *  child's authored `props.id`) + the path-state nodeId lookup. Resolution
 *  (§3 C1, W4 = the C2 containment clamp): a ref that is ALREADY a child wire
 *  passes through unchanged; an authored-id ref naming one of the element's OWN
 *  children rewrites to that wire FIRST (the C2 precedence pin — the local map
 *  wins over the global index); a run whose only index resolution is a wire
 *  OUTSIDE `el.childOrder` is DROPPED, never rewritten to the foreign wire
 *  (defect N1); anything else is dropped — deterministic, never a throw. The
 *  drops/duplicates emit the §3 C3 diagnostic (C4-bounded). `base.bodyRuns` is
 *  NEVER mutated (round-trip idempotent — only the emitted `props['text']`
 *  string is rewritten). */
function resolveBodyRunsChildWires(
  el: MinimalElement,
  nodeById: Map<string, EmitNodeSource> | null,
  pathCtx?: PathEmitContext,
  authoredIdToWire?: Map<string, string>,
): void {
  const text = el.props['text']
  if (typeof text !== 'string' || !isBodyEncoded(text)) return
  const runs = decodeRuns(text)
  if (!runs.some((r) => 'child' in r)) return
  const childWires = new Set(el.childOrder)
  // authored props.id → child wire, first-match-in-order over the node's OWN
  // childOrder, PLUS the per-id count of childOrder wires carrying it (the §3
  // C3 `bodyruns-child-duplicate` `<n>` detail — a duplicate authored id is
  // legal, `:184` keeps the first).
  const authoredIdToWireLocal = new Map<string, string>()
  const authoredIdChildCount = new Map<string, number>()
  for (const w of el.childOrder) {
    const nodeId = pathCtx?.pathNodeOf.get(w) ?? w
    const node = nodeById?.get(nodeId)
    const authored = (node as { base?: { props?: Record<string, unknown> } } | undefined)?.base?.props?.id
    if (typeof authored === 'string' && authored !== '') {
      authoredIdChildCount.set(authored, (authoredIdChildCount.get(authored) ?? 0) + 1)
      if (!authoredIdToWireLocal.has(authored)) {
        authoredIdToWireLocal.set(authored, w)
      }
    }
  }
  if (authoredIdToWireLocal.size === 0 && !authoredIdToWire) return
  let changed = false
  const rewritten: BodyRun[] = []
  for (const r of runs) {
    if ('child' in r) {
      if (childWires.has(r.child)) {
        // C1 step 1 — already a real child wire: passes through unchanged (a
        // component fork ARM wire lands here: the parent's remapped childOrder
        // carries `nodeId#<i>` and the run keeps it verbatim)
        rewritten.push(r)
        continue
      }
      // C1 step 3's candidate — the global index, CLAMPED TO CONTAINMENT (§3
      // C2): a membership test on `el.childOrder`, never on `nodeById`.
      const globalWire = authoredIdToWire?.get(r.child)
      const contained = globalWire !== undefined && childWires.has(globalWire)
      // A def-fill SYNTHETIC wire (`<host>:<bind>` / `<host>:<index>`,
      // registered at the def-fill sites) has NO nodeById entry, so the
      // per-element childOrder map can never attribute the authored id to it —
      // and the def-fill registration deliberately OVERWRITES the real node's
      // wire so the def-fill element's OWN synthetic child wins. A contained
      // global entry that is such a synthetic wire therefore takes precedence
      // (the landed A+6b shape: the def-fill element's childOrder carries the
      // synthetic wire AND the real child's path-state wire, so the local map
      // alone would pick the wrong child — the same node materialized twice).
      const synthetic =
        contained &&
        nodeById?.get(pathCtx?.pathNodeOf.get(globalWire!) ?? globalWire!) === undefined
      if (synthetic) {
        changed = true
        rewritten.push({ child: globalWire! })
      } else if (authoredIdToWireLocal.has(r.child)) {
        // C1 step 2 — this element's OWN children first (the §3 C2 precedence
        // pin; its observable is the legal duplicated-authored-id shape), with
        // the C3 `bodyruns-child-duplicate` diagnostic when the referenced id
        // is carried by ≥2 wires in THIS element's childOrder.
        const dupCount = authoredIdChildCount.get(r.child) ?? 1
        if (dupCount > 1) {
          warnBodyRunsDiagnostic(
            'bodyruns-child-duplicate',
            el.wire,
            r.child,
            `authored id "${r.child}" resolves to ${dupCount} children of this element; the first in childOrder is used`,
          )
        }
        changed = true
        rewritten.push({ child: authoredIdToWireLocal.get(r.child)! })
      } else if (contained) {
        // C1 step 3 — the containment-clamped global fallback (§3 C2): the
        // indexed wire IS a member of this element's own final childOrder.
        changed = true
        rewritten.push({ child: globalWire! })
      } else {
        // C1 step 4 — DROP (§3 C2/C3): an absent/dangling id, a FOREIGN id
        // (a placement sibling / another subtree / another element's child),
        // or a def-child synthetic wire belonging to another element. Never
        // rewritten to the foreign wire (N1: the DOM MOVES it, SSR DUPLICATES
        // its HTML), never a throw.
        warnBodyRunsDiagnostic(
          'bodyruns-child-unresolved',
          el.wire,
          r.child,
          `the { child } run references authored id "${r.child}", which is not a child of this element; the run is dropped`,
        )
        changed = true
      }
    } else {
      rewritten.push(r)
    }
  }
  if (changed) el.props['text'] = encodeRuns(rewritten)
}

/** Compiled-state reducer: props → `prop:*`, css → `css:*` EXCLUDING cssDef
 *  (cssDef → the element's `styles` RULE STRINGS, D4/STL-1), content → `text`. */
export function minimalFromState(cs: MinimalElementSource): MinimalElement {
  const props: Record<string, unknown> = {}
  const styles: string[] = []
  for (const [k, v] of Object.entries(cs.props ?? {})) props[`prop:${k}`] = v
  for (const [k, v] of Object.entries(cs.css ?? {})) {
    if (k === 'cssDef') {
      styles.push(...cssDefRules(v))
      continue
    }
    props[`css:${k}`] = v
  }
  emitTextProp(props, cs.content, cs.bodyRuns)
  // P3 §4.1: a path-state's wire is its pathKey; family/non-path states keep
  // the nodeId wire. childOrder reads the state as-is (§4.2 — the per-path
  // conversion to child pathKey wires is the emitElements seam, which has the
  // full actionable set; single-state callers have no sibling context).
  const me: MinimalElement = { wire: pathWireOf(cs), type: cs.type, props, childOrder: [...(cs.children ?? [])] }
  if (styles.length > 0) me.styles = styles
  if (cs.forkKey !== undefined) me.forkKey = cs.forkKey
  return me
}

type ForkAware<P, E> = RenderAdapter<P, E> & {
  createEl?(type: string, wire: NodeRef, forkKey?: ForkPathKey): P
  setProp?(wire: NodeRef, name: string, val: unknown, forkKey?: ForkPathKey): void
  removeEl?(wire: NodeRef, forkKey?: ForkPathKey): void
  styles?(cssDefs: unknown[]): void
  wires?: Map<string, P>
  fragments?: Map<string, P>
}

/**
 * Op-stream decoder: dispatches every RenderOp to the adapter, forwarding each op's
 * forkKey onto createEl/setProp/removeEl (contract.md adapters.md §2). append/remove
 * resolve owner/child from this batch's created map first, then from the adapter's
 * persistent `wires`/`fragments` map when it exposes one; a wire in neither is skipped.
 * `styles` ops invoke adapter.styles?.() when exposed (R5 supersedes the demo's skip).
 */
export function applyOps<P, E>(adapter: RenderAdapter<P, E>, ops: RenderOp[]): void {
  const fk = adapter as unknown as ForkAware<P, E>
  const created = new Map<string, P>()
  // DEFECT #22 (2026-08-16) — the per-call O(1) bare-wire index over the
  // created elements: the append/remove ops carry BARE wires while the
  // path-states are stored composite (wireKey(wire, forkKey)) — findEl's
  // prefix fallback was O(n) per lookup (O(n²) initial renders — the
  // Firefox-profiler findEl hotspot). The index resolves bare wires in O(1)
  // within the call; the persistent (adapter wires) fallback stays for
  // elements mounted by earlier calls.
  const createdBare = new Map<string, P>()
  const persistent = (fk.wires ?? fk.fragments)
  const has = (w: NodeRef, forkKey?: ForkPathKey): P | undefined => {
    if (forkKey !== undefined) return findEl([created, persistent], w, forkKey)
    const hit = createdBare.get(w)
    if (hit !== undefined) return hit
    return findEl([persistent], w)
  }
  for (const op of ops) {
    switch (op.kind) {
      case 'create': {
        const el = fk.createEl!(op.type, op.wire, op.forkKey)
        created.set(wireKey(op.wire, op.forkKey), el)
        createdBare.set(op.wire, el)
        break
      }
      case 'set':
        fk.setProp!(op.wire, op.name, op.value, op.forkKey)
        break
      case 'append': {
        const owner = has(op.owner)
        const child = has(op.child)
        if (owner && child) adapter.appendChild(owner, child)
        break
      }
      case 'remove': {
        const w = has(op.wire, op.forkKey)
        if (w && fk.removeEl) fk.removeEl(op.wire, op.forkKey)
        created.delete(wireKey(op.wire, op.forkKey))
        createdBare.delete(op.wire)
        break
      }
      case 'styles':
        fk.styles?.(op.cssDefs)
        break
    }
  }
}

/** Structural tree read back from an op stream; keyed by wireKey so fork arms stay distinct. */
export function treeFromOps(ops: RenderOp[], opts?: { skip?: (name: string) => boolean }): RenderTree[] {
  const skip = opts?.skip
  const byWire = new Map<string, RenderTree>()
  // DEFECT #22 — the O(1) bare-wire index over the created trees (the edges'
  // owner/child wires are bare; findEl's prefix fallback was O(n) per edge —
  // O(n²) on the demo checks' treeFromOps).
  const byWireBare = new Map<string, RenderTree>()
  const edges: Array<{ owner: string; child: string }> = []
  const propVals = new Map<string, Record<string, unknown>>()
  for (const op of ops) {
    switch (op.kind) {
      case 'create': {
        const tree: RenderTree = { wire: op.wire, type: op.type, props: {}, children: [] }
        if (op.forkKey !== undefined) tree.forkKey = op.forkKey
        byWire.set(wireKey(op.wire, op.forkKey), tree)
        byWireBare.set(op.wire, tree)
        break
      }
      case 'set':
        if (skip && skip(op.name)) break
        propVals.set(wireKey(op.wire, op.forkKey), {
          ...(propVals.get(wireKey(op.wire, op.forkKey)) ?? {}),
          [op.name]: op.value,
        })
        break
      case 'append':
        edges.push({ owner: op.owner, child: op.child })
        break
      default:
        break
    }
  }
  for (const [key, tree] of byWire) tree.props = propVals.get(key) ?? {}
  for (const e of edges) {
    // forkKey-aware resolution: append edges carry the bare arm wire while
    // create entries live under wireKey(wire, forkKey) (DEFECT #1 completion)
    const owner = byWireBare.get(e.owner) ?? byWire.get(e.owner)
    const child = byWireBare.get(e.child) ?? byWire.get(e.child)
    if (owner && child) owner.children.push(child)
  }
  const childWires = new Set(edges.map((e) => e.child))
  return [...byWire.values()].filter((tree) => !childWires.has(tree.wire))
}

/** Canonical wire-agnostic PAR-5 signature; sorted object keys → stable under set-op order. */
export function treeSig(trees: RenderTree[]): string {
  const sig = trees.map((n) => {
    const node: Record<string, unknown> = {
      type: n.type,
      props: n.props,
      children: treeSig(n.children),
    }
    if (n.forkKey !== undefined) node.forkKey = n.forkKey
    return node
  })
  return JSON.stringify(sortKeys(sig))
}

function sortKeys(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(sortKeys)
  if (v !== null && typeof v === 'object') {
    const o: Record<string, unknown> = {}
    for (const k of Object.keys(v as Record<string, unknown>).sort()) {
      o[k] = sortKeys((v as Record<string, unknown>)[k])
    }
    return o
  }
  return v
}

/** JSON deep clone. */
export function jsonClone<T>(v: T): T {
  return JSON.parse(JSON.stringify(v)) as T
}

/**
 * Emission layer — maps compiled states to renderable MinimalElements.
 * Canonical home of the fork-arm adoption rules (FRK-H2) and the component
 * binding interpretations (values-as-content, prototype-linked children);
 * the browser demos and the server builder share this so PAR-5 parity
 * compares identical emission.
 *
 * Conventions:
 *  - A node with ONE compiled state renders as its own wire.
 *  - A FORK (N > 1 states for one node) renders one element per arm, wired
 *    `<nodeId>#<i>` — fork arms are never coerced into one element.
 *  - Fork-arm adoption: a forked node NEVER emits an element for its base id
 *    `node-X` — only the `<nodeId>#<i>` arms, all leaves. So when a parent's
 *    `childOrder` references a forked node id, the emitter MUST expand that
 *    reference into the arm wires IN ARM ORDER (see `armWires` below). If the
 *    base id were left in `childOrder`, diffMinimal would look for a wire
 *    `node-X` that no element creates and silently attach no arm.
 *  - The parent adopts ALL arms as direct children (no per-fork wrapper
 *    element). Adopting exactly ONE arm via a `#<i>`-specific reference is
 *    NOT supported by this emit layer.
 *  - Content comes from a resolved component binding when present (the
 *    `theme` fork convention, or any `target`-resolved scalar binding — the
 *    "component provides values" layer), else the node's own `content`.
 *  - A binding that is a DEFINITION object (`{ type, children: [{bind,type}] }`)
 *    links the prototype as children: the consumer's element takes the def's
 *    type and expands `def.children` into child wires `${wire}:${bind}` whose
 *    text comes from the child's own resolved bindings (the "component links
 *    prototype as a child" layer).
 *  - Event handlers surface as `on:<event>` props (the adapter binds them).
 */
export interface EmitNodeSource {
  handlers?: Array<{ event?: string; name?: string; body?: unknown }>
}

/** OPT-IN render options (ssr-synthetic-event.md §4, user ruling A2 — the ONE
 *  scoped lift of the no-render-change pin). `nodeIdAttribute: true` adds the
 *  `data:node-id` op prop to EVERY emitted element (the DOM data-node-id
 *  attribute / the SSR attribute — the element→graph traceability seam).
 *  DEFAULT OFF: a default emitElements output is byte-identical to the
 *  pre-option render (every existing pin/baseline untouched). */
export interface RenderOptions {
  nodeIdAttribute?: boolean
  /** MULTI-GRAPH (D1-D8) — the graph scope the emit reads its def prototypes
   *  from (an isolated graph renders its OWN def-fills; default = shared). */
  graphScope?: GraphScope
}

/** ssr-synthetic-event.md §2.4 (handoffs-review REQ-GAP-5, user ruling B) —
 *  the EXPORTED canonical re-emit loop: filter → emit → diff → apply, in one
 *  implementation for every host (Electron + future — no copy-paste drift).
 *  Ownership rules (pinned): the caller OWNS the per-tree `prevMap` (null on
 *  first render — the loop keeps NO module-level render state, cross-tree
 *  leaks would corrupt diffMinimal baselines); destroyed / not-in-tree nodes
 *  are pruned before emit; `takePass2States` is the CALLER's drain (never
 *  touched here); ON-DEMAND ONLY — calling it never dispatches, never drains
 *  pass-2 (dispatch never re-renders; the loop is the host's explicit
 *  re-emit). Returns `{ els, ops, prevMap }` — the new prevMap feeds the next
 *  call. `renderOptions` (REQ-GAP-8, 2026-08-21 — the handoffs-review A2
 *  "absorb in the same pass" plan) threads the opt-in emit options to
 *  `emitElements` (e.g. `{ nodeIdAttribute: true }` → every emitted element
 *  carries `data:node-id`); DEFAULT undefined = the byte-identical default
 *  render. The ownership rules are unchanged. */
export function renderProducingProcess<P, E>(
  actionable: CompiledState[],
  nodeById: Map<string, Node>,
  adapter: RenderAdapter<P, E>,
  prevMap: Map<NodeRef, MinimalElement> | null,
  renderOptions?: RenderOptions,
): { els: MinimalElement[]; ops: RenderOp[]; prevMap: Map<NodeRef, MinimalElement> } {
  const live = actionable.filter((cs) => {
    const node = nodeById.get(cs.nodeId)
    return node === undefined || (!node.destroyed && node.isInTree)
  })
  const els = emitElements(live, nodeById, renderOptions)
  const ops = diffMinimal(prevMap, els)
  applyOps(adapter, ops)
  return { els, ops, prevMap: new Map(els.map((e) => [e.wire, e])) }
}

/** OPT-IN `data:node-id` (ssr-synthetic-event.md §4): stamp the REAL node id
 *  behind an emitted element onto its `data:node-id` op prop. `realId` is the
 *  state's nodeId for plain/fork-arm/family elements and the proto/def-root id
 *  for def-fill synthetic elements (the same id mergeHandlerProps reads); a
 *  proto-less synthetic def-fill element falls back to the nearest real node
 *  on its chain (the chain tail — the consumer or an enclosing def proto), so
 *  the value is always a nodeById key in a producing-process render. */
function stampNodeId(
  props: Record<string, unknown>,
  realId: string | undefined,
  chain: string[] | undefined,
  nodeIdAttr: boolean,
): void {
  if (!nodeIdAttr) return
  const id = realId ?? chain?.[chain.length - 1]
  if (id !== undefined) props['data:node-id'] = id
}

export function emitElements(
  actionable: Array<{
    nodeId: string
    pathKey?: ForkPathKey
    trace?: string[]
    type: string
    props?: Record<string, unknown>
    css?: Record<string, unknown>
    content?: unknown
    children?: string[]
    bodyRuns?: BodyRun[]
    bindings?: Record<string, unknown>
    forkKey?: ForkPathKey
    anchors?: readonly Anchor[]
  }>,
  // Packaging (2026-08-20): a consumer passes the REAL node map (Map<string,
  // Node>) — Node is structurally a superset of EmitNodeSource; the union
  // (rather than a widened EmitNodeSource) sidesteps TS Map invariance. The
  // runtime objects are the same; normalized once at the boundary.
  nodeById?: Map<string, EmitNodeSource> | Map<string, Node> | null,
  renderOptions?: RenderOptions,
): MinimalElement[] {
  const nb = (nodeById ?? null) as Map<string, EmitNodeSource> | null
  const nodeIdAttr = renderOptions?.nodeIdAttribute === true
  const myScope = renderOptions?.graphScope ?? DEFAULT_SCOPE
  // P3 §4.1 — group by WIRE, not nodeId: a path-state's wire is its pathKey
  // (identity = pathKey alone, §2.2), so every path-state forms its OWN
  // single-state group — it can never be armIdx'd. Only genuine component
  // forks (several `#f:`-keyed states of one node) stay multi-state groups
  // and emit the `nodeId#<i>` arms.
  const groups = new Map<string, EmitState[]>()
  for (const s of actionable) {
    const wire = pathWireOf(s)
    const arr = groups.get(wire)
    if (arr) arr.push(s)
    else groups.set(wire, [s])
  }
  // fork arms are wired `<nodeId>#<i>`; a parent referencing a forked node id
  // must adopt the arm wires so `diffMinimal` can attach them (FRK-H2).
  const armWires = new Map<string, string[]>()
  for (const [wire, states] of groups) {
    if (states.length > 1) armWires.set(wire, states.map((_, i) => `${wire}#${i}`))
  }
  const els: MinimalElement[] = []
  // P3 §2.3/§4.2 — per-path child conversion: a path-state's compiled
  // `children` are the child NODES' ids (path-derived at mint time); the
  // emitted childOrder must reference the CHILD STATES' pathKey wires. The
  // child state that extends a parent path-state's path is the one whose
  // trace = the parent's trace + the child's own id (mintPathState sets
  // `trace = [...hop owners root-down, nodeId]`), so the index buckets child
  // states by their parent's trace.
  const pathChildIndex = new Map<string, Map<string, string>>()
  const pathStateChildren = new Map<string, string[]>()
  const pathNodeOf = new Map<string, string>()
  for (const s of actionable) {
    if (!isPathState(s) || !s.pathKey || !s.trace) continue
    pathNodeOf.set(s.pathKey, s.nodeId)
    const parentTrace = s.trace.slice(0, -1).join('\u0000')
    let m = pathChildIndex.get(parentTrace)
    if (!m) {
      m = new Map()
      pathChildIndex.set(parentTrace, m)
    }
    m.set(s.nodeId, s.pathKey)
  }
  for (const s of actionable) {
    if (!isPathState(s) || !s.pathKey || !s.trace) continue
    const m = pathChildIndex.get(s.trace.join('\u0000'))
    if (m) pathStateChildren.set(s.pathKey, (s.children ?? []).map((c) => m.get(c) ?? c))
  }
  // DEFECT #25 — the placed-child index for the def-fill adoption: the
  // path-state trace is the REAL node chain root-down (stateChildAnchor
  // resolution), so `trace[-2]` is the container/owner the packet landed in.
  // Only path-states WITH a full chain (trace.length >= 2) can carry an
  // owner; family-origin states also land here (their owner = family parent)
  // but their chains never match a seam-delivered def-fill chain, so the
  // adoption stays exact.
  const ownerPlaced = new Map<string, Array<{ wire: string; trace: string[] }>>()
  for (const s of actionable) {
    if (!isPathState(s) || !s.pathKey || !s.trace || s.trace.length < 2) continue
    const owner = s.trace[s.trace.length - 2]!
    let arr = ownerPlaced.get(owner)
    if (!arr) {
      arr = []
      ownerPlaced.set(owner, arr)
    }
    arr.push({ wire: s.pathKey, trace: s.trace })
  }
  const convertedOf = (s: EmitState): string[] | undefined =>
    s.pathKey ? pathStateChildren.get(s.pathKey) : undefined
  // component-link layers: wires the def re-types are emitted ONLY through the
  // def (prototype-as-child) — their standalone states must not double-emit.
  // The covered set holds child WIRES (pathKey for path-state children).
  const defCovered = new Set<string>()
  for (const [wire, states] of groups) {
    const base = states[0]!
    const entry = Object.entries(base.bindings ?? {}).find(([, v]) => isLinkDef(v)) as [string, LinkDefSpec] | undefined
    if (!entry) continue
    const def = entry[1]
    if (!linkChainAllowed(base, def, entry[0])) continue
    const offset = def.childOffset ?? 0
    const children = convertedOf(base) ?? base.children ?? []
    for (let i = 0; i < def.children.length; i += 1) {
      const cw = children[offset + i]
      if (cw) defCovered.add(cw)
    }
  }
  // D8/DFC-1..3 — real children whose wire emits STANDALONE (a non-covered
  // group) must never also be pushed as def-branch defChildren: the blocked
  // def branch's covered real children (no standalone state available, or a
  // seam/mismatch block) join the element set only when nothing else emits
  // their wire.
  const standaloneWires = new Set<string>()
  for (const [wire, states] of groups) {
    if (!(states.length === 1 && defCovered.has(wire))) standaloneWires.add(wire)
  }
  // ENG-BODYRUNS-WIRE-REF-PATHSTATE — the SINGLE GLOBAL authoredId → wire
  // index, built ONCE per emitElements (O(n) over the actionable set). Real
  // nodes map their authored `props.id` → their emitted wire; the def-fill
  // sites EXTEND it with their SYNTHETIC wires as they emit (a synthetic wire
  // has no nodeById entry, so the generic path cannot map it). The per-element
  // nodeById lookup in resolveBodyRunsChildWires still runs FIRST (the
  // element's own real children take precedence); this index fills the gaps
  // (def-fill synthetic children).
  const authoredIdToWire = new Map<string, string>()
  for (const s of actionable) {
    const node = nb?.get(s.nodeId)
    const authored = (node as { base?: { props?: Record<string, unknown> } } | undefined)?.base?.props?.id
    if (typeof authored === 'string' && authored !== '' && !authoredIdToWire.has(authored)) {
      authoredIdToWire.set(authored, pathWireOf(s))
    }
  }
  const pathCtx: PathEmitContext | undefined =
    pathNodeOf.size > 0 || pathStateChildren.size > 0 || ownerPlaced.size > 0
      ? { pathNodeOf, pathStateChildren, ownerPlaced }
      : undefined
  for (const [wire, states] of groups) {
    const multi = states.length > 1
    const base = states[0]!
    // P3 §4.2: the path-state emits with its converted child wires (read-only
    // states: a copy, never mutating the compiled state)
    const converted = convertedOf(base)
    const emitBase = converted ? { ...base, children: converted } : base
    const emitted = emitOne(emitBase, multi ? 0 : undefined, nb, pathCtx, nodeIdAttr, myScope, authoredIdToWire)
    const covered = states.length === 1 && defCovered.has(wire)
    if (!covered) {
      const el = emitted.el
      if (multi) {
        el.childOrder = []
        // one element per arm; the first arm carries the full el, the rest are leaf dupes
        els.push(el)
        for (let i = 1; i < states.length; i += 1) els.push(emitOne(states[i]!, i, nb, pathCtx, nodeIdAttr, myScope, authoredIdToWire).el)
      } else {
        // remap any forked child references to their arm wires in arm order
        el.childOrder = el.childOrder.flatMap((c) => armWires.get(c) ?? [c])
        els.push(el)
      }
    }
    // component-link: the def re-typed child elements join the emitted set —
    // even for def-covered consumers: a covered consumer that is ITSELF a def
    // consumer (link-only chains — every level re-types the next) must still
    // emit its own defChildren, else the whole subtree below the covered node
    // vanishes from the element set. D8/DFC-1..3 — real children with a
    // standalone emission keep their OWN element (the blocked def branch
    // never double-emits a wire). COVERED-CHILDLESS GATE (DEFECT #21 — the
    // covered-leaf def-fill): a covered state with NO children fires ONLY the
    // P-EMIT-3 fill (its defChildren are all synthetic `` `${wire}:${bind}` ``
    // orphans — the fork-stress link leaves) and its standalone element is
    // already skipped above; emitting the fill's defChildren would plant
    // never-attached phantom elements. A covered state WITH children fires the
    // RE-TYPING branch (its defChildren are the re-typed real children — must
    // keep pushing, the subtree invariant above). The gate is scoped to
    // covered CHILDLESS states only — a non-covered childless host keeps the
    // standalone P-EMIT-3 fill (its synthetic children are its ONLY children).
    const coveredChildless = covered && (states[0]!.children ?? []).length === 0
    for (const c of emitted.defChildren ?? []) {
      if (!coveredChildless && !standaloneWires.has(c.wire)) els.push(c)
    }
  }
  // ENG-BODYRUNS-WIRE-REF-PATHSTATE — resolve `{ child }` runs on EVERY
  // emitted element (def-fill elements included) against the GLOBAL index.
  // The def-fill sites encode their runs BEFORE their synthetic children are
  // registered, so the rewrite must run AFTER the whole set is emitted (the
  // global map is fully populated by now). The standalone branch's per-element
  // nodeById lookup still runs first (real children take precedence); the
  // global map fills the def-fill synthetic gaps.
  for (const el of els) resolveBodyRunsChildWires(el, nb, pathCtx, authoredIdToWire)
  return els
}

type EmitState = {
  nodeId: string
  pathKey?: ForkPathKey
  trace?: string[]
  type: string
  props?: Record<string, unknown>
  css?: Record<string, unknown>
  content?: unknown
  bodyRuns?: BodyRun[]
  children?: string[]
  bindings?: Record<string, unknown>
  forkKey?: ForkPathKey
  /** the node's anchors (compiled states carry them) — D8/DFC-2: a seam
   *  target anchor's `options.seam` marks the binding as seam-planned, and a
   *  SEAM-TARGET def never drives an emit-time chain */
  anchors?: readonly Anchor[]
}

/** First resolved binding whose value is a scalar (string/number) — the
 *  "component provides values" convention. Falls back to the `theme` name
 *  first for fork-content parity with the feature-matrix demo. */
function scalarBinding(bindings?: Record<string, unknown>): unknown {
  if (!bindings) return undefined
  if (bindings['theme'] !== undefined) return bindings['theme']
  for (const v of Object.values(bindings)) {
    if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') return v
  }
  return undefined
}

/** A definition object (prototype-as-child link) vs a scalar value. */
interface LinkDefSpec {
  type: string
  label?: string
  childLayersSuffix?: string
  childOffset?: number
  children: Array<{ bind: string; type: string; content?: unknown; css?: Record<string, unknown>; props?: Record<string, unknown> }>
}
function isLinkDef(v: unknown): v is LinkDefSpec {
  return typeof v === 'object' && v !== null && typeof (v as { type?: unknown }).type === 'string' &&
    Array.isArray((v as { children?: unknown }).children)
}

/** D8/DFC-2 (F23) — a SEAM-TARGET binding (the node carries a `target` anchor
 *  for the name with `options.seam` — translate.md TR-H15) NEVER drives an
 *  emit-time chain: seam materialization is the D7 anchor layer's job. */
function isSeamDefBinding(s: EmitState, name: string): boolean {
  return (s.anchors ?? []).some(
    (a) => a.role === 'target' && typeof a.target === 'string' && a.target === name
      && a.options.seam !== undefined,
  )
}

/** D8/DFC-1..3 (F22/F23) — the emit-time def-chain gate:
 *  - a CHILDLESS host is always filled by the def (the seam slot / def-
 *    provides-children case — path-emit P-EMIT-3, the [5]/[6] seam wrappers,
 *    the fork-stress leaf clones): the def's children become the host's
 *    emitted children;
 *  - a SEAM-TARGET def NEVER re-types/aliases REAL authored children (DFC-2,
 *    [14]) — the seam is the materialization path, the emit layer never
 *    clobbers the host's own children;
 *  - the chain runs ONLY for RE-TYPING-SPEC defs — every def child is a
 *    re-typing spec (a `bind`-keyed spec OR a TYPE-ONLY spec with no
 *    content/css/props/children/component beyond the type — the blind
 *    emit-layer pin) — at offset 0 with the def's children covering the real
 *    children from the first wire on (1:1 for bind-specs, >= for type-only
 *    specs — the blind 2-specs-vs-1-child case);
 *  - a DELIVERABLE-spec def (any def child carrying content/css/props/
 *    children/component — the live-prod navBar/header/footer defs) NEVER
 *    drives a chain: its subtree materializes through the seam (B1 ruling
 *    2026-08-14 — the root's own source binding must not re-type its
 *    children); no re-typing, no drops, no synthetic wires, real children
 *    keep their own types and order. */
function linkChainAllowed(s: EmitState, def: LinkDefSpec, name: string): boolean {
  const childWires = s.children ?? []
  if ((def.childOffset ?? 0) !== 0) return false
  if (childWires.length === 0) return true
  if (isSeamDefBinding(s, name)) return false
  const retypingSpecs = def.children.every((c) => {
    if (c === null || typeof c !== 'object') return false
    if (typeof (c as { bind?: unknown }).bind === 'string') return true
    return (c as { content?: unknown; css?: unknown; props?: unknown; children?: unknown; component?: unknown })
      .content === undefined
      && (c as { css?: unknown }).css === undefined
      && (c as { props?: unknown }).props === undefined
      && (c as { children?: unknown }).children === undefined
      && (c as { component?: unknown }).component === undefined
  })
  if (!retypingSpecs) return false
  const bindSpecs = def.children.every((c) => typeof (c as { bind?: unknown }).bind === 'string')
  if (bindSpecs) return def.children.length === childWires.length
  return def.children.length >= childWires.length
}

/** SED-2/B1 — seam-'children' SHELL element construction: the
 *  ALWAYS-PERFORMED per-node operations for a children-target consumer's
 *  OWN element, shared by the TOP-LEVEL branch (emitOne) and the NESTED
 *  branch (emitDefChildTree) so neither can drift (DEFECT #4 — the nested
 *  branch deleted the shell's authored text while the top-level preserved
 *  it):
 *  1. own-text preservation — the shell keeps its OWN authored content
 *     (B1: node data as-is — never deleted, never replaced by the def's);
 *  2. styles forwarding — the shell's cssDef rules ride its `styles` field;
 *  3. forkKey forwarding — path-states carry forkKey = pathKey.
 *  The def-root joins as an ADDITIONAL child (the caller appends its wire). */
function makeSeamShellEl(
  wire: string,
  type: string,
  props: Record<string, unknown>,
  ownText: unknown,
  childOrder: string[],
  styles: string[],
  forkKey: ForkPathKey | undefined,
): MinimalElement {
  if (ownText !== undefined) props['text'] = ownText
  const el: MinimalElement = { wire, type, props, childOrder }
  if (styles.length > 0) el.styles = styles
  if (forkKey !== undefined) el.forkKey = forkKey
  return el
}

/** One def-child spec tree node: the deliverable spec data (type/content/
 *  css/props/children — the authored def value) or a bind-spec re-type
 *  target. */
type DefChildSpec = LinkDefSpec['children'][number] & { children?: DefChildSpec[]; component?: unknown }

/** The resolved seam/def binding for a compiled state: the FIRST binding
 *  whose value is a def object — a SEAM-TARGETED def (a target anchor with
 *  `options.seam` for the name — including LEAF defs with no children
 *  array, SED-2/`[14]`) or a link-method/deliverable def (type + children
 *  array). `content`-targets are found too — the caller skips the def
 *  branch for them (SED-3 — text only). */
function findDefBinding(
  s: EmitState,
): { name: string; def: LinkDefSpec & { content?: unknown; props?: Record<string, unknown>; css?: Record<string, unknown>; children?: Array<DefChildSpec> }; seam: 'type' | 'content' | 'children' | undefined } | undefined {
  for (const [name, v] of Object.entries(s.bindings ?? {})) {
    if (v === null || typeof v !== 'object' || Array.isArray(v)) continue
    const d = v as { type?: unknown; children?: unknown }
    if (typeof d.type !== 'string') continue
    const seamAnchor = (s.anchors ?? []).find(
      (a) => (a.role === 'target' || a.role === 'duplex') && typeof a.target === 'string' && a.target === name && a.options.seam !== undefined,
    )
    const seam = seamAnchor ? (seamAnchor.options.seam as 'type' | 'content' | 'children') : undefined
    if (seam !== undefined || Array.isArray(d.children)) {
      return { name, def: v as never, seam: seam as 'type' | 'content' | 'children' | undefined }
    }
  }
  return undefined
}

/** DEFECT #20 (2026-08-16) — the def-fill prune: a DESTROYED adopted def
 *  child must not emit. The def-fill iterates the def DATA (specs zipped
 *  with the registry protos) — the destroyed flag on the proto is the only
 *  signal (the node's own states already dropped: destroyed ⇒ not
 *  actionable). Only adopted (runtime-minted, AUTH-SEAM retention-destroy)
 *  def children can ever carry the flag — the registry protos are
 *  otherwise inert — so the check is exactly the adoption prune. */
function defChildPruned(proto: unknown): boolean {
  return typeof proto === 'object' && proto !== null && (proto as { destroyed?: boolean }).destroyed === true
}

/** DEFECT #25 (2026-08-19) — the def-fill placed-child adoption: find the
 *  placed packet wires that resolved into a def child's container AND whose
 *  REAL node chain (the packet's trace ancestors) exactly equals the chain of
 *  this def-fill instance (`chain` — the consumer's node down to `proto`). A
 *  def subtree realized by several consumers (the root's inline navBar fill +
 *  a host's children-seam fill both render the same def-root proto) only
 *  adopts the packet into the fill ON the chain the packet actually routed
 *  through — the OTHER fill renders the zone empty. The match is the packet's
 *  ancestors vs the fill chain — never a family-children guess (placed
 *  packets are placement children, not family children). Returns the adopted
 *  wires (in emit order) or undefined when nothing matches. */
function adoptPlacedChildren(
  ctx: PathEmitContext | undefined,
  chain: string[],
  protoId: string | undefined,
): string[] | undefined {
  if (!ctx?.ownerPlaced || !protoId) return undefined
  const entries = ctx.ownerPlaced.get(protoId)
  if (!entries || entries.length === 0) return undefined
  const want = chain.join(',')
  const out: string[] = []
  for (const e of entries) {
    if (e.trace.slice(0, -1).join(',') === want) out.push(e.wire)
  }
  return out.length > 0 ? out : undefined
}

/** SED-2 — the DEF-ROOT element: the def's own root element (def type +
 *  css incl. cssDef rules + content) with the def's children nested under it
 *  in order. `rootProto` is the pre-minted def-root prototype when the def
 *  carries css (its serialized css enriches the element); `childProtos` zip
 *  the def-children prototypes for the nested recursion. The wire is
 *  synthetic — the prototype's id never surfaces in the element set. */
function emitDefRootElement(
  def: LinkDefSpec & { content?: unknown; css?: Record<string, unknown>; children?: Array<DefChildSpec> },
  rootWire: string,
  rootProto: (NodeLike & { anchors?: Anchor[] }) | undefined,
  childProtos: Array<(NodeLike & { anchors?: Anchor[]; children?: NodeLike[] }) | undefined>,
  layersSuffix: string | undefined,
  nodeById: Map<string, EmitNodeSource> | null | undefined,
  pathCtx: PathEmitContext | undefined,
  chain: string[],
  nodeIdAttr = false,
  scope?: GraphScope,
  authoredIdToWire?: Map<string, string>,
): { el: MinimalElement; flat: MinimalElement[] } {
  const cprops: Record<string, unknown> = {}
  const styles: string[] = []
  if (def.content !== undefined) emitTextProp(cprops, def.content, (rootProto as { base?: { bodyRuns?: BodyRun[] } } | undefined)?.base?.bodyRuns)
  if (layersSuffix !== undefined) cprops['prop:stress:layers'] = layersSuffix
  const css = rootProto?.css ?? def.css ?? {}
  for (const [k, v] of Object.entries(css)) {
    if (k === 'cssDef') {
      styles.push(...cssDefRules(v))
      continue
    }
    // AN-51 §5.5 — `rootProto.css` is COMPILED state (already text); the
    // `def.css` PAYLOAD FALLBACK has not crossed a state boundary, so its style
    // is normalised through the same helper here (a string is returned
    // unchanged, making the compiled arm a no-op).
    cprops[`css:${k}`] = k === 'style' ? normalizeStyleValue(v, rootProto?.id ?? rootWire) : v
  }
  // DEFECT #26 (2026-08-19) — the def-root's real node handlers surface on
  // its element (same contract as emitDefChildTree).
  mergeHandlerProps(cprops, nodeById, rootProto?.id)
  const flat: MinimalElement[] = []
  const children: MinimalElement[] = []
  const childSpecs = def.children ?? []
  for (let i = 0; i < childSpecs.length; i += 1) {
    // DEFECT #20 — the def-fill prune: a destroyed adopted def child skips
    // (its subtree never recurses either)
    if (defChildPruned(childProtos[i])) continue
    const child = emitDefChildTree(childSpecs[i]!, i, rootWire, childProtos[i], undefined, nodeById, pathCtx, chain, nodeIdAttr, scope, authoredIdToWire)
    flat.push(...child.flat)
    children.push(child.el)
  }
  // ENG-BODYRUNS-WIRE-REF-PATHSTATE — the def-ROOT's synthetic wire registers
  // its authored id into the GLOBAL index (a parent's `{ child: <id> }` run
  // resolves to the def-root's synthetic wire).
  if (authoredIdToWire) {
    const authored = (rootProto as { base?: { props?: Record<string, unknown> } } | undefined)?.base?.props?.id
    if (typeof authored === 'string' && authored !== '' && !authoredIdToWire.has(authored)) {
      authoredIdToWire.set(authored, rootWire)
    }
  }
  // DEFECT #25 — adopted placed packets whose chain routes through the
  // def-root itself (a def whose ROOT is the placement container) join the
  // def-root element after its authored spec children.
  const adopted = adoptPlacedChildren(pathCtx, chain, rootProto?.id)
  stampNodeId(cprops, rootProto?.id, chain, nodeIdAttr)
  const el: MinimalElement = { wire: rootWire, type: def.type, props: cprops, childOrder: [...children.map((c) => c.wire), ...(adopted ?? [])] }
  if (styles.length > 0) el.styles = styles
  flat.unshift(el)
  return { el, flat }
}

/** D7/D8 — recursive def-fills-host emission: build the element for one def
 *  child and its full nested subtree (the deliverable children ride the
 *  def's own spec tree). `proto` is the pre-minted `'component'`-token
 *  prototype node for this def child when available (the seam registry zip):
 *  its real css/props enrich the element, its family children zip with the
 *  nested specs, and its anchors resolve NESTED seam consumers (a def child
 *  carrying `component: {target, reference}` — the live-prod auth-div inside
 *  the nav-bar). The wire is synthetic (`<host>:<bind>` for bind-specs,
 *  `<host>:<i>` for deliverable specs) — the prototypes' ids never surface
 *  in the element set (the seam links the REAL nodes; emission renders the
 *  def's data). */
function emitDefChildTree(
  spec: DefChildSpec,
  index: number,
  parentWire: string,
  proto: (NodeLike & { anchors?: Anchor[]; children?: NodeLike[]; layers?: Array<{ sourceName?: string }>; content?: unknown; type?: string }) | undefined,
  layersSuffix: string | undefined,
  nodeById: Map<string, EmitNodeSource> | null | undefined,
  pathCtx: PathEmitContext | undefined,
  chain: string[],
  nodeIdAttr = false,
  scope?: GraphScope,
  authoredIdToWire?: Map<string, string>,
): { el: MinimalElement; flat: MinimalElement[] } {
  // DEFECT #25 — this def child's REAL node chain (the consumer root-down,
  // through the def-root, to this proto): the placed-child adoption matches
  // the packet's own resolved chain against it.
  const thisChain = proto?.id ? [...chain, proto.id] : chain
  const bind = (spec as { bind?: unknown }).bind
  const wire = typeof bind === 'string' ? `${parentWire}:${bind}` : `${parentWire}:${index}`
  // ENG-BODYRUNS-WIRE-REF-PATHSTATE — this def-child's SYNTHETIC wire
  // registers its authored id into the GLOBAL index (a parent's
  // `{ child: <id> }` run resolves to the def-child's synthetic wire). The
  // def-fill synthetic wire OVERWRITES the real node's wire (a def-child
  // prototype that also emits standalone): the def-fill element's OWN
  // childOrder carries the synthetic wire, so its bodyRuns must resolve to it.
  if (authoredIdToWire) {
    const authored = (proto as { base?: { props?: Record<string, unknown> } } | undefined)?.base?.props?.id
    if (typeof authored === 'string' && authored !== '') {
      authoredIdToWire.set(authored, wire)
    }
  }
  const cprops: Record<string, unknown> = {}
  const styles: string[] = []
  // AUTH-SEAM (2026-08-16) — the mutated proto pass1 (state-slice content
  // replace) wins over the def spec data when the def carries the copied
  // phase-handler layer (seam-handlers-def / seam-handlers — sourceName
  // 'handler-seam'): the nested phase handler converted the authored def
  // child (button → sign-in link), and the CONVERTED element must render.
  const authSeamed = proto !== undefined && (proto.layers?.some((l) => l.sourceName === 'handler-seam') ?? false)
  let type = (authSeamed && typeof proto?.type === 'string') ? proto.type : spec.type
  if ((proto?.content !== undefined && authSeamed) || spec.content !== undefined) emitTextProp(cprops, authSeamed ? proto?.content ?? spec.content : spec.content, (proto as { base?: { bodyRuns?: BodyRun[] } } | undefined)?.base?.bodyRuns)
  if (layersSuffix !== undefined) cprops['prop:stress:layers'] = layersSuffix
  for (const [k, v] of Object.entries(proto?.css ?? spec.css ?? {})) {
    // AN-51 §5.5 — `proto.css` is COMPILED state (already text); the
    // `spec.css` PAYLOAD FALLBACK (a def child with no minted prototype — e.g.
    // a foreign/multi-graph scope) is normalised through the same helper (a
    // string is a no-op).
    cprops[`css:${k}`] = k === 'style' ? normalizeStyleValue(v, proto?.id ?? wire) : v
  }
  for (const [k, v] of Object.entries(proto?.props ?? spec.props ?? {})) cprops[`prop:${k}`] = v
  // DEFECT #26 (2026-08-19) — this def child's real node carries the compiled
  // seam-handlers layer; its `on:<event>` props must surface on the def-fill
  // element (the plain path-state branch is unreachable here).
  mergeHandlerProps(cprops, nodeById, proto?.id)
  const flat: MinimalElement[] = []
  const children: MinimalElement[] = []
  const childSpecs = spec.children ?? []
  const childProtos = proto ? (proto.children ?? []) : []
  for (let i = 0; i < childSpecs.length; i += 1) {
    // DEFECT #20 — the def-fill prune: a destroyed adopted def child skips
    // (its subtree never recurses either)
    if (defChildPruned(childProtos[i])) continue
    const child = emitDefChildTree(childSpecs[i]!, i, wire, childProtos[i], undefined, nodeById, pathCtx, thisChain, nodeIdAttr, scope, authoredIdToWire)
    flat.push(...child.flat)
    children.push(child.el)
  }
  // a nested SEAM consumer (a def child carrying component: {target, ...}
  // with no authored children): resolve its def off the prototype node's
  // target anchor link and deliver per the delivery-shape ruling (SED-1..3):
  // `'content'` = TEXT only (F13/ALS-7); `'type'` = SHELL COLLAPSE (the
  // element takes the nested def's type + css incl. cssDef rules + children);
  // `'children'` = the nested DEF-ROOT element becomes this element's child
  // (the element keeps its own shell).
  if (childSpecs.length === 0 && proto && Array.isArray(proto.anchors)) {
    const seamTarget = proto.anchors.find(
      (a) => (a.role === 'target' || a.role === 'duplex') && typeof a.target === 'string' && a.options.seam !== undefined,
    )
    if (seamTarget) {
      // HOOKS (§7.2 pin 2) — the emit-time def-fill read goes through
      // `providerValueFromLink` (per-anchor `providerValueFor`). A
      // def-named hook never lands (hook-seam-exempt), so this stays the
      // authored def for seam names; the hook layer first / authored
      // fallback precedence holds for every provider anchor.
      const value = providerValueFromLink(seamTarget.link)
      if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
        const nested = value as { type?: string; content?: unknown; props?: Record<string, unknown>; children?: unknown; css?: Record<string, unknown> }
        const nestedRoot = defRootPrototypeFor(seamTarget.link, scope)
        if (seamTarget.options.seam === 'content') {
          if (nested.content !== undefined) emitTextProp(cprops, nested.content, (nestedRoot as { base?: { bodyRuns?: BodyRun[] } } | undefined)?.base?.bodyRuns)
        } else if (seamTarget.options.seam === 'type') {
          // SED-1 — the element collapses into the nested def's element
          const css = nestedRoot?.css ?? nested.css ?? {}
          for (const [k, v] of Object.entries(css)) {
            if (k === 'cssDef') {
              styles.push(...cssDefRules(v))
              continue
            }
            // AN-51 §5.5 — `nestedRoot.css` is COMPILED state (already text),
            // but the `nested.css` PAYLOAD FALLBACK has not crossed a state
            // boundary, so its style is normalised through the same helper here
            // (a string is returned unchanged, so the compiled arm is a no-op).
            cprops[`css:${k}`] = k === 'style' ? normalizeStyleValue(v, proto?.id ?? wire) : v
          }
          if (typeof nested.type === 'string') type = nested.type
          if (nested.content !== undefined) emitTextProp(cprops, nested.content, (nestedRoot as { base?: { bodyRuns?: BodyRun[] } } | undefined)?.base?.bodyRuns)
          if (nested.props) {
            for (const [k, v] of Object.entries(nested.props)) cprops[`prop:${k}`] = v
          }
          if (Array.isArray(nested.children) && nested.children.length > 0) {
            const nestedProtos = defPrototypesFor(seamTarget.link, scope)
            // DEFECT #25 — the nested def's real chain grows by the nested
            // def-root's node id (the collapse's real subtree root).
            const nestedChain = [...thisChain, ...(nestedRoot?.id ? [nestedRoot.id] : [])]
            for (let i = 0; i < nested.children.length; i += 1) {
              // DEFECT #20 — the def-fill prune (nested branch)
              if (defChildPruned(nestedProtos[i])) continue
              const child = emitDefChildTree(nested.children[i] as DefChildSpec, i, wire, nestedProtos[i], undefined, nodeById, pathCtx, nestedChain, nodeIdAttr, scope, authoredIdToWire)
              flat.push(...child.flat)
              children.push(child.el)
            }
          }
        } else {
          // SED-2 — the nested DEF-ROOT element becomes this element's
          // child (B1: the shell NEVER collapses and KEEPS its own authored
          // text — the def-root joins as an ADDITIONAL child). The shell
          // element goes through the SHARED finalizer (makeSeamShellEl,
          // also used by the top-level branch) — DEFECT #4 deleted the
          // shell's text here while the top-level branch preserved it.
          const nestedProtos = defPrototypesFor(seamTarget.link, scope)
          const rootTree = emitDefRootElement(
            nested as LinkDefSpec & { content?: unknown; css?: Record<string, unknown>; children?: Array<DefChildSpec> },
            `${wire}:0`,
            nestedRoot,
            nestedProtos,
            undefined,
            nodeById,
            pathCtx,
            [...thisChain, ...(nestedRoot?.id ? [nestedRoot.id] : [])],
            nodeIdAttr,
            scope,
            authoredIdToWire,
          )
          flat.push(...rootTree.flat)
          stampNodeId(cprops, proto?.id, thisChain, nodeIdAttr)
          const shellEl = makeSeamShellEl(wire, type, cprops, spec.content, [rootTree.el.wire], styles, undefined)
          flat.unshift(shellEl)
          return { el: shellEl, flat }
        }
      }
    }
  }
  // DEFECT #25 — adopted placed packets whose real chain routes through this
  // def child's container join its element after the authored spec children.
  const adopted = adoptPlacedChildren(pathCtx, thisChain, proto?.id)
  stampNodeId(cprops, proto?.id, thisChain, nodeIdAttr)
  const el: MinimalElement = { wire, type, props: cprops, childOrder: [...children.map((c) => c.wire), ...(adopted ?? [])] }
  if (styles.length > 0) el.styles = styles
  flat.unshift(el)
  return { el, flat }
}

/** EMPTY-OWNER (user rule 2026-08-14) — append `display: none` to the style
 *  of an empty placement-owner container UNLESS an authored display
 *  declaration exists (author intent wins). */
function hideEmptyContainer(props: Record<string, unknown>): void {
  const style = String(props['css:style'] ?? '')
  if (/display\s*:/.test(style)) return
  props['css:style'] = style ? `${style}; display: none;` : 'display: none;'
}

/** DEFECT #26 (2026-08-19) — a def-fill element surfaces its REAL node's
 *  compiled handlers as `on:<event>` props, mirroring the plain path-state
 *  branch (:1114-1119). The plain branch was the ONLY handler→on:* conversion
 *  site, so a handler-bearing element materializing through a seam
 *  (children-target def child, SED-1 collapse, def-root) emitted DEAD in the
 *  DOM even though its node carried the seam-handlers layer. `nodeId` is the
 *  real node behind the synthetic element (a def child proto, the def-root
 *  proto, or the seam consumer itself). */
function mergeHandlerProps(
  cprops: Record<string, unknown>,
  nodeById: Map<string, EmitNodeSource> | null | undefined,
  nodeId: string | undefined,
): void {
  if (nodeId === undefined) return
  const node = nodeById?.get(nodeId)
  for (const h of node?.handlers ?? []) {
    if (h && typeof h === 'object' && typeof h.event === 'string') cprops[`on:${h.event}`] = true
  }
}

/** The minimal node surface the def-tree emission reads (the live harness
 *  passes the real Node objects; unit states may pass nothing). */
type NodeLike = { id?: string; css?: Record<string, unknown>; props?: Record<string, unknown>; children?: Array<{ id: string }> }

/** Per-path emit context passed down from emitElements (the full actionable
 *  set is the only place the child-state wires are knowable — §4.2). */
interface PathEmitContext {
  /** pathKey → the child state's node id (for the def branch's node lookup). */
  pathNodeOf: Map<string, string>
  /** pathKey → the path-state's converted child wires (def re-typed children
   *  adopt the child state's own path-derived childOrder). */
  pathStateChildren: Map<string, string[]>
  /** DEFECT #25 (2026-08-19) — PLACED-child wires per container node id under
   *  the CURRENT render: for every actionable path-state, `trace[-2]` is the
   *  owner node the packet resolved into (the placement container), so the
   *  def-fill can ADOPT those packets into the def-child's synthetic element
   *  (their real nodes never emit standalone — they are seam-wired carriers).
   *  The full trace is kept so adoption matches ONLY the packet that routes
   *  through the SAME real chain as the def-fill instance (a def subtree
   *  realized by MULTIPLE consumers — the root's inline navBar vs a host's
   *  children seam — must not double-adopt the packet into both fills). */
  ownerPlaced?: Map<string, Array<{ wire: string; trace: string[] }>>
}

function emitOne(
  s: EmitState,
  armIdx: number | undefined,
  nodeById?: Map<string, EmitNodeSource> | null,
  pathCtx?: PathEmitContext,
  nodeIdAttr = false,
  scope?: GraphScope,
  authoredIdToWire?: Map<string, string>,
): { el: MinimalElement; defChildren?: MinimalElement[] } {
  // P3 §4.1 wire scheme: a path-state emits on its pathKey wire; a component
  // fork arm on `nodeId#<i>`; a family/non-path state on its nodeId.
  const wire = isPathState(s) ? s.pathKey! : armIdx !== undefined ? `${s.nodeId}#${armIdx}` : s.nodeId
  // BARE-TEXT-EMIT (Shape A1) — a `text` child is CONTENT-ONLY: it carries
  // ONLY its `text` prop (the escaped content). No prop:/css:/on: mapping and
  // no stampNodeId (a Text node has no attributes — a data:node-id stamp would
  // route to setAttribute and throw). Any authored props/css/handlers/
  // placement are ignored deterministically (the DomAdapter `instanceof Text`
  // guard is the defensive backstop).
  if (s.type === 'text') {
    // BODYRUNS-DROP-DIAGNOSTICS §3 C5 (defect N2) — WARN-AND-DROP. A `text`
    // node's authored `children` and/or a `{ child }` run are lost by this
    // early return (`childOrder: []` below, and the runs are never encoded into
    // `props['text']` on this path — the scalar content expression wins
    // verbatim). The DROP CRITERION (C5.3, the F2 correction) is authored
    // `children` (non-empty) OR at least one `{ child }` run — NEVER the run
    // count / `isInterleaving`, which is only the NORMALIZATION flag: a
    // `{ child }`-free run set of ANY length normalizes into the scalar `text`
    // prop and names no element, wire or child, so it drops NOTHING and stays
    // silent. The diagnostic is C4-bounded; the element below is emitted
    // EXACTLY as before (no synthesis, no throw).
    const authoredChildren = (s.children ?? []).length > 0
    const childRun = (s.bodyRuns ?? []).some((r) => 'child' in r)
    if (authoredChildren || childRun) {
      const detail = authoredChildren && childRun
        ? 'children+bodyRuns'
        : authoredChildren
          ? 'children'
          : 'bodyRuns'
      warnBodyRunsDiagnostic(
        'text-node-children-ignored',
        wire,
        'children',
        `a "text" node carries authored ${detail}; the bare-text emit ignores them; no element is created`,
      )
    }
    const props: Record<string, unknown> = {}
    const content = scalarBinding(s.bindings) ?? s.content
    if (content !== undefined) props['text'] = content
    const el: MinimalElement = { wire, type: s.type, props, childOrder: [] }
    if (s.forkKey !== undefined) el.forkKey = s.forkKey
    return { el }
  }
  const props: Record<string, unknown> = {}
  const styles: string[] = []
  for (const [k, v] of Object.entries(s.props ?? {})) props[`prop:${k}`] = v
  for (const [k, v] of Object.entries(s.css ?? {})) {
    // R6 — css.cssDef is never a `css:cssDef` set prop (D4): the rules ride
    // the element's `styles` field for the sweep coalescer (STL-1)
    if (k === 'cssDef') {
      styles.push(...cssDefRules(v))
      continue
    }
    props[`css:${k}`] = v
  }

  // component-link layer: a resolved def object supplies the consumer's
  // children (prototype-as-child: the def links the children, deciding their
  // element type + ancestry suffix). The consumer keeps its OWN type unless it
  // is a pure link consumer (no scalar binding) — a node that is ALSO a values
  // child keeps its authored type so the diff never re-creates it (type
  // changes would replace the element and break element identity). D8/DFC-1..3:
  // the chain is scoped to the allowed gate (linkChainAllowed); a BLOCKED def
  // (seam-target, count mismatch, non-zero offset) never re-types the host or
  // invents def children — the real children keep their own wires, types and
  // order (blocked defChildren carry the child's OWN type when knowable, else
  // the host's authored type — never the def's re-type spec). SED-1..3 (the
  // delivery-shape ruling): a seam `children`-target keeps its OWN shell with
  // the DEF-ROOT element as its child; a seam `type`-target collapses into
  // the def's element (def type + css); a seam `content`-target delivers text
  // only (the def branch never fires — SED-3).
    const defEntry = findDefBinding(s)
    const def = defEntry?.def
    const seam = defEntry?.seam
    if (def && armIdx === undefined && seam !== 'content') {
      const parentLayers = s.props?.['stress:layers'] ?? ''
      const offset = def.childOffset ?? 0
      const childWires = s.children ?? []
      const allowed = linkChainAllowed(s, def, defEntry!.name)
      // DEFECT #26 (2026-08-19) — the CONSUMER element's own compiled handlers
      // surface here: the def branch turns the consumer's element into the
      // def-fill (SED-1 collapse), keeps it as a shell (SED-2), or emits it as
      // the P-EMIT-3 host / blocked-D8 host — in every case the element that
      // renders in the DOM IS the consumer's element, so its handlers must
      // attach (the plain path-state branch is unreachable in this branch).
      mergeHandlerProps(props, nodeById, s.nodeId)
      if (seam === 'children' || (allowed && childWires.length === 0)) {
        const layersSuffix =
          def.childLayersSuffix && parentLayers ? `${parentLayers}|${def.childLayersSuffix}` : undefined
        const seamTarget = (s.anchors ?? []).find(
          (a) => (a.role === 'target' || a.role === 'duplex') && typeof a.target === 'string' && a.target === defEntry!.name,
        )
        const protos = seamTarget ? defPrototypesFor(seamTarget.link, scope) : []
        const defRootProto = seamTarget ? defRootPrototypeFor(seamTarget.link, scope) : undefined
        if (seam === 'children') {
          // SED-2 — SHELL + DEF-ROOT CHILD (B1 clarification 2026-08-14):
          // the consumer NEVER collapses — it keeps its OWN element, its OWN
          // authored text and its OWN authored children UNTOUCHED; the
          // anchor layer's DEF-ROOT element (def type + css incl. cssDef
          // rules) joins as an ADDITIONAL child. `div(shell text) >
          // [p(authored), nav.nav-bar > logo]` — the component rule for a
          // children-target: original node data as-is, prototype node added.
          // The shell element goes through the SHARED finalizer
          // (makeSeamShellEl — also used by the nested branch) so the
          // always-performed operations cannot drift (DEFECT #4).
const rootWire = `${wire}:0`
          // DEFECT #25 — the fill's real node chain: the CONSUMER's full
          // root-down chain (its path-state trace) down to the def-root
          // prototype, matching the placed packets' ancestor chains
          // (placed-child adoption matches the full chain).
          const defChain = [...(s.trace ?? [s.nodeId]), ...(defRootProto?.id ? [defRootProto.id] : [])]
          const rootTree = emitDefRootElement(def, rootWire, defRootProto, protos, layersSuffix, nodeById, pathCtx, defChain, nodeIdAttr, scope, authoredIdToWire)
          stampNodeId(props, s.nodeId, undefined, nodeIdAttr)
          const el = makeSeamShellEl(wire, s.type, props, s.content, [...childWires, rootWire], styles, s.forkKey)
          return { el, defChildren: rootTree.flat }
        }
      if (seam === 'type') {
        // SED-1 — SHELL COLLAPSE: the consumer element IS the def's element
        // (def type + css incl. cssDef rules); the def's children emit as its
        // seam-wired children; NO separate def-root element renders.
        const defCss = defRootProto?.css ?? (def as { css?: Record<string, unknown> }).css
        if (defCss) {
          for (const [k, v] of Object.entries(defCss)) {
            if (k === 'cssDef') {
              styles.push(...cssDefRules(v))
              continue
            }
            // AN-51 §5.5 — `defRootProto.css` is COMPILED state (already text);
            // the `def.css` PAYLOAD FALLBACK has not crossed a state boundary,
            // so its style is normalised through the same helper (a string is
            // returned unchanged, making the compiled arm a no-op).
            props[`css:${k}`] = k === 'style' ? normalizeStyleValue(v, s.nodeId) : v
          }
        }
        // DEFECT #25 (2026-08-19) — the SED-1 collapse is the DEF'S element:
        // the def's authored props surface as `prop:*` (def wins over any
        // consumer-authored prop of the same name — the def data is the
        // element), and the def's content lands as the text when the consumer
        // carries no scalar binding of its own.
        if (def.props) {
          for (const [k, v] of Object.entries(def.props)) props[`prop:${k}`] = v
        }
        // DEFECT #20 — the SED-1 def-fill prune: a destroyed adopted def
        // child's element never surfaces (flatMap skips the pair)
        const defChain = [...(s.trace ?? [s.nodeId]), ...(defRootProto?.id ? [defRootProto.id] : [])]
        const trees = (def.children ?? []).flatMap((spec, i) =>
          defChildPruned(protos[i]) ? [] : [emitDefChildTree(spec, i, wire, protos[i], layersSuffix, nodeById, pathCtx, defChain, nodeIdAttr, scope, authoredIdToWire)])
        const bound = scalarBinding(s.bindings)
        if (bound !== undefined) props['text'] = bound
        else if (def.content !== undefined) emitTextProp(props, def.content, (defRootProto as { base?: { bodyRuns?: BodyRun[] } } | undefined)?.base?.bodyRuns)
        const adopted = adoptPlacedChildren(pathCtx, defChain, defRootProto?.id)
        stampNodeId(props, s.nodeId, undefined, nodeIdAttr)
        const el: MinimalElement = { wire, type: def.type, props, childOrder: [...trees.map((t) => t.el.wire), ...(adopted ?? [])] }
        if (styles.length > 0) el.styles = styles
        if (s.forkKey !== undefined) el.forkKey = s.forkKey
        return { el, defChildren: trees.flatMap((t) => t.flat) }
      }
      // non-seam empty-host def-fill (P-EMIT-3, the fork-stress leaf clones):
      // the def's children — recursed through the def's spec tree (deliverable
      // children) or the bind-specs — become the host's emitted children. The
      // pre-minted prototypes (the seam registry, in def-children order)
      // enrich the elements with the real css/props and resolve NESTED seam
      // consumers. Wires are synthetic — never the prototypes' ids.
      // DEFECT #20 — the P-EMIT-3 def-fill prune (same rule).
      const defChain = [...(s.trace ?? [s.nodeId]), ...(defRootProto?.id ? [defRootProto.id] : [])]
      const trees = def.children.flatMap((spec, i) =>
        defChildPruned(protos[i]) ? [] : [emitDefChildTree(spec, i, wire, protos[i], layersSuffix, nodeById, pathCtx, defChain, nodeIdAttr, scope, authoredIdToWire)])
      const bound = scalarBinding(s.bindings)
      if (bound !== undefined) props['text'] = bound
      const type = bound !== undefined ? s.type : def.type
      const adopted = adoptPlacedChildren(pathCtx, defChain, defRootProto?.id)
      stampNodeId(props, s.nodeId, undefined, nodeIdAttr)
      const el: MinimalElement = { wire, type, props, childOrder: [...trees.map((t) => t.el.wire), ...(adopted ?? [])] }
      if (styles.length > 0) el.styles = styles
      if (s.forkKey !== undefined) el.forkKey = s.forkKey
      return { el, defChildren: trees.flatMap((t) => t.flat) }
    }
    const reTyped: MinimalElement[] = []
    // D8/DFC-1..3 — a BLOCKED def still lets every REAL child join the set as
    // its own element (no drops, no re-typing, no synthetic wires): the real
    // children carry their OWN type when knowable (else the host's authored
    // type) and their own css/props — never the def's re-type spec.
    const specs: Array<{ bind: string; type: string; content?: unknown; css?: Record<string, unknown>; props?: Record<string, unknown> }> =
      allowed
        ? def.children
        : childWires.map((_, i) => ({ bind: String(i), type: s.type }))
    // DEFECT #20 (2026-08-16) — the blocked-def/nodeById path: a DESTROYED
    // adopted def child must not synthesize an element (its node data is
    // still in nodeById — the destroyed flag is the signal; its own states
    // already dropped: not actionable). The wire also leaves the consumer's
    // childOrder (filtered below) so diffMinimal never looks for a ghost.
    const destroyedWires = new Set<string>()
    for (let i = 0; i < specs.length; i += 1) {
      const spec = specs[i]!
      const cw = childWires[offset + i]
      // DFC-1/F22 — no synthetic `${wire}:${bind}` wires EXCEPT where the
      // allowed chain fills a CHILDLESS host (the def provides children — the
      // path-emit P-EMIT-3 pin) and the legacy non-link def chain; a BLOCKED
      // def never synthesizes (def children beyond the real children are
      // simply not emitted — no id-less orphans, no dropped wires).
      const resolvedWire = cw ?? (allowed ? `${wire}:${spec.bind}` : undefined)
      if (resolvedWire === undefined) continue
      const cprops: Record<string, unknown> = {}
      if (def.childLayersSuffix && parentLayers) cprops['prop:stress:layers'] = `${parentLayers}|${def.childLayersSuffix}`
      // a REAL child (covered by the def, standalone emission skipped) keeps
      // its OWN authored css/props — the def's css/props are a fallback only
      // for synthetic children with no graph node behind them. It ALSO keeps
      // its OWN children: a real child may itself have a child subtree (the
      // next layer), which the emitted element must adopt so diffMinimal
      // nests them (the "boxes must nest" contract). For a path-state child
      // the wire is its pathKey — the node id comes from the emit context.
      const childNodeId = pathCtx?.pathNodeOf.get(resolvedWire) ?? resolvedWire
      const childNode = nodeById?.get(childNodeId) as unknown as { type?: string; css?: Record<string, unknown>; props?: Record<string, unknown>; children?: Array<{ id: string }>; destroyed?: boolean } | undefined
      // DEFECT #20 + REQ-GAP-11 (2026-08-22): a destroyed adopted def child
      // must not synthesize an element. Pre-eviction its node sat in nodeById
      // with `destroyed` set (the signal); post-eviction (the self-evicting
      // sweep — nodeById = allNodes() = the live-tree scan) it is ABSENT. For
      // a REAL child (the blocked-def path — `allowed` false) absence from a
      // PRESENT nodeById means destroyed-or-unregistered: prune the wire the
      // same way. A caller emitting with NO nodeById keeps the type/props
      // fallback (DFC-F1/F1b emit raw states without a node map). The
      // `allowed` def-spec path keeps the spec-data fallback (synthetic def
      // children).
      if (childNode?.destroyed === true || (!allowed && nodeById != null && childNode === undefined)) {
        destroyedWires.add(resolvedWire)
        continue
      }
      for (const [k, v] of Object.entries(childNode?.css ?? spec.css ?? {})) {
        // AN-51 §5.5 — `childNode.css` is COMPILED state (already text); the
        // `spec.css` PAYLOAD FALLBACK (a synthetic def child emitted with no
        // node map — the documented DFC-F1/F1b raw-state emit) is normalised
        // through the same helper (a string is a no-op).
        cprops[`css:${k}`] = k === 'style' ? normalizeStyleValue(v, childNodeId) : v
      }
      for (const [k, v] of Object.entries(childNode?.props ?? spec.props ?? {})) cprops[`prop:${k}`] = v
      // ENG-BODYRUNS-WIRE-REF-PATHSTATE — the re-typed def child's text consults
      // the child's own base.bodyRuns (interleaves instead of flattening).
      if (allowed) emitTextProp(cprops, spec.content, (childNode as { base?: { bodyRuns?: BodyRun[] } } | undefined)?.base?.bodyRuns)
      const childOrder = pathCtx?.pathStateChildren.get(resolvedWire)
        ?? (childNode ? (childNode.children ?? []).map((c) => c.id) : [])
      // D8 — a blocked def never re-types: the covered real child keeps its
      // OWN type (when knowable) — never the def spec's re-type target
      const type = allowed ? spec.type : (childNode?.type as string | undefined) ?? s.type
      stampNodeId(cprops, childNodeId, undefined, nodeIdAttr)
      reTyped.push({ wire: resolvedWire, type, props: cprops, childOrder })
    }
    if (allowed) {
      // the def decides the consumer's type + child order (1:1 re-typing)
      const order = [...childWires.slice(0, offset).filter((w) => !destroyedWires.has(w)), ...reTyped.map((c) => c.wire)]
      const bound = scalarBinding(s.bindings)
      if (bound !== undefined) props['text'] = bound
      const type = bound !== undefined ? s.type : def.type
      stampNodeId(props, s.nodeId, undefined, nodeIdAttr)
      const el: MinimalElement = { wire, type, props, childOrder: order }
      if (styles.length > 0) el.styles = styles
      if (s.forkKey !== undefined) el.forkKey = s.forkKey
      return { el, defChildren: reTyped }
    }
    // DFC-1..3 — blocked: the host emits its OWN type + authored children in
    // their own order; no drops, no re-typing, no synthetic wires. The real
    // children (no standalone state in this set) join as their own elements.
    const bound = scalarBinding(s.bindings)
    const content = bound !== undefined ? bound : s.content
    emitTextProp(props, content, s.bodyRuns)
    if (
      (s.anchors ?? []).some((a) => a.role === 'container')
      && (s.children ?? []).length === 0
      && content === undefined
      && !isInterleaving(s.bodyRuns)
      && (s.css?.style === undefined || s.css.style === '')
    ) {
      hideEmptyContainer(props)
    }
    stampNodeId(props, s.nodeId, undefined, nodeIdAttr)
    const el: MinimalElement = { wire, type: s.type, props, childOrder: [...childWires].filter((w) => !destroyedWires.has(w)) }
    if (styles.length > 0) el.styles = styles
    if (s.forkKey !== undefined) el.forkKey = s.forkKey
    return { el, defChildren: reTyped }
  }

  const bound = scalarBinding(s.bindings)
  const content = bound !== undefined ? bound : s.content
  emitTextProp(props, content, s.bodyRuns)
  // EMPTY-OWNER (user rules 2026-08-14) — a placement-owner container with
  // NO children at render time emits `display: none` UNLESS it carries
  // renderable information of its own: an authored TEXT content or an
  // authored inline `css.style` (an empty drop-zone must not clutter the
  // page — the modal overlay / empty sidebar case — but a container that
  // renders something — the path-fork/fork-stress tree leaves with their
  // levelCss styling and badge pseudo-elements — is content, not chrome).
  // An AUTHORED display declaration also wins (author intent overrides
  // emptiness). Applies to the container's own element wherever it emits
  // (plain, blocked-def and fork arms — a container with a def is non-empty
  // by construction). A `bodyRuns`-present node renders something, so it is
  // NON-empty (M4).
  const emptyOwnerHide =
    (s.anchors ?? []).some((a) => a.role === 'container')
    && (s.children ?? []).length === 0
    && s.content === undefined
    && !isInterleaving(s.bodyRuns)
    && (s.css?.style === undefined || s.css.style === '')
  if (emptyOwnerHide) hideEmptyContainer(props)
  if (armIdx === undefined) {
    const node = nodeById?.get(s.nodeId)
    const handlers = node ? (node.handlers ?? []) : []
    for (const h of handlers) {
      if (h && typeof h === 'object' && typeof h.event === 'string') props[`on:${h.event}`] = true
    }
    stampNodeId(props, s.nodeId, undefined, nodeIdAttr)
    const el: MinimalElement = { wire, type: s.type, props, childOrder: [...(s.children ?? [])] }
    if (styles.length > 0) el.styles = styles
    if (s.forkKey !== undefined) el.forkKey = s.forkKey
    return { el }
  }
  // fork arms are leaves in this page (no children on the themed divs)
  stampNodeId(props, s.nodeId, undefined, nodeIdAttr)
  const el: MinimalElement = { wire, type: s.type, props, childOrder: [] }
  if (styles.length > 0) el.styles = styles
  if (s.forkKey !== undefined) el.forkKey = s.forkKey
  return { el }
}

// ENG-INLINE-ORDER — re-export the run-encoding surface so src/index.ts can
// expose it (the emit seam and the adapters share this module).
export { encodeRuns, decodeRuns, isBodyEncoded } from './body-runs.js'
export type { BodyRun } from './body-runs.js'

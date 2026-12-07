/**
 * R2-UNION — the family-mode pass-2 union + the held placement-skip fix.
 *
 * CONTRACT (the only input): `docs/specs/r2-union-implementation.md`
 *   §1 invariants — (1) the per-focus path stays byte-identical, (2) no public
 *   API change (the focus set + silenced count live in a leaf module),
 *   (3) resolution is reachability-scoped on the UNION path only, (4) a skipped
 *   placement node is not updated at all (no store, no render, no phase),
 *   (5) no test is weakened / no wall-clock assertions.
 *   §2 design (2.1 reason-aware dirty + pinned order, 2.2 skip pre-pass,
 *   2.3 partition, 2.4 union compile, 2.5 phases/events, 2.6 focus module,
 *   2.7 reachability gates).
 *   §3 red list R2-U1..R2-U10 — the `it` names below carry those ids.
 *   Prerequisite: `docs/defects.md` `PLACEMENT-SKIP-STILL-RENDERS`
 *   (`docs/decisions.md` `PLACEMENT-SKIP-IS-NOT-AN-UPDATE`).
 *
 * RED-FIRST (AGENTS.md item 8). Written against the pre-change tree; the
 * measured red set and the reason each case is red is recorded in the branch's
 * report. Cases that are GREEN by construction before the change are marked
 * "CONTROL" in their title and are fail-state controls, never weakenings.
 *
 * OBSERVABILITY RULES used below:
 *  - No wall-clock assertions anywhere (contract §1.5).
 *  - `settle()` is the repo's two-macrotask flush drain (phases.test.ts:21).
 *  - The union compile is driven directly (compileFocus set/cleared around
 *    `compile`) where the case is about the COMPILE GATES (U1/U2/U3/U9); the
 *    flush-level cases (U4-U8/U10) drive a real `Supervisor` and read
 *    `takePass2States()` / the event bridge / the phase handlers.
 *  - All fixtures use explicit ids (two-world order comparisons normalize the
 *    ids by ROLE, never by raw id).
 */
import { describe, it, expect, vi, beforeEach, afterEach, type MockInstance } from 'vitest'
import { Node, reconcileParentTargets } from '../../src/core/node.js'
import { Supervisor, focusedSliceFor } from '../../src/core/supervisor.js'
import { EventBridge, type PreemptEvent } from '../../src/core/events.js'
import { createLinkHub, translateLegacy } from '../../src/core/translate.js'
import { rowsMint } from '../../src/core/ops.js'
import { registerDefPrototypes } from '../../src/core/registry.js'
import { childOf, familyLink } from '../helpers/fixtures.js'
import type { CompiledState, CompileResult, LinkConfigNameHub, NodeBaseData } from '../../src/core/types.js'

/* ------------------------------------------------------------------ */
/* harness                                                             */
/* ------------------------------------------------------------------ */

/** The new leaf module (`docs/specs/r2-union-implementation.md` §2.6). Its
 *  absence IS the red seam for the gate-scope cases (the `state-cache.ts`
 *  precedent, `tests/unit/state-memo.test.ts:88-95`). */
type FocusModule = typeof import('../../src/core/compile-focus.js')

async function loadFocus(): Promise<FocusModule | null> {
  try {
    return await import('../../src/core/compile-focus.js')
  } catch {
    return null
  }
}

async function focusOrFail(): Promise<FocusModule> {
  const m = await loadFocus()
  expect(m, 'src/core/compile-focus.ts must exist (R2 contract §2.6 — the focus-set leaf module)').not.toBeNull()
  return m as FocusModule
}

/** Set the union focus set, compile once, always clear (never leak the global
 *  into another case). */
async function unionCompile(node: Node, slice: Node[], ids: string[]): Promise<CompileResult> {
  const focus = await focusOrFail()
  focus.setCompileFocus(new Set(ids))
  try {
    return node.compile(slice)
  } finally {
    focus.setCompileFocus(null)
  }
}

/** Two macrotask turns drain the scheduled flush cascade (phases.test.ts:21). */
function settle(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0)).then(
    () => new Promise<void>((resolve) => setTimeout(resolve, 0)),
  )
}

function mkNode(id: string, type = 'div', h?: LinkConfigNameHub): Node {
  return new Node({ type }, h, id)
}

function familyRoot(h: LinkConfigNameHub, id: string): Node {
  const root = mkNode(id, 'app', h)
  familyLink(root, 'rootNode')
  return root
}

/** A component provider anchor on the shared hub link for `name`. */
function provide(node: Node, h: LinkConfigNameHub, name: string, value: unknown): void {
  const a = node.addAnchor('source', name, {}, h.linkFor(name, 'component'))
  expect(a, `provider anchor for "${name}" on ${node.id} must be admitted`).not.toBeNull()
  a!.value = value
}

/** A component target anchor on the shared hub link for `name`. */
function consume(node: Node, h: LinkConfigNameHub, name: string): void {
  const a = node.addAnchor('target', name, {}, h.linkFor(name, 'component'))
  expect(a, `target anchor for "${name}" on ${node.id} must be admitted`).not.toBeNull()
}

/** JSON-safe projection of one compiled state (object identity is never
 *  compared — the union may reuse or rebuild state objects). */
function proj(cs: CompiledState): Record<string, unknown> {
  return {
    nodeId: cs.nodeId,
    pathKey: cs.pathKey,
    forkKey: cs.forkKey,
    bindings: JSON.parse(JSON.stringify(cs.bindings)) as unknown,
    content: cs.content,
    unresolved: cs.unresolved.map((u) => u.referenceName),
  }
}

/** Snapshot of the supervisor's NON-draining resolved store (the read a
 *  skipped node's "stored states unchanged" assertion needs). */
function storedSnapshot(sup: Supervisor, id: string): Record<string, unknown>[] {
  return sup.getResolvedStates(id).map((cs) => proj(cs))
}

/** The drained pass-2 map as a JSON-safe projection. */
function pass2Projection(states: Map<string, CompiledState[]>): [string, Record<string, unknown>[]][] {
  return [...states.entries()]
    .map(([id, arr]): [string, Record<string, unknown>[]] => [id, arr.map((cs) => proj(cs))])
    .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
}

/** Normalize node ids to ROLE names inside any string (two-world comparisons). */
function roleNormalizer(byId: Map<string, string>): (text: string) => string {
  const entries = [...byId.entries()].sort((a, b) => b[0].length - a[0].length)
  return (text: string) => {
    let out = text
    for (const [id, role] of entries) out = out.split(id).join(role)
    return out
  }
}

/** Replace every raw id in a pass-2 projection with the node's role. */
function roleProjection(
  states: Map<string, CompiledState[]>,
  byId: Map<string, string>,
): [string, string[]][] {
  const norm = roleNormalizer(byId)
  const roleOf = (id: string): string => byId.get(id) ?? id
  return [...states.entries()]
    .map(([id, arr]): [string, string[]] => [
      roleOf(id),
      arr
        .map((cs) => norm(JSON.stringify({ nodeId: roleOf(cs.nodeId), pathKey: cs.pathKey, forkKey: cs.forkKey, bindings: cs.bindings, content: cs.content })))
        .sort(),
    ])
    .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
}

type StateEvent = Extract<PreemptEvent, { type: 'state' }>

function stateEventsOf(bridge: EventBridge): StateEvent[] {
  const out: StateEvent[] = []
  bridge.subscribe('state', (env) => {
    for (const e of env.events) if (e.type === 'state') out.push(e)
  })
  return out
}

let warnSpy: MockInstance<typeof console.warn>

beforeEach(async () => {
  warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
  const focus = await loadFocus()
  focus?.resetCompileFocusForTests()
})

afterEach(async () => {
  const focus = await loadFocus()
  focus?.resetCompileFocusForTests()
  vi.restoreAllMocks()
})

/** Warn lines with EVERY argument stringified (node.ts warns in two parts:
 *  `console.warn('unresolved-reference at', pathKey)`). */
function warnLines(): string[] {
  return warnSpy.mock.calls.map((c) => c.map((arg) => String(arg ?? '')).join(' '))
}

function warnsMatching(needle: string): string[] {
  return warnLines().filter((line) => line.includes(needle))
}

/** The pathKeys of `unresolved-reference` console warns (node.ts warns as
 *  `console.warn('unresolved-reference at', pathKey)` — compare the ARGUMENT,
 *  never a substring: "root" is a prefix of every pathKey). */
function unresolvedWarnKeys(): string[] {
  return warnSpy.mock.calls
    .filter((c) => String(c[0] ?? '') === 'unresolved-reference at')
    .map((c) => String(c[1] ?? ''))
}

/* ------------------------------------------------------------------ */
/* value-record fixtures (rows-mint is the ONE provenance site)        */
/* ------------------------------------------------------------------ */

interface ValueRecordCase {
  h: LinkConfigNameHub
  root: Node
  creator: Node
  record: Node
  recordHost: Node
  field: string
}

/** A rows-minted VALUE RECORD (`valueRecord === true`) providing `field`
 *  under its creator, plus a second (disjoint) host subtree for a consumer. */
function valueRecordCase(prefix: string, field: string, value: unknown): ValueRecordCase {
  const h = createLinkHub()
  registerDefPrototypes(h.linkFor(`${prefix}-def`, 'component'), [new Node({ type: 'li' }, h, `${prefix}-proto`)])
  const root = familyRoot(h, `${prefix}-root`)
  const creator = childOf(root, mkNode(`${prefix}-creator`, 'section', h))
  const recordHost = childOf(root, mkNode(`${prefix}-rhost`, 'div', h))
  const minted = rowsMint(
    {
      kind: 'rows-mint',
      target: creator,
      hookName: 'items',
      mintKind: 'component',
      prototypeName: `${prefix}-def`,
      rows: [{ [field]: value } as unknown as NodeBaseData],
      sourceName: `${prefix}-rows`,
    },
    { hub: h, nodes: new Map<string, Node>() },
  )
  const record = creator.children.find((c) => c.id === minted.minted[0])
  expect(record, 'fixture: the rows-mint must produce one value record').toBeDefined()
  return { h, root, creator, record: record!, recordHost, field }
}

/* ================================================================== */
/* R2-U1 (S1) — a disjoint consumer is NOT a consumption               */
/* ================================================================== */

describe('R2-U1 — the union keeps a value record rendered when its consumer is disjoint', () => {
  it('R2-U1 — reachability-scoped consumption: the union emits X, no value-record-drop, X stays in takePass2States (per-focus control unchanged)', async () => {
    const c = valueRecordCase('u1', 'u1-a', 'u1-value')
    const { h, root, recordHost } = c
    // Y: a DISJOINT consumer of the record's field name.
    const Y = childOf(recordHost, mkNode('u1-Y', 'span', h))
    consume(Y, h, 'u1-a')

    // The union of the two dirty nodes' focused slices.
    const slice = [...focusedSliceFor(c.record, [root, c.record, Y]), ...focusedSliceFor(Y, [root, c.record, Y])]
    const seen = new Set<string>()
    const unionSlice = slice.filter((n) => (seen.has(n.id) ? false : (seen.add(n.id), true)))
    expect(unionSlice.map((n) => n.id)).toContain(Y.id)
    expect(unionSlice.map((n) => n.id)).toContain(c.record.id)

    // (1) The END-TO-END flush: X and Y are both dirty (the state-slice on the
    // record dirties its field consumers — Y). The union must keep X.
    const sup = new Supervisor({ hub: h, compileMode: 'family' })
    for (const n of [root, c.creator, c.record, recordHost, Y]) sup.registerNode(n)
    expect(sup.apply({
      kind: 'state-slice',
      node: c.record,
      mutation: [{ targetProp: 'content', mode: 'replace', value: 'u1-new' }],
    }).status).toBe('applied')
    await settle()

    const states = sup.takePass2States()
    expect(states.has(c.record.id), 'the union flush must re-emit the unconsumed value record').toBe(true)
    expect(states.get(c.record.id)!.map((cs) => cs.nodeId)).toEqual([c.record.id])
    expect(warnsMatching('value-record-drop'), 'no value-record-drop: Y cannot reach X').toEqual([])
    expect(sup.getResolvedStates(c.record.id), 'the record keeps a stored state').not.toEqual([])

    // (2) The union COMPILE, directly: focus set present ⇒ the scoped gate keeps X.
    const union = await unionCompile(root, unionSlice, [Y.id, c.record.id])
    expect(union.actionable.some((cs) => cs.nodeId === c.record.id), 'the union must emit X').toBe(true)
    expect(warnsMatching('value-record-drop')).toEqual([])

    // (3) CONTROL — today's slice-wide gates (no focus set) are the false
    // positive the scope removes: the SAME slice drops X (S1's naive union).
    const naive = root.compile(unionSlice)
    expect(naive.actionable.some((cs) => cs.nodeId === c.record.id), 'CONTROL: slice-wide gates drop X').toBe(false)
    expect(warnsMatching('value-record-drop').length, 'CONTROL: the naive union warns the drop').toBeGreaterThan(0)

    // (4) CONTROL — the per-focus path (X's own slice, X focused) emits X.
    const perFocus = root.compile(focusedSliceFor(c.record, [root, c.record, Y]), { focusNodeId: c.record.id })
    expect(perFocus.actionable.some((cs) => cs.nodeId === c.record.id), 'CONTROL: per-focus emits X').toBe(true)
  })
})

/* ================================================================== */
/* R2-U2 (S2) — the focus's own disposition is unchanged               */
/* ================================================================== */

describe('R2-U2 — a disjoint consumer never perturbs the focus’s own disposition', () => {
  it('R2-U2 — a REACHABLE consumer still drops the record; a disjoint consumer of the same name binds nothing', async () => {
    const c = valueRecordCase('u2', 'u2-a', 'u2-value')
    const { h, root, recordHost } = c
    // A reachable consumer: a child of the record itself (X's own subtree).
    const Xchild = childOf(c.record, mkNode('u2-Xchild', 'span', h))
    consume(Xchild, h, 'u2-a')
    // A disjoint consumer of the same name.
    const Y = childOf(recordHost, mkNode('u2-Y', 'span', h))
    consume(Y, h, 'u2-a')

    const unionSlice: Node[] = [root, c.creator, c.record, Xchild, recordHost, Y]

    const union = await unionCompile(root, unionSlice, [c.record.id, Y.id, Xchild.id])
    // Own disposition unchanged: the reachable consumer still consumes X.
    expect(union.actionable.some((cs) => cs.nodeId === c.record.id), 'reachable ⇒ still dropped').toBe(false)
    expect(warnsMatching(`value-record-drop at ${c.record.pathKey}`).length).toBe(1)
    // ...and the disjoint consumer Y resolves NOTHING from X (S2's other half).
    const yStates = union.actionable.filter((cs) => cs.nodeId === Y.id)
    expect(yStates).toHaveLength(1)
    expect(yStates[0]!.bindings['u2-a']).toBeUndefined()
    expect(yStates[0]!.unresolved.map((u) => u.referenceName)).toEqual(['u2-a'])

    // CONTROL — per-focus on X's own slice gives the identical disposition.
    const perFocus = root.compile(focusedSliceFor(c.record, [root, c.record, Xchild]), { focusNodeId: c.record.id })
    expect(perFocus.actionable.some((cs) => cs.nodeId === c.record.id)).toBe(false)
  })
})

/* ================================================================== */
/* R2-U3 (S3) — the fallback drop reason is reachability-scoped        */
/* ================================================================== */

describe('R2-U3 — a disjoint provider never supplies a drop reason; a reachable one still does', () => {
  it('R2-U3a — hub fallback: a disjoint prototype provider does not turn none→term in the union (per-focus keeps today’s reason)', async () => {
    const h = createLinkHub()
    const root = familyRoot(h, 'u3a-root')
    const Y = childOf(root, mkNode('u3a-Y', 'div', h))
    consume(Y, h, 'u3a-a')
    // A prototype provider sharing the hub link — disjoint from Y.
    const proto = mkNode('u3a-proto', 'section', h)
    familyLink(proto, 'component')
    provide(proto, h, 'u3a-a', { from: 'proto' })

    const union = await unionCompile(root, [root, Y], [Y.id])
    expect(union.actionable.filter((cs) => cs.nodeId === Y.id).map((cs) => cs.unresolved.map((u) => u.referenceName))).toEqual([['u3a-a']])
    expect(union.dropped.some((d) => d.arm[0] === Y.id && d.reason === 'prototype-terminated'), 'union: disjoint ⇒ no term').toBe(false)

    // CONTROL — the per-focus path keeps today's slice-wide/hub gate.
    const perFocus = root.compile([root, Y], { focusNodeId: Y.id })
    expect(perFocus.dropped.some((d) => d.arm[0] === Y.id && d.reason === 'prototype-terminated'), 'per-focus: today’s reason').toBe(true)
  })

  it('R2-U3b — slice fallback: a disjoint non-viable provider IN the union slice does not supply the reason', async () => {
    // Per-node (unshared) hubs so the fallback takes the SLICE scan, not the
    // per-name hub branch.
    const root = mkNode('u3b-root', 'app', createLinkHub())
    familyLink(root, 'rootNode')
    const proto = mkNode('u3b-proto', 'section', createLinkHub())
    familyLink(proto, 'component')
    const protoChild = childOf(proto, mkNode('u3b-src', 'div', createLinkHub()))
    provide(protoChild, protoChild.hubFor!, 'u3b-a', { from: 'proto' })
    const Y = childOf(root, mkNode('u3b-Y', 'div', createLinkHub()))
    consume(Y, Y.hubFor!, 'u3b-a')

    const union = await unionCompile(root, [root, Y, proto, protoChild], [Y.id])
    expect(union.dropped.some((d) => d.arm[0] === Y.id), 'union: the disjoint provider is not a fallback').toBe(false)
    expect(union.actionable.filter((cs) => cs.nodeId === Y.id).map((cs) => cs.unresolved.map((u) => u.referenceName))).toEqual([['u3b-a']])

    // CONTROL — the same slice without a focus set keeps the slice-wide gate.
    const perFocus = root.compile([root, Y, proto, protoChild], { focusNodeId: Y.id })
    expect(perFocus.dropped.some((d) => d.arm[0] === Y.id && d.reason === 'prototype-terminated')).toBe(true)
  })

  it('R2-U3c — a REACHABLE (subtree) non-viable provider still supplies its drop reason', async () => {
    const root = mkNode('u3c-root', 'app', createLinkHub())
    familyLink(root, 'rootNode')
    const Y = childOf(root, mkNode('u3c-Y', 'div', createLinkHub()))
    consume(Y, Y.hubFor!, 'u3c-a')
    // A destroyed provider INSIDE Y's subtree — reachable, non-viable.
    const dead = childOf(Y, mkNode('u3c-dead', 'span', createLinkHub()))
    provide(dead, dead.hubFor!, 'u3c-a', { from: 'dead' })
    dead.markDestroyed()

    const union = await unionCompile(root, [root, Y, dead], [Y.id])
    expect(union.dropped.some((d) => d.arm[0] === Y.id && d.reason === 'owner-terminated'), 'reachable ⇒ the reason survives').toBe(true)
  })
})

/* ================================================================== */
/* R2-U4 (S4/order) — the pinned order + the full-tree oracle          */
/* ================================================================== */

interface U4World {
  h: LinkConfigNameHub
  root: Node
  all: Node[]
  leaves: [Node, Node]
  byId: Map<string, string>
}

interface U4Built extends U4World {
  /** insertion order for the two state-slice applies (the dirty order) */
  applyOrder: [Node, Node]
}

function makeU4World(seed: string, reversed: boolean): U4Built {
  const h = createLinkHub()
  const role = (r: string): string => `${seed}-${r}`
  const byId = new Map<string, string>()
  const track = (roleName: string, n: Node): Node => {
    byId.set(n.id, roleName)
    return n
  }
  const root = track('root', familyRoot(h, role('root')))
  consume(root, h, 'u4-v')
  const A = track('A', childOf(root, mkNode(role('A'), 'div', h)))
  const L1 = track('L1', childOf(A, mkNode(role('L1'), 'div', h)))
  const P1 = track('P1', childOf(L1, mkNode(role('P1'), 'span', h)))
  provide(P1, h, 'u4-v', 'p1')
  const B = track('B', childOf(root, mkNode(role('B'), 'div', h)))
  const L2 = track('L2', childOf(B, mkNode(role('L2'), 'div', h)))
  const P2 = track('P2', childOf(L2, mkNode(role('P2'), 'span', h)))
  provide(P2, h, 'u4-v', 'p2')
  return {
    h, root,
    all: [root, A, L1, P1, B, L2, P2],
    leaves: [L1, L2],
    byId,
    applyOrder: reversed ? [L2, L1] : [L1, L2],
  }
}

interface U4Flush {
  states: Map<string, CompiledState[]>
  rootBefore: Record<string, unknown>[]
  rootAfter: Record<string, unknown>[]
}

async function flushU4(w: U4World, order: [Node, Node]): Promise<U4Flush> {
  const sup = new Supervisor({ hub: w.h, compileMode: 'family' })
  for (const n of w.all) sup.registerNode(n)
  // Bootstrap the stored store (the pre-flush ancestor value the union must NOT
  // touch): a full-tree family compile, recorded through the documented
  // bootstrap channel.
  sup.recordResolved(w.root.compile(w.all).actionable)
  const rootBefore = storedSnapshot(sup, w.root.id)
  expect(rootBefore.length, 'fixture: the bootstrap stored the ancestor').toBe(2)
  const values = new Map<Node, string>([[w.leaves[0], 'l1-new'], [w.leaves[1], 'l2-new']])
  for (const leaf of order) {
    expect(sup.apply({
      kind: 'state-slice',
      node: leaf,
      mutation: [{ targetProp: 'content', mode: 'replace', value: values.get(leaf)! }],
    }).status).toBe('applied')
  }
  await settle()
  return { states: sup.takePass2States(), rootBefore, rootAfter: storedSnapshot(sup, w.root.id) }
}

/**
 * R2-U4 — RE-POINTED 2026-12-07 by the owner's §2.6 amendment (recorded
 * reason): the union is FOCUS-ONLY in what it emits and stores. The previous
 * version of this case asserted that the union stores the ancestor's
 * full-context value — that mechanism is exactly what caused the S4 overwrite
 * (the ancestor's stored state replaced by a union-derived copy) and the d12
 * cost (a whole-tree `resolveArms`/`makeCs` pass over every non-focus member).
 * The contract is now:
 *   (1) the union's FOCUS states equal a full-tree `compile(allNodes)` oracle
 *       for those nodes, in either insertion order;
 *   (2) a non-focus ancestor's stored states are UNTOUCHED by the union flush
 *       (it is context; "the ancestors' HTML doesn't change");
 *   (3) the SINGLE-focus path still stores its slice members exactly as before
 *       (the union is additive) — including the known per-focus partial-slice
 *       overwrite of an ancestor (S4's pre-existing artifact, not a union
 *       behaviour).
 */
describe('R2-U4 — the multi-dirty union is order-independent, focus-only, and leaves the ancestor untouched', () => {
  it('R2-U4 — reversed insertion orders produce identical focus states; the focus states equal the compile(allNodes) oracle; the non-focus ancestor is untouched', async () => {
    const a = makeU4World('u4a', false)
    const b = makeU4World('u4b', true)
    const runA = await flushU4(a, a.applyOrder)
    const runB = await flushU4(b, b.applyOrder)

    // (1) Order independence: the normalized maps (keys + values) are equal.
    expect(roleProjection(runA.states, a.byId)).toEqual(roleProjection(runB.states, b.byId))

    // (2) FOCUS-ONLY: the map holds the two focus leaves and nothing else —
    // no ancestor, no sibling, no provider (the d12 cost shape).
    expect(runA.states.has(a.root.id), 'the ancestor is NOT stored').toBe(false)
    expect([...runA.states.keys()].sort()).toEqual([a.leaves[0].id, a.leaves[1].id].sort())

    // (3) The focus states equal the full-tree oracle for those nodes.
    const oracle = a.root.compile(a.all)
    for (const leaf of a.leaves) {
      const stored = runA.states.get(leaf.id)
      expect(stored, `the focus node ${leaf.id} must be stored`).toBeDefined()
      expect(stored!.map((cs) => proj(cs))).toEqual(oracle.actionable.filter((cs) => cs.nodeId === leaf.id).map((cs) => proj(cs)))
    }

    // (4) The non-focus ancestor's stored states are UNTOUCHED (the union does
    // not derive a replacement value for it).
    expect(runA.rootAfter, 'the ancestor’s stored states must be untouched').toEqual(runA.rootBefore)
    expect(runB.rootAfter, 'the ancestor’s stored states must be untouched').toEqual(runB.rootBefore)
  })

  it('R2-U4b — the SINGLE-focus path still stores its slice members (union additive), including the pre-existing partial-slice ancestor overwrite', async () => {
    const w = makeU4World('u4c', false)
    const sup = new Supervisor({ hub: w.h, compileMode: 'family' })
    for (const n of w.all) sup.registerNode(n)
    sup.recordResolved(w.root.compile(w.all).actionable)

    // ONE dirty node: A (L1's parent) — its focused slice is root + A + L1 + P1
    // (it does NOT contain B's branch).
    expect(sup.apply({
      kind: 'state-slice', node: w.all[1]!, // A
      mutation: [{ targetProp: 'content', mode: 'replace', value: 'u4c-a-new' }],
    }).status).toBe('applied')
    await settle()
    const states = sup.takePass2States()

    // the per-focus path stores EVERY slice member (unchanged behaviour)
    expect(states.has(w.root.id), 'single-focus stores the ancestor').toBe(true)
    expect(states.has(w.leaves[0].id), 'single-focus stores the leaf').toBe(true)
    // ...and the ancestor carries the PARTIAL-slice value (only P1 is reachable
    // from A's slice) — the pre-existing S4 artifact, pinned as unchanged.
    expect(states.get(w.root.id)!.map((cs) => cs.bindings['u4-v'])).toEqual(['p1'])
  })
})

/* ================================================================== */
/* R2-U5 (S6) — the skipped placement node is NOT updated              */
/* ================================================================== */

interface PlacementWorld {
  h: LinkConfigNameHub
  root: Node
  pref: Node
  host: Node
  parent: Node
  /** placement-routed, offers 'fallback', requests [preferred, fallback] ⇒ chosen 'preferred' */
  node: Node
  bridge: EventBridge
  phases: string[]
}

/** The U5/U6(a) world: a skippable placement node whose PARENT is dirty too
 *  (so the parent's compile would refresh it as context today). */
function skippableWorld(prefix: string): PlacementWorld {
  const h = createLinkHub()
  const root = familyRoot(h, `${prefix}-root`)
  const pref = childOf(root, mkNode(`${prefix}-pref`, 'section', h))
  pref.addAnchor('container', 'preferred', {}, h.linkFor('preferred', 'placement'))
  const host = childOf(root, mkNode(`${prefix}-host`, 'div', h))
  host.addAnchor('container', 'fallback', {}, h.linkFor('fallback', 'placement'))
  const parent = childOf(root, mkNode(`${prefix}-parent`, 'div', h))
  const node = childOf(parent, mkNode(`${prefix}-C`, 'span', h))
  node.addAnchor('container', 'fallback', {}, h.linkFor('fallback', 'placement'))
  node.addAnchor('content', 'preferred', {}, h.linkFor('preferred', 'placement'))
  node.addAnchor('content', 'fallback', {}, h.linkFor('fallback', 'placement'))
  const phases: string[] = []
  node.addLayer({
    id: `${prefix}-phases`,
    handlers: [
      { name: 'ac', phase: 'after-compile', body: () => phases.push('C:after-compile') },
      { name: 'ar', phase: 'after-render', body: () => phases.push('C:after-render') },
    ],
  })
  return { h, root, pref, host, parent, node, bridge: new EventBridge(), phases }
}

function wirePlacementWorld(w: PlacementWorld, prefix: string, extra: Node[] = []): Supervisor {
  const sup = new Supervisor({ hub: w.h, events: w.bridge, compileMode: 'family' })
  for (const n of [w.root, w.pref, w.host, w.parent, w.node, ...extra]) sup.registerNode(n)
  // Bootstrap: C's chosen placement is 'preferred' (the pre-flush snapshot).
  sup.recordResolved(w.node.compilePath().actionable)
  expect(w.node.anchors.some((a) => a.role === 'content' && a.target === 'preferred')).toBe(true)
  expect(prefix.length).toBeGreaterThan(0)
  return sup
}

describe('R2-U5 — a skipped placement node is not updated at all (PLACEMENT-SKIP-STILL-RENDERS)', () => {
  it('R2-U5 — irrelevant placement trigger: no state event, no after-compile, NO after-render, states unchanged, absent from takePass2States, no context re-emit', async () => {
    const w = skippableWorld('u5')
    const sup = wirePlacementWorld(w, 'u5')
    const events = stateEventsOf(w.bridge)
    const before = storedSnapshot(sup, w.node.id)
    expect(before.length, 'fixture: the bootstrap stored C’s path states').toBeGreaterThan(0)
    const compilePathSpy = vi.spyOn(w.node, 'compilePath')

    // Parent dirty (its family slice contains C ⇒ the context-refresh half of
    // the defect) + a placement change on a zone C ranks BELOW its choice.
    expect(sup.apply({
      kind: 'state-slice', node: w.parent,
      mutation: [{ targetProp: 'content', mode: 'replace', value: 'u5-parent-new' }],
    }).status).toBe('applied')
    const added = mkNode('u5-X', 'section', w.h)
    expect(sup.apply({ kind: 'placement-attach', node: added, container: w.host, names: ['fallback'] }).status).toBe('applied')
    await settle()

    expect(compilePathSpy, 'the skipped node never compiles').not.toHaveBeenCalled()
    expect(events.filter((e) => e.nodeId === w.node.id), 'no state event for the skipped node').toEqual([])
    expect(w.phases, 'no after-compile, NO after-render for the skipped node').toEqual([])
    expect(storedSnapshot(sup, w.node.id), 'stored states unchanged (no context refresh)').toEqual(before)
    const states = sup.takePass2States()
    expect(states.has(w.node.id), 'absent from the render snapshot ⇒ not re-emitted').toBe(false)
    // NON-VACUOUS: the flush really ran — the survivors emitted + rendered.
    expect(states.has(w.parent.id)).toBe(true)
    expect(states.has(w.host.id)).toBe(true)
    expect(states.has(added.id)).toBe(true)
  })

  it('R2-U5b — a flush whose only live dirty node is skipped fires no compile, no state event and no after-render', async () => {
    const w = skippableWorld('u5b')
    const sup = wirePlacementWorld(w, 'u5b')
    const events = stateEventsOf(w.bridge)
    const before = storedSnapshot(sup, w.node.id)
    const compilePathSpy = vi.spyOn(w.node, 'compilePath')

    const added = mkNode('u5b-X', 'section', w.h)
    expect(sup.apply({ kind: 'placement-attach', node: added, container: w.host, names: ['fallback'] }).status).toBe('applied')
    // The other dirty nodes die before the flush ⇒ the skipped node is the only
    // live dirty node left.
    w.host.markDestroyed()
    added.markDestroyed()
    await settle()

    expect(compilePathSpy).not.toHaveBeenCalled()
    expect(events.filter((e) => e.nodeId === w.node.id)).toEqual([])
    expect(w.phases).toEqual([])
    expect(storedSnapshot(sup, w.node.id)).toEqual(before)
    expect([...sup.takePass2States().keys()]).toEqual([])
  })
})

/* ================================================================== */
/* R2-U6 (S6 reasoning) — reason-aware + chosenName === null           */
/* ================================================================== */

describe('R2-U6 — the skip is reason-aware and never fires without a named placement', () => {
  it('R2-U6a — a node dirtied by an irrelevant placement change AND a content write still updates', async () => {
    const w = skippableWorld('u6a')
    const sup = wirePlacementWorld(w, 'u6a')
    const events = stateEventsOf(w.bridge)
    const compilePathSpy = vi.spyOn(w.node, 'compilePath')

    // The content write (non-placement reason) and the placement change land in
    // ONE flush: the reason-aware skip must NOT fire.
    expect(sup.apply({
      kind: 'state-slice', node: w.node,
      mutation: [{ targetProp: 'content', mode: 'replace', value: 'u6a-new' }],
    }).status).toBe('applied')
    const added = mkNode('u6a-X', 'section', w.h)
    expect(sup.apply({ kind: 'placement-attach', node: added, container: w.host, names: ['fallback'] }).status).toBe('applied')
    await settle()

    expect(compilePathSpy, 'a second (non-placement) dirty reason keeps the compile').toHaveBeenCalled()
    const states = sup.takePass2States()
    const own = states.get(w.node.id)
    expect(own, 'the node updates').toBeDefined()
    expect(own!.every((cs) => cs.content === 'u6a-new'), 'the content write landed on every state').toBe(true)
    expect(events.filter((e) => e.nodeId === w.node.id).length, 'the node emits').toBeGreaterThan(0)
    expect(w.phases).toContain('C:after-compile')
    expect(w.phases).toContain('C:after-render')
  })

  it('R2-U6b — chosenName === null is always relevant: a newly offered zone recompiles the node', async () => {
    const h = createLinkHub()
    const root = familyRoot(h, 'u6b-root')
    const host = childOf(root, mkNode('u6b-host', 'div', h)) // NO container anchor yet
    const parent = childOf(root, mkNode('u6b-parent', 'div', h))
    const C = childOf(parent, mkNode('u6b-C', 'span', h))
    C.addAnchor('container', 'fallback', {}, h.linkFor('fallback', 'placement'))
    C.addAnchor('content', 'fallback', {}, h.linkFor('fallback', 'placement'))
    const phases: string[] = []
    C.addLayer({
      id: 'u6b-phases',
      handlers: [{ name: 'ar', phase: 'after-render', body: () => phases.push('C:after-render') }],
    })
    const bridge = new EventBridge()
    const sup = new Supervisor({ hub: h, events: bridge, compileMode: 'family' })
    for (const n of [root, host, parent, C]) sup.registerNode(n)
    sup.recordResolved(C.compilePath().actionable)
    // No container offers the requested zone ⇒ nothing is chosen yet.
    expect(C.compilePath().actionable.some((cs) => cs.activePlacement === 'fallback')).toBe(false)

    const events = stateEventsOf(bridge)
    const added = mkNode('u6b-X', 'section', h)
    expect(sup.apply({ kind: 'placement-attach', node: added, container: host, names: ['fallback'] }).status).toBe('applied')
    await settle()

    const own = sup.takePass2States().get(C.id)
    expect(own, 'chosenName === null ⇒ relevant ⇒ the node updates').toBeDefined()
    // `compilePath` mints the family walk first and the placement path second:
    // the newly offered zone must appear as an `activePlacement` state.
    expect(own!.some((cs) => cs.activePlacement === 'fallback'), 'the new zone is chosen').toBe(true)
    expect(events.filter((e) => e.nodeId === C.id).length).toBeGreaterThan(0)
    expect(phases).toContain('C:after-render')
  })
})

/* ================================================================== */
/* R2-U7 (snapshot) — the skip decides from the PRE-FLUSH snapshot     */
/* ================================================================== */

interface U7World {
  h: LinkConfigNameHub
  root: Node
  pref: Node
  host: Node
  parent: Node
  node: Node
  added: Node
  all: Node[]
  byId: Map<string, string>
  phases: string[]
}

function makeU7World(seed: string, parentParentFirst: boolean): U7World {
  const h = createLinkHub()
  const role = (r: string): string => `${seed}-${r}`
  const byId = new Map<string, string>()
  const track = (r: string, n: Node): Node => (byId.set(n.id, r), n)
  const root = track('root', familyRoot(h, role('root')))
  const pref = track('pref', childOf(root, mkNode(role('pref'), 'section', h)))
  pref.addAnchor('container', 'preferred', {}, h.linkFor('preferred', 'placement'))
  const host = track('host', childOf(root, mkNode(role('host'), 'div', h)))
  host.addAnchor('container', 'fallback', {}, h.linkFor('fallback', 'placement'))
  // The anchor CREATION order controls the placement-attach's "other offering
  // container" marking order ⇒ the dirty insertion order.
  const parent = track('parent', childOf(root, mkNode(role('parent'), 'div', h)))
  const node = track('C', childOf(parent, mkNode(role('C'), 'span', h)))
  if (parentParentFirst) {
    parent.addAnchor('container', 'fallback', {}, h.linkFor('fallback', 'placement'))
  }
  node.addAnchor('container', 'fallback', {}, h.linkFor('fallback', 'placement'))
  node.addAnchor('content', 'preferred', {}, h.linkFor('preferred', 'placement'))
  node.addAnchor('content', 'fallback', {}, h.linkFor('fallback', 'placement'))
  if (!parentParentFirst) {
    parent.addAnchor('container', 'fallback', {}, h.linkFor('fallback', 'placement'))
  }
  const phases: string[] = []
  node.addLayer({
    id: `${seed}-phases`,
    handlers: [
      { name: 'ac', phase: 'after-compile', body: () => phases.push('C:after-compile') },
      { name: 'ar', phase: 'after-render', body: () => phases.push('C:after-render') },
    ],
  })
  const added = track('X', mkNode(role('X'), 'section', h))
  return { h, root, pref, host, parent, node, added, phases, byId, all: [root, pref, host, parent, node, added] }
}

interface U7Result {
  projection: [string, string[]][]
  storedBefore: Record<string, unknown>[]
  storedAfter: Record<string, unknown>[]
  stateEvents: StateEvent[]
  phases: string[]
  inPass2: boolean
}

async function runU7(w: U7World, parentFirst: boolean): Promise<U7Result> {
  const bridge = new EventBridge()
  const sup = new Supervisor({ hub: w.h, events: bridge, compileMode: 'family' })
  for (const n of w.all) sup.registerNode(n)
  sup.recordResolved(w.node.compilePath().actionable)
  const events = stateEventsOf(bridge)
  const storedBefore = storedSnapshot(sup, w.node.id)
  const applyParent = (): void => {
    expect(sup.apply({
      kind: 'state-slice', node: w.parent,
      mutation: [{ targetProp: 'content', mode: 'replace', value: 'u7-parent-new' }],
    }).status).toBe('applied')
  }
  const applyAttach = (): void => {
    expect(sup.apply({ kind: 'placement-attach', node: w.added, container: w.host, names: ['fallback'] }).status).toBe('applied')
  }
  if (parentFirst) { applyParent(); applyAttach() } else { applyAttach(); applyParent() }
  await settle()
  const states = sup.takePass2States()
  return {
    projection: roleProjection(states, w.byId),
    storedBefore,
    storedAfter: storedSnapshot(sup, w.node.id),
    stateEvents: events.filter((e) => e.nodeId === w.node.id),
    phases: w.phases,
    inPass2: states.has(w.node.id),
  }
}

describe('R2-U7 — two dirty placement nodes decide from the pre-flush snapshot, in both insertion orders', () => {
  it('R2-U7 — the parent’s compile cannot flip the child’s skip decision: identical outcome in both orders', async () => {
    const a = await runU7(makeU7World('u7a', true), true)
    const b = await runU7(makeU7World('u7b', false), false)

    for (const [label, r] of [['parent-first', a], ['attach-first', b]] as const) {
      expect(r.inPass2, `${label}: the skipped node must not re-emit`).toBe(false)
      expect(r.storedAfter, `${label}: the skipped node’s stored states are untouched`).toEqual(r.storedBefore)
      expect(r.stateEvents, `${label}: no state event`).toEqual([])
      expect(r.phases, `${label}: no after-compile / after-render`).toEqual([])
    }
    expect(a.projection, 'the pinned order makes the two insertion orders identical').toEqual(b.projection)
  })
})

/* ================================================================== */
/* R2-U8 (B2) — the partition: union / placement / path                */
/* ================================================================== */

describe('R2-U8 — a mixed flush partitions by compile path', () => {
  it('R2-U8 — one union compile for the family non-placement survivors; the placement-routed node keeps its node-local compilePath', async () => {
    const h = createLinkHub()
    const root = familyRoot(h, 'u8-root')
    const pref = childOf(root, mkNode('u8-pref', 'section', h))
    pref.addAnchor('container', 'preferred', {}, h.linkFor('preferred', 'placement'))
    const A1 = childOf(root, mkNode('u8-A1', 'div', h))
    const A2 = childOf(root, mkNode('u8-A2', 'div', h))
    const C = childOf(root, mkNode('u8-C', 'span', h))
    C.addAnchor('content', 'preferred', {}, h.linkFor('preferred', 'placement'))

    const sup = new Supervisor({ hub: h, compileMode: 'family' })
    for (const n of [root, pref, A1, A2, C]) sup.registerNode(n)
    const compileSpy = vi.spyOn(Node.prototype, 'compile')
    const compilePathSpy = vi.spyOn(Node.prototype, 'compilePath')

    for (const n of [A1, A2, C]) {
      expect(sup.apply({
        kind: 'state-slice', node: n,
        mutation: [{ targetProp: 'content', mode: 'replace', value: `${n.id}-new` }],
      }).status).toBe('applied')
    }
    await settle()

    const compileCalls = compileSpy.mock.calls.map((call, i) => ({ self: compileSpy.mock.instances[i] as unknown as Node, slice: call[0] as Node[] }))
    expect(compileCalls, 'ONE union compile for the two non-placement survivors').toHaveLength(1)
    const [unionCall] = compileCalls
    const sliceIds = new Set(unionCall!.slice.map((n) => n.id))
    expect(sliceIds.has(A1.id)).toBe(true)
    expect(sliceIds.has(A2.id)).toBe(true)
    expect(sliceIds.has(C.id), 'the placement-routed node is NOT a union member').toBe(false)
    expect([A1.id, A2.id]).toContain(unionCall!.self.id)

    const pathOwners = compilePathSpy.mock.instances.map((n) => (n as unknown as Node).id)
    expect(pathOwners, 'the placement-routed node compiles node-local').toEqual([C.id])
  })

  it('R2-U8b — path mode is NOT coalesced: every bounded-slice member is re-derived by its own compilePath', async () => {
    const h = createLinkHub()
    const root = familyRoot(h, 'u8b-root')
    const A = childOf(root, mkNode('u8b-A', 'div', h))
    const kid = childOf(A, mkNode('u8b-kid', 'div', h))
    const sup = new Supervisor({ hub: h, compileMode: 'path' })
    for (const n of [root, A, kid]) sup.registerNode(n)

    const compileSpy = vi.spyOn(Node.prototype, 'compile')
    const compilePathSpy = vi.spyOn(Node.prototype, 'compilePath')
    expect(sup.apply({
      kind: 'state-slice', node: A,
      mutation: [{ targetProp: 'content', mode: 'replace', value: 'u8b-new' }],
    }).status).toBe('applied')
    await settle()

    expect(compileSpy, 'path mode never calls the family compile').not.toHaveBeenCalled()
    const expected = focusedSliceFor(A, sup.allNodes()).map((n) => n.id).sort()
    expect(compilePathSpy.mock.instances.map((n) => (n as unknown as Node).id).sort(), 'one compilePath per bounded-slice member').toEqual(expected)
  })
})

/* ================================================================== */
/* R2-U9 (S8) — the focus set + the silenced-warning count             */
/* ================================================================== */

/**
 * R2-U9 — RE-POINTED 2026-12-07 by the owner's §2.6 amendment (recorded
 * reason): the union is FOCUS-ONLY, so a non-focus slice member never reaches
 * the emit gate — it is context, contributes no `actionable`/`dropped` entry
 * and raises no unresolved-reference warning at all. "Silenced" is therefore no
 * longer the union's normal case for a context member: the count is 0 unless a
 * suppressed site is reached. The case now pins:
 *   (a) the focus survivor warns; the non-focus members produce NO console line,
 *       NO state and NO drop/warning entry (the focus-only property);
 *   (b) `takeSilencedWarnings()` is 0 for that compile (recorded reason above);
 *   (c) a positive no-focus control warns for all three (anti-vacuity);
 *   (d) the focus-set gate still SUPPRESSES AND COUNTS at the one site a
 *       non-focus member can reach — the loop-classification warning (a graph
 *       fact, cheap, no resolution): a cyclic non-focus pair in the slice is
 *       silenced and counted, and its drop entries are withheld (focus-only).
 */
describe('R2-U9 — the union focus set: only focus members are resolved; the silenced count is occurrence-based and resets', () => {
  it('R2-U9 — only the focus member resolves (no context state/warn/drop); the count is 0 there and still counts a suppressed loop warning', async () => {
    const focus = await focusOrFail()
    const h = createLinkHub()
    const root = familyRoot(h, 'u9-root')
    consume(root, h, 'u9-undefined-root') // a context member's dangling reference
    const A = childOf(root, mkNode('u9-A', 'div', h))
    const B = childOf(root, mkNode('u9-B', 'div', h))
    consume(A, h, 'u9-undefined-A')
    consume(B, h, 'u9-undefined-B')

    focus.takeSilencedWarnings() // drain any prior case's count
    const cr = await unionCompile(root, [root, A, B], [A.id])
    const keys = unresolvedWarnKeys()
    expect(keys, 'the focused survivor warns').toContain(A.pathKey)
    expect(keys, 'the non-survivor is never resolved').not.toContain(B.pathKey)
    expect(keys, 'the context member is never resolved').not.toContain(root.pathKey)
    // FOCUS-ONLY: no state and no drop/warning entry for the context members.
    expect(cr.actionable.map((cs) => cs.nodeId)).toEqual([A.id])
    expect(cr.dropped.some((d) => d.arm[0] === B.id || d.arm[0] === root.id)).toBe(false)
    expect(cr.warnings.filter((w) => w.pathKey === B.pathKey || w.pathKey === root.pathKey)).toEqual([])
    // (b) nothing was suppressed — the context members never reached a site.
    expect(focus.takeSilencedWarnings(), 'focus-only ⇒ no suppressed occurrence').toBe(0)

    // (c) POSITIVE CONTROL (anti-vacuity): with NO focus set the same slice
    // warns for all three.
    root.compile([root, A, B])
    const controlKeys = unresolvedWarnKeys()
    expect(controlKeys).toContain(A.pathKey)
    expect(controlKeys).toContain(B.pathKey)
    expect(controlKeys).toContain(root.pathKey)

    // (d) the gate still suppresses + COUNTS a reachable non-focus site: a
    // parent-cycle pair (classified 'loop') in the slice, focus on A only.
    const cycA = new Node(
      { type: 'a', anchors: [{ role: 'child', target: 'u9-circle-b', parent: 'u9-circle-b' }] } as unknown as NodeBaseData,
      h,
      'u9-circle-a',
    )
    const cycB = new Node(
      { type: 'b', anchors: [{ role: 'child', target: 'u9-circle-a', parent: 'u9-circle-a' }] } as unknown as NodeBaseData,
      h,
      'u9-circle-b',
    )
    reconcileParentTargets([cycA, cycB])
    focus.takeSilencedWarnings()
    const crCycle = await unionCompile(root, [root, A, cycA, cycB], [A.id])
    expect(unresolvedWarnKeys().filter((k) => k.includes('u9-circle')), 'the cycle is not logged').toEqual([])
    expect(focus.takeSilencedWarnings(), 'the suppressed loop warning is counted').toBe(2)
    expect(focus.takeSilencedWarnings(), 'read-and-reset').toBe(0)
    expect(crCycle.dropped.some((d) => d.arm[0] === cycA.id || d.arm[0] === cycB.id), 'focus-only: no context drop entries').toBe(false)
    expect(focus.compileFocus(), 'the focus set is cleared after the compile').toBeNull()
  })

  it('R2-U9b — the SUPERVISOR exposes the additive takeSilencedWarnings(); a union flush stores/emits only the survivors', async () => {
    const focus = await focusOrFail()
    const h = createLinkHub()
    const root = familyRoot(h, 'u9b-root')
    consume(root, h, 'u9b-undefined-root') // context member with a dangling reference
    const A1 = childOf(root, mkNode('u9b-A1', 'div', h))
    const A2 = childOf(root, mkNode('u9b-A2', 'div', h))
    const sup = new Supervisor({ hub: h, compileMode: 'family' })
    for (const n of [root, A1, A2]) sup.registerNode(n)
    expect(sup.takeSilencedWarnings(), 'read-and-reset at the supervisor surface').toBe(0)

    for (const n of [A1, A2]) {
      expect(sup.apply({
        kind: 'state-slice', node: n,
        mutation: [{ targetProp: 'content', mode: 'replace', value: `${n.id}-new` }],
      }).status).toBe('applied')
    }
    await settle()

    const states = sup.takePass2States()
    expect(states.has(root.id), 'the context ancestor is not stored').toBe(false)
    expect([...states.keys()].sort()).toEqual([A1.id, A2.id].sort())
    expect(unresolvedWarnKeys(), 'the context root is never resolved').not.toContain(root.pathKey)
    expect(sup.takeSilencedWarnings(), 'focus-only ⇒ no suppressed occurrence').toBe(0)
    expect(focus.takeSilencedWarnings()).toBe(0)

    // POSITIVE CONTROL (anti-vacuity): without a focus set root warns.
    root.compile([root, A1, A2])
    expect(unresolvedWarnKeys(), 'the control proves the warn exists').toContain(root.pathKey)
  })
})

/* ================================================================== */
/* R2-U10 (parity) — the per-focus path is byte-identical              */
/* ================================================================== */

describe('R2-U10 — a single-focus flush keeps today’s states, events and phases', () => {
  it('R2-U10 — one dirty node: the focused-slice compile, one state event for it, after-compile then after-render, nothing else', async () => {
    const h = createLinkHub()
    const root = familyRoot(h, 'u10-root')
    const A = childOf(root, mkNode('u10-A', 'div', h))
    const phases: string[] = []
    A.addLayer({
      id: 'u10-phases',
      handlers: [
        { name: 'ac', phase: 'after-compile', body: () => phases.push('A:after-compile') },
        { name: 'ar', phase: 'after-render', body: () => phases.push('A:after-render') },
      ],
    })
    const bridge = new EventBridge()
    const sup = new Supervisor({ hub: h, events: bridge, compileMode: 'family' })
    for (const n of [root, A]) sup.registerNode(n)
    const events = stateEventsOf(bridge)
    const compileSpy = vi.spyOn(Node.prototype, 'compile')

    expect(sup.apply({
      kind: 'state-slice', node: A,
      mutation: [{ targetProp: 'content', mode: 'replace', value: 'u10-new' }],
    }).status).toBe('applied')
    await settle()

    // states: the bounded focused slice only (A + its ancestor root), A's state
    // at its own family pathKey with the write applied.
    const states = sup.takePass2States()
    expect([...states.keys()].sort()).toEqual([A.id, root.id].sort())
    expect(states.get(A.id)!.map((cs) => proj(cs))).toEqual([{
      nodeId: A.id,
      pathKey: 'root/u10-A',
      forkKey: undefined,
      bindings: {},
      content: 'u10-new',
      unresolved: [],
    }])
    expect(A.pathKey, 'the pinned pathKey format').toBe('root/u10-A')
    expect(states.get(root.id)!.map((cs) => cs.nodeId)).toEqual([root.id])

    // events: exactly one state event, for the focused node.
    expect(events.map((e) => e.nodeId)).toEqual([A.id])
    expect(events[0]!.status).toBe('ok')

    // phases: after-compile (before the events) then after-render.
    expect(phases).toEqual(['A:after-compile', 'A:after-render'])

    // the per-focus compile: ONE `compile`, on the dirty node, with the SAME
    // bounded slice and the SAME public option shape (no union for one focus).
    expect(compileSpy).toHaveBeenCalledTimes(1)
    const call = compileSpy.mock.calls[0]!
    expect(compileSpy.mock.instances[0]).toBe(A)
    expect(new Set((call[0] as Node[]).map((n) => n.id))).toEqual(new Set(focusedSliceFor(A, sup.allNodes()).map((n) => n.id)))
    expect(call[1]).toEqual({ focusNodeId: A.id })
  })
})

/* ================================================================== */
/* R2-U11 (amendment) — the focus-only skip must not strand a seam      */
/* ================================================================== */

/**
 * §2.6 amendment, second half: a non-focus member is never seam-materialized,
 * so the compile must not depend on context members to run the seam
 * install/REVERSION. The justification is structural — a removed seam anchor
 * dirties the node (the op/layer-removal path marks pass-2), so it is a
 * SURVIVOR and therefore a focus member. This case pins that: the union group
 * is ≥2 (so the union path, not the per-focus path, is exercised), the host is
 * one of them, and its seam unwinds exactly as the per-focus path would.
 */
describe('R2-U11 — a node whose seam anchor was removed is a survivor and its seam unwinds (focus-only must not strand it)', () => {
  it('R2-U11 — the removed seam anchor’s links are reverted by the union compile, and the host is a focus member', async () => {
    const t = translateLegacy({
      template: {
        root: {
          type: 'app',
          component: [
            { reference: 'u11menu', value: { type: 'nav', css: { classes: ['u11-menu-bar'] }, children: [{ type: 'span', content: 'logo' }] } },
          ],
          children: [
            { type: 'div', props: { id: 'u11-layer-host' }, content: 'shell text' },
            { type: 'div', props: { id: 'u11-sibling' }, content: 'sibling' },
          ],
        },
      },
      content: [],
    } as never)
    const sup = new Supervisor({ hub: createLinkHub(), compileMode: 'family' })
    for (const n of t.nodes) sup.registerNode(n)
    const host = t.root.children[0]!
    const sibling = t.root.children[1]!
    // the seam target anchor (the shape translate plans for a def binding)
    host.addLayer({ id: 'u11-seam', sourceName: 'u11', anchors: [{ role: 'target', target: 'u11menu', options: { seam: 'children' } }] } as never)
    // bootstrap: the seam installs (a seam parent anchor + the def-root child)
    sup.recordResolved(t.root.compile(t.nodes).actionable)
    const seamParents = (node: Node): number =>
      node.anchors.filter((a) => a.role === 'parent' && (a.options as { seam?: unknown }).seam !== undefined).length
    expect(seamParents(host), 'fixture: the seam installed').toBeGreaterThan(0)

    // remove the generating layer ⇒ the anchor leaves; a structural change
    // dirties the node. The sibling is dirtied in the SAME tick so the flush
    // takes the UNION path (two family survivors).
    host.removeLayer('u11-seam')
    expect(host.anchors.some((a) => a.role === 'target' && a.target === 'u11menu'), 'fixture: the anchor left').toBe(false)
    const compileSpy = vi.spyOn(Node.prototype, 'compile')
    expect(sup.apply({
      kind: 'state-slice', node: host,
      mutation: [{ targetProp: 'content', mode: 'replace', value: 'shell text' }],
    }).status).toBe('applied')
    expect(sup.apply({
      kind: 'state-slice', node: sibling,
      mutation: [{ targetProp: 'content', mode: 'replace', value: 'sibling-2' }],
    }).status).toBe('applied')
    await settle()

    // the union path really ran (one compile, not the per-focus path)
    expect(compileSpy).toHaveBeenCalledTimes(1)
    const states = sup.takePass2States()
    expect(states.has(host.id), 'the seam host is a focus survivor').toBe(true)
    expect(states.has(sibling.id)).toBe(true)
    // the reversion ran: no stale seam parent anchor is left behind
    expect(seamParents(host), 'the seam unwound (DEFECT #10 reversion)').toBe(0)
  })
})

/* ================================================================== */
/* R2-U12 — the pinned order must not hang on a parent cycle            */
/* ================================================================== */

/**
 * `Supervisor.orderDepth` walks `node.parent` to pin the dirty/union order. A
 * parent cycle (a graph shape the engine supports: `kinds` classifies it
 * `loop`, `stateFrom`/`pathKeyFrom` guard with a `seen` set) would spin that
 * walk forever — a SYNCHRONOUS hang inside the flush microtask, which no
 * in-thread timeout can observe (vitest's per-test timer cannot fire while the
 * event loop is blocked). The case therefore drives the real flush in a CHILD
 * process and bounds it with `spawnSync`'s timeout: a re-introduced hang is
 * killed and reported as `status === null`, never as a hung worker. That is the
 * bounded, non-vacuous form (the red-first run against the unguarded code
 * recorded exactly this timeout).
 *
 * Fixture: two dirty family survivors whose walk paths carry a target, so the
 * union adds the provider universe — and the universe contains a SELF-CYCLIC
 * provider (`D.parent === D`, D bearing the consumed name). D is a non-focus
 * CONTEXT member of the union slice, so the only walk over its parent chain is
 * the pin (`pinOrder` → `orderDepth`); the compile itself classifies it `loop`.
 */
describe('R2-U12 — a parent cycle in the union slice must not hang the pinned order', () => {
  it('R2-U12 — the flush completes and the other survivors update when a cyclic provider enters the union slice', async () => {
    const { spawnSync } = await import('node:child_process')
    const { mkdtempSync, writeFileSync } = await import('node:fs')
    const { tmpdir } = await import('node:os')
    const { join } = await import('node:path')
    const { fileURLToPath, pathToFileURL } = await import('node:url')
    const srcDir = fileURLToPath(new URL('../../src/core/', import.meta.url))
    const mod = (file: string): string => pathToFileURL(join(srcDir, file)).href

    const script = `
import { Node } from ${JSON.stringify(mod('node.ts'))}
import { Supervisor } from ${JSON.stringify(mod('supervisor.ts'))}
import { Link } from ${JSON.stringify(mod('link.ts'))}

function familyRoot(id) {
  const root = new Node({ type: 'app' }, undefined, id)
  const link = new Link({ name: 'parent-child' })
  root.addAnchor('child', root, { priority: 0 }, link)
  link.addAnchor({ role: 'parent', target: 'rootNode', options: {}, link })
  return root
}
function childOf(parent, child) {
  let link = parent.anchors.find((a) => a.role === 'parent')?.link
  if (!link) { link = new Link({ name: 'parent-child' }); parent.addAnchor('parent', parent, {}, link) }
  child.addAnchor('child', child, {}, link)
  return child
}

const root = familyRoot('cyc-root')
const S1 = childOf(root, new Node({ type: 'div' }, undefined, 'cyc-S1'))
const S2 = childOf(root, new Node({ type: 'div' }, undefined, 'cyc-S2'))
S1.addAnchor('target', 'cyc-a', {}, new Link({ name: 'component' }))
S2.addAnchor('target', 'cyc-a', {}, new Link({ name: 'component' }))

// the SELF-CYCLIC provider: D.parent === D, bearing the consumed name
const D = new Node({ type: 'div' }, undefined, 'cyc-D')
const dl = new Link({ name: 'parent-child' })
D.addAnchor('child', D, {}, dl)
dl.addAnchor({ role: 'parent', target: D, options: {}, link: dl })
const src = D.addAnchor('source', 'cyc-a', {}, new Link({ name: 'component' }))
src.value = 'cyclic'

const sup = new Supervisor({ compileMode: 'family' })
for (const n of [root, S1, S2, D]) sup.registerNode(n)
sup.apply({ kind: 'state-slice', node: S1, mutation: [{ targetProp: 'content', mode: 'replace', value: 's1-new' }] })
sup.apply({ kind: 'state-slice', node: S2, mutation: [{ targetProp: 'content', mode: 'replace', value: 's2-new' }] })
await sup.flush()
const states = sup.takePass2States()
console.log('R2-RESULT ' + JSON.stringify({
  keys: [...states.keys()].sort(),
  s1: (states.get(S1.id) ?? []).map((cs) => cs.content),
  s2: (states.get(S2.id) ?? []).map((cs) => cs.content),
  dParentIsSelf: D.parent === D,
}))
`
    const dir = mkdtempSync(join(tmpdir(), 'r2-cycle-'))
    const file = join(dir, 'cycle-flush.mts')
    writeFileSync(file, script, 'utf8')
    const res = spawnSync(process.execPath, ['--import', 'tsx', file], { encoding: 'utf8', timeout: 4000 })
    expect(res.status, `the cyclic flush must complete (status=${String(res.status)} signal=${String(res.signal)} stderr=${(res.stderr ?? '').slice(-400)})`).toBe(0)
    const line = (res.stdout ?? '').split('\n').find((l) => l.startsWith('R2-RESULT '))
    expect(line, 'the child must report the flush result').toBeDefined()
    const out = JSON.parse(line!.slice('R2-RESULT '.length)) as { keys: string[]; s1: unknown[]; s2: unknown[]; dParentIsSelf: boolean }
    expect(out.dParentIsSelf, 'fixture: the provider’s parent chain is really cyclic').toBe(true)
    expect(out.keys, 'both survivors updated').toEqual(['cyc-S1', 'cyc-S2'])
    expect(out.s1).toEqual(['s1-new'])
    expect(out.s2).toEqual(['s2-new'])
  }, 30000)
})

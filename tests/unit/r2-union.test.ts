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
import { Node } from '../../src/core/node.js'
import { Supervisor, focusedSliceFor } from '../../src/core/supervisor.js'
import { EventBridge, type PreemptEvent } from '../../src/core/events.js'
import { createLinkHub } from '../../src/core/translate.js'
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

async function flushU4(w: U4World, order: [Node, Node]): Promise<Map<string, CompiledState[]>> {
  const sup = new Supervisor({ hub: w.h, compileMode: 'family' })
  for (const n of w.all) sup.registerNode(n)
  const values = new Map<Node, string>([[w.leaves[0], 'l1-new'], [w.leaves[1], 'l2-new']])
  for (const leaf of order) {
    expect(sup.apply({
      kind: 'state-slice',
      node: leaf,
      mutation: [{ targetProp: 'content', mode: 'replace', value: values.get(leaf)! }],
    }).status).toBe('applied')
  }
  await settle()
  return sup.takePass2States()
}

describe('R2-U4 — the multi-dirty union is order-independent and equals the full-tree oracle', () => {
  it('R2-U4 — reversed insertion orders produce the identical pass-2 map, and the stored ancestor value equals compile(allNodes)', async () => {
    const a = makeU4World('u4a', false)
    const b = makeU4World('u4b', true)
    const statesA = await flushU4(a, a.applyOrder)
    const statesB = await flushU4(b, b.applyOrder)

    // (1) Order independence: the normalized maps (keys + values) are equal.
    expect(roleProjection(statesA, a.byId)).toEqual(roleProjection(statesB, b.byId))

    // (2) The stored ancestor value is the FULL resolution, not the last
    // writer's partial-slice copy.
    const rootStates = statesA.get(a.root.id)
    expect(rootStates, 'the ancestor must be stored by the union compile').toBeDefined()
    expect(rootStates!.map((cs) => cs.bindings['u4-v']), 'root resolves BOTH providers').toEqual(['p2', 'p1'])

    // (3) The oracle: a full-tree compile yields the same ancestor states.
    const oracle = a.root.compile(a.all)
    const oracleRoot = oracle.actionable.filter((cs) => cs.nodeId === a.root.id).map((cs) => proj(cs))
    expect(rootStates!.map((cs) => proj(cs))).toEqual(oracleRoot)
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

describe('R2-U9 — the union focus set scopes warnings; the silenced count is occurrence-based and resets', () => {
  it('R2-U9 — survivors warn, non-survivors are silenced, the count reflects the suppressed occurrences and takeSilencedWarnings() resets', async () => {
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
    expect(keys, 'the non-survivor is silenced').not.toContain(B.pathKey)
    expect(keys, 'the context member is silenced').not.toContain(root.pathKey)
    // POSITIVE CONTROL (anti-vacuity): with NO focus set the same slice warns
    // for all three — the suppression above is the focus set, not a missing warn.
    focus.setCompileFocus(null)
    root.compile([root, A, B])
    const controlKeys = unresolvedWarnKeys()
    expect(controlKeys).toContain(A.pathKey)
    expect(controlKeys).toContain(B.pathKey)
    expect(controlKeys).toContain(root.pathKey)
    expect(focus.takeSilencedWarnings(), 'two suppressed occurrences: the context root + the non-survivor').toBe(2)
    expect(focus.takeSilencedWarnings(), 'read-and-reset').toBe(0)

    // the compile result still reports both (silencing is console-only)
    expect(cr.warnings.filter((w) => w.code === 'unresolved-reference').length).toBeGreaterThanOrEqual(2)
    expect(focus.compileFocus(), 'the focus set is cleared after the compile').toBeNull()
  })

  it('R2-U9b — the SUPERVISOR exposes the additive takeSilencedWarnings() for the union flush', async () => {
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

    expect(unresolvedWarnKeys(), 'the context root’s warning is suppressed by the focus set').not.toContain(root.pathKey)
    expect(sup.takeSilencedWarnings(), 'the union compile silenced the context root’s warning').toBe(1)
    expect(focus.takeSilencedWarnings()).toBe(0)

    // POSITIVE CONTROL (anti-vacuity): without a focus set root warns, so the
    // suppression above is real (and the silenced count is non-vacuous).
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

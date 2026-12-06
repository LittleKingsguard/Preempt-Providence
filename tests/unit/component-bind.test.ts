/**
 * RP-6 — `component-bind` (docs/specs/component-bind.md §5, RP6-R1..R17).
 *
 * RED-FIRST (AGENTS.md item 8a/8b): the op kind `component-bind` does not
 * exist yet. Every call goes through `Supervisor.apply` with the op object
 * cast to `never` (the runtime assertion is the point — no mocking, no
 * internals spied on). The assertions encode OBSERVABLE behaviour only:
 * apply status / error code, `node.anchors`, `node.layers`, `node.derived`,
 * compiled `props`/`css`/`bindings`/`unresolved`, the journal result, undo,
 * replay, the def-prototype registry census, and reverse emission.
 *
 * States / fail-states enumerated:
 *
 * [R1]  a minted node bound `{theme, value:'dark', target:'props.mode'}`
 *       (duplex self-provider) bakes the value into compiled `props.mode`;
 *       the synthesized `derived.props.mode = {$:'bindings.theme'}` exists
 *       pre-bake and the journal records the layer + created fact.
 * [R2]  a consumer `{theme, target:'props.mode'}` resolves an ANCESTOR
 *       provider's value; reverse emits the binding and strips the
 *       synthesized derived.
 * [R3]  `target:'css.classes'` appends the resolved value onto the host
 *       class list; reverse emits `target:'css.classes'` and strips the
 *       synthesized css derived.
 * [R4]  a pre-existing consumer of `theme` is in `dirtied` when a new
 *       provider is bound on a minted child (the mint-side consumer walk),
 *       and its compile sees the value.
 * [R5]  `undo()` is the exact inverse: the bind layer, its anchor and the
 *       synthesized derived are gone; the report schedules the node.
 * [R6]  replay / same-layerId re-apply are no-ops: no duplicate anchors, no
 *       duplicate derived keys, no journal growth, state unchanged.
 * [R7]  `{target:'zone-format'}` (K3-vacuous) is a coded rejection, not a
 *       warn-and-skip: NO layer, NO anchor.
 * [R8]  seam targets (`type`/`content`/`children`) are refused; no seam
 *       anchor is left behind.
 * [R9]  handler targets (`handlers.click`, `handlers.afterAssembly`) are
 *       refused and never register a handler def.
 * [R10] an unprepared def-shaped provider value is refused and mints no
 *       prototype (the registry census is unchanged).
 * [R11] an AUTHORED-prepared def-shaped value is admitted WITHOUT minting
 *       and resolves (the census and the def-root prototype are unchanged).
 * [R12] duplicate references / duplicate targets (in the incoming set, or
 *       against an anchor the node already carries) are refused atomically.
 * [R13] a destroyed node is `no-usable-state` and never mutated; a missing
 *       node ref is `unknown-node` (the already-green control).
 * [R14] `component: []` / `null` / `undefined` is an applied empty list —
 *       no layer, no anchor, no warning.
 * [R15] a hub-less node on a hub-less supervisor is `link-config`; no
 *       private Link is created.
 * [R16] two isolated graph scopes sharing one hub: graph A's binding is
 *       invisible to graph B (B stays unresolved, census unchanged) and the
 *       mint-side walk never leaks a cross-graph id into A's `dirtied`.
 * [R17] after a creator's `layer-apply` teardown, a promoted (moved) minted
 *       child keeps its binding; a doomed child's anchor is NOT removed by
 *       the creator teardown (the recorded residual — the leak is asserted,
 *       never a clean sweep).
 */
import { describe, it, expect, vi, afterEach } from 'vitest'
import { Supervisor } from '../../src/core/supervisor.js'
import { EventBridge } from '../../src/core/events.js'
import { Node } from '../../src/core/node.js'
import { translateLegacy, reverseTranslate } from '../../src/core/translate.js'
import {
  DEFAULT_SCOPE,
  createIsolatedScope,
  defPrototypeEntries,
  defPrototypesFor,
  defRootPrototypeEntries,
  defRootPrototypeFor,
  handlerDef,
} from '../../src/core/registry.js'
import { hub, childOf, familyLink } from '../helpers/fixtures.js'

afterEach(() => {
  vi.restoreAllMocks()
})

type ApplyResult = ReturnType<Supervisor['apply']>

/** The op under test. `as never` keeps TypeScript green while the op kind
 *  does not exist yet — the RUNTIME result is the assertion. */
function bind(sup: Supervisor, node: Node, layerId: string, component: unknown): ApplyResult {
  return sup.apply({ kind: 'component-bind', node, layerId, component } as never)
}

function rootNode(h: ReturnType<typeof hub>, id: string): Node {
  const root = new Node({ type: 'root' }, h, id)
  familyLink(root, 'rootNode')
  return root
}

function supervisorFor(root: Node, nodes: Node[]): Supervisor {
  const entries = nodes.map((n): [string, Node] => [n.id, n])
  return new Supervisor(root, new Map(entries))
}

function flushSweep(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0))
}

/** Stable signature of a node's anchor set (role + string target). */
function anchorSig(node: Node): string[] {
  return node.anchors
    .map((a) => `${a.role}:${typeof a.target === 'string' ? a.target : '<node>'}`)
    .sort()
}

function defChildCensus(): number {
  return defPrototypeEntries().reduce((total, [, protos]) => total + protos.length, 0)
}

describe('RP6 — component-bind (docs/specs/component-bind.md §5)', () => {
  it('RP6-R1 — a minted node bound {theme, value:dark, target:props.mode} compiles props.mode=dark and journals its layer', () => {
    const h = hub()
    const root = rootNode(h, 'r1-root')
    const creator = childOf(root, new Node({ type: 'creator' }, h, 'r1-creator'), 0)
    const sup = supervisorFor(root, [root, creator])
    const mint = sup.apply({
      kind: 'layer-apply',
      target: creator,
      layerId: 'r1-mint',
      decls: [],
      nodes: [{ type: 'span' }],
    } as never)
    expect(mint.status).toBe('applied')
    const node = sup.getNode(mint.minted![0]!)!

    const res = bind(sup, node, 'r1-bind', {
      reference: 'theme',
      value: 'dark',
      target: 'props.mode',
    })

    expect(res.status).toBe('applied')
    expect(res.dirtied).toContain(node.id)
    // the provider/duplex anchor carries the value and the persisted apply path
    const provider = node.anchors.find(
      (a) => (a.role === 'source' || a.role === 'duplex') && a.target === 'theme',
    )
    expect(provider).toBeDefined()
    expect(provider!.role).toBe('duplex')
    expect(provider!.value).toBe('dark')
    expect(provider!.options.applyPath).toBe('props.mode')
    // the synthesized derived exists BEFORE the bake; the pass-1 canon is untouched
    expect(node.derived?.props?.mode).toEqual({ $: 'bindings.theme' })
    expect(node.props.mode).toBeUndefined()
    // ONE node-local layer, default sourceName, anchors are the undo handle
    const layer = node.layers.find((l) => l.id === 'r1-bind')
    expect(layer).toBeDefined()
    expect(layer!.sourceName).toBe('component-bind')
    expect(layer!.anchors?.[0]).toMatchObject({ role: 'duplex', target: 'theme' })
    expect(layer!.derived).toEqual({ props: { mode: { $: 'bindings.theme' } } })
    // journal: applied + layers + created facts
    const entry = sup.journal.at(-1)!
    expect(entry.op.kind).toBe('component-bind')
    expect(entry.result.layers).toEqual(['r1-bind'])
    expect(entry.result.dirtied).toContain(node.id)
    expect(entry.result.created).toEqual([{ role: 'duplex', reference: 'theme' }])
    // compiled bake
    const cr = root.compile([root, creator, node])
    const state = cr.actionable.find((s) => s.nodeId === node.id)!
    expect(state.props.mode).toBe('dark')
  })

  it('RP6-R2 — a consumer {theme, target:props.mode} resolves an ancestor provider; reverse emits the binding and strips the synthesized derived', () => {
    const h = hub()
    const root = rootNode(h, 'r2-root')
    const consumer = childOf(
      root,
      new Node({ type: 'section', props: { id: 'r2-consumer' } }, h, 'r2-consumer'),
      0,
    )
    const sup = supervisorFor(root, [root, consumer])

    // provider on the consumer's ANCESTOR chain (the resolvable topology)
    const provRes = bind(sup, root, 'r2-provider', {
      reference: 'theme',
      value: 'dark',
      target: 'props.mode',
    })
    expect(provRes.status).toBe('applied')

    const res = bind(sup, consumer, 'r2-consumer-bind', {
      reference: 'theme',
      target: 'props.mode',
    })
    expect(res.status).toBe('applied')

    const cr = root.compile([root, consumer])
    const state = cr.actionable.find((s) => s.nodeId === consumer.id)!
    expect(state.props.mode).toBe('dark')

    // reverse round-trip: the binding is emitted, the synthesized derived stripped
    const out = reverseTranslate(root)
    const kids = (out.template.root.children ?? []) as Array<{
      props?: Record<string, unknown>
      component?: unknown
      derived?: { props?: Record<string, unknown> }
    }>
    const data = kids.find((k) => k.props?.['id'] === 'r2-consumer')
    expect(data).toBeDefined()
    expect(data!.component).toEqual({ reference: 'theme', target: 'props.mode' })
    expect(data!.derived?.props?.mode).toBeUndefined()
  })

  it('RP6-R3 — target:css.classes appends the resolved value and reverses as target:css.classes', () => {
    const h = hub()
    const root = rootNode(h, 'r3-root')
    const node = childOf(
      root,
      new Node({ type: 'card', props: { id: 'r3-card' } }, h, 'r3-card'),
      0,
    )
    const sup = supervisorFor(root, [root, node])

    const res = bind(sup, node, 'r3-bind', {
      reference: 'theme',
      value: 'dark',
      target: 'css.classes',
    })
    expect(res.status).toBe('applied')
    expect(node.derived?.css?.classes).toEqual({ $: 'bindings.theme' })

    const cr = root.compile([root, node])
    const state = cr.actionable.find((s) => s.nodeId === node.id)!
    expect(state.css.classes).toEqual(['dark'])

    const out = reverseTranslate(root)
    const kids = (out.template.root.children ?? []) as Array<{
      props?: Record<string, unknown>
      component?: unknown
      derived?: { css?: Record<string, unknown> }
    }>
    const data = kids.find((k) => k.props?.['id'] === 'r3-card')
    expect(data).toBeDefined()
    expect(data!.component).toEqual({
      reference: 'theme',
      value: 'dark',
      target: 'css.classes',
    })
    expect(data!.derived?.css?.classes).toBeUndefined()
  })

  it('RP6-R4 — binding a new provider on a minted child dirties a pre-existing consumer (the mint-side walk)', () => {
    const h = hub()
    const root = rootNode(h, 'r4-root')
    const creator = childOf(
      root,
      new Node({ type: 'creator', props: { id: 'r4-creator' } }, h, 'r4-creator'),
      0,
    )
    // pre-existing consumer of `theme` (the creator is the consumer)
    creator.addAnchor('target', 'theme', { applyPath: 'props.mode' }, h.linkFor('theme', 'component'))
    creator.addLayer({ id: 'r4-consumer', derived: { props: { mode: { $: 'bindings.theme' } } } })

    const sup = supervisorFor(root, [root, creator])
    const mint = sup.apply({
      kind: 'layer-apply',
      target: creator,
      layerId: 'r4-mint',
      decls: [],
      nodes: [{ type: 'span' }],
    } as never)
    expect(mint.status).toBe('applied')
    const provider = sup.getNode(mint.minted![0]!)!

    // provider-only binding (a value-carrying plan carries no apply path; the
    // recognition-only-gap refusal applies to TARGETED plans that classify to
    // nothing, not to the provider the consumer walk exists for)
    const res = bind(sup, provider, 'r4-bind', { reference: 'theme', value: 'dark' })
    expect(res.status).toBe('applied')
    expect(res.dirtied).toContain(provider.id)
    expect(res.dirtied).toContain(creator.id)

    const cr = root.compile([root, creator, provider])
    const state = cr.actionable.find((s) => s.nodeId === creator.id)!
    expect(state.props.mode).toBe('dark')
  })

  it('RP6-R5 — undo() is the exact inverse of the bind layer', () => {
    const h = hub()
    const root = rootNode(h, 'r5-root')
    const node = childOf(root, new Node({ type: 'section' }, h, 'r5-node'), 0)
    // provider on the ancestor (fixture-level; the binding under test is the consumer)
    const prov = root.addAnchor('source', 'theme', {}, h.linkFor('theme', 'component'))!
    prov.value = 'dark'

    const sup = supervisorFor(root, [root, node])
    const anchorsBefore = anchorSig(node)
    const layersBefore = node.layers.map((l) => l.id)
    const derivedBefore = node.derived

    const res = bind(sup, node, 'r5-bind', { reference: 'theme', target: 'props.mode' })
    expect(res.status).toBe('applied')
    expect(node.layers.some((l) => l.id === 'r5-bind')).toBe(true)
    expect(node.anchors.some((a) => a.role === 'target' && a.target === 'theme')).toBe(true)
    expect(node.derived?.props?.mode).toEqual({ $: 'bindings.theme' })

    const report = sup.undo()
    expect(report.status).toBe('applied')
    expect(report.scheduledDirtied).toContain(node.id)
    // anchor + synthesized derived gone; state equals pre-op
    expect(node.layers.some((l) => l.id === 'r5-bind')).toBe(false)
    expect(node.anchors.some((a) => a.target === 'theme')).toBe(false)
    expect(node.derived).toEqual(derivedBefore)
    expect(anchorSig(node)).toEqual(anchorsBefore)
    expect(node.layers.map((l) => l.id)).toEqual(layersBefore)
  })

  it('RP6-R6 — same-layerId re-apply and replay are no-ops (no duplicate anchors/derived keys, no journal growth)', () => {
    const h = hub()
    const root = rootNode(h, 'r6-root')
    const node = childOf(root, new Node({ type: 'section' }, h, 'r6-node'), 0)
    const prov = root.addAnchor('source', 'theme', {}, h.linkFor('theme', 'component'))!
    prov.value = 'dark'

    const sup = supervisorFor(root, [root, node])
    const res = bind(sup, node, 'r6-bind', { reference: 'theme', target: 'props.mode' })
    expect(res.status).toBe('applied')

    const sigAfterFirst = anchorSig(node)
    const layersAfterFirst = node.layers.map((l) => l.id)
    const derivedAfterFirst = node.derived
    expect(derivedAfterFirst).toEqual({ props: { mode: { $: 'bindings.theme' } } })

    // the idempotency gate: same layerId ⇒ applied, dirtied [], no mutation
    const again = bind(sup, node, 'r6-bind', { reference: 'theme', target: 'props.mode' })
    expect(again.status).toBe('applied')
    expect(again.dirtied).toEqual([])

    const journalLen = sup.journal.length
    const report = sup.replay()
    expect(report.status).toBe('applied')
    expect(sup.journal.length).toBe(journalLen)

    // exactly ONE anchor per name, ONE layer, ONE synthesized key
    expect(node.anchors.filter((a) => a.target === 'theme')).toHaveLength(1)
    expect(node.anchors.filter((a) => a.role === 'target' && a.target === 'theme')).toHaveLength(1)
    expect(node.layers.filter((l) => l.id === 'r6-bind')).toHaveLength(1)
    expect(Object.keys(node.derived?.props ?? {})).toEqual(['mode'])
    expect(anchorSig(node)).toEqual(sigAfterFirst)
    expect(node.layers.map((l) => l.id)).toEqual(layersAfterFirst)
    expect(node.derived).toEqual(derivedAfterFirst)
  })

  it('RP6-R7 — {target:zone-format} (no reference) is rejected with component-binding-invalid, creating nothing', () => {
    const h = hub()
    const root = rootNode(h, 'r7-root')
    const node = childOf(root, new Node({ type: 'div' }, h, 'r7-node'), 0)
    const sup = supervisorFor(root, [root, node])
    const anchorsBefore = node.anchors.length
    const layersBefore = node.layers.length

    const res = bind(sup, node, 'r7-bind', { target: 'zone-format' })

    expect(res.status).toBe('rejected')
    expect(res.error?.code).toBe('component-binding-invalid')
    expect(node.anchors.length).toBe(anchorsBefore)
    expect(node.layers.length).toBe(layersBefore)
    expect(node.layers.some((l) => l.id === 'r7-bind')).toBe(false)
  })

  it('RP6-R8 — seam targets (type/content/children) are rejected with component-target-unsupported and leave no inert anchor', () => {
    const h = hub()
    const root = rootNode(h, 'r8-root')
    const sup = supervisorFor(root, [root])
    for (const [i, target] of ['type', 'content', 'children'].entries()) {
      const node = childOf(
        root,
        new Node({ type: 'div', props: { id: `r8-${target}` } }, h, `r8-${target}`),
        i,
      )
      sup.registerNode(node)
      const res = bind(sup, node, `r8-bind-${target}`, { reference: 'theme', target })
      expect(res.status).toBe('rejected')
      expect(res.error?.code).toBe('component-target-unsupported')
      expect(node.layers.some((l) => l.id === `r8-bind-${target}`)).toBe(false)
      expect(node.anchors.some((a) => a.target === 'theme' || a.options.seam !== undefined)).toBe(false)
    }
  })

  it('RP6-R9 — handler targets are rejected with component-target-unsupported and never register a handler def', () => {
    const h = hub()
    const root = rootNode(h, 'r9-root')
    const sup = supervisorFor(root, [root])
    const cases = [
      { reference: 'rp6-click', target: 'handlers.click' },
      { reference: 'rp6-after', target: 'handlers.afterAssembly' },
    ]
    for (const [i, c] of cases.entries()) {
      const node = childOf(
        root,
        new Node({ type: 'button', props: { id: `r9-${i}` } }, h, `r9-${i}`),
        i,
      )
      sup.registerNode(node)
      const res = bind(sup, node, `r9-bind-${i}`, {
        reference: c.reference,
        value: { name: c.reference, body: '() => 1' },
        target: c.target,
      })
      expect(res.status).toBe('rejected')
      expect(res.error?.code).toBe('component-target-unsupported')
      // no handler def residue in the graph scope
      expect(handlerDef(c.reference)).toBeUndefined()
      expect(node.layers.some((l) => l.id === `r9-bind-${i}`)).toBe(false)
      expect(node.anchors.some((a) => a.target === c.reference)).toBe(false)
    }
  })

  it('RP6-R10 — a def-shaped value on an UNPREPARED reference is component-def-unprepared and mints no prototype', () => {
    const h = hub()
    const root = rootNode(h, 'r10-root')
    const node = childOf(root, new Node({ type: 'div' }, h, 'r10-node'), 0)
    const sup = supervisorFor(root, [root, node])
    const link = h.linkFor('rp6-card', 'component')
    const childrenBefore = defChildCensus()
    const rootsBefore = defRootPrototypeEntries().length
    const anchorsBefore = node.anchors.length

    const res = bind(sup, node, 'r10-bind', {
      reference: 'rp6-card',
      value: { type: 'div', content: 'x' },
      target: 'props.kind',
    })

    expect(res.status).toBe('rejected')
    expect(res.error?.code).toBe('component-def-unprepared')
    expect(defPrototypesFor(link)).toEqual([])
    expect(defRootPrototypeFor(link)).toBeUndefined()
    expect(defChildCensus()).toBe(childrenBefore)
    expect(defRootPrototypeEntries().length).toBe(rootsBefore)
    expect(node.anchors.length).toBe(anchorsBefore)
    expect(node.layers.some((l) => l.id === 'r10-bind')).toBe(false)
  })

  it('RP6-R11 — a def-shaped value on an AUTHORED-prepared reference is accepted WITHOUT minting and resolves', () => {
    const h = hub()
    // the authored document prepares the def-root prototype for the reference
    const t = translateLegacy(
      {
        template: {
          root: {
            type: 'root',
            component: [
              { reference: 'rp6-prepared', value: { type: 'span', css: { classes: ['card'] } } },
            ],
          },
        },
        content: [],
      },
      { hub: h },
    )
    const link = h.linkFor('rp6-prepared', 'component')
    const rootProtoBefore = defRootPrototypeFor(link)
    expect(rootProtoBefore).toBeDefined()
    const childrenBefore = defChildCensus()
    const rootsBefore = defRootPrototypeEntries().length

    const node = childOf(
      t.root,
      new Node({ type: 'section', props: { id: 'r11-node' } }, h, 'r11-node'),
      0,
    )
    // R11 fixture-baseline correction (owner-approved 2026-12-06): the Node
    // constructor registers itself (node.ts:544 → registry.ts:271-275), so the
    // baseline must be captured AFTER construction for the assertion below to
    // measure the `bind()` delta alone.
    const censusBefore = DEFAULT_SCOPE.registered.size
    const sup = supervisorFor(t.root, [t.root, node])
    const value = { type: 'div', content: 'x' }

    const res = bind(sup, node, 'r11-bind', {
      reference: 'rp6-prepared',
      value,
      target: 'props.kind',
    })

    expect(res.status).toBe('applied')
    // prepared reference admitted WITHOUT a second prototype construction site
    expect(defRootPrototypeFor(link)).toBe(rootProtoBefore)
    expect(defChildCensus()).toBe(childrenBefore)
    expect(defRootPrototypeEntries().length).toBe(rootsBefore)
    expect(DEFAULT_SCOPE.registered.size).toBe(censusBefore)

    const cr = t.root.compile([t.root, node])
    const state = cr.actionable.find((s) => s.nodeId === node.id)!
    expect(state.bindings['rp6-prepared']).toEqual(value)
    expect(state.props.kind).toEqual(value)
  })

  it('RP6-R12a — two incoming bindings sharing a reference are rejected with component-duplicate-reference (graph unchanged)', () => {
    const h = hub()
    const root = rootNode(h, 'r12a-root')
    const node = childOf(root, new Node({ type: 'div' }, h, 'r12a-node'), 0)
    const sup = supervisorFor(root, [root, node])
    const anchorsBefore = anchorSig(node)
    const layersBefore = node.layers.map((l) => l.id)

    const res = bind(sup, node, 'r12a-bind', [
      { reference: 'theme', target: 'props.a' },
      { reference: 'theme', target: 'props.b' },
    ])

    expect(res.status).toBe('rejected')
    expect(res.error?.code).toBe('component-duplicate-reference')
    expect(anchorSig(node)).toEqual(anchorsBefore)
    expect(node.layers.map((l) => l.id)).toEqual(layersBefore)
  })

  it('RP6-R12b — two incoming bindings sharing a target are rejected with component-duplicate-target (graph unchanged)', () => {
    const h = hub()
    const root = rootNode(h, 'r12b-root')
    const node = childOf(root, new Node({ type: 'div' }, h, 'r12b-node'), 0)
    const sup = supervisorFor(root, [root, node])
    const anchorsBefore = anchorSig(node)

    const res = bind(sup, node, 'r12b-bind', [
      { reference: 'a', target: 'props.x' },
      { reference: 'b', target: 'props.x' },
    ])

    expect(res.status).toBe('rejected')
    expect(res.error?.code).toBe('component-duplicate-target')
    expect(anchorSig(node)).toEqual(anchorsBefore)
    expect(node.layers.some((l) => l.id === 'r12b-bind')).toBe(false)
  })

  it('RP6-R12c — a reference the node ALREADY carries is rejected with component-duplicate-reference', () => {
    const h = hub()
    const root = rootNode(h, 'r12c-root')
    const node = childOf(root, new Node({ type: 'div' }, h, 'r12c-node'), 0)
    // pre-existing consumer anchor for the same reference
    node.addAnchor('target', 'theme', { applyPath: 'props.mode' }, h.linkFor('theme', 'component'))
    const sup = supervisorFor(root, [root, node])
    const anchorsBefore = anchorSig(node)

    const res = bind(sup, node, 'r12c-bind', { reference: 'theme', target: 'props.other' })

    expect(res.status).toBe('rejected')
    expect(res.error?.code).toBe('component-duplicate-reference')
    expect(anchorSig(node)).toEqual(anchorsBefore)
    expect(node.layers.some((l) => l.id === 'r12c-bind')).toBe(false)
  })

  it('RP6-R13a — a destroyed node is no-usable-state, never throws and is never mutated', async () => {
    const h = hub()
    const root = rootNode(h, 'r13a-root')
    const node = childOf(root, new Node({ type: 'div' }, h, 'r13a-node'), 0)
    const sup = supervisorFor(root, [root, node])
    node.destroy()
    await flushSweep()
    expect(node.destroyed).toBe(true)
    const layersBefore = node.layers.length
    const anchorsBefore = node.anchors.length

    let res: ApplyResult | undefined
    expect(() => {
      res = bind(sup, node, 'r13a-bind', { reference: 'theme', value: 'dark', target: 'props.mode' })
    }).not.toThrow()
    expect(res!.status).toBe('no-usable-state')
    expect(node.layers.length).toBe(layersBefore)
    expect(node.anchors.length).toBe(anchorsBefore)
  })

  it('RP6-R13b — a missing node ref is unknown-node (already-green control)', () => {
    const sup = new Supervisor({ events: new EventBridge() })
    const res = sup.apply({
      kind: 'component-bind',
      layerId: 'r13b-bind',
      component: { reference: 'theme', value: 'dark' },
    } as never)
    expect(res.status).toBe('rejected')
    expect(res.error?.code).toBe('unknown-node')
  })

  it('RP6-R14 — component: [] / null / undefined is applied with no layer, no anchor and no warning', () => {
    const h = hub()
    const root = rootNode(h, 'r14-root')
    const node = childOf(root, new Node({ type: 'div' }, h, 'r14-node'), 0)
    const sup = supervisorFor(root, [root, node])
    const anchorsBefore = node.anchors.length
    const layersBefore = node.layers.length
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})

    const empties: unknown[] = [[], null, undefined]
    for (const [i, component] of empties.entries()) {
      const res = bind(sup, node, `r14-bind-${i}`, component)
      expect(res.status).toBe('applied')
      expect(node.layers.length).toBe(layersBefore)
      expect(node.anchors.length).toBe(anchorsBefore)
      expect(node.layers.some((l) => l.id === `r14-bind-${i}`)).toBe(false)
    }
    expect(warn).not.toHaveBeenCalled()
  })

  it('RP6-R15 — a hub-less node on a hub-less supervisor is link-config and creates no private Link', () => {
    const node = new Node({ type: 'div', props: { id: 'r15-node' } }, undefined, 'r15-node')
    const sup = new Supervisor({ events: new EventBridge() })
    sup.registerNode(node)

    const res = bind(sup, node, 'r15-bind', {
      reference: 'theme',
      value: 'dark',
      target: 'props.mode',
    })

    expect(res.status).toBe('rejected')
    expect(res.error?.code).toBe('link-config')
    expect(node.anchors).toHaveLength(0)
    expect(node.layers.some((l) => l.id === 'r15-bind')).toBe(false)
  })

  it('RP6-R16 — two isolated graph scopes sharing one hub: A binding is invisible to B and never leaks into A dirtied', () => {
    const h = hub()
    const scopeA = createIsolatedScope()
    const scopeB = createIsolatedScope()

    const rootA = new Node({ type: 'root' }, h, 'r16-root-a', false, scopeA)
    familyLink(rootA, 'rootNode')
    const provA = childOf(rootA, new Node({ type: 'div' }, h, 'r16-prov-a', false, scopeA), 0)
    const supA = new Supervisor({ graphScope: scopeA, events: new EventBridge() })
    supA.registerNode(rootA)
    supA.registerNode(provA)

    const rootB = new Node({ type: 'root' }, h, 'r16-root-b', false, scopeB)
    familyLink(rootB, 'rootNode')
    const consB = childOf(
      rootB,
      new Node({ type: 'section', props: { id: 'r16-cons-b' } }, h, 'r16-cons-b', false, scopeB),
      0,
    )
    consB.addAnchor('target', 'rp6-scope', { applyPath: 'props.mode' }, h.linkFor('rp6-scope', 'component'))
    consB.addLayer({ id: 'r16-consumer', derived: { props: { mode: { $: 'bindings.rp6-scope' } } } })

    const compileB = () =>
      rootB.compile([rootB, consB]).actionable.find((s) => s.nodeId === consB.id)!
    const before = compileB()
    expect(before.unresolved.map((u) => u.referenceName)).toContain('rp6-scope')
    const censusBefore = scopeB.registered.size

    const resA = bind(supA, provA, 'r16-bind-a', {
      reference: 'rp6-scope',
      value: 'dark',
      target: 'props.mode',
    })
    expect(resA.status).toBe('applied')
    expect(resA.dirtied).toContain(provA.id)
    // the mint-side consumer walk is scope-filtered: B's consumer is not A's work
    expect(resA.dirtied).not.toContain(consB.id)

    const after = compileB()
    expect(after.bindings['rp6-scope']).toBeUndefined()
    expect(after.props.mode).toBeUndefined()
    expect(after.unresolved.map((u) => u.referenceName)).toContain('rp6-scope')
    expect(after.bindings).toEqual(before.bindings)
    expect(after.unresolved).toEqual(before.unresolved)
    expect(scopeB.registered.size).toBe(censusBefore)
    expect(scopeB.byId.has(provA.id)).toBe(false)
  })

  it('RP6-R17 — after the creator teardown a promoted child keeps its binding; a doomed child keeps its (leaked) anchor', async () => {
    const h = hub()
    const root = rootNode(h, 'r17-root')
    const creator = childOf(root, new Node({ type: 'creator' }, h, 'r17-creator'), 0)
    const sup = supervisorFor(root, [root, creator])
    const mint = sup.apply({
      kind: 'layer-apply',
      target: creator,
      layerId: 'r17-mint',
      decls: [],
      nodes: [{ type: 'span' }, { type: 'span' }],
    } as never)
    expect(mint.status).toBe('applied')
    const survivor = sup.getNode(mint.minted![0]!)!
    const doomed = sup.getNode(mint.minted![1]!)!

    expect(
      bind(sup, survivor, 'r17-bind-survivor', {
        reference: 'rp6-survivor',
        value: 'kept',
        target: 'props.mode',
      }).status,
    ).toBe('applied')
    expect(
      bind(sup, doomed, 'r17-bind-doomed', {
        reference: 'rp6-doomed',
        value: 'leaked',
        target: 'props.mode',
      }).status,
    ).toBe('applied')

    // promote the survivor under a non-origin permanent parent
    const moved = sup.apply({ kind: 'move', node: survivor, to: { parent: root } })
    expect(moved.status).toBe('applied')
    expect(survivor.parent).toBe(root)

    creator.removeLayer('r17-mint')
    await flushSweep()

    // surviving (promoted) child keeps its binding
    expect(survivor.destroyed).toBe(false)
    expect(survivor.originLayer).toBeUndefined()
    expect(survivor.layers.some((l) => l.id === 'r17-bind-survivor')).toBe(true)
    expect(
      survivor.anchors.some(
        (a) => (a.role === 'source' || a.role === 'duplex') && a.target === 'rp6-survivor' && a.value === 'kept',
      ),
    ).toBe(true)
    const cr = root.compile([root, survivor])
    expect(cr.actionable.find((s) => s.nodeId === survivor.id)!.props.mode).toBe('kept')

    // doomed child is swept, but the creator teardown did NOT remove its
    // component anchor (the recorded residual — assert the leak)
    expect(doomed.destroyed).toBe(true)
    expect(
      doomed.anchors.some(
        (a) => (a.role === 'source' || a.role === 'duplex') && a.target === 'rp6-doomed',
      ),
    ).toBe(true)
  })
})

/**
 * PF-1..PF-9 — PASS-1 FRESHNESS (the output-preserving compile memo).
 *
 * Contract: `docs/specs/pass1-freshness.md`.
 *
 * `Node.compile(slice)` calls `node.compileLocal()` for EVERY slice member
 * (`src/core/node.ts`). The focused slice is the dirty node plus its whole
 * ancestor chain (`focusedSliceFor`, supervisor), so a one-node content write
 * re-merges the ancestor chain's `pass1` even though no ancestor's `base` or
 * `layers` changed. The memo makes `compileLocal()` a no-op while the node's
 * `layers` array is element-identical to the snapshot its current `pass1` was
 * merged from (`base` is frozen and is never reassigned).
 *
 * ── RED-FIRST (AGENTS item 8) ───────────────────────────────────────────────
 * PF-1, PF-2 and PF-3 are the honest RED set against the pre-memo engine: on
 * the baseline every `compileLocal()` rebuilds `pass1`, so `node.props`
 * returns a NEW object after any compile that includes the node. The GREEN
 * guard cases (PF-4..PF-9) hold on the baseline by construction and are the
 * over-caching tripwires: they must stay green after the memo lands.
 *
 * The observable is the identity of the `props` object (a fresh object per
 * `compileLocal` rebuild — `node.props === node.pass1.props`), never a
 * test-only diagnostic hook, so no assertion is routed through a vacuous
 * surface.
 */
import { describe, it, expect } from 'vitest'
import { Supervisor } from '../../src/core/supervisor.js'
import { createClient } from '../../src/core/client.js'
import { emitElements } from '../../src/core/render-helpers.js'
import type { Node } from '../../src/core/node.js'
import { makeRoot, makeNode, childOf, hub } from '../helpers/fixtures.js'

function tree(): { sup: Supervisor; root: Node; mid: Node; leaf: Node; client: ReturnType<typeof createClient> } {
  const sup = new Supervisor({ hub: hub() })
  const root = makeRoot({ type: 'div', props: { id: 'root' } })
  const mid = childOf(root, makeNode({ type: 'div', props: { id: 'mid' } }))
  const leaf = childOf(mid, makeNode({ type: 'div', props: { id: 'leaf' } }))
  sup.registerNode(root)
  sup.registerNode(mid)
  sup.registerNode(leaf)
  return { sup, root, mid, leaf, client: createClient(sup) }
}

const sig = (cr: { actionable: Array<{ nodeId: string; pathKey: string; type: string; props?: unknown; content?: unknown }> }): string =>
  cr.actionable
    .map(cs => `${cs.nodeId}|${cs.pathKey}|${cs.type}|${JSON.stringify(cs.props ?? null)}|${JSON.stringify(cs.content ?? null)}`)
    .sort()
    .join('\n')

describe('pass-1 freshness — the ancestor re-merge memo', () => {
  it('PF-1: a leaf content apply refreshes the leaf pass-1 only (ancestors keep theirs)', async () => {
    const { sup, root, mid, leaf, client } = tree()
    root.compile(sup.allNodes()) // warm every pass-1
    const rootProps = root.props
    const midProps = mid.props
    const leafProps = leaf.props

    const res = client.apply(leaf.id, [{ targetProp: 'content', mode: 'replace', value: 'v1' }])
    expect(res.status).toBe('applied')
    await sup.flush()

    expect(leaf.content).toBe('v1')
    expect(leaf.props).not.toBe(leafProps) // the dirty node DID re-merge
    expect(mid.props).toBe(midProps) // the ancestors did NOT
    expect(root.props).toBe(rootProps)
  })

  it('PF-2: an unchanged-slice compile preserves every pass-1 object', () => {
    const { sup, root } = tree()
    const slice = sup.allNodes()
    root.compile(slice) // warm
    const before = new Map(slice.map(n => [n.id, n.props]))
    root.compile(slice) // no mutation between the two compiles
    for (const n of slice) expect(n.props).toBe(before.get(n.id))
  })

  it('PF-3: a props state-slice write refreshes the dirty node, not its ancestors', async () => {
    const { sup, root, mid, leaf, client } = tree()
    root.compile(sup.allNodes())
    const rootProps = root.props
    const midProps = mid.props

    const res = client.apply(leaf.id, [{ targetProp: 'props.flag', mode: 'replace', value: 7 }])
    expect(res.status).toBe('applied')
    await sup.flush()

    expect(leaf.props.flag).toBe(7)
    expect(mid.props).toBe(midProps)
    expect(root.props).toBe(rootProps)
  })

  it('PF-4: an addLayer replacement at the SAME index refreshes pass-1', () => {
    const { mid } = tree()
    mid.compile([mid]) // warm: one layer
    mid.addLayer({ id: 'l1', props: { a: 1 } })
    expect(mid.props.a).toBe(1)
    mid.addLayer({ id: 'l1', props: { a: 2 } }) // replace-in-place, same length
    expect(mid.props.a).toBe(2)
    mid.removeLayer('l1')
    expect(mid.props.a).toBeUndefined()
  })

  it('PF-5: a source-scoped layer removal refreshes pass-1', () => {
    const { mid } = tree()
    mid.addLayer({ id: 's1', sourceName: 'remote', props: { b: 1 } })
    expect(mid.props.b).toBe(1)
    mid.removeLayersForSource('remote')
    expect(mid.props.b).toBeUndefined()
  })

  it('PF-6: handlers merge + the DEFECT #27 clear layer stay live through the memo', async () => {
    const { sup, leaf, client } = tree()
    leaf.addLayer({ id: 'h', handlers: [{ name: 'click', event: 'click', body: () => {} }] })
    leaf.compile([leaf])
    expect(leaf.handlers.length).toBe(1)
    const res = client.apply(leaf.id, [{ targetProp: 'handlers', mode: 'replace', value: [] }])
    expect(res.status).toBe('applied')
    await sup.flush()
    expect(leaf.handlers.length).toBe(0)
  })

  it('PF-7: repeated compiles emit identical output (state + props + content)', () => {
    const { sup, root, leaf, client } = tree()
    const nodes = sup.allNodes()
    const a = sig(root.compile(nodes))
    const b = sig(root.compile(nodes))
    expect(b).toBe(a)
    expect(sig(root.compile(nodes))).toBe(a)
    // after a real write the compile output changes, and only the touched node differs
    client.apply(leaf.id, [{ targetProp: 'content', mode: 'replace', value: 'v2' }])
    expect(sig(root.compile(nodes))).not.toBe(a)
  })

  it('PF-8: structural changes (a new child) are visible without a layer change', () => {
    const { sup, mid, leaf } = tree()
    mid.compile(sup.allNodes())
    const kid = childOf(leaf, makeNode({ type: 'span', props: { id: 'kid' } }))
    sup.registerNode(kid)
    const cr = mid.compile(sup.allNodes())
    const emitted = emitElements(cr.actionable, new Map(sup.allNodes().map(n => [n.id, n])))
    expect(emitted.some(e => e.props?.['prop:id'] === 'kid')).toBe(true)
  })

  it('PF-9: clone() carries the source layers into its own fresh pass-1', () => {
    const { leaf } = tree()
    leaf.addLayer({ id: 'c1', props: { c: 3 } })
    const copy = leaf.clone()
    expect(copy.props.c).toBe(3)
    // the copy's snapshot is its own — a later source mutation does not bleed in
    leaf.addLayer({ id: 'c2', props: { c: 4 } })
    expect(copy.props.c).toBe(3)
  })
})

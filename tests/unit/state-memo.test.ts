/**
 * SC-1..SC-16 — `STATE-MEMO-STRUCTURAL-EPOCH` (D33-STATE-RESOLUTION-UNCACHED).
 *
 * Contract: `docs/specs/state-memo.md` (§1 closed bump list, §3 getter
 * semantics, §4 verification + source-scan guard, §5 the test table).
 * Gate record: `docs/specs/d33-state-memoization-review.md` (§4.7, §8).
 *
 * ── RED-FIRST DOCTRINE (spec §8 "Process note", AGENTS item 8) ──────────────
 * The change is OUTPUT-PRESERVING, so classic red-first is split in two:
 *
 *   (a) THE DIAGNOSTIC SEAM — `src/core/state-cache.ts` does not exist before
 *       the implementation. The cache-aware cases load it lazily and assert
 *       `cache !== null`; until the module lands they are the honest RED set.
 *       That covers the counters (`SC-2`, `SC-3`, `SC-14`), the negative
 *       control (`SC-16`), the bump-trap cases (`SC-4`, `SC-5`, `SC-6`,
 *       `SC-9`) and the restore identity case (`SC-10`).
 *   (b) THE MUTATION SET — `SC-4`/`SC-5`/`SC-6`/`SC-9` must fail against the
 *       NAIVE bump policy (bump only in `Link.addAnchor`/`Link.removeAnchor`).
 *       Those cases arm verification mode (`setStateCacheVerification(true)`)
 *       and warm the node BEFORE the structural mutation: a missed bump leaves
 *       an epoch-equal cache entry, the next read hits it, verification
 *       recomputes the uncached walk and throws. With the full eight-site bump
 *       list the same cases are green.
 *
 * The PARITY cases (`SC-1`, `SC-7`, `SC-8`, `SC-11`, `SC-12`, `SC-13`,
 * `SC-15`) hold on the uncached baseline by construction: they compare the
 * getter against this file's OWN uncached oracle — re-implemented verbatim
 * from `node.ts`'s `stateFrom`/`pathKeyFrom` so no assertion is routed through
 * a vacuous observable (`serializeNode` hard-codes `state: 'in-tree'`;
 * `nodeToLegacy` never reads state — spec §8 "Vacuous").
 *
 * ── THE ORACLE (never the engine's own memo) ────────────────────────────────
 * `uncachedState`/`uncachedStateFrom` mirror `node.ts:623-647` line for line;
 * `uncachedPathKey` mirrors `node.ts:727-743`. Both read only the PUBLIC
 * surface (`stateChildAnchor`, `anchor.link.anchorsOf`, `parent`, `destroyed`),
 * so a cached getter cannot make its own verdict pass.
 *
 * ── STATES / FAIL-STATES ENUMERATED ─────────────────────────────────────────
 *   SC-1  scripted seed → attach → compile/seam → move → content → clone →
 *         destroy, every node's state+pathKey after every op vs the oracle
 *   SC-2  two reads per node, no structural op: misses Δ0, hits Δn
 *   SC-3  content/props/css/handlers/hooks `state-slice` + markDirty: value
 *         unchanged, misses Δ0 (over-invalidation fails)
 *   SC-4  `reconcileParentTargets` on an ALREADY-reconciled graph
 *         (`famLink !== link` branch)
 *   SC-5  detach (the raw `detachNodeSafe` splice) → unplaced → attach → in-tree
 *   SC-6  both destroy branches observed on a DESCENDANT: (a) runtimeMinted
 *         `{kind:'destroy'}` → `markDestroyed`; (b) `destroy()` + sweep drain →
 *         `finalizeDestroyed`
 *   SC-7  seam materialization: def-root `prototype` before compile, carrier
 *         + `in-tree` after (warm before, mutate, re-read)
 *   SC-8  C9(a) seeded anchor circle (`tests/unit/node.test.ts:628`): both
 *         `unplaced`, repeated reads do not overflow
 *   SC-9  clone-instance: warm source, clone lands `in-tree`, source unchanged
 *   SC-10 `_restoreBase` via condense+replay: old generation evicted/destroyed,
 *         new seeded instance correct, identity-keyed cache not reused
 *   SC-11 two isolated graph scopes sharing ONE hub: structural op in B, A's
 *         reads correct (correctness only — not cache survival)
 *   SC-12 frozen `ApplyStatus`/journal/`dirtied` parity + the unplaced
 *         `state-slice` `no-usable-state` gate
 *   SC-13 the source-scan guard: five direct-write patterns over `src/**`
 *         equal a pinned allow-list (line numbers intentionally NOT pinned —
 *         bump insertions shift them; the file + normalized text is the site)
 *   SC-14 an unchanged compile bumps the epoch 0 times; one anchor add ≥1
 *   SC-15 `pathKey` memoized === the uncached walk across attach/move/
 *         markDestroyed/content
 *   SC-16 negative control: verification ON, a RAW structural write leaves a
 *         stale entry, the next read throws
 */
import { describe, it, expect, afterEach, vi } from 'vitest'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Node, reconcileParentTargets, type Node as NodeType } from '../../src/core/node.js'
import { Link } from '../../src/core/link.js'
import { Supervisor } from '../../src/core/supervisor.js'
import { EventBridge } from '../../src/core/events.js'
import { translateLegacy } from '../../src/core/translate.js'
import { createIsolatedScope, registerContentNode } from '../../src/core/registry.js'
import { makeRoot, makeNode, childOf, hub, familyLink } from '../helpers/fixtures.js'
import type { Anchor, NodeBaseData, NodeState } from '../../src/core/types.js'

// ============================================================================
// 0. The lazy diagnostic seam + test hygiene
// ============================================================================

/** The new leaf module. Its absence IS the red seam (spec §8 process note). */
async function loadCache(): Promise<typeof import('../../src/core/state-cache.js') | null> {
  try {
    return await import('../../src/core/state-cache.js')
  } catch {
    return null
  }
}

/** One macrotask turn drains the module sweep (`registry.ts:279-286`); two is
 *  the defensive turn used by the repo's other lifecycle suites. */
function flushSweep(ms = 0): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms))
}

afterEach(async () => {
  vi.restoreAllMocks()
  const cache = await loadCache()
  // Never leak the global verification switch into another suite/test.
  cache?.setStateCacheVerification(false)
})

// ============================================================================
// 1. THE TEST'S OWN UNCACHED ORACLE — `node.ts` `stateFrom`/`pathKeyFrom`
// ============================================================================

/** `get state()` (`node.ts:623-628`) — verbatim, with the `destroyed`
 *  short-circuit FIRST and the same `seen` (id-keyed) cycle rule. */
function uncachedState(node: NodeType): NodeState {
  if (node.destroyed) return 'destroyed'
  const child = node.stateChildAnchor()
  if (!child) return 'unplaced'
  return uncachedStateFrom(child, 0, new Set<string>())
}

/** `stateFrom` (`node.ts:630-647`) — verbatim. */
function uncachedStateFrom(child: Anchor, depth: number, seen: Set<string>): NodeState {
  const parentAnchor = child.link.anchorsOf('parent')[0]
  if (!parentAnchor) return 'unplaced'
  const target = parentAnchor.target
  if (target === 'rootNode') return 'in-tree'
  if (target === 'component') return 'prototype'
  if (target === 'contentNodes') return 'in-tree'
  if (typeof target === 'object' && target !== null) {
    const owner = target as NodeType
    if (owner.destroyed) return 'unplaced'
    if (seen.has(owner.id)) return 'unplaced'
    seen.add(owner.id)
    const ownerChild = owner.stateChildAnchor()
    if (!ownerChild) return 'unplaced'
    return uncachedStateFrom(ownerChild, depth + 1, seen)
  }
  return 'unplaced'
}

/** `get pathKey()` (`node.ts:727-743`) — verbatim, start-dependent by design
 *  (a cycle's terminal repeat returns the starting id; never written back). */
function uncachedPathKey(node: NodeType, seen = new Set<string>()): string {
  if (seen.has(node.id)) return node.id
  seen.add(node.id)
  const parent = node.parent
  if (!parent) return uncachedState(node) === 'in-tree' ? 'root' : node.id
  return `${uncachedPathKey(parent, seen)}/${node.id}`
}

/** The scripted seam fixture shared by SC-1 and SC-7: a provider def-root
 *  (`prototype` before materialization) plus a consumer that seams it. */
function seamScenario(): ReturnType<typeof translateLegacy> {
  return translateLegacy({
    template: {
      root: {
        type: 'app',
        children: [
          { type: 'provider', component: { reference: 'defA', value: { type: 'div', children: [{ type: 'span', content: 'sc-def' }] } } },
          { type: 'section', content: 'own text', component: { reference: 'defA', target: 'children' } },
        ],
      },
    },
    content: [],
  } as never)
}

/** A plain, fully live family tree (no seam/target anchors — nothing the
 *  compile can structurally rewrite). */
function plainTree(): { root: NodeType; a: NodeType; b: NodeType; all: NodeType[] } {
  const root = makeRoot({ type: 'div' }, 'plain-root')
  const a = childOf(root, makeNode({ type: 'div' }, 'plain-a'), 0)
  const b = childOf(a, makeNode({ type: 'span' }, 'plain-b'), 0)
  return { root, a, b, all: [root, a, b] }
}

// ============================================================================
// 2. SC-1 — scripted parity (verify on when the module exists)
// ============================================================================

describe('SC-1 — scripted parity: the memoized getter returns the uncached walk after EVERY op', () => {
  it('SC-1 seed → attach → compile/seam → move → content → clone → destroy; state + pathKey parity at every step', async () => {
    const cache = await loadCache()
    if (cache) {
      cache.resetStateCacheForTests()
      // The spec's `PP_STATE_CACHE_VERIFY=1` landing mode; the setter is the
      // documented test-only equivalent (`state-memo.md` §2/§4).
      cache.setStateCacheVerification(true)
    }
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      const t = seamScenario()
      const live: NodeType[] = [...t.nodes]
      const seamHub = t.root.hubFor
      const sup = new Supervisor({ events: new EventBridge(), ...(seamHub ? { hub: seamHub } : {}) })
      for (const n of live) sup.registerNode(n)

      const check = (label: string): void => {
        for (const n of live) {
          expect(n.state, `${label}: ${n.id} state`).toBe(uncachedState(n))
          expect(n.pathKey, `${label}: ${n.id} pathKey`).toBe(uncachedPathKey(n))
        }
      }

      check('seed')

      const consumer = t.root.children[1]!
      const added = makeNode({ type: 'p' }, 'sc1-added')
      const attached = sup.apply({ kind: 'attach', node: added, to: consumer })
      expect(attached.status).toBe('applied')
      live.push(added)
      check('attach')

      t.root.compile(live)
      check('compile/seam')

      const moved = sup.apply({ kind: 'move', node: added, to: { parent: t.root } })
      expect(moved.status).toBe('applied')
      check('move')

      const content = sup.apply({
        kind: 'state-slice',
        node: consumer,
        mutation: [{ targetProp: 'content', mode: 'replace', value: 'sc1-content' }],
      })
      expect(content.status).toBe('applied')
      check('content')

      const cloned = sup.apply({ kind: 'clone-instance', source: added, slot: t.root } as never)
      expect(cloned.status).toBe('applied')
      const copy = sup.allNodes().find(n => n.runtimeMinted)!
      expect(copy, 'the clone-instance op must mint a runtimeMinted copy').toBeDefined()
      live.push(copy)
      check('clone')

      const destroyed = sup.apply({ kind: 'destroy', node: copy })
      expect(destroyed.status).toBe('applied')
      check('destroy')

      await sup.flush()
      await flushSweep()
      check('flush')
    } finally {
      warn.mockRestore()
    }
  })
})

// ============================================================================
// 3. SC-2/SC-3/SC-14 — the anti-no-op / anti-over-invalidation counters
// ============================================================================

describe('SC-2/SC-3/SC-14 — the counters distinguish a working cache from bump-per-visit noise', () => {
  it('SC-2 cache is active and bounded: second pass over every node has misses Δ0 and hits Δn', async () => {
    const cache = await loadCache()
    expect(cache, 'SC-2: src/core/state-cache.ts must exist (the diagnostic seam)').not.toBeNull()
    if (!cache) return
    const t = plainTree()
    cache.resetStateCacheForTests()

    for (const n of t.all) void n.state
    const first = cache.stateCacheStats()
    expect(first.misses, 'SC-2: the first pass must MISS on every node').toBe(t.all.length)

    for (const n of t.all) void n.state
    const second = cache.stateCacheStats()
    expect(second.misses - first.misses, 'SC-2: no structural op between the passes ⇒ no misses').toBe(0)
    expect(second.hits - first.hits, 'SC-2: every second-pass read must HIT').toBe(t.all.length)
  })

  it('SC-3 content/props/css/handlers/hooks writes + markDirty do NOT invalidate (value and misses Δ0)', async () => {
    const cache = await loadCache()
    expect(cache, 'SC-3: src/core/state-cache.ts must exist (the diagnostic seam)').not.toBeNull()
    if (!cache) return
    const t = plainTree()
    const sup = new Supervisor({ events: new EventBridge() })
    for (const n of t.all) sup.registerNode(n)
    // SC-3 FIXTURE (2026-12-06): the managed-channel hook gate requires a
    // same-node `source`/`duplex` anchor for `hooks.<name>`
    // (`hook-name-unresolved` otherwise). Give the node under test the theme
    // provider so the mutation list stays exactly as written; the anchor is
    // non-structural input and the write remains a non-structural `hooks` write.
    const themeHub = t.root.hubFor
    if (!themeHub) throw new Error('SC-3 FIXTURE: plainTree root lost its hub')
    t.a.addAnchor('source', 'theme', {}, themeHub.linkFor('theme', 'component'))
    cache.resetStateCacheForTests()

    const before = t.all.map(n => n.state)
    const pre = cache.stateCacheStats()

    const res = sup.apply({
      kind: 'state-slice',
      node: t.a,
      mutation: [
        { targetProp: 'content', mode: 'replace', value: 'sc3' },
        { targetProp: 'props.title', mode: 'replace', value: 'sc3' },
        { targetProp: 'css.color', mode: 'replace', value: 'red' },
        { targetProp: 'handlers', mode: 'replace', value: [] },
        { targetProp: 'hooks.theme', mode: 'replace', value: 'dark' },
      ],
    })
    expect(res.status).toBe('applied')
    t.a.markDirty('remote')
    t.a.markDirty('remote')

    const after = t.all.map(n => n.state)
    const post = cache.stateCacheStats()
    expect(after, 'SC-3: non-structural writes must not change any state').toEqual(before)
    expect(post.misses - pre.misses, 'SC-3: non-structural writes must not invalidate the cache').toBe(0)
    await flushSweep()
  })

  it('SC-14 an unchanged N-node compile bumps the epoch 0 times; one anchor add bumps ≥1', async () => {
    const cache = await loadCache()
    expect(cache, 'SC-14: src/core/state-cache.ts must exist (the diagnostic seam)').not.toBeNull()
    if (!cache) return
    const t = plainTree()
    const slice = t.all
    cache.resetStateCacheForTests()

    t.root.compile(slice)
    const afterFirst = cache.stateCacheStats().bumps
    expect(afterFirst, 'SC-14: the first compile of an unchanged slice must not bump').toBe(0)

    t.root.compile(slice)
    const afterSecond = cache.stateCacheStats().bumps
    expect(afterSecond - afterFirst, 'SC-14: a second unchanged compile must not bump').toBe(0)

    childOf(t.root, makeNode({ type: 'p' }, 'sc14-added'), 1)
    expect(cache.stateCacheStats().bumps - afterSecond, 'SC-14: one anchor add must bump the epoch').toBeGreaterThanOrEqual(1)
  })
})

// ============================================================================
// 4. SC-4/SC-5/SC-6/SC-9 — the bump traps (verification-armed mutation set)
// ============================================================================

describe('SC-4/SC-5/SC-6/SC-9 — the closed bump list, enforced by verification mode', () => {
  it('SC-4 reconcileParentTargets on an already-reconciled graph: child/parent correct, misses Δ>0', async () => {
    const cache = await loadCache()
    expect(cache, 'SC-4: src/core/state-cache.ts must exist (the diagnostic seam)').not.toBeNull()
    if (!cache) return
    const root = makeRoot({ type: 'div' }, 'sc4-root')
    const child = childOf(root, makeNode({ type: 'div' }, 'sc4-child'), 0)
    cache.resetStateCacheForTests()
    cache.setStateCacheVerification(true)

    expect(child.state).toBe('in-tree') // warm under epoch E
    expect(root.state).toBe('in-tree')
    const m0 = cache.stateCacheStats().misses

    // The graph is already reconciled; the local `familyLinks` map is empty, so
    // `reconcileParentTargets` mints a NEW family link and takes the
    // `famLink !== link` re-home branch (the `pa.target` / `a.link` raw writes).
    reconcileParentTargets([root, child])

    expect(child.parent).toBe(root)
    expect(child.state, 'SC-4: the child must resolve through the re-homed family link').toBe('in-tree')
    expect(root.state, 'SC-4: the parent must stay in-tree').toBe('in-tree')
    expect(cache.stateCacheStats().misses - m0, 'SC-4: the re-home must invalidate the warmed entries').toBeGreaterThan(0)
  })

  it('SC-5 detach → unplaced → attach → in-tree (the raw detachNodeSafe splice is a trap)', async () => {
    const cache = await loadCache()
    expect(cache, 'SC-5: src/core/state-cache.ts must exist (the diagnostic seam)').not.toBeNull()
    if (!cache) return
    const root = makeRoot({ type: 'div' }, 'sc5-root')
    const child = childOf(root, makeNode({ type: 'div' }, 'sc5-child'), 0)
    const sup = new Supervisor({ events: new EventBridge() })
    sup.registerNode(root)
    sup.registerNode(child)
    cache.resetStateCacheForTests()
    cache.setStateCacheVerification(true)

    expect(child.state).toBe('in-tree') // warm
    const m0 = cache.stateCacheStats().misses
    const d = sup.apply({ kind: 'detach', node: child })
    expect(d.status).toBe('applied')
    expect(child.state).toBe('unplaced')
    const m1 = cache.stateCacheStats().misses
    expect(m1 - m0, 'SC-5: detachNodeSafe must invalidate the warmed entry').toBeGreaterThan(0)

    const a = sup.apply({ kind: 'attach', node: child, to: root })
    expect(a.status).toBe('applied')
    expect(child.state).toBe('in-tree')
    expect(cache.stateCacheStats().misses - m1, 'SC-5: the re-attach must invalidate again').toBeGreaterThan(0)
    await sup.flush()
  })

  it('SC-6 both destroy branches on a DESCENDANT: (a) markDestroyed, (b) destroy()+sweep finalizeDestroyed', async () => {
    const cache = await loadCache()
    expect(cache, 'SC-6: src/core/state-cache.ts must exist (the diagnostic seam)').not.toBeNull()
    if (!cache) return
    cache.resetStateCacheForTests()
    cache.setStateCacheVerification(true)

    // (a) runtimeMinted retention destroy → `Node.markDestroyed` (site 7).
    {
      const root = makeRoot({ type: 'div' }, 'sc6a-root')
      const source = childOf(root, makeNode({ type: 'div' }, 'sc6a-source'), 0)
      const sup = new Supervisor({ events: new EventBridge() })
      sup.registerNode(root)
      sup.registerNode(source)
      const cloned = sup.apply({ kind: 'clone-instance', source, slot: root } as never)
      expect(cloned.status).toBe('applied')
      const minted = sup.allNodes().find(n => n.runtimeMinted)!
      const descendant = childOf(minted, makeNode({ type: 'span' }, 'sc6a-descendant'), 0)
      sup.registerNode(descendant)

      expect(descendant.state).toBe('in-tree') // warm
      expect(minted.state).toBe('in-tree')
      const res = sup.apply({ kind: 'destroy', node: minted })
      expect(res.status).toBe('applied')
      expect(minted.state).toBe('destroyed')
      expect(descendant.state, 'SC-6(a): the descendant must leave the tree when its ancestor is marked destroyed').toBe('unplaced')
      expect(descendant.destroyed).toBe(false)
    }

    // (b) the async sweep's bare write → `finalizeDestroyed` (site 8).
    {
      const root = makeRoot({ type: 'div' }, 'sc6b-root')
      const ancestor = childOf(root, makeNode({ type: 'div' }, 'sc6b-ancestor'), 0)
      const descendant = childOf(ancestor, makeNode({ type: 'span' }, 'sc6b-descendant'), 0)
      // A payload/content descendant is sweep-exempt (`registry.ts:433`); it is
      // exactly the "live descendant of a swept node" whose state must flip.
      registerContentNode(descendant)
      const sup = new Supervisor({ events: new EventBridge() })
      sup.registerNode(root)
      sup.registerNode(ancestor)
      sup.registerNode(descendant)

      expect(descendant.state).toBe('in-tree') // warm
      expect(ancestor.state).toBe('in-tree')
      ancestor.destroy() // raw Node.destroy → destroyLinks → sweep queue
      await flushSweep()
      await flushSweep()
      expect(ancestor.destroyed, 'SC-6(b): the sweep must finalize the destroyed ancestor').toBe(true)
      expect(ancestor.state).toBe('destroyed')
      expect(descendant.destroyed, 'SC-6(b): the content descendant survives the sweep').toBe(false)
      expect(descendant.state, 'SC-6(b): the surviving descendant must read unplaced, not a stale in-tree').toBe('unplaced')
    }
  })

  it('SC-9 clone-instance: the clone lands in-tree and the source is unchanged', async () => {
    const cache = await loadCache()
    expect(cache, 'SC-9: src/core/state-cache.ts must exist (the diagnostic seam)').not.toBeNull()
    if (!cache) return
    const root = makeRoot({ type: 'div' }, 'sc9-root')
    const source = childOf(root, makeNode({ type: 'div' }, 'sc9-source'), 0)
    const sup = new Supervisor({ events: new EventBridge() })
    sup.registerNode(root)
    sup.registerNode(source)
    cache.resetStateCacheForTests()
    cache.setStateCacheVerification(true)

    expect(source.state).toBe('in-tree') // warm
    const sourcePath = source.pathKey
    const m0 = cache.stateCacheStats().misses

    const res = sup.apply({ kind: 'clone-instance', source, slot: root, priority: 1 } as never)
    expect(res.status).toBe('applied')
    const copy = sup.allNodes().find(n => n.runtimeMinted)!
    expect(copy).toBeDefined()
    expect(copy).not.toBe(source)

    expect(copy.state, 'SC-9: the clone-instance slot attach must make the copy in-tree').toBe('in-tree')
    expect(copy.pathKey).toBe(uncachedPathKey(copy))
    expect(source.state, 'SC-9: the source is untouched').toBe('in-tree')
    expect(source.pathKey).toBe(sourcePath)
    expect(cache.stateCacheStats().misses - m0, 'SC-9: the clone-instance raw splice path must invalidate warmed entries').toBeGreaterThan(0)
  })
})

// ============================================================================
// 5. SC-7 — seam materialization (parity; green on the uncached baseline)
// ============================================================================

describe('SC-7 — seam materialization: prototype before, carrier + in-tree after compile', () => {
  it('SC-7 warm the def-root prototype, compile (the structural materialization), re-read a carrier in-tree', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      const t = seamScenario()
      const proto = t.nodes.find(n => n.state === 'prototype')!
      expect(proto, 'SC-7 FIXTURE: the scenario must mint a prototype def-root').toBeDefined()
      // The WARM read: the value the cache (when present) must invalidate.
      expect(proto.state).toBe('prototype')

      t.root.compile(t.nodes)

      expect(proto.state, 'SC-7: the materialized def-root must resolve in-tree').toBe('in-tree')
      expect(uncachedState(proto)).toBe('in-tree')
      expect(
        proto.anchors.some(a => a.role === 'child' && a.options.seam !== undefined),
        'SC-7: the def-root must carry the layer-materialized seam CHILD carrier anchor',
      ).toBe(true)
    } finally {
      warn.mockRestore()
    }
  })
})

// ============================================================================
// 6. SC-8 — the C9(a) seeded anchor circle (parity; repeated reads)
// ============================================================================

describe('SC-8 — the C9(a) circle resolves unplaced from either entry point, repeatedly', () => {
  it('SC-8 seeded string refs reconciled into an anchor circle ⇒ both unplaced, warm and re-read (no overflow)', () => {
    const a = new Node(
      { type: 'a', anchors: [{ role: 'child', target: 'circle-b', parent: 'circle-b' }] } as unknown as NodeBaseData,
      hub(),
      'circle-a',
    )
    const b = new Node(
      { type: 'b', anchors: [{ role: 'child', target: 'circle-a', parent: 'circle-a' }] } as unknown as NodeBaseData,
      hub(),
      'circle-b',
    )
    reconcileParentTargets([a, b])
    expect(a.parent).toBe(b)
    expect(b.parent).toBe(a)

    expect(a.state).toBe('unplaced')
    expect(b.state).toBe('unplaced')
    // Repeated reads: the cache must serve the same terminal answer (a cycle
    // may never turn into a stack overflow or an epoch-stale value).
    for (let i = 0; i < 5; i += 1) {
      expect(a.state).toBe('unplaced')
      expect(b.state).toBe('unplaced')
      expect(a.state).toBe(uncachedState(a))
      expect(b.state).toBe(uncachedState(b))
    }
  })
})

// ============================================================================
// 7. SC-10 — condense restore / `_restoreBase` identity
// ============================================================================

describe('SC-10 — the condensed-base restore replaces the generation without carrying cache entries', () => {
  it('SC-10 warm, restore, new seeded instance correct; the pre-base node is evicted/destroyed', async () => {
    const cache = await loadCache()
    expect(cache, 'SC-10: src/core/state-cache.ts must exist (the diagnostic seam)').not.toBeNull()
    if (!cache) return
    cache.resetStateCacheForTests()

    const root = makeRoot({ type: 'div' }, 'sc10-root')
    const child = childOf(root, makeNode({ type: 'span' }, 'sc10-child'), 0)
    const sup = new Supervisor({ hub: root.hubFor!, events: new EventBridge(), maxJournalLength: 2 })
    sup.registerNode(root)
    sup.registerNode(child)

    // The condense recipe: a small base and enough journal BYTES that the D5
    // size guard rewrites instead of warning `condense-skipped-size`.
    const blob = 'x'.repeat(4000)
    for (let i = 0; i < 6; i += 1) {
      const res = sup.apply({
        kind: 'state-slice',
        node: root,
        mutation: [{ targetProp: 'props.blob', mode: 'replace', value: `${blob}${i}` }],
      })
      expect(res.status, `SC-10 FIXTURE: write ${i} must apply`).toBe('applied')
    }
    await sup.flush()
    await flushSweep(10)
    await flushSweep(10)
    expect(sup.journalEntries().basePresent, 'SC-10 FIXTURE: the deferred condense must install a base marker').toBe(true)

    const oldChild = sup.getNode('sc10-child')!
    cache.setStateCacheVerification(true)
    expect(oldChild.state, 'SC-10: the pre-base generation is in-tree').toBe('in-tree')

    const replay = sup.replay()
    expect(replay.status).toBe('applied')

    const newChild = sup.getNode('sc10-child')!
    expect(newChild, 'SC-10: the restore must re-seed the node').toBeDefined()
    expect(newChild, 'SC-10: the restore must create a NEW object, not reuse the identity').not.toBe(oldChild)
    expect(newChild.state, 'SC-10: fresh objects must start cold and resolve correctly').toBe('in-tree')
    expect(uncachedState(newChild)).toBe('in-tree')
    expect(newChild.pathKey).toBe(uncachedPathKey(newChild))

    await flushSweep(10)
    await flushSweep(10)
    expect(oldChild.destroyed, 'SC-10: the pre-base generation must be destroyed/evicted').toBe(true)
    expect(newChild.destroyed).toBe(false)
  })
})

// ============================================================================
// 8. SC-11 — cross-graph correctness (one hub, two isolated scopes)
// ============================================================================

describe('SC-11 — a structural op in graph B leaves graph A’s reads correct (cross-graph correctness only)', () => {
  it('SC-11 same hub, two isolated scopes: B destroys its child; A is still in-tree with the same pathKey', async () => {
    const sharedHub = hub()
    const scopeA = createIsolatedScope()
    const scopeB = createIsolatedScope()

    const rootA = new Node({ type: 'div' }, sharedHub, 'iso-root-a', undefined, scopeA)
    familyLink(rootA, 'rootNode')
    const childA = new Node({ type: 'div' }, sharedHub, 'iso-child-a', undefined, scopeA)
    childOf(rootA, childA)

    const rootB = new Node({ type: 'div' }, sharedHub, 'iso-root-b', undefined, scopeB)
    familyLink(rootB, 'rootNode')
    const childB = new Node({ type: 'div' }, sharedHub, 'iso-child-b', undefined, scopeB)
    childOf(rootB, childB)

    expect(childA.state).toBe('in-tree') // warm
    const pathA = childA.pathKey
    expect(childB.state).toBe('in-tree')

    const supB = new Supervisor({ hub: sharedHub, graphScope: scopeB, events: new EventBridge() })
    supB.registerNode(rootB)
    supB.registerNode(childB)
    const destroyed = supB.apply({ kind: 'destroy', node: childB })
    expect(destroyed.status).toBe('applied')
    expect(childB.state).toBe('unplaced')
    await flushSweep()
    await flushSweep()
    expect(childB.destroyed, 'SC-11: B’s own destroy finalizes in B’s scope').toBe(true)

    // Correctness only: the global epoch is allowed to drop A's cache entries
    // (cross-graph invalidation is perf-only — spec §4.1/§5.3).
    expect(childA.state, 'SC-11: graph A is unaffected by B’s structural op').toBe('in-tree')
    expect(childA.pathKey).toBe(pathA)
    expect(rootA.state).toBe('in-tree')
  })
})

// ============================================================================
// 9. SC-12 — ApplyStatus / journal / dirtied golden parity
// ============================================================================

/** Captured from the pre-change build (the change is output-preserving). */
const SC12_GOLDEN_RESULTS = [
  { status: 'applied', dirtied: ['g-loose'] },
  { status: 'applied', dirtied: ['g-loose'] },
  { status: 'applied', dirtied: ['g-loose'] },
  { status: 'applied', dirtied: ['g-b'] },
  { status: 'applied', dirtied: ['g-a'] },
  { status: 'no-usable-state', nodeState: 'unplaced' },
] as const

const SC12_GOLDEN_JOURNAL = [
  { index: 0, kind: 'attach', status: 'applied' },
  { index: 1, kind: 'detach', status: 'applied' },
  { index: 2, kind: 'attach', status: 'applied' },
  { index: 3, kind: 'move', status: 'applied' },
  { index: 4, kind: 'state-slice', status: 'applied' },
] as const

describe('SC-12 — ApplyStatus / journal / dirtied parity against the recorded pre-change run', () => {
  it('SC-12 the scripted op stream has byte-identical status/dirtied/journal rows', () => {
    const root = makeRoot({ type: 'div' }, 'g-root')
    const a = childOf(root, makeNode({ type: 'div' }, 'g-a'), 0)
    const b = childOf(a, makeNode({ type: 'span' }, 'g-b'), 0)
    const loose = makeNode({ type: 'p' }, 'g-loose')
    const orphan = makeNode({ type: 'p' }, 'g-orphan')
    const sup = new Supervisor({ events: new EventBridge() })
    for (const n of [root, a, b, loose]) sup.registerNode(n)

    const results = [
      sup.apply({ kind: 'attach', node: loose, to: root }),
      sup.apply({ kind: 'detach', node: loose }),
      sup.apply({ kind: 'attach', node: loose, to: a }),
      sup.apply({ kind: 'move', node: b, to: { parent: root } }),
      sup.apply({ kind: 'state-slice', node: a, mutation: [{ targetProp: 'content', mode: 'replace', value: 'x' }] }),
      sup.apply({ kind: 'state-slice', node: orphan, mutation: [{ targetProp: 'content', mode: 'replace', value: 'y' }] }),
    ].map(r => {
      const projected: { status: string; dirtied?: unknown; nodeState?: unknown } = { status: r.status }
      if ('dirtied' in r && r.dirtied !== undefined) projected.dirtied = r.dirtied
      if ('nodeState' in r && r.nodeState !== undefined) projected.nodeState = r.nodeState
      return projected
    })

    expect(results).toEqual(SC12_GOLDEN_RESULTS)

    const journal = sup.journalEntries({ afterIndex: 0, limit: 100 })
    expect(journal.totalEntries, 'SC-12: the no-usable-state op must not be journaled').toBe(SC12_GOLDEN_JOURNAL.length)
    expect(
      journal.entries.map(e => ({ index: e.index, kind: e.kind, status: e.status })),
      'SC-12: the journal is byte-identical',
    ).toEqual(SC12_GOLDEN_JOURNAL)
  })
})

// ============================================================================
// 10. SC-13 — the source-scan guard
// ============================================================================

/** Repo root from this file (`tests/unit/` → repo root). */
const REPO_ROOT = fileURLToPath(new URL('../..', import.meta.url)).replace(/\/$/, '')

function srcSites(pattern: RegExp): Array<{ file: string; line: number; text: string }> {
  const out: Array<{ file: string; line: number; text: string }> = []
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const p = join(dir, entry.name)
      if (entry.isDirectory()) walk(p)
      else if (entry.name.endsWith('.ts')) {
        readFileSync(p, 'utf8').split('\n').forEach((text, i) => {
          if (pattern.test(text)) out.push({ file: p.slice(REPO_ROOT.length + 1), line: i + 1, text: text.trim() })
        })
      }
    }
  }
  walk(join(REPO_ROOT, 'src'))
  return out
}

/** The five patterns of `state-memo.md` §4.7, verbatim. */
const SC13_PATTERNS: Array<{ name: string; re: RegExp }> = [
  { name: 'anchors-mutation', re: /\.anchors\.(push|splice|length\s*=)/ },
  { name: 'target-assignment', re: /\.target\s*=\s*[^=]/ },
  { name: 'link-assignment', re: /\.link\s*=\s*[^=]/ },
  { name: 'seam-assignment', re: /\.options\.seam\s*=\s*[^=]/ },
  { name: 'destroyed-assignment', re: /destroyed\s*=\s*true/ },
]

/** Every match a site may produce (a line matching two patterns is recorded
 *  once — the `srcSites` union, then de-duplicated by file+text). */
function scanSites(): Array<{ file: string; line: number; text: string }> {
  const seen = new Set<string>()
  const out: Array<{ file: string; line: number; text: string }> = []
  for (const { re } of SC13_PATTERNS) {
    for (const site of srcSites(re)) {
      const key = `${site.file}\u0000${site.line}`
      if (seen.has(key)) continue
      seen.add(key)
      out.push(site)
    }
  }
  return out
}

/** THE PINNED ALLOW-LIST (spec §4.7 / §5.4: the eight bump sites + the known
 *  raw sites). Pinned as `file` + whitespace-normalized TEXT, not line
 *  numbers: the implementation inserts `bumpStateEpoch()` lines at these sites,
 *  which shifts every line below it. A NEW direct write changes the multiset. */
const SC13_ALLOW_LIST: readonly string[] = [
  // link.ts — the four raw Link writes (bump sites 1-3 + the destroy side)
  'src/core/link.ts\u0000this.anchors.push(a)',
  'src/core/link.ts\u0000this.anchors.splice(idx, 1)',
  'src/core/link.ts\u0000this.anchors.length = 0',
  'src/core/link.ts\u0000if (i !== -1) owner.anchors.splice(i, 1)',
  // node.ts — seed reconcile, the anchors.length READ false positive, add/remove,
  // orphan, reconcileParentTargets (sites 6 + the link re-home), markDestroyed
  'src/core/node.ts\u0000if (resolved) pa.target = resolved',
  'src/core/node.ts\u0000if (!Array.isArray(layer.anchors) || layer.anchors.length === 0) continue',
  'src/core/node.ts\u0000this.destroyed = true',
  'src/core/node.ts\u0000this.anchors.push(anchor)',
  'src/core/node.ts\u0000this.anchors.splice(idx, 1)',
  'src/core/node.ts\u0000this.anchors.splice(idx, 1)',
  'src/core/node.ts\u0000if (resolved) (pa as { target: unknown }).target = resolved',
  'src/core/node.ts\u0000if (oldIdx !== -1) link.anchors.splice(oldIdx, 1)',
  'src/core/node.ts\u0000;(a as { link: unknown }).link = famLink',
  // ops.ts — detachNodeSafe's four raw splices (bump site 4)
  'src/core/ops.ts\u0000if (idx !== -1) link.anchors.splice(idx, 1)',
  'src/core/ops.ts\u0000if (nIdx !== -1) node.anchors.splice(nIdx, 1)',
  'src/core/ops.ts\u0000if (oi !== -1) owner.anchors.splice(oi, 1)',
  'src/core/ops.ts\u0000link.anchors.length = 0',
  // registry.ts — finalizeDestroyed's bare write (bump site 8)
  'src/core/registry.ts\u0000node.destroyed = true',
  // supervisor.ts — clone-instance's raw inherited-anchor splice (SC-9)
  'src/core/supervisor.ts\u0000if (idx !== -1) copy.anchors.splice(idx, 1)',
  // translate.ts — `binding.target =` is a local PLAN object, never an anchor
  'src/core/translate.ts\u0000if (applyPath !== undefined) binding.target = applyPath',
  'src/core/translate.ts\u0000else if (typeof a.options.seam === \'string\') binding.target = a.options.seam',
  'src/core/translate.ts\u0000else if (typeof a.options.handlerEvent === \'string\') binding.target = `handlers.${a.options.handlerEvent}`',
]

function siteKey(site: { file: string; text: string }): string {
  return `${site.file}\u0000${site.text.replace(/\s+/g, ' ').trim()}`
}

describe('SC-13 — the source-scan guard: the direct-write set equals the pinned allow-list', () => {
  it('SC-13 a new `.anchors`/`.target`/`.link`/`.options.seam`/`destroyed = true` write fails the guard', () => {
    const measured = scanSites().map(siteKey).sort()
    const allowed = [...SC13_ALLOW_LIST].sort()
    expect(
      measured,
      'SC-13: the direct structural-write set over `src/**` drifted from the pinned allow-list — a NEW write must join the audited bump list (spec §4.7) or be expressed through a primitive, never silently pass',
    ).toEqual(allowed)
  })
})

// ============================================================================
// 11. SC-15 — `pathKey` parity across attach/move/destroy/content
// ============================================================================

describe('SC-15 — `pathKey` is the same as the uncached walk across every structural op', () => {
  it('SC-15 attach, move, markDestroyed, content write: memoized === uncached; compiled pathKeys agree', async () => {
    const root = makeRoot({ type: 'div' }, 'sc15-root')
    const a = childOf(root, makeNode({ type: 'div' }, 'sc15-a'), 0)
    const b = childOf(a, makeNode({ type: 'span' }, 'sc15-b'), 0)
    const nodes: NodeType[] = [root, a, b]
    const sup = new Supervisor({ events: new EventBridge() })
    for (const n of nodes) sup.registerNode(n)

    const check = (label: string): void => {
      for (const n of nodes) expect(n.pathKey, `${label}: ${n.id} pathKey`).toBe(uncachedPathKey(n))
    }

    // Warm the memo, then compare at every step.
    for (const n of nodes) void n.pathKey
    check('seed')

    const c = childOf(a, makeNode({ type: 'p' }, 'sc15-c'), 1)
    nodes.push(c)
    sup.registerNode(c)
    check('attach')

    const moved = sup.apply({ kind: 'move', node: b, to: { parent: root, priority: 1 } })
    expect(moved.status).toBe('applied')
    check('move')

    const content = sup.apply({
      kind: 'state-slice',
      node: a,
      mutation: [{ targetProp: 'content', mode: 'replace', value: 'sc15-content' }],
    })
    expect(content.status).toBe('applied')
    check('content')

    const compiled = root.compile(nodes)
    for (const s of compiled.actionable) {
      const n = nodes.find(x => x.id === s.nodeId)
      if (n) expect(s.pathKey, `SC-15 compile: ${s.nodeId}`).toBe(uncachedPathKey(n))
    }

    // A direct `markDestroyed` (bump site 7) leaves the parent edge intact, so
    // the pathKey walk — and the terminal `state` — must stay identical.
    b.markDestroyed()
    expect(b.state).toBe('destroyed')
    check('destroy')
    await sup.flush()
  })
})

// ============================================================================
// 12. SC-16 — the negative control (verification mode is armed)
// ============================================================================

describe('SC-16 — verification mode is armed: a raw structural write makes the next read throw', () => {
  it('SC-16 warm a cache entry, splice the child edge WITHOUT a bump, the next read throws', async () => {
    const cache = await loadCache()
    expect(cache, 'SC-16: src/core/state-cache.ts must exist (the diagnostic seam)').not.toBeNull()
    if (!cache) return
    const root = makeRoot({ type: 'div' }, 'sc16-root')
    const child = childOf(root, makeNode({ type: 'div' }, 'sc16-child'), 0)
    cache.resetStateCacheForTests()
    cache.setStateCacheVerification(true)

    expect(child.state, 'SC-16: warm a cache entry').toBe('in-tree')

    // OUT-OF-CONTRACT, test-only: the raw detachNodeSafe writes without the
    // epoch bump (the host-mutation hazard the verification mode exists for).
    const ca = child.childAnchor()!
    const link = ca.link as unknown as Link
    const li = link.anchors.indexOf(ca)
    expect(li).toBeGreaterThanOrEqual(0)
    link.anchors.splice(li, 1)
    const ni = child.anchors.indexOf(ca)
    expect(ni).toBeGreaterThanOrEqual(0)
    ;(child as unknown as { anchors: Anchor[] }).anchors.splice(ni, 1)

    // The cached value is still `in-tree`; the uncached walk is `unplaced`.
    // A verification mode that is not armed would return the stale hit here.
    expect(() => child.state, 'SC-16: verification must recompute on the hit and throw on the mismatch').toThrow()
  })
})

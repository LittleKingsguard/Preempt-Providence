// scripts/measure-state-reads.mjs — R2/D-33 Stage 0 read census (no src/** change).
//
// Counts, per compile arm, on a downstream-shaped graph (206 nodes, 41 dirty,
// depth 6-10):
//   state          — top-level `get state` calls (one per makeCs, plus pathKeyFrom's terminal)
//   stateFrom      — recursive parent-chain hops (the walk the D-33 memo would remove)
//   pathKey        — top-level `get pathKey` calls (one per makeCs)
//   pathKeyFrom    — recursive path-key hops
//   stateChildAnchor — anchor scans (one per state read + one per stateFrom hop)
//
// Arms: per-focus (the current engine/host compile) vs one union compile
// (Stage 0's probe shape). The D-33 memo and the R2 union are NOT in the tree;
// these are the current 0.7.0 counts and the Stage 0 union comparison.
//
// RUN: node scripts/measure-state-reads.mjs

import { translateLegacy, Supervisor, Node, focusedSliceFor } from '../dist/index.js'

const stateDesc = Object.getOwnPropertyDescriptor(Node.prototype, 'state')
const pathKeyDesc = Object.getOwnPropertyDescriptor(Node.prototype, 'pathKey')
const origStateFrom = Node.prototype.stateFrom
const origPathKeyFrom = Node.prototype.pathKeyFrom
const origStateChild = Node.prototype.stateChildAnchor

const counts = { state: 0, stateFrom: 0, pathKey: 0, pathKeyFrom: 0, stateChildAnchor: 0 }
const reset = () => { for (const k of Object.keys(counts)) counts[k] = 0 }
const snap = () => ({ ...counts })

Object.defineProperty(Node.prototype, 'state', {
  configurable: true,
  get() { counts.state += 1; return stateDesc.get.call(this) },
})
Object.defineProperty(Node.prototype, 'pathKey', {
  configurable: true,
  get() { counts.pathKey += 1; return pathKeyDesc.get.call(this) },
})
Node.prototype.stateFrom = function patchedStateFrom(...args) {
  counts.stateFrom += 1
  return origStateFrom.apply(this, args)
}
Node.prototype.pathKeyFrom = function patchedPathKeyFrom(...args) {
  counts.pathKeyFrom += 1
  return origPathKeyFrom.apply(this, args)
}
Node.prototype.stateChildAnchor = function patchedStateChildAnchor(...args) {
  counts.stateChildAnchor += 1
  return origStateChild.apply(this, args)
}

function buildUnionSlice(foci, allNodes) {
  const set = new Map()
  for (const node of foci) {
    for (let cur = node; cur; cur = cur.parent) set.set(cur.id, cur)
    const stack = [...node.children]
    while (stack.length > 0) {
      const d = stack.pop()
      set.set(d.id, d)
      stack.push(...d.children)
    }
  }
  let anyTarget = false
  for (const n of set.values()) {
    if (n.anchors.some((a) => a.role === 'target' && typeof a.target === 'string')) { anyTarget = true; break }
  }
  if (anyTarget) {
    const hub = foci[0]?.hubFor
    let hubAnswers = false
    if (hub) {
      const names = new Set()
      for (const n of set.values()) for (const a of n.anchors) if (a.role === 'target' && typeof a.target === 'string') names.add(a.target)
      for (const name of names) if (hub.linkFor(name, 'component').anchors.length > 0) hubAnswers = true
    }
    if (!hubAnswers) {
      for (const n of allNodes) {
        if (set.has(n.id)) continue
        if (n.anchors.some((a) => (a.role === 'source' || a.role === 'duplex') && typeof a.target === 'string')) set.set(n.id, n)
      }
    }
  }
  return [...set.values()]
}

function measure(label, doc, dirtyIds) {
  const t = translateLegacy(doc)
  const sup = new Supervisor(t.root, new Map(t.nodes.map((n) => [n.id, n])))
  const all = sup.allNodes()
  const byAuthored = (id) => t.nodes.find((n) => n.props?.id === id)
  const dirtyNodes = dirtyIds.map(byAuthored).filter(Boolean)

  reset()
  for (const n of dirtyNodes) n.compile(focusedSliceFor(n, () => all), { focusNodeId: n.id })
  const per = snap()

  const union = buildUnionSlice(dirtyNodes, all)
  reset()
  dirtyNodes[0].compile(union)
  const uni = snap()

  return { label, nodes: all.length, dirty: dirtyNodes.length, unionSize: union.length, per, uni }
}

// 206 nodes, 41 dirty, depth 6-10: a chain of 8 internal levels, 24 leaves each
// (1 + 8 + 192) + 5 extra leaves on the deepest level = 206. The 41 dirty leaves
// are spread across the levels, so their depths are 2-9 (the 6-10 band's leaves
// are the deeper ones).
const depthDoc = (() => {
  const root = { type: 'root', children: [] }
  let cur = root
  for (let d = 0; d < 8; d++) {
    const level = { type: 'section', props: { id: `lvl${d}` }, children: Array.from({ length: 24 }, (_, i) => ({ type: 'div', props: { id: `l${d}_${i}` }, content: 'v' })) }
    cur.children.push(level)
    cur = level
  }
  cur.children.push(...Array.from({ length: 5 }, (_, i) => ({ type: 'div', props: { id: `lx${i}` }, content: 'v' })))
  return { template: { root }, content: [] }
})()

const dirtyIds = []
for (let d = 0; d < 8; d++) for (let i = 0; i < 5; i++) dirtyIds.push(`l${d}_${i}`)
dirtyIds.push('lx0') // 41

const r = measure('depth-6-10 / 206 nodes / 41 dirty', depthDoc, dirtyIds)

console.log('# R2/D-33 read census — downstream-shaped graph (no src change)\n')
console.log(`Graph: ${r.nodes} nodes, ${r.dirty} dirty; union slice ${r.unionSize} nodes; depth 6-10 (leaves at levels 2-9).`)
console.log('\n| Counter | per-focus compile (current) | one union compile |')
console.log('|---|---|---|')
for (const k of ['state', 'stateFrom', 'pathKey', 'pathKeyFrom', 'stateChildAnchor']) {
  console.log(`| \`${k}\` | ${r.per[k]} | ${r.uni[k]} |`)
}
console.log(`\nPer-focus / union read ratio (state): ${(r.per.state / r.uni.state).toFixed(2)}×`)
console.log(`Per-focus / union hop ratio (stateFrom): ${(r.per.stateFrom / r.uni.stateFrom).toFixed(2)}×`)
console.log('\nNote: the D-33 memo is not implemented (gate only); these are the current 0.7.0')
console.log('uncached getter calls and recursive hops. The R2 union is not implemented (PARK +')
console.log('Stage 0 probe only); the union column is the same graph compiled once over the')
console.log('purpose-built union slice. A D-33 cache would keep the getter CALL count and remove')
console.log('the repeated stateFrom hops after the first read per node per epoch.')

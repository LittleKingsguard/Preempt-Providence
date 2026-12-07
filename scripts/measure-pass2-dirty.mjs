// scripts/measure-pass2-dirty.mjs — R2 Stage 0 (docs/specs/r2-dirty-coalescing-review.md §4).
//
// NO src/** CHANGE, NO RELEASE. This probe answers four questions:
//   1. dirty-ids-per-flush histogram (41-dirty family shape; the d10/d12 page
//      bootstrap is a single pass — the smoke profile records `passes=1`);
//   2. union-vs-per-focus deep diff on the S1 (valueRecord) counterexample and a
//      benign control;
//   3. cost: k per-focus compiles vs one union compile vs a purpose-built union
//      builder (and the focusedSliceFor cost separately);
//   4. the downstream split: the host's per-dirty compile loop vs the queued
//      engine flush (the "pays twice" measurement).
//
// RUN: node scripts/measure-pass2-dirty.mjs
// Imports this checkout's built dist/index.js; run `npm run build` first if src
// changed. Prints a markdown summary to stdout.

import { performance } from 'node:perf_hooks'
import {
  translateLegacy, Supervisor, Node, Link, focusedSliceFor,
} from '../dist/index.js'

const J = (v) => JSON.stringify(v, (_k, val) => (typeof val === 'function' ? '[fn]' : val))
const ms = (t) => `${t.toFixed(1)}ms`
const best = (n, fn) => { let b = Infinity; for (let i = 0; i < n; i++) { const t = performance.now(); fn(); b = Math.min(b, performance.now() - t) } return b }

// ---- supervisor with a recorded flush histogram ---------------------------
const origFlush = Supervisor.prototype.runPass2AndFlush
const flushHistogram = []
Supervisor.prototype.runPass2AndFlush = function patchedRunPass2AndFlush() {
  flushHistogram.push(this.pass2Dirty ? this.pass2Dirty.size : -1)
  return origFlush.call(this)
}

function supervisorFor(t) {
  const sup = new Supervisor(t.root, new Map(t.nodes.map((n) => [n.id, n])))
  return sup
}

function dirty(sup, nodes) {
  for (const n of nodes) {
    sup.apply({ kind: 'state-slice', node: n, mutation: [{ targetProp: 'content', mode: 'replace', value: `v-${n.id}` }] })
  }
  return sup
}

function group(cr) {
  const m = new Map()
  for (const s of cr.actionable) {
    const a = m.get(s.nodeId) ?? []
    a.push(s)
    m.set(s.nodeId, a)
  }
  return m
}

function fingerprint(states) {
  return states.map((s) => ({
    nodeId: s.nodeId, pathKey: s.pathKey, state: s.state, forkKey: s.forkKey,
    bindings: J(s.bindings), unresolved: J(s.unresolved), trace: J(s.trace),
  }))
}

function diffMaps(per, uni) {
  const ids = new Set([...per.keys(), ...uni.keys()])
  const out = []
  for (const id of ids) {
    const a = per.get(id) ? J(fingerprint(per.get(id))) : '<absent>'
    const b = uni.get(id) ? J(fingerprint(uni.get(id))) : '<absent>'
    if (a !== b) out.push({ id, perFocus: a, union: b })
  }
  return out
}

// Purpose-built union builder: union the ancestor paths + subtrees first, then
// ONE provider sweep if any focus would have swept. (No focusedSliceFor per
// focus; this is the shape the spec would need if R2-A were pursued.)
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

// ---- 1/4. 41-dirty family shape: histogram + cost + host/engine split ------
const familyDoc = {
  template: {
    root: {
      type: 'root',
      children: Array.from({ length: 5 }, (_, c) => ({
        type: 'section', props: { id: `c${c}` },
        children: Array.from({ length: 41 }, (_, i) => ({ type: 'div', props: { id: `c${c}n${i}` }, content: 'v' })),
      })),
    },
  },
  content: [],
}
const family = translateLegacy(familyDoc)
const familySup = supervisorFor(family)
const dirtyLeaves = family.nodes.filter((n) => /^c\dn/.test(n.props?.id ?? '')).slice(0, 41)
flushHistogram.length = 0
dirty(familySup, dirtyLeaves)
await familySup.flush()
const familyHistogram = [...flushHistogram]

// Rebuild a fresh graph for the isolated cost arms (the flush mutates state).
const family2 = translateLegacy(familyDoc)
const family2Sup = supervisorFor(family2)
const leaves2 = family2.nodes.filter((n) => /^c\dn/.test(n.props?.id ?? '')).slice(0, 41)
const all2 = family2Sup.allNodes()
const perSlices = leaves2.map((n) => focusedSliceFor(n, () => all2))
const unionViaFsf = [...new Map(perSlices.flat().map((n) => [n.id, n])).values()]
const unionBuilt = buildUnionSlice(leaves2, all2)

const perFocusMs = best(3, () => { for (const n of leaves2) n.compile(focusedSliceFor(n, () => all2), { focusNodeId: n.id }) })
const fsfMs = best(3, () => { for (const n of leaves2) focusedSliceFor(n, () => all2) })
const unionViaFsfMs = best(3, () => { leaves2[0].compile(unionViaFsf) })
const builderMs = best(3, () => { buildUnionSlice(leaves2, all2) })
const unionBuiltMs = best(3, () => { leaves2[0].compile(unionBuilt) })

// Host loop vs queued engine flush: the downstream's `runtime.ts:855-871`
// compiles the dirtied ids synchronously; the engine's scheduled flush then
// recompiles the same set. Time both on the same state.
const family3 = translateLegacy(familyDoc)
const family3Sup = supervisorFor(family3)
const leaves3 = family3.nodes.filter((n) => /^c\dn/.test(n.props?.id ?? '')).slice(0, 41)
dirty(family3Sup, leaves3)
const all3 = family3Sup.allNodes()
const hostMs = best(3, () => { for (const n of leaves3) n.compile(focusedSliceFor(n, () => all3), { focusNodeId: n.id }) })
const flushStart = performance.now()
await family3Sup.flush()
const engineFlushMs = performance.now() - flushStart
const doubled = hostMs + engineFlushMs

// ---- 2. S1 valueRecord counterexample + benign control --------------------
function s1Fixture() {
  const t = translateLegacy({
    template: {
      root: {
        type: 'root',
        children: [
          { type: 'section', props: { id: 'A' }, children: [{ type: 'div', props: { id: 'X' } }] },
          { type: 'section', props: { id: 'B' }, children: [{ type: 'div', props: { id: 'Y' } }] },
        ],
      },
    },
    content: [],
  })
  const byId = (id) => t.nodes.find((n) => n.props?.id === id)
  const X = byId('X')
  const Y = byId('Y')
  const hub = t.root.hubFor
  X.valueRecord = true
  X.addAnchor('source', 'a', {}, hub.linkFor('a', 'component'))
  Y.addAnchor('target', 'a', {}, hub.linkFor('a', 'component'))
  const sup = supervisorFor(t)
  return { t, sup, X, Y }
}

function compare(fixture, dirtyNodes) {
  const { t, sup, X } = fixture
  const all = sup.allNodes()
  const per = new Map()
  for (const f of dirtyNodes) {
    const cr = f.compile(focusedSliceFor(f, () => all), { focusNodeId: f.id })
    for (const [id, arr] of group(cr)) per.set(id, arr)
  }
  const union = buildUnionSlice(dirtyNodes, all)
  const warns = []
  const origWarn = console.warn
  console.warn = (...args) => warns.push(args.map(String).join(' '))
  let uni
  try { uni = group(X.compile(union)) } finally { console.warn = origWarn }
  return { per, uni, diff: diffMaps(per, uni), warns, unionSize: union.length }
}

const s1 = s1Fixture()
const s1Result = compare(s1, [s1.X, s1.Y])

// Benign control: a chain-only tree where every slice is the same chain.
const benign = translateLegacy({ template: { root: { type: 'root', children: [{ type: 'div', props: { id: 'b1' }, content: 'x' }, { type: 'div', props: { id: 'b2' }, content: 'y' }] } }, content: [] })
const benignSup = supervisorFor(benign)
const benignLeaves = benign.nodes.filter((n) => n !== benign.root)
const benignResult = compare({ t: benign, sup: benignSup, X: benign.root }, benignLeaves)

// ---- report ---------------------------------------------------------------
const out = []
out.push('# R2 Stage 0 — measurement report (no release)\n')
out.push(`Probe: \`scripts/measure-pass2-dirty.mjs\`; tree: \`provident-ssr\` 0.7.0 (\`dist\`). Date: 2026-12-06.\n`)
out.push('## 1. Dirty-ids-per-flush histogram\n')
out.push(`- 41-dirty family shape (5 containers × 41 leaves, 41 leaves marked): flushes = ${J(familyHistogram)}.`)
out.push('- d10/d12 page bootstrap: the smoke profile records `passes=1` (one bootstrap enumeration pass over 23 real nodes on the derived pages); there is no multi-dirty command loop on the page. The 41-dirty host shape is the target and is measured here.')
out.push('\n## 2. Union-vs-per-focus deep diff\n')
out.push(`- **S1 (valueRecord + target in a disjoint subtree):** ${s1Result.diff.length} node(s) differ; union slice = ${s1Result.unionSize} nodes; union warnings = ${J(s1Result.warns)}.`)
for (const d of s1Result.diff) out.push(`  - \`${d.id}\`: per-focus=${d.perFocus.slice(0, 220)} … union=${d.union.slice(0, 220)} …`)
out.push(`- **Benign control (chain-only siblings, no target/provider):** ${benignResult.diff.length} node(s) differ${benignResult.diff.length === 0 ? ' (expected: slices are equivalent)' : ''}.`)
out.push('\n## 3. Cost (41-dirty family shape; best of 3)\n')
out.push(`- k per-focus compiles: **${ms(perFocusMs)}** (builds ${leaves2.length} focused slices inside the timed arm).`)
out.push(`- \`focusedSliceFor\` × k alone: **${ms(fsfMs)}**.`)
out.push(`- one union compile, union = ⋃ \`focusedSliceFor\`: **${ms(unionViaFsfMs)}** (union size ${unionViaFsf.length}).`)
out.push(`- purpose-built union builder: **${ms(builderMs)}** (size ${unionBuilt.length}).`)
out.push(`- one union compile with the purpose-built slice: **${ms(unionBuiltMs)}**.`)
out.push('\n## 4. Downstream split (host loop vs queued engine flush; 41 dirty leaves)\n')
out.push(`- host's per-dirty compile loop: **${ms(hostMs)}**.`)
out.push(`- queued engine flush (same dirtied set): **${ms(engineFlushMs)}**.`)
out.push(`- both (the "pays twice" total): **${ms(doubled)}**.`)
out.push('\n## Reading\n')
out.push('- The histogram decides R2-A: a flush with 1 dirty cannot benefit from a per-flush union. The 41-dirty host shape is the only measured multi-dirty case here.')
out.push('- The S1 diff is a **semantic** difference, not a rounding: the union can drop a `valueRecord` the per-focus compile emitted. The benign control shows the diff is not universal.')
out.push('- The cost arms include the slice construction; the union is not automatically faster when the per-focus slices are small (the 41-leaf/5-container shape). The purpose-built builder is the only shape that can win on a deep tree, and it must be measured on that shape.')
out.push('- The host loop and the engine flush are both real; an engine-only R2 leaves the host half, a host-only R2 leaves the engine half.')
console.log(out.join('\n'))

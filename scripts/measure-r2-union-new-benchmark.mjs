// scripts/measure-r2-union-new-benchmark.mjs — R2 (dirty-set coalescing) vs the
// new incremental-apply benchmark shape.
//
// Builds the same tree as `measure-incremental-apply.mjs` (root rendered first,
// then one `layer-apply` per parent per level, one render per level through the
// engine's own microtask drain), and at each level measures, on the SETTLED
// graph, the two pass-2 cost arms over the SAME dirty set:
//
//   per-focus:  one `compile(focusedSlice(d))` per dirty node d
//   union:      one `compile(union of focusedSlice(d) for every d)`
//
// Both arms run after the real flush has settled, so neither pays the flush.
// This is a COST MODEL, not an equivalence claim: the union's semantic
// divergences (R2 gate record S1-S8) are unchanged and are not tested here.
//
// RUN: node scripts/measure-r2-union-new-benchmark.mjs [depth] [repeats]

import { Supervisor, translateLegacy, createClient } from '../dist/index.js'

const ms = (t) => `${t.toFixed(2)}ms`
const now = () => performance.now()

async function drainMicrotasks(sup) {
  for (let i = 0; i < 100; i++) {
    await Promise.resolve()
    if (!sup.hasPendingWork()) return
  }
}

function focusedSlice(node) {
  const out = []
  const seen = new Set()
  for (let cur = node; cur && !seen.has(cur.id); cur = cur.parent) {
    seen.add(cur.id)
    out.push(cur)
  }
  return out
}

function unionSlice(nodes) {
  const set = new Map()
  for (const n of nodes) for (const m of focusedSlice(n)) set.set(m.id, m)
  return [...set.values()]
}

const median = (xs) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)]

async function run(depth, repeats) {
  const t = translateLegacy({ template: { root: { type: 'root', props: { id: 'root' } } }, content: [] })
  const sup = new Supervisor(t.root, new Map(t.nodes.map((n) => [n.id, n])))
  const client = createClient(sup)

  // the existing render: bootstrap the root
  t.root.compile(sup.allNodes())

  let leaves = [t.root]
  const rows = []
  for (let level = 0; level < depth; level++) {
    const next = []
    for (const leaf of leaves) {
      const seed = leaf.props?.id ?? leaf.id
      const res = client.apply(leaf.id, {
        kind: 'layer-apply', target: leaf.id, layerId: `lvl-${level}-${leaf.id}`,
        nodes: [
          { type: 'div', props: { id: `n${level}a${seed}` } },
          { type: 'div', props: { id: `n${level}b${seed}` } },
        ],
      })
      if (res.status !== 'applied') throw new Error(`layer-apply ${leaf.id} -> ${res.status}`)
      for (const id of res.minted ?? []) next.push(sup.getNode(id))
    }
    await drainMicrotasks(sup) // the real per-focus flush (settled)

    // ── the two cost arms, on the settled graph, same dirty set ──────────────
    const dirty = leaves
    const union = unionSlice(dirty)
    const slices = dirty.map(focusedSlice)
    const sliceVisits = slices.reduce((s, sl) => s + sl.length, 0)

    const perFocus = []
    const unionTimes = []
    for (let r = 0; r < repeats; r++) {
      // alternate the arms so neither always runs on the cooler JIT
      if (r % 2 === 0) {
        let t0 = now()
        for (const sl of slices) sl[0].compile(sl)
        perFocus.push(now() - t0)
        t0 = now()
        t.root.compile(union)
        unionTimes.push(now() - t0)
      } else {
        let t0 = now()
        t.root.compile(union)
        unionTimes.push(now() - t0)
        t0 = now()
        for (const sl of slices) sl[0].compile(sl)
        perFocus.push(now() - t0)
      }
    }
    const perFocusM = median(perFocus)
    const unionM = median(unionTimes)
    rows.push({
      level, dirty: dirty.length, unionNodes: union.length, sliceVisits,
      perFocusMs: perFocusM, unionMs: unionM, ratio: perFocusM / unionM,
    })
    leaves = next
  }
  return rows
}

const depth = Number(process.argv[2] ?? 9)
const repeats = Number(process.argv[3] ?? 5)
const rows = await run(depth, repeats)

const out = []
out.push('# R2 union-vs-per-focus on the incremental-apply benchmark (cost model, no release)\n')
out.push('Probe: `scripts/measure-r2-union-new-benchmark.mjs`; tree: provident-ssr 0.7.2 (`dist`). Date: 2026-12-07.')
out.push('Both arms run on the SETTLED graph after the real per-focus flush; medians of ' + repeats + ' alternating rounds.\n')
out.push('| level | dirty nodes | union slice | Σ focused-slice visits | per-focus | union | per-focus / union |')
out.push('| ---: | ---: | ---: | ---: | ---: | ---: | ---: |')
for (const r of rows) {
  out.push(`| L${r.level} | ${r.dirty} | ${r.unionNodes} | ${r.sliceVisits} | ${ms(r.perFocusMs)} | ${ms(r.unionMs)} | **${r.ratio.toFixed(2)}×** |`)
}
console.log(out.join('\n'))

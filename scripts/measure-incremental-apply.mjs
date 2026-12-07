// scripts/measure-incremental-apply.mjs — the incremental ClientAPI stress battery.
//
// Unlike the fork-stress pages (ONE bootstrap enumeration), this battery BUILDS
// the graph over sequential renders: the root is translated and RENDERED FIRST
// (the "existing render"), then each level is built by repeated
// `ClientAPI.apply` calls on the already-rendered tree (one `layer-apply` per
// parent, minting its two children), followed by ONE render of that level.
// The render step is the same one the demo pages use — drain the engine's own
// microtask pass-2 cascade, then `takePass2States()` + emit + diff; NO
// `supervisor.flush()` is called anywhere (no timer yields, no forced settle).
//
// After the tree is built, the battery fires one content `state-slice` per leaf
// on the existing render — one dirty node per render, which is the shape the
// ancestor-recompile question is about.
//
// It measures, per leg: `compileLocal` calls, pass-1 RE-MERGES (a call that
// replaced `pass1`), the pass-2 work delta, and the wall time; and it checks
// the final emitted output against a bootstrap-built twin of the same tree.
//
// RUN: node scripts/measure-incremental-apply.mjs [maxDepth]
// No src/** change; imports this checkout's built dist/index.js.

import { Supervisor, translateLegacy, createClient, emitElements, diffMinimal, Node } from '../dist/index.js'

const origCompileLocal = Node.prototype.compileLocal
let compileLocalCalls = 0
let compileLocalRecomputes = 0
let remergedNodes = []
Node.prototype.compileLocal = function patchedCompileLocal(...args) {
  compileLocalCalls += 1
  const before = this.pass1
  const out = origCompileLocal.apply(this, args)
  // a recompute replaces the `pass1` object; a memo skip preserves it
  if (this.pass1 !== before) {
    compileLocalRecomputes += 1
    remergedNodes.push(this)
  }
  return out
}
const resetCounts = () => { compileLocalCalls = 0; compileLocalRecomputes = 0; remergedNodes = [] }
const snap = () => ({ calls: compileLocalCalls, recomputes: compileLocalRecomputes, nodes: remergedNodes.slice() })
// re-merges of nodes that ALREADY existed when the leg started (i.e. not the
// just-minted children, whose constructor compile is unavoidable)
const oldReMerges = (snapshot, oldIds) => snapshot.nodes.filter((n) => oldIds.has(n.id)).length

const ms = (t) => `${t.toFixed(1)}ms`

/** The demo pages' microtask drain (demo/fork-stress.js `flushMicrotasks`):
 *  the pass-2 cascade is microtask-bound, so `await Promise.resolve()`
 *  checkpoints drain it — no timer yields, no flush(). */
async function drainMicrotasks(sup) {
  for (let i = 0; i < 100; i++) {
    await Promise.resolve()
    if (!sup.hasPendingWork()) return
  }
}

function groupStates(actionable) {
  const m = new Map()
  for (const cs of actionable) {
    const arr = m.get(cs.nodeId)
    if (arr) arr.push(cs)
    else m.set(cs.nodeId, [cs])
  }
  return m
}

/** The page render step: bootstrap compiles once; every later render takes the
 *  pass-2 states the engine flushed on its own, then emits/diffs the whole
 *  accumulated tree onto the existing one. */
function renderStep(sup, root, state) {
  if (!state.bootstrapped) {
    const cr = root.compile(sup.allNodes())
    state.prevStates = groupStates(cr.actionable)
    state.bootstrapped = true
  } else {
    for (const [id, arr] of sup.takePass2States()) state.prevStates.set(id, arr)
  }
  state.byId = new Map(sup.allNodes().map((n) => [n.id, n]))
  const actionable = []
  for (const [, arr] of state.prevStates) actionable.push(...arr)
  const els = emitElements(actionable, state.byId)
  const ops = diffMinimal(state.prevMap, els)
  state.prevMap = new Map(els.map((e) => [e.wire, e]))
  state.els = els
  return ops
}

function newRender() {
  return { bootstrapped: false, prevStates: new Map(), prevMap: null, els: [] }
}

function makeLeafDoc(id) {
  return { type: 'div', props: { id } }
}

async function buildIncremental(depth) {
  const t = translateLegacy({ template: { root: { type: 'root', props: { id: 'root' } } }, content: [] })
  const sup = new Supervisor(t.root, new Map(t.nodes.map((n) => [n.id, n])))
  const client = createClient(sup)
  const state = newRender()
  state.byId = new Map(sup.allNodes().map((n) => [n.id, n]))

  // 1) the EXISTING RENDER — the root alone, rendered before any apply
  resetCounts()
  const tBoot = performance.now()
  renderStep(sup, t.root, state)
  const boot = { ms: performance.now() - tBoot, ...snap() }

  let leaves = [t.root]
  const levels = []
  for (let level = 0; level < depth; level++) {
    resetCounts()
    const oldIds = new Set(sup.allNodes().map((n) => n.id))
    const p2Before = sup.pass2WorkMs()
    const t0 = performance.now()
    let applied = 0
    const next = []
    for (const leaf of leaves) {
      const seed = leaf.props?.id ?? leaf.id
      const res = client.apply(leaf.id, {
        kind: 'layer-apply', target: leaf.id, layerId: `lvl-${level}-${leaf.id}`,
        nodes: [makeLeafDoc(`n${level}a${seed}`), makeLeafDoc(`n${level}b${seed}`)],
      })
      if (res.status !== 'applied') throw new Error(`layer-apply ${leaf.id} -> ${res.status}`)
      applied += 1
      for (const id of res.minted ?? []) next.push(sup.getNode(id))
    }
    // 2) ONE render of the level, on the existing render (no flush)
    await drainMicrotasks(sup)
    renderStep(sup, t.root, state)
    leaves = next
    const snapL = snap()
    levels.push({
      level, applies: applied, dirty: applied, states: state.prevStates.size,
      oldRe: oldReMerges(snapL, oldIds),
      ms: performance.now() - t0, pass2Ms: sup.pass2WorkMs() - p2Before, ...snapL,
    })
  }

  // 3) one content write per leaf ON the existing render (one dirty node each)
  const contentMs = []
  for (const leaf of leaves) {
    resetCounts()
    const oldIds = new Set(sup.allNodes().map((n) => n.id))
    const p2Before = sup.pass2WorkMs()
    const t0 = performance.now()
    const res = client.apply(leaf.id, [{ targetProp: 'content', mode: 'replace', value: `v-${leaf.props?.id ?? leaf.id}` }])
    if (res.status !== 'applied') throw new Error(`content ${leaf.id} -> ${res.status}`)
    await drainMicrotasks(sup)
    renderStep(sup, t.root, state)
    const snapC = snap()
    contentMs.push({ ms: performance.now() - t0, pass2Ms: sup.pass2WorkMs() - p2Before, oldRe: oldReMerges(snapC, oldIds), ...snapC })
  }
  return { sup, nodes: sup.allNodes(), els: state.els, levels, contentMs, boot }
}

function bootstrapTwin(depth) {
  const build = (level, id) => {
    if (level === depth) return { type: 'div', props: { id }, content: `v-${id}` }
    return {
      type: level === 0 ? 'root' : 'div', props: { id },
      children: [build(level + 1, `n${level}a${id}`), build(level + 1, `n${level}b${id}`)],
    }
  }
  const t = translateLegacy({ template: { root: build(0, 'root') }, content: [] })
  const sup = new Supervisor(t.root, new Map(t.nodes.map((n) => [n.id, n])))
  const nodes = sup.allNodes()
  const cr = t.root.compile(nodes)
  const byNode = new Map(nodes.map((n) => [n.id, n]))
  return { nodes, els: emitElements(cr.actionable, byNode) }
}

const sig = (els) => els.map((e) => `${e.props?.['prop:id']}|${e.type}|${String(e.props?.['text'] ?? '')}`).sort()
const same = (a, b) => a.length === b.length && a.every((v, i) => v === b[i])

const maxDepth = Number(process.argv[2] ?? 8)
const out = []
out.push('# Incremental ClientAPI stress battery — graph built on an existing render (measurement only)\n')
out.push('Probe: `scripts/measure-incremental-apply.mjs`; tree: provident-ssr 0.7.1 (`dist`). Date: 2026-12-07.\n')
out.push('Each level: N `ClientAPI.apply` calls on the already-rendered tree, then ONE render (microtask drain + `takePass2States`, no `flush()`).\n')
out.push('| depth | nodes | boot render | level applies | existing-node re-merges / dirty node (build) | build time | content applies | existing-node re-merges/apply (content) | content time | final parity |')
out.push('|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|')
for (let depth = 2; depth <= maxDepth; depth++) {
  const inc = await buildIncremental(depth)
  const twin = bootstrapTwin(depth)
  const parity = same(sig(inc.els), sig(twin.els)) ? 'OK' : 'MISMATCH'
  const levelApplies = inc.levels.reduce((s, l) => s + l.applies, 0)
  const levelDirty = inc.levels.reduce((s, l) => s + l.dirty, 0)
  const levelOldRe = inc.levels.reduce((s, l) => s + l.oldRe, 0)
  const levelMs = inc.levels.reduce((s, l) => s + l.ms, 0)
  const contentApplies = inc.contentMs.length
  const contentOldRe = inc.contentMs.reduce((s, c) => s + c.oldRe, 0) / contentApplies
  const contentMs = inc.contentMs.reduce((s, c) => s + c.ms, 0)
  out.push(`| ${depth} | ${inc.nodes.length} | ${ms(inc.boot.ms)} | ${levelApplies} | ${(levelOldRe / levelDirty).toFixed(2)} | ${ms(levelMs)} | ${contentApplies} | ${contentOldRe.toFixed(2)} | ${ms(contentMs)} | ${parity} |`)
  if (parity !== 'OK') {
    console.log('MISMATCH detail:', { inc: sig(inc.els).slice(0, 5), twin: sig(twin.els).slice(0, 5) })
  }
  if (depth === maxDepth) {
    out.push('')
    out.push(`Per-level detail (depth ${depth}): level · applies(dirty) · states · pass-2 ms · existing-node re-merges (per dirty) · level ms`)
    for (const l of inc.levels) {
      out.push(`- L${l.level}: ${l.applies} dirty · ${l.states} states · pass-2 ${ms(l.pass2Ms)} · existing-node re-merges ${l.oldRe} (${(l.oldRe / l.dirty).toFixed(2)}/dirty) · ${ms(l.ms)}`)
    }
  }
}
console.log(out.join('\n'))

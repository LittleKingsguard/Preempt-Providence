// scripts/measure-incremental-apply.mjs — the incremental ClientAPI stress battery.
//
// Unlike the fork-stress pages (one bootstrap enumeration), this battery BUILDS
// the graph over sequential renders: one `ClientAPI.apply` per parent per level
// (a `layer-apply` mint), then one `ClientAPI.apply` per leaf (a content
// `state-slice`), each followed by `await supervisor.flush()`.
//
// It measures, per apply: `Node.prototype.compileLocal` calls (the pass-1
// recompute), `Node.prototype.compile` calls, and the wall time; and it checks
// the final emitted output against a bootstrap-built twin of the same tree.
//
// RUN: node scripts/measure-incremental-apply.mjs [maxDepth]
// No src/** change; imports this checkout's built dist/index.js.

import { Supervisor, translateLegacy, createClient, emitElements, Node } from '../dist/index.js'

const origCompileLocal = Node.prototype.compileLocal
const origCompile = Node.prototype.compile
let compileLocalCalls = 0
let compileLocalRecomputes = 0
let compileCalls = 0
Node.prototype.compileLocal = function patchedCompileLocal(...args) {
  compileLocalCalls += 1
  const before = this.pass1
  const out = origCompileLocal.apply(this, args)
  // a recompute replaces the `pass1` object; a memo skip preserves it
  if (this.pass1 !== before) compileLocalRecomputes += 1
  return out
}
Node.prototype.compile = function patchedCompile(...args) {
  compileCalls += 1
  return origCompile.apply(this, args)
}
const resetCounts = () => { compileLocalCalls = 0; compileLocalRecomputes = 0; compileCalls = 0 }
const snap = () => ({ compileLocal: compileLocalCalls, recomputes: compileLocalRecomputes, compile: compileCalls })

const ms = (t) => `${t.toFixed(1)}ms`

function makeLeafDoc(id) {
  return { type: 'div', props: { id } }
}

async function buildIncremental(depth) {
  const t = translateLegacy({ template: { root: { type: 'root', props: { id: 'root' } } }, content: [] })
  const sup = new Supervisor(t.root, new Map(t.nodes.map((n) => [n.id, n])))
  const client = createClient(sup)
  let leaves = [t.root]
  const levels = []
  for (let level = 0; level < depth; level++) {
    const next = []
    resetCounts()
    const t0 = performance.now()
    for (const leaf of leaves) {
      const res = client.apply(leaf.id, {
        kind: 'layer-apply', target: leaf.id, layerId: `lvl-${level}-${leaf.id}`,
        nodes: [makeLeafDoc(`n${level}a${leaf.props?.id ?? leaf.id}`), makeLeafDoc(`n${level}b${leaf.props?.id ?? leaf.id}`)],
      })
      if (res.status !== 'applied') throw new Error(`layer-apply ${leaf.id} -> ${res.status}`)
      for (const id of res.minted ?? []) next.push(sup.getNode(id))
      await sup.flush()
    }
    levels.push({ level, applies: leaves.length, ms: performance.now() - t0, ...snap() })
    leaves = next
  }
  const contentMs = []
  for (const leaf of leaves) {
    resetCounts()
    const t0 = performance.now()
    const res = client.apply(leaf.id, [{ targetProp: 'content', mode: 'replace', value: `v-${leaf.props?.id ?? leaf.id}` }])
    if (res.status !== 'applied') throw new Error(`content ${leaf.id} -> ${res.status}`)
    await sup.flush()
    contentMs.push({ ms: performance.now() - t0, ...snap() })
  }
  const nodes = sup.allNodes()
  const cr = t.root.compile(nodes)
  const byNode = new Map(nodes.map((n) => [n.id, n]))
  const els = emitElements(cr.actionable, byNode)
  return { sup, nodes, els, levels, contentMs }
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

const sig = (els) => els.map((e) => `${e.props?.['id']}|${e.type}|${String(e.props?.['text'] ?? '')}`).sort()
const same = (a, b) => a.length === b.length && a.every((v, i) => v === b[i])

const maxDepth = Number(process.argv[2] ?? 8)
const out = []
out.push('# Incremental ClientAPI stress battery (no release; measurement)\n')
out.push(`Probe: \`scripts/measure-incremental-apply.mjs\`; tree: provident-ssr 0.7.1 (\`dist\`). Date: 2026-12-07.\n`)
out.push('| depth | nodes | layer applies | layer time | content applies | content time | compileLocal calls/apply | pass-1 re-merges/apply | compile/apply | final parity |')
out.push('|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|')
for (let depth = 2; depth <= maxDepth; depth++) {
  const inc = await buildIncremental(depth)
  const twin = bootstrapTwin(depth)
  const parity = same(sig(inc.els), sig(twin.els)) ? 'OK' : 'MISMATCH'
  const layerApplies = inc.levels.reduce((s, l) => s + l.applies, 0)
  const layerMs = inc.levels.reduce((s, l) => s + l.ms, 0)
  const contentApplies = inc.contentMs.length
  const contentMs = inc.contentMs.reduce((s, c) => s + c.ms, 0)
  const avgLocal = inc.contentMs.reduce((s, c) => s + c.compileLocal, 0) / contentApplies
  const avgRecomp = inc.contentMs.reduce((s, c) => s + c.recomputes, 0) / contentApplies
  const maxRecomp = Math.max(...inc.contentMs.map((c) => c.recomputes))
  const avgCompile = inc.contentMs.reduce((s, c) => s + c.compile, 0) / contentApplies
  out.push(`| ${depth} | ${inc.nodes.length} | ${layerApplies} | ${ms(layerMs)} | ${contentApplies} | ${ms(contentMs)} | avg ${avgLocal.toFixed(2)} | avg ${avgRecomp.toFixed(2)} / max ${maxRecomp} | ${avgCompile.toFixed(2)} | ${parity} |`)
  if (parity !== 'OK') {
    console.log('MISMATCH detail:', { inc: sig(inc.els).slice(0, 5), twin: sig(twin.els).slice(0, 5) })
  }
}
console.log(out.join('\n'))

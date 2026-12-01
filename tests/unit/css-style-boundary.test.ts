/**
 * `AN-51` — RED SET for the `css.style` OBJECT write at the managed / state
 * boundary (TDD RED half, AGENTS.md item 8; written BEFORE any engine change).
 *
 * Contract: `docs/specs/an51-css-style-object-review.md` §5 (the recommended
 * shape `(d)` — normalise at the css STATE boundary, `Node.compileLocal`'s css
 * merge) and §7 (the case list R1–R14 encoded below, plus the landing-review
 * additions R15–R17: the three remaining emit-time payload fallbacks, the
 * nested seam arm, the warn dedup, and the deleted legacy `cssValue`). Defect row:
 * `docs/defects.md` `CSS-STYLE-OBJECT-STATE-BOUNDARY`. Owner gate answers:
 * `docs/pending.md` §"✎ PENDING OWNER GATE (2026-12-01)" — which are the
 * recommendations this file encodes:
 *
 *  - `node.css.style` is ALWAYS CSS text (or absent); an authored/management
 *    OBJECT is normalised at the state boundary (gate §5.1/§5.2);
 *  - `{}` counts as authored style, therefore serialises to `''` and becomes
 *    EMPTY-OWNER-hide-eligible, harmonising with authored `{}` (§5.5 / R10);
 *  - `--x` custom properties ARE in the declared domain and must be preserved
 *    by `parseStyle` (§5.7 / R12);
 *  - unrepresentable values (`null`, arrays, functions, `Object.create(null)`
 *    and a throwing `toString`) warn naming the node
 *    (`css-style-value-invalid`) and land `''` — NEVER a throw (§5.3 / R13);
 *  - the slice layer may keep the raw object while `node.css` holds text
 *    (declared; state truth = text — no case here reads the layer);
 *  - target version `0.6.2`.
 *
 * MEASURED RED BASELINE (0.6.1, this file unmodified engine): the managed
 * object write answers `applied` and lands the RAW OBJECT on `node.css`, the
 * compiled state, `minimalFromState`, the DOM adapter (`style.cssText` gets
 * the JSON text, which the CSSOM discards whole), and SSR
 * (`style="{&quot;display&quot;:…}"`); `serializeNode` DROPS a non-string
 * style; `clone`/`layer-apply`/the seam payload all re-land the object;
 * `parseStyle` turns `--x` into `X`.
 *
 * Every case is a real assertion of a gate sentence — no smoke checks. R11 and
 * R14 are the GREEN controls that must stay green across the fix.
 */
import { describe, it, expect, vi, afterEach } from 'vitest'
import { Node } from '../../src/core/node.js'
import { Supervisor } from '../../src/core/supervisor.js'
import { EventBridge } from '../../src/core/events.js'
import { createLinkHub, translateLegacy } from '../../src/core/translate.js'
import { emitElements, minimalFromState, applyOps } from '../../src/core/render-helpers.js'
import { diffMinimal } from '../../src/core/render.js'
import type { MinimalElement } from '../../src/core/render.js'
import { DomAdapter, SSRFragmentAdapter } from '../../src/core/adapters.js'
import { serializeNode, serializeSlice, loadState } from '../../src/core/serialize.js'
import { getNodeView } from '../../src/core/legacy-handlers.js'
import { createIsolatedScope, defPrototypesFor, defRootPrototypeFor, registerDefPrototypes } from '../../src/core/registry.js'
import type { GraphScope } from '../../src/core/registry.js'
import { dispatchEvent } from '../../src/core/handlers.js'
import { makeRoot } from '../helpers/fixtures.js'

const OBJECT_STYLE = { display: 'none', height: '40px' }
/** The exact text `serializeStyle` produces for OBJECT_STYLE (gate §3). */
const OBJECT_TEXT = 'display: none; height: 40px;'

afterEach(() => {
  vi.restoreAllMocks()
})

function flushSweep(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0))
}

function makeSupervisor(opts: Record<string, unknown> = {}): Supervisor {
  return new Supervisor({ hub: createLinkHub(), events: new EventBridge(), ...opts } as never)
}

/** The ONE managed write every state-boundary case starts from (R1). */
function writeStyle(sup: Supervisor, node: Node, value: unknown): { status: string } {
  const res = sup.apply({
    kind: 'state-slice',
    node,
    mutation: [{ targetProp: 'css.style', mode: 'replace', value }],
  } as never)
  return res as unknown as { status: string }
}

/** Compiled `css.style` for `node` (the published datum — gate §5.1). */
function compiledStyle(root: Node, sup: Supervisor, node: Node): unknown {
  const cr = root.compile(sup.allNodes())
  const cs = cr.actionable.find((s) => s.nodeId === node.id)
  if (!cs) throw new Error(`no compiled state for ${node.id}`)
  return cs.css.style
}

/** Emit + diff + apply through the SSR adapter (the package's `ssrHtml`). */
function ssrOf(root: Node, sup: Supervisor): string {
  const cr = root.compile(sup.allNodes())
  const byNode = new Map(sup.allNodes().map((n) => [n.id, n])) as never
  const els = emitElements(cr.actionable, byNode)
  const adapter = new SSRFragmentAdapter()
  applyOps(adapter as never, diffMinimal(null, els))
  return adapter.toString()
}

function elsOf(root: Node, sup: Supervisor, graphScope?: GraphScope): MinimalElement[] {
  const cr = root.compile(sup.allNodes())
  const byNode = new Map(sup.allNodes().map((n) => [n.id, n])) as never
  return emitElements(cr.actionable, byNode, graphScope ? ({ graphScope } as never) : undefined)
}

/** The emitted element for a single-node tree. */
function onlyEl(root: Node, sup: Supervisor): MinimalElement {
  const els = elsOf(root, sup)
  expect(els).toHaveLength(1)
  return els[0]!
}

// ---------------------------------------------------------------------------
// DOM shim — the same `El` shape `tests/unit/adapters.test.ts` uses. The
// adapter's `css:style` arm assigns `elem.style.cssText`; this shim RECORDS
// that string, which is the honest assertion surface: what the adapter HANDS
// the element (the CSSOM discarding JSON is a browser fact, not a package one
// — gate §2/§3, `D-203`).
// ---------------------------------------------------------------------------
class El {
  tagName: string
  children: El[] = []
  attrs: Record<string, string> = {}
  dataset: Record<string, string> = {}
  style: Record<string, string> = {}
  className = ''
  id = ''
  textContent = ''
  private _value = ''
  get value(): string {
    return this._value
  }
  set value(v: string) {
    this._value = v
  }
  constructor(tag: string) {
    this.tagName = tag.toUpperCase()
  }
  appendChild(c: El): El {
    this.children.push(c)
    return c
  }
  setAttribute(k: string, v: unknown): void {
    this.attrs[k] = String(v)
  }
  getAttribute(k: string): string | null {
    return this.attrs[k] ?? null
  }
  removeAttribute(k: string): void {
    delete this.attrs[k]
  }
  addEventListener(): void {}
  removeEventListener(): void {}
  remove(): void {}
  querySelector(_sel?: string): El | null {
    return null
  }
}

class Mount extends El {
  querySelectorAll: El[] = []
  querySelector(sel: string): El | null {
    const m = /^\[id="([^"]+)"\]$/.exec(sel)
    if (m) return this.querySelectorAll.find((e) => e.id === m[1]) ?? null
    return null
  }
}

class Head {
  children: El[] = []
  appendChild(c: El): El {
    this.children.push(c)
    return c
  }
}

let savedDocument: PropertyDescriptor | undefined

function installDom(): void {
  const doc = {
    createElement: (tag: string) => new El(tag),
    getElementById: () => new El('div'),
    head: new Head(),
  }
  savedDocument = Object.getOwnPropertyDescriptor(globalThis, 'document')
  Object.defineProperty(globalThis, 'document', { value: doc, configurable: true, writable: true })
}

function uninstallDom(): void {
  if (savedDocument) Object.defineProperty(globalThis, 'document', savedDocument)
  else delete (globalThis as Record<string, unknown>).document
}

describe('AN-51 §7 — R1..R10 the state boundary (managed route ≡ document route)', () => {
  it('R1 managed OBJECT write lands CSS TEXT on the node AND on the compiled state (§5.1/§5.2)', () => {
    const sup = makeSupervisor()
    const root = makeRoot({ type: 'app' })
    sup.registerNode(root)

    const res = writeStyle(sup, root, { ...OBJECT_STYLE })
    expect(res.status).toBe('applied')
    // the invariant: never the raw object (gate §5.1)
    expect(typeof root.css.style).toBe('string')
    expect(root.css.style).toBe(OBJECT_TEXT)
    // and the published datum (gate §5.2 — compileLocal is the sole writer)
    expect(compiledStyle(root, sup, root)).toBe(OBJECT_TEXT)
  })

  it('R2 DOM arm — the text handed to the element is R1s text: not empty, not JSON (§5.8/§7 R2)', () => {
    installDom()
    try {
      const sup = makeSupervisor()
      const root = makeRoot({ type: 'app' })
      sup.registerNode(root)
      writeStyle(sup, root, { ...OBJECT_STYLE })

      const mount = new Mount('div')
      mount.id = 'mount'
      const adapter = new DomAdapter(mount as unknown as HTMLElement)
      const els = elsOf(root, sup)
      applyOps(adapter as never, diffMinimal(null, els))

      const wire = els[0]!.wire
      const el = adapter.wires.get(wire)! as unknown as { style: { cssText?: string } }
      const cssText = el.style.cssText
      expect(cssText).toBe(OBJECT_TEXT)
      expect(cssText).not.toBe('')
      // the measured defect: the DOM arm used to receive the JSON text
      expect(cssText).not.toContain('{')
    } finally {
      uninstallDom()
    }
  })

  it('R3 SSR arm — the style attribute carries the declarations and no escaped JSON (§3/§7 R3)', () => {
    const sup = makeSupervisor()
    const root = makeRoot({ type: 'app' })
    sup.registerNode(root)
    writeStyle(sup, root, { ...OBJECT_STYLE })

    const html = ssrOf(root, sup)
    expect(html).toContain(`style="${OBJECT_TEXT}"`)
    expect(html).not.toContain('&quot;{')
  })

  it('R4 an authored OBJECT and the managed OBJECT write produce the SAME compiled text and the SAME attribute (§7 R4)', () => {
    // document route (translate is the one normaliser that works today)
    const authored = translateLegacy({
      template: { root: { type: 'div', css: { style: { ...OBJECT_STYLE } } } },
    } as never)
    const aSup = makeSupervisor()
    for (const n of authored.nodes) aSup.registerNode(n)
    const aRoot = authored.root

    // managed route
    const sup = makeSupervisor()
    const root = makeRoot({ type: 'div' })
    sup.registerNode(root)
    writeStyle(sup, root, { ...OBJECT_STYLE })

    expect(aRoot.css.style).toBe(OBJECT_TEXT)
    expect(root.css.style).toBe(aRoot.css.style)
    expect(compiledStyle(root, sup, root)).toBe(compiledStyle(aRoot, aSup, aRoot))

    const aEl = onlyEl(aRoot, aSup)
    const mEl = onlyEl(root, sup)
    expect(mEl.props['css:style']).toBe(aEl.props['css:style'])
    expect(mEl.props['css:style']).toBe(OBJECT_TEXT)
  })

  it('R5 a STRING write is byte-identical on both routes (the downstreams lawful spelling, §7 R5)', () => {
    const authored = translateLegacy({
      template: { root: { type: 'div', css: { style: OBJECT_TEXT } } },
    } as never)
    const aSup = makeSupervisor()
    for (const n of authored.nodes) aSup.registerNode(n)

    const sup = makeSupervisor()
    const root = makeRoot({ type: 'div' })
    sup.registerNode(root)
    writeStyle(sup, root, OBJECT_TEXT)

    expect(authored.root.css.style).toBe(OBJECT_TEXT)
    expect(root.css.style).toBe(authored.root.css.style)
    const aEl = onlyEl(authored.root, aSup)
    const mEl = onlyEl(root, sup)
    expect(mEl.props['css:style']).toBe(aEl.props['css:style'])
    expect(mEl.props['css:style']).toBe(OBJECT_TEXT)
  })

  it('R6 persistence — serializeNode carries the declaration and loadState → new Node round-trips it (§5.6/§7 R6)', () => {
    const sup = makeSupervisor()
    const root = makeRoot({ type: 'app' })
    sup.registerNode(root)
    writeStyle(sup, root, { ...OBJECT_STYLE })

    // the DOCUMENT shape (serialize.ts cssState only ships a string today, so
    // a non-string style is dropped silently — the persistence half of the
    // defect)
    const nodeState = serializeNode(root) as unknown as { css?: { style?: string } }
    expect(nodeState.css?.style).toBe(OBJECT_TEXT)

    const doc = serializeSlice(root, [root])
    const contentEntry = doc.content[0] as unknown as { id: string; css?: { style?: string } }
    expect(contentEntry.id).toBe(root.id)
    expect(contentEntry.css?.style).toBe(OBJECT_TEXT)

    const seeds = loadState(doc) as never[]
    const seed = seeds.find((s) => (s as unknown as { id: string }).id === root.id)!
    const restored = new Node(seed)
    expect(restored.css.style).toBe(OBJECT_TEXT)
  })

  it('R7 clone() of an object-written node — text on the copy AND the identical emit (the addLayer-only miss, §5.2)', () => {
    const sup = makeSupervisor()
    const root = makeRoot({ type: 'app' })
    sup.registerNode(root)
    writeStyle(sup, root, { ...OBJECT_STYLE })

    const copy = root.clone()
    expect(copy.css.style).toBe(OBJECT_TEXT)
    const cs = copy.compile([copy]).actionable.find((s) => s.nodeId === copy.id)!
    expect(minimalFromState(cs).props['css:style']).toBe(OBJECT_TEXT)
    // the copy emits exactly what the source element emits
    expect(minimalFromState(cs).props['css:style']).toBe(onlyEl(root, sup).props['css:style'])
  })

  it('R8 a layer-apply MINTED node with an object style lands text (§5.2 — ops.ts mints through new Node)', () => {
    const sup = makeSupervisor()
    const root = makeRoot({ type: 'app' })
    sup.registerNode(root)

    const res = sup.apply({
      kind: 'layer-apply',
      target: root,
      layerId: 'an51-layer',
      sourceName: 'an51',
      decls: [],
      nodes: [{ type: 'span', css: { style: { color: 'red' } } }],
    } as never) as unknown as { status: string; minted: string[] }

    expect(res.status).toBe('applied')
    expect(res.minted).toHaveLength(1)
    const minted = sup.getNode(res.minted[0]!)!
    expect(minted.css.style).toBe('color: red;')
  })

  it('R9 the emit-time TOP-LEVEL SED-1 payload fallback normalises the object style (§5.5 — render-helpers :1359 branch, :1374 def.css arm)', () => {
    // This case drives the TOP-LEVEL emitOne SED-1 collapse (`render-helpers.ts`
    // :1359 branch, the `def.css` payload write at :1374) via a real tree node
    // whose wire is the consumer's node id. It does NOT reach the NESTED
    // `emitDefChildTree` payload arm (:1121) — that arm is pinned by R15d.
    // The collapse reads `defRootProto?.css ?? def.css`. The DEF-ROOT prototype
    // path is already text (translate serialises authored css); the PAYLOAD
    // FALLBACK arm is reached whenever the emitting scope holds no def-root
    // registration for the seam link — the multi-graph case (the registry is
    // per-GraphScope: `registry.ts` `defRootPrototypes`). Same translated tree,
    // emitted in an isolated scope: bindings still resolve from the shared
    // Link, the collapse still happens, and the arm under test is the payload
    // one.
    const t = translateLegacy({
      template: {
        root: {
          type: 'div',
          children: [{ type: 'section', props: { id: 'an51-seam-consumer' }, component: [{ reference: 'an51card', target: 'type' }] }],
          component: [{ reference: 'an51card', value: { type: 'div', css: { style: { color: 'red' } }, content: 'Card body' } }],
        },
      },
    } as never)
    const sup = makeSupervisor()
    for (const n of t.nodes) sup.registerNode(n)
    const consumer = t.nodes.find((n) => (n.base.props as { id?: string } | undefined)?.id === 'an51-seam-consumer')!
    const seamAnchor = consumer.anchors.find((a) => (a.options as { seam?: unknown }).seam === 'type')!
    const foreignScope = createIsolatedScope()
    // the FIXTURE RULE for this case: the payload fallback is the arm in play
    expect(defRootPrototypeFor(seamAnchor.link, foreignScope)).toBeUndefined()

    const cr = t.root.compile(t.nodes)
    const byNode = new Map(t.nodes.map((n) => [n.id, n])) as never
    const els = emitElements(cr.actionable, byNode, { graphScope: foreignScope } as never)
    const consumerEl = els.find((e) => e.wire === consumer.id)!
    // the seam collapse itself is the control (SED-1: the element IS the def's)
    expect(consumerEl.type).toBe('div')
    expect(consumerEl.props['css:style']).toBe('color: red;')
  })

  it('R10 EMPTY-OWNER — an EMPTY OBJECT serialises to empty text so the container IS hidden (§5.5/§7 R10)', () => {
    function renderEnvelope(env: Record<string, unknown>): { els: MinimalElement[]; container: Node; root: Node; sup: Supervisor } {
      const t = translateLegacy(env as never)
      const sup = makeSupervisor()
      for (const n of t.nodes) sup.registerNode(n)
      const container = t.root.children[0]!
      const cr = t.root.compile(t.nodes)
      const byNode = new Map(sup.allNodes().map((n) => [n.id, n])) as never
      const els = emitElements(cr.actionable, byNode)
      return { els, container, root: t.root, sup }
    }
    const envelope = () => ({
      template: {
        root: {
          type: 'app',
          children: [{ type: 'div', placement: [{ placementName: 'zone' }] }],
        },
      },
    })

    // the AUTHORED `{}` contrast — already hidden today (the harmonisation
    // target the gate §6 risk table names)
    const authoredEnv = {
      template: {
        root: {
          type: 'app',
          children: [{ type: 'div', css: { style: {} }, placement: [{ placementName: 'zone' }] }],
        },
      },
    }
    const a = renderEnvelope(authoredEnv)
    const aRootEl = a.els.find((e) => e.type === 'app')!
    const aCont = a.els.find((e) => e.wire === aRootEl.childOrder[0])!
    expect(a.container.css.style).toBe('')
    expect(String(aCont.props['css:style'])).toContain('display: none')

    // the MANAGED `{}` write must land the SAME state and the SAME hide
    const m = renderEnvelope(envelope())
    const res = writeStyle(m.sup, m.container, {})
    expect(res.status).toBe('applied')
    expect(m.container.css.style).toBe('')
    const cr = m.root.compile(m.sup.allNodes())
    const byNode = new Map(m.sup.allNodes().map((n) => [n.id, n])) as never
    const els = emitElements(cr.actionable, byNode)
    const rootEl = els.find((e) => e.type === 'app')!
    const cont = els.find((e) => e.wire === rootEl.childOrder[0])!
    expect(String(cont.props['css:style'])).toContain('display: none')
  })
})

describe('AN-51 §7 — R11..R13 the other writers (controls + the read side + the invalid domain)', () => {
  it('R11 CONTROL — receiveNextState object writes still normalise (the pinned green route, §7 R11)', () => {
    const t = translateLegacy({
      template: {
        root: {
          type: 'app',
          component: [{
            reference: 'an51cb',
            value: {
              name: 'an51cb',
              body: `(event, context) => {
                context.node.receiveNextState({ css: { style: { color: 'red' } } });
                return 'done';
              }`,
            },
          }],
          children: [{ type: 'button', component: [{ reference: 'an51cb', target: 'handlers.click' }] }],
        },
      },
      content: [],
    } as never)
    const sup = makeSupervisor()
    for (const n of t.nodes) sup.registerNode(n)
    t.root.compile(t.nodes)
    const btn = t.root.children[0]!

    const results = dispatchEvent(btn, sup.handlerContext, 'click')
    expect(results[0]).toBe('done')
    // the write is a PASS-THROUGH (AN-51: `legacy-handlers` no longer
    // pre-serialises) — the css STATE boundary serialises it on compile
    expect(btn.css.style).toBe('color: red;')
    // and the read side parses it back to the object (F7 — the object contract)
    const view = getNodeView(btn, {
      clientAPI: sup.clientAPI,
      supervisor: sup,
      tree: sup.handlerContext.tree,
    } as never)
    expect(view.css.style).toEqual({ color: 'red' })
  })

  it('R12 NodeView read-modify-write is idempotent AND preserves --x custom properties (§5.7/§7 R12)', () => {
    const AUTHORED = '--x: 1px; color: red;'
    const t = translateLegacy({
      template: { root: { type: 'app', css: { style: AUTHORED } } },
    } as never)
    const sup = makeSupervisor()
    for (const n of t.nodes) sup.registerNode(n)
    expect(t.root.css.style).toBe(AUTHORED)

    const view = getNodeView(t.root, {
      clientAPI: sup.clientAPI,
      supervisor: sup,
      tree: sup.handlerContext.tree,
    } as never)

    // the read side: `--x` stays `--x` (today camelKey turns it into `X`)
    const read = view.css.style as Record<string, string>
    expect(read).toEqual({ '--x': '1px', color: 'red' })

    // write the read object back through the legacy write surface
    const res = view.receiveNextState({ css: { style: read } }) as { status: string }
    expect(res.status).toBe('applied')
    expect(typeof t.root.css.style).toBe('string')
    expect(t.root.css.style).toBe(AUTHORED)

    // idempotent: a second read-modify-write is a no-op on the state
    const read2 = view.css.style as Record<string, string>
    expect(read2).toEqual(read)
    view.receiveNextState({ css: { style: read2 } })
    expect(t.root.css.style).toBe(AUTHORED)
  })

  it('R13 unrepresentable values — empty text + a warn naming the node, and apply() NEVER throws (§5.3/§7 R13)', () => {
    const nullProto = Object.create(null) as Record<string, unknown>
    const cases: Array<[string, unknown]> = [
      ['null', null],
      ['array', ['a']],
      ['number', 42],
      ['function', () => 'x'],
      ['null-prototype object', nullProto],
      ['object with a member no serializer can represent', { color: nullProto }],
    ]

    for (const [label, value] of cases) {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
      try {
        const sup = makeSupervisor()
        const root = makeRoot({ type: 'app' })
        sup.registerNode(root)

        let res: { status: string } | undefined
        // the containment rule: never an escaped TypeError (gate §4/§5.3)
        expect(() => {
          res = writeStyle(sup, root, value)
        }, `apply() threw for ${label}`).not.toThrow()

        expect(res!.status, `${label} must still apply (warn + land '')`).toBe('applied')
        expect(root.css.style, `${label} must land deterministic empty text`).toBe('')
        // a warn that NAMES THE NODE (the code is the gate §5.3 vocabulary)
        const calls = warn.mock.calls.map((c) => String(c[0]))
        expect(calls.some((c) => c.includes('css-style-value-invalid')), `${label}: no css-style-value-invalid warn`).toBe(true)
        expect(calls.some((c) => c.includes(root.id)), `${label}: warn does not name ${root.id}`).toBe(true)
      } finally {
        warn.mockRestore()
      }
    }
  })
})

describe('AN-51 §7 — R14 GREEN controls that must survive the fix', () => {
  it('R14a an authored STRING style is text on the compiled state and the attribute', () => {
    const t = translateLegacy({
      template: { root: { type: 'div', css: { style: 'color: red;' } } },
    } as never)
    const sup = makeSupervisor()
    for (const n of t.nodes) sup.registerNode(n)
    expect(t.root.css.style).toBe('color: red;')
    expect(onlyEl(t.root, sup).props['css:style']).toBe('color: red;')
  })

  it('R14b an authored OBJECT style is serialised (translate is the working normaliser)', () => {
    const t = translateLegacy({
      template: { root: { type: 'div', css: { style: { ...OBJECT_STYLE } } } },
    } as never)
    const sup = makeSupervisor()
    for (const n of t.nodes) sup.registerNode(n)
    expect(t.root.css.style).toBe(OBJECT_TEXT)
    expect(onlyEl(t.root, sup).props['css:style']).toBe(OBJECT_TEXT)
  })

  it('R14c css.classes is untouched by a css.style write', () => {
    const sup = makeSupervisor()
    const root = makeRoot({ type: 'app', css: { classes: ['a', 'b'], style: 'color: red;' } })
    sup.registerNode(root)
    writeStyle(sup, root, 'color: blue;')
    expect(root.css.style).toBe('color: blue;')
    expect(root.css.classes).toEqual(['a', 'b'])
    expect(onlyEl(root, sup).props['css:classes']).toEqual(['a', 'b'])
  })

  it('R14d undo/redo of a css.style write restores the authored and the written text', async () => {
    const sup = makeSupervisor()
    const root = makeRoot({ type: 'app', css: { style: 'color: red;' } })
    sup.registerNode(root)
    expect(root.css.style).toBe('color: red;')

    writeStyle(sup, root, 'color: blue;')
    expect(root.css.style).toBe('color: blue;')

    sup.undo()
    await flushSweep()
    expect(root.css.style).toBe('color: red;')

    sup.redo()
    await flushSweep()
    expect(root.css.style).toBe('color: blue;')
    // the journal was not doubled by undo/redo
    expect(sup.journal.length).toBe(1)
  })

  it('R14e condense + replay keeps the style text (persistence inside the journal base)', async () => {
    const sup = makeSupervisor({ maxJournalLength: 2 })
    const root = makeRoot({ type: 'app', css: { style: 'color: red;' } })
    sup.registerNode(root)
    for (const colour of ['blue', 'green', 'teal']) writeStyle(sup, root, `color: ${colour};`)

    await flushSweep()
    await flushSweep()
    expect(sup.journal.some((e) => (e.op as { kind?: string }).kind === 'base')).toBe(true)
    expect(root.css.style).toBe('color: teal;')

    sup.replay()
    expect(root.css.style).toBe('color: teal;')
  })
})

// ---------------------------------------------------------------------------
// AN-51 landing-review findings (2026-12-01) — the emit-time PAYLOAD fallbacks
// (M1/R-a), the warn dedup (M3) and the cssValue deletion (M4/R-b). Every
// compiled-state arm is a no-op through `normalizeStyleValue`, so these cases
// assert the PAYLOAD arms (authored/runtime spec data that never crossed a
// state boundary) and the string controls stay byte-identical.
// ---------------------------------------------------------------------------
describe('AN-51 §7 — R15 the emit-time PAYLOAD fallbacks normalise (M1/R-a: the whole fallback class)', () => {
  it('R15a def-ROOT payload fallback — seam children in a foreign scope emits TEXT, not an object (render-helpers :973-983, pre-fix :973-980 `def.css`)', () => {
    const t = translateLegacy({
      template: {
        root: {
          type: 'div',
          props: { id: 'r15a-host' },
          children: [{ type: 'section', props: { id: 'r15a-shell' }, component: [{ reference: 'r15aCard', target: 'children' }] }],
          component: [{ reference: 'r15aCard', value: { type: 'nav', css: { style: { color: 'red' } }, content: 'Card body' } }],
        },
      },
    } as never)
    const sup = makeSupervisor()
    for (const n of t.nodes) sup.registerNode(n)
    const consumer = t.nodes.find((n) => (n.base.props as { id?: string } | undefined)?.id === 'r15a-shell')!
    const seamAnchor = consumer.anchors.find((a) => (a.options as { seam?: unknown }).seam === 'children')!
    const foreignScope = createIsolatedScope()
    // FIXTURE RULE: the def-root prototype is not registered in this scope, so
    // `emitDefRootElement` reads the `def.css` PAYLOAD arm.
    expect(defRootPrototypeFor(seamAnchor.link, foreignScope)).toBeUndefined()

    const cr = t.root.compile(t.nodes)
    const byNode = new Map(t.nodes.map((n) => [n.id, n])) as never
    const els = emitElements(cr.actionable, byNode, { graphScope: foreignScope } as never)
    const defRoot = els.find((e) => e.type === 'nav')!
    // the payload's authored content still lands (the arm is the def-root)
    expect(defRoot.props['text']).toBe('Card body')
    // the defect: this used to be the raw `{ color: 'red' }` OBJECT
    expect(defRoot.props['css:style']).toBe('color: red;')
  })

  it('R15b def-CHILD payload fallback — a def child spec style emits TEXT (render-helpers :1072-1077, pre-fix :1068 `proto?.css ?? spec.css`)', () => {
    const t = translateLegacy({
      template: {
        root: {
          type: 'div',
          props: { id: 'r15b-host' },
          children: [{ type: 'section', props: { id: 'r15b-shell' }, component: [{ reference: 'r15bNav', target: 'children' }] }],
          component: [{
            reference: 'r15bNav',
            value: {
              type: 'nav',
              children: [{ type: 'a', css: { style: { color: 'red', fontWeight: 'bold' } }, content: 'Link' }],
            },
          }],
        },
      },
    } as never)
    const sup = makeSupervisor()
    for (const n of t.nodes) sup.registerNode(n)
    const consumer = t.nodes.find((n) => (n.base.props as { id?: string } | undefined)?.id === 'r15b-shell')!
    const seamAnchor = consumer.anchors.find((a) => (a.options as { seam?: unknown }).seam === 'children')!
    const foreignScope = createIsolatedScope()
    // FIXTURE RULE: no def-child prototype in this scope ⇒ `spec.css` is used.
    expect(defRootPrototypeFor(seamAnchor.link, foreignScope)).toBeUndefined()

    const cr = t.root.compile(t.nodes)
    const byNode = new Map(t.nodes.map((n) => [n.id, n])) as never
    const els = emitElements(cr.actionable, byNode, { graphScope: foreignScope } as never)
    const linkEl = els.find((e) => e.type === 'a')!
    expect(linkEl.props['text']).toBe('Link')
    // the defect: this used to be the raw object
    expect(linkEl.props['css:style']).toBe('color: red; font-weight: bold;')
  })

  it('R15c path-emit payload fallback — raw-state emission (no node map) emits TEXT (render-helpers :1480-1485, pre-fix :1470 `childNode?.css ?? spec.css`)', () => {
    const t = translateLegacy({
      template: {
        root: {
          type: 'div',
          props: { id: 'r15c-root' },
          component: [{
            reference: 'r15cTiles',
            value: {
              type: 'ul',
              children: [
                { bind: '0', type: 'li', css: { style: { color: 'red' } } },
                { bind: '1', type: 'li', css: { style: { color: 'blue' } } },
              ],
            },
          }],
          children: [{
            type: 'section',
            props: { id: 'r15c-host' },
            component: [{ reference: 'r15cTiles', target: 'props.tag' }],
            children: [
              { type: 'span', props: { id: 'r15c-realA' } },
              { type: 'span', props: { id: 'r15c-realB' } },
            ],
          }],
        },
      },
    } as never)
    const cr = t.root.compile(t.nodes)
    // WITH the node map the child branch reads COMPILED state (the real
    // children's own css — empty here — wins; the def spec css is a fallback
    // for SYNTHETIC children only). This is the control: the state-boundary
    // arm is unchanged either way.
    const withMap = emitElements(cr.actionable, new Map(t.nodes.map((n) => [n.id, n])) as never)
    expect(withMap.find((e) => e.type === 'ul')!.type).toBe('ul')
    expect(withMap.filter((e) => e.type === 'li').map((e) => e.props['css:style'])).toEqual([undefined, undefined])
    // WITHOUT the node map (the documented DFC-F1/F1b raw-state emit) the
    // branch falls back to the def spec data — the arm under test.
    const raw = emitElements(cr.actionable)
    expect(raw.filter((e) => e.type === 'li').map((e) => e.props['css:style'])).toEqual(['color: red;', 'color: blue;'])
  })

  it('R15d NESTED seam payload fallback is normalised too (render-helpers :1121 — the arm R9 does NOT reach)', () => {
    // The nested `'type'` collapse needs the OUTER def-children prototypes
    // present (so `emitDefChildTree` sees the nested seam consumer proto) while
    // the INNER def-root is ABSENT (so the `nested.css` PAYLOAD arm is the one
    // taken). That asymmetry is a real registry state when the two defs were
    // translated into different GraphScopes; it is produced here explicitly.
    const t = translateLegacy({
      template: {
        root: {
          type: 'div',
          props: { id: 'r15d-host' },
          children: [{ type: 'section', props: { id: 'r15d-shell' }, component: [{ reference: 'r15dOuter', target: 'children' }] }],
          component: [
            {
              reference: 'r15dOuter',
              value: {
                type: 'nav',
                children: [{ type: 'span', props: { id: 'r15d-nested-consumer' }, component: [{ reference: 'r15dInner', target: 'type' }] }],
              },
            },
            { reference: 'r15dInner', value: { type: 'p', css: { style: { color: 'red' } }, content: 'Inner text' } },
          ],
        },
      },
    } as never)
    const sup = makeSupervisor()
    for (const n of t.nodes) sup.registerNode(n)
    const outerAnchor = t.nodes
      .find((n) => (n.base.props as { id?: string } | undefined)?.id === 'r15d-shell')!
      .anchors.find((a) => (a.options as { seam?: unknown }).seam === 'children')!
    const innerAnchor = t.nodes
      .find((n) => (n.base.props as { id?: string } | undefined)?.id === 'r15d-nested-consumer')!
      .anchors.find((a) => (a.options as { seam?: unknown }).seam === 'type')!
    const scope = createIsolatedScope()
    const outerProtos = defPrototypesFor(outerAnchor.link)
    expect(outerProtos.length).toBe(1)
    registerDefPrototypes(outerAnchor.link, outerProtos, scope)
    // FIXTURE RULE: outer protos PRESENT, inner def-root ABSENT ⇒ payload arm.
    expect(defPrototypesFor(outerAnchor.link, scope)).toHaveLength(1)
    expect(defRootPrototypeFor(innerAnchor.link, scope)).toBeUndefined()

    const cr = t.root.compile(t.nodes)
    const byNode = new Map(t.nodes.map((n) => [n.id, n])) as never
    const els = emitElements(cr.actionable, byNode, { graphScope: scope } as never)
    const inner = els.find((e) => e.type === 'p')!
    expect(inner.props['text']).toBe('Inner text')
    expect(inner.props['css:style']).toBe('color: red;')
  })
})

describe('AN-51 §7 — R16/R17 the warn dedup (M3) and the deleted legacy normaliser (M4/R-b)', () => {
  it('R16a the invalid-value warn is deduped per (code, nodeId, keys) across ~20 compiles — exactly ONE warn', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      const sup = makeSupervisor()
      const root = makeRoot({ type: 'app' })
      sup.registerNode(root)
      // the managed write compiles once; the raw object stays on the LAYER and
      // `compileLocal` re-normalises on every compile (the dedup must hold)
      writeStyle(sup, root, { color: Object.create(null) })
      for (let i = 0; i < 20; i += 1) root.compileLocal()

      const calls = warn.mock.calls.map((c) => String(c[0])).filter((c) => c.includes('css-style-value-invalid'))
      expect(calls).toHaveLength(1)
      // the member case names the offending KEY, not merely the node
      expect(calls[0]).toContain(root.id)
      expect(calls[0]).toContain('color')
      expect(root.css.style).toBe('')
    } finally {
      warn.mockRestore()
    }
  })

  it('R17a a THROWING ACCESSOR style through receiveNextState does NOT throw — the state boundary contains it (R-b)', () => {
    // The trigger is a THROWING ACCESSOR (`Object.entries` invokes it), not a
    // null-prototype object: the latter serialises to '' fine. Before the fix
    // `cssValue` ran `serializeStyle` BEFORE the slice, so a bare TypeError
    // escaped `receiveNextState`.
    const t = translateLegacy({ template: { root: { type: 'app', props: { id: 'r17a-root' } } } } as never)
    const sup = makeSupervisor()
    for (const n of t.nodes) sup.registerNode(n)
    const view = getNodeView(t.root, {
      clientAPI: sup.clientAPI,
      supervisor: sup,
      tree: sup.handlerContext.tree,
    } as never)
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      const bad = { get color(): string { throw new TypeError('r17a boom') } }
      let res: { status: string } | undefined
      expect(() => {
        res = view.receiveNextState({ css: { style: bad } }) as { status: string }
      }).not.toThrow()
      expect(res!.status).toBe('applied')
      // the boundary's named refusal, not a throw and not a silent object
      expect(t.root.css.style).toBe('')
      expect(warn.mock.calls.map((c) => String(c[0])).some((c) => c.includes('css-style-value-invalid'))).toBe(true)
    } finally {
      warn.mockRestore()
    }
  })

  it('R17b a NodeView CHILDREN payload still mints TEXT (the nodeDataFrom pass-through lands at the state boundary)', () => {
    const t = translateLegacy({
      template: {
        root: {
          type: 'app',
          props: { id: 'r17b-root' },
          children: [{ type: 'div', props: { id: 'r17b-source' }, css: { style: { ...OBJECT_STYLE } } }],
        },
      },
    } as never)
    const sup = makeSupervisor()
    for (const n of t.nodes) sup.registerNode(n)
    const source = t.nodes.find((n) => (n.base.props as { id?: string } | undefined)?.id === 'r17b-source')!
    const sourceView = getNodeView(source, {
      clientAPI: sup.clientAPI,
      supervisor: sup,
      tree: sup.handlerContext.tree,
    } as never)
    const rootView = getNodeView(t.root, {
      clientAPI: sup.clientAPI,
      supervisor: sup,
      tree: sup.handlerContext.tree,
    } as never)

    // the view's css is the F7 OBJECT read (D3 reverse contract)
    expect(sourceView.css.style).toEqual({ display: 'none', height: '40px' })
    const res = rootView.receiveNextState({ children: [sourceView] }) as { status: string; minted: string[] }
    expect(res.status).toBe('applied')
    const minted = sup.getNode(res.minted[0]!)!
    // the state boundary (Node.compileLocal in the layer-apply mint) is the
    // normaliser — nodeDataFrom no longer pre-serialises
    expect(minted.css.style).toBe(OBJECT_TEXT)
  })
})

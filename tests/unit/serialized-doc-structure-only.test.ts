/**
 * SERIALIZED-DOC-CARRIES-NO-BEHAVIOUR — the SHIPPED declaration pin
 * (`docs/specs/handoffs-review-12.md`; `docs/decisions.md`
 * SERIALIZED-DOC-CARRIES-NO-BEHAVIOUR; `docs/specs/serialize.md` §1/§4 SER-H8).
 *
 * THIS IS A CONFIRMATION PIN, NOT A RED SET: the behaviour is 0.6.0's and no
 * engine byte moves here. The gap this pass closes is that the SHIPPED surface
 * (`dist/core/serialize.d.ts` + `README.md` — the tarball carries `dist/` only,
 * NO `docs/`) did not say what a document means by a node's behaviour. Each
 * case pins one sentence of the declaration:
 *
 *  SD-1  no node state carries a `handlers` member — for EVERY handler class
 *        (an authored base body and a layer-installed closure alike).
 *  SD-2  no handler body source reaches the document: the serialized JSON
 *        carries neither the body nor a source fragment of it.
 *  SD-3  an injected `handlers` key in a document is IGNORED by `loadState`
 *        (unknown members are not seeded), so the restored graph dispatches
 *        nothing — structure-only is a LOAD-BOUNDARY fact, not just an emit
 *        omission. RED if a future `handlers` carriage lands without amending
 *        the declaration.
 *  SD-4  the LEGACY reverse DOES carry behaviour (a live body re-emits as its
 *        source text) — the contrast, so the declaration cannot be misread as
 *        "the engine cannot carry a handler at all" (translate.md TR-H4).
 *  SD-5  a native/bound body is reverse-omitted (`body: undefined`), and a
 *        re-translate of that document is HONEST about the loss: the existing
 *        translate-time `handler-body-missing` warn fires (the 2026-11-23
 *        HANDLER-BODYLESS-SILENT-DEAD fix) — a serialized document can never
 *        carry a live function's environment in either direction.
 */
import { describe, it, expect } from 'vitest'
import { Node, Supervisor, reconcileParentTargets } from '../../src/core/node.js'
import { EventBridge } from '../../src/core/events.js'
import { translateLegacy, reverseTranslate } from '../../src/core/translate.js'
import { serializeSlice, loadState, type SerializedRenderDoc } from '../../src/core/serialize.js'
import { dispatchEvent } from '../../src/core/handlers.js'
import type { NodeBaseData } from '../../src/core/types.js'
import { hub, makeRoot, childOf } from '../helpers/fixtures.js'

const SECRET = '__SD_BODY_SOURCE__'

/** root > button(click handler), plus a layer-installed closure on the root
 *  (the host-injected class) — the exact shape the downstream exports. */
function graphWithHandlers() {
  const root = makeRoot({ type: 'app' })
  const btn = new Node(
    { type: 'button', content: 'go', handlers: [{ name: 'go', event: 'click', body: () => SECRET }] },
    hub(),
  )
  childOf(root, btn)
  // the host-injected class: a layer closure installed after construction
  root.addLayer({ id: 'host-closure', handlers: [{ name: 'host', event: 'click', body: () => 'host' }] })
  return { root, btn }
}

describe('SERIALIZED-DOC-CARRIES-NO-BEHAVIOUR — serializeNode is structure-only', () => {
  it('SD-1: no node state carries a `handlers` member (authored base OR layer-installed closure)', () => {
    const { root, btn } = graphWithHandlers()
    expect(root.handlers.length).toBeGreaterThan(0) // the layer closure IS live on the node
    const doc = serializeSlice(root, [btn])
    const states: SerializedRenderDoc['content'] = [doc.template, ...doc.content]
    for (const state of states) {
      expect(state).not.toHaveProperty('handlers')
      expect(Object.keys(state as Record<string, unknown>)).not.toContain('handlers')
    }
  })

  it('SD-2: no handler body source reaches the document', () => {
    const { root, btn } = graphWithHandlers()
    const doc = serializeSlice(root, [btn])
    const json = JSON.stringify(doc)
    expect(json).not.toContain(SECRET)
    expect(json).not.toContain('SD_BODY_SOURCE')
  })

  it('SD-3: an injected `handlers` key is IGNORED by loadState — the restored graph dispatches nothing', () => {
    const { root, btn } = graphWithHandlers()
    const doc = serializeSlice(root, [btn]) as SerializedRenderDoc
    // hand-inject the member a caller might expect to round-trip (both
    // spellings the legacy envelope admits: live-looking source text and a
    // name-only key)
    ;(doc.template as Record<string, unknown>).handlers = [{ name: 'go', event: 'click', body: `() => '${SECRET}'` }]
    ;(doc.content[0] as Record<string, unknown>).handlers = [{ name: 'go', event: 'click', body: `() => '${SECRET}'` }]

    const seeds = loadState(JSON.parse(JSON.stringify(doc)))
    for (const seed of seeds) expect(Object.prototype.hasOwnProperty.call(seed, 'handlers')).toBe(false)

    // the reseed recipe (serialize.md §3): template first, then content
    const h = hub()
    const seededRoot = new Node(doc.template as unknown as NodeBaseData, h)
    const seededNodes = seeds.map((d) => new Node(d, h))
    reconcileParentTargets([seededRoot, ...seededNodes])
    seededRoot.compile([seededRoot, ...seededNodes])

    const sup = new Supervisor({ events: new EventBridge() })
    for (const n of [seededRoot, ...seededNodes]) sup.registerNode(n)
    const seededBtn = seededNodes.find((n) => n.id === btn.id)!
    expect(seededBtn.handlers).toEqual([])
    expect(dispatchEvent(seededBtn, sup.handlerContext, 'click')).toEqual([])
    expect(dispatchEvent(seededRoot, sup.handlerContext, 'click')).toEqual([])
  })
})

describe('the LEGACY reverse is the behaviour-bearing direction (TR-H4)', () => {
  function legacyWith(textBody: string) {
    return translateLegacy({
      template: {
        root: {
          type: 'app',
          children: [{ type: 'button', content: 'go', handlers: [{ name: 'go', event: 'click', body: textBody }] }],
        },
      },
      content: [],
      clientConfig: {},
    })
  }

  it('SD-4: a live body re-emits as its SOURCE text (the contrast that makes the declaration precise)', () => {
    const t = legacyWith(`() => '${SECRET}'`)
    const btn = t.root.children[0]!
    expect(typeof (btn.handlers[0] as { body: unknown }).body).toBe('function')
    const out = reverseTranslate(t.root)
    const reversedBtn = out.template.root.children![0]!
    expect(reversedBtn.handlers).toHaveLength(1)
    expect(typeof reversedBtn.handlers![0]!.body).toBe('string')
    expect(reversedBtn.handlers![0]!.body).toContain(SECRET)
  })

  it('SD-5: a native/bound body reverse-omits `body`, and the re-translate warns `handler-body-missing`', () => {
    const t = legacyWith('function(ctx){ return "ok" }')
    const btn = t.root.children[0]!
    // replace the authored body with a NATIVE function — no recoverable source
    // (reverse reads `node.base.handlers`, so no recompile is needed)
    ;(btn.base.handlers as Array<{ body: unknown }>)[0]!.body = Math.max
    const out = reverseTranslate(t.root)
    const entry = out.template.root.children![0]!.handlers![0]!
    expect(entry.name).toBe('go')
    expect(entry).not.toHaveProperty('body')

    const again = translateLegacy(out)
    expect(again.warnings.some((w) => w.code === 'handler-body-missing')).toBe(true)
  })
})

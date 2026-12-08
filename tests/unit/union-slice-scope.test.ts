/**
 * FR-16 Finding 1 — the union slice's provider universe is scoped to the
 * union's TARGET NAMES.
 *
 * `unionSliceFor` adds the provider universe when a survivor's path carries a
 * target and the hub does not answer (the reason-only fallback then scans the
 * slice for providers of the queried name). The pre-fix scan added **every**
 * source/duplex provider in the graph; a provider whose name no target in the
 * union names can never be consulted by any resolution arm (own / in-slice
 * descendants / ancestors / fallback all query BY NAME), so it is pure read
 * volume. The consumer's FR-16 probe measured 211 of 223 live nodes read to
 * emit 9 on such a flush.
 *
 * Contract: `docs/decisions.md` `R2-UNION-GO` (the union slice), FR-16
 * `foundation-requests/FR-16-open-path-read-volume.md` Finding 1.
 */
import { describe, it, expect } from 'vitest'
import { Supervisor } from '../../src/core/supervisor.js'
import { Node } from '../../src/core/node.js'
import { addComponentSource, targetAnchor } from '../helpers/fixtures.js'

/** A hub-less node: `hubFor === null` forces `unionSliceFor`'s
 *  `!hubAnswers` branch (the universe is needed for the fallback). */
function bare(id: string): Node {
  return new Node({ type: 'div', props: { id } }, undefined, id)
}

type SliceProbe = { unionSliceFor(nodes: Node[]): Node[] }

describe('FR-16 — the union provider universe is name-scoped', () => {
  it('includes a provider of a TARGETED name and excludes one of an untargeted name', () => {
    const sup = new Supervisor({})
    const a = bare('a')
    const b = bare('b')
    targetAnchor(a, 'a')
    targetAnchor(b, 'b')
    // A provider for a targeted name that is NOT on either survivor's path:
    // only the universe branch can add it, so it proves the branch is live.
    const pA = bare('p-a')
    addComponentSource(pA, 'a', 'va')
    // A provider whose name no target in the union names — unreachable by
    // every arm (each queries by name); it must NOT be added.
    const pC = bare('p-c')
    addComponentSource(pC, 'c', 'vc')
    for (const n of [a, b, pA, pC]) sup.registerNode(n)

    const slice = (sup as unknown as SliceProbe).unionSliceFor([a, b])
    const ids = new Set(slice.map((n) => n.id))

    expect(ids.has('p-a'), 'a targeted-name provider is admitted by the universe').toBe(true)
    expect(ids.has('p-c'), 'an untargeted provider is unreachable read volume').toBe(false)
  })

  it('a no-target union adds no universe at all (control)', () => {
    const sup = new Supervisor({})
    const a = bare('a')
    const b = bare('b')
    const pA = bare('p-a')
    addComponentSource(pA, 'a', 'va')
    for (const n of [a, b, pA]) sup.registerNode(n)

    const slice = (sup as unknown as SliceProbe).unionSliceFor([a, b])
    const ids = new Set(slice.map((n) => n.id))

    expect(ids.has('a')).toBe(true)
    expect(ids.has('b')).toBe(true)
    expect(ids.has('p-a')).toBe(false)
  })
})

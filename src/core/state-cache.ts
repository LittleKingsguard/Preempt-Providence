// src/core/state-cache.ts — LEAF module: the module-global structural epoch
// and the per-object memo for `Node.state` / `Node.pathKey`
// (STATE-MEMO-STRUCTURAL-EPOCH, docs/specs/state-memo.md).
//
// Imports only TYPES from node.js and types.js, so there is no runtime import
// edge and therefore no cycle with node.ts / link.ts. The maps are keyed by
// OBJECT IDENTITY (WeakMap), never by `node.id`.
import type { Node } from './node.js'
import type { NodeState, PathKey } from './types.js'

/** A memo entry: the epoch it was computed under and its value. */
export interface StateCacheEntry<T> {
  epoch: number
  value: T
}

/** Monotonic module-global structural epoch. Never reset, never ordered —
 *  only ever compared for equality against an entry's `epoch`. */
let epoch = 0

let bumps = 0
let hits = 0
let misses = 0
let pathHits = 0
let pathMisses = 0

let stateMap = new WeakMap<Node, StateCacheEntry<NodeState>>()
let pathKeyMap = new WeakMap<Node, StateCacheEntry<PathKey>>()

/** Verification mode: on every HIT, recompute uncached and throw on a
 *  mismatch (docs/specs/state-memo.md §4). Enabled at module load by
 *  `PP_STATE_CACHE_VERIFY=1`, and toggled by tests. */
let verification = typeof process !== 'undefined' && process.env['PP_STATE_CACHE_VERIFY'] === '1'

/** The current structural epoch. */
export function stateEpoch(): number {
  return epoch
}

/** Invalidate every memo entry (bump BEFORE the structural write). Double
 *  bumps are harmless — the counter is only ever compared for equality. */
export function bumpStateEpoch(): void {
  epoch += 1
  bumps += 1
}

/** The cached `state` entry for `node`, when it was computed under `e`.
 *  Counts a hit/miss for the diagnostics either way. */
export function getCachedState(node: Node, e: number = epoch): StateCacheEntry<NodeState> | undefined {
  const entry = stateMap.get(node)
  if (entry !== undefined && entry.epoch === e) {
    hits += 1
    return entry
  }
  misses += 1
  return undefined
}

export function setCachedState(node: Node, e: number, value: NodeState): void {
  stateMap.set(node, { epoch: e, value })
}

/** The cached `pathKey` entry for `node`, when it was computed under `e`. */
export function getCachedPathKey(node: Node, e: number = epoch): StateCacheEntry<PathKey> | undefined {
  const entry = pathKeyMap.get(node)
  if (entry !== undefined && entry.epoch === e) {
    pathHits += 1
    return entry
  }
  pathMisses += 1
  return undefined
}

export function setCachedPathKey(node: Node, e: number, value: PathKey): void {
  pathKeyMap.set(node, { epoch: e, value })
}

/** Internal diagnostics (deep-import only; never exported from src/index.ts). */
export function stateCacheStats(): {
  hits: number
  misses: number
  bumps: number
  pathHits: number
  pathMisses: number
} {
  return { hits, misses, bumps, pathHits, pathMisses }
}

/** Test-only: new maps + zeroed counters. The epoch stays monotonic. */
export function resetStateCacheForTests(): void {
  stateMap = new WeakMap<Node, StateCacheEntry<NodeState>>()
  pathKeyMap = new WeakMap<Node, StateCacheEntry<PathKey>>()
  bumps = 0
  hits = 0
  misses = 0
  pathHits = 0
  pathMisses = 0
}

/** The verification switch (tests + `PP_STATE_CACHE_VERIFY=1`). */
export function setStateCacheVerification(enabled: boolean): void {
  verification = enabled
}

/** Read side of the verification switch (used by the getters). */
export function stateCacheVerificationEnabled(): boolean {
  return verification
}

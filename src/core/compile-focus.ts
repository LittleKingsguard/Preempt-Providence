// src/core/compile-focus.ts — LEAF module: the pass-2 compile FOCUS SET and
// the SILENCED-WARNING counter (R2 union, `docs/specs/r2-union-implementation.md`
// §2.6; `docs/decisions.md` `R2-UNION-GO`).
//
// Imports only TYPES, so there is no runtime import edge and therefore no cycle
// with node.ts / supervisor.ts (the `state-cache.ts` precedent). It is NEVER
// exported from `src/index.ts`: `Node.compile`'s options, `CompileResult`,
// `CompiledState`, `ClientAPI` and the public index keep their shapes (contract
// §1.2). The supervisor is the only production writer; `resetCompileFocusForTests`
// exists for the suite (the `resetStateCacheForTests` precedent).
//
// WHY A FOCUS *SET*: the union compiles ONE slice for N dirty nodes, so the
// per-focus `shouldWarn(node)` id-equality gate has no single id to compare to
// (S8). The union's focus set is the union group's ids: those nodes warn, every
// other slice member (context: ancestors, descendants, sibling providers) is
// silenced — exactly the per-focus behaviour, generalized. The silenced count is
// the OCCURRENCE count (not the unique-node count): every suppressed warning
// site invocation bumps it by one, independently of the module-level dedup sets
// in node.ts (`valueRecordDropSignatures` etc.), so a host can tell "no warning
// fired" from "warnings were suppressed".
import type { NodeId } from './types.js'

/** The union focus set, or `null` for the per-focus path (no union compile). */
let focus: ReadonlySet<NodeId> | null = null

/** Suppressed warning occurrences since the last `takeSilencedWarnings`. */
let silenced = 0

/** Install (or clear, with `null`) the union focus set. The caller MUST clear
 *  it (`finally`) — a leaked set would silence the next per-focus compile. */
export function setCompileFocus(ids: ReadonlySet<NodeId> | null): void {
  focus = ids
}

/** The current focus set — `null` selects the per-focus `focusNodeId` gate. */
export function compileFocus(): ReadonlySet<NodeId> | null {
  return focus
}

/** Count `n` suppressed warning occurrences (the `shouldWarn`-gated sites). */
export function bumpSilencedWarnings(n = 1): void {
  silenced += n
}

/** Read-and-reset the suppressed-warning occurrence count. */
export function takeSilencedWarnings(): number {
  const n = silenced
  silenced = 0
  return n
}

/** Test-only: no focus set + a zeroed count. */
export function resetCompileFocusForTests(): void {
  focus = null
  silenced = 0
}

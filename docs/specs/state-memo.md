# `STATE-MEMO-STRUCTURAL-EPOCH` — `Node.state` / `Node.pathKey` memoization

**Status: LANDED 2026-12-06** — implements the reshaped v1 of
`docs/specs/d33-state-memoization-review.md` (gate: **PROCEED-AS-RESHAPED**).
Version **`0.7.1` (`X.X.Y`)** iff `src/index.ts` gains nothing (deep-import-only
internals); the `0.7.1` cut is owned by the release pass — `package.json` stays
`0.7.0` in this pass.

- **Defect:** `docs/defects.md` `D33-STATE-RESOLUTION-UNCACHED`.
- **Gate:** `docs/specs/d33-state-memoization-review.md` (three-agent, AGENTS.md
  item 9).
- **Downstream:** `Provident-Electron/strata/records/module-render-surface.md`
  §"The state-resolution hot path" (`D-33`; host half `D-491`).

## 1. Contract

`Node.state` and `Node.pathKey` are memoized **per node per module-global
structural epoch**. The getter still exists and returns the same value as the
uncached walk; the memo only removes the repeated walk. The guarantee is:

> A read after any **state-affecting mutation on the closed list** returns the
> fresh value; a read with no such mutation between returns the same value. An
> out-of-contract structural write (a host mutating `node.anchors` /
> `anchor.target` / `anchor.link` / `destroyed` directly) is undefined and may
> read stale.

Closed bump list (bump **before** the write; double bumps are harmless):
1. `Link.addAnchor` (`link.ts`, the push).
2. `Link.removeAnchor` (`link.ts`, the splice).
3. `Link.destroy` (`link.ts`, both sides).
4. `detachNodeSafe` (`ops.ts`).
5. `Node.orphan` (`node.ts`).
6. `reconcileParentTargets` (`node.ts`).
7. `Node.markDestroyed` (`node.ts`).
8. `finalizeDestroyed` (`registry.ts`).

**Not** bumped: content/props/css/handlers/hooks writes; `markDirty` /
`markRemote` / `markPass2` / `scheduleSweep`; `Link.setOrder`; pipeline applies;
reads.

## 2. API (`src/core/state-cache.ts`, new leaf module)

- `stateEpoch(): number` — the current epoch.
- `bumpStateEpoch(): void` — increment (and count) the epoch.
- `getCachedState(node, epoch?): { epoch: number; value: NodeState } | undefined` /
  `setCachedState(node, epoch, value)` — the entry shape is what the getter's
  `hit.epoch === epoch` check and the verification path need (§3); a hit/miss is
  counted on every lookup.
- `getCachedPathKey(node, epoch?): { epoch: number; value: PathKey } | undefined` /
  `setCachedPathKey(node, epoch, value)`.
- `stateCacheStats(): { hits: number; misses: number; bumps: number; pathHits: number; pathMisses: number }` — internal diagnostics.
- `resetStateCacheForTests(): void` — replaces both maps and zeroes the counters (the
  epoch stays monotonic; tests only).
- `setStateCacheVerification(enabled: boolean): void` — the verification
  switch; `PP_STATE_CACHE_VERIFY=1` at module load sets it.
- The maps are `WeakMap<Node, { epoch: number; value }>`; keyed by **object
  identity**, never `node.id`. The module imports only types from `node.js`
  (`import type`) and nothing from `link.ts`; no cycle.

## 3. Getter semantics

```
get state():
  if (this.destroyed) return 'destroyed'        // terminal, before the cache
  const e = stateEpoch()
  const hit = getCachedState(this)
  if (hit?.epoch === e) { stats.hits++; [verify: recompute uncached and throw on mismatch]; return hit.value }
  stats.misses++
  const child = this.stateChildAnchor()
  const value = child ? this.stateFrom(child, 0, new Set()) : 'unplaced'
  setCachedState(this, e, value)
  return value
```

`get pathKey()` is the same shape over `pathKeyFrom(new Set())`, **getter-only,
never written back** (a write-back is unsound on a cyclic parent chain because
`pathKeyFrom` is start-dependent). `isInTree` is unchanged (`state === 'in-tree'`)
and therefore inherits the cache.

`stateFrom`/`pathKeyFrom` are unchanged; the **in-walk write-back is not in
v1** (the v1.1 option in the review).

## 4. Verification and guard

- **Verification mode:** on every hit, recompute uncached and `throw` on
  mismatch. The landing pass runs the full suite + `demo:smoke` once with
  `PP_STATE_CACHE_VERIFY=1`.
- **Source-scan guard:** a `srcSites()`-style test (`tests/unit/state-memo.test.ts`)
  greps `src/**` for
  `\.anchors\.(push|splice|length\s*=)`, `\.target\s*=\s*[^=]`,
  `\.link\s*=\s*[^=]`, `\.options\.seam\s*=\s*[^=]`, `destroyed\s*=\s*true` and
  asserts the match set equals a pinned allow-list (the eight bump sites +
  the known raw sites). A new direct write fails.
- **Diagnostics:** the counters distinguish a working cache from a
  bump-per-visit no-op. `SC-2`/`SC-3`/`SC-14` are the anti-no-op tests.

## 5. Tests (red-first; `tests/unit/state-memo.test.ts`)

`SC-1` parity with `PP_STATE_CACHE_VERIFY=1` over a scripted scenario;
`SC-2` cache active (second read hits, `misses` delta 0); `SC-3` content/props/
css/handlers/hooks `state-slice` + markDirty do **not** invalidate (value and
`misses` delta 0); `SC-4` the `reconcileParentTargets` trap on an
already-reconciled graph; `SC-5` detach/attach/move; `SC-6` both destroy
branches observed on a **descendant**; `SC-7` seam materialization; `SC-8` the
C9(a) cycle; `SC-9` clone-instance; `SC-10` `_restoreBase` / restore; `SC-11`
cross-graph correctness; `SC-12` `ApplyStatus`/journal/`dirtied` parity;
`SC-13` the source-scan guard; `SC-14` an unchanged compile bumps **0** times;
`SC-15` `pathKey` parity (memoized === uncached across attach/move/destroy/
content); `SC-16` the negative control (with verification on, a raw test-only
structural write makes the next read throw).

The red set's **naive bump policy** exercise (bump only in
`Link.addAnchor`/`Node.removeAnchor`) is retained as a recorded result, with a
correction: `SC-5` and `SC-6` DO fail against it (the `detachNodeSafe` and both
`destroyed`-flag bypasses), but `SC-4` and `SC-9` do **not** discriminate —
`reconcileParentTargets` re-homes through `parentNode.addAnchor` →
`Link.addAnchor` (the defence-in-depth bump, review §4.3), and the clone is a
cold object whose slot attach also calls `Link.addAnchor`. The tests stay as
written; the correction is recorded here and in `docs/pending.md`.

## 6. Landing duties

- `npm test` (two phases), `npm run typecheck`, `npm run demo:smoke`; the suite +
  smoke once with `PP_STATE_CACHE_VERIFY=1`.
- Re-record the smoke's d12 totals and the `[runtime-fork:growth]` envelope
  (a differential win can move the printed ratio; report it, do not
  re-baseline).
- Amend `contract.md:208`, `node.md:156/214/291/420` (the "never stored" / "no
  independent write path" / FS-9 "impossible" clauses) with the epoch-memoized
  guarantee and the audited write list.
- Add the `docs/decisions.md` row `STATE-MEMO-STRUCTURAL-EPOCH`; move
  `D33-STATE-RESOLUTION-UNCACHED` to FIXED; close the `docs/pending.md` item;
  add the `docs/skills/designing-pages.md` §11 row.
- No new export in `src/index.ts`; no release cut in this pass (`0.7.1` at the
  cut).

## 7. Landing record (2026-12-06)

- **Red set:** `tests/unit/state-memo.test.ts` **16/16** (SC-1…SC-16).
- **Trio:** `npm test` phase A **96 files / 1574 passed + 9 skipped (1583)**,
  phase B **2 files / 14 passed**; `npm run typecheck` clean; `npm run
  demo:smoke` exit 0, `[runtime-fork:growth]` pass2-ratio **8.39×** (d10
  pass2=380.2 ms → d12 pass2=3189.8 ms; bound 10×, margin 1.19×; informational
  cross-family construction ratio 10.71×). The memo's differential is recorded,
  not re-baselined; the earlier one-off 10.48× trip on the same host was the
  documented load-sensitive guard (repeat 8.50×, baseline 8.63×).
- **Verification mode:** the new file and the full `npm test` were re-run with
  `PP_STATE_CACHE_VERIFY=1` — phase A **96 files / 1574 passed + 9 skipped
  (1583)**, phase B **2 files / 14 passed**, exit 0, **no verification
  mismatch**.
- **Two fixture defects fixed under the owner's approval, no assertion
  weakened:** SC-3 now seeds the same-node `theme` `source` anchor the
  `hooks.<name>` gate requires (the `misses Δ0`/value pins are unchanged);
  SC-1 constructs `Supervisor` with a conditional `hub` spread (the
  `exactOptionalPropertyTypes` TS2345).
- **Docs amended in the same pass:** `docs/specs/contract.md`,
  `docs/specs/node.md` §3/§5/§7.2/FS-9, this spec, `docs/decisions.md`,
  `docs/defects.md`, `docs/pending.md`, `docs/skills/designing-pages.md` §11.
  `package.json` stays `0.7.0`; no `src/index.ts` export.

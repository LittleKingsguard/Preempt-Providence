# R2 — per-generation dirty-set coalescing (`markDirty`/`compileDirty`, union compile)

**Status: PARK — PENDING THE OWNER'S SEMANTIC RULING** (step 3 of the three-agent gate, AGENTS.md item 9c). The 8.97× speed claim is falsified by the Stage 0 measurement; the semantic/determinism case is undecided. See the correction at the end of this record.
Reviewed tree: `provident-ssr` **0.7.0** (`package.json:3`), read-only; downstream checked at
`Provident-Electron/src/renderer/runtime.ts`. Date: 2026-12-06.
Inputs: the step-1 validity and step-2 critique passes. This step re-derived every
load-bearing anchor from the tree and **corrects both passes where the code or the owning
docs contradict them** (§6).

---

## 1. What the proposal asks (corrected wording)

> Expose a way to mark a node dirty so it can be checked off when a compile crosses it, and
> coalesce the pass-2 work: compile the **union of the dirty nodes' focused slices** once per
> flush, compile each node once with a visited set, and attribute the per-focus outputs
> (`state` events, `after-compile`/`after-render`, `pass2States`, `resolvedStates`,
> diagnostics) by origin focus. Surface: a public `markDirty(node)` / `compileDirty()`, or a
> `flush()` that does the union.

The sentence above contains **two different algorithms**, and they must not share a spec:

- **A — union compile.** One `Node.compile(S_U)` where `S_U = ⋃_f focusedSliceFor(f)`. Every
  node's value is computed **once, in the union context**. `Node.compile` is callable from
  any node because its body contains no `this.` (`node.ts:1162-1459`; it calls
  `node.compileLocal()` per slice member, `node.ts:1177`); `focusNodeId` is only the warning
  filter (`node.ts:1166-1167`).
- **B — per-node first-writer memo ("check off when crossed").** The first focus that
  reaches a node computes its value; later foci reuse it. That is a **different** per-node
  value contract (first-writer vs today's last-writer), not a union.
- **C — identity-keyed memo.** Cache `(node, slice identity)`. Output-preserving; near-zero
  in the 41-leaf family shape; **in `path` mode `C` and the path/placement dedupe are the same
  algorithm**, because `compilePath()` takes no slice (`node.ts:1481-1575`) and is therefore
  slice-independent.

**Only A achieves "one compile per flush."** B and C do not (B needs a slice-identity key to
know it may skip; C's hit rate is the point). E (below) is a dedupe of *members*, not of
*compiles*.

"Attribute the per-focus outputs by origin focus" is **not implementable for values**: with
one union compile there is no per-focus value, only the union value. What can be attributed
is the *emission* (events, diagnostics, phase dispatch), and even that needs the per-focus
**membership sets** (§5, row 4).

---

## 2. Feasibility verdict

**PARK.** Not because the union is unimplementable — it is mechanically trivial (§6.1) — but
because:

1. it is a **semantic redefinition of family-mode pass-2**, not a parity optimization, and
   the counterexamples are code-verified (§2.1);
2. the recorded **948.4 → 105.7 ms = 8.97×** is an **oracle model**, and the only measured
   redundancy on the d12 page is **12.4× visits** — an upper bound on a visit-count ratio,
   not a wall-clock ratio (R1 realised ~62% of an analogous model; `next-steps.md:839`,
   `decisions.md:22`);
3. the part that pays (family union) is **invisible to the downstream** unless the host
   changes too — the downstream's loop is host code (`runtime.ts:855-871`) and `flush()` is
   async (`supervisor.ts:569-573`);
4. two output-preserving levers that attack the **same measured cost** are ahead of it in the
   queue: **R3** (slice construction, measured 325.6 ms) and **D-33** (state/`pathKey`
   read cost, gated the same day).

**Reshaped contract: a measurement unit now; at most two separable units later.**
(1) *Measurement* (no release): dirty-ids-per-flush, union-vs-per-focus differential, and the
union's real cost with its own slice builder. (2) *Path/placement member dedupe* (`X.X.Y`),
only if the measurement finds a multi-dirty path-mode flush. (3) *Family union* (`0.8.0`, owner
classifies `X.Y.X` vs `Y.X.X`), only if the owner accepts the semantics **and** the measured
cost beats R3.

### 2.1 The semantics that break parity (verified)

| # | Divergence | Evidence |
|---|---|---|
| S1 | **Emitted set changes.** Dirty `X` = runtime `valueRecord` with `source "a"`, no target anywhere in `S_X`; dirty `Y` has `target "a"` in a disjoint subtree. ✎ **RECLASSIFIED 2026-12-07 — a GATE-SCOPE requirement, not an inherent divergence:** `Y` cannot resolve `X` (disjoint ⇒ unreachable, `resolve.ts:205-248`), so the union's slice-wide `consumedNames` is a FALSE POSITIVE; a reachability-scoped consumption set makes the disposition identical to per-focus. `S_X`: `hasAnyTarget=false` ⇒ `X` is actionable and emits (`node.ts:1386`, `1407-1412`). `S_U`: `hasAnyTarget=true`, `consumedNames={"a"}` ⇒ `isResolutionParticipant(X)` true (`:1289-1294`) ⇒ `seamExempt=false`, `valueRecord` ⇒ warn + `continue` (`:1392-1402`). `X` is **dropped**, its `state` event disappears (focus filter `supervisor.ts:911-912`), and its `resolvedStates` entry goes stale (`:759-765` only writes grouped members). | `node.ts:1280-1331,1386-1402`; `supervisor.ts:759-765,911-912` |
| S2 | **Slice-wide gates change the focus itself**, not only non-focus nodes: `hasAnyTarget`, `consumedNames`, `isResolutionParticipant`, `seamConsumedNames` are computed over the whole slice. ✎ **same reclassification as S1:** the gates must be resolution-reachability-scoped in a union; slice membership is not reachability. | `node.ts:1280-1288,1318-1331` |
| S3 | **`fallbackTermination` scans the whole slice** and its scan order is slice-array order, so a provider outside `S_f` can turn `none` into `term` or change the drop reason. ✎ **RECLASSIFIED 2026-12-07 — a DIAGNOSTICS-scope item:** it changes the drop REASON only (never a resolved hit); a reachability-scoped fallback removes even that. | `resolve.ts:192-201` |
| S4 | **No parity oracle exists for a multi-dirty flush.** `pass2States`/`resolvedStates` are *replaced per node per focus* in `pass2Dirty` insertion order (`Set`, `supervisor.ts:831,862,900-907`), so the "expected" ancestor value is a function of op arrival order. The hazard is recorded only in a gate record and a code comment, with **two** failure modes: root-last = one whole-tree compile; leaf-last = the documented multi-provider arm loss. | `supervisor.ts:900-902`; `handoffs-review-11.md:101-103` |
| S5 | **`after-compile` interleaving.** Today: compile → store → `after-compile` → events, per dirty node (`:898-923`); a handler mutating a later dirty node is visible to that node's compile. Under one union, all compiles precede all phases, so the mutation defers to the next flush. ✎ **WITHDRAWN AS A BLOCKER 2026-12-07** — same-flush `after-compile` mutation visibility is **not** a supported guarantee (`docs/decisions.md` **`AFTER-COMPILE-NO-MUTATION-GUARANTEE`**); the union's deferral is not a contract change. | `supervisor.ts:898-923`; `handlers.ts:26-29,91-94`; `docs/specs/handlers.md` §4 |
| S6 | **Placement skip vs `after-render`.** A placement-irrelevant node `continue`s before compile/`after-compile`/events (`:883-888`) but still gets `after-render` from the second loop over the original `dirty` (`:936-939`). A union must reproduce both halves. ✎ **CORRECTED BY OWNER RULING 2026-12-07 — the `after-render` half is a DEFECT, not a requirement:** a non-updating node must not render and must not fire any phase (`docs/decisions.md` `PLACEMENT-SKIP-IS-NOT-AN-UPDATE`; defect row `PLACEMENT-SKIP-STILL-RENDERS`). The union requirement is the corrected one (§2.2). | `supervisor.ts:883-888,936-939` |
| S7 | **Destroy/mint mid-pass.** Today the loop rechecks `!destroyed` before compiling (`:866-869`); a union has already compiled a node a later handler destroys, and cannot see one it mints. ✎ **the MUTATION half is WITHDRAWN with S5 (2026-12-07)**; the remaining requirement is robustness — the union must not crash on / resurrect a node destroyed during the flush, not parity with an unsupported same-flush destroy ordering. | `supervisor.ts:866-869,936-939` |
| S8 | **Warning scoping has no union analogue.** `shouldWarn` is one id (`node.ts:1166-1167`); with one `focusNodeId` the other foci are silenced, with none every non-focus member warns. `CompileResult.warnings` is returned but never consumed by the supervisor, so there is no post-hoc replay channel. ✎ **RESOLVED BY SHAPE 2026-12-07 (owner proposal): a FOCUS SET plus a SILENCED-WARNING COUNT** — `compile(slice, { focusNodeIds })` gates `shouldWarn` by set membership and returns `silencedWarnings` (the number of suppressed warning occurrences). The union's focus set is the non-skipped dirty set (S6); per-focus adoption is the same field with one id. **To pin:** occurrence vs unique
count, and the carrier (`CompileResult` additive field vs the flush report). | `node.ts:1166-1167,1170-1175`; `supervisor.ts:898` |

S1/S2 are the decisive ones **for the naive union as literally written** (`compile(⋃ focusedSlice)`
with the existing slice-wide gates): they change **which nodes exist in the render**, not merely an
ancestor's arm count.

**✎ CORRECTED 2026-12-07 — the owner's two resolution invariants dissolve S1/S2/S3 as *inherent*
semantic divergences:**

1. **A provider renders whether or not it has a target.** Already the contract for authored
   providers (`node.ts:1471-1493`: the target-gated branch only `continue`s for
   `node.valueRecord === true`; every authored provider flows through the ordinary emit branch —
   `VALUE-PROVIDER-RENDER-DISPOSITION` C1). The *only* target-dependent disposition in the engine
   is the runtime-minted value-record residual (C2/C3).
2. **Resolution is path-scoped, so a disjoint consumer never consumes a provider.** `fitReference`
   searches own providers → **in-slice descendants** → the **ancestor chain** → the fallback
   (reason only) (`src/core/resolve.ts:205-248`). A consumer `Y` reaches a provider `X` only when
   `X` is an ancestor of `Y` or inside `Y`'s subtree. In S1's geometry the two are disjoint, so `Y`
   **cannot** resolve `X`; the union's `consumedNames` marks `X` consumed purely because both are
   slice members — a **gate-scope defect of the naive union**, not a property of coalescing.

**Therefore the union's contract must carry a reachability-scoped consumption/seam set** (per focus,
or derived from the resolution's own hits). With that, a runtime value record is dropped only when a
**reachable** consumer resolved it — identical to per-focus — and S1/S2/S3 stop being blockers. The
open design cost is how cheaply that scoped set is computed once per union (the resolver already
produces the hits; a reverse provider→consumed map is the natural source).

**What S4 becomes under the same invariants:** the union is the **correct** answer, and the current
per-focus store is the artifact. A focused slice for a leaf `L` contains `L`'s ancestors but not
their other subtrees, so when the loop compiles an ancestor `A` *inside* `L`'s slice, `A`'s
descendant-provider resolution is missing `L`'s siblings; the flush then stores that partial state
for `A` (`pass2States`/`resolvedStates` replace per node), and the last writer (op-arrival order)
decides `A`'s emitted arms — the recorded multi-provider arm loss (`handoffs-review-11.md:101-103`).
The union's full context restores `A`'s correct resolution. So S4 is **not** "union changes
resolution"; it is "today's stored ancestor value is order-dependent and partial — fix it with the
union or with an order pin / a do-not-overwrite rule, but do not call the partial value parity".

---

### 2.2 S6 in detail — the placement silent-abort and its `after-render` half

**The predicate** (`resolve.ts:322-337`). For a placement-routed node (it carries
`content` anchors), with its current chosen name (`activePlacementOf` over the
**last stored** `resolvedStates`; `null` = no satisfied request) and the changed
link name from the trigger: the change is **irrelevant** — and the compile is
silently aborted — exactly when the chosen name is non-null, the changed link is
**not** the chosen name, both names are in the node's ordered `content` request
list, and the changed link ranks **below** the chosen one. Everything else is
conservatively **relevant**: the chosen link itself, a higher-ranked link (a
container can appear above the choice), an unrequested link, a stale/missing
choice, and every non-placement-routed node.

**Who is in scope, and which branch is which.** A `placement-attach` op marks the
attached content node, the container the host passed, and **every other offering
container** of that zone name (`supervisor.ts:1747-1763`). The abort branch is
entered only for a marked node that is **placement-routed** (`content` anchors)
on a `placement` trigger. **The abort therefore never applies to content that
has not resolved to a named placement:** `chosenName === null` (unplaced,
token-terminated, or no request satisfied yet) is always **relevant** and
recompiled — a newly offered zone can satisfy it. It also does not apply to a
plain container with no `content` anchor (not placement-routed), nor to a
non-placement trigger. The skip exists only for content that **already has a
named placement choice** and where the changed zone ranks below it.

**Today's effects** (`supervisor.ts:861-940`).

- The trigger is read and **deleted** (`:883-884`) *before* the check, so a
  skipped node does not retry.
- On skip: no `compile` / `compilePath` / `compilePathSlice`, no own
  `pass2States`/`resolvedStates`/`node.__setResolved` refresh, **no
  `after-compile`**, no `state`/`diagnostic` events. Its stored states remain.
- The second loop (`:936-939`) runs `after-render` over the **original** dirty
  list (minus destroyed), so the skipped node **still gets `after-render`**.
- The skip is **focus-scoped, not membership-scoped**: if another dirty node's
  slice includes the skipped node, the flush stores that compile's grouped
  states for every slice member (`:900-906`), so the skipped node's states can
  still be refreshed **as context** and re-emitted. The skip prevents its *own*
  compile and its own phases/events — not a context refresh by another focus.
- **Order dependence already present:** the predicate reads `resolvedStates`,
  which earlier dirty nodes in the same flush may have refreshed (`:905-907`).
  Today's skip decision is therefore a function of op-arrival order, not a
  stable snapshot.

**✎ OWNER RULING 2026-12-07 — a skipped node is NOT updated, so it must not render and
must not fire any phase.** The two bullets above that describe `after-render` still
running and a context refresh still re-emitting are the **current (defective)**
behaviour, not the contract (defect row `PLACEMENT-SKIP-STILL-RENDERS`). The
required semantics:

- the skipped node's `pass2States`/`resolvedStates`/`__setResolved` are **not**
  written, including when it appears as a slice member of another focus;
- it is absent from the render snapshot, so it is **not re-emitted**;
- it receives **no `after-compile` and no `after-render`**;
- the skip is **reason-aware** — only when the placement trigger is the node's
  ONLY pending dirty reason (a node also dirtied by a non-placement op updates
  normally; `pendingTriggers` alone cannot tell);
- relevance is evaluated against the **pre-flush** `resolvedStates` snapshot.

**Union requirements (what S6 forces on the coalesced flush).**

1. Evaluate **all** relevance decisions **before** the union compile, against a
   **pre-flush snapshot** of `resolvedStates` — this both preserves the
   predicate's meaning and removes the order dependence (pin it).
2. Consume **all** `pendingTriggers` up front; leaving one behind keeps
   `hasPendingWork()` true and the flush alive.
3. The union slice = the union of the focused slices of the **survivors**
   (non-skipped dirty nodes). A skipped node may still appear as a **context
   member** of a survivor's slice — but its grouped states are **dropped before
   storing** (owner ruling), so the context compile cannot refresh it or re-emit
   it. Do not add the skipped node's *own* slice merely because it was dirty.
4. `after-compile` runs for **survivors only** (one per survivor, after the
   compile). A skipped node gets none.
5. `after-render` runs for the **updated** set only — skipped nodes excluded,
   destroyed excluded (re-checked at that point) — after the event flush.
6. `state`/`diagnostic` events are emitted per **survivor focus** only (the
   existing `cs.nodeId !== nodeId` focus filter becomes set membership).
7. Path mode: the skip precedes the mode branch, so the same ordering applies
   (Stage 1 must not mix a skipped path-mode node's slice into the union).
8. The **focus set** in requirement 4 is the same set S8's warning scoping
   uses — S6 and S8 share one mechanism (`focusNodeIds` + the silenced count).

**Tests to pin:** the existing R2-S7 ("irrelevant trigger ⇒ no
`after-compile`, but `after-render` still runs") plus a new pre-flush-snapshot
case: two dirty placement nodes where the first's compile would refresh the
second's `resolvedStates` and flip its skip decision; assert the union decides
both from the pre-flush snapshot, in both insertion orders.

### 2.3 Remaining blockers — review 2026-12-07

Status of the original eight: **S1/S2/S3 reclassified** (gate-scope requirements), **S4
flipped** (the union is the correct deterministic answer), **S5/S7 withdrawn** (after-compile
mutation unsupported), **S8 shaped** (focus set + silenced count), **S6 corrected** (a skipped
node is not updated: no render, no phase). What is left is not in the S-list:

| # | Blocker | Why it blocks | Disposition |
|---|---|---|---|
| **B1** | **The skip defect must land first** — `docs/defects.md` `PLACEMENT-SKIP-STILL-RENDERS` (held for R2 by the owner 2026-12-07). | The union's skip set is unsound until a skipped node truly stops updating: today a context refresh re-stores its states (→ re-emit) and the second loop still fires `after-render`; the trigger map alone cannot tell a placement-only dirty node from one with another reason. | **Prerequisite.** Land the fix (reason-aware skip, pre-flush snapshot, grouped-state exclusion, after-render exclusion) before any union code. |
| **B2** | **Mode partition is unspecified.** The flush has THREE compile paths: `compileMode === 'path'` → `compilePathSlice`; placement-routed `family` → `node.compilePath()`; otherwise `compile(slice)`. The union is defined only for the third. | "One union compile per flush" is false for a mixed dirty set; a union that swallows placement-routed or path-mode nodes changes their node-local/E2E-2 contract. | **Design contract.** Union over the family non-placement survivors only; placement-routed nodes keep their node-local compile; path mode unchanged (Stage 1 dedupe). R2-P3 already asks for the mixed-flush partition — it is a precondition, not a test-only detail. |
| **B3** | **Order pin.** The union slice's order and the survivor iteration order drive `fallbackTermination`'s scan (S3), the drop-reason order, and the phase/event order. Today the dirty order is `pass2Dirty` insertion (= op arrival). | Without a pinned order, the union's "deterministic answer" is only deterministic for a fixed host op order — the S4 hazard survives in another form. | **Contract change** (Q6): pin the dirty order (e.g. sorted by depth, then id) and build the union slice in that order. |
| **B4** | **Phase READ-visibility (not S5).** S5 ruled only *mutations* from `after-compile` unsupported. `ctx.tree.getState(other)` / `node.resolved` reads are supported: under a union an `after-compile` body sees **all** survivors' fresh states, where today it sees only those compiled so far (op-arrival order). | Observable behaviour change in a supported read surface; not covered by the S5 ruling. | **Owner decision:** accept the broader (deterministic) view, or scope the phase's read view per focus. |
| **B5** | **Public surface for the focus set + silenced count.** Where `silencedWarnings` lives (additive `CompileResult` field vs a supervisor flush report), occurrence vs unique count, and whether `compile`'s options change. | `CompileResult`/`compile` are public; the carrier decides the version class. | **Decision + spec** (S8 detail). If the union stays internal, prefer a supervisor-level report; if exposed, it is a public additive change. |
| **B6** | **The value case is the real gate.** After S1/S3 scoping the union is no longer an emitted-set change; what remains is (a) resolution/slice dedup ≈13-19% of the flush at 256-dirty generations and (b) determinism. **The order pin (B3) captures (b) cheaply**, and **R3** (slice construction) attacks the same cost as (a) with parity. | No measurement yet shows R2 beating R3, and R3 needs no gate-scoping machinery, no union slice builder, no mode partition. | **Go/no-go after measurement.** Measure R3 on the same battery (`scripts/measure-incremental-apply.mjs`); if R3 captures most of the 13-19% at parity, R2's remaining justification is determinism — which the order pin already provides. |
| **B7** | **Downstream double-pay / ownership.** The engine union does not remove the downstream's own command loop; the downstream must adopt the union (and a sync entry). | An engine-only R2 may not deliver the downstream's measured win; a downstream-only change leaves the engine flush intact. | **Scope decision** (Q2/Q3), not a code blocker. |

**Recommended order (if R2 proceeds):** B1 → B3 + B4/B5 decisions → B6 (measure R3, decide
go/no-go) → B2 + the gate-scoping spec → implementation. **If B6 says R3 wins at parity, the
cheap extraction is the order pin alone** (determinism without the union), and R2-A can close
as "determinism fixed; coalescing not justified".

## 3. Is it a good idea, right owner, right layer?

**Real problem: yes.** The per-dirty compile is the multiplier: 4,223 pass-2 compiles at d12
(`next-steps.md:911-916`) and 41 per downstream command (D-33 §5.1, `d33-state-memoization-review.md:32,253-258`).

**Right owner: split, and the proposal assigns it to the wrong half.** The engine owns
`runPass2AndFlush` (`supervisor.ts:861-940`). The downstream's measured loop is **its own**
code (`runtime.ts:855-871`), which no upstream release can change. Worse, the two run
**both**: `supervisor.apply` marks pass-2 and schedules a microtask flush (`supervisor.ts:844-859`;
`runtime.ts:849`), so after each synchronous command the engine recompiles the same dirtied
set a second time. An engine-only union leaves the host loop intact; a host-only union leaves
the engine flush intact. Neither is "the fix" alone. *(Neither prior pass states this
doubling; §6 records it as a new finding.)*

**Right layer: the flush boundary is the right seam, but the slice is the wrong unit.** Pass-2
output is defined per **focused slice**; coalescing across foci is a contract change by
construction. The parity-safe layer is lower down: the *member enumeration* of
`compilePathSlice` (`supervisor.ts:693-704`) and `compilePath` (`node.ts:1481-1575`), both
node-local.

**Framing correction (the most important one in this document).** Because today's multi-dirty
ancestor state is **order-dependent and unpinned** (S4), the union is not "less correct than
parity" — it is a **different, deterministic** answer that removes a recorded hazard. If R2
is ever pursued, it should be sold as a **determinism/contract change**, with speed as a
possible side effect. Sold as a performance optimization it will be judged against a model it
cannot meet (§5).

---

## 4. The smallest correct increment (explicit scope cuts)

**Stage 0 — the increment to authorize now: measurement, no release.**

- **Scope:** one scripted probe (e.g. `scripts/measure-pass2-dirty.mjs`) plus a written report;
  **no `src/**` change, no public surface, no version.** Temporary per-flush instrumentation
  must be reverted byte-identical, as the pass-2 level probe was (`next-steps.md:920-922`
  records that precedent).
- **Seam:** the isolated page worker (`scripts/smoke-page-worker.mjs`) on
  `demo/fork-stress-d10.html` / `-d12.html`, plus a synthetic **41-dirty host-shaped** fixture.
  Use `setCompilePassLogging` (`debug.ts:16-24`) as the compile census; a test-local counter
  for per-flush dirty counts.
- **Must answer four questions** (the oracle is unfalsifiable without them):
  1. **dirty-ids-per-flush histogram** — if every flush has 1 dirty, a *per-flush* union
     cannot win at all and R2-A is falsified for that page;
  2. **union vs per-focus deep diff** on the same graph state (S1-S8 above), reported per
     class, not as a boolean;
  3. **per-flush cost** of *k* per-focus compiles vs one union compile **including the union
     builder** (see §5 rows 2-4 — `focusedSliceFor` × k, `fitReference`'s per-call slice-set
     build, and the per-focus membership sets needed for attribution);
  4. **downstream split** — how much of a command's compile time is the host loop vs the
     queued engine flush.
- **Exit criteria:** no flush > 1 dirty on any real page ⇒ close R2-A as inapplicable. A
  path-mode page with multi-dirty flushes ⇒ authorize Stage 1. A family page with multi-dirty
  flushes **and** an owner ruling that the union values are the intended contract ⇒ write the
  Stage 2 spec.

**Stage 1 — path-mode / placement member dedupe (`X.X.Y`, 0.7.1).** Scope: `compilePathSlice`
(`supervisor.ts:693-704`) and the family placement-routed arm (`:896-897`) only; compile each
**distinct member** once per flush with a visited set, keyed by node identity (not id —
caller-supplied ids are not process-unique, `node.ts:522`). Semantics: **identical** states
and merged order, because `mintPathState` keys states by the compiling node and `compilePath`
is node-local; only call counts move. API: none. Re-pin `path-fork-e2e.test.ts:400` (`1 + 4 =
5`) and `:437` (`1 + 2 = 3`) with a recorded reason. **Do not ship it if Stage 0 shows the
path-mode pages are single-dirty bootstrap passes** — the current derived pages are
`passes=1` over 23 nodes (`decisions.md:25`).

**Stage 2 — family union (`0.8.0`; owner classifies `X.Y.X` vs `Y.X.X`).** Only as an explicit
contract, never as a parity claim. Required content: the union **builder** (not
`focusedSliceFor` × k); a **focus set** for warnings; a **pinned dirty order**; an explicit
"per-node value = union-context value" clause; an explicit event/diagnostic attribution rule;
a stated slice bound (§6.2); the `R-VPD-3` interaction (`decisions.md:20`); and a re-read of
`ops.md:342-343` / G18 `:411` / `node.md:403-404`.

**API cuts (all stages):** **no `Supervisor.markDirty`** — `Node.markDirty(scope)` already
exists for the sweep (`node.ts:984-986`; `contract.md:193`) and a second verb with a different
meaning is a trap. If a synchronous host entry is ever needed, **fold it into the pending
`Supervisor.invalidate` gate** (`pending.md:187`) or name it `compilePending`, and specify it
against `scheduleFlush`/`hasPendingWork` (`supervisor.ts:730-732,850-859`) — including
**absorbing the queued microtask**, or the host pays twice. A sync entry plus the union is
`0.8.0` at least.

**Sequencing with D-33:** land D-33 first. It is output-preserving, gated the same day, and
removes the *read* multiplier inside each compile. R2 removes the *compiles*. Their savings
are **not additive** (the same pool): once a node is compiled once per flush, D-33's
cross-compile repeat-read multiplier largely disappears. Do not add the percentages; re-measure
R2 with and without the D-33 cache.

---

## 5. Gaps + costs/benefits

| # | Option | What it removes | Parity | Surface / version | Honest benefit | Cost / risk |
|---|---|---|---|---|---|---|
| 0 | **Do nothing** | — | — | — | — | 12.4× visit redundancy stays; D-33 and R3 still available |
| 1 | **A — union compile (family)** | compiles per flush | **No** (S1-S8) | new contract; `0.8.0`+ | oracle 8.97× **unvalidated**; the only measured ratio is 12.4× *visits* | full gate; 8 divergence classes; slice bound; D-33 overlap |
| 2 | **A, but built as "⋃ `focusedSliceFor(f)`"** | the same | **No** | as above | **retains `focusedSliceFor` 325.6 ms** (`next-steps.md:913`) — the union does not remove slice construction | strictly dominated by a purpose-built union builder |
| 3 | **A, with `fitReference` inside** | — | **No** | as above | **may regress**: `fitReference` builds `new Set(slice.map(...))` **per call** (`resolve.ts:229-230`); per-focus ≈ 13², union ≈ 4096² on the d12 tree | O(n²) set construction per resolving node; must be measured |
| 4 | **A + per-focus attribution** | — | **No** | as above | attribution needs each `S_f` for events (`supervisor.ts:911-912`) and warnings (`node.ts:1166-1167`) ⇒ **the slices must still be built** | the 325.6 ms comes back; or the event/warn contract must also change |
| 5 | **B — first-writer memo** | duplicate member compiles | **No** (first vs last writer) | `0.8.0` | near-zero in the 41-leaf shape (every focus has a different slice) | re-opens `handoffs-review-11.md:101-103` |
| 6 | **C — identity-keyed memo (family)** | identical slices | **Yes** | `0.8.0` | near-zero (slices differ per focus) | none; not worth a surface |
| 7 | **E — path/placement member dedupe** | duplicate `compilePath` calls | **Yes** (`X.X.Y`) | no API | **unmeasured; zero if the page is single-dirty bootstrap** | moves E2E-3a/b pins |
| 8 | **D — host-side union probe** | host half only | n/a (probe) | none | the only zero-release source of real numbers | does not remove the engine flush; changes host `prevStates` |
| 9 | **R3 — cheapen slice construction** | 325.6 ms measured cost | **Yes** | `X.X.Y` | 150-270 ms (model, likely optimistic) — attack the measured cost | contract-clean; also a prerequisite for any union |
| 10 | **D-33 — state/`pathKey` memo** | read multiplier | **Yes** | `0.7.x`/`0.8.0` per its gate | ~93% of the hop reduction on the 41-compile shape | its own gate, same day |

**Weighing by shape (per the task's list):**

- **1 dirty:** union ≡ the same compile. Neutral by construction; a **vacuous** test shape.
- **2 dirty, disjoint:** the union adds a slice each focus did not have. Neutral-to-worse; S1/S2/S3 are all reachable.
- **41-dirty family (the downstream):** the target — but the downstream's loop is host code, and the engine recompiles the same set anyway.
- **Hub-less whole-graph:** the per-focus slice is already the whole provider universe (`supervisor.ts:110-135`), so the union is one whole-graph compile instead of thousands. This is where the union is genuinely attractive — and also where the "no whole-tree recompile" letter bites (`ops.md:342-343`, G18 `:411`, `node.md:403-404`).
- **d12 path mode:** the parity-safe win — **if** a multi-dirty path flush exists; today's path pages are one bootstrap pass.

**The oracle, honestly.** `948.4 → 105.7 ms` is a model (`next-steps.md:839`; the row is
repeated at `:924`; `pending.md:104`). Two sanity checks it must pass before it is used as a
budget: (a) the union slice at d12 is the whole 4,096-node tree, and the smoke's `[compile]`
census already records a **max single pass of 4,096 nodes** while the page's `compile` region
measures **469.8 ms** (`decisions.md:25`) — a 105.7 ms whole-tree union compile has to be
reconciled with that; (b) R1's model over-read by ~62% (`decisions.md:22`). Until then, quote
it as an oracle, never as a forecast.

---

## 6. Reconciliation of the two passes

### 6.1 Verified

| Claim | Status |
|---|---|
| `Node.compile` has no `this.` in its body; any node can compile the union; `focusNodeId` is a warning filter | **VERIFIED** (`node.ts:1162-1459` — grep for `this.` returns nothing; `:1177`; `:1166-1167`) |
| The slice-wide gates and the `valueRecord` drop make the union non-parity | **VERIFIED** (`node.ts:1280-1331,1386-1402`) |
| `fallbackTermination` scans the whole slice; R1's parity is per fixed slice | **VERIFIED** (`resolve.ts:192-201,205-248`) |
| `pass2States`/`resolvedStates` are last-wins per focus; the order is unpinned | **VERIFIED** (`supervisor.ts:831,862,900-907`; `handoffs-review-11.md:101-103`) |
| Downstream loop is synchronous and does not use `flush()`; `flush()` is async | **VERIFIED** (`runtime.ts:849-872`, esp. `:851-853`; `supervisor.ts:569-573`) |
| `Node.markDirty(scope)` exists; `Supervisor.invalidate` is pending and absent from `src/` | **VERIFIED** (`node.ts:984-986`, `contract.md:193`; `pending.md:187`; no `invalidate` in `src/core`) |
| Path/placement compile is node-local (`compilePath()` takes no slice) | **VERIFIED** (`node.ts:1481-1575`; `supervisor.ts:693-704`) |
| Path e2e pins call counts that dedupe would move | **VERIFIED** — E2E-2a `:288`, assertions `:306-312`; E2E-3a `:367`, pin **`:400`** (`1 + 4`); second pin **`:437`** (`1 + 2`) |
| `after-compile` interleave; `after-render` for placement-skipped nodes | **VERIFIED** (`supervisor.ts:883-888,898-923,936-939`) |
| `NodeId` is not process-unique for explicitly constructed nodes | **VERIFIED** (`node.ts:522`: `id ?? data.id ?? mintNodeId()`) |

### 6.2 Corrections to **step 1** (validity)

1. **WRONG as stated** — *"A union of descendant-closed slices is descendant-closed, so R1's
   `D_S(n)=D(n)` still holds"* (step 1 §1). R1's theorem is a **per-fixed-slice** statement:
   it compares the slice-scoped walk with the unscoped walk **inside one slice**
   (`resolve.ts:214-238`; `pass2-fit-reference-scope.md:151-153`). It says nothing about the
   same node compiled under a **different** slice, which is what a union does. The two clauses
   cannot both be used; step 1 uses them in adjacent sentences.
2. **The closure premise is conditional, and an owning doc states it too broadly.**
   `focusedSliceFor` adds ancestors parent-ward **without** their sibling subtrees
   (`supervisor.ts:100`), so the slice is descendant-closed for the focus and its descendants,
   but **not for ancestors** — unless the conditional provider sweep ran
   (`supervisor.ts:107-135`, gated on `pathHasTarget && !hubAnswers`). The R1 spec's proof
   ("for every other member, its `D*` is contained in `D*(focus)`",
   `pass2-fit-reference-scope.md:151`) is **false for ancestors**; their `D*` contains the
   focus's sibling branches. Consequence for R2: the ancestor-widening claim both passes make
   (§2 S3/step 2 #3) is **conditional** — with the V sweep or a hub link the per-focus slice
   already reaches the sibling providers, so the union changes nothing there; the *robust*
   divergences are S1/S2 (the gates), which do not depend on closure. This is a **doc**
   correction, not a claim that R1 is broken for its focus.
3. **WRONG** — *"An internal-only flush change is `X.X.Y`"* (step 1 §4). An internal change that
   alters compiled output is not a patch (`decisions.md:37`; step 2 #23 is right).
4. **Overreach** — step 1's B7 treats a public synchronous surface as the downstream's need
   without noting that the host **already pays both** compiles (its own loop and the queued
   engine flush) or that a sync entry must absorb the queued microtask. Both belong in the
   requirement.

### 6.3 Corrections to **step 2** (critique)

1. **WRONG** — *"At d12 values/link pages the 4094 dirty × 4095-member loop is the dedup
   target"* (#12). The derived values/link pages are **one bootstrap enumeration pass over 23
   real nodes** (`decisions.md:25`: "23 REAL NODES … ONE bootstrap enumeration pass"; the
   smoke prints `passes=1`, `cloneOps=0`). The 4094 × 4095 shape is the **hub-less family**
   slice (`supervisor.ts:93-94`), not a path-mode page. The path-mode dedupe's target must be
   found by measurement; it may not exist.
2. **Overstated** — *"the union … is the forbidden whole-tree recompile"* (#11). For the
   hub-less shape the per-focus slice is **already** the whole provider universe
   (`supervisor.ts:110-135`), so the union is one whole-graph compile **instead of thousands**;
   the letter's concern is re-walking the tree per *op*. What is owed is a restated **slice
   bound** (`ops.md:342-343`, G18 `:411`, `node.md:403-404`), not a rejection.
3. **Incomplete on cost** — #10 correctly notes `focusedSliceFor` survives, but misses two
   larger points: `fitReference` rebuilds its slice set **per call** (`resolve.ts:229-230`),
   which goes from O(13²) to O(4096²) under a union on the d12 tree; and per-focus
   **attribution** needs each `S_f` anyway (events `supervisor.ts:911-912`, warnings
   `node.ts:1166-1167`), so the slice construction cannot be skipped unless the event/warn
   contract is redesigned. Both belong in any cost claim.
4. **Wrong ranking premise** — #19(b) calls the identity-keyed memo "near-zero". True in
   family mode; **false in path mode**, where `compilePath()` is slice-independent
   (`node.ts:1481-1575`) and a per-node identity memo **is** the parity-safe dedupe. So (b)
   and (E) coincide there; step 2's (b)-vs-(c) ranking overstates the difference.
5. **Minor citation errors** — the residual `continue` for the value-record drop is
   `node.ts:1402` (`:1394` is the `valueRecord` test); the E2E-3a five-call assertion is
   `path-fork-e2e.test.ts:400` (the comment block is `:389-399`), and `:437` is a second pin;
   the stale `supervisor.ts:667-739` anchor is in **`next-steps.md:839` / `pending.md:104`**,
   not in step 1 (whose anchors are correct).
6. **Agreement, and it is the substance** — both passes independently found: no `this.` in
   `compile`; the union is a semantic change via the slice-wide gates; `fallbackTermination`;
   last-wins/unpinned order; `after-compile` interleaving; the placement-skip/`after-render`
   asymmetry; path mode as the parity-safe subset; the oracle's provenance; the synchronous
   host vs async `flush()`; the `markDirty` collision and the `invalidate` overlap; the
   version class. They differ only on **sequencing**: step 1 says "path dedupe is the v1
   core", step 2 says "host-side measurement first". **Step 3 resolves it: measure first,
   because the path-mode workload is unverified — and the family union is unquantified.**

### 6.4 New findings (in neither pass)

1. **The downstream pays twice.** `runtime.ts:849` → `apply` → `markPass2` → `scheduleFlush`
   (`supervisor.ts:844-859`); the host then compiles the same dirtied set itself
   (`:855-871`). The microtask flush recompiles it in the engine. Any R2 that changes only the
   flush half leaves the host half unchanged; any measurement of "the 41-compile loop" that
   times only the host loop understates the total.
2. **Attribution and slice elimination are mutually exclusive** (see 6.3.3). "Compile the
   union once" and "keep per-focus outputs" cannot both avoid building every `S_f`.
3. **Today's multi-dirty ancestor value has no defined contract** (S4). R2's strongest
   justification is determinism, not speed — which also means R2 cannot be validated by a
   parity oracle; it needs a **ruled** expected value.

---

## 7. Open questions for the owner

1. **Semantic ruling.** May family-mode pass-2 store **union-context** values for a node
   (deterministic; may drop a `valueRecord` that a per-focus compile emitted; may emit
   different arm sets)? Or is per-focus output frozen? (S1-S4.) If frozen, R2-A is dead and
   only E remains.
2. **Which consumer is R2 for** — the engine's d12 smoke page, the downstream 41-command
   loop, or both? They need different shipping: the downstream additionally needs a
   synchronous entry **and** a host change (its own loop).
3. **Sync entry naming/home.** Fold into the pending `Supervisor.invalidate`
   (`pending.md:187`) and/or name it `compilePending`, rather than adding a second
   `markDirty`? Must it absorb the queued flush microtask (otherwise the host pays twice)?
4. **Measurement gate (Stage 0).** Authorize the four measurements in §4 before any spec? If
   the dirty-per-flush histogram is all 1s, is R2-A closed?
5. **Slice bound.** If the union is adopted, what replaces `ops.md:342-343` / G18 (`:411`) /
   `node.md:403-404`? Is a whole-graph union acceptable where each per-focus slice is already
   whole-graph?
6. **Order pin.** Should the dirty iteration order (sorted by depth, then id) become part of
   the contract, so a multi-dirty flush is reproducible? (Today's order is op arrival,
   `supervisor.ts:831`; the hazard is `handoffs-review-11.md:101-103`.)
7. **`R-VPD-3` interaction.** The value-record drop class is already recorded as
   slice-composition-dependent (`decisions.md:20`). Does the union make it deterministic (all
   consumers in one slice) — which would be the intended ruling — or does it merely change
   which side of the coin shows?
8. **Path-mode dedupe.** Ship E as `0.7.1` if measurement finds multi-dirty path flushes, and
   re-pin `path-fork-e2e.test.ts:400/:437`? Or is a moved call count a contract the owner does
   not want touched even with no output change?
9. **Sequencing with D-33.** D-33 first, then re-measure R2's residual? (The two are not
   additive; the 41 compiles and the reads-per-compile overlap.)
10. **Version classification.** Is the family union `X.Y.X` (non-breaking feature with a
    documented behaviour change) or `Y.X.X` (breaking pass-2 output)? `decisions.md:37` defines
    the letters; the owner must pick.

---

## 8. Acceptance / red-test list

Ids are feature-prefixed `R2-`; no D-number. Each is observable through public surfaces
(`takePass2States`, `getResolvedStates`, `dispatchAndReport`, `console.warn`) or a test-local
counter. **Stage-0 tests run now; Stage-1/2 tests are written before any code (AGENTS item 8
red→green).**

### Measurement (Stage 0 — the only tests authorized now)

- **R2-M1** *dirty-per-flush histogram.* Drive d10/d12 and a 41-dirty fixture; print
  `dirty.length` per flush. **Fails** if no flush ever exceeds 1 dirty (⇒ R2-A is inapplicable
  to that page) and fails if the harness cannot observe any flush at all (anti-vacuity).
- **R2-M2** *union-vs-per-focus differential.* Same graph state, same dirty set: run today's
  loop and one `node.compile(S_U)`; deep-compare per node `bindings`/`unresolved`/`pathKey`/
  `forkKey`/`trace`, the `dropped` array **and order**, `warnings`, `pass2States`/
  `resolvedStates` keys and values, `dispatchAndReport.dirtied`, and the event sequence.
  **Fails** if the diff is empty on a fixture known to contain S1/S2 (that would prove the
  probe broken, not parity).
- **R2-M3** *cost.* Per flush: time (a) *k* per-focus compiles as today, (b) one union compile
  with a purpose-built union slice, (c) one union with `⋃ focusedSliceFor` + per-focus
  membership sets. Report all three; (c) is the proposal as literally written.
- **R2-M4** *downstream split.* On a 41-dirty host-shaped graph, time the host loop
  (`runtime.ts:855-871`) and the queued engine flush separately. **Fails** if the flush is
  not observed (⇒ the doubling claim is unresolved, not refuted).

### Semantics (Stage 2 — must be *decided*, not merely greened)

- **R2-S1** *two-dirty `valueRecord`* (S1): `X` (`valueRecord`, `source "a"`, no target in
  `S_X`) + `Y` (`target "a"`, disjoint). Assert per-focus: `takePass2States().has(X)` true and
  no `value-record-drop`; union: `X` dropped + exactly one warn + no `state` event for `X` +
  `X`'s `resolvedStates` **not** refreshed. (The union side is the *new* contract; it must be
  asserted as intended, not as a regression.)
- **R2-S2** *ancestor arms* (S3/S4): root with `A(target "x")` / `B(source "x")`, both dirty.
  Assert today's last-writer arm set, the reversed-insertion-order arm set, and the union arm
  set — three values; the union must equal itself under both orders.
- **R2-S3** *slice-wide gate* (S2): a `source` consumed only in another focus's slice; assert
  the focus's own disposition under per-focus vs union.
- **R2-S4** *fallback* (S3): a provider outside `S_f` changes `none`→`term`; assert `unresolved`
  and the warn.
- **R2-S5** *order pin*: two multi-dirty flushes, insertion order reversed; assert the union's
  `pass2States`/`resolvedStates` are equal (the new pin) and report today's inequality.
- **R2-S6** *handler interleave* (S5): `A`'s `after-compile` applies a `state-slice` to dirty
  `B`; assert `B`'s stored `props` under both. **✎ RE-SCOPED 2026-12-07 — NOT A PARITY REQUIREMENT:**
  same-flush visibility is unsupported (`AFTER-COMPILE-NO-MUTATION-GUARANTEE`); assert the documented
  non-guarantee instead (the write applies; `B`'s pass-2 reflects it on the NEXT flush; no same-flush claim
  either way).
- **R2-S7** *placement skip* (S6): irrelevant trigger ⇒ no `after-compile`, but `after-render`
  still runs; under the union the skipped focus contributes no members.
- **R2-S8** *destroy mid-pass* (S7): `A`'s `after-compile` destroys dirty `B`; `B` neither
  stored nor emitted. **✎ RE-SCOPED 2026-12-07:** the same-flush destroy ordering is unsupported with S5;
  the retained assertion is robustness only — the union does not crash on or resurrect a node destroyed during
  the flush.

### Path parity (Stage 1)

- **R2-P1** *member dedupe parity.* Two dirty foci with overlapping slices, path mode: each
  distinct member's `compilePath` called **once** (test-local counter); merged states,
  per-focus `dropped` order and event stream identical to today.
- **R2-P2** *pin re-specification.* `path-fork-e2e.test.ts:400` (`1+4`) and `:437` (`1+2`) move
  to 1, recorded as a re-pin with reason — not a silent edit.
- **R2-P3** *mixed flush.* One path-mode focus + one family placement-routed focus in one
  flush: partition preserved, no mode mixing.

### Cost (Stage 1/2)

- **R2-C1** dedupe reduces `compilePath` calls (counter, not wall clock).
- **R2-C2** `pass2WorkMs()` moves in the expected direction on d12 **and** the growth guard's
  printed ratio stays under its 10× bound (`decisions.md:25`); re-record the census.

### Named vacuous

A single dirty node; "a union was passed to `compile` and it was called once"; a chain-only
fixture; a hub-only / all-viable / no-`valueRecord` / no-seam fixture used as the *only* parity
case; wall-clock alone; `pass2States.size` alone; serialize/reverse parity; `compileRemote`
spies (the flush never calls it); asserting that a new `markDirty` exists; compiling the same
union twice and calling it idempotency; comparing only the intersection of key sets;
`warningsMain=0` as evidence (one `focusNodeId` can silence the rest).

---

## 9. Sources

**Engine (`src/core/`)**

- `supervisor.ts:90-137` — `focusedSliceFor`; `:93-94` hub-less whole-universe comment; `:100` parent-ward without sibling subtrees; `:107-135` conditional provider sweep.
- `supervisor.ts:504-513` — `runPhaseOnNode` (per-node dispatch, reentrancy key).
- `supervisor.ts:560-573` — `flush()` is async; `:582-660` `dispatchAndReport`; `:633-640` `dirtied`.
- `supervisor.ts:682-704` — `focusedSlice`, `compilePathSlice` (member loop `:697`, merge push `:699-701`).
- `supervisor.ts:706-744` — `pass2States`, `resolvedStates`, `takePass2States`, `hasPendingWork`, `pass2WorkMs`.
- `supervisor.ts:759-765` — `storeResolved` (writes grouped members only).
- `supervisor.ts:829-859` — `pass2Dirty`, `pendingTriggers`, `markPass2`, `scheduleFlush`.
- `supervisor.ts:861-940` — `runPass2AndFlush`: snapshot/clear `:862-863`; loop `:865`; liveness `:866-869`; placement `:876-888`; mode switch `:889-898`; last-wins `:900-907`; `after-compile` `:909`; events `:910-930`; `after-render` `:936-939`.
- `node.ts:522` — caller-supplied ids may not be unique.
- `node.ts:653-661` — `get parent`.
- `node.ts:984-986` — `Node.markDirty(scope)` (sweep scope); `contract.md:193`.
- `node.ts:1150-1153` — `compileRemote(visited)` (the sweep's visited-set precedent).
- `node.ts:1162-1459` — `compile(slice, opts)`; no `this.` in the body; `focusNodeId` filter `:1166-1167`; `logCompilePass` `:1170-1175`; `compileLocal` loop `:1177`; `sliceSet` `:1179`; Phase A-C `:1185-1235`; gates `:1280-1288`; seam names `:1318-1331`; `makeCs` `:1333-1349`; `materializeSeam` `:1360-1380`; disposition `:1386-1404` (`continue` `:1402`); arms `:1415-1456`.
- `node.ts:1481-1575` — `compilePath()` (node-local, no slice; calls `materializeSeam`).
- `resolve.ts:192-201` — `fallbackTermination` scans the whole slice, in array order.
- `resolve.ts:205-248` — `fitReference`; slice-set rebuild `:229-230`; bounded seed `:233`; descent `:237`; ancestor arm `:239-245`.
- `events.ts:15-35,60-75` — W2 state-event coalescing (`(nodeId, forkKey)` last-wins).
- `debug.ts:16-24` — `logCompilePass(nodes, focusNodeId)`; one line per pass.
- `handlers.ts:26-29` — `ctx.states` = last-known resolved states; `:91-94` `scopedFor`; `:113-124` `dispatchPhase`.

**Owning docs**

- `docs/specs/contract.md:193,200,207-209,236-244` — public surface: `markDirty(scope)`, `compile(slice)`, compile order/derived-state letter, render-plane surface.
- `docs/specs/ops.md:342-343` — coalescing / "no whole-tree recompile"; `:345` compile mode per slice member; `:411` G18.
- `docs/specs/node.md:321` — `compile(slice, opts?)`; `:403-404` no whole-tree recompile.
- `docs/specs/pass2-fit-reference-scope.md:151-153` — the descendant-closure proof (ancestor leg false as written); `:228` S6c.
- `docs/specs/handoffs-review-11.md:101-103` — "one compile per dirty id, never one coalesced pass … overwrite each other per node — an unpinned ordering dependency with two failure modes".
- `docs/specs/d33-state-memoization-review.md:32` — "the multiplier is 41 *separate* compiles"; `:243` per-compile memo rejected; `:253-258` §5.1 expected-win table.
- `docs/decisions.md:20` — `VALUE-PROVIDER-RENDER-DISPOSITION` (the drop is slice-composition-dependent; residual `R-VPD-3`).
- `docs/decisions.md:22` — `PASS2-FIT-REFERENCE-SLICE-SCOPE` (R1 realised ~62% of its model).
- `docs/decisions.md:25` — `RUNTIME-FORK-GROWTH-GUARD` (23 real nodes / one bootstrap pass; 4095-node runtime page; `compile=469.8 ms`, `pass2=700.7 ms`).
- `docs/decisions.md:37` — `VERSIONING-SCHEME` (`X.X.Y` patch / `X.Y.X` feature / `Y.X.X` breaking).
- `docs/next-steps.md:839` (and `:924`) — the R2 oracle `948.4 → 105.7 ms = 8.97×`; `:911-916` the 4,223-pass census / 12.4× redundancy; `:920-922` the reverted-instrumentation precedent.
- `docs/pending.md:104` — `PASS-2-BOUND-CHOICE`.
- `docs/pending.md:187` — the pending `Supervisor.invalidate` gate.
- `docs/defects.md:25` — `RUNTIME-FORK-PASS2-RATIO`.

**Tests**

- `tests/e2e/path-fork-e2e.test.ts:288` (E2E-2a), `:306-312`; `:367` (E2E-3a), `:388-400` (pin `1+4`); `:437` (pin `1+2`).

**Downstream (read-only)**

- `Provident-Electron/src/renderer/runtime.ts:849-872` — synchronous `apply` + per-node compile loop; `:851-853` "never the pass-2, whose states arrive in a microtask"; `:854` mode read; `:859-861` path/family compile; `:872` `commitRender`; `:425-454` bootstrap; `:486-492` `mergePass2`; `:1031-1040` `settleGate`.

---

## ✎ CORRECTION 2026-12-06 (post-Stage-0) — the PARK conflated two tests

The Stage 0 report (`docs/probes/r2-dirty-coalescing-2026-12-06.md`) falsifies the **8.97× speed
claim** on the downstream-shaped 41-dirty graph. It does **not** decide the
**semantic/determinism** question. The original `Status: PARK` and the Stage 0 headline
("R2-A is not justified by the measurement") read as if the performance failure were the
disposition; that is wrong.

- The union is a **semantic redefinition** of family-mode pass-2 (S1-S8). Its justification, if
  any, is **determinism**: it replaces the current unpinned last-wins order
  (`handoffs-review-11.md:101-103`) with one union-context value. That is a contract change the
  owner must rule on.
- The measured speed is a **side effect**. Stage 0 shows the union compile is 2-3× faster on
  the 41-dirty shallow shape, but the flush total is dominated by non-compile work, so the
  end-to-end win is a minority. That falsifies the **8.97× claim**; it does not falsify the
  determinism case.
- The "downstream pays twice" finding is an **ownership/scope** fact: an engine-only union
  leaves the host's loop; the host must change too. It is a reason to sequence, not to reject
  the semantics.

**Corrected status:** `PARK — PENDING THE OWNER'S SEMANTIC RULING`. If the owner wants the
deterministic union values, this is an `0.8.0` contract change on determinism grounds, with the
measured speed as a side effect; if not, R2-A is dead regardless of speed and only the
parity-safe path/placement dedupe (Stage 1, if measured) remains. The Stage 0 measurement's
role is to falsify the **speed claim** and size the side effect — not to decide the semantics.

## ✎ RE-REVIEWED 2026-12-07 — against the incremental-apply benchmark

**Question:** does the new `scripts/measure-incremental-apply.mjs` benchmark
(the graph built by repeated `ClientAPI.apply` on an existing render, one
render per level, no `flush()`) change the cost/benefit case recorded above?
**Probe:** `scripts/measure-r2-union-new-benchmark.mjs`; report
`docs/probes/r2-union-new-benchmark-2026-12-07.md`. **Verdict: the cost case is
sharper, the semantic gate is unchanged, R2 stays PARKED.**

- **The shape Stage 0 could not see.** Stage 0's histogram was `[41]` on a
  synthetic family and recorded "no multi-dirty path flush observed". The
  sequential-apply shape produces **real multi-dirty generations up to 256
  nodes in one flush** (d9, per level 1→256). R2's target generation exists as a
  normal host pattern, not only as a contrived loop.
- **Measured union-vs-per-focus on the SAME settled dirty set** (medians of 5,
  alternating arms): 3-4.4× on the compile arm once the generation is large
  (L6 4.38×, L7 3.00×, L8 3.38× at 256 dirty; ≤1.4× up to 2 dirty).
- **Still a minority of the flush:** `per-focus − union` is ≈19% / 13% / 14% of
  the real per-focus flush at L6/L7/L8 (15.6 / 38.9 / 72.9ms) — an upper-bound
  warm-arm estimate. Slice construction, `materializeSeam`, `recordResolved`,
  state grouping and the flush machinery are untouched.
- **The pass-1 freshness memo absorbs part of the old advantage.** Stage 0 ran
  pre-memo; post-memo both arms re-merge once per dirty node, so the remaining
  union win is resolution/emission dedup only (which is the 3.4×). The **8.97×
  oracle remains unsupported**.
- **Withdrawn as blockers (owner ruling 2026-12-07):** **S5** (same-flush
  `after-compile` mutation visibility) and the mutation half of **S7**
  (destroy/mint mid-pass) — after-compile mutation is not a supported guarantee
  (`docs/decisions.md` `AFTER-COMPILE-NO-MUTATION-GUARANTEE`). A union flush
  deferring those writes is not a contract change. The acceptance cases R2-S6/S8
  are re-scoped to the documented non-guarantee + robustness; S7 keeps only
  "do not crash on / resurrect a destroyed node".
- **Reclassified 2026-12-07 (owner invariants): S1/S2/S3 are GATE-SCOPE requirements, not
  inherent divergences.** A provider renders regardless of targets (authored providers already
  do; only the runtime value-record residual is target-gated), and resolution is reachability-
  scoped (`resolve.ts:205-248`), so a disjoint consumer never consumes a provider. The union must
  carry a reachability-scoped consumption/seam set instead of inheriting the slice-wide gates;
  with that, the disposition matches per-focus exactly.
- **S4 flips:** the union is the *correct* deterministic answer; the per-focus store overwrites an
  ancestor with a leaf's partial-slice state (the recorded multi-provider arm loss). The remaining
  choice is union vs an order pin / do-not-overwrite rule — not "union vs parity".
- **Still gating:** **S6** (the placement skip is now a full skip — no update, no render,
  no phase, reason-aware, pre-flush snapshot; the current `after-render`/context-refresh
  behaviour is defect `PLACEMENT-SKIP-STILL-RENDERS`, owner ruling 2026-12-07), **S8**
  (warning scoping has no union analogue), the **value-record question** (does "providers render
  whether or not they have a target" retire the C2/C3 residual drop entirely?), the downstream
  "pays twice" ambiguity (the battery has no downstream loop), and the owner's
  semantic/determinism ruling (`docs/pending.md` `PASS-2-BOUND-CHOICE`). This
  addendum supplies cost evidence only; it does not rule.

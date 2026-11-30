# Modularity Handoff Gate (`handoffs-review-12`) — `AN-2` (handler persistence: `serializeNode` emits no `handlers`; reverse emits source)

**Status:** **`(a)` KEEP + DECLARE — ACCEPT NOW** (widened from `docs/` to the *shipped* surface; LANDED 2026-11-30, `X.X.Y` = 0.6.1 class). **`(b)` EMIT A KEY FOR HOST-INJECTED LAYERS — REJECT AS WRITTEN.** **`(c)` EMIT NOTHING FOR THAT CLASS + DECLARE — REJECT THE CLASS CLAIM;** its declaration half folds into (a).
**`AN-2` disposition:** **(i) a legitimate shipped-doc gap** — the 0.6.0 tarball ships `dist/` only, so `serialize.d.ts` + `README.md` are the whole contract a caller sees and both were silent — **plus (ii) a duplicate of the already-booked `pending.md` Q4** for its reverse half. **Not (iii):** no new design gate. Q4, R-6 and H-2 are existing records; their status is unchanged by this verdict.

**Gate provenance.** AGENTS.md item 9 three-agent gate, 2026-11-30: step 1 (validity) and step 2 (critique) ran independently, read-only; step 3 (change-analysis) synthesised both. All three are read-only; this file and the declaration patch are the artifacts. Sources: the handoff; `docs/specs/handoffs-review-11.md`; `docs/pending.md`; `docs/specs/serialize.md`; `docs/specs/translate.md`; the measured 0.6.0 surface (`origin/main` `507de3d` + the published tarball, 103 entries: `dist/**`, `package.json`, `README.md`, `LICENSE` — **no `docs/`**).

**Anchor discipline.** Repo line numbers are the 0.6.0 source; `dist/` offsets are the published tarball. Anything not re-read is marked `UNVERIFIED:`.

---

## 1. What the handoff asks

One answer to *"when a document is written and read back, what does a node's behaviour mean?"*: (a) keep the serializer behaviour-free + declare it; (b) emit a `handlers` key for host-injected layers with a declared closure spelling; (c) emit nothing *for that class* + declare that authored handlers round-trip and injected ones never do. Acceptance is "declared and measured", not a chosen answer (§6). The host's own §7 concedes no row of its tree goes red on any answer.

## 2. Premises corrected

| # | Premise | Verdict | Ground |
|---|---|---|---|
| A-1 | *"not declared where a caller can read it"* (§5, §8) | **PARTLY FALSE.** Declared at repo level; **the shipped surface is the gap.** | `serialize.md:33` (SER-H8), restated `:174-180`, `:203`; `handlers.md` §4/§6; `translate.md:283` + TR-H4; `designing-pages.md` §5.3/§8. Tarball: `package.json` `files:["dist"]`, 103 entries, no `docs/`; `dist/core/serialize.d.ts` `RenderNodeState` had no `handlers` and no comment. |
| A-2 | *"reverseTranslate … emits `handlers`"* at `translate.js:1143-1180` | **MISATTRIBUTED.** That is `nodeToLegacy`'s emission (dist `:1177`); `reverseTranslate` starts dist `:1315`. `serializeNode` ends dist `:125`, not `:133`. | `translate.ts` (`nodeToLegacy` / `reverseTranslate`); `serialize.ts` (`serializeNode`). |
| A-3 | *"the DOCUMENT format admits both spellings"* (§2) | **FALSE.** Only the legacy envelope admits a string body (`translate.ts` `baseFrom`). The serialized doc has no behaviour slot at all. | `translate.ts` handler admission; `serialize.ts` `serializeNode`. |
| A-4 | *"an `originLayer` node is reverse-excluded outright"* (§2, §7) | **IMPRECISE.** The exclusion is a **child-ref filter with a `preserveByReversal` override** (Feature 4); only `runtimeMinted` is unconditional. | `translate.ts` ORIGIN-OWNER filter; decisions.md PRESERVE-BY-REVERSAL. |
| A-5 | *"(c) authored handlers are structure-adjacent and DO round-trip"* | **FALSE.** Authored handlers do not round-trip through the serialized format (no member); they round-trip only through the legacy direction. The authored/injected split exists **only in reverse**. | `serialize.ts`; `translate.ts` `nodeToLegacy` (one flattened array, no provenance). |
| A-6 | *"the same reading its children filter takes"* (§5) | **FALSE.** `serializeNode` has **no origin filter on the node itself**; only the child *refs* are filtered. | `serialize.ts`; serialize.md ADVERSARIAL-S4 residual. |
| A-7 | *"a `loadEnvelope` … re-loads a graph that renders and dispatches nothing"* (§3) | **IMPRECISE.** It renders; dispatch finds no bodies. And the 0.6.0 `handler-body-missing` warn is **translate-time only** — this route never runs translate, so it is **silent here**. | `serialize.ts` `parseNodeState`; `node.ts` seed; defects.md HANDLER-BODYLESS-SILENT-DEAD residual (iv). |

## 3. Feasibility per item

| Item | Verdict | Why |
|---|---|---|
| **(a)** | **ACCEPT NOW — LANDED** | Docs-only; the doc comments survive `tsc -p tsconfig.build.json` (verified: `dist/core/serialize.d.ts` now carries them). Under-scoped as filed: it must land in `src/` + `README.md`, because `docs/` is not shipped. |
| **(b)** | **REJECT** | Emit is trivial; **load is not.** `parseNodeState` reads a closed key set, so a shipped `handlers` key is silently ignored while `node.ts` would seed `data.handlers` verbatim → strings seed the base, dispatch skips them (`handlers.ts`), and emit still publishes `on:<event>` — the `HANDLER-BODYLESS-SILENT-DEAD` class re-manufactured on every condense→replay, with no warn (the warn is translate-side). The alternative (instantiate at seed) makes `loadState` an eval boundary inside undo/replay. Name-resolution needs a registry that does not exist and would fork D2 (R-6's parked constraint set). `_restoreBase` re-seeds via `loadState` + `new Node`, never translate — so the condense base (`SerializedRenderDoc`, JOURNAL-CONDENSING D2/D9) inherits every one of these. |
| **(c)** | **REJECT THE CLAIM, keep the declaration** | Both class statements are false (A-5). The serializer cannot draw the boundary (no member for any class), and reverse flattens base + non-seam layers into one array with no provenance. Suppressing host closures there would break REVERSE-OF-CLEAR. **Reverse-side option (c) is `pending.md` Q4's (c), not this one.** |

**The smallest correct answer** (now the shipped declaration): *A `SerializedRenderDoc` carries structure only: no node state carries `handlers` — no body, name or source — for any handler class, and an injected `handlers` key is ignored, never seeded. A restore yields a graph whose behaviour the host re-supplies in-process by name (`state-slice targetProp:'handlers'`, `layer-apply`, or the pre-mount `addLayer` seam). Behaviour round-trip is a property of the LEGACY reverse direction alone (TR-H4).*

## 4. Landing set — LANDED 2026-11-30

**Version class: `0.6.1` (`X.X.Y`)** — no type, runtime or declaration-shape change; comments + prose only (`VERSIONING-SCHEME`). `package.json`/`package-lock.json` were bumped to **0.6.1** in the release-prep pass (2026-11-30); the tag, the release commit and the publish are the cut (`docs/releases.md` 0.6.1 line, `docs/decisions.md` `RELEASE-0.6.1`).

1. `src/core/serialize.ts` — docblock on `RenderNodeState`, on `serializeNode`, and on `parseNodeState` (unknown members, including `handlers`, ignored/never seeded).
2. `README.md` — the "Serialized document" row (`node → JSON → parse → re-seed`, structure only) + the declaration paragraph under the table. The **only** prose 0.6.0 ships.
3. `docs/specs/serialize.md` — §1 declaration + the §4 `Handlers stay runtime-only` bullet, naming TR-H4 as the declared contrast.
4. `docs/specs/translate.md` — TR-H4 prefixed **LEGACY DIRECTION ONLY**.
5. `docs/decisions.md` — new ACTIVE row **`SERIALIZED-DOC-CARRIES-NO-BEHAVIOUR`** (points at SER-H8 + TR-H4; restates nothing beyond the declaration).
6. `docs/skills/designing-pages.md` — §8 bullet is now the declaration; §11 coverage row added (AGENTS item 3).
7. `docs/pending.md` — Q4 row annotated **UNCHANGED**; records that AN-2's serializer-side (b)/(c) are not options under it.
8. `tests/unit/serialized-doc-structure-only.test.ts` — the confirmation pin SD-1…SD-5 (SD-1 no `handlers` member for any class; SD-2 no body source in the JSON; SD-3 injected key ignored and dispatch `[]`; SD-4 reverse source emission; SD-5 native body omitted + `handler-body-missing` on re-translate). **CONFIRMATION, not a red set** (the AC-21 precedent): the behaviour is 0.6.0's; SD-3 is the arm that goes red if a carriage ever lands without amending the declaration.
9. Rebuilt `dist/`; `dist/core/serialize.d.ts` verified to carry the comments. The tarball still contains no `docs/` entry.

**EVIDENCE (measured 2026-11-30, node v26.3.0).** `npm run build` clean; `npm run typecheck` clean;
`npm test` **phase A 1513 passed / 9 skipped (93 files) + phase B 14/14**; `npm run demo:smoke`
**SMOKE OK** (48 banners; `[frs-9a:growth]` pass2-ratio **8.93×** against its 10× bound, margin
1.12×; derived pins **1.01/1.01/1.17** and **1.66/0.84/0.75** against 2.5×); `npm pack --dry-run`
**103 entries** — `dist/**` + `LICENSE`/`README.md`/`package.json`, **0 `docs/` entries** — and
`dist/core/serialize.d.ts` carries the docblock. **Honest note on one earlier run:** while the host
was loaded (load avg ≈4; Steam/desktop processes), the same `npm test` tripped the repo's documented
load-coupled guards — `render.test.ts` **ORD-P1** (22.17 vs a `small × 8` bound of 20.86 ms) and the
phase-B **FRS-9c/9h/9d** measurement cases (live pass2-ratio 10.57×, print-window 9.90 vs a ≥10 floor).
ORD-P1 passed in isolation and the full suite went **fully green on the quiet re-run recorded above**;
none of these can be caused by this patch (no executable statement changed — comments + prose only).
Recorded so the reading is not mistaken for a regression.

**TDD note (AGENTS item 8):** tests were written and run BEFORE the declaration edits: 5/5 green on first run. This is stated as a confirmation pin, not a red→green cycle — there is no implementation to make red. The pin's job is to keep the declaration honest.

## 5. Costs / benefits

(a): ~30 lines of comments/prose + one test file; closes the only ambiguity a consumer can actually hit (shipped `.d.ts`/README silent) and retires the apparent contradiction. (b): a restore-time eval boundary **or** a manufactured dead-listener class, a condense-base amendment, a new registry forking D2, plus unbuilt load warnings — for **zero** benefit to the only named consumer, whose graph is an in-process envelope never persisted (§7; `docs/handoffs-answer-modularity-2026-11-23.md` §1). (c): requires reverse changes that break REVERSE-OF-CLEAR, to declare a boundary the serializer cannot draw.

## 6. Must not break (verified by the trio)

TR-H4 reverse source emission and reverse-of-clear (`tests/unit/reverse.test.ts`); the emit's `on:<event>` for string-event handlers; the unknown-key tolerance at load (turning the silent ignore into a throw would reject documents that restore today); the condense base's SER-H8 inheritance; the derived-fork pins / growth guard.

## 7. What the downstream does on receipt

`AN-2` closes as **ANSWERED-BY-DECLARATION**, not by a code change. Its §7 sweep condition ("*if reverse emission ever carries handlers*") is **already satisfied and therefore vacuous** — the reverse has always emitted handlers; rewrite it as: *the serialized route is structure-only by contract (`provident-ssr` 0.6.1), the legacy reverse is the only behaviour-bearing direction, and nothing upstream can make a serialized document carry a closure — so `D-317`'s refusal is not re-weighable and the authored-document route stays cheaper.* Its §8 D-5 "proposed fix shape" becomes **(a)**, with the symptom cell's reverse clause marked as the pinned legacy contract (TR-H4), **not** an inconsistency to resolve. Its `OWED-14` exposure shrinks to Q4 alone — still open upstream (`pending.md`), reverse-side only; no row of their tree goes red either way.

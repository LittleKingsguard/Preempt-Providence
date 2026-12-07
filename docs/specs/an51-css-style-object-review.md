# `AN-51` gate review — the managed `css.style` OBJECT write (downstream defect report, 2026-12-01)

**Status: PROCEED — AS RESHAPED. The defect is CONFIRMED by measurement; the report's diagnosis
and its scope are both WRONG, and NONE of its three candidate shapes should ship as written.**
Shape `(d)` — normalise at the **css STATE boundary** (`Node.compileLocal`'s css merge) with one
total shared helper — satisfies the report's own acceptance criterion, keeps the recorded
adapter contract (`docs/specs/adapters.md:221`/`:395`), and is the only candidate that fixes the
CLASS rather than the reported instance.

**✎ STATUS UPDATE 2026-12-01 — IMPLEMENTED; IN `0.6.2` (TAGGED, PUBLISH OWED) (`X.X.Y`). ✎ 2026-12-06: 0.6.2 is PUBLISHED — registry `time` `2026-12-01T20:28:00.992Z`, `dist.shasum = 47c22c2c…`; the earlier EOTP/"PUBLISH OWED" note is superseded.**
The verdict below stands unchanged; the `(d)` contract in §5 shipped as recorded (the sites, the red set
and the residuals are in the **`## ✎ LANDED 2026-12-01`** block at the END of this file, and the
independent landing review's findings are closed in the **`## ✎ LANDING-REVIEW CLOSURE`** block after
it). Read those blocks for what the engine now does; §§1–11 are the gate record that produced it.
**Version honesty (updated at the 2026-12-01 release cut):** `package.json` is `0.6.2`, the release
commit is tagged **`v0.6.2`**, and `docs/releases.md` carries the 0.6.2 row — but the version is
**TAGGED, NOT PUBLISHED: the publish is OWED** (the maintainer's npm session is dead — `npm whoami`
stopped at `EOTP` (write-2FA) on 2026-12-01). Do not read any "shipped"/"released" wording in the historical blocks
as a published fact until the row's registry cells say PUBLISHED.

**Gate run:** AGENTS.md item 9, three sequential read-only sub-agents (validity → critique →
change-analysis), 2026-12-01. **Proposal under review:**
`Provident-Electron/strata/records/an51-ssr-css-style-object-handoff-2026-12-01.md` (filed TO this
package by the downstream `modularity` unit; its own rows `D-203` (host measurement in a real
Electron DOM) and `D-19` (the replica's workaround), both downstream facts — `D-5`: a package
finding is recorded, never patched). **Evidence class:** the downstream symptom is a real
measured DOM reading; every claim below was re-derived in THIS tree and re-measured against a
fresh `npm run build` of `0.6.1` (`7b04f3e`), probes `/tmp/opencode/an51-*.mjs`.

**✎ AT GATE TIME (HISTORICAL — superseded by the LANDED block at the end):** nothing was implemented
by this record; no `src/**`, `tests/**` or spec behaviour changed; the only edits were this record
plus the tracker rows named in §9. The red set (§7) was the next unit's work and was owed BEFORE
any implementation (item 8). It has since been written and run (R1–R14 at landing, 18 cases;
R15–R17 added by the landing-review closure, 25 cases in total) and the `(d)`
implementation landed — see the END block.

---

## 1. What the proposal asks

A node's `css.style` must mean ONE thing. The report says two routes disagree: the DOCUMENT route
serialises an object into CSS text, the MANAGED MUTATION route (`state-slice`/`layer-apply`) lands
the object raw — where the DOM adapter turns it into JSON inside `cssText`, which the CSSOM
refuses **whole**. The write answers `applied`; the attribute ends up empty; the computed style
does not move.

**Its acceptance bar (carried forward verbatim — this is the right bar):** an object write through
the managed route and the same object authored in a document produce the **same attribute and the
same computed style**; a string is byte-identical on both routes; SSR carries the declarations;
an invalid value, if refused, is a **value naming its subject**, never a silent `applied`.

**Its candidates:** `(a)` serialise in `applySlice` (its preference); `(b)` serialise in the
adapter's `css:style` arm; `(c)` refuse the object by name at the managed boundary.

## 2. Factual verdict

| Claim | Verdict | Evidence (this tree) |
|---|---|---|
| The symptom: object write answers `applied`, attribute empty, computed style unmoved | **CONFIRMED** | measured (§3); DOM hands `cssText` the JSON text, which the CSSOM discards as one invalid declaration block (the report's `D-203` browser reading; reproduced at the adapter boundary here) |
| §2's five anchors are real code | **CONFIRMED** | `legacy-handlers.ts:140-146` (`cssValue`), `:158-161` (`mutationFrom`), `node.ts:1630-1633` (`applySlice` css branch), `adapters.ts:236-237` (DOM), `render-helpers.ts:82-85` (`bakeValue`) |
| §5 "the managed route is the **only** one that can hand it an object" | **REFUTED (twice over)** | (i) other writers land objects: `new Node({css:{style:{…}}})` (`node.ts:535`/`:532`), `clone()` (`:892`/`:897`), `loadState` seeds (`serialize.ts:323-325`), `layer-apply`/`rows-mint` mints (`ops.ts:186`), the emit-time seam `'type'` arm (`render-helpers.ts:1108-1112`); (ii) even the managed surface is SPLIT — `receiveNextState` normalises through `cssValue` and is pinned green (`tests/unit/legacy-bridge.test.ts:300`), only the direct `state-slice` arm does not |
| The diagnosis ("the managed route is the only one with no serialiser") | **REFUTED** | the real mechanism is a **missing state-boundary invariant**: exactly ONE normaliser exists (`translate`), so every non-translate writer of `css.style` lands an object |
| `(b)` is "one site, both routes" | **REFUTED** | the SSR adapter has **no** `css:style` arm at all — it falls through the generic escaped-attribute else (`adapters.ts:487-497`, `escapeAttr` `:420-426`). `(b)` is two arms, on top of a DOM/SSR divergence that already exists |
| SSR is unaffected and only the DOM stringifies | **REFUTED** | measured: SSR emits `style="{&quot;display&quot;:&quot;none&quot;,&quot;height&quot;:&quot;40px&quot;}"` — invalid, and ignored by any browser |
| Report's acceptance criterion | **CONFIRMED** | the only part carried forward unchanged |
| `layer-apply` "if it shares the branch" | **RESOLVED — it does not** | `layerApply` (`ops.ts:170-199`) applies no css; its node data reaches state through `new Node` (`:186`). The hedge was unnecessary and, as written, would have left that path unfixed |
| `get_rendered_html` / `ssrHtml` (the acceptance's named surfaces) | **DO NOT EXIST in this package** | package equivalents: `SSRFragmentAdapter.toString()` / `MarkdownAdapter.toString()` (`src/core/adapters.ts:568`, `:759`), driven by `emitElements`/`applyOps` |

## 3. Measurement (this tree, `0.6.1` @ `7b04f3e`, fresh build)

| Case | Observed |
|---|---|
| `translateLegacy({template:{root:{type:'div',css:{style:{display:'block'}}}}})` → `node.css.style` | `"display: block;"` (string) |
| `state-slice` OBJECT write `{display:'none',height:'40px'}` | status **`applied`**; `node.css.style`, the compiled state and `minimalFromState` all hold the **raw object**; the slice layer holds it raw |
| the same write as CSS TEXT | status `applied`; text on node, compiled state, emit and SSR |
| DOM adapter receives an object | `el.style.cssText = '{"display":"none","height":"40px"}'` |
| SSR adapter receives an object | `style="{&quot;display&quot;:&quot;none&quot;,&quot;height&quot;:&quot;40px&quot;}"` |
| `new Node({css:{style:{display:'block'}}})` (direct construction) | the object survives — translate is not the only authoring path |
| `serializeNode` of an object-styled node | `css: {}` — the style is **dropped silently** |
| `getNodeView(...).css.style` on a text-styled node | an **object** (`parseStyle` on read, `legacy-handlers.ts:198-201`) — so a handler that reads and writes it back produces an object write |

**Two consequences the report misses, both stronger than the reported symptom:**
1. **Persistence loss.** `cssState` carries style only `if (typeof css.style === 'string')`
   (`serialize.ts:125`), so a managed object write is absent from `serializeNode` AND from the
   condense base snapshot — the style is lost across save/load and condense+replay, while
   `loadState` happily re-seeds an object from a crafted doc (`:323-325`).
2. **The likely real-world path is self-inflicted.** `NodeView.css` returns an object; a
   read-modify-write handler round-trips it into an object write. The downstream's own workaround
   (a string) is the only reason it does not hit this everywhere.

## 4. Feasibility verdict per candidate shape

| Shape | Verdict | Why |
|---|---|---|
| **`(a)` serialise in `applySlice`** | **REJECT as written** (its *kernel* is right) | Wrong boundary: `layer-apply`/`rows-mint` mint, `clone()` pushes layers directly (it does NOT call `addLayer` — verified), `loadState` seeds, and the seam arm never pass through it. It also **adds a throw at the managed boundary**: `serializeStyle` calls `String(v)` (`translate.ts:279`), `String(Object.create(null))` throws `TypeError` (measured), `applySlice` has no `try` (`node.ts:1609-1652`) and `Supervisor.apply`'s catch converts only coded `Error`s (`supervisor.ts:2012-2016`) — a bare TypeError would **escape `apply()`**, where today the same value lands harmlessly. Kernel kept: the state/layer holds TEXT. |
| **`(b)` serialise in the adapter** | **REJECT** | Contradicts three recorded rows — `translate.md:276` ("The raw object must never flow to the adapters"), `adapters.md:221`/`:395` ("values arriving here are ALWAYS strings … a translate-side defect") — makes the sink a normaliser (against the pure-consumer pin), needs two arms (SSR has none), and leaves node state + persistence wrong. Kernel kept: a **non-normalising fail-loud guard** at the sink. |
| **`(c)` refuse the object by name** | **REJECT as the fix** | Fixes no rendering; asymmetric with `receiveNextState`, which accepts objects and is pinned; leaves the constructor/clone/loadState/seam paths emitting JSON. Kernel kept: a **named rejection for values no serialiser can represent**. |
| **`(d)` normalise at the css STATE boundary** | **RECOMMENDED** | The only shape that covers every writer, preserves the adapter contract, and fixes persistence for free. |

## 5. Recommended shape — `(d)`, the contract in precise sentences

1. **The invariant.** `node.css.style` (i.e. `CompiledState.css.style`) is **always CSS text**
   (or absent). This is already the contract for translate (`translate.md:660`), for
   `receiveNextState` (`legacy-handlers.ts:140`) and for the serialized-load path — it is simply
   not enforced.
2. **The single enforcement point.** `Node.compileLocal`'s css merge (`node.ts:1076-1090`) — the
   **sole writer** of `pass1` (`node.ts:1130`), hence of `node.css`. Every writer crosses it: the
   constructor seed (`:532`), `addLayer` (`:741`), `applySlice` (`:1618-1632`), `layer-apply` /
   `rows-mint` (`ops.ts:186`), `clone` (`:892-901`, which pushes layers directly and would be
   MISSED by an `addLayer`-only site), `removeLayer`, and every `loadState` consumer.
3. **The declared domain of `css.style`** is `string | plain object of string|number members`.
   A string passes through unchanged (idempotent). A plain object serialises via the shared
   `serializeStyle`. `null`, arrays, functions, symbols, nested objects and non-plain-prototype
   objects are **unrepresentable** → deterministic empty text + a warn naming the node and the
   offending keys (`css-style-value-invalid`), **never a throw** (the managed channel's
   containment rule).
4. **One helper, cycle-free.** Move `kebabKey`/`serializeStyle`/`parseStyle` to a leaf
   `src/core/style.ts`; `translate.ts` re-exports so the public surface (`index.ts:10`) is
   unchanged. `node.ts` then imports a leaf — it adds no edge to the existing
   `node → legacy-handlers → translate → node` value cycle.
5. **The emit-time seam `'type'` arm** (`render-helpers.ts:1108-1112`) is the only site outside
   node state: `nestedRoot.css` is compiled (covered by 2), but the `nested.css` **payload
   fallback** must pass through the same helper before `cprops['css:'+k]`.
6. **Persistence follows for free** (the state is text, so `serialize.ts:125` stops dropping).
   The gate stays as belt-and-braces.
7. **`parseStyle` must preserve custom properties** (`--x` stays `--x`). This is required, not
   cosmetic: `NodeView.css` is the read side of the read-modify-write path, and today it turns
   `--x` into `X` (`translate.ts:261`'s `camelKey`), which re-serialises as `-x: …`.
8. **The adapters stay pure consumers.** Optionally one deterministic warn if an object still
   reaches `css:style` (a contract violation, never normalisation there).

**What `(d)` does NOT do — stated so nobody reads it as broader:** it does not make
`serializeStyle`→`parseStyle` lossless (values containing `;` outside `url()`, `msTransition`, and
`[object Object]` for nested values remain lossy — all ALREADY true for authored objects by D3/F7,
and unchanged here); it does not define `mode` semantics for `css.*` (today `mode` is IGNORED for
every `css.<key>` — an `append` silently replaces, `node.ts:1630-1633`); it does not touch
`css.classes`/`css.id` (their object forms produce nonsense tokens, not destructive output).

## 6. Costs, benefits, risks

**Cost (corrected 2026-12-01 — L1 of the landing review):** one leaf module + a move with
re-exports; the `compileLocal` guard; the five emit-side payload arms; a `parseStyle` branch. The
hot path is **a `typeof` per NON-STRING `css.style` only** (the boundary reads `css.style` and
leaves a string untouched), and a **style object held in `base`/a layer is re-serialised on EVERY
compile** — bounded, per-compile work, and only for object-authored styles (the landing review's
micro-benchmark — 2000 nodes × 5 compiles — measured ≈+30% for the object-authored case; the compile
is cheap per node, so this is not a hot-path blow-up, and no memoisation was added because a
source-identity cache would introduce an invalidation hazard for in-place layer edits).

**Benefit:** one invariant instead of two normalisers; SSR stops emitting `style="{json}"`; the
persistence/condense loss stops; the report's acceptance criterion is met on BOTH adapters; the
recorded adapter contract is preserved rather than contradicted.

**Risks, each with its disposition:**
| Risk | Disposition |
|---|---|
| The LAYER keeps the raw object while `node.css` holds text (layer truth ≠ state truth) | **Declared** — the same trade shape `(b)` was criticised for, accepted here because the state is the published datum and the layer is internal. Pin it. |
| `parseStyle`'s custom-property fix touches `nodeToLegacy` output (F7) | The round trip is value-equivalent for every non-`--x` input; pin `--x` preservation as a new case rather than retracting F7. |
| An empty-object write `{}` becomes `''` and therefore EMPTY-OWNER-hide-eligible (`render-helpers.ts:1489`, `:1520`) | **Harmonisation**: authored `{}` already behaves this way. Pin it (R10) and declare it; it moves a BROKEN case (object = "has authored style") onto the authored behaviour. |
| `journal-undo` 4b pins the behaviour under repair | It must MOVE (not be weakened) — see §7. |
| A `node.css.style` object ceasing to be observable after a managed write | This is the documented contract (`translate.md:660`); no `===`-identity consumer exists (the only gates are `=== undefined` / `=== ''`), and `serializeStyle` is deterministic so `diffMinimal` sees stable strings. |

## 7. Red set (tests FIRST — item 8; owed before implementation)

File `tests/unit/css-style-boundary.test.ts` (+ the one move):

| Case | Asserts |
|---|---|
| **R1** managed object write | `node.css.style === 'display: none; height: 40px;'` (not the object) |
| **R2** DOM | the attribute text equals R1 — not empty, not JSON |
| **R3** SSR | the `style="…"` text equals R1; no `&quot;{` |
| **R4** authored object ≡ R1 | byte-identical attribute AND compiled state |
| **R5** string write | byte-identical on both routes (the downstream's lawful spelling) |
| **R6** persistence | `serializeNode` carries the style text; `loadState`→`new Node` round-trips it |
| **R7** `clone()` of an object-written node | text + identical emit (the case an `addLayer`-only site would miss) |
| **R8** `layer-apply`-minted node with an object style | text |
| **R9** seam payload-fallback object style | text — **✎ as landed it drives the TOP-LEVEL SED-1 `def.css` arm (`:1384`); the NESTED `:1131` arm is pinned by R15d (M2)** |
| **R10** `{}` | `''` + EMPTY-OWNER hides the container |
| **R11** `receiveNextState` object write (B4) | unchanged, still green |
| **R12** NodeView read-modify-write | idempotent; `--x` preserved |
| **R13** unrepresentable values (`null`, array, function, `Object.create(null)`) | a NAMED refusal or a deterministic `''` + warn — **never an escaped TypeError** |
| **R14** controls | authored string/object, `css.classes`, undo/redo, condense/replay, the fork-stress smoke pins stay green |

**The one shipped test that MOVES:** `tests/unit/journal-undo.test.ts:101-116` (4b — the post-landing
case is `:102-124`) asserts
`root.css.style.color === 'blue'` (object landing) and undo → the authored object. Re-point it to
`expect(root.css.style).toBe('color: blue;')` / undo → `'color: red;'`, and ADD a
`getNodeView(...).css.style` assertion so the read-side object contract stays covered. **The
retraction is recorded here and in the defect row — never slipped in.**

## 8. Semver

**Patch (`X.X.Y` — cut as `0.6.2`; TAGGED, PUBLISH OWED) plus ONE decision row.** Nothing published is retracted:
`translate.md:660` already declares the compiled state holds the serialized form, so a managed
object write landing an object was always a contract violation, and `getNodeView` is unchanged.
The `{}`→hidden move takes a broken case onto the authored behaviour. The only new vocabulary is
the invalid-value code — additive to `ApplyErrorCode`, replacing a silent `applied` (or an escaped
TypeError), i.e. a containment fix. **If the owner prefers strictness, split item 3's rejection
half into its own `X.Y.X` decision and ship the normaliser + persistence + seam + `parseStyle` as
the patch.**

## 9. Doc and tracker work this record carries (and what a landing still owes)

**Landed in this pass:** this record; `docs/defects.md` row `CSS-STYLE-OBJECT-STATE-BOUNDARY`;
`docs/next-steps.md` queue entry; `docs/pending.md` owner questions; the stale D3 rows in
`docs/specs/adapters.md` (`:221`, `:395`, `:709`) annotated — they claim the adapter `String(val)`s
an object into `[object Object]`, which has been false since NP5/NP9's `bakeValue` (`translate.md`
`:543`); shipped code emits JSON, and that divergence is exactly why AN-51's symptom is an EMPTY
attribute rather than the visible `[object Object]` the doc promised.

**A landing must also update (✎ ALL DONE 2026-12-01 — see the LANDED block at the end):**
`docs/specs/translate.md` D3 (`:276`) + TR-H12 (`:660`) + NP5 (`:543`); `docs/decisions.md` D3
(`:76`) — extended to "normalised at the STATE boundary, translate is one early writer, the
adapters never normalise" (a NEW `CSS-STYLE-STATE-BOUNDARY` row carries the contract);
`docs/skills/designing-pages.md` `:746`, `:769`, `:879` (the author-facing sentence "serialized at
translate" — now "either spelling, and the same"); `docs/specs/adapters.md` DOM-H30 (`:709`)
rewritten as a TESTED boundary pin + a new FRG row (`FRG-H30`) for the escaped-JSON behaviour.

## 10. Open questions for the owner (these gate implementation)

1. **Declared domain** — is `css.style` `string | object`, with the object NORMALISED at the
   state boundary (recommended), or REJECTABLE there?
2. **`{}`** — does an empty object count as authored style for EMPTY-OWNER after the fix?
   (Recommend yes: it becomes `''`, matching authored `{}`.)
3. **Custom properties** — are `--x` keys in the declared domain? (Recommend yes: this is what
   forces the `parseStyle` fix; without it the READ side silently corrupts a correct write.)
4. **Rejection semantics** — for unrepresentable values, warn + land `''` (patch), or reject the
   op with a named code (needs its own `X.Y.X` row)? Either way: never an escaped TypeError.
5. **The layer** — may it keep the raw object after the fix (state truth = text)? (Recommend yes,
   declared.)
6. **`mode` for `css.*`** — should an `append` on `css.style` mean something before a normaliser
   defines it, or keep silently replacing? (Separate ticket; not part of this fix.)

## 11. What the downstream should be told

- The **text spelling is lawful** under every outcome (it works on both routes today) — the
  workaround stays valid; nothing the downstream does needs to change.
- The report's **symptom is confirmed**, its **scope is not**: `D-203` is one instance of a class
  that also reaches `new Node`, `clone`, `loadState`, `layer-apply`/`rows-mint` and the seam
  payload.
- Its **preference `(a)` would not fix its own reproduction** if the object arrived through any of
  those paths, and its **`(b)` would need two adapter arms**, not one.
- The package-level equivalent of `get_rendered_html`/`ssrHtml` is `SSRFragmentAdapter.toString()`.
- On receipt of the fix, the downstream guide's string-only sentence is re-grained to "either, and
  the same" — the report's own §7 plan stands.

---

## ✎ LANDED 2026-12-01 — `(d)` implemented; cut as `provident-ssr@0.6.2` (`X.X.Y` patch) — TAGGED, PUBLISH OWED

> **Version status (2026-12-01 release cut):** `package.json` is `0.6.2` and `docs/releases.md` carries
> the 0.6.2 row with the tag, the release commit and the date. The version is **TAGGED, NOT PUBLISHED —
> the publish is OWED** (auth is GREEN; the publish stopped at `EOTP` (2FA auth-and-writes) on 2026-12-01). This block records what the
> TREE does; the registry cells are the owner's landing duty (AGENTS.md item 12).

**The §5 contract is implemented as recorded.** `node.css.style` (hence `CompiledState.css.style`) is now
always CSS text (or absent); translate is one **early** writer, not the only normaliser. The
adapter contract (§5.8) is preserved: both adapters stay pure consumers and still JSON-bake a raw
object as a **contract violation** (`bakeValue`), they never normalise.

### What is implemented (the sites)

The class is **the state boundary + FIVE emit-side payload fallbacks + the deleted legacy
pre-serialisers** — nine entries below, but the count that matters for the invariant is
**one enforcement point, five emit arms, zero secondary normalisers**.

| # | Site | What it does |
|---|---|---|
| 1 | **`src/core/style.ts` (NEW leaf)** | Holds `kebabKey` / `serializeStyle` / `parseStyle` **moved from `translate.ts` WITH the `--` guards added at site 5** (NOT verbatim — see L2 of the landing review), which re-exports them so `src/index.ts:10` is unchanged, plus the **total** `normalizeStyleValue(value, nodeId)`. It imports nothing, so `node.ts` gains no edge to the `node → legacy-handlers → translate → node` value cycle. |
| 2 | **`src/core/node.ts:1141-1143`** — `Node.compileLocal`'s css merge | **THE SINGLE ENFORCEMENT POINT.** `compileLocal` is the sole writer of `pass1`, so this one site covers every writer: the constructor seed, `addLayer`, `applySlice` (`node.ts:1644-1646`), `layer-apply`/`rows-mint` mints, `clone()`, `removeLayer`, and every `loadState` consumer. A string is untouched (idempotent); a plain object serialises; an unrepresentable value lands `''` + a named warn, never a throw. |
| 3 | **`src/core/render-helpers.ts:1131`** (was `:1121`) — seam `'type'` nested payload fallback | `nestedRoot.css` is compiled (already text); the `nested.css` **payload** fallback is normalised here through the same helper. Pinned by **R15d** (the asymmetric-registry case — see M2). |
| 4 | **`src/core/render-helpers.ts:1384`** (was `:1374`) — SED-1 shell-collapse payload fallback | `defRootProto.css` is compiled; the `def.css` payload fallback is normalised here. Pinned by **R9** (which drives THIS arm, not `:1131` — see M2). |
| 5 | **`src/core/style.ts`** — `parseStyle` / `kebabKey` | `parseStyle` PRESERVES `--x` custom properties (returns them verbatim instead of `camelKey`-ing `--x` to `X`), and `kebabKey` guards `--` on the write side (symmetric, but **`kebabKey('--x')` already returned `'--x'` before this fix** — the `-x` corruption came from the READ side, `camelKey`). This is the read-modify-write path `getNodeView().css.style` → write. |
| 6 | **`src/core/render-helpers.ts:973-983`** — def-ROOT payload fallback | `emitDefRootElement` reads `rootProto?.css ?? def.css`; the `def.css` payload arm is normalised (a foreign/multi-graph scope, where no def-root prototype is registered). **Landing-review M1.** Pinned by **R15a**. |
| 7 | **`src/core/render-helpers.ts:1072-1077`** — def-CHILD payload fallback | `emitDefChildTree` reads `proto?.css ?? spec.css`; the `spec.css` payload arm is normalised. **M1.** Pinned by **R15b**. |
| 8 | **`src/core/render-helpers.ts:1480-1485`** — path-emit payload fallback | the re-typing/synthetic-child branch reads `childNode?.css ?? spec.css`; the `spec.css` payload arm is normalised (the documented DFC-F1/F1b raw-state emit with NO node map). **M1.** Pinned by **R15c**. |
| 9 | **`src/core/legacy-handlers.ts`** — the legacy bridge | **BOTH divergent secondary normalisers DELETED** (M4): `cssValue`'s `serializeStyle` (the `receiveNextState` pre-serialiser that could throw a bare TypeError before state landed) and `nodeDataFrom`'s style re-serialisation (the children payload — `layer-apply` mints through `new Node`, so the state boundary covers it). `mutationFrom` lands the raw value; the slice layer may hold the object; the boundary is the ONLY normaliser. Pinned by **R17a/R17b**; `legacy-bridge.test.ts` B4 stays green unchanged. |

**Declared domain:** `string | plain object of string|number|boolean` members. A string is returned
UNCHANGED (never re-serialised); an object serialises via `serializeStyle` (`{}` → `''`).
**Unrepresentable values** (`null`, arrays, numbers, functions, symbols, nested objects,
`null`-prototype objects, throwing `toString`/getters) land `''` plus ONE
`css-style-value-invalid` `console.warn` naming the node and the offending keys, deduped
module-level per `(code, nodeId, keys)` — **never a throw**. **The slice LAYER may still hold the raw
object; `node.css` (state) always holds text** (the declared layer/state split, §5 risk row).

### Red-set outcome

`tests/unit/css-style-boundary.test.ts` — **R1–R17, 25 cases, all green.** The landing pass wrote
R1–R14 (18 cases; R14 is the five-part green-controls block: authored string, authored object,
`css.classes` untouched, undo/redo, condense+replay); the **landing-review closure** added R15a–d
(the emit-time payload fallbacks: def-root `:973`, def-child `:1072`, path-emit `:1480`, and the
nested seam `:1131`), R16a (the invalid-value warn dedup across ~20 compiles, naming the offending
key) and R17a/b (the throwing-accessor containment and the NodeView children payload). The one
shipped test that MOVED, not weakened:
`tests/unit/journal-undo.test.ts` **4b** was re-pointed from the object landing to
`root.css.style === 'color: blue;'` / undo `'color: red;'`, **and** an added
`getNodeView(...).css.style` assertion keeps the read-side object contract covered
(`{ color: 'blue' }`). The retraction is recorded here, in `docs/defects.md`, and in
`docs/next-steps.md` — never slipped in.

### Trio readings

**Landing pass (2026-12-01):**
- target suites: **32/32**; `npm run typecheck`: **clean**;
- `npm test` phase A: **1531 passed / 9 skipped (94 files)**; phase B: **14/14** on a standalone
  re-run — one run showed `FRS-9h` failing, proven **pre-existing/flaky** by re-running the baseline;
- `npm run demo:smoke`: **SMOKE OK, exit 0**; growth guard pass2-ratio **8.10× vs the 10× bound**.

**Landing-review closure (2026-12-01):**
- `npm run build`: **clean**; `npm run typecheck`: **clean**;
- `npm test`: **phase A 1538 passed / 9 skipped (94 files)** + **phase B 14/14**, exit 0;
  `FRS-9h` printed **8.87×** (its own pass2-ratio) and passed — no flake;
- `npm run demo:smoke`: **SMOKE OK, exit 0**; growth guard pass2-ratio **8.91× vs the 10× bound**
  (margin **1.12×**); the retired cross-family tripwire prints **12.20×** INFORMATIONAL only.

### The normalisation-scope choices (recorded, and one REVERSED by the landing review)

1. **ALL FIVE emit payload fallbacks are normalised, not just the one §5.5 named.** §5.5 called out
   the `'type'` nested payload fallback; the landing also normalised the SED-1 shell-collapse
   `def.css` fallback, and the landing review then closed the class by normalising the def-root,
   def-child and path-emit fallbacks too (`:973`, `:1072`, `:1480`). They are the same class
   (payload data outside the state boundary) and the same helper is a no-op on the compiled string
   arm, so leaving any one un-normalised was an arbitrary split.
2. **~~The OTHER payload fallbacks are deliberately LEFT~~ — REVERSED 2026-12-01 (M1).** The landing
   left `emitDefChildTree`'s `spec.css` and the path-emit `spec.css` arms un-normalised as residual
   R-a; the review proved the def-root arm was a THIRD one (the reviewer's `seam='children'` +
   foreign-scope probe), and all three payload arms are now normalised. The class is closed — there
   is no R-a left.

### Residuals

| Ref | Residual | Disposition |
|---|---|---|
| **R-a** | **Other emit payload fallbacks not normalised** — `emitDefChildTree`/path-emit/def-root. | **FIXED 2026-12-01 by the landing-review closure** (M1): all three normalised; defect row `CSS-STYLE-EMIT-FALLBACK-UNNORMALISED` → FIXED. |
| **R-b** | **`legacy-handlers.cssValue` can throw before state lands** — `receiveNextState` called `serializeStyle` directly, so a throwing ACCESSOR threw a bare TypeError out of the managed channel. (A null-prototype object did NOT trigger it — it serialised to `''`; that earlier claim is corrected.) | **FIXED 2026-12-01 by deletion** (M4): `cssValue` and `nodeDataFrom`'s style re-serialisation are GONE, so the state boundary is the only normaliser; defect row `LEGACY-CSSVALUE-THROW-UNCONTAINED` → FIXED (before: TypeError escaped; after: `applied`, `''`, one named warn). |
| **R-c** | **`mode` is IGNORED for every `css.<key>`** — `node.ts:1644-1646`'s `css.` branch never reads `m.mode`, so an `append` silently replaces. Pre-existing, unchanged by this fix (§5 "what `(d)` does NOT do"). | PARKED question in `docs/pending.md` (`CSS-STYLE-MODE-APPEND`): is `append` meaningful for `css.*` at all? Revisit when a host needs it; a semantic change needs its own decision row. |

**Line citations re-derived for the closure tree** (the gate record's own numbers in §§2/5/7 are
pre-landing snapshots, retained as history): `Node.compileLocal` is `node.ts:1080`, its css merge is
`:1141-1143`, and the sole `pass1` write is `:1144`; the five NORMALISED emit arms are
`render-helpers.ts:983` (def-root), `:1077` (def-child), `:1131` (nested seam `'type'`), `:1384`
(SED-1) and `:1485` (path-emit); translate's serialise site is `translate.ts:289-293`;
`legacy-handlers.ts` now has NO style serialiser (`mutationFrom` at `:147`, `nodeDataFrom` at
`:169`); `applySlice`'s `css.` branch is `node.ts:1644-1646`; `serialize.ts:125` still gates
`typeof css.style === 'string'` (state is text, so it carries the value).

**Downstream note (§11 stands):** the CSS-TEXT spelling is lawful and byte-identical; the
downstream's string workaround needs no change. The author-facing rule is now **"either spelling,
and the same"** (`docs/skills/designing-pages.md`).

---

## ✎ LANDING-REVIEW CLOSURE — 2026-12-01 (independent review; findings M1–M4 + L1–L3)

An independent landing review accepted `(d)` **WITH FINDINGS**. This block records how each was
closed (red → green → trio → docs), so the decision row's universal claim — "an object write on ANY
route renders the same" — is now TRUE rather than aspirational.

### M1 — the THIRD payload fallback (and the real scope: THREE, not two)

The reviewer proved a **third** un-normalised emit payload fallback the landing had not filed:
`emitDefRootElement` (`render-helpers.ts:973-980`, pre-fix) read `rootProto?.css ?? def.css` and
wrote the raw value; a `seam='children'` consumer emitted in a foreign scope carried
`props['css:style'] = { color: 'red' }` — an OBJECT straight to the adapter. Re-verified here with
three probes (one per arm) before touching code:

| Arm | Reachable construction | Pre-fix reading |
|---|---|---|
| `:973-980` def-ROOT (`def.css`) | `seam='children'` + a foreign `GraphScope` (no def-root registration) | `{ color: 'red' }` object |
| `:1072` def-CHILD (`spec.css`) | the same foreign scope, a def child carrying a css object | `{ color: 'red', fontWeight: 'bold' }` object |
| `:1480` path-emit (`spec.css`) | a bind-spec def + `emitElements(actionable)` **without** a node map (the documented DFC-F1/F1b raw-state emit) | `[{ color: 'red' }, { color: 'blue' }]` objects |

All three now normalise `k === 'style'` through `normalizeStyleValue` (the string arm is a no-op, so
compiled-state emission is byte-identical). **R15a/b/c** pin them. The defect row
`CSS-STYLE-EMIT-FALLBACK-UNNORMALISED` is **FIXED**.

### M2 — R9 pinned the wrong site

R9 (`tests/unit/css-style-boundary.test.ts`) drives the **top-level** SED-1 arm
(`render-helpers.ts:1359` branch → the `def.css` write, now `:1384`) via a real tree node found by
`wire === consumer.id`; its comment had named the NESTED `:1121` arm. The comment/title now say
exactly which arm it drives, and the nested arm is **genuinely pinned by R15d**. Constructibility of
`emitDefChildTree`'s nested payload arm was re-verified: it needs the OUTER def-children prototypes
present (so the nested seam consumer proto is read) while the INNER def-root is ABSENT (so
`nested.css` is the arm taken) — an **asymmetric per-GraphScope registry**, produced in the test by
translating normally and registering only the outer prototypes into an isolated scope. That is a
real multi-graph state, not a fabricated one, so no "defensive-only" caveat is needed: the arm is
pinned. R15d was GREEN at red time (the landing had already normalised it) — it is a coverage pin,
not a defect case.

### M3 — the warn dedup is now tested

R16a writes an unrepresentable member to ONE node and calls `compileLocal()` ~20 more times: exactly
ONE `css-style-value-invalid` warn, and the message names the **offending key** (`color`) as well as
the node. (R13's fresh-node-per-case shape could not catch a module-level dedup regression; R16a
can.) Dedup is keyed `(code, nodeId, keys)` and never cleared — the warn is bounded per PROCESS,
not per compile, which is exactly what `compileLocal`'s per-compile re-run needs.

### M4 — R-b was real but mis-stated; fixed by DELETION

The trigger is a **throwing ACCESSOR** (`{ get color() { throw … } }` — `Object.entries` invokes
it), NOT a null-prototype object (which serialises to `''` fine; the earlier claim was FALSE).
`cssValue` ran `serializeStyle` while BUILDING the mutation list, so the bare TypeError escaped
`receiveNextState` before any state landed. **Measured before:** `receiveNextState({css:{style:…}})`
threw `TypeError` out of the managed channel. **After the deletion:** `applied`, `node.css.style ===
''`, one `css-style-value-invalid` warn, no throw (**R17a**).

Because the css STATE boundary now normalises, `cssValue` was a **second, divergent normaliser**
(identical on the accepted domain, silent `''` where the boundary warns, throw where the boundary
contains) — exactly what the decision row says must not exist. It is **deleted**, and so is
`nodeDataFrom`'s style re-serialisation for the children payload: that payload feeds `layer-apply`,
which mints through `new Node` (`ops.ts:186`), so the constructor's `compileLocal` boundary covers
it (**R17b** pins the minted text). `mutationFrom` lands the raw value; the layer may hold the
object (gate §5.3). The only journal consequence is that a throwing-accessor object can now ride a
journal payload until the next condense; `Supervisor.estBytes` runs INSIDE `condense()`'s existing
`try`, so a later walk aborts as `condense-aborted` with the journal untouched — VERIFIED with a probe
(`maxJournalLength: 2`, a throwing-accessor write then three normal writes: no throw, warn
`condense-aborted: boom; journal untouched`, journal intact) and unreachable on the accepted domain. **`legacy-bridge.test.ts` B4 needed no change** (it asserts the
compiled state `'color: red;'`, which stays true); it was run, not weakened.

### L1 — the cost sentence is now honest

"a `typeof` per css key" was true only for the string arm. Corrected in §6: a `typeof` per
**non-string** `css.style`, plus a per-compile re-serialisation for an object held in `base`/a
layer (bounded, object-authored only, measured ≈+30% on the review's 2000-node × 5-compile probe).
No memoisation was added: a source-identity cache would add an invalidation hazard for in-place
layer edits, and the measured cost does not justify it.

### L2 — "moved VERBATIM" is corrected

The leaf's helpers were moved from `translate.ts` **WITH the `--` guards added at site 5**, not
verbatim. And `kebabKey('--x')` already returned `'--x'` before the fix (the leading dash is not a
capital); the `-x` corruption came from the READ side (`camelKey('--x')` → `'X'`), which
`parseStyle` now bypasses. Both statements corrected in the site table above and in the trackers.

### L3 — version wording

All "LANDED in / SHIPPED 0.6.2" wording was held at **targeted for `0.6.2`** until a release pass cut
it; **the 2026-12-01 release pass cut it** — `package.json` is `0.6.2`, the release commit is tagged
`v0.6.2`, and the `docs/releases.md` row exists. The version is **TAGGED, NOT PUBLISHED: the publish is
OWED** (`npm publish` → `EOTP` on 2026-12-01), so no wording here claims "shipped".

### Observation (recorded, NOT fixed) — the growth guard's headroom is thinning

The reviewer measured the growth guard at **8.78×** (phase B) and **8.96×** (smoke) against its 10×
bound — headroom ≈1.1-1.12×, not the ≈1.3× the guard's rationale cites (the landing recorded
**8.10×**). This is NOT caused by the css fix (no render-path work is added); it is appended to the
owning rows `docs/defects.md` `RUNTIME-FORK-PASS2-RATIO` and `docs/pending.md`'s pass-2 items. This
closure pass re-read **8.87×** (FRS-9 phase B) and **8.91×** (smoke), consistent with the trend.

### Red set / green / trio (this closure)

- **RED (4 failing before the fix, 21 passing):** R15a `expected { color: 'red' } to be
  'color: red;'`; R15b `expected { color: 'red', fontWeight: 'bold' } to be 'color: red;
  font-weight: bold;'`; R15c `expected [ { color: 'red' }, { color: 'blue' } ] to deeply equal
  [ 'color: red;', 'color: blue;' ]`; R17a `expected [Function] to not throw … but 'TypeError: r17a
  boom' was thrown`. R15d/R16a/R17b were green at red time (M2/M3 coverage pins, not defects).
- **GREEN:** 25/25 in `tests/unit/css-style-boundary.test.ts`; targeted `legacy-bridge` +
  `journal-undo` green (57 passed / 9 skipped across 3 files).
- **TRIO:** build clean, typecheck clean, `npm test` phase A **1538 passed / 9 skipped (94 files)**
  + phase B **14/14**, `npm run demo:smoke` **SMOKE OK** growth pass2-ratio **8.91× / 10×**
  (margin 1.12×) with the retired tripwire INFORMATIONAL at 12.20×.

**Files changed by the closure:** `src/core/render-helpers.ts` (3 payload arms + comments),
`src/core/legacy-handlers.ts` (`cssValue` + `nodeDataFrom` serialisation deleted, `serializeStyle`
import dropped), `tests/unit/css-style-boundary.test.ts` (R15–R17 + the R9 comment/scope
correction), and the docs. **No public signature, no adapter byte, no other behaviour changed.**

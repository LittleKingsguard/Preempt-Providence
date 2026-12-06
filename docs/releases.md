# Releases — the version provenance index

**This file is INDEX-ONLY.** It answers exactly one question per version: *which
tag, which commit, which date, which contents, and which gate record owns it?*
It is **not** a third copy of any contract: **no behaviour rule, diagnostic
code, decision clause, or spec sentence may be restated here** — contents are
named **by reference** to the owning gate record / decision row / tracker row
(AGENTS.md item 6, one contract one home; `ur-2026-09-17-review.md` §2 row UR-5
"Home artifact (exact)" + §4 UR-5 (i), AC-17..AC-20).

Maintained by the AGENTS.md **item-12 landing duty**: whoever cuts a tag and
publishes appends/updates that version's row **in the same pass** (§"Landing
duty" below). Rows are never deleted; a superseded provenance claim is
corrected in place with the date of the correction.

## Verification status of this index

Two different things are recorded per cell, and they must not be confused:

- **(A) establishable in this working tree** — a fact re-derived from the
  repository itself (a tag ref, a `package.json` field, a tracker row).
- **(B) recorded provenance** — a fact this index **cannot** re-derive in the
  current clone and therefore records as `UNVERIFIED`, quoting the record it
  came from (`ur-2026-09-17-review.md` §4 UR-5 (ii)/(iii)).

**The honest status of the version lines below (recorded 2026-09-22; the 0.5.1
line added by the in-flight release pass 2026-09-23; **✎ REWRITTEN 2026-12-01: the
0.6.1 line is now PUBLISHED + registry-verified with a RECONSTRUCTED tag object,
and the 0.6.2 line is PREPARED — tagged, PUBLISH OWED (✎ SUPERSEDED FOR PUBLISH 2026-12-06: 0.7.0 carries its payload; the 0.6.2 tag remains); ✎ 2026-12-06: the 0.7.0 line is TAGGED — publish owed**):**

| Version line | Tag object in this clone | Commit in this clone | Date |
| --- | --- | --- | --- |
| **0.7.0** (minor, `X.Y.X` per the VERSIONING-SCHEME row; **✅ TAGGED 2026-12-06 — PUBLISH OWED**; `package.json` = `0.7.0`) | **`v0.7.0` — exists** (annotated tag object `ef568778e2b0c430c3d9fd31ae870454a2d3d587`) | **`213f142851a829bd0f0320b5a78d824e65213152`** (full hash; the release commit `0.7.0: release prep (component-bind; tag/publish owed)`) | **`2026-12-06`** (commit date `2026-12-06 10:10:09 -0500`) |
| **0.6.2** (patch, `X.X.Y` per the VERSIONING-SCHEME row; **✅ REPO-SIDE CUT COMPLETE 2026-12-01 — TAGGED, PUBLISH OWED (NOT PUBLISHED)**; **✎ SUPERSEDED FOR PUBLISH 2026-12-06 — 0.7.0 carries this payload; the `v0.6.2` tag remains, its publish is retired**; `package.json` = `0.6.2`) | **`v0.6.2` — exists** (annotated tag object `55e302ed480ebc5a0e82d5d8b3879eb317601070`, cut on the release commit) | **`4c281ead568b26900c597b14c38b0f1e019e8025`** (full hash; the release commit `0.6.2: release prep (tagged, publish owed)`) | **2026-12-01** (commit date `2026-12-01T13:49:31-05:00`; **no publish date — nothing was published**: `npm whoami` → `EOTP` on 2026-12-01 ✎ **CORRECTED 2026-12-01 (the real blocker)**: `npm whoami` is GREEN (`rarasey`); `npm publish` reaches the registry and stops at **`EOTP`** because the account is `two-factor auth: auth-and-writes` — so the publish is **OWED** and needs either a fresh `--otp=<code>` or an **Automation** token. The publish attempt's `prepublishOnly` was GREEN (1538 passed / 9 skipped + 14/14) and `prepack` packed 107 files / 307.2 kB / shasum `47c22c2c…`; nothing was published) |
| **0.6.1** (patch, `X.X.Y` per the VERSIONING-SCHEME row; **✅ PUBLISHED 2026-11-30 — registry-verified, provenance REPAIRED 2026-12-01**; `package.json` = `0.6.1` at the cut) | **`v0.6.1` — ✎ RECONSTRUCTED 2026-12-01** (annotated tag object `bff857720802c5a9d61cd2e99ea29be73359bdd7`, created from the recorded publish provenance because no tag object existed in this clone or on `origin`; it points at the recorded release commit — see the row in §"The index") | **`7b04f3e4504ddacab2441cb73377ca66802a9422`** (full hash; the release commit `0.6.1 publish for document clarity`; confirmed an ancestor of `main`) | **2026-11-30** (commit date `2026-11-30T13:45:08-06:00`; **publish date `2026-11-30T19:18:55.788Z`**, registry-verified 2026-12-01 via `npm view provident-ssr time` — `dist-tags = { latest: '0.6.1' }`, `dist.shasum = 017b04ec0b3d294c2b28cead9ef86f5bc2b9b140`) |
| **0.6.0** (feature, `X.Y.X` per the VERSIONING-SCHEME row; **✅ PUBLISHED 2026-11-23 — registry-verified.** `npm view provident-ssr@0.6.0` reads `version = '0.6.0'`,
`dist.shasum = '6dfa85fd2c80dffc64606a24b67872eda96f348a'` (**identical to the pre-flight `npm pack --dry-run`, so the
published artefact is byte-reproducible from the tagged commit**), `dist.integrity = 'sha512-o9aO99SJVgrTB…7nEA/6vfITLSg=='`,
and `dist-tags = { latest: '0.6.0' }`; `time['0.6.0'] = 2026-11-23T15:09:25.979Z`; `package.json` reads `0.6.0`; the ONLY remaining work is the cut itself: tag, the three `PENDING` provenance cells in the same pass, publish) | **`v0.6.0` — recorded** (annotated tag object `ee7da92b06558514c17bdbaacc1ff1cdd4da32e0`). **✎ 2026-12-01 TAG-OBJECT ABSENCE NOTE:** that tag object is **not present in this clone and not on `origin`** — `git cat-file -t ee7da92b…` fails and `git ls-remote --tags origin` lists no `v0.6.0` ref — while the release commit `b8b710c…` **is** present and the 0.6.0 artefact is registry-verified, so this is a **missing tag object, not a missing release**; the tag was **NOT** re-created (the 2026-12-01 reconstruction ruling covers `v0.6.1` only) | **`b8b710c4f048419a87fc34256dc9ca07bbe681f2`** (full hash; the release commit — `docs: 0.6.0 readiness — the release decision row, the stale downstream trigger, and the drained queue`, the last commit before the tag) | **2026-11-23** (commit date `2026-11-23T04:31:47-06:00`; **publish date `2026-11-23T15:09:25.979Z`**, registry-verified via `npm view provident-ssr time`) | Contents **BY REFERENCE only** (each names the record that owns it; the index row is `docs/decisions.md` **`RELEASE-0.6.0`**): **(1) PATH-DOMAIN-RE-MINT** — the tree compile mode (`'family' \| 'path'`), which FIXED `POST-BOOTSTRAP-EMIT-DROP`; owning row `PATH-DOMAIN-RE-MINT`, gate `docs/specs/post-bootstrap-emit-drop-fix-review.md`. **(2) PATH-MODE-RESOLUTION-UNIVERSE** — path-only resolution is the contract, the Q8 carve-out struck; owning row + gate `docs/specs/path-mode-resolution-gate-review.md`. **(3) GRAFT-ROOT-PATHKEY-COLLISION** + **GRAFT-RESIDUALS** (b) / `E5` — the one-per-document root token and the suppressed token walk; gate `docs/specs/orphan-emit-gate-review.md`. **(4) PLACEMENT-SECOND-CONTAINER-STALE** — every container offering a placement name populates; defect row of that name. **(5) ATTACH-UNREGISTERED-SILENT-NOOP** — `attach` registers; `docs/specs/ops.md` §2.1. **(6) HANDLER-BODYLESS-SILENT-DEAD** — the `handler-body-missing` warn. **(7) PATH-MODE-SILENT-UNRESOLVED** (loud half) — the path resolver now reports unresolved references. **(8) RESTORE-PATHKEY-DUPLICATION** + **RESTORE-INTEGRITY** — restore detaches the evicted generation, re-registers content roots, and refuses a hub-less restore loudly. **(11) `RESTORE-BASE-MUTATION-DETECTION`** — a DIAGNOSTIC, graded `X.X.Y` and named here only so the release row does not under-state the diff: `condense()` digests the base and a restore past a rewritten base emits one `restore-base-mutated:` warn and then restores anyway (no refusal, no clone, `replay()` status unchanged). Owning contract `docs/decisions.md` `CONDENSE-BASE-IS-A-LIVE-VIEW` clause (2) (AMENDED), gate `docs/specs/restore-base-mutation-detection-gate-review.md`, red set `tests/e2e/base-mutation-detection.test.ts`. **It is not a contract change and must not be sold as one** — if the `0.6.0` cut happens before this lands it rides `0.6.1`. **(12) `CONDENSE-CENSUS-NO-DEDUPE`** — `condense()`'s census dedupes by node IDENTITY, so a seam-wired def-root no
longer ships twice and THAT PAGE IS RESTORABLE AGAIN (it had been refused since the (10) landing); owning row
`docs/defects.md` `CONDENSE-CENSUS-NO-DEDUPE` (FIXED), census contract `docs/specs/serialize.md`, red set
`tests/e2e/condense-census-dedupe.test.ts`. **HOST-VISIBLE (named deliberately):** a condensed base ships FEWER entries
(the duplicated ids are gone), and a host that was seeing `restore-refused-invalid-snapshot: … ships one node twice …`
will now see the restore succeed. **(10) RESTORE-REFUSES-NOT-EMPTIES** — a condensed-base restore that cannot complete now **refuses BEFORE the eviction** (a data-only preflight: parse + node-id uniqueness + census membership) and reports `status: 'no-op'` with exactly one diagnostic, instead of silently emptying the graph with `status: 'applied'` and no warn; decisions.md `RESTORE-REFUSES-NOT-EMPTIES`, defect row `RESTORE-SEAM-STRIP-MISS-TOTAL-LOSS` (b) FIXED, red set `tests/e2e/restore-refusal.test.ts`. **HOST-VISIBLE (named deliberately):** `replay()` can now return `'no-op'` where it used to claim `'applied'` for a failed restore, and a refused replay no longer re-applies the post-base journal entries (a host relying on the old silent fall-through must handle `'no-op'`). **(9) the compile-mode-mismatch diagnostic** (owner ruling 3, gate `path-mode-resolution-gate-review.md` §5). **AUTHOR-VISIBLE CHANGES, named deliberately:** the emitted element/state count for a routed graft drops by one per placement path (the `E5` mint removal) and its `state` event / `resolvedStates` count drops by one; the `path`-mode pass-2 now emits up to two new diagnostic classes (`unresolved-reference` on the path channels, and the compile-mode-mismatch line); family-mode `attach` now registers and renders where it silently no-opped. **NOT this release:** the OPEN residuals (`R-VPD-1`, `R-VPD-2`, `R-VPD-4`, `GRAFT-RESIDUALS` (a), `ORPHAN-EMIT-TOP-LEVEL-LEAK`'s family-mode limit, `PATH-MODE-DIAGNOSTIC-UNGUARDED`, `COMPILE-MODE-OVERRIDE-ORDERING`, the silent `chosen` prune) — each is named in `docs/defects.md`, none is claimed fixed here. | `docs/decisions.md` **`RELEASE-0.6.0`**; the per-item rows/gates listed above; landing duty `AGENTS.md` item 12. **✎ PACK SURFACE RE-MEASURED 2026-11-23 at readiness (`npm_config_cache=… npm pack --dry-run`):** `provident-ssr-0.6.0.tgz`, **103 files**, package **302.2 kB**, unpacked 1.2 MB, shasum `6dfa85fd2c80dffc64606a24b67872eda96f348a` (the prep measured 289.2 kB — the growth is the post-prep source: the restore refusal pre-flight, the mutation digest, the census dedupe). `prepack` = clean+`build`; `prepublishOnly` = `npm test && npm run typecheck`; `files: ["dist"]`; no `private` flag; **no `CHANGELOG` file exists — this index row IS the changelog, by reference.** |

| **0.5.2** — **✎ LANDING DUTY PAID 2026-11-23** (the row read `PENDING (filled at commit time)` while the tag and the commit both existed in this clone — a recorded item-12 debt, corrected in place per §"Verification status"); **contents BY REFERENCE only**: `docs/decisions.md` **`RELEASE-0.5.2`** (the index row) → **VALUE-PROVIDER-RENDER-DISPOSITION** + the spec **`docs/specs/value-provider-render-disposition.md`** (the owning gate record: C1–C5, FS-VPD-1…10, register VPD-1…12, AM-1…AM-9) | **`v0.5.2` — exists** (annotated tag object `f58c0fd93fd6b0be871ba8261309049d3af968b9`) | **`9cfea9fa7adacd3fbcc8cbb773754a843b10f9bb`** (full hash; the release commit `release: provident-ssr@0.5.2 — VALUE-PROVIDER-RENDER-DISPOSITION`) | **2026-11-12** (commit date; **publish date `2026-11-13T07:21:53.161Z`** — ✎ VERIFIED 2026-11-23 via `npm view provident-ssr time` in the 0.6.0 publish pass, which corrects the earlier 'not re-checked' note in place) |
| **0.5.1** — **✅ PUBLISHED 2026-09-23** (registry `dist-tags.latest = 0.5.1`; tarball `provident-ssr-0.5.1.tgz` `200`, 276.3 kB, 103 files, shasum `edc8ad5749a183c05db51b428528fca2b64ab0e5`) | **`v0.5.1` — created** (annotated, on the release commit) | **`abd9a458fa26e11bb19c0c23420c2d89287e4b1c`** (full hash; release commit "release: provident-ssr@0.5.1 …") | **2026-09-22** (commit date; publish accepted `PUT … 202` then propagated 2026-09-23) |
| 0.2.0 | **recorded** (tag `v0.2.0`, `docs/next-steps.md` §"PUBLIC RELEASE CHECKLIST") | `UNVERIFIED` | **recorded** — published 2026-08-25 |
| 0.3.0 / 0.3.1 / 0.3.2 | **recorded** (tag names only; the commit is a **7-char prefix**) | `UNVERIFIED` (prefix only) | `UNVERIFIED` |
| 0.4.0 | **recorded** + independently re-derived (see the 0.4.0 row) | **`dd50082d290e9266d0acd659367525e6b7c4fb9a` — full hash, resolvable** | `UNVERIFIED` |
| 0.4.1 | **`UNTAGGED`** | `UNVERIFIED` | `UNVERIFIED` — **do not assert a date** |
| 0.5.0 | **`UNTAGGED`** | `UNVERIFIED` | `UNVERIFIED` — **do not assert a date** |

**Why 0.4.1 / 0.5.0 are `UNTAGGED` / `UNVERIFIED`** (`ur-2026-09-17-review.md`
§4 UR-5 (iii), AC-17): **zero tag objects exist for them in this clone** and the
local `main` branch is **ahead of `origin/main`** — the released commits are
therefore not resolvable from the repository alone. Their rows read
`UNTAGGED` / `UNVERIFIED (registry metadata + maintainer testimony)` and
**deliberately assert no date** rather than infer one.
**✎ REGISTRY CROSS-CHECK (2026-09-23 release pass, recorded by the supervisor —
this clone can re-derive no tag or date):** the registry carries published
versions `0.1.3 … 0.4.1, 0.5.0` with `latest = 0.5.0` and **`0.5.1` free**.
That **confirms the two releases EXIST and were published**; it **adds no tag,
commit or date**, so **both cells stay `UNTAGGED` / `UNVERIFIED` and no date is
asserted for either** (this cell is an annotation over the rows, never a
substitute for the missing provenance). **Note on the pre-0.2.0 line:** the
registry's published list also runs below this index's oldest row
(`0.1.3 …`); those pre-public-flip versions have **no row here at all** (the
0.2.0 flip retired the private `@littlekingsguard/provident-ssr` pre-release —
see the 0.2.0 row), and this pass **adds no rows** for them.
**Why this file cannot do better:** `.github/` is absent from the tree (removed
at the 0.2.0 public flip — `docs/next-steps.md` §"PUBLIC RELEASE CHECKLIST"
step 3 + STATUS; `docs/pending.md` PENDING row) and the git metadata needed for
the tags/dates is **not available to a docs-tooling pass in this clone**. Those
cells stay `UNVERIFIED` until a maintainer with the full clone fills them in
under the item-12 duty. **A date is never inferred from a document's own date
stamp.**

## The index

| Version | Tag | Commit | Date | Contents (by reference — never restated) | Owning gate record / source |
| --- | --- | --- | --- | --- | --- |
| **0.7.0** (minor, `X.Y.X` per the VERSIONING-SCHEME row; **✅ TAGGED 2026-12-06 — PUBLISH OWED**; `package.json` = `0.7.0`) | **`v0.7.0` — exists** (annotated tag object `ef568778e2b0c430c3d9fd31ae870454a2d3d587`) | **`213f142851a829bd0f0320b5a78d824e65213152`** (full hash; the release commit `0.7.0: release prep (component-bind; tag/publish owed)`) | **`2026-12-06`** (commit date `2026-12-06 10:10:09 -0500`) | Contents **BY REFERENCE only** (the index row is `docs/decisions.md` **`RELEASE-0.7.0`**): **(1) `COMPONENT-BIND-INCREMENTAL`** — the managed `component-bind` op (one node-local removable layer over the shared pure planner; non-seam/handler/prepared-def v1; exact-inverse undo; runtime-only until promotion). Owning spec `docs/specs/component-bind.md`; gate `docs/specs/rp6-component-binding-review.md` (three-agent, item 9, PROCEED-AS-RESHAPED); red set `tests/unit/component-bind.test.ts` RP6-R1..R17 (20/20). **(2) the never-published `0.6.2` payload — `CSS-STYLE-STATE-BOUNDARY` / AN-51** — carried because `v0.6.2` was tagged but **NOT PUBLISHED** (EOTP); owning gate `docs/specs/an51-css-style-object-review.md`, decision `docs/decisions.md` `CSS-STYLE-STATE-BOUNDARY`, red set `tests/unit/css-style-boundary.test.ts` R1–R17 (25 cases) + the re-pointed `tests/unit/journal-undo.test.ts` 4b. **VERSION CLASS `X.Y.X` — a public op/type addition; nothing published is retracted.** **NOT this release:** the downstream `RP-6` mapping (`flatNodes` → op, provider/consumer topology, `SsrHost.mirrorForest` parity, the downstream proof row) stays **OPEN** — the upstream half ships, the downstream half does not; `Q4` stays PENDING; R-c (`CSS-STYLE-MODE-APPEND`) stays PARKED; every OPEN defect residual is untouched. **PUBLISH SURFACE:** `prepack` = clean + `build`; `prepublishOnly` = `npm test && npm run typecheck`; `files: ["dist"]`; default npm registry; **no in-tree `.npmrc`, no `publishConfig`** (the cut needs the maintainer's npm session with `--otp` or an Automation token). **PRE-FLIGHT (measured 2026-12-06, node v26.3.0):** `npm test` phase A **95 files / 1558 passed + 9 skipped (1567)**; phase B **14/14 on the re-run** (one pre-existing `FRS-9h` teeth-arm flake observed at a live ratio near the bound — the recorded `FRS9-PRINTED-WINDOW-UNDERCOUNT` class — re-run green at pass2 **8.63×**, weakest arm **25.2×**); `npm run typecheck` clean; `npm run demo:smoke` **SMOKE OK** (48 banners; growth guard **8.31×** < 10×, margin 1.20×); `npm pack` → **111 files**, **314,814 B** (314.8 kB), unpacked **1.3 MB**, shasum **`aaa3d39ea094c28ad0917ef38462d88aa2154154`**, **0 `docs/` entries**; an install-test of the tarball imports the barrel + `core/node.js` and reports version `0.7.0`. **PROVENANCE HONESTY:** the tag is `v0.7.0` (annotated tag object `ef568778e2b0c430c3d9fd31ae870454a2d3d587`), cut on the release commit `213f142851a829bd0f0320b5a78d824e65213152` (commit date `2026-12-06 10:10:09 -0500`); the publish is OWED. **✎ POST-TAG TEST FIXES (2026-12-06):** `NC1F-PROD-TIMEOUT` (the NC-1f case timeout aligned with its own 60 s page wait), `FRS9-TEETH-COINCIDENCE` (the FRS-9h fabricated per-node/margin literals moved outside the honest envelope), and `ORD-P1-PARALLEL-LOAD` (the unit phase is now serial — `fileParallelism: false` in `vitest.config.ts`; the 0.6.2 baseline at load 5.38 failed the identical ORD-P1 pin, so it is pre-existing/environmental, not a 0.7.0 regression). All three are test-only; no `dist` change; the tag remains on `213f1428…`. The serial phase A is 95 files / 1558 passed + 9 skipped, phase B 14/14, typecheck clean. | `docs/decisions.md` **`RELEASE-0.7.0`** + **`COMPONENT-BIND-INCREMENTAL`** + **`CSS-STYLE-STATE-BOUNDARY`**; gate records `docs/specs/rp6-component-binding-review.md` and `docs/specs/an51-css-style-object-review.md`; landing duty `AGENTS.md` item 12 |
| **0.6.2** (patch, `X.X.Y` per the VERSIONING-SCHEME row; **✅ REPO-SIDE CUT COMPLETE 2026-12-01 — TAGGED, PUBLISH OWED (NOT PUBLISHED)**; **✎ SUPERSEDED FOR PUBLISH 2026-12-06 — 0.7.0 carries this payload; the `v0.6.2` tag remains, its publish is retired**: `npm whoami` returned `EOTP` on 2026-12-01 (auth is GREEN; the account is `two-factor auth: auth-and-writes`, so a write needs `--otp` or an **Automation** token); `package.json` = `0.6.2`) | **`v0.6.2` — exists** (annotated tag object `55e302ed480ebc5a0e82d5d8b3879eb317601070`) | **`4c281ead568b26900c597b14c38b0f1e019e8025`** (full hash; the release commit `0.6.2: release prep (tagged, publish owed)`) | **2026-12-01** (commit date `2026-12-01T13:49:31-05:00`; **no publish date exists** — nothing was published, and a date is never asserted for a publish that did not happen) | Contents **BY REFERENCE only** (no index row is invented for this cut — the owning records are the gate record and the decision row named below): **`CSS-STYLE-STATE-BOUNDARY` / AN-51** — `node.css.style` (hence `CompiledState.css.style`) is **always CSS text**; an object is an INPUT spelling, never a state spelling; `Node.compileLocal`'s css merge (`src/core/style.ts` `normalizeStyleValue`) is the single normaliser and the five emit payload fallbacks normalise too, so an object write on ANY route renders exactly as authored text; unrepresentable values land `''` + one `css-style-value-invalid` warn and never throw; `{}` → `''` (EMPTY-OWNER-harmonised); `--x` custom properties are in-domain and preserved. **Owning gate record: `docs/specs/an51-css-style-object-review.md`** (§"LANDED 2026-12-01" + §"LANDING-REVIEW CLOSURE"); **decision: `docs/decisions.md` `CSS-STYLE-STATE-BOUNDARY`**; **defect rows FIXED: `docs/defects.md` `CSS-STYLE-OBJECT-STATE-BOUNDARY`, `CSS-STYLE-EMIT-FALLBACK-UNNORMALISED`, `LEGACY-CSSVALUE-THROW-UNCONTAINED`**; red set `tests/unit/css-style-boundary.test.ts` R1–R17 (25 cases) + the re-pointed `tests/unit/journal-undo.test.ts` 4b. **VERSION CLASS `X.X.Y` — a defect patch; nothing published is retracted.** **NOT this release:** R-c (`mode` ignored for `css.<key>`) stays PARKED (`docs/pending.md` `CSS-STYLE-MODE-APPEND`), `Q4` stays PENDING, and every OPEN residual in `docs/defects.md` is untouched. **PUBLISH OWED:** `npm publish` from this release commit — deliberately NOT run (npm auth dead). | `docs/specs/an51-css-style-object-review.md` (gate + LANDED + CLOSURE blocks); `docs/decisions.md` `CSS-STYLE-STATE-BOUNDARY`; `docs/defects.md` the three FIXED rows; landing duty `AGENTS.md` item 12 |
| **0.6.1** (patch, `X.X.Y` per the VERSIONING-SCHEME row; **✅ PUBLISHED 2026-11-30 — registry-verified; provenance REPAIRED 2026-12-01**; `package.json` = `0.6.1`) | **`v0.6.1` — ✎ RECONSTRUCTED 2026-12-01** (annotated tag object `bff857720802c5a9d61cd2e99ea29be73359bdd7`; **the tag object did not exist locally or on `origin`** — it was created from the recorded publish provenance, pointing at the recorded release commit `7b04f3e…`; the publish itself is registry-verified, so this tag records, it does not create, the release) | **`7b04f3e4504ddacab2441cb73377ca66802a9422`** (full hash; the release commit `0.6.1 publish for document clarity`, confirmed an ancestor of `main`) | **2026-11-30** (commit date `2026-11-30T13:45:08-06:00`; **publish date `2026-11-30T19:18:55.788Z`**, registry-verified 2026-12-01 — `npm view provident-ssr dist-tags` → `{ latest: '0.6.1' }`; `dist.shasum` → `017b04ec0b3d294c2b28cead9ef86f5bc2b9b140`, **identical to the pre-flight pack below**) | Contents **BY REFERENCE only** (the index row is `docs/decisions.md` **`RELEASE-0.6.1`**): **`SERIALIZED-DOC-CARRIES-NO-BEHAVIOUR`** — the SHIPPED structure-only declaration for `SerializedRenderDoc` (no node state carries a `handlers` member for any class; an injected `handlers` key is ignored at load; the LEGACY reverse is the only behaviour-bearing direction, TR-H4). Owning row `docs/decisions.md` `SERIALIZED-DOC-CARRIES-NO-BEHAVIOUR`; gate `docs/specs/handoffs-review-12.md` (three-agent, AGENTS.md item 9); pin `tests/unit/serialized-doc-structure-only.test.ts` SD-1…SD-5; the declaration lands on the SHIPPED surface in `README.md` + `dist/core/serialize.d.ts` (via the `src/core/serialize.ts` docblocks) because the tarball carries no `docs/`. **VERSION CLASS `X.X.Y` — comments + prose only, no engine byte, no public signature, no type/runtime/declaration-SHAPE change.** **NOT this release:** `Q4` (reverse emission for a host-injected closure) stays **PENDING** in `docs/pending.md`; R-6 stays MOOT and H-2 WITHDRAWN; every OPEN residual in `docs/defects.md` is untouched. **PRE-FLIGHT (measured 2026-11-30, node v26.3.0):** `npm test` phase A **1513 passed / 9 skipped (93 files)** + phase B **14/14** on a quiet host (⚠ a later re-run under external load, load avg ≈4.5, tripped the **documented load-coupled** `render.test.ts` **ORD-P1** timing pin by ≈6%; it passes standalone and in the recorded green run — cut when the host is quiet, the publish gate re-runs the suite); `npm run typecheck` clean; `npm run demo:smoke` **SMOKE OK** (48 banners); `npm pack` → **103 files**, **303,147 B**, shasum **`017b04ec0b3d294c2b28cead9ef86f5bc2b9b140`**, **byte-identical across two packs**, **0 `docs/` entries**, and an install-test of the tarball passes (version `0.6.1`; no `handlers` member; no body-source leak; `loadState` seeds none; README + `dist/core/serialize.d.ts` carry the declaration). **Publish surface unchanged:** `prepack` = clean + `build`; `prepublishOnly` = `npm test && npm run typecheck`; `files: ["dist"]`; default npm registry; **no in-tree `.npmrc`, no `publishConfig`** (`npm whoami` reported `need auth` on the prep host — the maintainer's session is the cut prerequisite). | `docs/decisions.md` **`RELEASE-0.6.1`** + **`SERIALIZED-DOC-CARRIES-NO-BEHAVIOUR`**; gate `docs/specs/handoffs-review-12.md`; `docs/pending.md` Q4; landing duty `AGENTS.md` item 12 |
| **0.5.1** (patch, `X.X.Y` per the VERSIONING-SCHEME row; **release pass COMPLETE — ✅ PUBLISHED 2026-09-23**, `package.json` = `0.5.1`**) | `v0.5.1` — **CREATED** (annotated, on the release commit `abd9a458fa26e11bb19c0c23420c2d89287e4b1c`) | **`abd9a458fa26e11bb19c0c23420c2d89287e4b1c`** (full hash) | **2026-09-22** (commit date; published/propagated 2026-09-23) | **Verification (attributed — nothing in this pass was executed): `npm run demo:smoke` GREEN, measured by the supervisor 2026-09-23 (`0 guard failures`, exit 0; the entry COUNT is recorded as disputed — see `docs/decisions.md` RELEASE-0.5.1); the publish gate `npm test && npm run typecheck` is the supervisor's to re-run at `npm publish`.** Contents **by reference only** (each item names the record that owns it; see the decision row `RELEASE-0.5.1`): **BODYRUNS-DROP-DIAGNOSTICS (W4)** — `docs/decisions.md` BODYRUNS-DROP-DIAGNOSTICS row + `docs/specs/bodyruns-drop-diagnostics.md` §9; **NO-CLONE / NO-CLONE-ENFORCEMENT** — `docs/decisions.md` NO-CLONE-ENFORCEMENT + NO-CLONE-HARNESS-OPS + NO-CLONE-TEST-PHASE-ISOLATION rows, gate `docs/specs/no-clone-invariants.md`; **DATA-DRIVEN-FAMILY-PATH-ENUMERATION** + **DERIVED-FAMILY-SHALLOW-DEF-FILL-EXCEPTION** — the two `docs/decisions.md` rows of those names; **PASS2-FIT-REFERENCE-SLICE-SCOPE (R1)** — the `docs/decisions.md` row of that name + `docs/specs/pass2-fit-reference-scope.md`; **RUNTIME-FORK-GROWTH-GUARD** — the `docs/decisions.md` row of that name (which **supersedes** RUNTIME-FORK-TRIPWIRE-BOUND). **NOT this release** (shipped earlier): ENG-BODYRUNS-WIRE-REF-FIX / ENG-BODYRUNS-WIRE-REF-PATHSTATE-FIX (0.3.1/0.3.2 rows) and BARE-TEXT-EMIT (0.4.0 row); **the 0.4.1/0.5.0 items are NOT claimed here** — those rows stay `UNTAGGED`/`UNVERIFIED`. | `docs/decisions.md` **RELEASE-0.5.1** row (the release-pass index row); per-item owning records as listed; landing duty `AGENTS.md` item 12 |
| **0.5.0** | `UNTAGGED` | `UNVERIFIED` | `UNVERIFIED` | **JOURNAL-READ-API** — the sanitized `Supervisor.journalEntries()` reader | `docs/decisions.md` JOURNAL-READ-API row (`:14`); `docs/defects.md` ENG-JOURNAL-ENTRY-READ-API FIXED row (`:53`, "Target 0.5.0" — the former `:42` citation was pre-pass drift); gate `docs/specs/journal-read-access-review.md` |
| **0.4.1** | `UNTAGGED` | `UNVERIFIED` | `UNVERIFIED` | **BOOLEAN-ATTRS** + **SUPERVISOR-DISPOSE** + **DESTROY-DISSOLVE-PLACEMENT-ANCHORS** — the three Astrographer handoff items | `docs/specs/handoffs-review-10.md:3`; `docs/decisions.md` BOOLEAN-ATTRS (`:15`) / SUPERVISOR-DISPOSE (`:16`) / DESTROY-DISSOLVE-PLACEMENT-ANCHORS (`:17`) rows |
| **0.4.0** | `v0.4.0` | `dd50082d290e9266d0acd659367525e6b7c4fb9a` | `UNVERIFIED` | **BARE-TEXT-EMIT** — the `text`-child bare-text emit path (Shape A1); the version at which the `>=0.4.0 <1.0.0` bare-text emit contract opens | the **`docs/decisions.md` BARE-TEXT-EMIT row** (resolved **by row name** — the former `:23` citation was drift, see the citation convention below; the row sits at `:24` as of 2026-09-22); `docs/specs/bare-text-emit-review.md` §7 (LANDED); `docs/specs/ur-2026-09-17-review.md` §4 UR-5 (ii) |
| **0.3.2** | `v0.3.2` | `23014082…` (`UNVERIFIED` full hash) | `UNVERIFIED` | **ENG-BODYRUNS-WIRE-REF-PATHSTATE-FIX** — the def-fill / component-prototype `bodyRuns` emit gap (global `authoredIdToWire` index + synthetic-wire registration) | `docs/decisions.md:21`; gate `docs/specs/eng-bodyruns-wire-ref-pathstate-review.md` §7 (LANDED) |
| **0.3.1** | `v0.3.1` | `0c7b731d…` (`UNVERIFIED` full hash) | `UNVERIFIED` | **ENG-BODYRUNS-WIRE-REF-FIX** — the `bodyRuns` authored-id child-ref emit-boundary resolve | `docs/decisions.md:20`; gate `docs/specs/eng-bodyruns-wire-ref-review.md` §7 (LANDED) |
| **0.3.0** | `v0.3.0` | `cb71c8ac…` (`UNVERIFIED` full hash) | `UNVERIFIED` | **ENG-INLINE-ORDER** — `bodyRuns` text/element interleaving via the run-encoded `props['text']` string | `docs/decisions.md:19`; gate `docs/specs/eng-inline-order.md` (+ `eng-inline-order-review.md`) |
| **0.2.0** | `v0.2.0` | `UNVERIFIED` | **2026-08-25** (published) | The 0.2.0 batch (Features 1 / 1a / 1b / 2 / 3 / 4) **and** the public-registry flip (unscoped `provident-ssr`; the private `@littlekingsguard/provident-ssr` pre-release retired). Per-feature gate records: `docs/specs/handoffs-review-5.md` (1a), `-6.md` (1b), `-7.md` (2), `-8.md` (3), `-9.md` (4) + `docs/next-feature-batch-0.2.0.md` | `docs/next-steps.md` §"PUBLIC RELEASE CHECKLIST — 0.2.0" (steps 1-5 DONE + STATUS, 2026-08-25); `docs/pending.md` PENDING row |

**Version-line reading rule (why 0.3.0 can appear "later" than 0.2.0 in
contents):** the rows above are ordered by version, not by date; the 0.3.x
line continued the `bodyRuns` work while the 0.2.0 **public registry flip**
was a packaging event, not an engine feature. Read the Contents column, not the
ordering, when citing a capability floor.

## Landing duty (AGENTS.md item 12)

Every future release row is written by the person who cuts the tag:

1. **Tag.** Cut the annotated tag (`v<version>`) in the clone that holds the
   release commit.
2. **Row.** Append/replace the row above with: the tag, the **full 40-char
   commit**, the date (`git log -1 --format=%ci <tag>`, i.e. the commit date of
   the tagged commit), the contents **by reference** (the gate record /
   decision row that owns the feature — never a restatement), and the owning
   gate record path.
3. **Fill the `UNVERIFIED` cells** the row you are superseding left behind: a
   `UNTAGGED` / `UNVERIFIED` row is a **debt**, not a permanent state. Once the
   tag exists in a clone the row is corrected in place with the correction date
   noted (this file keeps no history rows).
4. **Cross-check the version scope.** If the release opens or closes a
   version-scoped contract (as `>=0.4.0 <1.0.0` does), the row names it and the
   owning spec carries the scope (the index still does not restate the rule).

## What this file deliberately does NOT contain

- **No contract text.** Not one rule, warn code, or decision clause is restated
  — each cell names the record that owns it (AGENTS.md item 6; AC-30).
- **No asserted provenance.** A cell this clone cannot establish reads
  `UNVERIFIED` (or `UNTAGGED`); it is never filled with a plausible date
  (AC-17, `ur-2026-09-17-review.md` §4 UR-5 (iii)).
- **No release workflow citation.** `.github/workflows/publish-prerelease.yml`
  **does not exist in this repository** — `.github/` was removed at the 0.2.0
  public flip. The publish surface today is `package.json`
  (`prepack` / `prepublishOnly`) on the default npm registry
  (`docs/decisions.md` NPM-PACKAGING row).

## Cross-references

- **The gate record this index lands:** `docs/specs/ur-2026-09-17-review.md` §2
  row UR-5, §4 UR-5, §7 AC-17..AC-20.
- **The landing duty:** `AGENTS.md` item 12.
- **The packaging decision row:** `docs/decisions.md` NPM-PACKAGING (resolved **by
  row name**; it sat at `:53` when this line was written and sits at **`:66`**
  after the 2026-09-23 release pass inserted the `RELEASE-0.5.1` row — see the
  drift note under the citation convention below).
- **Citation convention (added 2026-09-22):** `docs/decisions.md`/`docs/defects.md`
  line numbers move whenever a row is inserted (the 2026-09-22 UR pass inserted
  five rows above `NPM-PACKAGING`). A `:NN` citation in this file and in the
  other trackers is therefore **advisory** — resolve the ROW by its bold name,
  never by the number alone. The gate record's own `docs/decisions.md` line
  citations (`ur-2026-09-17-review.md` §10) are pre-pass numbers and have drifted
  the same way; that file is a frozen gate record and is deliberately not
  rewritten (`docs/specs/bodyruns-drop-diagnostics.md` §2.2 row 11 owns the
  tracker edits for the pass).
  **✎ ERRATA (2026-09-22, gate-8 doc review — adversarial audit finding 13):**
  (i) this file's own 0.4.0 row cited `docs/decisions.md:23` — the row is at
  **`:24`** (the BARE-TEXT-EMIT row); the cell now resolves the row **by name**.
  (ii) `docs/specs/ur-2026-09-17-review.md` §5's N7 row calls **both**
  `render-helpers.ts:1405` and `:1374` EMPTY-OWNER tests; only `:1405` is (the
  plain-path EMPTY-OWNER gate) — **`:1374` is the BLOCKED-DEF gate**, which tests
  the resolved `content = scalarBinding(s.bindings) ?? s.content` and only then
  `content === undefined`. The corrected classification lives in the LIVE surface
  (`docs/specs/render.md` §3.4.3 EMPTY-OWNER-1c, which states both gate sites and
  their predicate), never in the frozen record.
  **✎ DRIFT NOTE (2026-09-23, 0.5.1 release pass):** the `:NN` cells inside the
  0.5.0 and 0.4.1 rows (`docs/decisions.md` `:14` / `:15` / `:16` / `:17`) were
  already pre-pass numbers and have drifted **again** — the release pass inserted
  the `RELEASE-0.5.1` row at the head of the ACTIVE table, so `NPM-PACKAGING`
  (cited as `:53` above) now sits at `:66` and the 0.5.0/0.4.1 rows' targets
  moved by one. **Nothing was repointed by hand**: those cells resolve by ROW
  NAME (which is why the convention exists), and this note records the drift so
  a future pass need not re-derive it. **The numbers are advisory, the names are
  binding.**
- **The current version:** `package.json` `version` (`0.5.0` at the time of
  writing — **and still `0.5.0` in the in-flight 0.5.1 release pass**, since the
  version bump is the supervisor's edit; see the 0.5.1 row) — note that the
  VERSIONING-SCHEME decision row's "Current version is
  `0.3.0`" sentence is a **2026-08-31 snapshot**, superseded by the shipped
  0.4.x/0.5.0 line; the scheme itself (`X.X.Y` / `X.Y.X` / `Y.X.X`) is
  unaffected. **Registry facts for the in-flight release (recorded 2026-09-23,
  supervisor-authenticated as `rarasey`):** published versions run
  `0.1.3 … 0.4.1, 0.5.0`, `latest = 0.5.0`, and **`0.5.1` is free** — i.e. this
  index's top row claims a version the registry does not yet carry.
  **✎ CURRENT VERSION 2026-12-01:** `package.json` is **`0.6.2`** (tagged, **publish
  owed** — NOT published); the registry's `latest` is **`0.6.1`** and the published
  list runs `0.1.0 … 0.6.1` (read-only `npm view`, 2026-12-01).

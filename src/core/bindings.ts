// src/core/bindings.ts — the shared legacy `component` binding planner
// (docs/specs/component-bind.md §2.3).
//
// This is a LEAF module: it owns `LegacyComponentBinding` (moved out of
// `translate.ts`, which re-exports it) and the binding plan pipeline
// (`classifyTarget` / `planBindings` / `mergeSynthesized` / `mergeDecl` /
// `applyPlans`). It MUST NOT import `translate.ts` — `translate.ts` imports
// this module, and the incremental `component-bind` op (`ops.ts`) reuses the
// SAME plan pipeline. `planBindings` is PURE: it returns the handler-def facts
// instead of registering them, so the translate caller keeps the
// `registerHandlerDef` act (and its graph scope) exactly where it was.
import type { AnchorDecl, AnchorOptions, DerivedDecl, DerivedExpr, LinkConfigNameHub } from './types.js'
import type { Node } from './node.js'

export interface LegacyComponentBinding {
  reference: string
  /** LOCAL injection path on the host node — legacy target vocabulary
   *  (§2.1: flat `props.<key>` is the only translate-time apply seam; other
   *  vocabulary paths are recognition-only gaps). NOT a second component
   *  name — the runtime duplex anchor shape is legacy-unexpressible (K1). */
  target?: string
  value?: unknown
}

/** K4 warnings channel — additive translate-time diagnostics; the translator
 *  never throws for well-formed-but-invalid semantics (TR-F2). */
export interface TranslatedWarning {
  code: string
  /** tree position, e.g. `root.children[2]` / `template.children[0]` /
   *  `content[0].content[1]` / `root.handlers[0]` */
  path?: string
}

/** Focused per-warning console.warn + additive K4 channel entry. */
export function warn(warnings: TranslatedWarning[], code: string, path: string | undefined, detail: string): void {
  warnings.push(path !== undefined ? { code, path } : { code })
  const at = path !== undefined ? ` at ${path}` : ''
  console.warn(`[legacy-translate] ${code}${at}: ${detail}`)
}

/** HANDLER-SEAM — legacy lifecycle hook names used as `handlers.<phase>`
 *  event suffixes: warned + skipped (N5 — the 3-phase set is closed; the
 *  legacy names have no event home). Mirrors the old Handler.ts phase list. */
const LEGACY_LIFECYCLE_EVENTS: ReadonlySet<string> = new Set([
  'beforeAssembly', 'afterAssembly', 'beforeRender', 'afterRender',
  'beforeInstantiate', 'afterInstantiate', 'beforePreprocessing',
  'afterPreprocessing', 'beforeValidation', 'afterValidation',
  'beforePostprocessing', 'afterPostprocessing', 'beforeComponentRouting',
  'afterComponentRouting', 'beforeSlotAssembly', 'afterSlotAssembly',
])

/** K8 NP1/D7 — target-syntax edges (component-target-skipped): `props.`,
 *  `props:name`, `props.name.`, bare `props`, dotted `props.a.b` keys, and
 *  the css trailing-dot forms (`css.`, `css.<member>.`). */

/** K8 (2026-08-20) — BLOCKED css-family targets (component-target-skipped):
 *  `css.classes` is the ONLY css-family seam (append); the whole dict, the
 *  element id and the inline-style paths refuse the write — batch css rides
 *  `target: 'type'` → prototype, `css.id` must never be set by component.
 *  `handlers` (whole-dict) and `component` (nested-binding) are NOT legacy
 *  import targets either — their bare forms fall through to the not-known
 *  warn (the member `handlers.<event>` and the type-seam prototype cover the
 *  real uses). */
const CSS_BLOCKED_TARGETS: ReadonlySet<string> = new Set(['css', 'css.id', 'css.style'])

/** One planned component binding: the anchor to create + the (optional)
 *  local-apply synthesis + the persisted apply path (K5 translate half) +
 *  the D7 anchor-layer seam target (F17). */
export interface BindingPlan {
  reference: string
  role: 'source' | 'target' | 'duplex'
  value?: unknown
  applyPath?: string | undefined
  synthesized?: DerivedDecl | undefined
  /** AUTH-SEAM — `handlers.afterAssembly` maps to the after-compile phase. */
  handlerPhase?: string | undefined
  /** HANDLER-SEAM (D6 un-park) — a `handlers.<event>` target's verbatim event
   *  suffix. */
  handlerEvent?: string | undefined
  /** D7/F17 — `type`/`content`/`children` seam targets: planned WITHOUT the
   *  component-target-gap warn; the seam target persists on the anchor
   *  options (`options.seam`) so assembly can distinguish seam candidates. */
  seam?: 'type' | 'content' | 'children' | undefined
}

/** A handler-def fact planned by `planBindings` — the PURE planner returns
 *  these instead of calling `registerHandlerDef`, so the translate caller
 *  keeps the registration act (and its graph scope) at the same point. */
export interface PlannedHandlerDef {
  reference: string
  def: { name: string; body: string; format: 'legacy' | 'modern' }
}

export interface BindingPlanResult {
  plans: BindingPlan[]
  count: number
  handlerDefs: PlannedHandlerDef[]
}

/** K1/K2 — classify one `target` string: returns the apply path + synthesized
 *  derived declaration for the flat `props.<key>` seam, the D7 anchor-layer
 *  seam target for `type`/`content`/`children`, or an empty apply for
 *  a warn+skip / recognition-only gap (the anchor is ALWAYS kept). */
export function classifyTarget(
  target: string,
  reference: string,
  authoredDerived: DerivedDecl | undefined,
  warnings: TranslatedWarning[],
  path: string,
): { applyPath?: string; synthesized?: DerivedDecl; seam?: 'type' | 'content' | 'children'; handlerEvent?: string; handlerPhase?: string } {
  if (target === 'type' || target === 'content' || target === 'children') {
    // D7/F17 — anchor-layer seam candidate: no gap warn, seam persisted
    return { seam: target }
  }
  if (target.startsWith('props.')) {
    const rest = target.slice('props.'.length)
    if (rest.length === 0) {
      warn(warnings, 'component-target-skipped', path, `target "${target}": empty props key (syntax edge); no apply`)
      return {}
    }
    if (rest.includes('.')) {
      warn(warnings, 'component-target-skipped', path, `target "${target}": dotted props keys have no write seam; no apply`)
      return {}
    }
    const key = rest
    if (key === 'id') {
      warn(warnings, 'component-target-skipped', path, `target "${target}": props.id collides with the reserved derived key; no apply`)
      return {}
    }
    if (reference.includes('.')) {
      warn(warnings, 'component-target-skipped', path, `reference "${reference}" is dotted — bindings.<ref> synthesis is impossible; no apply`)
      return {}
    }
    if (authoredDerived?.props?.[key] !== undefined) {
      // K2 — authored-derived wins: skip synthesis, no warn (deliberate)
      return {}
    }
    return { applyPath: target, synthesized: { props: { [key]: { $: `bindings.${reference}` } } } }
  }
  if (target === 'props' || target.startsWith('props:')) {
    warn(warnings, 'component-target-skipped', path, `target "${target}": malformed props form (syntax edge); no apply`)
    return {}
  }
  if (/^handlers\.[^.\s]+$/.test(target)) {
    // HANDLER-SEAM (D6 un-park, 2026-08-15): the event suffix verbatim — no
    // gap warn. LEGACY LIFECYCLE names as the suffix warn handler-phase-
    // unknown + skip (N5 — the 3-phase set is closed; event-only reuse).
    const event = target.slice('handlers.'.length)
    if (LEGACY_LIFECYCLE_EVENTS.has(event)) {
      // AUTH-SEAM (2026-08-15): `afterAssembly` is the ONE legacy lifecycle
      // name with a semantic home in the new 3-phase set — the consumer's
      // ASSEMBLY is its after-compile pass, so the binding maps to the
      // after-compile PHASE (the N5 carve-out). The other names stay
      // warn+skip (no home).
      if (event === 'afterAssembly') {
        return { handlerPhase: 'after-compile' }
      }
      warn(warnings, 'handler-phase-unknown', path, `target "${target}": "${event}" is a legacy lifecycle phase, not an event; binding skipped (N5)`)
      return {}
    }
    return { handlerEvent: event }
  }
  if (target === 'css.classes') {
    // CSS.CLASSES SEAM (2026-08-20) — the ONLY css-family deep-injection path.
    // Mirrors the flat `props.<key>` seam: plan the applyPath + synthesize a
    // `derived.css.classes = { $: 'bindings.<ref>' }` read (the compiled bake
    // APPENDS the resolved value onto the host's class list — node.ts
    // applyDerivedBake). Carve-outs mirror props.<key>: dotted reference,
    // authored-derived wins.
    if (reference.includes('.')) {
      warn(warnings, 'component-target-skipped', path, `reference "${reference}" is dotted — bindings.<ref> synthesis is impossible; no apply`)
      return {}
    }
    if (authoredDerived?.css?.classes !== undefined) {
      // authored-derived wins: skip synthesis, no warn (deliberate)
      return {}
    }
    return { applyPath: target, synthesized: { css: { classes: { $: `bindings.${reference}` } } } }
  }
  if (CSS_BLOCKED_TARGETS.has(target) || /^css\.style\.[^.\s]+$/.test(target)) {
    // K8 (2026-08-20) — BLOCKED css targets: warn + skip, never throw. The
    // whole-dict/batch form has no seam (type → prototype delivers def css);
    // `css.id` must not be set by component; `css.style.*` have no write seam.
    warn(warnings, 'component-target-skipped', path, `target "${target}" is a blocked css-family target (no component injection seam; batch css via target 'type' → prototype, css.id is never set by component); no apply`)
    return {}
  }
  if (target.startsWith('css.') && target.endsWith('.')) {
    // `css.` / `css.<member>.` are not valid labels by themselves — the sub
    // element must exist (2026-08-20, mirrors the `props.` empty-key edge)
    warn(warnings, 'component-target-skipped', path, `target "${target}": empty css sub-element (syntax edge); no apply`)
    return {}
  }
  warn(warnings, 'component-target-gap', path, `target "${target}" is not a known legacy target path; no apply`)
  return {}
}

/**
 * K1–K8 binding pipeline for ONE node's `component` value (single binding or
 * K7 array). Runs the K3 vacuous filter and the K8 pre-anchor duplicate
 * guards over the normalized list, then plans anchors + synthesis per
 * binding. Never throws for binding content (TR-F2).
 *
 * PURE (component-bind.md §2.3): handler-def facts are RETURNED, never
 * registered here — the translate caller performs `registerHandlerDef` with
 * its graph scope at the same point as before.
 */
export function planBindings(
  component: unknown,
  authoredDerived: DerivedDecl | undefined,
  warnings: TranslatedWarning[],
  path: string,
): BindingPlanResult {
  const plans: BindingPlan[] = []
  const handlerDefs: PlannedHandlerDef[] = []
  if (component === undefined || component === null) return { plans, count: 0, handlerDefs }
  // K7 array form + K3 Array.isArray carve-out: `component: []` is a valid
  // empty multi-binding list, NOT a vacuous binding
  const list: unknown[] = Array.isArray(component) ? component : [component]
  const seenReferences = new Set<string>()
  const seenTargets = new Set<string>()
  for (const raw of list) {
    const binding = (typeof raw === 'object' && raw !== null ? raw : null) as LegacyComponentBinding | null
    const reference = binding?.reference
    // K3 — vacuous trigger: reference must be a non-empty string
    if (typeof reference !== 'string' || reference.length === 0) {
      warn(warnings, 'component-binding-empty', path, 'binding lacks a non-empty string `reference`; no anchors created')
      continue
    }
    // K8 — duplicate reference: keep first, block the rest pre-anchor
    if (seenReferences.has(reference)) {
      warn(warnings, 'component-duplicate-reference', path, `reference "${reference}" is already bound on this node; duplicate blocked`)
      continue
    }
    seenReferences.add(reference)
    const target = typeof binding!.target === 'string' && binding!.target.length > 0 ? binding!.target : undefined
    // K8 — duplicate exact target path: keep first, block the rest pre-anchor
    if (target !== undefined) {
      if (seenTargets.has(target)) {
        warn(warnings, 'component-duplicate-target', path, `target "${target}" is already bound on this node; duplicate blocked`)
        continue
      }
      seenTargets.add(target)
    }
    // S19 (user directive 2026-08-15): a binding with BOTH value and target
    // is a DUPLEX (provider + consumer on one anchor), not a source — the
    // self-provider seam form `{reference, value, target: <seam>}` must plan
    // a duplex anchor so the seam flag is READ (the seam-detection sites
    // key on target/duplex/source)
    const plan: BindingPlan = {
      reference,
      role: binding!.value !== undefined ? (target !== undefined ? 'duplex' : 'source') : 'target',
    }
    if (binding!.value !== undefined) {
      plan.value = binding!.value
      // HANDLER-SEAM (D6 un-park): a def-shaped value ({name, body}) registers
      // as a handler def by reference — K3 superseded for THIS shape only.
      // FORMAT MARKER (decision 4): an explicit `format: 'legacy'|'modern'`
      // registers with the def; the seam default is 'legacy' (wrapped); any
      // other format value warns handler-format-invalid + falls back.
      const v = binding!.value as { name?: unknown; body?: unknown; format?: unknown }
      if (typeof v === 'object' && v !== null && typeof v.name === 'string' && v.name.length > 0 && typeof v.body === 'string') {
        const fmt = v.format
        let format: 'legacy' | 'modern' = 'legacy'
        if (fmt === 'legacy' || fmt === 'modern') {
          format = fmt
        } else if (fmt !== undefined) {
          warn(warnings, 'handler-format-invalid', path, `format "${String(fmt)}" is not 'legacy' or 'modern'; falling back to the seam default (legacy)`)
        }
        handlerDefs.push({ reference, def: { name: v.name, body: v.body, format } })
      }
    }
    if (target !== undefined) {
      const t = classifyTarget(target, reference, authoredDerived, warnings, path)
      plan.applyPath = t.applyPath
      plan.synthesized = t.synthesized
      plan.seam = t.seam
      plan.handlerEvent = t.handlerEvent
      plan.handlerPhase = t.handlerPhase
    }
    plans.push(plan)
  }
  return { plans, count: plans.length, handlerDefs }
}

/** Merge a plan's synthesized derived declarations into a base declaration
 *  (authored-derived wins — existing keys are never overridden). */
export function mergeSynthesized(base: DerivedDecl | undefined, plans: BindingPlan[]): DerivedDecl | undefined {
  let merged = base
  for (const plan of plans) {
    if (plan.synthesized) merged = mergeDecl(merged, plan.synthesized)
  }
  return merged
}

/** Merge an extra declaration into a base one, skipping keys that already
 *  exist (authored wins, no duplicate keys). Handles the props AND the css
 *  (css.classes seam, 2026-08-20) sub-declarations. */
export function mergeDecl(base: DerivedDecl | undefined, extra: DerivedDecl): DerivedDecl | undefined {
  const merged: { props?: Record<string, DerivedExpr>; css?: Record<string, DerivedExpr> } = {}
  let touched = false
  if (extra.props) {
    const props: Record<string, DerivedExpr> = { ...(base?.props ?? {}) }
    for (const [key, value] of Object.entries(extra.props)) {
      if (!(key in props)) props[key] = value
    }
    merged.props = props
    touched = true
  } else if (base?.props) {
    merged.props = base.props
    touched = true
  }
  if (extra.css) {
    const css: Record<string, DerivedExpr> = { ...(base?.css ?? {}) }
    for (const [key, value] of Object.entries(extra.css)) {
      if (!(key in css)) css[key] = value
    }
    merged.css = css
    touched = true
  } else if (base?.css) {
    merged.css = base.css
    touched = true
  }
  return touched ? merged : undefined
}

/** The anchor declarations for a planned binding set — the exact undo handle
 *  persisted on the layer (shared by the translate mint and the incremental
 *  `component-bind` op). */
export function planAnchorDecls(plans: BindingPlan[]): AnchorDecl[] {
  return plans.map((plan) => {
    const options: AnchorOptions = {}
    if (plan.applyPath !== undefined) options.applyPath = plan.applyPath
    if (plan.seam !== undefined) options.seam = plan.seam
    if (plan.handlerEvent !== undefined) options.handlerEvent = plan.handlerEvent
    if (plan.handlerPhase !== undefined) options.handlerPhase = plan.handlerPhase
    return { role: plan.role, target: plan.reference, options }
  })
}

/** Create the component anchors for the planned bindings (source for a
 *  provider, target for a consumer) and persist the K5 apply path + the D7
 *  seam target (F17 — `options.seam`, the same persistence channel as K5). */
export function applyPlans(node: Node, plans: BindingPlan[], hub: LinkConfigNameHub): void {
  for (const plan of plans) {
    const link = hub.linkFor(plan.reference, 'component')
    const options: Record<string, unknown> = {}
    if (plan.applyPath !== undefined) options.applyPath = plan.applyPath
    if (plan.seam !== undefined) options.seam = plan.seam
    if (plan.handlerEvent !== undefined) options.handlerEvent = plan.handlerEvent
    if (plan.handlerPhase !== undefined) options.handlerPhase = plan.handlerPhase
    if (plan.role === 'source' || plan.role === 'duplex') {
      const a = node.addAnchor(plan.role, plan.reference, options, link)
      if (a !== null && plan.value !== undefined) a.value = plan.value
    } else {
      node.addAnchor('target', plan.reference, options, link)
    }
  }
}

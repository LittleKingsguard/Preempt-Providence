// src/core/style.ts — the css.style LEAF (key spelling + the total normaliser).
//
// AN-51 (docs/specs/an51-css-style-object-review.md §5.4) — this module holds
// the three style helpers `kebabKey` / `serializeStyle` / `parseStyle` (moved
// here VERBATIM from translate.ts, which re-exports them so the public surface
// is unchanged) plus the TOTAL normaliser the css STATE boundary needs. It is a
// LEAF: no imports, so `node.ts` can enforce the invariant without adding an
// edge to the `node → legacy-handlers → translate → node` value cycle.
//
// The invariant (gate §5.1): `node.css.style` — hence `CompiledState.css.style`
// — is ALWAYS CSS text (or absent). The single enforcement point is
// `Node.compileLocal`'s css merge (gate §5.2); this module supplies the one
// helper every writer is normalised through.

/** D3/F8 — camelCase key → kebab-case; vendor-prefixed heads get the leading
 *  dash (`WebkitTransform` → `-webkit-transform`, `msTransition` →
 *  `-ms-transition`). Exported for the emit-side cssDef rule serializer
 *  (render-helpers) — one canonical kebab implementation.
 *  AN-51 §5.7 — a CSS CUSTOM PROPERTY (`--x`) is case-sensitive and is
 *  returned VERBATIM (never kebab-cased). */
export function kebabKey(key: string): string {
  if (key.startsWith('--')) return key
  const dashed = key.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)
  return dashed.startsWith('ms-') && key.startsWith('ms') ? `-${dashed}` : dashed
}

/** D3/F8 (reverse half) — kebab-case key back to the camelCase object key;
 *  a vendor-prefixed key (leading dash) capitalizes its first segment too
 *  (`-webkit-transform` → `WebkitTransform`).
 *  AN-51 §5.7 — a CSS CUSTOM PROPERTY (`--x`) is returned VERBATIM; the read
 *  side (`getNodeView().css.style`) is half of the read-modify-write path, so
 *  turning `--x` into `X` would re-serialise a correct write as `-x: …`. */
function camelKey(key: string): string {
  if (key.startsWith('--')) return key
  const parts = key.split('-').filter((p) => p.length > 0)
  if (parts.length === 0) return ''
  const start = key.startsWith('-') ? 1 : 0
  let out = parts[0]!
  for (let i = 1; i < parts.length; i++) {
    out += parts[i]![0]!.toUpperCase() + parts[i]!.slice(1)
  }
  if (start === 1) out = out[0]!.toUpperCase() + out.slice(1)
  return out
}

/** D3/F8 — serialize a `Record<string,string>` style OBJECT into the
 *  kebab-case `k: v;` CSS string the adapters/parser can interpret. The empty
 *  object serializes to `''`. Exported for the emit/ops units to reuse — the
 *  adapters never see the raw object. NOT total on its own (`String(v)` can
 *  throw): the state boundary uses `normalizeStyleValue` below. */
export function serializeStyle(style: Record<string, unknown>): string {
  const parts: string[] = []
  for (const [key, value] of Object.entries(style)) {
    parts.push(`${kebabKey(key)}: ${String(value)};`)
  }
  return parts.join(' ')
}

/** D3/F7 — parse a serialized style STRING back to the object; `;` splits
 *  entries EXCEPT inside `url(...)`; each entry splits on the FIRST `:` so
 *  values containing `:` survive. AN-51 §5.7 — custom properties keep their
 *  verbatim spelling. */
export function parseStyle(str: string): Record<string, string> {
  const out: Record<string, string> = {}
  const parts: string[] = []
  let buf = ''
  let urlDepth = 0
  for (let i = 0; i < str.length; i++) {
    const ch = str[i]!
    if (urlDepth === 0) {
      if (str.startsWith('url(', i)) {
        urlDepth = 1
        buf += 'url('
        i += 3
        continue
      }
      if (ch === ';') {
        parts.push(buf)
        buf = ''
        continue
      }
    } else if (ch === '(') {
      urlDepth++
    } else if (ch === ')') {
      urlDepth--
    }
    buf += ch
  }
  if (buf.trim() !== '') parts.push(buf)
  for (const part of parts) {
    const idx = part.indexOf(':')
    if (idx <= 0) continue
    const rawKey = part.slice(0, idx).trim()
    const key = rawKey.startsWith('--') ? rawKey : camelKey(rawKey)
    if (key.length === 0) continue
    out[key] = part.slice(idx + 1).trim()
  }
  return out
}

/** AN-51 §5.3 — the closed unrepresentable-value vocabulary. */
const CSS_STYLE_VALUE_INVALID = 'css-style-value-invalid'

/** The `css-style-value-invalid` warn signatures. MODULE-level and NEVER
 *  cleared (the `valueRecordDropSignatures` / `pathUnresolvedReferenceSignatures`
 *  pattern in node.ts): `compileLocal` runs on every layer write and every
 *  compile, so the repetition is bounded per PROCESS, not per document.
 *  Signature = `` `${code}\u0000${nodeId}\u0000${keys}` `` — short strings
 *  only, no value references. The caller passes the node id because this
 *  module owns no graph knowledge. */
const cssStyleValueInvalidSignatures = new Set<string>()

/** The named refusal (gate §5.3): ONE `console.warn` string (the repo's
 *  diagnostic channel), deduped per `(code, nodeId, keys)`. Never throws. */
function warnCssStyleValueInvalid(nodeId: string, keys: string): void {
  const signature = `${CSS_STYLE_VALUE_INVALID}\u0000${nodeId}\u0000${keys}`
  if (cssStyleValueInvalidSignatures.has(signature)) return
  cssStyleValueInvalidSignatures.add(signature)
  console.warn(
    `${CSS_STYLE_VALUE_INVALID} at ${nodeId}: css.style must be CSS text or a plain object of string|number|boolean values (offending: ${keys}); landing ''`,
  )
}

/** A PLAIN member object: non-null, non-array, `Object.prototype` prototype.
 *  A `null`-prototype object is DELIBERATELY excluded — its absent `toString`
 *  is what makes `String(v)` throw, so it is unrepresentable by the serializer
 *  (gate §5.3). May throw on an exotic proxy; the caller catches. */
function isPlainStyleObject(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object') return false
  if (Array.isArray(value)) return false
  return Object.getPrototypeOf(value) === Object.prototype
}

/** The keys whose members fall outside the declared domain
 *  (`string | number | boolean`). `Object.entries` invokes getters, so a
 *  throwing accessor surfaces to the caller's catch as an unrepresentable
 *  whole value. */
function unrepresentableMemberKeys(style: Record<string, unknown>): string[] {
  const bad: string[] = []
  for (const [key, member] of Object.entries(style)) {
    const kind = typeof member
    if (kind !== 'string' && kind !== 'number' && kind !== 'boolean') bad.push(key)
  }
  return bad
}

/** AN-51 §5.3/§5.4 — THE total `css.style` normaliser: `unknown` → CSS text.
 *  - a `string` returns UNCHANGED (idempotent — never re-serialised);
 *  - a plain object of `string | number | boolean` members serialises via
 *    `serializeStyle` (so `{}` → `''`, the authored-object behaviour);
 *  - everything else (`null`, arrays, functions, symbols, nested objects,
 *    `null`-prototype objects, top-level primitives) is UNREPRESENTABLE →
 *    `''` plus ONE `css-style-value-invalid` warn naming the node and the
 *    offending keys.
 *  TOTAL: it NEVER throws, even for a throwing `toString`/getter — the managed
 *  channel's containment rule (an escaped TypeError is the defect, not a
 *  failure mode). */
export function normalizeStyleValue(value: unknown, nodeId: string): string {
  if (typeof value === 'string') return value
  let text: string | null = null
  try {
    if (isPlainStyleObject(value)) {
      const bad = unrepresentableMemberKeys(value)
      if (bad.length === 0) text = serializeStyle(value)
      else {
        warnCssStyleValueInvalid(nodeId, bad.join(', '))
        return ''
      }
    }
  } catch {
    // a throwing getter / exotic proxy — fall through to the named refusal
    text = null
  }
  if (text === null) warnCssStyleValueInvalid(nodeId, '<value>')
  return text ?? ''
}

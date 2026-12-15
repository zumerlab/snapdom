import { isDocument } from '../utils/helpers.js'

/**
 * Lightweight CSS counter resolver for SnapDOM.
 * - Supports counter(name[, style]) and counters(name, sep[, style])
 * - counter-reset push vs replace (push if parent has that counter, replace otherwise)
 * - Carries state across siblings in document order
 * - OL/UL indexing (start, reversed, li[value])
 *
 * @module counter
 */

/**
 * Whether a `content` value calls counter() or counters(). The cheap gate before any walk.
 * @param {string} input
 * @returns {boolean}
 */
export function hasCounters(input) {
  return /\bcounter\s*\(|\bcounters\s*\(/.test(input || '')
}

/**
 * a, b, ..., z, aa, ab, ...
 * @param {number} n
 * @param {boolean} upper
 * @returns {string}
 */
function alpha(n, upper = false) {
  let s = '', x = Math.max(1, n)
  while (x > 0) { x--; s = String.fromCharCode(97 + (x % 26)) + s; x = Math.floor(x / 26) }
  return upper ? s.toUpperCase() : s
}

/**
 * Roman numerals (1..3999)
 * @param {number} n
 * @param {boolean} upper
 * @returns {string}
 */
function roman(n, upper = true) {
  const map = [[1000,'M'],[900,'CM'],[500,'D'],[400,'CD'],[100,'C'],[90,'XC'],[50,'L'],[40,'XL'],[10,'X'],[9,'IX'],[5,'V'],[4,'IV'],[1,'I']]
  let num = Math.max(1, Math.min(3999, n)), out = ''
  for (const [v, sym] of map) while (num >= v) { out += sym; num -= v }
  return upper ? out : out.toLowerCase()
}

/**
 * Format a counter value in a CSS counter-style keyword. Negative values keep their sign
 * (`-05` under decimal-leading-zero); alpha and roman clamp to 1, unknown styles print digits.
 * @param {number} value
 * @param {string} style
 * @returns {string}
 */
function formatCounter(value, style) {
  switch ((style || 'decimal').toLowerCase()) {
    case 'decimal': return String(value)
    case 'decimal-leading-zero': {
      const abs = Math.abs(value)
      return (value < 0 ? '-' : '') + (abs < 10 ? '0' : '') + String(abs)
    }
    // `lower-latin`/`upper-latin` are exact aliases of the -alpha forms (CSS Counter Styles
    // §6.1); without them an `a. b. c.` list captured as `1. 2. 3.`.
    case 'lower-alpha': case 'lower-latin': return alpha(value, false)
    case 'upper-alpha': case 'upper-latin': return alpha(value, true)
    case 'lower-roman': return roman(value, false)
    case 'upper-roman': return roman(value, true)
    // `none` prints nothing, and the bullet styles print the same symbol for every value
    // instead of the number (css-lists-3 counter(), css-counter-styles-3 predefined styles).
    case 'none': return ''
    case 'disc': return '\u2022'
    case 'circle': return '\u25E6'
    case 'square': return '\u25AA'
    default: return String(value)
  }
}

/**
 * Tokenizes a counter-reset / -set / -increment declaration into [name, value] pairs.
 * The grammar is `[<counter-name> <integer>?]+`, WHITESPACE-separated: splitting on commas
 * kept only the first counter of `chapter 0 section 0`. A name cannot start with a digit, so a
 * numeric token is the preceding name's value. Commas are tolerated as separators.
 * @param {string} decl
 * @param {number} dflt - value when a name carries no integer (0 for reset/set, 1 for increment)
 * @returns {Array<[string, number]>}
 */
export function counterPairs(decl, dflt) {
  const toks = (decl || '').trim().split(/[\s,]+/).filter(Boolean)
  const out = []
  for (let i = 0; i < toks.length; i++) {
    const name = toks[i]
    if (name === 'none') continue
    const next = toks[i + 1]
    const hasVal = next !== undefined && Number.isFinite(Number(next))
    out.push([name, hasVal ? Number(next) : dflt])
    if (hasVal) i++
  }
  return out
}

/**
 * The numbers a capture of `root` must give its list items. The clone has no list around it,
 * so an `<li>` whose list lies outside the capture restarted at 1: the root itself (#610) or
 * one a captured wrapper holds (#615). Counts that list as the page does, wrappers included:
 * the `<ol>`'s `start` (or, for `reversed`, its item count), a step per item, and an item's
 * own `counter-set` or `value`. Returns only the `<li>`s at or under `root` whose number the
 * clone would not reach by counting on its own; null when `root` sits in no list or is one.
 * Pinned by __tests__/module.counter.test.js and __tests__/core.prepare.listItemRoot.test.js.
 * @param {Element} root
 * @returns {Map<Element, number>|null}
 */
export function listItemOrdinals(root) {
  const list = !root.matches('ol,ul,menu') && root.parentElement?.closest('ol,ul,menu')
  return list ? numberList(list, root) : null
}

/** A partial clone needs just the overrides. Generated content needs every
 * ordinal of a reversed list, including the ones its native marker gets right. */
function numberList(list, root) {
  const ordered = list.tagName === 'OL'
  const reversed = ordered && list.hasAttribute('reversed')
  const start = ordered ? parseInt(list.getAttribute('start'), 10) : NaN
  const countAll = reversed && !Number.isFinite(start)
  const items = []
  for (const li of list.querySelectorAll('li')) {
    const inside = !root || root.contains(li)
    if (!inside && !countAll && (root.compareDocumentPosition(li) & 4)) break
    if (li.parentElement.closest('ol,ul,menu') !== list) continue
    const cs = getComputedStyle(li)
    if (!cs.display.includes('list-item') || li.checkVisibility?.() === false) continue
    const set = counterPairs(cs.counterSet, 0).find(([name]) => name === 'list-item')
    items.push([li, set ? set[1] : ordered ? parseInt(li.getAttribute('value'), 10) : NaN, inside, !!set])
  }
  const step = reversed ? -1 : 1
  let n = Number.isFinite(start) ? start - step : reversed ? items.length + 1 : 0
  let counted = 0
  const out = new Map()
  for (const [li, own, inside, authored] of items) {
    n = Number.isFinite(own) ? own : n + step
    if (!inside) continue
    // An author counter-set rides on the clone; anything else counts on by one there.
    if (!root || (!authored && n !== counted + 1)) out.set(li, n)
    counted = n
  }
  return out
}

/**
 * Build each Element's counter stacks in one DOM walk. Built lazily once per capture
 * (pseudo.js lazyCounterContext), so a page with no counter in a pseudo never walks.
 * Pinned by __tests__/module.counter.test.js.
 * @param {Document|Element} root
 * @returns {{ get(node: Element, name: string): number, getStack(node: Element, name: string): number[] }}
 */
export function buildCounterContext(root) {
  const nodeCounters = new WeakMap()
  const rootEl = isDocument(root) ? root.documentElement : root

  const isLi = (el) => el && el.tagName === 'LI'
  // The walk is already in document order. Carry each list's ordinal instead of counting
  // all previous siblings for every LI (quadratic), and continue from explicit li[value].
  const listOrdinals = new WeakMap()
  const cloneMap = (m) => {
    const out = new Map()
    for (const [k, arr] of m) out.set(k, arr.slice())
    return out
  }

  // Apply resets/increments/list-item given base map and the *parent* map (to decide push vs replace)
  const applyTo = (baseMap, parentMap, el) => {
    const map = cloneMap(baseMap)
    let cs
    try { cs = getComputedStyle(el) } catch { cs = el.style }

    // counter-reset
    let reset
    try { reset = cs?.counterReset } catch {}
    if (reset && reset !== 'none') {
      for (const [name, val] of counterPairs(reset, 0)) {
        const parentStack = parentMap.get(name)
        if (parentStack && parentStack.length) {
          const s = parentStack.slice() // nest on parent's stack
          s.push(val)
          map.set(name, s)
        } else {
          map.set(name, [val])         // replace any carried state
        }
      }
    }

    // counter-set (sets top value without creating a new scope)
    let set
    try { set = cs?.counterSet } catch {}
    if (set && set !== 'none') {
      for (const [name, val] of counterPairs(set, 0)) {
        const stack = map.get(name) || []
        if (stack.length === 0) stack.push(0)
        stack[stack.length - 1] = val
        map.set(name, stack)
      }
    }

    // counter-increment
    let inc
    try { inc = cs?.counterIncrement } catch {}
    if (inc && inc !== 'none') {
      for (const [name, by] of counterPairs(inc, 1)) {
        const stack = map.get(name) || []
        if (stack.length === 0) stack.push(0)
        stack[stack.length - 1] += by
        map.set(name, stack)
      }
    }

    // list-item for LI in OL/UL (start, li[value])
    try {
      if (isLi(el) && cs?.display.includes('list-item')) {
        // Its list, not its parent: an <li> in a wrapper <div> numbers on from its <ol> (#615).
        const p = el.parentElement?.closest('ol,ul,menu') || el.parentElement
        let previous = p && listOrdinals.get(p)
        let idx
        if (p?.reversed) {
          // The implicit start depends on later items. Resolve the list once.
          if (!previous) listOrdinals.set(p, previous = numberList(p))
          idx = previous.get(el)
          if (idx === undefined) return map
        } else {
          const start = p?.tagName === 'OL' ? parseInt(p.getAttribute('start'), 10) : NaN
          idx = previous === undefined ? (Number.isFinite(start) ? start : 1) : previous + 1
          const own = p?.tagName === 'OL' ? parseInt(el.getAttribute('value'), 10) : NaN
          if (Number.isFinite(own)) idx = own
          if (p) listOrdinals.set(p, idx)
        }
        const s = map.get('list-item') || []
        if (s.length === 0) s.push(0)
        s[s.length - 1] = idx
        map.set('list-item', s)
      }
    } catch {}

    return map
  }

  // Recursive build with (parentMap, carryMap) and carry state across siblings
  const build = (el, parentMap, carryMap) => {
    const curr = applyTo(carryMap, parentMap, el)
    nodeCounters.set(el, curr)

    let nextCarry = curr
    for (const child of el.children) {
      const childCarry = build(child, curr, nextCarry)
      nextCarry = childCarry
    }

    // A counter-reset scope stays in this subtree: cut each counter back to its incoming
    // depth for the next sibling, keeping increments and dropping new scopes.
    const siblingCarry = new Map()
    for (const [name, inStack] of carryMap) {
      const depth = inStack.length
      const finalStack = nextCarry.get(name)
      siblingCarry.set(name, finalStack && finalStack.length
        ? finalStack.slice(0, depth)
        : inStack.slice())
    }
    // A counter this element instantiated (an increment with none in scope, CSS Lists 3 §4.2)
    // reaches its following siblings. One a descendant instantiated stays inside: a second
    // list with no counter-reset counted on from the first (#609).
    for (const [name, finalStack] of nextCarry) {
      if (!siblingCarry.has(name) && finalStack.length && curr.has(name) && !parentMap.has(name)) {
        siblingCarry.set(name, finalStack.slice(0, 1))
      }
    }
    return siblingCarry
  }

  const empty = new Map()
  build(rootEl, empty, empty)

  // The context is per-capture (lazily built on sessionCache) and never outlives its
  // capture, so no cross-capture invalidation is needed here.
  return {
    /**
     * Get top value for counter name at given node.
     * @param {Element} node
     * @param {string} name
     */
    get(node, name) {
      const s = nodeCounters.get(node)?.get(name)
      return s && s.length ? s[s.length - 1] : 0
    },
    /**
     * Get full stack for counter name at given node.
     * @param {Element} node
     * @param {string} name
     */
    getStack(node, name) {
      const s = nodeCounters.get(node)?.get(name)
      return s ? s.slice() : []
    }
  }
}

// The separator of counters() is a string, and `", "` or `") "` are common ones: a `)` inside
// it must not end the call, and a `,` inside it must not split the arguments.
const COUNTER_CALL = /\b(counter|counters)\s*\(((?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|[^)"'])+)\)/g
const COUNTER_ARG = /(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|[^,"'])+/g

/**
 * Resolves counter()/counters() calls inside a content string for a specific node,
 * returning the content with counter() expanded but quoted-string tokens preserved.
 * pseudo.js joins the tokens and strips the quotes; with the quotes kept its tokenizer
 * drops the source whitespace between tokens (`counter(x) ")"`).
 *
 * @param {string} raw
 * @param {Element} node
 * @param {{get(node: Element, name: string): number, getStack(node: Element, name: string): number[]}} ctx
 * @returns {string} `raw` with the calls expanded; `'- '` when the context throws
 */
export function resolveCountersInContent(raw, node, ctx) {
  if (!raw || raw === 'none') return raw
  try {
    return raw.replace(COUNTER_CALL, (_, fn, args) => {
      const parts = (String(args).match(COUNTER_ARG) || []).map(s => s.trim())
      if (fn === 'counter') {
        const name = parts[0]?.replace(/^["']|["']$/g, '')
        const style = (parts[1] || 'decimal').toLowerCase()
        const v = ctx.get(node, name)
        return formatCounter(v, style)
      } else { // counters(name, sep, style?)
        const name = parts[0]?.replace(/^["']|["']$/g, '')
        const sep  = (parts[1]?.replace(/^["']|["']$/g, '')) ?? ''
        const style = (parts[2] || 'decimal').toLowerCase()
        const stack = ctx.getStack(node, name)
        if (!stack.length) return '' // empty, no trailing sep
        const pieces = stack.map(v => formatCounter(v, style))
        return pieces.join(sep)
      }
    })
  } catch {
    return '- '
  }
}

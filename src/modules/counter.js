import { isDocument } from '../utils/helpers.js'
import { pseudoGatesFor } from './authorStyles.js'

/**
 * Lightweight CSS counter resolver for SnapDOM.
 * - Supports counter(name[, style]) and counters(name, sep[, style])
 * - One walk in layout order: shadow roots and slots, ::before and ::after, no hidden boxes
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

const LATIN = 'abcdefghijklmnopqrstuvwxyz'
const GREEK = 'αβγδεζηθικλμνξοπρστυφχψω'

/**
 * a, b, ..., z, aa, ab, ...
 * @param {number} n
 * @param {string} letters
 * @returns {string}
 */
function alpha(n, letters) {
  if (n < 1) return String(n)
  let s = '', x = n
  while (x > 0) { x--; s = letters[x % letters.length] + s; x = Math.floor(x / letters.length) }
  return s
}

/**
 * Roman numerals (1..3999, digits outside it)
 * @param {number} n
 * @param {boolean} upper
 * @returns {string}
 */
function roman(n, upper = true) {
  const map = [[1000,'M'],[900,'CM'],[500,'D'],[400,'CD'],[100,'C'],[90,'XC'],[50,'L'],[40,'XL'],[10,'X'],[9,'IX'],[5,'V'],[4,'IV'],[1,'I']]
  if (n < 1 || n > 3999) return String(n)
  let num = n, out = ''
  for (const [v, sym] of map) while (num >= v) { out += sym; num -= v }
  return upper ? out : out.toLowerCase()
}

/**
 * Format a counter value in a CSS counter-style keyword. Negative values keep their sign
 * (`-05` under decimal-leading-zero); a value a style cannot write, and an unknown style, print
 * digits.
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
    case 'lower-alpha': case 'lower-latin': return alpha(value, LATIN)
    case 'upper-alpha': case 'upper-latin': return alpha(value, LATIN).toUpperCase()
    case 'lower-greek': return alpha(value, GREEK)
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
  if (!decl || decl === 'none') return []
  const toks = decl.trim().split(/[\s,]+/).filter(Boolean)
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

/** The children a box lays out: a host shows its shadow root's, a slot what is assigned to it. */
function flatChildren(el) {
  if (el.shadowRoot) return el.shadowRoot.children
  const assigned = el.localName === 'slot' ? el.assignedElements() : []
  return assigned.length ? assigned : el.children
}

/**
 * Build the counter stacks of each element, its ::before and its ::after, in one walk of the
 * page in the order it is laid out. A generated box counts like a child (CSS Lists 3): what
 * `h2::before` increments reaches the next `h2` only through a counter some ancestor holds.
 * Built lazily once per capture (pseudo.js lazyCounterContext), so a page with no counter in a
 * pseudo never walks. Every map is shared by the boxes that change nothing and never written.
 * Pinned by __tests__/module.counter.test.js and __tests__/module.pseudo.counterFlow.test.js.
 * @param {Document|Element} root
 * @returns {{ get(node: Element, name: string, pseudo?: string): number, getStack(node: Element, name: string, pseudo?: string): number[] }}
 */
export function buildCounterContext(root) {
  const counters = { '': new WeakMap(), '::before': new WeakMap(), '::after': new WeakMap() }
  // The walk is already in document order. Carry each list's ordinal instead of counting
  // all previous siblings for every LI (quadratic), and continue from explicit li[value].
  const listOrdinals = new WeakMap()

  /** The number of an <li> in its list (start, li[value], reversed), undefined for none. */
  const ordinalOf = (li) => {
    // Its list, not its parent: an <li> in a wrapper <div> numbers on from its <ol> (#615).
    const list = li.parentElement?.closest('ol,ul,menu') || li.parentElement
    if (!list) return 1
    const previous = listOrdinals.get(list)
    if (list.reversed) {
      // The implicit start depends on later items. Resolve the list once.
      const numbers = previous || numberList(list)
      listOrdinals.set(list, numbers)
      return numbers.get(li)
    }
    const ordered = list.tagName === 'OL'
    const start = ordered ? parseInt(list.getAttribute('start'), 10) : NaN
    const own = ordered ? parseInt(li.getAttribute('value'), 10) : NaN
    const n = Number.isFinite(own) ? own : previous !== undefined ? previous + 1 : Number.isFinite(start) ? start : 1
    listOrdinals.set(list, n)
    return n
  }

  /** The counters of one box: those that reach it, after its own reset, increment and set. */
  const applyTo = (base, parentMap, cs, li) => {
    let map = base
    const put = (name, outer, value) => {
      if (map === base) map = new Map(base)
      map.set(name, [...outer, value])
    }
    const top = (name) => map.get(name) || [0]
    const last = (stack) => stack[stack.length - 1]
    // A reset nests on the parent's counter, at the value it has reached, and replaces a sibling's.
    for (const [name, value] of counterPairs(cs.counterReset, 0)) {
      put(name, (base.get(name) || []).slice(0, parentMap.get(name)?.length || 0), value)
    }
    for (const [name, by] of counterPairs(cs.counterIncrement, 1)) put(name, top(name).slice(0, -1), last(top(name)) + by)
    for (const [name, value] of counterPairs(cs.counterSet, 0)) put(name, top(name).slice(0, -1), value)
    const ordinal = li?.tagName === 'LI' && cs.display.includes('list-item') ? ordinalOf(li) : undefined
    if (ordinal !== undefined) put('list-item', top('list-item').slice(0, -1), ordinal)
    return map
  }

  /** What a box leaves to its next sibling. A counter-reset scope stays inside: each counter is
   *  cut back to its incoming depth. A counter the box itself made (an increment with none in
   *  scope, CSS Lists 3 §4.2) goes on; one made inside it does not, or a second list with no
   *  counter-reset counts on from the first (#609). */
  const leave = (carry, own, last, parentMap) => {
    if (last === carry) return carry
    const out = new Map()
    for (const [name, stack] of carry) out.set(name, (last.get(name) || stack).slice(0, stack.length))
    for (const [name, stack] of last) {
      if (!out.has(name) && own.has(name) && !parentMap.has(name)) out.set(name, stack.slice(0, 1))
    }
    return out
  }

  const generated = (el, pseudo, parentMap, carry) => {
    const gate = pseudoGatesFor(el)[pseudo.slice(2)]
    if (gate !== null) {
      if (gate === '') return carry
      try { if (!el.matches(gate)) return carry } catch { /* unparsable at match time, so probe */ }
    }
    const cs = getComputedStyle(el, pseudo)
    if (cs.display === 'none' || cs.content === 'none' || cs.content === 'normal') return carry
    const own = applyTo(carry, parentMap, cs, null)
    counters[pseudo].set(el, own)
    return leave(carry, own, own, parentMap)
  }

  /** Numbers an element and all it holds, and returns what its next sibling starts from. */
  const build = (el, parentMap, carry) => {
    const cs = getComputedStyle(el)
    if (cs.display === 'none') return carry // no box, no counting
    const own = applyTo(carry, parentMap, cs, el)
    counters[''].set(el, own)
    let last = generated(el, '::before', own, own)
    for (const child of flatChildren(el)) last = build(child, own, last)
    last = generated(el, '::after', own, last)
    return leave(carry, own, last, parentMap)
  }

  const none = new Map()
  build(isDocument(root) ? root.documentElement : root, none, none)

  const getStack = (node, name, pseudo = '') => counters[pseudo].get(node)?.get(name)?.slice() || []
  return { get: (node, name, pseudo) => getStack(node, name, pseudo).pop() ?? 0, getStack }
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
 * @param {{get(node: Element, name: string, pseudo?: string): number, getStack(node: Element, name: string, pseudo?: string): number[]}} ctx
 * @param {string} [pseudo] - '::before' or '::after', for the counters of that box
 * @returns {string} `raw` with the calls expanded; `'- '` when the context throws
 */
export function resolveCountersInContent(raw, node, ctx, pseudo) {
  if (!raw || raw === 'none') return raw
  try {
    return raw.replace(COUNTER_CALL, (_, fn, args) => {
      const parts = (String(args).match(COUNTER_ARG) || []).map(s => s.trim())
      if (fn === 'counter') {
        const name = parts[0]?.replace(/^["']|["']$/g, '')
        const style = (parts[1] || 'decimal').toLowerCase()
        const v = ctx.get(node, name, pseudo)
        return formatCounter(v, style)
      } else { // counters(name, sep, style?)
        const name = parts[0]?.replace(/^["']|["']$/g, '')
        const sep  = (parts[1]?.replace(/^["']|["']$/g, '')) ?? ''
        const style = (parts[2] || 'decimal').toLowerCase()
        const stack = ctx.getStack(node, name, pseudo)
        if (!stack.length) return '' // empty, no trailing sep
        const pieces = stack.map(v => formatCounter(v, style))
        return pieces.join(sep)
      }
    })
  } catch {
    return '- '
  }
}

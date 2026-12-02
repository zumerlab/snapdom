/**
 * Text truncation, baked into the live text before the clone is taken.
 *
 * Firefox and Safari ignore `-webkit-line-clamp` and `text-overflow: ellipsis` in a
 * foreignObject, so the ellipsis is baked into the real node and undone after cloning. The one
 * place the pipeline writes the LIVE tree: writes keep node identity (#485), and undo spares
 * text the page changed meanwhile. Pinned by __tests__/module.lineClamp.test.js.
 * @module lineClamp
 */

import { isSafari } from '../utils/browser.js'
import { noteSelfWrite } from '../utils/ownership.js'

/** The undo every no-op exit returns; one shared function, so the walk can leave it out. */
const NONE = () => {}

/**
 * Bake text truncation for the element AND every descendant CSS would truncate:
 * multi-line `-webkit-line-clamp` and single-line `text-overflow: ellipsis`.
 * Fixes #386 (nested clamp) and #431 (single-line ellipsis on Safari/Firefox).
 *
 * @param {Element} el - Root element (and its subtree) to process
 * @param {{left:number,top:number,right:number,bottom:number}|null} [clipRect] - Clip mode:
 *   prune subtrees painting entirely outside this viewport-coords window (their clamp work
 *   is discarded with the culled clone anyway).
 * @returns {() => void} Combined undo function
 */
export function lineClampTree(el, clipRect) {
  if (!el) return NONE
  const undos = []
  const cuts = []
  // 200px of slack around the clip window, the same margin capture.js gives the font walk.
  const M = 200
  function walk(node) {
    if (clipRect) {
      const r = node.getBoundingClientRect()
      if (r.width > 0 || r.height > 0) {
        const right = Math.max(r.right, r.left + (node.scrollWidth || 0))
        const bottom = Math.max(r.bottom, r.top + (node.scrollHeight || 0))
        if (right < clipRect.left - M || r.left > clipRect.right + M ||
            bottom < clipRect.top - M || r.top > clipRect.bottom + M) return
      }
    }
    // Both passes act only on a plain-text container: no element child, some child node.
    if (node.firstElementChild === null && node.firstChild !== null) {
      // One computed-style read per node, shared by both passes (hot path).
      const cs = getComputedStyle(node)
      const u1 = lineClamp(node, cs)
      if (u1 !== NONE) undos.push(u1)
      // Baked after the walk, all together: see bakeCuts.
      if (cs.textOverflow === 'ellipsis') cuts.push(node, cs)
    }
    for (let c = node.firstElementChild; c; c = c.nextElementSibling) walk(c)
  }
  walk(el)
  const open = []
  for (let i = 0; i < cuts.length; i += 2) {
    const cut = ellipsisCut(cuts[i], cuts[i + 1])
    if (cut) open.push(cut)
  }
  if (open.length) undos.push(...bakeCuts(open))
  return () => undos.forEach((u) => u())
}

/**
 * Apply a multi-line ellipsis ONLY if the target element declares
 * -webkit-line-clamp/line-clamp. Uses the real layout (scrollHeight) and
 * mutates the ORIGINAL node briefly (binary search on text + '…'),
 * then returns an undo() that restores everything right after cloning.
 *
 * @param {Element} el
 * @param {CSSStyleDeclaration} [cs]
 * @returns {() => void} undo function (no-op if nothing changed)
 */
export function lineClamp(el, cs) {
  if (!el) return NONE
  cs = cs || getComputedStyle(el)

  const lines = getClamp(cs)
  if (lines <= 0) return NONE

  if (!isPlainTextContainer(el)) return NONE

  // Mutates the live element's text nodes in place (never textContent, #485).
  const text = textNodeWriter(el)
  const original = text.text

  // Measure the REAL line height, not CSS: `normal` depends on font metrics, and in a
  // -webkit-box the line never shrinks below the strut (line-height:18px on 20px text lays out
  // taller). A guess clamps to the wrong line count (#443).
  const pad = vpad(cs)
  text.write('X')
  const perLine = el.scrollHeight - pad
  text.restore()
  const lineH = perLine > 0 ? perLine : usedLineHeightPx(cs)
  const targetH = Math.round(lineH * lines + pad)
  // scrollHeight is an integer, so the probe can be half a pixel short per line: Firefox lays
  // 14px Arial at 16.45px, two lines read 33 against a target of 32, and the clamp cut to one
  // (#529). Still far short of a whole extra line.
  const slack = 0.5 * (lines + 1)

  // Already fits in N lines: do nothing, same as the native clamp
  if (el.scrollHeight <= targetH + slack) {
    return NONE
  }

  // Binary search over the prefix length that fits with an ellipsis.
  let lo = 0, hi = original.length, best = -1
  while (lo <= hi) {
    const mid = (lo + hi) >> 1
    text.write(original.slice(0, safeCut(original, mid)) + '…')
    // Reading scrollHeight forces layout.
    if (el.scrollHeight <= targetH + slack) {
      best = mid; lo = mid + 1
    } else {
      hi = mid - 1
    }
  }

  // Apply the best cut (when nothing fits, only the ellipsis is left)
  const written = (best >= 0 ? original.slice(0, safeCut(original, best)) : '') + '…'
  text.write(written)

  // Return undo() so the original DOM is restored after cloning
  return undoText(el, written, text)
}

/**
 * Bake a single-line `text-overflow: ellipsis`, lineClamp on the horizontal
 * axis, for a nowrap, overflow-clipped plain-text container that overflows.
 * Resolved for every engine, since Firefox/Safari skip it (#431).
 *
 * @param {Element} el
 * @param {CSSStyleDeclaration} [cs]
 * @returns {() => void} undo function (no-op if nothing changed)
 */
export function textEllipsis(el, cs) {
  const cut = el ? ellipsisCut(el, cs || getComputedStyle(el)) : null
  return cut ? bakeCuts([cut])[0] : NONE
}

/**
 * Read, without a write, what one overflowing single-line ellipsis box needs: its text, which
 * end the cut keeps, and a first guess of how many characters fit, taken from range rects on
 * the layout the page already has.
 *
 * @param {Element} el
 * @param {CSSStyleDeclaration} cs
 * @returns {{el: Element, text: ReturnType<typeof textNodeWriter>, keep: (k: number) => string,
 *   lo: number, hi: number, best: number, mid: number, tries: number, done: boolean}|null}
 *   null when CSS would not truncate the box
 */
function ellipsisCut(el, cs) {
  if (cs.textOverflow !== 'ellipsis') return null
  // Single-line ellipsis: content must not wrap and must be clipped.
  if (cs.whiteSpace !== 'nowrap' && cs.whiteSpace !== 'pre') return null
  if (cs.overflowX !== 'hidden' && cs.overflowX !== 'clip') return null

  if (!isPlainTextContainer(el)) return null

  // It already fits, so the native clamp would do nothing either.
  const over = el.scrollWidth - el.clientWidth
  if (over <= 0.5) return null

  // Mutates the live element's text nodes in place (never textContent, #485).
  const text = textNodeWriter(el)
  const original = text.text
  const n = original.length
  // The browser cuts at the line's END edge and keeps what sits at its start edge. Text
  // running against the box's direction (Arabic in an LTR box) shows its LOGICAL END there,
  // so keeping the prefix would capture the wrong end.
  const keepEnd = startsWithLogicalEnd(el, cs, text.nodes)
  const keep = (k) => {
    if (!keepEnd) {
      const i = safeCut(original, k)
      return original.slice(0, i) + joiner(original, i) + '…'
    }
    const i = safeStart(original, n - k)
    return joiner(original, i) + original.slice(i) + '…'
  }

  // The guess: the longest kept run whose rect leaves room for an ellipsis taken as 1em.
  // `over` is measured against the whole text, so whatever the engine counts into
  // scrollWidth besides the text (padding, indent) cancels out.
  const range = el.ownerDocument.createRange()
  const point = (set, k) => {
    for (const node of text.nodes) {
      if (k <= node.data.length) return set.call(range, node, k)
      k -= node.data.length
    }
  }
  const width = (from, to) => {
    point(range.setStart, from)
    point(range.setEnd, to)
    return range.getBoundingClientRect().width
  }
  // Measured at the indices keep() cuts at: an offset inside a surrogate pair reads either side.
  const kept = (k) => keepEnd ? width(safeStart(original, n - k), n) : width(0, safeCut(original, k))
  const room = width(0, n) - over - (parseFloat(cs.fontSize) || 0)
  let lo = 0, hi = n
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1
    if (kept(mid) <= room) lo = mid
    else hi = mid - 1
  }
  // WebKit clips the rect of a partial range where the page's own ellipsis starts, so every
  // run past that cut reads one width: the shortest run that reaches it is the cut.
  const cap = kept(lo)
  if (lo > 0 && kept(lo - 1) === cap) {
    for (hi = lo, lo = 0; lo < hi;) {
      const mid = (lo + hi) >> 1
      if (kept(mid) >= cap) hi = mid
      else lo = mid + 1
    }
  }

  return { el, text, keep, lo: 0, hi: n, best: -1, mid: lo, tries: 0, done: false }
}

/**
 * Find the longest text that fits each box with its ellipsis, and leave it written.
 *
 * Every probe is a write followed by a `scrollWidth` read, and the read lays out whatever the
 * write dirtied. WebKit lays out the whole table for one cell (a table part is never a layout
 * root there), so a bisection per box was 8 to 17 table layouts per cell: about 1 s of one
 * task for 12 cells in Safari 27.2 (#592). Here all boxes are written, then all are read, so
 * a round costs one layout whatever the number of boxes, and the guess of ellipsisCut ends
 * most boxes in two rounds: it fits, one character more does not. A guess that is off walks
 * two steps and then bisects what is left. A 400-row table with 15 cut cells in the clip
 * window, per capture: Chromium 145 to 33 ms, Firefox 197 to 35, Safari 27.0.1 152 to 65 (515
 * to 130 at 1,500 rows), the same text kept on each. Pinned by `__tests__/module.lineClamp.test.js`.
 *
 * @param {NonNullable<ReturnType<typeof ellipsisCut>>[]} cuts
 * @returns {(() => void)[]} one undo per box
 */
function bakeCuts(cuts) {
  let open = cuts
  while (open.length) {
    for (const c of open) c.text.write(c.keep(c.mid))
    const next = []
    for (const c of open) {
      if (c.done) continue
      const fits = c.el.scrollWidth <= c.el.clientWidth + 0.5
      if (fits) { c.best = c.mid; c.lo = c.mid + 1 } else c.hi = c.mid - 1
      if (c.lo > c.hi) {
        // When nothing fits, only the ellipsis is left: keep(0).
        const last = Math.max(c.best, 0)
        c.done = true
        if (last === c.mid) continue
        c.mid = last
      } else {
        c.mid = c.tries++ < 2 ? (fits ? c.lo : c.hi) : (c.lo + c.hi) >> 1
      }
      next.push(c)
    }
    open = next
  }
  return cuts.map((c) => undoText(c.el, c.keep(c.mid), c.text))
}

/* helpers */

/** Restore the pre-clamp text, unless the page wrote the node during the awaited clone: a
 *  blind restore would silently undo the app's update. */
function undoText(el, written, text) {
  return () => {
    if (el.textContent === written) text.restore()
  }
}

/**
 * Rewrites an element's text WITHOUT replacing its text nodes.
 *
 * Never `el.textContent = value`: it replaces the text node, and frameworks holding it (React,
 * Vue, Svelte) later fail with `NotFoundError: Failed to execute 'removeChild'` (#485).
 * Callers pass isPlainTextContainer(), so the string in the first node and the rest blanked
 * lays out like a textContent write.
 *
 * @param {Element} el
 * @returns {{text: string, write: (value: string) => void, restore: () => void}}
 */
function textNodeWriter(el) {
  const nodes = []
  for (let n = el.firstChild; n; n = n.nextSibling) {
    if (n.nodeType === Node.TEXT_NODE) nodes.push(n)
  }
  const original = nodes.map((n) => n.data)
  return {
    nodes,
    text: original.join(''),
    write(value) {
      nodes[0].data = value
      for (let i = 1; i < nodes.length; i++) nodes[i].data = ''
      for (let i = 0; i < nodes.length; i++) noteSelfWrite(nodes[i], original[i], nodes[i].data)
    },
    restore() {
      for (let i = 0; i < nodes.length; i++) nodes[i].data = original[i]
    },
  }
}

/** A cut index that never splits a surrogate pair: a lone surrogate makes encodeURIComponent
 *  reject the WHOLE capture ("URIError: URI malformed"). Apply it to the emitted slice too,
 *  not only the probes: the last probe is not necessarily the winner. */
function safeCut(text, n) {
  if (n <= 0 || n >= text.length) return n
  const c = text.charCodeAt(n - 1)
  return c >= 0xd800 && c <= 0xdbff ? n - 1 : n
}

/** The suffix counterpart of safeCut: a start index that never orphans a low surrogate. */
function safeStart(text, n) {
  if (n <= 0 || n >= text.length) return n
  const c = text.charCodeAt(n)
  return c >= 0xdc00 && c <= 0xdfff ? n - 1 : n
}

// Scripts whose letters join (Arabic, Syriac, Thaana, N'Ko, Mongolian and the Arabic
// presentation forms).
const JOINING = /[\u0600-\u08FF\u1800-\u18AF\uFB50-\uFDFF\uFE70-\uFEFF]/

/**
 * A zero-width joiner when the cut at `i` splits a word of a joining script. Chromium and
 * Firefox truncate the shaped line, so the cut letter keeps its joined form; a plain cut gave
 * it the wider final form, one character fewer than the page (Arabic in a 220px box). WebKit
 * reshapes the truncated text and matches the plain cut, so it gets none.
 */
function joiner(text, i) {
  return i > 0 && i < text.length && JOINING.test(text[i - 1]) && JOINING.test(text[i]) && !isSafari()
    ? '\u200D'
    : ''
}

/**
 * Whether the line's start edge shows the logical end of the text: its last visible
 * character sits nearer that edge than its first. Two range reads, only on boxes that
 * overflow with an ellipsis. Pinned by __tests__/snapdom.rtl.test.js.
 * @param {Element} el
 * @param {CSSStyleDeclaration} cs
 * @param {Text[]} nodes - the element's text nodes, in order
 */
function startsWithLogicalEnd(el, cs, nodes) {
  let first = null, last = null
  for (const n of nodes) {
    const a = n.data.search(/\S/)
    if (a < 0) continue
    if (!first) first = [n, a]
    last = [n, n.data.length - n.data.trimEnd().length]
  }
  if (!first) return false
  const range = el.ownerDocument.createRange()
  const rectOf = (node, start, end) => {
    range.setStart(node, start)
    range.setEnd(node, end)
    return range.getBoundingClientRect()
  }
  const [fn, fa] = first
  const [ln, trail] = last
  const lastEnd = ln.data.length - trail
  const head = rectOf(fn, fa, Math.min(fn.data.length, fa + 1))
  const tail = rectOf(ln, Math.max(0, lastEnd - 1), lastEnd)
  const box = el.getBoundingClientRect()
  if (cs.direction === 'rtl') {
    const edge = box.right - (parseFloat(cs.borderRightWidth) || 0) - (parseFloat(cs.paddingRight) || 0)
    return Math.abs(tail.right - edge) < Math.abs(head.right - edge)
  }
  const edge = box.left + (parseFloat(cs.borderLeftWidth) || 0) + (parseFloat(cs.paddingLeft) || 0)
  return Math.abs(tail.left - edge) < Math.abs(head.left - edge)
}

/** `-webkit-line-clamp` or `line-clamp` as a positive integer, 0 when neither is set. */
function getClamp(cs) {
  let v = cs.getPropertyValue('-webkit-line-clamp') || cs.getPropertyValue('line-clamp')
  v = (v || '').trim()
  const n = parseInt(v, 10)
  return Number.isFinite(n) && n > 0 ? n : 0
}

/** Line height from CSS alone, the fallback when the one-glyph probe measured nothing: px as
 *  is, unitless and % against font-size, `normal` as 1.2 times it. */
function usedLineHeightPx(cs) {
  const lh = (cs.lineHeight || '').trim()
  const fs = parseFloat(cs.fontSize) || 16
  if (!lh || lh === 'normal') return Math.round(fs * 1.2)
  if (lh.endsWith('px')) return parseFloat(lh)
  if (/^\d+(\.\d+)?$/.test(lh)) return Math.round(parseFloat(lh) * fs)
  if (lh.endsWith('%')) return Math.round((parseFloat(lh) / 100) * fs)
  return Math.round(fs * 1.2)
}

/** Vertical padding in px; scrollHeight includes it, the line count must not. */
function vpad(cs) {
  return (parseFloat(cs.paddingTop) || 0) + (parseFloat(cs.paddingBottom) || 0)
}

/** Plain text container: no element children, only text nodes and whitespace. */
function isPlainTextContainer(el) {
  if (el.childElementCount > 0) return false
  return Array.from(el.childNodes).some(n => n.nodeType === Node.TEXT_NODE)
}

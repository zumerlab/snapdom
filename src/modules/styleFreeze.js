/**
 * Rewrites of a style snapshot that make the clone lay out like the page inside the SVG:
 * the scrollbar gutter, a border-box freeze for clipped boxes, the one-line pin, and the
 * height strip for wrappers. Called from getSnapshot and inlineAllStyles (styles.js); each
 * function carries the issue and the measurement it comes from.
 * @module styleFreeze
 */

import { getStyle, isHTMLEl, shadowHost, uaChromeOf, uaBorderFollowsColor } from '../utils/index.js'
import { isFirefox } from '../utils/browser.js'
import { CHROME_PROP } from './styleScan.js'
import { authorPaints } from './authorStyles.js'

/**
 * #498: on a content-box scroll container computed width/height leave out classic scrollbars,
 * so a box frozen bare loses their width and grows a scrollbar the live page does not have.
 * The measured gutters go back in; overlay scrollbars (macOS) measure 0. Runs once per fresh
 * snapshot (getSnapshot): `snap` is the object the cache keeps.
 * Pinned by __tests__/snapdom.issue498.test.js and __tests__/snapdom.issue508.test.js.
 * @param {Element} source
 * @param {CSSStyleDeclaration} pre
 * @param {Record<string,string>} snap
 * @returns {boolean|undefined} true when a gutter was added
 */
export function addScrollbarGutter(source, pre, snap) {
  const ox = pre.getPropertyValue('overflow-x')
  const oy = pre.getPropertyValue('overflow-y')
  if ((ox === 'visible' || !ox) && (oy === 'visible' || !oy)) return
  if (pre.getPropertyValue('box-sizing') === 'border-box') return
  if (typeof source.clientWidth !== 'number' || !source.offsetWidth) return
  const px = (v) => parseFloat(v) || 0
  const vGutter = source.offsetWidth - source.clientWidth -
    px(pre.getPropertyValue('border-left-width')) - px(pre.getPropertyValue('border-right-width'))
  const hGutter = source.offsetHeight - source.clientHeight -
    px(pre.getPropertyValue('border-top-width')) - px(pre.getPropertyValue('border-bottom-width'))
  const bump = (prop, gutter) => {
    const v = snap[prop]
    if (!v || !v.endsWith('px')) return
    const n = parseFloat(v)
    if (Number.isFinite(n)) snap[prop] = `${Math.round((n + gutter) * 1000) / 1000}px`
  }
  // offset* and client* are integers, each rounded by under a pixel, so with no scrollbar the
  // difference still reaches 1.5: at devicePixelRatio 2.75 (borders 0.727px) a 47.636px row
  // measured 48 - 46 - 1.4545 = 0.545 and every #508 row grew by it. No classic scrollbar is
  // narrower than 2px.
  if (vGutter >= 2) { bump('width', vGutter); bump('inline-size', vGutter) }
  if (hGutter >= 2) { bump('height', hGutter); bump('block-size', hGutter) }
  return vGutter >= 2 || hGutter >= 2
}

export const BORDER_WIDTHS = ['border-top-width', 'border-right-width', 'border-bottom-width', 'border-left-width']
const BOX_SIZES = ['width', 'inline-size', 'height', 'block-size']

/**
 * Freeze the BORDER box of a content-box element whose borders the page snapped to a fraction:
 * at devicePixelRatio 2.625 a `1px` border reads `0.761905px` (Chrome, WebKit), the 1x svg image
 * snaps it again to 1px, and a frozen content box moves every outer edge (#508: fifty
 * `border: 1px` rows grew 24px on a phone). Chromium and Firefox also lay out at the live DPR
 * (`layoutZoom`, engines/svg.js); this pass is what keeps WebKit right.
 * Pinned by __tests__/snapdom.issue508.test.js.
 * @param {Element} el
 * @param {CSSStyleDeclaration} style - the live computed style
 * @param {Record<string, string>} snap
 * @returns {string} the axes switched from auto to hidden ('x', 'y', 'xy'), or ''
 */
export function freezeBorderBox(el, style, snap) {
  // Runs on every node, so the gate is a string test on the snapshot: a resolved fractional
  // width always carries a '.', an integer one never does.
  if (!BORDER_WIDTHS.some((p) => snap[p]?.includes('.'))) return ''
  // box-sizing and overflow are the two values this writes, so a twin's copy may already
  // hold the converted ones: those come from the live style. Everything else in `snap` is
  // this node's own read (re-read, or identical between twins by construction).
  if (style.getPropertyValue('box-sizing') === 'border-box') return ''
  if (snap.display === 'inline') return ''
  // Min and max sizes change meaning under border-box and are not re-read for twins.
  for (const axis of ['width', 'height']) {
    const min = snap[`min-${axis}`]
    const max = snap[`max-${axis}`]
    if ((min && min !== '0px' && min !== 'auto') || (max && max !== 'none')) return ''
  }
  const px = (p) => parseFloat(snap[p]) || 0
  // A cell of a collapsed table holds half of each border, its neighbour the other half: with
  // both in full every row grew (six rows 4.8px at a devicePixelRatio of 1.25).
  const share = snap['border-collapse'] === 'collapse' && snap.display === 'table-cell' ? 0.5 : 1
  const extraX = px('padding-left') + px('padding-right') + (px('border-left-width') + px('border-right-width')) * share
  const extraY = px('padding-top') + px('padding-bottom') + (px('border-top-width') + px('border-bottom-width')) * share
  const vertical = (snap['writing-mode'] || 'horizontal-tb') !== 'horizontal-tb'
  for (const prop of BOX_SIZES) {
    const v = snap[prop]
    if (!v || !v.endsWith('px')) continue
    const x = prop === 'width' || (prop === 'inline-size' && !vertical) || (prop === 'block-size' && vertical)
    const extra = x ? extraX : extraY
    snap[prop] = `${Math.round((parseFloat(v) + extra) * 1000) / 1000}px`
  }
  snap['box-sizing'] = 'border-box'
  // The content box ends up to a pixel short of its live content, and an `auto` scroller
  // showed a bar for that sliver under every #508 row (Chrome). An idle axis clips as hidden,
  // returned for the twin signature because it depends on content, not identity.
  let clipped = ''
  if (style.getPropertyValue('overflow-x') === 'auto') {
    const idle = el.scrollWidth <= el.clientWidth
    snap['overflow-x'] = idle ? 'hidden' : 'auto'
    if (idle) clipped += 'x'
  }
  if (style.getPropertyValue('overflow-y') === 'auto') {
    const idle = el.scrollHeight <= el.clientHeight
    snap['overflow-y'] = idle ? 'hidden' : 'auto'
    if (idle) clipped += 'y'
  }
  return clipped
}

const INLINE_BORDER_BOX = ['box-sizing', ...BOX_SIZES, 'overflow-x', 'overflow-y']
const INLINE_BORDER_BOX_RE = /(?:box-sizing|width|height|inline-size|block-size|overflow(?:-[xy])?)\s*:/i

/**
 * Carry freezeBorderBox's values onto the clone's inline declarations of the same props.
 * The clone keeps the source's style attribute, and an inline `height:10px` outranks the
 * class: under the class's border-box it shrank each #508 row by its borders instead.
 * @param {Element} source
 * @param {Element} clone
 * @param {Record<string, string>} snap
 */
export function syncInlineBorderBox(source, clone, snap) {
  // One test on the SOURCE's attribute text: seven CSSOM reads per node were 4 ms of a 107 ms
  // capture of 6,000 bordered, inline-styled nodes, and the clone's attribute, re-serialized
  // on every read, 8 ms.
  if (!INLINE_BORDER_BOX_RE.test(source.getAttribute('style'))) return
  for (const p of INLINE_BORDER_BOX) {
    if (clone.style.getPropertyValue(p) && snap[p]) {
      clone.style.setProperty(p, snap[p], clone.style.getPropertyPriority(p))
    }
  }
}

/**
 * A box that paints or clips: a background, a vertical border or padding, or an overflow
 * other than visible.
 * @param {CSSStyleDeclaration} cs
 * @returns {boolean}
 */
function hasBox(cs) {
  if (cs.backgroundImage && cs.backgroundImage !== 'none') return true
  if (cs.backgroundColor && cs.backgroundColor !== 'rgba(0, 0, 0, 0)' && cs.backgroundColor !== 'transparent') return true
  if ((parseFloat(cs.borderTopWidth) || 0) > 0) return true
  if ((parseFloat(cs.borderBottomWidth) || 0) > 0) return true
  if ((parseFloat(cs.paddingTop) || 0) > 0) return true
  if ((parseFloat(cs.paddingBottom) || 0) > 0) return true
  const ob = cs.overflowBlock || cs.overflowY || 'visible'
  return ob !== 'visible'
}

/** The longhand that stops wrapping without touching white-space collapsing, where supported. */
export const ONE_LINE_PROP = typeof CSS !== 'undefined' && CSS.supports?.('text-wrap-mode', 'nowrap') ? 'text-wrap-mode' : 'white-space'

/**
 * Keep a shrink-to-fit box on one line in the clone when its text is on one line live (#516:
 * Firefox at devicePixelRatio 2.727 laid "aa bb" out under 1/60px wider and wrapped it). Do not
 * widen the box instead: across a row in a shrink-to-fit parent a 1/60px nudge accumulates and
 * wrapped rows of two (#491). With no soft wrap live, `nowrap` can only overflow sub-pixel, the
 * #474 trade. Pinned by __tests__/snapdom.issue516.test.js and
 * __tests__/regression.oneLinePinDescendants.test.js.
 * @param {Element} source
 * @param {Element} clone
 * @param {Record<string,string>} snap
 * @param {boolean} flexItem
 * @param {object} session - the capture's sessionCache
 */
export function freezeOneLine(source, clone, snap, flexItem, session) {
  const mode = snap['text-wrap-mode'] || snap['white-space'] || ''
  const noWrap = mode === 'nowrap' || mode === 'pre' || (ONE_LINE_PROP === 'white-space' && mode !== 'normal')
  const pinned = session.oneLine ||= new WeakSet()
  // Every element under a pin gets its own inline pin: the base reset restates
  // `white-space:normal` per tag (ALWAYS_PROPS), so inherited, "Home" broke into "Hom / e"
  // (conciv-dev/conciv#764). Parents are cloned first, so the parent alone tells. A box that
  // cannot wrap live carries its own mode in its class rule.
  if (pinned.has(source.parentElement)) {
    pinned.add(source)
    if (!noWrap && clone.style) clone.style.setProperty(ONE_LINE_PROP, 'nowrap')
    return
  }
  const display = snap.display || ''
  if (!flexItem && !display.startsWith('inline-') && (snap.float || 'none') === 'none' &&
    snap.position !== 'absolute' && snap.position !== 'fixed') return
  if (noWrap) return
  if ((snap['writing-mode'] || 'horizontal-tb') !== 'horizontal-tb' || !clone.style) return
  if (!textOnOneLine(source, snap, session)) return
  pinned.add(source)
  clone.style.setProperty(ONE_LINE_PROP, 'nowrap')
}

/** Letters, digits and plain punctuation: text with no soft wrap opportunity in it. Escapes,
 *  not the characters: a classic script in a page that is not UTF-8 reads them as another range,
 *  a SyntaxError that left `snapdom` undefined. Pinned by scripts/verify-legacy-bundle.mjs. */
export const UNBREAKABLE_TEXT = /^[\w\u00C0-\u024F.,:;!?'"()%]*$/

/**
 * Whether every text run under `el` sits on one line box. False on whatever it cannot vouch
 * for (a <br>, a textarea, a shadow root, over 64 runs, no text, a content box taller than two
 * runs). Under a rotation only one bare text node can vouch, since it returns one rect per line
 * at any angle (the rotated chip of the site's compare scene wrapped at zero slack).
 * @param {Element} el
 * @param {Record<string,string>} snap
 * @param {object} session - the capture's sessionCache
 * @returns {boolean}
 */
function textOnOneLine(el, snap, session) {
  const content = el.clientHeight - (parseFloat(snap['padding-top']) || 0) - (parseFloat(snap['padding-bottom']) || 0)
  // Three lines' worth of its own font already rules out one line: skips the walk under a
  // branch of a deep tree, which would read 64 runs to learn as much.
  if (content > 3 * (parseFloat(snap['font-size']) || 16)) return false
  // Letters, digits and plain punctuation hold no break opportunity: nothing to pin, nothing
  // to read. Most single-word labels and every number end here.
  if (snap['word-break'] === 'normal' && snap['overflow-wrap'] === 'normal' &&
    UNBREAKABLE_TEXT.test(el.textContent.trim())) return false
  const doc = el.ownerDocument || document
  const walker = doc.createTreeWalker(el, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT)
  // One Range for the pass. Chromium and WebKit visit every Range of the document on each node
  // removal until it is collected, and backdropFilter.js removes a node per culled subtree:
  // with a Range per call, 1,000 rows under 20 frosted panels took 418 ms, with one 225.
  // Pinned by __tests__/module.styleFreeze.oneRange.test.js.
  const range = session.range ||= doc.createRange()
  let first = null
  let tall = 0
  let runs = 0
  let rects = 0
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    if (n.nodeType === 1) {
      if (n.shadowRoot || n.localName === 'br' || n.localName === 'textarea') return false
      continue
    }
    if (!/\S/.test(n.data)) continue
    if (++runs > 64) return false
    range.selectNodeContents(n)
    for (const r of range.getClientRects()) {
      if (!r.height) continue
      rects++
      first ||= r
      // Runs on one line (mixed sizes, sub/sup) overlap by more than half; stacked lines do not.
      if (Math.min(first.bottom, r.bottom) - Math.max(first.top, r.top) < Math.min(first.height, r.height) / 2) return false
      tall = Math.max(tall, r.height)
    }
  }
  if (!first) return false
  const axes = axesOf(el, session.axes ||= new WeakMap())
  if (axes === SKEWED) return runs === 1 && rects === 1 && !el.childElementCount
  // Runs are measured in page pixels, the content box in layout pixels.
  const scale = axes === SCALED && el.offsetHeight ? el.getBoundingClientRect().height / el.offsetHeight : 1
  return content * scale <= 2 * tall
}

/** axesOf results: rotated or skewed somewhere up the chain, untouched, scaled or zoomed. */
export const SKEWED = 0
export const PLAIN = 1
export const SCALED = 2

/**
 * How `el` and its ancestors transform it, memoized per capture since siblings share every
 * ancestor (the uncached walk was 4.2 of 64 ms on the deep-tree scene). Under a rotation, lines
 * stacked in layout can overlap on the page's vertical axis and pass for one.
 * @param {Element} el
 * @param {WeakMap<Element, number>} memo
 * @returns {number} SKEWED, PLAIN or SCALED
 */
export function axesOf(el, memo) {
  let v = memo.get(el)
  if (v !== undefined) return v
  const cs = getStyle(el)
  const t = cs.transform
  const m = t && t !== 'none' ? t.slice(t.indexOf('(') + 1, -1).split(',').map(parseFloat) : null
  // matrix(a, b, c, d, e, f) / matrix3d: b and c (m12, m21) are the rotation and skew terms.
  if ((cs.rotate && cs.rotate !== 'none') || (m && (t.startsWith('matrix3d') ? m[1] || m[4] : m[1] || m[2]))) v = SKEWED
  else {
    const parent = el.parentElement || shadowHost(el)
    v = parent ? axesOf(parent, memo) : PLAIN
    if (v === PLAIN && ((cs.scale && cs.scale !== 'none') || (cs.zoom && cs.zoom !== '1') ||
      (m && (t.startsWith('matrix3d') ? m[0] !== 1 || m[5] !== 1 : m[0] !== 1 || m[3] !== 1)))) v = SCALED
  }
  memo.set(el, v)
  return v
}

/**
 * Flex/grid item (reads the parent's display, one getComputedStyle).
 * @param {Element} el
 */
export function isFlexOrGridItem(el) {
  const p = el.parentElement
  if (!p) return false
  // getStyle memoizes in cache.computedStyle; raw getComputedStyle forced a fresh resolution
  // per node on every capture (even on snapshot-cache hits).
  const pd = getStyle(p).display || ''
  return pd.includes('flex') || pd.includes('grid')
}

/**
 * Whether the element has in-flow content of its own. Not `textContent` (it sees text inside
 * absolutely positioned descendants) nor scrollHeight (floored at clientHeight): trusting
 * either collapsed a wrapper of out-of-flow children to 0 and pulled every later section up
 * over it.
 * @param {Element} el
 */
function hasFlowFast(el) {
  // Only direct text nodes belong to this element's flow.
  for (let n = el.firstChild; n; n = n.nextSibling) {
    if (n.nodeType === 3 && /\S/.test(n.nodeValue)) return true
  }
  const f = el.firstElementChild, l = el.lastElementChild
  if ((f && f.tagName === 'BR') || (l && l.tagName === 'BR')) return true

  // An element child contributes flow content only when it is itself in flow. getStyle
  // memoizes per node, and this runs only after the cheap text/<br> paths miss.
  for (let c = el.firstElementChild; c; c = c.nextElementSibling) {
    const s = getStyle(c)
    if (s.display === 'none') continue
    const pos = s.position
    if (pos !== 'absolute' && pos !== 'fixed') return true
  }
  return false
}

/**
 * Height this block would take with `height: auto`, from the live layout, or NaN when nothing
 * in flow could be measured. Valid only past stripHeightForWrappers' guards: with no vertical
 * padding, border or overflow the children's margins collapse through, so the auto height runs
 * from its top edge to the lowest in-flow bottom.
 * @param {Element} el
 * @param {number} top - the element's top edge, from getBoundingClientRect
 * @returns {number}
 */
function autoContentHeight(el, top) {
  let bottom = -Infinity
  let range = null
  for (let n = el.firstChild; n; n = n.nextSibling) {
    if (n.nodeType === 3) {
      if (!/\S/.test(n.nodeValue || '')) continue
      range = range || document.createRange()
      range.selectNode(n)
      const r = range.getBoundingClientRect()
      if (r.width || r.height) bottom = Math.max(bottom, r.bottom)
      continue
    }
    if (n.nodeType !== 1) continue
    const s = getStyle(n)
    if (s.display === 'none') continue
    const pos = s.position
    if (pos === 'absolute' || pos === 'fixed') continue
    if (s.float && s.float !== 'none') continue
    // A `display: contents` child has no box of its own: measure what it holds.
    if (s.display === 'contents') {
      range = range || document.createRange()
      range.selectNodeContents(n)
      bottom = Math.max(bottom, range.getBoundingClientRect().bottom)
    } else bottom = Math.max(bottom, n.getBoundingClientRect().bottom)
  }
  return bottom === -Infinity ? NaN : bottom - top
}

/**
 * A <col> or <colgroup> resolves `width` to the columns it spans, yet the property sizes each
 * of them: frozen, `<col span="2">` made both columns as wide as the pair and a 253px table
 * came out 423px, and a <colgroup>'s total reached each <col> without a width of its own. The
 * computed value is the author's per-column width, or `auto`, where the cells' floors already
 * hold the columns. A single <col> keeps its resolved width: it is that column's.
 * @param {Element} el - a <colgroup>, or a <col> spanning several columns
 * @param {Record<string, any>} snap
 */
function restoreColumnWidth(el, snap) {
  let width
  try { width = el.computedStyleMap().get('width').toString() } catch { /* no Typed OM: dropped */ }
  snap.width = snap['inline-size'] = width && width !== 'auto' ? width : undefined
}

const SHADED_BORDER = new Set(['inset', 'outset', 'ridge', 'groove'])
const BORDER_SIDES = ['top', 'right', 'bottom', 'left'].map((side) => [`border-${side}-style`, `border-${side}-color`])
/**
 * Blink shades an inset, outset, ridge or groove border from a light grey for as long as its
 * colour is still `currentcolor`. The resolved colour says otherwise: an <hr> reads
 * rgb(128, 128, 128) and, frozen, was shaded from that, 44 over 128 where the page shows 154
 * over 238. Neither computed style nor Typed OM keeps the keyword, so a shaded side in the
 * text colour is traced to who set it: an author rule or the style attribute that names a
 * colour (authorPaints), else the UA sheet, which names one for a <button> and none for an
 * <hr>. Where the author scan cannot say, the UA's answer stands.
 * @param {Element} el
 * @param {Record<string, any>} snap
 */
export function keepCurrentBorderColor(el, snap) {
  let named
  for (const [style, color] of BORDER_SIDES) {
    if (!SHADED_BORDER.has(snap[style]) || snap[color] !== snap.color) continue
    if (named === undefined) named = authorPaints(el, true) === true || !uaBorderFollowsColor(el)
    if (named) return
    snap[color] = 'currentcolor'
  }
}

/** Tags freezeByTag has a rewrite for: the column boxes, the table, the native controls. */
export const TAG_FREEZES = new Set(['col', 'colgroup', 'table', 'input', 'button', 'select', 'textarea', 'progress', 'meter'])
/** Inputs the clone draws itself, or that paint nothing. */
const DRAWN_INPUT = /^(?:checkbox|radio|range|color|hidden|image)$/
/**
 * The rewrites that belong to one tag, behind a single lookup in getSnapshot: six name reads
 * per node cost the recapture of a 250-row table 1 of 20 ms.
 *
 * A control gets its UA paint back. The base reset and the class restate its background and
 * border as author rules, and every engine drops a control's native look for an author border
 * or background: fields and buttons came out in a dark 2px frame, <progress> as a green slab.
 * Where the live values are the UA's own and no author rule sets one, `revert` keeps them out
 * of the author origin. A control the page painted keeps its frozen values. Where the scan
 * cannot say (authorPaints), equal values are taken for an unpainted control.
 * @param {Element} el - an element whose tag is in TAG_FREEZES
 * @param {CSSStyleDeclaration} cs
 * @param {Record<string, any>} snap
 * @returns {boolean|undefined} true when a control's paint was handed back
 */
export function freezeByTag(el, cs, snap) {
  const tag = el.localName
  if (tag === 'colgroup' || tag === 'col') {
    if (tag === 'colgroup' || el.span > 1) restoreColumnWidth(el, snap)
    return
  }
  if (tag === 'table') {
    // `height` sizes a table's row grid, and its used height counts the captions too: frozen,
    // the rows shared a caption's 18px out and came out 30px for 21. The rows carry their own.
    if (el.caption) snap.height = snap['block-size'] = undefined
    return
  }
  if (DRAWN_INPUT.test(el.type)) return
  const ua = uaChromeOf(el, cs.colorScheme)
  for (const prop in ua) if (cs.getPropertyValue(prop) !== ua[prop]) return
  // The UA's values, yet a rule that declares them paints the control all the same:
  // `input { background: white }` leaves it in the dark frame on the page too.
  if (authorPaints(el, false)) return
  for (const prop in snap) if (CHROME_PROP.test(prop)) snap[prop] = undefined
  snap.background = snap.border = snap['border-radius'] = 'revert'
  return true
}

const WRAPPER_TAGS = new Set(['div', 'section', 'article', 'main', 'aside', 'header', 'footer', 'nav'])
/**
 * Best-effort: drop height/block-size on transparent flow wrappers so margin collapsing
 * still works, without breaking KaTeX, Orbit, or layouts with an explicit height.
 * Pinned by __tests__/module.styles.stripHeightForWrappers.test.js, stylesheet-height and
 * abspos-wrapper.
 *
 * @param {Element} el
 * @param {CSSStyleDeclaration} cs
 * @param {Record<string, any>} snap
 */
export function stripHeightForWrappers(el, cs, snap) {
  // 1) Only div/section/article/main/aside/header/footer/nav (no ol/ul/li: list layout).
  // Before the inline-height read: the tag test is a string compare, the read two DOM calls.
  // toLowerCase, not localName: an XHTML `<DIV>` keeps its uppercase localName.
  // Any other plain block joins them when its last child carries a bottom margin: frozen, a
  // <details>, <form>, <address> or custom element kept that margin inside and pulled what
  // follows up by it (16px after `<details><p>`).
  if (!el.tagName) return
  // The snapshot's display first: it is a plain read, and it spares every cell, row and
  // inline box the DOM getter.
  if (!WRAPPER_TAGS.has(el.tagName.toLowerCase())) {
    if (snap.display !== 'block') return
    const last = el.lastElementChild
    if (!last || getStyle(last).marginBottom === '0px') return
  }

  // 2) Respect an author inline height
  if (isHTMLEl(el) && el.style && el.style.height) return

  // 2c) aspect-ratio derives the height from the width; keep it
  if (cs.aspectRatio && cs.aspectRatio !== 'none' && cs.aspectRatio !== 'auto') return

  // 3) Orbit: leave the height alone when the element is a flex/grid container
  const disp = cs.display || ''
  if (disp.includes('flex') || disp.includes('grid')) return

  // 4) Positioned, transformed, painted, or a flex/grid item: leave it. No replaced-element
  // guard: the tag allow-list in (1) admits no img/canvas/video/iframe/svg/object/embed.

  const pos = cs.position
  if (pos === 'absolute' || pos === 'fixed' || pos === 'sticky') return
  if (cs.transform !== 'none') return
  if (hasBox(cs)) return
  if (isFlexOrGridItem(el)) return

  // 5) Leave hiding / accessibility wrappers alone (KaTeX, screen-reader hacks, and so on)
  const overflowX = cs.overflowX || cs.overflow || 'visible'
  const overflowY = cs.overflowY || cs.overflow || 'visible'
  if (overflowX !== 'visible' || overflowY !== 'visible') return

  const clip = cs.clip
  if (clip && clip !== 'auto' && clip !== 'rect(auto, auto, auto, auto)') return

  if (cs.visibility === 'hidden' || cs.opacity === '0') return

  // 6) Only wrappers with in-flow content of their own
  if (!hasFlowFast(el)) return

  // 6b) Drop the height only when it equals what `height: auto` gives; otherwise the author
  // set it, wherever from. Not `el.scrollHeight`: it returns the padding-box height when the
  // content is shorter, so a `height: 400px` around one line read as auto and the rest of the
  // canvas came out blank. Last: it measures, and hasBox has made the measurement valid.
  // Rects are in visual px and the computed height in the element's own: under an ancestor's
  // `zoom` or scale every wrapper kept its height. The width ratio brings the measure back,
  // and under a rotation it is far from 1 either way, so the height stays.
  const usedH = parseFloat(cs.height)
  const box = el.getBoundingClientRect()
  const k = el.offsetWidth ? box.width / el.offsetWidth : 1
  const autoH = autoContentHeight(el, box.top) / (Math.abs(k - 1) < 0.01 ? 1 : k)
  const TOL = 2
  if (Number.isFinite(usedH) && Number.isFinite(autoH) && Math.abs(usedH - autoH) > TOL) return

  // Gecko lays an open <details> out no taller than its summary inside an SVG image, and what
  // follows climbed 49px over its content. There the height stays, and the margin that left
  // through the box rides on it.
  if (el.localName === 'details' && isFirefox()) {
    const through = getStyle(el.lastElementChild).marginBottom
    if (parseFloat(through) > (parseFloat(snap['margin-bottom']) || 0)) snap['margin-bottom'] = through
    return
  }

  // 7) Now drop height and block-size from the snapshot. Assigned, not deleted: a twin's
  // snapshot inherits from its identity's (getSnapshot), and a delete would uncover that one.
  snap.height = undefined
  snap['block-size'] = undefined
}

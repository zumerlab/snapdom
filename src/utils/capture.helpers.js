/**
 * What the clone needs done to it, between deepClone and the render engine.
 *
 * Root-only fixes (`stripRootShadows`, `neutralizeRootZoom`, `neutralizeRootMarginCollapse`),
 * the fixed/sticky re-anchoring clip mode needs, the height estimate for excludeMode:'remove',
 * the XHTML scrub the serializer depends on, opt-in reconciliation against the live tree, and
 * the CSS both engines share (`assembleCaptureCSS`). Everything here writes the CLONE and
 * reads the live element. The one live-DOM write is the hidden measurement wrapper reconcile
 * mounts and removes.
 * @module utils/capture.helpers
 */

import { debugWarn, getStyle, collectUsedTagNames, generateDedupedBaseCSS, isHTMLEl, isSVGEl, isShadowRoot } from './index.js'
import { cache } from '../core/cache.js'
import { env } from '../core/changes.js'
import { markInternalNode } from './ownership.js'
import { splitTopLevel } from '../modules/styleScan.js'
import {
  bboxWithOriginFull,
  parseTransformOriginPx,
  readIndividualTransforms,
  readTotalTransformMatrix
} from './transforms.helpers.js'

// Clones whose box was frozen by freezeViewportPositioned. Their branch may have lost a
// transform that the live source still carries, so the reconcile pass has to compare layout
// boxes there instead of visual rects (#489).
const viewportFrozenClones = new WeakSet()

/**
 * Resolves the `clip` option to a rect in viewport coordinates (same space as
 * getBoundingClientRect), or null when absent/invalid.
 * @param {Element} element - capture root (its ownerDocument's window defines the viewport)
 * @param {"viewport"|{x:number,y:number,width:number,height:number}|null|undefined} clip
 * @returns {{left:number,top:number,right:number,bottom:number,width:number,height:number}|null}
 */
export function resolveClipRect(element, clip) {
  if (!clip) return null
  const doc = element.ownerDocument || document
  const win = doc.defaultView || window
  let x, y, w, h
  if (clip === 'viewport') {
    x = 0
    y = 0
    // clientWidth/Height exclude classic scrollbars; innerWidth would add a blank gutter
    w = doc.documentElement?.clientWidth || win.innerWidth
    h = doc.documentElement?.clientHeight || win.innerHeight
  } else if (typeof clip === 'object') {
    x = (Number(clip.x) || 0) - (win.scrollX || 0)
    y = (Number(clip.y) || 0) - (win.scrollY || 0)
    w = Number(clip.width)
    h = Number(clip.height)
  } else {
    return null
  }
  if (!(w > 0 && h > 0)) return null
  // WebKit's rects under `zoom` are not in window pixels (windowRect): the window moves to
  // where the root's own rect lives, which is where the rects it is compared with live too.
  const zoom = usedZoom(element)
  if (zoom !== 1 && element.currentCSSZoom === undefined) {
    const sx = win.scrollX || 0, sy = win.scrollY || 0
    x = (x + sx) / zoom - sx
    y = (y + sy) / zoom - sy
    w /= zoom
    h /= zoom
  }
  return { left: x, top: y, width: w, height: h, right: x + w, bottom: y + h }
}

/** Shadow-piercing parent (slot/light-tree children resolve via parentElement first). */
function composedParent(n) {
  if (n.parentElement) return n.parentElement
  const rn = n.getRootNode && n.getRootNode()
  return isShadowRoot(rn) ? rn.host : null
}

/**
 * The zoom an element renders under: currentCSSZoom, or where it is missing (WebKit) the
 * product of the `zoom` of the element and its ancestors.
 * @param {Element} el
 * @returns {number}
 */
function usedZoom(el) {
  if (el.currentCSSZoom !== undefined) return el.currentCSSZoom
  let zoom = 1
  for (let n = el; n; n = composedParent(n)) zoom *= parseFloat(getStyle(n).zoom) || 1
  return zoom
}

/**
 * An element's bounding rect in window pixels. WebKit reports it in the element's own zoomed
 * pixels with the window's scroll taken off unscaled, (window position + scroll) / zoom -
 * scroll: under `html { zoom: 1.25 }` scrolled by 1500px, a fixed header at the top of the
 * window reads top -300 and <html> top -1500 (Playwright's WebKit 26.0).
 * Clip culling (core/clone.js) compares the raw rects, so in WebKit a clip under a zoom that
 * is not on the root still culls by them.
 * @param {Element} el
 * @param {number} zoom - usedZoom(el)
 * @returns {{left: number, top: number, width: number, height: number}}
 */
function windowRect(el, zoom) {
  const r = el.getBoundingClientRect()
  if (zoom === 1 || el.currentCSSZoom !== undefined) return r
  const win = el.ownerDocument.defaultView
  const sx = win.scrollX || 0, sy = win.scrollY || 0
  return { left: (r.left + sx) * zoom - sx, top: (r.top + sy) * zoom - sy, width: r.width * zoom, height: r.height * zoom }
}

/** Ancestor test that crosses shadow boundaries, through composedParent. */
function composedContains(root, node) {
  for (let n = node; n; n = composedParent(n)) if (n === root) return true
  return false
}

/**
 * Nearest composed ancestor that forms a containing block for absolute/fixed boxes in the
 * clone: positioned, transformed, filtered, perspective, will-change of those, or contain.
 */
function findCBAncestor(node, root) {
  for (let a = composedParent(node); a && a !== root; a = composedParent(a)) {
    if ((a?.nodeType !== 1)) break
    const acs = getStyle(a)
    if (acs.display !== 'contents' && (acs.position !== 'static' || containsFixed(acs))) return a
  }
  return null
}

/** Whether a box is the containing block even of fixed descendants. */
function containsFixed(acs) {
  return (acs.transform && acs.transform !== 'none') ||
    (acs.filter && acs.filter !== 'none') ||
    (acs.backdropFilter && acs.backdropFilter !== 'none') ||
    (acs.perspective && acs.perspective !== 'none') ||
    /transform|perspective|filter/.test(acs.willChange || '') ||
    /layout|paint|strict|content/.test(acs.contain || '')
}

/** Displays of a table row or row group. */
const TABLE_ROW = /^table-(row|row-group|header-group|footer-group)$/

/** A style signature (getStyleKey, utils/css.js) of an absolute or fixed box. */
const OUT_OF_FLOW_SIGNATURE = /(?:^|;)position:(absolute|fixed)(?:;|$)/

/**
 * Move the boxes anchored above a static root, whose left/top count from a containing block the
 * capture leaves out, to where the page shows them: from the foreignObject's origin, the root
 * starts at `padL`,`padT`. In a body capture, the absolute ones with none below the body and
 * the fixed ones: with the default body margin they landed 8px low and right. In any other, the
 * absolute ones: a badge placed from a card around the captured element landed as far off as
 * the element is from the card's edge. Computed left/top are used values on all three engines,
 * so they win over right/bottom, and a burst recapture lands in the same place.
 * Pinned by __tests__/snapdom.bodyExtent.test.js and core.capture.outsideAnchor.test.js.
 * @param {Element} root - the captured element
 * @param {Map<Node, Node>} nodeMap - clone to source
 * @param {Map<Element, string>} styleMap - clone to style signature
 * @param {WeakMap<Element, CSSStyleDeclaration>} styleCache
 * @param {number} padL
 * @param {number} padT
 * @param {{left: number, top: number}|null} room - a body's margins, null for any other root
 */
export function anchorPagePositioned(root, nodeMap, styleMap, styleCache, padL, padT, room) {
  // A scrolled root has its out-of-flow boxes re-anchored by prepareClone already.
  if (root.scrollTop || root.scrollLeft) return
  const rootCs = styleCache.get(root) || getStyle(root)
  if (containsFixed(rootCs)) return
  const rootContainsAbsolute = rootCs.position !== 'static'
  const isBody = !!room
  if (!isBody) {
    if (rootContainsAbsolute) return
    // From the padding box of the containing block, in the root's own pixels.
    const zoom = usedZoom(root)
    const r = windowRect(root, zoom)
    const scale = root.offsetWidth && Math.abs(r.width / zoom - root.offsetWidth) >= 1 ? r.width / root.offsetWidth : zoom
    const cb = findCBAncestor(root, null)
    const view = root.ownerDocument.defaultView
    const from = cb ? windowRect(cb, usedZoom(cb)) : { left: -view.scrollX, top: -view.scrollY }
    room = {
      left: (r.left - from.left) / scale - (cb ? cb.clientLeft - cb.scrollLeft : 0),
      top: (r.top - from.top) / scale - (cb ? cb.clientTop - cb.scrollTop : 0),
    }
  }
  const dx = padL - room.left, dy = padT - room.top
  const kinds = new Map()
  for (const [cloneEl, orig] of nodeMap) {
    const key = styleMap.get(cloneEl)
    if (!key) continue
    let kind = kinds.get(key)
    if (kind === undefined) kinds.set(key, kind = OUT_OF_FLOW_SIGNATURE.exec(key)?.[1] || '')
    if (!kind || (kind === 'absolute' ? rootContainsAbsolute : !isBody)) continue
    if (viewportFrozenClones.has(cloneEl)) continue
    let anchored = false
    for (let a = composedParent(orig); a && a !== root && a.nodeType === 1; a = composedParent(a)) {
      const acs = styleCache.get(a) || getStyle(a)
      if ((kind === 'absolute' && acs.position !== 'static') || containsFixed(acs)) { anchored = true; break }
    }
    if (anchored) continue
    const cs = styleCache.get(orig) || getStyle(orig)
    const left = parseFloat(cs.left)
    const top = parseFloat(cs.top)
    if (dx && Number.isFinite(left)) cloneEl.style.left = `${left + dx}px`
    if (dy && Number.isFinite(top)) cloneEl.style.top = `${top + dy}px`
  }
}

/**
 * Residual 2D matrix an element's clone still carries once its translation is discarded:
 * individual rotate/scale (applied before `transform`, per css-transforms-2) times the
 * computed transform, composed directly: reading back a computed style would lose the
 * individual props. Returns null on parse failure.
 * @param {string} baseTransform - computed transform ('' when none)
 * @param {{rotate:string, scale:any, translate:any}} ind
 * @returns {DOMMatrix|null}
 */
export function composeResidual2D(baseTransform, ind) {
  try {
    // Share keyword/unit/3D handling with the root bbox. Individual translation is omitted
    // deliberately: gBCR already contributes it to the frozen element's page position.
    return readTotalTransformMatrix({ baseTransform, rotate: ind?.rotate, scale: ind?.scale })
  } catch {
    return null
  }
}

/**
 * Clip mode: re-anchor fixed and sticky clones to where they paint in the scrolled viewport
 * (in the static clone sticky un-sticks and fixed anchors to the page origin). They become
 * absolute at gBCR-derived coordinates and are HOISTED to the clone root past #364 scroll
 * wrappers, overflow clips and containing blocks (every node carries its full snapshot, so
 * inheritance holds). Shadow clones need [data-sd] descendant selectors and freeze in place.
 * Pinned by __tests__/module.changeCSS.test.js.
 *
 * What clipped a box on the page still clips it at the root (#606): a sticky cell of a table
 * scrolled inside its own box was drawn over the page around the box. A hoisted box that the
 * boxes holding it cut (clipAreaOf) goes inside a wrapper of that area with overflow: hidden,
 * and one they hide entirely is left out. A box nothing clips, such as a fixed header, is
 * hoisted as before. A table cell made absolute is a block, whose content starts at its top:
 * align-content gives it back the place vertical-align gave it.
 * Pinned by __tests__/core.clip.stickyInScroller.test.js.
 *
 * A box inside a stacking context is hoisted only to that context (stackingHost), which keeps
 * its place in the stacking order: at the root, a sticky header row of a table inside a dialog
 * with a z-index painted under the dialog. Its coordinates are then taken from the context's
 * containing block for absolute boxes.
 * Pinned by __tests__/core.clip.stickyInStackingContext.test.js.
 *
 * `scrolledOnly` is the pass for a capture that needs no other re-anchoring (no clip, a root
 * that is not scrolled): it takes only the sticky boxes inside a scrolled box, which the
 * scroll wrapper would otherwise carry away with the rest of the content.
 * @param {Element} root - original capture root
 * @param {Element} cloneRoot
 * @param {Map<Node, Node>} nodeMap - clone to original
 * @param {WeakMap<Element, CSSStyleDeclaration>} styleCache
 * @param {boolean} [scrolledOnly]
 */
export function freezeViewportPositioned(root, cloneRoot, nodeMap, styleCache, scrolledOnly = false) {
  const rootZoom = usedZoom(root)
  const rootR = windowRect(root, rootZoom)
  if (isHTMLEl(cloneRoot) && getStyle(root).position === 'static') {
    cloneRoot.style.position = 'relative'
  }
  const hoisted = []
  for (const [cloneEl, orig] of nodeMap) {
    if (orig?.nodeType !== 1) continue
    // An outer <svg> is a CSS box like any HTML element (#522); inner SVG nodes are not.
    const outerSvg = cloneEl.localName === 'svg' && isSVGEl(cloneEl) && !isSVGEl(orig.parentNode)
    if (!isHTMLEl(cloneEl) && !outerSvg) continue
    if (orig === root || !composedContains(root, orig)) continue
    const cs = styleCache.get(orig) || getStyle(orig)
    const pos = cs.position
    if (pos !== 'fixed' && pos !== 'sticky' && pos !== '-webkit-sticky') continue
    // already frozen by freezeSticky / the scrolled-container pass (#364)
    if (cloneEl.style.position === 'absolute') continue
    // Under `zoom` the rects are in window pixels, while the clone root renders without its
    // own zoom (neutralizeRootZoom) and a box writes its lengths in its own pixels. So every
    // rect length is divided by the box's zoom, and a box hoisted out of its zoomed ancestors
    // takes their zoom with it (#595: on `html { zoom: 1.25 }` scrolled by 1500px, a fixed
    // header was drawn 300px low and 60px tall for 48).
    // Pinned by __tests__/core.capture.zoomFixed.test.js.
    const zoom = usedZoom(orig)
    const r = windowRect(orig, zoom)
    if (!(r.width > 0 && r.height > 0)) continue
    const inShadow = orig.getRootNode && isShadowRoot(orig.getRootNode())
    // A shadow clone stays where it is, under the boxes that clip it.
    const area = inShadow ? null : clipAreaOf(orig, pos, root, styleCache)
    if (scrolledOnly && (pos === 'fixed' || !area?.scrolled)) continue
    viewportFrozenClones.add(cloneEl)
    // Keep both edges, even on the clip boundary (#623, #624). freezeOneLine pins
    // single-line fixed boxes. offsetWidth rounds, and a fit-content box 0.x px
    // narrower than its content re-wraps its text. Integer layout metrics only when the
    // residual matrix scales or rotates (the rect is then not the layout box).
    const baseT = cs.transform && cs.transform !== 'none' ? cs.transform : ''
    const ind = readIndividualTransforms(orig)
    const hasTransform = !!(baseT || ind.rotate !== '0deg' || ind.scale || ind.translate)
    const M = hasTransform ? composeResidual2D(baseT, ind) : null
    const identityLinear = !M || !M.is2D || (M.a === 1 && M.b === 0 && M.c === 0 && M.d === 1)
    let w = r.width / zoom, h = r.height / zoom
    if (!identityLinear) {
      w = /** @type {HTMLElement} */ (orig).offsetWidth || r.width
      h = /** @type {HTMLElement} */ (orig).offsetHeight || r.height
    }
    // The box's coordinates are taken from `base`, its containing block once frozen: in a
    // stacking context (stackingHost), that of an absolute child of the context.
    let base = root, host = cloneRoot
    if (inShadow) base = findCBAncestor(orig, root) || root
    else {
      const ctx = stackingHost(orig, pos, root, styleCache)
      // Its clone is an ancestor of the box's clone: nothing has moved the box yet.
      let ctxClone = ctx && cloneEl.parentElement
      while (ctxClone && ctxClone !== cloneRoot && nodeMap.get(ctxClone) !== ctx) ctxClone = ctxClone.parentElement
      // A context frozen before it, and left out as nothing of it shows, holds it no more.
      if (ctxClone && ctxClone !== cloneRoot && cloneRoot.contains(ctxClone)) {
        const ccs = styleCache.get(ctx) || getStyle(ctx)
        host = ctxClone
        base = ccs.position !== 'static' || containsFixed(ccs) ? ctx : findCBAncestor(ctx, root) || root
      }
    }
    const baseUsed = base === root ? rootZoom : usedZoom(base)
    const baseR = base === root ? rootR : windowRect(base, baseUsed)
    // clientLeft/clientTop are in the base's own pixels.
    const baseZoom = baseUsed / zoom
    let left = (r.left - baseR.left) / zoom - (base.clientLeft || 0) * baseZoom
    let top = (r.top - baseR.top) / zoom - (base.clientTop || 0) * baseZoom
    // gBCR left/top already include the transform the clone keeps in its class (the
    // translateX(-50%) centering pattern would apply twice): zero the translation, and shift
    // by the residual matrix's bbox when rotation, scale or skew remain.
    if (hasTransform) {
      cloneEl.style.translate = 'none'
      cloneEl.style.rotate = 'none'
      cloneEl.style.scale = 'none'
      if (identityLinear) {
        cloneEl.style.transform = 'none'
      } else {
        cloneEl.style.transform = `matrix(${M.a},${M.b},${M.c},${M.d},0,0)`
        const { ox, oy } = parseTransformOriginPx(cs, w, h)
        const bb = bboxWithOriginFull(w, h, { a: M.a, b: M.b, c: M.c, d: M.d, e: 0, f: 0 }, ox, oy)
        left -= bb.minX
        top -= bb.minY
      }
    }
    // Sticky leaves a hidden in-flow placeholder so its slot does not shift.
    // A row or row group keeps its cells there: an empty one gives the table no row, and the
    // rows below moved up by the border spacing (#619).
    const tableRow = TABLE_ROW.test(cs.display)
    if (pos !== 'fixed') {
      const ph = cloneEl.cloneNode(tableRow)
      ph.setAttribute('data-snap-ph', '1')
      ph.style.position = 'static'
      ph.style.visibility = 'hidden'
      ph.style.width = `${w}px`
      ph.style.height = `${h}px`
      ph.style.boxSizing = 'border-box'
      cloneEl.parentElement?.insertBefore(ph, cloneEl)
    }
    // Nothing of it shows on the page: the rows of a table scrolled out of its box.
    if (area && (r.left + r.width <= area.left + 0.5 || r.left >= area.right - 0.5 ||
        r.top + r.height <= area.top + 0.5 || r.top >= area.bottom - 0.5)) {
      cloneEl.remove()
      continue
    }
    // A row or row group made absolute is a block, and the anonymous table around its cells
    // spaces them by the border-spacing it inherits: it was drawn that far right and down
    // (#619). The box takes the spacing back on each side, and a background of its own is
    // cut back to the cells.
    if (tableRow && cs.borderCollapse === 'separate') {
      const [sx, sy = sx] = cs.borderSpacing.split(' ').map(parseFloat)
      // WebKit's rect of a row group already holds the spacing around its cells, and that of
      // a row the spacing beside them, where Chromium's and Firefox's start at the first
      // cell: there the header was drawn the spacing too far left and up. So the box grows
      // by what its rect lacks, read from the first cell.
      const cell = orig.querySelector('td, th')
      const cr = cell ? windowRect(cell, zoom) : r
      const lacks = (gap, s) => s - Math.min(Math.max(gap / zoom, 0), s)
      const ex = lacks(Math.min(cr.left - r.left, r.left + r.width - cr.left - cr.width), sx)
      const ey = lacks(cr.top - r.top, sy)
      left -= ex; top -= ey; w += 2 * ex; h += 2 * ey
      if (cs.backgroundImage !== 'none' || !/^(transparent|rgba\(0, 0, 0, 0\))$/.test(cs.backgroundColor)) {
        // The page paints it behind each cell and not in the spacing between them.
        let d = ''
        for (const c of orig.querySelectorAll('td, th')) {
          const b = windowRect(c, zoom)
          d += `M${(b.left - r.left) / zoom + ex} ${(b.top - r.top) / zoom + ey}h${b.width / zoom}v${b.height / zoom}h${-b.width / zoom}z`
        }
        cloneEl.style.clipPath = `path('${d}')`
      }
    }
    cloneEl.style.position = 'absolute'
    cloneEl.style.left = `${left}px`
    cloneEl.style.top = `${top}px`
    cloneEl.style.right = 'auto'
    cloneEl.style.bottom = 'auto'
    cloneEl.style.margin = '0'
    cloneEl.style.width = `${w}px`
    cloneEl.style.height = `${h}px`
    // offset* are border-box; content-box elements with padding/border would inflate
    cloneEl.style.boxSizing = 'border-box'
    if (cs.display === 'table-cell') {
      const align = cs.verticalAlign === 'middle' ? 'center' : cs.verticalAlign === 'bottom' ? 'end' : ''
      if (align) cloneEl.style.alignContent = align
    }
    if (!inShadow) {
      const hoistZoom = zoom / rootZoom
      if (hoistZoom !== (parseFloat(cs.zoom) || 1)) cloneEl.style.zoom = String(hoistZoom)
      // The area from the base, in the root's pixels (the host's, as no zoom lies between),
      // where the wrapper is laid out, if it cuts the box.
      let cut = null
      if (area && (r.left < area.left - 0.5 || r.left + r.width > area.right + 0.5 ||
          r.top < area.top - 0.5 || r.top + r.height > area.bottom + 0.5)) {
        cut = {
          left: (area.left - baseR.left) / rootZoom - (base.clientLeft || 0) * baseUsed / rootZoom,
          top: (area.top - baseR.top) / rootZoom - (base.clientTop || 0) * baseUsed / rootZoom,
          width: (area.right - area.left) / rootZoom,
          height: (area.bottom - area.top) / rootZoom,
        }
        cloneEl.style.left = `${left - cut.left / hoistZoom}px`
        cloneEl.style.top = `${top - cut.top / hoistZoom}px`
      }
      hoisted.push([cloneEl, cut, host])
    }
  }
  // Async resolveNode hooks can register siblings before earlier descendants (#625).
  // Restore tree order before moving any box: the backdrop copy stops at the glass.
  if (hoisted.length > 1) {
    hoisted.sort(([a], [b]) => a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1)
  }
  // Boxes in a row that the same area cuts in the same host share one wrapper. It has no
  // z-index, so it makes no stacking context and each box keeps its place among the others.
  let wrapper = null, wrapperKey = '', wrapperHost = null
  for (const [el, cut, host] of hoisted) {
    if (!cut) { wrapper = null; host.appendChild(el); continue }
    const key = `${cut.left},${cut.top},${cut.width},${cut.height}`
    if (!wrapper || key !== wrapperKey || host !== wrapperHost) {
      wrapperHost = host
      wrapper = cloneRoot.ownerDocument.createElement('div')
      wrapperKey = key
      // baseCSS styles every div: `all` clears that (see the scroll wrapper, core/prepare.js).
      wrapper.style.all = 'unset'
      wrapper.style.position = 'absolute'
      wrapper.style.left = `${cut.left}px`
      wrapper.style.top = `${cut.top}px`
      wrapper.style.width = `${cut.width}px`
      wrapper.style.height = `${cut.height}px`
      wrapper.style.overflow = 'hidden'
      host.appendChild(wrapper)
    }
    wrapper.appendChild(el)
  }
}

/**
 * Where the boxes that hold `orig` let it show, in window pixels: the padding boxes of those
 * that clip, intersected, from the box out to the capture root (which the capture's own
 * edges stand for). Null when nothing clips it. An out-of-flow box is clipped only from its
 * containing block out, so a fixed box with none below the root is clipped by nothing.
 * `scrolled`: one of those boxes is scrolled.
 * @param {Element} orig
 * @param {string} pos - computed position of `orig`
 * @param {Element} root
 * @param {WeakMap<Element, CSSStyleDeclaration>} styleCache
 * @returns {{left:number, top:number, right:number, bottom:number, scrolled:boolean}|null}
 */
function clipAreaOf(orig, pos, root, styleCache) {
  let area = null
  for (let n = orig, p = pos; ;) {
    // The top layer paints above the page, so nothing below an open popover or modal dialog
    // clips it or what it holds (#618).
    if ((p === 'fixed' || p === 'absolute') && inTopLayer(n)) break
    let a = composedParent(n)
    let acs = null
    for (; a && a !== root && a.nodeType === 1; a = composedParent(a)) {
      acs = styleCache.get(a) || getStyle(a)
      // display: contents makes no box, so it neither holds nor clips anything (#620).
      if (acs.display === 'contents') continue
      if (p !== 'fixed' && p !== 'absolute') break
      if ((p === 'absolute' && acs.position !== 'static') || containsFixed(acs)) break
    }
    if (!a || a === root || a.nodeType !== 1) break
    const paint = /paint|strict|content/.test(acs.contain || '')
    const clipsX = paint || (acs.overflowX && acs.overflowX !== 'visible')
    const clipsY = paint || (acs.overflowY && acs.overflowY !== 'visible')
    if ((clipsX || clipsY) && a.clientWidth > 0 && a.clientHeight > 0) {
      const zoom = usedZoom(a)
      const r = windowRect(a, zoom)
      const left = r.left + a.clientLeft * zoom, top = r.top + a.clientTop * zoom
      area ||= { left: -Infinity, top: -Infinity, right: Infinity, bottom: Infinity, scrolled: false }
      if (clipsX) {
        area.left = Math.max(area.left, left)
        area.right = Math.min(area.right, left + a.clientWidth * zoom)
      }
      if (clipsY) {
        area.top = Math.max(area.top, top)
        area.bottom = Math.min(area.bottom, top + a.clientHeight * zoom)
      }
      if (a.scrollTop || a.scrollLeft) area.scrolled = true
    }
    n = a
    p = acs.position
  }
  return area
}

/** Whether an element is in the top layer: an open popover or a modal dialog. */
function inTopLayer(el) {
  for (const sel of [':modal', ':popover-open']) {
    // Each selector separately: an unsupported one throws.
    try { if (el.matches(sel)) return true } catch { }
  }
  return false
}

/** Whether a box clips what it holds: its overflow, or paint containment. */
function clipsContent(acs) {
  return /paint|strict|content/.test(acs.contain || '') ||
    (acs.overflowX && acs.overflowX !== 'visible') || (acs.overflowY && acs.overflowY !== 'visible')
}

/** Whether a box transforms what it holds, individual transform properties included. */
function transformsContent(acs) {
  return ['transform', 'translate', 'rotate', 'scale'].some((p) => acs[p] && acs[p] !== 'none')
}

/**
 * Whether a box's transform changes more than the place of what it holds. A translation moves
 * a frozen box and the containing block its window coordinates are taken from alike; a scale,
 * rotation or skew does not keep their distance (and an unreadable one counts as such).
 */
function bendsContent(el, acs) {
  if (!transformsContent(acs)) return false
  const M = composeResidual2D(acs.transform && acs.transform !== 'none' ? acs.transform : '', readIndividualTransforms(el))
  return !M || !M.is2D || M.a !== 1 || M.b !== 0 || M.c !== 0 || M.d !== 1
}

/**
 * Whether a box forms a stacking context, so what it holds paints at its place in the stacking
 * order: CSS 2.2 Appendix E, and the properties later specs made form one. One it misses only
 * hosts a frozen box higher up, as every frozen box was hosted before.
 * @param {CSSStyleDeclaration} acs
 * @param {CSSStyleDeclaration|null} parentCs
 */
export function formsStackingContext(acs, parentCs) {
  const pos = acs.position
  if (pos === 'fixed' || pos === 'sticky' || pos === '-webkit-sticky') return true
  if (acs.zIndex !== 'auto' && (pos !== 'static' || /flex|grid/.test(parentCs?.display || ''))) return true
  if (parseFloat(acs.opacity) < 1 || acs.isolation === 'isolate' || (acs.mixBlendMode && acs.mixBlendMode !== 'normal')) return true
  if (transformsContent(acs) || containsFixed(acs)) return true
  if (['clipPath', 'maskImage', 'viewTransitionName'].some((p) => acs[p] && acs[p] !== 'none')) return true
  if (/size/.test(acs.containerType || '')) return true
  return /opacity|clip-path|mask|isolation|mix-blend-mode/.test(acs.willChange || '')
}

/**
 * The box a frozen fixed or sticky box goes into: the nearest stacking context holding it, so
 * it keeps its place in the stacking order. At the clone root, a sticky header row of a table
 * inside a dialog with a z-index painted under the dialog and was missing.
 * Only a context above every box the move must still escape: one that scales, rotates, skews
 * or zooms, which the frozen coordinates (window pixels) leave out; a scrolled one, whose scroll
 * wrapper would move it; and for a fixed box, one that clips below its containing block, where
 * the page does not clip it. Null for the clone root.
 * Pinned by __tests__/core.clip.stickyInStackingContext.test.js.
 * @param {Element} orig
 * @param {string} pos - computed position of `orig`
 * @param {Element} root
 * @param {WeakMap<Element, CSSStyleDeclaration>} styleCache
 * @returns {Element|null}
 */
function stackingHost(orig, pos, root, styleCache) {
  // An open popover or modal dialog goes to the root, where its lifted clone is (#618).
  if (pos === 'fixed' && inTopLayer(orig)) return null
  // A scrolled root's scroll wrapper moves every frozen box back by the scroll, as one placed
  // in root coordinates (wrapScrolledClone, core/prepare.js): one in a host would move twice.
  if ((root.scrollTop || root.scrollLeft) && root !== root.ownerDocument.scrollingElement) return null
  let host = null
  let fixedFree = pos === 'fixed'
  for (let a = composedParent(orig); a && a !== root && a.nodeType === 1; a = composedParent(a)) {
    const acs = styleCache.get(a) || getStyle(a)
    // display: contents makes no box: it neither stacks, clips nor holds anything (#620).
    if (acs.display === 'contents') continue
    const escaped = bendsContent(a, acs) || (parseFloat(acs.zoom) || 1) !== 1 || a.scrollTop || a.scrollLeft ||
      (fixedFree && !containsFixed(acs) && clipsContent(acs))
    if (escaped) host = null
    else if (!host) {
      const parent = composedParent(a)
      if (formsStackingContext(acs, parent?.nodeType === 1 ? styleCache.get(parent) || getStyle(parent) : null)) host = a
    }
    // Nothing above the top layer holds what is in it (#618).
    if ((acs.position === 'fixed' || acs.position === 'absolute') && inTopLayer(a)) break
    if (containsFixed(acs)) fixedFree = false
  }
  return host
}

/**
 * Strip shadow-like visuals on the CLONE ROOT ONLY (box/text-shadow, outline, drop-shadow()).
 * Children remain intact. The `outerShadows: false` default runs this, so the root's shadow
 * adds no bleed. Pinned by __tests__/utils.capture.helpers.test.js.
 * @param {Element} originalEl
 * @param {HTMLElement} cloneRoot
 * @param {Object} [opts] - optional { debug } for verbose logging
 */
export function stripRootShadows(originalEl, cloneRoot, opts = {}) {
  if (!originalEl || !cloneRoot || !cloneRoot.style) return
  const cs = getComputedStyle(originalEl)
  try { cloneRoot.style.boxShadow = 'none' } catch (e) { debugWarn(opts, 'Couldn\'t remove the root box-shadow.', e) }
  try { cloneRoot.style.textShadow = 'none' } catch (e) { debugWarn(opts, 'Couldn\'t remove the root text-shadow.', e) }
  try { cloneRoot.style.outline = 'none' } catch (e) { debugWarn(opts, 'Couldn\'t remove the root outline.', e) }
  // Only drop-shadow() is an outer-shadow effect; blur() is part of the element's
  // own appearance and must survive (its bleed is always included in the bbox).
  const f = cs.filter || ''
  // One nesting level: computed drop-shadow() carries an rgb()/rgba() color.
  const cleaned = f
    .replace(/\bdrop-shadow\((?:[^()]|\([^()]*\))*\)\s*/gi, '')
    .trim()
    .replace(/\s+/g, ' ')
  try { cloneRoot.style.filter = cleaned.length ? cleaned : 'none' } catch (e) {
    debugWarn(opts, 'Couldn\'t remove the root drop-shadow filter.', e)
  }
}

/**
 * #483: neutralize CSS `zoom` on the CLONE ROOT ONLY. The canvas and the class are sized
 * BEFORE the element's own zoom (a 200px box with `zoom:.8` reports offsetWidth 200, its rect
 * 160), so the root must not zoom again, whether its zoom comes from its class or inline
 * (#369): zoomed twice, the content shrank into a corner. Descendants keep theirs.
 * Pinned by __tests__/core.capture.zoomRoot.test.js.
 *
 * @param {Element} originalEl
 * @param {HTMLElement} cloneRoot
 */
export function neutralizeRootZoom(originalEl, cloneRoot) {
  if (!originalEl || !cloneRoot || !cloneRoot.style) return
  let z = 1
  try { z = parseFloat(getComputedStyle(originalEl).zoom) } catch { return }
  const hasInlineZoom = !!cloneRoot.style.getPropertyValue('zoom')
  if (!hasInlineZoom && (!Number.isFinite(z) || z === 1)) return
  try { cloneRoot.style.setProperty('zoom', '1', 'important') } catch { /* read-only style */ }
}

/**
 * True if the element establishes a new block formatting context, which stops
 * margins from collapsing through its top/bottom edges.
 * @param {CSSStyleDeclaration} cs
 */
function establishesBFC(cs) {
  const disp = cs.display || ''
  if (disp.includes('flex') || disp.includes('grid') || disp.startsWith('table') ||
      disp === 'inline-block' || disp === 'flow-root') return true
  if (cs.position === 'absolute' || cs.position === 'fixed') return true
  if (cs.float && cs.float !== 'none') return true
  const ox = cs.overflowX || cs.overflow || 'visible'
  const oy = cs.overflowY || cs.overflow || 'visible'
  if (ox !== 'visible' || oy !== 'visible') return true
  if (cs.contain && /\b(layout|content|paint|strict)\b/.test(cs.contain)) return true
  return (cs.containerType || 'normal') !== 'normal'
}

/**
 * First child element that participates in margin-collapsing through `el`'s edge.
 * Returns null when inline/text content precedes it (which opens an inline
 * formatting context and prevents collapse-through), and undefined when `el` has none.
 * A display:contents child lays its own children out in `el`'s flow, so the search goes
 * inside it; skipped whole, the block before it counted as last and lost its margin.
 * @param {Element} el
 * @param {'top'|'bottom'} side
 * @returns {Element|null|undefined}
 */
function firstInFlowBlockChild(el, side) {
  const kids = Array.from(el.childNodes)
  const ordered = side === 'top' ? kids : kids.reverse()
  for (const n of ordered) {
    if (n.nodeType === Node.TEXT_NODE) {
      if (/\S/.test(n.textContent || '')) return null // inline content: no collapse
      continue
    }
    if (n.nodeType !== Node.ELEMENT_NODE) continue
    const cs = getComputedStyle(n)
    const disp = String(cs.display || '')
    if (disp === 'none') continue
    if (disp === 'contents') {
      const inner = firstInFlowBlockChild(n, side)
      if (inner !== undefined) return inner
      continue
    }
    if (cs.position === 'absolute' || cs.position === 'fixed') continue
    if (cs.float && cs.float !== 'none') return null
    // Only block-level boxes collapse margins with the parent. Inline-level boxes
    // (inline, inline-block, inline-flex…) open an inline formatting context instead,
    // which prevents collapse-through entirely.
    if (disp.startsWith('inline')) return null
    return n
  }
  return undefined
}

/** The blocks inside `el` whose margins collapse out through its `side` edge, outermost first:
 *  while the edge is open (no border, no padding, no block formatting context), its first or
 *  last in-flow block, and so on inside that one. */
function* collapseChain(el, side) {
  const Side = side === 'top' ? 'Top' : 'Bottom'
  for (let src = el; src;) {
    const cs = getComputedStyle(src)
    if (establishesBFC(cs) || parseFloat(cs[`border${Side}Width`]) > 0 || parseFloat(cs[`padding${Side}`]) > 0) return
    src = firstInFlowBlockChild(src, side)
    if (src) yield src
  }
}

/**
 * The margin a block shows its siblings at one edge: its own, joined by those that collapse out
 * of it, so an empty stand-in can hold the same gap.
 * Pinned by `__tests__/api.exclude.unified.test.js`.
 * @param {Element} el
 * @param {'top'|'bottom'} side
 * @returns {number} px
 */
export function edgeMargin(el, side) {
  let most = 0, least = 0
  const add = (n) => {
    const m = parseFloat(getComputedStyle(n)[side === 'top' ? 'marginTop' : 'marginBottom']) || 0
    most = Math.max(most, m)
    least = Math.min(least, m)
  }
  add(el)
  // A flex or grid item keeps the margins of its content inside.
  if (!/flex|grid/.test(el.parentElement ? getComputedStyle(el.parentElement).display : '')) {
    for (const n of collapseChain(el, side)) add(n)
  }
  return most + least
}

/**
 * #426: margins that collapse *through* the root's edge lie outside its border box, but the
 * clone (inside an `all:initial` wrapper) keeps them and clips the far edge, so the chain from
 * each open edge is zeroed on the CLONE. Returns the zeroed source elements (top, `null`,
 * bottom), source-only so diff.js can compare the live list with the retained capture's.
 * For `<html>`, which keeps its margins inside it, it zeroes nothing: it writes
 * `display: flow-root` on the clone (unless `<html>` already forms a block formatting context)
 * and returns `[]`.
 * Pinned by __tests__/utils.capture.helpers.test.js, __tests__/core.clip.test.js and
 * __tests__/core.capture.diff.collapseChain.test.js.
 *
 * @param {Element} originalEl
 * @param {HTMLElement|null} cloneRoot - null lists without writing
 * @param {Map<Node, Node>} [nodeMap] - clone to original
 * @param {Map<Element, Element>|null} [standIns] - culled original to its husk, excluded one
 *   to its spacer
 * @returns {Array<Element|null>}
 */
export function neutralizeRootMarginCollapse(originalEl, cloneRoot, nodeMap, standIns = null) {
  const zeroed = []
  if (!originalEl) return zeroed
  const rootCS = getComputedStyle(originalEl)
  // The root element establishes a block formatting context, so on the page no margin
  // collapses through its edges: they stay inside it, and its box includes them. Its clone is
  // an ordinary block inside the SVG, where they collapsed through it and moved it down: the
  // picture came out taller by the top margin, with a blank band at the bottom. The clone
  // becomes a block formatting context too, and no margin is zeroed.
  if (originalEl === originalEl.ownerDocument?.documentElement) {
    if (cloneRoot?.style && !establishesBFC(rootCS)) cloneRoot.style.display = 'flow-root'
    return zeroed
  }
  // Replaced elements and BFC roots never collapse margins with their children.
  if (establishesBFC(rootCS)) return zeroed

  for (const side of /** @type {const} */ (['top', 'bottom'])) {
    const Side = side === 'top' ? 'Top' : 'Bottom'
    if (side === 'bottom') zeroed.push(null)
    let cln = cloneRoot
    for (const childSrc of collapseChain(originalEl, side)) {
      // By nodeMap, not child index, which misaligns once `exclude`/`filter` drop nodes. A clip
      // husk comes from `standIns`: without it a culled first child kept its margin and moved
      // the whole window down (#549). A spacer also holds the margins of what it stands for
      // (edgeMargin), so it answers for the rest of the chain.
      const childCln = !cln ? null : nodeMap
        ? Array.from(cln.children).find((c) => nodeMap.get(c) === childSrc) || standIns?.get(childSrc) ||
          (standIns?.get(childSrc.parentElement) === cln ? cln : null)
        : cln.children[Array.from(childSrc.parentElement.children).indexOf(childSrc)] || null
      if (parseFloat(getComputedStyle(childSrc)[`margin${Side}`]) > 0) {
        zeroed.push(childSrc)
        if (childCln?.style) childCln.style[`margin${Side}`] = '0px'
      }
      cln = childCln
    }
  }
  return zeroed
}

const XMLNS_ALLOWED_PREFIXES = new Set(['xml', 'xlink'])
const XML_ATTR_NAME = /^[A-Za-z_:][\w.:-]*$/

/** Names to drop from the static export, including inline event handlers. */
function isInvalidXHTMLAttr(name, stripFrameworkDirectives) {
  // The HTML parser accepts almost any attribute name and XMLSerializer writes it verbatim:
  // `<img \/>` yields an attribute called `\`, the tag comes out as `\=""` and the SVG fails
  // to decode. ASCII only on purpose: Firefox's XML parser (XML 1.0 4th edition) rejects
  // later-Unicode names that Chromium and WebKit take, and a dropped attribute costs nothing.
  if (!XML_ATTR_NAME.test(name) || /^on[a-z]/i.test(name)) return true
  // `xmlns` set through setAttribute is a plain attribute beside the element's real
  // namespace, which XMLSerializer writes too. Any other value, even with a trailing
  // space, leaves two xmlns attributes on one tag and the SVG fails to decode (#511).
  if (name === 'xmlns') return true
  // ":" requires a declared namespace (xml:, xlink:)
  if (name.includes(':')) {
    const prefix = name.split(':', 1)[0]
    if (!XMLNS_ALLOWED_PREFIXES.has(prefix)) return true
  }
  if (!stripFrameworkDirectives) return false
  // Common framework directives that break XHTML
  return name.startsWith('x-') ||     // Alpine
    name.startsWith('v-') ||          // Vue
    name.startsWith(':') ||           // Vue/Alpine shorthand
    name.startsWith('on:') ||         // Svelte
    name.startsWith('bind:') ||       // Svelte
    name.startsWith('let:') ||        // Svelte
    name.startsWith('class:')         // Svelte
}

/* eslint-disable no-control-regex */
/**
 * Characters illegal in XML 1.0 that live HTML accepts: C0 controls except TAB, LF and CR, and
 * U+FFFE/U+FFFF; one left in the SVG fails img.decode() with "EncodingError". An UNPAIRED
 * SURROGATE is worse: encodeURIComponent (engines/svg.js) THROWS "URI malformed", so one emoji
 * cut in half (`title.slice(0, 60)`) rejects the whole capture. The leading alternative matches
 * valid pairs so the replacer hands them back untouched: do not reorder.
 */
const INVALID_XML_CHARS = /[\uD800-\uDBFF][\uDC00-\uDFFF]|[\x00-\x08\x0B\x0C\x0E-\x1F\uD800-\uDFFF\uFFFE\uFFFF]/g
/** Non-global twin of the second alternative above: a test that allocates nothing, so a
 *  string is rewritten only when it holds one of these. */
const HAS_INVALID_XML = /[\x00-\x08\x0B\x0C\x0E-\x1F\uD800-\uDFFF\uFFFE\uFFFF]/
/* eslint-enable no-control-regex */

/** Drops the XML-illegal chars above, keeping whole surrogate pairs. */
export const stripInvalidXML = (s) => s.replace(INVALID_XML_CHARS, (m) => (m.length === 2 ? m : ''))

/** A base64 payload is XML-safe by alphabet, so the scrub below never scans one. */
const BASE64_DATA_URL = /^data:[^,]{0,120};base64,/

/**
 * One pass over the finished clone before serialization: drops attribute names invalid in
 * XHTML (`xmlns`, unknown ":" prefixes, framework directives), strips XML-invalid chars from
 * values and text (#425: ExtJS's U+0003 delimiters set through `setAttribute('value')`), and
 * removes comments. Runs after the afterClone hooks, in both the full and diff paths.
 * Pinned by __tests__/core.capture.rootAttrSanitize.test.js,
 * __tests__/utils.capture.helpers.test.js and __tests__/snapdom.xmlnsAttribute.test.js.
 * @param {Element} root
 * @param {{stripFrameworkDirectives?: boolean}} [opts] - directives are stripped by default
 */
export function sanitizeCloneForXHTML(root, opts = {}) {
  if (!root) return
  const { stripFrameworkDirectives = true } = opts
  const verdicts = new Map() // classify each attribute name once per capture
  const scrubEl = (el) => {
    // Names, not Attr nodes: el.attributes builds a NamedNodeMap and an Attr per attribute
    // on every clone element. The names array is a snapshot, so removing while looping is safe.
    for (const name of el.getAttributeNames()) {
      let action = verdicts.get(name)
      if (action === undefined) {
        action = isInvalidXHTMLAttr(name, stripFrameworkDirectives) ? 'drop'
          : /^(?:href|xlink:href|src|action|formaction|data)$/i.test(name) ? 'url' : 'keep'
        verdicts.set(name, action)
      }
      if (action === 'drop') { el.removeAttribute(name); continue }
      let value = el.getAttribute(name)
      // A base64 payload is XML-safe by alphabet: skip the regex over multi-MB inlined images.
      if (value === null || BASE64_DATA_URL.test(value)) continue
      if (HAS_INVALID_XML.test(value)) {
        const cv = stripInvalidXML(value)
        if (cv !== value) {
          try { el.setAttribute(name, cv) } catch { /* read-only attr */ }
          value = cv
        }
      }
      // SVG opened as a document can navigate. URL parsing ignores tabs and line breaks.
      if (action === 'url' && /^\s*j/i.test(value) && /^javascript:/i.test(value.trimStart().replace(/[\t\r\n]/g, ''))) {
        el.removeAttribute(name)
      }
      // The pointer is outside a static capture. An inline cursor can still fetch a file.
      if (name === 'style' && el.style?.cursor.includes('url(')) el.style.removeProperty('cursor')
    }
  }
  // The walker yields descendants only, so the root is scrubbed here: an invalid attribute
  // name on the capture root (or on a diff-rebuilt subtree root) breaks XMLSerializer just
  // like one on a child, and the SVG then fails to decode.
  if (root.nodeType === Node.ELEMENT_NODE) scrubEl(root)
  const comments = []
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT | NodeFilter.SHOW_COMMENT)
  let n
  while ((n = walker.nextNode())) {
    if (n.nodeType === Node.ELEMENT_NODE) {
      scrubEl(n)
    } else if (n.nodeType === Node.COMMENT_NODE) {
      comments.push(n) // invalid XML like "--"
    } else {
      const d = n.data
      if (HAS_INVALID_XML.test(d)) {
        const cv = stripInvalidXML(d)
        if (cv !== d) n.data = cv
      }
    }
  }
  for (const c of comments) c.remove()
}

/**
 * Returns true if the author explicitly set any size inline on the source element.
 * We avoid overriding author-intended sizing.
 * @param {Element} el
 */
function authorHasExplicitSize(el) {
  try {
    const s = el.getAttribute?.('style') || ''
    return /\b(height|width|block-size|inline-size)\s*:/.test(s)
  } catch { return false }
}

const REPLACED_TAGS = new Set(['img', 'canvas', 'video', 'iframe', 'object', 'embed'])

/**
 * Replaced elements (img, canvas, video, iframe, svg, object, embed) have intrinsic sizing;
 * we do not auto-shrink them here.
 * @param {Element} el
 */
function isReplacedElement(el) {
  return isSVGEl(el) || REPLACED_TAGS.has(el?.localName)
}

/**
 * Minimal heuristic: shrink only "normal flow" boxes without explicit author sizing,
 * avoiding fragile layouts (flex/grid/absolute/fixed/sticky/transformed).
 * @param {Element} srcEl
 * @param {CSSStyleDeclaration} cs
 */
function shouldShrinkBox(srcEl, cs) {
  if ((srcEl?.nodeType !== 1)) return false
  if (authorHasExplicitSize(srcEl)) return false
  if (isReplacedElement(srcEl)) return false

  const pos = cs.position
  if (pos === 'absolute' || pos === 'fixed' || pos === 'sticky') return false

  const disp = cs.display || ''
  if (disp.includes('flex') || disp.includes('grid') || disp.startsWith('table')) return false

  if (cs.transform && cs.transform !== 'none') return false

  return true
}

/**
 * Post-clone shrink pass: a parent that lost children to excludeMode:"remove" gets inline
 * overrides on the CLONE (never the real DOM) so it can collapse: height/width auto, no
 * logical sizes, min/max relaxed.
 * Pinned by __tests__/utils.capture.helpers.test.js.
 *
 * @param {Element} sourceRoot - original subtree root (for reading computed styles)
 * @param {HTMLElement} cloneRoot - cloned subtree root (to write overrides)
 * @param {Map<Element, CSSStyleDeclaration>} styleCache - optional cache you already build
 * @param {Map<Node, Node>|null} [nodeMap] - clone to source; without it, pairs by index
 */
export function shrinkAutoSizeBoxes(sourceRoot, cloneRoot, styleCache = new Map(), nodeMap = null) {
  /**
   * @param {Element} src
   * @param {Element} cln
   */
  function walk(src, cln) {
    if ((src?.nodeType !== 1) || (cln?.nodeType !== 1)) return

    // Pair children through the clone-to-source map: by index the lists misalign from the
    // first excludeMode:'remove' drop, measuring every later child against an unrelated
    // element. A clone child with no source is a wrapper the pipeline added (the scroll
    // compensation, a pseudo): its children stand for it, or a scrolled box read as having
    // lost all but one child and was opened over its siblings (#571).
    // Pinned by `__tests__/api.exclude.unified.test.js`.
    const pairs = []
    if (nodeMap) {
      const collect = parent => {
        for (const cKid of parent.children) {
          const sKid = nodeMap.get(cKid)
          if (!sKid) collect(cKid)
          else if (sKid.nodeType === 1) pairs.push([sKid, cKid])
        }
      }
      collect(cln)
    } else {
      const sKids = src.children
      const cKids = cln.children
      for (let i = 0; i < Math.min(sKids.length, cKids.length); i++) pairs.push([sKids[i], cKids[i]])
    }
    const lostKids = src.childElementCount > (nodeMap ? pairs.length : cln.childElementCount)

    const cs = styleCache.get(src) || getComputedStyle(src)
    if (!styleCache.has(src)) styleCache.set(src, cs)

    if (lostKids && shouldShrinkBox(src, cs)) {
      // Inline overrides beat the generated classes and stay local to the clone.
      if (!cln.style.height) cln.style.height = 'auto'
      if (!cln.style.width) cln.style.width = 'auto'

      cln.style.removeProperty('block-size')
      cln.style.removeProperty('inline-size')

      if (!cln.style.minHeight) cln.style.minHeight = '0'
      if (!cln.style.minWidth) cln.style.minWidth = '0'
      if (!cln.style.maxHeight) cln.style.maxHeight = 'none'
      if (!cln.style.maxWidth) cln.style.maxWidth = 'none'

      // Ensure the box can actually reveal its new size
      // (only when author didn't lock overflow intentionally)
      const oy = cs.overflowY || cs.overflowBlock || 'visible'
      const ox = cs.overflowX || cs.overflowInline || 'visible'
      if (oy !== 'visible' || ox !== 'visible') {
        cln.style.overflow = 'visible'
      }
    }

    for (const [sKid, cKid] of pairs) walk(sKid, cKid)
  }

  walk(sourceRoot, cloneRoot)
}

/**
 * True if the element contributes to its parent's height (block, float, sticky, etc.).
 * Excludes only position absolute/fixed and display:none.
 * @param {Element} el
 */
function contributesToParentHeight(el) {
  const cs = getComputedStyle(el)
  if (cs.display === 'none') return false
  if (cs.position === 'absolute' || cs.position === 'fixed') return false
  return true
}

/**
 * Mirrors the removal logic used later so we can know what remains.
 * @param {Element} el
 * @param {any} options
 */
function willBeExcluded(el, options) {
  if ((el?.nodeType !== 1)) return false
  // A hide exclusion wins over a remove filter, including the data-capture attribute.
  if (el.getAttribute('data-capture') === 'exclude') return options?.excludeMode === 'remove'
  if (Array.isArray(options?.exclude)) {
    for (const sel of options.exclude) {
      try { if (el.matches(sel)) return options.excludeMode === 'remove' } catch (e) {
        debugWarn(options, 'Invalid exclude selector; ignored.', e)
      }
    }
  }
  // Selector and predicate exclusions share excludeMode and take precedence over filter.
  if (Array.isArray(options?.excludePredicates)) {
    for (const pred of options.excludePredicates) {
      try { if (pred(el)) return options.excludeMode === 'remove' } catch (e) {
        debugWarn(options, 'Your exclude function threw; ignored.', e)
      }
    }
  }
  if (typeof options?.filter === 'function' && options.filterMode === 'remove') {
    try { if (!options.filter(el)) return true } catch (e) {
      debugWarn(options, 'Your filter function threw; ignored.', e)
    }
  }
  return false
}

/**
 * Height the container will have once excludeMode/filterMode:'remove' drops children (#294).
 * Min top to max bottom of the kept, in-flow children, plus the container's own padding and
 * borders. Measuring the span instead of summing child heights keeps collapsed margins from
 * counting twice. Pinned by __tests__/utils.capture.helpers.test.js.
 * @param {Element} container
 * @param {any} options
 * @returns {number} estimated outerHeight (border+padding+content)
 */
export function estimateKeptHeight(container, options) {
  const csC = getComputedStyle(container)
  const rC = container.getBoundingClientRect()

  let minTop = Infinity
  let maxBottom = -Infinity
  let found = false

  // Consider only direct children, floats included: they contribute to the container height
  const kids = Array.from(container.children)
  for (const k of kids) {
    if (willBeExcluded(k, options)) continue
    if (!contributesToParentHeight(k)) continue
    const rk = k.getBoundingClientRect()
    // container-relative coordinates
    const top = rk.top - rC.top
    const bottom = rk.bottom - rC.top
    if (bottom <= top) continue
    if (top < minTop) minTop = top
    if (bottom > maxBottom) maxBottom = bottom
    found = true
  }

  // content span of what remains
  const contentSpan = found ? Math.max(0, maxBottom - minTop) : 0

  // rebuild the outer height: border + padding + content
  const bt = parseFloat(csC.borderTopWidth) || 0
  const bb = parseFloat(csC.borderBottomWidth) || 0
  const pt = parseFloat(csC.paddingTop) || 0
  const pb = parseFloat(csC.paddingBottom) || 0

  return bt + bb + pt + pb + contentSpan
}

/**
 * Round to `n` decimals, 3 by default, before a px value goes into a style or the viewBox
 * (#261). Non-finite input comes back as it is.
 * @param {number} v
 * @param {number} [n=3]
 * @returns {number}
 */
export const limitDecimals = (v, n = 3) =>
  Number.isFinite(v) ? Math.round(v * 10 ** n) / 10 ** n : v

/**
 * Deep-copy the clone for an in-document measurement mount without running page code (#523):
 * `cloneNode` in the page constructs custom elements and mounting runs `connectedCallback`, so
 * a Lit page set itself up again per capture. The copy lives in an inert document and custom
 * tags become spans, laid out like the clone in the foreignObject (`getDefaultStyleForTag`).
 * Pinned by __tests__/snapdom.issue523.test.js.
 * @param {Element} clone
 * @returns {Element} copy owned by an inert document; appending it adopts it
 */
export function inertMeasurementCopy(clone) {
  const doc = document.implementation.createHTMLDocument('')
  let copy = doc.importNode(clone, true)
  for (const el of [copy, ...copy.querySelectorAll('*')]) {
    const custom = el.localName.includes('-')
    if (!isHTMLEl(el) || !(custom || el.hasAttribute('is'))) continue
    const plain = doc.createElement(custom ? 'span' : el.localName)
    for (const a of el.attributes) if (a.name !== 'is') plain.setAttribute(a.name, a.value)
    plain.append(...el.childNodes)
    if (el === copy) copy = plain
    else el.replaceWith(plain)
  }
  return copy
}

/**
 * Give a shadow root snapdom mounts in the live page its CSS as a constructable sheet, which a
 * page CSP of `style-src 'self'` cannot block: an inline `<style>` was refused there and a
 * `body` capture came out 800x1446 instead of 800x1252 (webgrip/unfold). The `<style>` is the
 * fallback for engines without constructable sheets. Pinned by __tests__/snapdom.csp.test.js.
 * @param {ShadowRoot} shadow
 * @param {string} css
 */
export function adoptShadowCSS(shadow, css) {
  try {
    const sheet = new shadow.ownerDocument.defaultView.CSSStyleSheet()
    sheet.replaceSync(css)
    shadow.adoptedStyleSheets = [sheet]
  } catch {
    const style = shadow.ownerDocument.createElement('style')
    style.textContent = css
    shadow.appendChild(style)
  }
}

/** Divergence below this (px) is sub-pixel noise, not a layout difference. */
const RECONCILE_EPS = 0.75

/**
 * Opt-in layout reconciliation (`reconcile: true`): measure the styled clone mounted in the
 * document and pin inline width/height (border-box) ONLY on boxes whose size diverges from the
 * live tree, fixing the #429/#433/#434 family per node with real values. One pass: a pin can
 * move descendants, but one pass removes the systematic divergence.
 * Pinned by __tests__/core.capture.reconcile.test.js.
 *
 * @param {Element} element - live capture root
 * @param {HTMLElement} clone - detached clone (mutated: pins applied here)
 * @param {string} cssText - full capture CSS (base + fonts + classes + scrollbar)
 * @param {Map} nodeMap - session clone-to-source map
 * @param {number} w0 - capture width (unscaled source layout width)
 * @param {number} h0 - capture height
 * @returns {number} number of pinned nodes
 */
export function reconcileCloneLayout(element, clone, cssText, nodeMap, w0, h0) {
  const elDoc = element.ownerDocument || document
  const srcRootRect = element.getBoundingClientRect()
  // Outer transforms scale every live rect and w0/h0 are unscaled. Under non-uniform scaling
  // (rotation, skew) rects cannot be compared, so bail.
  const sx = w0 > 0 && srcRootRect.width > 0 ? srcRootRect.width / w0 : 1
  const sy = h0 > 0 && srcRootRect.height > 0 ? srcRootRect.height / h0 : 1
  if (Math.abs(sx - sy) > 0.02) return 0

  const wrap = elDoc.createElement('div')
  markInternalNode(wrap)
  wrap.style.cssText = 'position:absolute!important;left:-9999px!important;top:0!important;width:' +
    w0 + 'px!important;overflow:visible!important;visibility:hidden!important;'
  // Shadow DOM so the capture CSS cannot leak (#474): its tag rules beat INHERITED page styles,
  // and mounted document-wide they re-laid-out the live element and poisoned every source rect
  // read below. The caller skips embedded @font-face: every face came from this document.
  const shadow = wrap.attachShadow({ mode: 'open' })
  adoptShadowCSS(shadow, cssText)
  const measured = inertMeasurementCopy(clone)
  shadow.appendChild(measured)
  elDoc.body.appendChild(wrap)

  let pinned = 0
  // Padding and border are read only for content-box nodes: skipping them took 1.5-2 ms off a
  // 400-row transformed scene on Chromium and WebKit (2026-10-17), about 20% of what reconcile
  // adds there.
  const SIDE_W = ['paddingLeft', 'paddingRight', 'borderLeftWidth', 'borderRightWidth']
  const SIDE_H = ['paddingTop', 'paddingBottom', 'borderTopWidth', 'borderBottomWidth']
  const layoutBox = (node, fallbackW, fallbackH) => {
    const cs = getStyle(node)
    const borderBox = cs.boxSizing === 'border-box'
    const read = (value, fallback, sides) => {
      const size = parseFloat(value)
      if (!Number.isFinite(size)) return fallback
      let extra = 0
      if (!borderBox) for (const prop of sides) extra += parseFloat(cs[prop]) || 0
      const exact = size + extra
      // Computed width/height can stay logical/auto-like on unusual boxes. A real used
      // border-box is always within offset*'s sub-pixel rounding distance.
      return Math.abs(exact - fallback) <= 0.51 ? exact : fallback
    }
    return {
      width: read(cs.width, fallbackW, SIDE_W),
      height: read(cs.height, fallbackH, SIDE_H),
    }
  }
  try {
    const measuredRootRect = measured.getBoundingClientRect()
    const measuredRootW = measured.offsetWidth || w0
    const measuredRootH = measured.offsetHeight || h0
    const msx = measuredRootW > 0 && measuredRootRect.width > 0
      ? measuredRootRect.width / measuredRootW : 1
    const msy = measuredRootH > 0 && measuredRootRect.height > 0
      ? measuredRootRect.height / measuredRootH : 1
    // Parallel traversal: `measured` is a deep copy of `clone`, so element structure is
    // identical; the source comes from the session nodeMap. Root box is sized by the
    // foreignObject container, so only descendants are pinned.
    const walk = (cn, mn, frozenAncestor = false) => {
      const cKids = cn.children
      const mKids = mn.children
      const n = Math.min(cKids.length, mKids.length)
      for (let i = 0; i < n; i++) {
        const c = cKids[i]
        const m = mKids[i]
        const src = nodeMap.get(c)
        const inFrozenTree = frozenAncestor || viewportFrozenClones.has(c)
        if (src?.nodeType === 1 && isHTMLEl(c) && c.style && src.isConnected) {
          const sr = src.getBoundingClientRect()
          if (sr.width > 0 && sr.height > 0) {
            const mr = m.getBoundingClientRect()
            let sourceW = sr.width / sx
            let sourceH = sr.height / sy
            let measuredW = mr.width
            let measuredH = mr.height
            const sourceLayoutW = src.offsetWidth || sourceW
            const sourceLayoutH = src.offsetHeight || sourceH
            const measuredLayoutW = m.offsetWidth || measuredW
            const measuredLayoutH = m.offsetHeight || measuredH
            // A rect includes the transforms of the node and its ancestors, and pinning it
            // while the clone keeps them applies them twice (#489): affected branches use
            // pre-transform border boxes. Chromium flattens some frozen fixed/sticky
            // transforms to a painted-size box, while Firefox can retain a residual matrix.
            const transformed =
              Math.abs(sourceW - sourceLayoutW) > RECONCILE_EPS ||
              Math.abs(sourceH - sourceLayoutH) > RECONCILE_EPS ||
              Math.abs(measuredW - measuredLayoutW) > RECONCILE_EPS ||
              Math.abs(measuredH - measuredLayoutH) > RECONCILE_EPS
            if (inFrozenTree) {
              // Freezing a positioned ancestor can drop a transform from this branch: bake only
              // that part into the layout box, after restoring the measured root's scale (source
              // rects were normalized by the live root, measured ones include the clone root).
              const measuredBox = layoutBox(m, measuredLayoutW, measuredLayoutH)
              sourceW = measuredW > 0 ? sourceW * msx * measuredBox.width / measuredW : sourceW
              sourceH = measuredH > 0 ? sourceH * msy * measuredBox.height / measuredH : sourceH
              measuredW = measuredBox.width
              measuredH = measuredBox.height
            } else if (transformed) {
              const sourceBox = layoutBox(src, sourceLayoutW, sourceLayoutH)
              const measuredBox = layoutBox(m, measuredLayoutW, measuredLayoutH)
              sourceW = sourceBox.width
              sourceH = sourceBox.height
              measuredW = measuredBox.width
              measuredH = measuredBox.height
            }
            const dw = measuredW - sourceW
            const dh = measuredH - sourceH
            if (Math.abs(dw) > RECONCILE_EPS || Math.abs(dh) > RECONCILE_EPS) {
              c.style.boxSizing = 'border-box'
              c.style.width = `${limitDecimals(sourceW)}px`
              c.style.height = `${limitDecimals(sourceH)}px`
              pinned++
            }
          }
        }
        walk(c, m, inFrozenTree)
      }
    }
    walk(clone, measured)
  } finally {
    wrap.remove()
  }
  return pinned
}

/**
 * UA part pseudos the clone can only style through author rules: scrollbars (#334), meter and
 * progress (#502), and the slider Chromium clones natively. Chromium and WebKit answer
 * getComputedStyle for them with the host's style, so the rules are the one path all three
 * share. No `::-moz-range-*`: Firefox always paints the range replacement from clone.js.
 */
const PART_PSEUDO = /::-(?:webkit-(?:scrollbar|meter|progress|slider)|moz-(?:meter|progress))/i

/**
 * Recursively collect the CSS rules whose selectors name a part pseudo, each with only the
 * selectors of its list that do. Pinned by __tests__/module.background.plain.test.js.
 * @param {CSSRuleList} rules
 * @param {Set<string>} seen - dedupe by cssText
 * @returns {string}
 */
function collectScrollbarRulesFromRules(rules, seen = new Set()) {
  let out = ''
  if (!rules) return out
  for (let i = 0; i < rules.length; i++) {
    const rule = rules[i]
    try {
      if (rule.type === CSSRule.IMPORT_RULE && rule.styleSheet) {
        out += collectScrollbarRulesFromRules(rule.styleSheet.cssRules, seen)
        continue
      }
      if (rule.type === CSSRule.MEDIA_RULE && rule.cssRules) {
        const inner = collectScrollbarRulesFromRules(rule.cssRules, seen)
        if (inner) out += `@media ${rule.conditionText}{${inner}}`
        continue
      }
      if (rule.type === CSSRule.STYLE_RULE) {
        const sel = rule.selectorText || ''
        if (PART_PSEUDO.test(sel)) {
          let text = rule.cssText
          // A list can name a part next to ordinary selectors (`.a .b, .a::-webkit-scrollbar`).
          // Copied whole, the ordinary ones restyled clone nodes over their class.
          const all = splitTopLevel(sel, ',')
          const parts = all.filter((one) => PART_PSEUDO.test(one))
          if (parts.length < all.length && text.startsWith(sel)) text = parts.join(',') + text.slice(sel.length)
          if (text && !seen.has(text)) {
            seen.add(text)
            out += text
          }
        }
      }
    } catch {
      // CORS or invalid rule; skip
    }
  }
  return out
}

/** Memo per document: scanning every rule's cssText on each capture is O(stylesheet size).
 *  The fingerprint (href + rule count per sheet) is O(#sheets) and catches inserts/removals;
 *  the style epoch catches a sheet rewritten at the same rule count and `invalidate: true`,
 *  which kept a red <progress> red after its rule turned blue. */
const _scrollbarCSSMemo = new WeakMap()

/** href plus rule count per sheet. Moves when a sheet is added, removed or grows; a
 *  cross-origin sheet counts as -1. */
function scrollbarFingerprint(doc) {
  let fp = ''
  for (const sheet of doc.styleSheets) {
    let n = -1
    try { n = sheet.cssRules ? sheet.cssRules.length : -1 } catch { /* cross-origin */ }
    fp += (sheet.href || 'inline') + ':' + n + '|'
  }
  return fp
}

/**
 * Extract the part-pseudo rules from the document's stylesheets, so a styled scrollbar (#334),
 * meter or progress (#502) paints instead of the UA default. The name and the public
 * `scrollbarCSS` artifact predate meter and progress. Memoized on the fingerprint above.
 * Pinned by __tests__/utils.capture.helpers.test.js and, against the live element,
 * __tests__/visual.fidelity.livedom.test.js.
 * @param {Document} doc
 * @returns {string}
 */
export function collectScrollbarCSS(doc) {
  if (!doc || !doc.styleSheets) return ''
  const fp = scrollbarFingerprint(doc)
  const memo = _scrollbarCSSMemo.get(doc)
  if (memo && memo.fp === fp && memo.env === env) return memo.css
  const seen = new Set()
  let out = ''
  for (const sheet of Array.from(doc.styleSheets)) {
    try {
      const rules = sheet.cssRules
      if (rules) out += collectScrollbarRulesFromRules(rules, seen)
    } catch {
      // Cross-origin stylesheet; cannot read cssRules
    }
  }
  _scrollbarCSSMemo.set(doc, { fp, env, css: out })
  return out
}

/**
 * The CSS that makes a finished clone render like the page, stamped onto the capture state.
 * It belongs to the CLONE, not an engine: both engines need the identical string, and one that
 * recomputed it would be a refactor away from disagreeing with the other.
 *
 * @param {object} state - capture state carrying `clone` and `element`
 * @param {string} fontsCSS - embedded @font-face payload for this capture
 * @param {Set<string>|null} universe - the property set the clone's snapshots were pruned by
 *   (prepareClone, or diff.js for a splice); null for full reads
 * @returns {{baseCSS: string, scrollbarCSS: string, fontsCSS: string}}
 */
export function assembleCaptureCSS(state, fontsCSS, universe) {
  const usedTags = collectUsedTagNames(state.clone).sort()
  const tagKey = usedTags.join(',')
  // The reset is pruned by the universe, so a memo keyed on the tags alone served a reset
  // built before CSS naming `appearance` arrived, and the control painted native (#502).
  const memo = cache.baseStyle.get(tagKey)
  let baseCSS
  if (memo && memo.universe === universe) {
    baseCSS = memo.css
  } else {
    baseCSS = generateDedupedBaseCSS(usedTags, universe)
    cache.baseStyle.set(tagKey, { universe, css: baseCSS })
  }
  const scrollbarCSS = collectScrollbarCSS(state.element?.ownerDocument || document)
  state.fontsCSS = fontsCSS
  state.baseCSS = baseCSS
  state.scrollbarCSS = scrollbarCSS
  return { baseCSS, scrollbarCSS, fontsCSS }
}

// [property, axis]; the CSS function that keeps the used size is the property's own min/max.
const ROOT_PERCENT_PROPS = [['max-width', 'x'], ['min-width', 'x'], ['max-height', 'y'], ['min-height', 'y']]

/**
 * Freeze the capture root's percentage min/max sizes to the pixels they resolved to live: the
 * computed `max-width: 30%` resolves in the foreignObject against a container about as wide as
 * the root, and a popup came out a third of its width (#532). Written as `max(<value>, used)`
 * or `min(<value>, used)`, so a constraint the page did not apply or a wrongly guessed
 * containing block cannot move the clone off the live box. Horizontal writing modes only.
 * Pinned by __tests__/core.prepare.rootPercentSize.test.js.
 * @param {Element} element - source root
 * @param {HTMLElement} clone - its clone
 * @param {CSSStyleDeclaration} cs - the root's computed style
 */
export function freezeRootPercentSizes(element, clone, cs) {
  let basis = null
  for (const [prop, axis] of ROOT_PERCENT_PROPS) {
    const value = cs.getPropertyValue(prop)
    if (!value.includes('%')) continue
    if (cs.writingMode !== 'horizontal-tb') return
    basis ||= percentBasis(element, cs)
    const base = axis === 'x' ? basis.w : basis.h
    const text = value.replace(/(-?\d*\.?\d+(?:e[+-]?\d+)?)%/gi, (_, n) => `${base * n / 100}px`)
    const used = parseFloat(axis === 'x' ? cs.width : cs.height)
    clone.style.setProperty(prop, Number.isFinite(used) ? `${prop.slice(0, 3)}(${text}, ${used}px)` : text)
  }
}

/**
 * Width and height a percentage on `element`'s box resolves against: its containing block.
 * @param {Element} element
 * @param {CSSStyleDeclaration} cs
 * @returns {{w:number,h:number}}
 */
function percentBasis(element, cs) {
  const doc = element.ownerDocument
  const root = doc.documentElement
  const viewport = { w: root.clientWidth, h: root.clientHeight }
  if (cs.position === 'fixed') return viewport
  if (cs.position === 'absolute') {
    const op = element.offsetParent
    // No positioned ancestor: the initial containing block, which offsetParent reports as body.
    if (!op || ((op === doc.body || op === root) && getComputedStyle(op).position === 'static')) return viewport
    return { w: op.clientWidth, h: op.clientHeight }
  }
  const parent = element.parentElement
  if (!parent) return viewport
  const ps = getComputedStyle(parent)
  const n = (p) => parseFloat(ps.getPropertyValue(p)) || 0
  return {
    w: parent.clientWidth - n('padding-left') - n('padding-right'),
    h: parent.clientHeight - n('padding-top') - n('padding-bottom'),
  }
}

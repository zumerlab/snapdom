/**
 * Emulates backdrop-filter in the clone. Chromium's svg-as-image rasterizer drops it, or paints
 * it over a misplaced region when a filtered element sits in the backdrop (#457). So the effect
 * is pre-composed: a copy of what paints under the element, clipped to its box, under
 * `filter`, which the rasterizer supports. Runs after inlining, so the copy reuses resources.
 * @module backdropFilter
 */

import { getStyle } from '../utils'
import { clipRect, createClipReads, cullBox, extentOf, filterReach, finishClipHusks, gapTo, isOutsideClip, makeClipHusk, stacksBlocks } from '../core/clone.js'
import { formsStackingContext, neutralizeRootMarginCollapse } from '../utils/capture.helpers.js'
import { URL_PROPS } from './background.js'
import { splitTopLevel } from './styleScan.js'

/**
 * Pre-compose every backdrop-filter in the clone as a frost layer. Each target gets its own copy
 * of the clone, left with what paints under it and the filter can reach (trimCopy). The capture root (its backdrop is outside the capture) and replaced elements are
 * skipped. Pinned by the frosted-vs-control pixel check in __tests__/core.capture.diff.test.js
 * and __tests__/audit.tier5.fidelity.test.js.
 * @param {Element} root - Original capture root (for viewport rects)
 * @param {Element} clone - Prepared clone (styles and resources already inlined)
 * @param {Map<Node, Node>} [nodeMap] - the capture's own; the global one is stale in nested iframes
 */
export function emulateBackdropFilters(root, clone, nodeMap = new Map()) {
  const targets = []
  const walker = document.createTreeWalker(clone, NodeFilter.SHOW_ELEMENT)
  for (let n = walker.currentNode; n; n = walker.nextNode()) {
    const orig = nodeMap.get(n)
    if ((orig?.nodeType !== 1)) continue
    const cs = getStyle(orig)
    const bf = cs.getPropertyValue('backdrop-filter') || cs.getPropertyValue('-webkit-backdrop-filter')
    // Skip the capture root itself: its backdrop lies outside the captured subtree.
    if (bf && bf !== 'none' && n !== clone) targets.push({ cloneEl: n, orig, bf, path: pathTo(clone, n) })
  }
  if (!targets.length) return

  const rootRect = root.getBoundingClientRect()
  // Snapshot every backdrop copy from the pristine clone before any frost mutates it.
  // The live layout is untouched until the frost loop, so every copy shares one set of reads.
  const reads = createClipReads()
  const places = new WeakMap()
  const jobs = targets.map((t) => {
    const copy = clone.cloneNode(true)
    // The bf elements under this one stay in its copy: kill their raw backdrop-filter so the
    // rasterizer can't smear it (#457).
    for (const { path } of targets) {
      const { style } = nodeAtPath(copy, path)
      style.setProperty('backdrop-filter', 'none', 'important')
      style.setProperty('-webkit-backdrop-filter', 'none', 'important')
    }
    trimCopy(copy, clone, root, t, nodeMap, reads, places)
    emptyCopiedStyles(copy)
    return { ...t, copy }
  })

  for (const { cloneEl, orig, bf, copy } of jobs) {
    // A replaced element renders no children, so the prepended layers never paint, while
    // insertFrost wipes its own background with !important. An <input>, <textarea> or <img>
    // lost its background for nothing; leaving it alone loses only the blur.
    if (REPLACED_ELEMENTS.has(cloneEl.tagName)) continue
    insertFrost(cloneEl, orig, bf, copy, rootRect)
  }
}

/** What the background layer takes from the element besides its color and image. */
const BG_PROPS = ['background-size', 'background-position', 'background-repeat', 'background-origin', 'background-clip']

/** The element's border, which the background layer paints instead. border-image-source comes
 *  from the clone's inline style when the clone inlined it as a data URL. */
const BORDER_PROPS = [
  'border-top-style', 'border-right-style', 'border-bottom-style', 'border-left-style',
  'border-top-width', 'border-right-width', 'border-bottom-width', 'border-left-width',
  'border-top-color', 'border-right-color', 'border-bottom-color', 'border-left-color',
  'border-image-source', 'border-image-slice', 'border-image-width', 'border-image-outset', 'border-image-repeat',
]

/** Elements whose children are not rendered, so a prepended layer cannot paint inside them. */
const REPLACED_ELEMENTS = new Set([
  'IMG', 'INPUT', 'TEXTAREA', 'SELECT', 'CANVAS', 'VIDEO', 'AUDIO', 'IFRAME',
  'EMBED', 'OBJECT', 'PROGRESS', 'METER', 'HR', 'BR',
])

/**
 * Mount the backdrop copy under the element as two layers: the filtered copy at z -2, the
 * element's own background, inset shadows and (layerBox) border at z -1, content on top. The copy is positioned
 * so the element's box lands on the same spot of the copy it occupies in the live page.
 * @param {HTMLElement} cloneEl
 * @param {Element} orig - the live element, for its rect and computed background
 * @param {string} bf - the backdrop-filter value, applied as `filter` on the copy
 * @param {HTMLElement} copy - the pruned clone copy, from emulateBackdropFilters
 * @param {DOMRect} rootRect
 */
function insertFrost(cloneEl, orig, bf, copy, rootRect) {
  const r = orig.getBoundingClientRect()
  if (!r.width || !r.height) return
  const cs = getStyle(orig)

  // The copy re-applies the transforms it contains, and the element's ancestor
  // transforms scale it again. Counter-scale so the frost content lands 1:1;
  // the accumulated ancestor scale falls out of rect vs layout width.
  const s = orig.offsetWidth ? r.width / orig.offsetWidth : 1
  const k = Math.abs(s - 1) > 0.001 ? 1 / s : 1
  copy.style.position = 'absolute'
  copy.style.left = `${(rootRect.left - r.left) * k}px`
  copy.style.top = `${(rootRect.top - r.top) * k}px`
  copy.style.width = `${rootRect.width}px`
  copy.style.height = `${rootRect.height}px`
  copy.style.margin = '0'
  copy.style.filter = bf
  if (k !== 1) {
    copy.style.transform = `scale(${k})`
    copy.style.transformOrigin = 'top left'
  }

  // Browsers apply the backdrop to the whole border box. Where the layers can reach it and
  // the border lets the backdrop show (seesThrough), the frost covers it with no border of its
  // own, so its padding box, the copy's containing block, starts at the border box's corner,
  // where the copy is placed from. Otherwise the frost keeps to the element's padding box,
  // under a transparent border as wide as the element's or at inset 0 in a scroll container,
  // and the copy steps back by the border (#593: it sat one border width right and down, 86%
  // of the padding box wrong under a 10px border). An opaque border keeps the frost inside
  // it because WebKit lets a frost cut at the outer rounded edge show along it.
  // Pinned by __tests__/module.backdropFilter.border.test.js.
  const widths = [cs.borderTopWidth, cs.borderRightWidth, cs.borderBottomWidth, cs.borderLeftWidth]
  const { coversBorder, movesBorder } = layerBox(cs)
  const out = `inset:${widths.map((w) => `-${w}`).join(' ')};`
  const box = coversBorder ? `${out}border:solid transparent;border-width:${widths.join(' ')};` : 'inset:0;'
  const through = coversBorder && seesThrough(cs)
  // A box that clips its content cuts its layers at the padding box, so the border showed no
  // frost. Where the engine can move the clip edge out to the border box (not WebKit, and
  // Firefox only by one length, so only for even borders), the box clips there instead, and
  // its border moves to a layer above the content, which would otherwise cover it where it
  // overflows. Under a translucent border that overflow shows through.
  const ring = through && cs.overflowX !== 'visible' && cs.overflowY !== 'visible' && clipMargin(widths)
  if (!through) {
    copy.style.left = `${(rootRect.left - r.left) * k - parseFloat(cs.borderLeftWidth)}px`
    copy.style.top = `${(rootRect.top - r.top) * k - parseFloat(cs.borderTopWidth)}px`
  }
  const frost = document.createElement('div')
  frost.style.cssText = `position:absolute;${through ? out : box}border-radius:inherit;overflow:hidden;z-index:-2`
  frost.appendChild(copy)

  // The element's background and inset shadows paint ABOVE its backdrop, but the negative-z
  // frost paints above the element's own, so they move to a layer between the frost and the
  // content. Once that layer covers the border box it also paints over the element's border, so
  // the border moves with them, and the layer paints all three in the browser's order. Inlined
  // data-URL backgrounds live on the clone's inline style; gradients/colors only in the
  // computed style. The padding places a content-box background.
  const bg = document.createElement('div')
  bg.style.cssText = `position:absolute;${box}border-radius:inherit;z-index:-1`
  bg.style.padding = `${cs.paddingTop} ${cs.paddingRight} ${cs.paddingBottom} ${cs.paddingLeft}`
  bg.style.backgroundColor = cs.backgroundColor
  bg.style.backgroundImage = cloneEl.style.backgroundImage || cs.backgroundImage
  for (const p of BG_PROPS) bg.style.setProperty(p, cs.getPropertyValue(p))
  let edge = null
  if (movesBorder || ring) {
    const to = ring ? (edge = document.createElement('div')) : bg
    if (ring) {
      edge.style.cssText = `position:absolute;${box}border-radius:inherit;z-index:2147483647;pointer-events:none`
      cloneEl.style.setProperty('overflow', 'clip', 'important')
      cloneEl.style.setProperty('overflow-clip-margin', ring, 'important')
      // `clip` starts no formatting context, which `hidden` did.
      if (cs.display === 'block') cloneEl.style.setProperty('display', 'flow-root', 'important')
    }
    for (const p of BORDER_PROPS) to.style.setProperty(p, cloneEl.style.getPropertyValue(p) || cs.getPropertyValue(p))
    cloneEl.style.setProperty('border-color', 'transparent', 'important')
    cloneEl.style.setProperty('border-image', 'none', 'important')
  }
  // Outer shadows stay on the element: they paint outside its border box, where no layer is.
  const { inset: insetShadows, outer } = splitBoxShadow(cs.boxShadow)
  if (insetShadows) {
    bg.style.boxShadow = insetShadows
    cloneEl.style.setProperty('box-shadow', outer || 'none', 'important')
  }
  cloneEl.style.setProperty('background-color', 'transparent', 'important')
  cloneEl.style.setProperty('background-image', 'none', 'important')
  cloneEl.style.setProperty('backdrop-filter', 'none', 'important')
  cloneEl.style.setProperty('-webkit-backdrop-filter', 'none', 'important')
  if (cs.position === 'static') cloneEl.style.position = 'relative'
  // Stacking context so the negative-z layers stay inside this element
  cloneEl.style.isolation = 'isolate'
  cloneEl.prepend(bg)
  cloneEl.prepend(frost)
  if (edge) cloneEl.append(edge)
}

/**
 * Where the frost and background layers sit, from the element's overflow. They cover its border
 * box, and the background layer paints its border, unless it clips its content: a clipping
 * element would cut the moved border off at its padding box, so it keeps its own border. A scroll
 * container keeps both layers in its padding box, at inset 0, because layers reaching into the
 * border box stretch its scrollable area and showed scrollbars.
 * @param {CSSStyleDeclaration} cs - the element's computed style
 * @returns {{coversBorder: boolean, movesBorder: boolean}}
 */
function layerBox(cs) {
  const overflow = `${cs.overflowX} ${cs.overflowY}`
  if (/auto|scroll/.test(overflow)) return { coversBorder: false, movesBorder: false }
  return { coversBorder: true, movesBorder: overflow === 'visible visible' }
}

/**
 * The `overflow-clip-margin` that moves a clipping box's clip edge out to its border box, or
 * '' where the engine has none that does: Chromium takes the box keyword, Firefox one length,
 * which fits only a border of one width, and WebKit neither.
 * @param {string[]} widths - the computed border widths, top to left
 * @returns {string}
 */
function clipMargin(widths) {
  if (CSS.supports('overflow-clip-margin', 'border-box')) return 'border-box'
  return widths.every((w) => w === widths[0]) && CSS.supports('overflow-clip-margin', widths[0]) ? widths[0] : ''
}

/**
 * Whether the backdrop shows through the element's border: a side that is translucent or not
 * solid (the gaps of a dashed one), or a border image.
 * @param {CSSStyleDeclaration} cs - the element's computed style
 * @returns {boolean}
 */
function seesThrough(cs) {
  if (cs.borderImageSource !== 'none') return true
  for (const side of ['Top', 'Right', 'Bottom', 'Left']) {
    const style = cs[`border${side}Style`]
    if (style === 'none' || style === 'hidden' || !parseFloat(cs[`border${side}Width`])) continue
    // An opaque computed colour serializes as rgb(), anything with alpha or in another space not.
    if (style !== 'solid' || !cs[`border${side}Color`].startsWith('rgb(')) return true
  }
  return false
}

/**
 * Splits a computed box-shadow list into its inset and outer shadows.
 * @param {string} value - e.g. `rgba(255, 255, 255, 0.14) 0px 0px 0px 1px inset, rgb(0, 0, 0) 0px 2px 4px 0px`
 * @returns {{inset: string, outer: string}} each a comma-joined list, '' when there are none
 */
function splitBoxShadow(value) {
  const inset = [], outer = []
  if (value && value !== 'none') {
    for (const layer of splitTopLevel(value, ',')) (/\binset\b/i.test(layer) ? inset : outer).push(layer.trim())
  }
  return { inset: inset.join(', '), outer: outer.join(', ') }
}

// Blur samples pixels from outside the element's box; keep payload within this bleed.
const PRUNE_MARGIN = 128

/**
 * Trims a copy to what the frost can show. A subtree that paints above the frosted element, or
 * nowhere within the filter's reach of its box, becomes a husk, as in clip mode (isOutsideClip,
 * makeClipHusk, finishClipHusks): it keeps only its box, so what stays does not move, and no
 * image (img src, background, mask or border image). Nodes kept but out of the payload margin
 * lose their img src and background-image.
 *
 * What comes after the element in the tree stays when it lies under it: a sticky header or a
 * fixed bar is often written before the content it blurs, and its frost came out empty. The
 * rest is cut off where nothing moves without it. In a flex row or a line of text it is not,
 * or the glass cards of a row drew each other's frost at the wrong place.
 * Pinned by __tests__/module.backdropFilter.stacking.test.js.
 * @param {Element} copy - a copy of `clone`, child for child
 * @param {Element} clone
 * @param {Element} root - the capture root
 * @param {{orig: Element, bf: string, path: number[]}} target - the frosted element
 * @param {Map<Node, Node>} nodeMap
 * @param {ReturnType<typeof createClipReads>} reads - the live layout reads every copy shares
 * @param {WeakMap<Element, ReturnType<typeof placeOf>>} places - and what they know of stacking
 */
function trimCopy(copy, clone, root, { orig: target, bf, path }, nodeMap, reads, places) {
  const rect = target.getBoundingClientRect()
  const reach = filterReach(bf)
  const husks = new Map()
  const clip = {
    rect: { left: rect.left - reach, top: rect.top - reach, right: rect.right + reach, bottom: rect.bottom + reach },
    root, husks, ...reads,
  }
  // After the element, only what lies behind it: a neighbour's color must not bleed in.
  const behind = { ...clip, margin: 0, rect: { left: rect.left + 0.5, top: rect.top + 0.5, right: rect.right - 0.5, bottom: rect.bottom - 0.5 } }
  // For each ancestor of the element, the level at which the branch that leads to it paints
  // among the others there: that of the outermost stacking context left on the way.
  const levels = []
  let below = clone
  const chain = path.map((i) => (below = below.children[i]))
  const place = (o) => {
    const orig = nodeMap.get(o)
    let p = places.get(orig)
    if (!p) places.set(orig, p = placeOf(orig, o))
    return p
  }
  for (let d = path.length - 1, level = 0; d >= 0; d--) {
    const p = nodeMap.has(chain[d]) && place(chain[d])
    if (p.context) level = p.level
    levels[d] = level
  }
  // Flow content paints under level 0.
  const isAbove = (p, level, after) => (p.level === null ? level < 0 : p.level > level || (p.level === level && after))
  const hide = (c, orig) => {
    if (!cullBox(orig, clip)) {
      c.style.setProperty('opacity', '0', 'important')
      return c
    }
    // A husk that keeps its style (not a plain box: absolute, float...) keeps the clone's
    // inline style too, inlined data URLs included.
    const husk = makeClipHusk(orig, clip, c)
    for (const p of URL_PROPS) if (husk.style?.getPropertyValue(p)) husk.style.setProperty(p, 'none')
    c.replaceWith(husk)
    return husk
  }
  const kept = new Map()
  // depth: how far down the path to the element, -1 off it. level: that of the element's branch,
  // null inside a stacking context that is under it as a whole. after: past it in the tree.
  const stack = [{ c: copy, o: clone, depth: 0, level: null, after: false }]
  while (stack.length) {
    const { c, o, depth, level, after } = stack.pop()
    const orig = nodeMap.get(o)
    let inner = level
    if (depth === path.length) {
      hide(c, orig)
      continue
    }
    if (orig?.nodeType === 1) {
      const r = clipRect(orig, clip)
      if (depth < 0) {
        const p = isOutsideClip(orig, after ? behind : clip) || (level !== null && place(o))
        if (p && (p === true || isAbove(p, level, after))) {
          hide(c, orig)
          continue
        }
        if (p.context) inner = null
      }
      kept.set(c, orig)
      if (r.left > rect.right + PRUNE_MARGIN || r.right < rect.left - PRUNE_MARGIN ||
          r.top > rect.bottom + PRUNE_MARGIN || r.bottom < rect.top - PRUNE_MARGIN) {
        if (c.tagName === 'IMG') c.setAttribute('src', 'data:image/gif;base64,R0lGODlhAQABAAAAACwAAAAAAQABAAA=')
        if (c.style) c.style.backgroundImage = 'none'
      }
    }
    const cc = c.children, oc = o.children
    if (depth < 0) {
      for (let i = 0; i < cc.length; i++) stack.push({ c: cc[i], o: oc[i], depth, level: inner, after })
      continue
    }
    const next = path[depth]
    const branch = levels[depth]
    const isLoose = looseIn(nodeMap.get(oc[next])?.parentElement)
    let last = cc.length - 1
    for (; last > next; last--) {
      const el = nodeMap.get(oc[last])
      if (el && !(isLoose(el) && (gapTo(behind.rect, extentOf(el, clip)) > 0 || isAbove(place(oc[last]), branch, true)))) break
    }
    const end = cc[last]
    if (!hasTextAfter(end)) {
      while (end.nextSibling) end.nextSibling.remove()
      if (last === next && depth === path.length - 1 && isLoose(target)) end.remove()
    }
    for (let i = 0; i < cc.length; i++) {
      // An ::after has no live box to read.
      if (i > next && !nodeMap.has(oc[i])) cc[i].style.setProperty('opacity', '0', 'important')
      else stack.push({ c: cc[i], o: oc[i], depth: i === next ? depth + 1 : -1, level: branch, after: i > next })
    }
  }
  // As in a clip capture, the margins that collapse through the root's edges are zeroed once
  // the husks are dressed, or a husk standing for the first child takes its margin back.
  const standIns = finishClipHusks(copy, clip, null)
  if (standIns.size) neutralizeRootMarginCollapse(root, copy, kept, standIns)
}

/**
 * Empties the copy's <style> elements. Each copies one the clone already holds, and a <style>
 * applies to the whole document wherever it sits, so the copy's rules add only size: the whole
 * author sheet once per frosted element. Emptied, not removed, so sibling selectors still match
 * the same elements in the copy.
 * @param {Element} copy
 */
function emptyCopiedStyles(copy) {
  for (const style of copy.querySelectorAll('style')) {
    // A prelude-less @scope applies to the <style>'s own parent, which here is in the copy.
    if (!/@scope\s*\{/.test(style.textContent)) style.textContent = ''
  }
}

/**
 * An element's place in the stacking order: its level, null for flow content, and whether it
 * keeps the levels of what it holds to itself.
 * @param {Element} orig
 * @param {HTMLElement} cloneEl - its clone, whose inline z-index stands for the top layer
 * @returns {{context: boolean, level: number|null}}
 */
function placeOf(orig, cloneEl) {
  const cs = getStyle(orig)
  const parentCs = orig.parentElement && getStyle(orig.parentElement)
  const context = formsStackingContext(cs, parentCs)
  const inFlow = cs.position === 'static'
  if (!context && inFlow) return { context, level: null }
  const leveled = !inFlow || /flex|grid/.test(parentCs?.display || '')
  return { context, level: leveled ? parseInt(cloneEl.style.zIndex || cs.zIndex) || 0 : 0 }
}

/**
 * Whether a child can go without moving the ones before it, for the children of one parent: a
 * block that follows them in a block flow, any item of a grid, whose tracks the clone holds in
 * pixels, or a box out of the flow.
 * @param {Element|null|undefined} parent
 * @returns {(el: Element) => boolean}
 */
function looseIn(parent) {
  const grid = !!parent && /grid/.test(getStyle(parent).display)
  const blocks = stacksBlocks(parent)
  return (el) => {
    const cs = getStyle(el)
    return grid || cs.position === 'absolute' || cs.position === 'fixed' ||
      (blocks && cs.float === 'none' && !/^(inline|contents|ruby)/.test(cs.display))
  }
}

/** Whether text of the same parent follows a node. */
function hasTextAfter(node) {
  while ((node = node.nextSibling)) if (node.nodeType === 3 && /\S/.test(node.data)) return true
  return false
}

/** Child-index path from root to node (both in the same tree). */
function pathTo(root, node) {
  const path = []
  for (let n = node; n !== root; n = n.parentElement) {
    if (!n?.parentElement) return null
    path.push([...n.parentElement.children].indexOf(n))
  }
  return path.reverse()
}

/** The node a pathTo() path points at inside another tree of the same shape. */
function nodeAtPath(root, path) {
  if (!path) return null
  let n = root
  for (const i of path) {
    n = n.children[i]
    if (!n) return null
  }
  return n
}

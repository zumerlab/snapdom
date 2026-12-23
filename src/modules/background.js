/**
 * Inline url() backgrounds, masks and border-images onto the clone, per node. The style
 * snapshot writes `background-image: none` for any remote url(), so the shared CSS never points
 * at a resource the svg cannot load; this pass reads the real value live, fetches it and puts
 * the data URL inline with the longhands that keep it in place. A fixed-attachment layer is
 * frozen to the viewport slice the user saw.
 * @module background
 */
import { processAssets } from '../utils/image.js'
import { isFirefox, isIOS } from '../utils/browser.js'

import { extractURL, getStyle, inlineSingleBackgroundEntry, splitBackgroundImage } from '../utils'
import { needsBackgroundInline, snapshotFor } from './styles.js'
import { sessionWarn } from '../utils/debug.js'

/** Props that can contain url(...) and may need inlining. */
export const URL_PROPS = [
  'background-image',
  'list-style-image',

  // Mask shorthands & images (both standard and WebKit)
  'mask',
  'mask-image',
  '-webkit-mask',
  '-webkit-mask-image',

  // Mask sources (rare, but keep)
  'mask-source',
  'mask-box-image-source',
  'mask-border-source',
  '-webkit-mask-box-image-source',

  // Border image
  'border-image',
  'border-image-source',
]

/** Mask longhands to preserve spatial layout (copy as-is).
 * Must run AFTER the `mask` shorthand in URL_PROPS: setting the shorthand
 * resets every longhand to its initial value (#402: lost mask-mode/composite). */
const MASK_LAYOUT_PROPS = [
  'mask-position',
  'mask-size',
  'mask-repeat',
  'mask-mode',
  'mask-composite',
  // WebKit variants
  '-webkit-mask-position',
  '-webkit-mask-size',
  '-webkit-mask-repeat',
  '-webkit-mask-composite',
  // Extra (optional but helpful across engines)
  'mask-origin',
  'mask-clip',
  '-webkit-mask-origin',
  '-webkit-mask-clip',
  // Some engines expose X/Y position separately:
  '-webkit-mask-position-x',
  '-webkit-mask-position-y',
]
/** Background longhands copied only when the node has a background at all (see hasBg). */
const BG_LAYOUT_PROPS = [
  'background-position', 'background-position-x', 'background-position-y',
  'background-size', 'background-repeat',
  'background-origin', 'background-clip',
  'background-attachment', 'background-blend-mode'
]
/** Border-image aux longhands (copy only when active) */
const BORDER_AUX_PROPS = [
  'border-image-slice',
  'border-image-width',
  'border-image-outset',
  'border-image-repeat',
]

/** Prefix of the custom properties shareLayers declares on the clone root. */
export const SHARED_LAYER = '--snapdom-b'

/** The longest value a declaration may substitute to. Blink and Gecko drop one that holds a
 *  `var()` once it passes 2,097,152 characters. */
export const SHARED_VALUE_MAX = 2000000

/**
 * A writer of one declaration's layers that gives an image several nodes use one copy in the
 * clone: its first use is written as it is, and from the second the nodes get
 * `var(--snapdom-bN)`, declared on `root`'s inline style. Writing and serializing the copies
 * was most of such a capture (#600: the issue's demo, 60 icons on one sprite and 8 cards on
 * one photo, 254 to 58 ms in Chromium). Only a quoted data: image URL of 1,024 characters or
 * more with nothing to escape: a form-control icon is not worth a property. A declaration
 * whose layers together pass SHARED_VALUE_MAX keeps them all as written, because the limit
 * counts the value after substitution: two layers of 1.2M each, shared, painted nothing in
 * Chromium and Firefox. compress reads the layer back through `root`
 * (compressClonedBackgrounds), and the svg engine drops a declaration nothing uses any more
 * (shareDataUrls).
 * Pinned by __tests__/module.background.shared.test.js.
 * @param {HTMLElement} root - the clone root of this pass
 * @returns {(layers: string[]) => string}
 */
function shareLayers(root) {
  const seen = new Map()
  let next = 0
  const share = (layer) => {
    if (layer.length < 1024 || !layer.startsWith('url("data:image/') ||
        !layer.endsWith('")') || layer.indexOf('"', 5) !== layer.length - 2 || layer.includes('\\')) return layer
    const ref = seen.get(layer)
    if (ref) return ref
    if (ref === undefined) { seen.set(layer, ''); return layer }
    const name = SHARED_LAYER + next++
    root.style.setProperty(name, layer)
    seen.set(layer, `var(${name})`)
    return `var(${name})`
  }
  return (layers) => {
    const value = layers.join(', ')
    return value.length > SHARED_VALUE_MAX ? value : layers.map(share).join(', ')
  }
}

/**
 * Inline URL-bearing properties (background/mask/border-image) from one source element onto its
 * clone, plus the layout longhands that keep them positioned (mask position/size, bg layout for
 * background-clip:text, border-image auxiliaries).
 * @param {Element} srcNode
 * @param {HTMLElement} cloneNode
 * @param {WeakMap} styleCache
 * @param {Object} options
 * @param {(layers: string[]) => string} share - shareLayers of this pass
 * @param {object} [session] - capture warning log
 */
async function inlineBackgroundForNode(srcNode, cloneNode, styleCache, options, share, session) {
  const style = styleCache.get(srcNode) || getStyle(srcNode)
  if (!styleCache.has(srcNode)) styleCache.set(srcNode, style)
  // Reuse this capture's snapshot (validated independently by v2 PR #492): a prop absent from
  // it was pruned as default, so '' skips it. No snapshot (stale stamps, or the Firefox
  // bg-clip:text fallback) reads live.
  const snap = snapshotFor(srcNode)
  const read = snap
    ? (prop) => (prop in snap ? snap[prop] : '')
    : (prop) => style.getPropertyValue(prop)

  // Border-image present?
  const bi = read('border-image')
  const bis = read('border-image-source')
  const hasBorderImage = (bi && bi !== 'none') || (bis && bis !== 'none')

  // Background layout longhands are inert without a background but never empty, so they are
  // copied only when one exists. background-color counts, for the background-clip:text trick.
  const bgImage = style.getPropertyValue('background-image')
  const bgColor = read('background-color')
  const hasBg =
    (bgImage && bgImage !== 'none') ||
    (bgColor && bgColor !== 'rgba(0, 0, 0, 0)' && bgColor !== 'transparent') ||
    /url\s*\(|gradient\s*\(/i.test(style.getPropertyValue('background') || '')
  // Firefox cannot rasterize background-clip:text in a foreignObject, so the style snapshot
  // already swapped such a background for a plain text colour (applyBgClipTextFallback);
  // re-copying it here would paint the gradient as a full box over the text it stands in for.
  const skipBackground = isFirefox() && (
    read('background-clip') ||
    read('-webkit-background-clip') || ''
  ).includes('text')
  if (hasBg && !skipBackground) {
    for (const prop of BG_LAYOUT_PROPS) {
      const v = read(prop)
      if (!v) continue
      cloneNode.style.setProperty(prop, v)
    }
  }
  // 1) Inline URL-bearing properties
  for (const prop of URL_PROPS) {
    if (skipBackground && prop === 'background-image') continue
    // URL-bearing reads stay LIVE: the snapshot holds 'none' for a remote url() (d12-backgrounds
    // moved 2.7% on all three engines when they read it). So does the shorthand fallback.
    let val = style.getPropertyValue(prop)
    // Fallback: when background-image is none/empty, parse url() from background shorthand (#343)
    if ((prop === 'background-image') && (!val || val === 'none')) {
      const bgShorthand = style.getPropertyValue('background')
      if (bgShorthand && /url\s*\(/.test(bgShorthand)) {
        // Use filter+join to preserve all url() layers, not just the first
        val = splitBackgroundImage(bgShorthand).filter(p => /url\s*\(/.test(p)).join(', ') || val
      }
    }
    if (!val || val === 'none') continue

    // Split multiple layers (comma-separated)
    const splits = splitBackgroundImage(val)

    const inlined = await Promise.all(
      splits.map(entry => inlineSingleBackgroundEntry(entry, options))
    )

    // A failed layer must overwrite its original inline URL too. An HTML or SVG
    // document could otherwise ask for that file again when opened.
    const failed = (prop === 'background-image' || prop === 'list-style-image') &&
      inlined.some((p, i) => p === 'none' && splits[i] !== 'none')
    if (failed) {
      sessionWarn(session, 'image-fallback', `Could not embed a ${prop} layer. Check CORS or useProxy.`)
    }
    if (failed || inlined.some(p => p && p !== 'none' && !/^url\(undefined/.test(p))) {
      cloneNode.style.setProperty(prop, share(inlined))
    }
  }
  // 2) Copy mask layout longhands (position / size / repeat, etc.)
  for (const prop of MASK_LAYOUT_PROPS) {
    const val = read(prop)
    // Skip empty/initial defaults to avoid bloating
    if (!val || val === 'initial') continue
    cloneNode.style.setProperty(prop, val)
  }
  // 3) Copy border-image auxiliaries only if border-image is active
  if (hasBorderImage) {
    for (const prop of BORDER_AUX_PROPS) {
      const val = read(prop)
      if (!val || val === 'initial') continue
      cloneNode.style.setProperty(prop, val)
    }
  }
  // 4) background-attachment: fixed positions/sizes against the browser viewport, but the
  // rasterized SVG's viewport is the element box, so the live crop is lost. Freeze the slice
  // the user was seeing (runs only for the rare flagged nodes).
  if (hasBg && /fixed/.test(read('background-attachment') || '')) {
    try { await freezeFixedBackground(srcNode, cloneNode, style) } catch { /* keep uncompensated */ }
  }
}

/** Resolves one background-size spec against the viewport (fixed layers size there). */
function resolveFixedLayerSize(sizeSpec, iw, ih, vw, vh) {
  const spec = (sizeSpec || 'auto').trim()
  if (spec === 'cover' || spec === 'contain') {
    // Gradients have neither intrinsic dimensions nor an aspect ratio: cover/contain
    // both fill the positioning area, and explicit sizes below still apply to them.
    if (!iw || !ih) return { w: vw, h: vh }
    const s = spec === 'cover' ? Math.max(vw / iw, vh / ih) : Math.min(vw / iw, vh / ih)
    return { w: iw * s, h: ih * s }
  }
  const parts = spec.split(/\s+/)
  const comp = (v, base) => {
    if (v === 'auto' || v === undefined) return null
    if (v.endsWith('px')) return parseFloat(v)
    if (v.endsWith('%')) return base * parseFloat(v) / 100
    return undefined // calc()/other: unsupported
  }
  const wRaw = comp(parts[0], vw)
  const hRaw = comp(parts[1], vh)
  if (wRaw === undefined || hRaw === undefined) return null
  let w = wRaw, h = hRaw
  if (w == null && h == null) { w = iw || vw; h = ih || vh }
  else if (w == null) w = iw && ih ? h * (iw / ih) : vw
  else if (h == null) h = iw && ih ? w * (ih / iw) : vh
  if (!w || !h) return null
  return { w, h }
}

/** Rewrites fixed background layers to scroll, freezing viewport-resolved size/position
 *  into element-local pixel values so the capture shows the exact slice the user saw.
 *  A calc() size or position leaves that layer as it was. Runs after asset inlining, so the
 *  intrinsic size comes from the data URL. Pinned by __tests__/module.background.fixed.test.js. */
async function freezeFixedBackground(srcNode, cloneNode, style) {
  const attachments = (style.getPropertyValue('background-attachment') || '').split(',').map(s => s.trim())
  // Engines degrade fixed to scroll inside transformed/filtered ancestors, and
  // iOS-lineage engines ignore fixed entirely. Match the LIVE rendering: plain rewrite.
  let degraded = isIOS()
  if (!degraded) {
    for (let p = srcNode.parentElement; p && !degraded; p = p.parentElement) {
      const cs = getStyle(p)
      if ((cs.transform && cs.transform !== 'none') || (cs.filter && cs.filter !== 'none')) degraded = true
    }
  }
  if (degraded) {
    cloneNode.style.setProperty('background-attachment', attachments.map(() => 'scroll').join(', '))
    return
  }
  const rect = srcNode.getBoundingClientRect()
  const view = srcNode.ownerDocument?.defaultView || window
  const vw = view.innerWidth
  const vh = view.innerHeight
  const layers = splitBackgroundImage(cloneNode.style.backgroundImage || style.getPropertyValue('background-image') || '')
  const sizes = (cloneNode.style.backgroundSize || style.getPropertyValue('background-size') || 'auto').split(',').map(s => s.trim())
  const positions = (cloneNode.style.backgroundPosition || style.getPropertyValue('background-position') || '0% 0%').split(',').map(s => s.trim())
  const origins = style.getPropertyValue('background-origin').split(',').map(s => s.trim())
  const outOrigins = layers.map((_, i) => origins[i % origins.length])
  const outSizes = []
  const outPositions = []
  for (let i = 0; i < layers.length; i++) {
    const att = attachments[i % attachments.length] || 'scroll'
    const size = sizes[i % sizes.length]
    const pos = positions[i % positions.length]
    if (att !== 'fixed') { outSizes.push(size); outPositions.push(pos); continue }
    // Intrinsic dims: gradients have none (they fill the positioning area = viewport).
    let iw = 0, ih = 0
    const url = layers[i] && extractURL(layers[i])
    if (url) {
      try {
        const img = new Image()
        img.src = url
        await img.decode()
        iw = img.naturalWidth; ih = img.naturalHeight
      } catch { outSizes.push(size); outPositions.push(pos); continue }
    }
    const resolved = resolveFixedLayerSize(size, iw, ih, vw, vh)
    if (!resolved) { outSizes.push(size); outPositions.push(pos); continue }
    // Position % resolves against (area - image); px is absolute; calc() bails this layer.
    const posParts = pos.split(/\s+/)
    const comp = (v, area, img) => {
      if (!v) return 0
      if (v.endsWith('px')) return parseFloat(v)
      if (v.endsWith('%')) return (area - img) * parseFloat(v) / 100
      return undefined
    }
    const px = comp(posParts[0] || '0%', vw, resolved.w)
    const py = comp(posParts[1] || posParts[0] || '0%', vh, resolved.h)
    if (px === undefined || py === undefined) { outSizes.push(size); outPositions.push(pos); continue }
    // rect starts at the border edge. Once scrolled, a padding/content origin
    // would add the border/padding a second time. Leave the paint clip alone.
    outOrigins[i] = 'border-box'
    outSizes.push(`${limitPx(resolved.w)}px ${limitPx(resolved.h)}px`)
    outPositions.push(`${limitPx(px - rect.left)}px ${limitPx(py - rect.top)}px`)
  }
  cloneNode.style.setProperty('background-size', outSizes.join(', '))
  cloneNode.style.setProperty('background-origin', outOrigins.join(', '))
  cloneNode.style.setProperty('background-position', outPositions.join(', '))
  cloneNode.style.setProperty('background-attachment', attachments.map(() => 'scroll').join(', '))
}

/** Two decimals, enough for a px value and short in the payload. */
const limitPx = (n) => Math.round(n * 100) / 100

/**
 * Inline background images and masks onto the clone, for the nodes the snapshot flagged with
 * needsBackgroundInline. Pair through nodeMap, not child index: a clone-only <svg> of inlined
 * defs shifted every background one sibling over (#439). Also runs on the differential path
 * (diff.js). Pinned by __tests__/module.background.test.js and
 * __tests__/module.background.masks.test.js.
 * @param {HTMLElement} source The original source element.
 * @param {HTMLElement} clone The cloned element receiving inline styles.
 * @param {WeakMap} styleCache
 * @param {Object} [options={}]
 * @param {Map<Node, Node>} [nodeMap] Session clone-to-source map (the empty default serves tests)
 * @param {boolean} [plain] no author CSS travels with the clone (captureDOM decides)
 * @param {object} [session] - capture warning log
 * @returns {Promise<void>}
 */
export async function inlineBackgroundImages(source, clone, styleCache, options = {}, nodeMap = new Map(), plain = false, session) {
  if (!clone) return

  const jobs = []
  const add = (src, cn) => {
    if (!needsBackgroundInline(src)) return
    // With no author CSS in the clone, a node flagged only for its colour would get just the
    // longhands its class gives it. Read live, so a snapshot behind the page (a `:checked` set
    // through the property, a twin a selector split) still inlines.
    // Pinned by __tests__/module.background.plain.test.js.
    if (plain && snapshotFor(src)) {
      const style = styleCache.get(src) || getStyle(src)
      if (URL_PROPS.every((prop) => (style.getPropertyValue(prop) || 'none') === 'none') &&
          !/url\s*\(/.test(style.getPropertyValue('background') || '')) return
    }
    jobs.push([src, cn])
  }
  if (source) add(source, clone)
  const stack = [clone]
  while (stack.length) {
    const cn = stack.pop()
    if (!cn.children) continue
    for (const child of cn.children) {
      if (child.tagName === 'STYLE') continue
      const src = nodeMap.get(child)
      if (src) add(src, child)
      stack.push(child)
    }
  }

  if (!jobs.length) return
  const share = shareLayers(clone)
  await processAssets(jobs, ([s, c]) => inlineBackgroundForNode(s, c, styleCache, options, share, session))
}

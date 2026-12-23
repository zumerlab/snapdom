/**
 * Core capture: an element to a finished, self-contained clone.
 * The pipeline splits at the clone: this module owns element to clone (freeze, style
 * snapshot, image and font inlining), a render engine owns the pixels (src/engines/svg.js).
 * @module capture
 */

import { prepareClone } from './prepare.js'
import { inlineImages } from '../modules/images.js'
import { inlineBackgroundImages } from '../modules/background.js'
import { emulateBackdropFilters } from '../modules/backdropFilter.js'
import { ligatureIconToImage, pinIconStruts } from '../modules/iconFonts.js'
import { isSafari } from '../utils/index.js'
import { createSlicer } from '../utils/browser.js'
import { embedCustomFonts, collectFontUsage, ensureFontsReady, fontKeyFamily, documentFontFamilies } from '../modules/fonts.js'
import { cache, applyCachePolicy } from '../core/cache.js'
import { createCaptureSession } from './session.js'
import { sessionWarn, debugWarn } from '../utils/debug.js'
import { lineClampTree } from '../modules/lineClamp.js'
import { runHook, getGlobalPlugins, normalizePlugin } from './plugins.js'
import { invalidateSnapshotsUnder, animatedProps } from '../modules/styles.js'
import { styleShareSafe } from '../modules/styleShare.js'
import { addShadowAnimations, noteCaptured, scanFor } from './changes.js'
import { stageReaches, DEFAULT_STAGE } from './stages.js'
import { markInternalNode } from '../utils/ownership.js'
import { compressCloneAssets, numberCompressedAssets, snapshotCompressedAssets } from '../modules/compress.js'
import { applyTextFieldSelectionLayers } from '../modules/selection.js'
import { composeAndSerialize } from '../engines/svg.js'
import {
  assembleCaptureCSS,
  stripRootShadows,
  neutralizeRootMarginCollapse,
  neutralizeRootZoom,
  sanitizeCloneForXHTML,
  shrinkAutoSizeBoxes,
  resolveClipRect
} from '../utils/capture.helpers.js'
import { normalizeRootTransforms } from '../utils/transforms.helpers.js'

/**
 * Collect per-node resolveNode hooks once per capture, so deepClone pays a single falsy
 * check per node when no plugin uses them.
 * @param {object} options
 * @returns {Array<(node: Node, ctx: object) => any>|null}
 */
function collectResolveNodeHooks(options) {
  const defs = Array.isArray(options.plugins) ? options.plugins : getGlobalPlugins()
  const hooks = []
  for (const d of defs) {
    const inst = normalizePlugin(d)
    if (inst && typeof inst.resolveNode === 'function') hooks.push(inst.resolveNode.bind(inst))
  }
  return hooks.length ? hooks : null
}

/** The font embed (characters of @font-face CSS) from which a pixels-only capture goes to the
 *  native engine. An svg image decodes its fonts on every raster and the native paint waits
 *  for a frame, so the svg engine is the faster one below some size. Chrome 158, 2026-12-03,
 *  a feed of 8 and of 40 rows: on an Apple M5 svg costs 0.017 ms per KB against 18 ms
 *  native, even at 1 MB (at 530 KB svg took 10.4 ms); in a container 0.06 ms per KB
 *  against 17 to 35 ms, even near 500 KB. Set at the faster machine's crossing, so no machine
 *  measured pays for the switch. */
const NATIVE_FONTS_MIN = 1000000

/**
 * Whether this capture is painted by the native engine without being asked: it can only be
 * read as pixels (`__raster`, set by snapdom.toPng and the other raster shortcuts where
 * drawElementImage exists) and its svg would carry a large font embed. The native paint uses
 * the fonts the page holds, so every case where those are not the embedded ones stays on svg:
 * a document still loading fonts, `localFonts` (the page may not have them), and plugins,
 * which read the embed off `ctx.artifacts`. `engine: 'svg'` opts out. The engine's own bails
 * (tryCanvasEngine) fall back to svg with the embed already built.
 * Pinned by __tests__/engines.nativeForFonts.test.js.
 * @param {object} state - the capture context
 * @param {string} fontsCSS - this capture's embed
 * @param {DOMRect|null} preClipRect - set in clip mode, which the native engine does not paint
 * @returns {boolean}
 */
function nativeForFonts(state, fontsCSS, preClipRect) {
  const options = state.options
  if (!options.__raster || options.engine != null || preClipRect) return false
  if (fontsCSS.length < NATIVE_FONTS_MIN) return false
  if ((options.plugins || []).length || (options.localFonts || []).length) return false
  const doc = state.element.ownerDocument || document
  return doc.fonts?.status !== 'loading'
}

/**
 * Capture an element as an SVG data URL, inlining styles, images, backgrounds and fonts.
 * @param {Element} element - DOM element to capture
 * @param {Object} [options={}] - Capture options
 * @param {boolean|'auto'} [options.embedFonts='auto'] - Font embedding ('auto': only document-declared webfonts actually used)
 * @param {number} [options.scale=1] - Output scale multiplier
 * @param {string[]} [options.exclude] - CSS selectors for elements to exclude
 * @param {boolean} [options.outerTransforms=true] - Keep root translate/rotate; false strips them (keeps scale/skew)
 * @param {boolean|'subtree'} [options.outerShadows=false] - false strips the root's outer
 *   shadows and their bleed (root blur() always renders); 'subtree' also widens for what
 *   descendants paint past the root's box, bounded by any clipping ancestor
 * @param {boolean|object} [options.compress] - Downsample inlined raster images to their visible resolution
 * @param {boolean} [options.reconcile=false] - Measure the clone against the live DOM and pin diverging boxes (roughly doubles capture time)
 * @param {boolean} [options.burst] - memoize eligible static captures; true overrides only the
 *   impure-plugin gate (selection and frame-driven trees stay fresh), false disables it
 * @param {import('./session.js').CaptureSession} [session] - this run's session (burst or snapdom.capture creates it)
 * @returns {Promise<string|null>} SVG data URL, or null when the attached plugins declared
 *   a shallower stage (`needs: 'clone'`) and no render artifact was produced
 */
export async function captureDOM(element, options, session = createCaptureSession(options)) {
  if (!element) throw new Error('[SnapDOM] The element cannot be null or undefined.')
  applyCachePolicy(options.cache)
  // ALIAS for published readers (session.js); nothing in this module reads it back.
  options.__session = session
  // For a plugin that mounts helper nodes of its own in the live document (the vector
  // exporter lays the clone out there): marking them as snapdom's keeps their mount and
  // removal out of the style epoch, exactly as for the helpers this module creates
  // (changes.js isOwnedNode). Unmarked, every such export cost the NEXT capture of anything a
  // full re-snapshot: measured on a 4,512-element table, toCanvas 40ms -> 173ms after one
  // empty <div> was appended and removed. Reader: src/adapters/snapdom.js of zumerlab/snapdom-vector.
  options.__ownNode = markInternalNode
  session.resolveNodeHooks = collectResolveNodeHooks(options)
  // ONE context per capture: hooks get the normalized option bag itself, so a "mutate ctx in
  // beforeSnap" lands in what the pipeline reads. Per-stage fields are added as produced.
  // `options` is a NON-enumerable self-reference: `ctx.options` works without putting a cycle
  // in every `{...ctx}` spread.
  const state = options
  state.element = element
  Object.defineProperty(state, 'options', { value: state, configurable: true })

  let clone, classCSS, classPrefixCSS, shadowCSS, styleCache, nodeMap, reconcileRisk, clipWindow, standIns, universe, marginZeroed
  let fontsCSS = ''
  // Root transform (scale/skew), kept when outerTransforms is on
  let rootTransform2D = null
  // How far this capture runs: the maximum `needs` of the attached plugins (stages.js).
  // 'render' is the default and every capture without plugins. Read only by the two checks below.
  const stage = options.needs || DEFAULT_STAGE

  // BEFORESNAP. `format` is canonical, but the deprecated `type` alias remains writable in
  // this hook. Normalize only an actual hook mutation: treating the default PNG as explicit
  // would change toBlob()'s historical default from SVG to PNG.
  const formatBeforeSnap = state.format
  const typeBeforeSnap = state.type
  await runHook('beforeSnap', state)
  const changedFormat = state.format !== formatBeforeSnap && /^(?:png|jpe?g|webp|svg)$/i.test(state.format)
  const changedType = state.type !== typeBeforeSnap && /^(?:png|jpe?g|webp|svg)$/i.test(state.type)
  if (changedFormat || changedType) {
    const requested = String(changedFormat ? state.format : state.type).toLowerCase()
    state.format = requested === 'jpg' ? 'jpeg' : requested
    state.type = state.format
    state.__explicitFormat = state.format
    if (/^(?:jpeg|webp)$/.test(state.format) &&
        (state.backgroundColor == null || state.backgroundColor === 'transparent')) state.backgroundColor = '#ffffff'
  }

  // BEFORECLONE
  await runHook('beforeClone', state)
  // What this capture is worth to the document scan (scanFor, core/changes.js).
  noteCaptured(element.ownerDocument, element.getElementsByTagName('*').length + 1)

  // A cold stylesheet scan and the share gate can each spend a slice (#622). Run the
  // scan first, before reading live geometry. styleShareSafe reuses it while it is current.
  let slicer = createSlicer(options.fast)
  if (slicer) {
    if (slicer.due()) await slicer.pause()
    scanFor(element.ownerDocument || document)
    if (slicer.due()) await slicer.pause()
  }

  // Read AFTER the hooks: beforeSnap is the documented place to set capture defaults, and
  // these three decide the geometry, so reading them earlier ignored the plugin that set them.
  const outerTransforms = state.outerTransforms !== false   // default: true
  // Kept as given rather than coerced: 'subtree' also widens the capture for what descendants
  // paint outside the root's box, and every truthy value means "the root keeps its shadows".
  const outerShadows = state.outerShadows === 'subtree' ? 'subtree' : !!state.outerShadows
  // Only a cheap pre-clone PERF filter (lineClamp, fonts). The GEOMETRY window is resolved in
  // prepareClone, at the instant culling reads, and comes back as clipWindow.
  const preClipRect = state.clip ? resolveClipRect(state.element, state.clip) : null

  // An animation changes computed styles with no mutation record, so its targets' snapshots
  // are dropped before the clone and again after the last cache read; the second drop asks
  // the shadow roots again, since the clone met new ones.
  // Pinned by `__tests__/core.capture.animationFrames.test.js`.
  let animations = []
  try {
    if (typeof state.element.getAnimations === 'function') animations = state.element.getAnimations({ subtree: true })
  } catch { animations = null }
  const moving = new Set(animations)
  const dropAnimated = () => {
    addShadowAnimations(state.element, moving)
    for (const a of moving) invalidateSnapshotsUnder(a.effect?.target)
  }
  dropAnimated()
  // inlineAllStyles re-resolves the inline declarations these animate from computed values.
  session.animated = animatedProps(moving)

  // Identity share (styleShare.js), decided ONCE per capture. Both gates err toward full reads:
  // an unscannable sheet or a selector that can split identical identities answers unsafe, and
  // one running animation under the root turns it off. `__styleShare` lets tests pin the slow
  // path; the verdict goes to the session, never to the context.
  let share = options.__styleShare
  if (share === undefined) {
    try {
      share = styleShareSafe(state.element) && animations?.length === 0
    } catch {
      share = false
    }
  }
  session.styleShare = share

  if (slicer?.due()) await slicer.pause()
  for (;;) {
    session.slicer = slicer
    const undoClamp = lineClampTree(state.element, preClipRect)
    try {
      // Every later pass uses this capture's own clone-to-source map: there is no shared
      // session global.
      ({ clone, classCSS, classPrefixCSS, shadowCSS, styleCache, nodeMap, reconcileRisk, clipWindow, standIns, universe } = await prepareClone(state.element, state.options, session))

      if (reconcileRisk > 0 && !options.reconcile) {
        sessionWarn(session, 'reconcile-risk', 'text in inline/table-cell elements kept natural width and may re-wrap; pass { reconcile: true } for pixel-exact layout')
        if (options.debug && !cache.warnedReconcile) {
          cache.warnedReconcile = true
          debugWarn(options, 'Some text may wrap differently in the capture. Pass { reconcile: true } to fix it (about 2x slower).')
        }
      }

      if (!outerTransforms && clone) {
        rootTransform2D = normalizeRootTransforms(state.element, clone) // {a,b,c,d} or null
      }
      if (!outerShadows && clone) {
        stripRootShadows(state.element, clone, state.options)
      }
      // #426: zero margins that collapse through the root edge so the clone's
      // content sits flush like the captured border box (no clipping / no offset).
      // For <html> nothing is zeroed: its clone gets `display: flow-root` and the list is [].
      if (clone) {
        // The list of zeroed elements goes to the retained artifacts below (diff.js).
        marginZeroed = neutralizeRootMarginCollapse(state.element, clone, nodeMap, standIns)
        // #483: the raster is sized in the root's pre-zoom coordinate space, so an inline
        // `zoom` carried over by cloneNode() would shrink the content and leave blank bands.
        neutralizeRootZoom(state.element, clone)
      }
    } finally {
      undoClamp()
    }
    // A yielding clone read the page across several tasks. Burst watches the element for
    // every change a frame can show (burst.js, mid-capture edits and events), and when one
    // landed the clone may mix two states: run the stage again, in one task. Without burst
    // there is no watcher, and the yielding clone stands.
    if (!slicer?.yielded || !session.tornSinceStart?.()) break
    slicer = null
    // Renewed in place: burst, the alias and buildResult hold this session object.
    applyCachePolicy(options.cache)
    session.styleMap = new Map()
    session.styleCache = new WeakMap()
    session.nodeMap = new Map()
    session.warnings = []
  }
  session.slicer = null

  // AFTERCLONE
  state.clone = clone
  state.classCSS = classCSS
  state.styleCache = styleCache
  state.nodeMap = nodeMap
  await runHook('afterClone', state)

  // needs: 'clone': the plugins want the frozen tree, not pixels, and everything below only
  // feeds a renderer. Nothing is retained: burst is off below 'render' (src/api/snapdom.js).
  if (!stageReaches(stage, 'render')) {
    dropAnimated()
    return null
  }

  if (slicer?.due()) await slicer.pause()
  sanitizeCloneForXHTML(state.clone)
  // Either omission policy can remove children and collapse their former layout slots.
  if (state.options?.excludeMode === 'remove' ||
      (typeof state.options?.filter === 'function' && state.options.filterMode === 'remove')) {
    try {
      shrinkAutoSizeBoxes(state.element, state.clone, state.styleCache, state.nodeMap)
    } catch (e) {
      sessionWarn(session, 'shrink-failed', 'shrink pass failed', e)
      debugWarn(options, 'Couldn\'t close the gaps left by removed elements.', e)
    }
  }
  try {
    await ligatureIconToImage(state.clone, state.element, state.nodeMap, options.excludeFonts?.domains)
  } catch { /* non-blocking */ }
  try {
    const styleMap = session.styleMap
    pinIconStruts(styleMap.keys(), styleMap, state.nodeMap, state.options.__iconMatchers)
  } catch { /* non-blocking */ }

  // Images, backgrounds and fonts are independent and network-bound, so they run
  // concurrently. Compress needs the inlined data URLs and waits for images and backgrounds.
  // A microtask boundary only, so Promise.all keeps them concurrent.
  const runIdle = (fn) => Promise.resolve().then(fn)
  // Whether author CSS travels with the clone, read after the afterClone hooks. With no
  // shadow sheet, no `<style>` kept or added by a hook and the class CSS as generated,
  // nothing can outrank a node's class (inlineBackgroundImages).
  const plainBg = !shadowCSS && state.classCSS === classCSS && !state.clone?.querySelector('style')

  const assetsPhase = (async () => {
    await Promise.all([
      runIdle(() => inlineImages(state.clone, state.options, session)),
      runIdle(() => inlineBackgroundImages(state.element, state.clone, state.styleCache, state.options, state.nodeMap, plainBg, session)),
    ])
    // The svg rasterizer misrenders backdrop-filter (#457): pre-compose it from the inlined
    // clone. A failure loses the effect, nothing more.
    try {
      emulateBackdropFilters(state.element, state.clone, state.nodeMap)
    } catch (e) {
      sessionWarn(session, 'backdrop-filter-failed', 'backdrop-filter emulation failed', e)
      debugWarn(options, 'Couldn\'t reproduce a backdrop-filter; captured without it.', e)
    }
    // Perceptual image downsampling (on by default via `compress`). No-op when off.
    if (options.compress) {
      const geometry = { session, clip: clipWindow, rootTransform: rootTransform2D }
      await runIdle(() => compressCloneAssets(state.clone, state.options, state.nodeMap, geometry))
    }
    // Field-selection highlights compose last: the background pass above rewrites a field's
    // background longhands, and an inlined url() background has to end up under the highlight.
    if (options.captureSelection) {
      try {
        applyTextFieldSelectionLayers(state.nodeMap)
      } catch (e) {
        sessionWarn(session, 'selection-compose-failed', 'field selection compose failed', e)
      }
    }
  })()

  let fontsPhase = Promise.resolve()
  // 'auto': no FontFace in the element's document means no webfont to embed, so skip even the
  // usage walk.
  const fontsWanted = options.embedFonts === 'auto'
    ? ((state.element.ownerDocument || document).fonts?.size || 0) > 0
    : !!options.embedFonts
  if (fontsWanted) {
    fontsPhase = runIdle(async () => {
      // #441: read fonts from the element's own document (same-origin iframe support)
      const ownerDoc = state.element.ownerDocument || document
      // Clip mode: the walk leaves out every subtree the clone did not take, which paints no
      // text. The clone's own list, so no box is read again (#604: a page of 33,000 elements
      // read 100,241 boxes, now the 36,234 of the cull, and its capture went from 87 to 65 ms
      // in Chromium).
      // Pinned by __tests__/core.clip.fonts.test.js.
      let inClone = null
      if (preClipRect) {
        const cloned = new Set(state.nodeMap.values())
        inClone = (node) => (node.nodeType === 1 && !cloned.has(node) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT)
      }
      // Reuse the usage Safari's pre-step collected, except in clip mode, whose pre-step walk
      // had no clone to follow.
      const { required, usedCodepoints } = (!preClipRect && session.fontUsage) || collectFontUsage(state.element, inClone)
      // 'auto': embed only when a used family is a webfont the document has drawn with, and
      // leave out declared families it never drew (a later family in a stack whose earlier
      // one covered the text). Warm only drawn webfonts, as the pre-step does: a system
      // family's span fetches nothing, and an undrawn family's would load it for nothing.
      let warm = required, embed = required
      if (options.embedFonts === 'auto') {
        const { declared, drawn } = documentFontFamilies(ownerDoc)
        const family = (k) => fontKeyFamily(k).toLowerCase()
        warm = new Set(Array.from(required).filter((k) => drawn.has(family(k))))
        if (!warm.size) return
        embed = new Set(Array.from(required).filter((k) => drawn.has(family(k)) || !declared.has(family(k))))
      }
      if (isSafari()) await ensureFontsReady(warm, usedCodepoints, ownerDoc)
      const report = {}
      fontsCSS = await embedCustomFonts({
        report,
        required: embed,
        usedCodepoints,
        exclude: state.options.excludeFonts,
        localFonts: state.options.localFonts,
        useProxy: state.options.useProxy,
        fontStylesheetDomains: state.options.fontStylesheetDomains,
        iconMatchers: state.options.__iconMatchers,
        doc: ownerDoc,
        debug: state.options.debug
      })
      // A font file failed: this frame is missing it, and burst must not serve it for good.
      session.fontsRetryAt = report.retryAt || 0
    })
  }

  await Promise.all([assetsPhase, fontsPhase])
  // Not earlier: the background pass is the last snapshot reader, and would read live.
  dropAnimated()

  // The opt-in canvas engine returns null on ANY doubt, and the SVG engine runs on the same
  // clone. beforeRender/afterRender hooks force SVG: they cannot get the native bitmap.
  const hasRenderBoundaryHooks = (state.options.plugins || []).some((plugin) => plugin &&
    (typeof plugin.beforeRender === 'function' || typeof plugin.afterRender === 'function'))
  const fontsNative = nativeForFonts(state, fontsCSS, preClipRect)
  if ((state.options.engine === 'html-in-canvas' || fontsNative) && !hasRenderBoundaryHooks) {
    const { tryCanvasEngine } = await import('../engines/htmlInCanvas.js')
    // The page's own fonts paint the native mount; the embed stays for the svg fallback.
    assembleCaptureCSS(state, fontsNative ? '' : fontsCSS, universe)
    const canvas = await tryCanvasEngine(state, state.options, session)
    // Return the bitmap, not a data URL: toDataURL plus decode cost 62 ms on a card against 4 ms
    // for a direct draw, which made the engine slower than svg. buildResult draws the canvas
    // for pixel exports and mints the PNG data URL lazily for url, toRaw and toImg.
    if (canvas) {
      session.nativeForFonts = fontsNative
      return canvas
    }
  }

  if (slicer?.due()) await slicer.pause()
  const renderedClone = state.clone
  numberCompressedAssets(renderedClone, session.compressedAssets)
  const url = await composeAndSerialize(state, {
    clipWindow, outerTransforms, outerShadows, rootTransform2D, fontsCSS, universe, session, signatures: session.styleMap
  })
  session.compressedSnapshot = snapshotCompressedAssets(renderedClone, session.compressedAssets)
  // Hand this capture's artifacts to whoever wants to retain them (burst's differential
  // recapture keeps the clone + maps alive and re-enters composeAndSerialize on dirty
  // subtrees). Internal-only; burst sets it on the session, absent for plain captures.
  if (session.retain) {
    try {
      session.retain({
        clone, nodeMap, styleCache, styleMap: session.styleMap,
        classPrefixCSS, plainBg, fontsCSS, clipWindow, outerTransforms, outerShadows, rootTransform2D,
        marginZeroed,
        compressedAssets: session.compressedAssets,
        compressionDensity: session.compressionDensity,
      })
    } catch { /* retention is best-effort */ }
  }
  return url
}

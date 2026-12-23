/**
 * SVG defs and symbols that live outside the captured subtree, copied into the clone.
 *
 * An icon sprite's <symbol>s, and the gradients, filters, clip paths and masks a page keeps
 * in one hidden <svg>, are referenced by id from anywhere in the document. Serialized on
 * their own, those references dangle and the effect is lost (#70, #178, #262). prepareClone
 * runs this on the clone so every referenced def travels with it.
 *
 * An id belongs to its shadow root in the page and to the whole document in the clone, so the
 * ones that repeat across roots are renamed first (separateShadowIds).
 * @module svgDefs
 */

import { isSVGEl } from '../utils/helpers.js'

/**
 * Renames the SVG ids that more than one tree of the clone uses, with every reference to them:
 * two web components whose icons both hold a gradient `a` painted both with the first one's.
 * The captured element's own tree keeps its names, because the differential path clones parts
 * of it again without this pass.
 * Pinned by __tests__/module.svgDefs.shadowIds.test.js.
 * @param {Element} element - the live capture root
 * @param {Element} clone
 * @param {Map<Node, Node>} nodeMap - clone to source
 * @param {Map<Element, string>} styleMap - clone to style key, whose url(#id) follow the rename
 */
export function separateShadowIds(element, clone, nodeMap, styleMap) {
  const home = element.getRootNode()
  /** @type {Map<string, Map<Node, Element[]>>} */
  const users = new Map()
  for (const el of clone.querySelectorAll('svg[id],svg [id]')) {
    const scope = nodeMap.get(el)?.getRootNode()
    if (!scope) continue
    let scopes = users.get(el.id)
    if (!scopes) users.set(el.id, scopes = new Map())
    if (scopes.has(scope)) scopes.get(scope).push(el)
    else scopes.set(scope, [el])
  }
  /** @type {Map<Node, Map<string, string>>} */
  const renames = new Map()
  let seq = 0
  for (const [id, scopes] of users) {
    if (scopes.size < 2) continue
    for (const [scope, els] of scopes) {
      if (scope === home) continue
      const name = `${id}-sd${++seq}`
      for (const el of els) el.id = name
      if (!renames.has(scope)) renames.set(scope, new Map())
      renames.get(scope).set(id, name)
    }
  }
  if (!renames.size) return
  for (const [el, src] of nodeMap) {
    const names = src.nodeType === 1 && renames.get(src.getRootNode())
    if (!names) continue
    const follow = (value) => value.replace(/(url\(\s*["']?#)([^)"']+)/g, (ref, open, id) => names.has(id) ? open + names.get(id) : ref)
    for (const attr of el.attributes) {
      const name = attr.localName === 'href' && attr.value[0] === '#' && names.get(attr.value.slice(1))
      if (name) attr.value = `#${name}`
      else if (attr.value.includes('url(')) attr.value = follow(attr.value)
    }
    const key = styleMap.get(el)
    if (key?.includes('url(')) styleMap.set(el, follow(key))
  }
}

/**
 * Copy every external def or symbol the clone references into a hidden <svg> at its top:
 * `<use href>` in any namespace or prefix, and `url(#id)` in attributes and inline styles, the
 * root <svg> included. Copied defs are walked for their own references. No layout reads.
 * Pinned by __tests__/module.svg.test.js and, in pixels,
 * __tests__/module.svgDefs.htmlRefs.test.js.
 * @param {Element} element - the clone: an <svg>, or a container holding one or more
 * @param {Document|ParentNode} [lookupRoot] - where external defs are found (ownerDocument)
 * @param {Element} [htmlSource] - the LIVE capture root, for references made through CSS
 */
export function inlineExternalDefsAndSymbols(element, lookupRoot, htmlSource) {
  if (!element || (element?.nodeType !== 1)) return

  const doc = element.ownerDocument || document
  const searchRoot = lookupRoot || doc

  /** Every <svg> under element, or element itself when it is one. */
  const svgRoots =
    isSVGEl(element) && element.localName === 'svg'
      ? [element]
      : Array.from(element.querySelectorAll('svg'))

  // Quotes are optional in CSS and getComputedStyle ADDS them: a class-based
  // `filter: url(#f)` reads back as `url("#f")`, which the unquoted-only pattern missed.
  const URL_ID_RE = /url\(\s*["']?\s*#([^)"']+)/g
  const URL_ATTRS = [
    'fill', 'stroke', 'filter', 'clip-path', 'mask',
    'marker', 'marker-start', 'marker-mid', 'marker-end'
  ]

  const cssEscape = (s) =>
    (window.CSS && CSS.escape) ? CSS.escape(s) : s.replace(/[^a-zA-Z0-9_-]/g, '\\$&')

  const XLINK_NS = 'http://www.w3.org/1999/xlink'

  /**
   * The element's href, whichever way it was written: `href`, `xlink:href`, the xlink
   * namespace, or any other `prefix:href` some serializers emit (ns1:href).
   * @param {Element} el
   * @returns {string|null}
   */
  const getHrefAttr = (el) => {
    if (!el || !el.getAttribute) return null

    let href =
      el.getAttribute('href') ||
      el.getAttribute('xlink:href') ||
      (typeof el.getAttributeNS === 'function'
        ? el.getAttributeNS(XLINK_NS, 'href')
        : null)

    if (href) return href

    // Fallback: scan any prefix:href attributes (e.g. ns1:href)
    const attrs = el.attributes
    if (!attrs) return null
    for (let i = 0; i < attrs.length; i++) {
      const a = attrs[i]
      if (!a || !a.name) continue
      if (a.name === 'href') return a.value
      const idx = a.name.indexOf(':')
      if (idx !== -1 && a.name.slice(idx + 1) === 'href') {
        return a.value
      }
    }
    return null
  }

  /** Ids already present anywhere under element, not per <svg>. Grows as defs are copied in. */
  const globalExistingIds = new Set(
    Array.from(element.querySelectorAll('[id]')).map(n => n.id)
  )

  /** Referenced ids, from any of the svgRoots, that are not local yet. */
  const neededIds = new Set()

  /** Whether any reference was seen at all, matched or not. Decides if the container is made. */
  let sawAnyReference = false

  /**
   * Record the ids inside every url(#id) of an attribute or inline style value, and queue
   * them for resolution when a queue is given.
   * @param {string|null} val
   * @param {Set<string>|null} queueForResolve
   */
  const addUrlIdsFromValue = (val, queueForResolve = null) => {
    if (!val) return
    URL_ID_RE.lastIndex = 0
    let m
    while ((m = URL_ID_RE.exec(val))) {
      sawAnyReference = true
      const id = (m[1] || '').trim()
      if (!id) continue

      if (!globalExistingIds.has(id)) {
        neededIds.add(id)
        if (queueForResolve && !queueForResolve.has(id)) {
          queueForResolve.add(id)
        }
      }
    }
  }

  const collectReferencesInSvg = (rootSvg) => {
    // <use href="#..."> in any namespace or prefix
    const uses = rootSvg.querySelectorAll('use')
    for (const u of uses) {
      const href = getHrefAttr(u)
      if (!href || !href.startsWith('#')) continue
      sawAnyReference = true
      const id = href.slice(1).trim()
      if (id && !globalExistingIds.has(id)) neededIds.add(id)
    }

    // url(#...) in presentation attributes and inline styles
    const query =
      '*[style*="url("],' +
      '*[fill^="url("], *[stroke^="url("],*[filter^="url("],' +
      '*[clip-path^="url("],*[mask^="url("],*[marker^="url("],' +
      '*[marker-start^="url("],*[marker-mid^="url("],*[marker-end^="url("]'

    // querySelectorAll never matches rootSvg itself: url(#id) refs carried on the
    // <svg> element's own attributes (fill/filter/mask/clip-path/style) count too.
    addUrlIdsFromValue(rootSvg.getAttribute('style') || '')
    for (const a of URL_ATTRS) addUrlIdsFromValue(rootSvg.getAttribute(a))

    const candidates = rootSvg.querySelectorAll(query)
    for (const el of candidates) {
      addUrlIdsFromValue(el.getAttribute('style') || '')
      for (const a of URL_ATTRS) addUrlIdsFromValue(el.getAttribute(a))
    }
  }

  /**
   * HTML elements reach defs through CSS: a class-based `filter: url(#f)` exists only in the
   * live source's computed style. Gated on the document holding a def CSS can reference. Keep
   * `symbol` out of that list: sprites are reached through <use href>, and every sprite page
   * would pay the walk for nothing.
   */
  const collectHtmlReferences = (root) => {
    if (!root || root.nodeType !== 1 || !root.querySelectorAll) return
    const referenceable = 'filter[id],clipPath[id],mask[id],linearGradient[id],radialGradient[id],pattern[id]'
    let hasDefs = false
    try { hasDefs = !!(searchRoot.querySelector && searchRoot.querySelector(referenceable)) } catch { return }
    if (!hasDefs) return
    const CSS_URL_PROPS = ['filter', 'clipPath', 'mask', 'maskImage', 'webkitMaskImage']
    const scan = (el) => {
      if (isSVGEl(el)) return // the SVG walk above already covers these
      let cs
      try { cs = getComputedStyle(el) } catch { return }
      for (const prop of CSS_URL_PROPS) {
        const v = cs[prop]
        if (v && v.includes('url(')) addUrlIdsFromValue(v)
      }
    }
    scan(root)
    for (const el of root.querySelectorAll('*')) scan(el)
  }

  // 1) Collect references from ALL svgRoots, deduped globally
  for (const svg of svgRoots) collectReferencesInSvg(svg)
  collectHtmlReferences(htmlSource)

  // 2) No references: leave the clone untouched, no container
  //    (module.svg.test.js, "does nothing if there are no <use> references")
  if (!sawAnyReference) return

  // 3) Create (or reuse) a SINGLE hidden container inside 'element'
  let defsHost = element.querySelector('svg.inline-defs-container')
  if (!defsHost) {
    defsHost = doc.createElementNS('http://www.w3.org/2000/svg', 'svg')
    defsHost.classList.add('inline-defs-container')
    defsHost.setAttribute('aria-hidden', 'true')
    defsHost.setAttribute('style', 'position:absolute;width:0;height:0;overflow:hidden')
    element.insertBefore(defsHost, element.firstChild || null)
  }
  let localDefs = defsHost.querySelector('defs') || null

  // 4) Resolve external ones; never take sources that already live inside 'element'
  const findGlobalById = (id) => {
    if (!id) return null
    if (globalExistingIds.has(id)) return null // already local under the root
    const esc = cssEscape(id)

    const tryFind = (sel) => {
      const el = searchRoot.querySelector(sel)
      // a source already inside the root container is not "external"
      return el && !element.contains(el) ? el : null
    }

    return (
      tryFind(`svg defs > *#${esc}`) ||
      tryFind(`svg > symbol#${esc}`) ||
      tryFind(`*#${esc}`)
    )
  }

  // 5) References seen but all local already: the empty container stays
  //    (module.svg.test.js, "creates the hidden container even if no matches are found")
  if (!neededIds.size) return

  const queued = new Set(neededIds)
  const inlined = new Set()

  while (queued.size) {
    const id = queued.values().next().value
    queued.delete(id)

    if (!id || globalExistingIds.has(id) || inlined.has(id)) continue

    const source = findGlobalById(id)
    if (!source) { // not in the document, or already local under the root
      inlined.add(id)
      continue
    }

    // Create <defs> on demand, only when something is actually going to be inserted
    if (!localDefs) {
      localDefs = doc.createElementNS('http://www.w3.org/2000/svg', 'defs')
      defsHost.appendChild(localDefs)
    }

    const clone = source.cloneNode(true)
    if (!clone.id) clone.setAttribute('id', id)
    localDefs.appendChild(clone)
    inlined.add(id)
    globalExistingIds.add(id)

    // Follow the clone's internal dependencies (recursive, globally deduped)
    const walk = [clone, ...clone.querySelectorAll('*')]
    for (const node of walk) {
      const href = getHrefAttr(node)
      if (href && href.startsWith('#')) {
        const ref = href.slice(1).trim()
        if (ref && !globalExistingIds.has(ref) && !inlined.has(ref)) {
          queued.add(ref)
        }
      }

      const style = node.getAttribute?.('style') || ''
      if (style) addUrlIdsFromValue(style, queued)

      for (const a of URL_ATTRS) {
        const v = node.getAttribute?.(a)
        if (v) addUrlIdsFromValue(v, queued)
      }
    }
  }
}

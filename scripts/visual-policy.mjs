// Animated demos without a reproducible resting frame cannot be regression baselines.
// Shared by the browser suite and the release preflight so coverage cannot drift.
export const skippedVisualDemos = new Set([
  'demo',
  'd-plugin-webgl-seamless-dom',
  'd-plugin-webgl-time-tunnel',
])

export function assertVisualBaselineMode(required, update) {
  if (required && update) throw new Error('Release validation cannot update visual baselines')
}

// Demos that append their own capture or finish typesetting after load.
// Both visual comparisons must see the same content, even on a slow link.
export const demoReady = {
  'd10-multi-background-text': 'body > img',
  'd50-invite-button-canvas': '#out canvas',
  'd60-saltosdelinea': 'body > img',
  'd61-saltosdelinea': '#out canvas',
  'd454-katex-hide-tail': '#target .katex',
  'd474-katex-formulas': '#result tbody .katex',
  'd506-embedded-fonts': '#capture:enabled',
}

// Keep this self-contained: Playwright serializes it into the demo page.
// Vitest passes the demo iframe's window instead.
export async function settleDemo({ budget, ready }, win = window) {
  /** Stylesheets the page has asked for and not received yet. A `<style>` block's
   *  `@import` is a CSSImportRule whose `.styleSheet` stays null until the import lands,
   *  and a `<link>`'s `.sheet` is null until the same. */
  function styleSheetsPending(doc) {
    for (const link of doc.querySelectorAll('link[rel~="stylesheet"]')) {
      if (!link.sheet && !link.disabled) return true
    }
    // Firefox withholds style.sheet and WebKit withholds the entry in
    // document.styleSheets while an inline @import is in flight.
    for (const style of doc.querySelectorAll('style')) {
      if (/@import/i.test(style.textContent) && (!style.sheet || ![...doc.styleSheets].includes(style.sheet))) return true
    }
    for (const sheet of doc.styleSheets) {
      let rules
      try { rules = sheet.cssRules } catch { continue } // cross-origin: nothing to wait for
      for (const rule of rules) {
        if (rule.type === 3 /* CSSRule.IMPORT_RULE */ && !rule.styleSheet) return true
      }
    }
    return false
  }

  /** Faces that are actually in flight. NOT `unloaded`: that is the permanent status of a
   *  face the page declared and never used, and Google Fonts' css2 returns one @font-face
   *  per unicode-range, so a page using latin alone leaves cyrillic and greek `unloaded`
   *  forever. Treating those as pending burns the whole settle budget on every font demo and
   *  still waits for the wrong thing. What comes after the stylesheet lands is `fonts.ready`,
   *  which is about the faces the page USES. */
  function fontFacesPending(doc) {
    for (const face of doc.fonts) {
      if (face.status === 'loading') return true
    }
    return false
  }

  const doc = win.document
  // Crop, compression and reconciliation demos publish their own completion signal.
  if (win.__ready) await win.__ready
  if (ready) {
    const end = Date.now() + 8000
    while (!doc.querySelector(ready)) {
      if (Date.now() >= end) throw new Error(`Demo did not produce ${ready}`)
      await new Promise(r => win.requestAnimationFrame(r))
    }
    // Layout starts font loads for newly inserted KaTeX rows.
    void doc.documentElement.offsetHeight
  }
  const deadline = Date.now() + budget
  const left = () => Math.max(0, deadline - Date.now())
  const sleep = (ms) => new Promise((r) => win.setTimeout(r, ms))

  // Typesetting depends on the webfont, so fonts first, but BOUNDED. Every wait below is
  // capped by the same deadline: an unbounded await would hand one stalled request the
  // entire test timeout (d474 sat at 30s on firefox exactly here).
  //
  // `document.fonts.ready` alone is NOT the signal. These demos pull their font through a
  // CSS `@import`, so while that stylesheet is in flight the document has declared no faces
  // at all and `ready` resolves immediately, on a page whose text is still in the fallback.
  // The geometry loop below then reads three stable frames of the WRONG font and the capture
  // diffs against a baseline recorded when the import had landed (d21, d25 and d3 failed
  // exactly this way on firefox, on a slow link, as a dimension mismatch rather than a
  // timeout). So: wait for the stylesheets the page asked for, then for the faces they
  // declare, then re-check, because a landing stylesheet declares new faces.
  while (Date.now() < deadline && (styleSheetsPending(doc) || fontFacesPending(doc))) {
    await sleep(Math.min(50, left()))
  }
  try { await Promise.race([doc.fonts.ready, sleep(left())]) } catch { /* best-effort */ }

  let last = '', stable = 0
  while (Date.now() < deadline && stable < 3) {
    await new Promise((r) => win.requestAnimationFrame(r))
    const el = doc.documentElement
    const sig = el.scrollWidth + 'x' + el.scrollHeight + 'x' + doc.images.length
    if (sig === last) stable++
    else { stable = 0; last = sig }
  }

  // An infinite CSS animation never reaches a resting frame, so the captured phase is just
  // whatever the clock read: d5's .transition-box rotates and scales on a 3s infinite loop
  // and diffed 4% between two runs of the same build. Pin every animation to its first frame
  // so the phase is a property of the suite instead of the scheduler.
  try { for (const a of doc.getAnimations()) { a.currentTime = 0; a.pause() } } catch { /* best-effort */ }

  // Decode last: this has to cover images the page appended while we were waiting above.
  try {
    await Promise.race([Promise.allSettled([...doc.images].map((im) => im.decode?.())), sleep(left())])
  } catch { /* best-effort */ }
}

/** Re-export barrel for src/utils. @module utils */
export { inlineSingleBackgroundEntry } from './image.js'
export { getDefaultStyleForTag, getStyleKey, softensWidth, softenNeedsAutoWidth, collectUsedTagNames, generateDedupedBaseCSS, generateCSSClasses, getStyle, parseContent, snapshotComputedStyle, fullReadableProps, splitBackgroundImage, NO_CAPTURE_TAGS, NO_DEFAULTS_TAGS, shouldIgnoreProp, uaChromeOf, uaBorderFollowsColor, nudgeTrackList, isTrackListProp } from './css.js'
export { isIOS, isSafari } from './browser.js'
export { safeEncodeURI, stripTranslate, extractURL, resolveURL, resolveImageSetURL, isPasswordInput, maskValue, maskText, isTag, isHTMLEl, isSVGEl, isShadowRoot, shadowHost, isDocument } from './helpers.js'
export { debugWarn } from './debug.js'

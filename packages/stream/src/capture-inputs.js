/**
 * Read the capture options a `toStream()` export carries over to its stream from the export
 * context, the way the recording plugins read theirs. Adapted from
 * `captureInputs` in packages/plugins/capture-frames.js: the two packages release on their
 * own and share no module. Pinned by __tests__/plugin.stream.test.js.
 * @module stream/capture-inputs
 */

/**
 * Rebuild the options a live recapture needs from an export context: capture inputs, not
 * released stage artifacts or export-session internals. createContext splits exclusion
 * predicates out of `exclude`; they are put back.
 * @param {object} ctx - Export context
 * @param {object} opts - Normalized per-export options
 * @param {object} defaults - stream factory options
 * @returns {object} options for snapdom(ctx.element, ...)
 */
export function captureInputs(ctx, opts, defaults) {
  const requested = ctx.export?.requestedOptions || opts
  const capture = { ...defaults, ...requested }
  for (const key of ['debug', 'scale', 'width', 'height', 'dpr', 'backgroundColor', 'quality', 'format',
    'exclude', 'excludeMode', 'filter', 'filterMode', 'placeholders', 'captureSelection', 'canvas', 'embedFonts',
    'iconFonts', 'localFonts', 'excludeFonts', 'fontStylesheetDomains', 'fallbackURL', 'cache',
    'useProxy', 'outerTransforms', 'outerShadows', 'reconcile', 'burst', 'engine', 'invalidate',
    'clip', 'compress', 'excludeStyleProps', 'resolvePicturePlaceholders', 'plugins', 'fps', 'onFrame', 'onError', 'patches', 'animations']) {
    // beforeExport can change either an inherited value or an explicit override.
    if (opts[key] !== ctx[key] || Object.hasOwn(requested, key)) capture[key] = opts[key]
    else if (capture[key] === undefined && ctx[key] !== undefined) capture[key] = ctx[key]
  }
  if (capture.exclude === ctx.exclude && ctx.excludePredicates?.length) {
    capture.exclude = [...(ctx.exclude || []), ...ctx.excludePredicates]
  }
  return capture
}

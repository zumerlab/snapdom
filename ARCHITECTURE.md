# SnapDOM architecture notes

SnapDOM captures the rendered state of web apps. Core produces reusable image and canvas
exports; official plugins add HTML, structured context, element maps, PDF and live
recordings. These notes explain the v3 pipeline and the constraints behind it.

## Why the pipeline looks like this

The default renderer places cloned HTML inside an SVG `<foreignObject>`, then draws the
SVG data URL onto a canvas for raster exports. This runs in the browser without screen
capture permission or a rendering service.

An SVG loaded as an image has no active scripts or external resource loading, and it has
its own viewport. SnapDOM therefore captures computed styles, resolves media/container
conditions and adopted stylesheets, and embeds assets before rendering. Reusing style
snapshots, deduplicating declarations and rebuilding changed subtrees reduce that work.

## Stages: how far a capture runs (`needs`)

The pipeline is `element, clone, render, exports`, in that order. A plugin declares `needs: 'clone'`
or `needs: 'render'`; `result.needs` reports which stage ran. The default is `'render'`.
Core uses the deepest stage requested by attached plugins, so all must request `'clone'`
to skip rendering. See [the plugin contract](./PLUGIN_SPEC.md#how-far-the-pipeline-runs-needs)
and `src/core/stages.js`.

Rendering and ordinary exports use the captured state. They do not reread the live tree
when an older result is exported later. GIF and video plugins deliberately start a new
sequence of live captures when recording begins.

A capture that stops at `'clone'` still pays the cloning cost. It has no render artifact
to memoize, and image exports throw instead of silently recapturing a later state.
Structured-output plugins retain their own snapshots for later exports. The former
`'dom'` stage is unsupported.

Only per-capture plugins may lower the stage. Global registration rejects `'clone'` to
avoid removing images from unrelated captures. Plugins use `assertNeeds` to reject stages
they cannot support.

SnapDOM has two rendering engines: SVG (the default) and `html-in-canvas`. Both consume the
finished clone and CSS assembled by core. The second engine mounts and paints that clone
through the browser's native canvas API. Its successful artifact is a raster canvas, with
no serialized SVG. Unsupported geometry, unavailable/unsafe native paint, or render-boundary
plugin hooks fall back to SVG on the same frozen clone.

`html-in-canvas` ships in the default build and is opt-in per capture with
`engine: 'html-in-canvas'`. It runs where the browser exposes `drawElementImage`: Chrome 157
and newer without a flag; Firefox and Safari have no implementation and land in SVG. It is not
the default because the native paint waits for a rendering update and is slower than SVG on
every measured scene (BENCHMARKS.md). To compare both engines against the local development
version, run `npm run site` in a Chrome 157 or newer.

## PNG and JPEG files beyond canvas limits

`toBlob()` and `download()` with `format: 'png'` or `'jpeg'` automatically use
`src/exporters/toLargeImage.js` when the SVG's intrinsic dimensions or requested output
exceed the decode/canvas guards. The ordinary path still uses the native canvas encoder.
There is no new public option or size-dependent return type; downloads still force DPR 1.

The exporter windows the frozen SVG viewport without changing its layout or percentage
geometry, rasterizes bounded tiles, and passes complete RGBA row bands to
`src/modules/png.js` or `src/modules/jpeg.js`. The PNG encoder applies PNG row filters and feeds a single zlib stream
through `CompressionStream`, writing RGBA8/sRGB PNG chunks with CRCs. Its reader drains
concurrently with writes to avoid backpressure deadlock. Export sizing applies once,
including fractional draw dimensions, bleed, width/height overrides and DPR.

The JPEG encoder is baseline with the Annex K quantization and Huffman tables and IJG
quality scaling, buffering one MCU stripe (8 or 16 rows). It follows Firefox's native rule
for chroma: 4:4:4 from quality 0.9 up, 4:2:0 below; at 4:2:0 the default quality decoded
8x further from its source than Firefox's native file on coloured detail. Its side limit is
65,535px; past that, and for WebP, the existing clamp stays. Measured on a 20000x20000
gradient in Chromium: about 7 s, the same as PNG, because rasterizing the windows dominates.

The full-width row band targets 16 MiB, with horizontal tiles for wide captures. Canvases
are released after readback and their decode iframe is retired after any concurrent draws
finish. This bounds working pixel buffers, not total memory: the frozen SVG and encoded
file remain resident, and browser allocation/reclamation is implementation-dependent.
WebKit shadow windows render at natural scale before canvas resampling, preserving the
existing shadow workaround.

PNG encoding is lossless relative to the supplied RGBA pixels. Separate SVG raster windows
can differ slightly from a single native draw in gradient quantization; the cross-engine
tests check exact geometry, opaque seam markers and alpha, plus bounded RGB differences.
`toPng()` still returns a canvas-sized image: loading and decoding a larger PNG is a separate
browser limit, and so is `toJpg()`. `toCanvas()`, WebP, native-canvas captures and browsers
without `CompressionStream` (PNG only) retain their existing paths and clamp diagnostics.

## The invalidation matrix (burst/diff correctness)

Reusing a capture depends on tracking changes to the rendered frame. The mechanisms and
exceptions below are implemented in `src/core/burst.js`, `src/core/changes.js` (every observer
and stamp) and the related modules. The list at the top of `burst.js` is the source of truth:

| Change class | Mechanism | Where |
|---|---|---|
| DOM mutations (light DOM + open shadow roots) | scoped `MutationObserver`s + synchronous `takeRecords()` flush pre-serve | burst.js `createState` / `trackShadowRoots` |
| Opaque/frame-driven content | iframe, canvas, video/audio, SMIL and known animated-image trees bypass memoization, even with internal `burst: true` | snapdom.js `main`, burst.js `isAutoBurstSafe` |
| `<img>` loads mid-capture | `load`/`error` listeners on pending images (dirty even in-flight) | burst.js `trackPendingImages` |
| Font loads | shared style-environment epoch (`document.fonts` loadingdone/ready) | changes.js `getStyleEnvEpoch` |
| Scroll (no mutation records) | capture-phase listeners across light/open-shadow trees plus synchronous offsets of known scrollers | burst.js `collectScrollNodes` / `renderStateOf` |
| Programmatic form state | input/change events plus synchronous signatures of tracked controls (`value`, selected option, checked/indeterminate) | burst.js `renderStateOf` |
| Hover/focus/active/top-layer/hash state | scoped hover sampling (focus, active and checked too inside open shadow roots), interaction listeners, root style stamps and synchronous state signature | changes.js + burst.js `renderStateOf` |
| Viewport and media preference changes | shared resize epoch plus synchronous viewport/DPR/orientation and fixed media-query signature | changes.js + burst.js `renderStateOf` |
| Stylesheet DOM changes | document observers bump the style/environment epoch; stylesheet nodes are document-wide regardless of where they are inserted | changes.js `onDomRecords` |
| Adopted stylesheets | sheet identity is sampled for the document and each tracked open shadow root | burst.js `renderStateOf` |
| Same-tick observable changes | document and scoped observer queues are synchronously drained before a memo decision | changes.js `flushStyleInvalidations` + burst.js |
| CSS transitions/animations and WAAPI | `getAnimations()` across light/open-shadow scopes; running targetable light-DOM effects rebuild per frame through diff, ambiguous effects force full capture | burst.js + styles.js `invalidateSnapshotsUnder` |
| Layout beside a change | a cached style snapshot is served only while the used values it froze still read the same (its box, offsets, margins, grid tracks); the differential reconcile compares the same values | styles.js `usedValuesHold` + diff.js |
| Edits and events while a capture runs | mutation records are judged when the capture ends; scroll, input and focus events mark the frame torn. A torn frame is not memoized | burst.js `hasTornMutation` |
| Selection capture | bypasses memoization because selection/range state is not a DOM mutation | snapdom.js `main` |
| Canvas pixel draws | bypass memoization because pixels are invisible to DOM observers | snapdom.js `main`, burst.js `isAutoBurstSafe` |
| Changes while a `fast: false` capture pauses | the torn-frame judgement runs again when the clone stage ends, and a torn clone is redone in one task; captures without burst watchers (frame-driven trees, function-valued policies, selection, impure plugins) keep what they read | capture.js `captureDOM` + session `tornSinceStart` |
| CSSOM rule edits (`sheet.insertRule`, `rule.style.x = …`) | not automatically observed; use `invalidate: true` to clear style caches as well as the result memo. This also refreshes the set of captured properties when a rule introduces one that was not previously used | snapdom.js `main`, changes.js `invalidateStyleCaches` |
| State written by script where nothing watches | not observed; use `invalidate: true`. A form control outside the captured root that a sibling rule reads (`input:checked + .box`), a control inside a shadow root on a capture outside burst, and an animation on an ancestor moved through `currentTime` | snapdom.js `main` |
| Plugins with render hooks | impure hooks suspend automatic memoization; pure hooks may memoize, while diff bails whenever it would skip a required lifecycle hook | plugins.js `hasImpureRenderPlugins` + diff.js |
| Function-valued capture policies | `filter`, `exclude`, `excludeStyleProps` and `fallbackURL` bypass memoization even when their function identity is unchanged; applicable style/fallback decisions are reevaluated on each new capture | snapdom.js `main` + styles.js |
| Relational exclusions | An `exclude` selector containing a pseudo-class or sibling combinator bypasses reuse because its match may change outside the dirty subtree | burst.js `isAutoBurstSafe` |

Differential-capture tests require byte equality with a full capture of the same DOM
state. `tryDiffCapture` returns `null` when it cannot safely reuse the retained clone,
so core runs a full capture.

## The layout zoom (matching the page's pixel grid)

A browser lays a page out on device pixels: a `1px` border is 0.8px at a devicePixelRatio of
1.25, and line boxes round on that grid. An SVG image is laid out at 1x, so borders and lines
drift apart. On Chromium and Firefox the SVG engine therefore lays the clone out under `zoom`
and scales the result back (`src/engines/svg.js`, `liveLayoutZoom`). The zoom is the product of:

- the device grid, when the page is really laid out on it. Device emulation reports a
  devicePixelRatio and lays out at 1x, so a probe measures the grid instead of trusting the
  number. A browser zoomed out (devicePixelRatio under 1) is a real grid too, on Chromium.
- the element's own effective CSS `zoom`, its ancestors' included.

Firefox skips the device part on an integer grid (2x, 3x): it shapes the system font for the
zoomed size, with tighter tracking, and text came out narrower and wrapped. WebKit does not
round by devicePixelRatio and has no layout zoom; there `freezeBorderBox`
(`src/modules/styleFreeze.js`) holds the outer edges of boxes with fractional borders, which a
table cell holding text cannot do.

Under a fractional zoom a line can still come out a fraction of a pixel wider or narrower than
on the page (Firefox rounds each glyph at the zoomed size, Chromium lands box edges on the zoomed
1/64px grid), and a nearly full line then breaks a word early or pulls one up. So when the zoom
is not a whole number, `freezeLineBreaks` (`src/modules/lineBreaks.js`) reads where the page
broke each line and serializes a copy of the tree with the lines at risk held in `nowrap` spans.
The clone itself stays untouched, because the differential path splices into it.

A whole zoom (1x, and Chromium at 2x or 3x) keeps the page's grid and skips the pass: on 432
boxes sized by their own text no line moved there with or without it. On a fractional grid the
same page went from 25 wrong lines to 0 in Chromium at 1.25x and from 83 to 0 in Firefox, for
0.6 to 1.2 ms of a capture (40 paragraphs, 60 cards, a 250-row table, Chromium at 1.25x).

## Images: what the page has decoded is not read again

SnapDOM embeds supported images as `data:` URLs and downsamples eligible rasters to the resolution
the output needs (`src/modules/compress.js`, on by default). Retained author styles and external
SVG references can still name remote assets when the export opens as a document.
For an `<img>` the page has already decoded
there is a shorter way than reading the file again: `drawDecodedImages` draws the live element
to a canvas at its visible size and writes that to the clone, before the passes that read
sources. On the real-page photo gallery (9 photos, 16 Mpx shown in 0.6) a cold capture went
from 368.6 to 151.9 ms; what is left is the browser decoding the photos for the canvas.

It is taken only when a canvas may read the pixels and there is something to gain: a loaded
`<img>`, larger than it is shown, a JPEG, PNG or WebP by its URL or, behind a `blob:` URL, its response headers, from the same origin, a `blob:` or `data:` URL, or another
origin with a `crossorigin` attribute. An SVG stays vector. A canvas that turns out unreadable
(a redirect to another origin) is caught and the image goes through the passes as before, as do
CSS backgrounds, which have no decoded element to draw, an `<img>` whose `content: url()`
replaces its file, and a copy that comes out no smaller than the file. The file's size is taken
only where the browser gives it for nothing (a `data:` URL's length, a `blob:` URL's headers,
the page's own load of a same-origin file): waiting for the bytes cost more than it saved.

A result can be exported later at a higher scale than it was captured at
(`const r = await snapdom(el); r.toPng({ scale: 2 })`), so compress keeps the original of every
asset it shrinks. The decoded path has no original string to keep: it starts the read during the
capture, unawaited, and an export that needs more density waits for it (`exportSource`,
`src/api/snapdom.js`). A read that fails leaves that image at the resolution it has.

Measured and not adopted: decoding the files off the main thread in parallel
(`createImageBitmap` from the fetched blobs) is 27% faster than the synchronous draw in
Chromium and 3 to 4 times slower in Firefox and WebKit.

<a id="measured-dead-ends--do-not-retry"></a>

## Previous optimization results

Earlier local trials found `computedStyleMap()` roughly twice as slow as property
enumeration, with no useful gain from copying stylesheets or deduplicating inherited
styles. Those measurements describe the tested workloads, not every page or browser.

Other constraints to preserve when changing the pipeline:

- SVG-as-image decoding runs on the main thread; compression downsampling can use a worker.
- `fast: false` pauses with a `MessageChannel` task. `scheduler.yield()` resumes ahead of rendering: on a large shadow-DOM table the page went 83-117 ms between frames with it, against 17-33 ms with a message.
- Siblings clone concurrently and resume from one shared pause in the same task, so each checks the slice again before it clones. Checking only once let 3000 sibling spans at 4x CPU resume as one 132 ms task; checking again kept the longest at 58 ms.
- Shadow-root content prunes its style reads with the sheets of the roots that can style it. `document.getAnimations()` misses animations inside shadow roots in all three engines, so each root's own list is added.
- Large foreignObject SVGs served through blob URLs can taint Chromium canvases and break raster exports.
- System-font metrics can drift in SVG-as-image. Removing reconciliation warnings or relaxing
  inline-block/flex width guards previously reintroduced text wrapping regressions.
- Document-level selectors cannot rule out pseudo content inside shadow roots. CSS counters
  also require processing in document order.
- Internal file moves require updating tests that import source paths directly.
- Changes to icon-font matcher state must account for its per-capture lifetime and concurrent calls.
- `video-export` already chooses supported MP4/WebM codecs through `MediaRecorder` and uses
  `captureStream(0)` with `requestFrame()` where available. This requests frames explicitly;
  it does not provide deterministic timestamps when capturing takes longer than a frame interval.

## Internal escapes policy

`compress: false` and `burst: true|false` are internal test controls, outside the public API.
Benchmarks and differential byte-equality tests use them to isolate compression or force
the full pipeline; otherwise a repeated-capture benchmark can measure a memo lookup.
`burst: true` cannot override freshness boundaries for selection, opaque/frame-driven
content or function-valued capture policies. The supported public option for forcing a
fresh capture is `invalidate: true`; a changed callback closure does not require it.

## Verifying WebKit changes in real Safari

Playwright WebKit does not reproduce every Safari SVG-as-image issue, including the
#219770 family of blank first draws. Validate changes to those workarounds in real Safari.
Enable **Develop, Allow Remote Automation**, start `safaridriver -p <port>`, and use
WebDriver to run repeated captures and inspect the resulting images. Compare pixels as
well as successful completion; a blank image can still be a valid export.

<a id="testing-landmines"></a>

## Testing notes

- The visual suite compares compiled `dist/`. `scripts/ensure-fresh-dist.mjs`
  (Vitest global setup) rebuilds when source is newer, preventing tests of stale bundles.
- `d13-svg-pdf-mathjax` and `d-compress` have shown intermittent CDN-font/decode failures
  in WebKit. Reproduce a failure in isolation and check asset readiness before classifying it.
- Baselines: `VITE_UPDATE_VISUAL=1` (browser-mode env passthrough), per-engine dirs via
  `BROWSER=webkit|firefox|all`.

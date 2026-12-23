# Plugin changes

## 6.1.1

> 23 December 2026

**Fixes**

- **plugins:** close the privacy gaps in redaction and the semantic exports [`79d3cc8`](https://github.com/zumerlab/snapdom/commit/79d3cc86e7269c9987898e970f0ed9e03a7b3f2d)
- **plugins:** see through shadow roots and keep the room of a redacted box [`6e9a296`](https://github.com/zumerlab/snapdom/commit/6e9a296c481cc1f9b8fb2befd4304b86b8224ade)

**Docs**

- correct the option notes and bring the site back in step with its generator [`6d57d81`](https://github.com/zumerlab/snapdom/commit/6d57d8124dd5ea7fb8dd03aedbc0ed7786b067f1)

## 6.1.0

> 19 December 2026

**Features**

- **plugins:** support recording cancellation and encode GIFs incrementally [`42505bc`](https://github.com/zumerlab/snapdom/commit/42505bc59cbadac3fd4329ab800190d2c31625f2)

**Docs**

- link PDF and Vector to their repositories [`402c674`](https://github.com/zumerlab/snapdom/commit/402c674d7dad275ee20e9e38f761a276472fd691)

## Unreleased

- Encode GIFs frame by frame and reuse the readback canvas. GIF and video accept an `AbortSignal`.
- Match transparent ASCII frames to white, accept array ramps and validate standalone conversions.
- Respect excluded descendants of selected options in context and agent maps. Avoid splitting emoji at a context text limit.
- Validate agent image settings, video bitrate and timestamp size. Keep timestamp styles separate from user-supplied color values.

## 6.0.2

> 13 December 2026

**Features**

- **plugins:** jxl works with jpegxl 9 and later [`#613`](https://github.com/zumerlab/snapdom/pull/613)

## 6.0.1

> 2 December 2026

**Fixes**

- **core:** a capture of &lt;html&gt; keeps the margins inside it [`#586`](https://github.com/zumerlab/snapdom/pull/586)

**Chores**

- **plugins:** require SnapDOM 3.9.0 [`9d44fcb`](https://github.com/zumerlab/snapdom/commit/9d44fcb498b1cc0022861de179c046f0f702e408)

## 6.0.0

> 17 November 2026

**Docs**

- the plugin contribution guide lives in .github [`4bdb2d4`](https://github.com/zumerlab/snapdom/commit/4bdb2d4176284a13345bc7a068cf97ad6d8447d0)

**Chores**

- release each package from its workspace instead of sixteen root aliases [`37f6b34`](https://github.com/zumerlab/snapdom/commit/37f6b341e842f6480786b663a3bc1123de393659)

**Other**

- Update the JPEG XL plugin for jpegxl 8.4 (#566) [`9fd9092`](https://github.com/zumerlab/snapdom/commit/9fd909257cb0e1e8e26e7c6ad8395db7054ca04c)

## 5.1.0

> 10 November 2026

**Features**

- **plugins:** jxl, JPEG XL exports with exact text [`#556`](https://github.com/zumerlab/snapdom/pull/556)

**Docs**

- **site:** add the JPEG XL plugin page [`5ceba24`](https://github.com/zumerlab/snapdom/commit/5ceba24c2887996381b402c9927d8b9be3445430)

## 5.0.0

> 9 November 2026

**Breaking changes**

- PDF, Vector and Stream are their own packages: [`@zumer/snapdom-pdf`](https://www.npmjs.com/package/@zumer/snapdom-pdf), [`@zumer/snapdom-vector`](https://www.npmjs.com/package/@zumer/snapdom-vector) and [`@zumer/snapdom-stream`](https://www.npmjs.com/package/@zumer/snapdom-stream). The `/pdf`, `/vector` and `/stream` subpaths are gone; change the import and nothing else, the options and behavior are unchanged.
- `asciiStream` left with the stream. Use the two calls it wrapped: `stream(el, { onFrame: (f) => onText(asciiFromCanvas(f.canvas, options)) })`, with `stream` from `@zumer/snapdom-stream` and `asciiFromCanvas` from `@zumer/snapdom-plugins/ascii-export`. The README's "Migrating from 4.x" table has every import side by side.

The package keeps the eleven toolbox plugins and still requires SnapDOM 3.4.0 or newer within 3.x.

## 4.4.1

> 29 October 2026

**Features**

- **stream:** capture windows one task at a time, report busyMs, drop them on stop() [`edbc556`](https://github.com/zumerlab/snapdom/commit/edbc556ca2f73157f5487d13b8e1c15db8dcdd6e)
- **engine:** ship html-in-canvas in the default build, with a guide [`8294802`](https://github.com/zumerlab/snapdom/commit/8294802cedd1d850573d57b369e2130667d9e490)

**Fixes**

- **stream:** repaint hostless changes as a clip window, ignore unhovered pointer moves [`5e97874`](https://github.com/zumerlab/snapdom/commit/5e9787476555c9ceda54a843d5601a5ccaa811df)
- **stream:** read the :hover rules before the first capture [`1ea0f3b`](https://github.com/zumerlab/snapdom/commit/1ea0f3bae10fb59377bedc6ec86a8cfa0264feba)

**Docs**

- add a plugins version badge to the READMEs [`3bf9489`](https://github.com/zumerlab/snapdom/commit/3bf9489774c89e771cd58dc624e2af35ddbe38ae)

## 4.4.0

> 27 October 2026

**Features**

- **stream:** add animations: false to stop following running animations [`932df5e`](https://github.com/zumerlab/snapdom/commit/932df5e7620ebcd9d5206d16fbd683383d77e0b3)

## 4.3.0

> 25 October 2026

**Fixes**

- **stream:** report only dirty rects inside the canvas [`f9302d4`](https://github.com/zumerlab/snapdom/commit/f9302d4bd8b76f4dcab81c83314778cf9074b2a3)

## 4.2.1

- Fix the stream plugin: a box cut by an ancestor with overflow hidden was painted whole. Patches now stay inside every clipping ancestor.
- Export asciiFromCanvas and asciiStream from the package entry point, as the type declarations already did.
- Declare result.toStream() on the capture result type.
- Set the SnapDOM peer dependency to ^3.4.0 (3.3.8 was never published) and document asciiFromCanvas and asciiStream in the README.

Requires SnapDOM 3.4.0 or newer within 3.x.

## 4.2.0

- Export asciiFromCanvas(source, options) from @zumer/snapdom-plugins/ascii-export: the ASCII conversion on its own, for a canvas, an image, a video frame or a stream frame. toAscii() keeps its output.
- Add asciiStream(element, options): stream() plus asciiFromCanvas() on every frame, with onText(text, frame).

Requires SnapDOM 3.4.0 or newer within 3.x.

## 4.1.0

- Add the stream plugin at @zumer/snapdom-plugins/stream: a live canvas that mirrors an element and repaints only the boxes that changed, for WebGL textures, video overlays and WebRTC tracks.
- Add streamTexture(gl), which uploads only the changed rectangles to a WebGL2 texture, and recordCanvas(canvas) to record a stream.
- Add streamExport(), which gives a capture result a toStream() method next to toMp4() and toGif().
- Add broadcast overlay templates (overlayStage, scoreboard, lowerThird, ticker and liveBadge), themed through CSS variables and built so that a score, a clock tick or a slide repaints as a patch.

Requires SnapDOM 3.4.0 or newer within 3.x.

## 4.0.1

- Add GitHub Sponsors funding metadata.
- Raise the SnapDOM peer dependency to ^3.3.0 and document the minimum supported core version.
- Explicitly include the PDF README in the package and update packaging checks.

Requires SnapDOM 3.3.0 or newer within 3.x.

## 4.0.0

- Replace pdf-image with the full PDF exporter previously distributed as PDF Pro. Import pdf from @zumer/snapdom-plugins/pdf; toPdf returns a Blob, with optional download, selectable text, links and pagination.
- Add the MIT-licensed Vector plugin with internal SVD, editable SVG and Figma clipboard exports.
- Add typed HTML, context, map, ASCII and recording result methods.
- Add escaped title and language metadata to HTML snapshots.
- Add optional colored HTML ASCII previews and contrast control while preserving plain-text defaults.
- Handle Unicode code points in ASCII ramps and reject empty ramps.
- Reject invalid semantic budgets, map widths and tint opacity with explicit errors.

Requires SnapDOM 3.x. This version is published on npm.

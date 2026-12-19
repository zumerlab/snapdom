# @zumer/snapdom-stream

[![NPM version](https://img.shields.io/npm/v/@zumer/snapdom-stream?style=flat-square&label=Stream)](https://www.npmjs.com/package/@zumer/snapdom-stream)
[![Core version](https://img.shields.io/npm/v/@zumer/snapdom?style=flat-square&label=SnapDOM)](https://www.npmjs.com/package/@zumer/snapdom)

A live element as a canvas that repaints only what changed. For WebGL textures, video overlays
and anything else that needs the DOM as pixels, many times a second. MIT licensed. Landing page
and live demos: [snapdom.dev/plugins/stream](https://snapdom.dev/plugins/stream/).

```sh
npm install @zumer/snapdom@latest @zumer/snapdom-stream@latest
```

Needs SnapDOM 3.4.0 or newer within 3.x (see Limits). Up to SnapDOM plugins 4.x the same code
shipped as `@zumer/snapdom-plugins/stream`; only the import changes.

Without a bundler or an import map (an inline import map is blocked by a Content Security
Policy of `script-src 'self'`), the package ships one file, `dist/snapdom-stream.mjs`, that
imports SnapDOM as `./snapdom.mjs`. Copy it next to `dist/snapdom.mjs` from `@zumer/snapdom`
and import both from that folder:

```js
import { snapdom } from '/vendor/snapdom.mjs';
import { stream } from '/vendor/snapdom-stream.mjs';
```

```js
import { stream } from '@zumer/snapdom-stream';

const live = stream(panel, {
  scale: 2,
  onFrame(frame) {
    // frame.canvas is updated in place; frame.rects lists what changed, in canvas pixels.
  },
});
await live.ready;
// ...
live.stop();
```

> The fixes, `refresh()` and `onError` below are in the development build. For Stream 1.1.0 with exclusions, use `patches: false`.

## How it works

The first frame is a full capture. After that, every change (mutations, typing, focus, hover,
running animations) is traced to the nearest box that can be repainted on its own, and only
that subtree is captured and drawn into its rect. A change in a box that cannot (a value on a
translucent card, a row under a badge) repaints a window of the element instead: a `clip`
capture of that box, with everything that paints there. The pointer repaints only what a
`:hover` rule restyles. A frame that cannot be patched exactly is a full frame, and
`frame.reason` says why (`'root resized'`, `'no host for <div.x>'`, ...).
An idle keyframe requests a fresh capture even when the DOM has no observable changes.
It waits at least two seconds or 50 times the last full frame's cost, whichever is longer.
The frame rate cap and browser scheduling can delay it further.

The tests compare patches against full captures on Chromium, Firefox and WebKit,
allowing for differences in text and edge antialiasing.

Measured in October 2026 on a 1000px grid with one card changing per frame, median per frame:

| cards | Chromium full / patch | Firefox | WebKit |
|---|---|---|---|
| 400 | 11.7 / 4.2 ms | 28 / 4 ms | 20 / 4 ms |
| 2000 | 52.9 / 4.9 ms | 119 / 5 ms | 90 / 4 ms |

## Options

Stream accepts [capture options](https://snapdom.dev/) and the following settings.
Pass a dedicated 2D `canvas` to reuse it. Keep that canvas outside the source element.
`width` and `height` take precedence over `scale`. A single dimension preserves the
aspect ratio, and `dpr` multiplies the output dimensions. Sizes and rates must be positive and finite.

| option | default | |
|---|---|---|
| `onFrame(frame)` | | called after each repaint: `{ full, reason, rects, ms, busyMs, canvas }`. `ms` is wall time; `busyMs` is the part the stream held the main thread, the one to budget on |
| `onError(error)` | log to console | called once after a running stream fails and stops. Startup errors reject `ready` |
| `fps` | every animation frame | upper bound on repaints per second |
| `patches` | `true` | `false` repaints full frames only, for comparison |
| `animations` | `true` | `false` stops following running animations and transitions: an animated box keeps the pixels it was last drawn with until a patch over it, a full frame or the keyframe. For a still of the page, where a spinner's angle does not matter but its full frames would |

### Lifecycle

- Await `live.ready` before reading pixels. The first frame includes timing just like subsequent frames.
- `live.stats` tracks `full` and `patch` counts, idle ticks (`skipped`) and the most recent frame's wall time (`lastMs`).
- Call `live.refresh()` after changing a stylesheet through CSSOM or updating a source with no DOM signal. It requests a fresh full frame at the next eligible tick. Calls before that tick coalesce. Look for `frame.reason === 'refresh'`.
- `live.stop()` detaches listeners and suppresses pending frames. Calling it twice is safe. If you stop during startup, a successful `ready` may resolve without a frame. The last painted canvas remains usable.

```js
const live = stream(panel, {
  width: 960, dpr: 1,
  onError: error => console.error('Preview stopped', error),
})
await live.ready
preview.replaceChildren(live.canvas)
rule.style.setProperty('color', 'navy')
live.refresh()
// When the preview closes, call live.stop().
```

### Exclusions

Stream captures the whole root for `exclude`, `filter` or `excludeMode: 'remove'`.
A selector may depend on an ancestor or sibling, and removing a box can reflow the page.
With `data-capture="exclude"` in the default hide mode, changes inside the hidden block
use a full frame. Other boxes can still patch. [Try the scoreboard](https://snapdom.dev/plugins/stream/#stream-demo)
to see a note stay off the output while the score updates.

## WebGL

`streamTexture(gl)` keeps a texture in step with the stream. On WebGL2 it uploads only the
changed rects (4% of the texture per frame in the WebGL demo, against 100%).

```js
import { stream, streamTexture } from '@zumer/snapdom-stream';

const tex = streamTexture(gl);
stream(panel, { onFrame: (frame) => tex.update(frame) });
// draw with tex.texture
```

## Video

Composite `live.canvas` over anything with `drawImage`, and record the result:

```js
import { recordCanvas } from '@zumer/snapdom-stream';

const rec = recordCanvas(output, { fps: 30, duration: 10000 });
const blob = await rec.done; // MP4 or WebM, whichever the browser records
```

Omit `duration` for manual recording. When provided, `duration` (ms), `fps` and `bitrate` must be positive finite numbers.
Call `rec.stop()` to finish early. It returns the same promise as `rec.done`.
The recorder releases its own tracks on completion or failure. Check `blob.type`
before choosing an extension. The live stream has its own lifetime.

## WebRTC

The composited canvas is a video track like a camera's, so an HTML overlay travels inside the
video to every viewer, with no desktop software and no server-side render:

```js
const track = output.captureStream(30).getVideoTracks()[0];
track.contentHint = 'detail'; // graphics are text: keep the resolution
peerConnection.addTrack(track, new MediaStream([track]));
```

`demos/stream-webrtc.html` sends one tab's program to viewer tabs this way.

## Overlay templates

A stage and four broadcast graphics, as plain DOM with a small controller each. Every box that
changes is opaque and the lower third slides with `left`, so a score, a clock tick or a slide
costs a patch, not a full frame.

```js
import { stream, overlayStage, scoreboard, lowerThird, ticker, liveBadge } from '@zumer/snapdom-stream';

const stage = overlayStage({ width: 1920, height: 1080, theme: { accent: '#facc15' } });
const score = scoreboard({ home: 'HOME', away: 'AWAY' });
const lower = lowerThird({ name: 'Alex Morgan', role: 'Commentator' });
stage.append(score.el, liveBadge().el, lower.el, ticker({ items: ['Kick-off at 18:00'] }).el);
document.body.append(stage);

score.clock.start();
score.add('home');
lower.set({ name: 'Jamie Rivera' });
lower.hide();

const live = stream(stage, { onFrame });
```

Theme through CSS variables on the stage: `accent`, `panel`, `panel-2`, `text`, `ink`, `live`,
`font`.

## As an export

`streamExport()` adds `toStream()` to a capture result, next to `toMp4()` and `toGif()`:

```js
import { streamExport } from '@zumer/snapdom-stream';

const result = await snapdom(panel, { plugins: [streamExport()] });
const live = await result.toStream({ onFrame });
```

## Limits

- A change with no box that can be repainted standalone repaints a window of the enclosing box
  that kept its rect. Full frames are needed when the root resized, a
  node was removed, a blur, drop-shadow or `url()` filter above the change spreads it, a
  `backdrop-filter` box overlaps it, a positioned box overlaps a host that cannot be a window,
  or the patches would cover more than half of the canvas.
- Explicit `clip`, outer shadows, a background fill and nonuniform resizing use full frames.
  Proportional sizing can still patch when both axes have the same pixel scale.
- For plugins that paint the whole scene, such as a timestamp overlay, use `patches: false`
  so each frame applies the plugin to the same root.
- Text ink that spills past a box edge onto a pixel shared with a neighbour waits for the
  keyframe.
- Needs SnapDOM 3.4.0 or newer, which has the `__subpixel` layout option. On an older core the
  stream still runs, but patches at fractional positions are not pixel-exact.

## Local verification

From the repository root, `BROWSER=all npm run test:plugins:local` covers Stream and
the toolbox. Run `npm run site` and open `/plugins/stream/#stream-demo` for the scoreboard.
The standalone demos below run from a server rooted at the checkout after `npm run compile`.

Demos: `demos/stream-templates.html`, `demos/stream-overlay.html`, `demos/stream-webrtc.html`, `demos/stream-webgl.html`,
`demos/stream-lab.html`, `demos/stream-glass.html`, `demos/stream-fx.html`, `demos/stream-virtual.html`.

// Visual regression suite for snapdom demos. Shared by the visual.demos.N.test.js
// shards; not a test file itself, so the `*.test.js` include skips it.
//
// It is SPLIT ACROSS SHARDS because vitest parallelises by FILE, not by test: every
// demo in one file meant one worker running them all in series, and that single file
// was the entire wall clock of `npm test`: every other file finished in parallel
// around it. The split is round-robin so the slow demos do not pile into one shard.
// Requires @zumer/snapdiff >= 0.3.0, which clears artifacts once per RUN and
// accumulates the report across files; on 0.2.x shard N wipes shard N-1's artifacts
// and report.html ends up covering one shard.
//
// First run: every demo recorded as a baseline (status "new", test passes).
// Subsequent runs: any pixel mismatch above threshold fails the test.
// Update baselines with `VITE_UPDATE_VISUAL=1 npm run test:visual`
// or by appending `?update` to the vitest browser URL.
//
// Demos that pull KaTeX/MathJax/webfonts/images from a CDN are run one at a time, or
// skipped with the reason attached, when the connection cannot serve them at full tilt.
// That is not this suite's own machinery: the gate is generic (helpers/network-gate.js +
// vitest.network.mjs) and all this file adds is "a demo needs the network when its own HTML
// points off-origin". Force a mode with `NETWORK_GATE=off|serial|skip`.
//
// The static review report is written to __snapshots__/visual/report.html.

import { describe, it, beforeEach, afterEach, afterAll, inject, vi } from 'vitest'
import { commands } from 'vitest/browser'
import { defineDemoSuite } from '@zumer/snapdiff/vitest/suite'
import { networkGuard, networkStatus, pageNeedsNetwork } from './helpers/network-gate.js'
import { demoReady, settleDemo, skippedVisualDemos, assertVisualBaselineMode } from '../scripts/visual-policy.mjs'

// Vite also reads .env files: process.env alone cannot see every way this flag arrives.
const UPDATE_BASELINES = ['1', 'true', 'yes'].includes(String(import.meta.env.VITE_UPDATE_VISUAL || '').toLowerCase())
assertVisualBaselineMode(inject('requireVisual', false), UPDATE_BASELINES)

// import.meta.glob is a Vite primitive, evaluated at module load, returns
// a map of URL → loader. We only use the keys.
const ALL_DEMOS = import.meta.glob('/demos/d*.html')

// These demos fetch KaTeX/MathJax/fonts from a CDN before they lay out, and the whole
// file runs three times under BROWSER=all. The 15s browser-mode default expired on
// whichever demo happened to be waiting on the network when the machine was loaded:
// d1, d6, d24 and d474 each timed out on different runs, none of them reproducibly.
//
// The budget is not fixed, because "too slow" is a property of the link: on a fast one
// 10s means a demo is genuinely stuck, while on the link the gate puts into serial mode
// the same 10s only converts a slow download into a red test. vitest bakes the timeout in
// when tests are registered, which is why this reading comes from the pre-run probe in the
// config rather than from the runtime gate.
//
// hookTimeout covers the beforeEach below, which is where a test queues for the serial
// lane, so it has to outlast that queue rather than the test itself.
//
// EVERY BUDGET BELOW IS A CEILING ON ONE DEMO, AND THEY ADD UP. The first version of this
// let a demo queue 120s for the lane and then run for 30s more, so a single demo could be
// reported at over two and a half minutes, and with the retry, at five. A gate that costs
// that much has stopped being a way of coping with a slow link and become the slow thing.
// The whole chain is now sized to stay under a minute per demo:
//
//   gate probe   <= 9s   (warmup 5s + payload batch 4s, in vitest.network.mjs)
//   lane queue   <= 15s  (LANE_WAIT_MS below; the broker usually refuses instantly)
//   ---------------------------------------
//   worst hook     24s, against a 35s hookTimeout. The margin is deliberate: a hook that
//                  times out reports a FAILED test, which is the one outcome this whole
//                  gate exists to avoid, so it must never be the thing that expires first.
//   test body      30s   at most, and the lane's own run budget caps how many pay it
const NETWORK = inject('network') ?? { mode: 'parallel', serialTimeoutMs: 30000 }
// Engines running at once. Under BROWSER=all the same demo gets a third of the machine and a
// third of the link, and the two failures that survived the pre-run probe were exactly that:
// d-compress, which touches no network at all and just decodes nineteen canvases, and d474,
// which pulls KaTeX. Both hit the 10s budget that had been sized for one engine on an idle
// line.
const ENGINES = inject('engines') ?? 1
// How long a demo may take to stop changing. It is a CAP, not a wait: a demo that settles in
// 200ms still costs 200ms. Three engines sharing the machine need the room; a degraded link
// does NOT get it multiplied on top, because in serial mode the lane has already given this
// demo the link to itself, and 8s of waiting for a payload that is not coming is 8s wasted
// on every network demo in the run.
const SETTLE_BUDGET_MS = NETWORK.mode === 'parallel' ? 2500 * ENGINES : 8000
// How long a demo may queue for the serial lane before it is skipped instead. Has to stay
// clear of hookTimeout below: a hook that times out reports a FAILED test, and a demo the
// connection could not serve is not a failure of snapdom.
const LANE_WAIT_MS = 15000
vi.setConfig({
  // In serial mode the demo already has the link to itself, so the engine count does not
  // multiply on top of serialTimeoutMs the way it does for the parallel budget. Never below
  // serialTimeoutMs: the budget is baked in from the pre-run probe, and the run can turn the
  // gate serial after it. One engine on a 73 KB/s link (2026-11-04) timed d506 out at 10 s
  // twice, its retry included, when it takes 3 to 7.5 s alone; BROWSER=all had 30 s.
  testTimeout: NETWORK.mode === 'parallel' ? Math.max(10000 * ENGINES, NETWORK.serialTimeoutMs) : NETWORK.serialTimeoutMs,
  hookTimeout: 35000,
  // One retry whenever the gate is live, not only when the PRE-RUN probe already found the
  // link degraded. The reading that sizes this file is taken on an idle line, and the run
  // itself is what saturates it: a demo that starts under a "parallel" verdict and finishes
  // after the link has collapsed either times out or captures with the fallback font and
  // diffs as a regression it is not (d21 did exactly that: 16.76% mismatch on a run where its
  // siblings were being skipped; d25 did it again with Google Fonts). The retry re-consults
  // the gate, which by then has measured the run's own congestion and says serial or skip. A
  // real regression fails both times, so this hides nothing.
  retry: 1,
})

// Poll a predicate to a deadline. Used by the demos that append their OWN snapdom output
// into the body this suite captures: settleDemo() only proves the page is quiet, and a demo
// awaiting the network is quiet too, so those demos need to state what "done" looks like.
async function until(win, pred, budget = 8000) {
  const deadline = Date.now() + budget
  while (Date.now() < deadline) {
    try { if (pred()) return true } catch { /* not ready yet */ }
    await new Promise((r) => win.requestAnimationFrame(r))
  }
  return false
}

// ---------------------------------------------------------------------------
// Slow-connection auto-skip.
//
// Roughly a quarter of the demos fetch KaTeX, MathJax, icon fonts, Google Fonts or remote
// images before they lay out. On a link that cannot serve them those demos do not fail
// because snapdom regressed, they fail because the payload never arrived, and the failure
// lands on whichever demo happened to be waiting: a timeout, or a capture taken with the
// fallback font against a baseline recorded with the real one.
//
// The verdict comes from the shared gate in node, which decides between running them as
// usual, running them one at a time, and skipping them. The only demo-specific part is the
// rule below for what "needs the network" means here: the demo's own HTML points off-origin.
// ---------------------------------------------------------------------------

/** Demo base name -> its URL, filled per shard so the gate can read the demo's own HTML. */
const urlByName = new Map()

// Per-demo overrides for demos that don't use #target or need a delay.
const overrides = {
  // The snapVisual demo toggles a `body.mutated` class with new bg gradients
  // and pseudo content: large legitimate visual diff, not a snapdom bug.
  // Continuous WebGL blend/wipe transition re-triggered on every DOM-to-texture
  // update (~70-110ms cross-fade), never at rest, so no fixed wait lands on a
  // stable frame. Diff is always a moving wipe boundary, not a snapdom bug.
  ...Object.fromEntries([...skippedVisualDemos].map(name => [name, { skip: true }])),
  // Require imported fonts before capturing or recording this baseline.
  'd25-font-import-multi-weight-2': {
    setup: async (_win, doc) => {
      const faces = await Promise.all([
        doc.fonts.load('22px Roboto', 'Roboto 400 (usada)'),
        doc.fonts.load('700 24px Roboto', 'Roboto 700 (usada)'),
      ])
      if (faces.some(loaded => !loaded.length)) throw new Error('d25 requires the imported Roboto 400 and 700 faces')
    },
  },
  // A cross-origin image whose host sends no CORS headers: it paints live, snapdom cannot fetch
  // it, and the capture holds a placeholder of its live size. The demo used to point at Stack
  // Overflow's logo, so the baseline moved with that host: the July baseline holds the logo's
  // 95px box, and once the host answered 503 the live box was the 18px alt text and the demo
  // failed on every engine. The image now comes from the test server. `load`, not decode():
  // in a full BROWSER=all run Firefox's decode() settled while the same-origin image from the
  // demo's HTML was still the one shown, and the capture inlined that one.
  'd15-cors-fonts-test': {
    setup: async (_win, doc) => {
      const img = doc.querySelector('#target img')
      const src = await commands.serveCrossOriginJpeg('demos/assets/wolf.jpg')
      await new Promise((resolve, reject) => { img.onload = resolve; img.onerror = reject; img.src = src })
    },
  },
  // The features imported from @frostin/snapdom (element-mirror) in one shot: a rendered text
  // selection, a child's ring kept by outerShadows:'subtree', the native controls no engine
  // paints in a foreignObject, and background-clip:text. The selection is paint state that no
  // page load restores, so it is re-made here: a capture is taken from the live document, and
  // focus and selection are lost when the harness navigates.
  'd-element-mirror-import': {
    snapdomOptions: {
      dpr: 1, scale: 1, embedFonts: true, captureSelection: true, outerShadows: 'subtree',
    },
    setup: async (win) => { try { win.__selectDemo?.() } catch { /* best-effort */ } },
  },
  // Root translate/rotate stripped + viewBox recomputed from the remaining scale (fix 3241481).
  'd-root-transform': { snapdomOptions: { dpr: 1, scale: 0.5, embedFonts: true, outerTransforms: false } },
  // Bbox must expand for box-shadow / outline / blur bleed instead of clipping them.
  'd-outer-shadows': { snapdomOptions: { dpr: 1, scale: 0.5, embedFonts: true, outerShadows: true } },
  // compress:true must downsample each codec (PNG/JPEG/WebP) without corruption. Images are
  // drawn at load. The demo exposes its decode promise through __ready.
  'd-compress-codecs': {
    snapdomOptions: { dpr: 1, scale: 0.5, embedFonts: true, compress: true },
  },
  // 19 canvas-generated PNG data URLs (one 2600x1100 + 18 at 1400x1000) assigned at load.
  // Decoding them can exceed the settle budget on a loaded machine: WebKit dropped a
  // single collage tile that way. The demo's own capture button awaits decode() before
  // capturing; the suite bypasses that button, so wait for the same thing here.
  'd-compress': {
    setup: async (win) => {
      try {
        const imgs = [...win.document.querySelectorAll('#target img')]
        await Promise.allSettled(imgs.map((im) => im.decode?.()))
      } catch { /* best-effort */ }
    },
  },
  // Captures each .test-node in turn and appends the results into #output. Wait for the count
  // the demo intends to produce rather than for the page to merely look quiet.
  'd12-backgrounds-test': {
    setup: async (win) => {
      const doc = win.document
      const want = doc.querySelectorAll('.test-node').length
      await until(win, () => doc.querySelector('#output')?.children.length >= want)
    },
  },
  // MathJax v2 (TeX-AMS-MML_SVG) typesets asynchronously once its CDN script lands, and the
  // resulting re-layout nudges the paragraph a few px WITHOUT changing page geometry, so a
  // quiet-page check reads it as ready and captures mid-typeset (a repeatable 0.58%/1916px
  // diff on roughly two runs in three). Queue on MathJax's own hub, which runs the callback
  // behind the typeset pass rather than guessing when it finished.
  'd13-svg-pdf-mathjax': {
    setup: async (win) => {
      await until(win, () => win.MathJax?.Hub)
      await Promise.race([
        new Promise((r) => { try { win.MathJax.Hub.Queue(r) } catch { r() } }),
        new Promise((r) => win.setTimeout(r, 8000)),
      ])
    },
  },
  // #489 renders the same doubly-scaled box live, with default capture and with reconciliation.
  // Wait for both canvases, then capture the whole comparison through the repaired path too.
  'd489-reconcile-transform': {
    snapdomOptions: { dpr: 1, scale: 0.5, embedFonts: true, reconcile: true },
  },
  'd522-fixed-svg-clip': {
    target: 'body',
    snapdomOptions: { dpr: 1, scale: 0.5, embedFonts: true, clip: 'viewport' },
    setup: async (win) => { win.scrollTo(0, 900) },
  },
  'd523-reconcile-custom-element': { snapdomOptions: { dpr: 1, scale: 0.5, embedFonts: true, reconcile: true } },
}

// `overrides[name].skip` wins: a demo skipped for its own reasons should not be reported as
// a casualty of the connection. In serial mode every network demo passes through the same
// one lane, so this is where the queue forms and where a demo is skipped rather than left
// to wait out a queue that cannot clear in time.
const guard = networkGuard(
  (name) => !overrides[name]?.skip && pageNeedsNetwork(urlByName.get(name)),
  { laneWaitMs: LANE_WAIT_MS },
)

// Every demo gets settleDemo(), not just the ones with an override, so readiness is a property
// of the suite rather than something each demo has to remember to opt into.
function baseName(url) {
  const m = String(url).match(/([^/\\]+?)(?:\.html?)?$/i)
  return m ? m[1] : String(url)
}

/**
 * Register the demos belonging to one shard. Round-robin over the glob keys, so
 * adding or removing a demo reshuffles shards but never changes a baseline: the
 * baselines are keyed by demo name, not by which shard captured them.
 */
export function defineDemoShard (shardIndex, shardCount) {
  const demos = Object.fromEntries(
    Object.entries(ALL_DEMOS).filter((_, index) => index % shardCount === shardIndex)
  )
  for (const url of Object.keys(demos)) urlByName.set(baseName(url), url)

  // The gate runs per test, not once per file: it is the run itself that saturates the
  // link (six shards on each of three engines, twelve workers at once, all pulling from CDNs),
  // so the reading has to come from the moment the demo is about to load.
  beforeEach(guard)

  // `retry: 1` above reports a demo that failed once and passed on the retry as plain green,
  // which is also what an intermittent capture bug looks like. Name each one in the run log so
  // a flaky capture stays visible instead of being absorbed by the gate's second chance.
  afterEach((ctx) => {
    const result = ctx.task.result
    if (result.state === 'pass' && result.retryCount > 0) console.log(`[visual] ${ctx.task.name} passed on retry`)
  })

  // Say which mode the run ended up in. A serialised or skipped demo is not the same
  // coverage as a green one, and a run that quietly downgraded itself should say so.
  afterAll(async () => {
    const status = await networkStatus()
    if (status.mode !== 'parallel') console.log(`\n[network gate] ${status.mode}: ${status.reading}\n`)
  })

  const demoOptions = Object.fromEntries(
    Object.keys(demos).map(baseName).map((name) => {
      const o = overrides[name] ?? {}
      return [name, {
        ...o,
        setup: async (win, doc) => {
          await settleDemo({ budget: SETTLE_BUDGET_MS, ready: demoReady[name] }, win)
          if (o.setup) {
            await o.setup(win, doc)
            await settleDemo({ budget: SETTLE_BUDGET_MS }, win)
          }
        },
      }]
    })
  )

  // demos/ is committed, but a checkout can still lack it (a sparse checkout, or a
  // fork that stripped it). An empty glob → defineDemoSuite registers zero test cases →
  // vitest errors with "No test found in suite". Skip this shard when there are no demos.
  if (Object.keys(demos).length === 0) {
    describe.skip('visual demos (no demos/ folder found)', () => {
      it('skipped', () => {})
    })
  } else defineDemoSuite({
    demos,

    // snapdiff's own readUpdateFlag() reads process.env.UPDATE_VISUAL, but this suite runs in the
    // browser (vitest browser mode) where `process` doesn't exist, so UPDATE_VISUAL never reaches
    // it. Vite DOES expose VITE_-prefixed vars to import.meta.env in the browser, so re-record
    // baselines with: `VITE_UPDATE_VISUAL=1 npm test` (or =true).
    updateBaselines: UPDATE_BASELINES,

    baseDir: '__snapshots__/visual',
    threshold: 0.1,
    failureRatio: 0.005, // tolerate 0.5% drift from font-hinting jitter
    defaultTarget: '#target',
    defaultWait: 0,
    snapdomUrl: '/dist/snapdom.mjs',
    snapdomOptions: { dpr: 1, scale: 0.5, embedFonts: true  },
    viewport: { width: 1280, height: 1024 },
    demoOptions,
  })
}

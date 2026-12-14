// Drop-in replacement for snapdom/vitest.config.js.
// Adds snapdiff file-system commands to the existing browser config.
// BROWSER env var selects the engine: chromium (default) | firefox | webkit | all.

import { defineConfig, configDefaults } from 'vitest/config'
import { snapDiffCommands } from '@zumer/snapdiff/vitest'
import { playwright } from '@vitest/browser-playwright'
import { createNetworkGate } from './vitest.network.mjs'

const ALL_BROWSERS = ['chromium', 'firefox', 'webkit']
const requested = process.env.BROWSER || 'chromium'
const browsers = requested === 'all' ? ALL_BROWSERS : [requested]

// Commands must be registered at the top browser level (per-instance commands
// are ignored by vitest), so each command resolves its baseDir from the
// project name (= browser) at call time to keep visual baselines separated.
const visualCommands = Object.fromEntries(
  Object.keys(snapDiffCommands()).map((name) => [name, (ctx, ...args) => {
    const browser = ctx.project?.name
    const baseDir = browser && browser !== 'chromium' ? `__snapshots__/visual-${browser}` : '__snapshots__/visual'
    return snapDiffCommands({ baseDir })[name](ctx, ...args)
  }])
)

// Answers "what can this connection serve right now?" for every browser worker, from the one
// node process they all share: run network-dependent tests as usual, run them one at a time, or
// skip them. See __tests__/helpers/network-gate.js.
// `workers` is what makes "fast enough" a question about this run rather than about the
// link: BROWSER=all puts three engines on the same connection, and it also sets what the
// serial lane may cost before the run gives up on network tests altogether.
const networkGate = createNetworkGate({ workers: browsers.length })

// A stylesheet the page cannot read: `cssRules` throws on a cross-origin sheet (verified on
// all three engines), which is what makes the author-style scan "unreliable" and switches
// every gate to its probe-everything path. The test page lives on localhost, so a second
// host is enough — the same machine on 127.0.0.1. Tests call
// `commands.serveCrossOriginCss(cssText)` and get a URL for a <link>. With `{ cors: true }`
// the sheet still throws for the <link> (no crossorigin attribute), but a fetch can read it.
// `commands.serveCrossOriginJpeg(repoPath)` serves a repo image from the same host with no
// CORS headers: it paints in an <img>, and snapdom's fetch of it fails.
const crossOrigin = (() => {
  const files = new Map()
  let server = null
  let port = 0
  async function start() {
    const { createServer } = await import('node:http')
    server = createServer((req, res) => {
      const file = files.get(req.url)
      if (!file) { res.writeHead(404); res.end(); return }
      res.writeHead(200, { 'content-type': file.type, 'cache-control': 'no-store', ...(file.cors && { 'access-control-allow-origin': '*' }) })
      res.end(file.body)
    })
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
    server.unref() // must not keep the run alive after the last test
    port = server.address().port
  }
  // `name` lets a test know a URL before it serves the file (a sheet that imports one served
  // after it). Guessing the next running index raced every other file serving at once: under
  // BROWSER=all the guessed index went to another test's sheet.
  async function serve(ext, type, body, cors = false, name = null) {
    if (!server) await start()
    const path = `/${name ?? files.size}.${ext}`
    files.set(path, { type, body, cors })
    return `http://127.0.0.1:${port}${path}`
  }
  return {
    commands: {
      serveCrossOriginCss: (_ctx, css, { cors = false, name = null } = {}) => serve('css', 'text/css', String(css), cors, name),
      async serveCrossOriginJpeg(_ctx, file) {
        const { readFile } = await import('node:fs/promises')
        return serve('jpg', 'image/jpeg', await readFile(new URL(file, import.meta.url)))
      },
    },
  }
})()

// A same-origin URL that answers 302 to wherever `to` says: the shape of an app endpoint that
// hands out presigned storage URLs. Tests fetch `/__redirect?to=<encoded url>`.
const sameOriginRedirect = {
  name: 'snapdom-test-redirect',
  configureServer(server) {
    server.middlewares.use('/__redirect', (req, res) => {
      res.writeHead(302, { location: new URL(req.url, 'http://localhost').searchParams.get('to'), 'cache-control': 'no-store' })
      res.end()
    })
  },
}

// The first reading is taken here, before any browser starts, and handed to the suites via
// inject('network'). Tests re-consult the gate as they run (the run itself is what congests the
// link), but a value known at COLLECTION time is what lets a suite size its own test timeout: a
// slow link needs a longer one, and vitest bakes timeouts in when the tests are registered. The
// probe is bounded and paid once per run.
const network = await networkGate.status()

export default defineConfig({
  // packages/plugins/* import '@zumer/snapdom' by NAME (they are published separately, so they
  // must). Under test that name resolved to whatever npm had installed in node_modules — the
  // last PUBLISHED release, 2.24.1 — so gif-export and video-export ran their internal
  // recaptures against v2 while claiming to test v3. Point the bare specifier at this
  // checkout's source: same module graph as `../src/...` imports in the tests, so the plugins
  // and the suite share one runtime and one plugin registry.
  resolve: {
    alias: { '@zumer/snapdom': new URL('./src/index.js', import.meta.url).pathname },
  },
  // @zumer/snapdom-pdf comes from npm (its repository is zumerlab/snapdom-pdf) and imports the
  // core by name as well. Left to the dep optimizer it was pre-bundled WITH a copy of src/
  // inside it (2026-12-14: .vite/deps/@zumer_snapdom-pdf.js held the core), a second module
  // instance that also outlives every later edit to src/. Excluded, its files are served as
  // they are and the alias above hands them this checkout's core. A published plugin a test
  // imports goes in this list.
  optimizeDeps: { exclude: ['@zumer/snapdom-pdf'] },
  plugins: [sameOriginRedirect],
  test: {
    // Three engines at the default parallelism ran eighteen pages on a 10-core machine, and
    // WebKit, the slowest, ran out of room: about every second full run (2026-10-23) lost a
    // test to a Playwright command that never came back (hover, screenshot, a 15 s PDF export
    // that takes 255 ms alone), each green when run by itself. Four workers per engine: five
    // full runs in a row green, 95 to 136 s instead of 67 to 88. A single engine keeps the
    // default.
    ...(browsers.length > 1 && { maxWorkers: 4 }),
    // Scratch benchmarks can import aliases from their own config. Loading them here
    // raises Vite's error overlay over every test, corrupting screenshots and input.
    include: ['__tests__/**/*.test.js'],
    // An agent worktree checked out under .claude/worktrees/ carries its own __tests__/, and
    // the default glob ran both copies — a filter by file name matched twice.
    exclude: [...configDefaults.exclude, '**/.claude/**'],
    // `vitest bench` has its own globs: without these it also ran the benchmark files of every
    // worktree under .claude/.
    benchmark: { include: ['__tests__/**/*.benchmark.js'], exclude: [...configDefaults.exclude, '**/.claude/**'] },
    provide: {
      network: { mode: network.mode, reading: network.reading, kbps: network.kbps, serialTimeoutMs: networkGate.serialTimeoutMs },
      // Suites size their own timeouts from this: the same demo has three times the machine
      // and three times the link contention under BROWSER=all.
      engines: browsers.length,
      requireVisual: ['1', 'true', 'yes'].includes(String(process.env.REQUIRE_VISUAL || '').toLowerCase()),
    },
    // The visual suite tests compiled dist/ — never let it pixel-diff a stale build.
    globalSetup: ['./scripts/ensure-fresh-dist.mjs', './scripts/require-visual.mjs'],
    browser: {
      enabled: true,
      provider: playwright(),
      screenshotFailures: false,
      instances: browsers.map((browser) => ({ browser })),
      commands: { ...visualCommands, ...networkGate.commands, ...crossOrigin.commands },
    },
    coverage: {
      provider: 'v8',
      include: ['src/**/*.js'],
      // vitest 4 matches the include against nested paths too: packages/stream/src/...
      exclude: ['packages/**'],
    },
  },
})

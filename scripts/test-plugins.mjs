/**
 * Runs the suites of the plugins that live in their own repositories against THIS checkout:
 * `@zumer/snapdom-pdf` and `@zumer/snapdom-vector`, from their clones beside this one.
 *
 * Both walk the clone and read its artifacts (husks, spacers, the frosted copy), so a change
 * here can break them with every test of this repo green. That is how SnapDOM 3.9 shipped:
 * it began trimming the backdrop-filter copy with clip husks, and the vector export reported
 * them as lost content for two weeks (2026-12-14), because nothing ran its suite against the
 * new core. Run this before a core release. A red run is a decision, not a block: either the
 * core broke a plugin, or the plugin's recorded numbers follow a core improvement and get
 * re-recorded there once the release is out.
 *
 * A clone that is missing or not installed fails with the command that fixes it, it never
 * skips: a suite that did not run says nothing.
 *
 *   npm run test:plugins            compiles, tests the local plugins, then both external suites
 *   node scripts/test-plugins.mjs pdf   one of them, on the dist/ already built
 *
 * @module
 */
import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const PLUGINS = ['pdf', 'vector']

const asked = process.argv.slice(2)
const unknown = asked.filter((name) => !PLUGINS.includes(name))
if (unknown.length) throw new Error(`usage: node scripts/test-plugins.mjs [${PLUGINS.join('] [')}]`)
if (!existsSync(join(ROOT, 'dist', 'snapdom.mjs'))) throw new Error('dist/snapdom.mjs is not built: npm run compile')

const failed = []
for (const name of asked.length ? asked : PLUGINS) {
  const dir = resolve(ROOT, '..', `snapdom-${name}`)
  console.log(`\n=== @zumer/snapdom-${name} against this checkout (${dir}) ===`)
  if (!existsSync(join(dir, 'package.json'))) {
    console.error(`not found. git clone https://github.com/zumerlab/snapdom-${name}.git ${dir}`)
    failed.push(name)
    continue
  }
  if (!existsSync(join(dir, 'node_modules', 'playwright'))) {
    console.error(`not installed. npm install --prefix ${dir}`)
    failed.push(name)
    continue
  }
  // Both suites take the core under test from SNAPDOM_V3_DIR instead of their pinned install.
  const run = spawnSync('npm', ['test'], { cwd: dir, stdio: 'inherit', env: { ...process.env, SNAPDOM_V3_DIR: ROOT } })
  if (run.status !== 0) failed.push(name)
}

if (failed.length) {
  console.error(`\ntest:plugins: red on ${failed.join(' and ')}`)
  process.exit(1)
}
console.log('\ntest:plugins: the plugin suites are green on this checkout')

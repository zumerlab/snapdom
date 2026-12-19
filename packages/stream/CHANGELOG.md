# Stream changes

## 1.2.0

> 19 December 2026

**Features**

- **stream:** refresh live captures and preserve exclusions across repaints [`8957c3f`](https://github.com/zumerlab/snapdom/commit/8957c3f87729b90848236ecd745b2b1a08f56f40)

## Unreleased

- Keep excluded ancestors hidden across repaints. Detect one-for-one element replacements and refresh cached styles on idle keyframes.
- Add `refresh()` and `onError`, report first-frame timing and prevent callbacks after `stop()`.
- Honor explicit dimensions, DPR, output canvas and export hook overrides. Validate sizes and rates.
- Release recorder tracks and timers on success and failure. Round the scoreboard clock across minute boundaries.

## 1.1.0

> 30 November 2026

**Features**

- **pdf,stream:** ship one built file for pages with no bundler and no import map [`547f955`](https://github.com/zumerlab/snapdom/commit/547f955f4be80650793a42a5b8365f313fc72916)

## 1.0.0

> 9 November 2026

- First release as its own package, `@zumer/snapdom-stream`. Up to `@zumer/snapdom-plugins` 4.4.1 the same code shipped at that package's `/stream` subpath; its earlier history is in [packages/plugins/CHANGELOG.md](https://github.com/zumerlab/snapdom/blob/main/packages/plugins/CHANGELOG.md). Options and behavior are unchanged; only the import changes.

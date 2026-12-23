/**
 * Type declarations for `@zumer/snapdom-plugins/html-export`.
 *
 * The plugin instance type comes from the core package: one definition of what a plugin IS,
 * so a plugin that stops matching the host's contract fails to typecheck instead of failing
 * at capture time.
 */
import type { SnapdomPlugin } from '@zumer/snapdom';

export interface HtmlExportOptions {
  title?: string;
  lang?: string;
  /** Wrap in a full `<!DOCTYPE html>` document; false returns `<style>` + fragment. */
  fullDocument?: boolean;
  /** Download filename when `toHtml({ download: true })` is used. */
  filename?: string;
}

export interface ToHtmlOptions extends HtmlExportOptions {
  /** true, or a filename string, to also trigger a download. */
  download?: boolean | string;
}

/**
 * Adds `result.toHtml()` to export captured markup with inlined styles and fonts.
 *
 * The document can still include active markup and references to external resources.
 * Treat HTML from untrusted sources as untrusted HTML.
 */
export declare function htmlExport(options?: HtmlExportOptions): SnapdomPlugin;

export default htmlExport;

declare module '@zumer/snapdom' {
  interface CaptureResult {
    toHtml(options?: ToHtmlOptions): Promise<string>;
  }
}

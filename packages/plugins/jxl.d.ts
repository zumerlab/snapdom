/** JPEG XL export plugin. jpegxl is an optional peer. */
import type { SnapdomPlugin, CanvasCrop } from '@zumer/snapdom';

/** Every pixel exact. */
export type ExactCaptureModule = 'jpegxl/capture';
/** Photographic capture. */
export type UploadCaptureModule = 'jpegxl/upload';
/** Exact text and lossy photos. The default. */
export type CompleteCaptureModule = 'jpegxl/capture-complete';
/** These three or any later jpegxl capture module. */
export type JxlCaptureModule = ExactCaptureModule | UploadCaptureModule | CompleteCaptureModule | (string & {});
/** Checked by jpegxl. */
export type JxlEffort = number;

/** Reported once for the file the export returns. */
export interface JxlEncodedRecord {
  /** True when every pixel of the file is exact. */
  exact: boolean;
  /** Unboxed text was not searched for. */
  textMarks?: 'skipped';
}

/** A directly imported capture module, or an encoder with its prepare and capture methods. */
export interface JxlEncoder {
  prepare(operation?: string): Promise<void>;
  capture(input: HTMLCanvasElement, options?: Record<string, unknown>): Promise<{
    meetsTarget: boolean;
    bytes?: Uint8Array | null;
    kept?: string | null;
    textMarks?: 'skipped';
    reason?: { code?: string; message?: string } | null;
  }>;
}

/** Other modules need their imported codec. */
export type JxlOptions = {
  module?: CompleteCaptureModule;
  codec?: JxlEncoder;
  /** Default Effort 3 is fast but does not make the smallest files. A higher effort like Rapier's default Effort 7 takes longer to make significantly smaller files. Each export can override it. */
  effort?: JxlEffort;
  /** false disables WebGPU. 'required' fails without a device. */
  webgpu?: false | 'required';
} | {
  module: JxlCaptureModule;
  codec: JxlEncoder;
  /** Default 3. Each export can override it. */
  effort?: JxlEffort;
  /** false disables WebGPU. 'required' fails without a device. */
  webgpu?: false | 'required';
};

/** Export options and encoding callbacks. Callback promises settle before the export does. */
export interface JxlExportOptions {
  /** Default 0.92. Photos take this quality; 1 is exact. */
  quality?: number;
  scale?: number;
  width?: number;
  height?: number;
  dpr?: number;
  crop?: CanvasCrop;
  /** Transparent unless a color is set. */
  backgroundColor?: string | null;
  filename?: string;
  format?: string;
  /** Overrides the plugin's effort. */
  effort?: JxlEffort;
  signal?: AbortSignal;
  /** Encoding progress from 0 to 1, after SnapDOM draws. */
  onProgress?: ((fraction: number) => void) | ((fraction: number) => PromiseLike<void>);
  onEncoded?: ((record: JxlEncodedRecord) => void) | ((record: JxlEncodedRecord) => PromiseLike<void>);
}

/** Add toJxl(), toBlob({ format: 'jxl' }) and download({ format: 'jxl' }). */
export declare function jxl(options?: JxlOptions): JxlPlugin;
export type JxlPlugin = SnapdomPlugin;
export default jxl;

declare module '@zumer/snapdom' {
  interface CaptureResult {
    toJxl(options?: JxlExportOptions): Promise<HTMLImageElement>;
    toBlob(options: JxlExportOptions & { format: 'jxl' }): Promise<Blob>;
    download(options: JxlExportOptions & { format: 'jxl' }): Promise<void>;
  }
}

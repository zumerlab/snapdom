import gifExport, { gifExport as namedGif, type GifExportOptions } from '../packages/plugins/gif-export.js';
import videoExport, { videoExport as namedVideo, type VideoExportOptions } from '../packages/plugins/video-export.js';
import type { SnapdomPlugin } from './snapdom.js';
import { stream, streamExport, type StreamFrame } from '../packages/stream/index.js';
import { asciiFromCanvas } from '../packages/plugins/ascii-export.js';

const gif: GifExportOptions = { frames: 3, fps: 10, scale: 2, maxColors: 64, repeat: -1 };
const video: VideoExportOptions = { duration: 500, fps: 12, bitrate: 1000000 };
const plugins: SnapdomPlugin[] = [gifExport(gif), namedGif(gif), videoExport(video), namedVideo(video)];
void plugins;

const signal = new AbortController().signal;
const target = document.createElement('canvas');
const live = stream(target, { onFrame(frame: StreamFrame) { asciiFromCanvas(frame.canvas, { charset: [' ', '█'] }); }, onError(error: unknown) { void error; } });
live.refresh();
live.stop();
plugins.push(streamExport({ canvas: target }), videoExport({ signal }), gifExport({ signal }));

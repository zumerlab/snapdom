/**
 * Record any canvas a stream feeds (the stream's own, or one it is composited into over
 * video) with the native MediaRecorder. The container follows the browser: Safari records
 * MP4, Chromium and Firefox WebM unless they support MP4.
 * @module plugins/stream/recorder
 */

const TYPES = ['video/mp4;codecs=avc1', 'video/mp4', 'video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm']

/**
 * Start recording `canvas`.
 * @param {HTMLCanvasElement} canvas
 * @param {{fps?: number, duration?: number, bitrate?: number}} [options] - fps default 30;
 *   with `duration` (ms) the recording stops by itself.
 * @returns {{done: Promise<Blob>, stop: () => Promise<Blob>, type: string}}
 */
export function recordCanvas(canvas, options = {}) {
  if (typeof MediaRecorder === 'undefined' || typeof canvas.captureStream !== 'function') {
    throw new Error('[SnapDOM] stream: recording needs MediaRecorder and canvas.captureStream')
  }
  const { fps = 30, duration, bitrate } = options
  for (const [name, value] of Object.entries({ fps, duration, bitrate })) {
    if (value !== undefined && (!Number.isFinite(value) || value <= 0)) throw new RangeError(`[SnapDOM] recordCanvas: ${name} must be positive and finite`)
  }
  const type = TYPES.find(t => MediaRecorder.isTypeSupported?.(t)) || ''
  const input = canvas.captureStream(fps)
  let timer, recorder
  const release = () => {
    clearTimeout(timer)
    for (const track of input.getTracks()) track.stop()
  }
  try {
    recorder = new MediaRecorder(input, { mimeType: type, videoBitsPerSecond: bitrate })
    const chunks = []
    recorder.ondataavailable = e => { if (e.data.size) chunks.push(e.data) }
    const done = new Promise((resolve, reject) => {
      recorder.onstop = () => resolve(new Blob(chunks, { type: recorder.mimeType || chunks[0]?.type || type }))
      recorder.onerror = e => reject(e.error || e)
    }).finally(release)
    recorder.start(1000)
    const stop = () => {
      if (recorder.state !== 'inactive') recorder.stop()
      return done
    }
    if (duration) timer = setTimeout(stop, duration)
    return { done, type: recorder.mimeType || type, stop }
  } catch (error) {
    release()
    throw error
  }
}

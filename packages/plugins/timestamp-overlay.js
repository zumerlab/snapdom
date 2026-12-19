/**
 * timestampOverlay - Official SnapDOM Plugin
 * Adds a translucent timestamp label to the captured clone.
 * Reads the clock/formatter for every capture; it does not opt into unchanged-repeat memoization.
 * Pinned by __tests__/plugins.transforms.v3.test.js.
 * @module plugins/timestamp-overlay
 *
 * @param {Object} [options]
 * @param {string|((date: Date) => string)} [options.format='datetime'] - 'datetime' | 'date' | 'time' | 'iso' | custom formatter
 * @param {string} [options.position='bottom-right'] - 'top-left' | 'top-right' | 'bottom-left' | 'bottom-right'
 * @param {string} [options.background='rgba(0,0,0,0.6)']
 * @param {string} [options.color='#fff']
 * @param {number} [options.fontSize=11]
 * @returns {Object} SnapDOM plugin
 */
export function timestampOverlay(options = {}) {
  const {
    format = 'datetime',
    position = 'bottom-right',
    background = 'rgba(0,0,0,0.6)',
    color = '#fff',
    fontSize = 11,
  } = options;

  if (!Number.isFinite(fontSize) || fontSize <= 0) throw new RangeError('[SnapDOM] timestamp-overlay: fontSize must be positive and finite');

  function getTimestamp() {
    const now = new Date();
    if (typeof format === 'function') return format(now);
    switch (format) {
      case 'date':     return now.toLocaleDateString();
      case 'time':     return now.toLocaleTimeString();
      case 'iso':      return now.toISOString();
      case 'datetime':
      default:         return now.toLocaleString();
    }
  }

  const posMap = {
    'top-left':     'top:6px;left:6px',
    'top-right':    'top:6px;right:6px',
    'bottom-left':  'bottom:6px;left:6px',
    'bottom-right': 'bottom:6px;right:6px',
  };

  return {
    name: 'timestamp-overlay',

    afterClone(ctx) {
      const label = ctx.clone.ownerDocument.createElement('div');
      label.textContent = getTimestamp();
      label.style.cssText = `
        position:absolute;
        ${Object.hasOwn(posMap, position) ? posMap[position] : posMap['bottom-right']};
        font-size:${fontSize}px;
        padding:2px 6px;
        border-radius:3px;
        font-family:monospace;
        pointer-events:none;
        z-index:999999;
        line-height:1.4;
      `;
      label.style.background = background;
      label.style.color = color;
      ctx.clone.style.position = 'relative';
      ctx.clone.appendChild(label);
    }
  };
}

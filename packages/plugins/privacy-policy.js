// Internal contract shared by official exporters. No core traversal or global state:
// each capture owns its policy, and export snapshots contain only the permitted values.
const PRIVACY = Symbol('snapdom.privacy');
const EMPTY_NAMES = new Set();
export const parentOf = (el) => el.assignedSlot || el.parentElement || el.getRootNode?.().host || null;
const canonicalName = (el, name) => el.namespaceURI === 'http://www.w3.org/1999/xhtml'
  ? name.toLowerCase() : name;

export function getPrivacyPolicy(ctx) {
  return ctx?.[PRIVACY] || null;
}

export function setPrivacyPolicy(ctx, policy) {
  ctx[PRIVACY] = policy;
}

export function createPrivacyPolicy(blocks, attributes, fieldMatches) {
  const blocked = new WeakMap();
  const namesByNode = new WeakMap();
  const isBlocked = (el) => {
    if (!blocks.length || !el || el.nodeType !== 1) return false;
    if (blocked.has(el)) return blocked.get(el);
    const trail = [];
    let result = false;
    for (let node = el; node; node = parentOf(node)) {
      if (blocked.has(node)) { result = blocked.get(node); break; }
      trail.push(node);
      if (blocks.some(selector => node.matches(selector))) { result = true; break; }
    }
    for (const node of trail) blocked.set(node, result);
    return result;
  };
  const redactedNames = (el) => {
    if (!attributes.length || !el || el.nodeType !== 1) return EMPTY_NAMES;
    if (namesByNode.has(el)) return namesByNode.get(el);
    const names = new Set();
    for (const rule of attributes) {
      if (el.matches(rule.selector)) {
        for (const name of rule.names) names.add(canonicalName(el, name));
      }
    }
    namesByNode.set(el, names);
    return names;
  };
  const redactsAttribute = (el, name) => redactedNames(el).has(canonicalName(el, name));
  return {
    blocks,
    isBlocked,
    redactedNames,
    redactsAttribute,
    attribute: (el, name) => redactsAttribute(el, name) ? null : el.getAttribute(name),
    isField: (el) => /^(?:input|textarea)$/.test(el.localName || '') &&
      (fieldMatches(el) || redactsAttribute(el, 'value')),
  };
}

// A capture root or an external label may sit below a skipped subtree. A
// display:contents wrapper has no box of its own, so check its parent instead.
// Leave visibility to the per-node check: a child can override visibility:hidden.
export function hiddenByLayout(el) {
  while (el && el.checkVisibility?.({ opacityProperty: true }) === false) {
    if (getComputedStyle(el).display !== 'contents') return true;
    el = parentOf(el);
  }
  return false;
}

export function semanticStyle(el) {
  const css = getComputedStyle(el);
  if (css.display === 'none' || css.contentVisibility === 'hidden' || css.opacity === '0' || el.hidden === 'until-found') return null;
  return css;
}

// A textarea's default text bypasses its masked state. CSS-masked text can
// also surface in a containing button's name or an external label.
export function readableText(el, css) {
  const mask = css.getPropertyValue('-webkit-text-security');
  return el.tagName !== 'TEXTAREA' && css.visibility === 'visible' && (!mask || mask === 'none');
}

// The same children supply context nodes, badges, and text for accessible names.
// Only the first summary paints when closed, even if there is direct text too.
export function renderedNodes(el) {
  if (el.tagName === 'DETAILS' && !el.open) {
    const summary = el.querySelector(':scope > summary');
    return summary ? [summary] : [];
  }
  if (el.localName === 'slot' && el.assignedNodes) {
    const assigned = el.assignedNodes({ flatten: true });
    return assigned.length ? assigned : el.childNodes;
  }
  // Light children of a shadow host paint only through its slots.
  return (el.shadowRoot || el).childNodes;
}

export function renderedText(el, exclude, texts) {
  const known = texts?.get(el);
  if (known !== undefined) return known;
  if (exclude(el) || el.tagName === 'TEXTAREA') return '';
  const css = semanticStyle(el);
  if (!css) return '';
  const readable = readableText(el, css);
  let text = '';
  for (const node of renderedNodes(el)) {
    if (node.nodeType === 3 && readable) text += node.nodeValue;
    else if (node.nodeType === 1) text += renderedText(node, exclude, texts);
  }
  texts?.set(el, text);
  return text;
}

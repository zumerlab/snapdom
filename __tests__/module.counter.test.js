// __tests__/module.counter.test.js – counter.js coverage
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import {
  hasCounters,
  buildCounterContext,
  resolveCountersInContent,
  listItemOrdinals
} from '../src/modules/counter.js'

beforeEach(() => {
  document.body.innerHTML = ''
})

afterEach(() => {
  document.body.innerHTML = ''
})

describe('hasCounters', () => {
  it('detects counter()', () => {
    expect(hasCounters('content: counter(x)')).toBe(true)
    expect(hasCounters('counter(x)')).toBe(true)
  })
  it('detects counters()', () => {
    expect(hasCounters('content: counters(x, ".")')).toBe(true)
    expect(hasCounters('counters(name, sep)')).toBe(true)
  })
  it('returns false for non-counter content', () => {
    expect(hasCounters('content: "foo"')).toBe(false)
    expect(hasCounters('')).toBe(false)
    expect(hasCounters(null)).toBe(false)
  })
})

describe('buildCounterContext', () => {
  it('returns get and getStack for a node', () => {
    const root = document.createElement('div')
    root.innerHTML = '<span></span>'
    document.body.appendChild(root)
    const ctx = buildCounterContext(root)
    expect(typeof ctx.get).toBe('function')
    expect(typeof ctx.getStack).toBe('function')
    expect(ctx.get(root.querySelector('span'), 'x')).toBe(0)
    expect(ctx.getStack(root.querySelector('span'), 'x')).toEqual([])
  })

  it('applies counter-reset and counter-increment', () => {
    const root = document.createElement('div')
    const child = document.createElement('span')
    child.style.counterReset = 'section 1'
    child.style.counterIncrement = 'section'
    root.appendChild(child)
    document.body.appendChild(root)
    const ctx = buildCounterContext(root)
    expect(ctx.get(child, 'section')).toBe(2)
  })

  it('handles LI with value attribute via counter-reset', () => {
    const ol = document.createElement('ol')
    const li = document.createElement('li')
    li.setAttribute('value', '10')
    li.style.counterReset = 'list-item 9'
    li.style.counterIncrement = 'list-item'
    li.textContent = 'x'
    ol.appendChild(li)
    document.body.appendChild(ol)
    const ctx = buildCounterContext(ol)
    expect(ctx.get(li, 'list-item')).toBe(10)
  })

  it('accepts Document as root', () => {
    const ctx = buildCounterContext(document)
    expect(ctx.get(document.documentElement, 'x')).toBe(0)
  })
})

describe('resolveCountersInContent', () => {
  it('resolves counter(name) with decimal style', () => {
    const root = document.createElement('div')
    const span = document.createElement('span')
    span.style.counterIncrement = 'step'
    root.appendChild(span)
    document.body.appendChild(root)
    const ctx = buildCounterContext(root)
    expect(resolveCountersInContent('counter(step)', span, ctx)).toBe('1')
  })
  it('resolves counter with upper-alpha', () => {
    const root = document.createElement('div')
    const span = document.createElement('span')
    span.style.counterReset = 'a 3'
    span.style.counterIncrement = 'a'
    root.appendChild(span)
    document.body.appendChild(root)
    const ctx = buildCounterContext(root)
    expect(resolveCountersInContent('counter(a, upper-alpha)', span, ctx)).toBe('D')
  })
  it('returns raw for none', () => {
    expect(resolveCountersInContent('none', null, null)).toBe('none')
  })
  it('returns empty for empty', () => {
    expect(resolveCountersInContent('', null, null)).toBe('')
  })
  it('resolves counters(name, sep)', () => {
    const root = document.createElement('div')
    const inner = document.createElement('span')
    inner.style.counterReset = 'x 1'
    inner.style.counterIncrement = 'x'
    root.appendChild(inner)
    document.body.appendChild(root)
    const ctx = buildCounterContext(root)
    expect(resolveCountersInContent('counters(x, ". ")', inner, ctx)).toBe('2')
  })

  it('returns empty string for counters() when the stack is empty', () => {
    const node = document.createElement('span')
    document.body.appendChild(node)
    const ctx = buildCounterContext(node)
    // No counter named "missing" anywhere → empty stack → '' (no trailing separator)
    expect(resolveCountersInContent('counters(missing, ".")', node, ctx)).toBe('')
  })

  it('falls back to "- " when the counter context throws', () => {
    const node = document.createElement('span')
    document.body.appendChild(node)
    const throwingCtx = { get() { throw new Error('boom') }, getStack() { throw new Error('boom') } }
    expect(resolveCountersInContent('counter(x)', node, throwingCtx)).toBe('- ')
  })
})

describe('buildCounterContext – per-capture stability', () => {
  it('keeps its snapshot when another capture starts (no shared-epoch rebuild mid-capture)', () => {
    const root = document.createElement('div')
    const inner = document.createElement('span')
    inner.style.counterReset = 'x 5'
    root.appendChild(inner)
    document.body.appendChild(root)

    const ctx = buildCounterContext(root)
    expect(ctx.get(inner, 'x')).toBe(5)

    // A concurrently starting capture used to bump a shared epoch and force this context
    // to rebuild against a possibly-mutated document mid-capture. The context is
    // per-capture now: its snapshot must stay stable for the capture's lifetime.
    inner.style.counterReset = 'x 9'
    expect(ctx.get(inner, 'x')).toBe(5)
    expect(ctx.getStack(inner, 'x')).toEqual([5])
  })
})

describe('formatCounter – negative values (NEW-6)', () => {
  it('resolves negative decimal counter as negative string', () => {
    // Manually craft a ctx that returns -3 for name 'x'
    const node = document.createElement('span')
    document.body.appendChild(node)
    const fakeCtx = {
      get: () => -3,
      getStack: () => [-3]
    }
    expect(resolveCountersInContent('counter(x)', node, fakeCtx)).toBe('-3')
  })

  it('resolves negative decimal-leading-zero counter correctly', () => {
    const node = document.createElement('span')
    document.body.appendChild(node)
    const fakeCtx = { get: () => -5, getStack: () => [-5] }
    expect(resolveCountersInContent('counter(x, decimal-leading-zero)', node, fakeCtx)).toBe('-05')
  })

  it('resolves zero decimal counter as "0" not "0" clamped', () => {
    const node = document.createElement('span')
    document.body.appendChild(node)
    const fakeCtx = { get: () => 0, getStack: () => [0] }
    expect(resolveCountersInContent('counter(x)', node, fakeCtx)).toBe('0')
  })

  it('keeps commas and parentheses inside the counters() separator', () => {
    const node = document.createElement('span')
    document.body.appendChild(node)
    const fakeCtx = { get: () => 3, getStack: () => [1, 2, 3] }
    expect(resolveCountersInContent('counters(x, ", ")', node, fakeCtx)).toBe('1, 2, 3')
    expect(resolveCountersInContent('counters(x, ") ")', node, fakeCtx)).toBe('1) 2) 3')
    expect(resolveCountersInContent('counters(x, ", ", upper-roman) "."', node, fakeCtx)).toBe('I, II, III "."')
  })
})

describe('multi-counter declarations (whitespace grammar)', () => {
  // `counter-reset: chapter 0 section 0` is ONE declaration listing TWO counters: the
  // grammar is `[<counter-name> <integer>?]+`, whitespace-separated, and that is how
  // getComputedStyle serializes it. Splitting on commas collapsed it to a single part and
  // dropped every counter after the first.
  it('resets every counter in one declaration, not just the first', () => {
    const root = document.createElement('div')
    root.style.counterReset = 'chapter 3 section 7'
    root.innerHTML = '<span></span>'
    document.body.appendChild(root)
    const ctx = buildCounterContext(root)
    expect(ctx.get(root, 'chapter')).toBe(3)
    expect(ctx.get(root, 'section')).toBe(7)
  })

  it('starts the counter over in each list when nothing resets it (#609)', () => {
    const root = document.createElement('div')
    root.innerHTML = '<ol><li>a</li><li>b</li><li>c</li></ol><ol><li>a</li><li>b</li><li>c</li></ol>'
    for (const li of root.querySelectorAll('li')) li.style.counterIncrement = 'step'
    document.body.appendChild(root)
    const ctx = buildCounterContext(root)
    const [first, second] = [...root.children].map(ol => [...ol.children].map(li => ctx.get(li, 'step')))
    expect(first).toEqual([1, 2, 3])
    expect(second).toEqual([1, 2, 3])
  })

  it('increments every counter in one declaration', () => {
    const root = document.createElement('div')
    root.style.counterReset = 'a 0 b 0'
    root.style.counterIncrement = 'a 2 b 5'
    document.body.appendChild(root)
    const ctx = buildCounterContext(root)
    expect(ctx.get(root, 'a')).toBe(2)
    expect(ctx.get(root, 'b')).toBe(5)
  })

  it('applies the per-property default when a name carries no integer', () => {
    const root = document.createElement('div')
    root.style.counterReset = 'x y 4'
    root.style.counterIncrement = 'x y 3'
    document.body.appendChild(root)
    const ctx = buildCounterContext(root)
    expect(ctx.get(root, 'x')).toBe(1) // reset default 0, increment default 1
    expect(ctx.get(root, 'y')).toBe(7) // reset 4, increment 3
  })

  it('formats roman and lowercase alphabetic styles', () => {
    const root = document.createElement('div')
    const span = document.createElement('span')
    span.style.counterReset = 'n 13'
    span.style.counterIncrement = 'n'
    root.appendChild(span)
    document.body.appendChild(root)
    const ctx = buildCounterContext(root)
    expect(resolveCountersInContent('counter(n, lower-roman)', span, ctx)).toBe('xiv')
    expect(resolveCountersInContent('counter(n, upper-roman)', span, ctx)).toBe('XIV')
    expect(resolveCountersInContent('counter(n, lower-alpha)', span, ctx)).toBe('n')
    expect(resolveCountersInContent('counter(n, lower-latin)', span, ctx)).toBe('n')
    expect(resolveCountersInContent('counter(n, upper-latin)', span, ctx)).toBe('N')
  })

  it('prints nothing for none and a bullet for disc, circle and square', () => {
    const node = document.createElement('span')
    document.body.appendChild(node)
    const fakeCtx = { get: () => 3, getStack: () => [1, 2] }
    expect(resolveCountersInContent('counter(x, none)', node, fakeCtx)).toBe('')
    expect(resolveCountersInContent('counter(x, disc)', node, fakeCtx)).toBe('\u2022')
    expect(resolveCountersInContent('counter(x, circle)', node, fakeCtx)).toBe('\u25E6')
    expect(resolveCountersInContent('counters(x, ".", square)', node, fakeCtx)).toBe('\u25AA.\u25AA')
  })

  it('prints digits past what a style can write: roman 1..3999, letters from 1', () => {
    const root = document.createElement('div')
    const low = document.createElement('span')
    low.style.counterReset = 'n -5'
    const high = document.createElement('span')
    high.style.counterReset = 'm 5000'
    root.append(low, high)
    document.body.appendChild(root)
    const ctx = buildCounterContext(root)
    expect(resolveCountersInContent('counter(n, upper-roman)', low, ctx)).toBe('-5')
    expect(resolveCountersInContent('counter(m, upper-roman)', high, ctx)).toBe('5000')
    expect(resolveCountersInContent('counter(n, lower-alpha)', low, ctx)).toBe('-5')
  })

  it('nests a child counter-reset on the parent stack, so counters() joins both levels', () => {
    const outer = document.createElement('ol')
    outer.style.counterReset = 'item 0'
    const li = document.createElement('li')
    li.style.counterIncrement = 'item 2'
    const inner = document.createElement('ol')
    inner.style.counterReset = 'item 4'
    const leaf = document.createElement('li')
    leaf.style.counterIncrement = 'item'
    inner.appendChild(leaf)
    li.appendChild(inner)
    outer.appendChild(li)
    document.body.appendChild(outer)
    const ctx = buildCounterContext(outer)
    expect(ctx.getStack(leaf, 'item')).toEqual([2, 5])
    expect(resolveCountersInContent('counters(item, ".")', leaf, ctx)).toBe('2.5')
  })

  it('counter-set overwrites the current value without opening a new level', () => {
    const root = document.createElement('div')
    root.style.counterReset = 'c 1'
    const span = document.createElement('span')
    span.style.counterSet = 'c 7'
    root.appendChild(span)
    const orphan = document.createElement('i')
    orphan.style.counterSet = 'fresh 3'
    root.appendChild(orphan)
    document.body.appendChild(root)
    const ctx = buildCounterContext(root)
    expect(ctx.getStack(span, 'c')).toEqual([7])
    expect(ctx.get(orphan, 'fresh')).toBe(3)
  })
})

describe('listItemOrdinals', () => {
  const mount = (html) => {
    const root = document.createElement('div')
    root.innerHTML = html
    document.body.appendChild(root)
    return root
  }
  // The numbers the capture of #t must set, in tree order.
  const numbers = (html) => {
    const t = mount(html).querySelector('#t')
    const out = listItemOrdinals(t)
    return out && [...out.values()]
  }

  it('numbers a captured item from its list', () => {
    expect(numbers('<ol><li>a</li><li id="t">b</li><li>c</li></ol>')).toEqual([2])
    expect(numbers('<ol start="3"><li>a</li><li value="7">b</li><li id="t">c</li></ol>')).toEqual([8])
  })

  it('leaves alone what the clone counts to by itself', () => {
    expect(numbers('<ol><li id="t">a</li><li>b</li></ol>')).toEqual([])
    expect(numbers('<ol><li><span id="t">a</span></li><li>b</li></ol>')).toEqual([])
  })

  it('counts down in a reversed list', () => {
    expect(numbers('<ol reversed><li id="t">a</li><li>b</li><li>c</li></ol>')).toEqual([3])
    expect(numbers('<ol reversed start="10"><li>a</li><li id="t">b</li></ol>')).toEqual([9])
  })

  it('numbers an item a captured wrapper holds (#615)', () => {
    expect(numbers('<ol start="3"><li>a</li><li value="7">b</li><div id="t"><li>c</li></div></ol>')).toEqual([8])
    // Only the first: the rest count on from it in the clone, as on the page.
    expect(numbers('<ol><li>a</li><div id="t"><li>b</li><li>c</li><li>d</li></div></ol>')).toEqual([2])
    // An item past an earlier wrapper counts its items too.
    expect(numbers('<ol><div><li>a</li><li>b</li></div><li id="t">c</li></ol>')).toEqual([3])
    expect(numbers('<ul><li>a</li><div id="t"><li>b</li></div></ul>')).toEqual([2])
  })

  it('sets every wrapped item of a reversed list, which the clone would count up', () => {
    expect(numbers('<ol reversed><li>a</li><div id="t"><li>b</li><li>c</li></div></ol>')).toEqual([2, 1])
  })

  it('sets a wrapped item after a value, and counts on from it', () => {
    const t = mount('<ol><li>a</li><div id="t"><li>b</li><li value="10">c</li><li>d</li></div></ol>').querySelector('#t')
    const [b, c, d] = t.children
    const out = listItemOrdinals(t)
    expect(out.get(b)).toBe(2)
    // Engines that map value to counter-set leave it on the clone; the others get it set.
    expect([10, undefined]).toContain(out.get(c))
    expect(out.has(d)).toBe(false)
  })

  it('skips nested lists, hidden items and hidden wrappers', () => {
    expect(numbers('<ol><li>a</li><div id="t"><ol><li>x</li><li>y</li></ol><li>b</li></div></ol>')).toEqual([2])
    expect(numbers('<ol><li style="display:none">a</li><div style="display:none"><li>b</li></div><li>c</li><div id="t"><li>d</li></div></ol>')).toEqual([2])
  })

  it('leaves an author counter-set to the clone and counts on from it', () => {
    expect(numbers('<ol><li>a</li><div id="t"><li style="counter-set: list-item 5">b</li><li>c</li></div></ol>')).toEqual([])
  })

  it('returns null for a list or for an element in no list', () => {
    expect(numbers('<div><ol id="t"><li>a</li></ol></div>')).toBeNull()
    expect(numbers('<div id="t"><li>a</li></div>')).toBeNull()
  })
})

describe('list-item in a wrapper (#615)', () => {
  it('numbers an <li> in a wrapper on from its list', () => {
    const root = document.createElement('div')
    root.innerHTML = '<ol start="3"><li>a</li><div><li id="t">b</li></div><li id="u">c</li></ol>'
    document.body.appendChild(root)
    const ctx = buildCounterContext(root)
    expect(ctx.get(root.querySelector('#t'), 'list-item')).toBe(4)
    expect(ctx.get(root.querySelector('#u'), 'list-item')).toBe(5)
  })
})

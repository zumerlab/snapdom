// Cutting a line to its ellipsis writes the live text for a moment, and a write to a text node
// moves every selection boundary in it to 0: a capture on a timer dropped what the user was
// selecting.
import { it, expect, afterEach, describe } from 'vitest'
import { snapdom } from '../src/index.js'
import { lineClampTree } from '../src/modules/lineClamp.js'
import { mount, unmount } from './helpers/paint.js'

const CUT = '<div style="width:80px;overflow:hidden;white-space:nowrap;text-overflow:ellipsis">some line that is long enough to be cut</div>'
const CLAMPED = '<div style="width:80px;overflow:hidden;display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:2">some line that is long enough to be cut twice over</div>'
const selected = () => { const s = getSelection(); return [s.anchorNode, s.anchorOffset, s.focusNode, s.focusOffset] }

describe('the selection survives a capture', () => {
  afterEach(() => { getSelection().removeAllRanges(); unmount() })

  it.each([['an ellipsis', CUT], ['a line clamp', CLAMPED]])('over %s, in the direction it was made', async (_, html) => {
    const text = mount(html).firstChild.firstChild
    getSelection().setBaseAndExtent(text, 30, text, 5)
    await snapdom(text.parentNode, { burst: false })
    expect(selected()).toEqual([text, 30, text, 5])
  })

  it('and so does a caret past the cut', async () => {
    const text = mount(CUT).firstChild.firstChild
    getSelection().collapse(text, 25)
    await snapdom(text.parentNode, { burst: false })
    expect(selected()).toEqual([text, 25, text, 25])
  })

  it('and one the page moved meanwhile stays where the page put it', () => {
    const host = mount(CUT + '<p>other</p>')
    const text = host.firstChild.firstChild, other = host.lastChild.firstChild
    getSelection().setBaseAndExtent(text, 2, text, 20)
    const undo = lineClampTree(host, null)
    getSelection().setBaseAndExtent(other, 1, other, 3)
    undo()
    expect(selected()).toEqual([other, 1, other, 3])
  })
})

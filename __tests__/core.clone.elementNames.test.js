// What a page may hold that a copy or an XML document may not.
import { it, expect, afterEach, describe } from 'vitest'
import { snapdom } from '../src/index.js'
import { mount, unmount, paint, svgText, isRed } from './helpers/paint.js'

describe('markup the capture has to rename, copy or scrub', () => {
  afterEach(unmount)

  it('renders a page with a colon in a tag name', async () => {
    const host = mount('<p style="margin:0;font:900 40px Arial">a<o:p style="color:red">MM</o:p></p>')
    expect((await paint(host)).box(isRed)).not.toBeNull()
  })

  it('does not run the constructor of a custom element', async () => {
    let built = 0
    customElements.define('sd-counted', class extends HTMLElement {
      constructor() { super(); built++ }
      connectedCallback() { this.style.color = 'red' }
    })
    const host = mount('<sd-counted style="display:block;font:900 40px Arial">MM</sd-counted><sd-counted>b</sd-counted>')
    built = 0
    expect((await paint(host)).box(isRed)).not.toBeNull()
    expect(built).toBe(0)
  })

  it('keeps a file input that holds a file', async () => {
    const host = mount('<form><input type="file"></form>')
    const files = new DataTransfer()
    files.items.add(new File(['a'], 'a.txt'))
    host.querySelector('input').files = files.files
    expect(await svgText(host)).toContain('type="file"')
  })

  it('renders when a CSS string holds a character XML forbids', async () => {
    const host = mount('<p style="color:red;font:900 40px Arial">MM</p>')
    host.firstChild.style.fontFamily = '"x\uFFFFy", Arial'
    expect((await paint(host)).box(isRed)).not.toBeNull()
  })

  it('says why when the captured element itself is left out', async () => {
    const host = mount('<p>a</p>')
    host.className = 'gone'
    await expect(snapdom(host, { exclude: ['.gone'], excludeMode: 'remove' })).rejects.toThrow(/left the captured element out/)
  })
})

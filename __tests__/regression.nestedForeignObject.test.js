// #577: HTML inside a <foreignObject> that sits in an <svg> that is itself inside a
// <foreignObject> (a chart legend inside a flow-diagram node) paints in the live page on all
// three engines, and the capture dropped it. Asserts on pixels: the markup alone proves nothing.
import { describe, it, expect, afterEach } from 'vitest'
import { snapdom } from '../src/index.js'

describe('nested foreignObject (#577)', () => {
  let host
  afterEach(() => host?.remove())

  it('paints the content of a foreignObject nested in another one', async () => {
    host = document.createElement('div')
    host.style.cssText = 'width:200px;height:120px;background:#fff'
    host.innerHTML = `
      <svg xmlns="http://www.w3.org/2000/svg" width="200" height="120" style="display:block">
        <foreignObject x="0" y="0" width="200" height="120">
          <div xmlns="http://www.w3.org/1999/xhtml" style="width:200px;height:120px">
            <svg xmlns="http://www.w3.org/2000/svg" width="200" height="120" style="display:block">
              <rect x="0" y="0" width="100" height="120" fill="rgb(0, 0, 255)"/>
              <foreignObject x="100" y="0" width="100" height="120">
                <div xmlns="http://www.w3.org/1999/xhtml" style="width:100px;height:120px;background:rgb(0, 128, 0)"></div>
              </foreignObject>
            </svg>
          </div>
        </foreignObject>
      </svg>`
    document.body.appendChild(host)
    const canvas = await (await snapdom(host, { dpr: 1, scale: 1, embedFonts: false })).toCanvas()
    const at = (x, y) => [...canvas.getContext('2d').getImageData(x, y, 1, 1).data]
    // The outer foreignObject's own content is the control: it painted before the fix too.
    expect(at(50, 60)).toEqual([0, 0, 255, 255])
    expect(at(150, 60)).toEqual([0, 128, 0, 255])
  })
})

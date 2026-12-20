import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { decodeAllToGray, ImageDecodeError } from '../../src/main/import/decodeImage'
import { importFormatOf } from '../../src/shared/importTypes'

const load = (n: string): Uint8Array => new Uint8Array(readFileSync(join(__dirname, '../fixtures/import', n)))
const dark = (g: { data: Uint8Array }): number => g.data.reduce((n, v) => n + (v < 128 ? 1 : 0), 0) / g.data.length

describe('decodeAllToGray', () => {
  const reference = decodeAllToGray(load('scan-sample.png')).pages[0]!

  it.each(['scan-sample.bmp', 'scan-sample.gif', 'scan-g4.tif'])('decodes %s to the size and the ink of the PNG', (name) => {
    const { pages, total } = decodeAllToGray(load(name))
    expect(total).toBe(1)
    expect(pages[0]!.width).toBe(reference.width)
    expect(pages[0]!.height).toBe(reference.height)
    // the same amount of dark ink (the 1-bit files were thresholded, so allow a margin)
    expect(Math.abs(dark(pages[0]!) - dark(reference))).toBeLessThan(0.03)
    expect(dark(pages[0]!)).toBeGreaterThan(0.01)
  })

  it('reads all pages of a TIFF, up to the limit, and tells how many there are', () => {
    expect(decodeAllToGray(load('scan-sample.tif'), 10)).toMatchObject({ total: 2, pages: [{ width: reference.width }, { width: reference.width }] })
    const one = decodeAllToGray(load('scan-sample.tif'), 1)
    expect(one.pages).toHaveLength(1)
    expect(one.total).toBe(2)
  })

  it('is recognised by extension', () => {
    for (const n of ['a.tif', 'a.TIFF', 'a.bmp', 'a.gif']) expect(importFormatOf(n)).toBe('image')
  })

  it('refuses broken and unsupported files and huge pictures', () => {
    expect(() => decodeAllToGray(new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]))).toThrow(ImageDecodeError)
    expect(() => decodeAllToGray(load('scan-sample.tif').subarray(0, 300))).toThrow(ImageDecodeError)
    expect(() => decodeAllToGray(load('scan-sample.bmp').subarray(0, 30))).toThrow(ImageDecodeError)
    const huge = Buffer.from(load('scan-sample.bmp'))
    huge.writeInt32LE(100000, 18)
    huge.writeInt32LE(100000, 22)
    expect(() => decodeAllToGray(huge)).toThrow(/too many pixels/)
  })
})

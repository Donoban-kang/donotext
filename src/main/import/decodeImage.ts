// Decodes a picture file (PNG, JPEG, TIFF, BMP, GIF) to 8-bit gray with pure-JS decoders, so the OCR can turn it
// (a photo of a document is often sideways) and the engine never has to open files itself.
// A TIFF may hold several pages (a scanner's multi-page file): every page is decoded.

import { decode as decodeBmp } from 'bmp-js'
import { GifReader } from 'omggif'
import jpeg from 'jpeg-js'
import { PNG } from 'pngjs'
import * as UTIF from 'utif2'
import { downscale, type Gray } from './pageBitmap'

export class ImageDecodeError extends Error {}

/** Refuse pictures with more pixels than this (a decoded 100 megapixel picture needs 400 MB). */
const MAX_PIXELS = 100_000_000
/** Same longest side as the pages of a scanned PDF (about 300 dpi for A4). */
export const OCR_MAX_SIDE = 3600

function rgbaToGray(width: number, height: number, rgba: ArrayLike<number>): Gray {
  const out = new Uint8Array(width * height)
  for (let i = 0, p = 0; i < out.length; i++, p += 4) {
    const lum = (rgba[p]! * 299 + rgba[p + 1]! * 587 + rgba[p + 2]! * 114) / 1000
    const a = rgba[p + 3]! / 255
    out[i] = lum * a + 255 * (1 - a) // transparent areas are paper-white
  }
  return { width, height, data: out }
}

/** Throws when a picture of this size would need too much memory to decode. */
function checkSize(width: number, height: number): void {
  if (!(width > 0) || !(height > 0) || width * height > MAX_PIXELS) throw new ImageDecodeError('too many pixels')
}

function tiffPages(buf: Buffer, maxPages: number): { pages: Gray[]; total: number } {
  const copy = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer
  // thumbnails ("reduced-resolution" images, flag 1 of NewSubfileType) are not pages
  const ifds = UTIF.decode(copy).filter((ifd) => (((ifd['t254'] as number[] | undefined)?.[0] ?? 0) & 1) === 0 && ifd['t256'] && ifd['t257'])
  const pages: Gray[] = []
  for (const ifd of ifds.slice(0, maxPages)) {
    checkSize((ifd['t256'] as number[])[0]!, (ifd['t257'] as number[])[0]!)
    UTIF.decodeImage(copy, ifd)
    pages.push(downscale(rgbaToGray(ifd.width, ifd.height, UTIF.toRGBA8(ifd)), OCR_MAX_SIDE))
    ifd.data = new Uint8Array(0) // let go of the page's pixels before the next one
  }
  return { pages, total: ifds.length }
}

/** Every page of a picture file (one for most formats), as gray, and how many pages the file has. */
export function decodeAllToGray(bytes: Uint8Array, maxPages = 1): { pages: Gray[]; total: number } {
  const buf = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  try {
    if (buf.length > 24 && buf.readUInt32BE(0) === 0x89504e47) {
      checkSize(buf.readUInt32BE(16), buf.readUInt32BE(20))
      const png = PNG.sync.read(buf)
      return { pages: [downscale(rgbaToGray(png.width, png.height, png.data), OCR_MAX_SIDE)], total: 1 }
    }
    if (buf.length > 4 && buf[0] === 0xff && buf[1] === 0xd8) {
      const img = jpeg.decode(buf, { useTArray: true, formatAsRGBA: true, maxResolutionInMP: MAX_PIXELS / 1_000_000, maxMemoryUsageInMB: 768 })
      return { pages: [downscale(rgbaToGray(img.width, img.height, img.data), OCR_MAX_SIDE)], total: 1 }
    }
    if (buf.length > 10 && buf.toString('latin1', 0, 4) === 'GIF8') {
      const gif = new GifReader(buf)
      checkSize(gif.width, gif.height)
      const rgba = new Uint8Array(gif.width * gif.height * 4)
      gif.decodeAndBlitFrameRGBA(0, rgba) // the first frame: an animation has no pages
      return { pages: [downscale(rgbaToGray(gif.width, gif.height, rgba), OCR_MAX_SIDE)], total: 1 }
    }
    if (buf.length > 26 && buf[0] === 0x42 && buf[1] === 0x4d) {
      checkSize(buf.readInt32LE(18), Math.abs(buf.readInt32LE(22)))
      const bmp = decodeBmp(buf)
      // bmp-js hands out the pixels as A, B, G, R (its alpha byte is not reliable: the picture is opaque)
      const out = new Uint8Array(bmp.width * bmp.height)
      for (let i = 0, p = 0; i < out.length; i++, p += 4) out[i] = (bmp.data[p + 3]! * 299 + bmp.data[p + 2]! * 587 + bmp.data[p + 1]! * 114) / 1000
      return { pages: [downscale({ width: bmp.width, height: bmp.height, data: out }, OCR_MAX_SIDE)], total: 1 }
    }
    if (buf.length > 8 && ((buf[0] === 0x49 && buf[1] === 0x49 && buf[2] === 0x2a && buf[3] === 0) || (buf[0] === 0x4d && buf[1] === 0x4d && buf[2] === 0 && buf[3] === 0x2a))) {
      const t = tiffPages(buf, maxPages)
      if (t.pages.length === 0) throw new ImageDecodeError('no image in the TIFF')
      return t
    }
    throw new ImageDecodeError('unsupported picture format')
  } catch (e) {
    if (e instanceof ImageDecodeError) throw e
    throw new ImageDecodeError(e instanceof Error ? e.message : 'unreadable picture')
  }
}

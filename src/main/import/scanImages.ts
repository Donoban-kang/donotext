// Small pictures of scanned pages, kept next to the OCR text so the user can check the text against the paper.

import { encode } from 'jpeg-js'
import type { ScanData } from '../../shared/importTypes'
import { downscale, type Gray } from './pageBitmap'

/** Longer side of a kept picture, in pixels. */
export const SCAN_MAX_SIDE = 1400
const SCAN_QUALITY = 70
/** All pictures of one document together (as characters of base64). Pages beyond this are shown without a picture. */
export const SCAN_MAX_TOTAL = 40 * 1024 * 1024

/** A gray page as a JPEG data URL. */
export function grayToJpegUrl(gray: Gray): string {
  const g = downscale(gray, SCAN_MAX_SIDE)
  const rgba = Buffer.alloc(g.width * g.height * 4)
  for (let i = 0; i < g.data.length; i++) {
    const v = g.data[i]!
    rgba[i * 4] = v
    rgba[i * 4 + 1] = v
    rgba[i * 4 + 2] = v
    rgba[i * 4 + 3] = 255
  }
  const jpg = encode({ data: rgba, width: g.width, height: g.height }, SCAN_QUALITY)
  return `data:image/jpeg;base64,${Buffer.from(jpg.data).toString('base64')}`
}

/** Collects page pictures and the pieces of Markdown they belong to. */
export class ScanCollector {
  private readonly images: string[] = []
  private readonly parts: number[] = []
  private total = 0

  /** Keeps a picture; returns its number, or -1 when the size limit is reached. */
  keep(gray: Gray): number {
    if (this.total >= SCAN_MAX_TOTAL) return -1
    const url = grayToJpegUrl(gray)
    this.total += url.length
    this.images.push(url)
    return this.images.length - 1
  }

  /** Records that the next piece of Markdown came from picture `image` (-1: none). */
  part(image: number): void {
    this.parts.push(image)
  }

  result(): ScanData | undefined {
    return this.images.length > 0 ? { images: this.images, parts: this.parts } : undefined
  }
}

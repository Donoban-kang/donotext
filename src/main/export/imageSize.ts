// Pixel size of a PNG, JPEG or GIF, read from its header (the Word export needs it to size a picture).

export type ImageKind = 'png' | 'jpg' | 'gif'

export interface ImageInfo {
  kind: ImageKind
  width: number
  height: number
}

export function imageInfo(b: Uint8Array): ImageInfo | null {
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength)
  if (b.length >= 24 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) {
    return { kind: 'png', width: v.getUint32(16), height: v.getUint32(20) }
  }
  if (b.length >= 10 && b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46) {
    return { kind: 'gif', width: v.getUint16(6, true), height: v.getUint16(8, true) }
  }
  if (b.length > 4 && b[0] === 0xff && b[1] === 0xd8) {
    let i = 2
    while (i + 9 < b.length) {
      if (b[i] !== 0xff) {
        i++
        continue
      }
      const marker = b[i + 1]!
      if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7) || marker === 0xff) {
        i += marker === 0xff ? 1 : 2
        continue
      }
      const len = v.getUint16(i + 2)
      // start-of-frame markers (not DHT, JPG, DAC) carry the size
      if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
        return { kind: 'jpg', height: v.getUint16(i + 5), width: v.getUint16(i + 7) }
      }
      i += 2 + len
    }
  }
  return null
}

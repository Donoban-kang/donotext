// Builds small HWP 5 files (an OLE compound file of record streams) for tests.

import { deflateRawSync } from 'node:zlib'
import * as CFB from 'cfb'

/** One record: tag, nesting level and payload. */
export function rec(tag: number, level: number, data: Buffer = Buffer.alloc(0)): Buffer {
  const head = Buffer.alloc(data.length >= 0xfff ? 8 : 4)
  const size = data.length >= 0xfff ? 0xfff : data.length
  head.writeUInt32LE((tag & 0x3ff) | ((level & 0x3ff) << 10) | (size << 20), 0)
  if (data.length >= 0xfff) head.writeUInt32LE(data.length, 4)
  return Buffer.concat([head, data])
}

const u16 = (n: number): Buffer => {
  const b = Buffer.alloc(2)
  b.writeUInt16LE(n)
  return b
}
const u32 = (n: number): Buffer => {
  const b = Buffer.alloc(4)
  b.writeUInt32LE(n >>> 0)
  return b
}

export const TAG = { charShape: 0x15, paraShape: 0x19, style: 0x1a, paraHeader: 0x42, paraText: 0x43, paraCharShape: 0x44, ctrl: 0x47, list: 0x48, table: 0x4d, eq: 0x58 }

export function styleRec(name: string, paraShape: number): Buffer {
  const n = Buffer.from(name, 'utf16le')
  return rec(TAG.style, 0, Buffer.concat([u16(name.length), n, u16(0), Buffer.alloc(2), u16(0x412), u16(paraShape), u16(0)]))
}
/** kind: 0 none, 1 outline, 2 number, 3 bullet */
export function paraShapeRec(kind = 0, level = 0, left = 0, numId = 0): Buffer {
  const d = Buffer.alloc(54)
  d.writeUInt32LE(((kind & 3) << 23) | ((level & 7) << 25), 0)
  d.writeInt32LE(left, 4)
  d.writeUInt16LE(numId, 30)
  return rec(TAG.paraShape, 0, d)
}
/** An automatic numbering: seven levels of [format code (0 digits, 1 circled, 8 Hangul syllables...), text]. */
export function numberingRec(levels: Array<[number, string]>, start = 1): Buffer {
  const parts: Buffer[] = []
  for (let l = 0; l < 7; l++) {
    const [format, text] = levels[l] ?? [0, `^${l + 1}.`]
    const head = Buffer.alloc(12)
    head.writeUInt32LE((format << 5) | 0xc, 0)
    parts.push(head, u16(text.length), Buffer.from(text, 'utf16le'))
  }
  parts.push(u16(start))
  return rec(0x17, 0, Buffer.concat(parts))
}

export function charShapeRec(bold: boolean): Buffer {
  const d = Buffer.alloc(72)
  d.writeUInt32LE(bold ? 2 : 0, 46)
  return rec(TAG.charShape, 0, d)
}

export interface ParaOpts {
  shape?: number
  style?: number
  /** [position, char shape id] pairs */
  runs?: Array<[number, number]>
  /** controls placed in the text (each takes one extended-control placeholder, in order) */
  ctrls?: Buffer[]
  level?: number
}

const ctrlHeader = (id: string, level: number, kids: Buffer[] = []): Buffer =>
  Buffer.concat([rec(TAG.ctrl, level, Buffer.concat([Buffer.from([...id].reverse().map((c) => c.charCodeAt(0))), Buffer.alloc(40)])), ...kids])

/** text may contain "\u0002" placeholders for the controls in `ctrls` (extended-control characters). */
export function para(text: string, o: ParaOpts = {}): Buffer {
  const level = o.level ?? 0
  const units: Buffer[] = []
  let placeholders = 0
  for (const ch of text) {
    if (ch === '\u0002') {
      // extended control: code + 14 bytes
      const b = Buffer.alloc(16)
      b.writeUInt16LE(11, 0)
      b.writeUInt16LE(11, 14)
      units.push(b)
      placeholders++
    } else if (ch === '\u0003' || ch === '\u0004') {
      // \u0003 starts a field (extended control, bound to a control), \u0004 ends it (inline)
      const code = ch === '\u0003' ? 3 : 4
      const b = Buffer.alloc(16)
      b.writeUInt16LE(code, 0)
      b.writeUInt16LE(code, 14)
      units.push(b)
    } else if (ch === '\t') {
      const b = Buffer.alloc(16)
      b.writeUInt16LE(9, 0)
      b.writeUInt16LE(9, 14)
      units.push(b)
    } else units.push(Buffer.from(ch, 'utf16le'))
  }
  units.push(u16(13))
  const body = Buffer.concat(units)
  const header = Buffer.alloc(22)
  header.writeUInt32LE(body.length / 2, 0)
  header.writeUInt16LE(o.shape ?? 0, 8)
  header[10] = o.style ?? 0
  const runs = o.runs ?? [[0, 0]]
  const csData = Buffer.concat(runs.flatMap(([p, id]) => [u32(p), u32(id)]))
  return Buffer.concat([
    rec(TAG.paraHeader, level, header),
    rec(TAG.paraText, level + 1, body),
    rec(TAG.paraCharShape, level + 1, csData),
    ...(o.ctrls ?? []),
    ...(placeholders === 0 ? [] : [])
  ])
}

/** A table: cells given as rows of text; every cell holds one paragraph. */
export function tableCtrl(rows: Array<Array<string | [string, ParaOpts]>>, level = 1): Buffer {
  const parts: Buffer[] = [rec(TAG.table, level + 1, Buffer.concat([u32(0), u16(rows.length), u16(rows[0]!.length), Buffer.alloc(20)]))]
  rows.forEach((row, r) =>
    row.forEach((text, c) => {
      const list = Buffer.alloc(34)
      list.writeUInt16LE(1, 0)
      list.writeUInt16LE(c, 8)
      list.writeUInt16LE(r, 10)
      list.writeUInt16LE(1, 12)
      list.writeUInt16LE(1, 14)
      const [t, o] = typeof text === 'string' ? [text, {}] : text
      parts.push(rec(TAG.list, level + 1, list), para(t, { ...o, level: level + 1 }))
    })
  )
  return ctrlHeader('tbl ', level, parts)
}

/** A hyperlink field control; `command` is the field command text as stored ("address;1;0;0;"). */
export function hyperlinkCtrl(command: string, level = 1): Buffer {
  const text = Buffer.from(command, 'utf16le')
  const len = Buffer.alloc(2)
  len.writeUInt16LE(command.length, 0)
  const data = Buffer.concat([Buffer.from('klh%', 'latin1'), Buffer.alloc(5), len, text])
  return rec(TAG.ctrl, level, data)
}

export function footnoteCtrl(text: string, level = 1): Buffer {
  const list = Buffer.alloc(34)
  list.writeUInt16LE(1, 0)
  return ctrlHeader('fn  ', level, [rec(TAG.list, level + 1, list), para(text, { level: level + 1 })])
}

export function equationCtrl(script: string, level = 1): Buffer {
  return ctrlHeader('eqed', level, [rec(TAG.eq, level + 1, Buffer.concat([u32(0), u16(script.length), Buffer.from(script, 'utf16le')]))])
}

export interface HwpOpts {
  docInfo?: Buffer[]
  sections: Buffer[][]
  compressed?: boolean
  flags?: number
  major?: number
}

export function makeHwp(o: HwpOpts): Uint8Array {
  const compressed = o.compressed ?? true
  const pack = (b: Buffer): Buffer => (compressed ? deflateRawSync(b) : b)
  const header = Buffer.alloc(256)
  header.write('HWP Document File', 0, 'latin1')
  header[35] = o.major ?? 5
  header.writeUInt32LE((compressed ? 1 : 0) | (o.flags ?? 0), 36)
  const cfb = CFB.utils.cfb_new()
  CFB.utils.cfb_add(cfb, '/FileHeader', header)
  CFB.utils.cfb_add(cfb, '/DocInfo', pack(Buffer.concat(o.docInfo ?? [])))
  o.sections.forEach((s, i) => CFB.utils.cfb_add(cfb, `/BodyText/Section${i}`, pack(Buffer.concat(s))))
  return new Uint8Array(CFB.write(cfb, { type: 'buffer' }) as Buffer)
}

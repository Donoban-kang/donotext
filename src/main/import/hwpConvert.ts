// Hancom Office HWP 5.x (the old binary format: an OLE compound file of record streams) -> Markdown:
// headings, lists, tables, bold, footnotes, text boxes and equations. Pictures are counted, not carried over.
// HWP 3.0 and earlier, and password-protected or distribution-only files, cannot be read.

import { inflateRawSync } from 'node:zlib'
import * as CFB from 'cfb'
import type { ImportWarning } from '../../shared/importTypes'
import { classifyParagraph, inlineMarkdown, Numbering, plainOf, render, tidy, type Block, type LevelDef, type ParaInfo, type Seg } from './hwpBlocks'
import { markdownStats } from './markdownStats'
import type { Converted } from './types'

/** A file protected by a password or made for distribution: its text cannot be read here. */
export class HwpEncryptedError extends Error {}
/** Not a HWP 5 file (an older HWP, or not a HWP at all). */
export class HwpFormatError extends Error {}

const MAX_STREAM_BYTES = 300 * 1024 * 1024
const MAX_TABLE_ROWS = 2000
const MAX_TABLE_COLS = 100
const MAX_DEPTH = 40

// record tags (HWPTAG_BEGIN = 0x10)
const TAG_STYLE = 0x1a
const TAG_PARA_SHAPE = 0x19
const TAG_CHAR_SHAPE = 0x15
const TAG_NUMBERING = 0x17
const TAG_PARA_HEADER = 0x42
const TAG_PARA_TEXT = 0x43
const TAG_PARA_CHAR_SHAPE = 0x44
const TAG_CTRL_HEADER = 0x47
const TAG_LIST_HEADER = 0x48
const TAG_PICTURE = 0x55
const TAG_EQEDIT = 0x58

interface Rec {
  tag: number
  data: Buffer
  kids: Rec[]
}

/** Splits a stream into records and nests them by level. */
function readRecords(buf: Buffer): Rec[] {
  const roots: Rec[] = []
  const stack: Array<{ level: number; rec: Rec }> = []
  let o = 0
  while (o + 4 <= buf.length) {
    const h = buf.readUInt32LE(o)
    o += 4
    const tag = h & 0x3ff
    const level = (h >>> 10) & 0x3ff
    let size = h >>> 20
    if (size === 0xfff) {
      if (o + 4 > buf.length) break
      size = buf.readUInt32LE(o)
      o += 4
    }
    if (o + size > buf.length) break
    const rec: Rec = { tag, data: buf.subarray(o, o + size), kids: [] }
    o += size
    while (stack.length && stack[stack.length - 1]!.level >= level) stack.pop()
    const parent = stack[stack.length - 1]
    if (parent) parent.rec.kids.push(rec)
    else roots.push(rec)
    stack.push({ level, rec })
  }
  return roots
}

interface DocInfo {
  /** paragraph shape id -> numbering kind, level and left margin */
  paras: ParaInfo[]
  styleNames: string[]
  /** style id -> paragraph shape id */
  styleShape: number[]
  /** character shape ids drawn bold */
  bold: Set<number>
  /** automatic numberings, by their (1-based) id */
  numberings: Map<number, LevelDef[]>
}

// how the numbers of a level look (bits 5-8 of its attributes)
const NUMBER_FORMATS = ['DIGIT', 'CIRCLED_DIGIT', 'ROMAN_CAPITAL', 'ROMAN_SMALL', 'LATIN_CAPITAL', 'LATIN_SMALL', 'CIRCLED_LATIN_CAPITAL', 'CIRCLED_LATIN_SMALL', 'HANGUL_SYLLABLE', 'CIRCLED_HANGUL_SYLLABLE', 'HANGUL_JAMO', 'CIRCLED_HANGUL_JAMO']

function parseNumbering(d: Buffer): LevelDef[] | null {
  const levels: LevelDef[] = []
  let o = 0
  for (let l = 0; l < 7; l++) {
    if (o + 14 > d.length) return null
    const attr = d.readUInt32LE(o)
    o += 12
    const n = d.readUInt16LE(o)
    if (o + 2 + n * 2 > d.length) return null
    levels.push({ format: NUMBER_FORMATS[(attr >>> 5) & 0xf] ?? 'DIGIT', text: d.subarray(o + 2, o + 2 + n * 2).toString('utf16le'), start: 1 })
    o += 2 + n * 2
  }
  // the start number of the first level, then (in newer files) one for every level
  if (o + 2 <= d.length) levels[0]!.start = d.readUInt16LE(o) || 1
  if (o + 2 + 28 <= d.length) for (let l = 0; l < 7; l++) levels[l]!.start = d.readUInt32LE(o + 2 + l * 4) || 1
  return levels
}

const HEAD_KINDS = ['NONE', 'OUTLINE', 'NUMBER', 'BULLET']

function parseDocInfo(roots: Rec[]): DocInfo {
  const info: DocInfo = { paras: [], styleNames: [], styleShape: [], bold: new Set(), numberings: new Map() }
  let numberingCount = 0
  let charShapes = 0
  for (const r of roots) {
    const d = r.data
    if (r.tag === TAG_PARA_SHAPE && d.length >= 16) {
      const a = d.readUInt32LE(0)
      const heading = HEAD_KINDS[(a >>> 23) & 3] ?? 'NONE'
      const numId = d.length >= 32 && (heading === 'OUTLINE' || heading === 'NUMBER') ? d.readUInt16LE(30) : 0
      info.paras.push({ heading, level: (a >>> 25) & 7, left: d.readInt32LE(4), numId })
    } else if (r.tag === TAG_STYLE && d.length >= 6) {
      const n = d.readUInt16LE(0)
      const name = d.subarray(2, 2 + n * 2).toString('utf16le')
      let o = 2 + n * 2
      if (o + 2 > d.length) continue
      o += 2 + d.readUInt16LE(o) * 2 // the English name
      info.styleNames.push(name)
      info.styleShape.push(o + 6 <= d.length ? d.readUInt16LE(o + 4) : 0)
    } else if (r.tag === TAG_NUMBERING) {
      const levels = parseNumbering(d)
      numberingCount++
      if (levels) info.numberings.set(numberingCount, levels)
    } else if (r.tag === TAG_CHAR_SHAPE) {
      // 7 font ids, 7 ratios, 7 spacings, 7 relative sizes, 7 offsets, base size: the attributes follow (bit 1 = bold)
      if (d.length >= 50 && (d.readUInt32LE(46) & 2) !== 0) info.bold.add(charShapes)
      charShapes++
    }
  }
  return info
}

function inflate(buf: Buffer, compressed: boolean): Buffer {
  return compressed ? inflateRawSync(buf, { maxOutputLength: MAX_STREAM_BYTES }) : buf
}

interface Ctx {
  doc: DocInfo
  numbering: Numbering
  /** The numbering of the section's outline (headings), which outline paragraph shapes use when they name none. */
  outlineId: number
  images: number
  notes: string[]
  depth: number
  /** Keep the paragraph's plain text (for table cells and notes), not its Markdown. */
  plain?: boolean
  /** Table cell: Markdown text (bold, links, note marks) kept inside the cell. */
  cell?: boolean
}

const ctrlIdOf = (r: Rec): string => (r.data.length >= 4 ? [r.data[3], r.data[2], r.data[1], r.data[0]].map((c) => String.fromCharCode(c!)).join('') : '')

function charShapeRuns(rec: Rec): Array<{ pos: number; id: number }> {
  const out: Array<{ pos: number; id: number }> = []
  const cs = rec.kids.find((k) => k.tag === TAG_PARA_CHAR_SHAPE)
  if (!cs) return out
  for (let o = 0; o + 8 <= cs.data.length; o += 8) out.push({ pos: cs.data.readUInt32LE(o), id: cs.data.readUInt32LE(o + 4) })
  return out
}

/** Handles the paragraphs of a list (body, table cell, text box, note) and appends their blocks to `out`. */
function handleParagraph(rec: Rec, out: Block[], ctx: Ctx): void {
  const header = rec.data
  const shapeId = header.length >= 10 ? header.readUInt16LE(8) : 0
  const styleId = header.length >= 11 ? header[10]! : 0
  const info: ParaInfo = ctx.doc.paras[shapeId] ?? { heading: 'NONE', level: 0, left: 0 }
  const styleName = ctx.doc.styleNames[styleId] ?? ''

  // numbered paragraphs are counted whether or not they have text, like the word processor does
  const numId = info.numId || (info.heading === 'OUTLINE' ? ctx.outlineId : 0)
  let label = numId ? ctx.numbering.next(numId, info.level) : null
  const ctrls = rec.kids.filter((k) => k.tag === TAG_CTRL_HEADER)
  const textRec = rec.kids.find((k) => k.tag === TAG_PARA_TEXT)
  const runs = charShapeRuns(rec)
  let segs: Seg[] = []
  const flush = (): void => {
    const clean = tidy(segs)
    segs = []
    if (plainOf(clean).trim() === '') return
    if (ctx.plain) {
      out.push({ kind: 'paragraph', md: (ctx.cell ? inlineMarkdown(clean) : plainOf(clean)).trim() })
      return
    }
    const block = classifyParagraph(clean, info, styleName, label)
    label = null // only the first piece of a paragraph that a table splits carries the number
    if (block) out.push(block)
  }

  const bold = (pos: number): boolean => {
    let id = -1
    for (const r of runs) {
      if (r.pos <= pos) id = r.id
      else break
    }
    return id >= 0 && ctx.doc.bold.has(id)
  }
  let href: string | undefined // while inside a hyperlink field
  const addText = (text: string, pos: number): void => {
    if (!text) return
    const b = bold(pos)
    const last = segs[segs.length - 1]
    if (last && !last.raw && !last.code && !!last.bold === b && last.href === href) last.text += text
    else segs.push(href ? { text, bold: b, href } : { text, bold: b })
  }

  if (textRec) {
    const d = textRec.data
    let ctrlIndex = 0
    let run = ''
    let runStart = 0
    const endRun = (): void => {
      addText(run, runStart)
      run = ''
    }
    for (let o = 0; o + 2 <= d.length; ) {
      const code = d.readUInt16LE(o)
      const pos = o / 2
      if (code >= 32) {
        // a change of character shape ends the run (bold starts and stops there)
        if (run !== '' && bold(pos) !== bold(runStart)) endRun()
        if (run === '') runStart = pos
        // private-use characters (old Hangul and the like) have no readable form
        if (code < 0xe000 || code > 0xf8ff) run += String.fromCharCode(code)
        o += 2
        continue
      }
      if ((code >= 1 && code <= 3) || code === 11 || code === 12 || (code >= 14 && code <= 18) || (code >= 21 && code <= 23)) {
        // an extended control: 16 bytes in the text, its content is in the paragraph's CTRL_HEADER
        endRun()
        const ctrl = ctrls[ctrlIndex++]
        o += 16
        if (ctrl && code === 3 && ctrlIdOf(ctrl) === '%hlk') href = hyperlinkOf(ctrl)
        else if (ctrl) handleControl(ctrl, segs, flush, out, ctx)
        continue
      }
      if (code === 9 || (code >= 4 && code <= 8) || code === 19 || code === 20) {
        // inline controls (tab and field marks): 16 bytes
        if (code === 4) {
          endRun() // the end of a field
          href = undefined
        }
        if (code === 9) run += ' '
        o += 16
        continue
      }
      if (code === 10 || code === 24 || code === 30 || code === 31) {
        if (run === '') runStart = pos
        run += code === 24 ? '-' : ' '
      }
      o += 2 // 0, 13 (paragraph end) and the rest carry no text
    }
    endRun()
  }
  flush()
}

/** Paragraphs that follow list headers: [LIST, PARA, PARA, LIST, PARA...] -> one group per list. */
function listGroups(nodes: Rec[]): Array<{ list: Rec; paras: Rec[] }> {
  const groups: Array<{ list: Rec; paras: Rec[] }> = []
  for (const n of nodes) {
    if (n.tag === TAG_LIST_HEADER) groups.push({ list: n, paras: [] })
    else if (n.tag === TAG_PARA_HEADER) groups[groups.length - 1]?.paras.push(n)
  }
  return groups
}

function paragraphsOfSubtree(rec: Rec, out: Block[], ctx: Ctx): void {
  for (const k of rec.kids) {
    if (k.tag === TAG_PARA_HEADER) handleParagraph(k, out, ctx)
    else if (k.kids.length) paragraphsOfSubtree(k, out, ctx)
  }
}

function countPictures(rec: Rec): number {
  let n = rec.tag === TAG_PICTURE ? 1 : 0
  for (const k of rec.kids) n += countPictures(k)
  return n
}

/**
 * The address of a hyperlink field. The field command is "address;1;0;0;" with ":" and ";" escaped by a backslash;
 * only web and mail addresses are kept. (From the format description; the sample files have no links.)
 */
function hyperlinkOf(ctrl: Rec): string | undefined {
  const d = ctrl.data
  if (d.length < 11) return undefined
  const n = d.readUInt16LE(9)
  if (n === 0 || 11 + n * 2 > d.length) return undefined
  const cmd = d.subarray(11, 11 + n * 2).toString('utf16le')
  const m = /^((?:\\.|[^;])*)/.exec(cmd)
  const url = (m?.[1] ?? '').replace(/\\(.)/g, '$1').trim()
  return /^(https?:\/\/|mailto:)[^\s<>()]+$/i.test(url) ? url : undefined
}

/** The text of a list's paragraphs on one line: plain, or (cell) Markdown that shares the document's notes. */
function plainOfList(paras: Rec[], ctx: Ctx, cell = false): string {
  const blocks: Block[] = []
  const inner: Ctx = { ...ctx, images: 0, notes: cell ? ctx.notes : [], depth: ctx.depth + 1, plain: true, cell }
  for (const p of paras) handleParagraph(p, blocks, inner)
  return blocks
    .map((b) => (b.kind === 'heading' ? b.text : b.kind === 'table' ? b.rows.flat().join(' ') : b.kind === 'paragraph' ? b.md : b.md))
    .join(' ')
    .trim()
}

function tableBlock(ctrl: Rec, out: Block[], ctx: Ctx): void {
  const grid: string[][] = []
  let cells = 0
  let lone: { list: Rec; paras: Rec[] } | null = null
  for (const g of listGroups(ctrl.kids)) {
    const d = g.list.data
    if (d.length < 16) continue
    cells++
    lone = g
    const col = Math.min(d.readUInt16LE(8), MAX_TABLE_COLS)
    const row = Math.min(d.readUInt16LE(10), MAX_TABLE_ROWS)
    ctx.images += g.paras.reduce((n, p) => n + countPictures(p), 0)
    ;(grid[row] ??= [])[col] = plainOfList(g.paras, ctx, true)
  }
  if (cells === 0) return
  if (cells === 1 && lone) {
    // a one-cell table is a box around text: its paragraphs are read as ordinary text
    for (const p of lone.paras) handleParagraph(p, out, ctx)
    return
  }
  const cols = Math.min(Math.max(...grid.map((r) => (r ? r.length : 0))), MAX_TABLE_COLS)
  const rows = Array.from({ length: grid.length }, (_, r) => Array.from({ length: cols }, (_, c) => grid[r]?.[c] ?? ''))
  const filled = rows.filter((r) => r.some((c) => c !== ''))
  const used = Array.from({ length: cols }, (_, c) => filled.some((r) => r[c] !== ''))
  const trimmed = filled.map((r) => r.filter((_, c) => used[c]))
  if (trimmed.length && trimmed[0]!.length) out.push({ kind: 'table', rows: trimmed, raw: true })
}

function handleControl(ctrl: Rec, segs: Seg[], flush: () => void, out: Block[], ctx: Ctx): void {
  if (ctx.depth > MAX_DEPTH) return
  const id = ctrlIdOf(ctrl)
  switch (id) {
    case 'tbl ':
      flush()
      tableBlock(ctrl, out, ctx)
      return
    case 'gso ':
      // drawings: text boxes read as paragraphs, pictures counted
      ctx.images += countPictures(ctrl)
      for (const g of listGroups(collectLists(ctrl))) {
        flush()
        for (const p of g.paras) handleParagraph(p, out, { ...ctx, depth: ctx.depth + 1 })
      }
      return
    case 'fn  ':
    case 'en  ': {
      if (ctx.plain && !ctx.cell) return // notes inside notes are left out
      const text = listGroups(ctrl.kids)
        .map((g) => plainOfList(g.paras, ctx))
        .join(' ')
        .trim()
      if (text) {
        ctx.notes.push(text)
        segs.push({ text: `[^${ctx.notes.length}]`, raw: true })
      }
      return
    }
    case 'eqed': {
      const eq = ctrl.kids.find((k) => k.tag === TAG_EQEDIT)
      if (eq && eq.data.length >= 6) {
        const n = eq.data.readUInt16LE(4)
        const script = eq.data.subarray(6, 6 + n * 2).toString('utf16le').trim()
        if (script) segs.push({ text: script, code: true })
      }
      return
    }
    default:
      // section/column definitions, headers, footers, page numbers, bookmarks...: no body text
      return
  }
}

/** The LIST records (with their following paragraphs) found anywhere under a drawing object, in order. */
function collectLists(rec: Rec): Rec[] {
  const out: Rec[] = []
  for (const k of rec.kids) {
    if (k.tag === TAG_LIST_HEADER || k.tag === TAG_PARA_HEADER) out.push(k)
    else out.push(...collectLists(k))
  }
  return out
}

export async function convertHwp(bytes: Uint8Array): Promise<Converted> {
  let cfb: CFB.CFB$Container
  try {
    cfb = CFB.read(Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength), { type: 'buffer' })
  } catch {
    throw new HwpFormatError('not an OLE file')
  }
  const stream = (path: string): Buffer | null => {
    const e = CFB.find(cfb, path)
    return e && e.content ? Buffer.from(e.content as Uint8Array) : null
  }

  const head = stream('/FileHeader')
  if (!head || head.length < 40 || !head.subarray(0, 17).toString('latin1').startsWith('HWP Document File')) throw new HwpFormatError('no HWP header')
  const major = head[35]!
  if (major < 5) throw new HwpFormatError('old HWP')
  const flags = head.readUInt32LE(36)
  const compressed = (flags & 1) !== 0
  if ((flags & 2) !== 0 || (flags & 4) !== 0) throw new HwpEncryptedError('encrypted')

  const docInfo = stream('/DocInfo')
  if (!docInfo) throw new HwpFormatError('no DocInfo')
  const doc = parseDocInfo(readRecords(inflate(docInfo, compressed)))

  const sections = cfb.FullPaths.map((p) => /\/BodyText\/Section(\d+)$/.exec(p))
    .filter((m): m is RegExpExecArray => m !== null)
    .map((m) => ({ n: Number(m[1]), path: m[0] }))
    .sort((a, b) => a.n - b.n)
  if (sections.length === 0) throw new HwpFormatError('no body')

  const ctx: Ctx = { doc, numbering: new Numbering(doc.numberings), outlineId: 0, images: 0, notes: [], depth: 0 }
  const blocks: Block[] = []
  for (const s of sections) {
    const data = stream(s.path)
    if (!data) continue
    const records = readRecords(inflate(data, compressed))
    // the section definition (in the first paragraph) names the numbering of the outline: its id is 18 bytes in
    const secd = records[0]?.kids.find((k) => k.tag === TAG_CTRL_HEADER && ctrlIdOf(k) === 'secd')
    if (secd && secd.data.length >= 20) ctx.outlineId = secd.data.readUInt16LE(18)
    for (const rec of records) if (rec.tag === TAG_PARA_HEADER) handleParagraph(rec, blocks, ctx)
  }

  const body = render(blocks, ctx.notes)
  const markdown = body ? `${body}\n` : ''
  const warnings: ImportWarning[] = []
  if (ctx.images > 0) warnings.push({ code: 'imagesSkipped', count: ctx.images })
  if (!markdown.trim()) warnings.push({ code: 'noText' })
  return { markdown, warnings, stats: markdownStats(markdown) }
}

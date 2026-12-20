// Hancom Office HWPX (OWPML, a zip of XML parts) -> Markdown: headings, lists, tables, bold, footnotes and text boxes.

import type { ImportWarning } from '../../shared/importTypes'
import { classifyParagraph, Numbering, render, tidy, plainOf, type Block, type LevelDef, type ParaInfo, type Seg } from './hwpBlocks'
import { escapeInline } from './markdownEscape'
import { markdownStats } from './markdownStats'
import { attr, child, childrenNamed, descend, descendAll, kids, parseXml, tagOf, textOf, type XNode } from './ooxml'
import type { Converted } from './types'
import { openOfficeZip } from './zipGuard'

/** A file protected by Hancom's encryption: the text cannot be read without the password. */
export class HwpxEncryptedError extends Error {}

const MAX_TABLE_ROWS = 2000
const MAX_TABLE_COLS = 100

interface Header {
  paras: Map<string, ParaInfo>
  styles: Map<string, string>
  bold: Set<string>
  numberings: Map<number, LevelDef[]>
}

interface Ctx {
  header: Header
  numbering: Numbering
  /** The numbering of the section's outline (headings), which outline paragraph shapes use when they name none. */
  outlineId: number
  images: number
  notes: string[]
}

function parseHeader(nodes: XNode[]): Header {
  const paras = new Map<string, ParaInfo>()
  for (const p of descendAll(nodes, 'hh:paraPr')) {
    const h = descend(kids(p), 'hh:heading')
    const left = descend(kids(p), 'hh:margin')
    const leftNode = left ? descend(kids(left), 'hc:left') : undefined
    paras.set(attr(p, 'id') ?? '', {
      heading: h ? (attr(h, 'type') ?? 'NONE').toUpperCase() : 'NONE',
      level: Number(h ? attr(h, 'level') : 0) || 0,
      left: Number(leftNode ? attr(leftNode, 'value') : 0) || 0,
      numId: h && ['OUTLINE', 'NUMBER'].includes((attr(h, 'type') ?? '').toUpperCase()) ? Number(attr(h, 'idRef')) || 0 : 0
    })
  }
  const styles = new Map<string, string>()
  for (const s of descendAll(nodes, 'hh:style')) styles.set(attr(s, 'id') ?? '', attr(s, 'name') ?? '')
  const bold = new Set<string>()
  for (const c of descendAll(nodes, 'hh:charPr')) if (child(c, 'hh:bold')) bold.add(attr(c, 'id') ?? '')
  // automatic numbering: the text around the number ("^1.") and its format, one definition per level
  const numberings = new Map<number, LevelDef[]>()
  for (const n of descendAll(nodes, 'hh:numbering')) {
    const levels: LevelDef[] = []
    for (const h of childrenNamed(n, 'hh:paraHead')) {
      const level = Number(attr(h, 'level')) - 1
      if (!(level >= 0 && level < 10)) continue
      levels[level] = { format: (attr(h, 'numFormat') ?? 'DIGIT').toUpperCase(), text: textOf(kids(h)), start: Number(attr(h, 'start')) || 1 }
    }
    for (let l = 0; l < levels.length; l++) levels[l] ??= { format: 'DIGIT', text: `^${l + 1}.`, start: 1 }
    if (levels.length) numberings.set(Number(attr(n, 'id')) || 0, levels)
  }
  return { paras, styles, bold, numberings }
}

/** The text of an `hp:t` element: plain text with tabs, line breaks and fixed spaces turned into spaces. */
function textOfT(t: XNode): string {
  let out = ''
  for (const k of kids(t)) {
    const tag = tagOf(k)
    if (tag === '#text') out += String(k['#text'] ?? '')
    else if (tag === 'hp:tab' || tag === 'hp:lineBreak' || tag === 'hp:nbSpace' || tag === 'hp:fwSpace') out += ' '
    else if (tag === 'hp:hyphen') out += '-'
  }
  return out
}

/** Plain text of a paragraph (also from tables and shapes inside it), words joined by single spaces. */
function plainOfParagraph(p: XNode): string {
  return descendAll(kids(p), 'hp:t').map(textOfT).join('').replace(/\s+/g, ' ').trim()
}

/** The `hp:subList` elements that hold a shape's text (a text box keeps its paragraphs in one). */
function findSubLists(nodes: XNode[], out: XNode[] = []): XNode[] {
  for (const n of nodes) {
    if (tagOf(n) === 'hp:subList') out.push(n)
    else findSubLists(kids(n), out)
  }
  return out
}

const paraInfoOf = (p: XNode, ctx: Ctx): ParaInfo => ctx.header.paras.get(attr(p, 'paraPrIDRef') ?? '') ?? { heading: 'NONE', level: 0, left: 0 }

function blockOfParagraph(p: XNode, segs: Seg[], ctx: Ctx, label: string | null): Block | null {
  const info = paraInfoOf(p, ctx)
  return classifyParagraph(segs, info, ctx.header.styles.get(attr(p, 'styleIDRef') ?? '') ?? '', label)
}

function cellParagraphs(tc: XNode): string[] {
  const list = child(tc, 'hp:subList')
  if (!list) return []
  return childrenNamed(list, 'hp:p')
    .map(plainOfParagraph)
    .filter(Boolean)
}

function tableBlock(tbl: XNode, out: Block[], ctx: Ctx): void {
  const grid: string[][] = []
  let cells = 0
  let lone: XNode | null = null
  let seq = 0
  for (const [r, tr] of childrenNamed(tbl, 'hp:tr').entries()) {
    seq = 0
    for (const tc of childrenNamed(tr, 'hp:tc')) {
      cells++
      lone = tc
      const addr = descend(kids(tc), 'hp:cellAddr')
      const row = Math.min(Number(addr ? attr(addr, 'rowAddr') : r) || r, MAX_TABLE_ROWS)
      const col = Math.min(Number(addr ? attr(addr, 'colAddr') : seq) || seq, MAX_TABLE_COLS)
      seq++
      ctx.images += descendAll(kids(tc), 'hp:pic').length
      ;(grid[row] ??= [])[col] = cellParagraphs(tc).join(' ')
    }
  }
  if (cells === 0) return
  if (cells === 1 && lone) {
    // a one-cell table is a box around text (a title frame, a note): its paragraphs are read as ordinary text
    const list = child(lone, 'hp:subList')
    if (list) handleSubList(list, out, ctx)
    return
  }
  const cols = Math.min(Math.max(...grid.map((r) => (r ? r.length : 0))), MAX_TABLE_COLS)
  const rows = Array.from({ length: grid.length }, (_, r) => Array.from({ length: cols }, (_, c) => grid[r]?.[c] ?? ''))
  const filled = rows.filter((r) => r.some((c) => c !== ''))
  const used = Array.from({ length: cols }, (_, c) => filled.some((r) => r[c] !== ''))
  const trimmed = filled.map((r) => r.filter((_, c) => used[c]))
  if (trimmed.length && trimmed[0]!.length) out.push({ kind: 'table', rows: trimmed })
}

function handleObject(node: XNode, bold: boolean, segs: Seg[], flush: () => void, out: Block[], ctx: Ctx): void {
  const tag = tagOf(node)
  if (tag === 'hp:t') segs.push({ text: textOfT(node), bold })
  else if (tag === 'hp:tbl') {
    flush()
    tableBlock(node, out, ctx)
  } else if (tag === 'hp:pic' || tag === 'hp:ole') ctx.images++
  else if (tag === 'hp:equation') {
    const script = textOf(descendAll(kids(node), 'hp:script')).trim()
    if (script) segs.push({ text: script, code: true })
  } else if (tag === 'hp:ctrl') {
    for (const c of kids(node)) {
      const t = tagOf(c)
      if (t !== 'hp:footNote' && t !== 'hp:endNote') continue
      const list = child(c, 'hp:subList')
      const text = list
        ? childrenNamed(list, 'hp:p')
            .map(plainOfParagraph)
            .filter(Boolean)
            .join(' ')
        : ''
      if (!text) continue
      ctx.notes.push(text)
      segs.push({ text: `[^${ctx.notes.length}]`, raw: true })
    }
  } else if (tag === 'hp:container') {
    for (const c of kids(node)) handleObject(c, bold, segs, flush, out, ctx)
  } else if (tag.startsWith('hp:') && tag !== 'hp:secPr' && tag !== 'hp:linesegarray') {
    // drawing objects (text boxes, shapes): the paragraphs they hold are body text
    const lists = findSubLists(kids(node))
    if (lists.length) {
      flush()
      for (const l of lists) handleSubList(l, out, ctx)
    }
  }
}

function handleParagraph(p: XNode, out: Block[], ctx: Ctx): void {
  let segs: Seg[] = []
  // numbered paragraphs are counted whether or not they have text, like the word processor does
  const info = paraInfoOf(p, ctx)
  const numId = info.numId || (info.heading === 'OUTLINE' ? ctx.outlineId : 0)
  let label = numId ? ctx.numbering.next(numId, info.level) : null
  const flush = (): void => {
    const b = blockOfParagraph(p, segs, ctx, label)
    if (b) label = null // only the first piece of a paragraph that a table splits carries the number
    segs = []
    if (b) out.push(b)
  }
  for (const run of childrenNamed(p, 'hp:run')) {
    const bold = ctx.header.bold.has(attr(run, 'charPrIDRef') ?? '')
    for (const k of kids(run)) handleObject(k, bold, segs, flush, out, ctx)
  }
  flush()
}

function handleSubList(list: XNode, out: Block[], ctx: Ctx): void {
  for (const p of childrenNamed(list, 'hp:p')) handleParagraph(p, out, ctx)
}

export async function convertHwpx(bytes: Uint8Array): Promise<Converted> {
  const zip = await openOfficeZip(bytes)
  const manifest = zip.file('META-INF/manifest.xml')
  if (manifest && /encryption-data/i.test(await manifest.async('string'))) throw new HwpxEncryptedError('encrypted')
  const read = async (path: string): Promise<XNode[] | null> => {
    const f = zip.file(path)
    return f ? parseXml(await f.async('string')) : null
  }

  // sections in reading order: the package's spine, or section0.xml, section1.xml... when it is missing
  const sectionPaths: string[] = []
  const hpf = await read('Contents/content.hpf')
  if (hpf) {
    const href = new Map<string, string>()
    for (const item of descendAll(hpf, 'opf:item')) href.set(attr(item, 'id') ?? '', attr(item, 'href') ?? '')
    for (const ref of descendAll(hpf, 'opf:itemref')) {
      const h = href.get(attr(ref, 'idref') ?? '')
      if (h && /section\d*\.xml$/i.test(h)) sectionPaths.push(h.startsWith('/') ? h.slice(1) : h)
    }
  }
  if (sectionPaths.length === 0) {
    const found = Object.keys(zip.files).filter((n) => /^Contents\/section\d+\.xml$/i.test(n))
    found.sort((a, b) => Number(/(\d+)\.xml$/i.exec(a)![1]) - Number(/(\d+)\.xml$/i.exec(b)![1]))
    sectionPaths.push(...found)
  }
  if (sectionPaths.length === 0) throw new Error('not a HWPX file')

  const header = parseHeader((await read('Contents/header.xml')) ?? [])
  const ctx: Ctx = { header, numbering: new Numbering(header.numberings), outlineId: 0, images: 0, notes: [] }
  const blocks: Block[] = []
  for (const path of sectionPaths) {
    const sec = await read(path)
    const root = sec?.find((n) => tagOf(n) === 'hs:sec')
    if (!root) continue
    const secPr = descendAll([root], 'hp:secPr')[0]
    if (secPr) ctx.outlineId = Number(attr(secPr, 'outlineShapeIDRef')) || 0
    for (const p of childrenNamed(root, 'hp:p')) handleParagraph(p, blocks, ctx)
  }

  const body = render(blocks, ctx.notes)
  const markdown = body ? `${body}\n` : ''
  const warnings: ImportWarning[] = []
  if (ctx.images > 0) warnings.push({ code: 'imagesSkipped', count: ctx.images })
  if (!markdown.trim()) warnings.push({ code: 'noText' })
  return { markdown, warnings, stats: markdownStats(markdown) }
}

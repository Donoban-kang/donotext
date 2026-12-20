// Hancom Office HWPX (OWPML, a zip of XML parts) -> Markdown: headings, lists, tables, bold, footnotes and text boxes.

import type { ImportWarning } from '../../shared/importTypes'
import { BULLET_CHARS, HEADING_STYLE, OUTLINE_STYLE, TITLE_STYLE } from './koreanData'
import { escapeInline, escapeLineStart } from './markdownEscape'
import { markdownStats } from './markdownStats'
import { attr, child, childrenNamed, descend, descendAll, kids, parseXml, tagOf, textOf, type XNode } from './ooxml'
import type { Converted } from './types'
import { openOfficeZip } from './zipGuard'

/** A file protected by Hancom's encryption: the text cannot be read without the password. */
export class HwpxEncryptedError extends Error {}

const MAX_TABLE_ROWS = 2000
const MAX_TABLE_COLS = 100
/** A paragraph in an outline style longer than this is body text, not a heading. */
const MAX_HEADING_CHARS = 80

const STYLE_HEADING_RE = new RegExp(String.raw`^(?:${OUTLINE_STYLE}|${HEADING_STYLE}|${TITLE_STYLE}|heading|title)\s*(\d{1,2})?$`, 'i')
const ORDERED_RE = /^(\d{1,2})\.\s+(?=\S)/
const BULLET_RE = new RegExp(String.raw`^([${BULLET_CHARS}*]|[-–—])\s*(?=\S)`)
const DASH_RE = /^[-–—]/

interface ParaInfo {
  /** NONE, OUTLINE (heading levels), NUMBER or BULLET: the automatic numbering of the paragraph shape. */
  heading: string
  level: number
  /** Left margin in HWP units (1/7200 inch): how far the paragraph is indented. */
  left: number
}

interface Header {
  paras: Map<string, ParaInfo>
  styles: Map<string, string>
  bold: Set<string>
}

interface Seg {
  text: string
  bold?: boolean
  code?: boolean
  raw?: boolean
}

type Block =
  | { kind: 'heading'; level: number; text: string }
  | { kind: 'paragraph'; md: string }
  | { kind: 'item'; key: number; level: number; ordered: number | null; md: string }
  | { kind: 'table'; rows: string[][] }

interface Ctx {
  header: Header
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
      left: Number(leftNode ? attr(leftNode, 'value') : 0) || 0
    })
  }
  const styles = new Map<string, string>()
  for (const s of descendAll(nodes, 'hh:style')) styles.set(attr(s, 'id') ?? '', attr(s, 'name') ?? '')
  const bold = new Set<string>()
  for (const c of descendAll(nodes, 'hh:charPr')) if (child(c, 'hh:bold')) bold.add(attr(c, 'id') ?? '')
  return { paras, styles, bold }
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

/** Joins runs of text: spaces collapse, and the ends are trimmed. */
function tidy(segs: Seg[]): Seg[] {
  const out: Seg[] = []
  for (const s of segs) {
    const text = s.raw || s.code ? s.text : s.text.replace(/\s+/g, ' ')
    if (text === '') continue
    const prev = out[out.length - 1]
    if (prev && !prev.raw && !prev.code && !s.raw && !s.code && !!prev.bold === !!s.bold) prev.text += text
    else out.push({ ...s, text })
  }
  // double spaces across segment borders
  for (let k = 1; k < out.length; k++) {
    if (out[k - 1]!.text.endsWith(' ') && out[k]!.text.startsWith(' ') && !out[k]!.raw) out[k]!.text = out[k]!.text.slice(1)
  }
  const kept = out.filter((s) => s.text !== '')
  if (kept.length) {
    const first = kept[0]!
    if (!first.raw && !first.code) first.text = first.text.trimStart()
    const last = kept[kept.length - 1]!
    if (!last.raw && !last.code) last.text = last.text.trimEnd()
  }
  return kept.filter((s) => s.text !== '')
}

const plainOf = (segs: Seg[]): string => segs.map((s) => s.text).join('')

/** Removes the first `n` characters (a list marker) from the text segments. */
function dropPrefix(segs: Seg[], n: number): Seg[] {
  const out: Seg[] = []
  let left = n
  for (const s of segs) {
    if (left <= 0) out.push(s)
    else if (s.text.length <= left) left -= s.text.length
    else {
      out.push({ ...s, text: s.text.slice(left) })
      left = 0
    }
  }
  return tidy(out)
}

function inlineMarkdown(segs: Seg[]): string {
  let out = ''
  for (const s of segs) {
    if (s.raw) out += s.text
    else if (s.code) out += `\`${s.text.replace(/`/g, "'")}\``
    else if (s.bold) {
      const m = /^(\s*)([\s\S]*?)(\s*)$/.exec(s.text)!
      out += m[2] ? `${m[1]}**${escapeInline(m[2])}**${m[3]}` : s.text
    } else out += escapeInline(s.text)
  }
  return out
}

function styleLevel(name: string): number | null {
  const m = STYLE_HEADING_RE.exec(name.trim())
  if (!m) return null
  return m[1] ? Number(m[1]) : 1
}

function blockOfParagraph(p: XNode, segs: Seg[], ctx: Ctx): Block | null {
  const clean = tidy(segs)
  const plain = plainOf(clean)
  if (plain.trim() === '') return null
  const info = ctx.header.paras.get(attr(p, 'paraPrIDRef') ?? '') ?? { heading: 'NONE', level: 0, left: 0 }
  const styleName = ctx.header.styles.get(attr(p, 'styleIDRef') ?? '') ?? ''

  // headings: a heading style, or an outline paragraph shape; long outline text is body text and becomes a list item
  const byStyle = styleLevel(styleName)
  const outline = info.heading === 'OUTLINE'
  const headingLevel = byStyle ?? (outline ? info.level + 1 : null)
  if (headingLevel !== null && plain.length <= MAX_HEADING_CHARS) {
    return { kind: 'heading', level: Math.min(headingLevel, 6), text: escapeInline(plain) }
  }
  if (outline && headingLevel !== null) {
    return { kind: 'item', key: info.left, level: info.level, ordered: null, md: inlineMarkdown(clean) }
  }
  if (info.heading === 'BULLET') return { kind: 'item', key: info.left, level: info.level, ordered: null, md: inlineMarkdown(clean) }
  if (info.heading === 'NUMBER') return { kind: 'item', key: info.left, level: info.level, ordered: 0, md: inlineMarkdown(clean) }

  // markers typed into the text
  const num = ORDERED_RE.exec(plain)
  if (num) return { kind: 'item', key: info.left, level: 0, ordered: Number(num[1]), md: inlineMarkdown(dropPrefix(clean, num[0].length)) }
  const bullet = BULLET_RE.exec(plain)
  if (bullet && !(bullet[1] === '*' && plain.startsWith('**'))) {
    const dash = DASH_RE.test(bullet[1]!)
    return { kind: 'item', key: info.left + (dash ? 1 : 0), level: 0, ordered: null, md: inlineMarkdown(dropPrefix(clean, bullet[0].length)) }
  }
  return { kind: 'paragraph', md: escapeLineStart(inlineMarkdown(clean)) }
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
  const flush = (): void => {
    const b = blockOfParagraph(p, segs, ctx)
    if (b) out.push(b)
    segs = []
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

function render(blocks: Block[], notes: string[]): string {
  // list levels: the more a paragraph is indented, the deeper it sits; a level never jumps more than one step
  for (let k = 0; k < blocks.length; ) {
    if (blocks[k]!.kind !== 'item') {
      k++
      continue
    }
    let end = k
    while (end < blocks.length && blocks[end]!.kind === 'item') end++
    const run = blocks.slice(k, end) as Array<Extract<Block, { kind: 'item' }>>
    const keys = [...new Set(run.map((b) => b.key))].sort((a, b) => a - b)
    let prev = -1
    for (const b of run) {
      const rank = keys.indexOf(b.key)
      // equal margins: the automatic numbering level still tells nesting apart
      b.level = Math.min(keys.length > 1 ? rank : b.level, prev + 1)
      prev = b.level
    }
    k = end
  }

  const counters: number[] = []
  for (const b of blocks) {
    if (b.kind !== 'item') {
      counters.length = 0
      continue
    }
    counters.length = b.level + 1
    if (b.ordered === 0) b.ordered = counters[b.level] = (counters[b.level] ?? 0) + 1
    else counters[b.level] = b.ordered ?? 0
  }

  const out: string[] = []
  const markerWidths: number[] = []
  let prevKind: Block['kind'] | null = null
  let prevOrdered = false
  for (const b of blocks) {
    if (b.kind !== 'item') markerWidths.length = 0
    let piece: string
    switch (b.kind) {
      case 'heading':
        piece = `${'#'.repeat(b.level)} ${b.text}`
        break
      case 'paragraph':
        piece = b.md
        break
      case 'item': {
        // a nested item is indented to its parent's content offset ("1. " is 3 wide, "- " is 2)
        const marker = b.ordered !== null ? `${b.ordered}. ` : '- '
        const indent = ' '.repeat(markerWidths.slice(0, b.level).reduce((n, w) => n + w, 0))
        markerWidths.length = b.level + 1
        markerWidths[b.level] = marker.length
        piece = `${indent}${marker}${b.md}`
        break
      }
      case 'table': {
        const cols = Math.max(...b.rows.map((r) => r.length))
        const cell = (s: string | undefined): string => escapeInline(s ?? '') || ' '
        const row = (r: string[]): string => `| ${Array.from({ length: cols }, (_, k) => cell(r[k])).join(' | ')} |`
        const [head, ...rest] = b.rows
        piece = [row(head!), `| ${Array.from({ length: cols }, () => '---').join(' | ')} |`, ...rest.map(row)].join('\n')
        break
      }
    }
    // a bullet list and a numbered list next to each other stay two lists
    const switched = b.kind === 'item' && b.level === 0 && prevKind === 'item' && prevOrdered !== (b.ordered !== null)
    out.push(b.kind === 'item' && prevKind === 'item' && !switched ? piece : `\n${piece}`)
    prevKind = b.kind
    if (b.kind === 'item' && b.level === 0) prevOrdered = b.ordered !== null
  }
  if (notes.length) out.push('', ...notes.map((n, k) => `[^${k + 1}]: ${escapeInline(n)}`))
  return out.join('\n').replace(/^\n+/, '').replace(/\n{3,}/g, '\n\n').trimEnd()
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

  const ctx: Ctx = { header: parseHeader((await read('Contents/header.xml')) ?? []), images: 0, notes: [] }
  const blocks: Block[] = []
  for (const path of sectionPaths) {
    const sec = await read(path)
    const root = sec?.find((n) => tagOf(n) === 'hs:sec')
    if (!root) continue
    for (const p of childrenNamed(root, 'hp:p')) handleParagraph(p, blocks, ctx)
  }

  const body = render(blocks, ctx.notes)
  const markdown = body ? `${body}\n` : ''
  const warnings: ImportWarning[] = []
  if (ctx.images > 0) warnings.push({ code: 'imagesSkipped', count: ctx.images })
  if (!markdown.trim()) warnings.push({ code: 'noText' })
  return { markdown, warnings, stats: markdownStats(markdown) }
}

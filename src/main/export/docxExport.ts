// Markdown -> Word (.docx): headings, paragraphs with bold/italic/strike/code/highlight/links, nested lists, task lists,
// tables, code blocks, quotes, rules and pictures. Only plain Word features are used, so the file opens anywhere.

import {
  AlignmentType,
  BorderStyle,
  Document,
  ExternalHyperlink,
  Footer,
  HeadingLevel,
  ImageRun,
  LevelFormat,
  Packer,
  PageNumber,
  Paragraph,
  ShadingType,
  Table,
  TableCell,
  TableRow,
  TextRun,
  WidthType
} from 'docx'
import { marked, type Token, type Tokens } from 'marked'
import { WORD_KOREAN_FONT } from '../import/koreanData'
import { imageInfo } from './imageSize'

export interface DocxOptions {
  title: string
  /** Loads a picture named in the document (a path as written in the Markdown); null when it cannot be read. */
  readImage(href: string): Promise<Uint8Array | null>
}

const FONT = { ascii: 'Calibri', hAnsi: 'Calibri', eastAsia: WORD_KOREAN_FONT }
const MONO = { ascii: 'Consolas', hAnsi: 'Consolas', eastAsia: WORD_KOREAN_FONT }
const BODY_SIZE = 22 // half-points: 11 pt
const MAX_PICTURE_PX = 600
const MAX_LIST_DEPTH = 6
const PAGE_TEXT_WIDTH = 9638 // twips between the margins of an A4 page with 2 cm margins
const MAX_LEVELS = 9
const LEFT_STEP = 480 // twips each list or quote level moves to the right

type Style = { bold?: boolean; italics?: boolean; strike?: boolean; code?: boolean; highlight?: boolean; link?: boolean }
type Inline = TextRun | ExternalHyperlink | ImageRun
type Block = Paragraph | Table
type Pictures = Map<string, Uint8Array>

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: '\u00a0' }

/** The lexer leaves HTML entities in text as they were typed. */
function decode(s: string): string {
  return s.replace(/&(?:#x([0-9a-f]+)|#(\d+)|([a-z]+));/gi, (m, hex: string | undefined, dec: string | undefined, name: string | undefined) => {
    if (name) return ENTITIES[name.toLowerCase()] ?? m
    const code = hex ? Number.parseInt(hex, 16) : Number(dec)
    return Number.isInteger(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : m
  })
}

function run(text: string, style: Style): TextRun {
  return new TextRun({
    text,
    bold: style.bold,
    italics: style.italics,
    strike: style.strike,
    font: style.code ? MONO : undefined,
    highlight: style.highlight ? 'yellow' : undefined,
    color: style.link ? '0563C1' : undefined,
    underline: style.link ? {} : undefined,
    shading: style.code ? { type: ShadingType.CLEAR, fill: 'EDEDED', color: 'auto' } : undefined
  })
}

/** Text with ==highlight== marks split into runs. */
function textRuns(text: string, style: Style): TextRun[] {
  const out: TextRun[] = []
  let last = 0
  for (const m of text.matchAll(/==(?=\S)([^=\n]+?)==/g)) {
    if (m.index > last) out.push(run(text.slice(last, m.index), style))
    out.push(run(m[1]!, { ...style, highlight: true }))
    last = m.index + m[0].length
  }
  if (last < text.length) out.push(run(text.slice(last), style))
  return out
}

const SAFE_LINK = /^(https?:|mailto:)/i

function pictureRun(href: string, alt: string, pictures: Pictures): Inline[] {
  const bytes = pictures.get(href)
  const info = bytes ? imageInfo(bytes) : null
  if (!bytes || !info || info.width < 1 || info.height < 1) return alt ? [run(`[${alt}]`, { italics: true })] : []
  const scale = Math.min(1, MAX_PICTURE_PX / info.width)
  return [
    new ImageRun({
      type: info.kind,
      data: bytes,
      transformation: { width: Math.max(1, Math.round(info.width * scale)), height: Math.max(1, Math.round(info.height * scale)) },
      altText: { title: alt, description: alt, name: alt || 'image' }
    })
  ]
}

function inline(tokens: Token[] | undefined, style: Style, pictures: Pictures): Inline[] {
  const out: Inline[] = []
  for (const t of tokens ?? []) {
    switch (t.type) {
      case 'text': {
        const tt = t as Tokens.Text
        if (tt.tokens?.length) out.push(...inline(tt.tokens, style, pictures))
        else out.push(...textRuns(decode(tt.text), style))
        break
      }
      case 'escape':
        out.push(run(decode((t as Tokens.Escape).text), style))
        break
      case 'strong':
        out.push(...inline((t as Tokens.Strong).tokens, { ...style, bold: true }, pictures))
        break
      case 'em':
        out.push(...inline((t as Tokens.Em).tokens, { ...style, italics: true }, pictures))
        break
      case 'del':
        out.push(...inline((t as Tokens.Del).tokens, { ...style, strike: true }, pictures))
        break
      case 'codespan':
        out.push(run(decode((t as Tokens.Codespan).text), { ...style, code: true }))
        break
      case 'br':
        out.push(new TextRun({ break: 1 }))
        break
      case 'link': {
        const l = t as Tokens.Link
        const kids = inline(l.tokens, SAFE_LINK.test(l.href) ? { ...style, link: true } : style, pictures)
        if (SAFE_LINK.test(l.href)) {
          const texts = kids.filter((k): k is TextRun => k instanceof TextRun)
          out.push(new ExternalHyperlink({ link: l.href, children: texts.length ? texts : [run(l.href, { ...style, link: true })] }))
        } else out.push(...kids)
        break
      }
      case 'image': {
        const im = t as Tokens.Image
        out.push(...pictureRun(im.href, decode(im.text), pictures))
        break
      }
      case 'html': {
        // raw HTML is not carried over, only the text between its tags
        const text = decode((t as Tokens.HTML).text.replace(/<[^>]*>/g, ''))
        if (text.trim()) out.push(run(text, style))
        break
      }
      default: {
        const raw = (t as { raw?: string }).raw
        if (raw) out.push(...textRuns(decode(raw), style))
      }
    }
  }
  return out
}

interface Build {
  pictures: Pictures
  /** Numbering references of the numbered lists (each list restarts at its own number). */
  ordered: Array<{ reference: string; start: number }>
}

function listBlocks(list: Tokens.List, depth: number, quote: number, b: Build): Block[] {
  const out: Block[] = []
  const level = Math.min(depth, MAX_LIST_DEPTH)
  let reference = 'bullet'
  if (list.ordered) {
    reference = `ordered-${b.ordered.length}`
    b.ordered.push({ reference, start: typeof list.start === 'number' ? list.start : 1 })
  }
  for (const item of list.items) {
    let first = true
    const prefix = item.task ? [run(item.checked ? '☑ ' : '☐ ', {})] : []
    for (const tk of item.tokens) {
      if (tk.type === 'checkbox' || tk.type === 'space') continue
      if (tk.type === 'text' || tk.type === 'paragraph') {
        const kids = [...(first ? prefix : []), ...inline((tk as Tokens.Text).tokens ?? [tk], {}, b.pictures)]
        out.push(
          new Paragraph({
            children: kids,
            numbering: first && !item.task ? { reference, level } : undefined,
            indent: first && !item.task ? undefined : item.task && first ? { left: LEFT_STEP * (level + 1 + quote), hanging: 300 } : { left: LEFT_STEP * (level + 1 + quote) },
            border: bar(quote),
            spacing: { after: 60 }
          })
        )
        first = false
      } else if (tk.type === 'list') out.push(...listBlocks(tk as Tokens.List, depth + 1, quote, b))
      else out.push(...blocks([tk], quote + level + 1, b))
    }
  }
  return out
}

/** A grey bar on the left of quoted text. */
const bar = (quote: number): { left: { style: typeof BorderStyle.SINGLE; size: number; color: string; space: number } } | undefined =>
  quote > 0 ? { left: { style: BorderStyle.SINGLE, size: 12, color: 'AAAAAA', space: 8 } } : undefined

function codeBlock(text: string, quote: number): Paragraph[] {
  const lines = decode(text.replace(/\t/g, '    ')).replace(/\n$/, '').split('\n')
  return lines.map(
    (line, k) =>
      new Paragraph({
        children: [new TextRun({ text: line, font: MONO, size: 20 })],
        shading: { type: ShadingType.CLEAR, fill: 'F4F4F4', color: 'auto' },
        indent: { left: LEFT_STEP * quote },
        border: bar(quote),
        spacing: { before: k === 0 ? 120 : 0, after: k === lines.length - 1 ? 120 : 0, line: 260 }
      })
  )
}

const ALIGN: Record<string, (typeof AlignmentType)[keyof typeof AlignmentType]> = {
  left: AlignmentType.LEFT,
  center: AlignmentType.CENTER,
  right: AlignmentType.RIGHT
}

function tableBlock(t: Tokens.Table, b: Build): Table {
  const cell = (c: Tokens.TableCell, header: boolean): TableCell =>
    new TableCell({
      children: [
        new Paragraph({
          children: inline(c.tokens, header ? { bold: true } : {}, b.pictures),
          alignment: c.align ? ALIGN[c.align] : undefined,
          spacing: { before: 40, after: 40 }
        })
      ],
      shading: header ? { type: ShadingType.CLEAR, fill: 'EDEDED', color: 'auto' } : undefined,
      margins: { left: 100, right: 100 }
    })
  const cols = Math.max(t.header.length, ...t.rows.map((r) => r.length))
  // column widths follow how much text each column holds, within limits
  const weight = Array.from({ length: cols }, (_, c) =>
    Math.min(40, Math.max(6, ...[t.header[c], ...t.rows.map((r) => r[c])].map((x) => (x ? decode(x.text).length : 0))))
  )
  const sum = weight.reduce((x, y) => x + y, 0)
  const widths = weight.map((w) => Math.floor((w / sum) * PAGE_TEXT_WIDTH))
  const row = (cells: Tokens.TableCell[], header: boolean): TableRow =>
    new TableRow({
      tableHeader: header,
      cantSplit: true,
      children: Array.from({ length: cols }, (_, c) => cell(cells[c] ?? ({ text: '', tokens: [], header, align: null } as Tokens.TableCell), header))
    })
  return new Table({
    width: { size: PAGE_TEXT_WIDTH, type: WidthType.DXA },
    columnWidths: widths,
    rows: [row(t.header, true), ...t.rows.map((r) => row(r, false))]
  })
}

const HEADINGS = [HeadingLevel.HEADING_1, HeadingLevel.HEADING_2, HeadingLevel.HEADING_3, HeadingLevel.HEADING_4, HeadingLevel.HEADING_5, HeadingLevel.HEADING_6]

function blocks(tokens: Token[], quote: number, b: Build): Block[] {
  const out: Block[] = []
  for (const t of tokens) {
    switch (t.type) {
      case 'heading': {
        const h = t as Tokens.Heading
        out.push(new Paragraph({ heading: HEADINGS[Math.min(h.depth, 6) - 1], children: inline(h.tokens, {}, b.pictures), indent: { left: LEFT_STEP * quote }, border: bar(quote) }))
        break
      }
      case 'paragraph':
      case 'text':
        out.push(new Paragraph({ children: inline((t as Tokens.Paragraph).tokens ?? [t], {}, b.pictures), indent: { left: LEFT_STEP * quote }, border: bar(quote), spacing: { after: 120 } }))
        break
      case 'list':
        out.push(...listBlocks(t as Tokens.List, 0, quote, b))
        break
      case 'table':
        out.push(tableBlock(t as Tokens.Table, b), new Paragraph({ spacing: { after: 80 } }))
        break
      case 'code':
        out.push(...codeBlock((t as Tokens.Code).text, quote))
        break
      case 'blockquote':
        out.push(...blocks((t as Tokens.Blockquote).tokens, quote + 1, b))
        break
      case 'hr':
        out.push(new Paragraph({ border: { bottom: { style: BorderStyle.SINGLE, size: 6, color: '999999', space: 1 } }, spacing: { after: 160 } }))
        break
      case 'html': {
        const text = decode((t as Tokens.HTML).text.replace(/<[^>]*>/g, '')).trim()
        if (text) out.push(new Paragraph({ children: [run(text, {})], indent: { left: LEFT_STEP * quote }, border: bar(quote) }))
        break
      }
      default:
        break
    }
  }
  return out
}

function collectImages(tokens: Token[] | undefined, out: Set<string>): void {
  for (const t of tokens ?? []) {
    if (t.type === 'image') out.add((t as Tokens.Image).href)
    const kids = (t as { tokens?: Token[] }).tokens
    if (kids) collectImages(kids, out)
    const items = (t as Tokens.List).items
    if (Array.isArray(items)) for (const it of items) collectImages(it.tokens, out)
    const tb = t as Tokens.Table
    if (Array.isArray(tb.header)) {
      for (const c of tb.header) collectImages(c.tokens, out)
      for (const r of tb.rows) for (const c of r) collectImages(c.tokens, out)
    }
  }
}

const BULLETS = ['•', '◦', '▪']
const ORDERED_FORMATS = [LevelFormat.DECIMAL, LevelFormat.LOWER_LETTER, LevelFormat.LOWER_ROMAN]

function levels(kind: 'bullet' | 'ordered', start = 1): Array<Record<string, unknown>> {
  return Array.from({ length: MAX_LEVELS }, (_, level) => ({
    level,
    format: kind === 'bullet' ? LevelFormat.BULLET : ORDERED_FORMATS[level % 3],
    text: kind === 'bullet' ? BULLETS[level % 3] : `%${level + 1}.`,
    alignment: AlignmentType.LEFT,
    start: level === 0 ? start : 1,
    style: { paragraph: { indent: { left: LEFT_STEP * (level + 1), hanging: 300 } } }
  }))
}

export async function markdownToDocx(markdown: string, opts: DocxOptions): Promise<Uint8Array> {
  const tokens = marked.lexer(markdown, { gfm: true })
  const hrefs = new Set<string>()
  collectImages(tokens, hrefs)
  const pictures: Pictures = new Map()
  for (const href of hrefs) {
    const bytes = await opts.readImage(href)
    if (bytes) pictures.set(href, bytes)
  }
  const build: Build = { pictures, ordered: [] }
  const children = blocks(tokens, 0, build)
  const doc = new Document({
    title: opts.title,
    creator: 'donotext',
    styles: {
      default: { document: { run: { font: FONT, size: BODY_SIZE } } },
      paragraphStyles: [1, 2, 3, 4, 5, 6].map((n) => ({
        id: `Heading${n}`,
        name: `heading ${n}`,
        basedOn: 'Normal',
        next: 'Normal',
        quickFormat: true,
        run: { bold: true, size: [36, 30, 26, 24, 22, 22][n - 1], font: FONT },
        paragraph: { spacing: { before: n === 1 ? 360 : 240, after: 120 }, keepNext: true, outlineLevel: n - 1 }
      }))
    },
    numbering: {
      config: [
        { reference: 'bullet', levels: levels('bullet') },
        ...build.ordered.map((o) => ({ reference: o.reference, levels: levels('ordered', o.start) }))
      ] as never
    },
    sections: [
      {
        properties: { page: { size: { width: 11906, height: 16838 }, margin: { top: 1134, bottom: 1134, left: 1134, right: 1134 } } },
        footers: {
          default: new Footer({ children: [new Paragraph({ alignment: AlignmentType.CENTER, children: [new TextRun({ children: [PageNumber.CURRENT], size: 18 })] })] })
        },
        children: children.length ? children : [new Paragraph({})]
      }
    ]
  })
  return new Uint8Array(await Packer.toBuffer(doc))
}


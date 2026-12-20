// Shared by the HWPX and the old binary HWP converters: text pieces -> headings, lists, paragraphs and tables, and
// the Markdown they are written as.

import { BULLET_CHARS, HEADING_STYLE, LETTER_BULLET_RE, OUTLINE_STYLE, TITLE_STYLE } from './koreanData'
import { escapeInline, escapeLineStart } from './markdownEscape'

/** A paragraph in an outline style longer than this is body text, not a heading. */
const MAX_HEADING_CHARS = 80

const STYLE_HEADING_RE = new RegExp(String.raw`^(?:${OUTLINE_STYLE}|${HEADING_STYLE}|${TITLE_STYLE}|heading|title)\s*(\d{1,2})?$`, 'i')
const ORDERED_RE = /^(\d{1,2})\.\s+(?=\S)/
const BULLET_RE = new RegExp(String.raw`^([${BULLET_CHARS}*]|[-–—])\s*(?=\S)`)
const DASH_RE = /^[-–—]/

export interface ParaInfo {
  /** NONE, OUTLINE (heading levels), NUMBER or BULLET: the automatic numbering of the paragraph shape. */
  heading: string
  level: number
  /** Left margin in HWP units (1/7200 inch): how far the paragraph is indented. */
  left: number
}


export interface Seg {
  text: string
  bold?: boolean
  code?: boolean
  raw?: boolean
}

export type Block =
  | { kind: 'heading'; level: number; text: string }
  | { kind: 'paragraph'; md: string }
  | { kind: 'item'; key: number; level: number; ordered: number | null; md: string }
  | { kind: 'table'; rows: string[][] }

/** Joins runs of text: spaces collapse, and the ends are trimmed. */
export function tidy(segs: Seg[]): Seg[] {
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

export const plainOf = (segs: Seg[]): string => segs.map((s) => s.text).join('')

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

export function styleLevel(name: string): number | null {
  const m = STYLE_HEADING_RE.exec(name.trim())
  if (!m) return null
  return m[1] ? Number(m[1]) : 1
}

/** Decides what a paragraph is: heading, list item (by its automatic numbering or a typed marker) or plain text. */
export function classifyParagraph(segs: Seg[], info: ParaInfo, styleName: string): Block | null {
  const clean = tidy(segs)
  const plain = plainOf(clean)
  if (plain.trim() === '') return null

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
  const letter = LETTER_BULLET_RE.exec(plain)
  if (letter) return { kind: 'item', key: info.left, level: 0, ordered: null, md: inlineMarkdown(dropPrefix(clean, letter[0].length)) }
  return { kind: 'paragraph', md: escapeLineStart(inlineMarkdown(clean)) }
}

export function render(blocks: Block[], notes: string[]): string {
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


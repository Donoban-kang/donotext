// Shared by the HWPX and the old binary HWP converters: text pieces -> headings, lists, paragraphs and tables, and
// the Markdown they are written as.

import { BULLET_CHARS, HANGUL_JAMO_LABELS, HANGUL_SYLLABLE_LABELS, HEADING_STYLE, LETTER_BULLET_RE, OUTLINE_STYLE, TITLE_STYLE } from './koreanData'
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
  /** The automatic numbering (list of formats) the paragraph shape points to; 0 or missing: none. */
  numId?: number
}


export interface Seg {
  text: string
  bold?: boolean
  code?: boolean
  raw?: boolean
  /** The text is a link to this address. */
  href?: string
}

export type Block =
  | { kind: 'heading'; level: number; text: string }
  | { kind: 'paragraph'; md: string }
  | { kind: 'item'; key: number; level: number; ordered: number | null; md: string }
  | { kind: 'table'; rows: string[][]; /** cells already hold Markdown */ raw?: boolean }

/** Joins runs of text: spaces collapse, and the ends are trimmed. */
export function tidy(segs: Seg[]): Seg[] {
  const out: Seg[] = []
  for (const s of segs) {
    const text = s.raw || s.code ? s.text : s.text.replace(/\s+/g, ' ')
    if (text === '') continue
    const prev = out[out.length - 1]
    if (prev && !prev.raw && !prev.code && !s.raw && !s.code && !!prev.bold === !!s.bold && prev.href === s.href) prev.text += text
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

export function inlineMarkdown(segs: Seg[]): string {
  let out = ''
  for (const s of segs) {
    if (s.raw) out += s.text
    else if (s.code) out += `\`${s.text.replace(/`/g, "'")}\``
    else if (s.href) out += `[${escapeInline(s.text)}](${s.href})`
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
export function classifyParagraph(segs: Seg[], info: ParaInfo, styleName: string, label: string | null = null): Block | null {
  const clean = tidy(segs)
  const plain = plainOf(clean)
  if (plain.trim() === '') return null

  // headings: a heading style, or an outline paragraph shape; long outline text is body text and becomes a list item
  const byStyle = styleLevel(styleName)
  const outline = info.heading === 'OUTLINE'
  const headingLevel = byStyle ?? (outline ? info.level + 1 : null)
  if (headingLevel !== null && plain.length <= MAX_HEADING_CHARS) {
    return { kind: 'heading', level: Math.min(headingLevel, 6), text: escapeInline(label ? `${label} ${plain}` : plain) }
  }
  // the automatic number of the paragraph ("가.", "1)", "(1)") is written into the text
  const labeled = label ? `${escapeInline(label)} ${inlineMarkdown(clean)}` : inlineMarkdown(clean)
  if (outline && headingLevel !== null) {
    return { kind: 'item', key: info.left, level: info.level, ordered: null, md: labeled }
  }
  if (info.heading === 'BULLET') return { kind: 'item', key: info.left, level: info.level, ordered: null, md: inlineMarkdown(clean) }
  if (info.heading === 'NUMBER') {
    // "1." style numbers stay a Markdown numbered list, with the real number; other styles keep their label as text
    const plainNumber = label ? /^(\d{1,2})\.$/.exec(label) : null
    if (plainNumber) return { kind: 'item', key: info.left, level: info.level, ordered: Number(plainNumber[1]), md: inlineMarkdown(clean) }
    return { kind: 'item', key: info.left, level: info.level, ordered: label ? null : 0, md: labeled }
  }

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
        const cell = (s: string | undefined): string => (b.raw ? (s ?? '').replace(/\n/g, ' ') : escapeInline(s ?? '')) || ' '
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


/** One level of an automatic numbering: how numbers look ("DIGIT"...), the text around them ("^1.") and the first number. */
export interface LevelDef {
  format: string
  text: string
  start: number
}

const ROMAN: Array<[number, string]> = [[1000, 'M'], [900, 'CM'], [500, 'D'], [400, 'CD'], [100, 'C'], [90, 'XC'], [50, 'L'], [40, 'XL'], [10, 'X'], [9, 'IX'], [5, 'V'], [4, 'IV'], [1, 'I']]

function latin(n: number, base: number): string {
  let out = ''
  for (let k = n; k > 0; k = Math.floor((k - 1) / 26)) out = String.fromCharCode(base + ((k - 1) % 26)) + out
  return out
}

/** A number written in one of the numbering formats of HWP/HWPX ("DIGIT", "HANGUL_SYLLABLE"...). */
export function formatNumber(format: string, n: number): string {
  if (n < 1) return String(n)
  switch (format) {
    case 'CIRCLED_DIGIT':
      return n <= 20 ? String.fromCharCode(0x2460 + n - 1) : String(n)
    case 'ROMAN_CAPITAL':
    case 'ROMAN_SMALL': {
      let rest = n
      let out = ''
      if (n >= 4000) return String(n)
      for (const [v, s] of ROMAN) while (rest >= v) ((out += s), (rest -= v))
      return format === 'ROMAN_SMALL' ? out.toLowerCase() : out
    }
    case 'LATIN_CAPITAL':
      return latin(n, 65)
    case 'LATIN_SMALL':
      return latin(n, 97)
    case 'HANGUL_SYLLABLE':
      return HANGUL_SYLLABLE_LABELS[(n - 1) % HANGUL_SYLLABLE_LABELS.length]!
    case 'HANGUL_JAMO':
      return HANGUL_JAMO_LABELS[(n - 1) % HANGUL_JAMO_LABELS.length]!
    case 'CIRCLED_HANGUL_SYLLABLE':
      return n <= 14 ? String.fromCodePoint(0x326e + n - 1) : String(n)
    case 'CIRCLED_HANGUL_JAMO':
      return n <= 14 ? String.fromCodePoint(0x3260 + n - 1) : String(n)
    default:
      return String(n)
  }
}

/** Counts automatic numbers the way the word processor does, so "가." and "1)" can be written into the text. */
export class Numbering {
  private readonly counters = new Map<number, Array<number | undefined>>()

  constructor(private readonly defs: Map<number, LevelDef[]>) {}

  /** The label of the next paragraph numbered by `id` at `level` (0-based), or null when there is no such numbering. */
  next(id: number, level: number): string | null {
    const levels = this.defs.get(id)
    if (!levels || levels.length === 0) return null
    const lv = Math.max(0, Math.min(level, levels.length - 1))
    let cur = this.counters.get(id)
    if (!cur) this.counters.set(id, (cur = []))
    cur[lv] = (cur[lv] ?? levels[lv]!.start - 1) + 1
    cur.length = lv + 1 // deeper levels start over
    const def = levels[lv]!
    return def.text.replace(/\^([1-7])/g, (_, d: string) => {
      const k = Number(d) - 1
      const own = levels[k]
      return own ? formatNumber(own.format, cur[k] ?? own.start) : ''
    })
  }
}

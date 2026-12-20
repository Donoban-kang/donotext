// Finds places in the open editor for the comparison panel: which scanned page the reader is at, and where the
// lines the OCR doubted (highlights) are. The WYSIWYG editor is read through its DOM; the source editor (which only
// draws the lines in view) through its CodeMirror document.

import { EditorView } from '@codemirror/view'
import type { Text } from '@codemirror/state'
import { activeEditorHandle } from '../editor/format'

/** What the panel needs from an editor. A "piece" is the stretch of text between two `---` rules (one scanned page). */
export interface ScanNav {
  doubtCount(): number
  /** The piece at the reading line (a little above the middle of the editor area). */
  pieceAtReading(): number
  /** The piece of the cursor, or null when the cursor is not in this editor. */
  pieceAtCursor(): number | null
  scrollToPiece(index: number): void
  /** Moves to the previous/next doubtful line; returns its index (or -1). `last` is the one visited before. */
  jumpToDoubt(dir: 1 | -1, last: number): number
}

export function activeNav(view: 'wysiwyg' | 'source' | null): ScanNav | null {
  if (view === 'wysiwyg') {
    const ed = activeEditor()
    return ed ? domNav(ed) : null
  }
  if (view === 'source') {
    const cm = activeEditorHandle()?.view
    return cm ? sourceNav(cm) : null
  }
  return null
}

function domNav(ed: HTMLElement): ScanNav {
  return {
    doubtCount: () => doubtedLines(ed).length,
    pieceAtReading() {
      const rect = ed.parentElement?.getBoundingClientRect()
      return pieceAt(ed, (rect?.top ?? 0) + (rect?.height ?? 0) * 0.4)
    },
    pieceAtCursor() {
      const sel = window.getSelection()
      return sel?.anchorNode && ed.contains(sel.anchorNode) ? pieceOfNode(ed, sel.anchorNode) : null
    },
    scrollToPiece: (i) => scrollToPiece(ed, i),
    jumpToDoubt: (dir, last) => jumpToDoubt(ed, dir, last)
  }
}

interface SourceMap {
  /** start offsets of the `---` rule lines */
  rules: number[]
  /** the highlighted `==...==` spans */
  marks: Array<[number, number]>
}

const maps = new WeakMap<Text, SourceMap>()
const RULE_LINE = /^-{3,}\s*$/
const FENCE_LINE = /^\s*(```|~~~)/
const MARK = /==(?=\S)(.+?)==/g

/** Finds the rules and highlights of a source document (code blocks are skipped). Cached per document version. */
function mapOf(doc: Text): SourceMap {
  const hit = maps.get(doc)
  if (hit) return hit
  const out: SourceMap = { rules: [], marks: [] }
  let fenced = false
  let prevBlank = true
  for (let n = 1; n <= doc.lines; n++) {
    const line = doc.line(n)
    if (FENCE_LINE.test(line.text)) fenced = !fenced
    else if (!fenced) {
      if (prevBlank && RULE_LINE.test(line.text)) out.rules.push(line.from)
      else for (const m of line.text.matchAll(MARK)) out.marks.push([line.from + m.index!, line.from + m.index! + m[0].length])
    }
    prevBlank = line.text.trim() === ''
  }
  maps.set(doc, out)
  return out
}

function sourceNav(view: EditorView): ScanNav {
  const piece = (pos: number): number => mapOf(view.state.doc).rules.filter((r) => r <= pos).length
  const readingPos = (): number => {
    const sc = view.scrollDOM
    return view.elementAtHeight(sc.scrollTop + sc.clientHeight * 0.4).from
  }
  return {
    doubtCount: () => mapOf(view.state.doc).marks.length,
    pieceAtReading: () => piece(readingPos()),
    pieceAtCursor: () => (view.hasFocus ? piece(view.state.selection.main.head) : null),
    scrollToPiece(i) {
      const rules = mapOf(view.state.doc).rules
      const pos = i <= 0 ? 0 : (rules[i - 1] ?? 0)
      view.dispatch({ effects: EditorView.scrollIntoView(pos, { y: 'start', yMargin: 8 }) })
    },
    jumpToDoubt(dir, last) {
      const marks = mapOf(view.state.doc).marks
      if (marks.length === 0) return -1
      let i: number
      if (last >= 0 && last < marks.length) i = (last + dir + marks.length) % marks.length
      else {
        // relative to the top of the editor area, like the WYSIWYG editor
        const here = view.elementAtHeight(view.scrollDOM.scrollTop + 4).from
        const after = marks.findIndex(([from]) => from > here)
        i = dir === 1 ? (after < 0 ? 0 : after) : after <= 0 ? marks.length - 1 : after - 1
      }
      const [from, to] = marks[i]!
      view.dispatch({ selection: { anchor: from, head: to }, effects: EditorView.scrollIntoView(from, { y: 'center' }) })
      return i
    }
  }
}

export function activeEditor(): HTMLElement | null {
  return document.querySelector<HTMLElement>('.dn-pane.active .dn-wysiwyg')
}

/** The nearest ancestor that scrolls. */
export function scrollerOf(el: HTMLElement): HTMLElement {
  for (let p = el.parentElement; p; p = p.parentElement) {
    const o = getComputedStyle(p).overflowY
    if (o === 'auto' || o === 'scroll') return p
  }
  return el
}

/** Number of rules (`---`) above a viewport position: the index of the piece of Markdown shown there. */
export function pieceAt(editor: HTMLElement, y: number): number {
  let n = 0
  for (const hr of editor.querySelectorAll('hr')) {
    if (hr.getBoundingClientRect().top <= y) n++
    else break
  }
  return n
}

/** Piece index of a node (counting the rules before it in document order). */
export function pieceOfNode(editor: HTMLElement, node: Node): number {
  let n = 0
  for (const hr of editor.querySelectorAll('hr')) {
    if (hr.compareDocumentPosition(node) & Node.DOCUMENT_POSITION_FOLLOWING) n++
    else break
  }
  return n
}

/** Scrolls so piece `index` starts at the top of the editor area. */
export function scrollToPiece(editor: HTMLElement, index: number): void {
  const scroller = scrollerOf(editor)
  const hrs = editor.querySelectorAll('hr')
  const target = index <= 0 ? null : hrs[index - 1]
  if (!target) {
    scroller.scrollTo({ top: 0, behavior: 'smooth' })
    return
  }
  const delta = target.getBoundingClientRect().top - scroller.getBoundingClientRect().top
  scroller.scrollTo({ top: scroller.scrollTop + delta - 8, behavior: 'smooth' })
}

export const doubtedLines = (editor: HTMLElement): HTMLElement[] => [...editor.querySelectorAll<HTMLElement>('mark')]

/** Moves to the previous/next doubtful line relative to the top of the editor area; returns its index or -1. */
export function jumpToDoubt(editor: HTMLElement, dir: 1 | -1, lastIndex: number): number {
  const marks = doubtedLines(editor)
  if (marks.length === 0) return -1
  let i: number
  if (lastIndex >= 0 && lastIndex < marks.length) i = (lastIndex + dir + marks.length) % marks.length
  else {
    const top = scrollerOf(editor).getBoundingClientRect().top + 8
    const after = marks.findIndex((m) => m.getBoundingClientRect().top > top + 4)
    i = dir === 1 ? (after < 0 ? 0 : after) : after <= 0 ? marks.length - 1 : after - 1
  }
  const m = marks[i]!
  m.scrollIntoView({ block: 'center', behavior: 'smooth' })
  const sel = window.getSelection()
  if (sel) {
    const r = document.createRange()
    r.selectNodeContents(m)
    sel.removeAllRanges()
    sel.addRange(r)
  }
  return i
}

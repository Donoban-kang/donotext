// Finds places in the open WYSIWYG editor for the comparison panel: which scanned page the reader is at, and
// where the lines the OCR doubted (highlights) are. Works on the editor's DOM, so it needs no editor internals.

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

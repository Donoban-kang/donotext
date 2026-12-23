import type { Node as PMNode } from '@tiptap/pm/model'
import { Plugin, PluginKey } from '@tiptap/pm/state'
import { Decoration, DecorationSet } from '@tiptap/pm/view'
import { t } from '../../app/i18n'
import { cachedMermaid, MERMAID_MAX_CHARS, renderMermaid, type MermaidResult } from './mermaidRender'

const DEBOUNCE_MS = 350

function show(box: HTMLElement, r: MermaidResult): void {
  box.classList.remove('dn-mermaid-pending')
  if (r.ok) {
    const img = document.createElement('img')
    img.src = r.src
    img.width = r.width
    img.height = r.height
    img.alt = t('mermaidAlt')
    img.draggable = false
    box.replaceChildren(img)
  } else {
    box.classList.add('dn-mermaid-error')
    box.textContent = r.reason === 'tooLong' ? t('mermaidTooLong', { max: String(MERMAID_MAX_CHARS) }) : t('mermaidError', { reason: r.reason })
  }
}

function widgetFor(source: string): HTMLElement {
  const box = document.createElement('div')
  box.className = 'dn-mermaid'
  box.contentEditable = 'false'
  box.dataset.testid = 'mermaid-preview'
  const hit = cachedMermaid(source)
  if (hit) {
    show(box, hit)
    return box
  }
  box.classList.add('dn-mermaid-pending')
  box.textContent = t('mermaidDrawing')
  // wait until typing pauses, and stop if the widget is replaced meanwhile
  const timer = window.setTimeout(() => {
    void renderMermaid(source).then((r) => {
      if (!box.dataset.gone) show(box, r)
    })
  }, DEBOUNCE_MS)
  ;(box as HTMLElement & { destroy?: () => void }).destroy = () => {
    window.clearTimeout(timer)
    box.dataset.gone = '1'
  }
  return box
}

const isMermaid = (node: PMNode): boolean => node.type.name === 'codeBlock' && String(node.attrs.language ?? '').toLowerCase() === 'mermaid'

/** Shows the drawn diagram under every ```mermaid code block; the code itself stays editable text. */
export const mermaidPreview = new Plugin({
  key: new PluginKey('donotextMermaid'),
  props: {
    decorations(state) {
      const decos: Decoration[] = []
      state.doc.descendants((node, pos) => {
        if (isMermaid(node) && node.textContent.trim()) {
          const source = node.textContent
          decos.push(
            Decoration.widget(pos + node.nodeSize, () => widgetFor(source), {
              key: `mermaid:${source}`,
              side: -1,
              ignoreSelection: true,
              destroy: (dom) => (dom as HTMLElement & { destroy?: () => void }).destroy?.()
            })
          )
        }
        return node.type.name !== 'codeBlock'
      })
      return DecorationSet.create(state.doc, decos)
    }
  }
})

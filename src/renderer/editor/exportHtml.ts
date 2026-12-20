import DOMPurify from 'dompurify'
import { markdownToHtml } from './markdown/codec'
import { renderLatex } from './markdown/math'
import { renderMermaid, type MermaidResult } from './markdown/mermaidRender'

const escapeText = (s: string): string =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

const CSP = "default-src 'none'; img-src data: http: https: file:; style-src 'unsafe-inline'"

const STYLE = `
body{margin:0;font:16px/1.7 system-ui,-apple-system,"Segoe UI","Noto Sans KR",sans-serif;color:#222;background:#fff}
main{max-width:860px;margin:0 auto;padding:32px 24px}
h1,h2,h3,h4{line-height:1.3}
pre{background:#f4f4f4;padding:12px 14px;border-radius:6px;overflow:auto}
code{background:#f0f0f0;padding:1px 4px;border-radius:4px}
pre code{background:none;padding:0}
table{border-collapse:collapse;margin:12px 0}
th,td{border:1px solid #bbb;padding:4px 10px}
blockquote{border-left:3px solid #bbb;margin-left:0;padding-left:14px;color:#555}
img{max-width:100%}
ul[data-type="taskList"]{list-style:none;padding-left:4px}
math[display="block"]{display:block;text-align:center;margin:12px 0}
@page{size:A4;margin:18mm 16mm 20mm;@bottom-center{content:counter(page) " / " counter(pages);font:9pt system-ui,"Noto Sans KR",sans-serif;color:#777}}
@media print{main{max-width:none;padding:0}}
`

const purify = DOMPurify(window)
// Task-list checkboxes are the only form control that may stay, and they are read-only.
purify.addHook('afterSanitizeAttributes', (node) => {
  if (node.tagName !== 'INPUT') return
  if (node.getAttribute('type') === 'checkbox') node.setAttribute('disabled', '')
  else node.remove()
})

const BASE_CONFIG = { USE_PROFILES: { html: true, mathMl: true }, FORBID_TAGS: ['style', 'form', 'iframe', 'object', 'embed'] }

/** The diagram texts of a document's ```mermaid blocks, as the export reads them. */
function mermaidSourcesOf(html: string): string[] {
  const doc = new DOMParser().parseFromString(html, 'text/html')
  return Array.from(doc.querySelectorAll('pre > code.language-mermaid')).map((c) => c.textContent ?? '')
}

/** Draws the document's mermaid diagrams ahead of an export (drawing is asynchronous, building the page is not). */
export async function prepareDiagrams(markdown: string): Promise<Map<string, MermaidResult>> {
  const out = new Map<string, MermaidResult>()
  if (!/```\s*mermaid|~~~\s*mermaid/i.test(markdown)) return out
  for (const source of mermaidSourcesOf(markdownToHtml(markdown))) {
    if (source.trim() && !out.has(source)) out.set(source, await renderMermaid(source))
  }
  return out
}

/** Complete, sanitized, script-free HTML document for a markdown source. */
export function buildExportHtml(markdown: string, title: string, diagrams?: Map<string, MermaidResult>): string {
  // Pass 1: sanitize what the markdown produced (this removes anything hostile in raw HTML).
  const first = purify.sanitize(markdownToHtml(markdown), { ...BASE_CONFIG, ADD_ATTR: ['data-latex', 'data-math-inline', 'data-math-block'] })
  const doc = new DOMParser().parseFromString(`<body>${first}</body>`, 'text/html')

  // Raw HTML kept inert in the editor is rendered in the export, after sanitizing it on its own.
  for (const el of Array.from(doc.querySelectorAll('pre[data-raw-html],code[data-raw-html]'))) {
    el.outerHTML = purify.sanitize(el.textContent ?? '', BASE_CONFIG)
  }

  // Diagrams drawn ahead become pictures; a diagram that could not be drawn stays as its code.
  for (const code of Array.from(doc.querySelectorAll('pre > code.language-mermaid'))) {
    const drawn = diagrams?.get(code.textContent ?? '')
    if (!drawn?.ok) continue
    const img = doc.createElement('img')
    img.setAttribute('src', drawn.src)
    img.setAttribute('width', String(drawn.width))
    img.setAttribute('height', String(drawn.height))
    img.setAttribute('alt', 'Mermaid')
    img.setAttribute('style', 'max-width:100%;height:auto')
    const wrap = doc.createElement('p')
    wrap.setAttribute('style', 'text-align:center')
    wrap.appendChild(img)
    code.parentElement!.replaceWith(wrap)
  }

  // Formulas become MathML, which needs neither fonts nor scripts.
  for (const el of Array.from(doc.querySelectorAll('[data-math-inline],[data-math-block]'))) {
    const display = el.hasAttribute('data-math-block')
    const mathml = /<math[\s\S]*<\/math>/.exec(renderLatex(el.getAttribute('data-latex') ?? '', display, 'mathml'))
    if (mathml) el.outerHTML = mathml[0]
    else el.replaceWith(doc.createTextNode(el.getAttribute('data-latex') ?? ''))
  }

  // Pass 2: sanitize again, now including the generated MathML.
  const body = purify.sanitize(doc.body.innerHTML, BASE_CONFIG)

  return [
    '<!doctype html>',
    '<html lang="ko">',
    '<head>',
    '<meta charset="utf-8">',
    `<meta http-equiv="Content-Security-Policy" content="${CSP}">`,
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    `<title>${escapeText(title)}</title>`,
    `<style>${STYLE}</style>`,
    '</head>',
    `<body><main>${body}</main></body>`,
    '</html>'
  ].join('\n')
}

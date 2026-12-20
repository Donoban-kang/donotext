import { diffArrays } from 'diff'
import { t } from '../app/i18n'

const escapeText = (s: string): string =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

const CSP = "default-src 'none'; style-src 'unsafe-inline'"
/** Runs of unchanged lines longer than this are folded to this many lines of context on each side. */
const CONTEXT = 3
const MAX_LINES = 20000

const STYLE = `
body{margin:0;font:14px/1.6 system-ui,-apple-system,"Segoe UI","Noto Sans KR",sans-serif;color:#222;background:#fff}
main{max-width:1000px;margin:0 auto;padding:28px 24px}
h1{font-size:20px;margin:0 0 6px}
p.sum{margin:0 0 16px;color:#555}
table{border-collapse:collapse;width:100%;table-layout:fixed}
td{vertical-align:top;padding:0 8px;font:13px/1.55 ui-monospace,SFMono-Regular,Menlo,Consolas,"Noto Sans KR",monospace;white-space:pre-wrap;word-break:break-word}
td.n{width:42px;text-align:right;color:#888;user-select:none;padding:0 4px}
td.m{width:18px;text-align:center;color:#666;user-select:none;padding:0}
tr.add td{background:#e6f6e6}
tr.del td{background:#fbe9e9}
tr.add td.m{color:#1a7f1a;font-weight:700}
tr.del td.m{color:#b3261e;font-weight:700}
tr.fold td{background:#f1f3f5;color:#667;text-align:center;font-style:italic}
@page{size:A4;margin:16mm 14mm 18mm;@bottom-center{content:counter(page) " / " counter(pages);font:9pt system-ui,"Noto Sans KR",sans-serif;color:#777}}
@media print{main{max-width:none;padding:0}tr{break-inside:avoid}tr.add td,tr.del td,tr.fold td{-webkit-print-color-adjust:exact;print-color-adjust:exact}}
`

type Row = { kind: 'same' | 'add' | 'del'; a?: number; b?: number; text: string }

const linesOf = (text: string): string[] => {
  const lines = text.split('\n')
  if (lines[lines.length - 1] === '') lines.pop()
  return lines
}

/** A standalone, script-free report of the differences between two documents (line by line). */
export function buildDiffHtml(leftText: string, rightText: string, leftName: string, rightName: string): string {
  const left = linesOf(leftText).slice(0, MAX_LINES)
  const right = linesOf(rightText).slice(0, MAX_LINES)
  const rows: Row[] = []
  let a = 0
  let b = 0
  let added = 0
  let removed = 0
  for (const part of diffArrays(left, right)) {
    for (const text of part.value) {
      if (part.added) {
        rows.push({ kind: 'add', b: ++b, text })
        added++
      } else if (part.removed) {
        rows.push({ kind: 'del', a: ++a, text })
        removed++
      } else rows.push({ kind: 'same', a: ++a, b: ++b, text })
    }
  }

  // fold long unchanged stretches
  const keep = new Array<boolean>(rows.length).fill(false)
  rows.forEach((r, i) => {
    if (r.kind === 'same') return
    for (let k = Math.max(0, i - CONTEXT); k <= Math.min(rows.length - 1, i + CONTEXT); k++) keep[k] = true
  })
  const html: string[] = []
  for (let i = 0; i < rows.length; ) {
    if (keep[i]) {
      const r = rows[i]!
      const mark = r.kind === 'add' ? '+' : r.kind === 'del' ? '−' : ''
      html.push(
        `<tr class="${r.kind}"><td class="n">${r.a ?? ''}</td><td class="n">${r.b ?? ''}</td><td class="m">${mark}</td><td>${escapeText(r.text)}</td></tr>`
      )
      i++
      continue
    }
    let j = i
    while (j < rows.length && !keep[j]) j++
    html.push(`<tr class="fold"><td colspan="4">${escapeText(t('diffReportFolded', { count: String(j - i) }))}</td></tr>`)
    i = j
  }

  const title = t('diffReportTitle', { left: leftName, right: rightName })
  const summary = added === 0 && removed === 0 ? t('diffReportSame') : t('diffReportSummary', { added: String(added), removed: String(removed) })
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
    `<body><main><h1>${escapeText(title)}</h1><p class="sum">${escapeText(summary)}</p><table>${html.join('')}</table></main></body>`,
    '</html>'
  ].join('\n')
}

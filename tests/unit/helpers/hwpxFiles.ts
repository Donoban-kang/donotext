// Builds small HWPX files (zip of OWPML parts) in memory for converter tests. The structure follows files written
// by Hancom's own tools; tests/fixtures/import/real.hwpx is a file from a real writer.
import JSZip from 'jszip'

const NS =
  'xmlns:hp="http://www.hancom.co.kr/hwpml/2011/paragraph" xmlns:hs="http://www.hancom.co.kr/hwpml/2011/section" xmlns:hc="http://www.hancom.co.kr/hwpml/2011/core" xmlns:hh="http://www.hancom.co.kr/hwpml/2011/head" xmlns:opf="http://www.idpf.org/2007/opf/"'

export interface HwpxParaShape {
  id: number
  heading?: 'NONE' | 'OUTLINE' | 'NUMBER' | 'BULLET'
  level?: number
  left?: number
  /** The numbering this shape uses (idRef); 0: the section's outline numbering. */
  numId?: number
}

export interface HwpxNumbering {
  id: number
  /** [numFormat, text] per level */
  levels: Array<[string, string]>
}

export interface HwpxOptions {
  paraShapes?: HwpxParaShape[]
  numberings?: HwpxNumbering[]
  /** The outline numbering of the section (outlineShapeIDRef). */
  outlineId?: number
  styles?: Array<{ id: number; name: string; paraPr?: number }>
  boldChars?: number[]
  /** Section bodies (the XML inside `hs:sec`). Several entries make several section files. */
  sections: string[]
  encrypted?: boolean
  /** Leave out content.hpf so the sections are found by name. */
  noPackage?: boolean
  /** Write the section files in this order in the spine (default: 0, 1, 2...). */
  spine?: number[]
}

export const esc = (s: string): string => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

/** A paragraph of runs: strings are plain runs, [text, charPrId] are runs with a character shape. */
export function para(parts: Array<string | [string, number]> | string, attrs: { paraPr?: number; style?: number } = {}): string {
  const list = typeof parts === 'string' ? [parts] : parts
  const runs = list
    .map((p) => (typeof p === 'string' ? `<hp:run charPrIDRef="0"><hp:t>${esc(p)}</hp:t></hp:run>` : `<hp:run charPrIDRef="${p[1]}"><hp:t>${esc(p[0])}</hp:t></hp:run>`))
    .join('')
  return `<hp:p id="1" paraPrIDRef="${attrs.paraPr ?? 0}" styleIDRef="${attrs.style ?? 0}">${runs}</hp:p>`
}

export interface HwpxCell {
  text: string
  col: number
  row: number
  colSpan?: number
  rowSpan?: number
}

export function table(cells: HwpxCell[], rows: number, cols: number): string {
  const byRow = new Map<number, HwpxCell[]>()
  for (const c of cells) byRow.set(c.row, [...(byRow.get(c.row) ?? []), c])
  const trs = [...byRow.keys()]
    .sort((a, b) => a - b)
    .map(
      (r) =>
        `<hp:tr>${byRow
          .get(r)!
          .map(
            (c) =>
              `<hp:tc name="" header="0"><hp:subList id="" textDirection="HORIZONTAL" vertAlign="CENTER">${para(c.text)}</hp:subList><hp:cellAddr colAddr="${c.col}" rowAddr="${c.row}"/><hp:cellSpan colSpan="${c.colSpan ?? 1}" rowSpan="${c.rowSpan ?? 1}"/><hp:cellSz width="1000" height="500"/></hp:tc>`
          )
          .join('')}</hp:tr>`
    )
    .join('')
  return `<hp:p id="2" paraPrIDRef="0" styleIDRef="0"><hp:run charPrIDRef="0"><hp:tbl rowCnt="${rows}" colCnt="${cols}">${trs}</hp:tbl><hp:t/></hp:run></hp:p>`
}

export async function makeHwpx(opts: HwpxOptions): Promise<Uint8Array> {
  const zip = new JSZip()
  zip.file('mimetype', 'application/hwp+zip')
  zip.file('version.xml', '<?xml version="1.0" encoding="UTF-8"?><hv:HCFVersion xmlns:hv="http://www.hancom.co.kr/hwpml/2011/version" major="5" minor="1"/>')
  zip.file(
    'META-INF/manifest.xml',
    opts.encrypted
      ? '<?xml version="1.0"?><odf:manifest xmlns:odf="urn:oasis:names:tc:opendocument:xmlns:manifest:1.0"><odf:file-entry odf:full-path="Contents/section0.xml"><odf:encryption-data/></odf:file-entry></odf:manifest>'
      : '<?xml version="1.0"?><odf:manifest xmlns:odf="urn:oasis:names:tc:opendocument:xmlns:manifest:1.0"/>'
  )
  const shapes = (opts.paraShapes ?? [])
    .map(
      (s) =>
        `<hh:paraPr id="${s.id}"><hh:heading type="${s.heading ?? 'NONE'}" idRef="${s.numId ?? 0}" level="${s.level ?? 0}"/><hh:margin><hc:intent value="0" unit="HWPUNIT"/><hc:left value="${s.left ?? 0}" unit="HWPUNIT"/></hh:margin></hh:paraPr>`
    )
    .join('')
  const styles = (opts.styles ?? []).map((s) => `<hh:style id="${s.id}" type="PARA" name="${s.name}" paraPrIDRef="${s.paraPr ?? 0}" charPrIDRef="0"/>`).join('')
  const chars = ['<hh:charPr id="0"/>', ...(opts.boldChars ?? []).map((id) => `<hh:charPr id="${id}"><hh:bold/></hh:charPr>`)].join('')
  const numberings = (opts.numberings ?? [])
    .map((n) => `<hh:numbering id="${n.id}" start="0">${n.levels.map(([f, t], k) => `<hh:paraHead start="1" level="${k + 1}" numFormat="${f}">${t}</hh:paraHead>`).join('')}</hh:numbering>`)
    .join('')
  zip.file(
    'Contents/header.xml',
    `<?xml version="1.0" encoding="UTF-8"?><hh:head ${NS}><hh:refList><hh:numberings>${numberings}</hh:numberings><hh:charProperties>${chars}</hh:charProperties><hh:paraProperties>${shapes}</hh:paraProperties><hh:styles>${styles}</hh:styles></hh:refList></hh:head>`
  )
  opts.sections.forEach((body, k) => zip.file(`Contents/section${k}.xml`, `<?xml version="1.0" encoding="UTF-8"?><hs:sec ${NS}>${k === 0 && opts.outlineId ? `<hp:secPr outlineShapeIDRef="${opts.outlineId}"/>` : ''}${body}</hs:sec>`))
  if (!opts.noPackage) {
    const order = opts.spine ?? opts.sections.map((_, k) => k)
    const items = opts.sections.map((_, k) => `<opf:item id="section${k}" href="Contents/section${k}.xml" media-type="application/xml"/>`).join('')
    const refs = order.map((k) => `<opf:itemref idref="section${k}"/>`).join('')
    zip.file('Contents/content.hpf', `<?xml version="1.0" encoding="UTF-8"?><opf:package ${NS}><opf:manifest>${items}</opf:manifest><opf:spine>${refs}</opf:spine></opf:package>`)
  }
  return zip.generateAsync({ type: 'uint8array' })
}

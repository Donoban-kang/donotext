import { dirname, isAbsolute, resolve } from 'node:path'
import { markdownToDocx } from '../export/docxExport'
import { inlineLocalImages } from './exportImages'
import type { FsService } from './fsService'
import type { ImageService } from './imageService'

export interface ExportDeps {
  /** Shows a save dialog; resolves to the chosen path or null when cancelled. */
  showSaveDialog(opts: { defaultName: string; ext: 'html' | 'pdf' | 'docx' }): Promise<string | null>
  /** Renders a complete HTML document to PDF bytes. */
  renderPdf(html: string): Promise<Uint8Array>
  /** Shows the system print dialog for a complete HTML document; true when printed, false when cancelled. */
  printHtml(html: string): Promise<boolean>
}

function suggestedFileName(name: string, ext: string): string {
  const base = name.slice(Math.max(name.lastIndexOf('/'), name.lastIndexOf('\\')) + 1)
  const stem = base.replace(/\.[^.]*$/, '').replace(/[\\/:*?"<>|\u0000-\u001f]/g, '').trim()
  return `${stem || 'document'}.${ext}`
}

/** The PDF window must not reach the network: images may only come from the document itself (data URIs). */
const withoutRemoteImages = (html: string): string => html.replace(/img-src[^;"]*/i, 'img-src data:')

const MAX_DOCX_IMAGE_BYTES = 25 * 1024 * 1024

const withExtension = (path: string, ext: string): string => (path.toLowerCase().endsWith(`.${ext}`) ? path : `${path}.${ext}`)

export class ExportService {
  constructor(
    private readonly fs: FsService,
    private readonly images: ImageService,
    private readonly deps: ExportDeps
  ) {}

  async exportHtml(html: string, suggestedName: string, docPath: string | null): Promise<string | null> {
    const target = await this.chooseTarget(suggestedName, 'html', docPath)
    if (!target) return null
    const docDir = docPath ? dirname(resolve(docPath)) : null
    const standalone = await inlineLocalImages(html, docDir, (p) => this.images.read(p))
    await this.fs.writeFile(target, standalone, 'lf', false)
    return target
  }

  async exportPdf(html: string, suggestedName: string, docPath: string | null): Promise<string | null> {
    const target = await this.chooseTarget(suggestedName, 'pdf', docPath)
    if (!target) return null
    const docDir = docPath ? dirname(resolve(docPath)) : null
    const standalone = await inlineLocalImages(html, docDir, (p) => this.images.read(p))
    await this.fs.writeBinary(target, await this.deps.renderPdf(withoutRemoteImages(standalone)))
    return target
  }

  /** Writes the Markdown as a Word file. Pictures are read from the document's folder (or are data: URIs). */
  async exportDocx(markdown: string, suggestedName: string, docPath: string | null): Promise<string | null> {
    const target = await this.chooseTarget(suggestedName, 'docx', docPath)
    if (!target) return null
    const docDir = docPath ? dirname(resolve(docPath)) : null
    let used = 0
    const bytes = await markdownToDocx(markdown, {
      title: suggestedFileName(suggestedName, 'docx').replace(/\.docx$/, ''),
      readImage: async (href) => {
        if (/^data:image\/(png|jpe?g|gif);base64,/i.test(href)) return new Uint8Array(Buffer.from(href.slice(href.indexOf(',') + 1), 'base64'))
        if (/^(https?:|data:|#)/i.test(href)) return null
        let decoded = href
        try {
          decoded = decodeURI(href)
        } catch {
          // keep the text as written
        }
        const abs = isAbsolute(decoded) ? decoded : docDir ? resolve(docDir, decoded) : null
        const file = abs ? await this.images.read(abs) : null
        if (!file || used + file.bytes.length > MAX_DOCX_IMAGE_BYTES) return null
        used += file.bytes.length
        return file.bytes
      }
    })
    await this.fs.writeBinary(target, bytes)
    return target
  }

  async printDocument(html: string, docPath: string | null): Promise<boolean> {
    const docDir = docPath ? dirname(resolve(docPath)) : null
    const standalone = await inlineLocalImages(html, docDir, (p) => this.images.read(p))
    return this.deps.printHtml(withoutRemoteImages(standalone))
  }

  private async chooseTarget(name: string, ext: 'html' | 'pdf' | 'docx', docPath: string | null): Promise<string | null> {
    const chosen = await this.deps.showSaveDialog({ defaultName: suggestedFileName(name, ext), ext })
    if (!chosen) return null
    const finalPath = withExtension(chosen, ext)
    if (docPath) {
      const doc = resolve(docPath)
      if (resolve(chosen) === doc || resolve(finalPath) === doc) throw new Error('Cannot overwrite the source document')
    }
    this.fs.grant(finalPath)
    return finalPath
  }
}

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtemp, readFile, rm, stat, writeFile, mkdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ExportService } from '../../src/main/services/exportService'
import { FsService } from '../../src/main/services/fsService'
import { ImageService } from '../../src/main/services/imageService'

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3])
let dir: string
let fsvc: FsService
let target: string | null
const showSaveDialog = vi.fn(async (_o: { defaultName: string; ext: 'html' | 'pdf' | 'docx' }) => target)
const renderPdf = vi.fn(async (_html: string) => new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d]))
const printHtml = vi.fn(async (_html: string) => true)
let svc: ExportService

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'donotext-export-'))
  fsvc = new FsService()
  fsvc.grant(dir)
  svc = new ExportService(fsvc, new ImageService(fsvc), { showSaveDialog, renderPdf, printHtml })
  target = join(dir, 'out.html')
  showSaveDialog.mockClear()
  renderPdf.mockClear()
})
afterEach(async () => {
  await rm(dir, { recursive: true, force: true })
})

describe('exportHtml', () => {
  it('asks for a file name based on the document and writes the html', async () => {
    const path = await svc.exportHtml('<p>hi</p>', '메모', join(dir, '메모.md'))
    expect(showSaveDialog).toHaveBeenCalledWith({ defaultName: '메모.html', ext: 'html' })
    expect(path).toBe(target)
    expect(await readFile(target!, 'utf8')).toBe('<p>hi</p>')
  })
  it('returns null and writes nothing when the dialog is cancelled', async () => {
    target = null
    expect(await svc.exportHtml('<p>x</p>', 'a', null)).toBeNull()
    await expect(stat(join(dir, 'out.html'))).rejects.toThrow()
  })
  it('adds the extension when the user typed a bare name', async () => {
    target = join(dir, 'plain')
    expect(await svc.exportHtml('<p>x</p>', 'a', null)).toBe(join(dir, 'plain.html'))
    expect((await stat(join(dir, 'plain.html'))).isFile()).toBe(true)
  })
  it('never overwrites the source document', async () => {
    const doc = join(dir, 'note.md')
    await writeFile(doc, '# keep me')
    target = doc
    await expect(svc.exportHtml('<p>x</p>', 'note', doc)).rejects.toThrow()
    expect(await readFile(doc, 'utf8')).toBe('# keep me')
  })
  it('sanitizes the suggested file name', async () => {
    await svc.exportHtml('<p>x</p>', '../../evil/a:b?.md', null)
    const arg = showSaveDialog.mock.calls[0][0]
    expect(arg.defaultName).not.toMatch(/[\\/:*?"<>|]/)
    expect(arg.defaultName.endsWith('.html')).toBe(true)
  })
  it('embeds local images next to the document as data URIs', async () => {
    await mkdir(join(dir, 'assets'))
    await writeFile(join(dir, 'assets', 'a.png'), PNG)
    await svc.exportHtml('<img src="assets/a.png">', 'd', join(dir, 'd.md'))
    expect(await readFile(target!, 'utf8')).toMatch(/<img src="data:image\/png;base64,/)
  })
  it('does not embed files outside the opened locations', async () => {
    const outsideDir = await mkdtemp(join(tmpdir(), 'donotext-outside-'))
    await writeFile(join(outsideDir, 'secret.png'), PNG)
    const html = `<img src="${join(outsideDir, 'secret.png')}">`
    await svc.exportHtml(html, 'd', join(dir, 'd.md'))
    expect(await readFile(target!, 'utf8')).toBe(html)
    await rm(outsideDir, { recursive: true, force: true })
  })
})

describe('exportPdf and remote content', () => {
  const page = (csp: string): string => `<head><meta http-equiv="Content-Security-Policy" content="${csp}"></head><img src="https://example.com/a.png">`
  it('does not let the PDF renderer fetch remote images, keeps data URIs', async () => {
    target = join(dir, 'remote.pdf')
    await svc.exportPdf(page("default-src 'none'; img-src data: http: https: file:; style-src 'unsafe-inline'"), 'a', null)
    const rendered = renderPdf.mock.calls[0][0]
    expect(rendered).toContain("img-src data:;")
    expect(rendered).not.toMatch(/img-src[^;"]*(https?:|file:)/)
    expect(rendered).toContain("style-src 'unsafe-inline'")
  })
  it('leaves the saved HTML file\'s own policy alone', async () => {
    const html = page("default-src 'none'; img-src data: http: https: file:")
    await svc.exportHtml(html, 'a', null)
    expect(await readFile(target!, 'utf8')).toBe(html)
  })
})

describe('exportDocx', () => {
  it('asks for a .docx name, reads pictures next to the document and writes a zip', async () => {
    await mkdir(join(dir, 'assets'))
    // a PNG header with a 2x3 size, long enough to be measured
    await writeFile(join(dir, 'assets', 'a b.png'), new Uint8Array([...PNG, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 0, 2, 0, 0, 0, 3, 8, 6, 0, 0, 0]))
    const doc = join(dir, 'note.md')
    target = join(dir, 'out')
    const path = await svc.exportDocx('# 제목\n\n![그림](assets/a%20b.png)\n', 'note.md', doc)
    expect(path).toBe(join(dir, 'out.docx'))
    expect(showSaveDialog).toHaveBeenCalledWith({ defaultName: 'note.docx', ext: 'docx' })
    const bytes = await readFile(path!)
    expect([...bytes.subarray(0, 2)]).toEqual([0x50, 0x4b])
    const JSZip = (await import('jszip')).default
    const zip = await JSZip.loadAsync(bytes)
    expect(Object.keys(zip.files).some((n) => n.startsWith('word/media/'))).toBe(true)
  })
  it('does nothing when the dialog is cancelled and refuses to overwrite the source', async () => {
    target = null
    expect(await svc.exportDocx('x', 'a.md', null)).toBeNull()
    const doc = join(dir, 'x.docx')
    target = doc
    await expect(svc.exportDocx('x', 'x', doc)).rejects.toThrow()
  })
})

describe('printDocument', () => {
  it('prints without asking for a file and without remote images', async () => {
    printHtml.mockClear()
    const html = `<meta http-equiv="Content-Security-Policy" content="img-src data: https:"><p>x</p>`
    expect(await svc.printDocument(html, null)).toBe(true)
    expect(showSaveDialog).not.toHaveBeenCalled()
    expect(printHtml.mock.calls[0][0]).toContain('img-src data:')
    expect(printHtml.mock.calls[0][0]).not.toContain('https:')
  })
  it('passes on a cancelled dialog', async () => {
    printHtml.mockResolvedValueOnce(false)
    expect(await svc.printDocument('<p>x</p>', null)).toBe(false)
  })
})

describe('exportPdf', () => {
  it('renders the html to PDF bytes and writes them', async () => {
    target = join(dir, 'out.pdf')
    const path = await svc.exportPdf('<p>x</p>', 'a', null)
    expect(showSaveDialog).toHaveBeenCalledWith({ defaultName: 'a.pdf', ext: 'pdf' })
    expect(renderPdf).toHaveBeenCalledWith('<p>x</p>')
    expect(path).toBe(target)
    expect(new Uint8Array(await readFile(target)).slice(0, 4)).toEqual(new Uint8Array([0x25, 0x50, 0x44, 0x46]))
  })
  it('does not render anything when the dialog is cancelled', async () => {
    target = null
    expect(await svc.exportPdf('<p>x</p>', 'a', null)).toBeNull()
    expect(renderPdf).not.toHaveBeenCalled()
  })
  it('does not overwrite the source document', async () => {
    const doc = join(dir, 'x.pdf')
    await writeFile(doc, 'orig')
    target = doc
    await expect(svc.exportPdf('<p>x</p>', 'x', doc)).rejects.toThrow()
    expect(await readFile(doc, 'utf8')).toBe('orig')
  })
})

import JSZip from 'jszip'
import { describe, expect, it } from 'vitest'
import { convertDocx } from '../../src/main/import/docxConvert'
import { markdownToDocx } from '../../src/main/export/docxExport'
import { imageInfo } from '../../src/main/export/imageSize'

// a 2x3 PNG header and a 5x4 GIF header are enough for sizing
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 0, 2, 0, 0, 0, 3, 8, 6, 0, 0, 0])

const none = async (): Promise<Uint8Array | null> => null
const build = (md: string, readImage: (h: string) => Promise<Uint8Array | null> = none): Promise<Uint8Array> => markdownToDocx(md, { title: 't', readImage })
const xml = async (bytes: Uint8Array): Promise<string> => (await JSZip.loadAsync(bytes)).file('word/document.xml')!.async('string')
const back = async (md: string): Promise<string> => (await convertDocx(await build(md))).markdown

describe('markdownToDocx', () => {
  it('makes a valid package that Word-reading code opens again, keeping headings, text and emphasis', async () => {
    const out = await back('# 제목\n\n본문 **굵게** *기울임* `코드` & <b>x</b>\n\n## 소제목\n\n둘째 문단\n')
    expect(out).toContain('# 제목')
    expect(out).toContain('## 소제목')
    expect(out).toContain('**굵게**')
    expect(out).toContain('코드')
    expect(out).toContain('&')
    expect(out).toContain('둘째 문단')
  })

  it('writes nested bullet lists and numbered lists that start where the Markdown does', async () => {
    const out = await back('- 가\n  - 나\n    - 다\n- 라\n\n3. 셋\n4. 넷\n')
    expect(out).toMatch(/- 가\n\s+- 나\n\s+- 다\n- 라/)
    expect(out).toMatch(/1\. 셋\n2\. 넷|3\. 셋\n4\. 넷/)
    const doc = await build('3. 셋\n4. 넷\n')
    const numbering = await (await JSZip.loadAsync(doc)).file('word/numbering.xml')!.async('string')
    expect(numbering).toMatch(/w:start w:val="3"/)
  })

  it('writes tables with a header row, escaping nothing it should not', async () => {
    const out = await back('| 구분 | 금액 |\n| :-- | --: |\n| 운영비 | 1,200 |\n| A&B | $5 |\n')
    expect(out).toContain('| **구분** | **금액** |')
    expect(out).toContain('| 운영비 | 1,200 |')
    expect(out).toContain('A&B')
    expect(out).toContain('\\$5')
    const x = await xml(await build('| a | b |\n| - | -: |\n| 1 | 2 |\n'))
    expect(x).toContain('<w:tblHeader')
    expect(x).toContain('w:jc w:val="right"')
  })

  it('keeps code block lines and their spaces, and marks quotes and highlights', async () => {
    const x = await xml(await build('```\nif (a) {\n    b()\n}\n```\n\n> 인용문\n\n==중요==\n'))
    expect(x).toContain('if (a) {')
    expect(x).toContain('    b()')
    expect(x).toContain('w:pBdr')
    expect(x).toContain('w:highlight w:val="yellow"')
  })

  it('turns only web and mail links into hyperlinks', async () => {
    const doc = await JSZip.loadAsync(await build('[좋은 곳](https://example.com) [나쁜 곳](javascript:alert(1)) [메일](mailto:a@b.kr)\n'))
    const rels = await doc.file('word/_rels/document.xml.rels')!.async('string')
    expect(rels).toContain('https://example.com')
    expect(rels).toContain('mailto:a@b.kr')
    expect(rels).not.toContain('javascript')
    expect(await doc.file('word/document.xml')!.async('string')).toContain('나쁜 곳')
  })

  it('adds task-list boxes and keeps unknown HTML as its text only', async () => {
    const out = await back('- [x] 끝\n- [ ] 할 일\n\n<div>상자 <script>x</script></div>\n')
    expect(out).toContain('☑ 끝')
    expect(out).toContain('☐ 할 일')
    expect(out).not.toContain('<div>')
  })

  it('embeds pictures it can read, sized from the file, and falls back to the alt text', async () => {
    const asked: string[] = []
    const bytes = await build('![사진](a%20b.png)\n\n![없는 그림](missing.png)\n', async (h) => {
      asked.push(h)
      return h === 'a%20b.png' ? PNG : null
    })
    const zip = await JSZip.loadAsync(bytes)
    expect(Object.keys(zip.files).filter((n) => n.startsWith('word/media/'))).toHaveLength(1)
    const x = await zip.file('word/document.xml')!.async('string')
    expect(x).toContain('<w:drawing>')
    expect(x).toContain('[없는 그림]')
    expect(asked.sort()).toEqual(['a%20b.png', 'missing.png'])
  })

  it('is valid for an empty document and sets A4 pages', async () => {
    const x = await xml(await build(''))
    expect(x).toContain('w:pgSz w:w="11906" w:h="16838"')
  })
})

describe('imageInfo', () => {
  it('reads the size of PNG, GIF and JPEG headers and refuses others', () => {
    expect(imageInfo(PNG)).toEqual({ kind: 'png', width: 2, height: 3 })
    expect(imageInfo(new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 5, 0, 4, 0]))).toEqual({ kind: 'gif', width: 5, height: 4 })
    const jpg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 4, 0, 0, 0xff, 0xc0, 0, 11, 8, 0, 7, 0, 9, 3, 1, 0x11, 0])
    expect(imageInfo(jpg)).toEqual({ kind: 'jpg', width: 9, height: 7 })
    expect(imageInfo(new Uint8Array([1, 2, 3, 4]))).toBeNull()
  })
})

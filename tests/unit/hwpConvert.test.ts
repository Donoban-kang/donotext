import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { runConversion } from '../../src/main/import/convert'
import { convertHwp, HwpEncryptedError, HwpFormatError } from '../../src/main/import/hwpConvert'
import { importFormatOf } from '../../src/shared/importTypes'
import { charShapeRec, equationCtrl, footnoteCtrl, makeHwp, para, paraShapeRec, styleRec, tableCtrl } from './helpers/hwpFiles'

const md = async (...a: Parameters<typeof makeHwp>): Promise<string> => (await convertHwp(makeHwp(...a))).markdown
const fixture = (name: string): Uint8Array => new Uint8Array(readFileSync(join(__dirname, '../fixtures/import', name)))

describe('files saved by Hancom Office', () => {
  it('reads a university report cover: text boxes, a table and the table of contents', async () => {
    const r = await convertHwp(fixture('real-report.hwp'))
    expect(r.markdown).toContain('리포트의 제목')
    expect(r.markdown).toContain('| 담당교수 | ○○○ |\n| 학과명 | ○○○○과 |\n| 학번 | 200012345 |')
    expect(r.markdown).toContain('서론 내용 1 01')
    expect(r.markdown).toContain('결론 내용 3 58')
    expect(r.markdown).not.toMatch(/\\\\\\/) // nothing is escaped twice
    expect(r.warnings.some((w) => w.code === 'imagesSkipped')).toBe(true)
  })

  it('reads a press release: a header table, "-" and "o" bullets, and a closing box', async () => {
    const r = await convertHwp(fixture('real-press.hwp'))
    expect(r.markdown).toContain('| 보도일시 | 2018. 9. 4.(화) 조간')
    expect(r.markdown).toContain('국민이 정한 그 이름은 ｢누리｣')
    expect(r.markdown).toContain('- 과학기술정보통신부(장관 유영민')
    expect(r.markdown).toMatch(/^- 한국형발사체는 1\.5톤급 실용위성/m) // an "o" bullet is a list item without its letter
    expect(r.markdown).toContain('| 붙임 | 한국형발사체(누리호)와 시험발사체 비교 |')
    expect(r.stats.listItems).toBeGreaterThan(8)
  })
})

describe('paragraphs, headings and lists', () => {
  it('reads plain paragraphs, with or without compression', async () => {
    for (const compressed of [true, false]) {
      expect(await md({ compressed, sections: [[para('첫 문단입니다.'), para('둘째\t문단입니다.')]] })).toBe('첫 문단입니다.\n\n둘째 문단입니다.\n')
    }
  })

  it('turns outline paragraph shapes and 개요 styles into headings', async () => {
    const out = await md({
      docInfo: [paraShapeRec(0), paraShapeRec(1, 0), paraShapeRec(1, 1), styleRec('바탕글', 0), styleRec('개요 1', 1), styleRec('개요 2', 2)],
      sections: [[para('제목', { shape: 1, style: 1 }), para('소제목', { shape: 2, style: 2 }), para('본문입니다.')]]
    })
    expect(out).toBe('# 제목\n\n## 소제목\n\n본문입니다.\n')
  })

  it('makes lists from automatic bullets and numbering, and from typed markers', async () => {
    const out = await md({
      docInfo: [paraShapeRec(0), paraShapeRec(3, 0, 1000), paraShapeRec(2, 0, 1000)],
      sections: [[para('가', { shape: 1 }), para('나', { shape: 1 }), para('하나', { shape: 2 }), para('둘', { shape: 2 }), para('중간 문단'), para('1. 직접 쓴 번호')]]
    })
    expect(out).toContain('- 가\n- 나\n\n1. 하나\n2. 둘')
    expect(out).toContain('1. 직접 쓴 번호')
  })

  it('writes bold runs in bold and leaves private-use characters out', async () => {
    const out = await md({
      docInfo: [charShapeRec(false), charShapeRec(true)],
      sections: [[para('앞 굵게 뒤', { runs: [[0, 0], [2, 1], [4, 0]] }), para('가\ue0a0나')]]
    })
    expect(out).toBe('앞 **굵게** 뒤\n\n가나\n')
  })
})

describe('tables, notes and equations', () => {
  it('reads a table by its cell addresses', async () => {
    const out = await md({
      sections: [[para('표 앞', {}), para('\u0002', { ctrls: [tableCtrl([['구분', '값'], ['가', '1'], ['나|다', '2']])] }), para('표 뒤')]]
    })
    expect(out).toBe('표 앞\n\n| 구분 | 값 |\n| --- | --- |\n| 가 | 1 |\n| 나\\|다 | 2 |\n\n표 뒤\n')
  })

  it('reads a one-cell table as ordinary paragraphs', async () => {
    const out = await md({ sections: [[para('\u0002', { ctrls: [tableCtrl([['상자 안의 글']])] })]] })
    expect(out).toBe('상자 안의 글\n')
  })

  it('keeps footnotes as notes at the end', async () => {
    const out = await md({ sections: [[para('본문\u0002입니다.', { ctrls: [footnoteCtrl('각주 내용')] })]] })
    expect(out).toBe('본문[^1]입니다.\n\n[^1]: 각주 내용\n')
  })

  it('writes an equation script as inline code', async () => {
    const out = await md({ sections: [[para('식 \u0002 끝', { ctrls: [equationCtrl('a over b')] })]] })
    expect(out).toBe('식 `a over b` 끝\n')
  })
})

describe('files that cannot be read', () => {
  it('reports password-protected and distribution files as encrypted', async () => {
    await expect(convertHwp(makeHwp({ flags: 2, sections: [[para('x')]] }))).rejects.toBeInstanceOf(HwpEncryptedError)
    await expect(convertHwp(makeHwp({ flags: 4, sections: [[para('x')]] }))).rejects.toBeInstanceOf(HwpEncryptedError)
  })
  it('rejects HWP 3 and files that are not HWP at all', async () => {
    await expect(convertHwp(makeHwp({ major: 3, sections: [[para('x')]] }))).rejects.toBeInstanceOf(HwpFormatError)
    await expect(convertHwp(new Uint8Array([1, 2, 3, 4]))).rejects.toBeInstanceOf(HwpFormatError)
  })
  it('a broken stream is "unreadable", an encrypted file is "encrypted"', async () => {
    const bytes = makeHwp({ compressed: false, sections: [[para('x')]] })
    await expect(runConversion({ format: 'hwp', bytes: makeHwp({ flags: 2, sections: [[para('x')]] }), labels: { slide: '', notes: '', ocrNote: '' }, pdfjsDir: '', ocr: null })).rejects.toMatchObject({ code: 'encrypted' })
    await expect(runConversion({ format: 'hwp', bytes: bytes.subarray(0, 100), labels: { slide: '', notes: '', ocrNote: '' }, pdfjsDir: '', ocr: null })).rejects.toMatchObject({ code: 'unreadable' })
  })
  it('an empty document says there is no text', async () => {
    const r = await convertHwp(makeHwp({ sections: [[para('   ')]] }))
    expect(r.warnings).toContainEqual({ code: 'noText' })
  })
})

describe('format detection', () => {
  it('knows .hwp', () => {
    expect(importFormatOf('보고서.hwp')).toBe('hwp')
    expect(importFormatOf('보고서.HWPX')).toBe('hwpx')
  })
})

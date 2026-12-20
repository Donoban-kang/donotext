import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { convertHwpx, HwpxEncryptedError } from '../../src/main/import/hwpxConvert'
import { runConversion } from '../../src/main/import/convert'
import { importFormatOf } from '../../src/shared/importTypes'
import { esc, makeHwpx, para, table } from './helpers/hwpxFiles'

const md = async (...a: Parameters<typeof makeHwpx>): Promise<string> => (await convertHwpx(await makeHwpx(...a))).markdown

describe('a file from a real writer', () => {
  it('keeps the numbered title, the list with its nested dash, and the table', async () => {
    const r = await convertHwpx(new Uint8Array(readFileSync(join(__dirname, '../fixtures/import/real.hwpx'))))
    expect(r.markdown).toContain('1. 추진 배경')
    expect(r.markdown).toContain('- 학교 현장의 행정업무를 줄이기 위해 문서 처리 절차를 개선합니다.\n  - 결재 단계를 3단계에서 2단계로 축소')
    expect(r.markdown).toContain('| 구분 | 예산(천원) | 비고 |\n| --- | --- | --- |\n| 운영비 | 1,200 | A\\|B |\n| 시설비 | 3,400 | \\$5 |')
    expect(r.stats).toMatchObject({ tables: 1, listItems: 2 })
  })
})

describe('automatic numbering', () => {
  const numberings = [{ id: 1, levels: [['DIGIT', '^1.'], ['HANGUL_SYLLABLE', '^2.'], ['DIGIT', '^3)']] as Array<[string, string]> }]

  it('writes the numbers of outline headings (from the section\'s outline numbering) and starts lower levels over', async () => {
    const out = await md({
      numberings,
      outlineId: 1,
      styles: [{ id: 2, name: '개요 1', paraPr: 2 }],
      paraShapes: [{ id: 2, heading: 'OUTLINE', level: 0 }, { id: 3, heading: 'OUTLINE', level: 1 }],
      sections: [para('추진 배경', { paraPr: 2 }) + para('필요성', { paraPr: 3 }) + para('목적', { paraPr: 3 }) + para('추진 일정', { paraPr: 2 }) + para('방법', { paraPr: 3 })]
    })
    expect(out).toBe('# 1. 추진 배경\n\n## 가. 필요성\n\n## 나. 목적\n\n# 2. 추진 일정\n\n## 가. 방법\n')
  })

  it('keeps "1." numbers as a numbered list and other labels as text', async () => {
    const out = await md({
      numberings,
      paraShapes: [{ id: 2, heading: 'NUMBER', level: 0, numId: 1 }, { id: 3, heading: 'NUMBER', level: 2, numId: 1, left: 100 }],
      sections: [para('하나', { paraPr: 2 }) + para('둘', { paraPr: 2 }) + para('안쪽', { paraPr: 3 })]
    })
    expect(out).toMatch(/^1\. 하나\n2\. 둘\n\s+- 1\) 안쪽\n$/)
  })
})

describe('paragraphs and headings', () => {
  it('turns 개요 styles and outline shapes into headings, and long outline text into list items', async () => {
    const long = '가'.repeat(100)
    const out = await md({
      styles: [{ id: 2, name: '개요 1', paraPr: 2 }, { id: 3, name: '개요 2', paraPr: 3 }],
      paraShapes: [{ id: 2, heading: 'OUTLINE', level: 0 }, { id: 3, heading: 'OUTLINE', level: 1 }],
      sections: [para('제목', { paraPr: 2, style: 2 }) + para('소제목', { paraPr: 3, style: 3 }) + para('본문입니다.') + para(long, { paraPr: 3, style: 3 })]
    })
    expect(out).toBe(`# 제목\n\n## 소제목\n\n본문입니다.\n\n- ${long}\n`)
  })
  it('collapses tabs, line breaks and extra spaces, and skips empty paragraphs', async () => {
    const body = `<hp:p id="1" paraPrIDRef="0" styleIDRef="0"><hp:run charPrIDRef="0"><hp:t>가<hp:tab/>나<hp:lineBreak/>다   라</hp:t></hp:run></hp:p>${para('  ')}${para('')}`
    expect(await md({ sections: [body] })).toBe('가 나 다 라\n')
  })
  it('escapes characters that would be read as Markdown', async () => {
    expect(await md({ sections: [para('a*b_c $5 <x> [y]')] })).toBe('a\\*b\\_c \\$5 \\<x\\> \\[y\\]\n')
    expect(await md({ sections: [para('# 샵으로 시작')] })).toBe('\\# 샵으로 시작\n')
  })
  it('marks bold runs and keeps the spaces outside the markers', async () => {
    expect(await md({ boldChars: [1], sections: [para(['일반 ', ['굵은 글씨 ', 1], '다시 일반'])] })).toBe('일반 **굵은 글씨** 다시 일반\n')
  })
})

describe('lists', () => {
  it('reads typed markers: ○ items, nested dashes and numbers', async () => {
    const out = await md({
      paraShapes: [{ id: 5, left: 0 }, { id: 6, left: 1500 }],
      sections: [para('○ 첫째', { paraPr: 5 }) + para('- 하위', { paraPr: 6 }) + para('○ 둘째', { paraPr: 5 }) + para('1. 번호') + para('2. 번호2')]
    })
    expect(out).toBe('- 첫째\n  - 하위\n- 둘째\n\n1. 번호\n2. 번호2\n')
  })
  it('numbers automatic list shapes and nests them by level', async () => {
    const out = await md({
      paraShapes: [{ id: 7, heading: 'NUMBER', level: 0, left: 0 }, { id: 8, heading: 'BULLET', level: 1, left: 800 }],
      sections: [para('가', { paraPr: 7 }) + para('나', { paraPr: 8 }) + para('다', { paraPr: 7 })]
    })
    expect(out).toBe('1. 가\n   - 나\n2. 다\n')
  })
  it('does not read **bold** text as a bullet', async () => {
    expect(await md({ boldChars: [1], sections: [para([['**굵게**', 1]])] })).not.toMatch(/^- /)
  })
})

describe('tables', () => {
  it('writes a GFM table, escaping pipes, and drops empty rows and columns', async () => {
    const out = await md({
      sections: [table([{ text: '이름', row: 0, col: 0 }, { text: '값|x', row: 0, col: 2 }, { text: '가', row: 1, col: 0 }, { text: '나', row: 1, col: 2 }], 2, 3)]
    })
    expect(out).toBe('| 이름 | 값\\|x |\n| --- | --- |\n| 가 | 나 |\n')
  })
  it('puts a merged cell in its first position', async () => {
    const out = await md({
      sections: [table([{ text: '합계', row: 0, col: 0, colSpan: 2 }, { text: 'a', row: 1, col: 0 }, { text: 'b', row: 1, col: 1 }], 2, 2)]
    })
    expect(out).toBe('| 합계 |   |\n| --- | --- |\n| a | b |\n')
  })
  it('reads a one-cell table as ordinary paragraphs', async () => {
    expect(await md({ sections: [table([{ text: '상자 안의 글', row: 0, col: 0 }], 1, 1)] })).toBe('상자 안의 글\n')
  })
})

describe('objects', () => {
  it('reads text boxes, counts pictures, and turns footnotes into Markdown footnotes', async () => {
    const box = `<hp:p id="1" paraPrIDRef="0" styleIDRef="0"><hp:run charPrIDRef="0"><hp:rect><hp:drawText><hp:subList>${para('글상자 안')}</hp:subList></hp:drawText></hp:rect></hp:run></hp:p>`
    const pics = `<hp:p id="1" paraPrIDRef="0" styleIDRef="0"><hp:run charPrIDRef="0"><hp:pic/><hp:pic/></hp:run></hp:p>`
    const note = `<hp:p id="1" paraPrIDRef="0" styleIDRef="0"><hp:run charPrIDRef="0"><hp:t>본문</hp:t><hp:ctrl><hp:footNote><hp:subList>${para('각주 내용')}</hp:subList></hp:footNote></hp:ctrl></hp:run></hp:p>`
    const r = await convertHwpx(await makeHwpx({ sections: [box + pics + note] }))
    expect(r.markdown).toBe('글상자 안\n\n본문[^1]\n\n[^1]: 각주 내용\n')
    expect(r.warnings).toEqual([{ code: 'imagesSkipped', count: 2 }])
  })
  it('keeps equations as inline code', async () => {
    const eq = `<hp:p id="1" paraPrIDRef="0" styleIDRef="0"><hp:run charPrIDRef="0"><hp:t>식 </hp:t><hp:equation><hp:script>a over b</hp:script></hp:equation></hp:run></hp:p>`
    expect(await md({ sections: [eq] })).toBe('식 `a over b`\n')
  })
})

describe('the package', () => {
  it('reads the sections in the order of the spine', async () => {
    expect(await md({ sections: [para('첫째'), para('둘째')], spine: [1, 0] })).toBe('둘째\n\n첫째\n')
  })
  it('finds the sections by name when there is no package file', async () => {
    expect(await md({ sections: [para('가'), para('나')], noPackage: true })).toBe('가\n\n나\n')
  })
  it('reports a file without text', async () => {
    const r = await convertHwpx(await makeHwpx({ sections: [para('')] }))
    expect(r.markdown).toBe('')
    expect(r.warnings).toEqual([{ code: 'noText' }])
  })
  it('refuses an encrypted file and a file that is no HWPX', async () => {
    await expect(convertHwpx(await makeHwpx({ sections: [para('x')], encrypted: true }))).rejects.toBeInstanceOf(HwpxEncryptedError)
    await expect(convertHwpx(new Uint8Array([1, 2, 3]))).rejects.toThrow()
    const JSZip = (await import('jszip')).default
    const zip = new JSZip()
    zip.file('a.txt', 'x')
    await expect(convertHwpx(await zip.generateAsync({ type: 'uint8array' }))).rejects.toThrow()
  })
})

describe('through the import pipeline', () => {
  it('is recognised by its extension and converted', async () => {
    expect(importFormatOf('공문.HWPX')).toBe('hwpx')
    const bytes = await makeHwpx({ sections: [para(esc('안녕'))] })
    const r = await runConversion({ format: 'hwpx', bytes, labels: { slide: 's', notes: 'n', ocrNote: 'o' }, pdfjsDir: '', ocr: { langDir: '', cacheDir: '' } } as never)
    expect(r.markdown).toBe('안녕\n')
  })
  it('maps an encrypted file to the "encrypted" failure', async () => {
    const bytes = await makeHwpx({ sections: [para('x')], encrypted: true })
    await expect(runConversion({ format: 'hwpx', bytes, labels: { slide: 's', notes: 'n', ocrNote: 'o' }, pdfjsDir: '', ocr: { langDir: '', cacheDir: '' } } as never)).rejects.toMatchObject({ code: 'encrypted' })
  })
})

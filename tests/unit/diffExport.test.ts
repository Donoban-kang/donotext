import { describe, expect, it } from 'vitest'
import { buildDiffHtml } from '../../src/renderer/editor/diffExport'

describe('buildDiffHtml', () => {
  it('marks added and removed lines and counts them', () => {
    const html = buildDiffHtml('가\n나\n다\n', '가\n라\n다\n', 'a.md', 'b.md')
    expect(html).toContain('추가 1줄 · 삭제 1줄')
    expect(html).toMatch(/<tr class="del">[^]*?나/)
    expect(html).toMatch(/<tr class="add">[^]*?라/)
  })

  it('says so when the documents are the same', () => {
    expect(buildDiffHtml('x\n', 'x\n', 'a.md', 'b.md')).toContain('내용이 같습니다')
  })

  it('folds long unchanged stretches', () => {
    const body = Array.from({ length: 30 }, (_, i) => `줄${i}`).join('\n')
    const html = buildDiffHtml(`${body}\n끝\n`, `${body}\n마지막\n`, 'a', 'b')
    expect(html).toContain('변경 없는 27줄 생략')
  })

  it('escapes text and names, and carries no script', () => {
    const html = buildDiffHtml('<img src=x onerror=alert(1)>\n', '<b>"&"</b>\n', '<i>a</i>', 'b')
    expect(html).not.toContain('<img')
    expect(html).not.toContain('<b>')
    expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;')
    expect(html).toContain('&lt;i&gt;a&lt;/i&gt;')
    expect(html).not.toMatch(/<script/i)
    expect(html).toContain("default-src 'none'")
  })

  it('numbers lines of each side', () => {
    const html = buildDiffHtml('a\nb\n', 'a\nc\nd\n', 'x', 'y')
    expect(html).toContain('<td class="n">2</td><td class="n"></td><td class="m">−</td><td>b</td>')
    expect(html).toContain('<td class="n"></td><td class="n">3</td><td class="m">+</td><td>d</td>')
  })
})

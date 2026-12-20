import { expect, test } from '@playwright/test'
import { openSeed } from './helpers'

const GOOD = '# 제목\n\n```mermaid\nflowchart TD\n  A[시작] --> B{판단}\n  B -->|예| C[완료]\n  B -->|아니오| A\n```\n\n끝\n'

test('draws a mermaid code block as a picture under the code, without changing the text', async ({ page }) => {
  await openSeed(page, { '/w/m.md': GOOD }, ['/w/m.md'])
  const preview = page.getByTestId('mermaid-preview')
  const img = preview.locator('img')
  await expect(img).toBeVisible({ timeout: 20000 })
  expect(await img.evaluate((el: HTMLImageElement) => el.naturalWidth)).toBeGreaterThan(50)
  expect(await img.getAttribute('src')).toMatch(/^data:image\/svg\+xml/)
  // the code stays text, and nothing of the picture reaches the document
  await expect(page.locator('.ProseMirror pre code')).toContainText('flowchart TD')
  const text = await page.evaluate(() => {
    window.__stores!.flushEditors()
    return Object.values(window.__stores!.documents.getState().docs).find((d) => d.name === 'm.md')?.text
  })
  expect(text).toBe(GOOD)
})

test('a broken diagram shows a short message and the code stays editable', async ({ page }) => {
  await openSeed(page, { '/w/b.md': '```mermaid\nnot a diagram at all ???\n```\n' }, ['/w/b.md'])
  await expect(page.getByTestId('mermaid-preview')).toContainText('다이어그램을 그리지 못했습니다', { timeout: 20000 })
  await expect(page.locator('.ProseMirror pre code')).toContainText('???')
})

test('hostile diagram text cannot run code or add elements to the page', async ({ page }) => {
  const evil =
    '```mermaid\nflowchart TD\n  A["<img src=x onerror=window.__pwn=1>"] --> B["<script>window.__pwn=2</script>"]\n  click A call alert(1)\n  click B "javascript:window.__pwn=3"\n```\n'
  await openSeed(page, { '/w/e.md': evil }, ['/w/e.md'])
  await expect(page.getByTestId('mermaid-preview')).not.toContainText('그리는 중', { timeout: 20000 })
  await page.waitForTimeout(500)
  expect(await page.evaluate(() => (window as unknown as { __pwn?: number }).__pwn)).toBeUndefined()
  // only the picture is in the page: no svg, script or stray element from the drawing
  expect(await page.locator('.dn-mermaid svg, .dn-mermaid script, body > svg, body > [id^="dn-mermaid"], body > [id^="dmermaid"]').count()).toBe(0)
})

test('other code blocks and an empty mermaid block get no picture', async ({ page }) => {
  await openSeed(page, { '/w/o.md': '```js\nlet a = 1\n```\n\n```mermaid\n```\n' }, ['/w/o.md'])
  await expect(page.locator('.ProseMirror pre')).toHaveCount(2)
  await page.waitForTimeout(800)
  await expect(page.getByTestId('mermaid-preview')).toHaveCount(0)
})

test('an HTML export carries the drawn diagram as a picture', async ({ page }) => {
  await openSeed(page, { '/w/x.md': GOOD }, ['/w/x.md'])
  await page.getByRole('button', { name: 'HTML 내보내기' }).click()
  await expect(page.getByTestId('toast')).toContainText('/exports/x.html', { timeout: 20000 })
  const html = (await page.evaluate(() => window.__mock!.files.get('/exports/x.html')?.text))!
  expect(html).toContain('<img src="data:image/svg+xml')
  expect(html).not.toContain('language-mermaid')
  expect(html).not.toMatch(/<script/i)
})

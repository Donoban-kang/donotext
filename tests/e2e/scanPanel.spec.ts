import { expect, test } from '@playwright/test'
import { openSeed } from './helpers'

// two tiny pictures stand in for the page scans
const px = (rgb: string): string =>
  `data:image/svg+xml;utf8,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="400" height="560"><rect width="400" height="560" fill="${rgb}"/></svg>`)}`

const long = Array.from({ length: 30 }, (_, i) => `줄 ${i + 1}번입니다.`).join('\n\n')
const scanned = {
  ok: true,
  format: 'image',
  baseName: '스캔',
  markdown: `> 안내\n\n첫 쪽 처음 줄입니다.\n\n==첫 쪽 흐릿한 줄==\n\n${long}\n\n---\n\n둘째 쪽 줄입니다.\n\n==둘째 쪽 흐릿한 줄==\n\n${long}\n`,
  warnings: [{ code: 'ocrUsed', count: 2 }],
  stats: { chars: 100, headings: 0, tables: 0, listItems: 0 },
  scan: { images: [px('#cfe'), px('#fec')], parts: [0, 1] }
}

test('a scanned document opens with the original pages beside it', async ({ page }) => {
  await openSeed(page, {})
  await page.evaluate((o) => window.__mock!.queueImport(o as never), scanned)
  await page.getByTestId('import-doc').click()
  await expect(page.getByTestId('scan-panel')).toBeVisible()
  await expect(page.getByTestId('scan-page')).toHaveText('1 / 2쪽')
  await expect(page.getByTestId('scan-panel').locator('img')).toHaveCount(2)
  await expect(page.getByTestId('scan-doubts')).toHaveText('확인 필요 2곳')
})

test('next page scrolls the text to the second page and the doubtful-line buttons walk through the highlights', async ({ page }) => {
  await openSeed(page, {})
  await page.evaluate((o) => window.__mock!.queueImport(o as never), scanned)
  await page.getByTestId('import-doc').click()
  await page.getByTestId('scan-next').click()
  await expect(page.getByTestId('scan-page')).toHaveText('2 / 2쪽')
  await expect(page.locator('.ProseMirror').getByText('둘째 쪽 줄입니다.')).toBeInViewport()
  await page.getByTestId('scan-prev').click()
  await expect(page.getByTestId('scan-page')).toHaveText('1 / 2쪽')
  await page.waitForFunction(() => document.querySelector('.dn-editor-host')!.scrollTop === 0) // the smooth scroll has ended
  await page.getByTestId('doubt-next').click()
  await expect(page.locator('.ProseMirror mark').first()).toBeInViewport()
  await page.getByTestId('doubt-next').click()
  await expect(page.locator('.ProseMirror mark').nth(1)).toBeInViewport()
  await expect(page.getByTestId('scan-page')).toHaveText('2 / 2쪽')
})

test('the panel can be closed and opened again, and a document without pictures has none', async ({ page }) => {
  await openSeed(page, {})
  await expect(page.getByTestId('scan-toggle')).toBeDisabled()
  await page.evaluate((o) => window.__mock!.queueImport(o as never), scanned)
  await page.getByTestId('import-doc').click()
  await page.getByTestId('scan-close').click()
  await expect(page.getByTestId('scan-panel')).toHaveCount(0)
  await page.getByTestId('scan-toggle').click()
  await expect(page.getByTestId('scan-panel')).toBeVisible()
})

test('in source mode the page buttons and the doubtful-line buttons move the source editor too', async ({ page }) => {
  await openSeed(page, {})
  await page.evaluate((o) => window.__mock!.queueImport(o as never), scanned)
  await page.getByTestId('import-doc').click()
  await page.getByRole('button', { name: '소스 모드' }).click()
  const source = page.locator('.cm-content')
  await expect(source).toBeVisible()
  await expect(page.getByTestId('scan-doubts')).toHaveText('확인 필요 2곳')
  await page.getByTestId('scan-next').click()
  await expect(page.getByTestId('scan-page')).toHaveText('2 / 2쪽')
  await expect(source.getByText('둘째 쪽 줄입니다.')).toBeInViewport()
  await page.getByTestId('scan-prev').click()
  await expect(page.getByTestId('scan-page')).toHaveText('1 / 2쪽')
  await expect(source.getByText('첫 쪽 처음 줄입니다.')).toBeInViewport()
  await page.getByTestId('doubt-next').click()
  await expect(source.getByText('==첫 쪽 흐릿한 줄==')).toBeInViewport()
  await page.getByTestId('doubt-next').click()
  await expect(source.getByText('==둘째 쪽 흐릿한 줄==')).toBeInViewport()
  await expect(page.getByTestId('scan-page')).toHaveText('2 / 2쪽')
})

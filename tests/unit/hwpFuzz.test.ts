import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { convertHwp } from '../../src/main/import/hwpConvert'

// Damaged files must end in an ordinary error or a result, quickly: never a hang or a crash.
function rng(seed: number): () => number {
  let s = seed
  return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32)
}

describe('damaged HWP files', () => {
  for (const name of ['real-report.hwp', 'real-press.hwp']) {
    it(`${name}: random byte damage and truncation end in a result or an error`, async () => {
      const original = new Uint8Array(readFileSync(join(__dirname, '../fixtures/import', name)))
      const rand = rng(7)
      const started = Date.now()
      for (let k = 0; k < 60; k++) {
        const bytes = original.slice(0, k % 5 === 0 ? Math.floor(rand() * original.length) : original.length)
        for (let j = 0; j < 1 + Math.floor(rand() * 40); j++) bytes[Math.floor(rand() * bytes.length)] = Math.floor(rand() * 256)
        try {
          const r = await convertHwp(bytes)
          expect(typeof r.markdown).toBe('string')
        } catch (e) {
          expect(e).toBeInstanceOf(Error)
        }
      }
      expect(Date.now() - started).toBeLessThan(30_000)
    }, 60_000)
  }
})

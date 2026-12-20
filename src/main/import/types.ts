import type { ImportStats, ImportWarning, ScanData } from '../../shared/importTypes'

export interface Converted {
  markdown: string
  warnings: ImportWarning[]
  stats: ImportStats
  scan?: ScanData
}

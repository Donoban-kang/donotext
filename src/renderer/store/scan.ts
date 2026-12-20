import { create } from 'zustand'
import type { ScanData } from '../../shared/importTypes'
import { useDocuments } from './documents'

/** Page pictures of documents that were read by OCR, so the text can be compared with the paper. Memory only. */
interface ScanState {
  byDoc: Record<string, ScanData>
  /** Whether the comparison panel is shown (for documents that have pictures). */
  open: boolean
  set(docId: string, scan: ScanData): void
  setOpen(open: boolean): void
}

export const useScan = create<ScanState>()((set, get) => ({
  byDoc: {},
  open: true,
  set(docId, scan) {
    // pictures of documents that are gone are dropped here, so they do not pile up
    const alive = useDocuments.getState().docs
    const next: Record<string, ScanData> = {}
    for (const [id, s] of Object.entries(get().byDoc)) if (alive[id]) next[id] = s
    next[docId] = scan
    set({ byDoc: next, open: true })
  },
  setOpen: (open) => set({ open })
}))

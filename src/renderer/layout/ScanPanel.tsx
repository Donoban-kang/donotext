import type React from 'react'
import { useEffect, useRef, useState } from 'react'
import { t } from '../app/i18n'
import { useLayout } from '../store/layoutStore'
import { useScan } from '../store/scan'
import { activeEditor, doubtedLines, jumpToDoubt, pieceAt, pieceOfNode, scrollToPiece } from './scanSync'

const ZOOMS = [60, 80, 100, 130, 170]

/** The active doc's scan data, when the panel should be shown for it. */
export function useScanForActiveDoc() {
  const docId = useLayout((s) => {
    const a = s.getActiveTab()
    return a?.tab.kind === 'doc' ? a.tab.docId : null
  })
  const view = useLayout((s) => {
    const a = s.getActiveTab()
    return a?.tab.kind === 'doc' ? a.tab.view : null
  })
  const scan = useScan((s) => (docId ? s.byDoc[docId] : undefined))
  return { docId, view, scan }
}

/** Beside the editor: the paper pages the text was read from, kept in step with the editor. */
export function ScanPanel(): React.ReactElement | null {
  const { docId, view, scan } = useScanForActiveDoc()
  const open = useScan((s) => s.open)
  const [zoom, setZoom] = useState(2)
  const [current, setCurrent] = useState(0)
  const [doubts, setDoubts] = useState(0)
  const lastDoubt = useRef(-1)
  const list = useRef<HTMLDivElement>(null)
  const wysiwyg = view === 'wysiwyg'

  // the pieces that have a picture, in order
  const pages = scan ? scan.parts.flatMap((img, piece) => (img >= 0 ? [{ piece, img }] : [])) : []

  const showPiece = (piece: number): void => {
    const k = pages.findIndex((p) => p.piece >= piece)
    const idx = k < 0 ? pages.length - 1 : pages[k]!.piece === piece ? k : Math.max(0, k - 1)
    if (idx < 0) return
    setCurrent(idx)
    const el = list.current?.querySelector<HTMLElement>(`[data-page="${idx}"]`)
    if (el && list.current) list.current.scrollTo({ top: el.offsetTop - list.current.offsetTop - 4, behavior: 'smooth' })
  }

  // follow the editor: its scrolling and the cursor
  useEffect(() => {
    if (!scan || !open || !wysiwyg) return
    let frame = 0
    const sync = (fromCursor: boolean): void => {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(() => {
        const ed = activeEditor()
        if (!ed) return
        setDoubts(doubtedLines(ed).length)
        if (fromCursor) {
          const sel = window.getSelection()
          if (sel?.anchorNode && ed.contains(sel.anchorNode)) return showPiece(pieceOfNode(ed, sel.anchorNode))
        }
        const rect = ed.parentElement?.getBoundingClientRect()
        // the reading line is a little above the middle of the editor area
        showPiece(pieceAt(ed, (rect?.top ?? 0) + (rect?.height ?? 0) * 0.4))
      })
    }
    const onScroll = (): void => sync(false)
    const onSelect = (): void => sync(true)
    window.addEventListener('scroll', onScroll, true)
    document.addEventListener('selectionchange', onSelect)
    sync(false)
    const timer = setInterval(() => {
      const ed = activeEditor()
      if (ed) setDoubts(doubtedLines(ed).length)
    }, 1000)
    return () => {
      cancelAnimationFrame(frame)
      window.removeEventListener('scroll', onScroll, true)
      document.removeEventListener('selectionchange', onSelect)
      clearInterval(timer)
    }
    // showPiece reads `pages`, which only changes with `scan`
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [docId, scan, open, wysiwyg])

  if (!scan || !open || pages.length === 0) return null

  const goPage = (idx: number): void => {
    const p = pages[Math.max(0, Math.min(pages.length - 1, idx))]!
    setCurrent(pages.indexOf(p))
    const ed = activeEditor()
    if (ed) scrollToPiece(ed, p.piece)
    showPiece(p.piece)
  }
  const goDoubt = (dir: 1 | -1): void => {
    const ed = activeEditor()
    if (ed) lastDoubt.current = jumpToDoubt(ed, dir, lastDoubt.current)
  }

  return (
    <aside className="dn-scan" data-testid="scan-panel" aria-label={t('scanPanel')}>
      <div className="dn-scan-head">
        <strong>{t('scanPanel')}</strong>
        <span className="dn-grow" />
        <button className="dn-btn" title={t('scanZoomOut')} disabled={zoom === 0} onClick={() => setZoom(zoom - 1)}>
          −
        </button>
        <span className="dn-scan-zoom">{ZOOMS[zoom]}%</span>
        <button className="dn-btn" title={t('scanZoomIn')} disabled={zoom === ZOOMS.length - 1} onClick={() => setZoom(zoom + 1)}>
          +
        </button>
        <button className="dn-btn" title={t('scanClose')} data-testid="scan-close" onClick={() => useScan.getState().setOpen(false)}>
          ✕
        </button>
      </div>
      <div className="dn-scan-bar">
        <button className="dn-btn" disabled={!wysiwyg || current <= 0} onClick={() => goPage(current - 1)} data-testid="scan-prev">
          {t('scanPrevPage')}
        </button>
        <span data-testid="scan-page">{t('scanPageOf', { n: String(current + 1), total: String(pages.length) })}</span>
        <button className="dn-btn" disabled={!wysiwyg || current >= pages.length - 1} onClick={() => goPage(current + 1)} data-testid="scan-next">
          {t('scanNextPage')}
        </button>
      </div>
      <div className="dn-scan-bar">
        <span data-testid="scan-doubts">{t('scanDoubts', { n: String(doubts) })}</span>
        <span className="dn-grow" />
        <button className="dn-btn" disabled={!wysiwyg || doubts === 0} onClick={() => goDoubt(-1)} data-testid="doubt-prev">
          ↑
        </button>
        <button className="dn-btn" disabled={!wysiwyg || doubts === 0} onClick={() => goDoubt(1)} data-testid="doubt-next">
          ↓
        </button>
      </div>
      {!wysiwyg && <p className="dn-scan-hint">{t('scanNeedsWysiwyg')}</p>}
      <div className="dn-scan-pages" ref={list}>
        {pages.map((p, idx) => (
          <figure key={p.img} className={'dn-scan-page' + (idx === current ? ' current' : '')} data-page={idx}>
            <img src={scan.images[p.img]} alt={t('scanPageOf', { n: String(idx + 1), total: String(pages.length) })} style={{ width: `${ZOOMS[zoom]}%` }} draggable={false} />
          </figure>
        ))}
      </div>
    </aside>
  )
}

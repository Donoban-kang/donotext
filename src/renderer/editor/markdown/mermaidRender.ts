// Mermaid diagrams (```mermaid blocks). The library is loaded on first use and runs in its strictest mode: no scripts,
// no HTML in labels. The result is shown as an <img> with a data: URL, so the picture can neither run code nor
// change the page's styles, whatever the diagram text says.

export const MERMAID_MAX_CHARS = 20000

export type MermaidResult = { ok: true; src: string; width: number; height: number } | { ok: false; reason: string }

const cache = new Map<string, MermaidResult>()
const CACHE_LIMIT = 60
let queue: Promise<unknown> = Promise.resolve()
let counter = 0
let configuredTheme = ''

const isDark = (): boolean => document.documentElement.dataset.theme === 'dark'

/** Width and height of the drawing, from its viewBox (the picture has no size of its own otherwise). */
function sizeOf(svg: string): { width: number; height: number } | null {
  const m = /viewBox="([-\d.\s]+)"/.exec(svg)
  if (!m) return null
  const [, , w, h] = m[1]!.trim().split(/\s+/).map(Number)
  return w && h && w > 0 && h > 0 ? { width: Math.ceil(w), height: Math.ceil(h) } : null
}

function toDataUrl(svg: string, width: number, height: number): string {
  // give the root element a real size: "100%" means nothing inside an image
  const sized = svg.replace(/<svg\b([^>]*)>/, (_m, attrs: string) => {
    const rest = attrs.replace(/\s(?:width|height|style)="[^"]*"/g, '')
    return `<svg${rest} width="${width}" height="${height}">`
  })
  const withNs = /xmlns=/.test(sized) ? sized : sized.replace('<svg', '<svg xmlns="http://www.w3.org/2000/svg"')
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(withNs)}`
}

async function draw(source: string): Promise<MermaidResult> {
  const { default: mermaid } = await import('mermaid')
  const theme = isDark() ? 'dark' : 'neutral'
  if (configuredTheme !== theme) {
    mermaid.initialize({
      startOnLoad: false,
      securityLevel: 'strict',
      theme,
      flowchart: { htmlLabels: false },
      fontFamily: 'system-ui, "Noto Sans KR", sans-serif'
    })
    configuredTheme = theme
  }
  try {
    await mermaid.parse(source)
    const { svg } = await mermaid.render(`dn-mermaid-${++counter}`, source)
    const size = sizeOf(svg)
    if (!size) return { ok: false, reason: 'size' }
    return { ok: true, src: toDataUrl(svg, size.width, size.height), ...size }
  } catch (e) {
    return { ok: false, reason: e instanceof Error ? e.message.split('\n')[0]!.slice(0, 160) : 'error' }
  } finally {
    // mermaid leaves its scratch element behind when it fails
    document.getElementById(`dmermaid-dn-mermaid-${counter}`)?.remove()
    document.getElementById(`dn-mermaid-${counter}`)?.remove()
  }
}

/** Draws a diagram (one at a time; same text and theme give the same picture from the cache). */
export function renderMermaid(source: string): Promise<MermaidResult> {
  if (source.length > MERMAID_MAX_CHARS) return Promise.resolve({ ok: false, reason: 'tooLong' })
  const key = `${isDark() ? 'd' : 'l'}:${source}`
  const hit = cache.get(key)
  if (hit) return Promise.resolve(hit)
  const job = queue.then(() => draw(source))
  queue = job.catch(() => undefined)
  return job.then((r) => {
    if (cache.size >= CACHE_LIMIT) cache.delete(cache.keys().next().value!)
    cache.set(key, r)
    return r
  })
}

export function cachedMermaid(source: string): MermaidResult | undefined {
  return cache.get(`${isDark() ? 'd' : 'l'}:${source}`)
}

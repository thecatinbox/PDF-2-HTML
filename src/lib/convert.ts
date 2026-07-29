export type OutputMode = 'snippet' | 'document'
export type LayoutMode = 'vertical' | 'carousel'
/** visual = page screenshot + invisible text overlay; structured = real HTML text/images/shapes */
export type RenderStyle = 'visual' | 'structured'

export interface ConvertOptions {
  /** Multiplier for PDF user units → CSS pixels (1 ≈ PDF point size). */
  scale: number
  extractImages: boolean
  extractShapes: boolean
  mode: OutputMode
  layout: LayoutMode
  renderStyle: RenderStyle
  title?: string
}

export interface ConvertProgress {
  current: number
  total: number
}

export interface TextRun {
  str: string
  left: number
  top: number
  /** Baseline Y in page pixels (for same-line detection). */
  baseline: number
  fontSize: number
  /** Target advance width in page pixels (from PDF, possibly capped by neighbor). */
  width: number
  height: number
  fontFamily: string
  fontWeight: string
  fontStyle: string
  color: string
  rotate: number
  /** Fit web-font glyphs into `width` (prevents overlap). */
  scaleX: number
}

export interface PageImage {
  dataUrl: string
  left: number
  top: number
  width: number
  height: number
}

export interface PageShape {
  kind: 'rect' | 'line'
  left: number
  top: number
  width: number
  height: number
  fill?: string
  stroke?: string
  strokeWidth?: number
}

export interface ConvertedPage {
  width: number
  height: number
  texts: TextRun[]
  images: PageImage[]
  shapes: PageShape[]
  /** Full-page raster used by visual render style */
  pageImage?: string
}

export interface ConvertResult {
  pages: ConvertedPage[]
  html: string
  pageCount: number
  renderStyle: RenderStyle
  stats: {
    textRuns: number
    images: number
    shapes: number
  }
}

const DEFAULT_OPTIONS: ConvertOptions = {
  scale: 1.5,
  extractImages: true,
  extractShapes: true,
  mode: 'document',
  layout: 'vertical',
  renderStyle: 'structured',
}

type Pdfjs = Awaited<ReturnType<typeof loadPdfjs>>
type PdfPage = import('pdfjs-dist').PDFPageProxy
type PageViewport = import('pdfjs-dist').PageViewport
type Transform = [number, number, number, number, number, number]

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

function escapeAttr(text: string): string {
  return escapeHtml(text).replace(/'/g, '&#39;')
}

function cssColor(r: number, g: number, b: number, a = 1): string {
  const R = Math.round(clamp01(r) * 255)
  const G = Math.round(clamp01(g) * 255)
  const B = Math.round(clamp01(b) * 255)
  if (a >= 0.999) return `rgb(${R}, ${G}, ${B})`
  return `rgba(${R}, ${G}, ${B}, ${clamp01(a).toFixed(3)})`
}

function clamp01(n: number): number {
  return Math.min(1, Math.max(0, n))
}

function multiply(m1: Transform, m2: number[]): Transform {
  return [
    m1[0] * m2[0] + m1[2] * m2[1],
    m1[1] * m2[0] + m1[3] * m2[1],
    m1[0] * m2[2] + m1[2] * m2[3],
    m1[1] * m2[2] + m1[3] * m2[3],
    m1[0] * m2[4] + m1[2] * m2[5] + m1[4],
    m1[1] * m2[4] + m1[3] * m2[5] + m1[5],
  ]
}

function applyTransform(p: [number, number], m: Transform): [number, number] {
  return [m[0] * p[0] + m[2] * p[1] + m[4], m[1] * p[0] + m[3] * p[1] + m[5]]
}

function mapFont(
  fontName: string,
  styleFamily?: string,
): {
  fontFamily: string
  fontWeight: string
  fontStyle: string
} {
  const raw = (fontName || '').split('+').pop() || fontName || ''
  const lower = `${raw} ${styleFamily || ''}`.toLowerCase()

  let fontFamily = 'Arial, Helvetica, sans-serif'
  if (styleFamily === 'serif' || /times|georgia|garamond|cambria|serif/.test(lower)) {
    fontFamily = '"Times New Roman", Times, serif'
  } else if (styleFamily === 'monospace' || /courier|mono|consolas|menlo/.test(lower)) {
    fontFamily = '"Courier New", Courier, monospace'
  } else if (/symbol|zapf|dingbat/.test(lower)) {
    fontFamily = 'Symbol, serif'
  } else if (/simsun|song|ming|kai/.test(lower)) {
    fontFamily = 'SimSun, "Songti SC", "Times New Roman", serif'
  } else if (/yahei|pingfang|sourcehan|simhei/.test(lower)) {
    fontFamily = '"Microsoft YaHei", "PingFang SC", Arial, sans-serif'
  } else if (styleFamily === 'sans-serif') {
    fontFamily = 'Arial, Helvetica, sans-serif'
  }

  const fontWeight = /bold|black|heavy|semibold|demibold/.test(lower) ? '700' : '400'
  const fontStyle = /italic|oblique/.test(lower) ? 'italic' : 'normal'

  return { fontFamily, fontWeight, fontStyle }
}

let measureCanvas: HTMLCanvasElement | null = null
let measureCtx: CanvasRenderingContext2D | null = null

function getMeasureCtx(): CanvasRenderingContext2D | null {
  if (measureCtx) return measureCtx
  measureCanvas = document.createElement('canvas')
  measureCtx = measureCanvas.getContext('2d')
  return measureCtx
}

function measureTextWidth(
  text: string,
  fontSize: number,
  fontFamily: string,
  fontWeight: string,
  fontStyle: string,
): number {
  if (!text) return 0
  const ctx = getMeasureCtx()
  if (!ctx) return 0
  ctx.font = `${fontStyle} ${fontWeight} ${fontSize}px ${fontFamily}`
  return ctx.measureText(text).width
}

/**
 * Shrink a run when its natural web-font width would collide with the next
 * same-line run OR extend past the page right edge. Do NOT force glyphs into
 * the PDF advance width when there is free space — that causes skinny lines.
 */
function fitTextRuns(runs: TextRun[], pageWidth: number): TextRun[] {
  if (!runs.length) return runs

  const indexed = runs.map((run, index) => ({ run, index }))
  indexed.sort((a, b) => a.run.baseline - b.run.baseline || a.run.left - b.run.left)
  const pageRight = pageWidth - 0.5

  for (let i = 0; i < indexed.length; i++) {
    const cur = indexed[i].run
    const natural = measureTextWidth(
      cur.str,
      cur.fontSize,
      cur.fontFamily,
      cur.fontWeight,
      cur.fontStyle,
    )

    let nextLeft = Infinity
    const lineTol = Math.max(1.5, cur.fontSize * 0.22)
    for (let j = i + 1; j < indexed.length; j++) {
      const cand = indexed[j].run
      if (cand.baseline - cur.baseline > lineTol) break
      if (Math.abs(cand.baseline - cur.baseline) > lineTol) continue
      if (cand.left > cur.left + 0.2) {
        nextLeft = cand.left
        break
      }
    }

    // Default: keep natural web metrics (readable).
    cur.scaleX = 1

    const rightBound = Math.min(nextLeft, pageRight)
    if (Number.isFinite(rightBound) && natural > 0.01) {
      const available = rightBound - cur.left - 0.75
      if (available > 0 && natural > available) {
        // Mid-line: mild floor. Page edge: allow stronger shrink to avoid clip.
        const againstNeighbor =
          Number.isFinite(nextLeft) && nextLeft < pageRight - 0.01
        const minScale = againstNeighbor ? 0.82 : 0.35
        cur.scaleX = Math.max(minScale, available / natural)
      }
    }
  }

  return runs
}

async function loadPdfjs() {
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs')
  const pdfWorkerUrl = (
    await import('pdfjs-dist/legacy/build/pdf.worker.min.mjs?url')
  ).default
  pdfjs.GlobalWorkerOptions.workerSrc = pdfWorkerUrl
  return pdfjs
}

function resolveObj(store: { get: (id: string) => unknown }, objId: string): unknown {
  try {
    return store.get(objId)
  } catch {
    return null
  }
}

function imageToDataUrl(img: any): string | null {
  if (!img) return null

  const canvas = document.createElement('canvas')
  const ctx = canvas.getContext('2d')
  if (!ctx) return null

  if (img.bitmap) {
    canvas.width = img.bitmap.width || img.width
    canvas.height = img.bitmap.height || img.height
    ctx.drawImage(img.bitmap, 0, 0)
    return canvas.toDataURL('image/png')
  }

  const width = img.width
  const height = img.height
  if (!width || !height) return null
  canvas.width = width
  canvas.height = height

  if (!img.data) return null

  const src = img.data
  const kind = img.kind
  let rgba: Uint8ClampedArray

  if (kind === 3 || src.length === width * height * 4) {
    rgba =
      src instanceof Uint8ClampedArray ? src : new Uint8ClampedArray(src.buffer ? src : src)
    if (rgba.length !== width * height * 4) {
      rgba = new Uint8ClampedArray(src)
    }
  } else if (kind === 2 || src.length === width * height * 3) {
    rgba = new Uint8ClampedArray(width * height * 4)
    for (let i = 0, j = 0; i < src.length; i += 3, j += 4) {
      rgba[j] = src[i]
      rgba[j + 1] = src[i + 1]
      rgba[j + 2] = src[i + 2]
      rgba[j + 3] = 255
    }
  } else if (kind === 1) {
    rgba = new Uint8ClampedArray(width * height * 4)
    let rowSize = (width + 7) >> 3
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const byte = src[y * rowSize + (x >> 3)]
        const bit = (byte >> (7 - (x & 7))) & 1
        const v = bit ? 0 : 255
        const j = (y * width + x) * 4
        rgba[j] = v
        rgba[j + 1] = v
        rgba[j + 2] = v
        rgba[j + 3] = 255
      }
    }
  } else {
    // Fallback: treat as RGB if divisible by 3
    if (src.length % 3 === 0) {
      rgba = new Uint8ClampedArray(width * height * 4)
      for (let i = 0, j = 0; j < rgba.length && i < src.length; i += 3, j += 4) {
        rgba[j] = src[i]
        rgba[j + 1] = src[i + 1]
        rgba[j + 2] = src[i + 2]
        rgba[j + 3] = 255
      }
    } else {
      return null
    }
  }

  const pixels = new Uint8ClampedArray(rgba)
  ctx.putImageData(new ImageData(pixels, width, height), 0, 0)
  return canvas.toDataURL('image/png')
}

function unitSquareBounds(ctm: Transform, viewport: PageViewport): {
  left: number
  top: number
  width: number
  height: number
} {
  const m = multiply(viewport.transform as Transform, ctm)
  const corners: [number, number][] = [
    applyTransform([0, 0], m),
    applyTransform([1, 0], m),
    applyTransform([0, 1], m),
    applyTransform([1, 1], m),
  ]
  const xs = corners.map((c) => c[0])
  const ys = corners.map((c) => c[1])
  const left = Math.min(...xs)
  const top = Math.min(...ys)
  return {
    left,
    top,
    width: Math.max(...xs) - left,
    height: Math.max(...ys) - top,
  }
}

function rectBounds(
  x: number,
  y: number,
  w: number,
  h: number,
  ctm: Transform,
  viewport: PageViewport,
): { left: number; top: number; width: number; height: number } {
  const m = multiply(viewport.transform as Transform, ctm)
  const corners: [number, number][] = [
    applyTransform([x, y], m),
    applyTransform([x + w, y], m),
    applyTransform([x, y + h], m),
    applyTransform([x + w, y + h], m),
  ]
  const xs = corners.map((c) => c[0])
  const ys = corners.map((c) => c[1])
  const left = Math.min(...xs)
  const top = Math.min(...ys)
  return {
    left,
    top,
    width: Math.max(...xs) - left,
    height: Math.max(...ys) - top,
  }
}

async function extractGraphics(
  pdfjs: Pdfjs,
  page: PdfPage,
  viewport: PageViewport,
  options: ConvertOptions,
): Promise<{ images: PageImage[]; shapes: PageShape[] }> {
  const images: PageImage[] = []
  const shapes: PageShape[] = []
  if (!options.extractImages && !options.extractShapes) {
    return { images, shapes }
  }

  const ops = await page.getOperatorList()
  const { OPS } = pdfjs
  const stack: Transform[] = []
  let ctm: Transform = [1, 0, 0, 1, 0, 0]
  let fillColor = 'rgb(0, 0, 0)'
  let strokeColor = 'rgb(0, 0, 0)'
  let lineWidth = 1
  let pendingRect: { x: number; y: number; w: number; h: number } | null = null
  const seenImageKeys = new Set<string>()

  const addImage = (objId: string, bounds: ReturnType<typeof unitSquareBounds>) => {
    if (!options.extractImages) return
    if (bounds.width < 1 || bounds.height < 1) return

    let img =
      resolveObj(page.objs as { get: (id: string) => unknown }, objId) ??
      resolveObj(page.commonObjs as { get: (id: string) => unknown }, objId)

    // Inline image objects may be passed directly
    if (!img && typeof objId === 'object') img = objId

    const dataUrl = imageToDataUrl(img)
    if (!dataUrl) return

    const key = `${dataUrl.slice(0, 64)}:${bounds.left.toFixed(1)}:${bounds.top.toFixed(1)}:${bounds.width.toFixed(1)}`
    if (seenImageKeys.has(key)) return
    seenImageKeys.add(key)

    images.push({
      dataUrl,
      left: bounds.left,
      top: bounds.top,
      width: bounds.width,
      height: bounds.height,
    })
  }

  for (let i = 0; i < ops.fnArray.length; i++) {
    const fn = ops.fnArray[i]
    const args = ops.argsArray[i] as any[]

    switch (fn) {
      case OPS.save:
        stack.push(ctm.slice() as Transform)
        break
      case OPS.restore:
        ctm = stack.pop() || [1, 0, 0, 1, 0, 0]
        break
      case OPS.transform:
        ctm = multiply(ctm, args as number[])
        break
      case OPS.setFillRGBColor:
        fillColor = cssColor(args[0], args[1], args[2])
        break
      case OPS.setStrokeRGBColor:
        strokeColor = cssColor(args[0], args[1], args[2])
        break
      case OPS.setFillGray:
        fillColor = cssColor(args[0], args[0], args[0])
        break
      case OPS.setStrokeGray:
        strokeColor = cssColor(args[0], args[0], args[0])
        break
      case OPS.setFillCMYKColor: {
        const [c, m, y, k] = args
        fillColor = cssColor(
          1 - Math.min(1, c + k),
          1 - Math.min(1, m + k),
          1 - Math.min(1, y + k),
        )
        break
      }
      case OPS.setStrokeCMYKColor: {
        const [c, m, y, k] = args
        strokeColor = cssColor(
          1 - Math.min(1, c + k),
          1 - Math.min(1, m + k),
          1 - Math.min(1, y + k),
        )
        break
      }
      case OPS.setLineWidth:
        lineWidth = Math.max(0.25, Number(args[0]) || 1)
        break
      case OPS.rectangle:
        pendingRect = {
          x: args[0],
          y: args[1],
          w: args[2],
          h: args[3],
        }
        break
      case OPS.fill:
      case OPS.eoFill:
      case OPS.fillStroke:
      case OPS.eoFillStroke:
      case OPS.closeFillStroke:
      case OPS.closeEOFillStroke:
        if (options.extractShapes && pendingRect) {
          const b = rectBounds(
            pendingRect.x,
            pendingRect.y,
            pendingRect.w,
            pendingRect.h,
            ctm,
            viewport,
          )
          if (b.width >= 0.5 && b.height >= 0.5) {
            shapes.push({
              kind: 'rect',
              ...b,
              fill: fillColor,
              stroke:
                fn === OPS.fill || fn === OPS.eoFill ? undefined : strokeColor,
              strokeWidth:
                fn === OPS.fill || fn === OPS.eoFill
                  ? undefined
                  : lineWidth * Math.abs(ctm[0]),
            })
          }
        }
        pendingRect = null
        break
      case OPS.stroke:
      case OPS.closeStroke:
        if (options.extractShapes && pendingRect) {
          const b = rectBounds(
            pendingRect.x,
            pendingRect.y,
            pendingRect.w,
            pendingRect.h,
            ctm,
            viewport,
          )
          // Thin stroked rect → treat as border box
          if (b.width >= 0.5 && b.height >= 0.5) {
            const isLine = b.width < 1.5 || b.height < 1.5
            shapes.push({
              kind: isLine ? 'line' : 'rect',
              ...b,
              stroke: strokeColor,
              strokeWidth: Math.max(1, lineWidth * Math.abs(ctm[0])),
            })
          }
        }
        pendingRect = null
        break
      case OPS.constructPath: {
        // args: [op, pathData, minMax?] — use bbox for filled/stroked regions
        if (!options.extractShapes) break
        const pathOp = args[0]
        const minMax = args[2] as number[] | undefined
        if (!minMax || minMax.length < 4) break
        const isFill =
          pathOp === OPS.fill ||
          pathOp === OPS.eoFill ||
          pathOp === OPS.fillStroke ||
          pathOp === OPS.eoFillStroke ||
          pathOp === OPS.closeFillStroke ||
          pathOp === OPS.closeEOFillStroke
        const isStroke =
          pathOp === OPS.stroke ||
          pathOp === OPS.closeStroke ||
          pathOp === OPS.fillStroke ||
          pathOp === OPS.eoFillStroke ||
          pathOp === OPS.closeFillStroke ||
          pathOp === OPS.closeEOFillStroke
        if (!isFill && !isStroke) break

        const b = rectBounds(
          minMax[0],
          minMax[1],
          minMax[2] - minMax[0],
          minMax[3] - minMax[1],
          ctm,
          viewport,
        )
        if (b.width < 0.5 && b.height < 0.5) break
        // Skip near full-page white fills (page background)
        const pageArea = viewport.width * viewport.height
        const shapeArea = b.width * b.height
        if (isFill && shapeArea > pageArea * 0.92 && fillColor === 'rgb(255, 255, 255)') {
          break
        }
        shapes.push({
          kind: b.width < 1.5 || b.height < 1.5 ? 'line' : 'rect',
          ...b,
          fill: isFill ? fillColor : undefined,
          stroke: isStroke ? strokeColor : undefined,
          strokeWidth: isStroke ? Math.max(1, lineWidth * Math.abs(ctm[0])) : undefined,
        })
        break
      }
      case OPS.paintImageXObject:
      case OPS.paintImageMaskXObject:
        addImage(String(args[0]), unitSquareBounds(ctm, viewport))
        break
      case OPS.paintInlineImageXObject:
        addImage(args[0], unitSquareBounds(ctm, viewport))
        break
      case OPS.paintImageXObjectRepeat: {
        const objId = String(args[0])
        const scaleX = args[1]
        const scaleY = args[2]
        const positions = args[3] as number[]
        for (let p = 0; p < positions.length; p += 2) {
          const local: Transform = [scaleX, 0, 0, scaleY, positions[p], positions[p + 1]]
          addImage(objId, unitSquareBounds(multiply(ctm, local), viewport))
        }
        break
      }
      default:
        break
    }
  }

  return { images, shapes }
}

async function extractText(
  pdfjs: Pdfjs,
  page: PdfPage,
  viewport: PageViewport,
): Promise<TextRun[]> {
  const textContent = await page.getTextContent({
    includeMarkedContent: false,
  })
  const styles = textContent.styles || {}
  const runs: TextRun[] = []

  for (const item of textContent.items) {
    if (!('str' in item) || !item.str) continue

    const tx = pdfjs.Util.transform(viewport.transform, item.transform)
    const fontHeight = Math.hypot(tx[2], tx[3]) || Math.hypot(tx[0], tx[1])
    const angle = Math.atan2(tx[1], tx[0])
    const left = tx[4]
    const baseline = tx[5]
    const ascent = fontHeight * 0.8
    const top =
      Math.abs(angle) < 0.01
        ? baseline - ascent
        : baseline - ascent * Math.cos(angle)

    const width = Math.max((item.width || 0) * viewport.scale, 0)
    const height = fontHeight

    const style = styles[item.fontName] as { fontFamily?: string } | undefined
    const mapped = mapFont(item.fontName || '', style?.fontFamily)

    if (!item.str.trim() && width < 0.5) continue

    const fontSize = Math.max(height, 1)

    runs.push({
      str: item.str,
      left,
      top,
      baseline,
      fontSize,
      width: Math.max(width, 0.5),
      height: Math.max(height, 1),
      fontFamily: mapped.fontFamily,
      fontWeight: mapped.fontWeight,
      fontStyle: mapped.fontStyle,
      color: '#111111',
      rotate: (angle * 180) / Math.PI,
      scaleX: 1,
    })
  }

  return fitTextRuns(runs, Math.floor(viewport.width))
}

function buildCss(layout: LayoutMode, renderStyle: RenderStyle): string {
  const base = [
    '.pdf-embed{box-sizing:border-box;width:100%;max-width:100%;color:#111;font-family:system-ui,-apple-system,sans-serif;}',
    '.pdf-embed *,.pdf-embed *::before,.pdf-embed *::after{box-sizing:border-box;}',
    '.pdf-embed .pdf-page{width:100%;max-width:100%;margin:0 auto;position:relative;}',
    '.pdf-embed .pdf-page-frame{position:relative;width:100%;height:0;padding-bottom:calc(var(--pdf-h) / var(--pdf-w) * 100%);overflow:hidden;background:#fff;box-shadow:0 1px 4px rgba(0,0,0,.14);}',
    '.pdf-embed .pdf-page-inner{position:absolute;left:0;top:0;transform-origin:0 0;background:#fff;}',
    '.pdf-embed .pdf-page-bg{position:absolute;inset:0;width:100%;height:100%;display:block;user-select:none;pointer-events:none;}',
    '.pdf-embed .pdf-shape{position:absolute;}',
    '.pdf-embed .pdf-image{position:absolute;display:block;max-width:none;}',
    '.pdf-embed .pdf-text{position:absolute;white-space:pre;line-height:1;margin:0;padding:0;transform-origin:0 0;transform:rotate(var(--pdf-rotate,0deg)) scaleX(var(--pdf-scale-x,1));}',
    '.pdf-embed .pdf-sr-text{position:absolute;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;clip:rect(0,0,0,0);white-space:nowrap;border:0;}',
    '@media print{.pdf-embed .pdf-page-frame{box-shadow:none;}.pdf-embed .pdf-page{page-break-after:always;}}',
  ]

  if (renderStyle === 'visual') {
    base.push(
      '.pdf-embed[data-style="visual"] .pdf-text{color:transparent !important;cursor:text;}',
      '.pdf-embed[data-style="visual"] .pdf-page-inner{background:transparent;}',
    )
  }

  if (layout === 'vertical') {
    base.push('.pdf-embed[data-layout="vertical"] .pdf-page{margin:0 auto 28px;}')
    return base.join('')
  }

  base.push(
    '.pdf-embed[data-layout="carousel"]{display:block;width:100%;}',
    '.pdf-embed[data-layout="carousel"] .pdf-carousel-stage{display:flex;align-items:center;gap:12px;width:100%;}',
    '.pdf-embed[data-layout="carousel"] .pdf-carousel-viewport{flex:1 1 auto;min-width:0;width:100%;}',
    '.pdf-embed[data-layout="carousel"] .pdf-page{width:100%;}',
    '.pdf-embed[data-layout="carousel"] .pdf-page.is-hidden{display:none;}',
    '.pdf-embed[data-layout="carousel"] .pdf-nav{appearance:none;border:0;width:48px;height:48px;border-radius:999px;background:#24302c;color:#f7f3eb;font-size:1.7rem;line-height:1;cursor:pointer;display:inline-flex;align-items:center;justify-content:center;flex:0 0 auto;transition:opacity .15s ease,background .15s ease;}',
    '.pdf-embed[data-layout="carousel"] .pdf-nav:hover:not(:disabled){background:#3a4a44;}',
    '.pdf-embed[data-layout="carousel"] .pdf-nav:disabled{opacity:.28;cursor:default;}',
    '.pdf-embed[data-layout="carousel"] .pdf-carousel-meta{display:flex;align-items:center;justify-content:center;gap:10px;margin-top:14px;color:#44514c;font-size:.92rem;line-height:1.4;}',
    '.pdf-embed[data-layout="carousel"] .pdf-page-label{min-width:4.5rem;text-align:center;font-variant-numeric:tabular-nums;}',
    '@media (max-width:640px){.pdf-embed[data-layout="carousel"] .pdf-carousel-stage{gap:6px;}.pdf-embed[data-layout="carousel"] .pdf-nav{width:36px;height:36px;font-size:1.35rem;}}',
  )
  return base.join('')
}

/** Scale page inner so PDF width exactly matches the frame width. */
function buildPageScaleScript(): string {
  return `<script>(function(){function pageWidth(page){return parseFloat(page.style.getPropertyValue('--pdf-w'))||0;}function scalePage(page){var pdfW=pageWidth(page);var inner=page.querySelector('.pdf-page-inner');var frame=page.querySelector('.pdf-page-frame');if(!inner||!frame||!(pdfW>0))return;var host=page.closest('.pdf-carousel-viewport')||page;var cw=host.clientWidth;if(!(cw>0))cw=frame.clientWidth;if(!(cw>0))return;inner.style.transform='scale('+(cw/pdfW)+')';}function scaleAll(){document.querySelectorAll('.pdf-embed .pdf-page').forEach(scalePage);}function schedule(){requestAnimationFrame(function(){requestAnimationFrame(scaleAll);});}schedule();window.addEventListener('resize',schedule);if(typeof ResizeObserver!=='undefined'){document.querySelectorAll('.pdf-embed, .pdf-carousel-viewport, .pdf-page-frame').forEach(function(el){try{new ResizeObserver(schedule).observe(el);}catch(e){}});}window.__pdfEmbedScaleAll=schedule;})();</script>`
}

function buildCarouselScript(): string {
  return `<script>(function(){var roots=document.querySelectorAll('.pdf-embed[data-layout="carousel"]');roots.forEach(function(root){if(root.getAttribute('data-carousel-ready'))return;root.setAttribute('data-carousel-ready','1');var pages=[].slice.call(root.querySelectorAll('.pdf-page'));if(!pages.length)return;var prev=root.querySelector('.pdf-prev');var next=root.querySelector('.pdf-next');var label=root.querySelector('.pdf-page-label');var i=Math.max(0,pages.findIndex(function(p){return !p.classList.contains('is-hidden');}));if(i<0)i=0;function show(n){i=(n+pages.length)%pages.length;pages.forEach(function(p,idx){p.classList.toggle('is-hidden',idx!==i);p.classList.toggle('is-active',idx===i);});if(label)label.textContent=(i+1)+' / '+pages.length;if(prev)prev.disabled=pages.length<2;if(next)next.disabled=pages.length<2;if(window.__pdfEmbedScaleAll)window.__pdfEmbedScaleAll();}if(prev)prev.addEventListener('click',function(){show(i-1);});if(next)next.addEventListener('click',function(){show(i+1);});root.addEventListener('keydown',function(e){if(e.key==='ArrowLeft'){e.preventDefault();show(i-1);}if(e.key==='ArrowRight'){e.preventDefault();show(i+1);}});root.tabIndex=0;show(i);});})();</script>`
}

/** Re-fit text using the fonts actually available in the viewing browser. */
function buildTextFitScript(): string {
  return `<script>(function(){function fitPage(page){var canvas=document.createElement('canvas');var ctx=canvas.getContext('2d');if(!ctx)return;var pageW=parseFloat(page.style.getPropertyValue('--pdf-w'))||0;var pageRight=pageW>0?pageW-0.5:Infinity;var nodes=[].slice.call(page.querySelectorAll('.pdf-text[data-expected-width]'));var items=nodes.map(function(el){var cs=getComputedStyle(el);var size=parseFloat(cs.fontSize)||12;ctx.font=((cs.fontStyle||'normal')+' '+(cs.fontWeight||'400')+' '+size+'px '+cs.fontFamily).replace(/\\s+/g,' ').trim();var natural=ctx.measureText(el.textContent||'').width;var left=parseFloat(el.style.left)||0;var baseline=parseFloat(el.getAttribute('data-baseline'));if(!isFinite(baseline))baseline=(parseFloat(el.style.top)||0)+size*0.8;el.style.setProperty('--pdf-scale-x','1');return{el:el,left:left,baseline:baseline,size:size,natural:natural};});items.sort(function(a,b){return a.baseline-b.baseline||a.left-b.left;});for(var i=0;i<items.length;i++){var cur=items[i];var nextLeft=Infinity;var tol=Math.max(1.5,cur.size*0.22);for(var j=i+1;j<items.length;j++){var cand=items[j];if(cand.baseline-cur.baseline>tol)break;if(Math.abs(cand.baseline-cur.baseline)>tol)continue;if(cand.left>cur.left+0.2){nextLeft=cand.left;break;}}var rightBound=Math.min(nextLeft,pageRight);if(isFinite(rightBound)&&cur.natural>0.01){var avail=rightBound-cur.left-0.75;if(avail>0&&cur.natural>avail){var againstNeighbor=isFinite(nextLeft)&&nextLeft<pageRight-0.01;var minScale=againstNeighbor?0.82:0.35;cur.el.style.setProperty('--pdf-scale-x',String(Math.max(minScale,avail/cur.natural)));}}}}document.querySelectorAll('.pdf-embed .pdf-page').forEach(fitPage);})();</script>`
}

function pagePlainText(texts: TextRun[]): string {
  // PDF.js items usually already include spacing; join as-is then tidy.
  return texts
    .map((t) => t.str)
    .join('')
    .replace(/\u0000/g, '')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

function buildPageHtml(
  page: ConvertedPage,
  index: number,
  layout: LayoutMode,
  renderStyle: RenderStyle,
  pageCount: number,
): string {
  const hidden =
    layout === 'carousel' && index > 0 ? ' is-hidden' : layout === 'carousel' ? ' is-active' : ''

  let contentHtml = ''

  if (renderStyle === 'visual') {
    const bg = page.pageImage
      ? `<img class="pdf-page-bg" src="${page.pageImage}" alt="" width="${page.width}" height="${page.height}" draggable="false" aria-hidden="true" />`
      : ''
    // Positioned overlay for mouse selection/copy — hidden from assistive tech to avoid double reading
    const textsHtml = page.texts
      .map((t) => {
        const style = [
          `left:${t.left.toFixed(2)}px`,
          `top:${t.top.toFixed(2)}px`,
          `font-size:${t.fontSize.toFixed(2)}px`,
          `font-family:${t.fontFamily}`,
          `font-weight:${t.fontWeight}`,
          `font-style:${t.fontStyle}`,
          `--pdf-scale-x:${t.scaleX.toFixed(4)}`,
          `--pdf-rotate:${t.rotate.toFixed(2)}deg`,
        ].join(';')
        return `<span class="pdf-text" style="${style}">${escapeHtml(t.str)}</span>`
      })
      .join('')
    const plain = pagePlainText(page.texts)
    const srText = plain
      ? `<div class="pdf-sr-text">Page ${index + 1} of ${pageCount}. ${escapeHtml(plain)}</div>`
      : `<div class="pdf-sr-text">Page ${index + 1} of ${pageCount}.</div>`
    contentHtml =
      bg +
      `<div class="pdf-text-layer" aria-hidden="true">${textsHtml}</div>` +
      srText
  } else {
    const shapesHtml = page.shapes
      .map((s) => {
        const style = [
          `left:${s.left.toFixed(2)}px`,
          `top:${s.top.toFixed(2)}px`,
          `width:${Math.max(s.width, 0.5).toFixed(2)}px`,
          `height:${Math.max(s.height, 0.5).toFixed(2)}px`,
          s.fill ? `background:${s.fill}` : '',
          s.stroke
            ? `border:${(s.strokeWidth || 1).toFixed(2)}px solid ${s.stroke}`
            : '',
        ]
          .filter(Boolean)
          .join(';')
        return `<div class="pdf-shape" style="${style}" aria-hidden="true"></div>`
      })
      .join('')

    const imagesHtml = page.images
      .map(
        (img, i) =>
          `<img class="pdf-image" src="${img.dataUrl}" alt="" width="${Math.round(img.width)}" height="${Math.round(img.height)}" style="left:${img.left.toFixed(2)}px;top:${img.top.toFixed(2)}px;width:${img.width.toFixed(2)}px;height:${img.height.toFixed(2)}px;" loading="${index === 0 && i === 0 ? 'eager' : 'lazy'}" />`,
      )
      .join('')

    const textsHtml = page.texts
      .map((t) => {
        const style = [
          `left:${t.left.toFixed(2)}px`,
          `top:${t.top.toFixed(2)}px`,
          `font-size:${t.fontSize.toFixed(2)}px`,
          `font-family:${t.fontFamily}`,
          `font-weight:${t.fontWeight}`,
          `font-style:${t.fontStyle}`,
          `color:${t.color}`,
          `--pdf-scale-x:${t.scaleX.toFixed(4)}`,
          `--pdf-rotate:${t.rotate.toFixed(2)}deg`,
        ].join(';')
        return `<span class="pdf-text" data-expected-width="${t.width.toFixed(2)}" data-baseline="${t.baseline.toFixed(2)}" style="${style}">${escapeHtml(t.str)}</span>`
      })
      .join('')

    contentHtml = shapesHtml + imagesHtml + textsHtml
  }

  return [
    `<section class="pdf-page${hidden}" data-page="${index + 1}" style="--pdf-w:${page.width};--pdf-h:${page.height};" aria-label="Page ${index + 1} of ${pageCount}">`,
    `<div class="pdf-page-frame">`,
    `<div class="pdf-page-inner" style="width:${page.width}px;height:${page.height}px;">`,
    contentHtml,
    `</div>`,
    `</div>`,
    `</section>`,
  ].join('')
}

export function buildHtml(
  pages: ConvertedPage[],
  options: Pick<ConvertOptions, 'mode' | 'title' | 'layout' | 'renderStyle'>,
): string {
  const layout = options.layout || 'vertical'
  const renderStyle = options.renderStyle || 'structured'
  const pagesHtml = pages
    .map((page, i) => buildPageHtml(page, i, layout, renderStyle, pages.length))
    .join('\n')

  let body: string
  if (layout === 'carousel') {
    body = [
      `<article class="pdf-embed" data-layout="carousel" data-style="${renderStyle}" data-pages="${pages.length}">`,
      `<div class="pdf-carousel-stage">`,
      `<button type="button" class="pdf-nav pdf-prev" aria-label="Previous page">&#8249;</button>`,
      `<div class="pdf-carousel-viewport">`,
      pagesHtml,
      `</div>`,
      `<button type="button" class="pdf-nav pdf-next" aria-label="Next page">&#8250;</button>`,
      `</div>`,
      `<div class="pdf-carousel-meta"><span class="pdf-page-label">1 / ${pages.length}</span></div>`,
      `</article>`,
      renderStyle === 'structured' ? buildTextFitScript() : '',
      buildPageScaleScript(),
      buildCarouselScript(),
    ]
      .filter(Boolean)
      .join('\n')
  } else {
    body = [
      `<article class="pdf-embed" data-layout="vertical" data-style="${renderStyle}" data-pages="${pages.length}">`,
      pagesHtml,
      `</article>`,
      renderStyle === 'structured' ? buildTextFitScript() : '',
      buildPageScaleScript(),
    ]
      .filter(Boolean)
      .join('\n')
  }

  const css = buildCss(layout, renderStyle)

  if (options.mode === 'snippet') {
    return `<style>${css}</style>\n${body}`
  }

  const title = escapeAttr(options.title || 'Converted PDF')
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>${title}</title>
<style>
html,body{margin:0;padding:0;background:#ece8e1;}
body{padding:16px 12px;}
${css}
</style>
</head>
<body>
${body}
</body>
</html>`
}

async function renderPageImage(
  page: PdfPage,
  viewport: PageViewport,
): Promise<string> {
  const canvas = document.createElement('canvas')
  const context = canvas.getContext('2d')
  if (!context) throw new Error('Could not create canvas context')
  canvas.width = Math.floor(viewport.width)
  canvas.height = Math.floor(viewport.height)
  await page.render({
    canvas,
    canvasContext: context,
    viewport,
  }).promise
  return canvas.toDataURL('image/png')
}

export async function convertPdf(
  data: ArrayBuffer,
  options: Partial<ConvertOptions> = {},
  onProgress?: (progress: ConvertProgress) => void,
): Promise<ConvertResult> {
  const opts: ConvertOptions = { ...DEFAULT_OPTIONS, ...options }
  const pdfjs = await loadPdfjs()
  const loadingTask = pdfjs.getDocument({
    data,
    isOffscreenCanvasSupported: false,
  } as any)
  const pdf = await loadingTask.promise
  const pages: ConvertedPage[] = []

  for (let i = 1; i <= pdf.numPages; i++) {
    onProgress?.({ current: i, total: pdf.numPages })
    const page = await pdf.getPage(i)
    const viewport = page.getViewport({ scale: opts.scale })
    const texts = await extractText(pdfjs, page, viewport)

    if (opts.renderStyle === 'visual') {
      const pageImage = await renderPageImage(page, viewport)
      pages.push({
        width: Math.floor(viewport.width),
        height: Math.floor(viewport.height),
        texts,
        images: [],
        shapes: [],
        pageImage,
      })
    } else {
      const graphics = await extractGraphics(pdfjs, page, viewport, opts)
      pages.push({
        width: Math.floor(viewport.width),
        height: Math.floor(viewport.height),
        texts,
        images: graphics.images,
        shapes: graphics.shapes,
      })
    }
  }

  const html = buildHtml(pages, opts)
  const stats = {
    textRuns: pages.reduce((n, p) => n + p.texts.length, 0),
    images:
      opts.renderStyle === 'visual'
        ? pages.filter((p) => p.pageImage).length
        : pages.reduce((n, p) => n + p.images.length, 0),
    shapes: pages.reduce((n, p) => n + p.shapes.length, 0),
  }

  return {
    pages,
    html,
    pageCount: pages.length,
    renderStyle: opts.renderStyle,
    stats,
  }
}

export { DEFAULT_OPTIONS }

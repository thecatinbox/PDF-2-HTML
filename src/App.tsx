import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ChangeEvent,
  type DragEvent,
} from 'react'
import {
  buildHtml,
  convertPdf,
  type ConvertOptions,
  type ConvertResult,
  type LayoutMode,
  type OutputMode,
  type RenderStyle,
} from './lib/convert'
import { getInitialLocale, persistLocale, t, type Locale } from './i18n'
import './App.css'

type Status = 'idle' | 'converting' | 'done' | 'error'

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`
}

export default function App() {
  const inputRef = useRef<HTMLInputElement>(null)
  const [locale, setLocale] = useState<Locale>(() => getInitialLocale())
  const m = t(locale)

  const [file, setFile] = useState<File | null>(null)
  const [status, setStatus] = useState<Status>('idle')
  const [progress, setProgress] = useState({ current: 0, total: 0 })
  const [result, setResult] = useState<ConvertResult | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [errorKey, setErrorKey] = useState<'pleaseChoosePdf' | 'popupBlocked' | 'generic' | null>(
    null,
  )
  const [copied, setCopied] = useState(false)
  const [dragging, setDragging] = useState(false)

  const [scale, setScale] = useState(1.5)
  const [extractImages, setExtractImages] = useState(true)
  const [extractShapes, setExtractShapes] = useState(true)
  const [mode, setMode] = useState<OutputMode>('document')
  const [layout, setLayout] = useState<LayoutMode>('vertical')
  const [renderStyle, setRenderStyle] = useState<RenderStyle>('structured')
  const [previewTab, setPreviewTab] = useState<'preview' | 'code'>('preview')

  useEffect(() => {
    document.documentElement.lang = locale === 'zh' ? 'zh-CN' : 'en'
    document.title = m.documentTitle
    persistLocale(locale)
  }, [locale, m.documentTitle])

  const rebuildOutput = useCallback(
    (nextMode: OutputMode, nextLayout: LayoutMode, nextStyle: RenderStyle) => {
      if (!result) return
      const html = buildHtml(result.pages, {
        mode: nextMode,
        layout: nextLayout,
        renderStyle: nextStyle,
        title: file?.name.replace(/\.pdf$/i, ''),
      })
      setResult({ ...result, html, renderStyle: nextStyle })
    },
    [result, file],
  )

  const runConvert = useCallback(
    async (pdfFile: File, overrides?: Partial<ConvertOptions>) => {
      setFile(pdfFile)
      setStatus('converting')
      setError(null)
      setErrorKey(null)
      setResult(null)
      setCopied(false)
      setProgress({ current: 0, total: 0 })

      const opts: ConvertOptions = {
        scale,
        extractImages,
        extractShapes,
        mode,
        layout,
        renderStyle,
        title: pdfFile.name.replace(/\.pdf$/i, ''),
        ...overrides,
      }

      try {
        const buffer = await pdfFile.arrayBuffer()
        const converted = await convertPdf(buffer, opts, setProgress)
        setResult(converted)
        setStatus('done')
        setPreviewTab('preview')
      } catch (err) {
        console.error(err)
        setStatus('error')
        setErrorKey('generic')
        setError(err instanceof Error ? err.message : null)
      }
    },
    [scale, extractImages, extractShapes, mode, layout, renderStyle],
  )

  const onFile = (next: File | undefined | null) => {
    if (!next) return
    if (next.type !== 'application/pdf' && !next.name.toLowerCase().endsWith('.pdf')) {
      setErrorKey('pleaseChoosePdf')
      setError(null)
      setStatus('error')
      return
    }
    void runConvert(next)
  }

  const onInputChange = (e: ChangeEvent<HTMLInputElement>) => {
    onFile(e.target.files?.[0])
    e.target.value = ''
  }

  const onDrop = (e: DragEvent) => {
    e.preventDefault()
    setDragging(false)
    onFile(e.dataTransfer.files?.[0])
  }

  const handleModeChange = (next: OutputMode) => {
    setMode(next)
    rebuildOutput(next, layout, renderStyle)
  }

  const handleLayoutChange = (next: LayoutMode) => {
    setLayout(next)
    rebuildOutput(mode, next, renderStyle)
  }

  const handleRenderStyleChange = (next: RenderStyle) => {
    setRenderStyle(next)
    if (!file) return
    void runConvert(file, { renderStyle: next })
  }

  const handleScaleChange = (next: number) => {
    setScale(next)
    if (!file || status === 'converting') return
    void runConvert(file, { scale: next })
  }

  const copyCode = async () => {
    if (!result) return
    await navigator.clipboard.writeText(result.html)
    setCopied(true)
    window.setTimeout(() => setCopied(false), 2000)
  }

  const previewDocumentHtml = () => {
    if (!result) return ''
    if (mode === 'document') return result.html
    return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>${(file?.name || 'document').replace(/\.pdf$/i, '')} — preview</title>
<style>html,body{margin:0;padding:0;background:#ece8e1;}body{padding:12px;}</style>
</head>
<body>
${result.html}
</body>
</html>`
  }

  const downloadHtml = () => {
    if (!result) return
    const base = (file?.name || 'document').replace(/\.pdf$/i, '')
    const blob = new Blob([result.html], { type: 'text/html;charset=utf-8' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = `${base}_${layout}.html`
    a.click()
    URL.revokeObjectURL(url)
  }

  const openInNewWindow = () => {
    if (!result) return
    const html = previewDocumentHtml()
    const blob = new Blob([html], { type: 'text/html;charset=utf-8' })
    const url = URL.createObjectURL(blob)
    const win = window.open(url, '_blank', 'noopener,noreferrer')
    if (!win) {
      URL.revokeObjectURL(url)
      setErrorKey('popupBlocked')
      setError(null)
      return
    }
    window.setTimeout(() => URL.revokeObjectURL(url), 60_000)
  }

  const htmlSize = result ? new Blob([result.html]).size : 0
  const isStructured = renderStyle === 'structured'
  const errorText =
    errorKey === 'pleaseChoosePdf'
      ? m.pleaseChoosePdf
      : errorKey === 'popupBlocked'
        ? m.popupBlocked
        : errorKey === 'generic'
          ? error || m.conversionFailed
          : error

  return (
    <div className="app">
      <div className="atmosphere" aria-hidden="true" />

      <header className="top">
        <div className="top-row">
          <div className="brand">
            <span className="brand-mark" aria-hidden="true" />
            <h1>Layr</h1>
          </div>
          <div className="lang-switch" role="group" aria-label={m.langSwitch}>
            <button
              type="button"
              className={locale === 'en' ? 'active' : ''}
              onClick={() => setLocale('en')}
              aria-pressed={locale === 'en'}
            >
              EN
            </button>
            <button
              type="button"
              className={locale === 'zh' ? 'active' : ''}
              onClick={() => setLocale('zh')}
              aria-pressed={locale === 'zh'}
            >
              中文
            </button>
          </div>
        </div>
        <p className="tagline">{m.tagline}</p>
      </header>

      <main className="layout">
        <section className="panel controls">
          <div
            className={`dropzone ${dragging ? 'is-dragging' : ''} ${status === 'converting' ? 'is-busy' : ''}`}
            onDragOver={(e) => {
              e.preventDefault()
              setDragging(true)
            }}
            onDragLeave={() => setDragging(false)}
            onDrop={onDrop}
            onClick={() => status !== 'converting' && inputRef.current?.click()}
            role="button"
            tabIndex={0}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault()
                inputRef.current?.click()
              }
            }}
          >
            <input
              ref={inputRef}
              type="file"
              accept="application/pdf,.pdf"
              onChange={onInputChange}
              hidden
            />
            {status === 'converting' ? (
              <div className="drop-copy">
                <p className="drop-title">
                  {renderStyle === 'visual' ? m.renderingPages : m.extractingContent}
                </p>
                <p className="drop-sub">
                  {progress.total
                    ? m.pageOf(progress.current, progress.total)
                    : m.readingPdf}
                </p>
                <div className="progress" aria-hidden="true">
                  <div
                    className="progress-bar"
                    style={{
                      width: progress.total
                        ? `${(progress.current / progress.total) * 100}%`
                        : '12%',
                    }}
                  />
                </div>
              </div>
            ) : (
              <div className="drop-copy">
                <p className="drop-title">{m.dropTitle}</p>
                <p className="drop-sub">{m.dropSub}</p>
              </div>
            )}
          </div>

          {file && (
            <div className="file-meta">
              <span className="file-name">{file.name}</span>
              <span className="file-size">{formatBytes(file.size)}</span>
            </div>
          )}

          {errorText && <p className="error">{errorText}</p>}

          <div className="settings">
            <h2>{m.output}</h2>

            <div className="field">
              <span>{m.renderStyle}</span>
              <div className="segmented" role="group" aria-label={m.renderStyle}>
                <button
                  type="button"
                  className={renderStyle === 'visual' ? 'active' : ''}
                  onClick={() => handleRenderStyleChange('visual')}
                  disabled={status === 'converting'}
                >
                  {m.visual}
                </button>
                <button
                  type="button"
                  className={renderStyle === 'structured' ? 'active' : ''}
                  onClick={() => handleRenderStyleChange('structured')}
                  disabled={status === 'converting'}
                >
                  {m.structured}
                </button>
              </div>
              <p className="field-hint">
                {renderStyle === 'visual' ? m.visualHint : m.structuredHint}
              </p>
            </div>

            <div className="field">
              <span>{m.pageLayout}</span>
              <div className="segmented" role="group" aria-label={m.pageLayout}>
                <button
                  type="button"
                  className={layout === 'vertical' ? 'active' : ''}
                  onClick={() => handleLayoutChange('vertical')}
                >
                  {m.vertical}
                </button>
                <button
                  type="button"
                  className={layout === 'carousel' ? 'active' : ''}
                  onClick={() => handleLayoutChange('carousel')}
                >
                  {m.carousel}
                </button>
              </div>
            </div>

            <div className="field">
              <span>{m.embedFormat}</span>
              <div className="segmented" role="group" aria-label={m.embedFormat}>
                <button
                  type="button"
                  className={mode === 'snippet' ? 'active' : ''}
                  onClick={() => handleModeChange('snippet')}
                >
                  {m.snippet}
                </button>
                <button
                  type="button"
                  className={mode === 'document' ? 'active' : ''}
                  onClick={() => handleModeChange('document')}
                >
                  {m.fullHtml}
                </button>
              </div>
            </div>

            <div className="field">
              <span>{m.layoutScale}</span>
              <div className="segmented" role="group" aria-label={m.layoutScale}>
                {[1, 1.25, 1.5, 2].map((s) => (
                  <button
                    key={s}
                    type="button"
                    className={scale === s ? 'active' : ''}
                    onClick={() => handleScaleChange(s)}
                    disabled={status === 'converting'}
                  >
                    {s}×
                  </button>
                ))}
              </div>
              <p className="field-hint">{m.layoutScaleHint}</p>
            </div>

            {isStructured && (
              <>
                <label className="toggle">
                  <input
                    type="checkbox"
                    checked={extractImages}
                    onChange={(e) => setExtractImages(e.target.checked)}
                    disabled={status === 'converting'}
                  />
                  <span>{m.extractImages}</span>
                </label>

                <label className="toggle">
                  <input
                    type="checkbox"
                    checked={extractShapes}
                    onChange={(e) => setExtractShapes(e.target.checked)}
                    disabled={status === 'converting'}
                  />
                  <span>{m.extractShapes}</span>
                </label>
              </>
            )}

            {file && status !== 'converting' && (
              <button
                type="button"
                className="btn secondary"
                onClick={() => void runConvert(file)}
              >
                {m.reconvert}
              </button>
            )}
          </div>
        </section>

        <section className="panel result">
          {!result ? (
            <div className="empty">
              <p>{m.emptyLead}</p>
              <ul>
                <li>
                  <strong>{m.visual}</strong> — {m.emptyVisual}
                </li>
                <li>
                  <strong>{m.structured}</strong> — {m.emptyStructured}
                </li>
                <li>{m.emptyLayout}</li>
              </ul>
            </div>
          ) : (
            <>
              <div className="result-bar">
                <div className="result-stats">
                  <span>{m.pages(result.pageCount)}</span>
                  <span>{m.textRuns(result.stats.textRuns)}</span>
                  <span>
                    {renderStyle === 'visual'
                      ? m.pageImages(result.stats.images)
                      : m.images(result.stats.images)}
                  </span>
                  {isStructured && <span>{m.shapes(result.stats.shapes)}</span>}
                  <span>{formatBytes(htmlSize)}</span>
                  <span>{layout === 'carousel' ? m.carousel : m.vertical}</span>
                </div>
                <div className="result-actions">
                  <button type="button" className="btn primary" onClick={() => void copyCode()}>
                    {copied ? m.copied : m.copyHtml}
                  </button>
                  <button type="button" className="btn secondary" onClick={openInNewWindow}>
                    {m.openWindow}
                  </button>
                  <button type="button" className="btn secondary" onClick={downloadHtml}>
                    {m.download}
                  </button>
                </div>
              </div>

              <div className="tabs">
                <button
                  type="button"
                  className={previewTab === 'preview' ? 'active' : ''}
                  onClick={() => setPreviewTab('preview')}
                >
                  {m.preview}
                </button>
                <button
                  type="button"
                  className={previewTab === 'code' ? 'active' : ''}
                  onClick={() => setPreviewTab('code')}
                >
                  {m.htmlCode}
                </button>
              </div>

              {previewTab === 'preview' ? (
                <div className="preview-frame">
                  <iframe
                    title={m.previewTitle}
                    srcDoc={previewDocumentHtml()}
                    sandbox="allow-scripts"
                  />
                </div>
              ) : (
                <pre className="code-view">
                  <code>{result.html}</code>
                </pre>
              )}
            </>
          )}
        </section>
      </main>

      <footer className="foot">
        <p>{m.footer}</p>
      </footer>
    </div>
  )
}

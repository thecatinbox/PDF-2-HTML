export type Locale = 'en' | 'zh'

const STORAGE_KEY = 'layr-locale'

export function getInitialLocale(): Locale {
  try {
    const saved = localStorage.getItem(STORAGE_KEY)
    if (saved === 'en' || saved === 'zh') return saved
  } catch {
    /* ignore */
  }
  if (typeof navigator !== 'undefined' && navigator.language.toLowerCase().startsWith('zh')) {
    return 'zh'
  }
  return 'en'
}

export function persistLocale(locale: Locale) {
  try {
    localStorage.setItem(STORAGE_KEY, locale)
  } catch {
    /* ignore */
  }
}

const en = {
  tagline: 'PDF → embeddable HTML. Choose visual page images or structured HTML text.',
  langSwitch: 'Language',
  dropTitle: 'Drop a PDF here',
  dropSub: 'or click to browse — conversion stays in your browser',
  renderingPages: 'Rendering pages…',
  extractingContent: 'Extracting content…',
  pageOf: (current: number, total: number) => `Page ${current} of ${total}`,
  readingPdf: 'Reading PDF',
  pleaseChoosePdf: 'Please choose a PDF file.',
  conversionFailed: 'Conversion failed',
  popupBlocked: 'Pop-up blocked. Allow pop-ups for this site to open the preview.',
  output: 'Output',
  renderStyle: 'Render style',
  visual: 'Visual',
  structured: 'Structured',
  visualHint: 'Page screenshots + invisible text (selectable & screen-reader readable)',
  structuredHint: 'Real HTML text, extracted images, and shapes',
  pageLayout: 'Page layout',
  vertical: 'Vertical',
  carousel: 'Carousel',
  embedFormat: 'Embed format',
  snippet: 'Snippet',
  fullHtml: 'Full HTML',
  layoutScale: 'Export resolution',
  layoutScaleHint:
    'Conversion detail only — preview always fits the panel width. Higher = sharper Visual pages & larger HTML. Changing this re-converts automatically.',
  extractImages: 'Extract embedded images',
  extractShapes: 'Extract rectangles / lines',
  reconvert: 'Re-convert with settings',
  emptyLead: 'Convert a PDF into embeddable HTML — visual or structured.',
  emptyVisual: 'faithful page images with selectable text overlay',
  emptyStructured: 'real HTML text, images, and shapes',
  emptyLayout: 'Choose Vertical scroll or Carousel paging for the output',
  pages: (n: number) => `${n} page${n === 1 ? '' : 's'}`,
  textRuns: (n: number) => `${n} text runs`,
  pageImages: (n: number) => `${n} page images`,
  images: (n: number) => `${n} images`,
  shapes: (n: number) => `${n} shapes`,
  copied: 'Copied',
  copyHtml: 'Copy HTML',
  openWindow: 'Open in new window',
  download: 'Download',
  preview: 'Preview',
  htmlCode: 'HTML code',
  previewTitle: 'HTML preview',
  footer: 'Files never leave this device. Conversion runs in your browser with PDF.js.',
  documentTitle: 'Layr — PDF to structured HTML',
}

const zh: typeof en = {
  tagline: 'PDF → 可嵌入 HTML。可选视觉整页截图，或结构化 HTML 文本。',
  langSwitch: '语言',
  dropTitle: '将 PDF 拖到此处',
  dropSub: '或点击选择文件 — 转换全程在浏览器本地完成',
  renderingPages: '正在渲染页面…',
  extractingContent: '正在提取内容…',
  pageOf: (current: number, total: number) => `第 ${current} / ${total} 页`,
  readingPdf: '正在读取 PDF',
  pleaseChoosePdf: '请选择 PDF 文件。',
  conversionFailed: '转换失败',
  popupBlocked: '弹窗被拦截。请允许本站弹窗以打开预览。',
  output: '输出',
  renderStyle: '渲染风格',
  visual: '视觉',
  structured: '结构化',
  visualHint: '整页截图 + 隐形文字（可选中，并支持读屏）',
  structuredHint: '真实 HTML 文字、提取的图片与图形',
  pageLayout: '页面布局',
  vertical: '纵向',
  carousel: '轮播',
  embedFormat: '嵌入格式',
  snippet: '片段',
  fullHtml: '完整 HTML',
  layoutScale: '导出分辨率',
  layoutScaleHint:
    '只影响转换精度，预览仍会铺满面板宽度。数值越高，视觉模式越清晰、HTML 体积越大。修改后会自动重新转换。',
  extractImages: '提取嵌入图片',
  extractShapes: '提取矩形 / 线条',
  reconvert: '使用当前设置重新转换',
  emptyLead: '将 PDF 转为可嵌入的 HTML — 视觉或结构化。',
  emptyVisual: '忠实的整页图像，带可选中文字层',
  emptyStructured: '真实 HTML 文字、图片与图形',
  emptyLayout: '输出可选纵向滚动或轮播翻页',
  pages: (n: number) => `${n} 页`,
  textRuns: (n: number) => `${n} 段文字`,
  pageImages: (n: number) => `${n} 页图像`,
  images: (n: number) => `${n} 张图片`,
  shapes: (n: number) => `${n} 个图形`,
  copied: '已复制',
  copyHtml: '复制 HTML',
  openWindow: '在新窗口打开',
  download: '下载',
  preview: '预览',
  htmlCode: 'HTML 代码',
  previewTitle: 'HTML 预览',
  footer: '文件不会离开本机。转换在浏览器中通过 PDF.js 完成。',
  documentTitle: 'Layr — PDF 转结构化 HTML',
}

export type Messages = typeof en

export function t(locale: Locale): Messages {
  return locale === 'zh' ? zh : en
}

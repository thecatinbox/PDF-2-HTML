# Layr — PDF → embeddable HTML

Browser-based converter that turns a PDF into **self-contained HTML** you can embed, preview, or download. Conversion runs entirely on your device with [PDF.js](https://mozilla.github.io/pdf.js/) — files never leave the browser.

> Not a live PDF viewer. The app parses the PDF once and exports static HTML.

## Features

- **Two render styles**
  - **Visual** — full-page screenshots plus an invisible text layer (selectable / copyable) and screen-reader plain text
  - **Structured** — real HTML text, extracted embedded images, and basic rectangles/lines, positioned to match the layout
- **Page layout** — vertical stack or carousel (prev/next + arrow keys)
- **Embed format** — HTML snippet or full HTML document
- **Export resolution** — 1× / 1.25× / 1.5× / 2× (affects conversion detail and Visual sharpness; preview still fits the panel width)
- **EN / 中文** UI toggle (preference saved in `localStorage`)
- **Copy / open in new window / download** the result

## Quick start

```bash
npm install
npm run dev -- --port 3003
```

Open [http://localhost:3003](http://localhost:3003).

## Scripts

| Command | Description |
| --- | --- |
| `npm run dev` | Start Vite dev server |
| `npm run build` | Typecheck + production build → `dist/` |
| `npm run preview` | Preview the production build |
| `npm run lint` | Run oxlint |

## Stack

- Vite + React + TypeScript
- `pdfjs-dist` (legacy build for broader browser compatibility)

## Notes

- **Visual** needs a PDF text layer for selection and screen-reader content; scanned/image-only PDFs will look fine but have little or no text.
- **Structured** approximates layout with web fonts; spacing may differ slightly from the original PDF.
- Export resolution is not on-screen zoom — higher values mainly improve Visual image quality and increase HTML size.

## License

Private / as configured by the repository owner.

# The PDF viewer

`src/lib/components/chat/PdfViewer.svelte` is the toolbar, `src/lib/utils/pdfViewer.ts`
sets up pdf.js's own viewer components (`PDFViewer`, `EventBus`, `PDFLinkService`,
`PDFFindController` from `pdfjs-dist/legacy/web/pdf_viewer.mjs`), and
`src/lib/utils/pdfRender.ts` loads the library and opens a document. The viewer never
changes a file: no scripting (no sandbox, no `PDFScriptingManager`), XFA off, the
annotation editor `DISABLE`d, and `AnnotationMode.ENABLE`, which draws form fields as
pictures of their values. `ENABLE_FORMS` or `ENABLE_STORAGE` make real inputs.

## Traps

- **The global.** `pdf_viewer.mjs` reads `globalThis.pdfjsLib` as it is evaluated, so it
  is imported only after `pdf.mjs` and the assignment. Its version must match the
  library's exactly (the constructor throws).
- **The container** must be `position: absolute` and have a height. In a box of no height
  nothing is drawn: a component test must give the pane one.
- **The stylesheet** is written for a whole page (`:root`, `color-scheme`, `.dialog`).
  `scopePdfViewerCss` in `vite.config.ts` nests all of it under `.cerea-pdf`. After a
  pdf.js upgrade, check it still has no `@keyframes` or `@font-face`, which cannot be
  nested. Tailwind's `box-sizing: border-box` has to be undone on `.page`, or the text
  layer no longer sits on the drawing.
- **Canvases are recycled.** Only pages near the view have one, and `.page` elements
  exist for all of them. Never keep state on a canvas or a page's layers.
- **Links** go through `linkService.addLinkAttributes`, which Cerea replaces: no `href`,
  only http(s) and mailto, always through `ExternalLinkModal`. A new way of opening
  something from a file (an attachment, a `downloadManager`) needs the same care; there
  is no download manager today.
- **Resizing.** pdf.js does not refit by itself: the `ResizeObserver` in `pdfViewer.ts`
  does, while the scale is `page-width`.
- **Strings.** pdf.js's own translator speaks English only. `localizer` in
  `pdfViewer.ts` stands in for it and fills the few `data-l10n-id`s a viewer reaches
  (page name, note icon, note date). The editor has many more.
- **Destroying** is `handle.destroy()` (listeners and pages), then the loading task
  (`openPdf`'s `signal` or `destroy`). Both happen on every change of document.
- **Data files.** `scripts/sync_pdfjs.mjs` (predev and prebuild) copies `cmaps/`,
  `standard_fonts/`, `wasm/` (JBIG2, JPEG 2000, colour; not the QuickJS scripting engine),
  `iccs/` and the note icons into `static/pdfjs/`. Without them scans come out blank and
  CJK text with no embedded font is unreadable. The app sends no `script-src` policy; if
  it ever does, the worker needs `'wasm-unsafe-eval'`.

## Adding editing (highlights, notes, drawing, signature, forms, saving)

- The handle exposes `doc`; `annotationEditorMode` and `annotationMode` are set in
  `createPdfViewer`. The editor also needs `annotationEditorUIManager` events on the
  `eventBus`, its toolbar strings, the editor images, and for signatures and alt text the
  dialog managers, which `pdf_viewer.mjs` expects the application to provide.
- Saving is `doc.saveDocument()` (with `ENABLE_STORAGE` for form values). It returns new
  bytes: write them as a new version of the file, never over it.
- `getDocument` gets a copy of the caller's bytes; keep it that way.

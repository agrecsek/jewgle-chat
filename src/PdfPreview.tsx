import { useEffect, useRef, useState } from 'react'
import { getDocument, GlobalWorkerOptions } from 'pdfjs-dist'
import type { PDFDocumentProxy } from 'pdfjs-dist'
import worker from 'pdfjs-dist/build/pdf.worker.min.mjs?url'
import { ChevronLeft, ChevronRight } from 'lucide-react'
import { IconButton } from './ui'

GlobalWorkerOptions.workerSrc = worker

export default function PdfPreview({ url }: { url: string }) {
  const [document, setDocument] = useState<PDFDocumentProxy>()
  const [page, setPage] = useState(1)
  const [error, setError] = useState(false)
  const canvasRef = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    let active = true
    // Only the page canvas is rendered. No document JS, forms, actions or link layers are created.
    const task = getDocument({ url, enableXfa: false, disableFontFace: true, useSystemFonts: false, useWasm: false, maxImageSize: 16_000_000, stopAtErrors: true })
    void task.promise.then(value => { if (active) setDocument(value) }).catch(() => { if (active) setError(true) })
    return () => { active = false; void task.destroy().catch(() => {}) }
  }, [url])
  useEffect(() => {
    if (!document || !canvasRef.current) return
    const canvas = canvasRef.current
    let active = true
    let cancel: (() => void) | undefined
    void document.getPage(page).then(pdfPage => {
      if (!active) return
      const natural = pdfPage.getViewport({ scale: 1 })
      const viewport = pdfPage.getViewport({ scale: Math.min(1.6, 1480 / Math.max(natural.width, natural.height)) })
      canvas.width = Math.max(1, Math.floor(viewport.width))
      canvas.height = Math.max(1, Math.floor(viewport.height))
      const render = pdfPage.render({ canvas, viewport })
      cancel = () => render.cancel()
      return render.promise
    }).catch(() => { if (active) setError(true) })
    return () => { active = false; cancel?.() }
  }, [document, page])
  if (error) return <p className="pdf-status">This PDF can be downloaded to open it.</p>
  return <div className="pdf-preview">
    {document ? <>
      <canvas ref={canvasRef} role="img" aria-label={'Page ' + page + ' of ' + document.numPages} />
      <div className="viewer-tools">
        <IconButton label="Previous PDF page" disabled={page === 1} onClick={() => setPage(value => value - 1)}><ChevronLeft size={19} /></IconButton>
        <span>{page} / {document.numPages}</span>
        <IconButton label="Next PDF page" disabled={page === document.numPages} onClick={() => setPage(value => value + 1)}><ChevronRight size={19} /></IconButton>
      </div>
    </> : <p className="pdf-status" role="status">Rendering PDF…</p>}
  </div>
}

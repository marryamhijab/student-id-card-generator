import { useEffect, useMemo, useState } from 'react'
import { getStudentDisplayName } from '../lib/studentOrdering'
import { supabase } from '../lib/supabase'

const OUTPUT_BUCKET = 'generated-files'
const FETCH_SIZE = 1000
const BATCH_QUERY_SIZE = 100
const EXPORT_PAGE_SIZE = 20

interface ExportStudent {
  id: string
  original_row_number: number
  data: Record<string, unknown>
}

interface SideLayout {
  width: number
  height: number
  available: boolean
}

interface SavedCardRecord {
  id: string
  batch_id: string
  student_id: string
  storage_path: string
  created_at: string
}

interface ExportCard extends SavedCardRecord {
  student: ExportStudent
  batchCreatedAt: string
}

interface CardParts {
  front: Blob | null
  back: Blob | null
}

interface ExportResult {
  studentId: string
  name: string
  status: 'success' | 'failed'
  detail: string
}

interface CardExportWorkspaceProps {
  ownerUserId: string
  datasetId: string
  designId: string
  designName: string
  students: ExportStudent[]
  studentsReady: boolean
  generationInProgress: boolean
  refreshKey: string
  front: SideLayout
  back: SideLayout
  layoutError: string
}

function errorMessage(failure: unknown) {
  return failure instanceof Error
    ? failure.message
    : 'The export could not be completed. Please try again.'
}

function safeFilenamePart(value: string) {
  const cleaned = value
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, '')
    .replace(/\s+/g, '_')
    .replace(/_+/g, '_')
    .replace(/[. ]+$/g, '')
    .slice(0, 80)
  if (!cleaned) return 'student'
  return /^(con|prn|aux|nul|com[0-9]|lpt[0-9])$/i.test(cleaned)
    ? `_${cleaned}`
    : cleaned
}

function filenameFor(card: ExportCard) {
  const rollEntry = Object.entries(card.student.data).find(([header, value]) =>
    /roll|registration|student.?id/i.test(header) &&
    String(value ?? '').trim(),
  )
  const roll = rollEntry ? `_${safeFilenamePart(String(rollEntry[1]))}` : ''
  return `${safeFilenamePart(getStudentDisplayName(card.student))}${roll}_row-${card.student.original_row_number}`
}

function downloadBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = filename
  anchor.style.display = 'none'
  document.body.appendChild(anchor)
  anchor.click()
  anchor.remove()
  window.setTimeout(() => URL.revokeObjectURL(url), 1000)
}

function loadImage(blob: Blob): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(blob)
    const image = new Image()
    image.onload = () => {
      URL.revokeObjectURL(url)
      resolve(image)
    }
    image.onerror = () => {
      URL.revokeObjectURL(url)
      reject(new Error('A saved card image could not be decoded.'))
    }
    image.src = url
  })
}

function canvasBlob(canvas: HTMLCanvasElement, type = 'image/png') {
  return new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(
      (blob) => {
        if (blob) resolve(blob)
        else reject(new Error('A card image could not be encoded.'))
      },
      type,
      type === 'image/jpeg' ? 0.94 : undefined,
    )
  })
}

async function cropImage(
  image: HTMLImageElement,
  sourceX: number,
  width: number,
  height: number,
) {
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const context = canvas.getContext('2d')
  if (!context) throw new Error('The image canvas is unavailable.')
  context.fillStyle = '#ffffff'
  context.fillRect(0, 0, width, height)
  context.drawImage(image, sourceX, 0, width, height, 0, 0, width, height)
  return canvasBlob(canvas)
}

async function encodeFormat(blob: Blob, format: 'png' | 'jpg') {
  if (format === 'png') return blob
  const image = await loadImage(blob)
  const canvas = document.createElement('canvas')
  canvas.width = image.naturalWidth
  canvas.height = image.naturalHeight
  const context = canvas.getContext('2d')
  if (!context) throw new Error('The image canvas is unavailable.')
  context.fillStyle = '#ffffff'
  context.fillRect(0, 0, canvas.width, canvas.height)
  context.drawImage(image, 0, 0)
  return canvasBlob(canvas, 'image/jpeg')
}

function yieldToBrowser() {
  return new Promise<void>((resolve) => {
    window.requestAnimationFrame(() => resolve())
  })
}

function gridFor(cardsPerPage: number, orientation: 'portrait' | 'landscape') {
  if (cardsPerPage === 1) return { columns: 1, rows: 1 }
  if (cardsPerPage === 2) {
    return orientation === 'portrait'
      ? { columns: 1, rows: 2 }
      : { columns: 2, rows: 1 }
  }
  if (cardsPerPage === 4) return { columns: 2, rows: 2 }
  if (cardsPerPage === 6) {
    return orientation === 'portrait'
      ? { columns: 2, rows: 3 }
      : { columns: 3, rows: 2 }
  }
  return orientation === 'portrait'
    ? { columns: 2, rows: 4 }
    : { columns: 4, rows: 2 }
}

function fitDimensions(
  sourceWidth: number,
  sourceHeight: number,
  maxWidth: number,
  maxHeight: number,
) {
  const scale = Math.min(maxWidth / sourceWidth, maxHeight / sourceHeight)
  return { width: sourceWidth * scale, height: sourceHeight * scale }
}

export function CardExportWorkspace({
  ownerUserId,
  datasetId,
  designId,
  designName,
  students,
  studentsReady,
  generationInProgress,
  refreshKey,
  front,
  back,
  layoutError,
}: CardExportWorkspaceProps) {
  const [cards, setCards] = useState<ExportCard[]>([])
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set())
  const [search, setSearch] = useState('')
  const [page, setPage] = useState(1)
  const [format, setFormat] = useState<'png' | 'jpg'>('png')
  const [cardsPerPage, setCardsPerPage] = useState(4)
  const [orientation, setOrientation] = useState<'portrait' | 'landscape'>(
    'portrait',
  )
  const [loading, setLoading] = useState(false)
  const [busy, setBusy] = useState<'zip' | 'pdf' | 'single' | ''>('')
  const [progress, setProgress] = useState({ finished: 0, total: 0 })
  const [results, setResults] = useState<ExportResult[]>([])
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')

  useEffect(() => {
    let active = true
    setCards([])
    setSelectedIds(new Set())
    setPage(1)
    setResults([])
    setError('')
    setMessage('')

    if (!studentsReady || generationInProgress) {
      setLoading(generationInProgress)
      return () => {
        active = false
      }
    }

    setLoading(true)
    async function loadSavedCards() {
      try {
        const batches: { id: string; created_at: string }[] = []
        let batchOffset = 0
        while (active) {
          const { data, error: batchError } = await supabase
            .from('generated_batches')
            .select('id, created_at')
            .eq('owner_user_id', ownerUserId)
            .eq('dataset_id', datasetId)
            .eq('design_id', designId)
            .in('generation_status', ['completed', 'failed', 'processing'])
            .order('created_at', { ascending: false })
            .range(batchOffset, batchOffset + FETCH_SIZE - 1)
          if (batchError) throw new Error(batchError.message)
          const rows = data ?? []
          batches.push(...rows)
          if (rows.length < FETCH_SIZE) break
          batchOffset += FETCH_SIZE
        }
        if (!active) return

        const studentById = new Map(students.map((student) => [student.id, student]))
        const batchCreatedAt = new Map(
          batches.map((batch) => [batch.id, batch.created_at]),
        )
        const latestCards = new Map<string, ExportCard>()
        for (let index = 0; index < batches.length; index += BATCH_QUERY_SIZE) {
          const batchIds = batches
            .slice(index, index + BATCH_QUERY_SIZE)
            .map((batch) => batch.id)
          let cardOffset = 0
          while (active) {
            const { data, error: cardError } = await supabase
              .from('generated_cards')
              .select('id, batch_id, student_id, storage_path, created_at')
              .eq('owner_user_id', ownerUserId)
              .in('batch_id', batchIds)
              .order('created_at', { ascending: false })
              .range(cardOffset, cardOffset + FETCH_SIZE - 1)
            if (cardError) throw new Error(cardError.message)
            const rows = (data ?? []) as SavedCardRecord[]
            for (const card of rows) {
              const student = studentById.get(card.student_id)
              const batchDate = batchCreatedAt.get(card.batch_id)
              if (!student || !batchDate) continue
              const candidate: ExportCard = {
                ...card,
                student,
                batchCreatedAt: batchDate,
              }
              const current = latestCards.get(card.student_id)
              if (
                !current ||
                new Date(candidate.batchCreatedAt).getTime() >
                  new Date(current.batchCreatedAt).getTime() ||
                (candidate.batchCreatedAt === current.batchCreatedAt &&
                  new Date(candidate.created_at).getTime() >
                    new Date(current.created_at).getTime())
              ) {
                latestCards.set(card.student_id, candidate)
              }
            }
            if (rows.length < FETCH_SIZE) break
            cardOffset += FETCH_SIZE
          }
          if (!active) return
        }

        const ordered = Array.from(latestCards.values()).sort(
          (left, right) =>
            left.student.original_row_number -
              right.student.original_row_number ||
            left.student.id.localeCompare(right.student.id),
        )
        if (active) setCards(ordered)
      } catch (failure) {
        if (active) setError(errorMessage(failure))
      } finally {
        if (active) setLoading(false)
      }
    }
    void loadSavedCards()
    return () => {
      active = false
    }
  }, [
    datasetId,
    designId,
    generationInProgress,
    ownerUserId,
    refreshKey,
    students,
    studentsReady,
  ])

  const filteredCards = useMemo(() => {
    const query = search.trim().toLocaleLowerCase()
    if (!query) return cards
    return cards.filter((card) =>
      `${getStudentDisplayName(card.student)} ${Object.values(card.student.data)
        .map((value) => String(value ?? ''))
        .join(' ')}`
        .toLocaleLowerCase()
        .includes(query),
    )
  }, [cards, search])
  const pageCount = Math.max(1, Math.ceil(filteredCards.length / EXPORT_PAGE_SIZE))
  const visibleCards = filteredCards.slice(
    (page - 1) * EXPORT_PAGE_SIZE,
    page * EXPORT_PAGE_SIZE,
  )
  const allSelected =
    cards.length > 0 && cards.every((card) => selectedIds.has(card.student_id))

  async function getCardParts(card: ExportCard): Promise<CardParts> {
    if (layoutError) throw new Error(layoutError)
    if (!front.available && !back.available) {
      throw new Error('The selected design has no front or back content.')
    }
    const { data, error: storageError } = await supabase.storage
      .from(OUTPUT_BUCKET)
      .download(card.storage_path)
    if (storageError) throw new Error(storageError.message)
    const image = await loadImage(data)

    if (front.available && back.available) {
      const gap = Math.max(16, Math.round(Math.max(front.height, back.height) * 0.04))
      const expectedWidth = front.width + gap + back.width
      const expectedHeight = Math.max(front.height, back.height)
      if (
        image.naturalWidth !== expectedWidth ||
        image.naturalHeight !== expectedHeight
      ) {
        throw new Error(
          'This saved card uses different side dimensions than the current design. Re-generate this student to export front and back separately.',
        )
      }
      return {
        front: await cropImage(image, 0, front.width, front.height),
        back: await cropImage(image, front.width + gap, back.width, back.height),
      }
    }

    const side = front.available ? front : back
    if (
      image.naturalWidth !== side.width ||
      image.naturalHeight !== side.height
    ) {
      throw new Error(
        'This saved card uses different dimensions than the current design. Re-generate this student before exporting.',
      )
    }
    return front.available
      ? { front: data, back: null }
      : { front: null, back: data }
  }

  function setCardSelected(studentId: string, checked: boolean) {
    setSelectedIds((current) => {
      const next = new Set(current)
      if (checked) next.add(studentId)
      else next.delete(studentId)
      return next
    })
  }

  async function downloadSingleSide(card: ExportCard, side: 'front' | 'back') {
    setBusy('single')
    setError('')
    setMessage('')
    try {
      const parts = await getCardParts(card)
      const blob = parts[side]
      if (!blob) throw new Error(`This design has no ${side} side.`)
      const converted = await encodeFormat(blob, format)
      downloadBlob(converted, `${filenameFor(card)}_${side}.${format}`)
      setMessage(`${getStudentDisplayName(card.student)} ${side} downloaded.`)
    } catch (failure) {
      setError(`${getStudentDisplayName(card.student)}: ${errorMessage(failure)}`)
    } finally {
      setBusy('')
    }
  }

  async function downloadCardZip(targetCards: ExportCard[]) {
    if (targetCards.length === 0) {
      setError('Select at least one generated card to download.')
      return
    }
    setBusy('zip')
    setProgress({ finished: 0, total: targetCards.length })
    setResults([])
    setError('')
    setMessage('')
    try {
      const { default: JSZip } = await import('jszip')
      const archive = new JSZip()
      const exportResults: ExportResult[] = []
      for (let index = 0; index < targetCards.length; index += 1) {
        const card = targetCards[index]
        const studentName = getStudentDisplayName(card.student)
        try {
          const parts = await getCardParts(card)
          const folder = archive.folder(
            `${filenameFor(card)}`,
          )
          if (!folder) throw new Error('Could not create a student folder in the archive.')
          let sideCount = 0
          for (const side of ['front', 'back'] as const) {
            const blob = parts[side]
            if (!blob) continue
            folder.file(
              `${side}.${format}`,
              await encodeFormat(blob, format),
            )
            sideCount += 1
          }
          if (!sideCount) throw new Error('No card sides were available to export.')
          exportResults.push({
            studentId: card.student_id,
            name: studentName,
            status: 'success',
            detail: `${sideCount} side${sideCount === 1 ? '' : 's'} added.`,
          })
        } catch (failure) {
          exportResults.push({
            studentId: card.student_id,
            name: studentName,
            status: 'failed',
            detail: errorMessage(failure),
          })
        }
        setProgress({ finished: index + 1, total: targetCards.length })
        if ((index + 1) % 3 === 0) await yieldToBrowser()
      }
      setResults(exportResults)
      const successful = exportResults.filter((item) => item.status === 'success').length
      if (successful === 0) {
        throw new Error('No card files could be added to the archive.')
      }
      const blob = await archive.generateAsync(
        { type: 'blob', compression: 'DEFLATE', compressionOptions: { level: 4 } },
        ({ percent }) =>
          setProgress({
            finished: Math.min(targetCards.length, Math.round((percent / 100) * targetCards.length)),
            total: targetCards.length,
          }),
      )
      downloadBlob(blob, `${safeFilenamePart(designName)}_cards.zip`)
      const failed = targetCards.length - successful
      setMessage(
        `Downloaded ${successful} student card${successful === 1 ? '' : 's'} in a ZIP.${failed ? ` ${failed} failed; see results below.` : ''}`,
      )
    } catch (failure) {
      setError(errorMessage(failure))
    } finally {
      setBusy('')
    }
  }

  async function exportPdf(targetCards: ExportCard[]) {
    if (targetCards.length === 0) {
      setError('There are no generated cards to export.')
      return
    }
    setBusy('pdf')
    setProgress({ finished: 0, total: targetCards.length })
    setResults([])
    setError('')
    setMessage('')
    try {
      const { jsPDF } = await import('jspdf')
      const pdf = new jsPDF({
        orientation,
        unit: 'mm',
        format: 'a4',
        compress: true,
      })
      const exportResults: ExportResult[] = []
      const margin = 10
      const spacing = 5
      const labelHeight = 12
      const pageWidth = pdf.internal.pageSize.getWidth()
      const pageHeight = pdf.internal.pageSize.getHeight()
      const grid = gridFor(cardsPerPage, orientation)
      const cellWidth =
        (pageWidth - margin * 2 - spacing * (grid.columns - 1)) /
        grid.columns
      const cellHeight =
        (pageHeight - margin * 2 - spacing * (grid.rows - 1)) / grid.rows

      let exportedCount = 0
      for (let index = 0; index < targetCards.length; index += 1) {
        const card = targetCards[index]
        try {
          const parts = await getCardParts(card)
          if (!parts.front && !parts.back) {
            throw new Error('No card sides were available to export.')
          }
          if (exportedCount > 0 && exportedCount % cardsPerPage === 0) {
            pdf.addPage('a4', orientation)
          }
          const indexOnPage = exportedCount % cardsPerPage
          const column = indexOnPage % grid.columns
          const row = Math.floor(indexOnPage / grid.columns)
          const cellX = margin + column * (cellWidth + spacing)
          const cellY = margin + row * (cellHeight + spacing)
          pdf.setFontSize(8)
          pdf.setTextColor(45, 55, 72)
          pdf.text(
            `${getStudentDisplayName(card.student)} · row ${card.student.original_row_number}`,
            cellX,
            cellY + 4,
            { maxWidth: cellWidth },
          )

          const sideLabels: { side: 'front' | 'back'; blob: Blob; layout: SideLayout }[] = []
          if (parts.front) sideLabels.push({ side: 'front', blob: parts.front, layout: front })
          if (parts.back) sideLabels.push({ side: 'back', blob: parts.back, layout: back })
          const pairGap = 3
          const sideWidth =
            sideLabels.length === 2 ? (cellWidth - pairGap) / 2 : cellWidth
          const contentY = cellY + labelHeight + 4
          const contentHeight = cellHeight - labelHeight - 4
          for (let sideIndex = 0; sideIndex < sideLabels.length; sideIndex += 1) {
            const item = sideLabels[sideIndex]
            const dimensions = fitDimensions(
              item.layout.width,
              item.layout.height,
              sideWidth,
              contentHeight,
            )
            const sideX =
              cellX +
              (sideLabels.length === 2
                ? sideIndex * (sideWidth + pairGap)
                : (cellWidth - dimensions.width) / 2)
            const imageX =
              sideLabels.length === 2
                ? sideX + (sideWidth - dimensions.width) / 2
                : sideX
            pdf.setFontSize(6)
            pdf.setTextColor(100, 116, 139)
            pdf.text(item.side === 'front' ? 'Front' : 'Back', sideX, cellY + labelHeight + 2)
            const imageData = new Uint8Array(await item.blob.arrayBuffer())
            const imageY = contentY + (contentHeight - dimensions.height) / 2
            pdf.addImage(
              imageData,
              'PNG',
              imageX,
              imageY,
              dimensions.width,
              dimensions.height,
              `${card.student_id}-${item.side}`,
              'FAST',
            )
          }
          exportedCount += 1
          exportResults.push({
            studentId: card.student_id,
            name: getStudentDisplayName(card.student),
            status: 'success',
            detail: 'Added to PDF.',
          })
        } catch (failure) {
          exportResults.push({
            studentId: card.student_id,
            name: getStudentDisplayName(card.student),
            status: 'failed',
            detail: errorMessage(failure),
          })
        }
        setProgress({ finished: index + 1, total: targetCards.length })
        if ((index + 1) % 2 === 0) {
          await yieldToBrowser()
        }
      }
      setResults(exportResults)
      if (exportedCount === 0) {
        throw new Error('No card images could be loaded for the PDF.')
      }
      pdf.save(`${safeFilenamePart(designName)}_cards.pdf`)
      const failures = exportResults.filter((item) => item.status === 'failed').length
      setMessage(
        `Exported ${exportedCount} student card${exportedCount === 1 ? '' : 's'} to PDF with ${cardsPerPage} card${cardsPerPage === 1 ? '' : 's'} per page. Front and back sides are labelled and paired together.${failures ? ` ${failures} failed; see results below.` : ''}`,
      )
    } catch (failure) {
      setError(errorMessage(failure))
    } finally {
      setBusy('')
    }
  }

  return (
    <section className="mt-6 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm sm:p-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div>
          <p className="text-sm font-semibold text-indigo-600">Download &amp; export</p>
          <h3 className="mt-1 text-lg font-semibold text-slate-950">
            Generated cards
          </h3>
          <p className="mt-1 max-w-3xl text-sm leading-6 text-slate-600">
            Export saved cards for <span className="font-medium">{designName}</span>.
            Cards are ordered by the imported student row. PDF pages count a
            student’s front/back pair as one card.
          </p>
        </div>
        <label className="text-sm text-slate-600">
          Image format
          <select
            className="ml-2 h-9 rounded-lg border border-slate-200 bg-white px-2 text-sm"
            disabled={Boolean(busy)}
            onChange={(event) => setFormat(event.target.value as 'png' | 'jpg')}
            value={format}
          >
            <option value="png">PNG</option>
            <option value="jpg">JPG</option>
          </select>
        </label>
      </div>

      {layoutError && (
        <div className="mt-4 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900">
          Export layout unavailable: {layoutError}
        </div>
      )}
      {error && (
        <div className="mt-4 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-700" role="alert">
          {error}
        </div>
      )}
      {message && (
        <div className="mt-4 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm text-emerald-800" role="status">
          {message}
        </div>
      )}

      <div className="mt-5 grid gap-3 rounded-xl bg-slate-50 p-4 md:grid-cols-[minmax(0,1fr)_auto]">
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="text-xs font-medium text-slate-600">
            Cards per page
            <select
              className="mt-1 block h-10 w-full rounded-lg border border-slate-200 bg-white px-3 text-sm"
              disabled={Boolean(busy)}
              onChange={(event) => setCardsPerPage(Number(event.target.value))}
              value={cardsPerPage}
            >
              {[1, 2, 4, 6, 8].map((count) => (
                <option key={count} value={count}>{count}</option>
              ))}
            </select>
          </label>
          <label className="text-xs font-medium text-slate-600">
            Page orientation
            <select
              className="mt-1 block h-10 w-full rounded-lg border border-slate-200 bg-white px-3 text-sm"
              disabled={Boolean(busy)}
              onChange={(event) =>
                setOrientation(event.target.value as 'portrait' | 'landscape')
              }
              value={orientation}
            >
              <option value="portrait">Portrait</option>
              <option value="landscape">Landscape</option>
            </select>
          </label>
        </div>
        <div className="flex flex-wrap items-end gap-2">
          <button
            className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-slate-700 disabled:opacity-50"
            disabled={loading || Boolean(busy) || cards.length === 0}
            onClick={() => void downloadCardZip(cards.filter((card) => selectedIds.has(card.student_id)))}
            type="button"
          >
            Download selected ZIP
          </button>
          <button
            className="rounded-lg bg-indigo-600 px-3 py-2 text-xs font-semibold text-white disabled:opacity-50"
            disabled={loading || Boolean(busy) || selectedIds.size === 0}
            onClick={() => void exportPdf(cards.filter((card) => selectedIds.has(card.student_id)))}
            type="button"
          >
            PDF selected
          </button>
          <button
            className="rounded-lg bg-slate-900 px-3 py-2 text-xs font-semibold text-white disabled:opacity-50"
            disabled={loading || Boolean(busy) || cards.length === 0}
            onClick={() => void exportPdf(cards)}
            type="button"
          >
            PDF all
          </button>
        </div>
      </div>

      {busy && busy !== 'single' && (
        <div className="mt-4" aria-live="polite">
          <div className="mb-2 flex justify-between text-xs text-slate-600">
            <span>
              {busy === 'pdf' ? 'Preparing PDF' : 'Preparing ZIP'} ·{' '}
              {progress.finished.toLocaleString()} of {progress.total.toLocaleString()}
            </span>
            <span>
              {progress.total
                ? Math.round((progress.finished / progress.total) * 100)
                : 0}%
            </span>
          </div>
          <div
            aria-valuemax={progress.total}
            aria-valuemin={0}
            aria-valuenow={progress.finished}
            className="h-2 overflow-hidden rounded-full bg-slate-200"
            role="progressbar"
          >
            <div
              className="h-full rounded-full bg-indigo-600 transition-all"
              style={{
                width: `${progress.total ? (progress.finished / progress.total) * 100 : 0}%`,
              }}
            />
          </div>
        </div>
      )}

      <div className="mt-5 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <label className="relative block sm:w-80">
          <span className="sr-only">Search generated cards</span>
          <input
            className="h-10 w-full rounded-lg border border-slate-200 px-3 text-sm outline-none focus:border-indigo-500"
            onChange={(event) => {
              setSearch(event.target.value)
              setPage(1)
            }}
            placeholder="Search students"
            value={search}
          />
        </label>
        <button
          className="self-start rounded-lg border border-slate-200 px-3 py-2 text-xs font-medium text-slate-600 disabled:opacity-50 sm:self-auto"
          disabled={loading || Boolean(busy) || cards.length === 0}
          onClick={() =>
            setSelectedIds(
              allSelected ? new Set() : new Set(cards.map((card) => card.student_id)),
            )
          }
          type="button"
        >
          {allSelected ? 'Clear selection' : 'Select all generated'}
        </button>
      </div>

      {loading ? (
        <div className="mt-5 flex items-center gap-3 rounded-xl bg-slate-50 px-4 py-8 text-sm text-slate-600">
          <span className="size-4 animate-spin rounded-full border-2 border-indigo-200 border-t-indigo-600" />
          Loading saved card records…
        </div>
      ) : cards.length === 0 ? (
        <p className="mt-5 rounded-xl bg-slate-50 px-4 py-8 text-center text-sm text-slate-500">
          No generated cards were found for this dataset and design.
        </p>
      ) : filteredCards.length === 0 ? (
        <p className="mt-5 rounded-xl bg-slate-50 px-4 py-8 text-center text-sm text-slate-500">
          No generated cards match this search.
        </p>
      ) : (
        <>
          <div className="mt-4 max-h-[28rem] overflow-auto rounded-xl border border-slate-100">
            <table className="w-full min-w-[42rem] text-left text-sm">
              <thead className="sticky top-0 bg-slate-50 text-xs text-slate-500">
                <tr>
                  <th className="px-3 py-2.5 font-medium">Select</th>
                  <th className="px-3 py-2.5 font-medium">Student</th>
                  <th className="px-3 py-2.5 font-medium">Imported row</th>
                  <th className="px-3 py-2.5 font-medium">Download sides</th>
                </tr>
              </thead>
              <tbody>
                {visibleCards.map((card) => (
                  <tr className="border-t border-slate-100" key={card.id}>
                    <td className="px-3 py-2.5">
                      <input
                        aria-label={`Select generated card for ${getStudentDisplayName(card.student)}`}
                        checked={selectedIds.has(card.student_id)}
                        className="size-4 accent-indigo-600"
                        disabled={Boolean(busy)}
                        onChange={(event) =>
                          setCardSelected(card.student_id, event.target.checked)
                        }
                        type="checkbox"
                      />
                    </td>
                    <td className="px-3 py-2.5 font-medium text-slate-800">
                      {getStudentDisplayName(card.student)}
                    </td>
                    <td className="px-3 py-2.5 text-xs text-slate-500">
                      {card.student.original_row_number}
                    </td>
                    <td className="px-3 py-2.5">
                      <div className="flex flex-wrap gap-1.5">
                        {front.available && (
                          <button
                            className="rounded border border-slate-200 px-2 py-1 text-[11px] font-medium text-slate-600 disabled:opacity-50"
                            disabled={Boolean(busy) || Boolean(layoutError)}
                            onClick={() => void downloadSingleSide(card, 'front')}
                            type="button"
                          >
                            Front
                          </button>
                        )}
                        {back.available && (
                          <button
                            className="rounded border border-slate-200 px-2 py-1 text-[11px] font-medium text-slate-600 disabled:opacity-50"
                            disabled={Boolean(busy) || Boolean(layoutError)}
                            onClick={() => void downloadSingleSide(card, 'back')}
                            type="button"
                          >
                            Back
                          </button>
                        )}
                        <button
                          className="rounded border border-slate-200 px-2 py-1 text-[11px] font-medium text-slate-600 disabled:opacity-50"
                          disabled={Boolean(busy)}
                          onClick={() => void downloadCardZip([card])}
                          type="button"
                        >
                          Both / ZIP
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="mt-3 flex items-center justify-between gap-3 text-xs text-slate-500">
            <span>
              Page {page} of {pageCount} · {filteredCards.length} generated cards
              {selectedIds.size ? ` · ${selectedIds.size} selected` : ''}
            </span>
            <div className="flex gap-2">
              <button
                className="rounded border border-slate-200 px-2.5 py-1.5 disabled:opacity-40"
                disabled={page <= 1}
                onClick={() => setPage((current) => current - 1)}
                type="button"
              >
                Previous
              </button>
              <button
                className="rounded border border-slate-200 px-2.5 py-1.5 disabled:opacity-40"
                disabled={page >= pageCount}
                onClick={() => setPage((current) => current + 1)}
                type="button"
              >
                Next
              </button>
            </div>
          </div>
        </>
      )}

      {results.length > 0 && (
        <div className="mt-4 max-h-56 overflow-auto rounded-xl border border-slate-100">
          <table className="w-full text-left text-xs">
            <thead className="sticky top-0 bg-slate-50 text-slate-500">
              <tr>
                <th className="px-3 py-2 font-medium">Student</th>
                <th className="px-3 py-2 font-medium">Export</th>
                <th className="px-3 py-2 font-medium">Details</th>
              </tr>
            </thead>
            <tbody>
              {results.map((result) => (
                <tr className="border-t border-slate-100" key={result.studentId}>
                  <td className="px-3 py-2 font-medium text-slate-700">{result.name}</td>
                  <td className={`px-3 py-2 ${result.status === 'failed' ? 'text-rose-700' : 'text-emerald-700'}`}>
                    {result.status}
                  </td>
                  <td className="px-3 py-2 text-slate-600">{result.detail}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  )
}

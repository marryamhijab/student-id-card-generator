import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import { useAuth } from '../auth/AuthContext'
import { CardExportWorkspace } from './CardExportWorkspace'
import { createStudentQrDataUrl } from '../lib/cardQr'
import { getStudentDisplayName } from '../lib/studentOrdering'
import { supabase } from '../lib/supabase'

const TEMPLATE_BUCKET = 'card-templates'
const OUTPUT_BUCKET = 'generated-files'
const STUDENT_FETCH_SIZE = 1000
const CHALLAN_QUERY_SIZE = 150
const STUDENTS_PER_PAGE = 20
const MAX_CANVAS_SIDE = 8192
const MAX_CANVAS_PIXELS = 40_000_000

type Side = 'front' | 'back'
type ElementKind = 'text' | 'image' | 'qr'
type VerificationStatus = 'pending' | 'accepted' | 'rejected'

interface StudentDataset {
  id: string
  name: string
  total_student_count: number
  columns_metadata: string[]
}

interface StudentRecord {
  id: string
  owner_user_id: string
  dataset_id: string
  original_row_number: number
  data: Record<string, unknown>
  updated_at: string
}

interface ChallanRecord {
  student_id: string
  verification_status: VerificationStatus
  created_at: string
}

interface SavedDesign {
  id: string
  owner_user_id: string
  template_id: string
  name: string
  field_mappings: Record<string, unknown>
  front_config: Record<string, unknown>
  back_config: Record<string, unknown>
  updated_at: string
}

interface CardTemplate {
  id: string
  owner_user_id: string
  name: string
  front_background_path: string | null
  back_background_path: string | null
  card_width: number
  card_height: number
  settings: Record<string, unknown>
  updated_at: string
}

interface CanvasElement {
  id: string
  kind: ElementKind
  column: string | null
  qrColumns: string[]
  x: number
  y: number
  width: number
  height: number
  fontSize: number
  fontFamily: string
  color: string
  align: 'left' | 'center' | 'right'
  bold: boolean
  italic: boolean
  rotation: number
}

interface SideConfig {
  width: number
  height: number
  elements: CanvasElement[]
}

interface ExportSideLayout {
  width: number
  height: number
  available: boolean
}

interface RenderedSide {
  side: Side
  canvas: HTMLCanvasElement
  warnings: string[]
}

interface PreviewState {
  studentId: string
  selectionKey: string
  designId: string
  datasetId: string
  frontUrl: string
  backUrl: string
  hasFront: boolean
  hasBack: boolean
  warnings: string[]
}

interface GenerationResult {
  studentId: string
  studentName: string
  status: 'success' | 'reused' | 'failed'
  message: string
}

interface ReusableBatch {
  id: string
  existingStudentIds: Set<string>
  complete: boolean
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function numberOr(value: unknown, fallback: number) {
  return typeof value === 'number' && Number.isFinite(value)
    ? value
    : fallback
}

function clamp(value: number, min: number, max: number) {
  return Math.min(Math.max(value, min), max)
}

function cellText(value: unknown) {
  if (value == null || value === '') return ''
  if (typeof value === 'string') return value
  if (typeof value === 'number' || typeof value === 'boolean') {
    return String(value)
  }
  return JSON.stringify(value) ?? String(value)
}

function asObject(value: unknown) {
  return isRecord(value) ? value : {}
}

function parseCanvasElement(
  value: unknown,
  availableColumns: string[],
): CanvasElement | null {
  if (!isRecord(value)) return null
  const kind = value.kind
  if (kind !== 'text' && kind !== 'image' && kind !== 'qr') return null
  const column = kind === 'qr' ? null : value.column
  if (kind !== 'qr' && (typeof column !== 'string' || !availableColumns.includes(column))) {
    return null
  }
  const width = clamp(numberOr(value.width, 30), 5, 100)
  const height = clamp(numberOr(value.height, 12), 5, 100)
  const align =
    value.align === 'center' || value.align === 'right'
      ? value.align
      : 'left'
  return {
    id: typeof value.id === 'string' ? value.id : crypto.randomUUID(),
    kind,
    column: typeof column === 'string' ? column : null,
    qrColumns: Array.isArray(value.qrColumns)
      ? value.qrColumns.filter(
          (item): item is string =>
            typeof item === 'string' && availableColumns.includes(item),
        )
      : [],
    x: clamp(numberOr(value.x, 0), 0, 100 - width),
    y: clamp(numberOr(value.y, 0), 0, 100 - height),
    width,
    height,
    fontSize: clamp(numberOr(value.fontSize, 24), 1, 1000),
    fontFamily:
      typeof value.fontFamily === 'string' &&
      /^[\w\s,-]{1,80}$/.test(value.fontFamily)
        ? value.fontFamily
        : 'Arial',
    color:
      typeof value.color === 'string' && /^#[\da-f]{6}$/i.test(value.color)
        ? value.color
        : '#111827',
    align,
    bold: value.bold === true,
    italic: value.italic === true,
    rotation: clamp(numberOr(value.rotation, 0), -180, 180),
  }
}

function configForSide(
  value: unknown,
  fallbackWidth: number,
  fallbackHeight: number,
  availableColumns: string[],
): SideConfig {
  const config = asObject(value)
  const width = numberOr(config.canvas_width, fallbackWidth)
  const height = numberOr(config.canvas_height, fallbackHeight)
  if (
    width <= 0 ||
    height <= 0 ||
    width > MAX_CANVAS_SIDE ||
    height > MAX_CANVAS_SIDE ||
    width * height > MAX_CANVAS_PIXELS
  ) {
    throw new Error(
      'The saved design has unsupported canvas dimensions. Re-save the design with a smaller template.',
    )
  }
  const elements = Array.isArray(config.elements)
    ? config.elements
        .map((element) => parseCanvasElement(element, availableColumns))
        .filter((element): element is CanvasElement => element !== null)
    : []
  return { width: Math.round(width), height: Math.round(height), elements }
}

function safeStudentImageSource(value: unknown) {
  if (typeof value !== 'string') return ''
  if (/^data:image\/(?:png|jpe?g|webp);base64,/i.test(value)) return value
  try {
    const url = new URL(value)
    if (
      url.protocol === 'https:' &&
      /\.(?:png|jpe?g|webp)$/i.test(url.pathname)
    ) {
      return url.toString()
    }
  } catch {
    return ''
  }
  return ''
}

function loadImageFromBlob(blob: Blob): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const objectUrl = URL.createObjectURL(blob)
    const image = new Image()
    image.onload = () => {
      URL.revokeObjectURL(objectUrl)
      resolve(image)
    }
    image.onerror = () => {
      URL.revokeObjectURL(objectUrl)
      reject(new Error('An image could not be decoded.'))
    }
    image.src = objectUrl
  })
}

async function loadImageFromSource(source: string) {
  const response = await fetch(source, { referrerPolicy: 'no-referrer' })
  if (!response.ok) {
    throw new Error(`Image request failed with status ${response.status}.`)
  }
  const blob = await response.blob()
  if (!blob.type.startsWith('image/')) {
    throw new Error('The selected value did not return an image.')
  }
  return loadImageFromBlob(blob)
}

function drawContainedImage(
  context: CanvasRenderingContext2D,
  image: HTMLImageElement,
  x: number,
  y: number,
  width: number,
  height: number,
) {
  const scale = Math.min(width / image.naturalWidth, height / image.naturalHeight)
  const drawWidth = image.naturalWidth * scale
  const drawHeight = image.naturalHeight * scale
  context.drawImage(
    image,
    x + (width - drawWidth) / 2,
    y + (height - drawHeight) / 2,
    drawWidth,
    drawHeight,
  )
}

function wrapText(
  context: CanvasRenderingContext2D,
  text: string,
  maxWidth: number,
) {
  const lines: string[] = []
  for (const paragraph of text.split(/\r?\n/)) {
    const words = paragraph.split(/\s+/).filter(Boolean)
    if (words.length === 0) {
      lines.push('')
      continue
    }
    let line = ''
    for (const word of words) {
      const candidate = line ? `${line} ${word}` : word
      if (context.measureText(candidate).width <= maxWidth) {
        line = candidate
        continue
      }
      if (line) lines.push(line)
      if (context.measureText(word).width <= maxWidth) {
        line = word
        continue
      }
      let segment = ''
      for (const character of word) {
        const next = segment + character
        if (segment && context.measureText(next).width > maxWidth) {
          lines.push(segment)
          segment = character
        } else {
          segment = next
        }
      }
      line = segment
    }
    if (line) lines.push(line)
  }
  return lines
}

function canvasToPng(canvas: HTMLCanvasElement): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob) resolve(blob)
      else reject(new Error('The card image could not be encoded as PNG.'))
    }, 'image/png')
  })
}

function combineSides(sides: RenderedSide[]) {
  if (sides.length === 0) {
    throw new Error('The saved design has no front or back content to generate.')
  }
  if (sides.length === 1) return canvasToPng(sides[0].canvas)

  const [front, back] = sides
  const gap = Math.max(16, Math.round(Math.max(front.canvas.height, back.canvas.height) * 0.04))
  const width = front.canvas.width + gap + back.canvas.width
  const height = Math.max(front.canvas.height, back.canvas.height)
  if (width > MAX_CANVAS_SIDE * 2 + 512 || width * height > MAX_CANVAS_PIXELS * 2) {
    throw new Error('The combined front/back image is too large to save.')
  }
  const composite = document.createElement('canvas')
  composite.width = width
  composite.height = height
  const context = composite.getContext('2d')
  if (!context) throw new Error('The card image canvas is unavailable.')
  context.fillStyle = '#ffffff'
  context.fillRect(0, 0, width, height)
  context.drawImage(front.canvas, 0, 0)
  context.drawImage(back.canvas, front.canvas.width + gap, 0)
  return canvasToPng(composite)
}

function displayError(failure: unknown) {
  return failure instanceof Error
    ? failure.message
    : 'The request could not be completed. Please try again.'
}

export function CardGenerationWorkspace() {
  const { session } = useAuth()
  const ownerUserId = session?.user.id
  const [datasets, setDatasets] = useState<StudentDataset[]>([])
  const [datasetId, setDatasetId] = useState('')
  const [designs, setDesigns] = useState<SavedDesign[]>([])
  const [designId, setDesignId] = useState('')
  const [design, setDesign] = useState<SavedDesign | null>(null)
  const [template, setTemplate] = useState<CardTemplate | null>(null)
  const [students, setStudents] = useState<StudentRecord[]>([])
  const [latestChallanStatus, setLatestChallanStatus] = useState<
    Map<string, VerificationStatus>
  >(new Map())
  const [challanRecordCount, setChallanRecordCount] = useState(0)
  const [selectedStudentIds, setSelectedStudentIds] = useState<Set<string>>(
    new Set(),
  )
  const [search, setSearch] = useState('')
  const [studentPage, setStudentPage] = useState(1)
  const [previewStudentId, setPreviewStudentId] = useState('')
  const [previewSide, setPreviewSide] = useState<Side>('front')
  const [preview, setPreview] = useState<PreviewState | null>(null)
  const [results, setResults] = useState<GenerationResult[]>([])
  const [batchId, setBatchId] = useState('')
  const [progress, setProgress] = useState({ finished: 0, total: 0 })
  const [loadingDatasets, setLoadingDatasets] = useState(true)
  const [loadingDesigns, setLoadingDesigns] = useState(false)
  const [loadingStudents, setLoadingStudents] = useState(false)
  const [loadingTemplate, setLoadingTemplate] = useState(false)
  const [previewLoading, setPreviewLoading] = useState(false)
  const [generating, setGenerating] = useState(false)
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')
  const templateImageCache = useRef(
    new Map<string, Promise<HTMLImageElement>>(),
  )

  const selectedDataset = datasets.find((dataset) => dataset.id === datasetId)
  const availableColumns = selectedDataset?.columns_metadata ?? []

  const verificationApplied = challanRecordCount > 0
  const eligibleStudents = useMemo(
    () =>
      verificationApplied
        ? students.filter(
            (student) =>
              latestChallanStatus.get(student.id) === 'accepted',
          )
        : students,
    [latestChallanStatus, students, verificationApplied],
  )
  const excludedStudents = students.length - eligibleStudents.length
  const eligibleIdSet = useMemo(
    () => new Set(eligibleStudents.map((student) => student.id)),
    [eligibleStudents],
  )
  const selectedStudents = eligibleStudents.filter((student) =>
    selectedStudentIds.has(student.id),
  )
  const allEligibleSelected =
    eligibleStudents.length > 0 &&
    selectedStudents.length === eligibleStudents.length
  const selectionKey = selectedStudents.map((student) => student.id).join('|')
  const filteredStudents = useMemo(() => {
    const query = search.trim().toLocaleLowerCase()
    if (!query) return students
    return students.filter((student) =>
      Object.values(student.data).some((value) =>
        cellText(value).toLocaleLowerCase().includes(query),
      ),
    )
  }, [search, students])
  const pageCount = Math.max(
    1,
    Math.ceil(filteredStudents.length / STUDENTS_PER_PAGE),
  )
  const visibleStudents = filteredStudents.slice(
    (studentPage - 1) * STUDENTS_PER_PAGE,
    studentPage * STUDENTS_PER_PAGE,
  )
  const currentPreviewStudent =
    selectedStudents.find((student) => student.id === previewStudentId) ??
    selectedStudents[0]
  const canFinalize =
    Boolean(preview) &&
    preview?.selectionKey === selectionKey &&
    preview?.designId === designId &&
    preview?.datasetId === datasetId &&
    selectedStudents.length > 0

  useEffect(() => {
    if (!preview) return
    const urls = [preview.frontUrl, preview.backUrl].filter(Boolean)
    return () => urls.forEach((url) => URL.revokeObjectURL(url))
  }, [preview])

  useEffect(() => {
    let active = true
    setLoadingDatasets(true)
    setError('')
    async function loadDatasets() {
      try {
        if (!ownerUserId) {
          setDatasets([])
          setDatasetId('')
          return
        }
        const { data, error: queryError } = await supabase
          .from('student_datasets')
          .select('id, name, total_student_count, columns_metadata')
          .eq('owner_user_id', ownerUserId)
          .order('created_at', { ascending: false })
        if (queryError) throw new Error(queryError.message)
        if (!active) return
        const nextDatasets = (data ?? []).map((dataset) => ({
          ...dataset,
          columns_metadata: Array.isArray(dataset.columns_metadata)
            ? dataset.columns_metadata.filter(
                (column): column is string => typeof column === 'string',
              )
            : [],
        }))
        setDatasets(nextDatasets)
        setDatasetId((current) =>
          current && nextDatasets.some((item) => item.id === current)
            ? current
            : '',
        )
      } catch (failure) {
        if (active) setError(displayError(failure))
      } finally {
        if (active) setLoadingDatasets(false)
      }
    }
    void loadDatasets()
    return () => {
      active = false
    }
  }, [ownerUserId])

  useEffect(() => {
    let active = true
    setDesigns([])
    setDesignId('')
    setDesign(null)
    setTemplate(null)
    setPreview(null)
    setSelectedStudentIds(new Set())
    setResults([])
    setMessage('')
    setError('')
    if (!ownerUserId || !datasetId) {
      setLoadingDesigns(false)
      return
    }

    setLoadingDesigns(true)
    async function loadDesigns() {
      try {
        const { data, error: queryError } = await supabase
          .from('card_designs')
          .select(
            'id, owner_user_id, template_id, name, field_mappings, front_config, back_config, updated_at',
          )
          .eq('owner_user_id', ownerUserId)
          .order('updated_at', { ascending: false })
        if (queryError) throw new Error(queryError.message)
        if (!active) return
        const matchingDesigns = (data ?? [])
          .filter((item) => {
            const mappings = asObject(item.field_mappings)
            return mappings.dataset_id === datasetId
          })
          .map((item) => ({
            ...item,
            field_mappings: asObject(item.field_mappings),
            front_config: asObject(item.front_config),
            back_config: asObject(item.back_config),
          })) as SavedDesign[]
        setDesigns(matchingDesigns)
      } catch (failure) {
        if (active) setError(displayError(failure))
      } finally {
        if (active) setLoadingDesigns(false)
      }
    }
    void loadDesigns()
    return () => {
      active = false
    }
  }, [datasetId, ownerUserId])

  useEffect(() => {
    let active = true
    setStudents([])
    setLatestChallanStatus(new Map())
    setChallanRecordCount(0)
    setSelectedStudentIds(new Set())
    setSearch('')
    setStudentPage(1)
    setPreview(null)
    setPreviewStudentId('')
    setResults([])
    setBatchId('')
    if (!ownerUserId || !datasetId) {
      setLoadingStudents(false)
      return
    }

    setLoadingStudents(true)
    setError('')
    async function loadStudentsAndChallans() {
      try {
        const allStudents: StudentRecord[] = []
        let offset = 0
        while (active) {
          const { data, error: studentsError } = await supabase
            .from('students')
            .select(
              'id, owner_user_id, dataset_id, original_row_number, data, updated_at',
            )
            .eq('owner_user_id', ownerUserId)
            .eq('dataset_id', datasetId)
            .order('original_row_number', { ascending: true })
            .range(offset, offset + STUDENT_FETCH_SIZE - 1)
          if (studentsError) throw new Error(studentsError.message)
          const rows = data ?? []
          allStudents.push(
            ...rows.map((student) => ({
              ...student,
              data: asObject(student.data),
            })),
          )
          if (rows.length < STUDENT_FETCH_SIZE) break
          offset += STUDENT_FETCH_SIZE
        }
        if (!active) return

        const allChallans: ChallanRecord[] = []
        for (
          let offset = 0;
          offset < allStudents.length;
          offset += CHALLAN_QUERY_SIZE
        ) {
          const studentIds = allStudents
            .slice(offset, offset + CHALLAN_QUERY_SIZE)
            .map((student) => student.id)
          const { data, error: challansError } = await supabase
            .from('challans')
            .select('student_id, verification_status, created_at')
            .eq('owner_user_id', ownerUserId)
            .in('student_id', studentIds)
            .order('created_at', { ascending: false })
          if (challansError) throw new Error(challansError.message)
          allChallans.push(...(data ?? []))
        }
        if (!active) return

        const latest = new Map<string, ChallanRecord>()
        for (const challan of allChallans) {
          if (!latest.has(challan.student_id)) {
            latest.set(challan.student_id, challan)
          }
        }
        setStudents(allStudents)
        setLatestChallanStatus(
          new Map(
            Array.from(latest, ([studentId, challan]) => [
              studentId,
              challan.verification_status,
            ]),
          ),
        )
        setChallanRecordCount(allChallans.length)
      } catch (failure) {
        if (active) setError(displayError(failure))
      } finally {
        if (active) setLoadingStudents(false)
      }
    }
    void loadStudentsAndChallans()
    return () => {
      active = false
    }
  }, [datasetId, ownerUserId])

  useEffect(() => {
    templateImageCache.current.clear()
  }, [template?.id])

  const getTemplateImage = useCallback(async (path: string) => {
    let pending = templateImageCache.current.get(path)
    if (!pending) {
      pending = (async () => {
        const { data, error: downloadError } = await supabase.storage
          .from(TEMPLATE_BUCKET)
          .download(path)
        if (downloadError) throw new Error(downloadError.message)
        return loadImageFromBlob(data)
      })()
      templateImageCache.current.set(path, pending)
      pending.catch(() => templateImageCache.current.delete(path))
    }
    return pending
  }, [])

  async function chooseDesign(nextDesignId: string) {
    setDesignId(nextDesignId)
    setDesign(null)
    setTemplate(null)
    setPreview(null)
    setResults([])
    setError('')
    setMessage('')
    if (!nextDesignId || !ownerUserId) return
    const nextDesign = designs.find((item) => item.id === nextDesignId)
    if (!nextDesign) {
      setError('The selected saved design could not be found.')
      return
    }
    setDesign(nextDesign)
    setLoadingTemplate(true)
    try {
      const { data, error: queryError } = await supabase
        .from('card_templates')
        .select(
          'id, owner_user_id, name, front_background_path, back_background_path, card_width, card_height, settings, updated_at',
        )
        .eq('id', nextDesign.template_id)
        .eq('owner_user_id', ownerUserId)
        .single()
      if (queryError) throw new Error(queryError.message)
      setTemplate({
        ...data,
        settings: asObject(data.settings),
      } as CardTemplate)
    } catch (failure) {
      setDesign(null)
      setError(displayError(failure))
    } finally {
      setLoadingTemplate(false)
    }
  }

  function setStudentSelected(studentId: string, checked: boolean) {
    setSelectedStudentIds((current) => {
      const next = new Set(current)
      if (checked && eligibleIdSet.has(studentId)) next.add(studentId)
      else next.delete(studentId)
      return next
    })
    setPreview(null)
    setResults([])
    setMessage('')
  }

  function toggleAllEligible() {
    setSelectedStudentIds(
      allEligibleSelected
        ? new Set()
        : new Set(eligibleStudents.map((student) => student.id)),
    )
    setPreview(null)
    setResults([])
    setMessage('')
  }

  function getSideConfig(side: Side) {
    if (!design || !template) {
      throw new Error('Select a saved design before rendering cards.')
    }
    const config =
      side === 'front' ? design.front_config : design.back_config
    const settings = asObject(template.settings.image_dimensions)
    const sideSize = asObject(settings[side])
    const fallbackWidth = numberOr(
      sideSize.width,
      template.card_width,
    )
    const fallbackHeight = numberOr(
      sideSize.height,
      template.card_height,
    )
    return configForSide(
      config,
      fallbackWidth,
      fallbackHeight,
      availableColumns,
    )
  }

  const exportLayout = useMemo(() => {
    if (!design || !template) return null
    try {
      const front = getSideConfig('front')
      const back = getSideConfig('back')
      return {
        front: {
          width: front.width,
          height: front.height,
          available:
            Boolean(template.front_background_path) ||
            front.elements.length > 0,
        } satisfies ExportSideLayout,
        back: {
          width: back.width,
          height: back.height,
          available:
            Boolean(template.back_background_path) ||
            back.elements.length > 0,
        } satisfies ExportSideLayout,
        error: '',
      }
    } catch (failure) {
      return {
        front: { width: 0, height: 0, available: false },
        back: { width: 0, height: 0, available: false },
        error: displayError(failure),
      }
    }
  }, [availableColumns, design, template])

  async function renderStudentSides(student: StudentRecord) {
    if (!design || !template) {
      throw new Error('Select a saved design and template first.')
    }
    const rendered: RenderedSide[] = []
    for (const side of ['front', 'back'] as const) {
      const config = getSideConfig(side)
      const backgroundPath =
        side === 'front'
          ? template.front_background_path
          : template.back_background_path
      if (!backgroundPath && config.elements.length === 0) continue

      const canvas = document.createElement('canvas')
      canvas.width = config.width
      canvas.height = config.height
      const context = canvas.getContext('2d')
      if (!context) throw new Error('The card image canvas is unavailable.')
      context.fillStyle = '#ffffff'
      context.fillRect(0, 0, canvas.width, canvas.height)

      if (backgroundPath) {
        const background = await getTemplateImage(backgroundPath)
        drawContainedImage(context, background, 0, 0, canvas.width, canvas.height)
      }

      const warnings: string[] = []
      for (const element of config.elements) {
        const x = (element.x / 100) * canvas.width
        const y = (element.y / 100) * canvas.height
        const width = (element.width / 100) * canvas.width
        const height = (element.height / 100) * canvas.height
        context.save()
        context.translate(x + width / 2, y + height / 2)
        context.rotate((element.rotation * Math.PI) / 180)
        context.translate(-width / 2, -height / 2)

        if (element.kind === 'text' && element.column) {
          const value = cellText(student.data[element.column])
          if (value) {
            const style = [
              element.italic ? 'italic' : '',
              element.bold ? 'bold' : '',
              `${element.fontSize}px`,
              element.fontFamily,
            ]
              .filter(Boolean)
              .join(' ')
            context.font = style
            context.fillStyle = element.color
            context.textAlign = element.align
            context.textBaseline = 'middle'
            context.beginPath()
            context.rect(0, 0, width, height)
            context.clip()
            const inset = Math.min(2, width / 10)
            const maxTextWidth = Math.max(1, width - inset * 2)
            const lines = wrapText(context, value, maxTextWidth)
            const lineHeight = element.fontSize * 1.15
            const visibleLines = Math.max(
              1,
              Math.floor(height / Math.max(lineHeight, 1)),
            )
            const start = Math.max(
              0,
              Math.floor((lines.length - visibleLines) / 2),
            )
            const shownLines = lines.slice(start, start + visibleLines)
            const textX =
              element.align === 'left'
                ? inset
                : element.align === 'right'
                  ? width - inset
                  : width / 2
            const firstY =
              (height - shownLines.length * lineHeight) / 2 + lineHeight / 2
            shownLines.forEach((line, index) => {
              context.fillText(
                line,
                textX,
                firstY + index * lineHeight,
                maxTextWidth,
              )
            })
          }
        } else if (element.kind === 'image' && element.column) {
          const source = safeStudentImageSource(student.data[element.column])
          if (source) {
            try {
              const image = await loadImageFromSource(source)
              drawContainedImage(context, image, 0, 0, width, height)
            } catch (failure) {
              warnings.push(
                `${element.column}: ${displayError(failure)}`,
              )
            }
          }
        } else if (element.kind === 'qr' && element.qrColumns.length > 0) {
          const dataUrl = await createStudentQrDataUrl(
            element.qrColumns,
            student.data,
          )
          const qrImage = await loadImageFromSource(dataUrl)
          const size = Math.min(width, height)
          drawContainedImage(
            context,
            qrImage,
            (width - size) / 2,
            (height - size) / 2,
            size,
            size,
          )
        }
        context.restore()
      }
      rendered.push({ side, canvas, warnings })
    }
    return rendered
  }

  function selectionKeyFor(items: StudentRecord[]) {
    return items.map((student) => student.id).join('|')
  }

  async function createPreviewFor(student: StudentRecord) {
    if (!design || !template || selectedStudents.length === 0) return
    setPreviewLoading(true)
    setError('')
    setMessage('')
    try {
      const rendered = await renderStudentSides(student)
      const front = rendered.find((side) => side.side === 'front')
      const back = rendered.find((side) => side.side === 'back')
      if (!front && !back) {
        throw new Error('The saved design contains no sides to preview.')
      }
      const frontBlob = front ? await canvasToPng(front.canvas) : null
      const backBlob = back ? await canvasToPng(back.canvas) : null
      setPreviewStudentId(student.id)
      setPreviewSide(front ? 'front' : 'back')
      setPreview({
        studentId: student.id,
        selectionKey: selectionKeyFor(selectedStudents),
        designId: design.id,
        datasetId,
        frontUrl: frontBlob ? URL.createObjectURL(frontBlob) : '',
        backUrl: backBlob ? URL.createObjectURL(backBlob) : '',
        hasFront: Boolean(front),
        hasBack: Boolean(back),
        warnings: rendered.flatMap((side) =>
          side.warnings.map((warning) => `${side.side}: ${warning}`),
        ),
      })
    } catch (failure) {
      setPreview(null)
      setError(displayError(failure))
    } finally {
      setPreviewLoading(false)
    }
  }

  async function findReusableBatch(
    selected: StudentRecord[],
  ): Promise<ReusableBatch | null> {
    if (!design || !template || !ownerUserId) return null
    const { data: batches, error: batchError } = await supabase
      .from('generated_batches')
      .select('id, created_at, generation_status')
      .eq('owner_user_id', ownerUserId)
      .eq('design_id', design.id)
      .eq('dataset_id', datasetId)
      .in('generation_status', ['completed', 'failed'])
      .order('created_at', { ascending: false })
      .limit(25)
    if (batchError) throw new Error(batchError.message)

    const requestedIds = new Set(selected.map((student) => student.id))
    for (const batch of batches ?? []) {
      const createdAt = new Date(batch.created_at).getTime()
      if (
        createdAt < new Date(design.updated_at).getTime() ||
        createdAt < new Date(template.updated_at).getTime() ||
        selected.some(
          (student) => createdAt < new Date(student.updated_at).getTime(),
        )
      ) {
        continue
      }
      const { data: cards, error: cardsError } = await supabase
        .from('generated_cards')
        .select('student_id')
        .eq('owner_user_id', ownerUserId)
        .eq('batch_id', batch.id)
      if (cardsError) throw new Error(cardsError.message)
      const existingIds = new Set((cards ?? []).map((card) => card.student_id))
      const cardsFitSelection = Array.from(existingIds).every((id) =>
        requestedIds.has(id),
      )
      if (!cardsFitSelection) continue
      if (
        batch.generation_status === 'completed' &&
        existingIds.size === requestedIds.size &&
        Array.from(requestedIds).every((id) => existingIds.has(id))
      ) {
        return { id: batch.id, existingStudentIds: existingIds, complete: true }
      }
      if (batch.generation_status === 'failed') {
        return { id: batch.id, existingStudentIds: existingIds, complete: false }
      }
    }
    return null
  }

  async function uploadGeneratedCard(
    batch: { id: string },
    student: StudentRecord,
  ) {
    if (!ownerUserId || !design || !template) {
      throw new Error('Generation details are no longer available.')
    }
    const rendered = await renderStudentSides(student)
    const imageBlob = await combineSides(rendered)
    const path = `${ownerUserId}/${batch.id}/${student.id}-${crypto.randomUUID()}.png`
    const { error: storageError } = await supabase.storage
      .from(OUTPUT_BUCKET)
      .upload(path, imageBlob, {
        cacheControl: '3600',
        contentType: 'image/png',
        upsert: false,
      })
    if (storageError) throw new Error(storageError.message)

    let recordSaved = false
    try {
      const { error: insertError } = await supabase
        .from('generated_cards')
        .insert({
          owner_user_id: ownerUserId,
          batch_id: batch.id,
          student_id: student.id,
          storage_path: path,
        })
      if (insertError) throw new Error(insertError.message)
      recordSaved = true
    } catch (failure) {
      if (!recordSaved) {
        try {
          const { data: linked, error: lookupError } = await supabase
            .from('generated_cards')
            .select('id')
            .eq('owner_user_id', ownerUserId)
            .eq('storage_path', path)
            .limit(1)
          if (lookupError) throw new Error(lookupError.message)
          if (!linked?.length) {
            const { error: removeError } = await supabase.storage
              .from(OUTPUT_BUCKET)
              .remove([path])
            if (removeError) throw new Error(removeError.message)
          }
        } catch (cleanupFailure) {
          throw new Error(
            `${displayError(failure)}. The uploaded file was retained because cleanup could not be verified: ${displayError(cleanupFailure)}`,
          )
        }
      }
      throw failure
    }
    return rendered.flatMap((side) =>
      side.warnings.map((warning) => `${side.side}: ${warning}`),
    )
  }

  async function generateAndSave() {
    if (
      !ownerUserId ||
      !design ||
      !template ||
      !canFinalize ||
      generating
    ) {
      setError('Preview the selected students and design before saving cards.')
      return
    }

    setGenerating(true)
    setProgress({ finished: 0, total: selectedStudents.length })
    setResults([])
    setError('')
    setMessage('')
    let activeBatchId = ''
    try {
      const reusable = await findReusableBatch(selectedStudents)
      if (reusable?.complete) {
        const reusedResults = selectedStudents.map((student) => ({
          studentId: student.id,
          studentName: getStudentDisplayName(student),
          status: 'reused' as const,
          message: 'Matching saved card already exists; reused without duplication.',
        }))
        setBatchId(reusable.id)
        setResults(reusedResults)
        setProgress({
          finished: selectedStudents.length,
          total: selectedStudents.length,
        })
        setMessage(
          `Existing batch ${reusable.id} was reused. No duplicate cards were created.`,
        )
        return
      }

      if (reusable) {
        const { error: updateError } = await supabase
          .from('generated_batches')
          .update({
            generation_status: 'processing',
            student_count: selectedStudents.length,
          })
          .eq('id', reusable.id)
          .eq('owner_user_id', ownerUserId)
        if (updateError) throw new Error(updateError.message)
        activeBatchId = reusable.id
      } else {
        const { data: batch, error: insertError } = await supabase
          .from('generated_batches')
          .insert({
            owner_user_id: ownerUserId,
            design_id: design.id,
            dataset_id: datasetId,
            generation_status: 'processing',
            student_count: selectedStudents.length,
          })
          .select('id')
          .single()
        if (insertError) throw new Error(insertError.message)
        activeBatchId = batch.id
      }

      setBatchId(activeBatchId)
      const existingIds = reusable?.existingStudentIds ?? new Set<string>()
      const nextResults: GenerationResult[] = selectedStudents
        .filter((student) => existingIds.has(student.id))
        .map((student) => ({
          studentId: student.id,
          studentName: getStudentDisplayName(student),
          status: 'reused',
          message: 'Existing card in this batch was retained.',
        }))
      setResults(nextResults)
      let finished = existingIds.size
      let generatedCount = existingIds.size
      setProgress({ finished, total: selectedStudents.length })

      for (const student of selectedStudents) {
        if (existingIds.has(student.id)) continue
        try {
          const warnings = await uploadGeneratedCard(
            { id: activeBatchId },
            student,
          )
          nextResults.push({
            studentId: student.id,
            studentName: getStudentDisplayName(student),
            status: 'success',
            message: warnings.length
              ? `Saved privately. Image warnings: ${warnings.join('; ')}`
              : 'Card generated and saved privately.',
          })
          generatedCount += 1
        } catch (failure) {
          nextResults.push({
            studentId: student.id,
            studentName: getStudentDisplayName(student),
            status: 'failed',
            message: displayError(failure),
          })
        }
        finished += 1
        setResults([...nextResults])
        setProgress({ finished, total: selectedStudents.length })
      }

      const failedCount = nextResults.filter(
        (result) => result.status === 'failed',
      ).length
      const finalStatus =
        failedCount === 0 ? 'completed' : 'failed'
      const { error: batchUpdateError } = await supabase
        .from('generated_batches')
        .update({
          generation_status: finalStatus,
          student_count: generatedCount,
        })
        .eq('id', activeBatchId)
        .eq('owner_user_id', ownerUserId)
      if (batchUpdateError) {
        throw new Error(
          `Cards were processed, but the batch status could not be updated: ${batchUpdateError.message}`,
        )
      }
      setMessage(
        `Generation finished: ${generatedCount} card${generatedCount === 1 ? '' : 's'} saved, ${failedCount} failed. Batch ${activeBatchId}.`,
      )
    } catch (failure) {
      setError(displayError(failure))
      if (activeBatchId) {
        const { error: updateError } = await supabase
          .from('generated_batches')
          .update({ generation_status: 'failed' })
          .eq('id', activeBatchId)
          .eq('owner_user_id', ownerUserId)
        if (updateError) {
          setError(
            `${displayError(failure)} Batch failure status also could not be saved: ${updateError.message}`,
          )
        }
      }
    } finally {
      setGenerating(false)
    }
  }

  async function generatePreview() {
    if (!design || !template || selectedStudents.length === 0) {
      setError('Select a saved design and at least one eligible student.')
      return
    }
    await createPreviewFor(selectedStudents[0])
  }

  const previewUrl =
    previewSide === 'front' ? preview?.frontUrl : preview?.backUrl
  const selectedStudentSummary = currentPreviewStudent
    ? `${getStudentDisplayName(currentPreviewStudent)} · row ${currentPreviewStudent.original_row_number}`
    : 'No student selected'

  return (
    <section className="mx-auto max-w-7xl px-5 pb-12 sm:px-8">
      <div className="mb-6">
        <p className="text-sm font-semibold text-indigo-600">Card generation</p>
        <h2 className="mt-2 text-2xl font-semibold tracking-tight text-slate-950">
          Generate ID cards
        </h2>
        <p className="mt-2 max-w-3xl text-sm leading-6 text-slate-600">
          Select an imported dataset and saved design, preview the selected
          students, then save private PNG card images. Download and PDF export
          options are available for saved cards below.
        </p>
      </div>

      <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm sm:p-6">
        <div className="grid gap-4 md:grid-cols-2">
          <label className="block">
            <span className="mb-1.5 block text-sm font-medium text-slate-700">
              Student dataset
            </span>
            <select
              className="h-11 w-full rounded-xl border border-slate-200 bg-white px-3 text-sm outline-none focus:border-indigo-500"
              disabled={loadingDatasets || datasets.length === 0 || generating}
              onChange={(event) => {
                setDatasetId(event.target.value)
                setPreview(null)
              }}
              value={datasetId}
            >
              {datasets.length === 0 ? (
                <option value="">No imported datasets</option>
              ) : (
                <>
                  <option value="">Choose a dataset</option>
                  {datasets.map((dataset) => (
                    <option key={dataset.id} value={dataset.id}>
                      {dataset.name}
                    </option>
                  ))}
                </>
              )}
            </select>
          </label>
          <label className="block">
            <span className="mb-1.5 block text-sm font-medium text-slate-700">
              Saved card design
            </span>
            <select
              className="h-11 w-full rounded-xl border border-slate-200 bg-white px-3 text-sm outline-none focus:border-indigo-500"
              disabled={!datasetId || loadingDesigns || generating}
              onChange={(event) => void chooseDesign(event.target.value)}
              value={designId}
            >
              <option value="">
                {loadingDesigns
                  ? 'Loading designs…'
                  : designs.length
                    ? 'Choose a saved design'
                    : 'No saved designs for this dataset'}
              </option>
              {designs.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.name}
                </option>
              ))}
            </select>
          </label>
        </div>

        {loadingStudents || loadingTemplate ? (
          <div className="mt-5 flex items-center gap-3 rounded-xl bg-slate-50 px-4 py-4 text-sm text-slate-600">
            <span className="size-4 animate-spin rounded-full border-2 border-indigo-200 border-t-indigo-600" />
            {loadingStudents ? 'Loading students and challan status…' : 'Loading saved template…'}
          </div>
        ) : datasetId && (
          <div className="mt-5 grid gap-3 sm:grid-cols-3">
            <div className="rounded-xl border border-slate-200 bg-slate-50/70 px-4 py-3">
              <p className="text-xs text-slate-500">Students in dataset</p>
              <p className="mt-1 text-xl font-semibold text-slate-900">
                {students.length.toLocaleString()}
              </p>
            </div>
            <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3">
              <p className="text-xs text-emerald-700">Eligible</p>
              <p className="mt-1 text-xl font-semibold text-emerald-800">
                {eligibleStudents.length.toLocaleString()}
              </p>
            </div>
            <div className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3">
              <p className="text-xs text-rose-700">Excluded</p>
              <p className="mt-1 text-xl font-semibold text-rose-800">
                {excludedStudents.toLocaleString()}
              </p>
            </div>
          </div>
        )}

        {datasetId && !loadingStudents && (
          <p className="mt-3 text-xs leading-5 text-slate-500">
            {verificationApplied
              ? 'Challan verification is applied. Only students with a latest Accepted challan are eligible.'
              : 'No challan records exist for this dataset, so all students are eligible.'}
          </p>
        )}
      </section>

      {error && (
        <div
          className="mt-5 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm leading-5 text-rose-700"
          role="alert"
        >
          {error}
        </div>
      )}
      {message && (
        <div
          className="mt-5 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm leading-5 text-emerald-800"
          role="status"
        >
          {message}
        </div>
      )}

      {datasetId && !loadingStudents && (
        <div className="mt-6 grid gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
          <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
            <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
              <div>
                <h3 className="text-base font-semibold text-slate-950">
                  Select eligible students
                </h3>
                <p className="mt-1 text-sm text-slate-500">
                  {selectedStudents.length} selected of {eligibleStudents.length} eligible
                </p>
              </div>
              <div className="flex gap-2">
                <button
                  className="rounded-lg border border-slate-200 px-3 py-2 text-xs font-medium text-slate-600 hover:bg-slate-50 disabled:opacity-50"
                  disabled={eligibleStudents.length === 0 || generating}
                  onClick={toggleAllEligible}
                  type="button"
                >
                  {allEligibleSelected ? 'Clear selection' : 'Select all eligible'}
                </button>
                <button
                  className="rounded-lg border border-slate-200 px-3 py-2 text-xs font-medium text-slate-600 hover:bg-slate-50 disabled:opacity-50"
                  disabled={selectedStudents.length === 0 || generating}
                  onClick={() => {
                    setSelectedStudentIds(new Set())
                    setPreview(null)
                    setResults([])
                  }}
                  type="button"
                >
                  Clear
                </button>
              </div>
            </div>

            <label className="relative mt-4 block">
              <span className="sr-only">Search students</span>
              <input
                className="h-10 w-full rounded-lg border border-slate-200 px-3 text-sm outline-none focus:border-indigo-500"
                onChange={(event) => {
                  setSearch(event.target.value)
                  setStudentPage(1)
                }}
                placeholder="Search imported columns"
                value={search}
              />
            </label>

            {students.length === 0 ? (
              <p className="mt-5 rounded-xl bg-slate-50 px-4 py-8 text-center text-sm text-slate-500">
                This dataset has no student records.
              </p>
            ) : filteredStudents.length === 0 ? (
              <p className="mt-5 rounded-xl bg-slate-50 px-4 py-8 text-center text-sm text-slate-500">
                No students match this search.
              </p>
            ) : (
              <>
                <div className="mt-4 max-h-[28rem] overflow-auto rounded-xl border border-slate-100">
                  <table className="w-full min-w-[32rem] text-left text-sm">
                    <thead className="sticky top-0 bg-slate-50 text-xs text-slate-500">
                      <tr>
                        <th className="px-3 py-2.5 font-medium">Select</th>
                        <th className="px-3 py-2.5 font-medium">Student</th>
                        <th className="px-3 py-2.5 font-medium">Row</th>
                        <th className="px-3 py-2.5 font-medium">Challan</th>
                      </tr>
                    </thead>
                    <tbody>
                      {visibleStudents.map((student) => {
                        const eligible = eligibleIdSet.has(student.id)
                        const status = latestChallanStatus.get(student.id)
                        return (
                          <tr
                            className="border-t border-slate-100"
                            key={student.id}
                          >
                            <td className="px-3 py-2.5">
                              <input
                                aria-label={`Select ${getStudentDisplayName(student)}`}
                                checked={selectedStudentIds.has(student.id)}
                                className="size-4 accent-indigo-600"
                                disabled={!eligible || generating}
                                onChange={(event) =>
                                  setStudentSelected(
                                    student.id,
                                    event.target.checked,
                                  )
                                }
                                type="checkbox"
                              />
                            </td>
                            <td className="max-w-56 truncate px-3 py-2.5 text-slate-800">
                              {getStudentDisplayName(student)}
                            </td>
                            <td className="px-3 py-2.5 text-xs text-slate-500">
                              {student.original_row_number}
                            </td>
                            <td className="px-3 py-2.5">
                              {verificationApplied ? (
                                <span
                                  className={`rounded-full px-2 py-1 text-[11px] font-medium ${
                                    status === 'accepted'
                                      ? 'bg-emerald-50 text-emerald-700'
                                      : status === 'rejected'
                                        ? 'bg-rose-50 text-rose-700'
                                        : 'bg-amber-50 text-amber-700'
                                  }`}
                                >
                                  {status ?? 'No record'}
                                </span>
                              ) : (
                                <span className="text-xs text-slate-400">
                                  Not required
                                </span>
                              )}
                            </td>
                          </tr>
                        )
                      })}
                    </tbody>
                  </table>
                </div>
                <div className="mt-3 flex items-center justify-between gap-3 text-xs text-slate-500">
                  <span>
                    Page {studentPage} of {pageCount} · {filteredStudents.length} students
                  </span>
                  <div className="flex gap-2">
                    <button
                      className="rounded border border-slate-200 px-2.5 py-1.5 disabled:opacity-40"
                      disabled={studentPage <= 1}
                      onClick={() => setStudentPage((page) => page - 1)}
                      type="button"
                    >
                      Previous
                    </button>
                    <button
                      className="rounded border border-slate-200 px-2.5 py-1.5 disabled:opacity-40"
                      disabled={studentPage >= pageCount}
                      onClick={() => setStudentPage((page) => page + 1)}
                      type="button"
                    >
                      Next
                    </button>
                  </div>
                </div>
              </>
            )}
          </section>

          <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h3 className="text-base font-semibold text-slate-950">
                  Card preview
                </h3>
                <p className="mt-1 text-sm text-slate-500">
                  Review the saved layout before saving generated cards.
                </p>
              </div>
              <button
                className="rounded-lg bg-indigo-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-indigo-700 disabled:opacity-50"
                disabled={
                  !design ||
                  !template ||
                  selectedStudents.length === 0 ||
                  previewLoading ||
                  generating
                }
                onClick={() => void generatePreview()}
                type="button"
              >
                {previewLoading ? 'Rendering…' : 'Preview selection'}
              </button>
            </div>

            {design && template && selectedStudents.length > 0 && (
              <div className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-xl bg-slate-50 px-3.5 py-3">
                <div className="min-w-0">
                  <p className="truncate text-sm font-medium text-slate-800">
                    {currentPreviewStudent
                      ? selectedStudentSummary
                      : 'Select students to preview'}
                  </p>
                  <p className="text-xs text-slate-500">
                    {selectedStudents.length} selected student
                    {selectedStudents.length === 1 ? '' : 's'}
                  </p>
                </div>
                <div className="flex gap-2">
                  <button
                    className="rounded border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-600 disabled:opacity-40"
                    disabled={
                      !currentPreviewStudent ||
                      selectedStudents.findIndex(
                        (student) => student.id === currentPreviewStudent.id,
                      ) <= 0 ||
                      previewLoading
                    }
                    onClick={() => {
                      const index = selectedStudents.findIndex(
                        (student) => student.id === currentPreviewStudent?.id,
                      )
                      const student = selectedStudents[index - 1]
                      if (student) void createPreviewFor(student)
                    }}
                    type="button"
                  >
                    Previous student
                  </button>
                  <button
                    className="rounded border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-600 disabled:opacity-40"
                    disabled={
                      !currentPreviewStudent ||
                      selectedStudents.findIndex(
                        (student) => student.id === currentPreviewStudent.id,
                      ) >=
                        selectedStudents.length - 1 ||
                      previewLoading
                    }
                    onClick={() => {
                      const index = selectedStudents.findIndex(
                        (student) => student.id === currentPreviewStudent?.id,
                      )
                      const student = selectedStudents[index + 1]
                      if (student) void createPreviewFor(student)
                    }}
                    type="button"
                  >
                    Next student
                  </button>
                </div>
              </div>
            )}

            {preview && (
              <>
                <div className="mt-4 flex gap-2">
                  {(['front', 'back'] as const).map((side) => {
                    const hasSide =
                      side === 'front' ? preview.hasFront : preview.hasBack
                    return (
                      <button
                        aria-pressed={previewSide === side}
                        className={`rounded-lg px-3.5 py-2 text-xs font-semibold capitalize disabled:opacity-40 ${
                          previewSide === side
                            ? 'bg-indigo-600 text-white'
                            : 'border border-slate-200 text-slate-600'
                        }`}
                        disabled={!hasSide}
                        key={side}
                        onClick={() => setPreviewSide(side)}
                        type="button"
                      >
                        {side}
                      </button>
                    )
                  })}
                </div>
                <div className="mt-3 flex min-h-64 items-center justify-center rounded-xl border border-dashed border-slate-300 bg-slate-50 p-4">
                  {previewUrl ? (
                    <img
                      alt={`${previewSide} generated card preview`}
                      className="max-h-[28rem] max-w-full object-contain"
                      src={previewUrl}
                    />
                  ) : (
                    <p className="text-sm text-slate-500">
                      This design has no {previewSide} side.
                    </p>
                  )}
                </div>
                {preview.warnings.length > 0 && (
                  <div className="mt-3 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs leading-5 text-amber-900">
                    Some image fields could not be rendered: {preview.warnings.join('; ')}
                  </div>
                )}
              </>
            )}

            {selectedStudents.length === 0 && (
              <p className="mt-5 rounded-xl bg-slate-50 px-4 py-10 text-center text-sm text-slate-500">
                Select one or more eligible students to preview their cards.
              </p>
            )}

            <button
              className="mt-4 w-full rounded-xl bg-slate-900 px-4 py-3 text-sm font-semibold text-white hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-50"
              disabled={!canFinalize || generating || previewLoading}
              onClick={() => void generateAndSave()}
              type="button"
            >
              {generating ? 'Generating cards…' : 'Generate and save selected cards'}
            </button>
            {preview && !canFinalize && (
              <p className="mt-2 text-xs text-amber-700">
                The selection or design changed. Preview it again before saving.
              </p>
            )}

            {generating && (
              <div className="mt-4" aria-live="polite">
                <div className="mb-2 flex justify-between gap-3 text-xs text-slate-600">
                  <span>
                    Saving card {progress.finished.toLocaleString()} of{' '}
                    {progress.total.toLocaleString()}
                  </span>
                  <span>
                    {progress.total
                      ? Math.round((progress.finished / progress.total) * 100)
                      : 0}
                    %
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
                      width: `${
                        progress.total
                          ? (progress.finished / progress.total) * 100
                          : 0
                      }%`,
                    }}
                  />
                </div>
              </div>
            )}
          </section>
        </div>
      )}

      {results.length > 0 && (
        <section className="mt-6 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h3 className="text-base font-semibold text-slate-950">
                Generation results
              </h3>
              <p className="mt-1 text-sm text-slate-500">
                Batch {batchId}
              </p>
            </div>
            <p className="text-sm text-slate-600">
              {results.filter((result) => result.status !== 'failed').length} saved or reused ·{' '}
              {results.filter((result) => result.status === 'failed').length} failed
            </p>
          </div>
          <div className="mt-4 max-h-80 overflow-auto rounded-xl border border-slate-100">
            <table className="w-full min-w-[36rem] text-left text-sm">
              <thead className="sticky top-0 bg-slate-50 text-xs text-slate-500">
                <tr>
                  <th className="px-3 py-2.5 font-medium">Student</th>
                  <th className="px-3 py-2.5 font-medium">Result</th>
                  <th className="px-3 py-2.5 font-medium">Details</th>
                </tr>
              </thead>
              <tbody>
                {results.map((result) => (
                  <tr className="border-t border-slate-100" key={result.studentId}>
                    <td className="px-3 py-2.5 font-medium text-slate-800">
                      {result.studentName}
                    </td>
                    <td className="px-3 py-2.5">
                      <span
                        className={`rounded-full px-2 py-1 text-[11px] font-semibold ${
                          result.status === 'failed'
                            ? 'bg-rose-50 text-rose-700'
                            : result.status === 'reused'
                              ? 'bg-slate-100 text-slate-700'
                              : 'bg-emerald-50 text-emerald-700'
                        }`}
                      >
                        {result.status === 'reused' ? 'Reused' : result.status}
                      </span>
                    </td>
                    <td className="max-w-lg px-3 py-2.5 text-xs leading-5 text-slate-600">
                      {result.message}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {ownerUserId && datasetId && design && template && exportLayout && (
        <CardExportWorkspace
          back={exportLayout.back}
          datasetId={datasetId}
          designId={design.id}
          designName={design.name}
          front={exportLayout.front}
          generationInProgress={generating}
          layoutError={exportLayout.error}
          ownerUserId={ownerUserId}
          refreshKey={batchId}
          students={students}
          studentsReady={!loadingStudents}
        />
      )}
    </section>
  )
}

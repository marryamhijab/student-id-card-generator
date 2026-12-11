import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type DragEvent,
  type PointerEvent,
} from 'react'
import type { CardTemplate } from './CardTemplateWorkspace'
import { createStudentQrDataUrl } from '../lib/cardQr'
import { supabase } from '../lib/supabase'

type Side = 'front' | 'back'
type ElementKind = 'text' | 'image' | 'qr'
type TextAlignment = 'left' | 'center' | 'right'

interface StudentDataset {
  id: string
  name: string
  columns_metadata: string[]
}

interface DesignElement {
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
  align: TextAlignment
  bold: boolean
  italic: boolean
  rotation: number
}

interface SavedDesign {
  id: string
  name: string
  field_mappings: Record<string, unknown>
  front_config: Record<string, unknown>
  back_config: Record<string, unknown>
}

interface PointerAction {
  pointerId: number
  elementId: string
  mode: 'move' | 'resize'
  startX: number
  startY: number
  canvasWidth: number
  canvasHeight: number
  elementX: number
  elementY: number
  elementWidth: number
  elementHeight: number
}

const FIELD_DRAG_TYPE = 'application/x-id-card-designer-field'
const FONT_FAMILIES = [
  'Arial',
  'Inter',
  'Georgia',
  'Times New Roman',
  'Courier New',
  'Verdana',
]
const IMAGE_COLUMN_PATTERN = /photo|image|picture|portrait|avatar/i
const EMPTY_STUDENT_DATA: Record<string, unknown> = {}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function finiteNumber(value: unknown, fallback: number) {
  return typeof value === 'number' && Number.isFinite(value)
    ? value
    : fallback
}

function clamp(value: number, min: number, max: number) {
  return Math.min(Math.max(value, min), max)
}

function displayValue(value: unknown) {
  if (value == null || value === '') return ''
  if (typeof value === 'string') return value
  if (typeof value === 'number' || typeof value === 'boolean') {
    return String(value)
  }
  return JSON.stringify(value) ?? String(value)
}

function imageSource(value: unknown) {
  if (typeof value !== 'string' || value.length > 15_000_000) return ''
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

function getSideDimensions(template: CardTemplate, side: Side) {
  const imageDimensions = template.settings.image_dimensions
  if (isRecord(imageDimensions)) {
    const sideDimensions = imageDimensions[side]
    if (
      isRecord(sideDimensions) &&
      typeof sideDimensions.width === 'number' &&
      typeof sideDimensions.height === 'number' &&
      sideDimensions.width > 0 &&
      sideDimensions.height > 0
    ) {
      return {
        width: sideDimensions.width,
        height: sideDimensions.height,
      }
    }
  }
  return {
    width: template.card_width,
    height: template.card_height,
  }
}

function createElement(
  kind: ElementKind,
  column: string | null,
  referenceWidth: number,
  x = 33,
  y = 40,
): DesignElement {
  const isBox = kind !== 'text'
  return {
    id: crypto.randomUUID(),
    kind,
    column,
    qrColumns: [],
    x,
    y,
    width: kind === 'qr' ? 16 : kind === 'image' ? 20 : 36,
    height: kind === 'qr' ? 16 : kind === 'image' ? 22 : 12,
    fontSize: Math.max(12, Math.round(referenceWidth * 0.045)),
    fontFamily: 'Arial',
    color: '#111827',
    align: 'left',
    bold: !isBox,
    italic: false,
    rotation: 0,
  }
}

function normalizeElement(
  value: unknown,
  availableColumns: string[],
): DesignElement | null {
  if (!isRecord(value)) return null
  const kind = value.kind
  if (kind !== 'text' && kind !== 'image' && kind !== 'qr') return null
  const align =
    value.align === 'center' || value.align === 'right'
      ? value.align
      : 'left'
  const column =
    kind !== 'qr' && typeof value.column === 'string' ? value.column : null
  if (kind !== 'qr' && (!column || !availableColumns.includes(column))) {
    return null
  }
  const width = clamp(finiteNumber(value.width, 30), 5, 100)
  const height = clamp(finiteNumber(value.height, 12), 5, 100)
  return {
    id: typeof value.id === 'string' ? value.id : crypto.randomUUID(),
    kind,
    column,
    qrColumns: Array.isArray(value.qrColumns)
      ? value.qrColumns.filter(
          (item): item is string =>
            typeof item === 'string' && availableColumns.includes(item),
        )
      : [],
    x: clamp(finiteNumber(value.x, 33), 0, 100 - width),
    y: clamp(finiteNumber(value.y, 40), 0, 100 - height),
    width,
    height,
    fontSize: clamp(finiteNumber(value.fontSize, 24), 8, 240),
    fontFamily:
      typeof value.fontFamily === 'string' &&
      FONT_FAMILIES.includes(value.fontFamily)
        ? value.fontFamily
        : 'Arial',
    color:
      typeof value.color === 'string' && /^#[\da-f]{6}$/i.test(value.color)
        ? value.color
        : '#111827',
    align,
    bold: value.bold === true,
    italic: value.italic === true,
    rotation: clamp(finiteNumber(value.rotation, 0), -180, 180),
  }
}

function elementsFromConfig(
  config: Record<string, unknown>,
  availableColumns: string[],
) {
  if (!Array.isArray(config.elements)) return []
  return config.elements
    .map((element) => normalizeElement(element, availableColumns))
    .filter((element): element is DesignElement => element !== null)
}

function imageColumn(
  column: string,
  sample: Record<string, unknown>,
) {
  return (
    IMAGE_COLUMN_PATTERN.test(column) ||
    Boolean(imageSource(sample[column]))
  )
}

function configFor(elements: DesignElement[], width: number, height: number) {
  return {
    canvas_width: width,
    canvas_height: height,
    elements,
  }
}

export function CardDesignerWorkspace({
  template,
  ownerUserId,
  onClose,
}: {
  template: CardTemplate
  ownerUserId: string
  onClose: () => void
}) {
  const [datasets, setDatasets] = useState<StudentDataset[]>([])
  const [datasetId, setDatasetId] = useState('')
  const [sampleStudent, setSampleStudent] = useState<{
    datasetId: string
    data: Record<string, unknown>
  }>({ datasetId: '', data: {} })
  const [datasetLoading, setDatasetLoading] = useState(true)
  const [designs, setDesigns] = useState<SavedDesign[]>([])
  const [designsLoading, setDesignsLoading] = useState(false)
  const [designId, setDesignId] = useState('')
  const [designName, setDesignName] = useState(`${template.name} Design`)
  const [frontElements, setFrontElements] = useState<DesignElement[]>([])
  const [backElements, setBackElements] = useState<DesignElement[]>([])
  const [activeSide, setActiveSide] = useState<Side>(
    template.front_background_path ? 'front' : 'back',
  )
  const [selectedElementId, setSelectedElementId] = useState('')
  const [canvasWidth, setCanvasWidth] = useState(0)
  const [qrPreviewByElementId, setQrPreviewByElementId] = useState<
    Record<string, string>
  >({})
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')
  const [pointerAction, setPointerAction] = useState<PointerAction | null>(null)
  const canvasRef = useRef<HTMLDivElement>(null)
  const designLoadSequence = useRef(0)

  const selectedDataset = datasets.find((dataset) => dataset.id === datasetId)
  const columns = selectedDataset?.columns_metadata ?? []
  const sampleData =
    sampleStudent.datasetId === datasetId
      ? sampleStudent.data
      : EMPTY_STUDENT_DATA
  const activeElements =
    activeSide === 'front' ? frontElements : backElements
  const selectedElement = activeElements.find(
    (element) => element.id === selectedElementId,
  )
  const activeDimensions = getSideDimensions(template, activeSide)
  const backgroundUrl =
    activeSide === 'front'
      ? template.front_preview_url
      : template.back_preview_url

  const setElementsForSide = useCallback(
    (update: (current: DesignElement[]) => DesignElement[]) => {
      if (activeSide === 'front') setFrontElements(update)
      else setBackElements(update)
    },
    [activeSide],
  )

  const loadDesigns = useCallback(async () => {
    const requestSequence = ++designLoadSequence.current
    if (!datasetId) {
      setDesigns([])
      setDesignsLoading(false)
      return
    }
    setDesignsLoading(true)
    setError('')
    try {
      const { data, error: queryError } = await supabase
        .from('card_designs')
        .select('id, name, field_mappings, front_config, back_config')
        .eq('owner_user_id', ownerUserId)
        .eq('template_id', template.id)
        .order('updated_at', { ascending: false })
      if (queryError) throw new Error(queryError.message)

      const matchingDesigns = (data ?? [])
        .filter((design) => {
          const mappings = isRecord(design.field_mappings)
            ? design.field_mappings
            : {}
          return mappings.dataset_id === datasetId
        })
        .map((design) => ({
          ...design,
          field_mappings: isRecord(design.field_mappings)
            ? design.field_mappings
            : {},
          front_config: isRecord(design.front_config)
            ? design.front_config
            : {},
          back_config: isRecord(design.back_config)
            ? design.back_config
            : {},
        }))
      if (requestSequence === designLoadSequence.current) {
        setDesigns(matchingDesigns as SavedDesign[])
      }
    } catch (failure) {
      if (requestSequence === designLoadSequence.current) {
        setError(
          failure instanceof Error
            ? failure.message
            : 'Saved designs could not be loaded.',
        )
      }
    } finally {
      if (requestSequence === designLoadSequence.current) {
        setDesignsLoading(false)
      }
    }
  }, [datasetId, ownerUserId, template.id])

  useEffect(() => {
    let active = true
    setDatasetLoading(true)
    setError('')
    async function loadDatasets() {
      try {
        const { data, error: queryError } = await supabase
          .from('student_datasets')
          .select('id, name, columns_metadata')
          .eq('owner_user_id', ownerUserId)
          .order('created_at', { ascending: false })
        if (queryError) throw new Error(queryError.message)
        if (!active) return
        const available = (data ?? []).map((dataset) => ({
          ...dataset,
          columns_metadata: Array.isArray(dataset.columns_metadata)
            ? dataset.columns_metadata.filter(
                (column): column is string => typeof column === 'string',
              )
            : [],
        }))
        setDatasets(available)
        setDatasetId((current) =>
          current && available.some((dataset) => dataset.id === current)
            ? current
            : available[0]?.id ?? '',
        )
      } catch (failure) {
        if (active) {
          setError(
            failure instanceof Error
              ? failure.message
              : 'Datasets could not be loaded.',
          )
        }
      } finally {
        if (active) setDatasetLoading(false)
      }
    }
    void loadDatasets()
    return () => {
      active = false
    }
  }, [ownerUserId])

  useEffect(() => {
    let active = true
    if (!datasetId) return
    async function loadSampleStudent() {
      try {
        const { data, error: queryError } = await supabase
          .from('students')
          .select('data')
          .eq('owner_user_id', ownerUserId)
          .eq('dataset_id', datasetId)
          .order('original_row_number', { ascending: true })
          .limit(1)
          .maybeSingle()
        if (!active) return
        if (queryError) {
          setError(queryError.message)
          return
        }
        setSampleStudent({
          datasetId,
          data: isRecord(data?.data) ? data.data : {},
        })
      } catch (failure) {
        if (active) {
          setError(
            failure instanceof Error
              ? failure.message
              : 'A preview student could not be loaded.',
          )
        }
      }
    }
    void loadSampleStudent()
    return () => {
      active = false
    }
  }, [datasetId, ownerUserId])

  useEffect(() => {
    setDesignId('')
    setDesignName(`${template.name} Design`)
    setFrontElements([])
    setBackElements([])
    setSelectedElementId('')
    setMessage('')
  }, [datasetId, template.id, template.name])

  useEffect(() => {
    void loadDesigns()
  }, [loadDesigns])

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    const observer = new ResizeObserver((entries) => {
      const entry = entries[0]
      if (entry) setCanvasWidth(entry.contentRect.width)
    })
    observer.observe(canvas)
    return () => observer.disconnect()
  }, [activeSide, template.id])

  const imageColumns = useMemo(
    () => columns.filter((column) => imageColumn(column, sampleData)),
    [columns, sampleData],
  )

  useEffect(() => {
    let active = true
    const qrElements = activeElements.filter(
      (element) => element.kind === 'qr' && element.qrColumns.length > 0,
    )
    setQrPreviewByElementId({})
    if (qrElements.length === 0) return

    Promise.all(
      qrElements.map(async (element) => [
        element.id,
        await createStudentQrDataUrl(element.qrColumns, sampleData),
      ] as const),
    )
      .then((previews) => {
        if (active) setQrPreviewByElementId(Object.fromEntries(previews))
      })
      .catch((failure: unknown) => {
        if (active) {
          setError(
            failure instanceof Error
              ? `QR preview could not be generated locally: ${failure.message}`
              : 'QR preview could not be generated locally.',
          )
        }
      })

    return () => {
      active = false
    }
  }, [activeElements, sampleData])

  function setDataset(value: string) {
    setDatasetId(value)
    setError('')
    setMessage('')
  }

  function getReferenceWidth(side = activeSide) {
    return getSideDimensions(template, side).width
  }

  function addElement(kind: ElementKind, column: string | null) {
    const element = createElement(
      kind,
      column,
      getReferenceWidth(),
      kind === 'qr' ? 74 : 32,
      40,
    )
    setElementsForSide((current) => [...current, element])
    setSelectedElementId(element.id)
    setError('')
  }

  function handleFieldDragStart(
    event: DragEvent<HTMLButtonElement>,
    kind: ElementKind,
    column: string | null,
  ) {
    event.dataTransfer.setData(
      FIELD_DRAG_TYPE,
      JSON.stringify({ kind, column }),
    )
    event.dataTransfer.effectAllowed = 'copy'
  }

  function handleCanvasDrop(event: DragEvent<HTMLDivElement>) {
    event.preventDefault()
    const canvas = event.currentTarget.getBoundingClientRect()
    const raw = event.dataTransfer.getData(FIELD_DRAG_TYPE)
    if (!raw) return
    try {
      const dropped = JSON.parse(raw) as {
        kind?: unknown
        column?: unknown
      }
      const droppedKind = dropped.kind
      const droppedColumn =
        typeof dropped.column === 'string' ? dropped.column : null
      if (
        (droppedKind !== 'text' &&
          droppedKind !== 'image' &&
          droppedKind !== 'qr') ||
        (droppedKind === 'qr' && droppedColumn !== null) ||
        (droppedKind !== 'qr' &&
          (!droppedColumn || !columns.includes(droppedColumn)))
      ) {
        throw new Error('This field could not be added to the canvas.')
      }
      const element = createElement(
        droppedKind,
        droppedColumn,
        getReferenceWidth(),
        clamp(((event.clientX - canvas.left) / canvas.width) * 100, 0, 85),
        clamp(((event.clientY - canvas.top) / canvas.height) * 100, 0, 85),
      )
      const positionedElement = {
        ...element,
        x: clamp(element.x, 0, 100 - element.width),
        y: clamp(element.y, 0, 100 - element.height),
      }
      setElementsForSide((current) => [...current, positionedElement])
      setSelectedElementId(positionedElement.id)
      setError('')
    } catch (failure) {
      setError(
        failure instanceof Error
          ? failure.message
          : 'This field could not be added to the canvas.',
      )
    }
  }

  function beginPointerAction(
    event: PointerEvent<HTMLDivElement | HTMLButtonElement>,
    element: DesignElement,
    mode: PointerAction['mode'],
  ) {
    const canvas = canvasRef.current
    if (!canvas) return
    event.preventDefault()
    event.stopPropagation()
    const rect = canvas.getBoundingClientRect()
    canvas.setPointerCapture(event.pointerId)
    setSelectedElementId(element.id)
    setPointerAction({
      pointerId: event.pointerId,
      elementId: element.id,
      mode,
      startX: event.clientX,
      startY: event.clientY,
      canvasWidth: rect.width,
      canvasHeight: rect.height,
      elementX: element.x,
      elementY: element.y,
      elementWidth: element.width,
      elementHeight: element.height,
    })
  }

  function handleCanvasPointerMove(event: PointerEvent<HTMLDivElement>) {
    if (!pointerAction || pointerAction.pointerId !== event.pointerId) return
    const deltaX =
      ((event.clientX - pointerAction.startX) / pointerAction.canvasWidth) * 100
    const deltaY =
      ((event.clientY - pointerAction.startY) / pointerAction.canvasHeight) *
      100
    setElementsForSide((current) =>
      current.map((element) => {
        if (element.id !== pointerAction.elementId) return element
        if (pointerAction.mode === 'move') {
          return {
            ...element,
            x: clamp(pointerAction.elementX + deltaX, 0, 100 - element.width),
            y: clamp(pointerAction.elementY + deltaY, 0, 100 - element.height),
          }
        }
        return {
          ...element,
          width: clamp(pointerAction.elementWidth + deltaX, 5, 100 - element.x),
          height: clamp(
            pointerAction.elementHeight + deltaY,
            5,
            100 - element.y,
          ),
        }
      }),
    )
  }

  function finishPointerAction(event: PointerEvent<HTMLDivElement>) {
    if (pointerAction?.pointerId === event.pointerId) setPointerAction(null)
  }

  function updateSelectedElement(update: Partial<DesignElement>) {
    if (!selectedElementId) return
    setElementsForSide((current) =>
      current.map((element) =>
        element.id === selectedElementId ? { ...element, ...update } : element,
      ),
    )
  }

  function removeSelectedElement() {
    if (!selectedElementId) return
    setElementsForSide((current) =>
      current.filter((element) => element.id !== selectedElementId),
    )
    setSelectedElementId('')
  }

  function openSavedDesign(value: string) {
    setError('')
    setMessage('')
    setDesignId(value)
    if (!value) {
      setDesignName(`${template.name} Design`)
      setFrontElements([])
      setBackElements([])
      setSelectedElementId('')
      setActiveSide(template.front_background_path ? 'front' : 'back')
      return
    }
    const design = designs.find((item) => item.id === value)
    if (!design) return
    setDesignName(design.name)
    setFrontElements(elementsFromConfig(design.front_config, columns))
    setBackElements(elementsFromConfig(design.back_config, columns))
    setSelectedElementId('')
    setActiveSide(template.front_background_path ? 'front' : 'back')
  }

  async function saveDesign() {
    if (!datasetId || !ownerUserId || saving) {
      setError('Select a student dataset before saving this design.')
      return
    }
    if (!designName.trim()) {
      setError('Enter a name for this design.')
      return
    }
    setSaving(true)
    setError('')
    setMessage('')
    const frontDimensions = getSideDimensions(template, 'front')
    const backDimensions = getSideDimensions(template, 'back')
    const payload = {
      owner_user_id: ownerUserId,
      template_id: template.id,
      name: designName.trim(),
      field_mappings: {
        dataset_id: datasetId,
        fields: [
          ...frontElements.map(({ id, kind, column, qrColumns }) => ({
            id,
            kind,
            column,
            qr_columns: qrColumns,
            side: 'front' as const,
          })),
          ...backElements.map(({ id, kind, column, qrColumns }) => ({
            id,
            kind,
            column,
            qr_columns: qrColumns,
            side: 'back' as const,
          })),
        ],
      },
      front_config: configFor(
        frontElements,
        frontDimensions.width,
        frontDimensions.height,
      ),
      back_config: configFor(
        backElements,
        backDimensions.width,
        backDimensions.height,
      ),
    }
    try {
      const response = designId
        ? await supabase
            .from('card_designs')
            .update(payload)
            .eq('id', designId)
            .eq('owner_user_id', ownerUserId)
            .eq('template_id', template.id)
            .select('id, name, field_mappings, front_config, back_config')
            .single()
        : await supabase
            .from('card_designs')
            .insert(payload)
            .select('id, name, field_mappings, front_config, back_config')
            .single()
      if (response.error) throw new Error(response.error.message)
      setDesignId(response.data.id)
      setMessage(`“${response.data.name}” was saved.`)
      await loadDesigns()
    } catch (failure) {
      setError(
        failure instanceof Error
          ? failure.message
          : 'The design could not be saved.',
      )
    } finally {
      setSaving(false)
    }
  }

  function renderCanvasElement(element: DesignElement) {
    const isSelected = element.id === selectedElementId
    const scaledFontSize =
      activeDimensions.width > 0
        ? (element.fontSize * canvasWidth) / activeDimensions.width
        : element.fontSize
    const sampleText =
      element.kind === 'text' && element.column
        ? displayValue(sampleData[element.column]) || element.column
        : ''
    return (
      <div
        aria-label={`${element.kind} field${element.column ? ` ${element.column}` : ''}`}
        className={`absolute select-none touch-none ${
          isSelected ? 'z-20 ring-2 ring-indigo-500' : 'z-10'
        }`}
        key={element.id}
        onPointerDown={(event) =>
          beginPointerAction(event, element, 'move')
        }
        style={{
          left: `${element.x}%`,
          top: `${element.y}%`,
          width: `${element.width}%`,
          height: `${element.height}%`,
          transform: `rotate(${element.rotation}deg)`,
          transformOrigin: 'center',
          cursor: pointerAction?.elementId === element.id ? 'grabbing' : 'grab',
        }}
      >
        {element.kind === 'text' ? (
          <div
            className="flex h-full w-full items-center overflow-hidden px-1"
            style={{
              color: element.color,
              fontFamily: element.fontFamily,
              fontSize: `${scaledFontSize}px`,
              fontWeight: element.bold ? 700 : 400,
              fontStyle: element.italic ? 'italic' : 'normal',
              textAlign: element.align,
              justifyContent:
                element.align === 'left'
                  ? 'flex-start'
                  : element.align === 'right'
                    ? 'flex-end'
                    : 'center',
              lineHeight: 1.15,
              overflowWrap: 'anywhere',
            }}
          >
            {sampleText}
          </div>
        ) : element.kind === 'image' ? (
          <div className="relative flex h-full w-full items-center justify-center overflow-hidden rounded border border-dashed border-slate-600/70 bg-white/70 p-1 text-center text-slate-600">
            {element.column && imageSource(sampleData[element.column]) ? (
              <>
                <img
                  alt={`Sample ${element.column}`}
                  className="h-full w-full object-contain"
                  referrerPolicy="no-referrer"
                  src={imageSource(sampleData[element.column])}
                />
                <span className="absolute bottom-0 left-0 max-w-full truncate bg-white/85 px-1 text-[9px]">
                  {element.column}
                </span>
              </>
            ) : (
              <div className="flex flex-col items-center">
                <svg
                  aria-hidden="true"
                  className="size-5 shrink-0"
                  fill="none"
                  viewBox="0 0 24 24"
                >
                  <rect
                    height="16"
                    rx="2"
                    stroke="currentColor"
                    strokeWidth="1.5"
                    width="18"
                    x="3"
                    y="4"
                  />
                  <circle cx="8.5" cy="9" r="1.5" fill="currentColor" />
                  <path
                    d="m5 17 4.5-4 3 2.5 2.5-2 4 3.5"
                    stroke="currentColor"
                    strokeWidth="1.5"
                  />
                </svg>
                <span className="max-w-full truncate text-[9px]">
                  {element.column}
                </span>
              </div>
            )}
          </div>
        ) : (
          <div className="h-full w-full overflow-hidden rounded border border-slate-700 bg-white p-1">
            {qrPreviewByElementId[element.id] ? (
              <img
                alt="Locally generated QR preview"
                className="h-full w-full object-contain"
                src={qrPreviewByElementId[element.id]}
              />
            ) : (
              <div className="flex h-full items-center justify-center px-2 text-center text-[9px] text-slate-500">
                Select QR fields
              </div>
            )}
          </div>
        )}
        {isSelected && (
          <button
            aria-label="Resize selected field"
            className="absolute -bottom-2 -right-2 size-4 cursor-nwse-resize rounded-sm border-2 border-white bg-indigo-600 shadow"
            onPointerDown={(event) =>
              beginPointerAction(event, element, 'resize')
            }
            type="button"
          />
        )}
      </div>
    )
  }

  return (
    <section className="mt-8 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm sm:p-7">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
        <div>
          <p className="text-sm font-semibold text-indigo-600">
            Designer workspace
          </p>
          <h3 className="mt-1 text-xl font-semibold text-slate-950">
            {template.name}
          </h3>
          <p className="mt-1 text-sm text-slate-500">
            Drag dataset fields onto either side. Select a field to adjust its
            position, size, and text style.
          </p>
          <p className="mt-1 text-xs text-slate-400">
            Canvas previews use the first student in the selected dataset;
            saved fields remain mapped to their original columns.
          </p>
        </div>
        <button
          className="self-start rounded-lg border border-slate-200 px-3.5 py-2 text-sm font-medium text-slate-600 hover:bg-slate-50"
          onClick={onClose}
          type="button"
        >
          Close designer
        </button>
      </div>

      <div className="mt-5 grid gap-3 md:grid-cols-[minmax(12rem,0.7fr)_minmax(0,1.3fr)]">
        <label className="block">
          <span className="mb-1.5 block text-xs font-medium text-slate-600">
            Student dataset
          </span>
          <select
            className="h-10 w-full rounded-lg border border-slate-200 bg-white px-3 text-sm outline-none focus:border-indigo-500"
            disabled={datasetLoading || datasets.length === 0}
            onChange={(event) => setDataset(event.target.value)}
            value={datasetId}
          >
            {datasets.length === 0 ? (
              <option value="">No datasets available</option>
            ) : (
              datasets.map((dataset) => (
                <option key={dataset.id} value={dataset.id}>
                  {dataset.name}
                </option>
              ))
            )}
          </select>
        </label>
        <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_minmax(12rem,0.8fr)]">
          <label className="block">
            <span className="mb-1.5 block text-xs font-medium text-slate-600">
              Design name
            </span>
            <input
              className="h-10 w-full rounded-lg border border-slate-200 px-3 text-sm outline-none focus:border-indigo-500"
              maxLength={120}
              onChange={(event) => setDesignName(event.target.value)}
              value={designName}
            />
          </label>
          <label className="block">
            <span className="mb-1.5 block text-xs font-medium text-slate-600">
              Reopen saved design
            </span>
            <select
              className="h-10 w-full rounded-lg border border-slate-200 bg-white px-3 text-sm outline-none focus:border-indigo-500"
              disabled={!datasetId || designsLoading}
              onChange={(event) => openSavedDesign(event.target.value)}
              value={designId}
            >
              <option value="">New design</option>
              {designs.map((design) => (
                <option key={design.id} value={design.id}>
                  {design.name}
                </option>
              ))}
            </select>
          </label>
        </div>
      </div>

      <div className="mt-5 flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 pb-4">
        <div className="flex gap-2">
          {(['front', 'back'] as const).map((side) => (
            <button
              aria-pressed={activeSide === side}
              className={`rounded-lg px-4 py-2 text-sm font-medium capitalize ${
                activeSide === side
                  ? 'bg-indigo-600 text-white'
                  : 'border border-slate-200 text-slate-600 hover:bg-slate-50'
              }`}
              key={side}
              onClick={() => {
                setActiveSide(side)
                setSelectedElementId('')
                setPointerAction(null)
              }}
              type="button"
            >
              {side}
            </button>
          ))}
        </div>
        <button
          className="rounded-lg bg-indigo-600 px-4 py-2 text-sm font-semibold text-white hover:bg-indigo-700 disabled:cursor-not-allowed disabled:opacity-50"
          disabled={saving || !datasetId || !designName.trim()}
          onClick={() => void saveDesign()}
          type="button"
        >
          {saving ? 'Saving…' : designId ? 'Save changes' : 'Save design'}
        </button>
      </div>

      {error && (
        <div
          className="mt-4 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-700"
          role="alert"
        >
          {error}
        </div>
      )}
      {message && (
        <div
          className="mt-4 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800"
          role="status"
        >
          {message}
        </div>
      )}

      <div className="mt-5 grid gap-5 lg:grid-cols-[minmax(15rem,0.72fr)_minmax(0,1.6fr)_minmax(15rem,0.72fr)]">
        <aside className="rounded-xl border border-slate-200 bg-slate-50/70 p-4">
          <h4 className="text-sm font-semibold text-slate-800">
            Available fields
          </h4>
          {datasetLoading ? (
            <p className="mt-3 text-sm text-slate-500">Loading datasets…</p>
          ) : !datasetId ? (
            <p className="mt-3 text-sm leading-5 text-slate-500">
              Import a student dataset before adding fields.
            </p>
          ) : columns.length === 0 ? (
            <p className="mt-3 text-sm leading-5 text-slate-500">
              This dataset has no column metadata.
            </p>
          ) : (
            <div className="mt-3 space-y-2">
              {columns.map((column) => (
                <div
                  className="flex items-center gap-2"
                  key={`text-${column}`}
                >
                  <button
                    className="min-w-0 flex-1 truncate rounded-lg border border-slate-200 bg-white px-3 py-2 text-left text-xs font-medium text-slate-700 hover:border-indigo-300 hover:bg-indigo-50"
                    draggable
                    onClick={() => addElement('text', column)}
                    onDragStart={(event) =>
                      handleFieldDragStart(event, 'text', column)
                    }
                    title={`${column} — drag or click to add`}
                    type="button"
                  >
                    {column}
                  </button>
                  {imageColumns.includes(column) && (
                    <button
                      aria-label={`Add ${column} as an image field`}
                      className="rounded-lg border border-slate-200 bg-white px-2.5 py-2 text-[10px] font-semibold text-slate-600 hover:border-indigo-300 hover:text-indigo-700"
                      draggable
                      onClick={() => addElement('image', column)}
                      onDragStart={(event) =>
                        handleFieldDragStart(event, 'image', column)
                      }
                      title={`Add ${column} as an image`}
                      type="button"
                    >
                      Image
                    </button>
                  )}
                </div>
              ))}
            </div>
          )}
          <div className="mt-4 border-t border-slate-200 pt-4">
            <button
              draggable
              className="w-full rounded-lg border border-indigo-200 bg-indigo-50 px-3 py-2.5 text-left text-xs font-semibold text-indigo-700 hover:bg-indigo-100"
              onClick={() => addElement('qr', null)}
              onDragStart={(event) =>
                handleFieldDragStart(event, 'qr', null)
              }
              type="button"
            >
              QR code element
            </button>
            <p className="mt-2 text-[11px] leading-4 text-slate-500">
              Drag this separate element onto the canvas. Choose the exact
              columns to encode; nothing is selected by default.
            </p>
          </div>
        </aside>

        <div className="min-w-0 rounded-xl border border-slate-200 bg-slate-100/70 p-3 sm:p-5">
          <div className="mb-3 flex items-center justify-between gap-3">
            <p className="text-xs font-semibold uppercase tracking-wide text-slate-600">
              {activeSide} card canvas
            </p>
            <p className="text-[11px] text-slate-400">
              {Math.round(activeDimensions.width)} ×{' '}
              {Math.round(activeDimensions.height)} px
            </p>
          </div>
          <div className="flex justify-center">
            <div
              className="relative w-full max-w-[560px] touch-none overflow-hidden rounded-lg border border-slate-300 bg-white shadow-sm"
              onDragOver={(event) => event.preventDefault()}
              onDrop={handleCanvasDrop}
              onPointerCancel={finishPointerAction}
              onPointerMove={handleCanvasPointerMove}
              onPointerUp={finishPointerAction}
              ref={canvasRef}
              style={{
                aspectRatio: `${activeDimensions.width} / ${activeDimensions.height}`,
              }}
            >
              {backgroundUrl ? (
                <img
                  alt={`${activeSide} template background`}
                  className="pointer-events-none absolute inset-0 h-full w-full object-fill"
                  draggable={false}
                  src={backgroundUrl}
                />
              ) : (
                <div className="absolute inset-0 flex items-center justify-center bg-white text-center">
                  <p className="px-5 text-xs text-slate-400">
                    No {activeSide} background is uploaded. You can still
                    arrange fields on this side.
                  </p>
                </div>
              )}
              {activeElements.map(renderCanvasElement)}
            </div>
          </div>
          <p className="mt-3 text-center text-[11px] text-slate-500">
            Drag fields from the left panel onto this side. Drag placed fields
            to move them; use the corner handle to resize.
          </p>
        </div>

        <aside className="rounded-xl border border-slate-200 bg-white p-4">
          <h4 className="text-sm font-semibold text-slate-800">
            Field settings
          </h4>
          {!selectedElement ? (
            <p className="mt-3 text-sm leading-5 text-slate-500">
              Select a field on the canvas to adjust its layout and style.
            </p>
          ) : (
            <div className="mt-3 space-y-4">
              <div>
                <p className="text-xs font-medium text-slate-500">Selected</p>
                <p className="mt-1 truncate text-sm font-semibold text-slate-800">
                  {selectedElement.kind === 'qr'
                    ? 'QR code'
                    : selectedElement.column}
                </p>
                <p className="text-[11px] capitalize text-slate-400">
                  {selectedElement.kind} · {activeSide}
                </p>
              </div>

              <div className="grid grid-cols-2 gap-2">
                {([
                  ['X position (%)', 'x'],
                  ['Y position (%)', 'y'],
                  ['Width (%)', 'width'],
                  ['Height (%)', 'height'],
                ] as const).map(([label, property]) => {
                  const maxValue =
                    property === 'x'
                      ? 100 - selectedElement.width
                      : property === 'y'
                        ? 100 - selectedElement.height
                        : property === 'width'
                          ? 100 - selectedElement.x
                          : 100 - selectedElement.y
                  const minValue =
                    property === 'width' || property === 'height' ? 5 : 0
                  return (
                    <label className="block" key={property}>
                      <span className="mb-1 block text-[11px] text-slate-500">
                        {label}
                      </span>
                      <input
                        className="h-9 w-full rounded-lg border border-slate-200 px-2 text-xs outline-none focus:border-indigo-500"
                        max={maxValue}
                        min={minValue}
                        onChange={(event) =>
                          updateSelectedElement({
                            [property]: clamp(
                              Number(event.target.value),
                              minValue,
                              maxValue,
                            ),
                          })
                        }
                        type="number"
                        value={
                          Math.round(selectedElement[property] * 10) / 10
                        }
                      />
                    </label>
                  )
                })}
              </div>
              <label className="block">
                <span className="mb-1 block text-[11px] text-slate-500">
                  Rotation (degrees)
                </span>
                <input
                  className="h-9 w-full rounded-lg border border-slate-200 px-2 text-xs outline-none focus:border-indigo-500"
                  max={180}
                  min={-180}
                  onChange={(event) =>
                    updateSelectedElement({
                      rotation: clamp(Number(event.target.value), -180, 180),
                    })
                  }
                  type="number"
                  value={selectedElement.rotation}
                />
              </label>

              {selectedElement.kind === 'text' && (
                <>
                  <label className="block">
                    <span className="mb-1 block text-[11px] text-slate-500">
                      Font size (source pixels)
                    </span>
                    <input
                      className="h-9 w-full rounded-lg border border-slate-200 px-2 text-xs outline-none focus:border-indigo-500"
                      max={240}
                      min={8}
                      onChange={(event) =>
                        updateSelectedElement({
                          fontSize: clamp(Number(event.target.value), 8, 240),
                        })
                      }
                      type="number"
                      value={selectedElement.fontSize}
                    />
                  </label>
                  <label className="block">
                    <span className="mb-1 block text-[11px] text-slate-500">
                      Font family
                    </span>
                    <select
                      className="h-9 w-full rounded-lg border border-slate-200 bg-white px-2 text-xs outline-none focus:border-indigo-500"
                      onChange={(event) =>
                        updateSelectedElement({
                          fontFamily: event.target.value,
                        })
                      }
                      value={selectedElement.fontFamily}
                    >
                      {FONT_FAMILIES.map((fontFamily) => (
                        <option key={fontFamily} value={fontFamily}>
                          {fontFamily}
                        </option>
                      ))}
                    </select>
                  </label>
                  <div className="grid grid-cols-2 gap-2">
                    <label className="block">
                      <span className="mb-1 block text-[11px] text-slate-500">
                        Text color
                      </span>
                      <input
                        className="h-9 w-full rounded-lg border border-slate-200 bg-white p-1"
                        onChange={(event) =>
                          updateSelectedElement({ color: event.target.value })
                        }
                        type="color"
                        value={selectedElement.color}
                      />
                    </label>
                    <label className="block">
                      <span className="mb-1 block text-[11px] text-slate-500">
                        Alignment
                      </span>
                      <select
                        className="h-9 w-full rounded-lg border border-slate-200 bg-white px-2 text-xs"
                        onChange={(event) =>
                          updateSelectedElement({
                            align: event.target.value as TextAlignment,
                          })
                        }
                        value={selectedElement.align}
                      >
                        <option value="left">Left</option>
                        <option value="center">Center</option>
                        <option value="right">Right</option>
                      </select>
                    </label>
                  </div>
                  <div className="flex gap-2">
                    <button
                      aria-pressed={selectedElement.bold}
                      className={`flex-1 rounded-lg border px-3 py-2 text-xs font-bold ${
                        selectedElement.bold
                          ? 'border-indigo-300 bg-indigo-50 text-indigo-700'
                          : 'border-slate-200 text-slate-600'
                      }`}
                      onClick={() =>
                        updateSelectedElement({
                          bold: !selectedElement.bold,
                        })
                      }
                      type="button"
                    >
                      Bold
                    </button>
                    <button
                      aria-pressed={selectedElement.italic}
                      className={`flex-1 rounded-lg border px-3 py-2 text-xs italic ${
                        selectedElement.italic
                          ? 'border-indigo-300 bg-indigo-50 text-indigo-700'
                          : 'border-slate-200 text-slate-600'
                      }`}
                      onClick={() =>
                        updateSelectedElement({
                          italic: !selectedElement.italic,
                        })
                      }
                      type="button"
                    >
                      Italic
                    </button>
                  </div>
                </>
              )}

              {selectedElement.kind === 'qr' && (
                <fieldset>
                  <legend className="text-xs font-medium text-slate-700">
                    QR content columns
                  </legend>
                  <p className="mb-2 mt-1 text-[11px] leading-4 text-slate-500">
                    Only selected values are included. The local preview uses
                    the first student in this dataset.
                  </p>
                  {columns.length === 0 ? (
                    <p className="text-xs text-slate-500">
                      This dataset has no columns to encode.
                    </p>
                  ) : (
                    <div className="max-h-48 space-y-1 overflow-y-auto rounded-lg border border-slate-200 p-2">
                      {columns.map((column, index) => (
                        <label
                          className="flex items-start gap-2 rounded px-1.5 py-1 text-xs text-slate-700 hover:bg-slate-50"
                          key={`${index}-${column}`}
                        >
                          <input
                            checked={selectedElement.qrColumns.includes(column)}
                            className="mt-0.5 accent-indigo-600"
                            onChange={(event) => {
                              const nextColumns = event.target.checked
                                ? [...selectedElement.qrColumns, column]
                                : selectedElement.qrColumns.filter(
                                    (item) => item !== column,
                                  )
                              updateSelectedElement({ qrColumns: nextColumns })
                            }}
                            type="checkbox"
                          />
                          <span className="break-all">{column}</span>
                        </label>
                      ))}
                    </div>
                  )}
                  {selectedElement.qrColumns.length === 0 && (
                    <p className="mt-2 text-xs text-amber-700">
                      Select one or more dataset columns to generate a QR preview.
                    </p>
                  )}
                </fieldset>
              )}

              <button
                className="w-full rounded-lg border border-rose-200 px-3 py-2.5 text-xs font-semibold text-rose-600 hover:bg-rose-50"
                onClick={removeSelectedElement}
                type="button"
              >
                Delete field
              </button>
            </div>
          )}
        </aside>
      </div>
    </section>
  )
}

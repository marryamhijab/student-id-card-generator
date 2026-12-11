import {
  useCallback,
  useEffect,
  useState,
  type ChangeEvent,
} from 'react'
import { useAuth } from '../auth/AuthContext'
import { CardDesignerWorkspace } from './CardDesignerWorkspace'
import { supabase } from '../lib/supabase'

const TEMPLATE_BUCKET = 'card-templates'
const MAX_IMAGE_SIZE = 10 * 1024 * 1024
const SIGNED_URL_SECONDS = 60 * 60

interface ImageDimensions {
  width: number
  height: number
}

export interface CardTemplate {
  id: string
  owner_user_id: string
  name: string
  front_background_path: string | null
  back_background_path: string | null
  card_width: number
  card_height: number
  dimension_unit: string
  settings: Record<string, unknown>
  created_at: string
  updated_at: string
  front_preview_url: string
  back_preview_url: string
}

type TemplateSide = 'front' | 'back'

function errorMessage(failure: unknown) {
  return failure instanceof Error
    ? failure.message
    : 'Something went wrong. Please try again.'
}

function imageContentType(file: File) {
  const extension = file.name.split('.').pop()?.toLowerCase()
  if (extension === 'png') return 'image/png'
  if (extension === 'jpg' || extension === 'jpeg') return 'image/jpeg'
  return null
}

function imageFileIssue(file: File) {
  const expectedType = imageContentType(file)
  if (!expectedType) return 'Choose a PNG, JPG, or JPEG image.'
  const actualType = file.type.toLowerCase()
  const typeMatches =
    !actualType ||
    actualType === expectedType ||
    (expectedType === 'image/jpeg' && actualType === 'image/jpg')
  if (!typeMatches) {
    return 'The selected file type does not match its filename.'
  }
  if (file.size === 0) return 'The selected image is empty.'
  if (file.size > MAX_IMAGE_SIZE) return 'Images must be 10 MB or smaller.'
  return ''
}

function readImageDimensions(file: File): Promise<ImageDimensions> {
  return new Promise((resolve, reject) => {
    const objectUrl = URL.createObjectURL(file)
    const image = new Image()
    image.onload = () => {
      URL.revokeObjectURL(objectUrl)
      if (!image.naturalWidth || !image.naturalHeight) {
        reject(new Error(`Could not read the dimensions of ${file.name}.`))
        return
      }
      resolve({ width: image.naturalWidth, height: image.naturalHeight })
    }
    image.onerror = () => {
      URL.revokeObjectURL(objectUrl)
      reject(new Error(`${file.name} is not a readable image.`))
    }
    image.src = objectUrl
  })
}

function dimensionsFromSettings(
  settings: Record<string, unknown>,
): Partial<Record<TemplateSide, ImageDimensions>> {
  const imageDimensions = settings.image_dimensions
  if (
    typeof imageDimensions !== 'object' ||
    imageDimensions === null ||
    Array.isArray(imageDimensions)
  ) {
    return {}
  }

  const dimensions = imageDimensions as Record<string, unknown>
  const result: Partial<Record<TemplateSide, ImageDimensions>> = {}
  for (const side of ['front', 'back'] as const) {
    const value = dimensions[side]
    if (
      typeof value === 'object' &&
      value !== null &&
      'width' in value &&
      'height' in value &&
      typeof value.width === 'number' &&
      typeof value.height === 'number'
    ) {
      result[side] = { width: value.width, height: value.height }
    }
  }
  return result
}

function settingsWithDimensions(
  settings: Record<string, unknown>,
  dimensions: Partial<Record<TemplateSide, ImageDimensions>>,
) {
  return { ...settings, image_dimensions: dimensions }
}

async function uploadTemplateImage(
  ownerUserId: string,
  templateId: string,
  side: TemplateSide,
  file: File,
  uploadedPaths: string[],
) {
  const contentType = imageContentType(file)
  if (!contentType) throw new Error('Choose a PNG, JPG, or JPEG image.')
  const extension = file.name.split('.').pop()?.toLowerCase() ?? 'img'
  const storagePath = `${ownerUserId}/${templateId}/${side}-${crypto.randomUUID()}.${extension}`
  const { error } = await supabase.storage
    .from(TEMPLATE_BUCKET)
    .upload(storagePath, file, {
      cacheControl: '3600',
      contentType,
      upsert: false,
    })
  if (error) throw new Error(error.message)
  uploadedPaths.push(storagePath)
  return storagePath
}

async function removeTemplateFiles(paths: string[]) {
  if (paths.length === 0) return
  const { error } = await supabase.storage
    .from(TEMPLATE_BUCKET)
    .remove(paths)
  if (error) throw new Error(error.message)
}

function LocalImagePreview({
  file,
  label,
}: {
  file: File
  label: string
}) {
  const [url, setUrl] = useState('')

  useEffect(() => {
    const nextUrl = URL.createObjectURL(file)
    setUrl(nextUrl)
    return () => URL.revokeObjectURL(nextUrl)
  }, [file])

  return url ? (
    <img
      alt={label}
      className="max-h-56 max-w-full object-contain"
      src={url}
    />
  ) : null
}

export function CardTemplateWorkspace() {
  const { session } = useAuth()
  const ownerUserId = session?.user.id
  const [templates, setTemplates] = useState<CardTemplate[]>([])
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [deletingId, setDeletingId] = useState('')
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')
  const [templateName, setTemplateName] = useState('')
  const [frontFile, setFrontFile] = useState<File | null>(null)
  const [backFile, setBackFile] = useState<File | null>(null)
  const [editingId, setEditingId] = useState('')
  const [editName, setEditName] = useState('')
  const [editFrontFile, setEditFrontFile] = useState<File | null>(null)
  const [editBackFile, setEditBackFile] = useState<File | null>(null)
  const [selectedTemplateId, setSelectedTemplateId] = useState('')

  const loadTemplates = useCallback(async () => {
    if (!ownerUserId) {
      setTemplates([])
      setLoading(false)
      return
    }

    setLoading(true)
    setError('')
    try {
      const { data, error: queryError } = await supabase
        .from('card_templates')
        .select(
          'id, owner_user_id, name, front_background_path, back_background_path, card_width, card_height, dimension_unit, settings, created_at, updated_at',
        )
        .eq('owner_user_id', ownerUserId)
        .order('updated_at', { ascending: false })

      if (queryError) throw new Error(queryError.message)

      const previewWarnings: string[] = []
      const nextTemplates = await Promise.all(
        (data ?? []).map(async (template) => {
          const signPath = async (path: string | null, side: TemplateSide) => {
            if (!path) return ''
            const { data: signedData, error: signedError } =
              await supabase.storage
                .from(TEMPLATE_BUCKET)
                .createSignedUrl(path, SIGNED_URL_SECONDS)
            if (signedError) {
              previewWarnings.push(
                `${template.name} (${side}): ${signedError.message}`,
              )
              return ''
            }
            return signedData.signedUrl
          }

          const [frontPreviewUrl, backPreviewUrl] = await Promise.all([
            signPath(template.front_background_path, 'front'),
            signPath(template.back_background_path, 'back'),
          ])
          return {
            ...template,
            settings:
              typeof template.settings === 'object' &&
              template.settings !== null &&
              !Array.isArray(template.settings)
                ? (template.settings as Record<string, unknown>)
                : {},
            front_preview_url: frontPreviewUrl,
            back_preview_url: backPreviewUrl,
          } as CardTemplate
        }),
      )

      setTemplates(nextTemplates)
      if (previewWarnings.length) {
        setError(`Some private image previews could not be loaded: ${previewWarnings.join('; ')}`)
      }
      setSelectedTemplateId((current) =>
        nextTemplates.some((template) => template.id === current)
          ? current
          : '',
      )
    } catch (failure) {
      setError(errorMessage(failure))
    } finally {
      setLoading(false)
    }
  }, [ownerUserId])

  useEffect(() => {
    void loadTemplates()
  }, [loadTemplates])

  function chooseImage(
    event: ChangeEvent<HTMLInputElement>,
    side: TemplateSide,
    editing = false,
  ) {
    const file = event.currentTarget.files?.[0] ?? null
    event.currentTarget.value = ''
    setError('')
    setMessage('')
    if (!file) return
    const issue = imageFileIssue(file)
    if (issue) {
      setError(`${file.name}: ${issue}`)
      return
    }
    if (editing) {
      if (side === 'front') setEditFrontFile(file)
      else setEditBackFile(file)
    } else if (side === 'front') {
      setFrontFile(file)
    } else {
      setBackFile(file)
    }
  }

  function clearNewTemplate() {
    setTemplateName('')
    setFrontFile(null)
    setBackFile(null)
    setError('')
    setMessage('')
  }

  async function createTemplate() {
    if (!ownerUserId || saving) return
    setError('')
    setMessage('')
    if (!templateName.trim()) {
      setError('Enter a name for this template.')
      return
    }
    if (!frontFile && !backFile) {
      setError('Choose a front image, a back image, or both.')
      return
    }
    for (const file of [frontFile, backFile]) {
      if (!file) continue
      const issue = imageFileIssue(file)
      if (issue) {
        setError(`${file.name}: ${issue}`)
        return
      }
    }

    setSaving(true)
    let templateId = ''
    const uploadedPaths: string[] = []
    try {
      const [frontDimensions, backDimensions] = await Promise.all([
        frontFile ? readImageDimensions(frontFile) : null,
        backFile ? readImageDimensions(backFile) : null,
      ])
      const primaryDimensions = frontDimensions ?? backDimensions
      if (!primaryDimensions) throw new Error('Choose at least one template image.')

      const initialDimensions = {
        ...(frontDimensions ? { front: frontDimensions } : {}),
        ...(backDimensions ? { back: backDimensions } : {}),
      }
      const { data: template, error: insertError } = await supabase
        .from('card_templates')
        .insert({
          owner_user_id: ownerUserId,
          name: templateName.trim(),
          card_width: primaryDimensions.width,
          card_height: primaryDimensions.height,
          dimension_unit: 'px',
          settings: { image_dimensions: initialDimensions },
        })
        .select('id')
        .single()
      if (insertError) throw new Error(insertError.message)
      templateId = template.id

      const frontPath = frontFile
        ? await uploadTemplateImage(
            ownerUserId,
            templateId,
            'front',
            frontFile,
            uploadedPaths,
          )
        : null
      const backPath = backFile
        ? await uploadTemplateImage(
            ownerUserId,
            templateId,
            'back',
            backFile,
            uploadedPaths,
          )
        : null

      const { error: updateError } = await supabase
        .from('card_templates')
        .update({
          front_background_path: frontPath,
          back_background_path: backPath,
        })
        .eq('id', templateId)
        .eq('owner_user_id', ownerUserId)
      if (updateError) throw new Error(updateError.message)

      clearNewTemplate()
      setMessage(`“${templateName.trim()}” was saved.`)
      await loadTemplates()
    } catch (failure) {
      const cleanupWarnings: string[] = []
      try {
        await removeTemplateFiles(uploadedPaths)
      } catch (cleanupFailure) {
        cleanupWarnings.push(
          `Uploaded files could not be cleaned up: ${errorMessage(cleanupFailure)}`,
        )
      }
      if (templateId) {
        const { error: cleanupError } = await supabase
          .from('card_templates')
          .delete()
          .eq('id', templateId)
          .eq('owner_user_id', ownerUserId)
        if (cleanupError) {
          cleanupWarnings.push(
            `The incomplete template row could not be removed: ${cleanupError.message}`,
          )
        }
      }
      setError(
        [errorMessage(failure), ...cleanupWarnings].join(' '),
      )
    } finally {
      setSaving(false)
    }
  }

  function beginEdit(template: CardTemplate) {
    setEditingId(template.id)
    setEditName(template.name)
    setEditFrontFile(null)
    setEditBackFile(null)
    setError('')
    setMessage('')
  }

  function cancelEdit() {
    setEditingId('')
    setEditName('')
    setEditFrontFile(null)
    setEditBackFile(null)
    setError('')
  }

  async function saveEdit(template: CardTemplate) {
    if (!ownerUserId || saving) return
    setError('')
    setMessage('')
    if (!editName.trim()) {
      setError('Enter a name for this template.')
      return
    }

    const replacements = [
      ['front', editFrontFile] as const,
      ['back', editBackFile] as const,
    ]
    for (const [, file] of replacements) {
      if (!file) continue
      const issue = imageFileIssue(file)
      if (issue) {
        setError(`${file.name}: ${issue}`)
        return
      }
    }

    setSaving(true)
    const uploadedPaths: string[] = []
    let saved = false
    try {
      const [frontDimensions, backDimensions] = await Promise.all([
        editFrontFile ? readImageDimensions(editFrontFile) : null,
        editBackFile ? readImageDimensions(editBackFile) : null,
      ])
      const imageDimensions = dimensionsFromSettings(template.settings)
      if (frontDimensions) imageDimensions.front = frontDimensions
      if (backDimensions) imageDimensions.back = backDimensions
      const primaryDimensions =
        imageDimensions.front ??
        imageDimensions.back ?? {
          width: template.card_width,
          height: template.card_height,
        }

      const frontPath = editFrontFile
        ? await uploadTemplateImage(
            ownerUserId,
            template.id,
            'front',
            editFrontFile,
            uploadedPaths,
          )
        : template.front_background_path
      const backPath = editBackFile
        ? await uploadTemplateImage(
            ownerUserId,
            template.id,
            'back',
            editBackFile,
            uploadedPaths,
          )
        : template.back_background_path

      const { error: updateError } = await supabase
        .from('card_templates')
        .update({
          name: editName.trim(),
          front_background_path: frontPath,
          back_background_path: backPath,
          card_width: primaryDimensions.width,
          card_height: primaryDimensions.height,
          dimension_unit: 'px',
          settings: settingsWithDimensions(template.settings, imageDimensions),
        })
        .eq('id', template.id)
        .eq('owner_user_id', ownerUserId)
      if (updateError) throw new Error(updateError.message)
      saved = true

      const oldPaths = [
        editFrontFile ? template.front_background_path : null,
        editBackFile ? template.back_background_path : null,
      ].filter((path): path is string => Boolean(path))
      let cleanupWarning = ''
      try {
        await removeTemplateFiles(oldPaths)
      } catch (cleanupFailure) {
        cleanupWarning = `The previous image could not be removed: ${errorMessage(cleanupFailure)}`
      }

      setEditingId('')
      setEditName('')
      setEditFrontFile(null)
      setEditBackFile(null)
      setMessage(`“${editName.trim()}” was updated.`)
      await loadTemplates()
      if (cleanupWarning) {
        setError(`Template updated. ${cleanupWarning}`)
      }
    } catch (failure) {
      const cleanupWarning: string[] = []
      if (!saved) {
        try {
          await removeTemplateFiles(uploadedPaths)
        } catch (cleanupFailure) {
          cleanupWarning.push(
            `Replacement files could not be cleaned up: ${errorMessage(cleanupFailure)}`,
          )
        }
      }
      setError([errorMessage(failure), ...cleanupWarning].join(' '))
    } finally {
      setSaving(false)
    }
  }

  async function deleteTemplate(template: CardTemplate) {
    if (!ownerUserId || deletingId) return
    const confirmed = window.confirm(
      `Delete “${template.name}” and its private images? Any card designs linked to this template will also be deleted.`,
    )
    if (!confirmed) return

    setDeletingId(template.id)
    setError('')
    setMessage('')
    try {
      const { error: deleteError } = await supabase
        .from('card_templates')
        .delete()
        .eq('id', template.id)
        .eq('owner_user_id', ownerUserId)
        .select('id')
        .single()
      if (deleteError) throw new Error(deleteError.message)

      setTemplates((current) =>
        current.filter((item) => item.id !== template.id),
      )
      if (selectedTemplateId === template.id) setSelectedTemplateId('')
      const paths = [
        template.front_background_path,
        template.back_background_path,
      ].filter((path): path is string => Boolean(path))
      try {
        await removeTemplateFiles(paths)
        setMessage(`“${template.name}” and its images were deleted.`)
      } catch (cleanupFailure) {
        setError(
          `The template and linked designs were deleted, but its private image files could not be removed: ${errorMessage(cleanupFailure)}`,
        )
      }
    } catch (failure) {
      setError(errorMessage(failure))
    } finally {
      setDeletingId('')
    }
  }

  function openDesigner(template: CardTemplate) {
    setSelectedTemplateId(template.id)
  }

  const selectedTemplate = templates.find(
    (template) => template.id === selectedTemplateId,
  )

  return (
    <section className="mx-auto max-w-7xl px-5 pb-12 sm:px-8">
      <div className="mb-6">
        <p className="text-sm font-semibold text-indigo-600">Card templates</p>
        <h2 className="mt-2 text-2xl font-semibold tracking-tight text-slate-950">
          Template library
        </h2>
        <p className="mt-2 max-w-2xl text-sm leading-6 text-slate-600">
          Upload private front and back backgrounds. Images retain their source
          dimensions and aspect ratio in the designer preview.
        </p>
      </div>

      <div className="grid gap-6 lg:grid-cols-[minmax(0,0.9fr)_minmax(0,1.1fr)]">
        <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm sm:p-6">
          <h3 className="text-base font-semibold text-slate-950">
            Upload a template
          </h3>
          <p className="mt-1 text-sm text-slate-500">
            Add one or both sides. PNG, JPG, or JPEG up to 10 MB each.
          </p>

          <label className="mt-5 block">
            <span className="mb-2 block text-sm font-medium text-slate-700">
              Template name
            </span>
            <input
              className="h-11 w-full rounded-xl border border-slate-200 px-3.5 text-sm outline-none focus:border-indigo-500 focus:ring-4 focus:ring-indigo-500/10"
              maxLength={120}
              onChange={(event) => setTemplateName(event.target.value)}
              placeholder="e.g. Standard ID card"
              value={templateName}
            />
          </label>

          <div className="mt-4 grid gap-4 sm:grid-cols-2">
            {([
              ['front', frontFile, setFrontFile],
              ['back', backFile, setBackFile],
            ] as const).map(([side, file, setFile]) => (
              <div
                className="rounded-xl border border-slate-200 bg-slate-50/70 p-3.5"
                key={side}
              >
                <label className="block text-sm font-medium capitalize text-slate-700">
                  {side} side image
                  <input
                    accept="image/png,image/jpeg,.png,.jpg,.jpeg"
                    className="mt-2 block w-full text-xs text-slate-600 file:mr-3 file:rounded-lg file:border-0 file:bg-indigo-50 file:px-3 file:py-2 file:text-xs file:font-semibold file:text-indigo-700 hover:file:bg-indigo-100"
                    disabled={saving}
                    onChange={(event) => chooseImage(event, side)}
                    type="file"
                  />
                </label>
                <div className="mt-3 flex min-h-36 items-center justify-center overflow-hidden rounded-lg border border-dashed border-slate-300 bg-white p-2">
                  {file ? (
                    <LocalImagePreview file={file} label={`${side} template preview`} />
                  ) : (
                    <p className="text-xs text-slate-400">Optional</p>
                  )}
                </div>
                {file && (
                  <div className="mt-2 flex items-center justify-between gap-2">
                    <span className="truncate text-xs text-slate-500">{file.name}</span>
                    <button
                      className="shrink-0 text-xs font-medium text-slate-500 hover:text-rose-600"
                      disabled={saving}
                      onClick={() => setFile(null)}
                      type="button"
                    >
                      Remove
                    </button>
                  </div>
                )}
              </div>
            ))}
          </div>
          <p className="mt-3 text-xs leading-5 text-slate-500">
            File size limit: 10 MB per image. Previews are shown before saving.
          </p>

          <div className="mt-5 flex flex-wrap gap-2">
            <button
              className="inline-flex h-11 items-center justify-center rounded-xl bg-indigo-600 px-4 text-sm font-semibold text-white hover:bg-indigo-700 disabled:cursor-not-allowed disabled:opacity-50"
              disabled={saving || !templateName.trim() || (!frontFile && !backFile)}
              onClick={() => void createTemplate()}
              type="button"
            >
              {saving && !editingId ? 'Saving…' : 'Save template'}
            </button>
            <button
              className="h-11 rounded-xl border border-slate-200 px-4 text-sm font-medium text-slate-600 hover:bg-slate-50 disabled:opacity-50"
              disabled={saving}
              onClick={clearNewTemplate}
              type="button"
            >
              Clear
            </button>
          </div>
        </section>

        <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm sm:p-6">
          <div className="flex items-start justify-between gap-4">
            <div>
              <h3 className="text-base font-semibold text-slate-950">
                Your templates
              </h3>
              <p className="mt-1 text-sm text-slate-500">
                Only you can access these private images.
              </p>
            </div>
            <button
              className="shrink-0 rounded-lg border border-slate-200 px-3 py-2 text-xs font-medium text-slate-600 hover:bg-slate-50 disabled:opacity-50"
              disabled={loading}
              onClick={() => void loadTemplates()}
              type="button"
            >
              Refresh
            </button>
          </div>

          {loading ? (
            <div className="flex items-center justify-center gap-3 py-12 text-sm text-slate-500">
              <span className="size-4 animate-spin rounded-full border-2 border-indigo-200 border-t-indigo-600" />
              Loading templates…
            </div>
          ) : templates.length === 0 ? (
            <div className="mt-5 rounded-xl border border-dashed border-slate-200 px-4 py-10 text-center">
              <p className="text-sm font-medium text-slate-700">
                No templates yet
              </p>
              <p className="mt-1 text-sm text-slate-500">
                Upload a front or back image to get started.
              </p>
            </div>
          ) : (
            <div className="mt-5 grid gap-4 sm:grid-cols-2">
              {templates.map((template) => {
                const isEditing = editingId === template.id
                const sourceDimensions = dimensionsFromSettings(template.settings)
                return (
                  <article
                    className={`rounded-xl border p-3.5 ${
                      selectedTemplateId === template.id
                        ? 'border-indigo-300 bg-indigo-50/30'
                        : 'border-slate-200'
                    }`}
                    key={template.id}
                  >
                    {isEditing ? (
                      <label className="block">
                        <span className="mb-1.5 block text-xs font-medium text-slate-600">
                          Template name
                        </span>
                        <input
                          className="h-10 w-full rounded-lg border border-slate-200 px-3 text-sm outline-none focus:border-indigo-500"
                          maxLength={120}
                          onChange={(event) => setEditName(event.target.value)}
                          value={editName}
                        />
                      </label>
                    ) : (
                      <h4 className="truncate text-sm font-semibold text-slate-900">
                        {template.name}
                      </h4>
                    )}

                    <div className="mt-3 grid grid-cols-2 gap-2">
                      {([
                        ['front', template.front_preview_url, template.front_background_path],
                        ['back', template.back_preview_url, template.back_background_path],
                      ] as const).map(([side, previewUrl, storagePath]) => {
                        const localFile =
                          isEditing && side === 'front'
                            ? editFrontFile
                            : isEditing && side === 'back'
                              ? editBackFile
                              : null
                        return (
                          <div key={side}>
                            <p className="mb-1 text-[11px] font-medium uppercase tracking-wide text-slate-400">
                              {side}
                            </p>
                            <div className="flex aspect-[4/3] items-center justify-center overflow-hidden rounded-lg bg-slate-100 p-1.5">
                              {localFile ? (
                                <LocalImagePreview
                                  file={localFile}
                                  label={`${side} replacement preview`}
                                />
                              ) : previewUrl ? (
                                <img
                                  alt={`${side} template`}
                                  className="max-h-full max-w-full object-contain"
                                  src={previewUrl}
                                />
                              ) : storagePath ? (
                                <p className="px-1 text-center text-[11px] text-rose-600">
                                  Preview unavailable
                                </p>
                              ) : (
                                <p className="text-[11px] text-slate-400">
                                  Not added
                                </p>
                              )}
                            </div>
                            {isEditing && (
                              <label className="mt-2 block text-[11px] font-medium text-slate-600">
                                Replace {side}
                                <input
                                  accept="image/png,image/jpeg,.png,.jpg,.jpeg"
                                  className="mt-1 block w-full text-[10px] text-slate-500"
                                  disabled={saving}
                                  onChange={(event) =>
                                    chooseImage(event, side, true)
                                  }
                                  type="file"
                                />
                              </label>
                            )}
                            {sourceDimensions[side] && (
                              <p className="mt-1 text-[10px] text-slate-400">
                                {sourceDimensions[side]?.width} × {sourceDimensions[side]?.height} px
                              </p>
                            )}
                          </div>
                        )
                      })}
                    </div>

                    <p className="mt-2 text-[11px] text-slate-400">
                      Card size: {template.card_width} × {template.card_height}{' '}
                      {template.dimension_unit}
                    </p>

                    {isEditing ? (
                      <div className="mt-3 flex flex-wrap gap-2">
                        <button
                          className="rounded-lg bg-indigo-600 px-3 py-2 text-xs font-semibold text-white hover:bg-indigo-700 disabled:opacity-50"
                          disabled={saving || !editName.trim()}
                          onClick={() => void saveEdit(template)}
                          type="button"
                        >
                          {saving ? 'Saving…' : 'Save changes'}
                        </button>
                        <button
                          className="rounded-lg border border-slate-200 px-3 py-2 text-xs font-medium text-slate-600 hover:bg-slate-50 disabled:opacity-50"
                          disabled={saving}
                          onClick={cancelEdit}
                          type="button"
                        >
                          Cancel
                        </button>
                      </div>
                    ) : (
                      <div className="mt-3 flex flex-wrap gap-2">
                        <button
                          className="rounded-lg bg-indigo-600 px-3 py-2 text-xs font-semibold text-white hover:bg-indigo-700"
                          onClick={() => openDesigner(template)}
                          type="button"
                        >
                          Design with template
                        </button>
                        <button
                          className="rounded-lg border border-slate-200 px-3 py-2 text-xs font-medium text-slate-600 hover:bg-slate-50"
                          onClick={() => beginEdit(template)}
                          type="button"
                        >
                          Edit
                        </button>
                        <button
                          className="rounded-lg px-3 py-2 text-xs font-medium text-rose-600 hover:bg-rose-50 disabled:opacity-50"
                          disabled={Boolean(deletingId)}
                          onClick={() => void deleteTemplate(template)}
                          type="button"
                        >
                          {deletingId === template.id ? 'Deleting…' : 'Delete'}
                        </button>
                      </div>
                    )}
                  </article>
                )
              })}
            </div>
          )}
        </section>
      </div>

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

      {selectedTemplate && ownerUserId && (
        <CardDesignerWorkspace
          key={selectedTemplate.id}
          onClose={() => setSelectedTemplateId('')}
          ownerUserId={ownerUserId}
          template={selectedTemplate}
        />
      )}
    </section>
  )
}

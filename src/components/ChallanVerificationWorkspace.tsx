import {
  useEffect,
  useMemo,
  useState,
  type ChangeEvent,
} from 'react'
import { compareNaturalNames } from '../lib/naturalSort'
import { getStudentDisplayName, sortStudentsByName } from '../lib/studentOrdering'
import type { StudentCell } from '../lib/studentFileParser'
import { supabase } from '../lib/supabase'

interface ChallanStudent {
  id: string
  original_row_number: number
  data: Record<string, StudentCell>
}

interface ChallanDataset {
  id: string
  columns_metadata: string[]
}

interface ChallanRecord {
  id: string
  owner_user_id: string
  student_id: string
  storage_path: string
  original_filename: string
  verification_status: 'pending' | 'accepted' | 'rejected'
  review_notes: string | null
  reviewed_at: string | null
  created_at: string
}

type VerificationStatus = ChallanRecord['verification_status']
type BulkFile = File

interface BulkUploadResult {
  studentId: string
  studentName: string
  filename: string
  status: 'uploading' | 'success' | 'failed' | 'skipped'
  message: string
}

interface FolderImportPreview {
  folderName: string
  files: File[]
  unsupportedCount: number
}

const CHALLAN_BUCKET = 'challans'
const ALL_STUDENTS_VALUE = '__all_students__'
const RECORDS_PER_PAGE = 10
const CHALLAN_HEADER_PATTERN =
  /challan|fee[\s_-]*receipt|payment[\s_-]*(?:receipt|proof)/i
const FILE_OR_URL_HEADER_PATTERN =
  /(?:challan|receipt|payment)[\s_-]*(?:file|url|link|path|document|attachment|image|pdf|scan)|(?:file|url|link|path|document|attachment|image|pdf|scan)[\s_-]*(?:challan|receipt|payment)/i
const REFERENCE_HEADER_PATTERN = /file|url|link|document|attachment|path/i
const CHALLAN_FILE_PATTERN = /\.(?:pdf|jpe?g|png)(?:$|[?#])/i

function getErrorMessage(error: unknown) {
  return error instanceof Error
    ? error.message
    : 'The request could not be completed. Please try again.'
}

function isHttpUrl(value: string) {
  try {
    const url = new URL(value)
    return url.protocol === 'https:' || url.protocol === 'http:'
  } catch {
    return false
  }
}

function cellText(value: unknown) {
  if (value == null || value === '') return ''
  if (typeof value === 'string') return value
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  return JSON.stringify(value) ?? String(value)
}

function studentLabel(student: ChallanStudent) {
  const values = Object.entries(student.data)
    .map(([column, value]) => ({ column, value: cellText(value).trim() }))
    .filter(
      ({ column, value }) =>
        value &&
        !CHALLAN_HEADER_PATTERN.test(column) &&
        !isHttpUrl(value) &&
        !CHALLAN_FILE_PATTERN.test(value),
    )
    .slice(0, 2)
    .map(({ value }) => value)
  return values.length
    ? `Row ${student.original_row_number} · ${values.join(' · ')}`
    : `Row ${student.original_row_number}`
}

function formatDate(value: string) {
  return new Date(value).toLocaleString(undefined, {
    dateStyle: 'medium',
    timeStyle: 'short',
  })
}

function statusStyle(status: VerificationStatus) {
  if (status === 'accepted') return 'bg-emerald-50 text-emerald-700'
  if (status === 'rejected') return 'bg-rose-50 text-rose-700'
  return 'bg-amber-50 text-amber-700'
}

function statusLabel(status: VerificationStatus) {
  return status.charAt(0).toUpperCase() + status.slice(1)
}

function safeFilename(filename: string) {
  const normalized = filename
    .normalize('NFKD')
    .replace(/[^\w.-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(-120)
  return normalized || 'challan'
}

function allowedFileType(file: File) {
  const extension = file.name.split('.').pop()?.toLowerCase()
  const expectedType =
    extension === 'pdf'
      ? 'application/pdf'
      : extension === 'png'
        ? 'image/png'
        : extension === 'jpg' || extension === 'jpeg'
          ? 'image/jpeg'
          : null
  return (
    expectedType !== null &&
    (!file.type ||
      file.type === expectedType ||
      file.type === 'application/octet-stream')
  )
}

function contentTypeFor(file: File) {
  const extension = file.name.split('.').pop()?.toLowerCase()
  if (extension === 'pdf') return 'application/pdf'
  if (extension === 'png') return 'image/png'
  return 'image/jpeg'
}

function getBulkFileName(file: BulkFile) {
  return file.name
}

function getBulkFileIssue(file: BulkFile) {
  if (!allowedFileType(file)) {
    return 'Choose a PDF, JPG, JPEG, or PNG file.'
  }
  if (file.size === 0) return 'This file is empty.'
  return null
}

function namedField(student: ChallanStudent, pattern: RegExp) {
  const entry = Object.entries(student.data).find(([column, value]) => {
    const header = column.toLowerCase().replace(/[_-]+/g, ' ').trim()
    return pattern.test(header) && cellText(value).trim()
  })
  return entry ? cellText(entry[1]).trim() : ''
}

function studentName(student: ChallanStudent) {
  return getStudentDisplayName(student)
}

function studentRollNumber(student: ChallanStudent) {
  return namedField(
    student,
    /^(?:roll(?:\s*(?:no|number))?|registration(?:\s*(?:no|number))?|admission(?:\s*(?:no|number))?)$/,
  )
}

async function saveBulkChallan(
  ownerUserId: string,
  student: ChallanStudent,
  file: Blob,
  filename: string,
  mimeType: string,
) {
  const { data: existingRecord, error: existingError } = await supabase
    .from('challans')
    .select(
      'id, owner_user_id, student_id, storage_path, original_filename, verification_status, review_notes, reviewed_at, created_at',
    )
    .eq('owner_user_id', ownerUserId)
    .eq('student_id', student.id)
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle()
  if (existingError) throw new Error(existingError.message)

  const storagePath = `${ownerUserId}/${student.id}/${crypto.randomUUID()}-${safeFilename(filename)}`
  let storageUploaded = false
  let recordSaved = false

  try {
    const { error: storageError } = await supabase.storage
      .from(CHALLAN_BUCKET)
      .upload(storagePath, file, {
        cacheControl: '3600',
        contentType: mimeType,
        upsert: false,
      })
    if (storageError) throw new Error(storageError.message)
    storageUploaded = true

    const payload = {
      owner_user_id: ownerUserId,
      student_id: student.id,
      storage_path: storagePath,
      original_filename: filename,
      verification_status: 'pending' as const,
      review_notes: null,
      reviewed_at: null,
      ...(existingRecord ? { created_at: new Date().toISOString() } : {}),
    }
    const response = existingRecord
      ? await supabase
          .from('challans')
          .update(payload)
          .eq('id', existingRecord.id)
          .eq('owner_user_id', ownerUserId)
          .select(
            'id, owner_user_id, student_id, storage_path, original_filename, verification_status, review_notes, reviewed_at, created_at',
          )
          .single()
      : await supabase
          .from('challans')
          .insert(payload)
          .select(
            'id, owner_user_id, student_id, storage_path, original_filename, verification_status, review_notes, reviewed_at, created_at',
          )
          .single()

    if (response.error) throw new Error(response.error.message)
    recordSaved = true

    let warning = ''
    if (existingRecord?.storage_path) {
      try {
        const { error: removeError } = await supabase.storage
          .from(CHALLAN_BUCKET)
          .remove([existingRecord.storage_path])
        if (removeError) warning = `Old file cleanup failed: ${removeError.message}`
      } catch (failure) {
        warning = `Old file cleanup failed: ${getErrorMessage(failure)}`
      }
    }
    return { record: response.data, warning }
  } catch (failure) {
    if (storageUploaded && !recordSaved) {
      try {
        const { data: linkedRecords, error: lookupError } = await supabase
          .from('challans')
          .select('id')
          .eq('owner_user_id', ownerUserId)
          .eq('storage_path', storagePath)
          .limit(1)
        if (lookupError) throw new Error(lookupError.message)
        if (!linkedRecords?.length) {
          const { error: cleanupError } = await supabase.storage
            .from(CHALLAN_BUCKET)
            .remove([storagePath])
          if (cleanupError) {
            throw new Error(
              `${getErrorMessage(failure)}. Storage cleanup failed: ${cleanupError.message}`,
            )
          }
        }
      } catch (cleanupFailure) {
        throw new Error(
          `${getErrorMessage(failure)}. The uploaded file was retained because cleanup could not be verified: ${getErrorMessage(cleanupFailure)}`,
        )
      }
    }
    throw failure
  }
}

export function ChallanVerificationWorkspace({
  dataset,
  students,
  ownerUserId,
}: {
  dataset: ChallanDataset
  students: ChallanStudent[]
  ownerUserId: string
}) {
  const [records, setRecords] = useState<ChallanRecord[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [uploadError, setUploadError] = useState('')
  const [uploadMessage, setUploadMessage] = useState('')
  const [selectedStudentId, setSelectedStudentId] = useState('')
  const [selectedFile, setSelectedFile] = useState<File | null>(null)
  const [uploading, setUploading] = useState(false)
  const [uploadStep, setUploadStep] = useState('')
  const [reviewNotes, setReviewNotes] = useState<Record<string, string>>({})
  const [reviewingId, setReviewingId] = useState('')
  const [previewRecord, setPreviewRecord] = useState<ChallanRecord | null>(null)
  const [previewUrl, setPreviewUrl] = useState('')
  const [previewError, setPreviewError] = useState('')
  const [previewLoading, setPreviewLoading] = useState(false)
  const [page, setPage] = useState(1)
  const [selectedBulkStudentIds, setSelectedBulkStudentIds] = useState<
    Set<string>
  >(new Set())
  const [bulkAssignments, setBulkAssignments] = useState<
    Array<BulkFile | null>
  >([])
  const [unassignedBulkFiles, setUnassignedBulkFiles] = useState<BulkFile[]>(
    [],
  )
  const [bulkResults, setBulkResults] = useState<BulkUploadResult[]>([])
  const [bulkError, setBulkError] = useState('')
  const [bulkMessage, setBulkMessage] = useState('')
  const [bulkUploading, setBulkUploading] = useState(false)
  const [bulkProgress, setBulkProgress] = useState({ finished: 0, total: 0 })
  const [folderPreview, setFolderPreview] =
    useState<FolderImportPreview | null>(null)
  const [folderError, setFolderError] = useState('')
  const [folderMessage, setFolderMessage] = useState('')
  const [folderResults, setFolderResults] = useState<BulkUploadResult[]>([])

  useEffect(() => {
    let active = true
    setLoading(true)
    setError('')
    setRecords([])

    async function loadChallans() {
      try {
        const allRecords: ChallanRecord[] = []
        let offset = 0
        const batchSize = 1000

        while (active) {
          const { data, error: queryError } = await supabase
            .from('challans')
            .select(
              'id, owner_user_id, student_id, storage_path, original_filename, verification_status, review_notes, reviewed_at, created_at',
            )
            .eq('owner_user_id', ownerUserId)
            .order('created_at', { ascending: false })
            .range(offset, offset + batchSize - 1)

          if (queryError) throw new Error(queryError.message)
          const batch = data ?? []
          allRecords.push(...batch)
          if (batch.length < batchSize) break
          offset += batchSize
        }

        if (!active) return
        const studentIds = new Set(students.map((student) => student.id))
        setRecords(
          allRecords.filter((record) => studentIds.has(record.student_id)),
        )
      } catch (failure) {
        if (active) setError(getErrorMessage(failure))
      } finally {
        if (active) setLoading(false)
      }
    }

    void loadChallans()
    return () => {
      active = false
    }
  }, [dataset.id, ownerUserId, students])

  const challanSourceColumns = useMemo(() => {
    return dataset.columns_metadata.filter((column) => {
      const values = students
        .map((student) => cellText(student.data[column]).trim())
        .filter(Boolean)
      const nameIndicatesFileOrUrl =
        FILE_OR_URL_HEADER_PATTERN.test(column)
      const valuesIndicateReference = values.some(
        (value) => isHttpUrl(value) || CHALLAN_FILE_PATTERN.test(value),
      )
      return (
        nameIndicatesFileOrUrl ||
        (CHALLAN_HEADER_PATTERN.test(column) && valuesIndicateReference) ||
        (REFERENCE_HEADER_PATTERN.test(column) && valuesIndicateReference)
      )
    })
  }, [dataset.columns_metadata, students])

  const hasImportedChallanInformation = useMemo(
    () =>
      challanSourceColumns.some((column) =>
        students.some((student) => cellText(student.data[column]).trim()),
      ),
    [challanSourceColumns, students],
  )

  const latestRecordByStudent = useMemo(() => {
    const latest = new Map<string, ChallanRecord>()
    for (const record of records) {
      const current = latest.get(record.student_id)
      if (
        !current ||
        new Date(record.created_at).getTime() >
          new Date(current.created_at).getTime()
      ) {
        latest.set(record.student_id, record)
      }
    }
    return latest
  }, [records])

  const orderedStudents = useMemo(
    () => sortStudentsByName(students),
    [students],
  )
  const allStudentsSelectedInSelector =
    selectedStudentId === ALL_STUDENTS_VALUE
  const selectedBulkStudents = orderedStudents.filter((student) =>
    selectedBulkStudentIds.has(student.id),
  )
  const allBulkStudentsSelected =
    orderedStudents.length > 0 &&
    selectedBulkStudents.length === orderedStudents.length
  const assignedBulkFileCount =
    bulkAssignments.filter(Boolean).length + unassignedBulkFiles.length
  const hasDuplicateBulkFiles = (() => {
    const assignedFiles = new Set<File>()
    for (const file of bulkAssignments) {
      if (!file) continue
      if (assignedFiles.has(file)) return true
      assignedFiles.add(file)
    }
    return false
  })()
  const bulkAssignmentsReady =
    selectedBulkStudents.length > 0 &&
    unassignedBulkFiles.length === 0 &&
    bulkAssignments.length === selectedBulkStudents.length &&
    bulkAssignments.every(
      (file) => file !== null && getBulkFileIssue(file) === null,
    ) &&
    !hasDuplicateBulkFiles
  const folderCountMatches =
    folderPreview?.files.length === orderedStudents.length &&
    orderedStudents.length > 0
  const folderHasInvalidFiles = Boolean(
    folderPreview?.files.some((file) => getBulkFileIssue(file)),
  )
  const folderAllImported =
    Boolean(folderPreview) &&
    orderedStudents.every((student, index) =>
      folderResults.some(
        (result) =>
          result.studentId === student.id &&
          result.filename === folderPreview?.files[index]?.name &&
          (result.status === 'success' || result.status === 'skipped'),
      ),
    )
  const folderImportReady =
    Boolean(folderPreview) &&
    folderCountMatches &&
    !folderHasInvalidFiles &&
    !bulkUploading &&
    !folderAllImported

  useEffect(() => {
    setSelectedBulkStudentIds(
      selectedStudentId === ALL_STUDENTS_VALUE
        ? new Set(sortStudentsByName(students).map((student) => student.id))
        : new Set(),
    )
    setBulkAssignments([])
    setUnassignedBulkFiles([])
    setBulkResults([])
    setBulkError('')
    setBulkMessage('')
    setFolderPreview(null)
    setFolderResults([])
    setFolderError('')
    setFolderMessage('')
    if (
      selectedStudentId !== ALL_STUDENTS_VALUE &&
      !students.some((student) => student.id === selectedStudentId)
    ) {
      setSelectedStudentId(sortStudentsByName(students)[0]?.id ?? '')
    }
  }, [dataset.id, students])

  const verificationRequired =
    hasImportedChallanInformation || records.length > 0
  const eligibleCount = verificationRequired
    ? students.filter(
        (student) =>
          latestRecordByStudent.get(student.id)?.verification_status ===
          'accepted',
      ).length
    : students.length
  const pageCount = Math.max(1, Math.ceil(records.length / RECORDS_PER_PAGE))
  const visibleRecords = records.slice(
    (page - 1) * RECORDS_PER_PAGE,
    page * RECORDS_PER_PAGE,
  )

  useEffect(() => {
    if (page > pageCount) setPage(pageCount)
  }, [page, pageCount])

  useEffect(() => {
    if (selectedStudentId === ALL_STUDENTS_VALUE) return
    if (!orderedStudents.some((student) => student.id === selectedStudentId)) {
      setSelectedStudentId(orderedStudents[0]?.id ?? '')
    }
  }, [orderedStudents, selectedStudentId])

  const selectedStudent = students.find(
    (student) => student.id === selectedStudentId,
  )
  const selectedReferences = selectedStudent
    ? challanSourceColumns
        .map((column) => ({
          column,
          value: cellText(selectedStudent.data[column]).trim(),
        }))
        .filter((entry) => entry.value)
    : []

  async function handleUpload() {
    if (!selectedFile || !selectedStudent || uploading || bulkUploading) return
    setUploadError('')
    setUploadMessage('')
    if (!allowedFileType(selectedFile)) {
      setUploadError('Choose a PDF, JPG, JPEG, or PNG challan file.')
      return
    }
    if (selectedFile.size === 0) {
      setUploadError('This file is empty. Choose a valid challan file.')
      return
    }

    setUploading(true)
    setUploadStep('Uploading securely to your private storage')

    const storagePath = `${ownerUserId}/${selectedStudent.id}/${crypto.randomUUID()}-${safeFilename(selectedFile.name)}`
    const existingRecord = latestRecordByStudent.get(selectedStudent.id)
    const previousStoragePath = existingRecord?.storage_path
    const uploadedAt = new Date().toISOString()
    let storageUploaded = false

    try {
      const { error: storageError } = await supabase.storage
        .from(CHALLAN_BUCKET)
        .upload(storagePath, selectedFile, {
          cacheControl: '3600',
          contentType: contentTypeFor(selectedFile),
          upsert: false,
        })

      if (storageError) throw new Error(storageError.message)
      storageUploaded = true
      setUploadStep('Saving verification details')

      const payload = {
        owner_user_id: ownerUserId,
        student_id: selectedStudent.id,
        storage_path: storagePath,
        original_filename: selectedFile.name,
        verification_status: 'pending' as const,
        review_notes: null,
        reviewed_at: null,
        ...(existingRecord ? { created_at: uploadedAt } : {}),
      }

      const response = existingRecord
        ? await supabase
            .from('challans')
            .update(payload)
            .eq('id', existingRecord.id)
            .eq('owner_user_id', ownerUserId)
            .select(
              'id, owner_user_id, student_id, storage_path, original_filename, verification_status, review_notes, reviewed_at, created_at',
            )
            .single()
        : await supabase
            .from('challans')
            .insert(payload)
            .select(
              'id, owner_user_id, student_id, storage_path, original_filename, verification_status, review_notes, reviewed_at, created_at',
            )
            .single()

      if (response.error) throw new Error(response.error.message)
      const savedRecord = response.data
      setRecords((current) =>
        [
          savedRecord,
          ...current.filter((record) => record.id !== savedRecord.id),
        ].sort(
          (left, right) =>
            new Date(right.created_at).getTime() -
            new Date(left.created_at).getTime(),
        ),
      )
      setReviewNotes((current) => ({ ...current, [savedRecord.id]: '' }))
      setSelectedFile(null)

      let successMessage = `Challan uploaded for ${studentLabel(selectedStudent)}. It is pending review.`
      if (previousStoragePath) {
        let removalWarning = ''
        try {
          const { error: removeError } = await supabase.storage
            .from(CHALLAN_BUCKET)
            .remove([previousStoragePath])
          if (removeError) removalWarning = removeError.message
        } catch (removeFailure) {
          removalWarning = getErrorMessage(removeFailure)
        }
        if (removalWarning) {
          successMessage += ` The previous private file could not be removed: ${removalWarning}`
        }
      }
      setUploadMessage(successMessage)
    } catch (failure) {
      const uploadFailure = getErrorMessage(failure)
      if (storageUploaded) {
        try {
          const { data: linkedRecords, error: lookupError } = await supabase
            .from('challans')
            .select('id')
            .eq('owner_user_id', ownerUserId)
            .eq('storage_path', storagePath)
            .limit(1)

          if (lookupError) throw new Error(lookupError.message)
          if (linkedRecords?.length) {
            setUploadError(
              `${uploadFailure} The file may already be linked to a challan record, so it was retained. Refresh the page to check its status.`,
            )
          } else {
            const { error: cleanupError } = await supabase.storage
              .from(CHALLAN_BUCKET)
              .remove([storagePath])
            if (cleanupError) {
              setUploadError(
                `${uploadFailure} The uploaded file could not be cleaned up: ${cleanupError.message}`,
              )
            } else {
              setUploadError(uploadFailure)
            }
          }
        } catch (cleanupFailure) {
          setUploadError(
            `${uploadFailure} The uploaded file was retained because its database reference could not be checked: ${getErrorMessage(cleanupFailure)}`,
          )
        }
      } else {
        setUploadError(uploadFailure)
      }
    } finally {
      setUploading(false)
      setUploadStep('')
    }
  }

  async function updateStatus(
    record: ChallanRecord,
    status: VerificationStatus,
  ) {
    const reason =
      reviewNotes[record.id]?.trim() || record.review_notes?.trim() || ''
    if (status === 'rejected' && !reason) {
      setError('Add a rejection reason before rejecting a challan.')
      return
    }

    setError('')
    setReviewingId(record.id)
    try {
      const { data, error: updateError } = await supabase
        .from('challans')
        .update({
          verification_status: status,
          review_notes: status === 'rejected' ? reason : null,
          reviewed_at: status === 'pending' ? null : new Date().toISOString(),
        })
        .eq('id', record.id)
        .eq('owner_user_id', ownerUserId)
        .select(
          'id, owner_user_id, student_id, storage_path, original_filename, verification_status, review_notes, reviewed_at, created_at',
        )
        .single()

      if (updateError) throw new Error(updateError.message)
      setRecords((current) =>
        current.map((item) => (item.id === data.id ? data : item)),
      )
    } catch (failure) {
      setError(getErrorMessage(failure))
    } finally {
      setReviewingId('')
    }
  }

  async function openPreview(record: ChallanRecord) {
    setPreviewRecord(record)
    setPreviewUrl('')
    setPreviewError('')
    setPreviewLoading(true)
    try {
      const { data, error: signedUrlError } = await supabase.storage
        .from(CHALLAN_BUCKET)
        .createSignedUrl(record.storage_path, 5 * 60)
      if (signedUrlError) throw new Error(signedUrlError.message)
      setPreviewUrl(data.signedUrl)
    } catch (failure) {
      setPreviewError(getErrorMessage(failure))
    } finally {
      setPreviewLoading(false)
    }
  }

  function handleFileChange(event: ChangeEvent<HTMLInputElement>) {
    const file = event.currentTarget.files?.[0] ?? null
    event.currentTarget.value = ''
    setSelectedFile(file)
    setUploadError('')
    setUploadMessage('')
  }

  function resetBulkAssignments() {
    setBulkAssignments([])
    setUnassignedBulkFiles([])
    setBulkResults([])
    setBulkError('')
    setBulkMessage('')
  }

  function toggleBulkStudent(studentId: string) {
    if (bulkUploading || uploading) return
    setSelectedBulkStudentIds((current) => {
      const next = new Set(current)
      if (next.has(studentId)) next.delete(studentId)
      else next.add(studentId)
      return next
    })
    resetBulkAssignments()
  }

  function toggleAllBulkStudents() {
    if (bulkUploading || uploading) return
    setSelectedBulkStudentIds(
      allBulkStudentsSelected
        ? new Set()
        : new Set(orderedStudents.map((student) => student.id)),
    )
    resetBulkAssignments()
  }

  function assignBulkFiles(files: BulkFile[]) {
    const assigned = selectedBulkStudents.map((_, index) => files[index] ?? null)
    setBulkAssignments(assigned)
    setUnassignedBulkFiles(files.slice(selectedBulkStudents.length))
    setBulkResults([])
    setBulkError('')
    setBulkMessage('')
  }

  function handleBulkFileChange(event: ChangeEvent<HTMLInputElement>) {
    const files = Array.from(event.currentTarget.files ?? [])
    event.currentTarget.value = ''
    assignBulkFiles(files)
  }

  function handleStudentSelectionChange(studentId: string) {
    if (uploading || bulkUploading) return
    setSelectedStudentId(studentId)
    setSelectedBulkStudentIds(
      studentId === ALL_STUDENTS_VALUE
        ? new Set(orderedStudents.map((student) => student.id))
        : new Set(),
    )
    resetBulkAssignments()
    setFolderPreview(null)
    setFolderResults([])
    setFolderError('')
    setFolderMessage('')
  }

  function handleLocalFolderChange(event: ChangeEvent<HTMLInputElement>) {
    const selectedFiles = Array.from(event.currentTarget.files ?? [])
    event.currentTarget.value = ''

    const supportedFiles = selectedFiles
      .filter(allowedFileType)
      .sort(
        (left, right) =>
          compareNaturalNames(left.name, right.name) ||
          compareNaturalNames(
            left.webkitRelativePath || left.name,
            right.webkitRelativePath || right.name,
          ),
      )
    const folderName =
      selectedFiles[0]?.webkitRelativePath.split(/[\\/]/)[0] ||
      'Selected folder'
    setFolderPreview({
      folderName,
      files: supportedFiles,
      unsupportedCount: selectedFiles.length - supportedFiles.length,
    })
    setFolderResults([])
    setFolderError('')
    setFolderMessage('')
  }

  function cancelFolderImport() {
    if (bulkUploading) return
    setFolderPreview(null)
    setFolderResults([])
    setFolderError('')
    setFolderMessage('')
  }

  async function handleFolderImport() {
    if (!folderPreview || bulkUploading || loading) return
    if (folderPreview.files.length !== orderedStudents.length) {
      setFolderError(
        `This folder has ${folderPreview.files.length} supported file${folderPreview.files.length === 1 ? '' : 's'}, but the dataset has ${orderedStudents.length} students. No files were assigned or imported.`,
      )
      return
    }
    if (orderedStudents.length === 0) {
      setFolderError('This dataset has no students to assign challans to.')
      return
    }
    const invalidIndex = folderPreview.files.findIndex((file) =>
      getBulkFileIssue(file),
    )
    if (invalidIndex >= 0) {
      setFolderError(
        `${folderPreview.files[invalidIndex].name}: ${getBulkFileIssue(folderPreview.files[invalidIndex])}`,
      )
      return
    }

    setBulkUploading(true)
    setFolderError('')
    setFolderMessage('')
    setBulkProgress({ finished: 0, total: orderedStudents.length })
    let finished = 0
    let skippedDuplicates = 0
    const completedResults: BulkUploadResult[] = []
    const latestRecords = new Map(latestRecordByStudent)

    for (let index = 0; index < orderedStudents.length; index += 1) {
      const student = orderedStudents[index]
      const file = folderPreview.files[index]
      const currentRecord = latestRecords.get(student.id)
      if (currentRecord?.original_filename === file.name) {
        const result: BulkUploadResult = {
          studentId: student.id,
          studentName: studentName(student),
          filename: file.name,
          status: 'skipped',
          message: 'Skipped: this filename is already attached to this student.',
        }
        completedResults.push(result)
        setFolderResults((current) => [
          ...current.filter((item) => item.studentId !== student.id),
          result,
        ])
        skippedDuplicates += 1
        finished += 1
        setBulkProgress({ finished, total: orderedStudents.length })
        continue
      }

      setFolderResults((current) => [
        ...current.filter((result) => result.studentId !== student.id),
        {
          studentId: student.id,
          studentName: studentName(student),
          filename: file.name,
          status: 'uploading',
          message: 'Uploading to private challan storage…',
        },
      ])

      try {
        const { record, warning } = await saveBulkChallan(
          ownerUserId,
          student,
          file,
          file.name,
          contentTypeFor(file),
        )
        latestRecords.set(student.id, record)
        setRecords((current) =>
          [
            record,
            ...current.filter((item) => item.id !== record.id),
          ].sort(
            (left, right) =>
              new Date(right.created_at).getTime() -
              new Date(left.created_at).getTime(),
          ),
        )
        setReviewNotes((current) => ({ ...current, [record.id]: '' }))
        const result: BulkUploadResult = {
          studentId: student.id,
          studentName: studentName(student),
          filename: file.name,
          status: 'success',
          message: warning
            ? `Uploaded and set to Pending. ${warning}`
            : 'Uploaded and set to Pending.',
        }
        completedResults.push(result)
        setFolderResults((current) => [
          ...current.filter((item) => item.studentId !== student.id),
          result,
        ])
      } catch (failure) {
        const result: BulkUploadResult = {
          studentId: student.id,
          studentName: studentName(student),
          filename: file.name,
          status: 'failed',
          message: getErrorMessage(failure),
        }
        completedResults.push(result)
        setFolderResults((current) => [
          ...current.filter((item) => item.studentId !== student.id),
          result,
        ])
      }

      finished += 1
      setBulkProgress({ finished, total: orderedStudents.length })
    }

    const failures = completedResults.filter(
      (result) => result.status === 'failed',
    ).length
    const successes = completedResults.filter(
      (result) => result.status === 'success',
    ).length
    setFolderMessage(
      `Folder upload complete: ${successes} uploaded, ${skippedDuplicates} duplicate${skippedDuplicates === 1 ? '' : 's'} skipped, and ${failures} failed.${failures ? ' Failed files can be retried.' : ''}`,
    )
    setBulkUploading(false)
  }

  function replaceBulkAssignment(index: number, file: BulkFile | null) {
    const updatedAssignments = bulkAssignments.map(
      (assigned, currentIndex) =>
        currentIndex === index ? file : assigned,
    )
    setBulkAssignments(updatedAssignments)
    const student = selectedBulkStudents[index]
    if (student) {
      setBulkResults((current) =>
        current.filter((result) => result.studentId !== student.id),
      )
    }
    setBulkError('')
    setBulkMessage('')
  }

  function removeUnassignedBulkFile(index: number) {
    setUnassignedBulkFiles((current) =>
      current.filter((_, currentIndex) => currentIndex !== index),
    )
    setBulkResults([])
    setBulkError('')
    setBulkMessage('')
  }

  async function handleBulkUpload() {
    if (bulkUploading || uploading || loading) return
    const selected = selectedBulkStudents
    const assignedFiles = bulkAssignments.slice(0, selected.length)

    if (selected.length === 0) {
      setBulkError('Select at least one student before assigning files.')
      return
    }
    if (
      unassignedBulkFiles.length > 0 ||
      assignedFiles.length !== selected.length ||
      assignedFiles.some((file) => file === null)
    ) {
      setBulkError(
        `Select exactly ${selected.length} challan file${selected.length === 1 ? '' : 's'} for the ${selected.length} selected student${selected.length === 1 ? '' : 's'}.`,
      )
      return
    }

    const files = assignedFiles as File[]
    const issueIndex = files.findIndex((file) => getBulkFileIssue(file))
    if (issueIndex >= 0) {
      setBulkError(
        `Fix the file assigned to ${studentName(selected[issueIndex])}: ${getBulkFileIssue(files[issueIndex])}`,
      )
      return
    }

    const identities = files.map(
      (file) => `${file.name}:${file.size}:${file.lastModified}`,
    )
    if (new Set(identities).size !== identities.length) {
      setBulkError(
        'The same file is assigned more than once. Assign a unique challan file to each student.',
      )
      return
    }

    setBulkUploading(true)
    setBulkError('')
    setBulkMessage('')
    setBulkProgress({ finished: 0, total: selected.length })
    let finished = 0
    let skippedSuccessful = 0
    const completedResults: BulkUploadResult[] = []

    for (let index = 0; index < selected.length; index += 1) {
      const student = selected[index]
      const assignedFile = files[index]
      const filename = getBulkFileName(assignedFile)
      const existingResult = bulkResults.find(
        (result) =>
          result.studentId === student.id &&
          result.filename === filename &&
          result.status === 'success',
      )
      if (existingResult) {
        completedResults.push(existingResult)
        skippedSuccessful += 1
        finished += 1
        setBulkProgress({ finished, total: selected.length })
        continue
      }

      setBulkResults((current) => [
        ...current.filter((result) => result.studentId !== student.id),
        {
          studentId: student.id,
          studentName: studentName(student),
          filename,
          status: 'uploading',
          message: 'Uploading to private storage…',
        },
      ])

      try {
        const { record, warning } = await saveBulkChallan(
          ownerUserId,
          student,
          assignedFile,
          filename,
          contentTypeFor(assignedFile),
        )
        setRecords((current) =>
          [
            record,
            ...current.filter((item) => item.id !== record.id),
          ].sort(
            (left, right) =>
              new Date(right.created_at).getTime() -
              new Date(left.created_at).getTime(),
          ),
        )
        setReviewNotes((current) => ({ ...current, [record.id]: '' }))
        const result: BulkUploadResult = {
          studentId: student.id,
          studentName: studentName(student),
          filename,
          status: 'success',
          message: warning
            ? `Uploaded and set to Pending. ${warning}`
            : 'Uploaded and set to Pending.',
        }
        completedResults.push(result)
        setBulkResults((current) => [
          ...current.filter((item) => item.studentId !== student.id),
          result,
        ])
      } catch (failure) {
        const result: BulkUploadResult = {
          studentId: student.id,
          studentName: studentName(student),
          filename,
          status: 'failed',
          message: getErrorMessage(failure),
        }
        completedResults.push(result)
        setBulkResults((current) => [
          ...current.filter((item) => item.studentId !== student.id),
          result,
        ])
      }

      finished += 1
      setBulkProgress({ finished, total: selected.length })
    }

    const failures = completedResults.filter(
      (result) => result.status === 'failed',
    ).length
    const successes = completedResults.length - failures
    setBulkMessage(
      `Bulk upload complete: ${successes} succeeded and ${failures} failed.${failures ? ' Failed records can be retried.' : ''}${skippedSuccessful ? ` ${skippedSuccessful} previous successes were left unchanged.` : ''}`,
    )
    setBulkUploading(false)
  }

  const previewExtension = previewRecord?.original_filename
    .split('.')
    .pop()
    ?.toLowerCase()
  const isPdfPreview = previewExtension === 'pdf'

  return (
    <section className="mt-8 rounded-2xl border border-slate-200 bg-white shadow-sm">
      <div className="border-b border-slate-100 p-5 sm:p-6">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
          <div>
            <p className="text-sm font-semibold text-indigo-600">
              Document review
            </p>
            <h2 className="mt-1 text-xl font-semibold tracking-tight text-slate-950">
              Challan verification
            </h2>
            <p className="mt-1 max-w-2xl text-sm leading-6 text-slate-500">
              Upload private challan documents for individual students, then
              review and record a verification decision.
            </p>
          </div>
          <div className="shrink-0 rounded-xl bg-slate-50 px-4 py-3">
            <p className="text-xs text-slate-500">
              {verificationRequired
                ? 'Accepted students eligible'
                : 'Verification skipped'}
            </p>
            <p className="mt-1 text-lg font-semibold text-slate-900">
              {eligibleCount.toLocaleString()}
              <span className="ml-1 text-xs font-normal text-slate-500">
                / {students.length.toLocaleString()}
              </span>
            </p>
          </div>
        </div>

        {challanSourceColumns.length > 0 ? (
          <div className="mt-4 rounded-xl border border-indigo-100 bg-indigo-50/60 px-4 py-3 text-sm text-indigo-950">
            <p className="font-medium">Challan source columns detected</p>
            <div className="mt-2 flex flex-wrap gap-2">
              {challanSourceColumns.map((column) => (
                <span
                  className="rounded-lg border border-indigo-100 bg-white px-2.5 py-1 text-xs text-indigo-800"
                  key={column}
                >
                  {column}
                </span>
              ))}
            </div>
            <p className="mt-2 text-xs leading-5 text-indigo-800">
              Imported file names and URLs remain in the dataset. Upload a
              private copy here before marking a challan accepted or rejected.
            </p>
          </div>
        ) : (
          <div className="mt-4 rounded-xl border border-slate-200 bg-slate-50 px-4 py-3 text-sm text-slate-600">
            No challan file or URL information was detected in this dataset.
            Verification is optional and is currently skipped. You can still
            upload challans individually if you want to enable verification.
          </div>
        )}

        {verificationRequired && (
          <p className="mt-3 text-xs leading-5 text-slate-500">
            Only students whose latest challan is Accepted are eligible while
            verification is enabled.
          </p>
        )}
      </div>

      <div className="border-b border-slate-100 p-5 sm:p-6">
        <h3 className="text-sm font-semibold text-slate-900">
          Upload a student challan
        </h3>
        <p className="mt-1 text-xs leading-5 text-slate-500">
          Files are stored in your private challans bucket under your account.
        </p>
        {students.length === 0 ? (
          <p className="mt-4 rounded-xl bg-slate-50 px-4 py-3 text-sm text-slate-500">
            This dataset has no student records to attach a challan to.
          </p>
        ) : (
          <div className="mt-4 grid gap-3 sm:grid-cols-[minmax(0,1.3fr)_minmax(0,1fr)_auto] sm:items-end">
            <label className="block">
              <span className="mb-1.5 block text-xs font-medium text-slate-600">
                Student record
              </span>
              <select
                className="h-11 w-full rounded-xl border border-slate-200 bg-white px-3 text-sm outline-none focus:border-indigo-500"
                disabled={uploading || bulkUploading}
                onChange={(event) =>
                  handleStudentSelectionChange(event.target.value)
                }
                value={selectedStudentId}
              >
                <option disabled value="">
                  Select a student
                </option>
                <option
                  disabled={orderedStudents.length === 0}
                  value={ALL_STUDENTS_VALUE}
                >
                  All Students
                </option>
                {orderedStudents.map((student) => (
                  <option key={student.id} value={student.id}>
                    {studentName(student)} · Row {student.original_row_number}
                  </option>
                ))}
              </select>
            </label>
            <label className="block">
              <span className="mb-1.5 block text-xs font-medium text-slate-600">
                Challan file
              </span>
              <input
                accept=".pdf,.jpg,.jpeg,.png,application/pdf,image/jpeg,image/png"
                className="block h-11 w-full cursor-pointer rounded-xl border border-slate-200 bg-white text-xs text-slate-500 file:mr-3 file:h-full file:border-0 file:bg-slate-50 file:px-3 file:text-xs file:font-semibold file:text-slate-700 hover:file:bg-slate-100"
                disabled={
                  uploading || bulkUploading || !selectedStudent
                }
                onChange={handleFileChange}
                type="file"
              />
            </label>
            <button
              className="flex h-11 items-center justify-center gap-2 rounded-xl bg-indigo-600 px-4 text-sm font-semibold text-white transition hover:bg-indigo-700 disabled:cursor-not-allowed disabled:opacity-50"
              disabled={
                !selectedFile || !selectedStudent || uploading || bulkUploading
              }
              onClick={() => void handleUpload()}
              type="button"
            >
              {uploading && (
                <span className="size-4 animate-spin rounded-full border-2 border-white/40 border-t-white" />
              )}
              {uploading ? 'Uploading…' : 'Upload challan'}
            </button>
          </div>
        )}
        {selectedReferences.length > 0 && (
          <div className="mt-3 rounded-xl bg-slate-50 px-3.5 py-3 text-xs text-slate-600">
            <p className="font-medium text-slate-700">
              Imported reference for this student
            </p>
            {selectedReferences.map(({ column, value }) => (
              <p className="mt-1 break-all" key={column}>
                {column}:{' '}
                {isHttpUrl(value) ? (
                  <a
                    className="text-indigo-600 underline"
                    href={new URL(value).href}
                    rel="noreferrer noopener"
                    target="_blank"
                  >
                    {value}
                  </a>
                ) : (
                  value
                )}
              </p>
            ))}
          </div>
        )}
        {selectedFile && (
          <p className="mt-2 text-xs text-slate-500">
            Selected: {selectedFile.name}
          </p>
        )}
        {uploading && (
          <p aria-live="polite" className="mt-3 text-xs font-medium text-indigo-700">
            {uploadStep}
          </p>
        )}
        {uploadError && (
          <div
            className="mt-3 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-700"
            role="alert"
          >
            {uploadError}
          </div>
        )}
        {uploadMessage && (
          <div
            className="mt-3 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800"
            role="status"
          >
            {uploadMessage}
          </div>
        )}
      </div>

      {allStudentsSelectedInSelector && (
        <div className="border-b border-slate-100 p-5 sm:p-6">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
            <div>
              <h3 className="text-sm font-semibold text-slate-900">
                Upload challans from a local folder
              </h3>
              <p className="mt-1 max-w-2xl text-xs leading-5 text-slate-500">
                Choose a folder from your computer. Supported files are sorted
                by filename and matched to students alphabetically by Name.
              </p>
            </div>
            <p className="shrink-0 rounded-lg bg-slate-50 px-3 py-2 text-xs font-medium text-slate-600">
              {orderedStudents.length} students
            </p>
          </div>

          <p className="mt-3 text-xs leading-5 text-slate-500">
            Files are read from your device and uploaded directly to your
            private challans storage. Nested folders are included by the
            browser directory picker.
          </p>

          <div className="mt-4 flex flex-wrap items-center gap-2">
            <label
              className={`inline-flex h-10 cursor-pointer items-center justify-center rounded-xl border border-indigo-200 bg-indigo-50 px-4 text-sm font-semibold text-indigo-700 transition hover:bg-indigo-100 ${orderedStudents.length === 0 || bulkUploading || uploading ? 'pointer-events-none opacity-50' : ''}`}
            >
              Choose local folder
              <input
                accept=".pdf,.jpg,.jpeg,.png,application/pdf,image/jpeg,image/png"
                className="sr-only"
                disabled={
                  orderedStudents.length === 0 || bulkUploading || uploading
                }
                id="local-challan-folder-input"
                multiple
                onChange={handleLocalFolderChange}
                ref={(input) => {
                  input?.setAttribute('webkitdirectory', '')
                  input?.setAttribute('directory', '')
                }}
                type="file"
              />
            </label>
            {folderPreview && (
              <button
                className="rounded-xl px-3 py-2 text-sm font-medium text-slate-500 hover:bg-slate-50 hover:text-slate-700 disabled:opacity-50"
                disabled={bulkUploading}
                onClick={cancelFolderImport}
                type="button"
              >
                Cancel import
              </button>
            )}
          </div>

          {folderError && (
            <div
              className="mt-3 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-700"
              role="alert"
            >
              {folderError}
            </div>
          )}

          {folderPreview && (
            <div className="mt-4">
              <div className="flex flex-wrap items-start justify-between gap-2 rounded-xl bg-slate-50 px-3.5 py-3">
                <div className="min-w-0">
                  <p className="text-xs font-medium text-slate-500">
                    Selected folder
                  </p>
                  <p className="mt-0.5 truncate text-sm font-semibold text-slate-800">
                    {folderPreview.folderName}
                  </p>
                </div>
                <p className="text-xs font-medium text-slate-600">
                  {folderPreview.files.length} supported files ·{' '}
                  {orderedStudents.length} students
                </p>
              </div>
              {folderPreview.unsupportedCount > 0 && (
                <p className="mt-2 text-xs text-slate-500">
                  {folderPreview.unsupportedCount} unsupported item
                  {folderPreview.unsupportedCount === 1 ? ' was' : 's were'}{' '}
                  excluded. Only PDF, JPG, JPEG, and PNG files are included.
                </p>
              )}
              {!folderCountMatches ? (
                <>
                  <div
                    className="mt-3 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800"
                    role="alert"
                  >
                    Count mismatch: this folder contains{' '}
                    <strong>{folderPreview.files.length}</strong> supported
                    challan files, but there are{' '}
                    <strong>{orderedStudents.length}</strong> students. No
                    assignments will be made and importing is blocked.
                  </div>
                  <div className="mt-3 grid gap-3 md:grid-cols-2">
                    <div className="rounded-xl border border-slate-200 p-3">
                      <h4 className="text-xs font-semibold uppercase tracking-wide text-slate-500">
                        Students (alphabetical)
                      </h4>
                      <ol className="mt-2 max-h-56 list-inside list-decimal space-y-1 overflow-y-auto text-xs text-slate-700">
                        {orderedStudents.map((student) => (
                          <li key={student.id}>
                            {studentName(student)}
                            {studentRollNumber(student)
                              ? ` · Roll ${studentRollNumber(student)}`
                              : ''}
                          </li>
                        ))}
                      </ol>
                    </div>
                    <div className="rounded-xl border border-slate-200 p-3">
                      <h4 className="text-xs font-semibold uppercase tracking-wide text-slate-500">
                        Supported files (alphabetical)
                      </h4>
                      <ol className="mt-2 max-h-56 list-inside list-decimal space-y-1 overflow-y-auto text-xs text-slate-700">
                        {folderPreview.files.map((file) => (
                          <li key={file.webkitRelativePath || file.name}>
                            {file.name}
                          </li>
                        ))}
                      </ol>
                    </div>
                  </div>
                </>
              ) : (
                <div className="mt-3 overflow-x-auto rounded-xl border border-slate-200">
                  <table className="w-full min-w-[560px] border-collapse text-left text-sm">
                    <thead>
                      <tr className="bg-slate-50">
                        <th className="border-b border-slate-100 px-3 py-2.5 text-xs font-semibold uppercase tracking-wide text-slate-500">
                          #
                        </th>
                        <th className="border-b border-slate-100 px-3 py-2.5 text-xs font-semibold uppercase tracking-wide text-slate-500">
                          Student
                        </th>
                        <th className="border-b border-slate-100 px-3 py-2.5 text-xs font-semibold uppercase tracking-wide text-slate-500">
                          Assigned challan
                        </th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {orderedStudents.map((student, index) => {
                        const file = folderPreview.files[index]
                        const issue = getBulkFileIssue(file)
                        const result = folderResults.find(
                          (item) => item.studentId === student.id,
                        )
                        return (
                          <tr key={student.id}>
                            <td className="px-3 py-2.5 text-xs text-slate-500">
                              {index + 1}
                            </td>
                            <td className="px-3 py-2.5">
                              <p className="font-medium text-slate-800">
                                {studentName(student)}
                              </p>
                              {studentRollNumber(student) && (
                                <p className="mt-0.5 text-xs text-slate-500">
                                  Roll {studentRollNumber(student)}
                                </p>
                              )}
                            </td>
                            <td className="px-3 py-2.5">
                              <p className="font-medium text-slate-700">
                                {file.name}
                              </p>
                              {issue && (
                                <p className="mt-0.5 text-xs text-rose-700">
                                  {issue}
                                </p>
                              )}
                              {result && (
                                <p
                                  className={`mt-1 text-xs ${result.status === 'failed' ? 'text-rose-700' : result.status === 'success' ? 'text-emerald-700' : result.status === 'skipped' ? 'text-slate-600' : 'text-indigo-700'}`}
                                  role={
                                    result.status === 'failed'
                                      ? 'alert'
                                      : 'status'
                                  }
                                >
                                  {result.message}
                                </p>
                              )}
                            </td>
                          </tr>
                        )
                      })}
                    </tbody>
                  </table>
                </div>
              )}

              {folderMessage && (
                <div
                  className={`mt-3 rounded-xl border px-4 py-3 text-sm ${folderResults.some((result) => result.status === 'failed') ? 'border-amber-200 bg-amber-50 text-amber-900' : 'border-emerald-200 bg-emerald-50 text-emerald-800'}`}
                  role={
                    folderResults.some((result) => result.status === 'failed')
                      ? 'alert'
                      : 'status'
                  }
                >
                  {folderMessage}
                </div>
              )}
              {bulkUploading && (
                <p aria-live="polite" className="mt-3 text-xs font-medium text-indigo-700">
                  Importing record {Math.min(bulkProgress.finished + 1, bulkProgress.total)} of{' '}
                  {bulkProgress.total}…
                </p>
              )}

              <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
                <p className="text-xs text-slate-500">
                  Files are assigned in alphabetical filename order to students
                  in alphabetical Name order. Each challan starts as Pending.
                </p>
                <button
                  className="inline-flex h-10 items-center justify-center gap-2 rounded-xl bg-indigo-600 px-4 text-sm font-semibold text-white transition hover:bg-indigo-700 disabled:cursor-not-allowed disabled:opacity-50"
                  disabled={!folderImportReady || uploading}
                  onClick={() => void handleFolderImport()}
                  type="button"
                >
                  {bulkUploading && (
                    <span className="size-4 animate-spin rounded-full border-2 border-white/40 border-t-white" />
                  )}
                  {bulkUploading
                    ? 'Importing…'
                    : folderAllImported
                      ? 'Folder upload complete'
                      : folderImportReady
                      ? folderResults.length
                        ? 'Retry failed imports'
                        : 'Confirm and import challans'
                      : 'Import unavailable'}
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      {!allStudentsSelectedInSelector && (
      <div className="border-b border-slate-100 p-5 sm:p-6">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
          <div>
            <h3 className="text-sm font-semibold text-slate-900">
              Bulk challan upload
            </h3>
            <p className="mt-1 max-w-2xl text-xs leading-5 text-slate-500">
              Select students in alphabetical Name order, then assign files in
              that same displayed order. Review every pair before uploading.
            </p>
          </div>
          <p className="shrink-0 rounded-lg bg-slate-50 px-3 py-2 text-xs font-medium text-slate-600">
            {selectedBulkStudents.length} students · {assignedBulkFileCount}{' '}
            files
          </p>
        </div>

        {students.length === 0 ? (
          <p className="mt-4 rounded-xl bg-slate-50 px-4 py-3 text-sm text-slate-500">
            Import student records before using bulk upload.
          </p>
        ) : (
          <>
            <div className="mt-4 overflow-hidden rounded-xl border border-slate-200">
              <label className="flex cursor-pointer items-center gap-3 border-b border-slate-100 bg-slate-50 px-3.5 py-3 text-sm font-medium text-slate-700">
                <input
                  checked={allBulkStudentsSelected}
                  className="size-4 rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
                  disabled={bulkUploading || uploading || loading}
                  onChange={toggleAllBulkStudents}
                  type="checkbox"
                />
                Select all students
                <span className="ml-auto text-xs font-normal text-slate-500">
                  Alphabetical Name order
                </span>
              </label>
              <div className="max-h-56 divide-y divide-slate-100 overflow-y-auto">
                {orderedStudents.map((student) => (
                  <label
                    className="flex cursor-pointer items-start gap-3 px-3.5 py-2.5 text-sm hover:bg-slate-50"
                    key={student.id}
                  >
                    <input
                      checked={selectedBulkStudentIds.has(student.id)}
                      className="mt-0.5 size-4 rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
                      disabled={bulkUploading || uploading || loading}
                      onChange={() => toggleBulkStudent(student.id)}
                      type="checkbox"
                    />
                    <span className="min-w-0">
                      <span className="block truncate font-medium text-slate-800">
                        {studentName(student)}
                      </span>
                      <span className="mt-0.5 block text-xs text-slate-500">
                        Row {student.original_row_number}
                        {studentRollNumber(student)
                          ? ` · Roll ${studentRollNumber(student)}`
                          : ''}
                      </span>
                    </span>
                  </label>
                ))}
              </div>
            </div>

            <div className="mt-4 flex flex-wrap gap-2">
              <label
                className={`inline-flex cursor-pointer items-center rounded-xl border border-slate-200 px-3.5 py-2.5 text-sm font-semibold text-slate-700 transition hover:bg-slate-50 ${selectedBulkStudents.length === 0 || bulkUploading || uploading || loading ? 'pointer-events-none opacity-50' : ''}`}
              >
                Choose multiple local files
                <input
                  accept=".pdf,.jpg,.jpeg,.png,application/pdf,image/jpeg,image/png"
                  className="sr-only"
                  disabled={
                    selectedBulkStudents.length === 0 ||
                    bulkUploading ||
                    uploading ||
                    loading
                  }
                  multiple
                  onChange={handleBulkFileChange}
                  type="file"
                />
              </label>
              {bulkAssignments.length > 0 && !bulkUploading && !uploading && (
                <button
                  className="rounded-xl px-3 py-2.5 text-sm font-medium text-slate-500 hover:bg-slate-50 hover:text-slate-700"
                  onClick={resetBulkAssignments}
                  type="button"
                >
                  Clear assignments
                </button>
              )}
            </div>
            <p className="mt-2 text-xs leading-5 text-slate-500">
              Supported files: PDF, JPG, JPEG, PNG.
            </p>

            {selectedBulkStudents.length > 0 && (
              <div className="mt-4">
                <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                  <h4 className="text-xs font-semibold uppercase tracking-wide text-slate-500">
                    Assignment preview
                  </h4>
                  <span
                    className={`text-xs font-medium ${assignedBulkFileCount === selectedBulkStudents.length && unassignedBulkFiles.length === 0 ? 'text-emerald-700' : 'text-amber-700'}`}
                  >
                    {assignedBulkFileCount} files for {selectedBulkStudents.length}{' '}
                    students
                  </span>
                </div>
                <div className="overflow-hidden rounded-xl border border-slate-200">
                  <ol className="divide-y divide-slate-100">
                    {selectedBulkStudents.map((student, index) => {
                      const assignment = bulkAssignments[index] ?? null
                      const fileIssue = assignment
                        ? getBulkFileIssue(assignment)
                        : null
                      const result = bulkResults.find(
                        (item) => item.studentId === student.id,
                      )
                      const replacementInputId = `bulk-replace-${student.id}`
                      return (
                        <li
                          className="grid gap-3 p-3 sm:grid-cols-[2rem_minmax(0,1fr)_minmax(0,1fr)_auto] sm:items-center"
                          key={student.id}
                        >
                          <span className="flex size-7 items-center justify-center rounded-full bg-slate-100 text-xs font-semibold text-slate-600">
                            {index + 1}
                          </span>
                          <div className="min-w-0">
                            <p className="truncate text-sm font-medium text-slate-800">
                              {studentName(student)}
                            </p>
                            <p className="mt-0.5 truncate text-xs text-slate-500">
                              Row {student.original_row_number}
                              {studentRollNumber(student)
                                ? ` · Roll ${studentRollNumber(student)}`
                                : ''}
                            </p>
                          </div>
                          <div className="min-w-0">
                            {assignment ? (
                              <>
                                <p
                                  className="truncate text-sm text-slate-700"
                                  title={getBulkFileName(assignment)}
                                >
                                  {getBulkFileName(assignment)}
                                </p>
                                <p className="mt-0.5 text-xs text-slate-500">
                                  Local file
                                  {fileIssue ? (
                                    <span className="text-rose-600">
                                      {' '}
                                      · {fileIssue}
                                    </span>
                                  ) : null}
                                </p>
                              </>
                            ) : (
                              <p className="text-sm text-amber-700">
                                No file assigned
                              </p>
                            )}
                            {result && (
                              <p
                                className={`mt-1 text-xs ${result.status === 'failed' ? 'text-rose-700' : result.status === 'success' ? 'text-emerald-700' : 'text-indigo-700'}`}
                                role={result.status === 'failed' ? 'alert' : 'status'}
                              >
                                {result.message}
                              </p>
                            )}
                          </div>
                          <div className="flex items-center gap-2 sm:justify-end">
                            <label
                              className={`cursor-pointer rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs font-semibold text-slate-600 hover:bg-slate-50 ${bulkUploading || uploading ? 'pointer-events-none opacity-50' : ''}`}
                              htmlFor={replacementInputId}
                            >
                              Replace
                            </label>
                            <input
                              accept=".pdf,.jpg,.jpeg,.png,application/pdf,image/jpeg,image/png"
                              className="sr-only"
                              disabled={bulkUploading || uploading}
                              id={replacementInputId}
                              onChange={(event) => {
                                const file =
                                  event.currentTarget.files?.[0] ?? null
                                event.currentTarget.value = ''
                                if (file) {
                                  replaceBulkAssignment(index, file)
                                }
                              }}
                              type="file"
                            />
                            {assignment && (
                              <button
                                className="rounded-lg px-2 py-1.5 text-xs font-medium text-rose-600 hover:bg-rose-50 disabled:opacity-50"
                                disabled={bulkUploading || uploading}
                                onClick={() =>
                                  replaceBulkAssignment(index, null)
                                }
                                type="button"
                              >
                                Remove
                              </button>
                            )}
                          </div>
                        </li>
                      )
                    })}
                  </ol>
                </div>

                {unassignedBulkFiles.length > 0 && (
                  <div className="mt-3 rounded-xl border border-amber-200 bg-amber-50 p-3">
                    <p className="text-xs font-semibold text-amber-900">
                      Unassigned files — remove extras or adjust selection
                    </p>
                    <ul className="mt-2 space-y-1.5">
                      {unassignedBulkFiles.map((file, index) => (
                        <li
                          className="flex items-center justify-between gap-3 text-xs text-amber-900"
                          key={`${getBulkFileName(file)}-${index}`}
                        >
                          <span className="truncate">
                            {getBulkFileName(file)}
                          </span>
                          <button
                            className="shrink-0 rounded px-2 py-1 font-semibold hover:bg-amber-100 disabled:opacity-50"
                            disabled={bulkUploading || uploading}
                            onClick={() => removeUnassignedBulkFile(index)}
                            type="button"
                          >
                            Remove
                          </button>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}

                {hasDuplicateBulkFiles && (
                  <p className="mt-3 text-sm text-rose-700" role="alert">
                    A selected file is assigned more than once. Assign a unique
                    file to each student.
                  </p>
                )}
                {bulkError && (
                  <div
                    className="mt-3 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-700"
                    role="alert"
                  >
                    {bulkError}
                  </div>
                )}
                {bulkMessage && (
                  <div
                    className="mt-3 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800"
                    role="status"
                  >
                    {bulkMessage}
                  </div>
                )}
                {bulkUploading && (
                  <div
                    aria-live="polite"
                    className="mt-3 text-xs font-medium text-indigo-700"
                  >
                    Uploading record {Math.min(bulkProgress.finished + 1, bulkProgress.total)} of{' '}
                    {bulkProgress.total}…
                  </div>
                )}

                <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
                  <p className="text-xs text-slate-500">
                    Files are matched to students in the displayed order.
                    Every upload starts in Pending review.
                  </p>
                  <button
                    className="inline-flex h-10 items-center justify-center gap-2 rounded-xl bg-indigo-600 px-4 text-sm font-semibold text-white transition hover:bg-indigo-700 disabled:cursor-not-allowed disabled:opacity-50"
                    disabled={
                      !bulkAssignmentsReady ||
                      bulkUploading ||
                      uploading ||
                      loading ||
                      assignedBulkFileCount !== selectedBulkStudents.length
                    }
                    onClick={() => void handleBulkUpload()}
                    type="button"
                  >
                    {bulkUploading && (
                      <span className="size-4 animate-spin rounded-full border-2 border-white/40 border-t-white" />
                    )}
                    {bulkUploading
                      ? 'Uploading…'
                      : `Confirm and upload ${selectedBulkStudents.length} challan${selectedBulkStudents.length === 1 ? '' : 's'}`}
                  </button>
                </div>
              </div>
            )}
          </>
        )}
      </div>
      )}

      <div className="p-5 sm:p-6">
        <div className="mb-4 flex flex-wrap items-end justify-between gap-3">
          <div>
            <h3 className="text-sm font-semibold text-slate-900">
              Challan review queue
            </h3>
            <p className="mt-1 text-xs text-slate-500">
              {records.length.toLocaleString()} private challan
              {records.length === 1 ? '' : 's'} for this dataset
            </p>
          </div>
        </div>

        {error && (
          <div
            className="mb-4 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-700"
            role="alert"
          >
            {error}
          </div>
        )}

        {loading ? (
          <div className="flex items-center justify-center gap-3 py-12 text-sm text-slate-500">
            <span className="size-5 animate-spin rounded-full border-2 border-indigo-200 border-t-indigo-600" />
            Loading challan records…
          </div>
        ) : records.length === 0 ? (
          <div className="rounded-xl border border-dashed border-slate-200 px-4 py-10 text-center">
            <p className="text-sm font-medium text-slate-700">
              No private challans uploaded yet
            </p>
            <p className="mt-1 text-xs leading-5 text-slate-500">
              Choose a student and upload a PDF or image above. A new challan
              starts in Pending status.
            </p>
          </div>
        ) : (
          <>
            <div className="overflow-x-auto">
              <table className="w-full min-w-[980px] border-collapse text-left text-sm">
                <thead>
                  <tr className="bg-slate-50">
                    <th className="border-b border-slate-100 px-3 py-3 text-xs font-semibold uppercase tracking-wide text-slate-500">
                      Student record
                    </th>
                    <th className="border-b border-slate-100 px-3 py-3 text-xs font-semibold uppercase tracking-wide text-slate-500">
                      Challan file
                    </th>
                    <th className="border-b border-slate-100 px-3 py-3 text-xs font-semibold uppercase tracking-wide text-slate-500">
                      Uploaded
                    </th>
                    <th className="border-b border-slate-100 px-3 py-3 text-xs font-semibold uppercase tracking-wide text-slate-500">
                      Status
                    </th>
                    <th className="min-w-80 border-b border-slate-100 px-3 py-3 text-xs font-semibold uppercase tracking-wide text-slate-500">
                      Review
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {visibleRecords.map((record) => {
                    const student = students.find(
                      (item) => item.id === record.student_id,
                    )
                    const importedReferences = student
                      ? challanSourceColumns
                          .map((column) => ({
                            column,
                            value: cellText(student.data[column]).trim(),
                          }))
                          .filter((item) => item.value)
                      : []

                    return (
                      <tr className="align-top hover:bg-slate-50/60" key={record.id}>
                        <td className="max-w-64 px-3 py-3">
                          <p className="truncate font-medium text-slate-800">
                            {student
                              ? studentLabel(student)
                              : `Student ${record.student_id}`}
                          </p>
                          {importedReferences.map(({ column, value }) => (
                            <p
                              className="mt-1 max-w-64 truncate text-xs text-slate-500"
                              key={column}
                              title={`${column}: ${value}`}
                            >
                              {column}:{' '}
                              {isHttpUrl(value) ? (
                                <a
                                  className="text-indigo-600 underline"
                                  href={new URL(value).href}
                                  rel="noreferrer noopener"
                                  target="_blank"
                                >
                                  {value}
                                </a>
                              ) : (
                                value
                              )}
                            </p>
                          ))}
                        </td>
                        <td className="max-w-56 px-3 py-3">
                          <button
                            className="block max-w-56 truncate text-left font-medium text-indigo-600 hover:text-indigo-800 hover:underline"
                            onClick={() => void openPreview(record)}
                            type="button"
                          >
                            {record.original_filename}
                          </button>
                          {record.review_notes && (
                            <p className="mt-1 max-w-56 text-xs text-rose-600">
                              Reason: {record.review_notes}
                            </p>
                          )}
                        </td>
                        <td className="whitespace-nowrap px-3 py-3 text-xs text-slate-600">
                          {formatDate(record.created_at)}
                        </td>
                        <td className="px-3 py-3">
                          <span
                            className={`inline-flex rounded-full px-2.5 py-1 text-xs font-medium ${statusStyle(record.verification_status)}`}
                          >
                            {statusLabel(record.verification_status)}
                          </span>
                          {record.reviewed_at && (
                            <p className="mt-1 text-[11px] text-slate-400">
                              Reviewed {formatDate(record.reviewed_at)}
                            </p>
                          )}
                        </td>
                        <td className="px-3 py-3">
                          <label className="block">
                            <span className="sr-only">
                              Rejection reason for {record.original_filename}
                            </span>
                            <input
                              className="h-9 w-full rounded-lg border border-slate-200 px-2.5 text-xs outline-none placeholder:text-slate-400 focus:border-indigo-500"
                              disabled={reviewingId === record.id}
                              onChange={(event) =>
                                setReviewNotes((current) => ({
                                  ...current,
                                  [record.id]: event.target.value,
                                }))
                              }
                              placeholder={
                                record.review_notes || 'Reason if rejecting'
                              }
                              value={reviewNotes[record.id] ?? ''}
                            />
                          </label>
                          <div className="mt-2 flex flex-wrap gap-1.5">
                            <button
                              className="rounded-lg bg-emerald-50 px-2.5 py-1.5 text-xs font-semibold text-emerald-700 hover:bg-emerald-100 disabled:opacity-50"
                              disabled={reviewingId === record.id}
                              onClick={() =>
                                void updateStatus(record, 'accepted')
                              }
                              type="button"
                            >
                              Accept
                            </button>
                            <button
                              className="rounded-lg bg-rose-50 px-2.5 py-1.5 text-xs font-semibold text-rose-700 hover:bg-rose-100 disabled:opacity-50"
                              disabled={
                                reviewingId === record.id ||
                                !(reviewNotes[record.id]?.trim() ||
                                  record.review_notes?.trim())
                              }
                              onClick={() =>
                                void updateStatus(record, 'rejected')
                              }
                              type="button"
                            >
                              Reject
                            </button>
                            {record.verification_status !== 'pending' && (
                              <button
                                className="rounded-lg bg-slate-100 px-2.5 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-200 disabled:opacity-50"
                                disabled={reviewingId === record.id}
                                onClick={() =>
                                  void updateStatus(record, 'pending')
                                }
                                type="button"
                              >
                                Mark pending
                              </button>
                            )}
                          </div>
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>

            {records.length > RECORDS_PER_PAGE && (
              <div className="mt-4 flex items-center justify-between border-t border-slate-100 pt-4">
                <p className="text-xs text-slate-500">
                  Showing {(page - 1) * RECORDS_PER_PAGE + 1}–
                  {Math.min(page * RECORDS_PER_PAGE, records.length)} of{' '}
                  {records.length}
                </p>
                <div className="flex items-center gap-2">
                  <button
                    className="rounded-lg border border-slate-200 px-3 py-1.5 text-sm text-slate-600 hover:bg-slate-50 disabled:opacity-40"
                    disabled={page <= 1}
                    onClick={() => setPage((current) => current - 1)}
                    type="button"
                  >
                    Previous
                  </button>
                  <span className="text-xs text-slate-500">
                    {page} / {pageCount}
                  </span>
                  <button
                    className="rounded-lg border border-slate-200 px-3 py-1.5 text-sm text-slate-600 hover:bg-slate-50 disabled:opacity-40"
                    disabled={page >= pageCount}
                    onClick={() => setPage((current) => current + 1)}
                    type="button"
                  >
                    Next
                  </button>
                </div>
              </div>
            )}
          </>
        )}
      </div>

      {previewRecord && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/70 p-3 sm:p-8"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) setPreviewRecord(null)
          }}
          role="presentation"
        >
          <div
            aria-labelledby="challan-preview-title"
            aria-modal="true"
            className="flex max-h-[92vh] w-full max-w-5xl flex-col overflow-hidden rounded-2xl bg-white shadow-2xl"
            role="dialog"
          >
            <div className="flex items-center justify-between gap-4 border-b border-slate-100 px-4 py-3 sm:px-5">
              <div className="min-w-0">
                <h3
                  className="truncate text-sm font-semibold text-slate-900"
                  id="challan-preview-title"
                >
                  {previewRecord.original_filename}
                </h3>
                <p className="mt-0.5 text-xs text-slate-500">
                  Private, temporary preview
                </p>
              </div>
              <button
                aria-label="Close preview"
                className="flex size-9 shrink-0 items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100 hover:text-slate-800"
                onClick={() => setPreviewRecord(null)}
                type="button"
              >
                <svg aria-hidden="true" fill="none" viewBox="0 0 24 24" className="size-5">
                  <path
                    d="m6 6 12 12M18 6 6 18"
                    stroke="currentColor"
                    strokeLinecap="round"
                    strokeWidth="1.8"
                  />
                </svg>
              </button>
            </div>
            <div className="flex min-h-[50vh] flex-1 items-center justify-center overflow-auto bg-slate-100 p-3">
              {previewLoading ? (
                <div className="flex items-center gap-3 text-sm text-slate-600">
                  <span className="size-5 animate-spin rounded-full border-2 border-indigo-200 border-t-indigo-600" />
                  Creating secure preview…
                </div>
              ) : previewError ? (
                <p className="max-w-md rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-700">
                  {previewError}
                </p>
              ) : previewUrl && isPdfPreview ? (
                <iframe
                  className="h-[75vh] w-full rounded-lg bg-white"
                  src={previewUrl}
                  title={`PDF preview: ${previewRecord.original_filename}`}
                />
              ) : previewUrl ? (
                <img
                  alt={`Challan ${previewRecord.original_filename}`}
                  className="max-h-[75vh] max-w-full rounded-lg object-contain shadow-sm"
                  src={previewUrl}
                />
              ) : null}
            </div>
          </div>
        </div>
      )}
    </section>
  )
}

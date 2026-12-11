import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type DragEvent,
} from 'react'
import { useAuth } from '../auth/AuthContext'
import { ChallanVerificationWorkspace } from './ChallanVerificationWorkspace'
import type {
  ParsedStudentFile,
  ParsedStudentRow,
  StudentCell,
} from '../lib/studentFileParser'
import { sortStudentsByName } from '../lib/studentOrdering'
import { supabase } from '../lib/supabase'

interface StudentDataset {
  id: string
  owner_user_id: string
  name: string
  original_filename: string
  file_type: string
  columns_metadata: string[]
  total_student_count: number
  created_at: string
}

interface StudentRecord {
  id: string
  owner_user_id: string
  dataset_id: string
  original_row_number: number
  data: Record<string, StudentCell>
}

const STUDENTS_PER_PAGE = 10
const INSERT_BATCH_SIZE = 250
const FETCH_BATCH_SIZE = 1000

function messageFromFailure(failure: unknown) {
  return failure instanceof Error
    ? failure.message
    : 'Something went wrong. Please try again.'
}

function fileNameWithoutExtension(filename: string) {
  return filename.replace(/\.[^.]+$/, '')
}

function UploadIcon() {
  return (
    <svg aria-hidden="true" fill="none" viewBox="0 0 24 24" className="size-6">
      <path
        d="M12 16V4m0 0L7.5 8.5M12 4l4.5 4.5M5 14.5v4A1.5 1.5 0 006.5 20h11a1.5 1.5 0 001.5-1.5v-4"
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="1.7"
      />
    </svg>
  )
}

export function StudentDataWorkspace() {
  const { session } = useAuth()
  const userId = session?.user.id
  const fileInputRef = useRef<HTMLInputElement>(null)
  const [datasets, setDatasets] = useState<StudentDataset[]>([])
  const [activeDatasetId, setActiveDatasetId] = useState('')
  const [students, setStudents] = useState<StudentRecord[]>([])
  const [loadingDatasets, setLoadingDatasets] = useState(true)
  const [loadingStudents, setLoadingStudents] = useState(false)
  const [workspaceError, setWorkspaceError] = useState('')
  const [search, setSearch] = useState('')
  const [page, setPage] = useState(1)
  const [deletingStudentId, setDeletingStudentId] = useState('')
  const [uploading, setUploading] = useState(false)
  const [uploadProgress, setUploadProgress] = useState(0)
  const [uploadStep, setUploadStep] = useState('')
  const [uploadError, setUploadError] = useState('')
  const [uploadSuccess, setUploadSuccess] = useState('')
  const [selectedFile, setSelectedFile] = useState<File | null>(null)
  const [parsedFile, setParsedFile] = useState<ParsedStudentFile | null>(null)
  const [datasetName, setDatasetName] = useState('')
  const [duplicateExists, setDuplicateExists] = useState(false)
  const [allowDuplicate, setAllowDuplicate] = useState(false)
  const [parsing, setParsing] = useState(false)
  const [dragging, setDragging] = useState(false)

  useEffect(() => {
    let active = true
    setLoadingDatasets(true)
    setWorkspaceError('')

    async function loadDatasets() {
      if (!userId) {
        setDatasets([])
        setActiveDatasetId('')
        setLoadingDatasets(false)
        return
      }

      try {
        const { data, error } = await supabase
          .from('student_datasets')
          .select(
            'id, owner_user_id, name, original_filename, file_type, columns_metadata, total_student_count, created_at',
          )
          .eq('owner_user_id', userId)
          .order('created_at', { ascending: false })

        if (error) throw new Error(error.message)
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
        setActiveDatasetId((current) =>
          current && nextDatasets.some((dataset) => dataset.id === current)
            ? current
            : nextDatasets[0]?.id ?? '',
        )
      } catch (failure) {
        if (active) setWorkspaceError(messageFromFailure(failure))
      } finally {
        if (active) setLoadingDatasets(false)
      }
    }

    void loadDatasets()
    return () => {
      active = false
    }
  }, [userId])

  useEffect(() => {
    let active = true
    setPage(1)
    setSearch('')

    async function loadStudents() {
      if (!userId || !activeDatasetId) {
        setStudents([])
        setLoadingStudents(false)
        return
      }

      setLoadingStudents(true)
      setWorkspaceError('')
      try {
        const allStudents: StudentRecord[] = []
        let offset = 0

        while (active) {
          const { data, error } = await supabase
            .from('students')
            .select('id, owner_user_id, dataset_id, original_row_number, data')
            .eq('owner_user_id', userId)
            .eq('dataset_id', activeDatasetId)
            .order('original_row_number', { ascending: true })
            .range(offset, offset + FETCH_BATCH_SIZE - 1)

          if (error) throw new Error(error.message)
          const batch = data ?? []
          allStudents.push(...batch)
          if (batch.length < FETCH_BATCH_SIZE) break
          offset += FETCH_BATCH_SIZE
        }

        if (active) setStudents(allStudents)
      } catch (failure) {
        if (active) {
          setStudents([])
          setWorkspaceError(messageFromFailure(failure))
        }
      } finally {
        if (active) setLoadingStudents(false)
      }
    }

    void loadStudents()
    return () => {
      active = false
    }
  }, [activeDatasetId, userId])

  const selectedDataset = datasets.find(
    (dataset) => dataset.id === activeDatasetId,
  )
  const columns = selectedDataset?.columns_metadata ?? []
  const alphabetizedStudents = useMemo(
    () => sortStudentsByName(students),
    [students],
  )
  const filteredStudents = useMemo(() => {
    const query = search.trim().toLocaleLowerCase()
    if (!query) return alphabetizedStudents
    return alphabetizedStudents.filter((student) =>
      Object.values(student.data).some((value) =>
        String(value ?? '')
          .toLocaleLowerCase()
          .includes(query),
      ),
    )
  }, [alphabetizedStudents, search])
  const pageCount = Math.max(
    1,
    Math.ceil(filteredStudents.length / STUDENTS_PER_PAGE),
  )
  const visibleStudents = filteredStudents.slice(
    (page - 1) * STUDENTS_PER_PAGE,
    page * STUDENTS_PER_PAGE,
  )

  useEffect(() => {
    if (page > pageCount) setPage(pageCount)
  }, [page, pageCount])

  function resetUploadMessages() {
    setUploadError('')
    setUploadSuccess('')
  }

  async function handleFile(file: File | undefined) {
    if (!file) return
    resetUploadMessages()
    setSelectedFile(file)
    setParsedFile(null)
    setDuplicateExists(false)
    setAllowDuplicate(false)
    setParsing(true)

    try {
      const { parseStudentFile } = await import('../lib/studentFileParser')
      const parsed = await parseStudentFile(file)
      if (!userId) throw new Error('Please sign in again before uploading.')

      const { data: matchingDatasets, error } = await supabase
        .from('student_datasets')
        .select('id')
        .eq('owner_user_id', userId)
        .eq('original_filename', file.name)
        .limit(1)

      if (error) throw new Error(error.message)
      setParsedFile(parsed)
      setDatasetName(fileNameWithoutExtension(file.name))
      setDuplicateExists((matchingDatasets?.length ?? 0) > 0)
    } catch (failure) {
      setUploadError(messageFromFailure(failure))
      setSelectedFile(null)
    } finally {
      setParsing(false)
    }
  }

  function handleFileInput(event: ChangeEvent<HTMLInputElement>) {
    const file = event.currentTarget.files?.[0]
    event.currentTarget.value = ''
    void handleFile(file)
  }

  function handleDrop(event: DragEvent<HTMLDivElement>) {
    event.preventDefault()
    setDragging(false)
    void handleFile(event.dataTransfer.files[0])
  }

  async function handleImport() {
    if (!selectedFile || !parsedFile || !userId) return
    if (!datasetName.trim()) {
      setUploadError('Enter a name for this dataset.')
      return
    }

    setUploading(true)
    setUploadProgress(5)
    setUploadStep('Creating your dataset')
    setUploadError('')
    setUploadSuccess('')
    let createdDatasetId: string | null = null

    try {
      const { data: dataset, error: datasetError } = await supabase
        .from('student_datasets')
        .insert({
          owner_user_id: userId,
          name: datasetName.trim(),
          original_filename: selectedFile.name,
          file_type: parsedFile.fileType,
          columns_metadata: parsedFile.columns,
          total_student_count: 0,
        })
        .select(
          'id, owner_user_id, name, original_filename, file_type, columns_metadata, total_student_count, created_at',
        )
        .single()

      if (datasetError) throw new Error(datasetError.message)
      createdDatasetId = dataset.id
      const totalBatches = Math.ceil(parsedFile.rows.length / INSERT_BATCH_SIZE)

      for (let batchIndex = 0; batchIndex < totalBatches; batchIndex += 1) {
        const start = batchIndex * INSERT_BATCH_SIZE
        const batch = parsedFile.rows.slice(
          start,
          start + INSERT_BATCH_SIZE,
        )
        setUploadStep(
          `Saving records ${Math.min(start + batch.length, parsedFile.rows.length).toLocaleString()} of ${parsedFile.rows.length.toLocaleString()}`,
        )

        const { error: studentsError } = await supabase.from('students').insert(
          batch.map((student: ParsedStudentRow) => ({
            owner_user_id: userId,
            dataset_id: createdDatasetId,
            original_row_number: student.originalRowNumber,
            data: student.data,
          })),
        )
        if (studentsError) throw new Error(studentsError.message)
        setUploadProgress(
          10 + Math.round(((batchIndex + 1) / Math.max(totalBatches, 1)) * 80),
        )
      }

      setUploadStep('Finalizing dataset')
      const { error: countError } = await supabase
        .from('student_datasets')
        .update({ total_student_count: parsedFile.rows.length })
        .eq('id', createdDatasetId)
        .eq('owner_user_id', userId)

      if (countError) throw new Error(countError.message)

      const newDataset: StudentDataset = {
        ...dataset,
        columns_metadata: parsedFile.columns,
        total_student_count: parsedFile.rows.length,
      }
      setDatasets((current) => [
        newDataset,
        ...current.filter((item) => item.id !== newDataset.id),
      ])
      setActiveDatasetId(newDataset.id)
      setUploadProgress(100)
      setUploadSuccess(
        `${parsedFile.rows.length.toLocaleString()} student records imported from ${selectedFile.name}.`,
      )
      setSelectedFile(null)
      setParsedFile(null)
      setDatasetName('')
      setDuplicateExists(false)
      setAllowDuplicate(false)
    } catch (failure) {
      const importError = messageFromFailure(failure)
      if (createdDatasetId) {
        setUploadStep('Cleaning up incomplete import')
        try {
          const { error: cleanupError } = await supabase
            .from('student_datasets')
            .delete()
            .eq('id', createdDatasetId)
            .eq('owner_user_id', userId)

          if (cleanupError) throw new Error(cleanupError.message)
          setUploadError(`${importError} The incomplete import was removed.`)
        } catch (cleanupFailure) {
          setUploadError(
            `${importError} Cleanup also failed: ${messageFromFailure(cleanupFailure)}. The incomplete dataset may remain (ID: ${createdDatasetId}).`,
          )
        }
      } else {
        setUploadError(importError)
      }
      setUploadProgress(0)
    } finally {
      setUploading(false)
      setUploadStep('')
    }
  }

  async function handleDeleteStudent(student: StudentRecord) {
    if (!userId || !selectedDataset) return
    const confirmed = window.confirm(
      'Delete this student record? This action cannot be undone.',
    )
    if (!confirmed) return

    setDeletingStudentId(student.id)
    setWorkspaceError('')
    try {
      const { data: linkedChallans, error: challanQueryError } =
        await supabase
          .from('challans')
          .select('storage_path')
          .eq('owner_user_id', userId)
          .eq('student_id', student.id)

      if (challanQueryError) throw new Error(challanQueryError.message)
      const challanPaths = (linkedChallans ?? []).map(
        (challan) => challan.storage_path,
      )

      const { error: deleteError } = await supabase
        .from('students')
        .delete()
        .eq('id', student.id)
        .eq('owner_user_id', userId)
        .eq('dataset_id', selectedDataset.id)
        .select('id')
        .single()

      if (deleteError) throw new Error(deleteError.message)

      const nextCount = Math.max(students.length - 1, 0)
      setStudents((current) =>
        current.filter((record) => record.id !== student.id),
      )
      const warnings: string[] = []
      try {
        const { error: updateError } = await supabase
          .from('student_datasets')
          .update({ total_student_count: nextCount })
          .eq('id', selectedDataset.id)
          .eq('owner_user_id', userId)

        if (updateError) throw new Error(updateError.message)
        setDatasets((current) =>
          current.map((dataset) =>
            dataset.id === selectedDataset.id
              ? { ...dataset, total_student_count: nextCount }
              : dataset,
          ),
        )
      } catch (failure) {
        warnings.push(
          `The dataset count could not be updated: ${messageFromFailure(failure)}`,
        )
      }

      if (challanPaths.length > 0) {
        try {
          const { error: storageError } = await supabase.storage
            .from('challans')
            .remove(challanPaths)
          if (storageError) throw new Error(storageError.message)
        } catch (failure) {
          warnings.push(
            `The student was deleted, but their private challan files could not be removed: ${messageFromFailure(failure)}`,
          )
        }
      }

      if (warnings.length > 0) {
        setWorkspaceError(`Student record deleted. ${warnings.join(' ')}`)
      }
    } catch (failure) {
      setWorkspaceError(messageFromFailure(failure))
    } finally {
      setDeletingStudentId('')
    }
  }

  function clearSelectedFile() {
    setSelectedFile(null)
    setParsedFile(null)
    setDatasetName('')
    setDuplicateExists(false)
    setAllowDuplicate(false)
    resetUploadMessages()
  }

  return (
    <div className="mx-auto max-w-7xl px-5 py-9 sm:px-8 sm:py-12">
      <div className="mb-8">
        <p className="text-sm font-semibold text-indigo-600">Student data</p>
        <h1 className="mt-2 text-3xl font-semibold tracking-tight text-slate-950">
          Your datasets
        </h1>
        <p className="mt-2 max-w-2xl text-sm leading-6 text-slate-600">
          Import a spreadsheet and manage your student records. Every column is
          detected from your file and stored as flexible data.
        </p>
      </div>

      <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm sm:p-7">
        <div className="mb-5">
          <h2 className="text-base font-semibold text-slate-950">Import a file</h2>
          <p className="mt-1 text-sm text-slate-500">
            CSV, XLS, and XLSX files are supported.
          </p>
        </div>

        <input
          accept=".csv,.xls,.xlsx,text/csv,application/vnd.ms-excel,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
          className="hidden"
          onChange={handleFileInput}
          ref={fileInputRef}
          type="file"
        />
        {!selectedFile && (
          <div
            className={`rounded-2xl border-2 border-dashed px-5 py-9 text-center transition ${
              dragging
                ? 'border-indigo-500 bg-indigo-50'
                : 'border-slate-200 bg-slate-50/70 hover:border-indigo-300'
            }`}
            onDragEnter={(event) => {
              event.preventDefault()
              setDragging(true)
            }}
            onDragLeave={(event) => {
              event.preventDefault()
              setDragging(false)
            }}
            onDragOver={(event) => event.preventDefault()}
            onDrop={handleDrop}
          >
            <div className="mx-auto flex size-12 items-center justify-center rounded-xl bg-indigo-50 text-indigo-600">
              <UploadIcon />
            </div>
            <p className="mt-4 text-sm font-medium text-slate-800">
              Drop your file here, or{' '}
              <button
                className="font-semibold text-indigo-600 hover:text-indigo-700"
                onClick={() => fileInputRef.current?.click()}
                type="button"
              >
                browse
              </button>
            </p>
            <p className="mt-1.5 text-xs text-slate-500">
              Excel or CSV · Header row is detected automatically
            </p>
          </div>
        )}

        {parsing && (
          <div className="mt-4 flex items-center gap-3 rounded-xl bg-slate-50 px-4 py-3 text-sm text-slate-600">
            <span className="size-4 animate-spin rounded-full border-2 border-indigo-200 border-t-indigo-600" />
            Reading and checking your file…
          </div>
        )}

        {selectedFile && parsedFile && (
          <div className="mt-2 rounded-xl border border-slate-200 bg-slate-50/70 p-4 sm:p-5">
            <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-start">
              <div className="min-w-0">
                <p className="truncate text-sm font-semibold text-slate-900">
                  {selectedFile.name}
                </p>
                <p className="mt-1 text-xs text-slate-500">
                  Worksheet: {parsedFile.sheetName}
                </p>
              </div>
              {!uploading && (
                <button
                  className="shrink-0 text-sm font-medium text-slate-500 hover:text-slate-800"
                  onClick={clearSelectedFile}
                  type="button"
                >
                  Choose another file
                </button>
              )}
            </div>

            <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-3">
              <div className="rounded-xl border border-slate-200 bg-white px-3.5 py-3">
                <p className="text-xs text-slate-500">Student records</p>
                <p className="mt-1 text-lg font-semibold text-slate-900">
                  {parsedFile.rows.length.toLocaleString()}
                </p>
              </div>
              <div className="rounded-xl border border-slate-200 bg-white px-3.5 py-3">
                <p className="text-xs text-slate-500">Detected columns</p>
                <p className="mt-1 text-lg font-semibold text-slate-900">
                  {parsedFile.columns.length}
                </p>
              </div>
              <div className="col-span-2 rounded-xl border border-slate-200 bg-white px-3.5 py-3 sm:col-span-1">
                <p className="text-xs text-slate-500">File type</p>
                <p className="mt-1 text-lg font-semibold uppercase text-slate-900">
                  {parsedFile.fileType}
                </p>
              </div>
            </div>

            <label className="mt-4 block">
              <span className="mb-2 block text-sm font-medium text-slate-700">
                Dataset name
              </span>
              <input
                className="h-11 w-full rounded-xl border border-slate-200 bg-white px-3.5 text-sm outline-none focus:border-indigo-500 focus:ring-4 focus:ring-indigo-500/10 sm:max-w-md"
                maxLength={120}
                onChange={(event) => setDatasetName(event.target.value)}
                value={datasetName}
              />
            </label>

            {duplicateExists && (
              <label className="mt-4 flex cursor-pointer items-start gap-3 rounded-xl border border-amber-200 bg-amber-50 p-3.5 text-sm leading-5 text-amber-900">
                <input
                  checked={allowDuplicate}
                  className="mt-0.5 size-4 accent-amber-600"
                  onChange={(event) => setAllowDuplicate(event.target.checked)}
                  type="checkbox"
                />
                <span>
                  A dataset with this filename already exists. Import this file
                  again anyway.
                </span>
              </label>
            )}

            {uploading && (
              <div className="mt-5" aria-live="polite">
                <div className="mb-2 flex justify-between gap-4 text-xs text-slate-600">
                  <span>{uploadStep}</span>
                  <span>{uploadProgress}%</span>
                </div>
                <div
                  aria-label="Upload progress"
                  aria-valuemax={100}
                  aria-valuemin={0}
                  aria-valuenow={uploadProgress}
                  className="h-2 overflow-hidden rounded-full bg-slate-200"
                  role="progressbar"
                >
                  <div
                    className="h-full rounded-full bg-indigo-600 transition-all"
                    style={{ width: `${uploadProgress}%` }}
                  />
                </div>
              </div>
            )}

            <button
              className="mt-5 flex h-11 w-full items-center justify-center gap-2 rounded-xl bg-indigo-600 px-4 text-sm font-semibold text-white transition hover:bg-indigo-700 disabled:cursor-not-allowed disabled:opacity-60 sm:w-auto sm:min-w-44"
              disabled={
                uploading ||
                parsing ||
                !datasetName.trim() ||
                (duplicateExists && !allowDuplicate)
              }
              onClick={() => void handleImport()}
              type="button"
            >
              {uploading && (
                <span className="size-4 animate-spin rounded-full border-2 border-white/40 border-t-white" />
              )}
              {uploading ? 'Importing…' : 'Import dataset'}
            </button>
          </div>
        )}

        {uploadError && (
          <div
            className="mt-4 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm leading-5 text-rose-700"
            role="alert"
          >
            {uploadError}
          </div>
        )}
        {uploadSuccess && (
          <div
            className="mt-4 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm leading-5 text-emerald-800"
            role="status"
          >
            {uploadSuccess}
          </div>
        )}
      </section>

      <section className="mt-8 rounded-2xl border border-slate-200 bg-white shadow-sm">
        <div className="flex flex-col gap-4 border-b border-slate-100 p-5 sm:flex-row sm:items-end sm:justify-between sm:p-6">
          <div>
            <h2 className="text-base font-semibold text-slate-950">
              Student records
            </h2>
            <p className="mt-1 text-sm text-slate-500">
              {selectedDataset
                ? `${students.length.toLocaleString()} imported records`
                : 'Select or import a dataset to view its records'}
            </p>
          </div>
          <div className="flex flex-col gap-3 sm:flex-row">
            <label className="sr-only" htmlFor="dataset-select">
              Choose dataset
            </label>
            <select
              className="h-10 min-w-48 rounded-lg border border-slate-200 bg-white px-3 text-sm text-slate-700 outline-none focus:border-indigo-500"
              disabled={loadingDatasets || datasets.length === 0}
              id="dataset-select"
              onChange={(event) => {
                setStudents([])
                setActiveDatasetId(event.target.value)
              }}
              value={activeDatasetId}
            >
              {datasets.length === 0 ? (
                <option value="">No datasets yet</option>
              ) : (
                datasets.map((dataset) => (
                  <option key={dataset.id} value={dataset.id}>
                    {dataset.name}
                  </option>
                ))
              )}
            </select>
            <label className="relative block">
              <span className="sr-only">Search student records</span>
              <svg
                aria-hidden="true"
                className="absolute left-3 top-1/2 size-4 -translate-y-1/2 text-slate-400"
                fill="none"
                viewBox="0 0 24 24"
              >
                <circle cx="11" cy="11" r="6.5" stroke="currentColor" strokeWidth="1.7" />
                <path d="m16 16 4 4" stroke="currentColor" strokeLinecap="round" strokeWidth="1.7" />
              </svg>
              <input
                className="h-10 w-full rounded-lg border border-slate-200 pl-9 pr-3 text-sm outline-none placeholder:text-slate-400 focus:border-indigo-500 sm:w-56"
                disabled={!selectedDataset || loadingStudents}
                onChange={(event) => {
                  setSearch(event.target.value)
                  setPage(1)
                }}
                placeholder="Search all columns"
                value={search}
              />
            </label>
          </div>
        </div>

        {workspaceError && (
          <div
            className="mx-5 mt-4 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-700 sm:mx-6"
            role="alert"
          >
            {workspaceError}
          </div>
        )}

        {loadingDatasets || loadingStudents ? (
          <div className="flex items-center justify-center gap-3 px-5 py-16 text-sm text-slate-500">
            <span className="size-5 animate-spin rounded-full border-2 border-indigo-200 border-t-indigo-600" />
            Loading your records…
          </div>
        ) : !selectedDataset ? (
          <div className="px-5 py-14 text-center">
            <p className="text-sm font-medium text-slate-700">No dataset selected</p>
            <p className="mt-1 text-sm text-slate-500">
              Import a spreadsheet above to get started.
            </p>
          </div>
        ) : columns.length === 0 ? (
          <div className="px-5 py-14 text-center">
            <p className="text-sm font-medium text-slate-700">
              This dataset has no column metadata
            </p>
          </div>
        ) : filteredStudents.length === 0 ? (
          <div className="px-5 py-14 text-center">
            <p className="text-sm font-medium text-slate-700">
              {students.length === 0 ? 'No student records in this dataset' : 'No matching records'}
            </p>
            <p className="mt-1 text-sm text-slate-500">
              {students.length === 0
                ? 'Import another file or select a different dataset.'
                : 'Try a different search term.'}
            </p>
          </div>
        ) : (
          <>
            <div className="max-w-full overflow-x-auto">
              <table className="w-full min-w-max border-collapse text-left text-sm">
                <thead>
                  <tr className="bg-slate-50/80">
                    <th className="sticky left-0 z-10 border-b border-slate-100 bg-slate-50 px-4 py-3 text-xs font-semibold uppercase tracking-wide text-slate-500">
                      Row
                    </th>
                    {columns.map((column) => (
                      <th
                        className="max-w-64 border-b border-slate-100 px-4 py-3 text-xs font-semibold uppercase tracking-wide text-slate-500"
                        key={column}
                      >
                        {column}
                      </th>
                    ))}
                    <th className="sticky right-0 z-10 border-b border-slate-100 bg-slate-50 px-4 py-3 text-right text-xs font-semibold uppercase tracking-wide text-slate-500">
                      Action
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {visibleStudents.map((student) => (
                    <tr className="group hover:bg-indigo-50/30" key={student.id}>
                      <td className="sticky left-0 bg-white px-4 py-3 font-mono text-xs text-slate-400 group-hover:bg-indigo-50/30">
                        {student.original_row_number}
                      </td>
                      {columns.map((column) => {
                        const value = student.data[column]
                        const displayValue =
                          value == null || value === ''
                            ? '—'
                            : typeof value === 'string'
                              ? value
                              : JSON.stringify(value)
                        return (
                          <td
                            className="max-w-64 truncate px-4 py-3 text-slate-700"
                            key={column}
                            title={displayValue}
                          >
                            {displayValue}
                          </td>
                        )
                      })}
                      <td className="sticky right-0 bg-white px-4 py-3 text-right group-hover:bg-indigo-50/30">
                        <button
                          className="rounded-md px-2.5 py-1.5 text-xs font-medium text-rose-600 hover:bg-rose-50 disabled:opacity-50"
                          disabled={deletingStudentId === student.id}
                          onClick={() => void handleDeleteStudent(student)}
                          type="button"
                        >
                          {deletingStudentId === student.id ? 'Deleting…' : 'Delete'}
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div className="flex flex-col gap-3 border-t border-slate-100 px-5 py-4 sm:flex-row sm:items-center sm:justify-between">
              <p className="text-xs text-slate-500">
                Showing {(page - 1) * STUDENTS_PER_PAGE + 1}–
                {Math.min(page * STUDENTS_PER_PAGE, filteredStudents.length)} of{' '}
                {filteredStudents.length.toLocaleString()}
                {search.trim() ? ' matching records' : ' records'}
              </p>
              <div className="flex items-center gap-2">
                <button
                  className="rounded-lg border border-slate-200 px-3 py-1.5 text-sm text-slate-600 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-40"
                  disabled={page <= 1}
                  onClick={() => setPage((current) => current - 1)}
                  type="button"
                >
                  Previous
                </button>
                <span className="min-w-16 text-center text-xs text-slate-500">
                  Page {page} of {pageCount}
                </span>
                <button
                  className="rounded-lg border border-slate-200 px-3 py-1.5 text-sm text-slate-600 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-40"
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
      </section>
      {selectedDataset && userId && (
        <ChallanVerificationWorkspace
          dataset={selectedDataset}
          ownerUserId={userId}
          students={students}
        />
      )}
    </div>
  )
}

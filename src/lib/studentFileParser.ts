import * as XLSX from '@e965/xlsx'

export type StudentCell = string | number | boolean | null

export interface ParsedStudentRow {
  originalRowNumber: number
  data: Record<string, StudentCell>
}

export interface ParsedStudentFile {
  columns: string[]
  rows: ParsedStudentRow[]
  fileType: 'csv' | 'xls' | 'xlsx'
  sheetName: string
}

function isBlankRow(row: unknown[]) {
  return row.every(
    (value) => value == null || (typeof value === 'string' && !value.trim()),
  )
}

function normalizeCell(value: unknown): StudentCell {
  if (value == null || value === '') return null
  if (value instanceof Date) return value.toISOString()
  if (typeof value === 'string' || typeof value === 'boolean') return value
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : String(value)
  }
  return JSON.stringify(value)
}

function createUniqueHeaders(header: unknown[], width: number) {
  const used = new Set<string>()
  return Array.from({ length: width }, (_, index) => {
    const raw = header[index]
    const base =
      raw == null || String(raw).trim() === ''
        ? `Column ${index + 1}`
        : String(raw).trim()
    let name = base
    let suffix = 2
    while (used.has(name)) {
      name = `${base} (${suffix})`
      suffix += 1
    }
    used.add(name)
    return name
  })
}

export async function parseStudentFile(file: File): Promise<ParsedStudentFile> {
  const extension = file.name.split('.').pop()?.toLowerCase()
  if (extension !== 'csv' && extension !== 'xls' && extension !== 'xlsx') {
    throw new Error('Choose a CSV, XLS, or XLSX file.')
  }
  if (file.size === 0) {
    throw new Error('This file is empty. Choose a file containing a header row.')
  }

  const workbook = XLSX.read(await file.arrayBuffer(), {
    type: 'array',
    cellDates: true,
  })
  const sheetName = workbook.SheetNames[0]
  if (!sheetName) {
    throw new Error('No worksheet was found in this file.')
  }

  const worksheet = workbook.Sheets[sheetName]
  if (!worksheet) {
    throw new Error('The first worksheet could not be read.')
  }
  const matrix = XLSX.utils.sheet_to_json<unknown[]>(worksheet, {
    header: 1,
    raw: true,
    defval: null,
    blankrows: true,
  })
  const headerRowIndex = matrix.findIndex((row) => !isBlankRow(row))
  if (headerRowIndex < 0) {
    throw new Error('No column headers were found in this file.')
  }

  const headerRow = matrix[headerRowIndex] ?? []
  const width = Math.max(
    headerRow.length,
    ...matrix.slice(headerRowIndex + 1).map((row) => row.length),
  )
  if (width === 0) {
    throw new Error('No column headers were found in this file.')
  }

  const columns = createUniqueHeaders(headerRow, width)
  const startRow = worksheet['!ref']
    ? XLSX.utils.decode_range(worksheet['!ref']).s.r
    : 0
  const rows = matrix
    .slice(headerRowIndex + 1)
    .flatMap((row, index) => {
      if (isBlankRow(row)) return []
      const data = Object.fromEntries(
        columns.map((column, columnIndex) => [
          column,
          normalizeCell(row[columnIndex]),
        ]),
      )
      return [
        {
          originalRowNumber: startRow + headerRowIndex + index + 2,
          data,
        },
      ]
    })

  return {
    columns,
    rows,
    fileType: extension,
    sheetName,
  }
}

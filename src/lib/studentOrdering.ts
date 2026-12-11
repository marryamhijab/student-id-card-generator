import { compareNaturalNames } from './naturalSort'

interface StudentDisplayRecord {
  id?: string
  original_row_number: number
  data: Record<string, unknown>
}

const nameHeaders = new Set([
  'name',
  'student name',
  'full name',
  'student full name',
  'full student name',
  'name of student',
  'student s name',
  'student s full name',
])

function normalizedName(record: StudentDisplayRecord) {
  const entry = Object.entries(record.data).find(([header, value]) => {
    const normalizedHeader = header
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, ' ')
      .trim()
    return nameHeaders.has(normalizedHeader) && String(value ?? '').trim()
  })
  if (entry) return String(entry[1]).trim()

  const firstName = Object.entries(record.data).find(([header, value]) => {
    const normalizedHeader = header
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, ' ')
      .trim()
    return (
      ['first name', 'given name'].includes(normalizedHeader) &&
      String(value ?? '').trim()
    )
  })?.[1]
  const lastName = Object.entries(record.data).find(([header, value]) => {
    const normalizedHeader = header
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, ' ')
      .trim()
    return (
      ['last name', 'family name', 'surname'].includes(normalizedHeader) &&
      String(value ?? '').trim()
    )
  })?.[1]
  return [firstName, lastName]
    .map((value) => String(value ?? '').trim())
    .filter(Boolean)
    .join(' ')
}

export function getStudentDisplayName(student: StudentDisplayRecord) {
  return normalizedName(student) || `Student row ${student.original_row_number}`
}

export function sortStudentsByName<T extends StudentDisplayRecord>(
  students: readonly T[],
) {
  return [...students].sort((left, right) => {
    const byName = compareNaturalNames(
      getStudentDisplayName(left),
      getStudentDisplayName(right),
    )
    if (byName) return byName
    const byOriginalRow =
      left.original_row_number - right.original_row_number
    if (byOriginalRow) return byOriginalRow
    return (left.id ?? '').localeCompare(right.id ?? '')
  })
}

import QRCode from 'qrcode'

function displayValue(value: unknown) {
  if (value == null || value === '') return ''
  if (typeof value === 'string') return value
  if (typeof value === 'number' || typeof value === 'boolean') {
    return String(value)
  }
  return JSON.stringify(value) ?? String(value)
}

export function createStudentQrDataUrl(
  columns: string[],
  studentData: Record<string, unknown>,
) {
  const selectedValues = Object.fromEntries(
    columns.map((column) => [column, displayValue(studentData[column])]),
  )
  return QRCode.toDataURL(JSON.stringify(selectedValues), {
    errorCorrectionLevel: 'M',
    margin: 1,
    width: 256,
  })
}

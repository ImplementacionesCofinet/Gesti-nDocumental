import ExcelJS from "exceljs"

export const xlsxMimeType = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"

type Report = {
  title: string
  details: string[]
  headers: string[]
  rows: (string | number)[][]
  moneyColumns?: number[]
}

export async function createReportWorkbook(report: Report): Promise<Uint8Array<ArrayBuffer>> {
  const workbook = new ExcelJS.Workbook()
  const sheet = workbook.addWorksheet("Informe")
  const columnCount = report.headers.length
  sheet.addRow([report.title])
  sheet.mergeCells(1, 1, 1, columnCount)
  sheet.getRow(1).font = { bold: true, size: 16, color: { argb: "FFFFFFFF" } }
  sheet.getRow(1).fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF0D2833" } }
  for (const detail of report.details) {
    const row = sheet.addRow([detail])
    sheet.mergeCells(row.number, 1, row.number, columnCount)
    row.font = { color: { argb: "FF36525A" } }
  }
  const headerRow = sheet.addRow(report.headers)
  headerRow.font = { bold: true, color: { argb: "FFFFFFFF" } }
  headerRow.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF147C70" } }
  headerRow.alignment = { vertical: "middle", wrapText: true }
  for (const values of report.rows) {
    const row = sheet.addRow(values)
    row.alignment = { vertical: "top", wrapText: true }
    for (const column of report.moneyColumns ?? []) {
      row.getCell(column).numFmt = '"$" #,##0'
    }
  }
  sheet.columns.forEach((column, index) => {
    const heading = report.headers[index] ?? ""
    column.width = heading === "CUFE/CUDE" ? 36 : Math.min(32, Math.max(15, heading.length + 4))
  })
  sheet.views = [{ state: "frozen", ySplit: headerRow.number }]
  sheet.autoFilter = {
    from: { row: headerRow.number, column: 1 },
    to: { row: headerRow.number, column: columnCount },
  }
  return new Uint8Array(await workbook.xlsx.writeBuffer())
}

export async function downloadReportWorkbook(report: Report, filename: string) {
  const bytes = await createReportWorkbook(report)
  const blob = new Blob([bytes], { type: xlsxMimeType })
  const url = URL.createObjectURL(blob)
  try {
    const anchor = document.createElement("a")
    anchor.href = url
    anchor.download = filename
    anchor.click()
  } finally {
    URL.revokeObjectURL(url)
  }
}

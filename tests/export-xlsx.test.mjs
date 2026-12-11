import assert from "node:assert/strict"
import test from "node:test"
import ExcelJS from "exceljs"
import { createReportWorkbook, xlsxMimeType } from "../lib/export-xlsx.ts"

test("genera un XLSX legible con identificadores de texto y valores numéricos", async () => {
  const bytes = await createReportWorkbook({
    title: "Informe",
    details: ["Listado de prueba"],
    headers: ["NIT", "CUFE", "Total"],
    rows: [["001234567", "000abc", 1500]],
    moneyColumns: [3],
  })
  assert.equal(xlsxMimeType, "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")
  assert.deepEqual([...bytes.slice(0, 4)], [0x50, 0x4b, 0x03, 0x04])

  const workbook = new ExcelJS.Workbook()
  await workbook.xlsx.load(bytes)
  const sheet = workbook.getWorksheet("Informe")
  assert.equal(sheet.getCell("A4").value, "001234567")
  assert.equal(sheet.getCell("B4").value, "000abc")
  assert.equal(sheet.getCell("C4").value, 1500)
  assert.equal(sheet.getCell("C4").numFmt, '"$" #,##0')
})

import assert from "node:assert/strict"
import test from "node:test"
import ExcelJS from "exceljs"
import { createReportWorkbook, xlsxMimeType } from "../lib/export-xlsx.ts"
import { invoiceReportTotals, invoiceValueHeaders } from "../lib/invoice-report.ts"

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

test("relación separa valores y conserva totales numéricos con netos faltantes", async () => {
  const headers = ["Factura", ...invoiceValueHeaders]
  const invoices = [{ amount: 100, netAmount: 0 }, { amount: 200 }, { amount: 300, netAmount: 50 }]
  const totals = invoiceReportTotals(headers, invoices)
  const bytes = await createReportWorkbook({
    title: "Relación",
    details: [],
    headers,
    rows: [
      ["A", 100, 0],
      ["B", 200, "Sin valor neto registrado"],
      ["C", 300, 50],
      totals.row,
    ],
    moneyColumns: totals.moneyColumns,
  })
  const workbook = new ExcelJS.Workbook()
  await workbook.xlsx.load(bytes)
  const sheet = workbook.getWorksheet("Informe")
  assert.equal(sheet.getCell("B2").value, "Valor de la factura")
  assert.equal(sheet.getCell("C2").value, "Valor neto a pagar")
  assert.equal(sheet.getCell("C3").value, 0)
  assert.equal(sheet.getCell("C4").value, "Sin valor neto registrado")
  assert.match(sheet.getCell("A6").value, /incompleto: 1/)
  assert.equal(sheet.getCell("B6").value, 600)
  assert.equal(sheet.getCell("C6").value, 50)
})

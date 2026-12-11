import assert from "node:assert/strict"
import { mock, test } from "node:test"
import ExcelJS from "exceljs"

const writtenEvents = []
mock.module(new URL("../lib/api-auth.ts", import.meta.url), {
  namedExports: { requireApiUser: async () => ({ email: "radicador@example.test", name: "Radicador", role: "Radicador" }) },
})
mock.module(new URL("../db/index.ts", import.meta.url), {
  namedExports: {
    getDb: () => ({
      select: () => ({ from: () => ({ where: () => ({ orderBy: async () => [] }) }) }),
      insert: () => ({ values: async (values) => writtenEvents.push(...values) }),
    }),
  },
})
const { POST } = await import("../app/api/dian/conciliate/route.ts")

test("reporte omite todas las respuestas y conserva notas y equivalentes como radicables", async () => {
  const workbook = new ExcelJS.Workbook()
  const sheet = workbook.addWorksheet("DIAN")
  sheet.addRow(["Tipo de documento", "CUFE/CUDE", "Folio", "Prefijo", "NIT Emisor", "Nombre Emisor", "NIT Receptor", "Nombre Receptor", "Total"])
  for (let i = 0; i < 53; i++) sheet.addRow(["Application response", `RESP${i}`, String(i), "AR", "1094728686", "Proveedor", "901373083", "Receptor", 1])
  sheet.addRow(["Nota crédito", "NOTA1", "123", "NC", "1094728686", "Proveedor", "901373083", "Receptor", 10])
  sheet.addRow(["Documento equivalente", "EQUIV1", "456", "", "900.123.456-1", "Proveedor", "901373083", "Receptor", 20])
  const bytes = await workbook.xlsx.writeBuffer()
  const form = new FormData()
  form.set("file", new File([bytes], "reporte.xlsx"))
  const response = await POST(new Request("http://localhost/api/dian/conciliate", { method: "POST", body: form }))
  const result = await response.json()
  assert.equal(response.status, 200)
  assert.equal(result.omittedResponses.length, 53)
  assert.equal(result.missingDocuments, 2)
  assert.deepEqual(result.missing.map((row) => row.documentType), ["Nota crédito", "Documento equivalente"])
  assert.deepEqual(result.missing.map((row) => row.supplierNit), ["1094728686", "900123456"])
  assert.equal(writtenEvents.length, 0)
})

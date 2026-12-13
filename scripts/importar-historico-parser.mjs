import ExcelJS from "exceljs"

const requiredColumns = [
  "Folio", "Fra Abr", "Fecha Emision", "Fecha Recepción", "NIT", "TERCEROS",
  "Total", "Area", "Nombre aprobador", "ESTADO", "Cbte", "OBSERVACIONES",
]

function headerKey(value) {
  return value.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toUpperCase().replace(/[^A-Z0-9]/g, "")
}

export function normalizeIdentity(value) {
  return String(value ?? "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toUpperCase().replace(/[^A-Z0-9]/g, "")
}

export function normalizeNit(value) {
  return String(value ?? "").trim().replace(/[.\s]/g, "").replace(/-\d$/, "")
}

function cellValue(cell) {
  const value = cell.value
  if (value == null) return ""
  if (value instanceof Date) return value.toISOString().slice(0, 10)
  if (typeof value === "object") {
    if ("error" in value) throw new Error(`Celda ${cell.address} contiene un error de Excel.`)
    if ("formula" in value || "sharedFormula" in value) {
      if (value.result == null) throw new Error(`La fórmula en ${cell.address} no tiene resultado guardado.`)
      return value.result instanceof Date ? value.result.toISOString().slice(0, 10) : String(value.result).trim()
    }
    if ("richText" in value) return value.richText.map((part) => part.text).join("").trim()
    if ("text" in value) return String(value.text).trim()
    throw new Error(`Tipo de celda no soportado en ${cell.address}.`)
  }
  if (typeof value === "number" && !Number.isSafeInteger(value) && Number.isInteger(value)) {
    throw new Error(`El número en ${cell.address} supera la precisión segura.`)
  }
  return String(value).trim()
}

export function parseReferences(original) {
  const value = String(original ?? "").trim()
  if (!value) return { original: "", references: [], unrecognized: "" }
  const references = []
  const remainder = value.replace(/\b(CP|CF|OE|NB)[\s-]*(\d+)\b(?:[\s-]*OK\b)?/gi, (_, rawPrefix, number) => {
    const prefix = rawPrefix.toUpperCase()
    references.push({
      normalized: `${prefix}-${number}`,
      kind: prefix === "CP" || prefix === "CF" ? "referencia" : "adicional",
    })
    return " "
  }).replace(/[\s,;/]+/g, " ").trim()
  return { original: value, references, unrecognized: remainder }
}

export function identityKey(row) {
  const nit = normalizeNit(row.nit)
  if (!/^\d+$/.test(nit)) return null
  if (row.folio) return `factura|${nit}|${normalizeIdentity(row.prefix)}|${normalizeIdentity(row.folio)}`
  if (!/^CUENTA\s+DE\s+COBRO\b/i.test(row.supplier) || !row.total || !Number.isFinite(Number(row.total))) return null
  return `cuenta|${nit}|${Number(row.total)}`
}

export function groupHistoricalRows(rows) {
  const grouped = new Map()
  const incomplete = []
  for (const row of rows) {
    if (row.empty || !row.nit || !row.state || !row.key) {
      incomplete.push(row)
      continue
    }
    const key = row.key.startsWith("cuenta|") && row.issueDate
      ? `${row.key}|${row.issueDate}`
      : row.key
    const items = grouped.get(key) ?? []
    items.push(row)
    grouped.set(key, items)
  }
  const groups = [...grouped].map(([key, entries]) => {
    const states = new Set(entries.map((entry) => entry.state))
    const areas = new Set(entries.map((entry) => normalizeIdentity(entry.area)).filter(Boolean))
    const observations = [...new Set(entries.map((entry) => entry.observation.trim()).filter((value) => value.length > 1))]
    return {
      key,
      entries,
      observations,
      conflict: states.size > 1 || areas.size > 1 || !["APROBADO", "PENDIENTE", "RECHAZADO"].includes(entries[0].state),
    }
  })
  return { groups, incomplete }
}

export async function readHistoricalWorkbook(path) {
  const workbook = new ExcelJS.Workbook()
  await workbook.xlsx.readFile(path)
  const sheet = workbook.getWorksheet("REPORTE DIAN DIC")
  if (!sheet) throw new Error("No existe la hoja REPORTE DIAN DIC.")
  const columns = new Map()
  sheet.getRow(1).eachCell({ includeEmpty: true }, (cell, index) => {
    const key = headerKey(cellValue(cell))
    if (!key) return
    if (columns.has(key)) throw new Error(`Encabezado duplicado: ${key}.`)
    columns.set(key, index)
  })
  for (const column of requiredColumns) {
    if (!columns.has(headerKey(column))) throw new Error(`Falta la columna ${column}.`)
  }
  const rows = []
  for (let number = 2; number <= sheet.rowCount; number++) {
    const source = sheet.getRow(number)
    const get = (column) => cellValue(source.getCell(columns.get(headerKey(column))))
    const row = {
      rowNumber: number,
      folio: get("Folio"), prefix: get("Fra Abr"),
      issueDate: get("Fecha Emision"), receivedAt: get("Fecha Recepción"),
      nit: get("NIT"), supplier: get("TERCEROS"), total: get("Total"), area: get("Area"),
      approver: get("Nombre aprobador"), state: get("ESTADO").toUpperCase(),
      cbte: get("Cbte"), observation: get("OBSERVACIONES"),
    }
    row.empty = Object.entries(row).every(([key, value]) => key === "rowNumber" || !value)
    row.references = parseReferences(row.cbte)
    row.key = identityKey(row)
    rows.push(row)
  }
  return { rows }
}

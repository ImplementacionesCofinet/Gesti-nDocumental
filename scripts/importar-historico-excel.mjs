import { createHash, randomUUID } from "node:crypto"
import { mkdir, readFile } from "node:fs/promises"
import ExcelJS from "exceljs"
import pg from "pg"
import { groupHistoricalRows, normalizeIdentity, normalizeNit, readHistoricalWorkbook } from "./importar-historico-parser.mjs"

const args = process.argv.slice(2).filter((arg) => arg !== "--")
const mode = args[0]
const sourcePath = args[1]
const revisionPath = args[2] === "--revision" ? args[3] : undefined
if (!["--dry-run", "--apply"].includes(mode) || !sourcePath ||
    (mode === "--dry-run" && args.length !== 2) ||
    (mode === "--apply" && (args.length !== 4 || !revisionPath))) {
  throw new Error("Uso: node scripts/importar-historico-excel.mjs --dry-run <excel> | --apply <excel> --revision <dry-run.xlsx>")
}
const apply = mode === "--apply"
if (apply && process.env.CONFIRMAR_PRODUCCION !== "si") throw new Error("Para aplicar se requiere CONFIRMAR_PRODUCCION=si.")
if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL no está configurada.")

const hash = (value) => createHash("sha256").update(value).digest("hex")
const sourceHash = hash(await readFile(sourcePath))
const { rows } = await readHistoricalWorkbook(sourcePath)
const { groups, incomplete } = groupHistoricalRows(rows)
const areaNames = [...new Set(rows.filter((row) => row.state && row.area).map((row) => row.area))].sort()

function excelDate(value) {
  if (!value) return null
  const text = String(value).trim()
  if (!/^\d{4}-\d{2}-\d{2}(?:[T ][\d:.]+(?:Z|[+-]\d{2}:?\d{2})?)?$/i.test(text)) return null
  const [year, month, day] = text.slice(0, 10).split("-").map(Number)
  const calendarDate = new Date(Date.UTC(year, month - 1, day))
  if (!Number.isFinite(calendarDate.getTime()) || calendarDate.toISOString().slice(0, 10) !== text.slice(0, 10)) return null
  const zoned = text.length === 10 ? `${text}T00:00:00-05:00`
    : /(?:Z|[+-]\d{2}:?\d{2})$/i.test(text) ? text : `${text.replace(" ", "T")}-05:00`
  const date = new Date(zoned)
  return Number.isFinite(date.getTime()) ? date.toISOString() : null
}

function eventActor(event) {
  return String(event.usuario_id || event.metadata?.actorName || "").trim().toLowerCase()
}

function historicalMovementByOther(invoice) {
  const history = JSON.parse(invoice.history)
  if (!Array.isArray(history) || history.some((entry) => typeof entry !== "string")) {
    throw new Error(`Historial inválido para ${invoice.id}.`)
  }
  return history.some((entry) => {
    const match = /^.+?\s*·\s*(.+?)\s*\(([^)]*)\)\s*·\s*(.+)$/.exec(entry)
    if (!match) return false
    const actor = match[1].trim().toLowerCase()
    return actor !== "juan pablo garcia villa" && actor !== "juan.garcia@cofinet.com.au" &&
      !["sistema", "recepción automática", "migración excel"].includes(actor) &&
      !/registrad[ao] manualmente/i.test(match[3]) &&
      /asignad[ao]|enviad[ao]|aprob|rechaz|devol|movid[ao]|traslad/i.test(match[3])
  })
}

function dateForGroup(group) {
  const values = group.entries.map((row) => excelDate(row.receivedAt || row.issueDate))
  return values.every(Boolean) ? values.sort()[0] : null
}

function invoiceKey(invoice) {
  return `factura|${normalizeNit(invoice.supplier_nit)}|${normalizeIdentity(invoice.prefix)}|${normalizeIdentity(invoice.folio)}`
}

function references(group) {
  const output = []
  for (const row of group.entries) {
    for (const ref of row.references.references) {
      const label = ref.kind === "referencia" ? "Referencia del Excel de aprobaciones" : "Documento adicional"
      output.push(`${label}: ${ref.normalized} (original: '${row.references.original}')`)
    }
    if (row.references.unrecognized) output.push(`Documento adicional no reconocido: ${row.references.original}`)
  }
  return [...new Set(output)]
}

function target(group) {
  const state = group.entries[0].state
  if (state === "APROBADO") return ["Contabilidad", "En revisión"]
  if (state === "RECHAZADO") return ["Rechazos DIAN manuales", "Por rechazar"]
  return group.observations.length ? ["Radicador", "Devuelta"] : ["Aprobador", "En revisión"]
}

const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL })
const client = await pool.connect()
try {
  await client.query(apply ? "BEGIN ISOLATION LEVEL SERIALIZABLE" : "BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY")
  const invoices = (await client.query(`
    SELECT i.* FROM invoice_records i
    WHERE CASE WHEN i.received_at ~ '^\\d{4}-\\d{2}-\\d{2}$'
      THEN i.received_at::date >= DATE '2026-12-01'
      ELSE i.received_at::timestamptz >= TIMESTAMPTZ '2026-12-01 00:00:00-05' END
    ORDER BY i.id ${apply ? "FOR UPDATE OF i" : ""}
  `)).rows
  const historical = (await client.query(`
    SELECT supplier_nit, prefix, folio, document_type, amount FROM invoice_records
    WHERE NOT CASE WHEN received_at ~ '^\\d{4}-\\d{2}-\\d{2}$'
      THEN received_at::date >= DATE '2026-12-01'
      ELSE received_at::timestamptz >= TIMESTAMPTZ '2026-12-01 00:00:00-05' END
  `)).rows
  const ids = invoices.map((invoice) => invoice.id)
  const events = (await client.query(`
    SELECT * FROM factura_eventos WHERE factura_id = ANY($1::text[]) ORDER BY factura_id, fecha_hora, id
  `, [ids])).rows
  const files = (await client.query(`
    SELECT id, invoice_id, filename FROM invoice_files WHERE invoice_id = ANY($1::text[]) ORDER BY invoice_id, id
  `, [ids])).rows
  const areas = (await client.query(`
    SELECT DISTINCT a.area FROM app_user_areas a JOIN app_users u ON u.email = a.user_email
    WHERE u.active AND u.roles @> '["Aprobador"]'::jsonb ORDER BY a.area
  `)).rows.map((row) => row.area)
  const indexed = (items, key) => {
    const map = new Map()
    for (const item of items) map.set(item[key], [...(map.get(item[key]) ?? []), item])
    return map
  }
  const eventsByInvoice = indexed(events, "factura_id")
  const filesByInvoice = indexed(files, "invoice_id")
  const snapshots = new Map(invoices.map((invoice) => [invoice.id,
    hash(JSON.stringify([invoice, eventsByInvoice.get(invoice.id) ?? [], filesByInvoice.get(invoice.id) ?? []]))]))

  const mapping = new Map()
  let reviewed = new Map()
  if (apply) {
    const book = new ExcelJS.Workbook()
    await book.xlsx.readFile(revisionPath)
    if (book.getWorksheet("Control")?.getCell("B1").value !== sourceHash) {
      throw new Error("El archivo fuente no coincide con el revisado en el dry-run.")
    }
    const mapSheet = book.getWorksheet("Mapeo áreas")
    const reviewedSheet = book.getWorksheet("Cruzadas")
    if (!mapSheet || !reviewedSheet) throw new Error("Faltan hojas del dry-run en el archivo revisado.")
    mapSheet.eachRow((row, number) => {
      if (number === 1) return
      const from = String(row.getCell(1).value ?? "").trim()
      const to = String(row.getCell(2).value ?? "").trim()
      const confirmed = String(row.getCell(3).value ?? "").trim().toUpperCase()
      if (!from || mapping.has(from) || confirmed !== "SI" || !areas.includes(to)) {
        throw new Error(`Mapeo inválido o sin confirmar para el área ${from}.`)
      }
      mapping.set(from, to)
    })
    if (mapping.size !== areaNames.length || areaNames.some((area) => !mapping.has(area))) {
      throw new Error("Debe confirmarse el mapeo de todas las áreas del Excel.")
    }
    reviewedSheet.eachRow((row, number) => {
      if (number === 1) return
      const key = String(row.getCell(1).value ?? "")
      const id = String(row.getCell(2).value ?? "")
      const snapshot = String(row.getCell(8).value ?? "")
      if (!key || !id || !snapshot || reviewed.has(key)) throw new Error("La hoja Cruzadas fue alterada o contiene duplicados.")
      reviewed.set(key, { id, snapshot })
    })
  } else {
    for (const area of areaNames) {
      const matches = areas.filter((candidate) => normalizeIdentity(candidate) === normalizeIdentity(area))
      mapping.set(area, matches.length === 1 ? matches[0] : "")
    }
  }

  const result = []
  const missing = []
  const conflicts = []
  const duplicates = []
  for (const group of groups) {
    const first = group.entries[0]
    if (group.entries.length > 1) duplicates.push([group.key, group.entries.map((row) => row.rowNumber).join(", "), group.observations.join("\n")])
    if (group.conflict) {
      conflicts.push([group.key, "Filas duplicadas con decisiones o áreas incompatibles"])
      continue
    }
    const date = dateForGroup(group)
    if (!date) {
      conflicts.push([group.key, "No hay fecha válida en todas las filas"])
      continue
    }
    if (group.entries.some((row) => row.receivedAt && excelDate(row.receivedAt) && excelDate(row.receivedAt) < "2026-12-01T05:00:00.000Z")) {
      conflicts.push([group.key, "Fecha de recepción del Excel anterior al corte"])
      continue
    }
    let candidates
    let historicalCandidates
    if (first.key.startsWith("cuenta|")) {
      const excelAmount = Number(first.total)
      const matchesAccount = (invoice) =>
        /cuenta\s+de\s+cobro/i.test(invoice.document_type) &&
        normalizeNit(invoice.supplier_nit) === normalizeNit(first.nit) &&
        Number.isSafeInteger(excelAmount) && /^-?\d+$/.test(String(invoice.amount)) &&
        BigInt(invoice.amount) === BigInt(excelAmount)
      candidates = invoices.filter(matchesAccount)
      historicalCandidates = historical.filter(matchesAccount)
    } else {
      candidates = invoices.filter((invoice) => invoiceKey(invoice) === first.key)
      historicalCandidates = historical.filter((invoice) => invoiceKey(invoice) === first.key)
    }
    if (historicalCandidates.length) {
      conflicts.push([group.key, "La identidad también coincide con una factura anterior al corte"])
      continue
    }
    if (!candidates.length) {
      missing.push([group.key, group.entries.map((row) => row.rowNumber).join(", ")])
      continue
    }
    if (candidates.length !== 1) {
      conflicts.push([group.key, first.key.startsWith("cuenta|")
        ? "Cuenta ambigua: fecha de emisión no disponible en la base; requiere revisión"
        : "Más de una factura coincide"])
      continue
    }
    const invoice = candidates[0]
    const invoiceEvents = eventsByInvoice.get(invoice.id) ?? []
    const [role, stage] = target(group)
    if (role === "Aprobador" && !group.entries.some((row) => row.area)) {
      conflicts.push([group.key, "Pendiente sin observación ni área"])
      continue
    }
    const migrated = invoiceEvents.filter((event) => event.origen === "migracion_excel")
    if (migrated.length) {
      const same = migrated.length === 1 && migrated[0].metadata?.sourceHash === sourceHash && migrated[0].metadata?.groupKey === group.key
      if (same) {
        conflicts.push([group.key, "Ya importada"])
      } else {
        conflicts.push([group.key, "La factura ya tiene otra migración Excel"])
      }
      continue
    }
    const otherMoved = historicalMovementByOther(invoice) || invoiceEvents.some((event) => {
      const actor = eventActor(event)
      return actor && actor !== "juan.garcia@cofinet.com.au" && actor !== "juan pablo garcia villa" &&
        !["sistema", "recepción automática", "migración excel"].includes(actor) &&
        event.tipo_evento !== "radicacion" && event.bandeja_origen && event.bandeja_destino &&
        event.bandeja_origen !== event.bandeja_destino
    })
    if (otherMoved && (invoice.current_role !== role || invoice.stage !== stage)) {
      conflicts.push([group.key, "Movimiento de otro usuario incompatible con Excel"])
      continue
    }
    const juanMoved = invoiceEvents.some((event) =>
      ["juan.garcia@cofinet.com.au", "juan pablo garcia villa"].includes(eventActor(event)) &&
      event.bandeja_origen && event.bandeja_destino && event.bandeja_origen !== event.bandeja_destino
    )
    if ((invoice.current_role !== "Radicador" || invoice.stage !== "Nueva") &&
        (invoice.current_role !== role || invoice.stage !== stage) && !juanMoved) {
      conflicts.push([group.key, "Movimiento incompatible sin autor identificable"])
      continue
    }
    if (role === "Contabilidad" && (invoice.workflow_state?.causationDocument || invoice.workflow_state?.causationDocumentFileId)) {
      conflicts.push([group.key, "Existe una causación o un PDF que no se puede sobrescribir"])
      continue
    }
    result.push({ group, invoice, role, stage, date })
  }
  const byId = indexed(result.map((entry) => ({ ...entry, invoiceId: entry.invoice.id })), "invoiceId")
  const collisions = new Set([...byId].filter(([, entries]) => entries.length > 1).map(([id]) => id))
  for (const entry of result.filter((item) => collisions.has(item.invoice.id))) {
    conflicts.push([entry.group.key, "Varias filas del Excel coinciden con la misma factura"])
  }
  const candidates = result.filter((item) => !collisions.has(item.invoice.id))

  if (apply) {
    for (const [key, previous] of reviewed) {
      if (previous.snapshot === snapshots.get(previous.id)) continue
      const alreadyImported = (eventsByInvoice.get(previous.id) ?? []).some((event) =>
        event.origen === "migracion_excel" && event.metadata?.sourceHash === sourceHash && event.metadata?.groupKey === key)
      if (!alreadyImported) throw new Error(`La factura ${previous.id} cambió desde el dry-run; genera otro reporte.`)
    }
    for (const item of candidates) {
      const previous = reviewed.get(item.group.key)
      if (!previous || previous.id !== item.invoice.id || previous.snapshot !== snapshots.get(item.invoice.id)) {
        throw new Error(`La factura ${item.invoice.id} o su cruce cambió desde el dry-run; genera otro reporte.`)
      }
    }
    for (const item of candidates) {
      const { group, invoice, role, stage, date } = item
      const excelArea = group.entries.find((row) => row.area)?.area
      const area = excelArea ? mapping.get(excelArea) : ""
      if (role === "Aprobador" && !area) throw new Error(`Falta área confirmada para ${group.key}.`)
      if (!invoice.workflow_state || typeof invoice.workflow_state !== "object" || Array.isArray(invoice.workflow_state)) {
        throw new Error(`Workflow inválido para ${invoice.id}.`)
      }
      const state = { ...invoice.workflow_state }
      if (state.comments != null && !Array.isArray(state.comments)) throw new Error(`Comentarios inválidos para ${invoice.id}.`)
      const comments = state.comments ?? []
      const messages = [...group.observations, ...references(group)]
      const author = group.entries.find((row) => row.approver)?.approver || "Migración Excel"
      state.comments = [...messages.map((text) => ({ id: randomUUID(), author, role: "Aprobador", text, date })), ...comments]
      state.stageEnteredAt = date
      state.lastMovement = `Migración Excel: ${group.entries[0].state}`
      if (role === "Aprobador") {
        state.approverArea = area
        state.approverAssignmentMode = "group"
      }
      if (role === "Contabilidad") {
        state.causationDocument = ""
        state.causationDocumentFileId = null
      }
      if (role === "Rechazos DIAN manuales") state.rejectionReason = group.observations.join("\n")
      if (role === "Radicador") state.internalReturnReason = group.observations.join("\n")
      const history = JSON.parse(invoice.history)
      if (!Array.isArray(history)) throw new Error(`Historial inválido para ${invoice.id}.`)
      history.unshift(`${date} · ${author} (Aprobador) · Migración Excel: ${group.entries[0].state}`)
      await client.query(`
        UPDATE invoice_records SET "current_role"=$2, stage=$3, assigned_to=NULL,
          area=$4, workflow_state=$5::jsonb, history=$6, updated_at=$7 WHERE id=$1
      `, [invoice.id, role, stage, area || invoice.area, JSON.stringify(state), JSON.stringify(history), new Date().toISOString()])
      await client.query(`
        INSERT INTO factura_eventos (factura_id, tipo_evento, estado_origen, bandeja_origen,
          estado_destino, bandeja_destino, area, rol, fecha_hora, motivo_comentario, origen, metadata)
        VALUES ($1,$2,$3,$4,$5,$6,$7,'Aprobador',$8,$9,'migracion_excel',$10::jsonb)
      `, [invoice.id, role === "Contabilidad" ? "aprobacion" : role === "Rechazos DIAN manuales" ? "rechazo" : role === "Radicador" ? "devolucion" : "asignacion",
        invoice.stage, invoice.current_role, stage, role, area || null, date, messages.join("\n") || null,
        JSON.stringify({ actorName: author, sourceHash, groupKey: group.key, rows: group.entries.map((row) => row.rowNumber) })])
    }
    await client.query("COMMIT")
    console.log(`Importadas: ${candidates.length}; omitidas o conflictos: ${conflicts.length}; sin factura: ${missing.length}.`)
  } else {
    const book = new ExcelJS.Workbook()
    book.addWorksheet("Control").addRows([["SHA256 del Excel fuente", sourceHash], ["Confirmación", "Escriba SI en cada fila de Mapeo áreas."]])
    const mapSheet = book.addWorksheet("Mapeo áreas")
    mapSheet.addRow(["Área Excel", "Área aplicativo propuesta", "Confirmada (SI)"])
    for (const area of areaNames) mapSheet.addRow([area, mapping.get(area), ""])
    const crossed = book.addWorksheet("Cruzadas")
    crossed.addRow(["Clave", "ID factura", "Filas Excel", "Estado Excel", "Destino", "Observaciones", "Referencias", "Huella BD"])
    for (const item of candidates) crossed.addRow([
      item.group.key, item.invoice.id, item.group.entries.map((row) => row.rowNumber).join(", "),
      item.group.entries[0].state, `${item.role} / ${item.stage}`, item.group.observations.join("\n"),
      references(item.group).join("\n"), snapshots.get(item.invoice.id),
    ])
    for (const [name, header, data] of [
      ["Sin factura", ["Clave", "Filas Excel"], missing],
      ["Duplicadas", ["Clave", "Filas Excel", "Observaciones"], duplicates],
      ["Conflictos", ["Clave", "Motivo"], conflicts],
      ["Incompletas", ["Fila Excel", "Motivo"], incomplete.map((row) => [row.rowNumber, row.empty ? "Vacía" : "Sin NIT, estado o identificador válido"])],
    ]) {
      const sheet = book.addWorksheet(name)
      sheet.addRow(header)
      sheet.addRows(data)
    }
    await mkdir("datos", { recursive: true })
    const path = `datos/importacion-historico-dry-run-${Date.now()}.xlsx`
    await book.xlsx.writeFile(path)
    await client.query("COMMIT")
    console.log(`Cruzadas: ${candidates.length}; conflictos: ${conflicts.length}; sin factura: ${missing.length}. Reporte: ${path}`)
  }
} catch (error) {
  await client.query("ROLLBACK")
  throw error
} finally {
  client.release()
  await pool.end()
}

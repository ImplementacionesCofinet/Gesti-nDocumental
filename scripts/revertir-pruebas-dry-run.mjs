import { createHash } from "node:crypto"
import { mkdir, open, readFile, unlink } from "node:fs/promises"
import ExcelJS from "exceljs"
import pg from "pg"
import { classifyInvoice } from "./revertir-pruebas-clasificacion.mjs"

const args = process.argv.slice(2).filter((arg) => arg !== "--")
const apply = args[0] === "--apply"
if (!(args.length === 0 || (args.length === 1 && args[0] === "--dry-run") ||
      (apply && args.length === 2 && args[1]))) {
  throw new Error("Uso: node scripts/revertir-pruebas-dry-run.mjs --dry-run | --apply <excel-revisado>")
}
if (apply && process.env.CONFIRMAR_PRODUCCION !== "si") throw new Error("Para aplicar se requiere CONFIRMAR_PRODUCCION=si.")
if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL no está configurada.")
const digest = (value) => createHash("sha256").update(JSON.stringify(value)).digest("hex")
const reportPath = "datos/limpieza-sharepoint-2026-12-13.xlsx"
const groupBy = (rows, key) => {
  const map = new Map()
  for (const row of rows) map.set(row[key], [...(map.get(row[key]) ?? []), row])
  return map
}

async function load(client, lock) {
  const invoices = (await client.query(`
    SELECT i.* FROM invoice_records i
    WHERE CASE WHEN i.received_at ~ '^\\d{4}-\\d{2}-\\d{2}$'
      THEN i.received_at::date >= DATE '2026-12-01'
      ELSE i.received_at::timestamptz >= TIMESTAMPTZ '2026-12-01 00:00:00-05' END
    ORDER BY i.id ${lock ? "FOR UPDATE OF i" : ""}
  `)).rows
  const ids = invoices.map((row) => row.id)
  const events = (await client.query("SELECT * FROM factura_eventos WHERE factura_id=ANY($1::text[]) ORDER BY factura_id, fecha_hora, id", [ids])).rows
  const files = (await client.query("SELECT * FROM invoice_files WHERE invoice_id=ANY($1::text[]) ORDER BY invoice_id, id", [ids])).rows
  const items = (await client.query("SELECT * FROM payment_batch_items ORDER BY batch_id, invoice_id")).rows
  const batches = (await client.query("SELECT * FROM payment_batches ORDER BY id")).rows
  const eventsById = groupBy(events, "factura_id")
  const filesById = groupBy(files, "invoice_id")
  const itemsById = groupBy(items, "invoice_id")
  const itemsByBatch = groupBy(items, "batch_id")
  const batchById = new Map(batches.map((batch) => [batch.id, batch]))
  const data = new Map()
  for (const invoice of invoices) {
    const invoiceEvents = eventsById.get(invoice.id) ?? []
    const invoiceFiles = filesById.get(invoice.id) ?? []
    const invoiceItems = itemsById.get(invoice.id) ?? []
    const batchData = invoiceItems.map((item) => [batchById.get(item.batch_id), itemsByBatch.get(item.batch_id)])
    data.set(invoice.id, {
      invoice, events: invoiceEvents, files: invoiceFiles,
      result: classifyInvoice(invoice, invoiceEvents, invoiceFiles),
      hash: digest([invoice, invoiceEvents, invoiceFiles, batchData]),
    })
  }
  return data
}

function resetWorkflow(invoice) {
  const state = { ...invoice.workflow_state }
  for (const key of [
    "approverArea", "approverAssignmentMode", "causationDocument", "causationDocumentFileId",
    "paymentBatchId", "paymentDate", "paymentApprovalStatus", "paymentApprovedByEmail", "paymentProof",
    "internalReturnReason", "accountingReturnReason", "treasuryReturnReason", "legalizationReturnReason",
    "rejectionReason", "rejectionCreditNote", "rejectionCertificate", "returnReasonCategory", "returnEvents",
    "legalizationDocument", "lastMovement",
  ]) delete state[key]
  state.comments = []
  state.stageEnteredAt = invoice.created_at
  state.workflowVisits = [{ role: "Radicador", user: "Sin asignar", startedAt: invoice.created_at }]
  return state
}

function resetHistory(invoice) {
  const history = typeof invoice.history === "string" ? JSON.parse(invoice.history) : invoice.history
  if (!Array.isArray(history) || history.some((entry) => typeof entry !== "string")) {
    throw new Error(`Historial inválido para ${invoice.id}.`)
  }
  return history.filter((entry) =>
    !/^.+?\s*·\s*.+?\s*\([^)]*\)\s*·/.test(entry) ||
    /·\s*Factura registrada manualmente\.\s*$/.test(entry)
  )
}

const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL })
const client = await pool.connect()
let createdReport = false
let commitAttempted = false
try {
  await client.query(apply ? "BEGIN ISOLATION LEVEL SERIALIZABLE" : "BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY")
  const data = await load(client, apply)
  if (!apply) {
    const book = new ExcelJS.Workbook()
    book.addWorksheet("Control").addRows([["Formato", "B1-v2"], ["Instrucción", "Edite clasificación y marque DESVINCULAR solo en archivos ajenos revisados."]])
    const sheet = book.addWorksheet("Clasificación")
    sheet.addRow(["Clasificación", "ID", "NIT", "Proveedor", "No. documento", "Estado actual", "Evidencia encontrada", "Estado al que volvería", "Archivos propios a desvincular", "Huella BD"])
    const otherSheet = book.addWorksheet("Archivos de otros usuarios")
    otherSheet.addRow(["ID factura", "No. documento", "Usuario", "Nombre", "Fecha", "Decisión", "ID archivo", "Ruta"])
    const commentsSheet = book.addWorksheet("Comentarios")
    commentsSheet.addRow(["ID factura", "No. documento", "Autor", "Rol", "Fecha", "Comentario"])
    const unknownSheet = book.addWorksheet("Archivos sin autor")
    unknownSheet.addRow(["ID factura", "No. documento", "ID archivo", "Nombre", "Ruta", "Acción"])
    for (const { invoice, result, hash } of data.values()) {
      sheet.addRow([result.classification, invoice.id, invoice.supplier_nit, invoice.supplier, invoice.number,
        `${invoice.current_role} / ${invoice.stage}`, result.evidence.join("\n"), result.destination,
        result.ownFiles.map(({ file }) => `${file.id}: ${file.object_key}`).join("\n"), hash])
      for (const { file, actor, date } of result.otherFiles) {
        otherSheet.addRow([invoice.id, invoice.number, actor, file.filename, date ? String(date) : "", "", file.id, file.object_key])
      }
      for (const file of result.unknownFiles) {
        unknownSheet.addRow([invoice.id, invoice.number, file.id, file.filename, file.object_key, "Revisión manual; no se desvincula"])
      }
      for (const comment of result.comments) {
        if (!comment || typeof comment !== "object" || Array.isArray(comment)) throw new Error(`Comentario inválido en ${invoice.id}.`)
        commentsSheet.addRow([invoice.id, invoice.number, comment.author ?? "", comment.role ?? "", comment.date ?? "", comment.text ?? ""])
      }
    }
    sheet.views = [{ state: "frozen", ySplit: 1 }]
    sheet.autoFilter = { from: "A1", to: "J1" }
    await mkdir("datos", { recursive: true })
    const path = `datos/reversion-pruebas-dry-run-${Date.now()}.xlsx`
    await book.xlsx.writeFile(path)
    await client.query("COMMIT")
    console.log(`Solo lectura: ${data.size} facturas. Reporte: ${path}.`)
  } else {
    const book = new ExcelJS.Workbook()
    await book.xlsx.readFile(args[1])
    if (book.getWorksheet("Control")?.getCell("B1").value !== "B1-v2") {
      throw new Error("El archivo no corresponde al nuevo dry-run B1; genera uno nuevamente.")
    }
    const sheet = book.getWorksheet("Clasificación")
    const otherSheet = book.getWorksheet("Archivos de otros usuarios")
    if (!sheet || !otherSheet || !book.getWorksheet("Comentarios")) throw new Error("Faltan hojas del dry-run.")
    const selected = []
    const seen = new Set()
    const reviewedHashes = new Map()
    sheet.eachRow((row, number) => {
      if (number === 1) return
      const classification = String(row.getCell(1).value ?? "").trim().toUpperCase()
      const id = String(row.getCell(2).value ?? "")
      const oldHash = String(row.getCell(10).value ?? "")
      if (!data.has(id) || seen.has(id) || !["REVERTIR", "REVISAR", "SIN CAMBIOS"].includes(classification)) {
        throw new Error("Clasificación inválida o IDs duplicados/desconocidos.")
      }
      seen.add(id)
      reviewedHashes.set(id, oldHash)
      if (classification === "REVERTIR") selected.push(id)
    })
    if (seen.size !== data.size) throw new Error("Faltan facturas en el Excel revisado; genera otro dry-run.")
    selected.sort()
    const selectedSet = new Set(selected)
    const allowedOther = new Map()
    for (const [id, item] of data) {
      for (const upload of item.result.otherFiles) allowedOther.set(upload.file.id, { id, ...upload })
    }
    const otherIds = []
    const seenOther = new Set()
    const otherRows = []
    otherSheet.eachRow((row, number) => {
      if (number === 1) return
      const invoiceId = String(row.getCell(1).value ?? "")
      const fileId = String(row.getCell(7).value ?? "")
      const decision = String(row.getCell(6).value ?? "").trim().toUpperCase()
      if (!fileId || seenOther.has(fileId) || !["", "DESVINCULAR"].includes(decision)) {
        throw new Error("Archivo ajeno o decisión inválida.")
      }
      seenOther.add(fileId)
      otherRows.push({ fileId, invoiceId })
      if (decision === "DESVINCULAR") {
        if (!selectedSet.has(invoiceId)) throw new Error(`Marca REVERTIR para la factura ${invoiceId} antes de desvincular su archivo.`)
        otherIds.push(fileId)
      }
    })
    otherIds.sort()
    const operationHash = digest([selected, otherIds])
    let alreadyApplied = false
    try {
      const previous = new ExcelJS.Workbook()
      await previous.xlsx.load(await readFile(reportPath))
      if (previous.getWorksheet("Control")?.getCell("B1").value !== operationHash) {
        throw new Error(`Ya existe ${reportPath}; consérvalo y renómbralo antes de otra operación.`)
      }
      const post = previous.getWorksheet("Huellas")
      if (!post) throw new Error("El reporte anterior no tiene huellas de verificación.")
      const expected = new Map()
      post.eachRow((row, number) => { if (number > 1) expected.set(String(row.getCell(1).value), String(row.getCell(2).value)) })
      if (expected.size !== selected.length || selected.some((id) => expected.get(id) !== data.get(id).hash)) {
        throw new Error("La base cambió desde la aplicación anterior; no se repite automáticamente.")
      }
      alreadyApplied = true
    } catch (error) {
      if (error.code !== "ENOENT") throw error
    }
    if (alreadyApplied) {
      await client.query("ROLLBACK")
      console.log("La revisión ya se aplicó; no se hicieron cambios.")
    } else {
      if (seenOther.size !== allowedOther.size ||
          otherRows.some(({ fileId, invoiceId }) => allowedOther.get(fileId)?.id !== invoiceId)) {
        throw new Error("La lista de archivos ajenos cambió o está incompleta; genera otro dry-run.")
      }
      for (const id of selected) {
        if (reviewedHashes.get(id) !== data.get(id).hash) throw new Error(`La factura ${id} cambió desde el dry-run.`)
      }
      const otherSet = new Set(otherIds)
      const toUnlink = selected.flatMap((id) => {
        const result = data.get(id).result
        return [...result.ownFiles, ...result.otherFiles.filter((entry) => otherSet.has(entry.file.id))]
          .map(({ file, actor }) => ({ ...file, actor }))
      })
      await client.query("SET LOCAL app.mantenimiento_eventos = 'on'")
      for (const id of selected) {
        const invoice = data.get(id).invoice
        await client.query(`
          UPDATE invoice_records SET "current_role"='Radicador', stage='Nueva', area='', assigned_to=NULL,
            cost_center='', workflow_state=$2::jsonb, history=$3, updated_at=$4 WHERE id=$1
        `, [id, JSON.stringify(resetWorkflow(invoice)), JSON.stringify(resetHistory(invoice)), new Date().toISOString()])
      }
      await client.query("DELETE FROM invoice_files WHERE id=ANY($1::text[]) AND invoice_id=ANY($2::text[])", [toUnlink.map((file) => file.id), selected])
      await client.query(`
        DELETE FROM factura_eventos WHERE factura_id=ANY($1::text[]) AND tipo_evento NOT IN (
          'radicacion','reporte_dian_cargado','documento_cargado','documento_reemplazado',
          'actualizacion_metadatos_xml','asignacion_consecutivo_cuenta_cobro'
        )
      `, [selected])
      const removedItems = await client.query("DELETE FROM payment_batch_items WHERE invoice_id=ANY($1::text[]) RETURNING batch_id", [selected])
      const batchIds = [...new Set(removedItems.rows.map((row) => row.batch_id))]
      await client.query(`
        DELETE FROM payment_batches b WHERE b.id=ANY($1::text[])
          AND NOT EXISTS (SELECT 1 FROM payment_batch_items i WHERE i.batch_id=b.id)
          AND NOT EXISTS (SELECT 1 FROM invoice_records i WHERE i.workflow_state->>'paymentBatchId'=b.id)
      `, [batchIds])
      const after = await load(client, false)
      const report = new ExcelJS.Workbook()
      report.addWorksheet("Control").addRows([["Operación", operationHash], ["Nota", "Solo registros desvinculados en PostgreSQL; SharePoint no fue modificado."]])
      const paths = report.addWorksheet("Rutas desvinculadas")
      paths.addRow(["Factura", "ID archivo", "Usuario", "Nombre", "Ruta / objectKey"])
      for (const file of toUnlink) paths.addRow([file.invoice_id, file.id, file.actor, file.filename, file.object_key])
      const comments = report.addWorksheet("Comentarios retirados")
      comments.addRow(["ID factura", "No. documento", "Autor", "Rol", "Fecha", "Comentario"])
      for (const id of selected) {
        const { invoice, result } = data.get(id)
        for (const comment of result.comments) {
          comments.addRow([id, invoice.number, comment.author ?? "", comment.role ?? "", comment.date ?? "", comment.text ?? ""])
        }
      }
      const post = report.addWorksheet("Huellas")
      post.addRow(["ID factura", "Huella posterior"])
      for (const id of selected) post.addRow([id, after.get(id).hash])
      await mkdir("datos", { recursive: true })
      const handle = await open(reportPath, "wx")
      createdReport = true
      try { await handle.writeFile(await report.xlsx.writeBuffer()) } finally { await handle.close() }
      commitAttempted = true
      await client.query("COMMIT")
      console.log(`Revertidas: ${selected.length}; archivos desvinculados: ${toUnlink.length}. Reporte: ${reportPath}`)
    }
  }
} catch (error) {
  await client.query("ROLLBACK")
  if (createdReport && !commitAttempted) await unlink(reportPath)
  if (commitAttempted) console.error(`Resultado del COMMIT incierto: conserva ${reportPath} y verifica la base antes de repetir.`)
  throw error
} finally {
  client.release()
  await pool.end()
}

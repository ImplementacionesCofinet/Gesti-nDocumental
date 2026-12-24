import { and, desc, DrizzleQueryError, inArray, notLike, sql } from "drizzle-orm"
import { getDb } from "@/db"
import { requireApiUser } from "@/lib/api-auth"
import { dianReportConfirmations, invoiceEvents, invoiceRecords } from "@/db/schema"
import { databaseErrorCode } from "@/lib/db-errors"
import { readDianWorkbook, type DianRow } from "@/lib/dian-xlsx"
import { invoiceEventTypes } from "@/lib/invoice-event-types"
import { isApplicationResponse, isSupportedDianDocument, normalizeNit } from "@/lib/dian-identifiers"
import { isInvoiceExcluded, isInvoiceReceivedOnOrAfterStartDate, isInvoiceVisible } from "@/lib/invoice-visibility"
import { normalizeCufe } from "@/lib/invoice-identity"

const expectedRecipientNit = "901373083"

function invoiceKey(nit: string, prefix: string, folio: string) {
  return [normalizeNit(nit), prefix.trim().toUpperCase(), folio.trim()].join(":")
}

function rowSummary(row: DianRow) {
  return {
    rowNumber: row.rowNumber,
    documentType: row.documentType,
    cufe: row.cufe,
    prefix: row.prefix,
    folio: row.folio,
    supplierNit: row.supplierNit,
    supplierName: row.supplierName,
    recipientNit: row.recipientNit,
    recipientName: row.recipientName,
    total: row.total,
    issueDate: row.issueDate,
    receivedAt: row.receivedAt,
    state: row.state,
    group: row.group,
  }
}

export async function POST(request: Request) {
  const user = await requireApiUser(["Administrador", "Radicador"], request)
  if (user instanceof Response) return user

  try {
    const form = await request.formData()
    const file = form.get("file")
    if (!(file instanceof File)) return Response.json({ error: "Selecciona el archivo Excel descargado de la DIAN." }, { status: 400 })
    if (!/\.xlsx$/i.test(file.name)) return Response.json({ error: "El archivo debe estar en formato .xlsx, como el listado descargado desde la DIAN." }, { status: 400 })

    const parsed = readDianWorkbook(new Uint8Array(await file.arrayBuffer()))
    const db = getDb()
    const reportUploadedAt = new Date()
    const reportRows = parsed.rows.filter((row) => {
      return !row.receivedAt || isInvoiceReceivedOnOrAfterStartDate(row.receivedAt)
    })
    const existing = await db.select().from(invoiceRecords)
      .where(and(
        notLike(invoiceRecords.sourceKey, "pdf:%"),
        inArray(invoiceRecords.documentType, [
          "Factura electrónica",
          "Nota crédito",
          "Nota débito",
          "Documento equivalente",
          "Cuenta de cobro",
        ]),
      ))
      .orderBy(desc(invoiceRecords.receivedAt))
    const byCufe = new Map<string, typeof existing>()
    const bySupplierDocument = new Map<string, typeof existing>()
    for (const invoice of existing) {
      if (invoice.cufe && normalizeCufe(invoice.cufe)) {
        const key = normalizeCufe(invoice.cufe)
        byCufe.set(key, [...(byCufe.get(key) ?? []), invoice])
      }
      const key = invoiceKey(invoice.supplierNit, invoice.prefix, invoice.folio)
      bySupplierDocument.set(key, [...(bySupplierDocument.get(key) ?? []), invoice])
    }

    function selectMatch(rows: typeof existing | undefined) {
      const active = (rows ?? []).filter((invoice) => !isInvoiceExcluded(invoice.workflowState))
      if (active.length > 1) return { ambiguous: true as const }
      return { ambiguous: false as const, invoice: active[0] ?? rows?.[0] }
    }

    const alreadyRadicated: ReturnType<typeof rowSummary>[] = []
    const missingDocuments: ReturnType<typeof rowSummary>[] = []
    const invalidRecipient: ReturnType<typeof rowSummary>[] = []
    const notRadicable: ReturnType<typeof rowSummary>[] = []
    const omittedResponses: ReturnType<typeof rowSummary>[] = []
    const reportEvents = new Map<string, {
      invoiceId: string; stage: string; role: string; area: string | null;
      rowNumber: number; matchedBy: string
    }>()
    const matchedBy = { cufe: 0, supplierDocument: 0 }
    let visibleRowCount = 0

    for (const row of reportRows) {
      const summary = rowSummary(row)
      if (isApplicationResponse(row.documentType)) {
        omittedResponses.push(summary)
        continue
      }
      if (!isSupportedDianDocument(row.documentType)) {
        notRadicable.push(summary)
        continue
      }
      if (normalizeNit(row.recipientNit) !== expectedRecipientNit) {
        invalidRecipient.push(summary)
        continue
      }
      const byCufeMatch = selectMatch(row.cufe ? byCufe.get(normalizeCufe(row.cufe)) : undefined)
      if (byCufeMatch.ambiguous) return Response.json({ error: `Hay varias facturas activas con el CUFE de la fila ${row.rowNumber}. Solicita revisión.` }, { status: 409 })
      const byDocumentMatch = byCufeMatch.invoice
        ? { ambiguous: false as const, invoice: undefined }
        : selectMatch(bySupplierDocument.get(invoiceKey(row.supplierNit, row.prefix, row.folio)))
      if (byDocumentMatch.ambiguous) return Response.json({ error: `Hay varias facturas activas para el documento de la fila ${row.rowNumber}. Solicita revisión.` }, { status: 409 })
      const cufeMatch = byCufeMatch.invoice
      const documentMatch = byDocumentMatch.invoice
      const match = cufeMatch ?? documentMatch
      if (match && !isInvoiceVisible(match.receivedAt, match.workflowState)) continue
      visibleRowCount += 1
      if (match) {
        if (!reportEvents.has(match.id)) reportEvents.set(match.id, {
          invoiceId: match.id,
          stage: match.stage,
          role: match.currentRole,
          area: match.area || null,
          rowNumber: row.rowNumber,
          matchedBy: cufeMatch ? "cufe" : "nit_prefijo_folio",
        })
      }
      if (cufeMatch) {
        matchedBy.cufe += 1
        alreadyRadicated.push(summary)
      } else if (documentMatch) {
        matchedBy.supplierDocument += 1
        alreadyRadicated.push(summary)
      } else {
        missingDocuments.push(summary)
      }
    }

    if (reportEvents.size > 0) {
      await db.execute(sql`
        WITH candidates AS (
          SELECT * FROM jsonb_to_recordset(${JSON.stringify([...reportEvents.values()])}::jsonb)
            AS r("invoiceId" text, stage text, role text, area text, "rowNumber" integer, "matchedBy" text)
        ), prior AS (
          SELECT c.*, (
            SELECT min(e.fecha_hora) FROM ${invoiceEvents} e
            WHERE e.factura_id = c."invoiceId" AND e.tipo_evento = ${invoiceEventTypes.dianReportLoaded}
          ) AS prior_confirmed_at
          FROM candidates c
        ), inserted AS (
          INSERT INTO ${dianReportConfirmations} (invoice_id, confirmed_at)
          SELECT "invoiceId", coalesce(prior_confirmed_at, ${reportUploadedAt.toISOString()}::timestamptz)
          FROM prior ORDER BY "invoiceId"
          ON CONFLICT (invoice_id) DO NOTHING RETURNING invoice_id
        )
        INSERT INTO ${invoiceEvents}
          (factura_id, tipo_evento, estado_origen, bandeja_origen, estado_destino, bandeja_destino,
           area, usuario_id, rol, fecha_hora, motivo_comentario, origen, metadata)
        SELECT c."invoiceId", ${invoiceEventTypes.dianReportLoaded}, c.stage, c.role, c.stage, c.role,
          c.area, ${user.email.toLowerCase()}, ${user.role}, ${reportUploadedAt.toISOString()}::timestamptz,
          ${`Se cargó y concilió el reporte DIAN ${file.name}.`},
          ${user.role === "Administrador" ? "admin" : "aplicativo"},
          jsonb_build_object('actorName', ${user.name}::text, 'source', 'reporte_dian',
            'fileName', ${file.name}::text, 'rowNumber', c."rowNumber", 'matchedBy', c."matchedBy")
        FROM prior c JOIN inserted i ON i.invoice_id = c."invoiceId"
        WHERE c.prior_confirmed_at IS NULL
      `)
    }

    return Response.json({
      fileName: file.name,
      uploadedAt: reportUploadedAt.toISOString(),
      expectedRecipientNit,
      totalRows: visibleRowCount,
      invoiceRows: alreadyRadicated.length + missingDocuments.length + invalidRecipient.length,
      alreadyRadicated: alreadyRadicated.length,
      missingDocuments: missingDocuments.length,
      invalidRecipient: invalidRecipient.length,
      notRadicable: notRadicable.length,
      omittedResponses,
      matchedBy,
      notes: [
        "El cruce principal se hace por CUFE/CUDE.",
        "Si una factura no tiene CUFE en el registro, se revisa como respaldo por NIT del emisor + prefijo + folio.",
        "El Excel de la DIAN no contiene PDF ni XML. Los faltantes se incorporan al sincronizar el ZIP del buzón o registrar manualmente el PDF recibido.",
      ],
      missing: missingDocuments,
      invalid: invalidRecipient,
      notRadicableRows: notRadicable.slice(0, 50),
    })
  } catch (error) {
    if (error instanceof DrizzleQueryError || databaseErrorCode(error)) {
      console.error("No fue posible conciliar el listado DIAN:", error)
      return Response.json({ error: "No fue posible conciliar el listado DIAN. Inténtalo de nuevo o contacta al administrador." }, { status: 500 })
    }
    const message = error instanceof Error ? error.message : "No fue posible leer el listado DIAN."
    return Response.json({ error: message }, { status: 400 })
  }
}

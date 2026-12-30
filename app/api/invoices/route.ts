import { and, desc, eq, inArray, notLike, or, sql } from "drizzle-orm";
import { getDb } from "@/db";
import { requireApiUser } from "@/lib/api-auth";
import { DocumentStorageError, isDocumentStorageConfigured, uploadNewDocument } from "@/lib/document-storage";
import { existingInvoiceFolder, invoiceFilenameBase, invoiceStorageFolder } from "@/lib/document-naming.js";
import { getPaymentApproverEmail } from "@/lib/invoice-workflow";
import { areasForEmail, isAssignedToApproverGroup } from "@/lib/app-users";
import { invoiceEvents, invoiceFiles, invoiceRecords, paymentBatchItems, paymentBatches } from "@/db/schema";
import { insertInvoiceFileWithEventQuery, insertInvoiceWithEventQuery } from "@/lib/invoice-events";
import { invoiceEventTypes } from "@/lib/invoice-event-types";
import { validNetAmount } from "@/lib/net-payment";
import { normalizeNit } from "@/lib/dian-identifiers";
import { invoiceIsVisible } from "@/lib/invoice-visibility";
import { cufeConflictMessage, findInvoiceByCufe } from "@/lib/invoice-identity";
import { databaseErrorCode } from "@/lib/db-errors";
import { paymentApprovalFollowUpCondition } from "@/lib/payment-approval-follow-up";
import { approvedByUserCondition, pendingApprovalCondition } from "@/lib/invoice-follow-up-conditions";

type InvoiceFileRow = typeof invoiceFiles.$inferSelect;

async function attachBulkPdf(
  invoice: typeof invoiceRecords.$inferSelect,
  bytes: Uint8Array,
  user: { email: string; name: string; role: string },
) {
  if (invoice.stage === "Archivada" || invoice.currentRole !== user.role) {
    return Response.json({ error: "La factura existente no está en tu bandeja o está archivada; solicita a su responsable que adjunte el PDF." }, { status: 403 });
  }
  const files = await getDb().select().from(invoiceFiles).where(eq(invoiceFiles.invoiceId, invoice.id));
  if (files.some((file) => file.fileKind === "pdf")) {
    return Response.json({ id: invoice.id, reused: true, attached: false });
  }
  const folder = existingInvoiceFolder(files);
  if (!folder) return Response.json({ error: "La factura existente no tiene una carpeta de documentos identificable. Solicita revisión." }, { status: 409 });
  const id = crypto.randomUUID();
  const baseName = invoiceFilenameBase({
    issueDate: "", receivedAt: invoice.receivedAt, prefix: invoice.prefix, folio: invoice.folio,
    number: invoice.number, supplier: invoice.supplier,
  });
  const stored = await uploadNewDocument(`invoices/${folder}/${baseName}.pdf`, bytes, "application/pdf", false, id);
  try {
    await insertInvoiceFileWithEventQuery({
      id, invoiceId: invoice.id, filename: stored.filename, fileKind: "pdf",
      contentType: "application/pdf", objectKey: stored.objectKey, size: bytes.byteLength,
    }, {
      type: invoiceEventTypes.documentUploaded,
      actor: { email: user.email, name: user.name, role: user.role },
      fromStage: invoice.stage, fromRole: invoice.currentRole, toStage: invoice.stage,
      toRole: invoice.currentRole, area: invoice.area || null,
      metadata: { filename: stored.filename, fileKind: "pdf", source: "carga_masiva_dian" },
    });
  } catch (error) {
    console.error("Verificar el archivo de carga masiva en SharePoint tras el fallo de registro.");
    throw error;
  }
  return Response.json({ id: invoice.id, reused: true, attached: true });
}
const acceptedDocumentTypes = [
  "Factura electrónica",
  "Nota crédito",
  "Nota débito",
  "Documento equivalente",
  "Cuenta de cobro",
];
const globalArchiveRoles = ["Contabilidad", "Aprobación de pago", "Preparación de pago", "Tesorería"] as const;
const causationPdfReadRoles = new Set([
  "Administrador",
  "Consulta global",
  "Contabilidad",
  "Preparación de pago",
  "Tesorería",
  "Dirección contable",
]);

function parseHistory(value: string): string[] {
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === "string") : [];
  } catch {
    return [];
  }
}

export async function GET(request?: Request) {
  const user = await requireApiUser();
  if (user instanceof Response) return user;

  try {
    const params = request ? new URL(request.url).searchParams : null;
    const view = params?.get("view");
    const paymentFollowUp = view === "payment-approval";
    const pendingApprovalDetail = view === "pending-approval-detail";
    const approvedDetail = view === "approved-detail";
    if (paymentFollowUp && user.role !== "Preparación de pago") {
      return Response.json({ error: "No tienes permiso para esta operación." }, { status: 403 });
    }
    if ((pendingApprovalDetail && !["Contabilidad", "Preparación de pago"].includes(user.role)) ||
        (approvedDetail && user.role !== "Aprobador")) {
      return Response.json({ error: "No tienes permiso para esta operación." }, { status: 403 });
    }
    const detailInvoiceId = params?.get("invoiceId");
    if ((pendingApprovalDetail || approvedDetail) && !detailInvoiceId) {
      return Response.json({ error: "Indica la factura que deseas consultar." }, { status: 400 });
    }
    const db = getDb();
    const approverArea = user.role === "Aprobador" ? await areasForEmail(user.email) : [];
    const [rows, fileRows, replacementEvents, activeBatchItems] = await Promise.all([
      (pendingApprovalDetail || approvedDetail
        ? db.select().from(invoiceRecords).where(and(
            eq(invoiceRecords.id, detailInvoiceId!),
            pendingApprovalDetail ? pendingApprovalCondition() : approvedByUserCondition(user.email),
          ))
        : paymentFollowUp
        ? db.select().from(invoiceRecords).where(paymentApprovalFollowUpCondition())
        : user.role === "Administrador" || user.role === "Consulta global" || user.role === "Dirección contable"
        ? db.select().from(invoiceRecords).where(and(
            invoiceIsVisible(invoiceRecords.receivedAt, invoiceRecords.workflowState),
            notLike(invoiceRecords.sourceKey, "pdf:%"),
            inArray(invoiceRecords.documentType, acceptedDocumentTypes),
          ))
        : user.role === "Aprobador"
          ? db.select().from(invoiceRecords).where(and(
              invoiceIsVisible(invoiceRecords.receivedAt, invoiceRecords.workflowState),
              notLike(invoiceRecords.sourceKey, "pdf:%"),
              inArray(invoiceRecords.documentType, acceptedDocumentTypes),
              or(
                and(
                  eq(invoiceRecords.currentRole, user.role),
                  or(
                    sql`lower(${invoiceRecords.assignedTo}) = ${user.email.toLowerCase()}`,
                    ...(approverArea.length
                      ? [
                          and(
                            inArray(sql`lower(trim(${invoiceRecords.workflowState}->>'approverArea'))`, approverArea.map((area) => area.trim().toLowerCase())),
                            sql`${invoiceRecords.workflowState}->>'approverAssignmentMode' IS DISTINCT FROM 'individual'`,
                          ),
                        ]
                      : []),
                  ),
                ),
                and(
                  eq(invoiceRecords.stage, "Archivada"),
                  sql`${invoiceRecords.workflowState}->>'paymentProof' IS NOT NULL`,
                  or(
                    sql`${invoiceRecords.workflowState}->>'paymentApprovedByEmail' = ${user.email.toLowerCase()}`,
                    sql`${invoiceRecords.workflowState}->'workflowVisits' @> ${JSON.stringify([{ role: "Aprobador", user: user.email.toLowerCase() }])}::jsonb`,
                  ),
                ),
              ),
            ))
          : db.select().from(invoiceRecords).where(and(
              invoiceIsVisible(invoiceRecords.receivedAt, invoiceRecords.workflowState),
              globalArchiveRoles.includes(user.role as (typeof globalArchiveRoles)[number])
                ? or(eq(invoiceRecords.currentRole, user.role), eq(invoiceRecords.stage, "Archivada"))
                : eq(invoiceRecords.currentRole, user.role),
              notLike(invoiceRecords.sourceKey, "pdf:%"),
              inArray(invoiceRecords.documentType, acceptedDocumentTypes),
            )))
        .orderBy(desc(invoiceRecords.receivedAt)),
      db.select().from(invoiceFiles),
      db.select({
        invoiceId: invoiceEvents.invoiceId,
        occurredAt: invoiceEvents.occurredAt,
        reason: invoiceEvents.reason,
        metadata: invoiceEvents.metadata,
      }).from(invoiceEvents).where(eq(invoiceEvents.eventType, invoiceEventTypes.fileCorrection)),
      db.select({ invoiceId: paymentBatchItems.invoiceId }).from(paymentBatchItems).where(eq(paymentBatchItems.active, true)),
    ]);

    const batchRows = paymentFollowUp && rows.length
      ? await db.select({
          invoiceId: paymentBatchItems.invoiceId,
          batchId: paymentBatches.id,
          paymentDate: paymentBatches.paymentDate,
          createdBy: paymentBatches.createdBy,
          createdAt: paymentBatches.createdAt,
        }).from(paymentBatchItems)
          .innerJoin(paymentBatches, eq(paymentBatchItems.batchId, paymentBatches.id))
          .where(and(eq(paymentBatchItems.active, true), inArray(paymentBatchItems.invoiceId, rows.map((row) => row.id))))
      : [];
    const batchesByInvoice = new Map(batchRows.map((batch) => [batch.invoiceId, batch]));
    const activeBatchInvoiceIds = new Set(activeBatchItems.map((item) => item.invoiceId));
    const batchIds = [...new Set(rows.map((row) => row.workflowState.paymentBatchId)
      .filter((id): id is string => typeof id === "string" && Boolean(id)))];
    const batchAmounts = batchIds.length ? await db.select({
      batchId: paymentBatchItems.batchId,
      amount: invoiceRecords.amount,
      workflowState: invoiceRecords.workflowState,
    }).from(paymentBatchItems)
      .innerJoin(invoiceRecords, eq(paymentBatchItems.invoiceId, invoiceRecords.id))
      .where(and(
        eq(paymentBatchItems.active, true),
        inArray(paymentBatchItems.batchId, batchIds),
        invoiceIsVisible(invoiceRecords.receivedAt, invoiceRecords.workflowState),
        sql`${invoiceRecords.workflowState}->>'paymentBatchId' = ${paymentBatchItems.batchId}`,
      )) : [];
    const batchTotals = new Map<string, { billed: number; net: number; missing: number }>();
    for (const item of batchAmounts) {
      const total = batchTotals.get(item.batchId) ?? { billed: 0, net: 0, missing: 0 };
      total.billed += item.amount;
      if (validNetAmount(item.workflowState.netAmount)) total.net += item.workflowState.netAmount;
      else total.missing += 1;
      batchTotals.set(item.batchId, total);
    }
    const replacementsByFileId = new Map(replacementEvents.map((event) => [event.metadata.previousFileId, event]));
    const filesByInvoice = new Map<string, InvoiceFileRow[]>();
    for (const file of fileRows) {
      const files = filesByInvoice.get(file.invoiceId) ?? [];
      files.push(file);
      filesByInvoice.set(file.invoiceId, files);
    }

    const visibleRows = approvedDetail
      ? rows
      : user.role === "Aprobador"
      ? rows.filter((row) => {
          if (row.currentRole === "Aprobador" && isAssignedToApproverGroup(row.workflowState, approverArea)) return true;
          if (row.stage !== "Archivada") return true;
          const paymentProofId = row.workflowState.paymentProof;
          return getPaymentApproverEmail(row.workflowState) === user.email.toLowerCase() &&
            typeof paymentProofId === "string" &&
            filesByInvoice.get(row.id)?.some((file) =>
              file.id === paymentProofId && file.fileKind === "payment_proof",
            );
        })
      : paymentFollowUp
        ? rows.filter((row) => batchesByInvoice.get(row.id)?.batchId === row.workflowState.paymentBatchId)
        : rows;
    const invoices = visibleRows.map((row) => {
      const workflowState = { ...row.workflowState };
      if (approvedDetail) {
        delete workflowState.netAmount;
        delete workflowState.netAmountRecordedByRole;
        delete workflowState.netAmountRecordedByEmail;
        delete workflowState.netAmountRecordedAt;
      }
      const files = filesByInvoice.get(row.id) ?? [];
      const causationDocumentFiles = files
        .filter((file) => file.fileKind === "causation_document")
        .sort((left, right) => left.createdAt.localeCompare(right.createdAt));
      const causationDocumentFileId = typeof row.workflowState.causationDocumentFileId === "string"
        ? row.workflowState.causationDocumentFileId
        : undefined;
      const currentCausationDocument = causationDocumentFiles.find((file) => file.id === causationDocumentFileId);
      const canReadCausationPdf = causationPdfReadRoles.has(user.role);
      const causationDocumentHistory = canReadCausationPdf
        ? causationDocumentFiles.map((file) => ({
            id: file.id,
            filename: file.filename,
            url: `/api/inbox/files/${file.id}`,
            createdAt: file.createdAt,
            current: file.id === currentCausationDocument?.id,
          }))
        : undefined;
      const sourceFiles = files.filter((file) => file.fileKind === "pdf" || file.fileKind === "xml");
      const supportFiles = files.filter((file) => file.fileKind === "support");
      const sourceFileUrls = Object.fromEntries(sourceFiles.map((file) => [file.filename, `/api/inbox/files/${file.id}`]));
      const supportFileUrls = Object.fromEntries(supportFiles.map((file) => [file.filename, `/api/inbox/files/${file.id}`]));
      const rejectionCreditNoteFile = files.find((file) =>
        file.fileKind === "rejection_credit_note" && file.id === row.workflowState.rejectionCreditNote,
      );
      const rejectionCertificateFile = files.find((file) => file.fileKind === "rejection_certificate" && file.id === row.workflowState.rejectionCertificate);
      const paymentProofFile = files.find((file) => file.fileKind === "payment_proof" && file.id === row.workflowState.paymentProof);
      const pdfFile = sourceFiles.find((file) => file.fileKind === "pdf");
      const xmlFile = sourceFiles.find((file) => file.fileKind === "xml");
      const replacedPdfFiles = files.filter((file) => file.fileKind === "replaced_pdf").map((file) => {
        const event = replacementsByFileId.get(file.id);
        return {
          id: file.id,
          filename: file.filename,
          url: `/api/inbox/files/${file.id}`,
          replacedAt: event?.occurredAt.toISOString() ?? null,
          reason: event?.reason ?? null,
        };
      });

      return {
        ...workflowState,
        ...(paymentFollowUp ? {
          paymentBatchId: batchesByInvoice.get(row.id)?.batchId,
          paymentDate: batchesByInvoice.get(row.id)?.paymentDate,
          paymentBatchCreatedBy: batchesByInvoice.get(row.id)?.createdBy,
          paymentBatchCreatedAt: batchesByInvoice.get(row.id)?.createdAt,
        } : {}),
        id: row.id,
        number: row.number,
        displayName: pdfFile?.filename,
        prefix: row.prefix,
        folio: row.folio,
        supplier: row.supplier,
        nit: row.supplierNit,
        amount: row.amount,
        paymentBatchTotals: !approvedDetail && typeof row.workflowState.paymentBatchId === "string"
          ? batchTotals.get(row.workflowState.paymentBatchId)
          : undefined,
        dueDate: row.dueDate ?? "",
        dueSource: row.dueSource,
        received: new Date(row.receivedAt).toLocaleDateString("en-CA", { timeZone: "America/Bogota" }),
        area: row.area,
        costCenter: row.costCenter,
        recipientName: row.recipientName,
        recipientNit: row.recipientNit,
        stage: row.stage,
        currentRole: row.currentRole,
        paymentApprovedByEmail: getPaymentApproverEmail(row.workflowState),
        assignedTo: row.assignedTo ?? undefined,
        internalNumber: row.internalNumber ?? undefined,
        paymentTerm: row.paymentTerm ?? undefined,
        documentType: row.documentType,
        sourceSubject: row.sourceSubject,
        documentReference: row.documentReference ?? undefined,
        routingHint: row.routingHint,
        relatedDocumentReference: row.relatedDocumentReference ?? undefined,
        documentReason: row.documentReason ?? undefined,
        description: row.description,
        attachments: files.filter((file) => file.fileKind !== "replaced_pdf" && file.fileKind !== "replaced_xml").length,
        manualEntry: row.sourceKey.startsWith("manual:"),
        hasActivePaymentBatch: Boolean(row.workflowState.paymentBatchId) || activeBatchInvoiceIds.has(row.id),
        replacedPdfFiles,
        sourceTime: row.mailbox === "Registro manual"
          ? "Registro manual por Radicador"
          : row.mailbox.startsWith("Registro manual por ")
            ? row.mailbox
            : "Recepción automática",
        sourceFiles: sourceFiles.map((file) => file.filename),
        supportFiles: supportFiles.map((file) => file.filename),
        sourceFileUrls,
        supportFileUrls,
        rejectionCreditNote: rejectionCreditNoteFile?.filename,
        rejectionCreditNoteUrl: rejectionCreditNoteFile ? `/api/inbox/files/${rejectionCreditNoteFile.id}` : undefined,
        pdfUrl: pdfFile ? `/api/inbox/files/${pdfFile.id}` : undefined,
        xmlUrl: xmlFile ? `/api/inbox/files/${xmlFile.id}` : undefined,
        rejectionCertificate: rejectionCertificateFile?.filename,
        rejectionCertificateUrl: rejectionCertificateFile ? `/api/inbox/files/${rejectionCertificateFile.id}` : undefined,
        paymentProof: paymentProofFile?.filename,
        paymentProofUrl: paymentProofFile ? `/api/inbox/files/${paymentProofFile.id}` : undefined,
        causationDocumentFileId: canReadCausationPdf ? currentCausationDocument?.id : undefined,
        causationDocumentPdf: canReadCausationPdf ? currentCausationDocument?.filename : undefined,
        causationDocumentPdfUrl: canReadCausationPdf && currentCausationDocument ? `/api/inbox/files/${currentCausationDocument.id}` : undefined,
        causationDocumentHistory,
        cufe: row.cufe ?? undefined,
        comments: Array.isArray(row.workflowState.comments) ? row.workflowState.comments : [],
        history: parseHistory(row.history),
      };
    });

    return Response.json({ invoices, persistent: true });
  } catch (error) {
    console.error("No fue posible consultar las facturas almacenadas:", error);
    return Response.json({ error: "No fue posible consultar las facturas. Inténtalo de nuevo o contacta al administrador.", invoices: [], persistent: false }, { status: 500 });
  }
}

export async function POST(request: Request) {
  const user = await requireApiUser(["Radicador", "Contabilidad"], request);
  if (user instanceof Response) return user;

  let uploadedObjectKey: string | undefined;
  let invoiceId: string | undefined;
  let phase = "validar";
  try {
    const form = await request.formData();
    const file = form.get("file");
    if (!(file instanceof File) || file.size < 1 || file.size > 4 * 1024 * 1024) {
      return Response.json({ error: "Adjunta el PDF de la factura (máximo 4 MB)." }, { status: 400 });
    }

    const number = String(form.get("number") ?? "").trim().slice(0, 200);
    const prefix = String(form.get("prefix") ?? "").trim().slice(0, 80);
    const folio = String(form.get("folio") ?? "").trim().slice(0, 120);
    const supplier = String(form.get("supplier") ?? "").trim().slice(0, 300);
    const supplierNit = normalizeNit(String(form.get("supplierNit") ?? "").trim().slice(0, 40));
    const recipientName = String(form.get("recipientName") ?? "").trim().slice(0, 300);
    const recipientNit = normalizeNit(String(form.get("recipientNit") ?? "").trim().slice(0, 40));
    const documentType = String(form.get("documentType") ?? "").trim();
    const description = String(form.get("description") ?? "").trim().slice(0, 5000);
    const paymentTerm = String(form.get("paymentTerm") ?? "").trim().slice(0, 200);
    const cufe = String(form.get("cufe") ?? "").trim().slice(0, 500);
    const bulkDian = form.get("source") === "dian_bulk";
    const issueDate = String(form.get("issueDate") ?? "").trim();
    const dueDate = String(form.get("dueDate") ?? "").trim();
    const amountValue = String(form.get("amount") ?? "").trim();
    const amount = Number(amountValue);
    if (!number || !folio || !supplier || !supplierNit || !recipientName || !recipientNit || !description) {
      return Response.json({ error: "Completa número, folio, proveedor, NIT, destinatario y descripción." }, { status: 400 });
    }
    if (!["Factura electrónica", "Nota crédito", "Nota débito", "Documento equivalente"].includes(documentType)) {
      return Response.json({ error: "Selecciona un tipo de documento electrónico válido." }, { status: 400 });
    }
    if (!amountValue || !Number.isSafeInteger(amount) || amount < 0) {
      return Response.json({ error: "El valor debe ser un número entero igual o mayor que cero." }, { status: 400 });
    }
    const isValidDate = (value: string) => {
      const date = new Date(`${value}T00:00:00.000Z`);
      return /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
    };
    if (!isValidDate(issueDate) || (dueDate && !isValidDate(dueDate))) {
      return Response.json({ error: "Ingresa fechas válidas para emisión y vencimiento." }, { status: 400 });
    }

    const bytes = new Uint8Array(await file.arrayBuffer());
    if (new TextDecoder().decode(bytes.slice(0, 5)) !== "%PDF-") {
      return Response.json({ error: "El archivo adjunto debe ser un PDF válido." }, { status: 415 });
    }
    if (!isDocumentStorageConfigured()) {
      return Response.json({ error: "El almacenamiento de documentos no está configurado." }, { status: 503 });
    }

    const db = getDb();
    phase = "consultar_cufe";
    const cufeMatch = cufe ? await findInvoiceByCufe(cufe) : { kind: "none" as const };
    if (cufeMatch.kind === "hidden" || cufeMatch.kind === "ambiguous") {
      return Response.json({ error: cufeConflictMessage(cufeMatch.kind) }, { status: 409 });
    }
    if (cufeMatch.kind === "active") {
      if (bulkDian) {
        phase = "adjuntar_pdf_existente";
        return await attachBulkPdf(cufeMatch.invoice, bytes, user);
      }
      return Response.json({ error: "Ya existe un documento con ese CUFE o con el mismo NIT, prefijo y folio." }, { status: 409 });
    }
    phase = "verificar_duplicados";
    const duplicateConditions = [
      sql`(
        regexp_replace(regexp_replace(${invoiceRecords.supplierNit}, '[.[:space:]]', '', 'g'), '-[0-9]$', '') = ${supplierNit}
        AND lower(${invoiceRecords.prefix}) = ${prefix.toLowerCase()}
        AND lower(${invoiceRecords.folio}) = ${folio.toLowerCase()}
      )`,
    ];
    if (cufe) duplicateConditions.push(sql`lower(btrim(${invoiceRecords.cufe})) = ${cufe.toLowerCase()}`);
    const [duplicate] = await db.select({ id: invoiceRecords.id }).from(invoiceRecords)
      .where(or(...duplicateConditions))
      .limit(1);
    if (duplicate) {
      return Response.json({ error: "Ya existe un documento con ese CUFE o con el mismo NIT, prefijo y folio." }, { status: 409 });
    }

    const now = new Date().toISOString();
    invoiceId = crypto.randomUUID();
    const fileId = crypto.randomUUID();
    const baseName = invoiceFilenameBase({
      issueDate,
      receivedAt: now,
      prefix,
      folio,
      number,
      supplier,
    });
    uploadedObjectKey = `invoices/${invoiceStorageFolder(baseName, invoiceId)}/${baseName}.pdf`;
    const history = [`${now} · ${user.name} (Radicador) · Factura registrada manualmente.`];
    const workflowState = {
      manualEntry: true,
      stageEnteredAt: now,
      workflowVisits: [{ role: "Radicador", user: user.role === "Radicador" ? user.email : "Sin asignar", startedAt: now }],
      comments: [],
    };

    phase = "subir_pdf";
    const stored = await uploadNewDocument(uploadedObjectKey, bytes, "application/pdf", true, fileId);
    uploadedObjectKey = stored.objectKey;
    phase = "registrar_factura";
    const invoiceQuery = insertInvoiceWithEventQuery({
      id: invoiceId,
      sourceKey: `manual:${invoiceId}`,
      number,
      prefix,
      folio,
      supplier,
      supplierNit,
      amount,
      dueDate: dueDate || null,
      dueSource: dueDate ? "Fecha ingresada manualmente" : "No registrada",
      receivedAt: now,
      recipientName,
      recipientNit,
      stage: "Nueva",
      currentRole: "Radicador",
      documentType,
      sourceSubject: "Registro manual",
      routingHint: "CXP",
      description,
      paymentTerm: paymentTerm || null,
      cufe: cufe || null,
      history: JSON.stringify(history),
      workflowState,
      mailbox: `Registro manual por ${user.role}`,
      sourceMessageId: invoiceId,
      sourceAttachmentId: fileId,
    }, {
      type: invoiceEventTypes.radication,
      actor: { email: user.email, name: user.name, role: user.role },
      toStage: "Nueva",
      toRole: "Radicador",
      area: null,
      metadata: {
        source: "manual",
        filename: stored.filename,
        fileId,
      },
    });
    const fileQuery = insertInvoiceFileWithEventQuery({
      id: fileId,
      invoiceId,
      filename: stored.filename,
      fileKind: "pdf",
      contentType: "application/pdf",
      objectKey: uploadedObjectKey,
      size: bytes.byteLength,
    }, {
      type: invoiceEventTypes.documentUploaded,
      actor: { email: user.email, name: user.name, role: user.role },
      fromStage: "Nueva",
      fromRole: "Radicador",
      toStage: "Nueva",
      toRole: "Radicador",
      metadata: { filename: stored.filename, fileKind: "pdf", source: "manual" },
    });
    try {
      await db.batch([invoiceQuery, fileQuery]);
    } catch (error) {
      if (databaseErrorCode(error) !== "23505" || !cufe) throw error;
      const concurrent = await findInvoiceByCufe(cufe);
      if (concurrent.kind !== "active") throw error;
      console.error("Verificar PDF no registrado en SharePoint tras conflicto de CUFE.");
      if (bulkDian) {
        phase = "adjuntar_pdf_existente";
        return await attachBulkPdf(concurrent.invoice, bytes, user);
      }
      return Response.json({ error: "Ya existe un documento con ese CUFE." }, { status: 409 });
    }

    return Response.json({ id: invoiceId }, { status: 201 });
  } catch (error) {
    if (uploadedObjectKey) console.error("Verificar el PDF en SharePoint tras el fallo de radicación.");
    const dbCode = databaseErrorCode(error);
    console.error("No fue posible registrar la factura manualmente:", {
      phase,
      category: error instanceof DocumentStorageError ? "sharepoint" : dbCode ? "base_de_datos" : "inesperado",
      ...(dbCode ? { sqlstate: dbCode } : {}),
      ...(error instanceof DocumentStorageError ? {
        operation: error.operation,
        httpStatus: error.status,
        graphCode: error.graphCode ?? "desconocido",
      } : {}),
    });
    return Response.json({ error: "No fue posible registrar la factura. Inténtalo de nuevo o contacta al administrador." }, { status: 500 });
  }
}


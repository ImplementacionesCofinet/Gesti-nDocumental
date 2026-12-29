import { and, desc, eq, ne, sql } from "drizzle-orm";
import { getDb } from "@/db";
import { invoiceFiles, invoiceRecords, paymentBatchItems } from "@/db/schema";
import { requireApiUser } from "@/lib/api-auth";
import { deleteDocument, uploadDocument } from "@/lib/document-storage";
import { areasForEmail, isAssignedToApproverGroup } from "@/lib/app-users";
import { insertInvoiceFileWithUpdateEventQuery, replaceInvoiceFileWithUpdateEventQuery } from "@/lib/invoice-events";
import { invoiceEventTypes } from "@/lib/invoice-event-types";
import { isRolledBackDatabaseError } from "@/lib/db-errors";
import { invoiceIsVisible } from "@/lib/invoice-visibility";
import { existingInvoiceFolder } from "@/lib/document-naming.js";

const maxFileSize = 4 * 1024 * 1024;

async function cleanupUploadedFile(objectKey: string) {
  try {
    await deleteDocument(objectKey);
  } catch (error) {
    console.error("No fue posible eliminar el archivo de SharePoint después del fallo:", objectKey, error);
  }
}

const fileKinds = {
  support: { roles: null, contentTypes: ["application/pdf", "image/jpeg", "image/png"] },
  rejection_credit_note: { roles: ["Aprobador"], contentTypes: ["application/pdf"] },
  payment_proof: { roles: ["Tesorería"], contentTypes: ["application/pdf", "image/jpeg", "image/png"] },
  causation_document: { roles: ["Contabilidad"], contentTypes: ["application/pdf"] },
} as const;

function safeFilename(value: string) {
  const base = value.split(/[\\/]/).pop() || "documento";
  return base.replace(/[^a-zA-Z0-9._-]/g, "_").slice(0, 160);
}

function detectedContentType(bytes: Uint8Array) {
  if (bytes.length >= 5 && new TextDecoder().decode(bytes.slice(0, 5)) === "%PDF-") return "application/pdf";
  if (bytes.length >= 8 && [137, 80, 78, 71, 13, 10, 26, 10].every((byte, index) => bytes[index] === byte)) return "image/png";
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "image/jpeg";
  return null;
}

export async function POST(
  request: Request,
  { params }: { params: Promise<{ invoiceId: string }> },
) {
  const user = await requireApiUser(undefined, request);
  if (user instanceof Response) return user;
  if (user.role === "Consulta global") {
    return Response.json({ error: "El rol de Consulta global es de solo lectura." }, { status: 403 });
  }

  try {
    const { invoiceId } = await params;
    const form = await request.formData();
    const file = form.get("file");
    const kind = form.get("kind");
    if (kind === "replace_pdf") {
      return await replaceManualPdf(invoiceId, file, form.get("reason"), user);
    }
    if (!(file instanceof File) || typeof kind !== "string" || !(kind in fileKinds)) {
      return Response.json({ error: "Selecciona un archivo y un tipo de documento válido." }, { status: 400 });
    }
    const config = fileKinds[kind as keyof typeof fileKinds];
    if (config.roles && user.role !== "Administrador" && !config.roles.includes(user.role as never)) {
      return Response.json({ error: "No tienes permiso para cargar este tipo de documento." }, { status: 403 });
    }
    if (file.size < 1 || file.size > maxFileSize) {
      return Response.json({ error: "El archivo debe pesar como máximo 4 MB." }, { status: 413 });
    }
    if (kind === "causation_document" && !file.name.toLowerCase().endsWith(".pdf")) {
      return Response.json({ error: "El documento de causación debe tener extensión .pdf." }, { status: 415 });
    }

    const db = getDb();
    const [invoice] = await db.select().from(invoiceRecords).where(and(
      eq(invoiceRecords.id, invoiceId),
      invoiceIsVisible(invoiceRecords.receivedAt, invoiceRecords.workflowState),
    )).limit(1);
    if (!invoice) return Response.json({ error: "Factura no encontrada." }, { status: 404 });
    if (invoice.stage === "Archivada" && user.role !== "Administrador") {
      return Response.json({ error: "No se pueden cargar documentos a una factura archivada." }, { status: 403 });
    }
    if (user.role !== "Administrador" && invoice.currentRole !== user.role) {
      return Response.json({ error: "Esta factura no está en tu bandeja." }, { status: 403 });
    }
    const approverArea = user.role === "Aprobador" ? await areasForEmail(user.email) : [];
    if (
      user.role === "Aprobador" &&
      invoice.assignedTo?.toLowerCase() !== user.email.toLowerCase() &&
      !isAssignedToApproverGroup(invoice.workflowState, approverArea)
    ) {
      return Response.json({ error: "Esta factura está asignada a otro aprobador." }, { status: 403 });
    }
    if (kind === "support") {
      const existingFiles = await db.select({ id: invoiceFiles.id }).from(invoiceFiles).where(and(
        eq(invoiceFiles.invoiceId, invoiceId),
        ne(invoiceFiles.fileKind, "replaced_pdf"),
        ne(invoiceFiles.fileKind, "replaced_xml"),
      ));
      if (existingFiles.length >= 6) {
        return Response.json({ error: "Este expediente ya tiene el máximo de seis archivos." }, { status: 409 });
      }
    }
    const previousCausationFileId = kind === "causation_document" &&
      typeof invoice.workflowState.causationDocumentFileId === "string"
      ? invoice.workflowState.causationDocumentFileId
      : null;
    const [previousCausationFile] = previousCausationFileId
      ? await db.select({ id: invoiceFiles.id }).from(invoiceFiles).where(and(
          eq(invoiceFiles.id, previousCausationFileId),
          eq(invoiceFiles.invoiceId, invoiceId),
          eq(invoiceFiles.fileKind, "causation_document"),
        )).limit(1)
      : kind === "causation_document"
        ? await db.select({ id: invoiceFiles.id }).from(invoiceFiles).where(and(
            eq(invoiceFiles.invoiceId, invoiceId),
            eq(invoiceFiles.fileKind, "causation_document"),
          )).orderBy(desc(invoiceFiles.createdAt)).limit(1)
        : [];
    if (previousCausationFileId && !previousCausationFile) {
      return Response.json({ error: "No se encontró el PDF de causación actual en el historial. Actualiza la factura antes de reemplazarlo." }, { status: 409 });
    }

    const bytes = new Uint8Array(await file.arrayBuffer());
    const contentType = detectedContentType(bytes);
    if (!contentType || !config.contentTypes.includes(contentType as never)) {
      return Response.json({ error: "El contenido debe ser un PDF, PNG o JPEG válido." }, { status: 415 });
    }

    const fileId = crypto.randomUUID();
    const filename = safeFilename(file.name);
    const existingFiles = await db.select({ objectKey: invoiceFiles.objectKey, fileKind: invoiceFiles.fileKind })
      .from(invoiceFiles)
      .where(eq(invoiceFiles.invoiceId, invoiceId));
    const storageFolder = existingInvoiceFolder(existingFiles) || invoiceId;
    const objectKey = `invoices/${storageFolder}/${fileId}-${filename}`;
    try {
      await uploadDocument(objectKey, bytes, contentType);
    } catch (error) {
      console.error("No se pudo confirmar la carga en SharePoint; verificar la ruta:", objectKey);
      throw error;
    }

    try {
      const stateField = kind === "rejection_credit_note"
        ? "rejectionCreditNote"
        : kind === "payment_proof"
            ? "paymentProof"
            : kind === "causation_document"
              ? "causationDocumentFileId"
            : null;
      const now = new Date().toISOString();
      const updatedWorkflowState = stateField
        ? { ...invoice.workflowState, [stateField]: fileId }
        : invoice.workflowState;
      const history = JSON.stringify([
        `${now} · ${user.name} (${user.role}) cargó ${filename}`,
        ...parseHistory(invoice.history),
      ]);
      const eventRows = await insertInvoiceFileWithUpdateEventQuery({
        id: fileId,
        invoiceId,
        filename,
        fileKind: kind,
        contentType,
        objectKey,
        size: bytes.byteLength,
      }, {
        set: {
          workflowState: updatedWorkflowState,
          history,
          updatedAt: now,
        },
        where: eq(invoiceRecords.updatedAt, invoice.updatedAt),
        event: {
          type: kind === "payment_proof"
            ? invoiceEventTypes.paymentProofUploaded
            : kind === "causation_document" && previousCausationFile
              ? invoiceEventTypes.documentReplaced
              : invoiceEventTypes.documentUploaded,
          actor: { email: user.email, name: user.name, role: user.role },
          fromStage: invoice.stage,
          fromRole: invoice.currentRole,
          toStage: invoice.stage,
          toRole: invoice.currentRole,
          area: invoice.area || null,
          occurredAt: new Date(now),
          reason: `Se cargó ${filename}`,
          origin: user.role === "Administrador" ? "admin" : "aplicativo",
          metadata: {
            fileId,
            filename,
            fileKind: kind,
            previousFileId: previousCausationFile?.id ?? null,
            contentType,
            size: bytes.byteLength,
            paymentBatchId: invoice.workflowState.paymentBatchId ?? null,
          },
        },
      });
      if (eventRows.length === 0) {
        await cleanupUploadedFile(objectKey);
        return Response.json({ error: "La factura cambió mientras se cargaba el documento. Actualiza la página e inténtalo de nuevo." }, { status: 409 });
      }

      return Response.json({
        id: fileId,
        filename,
        url: `/api/inbox/files/${fileId}`,
      }, { status: 201 });
    } catch (error) {
      if (isRolledBackDatabaseError(error)) {
        await cleanupUploadedFile(objectKey);
      } else {
        console.error("No se pudo confirmar el estado del archivo; verificar posible huérfano en SharePoint:", objectKey);
      }
      throw error;
    }
  } catch (error) {
    console.error("No fue posible guardar el documento:", error);
    return Response.json({ error: "No fue posible guardar el documento. Actualiza la página y vuelve a intentarlo; si continúa el error, contacta al administrador." }, { status: 500 });
  }
}

async function replaceManualPdf(
  invoiceId: string,
  file: FormDataEntryValue | null,
  reasonValue: FormDataEntryValue | null,
  user: { email: string; name: string; role: string },
) {
  if (user.role !== "Radicador" && user.role !== "Administrador") {
    return Response.json({ error: "No tienes permiso para reemplazar este archivo." }, { status: 403 });
  }
  const reason = typeof reasonValue === "string" ? reasonValue.trim() : "";
  if (!reason) return Response.json({ error: "Indica el motivo del reemplazo." }, { status: 400 });
  if (!(file instanceof File) || file.size < 1 || file.size > maxFileSize) {
    return Response.json({ error: "Adjunta el PDF de la factura (máximo 4 MB)." }, { status: 400 });
  }
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (detectedContentType(bytes) !== "application/pdf") {
    return Response.json({ error: "El archivo adjunto debe ser un PDF válido." }, { status: 415 });
  }
  const db = getDb();
  const [invoice] = await db.select().from(invoiceRecords).where(and(
    eq(invoiceRecords.id, invoiceId),
    invoiceIsVisible(invoiceRecords.receivedAt, invoiceRecords.workflowState),
  )).limit(1);
  if (!invoice) return Response.json({ error: "Factura no encontrada." }, { status: 404 });
  if (!invoice.sourceKey.startsWith("manual:")) {
    return Response.json({ error: "Solo se pueden reemplazar archivos de facturas manuales." }, { status: 409 });
  }
  if (user.role === "Radicador" && invoice.currentRole !== "Radicador") {
    return Response.json({ error: "Esta factura no está en tu bandeja." }, { status: 403 });
  }
  if ((user.role === "Radicador" && !["Nueva", "Devuelta"].includes(invoice.stage)) ||
      (user.role === "Administrador" && !["Radicador", "Aprobador"].includes(invoice.currentRole))) {
    return Response.json({ error: "La factura no está en una bandeja o estado válido para reemplazar el archivo." }, { status: 409 });
  }
  const [activeBatch] = await db.select({ invoiceId: paymentBatchItems.invoiceId }).from(paymentBatchItems).where(and(
    eq(paymentBatchItems.invoiceId, invoiceId),
    eq(paymentBatchItems.active, true),
  )).limit(1);
  if (invoice.workflowState.paymentBatchId || activeBatch) {
    return Response.json({ error: "La factura pertenece a un lote de pago." }, { status: 409 });
  }
  const currentFiles = await db.select().from(invoiceFiles).where(and(
    eq(invoiceFiles.invoiceId, invoiceId),
    eq(invoiceFiles.fileKind, "pdf"),
  ));
  if (currentFiles.length !== 1) {
    return Response.json({ error: "No se encontró un único PDF vigente para reemplazar." }, { status: 409 });
  }
  const previous = currentFiles[0];
  const fileId = crypto.randomUUID();
  const filename = `${fileId}-${safeFilename(file.name).replace(/\.pdf$/i, "")}.pdf`;
  const storageFolder = previous.objectKey.split("/")[1] || invoiceId;
  const objectKey = `invoices/${storageFolder}/${filename}`;
  try {
    await uploadDocument(objectKey, bytes, "application/pdf");
  } catch (error) {
    console.error("No se pudo confirmar la carga en SharePoint; verificar la ruta:", objectKey);
    throw error;
  }
  try {
    const now = new Date().toISOString();
    const rows = await replaceInvoiceFileWithUpdateEventQuery({
      id: fileId, invoiceId, filename, fileKind: "pdf", contentType: "application/pdf",
      objectKey, size: bytes.byteLength,
    }, previous.id, {
      set: {
        history: JSON.stringify([`${now} · ${user.name} (${user.role}) reemplazó ${previous.filename} · ${reason}`, ...parseHistory(invoice.history)]),
        updatedAt: now,
      },
      where: and(
        eq(invoiceRecords.updatedAt, invoice.updatedAt),
        sql`coalesce(${invoiceRecords.workflowState}->>'paymentBatchId', '') = ''`,
        sql`not exists (select 1 from ${paymentBatchItems} where ${paymentBatchItems.invoiceId} = ${invoiceRecords.id} and ${paymentBatchItems.active} = true)`,
      ),
      event: {
        type: invoiceEventTypes.fileCorrection,
        actor: { email: user.email, name: user.name, role: user.role },
        fromStage: invoice.stage, toStage: invoice.stage, fromRole: invoice.currentRole, toRole: invoice.currentRole,
        area: invoice.area || null, reason, occurredAt: new Date(now),
        origin: user.role === "Administrador" ? "admin" : "aplicativo",
        metadata: { previousFileId: previous.id, previousFilename: previous.filename, fileId, filename, contentType: "application/pdf", size: bytes.byteLength },
      },
    });
    if (rows.length === 0) {
      await cleanupUploadedFile(objectKey);
      return Response.json({ error: "La factura cambió durante el reemplazo. Actualiza la página e inténtalo de nuevo." }, { status: 409 });
    }
    return Response.json({ id: fileId, filename, url: `/api/inbox/files/${fileId}` }, { status: 201 });
  } catch (error) {
    if (isRolledBackDatabaseError(error)) {
      await cleanupUploadedFile(objectKey);
    } else {
      console.error("No se pudo confirmar el estado del archivo; verificar posible huérfano en SharePoint:", objectKey);
    }
    throw error;
  }
}

function parseHistory(value: string) {
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === "string") : [];
  } catch {
    return [];
  }
}
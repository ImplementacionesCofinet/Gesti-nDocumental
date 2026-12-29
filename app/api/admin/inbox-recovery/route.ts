import { and, eq, gt, inArray, or, sql } from "drizzle-orm";
import { getDb } from "@/db";
import { invoiceEvents, invoiceFiles, invoiceRecords } from "@/db/schema";
import { requireApiUser } from "@/lib/api-auth";
import { createExclusiveInvoiceFolder, isDocumentStorageConfigured, uploadNewDocument } from "@/lib/document-storage";
import { existingInvoiceFolder, invoiceFilenameBase, invoiceStorageFolder } from "@/lib/document-naming.js";
import { invoiceEventTypes } from "@/lib/invoice-event-types";
import { insertInvoiceFileWithEventQuery, repairInvoiceFilesWithEventQuery } from "@/lib/invoice-events";
import { extractRecoveryArchive } from "@/lib/inbox-recovery-archive";
import { getMicrosoftGraphToken } from "@/lib/microsoft-graph";
import { parseUblInvoiceNumber } from "@/lib/ubl-invoice-number";
import { databaseErrorCode } from "@/lib/db-errors";
import { sharedPrimaryFilePredicate } from "@/lib/invoice-identity";
import { graphJson, MailGraphError, recoveryAttachmentBytes, searchRecoveryMail, type LocatedRecoveryMail } from "@/lib/inbox-repair-search";

const recoveryReason = "Recuperación de archivos tras falla de carga";
const confirmation = "RECUPERAR ARCHIVOS";
const cutoff = Date.parse("2026-12-23T00:00:00-05:00");
const batchSize = 10;
const repairReason = "Reparación: archivos pisados por número mal leído";
const excludedInvoiceId = "92418ea4-f611-445a-8505-86424b26452e";

type Invoice = typeof invoiceRecords.$inferSelect;
type Actor = { email: string; name: string; role: string };
type RecoveryResult = {
  id: string;
  factura: string;
  correoEncontrado: boolean | null;
  adjuntoEncontrado: boolean | null;
  archivos: string[];
  estado: string;
  detalle?: string;
  conciliacion?: string[];
};

function creationTime(value: string) {
  const normalized = value.trim().replace(" ", "T");
  const zoned = /(?:[zZ]|[+-]\d{2}(?::?\d{2})?)$/.test(normalized) && normalized.includes("T");
  const timestamp = zoned ? normalized.replace(/([+-]\d{2})$/, "$1:00") : `${normalized}${normalized.includes("T") ? "" : "T00:00:00"}-05:00`;
  return Date.parse(timestamp);
}

async function inspectEligibility(invoice: Invoice, repair = false) {
  const db = getDb();
  const [events, files] = await Promise.all([
    db.select().from(invoiceEvents).where(eq(invoiceEvents.invoiceId, invoice.id)),
    db.select().from(invoiceFiles).where(eq(invoiceFiles.invoiceId, invoice.id)),
  ]);
  const radications = events.filter((event) => event.eventType === invoiceEventTypes.radication);
  const recovered = events.some((event) => event.origin === "admin" && event.reason === recoveryReason && event.metadata.source === "recuperacion_buzon");
  const primary = files.filter((file) => file.fileKind === "pdf" || file.fileKind === "xml");
  if (repair) {
    if (events.some((event) => event.origin === "admin" && event.reason === repairReason)) {
      return { error: "La factura ya registra una reparación; revisa el evento antes de continuar." } as const;
    }
    if (primary.filter((file) => file.fileKind === "pdf").length !== 1 ||
        primary.filter((file) => file.fileKind === "xml").length !== 1) {
      return { error: "La factura no tiene exactamente un PDF y un XML activos." } as const;
    }
  } else {
    if (primary.length && !recovered) return { error: "La factura ya tiene archivos primarios y no pertenece a una recuperación parcial." } as const;
    if (primary.some((file) => file.fileKind === "pdf") && primary.some((file) => file.fileKind === "xml")) {
      return { error: "La factura ya tiene PDF y XML." } as const;
    }
  }
  if (radications.length !== 1) return { error: "El evento de radicación falta o es ambiguo." } as const;
  const metadata = radications[0].metadata;
  if ((!repair || metadata.source != null) && metadata.source !== "correo") {
    return { error: "La radicación no identifica un origen de correo válido." } as const;
  }
  const eventMailbox = typeof metadata.mailbox === "string" ? metadata.mailbox.trim() : "";
  const mailbox = eventMailbox || (repair && (metadata.mailbox == null || typeof metadata.mailbox === "string") ? invoice.mailbox.trim() : "");
  const messageId = typeof metadata.messageId === "string" && metadata.messageId.trim() ? metadata.messageId : "";
  const attachmentId = typeof metadata.attachmentId === "string" && metadata.attachmentId.trim() ? metadata.attachmentId : "";
  if (!mailbox || (repair && !/^[^@\s]+@[^@\s]+$/.test(mailbox)) ||
      (metadata.messageId != null && typeof metadata.messageId !== "string") ||
      (metadata.attachmentId != null && typeof metadata.attachmentId !== "string") ||
      (!repair && (!messageId || !attachmentId))) {
    return { error: "La radicación no contiene los datos completos del buzón." } as const;
  }
  if ((messageId && messageId !== invoice.sourceMessageId) || (attachmentId && attachmentId !== invoice.sourceAttachmentId) ||
      mailbox.toLowerCase() !== invoice.mailbox.trim().toLowerCase()) {
    return { error: "Los datos de origen de la factura y la radicación no coinciden." } as const;
  }
  return { metadata: { mailbox, messageId, attachmentId, search: repair && (!messageId || !attachmentId) }, files, primary } as const;
}

async function recoverInvoice(invoice: Invoice, actor: Actor, dryRun: boolean, token: string): Promise<RecoveryResult> {
  const result: RecoveryResult = { id: invoice.id, factura: invoice.number, correoEncontrado: null, adjuntoEncontrado: null, archivos: [], estado: "omitida" };
  const created = creationTime(invoice.createdAt);
  if (!Number.isFinite(created)) return { ...result, detalle: "Fecha de creación inválida." };
  if (created < cutoff) return { ...result, detalle: "Factura creada antes del período solicitado." };
  const eligibility = await inspectEligibility(invoice);
  if ("error" in eligibility) return { ...result, detalle: eligibility.error };
  const { metadata } = eligibility;
  const base = `https://graph.microsoft.com/v1.0/users/${encodeURIComponent(metadata.mailbox)}/messages/${encodeURIComponent(metadata.messageId)}`;
  try {
    await graphJson<{ id: string }>(`${base}?$select=id`, token, "consultar_correo");
    result.correoEncontrado = true;
    const attachment = await graphJson<{ name?: string; contentBytes?: string; size?: number }>(
      `${base}/attachments/${encodeURIComponent(metadata.attachmentId)}`, token, "descargar_adjunto",
    );
    result.adjuntoEncontrado = true;
    if (!attachment.name?.toLowerCase().endsWith(".zip") || !attachment.contentBytes) throw new Error("El adjunto no es un ZIP descargable.");
    if ((attachment.size ?? 0) > 25 * 1024 * 1024 || attachment.contentBytes.length > 36 * 1024 * 1024) throw new Error("El ZIP supera el límite de tamaño.");
    const archive = extractRecoveryArchive(new Uint8Array(Buffer.from(attachment.contentBytes, "base64")), invoice.cufe);
    const basename = invoiceFilenameBase({
      issueDate: archive.issueDate, receivedAt: invoice.receivedAt, prefix: invoice.prefix,
      folio: invoice.folio, number: invoice.number, supplier: invoice.supplier,
    });
    const kinds = ["pdf", "xml"] as const;
    const missing = kinds.filter((kind) => !eligibility.primary.some((file) => file.fileKind === kind));
    result.archivos = missing.map((kind) => `${basename}.${kind}`);
    result.estado = dryRun ? "previsualizada" : "en_proceso";
    if (dryRun) return result;

    for (const kind of missing) {
      const current = await inspectEligibility(invoice);
      if ("error" in current || current.primary.some((file) => file.fileKind === kind)) {
        return { ...result, estado: "interrumpida", detalle: "Los archivos de la factura cambiaron durante la recuperación." };
      }
      const folder = existingInvoiceFolder(current.files) || basename;
      const id = crypto.randomUUID();
      const key = `invoices/${folder}/${basename}.${kind}`;
      const content = archive[kind].content;
      const contentType = kind === "pdf" ? "application/pdf" : "application/xml";
      let stored: { filename: string; objectKey: string };
      try {
        stored = await uploadNewDocument(key, content, contentType, true, id);
      } catch {
        return { ...result, estado: "interrumpida", detalle: "No se pudo confirmar la carga. Conciliar en SharePoint antes de reintentar.", conciliacion: [key, ...["", "-2", "-3"].map((suffix) => `invoices/${folder}/${basename}-${id}${suffix}.${kind}`)] };
      }
      const rechecked = await inspectEligibility(invoice);
      if ("error" in rechecked || rechecked.primary.some((file) => file.fileKind === kind)) {
        return { ...result, estado: "interrumpida", detalle: "Los archivos cambiaron después de la carga. Conciliar en SharePoint.", conciliacion: [stored.objectKey] };
      }
      try {
        await insertInvoiceFileWithEventQuery({ id, invoiceId: invoice.id, filename: stored.filename, fileKind: kind, contentType, objectKey: stored.objectKey, size: content.byteLength }, {
          type: invoiceEventTypes.documentUploaded, actor, fromStage: invoice.stage, fromRole: invoice.currentRole,
          toStage: invoice.stage, toRole: invoice.currentRole, area: invoice.area || null,
          origin: "admin", reason: recoveryReason,
          metadata: { source: "recuperacion_buzon", filename: stored.filename, fileKind: kind, messageId: metadata.messageId, attachmentId: metadata.attachmentId },
        });
      } catch {
        return { ...result, estado: "interrumpida", detalle: "Falló el registro en base de datos. Conciliar en SharePoint antes de reintentar.", conciliacion: [stored.objectKey] };
      }
    }
    result.estado = "recuperada";
    return result;
  } catch (error) {
    if (error instanceof MailGraphError) {
      if (error.status === 404 && error.operation === "consultar_correo") result.correoEncontrado = false;
      if (error.status === 404 && error.operation === "descargar_adjunto") result.adjuntoEncontrado = false;
      return { ...result, detalle: error.message };
    }
    return { ...result, detalle: error instanceof Error ? error.message : "No se pudo procesar el adjunto." };
  }
}

async function repairInvoice(invoice: Invoice, actor: Actor, dryRun: boolean, getToken: () => Promise<string>) {
  const result: {
    id: string; numeroActual: string; numeroNuevo: string | null; cufeVerificado: boolean;
    archivosSubir: Array<{ tipo: string; ruta: string }>;
    archivosReemplazar: Array<{ id: string; tipo: string; nombre: string; ruta: string }>;
    correo?: { fecha: string; asunto: string | null; adjunto: string };
    estado: string; detalle?: string; conciliacion?: string[];
  } = {
    id: invoice.id, numeroActual: invoice.number, numeroNuevo: null, cufeVerificado: false,
    archivosSubir: [], archivosReemplazar: [], estado: "omitida",
  };
  const [shared] = await getDb().select({ id: invoiceRecords.id }).from(invoiceRecords).where(and(
    eq(invoiceRecords.id, invoice.id),
    sharedPrimaryFilePredicate(invoice.id, invoice.cufe ?? ""),
  )).limit(1);
  if (!shared) return { ...result, detalle: "No comparte archivo con otra factura de CUFE diferente." };
  const eligibility = await inspectEligibility(invoice, true);
  if ("error" in eligibility) return { ...result, detalle: eligibility.error };
  result.archivosReemplazar = eligibility.primary.map((file) => ({
    id: file.id, tipo: file.fileKind, nombre: file.filename, ruta: file.objectKey,
  }));
  const { metadata } = eligibility;
  try {
    const token = await getToken();
    let located: LocatedRecoveryMail;
    if (metadata.search) {
      located = await searchRecoveryMail({
        mailbox: metadata.mailbox, receivedAt: creationTime(invoice.receivedAt),
        cufe: invoice.cufe, supplierNit: invoice.supplierNit, token,
      });
      if ((metadata.messageId && metadata.messageId !== located.messageId) ||
          (metadata.attachmentId && metadata.attachmentId !== located.attachmentId)) {
        throw new Error("El correo o adjunto encontrado contradice los datos de la radicación.");
      }
    } else {
      const base = `https://graph.microsoft.com/v1.0/users/${encodeURIComponent(metadata.mailbox)}/messages/${encodeURIComponent(metadata.messageId)}`;
      const message = await graphJson<{ id?: string; subject?: string | null; receivedDateTime?: string }>(
        `${base}?$select=id,subject,receivedDateTime`, token, "consultar_correo",
      );
      if (message.id !== metadata.messageId || typeof message.receivedDateTime !== "string" ||
          !Number.isFinite(Date.parse(message.receivedDateTime)) ||
          (message.subject !== null && typeof message.subject !== "string")) {
        throw new Error("El correo original no contiene fecha o asunto verificables.");
      }
      const attachment = await graphJson<{ name?: string; contentBytes?: string; size?: number }>(
        `${base}/attachments/${encodeURIComponent(metadata.attachmentId)}`, token, "descargar_adjunto",
      );
      const bytes = recoveryAttachmentBytes(attachment);
      if (!attachment.name) throw new Error("El adjunto no tiene nombre verificable.");
      located = {
        mailbox: metadata.mailbox, messageId: metadata.messageId, attachmentId: metadata.attachmentId,
        fecha: message.receivedDateTime, asunto: message.subject ?? null, adjunto: attachment.name, bytes,
      };
    }
    result.correo = { fecha: located.fecha, asunto: located.asunto, adjunto: located.adjunto };
    const archive = extractRecoveryArchive(located.bytes, invoice.cufe);
    result.cufeVerificado = true;
    const identity = parseUblInvoiceNumber(archive.invoiceXml);
    result.numeroNuevo = identity.number;
    const folder = invoiceStorageFolder(`reparacion_${identity.number}`, invoice.id);
    const basename = `${invoiceFilenameBase({
      issueDate: archive.issueDate, receivedAt: invoice.receivedAt, ...identity, supplier: invoice.supplier,
    })}_${invoice.id}`;
    const keys = { pdf: `invoices/${folder}/${basename}.pdf`, xml: `invoices/${folder}/${basename}.xml` };
    result.archivosSubir = (["pdf", "xml"] as const).map((tipo) => ({ tipo, ruta: keys[tipo] }));
    result.estado = "previsualizada";
    if (dryRun) return result;

    const pdfId = crypto.randomUUID();
    const xmlId = crypto.randomUUID();
    const possibleKeys = (kind: "pdf" | "xml", id: string) => [
      keys[kind], ...["", "-2", "-3"].map((suffix) => `invoices/${folder}/${basename}-${id}${suffix}.${kind}`),
    ];
    const reconciliation = [`invoices/${folder}`, ...possibleKeys("pdf", pdfId), ...possibleKeys("xml", xmlId)];
    try {
      await createExclusiveInvoiceFolder(folder);
      const pdf = await uploadNewDocument(keys.pdf, archive.pdf.content, "application/pdf", false, pdfId);
      const xml = await uploadNewDocument(keys.xml, archive.xml.content, "application/xml", false, xmlId);
      const previousPdf = eligibility.primary.find((file) => file.fileKind === "pdf");
      const previousXml = eligibility.primary.find((file) => file.fileKind === "xml");
      if (!previousPdf || !previousXml) throw new Error("No se pudieron identificar los archivos anteriores.");
      const rows = await repairInvoiceFilesWithEventQuery({
        invoice, previousPdf, previousXml,
        pdf: { id: pdfId, invoiceId: invoice.id, filename: pdf.filename, fileKind: "pdf", contentType: "application/pdf", objectKey: pdf.objectKey, size: archive.pdf.content.byteLength },
        xml: { id: xmlId, invoiceId: invoice.id, filename: xml.filename, fileKind: "xml", contentType: "application/xml", objectKey: xml.objectKey, size: archive.xml.content.byteLength },
        ...identity,
        event: {
          type: invoiceEventTypes.fileCorrection, actor, fromStage: invoice.stage, fromRole: invoice.currentRole,
          toStage: invoice.stage, toRole: invoice.currentRole, area: invoice.area || null, origin: "admin", reason: repairReason,
          metadata: {
            source: "reparacion_archivos_compartidos", numeroAnterior: invoice.number, numeroNuevo: identity.number,
            prefixAnterior: invoice.prefix, folioAnterior: invoice.folio, previousFileId: previousPdf.id,
            archivosAnteriores: result.archivosReemplazar, archivosNuevos: [pdf, xml],
            mailbox: located.mailbox, messageId: located.messageId, attachmentId: located.attachmentId,
            localizacion: metadata.search ? "busqueda_cufe_nit" : "radicacion",
            correo: result.correo,
          },
        },
      });
      if (rows.rows.length !== 1) throw new Error("La factura o sus archivos cambiaron durante la reparación.");
      result.archivosSubir = [{ tipo: "pdf", ruta: pdf.objectKey }, { tipo: "xml", ruta: xml.objectKey }];
      result.estado = "reparada";
      return result;
    } catch (error) {
      console.error("Reparación de archivos interrumpida; requiere conciliación.", { invoiceId: invoice.id, sqlState: databaseErrorCode(error) });
      return { ...result, estado: "interrumpida", detalle: "No se confirmó la reparación. Conciliar la carpeta y la base de datos antes de reintentar.", conciliacion: reconciliation };
    }
  } catch (error) {
    console.error("No se pudo verificar el correo original para reparación.", { invoiceId: invoice.id, error });
    return { ...result, detalle: error instanceof Error ? error.message : "No se pudo verificar el adjunto." };
  }
}

export async function POST(request: Request) {
  const user = await requireApiUser(["Administrador"], request);
  if (user instanceof Response) return user;
  let input: { modo?: unknown; dryRun?: unknown; confirmacion?: unknown; ids?: unknown; despuesDe?: unknown };
  try {
    const body = await request.text();
    input = body.trim() ? JSON.parse(body) : {};
    if (!input || typeof input !== "object" || Array.isArray(input)) throw new Error();
  } catch {
    return Response.json({ error: "El cuerpo debe ser un objeto JSON válido." }, { status: 400 });
  }
  if (input.dryRun !== undefined && typeof input.dryRun !== "boolean") return Response.json({ error: "dryRun debe ser booleano." }, { status: 400 });
  const dryRun = input.dryRun !== false;
  const ids = input.ids;
  if (input.modo !== undefined && input.modo !== "reparar" && input.modo !== "reparar_contecar") {
    return Response.json({ error: "Modo no válido." }, { status: 400 });
  }
  if (input.modo === "reparar" || input.modo === "reparar_contecar") {
    if (!Array.isArray(ids) || !ids.length || ids.length > batchSize ||
        ids.some((id) => typeof id !== "string" || !id.trim() || id !== id.trim() || id.length > 200) || new Set(ids).size !== ids.length ||
        input.despuesDe !== undefined) {
      return Response.json({ error: "Indica entre uno y diez IDs distintos, sin espacios extremos ni cursor." }, { status: 400 });
    }
    const repairConfirmation = input.modo === "reparar_contecar" ? "REPARAR CONTECAR" : "REPARAR ARCHIVOS";
    if (!dryRun && input.confirmacion !== repairConfirmation) {
      return Response.json({ error: `La ejecución requiere confirmacion '${repairConfirmation}'.` }, { status: 400 });
    }
    if (!dryRun && !isDocumentStorageConfigured()) return Response.json({ error: "El almacenamiento no está configurado." }, { status: 503 });
    try {
      const eligibleIds = ids.filter((id) => id !== excludedInvoiceId);
      const rows = eligibleIds.length ? await getDb().select().from(invoiceRecords).where(inArray(invoiceRecords.id, eligibleIds)) : [];
      let token: Promise<string> | undefined;
      const getToken = () => token ??= getMicrosoftGraphToken();
      const resultados = [];
      let interrupted = false;
      for (const id of ids) {
        if (id === excludedInvoiceId) {
          resultados.push({ id, estado: "omitida", detalle: "Factura excluida de la reparación." });
          continue;
        }
        if (interrupted) {
          resultados.push({ id, estado: "omitida", detalle: "Lote detenido por una reparación interrumpida; conciliar antes de continuar." });
          continue;
        }
        const invoice = rows.find((row) => row.id === id);
        const result = invoice ? await repairInvoice(invoice, user, dryRun, getToken) : { id, estado: "omitida", detalle: "La factura no existe." };
        resultados.push(result);
        interrupted = result.estado === "interrumpida";
      }
      return Response.json({ modo: input.modo, dryRun, resultados });
    } catch (error) {
      console.error("No fue posible consultar las facturas para reparación.", error);
      return Response.json({ error: "No fue posible consultar las facturas o conectar con Microsoft Graph." }, { status: 500 });
    }
  }
  if (!dryRun && (input.confirmacion !== confirmation || !Array.isArray(ids) || !ids.length || ids.length > batchSize || ids.some((id) => typeof id !== "string" || !id || id.length > 200) || new Set(ids).size !== ids.length)) {
    return Response.json({ error: `La ejecución requiere confirmacion '${confirmation}' y entre 1 y ${batchSize} IDs distintos.` }, { status: 400 });
  }
  if (input.despuesDe !== undefined && (typeof input.despuesDe !== "string" || input.despuesDe.length > 200)) return Response.json({ error: "Cursor inválido." }, { status: 400 });
  if (!dryRun && !isDocumentStorageConfigured()) return Response.json({ error: "El almacenamiento no está configurado." }, { status: 503 });
  try {
    const db = getDb();
    const candidate = or(
      sql`not exists (select 1 from ${invoiceFiles} where ${invoiceFiles.invoiceId} = ${invoiceRecords.id} and ${invoiceFiles.fileKind} in ('pdf', 'xml'))`,
      sql`(exists (select 1 from ${invoiceEvents} where ${invoiceEvents.invoiceId} = ${invoiceRecords.id} and ${invoiceEvents.origin} = 'admin' and ${invoiceEvents.reason} = ${recoveryReason} and ${invoiceEvents.metadata}->>'source' = 'recuperacion_buzon')
        and (not exists (select 1 from ${invoiceFiles} where ${invoiceFiles.invoiceId} = ${invoiceRecords.id} and ${invoiceFiles.fileKind} = 'pdf')
          or not exists (select 1 from ${invoiceFiles} where ${invoiceFiles.invoiceId} = ${invoiceRecords.id} and ${invoiceFiles.fileKind} = 'xml')))`,
    );
    const rows = await db.select().from(invoiceRecords).where(and(
      candidate,
      dryRun && typeof input.despuesDe === "string" ? gt(invoiceRecords.id, input.despuesDe) : undefined,
      !dryRun ? inArray(invoiceRecords.id, ids as string[]) : undefined,
    )).orderBy(invoiceRecords.id).limit(dryRun ? batchSize + 1 : batchSize);
    const page = rows.slice(0, batchSize);
    const token = page.length ? await getMicrosoftGraphToken() : "";
    const resultados: RecoveryResult[] = [];
    for (const invoice of page) resultados.push(await recoverInvoice(invoice, user, dryRun, token));
    if (!dryRun) for (const id of ids as string[]) {
      if (!page.some((invoice) => invoice.id === id)) resultados.push({ id, factura: "", correoEncontrado: null, adjuntoEncontrado: null, archivos: [], estado: "omitida", detalle: "La factura ya no cumple los criterios o no existe." });
    }
    return Response.json({ dryRun, resultados, siguiente: dryRun && rows.length > batchSize ? page.at(-1)?.id : null });
  } catch {
    console.error("No fue posible consultar las facturas para recuperación.");
    return Response.json({ error: "No fue posible consultar las facturas o conectar con Microsoft Graph." }, { status: 500 });
  }
}
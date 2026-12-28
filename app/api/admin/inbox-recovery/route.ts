import { and, eq, gt, inArray, or, sql } from "drizzle-orm";
import { getDb } from "@/db";
import { invoiceEvents, invoiceFiles, invoiceRecords } from "@/db/schema";
import { requireApiUser } from "@/lib/api-auth";
import { isDocumentStorageConfigured, uploadNewDocument } from "@/lib/document-storage";
import { invoiceFilenameBase } from "@/lib/document-naming.js";
import { invoiceEventTypes } from "@/lib/invoice-event-types";
import { insertInvoiceFileWithEventQuery } from "@/lib/invoice-events";
import { extractRecoveryArchive } from "@/lib/inbox-recovery-archive";
import { getMicrosoftGraphToken } from "@/lib/microsoft-graph";

const recoveryReason = "Recuperación de archivos tras falla de carga";
const confirmation = "RECUPERAR ARCHIVOS";
const cutoff = Date.parse("2026-12-23T00:00:00-05:00");
const batchSize = 10;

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

class MailGraphError extends Error {
  constructor(public readonly status: number, public readonly operation: string, public readonly graphCode?: string) {
    super(`Microsoft Graph: ${operation}, HTTP ${status}${graphCode ? `, ${graphCode}` : ""}.`);
  }
}

async function graphJson<T>(url: string, token: string, operation: string): Promise<T> {
  const response = await fetch(url, { headers: { Authorization: `Bearer ${token}` }, cache: "no-store" });
  if (!response.ok) {
    let code: unknown;
    try { code = (await response.json())?.error?.code; } catch { code = undefined; }
    const graphCode = typeof code === "string" && /^[a-zA-Z][a-zA-Z0-9_]{0,63}$/.test(code) ? code : undefined;
    console.error("Error de Microsoft Graph", { operation, status: response.status, graphCode: graphCode ?? "no_disponible" });
    throw new MailGraphError(response.status, operation, graphCode);
  }
  return await response.json() as T;
}

function creationTime(value: string) {
  const normalized = value.trim().replace(" ", "T");
  const zoned = /(?:[zZ]|[+-]\d{2}(?::?\d{2})?)$/.test(normalized) && normalized.includes("T");
  const timestamp = zoned ? normalized.replace(/([+-]\d{2})$/, "$1:00") : `${normalized}${normalized.includes("T") ? "" : "T00:00:00"}-05:00`;
  return Date.parse(timestamp);
}

async function inspectEligibility(invoice: Invoice) {
  const db = getDb();
  const [events, files] = await Promise.all([
    db.select().from(invoiceEvents).where(eq(invoiceEvents.invoiceId, invoice.id)),
    db.select().from(invoiceFiles).where(eq(invoiceFiles.invoiceId, invoice.id)),
  ]);
  const radications = events.filter((event) => event.eventType === invoiceEventTypes.radication);
  const recovered = events.some((event) => event.origin === "admin" && event.reason === recoveryReason && event.metadata.source === "recuperacion_buzon");
  const primary = files.filter((file) => file.fileKind === "pdf" || file.fileKind === "xml");
  if (primary.length && !recovered) return { error: "La factura ya tiene archivos primarios y no pertenece a una recuperación parcial." } as const;
  if (primary.some((file) => file.fileKind === "pdf") && primary.some((file) => file.fileKind === "xml")) {
    return { error: "La factura ya tiene PDF y XML." } as const;
  }
  if (radications.length !== 1) return { error: "El evento de radicación falta o es ambiguo." } as const;
  const metadata = radications[0].metadata;
  if (metadata.source !== "correo" || typeof metadata.mailbox !== "string" || !metadata.mailbox.trim() ||
      typeof metadata.messageId !== "string" || !metadata.messageId ||
      typeof metadata.attachmentId !== "string" || !metadata.attachmentId) {
    return { error: "La radicación no contiene los datos completos del buzón." } as const;
  }
  if (metadata.messageId !== invoice.sourceMessageId || metadata.attachmentId !== invoice.sourceAttachmentId ||
      metadata.mailbox.trim().toLowerCase() !== invoice.mailbox.trim().toLowerCase()) {
    return { error: "Los datos de origen de la factura y la radicación no coinciden." } as const;
  }
  return { metadata: { mailbox: metadata.mailbox.trim(), messageId: metadata.messageId, attachmentId: metadata.attachmentId }, files, primary } as const;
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
      const folder = current.files[0]?.objectKey.split("/")[1] || basename;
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

export async function POST(request: Request) {
  const user = await requireApiUser(["Administrador"], request);
  if (user instanceof Response) return user;
  let input: { dryRun?: unknown; confirmacion?: unknown; ids?: unknown; despuesDe?: unknown };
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
import { and, DrizzleQueryError, eq, sql } from "drizzle-orm";
import { unzipSync, strFromU8 } from "fflate";
import { getDb } from "@/db";
import { requireApiUser } from "@/lib/api-auth";
import { isDocumentStorageConfigured, uploadDocument, uploadNewDocument } from "@/lib/document-storage";
import { accountCollectionFilenameBase, invoiceFilenameBase } from "@/lib/document-naming.js";
import { getMicrosoftGraphToken } from "@/lib/microsoft-graph";
import { normalizeZip64EntryHeaders } from "@/lib/zip64";
import { insertInvoiceFileWithEventQuery, insertInvoiceWithEventQuery, updateInvoiceWithEvent } from "@/lib/invoice-events";
import { databaseErrorCode } from "@/lib/db-errors";
import { invoiceEventTypes } from "@/lib/invoice-event-types";
import { invoiceStartDate, isInvoiceExcluded } from "@/lib/invoice-visibility";
import { normalizeNit } from "@/lib/dian-identifiers";
import { inspectReceivedDocument } from "@/lib/received-document-xml";
import { cufeConflictMessage, findInvoiceByCufe, findInvoiceBySourceKey } from "@/lib/invoice-identity";
import { documentCounters, ingestionMessages, invoiceFiles, invoiceRecords } from "@/db/schema";

const expectedRecipientNit = "901373083";
const defaultExcludedSenders = "auxiliar.contable@cofinet.com.au";
const ownNitSkipPrefix = "Factura omitida: NIT emisor propio ";

async function registerUploadedInboxFile(
  values: Parameters<typeof insertInvoiceFileWithEventQuery>[0],
  event: Parameters<typeof insertInvoiceFileWithEventQuery>[1],
) {
  try {
    await insertInvoiceFileWithEventQuery(values, event);
  } catch (error) {
    console.error("Verificar el archivo del buzón en SharePoint tras el fallo de registro:", values.objectKey);
    throw error;
  }
}

type GraphMessage = {
  id: string;
  subject?: string;
  receivedDateTime: string;
  hasAttachments?: boolean;
  from?: { emailAddress?: { address?: string } } | null;
};

type GraphMessagesPage = {
  value: GraphMessage[];
  "@odata.nextLink"?: string;
};

type GraphAttachment = {
  id: string;
  name?: string;
  contentType?: string;
  size?: number;
  isInline?: boolean;
  "@odata.type"?: string;
  contentBytes?: string;
};

type SupportMetadata = {
  documentType: "Cuenta de cobro" | "Documento soporte";
  recipientNit: string;
  supplierNit: string;
  supplierName: string;
  reference: string;
  destination: "CXP" | "LEGALIZACIONES";
};

type ParsedInvoice = {
  number: string;
  prefix: string;
  folio: string;
  supplier: string;
  supplierNit: string;
  amount: number;
  issueDate: string;
  dueDate: string | null;
  dueSource: string;
  recipientName: string;
  recipientNit: string;
  paymentTerm: string | null;
  documentType: "Factura electrónica" | "Nota crédito" | "Nota débito" | "Documento equivalente";
  description: string;
  cufe: string | null;
};

type IngestionResult =
  | { status: "processed"; invoiceId: string }
  | { status: "skipped"; reason: string }
  | { status: "rejected"; reason: string };

function configuration() {
  return {
    mailbox: process.env.INVOICE_MAILBOX_ADDRESS?.trim() || "",
    tenantId: process.env.GRAPH_TENANT_ID?.trim() || "",
    clientId: process.env.GRAPH_CLIENT_ID?.trim() || "",
    clientSecret: process.env.GRAPH_CLIENT_SECRET?.trim() || "",
    mailboxStartDate: invoiceStartDate,
    excludedSenders: new Set((process.env.INBOX_EXCLUDED_SENDERS ?? defaultExcludedSenders)
      .split(",").map((sender) => sender.trim().toLowerCase()).filter(Boolean)),
    ownCompanyNit: normalizeNit(process.env.OWN_COMPANY_NIT ?? ""),
  };
}

function isCronRequest(request: Request) {
  const secret = process.env.CRON_SECRET?.trim();
  return Boolean(secret && request.headers.get("authorization") === `Bearer ${secret}`);
}

function decodeXmlEntities(value: string) {
  return value
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/<[^>]+>/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, code: string) => String.fromCharCode(Number(code)))
    .replace(/&#x([0-9a-f]+);/gi, (_, code: string) => String.fromCharCode(parseInt(code, 16)))
    .replace(/\s+/g, " ")
    .trim();
}

function tagPattern(tag: string) {
  return new RegExp(`<(?:(?:[A-Za-z_][\\w.-]*):)?${tag}\\b[^>]*>([\\s\\S]*?)<\\/(?:(?:[A-Za-z_][\\w.-]*):)?${tag}>`, "i");
}

function extractTag(scope: string, tag: string) {
  const match = scope.match(tagPattern(tag));
  return match ? decodeXmlEntities(match[1]) : "";
}

function extractTags(scope: string, tag: string) {
  const pattern = new RegExp(`<(?:(?:[A-Za-z_][\\w.-]*):)?${tag}\\b[^>]*>([\\s\\S]*?)<\\/(?:(?:[A-Za-z_][\\w.-]*):)?${tag}>`, "gi");
  return [...scope.matchAll(pattern)].map((match) => decodeXmlEntities(match[1]));
}

function extractBlock(scope: string, tag: string) {
  const match = scope.match(new RegExp(`<(?:(?:[A-Za-z_][\\w.-]*):)?${tag}\\b[\\s\\S]*?<\\/(?:(?:[A-Za-z_][\\w.-]*):)?${tag}>`, "i"));
  return match?.[0] ?? "";
}

function extractPartyBlock(scope: string, tag: string) {
  const pattern = new RegExp(`<(?:(?:[A-Za-z_][\\w.-]*):)?${tag}\\b[\\s\\S]*?<\\/(?:(?:[A-Za-z_][\\w.-]*):)?${tag}>`, "gi");
  const blocks = [...scope.matchAll(pattern)].map((match) => match[0]);
  return blocks.find((block) => extractTag(block, "RegistrationName") && extractTag(block, "CompanyID")) ??
    blocks.at(-1) ??
    "";
}

function extractInvoiceXml(rawXml: string) {
  const document = rawXml.match(new RegExp(`<(?:(?:[A-Za-z_][\\w.-]*):)?(?:Invoice|CreditNote|DebitNote)\\b[\\s\\S]*?<\\/(?:(?:[A-Za-z_][\\w.-]*):)?(?:Invoice|CreditNote|DebitNote)>`, "i"));
  return document?.[0] ?? rawXml;
}

function parseAmount(value: string) {
  const normalized = value.replace(/\s/g, "").replace(/,(?=\d{3}(?:\D|$))/g, "");
  const parsed = Number(normalized);
  return Number.isFinite(parsed) ? Math.round(parsed) : 0;
}

function parseInvoice(rawXml: string): ParsedInvoice {
  const xml = extractInvoiceXml(rawXml);
  const supplierBlock = extractPartyBlock(xml, "AccountingSupplierParty");
  const customerBlock = extractPartyBlock(xml, "AccountingCustomerParty");
  const numberValue = extractTag(xml, "ID");
  const prefixFromXml = extractTag(xml, "Prefix");
  const fallbackNumber = extractTag(rawXml, "ParentDocumentID");
  const rawNumber = numberValue && !/^[0-9a-f]{64}$/i.test(numberValue) ? numberValue : fallbackNumber;
  const numberMatch = rawNumber.match(/^([A-Za-z]+)[-\s]?(\d+)$/);
  const prefix = prefixFromXml || numberMatch?.[1] || "";
  const folio = numberMatch?.[2] || rawNumber;
  const number = prefix && folio && !rawNumber.includes("-") ? `${prefix}-${folio}` : rawNumber || folio;
  const dueDate = extractTag(xml, "PaymentDueDate") || extractTag(xml, "DueDate") || null;
  const issueDate = extractTag(xml, "IssueDate");
  const invoiceLine = extractBlock(xml, "InvoiceLine") || extractBlock(xml, "CreditNoteLine") || extractBlock(xml, "DebitNoteLine");
  const invoiceTypeCode = extractTag(xml, "InvoiceTypeCode");
  const uuidValues = extractTags(xml, "UUID").filter((value) => value.length >= 60 && !/CUDE/i.test(value));
  const paymentDue = dueDate ? `Vencimiento ${dueDate.split("-").reverse().join("/")}` : null;
  const documentType = /<(?:(?:[A-Za-z_][\\w.-]*):)?CreditNote\\b/i.test(xml)
    ? "Nota crédito"
    : /<(?:(?:[A-Za-z_][\\w.-]*):)?DebitNote\\b/i.test(xml)
      ? "Nota débito"
      : invoiceTypeCode.startsWith("03")
        ? "Documento equivalente"
        : "Factura electrónica";

  return {
    number,
    prefix,
    folio,
    supplier: extractTag(supplierBlock, "RegistrationName") || "Proveedor no identificado",
    supplierNit: normalizeNit(extractTag(supplierBlock, "CompanyID")),
    amount: parseAmount(extractTag(xml, "PayableAmount")),
    issueDate,
    dueDate,
    dueSource: dueDate ? "XML" : "No registrada",
    recipientName: extractTag(customerBlock, "RegistrationName") || "Destinatario no identificado",
    recipientNit: normalizeNit(extractTag(customerBlock, "CompanyID")),
    paymentTerm: paymentDue,
    documentType,
    description: extractTag(invoiceLine, "Description") || "Detalle no informado en el XML.",
    cufe: uuidValues[0] ?? null,
  };
}

function decodeBase64(value: string) {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

function safeFilename(value: string) {
  const base = value.split(/[\\/]/).pop() || "archivo";
  return base.replace(/[^a-zA-Z0-9._-]/g, "_").slice(0, 180);
}

function fileKind(filename: string) {
  const lower = filename.toLowerCase();
  if (lower.endsWith(".pdf")) return "pdf";
  if (lower.endsWith(".xml")) return "xml";
  return "support";
}

function subjectField(subject: string, names: string[]) {
  const namePattern = names.join("|");
  const match = subject.match(new RegExp(`(?:^|[|\\s])(?:${namePattern})\\s*[:=]\\s*([^|]+?)(?=\\s+(?:[A-Z_]+\\s*[:=])|\\s*\\||$)`, "i"));
  return match?.[1]?.trim() || "";
}

function parseSupportSubject(subject: string): SupportMetadata | null {
  const normalized = subject.trim();
  if (!/(?:\[GD\])?\s*(?:\[SOPORTE\]|CUENTA(?:[_\s]+DE)?[_\s]+COBRO|DOCUMENTO[_\s]+SOPORTE)/i.test(normalized)) return null;
  const documentType = /DOCUMENTO[_\s]+SOPORTE/i.test(normalized) && !/CUENTA(?:[_\s]+DE)?[_\s]+COBRO/i.test(normalized) ? "Documento soporte" : "Cuenta de cobro";
  const destination = /DESTINO\s*[:=]\s*LEGALIZACIONES/i.test(normalized) ? "LEGALIZACIONES" : "CXP";
  return {
    documentType,
    recipientNit: normalizeNit(subjectField(normalized, ["RECEPTOR_NIT", "NIT_RECEPTOR", "DESTINATARIO_NIT"])),
    supplierNit: normalizeNit(subjectField(normalized, ["PROVEEDOR_NIT", "NIT_PROVEEDOR"])),
    supplierName: subjectField(normalized, ["PROVEEDOR", "RAZON_SOCIAL"]) || "Proveedor de cuenta de cobro",
    reference: subjectField(normalized, ["REF", "REFERENCIA", "NUMERO", "NÚMERO"]),
    destination,
  };
}

function sourceKeyFor(invoice: ParsedInvoice) {
  return invoice.cufe || `${invoice.recipientNit}:${invoice.prefix}:${invoice.folio}`;
}

async function nextAccountCollectionNumber() {
  const [counter] = await getDb()
    .insert(documentCounters)
    .values({ key: "account_collection", value: 1 })
    .onConflictDoUpdate({
      target: documentCounters.key,
      set: { value: sql`${documentCounters.value} + 1` },
    })
    .returning({ value: documentCounters.value });
  if (!counter) throw new Error("No fue posible asignar el consecutivo de la cuenta de cobro.");
  return `CC-${String(counter.value).padStart(6, "0")}`;
}

async function graphJson<T>(url: string, token: string): Promise<T> {
  const response = await fetch(url, { headers: { Authorization: `Bearer ${token}` } });
  if (!response.ok) {
    let code: unknown;
    try { code = (await response.json())?.error?.code; } catch { code = undefined; }
    const graphCode = typeof code === "string" && /^[a-zA-Z][a-zA-Z0-9_]{0,63}$/.test(code) ? code : undefined;
    console.error("Error de Microsoft Graph", { operation: "consultar_buzon", status: response.status, graphCode: graphCode ?? "no_disponible" });
    throw new Error(`Microsoft Graph respondió HTTP ${response.status}${graphCode ? `, ${graphCode}` : ""}.`);
  }
  return (await response.json()) as T;
}

async function getExistingMessage(messageId: string, attachmentId: string) {
  const db = getDb();
  const [row] = await db
    .select()
    .from(ingestionMessages)
    .where(and(eq(ingestionMessages.messageId, messageId), eq(ingestionMessages.attachmentId, attachmentId)))
    .limit(1);
  return row;
}

async function needsInvoiceMetadataRefresh(invoiceId: string) {
  const [invoice] = await getDb()
    .select({
      supplier: invoiceRecords.supplier,
      supplierNit: invoiceRecords.supplierNit,
      stage: invoiceRecords.stage,
      currentRole: invoiceRecords.currentRole,
    })
    .from(invoiceRecords)
    .where(eq(invoiceRecords.id, invoiceId))
    .limit(1);
  return Boolean(
    invoice &&
      invoice.stage === "Nueva" &&
      invoice.currentRole === "Radicador" &&
      (invoice.supplier === "Proveedor no identificado" || !invoice.supplierNit),
  );
}

async function markMessage(
  messageId: string,
  attachmentId: string,
  mailbox: string,
  message: GraphMessage,
  attachmentName: string,
  status: string,
  errorMessage: string | null,
  invoiceId: string | null,
) {
  const db = getDb();
  const existing = await getExistingMessage(messageId, attachmentId);
  const values = {
    messageId,
    attachmentId,
    mailbox,
    subject: message.subject || "",
    receivedAt: message.receivedDateTime,
    attachmentName,
    status,
    errorMessage,
    invoiceId,
    updatedAt: new Date().toISOString(),
  };
  if (existing) {
    await db.update(ingestionMessages).set(values).where(eq(ingestionMessages.id, existing.id));
  } else {
    await db.insert(ingestionMessages).values(values);
  }
}

async function ingestZip(
  bytes: Uint8Array,
  attachment: GraphAttachment,
  message: GraphMessage,
  mailbox: string,
  ownCompanyNit: string,
): Promise<IngestionResult> {
  const entries = unzipSync(normalizeZip64EntryHeaders(bytes));
  const files = Object.entries(entries)
    .filter(([name, content]) => !name.endsWith("/") && content.byteLength > 0)
    .map(([name, content]) => ({ name: safeFilename(name), content: content.slice(), kind: fileKind(name) }));
  const xmlFiles = files.filter((file) => file.kind === "xml").map((file) => {
    const xml = strFromU8(file.content);
    return { file, xml, inspection: inspectReceivedDocument(xml) };
  });
  const document = xmlFiles.find((item) => item.inspection.kind === "invoice") ??
    xmlFiles.find((item) => item.inspection.kind === "unknown") ?? xmlFiles[0];
  const pdfFile = files.find((file) => file.kind === "pdf");
  const supportMetadata = parseSupportSubject(message.subject || "");
  if (supportMetadata) throw new Error("Las cuentas de cobro deben enviarse como un único PDF, sin ZIP ni archivos adicionales.");
  if (!document) throw new Error("El ZIP de una factura electrónica debe contener al menos un PDF y un XML.");
  const xmlFile = document.file;

  if (document.inspection.kind === "applicationResponse") {
    const reason = "Documento ApplicationResponse omitido: no es una factura.";
    await markMessage(message.id, attachment.id, mailbox, message, attachment.name || "archivo.zip", "skipped", reason, null);
    return { status: "skipped", reason };
  }
  const parsed = parseInvoice(document.inspection.invoiceXml ?? document.xml);
  if (parsed.supplierNit === ownCompanyNit) {
    const reason = `${ownNitSkipPrefix}${ownCompanyNit}.`;
    await markMessage(message.id, attachment.id, mailbox, message, attachment.name || "archivo.zip", "skipped", reason, null);
    return { status: "skipped", reason };
  }
  if (!pdfFile) throw new Error("El ZIP de una factura electrónica debe contener al menos un PDF y un XML.");

  const db = getDb();
  const sourceKey = sourceKeyFor(parsed);
  const cufeMatch = parsed.cufe ? await findInvoiceByCufe(parsed.cufe) : { kind: "none" as const };
  if (cufeMatch.kind === "hidden" || cufeMatch.kind === "ambiguous") throw new Error(cufeConflictMessage(cufeMatch.kind));
  let existing = cufeMatch.kind === "active" ? cufeMatch.invoice : await findInvoiceBySourceKey(sourceKey);
  if (existing && isInvoiceExcluded(existing.workflowState)) throw new Error("La factura de origen está oculta. Solicita revisión a un administrador.");
  let invoiceId = existing?.id || crypto.randomUUID();
  const baseName = invoiceFilenameBase({
    issueDate: parsed.issueDate,
    receivedAt: message.receivedDateTime,
    prefix: parsed.prefix,
    folio: parsed.folio,
    number: parsed.number,
    supplier: parsed.supplier,
  });
  if (!existing) {
    const history = [
      "Documento recibido automáticamente desde el correo",
      `Buzón de origen: ${mailbox}`,
      `Archivo recibido: ${attachment.name || "archivo.zip"}`,
      `NIT destinatario leído desde el XML: ${parsed.recipientNit || "No informado"}`,
      parsed.dueDate ? "Fecha de vencimiento leída del XML" : "El XML no registra fecha de vencimiento",
    ];
    try {
      await insertInvoiceWithEventQuery({
        id: invoiceId,
        sourceKey,
        number: parsed.number,
        prefix: parsed.prefix,
        folio: parsed.folio,
        supplier: parsed.supplier,
        supplierNit: parsed.supplierNit,
        amount: parsed.amount,
        dueDate: parsed.dueDate,
        dueSource: parsed.dueSource,
        receivedAt: message.receivedDateTime,
        recipientName: parsed.recipientName,
        recipientNit: parsed.recipientNit,
        stage: "Nueva",
        currentRole: "Radicador",
        paymentTerm: parsed.paymentTerm,
        documentType: parsed.documentType,
        sourceSubject: message.subject || "",
        routingHint: "CXP",
        description: parsed.description,
        cufe: parsed.cufe,
        history: JSON.stringify(history),
        mailbox,
        sourceMessageId: message.id,
        sourceAttachmentId: attachment.id,
      }, {
        type: invoiceEventTypes.radication,
        actor: { email: null, name: "Recepción automática", role: "Sistema" },
        toStage: "Nueva",
        toRole: "Radicador",
        metadata: {
          source: "correo",
          mailbox,
          messageId: message.id,
          attachmentId: attachment.id,
          attachmentName: attachment.name || "archivo.zip",
          cufe: parsed.cufe,
        },
      });
    } catch (error) {
      if (databaseErrorCode(error) !== "23505" || !parsed.cufe) throw error;
      const concurrent = await findInvoiceByCufe(parsed.cufe);
      if (concurrent.kind !== "active") throw error;
      existing = concurrent.invoice;
      invoiceId = existing.id;
    }
  } else if (
    existing.stage === "Nueva" &&
    existing.currentRole === "Radicador" &&
    (existing.supplier === "Proveedor no identificado" || !existing.supplierNit)
  ) {
    const now = new Date();
    const [updated] = await updateInvoiceWithEvent({
      set: {
        supplier: parsed.supplier,
        supplierNit: parsed.supplierNit,
        recipientName: parsed.recipientName,
        recipientNit: parsed.recipientNit,
        updatedAt: now.toISOString(),
      },
      where: and(eq(invoiceRecords.id, existing.id), eq(invoiceRecords.updatedAt, existing.updatedAt)),
      event: {
        type: invoiceEventTypes.xmlMetadataUpdated,
        actor: { email: null, name: "Recepción automática", role: "Sistema" },
        fromStage: existing.stage,
        fromRole: existing.currentRole,
        toStage: existing.stage,
        toRole: existing.currentRole,
        area: existing.area || null,
        occurredAt: now,
        reason: "Metadatos del documento actualizados desde el XML recibido.",
        metadata: { source: "correo", messageId: message.id, attachmentId: attachment.id },
      },
    });
    if (!updated) throw new Error("El expediente cambió durante la actualización de metadatos. Inténtalo nuevamente.");
  }

  if (!isDocumentStorageConfigured()) throw new Error("El almacenamiento de documentos no está configurado.");
  const existingFiles = await db.select().from(invoiceFiles).where(eq(invoiceFiles.invoiceId, invoiceId));
  const existingNames = new Set(existingFiles.map((file) => file.filename));
  const storageFolder = existingFiles[0]?.objectKey.split("/")[1] || (existing ? "" : baseName);
  if (!storageFolder) throw new Error("La factura existente no tiene una carpeta de documentos identificable. Solicita revisión.");
  for (const file of files) {
    const isPrimaryDocument = file === pdfFile || file === xmlFile;
    const filename = isPrimaryDocument ? `${baseName}.${file.kind}` : file.name;
    if (
      existingNames.has(filename) ||
      (isPrimaryDocument && existingFiles.some((existingFile) => existingFile.fileKind === file.kind))
    ) continue;
    const id = crypto.randomUUID();
    const objectKey = `invoices/${storageFolder}/${isPrimaryDocument ? filename : `${id}-${filename}`}`;
    const contentType = file.kind === "pdf" ? "application/pdf" : file.kind === "xml" ? "application/xml" : "application/octet-stream";
    const stored = await uploadNewDocument(objectKey, file.content, contentType, !existing, id);
    await registerUploadedInboxFile({
      id,
      invoiceId,
      filename: stored.filename,
      fileKind: file.kind,
      contentType,
      objectKey: stored.objectKey,
      size: file.content.byteLength,
    }, {
      type: invoiceEventTypes.documentUploaded,
      actor: { email: null, name: "Recepción automática", role: "Sistema" },
      fromStage: existing?.stage ?? "Nueva",
      fromRole: existing?.currentRole ?? "Radicador",
      toStage: existing?.stage ?? "Nueva",
      toRole: existing?.currentRole ?? "Radicador",
      area: existing?.area || null,
      metadata: {
        filename: stored.filename,
        fileKind: file.kind,
        source: "correo",
        messageId: message.id,
        attachmentId: attachment.id,
      },
    });
    existingNames.add(stored.filename);
  }

  await markMessage(message.id, attachment.id, mailbox, message, attachment.name || "archivo.zip", "processed", null, invoiceId);
  return { status: "processed", invoiceId };
}

async function ingestSupport(
  files: { name: string; content: Uint8Array; kind: string }[],
  attachment: GraphAttachment,
  message: GraphMessage,
  mailbox: string,
  metadata: SupportMetadata,
): Promise<IngestionResult> {
  const pdfFile = files.find((file) => file.kind === "pdf");
  if (!pdfFile || files.length !== 1) throw new Error("La cuenta de cobro debe recibirse como un único PDF.");
  if (metadata.recipientNit !== expectedRecipientNit) {
    const reason = metadata.recipientNit ? `NIT receptor ${metadata.recipientNit} no coincide con ${expectedRecipientNit}.` : `El asunto debe incluir RECEPTOR_NIT=${expectedRecipientNit}.`;
    await markMessage(message.id, attachment.id, mailbox, message, attachment.name || pdfFile.name, "rejected", reason, null);
    return { status: "rejected", reason };
  }

  const db = getDb();
  const sourceKey = `support:${message.id}:${attachment.id}`;
  const [existing] = await db.select().from(invoiceRecords).where(eq(invoiceRecords.sourceKey, sourceKey)).limit(1);
  const invoiceId = existing?.id || crypto.randomUUID();
  const reference = metadata.reference || pdfFile.name.replace(/\.pdf$/i, "");
  const internalNumber = existing?.internalNumber || await nextAccountCollectionNumber();
  const baseName = accountCollectionFilenameBase({
    receivedAt: message.receivedDateTime,
    supplier: metadata.supplierName,
    internalNumber,
  });
  if (!existing) {
    const history = [
      "Documento soporte recibido automáticamente desde el correo",
      `Tipo identificado por asunto: ${metadata.documentType}`,
      `Buzón de origen: ${mailbox}`,
      `Asunto recibido: ${message.subject || "Sin asunto"}`,
      `NIT destinatario validado en el asunto: ${expectedRecipientNit}`,
      metadata.destination === "LEGALIZACIONES" ? "Marcado para revisión posterior en Legalizaciones" : "Marcado como documento con posible obligación de pago",
    ];
    await insertInvoiceWithEventQuery({
      id: invoiceId,
      sourceKey,
      number: internalNumber,
      prefix: "",
      folio: reference,
      internalNumber,
      supplier: metadata.supplierName,
      supplierNit: metadata.supplierNit,
      amount: 0,
      dueDate: null,
      dueSource: "No registrada en el soporte",
      receivedAt: message.receivedDateTime,
      recipientName: "INVERSORA ARCILAZA S.A.S.",
      recipientNit: expectedRecipientNit,
      stage: "Nueva",
      currentRole: "Radicador",
      paymentTerm: null,
      documentType: metadata.documentType,
      sourceSubject: message.subject || "",
      documentReference: reference,
      routingHint: metadata.destination,
      description: `${metadata.documentType} recibida para validación en Gestión Documental. El valor, fecha y la información del proveedor deben confirmarse en el PDF.`,
      cufe: null,
      history: JSON.stringify(history),
      mailbox,
      sourceMessageId: message.id,
      sourceAttachmentId: attachment.id,
    }, {
      type: invoiceEventTypes.radication,
      actor: { email: null, name: "Recepción automática", role: "Sistema" },
      toStage: "Nueva",
      toRole: "Radicador",
      metadata: {
        source: "correo",
        mailbox,
        messageId: message.id,
        attachmentId: attachment.id,
        attachmentName: attachment.name || pdfFile.name,
        destination: metadata.destination,
      },
    });
  } else if (!existing.internalNumber) {
    const now = new Date();
    const [updated] = await updateInvoiceWithEvent({
      set: { number: internalNumber, internalNumber, updatedAt: now.toISOString() },
      where: and(eq(invoiceRecords.id, invoiceId), eq(invoiceRecords.updatedAt, existing.updatedAt)),
      event: {
        type: invoiceEventTypes.collectionNumberAssigned,
        actor: { email: null, name: "Recepción automática", role: "Sistema" },
        fromStage: existing.stage,
        fromRole: existing.currentRole,
        toStage: existing.stage,
        toRole: existing.currentRole,
        area: existing.area || null,
        occurredAt: now,
        reason: "Consecutivo de cuenta de cobro actualizado desde el buzón.",
        metadata: { source: "correo", messageId: message.id, attachmentId: attachment.id },
      },
    });
    if (!updated) throw new Error("El expediente cambió durante la actualización de metadatos. Inténtalo nuevamente.");
  }

  if (!isDocumentStorageConfigured()) throw new Error("El almacenamiento de documentos no está configurado.");
  const existingFiles = await db.select().from(invoiceFiles).where(eq(invoiceFiles.invoiceId, invoiceId));
  const existingNames = new Set(existingFiles.map((file) => file.filename));
  const storageFolder = existingFiles[0]?.objectKey.split("/")[1] || baseName;
  for (const file of files) {
    const filename = `${baseName}.pdf`;
    if (existingNames.has(filename) || existingFiles.some((existingFile) => existingFile.fileKind === "pdf")) continue;
    const id = crypto.randomUUID();
    const objectKey = `invoices/${storageFolder}/${filename}`;
    const contentType = file.kind === "pdf" ? "application/pdf" : file.kind === "xml" ? "application/xml" : "application/octet-stream";
    await uploadDocument(objectKey, file.content, contentType);
    await registerUploadedInboxFile({
      id,
      invoiceId,
      filename,
      fileKind: file.kind,
      contentType,
      objectKey,
      size: file.content.byteLength,
    }, {
      type: invoiceEventTypes.documentUploaded,
      actor: { email: null, name: "Recepción automática", role: "Sistema" },
      fromStage: existing?.stage ?? "Nueva",
      fromRole: existing?.currentRole ?? "Radicador",
      toStage: existing?.stage ?? "Nueva",
      toRole: existing?.currentRole ?? "Radicador",
      area: existing?.area || null,
      metadata: {
        filename,
        fileKind: file.kind,
        source: "correo",
        messageId: message.id,
        attachmentId: attachment.id,
      },
    });
  }

  await markMessage(message.id, attachment.id, mailbox, message, attachment.name || pdfFile.name, "processed", null, invoiceId);
  return { status: "processed", invoiceId };
}

export async function GET(request: Request) {
  if (new URL(request.url).searchParams.get("cron") === "1") {
    if (!isCronRequest(request)) return Response.json({ error: "No autorizado." }, { status: 401 });
    return POST(new Request(request.url, {
      method: "POST",
      headers: { authorization: request.headers.get("authorization") ?? "" },
    }));
  }

  const user = await requireApiUser();
  if (user instanceof Response) return user;

  const { mailbox, tenantId, clientId, clientSecret, ownCompanyNit } = configuration();
  return Response.json({
    mailbox,
    configured: Boolean(mailbox && tenantId && clientId && clientSecret && /^\d+$/.test(ownCompanyNit)),
    provider: "Microsoft Graph",
    automaticReviewSeconds: 60,
  });
}

export async function POST(request: Request) {
  if (!isCronRequest(request)) {
    const user = await requireApiUser(["Administrador", "Radicador"], request);
    if (user instanceof Response) return user;
  }

  const { mailbox, tenantId, clientId, clientSecret, excludedSenders, ownCompanyNit } = configuration();
  if (!mailbox || !tenantId || !clientId || !clientSecret) {
    return Response.json(
      {
        error: "La conexión está pendiente de configuración. Se requieren las credenciales de Microsoft Graph y el consentimiento de administrador en Entra.",
        mailbox,
        configured: false,
      },
      { status: 503 },
    );
  }
  if (!process.env.DATABASE_URL || !isDocumentStorageConfigured()) {
    return Response.json({ error: "El almacenamiento permanente del aplicativo aún no está disponible.", mailbox }, { status: 503 });
  }
  if (!/^\d+$/.test(ownCompanyNit)) {
    return Response.json({ error: "Configura OWN_COMPANY_NIT con el NIT propio válido antes de sincronizar.", mailbox }, { status: 503 });
  }

  try {
    const token = await getMicrosoftGraphToken();
    const base = `https://graph.microsoft.com/v1.0/users/${encodeURIComponent(mailbox)}`;
    const mailboxStartDate = configuration().mailboxStartDate;
    const cutoffTime = Date.parse(`${mailboxStartDate}T00:00:00-05:00`);
    if (!Number.isFinite(cutoffTime)) {
      throw new Error(`INVOICE_MAILBOX_START_DATE tiene un formato inválido: ${mailboxStartDate}. Usa YYYY-MM-DD.`);
    }
    let processed = 0;
    let rejected = 0;
    let skipped = 0;
    let omittedApplicationResponses = 0;
    let excludedSenderMessages = 0;
    let ownNitAttachments = 0;
    let scannedMessages = 0;
    const errors: string[] = [];

    const folders = [
      { graphId: "inbox", label: "Bandeja de entrada" },
      { graphId: "junkemail", label: "Correo no deseado" },
    ];
    for (const folder of folders) {
      let nextUrl: string | undefined = `${base}/mailFolders/${folder.graphId}/messages?$select=id,subject,receivedDateTime,hasAttachments,from&$top=100`;
      while (nextUrl) {
        const page: GraphMessagesPage = await graphJson<GraphMessagesPage>(nextUrl, token);
        for (const message of page.value || []) {
          scannedMessages += 1;
          if (excludedSenders.has(message.from?.emailAddress?.address?.trim().toLowerCase() ?? "")) {
            excludedSenderMessages += 1;
            continue;
          }
          const receivedTime = Date.parse(message.receivedDateTime);
          if (Number.isFinite(receivedTime) && receivedTime < cutoffTime) continue;
          if (!Number.isFinite(receivedTime) || message.hasAttachments === false) continue;

          const attachments = await graphJson<{ value: GraphAttachment[] }>(
            `${base}/messages/${encodeURIComponent(message.id)}/attachments?$select=id,name,contentType,size,isInline`,
            token,
          );
          const messageAttachments = (attachments.value || []).filter((attachment) => !attachment.isInline && Boolean(attachment.name));
          const supportMetadata = parseSupportSubject(message.subject || "");
          if (supportMetadata?.documentType === "Documento soporte") {
            const errorMessage = "El documento fue excluido: el buzón solo procesa facturas y cuentas de cobro.";
            for (const attachment of messageAttachments) {
              await markMessage(message.id, attachment.id, mailbox, message, attachment.name || "archivo-adjunto", "rejected", errorMessage, null);
              rejected += 1;
            }
            continue;
          }
          if (supportMetadata && (messageAttachments.length !== 1 || !messageAttachments[0]?.name?.toLowerCase().endsWith(".pdf"))) {
            const errorMessage = "El asunto identifica una cuenta de cobro, pero el correo debe contener un único archivo PDF.";
            for (const attachment of messageAttachments) {
              await markMessage(message.id, attachment.id, mailbox, message, attachment.name || "archivo-adjunto", "error", errorMessage, null);
              errors.push(`${attachment.name || "archivo-adjunto"}: ${errorMessage}`);
            }
            continue;
          }
          for (const attachment of messageAttachments) {
            const attachmentName = attachment.name?.toLowerCase() || "";
            const isZip = attachmentName.endsWith(".zip");
            const isPdf = attachmentName.endsWith(".pdf");
            if (!isZip && !isPdf) continue;
            const previous = await getExistingMessage(message.id, attachment.id);
            const refreshProcessedInvoice = previous?.status === "processed" &&
              previous.invoiceId &&
              isZip &&
              await needsInvoiceMetadataRefresh(previous.invoiceId);
            if (previous?.status === "processed" && !refreshProcessedInvoice) {
              skipped += 1;
              continue;
            }
            if (previous?.status === "skipped" && previous.errorMessage === `${ownNitSkipPrefix}${ownCompanyNit}.`) {
              ownNitAttachments += 1;
              continue;
            }
            if (previous?.status === "skipped" && !previous.errorMessage?.startsWith(ownNitSkipPrefix)) {
              skipped += 1;
              omittedApplicationResponses += 1;
              continue;
            }
            const retryRecipientMismatch = previous?.status === "rejected" &&
              previous.errorMessage?.startsWith("NIT receptor no coincide con ");
            if (previous?.status === "rejected" && !retryRecipientMismatch) {
              rejected += 1;
              continue;
            }
            if (isPdf && !supportMetadata) {
              await markMessage(
                message.id,
                attachment.id,
                mailbox,
                message,
                attachment.name || "archivo.pdf",
                "rejected",
                "PDF excluido: las facturas deben llegar en ZIP con PDF y XML; las cuentas de cobro requieren un asunto marcado y el NIT receptor.",
                null,
              );
              rejected += 1;
              continue;
            }
            try {
              const fullAttachment = await graphJson<GraphAttachment>(
                `${base}/messages/${encodeURIComponent(message.id)}/attachments/${encodeURIComponent(attachment.id)}`,
                token,
              );
              if (!fullAttachment.contentBytes) throw new Error("Microsoft Graph no entregó el contenido del archivo adjunto.");
              const bytes = decodeBase64(fullAttachment.contentBytes);
              let result: IngestionResult;
              if (isZip) {
                result = await ingestZip(bytes, attachment, message, mailbox, ownCompanyNit);
              } else if (supportMetadata) {
                result = await ingestSupport(
                  [{ name: attachment.name || "cuenta-de-cobro.pdf", content: bytes, kind: "pdf" }],
                  attachment,
                  message,
                  mailbox,
                  supportMetadata,
                );
              } else {
                throw new Error("El PDF no cumple los criterios de ingreso.");
              }
              if (result.status === "rejected") rejected += 1;
              else if (result.status === "skipped") {
                if (result.reason.startsWith(ownNitSkipPrefix)) ownNitAttachments += 1;
                else {
                  skipped += 1;
                  omittedApplicationResponses += 1;
                }
              }
              else processed += 1;
            } catch (error) {
              const isDatabaseError = error instanceof DrizzleQueryError || Boolean(databaseErrorCode(error));
              if (isDatabaseError) console.error("No fue posible procesar el adjunto en la base de datos:", error);
              const messageText = isDatabaseError
                ? "No fue posible registrar el adjunto. Inténtalo de nuevo o contacta al administrador."
                : error instanceof Error ? error.message : "No fue posible procesar el archivo adjunto.";
              errors.push(`${attachment.name}: ${messageText}`);
              await markMessage(message.id, attachment.id, mailbox, message, attachment.name || "archivo-adjunto", "error", messageText, null);
            }
          }
        }
        nextUrl = page["@odata.nextLink"];
      }
    }

    console.info("Sincronización del buzón: omisiones por remitente y NIT propio", { excludedSenderMessages, ownNitAttachments });
    return Response.json({
      mailbox,
      scannedMessages,
      processed,
      rejected,
      skipped,
      omittedApplicationResponses,
      excludedSenderMessages,
      ownNitAttachments,
      errors,
      scannedFolders: folders.map((folder) => folder.label),
      synchronizedAt: new Date().toISOString(),
    });
  } catch (error) {
    const isDatabaseError = error instanceof DrizzleQueryError || Boolean(databaseErrorCode(error));
    if (isDatabaseError) console.error("No fue posible sincronizar el buzón:", error);
    const message = isDatabaseError
      ? "No fue posible sincronizar el buzón. Inténtalo de nuevo o contacta al administrador."
      : error instanceof Error ? error.message : "No fue posible sincronizar el buzón.";
    return Response.json({ error: message, mailbox }, { status: 502 });
  }
}

function safeSegment(value) {
  return value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-zA-Z0-9._-]+/g, "_")
    .replace(/_+/g, "_")
    .replace(/^[_\.]+|[_\.]+$/g, "")
    .slice(0, 100);
}

function isValidDate(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function dateInBogota(date) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Bogota",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(date);
  const year = parts.find((part) => part.type === "year")?.value;
  const month = parts.find((part) => part.type === "month")?.value;
  const day = parts.find((part) => part.type === "day")?.value;
  if (!year || !month || !day) throw new Error("No fue posible determinar la fecha local del correo.");
  return `${year}-${month}-${day}`;
}

export function documentDatePart(documentDate, fallbackDate) {
  const candidate = documentDate.trim().slice(0, 10);
  if (isValidDate(candidate)) return candidate;

  const fallback = new Date(fallbackDate);
  if (!Number.isFinite(fallback.getTime())) {
    throw new Error("No fue posible determinar una fecha válida para nombrar el documento.");
  }
  return dateInBogota(fallback);
}

export function invoiceFilenameBase({ issueDate, receivedAt, prefix, folio, number, supplier }) {
  const date = documentDatePart(issueDate, receivedAt);
  const safePrefix = safeSegment(prefix);
  const safeFolio = safeSegment(folio || number) || "SIN_NUMERO";
  const invoiceNumber = safePrefix && !safeFolio.toLowerCase().startsWith(safePrefix.toLowerCase())
    ? `${safePrefix}-${safeFolio}`
    : safeFolio;
  const supplierName = safeSegment(supplier) || "TERCERO_SIN_NOMBRE";
  return [date, invoiceNumber, supplierName].filter(Boolean).join("_");
}

export function accountCollectionFilenameBase({ receivedAt, supplier, internalNumber }) {
  const date = documentDatePart("", receivedAt);
  const supplierName = safeSegment(supplier) || "TERCERO_SIN_NOMBRE";
  const sequence = safeSegment(internalNumber);
  return [date, supplierName, sequence].filter(Boolean).join("_");
}

export function invoiceStorageFolder(baseName, invoiceId) {
  if (!/^[a-zA-Z0-9-]+$/.test(invoiceId)) throw new Error("El ID de la factura no es válido para almacenamiento.");
  return `${safeSegment(baseName).slice(0, 100)}_${invoiceId}`;
}

export function existingInvoiceFolder(files) {
  const file = files.find((item) => item.fileKind === "pdf") ||
    files.find((item) => item.fileKind === "xml") ||
    files.find((item) => item.fileKind !== "replaced_pdf" && item.fileKind !== "replaced_xml");
  return file?.objectKey.split("/")[1] || "";
}

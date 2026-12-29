import { strFromU8, unzipSync } from "fflate";
import { SaxesParser } from "saxes";
import { inspectReceivedDocument } from "@/lib/received-document-xml";
import { normalizeCufe } from "@/lib/invoice-identity";
import { normalizeZip64EntryHeaders } from "@/lib/zip64";
import { normalizeNit } from "@/lib/dian-identifiers";

const maxArchiveBytes = 25 * 1024 * 1024;
const maxExtractedBytes = 100 * 1024 * 1024;
const maxEntries = 200;

function invoiceIdentifiers(xml: string) {
  const parser = new SaxesParser();
  const stack: Array<{ name: string; text: string }> = [];
  const cufes: string[] = [];
  const supplierNits: string[] = [];
  let issueDate = "";
  parser.on("opentag", (tag) => {
    stack.push({ name: tag.name.split(":").at(-1) ?? "", text: "" });
  });
  const append = (value: string) => {
    const current = stack.at(-1);
    if (current) current.text += value;
  };
  parser.on("text", append);
  parser.on("cdata", append);
  parser.on("closetag", () => {
    const current = stack.at(-1);
    if (stack.length === 2 && current?.name === "UUID") cufes.push(current.text.trim());
    if (stack.length === 2 && current?.name === "IssueDate") issueDate = current.text.trim();
    if (stack.length > 2 && stack[1]?.name === "AccountingSupplierParty" && current?.name === "CompanyID") {
      supplierNits.push(normalizeNit(current.text));
    }
    stack.pop();
  });
  parser.write(xml).close();
  return { cufes: cufes.filter(Boolean), supplierNits: supplierNits.filter(Boolean), issueDate };
}

function archiveFiles(bytes: Uint8Array) {
  if (!bytes.byteLength || bytes.byteLength > maxArchiveBytes) throw new Error("El ZIP está vacío o supera el límite de tamaño.");
  let total = 0;
  let count = 0;
  const entries = unzipSync(normalizeZip64EntryHeaders(bytes), {
    filter: (entry) => {
      count += 1;
      total += entry.originalSize;
      if (count > maxEntries || !Number.isSafeInteger(entry.originalSize) || entry.originalSize < 0 || total > maxExtractedBytes) {
        throw new Error("El ZIP supera los límites de extracción.");
      }
      return /\.(pdf|xml)$/i.test(entry.name) && !entry.name.endsWith("/");
    },
  });
  return Object.entries(entries).map(([name, content]) => ({ name: name.split(/[\\/]/).at(-1) || "archivo", content }));
}

function archiveInvoices(files: ReturnType<typeof archiveFiles>) {
  return files.filter((file) => /\.xml$/i.test(file.name)).flatMap((file) => {
    const inspection = inspectReceivedDocument(strFromU8(file.content));
    if (inspection.kind === "applicationResponse") return [];
    if (inspection.kind !== "invoice" || !inspection.invoiceXml) throw new Error("El ZIP contiene un XML de factura ambiguo o no reconocido.");
    return [{ file, invoiceXml: inspection.invoiceXml, ...invoiceIdentifiers(inspection.invoiceXml) }];
  });
}

export function matchesRecoveryArchive(bytes: Uint8Array, expectedCufe: string, expectedNit: string) {
  const cufe = normalizeCufe(expectedCufe);
  const nit = normalizeNit(expectedNit);
  if (!cufe || !/^\d+$/.test(nit)) throw new Error("La factura no tiene CUFE y NIT de proveedor verificables.");
  const invoices = archiveInvoices(archiveFiles(bytes));
  let matches = 0;
  for (const invoice of invoices) {
    if (!invoice.cufes.some((value) => normalizeCufe(value) === cufe)) continue;
    if (invoice.cufes.length !== 1) throw new Error("Un XML coincidente contiene CUFE ambiguo.");
    const supplierNits = [...new Set(invoice.supplierNits)];
    if (supplierNits.length !== 1 || !/^\d+$/.test(supplierNits[0])) {
      throw new Error("Un XML con CUFE coincidente no tiene NIT de proveedor inequívoco.");
    }
    if (supplierNits[0] === nit) matches += 1;
  }
  if (matches > 1) throw new Error("Un ZIP contiene varias facturas con el mismo CUFE.");
  return matches === 1;
}

export function extractRecoveryArchive(bytes: Uint8Array, expectedCufe: string | null) {
  if (!expectedCufe || !normalizeCufe(expectedCufe)) throw new Error("La factura no tiene CUFE verificable.");
  const files = archiveFiles(bytes);
  const pdfs = files.filter((file) => /\.pdf$/i.test(file.name));
  if (pdfs.length !== 1 || strFromU8(pdfs[0].content.slice(0, 5)) !== "%PDF-") {
    throw new Error("El ZIP no contiene exactamente un PDF válido.");
  }
  const invoices = archiveInvoices(files);
  if (invoices.length !== 1) throw new Error("El ZIP no contiene exactamente una factura XML identificable.");
  const invoice = invoices[0];
  if (invoice.cufes.length !== 1 || normalizeCufe(invoice.cufes[0]) !== normalizeCufe(expectedCufe)) {
    throw new Error("El CUFE del XML falta, es ambiguo o no coincide con la factura.");
  }
  return { pdf: pdfs[0], xml: invoice.file, invoiceXml: invoice.invoiceXml, issueDate: invoice.issueDate };
}
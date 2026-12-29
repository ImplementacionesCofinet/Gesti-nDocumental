import { strFromU8, unzipSync } from "fflate";
import { SaxesParser } from "saxes";
import { inspectReceivedDocument } from "@/lib/received-document-xml";
import { normalizeCufe } from "@/lib/invoice-identity";
import { normalizeZip64EntryHeaders } from "@/lib/zip64";

const maxArchiveBytes = 25 * 1024 * 1024;
const maxExtractedBytes = 100 * 1024 * 1024;
const maxEntries = 200;

function invoiceIdentifiers(xml: string) {
  const parser = new SaxesParser();
  const stack: string[] = [];
  const cufes: string[] = [];
  let issueDate = "";
  let text = "";
  parser.on("opentag", (tag) => {
    stack.push(tag.name.split(":").at(-1) ?? "");
    if (stack.length === 2) text = "";
  });
  parser.on("text", (value) => { if (stack.length === 2) text += value; });
  parser.on("cdata", (value) => { if (stack.length === 2) text += value; });
  parser.on("closetag", () => {
    if (stack.length === 2 && stack[1] === "UUID") cufes.push(text.trim());
    if (stack.length === 2 && stack[1] === "IssueDate") issueDate = text.trim();
    stack.pop();
  });
  parser.write(xml).close();
  return { cufes: cufes.filter(Boolean), issueDate };
}

export function extractRecoveryArchive(bytes: Uint8Array, expectedCufe: string | null) {
  if (!expectedCufe || !normalizeCufe(expectedCufe)) throw new Error("La factura no tiene CUFE verificable.");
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
  const files = Object.entries(entries).map(([name, content]) => ({ name: name.split(/[\\/]/).at(-1) || "archivo", content }));
  const pdfs = files.filter((file) => /\.pdf$/i.test(file.name));
  if (pdfs.length !== 1 || strFromU8(pdfs[0].content.slice(0, 5)) !== "%PDF-") {
    throw new Error("El ZIP no contiene exactamente un PDF válido.");
  }
  const invoices = files.filter((file) => /\.xml$/i.test(file.name)).flatMap((file) => {
    const inspection = inspectReceivedDocument(strFromU8(file.content));
    if (inspection.kind === "applicationResponse") return [];
    if (inspection.kind !== "invoice" || !inspection.invoiceXml) throw new Error("El ZIP contiene un XML de factura ambiguo o no reconocido.");
    return [{ file, invoiceXml: inspection.invoiceXml, ...invoiceIdentifiers(inspection.invoiceXml) }];
  });
  if (invoices.length !== 1) throw new Error("El ZIP no contiene exactamente una factura XML identificable.");
  const invoice = invoices[0];
  if (invoice.cufes.length !== 1 || normalizeCufe(invoice.cufes[0]) !== normalizeCufe(expectedCufe)) {
    throw new Error("El CUFE del XML falta, es ambiguo o no coincide con la factura.");
  }
  return { pdf: pdfs[0], xml: invoice.file, invoiceXml: invoice.invoiceXml, issueDate: invoice.issueDate };
}
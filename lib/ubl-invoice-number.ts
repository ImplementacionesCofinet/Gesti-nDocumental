import { SaxesParser } from "saxes";

export function parseUblInvoiceNumber(xml: string) {
  const parser = new SaxesParser({ xmlns: true });
  const stack: string[] = [];
  const ids: string[] = [];
  let readingId = false;
  let validRoot = false;
  let text = "";
  parser.on("opentag", (tag) => {
    stack.push(tag.local);
    if (readingId && stack.length > 2) throw new Error("El número de factura XML contiene elementos anidados.");
    if (stack.length === 1) validRoot = ["Invoice", "CreditNote", "DebitNote"].includes(tag.local);
    if (stack.length === 2 && tag.local === "ID" &&
        (tag.uri === "urn:oasis:names:specification:ubl:schema:xsd:CommonBasicComponents-2" || (!tag.prefix && !tag.uri))) {
      readingId = true;
      text = "";
    }
  });
  const append = (value: string) => {
    if (stack.length === 2 && readingId) text += value;
  };
  parser.on("text", append);
  parser.on("cdata", append);
  parser.on("closetag", () => {
    if (stack.length === 2 && readingId) {
      ids.push(text.trim());
      readingId = false;
    }
    stack.pop();
  });
  parser.write(xml).close();
  if (!validRoot || ids.length !== 1 || !ids[0]) throw new Error("El documento XML no contiene un número de factura único.");
  const raw = ids[0];
  const match = raw.match(/^([A-Za-z]+)[-\s]?(\d+)$/);
  const prefix = match?.[1] ?? "";
  const folio = match?.[2] ?? raw;
  const number = prefix ? `${prefix}-${folio}` : raw;
  return { number, prefix, folio };
}

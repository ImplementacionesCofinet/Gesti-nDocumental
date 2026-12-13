import { SaxesParser } from "saxes";
import { inspectReceivedDocument } from "../lib/received-document-xml";

export function supplierNitFromXml(xml: string) {
  const inspection = inspectReceivedDocument(xml);
  if (inspection.kind !== "invoice" || !inspection.invoiceXml) throw new Error("El XML original no contiene una factura que se pueda interpretar.");
  const parser = new SaxesParser();
  const stack: string[] = [];
  let captured = "";
  const values: string[] = [];
  parser.on("opentag", (tag) => {
    stack.push(tag.name.split(":").at(-1) ?? "");
    if (stack.at(-1) === "CompanyID" && stack.includes("AccountingSupplierParty")) captured = "";
  });
  const append = (value: string) => {
    if (stack.at(-1) === "CompanyID" && stack.includes("AccountingSupplierParty")) captured += value;
  };
  parser.on("text", append);
  parser.on("cdata", append);
  parser.on("closetag", () => {
    if (stack.at(-1) === "CompanyID" && stack.includes("AccountingSupplierParty")) values.push(captured.trim());
    stack.pop();
  });
  parser.write(inspection.invoiceXml).close();
  const unique = [...new Set(values.filter(Boolean))];
  if (unique.length !== 1) throw new Error("El XML no contiene un único NIT de proveedor identificable.");
  return unique[0];
}

import { SaxesParser } from "saxes"

type DocumentKind = "invoice" | "applicationResponse" | "unknown"
type DocumentInspection = { kind: DocumentKind; invoiceXml?: string }

export function inspectReceivedDocument(xml: string, depth = 0): DocumentInspection {
  const parser = new SaxesParser()
  const stack: Array<{ name: string; text: string }> = []
  const embedded: string[] = []
  let root = ""
  let hasInvoice = false
  let hasResponse = false
  const invoiceTypes = new Set(["Invoice", "CreditNote", "DebitNote"])

  parser.on("opentag", (tag) => {
    const name = tag.name.split(":").at(-1) ?? ""
    if (!root) root = name
    if (invoiceTypes.has(name)) hasInvoice = true
    if (name === "ApplicationResponse") hasResponse = true
    stack.push({ name, text: "" })
  })
  const appendText = (text: string) => {
    const current = stack.at(-1)
    if (current?.name === "Description") current.text += text
  }
  parser.on("text", appendText)
  parser.on("cdata", appendText)
  parser.on("closetag", () => {
    const element = stack.pop()
    if (element?.name === "Description") embedded.push(element.text.trim())
  })
  parser.write(xml).close()

  if (invoiceTypes.has(root)) return { kind: "invoice", invoiceXml: xml }
  if (root !== "AttachedDocument" && root !== "ApplicationResponse") return { kind: "unknown" }
  if (depth < 3) {
    for (const candidate of embedded) {
      if (!/^(?:<\?xml[\s\S]*?\?>\s*)?<(?:[\w.-]+:)?(?:Invoice|CreditNote|DebitNote|ApplicationResponse|AttachedDocument)(?:\s|>)/.test(candidate)) continue
      const inspection = inspectReceivedDocument(candidate, depth + 1)
      if (inspection.kind === "invoice") return inspection
      if (inspection.kind === "applicationResponse") hasResponse = true
    }
  }
  if (hasInvoice) return { kind: "invoice" }
  return { kind: hasResponse ? "applicationResponse" : "unknown" }
}

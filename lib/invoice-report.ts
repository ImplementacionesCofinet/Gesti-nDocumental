import { validNetAmount } from "@/lib/net-payment"

export const invoiceValueHeaders = ["Valor de la factura", "Valor neto a pagar"] as const

export function invoiceReportTotals(
  headers: string[],
  invoices: Array<{ amount: number; netAmount?: number }>,
) {
  const billedColumn = headers.indexOf(invoiceValueHeaders[0])
  const netColumn = headers.indexOf(invoiceValueHeaders[1])
  if (billedColumn < 0 || netColumn < 0) throw new Error("Faltan las columnas de valores en la relación.")
  let billed = 0
  let net = 0
  let missing = 0
  for (const invoice of invoices) {
    billed += invoice.amount
    if (validNetAmount(invoice.netAmount)) net += invoice.netAmount
    else missing += 1
  }
  const row: (string | number)[] = headers.map(() => "")
  row[0] = missing ? `TOTALES · Neto incompleto: ${missing} sin registrar` : "TOTALES"
  row[billedColumn] = billed
  row[netColumn] = net
  return { billed, net, missing, row, moneyColumns: [billedColumn + 1, netColumn + 1] }
}

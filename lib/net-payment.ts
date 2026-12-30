export function validNetAmount(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0
}

export function parseNetAmountInput(value: string): number | null {
  if (!/^(?:\d+|\d{1,3}(?:\.\d{3})+)$/.test(value)) return null
  const amount = Number(value.replaceAll(".", ""))
  return validNetAmount(amount) ? amount : null
}

export function normalizeNit(value: string) {
  return value.trim().replace(/[.\s]/g, "").replace(/-\d$/, "")
}

function normalizeKey(value: string) {
  return value.normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-zA-Z0-9]/g, "").toUpperCase()
}

export type DianIdentity = {
  cufe: string
  supplierNit: string
  prefix: string
  folio: string
}

export type DianFilename =
  | { kind: "cufe"; cufe: string }
  | { kind: "document"; nit: string; prefix: string; folio: string; withoutPrefix: boolean }

export function parseDianFilename(filename: string): DianFilename | null {
  const stem = filename.replace(/\.[a-z][a-z0-9]*$/i, "").trim()
  const parts = stem.split("_")
  if (parts.length === 1) return normalizeKey(stem) ? { kind: "cufe", cufe: normalizeKey(stem) } : null
  if (parts.length === 4 && parts[1].toUpperCase() === "SIN" && parts[2].toUpperCase() === "PREFIJO") {
    parts.splice(1, 2, "SINPREFIJO")
  }
  if (parts.length !== 2 && parts.length !== 3) return null
  const nit = normalizeNit(parts[0])
  const folio = normalizeKey(parts[parts.length - 1])
  const prefix = parts.length === 3 ? normalizeKey(parts[1]) : ""
  if (!/^\d+$/.test(nit) || !folio || (parts.length === 3 && !prefix)) return null
  const withoutPrefix = parts.length === 2 || prefix === "SINPREFIJO"
  return { kind: "document", nit, prefix: withoutPrefix ? "" : prefix, folio, withoutPrefix }
}

function matchesIdentity(parsed: DianFilename, row: DianIdentity) {
  if (parsed.kind === "cufe") return Boolean(row.cufe && normalizeKey(row.cufe) === parsed.cufe)
  return normalizeNit(row.supplierNit) === parsed.nit &&
    normalizeKey(row.prefix) === parsed.prefix && normalizeKey(row.folio) === parsed.folio
}

export function isApplicationResponse(documentType: string) {
  return /^application\s*response$/i.test(documentType.trim())
}

export function isSupportedDianDocument(documentType: string) {
  const normalized = documentType.toLowerCase()
  return normalized.includes("factura") || normalized.includes("nota") || normalized.includes("documento equivalente")
}

export function matchDianFilename<T extends DianIdentity>(filename: string, missing: T[], omitted: T[]) {
  let parsed = parseDianFilename(filename)
  if (!parsed) return { kind: "error" as const, message: "nombre de archivo inválido" }
  const stem = filename.replace(/\.[a-z][a-z0-9]*$/i, "").trim()
  const cufe = parsed.kind === "cufe" ? parsed : null
  if (cufe && ![...missing, ...omitted].some((row) => matchesIdentity(cufe, row)) &&
      /^\d+-[a-z0-9]+-[a-z0-9]+(?:-[a-z0-9]+)?$/i.test(stem)) {
    parsed = parseDianFilename(stem.replace(/-/g, "_"))
    if (!parsed) return { kind: "error" as const, message: "nombre de archivo inválido" }
  }
  const matches = missing.filter((row) => matchesIdentity(parsed, row))
  const omittedMatches = omitted.filter((row) => matchesIdentity(parsed, row))
  if (matches.length && omittedMatches.length) {
    return { kind: "error" as const, message: "coincide con una factura y un Application response" }
  }
  if (omittedMatches.length) return { kind: "omitted" as const }
  if (matches.length > 1) return { kind: "error" as const, message: "coincide con más de un faltante" }
  if (matches.length === 1) return { kind: "matched" as const, row: matches[0] }
  if (parsed.kind === "document" && parsed.withoutPrefix) {
    const alternatives = missing.filter((row) =>
      normalizeNit(row.supplierNit) === parsed.nit &&
      normalizeKey(row.folio) === parsed.folio && Boolean(normalizeKey(row.prefix)),
    )
    if (alternatives.length === 1) {
      const row = alternatives[0]
      return { kind: "error" as const, message: `no coincide con ningún faltante sin prefijo. ¿Quisiste decir ${parsed.nit}_${row.prefix.trim()}_${row.folio.trim()}?` }
    }
  }
  return { kind: "error" as const, message: "no coincide con ningún faltante" }
}

export type LegalizationReturnTarget = "Radicador" | "Contabilidad"

export function legalizationOrigin(visits: unknown): LegalizationReturnTarget | null {
  if (!Array.isArray(visits) || visits.length < 2) return null
  const current = visits[visits.length - 1]
  const previous = visits[visits.length - 2]
  if (!current || !previous || typeof current !== "object" || typeof previous !== "object") return null
  if (current.role !== "Legalizaciones" || current.endedAt || !current.startedAt ||
      previous.endedAt !== current.startedAt) return null
  return previous.role === "Radicador" || previous.role === "Contabilidad" ? previous.role : null
}

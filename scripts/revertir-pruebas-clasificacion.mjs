const juan = new Set(["juan.garcia@cofinet.com.au", "juan pablo garcia villa"])

const isJuan = (value) => juan.has(String(value ?? "").trim().toLowerCase())

export function classifyInvoice(invoice, events, files) {
  const history = typeof invoice.history === "string" ? JSON.parse(invoice.history) : invoice.history
  if (!Array.isArray(history) || history.some((value) => typeof value !== "string")) {
    throw new Error(`Historial inválido para ${invoice.id}.`)
  }
  const state = invoice.workflow_state
  if (!state || typeof state !== "object" || Array.isArray(state)) throw new Error(`Workflow inválido para ${invoice.id}.`)
  if (state.comments != null && !Array.isArray(state.comments)) throw new Error(`Comentarios inválidos para ${invoice.id}.`)
  const comments = state.comments ?? []
  const protectedIds = new Set([invoice.source_attachment_id])
  const protectedNames = new Set()
  for (const event of events) {
    if (event.tipo_evento === "radicacion" && event.metadata?.fileId) protectedIds.add(event.metadata.fileId)
    if (event.tipo_evento === "documento_cargado" &&
        (["correo", "manual"].includes(event.metadata?.source) || event.rol === "Sistema" ||
         ["sistema", "recepción automática"].includes(String(event.metadata?.actorName ?? "").trim().toLowerCase()))) {
      if (event.metadata?.fileId) protectedIds.add(event.metadata.fileId)
      if (event.metadata?.filename) protectedNames.add(event.metadata.filename)
    }
  }
  const uploads = []
  for (const event of events) {
    if (!["documento_cargado", "documento_reemplazado", "comprobante_pago"].includes(event.tipo_evento)) continue
    const actor = event.usuario_id || event.metadata?.actorName || ""
    const matches = files.filter((file) => event.metadata?.fileId === file.id ||
      (!event.metadata?.fileId && event.metadata?.filename === file.filename))
    if (matches.length === 1) uploads.push({
      file: matches[0], actor, date: event.fecha_hora,
      isJuan: isJuan(actor),
      conflict: Boolean(event.usuario_id && !isJuan(event.usuario_id) && isJuan(event.metadata?.actorName)),
      source: event.metadata?.fileId ? "event-id" : "event-name",
    })
  }
  for (const entry of history) {
    const match = /^(.+?)\s*·\s*(.+?)\s*\([^)]*\)\s+cargó (.+)$/.exec(entry)
    if (!match) continue
    const matches = files.filter((file) => file.filename === match[3])
    if (matches.length === 1) uploads.push({ file: matches[0], actor: match[2], date: match[1], isJuan: isJuan(match[2]), source: "history" })
  }
  const identified = []
  const unknownFiles = []
  for (const file of files) {
    if (protectedIds.has(file.id) || protectedNames.has(file.filename)) continue
    const candidates = uploads.filter((upload) => upload.file.id === file.id && upload.actor)
    if (candidates.some((upload) => upload.conflict)) {
      unknownFiles.push(file)
      continue
    }
    const source = ["event-id", "event-name", "history"].find((value) => candidates.some((item) => item.source === value))
    const records = candidates.filter((item) => item.source === source)
    const actors = new Set(records.map((record) => record.isJuan ? "juan" : String(record.actor).trim().toLowerCase()).filter(Boolean))
    if (actors.size !== 1) {
      unknownFiles.push(file)
      continue
    }
    const record = records.find((item) => item.actor) ?? records[0]
    identified.push({ ...record, file })
  }
  const ownFiles = identified.filter((record) => record.isJuan)
  const otherFiles = identified.filter((record) => !record.isJuan)
  const reasons = []
  if (invoice.current_role !== "Radicador" || invoice.stage !== "Nueva") reasons.push("Estado distinto de Radicador / Nueva")
  if (comments.length) reasons.push(`${comments.length} comentario(s)`)
  if (ownFiles.length) reasons.push(`${ownFiles.length} archivo(s) de Juan`)
  if (otherFiles.length) reasons.push(`${otherFiles.length} archivo(s) de otros usuarios para revisar`)
  return {
    classification: reasons.length ? "REVERTIR" : "SIN CAMBIOS",
    evidence: reasons,
    destination: "Radicador / Nueva",
    ownFiles,
    otherFiles,
    unknownFiles,
    comments,
  }
}

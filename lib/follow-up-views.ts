type AssignmentDateInput = {
  eventDate: Date | string | null;
  history: string | string[];
  workflowState: Record<string, unknown>;
  createdAt: string;
};

function validDate(value: unknown): Date | null {
  if (typeof value !== "string" && !(value instanceof Date)) return null;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

function historyDates(history: string | string[]) {
  let entries: unknown = history;
  if (typeof history === "string") {
    try {
      entries = JSON.parse(history);
    } catch {
      return [];
    }
  }
  if (!Array.isArray(entries)) return [];

  return entries.flatMap((entry) => {
    if (typeof entry !== "string") return [];
    const timestamp = entry.match(/^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})?)/)?.[1];
    const date = validDate(timestamp);
    return date ? [date] : [];
  });
}

export function resolveAssignmentDate(input: AssignmentDateInput) {
  const eventDate = validDate(input.eventDate);
  if (eventDate) return { assignedAt: eventDate.toISOString(), estimated: false };

  const workflowDate = validDate(input.workflowState.stageEnteredAt);
  const movementDates = [...historyDates(input.history), ...(workflowDate ? [workflowDate] : [])];
  if (movementDates.length > 0) {
    const lastMovement = movementDates.reduce((latest, date) =>
      date.getTime() > latest.getTime() ? date : latest,
    );
    return { assignedAt: lastMovement.toISOString(), estimated: true };
  }

  const createdDate = validDate(input.createdAt);
  return {
    assignedAt: createdDate?.toISOString() ?? null,
    estimated: true,
  };
}

export function daysPendingSince(value: string | null, now = new Date()) {
  if (!value) return null;
  return Math.max(0, Math.floor((now.getTime() - new Date(value).getTime()) / 86_400_000));
}

export function invoiceCurrentLocation(
  currentRole: string,
  stage: string,
  workflowState: Record<string, unknown>,
) {
  if (stage === "Archivada") {
    return typeof workflowState.paymentProof === "string" ? "Pagada" : "En Archivo";
  }

  const labels: Record<string, string> = {
    Aprobador: "En aprobación",
    Contabilidad: "En Contabilidad",
    "Preparación de pago": "En preparación de pago",
    Tesorería: "En tesorería",
    Legalizaciones: "En Legalizaciones",
    "Rechazos DIAN manuales": "En rechazo manual DIAN",
    Radicador: "En radicación",
  };
  return labels[currentRole] ?? `En ${currentRole}`;
}

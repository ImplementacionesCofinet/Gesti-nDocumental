import { matchesRecoveryArchive } from "@/lib/inbox-recovery-archive";
import { normalizeCufe } from "@/lib/invoice-identity";
import { normalizeNit } from "@/lib/dian-identifiers";

const maxPages = 20;
const maxMessages = 2000;
const maxZipAttachments = 1000;
const maxArchiveBytes = 25 * 1024 * 1024;
const maxEncodedBytes = 36 * 1024 * 1024;
const twoDaysMs = 2 * 24 * 60 * 60 * 1000;

export class MailGraphError extends Error {
  constructor(public readonly status: number, public readonly operation: string, public readonly graphCode?: string) {
    super(`Microsoft Graph: ${operation}, HTTP ${status}${graphCode ? `, ${graphCode}` : ""}.`);
  }
}

export async function graphJson<T>(url: string, token: string, operation: string): Promise<T> {
  const response = await fetch(url, { headers: { Authorization: `Bearer ${token}` }, cache: "no-store" });
  if (!response.ok) {
    let code: unknown;
    try { code = (await response.json())?.error?.code; } catch { code = undefined; }
    const graphCode = typeof code === "string" && /^[a-zA-Z][a-zA-Z0-9_]{0,63}$/.test(code) ? code : undefined;
    console.error("Error de Microsoft Graph", { operation, status: response.status, graphCode: graphCode ?? "no_disponible" });
    throw new MailGraphError(response.status, operation, graphCode);
  }
  return await response.json() as T;
}

type GraphMessage = { id?: string; subject?: string | null; receivedDateTime?: string; hasAttachments?: boolean };
type GraphAttachment = { id?: string; name?: string; size?: number; contentBytes?: string };
type GraphPage<T> = { value?: T[]; "@odata.nextLink"?: string };
export type LocatedRecoveryMail = {
  mailbox: string;
  messageId: string;
  attachmentId: string;
  fecha: string;
  asunto: string | null;
  adjunto: string;
  bytes: Uint8Array;
};

async function* graphPages<T>(initial: string, token: string, operation: string) {
  const expected = new URL(initial);
  const visited = new Set<string>();
  let url: string | undefined = initial;
  while (url) {
    const current = new URL(url);
    if (current.origin !== expected.origin || current.pathname !== expected.pathname || current.username || current.password || visited.has(current.href)) {
      throw new Error("Microsoft Graph devolvió un enlace de paginación inválido.");
    }
    if (visited.size >= maxPages) throw new Error("La búsqueda superó el límite de páginas; no se puede verificar la unicidad.");
    visited.add(current.href);
    const page: GraphPage<T> = await graphJson(current.href, token, operation);
    if (!Array.isArray(page.value) || (page["@odata.nextLink"] !== undefined &&
        (typeof page["@odata.nextLink"] !== "string" || !page["@odata.nextLink"]))) {
      throw new Error("Microsoft Graph devolvió una página incompleta.");
    }
    yield page.value;
    url = page["@odata.nextLink"];
  }
}

export function recoveryAttachmentBytes(attachment: GraphAttachment) {
  if (!attachment.name?.toLowerCase().endsWith(".zip") || !attachment.contentBytes) throw new Error("El adjunto no es un ZIP descargable.");
  if ((attachment.size ?? 0) > maxArchiveBytes || attachment.contentBytes.length > maxEncodedBytes) throw new Error("El ZIP supera el límite de tamaño.");
  return new Uint8Array(Buffer.from(attachment.contentBytes, "base64"));
}

export async function searchRecoveryMail(input: {
  mailbox: string;
  receivedAt: number;
  cufe: string | null;
  supplierNit: string;
  token: string;
}): Promise<LocatedRecoveryMail> {
  const nit = normalizeNit(input.supplierNit);
  if (!input.cufe || !normalizeCufe(input.cufe) || !/^\d+$/.test(nit)) throw new Error("La factura no tiene CUFE y NIT de proveedor verificables.");
  if (!Number.isFinite(input.receivedAt)) throw new Error("La fecha de recepción de la factura no es válida.");
  const start = input.receivedAt - twoDaysMs;
  const end = input.receivedAt + twoDaysMs;
  const base = `https://graph.microsoft.com/v1.0/users/${encodeURIComponent(input.mailbox)}`;
  const params = new URLSearchParams({
    "$filter": `receivedDateTime ge ${new Date(start).toISOString()} and receivedDateTime le ${new Date(end).toISOString()} and hasAttachments eq true`,
    "$select": "id,subject,receivedDateTime,hasAttachments",
    "$top": "100",
  });
  let messages = 0;
  let zipAttachments = 0;
  const matches: LocatedRecoveryMail[] = [];
  for await (const page of graphPages<GraphMessage>(`${base}/messages?${params}`, input.token, "buscar_correos")) {
    for (const message of page) {
      messages += 1;
      if (messages > maxMessages) throw new Error("La búsqueda superó el límite de correos; no se puede verificar la unicidad.");
      if (!message.id || typeof message.receivedDateTime !== "string" ||
          !Number.isFinite(Date.parse(message.receivedDateTime)) ||
          (message.subject !== null && typeof message.subject !== "string")) {
        throw new Error("Microsoft Graph devolvió un correo con datos incompletos.");
      }
      const received = Date.parse(message.receivedDateTime);
      if (received < start || received > end || message.hasAttachments === false) continue;
      const attachmentBase = `${base}/messages/${encodeURIComponent(message.id)}/attachments`;
      const attachmentParams = new URLSearchParams({ "$select": "id,name,size", "$top": "100" });
      for await (const attachments of graphPages<GraphAttachment>(`${attachmentBase}?${attachmentParams}`, input.token, "listar_adjuntos")) {
        for (const attachment of attachments) {
          if (typeof attachment.name !== "string" || !attachment.id) throw new Error("Microsoft Graph devolvió un adjunto con datos incompletos.");
          if (!attachment.name.toLowerCase().endsWith(".zip")) continue;
          zipAttachments += 1;
          if (zipAttachments > maxZipAttachments) throw new Error("La búsqueda superó el límite de adjuntos ZIP; no se puede verificar la unicidad.");
          if (typeof attachment.size === "number" && attachment.size > maxArchiveBytes) throw new Error("Un ZIP supera el límite de tamaño; no se puede verificar la unicidad.");
          const downloaded = await graphJson<GraphAttachment>(`${attachmentBase}/${encodeURIComponent(attachment.id)}`, input.token, "descargar_adjunto");
          if (downloaded.name !== attachment.name) throw new Error("El nombre del adjunto cambió durante la búsqueda.");
          const bytes = recoveryAttachmentBytes(downloaded);
          if (!matchesRecoveryArchive(bytes, input.cufe, nit)) continue;
          matches.push({
            mailbox: input.mailbox, messageId: message.id, attachmentId: attachment.id,
            fecha: message.receivedDateTime, asunto: message.subject ?? null, adjunto: attachment.name, bytes,
          });
          if (matches.length > 1) throw new Error("Se encontraron múltiples adjuntos con el CUFE y NIT indicados.");
        }
      }
    }
  }
  if (!matches.length) throw new Error("No se encontró ningún adjunto con el CUFE y NIT indicados en la ventana de búsqueda.");
  return matches[0];
}

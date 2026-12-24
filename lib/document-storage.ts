import { getMicrosoftGraphToken } from "@/lib/microsoft-graph";

let resolvedDriveId: string | undefined;

export class DocumentStorageError extends Error {
  constructor(
    public readonly operation: string,
    public readonly status: number,
    public readonly graphCode: string | undefined,
  ) {
    super(`Falló la operación de SharePoint ${operation} (HTTP ${status}${graphCode ? `, ${graphCode}` : ""}).`);
    this.name = "DocumentStorageError";
  }
}

async function storageResponseError(operation: string, response: Response) {
  const text = await response.text();
  let code: unknown;
  try {
    code = JSON.parse(text)?.error?.code;
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
  }
  const graphCode = typeof code === "string" && /^[a-zA-Z][a-zA-Z0-9_]{0,63}$/.test(code)
    ? code
    : undefined;
  return new DocumentStorageError(operation, response.status, graphCode);
}

async function graphErrorDetail(response: Response) {
  const detail = await response.clone().text();
  return detail.slice(0, 500);
}

async function getDriveId(token: string) {
  const configuredDriveId = process.env.SHAREPOINT_DRIVE_ID?.trim();
  if (configuredDriveId) return configuredDriveId;
  if (resolvedDriveId) return resolvedDriveId;

  const siteId = process.env.SHAREPOINT_SITE_ID?.trim();
  if (!siteId) throw new Error("Configura SHAREPOINT_DRIVE_ID o SHAREPOINT_SITE_ID.");
  const response = await fetch(`https://graph.microsoft.com/v1.0/sites/${encodeURIComponent(siteId)}/drive`, {
    headers: { Authorization: `Bearer ${token}` },
    cache: "no-store",
  });
  if (!response.ok) {
    throw await storageResponseError("resolver_biblioteca", response);
  }
  const drive = (await response.json()) as { id?: string };
  if (!drive.id) throw new Error("Microsoft Graph no devolvió el ID de la biblioteca de SharePoint.");
  resolvedDriveId = drive.id;
  return drive.id;
}

function configuredDocumentFolder() {
  const configured = process.env.SHAREPOINT_DOCUMENT_FOLDER?.trim().replace(/^\/+|\/+$/g, "");
  return configured || "invoices";
}

async function documentUrl(objectKey: string, token: string) {
  const driveId = await getDriveId(token);
  const [, storageFolder, ...fileParts] = objectKey.split("/");
  const storageSegments = [...configuredDocumentFolder().split("/").filter(Boolean), storageFolder, ...fileParts];
  const path = storageSegments.map(encodeURIComponent).join("/");
  return `https://graph.microsoft.com/v1.0/drives/${encodeURIComponent(driveId)}/root:/${path}`;
}

async function folderUrl(folderName: string, token: string) {
  const driveId = await getDriveId(token);
  const segments = [...configuredDocumentFolder().split("/").filter(Boolean), folderName];
  const path = segments.map(encodeURIComponent).join("/");
  return `https://graph.microsoft.com/v1.0/drives/${encodeURIComponent(driveId)}/root:/${path}`;
}

async function ensureFolderPath(token: string, driveId: string, segments: string[]) {
  let path = "";
  let parentId: string | undefined;

  for (const segment of segments) {
    path = path ? `${path}/${encodeURIComponent(segment)}` : encodeURIComponent(segment);
    const folderUrl = `https://graph.microsoft.com/v1.0/drives/${encodeURIComponent(driveId)}/root:/${path}`;
    const existing = await fetch(folderUrl, {
      headers: { Authorization: `Bearer ${token}` },
      cache: "no-store",
    });

    if (existing.ok) {
      const folder = (await existing.json()) as { id?: string };
      if (!folder.id) throw new Error("SharePoint no devolvió el ID de la carpeta.");
      parentId = folder.id;
      continue;
    }
    if (existing.status !== 404) {
      throw await storageResponseError("comprobar_carpeta", existing);
    }

    const childrenUrl = parentId
      ? `https://graph.microsoft.com/v1.0/drives/${encodeURIComponent(driveId)}/items/${encodeURIComponent(parentId)}/children`
      : `https://graph.microsoft.com/v1.0/drives/${encodeURIComponent(driveId)}/root/children`;
    const created = await fetch(childrenUrl, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ name: segment, folder: {}, "@microsoft.graph.conflictBehavior": "fail" }),
      cache: "no-store",
    });
    if (!created.ok) {
      const error = await storageResponseError("crear_carpeta", created);
      if (error.status !== 409 || error.graphCode !== "nameAlreadyExists") throw error;
    }

    if (created.ok) {
      const folder = (await created.json()) as { id?: string };
      if (!folder.id) throw new Error("SharePoint no devolvió el ID de la carpeta creada.");
      parentId = folder.id;
    } else {
      const resolved = await fetch(folderUrl, { headers: { Authorization: `Bearer ${token}` }, cache: "no-store" });
      if (!resolved.ok) throw await storageResponseError("resolver_carpeta", resolved);
      const folder = (await resolved.json()) as { id?: string };
      if (!folder.id) throw new Error("SharePoint no devolvió el ID de la carpeta creada.");
      parentId = folder.id;
    }
  }
}

async function ensureInvoiceFolder(token: string, driveId: string, folderName: string) {
  const segments = [...configuredDocumentFolder().split("/").filter(Boolean), folderName];
  await ensureFolderPath(token, driveId, segments);
}

export async function uploadDocument(objectKey: string, content: Uint8Array, contentType: string) {
  const token = await getMicrosoftGraphToken();
  const driveId = await getDriveId(token);
  const [rootFolder, folderName] = objectKey.split("/");
  if (rootFolder !== "invoices" || !folderName) throw new Error("La ruta del documento no corresponde a un expediente válido.");
  await ensureInvoiceFolder(token, driveId, folderName);
  const response = await fetch(`${await documentUrl(objectKey, token)}:/content`, {
    method: "PUT",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": contentType,
    },
    body: new Blob([content as BlobPart], { type: contentType }),
    cache: "no-store",
  });
  if (!response.ok) {
    const detail = await graphErrorDetail(response);
    throw new Error(`No fue posible almacenar el documento en SharePoint (${response.status}). ${detail}`);
  }
}

export async function uploadNewDocument(
  objectKey: string,
  content: Uint8Array,
  contentType: string,
  createFolder: boolean,
) {
  const [rootFolder, folderName, filename, ...extra] = objectKey.split("/");
  if (rootFolder !== "invoices" || !folderName || !filename || extra.length || !content.byteLength) {
    throw new Error("La ruta o el contenido del documento no son válidos.");
  }
  const token = await getMicrosoftGraphToken();
  const driveId = await getDriveId(token);
  if (createFolder) await ensureInvoiceFolder(token, driveId, folderName);
  const folderResponse = await fetch(await folderUrl(folderName, token), {
    headers: { Authorization: `Bearer ${token}` },
    cache: "no-store",
  });
  if (!folderResponse.ok) throw await storageResponseError("acceder_carpeta", folderResponse);
  const folder = (await folderResponse.json()) as { id?: string };
  if (!folder.id) throw new Error("SharePoint no devolvió el ID de la carpeta.");

  for (let attempt = 0; attempt < 4; attempt += 1) {
    const dot = filename.lastIndexOf(".");
    const candidate = attempt === 0 ? filename : `${dot > 0 ? filename.slice(0, dot) : filename}-${crypto.randomUUID()}${dot > 0 ? filename.slice(dot) : ""}`;
    const sessionResponse = await fetch(
      `https://graph.microsoft.com/v1.0/drives/${encodeURIComponent(driveId)}/items/${encodeURIComponent(folder.id)}:/${encodeURIComponent(candidate)}:/createUploadSession`,
      {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ item: { name: candidate, "@microsoft.graph.conflictBehavior": "fail" } }),
        cache: "no-store",
      },
    );
    if (!sessionResponse.ok) {
      const error = await storageResponseError("iniciar_sesion", sessionResponse);
      if (error.status === 409 && error.graphCode === "nameAlreadyExists") continue;
      throw error;
    }
    const session = (await sessionResponse.json()) as { uploadUrl?: string };
    if (!session.uploadUrl) throw new Error("SharePoint no devolvió una URL de carga.");
    const chunkSize = 10 * 1024 * 1024;
    let conflict = false;
    for (let offset = 0; offset < content.byteLength; offset += chunkSize) {
      const end = Math.min(offset + chunkSize, content.byteLength);
      let response: Response;
      try {
        response = await fetch(session.uploadUrl, {
          method: "PUT",
          headers: {
            "Content-Type": contentType,
            "Content-Length": String(end - offset),
            "Content-Range": `bytes ${offset}-${end - 1}/${content.byteLength}`,
          },
          body: new Blob([content.slice(offset, end) as BlobPart], { type: contentType }),
          cache: "no-store",
        });
      } catch (error) {
        throw new Error(`No se pudo confirmar la carga de ${candidate} en la carpeta ${folderName}; solicita revisión.`, { cause: error });
      }
      if (!response.ok || (end === content.byteLength && response.status !== 200 && response.status !== 201)) {
        const error = await storageResponseError("subir_fragmento", response);
        if (error.status === 409 && error.graphCode === "nameAlreadyExists") {
          conflict = true;
          break;
        }
        throw error;
      }
      if (end === content.byteLength) {
        const uploaded = (await response.json()) as { name?: string };
        if (uploaded.name !== candidate) throw new Error(`SharePoint no confirmó el nombre ${candidate} en la carpeta ${folderName}; solicita revisión.`);
      }
    }
    if (!conflict) return { filename: candidate, objectKey: `invoices/${folderName}/${candidate}` };
  }
  throw new DocumentStorageError("crear_archivo", 409, "nameAlreadyExists");
}

export async function downloadDocument(objectKey: string) {
  const token = await getMicrosoftGraphToken();
  const response = await fetch(`${await documentUrl(objectKey, token)}:/content`, {
    headers: { Authorization: `Bearer ${token}` },
    cache: "no-store",
  });
  if (!response.ok) {
    const detail = await graphErrorDetail(response);
    throw new Error(`No fue posible recuperar el documento de SharePoint (${response.status}). ${detail}`);
  }
  return response;
}

export async function deleteDocument(objectKey: string) {
  const token = await getMicrosoftGraphToken();
  const response = await fetch(await documentUrl(objectKey, token), {
    method: "DELETE",
    headers: { Authorization: `Bearer ${token}` },
    cache: "no-store",
  });
  if (!response.ok && response.status !== 404) {
    throw new Error(`No fue posible eliminar el documento de SharePoint (${response.status}).`);
  }
}

export async function renameInvoiceStorage(
  files: Array<{ id: string; filename: string; fileKind: string; objectKey: string }>,
  targetBaseName: string,
) {
  if (files.length === 0) return [];
  const paths = files.map((file) => file.objectKey.split("/"));
  const folders = new Set(paths.map((parts) => parts[1]));
  if (folders.size !== 1 || paths.some((parts) => parts.length !== 3 || parts[0] !== "invoices" || !parts[2])) {
    throw new Error("Los archivos del expediente no comparten una ruta de almacenamiento válida.");
  }

  const oldFolder = [...folders][0];
  if (!oldFolder) throw new Error("No fue posible determinar la carpeta actual del expediente.");
  const token = await getMicrosoftGraphToken();
  const oldFolderUrl = await folderUrl(oldFolder, token);
  const targetFolderUrl = await folderUrl(targetBaseName, token);

  if (oldFolder !== targetBaseName) {
    const [currentFolder, destinationFolder] = await Promise.all([
      fetch(oldFolderUrl, { headers: { Authorization: `Bearer ${token}` }, cache: "no-store" }),
      fetch(targetFolderUrl, { headers: { Authorization: `Bearer ${token}` }, cache: "no-store" }),
    ]);

    if (!currentFolder.ok && currentFolder.status !== 404) {
      throw new Error(`No fue posible comprobar la carpeta actual en SharePoint (${currentFolder.status}).`);
    }
    if (!destinationFolder.ok && destinationFolder.status !== 404) {
      throw new Error(`No fue posible comprobar la carpeta destino en SharePoint (${destinationFolder.status}).`);
    }
    if (currentFolder.status === 404 && destinationFolder.status === 404) {
      throw new Error("No se encontró la carpeta del expediente en SharePoint.");
    }
    if (currentFolder.ok && destinationFolder.ok) {
      throw new Error(`Ya existe una carpeta con el nombre destino en SharePoint: ${targetBaseName}`);
    }
    if (currentFolder.ok) {
      const renamed = await fetch(oldFolderUrl, {
        method: "PATCH",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ name: targetBaseName }),
        cache: "no-store",
      });
      if (!renamed.ok) {
        const detail = await graphErrorDetail(renamed);
        throw new Error(`No fue posible renombrar la carpeta en SharePoint (${renamed.status}). ${detail}`);
      }
    }
  }

  const updatedFiles: Array<{ id: string; filename: string; objectKey: string }> = [];
  for (const file of files) {
    const parts = file.objectKey.split("/");
    const currentName = parts[2];
    const targetName = file.fileKind === "pdf" || file.fileKind === "xml"
      ? `${targetBaseName}.${file.fileKind}`
      : currentName;
    const targetObjectKey = `invoices/${targetBaseName}/${targetName}`;

    if (file.fileKind === "pdf" || file.fileKind === "xml") {
      const currentObjectKey = `invoices/${targetBaseName}/${currentName}`;
      const currentUrl = await documentUrl(currentObjectKey, token);
      const targetUrl = await documentUrl(targetObjectKey, token);
      if (currentName !== targetName) {
        const current = await fetch(currentUrl, { headers: { Authorization: `Bearer ${token}` }, cache: "no-store" });
        if (current.status === 404) {
          const alreadyRenamed = await fetch(targetUrl, { headers: { Authorization: `Bearer ${token}` }, cache: "no-store" });
          if (!alreadyRenamed.ok) {
            throw new Error(`No se encontró el archivo en SharePoint para completar el cambio de nombre: ${file.filename}`);
          }
        } else if (!current.ok) {
          throw new Error(`No fue posible comprobar el archivo en SharePoint (${current.status}): ${file.filename}`);
        } else {
          const renamed = await fetch(currentUrl, {
            method: "PATCH",
            headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
            body: JSON.stringify({ name: targetName }),
            cache: "no-store",
          });
          if (!renamed.ok) {
            const detail = await graphErrorDetail(renamed);
            throw new Error(`No fue posible renombrar el archivo en SharePoint (${renamed.status}). ${detail}`);
          }
        }
      }
    }
    updatedFiles.push({
      id: file.id,
      filename: file.fileKind === "pdf" || file.fileKind === "xml" ? targetName : file.filename,
      objectKey: targetObjectKey,
    });
  }

  return updatedFiles;
}

export function isDocumentStorageConfigured() {
  return Boolean(
    (process.env.SHAREPOINT_DRIVE_ID?.trim() || process.env.SHAREPOINT_SITE_ID?.trim()) &&
      process.env.GRAPH_TENANT_ID?.trim() &&
      process.env.GRAPH_CLIENT_ID?.trim() &&
      process.env.GRAPH_CLIENT_SECRET?.trim(),
  );
}
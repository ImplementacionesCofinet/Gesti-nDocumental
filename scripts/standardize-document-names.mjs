import { neon } from "@neondatabase/serverless";
import {
  accountCollectionFilenameBase,
  invoiceFilenameBase,
} from "../lib/document-naming.js";

const applyChanges = process.argv.includes("--apply");
const databaseUrl = process.env.DATABASE_URL?.trim();
const tenantId = process.env.GRAPH_TENANT_ID?.trim();
const clientId = process.env.GRAPH_CLIENT_ID?.trim();
const clientSecret = process.env.GRAPH_CLIENT_SECRET?.trim();
const configuredDriveId = process.env.SHAREPOINT_DRIVE_ID?.trim();
const siteId = process.env.SHAREPOINT_SITE_ID?.trim();
const documentFolder = (process.env.SHAREPOINT_DOCUMENT_FOLDER?.trim() || "invoices")
  .replace(/^\/+|\/+$/g, "");

if (!databaseUrl || !tenantId || !clientId || !clientSecret || (!configuredDriveId && !siteId)) {
  throw new Error(
    "Configura DATABASE_URL, GRAPH_TENANT_ID, GRAPH_CLIENT_ID, GRAPH_CLIENT_SECRET y SHAREPOINT_DRIVE_ID o SHAREPOINT_SITE_ID en el entorno del workspace.",
  );
}

const db = neon(databaseUrl);
const graphBase = "https://graph.microsoft.com/v1.0";
let token;
let driveId = configuredDriveId;

async function graphToken() {
  if (token) return token;
  const response = await fetch(
    `https://login.microsoftonline.com/${encodeURIComponent(tenantId)}/oauth2/v2.0/token`,
    {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        client_id: clientId,
        client_secret: clientSecret,
        scope: "https://graph.microsoft.com/.default",
        grant_type: "client_credentials",
      }),
      cache: "no-store",
    },
  );
  if (!response.ok) throw new Error(`Microsoft Graph rechazó la autenticación (${response.status}).`);
  const payload = await response.json();
  if (!payload.access_token) throw new Error("Microsoft Graph no devolvió un token.");
  token = payload.access_token;
  return token;
}

async function getDriveId(accessToken) {
  if (driveId) return driveId;
  const response = await fetch(
    `${graphBase}/sites/${encodeURIComponent(siteId)}/drive`,
    { headers: { Authorization: `Bearer ${accessToken}` }, cache: "no-store" },
  );
  if (!response.ok) throw new Error(`No fue posible resolver la biblioteca de SharePoint (${response.status}).`);
  const drive = await response.json();
  if (!drive.id) throw new Error("Microsoft Graph no devolvió el ID de la biblioteca.");
  driveId = drive.id;
  return driveId;
}

async function itemUrl(objectKey, accessToken) {
  const [root, invoiceId, ...fileParts] = objectKey.split("/");
  if (root !== "invoices" || !invoiceId || fileParts.length === 0) {
    throw new Error(`La ruta de SharePoint no corresponde a un expediente: ${objectKey}`);
  }
  const folderParts = documentFolder.split("/").filter(Boolean);
  const path = [...folderParts, invoiceId, ...fileParts].map(encodeURIComponent).join("/");
  return `${graphBase}/drives/${encodeURIComponent(await getDriveId(accessToken))}/root:/${path}`;
}

async function folderUrl(folderName, accessToken) {
  const folderParts = documentFolder.split("/").filter(Boolean);
  const path = [...folderParts, folderName].map(encodeURIComponent).join("/");
  return `${graphBase}/drives/${encodeURIComponent(await getDriveId(accessToken))}/root:/${path}`;
}

async function getIssueDate(objectKey, accessToken, fallbackDate) {
  const response = await fetch(`${await itemUrl(objectKey, accessToken)}:/content`, {
    headers: { Authorization: `Bearer ${accessToken}` },
    cache: "no-store",
  });
  if (!response.ok) throw new Error(`No fue posible leer el XML de SharePoint (${response.status}): ${objectKey}`);
  const xml = await response.text();
  const match = xml.match(/<(?:[A-Za-z_][\w.-]*:)?IssueDate\b[^>]*>\s*([^<]+?)\s*<\//i);
  return match?.[1]?.replace(/<!\[CDATA\[|\]\]>/g, "").trim() || fallbackDate;
}

async function renameFile(file, targetName, accessToken) {
  const parts = file.objectKey.split("/");
  const targetObjectKey = [...parts.slice(0, -1), targetName].join("/");
  const oldUrl = await itemUrl(file.objectKey, accessToken);
  const newUrl = await itemUrl(targetObjectKey, accessToken);
  const targetBasename = parts.at(-1);
  if (targetBasename === targetName && file.filename === targetName) return false;

  console.log(`${applyChanges ? "RENOMBRAR" : "VISTA PREVIA"}: ${file.filename} -> ${targetName}`);
  if (!applyChanges) return true;

  const current = await fetch(oldUrl, {
    headers: { Authorization: `Bearer ${accessToken}` },
    cache: "no-store",
  });
  if (current.status === 404) {
    const alreadyRenamed = await fetch(newUrl, {
      headers: { Authorization: `Bearer ${accessToken}` },
      cache: "no-store",
    });
    if (!alreadyRenamed.ok) {
      throw new Error(`No se encontró el archivo original ni el nombre destino en SharePoint: ${file.objectKey}`);
    }
  } else if (!current.ok) {
    throw new Error(`No fue posible comprobar el archivo en SharePoint (${current.status}): ${file.objectKey}`);
  } else {
    const renamed = await fetch(oldUrl, {
      method: "PATCH",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ name: targetName }),
      cache: "no-store",
    });
    if (!renamed.ok) {
      const detail = (await renamed.text()).slice(0, 300);
      throw new Error(`No fue posible renombrar en SharePoint (${renamed.status}): ${detail}`);
    }
  }

  const updated = await db`
    UPDATE invoice_files
    SET filename = ${targetName}, object_key = ${targetObjectKey}
    WHERE id = ${file.id}
    RETURNING id
  `;
  if (updated.length === 0) throw new Error(`SharePoint se renombró, pero no se encontró el archivo ${file.id} en Neon.`);
  return true;
}

async function renameFolder(invoiceId, targetFolder, accessToken) {
  const files = await db`
    SELECT id, object_key AS "objectKey"
    FROM invoice_files
    WHERE invoice_id = ${invoiceId}
  `;
  if (files.length === 0) return false;

  for (const file of files) {
    const [root, folder, filename] = file.objectKey.split("/");
    if (root !== "invoices" || !folder || !filename) {
      throw new Error(`La ruta del archivo ${file.id} no corresponde a una carpeta de expediente válida.`);
    }
  }

  const currentFolders = new Set(files.map((file) => file.objectKey.split("/")[1]));
  const oldFolders = [...currentFolders].filter((folder) => folder !== targetFolder);
  if (oldFolders.length > 1) {
    throw new Error(`Los archivos del expediente ${invoiceId} están repartidos entre varias carpetas de SharePoint.`);
  }
  const oldFolder = oldFolders[0] || targetFolder;
  if (oldFolder === targetFolder) return false;

  console.log(`${applyChanges ? "RENOMBRAR CARPETA" : "VISTA PREVIA CARPETA"}: ${oldFolder} -> ${targetFolder}`);
  const oldUrl = await folderUrl(oldFolder, accessToken);
  const newUrl = await folderUrl(targetFolder, accessToken);
  const destination = await fetch(newUrl, {
    headers: { Authorization: `Bearer ${accessToken}` },
    cache: "no-store",
  });
  if (!destination.ok && destination.status !== 404) {
    throw new Error(`No fue posible comprobar la carpeta destino en SharePoint (${destination.status}): ${targetFolder}`);
  }
  if (!applyChanges) {
    if (destination.ok) throw new Error(`Ya existe una carpeta con el nombre destino en SharePoint: ${targetFolder}`);
    return true;
  }

  const current = await fetch(oldUrl, {
    headers: { Authorization: `Bearer ${accessToken}` },
    cache: "no-store",
  });
  if (current.status === 404) {
    if (!destination.ok) {
      throw new Error(`No se encontró la carpeta original ni la carpeta destino en SharePoint: ${oldFolder}`);
    }
  } else if (!current.ok) {
    throw new Error(`No fue posible comprobar la carpeta en SharePoint (${current.status}): ${oldFolder}`);
  } else if (destination.ok) {
    throw new Error(`Ya existe una carpeta con el nombre destino en SharePoint: ${targetFolder}`);
  } else {
    const renamed = await fetch(oldUrl, {
      method: "PATCH",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ name: targetFolder }),
      cache: "no-store",
    });
    if (!renamed.ok) {
      const detail = (await renamed.text()).slice(0, 300);
      throw new Error(`No fue posible renombrar la carpeta en SharePoint (${renamed.status}): ${detail}`);
    }
  }

  for (const file of files) {
    const parts = file.objectKey.split("/");
    const targetObjectKey = [parts[0], targetFolder, ...parts.slice(2)].join("/");
    if (targetObjectKey === file.objectKey) continue;
    await db`
      UPDATE invoice_files
      SET object_key = ${targetObjectKey}
      WHERE id = ${file.id}
    `;
  }
  return true;
}

const records = await db`
  SELECT
    id,
    source_key AS "sourceKey",
    number,
    prefix,
    folio,
    internal_number AS "internalNumber",
    supplier,
    document_type AS "documentType",
    received_at AS "receivedAt"
  FROM invoice_records
  WHERE (
    source_key NOT LIKE 'pdf:%'
    AND document_type IN ('Factura electrónica', 'Nota crédito', 'Nota débito', 'Documento equivalente')
  ) OR (
    source_key LIKE 'support:%'
    AND document_type = 'Cuenta de cobro'
  )
  ORDER BY received_at, id
`;

const allFiles = await db`
  SELECT
    id,
    invoice_id AS "invoiceId",
    filename,
    file_kind AS "fileKind",
    object_key AS "objectKey"
  FROM invoice_files
  ORDER BY created_at, id
`;
const filesByInvoice = new Map();
for (const file of allFiles) {
  const files = filesByInvoice.get(file.invoiceId) ?? [];
  files.push(file);
  filesByInvoice.set(file.invoiceId, files);
}

const accounts = records.filter((record) =>
  record.documentType === "Cuenta de cobro" &&
  record.sourceKey.startsWith("support:") &&
  (filesByInvoice.get(record.id) ?? []).some((file) => file.fileKind === "pdf"),
);
const [counter] = await db`
  SELECT value FROM document_counters WHERE key = 'account_collection'
`;
let highestNumber = Number(counter?.value ?? 0);
for (const record of accounts) {
  const currentSequence = record.internalNumber?.match(/^CC-(\d+)$/)?.[1];
  if (currentSequence) highestNumber = Math.max(highestNumber, Number(currentSequence));
}

if (applyChanges && accounts.length > 0) {
  await db`
    INSERT INTO document_counters ("key", "value")
    VALUES ('account_collection', ${highestNumber})
    ON CONFLICT ("key") DO UPDATE
    SET "value" = GREATEST(document_counters."value", EXCLUDED."value")
  `;
}

async function allocateAccountNumber() {
  const [next] = await db`
    INSERT INTO document_counters ("key", "value")
    VALUES ('account_collection', 1)
    ON CONFLICT ("key") DO UPDATE
    SET "value" = document_counters."value" + 1
    RETURNING "value"
  `;
  if (!next) throw new Error("No fue posible asignar un consecutivo interno.");
  return `CC-${String(next.value).padStart(6, "0")}`;
}

const sequenceByInvoice = new Map();
let previewNumber = highestNumber;
for (const record of accounts) {
  const existingSequence = record.internalNumber?.match(/^CC-\d+$/)?.[0];
  const internalNumber = existingSequence || (applyChanges
    ? await allocateAccountNumber()
    : `CC-${String(++previewNumber).padStart(6, "0")}`);
  sequenceByInvoice.set(record.id, internalNumber);
  if (record.number !== internalNumber || record.internalNumber !== internalNumber) {
    console.log(`${applyChanges ? "ACTUALIZAR" : "VISTA PREVIA"}: cuenta ${record.id} -> ${internalNumber}`);
    if (applyChanges) {
      await db`
        UPDATE invoice_records
        SET number = ${internalNumber},
            internal_number = ${internalNumber},
            updated_at = ${new Date().toISOString()}
        WHERE id = ${record.id}
      `;
    }
  }
}

const accessToken = await graphToken();
let renamedCount = 0;
let renamedFolderCount = 0;
for (const record of records) {
  const files = filesByInvoice.get(record.id) ?? [];
  if (record.documentType === "Cuenta de cobro") {
    const pdf = files.find((file) => file.fileKind === "pdf");
    const internalNumber = sequenceByInvoice.get(record.id) || record.internalNumber;
    if (!pdf || !internalNumber) continue;
    const baseName = accountCollectionFilenameBase({
      receivedAt: record.receivedAt,
      supplier: record.supplier,
      internalNumber,
    });
    if (await renameFile(pdf, `${baseName}.pdf`, accessToken)) renamedCount += 1;
    if (await renameFolder(record.id, baseName, accessToken)) renamedFolderCount += 1;
    continue;
  }

  const pdf = files.find((file) => file.fileKind === "pdf");
  if (!pdf) continue;
  const xml = files.find((file) => file.fileKind === "xml");
  const issueDate = xml
    ? await getIssueDate(xml.objectKey, accessToken, record.receivedAt)
    : record.receivedAt;
  const baseName = invoiceFilenameBase({
    issueDate,
    receivedAt: record.receivedAt,
    prefix: record.prefix,
    folio: record.folio,
    number: record.number,
    supplier: record.supplier,
  });
  if (await renameFile(pdf, `${baseName}.pdf`, accessToken)) renamedCount += 1;
  if (xml && await renameFile(xml, `${baseName}.xml`, accessToken)) renamedCount += 1;
  if (await renameFolder(record.id, baseName, accessToken)) renamedFolderCount += 1;
}

console.log(`${applyChanges ? "Operación completada" : "Vista previa completada"}: ${renamedCount} archivo(s) y ${renamedFolderCount} carpeta(s) ${applyChanges ? "renombrado(s)" : "por renombrar"}.`);
if (!applyChanges) {
  console.log("Para aplicar los cambios: pnpm documents:standardize-names -- --apply");
}

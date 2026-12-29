export function documentDatePart(documentDate: string, fallbackDate: string): string;
export function invoiceStorageFolder(baseName: string, invoiceId: string): string;
export function existingInvoiceFolder(files: Array<{ fileKind: string; objectKey: string }>): string;

export function invoiceFilenameBase(document: {
  issueDate: string;
  receivedAt: string;
  prefix: string;
  folio: string;
  number: string;
  supplier: string;
}): string;

export function accountCollectionFilenameBase(document: {
  receivedAt: string;
  supplier: string;
  internalNumber: string;
}): string;

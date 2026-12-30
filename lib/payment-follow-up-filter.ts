type PaymentFollowUpInvoice = {
  supplier: string;
  number: string;
  paymentBatchId?: string;
  causationDocument?: string;
  paymentBatchCreatedBy?: string;
};

export function hasCausationDocument(value?: string) {
  return Boolean(value?.trim());
}

export function matchesCausationFilter(value: string | undefined, filter: "all" | "present" | "missing") {
  return filter === "all" || hasCausationDocument(value) === (filter === "present");
}

export function matchesPaymentFollowUp(
  invoice: PaymentFollowUpInvoice,
  search: string,
  onlyMine: boolean,
  userEmail: string,
) {
  const query = search.trim().toLowerCase();
  return (!onlyMine || Boolean(userEmail) && invoice.paymentBatchCreatedBy?.trim().toLowerCase() === userEmail.trim().toLowerCase()) &&
    (!query || [invoice.supplier, invoice.number, invoice.paymentBatchId, invoice.causationDocument]
      .some((value) => value?.toLowerCase().includes(query)));
}

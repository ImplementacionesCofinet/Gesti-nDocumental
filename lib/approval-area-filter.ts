export function matchesApprovalArea(
  invoice: { approverArea?: string; area: string },
  filter: string,
) {
  return filter === "__all__" ||
    (invoice.approverArea || invoice.area).trim().toLowerCase() === filter.trim().toLowerCase();
}

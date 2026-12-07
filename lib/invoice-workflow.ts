export function getPaymentApproverEmail(workflowState: Record<string, unknown>) {
  if (typeof workflowState.paymentApprovedByEmail === "string") {
    return workflowState.paymentApprovedByEmail.toLowerCase();
  }

  const visits = Array.isArray(workflowState.workflowVisits)
    ? workflowState.workflowVisits.filter((visit): visit is Record<string, unknown> =>
        Boolean(visit) && typeof visit === "object",
      )
    : [];
  const lastApproverVisit = [...visits].reverse().find((visit) => visit.role === "Aprobador");
  return typeof lastApproverVisit?.user === "string" ? lastApproverVisit.user.toLowerCase() : undefined;
}

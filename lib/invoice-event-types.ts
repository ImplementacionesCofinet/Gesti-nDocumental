export const invoiceEventTypes = {
  radication: "radicacion",
  assignment: "asignacion",
  dianReportLoaded: "reporte_dian_cargado",
  sentToLegalizations: "envio_legalizaciones",
  approval: "aprobacion",
  rejection: "rechazo",
  return: "devolucion",
  comment: "comentario",
  documentUploaded: "documento_cargado",
  documentReplaced: "documento_reemplazado",
  causation: "causacion",
  legalization: "legalizacion",
  paymentPreparation: "preparacion_pago",
  paymentApproval: "aprobacion_pago",
  paymentApprovalReturn: "devolucion_aprobador_pago",
  payment: "pago",
  paymentProofUploaded: "comprobante_pago",
  adminMove: "movimiento_administrador",
  invoiceUpdated: "actualizacion_factura",
} as const;

export type InvoiceEventType = (typeof invoiceEventTypes)[keyof typeof invoiceEventTypes];

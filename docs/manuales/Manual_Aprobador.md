# Manual de usuario: Aprobador

## Para qué sirve este rol

El Aprobador revisa las facturas asignadas a su usuario o a sus áreas. Decide si la compra puede continuar a Contabilidad, si debe volver al Radicador o si debe pasar a rechazo manual en la DIAN.

## Inicio de operación

A partir del **14-dic-2026**, las aprobaciones se realizan en esta aplicación, no en el Excel. Las facturas pendientes que estaban en el Excel ya fueron cargadas:

- Las aprobaciones pendientes están en **Pendientes**.
- Las facturas que ya estaban aprobadas están en Contabilidad, con la observación registrada en el Excel.
- Las facturas que tenían una observación volvieron al Radicador con un comentario.

## Cómo entrar y cambiar de rol

1. Abre la aplicación e inicia sesión con tu cuenta corporativa de Microsoft.
2. Si tienes más de un rol, usa el selector de la parte superior para elegir **Aprobador**. Si solo tienes este rol, la aplicación lo muestra automáticamente.
3. Usa el menú **Bandejas** de la izquierda para cambiar de vista.

![captura: inicio de sesión con Microsoft y selector del rol activo]

## Bandejas y vistas

- **Mis tareas** abre **Pendientes**: facturas que están actualmente asignadas a ti o a un grupo de tus áreas y requieren revisión. Selecciona una fila para abrir el expediente.
- **Aprobadas**: seguimiento de las facturas que aprobaste. Muestra la fecha de aprobación, el área que aparece actualmente en la factura y la bandeja y el estado actuales. Puedes abrir el expediente en solo lectura; no permite editar ni aprobar desde esta vista.
- **Devueltas**: Normalmente estará vacía: cuando devuelves una factura, pasa a la bandeja del Radicador.
- **Todos**: reúne las facturas que puedes consultar desde tu rol, incluidas las tareas pendientes y las archivadas que te corresponde ver.
- **Archivo**: muestra las facturas archivadas que puedes consultar; para el Aprobador son las que aprobaste y tienen comprobante de pago.

En las listas puedes buscar por factura, proveedor o NIT. Si tienes más de un área, usa el filtro **Área**. También puedes cambiar el orden por fecha de vencimiento.

![captura: menú de bandejas, pestañas, búsqueda y filtro por área]

En **Aprobadas**, selecciona una fila o el número de la factura para consultar sus datos, motivos, comentarios e historial. Puedes previsualizar el PDF y ver o descargar los documentos y soportes. Selecciona de nuevo la fila o usa **Cerrar detalle** para cerrarlo sin perder la búsqueda ni el filtro. Solo aparecen facturas con una aprobación registrada por tu usuario; las aprobaciones de otras personas no dan acceso por esta vista.

## Revisar una factura

1. Abre **Pendientes** y selecciona la factura.
2. Revisa proveedor, NIT, valor, vencimiento, tipo de documento y descripción de la compra.
3. Abre el PDF y los demás documentos del expediente. Revisa también los soportes adicionales y los comentarios anteriores.
4. Verifica que la factura corresponda a tu área. Si no, usa **Devolver al Radicador** con el motivo **Área no corresponde**.
5. Elige la acción que corresponda.

![captura: expediente abierto con datos, documentos, comentarios y acciones]

### Aprobar y enviar a Contabilidad

1. En **Observación para Contabilidad**, escribe qué se compró y para qué se compró.
2. Si es una nota crédito, completa también la factura relacionada y el motivo del ajuste. Pulsa **Guardar información de la nota** si quieres dejar esos datos guardados antes de enviar.
3. Pulsa **Enviar a Contabilidad**.
4. La factura sale de tus pendientes y queda en la bandeja de Contabilidad, en estado **En revisión**. La observación queda en los comentarios del expediente.

La observación es obligatoria. En una nota crédito también son obligatorios la factura relacionada y el motivo del ajuste.

### Devolver al Radicador

1. Pulsa **Devolver al Radicador**.
2. Selecciona una categoría para el motivo: **Falta de documentos o soportes**, **Área no corresponde**, **Datos incompletos o incorrectos**, **Centro de costos o área**, **Corrección solicitada al proveedor**, **Diferencia de valor o concepto** u **Otro**.
3. Escribe el detalle del motivo.
4. Pulsa **Devolver al Radicador** para confirmar.

La categoría y el detalle son obligatorios. El expediente queda en la bandeja del Radicador, en estado **Devuelta**. No aparecerá como una tarea pendiente para ti mientras esté allí.

### Enviar a rechazo manual

Esta acción **no rechaza directamente la factura en la DIAN**. Envía el expediente al rol que completa el rechazo manual.

Para rechazar una factura necesitas la nota crédito del proveedor. Tú eres responsable de gestionarla, no Contabilidad:

1. Solicita al proveedor la nota crédito.
2. Cuando llegue al buzón de facturación, descárgala.
3. Adjúntala a la factura que vas a rechazar y envíala a rechazo manual.
4. La nota crédito también llega a la aplicación: el Radicador la registra y te la asigna al área de la factura original, y aparece en tus **Pendientes** como un documento aparte. Apruébala y envíala a Contabilidad, indicando la factura relacionada y el motivo del ajuste.

Mientras esperas la nota crédito, la factura sigue en tus **Pendientes**; deja un comentario indicando que la solicitaste.

En la aplicación:

1. Pulsa **Enviar a rechazo manual**.
2. Selecciona la categoría y escribe el motivo.
3. Selecciona la nota crédito en PDF requerida.
4. Pulsa **Enviar a rechazo**. La aplicación guarda el PDF antes de mover el expediente.

Si el archivo no se guarda, la factura no sale de tu bandeja. El PDF debe ser válido y pesar como máximo 4 MB. El equipo de rechazos manuales completa después el trámite en la DIAN.

### Agregar un comentario

1. En **Comentarios e historial**, escribe el comentario.
2. Pulsa **Guardar comentario**.

No se puede guardar un comentario vacío. Quedará asociado a tu nombre y al rol activo. Un comentario no cambia la bandeja ni el estado de la factura.

### Subir un soporte

1. En **Documentos y soportes**, pulsa **Subir soporte** y elige un archivo.
2. Pulsa **Guardar soporte**.
3. Confirma que aparezca en la lista de documentos del expediente.

Se aceptan PDF, JPG y PNG de hasta 4 MB. Hay un máximo de seis archivos asociados al expediente, incluidos los documentos que ya tenga. El soporte queda disponible para el siguiente rol. No se pueden agregar archivos cuando la factura ya está archivada.

## Estados de las facturas

- **Nueva**: recién recibida y pendiente de revisión inicial del Radicador.
- **En revisión**: está siendo gestionada por la bandeja asignada. Para el Aprobador, normalmente significa que requiere su decisión.
- **Devuelta**: volvió al Radicador para corregir o completar información.
- **Por rechazar**: está en la bandeja de rechazos manuales para completar el trámite ante la DIAN.
- **En pago**: llegó a Tesorería para gestionar el pago.
- **Archivada**: el expediente se cerró. No significa por sí sola que todas las facturas archivadas hayan sido pagadas.

La pestaña **Aprobadas** es un seguimiento de decisiones anteriores; no es un estado adicional de la factura. Allí se muestra dónde está ahora el expediente.

## Facturas anteriores al 1-dic-2026

Las facturas recibidas antes del **1-dic-2026** no aparecen en las bandejas ni en las vistas de esta aplicación. Si buscas una factura anterior a esa fecha, no podrás consultarla aquí.

## Preguntas frecuentes

**No veo una factura pendiente. ¿Qué reviso?**
Confirma que el rol activo sea **Aprobador**, revisa el filtro de área y borra el texto de búsqueda. Solo aparecen las facturas asignadas a ti o a tus áreas. Las facturas devueltas al Radicador ya no están en tu bandeja.

**¿Sigo aprobando en el Excel?**
No. Desde el 14-dic-2026 solo cuentan las aprobaciones hechas en la aplicación.

**La factura no es de mi área. ¿Qué hago?**
Devuélvela al Radicador con el motivo **Área no corresponde**.

**Contabilidad me devolvió una factura. ¿Dónde está?**
Busca en **Pendientes**. La factura vuelve a Aprobación en estado **En revisión**.

**¿Puedo enviar a Contabilidad sin escribir una observación?**
No. La observación debe explicar qué se compró y para qué.

**¿Puedo rechazar directamente en la DIAN?**
No desde este rol. Puedes enviar el expediente a rechazo manual, con el motivo y la nota crédito PDF requeridos.

**¿Por qué no puedo rechazar sin la nota crédito?**
Porque el rechazo debe ir soportado con la nota crédito del proveedor, y gestionarla es responsabilidad del área que hizo la compra.

**Me llegó una nota crédito a Pendientes. ¿Qué hago?**
El Radicador te la asignó porque corresponde a una factura de tu área. Apruébala y envíala a Contabilidad indicando la factura relacionada y el motivo del ajuste.

**¿Puedo editar los datos de la factura?**
No. En este rol puedes revisar los datos, dejar comentarios, agregar soportes y tomar una decisión. Para corregir información de radicación, devuelve el expediente al Radicador.

**No encuentro una factura recibida antes del 1-dic-2026.**
Esas facturas no se muestran en la aplicación.

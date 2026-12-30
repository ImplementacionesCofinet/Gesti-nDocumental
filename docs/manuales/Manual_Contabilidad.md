# Manual de usuario: Contabilidad

## Para qué sirve este rol

Contabilidad revisa los documentos aprobados, registra la causación y decide si el expediente debe pasar a Preparación de pago o a Legalizaciones. También puede devolver una factura al Aprobador para aclarar información.

## Inicio de operación

A partir del **14-dic-2026**, las aprobaciones se realizan en la aplicación, no en el Excel. Las facturas aprobadas que vienen del Excel ya están en Contabilidad: conservan la observación del Excel y un comentario con el CP/CF.

## Cómo entrar y cambiar de rol

1. Abre la aplicación e inicia sesión con tu cuenta corporativa de Microsoft.
2. Si tienes más de un rol, usa el selector de la parte superior para elegir **Contabilidad**.
3. En el menú **Bandejas**, selecciona la vista que necesitas.

![captura: selector de rol y menú de Contabilidad]

## Bandejas y vistas

- **Por revisar**: documentos que están actualmente en la bandeja de Contabilidad y requieren revisión.
- **Causadas**: documentos en Contabilidad que ya tienen un número de causación registrado.
- **Pendientes por aprobar**: consulta de solo lectura de facturas pendientes en la bandeja del Aprobador, en todas las áreas. Permite buscar, filtrar por área y abrir el expediente sin moverlo ni editarlo. Esta consulta también está disponible para Preparación de pago.
- **Todos**: facturas disponibles para consulta desde Contabilidad.
- **Archivo**: expedientes archivados que puedes consultar.

En las listas puedes buscar por factura, proveedor, NIT o área. También puedes filtrar por **PDF de causación** para encontrar facturas a las que les falta ese documento. Selecciona una fila para abrir el expediente.

![captura: bandejas Por revisar, Causadas y Pendientes por aprobar]

En **Pendientes por aprobar**, selecciona una fila o el número de la factura para desplegar sus datos, motivos, comentarios e historial. Puedes previsualizar el PDF y ver o descargar los documentos y soportes. Selecciona de nuevo la fila o usa **Cerrar detalle** para cerrarlo sin perder la búsqueda ni el filtro. El acceso desde esta vista termina cuando la factura deja de estar pendiente, salvo que corresponda consultarla por otra bandeja o permiso existente.

## Revisar un documento

1. Abre **Por revisar** y selecciona una factura.
2. Revisa la observación del Aprobador, los comentarios, los datos del documento y los soportes.
3. Decide si el documento genera una obligación de pago o corresponde a un gasto pagado de contado que debe ir a Legalizaciones.
4. Si necesitas aclaración, devuélvelo al Aprobador con un motivo.

![captura: factura en revisión contable con comentarios y documentos]

## Registrar causación y enviarla a Preparación de pago

Antes de enviar a Preparación de pago, el número de causación **y su PDF son obligatorios**.

1. En **Documento de causación**, escribe el número en formato prefijo-número, por ejemplo `CP-12345`, `FP-12345` o `CF-12345`.
2. Pulsa **Guardar causación**.
3. En **PDF del documento de causación**, selecciona el archivo PDF.
4. Pulsa **Guardar PDF**. Si ya había uno, el botón indica **Reemplazar PDF**.
5. Comprueba que el número y el PDF actual aparezcan en el expediente.
6. Pulsa **Enviar a Preparación de pago**.

Si cambias el número de causación después de subir el PDF, vuelve a cargar y guardar el PDF para ese número. La aplicación no permite enviar el documento a Preparación de pago si falta el número válido o el PDF vigente.

El PDF debe tener formato válido y pesar como máximo 4 MB. Al reemplazarlo, el documento anterior se conserva en el historial.

Antes de enviar, registra y guarda el **valor neto a pagar** en pesos colombianos enteros, igual o mayor que cero. El valor original de la factura permanece intacto. Si el neto supera el valor de la factura, confirma la advertencia. Si Preparación devuelve el expediente, puedes corregir el neto, la causación y el PDF.

![captura: número de causación, PDF actual y botón Enviar a Preparación de pago]

## Notas crédito y corrección de tipo

En un documento en revisión de tu bandeja, puedes corregir el tipo entre **Factura electrónica** y **Nota crédito** indicando el motivo. El cambio queda en la bitácora y no mueve el expediente ni modifica sus archivos.

Para enviar una nota crédito a Rechazos manuales, selecciona **Enviar a rechazo manual**, revisa el motivo prellenado e indica la factura relacionada si falta. La categoría es **Nota crédito aplicada**. Este envío no exige otra nota crédito adjunta, causación ni valor neto; Rechazos manuales realiza su gestión y archiva el expediente.

## Enviar a Legalizaciones

Si el gasto de viaje fue pagado de contado y debe quedar registrado en una legalización:

1. Abre el expediente y confirma que corresponde a ese caso.
2. Pulsa **Enviar a Legalizaciones**.
3. El expediente pasa a Legalizaciones para que registren el documento de legalización y lo envíen a Archivo.

Este camino se usa cuando no se genera una obligación de pago. No requiere número ni PDF de causación.

## Devolver al Aprobador

1. Pulsa **Devolver al Aprobador**.
2. Selecciona la categoría del motivo y escribe el detalle.
3. Pulsa **Devolver al Aprobador** para confirmar.

La categoría y el detalle son obligatorios. El expediente vuelve a **Pendientes** del Aprobador, en estado **En revisión**. Las categorías disponibles incluyen falta de soportes, área no correspondiente, datos incorrectos o incompletos, centro de costos o área, corrección al proveedor, diferencia de valor o concepto y otro.

## Agregar un soporte o comentario

**Para subir un soporte:**

1. En **Documentos y soportes**, pulsa **Subir soporte**.
2. Selecciona un PDF, JPG o PNG y pulsa **Guardar soporte**.
3. Confirma que el archivo aparezca en el expediente.

El archivo debe pesar como máximo 4 MB. Se permiten hasta seis archivos asociados al expediente, incluidos los documentos que ya tenga.

**Para dejar un comentario:**

1. Escribe el texto en **Comentarios e historial**.
2. Pulsa **Guardar comentario**.

No se puede guardar un comentario vacío.

## Registrar una factura manualmente

La vista de Contabilidad también muestra **Registrar factura**.

1. Pulsa **Registrar factura**.
2. Completa los datos obligatorios del documento y adjunta el PDF.
3. Pulsa **Registrar factura**.

El PDF debe pesar como máximo 4 MB y ser válido. El nuevo documento queda en la bandeja del Radicador, en estado **Nueva**, para que siga el flujo normal.

## Estados de las facturas

- **Nueva**: documento recibido o registrado, pendiente de revisión inicial del Radicador.
- **En revisión**: está siendo gestionada por la bandeja asignada, incluida Contabilidad.
- **Devuelta**: regresó al Radicador para completar o corregir información.
- **Por rechazar**: está en la bandeja de rechazo manual para completar el trámite ante la DIAN.
- **En pago**: está en Tesorería para gestionar el pago.
- **Archivada**: el expediente se cerró. No significa por sí sola que la factura se haya pagado.

## Facturas anteriores al 1-dic-2026

Las facturas recibidas antes del **1-dic-2026** no aparecen en las bandejas ni en las vistas de esta aplicación.

## Preguntas frecuentes

**¿Sigo aprobando en el Excel?**
No. Desde el 14-dic-2026, las aprobaciones se hacen en la aplicación. Las facturas pendientes ya fueron cargadas a sus bandejas.

**¿Por qué no puedo enviar a Preparación de pago?**
Verifica que el número de causación tenga el formato solicitado y que hayas guardado el PDF vigente. Se necesitan ambos.

**¿Puedo reemplazar un PDF de causación?**
Sí. Pulsa **Reemplazar PDF** y guarda el nuevo archivo. El anterior permanece en el historial.

**¿Qué hago con una factura aprobada que viene del Excel?**
La observación del Excel y el comentario con el CP/CF aparecen en el expediente. Revisa esa información y continúa con la causación y su PDF, o con la ruta que corresponda.

**¿Puedo gestionar los pendientes de aprobación de todas las áreas desde esta vista?**
Puedes consultarlos en **Pendientes por aprobar** y filtrar por área. Esa vista es de solo lectura; para actuar sobre una factura debes hacerlo desde su bandeja correspondiente.

**No encuentro una factura recibida antes del 1-dic-2026.**
Esas facturas no se muestran en la aplicación.

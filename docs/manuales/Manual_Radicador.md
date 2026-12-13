# Manual de usuario: Radicador

## Para qué sirve este rol

El Radicador revisa los documentos recibidos, corrige los datos de radicación cuando es necesario y envía cada expediente al área y al Aprobador que correspondan.

## Inicio de operación

A partir del **14-dic-2026**, las aprobaciones se realizan en la aplicación, no en el Excel. Las facturas pendientes del Excel ya fueron cargadas a la aplicación:

- Las que siguen pendientes de aprobación están en **Pendientes** del Aprobador.
- Las facturas que ya estaban aprobadas están en Contabilidad, con la observación registrada en el Excel.
- Las facturas que tenían una observación volvieron a tu bandeja con un comentario. Atiéndelas desde **Devueltas**.

## Cómo entrar y cambiar de rol

1. Abre la aplicación e inicia sesión con tu cuenta corporativa de Microsoft.
2. Si tienes más de un rol, usa el selector de la parte superior para elegir **Radicador**.
3. Usa el menú **Bandejas** de la izquierda para abrir la vista que necesitas.

![captura: inicio de sesión, selector de rol y menú de bandejas]

## Bandejas y vistas

- **Entrada automática**: documentos nuevos que esperan revisión y asignación. Aquí también aparecen los documentos que registres manualmente.
- **Devueltas**: facturas que regresaron al Radicador con estado **Devuelta**. Abre cada una y lee el motivo y los comentarios antes de corregirla.
- **Todos**: documentos que están actualmente en tu bandeja, tanto nuevos como devueltos.
- **Archivo**: el menú ofrece esta vista, pero no es un archivo general de la empresa. Normalmente estará vacía porque tu lista muestra los documentos que están en la bandeja del Radicador.

Puedes buscar por número de factura, proveedor o NIT. La lista se ordena por fecha de vencimiento y permite cambiar el orden.

![captura: Entrada automática, Devueltas, búsqueda y tabla de documentos]

## Revisar documentos recibidos

1. Abre **Entrada automática** o **Devueltas** y selecciona una fila.
2. Revisa los datos del proveedor, número, valor, vencimiento, tipo de documento y descripción.
3. Abre el PDF y, cuando esté disponible, el documento electrónico asociado. Lee los comentarios y el motivo de devolución.
4. Confirma que el NIT del destinatario corresponda a la organización. Si no coincide, la aplicación no permite radicar el documento.
5. Si los datos de una factura electrónica están equivocados, pulsa **Editar información**, corrige los campos y guarda los cambios.

Las cuentas de cobro y los documentos soporte no tienen la opción de editar información desde esta vista. Si falta un documento, puedes agregar un soporte al expediente.

![captura: factura abierta con datos, documentos y comentario de devolución]

## Sincronizar el buzón

1. En la sección **Buzón de llegada**, revisa el estado del buzón y la hora de la última revisión.
2. Pulsa **Sincronizar ahora**.
3. Espera el resultado. La aplicación informa cuántos documentos nuevos procesó, cuáles ya estaban registrados y si hubo archivos que no pudo procesar.

Las facturas electrónicas llegan con sus documentos PDF y XML. Las cuentas de cobro deben llegar en un único PDF. Si el buzón no está configurado o aparece un error, contacta al administrador.

![captura: sección Buzón de llegada y resultado de Sincronizar ahora]

## Comparar con el listado de la DIAN

1. En **Revisión contra listado DIAN**, pulsa **Cargar Excel DIAN** y selecciona el archivo .xlsx descargado.
2. Revisa los documentos que ya aparecen radicados, los faltantes y las alertas de NIT.
3. El Excel sirve para comparar; no descarga PDF ni XML desde la DIAN.
4. Para un faltante, puedes pulsar **Registrar con PDF** y completar el registro con el PDF recibido.
5. Si la aplicación ofrece la carga de faltantes en lote, selecciona los PDF correspondientes. Solo se registran coincidencias únicas.

![captura: resultados de la comparación DIAN y documentos faltantes]

## Registrar una factura manualmente

1. Pulsa **Registrar factura**.
2. Completa número, tipo de documento, fecha de emisión, valor, proveedor, NIT del proveedor, datos del destinatario y descripción. Puedes agregar vencimiento, plazo de pago y CUFE si los tienes.
3. Adjunta el PDF de la factura. Debe pesar como máximo 4 MB.
4. Pulsa **Registrar factura** para guardar.

El PDF debe ser válido. La factura queda en **Entrada automática**, en estado **Nueva**, para que la revises y la asignes.

![captura: formulario Registrar factura manualmente]

## Asignar o devolver una factura

### Enviar al Aprobador del área

1. Abre el expediente en **Entrada automática** o **Devueltas**.
2. En **Destino**, selecciona el área que corresponde a la factura.
3. Para una nota crédito, selecciona el área de la factura original.
4. En **Aprobador específico**, elige una persona si debe revisarla alguien en particular. Si no, deja **Enviar a todos los del área** para que quede asignada al grupo.
5. Pulsa **Radicar y asignar**.

Las áreas y aprobadores disponibles dependen de los usuarios activos configurados. Si no aparece el área, o no tiene aprobadores disponibles, solicita al administrador que la configure. Si el NIT destinatario no coincide, no podrás completar la asignación.

![captura: selección del área y del Aprobador o grupo]

### Registrar y asignar una nota crédito

La nota crédito es un documento separado de la factura original. Regístrala como **Nota crédito** y asígnala al Aprobador o grupo del área de la factura original. Luego el Aprobador debe indicar cuál factura modifica y explicar el motivo del ajuste antes de enviarla a Contabilidad.

La aplicación permite elegir el área y el Aprobador, pero no los completa automáticamente a partir de la factura relacionada. Verifica el área antes de radicar.

### Enviar directamente a Legalizaciones

Si el documento corresponde a un gasto de viaje pagado de contado y debe quedar soportado en una legalización, selecciona **Legalizaciones** en **Destino** y pulsa **Enviar a Legalizaciones**. No lo envíes a Contabilidad para causación.

### Atender una factura devuelta

1. Abre **Devueltas** y selecciona la factura.
2. Lee el motivo de devolución y los comentarios. Esto incluye las facturas del Excel que volvieron con un comentario.
3. Completa o corrige la información y los soportes que falten.
4. Selecciona de nuevo el área correcta y, si aplica, el Aprobador específico.
5. Pulsa **Radicar y asignar**.

La factura vuelve a la bandeja del Aprobador en estado **En revisión**. Si no estás de acuerdo con el destino, conversa con el área solicitante antes de reasignar.

## Agregar un soporte o comentario

**Para subir un soporte:**

1. Abre **Documentos y soportes** y pulsa **Subir soporte**.
2. Selecciona un PDF, JPG o PNG y pulsa **Guardar soporte**.
3. Comprueba que aparezca en el expediente.

El archivo debe pesar como máximo 4 MB. Se permiten hasta seis archivos asociados al expediente, incluidos los documentos que ya tenga.

**Para dejar un comentario:**

1. Escribe el comentario en **Comentarios e historial**.
2. Pulsa **Guardar comentario**.

No se puede guardar un comentario vacío. El comentario queda en el expediente y no cambia por sí solo la bandeja.

## Estados de las facturas

- **Nueva**: documento recibido o registrado, pendiente de revisión inicial.
- **En revisión**: está siendo gestionada por la bandeja asignada.
- **Devuelta**: regresó al Radicador para completar o corregir información.
- **Por rechazar**: está en la bandeja de rechazo manual para completar el trámite ante la DIAN.
- **En pago**: está en Tesorería para gestionar el pago.
- **Archivada**: el expediente se cerró. No significa por sí sola que la factura se haya pagado.

## Facturas anteriores al 1-dic-2026

Las facturas recibidas antes del **1-dic-2026** no aparecen en las bandejas ni en las vistas de esta aplicación.

## Preguntas frecuentes

**¿Sigo aprobando en el Excel?**
No. Desde el 14-dic-2026, las aprobaciones se hacen en la aplicación. Las facturas pendientes ya están en la bandeja del Aprobador.

**¿Qué hago con una factura que volvió con un comentario desde el Excel?**
Abre **Devueltas**, lee el comentario, corrige o completa el expediente y vuelve a asignarlo al área correspondiente.

**¿A qué área asigno una nota crédito?**
Al área de la factura original. Selecciona esa área y el Aprobador específico o grupo correspondiente.

**¿La comparación con la DIAN descarga el PDF?**
No. La comparación identifica faltantes; los documentos deben venir del buzón o cargarse con el PDF recibido.

**No puedo radicar porque el NIT no coincide. ¿Qué hago?**
Verifica el documento y el destinatario. La aplicación bloquea la asignación cuando el NIT receptor no coincide; solicita ayuda si los datos son correctos y la alerta continúa.

**No encuentro una factura anterior al 1-dic-2026.**
Esas facturas no se muestran en la aplicación.

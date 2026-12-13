# Manual de usuario: Administrador

## Para qué sirve este rol

El Administrador consulta las facturas de todas las bandejas, revisa el avance del circuito, configura usuarios y áreas y puede mover un expediente cuando necesita corregirse su destino. Mover una factura no equivale a aprobarla ni a realizar la tarea del rol de destino.

## Inicio de operación

A partir del **14-dic-2026**, las aprobaciones se realizan en la aplicación, no en el Excel. Las facturas pendientes ya fueron cargadas a las bandejas correspondientes: las pendientes de aprobación están en Aprobador, las aprobadas están en Contabilidad con la observación del Excel y las que tenían observación volvieron al Radicador con un comentario.

## Cómo entrar y cambiar de rol

1. Abre la aplicación e inicia sesión con tu cuenta corporativa de Microsoft.
2. Si tienes más de un rol configurado, usa el selector de la parte superior para cambiar el rol activo. Si no aparece el selector, solo tienes un rol disponible en esa sesión.
3. Con **Administrador** activo, usa el menú lateral para abrir las vistas de seguimiento y las bandejas.

La opción **Usuarios y roles** solo aparece para la cuenta administradora principal. Tener el rol Administrador en otra cuenta no da acceso a esa pantalla.

![captura: vista general del Administrador, selector de rol y menú lateral]

## Vistas del Administrador

- **Resumen**: muestra tarjetas con cantidades por bandeja. Pulsa una tarjeta para abrir esa bandeja sin cambiar el rol.
- La lista **Todos** aparece debajo del resumen y permite revisar las facturas visibles para Administrador.
- **Indicadores**: permite revisar las facturas abiertas por bandeja, el tiempo actual, el responsable, los recorridos anteriores y las devoluciones por motivo. Puedes consultar tiempos por etapa y elegir umbrales de 4, 8, 24, 48 o 72 horas. No presenta promedios ni metas de tiempo.
- **Consulta**: busca documentos por factura, proveedor, NIT, CUFE o valor; permite filtrar por fechas de vencimiento y bandeja actual. Selecciona un resultado para abrir el expediente.
- **Entrada automática**: permite revisar y sincronizar el buzón y comparar el listado Excel de la DIAN. La comparación identifica faltantes y alertas; no descarga documentos desde la DIAN. Esta vista no ofrece el formulario **Registrar factura**.
- **Por aprobar**: muestra globalmente las facturas que esperan decisión del Aprobador.
- **Rechazos manuales**: muestra los expedientes pendientes de completar el rechazo manual.
- **Contabilidad**: muestra los documentos que están en revisión contable.
- **Aprobación de pago**: muestra los documentos que están en esa bandeja. El Administrador puede consultarlos, pero no aprobarlos desde este rol.
- **Preparación de pago**: muestra los documentos que están en preparación.
- **Legalizaciones**: muestra los expedientes pendientes de confirmar en una legalización.
- **Tesorería**: muestra los documentos que esperan gestión de pago.
- **Archivo**: muestra los expedientes archivados.

En las vistas de bandeja puedes buscar, abrir un expediente y descargar la relación Excel de la lista. El Administrador no toma las decisiones propias de Aprobador, Contabilidad, Tesorería u otros roles; debe cambiar a un rol asignado a su cuenta para realizar esas tareas.

![captura: bandejas del Administrador y vista de Consulta]

## Revisar un expediente

1. Abre una bandeja, **Consulta** o **Indicadores** y selecciona el documento.
2. Revisa los datos, documentos, comentarios, historial y bandeja actual.
3. Si hace falta dejar contexto, agrega un comentario en **Comentarios e historial** y pulsa **Guardar comentario**.
4. Si hace falta añadir un soporte, usa **Subir soporte** y luego **Guardar soporte**.
5. Si el documento está en una bandeja o área incorrecta, usa **Mover factura**.

El Administrador puede consultar todas las facturas visibles desde la aplicación. Las recibidas antes del 1-dic-2026 no aparecen.

## Usuarios y roles

La administración de usuarios está restringida a la cuenta administradora principal.

### Agregar un usuario

1. En el menú lateral, pulsa **Usuarios y roles**.
2. En **Agregar usuario**, escribe el correo corporativo.
3. Selecciona uno o varios roles operativos.
4. Selecciona las áreas que correspondan. También puedes escribir un nombre de área nuevo y agregarlo.
5. Pulsa **Agregar usuario**.

La pantalla permite asignar Radicador, Aprobador, Contabilidad, Consulta global, Aprobación de pago, Preparación de pago, Rechazos DIAN manuales, Tesorería y Legalizaciones. No permite asignar el rol Administrador desde esta pantalla.

### Cambiar roles o áreas y activar o inactivar

1. Busca el usuario en **Usuarios registrados**.
2. Marca o desmarca sus roles y áreas.
3. Pulsa **Guardar cambios**.
4. Para suspender temporalmente el acceso, pulsa **Inactivar**. Para restablecerlo, pulsa **Activar**.

Un usuario activo debe conservar al menos un rol. La cuenta administradora principal está protegida: no se pueden cambiar sus roles ni inactivarla.

![captura: Usuarios y roles con selección de roles y áreas]

## Multi-área

Un usuario puede tener varias áreas asignadas. Para configurarlas, selecciona varias áreas en su ficha o agrega una nueva y guarda los cambios.

Cuando Radicador envía una factura al grupo de un área, los Aprobadores activos configurados para esa área pueden verla. Si la factura debe llegar a una persona concreta, Radicador la asigna individualmente. Antes de asignar, verifica que exista un Aprobador activo para esa área.

## Mover factura

1. Abre el expediente y pulsa **Mover factura**.
2. Elige el tipo de destino:
   - **Área**: selecciona un área del desplegable. Este destino envía la factura al grupo de Aprobadores de esa área.
   - **Usuario específico**: selecciona el área y escribe el correo del usuario. Debe pertenecer a esa área y tener el rol Aprobador activo.
   - **Bandeja/Etapa**: elige Radicador, Aprobador, Contabilidad, Legalizaciones, Preparación de pago o Rechazos DIAN manuales.
3. Si el destino requiere área, selecciónala del desplegable. Para Aprobador, Contabilidad y Preparación de pago, el área es obligatoria.
4. Selecciona un motivo: **Área no corresponde**, **Usuario no disponible (vacaciones/ausencia)**, **Error de radicación**, **Corrección de flujo** u **Otro**.
5. Si seleccionas **Otro**, escribe la explicación.
6. Pulsa **Confirmar movimiento** y revisa el mensaje de resultado.

![captura: ventana Mover factura con destino, área y motivo]

### Restricciones de Mover factura

- Para un destino por área, el desplegable muestra áreas con usuarios activos y el rol requerido. Un usuario específico debe pertenecer al área elegida y tener activo el rol Aprobador.
- No permite mover directamente a **Aprobación de pago** ni a **Tesorería**. Esas bandejas se alcanzan mediante el flujo de preparación y aprobación de lotes de pago.
- No permite mover una factura que ya esté en un lote de pago. La ventana de movimiento no la retira del lote; la aplicación solicita que salga del lote antes de intentarlo de nuevo.
- Para mover a **Preparación de pago**, el expediente debe tener un número de causación válido y su PDF vigente.
- No se puede mover una factura recibida antes del **1-dic-2026**.

El movimiento conserva los comentarios y los documentos del expediente. Si los datos de la factura cambian mientras se procesa el movimiento, actualiza la lista e inténtalo de nuevo.

## Estados de las facturas

- **Nueva**: documento recibido o registrado, pendiente de revisión inicial.
- **En revisión**: está siendo gestionada por la bandeja asignada.
- **Devuelta**: regresó al Radicador para completar o corregir información.
- **Por rechazar**: está en la bandeja de rechazo manual para completar el trámite ante la DIAN.
- **En pago**: está en Tesorería para gestionar el pago.
- **Archivada**: el expediente se cerró. No significa por sí sola que la factura se haya pagado.

En la bandeja de Aprobación de pago, la decisión puede aparecer como **Pendiente** (aún no decidida), **En espera** (en espera de aprobación) o **Aprobada** (aprobada para continuar a Tesorería). Son resultados de la decisión de pago, no estados generales del expediente.

## Facturas anteriores al 1-dic-2026

Las facturas recibidas antes del **1-dic-2026** no aparecen en las bandejas, en las búsquedas ni en los resultados de esta aplicación.

## Preguntas frecuentes

**¿Puedo aprobar una factura desde la vista Administrador?**
No. Puedes consultar el expediente y moverlo, pero para aprobarlo debes tener el rol correspondiente asignado y seleccionarlo en el selector de rol.

**¿Puedo mover una factura directamente a Tesorería?**
No. Tesorería recibe documentos mediante el flujo de lotes de pago.

**¿Por qué no me deja mover una factura a Preparación de pago?**
Comprueba que tenga el número de causación y el PDF vigente. Si está en un lote, primero debe salir de ese lote.

**¿Puedo agregar un rol Administrador a otro usuario?**
No desde **Usuarios y roles**. La cuenta administradora principal está protegida y ese rol no se asigna desde la pantalla.

**No encuentro una factura recibida antes del 1-dic-2026.**
Esas facturas no se muestran en la aplicación.

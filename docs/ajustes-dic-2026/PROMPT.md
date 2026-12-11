# Ajustes al aplicativo Gesti-nDocumental (gestión de facturas recibidas)

## Contexto

Este repositorio es el aplicativo de gestión de facturas de proveedores de Inversora Arcilaza S.A.S. (Cofinet). La base de datos es PostgreSQL en Neon. Una factura recorre bandejas según el rol: radicador → aprobador del área → contabilidad / legalizaciones → preparación de pago → aprobación de pago → tesorería. También existe el rol administrador.

Los usuarios finales son de habla hispana: todos los textos visibles en la interfaz deben quedar en español.

## Cómo quiero que trabajes

1. **Antes de modificar nada**, explora el repositorio y entrega un resumen corto con: stack (frontend, backend, ORM, migraciones), modelo de datos de usuarios, roles, áreas, facturas, bandejas/estados y lotes de pago, y dónde se generan los informes. Luego propón un plan por fases con los archivos que vas a tocar y **espera mi confirmación**.
2. Trabaja **una fase a la vez** y haz un commit por requerimiento, con un mensaje claro (ej. `feat(radicador): enviar a legalizaciones`).
3. Todo cambio de base de datos va en una **migración versionada y reversible**. No se pierden datos existentes: los datos actuales se migran al nuevo modelo.
4. Toda acción que cambie el estado, el área o los documentos de una factura debe quedar en la **trazabilidad/auditoría**: quién, cuándo, de dónde a dónde y el motivo. Si no existe una tabla de historial, propón crearla.
5. Valida los permisos **en el backend**, no solo ocultando botones en el frontend.
6. No pongas credenciales, secretos ni cadenas de conexión en el código. Usa las variables de entorno que ya existen.
7. Si un requerimiento es ambiguo o choca con algo que ya existe, pregúntame antes de suponer.
8. Los permisos de cada rol ya se configuran desde el módulo de roles del Administrador (por ejemplo, al Radicador ya se le quitó el rechazo manual por esa vía). Para las acciones nuevas de este prompt, regístralas como permisos configurables en ese mismo módulo, en vez de dejarlas fijas en el código, y no cambies los permisos que ya están configurados.
9. Agrega o actualiza pruebas en los puntos críticos: permisos, multi-área, parseo de nombres de archivo y comprobante por lote.

---

## Fase 1 — Textos e informes (cambios rápidos)

**1.1 Informe en .xlsx.** El informe que hoy se descarga en `.xls` debe descargarse en `.xlsx`. Usa una librería que genere Excel moderno de verdad, no un HTML/CSV renombrado. Revisa que el tipo MIME y la extensión sean correctos.

**1.2 Columna "Folio".** En el informe, el encabezado de la columna "Folio" pasa a ser **"No. de documento"**. Cambia solo la etiqueta, no el nombre del campo en la base de datos.

**1.3 Botón de comentario.** El botón del chulito (✓) que guarda comentarios debe mostrar el texto o tooltip **"Guardar comentario"**, de modo que se entienda qué hace.

**1.4 Motivo de rechazo.** El motivo "Mala asignación" se reemplaza por **"Área no corresponde"**. Si el motivo está guardado como texto en la base de datos, crea una migración que actualice los registros históricos. Si es un catálogo, actualiza el catálogo.

## Fase 2 — Rol Radicador

**2.1 Enviar directo a Legalizaciones.** Hoy el radicador, al revisar una factura, solo puede asignarla a un área o a un usuario. Agrega la opción de **enviarla directamente a la bandeja del rol Legalizaciones**, como un destino más en el mismo flujo de asignación.

**2.2 Carga masiva: nombres de archivo sin prefijo.** Después de cargar el reporte de facturas recibidas de la DIAN, el radicador puede subir masivamente las facturas que no llegaron por correo. Hoy el sistema identifica cada archivo por su nombre, en uno de estos formatos:

- `CUFE`
- `NIT_PREFIJO_FOLIO`
- `NIT_SIN_PREFIJO_FOLIO` (cuando la factura no tiene prefijo)

Cambio requerido: aceptar también **`NIT_FOLIO`** (dos segmentos) para facturas sin prefijo, para que el usuario no tenga que escribir obligatoriamente `SIN_PREFIJO`.

- Mantén la compatibilidad con los tres formatos actuales.
- Identifica el formato por la cantidad de segmentos separados por `_` (1 = CUFE, 2 = NIT_FOLIO, 3 = NIT_PREFIJO_FOLIO, o NIT_SIN_PREFIJO_FOLIO si el segmento del medio es `SIN_PREFIJO`). Ignora mayúsculas/minúsculas y la extensión del archivo.
- Cruza contra el reporte DIAN cargado. Con `NIT_FOLIO` se busca el documento de ese NIT con ese folio y sin prefijo. Si no aparece o hay más de una coincidencia, no lo asocies a ciegas: muestra un error claro por archivo.
- Actualiza el texto de ayuda de la pantalla de carga con los formatos aceptados.
- Agrega pruebas unitarias del parser con todos los casos.

**2.3 Quitar el adjunto de certificado de rechazo.** Elimina del flujo de rechazo el campo (o la obligación) de adjuntar un certificado de rechazo. No borres los certificados ya guardados.

## Fase 3 — Multi-área y vistas de seguimiento

**3.1 Multi-área.** Un usuario debe poder pertenecer a **varias áreas** a la vez. Ejemplo: una persona que aprueba facturas de Compras de café y de Producción, u otra de Gestión Humana y Transportes.

- Cambia la relación usuario–área a muchos a muchos (tabla intermedia, ej. `usuario_areas`) y migra el área actual de cada usuario sin perder datos.
- En la administración de usuarios, permite asignar y quitar varias áreas.
- La bandeja del aprobador muestra las facturas de **todas** sus áreas, con una columna "Área" y un filtro por área.
- Una factura asignada a un área la ven todos los usuarios de esa área. Ajusta los permisos y las notificaciones.
- Revisa todos los lugares del código que hoy asumen un solo `area_id` por usuario.

**3.2 Contabilidad ve lo pendiente por aprobar.** El rol Contabilidad debe tener una vista **de solo lectura** con las facturas que están pendientes de aprobación en las áreas.

**3.3 Vista de aprobadas con ubicación actual.** Agrega una vista de facturas aprobadas que muestre en qué **bandeja o etapa está el proceso ahora** (ej. "En preparación de pago", "En tesorería", "Pagada"). Como mínimo la ve el aprobador, con las facturas que aprobó.

## Fase 4 — Pagos y tesorería

**4.1 Preparador de pago ve lo pendiente de aprobación de pago.** Vista de solo lectura con las facturas que el preparador ya preparó y están pendientes en la aprobación de pago.

**4.2 Preparación de pago: ver el documento de causación.** En la sección **"Revisión contable"**, el rol Contabilidad registra el campo **"Documento de causación"**. Es un consecutivo con formato `prefijo-número`, por ejemplo `CP-12345`, `FP-12345` o `CF-12345`. El tesorero ya ve este dato.

- Muestra el **Documento de causación** al preparador de pago, en **solo lectura**: en el detalle de la factura dentro de preparación de pago y como **columna en la bandeja** de preparación de pago, para que pueda buscarlo y filtrarlo.
- Usa el mismo campo que guarda Contabilidad y reutiliza el componente o la consulta que ya usa tesorería. No crees un campo nuevo ni dupliques lógica.
- El preparador no puede editar este valor.
- Si una factura llega a preparación de pago sin documento de causación, muestra "Sin documento de causación" de forma visible.

**4.3 Reemplazar documentos.** Si alguien sube un documento equivocado, debe poder **reemplazarlo** mientras la factura esté en su etapa. Guarda la versión anterior en el historial: no la borres. Registra quién lo reemplazó y cuándo.

**4.4 Devolver al aprobador de pago.** Agrega la opción de **devolver la factura al aprobador de pago**, con comentario obligatorio. [CONFIRMAR: el rol que devuelve es Tesorería]

**4.5 Comprobante de pago por lote.** El tesorero sube **un solo comprobante por lote de pago**, y ese comprobante queda asociado automáticamente a **todas las facturas del lote**. Si el concepto de lote no existe o no está bien modelado, propón el modelo antes de implementarlo.

**4.6 Informe de tesorería.** Botón en la bandeja de tesorería que exporte a `.xlsx` las facturas que están en esa bandeja: proveedor, NIT, No. de documento, valor, fecha, lote, área y estado. Usa los mismos filtros que tenga la bandeja.

## Fase 5 — Administrador

**5.1 Mover facturas entre bandejas/áreas.** El administrador debe poder **reasignar o mover** una factura a otra bandeja, área o usuario. Caso principal: el radicador la asignó a un área equivocada, y el administrador la corrige sin esperar a que esa área la devuelva.

- Motivo obligatorio (con "Área no corresponde" como opción).
- Queda registrado en la trazabilidad, con origen y destino.
- Se notifica al área o usuario de destino, si el sistema ya maneja notificaciones.
- Solo disponible para el rol Administrador, validado en el backend.

## Fase 6 — Manuales de usuario

Genera un **manual por rol** en `docs/manuales/` (Markdown), basado en lo que el código permite hacer realmente a cada rol después de estos cambios. Cada manual incluye: para qué sirve el rol, cómo entrar, cada bandeja y vista, cada acción paso a paso, estados posibles y preguntas frecuentes. Deja marcadores `![captura: ...]` donde haga falta una captura de pantalla.
**Empieza por el manual del Aprobador**, que es la prioridad. Después siguen Radicador, Contabilidad, Legalizaciones, Preparador de pago, Aprobador de pago, Tesorero y Administrador.

**6.1 Descarga del manual desde el aplicativo (PDF).**

- En el encabezado superior, **al lado del selector de rol** (el desplegable que hoy muestra el rol activo, por ejemplo "Aprobación de pago"), agrega un botón con ícono y tooltip **"Descargar manual"**.
- El botón descarga en **PDF** el manual del **rol activo en ese momento**. Si el usuario cambia de rol en el selector, el botón pasa a descargar el manual del nuevo rol.
- El nombre del archivo es `Manual_<Rol>.pdf`, por ejemplo `Manual_Aprobador.pdf`.
- El Markdown de `docs/manuales/` es la fuente única. Genera los PDF a partir de él con un script del proceso de build (por ejemplo, un comando `npm run manuales`) o en el servidor, según lo que mejor encaje con el stack. Propón la opción antes de implementarla. No mantengas los PDF a mano por separado.
- El PDF debe verse presentable: portada con el nombre del aplicativo y del rol, fecha de versión, índice, títulos y numeración de páginas.
- Si el manual de un rol todavía no existe, el botón queda deshabilitado con el tooltip "Manual en preparación"; no debe fallar.
- Cada usuario solo descarga el manual de los roles que tiene asignados. Valídalo en el backend si la descarga pasa por un endpoint.

---

## Al terminar cada fase

Dame un resumen con: qué cambió, migraciones creadas, cómo probarlo manualmente (usuario/rol y pasos) y cualquier supuesto que hayas tomado.
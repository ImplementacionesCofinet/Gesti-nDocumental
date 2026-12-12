# Ajustes al aplicativo Gesti-nDocumental (gestión de facturas recibidas)

## Contexto
Este repositorio es el aplicativo de gestión de facturas de proveedores de Inversora Arcilaza S.A.S. (Cofinet). La base de datos es PostgreSQL en Neon. Una factura recorre bandejas según el rol: radicador → aprobador del área → contabilidad / legalizaciones → preparación de pago → aprobación de pago → tesorería. También existe el rol administrador.

Los usuarios finales son de habla hispana: todos los textos visibles en la interfaz deben quedar en español.

## Base de datos: cómo se aplican los cambios
- Los cambios de esquema y datos los aplica JP manualmente desde el SQL Editor de Neon. Producción NO tiene historial de migraciones de Drizzle (drizzle.__drizzle_migrations no existe).
- Nunca propongas ni ejecutes pnpm db:migrate ni drizzle-kit push contra producción. Para cada cambio entrega el archivo SQL listo para pegar (envuelto en BEGIN; … COMMIT;), su reversión, una consulta de verificación previa y una posterior.
- Estado al 10 de diciembre de 2026: 0010 y 0011 aplicadas en producción desde el SQL Editor; el código de las fases 1, 1B y 2 está integrado en main y publicado.

## Cómo quiero que trabajes
1. **Antes de modificar nada**, explora el repositorio y entrega un resumen corto con: stack (frontend, backend, ORM, migraciones), modelo de datos de usuarios, roles, áreas, facturas, bandejas/estados y lotes de pago, y dónde se generan los informes. Luego propón un plan por fases con los archivos que vas a tocar y **espera mi confirmación**.
2. Trabaja **una fase a la vez** y haz un commit por requerimiento, con un mensaje claro (ej. `feat(radicador): enviar a legalizaciones`).
3. Todo cambio de base de datos va en una **migración versionada y reversible**. No se pierden datos existentes: los datos actuales se migran al nuevo modelo.
4. Toda acción que cambie el estado, el área o los documentos de una factura debe quedar en la **trazabilidad/auditoría**: quién, cuándo, de dónde a dónde y el motivo. Si no existe una tabla de historial, propón crearla.
5. Valida los permisos **en el backend**, no solo ocultando botones en el frontend.
6. No pongas credenciales, secretos ni cadenas de conexión en el código. Usa las variables de entorno que ya existen.
7. Si un requerimiento es ambiguo o choca con algo que ya existe, pregúntame antes de suponer.
8. En "Usuarios y roles", el administrador asigna roles por usuario con casillas (Radicador, Aprobador, Contabilidad, Consulta global, Aprobación de pago, Preparación de pago, Rechazos DIAN manuales, Tesorería, Legalizaciones). Un usuario puede tener varios roles. No hay permisos por acción y no se va a crear ese sistema ahora. Cada acción nueva queda disponible para el rol que le corresponde y se valida en el backend contra los roles del usuario. No cambies las asignaciones de roles existentes.
9. Agrega o actualiza pruebas en los puntos críticos: permisos, multi-área, parseo de nombres de archivo y comprobante por lote.

---


## Orden de trabajo y salida a producción
El aplicativo **sale a producción el lunes 14 de diciembre de 2026**. Hasta ahora ha estado en pruebas, pero existe **una sola base de datos** (Neon), que tiene facturas, documentos y flujos de prueba mezclados con facturas reales. El orden de trabajo es:
1. Fase 1 (ya hecha).
2. **Fase 1B — Bitácora de eventos.** Va primero para que todas las acciones nuevas de las fases siguientes registren su evento desde que se construyen.
3. **Fases 2, 3, 4 y 5**, más el **0.5 (PDF de causación)**, que debe estar listo antes del lunes.
4. **Fase 0 (0.2, 0.3, 0.4 y 0.6):** backup, scripts de limpieza e importación, y checklist. Se escriben **al final**, sobre el modelo de datos ya definitivo (multi-área, lotes, PDF de causación), y se ejecutan el fin de semana del 12–13 de diciembre.
5. **Fases 6 y 7** (manuales y reportería). Pueden salir después del lunes, porque usan los eventos que se acumulen desde el arranque.

Las migraciones de cualquier fase que salga después del lunes no pueden perder datos reales.

## Fase 1 — Textos e informes (cambios rápidos)
**1.1 Informe en .xlsx.** El informe que hoy se descarga en `.xls` debe descargarse en `.xlsx`. Usa una librería que genere Excel moderno de verdad, no un HTML/CSV renombrado. Revisa que el tipo MIME y la extensión sean correctos.

**1.2 Columna "Folio".** En el informe, el encabezado de la columna "Folio" pasa a ser **"No. de documento"**. Cambia solo la etiqueta, no el nombre del campo en la base de datos.

**1.3 Botón de comentario.** El botón del chulito (✓) que guarda comentarios debe mostrar el texto o tooltip **"Guardar comentario"**, de modo que se entienda qué hace.

**1.4 Motivo de rechazo.** El motivo "Mala asignación" se reemplaza por **"Área no corresponde"**. Si el motivo está guardado como texto en la base de datos, crea una migración que actualice los registros históricos. Si es un catálogo, actualiza el catálogo.

## Fase 1B — Bitácora de eventos (siguiente a ejecutar)
La directora contable necesita auditar tiempos y quién hizo qué. Los tiempos solo se pueden medir si cada evento queda registrado desde el arranque, así que esta parte de la Fase 7 se implementa **ahora**, antes de las demás fases: cada acción nueva que se construya en las fases 2 a 5 debe registrar su evento desde el principio.
- Revisa si ya existe una tabla de historial o trazabilidad y si cubre todo lo siguiente. Si no, crea una tabla **append-only** (ej. `factura_eventos`) con: id, factura_id, tipo de evento, estado o bandeja de origen, estado o bandeja de destino, área, usuario_id, rol con el que actuó, fecha y hora (`timestamptz`, mostrada en hora de Colombia), motivo o comentario, `origen` (`aplicativo` | `migracion_excel` | `admin` | `backfill`) y metadata JSON.
- **Cada acción** del flujo debe escribir un evento en la misma transacción que el cambio: radicar, cargar reporte DIAN, asignar a área o usuario, enviar a legalizaciones, aprobar, rechazar, devolver (a quién), comentar, reemplazar documento, causar (con el documento de causación), legalizar, preparar pago, aprobar pago, devolver al aprobador de pago, pagar o subir comprobante (con el lote), y el movimiento de bandeja hecho por el administrador.
- Lista los lugares del código donde cambia el estado de una factura y confirma que ninguno quede sin evento.
- Nadie puede editar ni borrar eventos desde la interfaz.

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

## Fase 0 — Preparación para producción (se escribe al final, se ejecuta el fin de semana)
**0.2 Copia de seguridad antes de limpiar.** Antes de borrar cualquier cosa, dame los pasos para crear una **branch o snapshot en Neon** con el estado actual, y una copia de los archivos almacenados. Identifica dónde se guardan los documentos (R2, S3, blob, la propia base, etc.).

**0.3 Limpieza selectiva de datos de prueba (NO es un reinicio total).** ⚠️ En la misma base conviven **datos de prueba** (documentos de ejemplo y flujos que yo probé) con **facturas reales**: el radicador ya cargó todas las facturas reales con corte al 10 de diciembre de 2026 a las 4:00 p. m., incluidas las que faltaban del reporte DIAN. **Las facturas reales no se pueden perder.** Por eso el script (ej. `scripts/limpieza-pruebas.ts`) trabaja en dos pasos:

*Paso 1 — Clasificar (solo lectura).* Genera un `.xlsx` con **cada factura** y estas columnas: id, NIT, proveedor, No. de documento, CUFE, fecha de creación, usuario que la creó, ¿está en algún reporte DIAN cargado?, estado o bandeja actual, cantidad de eventos o movimientos, archivos asociados y **acción propuesta**:
- `BORRAR`: documento de prueba (no es una factura real: archivo de ejemplo, NIT o folio inventado, o no cruza con el reporte DIAN). [CONFIRMAR: criterio exacto para identificar pruebas, por ejemplo usuario creador, rango de fechas o no estar en el reporte DIAN]
- `CONSERVAR`: factura real sin movimientos de prueba.
- `CONSERVAR Y REVERTIR`: factura real que pasó por flujos de prueba. Vuelve al estado en que la dejó el radicador. Se borran los comentarios, aprobaciones, causaciones, lotes y eventos de prueba, pero se conservan la radicación y la asignación hechas por el radicador. [CONFIRMAR: a qué estado debe volver]

Yo reviso ese Excel y, si hace falta, corrijo la columna de acción a mano.

*Paso 2 — Ejecutar.* El script lee el Excel revisado y aplica las acciones en una transacción. Borra también los archivos de las facturas marcadas `BORRAR` en el almacenamiento.
- Al borrar facturas de prueba, elimina previamente sus filas en `dian_report_confirmations`; la clave foránea hacia `invoice_records` usa `ON DELETE RESTRICT`.
- Conserva **todos** los datos maestros: usuarios (incluidos los de prueba: **no se borran usuarios**), roles, permisos, áreas, relación usuario–área, catálogos y configuración.
- Conserva los reportes DIAN reales cargados.
- Por defecto corre en `--dry-run`. La ejecución real exige confirmación explícita (ej. escribir el nombre de la base).
- Lo corro yo. Tú no lo ejecutas.
- Al terminar muestra los conteos de antes y después por tabla y por acción.

*Eventos de arranque.* Las facturas reales que se cargaron antes de que existiera la bitácora (Fase 1B) reciben un evento de radicación (y de asignación, si aplica) con su fecha real de creación y `origen = backfill`, para que su línea de tiempo empiece bien.

**Cuándo se corre:** el fin de semana del 12–13 de diciembre, sin movimiento en el aplicativo. Orden: backup (0.2) → limpieza (0.3) → importación del Excel (0.4) → verificación.

**0.4 Migración del histórico desde el Excel de aprobaciones.** Antes del aplicativo, las facturas se aprobaban en un Excel. Hay que traer al aplicativo la decisión de cada factura (aprobada o rechazada), con sus observaciones, para que los aprobadores no repitan el trabajo.
- Crea un script de importación (ej. `scripts/importar-historico-excel.ts`) que reciba la ruta del Excel como argumento.
- **Estructura del Excel** (archivo `Reporte_Facturación_Electrónica_DIAN_-_DICIEMBRE_2026.xlsx`, hoja **`REPORTE DIAN DIC`**, encabezados en la fila 1, unas 208 filas; la hoja `BD` es un resumen y se ignora):

  | Columna Excel | Uso |
  |---|---|
  | `Folio` | Folio. Casi siempre es número; a veces texto (ej. `NC24`); vacío en cuentas de cobro |
  | `Fra Abr` | Prefijo. Vacío = sin prefijo |
  | `Fecha Emision` | Fecha de emisión (fecha) |
  | `Fecha Recepción` | Fecha de recepción en la DIAN (texto ISO o fecha) |
  | `NIT` | NIT o cédula del proveedor (número, sin dígito de verificación) |
  | `TERCEROS` | Nombre del proveedor. En cuentas de cobro empieza por `CUENTA DE COBRO` |
  | `Total` | Valor total |
  | `Area` | Área asignada en el Excel |
  | `Nombre aprobador` | Casi siempre vacío |
  | `ESTADO` | `APROBADO`, `PENDIENTE`, `RECHAZADO` o vacío |
  | `Cbte` | Documento de causación, en formatos inconsistentes: `CP8244`, `cp8190`, `CF 948 ok`, `CF-950 OK`, `OE 1234`, `NB1017` |
  | `OBSERVACIONES` | Texto libre; a veces una sola letra (`A`, `C`) o la palabra `LEGALIZACIONES` |
  | `FORMA DE PAGO`, `ESTADO DEL PAGO` | Vacías: ignorar |

- **Cruce con las facturas del aplicativo** (no hay CUFE en el Excel):
  1. Facturas: **NIT + prefijo + folio**, normalizados (texto, mayúsculas, sin espacios ni guiones; NIT sin puntos ni DV). Prefijo vacío = sin prefijo.
  2. Cuentas de cobro sin folio: **NIT + Total** (y fecha de emisión para desempatar). Hay un NIT con dos cuentas de cobro de valores distintos.
  3. Filas vacías, sin NIT o con `ESTADO` vacío: se omiten y van al reporte.
  4. Filas duplicadas de la misma factura (ej. NIT 7545605, FES-24127, aparece dos veces): se aplican una sola vez, uniendo las observaciones.
- **Qué hacer según `ESTADO`:**
  - `PENDIENTE` → no se toca la factura. Solo se reporta si el área del Excel no coincide con la del aplicativo.
  - `APROBADO` → **bandeja de Contabilidad**. Tratamiento de `Cbte` según su prefijo:
    - **`CP` y `CF`** (documentos de causación): se normalizan a `PREFIJO-NÚMERO`, sin el texto "ok" (ej. `CF 948 ok` → `CF-948`, `cp8190` → `CP-8190`), y se guardan en el campo **Documento de causación**.
    - **`OE`** (legalización de servicios de trilla y marcación) y **`NB`** (documentos de cuentas por pagar): son **documentos adicionales**. **No** van en Documento de causación, que queda vacío. Se agregan al comentario de migración, ej. "Documento adicional: OE-1234".
    - Cualquier otro prefijo: va al comentario y se reporta.
    - En todos los casos, el texto original de `Cbte` queda en el comentario de migración.
  - Aunque el Documento de causación venga diligenciado, **Contabilidad debe subir el PDF de ese documento** antes de enviar la factura a preparación de pago (ver 0.5).
  - `RECHAZADO` → ver abajo.
- **Observaciones:** se guardan como comentario de migración, salvo los valores de una sola letra. [CONFIRMAR: significado de `A` y `C`]
- **Área distinta:** si el área del Excel no coincide con la del aplicativo, no se cambia automáticamente. Se reporta en una hoja aparte.
- **Las facturas ya existen en el aplicativo** (las cargó el radicador). La importación **no crea facturas**: solo actualiza las que encuentra. Las filas del Excel sin factura en el aplicativo van al reporte para revisión manual.
- Por cada fila que cruce:
  - **Aprobada** → la factura pasa directamente a la **bandeja de Contabilidad**.
  - **Rechazada** → la factura queda rechazada, con el motivo y las observaciones del Excel. [CONFIRMAR: si debe volver al radicador o quedar cerrada]
  - Guarda las observaciones como comentario y registra un evento con `origen = migracion_excel`, el aprobador que aparece en el Excel (o el usuario de migración si no aparece) y la fecha del Excel.
- No toques facturas que ya avanzaron en el aplicativo más allá de la aprobación del área. Repórtalas como conflicto.
- Modo `--dry-run` con reporte en `.xlsx`: filas que cruzaron, filas sin factura en el aplicativo, filas duplicadas y filas con datos incompletos. Nada se importa a ciegas.
- Que sea idempotente: correrlo dos veces no debe duplicar comentarios ni eventos.
- Los eventos con `origen = migracion_excel` se **excluyen de los indicadores de tiempos** de la Fase 7, porque no reflejan tiempos reales del aplicativo.

**0.5 PDF obligatorio del documento de causación.** En la sección **"Revisión contable"**, junto al campo Documento de causación, Contabilidad debe poder **adjuntar el PDF** de ese documento.
- Revisa si ya existe un adjunto para esto. Si existe, ajústalo; si no, créalo.
- Solo acepta archivos `.pdf`, con un tamaño máximo razonable.
- El botón **"Enviar a Preparación de pago" queda bloqueado** mientras falte el número del documento de causación o su PDF, con un mensaje claro de qué falta.
- El PDF se puede reemplazar si se subió uno equivocado (como en el 4.3), conservando el anterior en el historial.
- El preparador de pago, el tesorero y Dirección contable pueden ver y descargar el PDF en solo lectura, junto al número (4.2).
- Subirlo o reemplazarlo genera un evento en la bitácora.
- Las facturas importadas desde el Excel con número de causación llegan **sin PDF**, así que Contabilidad lo adjunta antes de enviarlas. Agrega en la bandeja de Contabilidad un indicador o filtro de **"Falta PDF de causación"**.
- Esto debe estar listo **antes del lunes**, porque las facturas migradas lo necesitan desde el primer día.

**0.6 Checklist de salida.** Entrégame una lista corta y ordenada para el fin de semana y el lunes: backup, migraciones pendientes, limpieza selectiva (clasificar → revisar → ejecutar), importación del Excel (dry-run → revisar → ejecutar), verificación de conteos y pruebas de humo por rol.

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

## Fase 7 — Reportería y auditoría
Se construye sobre la bitácora de eventos de la Fase 1B. Todos los reportes tienen filtros (rango de fechas, área, usuario, proveedor/NIT, estado o bandeja) y exportación a `.xlsx`.

**7.1 Rol "Dirección contable".** Crea un **rol nuevo**, aparte de Contabilidad, para la directora contable. Este rol ve **todas las áreas y todas las facturas en solo lectura**, tiene acceso a todos los reportes de esta fase y no puede aprobar, rechazar ni mover facturas. Sus permisos se configuran desde el módulo de roles del administrador, como los demás, y su selector de rol y manual funcionan igual que en los otros roles.

**7.2 Trazabilidad por factura.** En el detalle de cada factura, una **línea de tiempo** con todos sus eventos: fecha y hora, usuario, rol, acción, de dónde a dónde, motivo o comentario, y el tiempo transcurrido entre cada paso.

**7.3 Reporte de tiempos por etapa.**
- Tiempo que pasó cada factura en cada etapa: radicación → aprobación del área → contabilidad o legalizaciones → preparación de pago → aprobación de pago → tesorería o pago, y el tiempo total de punta a punta.
- Promedio, mediana y máximo por etapa, por área y por usuario.
- Mostrar en días y horas, en días calendario. Si es fácil, agrega días hábiles de Colombia (con festivos) como opción.
- Las facturas devueltas cuentan cada paso por la etapa, y la cantidad de devoluciones queda visible.
- Excluye los eventos con `origen = migracion_excel`.

**7.4 Antigüedad de pendientes.** Por bandeja y área: cuántas facturas hay pendientes y hace cuánto, en rangos (0–2, 3–5, 6–10, más de 10 días), con alerta visual para las que pasen un umbral configurable.

**7.5 Actividad por usuario.** Quién hizo qué en un rango de fechas: cantidad de aprobaciones, rechazos, devoluciones y movimientos, con detalle exportable.

**7.6 Reportería de tesorería** (además del 4.6).
- Pagos realizados por rango de fechas, con lote, comprobante y facturas incluidas.
- Pendientes de pago ordenados por fecha de vencimiento, con totales.
- Resumen por lote: cantidad de facturas, valor total y estado. [CONFIRMAR: campos o cortes adicionales que pida tesorería]

**7.7 Tablero de seguimiento.** Una vista resumen para la directora contable con: facturas por estado, tiempos promedio por etapa del período, pendientes más antiguos y devoluciones del período, con acceso a cada reporte de arriba.

---

## Al terminar cada fase
Dame un resumen con: qué cambió, migraciones creadas, cómo probarlo manualmente (usuario/rol y pasos) y cualquier supuesto que hayas tomado.

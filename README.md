# Gestión documental de facturas

Aplicación interna desplegable en Vercel, con PostgreSQL administrado por Neon, autenticación Microsoft Entra ID y documentos privados en SharePoint mediante Microsoft Graph.

## Requisitos

- Node.js 22 o posterior
- pnpm 11.25.0
- Proyecto Vercel conectado al repositorio
- Base de datos Neon
- Aplicación registrada en Microsoft Entra ID
- Sitio y biblioteca privada de SharePoint

## Configuración

Copia `.env.example` a `.env.local` para desarrollo. En Vercel configura las mismas variables en Project Settings > Environment Variables; no subas `.env.local` ni secretos al repositorio.

- `DATABASE_URL`: cadena pooled de Neon para la aplicación.
- `AUTH_SECRET`: secreto aleatorio de Auth.js; genera uno con `openssl rand -base64 32`.
- `AUTH_MICROSOFT_ENTRA_ID_ID`, `AUTH_MICROSOFT_ENTRA_ID_SECRET`, `AUTH_MICROSOFT_ENTRA_ID_ISSUER`: credenciales y tenant de la aplicación Entra.
- `CRON_SECRET`: secreto aleatorio compartido con Vercel Cron para la sincronización programada.
- `APP_ADMIN_EMAIL`: cuenta administradora principal, fija y protegida. Valor de producción: `automatizaciones.cofinet@cofinet.com.au`.
- `APP_ROLE_ASSIGNMENTS`: asignaciones JSON de respaldo/compatibilidad. Las altas y cambios operativos se administran desde Usuarios y roles; quien tenga varios puede cambiar el rol activo desde la barra superior.
- `APP_USER_PROFILES`: JSON opcional por email con `area` y `costCenter`.
- `GRAPH_TENANT_ID`, `GRAPH_CLIENT_ID`, `GRAPH_CLIENT_SECRET`: identidad de aplicación usada por Microsoft Graph para correo y SharePoint.
- `NOTIFICATION_EMAIL_EXCLUDED_AREAS`: áreas que no reciben correo de asignación a Aprobador, separadas por comas; compara sin mayúsculas, tildes ni espacios extremos. Por ejemplo: `Compras, Producción`. Las notificaciones internas se conservan. Si falta o está vacía, se envían correos como antes.
- `INVOICE_MAILBOX_ADDRESS`: buzón compartido de facturas; no hay un valor por defecto.
- `INVOICE_MAILBOX_START_DATE`: fecha mínima para sincronizar correos y mostrar facturas. Valor inicial: `2026-12-01`.
- `INBOX_EXCLUDED_SENDERS`: remitentes excluidos, separados por comas; si no se configura, se excluye `auxiliar.contable@cofinet.com.au`. Una lista vacía desactiva este filtro.
- `OWN_COMPANY_NIT`: NIT propio obligatorio para sincronizar; se compara con el emisor del XML tras quitar puntos, espacios y dígito de verificación separado por guion.
- `SHAREPOINT_SITE_ID`: ID del sitio; la app resuelve la biblioteca predeterminada automáticamente.
- `SHAREPOINT_DRIVE_ID`: opcional; configura un drive específico si el sitio tiene más de una biblioteca.
- `SHAREPOINT_DOCUMENT_FOLDER`: ruta base dentro de la biblioteca, por ejemplo `Facturas recibidas` o `Aprobaciones de facturas 2 (EN DESARROLLO)/Facturas recibidas`. La app crea las carpetas que falten.

En Entra registra la URL de callback `https://<dominio-vercel>/api/auth/callback/microsoft-entra-id`. Concede consentimiento de administrador para Microsoft Graph `Mail.Read` (Application) y `Sites.Selected` (Application). TI debe otorgar a la aplicación acceso `write` solo al sitio documental destinado al aplicativo. Restringe también el permiso de correo a `INVOICE_MAILBOX_ADDRESS` mediante Exchange Application RBAC; no dejes `Mail.Read` con alcance a todos los buzones. No concedas `Sites.ReadWrite.All` si `Sites.Selected` es suficiente.

Crea en SharePoint una biblioteca privada con retención, auditoría y respaldo según la política corporativa. Los archivos se guardan bajo `invoices/<invoice-id>/`; el backend los transmite, no genera enlaces anónimos. Las cargas de soporte y comprobantes aceptan PDF, PNG o JPEG hasta 4 MiB, límite deliberado bajo el máximo de body de una función Vercel. Los certificados de rechazo históricos se conservan y pueden consultarse.

## Roles

Ejemplo para `APP_ROLE_ASSIGNMENTS`:

```json
{"radicador@empresa.com":"Radicador","aprobador@empresa.com":"Aprobador","analista.contable@empresa.com":["Contabilidad","Legalizaciones"]}
```

Ejemplo para `APP_USER_PROFILES`:

```json
{"aprobador@empresa.com":{"area":"Compras","costCenter":"Centro de costos 3"}}
```

En **Usuarios y roles** se pueden asignar varias áreas por usuario. El perfil opcional de entorno conserva una sola área y se utiliza para usuarios que aún no tienen un registro administrado en PostgreSQL.

Los roles permitidos son `Administrador`, `Radicador`, `Aprobador`, `Contabilidad`, `Consulta global`, `Aprobación de pago`, `Preparación de pago`, `Rechazos DIAN manuales`, `Tesorería` y `Legalizaciones`. El Radicador puede enviar directamente a Legalizaciones o asignar cada factura a un área y elegir opcionalmente a un Aprobador de esa área. Si no elige uno, todos los Aprobadores activos configurados para el área comparten la tarea y reciben notificación interna; también reciben correo salvo que el área esté excluida. La primera decisión válida mueve la factura una sola vez y la retira de la bandeja del grupo. Configura el área de cada Aprobador desde **Usuarios y roles**. Consulta global puede ver documentos en todas las bandejas y abrir sus soportes; su única acción de workflow es aprobar pagos preparados desde Aprobación de pago. Contabilidad, Aprobación de pago, Preparación de pago y Tesorería tienen acceso de solo lectura al archivo global; cada Aprobador puede consultar las facturas archivadas que aprobó y fueron pagadas, y descargar su comprobante. Después de la causación, Contabilidad envía el documento a Preparación de pago. Preparación de pago selecciona documentos, registra el lote y la fecha, y los envía a Aprobación de pago. Allí se aprueba el pago o se deja en espera; solo los pagos aprobados pasan a Tesorería, que conserva el cierre con comprobante y archivo. Para enviar una factura a rechazo manual, el Aprobador debe adjuntar la nota crédito en PDF; el rol de Rechazos DIAN manuales puede archivarla sin adjuntar un certificado. Legalizaciones puede devolver el expediente al Radicador o a Contabilidad según su origen, con categoría y motivo. Los gastos enviados a Legalizaciones siguen por fuera del circuito de pagos. Los usuarios, roles múltiples y estado activo/inactivo se guardan en PostgreSQL y se administran desde **Usuarios y roles**, opción disponible solo para la cuenta administradora fija. La migración `0003_curvy_cargill.sql` crea la tabla y deja inicializados a `automatizaciones.cofinet@cofinet.com.au` como administrador y a `juan.garcia@cofinet.com.au` con Contabilidad y Legalizaciones. Las API verifican la sesión y la asignación del rol activo.

El reporte DIAN y la carga masiva omiten `Application response`; la sincronización del buzón también omite respuestas independientes, pero conserva las facturas `AttachedDocument` que incluyan una respuesta de validación. Los PDF de faltantes pueden llamarse `CUFE.pdf`, `NIT_PREFIJO_FOLIO.pdf`, `NIT_FOLIO.pdf` o `NIT_SIN_PREFIJO_FOLIO.pdf`; las coincidencias ambiguas no se radican. Se eliminan puntos y espacios del NIT o cédula, y el dígito de verificación solo cuando está separado por guion.

El CUFE se compara sin distinguir mayúsculas y espacios exteriores entre entradas manuales, buzón y carga masiva. Si el buzón encuentra una factura activa, añade los archivos faltantes usando la comprobación de nombres descrita abajo; una radicación manual repetida se rechaza. La carga masiva reutiliza la factura y agrega el PDF faltante cuando está en la bandeja del usuario. Si solo existe un registro oculto o hay varias coincidencias activas, se solicita revisión. Para editar el CUFE y otros datos que cambien nombres de archivos, guarda primero el CUFE por separado.

Los fallos de radicación se registran en el servidor con la etapa y, cuando están disponibles, el estado HTTP y código sanitizado de Graph o el SQLSTATE, sin incluir detalles de la respuesta. La carga consulta si existe cada nombre y, en caso afirmativo, utiliza el ID del archivo como sufijo; errores distintos de un 404 al consultar detienen la operación. La consulta y el PUT directo no son atómicos: cargas simultáneas con el mismo nombre pueden sobrescribirse.

### Recuperación de archivos del buzón

Tras desplegar y verificar la corrección, un usuario con rol Administrador puede consultar `POST /api/admin/inbox-recovery` desde una sesión autenticada del mismo origen. El cuerpo vacío o `{}` es una previsualización sin escrituras. El resultado contiene hasta diez registros, el estado del correo y adjunto, los archivos propuestos o el motivo de omisión. Para continuar, enviar `{ "despuesDe": "<siguiente>" }` usando el cursor de la respuesta, hasta que `siguiente` sea `null`. Los registros anteriores al 23 de diciembre de 2026 a medianoche de Bogotá se omiten; también se informan radicaciones incompletas o inconsistentes.

Por ejemplo, desde la consola del navegador en el aplicativo autenticado:

```js
await fetch("/api/admin/inbox-recovery", {
	method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({}),
}).then((response) => response.json())
```

Revisar cada resultado y ejecutar únicamente los IDs aprobados, en lotes de máximo diez, con `{ "dryRun": false, "confirmacion": "RECUPERAR ARCHIVOS", "ids": ["<id>"] }`. La operación solo procesa radicaciones del correo sin PDF ni XML, o recuperaciones parciales identificadas por su evento administrativo. Exige un único PDF válido y una única factura XML, con CUFE presente y coincidente; los acuses se omiten. No modifica la factura ni crea otra. Por cada archivo registra un evento con origen `admin` y motivo `Recuperación de archivos tras falla de carga`.

```js
await fetch("/api/admin/inbox-recovery", {
	method: "POST", headers: { "Content-Type": "application/json" },
	body: JSON.stringify({ dryRun: false, confirmacion: "RECUPERAR ARCHIVOS", ids: ["<id revisado>"] }),
}).then((response) => response.json())
```

Antes de ejecutar, pausar la sincronización del buzón y cualquier otra carga de archivos, esperar a que terminen las ejecuciones en curso y mantenerlas pausadas durante todos los lotes. La comprobación previa y el PUT no garantizan exclusión entre escritores concurrentes. Si el resultado indica `interrumpida`, revisar todas las rutas de `conciliacion` en SharePoint y la base de datos antes de reintentar; el sistema no elimina archivos huérfanos. Una recuperación parcial confirmada puede reanudarse y solo adjunta el tipo faltante. Un 404 del correo o adjunto se distingue de errores de permisos y de servicio, que requieren revisión.

### Reparación de archivos compartidos

Este modo es independiente de la recuperación anterior y acepta entre uno y diez IDs distintos por llamada. La factura `92418ea4-f611-445a-8505-86424b26452e` siempre se informa como excluida y no se modifica, aunque aparezca en la lista. Solo son elegibles facturas cuyo PDF o XML activo comparte `object_key` con otra factura de CUFE no vacío y distinto, comparado sin mayúsculas ni espacios exteriores. Los archivos históricos de la otra factura también cuentan: así la última factura de un grupo sigue siendo elegible después de reparar las demás. Sin evidencia de un CUFE distinto, se omite.

Tras revisar y desplegar el código, respaldar los datos y pausar la sincronización, cargas y demás escrituras sobre las facturas afectadas hasta completar las verificaciones. Ejecutar desde una sesión autenticada con rol Administrador. El dry-run descarga el adjunto original, pero no escribe en SharePoint ni en PostgreSQL.

Si la radicación no contiene uno o ambos IDs del correo, el modo busca en el buzón registrado durante las 48 horas anteriores y posteriores a `received_at`. Inspecciona los ZIP y compara el CUFE completo y el NIT emisor del XML con los de la factura; no se filtra por dirección de remitente. Debe haber exactamente un adjunto coincidente. Si no hay ninguno, hay varios o no se pueden inspeccionar todos, se omite y se informa el motivo. La búsqueda admite hasta 20 páginas por colección, 2000 correos y 1000 ZIP de hasta 25 MiB cada uno; superar un límite también impide verificar la unicidad. Las discrepancias explícitas entre la radicación y el registro siguen bloqueando la reparación.

La vista previa incluye `correo.fecha`, `correo.asunto` y `correo.adjunto`, además del CUFE verificado, números y archivos. Revisar estos datos antes de aprobar cada factura. La ejecución vuelve a buscar y verificar el correo; no reutiliza la vista previa. El evento guarda los IDs encontrados y el método de localización.

1. Previsualizar en lotes de máximo diez las once facturas indicadas y revisar `cufeVerificado`, `numeroActual`, `numeroNuevo`, `archivosSubir`, `archivosReemplazar` y cualquier `detalle`. Comparar los números con el XML y con las fuentes disponibles. No continuar con facturas omitidas o resultados inesperados.

```js
const idsReparacion = [
  "df7e46f8-71ae-40d0-a10b-826d64ad72ae",
  "055d4c15-181a-45cd-9a97-5f8caf9737da",
  "525a6148-24bc-4c4e-8a0e-10db0ea72f5a",
  "20378878-0030-4f25-b39e-72d448af01be",
  "d3ca2557-bccb-4987-9656-bad88a47d471",
  "639c7a9e-4d3d-4a66-97c0-0c6c0c249b3c",
  "4faf141b-2a50-4c9f-87c1-dae3e62a11e2",
  "e2a434db-bc33-4194-9e93-51abfa32dd4f",
  "eee91972-f438-45a6-a891-0c8407104952",
  "350cb249-3a0c-4af6-ba4e-4cccf466d918",
  "49bdafd1-3f6c-40a9-99fe-fef9186de50a",
]
const repararArchivos = (body) => fetch("/api/admin/inbox-recovery", {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ modo: "reparar", ...body }),
}).then(async (response) => {
  const result = await response.json()
  if (!response.ok) throw new Error(JSON.stringify(result))
  return result
})
const vistaPrevia = []
for (let i = 0; i < idsReparacion.length; i += 10) {
  vistaPrevia.push(await repararArchivos({ ids: idsReparacion.slice(i, i + 10) }))
}
vistaPrevia
```

2. Ejecutar primero una sola factura aprobada y comprobar el evento, número y ambos archivos activos. Confirmar que sus soportes y causaciones permanecen intactos.

```js
await repararArchivos({ ids: [idsReparacion[0]], dryRun: false, confirmacion: "REPARAR ARCHIVOS" })
```

3. Solo si la primera quedó `reparada`, ejecutar los diez IDs restantes aprobados y verificar cada resultado de la misma manera. Si alguna factura no fue aprobada, retirarla de la lista antes de ejecutar.

```js
await repararArchivos({ ids: idsReparacion.slice(1), dryRun: false, confirmacion: "REPARAR ARCHIVOS" })
```

Cada factura se valida nuevamente: requiere archivo compartido con CUFE diferente, un único evento de radicación coherente con el registro, un PDF y un XML activos, un ZIP inequívoco, CUFE coincidente y un número XML inequívoco. El número proviene del XML, no de una lista fija. Se crea una carpeta nueva con el número y el ID, se cargan PDF/XML mediante consulta previa y PUT, y una sola sentencia PostgreSQL vuelve a comprobar que el archivo siga compartido, cambia número, prefijo y folio, marca los archivos anteriores como `replaced_pdf`/`replaced_xml`, registra los nuevos y agrega el evento administrativo. No se eliminan objetos de SharePoint ni se cambian etapas, asignaciones o montos. Por compatibilidad se conserva `modo: "reparar_contecar"` con la confirmación anterior; tiene las mismas validaciones y no limita los IDs a CONTECAR.

SharePoint y PostgreSQL no comparten una transacción. Si aparece `interrumpida`, no reintentar ni continuar el lote: guardar la respuesta y conciliar todas las rutas indicadas y el evento/número/archivos en la base. Una carpeta de reparación ya existente bloquea la ejecución. Tras confirmar manualmente que la transacción no se aplicó, una persona autorizada puede renombrar la carpeta incompleta para conservarla y liberar el nombre antes de reintentar; no borrar archivos. Si la transacción se confirmó o existe cualquier duda, detenerse y revisar antes de actuar. Una respuesta de red incierta requiere la misma conciliación.

La consulta `scripts/consultar-facturas-numero-sospechoso.sql` es de solo lectura y lista números terminados en `-1` o repetidos por proveedor; cuando falta NIT agrupa por nombre y requiere revisión manual.

## Base de datos

### Despliegue de la protección de CUFE

Respaldar y coordinar una ventana sin usuarios ni escritores; el operador pausa los programadores externos y espera a que terminen las ejecuciones en curso. El repositorio no declara cron en `vercel.json`, pero la conciliación DIAN puede iniciar una sincronización y existe una ruta autenticada para programadores externos. No reanudar escritores hasta terminar los cuatro pasos:

1. Desplegar el código nuevo que reconoce `invoiceExclusion` y la marca anterior.
2. Revisar `docs/ajustes-dic-2026/cufe-duplicados-consulta.sql`. La persona responsable elige explícitamente cada sobrante y su conservada del buzón con XML y `source_key` igual al CUFE, sustituye los valores de `docs/ajustes-dic-2026/cufe-ocultar.sql` y ejecuta el script completo en una sesión. El lote activo aborta toda la operación. Revisar los resultados antes y después y guardar el identificador de operación. La ocultación conserva los datos y eventos de ambos expedientes, pero no los combina ni revierte pagos.
3. Ejecutar `docs/ajustes-dic-2026/cufe-verificar-activos.sql`: debe devolver cero filas, sin límite de fecha. Si hay resultados, detenerse y revisarlos.
4. Ejecutar `docs/ajustes-dic-2026/cufe-indice.sql` completo en una sesión. Bajo bloqueo vuelve a verificar duplicados y aborta sin crear el índice si encuentra alguno. Comprobar el índice y repetir la verificación antes de reanudar.

Ante un error transaccional, ejecutar `ROLLBACK` y no reanudar escritores hasta revisar. `cufe-ocultar-revertir.sql` revierte una ocultación mediante evento compensatorio, pero se detiene si existe otro registro activo con ese CUFE. `cufe-indice-revertir.sql` retira la protección única; requiere escritores pausados y una decisión explícita porque vuelve a permitir carreras. No usar estos scripts sobre CONTECAR/VALSA número `1`.

Las migraciones PostgreSQL se encuentran en `drizzle/postgres/`. Según JP, 0010 y 0011 ya se aplicaron en producción mediante SQL Editor, pero la base no tiene historial de migraciones Drizzle. **No ejecutar `pnpm db:migrate` ni `drizzle-kit push` contra producción**, ni insertar marcas de historial manualmente. En una base vacía, 0008 falla porque crea una clave foránea antes de su índice único; esta deuda requiere una solución independiente.

Para 0012, JP debe respaldar la base, pausar el aplicativo y los procesos de escritura, ejecutar y guardar `drizzle/verify/0012_multiarea_dian_before.sql`, aplicar `drizzle/postgres/0012_multiarea_dian.sql` completo en Neon SQL Editor y ejecutar `drizzle/verify/0012_multiarea_dian_after.sql`. Comparar listas y conteos con los resultados previos. Tras la verificación, publicar el código nuevo y probar antes de reanudar. `app_users.area` permanece para el código anterior, pero está obsoleta: el código nuevo no la sincroniza y el anterior no verá las áreas nuevas. El código anterior tampoco mantiene las confirmaciones DIAN; coordinar y pausar escrituras al cambiar de versión. No ejecutar el SQL en producción desde el build.

La reversión está en `drizzle/rollback/0012_multiarea_dian.sql` y debe coordinarse con el código anterior durante una pausa. Se detiene ante valores nulos, áreas múltiples o diferencias entre la relación y la columna heredada; respaldar y conciliar esas asignaciones antes de volver a intentarla. La reversión no elimina eventos. Consulta los detalles en `docs/ajustes-dic-2026/AVANCE.md`.

Para revertirla, pausa la aplicación y ejecuta completo `drizzle/rollback/0010_rename_return_category.sql` como una sola sesión. La reversión conserva otros cambios y eventos añadidos, pero se detiene si alguno de los eventos o categorías migrados fue modificado o desplazado; en ese caso, revisa el conflicto y el respaldo antes de proceder. Si la migración se aplicó mediante Drizzle, también debe ajustarse el registro de migraciones de Drizzle de forma controlada antes de volver a aplicarla; el SQL de reversión no lo modifica.

La reversión de `0011` está en `drizzle/rollback/0011_factura_eventos.sql`; elimina la bitácora y sus eventos, por lo que requiere respaldo, pausa de la aplicación y autorización. Si las migraciones se aplicaron mediante Drizzle, la reversión del SQL no actualiza el registro de Drizzle y este debe reconciliarse de forma controlada antes de volver a aplicar.

El trigger bloquea `UPDATE` y `DELETE` sobre los eventos salvo que la sesión de mantenimiento ejecute `SET LOCAL app.mantenimiento_eventos = 'on'` dentro de una transacción. La aplicación no activa esa variable. Toda operación de mantenimiento debe estar autorizada y ser explícita.

Las pruebas de eventos con PostgreSQL requieren una base local **vacía y desechable** llamada `invoice_events_test` (opcionalmente con sufijo numérico). Crean tablas y datos de prueba; nunca deben apuntar a producción. Con `EVENTS_TEST_DATABASE_URL` configurada para esa base, se ejecutan con:

```sh
pnpm exec tsx --test --experimental-test-module-mocks tests/invoice-events-postgres.test.mjs
```

La prueba omite 0008 porque su orden de creación falla en PostgreSQL y 0009 elimina los dos objetos afectados; no valida el proceso completo de migración.

Después de terminar la limpieza y aplicar 0010 y 0011, revisa el backfill de arranque. El comando usa `--dry-run` por defecto y no escribe; para ejecutarlo explícitamente:

```sh
pnpm events:backfill
pnpm events:backfill -- --apply
```

El backfill es idempotente: no vuelve a insertar el evento `radicacion` con origen `backfill` si ya existe para esa factura. La columna `created_at` de `invoice_records` es actualmente `text`; el script comprueba los tipos y trata los valores con zona como instantes y los timestamps sin zona como hora local de `America/Bogota`. Guarda los valores originales `created_at` y `received_at` en `metadata`; `fecha_hora` usa la fecha de creación del registro, no `received_at`.

Ejemplos de interpretación del backfill:

| `created_at` almacenado | `fecha_hora` guardado (UTC) | Hora mostrada en Bogotá |
|---|---|---|
| `2026-12-11T12:00:00.000Z` | `2026-12-11T12:00:00Z` | `2026-12-11 07:00` |
| `2026-12-11 07:00:00` (sin zona) | `2026-12-11T12:00:00Z` | `2026-12-11 07:00` |
| `2026-12-11 12:00:00+00` | `2026-12-11T12:00:00Z` | `2026-12-11 07:00` |

No ejecutes migraciones automáticamente en cada build de Vercel. El esquema actual persiste las facturas, referencias a archivos, idempotencia de ingesta e información de workflow. No hay un proceso automático de importación desde una base D1 anterior; antes del corte, valida si existen datos que deban migrarse.

## Desarrollo y despliegue

```sh
pnpm install --frozen-lockfile
pnpm dev
```

En Vercel configura Node.js 22, usa `pnpm install --frozen-lockfile` como instalación y `pnpm build` como build. Revisión de despliegue: 2026-12-01. Ejecuta antes de publicar:

```sh
pnpm exec tsc --noEmit
pnpm run lint
pnpm build
```

El proyecto no se ha publicado desde este workspace: faltan la cuenta/proyecto de Vercel, Neon, el tenant Entra, el sitio SharePoint y sus secretos. `.env.example` contiene solo nombres y valores de muestra, nunca credenciales reales.

## Límites funcionales conocidos

- La conciliación del Excel DIAN está disponible. La consulta oficial de XML por CUFE y la radicación automática DIAN permanecen deshabilitadas hasta contar con integración y autorización oficial; no se simulan en producción.
- Las trazas principales de movimiento se generan en servidor. El modelo corporativo completo descrito en `../Modelo_Datos_TI.md` todavía requiere tablas normalizadas para visitas/eventos, comentarios, pagos, causaciones y retención de auditoría.
- Configura backups de Neon y retención/versionado de SharePoint desde los servicios administrados; no se crean automáticamente con el despliegue.

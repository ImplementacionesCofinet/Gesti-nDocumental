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
- `INVOICE_MAILBOX_ADDRESS`: buzón compartido de facturas; no hay un valor por defecto.
- `INVOICE_MAILBOX_START_DATE`: fecha mínima para sincronizar correos y mostrar facturas. Valor inicial: `2026-12-01`.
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

Los roles permitidos son `Administrador`, `Radicador`, `Aprobador`, `Contabilidad`, `Consulta global`, `Aprobación de pago`, `Preparación de pago`, `Rechazos DIAN manuales`, `Tesorería` y `Legalizaciones`. El Radicador puede enviar directamente a Legalizaciones o asignar cada factura a un área y elegir opcionalmente a un Aprobador de esa área. Si no elige uno, todos los Aprobadores activos configurados para el área reciben notificación interna y correo, y comparten la tarea. La primera decisión válida mueve la factura una sola vez y la retira de la bandeja del grupo. Configura el área de cada Aprobador desde **Usuarios y roles**. Consulta global puede ver documentos en todas las bandejas y abrir sus soportes; su única acción de workflow es aprobar pagos preparados desde Aprobación de pago. Contabilidad, Aprobación de pago, Preparación de pago y Tesorería tienen acceso de solo lectura al archivo global; cada Aprobador puede consultar las facturas archivadas que aprobó y fueron pagadas, y descargar su comprobante. Después de la causación, Contabilidad envía el documento a Preparación de pago. Preparación de pago selecciona documentos, registra el lote y la fecha, y los envía a Aprobación de pago. Allí se aprueba el pago o se deja en espera; solo los pagos aprobados pasan a Tesorería, que conserva el cierre con comprobante y archivo. Para enviar una factura a rechazo manual, el Aprobador debe adjuntar la nota crédito en PDF; el rol de Rechazos DIAN manuales puede archivarla sin adjuntar un certificado. Legalizaciones puede devolver el expediente al Radicador o a Contabilidad según su origen, con categoría y motivo. Los gastos enviados a Legalizaciones siguen por fuera del circuito de pagos. Los usuarios, roles múltiples y estado activo/inactivo se guardan en PostgreSQL y se administran desde **Usuarios y roles**, opción disponible solo para la cuenta administradora fija. La migración `0003_curvy_cargill.sql` crea la tabla y deja inicializados a `automatizaciones.cofinet@cofinet.com.au` como administrador y a `juan.garcia@cofinet.com.au` con Contabilidad y Legalizaciones. Las API verifican la sesión y la asignación del rol activo.

El reporte DIAN y la carga masiva omiten `Application response`; la sincronización del buzón también omite respuestas independientes, pero conserva las facturas `AttachedDocument` que incluyan una respuesta de validación. Los PDF de faltantes pueden llamarse `CUFE.pdf`, `NIT_PREFIJO_FOLIO.pdf`, `NIT_FOLIO.pdf` o `NIT_SIN_PREFIJO_FOLIO.pdf`; las coincidencias ambiguas no se radican. Se eliminan puntos y espacios del NIT o cédula, y el dígito de verificación solo cuando está separado por guion.

## Base de datos

Las migraciones PostgreSQL se encuentran en `drizzle/postgres/`. **No ejecutes el migrador a ciegas**: en una base vacía, `0008` intenta crear una clave foránea antes de su índice único y falla; en producción se encontraron objetos de 0010 y 0011 sin historial de Drizzle. Es necesario reconciliar primero el historial y corregir el procedimiento con respaldo y autorización.

En la base de producción existente, cuyo esquema inicial se creó manualmente, no ejecutes de nuevo las migraciones `0000` a `0002`. Aplica únicamente `drizzle/postgres/0003_curvy_cargill.sql` desde Neon SQL Editor antes de desplegar esta versión; crea `app_users` e inicializa las cuentas administradoras/operativas acordadas.

Las migraciones `0006_last_vengeance.sql` a `0009_condemned_banshee.sql` crean el registro persistente de lotes y sus documentos asociados. No las ejecutes sin resolver antes el problema de orden de 0008 y verificar el estado existente.

La migración `0010_rename_return_category.sql` actualiza el motivo histórico «Mala asignación» a «Área no corresponde» y guarda los estados originales afectados en `migration_0010_return_category_backup`. La migración `0011_factura_eventos.sql` crea la bitácora. Antes de ejecutar cualquiera de ellas, reconcilia el esquema y el historial de la base de destino.

Antes de ejecutar el migrador, respalda la base, pausa las escrituras y consulta el registro de Drizzle en la base de producción:

```sql
SELECT id, created_at, hash
FROM drizzle.__drizzle_migrations
ORDER BY created_at DESC
LIMIT 5;

SELECT created_at
FROM drizzle.__drizzle_migrations
WHERE created_at IN (1796949770000, 1796953367803)
ORDER BY created_at;
```

La última marca debe ser `1796420146423` (`0009_condemned_banshee`) y la segunda consulta debe devolver cero filas. Si no existe el registro, la última marca es diferente o alguna migración objetivo ya aparece, detente y reconcilia el estado antes de continuar; no insertes marcas manualmente. En un entorno seguro, confirma que `DATABASE_URL` apunta a producción y ejecuta:

```sh
pnpm db:migrate
```

El comando aplica todas las migraciones posteriores a la última marca, no solo una seleccionada; con el estado verificado anterior ejecutará 0010 y 0011 en orden. No lo ejecutes desde builds ni despliegues automáticos. Si falla, no lo repitas sin revisar el esquema y el registro, porque Neon HTTP puede dejar cambios parciales.

Después, confirma que el registro contiene las marcas `1796949770000` y `1796953367803`, que existe `migration_0010_return_category_backup` y que 0011 creó `factura_eventos`, sus índices y el trigger `factura_eventos_append_only`. En la última revisión de producción existían los objetos de 0010 y 0011, pero no el historial; su estado completo debe reconciliarse antes de ejecutar migraciones.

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

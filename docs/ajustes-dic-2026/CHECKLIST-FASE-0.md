# Fase 0, Parte B — ejecución por JP

**No ejecutar hasta revisar el código y confirmar el respaldo.** Pausar la aplicación, la sincronización del buzón y cualquier otro proceso que escriba facturas durante todo el procedimiento. Conservar los XLSX: contienen información sensible. Los comandos se ejecutan desde la raíz del proyecto con `DATABASE_URL` de producción ya exportada; no mostrar ni pegar su valor.

1. **Backup Neon y documentos.** En Neon, crear una branch desde la branch de producción en el instante actual; comprobar que terminó de crearse y que se puede consultar, y conservar su identificador y hora. Verificar el procedimiento de recuperación y la retención del respaldo. Respaldar también la biblioteca privada de SharePoint, incluida `invoices/`, según la política de TI. Comprobar que existen `factura_eventos`, `app_user_areas`, `dian_report_confirmations` y el trigger de eventos; si falta algo, detenerse y revisar las migraciones ya aplicadas, sin ejecutar Drizzle contra producción.
2. **Guardar verificación inicial.** Ejecutar `verificaciones-fase-0.sql` en el SQL Editor de Neon y guardar sus resultados antes de cualquier cambio. Registrar también los conteos de facturas, archivos, eventos, confirmaciones y lotes. La primera consulta contiene huellas de las facturas anteriores al corte y sus dependencias; comparar las mismas huellas al final.
3. **B4, informe informativo.** Configurar el acceso de solo lectura necesario para los XML de SharePoint y ejecutar `pnpm reports:phase0`. Revisar el XLSX y detenerse si hay errores al leer archivos.
4. **B1, clasificación.** Regenerar el Excel: el dry-run anterior no sirve para las nuevas reglas.

   ```sh
   node scripts/revertir-pruebas-dry-run.mjs --dry-run
   ```

5. **Revisar B1.** En `Clasificación`, confirmar o cambiar `REVERTIR`, `REVISAR` o `SIN CAMBIOS`. Revisar `Comentarios` y los archivos propios propuestos. En `Archivos de otros usuarios`, escribir `DESVINCULAR` únicamente para los que se aprueben y marcar también `REVERTIR` en su factura. Los archivos sin autor fiable aparecen aparte y no se desvinculan automáticamente; revisar los originales antes de cualquier limpieza manual. Guardar el libro y definir su ruta:

   ```sh
   B1_REVISION='datos/REEMPLAZAR-CON-EL-XLSX-REVISADO.xlsx'
   ```

6. **B1, aplicar.** La escritura es transaccional en PostgreSQL. No mueve ni borra nada en SharePoint. El reporte fijo no se sobrescribe; si ya existe, conservarlo y renombrarlo antes de otra operación.

   ```sh
   CONFIRMAR_PRODUCCION=si node scripts/revertir-pruebas-dry-run.mjs --apply "$B1_REVISION"
   ```

   Guardar `datos/limpieza-sharepoint-2026-12-13.xlsx` y comparar sus rutas con lo aprobado. Los lotes compartidos con facturas no seleccionadas se conservan; solo se eliminan sus ítems seleccionados. Si se informa de un resultado de `COMMIT` incierto, **no repetir** sin verificar la base y el reporte.
7. **B2, clasificación del histórico.**

   ```sh
   FUENTE='datos/Reporte_Facturacion_DIAN_DICIEMBRE_2026.xlsx'
   node scripts/importar-historico-excel.mjs --dry-run "$FUENTE"
   ```

8. **Revisar B2.** Revisar `Cruzadas`, `Sin factura`, `Duplicadas`, `Conflictos` e `Incompletas`. En `Mapeo áreas`, completar el área exacta de un aprobador activo y escribir `SI` para **cada** fila; no se aplica con áreas pendientes. Las cuentas de cobro con más de una coincidencia quedan en conflicto: la fecha de emisión no está guardada de forma fiable en la base y el nombre del archivo puede usar la fecha de recepción. Resolverlas manualmente, sin asociarlas por suposición. Guardar el XLSX y definir su ruta:

   ```sh
   B2_REVISION='datos/REEMPLAZAR-CON-EL-XLSX-REVISADO.xlsx'
   ```

9. **B2, aplicar.** Si cambió una factura cruzada o el Excel fuente desde el dry-run, se detiene: generar otro reporte y revisarlo.

   ```sh
   CONFIRMAR_PRODUCCION=si node scripts/importar-historico-excel.mjs --apply "$FUENTE" --revision "$B2_REVISION"
   ```

10. **B3, backfill.** Revisar primero el XLSX y los conteos del dry-run; después aplicar.

    ```sh
    node --experimental-strip-types scripts/backfill-eventos.ts --dry-run
    CONFIRMAR_PRODUCCION=si node --experimental-strip-types scripts/backfill-eventos.ts --apply
    ```

11. **Verificaciones SQL.** Ejecutar nuevamente `verificaciones-fase-0.sql`. Las huellas de anteriores al corte deben coincidir exactamente con las iniciales; no debe haber duplicados de migración ni facturas visibles sin radicación tras B3. Comparar los conteos por bandeja con los XLSX y revisar los conflictos y archivos sin autor. Ante una diferencia, detener el arranque y conservar reportes y respaldo para investigar; no ejecutar una reversión masiva a ciegas.
12. **Pruebas de humo y arranque.** Con cada rol, comprobar acceso y bandeja: Radicador, Aprobador, Contabilidad, Legalizaciones, Preparación y Aprobación de pago, Tesorería, Rechazos DIAN y Administrador. Verificar búsqueda y apertura de documentos, observación importada y PDF de causación obligatorio. Hacer acciones de escritura solo sobre trabajo real autorizado, no sobre facturas reales como pruebas descartables. Reanudar sincronización y acceso después de aprobar las verificaciones.

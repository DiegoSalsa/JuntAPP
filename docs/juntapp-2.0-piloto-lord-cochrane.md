# Migración piloto de Lord Cochrane

La Junta de Vecinos Lord Cochrane es la organización piloto. Su nombre y sus archivos sirven para organizar la incorporación. El mismo padrón, la misma cuadrícula y los mismos permisos se configuran por junta en JuntAPP.

## Ensayo reproducible

1. Levanta un stack local nuevo con `bash juntapp-next/scripts/run-juntapp-v2-local.sh` desde la raíz del worktree. Usa un directorio privado y un puerto libre. La [guía de entorno local](juntapp-2.0-demo.md) contiene las instrucciones de Supabase y los datos de acceso.
2. Entra como Presidencia. En **Importaciones → Socios y domicilios**, carga `JuntAPP_fixture_sintetico.xlsx`, que se conserva también en `juntapp-next/scripts/fixtures/`. La selección sugerida es `Hoja1`, fila 1. Comprueba la relación entre `N° de registro`, `Nombres`, `Dirección` y `Cédula de Identidad`. El importador deja edad, estado civil, profesión y firmas fuera del padrón porque esos campos aún no se han acordado con la junta.
3. En la vista previa, conserva el aviso de fecha de incorporación vacía si la fuente carece de esa fecha. Las filas 350 y 351 comparten el número `10349`. Para probar únicamente con el fixture, corrige la fila 351 a `10350`. Con la planilla real, Secretaría debe acreditar un número correcto o decidir que la fila quede pendiente. Guarda y vuelve a revisar antes de confirmar.
4. Cambia a **Cuadrícula de cuotas** y carga el mismo archivo. La selección sugerida es `CONTROL CUOTAS`, fila 10, con una tarifa de $1.500. La planilla contiene 201 domicilios, 350 habitantes registrados, 15 meses desde octubre de 2026, 179 marcas pagadas y $268.500 simulados. Compáralos con la vista previa. Una marca pagada en un mes futuro indica cobertura anticipada según el mes que se esté consultando. La fecha del pago original sigue siendo desconocida.
5. Abre **Tesorería**. Filtra por calle y período, descarga Excel y abre un domicilio para consultar su historial. Las cuotas históricas pagadas se muestran como tales y no abren un comprobante. Una operación manual o electrónica acreditada muestra su propio comprobante imprimible. La emisión masiva del entorno local genera hasta 25 QR de prueba por lote.
6. Desde el portal público, abre **Pagar cuota**, busca la dirección y simula un pago sin iniciar sesión. La cuota del mes aparece seleccionada cuando está disponible.
7. Repite el archivo con las mismas correcciones. El lote conserva su folio y no crea socios, cuotas ni asientos adicionales. Prueba también una variación con RUT inválido, un total discordante o una afiliación ambigua y revisa el archivo descargable de diferencias.

```bash
cd juntapp-next
node scripts/test-lord-cochrane-pilot.mjs --fixture-only
```

Para ejecutar el recorrido con Auth, Storage, PostgREST y Playwright, carga las variables del stack local tal como se describe en la [guía de pruebas](juntapp-2.0-demo.md). Luego ejecuta `node scripts/test-lord-cochrane-pilot.mjs`. La prueba confirma lotes, registra pagos de ensayo y emite QR sobre datos sintéticos. Usa un stack descartable, especialmente para confirmar la importación y emitir credenciales.

## Resultado con el fixture

Se probaron el rechazo del número duplicado y de un RUT inválido, la corrección desde la vista previa, la repetición de lotes, la separación entre organizaciones y la exportación Excel. En el ensayo financiero, 178 marcas por $267.000 se registraron como históricas. La mensualidad restante de $1.500 coincidió con un pago operativo preexistente. La importación conservó el libro de caja. Se comprobó además el pago de dos períodos, la emisión de dos QR individuales y la consulta desde Chromium y WebKit móvil.

## Procedimiento con datos reales

La directiva acuerda la base de corte, la tarifa o tarifas vigentes, las reglas de identificación, el tratamiento de los registros históricos y las personas responsables de Secretaría, Tesorería y operación técnica. Los archivos con datos personales quedan en una ubicación privada autorizada.

| Paso | Ejecución y criterio de salida |
| --- | --- |
| 1. Respaldo verificable | Conserva el punto de recuperación, el volcado, el inventario de Storage, las versiones y sus sumas SHA-256. Restaura en un destino aislado. Abre una muestra de documentos y compara registros, objetos y totales. |
| 2. Inventario de producción | Usa una cuenta de lectura y la identificación autorizada de la junta. En una lectura consistente, cuenta perfiles, personas y afiliaciones, domicilios, cuotas por período y origen, lotes, recibos, asientos de caja y documentos. Separa asientos sin vínculo verificable con una cuota. Registra SHA del código, esquema y fecha del corte. |
| 3. Importación preliminar | Reproduce el entorno en una copia aislada, deshabilita integraciones de salida y abre la planilla allí. La vista previa valida, compara y produce un archivo de diferencias. Comprueba que el entorno productivo recibe cero escrituras durante este paso. |
| 4. Comparación del padrón | Cruza solo identificadores verificados y direcciones normalizadas. Secretaría revisa RUT, número de inscripción, homónimos, domicilio, unidades y campos faltantes. Conserva los registros previos y omite los conflictos sin respaldo. |
| 5. Conflictos de cuotas | Compara domicilio, período, monto y estado de cada cuota. Revisa habitantes que discrepan y pagos abiertos, devueltos o sin vínculo acreditable. No deduzcas un domicilio o pago de una coincidencia de monto. |
| 6. Conciliación financiera | Compara la planilla con las cuotas y sus vínculos verificables a lotes, comprobantes y libro de caja. Si un pago ya está acreditado en JuntAPP, el lote registra la coincidencia y conserva la operación. Si solo consta una marca en la fuente, se guarda como saldo histórico sin asiento, fecha, medio ni número de comprobante. Los asientos sueltos se revisan por referencia documental antes de afirmar que cubren una cuota. |
| 7. Visto bueno | Secretaría valida altas, omisiones y duplicados. Tesorería valida los conteos por mes, el saldo vencido, los pagos anticipados y las coincidencias de caja. Presidencia autoriza el corte, los responsables y el destino. |
| 8. Informe firmado | Archiva la suma SHA-256 del archivo, el mapeo de columnas, la tarifa aplicada, los motivos de cambio u omisión y ambos informes de diferencias. En cuotas, anota importadas, ya acreditadas, futuras y discrepantes. En padrón, anota altas, coincidencias y domicilio normalizado. |
| 9. Importación definitiva | Con la ventana autorizada, toma el respaldo de corte, actualiza el inventario y repite la vista previa. Detén la confirmación si las diferencias cambiaron desde el visto bueno. Confirma primero el padrón y después la cuadrícula. Guarda los folios de lote y la hora de corte fuera de la aplicación. |
| 10. Verificación posterior | Comprueba personas, domicilios, historial y tasas por período. Revisa que caja y recibos preexistentes cuadren con la línea base y con operaciones operativas posteriores a la ventana, sin nuevos asientos atribuibles a la importación. Revisa acceso por rol y una muestra de documentos. |
| 11. Rollback | Detén nuevas escrituras administrativas de la junta y conserva el respaldo previo, las diferencias, los folios y una copia posterior al incidente. Restaura primero en aislamiento. Si hubo pagos o webhooks después del corte, concílialos contra sus referencias externas y preserva su libro de caja. Con el propietario, decide entre recuperación al punto de corte con reaplicación de eventos verificados o una corrección por lote aprobada en staging. No reviertas otras juntas ni borres movimientos ya acreditados por una reversión general. |

### Inventario y respaldo de corte

Con las credenciales inyectadas en la sesión del operador y el UUID autorizado en `JUNTA_ID`, genera los controles antes y después de la importación. El archivo SQL abre una transacción PostgreSQL de solo lectura y exporta agregados, sin nombres, RUT ni direcciones.

```bash
umask 077
psql "$DB_ORIGEN_SOLO_LECTURA" -XqAt -v junta="$JUNTA_ID" \
  -f juntapp-next/scripts/pilot-readonly-inventory.sql > "$CARPETA_PRIVADA/inventario-antes.txt"
sha256sum "$CARPETA_PRIVADA/inventario-antes.txt" "$CARPETA_PRIVADA/respaldo.dump"
pg_restore --list "$CARPETA_PRIVADA/respaldo.dump" > "$CARPETA_PRIVADA/catalogo-respaldo.txt"
```

El inventario de Storage del script cuenta objetos bajo el prefijo de la junta. El operador debe comprobar por separado los buckets, referencias y objetos que no usan ese prefijo. Ejecuta el mismo inventario con la URL de staging o con la URL de lectura posterior a la ventana. Compara ambos archivos con los folios, los movimientos autorizados del período y el informe de diferencias.

### Controles de conciliación

- La deuda se identifica por organización, domicilio y mes. El motor de cobros existente consulta la misma cuota y mantiene su protección frente a un período ya pagado.
- Por cada celda se conserva el folio, la fila de origen, el domicilio, el período, la tarifa, la marca y si el registro fue creado, cubierto, preservado o vinculado a un pago acreditado. El lote registra la fecha real de importación por separado.
- Las mensualidades sin pago se presentan como vencidas, del mes o futuras. Las celdas vacías sin una marca reconocible se revisan y pueden omitirse. Una cuota importada histórica tiene importe y estado, pero carece de marca de caja y de comprobante acreditado.
- Durante una recuperación, los folios y las relaciones de lote permiten identificar qué crear, conservar o revisar. La recuperación se ejecuta desde una copia verificada y una ventana autorizada. Para PostgreSQL se puede verificar un volcado con `pg_restore --list` y restaurarlo en el destino aislado con `pg_restore --exit-on-error`. [Respaldo de Supabase](https://supabase.com/docs/guides/platform/backups) · [pg_restore](https://www.postgresql.org/docs/17/app-pgrestore.html)

### Criterio de paso al uso cotidiano

Secretaría y Tesorería deben validar una semana de trabajo en paralelo con su control habitual, incluyendo altas y bajas, un cambio de domicilio, registro manual de uno y varios meses y cierre de caja del período. Luego se acuerdan la publicación de documentos y actividades, las comunicaciones y el mecanismo de distribución de QR. La emisión de prueba sigue aislada hasta que exista un flujo de cobro aprobado y un entorno accesible por los vecinos.

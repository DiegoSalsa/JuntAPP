# Lord Cochrane · Lista de puesta en marcha de JuntAPP 2.0 RC1

Base aprobada `8b3caac44ccf170e14f3774bbafab2124c7b43c8`. Esta lista incorpora las correcciones de comprobantes y monitoreo. El [procedimiento de RC1](juntapp-2.0-rc1.md) conserva el detalle de restauración e integración. La [guía de migración](juntapp-2.0-piloto-lord-cochrane.md) conserva la secuencia de importación y reversión.

## Acciones ordenadas

| Orden y acción | Estado y responsable | Dependencias y procedimiento exacto | Evidencia requerida | Riesgo y criterio GO/NO-GO |
| --- | --- | --- | --- | --- |
| 1. Regularizar Actions | **Bloqueado.** Diego actualiza el método de pago. Operación relanza CI después. | En [Billing → Payment information](https://github.com/settings/billing/payment_information), corrige la transacción rechazada que aparece en Overview. Si el aviso persiste con el método actualizado, contacta al emisor o a [GitHub Support](https://github.com/contact). Luego ejecuta los comandos debajo para la candidata y el PR #5. | Aviso de facturación resuelto, pasos iniciados y resultados verdes de los tres jobs. | **NO-GO** de integración con Actions bloqueado. Las ejecuciones locales sirven de evidencia, pero el requisito de rama necesita checks remotos. |
| 2. Proteger `main` y preparar PR #5 | **Pendiente de cambio.** Administrador del repositorio. CLI confirmó que `main` está sin protección. PR #5 abierto, en borrador y mergeable. | En [Rulesets del repositorio](https://github.com/DiegoSalsa/JuntAPP/settings/rules), aplica la regla indicada debajo tras el paso 1. Revisa y habilita el PR #5 cuando tenga un responsable y ventana. Conserva el historial con merge commit, luego prepara el PR de 2.0 hacia `main`. El HEAD de #5, `d30fe14`, ya es ancestro de RC1. | Regla activa, PR revisado, diff 2.0 sin migraciones repetidas por versión, tres checks exigibles en la candidata. | **NO-GO** si falta revisión o el diff vuelve a incluir las mismas migraciones con otras fechas. Recomendación lista, cambio de regla y merge pendientes de la autorización de ventana. |
| 3. Designar staging Supabase | **Pendiente del titular.** La API productiva responde con una credencial ya configurada, pero el panel de esta cuenta devuelve «You do not have access to this project». El único proyecto de la cuenta visible está pausado y tiene otra referencia. | El titular identifica `iilheaxyeniewpuwmkrt` como origen y confirma un proyecto distinto, de acceso restringido, como destino. Puede usar capacidad existente autorizada. Deja Auth, Storage y claves separados. Mantén en un entorno de ensayo sintético el acceso de la directiva. | Referencias de origen y destino distintas, responsables, inventario de servicios salientes deshabilitados, origen validado con el control previo. | **NO-GO** si el destino coincide con producción, si su titularidad es incierta o si se requiere capacidad adicional todavía no autorizada. |
| 4. Respaldo, restauración e inventario | **Ensayo sintético aprobado.** El titular de Supabase aporta el punto de recuperación y la conexión PostgreSQL de lectura. Operación valida la copia. | Abre [Backups de JuntAPP](https://supabase.com/dashboard/project/iilheaxyeniewpuwmkrt/database/backups) con el usuario titular. Sigue los comandos de respaldo y validación de abajo. El inventario por REST revalidó 4 juntas, 32 perfiles, 24 domicilios, 30 cuotas, 20 movimientos, 17 lotes y 8 recibos. El repositorio contiene 65 migraciones. El inventario anterior registró 34 aplicadas hasta `20261014000000`. Si se conserva esa línea base, quedan 31. Confirma el catálogo real antes de decidir qué aplicar. | Punto de recuperación y fecha, SHA-256 y catálogo del dump, manifiesto de objetos Storage, inventarios antes/después y lista de migraciones aplicada y pendiente. | **NO-GO** de contención y cambio de esquema hasta restaurar y verificar la copia real. |
| 5. Aislar Vercel | **Pendiente de configuración.** Administrador de PuroCode. El proyecto real `junt-app` sirve `c6dda2b`. Se observaron 15 definiciones compartidas entre Production y Preview, incluidas las claves de Supabase y Mercado Pago. El panel del proyecto muestra Production, Preview y Development. | Prepara un proyecto separado en el equipo **PuroCode Pro** con raíz `juntapp-next` y un dominio de pruebas. Configura únicamente las credenciales del proyecto Supabase del paso 3. Verifica `node scripts/check-rc1-staging.mjs --probe` con la configuración de staging inyectada. Conserva el bloqueo Git de ambas ramas. Evita usar el Preview del proyecto productivo con los secretos compartidos. | Registro del control previo, proyecto y dominio de staging, auditoría de nombres y destinos de variables, prueba de sesión, Storage y portal sobre datos sintéticos. | **NO-GO** si hay variables productivas heredadas o un alias de producción. La configuración puede prepararse antes de abrir la ventana, con aprobación del equipo. |
| 6. Aceptación y migración de Lord Cochrane | **GO para ensayo local.** Presidencia, Secretaría y Tesorería. Datos vigentes por recibir. | Completa la sesión breve de abajo. Secretaría exporta el padrón actual, usa el comparador y firma altas, bajas y cambios. Tesorería concilia el Excel histórico con caja. Bajo autorización de corte, respalda, repite vista previa, aplica primero padrón y luego cuotas, y coteja los folios. | Acta de aceptación, archivo con fecha de corte y huella, diferencias firmadas, vista previa repetida y totales posteriores. | **NO-GO de importación** si cambian las diferencias tras la firma, hay duplicados ambiguos o aparecen nuevos movimientos sin explicación. |
| 7. Activar gestión y portal | **Preparado.** Operación, Presidencia y responsable de publicación. Puede avanzar con el paso 8 pendiente. | Con 1–6 aprobados para el tramo correspondiente, coordina esquema y frontend en la ventana. Mantén deshabilitada la apertura de cobros invitados y los marcadores sandbox ausentes del entorno real. Habilita mandatos y valida socios, domicilios, registro manual, caja, Secretaría y comunicaciones. Publica el contenido aprobado desde Gestión. | Usuarios de cada rol, operación manual con PDF y sin checkout electrónico, evidencia de publicación y estado del portal. | **GO** por módulo tras sus comprobaciones. **NO-GO** si cambia el histórico, si una cuenta cruza de junta o si aparece un botón de cobro electrónico nuevo en producción. |
| 8. Mercado Pago y frecuencia de cinco minutos | **NO-GO del cobro electrónico.** Titular del comercio, Tesorería y Operación. Se encontró la app `juntapp` en el panel, pero abrirla exige verificación de identidad. El token disponible responde en `/users/me` y pertenece a un comercio distinto del registrado. | Titular valida su identidad y el comercio. Sigue el ensayo sandbox y el cotejo histórico debajo. El cron diario actual está activo a las 12:20 UTC. El equipo Pro ya admite cada cinco minutos. Aplica el archivo alternativo solo al proyecto de staging, después de aprobar la configuración del sandbox. | Pruebas de vendedor/comprador, dos ejecuciones a cinco minutos, HTTP 503 con excepción y 200 al resolverla, conciliación de los 17 lotes y 8 recibos, revisión de `f237f0a1` y `3658083d`. | **NO-GO** si el comercio no coincide, falta la prueba externa o sigue el desacople de credenciales. El alta del comercio real y la apertura de nuevos cobros exigen una aprobación posterior. |

### CI, regla de rama e integración

Tras resolver facturación, en el checkout usa el SHA de las correcciones:

```bash
sha=$(git rev-parse HEAD)
gh run list -R DiegoSalsa/JuntAPP --branch feature/juntapp-2.0 --commit "$sha"
gh run rerun ID_DEL_WORKFLOW -R DiegoSalsa/JuntAPP
gh run watch ID_DEL_WORKFLOW --exit-status -R DiegoSalsa/JuntAPP
gh run rerun 49199111005 -R DiegoSalsa/JuntAPP
gh run rerun 49199111014 -R DiegoSalsa/JuntAPP
gh pr checks 5 -R DiegoSalsa/JuntAPP
```

Repite para los dos workflows de la rama. Si GitHub ya no permite reejecutar el intento del PR #5, conserva el mismo HEAD y solicita una nueva ejecución desde el PR tras reabrir su evaluación. Exige `validate`, `JuntAPP 2.0 with local Auth, Storage and PostgreSQL` y `Fresh PostgreSQL 17 migrations and role checks`. En la regla de `main`, exige PR, una aprobación independiente, conversaciones resueltas y rama al día. Bloquea borrado y force-push. El PR #5 debe conservar `d30fe14` en el historial. Tras integrar #5, vuelve a comprobar `git merge-base --is-ancestor d30fe14 origin/main` y revisa `git diff origin/main...HEAD -- backend/supabase/migrations` antes de abrir el PR de 2.0.

### Respaldo y validación del esquema

Guarda los artefactos en una carpeta cifrada y privada. Las conexiones se inyectan por gestor de secretos. Usa una conexión directa o un pooler en modo sesión. Confirma manualmente la referencia de cada proyecto antes de ejecutar.

```bash
umask 077
npx --yes supabase@3.6.0 --workdir backend migration list --remote="$PROD_DB_READ_URL"
pg_dump --format=custom --no-owner --file="$PRIVATE_DIR/origen.dump" "$PROD_DB_READ_URL"
sha256sum "$PRIVATE_DIR/origen.dump" > "$PRIVATE_DIR/origen.sha256"
pg_restore --list "$PRIVATE_DIR/origen.dump" > "$PRIVATE_DIR/catalogo.txt"
psql "$PROD_DB_READ_URL" -XqAt -v junta="$LORD_COCHRANE_ID" \
  -f juntapp-next/scripts/pilot-readonly-inventory.sql > "$PRIVATE_DIR/inventario-origen.txt"
```

Para la validación del dump, el titular autoriza un destino PostgreSQL **aislado**. Restaura con `pg_restore --exit-on-error --single-transaction --no-owner --dbname="$ISOLATED_RESTORE_URL" "$PRIVATE_DIR/origen.dump"` sobre un destino preparado. Para una copia Supabase administrada usa su proceso oficial de restauración, que trata por separado los roles gestionados, Auth y Storage. Verifica los objetos almacenados contra un manifiesto de contenido. Repite el inventario sobre el destino, compara los agregados por junta y aplica únicamente versiones ausentes allí, en orden. Verifica permisos de la contención con `qa-evidence/verificar-contencion-rpc-juntapp.sql` y el resultado esperado en la copia. El ensayo automatizado usa `bash scripts/test-phase0-upgrade.sh` desde `juntapp-next` con PostgreSQL aislado. Conserva el SHA anterior además del punto de recuperación. [Respaldo y restauración de Supabase](https://supabase.com/docs/guides/platform/migrating-within-supabase/backup-restore)

### Activación de gestión y portal

En la ventana autorizada, verifica los flags de la versión desde la configuración del proyecto real. Mantén `JUNTAPP_GUEST_MP_LIVE`, `JUNTAPP_GUEST_MP_SANDBOX` y `JUNTAPP_QR_DEMO` sin habilitar. Comprueba fecha y huella del punto de recuperación, aplica la secuencia de esquema y frontend ensayada y abre primero Gestión. Asigna el mandato correspondiente a cada cuenta, registra en Tesorería una operación manual acreditada prevista en el corte, y comprueba su reflejo en Cuotas y Caja. Desde Gestión, publica únicamente el contenido autorizado y repite la visita en un navegador sin sesión. El recorrido del portal y las comprobaciones de acceso finalizan el tramo administrativo. [Secuencia y reversión de RC1](juntapp-2.0-rc1.md)

### Cron y Mercado Pago

Vercel ejecuta Cron en el destino Production de cada proyecto. Usa el siguiente procedimiento solo para el **proyecto aislado**, con su ID explícito tal como aparece en Settings → General y un `CRON_SECRET` exclusivo. Mantén `juntapp-next/vercel.json` en el proyecto real. Para validar primero la administración en staging, despliega esa configuración con cobros apagados. Para probar la cola a cinco minutos, repite el despliegue manual autorizado con este archivo después de aprobar el sandbox. Desde la raíz del checkout:

```bash
test -n "${VERCEL_STAGING_PROJECT_ID:-}" &&
test -n "${VERCEL_REAL_PROJECT_ID:-}" &&
test "$VERCEL_STAGING_PROJECT_ID" != "$VERCEL_REAL_PROJECT_ID" &&
node juntapp-next/scripts/check-rc1-staging.mjs --probe &&
vercel deploy --prod --project "$VERCEL_STAGING_PROJECT_ID" --scope purocode-projects \
  --local-config juntapp-next/vercel.staging.json
```

La tarea `*/5 * * * *` invoca solo la cola invitada mediante `?scope=guest`. Comprueba en el panel los timestamps UTC de dos ejecuciones y sus códigos. El endpoint distingue **200 completed**, **409 disabled** para la cola invitada sin configuración habilitada y **503 degraded/failed** cuando hay excepciones, reintentos, atrasos, reportes fallidos o errores. Una operación normal en espera figura en su contador. [Frecuencias de Vercel Pro](https://vercel.com/docs/schedules/cron-jobs/usage-and-pricing) · [Opciones de la CLI de Vercel](https://vercel.com/docs/cli/global-options)

La documentación vigente de Checkout Pro indica que su Access Token de prueba comienza con `APP_USR`. RC1 solo acepta `TEST-` para invitados. Confirma en el panel el tipo de credencial de prueba, sin compartir su valor. Si solo entrega `APP_USR`, queda pendiente una decisión explícita sobre una compatibilidad acotada con prueba de identidad del vendedor y validación de `live_mode=false`. El flujo productivo permanece bloqueado. Cuando el titular autorice la lectura del comercio correcto, ejecuta `node scripts/reconcile-mercadopago-readonly.mjs` con `MERCADOPAGO_RECONCILIATION_TOKEN` inyectado y concilia los estados y referencias en Tesorería. [Cuentas de prueba de Checkout Pro](https://www.mercadopago.cl/developers/es/docs/checkout-pro-preferences/test-accounts)

## Aceptación breve con la directiva

Duración sugerida de 30 minutos. Usa datos y cuentas sintéticas. En el equipo del piloto, las cuentas son `presidencia@mirador.example.invalid`, `secretaria@mirador.example.invalid` y `tesoreria@mirador.example.invalid`. El operador puede consultar la clave local con `wsl.exe -d JuntAPP-RC1-Base -u juntapplab --exec cat /home/juntapplab/demo-rc1/demo-password`. Registra quién probó cada recorrido y qué resultado obtuvo. [Panel local](http://localhost:3227/login?destino=gestion)

| Responsable | Prueba de aceptación | Información que entrega |
| --- | --- | --- |
| Presidencia | Ingresar, comprobar un mandato, revisar un comunicado y aprobar una actividad en el portal. | Nómina de la directiva, titulares y suplencias, funciones, vigencia de mandatos, y quién autoriza publicación. |
| Secretaría | Buscar un socio, corregir un domicilio, revisar una posible baja en una planilla, descargar las diferencias y cargar un acta privada. | Padrón vigente con número de inscripción y estado, altas y bajas conocidas, domicilios y unidades, documentos por categoría, responsable y permiso de publicación. |
| Tesorería | Encontrar un domicilio, registrar dos meses de cuota manual, descargar el PDF y verificar caja y un borrador de rendición. | Tarifas y vigencias, cuadrícula de cuotas con fecha de corte, anticipos y comprobantes disponibles, libro de caja con saldo inicial y referencias a respaldos. |
| Directiva | Recorrer el portal con las funciones públicas aprobadas y confirmar qué debe quedar publicado. | Nombre visible, contactos institucionales, horarios, actividades y beneficios, documentos públicos, imágenes autorizadas y dominio elegido. |

Los datos reales se entregan por el canal privado que autorice la directiva. La ausencia de una persona en una planilla se trata como diferencia pendiente de revisión. La fecha de corte y los totales se toman de los archivos nuevos.

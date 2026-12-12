# JuntAPP · Cierre operativo y preparación de producción

12 de diciembre de 2026 · PR #5 · Base desplegada `c6dda2b29552598ef4166ba93e0db852076d6e91`

## Contención de emergencia

La intervención revoca `EXECUTE` sobre 22 firmas de servicio. Incluye `set_manual_household_due` y las entradas y auxiliares de cuotas, credenciales, conciliación, invitaciones y Superadmin. Compara el privilegio efectivo de `service_role` y exige que las dos funciones públicas de sitios sigan disponibles. Conserva las firmas y los cuerpos de las funciones instaladas. Sus verificaciones abortan la transacción ante una firma ausente, una pérdida de acceso de servicio o un permiso residual.

En PostgreSQL 17.2 reproduje las 34 migraciones de `c6dda2b` con los grants directos que añade Supabase. Comparé las 49 firmas antes y después. Hubo 12 revocaciones efectivas para `anon` y 13 para `authenticated`. Las 49 conservaron su permiso efectivo previo de `service_role`. La prueba de compatibilidad ejecutó pagos manuales, reversiones, checkout, confirmación y reembolso sintéticos, cifrado y lectura de la conexión, estadísticas Superadmin, rate limit y los dos endpoints de sitio en los roles correspondientes. Los datos de la prueba se descartaron en la misma transacción.

- [SQL definitivo](contencion-emergencia-rpc-juntapp.sql)
- [Consulta previa y posterior de catálogo](verificar-contencion-rpc-juntapp.sql)
- [Matriz local antes y después](contencion-roles-c6dda2b.csv)
- [Prueba aislada de compatibilidad](probar-compatibilidad-contencion-c6dda2b.sql)

### Procedimiento del operador autorizado

1. Confirmar que Vercel sirve `c6dda2b` y que el proyecto objetivo es `JuntAPP-Database`. Preparar una conexión de PostgreSQL con el propietario de las rutinas. El ejemplo usa un servicio de libpq configurado de forma segura, `juntapp-production`.
2. Confirmar un punto de recuperación usable, registrar la hora de inicio y guardar el catálogo previo. Comparar las 49 firmas con la evidencia y revisar cualquier divergencia antes de intervenir.
3. Después de recibir autorización expresa, aplicar únicamente el archivo de contención. `ON_ERROR_STOP` detiene el cliente ante un error. El SQL hace sus propias comprobaciones antes de confirmar y notifica a PostgREST para recargar su esquema.
4. Guardar el catálogo posterior y comparar los cuatro roles. Verificar que desaparezcan las 22 firmas del catálogo de RPC accesible a los roles de navegador y que sigan visibles para servicio. Consultar el sitio público y verificar en staging los flujos de servicio. Si falla una comprobación dentro de la transacción, esta revierte. Si el problema aparece tras confirmar, preparar un cambio puntual que preserve el aislamiento.

```sh
psql 'service=juntapp-production' -X --csv -v ON_ERROR_STOP=1 -f qa-evidence/verificar-contencion-rpc-juntapp.sql > contencion-previa.csv
psql 'service=juntapp-production' -X -v ON_ERROR_STOP=1 -f qa-evidence/contencion-emergencia-rpc-juntapp.sql
psql 'service=juntapp-production' -X --csv -v ON_ERROR_STOP=1 -f qa-evidence/verificar-contencion-rpc-juntapp.sql > contencion-posterior.csv
```

El SQL independiente y las migraciones posteriores se probaron en ese orden tras restaurar una copia sintética. La migración completa retira `set_manual_household_due`. La contención independiente conserva temporalmente su acceso de servicio para la versión instalada.

## Validación de la rama

Pasaron ESLint, TypeScript, build de producción con Node 24 y las suites de tesorería, contratos de cuotas, tarifas y seguridad. PostgreSQL pasó las migraciones desde cero y las pruebas de tasas históricas, pago y reversión idempotentes, aislamiento y registro del actor. El seed de desarrollo registró el pago bajo el ID explícito de Presidencia. PostgREST real aceptó una de ocho reservas OAuth concurrentes y rechazó escrituras tardías tras vencimiento, reconexión y desconexión. Las pruebas de renovación usaron credenciales y respuestas sintéticas en la base, sin llamar al proveedor.

El conciliador rechazó en vivo la identidad del token general antes de consultar transacciones. Con respuestas simuladas se comprobaron su salida de coincidencias, la búsqueda por referencia y el vencimiento de una preferencia. Esa ejecución no acredita los registros productivos.

La regresión de cuotas en Chromium terminó con un backend simulado. Gitleaks marcó dos literales `cipher-algo=aes256` de la migración de OAuth. La revisión confirmó que son parámetros del algoritmo de cifrado.

## Mercado Pago y conciliación

La lectura de la cuenta vinculada devolvió HTTP 500 con SQLSTATE `39000` y `Wrong key or corrupt data`. Ambos campos cifrados contienen cabeceras reconocidas como simétricas por `pgcrypto`. Eso confirma un fallo de descifrado con la clave local y deja abiertas dos causas, una clave distinta o datos cifrados dañados. La definición sensible de Vercel cubre Preview y producción y la API no permite comprobar su valor efectivo. El token general responde HTTP 200 en `/users/me`, pero pertenece a otro comercio. La titularidad registrada sigue pendiente de confirmación.

Supabase contiene 17 lotes, con 5 aprobados, 10 rechazados y 2 con preferencia creada, y 8 recibos `applied`. Los cruces de recibos, movimientos y juntas consultados dieron cero discrepancias internas. Los folios `f237f0a1` y `3658083d` vencieron el 11 de octubre a las 03:47 y el 29 de octubre a las 21:14, hora de Chile. Ambos conservan una preferencia y carecen de pago, recibo y movimiento vinculados. El estado en Mercado Pago de los 17 lotes y 8 recibos sigue pendiente.

El [script de conciliación de solo lectura](../juntapp-next/scripts/reconcile-mercadopago-readonly.mjs) verifica `/users/me` antes de consultar movimientos. Usa la URL y clave de servicio de Supabase y `MERCADOPAGO_RECONCILIATION_TOKEN` desde el gestor de secretos de la sesión. Consulta pagos por ID y por referencia externa, y lee las preferencias pendientes. Informa montos, moneda, comercio y coincidencias de estado sin imprimir credenciales ni datos del pagador. La credencial general disponible quedó detenida en el control de titularidad. [Operaciones de lectura de Mercado Pago](https://www.mercadopago.cl/developers/es/reference/online-payments/checkout-pro-orders/overview)

La renovación OAuth usa una reserva de 45 segundos por junta. La solicitud al proveedor tiene un límite de 10 segundos. Solo la reserva vigente y del mismo comercio puede escribir el resultado. Una reconexión invalida la reserva y una desconexión impide recrear la fila. Una respuesta sin refresh token ni clave pública conserva los valores previos. Una interrupción entre la rotación externa y la escritura local sigue requiriendo una validación en sandbox y un procedimiento de recuperación con el titular. [Renovación OAuth](https://www.mercadopago.cl/developers/es/docs/checkout-api-payments/additional-content/security/oauth/renewal?scope=prod)

## Preparación de infraestructura

**Vercel y Supabase.** El inventario contiene los 23 Preview históricos registrados por GitHub. Los 23 dominios conocidos respondieron HTTP 404 `DEPLOYMENT_NOT_FOUND` al consultar `/login`. Vercel mostró cero Preview y tres despliegues de producción en el proyecto visible. El riesgo de configuración persiste porque Preview y producción comparten definiciones para la URL de Supabase, la clave de servicio y la clave de cifrado de Mercado Pago. El propietario debe revisar otros equipos y aliases históricos y retirar ese acceso compartido antes de reactivar Preview. Las variables solo cambian para futuros despliegues. [Inventario](inventario-previews-juntapp-2026-12-12.csv) · [Variables de entorno de Vercel](https://vercel.com/docs/environment-variables/managing-environment-variables)

1. Crear o elegir proyectos de Supabase distintos para desarrollo, staging y producción. Usar datos sintéticos y credenciales propias en Preview. Mantener `.env.test.local` con el proyecto de pruebas. Eliminar las definiciones que combinan destinos de Vercel y reemplazarlas por definiciones específicas de cada entorno durante una ventana autorizada.
2. Separar `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`, las credenciales y la clave de cifrado de Mercado Pago, el webhook y el correo. En staging usar los servicios de sandbox y destinos de correo de prueba. Revisar en la sesión de producción qué clave de cifrado protege la fila actual antes de considerar una rotación. El titular de Mercado Pago debe aportar una credencial utilizable del comercio registrado por un canal seguro o cotejar desde su panel.
3. `CRON_SECRET`, `SUPERADMIN_CODE_SECRET` y `SUPERADMIN_SESSION_SECRET` no aparecen entre las variables del proyecto Vercel consultable. El propietario debe comprobar si llegan de otra configuración mantenida por el equipo. Configurar, cuando falten, tres secretos aleatorios distintos y de al menos 32 caracteres en el gestor de cada entorno. Marcar los valores como secretos, evitar volcados a archivos o logs y verificar en staging el envío de OTP, el inicio de sesión y los tres cron.
4. El inventario administrado de backups sigue bloqueado. La CLI carece de un token de gestión y el panel redirigió a inicio de sesión. El propietario de Supabase debe confirmar un backup y su fecha, y restaurar a un proyecto nuevo aislado con acceso restringido. Comprobar catálogo, 17 lotes, 8 recibos y relaciones contables de la copia, con pagos, webhooks, cron y correo desactivados. El ensayo de restauración y migración realizado aquí fue sintético. [Respaldos](https://supabase.com/docs/guides/platform/backups) · [Restauración a un proyecto nuevo](https://supabase.com/docs/guides/platform/clone-project)
5. El propietario de GitHub debe resolver el bloqueo de facturación que impidió iniciar los jobs, exigir revisión y checks en `main` y volver a ejecutar los workflows. El propietario de Vercel conserva la autorización para desplegar. La intervención en Supabase y cualquier cambio de credenciales de Mercado Pago requieren su autorización por separado.

## Veredictos separados

| Decisión | Veredicto |
| --- | --- |
| Contención de emergencia | **GO técnico condicionado** a autorización expresa, catálogo previo coincidente y un punto de recuperación confirmado. Los cambios de permisos y los contratos de `c6dda2b` se verificaron en aislamiento. |
| Merge del PR #5 | **NO-GO** hasta restablecer GitHub Actions, revisar los cambios y exigir los checks en `main`. |
| Despliegue | **NO-GO** hasta separar credenciales, comprobar secretos y cron, validar la restauración de producción en aislamiento y autorizar la ventana. |
| Reanudación de cobros | **NO-GO** hasta acreditar al comercio, cotejar lotes y recibos y verificar checkout, webhook, reembolso y renovación en sandbox. |

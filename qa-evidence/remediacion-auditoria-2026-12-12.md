# Remediación de la auditoría de JuntAPP

12 de diciembre de 2026 · Base `c6dda2b`

## Estado de producción

**NO-GO para nuevos cobros reales y nuevas altas.** El código público de la página de ingreso referencia el proyecto `JuntAPP-Database`. Se consultó su catálogo en modo lectura. Las 49 firmas de rutinas privilegiadas y funciones de trigger de `public` coinciden con las migraciones del commit auditado. Once de las doce funciones sensibles revisadas permiten ejecución a `anon`. `authenticated` tiene acceso a las doce, incluido el limitador. [Ingreso de producción](https://www.juntapp.cl/login)

La base contiene 17 lotes, 8 recibos de proveedor y una conexión de Mercado Pago. Los cruces entre lotes cerrados, movimientos, recibos y reembolsos consultados devolvieron cero discrepancias. La conexión registrada figura vigente según su fecha de expiración. Falta verificar su titularidad y cotejar los recibos y reembolsos con Mercado Pago.

El proyecto de Vercel no lista `CRON_SECRET`, `SUPERADMIN_CODE_SECRET` ni `SUPERADMIN_SESSION_SECRET` entre sus variables de proyecto. Falta determinar si llegan por otra vía y comprobar las tres ejecuciones programadas y el acceso de Superadmin con su configuración de producción. La rama `main` de `DiegoSalsa/JuntAPP` sigue sin protección.

## Cambios en la rama de trabajo

| Hallazgos | Cambio |
| --- | --- |
| JUN-SEC-01, 02, 03 y 16 | Permisos explícitos para las RPC de cuotas, Mercado Pago, estadísticas globales y rate limit. Se conserva el acceso a las funciones de sesión y junta necesarias para RLS y la lectura de sitios públicos. Las conexiones y desconexiones quedan registradas con junta, usuario y fecha. |
| JUN-SEC-04 | El OTP conserva sus cinco intentos en PostgreSQL. La verificación y el consumo se realizan en una única actualización condicional. El límite por cuenta se suma al límite por IP. |
| JUN-FUNC-06 y parte de 19 | El alta crea la invitación requerida por Auth y asigna al titular y su rol en una transacción. Si falla el correo después del alta, el titular puede usar recuperación de contraseña. Los errores entre Auth y la asignación dejan un caso identificable para revisión. |
| JUN-BILL-07 | La política del editor y las dos funciones públicas comprueban plan web, suscripción autorizada y vigencia de la prueba. |
| JUN-CI-09 y JUN-QA-10, 11, 20 y 22 | Workflows de PR y `main` con Node 24 y PostgreSQL 17. El runner crea una base desechable, reproduce los grants predeterminados y verifica los permisos efectivos. En CI falla si falta su URL. La protección de rama sigue pendiente. |
| JUN-FUNC-15, JUN-DATA-17 y JUN-UX-18 | El padrón corrige páginas fuera de rango. Los errores de lectura se muestran como errores recuperables. La descripción del checkout deja de transmitir la dirección del hogar. |
| JUN-OPS-21 | El README identifica `juntapp-next/` como aplicación de producción y `frontend/` como prototipo histórico. La migración histórica de rotación de credenciales demo ya figura aplicada. |

## Verificación y paso a producción

En PostgreSQL 17.2 desechable pasaron las migraciones, la matriz de roles, las pruebas de cuotas y tasas históricas, el alta con el trigger real de Auth, las transiciones de OTP, la publicación por plan y el registro de conexiones de Mercado Pago con credenciales sintéticas. Con Node 24 pasaron lint, TypeScript, build y las suites de regresión. Las pruebas de navegador cubrieron cuotas a tres tamaños, las 11 plantillas del editor y arranque móvil en Chromium y WebKit con un Supabase simulado. El workflow remoto se verificará desde el PR.

1. Usar PostgreSQL 17 aislado con `DUE_TEST_DATABASE_URL` y ejecutar `npm run test:dues:db` desde `juntapp-next/`. La base que crea este runner es desechable. Ejecutar también el build y las suites de aplicación con Node 24.
2. Validar en staging el webhook firmado con una transacción de prueba del proveedor, el reembolso, las notificaciones duplicadas, la conexión OAuth y el alta con entrega real de correo. Habilitar las variables requeridas en los entornos que las usen.
3. Antes de la intervención aprobada, comprobar el respaldo y su restauración, preservar la configuración de puerta de enlace y cotejar la cuenta de cobro y los recibos con Mercado Pago.
4. Aplicar primero las migraciones ordenadas, luego publicar la aplicación y verificar grants, webhooks, OAuth, acceso al panel y los tres cron. Si falla la aplicación, revertir a un build compatible y conservar los permisos restrictivos. Corregir cualquier permiso funcional con una migración revisada.
5. Exigir en `main` revisión por PR y los checks de aplicación y PostgreSQL antes de reanudar operaciones.

Quedan pendientes la protección contra contraseñas filtradas y la política de MFA, el procesamiento durable de conciliación por junta, la paginación y búsqueda de históricos, la revisión de índices y RLS con datos representativos, y la recuperación de fallos parciales de bajas e invitaciones ordinarias. La cobertura de navegador con servicios simulados complementa la verificación de staging con proveedores. La bitácora de conexiones queda accesible a `service_role`; la política operativa de retención sigue pendiente.

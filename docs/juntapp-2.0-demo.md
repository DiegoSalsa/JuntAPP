# JuntAPP 2.0 · Demostración local

La rama `feature/juntapp-2.0` parte de `d30fe14`, que contiene los cambios de Fase 0 del PR #5. Para integrar la versión 2.0, primero se debe aceptar ese conjunto de cambios y después revisar las cinco migraciones siguientes en su orden. El PR sigue en borrador. [PR #5](https://github.com/DiegoSalsa/JuntAPP/pull/5)

## Levantar el entorno

Usa Bash en Linux o Ubuntu en WSL, Node.js 24, npm, `psql` y un worktree limpio de la rama. Si trabajas desde Windows, puedes ejecutar los comandos dentro de WSL. El script arranca un stack nativo de Supabase 3.6.0 dedicado con PostgreSQL, Auth, PostgREST y Storage. Deja las claves y el archivo de pruebas en un directorio privado fuera del repositorio.

Desde la raíz del worktree, ejecuta lo siguiente. Ingresa una contraseña para las cuentas sintéticas cuando el script la solicite.

```bash
export JUNTAPP_DEMO_DIR="$HOME/.cache/juntapp-v2-demo"
export JUNTAPP_DEMO_PORT=3214
bash juntapp-next/scripts/run-juntapp-v2-local.sh
```

Para reiniciar la misma demostración, usa el mismo directorio y contraseña. Un directorio nuevo crea otra demostración con sus propios datos. El servidor solo escucha en loopback. El campo de nombres de archivo del importador admite `.xlsx` y CSV separados por coma o punto y coma.

- [Inicio de sesión del panel](http://127.0.0.1:3214/login?destino=gestion)
- [Portal de El Mirador](http://127.0.0.1:3214/junta/mirador-demo)
- [Portal de El Estero](http://127.0.0.1:3214/junta/estero-demo)
- [Enlace histórico de El Mirador](http://127.0.0.1:3214/sitio/mirador-demo)

## Cuentas sintéticas

Usa la contraseña que ingresaste al levantar el entorno.

| Cuenta | Uso |
| --- | --- |
| `presidencia@mirador.example.invalid` | Padrón, cargos, caja manual, QR, edición y publicación |
| `secretaria@mirador.example.invalid` | Padrón, domicilios y borradores |
| `tesoreria@mirador.example.invalid` | Consulta de cuotas, caja manual y QR |
| `vocalia@mirador.example.invalid` | Directiva con permisos para preparar contenidos |
| `apoyo@mirador.example.invalid` | Cuenta de directiva sin perfil heredado ni afiliación |
| `vecino@mirador.example.invalid` | Acceso de vecino |
| `historico@mirador.example.invalid` | Cuenta conservada en el padrón histórico |
| `presidencia@estero.example.invalid` | Administración de la segunda junta |

## Recorrido de la demostración

1. En **Socios**, busca a Leonor de la Memoria con el filtro **Históricos** y abre su ficha. Prueba una inscripción sin correo ni cuenta y asóciala a un domicilio. Para importar, usa las columnas `nombre`, `rut`, `inscripcion`, `incorporacion`, `correo`, `telefono`. Incluye la columna `domicilio` con la dirección tal como aparece en el panel, incluida la unidad. La vista previa indica por fila los campos incorrectos y los duplicados. La confirmación aplica el archivo como un conjunto.
2. En **Domicilios**, abre **Pasaje Los Arrayanes 72** para ver residentes, períodos pagados y pendientes. Las unidades A y B de **Pasaje Senderito 45** son registros distintos. La unidad B se creó sin socios. Presidencia y Tesorería pueden registrar o revertir un pago manual de la caja sintética.
3. En **Cargos y permisos**, abre el historial. Puedes reasignar Secretaría y comprobar que el acceso anterior se revoca sobre la misma sesión. La cuenta de apoyo muestra un mandato sin inscripción ni perfil heredado. Para vincular una inscripción existente, el titular usa su cuenta de correo verificado y el identificador de la junta en `/gestion`.
4. En **Portal público**, utiliza **Diseño y noticias** para el editor existente. Revisa actividades, beneficios, directiva y documentos en el administrador. Un visitante ve las publicaciones y archivos expresamente autorizados. El alias `/sitio` conserva los enlaces compartidos.
5. En **Pasaje Los Arrayanes 72**, abre **Prototipo QR de cuotas**. Emite A para mostrar el mes vigente o B para ofrecer los períodos autorizados. Copia el enlace a una sesión privada del mismo equipo y simula el pago. Emite otra credencial permanente del mismo tipo para invalidar la anterior, o marca **Enlace temporal** para acceso durante una hora. Tras el canje, la sesión dura 15 minutos. Revocar la credencial también invalida las sesiones abiertas.
6. En la ficha del portal, abre **Pagar cuotas** para introducir una credencial manualmente. El QR y el enlace entregan la misma experiencia mediante un enlace con fragmento, que el navegador retira al canjearlo. El QR de esta demostración apunta a `127.0.0.1`. Puedes abrirlo en el mismo equipo o usar la emulación móvil del navegador. Para abrirlo desde otro teléfono se necesitaría habilitar un entorno piloto accesible desde ese dispositivo.

## Repetir las pruebas

Con el servidor abierto, vuelve a exportar las variables del stack a una terminal de Bash. Usa el mismo directorio, puerto y contraseña de demostración.

```bash
set -a
source "$JUNTAPP_DEMO_DIR/stack.env"
set +a
export JUNTAPP_LOCAL_ONLY=1
export NEXT_PUBLIC_APP_URL="http://127.0.0.1:$JUNTAPP_DEMO_PORT"
export JUNTAPP_DEMO_FIXTURE="$JUNTAPP_DEMO_DIR/fixture.json"
export JUNTAPP_DEMO_ARTIFACTS="$JUNTAPP_DEMO_DIR/capturas"
read -rs -p 'Contraseña demo: ' JUNTAPP_DEMO_PASSWORD
export JUNTAPP_DEMO_PASSWORD
cd juntapp-next
npx playwright-core install chromium webkit
npm run typecheck
npm run lint
node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON scripts/test-directory-v2.mjs
node scripts/test-juntapp-v2.mjs
```

El Playwright de WSL requiere las dependencias de navegador del sistema. Las pruebas de actualización y caja usan una instancia PostgreSQL descartable con `DUE_TEST_DATABASE_URL` en loopback. Ejecuta `npm run test:dues:db` y `bash scripts/test-phase0-upgrade.sh` desde `juntapp-next`. Para las pruebas de seguridad históricas contra un PostgREST propio, consulta las variables y pasos de `.github/workflows/postgres-security.yml`. El ensayo de base anterior compara cantidades, pagos y devoluciones idempotentes, recibos y montos del libro de caja, además de repetir el backfill y restaurar la copia inicial.

## Verificación local

| Verificación | Resultado |
| --- | --- |
| Lint, chequeo de tipos, compilación y pruebas unitarias | Aprobados. CSV, normalización de fechas de Excel y escape de fórmulas en el archivo exportado. |
| PostgreSQL desde cero, actualización desde 1.x y restauración | Aprobados. Se repitió el backfill. Se conservaron perfiles, domicilios, cuotas, lotes, recibos y totales de caja. |
| Supabase Auth, PostgREST, RLS y Storage | Aprobados con cuentas de dos juntas. El retiro de permisos se comprobó con la sesión anterior. Los borradores, medios y PDF solo se sirvieron a quienes correspondía. |
| Caja y regresiones financieras | Aprobadas. Registro y reversa manual por Tesorería sin perfil heredado, domicilio sin socio, atribución del asiento y regresiones históricas de recibos y conciliación sintética. |
| Playwright y vista móvil | Aprobados en Chromium y WebKit. Edición de borrador con el portal publicado, carga de `.xlsx` con duplicado señalado, importación CSV, alta y baja, QR A/B, enlace temporal y revocación después del canje. |

La integración con Mercado Pago y la entrega por WhatsApp desde otro dispositivo quedan para un piloto accesible por red y un sandbox dedicado.

## Migraciones

| Migración | Cambios |
| --- | --- |
| `20261214023227_directory_v2` | Personas, afiliaciones, residencias con vigencia, correspondencias históricas y backfill con excepciones. Reutiliza los domicilios e incorpora el aprovisionamiento independiente de cuentas mediante servicio. |
| `20261214023228_mandates_v2` | Mandatos, vigencia, capacidades, traspaso y revocación. Conserva la compatibilidad con perfiles heredados. |
| `20261214023230_directory_operations_v2` | Lecturas y escrituras por organización, importación, vínculo de una cuenta verificada y pagos manuales de domicilios sin perfiles. Los asientos preservan la identidad de la cuenta que los registró. |
| `20261214023232_portal_v2` | Publicaciones, documentos y medios protegidos hasta que el contenido se publique. |
| `20261214023233_payment_pass_v2` | Credenciales opacas por domicilio, digest, rotación y revocación, sesión breve y consulta simulada de cuotas. |

## Validación con la directiva

- Comparar QR A, QR B y enlace temporal. Confirmar quién entrega la credencial, cuándo se regenera y qué períodos y montos puede ver quien tenga el enlace.
- Acordar qué campos del padrón son obligatorios, cómo se numeran las inscripciones y qué distingue departamentos, casas y unidades.
- Confirmar el reparto de permisos, quién prepara y quién publica cada tipo de contenido y cómo se registra el traspaso.
- Definir el proceso de alta y verificación de cuentas independientes para el piloto. El aprovisionamiento inicial usa un servicio de confianza y el panel gestiona el cargo posteriormente. Acordar quién revisa las excepciones del padrón histórico y el punto de corte entre ambos paneles.
- Antes de un piloto externo, preparar un entorno accesible desde los teléfonos y probar la apertura de enlaces compartidos en WhatsApp. Validar Mercado Pago con una integración de prueba separada antes de diseñar el cobro real.

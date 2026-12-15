# JuntAPP 2.0 · Ensayo operativo con Lord Cochrane

El Mirador y El Estero son organizaciones de prueba. La planilla sintética en el repositorio reproduce los formatos y volúmenes del piloto sin usar el padrón real. El [procedimiento de migración](juntapp-2.0-piloto-lord-cochrane.md) sigue siendo la referencia para preparar un corte futuro.

## Recorridos para la directiva

| Cuenta local | Recorrido |
| --- | --- |
| `presidencia@mirador.example.invalid` | Abrir **Cargos y permisos**, asignar una capacidad y verificar la revocación. Revisar el portal, aprobar una versión documental y retirarla. |
| `secretaria@mirador.example.invalid` | Buscar una persona, revisar el número de inscripción, cambiar de domicilio, dar de baja y abrir una nueva afiliación. Revisar el conflicto de la planilla antes de confirmar. En **Secretaría**, cargar una versión privada, exportar el inventario y archivar un documento retirado. Publicar un comunicado o preparar una actividad desde el portal. |
| `tesoreria@mirador.example.invalid` | En **Tesorería**, consultar cuotas por domicilio, registrar dos meses y exportar la cuadrícula. En **Libro de caja**, abrir el comprobante de un movimiento, adjuntar un respaldo y revertir un asiento manual con motivo. Preparar una rendición con fechas, observaciones y detalle opcional. |
| Visitante | Abrir **Pagar cuota**, buscar por calle y número, elegir períodos, revisar el monto y abrir el comprobante del pago de prueba. Reabrir el portal en el mismo perfil de navegador para recuperar el último comprobante, sin una cuenta de JuntAPP. |

Un mandato administrativo sigue vigente aunque la afiliación vecinal concluya. El directorio es la fuente de afiliación, residencia, nombre y teléfono del padrón vinculado. El correo de acceso y los identificadores históricos de Auth se conservan por separado. Las cuotas y movimientos anteriores permanecen en el domicilio al que correspondían. Cuando una ficha heredada queda en la lista de excepciones de vinculación, Secretaría debe resolver su identidad antes de sincronizarla.

La entrada por defecto para cuentas con mandato es **Gestión**. Los recorridos vecinales, consultas y trámites que dependen del panel anterior conservan sus rutas. La edición del sitio público sigue usando el constructor existente. Tesorería conserva su cuadrícula y el libro de caja dentro del mismo menú.

## Reiniciar la demostración

En Linux o WSL, desde un checkout sin archivos de entorno y con Node 24.24.0 y el cliente PostgreSQL instalados:

```bash
export JUNTAPP_DEMO_DIR="$(mktemp -d -p "${TMPDIR:-/tmp}" juntapp-piloto-XXXXXX)"
export JUNTAPP_DEMO_PORT=3218
cd juntapp-next
bash scripts/run-juntapp-v2-local.sh
```

Si ese puerto está ocupado, usa otro o detén únicamente el proceso local del piloto que controla ese puerto. El script solicita la contraseña sintética y verifica que la API y PostgreSQL estén en loopback antes de aplicar migraciones. Un directorio nuevo genera una instancia independiente y deja disponibles las instancias anteriores. El archivo `fixture.json` queda fuera del repositorio.

Para cargar el volumen de Lord Cochrane, sigue las instrucciones de importación de la planilla sintética o ejecuta `scripts/test-lord-cochrane-pilot.mjs` con las variables locales que configura CI. El recorrido deja una coincidencia manual previa y confirma las marcas restantes como histórico. Los documentos y movimientos de ensayo se pueden cargar mediante `scripts/test-operational-pilot-ui.mjs`.

## Mercado Pago invitado en sandbox

La aplicación utiliza las preferencias de Checkout Pro, el motor de lotes existente y una referencia pública opaca. El retorno recupera la operación en el navegador y consulta a Mercado Pago. La confirmación verifica comerciante, moneda, monto, referencia, modo de prueba y fecha acreditada. Una notificación independiente protege el origen y consulta el mismo recurso del proveedor. Los reembolsos totales pasan por el motor contable. Los reembolsos parciales y contracargos quedan señalados para revisión. Si se pierde la respuesta al crear una preferencia, el reintento usa la misma referencia y clave de idempotencia y primero busca la preferencia existente. Una reserva vencida con un intento de proveedor se libera al confirmar el vencimiento de las preferencias y revisar los pagos. Si la consulta no acredita qué ocurrió, la reserva queda para revisión. El retorno, el botón de consulta y las notificaciones activan la conciliación. La conciliación programada de operaciones de invitados fuera de ese recorrido queda pendiente del ensayo externo. [Crear preferencia](https://www.mercadopago.cl/developers/es/reference/online-payments/checkout-pro-preferences/create-preference/post) · [Buscar preferencias](https://www.mercadopago.cl/developers/es/reference/online-payments/checkout-pro/preferences/search-preferences/get) · [Notificaciones de prueba](https://www.mercadopago.cl/developers/en/docs/checkout-pro-preferences/payment-notifications)

Para el ensayo externo, el titular de la cuenta de prueba debe habilitar un vendedor chileno, un comprador de prueba distinto y una aplicación sandbox. Registra un dominio HTTPS de staging, configura `/api/webhooks/mercadopago-invitado` para eventos de pago y define estas variables solo allí mediante el gestor de secretos.

| Variable | Valor que debe proveer el titular |
| --- | --- |
| `JUNTAPP_GUEST_MP_SANDBOX` | `1` |
| `JUNTAPP_GUEST_MP_TEST_TOKEN` | Token sandbox del vendedor con prefijo `TEST-` |
| `JUNTAPP_GUEST_MP_TEST_MERCHANT` | Identificador numérico del vendedor que emite el token |
| `JUNTAPP_GUEST_MP_WEBHOOK_SECRET` | Secreto de notificaciones de esa aplicación de prueba |
| `JUNTAPP_GUEST_MP_ORIGIN` | Origen HTTPS exacto de staging, sin barra final |
| `JUNTAPP_GUEST_MP_SLUG` | Identificador del portal sintético inscrito para el ensayo |

Con la cuenta administradora **de staging**, inscribe el identificador sintético y el vendedor en `juntapp_private.guest_mp_sandbox_merchants`. Confirma primero que el portal esté publicado con su habilitación de cuotas. En el ensayo registra preferencia, aprobación, rechazo, devolución y recuperación desde el navegador. Las operaciones realizadas con credenciales de prueba pueden requerir el envío manual de una notificación de prueba desde el panel del proveedor. La prueba local simula la acreditación y mantiene su proveedor separado. El adaptador no está habilitado para producción.

## Cierre operativo

- **CI y protección de main.** Regulariza la facturación de GitHub Actions, vuelve a ejecutar los checks de la rama y del PR #5, y configura en GitHub una regla para `main` que exija PR y los checks verificados. El estado remoto de esta revisión se entrega junto al SHA.
- **Staging, respaldo y contención.** Designa un proyecto Supabase de staging distinto de producción. Genera y cifra el respaldo autorizado, guarda su suma e inventario, y restáuralo primero en un destino aislado con integraciones externas desactivadas. Verifica en la copia las funciones públicas y las credenciales de servicio antes de una ventana de contención. [Procedimiento y consultas de inventario](juntapp-2.0-piloto-lord-cochrane.md).
- **Conciliación existente.** El titular de Mercado Pago debe autorizar una revisión de lectura de los 17 lotes y 8 recibos ya inventariados, incluidas las dos preferencias antiguas. Compara comerciante, importe, moneda y estado por referencia y registra las excepciones antes de cualquier acción contable.
- **Validación con Secretaría y Tesorería.** Prueba nombres y categorías de documentos, publicación de versiones, adjuntos privados y estructura de rendición. La rendición del panel es un borrador con totales calculados para el período seleccionado. El proceso formal de aprobación y las exigencias jurídicas quedan pendientes de definición con la directiva.

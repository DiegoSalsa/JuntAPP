# JuntAPP 2.0 · Validación del piloto aislado

La Junta de Vecinos Lord Cochrane es la organización piloto. Los recorridos de esta rama se ensayan con El Mirador, El Estero y la planilla sintética de referencia. La migración eventual requiere seguir el [procedimiento del piloto](juntapp-2.0-piloto-lord-cochrane.md).

## Acceso de la directiva

PostgreSQL resuelve los permisos de la cuenta para cada junta mediante el mandato vigente, el estado de la cuenta en Auth y la habilitación comercial. Las comprobaciones de escritura de los endpoints migrados se realizan mediante RLS o RPC. Los perfiles conservan datos de afiliación y compatibilidad. El aprovisionamiento inicial de organizaciones todavía crea el primer mandato desde el flujo heredado.

| Capacidad predeterminada | Presidencia | Secretaría | Tesorería | Directiva |
| --- | --- | --- | --- | --- |
| Administrar mandatos, configuración general, suscripción y cuenta de cobro | Sí | | | |
| Ver, editar y exportar padrón, resolver solicitudes | Sí | Sí | | |
| Ver domicilios | Sí | Sí | Sí | |
| Editar domicilios | Sí | Sí | | |
| Tesorería, tarifas, caja, conciliación, reversas y exportación financiera | Sí | | Sí | |
| Emitir enlaces QR opcionales | Sí | | Sí | |
| Editar borradores del portal | Sí | Sí | | Sí |
| Publicar en el portal | Sí | | | |
| Administrar documentos | Sí | Sí | | |
| Publicar comunicados y moderar consultas | Sí | Sí | Sí | Sí |

Presidencia puede sustituir la selección de permisos delegables, fijar una fecha de término y restaurar los permisos del cargo desmarcando la personalización. La reversa de cuotas sigue reservada a Presidencia y Tesorería. El sistema conserva los mandatos anteriores con fecha y cuenta responsable. Traspasar Presidencia requiere confirmar el cambio y una cuenta vinculada habilitada. La titularidad comercial se conserva como control adicional en la suscripción.

Las escrituras sujetas al plan se suspenden cuando vence la habilitación correspondiente. Las lecturas y exportaciones autorizadas del padrón y de Tesorería continúan disponibles. Las confirmaciones y devoluciones iniciadas con anterioridad se procesan por el motor financiero. La directiva debe validar la política comercial definitiva de continuidad.

Las nuevas afiliaciones de una persona se registran junto al historial de bajas. La reincorporación al padrón no otorga un mandato ni modifica por sí sola la cuenta de Auth.

## Pago invitado

El vecino busca calle y número, selecciona períodos y revisa el monto calculado por el servidor. El mismo dominio financiero que usa Tesorería reserva las cuotas. En el laboratorio, un proveedor simulado acredita la operación y genera un comprobante de prueba. Un enlace QR puede abrir directamente la dirección, con el mismo alcance de consulta.

La búsqueda presenta hasta cinco coincidencias. Abrir una dirección devuelve la dirección y el calendario seleccionable. Una selección confirmada puede revelar indirectamente que un período o conjunto de períodos está disponible. También quedan visibles las tarifas incluidas en el monto solicitado. Los resultados de una operación concreta se limitan a la sesión que inició esa operación. El piloto debe aprobar esta exposición antes de cualquier activación pública con Mercado Pago.

La prueba electrónica comparte la caja y las reglas de idempotencia del motor financiero. El lote registra su canal, el motor aplica el recibo una vez y los importes excedentes por operaciones externas tardías se registran como excepción. El proveedor simulado está habilitado únicamente para organizaciones inscritas para pruebas en una base local. Para habilitar cobros reales por dirección se requiere integrar y validar el checkout de Mercado Pago en sandbox, incluida la verificación de comercio, moneda y entrega de eventos.

## Ejecutar y verificar

Desde un checkout aislado, sin archivos de entorno, iniciar en Linux o WSL con Node 24.24.0, el cliente PostgreSQL y Playwright con Chromium y WebKit.

```bash
cd juntapp-next
bash scripts/run-juntapp-v2-local.sh
```

El script solicita una contraseña local, prepara dos juntas ficticias y genera un archivo privado `fixture.json` con las cuentas. Presidencia de El Mirador usa `presidencia@mirador.example.invalid`. Secretaría y Tesorería usan `secretaria@mirador.example.invalid` y `tesoreria@mirador.example.invalid`. Las cuentas de otras juntas y la cuenta sin perfil se identifican en ese archivo.

Las suites que requieren un entorno son `test-juntapp-v2.mjs`, `test-consolidation-ui.mjs`, `test-public-address-pay.mjs` y `test-lord-cochrane-pilot.mjs`. Los workflows contienen las variables para ejecutarlas. La suite de PostgreSQL requiere `DUE_TEST_DATABASE_URL` apuntando a un servidor descartable. Las pruebas PostgREST se ejecutan con el binario fijado por CI.

## Límites de la validación

- Secretaría debe confirmar los campos opcionales del padrón. La edad informada, estado civil, ocupación e indicación de firma pueden conservarse expresamente como anotaciones privadas de origen. Su importación no genera una fecha de nacimiento ni una firma.
- Tesorería debe validar los criterios de conciliación, cuentas y categorías del libro de caja, reversas de movimientos de caja y formato de rendición.
- Las operaciones formales de elecciones, certificados, quórum, firmas, entrega de documentación y trámites municipales requieren definición con la junta.
- Producción requiere los controles operativos del PR #5, revisión de permisos, protección de la rama principal, un respaldo verificable con restauración y conciliación autorizada del proveedor.

## Migraciones de esta revisión

| Migración | Cambio |
| --- | --- |
| [Mandatos efectivos](../backend/supabase/migrations/20261214171358_junta_effective_authorization.sql) | Permisos delegables, transferencias, bloqueo por cuenta y controles RLS y RPC. |
| [Pago invitado](../backend/supabase/migrations/20261214173415_guest_dues_financial_flow.sql) | Sesiones por dirección, reserva sobre lotes existentes, recibo y estados de prueba. |
| [Vista previa de cuotas](../backend/supabase/migrations/20261214174025_checked_historical_dues_import.sql) | Confirmación vinculada a la planilla y al estado financiero revisado. |
| [Anotaciones de origen](../backend/supabase/migrations/20261214174736_preserve_roster_source_fields.sql) | Campos opcionales privados vinculados al lote y a la fila de origen. |
| [Historial de afiliaciones](../backend/supabase/migrations/20261214175101_directory_affiliation_continuity.sql) | Nueva inscripción vinculada a la persona y conservación de bajas y números anteriores. |

## Estado operativo

| Superficie | Estado de esta entrega |
| --- | --- |
| Gestión y directiva | Gestión de permisos activa en el panel 2.0. Permanecen rutas heredadas necesarias para residentes y funcionalidades aún en transición. |
| Socios y domicilios | Padrón independiente de Auth, búsqueda, bajas, nueva afiliación, asignación de domicilios, carga y descarga. Sigue pendiente cerrar todas las correspondencias de escritura con el panel anterior. |
| Tesorería | Cuadrícula, caja, múltiples períodos, recibos, exportaciones e importación histórica. Pendientes el flujo de rendición aprobada, adjuntos de caja y reversas de movimientos contables generales. |
| Portal vecinal | Publicación y retiro de contenido, editor existente y pago local. La operación con Mercado Pago por dirección requiere credenciales sandbox y ensayo del proveedor. |
| Secretaría y comunidad | Portal, avisos, actividades, beneficios y documentos existentes. El seguimiento de solicitudes y el archivo documental formal requieren validación con la directiva. |
| Migración real y producción | Pendientes los controles y la autorización operativa documentados en el procedimiento de migración. |

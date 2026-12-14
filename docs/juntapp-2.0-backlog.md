# Backlog de JuntAPP 2.0

## Decisiones aprobadas

Evolucionar el SaaS actual con la junta existente como piloto. Dar a dirigentes un panel autenticado y a vecinos un portal sin cuenta obligatoria. Dar identidad propia a socios y domicilios. Cobrar cuotas por domicilio sin login, con un solo motor financiero para caja, cuentas heredadas y pago invitado. Preservar cuentas, folios, movimientos e historiales durante la transición.

## Decisiones con la junta

| Decisión | Evidencia necesaria |
| --- | --- |
| Credencial de pago, reposición, revocación y delegación | Observar cómo se entrega un QR, qué sucede al cambiar de residente y cómo paga un familiar. Probar la pérdida, una copia reenviada y el regreso desde WhatsApp y Mercado Pago. |
| Datos que puede ver el pagador, comprobante y alternativa presencial | Confirmar si basta mostrar período y total, cuándo se necesita elegir meses y qué canal puede recuperar un comprobante sin divulgar deuda ni identidad. |
| Domicilio y regla de cobro | Validar unidades, mudanzas, períodos anticipados, exenciones, pagos fuera de plazo y cambios de tarifa con un extracto anonimizado. |
| Facultades, archivo, publicación y continuidad comercial | Confirmar reemplazos de Presidencia/Tesorería, quién publica cada tipo de documento, consulta formal del registro, retención y acceso de solo lectura tras vencimiento. |

## Entregables priorizados

| ID | Prioridad y estado | Entregable | Criterio de salida |
| --- | --- | --- | --- |
| S01 | P0 · Corrección obligatoria terminada localmente | Límite atómico, permisos de Tesorería, vigencia y lockfile reproducible. | Presupuesto exacto con solicitudes concurrentes y tras el vencimiento. Secretaría y dirigente genérico quedan fuera de escrituras financieras. Dos checks verdes sobre el SHA publicado cierran la validación remota. |
| S02 | P0 · Bloqueado por responsables de plataforma | Contención autorizada de 1.x, protección de `main`, CI verificable, staging independiente y restauración del respaldo. | Editor, checkout previo, funciones públicas, Auth, Storage y servicio responden tras comparar catálogo. Integraciones externas desactivadas en la copia. Sin esta salida se puede seguir en local. |
| S03 | P0 · Bloqueado por titular de Mercado Pago | Cotejo real de 17 lotes y 8 recibos, revisión de dos preferencias antiguas, titularidad de comercio y sandbox. | Coincidencia o excepción documentada para cada fila. Firma, eventos fuera de orden, reintento, OAuth y reembolso probados en sandbox. |
| P01 | P1 · Puede avanzar en aislamiento | Snapshot público y vista previa privada; migrar navegación `/sitio` a `/junta/{slug}` con alias. | Dos juntas con consultas, caché y archivos separados. Retiro de contenido comprobado. Alias y enlaces compartidos funcionan. |
| P02 | P1 · Puede avanzar en aislamiento | Mandatos de dirigente y capacidades por junta. | Pruebas de altas, revocación, roles, cambios de cargo y dos juntas desde UI, servidor y Data API. |
| P03 | P1 · Puede avanzar en aislamiento | Modelo aditivo de personas, afiliaciones y residencia, con vínculo opcional a Auth. | Un socio y un domicilio existen sin cuenta. El backfill es repetible y reporta excepciones. Conserva ID y vínculos históricos. |
| P04 | P1 · Puede avanzar en aislamiento tras P03 | Padrón e importación con vista previa, validación y bandeja de afiliaciones. | Una solicitud aprobada crea afiliación sin crear credenciales. Secretaría puede corregir su lote, exportar y preservar las fuentes. |
| C01 | P1 · Prototipo aislado, elección pendiente | Comparar QR revocable permanente y credencial temporal de respaldo. | Vecinos pagan más de un mes sin reemisión mensual. Revocación, reposición, reenvío y rotación se prueban con datos ficticios. |
| C02 | P1 · Aislado tras P03 y decisión C01 | Autorizar al pagador y al domicilio en el motor compartido. | Misma idempotencia con dos pestañas, pago manual, cuenta heredada y webhook. Domicilio sin perfiles logra comprobante aplicado. El cliente carece de acceso a identidad de socios y UUID internos. |
| C03 | P0 para piloto real · Bloqueado por S02 y S03 | Activación limitada y reversible de pago invitado en la junta piloto. | Tesorería reconcilia los primeros intentos y atiende excepciones. Deshabilitar nuevas intenciones preserva eventos y comprobantes ya emitidos. |
| D01 | P2 · Tras validar casos con la junta | Avisos, calendario, trámites, beneficios, documentos y rendiciones publicados por decisión explícita. | Los casos de mayor frecuencia se completan de inicio a fin. Archivo y proyección pública cumplen el permiso y la aprobación exigida. |
| D02 | P2 · Depende de requisitos de la junta y del municipio | Actas, asistencia, certificados y consultas consultivas. | Contratos y formatos validados. Las votaciones formales conservan su propio diseño y aprobación. |

## Sesión de pago desde QR permanente

Probar un QR por domicilio con una credencial aleatoria de alta entropía, almacenada como digest y utilizable exclusivamente para iniciar una sesión corta de pago. El QR puede usarse mes a mes hasta revocación o rotación. Un canje explícito evita que la vista previa de WhatsApp inicie la operación. Limitar aperturas e intenciones por credencial, domicilio y origen. Presentar junta, contexto enmascarado solo si es útil y períodos seleccionables con su importe. La capacidad de estado y descarga se entrega por intento y tiene vigencia propia. El QR se excluye de logs, analítica y referencias de Mercado Pago.

Una copia del QR permite intentar pagar mientras siga vigente. Para limitar el acceso a información, el prototipo debe incluir una opción que muestra solo el período actual y otra que muestra períodos elegibles, de modo que la junta pueda valorar la exposición necesaria. El reemplazo invalida la credencial anterior y sus sesiones para nuevas operaciones. Los intentos ya emitidos siguen por su identificador interno hasta su conciliación. Validar reposición por canal conocido, rotación por cambio de residencia y soporte de un enlace temporal puntual. El plazo de 48 horas queda sin aprobar.

## Secuencia de desacoplamiento

1. Añadir `personas`, `afiliaciones`, residencia con vigencias y mandatos por junta. Mantener `households.id`, `profiles.id` y los vínculos históricos como referencias de compatibilidad.
2. Hacer backfill en sombra con mapeo idempotente a `profiles`, directorio de excepciones y comparación de conteos, saldos y estados. Resolver domicilios ambiguos y conservar la relación vigente al momento de cada pago.
3. Activar un escritor por entidad y adaptadores para la versión anterior. Trasladar el padrón a la nueva identidad antes de abrir altas sin cuenta. Permitir `profile_id` histórico opcional en cuotas nuevas solo después de adaptar lectores, política y finanzas por domicilio.
4. Activar por junta y superficie. El rollback apaga el escritor o la experiencia nueva y vuelve al contrato puente. Mantener webhooks, conciliación y datos ya escritos. El retiro de perfiles o firmas antiguas requiere evidencia de uso y una decisión posterior.

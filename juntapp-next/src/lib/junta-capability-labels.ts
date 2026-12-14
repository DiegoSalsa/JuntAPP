export const capabilityGroups = [
  { label: 'Socios y domicilios', permissions: [
    ['roster.read', 'Ver padrón'], ['roster.write', 'Editar padrón'], ['roster.export', 'Exportar padrón'],
    ['membership.review', 'Resolver solicitudes'], ['homes.read', 'Ver domicilios'], ['homes.write', 'Editar domicilios'],
  ] },
  { label: 'Tesorería', permissions: [
    ['finance.read', 'Ver cuotas y caja'], ['finance.manual', 'Registrar pagos'], ['finance.settings', 'Cambiar tarifas'],
    ['finance.ledger', 'Registrar ingresos y egresos'], ['finance.reconcile', 'Conciliar pagos'], ['finance.export', 'Exportar cuotas'],
    ['qr.manage', 'Emitir enlaces QR'],
  ] },
  { label: 'Comunidad', permissions: [
    ['community.publish', 'Publicar comunicados y consultas'], ['community.moderate', 'Moderar consultas'],
    ['portal.edit', 'Editar borradores del portal'], ['portal.publish', 'Publicar en el portal'],
    ['documents.manage', 'Administrar documentos'],
  ] },
];

export const capabilityLabels = Object.fromEntries([
  ...capabilityGroups.flatMap((group) => group.permissions),
  ['mandates.manage', 'Administrar cargos y accesos'], ['finance.connect', 'Administrar cuenta de cobro'],
  ['billing.manage', 'Administrar suscripción'], ['finance.reverse', 'Revertir pagos manuales'], ['junta.settings', 'Configurar la junta'],
]);

import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import readWorkbook from 'read-excel-file/node';
import { readCsv } from '../src/lib/directory-csv.ts';
import { parseRoster, rosterHeader, rosterMapping } from '../src/lib/pilot-import.ts';
import { cleanRUT, validateRUT } from '../src/lib/utils.ts';

const tidy = value => String(value ?? '').normalize('NFKD').replace(/\p{M}/gu,'').trim().toLowerCase().replace(/\s+/g,' ');
const rut = value => value && /^[0-9.kK -]+$/.test(value) && validateRUT(value) ? cleanRUT(value) : '';
const address = value => tidy(value).replace(/[^a-z\d]+/g,' ').trim();
const identifiers = row => [rut(row.rut) && 'rut:'+rut(row.rut), tidy(row.registration_number) && 'reg:'+tidy(row.registration_number)].filter(Boolean);
function indexByIdentifier(rows) {
  const index=new Map();
  for (const row of rows) for (const key of identifiers(row)) index.set(key,[...(index.get(key)??[]),row]);
  return index;
}

function compare(baseline,incoming) {
  const live=indexByIdentifier(baseline);
  const source=indexByIdentifier(incoming);
  const seen=new Set();
  const homes=new Set(baseline.map(row=>address(row.address)).filter(Boolean));
  const missingHomes=new Set();
  const differences=[];
  for (const row of incoming) {
    const keys=identifiers(row);
    const matches=[...new Set(keys.flatMap(key=>live.get(key)??[]))];
    for (const match of matches) seen.add(match);
    const match=matches[0];
    const location=address(row.address+(row.unit?' · Unidad '+row.unit:''));
    const ambiguous=matches.length>1 || keys.some(key=>source.get(key).length>1) || (row.rut&&!rut(row.rut))
      || (match&&rut(row.rut)&&rut(match.rut)&&rut(row.rut)!==rut(match.rut))
      || (match&&!rut(row.rut)&&tidy(row.name)!==tidy(match.name));
    if (!keys.length || ambiguous) differences.push({tipo:'identidad_por_revisar',filaPlanilla:row.row});
    else if (!match) differences.push({tipo:'posible_alta',filaPlanilla:row.row});
    else if (location && location!==address(match.address)) differences.push({tipo:'posible_traslado',filaPlanilla:row.row,filaPadron:match.row});
    if (!ambiguous && location && !homes.has(location)) missingHomes.add(location);
  }
  for (const row of baseline) if (!seen.has(row)) {
    differences.push({tipo:identifiers(row).length?'ausente_en_planilla':'identidad_por_revisar',filaPadron:row.row});
  }
  return {padronActivo:baseline.length,filasPlanilla:incoming.length,
    domiciliosSinCoincidenciaEnPadron:missingHomes.size,resumen:differences.reduce((counts,{tipo})=>{
      counts[tipo]=(counts[tipo]??0)+1;
      return counts;
    },{}),diferencias:differences};
}

async function workbookRoster(path,name) {
  const sheets=await readWorkbook(path);
  const selected=name?sheets.find(sheet=>sheet.sheet===name)
    : [...sheets].sort((a,b)=>rosterHeader(b.data).score-rosterHeader(a.data).score)[0];
  if (!selected) throw new Error('Selecciona una hoja del padrón.');
  const {index}=rosterHeader(selected.data);
  const mapping=rosterMapping(selected.data[index]);
  if (mapping.name<0 || (mapping.rut<0&&mapping.registration_number<0)) {
    throw new Error('La hoja debe tener nombre y RUT o número de inscripción reconocibles. Usa la correspondencia del importador para preparar una copia.');
  }
  const rows=parseRoster(selected.data,index,mapping);
  if(!rows.length||rows.length>1000) throw new Error('La hoja debe tener entre 1 y 1.000 filas.');
  return rows;
}

const [csv,book,tab]=process.argv.slice(2);
if (csv==='--fixture-only') {
  const fixture=fileURLToPath(new URL('./fixtures/JuntAPP_fixture_sintetico.xlsx',import.meta.url));
  const source=await workbookRoster(fixture,'Hoja1');
  const [resident,absent,added]=source;
  const baseline=[resident,absent];
  const changed=[{...resident,address:'Calle Traslado 34'},added,
    ...source.filter(row=>row.registration_number==='10349')];
  const result=compare(baseline,changed);
  assert.equal(source.length,350);
  assert.equal(result.resumen.posible_alta,1);
  assert.equal(result.resumen.posible_traslado,1);
  assert.equal(result.resumen.ausente_en_planilla,1);
  assert.equal(result.resumen.identidad_por_revisar,2);
  console.log('PILOT_CUT_COMPARISON=PASSED altas, domicilio, ausencias y número de inscripción duplicado');
} else {
  if (!csv || !book) throw new Error('Uso: node scripts/compare-pilot-roster.mjs socios-juntapp.csv planilla.xlsx [hoja]');
  const rows=readCsv(await readFile(csv,'utf8'),10_000);
  const [header,...body]=rows;
  const mapping=rosterMapping(header);
  const state=header?.findIndex(cell=>tidy(cell)==='estado')??-1;
  if(state<0||mapping.name<0) throw new Error('Usa un padrón exportado desde Gestión con la columna Estado.');
  const baseline=parseRoster(rows,0,mapping).filter(row=>tidy(body[row.row-2]?.[state])==='activo');
  console.log(JSON.stringify(compare(baseline,await workbookRoster(book,tab)),null,2));
}

import assert from 'node:assert/strict';
import { csvCell, readCsv, rowsForImport } from '../src/lib/directory-csv.ts';

assert.deepEqual(readCsv('\uFEFFNombre;Domicilio\r\n"Ana; Demo";"Calle ""Norte"" 20"\r\n'),[
  ['Nombre','Domicilio'],['Ana; Demo','Calle "Norte" 20'],
]);
assert.deepEqual(readCsv('Nombre,Correo\n"Una, Vecina",\n'),[['Nombre','Correo'],['Una, Vecina','']]);
assert.throws(()=>readCsv('Nombre\n"sin cierre'),/cerrar/);
assert.deepEqual(rowsForImport([['Nombre','Teléfono','Incorporación'],['Ana',null,new Date('2026-12-13')]]),
  [{name:'Ana',phone:'',joined_on:'2026-12-13'}]);
assert.throws(()=>rowsForImport([['Correo'],['prueba@example.invalid']]),/Nombre/);
assert.throws(()=>rowsForImport([['Nombre','Nombre'],['A','B']]),/repetidos/);
assert.equal(csvCell('=1+2'),'"\'=1+2"');
assert.equal(csvCell('Casa "4"'),'"Casa ""4"""');
console.log('DIRECTORY_V2_UNIT=PASSED CSV y Excel normalizado; exportación escapa fórmulas.');

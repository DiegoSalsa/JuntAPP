export const importColumns: Record<string,string> = {
  nombre:'name',rut:'rut',correo:'email',telefono:'phone',incorporacion:'joined_on',inscripcion:'registration_number',domicilio:'address',
};

function normalize(input:string) {
  return input.normalize('NFD').replace(/[\u0300-\u036f]/g,'').trim().toLowerCase();
}

export function readCsv(text: string, maxRows = 500): string[][] {
  const firstLine=(text.split(/\r?\n/,1)[0] ?? '').replace(/"[^"]*"/g,'');
  const separator=(firstLine.match(/;/g)?.length??0)>(firstLine.match(/,/g)?.length??0) ? ';' : ',';
  const rows:string[][]=[];
  let row:string[]=[];
  let field='';
  let quoted=false;
  const source=text.replace(/^\uFEFF/,'');
  for(let i=0;i<source.length;i++){
    const character=source[i];
    if(character==='"'){
      if(quoted && source[i+1]==='"'){field+='"';i++;}
      else if(quoted || field==='') quoted=!quoted;
      else throw new Error('Revisa las comillas del archivo CSV.');
    }else if(!quoted && character===separator){row.push(field);field='';}
    else if(!quoted && (character==='\n'||character==='\r')){
      if(character==='\r'&&source[i+1]==='\n')i++;
      row.push(field);rows.push(row);row=[];field='';
      if(rows.length>maxRows+2) throw new Error('La importación admite hasta '+maxRows+' filas.');
    }else field+=character;
  }
  if(quoted) throw new Error('El archivo CSV tiene un campo sin cerrar.');
  if(row.length||field.length){row.push(field);rows.push(row);}
  return rows;
}

export function rowsForImport(sheet:unknown[][]) {
  const [heading,...body]=sheet;
  if(!heading) throw new Error('Agrega los encabezados de la plantilla.');
  const columns=heading.map(cell=>importColumns[normalize(String(cell??''))]);
  if(!columns.includes('name'))throw new Error('La primera fila debe incluir la columna Nombre.');
  const known=columns.filter(Boolean);
  if(new Set(known).size!==known.length) throw new Error('El archivo contiene encabezados repetidos.');
  const rows=body.filter(row=>row.some(cell=>String(cell??'').trim()));
  if(!rows.length||rows.length>500)throw new Error('El archivo debe contener entre 1 y 500 filas de socios.');
  return rows.map(row=>Object.fromEntries(columns.flatMap((key,index)=>{
    const value=row[index];
    if(!key)return [];
    return [[key,value instanceof Date ? value.toISOString().slice(0,10) : String(value??'').trim()]];
  })));
}

export function csvCell(value:unknown) {
  const text=String(value??'');
  return '"'+(/^\s*[=+@-]|^[\r\n\t]/.test(text) ? "'"+text : text).replaceAll('"','""')+'"';
}

import 'server-only';
import { PDFDocument, StandardFonts, rgb, type PDFFont } from 'pdf-lib';
import { z } from 'zod';

const dateFormat=new Intl.DateTimeFormat('es-CL',{dateStyle:'long',timeStyle:'short',timeZone:'America/Santiago'});
const monthFormat=new Intl.DateTimeFormat('es-CL',{month:'long',year:'numeric',timeZone:'UTC'});
const pesos=new Intl.NumberFormat('es-CL',{style:'currency',currency:'CLP'});
export const duesReceiptFields=z.object({
  junta:z.string().min(1).max(300),address:z.string().min(1).max(400),
  periods:z.array(z.iso.date()).min(1).max(12),amount:z.number().int().positive(),
  confirmedAt:z.iso.datetime({offset:true}),reference:z.string().min(1).max(150),test:z.boolean(),
});

function wrap(value:string,font:PDFFont,size:number,width:number) {
  const mapped=new Set(font.getCharacterSet());
  const text=Array.from(value.normalize('NFC').replace(/\s+/gu,' ').trim(),character=>{
    if(mapped.has(character.codePointAt(0)!)) return character;
    const fallback=character.normalize('NFKD').replace(/\p{Mark}/gu,'');
    return fallback && Array.from(fallback).every(glyph=>mapped.has(glyph.codePointAt(0)!)) ? fallback : '?';
  }).join('');
  const lines:string[]=[];
  let line='';
  for(const word of text.split(' ')) {
    if(font.widthOfTextAtSize(line?line+' '+word:word,size)<=width) {
      line=line?line+' '+word:word;
      continue;
    }
    if(line) lines.push(line);
    line='';
    for(const char of word) {
      if(font.widthOfTextAtSize(line+char,size)>width) { lines.push(line); line=''; }
      line+=char;
    }
  }
  if(line) lines.push(line);
  return lines;
}

export async function downloadDuesReceipt(data:z.infer<typeof duesReceiptFields>, fileId:string) {
  const pdf=await PDFDocument.create();
  const title=data.test?'Comprobante de prueba':'Comprobante de cuota';
  const date=new Date(data.confirmedAt);
  pdf.setTitle(title+' · JuntAPP');
  pdf.setCreator('JuntAPP');
  pdf.setCreationDate(date);
  pdf.setModificationDate(date);
  const normal=await pdf.embedFont(StandardFonts.Helvetica);
  const bold=await pdf.embedFont(StandardFonts.HelveticaBold);
  const page=pdf.addPage([595.28,841.89]);
  const navy=rgb(0.07,0.14,0.25);
  const orange=rgb(0.96,0.39,0.05);
  const muted=rgb(0.27,0.32,0.38);
  const margin=53;
  const width=page.getWidth()-margin*2;
  page.drawText('JuntAPP',{x:margin,y:767,size:16,font:bold,color:navy});
  page.drawText(title,{x:margin,y:719,size:28,font:bold,color:navy});
  page.drawLine({start:{x:margin,y:700},end:{x:margin+width,y:700},thickness:2,color:orange});
  let y=670;
  function field(label:string,value:string) {
    page.drawText(label,{x:margin,y,size:10,font:bold,color:muted});
    y-=18;
    for(const line of wrap(value,normal,13,width)) {
      page.drawText(line,{x:margin,y,size:13,font:normal,color:navy});
      y-=17;
    }
    y-=17;
  }
  field('Junta',data.junta);
  field('Domicilio',data.address);
  field('Períodos',data.periods.map(value=>monthFormat.format(new Date(value))).join(', '));
  field('Importe acreditado',pesos.format(data.amount));
  field('Fecha acreditada en Chile',dateFormat.format(date));
  field('Referencia',data.reference);
  return new Response(Buffer.from(await pdf.save()),{headers:{
    'content-type':'application/pdf','content-disposition':`attachment; filename="comprobante-juntapp-${fileId}.pdf"`,
    'cache-control':'private, no-store','referrer-policy':'no-referrer','x-content-type-options':'nosniff',
  }});
}

'use client';
export default function PrintReceipt() {
  return <button type="button" className="g-button pilot-no-print" onClick={()=>window.print()}>Imprimir o guardar PDF</button>;
}

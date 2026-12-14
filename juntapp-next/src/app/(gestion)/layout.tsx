import type { Metadata } from 'next';
import './gestion.css';
import './pilot.css';

export const metadata: Metadata = { title:'Gestión vecinal · JuntAPP', robots:{index:false,follow:false} };

export default function GestionLayout({ children }:{children:React.ReactNode}) {
  return <div className="gestion-v2">{children}</div>;
}

'use client';

import { useState } from 'react';
import ActionForm from './ActionForm';
import { capabilityGroups } from '@/lib/junta-capability-labels';

const positions = { presidente: 'Presidencia', secretario: 'Secretaría', tesorero: 'Tesorería', dirigente: 'Directiva' };

type Current = { account_id: string; position: string; expires_at: string | null; custom_capabilities: string[] | null };
type Action = React.ComponentProps<typeof ActionForm>['action'];

export default function MandateForm({ action, accounts, current }: { action: Action; accounts: [string, string][]; current: Current[] }) {
  const [account, setAccount] = useState('');
  const [position, setPosition] = useState('dirigente');
  const [expiry, setExpiry] = useState('');
  const [custom, setCustom] = useState(false);
  const [selected, setSelected] = useState<string[]>([]);

  function chooseAccount(id: string) {
    const previous = current.find((grant) => grant.account_id === id);
    setAccount(id);
    setPosition(previous?.position ?? 'dirigente');
    setExpiry(previous?.expires_at?.slice(0, 10) ?? '');
    setCustom(previous?.custom_capabilities != null);
    setSelected(previous?.custom_capabilities ?? []);
  }

  const canCustomize = Boolean(position && position !== 'presidente');
  return <ActionForm action={action} label="Guardar cargo y permisos">
    <div className="g-fields">
      <label>Cuenta<select name="account" required value={account} onChange={(event) => chooseAccount(event.target.value)}>
        <option value="">Selecciona una cuenta</option>
        {accounts.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
      </select></label>
      <label>Cargo<select name="position" value={position} onChange={(event) => setPosition(event.target.value)}>
        {Object.entries(positions).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
        <option value="">Revocar cargo</option>
      </select></label>
      {canCustomize && <label>Vigente hasta <small>Opcional</small>
        <input name="expiry" type="date" value={expiry} onChange={(event) => setExpiry(event.target.value)} />
      </label>}
      {position === 'presidente' && <label className="g-checkbox">
        <input name="confirm" type="checkbox" /> Confirmo el traspaso y la revocación del mandato anterior
      </label>}
      {!position && <label className="g-checkbox">
        <input name="confirmRevocation" type="checkbox" required /> Confirmo la revocación del acceso administrativo
      </label>}
      {canCustomize && <label className="g-checkbox">
        <input name="custom" type="checkbox" checked={custom} onChange={(event) => setCustom(event.target.checked)} />
        Personalizar permisos del cargo
      </label>}
    </div>
    {canCustomize && custom && <>
      <p>Selecciona los permisos que tendrá esta cuenta. Desmarca «Personalizar permisos» para restaurar los del cargo.</p>
      <div className="g-fields">
        {capabilityGroups.map((group) => <fieldset key={group.label}><legend>{group.label}</legend>
          {group.permissions.map(([id, label]) => <label className="g-checkbox" key={id}>
            <input name="capability" type="checkbox" value={id} checked={selected.includes(id)}
              onChange={(event) => setSelected((current) => event.target.checked ? [...current, id] : current.filter((item) => item !== id))} />
            {label}
          </label>)}
        </fieldset>)}
      </div>
    </>}
  </ActionForm>;
}

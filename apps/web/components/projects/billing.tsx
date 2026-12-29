'use client';

import { useState } from 'react';
import { api } from '../../lib/api';
import { tr } from '../../lib/i18n';
import { today } from '../../lib/ledger';
import { can } from '../../lib/nav';
import { buildsSites } from '../../lib/sector-screens';
import { useSession } from '../../lib/session';
import { Messages, useAction, useLoad } from '../sales/common';
import { ITEMS, type Item, type TaxCode, type Warehouse } from '../sales/data';
import { Loading } from '../ui';
import type { Billing, Send, Target } from './billing-data';
import { ClaimForm } from './claim-form';
import { ClaimOptions } from './claim-options';
import { ChangeOrders } from './change-orders';
import { ClaimsHistory } from './claims-history';
import { ContractEditor } from './contract-editor';
import { LineBudgets } from './line-budgets';
import { PROJECTS, type ProjectDetail } from './data';
import { MilestoneBilling } from './milestone-billing';

/** The only one of a list, for a server that does not name the company's defaults. */
const only = (rows: { id: string }[]) => (rows.length === 1 ? rows[0]!.id : '');

/** The contract and its claims; below them billing by milestones and hours. */
export function ProjectBilling({
  project,
  onChange,
  claiming = false,
}: {
  project: ProjectDetail;
  onChange: () => void;
  /** Came to make a claim: bring its form into view. */
  claiming?: boolean;
}) {
  const { access } = useSession();
  const base = `${PROJECTS}/${project.id}`;
  const data = useLoad(() => api<Billing>(`${base}/billing`), project.id);
  const [setUp, setSetUp] = useState(0);
  const lists = useLoad(
    () =>
      Promise.all([
        api<Warehouse[]>('/v1/inventory/warehouses'),
        api<TaxCode[]>('/v1/sales/tax-codes'),
        api<Item[]>(ITEMS),
        api<{ userId: string; email: string }[]>(`${PROJECTS}/people`),
      ]),
    `${project.id}|${setUp}`,
  );
  const { busy, error, notice, run } = useAction();
  const [picked, setPicked] = useState<Partial<Target>>({});

  // Someone without the accountant's lists still bills with the company's defaults.
  if (!data.data || (!lists.data && !lists.error)) {
    return data.error ? <Messages error={data.error} /> : <Loading />;
  }
  const b = data.data;
  const [warehouses = [], taxes = [], items = [], members = []] = lists.data ?? [];
  const services = items.filter((i) => i.isStocked === false && i.isActive);
  const manage = can(access, 'projects.projects.manage');
  const invoicing = manage && can(access, 'sales.invoices.create');
  const vatRegistered = b.vatRegistered !== false;
  const d = b.defaults;
  const zeroRates = taxes.filter((t) => Number(t.rate) === 0);
  const zeroTaxId = d?.zeroTaxCodeId ?? (d ? '' : only(zeroRates));
  const target: Target = {
    date: picked.date ?? today(),
    warehouseId: picked.warehouseId ?? (d ? (d.warehouseId ?? '') : only(warehouses)),
    itemId: picked.itemId ?? (d ? (d.itemId ?? '') : only(services)),
    taxCodeId:
      picked.taxCodeId ?? (!vatRegistered ? zeroTaxId : d ? (d.taxCodeId ?? '') : only(taxes)),
  };
  const taxRate =
    taxes.find((t) => t.id === target.taxCodeId)?.rate ??
    (target.taxCodeId === d?.taxCodeId ? (d?.taxRate ?? '0') : '0');
  const ready = Boolean(target.warehouseId && target.itemId && target.taxCodeId);

  const reload = () => {
    data.reload();
    onChange();
  };
  const send: Send = async (path, method, body, done) => {
    const ok = await run(async () => {
      await api(`${base}/${path}`, { method, body });
      return done;
    });
    if (ok) reload();
    return ok;
  };

  const contract = (
    <ContractEditor
      contract={b.contract}
      retentionPercent={b.retentionPercent}
      manage={manage}
      busy={busy}
      locked={b.contractLocked}
      onSave={(body) => send('contract', 'PUT', body, tr('حُفظ العقد.'))}
    />
  );

  const others = (
    <MilestoneBilling
      project={project}
      billing={b}
      target={target}
      ready={ready}
      members={members}
      busy={busy}
      send={send}
    />
  );

  return (
    <>
      <Messages error={error} notice={notice} />
      {invoicing ? (
        <ClaimOptions
          target={target}
          onChange={(patch) => setPicked((p) => ({ ...p, ...patch }))}
          warehouses={warehouses}
          taxes={taxes}
          services={services}
          missing={!ready}
          bare={
            !warehouses.length || !services.length || !(vatRegistered ? taxes : zeroRates).length
          }
          vatRegistered={vatRegistered}
          onSetUp={() => {
            setPicked({});
            setSetUp((n) => n + 1);
            data.reload();
          }}
        />
      ) : null}
      {b.contract.length === 0 ? contract : null}
      {invoicing && b.contract.length > 0 ? (
        <ClaimForm
          project={project}
          billing={b}
          target={target}
          taxRate={taxRate}
          ready={ready}
          focus={claiming}
          onDone={reload}
        />
      ) : null}
      {b.contract.length > 0 ? (
        <details className="t-disclosure">
          <summary>{tr('تفاصيل العقد')}</summary>
          {contract}
        </details>
      ) : null}
      {buildsSites(access.company.sector) && b.contract.length > 0 ? (
        <ChangeOrders base={base} contract={b.contract} manage={manage} onChanged={reload} />
      ) : null}
      {buildsSites(access.company.sector) && b.contract.length > 0 ? (
        <LineBudgets base={base} projectId={project.id} contract={b.contract} manage={manage} />
      ) : null}
      <ClaimsHistory
        billing={b}
        target={target}
        taxes={taxes}
        zeroTaxId={d?.zeroTaxCodeId ?? ''}
        busy={busy}
        send={send}
      />
      {b.contract.length > 0 ? (
        <details className="t-disclosure">
          <summary>{tr('فوترة بالمراحل أو الساعات')}</summary>
          {others}
        </details>
      ) : (
        others
      )}
    </>
  );
}

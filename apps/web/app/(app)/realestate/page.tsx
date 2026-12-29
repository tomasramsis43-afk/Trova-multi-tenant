'use client';

import Link from 'next/link';
import { useState } from 'react';
import { Pending, useLoad } from '../../../components/purchases/common';
import {
  RE,
  UNIT_KINDS,
  UNIT_STATUS,
  type Options,
  type Owner,
  type Property,
  type Unit,
} from '../../../components/real-estate/data';
import { PropertyDialog, UnitDialog } from '../../../components/real-estate/dialogs';
import { LeaseDialog } from '../../../components/real-estate/lease-dialog';
import { SaleDialog } from '../../../components/real-estate/sale-dialog';
import { CUSTOMERS, type Customer } from '../../../components/sales/data';
import { Empty } from '../../../components/ui';
import { api } from '../../../lib/api';
import { formatDate } from '../../../lib/format';
import { tr } from '../../../lib/i18n';
import { REAL_ESTATE_ERRORS } from '../../../lib/messages/real-estate';
import { can } from '../../../lib/nav';
import { useSession } from '../../../lib/session';

type Open =
  | { kind: 'property'; property?: Property }
  | { kind: 'unit'; property: Property; unit?: Unit }
  | { kind: 'sale'; property: Property; unit: Unit }
  | { kind: 'lease'; property: Property; unit: Unit }
  | null;

export default function RealEstatePage() {
  const { access } = useSession();
  const writable = access.subscription.writable;
  const manage = writable && can(access, 'realestate.properties.manage');
  const lease = writable && can(access, 'realestate.leases.manage');
  const sell = writable && can(access, 'realestate.sales.manage');
  const [open, setOpen] = useState<Open>(null);
  const data = useLoad(
    async () => {
      const [properties, options, owners, customers] = await Promise.all([
        api<Property[]>(`${RE}/properties`),
        api<Options>(`${RE}/options`),
        api<Owner[]>(`${RE}/owners`),
        can(access, 'sales.customers.view')
          ? api<Customer[]>(`${CUSTOMERS}?limit=200`)
          : Promise.resolve([]),
      ]);
      return { properties, options, owners, customers };
    },
    '',
    REAL_ESTATE_ERRORS,
  );
  const close = () => setOpen(null);
  const saved = () => {
    setOpen(null);
    data.reload();
  };
  const units = data.data?.properties.flatMap((p) => p.units) ?? [];

  return (
    <>
      <div className="t-ph">
        <h1>{tr('العقارات')}</h1>
        <div className="t-row t-push">
          <Link href="/realestate/due" className="t-btn t-btn-ghost">
            {tr('المستحقات')}
          </Link>
          <Link href="/realestate/leases" className="t-btn t-btn-ghost">
            {tr('العقود')}
          </Link>
          {can(access, 'realestate.sales.view') ? (
            <Link href="/realestate/sales" className="t-btn t-btn-ghost">
              {tr('بيع الوحدات')}
            </Link>
          ) : null}
          {manage ? (
            <button
              type="button"
              className="t-btn t-btn-primary"
              onClick={() => setOpen({ kind: 'property' })}
            >
              {tr('عقار جديد')}
            </button>
          ) : null}
        </div>
      </div>
      {!data.data ? (
        <Pending error={data.error} retry={data.reload} />
      ) : (
        <>
          {units.length ? (
            <p>
              {tr('{rented} مؤجرة من {all} وحدة', {
                rented: units.filter((u) => u.status === 'rented').length,
                all: units.filter((u) => u.isActive).length,
              })}
            </p>
          ) : null}
          {data.data.properties.length === 0 ? (
            <Empty title={tr('ابدأ بإضافة أول عقار ثم وحداته')} />
          ) : null}
          {data.data.properties.map((p) => (
            <section className="t-panel" key={p.id}>
              <div className="t-panel-h">
                <h2>{p.name}</h2>
                <span className="t-badge">{p.owner ?? tr('ملك الشركة')}</span>
                {manage ? (
                  <span className="t-row t-push">
                    <button
                      type="button"
                      className="t-btn t-btn-ghost t-btn-sm"
                      onClick={() => setOpen({ kind: 'property', property: p })}
                    >
                      {tr('تعديل')}
                    </button>
                    <button
                      type="button"
                      className="t-btn t-btn-secondary t-btn-sm"
                      onClick={() => setOpen({ kind: 'unit', property: p })}
                    >
                      {tr('وحدة جديدة')}
                    </button>
                  </span>
                ) : null}
              </div>
              {p.units.length ? (
                <div className="t-tablewrap">
                  <table className="t-table t-cardlist">
                    <thead>
                      <tr>
                        <th>{tr('الوحدة')}</th>
                        <th>{tr('النوع')}</th>
                        <th>{tr('الحالة')}</th>
                        <th>{tr('المستأجر')}</th>
                        <th>{tr('حتى')}</th>
                        <th />
                      </tr>
                    </thead>
                    <tbody>
                      {p.units.map((u) => (
                        <tr key={u.id}>
                          <td data-label={tr('الوحدة')} className="c-title">
                            {u.code}
                          </td>
                          <td data-label={tr('النوع')}>{tr(UNIT_KINDS[u.kind])}</td>
                          <td data-label={tr('الحالة')}>
                            <span
                              className={`t-badge ${u.status === 'vacant' ? 'is-warn' : 'is-good'}`}
                            >
                              {u.isActive ? tr(UNIT_STATUS[u.status]) : tr('موقوفة')}
                            </span>
                          </td>
                          <td data-label={tr('المستأجر')}>
                            {u.leaseId ? (
                              <Link href={`/realestate/leases/${u.leaseId}`}>{u.tenant}</Link>
                            ) : u.saleId ? (
                              <Link href={`/realestate/sales/${u.saleId}`}>{tr('عقد البيع')}</Link>
                            ) : null}
                          </td>
                          <td data-label={tr('حتى')} className="t-num">
                            {u.until ? formatDate(u.until) : ''}
                          </td>
                          <td>
                            {lease && u.isActive && u.status === 'vacant' ? (
                              <button
                                type="button"
                                className="t-btn t-btn-secondary t-btn-sm"
                                onClick={() => setOpen({ kind: 'lease', property: p, unit: u })}
                              >
                                {tr('تأجير', undefined, 'unit')}
                              </button>
                            ) : null}
                            {sell && !p.ownerId && u.isActive && u.status === 'vacant' ? (
                              <button
                                type="button"
                                className="t-btn t-btn-ghost t-btn-sm"
                                onClick={() => setOpen({ kind: 'sale', property: p, unit: u })}
                              >
                                {tr('بيع')}
                              </button>
                            ) : null}
                            {manage ? (
                              <button
                                type="button"
                                className="t-btn t-btn-ghost t-btn-sm"
                                onClick={() => setOpen({ kind: 'unit', property: p, unit: u })}
                              >
                                {tr('تعديل')}
                              </button>
                            ) : null}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : (
                <p className="t-panel-b">{tr('لا توجد وحدات بعد')}</p>
              )}
            </section>
          ))}
          {open?.kind === 'property' ? (
            <PropertyDialog
              property={open.property}
              branches={data.data.options.branches}
              owners={data.data.owners}
              onClose={close}
              onSaved={saved}
            />
          ) : null}
          {open?.kind === 'unit' ? (
            <UnitDialog
              propertyId={open.property.id}
              unit={open.unit}
              onClose={close}
              onSaved={saved}
            />
          ) : null}
          {open?.kind === 'sale' ? (
            <SaleDialog
              property={open.property}
              unit={open.unit}
              customers={data.data.customers}
              options={data.data.options}
              onClose={close}
              onSaved={saved}
            />
          ) : null}
          {open?.kind === 'lease' ? (
            <LeaseDialog
              property={open.property}
              unit={open.unit}
              customers={data.data.customers}
              options={data.data.options}
              onClose={close}
              onSaved={saved}
            />
          ) : null}
        </>
      )}
    </>
  );
}

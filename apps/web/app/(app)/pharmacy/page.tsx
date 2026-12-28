'use client';

import dynamic from 'next/dynamic';
import Link from 'next/link';
import { useState } from 'react';
import { describeDrug, PHARM, shortQty, type Drug } from '../../../components/pharmacy/data';
import { Pending, useLoad } from '../../../components/purchases/common';
import { Empty } from '../../../components/ui';
import { api } from '../../../lib/api';
import { formatAmount, formatDate } from '../../../lib/format';
import { tr } from '../../../lib/i18n';
import { PHARMACY_ERRORS } from '../../../lib/messages/pharmacy';
import { canCompany } from '../../../lib/nav';
import { useSession } from '../../../lib/session';

const DrugDialog = dynamic(
  () => import('../../../components/pharmacy/drug-dialog').then((m) => m.DrugDialog),
  { ssr: false },
);
const Alternatives = dynamic(
  () => import('../../../components/pharmacy/alternatives').then((m) => m.Alternatives),
  { ssr: false },
);

export default function DrugsPage() {
  const { access } = useSession();
  const writable = access.subscription.writable;
  const manage = canCompany(access, 'pharmacy.drugs.manage') && writable;
  const addNew = manage && canCompany(access, 'inventory.items.manage');
  const [q, setQ] = useState('');
  const [input, setInput] = useState('');
  const [missing, setMissing] = useState(false);
  const query = new URLSearchParams();
  if (q) query.set('q', q);
  if (missing) query.set('missing', 'true');
  const list = useLoad(
    () => api<Drug[]>(`${PHARM}/drugs?${query}`),
    String(query),
    PHARMACY_ERRORS,
  );
  const [open, setOpen] = useState<Drug | 'new' | null>(null);
  const [alternatives, setAlternatives] = useState<Drug | null>(null);
  const today = new Intl.DateTimeFormat('en-CA').format(new Date());

  return (
    <>
      <div className="t-ph">
        <h1>{tr('الأدوية')}</h1>
        <div className="t-row t-push">
          {canCompany(access, 'inventory.stock.view') ? (
            <Link href="/pharmacy/expiry" className="t-btn t-btn-secondary">
              {tr('الصلاحية')}
            </Link>
          ) : null}
          {addNew ? (
            <button type="button" className="t-btn t-btn-primary" onClick={() => setOpen('new')}>
              {tr('دواء جديد')}
            </button>
          ) : null}
        </div>
      </div>
      <form
        className="t-row"
        onSubmit={(e) => {
          e.preventDefault();
          setQ(input.trim());
        }}
      >
        <input
          type="search"
          className="t-input"
          aria-label={tr('ابحث بالاسم أو المادة الفعالة أو الباركود')}
          placeholder={tr('ابحث بالاسم أو المادة الفعالة أو الباركود')}
          value={input}
          onChange={(e) => setInput(e.target.value)}
        />
        <button type="submit" className="t-btn t-btn-secondary">
          {tr('بحث')}
        </button>
        <label className="t-check">
          <input type="checkbox" checked={missing} onChange={(e) => setMissing(e.target.checked)} />
          {tr('أصناف من غير بيانات دواء')}
        </label>
      </form>
      {!list.data ? (
        <Pending error={list.error} retry={list.reload} />
      ) : (
        <section className="t-panel">
          {list.data.length ? (
            <div className="t-tablewrap">
              <table className="t-table t-cardlist">
                <thead>
                  <tr>
                    <th>{tr('الدواء')}</th>
                    <th>{tr('السعر')}</th>
                    <th>{tr('المتوفر')}</th>
                    <th>{tr('أقرب صلاحية')}</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {list.data.map((d) => (
                    <tr key={d.itemId}>
                      <td data-label={tr('الدواء')} className="c-title">
                        {d.name}
                        <small className="t-muted"> {describeDrug(d)}</small>
                        {d.prescription ? (
                          <span className="t-badge is-info">{tr('بوصفة')}</span>
                        ) : null}
                      </td>
                      <td data-label={tr('السعر')} className="t-num">
                        {d.salePrice ? formatAmount(d.salePrice) : '—'}
                      </td>
                      <td data-label={tr('المتوفر')} className="t-num">
                        {shortQty(d.qty)}
                      </td>
                      <td data-label={tr('أقرب صلاحية')}>
                        {d.nextExpiry ? (
                          <span className={d.nextExpiry < today ? 't-badge is-bad' : 't-num'}>
                            {formatDate(d.nextExpiry)}
                          </span>
                        ) : (
                          '—'
                        )}
                      </td>
                      <td>
                        {manage ? (
                          <button
                            type="button"
                            className="t-btn t-btn-ghost"
                            onClick={() => setOpen(d)}
                          >
                            {missing ? tr('أضف بيانات الدواء') : tr('تعديل')}
                          </button>
                        ) : null}
                        {d.ingredient ? (
                          <button
                            type="button"
                            className="t-btn t-btn-ghost"
                            onClick={() => setAlternatives(d)}
                          >
                            {tr('البدائل')}
                          </button>
                        ) : null}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <Empty
              title={missing ? tr('كل الأصناف ليها بيانات دواء') : tr('لا توجد أدوية بعد')}
              icon="info"
            />
          )}
        </section>
      )}
      {open ? (
        <DrugDialog
          drug={open === 'new' ? undefined : open}
          onClose={() => setOpen(null)}
          onSaved={() => {
            setOpen(null);
            list.reload();
          }}
        />
      ) : null}
      {alternatives ? (
        <Alternatives drug={alternatives} onClose={() => setAlternatives(null)} />
      ) : null}
    </>
  );
}

'use client';

import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { useState } from 'react';
import type { Adjustment } from '../../../../../components/inventory/adjustment-types';
import {
  ADJ_KIND,
  ADJ_STATUS,
  Confirm,
  formatQty,
  itemLabel,
  useItems,
  useLoad,
  type Account,
  type Warehouse,
  inventoryMessage,
} from '../../../../../components/inventory/common';
import { ProjectLink } from '../../../../../components/projects/project-select';
import { Alert, Loading } from '../../../../../components/ui';
import { api } from '../../../../../lib/api';
import { formatAmount, formatDate, formatDateTime } from '../../../../../lib/format';
import { can } from '../../../../../lib/nav';
import { useSession } from '../../../../../lib/session';

export default function AdjustmentPage() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const { access } = useSession();
  const doc = useLoad<Adjustment>(`/v1/inventory/adjustments/${id}`);
  const warehouses = useLoad<Warehouse[]>('/v1/inventory/warehouses');
  const accounts = useLoad<Account[]>('/v1/accounting/accounts');
  const { byId } = useItems();
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [asking, setAsking] = useState<'post' | 'delete' | null>(null);

  async function post() {
    setBusy(true);
    setError(null);
    try {
      const r = await api<{ status: 'posted' | 'pending_approval'; number?: string }>(
        `/v1/inventory/adjustments/${id}/post`,
        { method: 'POST' },
      );
      setNotice(
        r.status === 'posted'
          ? `رُحّلت التسوية برقم ${r.number}.`
          : 'أُرسلت التسوية للموافقة. تُرحَّل بعد اعتمادها.',
      );
      await doc.reload();
    } catch (err) {
      setError(inventoryMessage(err));
    } finally {
      setBusy(false);
      setAsking(null);
    }
  }

  async function remove() {
    setBusy(true);
    setError(null);
    try {
      await api(`/v1/inventory/adjustments/${id}`, { method: 'DELETE' });
      router.replace('/inventory/adjustments');
    } catch (err) {
      setError(inventoryMessage(err));
      setBusy(false);
      setAsking(null);
    }
  }

  const d = doc.data;
  if (!d) return doc.error ? <Alert tone="bad" title={doc.error} /> : <Loading />;

  const st = ADJ_STATUS[d.status];
  const wh = warehouses.data?.find((w) => w.id === d.warehouseId);
  const account = accounts.data?.find((a) => a.id === d.offsetAccountId);
  const draft = d.status === 'draft';

  return (
    <>
      <div className="t-ph">
        <div>
          <h1>{d.number ? `${ADJ_KIND[d.kind]} ${d.number}` : `مسودة ${ADJ_KIND[d.kind]}`}</h1>
          <p className="t-muted">
            {formatDate(d.date)}
            {wh ? ` · ${wh.nameAr}` : ''}
            {account ? ` · ${account.code} ${account.nameAr}` : ''}
          </p>
        </div>
        <div className="t-row t-push">
          <span className={`t-badge ${st.tone}`}>{st.text}</span>
          {draft && can(access, 'inventory.adjustments.create') ? (
            <>
              <Link
                className="t-btn t-btn-secondary"
                href={`/inventory/adjustments/new?draft=${d.id}`}
              >
                تعديل
              </Link>
              <button
                type="button"
                className="t-btn t-btn-danger-quiet"
                disabled={busy}
                onClick={() => setAsking('delete')}
              >
                حذف
              </button>
            </>
          ) : null}
          {draft && can(access, 'inventory.adjustments.post') ? (
            <button
              type="button"
              className="t-btn t-btn-primary"
              disabled={busy}
              onClick={() => setAsking('post')}
            >
              ترحيل
            </button>
          ) : null}
        </div>
      </div>
      {error ? <Alert tone="bad" title={error} /> : null}
      {notice ? <Alert tone="info" title={notice} /> : null}
      <ProjectLink project={d.project} />
      {d.status === 'pending_approval' ? (
        <Alert tone="info" title="بانتظار الموافقة قبل الترحيل." />
      ) : null}
      <section className="t-panel">
        {d.memo ? <div className="t-panel-h">{d.memo}</div> : null}
        <div className="t-tablewrap">
          <table className="t-table">
            <thead>
              <tr>
                <th>#</th>
                <th>الصنف</th>
                <th className="n">الكمية</th>
                <th className="n">تكلفة الوحدة</th>
                <th>التشغيلة</th>
                <th>الانتهاء</th>
              </tr>
            </thead>
            <tbody>
              {d.lines.map((l) => {
                const item = byId.get(l.itemId);
                return (
                  <tr key={l.lineNo}>
                    <td className="t-num">{l.lineNo}</td>
                    <td>{item ? itemLabel(item) : l.itemId}</td>
                    <td className="n t-num" dir="ltr">
                      {formatQty(l.qty)}
                    </td>
                    <td className="n t-num">{l.unitCost ? formatAmount(l.unitCost, 4) : ''}</td>
                    <td className="t-num">{l.lotCode ?? ''}</td>
                    <td className="t-num">{formatDate(l.expiryDate)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        {d.postedAt ? (
          <div className="t-panel-f t-muted">
            <span>رُحّل في {formatDateTime(d.postedAt)}</span>
            {d.journalEntryId ? (
              <Link href={`/accounting/journal/${d.journalEntryId}`}>قيد اليومية</Link>
            ) : null}
          </div>
        ) : null}
      </section>
      {asking === 'post' ? (
        <Confirm
          title="ترحيل التسوية"
          action="تأكيد الترحيل"
          busy={busy}
          onClose={() => setAsking(null)}
          onConfirm={() => void post()}
        >
          ستتحرك الأرصدة ويُكتب قيد محاسبي. لا يمكن التراجع بعد الترحيل.
        </Confirm>
      ) : null}
      {asking === 'delete' ? (
        <Confirm
          title="حذف المسودة"
          action="حذف المسودة"
          danger
          busy={busy}
          onClose={() => setAsking(null)}
          onConfirm={() => void remove()}
        >
          ستُحذف مسودة التسوية نهائيًا.
        </Confirm>
      ) : null}
    </>
  );
}

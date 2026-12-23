'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { Board } from '../../../components/crm/board';
import {
  LEADS,
  STAGES,
  useOwners,
  type LeadList,
  type LeadRow,
  type LeadStatus,
  type Stage,
} from '../../../components/crm/data';
import { LeadDialog } from '../../../components/crm/lead-dialog';
import { Messages, Segments, useAction, useLoad, useMoney } from '../../../components/sales/common';
import { Empty, Loading } from '../../../components/ui';
import { api } from '../../../lib/api';
import { formatDate } from '../../../lib/format';
import { can } from '../../../lib/nav';
import { useSession } from '../../../lib/session';

export default function LeadsPage() {
  const { me, access } = useSession();
  const router = useRouter();
  const { money } = useMoney();
  const manage = can(access, 'crm.leads.manage');
  const { owners, ownerName } = useOwners();
  const [status, setStatus] = useState<LeadStatus>('open');
  const [ownerId, setOwnerId] = useState('');
  const [q, setQ] = useState('');
  const [search, setSearch] = useState('');
  useEffect(() => {
    const t = setTimeout(() => setSearch(q.trim()), 300);
    return () => clearTimeout(t);
  }, [q]);
  const stages = useLoad(() => api<Stage[]>(STAGES), 'stages');
  const list = useLoad(async () => {
    const p = new URLSearchParams({ status });
    if (ownerId) p.set('ownerId', ownerId);
    if (search) p.set('q', search);
    return { status, ...(await api<LeadList>(`${LEADS}?${p}`)) };
  }, `${status}|${ownerId}|${search}`);
  const [creating, setCreating] = useState(false);
  const { error, run } = useAction();

  async function move(lead: LeadRow, stageId: string) {
    await run(async () => {
      await api(`${LEADS}/${lead.id}`, { method: 'PATCH', body: { stageId } });
    });
    list.reload();
  }

  const data = list.data?.status === status ? list.data : null;
  const total = data?.totals.reduce((n, t) => n + t.count, 0) ?? 0;
  const filtered = Boolean(ownerId || search);
  const stageName = (id: string) => stages.data?.find((s) => s.id === id)?.name ?? '';

  return (
    <>
      <div className="t-ph">
        <h1>العملاء المحتملون</h1>
        <div className="t-row t-push">
          <Link href="/crm/activities" className="t-btn t-btn-secondary">
            المتابعات
          </Link>
          {manage ? (
            <button
              type="button"
              className="t-btn t-btn-primary"
              disabled={!stages.data}
              onClick={() => setCreating(true)}
            >
              فرصة جديدة
            </button>
          ) : null}
        </div>
      </div>
      <Messages error={stages.error ?? list.error ?? error} />
      <div className="t-row">
        <Segments<LeadStatus>
          label="الحالة"
          value={status}
          onChange={setStatus}
          options={[
            ['open', 'مفتوحة'],
            ['won', 'رابحة'],
            ['lost', 'خاسرة'],
          ]}
        />
        <input
          className="t-input"
          style={{ flex: '1 1 200px', width: 'auto', maxWidth: 360 }}
          type="search"
          aria-label="بحث"
          placeholder="بحث بالعنوان أو الاسم أو الجوال"
          maxLength={100}
          value={q}
          onChange={(e) => setQ(e.target.value)}
        />
        <select
          className="t-select"
          style={{ width: 'auto', maxWidth: 240 }}
          aria-label="المسؤول"
          value={ownerId}
          onChange={(e) => setOwnerId(e.target.value)}
        >
          <option value="">كل المسؤولين</option>
          <option value={me.user.id}>فرصي أنا</option>
          {owners
            .filter((o) => o.userId !== me.user.id)
            .map((o) => (
              <option key={o.userId} value={o.userId}>
                {o.email}
              </option>
            ))}
        </select>
      </div>
      {data && total > data.rows.length ? (
        <p className="t-muted">
          يظهر أحدث {data.rows.length} من {total}. ابحث أو اختر مسؤولًا لترى الباقي.
        </p>
      ) : null}
      {!data || !stages.data ? (
        list.error || stages.error ? null : (
          <Loading />
        )
      ) : data.rows.length === 0 && (filtered || status !== 'open') ? (
        <section className="t-panel">
          <Empty title="لا توجد فرص مطابقة" icon="info" />
        </section>
      ) : data.rows.length === 0 ? (
        <section className="t-panel">
          <Empty title="لا توجد فرص بعد" icon="info">
            {manage
              ? 'سجّل كل من سأل عن خدمتك كفرصة، وحدد موعد متابعته حتى البيع.'
              : 'ستظهر هنا الفرص عند تسجيلها.'}
          </Empty>
        </section>
      ) : status === 'open' ? (
        <Board
          stages={stages.data}
          list={data}
          ownerName={ownerName}
          onMove={manage ? (l, s) => void move(l, s) : undefined}
        />
      ) : (
        <section className="t-panel">
          <div className="t-tablewrap">
            <table className="t-table">
              <thead>
                <tr>
                  <th>الفرصة</th>
                  <th>الاسم</th>
                  <th className="n">القيمة</th>
                  <th>آخر مرحلة</th>
                  {status === 'lost' ? <th>السبب</th> : null}
                  <th>المسؤول</th>
                  <th>أُغلقت</th>
                </tr>
              </thead>
              <tbody>
                {data.rows.map((r) => (
                  <tr key={r.id}>
                    <td>
                      <Link href={`/crm/${r.id}`}>{r.title}</Link>
                    </td>
                    <td>{r.contactName ?? ''}</td>
                    <td className="n t-num">{r.expectedValue ? money(r.expectedValue) : '—'}</td>
                    <td>{stageName(r.stageId)}</td>
                    {status === 'lost' ? <td>{r.lostReason}</td> : null}
                    <td>{ownerName(r.ownerId)}</td>
                    <td className="t-num">{formatDate(r.closedAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}
      {creating && stages.data ? (
        <LeadDialog
          stages={stages.data}
          onClose={() => setCreating(false)}
          onSaved={(id) => router.push(`/crm/${id}`)}
        />
      ) : null}
    </>
  );
}

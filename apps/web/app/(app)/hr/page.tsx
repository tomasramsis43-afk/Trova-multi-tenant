'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { EMPLOYEES, useBranches, useMay, type EmployeeRow } from '../../../components/hr/data';
import { EmployeeDialog } from '../../../components/hr/employee-dialog';
import { Pending, useLoad } from '../../../components/purchases/common';
import { Segments } from '../../../components/sales/common';
import { Empty } from '../../../components/ui';
import { api } from '../../../lib/api';
import { formatDate } from '../../../lib/format';
import { PAYROLL_WORDING } from '../../../lib/messages/hr';

type Status = 'active' | 'ended';

export default function EmployeesPage() {
  const router = useRouter();
  const may = useMay();
  const manage = may('hr.employees.manage');
  const { branches, branchName } = useBranches();
  const [status, setStatus] = useState<Status>('active');
  const [q, setQ] = useState('');
  const [search, setSearch] = useState('');
  useEffect(() => {
    const t = setTimeout(() => setSearch(q.trim()), 300);
    return () => clearTimeout(t);
  }, [q]);
  const [adding, setAdding] = useState(false);
  const list = useLoad(
    async () => {
      const p = new URLSearchParams({ status });
      if (search) p.set('q', search);
      return {
        status,
        ...(await api<{ total: number; rows: EmployeeRow[] }>(`${EMPLOYEES}?${p}`)),
      };
    },
    `${status}|${search}`,
    PAYROLL_WORDING,
  );
  const data = list.data?.status === status ? list.data : null;
  const several = branches.length > 1;

  return (
    <>
      <div className="t-ph">
        <h1>الموظفون</h1>
        <div className="t-row t-push">
          <Link href="/hr/leaves" className="t-btn t-btn-secondary">
            الإجازات
          </Link>
          {manage ? (
            <button type="button" className="t-btn t-btn-primary" onClick={() => setAdding(true)}>
              موظف جديد
            </button>
          ) : null}
        </div>
      </div>
      <div className="t-row">
        <Segments<Status>
          label="الحالة"
          value={status}
          onChange={setStatus}
          options={[
            ['active', 'على رأس العمل'],
            ['ended', 'انتهت خدمتهم'],
          ]}
        />
        <input
          className="t-input"
          style={{ flex: '1 1 200px', width: 'auto', maxWidth: 360 }}
          type="search"
          aria-label="بحث"
          placeholder="بحث بالاسم أو الرقم أو القسم أو الجوال"
          maxLength={100}
          value={q}
          onChange={(e) => setQ(e.target.value)}
        />
      </div>
      <section className="t-panel">
        {!data ? (
          <Pending error={list.error} retry={list.reload} />
        ) : data.rows.length === 0 ? (
          search ? (
            <Empty title="لا يوجد موظف بهذا البحث" icon="info" />
          ) : status === 'ended' ? (
            <Empty title="لا يوجد موظفون انتهت خدمتهم" icon="info" />
          ) : (
            <Empty title="لم تُضف موظفين بعد" icon="info">
              {manage ? 'أضف بيانات كل موظف، ثم حدد راتبه من «الأجور والسلف».' : null}
            </Empty>
          )
        ) : (
          <div className="t-tablewrap">
            <table className="t-table">
              <thead>
                <tr>
                  <th>الرقم</th>
                  <th>الاسم</th>
                  <th>المسمى الوظيفي</th>
                  <th>القسم</th>
                  {several ? <th>الفرع</th> : null}
                  <th>الجوال</th>
                  <th>{status === 'active' ? 'التعيين' : 'آخر يوم عمل'}</th>
                  <th className="n">رصيد الإجازات</th>
                </tr>
              </thead>
              <tbody>
                {data.rows.map((r) => (
                  <tr key={r.id}>
                    <td className="t-num">{r.code}</td>
                    <td>
                      <Link href={`/hr/${r.id}`}>{r.nameAr}</Link>{' '}
                      {r.onLeave ? <span className="t-badge is-info">في إجازة</span> : null}
                      {status === 'active' && r.endDate ? (
                        <span className="t-badge is-warn">آخر يوم {formatDate(r.endDate)}</span>
                      ) : null}
                    </td>
                    <td>{r.jobTitle ?? ''}</td>
                    <td>{r.department ?? ''}</td>
                    {several ? <td>{branchName(r.branchId)}</td> : null}
                    <td className="t-num">{r.phone ?? ''}</td>
                    <td className="t-num">
                      {formatDate(status === 'active' ? r.hireDate : r.endDate)}
                    </td>
                    <td className="n t-num">{r.leaveBalance}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {data && data.total > data.rows.length ? (
          <p className="t-panel-f t-muted">
            يظهر {data.rows.length} من {data.total}. ابحث لترى الباقي.
          </p>
        ) : null}
      </section>
      {adding ? (
        <EmployeeDialog
          onClose={() => setAdding(false)}
          onSaved={(id) => router.push(`/hr/${id}`)}
        />
      ) : null}
    </>
  );
}

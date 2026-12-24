'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { ImportLink } from '../../../components/import/import-link';
import { EMPLOYEES, useBranches, useMay, type EmployeeRow } from '../../../components/hr/data';
import { EmployeeDialog } from '../../../components/hr/employee-dialog';
import { Pending, useLoad } from '../../../components/purchases/common';
import { Segments } from '../../../components/sales/common';
import { Empty } from '../../../components/ui';
import { api } from '../../../lib/api';
import { formatDate } from '../../../lib/format';
import { PAYROLL_WORDING } from '../../../lib/messages/hr';
import { tr } from '../../../lib/i18n';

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
        <h1>{tr('الموظفون')}</h1>
        <div className="t-row t-push">
          <Link href="/hr/leaves" className="t-btn t-btn-secondary">
            {tr('الإجازات')}
          </Link>
          {manage ? <ImportLink kind="employees" /> : null}
          {manage ? (
            <button type="button" className="t-btn t-btn-primary" onClick={() => setAdding(true)}>
              {tr('موظف جديد')}
            </button>
          ) : null}
        </div>
      </div>
      <div className="t-row">
        <Segments<Status>
          label={tr('الحالة')}
          value={status}
          onChange={setStatus}
          options={[
            ['active', tr('على رأس العمل')],
            ['ended', tr('انتهت خدمتهم')],
          ]}
        />
        <input
          className="t-input"
          style={{ flex: '1 1 200px', width: 'auto', maxWidth: 360 }}
          type="search"
          aria-label={tr('بحث')}
          placeholder={tr('بحث بالاسم أو الرقم أو القسم أو الجوال')}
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
            <Empty title={tr('لا يوجد موظف بهذا البحث')} icon="info" />
          ) : status === 'ended' ? (
            <Empty title={tr('لا يوجد موظفون انتهت خدمتهم')} icon="info" />
          ) : (
            <Empty title={tr('لم تُضف موظفين بعد')} icon="info">
              {manage ? tr('أضف بيانات كل موظف، ثم حدد راتبه من «الأجور والسلف».') : null}
            </Empty>
          )
        ) : (
          <div className="t-tablewrap">
            <table className="t-table">
              <thead>
                <tr>
                  <th>{tr('الرقم')}</th>
                  <th>{tr('الاسم')}</th>
                  <th>{tr('المسمى الوظيفي')}</th>
                  <th>{tr('القسم')}</th>
                  {several ? <th>{tr('الفرع')}</th> : null}
                  <th>{tr('الجوال')}</th>
                  <th>{status === 'active' ? tr('التعيين') : tr('آخر يوم عمل')}</th>
                  <th className="n">{tr('رصيد الإجازات')}</th>
                </tr>
              </thead>
              <tbody>
                {data.rows.map((r) => (
                  <tr key={r.id}>
                    <td className="t-num">{r.code}</td>
                    <td>
                      <Link href={`/hr/${r.id}`}>{r.nameAr}</Link>{' '}
                      {r.onLeave ? <span className="t-badge is-info">{tr('في إجازة')}</span> : null}
                      {status === 'active' && r.endDate ? (
                        <span className="t-badge is-warn">
                          {tr('آخر يوم {date}', { date: formatDate(r.endDate) })}
                        </span>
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
            {tr('يظهر {shown} من {total}. ابحث لترى الباقي.', {
              shown: data.rows.length,
              total: data.total,
            })}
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

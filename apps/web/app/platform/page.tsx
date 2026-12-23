'use client';

import Link from 'next/link';
import { useState, type FormEvent } from 'react';
import {
  Denied,
  LoadMore,
  StatusBadge,
  usePanel,
  usePanelList,
} from '../../components/platform/common';
import { Alert, Empty, Loading } from '../../components/ui';
import { formatDate } from '../../lib/format';
import {
  COUNTRY,
  FILTERS,
  type CompanyFilter,
  type CompanyRow,
  type Overview,
} from '../../lib/platform';

/** The date that matters for the company's state. */
function until(c: CompanyRow): string {
  if (c.deletionDueAt) return `موعد الحذف المستحق ${formatDate(c.deletionDueAt)}`;
  if (c.status === 'trialing') return `تنتهي التجربة ${formatDate(c.trialEndsAt)}`;
  if (c.currentPeriodEnd)
    return `${c.status === 'past_due' ? 'انتهت' : 'تنتهي'} الفترة ${formatDate(c.currentPeriodEnd)}`;
  return '';
}

export default function CompaniesPage() {
  const [filter, setFilter] = useState<CompanyFilter>('');
  const [search, setSearch] = useState('');
  const [text, setText] = useState('');
  const query = new URLSearchParams({
    ...(search ? { search } : {}),
    ...(filter ? { filter } : {}),
  }).toString();
  const list = usePanelList<CompanyRow>(`/v1/platform/companies${query ? `?${query}` : ''}`);
  const overview = usePanel<Overview>('/v1/platform/overview').data;

  function submit(e: FormEvent) {
    e.preventDefault();
    setSearch(text.trim());
  }

  if (list.denied) return <Denied />;
  return (
    <main className="t-page">
      <div className="t-ph">
        <div>
          <h1>الشركات</h1>
          <p>كل الشركات المسجلة واشتراكاتها، الأحدث أولًا.</p>
        </div>
        {overview?.openTickets ? (
          <Link href="/platform/support" className="t-btn t-btn-secondary t-push">
            تذاكر بانتظار الرد: {overview.openTickets}
          </Link>
        ) : null}
      </div>
      <div className="t-row">
        <div
          className="t-seg"
          role="group"
          aria-label="حالة الاشتراك"
          style={{ flexWrap: 'wrap', maxWidth: '100%' }}
        >
          {FILTERS.map(([key, label]) => (
            <button
              key={key}
              type="button"
              aria-pressed={filter === key}
              onClick={() => setFilter(key)}
            >
              {label}
              {overview ? ` (${overview[key || 'total']})` : null}
            </button>
          ))}
        </div>
        <form
          className="t-row t-push"
          role="search"
          onSubmit={submit}
          style={{ flexWrap: 'nowrap', maxWidth: '100%', minWidth: 0 }}
        >
          <input
            type="search"
            className="t-input"
            style={{ width: 300, flexShrink: 1, minWidth: 0 }}
            aria-label="بحث في الشركات"
            placeholder="الاسم أو الرقم الضريبي أو السجل التجاري"
            maxLength={100}
            value={text}
            onChange={(e) => {
              setText(e.target.value);
              if (!e.target.value) setSearch('');
            }}
          />
          <button type="submit" className="t-btn t-btn-secondary">
            بحث
          </button>
        </form>
      </div>
      {list.error ? <Alert tone="bad" title={list.error} /> : null}
      <section className="t-panel">
        {!list.rows ? (
          list.error ? null : (
            <Loading />
          )
        ) : list.rows.length === 0 ? (
          <Empty title="لا توجد شركات هنا" icon="info" />
        ) : (
          <div className="t-tablewrap">
            <table className="t-table">
              <thead>
                <tr>
                  <th>الشركة</th>
                  <th>الحالة</th>
                  <th>الباقة</th>
                  <th>الموعد القادم</th>
                  <th className="n">المستخدمون</th>
                  <th>التسجيل</th>
                </tr>
              </thead>
              <tbody>
                {list.rows.map((c) => (
                  <tr key={c.id}>
                    <td>
                      <Link href={`/platform/companies/${c.id}`}>{c.legalName}</Link>
                      <span className="t-sub">{COUNTRY[c.countryCode] ?? c.countryCode}</span>
                    </td>
                    <td>
                      <StatusBadge status={c.status} />
                    </td>
                    <td>{c.planNameAr ?? c.planKey ?? 'بدون باقة'}</td>
                    <td>{until(c)}</td>
                    <td className="n t-num">{c.activeUsers}</td>
                    <td>{formatDate(c.createdAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <LoadMore list={list} />
      </section>
    </main>
  );
}

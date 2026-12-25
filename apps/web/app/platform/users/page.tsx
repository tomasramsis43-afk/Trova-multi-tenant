'use client';

import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useState, type FormEvent } from 'react';
import { Denied, LoadMore, usePanel, usePanelList } from '../../../components/platform/common';
import { Alert, Empty, Loading } from '../../../components/ui';
import { formatDate } from '../../../lib/format';
import { MEMBER_STATUS } from '../../../lib/labels';
import type { Overview, UserRow } from '../../../lib/platform';

export default function UsersPage() {
  return (
    <Suspense fallback={<Loading />}>
      <Users />
    </Suspense>
  );
}

function Users() {
  const router = useRouter();
  const company = useSearchParams().get('company') ?? '';
  const [search, setSearch] = useState('');
  const [text, setText] = useState('');
  const query = new URLSearchParams({
    ...(search ? { search } : {}),
    ...(company ? { companyId: company } : {}),
  }).toString();
  const list = usePanelList<UserRow>(`/v1/platform/users${query ? `?${query}` : ''}`);
  const total = usePanel<Overview>('/v1/platform/overview').data?.users;

  function submit(e: FormEvent) {
    e.preventDefault();
    setSearch(text.trim());
  }

  if (list.denied) return <Denied />;
  return (
    <main className="t-page">
      <div className="t-ph">
        <div>
          <h1>المستخدمون</h1>
          <p>
            {company ? 'مستخدمو شركة واحدة' : 'كل الحسابات في كل الشركات'}، الأحدث أولًا
            {!company && total !== undefined ? ` (${total})` : ''}.
          </p>
        </div>
        {company ? (
          <button
            type="button"
            className="t-btn t-btn-secondary t-push"
            onClick={() => router.replace('/platform/users')}
          >
            كل المستخدمين
          </button>
        ) : null}
      </div>
      <div className="t-row">
        <form
          className="t-row"
          role="search"
          onSubmit={submit}
          style={{ flexWrap: 'nowrap', maxWidth: '100%', minWidth: 0 }}
        >
          <input
            type="search"
            className="t-input"
            style={{ width: 360, flexShrink: 1, minWidth: 0 }}
            aria-label="بحث في المستخدمين"
            placeholder="البريد أو اسم الدخول أو الهاتف أو اسم الشركة"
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
          <Empty title="لا يوجد مستخدمون هنا" icon="info" />
        ) : (
          <div className="t-tablewrap">
            <table className="t-table t-cardlist">
              <thead>
                <tr>
                  <th>المستخدم</th>
                  <th>الشركات والأدوار</th>
                  <th>الحساب</th>
                  <th>التسجيل</th>
                </tr>
              </thead>
              <tbody>
                {list.rows.map((u) => (
                  <tr key={u.id}>
                    <td className="c-wide" style={{ overflowWrap: 'anywhere' }}>
                      <bdi>{u.login}</bdi>
                      <span className="t-sub">
                        {u.staff ? 'موظف باسم دخول' : 'حساب ببريد'}
                        {u.phone ? (
                          <>
                            {' · '}
                            <bdi>{u.phone}</bdi>
                          </>
                        ) : null}
                      </span>
                    </td>
                    <td data-label="الشركات">
                      {u.companies.length === 0 ? (
                        <span className="t-faint">بدون شركة</span>
                      ) : (
                        u.companies.map((c) => {
                          const st = MEMBER_STATUS[c.status] ?? { text: c.status, tone: '' };
                          return (
                            <div key={c.id}>
                              <Link href={`/platform/companies/${c.id}`}>{c.name}</Link>{' '}
                              <span className={`t-badge ${st.tone}`}>{st.text}</span>
                              <span className="t-sub">
                                {c.support ? 'زيارة دعم مؤقتة' : c.roles.join('، ')}
                              </span>
                            </div>
                          );
                        })
                      )}
                    </td>
                    <td data-label="الحساب">
                      <span className={`t-badge ${u.status === 'active' ? 'is-ok' : 'is-bad'}`}>
                        {u.status === 'active' ? 'نشط' : 'موقوف'}
                      </span>
                      <span className="t-sub">
                        {[
                          !u.staff && !u.emailVerified ? 'البريد غير مؤكد' : null,
                          u.mfaEnabled ? 'تحقق بخطوتين' : null,
                        ]
                          .filter(Boolean)
                          .join(' · ')}
                      </span>
                    </td>
                    <td data-label="التسجيل">{formatDate(u.createdAt)}</td>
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

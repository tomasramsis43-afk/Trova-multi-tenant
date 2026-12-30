'use client';

import Link from 'next/link';
import { useState } from 'react';
import { SCHOOL, words, type Student } from '../../../../components/school/data';
import { StudentDialog } from '../../../../components/school/dialogs';
import { Pending, useLoad } from '../../../../components/purchases/common';
import { Empty, Field } from '../../../../components/ui';
import { api } from '../../../../lib/api';
import { tr } from '../../../../lib/i18n';
import { SCHOOL_ERRORS } from '../../../../lib/messages/school';
import { can, canCompany } from '../../../../lib/nav';
import { useSession } from '../../../../lib/session';

export default function StudentsPage() {
  const { access } = useSession();
  const w = words(access.company.sector);
  const manage = access.subscription.writable && canCompany(access, 'school.students.manage');
  const [search, setSearch] = useState('');
  const [open, setOpen] = useState<Student | 'new' | null>(null);
  const q = search.trim();
  const data = useLoad(
    () => api<Student[]>(`${SCHOOL}/students${q ? `?search=${encodeURIComponent(q)}` : ''}`),
    q,
    SCHOOL_ERRORS,
  );
  const saved = () => {
    setOpen(null);
    data.reload();
  };

  return (
    <>
      <div className="t-ph">
        <h1>{tr(w.students)}</h1>
        <div className="t-row t-push">
          <Link href="/school" className="t-btn t-btn-ghost">
            {tr(w.groups)}
          </Link>
          {manage ? (
            <button type="button" className="t-btn t-btn-primary" onClick={() => setOpen('new')}>
              {tr(w.newStudent)}
            </button>
          ) : null}
        </div>
      </div>
      <Field label={tr('بحث بالاسم')} value={search} onChange={(e) => setSearch(e.target.value)} />
      {!data.data ? (
        <Pending error={data.error} retry={data.reload} />
      ) : data.data.length === 0 ? (
        <Empty title={tr('لا يوجد شيء هنا بعد')} icon="info" />
      ) : (
        <section className="t-panel t-panel-b">
          <ul>
            {data.data.map((s) => (
              <li key={s.id} className="t-row">
                <Link href={`/school/students/${s.id}`}>{s.name}</Link>
                {can(access, 'school.fees.view') ? (
                  <Link href={`/school/guardians/${s.customerId}`}>{s.payer}</Link>
                ) : (
                  <span>{s.payer}</span>
                )}
                {s.phone ? (
                  <a href={`tel:${s.phone}`} dir="ltr">
                    {s.phone}
                  </a>
                ) : null}
                {!s.isActive ? <span className="t-badge">{tr('متوقف')}</span> : null}
                {manage ? (
                  <button
                    type="button"
                    className="t-btn t-btn-ghost t-btn-sm t-push"
                    onClick={() => setOpen(s)}
                  >
                    {tr('تعديل')}
                  </button>
                ) : null}
              </li>
            ))}
          </ul>
        </section>
      )}
      {open ? (
        <StudentDialog
          student={open === 'new' ? undefined : open}
          onClose={() => setOpen(null)}
          onSaved={saved}
        />
      ) : null}
    </>
  );
}

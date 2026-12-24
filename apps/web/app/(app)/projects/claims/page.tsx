'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { claimState } from '../../../../components/projects/claim-state';
import { PROJECTS, type ProjectRow } from '../../../../components/projects/data';
import { MoreRows, useMore } from '../../../../components/paged';
import { Messages, useLoad, useMoney } from '../../../../components/sales/common';
import { Dialog, Empty, Loading, SelectField } from '../../../../components/ui';
import { api, ApiError } from '../../../../lib/api';
import { formatDate } from '../../../../lib/format';
import { journeyOf } from '../../../../lib/journey';
import { can } from '../../../../lib/nav';
import { useSession } from '../../../../lib/session';
import { tr } from '../../../../lib/i18n';

interface Claim {
  id: string;
  projectId: string;
  projectCode: string;
  projectName: string;
  customerName: string | null;
  number: number;
  date: string;
  invoiceId: string;
  invoiceNumber: string | null;
  status: string;
  total: string;
  retention: string;
  open: string | null;
}

const PAGE = 50;

/** All claims of all projects. */
export default function ClaimsPage() {
  const { access } = useSession();
  const { money } = useMoney();
  const fetchRows = async (offset = 0) => {
    try {
      const r = await api<{ rows: Claim[] }>(`${PROJECTS}/claims?limit=${PAGE}&offset=${offset}`);
      return r.rows;
    } catch (err) {
      // A server without the list yet: there is nothing to show.
      if (err instanceof ApiError && (err.status === 404 || err.status === 400)) return [];
      throw err;
    }
  };
  const list = useLoad(() => fetchRows(), 'claims');
  const older = useMore(list.data, fetchRows, PAGE);
  const [picking, setPicking] = useState(false);
  // The server decides; this only hides a button that could not be used.
  const mayClaim = can(access, 'projects.projects.manage') && can(access, 'sales.invoices.create');
  const rows = older.rows;

  if (!journeyOf(access.company.sector)) {
    return (
      <p>
        <Link href="/projects">{tr('المشاريع')}</Link>
      </p>
    );
  }

  const link = (c: Claim) => (
    <Link href={`/sales/invoices/${c.invoiceId}`}>
      {tr('مستخلص {n}', { n: c.number })} {c.invoiceNumber ?? ''}
    </Link>
  );
  const project = (c: Claim) => <Link href={`/projects/${c.projectId}`}>{c.projectName}</Link>;
  const badge = (c: Claim) => {
    const s = claimState(c.status, c.open, money);
    return <span className={`t-badge ${s.tone}`}>{s.text}</span>;
  };

  return (
    <>
      <div className="t-ph">
        <h1>{tr('المستخلصات')}</h1>
        {mayClaim ? (
          <button
            type="button"
            className="t-btn t-btn-primary t-push"
            onClick={() => setPicking(true)}
          >
            {tr('مستخلص جديد')}
          </button>
        ) : null}
      </div>
      <Messages error={list.error} />
      {!rows ? (
        list.error ? null : (
          <Loading />
        )
      ) : rows.length === 0 ? (
        <Empty title={tr('لا توجد مستخلصات بعد')} icon="info" />
      ) : (
        <section className="t-panel">
          <ul className="t-cards t-phone-list">
            {rows.map((c) => (
              <li key={c.id}>
                <span className="t-row">
                  <b>{project(c)}</b>
                  <span className="t-num">{money(c.total)}</span>
                </span>
                <span className="t-muted">{c.customerName}</span>
                <span className="t-row">
                  <span>
                    {link(c)} · <span className="t-num">{formatDate(c.date)}</span>
                  </span>
                  {badge(c)}
                </span>
              </li>
            ))}
          </ul>
          <div className="t-tablewrap t-desk-table">
            <table className="t-table">
              <thead>
                <tr>
                  <th>{tr('المستخلص')}</th>
                  <th>{tr('المشروع')}</th>
                  <th>{tr('العميل')}</th>
                  <th>{tr('التاريخ')}</th>
                  <th className="n">{tr('القيمة')}</th>
                  <th className="n">{tr('المحتجز')}</th>
                  <th>{tr('الحالة')}</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((c) => (
                  <tr key={c.id}>
                    <td>{link(c)}</td>
                    <td>{project(c)}</td>
                    <td>{c.customerName}</td>
                    <td className="t-num">{formatDate(c.date)}</td>
                    <td className="n t-num">{money(c.total)}</td>
                    <td className="n t-num">{money(c.retention)}</td>
                    <td>{badge(c)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}
      <MoreRows list={older} />
      {picking ? <PickProject onClose={() => setPicking(false)} /> : null}
    </>
  );
}

function PickProject({ onClose }: { onClose: () => void }) {
  const router = useRouter();
  const list = useLoad(() => api<ProjectRow[]>(PROJECTS), 'claim-projects');
  const [id, setId] = useState('');
  return (
    <Dialog
      title={tr('مستخلص جديد')}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="t-btn t-btn-ghost" onClick={onClose}>
            {tr('إلغاء')}
          </button>
          <button
            type="button"
            className="t-btn t-btn-primary"
            disabled={!id}
            onClick={() => router.push(`/projects/${id}?tab=billing&claim=1`)}
          >
            {tr('متابعة')}
          </button>
        </>
      }
    >
      <Messages error={list.error} />
      {list.data && !list.data.length ? (
        <p>
          <Link href="/projects">{tr('أنشئ مشروعًا أولًا.')}</Link>
        </p>
      ) : (
        <SelectField label={tr('المشروع')} value={id} onChange={(e) => setId(e.target.value)}>
          <option value="">{tr('اختر المشروع')}</option>
          {list.data?.map((p) => (
            <option key={p.id} value={p.id}>
              {p.code} {p.name}
            </option>
          ))}
        </SelectField>
      )}
    </Dialog>
  );
}

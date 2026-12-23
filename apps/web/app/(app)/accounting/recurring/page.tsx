'use client';

import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { Suspense, useState } from 'react';
import {
  API,
  FREQUENCY,
  RecurringForm,
  type Kind,
} from '../../../../components/accounting/recurring-form';
import { money, useLoad } from '../../../../components/purchases/common';
import { Alert, Empty, Loading } from '../../../../components/ui';
import { api, ApiError } from '../../../../lib/api';
import { messageFor } from '../../../../lib/errors';
import { formatDate } from '../../../../lib/format';
import { tr } from '../../../../lib/i18n';
import { can } from '../../../../lib/nav';
import { useSession } from '../../../../lib/session';

interface Template {
  id: string;
  name: string;
  frequency: keyof typeof FREQUENCY;
  nextDue: string | null;
  paused: boolean;
  version: number;
  amount: string;
  party: string | null;
  lastError: string | null;
  pending: { id: string; dueDate: string }[];
}

interface Detail {
  occurrences: { id: string; dueDate: string; status: string; docId: string | null }[];
}

const KINDS = [
  { kind: 'journal', label: 'قيود اليومية', module: 'accounting', view: 'accounting.journal.view' },
  { kind: 'expense', label: 'المصروفات', module: 'accounting', view: 'accounting.journal.view' },
  { kind: 'sales_invoice', label: 'فواتير المبيعات', module: 'sales', view: 'sales.invoices.view' },
] as const;

const WRITE: Record<Kind, string[]> = {
  journal: ['accounting.journal.create'],
  expense: ['accounting.journal.post', 'accounting.journal.create'],
  sales_invoice: ['sales.invoices.create'],
};

const DOC_HREF: Record<Kind, string> = {
  journal: '/accounting/journal',
  expense: '/accounting/journal',
  sales_invoice: '/sales/invoices',
};

const DONE_AS = { pending: 'بانتظار تأكيدك', created: 'أُنشئ', skipped: 'تم تخطيه' } as const;

function History({ kind, id }: { kind: Kind; id: string }) {
  const load = useLoad(() => api<Detail>(`${API[kind]}/${id}`), id);
  if (!load.data) return load.error ? <Alert tone="bad" title={load.error} /> : <Loading />;
  if (load.data.occurrences.length === 0) return <p className="t-muted">{tr('لا مواعيد سابقة')}</p>;
  return (
    <ul>
      {load.data.occurrences.map((o) => (
        <li key={o.id}>
          <span className="t-num">{formatDate(o.dueDate)}</span>{' '}
          {tr(DONE_AS[o.status as keyof typeof DONE_AS])}{' '}
          {o.docId ? <Link href={`${DOC_HREF[kind]}/${o.docId}`}>{tr('افتح المستند')}</Link> : null}
        </li>
      ))}
    </ul>
  );
}

function Templates({
  kind,
  mayWrite,
  onEdit,
}: {
  kind: Kind;
  mayWrite: boolean;
  onEdit: (id: string) => void;
}) {
  const { access } = useSession();
  const currency = access.company.baseCurrency;
  const list = useLoad(() => api<Template[]>(API[kind]), kind);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [shown, setShown] = useState<string | null>(null);
  const [version, setVersion] = useState(0);

  async function act(path: string, body?: object, method: 'POST' | 'DELETE' = 'POST') {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await api(`${API[kind]}/${path}`, { method, ...(body ? { body } : {}) });
    } catch (err) {
      setError(messageFor(err));
    } finally {
      list.reload();
      setVersion((v) => v + 1);
      setBusy(false);
    }
  }

  const button = (label: string, run: () => void) => (
    <button type="button" className="t-btn t-btn-ghost" disabled={busy} onClick={run}>
      {label}
    </button>
  );

  if (!list.data) return list.error ? <Alert tone="bad" title={list.error} /> : <Loading />;
  if (list.data.length === 0) return <Empty title={tr('لا توجد قوالب متكررة بعد')} />;
  return (
    <>
      {error ? <Alert tone="bad" title={error} /> : null}
      {list.data.map((t) => (
        <section className="t-panel" key={t.id} aria-label={t.name}>
          <div className="t-panel-h t-row">
            <b>{t.name}</b>
            <span className="t-muted">{t.party}</span>
            <span className="t-num t-push">{money(t.amount, currency)}</span>
          </div>
          <div className="t-panel-b">
            <p>
              {tr(FREQUENCY[t.frequency])} ·{' '}
              {t.paused
                ? tr('موقوف مؤقتًا')
                : t.nextDue
                  ? tr('الموعد القادم {date}', { date: formatDate(t.nextDue) })
                  : tr('انتهى')}
            </p>
            {t.lastError ? (
              <Alert tone="bad" title={tr('تعذّر إنشاء المستند')}>
                {messageFor(new ApiError(400, t.lastError))}
              </Alert>
            ) : null}
            {t.pending.map((o) => (
              <div className="t-row" key={o.id}>
                <span>{tr('سند مستحق بتاريخ {date}', { date: formatDate(o.dueDate) })}</span>
                {mayWrite ? (
                  <>
                    {button(tr('تأكيد الصرف'), () => {
                      const question = tr('تأكيد صرف {amount}؟', {
                        amount: money(t.amount, currency),
                      });
                      if (window.confirm(question))
                        void act(`${t.id}/occurrences/${o.id}/confirm`, { version: t.version });
                    })}
                    {button(tr('تخطي'), () => void act(`${t.id}/occurrences/${o.id}/skip`))}
                  </>
                ) : null}
              </div>
            ))}
            {shown === t.id ? <History key={version} kind={kind} id={t.id} /> : null}
          </div>
          <div className="t-panel-f t-row">
            {mayWrite ? (
              <>
                {t.nextDue ? (
                  <>
                    {button(
                      tr('أنشئ الآن'),
                      () => void act(`${t.id}/generate`, { dueDate: t.nextDue }),
                    )}
                    {button(
                      tr('تخطي الموعد القادم'),
                      () => void act(`${t.id}/skip`, { dueDate: t.nextDue }),
                    )}
                  </>
                ) : null}
                {button(t.paused ? tr('استئناف') : tr('إيقاف مؤقت'), () => {
                  void act(`${t.id}/${t.paused ? 'resume' : 'pause'}`);
                })}
                {button(tr('تعديل'), () => onEdit(t.id))}
                {button(tr('حذف'), () => {
                  if (window.confirm(tr('حذف القالب؟ المستندات المنشأة تبقى.'))) {
                    void act(t.id, undefined, 'DELETE');
                  }
                })}
              </>
            ) : null}
            {button(tr('السجل'), () => setShown(shown === t.id ? null : t.id))}
          </div>
        </section>
      ))}
    </>
  );
}

function Recurring() {
  const { access } = useSession();
  const params = useSearchParams();
  const kinds = KINDS.filter((k) => access.modules.includes(k.module) && can(access, k.view));
  const asked = kinds.find((k) => k.kind === params.get('kind'))?.kind;
  const [picked, setPicked] = useState<Kind | null>(null);
  const kind = picked ?? asked ?? kinds[0]?.kind;
  const from = params.get('from');
  // Which form is open: a new template, or the id of the one being edited.
  const [form, setForm] = useState<{ id: string | null; from: string | null } | null>(
    from && asked ? { id: null, from } : null,
  );
  const [version, setVersion] = useState(0);
  if (!kind) return <Empty title={tr('ليست لديك صلاحية لهذه الشاشة')} />;
  const mayWrite = WRITE[kind].every((p) => can(access, p));

  return (
    <>
      <div className="t-ph">
        <div>
          <h1>{tr('المستندات المتكررة')}</h1>
          <p className="t-muted">{tr('لا يُرحَّل شيء تلقائيًا: تُنشأ مسودة، أو ينتظر السند تأكيدك.')}</p>
        </div>
        {mayWrite && !form ? (
          <button
            type="button"
            className="t-btn t-btn-primary t-push"
            onClick={() => setForm({ id: null, from: null })}
          >
            {tr('قالب جديد')}
          </button>
        ) : null}
      </div>
      <div className="t-row" role="group" aria-label={tr('نوع المستند')}>
        {kinds.map((k) => (
          <button
            key={k.kind}
            type="button"
            className={`t-btn ${k.kind === kind ? 't-btn-secondary' : 't-btn-ghost'}`}
            aria-pressed={k.kind === kind}
            onClick={() => {
              setPicked(k.kind);
              setForm(null);
            }}
          >
            {tr(k.label)}
          </button>
        ))}
      </div>
      {form && mayWrite ? (
        <RecurringForm
          key={`${kind}:${form.id}:${form.from}`}
          kind={kind}
          id={form.id}
          from={form.from}
          onDone={(saved) => {
            setForm(null);
            if (saved) setVersion((v) => v + 1);
          }}
        />
      ) : null}
      <Templates
        key={`${kind}:${version}`}
        kind={kind}
        mayWrite={mayWrite}
        onEdit={(id) => setForm({ id, from: null })}
      />
    </>
  );
}

export default function RecurringPage() {
  return (
    <Suspense fallback={<Loading />}>
      <Recurring />
    </Suspense>
  );
}

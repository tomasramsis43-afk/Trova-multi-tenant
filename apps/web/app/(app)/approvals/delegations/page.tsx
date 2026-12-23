'use client';

import { useState } from 'react';
import {
  ConfirmDialog,
  DialogButtons,
  Pending,
  errorText,
  grid,
  useLoad,
} from '../../../../components/purchases/common';
import { Alert, Dialog, Empty, Field, SelectField } from '../../../../components/ui';
import { api } from '../../../../lib/api';
import { MAX_DELEGATION_DAYS, delegationRange } from '../../../../lib/delegation';
import { formatDateTime } from '../../../../lib/format';
import { today } from '../../../../lib/ledger';
import { DELEGATION_ERRORS } from '../../../../lib/messages/approvals';
import { useSession } from '../../../../lib/session';
import type { ColleagueView, DelegationView } from '../../../../lib/types';
import { tr } from '../../../../lib/i18n';

export default function DelegationsPage() {
  const { me } = useSession();
  const { data, error, reload } = useLoad(
    () => api<DelegationView[]>('/v1/approval-delegations'),
    '',
    DELEGATION_ERRORS,
  );
  const people = useLoad(
    () => api<ColleagueView[]>('/v1/approval-delegations/candidates'),
    '',
    DELEGATION_ERRORS,
  );
  const [form, setForm] = useState<{ to: string; from: string; until: string } | null>(null);
  const [cancelling, setCancelling] = useState<DelegationView | null>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);

  const emails = new Map((people.data ?? []).map((p) => [p.userId, p.email]));
  const nameOf = (userId: string) =>
    userId === me.user.id
      ? tr('أنت')
      : (emails.get(userId) ?? (people.data ? tr('عضو غير نشط') : ''));
  const range = form ? delegationRange(form.from, form.until) : null;

  async function save() {
    if (!form || !range) return;
    setBusy(true);
    setFailed(null);
    try {
      await api('/v1/approval-delegations', {
        method: 'POST',
        body: { toUserId: form.to, ...range },
      });
      setForm(null);
      reload();
    } catch (err) {
      setFailed(errorText(err, DELEGATION_ERRORS));
    } finally {
      setBusy(false);
    }
  }

  async function cancel(d: DelegationView) {
    setBusy(true);
    setFailed(null);
    try {
      await api(`/v1/approval-delegations/${d.id}`, { method: 'DELETE' });
    } catch (err) {
      setFailed(errorText(err, DELEGATION_ERRORS));
    } finally {
      setCancelling(null);
      setBusy(false);
      reload();
    }
  }

  return (
    <>
      <div className="t-ph">
        <div>
          <h1>{tr('تفويض الموافقات')}</h1>
          <p className="t-muted">{tr('زميل يقرر بدلًا منك أثناء غيابك، ويُسجَّل القرار نيابةً عنك')}</p>
        </div>
        <div className="t-row t-push">
          <button
            type="button"
            className="t-btn t-btn-primary"
            onClick={() => {
              setFailed(null);
              setForm({ to: '', from: today(), until: today() });
            }}
          >
            {tr('تفويض جديد')}
          </button>
        </div>
      </div>
      {failed && !form ? <Alert tone="bad" title={failed} /> : null}
      {error && data ? <Alert tone="bad" title={error} /> : null}
      <section className="t-panel">
        {!data ? (
          <Pending error={error} retry={reload} />
        ) : data.length === 0 ? (
          <Empty title={tr('لا توجد تفويضات سارية أو قادمة')} icon="info" />
        ) : (
          <div className="t-tablewrap">
            <table className="t-table">
              <thead>
                <tr>
                  <th>{tr('من')}</th>
                  <th>{tr('إلى')}</th>
                  <th>{tr('البداية')}</th>
                  <th>{tr('النهاية')}</th>
                  <th>{tr('الحالة')}</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {data.map((d) => {
                  const active = new Date(d.startsAt) <= new Date();
                  return (
                    <tr key={d.id}>
                      <td>{nameOf(d.fromUser)}</td>
                      <td>{nameOf(d.toUser)}</td>
                      <td className="t-num">{formatDateTime(d.startsAt)}</td>
                      <td className="t-num">{formatDateTime(d.endsAt)}</td>
                      <td>
                        <span className={`t-badge ${active ? 'is-ok' : 'is-info'}`}>
                          {active ? tr('سارٍ') : tr('يبدأ لاحقًا')}
                        </span>
                      </td>
                      <td>
                        {d.fromUser === me.user.id ? (
                          <button
                            type="button"
                            className="t-btn t-btn-danger-quiet t-btn-sm"
                            aria-label={tr('إلغاء التفويض إلى {name}', { name: nameOf(d.toUser) })}
                            onClick={() => setCancelling(d)}
                          >
                            {tr('إلغاء')}
                          </button>
                        ) : null}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>
      {form ? (
        <Dialog
          title={tr('تفويض جديد')}
          onClose={() => setForm(null)}
          footer={
            <DialogButtons
              label={tr('تفويض', undefined, 'do')}
              onClose={() => setForm(null)}
              onSave={() => void save()}
              disabled={busy || !form.to || !range}
            />
          }
        >
          {failed ? <Alert tone="bad" title={failed} /> : null}
          {people.error ? <Alert tone="bad" title={people.error} /> : null}
          <SelectField
            label={tr('الزميل')}
            value={form.to}
            onChange={(e) => setForm({ ...form, to: e.target.value })}
          >
            <option value="">
              {people.data?.length === 0 ? tr('لا يوجد زملاء نشطون في الشركة') : tr('اختر زميلًا')}
            </option>
            {(people.data ?? []).map((p) => (
              <option key={p.userId} value={p.userId}>
                {p.email}
              </option>
            ))}
          </SelectField>
          <div style={grid}>
            <Field
              label={tr('من يوم')}
              type="date"
              min={today()}
              value={form.from}
              onChange={(e) => setForm({ ...form, from: e.target.value })}
            />
            <Field
              label={tr('إلى يوم')}
              type="date"
              min={form.from || today()}
              value={form.until}
              onChange={(e) => setForm({ ...form, until: e.target.value })}
            />
          </div>
          <span className={range ? 't-hint' : 't-error'}>
            {tr('اليومان محسوبان بالكامل، والمدة {days} يومًا على الأكثر.', {
              days: MAX_DELEGATION_DAYS,
            })}
          </span>
        </Dialog>
      ) : null}
      {cancelling ? (
        <ConfirmDialog
          title={tr('إلغاء التفويض')}
          confirm={tr('إلغاء التفويض')}
          danger
          busy={busy}
          onConfirm={() => void cancel(cancelling)}
          onClose={() => setCancelling(null)}
        >
          {tr('لن يستطيع {name} اتخاذ القرارات نيابةً عنك بعد الآن. القرارات السابقة تبقى كما هي.', {
            name: nameOf(cancelling.toUser),
          })}
        </ConfirmDialog>
      ) : null}
    </>
  );
}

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
    userId === me.user.id ? 'أنت' : (emails.get(userId) ?? (people.data ? 'عضو غير نشط' : ''));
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
          <h1>تفويض الموافقات</h1>
          <p className="t-muted">زميل يقرر بدلًا منك أثناء غيابك، ويُسجَّل القرار نيابةً عنك</p>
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
            تفويض جديد
          </button>
        </div>
      </div>
      {failed && !form ? <Alert tone="bad" title={failed} /> : null}
      {error && data ? <Alert tone="bad" title={error} /> : null}
      <section className="t-panel">
        {!data ? (
          <Pending error={error} retry={reload} />
        ) : data.length === 0 ? (
          <Empty title="لا توجد تفويضات سارية أو قادمة" icon="info" />
        ) : (
          <div className="t-tablewrap">
            <table className="t-table">
              <thead>
                <tr>
                  <th>من</th>
                  <th>إلى</th>
                  <th>البداية</th>
                  <th>النهاية</th>
                  <th>الحالة</th>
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
                          {active ? 'سارٍ' : 'يبدأ لاحقًا'}
                        </span>
                      </td>
                      <td>
                        {d.fromUser === me.user.id ? (
                          <button
                            type="button"
                            className="t-btn t-btn-danger-quiet t-btn-sm"
                            aria-label={`إلغاء التفويض إلى ${nameOf(d.toUser)}`}
                            onClick={() => setCancelling(d)}
                          >
                            إلغاء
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
          title="تفويض جديد"
          onClose={() => setForm(null)}
          footer={
            <DialogButtons
              label="تفويض"
              onClose={() => setForm(null)}
              onSave={() => void save()}
              disabled={busy || !form.to || !range}
            />
          }
        >
          {failed ? <Alert tone="bad" title={failed} /> : null}
          {people.error ? <Alert tone="bad" title={people.error} /> : null}
          <SelectField
            label="الزميل"
            value={form.to}
            onChange={(e) => setForm({ ...form, to: e.target.value })}
          >
            <option value="">
              {people.data?.length === 0 ? 'لا يوجد زملاء نشطون في الشركة' : 'اختر زميلًا'}
            </option>
            {(people.data ?? []).map((p) => (
              <option key={p.userId} value={p.userId}>
                {p.email}
              </option>
            ))}
          </SelectField>
          <div style={grid}>
            <Field
              label="من يوم"
              type="date"
              min={today()}
              value={form.from}
              onChange={(e) => setForm({ ...form, from: e.target.value })}
            />
            <Field
              label="إلى يوم"
              type="date"
              min={form.from || today()}
              value={form.until}
              onChange={(e) => setForm({ ...form, until: e.target.value })}
            />
          </div>
          <span className={range ? 't-hint' : 't-error'}>
            {`اليومان محسوبان بالكامل، والمدة ${MAX_DELEGATION_DAYS} يومًا على الأكثر.`}
          </span>
        </Dialog>
      ) : null}
      {cancelling ? (
        <ConfirmDialog
          title="إلغاء التفويض"
          confirm="إلغاء التفويض"
          danger
          busy={busy}
          onConfirm={() => void cancel(cancelling)}
          onClose={() => setCancelling(null)}
        >
          {`لن يستطيع ${nameOf(cancelling.toUser)} اتخاذ القرارات نيابةً عنك بعد الآن. القرارات السابقة تبقى كما هي.`}
        </ConfirmDialog>
      ) : null}
    </>
  );
}

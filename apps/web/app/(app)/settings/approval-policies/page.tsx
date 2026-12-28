'use client';

import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Alert, Dialog, Empty, Field, Loading, SelectField } from '../../../../components/ui';
import { api } from '../../../../lib/api';
import { messageFor } from '../../../../lib/errors';
import { formatAmount } from '../../../../lib/format';
import { isValidAmount } from '../../../../lib/ledger';
import { can } from '../../../../lib/nav';
import { useSession } from '../../../../lib/session';
import { suits } from '../../../../lib/sector-screens';
import type {
  ApprovalLevel,
  DocTypeDef,
  MemberView,
  PolicyCondition,
  PolicyView,
  RoleView,
} from '../../../../lib/types';
import { tr, nameOf } from '../../../../lib/i18n';

type AmountOp = 'gt' | 'gte' | 'lt' | 'lte' | 'eq';
const OPS: Record<AmountOp, string> = {
  gt: 'أكبر من',
  gte: 'أكبر من أو يساوي',
  lt: 'أصغر من',
  lte: 'أصغر من أو يساوي',
  eq: 'يساوي',
};

interface Form {
  id: string | null;
  version: number;
  docType: string;
  name: string;
  priority: string;
  isActive: boolean;
  amountOp: AmountOp;
  amount: string;
  levels: ApprovalLevel[];
}

const newLevel = (n: number): ApprovalLevel => ({
  level: n,
  approverType: 'role',
  approverId: '',
  minApprovals: 1,
});

function amountCondition(conditions: PolicyCondition[]) {
  return conditions.find((c) => c.field === 'amount') as
    Extract<PolicyCondition, { field: 'amount' }> | undefined;
}

export default function ApprovalPoliciesPage() {
  const { access } = useSession();
  const manage = can(access, 'approvals.policies.manage');
  const [policies, setPolicies] = useState<PolicyView[] | null>(null);
  const [docTypes, setDocTypes] = useState<DocTypeDef[]>([]);
  const [roles, setRoles] = useState<RoleView[]>([]);
  const [members, setMembers] = useState<MemberView[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [form, setForm] = useState<Form | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const [p, d, r, m] = await Promise.all([
        api<PolicyView[]>('/v1/approval-policies'),
        api<DocTypeDef[]>('/v1/approval-doc-types'),
        api<RoleView[]>('/v1/roles').catch(() => [] as RoleView[]),
        api<MemberView[]>('/v1/members').catch(() => [] as MemberView[]),
      ]);
      setPolicies(p);
      setDocTypes(d);
      setRoles(r);
      setMembers(m.filter((x) => x.status === 'active'));
      setError(null);
    } catch (err) {
      setError(messageFor(err));
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load, access.companyId]);

  // The company's own documents; a policy being edited keeps its type.
  const choices = docTypes.filter(
    (d) =>
      access.modules.includes(d.module) &&
      ((d.key !== 'sales.quote' && d.key !== 'sales.order') || suits('sales-orders', access)),
  );

  const docName = (key: string) => nameOf(docTypes.find((d) => d.key === key) ?? { nameAr: key });
  const approverName = (l: ApprovalLevel) =>
    l.approverType === 'role'
      ? nameOf(roles.find((r) => r.id === l.approverId) ?? {})
      : (members.find((m) => m.userId === l.approverId)?.email ?? '');

  function open(p: PolicyView | null) {
    setFormError(null);
    const a = p ? amountCondition(p.conditions) : undefined;
    setForm({
      id: p?.id ?? null,
      version: p?.version ?? 1,
      docType: p?.docType ?? choices[0]?.key ?? '',
      name: p?.name ?? '',
      priority: String(p?.priority ?? 100),
      isActive: p?.isActive ?? true,
      amountOp: a?.op ?? 'gte',
      amount: a?.value ?? '',
      levels: p ? p.levels.map((l) => ({ ...l })) : [newLevel(1)],
    });
  }

  function setLevel(i: number, patch: Partial<ApprovalLevel>) {
    setForm((f) => {
      if (!f) return f;
      const levels = f.levels.map((l, idx) => {
        if (idx !== i) return l;
        const next = { ...l, ...patch };
        if (patch.approverType) next.approverId = '';
        if (next.approverType === 'user') next.minApprovals = 1;
        return next;
      });
      return { ...f, levels };
    });
  }

  const invalid =
    !form ||
    !form.name.trim() ||
    (form.amount !== '' && !isValidAmount(form.amount)) ||
    form.levels.some((l) => !l.approverId);

  async function save(e: FormEvent) {
    e.preventDefault();
    if (!form || invalid) return;
    setBusy(true);
    setFormError(null);
    const conditions: PolicyCondition[] = form.amount
      ? [{ field: 'amount', op: form.amountOp, value: form.amount.trim() }]
      : [];
    const levels = form.levels.map((l, i) => ({
      approverType: l.approverType,
      approverId: l.approverId,
      minApprovals: l.minApprovals,
      level: i + 1,
    }));
    const common = {
      name: form.name.trim(),
      priority: Number(form.priority) || 0,
      isActive: form.isActive,
      conditions,
      levels: levels.map(({ level: _l, ...rest }) => rest),
    };
    try {
      if (form.id) {
        await api(`/v1/approval-policies/${form.id}`, {
          method: 'PATCH',
          body: { ...common, version: form.version },
        });
      } else {
        await api('/v1/approval-policies', {
          method: 'POST',
          body: { docType: form.docType, ...common },
        });
      }
      setForm(null);
      await load();
    } catch (err) {
      setFormError(messageFor(err));
    } finally {
      setBusy(false);
    }
  }

  async function toggle(p: PolicyView) {
    try {
      await api(`/v1/approval-policies/${p.id}`, {
        method: 'PATCH',
        body: { version: p.version, isActive: !p.isActive },
      });
      await load();
    } catch (err) {
      setError(messageFor(err));
    }
  }

  return (
    <>
      <div className="t-ph">
        <div>
          <h1>{tr('سياسات الموافقة')}</h1>
          <p className="t-muted">
            {policies
              ? tr('{n} سياسات', { n: policies.length }, policies.length === 1 ? 'one' : undefined)
              : ' '}
          </p>
        </div>
        {manage && policies ? (
          <div className="t-row t-push">
            <button type="button" className="t-btn t-btn-primary" onClick={() => open(null)}>
              {tr('سياسة جديدة')}
            </button>
          </div>
        ) : null}
      </div>
      {error ? <Alert tone="bad" title={error} /> : null}
      <section className="t-panel">
        {!policies ? (
          <Loading />
        ) : policies.length === 0 ? (
          <Empty title={tr('لا توجد سياسات. المستندات تُعتمد مباشرة')} icon="info" />
        ) : (
          <div className="t-tablewrap">
            <table className="t-table">
              <thead>
                <tr>
                  <th>{tr('السياسة')}</th>
                  <th>{tr('المستند')}</th>
                  <th>{tr('الشرط')}</th>
                  <th>{tr('المراحل')}</th>
                  <th>{tr('الحالة')}</th>
                  {manage ? <th /> : null}
                </tr>
              </thead>
              <tbody>
                {policies.map((p) => {
                  const a = amountCondition(p.conditions);
                  return (
                    <tr key={p.id} style={p.isActive ? undefined : { opacity: 0.55 }}>
                      <td>
                        {p.name}
                        <span className="t-sub t-num">
                          {tr('الأولوية {priority}', { priority: p.priority })}
                        </span>
                      </td>
                      <td>{docName(p.docType)}</td>
                      <td className="t-num">
                        {a
                          ? tr('المبلغ {op} {amount}', {
                              op: tr(OPS[a.op]),
                              amount: formatAmount(a.value),
                            })
                          : tr('كل المستندات')}
                      </td>
                      <td>
                        {p.levels.map((l) => (
                          <span key={l.level} className="t-sub">
                            {l.level}. {approverName(l)}
                            {l.minApprovals > 1
                              ? ` ${tr('({n} موافقات)', { n: l.minApprovals })}`
                              : ''}
                          </span>
                        ))}
                      </td>
                      <td>
                        <span className={`t-badge ${p.isActive ? 'is-ok' : ''}`}>
                          {p.isActive ? tr('مفعّلة') : tr('موقوفة')}
                        </span>
                      </td>
                      {manage ? (
                        <td>
                          <div className="t-row">
                            <button
                              type="button"
                              className="t-btn t-btn-ghost t-btn-sm"
                              onClick={() => open(p)}
                            >
                              {tr('تعديل')}
                            </button>
                            <button
                              type="button"
                              className="t-btn t-btn-ghost t-btn-sm"
                              onClick={() => toggle(p)}
                            >
                              {p.isActive ? tr('إيقاف', undefined, 'action') : tr('تفعيل')}
                            </button>
                          </div>
                        </td>
                      ) : null}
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
          wide
          title={form.id ? tr('تعديل سياسة') : tr('سياسة جديدة')}
          onClose={() => setForm(null)}
          footer={
            <>
              <button type="button" className="t-btn t-btn-ghost" onClick={() => setForm(null)}>
                {tr('إلغاء')}
              </button>
              <button
                type="submit"
                form="policy-form"
                className="t-btn t-btn-primary"
                disabled={busy || invalid}
              >
                {tr('حفظ')}
              </button>
            </>
          }
        >
          <form id="policy-form" onSubmit={save} style={{ display: 'grid', gap: 12 }}>
            {formError ? <Alert tone="bad" title={formError} /> : null}
            <Field
              label={tr('اسم السياسة')}
              value={form.name}
              maxLength={120}
              onChange={(e) => setForm({ ...form, name: e.target.value })}
              required
            />
            <SelectField
              label={tr('نوع المستند')}
              value={form.docType}
              disabled={!!form.id}
              onChange={(e) => setForm({ ...form, docType: e.target.value })}
            >
              {(form.id ? docTypes.filter((d) => d.key === form.docType) : choices).map((d) => (
                <option key={d.key} value={d.key}>
                  {nameOf(d)}
                </option>
              ))}
            </SelectField>
            <div style={{ display: 'grid', gap: 12, gridTemplateColumns: '1fr 1fr' }}>
              <SelectField
                label={tr('شرط المبلغ')}
                value={form.amountOp}
                onChange={(e) => setForm({ ...form, amountOp: e.target.value as AmountOp })}
              >
                {(Object.keys(OPS) as AmountOp[]).map((o) => (
                  <option key={o} value={o}>
                    {tr(OPS[o])}
                  </option>
                ))}
              </SelectField>
              <Field
                label={tr('المبلغ')}
                hint={tr('اتركه فارغًا لتشمل كل المستندات')}
                inputMode="decimal"
                dir="ltr"
                value={form.amount}
                onChange={(e) => setForm({ ...form, amount: e.target.value })}
              />
            </div>
            <div style={{ display: 'grid', gap: 12, gridTemplateColumns: '1fr 1fr' }}>
              <Field
                label={tr('الأولوية')}
                type="number"
                min={0}
                max={10000}
                value={form.priority}
                onChange={(e) => setForm({ ...form, priority: e.target.value })}
              />
              <label className="t-check" style={{ alignSelf: 'end' }}>
                <input
                  type="checkbox"
                  checked={form.isActive}
                  onChange={(e) => setForm({ ...form, isActive: e.target.checked })}
                />
                {tr('مفعّلة')}
              </label>
            </div>
            <b>{tr('مراحل الاعتماد')}</b>
            {form.levels.map((l, i) => (
              <div
                key={i}
                style={{ display: 'grid', gap: 8, gridTemplateColumns: '110px 1fr 90px auto' }}
              >
                <select
                  className="t-select"
                  aria-label={tr('نوع المعتمد، المرحلة {n}', { n: i + 1 })}
                  value={l.approverType}
                  onChange={(e) => setLevel(i, { approverType: e.target.value as 'role' | 'user' })}
                >
                  <option value="role">{tr('دور')}</option>
                  <option value="user">{tr('مستخدم')}</option>
                </select>
                <select
                  className="t-select"
                  aria-label={tr('المعتمد، المرحلة {n}', { n: i + 1 })}
                  value={l.approverId}
                  onChange={(e) => setLevel(i, { approverId: e.target.value })}
                >
                  <option value="">{tr('اختر')}</option>
                  {l.approverType === 'role'
                    ? roles.map((r) => (
                        <option key={r.id} value={r.id}>
                          {nameOf(r)}
                        </option>
                      ))
                    : members.map((m) => (
                        <option key={m.userId} value={m.userId}>
                          {m.email}
                        </option>
                      ))}
                </select>
                <input
                  className="t-input t-num"
                  type="number"
                  min={1}
                  max={20}
                  aria-label={tr('عدد الموافقات، المرحلة {n}', { n: i + 1 })}
                  disabled={l.approverType === 'user'}
                  value={l.minApprovals}
                  onChange={(e) => setLevel(i, { minApprovals: Number(e.target.value) || 1 })}
                />
                {form.levels.length > 1 ? (
                  <button
                    type="button"
                    className="t-btn t-btn-icon t-btn-ghost"
                    aria-label={tr('حذف المرحلة {n}', { n: i + 1 })}
                    onClick={() =>
                      setForm({ ...form, levels: form.levels.filter((_, idx) => idx !== i) })
                    }
                  >
                    ×
                  </button>
                ) : (
                  <span />
                )}
              </div>
            ))}
            <div>
              <button
                type="button"
                className="t-btn t-btn-ghost t-btn-sm"
                disabled={form.levels.length >= 10}
                onClick={() =>
                  setForm({ ...form, levels: [...form.levels, newLevel(form.levels.length + 1)] })
                }
              >
                {tr('إضافة مرحلة')}
              </button>
            </div>
          </form>
        </Dialog>
      ) : null}
    </>
  );
}

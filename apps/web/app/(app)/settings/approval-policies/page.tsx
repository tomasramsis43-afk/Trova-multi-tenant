'use client';

import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Alert, Dialog, Empty, Field, Loading, SelectField } from '../../../../components/ui';
import { api } from '../../../../lib/api';
import { messageFor } from '../../../../lib/errors';
import { formatAmount } from '../../../../lib/format';
import { isValidAmount } from '../../../../lib/ledger';
import { can } from '../../../../lib/nav';
import { useSession } from '../../../../lib/session';
import type {
  ApprovalLevel,
  DocTypeDef,
  MemberView,
  PolicyCondition,
  PolicyView,
  RoleView,
} from '../../../../lib/types';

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

  const docName = (key: string) => docTypes.find((d) => d.key === key)?.nameAr ?? key;
  const approverName = (l: ApprovalLevel) =>
    l.approverType === 'role'
      ? (roles.find((r) => r.id === l.approverId)?.nameAr ?? '')
      : (members.find((m) => m.userId === l.approverId)?.email ?? '');

  function open(p: PolicyView | null) {
    setFormError(null);
    const a = p ? amountCondition(p.conditions) : undefined;
    setForm({
      id: p?.id ?? null,
      version: p?.version ?? 1,
      docType: p?.docType ?? docTypes[0]?.key ?? '',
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
          <h1>سياسات الموافقة</h1>
          <p className="t-muted">{policies ? `${policies.length} سياسات` : ' '}</p>
        </div>
        {manage && policies ? (
          <div className="t-row t-push">
            <button type="button" className="t-btn t-btn-primary" onClick={() => open(null)}>
              سياسة جديدة
            </button>
          </div>
        ) : null}
      </div>
      {error ? <Alert tone="bad" title={error} /> : null}
      <section className="t-panel">
        {!policies ? (
          <Loading />
        ) : policies.length === 0 ? (
          <Empty title="لا توجد سياسات. المستندات تُعتمد مباشرة" icon="info" />
        ) : (
          <div className="t-tablewrap">
            <table className="t-table">
              <thead>
                <tr>
                  <th>السياسة</th>
                  <th>المستند</th>
                  <th>الشرط</th>
                  <th>المراحل</th>
                  <th>الحالة</th>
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
                        <span className="t-sub t-num">الأولوية {p.priority}</span>
                      </td>
                      <td>{docName(p.docType)}</td>
                      <td className="t-num">
                        {a ? `المبلغ ${OPS[a.op]} ${formatAmount(a.value)}` : 'كل المستندات'}
                      </td>
                      <td>
                        {p.levels.map((l) => (
                          <span key={l.level} className="t-sub">
                            {l.level}. {approverName(l)}
                            {l.minApprovals > 1 ? ` (${l.minApprovals} موافقات)` : ''}
                          </span>
                        ))}
                      </td>
                      <td>
                        <span className={`t-badge ${p.isActive ? 'is-ok' : ''}`}>
                          {p.isActive ? 'مفعّلة' : 'موقوفة'}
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
                              تعديل
                            </button>
                            <button
                              type="button"
                              className="t-btn t-btn-ghost t-btn-sm"
                              onClick={() => toggle(p)}
                            >
                              {p.isActive ? 'إيقاف' : 'تفعيل'}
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
          title={form.id ? 'تعديل سياسة' : 'سياسة جديدة'}
          onClose={() => setForm(null)}
          footer={
            <>
              <button type="button" className="t-btn t-btn-ghost" onClick={() => setForm(null)}>
                إلغاء
              </button>
              <button
                type="submit"
                form="policy-form"
                className="t-btn t-btn-primary"
                disabled={busy || invalid}
              >
                حفظ
              </button>
            </>
          }
        >
          <form id="policy-form" onSubmit={save} style={{ display: 'grid', gap: 12 }}>
            {formError ? <Alert tone="bad" title={formError} /> : null}
            <Field
              label="اسم السياسة"
              value={form.name}
              maxLength={120}
              onChange={(e) => setForm({ ...form, name: e.target.value })}
              required
            />
            <SelectField
              label="نوع المستند"
              value={form.docType}
              disabled={!!form.id}
              onChange={(e) => setForm({ ...form, docType: e.target.value })}
            >
              {docTypes.map((d) => (
                <option key={d.key} value={d.key}>
                  {d.nameAr}
                </option>
              ))}
            </SelectField>
            <div style={{ display: 'grid', gap: 12, gridTemplateColumns: '1fr 1fr' }}>
              <SelectField
                label="شرط المبلغ"
                value={form.amountOp}
                onChange={(e) => setForm({ ...form, amountOp: e.target.value as AmountOp })}
              >
                {(Object.keys(OPS) as AmountOp[]).map((o) => (
                  <option key={o} value={o}>
                    {OPS[o]}
                  </option>
                ))}
              </SelectField>
              <Field
                label="المبلغ"
                hint="اتركه فارغًا لتشمل كل المستندات"
                inputMode="decimal"
                dir="ltr"
                value={form.amount}
                onChange={(e) => setForm({ ...form, amount: e.target.value })}
              />
            </div>
            <div style={{ display: 'grid', gap: 12, gridTemplateColumns: '1fr 1fr' }}>
              <Field
                label="الأولوية"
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
                مفعّلة
              </label>
            </div>
            <b>مراحل الاعتماد</b>
            {form.levels.map((l, i) => (
              <div
                key={i}
                style={{ display: 'grid', gap: 8, gridTemplateColumns: '110px 1fr 90px auto' }}
              >
                <select
                  className="t-select"
                  aria-label={`نوع المعتمد، المرحلة ${i + 1}`}
                  value={l.approverType}
                  onChange={(e) => setLevel(i, { approverType: e.target.value as 'role' | 'user' })}
                >
                  <option value="role">دور</option>
                  <option value="user">مستخدم</option>
                </select>
                <select
                  className="t-select"
                  aria-label={`المعتمد، المرحلة ${i + 1}`}
                  value={l.approverId}
                  onChange={(e) => setLevel(i, { approverId: e.target.value })}
                >
                  <option value="">اختر</option>
                  {l.approverType === 'role'
                    ? roles.map((r) => (
                        <option key={r.id} value={r.id}>
                          {r.nameAr}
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
                  aria-label={`عدد الموافقات، المرحلة ${i + 1}`}
                  disabled={l.approverType === 'user'}
                  value={l.minApprovals}
                  onChange={(e) => setLevel(i, { minApprovals: Number(e.target.value) || 1 })}
                />
                {form.levels.length > 1 ? (
                  <button
                    type="button"
                    className="t-btn t-btn-icon t-btn-ghost"
                    aria-label={`حذف المرحلة ${i + 1}`}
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
                إضافة مرحلة
              </button>
            </div>
          </form>
        </Dialog>
      ) : null}
    </>
  );
}

'use client';

import { useId, useState, type FormEvent } from 'react';
import { api } from '../../lib/api';
import { journeyOf } from '../../lib/journey';
import { can, canCompany } from '../../lib/nav';
import { useSession } from '../../lib/session';
import { PRICE } from '../sales/amounts';
import { fieldGrid, latin, Messages, useAction, useMoney } from '../sales/common';
import { customerLabel, CUSTOMERS, useSearchList, type Customer } from '../sales/data';
import { QuickCustomer } from '../journey/quick-customer';
import { Dialog, Field, SelectField } from '../ui';
import { PROJECTS, usePeople, type ProjectDetail } from './data';
import { tr } from '../../lib/i18n';

/** Creates a project, or edits one. */
export function ProjectDialog({
  project,
  onClose,
  onSaved,
}: {
  project?: ProjectDetail;
  onClose: () => void;
  onSaved: (id: string) => void;
}) {
  const { me, access } = useSession();
  const { currency } = useMoney();
  const { people, personName } = usePeople();
  const notesId = useId();
  const finance = can(access, 'projects.finance.view');
  const sells = access.modules.includes('sales') && can(access, 'sales.customers.view');
  const [form, setForm] = useState({
    name: project?.name ?? '',
    code: project?.code ?? '',
    customerId: project?.customer?.id ?? '',
    managerId: project ? (project.managerId ?? '') : me.user.id,
    startDate: project?.startDate ?? '',
    dueDate: project?.dueDate ?? '',
    contractValue: project?.contractValue ?? '',
    budget: project?.budget ?? '',
    hourlyCost: project?.hourlyCost ?? '',
    notes: project?.notes ?? '',
  });
  const { busy, error, run } = useAction();
  const set = (patch: Partial<typeof form>) => setForm((f) => ({ ...f, ...patch }));
  const badDates = Boolean(form.startDate && form.dueDate && form.dueDate < form.startDate);
  const amountOk = (v: string) => !v || PRICE.test(v);
  // It becomes the cost centre's code too, so it follows that code's rules.
  const codeOk = !form.code.trim() || /^[0-9A-Za-z.-]{1,20}$/.test(form.code.trim());
  const valid =
    Boolean(form.name.trim()) &&
    codeOk &&
    !badDates &&
    amountOk(form.contractValue) &&
    amountOk(form.budget) &&
    amountOk(form.hourlyCost);

  async function save(e: FormEvent) {
    e.preventDefault();
    if (!valid) return;
    const code = form.code.trim();
    // On an edit, only what changed: the manager or customer may have been disabled since.
    const managerChanged = !project || form.managerId !== (project.managerId ?? '');
    const customerChanged = form.customerId !== (project?.customer?.id ?? '');
    const body = {
      name: form.name.trim(),
      ...(code && code !== project?.code ? { code } : {}),
      ...(sells && customerChanged ? { customerId: form.customerId || null } : {}),
      ...(managerChanged ? { managerId: form.managerId || null } : {}),
      startDate: form.startDate || null,
      dueDate: form.dueDate || null,
      ...(finance
        ? {
            contractValue: form.contractValue || null,
            budget: form.budget || null,
            hourlyCost: form.hourlyCost || null,
          }
        : {}),
      notes: form.notes.trim() || null,
    };
    await run(async () => {
      const r = await api<{ id: string } | undefined>(
        project ? `${PROJECTS}/${project.id}` : PROJECTS,
        { method: project ? 'PATCH' : 'POST', body },
      );
      onSaved(project?.id ?? r!.id);
    });
  }

  const money = (key: 'contractValue' | 'budget' | 'hourlyCost', label: string) => (
    <Field
      label={`${label} (${currency})`}
      inputMode="decimal"
      dir="ltr"
      value={form[key]}
      error={amountOk(form[key]) ? null : tr('مبلغ غير صحيح')}
      onChange={(e) => set({ [key]: latin(e.target.value) })}
    />
  );

  return (
    <Dialog
      wide
      title={project ? tr('تعديل المشروع') : tr('مشروع جديد')}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="t-btn t-btn-ghost" onClick={onClose}>
            {tr('إلغاء')}
          </button>
          <button
            type="submit"
            form="project-form"
            className="t-btn t-btn-primary"
            disabled={busy || !valid}
          >
            {tr('حفظ')}
          </button>
        </>
      }
    >
      <Messages error={error} />
      <form id="project-form" onSubmit={save} style={{ display: 'grid', gap: 12 }}>
        <Field
          label={tr('اسم المشروع')}
          maxLength={200}
          required
          value={form.name}
          onChange={(e) => set({ name: e.target.value })}
        />
        <div style={fieldGrid}>
          {sells ? (
            <CustomerFields
              value={form.customerId}
              current={project?.customer ?? null}
              onChange={(customerId) => set({ customerId })}
              quick={
                journeyOf(access.company.sector) !== null &&
                canCompany(access, 'sales.customers.manage')
              }
            />
          ) : null}
          <SelectField
            label={tr('مدير المشروع')}
            value={form.managerId}
            onChange={(e) => set({ managerId: e.target.value })}
          >
            <option value="">{tr('بدون مدير')}</option>
            {form.managerId && !people.some((p) => p.userId === form.managerId) ? (
              <option value={form.managerId}>{personName(form.managerId)}</option>
            ) : null}
            {people.map((p) => (
              <option key={p.userId} value={p.userId}>
                {personName(p.userId)}
              </option>
            ))}
          </SelectField>
          <Field
            label={tr('تاريخ البداية')}
            type="date"
            value={form.startDate}
            onChange={(e) => set({ startDate: e.target.value })}
          />
          <Field
            label={tr('تاريخ التسليم')}
            type="date"
            value={form.dueDate}
            error={badDates ? tr('قبل تاريخ البداية') : null}
            onChange={(e) => set({ dueDate: e.target.value })}
          />
          {finance ? (
            <>
              {money('contractValue', tr('قيمة العقد'))}
              {money('budget', tr('موازنة التكلفة'))}
              {money('hourlyCost', tr('تكلفة الساعة'))}
            </>
          ) : null}
          <Field
            label={tr('الرمز (اختياري)')}
            placeholder={tr('يُعطى تلقائيًا')}
            dir="ltr"
            maxLength={20}
            value={form.code}
            error={codeOk ? null : tr('حروف إنجليزية وأرقام ونقطة وشرطة فقط')}
            onChange={(e) => set({ code: latin(e.target.value) })}
          />
        </div>
        <div className="t-field">
          <label className="t-label" htmlFor={notesId}>
            {tr('ملاحظات')}
          </label>
          <textarea
            id={notesId}
            className="t-textarea"
            maxLength={4000}
            value={form.notes}
            onChange={(e) => set({ notes: e.target.value })}
          />
        </div>
      </form>
    </Dialog>
  );
}

/** Search and pick, as the sales document editor does. */
export function CustomerFields({
  value,
  current,
  onChange,
  quick,
}: {
  value: string;
  current: { id: string; code: string; nameAr: string } | null;
  onChange: (id: string) => void;
  /** «عميل جديد» without leaving the project. */
  quick: boolean;
}) {
  const customers = useSearchList<Customer>(CUSTOMERS);
  const [adding, setAdding] = useState(false);
  const [added, setAdded] = useState<Customer | null>(null);
  const listed = customers.rows.filter((c) => c.isActive || c.id === value);
  if (added && !listed.some((c) => c.id === added.id)) listed.push(added);
  return (
    <>
      <Field
        label={tr('بحث عن عميل')}
        placeholder={tr('الرمز أو الاسم أو الجوال')}
        maxLength={100}
        onChange={(e) => void customers.search(e.target.value)}
      />
      <SelectField
        label={tr('العميل')}
        value={value}
        error={customers.error}
        onChange={(e) => onChange(e.target.value)}
      >
        <option value="">{tr('بدون عميل')}</option>
        {current && !listed.some((c) => c.id === current.id) ? (
          <option value={current.id}>
            {current.code} {current.nameAr}
          </option>
        ) : null}
        {listed.map((c) => (
          <option key={c.id} value={c.id}>
            {customerLabel(c)}
          </option>
        ))}
      </SelectField>
      {!quick ? null : (
        <div style={{ gridColumn: '1 / -1' }}>
          {adding ? (
            <QuickCustomer
              onCancel={() => setAdding(false)}
              onCreated={(c) => {
                setAdded(c);
                setAdding(false);
                onChange(c.id);
              }}
            />
          ) : (
            <button type="button" className="t-btn t-btn-secondary" onClick={() => setAdding(true)}>
              {tr('عميل جديد')}
            </button>
          )}
        </div>
      )}
    </>
  );
}

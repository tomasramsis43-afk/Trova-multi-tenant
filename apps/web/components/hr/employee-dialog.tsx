'use client';

import { useId, useState } from 'react';
import { api } from '../../lib/api';
import { today } from '../../lib/ledger';
import { useSession } from '../../lib/session';
import { DialogButtons, grid, useLoad } from '../purchases/common';
import { latin } from '../sales/common';
import { Alert, Dialog, Field, SelectField } from '../ui';
import { EMPLOYEES, useBranches, useSave, type Employee } from './data';
import { tr } from '../../lib/i18n';

interface CostCenter {
  id: string;
  code: string;
  nameAr: string;
  isActive: boolean;
}

/** Adds an employee, or edits one. */
export function EmployeeDialog({
  employee,
  onClose,
  onSaved,
}: {
  employee?: Employee;
  onClose: () => void;
  onSaved: (id: string) => void;
}) {
  const { access } = useSession();
  const { branches } = useBranches();
  const centers = useLoad(() =>
    api<CostCenter[]>('/v1/accounting/cost-centers').catch(() => [] as CostCenter[]),
  );
  const { busy, error, save } = useSave();
  const formId = useId();
  const notesId = useId();
  const e = employee;
  const [f, setF] = useState({
    code: e?.code ?? '',
    nameAr: e?.nameAr ?? '',
    nameEn: e?.nameEn ?? '',
    branchId: e?.branchId ?? '',
    costCenterId: e?.costCenterId ?? '',
    jobTitle: e?.jobTitle ?? '',
    department: e?.department ?? '',
    nationalId: e?.nationalId ?? '',
    nationality: e?.nationality ?? access.company.countryCode,
    birthDate: e?.birthDate ?? '',
    phone: e?.phone ?? '',
    email: e?.email ?? '',
    hireDate: e?.hireDate ?? today(),
    contractType: e?.contractType ?? ('open' as const),
    contractEnd: e?.contractEnd ?? '',
    annualLeaveDays: e?.annualLeaveDays?.toString() ?? '',
    openingLeaveDays: e && e.openingLeaveDays !== '0' ? e.openingLeaveDays : '',
    openingLeaveDate: e?.openingLeaveDate ?? '',
    notes: e?.notes ?? '',
  });
  const set = (patch: Partial<typeof f>) => setF((v) => ({ ...v, ...patch }));
  const branchId = f.branchId || (branches[0]?.id ?? '');
  const daysOk = /^(\d{1,3}(\.\d{1,2})?)?$/.test(f.openingLeaveDays);
  const yearlyOk = /^\d{0,3}$/.test(f.annualLeaveDays) && Number(f.annualLeaveDays || 0) <= 365;
  const countryOk = /^([A-Z]{2})?$/.test(f.nationality);
  // Leave owed on an unknown day cannot be added up.
  const openingOk = !Number(f.openingLeaveDays) || Boolean(f.openingLeaveDate);
  // Years of leave already taken elsewhere would count as owed, and a final settlement pays them.
  const oldHire =
    Boolean(f.hireDate) &&
    Date.now() - new Date(f.hireDate).getTime() > 365 * 86_400_000 &&
    !f.openingLeaveDate;
  const valid =
    Boolean(f.code.trim() && f.nameAr.trim() && branchId && f.hireDate) &&
    daysOk &&
    yearlyOk &&
    countryOk &&
    openingOk;

  const submit = () =>
    void save(async () => {
      const text = (v: string) => v.trim() || null;
      const body = {
        branchId,
        costCenterId: f.costCenterId || null,
        code: f.code.trim(),
        nameAr: f.nameAr.trim(),
        nameEn: text(f.nameEn),
        nationalId: text(f.nationalId),
        nationality: f.nationality || null,
        birthDate: f.birthDate || null,
        phone: text(f.phone),
        email: text(f.email),
        jobTitle: text(f.jobTitle),
        department: text(f.department),
        hireDate: f.hireDate,
        contractType: f.contractType,
        contractEnd: f.contractType === 'fixed' ? f.contractEnd || null : null,
        annualLeaveDays: f.annualLeaveDays ? Number(f.annualLeaveDays) : null,
        openingLeaveDays: f.openingLeaveDays || '0',
        openingLeaveDate: f.openingLeaveDate || null,
        notes: text(f.notes),
      };
      const r = await api<{ id: string }>(e ? `${EMPLOYEES}/${e.id}` : EMPLOYEES, {
        method: e ? 'PUT' : 'POST',
        body,
      });
      onSaved(r.id);
    });

  return (
    <Dialog
      wide
      title={e ? tr('تعديل بيانات الموظف') : tr('موظف جديد')}
      onClose={onClose}
      footer={<DialogButtons onClose={onClose} disabled={busy || !valid} onSave={submit} />}
    >
      {error ? <Alert tone="bad" title={error} /> : null}
      <form
        id={formId}
        style={{ display: 'grid', gap: 12 }}
        onSubmit={(ev) => {
          ev.preventDefault();
          if (valid && !busy) submit();
        }}
      >
        <div style={grid}>
          <Field
            label={tr('الاسم')}
            maxLength={200}
            required
            value={f.nameAr}
            onChange={(ev) => set({ nameAr: ev.target.value })}
          />
          <Field
            label={tr('رقم الموظف')}
            dir="ltr"
            maxLength={30}
            required
            value={f.code}
            onChange={(ev) => set({ code: latin(ev.target.value) })}
          />
          <Field
            label={tr('المسمى الوظيفي')}
            maxLength={100}
            value={f.jobTitle}
            onChange={(ev) => set({ jobTitle: ev.target.value })}
          />
          <Field
            label={tr('القسم')}
            maxLength={100}
            value={f.department}
            onChange={(ev) => set({ department: ev.target.value })}
          />
          <SelectField
            label={tr('الفرع')}
            value={branchId}
            onChange={(ev) => set({ branchId: ev.target.value })}
            error={branchId ? null : tr('تحتاج صلاحية عرض الفروع لاختيار الفرع')}
          >
            {branchId && !branches.some((b) => b.id === branchId) ? (
              <option value={branchId}>{tr('الفرع الحالي')}</option>
            ) : null}
            {branches.map((b) => (
              <option key={b.id} value={b.id}>
                {b.nameAr}
              </option>
            ))}
          </SelectField>
          {centers.data?.length || f.costCenterId ? (
            <SelectField
              label={tr('مركز التكلفة')}
              value={f.costCenterId}
              onChange={(ev) => set({ costCenterId: ev.target.value })}
            >
              <option value="">{tr('بدون')}</option>
              {f.costCenterId && !centers.data?.some((c) => c.id === f.costCenterId) ? (
                <option value={f.costCenterId}>{tr('المركز الحالي')}</option>
              ) : null}
              {centers.data
                ?.filter((c) => c.isActive || c.id === f.costCenterId)
                .map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.code} {c.nameAr}
                  </option>
                ))}
            </SelectField>
          ) : null}
          <Field
            label={tr('تاريخ التعيين')}
            type="date"
            required
            value={f.hireDate}
            onChange={(ev) => set({ hireDate: ev.target.value })}
          />
          <SelectField
            label={tr('نوع العقد')}
            value={f.contractType}
            onChange={(ev) => set({ contractType: ev.target.value as 'open' | 'fixed' })}
          >
            <option value="open">{tr('غير محدد المدة')}</option>
            <option value="fixed">{tr('محدد المدة')}</option>
          </SelectField>
          {f.contractType === 'fixed' ? (
            <Field
              label={tr('نهاية العقد')}
              type="date"
              value={f.contractEnd}
              onChange={(ev) => set({ contractEnd: ev.target.value })}
            />
          ) : null}
          <Field
            label={tr('رقم الهوية أو الإقامة')}
            dir="ltr"
            maxLength={30}
            value={f.nationalId}
            onChange={(ev) => set({ nationalId: latin(ev.target.value) })}
          />
          <Field
            label={tr('الجنسية (رمز من حرفين)')}
            dir="ltr"
            maxLength={2}
            placeholder="SA"
            value={f.nationality}
            error={countryOk ? null : tr('اكتب رمز الدولة مثل SA أو EG')}
            onChange={(ev) => set({ nationality: ev.target.value.toUpperCase() })}
          />
          <Field
            label={tr('تاريخ الميلاد')}
            type="date"
            value={f.birthDate}
            onChange={(ev) => set({ birthDate: ev.target.value })}
          />
          <Field
            label={tr('الجوال')}
            dir="ltr"
            maxLength={40}
            value={f.phone}
            onChange={(ev) => set({ phone: latin(ev.target.value) })}
          />
          <Field
            label={tr('البريد الإلكتروني')}
            type="email"
            dir="ltr"
            maxLength={254}
            value={f.email}
            onChange={(ev) => set({ email: ev.target.value })}
          />
          <Field
            label={tr('الاسم بالإنجليزية')}
            dir="ltr"
            maxLength={200}
            value={f.nameEn}
            onChange={(ev) => set({ nameEn: ev.target.value })}
          />
        </div>
        <h3 style={{ margin: 0, fontSize: 15 }}>{tr('الإجازة السنوية')}</h3>
        {oldHire ? (
          <Alert tone="warn" title={tr('حدد رصيد الإجازات السابق وتاريخه.')}>
            {tr(
              'بدونهما يُحسب كل ما استحقه الموظف منذ التعيين رصيدًا متبقيًا، ويُصرف في التصفية النهائية.',
            )}
          </Alert>
        ) : null}
        <div style={grid}>
          <Field
            label={tr('أيام الإجازة في السنة')}
            inputMode="numeric"
            dir="ltr"
            value={f.annualLeaveDays}
            hint={tr('اتركها فارغة ليُحسب الحد النظامي حسب مدة الخدمة.')}
            error={yearlyOk ? null : tr('عدد أيام غير صحيح')}
            onChange={(ev) => set({ annualLeaveDays: latin(ev.target.value) })}
          />
          <Field
            label={tr('رصيد إجازات سابق')}
            inputMode="decimal"
            dir="ltr"
            value={f.openingLeaveDays}
            hint={tr('لمن عمل قبل استخدام البرنامج.')}
            error={daysOk ? null : tr('عدد أيام غير صحيح')}
            onChange={(ev) => set({ openingLeaveDays: latin(ev.target.value) })}
          />
          <Field
            label={tr('الرصيد حتى تاريخ')}
            type="date"
            value={f.openingLeaveDate}
            hint={tr('يبدأ حساب الاستحقاق من اليوم التالي.')}
            error={openingOk ? null : tr('حدد تاريخ الرصيد السابق')}
            onChange={(ev) => set({ openingLeaveDate: ev.target.value })}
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
            value={f.notes}
            onChange={(ev) => set({ notes: ev.target.value })}
          />
        </div>
      </form>
    </Dialog>
  );
}

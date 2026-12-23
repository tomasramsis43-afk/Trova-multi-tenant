'use client';

import { useState } from 'react';
import { api } from '../../lib/api';
import { formatDate } from '../../lib/format';
import { SLIP_WARNING } from '../../lib/messages/hr';
import { useSession } from '../../lib/session';
import { DialogButtons, exact, grid } from '../purchases/common';
import { latin, qtyText, useMoney } from '../sales/common';
import { Alert, Dialog, Field, SelectField } from '../ui';
import { ITEM, RUNS, UNIT, useSave, type Run, type Slip, type SlipItem } from './data';

const zero = (v: string) => (Number(v) ? v : '');

export function SlipItems({ slip }: { slip: Slip }) {
  const { money } = useMoney();
  const side = (s: SlipItem['side']) => slip.items.filter((i) => i.side === s);
  const rows = (items: SlipItem[]) =>
    items.map((i, n) => (
      <tr key={n}>
        <td>
          {ITEM[i.kind] ?? i.kind}
          {i.quantity ? ` (${qtyText(i.quantity)} ${UNIT[i.kind] ?? ''})` : ''}
        </td>
        <td className="n t-num">{money(i.amount)}</td>
      </tr>
    ));
  const total = (label: string, amount: string) => (
    <tr>
      <td>
        <b>{label}</b>
      </td>
      <td className="n t-num">
        <b>{money(amount)}</b>
      </td>
    </tr>
  );
  return (
    <div className="t-tablewrap">
      <table className="t-table">
        <tbody>
          {rows(side('earning'))}
          {total('إجمالي المستحقات', slip.gross)}
          {rows(side('deduction'))}
          {total('إجمالي الخصومات', slip.deductions)}
          {total('الصافي', slip.net)}
          {rows(side('employer'))}
        </tbody>
      </table>
    </div>
  );
}

/** One person's figures; on a draft, also what is typed in for the month. */
export function SlipDialog({
  run,
  slip,
  editable,
  onClose,
  onSaved,
  onRemove,
  onPrint,
}: {
  run: Run;
  slip: Slip;
  editable: boolean;
  onClose: () => void;
  onSaved: () => void;
  onRemove?: () => void;
  onPrint: () => void;
}) {
  const { access } = useSession();
  const { currency } = useMoney();
  const egypt = access.company.countryCode === 'EG';
  const settling = run.kind === 'settlement';
  const { busy, error, save } = useSave();
  const [f, setF] = useState({
    absenceDays: zero(slip.absenceDays),
    overtimeHours: zero(slip.overtimeHours),
    nightHours: zero(slip.nightHours),
    bonus: zero(slip.bonus),
    penalty: zero(slip.penalty),
    insuranceDue: slip.insuranceDue === null ? '' : slip.insuranceDue ? 'yes' : 'no',
    endOfService: slip.endOfService ?? '',
    leaveDays: slip.leaveDays ?? '',
    note: slip.note ?? '',
  });
  const set = (patch: Partial<typeof f>) => setF((v) => ({ ...v, ...patch }));
  const amount = (v: string) => !v || exact(v, currency);
  const count = (v: string, max: number) =>
    /^(\d{1,4}(\.\d{1,2})?)?$/.test(v) && Number(v || 0) <= max;
  const ok = {
    absenceDays: count(f.absenceDays, 31),
    overtimeHours: count(f.overtimeHours, 999),
    nightHours: count(f.nightHours, 999),
    bonus: amount(f.bonus),
    penalty: amount(f.penalty),
    endOfService: amount(f.endOfService),
    leaveDays: count(f.leaveDays, 9999),
  };
  const valid = Object.values(ok).every(Boolean);
  const number = (
    key: keyof typeof ok,
    label: string,
    more: { hint?: string; placeholder?: string } = {},
  ) => (
    <Field
      label={label}
      inputMode="decimal"
      dir="ltr"
      value={f[key]}
      error={ok[key] ? null : 'قيمة غير صحيحة'}
      onChange={(e) => set({ [key]: latin(e.target.value) })}
      {...more}
    />
  );

  const submit = () =>
    void save(async () => {
      await api(`${RUNS}/${run.id}/slips/${slip.id}`, {
        method: 'PATCH',
        body: {
          absenceDays: f.absenceDays || '0',
          overtimeHours: f.overtimeHours || '0',
          nightHours: f.nightHours || '0',
          bonus: f.bonus || '0',
          penalty: f.penalty || '0',
          note: f.note.trim() || null,
          insuranceDue: f.insuranceDue === '' ? null : f.insuranceDue === 'yes',
          ...(settling
            ? { endOfService: f.endOfService || null, leaveDays: f.leaveDays || null }
            : {}),
        },
      });
      onSaved();
    });

  return (
    <Dialog
      wide
      title={slip.employee.nameAr}
      onClose={onClose}
      footer={
        editable ? (
          <DialogButtons
            onClose={onClose}
            onSave={submit}
            disabled={busy || !valid}
            label="حفظ وإعادة الحساب"
          />
        ) : (
          <button type="button" className="t-btn t-btn-ghost" onClick={onClose}>
            إغلاق
          </button>
        )
      }
    >
      {error ? <Alert tone="bad" title={error} /> : null}
      {slip.warnings.map((w) => (
        <Alert key={w} tone="warn" title={SLIP_WARNING[w] ?? w} />
      ))}
      {slip.employee.endDate ? (
        <p className="t-muted">
          من {formatDate(slip.employee.hireDate)} إلى {formatDate(slip.employee.endDate)}
        </p>
      ) : null}
      {editable ? (
        <div style={grid}>
          {number('absenceDays', 'أيام الغياب بدون أجر')}
          {number('overtimeHours', egypt ? 'ساعات إضافية نهارية' : 'ساعات إضافية')}
          {egypt ? number('nightHours', 'ساعات إضافية ليلية') : null}
          {number('bonus', `مكافأة (${currency})`)}
          {number('penalty', `جزاءات (${currency})`)}
          {settling
            ? number('endOfService', `مكافأة نهاية الخدمة (${currency})`, {
                hint: 'فارغة: تُحسب حسب النظام.',
              })
            : null}
          {settling
            ? number('leaveDays', 'أيام إجازة تُصرف نقدًا', { hint: 'فارغة: كل الرصيد.' })
            : null}
          <SelectField
            label="تأمينات هذا الشهر"
            value={f.insuranceDue}
            onChange={(e) => set({ insuranceDue: e.target.value })}
          >
            <option value="">حسب القاعدة</option>
            <option value="yes">تُحسب</option>
            <option value="no">لا تُحسب</option>
          </SelectField>
          <Field
            label="ملاحظة على القسيمة"
            maxLength={500}
            value={f.note}
            onChange={(e) => set({ note: e.target.value })}
          />
        </div>
      ) : slip.note ? (
        <p style={{ whiteSpace: 'pre-wrap' }}>{slip.note}</p>
      ) : null}
      <SlipItems slip={slip} />
      <div className="t-row">
        <button type="button" className="t-btn t-btn-secondary t-btn-sm" onClick={onPrint}>
          طباعة القسيمة
        </button>
        {onRemove ? (
          <button type="button" className="t-btn t-btn-ghost t-btn-sm" onClick={onRemove}>
            إزالة من المسير
          </button>
        ) : null}
      </div>
    </Dialog>
  );
}

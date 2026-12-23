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
import { tr } from '../../lib/i18n';

const zero = (v: string) => (Number(v) ? v : '');

const unitText = (unit: string | undefined) => (unit ? tr(unit, undefined, 'unit') : '');

export function SlipItems({ slip }: { slip: Slip }) {
  const { money } = useMoney();
  const side = (s: SlipItem['side']) => slip.items.filter((i) => i.side === s);
  const rows = (items: SlipItem[]) =>
    items.map((i, n) => (
      <tr key={n}>
        <td>
          {tr(ITEM[i.kind] ?? i.kind)}
          {i.quantity ? ` (${qtyText(i.quantity)} ${unitText(UNIT[i.kind])})` : ''}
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
          {total(tr('إجمالي المستحقات'), slip.gross)}
          {rows(side('deduction'))}
          {total(tr('إجمالي الخصومات'), slip.deductions)}
          {total(tr('الصافي'), slip.net)}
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
      error={ok[key] ? null : tr('قيمة غير صحيحة')}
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
            label={tr('حفظ وإعادة الحساب')}
          />
        ) : (
          <button type="button" className="t-btn t-btn-ghost" onClick={onClose}>
            {tr('إغلاق')}
          </button>
        )
      }
    >
      {error ? <Alert tone="bad" title={error} /> : null}
      {slip.warnings.map((w) => (
        <Alert key={w} tone="warn" title={tr(SLIP_WARNING[w] ?? w)} />
      ))}
      {slip.employee.endDate ? (
        <p className="t-muted">
          {tr('من {from} إلى {to}', {
            from: formatDate(slip.employee.hireDate),
            to: formatDate(slip.employee.endDate),
          })}
        </p>
      ) : null}
      {editable ? (
        <div style={grid}>
          {number('absenceDays', tr('أيام الغياب بدون أجر'))}
          {number('overtimeHours', egypt ? tr('ساعات إضافية نهارية') : tr('ساعات إضافية'))}
          {egypt ? number('nightHours', tr('ساعات إضافية ليلية')) : null}
          {number('bonus', tr('مكافأة ({currency})', { currency }))}
          {number('penalty', tr('جزاءات ({currency})', { currency }))}
          {settling
            ? number('endOfService', tr('مكافأة نهاية الخدمة ({currency})', { currency }), {
                hint: tr('فارغة: تُحسب حسب النظام.'),
              })
            : null}
          {settling
            ? number('leaveDays', tr('أيام إجازة تُصرف نقدًا'), { hint: tr('فارغة: كل الرصيد.') })
            : null}
          <SelectField
            label={tr('تأمينات هذا الشهر')}
            value={f.insuranceDue}
            onChange={(e) => set({ insuranceDue: e.target.value })}
          >
            <option value="">{tr('حسب القاعدة')}</option>
            <option value="yes">{tr('تُحسب')}</option>
            <option value="no">{tr('لا تُحسب')}</option>
          </SelectField>
          <Field
            label={tr('ملاحظة على القسيمة')}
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
          {tr('طباعة القسيمة')}
        </button>
        {onRemove ? (
          <button type="button" className="t-btn t-btn-ghost t-btn-sm" onClick={onRemove}>
            {tr('إزالة من المسير')}
          </button>
        ) : null}
      </div>
    </Dialog>
  );
}

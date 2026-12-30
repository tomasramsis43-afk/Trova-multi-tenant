'use client';

import { useState } from 'react';
import { api } from '../../lib/api';
import { tr } from '../../lib/i18n';
import { today } from '../../lib/ledger';
import { useSession } from '../../lib/session';
import { canCompany } from '../../lib/nav';
import { latin } from '../inventory/common';
import { DialogButtons } from '../purchases/common';
import { Alert, Dialog, Field, SelectField } from '../ui';
import { SCHOOL, words, type GroupDetail, type GroupRow, type Options } from './data';
import { useSave } from './dialogs';

/** Moves the class's students to next year's class in one step. */
export function PromoteDialog({
  group,
  groups,
  options,
  onClose,
  onSaved,
}: {
  group: GroupDetail;
  groups: GroupRow[];
  options: Options;
  onClose: () => void;
  onSaved: () => void;
}) {
  const { access } = useSession();
  const w = words(access.company.sector);
  const inside = group.enrollments.filter((e) => e.status === 'active');
  const [left, setLeft] = useState<Set<string>>(new Set());
  const [target, setTarget] = useState('');
  const [count, setCount] = useState('1');
  const [frequency, setFrequency] = useState(1);
  const [firstDue, setFirst] = useState(today());
  const [taxCodeId, setTax] = useState(options.taxCodes[0]?.id ?? '');
  const manage = canCompany(access, 'school.students.manage');
  const [close, setClose] = useState(manage);
  const { busy, error, save } = useSave(onSaved);
  const chosen = inside.filter((e) => !left.has(e.studentId)).map((e) => e.studentId);
  const parts = latin(count);
  const valid =
    target !== '' &&
    chosen.length > 0 &&
    /^([1-9]\d{0,2})$/.test(parts) &&
    firstDue >= today() &&
    taxCodeId !== '';

  return (
    <Dialog
      title={tr('الترقية للسنة الجديدة')}
      onClose={onClose}
      footer={
        <DialogButtons
          onClose={onClose}
          label={tr('ترقية')}
          disabled={busy || !valid}
          onSave={() =>
            void save(() =>
              api(`${SCHOOL}/groups/${group.id}/promote`, {
                method: 'POST',
                body: {
                  targetGroupId: target,
                  studentIds: chosen,
                  count: Number(parts),
                  frequencyMonths: frequency,
                  firstDue,
                  taxCodeId,
                  closeSource: close,
                },
              }),
            )
          }
        />
      }
    >
      {error ? <Alert tone="bad" title={error} /> : null}
      <p>{tr('تُطبَّق رسوم الجديد وخصم الإخوة على كل منهم، وتبقى المستحقات السابقة كما هي.')}</p>
      <SelectField
        label={tr('الانتقال إلى')}
        value={target}
        onChange={(e) => setTarget(e.target.value)}
      >
        <option value="">{tr('اختر')}</option>
        {groups
          .filter((g) => g.id !== group.id && g.isActive && g.branchId === group.branchId)
          .map((g) => (
            <option key={g.id} value={g.id}>
              {g.name}
            </option>
          ))}
      </SelectField>
      <fieldset>
        <legend>{tr(w.students)}</legend>
        {inside.map((e) => (
          <label className="t-check" key={e.studentId}>
            <input
              type="checkbox"
              checked={!left.has(e.studentId)}
              onChange={(ev) => {
                const next = new Set(left);
                if (ev.target.checked) next.delete(e.studentId);
                else next.add(e.studentId);
                setLeft(next);
              }}
            />
            {e.student}
          </label>
        ))}
      </fieldset>
      <Field
        label={tr('عدد الأقساط')}
        inputMode="numeric"
        value={count}
        onChange={(e) => setCount(e.target.value)}
      />
      <SelectField
        label={tr('كل')}
        value={String(frequency)}
        onChange={(e) => setFrequency(Number(e.target.value))}
      >
        <option value="1">{tr('شهر')}</option>
        <option value="3">{tr('3 أشهر')}</option>
        <option value="6">{tr('6 أشهر')}</option>
        <option value="12">{tr('سنة')}</option>
      </SelectField>
      <Field
        label={tr('تاريخ أول قسط')}
        type="date"
        min={today()}
        value={firstDue}
        onChange={(e) => setFirst(e.target.value)}
      />
      <SelectField label={tr('الضريبة')} value={taxCodeId} onChange={(e) => setTax(e.target.value)}>
        {options.taxCodes.map((t) => (
          <option key={t.id} value={t.id}>
            {t.nameAr}
          </option>
        ))}
      </SelectField>
      {manage ? (
        <label className="t-check">
          <input type="checkbox" checked={close} onChange={(e) => setClose(e.target.checked)} />
          {tr('إيقاف القديم بعد الترقية')}
        </label>
      ) : null}
    </Dialog>
  );
}

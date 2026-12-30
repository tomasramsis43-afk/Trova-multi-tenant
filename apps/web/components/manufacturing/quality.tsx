'use client';

import { compare } from '@trova/money';
import { useState } from 'react';
import { api } from '../../lib/api';
import { formatDate } from '../../lib/format';
import { tr } from '../../lib/i18n';
import { MANUFACTURING_ERRORS } from '../../lib/messages/manufacturing';
import { latin } from '../inventory/common';
import { DialogButtons, grid, isQty, Pending, useLoad } from '../purchases/common';
import { Alert, Dialog, Empty, Field, SelectField } from '../ui';
import { FailureAlert, MFG, qty, useMfgSave, type ItemRef } from './data';

const PATH = `${MFG}/quality`;

type Stage = 'receipt' | 'production';
interface Check {
  name: string;
  kind: 'pass' | 'measure';
  min?: string;
  max?: string;
  unit?: string;
}
interface Result extends Check {
  value: string | null;
  passed: boolean;
}
interface PlanRow {
  itemId: string;
  item: ItemRef;
  stage: Stage;
  isActive: boolean;
  checks: Check[];
}
interface WaitingRow {
  stage: Stage;
  receiptId?: string;
  orderId?: string;
  orderLineId?: string;
  lotCode?: string;
  date: string;
  reference: string | null;
  supplier?: string;
  qty: string;
  item: ItemRef;
  checks: Check[];
}
interface InspectionRow {
  id: string;
  stage: Stage;
  date: string;
  item: ItemRef;
  lotCode: string;
  reference: string | null;
  inspectedQty: string;
  acceptedQty: string;
  rejectedQty: string;
  results: Result[];
  note: string | null;
  superseded: boolean;
}

const STAGE: Record<Stage, string> = { receipt: 'عند الاستلام', production: 'عند الإنتاج' };

const NUMBER = /^-?\d{1,10}(\.\d{1,4})?$/;

/** "من 10 إلى 14 %" for a measured check. */
function limits(c: Check): string {
  if (c.kind === 'pass') return '';
  const unit = c.unit ? ` ${c.unit}` : '';
  if (c.min !== undefined && c.max !== undefined) {
    return tr('من {min} إلى {max}', { min: c.min, max: c.max }) + unit;
  }
  if (c.min !== undefined) return tr('لا يقل عن {min}', { min: c.min }) + unit;
  return tr('لا يزيد على {max}', { max: c.max! }) + unit;
}

export function Waiting({ manage }: { manage: boolean }) {
  const list = useLoad(
    () => api<WaitingRow[]>(`${PATH}/waiting`),
    'quality-waiting',
    MANUFACTURING_ERRORS,
  );
  const [open, setOpen] = useState<WaitingRow | null>(null);
  if (!list.data) return <Pending error={list.error} retry={list.reload} />;
  if (!list.data.length) {
    return (
      <Empty title={tr('لا يوجد ما ينتظر الفحص')} icon="info">
        {tr('تظهر هنا سندات الاستلام وأوامر الإنتاج للأصناف التي لها نموذج فحص.')}
      </Empty>
    );
  }
  return (
    <section className="t-panel">
      {list.data.map((r) => (
        <div
          key={`${r.stage}:${r.receiptId ?? r.orderId}:${r.orderLineId ?? ''}:${r.lotCode ?? ''}`}
          className="t-row"
        >
          <b>{r.item.nameAr}</b>
          <span className="t-muted">
            {tr(STAGE[r.stage])}
            {r.reference ? ` · ${r.reference}` : ''}
            {r.supplier ? ` · ${r.supplier}` : ''}
            {r.lotCode ? ` · ${r.lotCode}` : ''}
            {` · ${formatDate(r.date)}`}
          </span>
          <span className="t-num">
            {qty(r.qty)} {r.item.baseUnit}
          </span>
          {manage ? (
            <button
              type="button"
              className="t-btn t-btn-primary t-btn-sm t-push"
              onClick={() => setOpen(r)}
            >
              {tr('فحص')}
            </button>
          ) : null}
        </div>
      ))}
      {open ? (
        <InspectDialog
          row={open}
          onClose={() => setOpen(null)}
          onSaved={() => {
            setOpen(null);
            list.reload();
          }}
        />
      ) : null}
    </section>
  );
}

function InspectDialog({
  row,
  onClose,
  onSaved,
}: {
  row: WaitingRow;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [inspected, setInspected] = useState(row.qty);
  const [accepted, setAccepted] = useState(row.qty);
  const [answers, setAnswers] = useState(() => row.checks.map(() => ({ passed: '', value: '' })));
  const [note, setNote] = useState('');
  const { busy, failure, save } = useMfgSave();
  const answer = (i: number, patch: Partial<(typeof answers)[number]>) =>
    setAnswers((all) => all.map((a, x) => (x === i ? { ...a, ...patch } : a)));

  const acceptedQty = latin(accepted);
  const inspectedQty = latin(inspected);
  const valid =
    isQty(inspectedQty) &&
    isQty(acceptedQty) &&
    compare(acceptedQty, inspectedQty) <= 0 &&
    row.checks.every((c, i) =>
      c.kind === 'pass' ? answers[i]!.passed !== '' : NUMBER.test(latin(answers[i]!.value)),
    );

  return (
    <Dialog
      wide
      title={tr('فحص {name}', { name: row.item.nameAr })}
      onClose={onClose}
      footer={
        <DialogButtons
          onClose={onClose}
          disabled={busy || !valid}
          label={tr('تسجيل الفحص')}
          onSave={() =>
            void save(async () => {
              await api(`${PATH}/inspections`, {
                method: 'POST',
                body: {
                  stage: row.stage,
                  receiptId: row.receiptId,
                  orderLineId: row.orderLineId,
                  lotCode: row.lotCode || undefined,
                  orderId: row.orderId,
                  inspectedQty,
                  acceptedQty,
                  note: note.trim() || undefined,
                  answers: row.checks.map((c, i) =>
                    c.kind === 'pass'
                      ? { name: c.name, passed: answers[i]!.passed === 'yes' }
                      : { name: c.name, value: latin(answers[i]!.value) },
                  ),
                },
              });
              onSaved();
            })
          }
        />
      }
    >
      <FailureAlert failure={failure} />
      <Alert tone="info">
        {row.stage === 'receipt'
          ? tr('تدخل المخزون الكمية المقبولة فقط، ويُعدَّل سند الاستلام بها.')
          : tr('يُسمح بإنتاج الكمية المقبولة فقط، وسجّل المرفوض في التالف.')}
      </Alert>
      <div style={grid}>
        <Field
          label={tr('الكمية المفحوصة')}
          inputMode="decimal"
          dir="ltr"
          value={inspected}
          readOnly={row.stage === 'receipt'}
          onChange={(e) => setInspected(latin(e.target.value))}
        />
        <Field
          label={tr('الكمية المقبولة')}
          inputMode="decimal"
          dir="ltr"
          value={accepted}
          onChange={(e) => setAccepted(latin(e.target.value))}
        />
        {row.checks.map((c, i) =>
          c.kind === 'pass' ? (
            <SelectField
              key={c.name}
              label={c.name}
              value={answers[i]!.passed}
              onChange={(e) => answer(i, { passed: e.target.value })}
            >
              <option value="">{tr('اختر النتيجة')}</option>
              <option value="yes">{tr('مطابق')}</option>
              <option value="no">{tr('غير مطابق')}</option>
            </SelectField>
          ) : (
            <Field
              key={c.name}
              label={`${c.name} (${limits(c)})`}
              inputMode="decimal"
              dir="ltr"
              value={answers[i]!.value}
              onChange={(e) => answer(i, { value: latin(e.target.value) })}
            />
          ),
        )}
        <Field
          label={tr('ملاحظات')}
          maxLength={500}
          value={note}
          onChange={(e) => setNote(e.target.value)}
        />
      </div>
    </Dialog>
  );
}

export function InspectionLog() {
  const list = useLoad(
    () => api<InspectionRow[]>(`${PATH}/inspections`),
    'quality-log',
    MANUFACTURING_ERRORS,
  );
  if (!list.data) return <Pending error={list.error} retry={list.reload} />;
  if (!list.data.length) return <Empty title={tr('لا توجد فحوص مسجلة')} icon="info" />;
  return (
    <section className="t-panel">
      {list.data.map((r) => (
        <details key={r.id} className="t-row" style={{ display: 'block' }}>
          <summary>
            <b>{r.item.nameAr}</b>{' '}
            <span className="t-muted">
              {formatDate(r.date)} · {tr(STAGE[r.stage])}
              {r.reference ? ` · ${r.reference}` : ''}
              {r.lotCode ? ` · ${r.lotCode}` : ''}
              {r.superseded ? ` · ${tr('أُعيد تسجيله')}` : ''}
            </span>{' '}
            <span className="t-num">
              {tr('مقبول {accepted} من {inspected}', {
                accepted: qty(r.acceptedQty),
                inspected: qty(r.inspectedQty),
              })}
            </span>
          </summary>
          <ul>
            {r.results.map((c) => (
              <li key={c.name}>
                {c.name}: {c.value ?? ''} {c.passed ? tr('مطابق') : tr('غير مطابق')}
              </li>
            ))}
          </ul>
          {r.note ? <p className="t-muted">{r.note}</p> : null}
        </details>
      ))}
    </section>
  );
}

export function Plans({ manage }: { manage: boolean }) {
  const list = useLoad(
    () => api<PlanRow[]>(`${PATH}/plans`),
    'quality-plans',
    MANUFACTURING_ERRORS,
  );
  const [edit, setEdit] = useState<PlanRow | 'new' | null>(null);
  if (!list.data) return <Pending error={list.error} retry={list.reload} />;
  return (
    <>
      {manage ? (
        <div className="t-row">
          <button type="button" className="t-btn t-btn-primary" onClick={() => setEdit('new')}>
            {tr('نموذج فحص جديد')}
          </button>
        </div>
      ) : null}
      {!list.data.length ? (
        <Empty title={tr('لا توجد نماذج فحص')} icon="info">
          {tr('حدّد معايير الفحص لصنف عند استلامه أو إنتاجه، فلا يدخل المخزون قبل فحصه.')}
        </Empty>
      ) : (
        <section className="t-panel">
          {list.data.map((p) => (
            <div key={`${p.itemId}:${p.stage}`} className="t-row">
              <b>{p.item.nameAr}</b>
              <span className="t-muted">
                {tr(STAGE[p.stage])} · {tr('{count} معايير', { count: p.checks.length })}
                {p.isActive ? '' : ` · ${tr('موقوف')}`}
              </span>
              {manage ? (
                <button
                  type="button"
                  className="t-btn t-btn-ghost t-btn-sm t-push"
                  onClick={() => setEdit(p)}
                >
                  {tr('تعديل')}
                </button>
              ) : null}
            </div>
          ))}
        </section>
      )}
      {edit ? (
        <PlanDialog
          plan={edit === 'new' ? undefined : edit}
          onClose={() => setEdit(null)}
          onSaved={() => {
            setEdit(null);
            list.reload();
          }}
        />
      ) : null}
    </>
  );
}

interface CheckForm {
  name: string;
  kind: 'pass' | 'measure';
  min: string;
  max: string;
  unit: string;
}

const EMPTY: CheckForm = { name: '', kind: 'pass', min: '', max: '', unit: '' };

function PlanDialog({
  plan,
  onClose,
  onSaved,
}: {
  plan?: PlanRow;
  onClose: () => void;
  onSaved: () => void;
}) {
  const items = useLoad(
    () => (plan ? Promise.resolve([]) : api<ItemRef[]>(`${PATH}/items`)),
    'quality-items',
    MANUFACTURING_ERRORS,
  );
  const [itemId, setItemId] = useState(plan?.itemId ?? '');
  const [stage, setStage] = useState<Stage>(plan?.stage ?? 'receipt');
  const [isActive, setActive] = useState(plan?.isActive ?? true);
  const [checks, setChecks] = useState<CheckForm[]>(
    plan?.checks.map((c) => ({
      name: c.name,
      kind: c.kind,
      min: c.min ?? '',
      max: c.max ?? '',
      unit: c.unit ?? '',
    })) ?? [EMPTY],
  );
  const { busy, failure, save } = useMfgSave();
  const set = (i: number, patch: Partial<CheckForm>) =>
    setChecks((all) => all.map((c, x) => (x === i ? { ...c, ...patch } : c)));

  const limit = (v: string) => v === '' || NUMBER.test(latin(v));
  const valid =
    Boolean(itemId) &&
    checks.length > 0 &&
    checks.every(
      (c) =>
        c.name.trim() && (c.kind === 'pass' || ((c.min || c.max) && limit(c.min) && limit(c.max))),
    );

  return (
    <Dialog
      wide
      title={plan ? tr('تعديل نموذج الفحص') : tr('نموذج فحص جديد')}
      onClose={onClose}
      footer={
        <DialogButtons
          onClose={onClose}
          disabled={busy || !valid}
          label={tr('حفظ')}
          onSave={() =>
            void save(async () => {
              await api(`${PATH}/plans/${itemId}/${stage}`, {
                method: 'PUT',
                body: {
                  isActive,
                  checks: checks.map((c) => ({
                    name: c.name.trim(),
                    kind: c.kind,
                    ...(c.kind === 'measure'
                      ? {
                          min: c.min ? latin(c.min) : undefined,
                          max: c.max ? latin(c.max) : undefined,
                          unit: c.unit.trim() || undefined,
                        }
                      : {}),
                  })),
                },
              });
              onSaved();
            })
          }
        />
      }
    >
      <FailureAlert failure={failure} />
      <div style={grid}>
        {plan ? (
          <Field label={tr('الصنف')} value={plan.item.nameAr} readOnly />
        ) : (
          <SelectField
            label={tr('الصنف')}
            value={itemId}
            onChange={(e) => setItemId(e.target.value)}
          >
            <option value="">{tr('اختر صنفًا')}</option>
            {(items.data ?? []).map((i) => (
              <option key={i.id} value={i.id}>
                {i.sku} {i.nameAr}
              </option>
            ))}
          </SelectField>
        )}
        <SelectField
          label={tr('مرحلة الفحص')}
          value={stage}
          disabled={Boolean(plan)}
          onChange={(e) => setStage(e.target.value as Stage)}
        >
          <option value="receipt">{tr(STAGE.receipt)}</option>
          <option value="production">{tr(STAGE.production)}</option>
        </SelectField>
      </div>
      {checks.map((c, i) => (
        <div key={i} style={grid}>
          <Field
            label={tr('معيار الفحص')}
            maxLength={120}
            value={c.name}
            onChange={(e) => set(i, { name: e.target.value })}
          />
          <SelectField
            label={tr('نوع المعيار')}
            value={c.kind}
            onChange={(e) => set(i, { kind: e.target.value as CheckForm['kind'] })}
          >
            <option value="pass">{tr('مطابق أو غير مطابق')}</option>
            <option value="measure">{tr('قياس بحدود')}</option>
          </SelectField>
          {c.kind === 'measure' ? (
            <>
              <Field
                label={tr('الحد الأدنى')}
                inputMode="decimal"
                dir="ltr"
                value={c.min}
                onChange={(e) => set(i, { min: latin(e.target.value) })}
              />
              <Field
                label={tr('الحد الأقصى')}
                inputMode="decimal"
                dir="ltr"
                value={c.max}
                onChange={(e) => set(i, { max: latin(e.target.value) })}
              />
              <Field
                label={tr('وحدة القياس')}
                maxLength={20}
                value={c.unit}
                onChange={(e) => set(i, { unit: e.target.value })}
              />
            </>
          ) : null}
          {checks.length > 1 ? (
            <button
              type="button"
              className="t-btn t-btn-ghost t-btn-sm"
              onClick={() => setChecks((all) => all.filter((_, x) => x !== i))}
            >
              {tr('حذف المعيار')}
            </button>
          ) : null}
        </div>
      ))}
      <div className="t-row">
        <button
          type="button"
          className="t-btn t-btn-secondary t-btn-sm"
          disabled={checks.length >= 40}
          onClick={() => setChecks((all) => [...all, EMPTY])}
        >
          {tr('إضافة معيار')}
        </button>
        {plan ? (
          <label className="t-row">
            <input
              type="checkbox"
              checked={isActive}
              onChange={(e) => setActive(e.target.checked)}
            />
            {tr('النموذج فعّال')}
          </label>
        ) : null}
      </div>
    </Dialog>
  );
}

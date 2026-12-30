'use client';

import Link from 'next/link';
import { useId, useState, type FormEvent } from 'react';
import { Attachments } from '../../../../components/attachments/attachments';
import {
  GUARANTEES,
  guaranteeState,
  TYPES,
  type Guarantee,
  type Guarantees,
  type GuaranteeType,
} from '../../../../components/projects/guarantee-data';
import { ProjectSelect } from '../../../../components/projects/project-select';
import {
  ConfirmDialog,
  latin,
  Messages,
  useAction,
  useLoad,
  useMoney,
} from '../../../../components/sales/common';
import { Dialog, Empty, Field, Loading, SelectField } from '../../../../components/ui';
import { api } from '../../../../lib/api';
import { formatDate } from '../../../../lib/format';
import { tr } from '../../../../lib/i18n';
import { today } from '../../../../lib/ledger';
import { can } from '../../../../lib/nav';
import { useSession } from '../../../../lib/session';

type Asking =
  | { do: 'edit'; row?: Guarantee }
  | { do: 'close'; row: Guarantee; status: 'released' | 'called' }
  | { do: 'delete'; row: Guarantee };

/** Letters of guarantee the banks have issued for the company, and when each runs out. */
export default function GuaranteesPage() {
  const { access } = useSession();
  const { money } = useMoney();
  const manage = can(access, 'projects.projects.manage');
  const list = useLoad(() => api<Guarantees>(GUARANTEES), 'guarantees');
  const [asking, setAsking] = useState<Asking | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const { busy, error, run } = useAction();

  const act = (path: string, method: 'POST' | 'DELETE', body?: object) =>
    void run(async () => {
      await api(path, { method, body });
      list.reload();
    }).then(() => setAsking(null));

  const data = list.data;
  return (
    <>
      <div className="t-ph">
        <h1>{tr('خطابات الضمان')}</h1>
        {manage ? (
          <button
            type="button"
            className="t-btn t-btn-primary t-push"
            onClick={() => setAsking({ do: 'edit' })}
          >
            {tr('خطاب ضمان جديد')}
          </button>
        ) : null}
      </div>
      <Messages error={error ?? list.error} />
      {!data ? (
        list.error ? null : (
          <Loading />
        )
      ) : data.items.length === 0 ? (
        <Empty title={tr('لا توجد خطابات ضمان بعد')} icon="info">
          {tr('سجّل كل خطاب وتاريخ انتهائه، ليظهر لك ما يقترب من الانتهاء قبل وقته.')}
        </Empty>
      ) : (
        <>
          <p className="t-row">
            <span>
              {tr('قيمة الخطابات السارية:')} <b className="t-num">{money(data.outstanding)}</b>
            </span>
            {data.expired > 0 ? (
              <span className="t-badge is-bad">
                {tr('منتهية ولم تُسترد: {n}', { n: data.expired })}
              </span>
            ) : null}
            {data.expiring > 0 ? (
              <span className="t-badge is-warn">
                {tr('تنتهي خلال 30 يومًا: {n}', { n: data.expiring })}
              </span>
            ) : null}
          </p>
          {data.items.map((g) => {
            const state = guaranteeState(g);
            return (
              <article className="t-panel" key={g.id}>
                <div className="t-panel-h">
                  <h2>
                    {tr(TYPES[g.type])} · <span dir="ltr">{g.number}</span>
                  </h2>
                  <span className={`t-badge ${state.tone} t-push`}>{state.text}</span>
                </div>
                <div className="t-panel-b" style={{ display: 'grid', gap: 6 }}>
                  <span className="t-row">
                    <b className="t-num">{money(g.amount)}</b>
                    <span>{g.bank}</span>
                  </span>
                  <span className="t-muted">
                    {tr('المستفيد:')} {g.beneficiary}
                  </span>
                  <span className="t-muted">
                    {tr('من {from} إلى {to}', {
                      from: formatDate(g.issueDate),
                      to: formatDate(g.expiryDate),
                    })}
                  </span>
                  {g.project ? (
                    <Link href={`/projects/${g.project.id}`}>
                      {g.project.code} {g.project.name}
                    </Link>
                  ) : null}
                  {g.notes ? <span style={{ whiteSpace: 'pre-wrap' }}>{g.notes}</span> : null}
                  <span className="t-row">
                    <button
                      type="button"
                      className="t-btn t-btn-ghost t-btn-sm"
                      aria-expanded={open === g.id}
                      onClick={() => setOpen(open === g.id ? null : g.id)}
                    >
                      {tr('المرفقات')}
                    </button>
                    {!manage ? null : g.status === 'active' ? (
                      <>
                        <button
                          type="button"
                          className="t-btn t-btn-secondary t-btn-sm"
                          onClick={() => setAsking({ do: 'edit', row: g })}
                        >
                          {tr('تعديل أو تمديد')}
                        </button>
                        <button
                          type="button"
                          className="t-btn t-btn-secondary t-btn-sm"
                          onClick={() => setAsking({ do: 'close', row: g, status: 'released' })}
                        >
                          {tr('استرداد')}
                        </button>
                        <button
                          type="button"
                          className="t-btn t-btn-ghost t-btn-sm"
                          onClick={() => setAsking({ do: 'close', row: g, status: 'called' })}
                        >
                          {tr('تسييل')}
                        </button>
                        <button
                          type="button"
                          className="t-btn t-btn-danger-quiet t-btn-sm"
                          onClick={() => setAsking({ do: 'delete', row: g })}
                        >
                          {tr('حذف')}
                        </button>
                      </>
                    ) : (
                      <button
                        type="button"
                        className="t-btn t-btn-ghost t-btn-sm"
                        disabled={busy}
                        onClick={() =>
                          act(`${GUARANTEES}/${g.id}/status`, 'POST', { status: 'active' })
                        }
                      >
                        {tr('إعادة إلى الساري')}
                      </button>
                    )}
                  </span>
                  {open === g.id ? (
                    <Attachments kind="bank-guarantees" id={g.id} canWrite={manage} />
                  ) : null}
                </div>
              </article>
            );
          })}
        </>
      )}
      {asking?.do === 'edit' ? (
        <GuaranteeDialog
          row={asking.row}
          onClose={() => setAsking(null)}
          onSaved={() => {
            setAsking(null);
            list.reload();
          }}
        />
      ) : null}
      {asking?.do === 'close' ? (
        <CloseDialog
          status={asking.status}
          from={asking.row.issueDate}
          busy={busy}
          onClose={() => setAsking(null)}
          onConfirm={(date) =>
            act(`${GUARANTEES}/${asking.row.id}/status`, 'POST', { status: asking.status, date })
          }
        />
      ) : null}
      {asking?.do === 'delete' ? (
        <ConfirmDialog
          title={tr('حذف خطاب الضمان')}
          confirm={tr('حذف')}
          danger
          busy={busy}
          onClose={() => setAsking(null)}
          onConfirm={() => act(`${GUARANTEES}/${asking.row.id}`, 'DELETE')}
        >
          {tr('الحذف للخطاب المسجل بالخطأ. الخطاب الذي عاد من المستفيد يُسجَّل استرداده.')}
        </ConfirmDialog>
      ) : null}
    </>
  );
}

function CloseDialog({
  status,
  from,
  busy,
  onClose,
  onConfirm,
}: {
  status: 'released' | 'called';
  from: string;
  busy: boolean;
  onClose: () => void;
  onConfirm: (date: string) => void;
}) {
  const [date, setDate] = useState(today());
  return (
    <ConfirmDialog
      title={status === 'released' ? tr('استرداد خطاب الضمان') : tr('تسييل خطاب الضمان')}
      confirm={tr('تأكيد')}
      busy={busy || !date}
      onClose={onClose}
      onConfirm={() => onConfirm(date)}
    >
      {status === 'released'
        ? tr('عاد أصل الخطاب إلى البنك وانتهى التزامه.')
        : tr('صُرفت قيمة الخطاب للمستفيد. سجّل قيد الخصم من البنك في الحسابات.')}
      <Field
        label={tr('التاريخ')}
        type="date"
        min={from}
        max={today()}
        value={date}
        onChange={(e) => setDate(e.target.value)}
      />
    </ConfirmDialog>
  );
}

function GuaranteeDialog({
  row,
  onClose,
  onSaved,
}: {
  row?: Guarantee;
  onClose: () => void;
  onSaved: () => void;
}) {
  const notesId = useId();
  const [form, setForm] = useState({
    projectId: row?.projectId ?? '',
    type: (row?.type ?? 'performance') as GuaranteeType,
    bank: row?.bank ?? '',
    number: row?.number ?? '',
    beneficiary: row?.beneficiary ?? '',
    amount: row ? row.amount.replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, '') : '',
    issueDate: row?.issueDate ?? today(),
    expiryDate: row?.expiryDate ?? '',
    notes: row?.notes ?? '',
  });
  const { busy, error, run } = useAction();
  const set = (patch: Partial<typeof form>) => setForm((f) => ({ ...f, ...patch }));
  const badDates = Boolean(form.expiryDate && form.expiryDate < form.issueDate);
  const ok =
    Boolean(form.bank.trim() && form.number.trim() && form.beneficiary.trim()) &&
    /^\d{1,14}(\.\d{1,6})?$/.test(form.amount) &&
    Number(form.amount) > 0 &&
    Boolean(form.issueDate && form.expiryDate) &&
    !badDates;

  async function save(e: FormEvent) {
    e.preventDefault();
    if (!ok) return;
    await run(async () => {
      await api(row ? `${GUARANTEES}/${row.id}` : GUARANTEES, {
        method: row ? 'PUT' : 'POST',
        body: {
          projectId: form.projectId || null,
          type: form.type,
          bank: form.bank.trim(),
          number: form.number.trim(),
          beneficiary: form.beneficiary.trim(),
          amount: form.amount,
          issueDate: form.issueDate,
          expiryDate: form.expiryDate,
          notes: form.notes.trim() || null,
        },
      });
      onSaved();
    });
  }

  return (
    <Dialog
      wide
      title={row ? tr('تعديل خطاب الضمان') : tr('خطاب ضمان جديد')}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="t-btn t-btn-ghost" onClick={onClose}>
            {tr('إلغاء')}
          </button>
          <button
            type="submit"
            form="guarantee-form"
            className="t-btn t-btn-primary"
            disabled={busy || !ok}
          >
            {tr('حفظ')}
          </button>
        </>
      }
    >
      <Messages error={error} />
      <form id="guarantee-form" onSubmit={save} style={{ display: 'grid', gap: 12 }}>
        <SelectField
          label={tr('نوع الخطاب')}
          value={form.type}
          onChange={(e) => set({ type: e.target.value as GuaranteeType })}
        >
          {Object.entries(TYPES).map(([k, v]) => (
            <option key={k} value={k}>
              {tr(v)}
            </option>
          ))}
        </SelectField>
        <Field
          label={tr('البنك المصدر')}
          maxLength={100}
          value={form.bank}
          onChange={(e) => set({ bank: e.target.value })}
        />
        <Field
          label={tr('رقم الخطاب')}
          maxLength={60}
          dir="ltr"
          value={form.number}
          onChange={(e) => set({ number: e.target.value })}
        />
        <Field
          label={tr('المستفيد')}
          maxLength={200}
          value={form.beneficiary}
          onChange={(e) => set({ beneficiary: e.target.value })}
        />
        <Field
          label={tr('قيمة الخطاب')}
          inputMode="decimal"
          dir="ltr"
          value={form.amount}
          onChange={(e) => set({ amount: latin(e.target.value) })}
        />
        <Field
          label={tr('تاريخ الإصدار')}
          type="date"
          value={form.issueDate}
          onChange={(e) => set({ issueDate: e.target.value })}
        />
        <Field
          label={tr('تاريخ الانتهاء')}
          type="date"
          value={form.expiryDate}
          error={badDates ? tr('قبل تاريخ الإصدار') : null}
          onChange={(e) => set({ expiryDate: e.target.value })}
        />
        <ProjectSelect
          closed
          value={form.projectId}
          onChange={(projectId) => set({ projectId })}
          current={row?.project ?? null}
        />
        <div className="t-field">
          <label className="t-label" htmlFor={notesId}>
            {tr('ملاحظات')}
          </label>
          <textarea
            id={notesId}
            className="t-input"
            rows={2}
            maxLength={2000}
            value={form.notes}
            onChange={(e) => set({ notes: e.target.value })}
          />
        </div>
      </form>
    </Dialog>
  );
}

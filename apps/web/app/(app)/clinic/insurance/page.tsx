'use client';

import { add } from '@trova/money';
import Link from 'next/link';
import { useState } from 'react';
import { ApprovalList } from '../../../../components/clinic/approvals';
import { ContractDialog } from '../../../../components/clinic/contract-dialog';
import { CLN, useClinicAccess, type Claim, type Insurer } from '../../../../components/clinic/data';
import { latin } from '../../../../components/inventory/common';
import {
  DialogButtons,
  errorText,
  grid,
  Pending,
  StatusBadge,
  useLoad,
} from '../../../../components/purchases/common';
import { Alert, Dialog, Empty, Field, SelectField } from '../../../../components/ui';
import { api } from '../../../../lib/api';
import { toCsv } from '../../../../lib/export';
import { formatAmount, formatDate } from '../../../../lib/format';
import { today } from '../../../../lib/ledger';
import { CLINIC_ERRORS } from '../../../../lib/messages/clinic';
import { tr } from '../../../../lib/i18n';

const KIND: Record<Claim['kind'], string> = {
  visit: 'كشف',
  tests: 'الفحوص والخدمات العلاجية',
  stay: 'القسم الداخلي والعمليات الجراحية',
};
const STATUS: Record<Claim['status'], { text: string; tone: string }> = {
  open: { text: 'لم تسدد', tone: 'is-warn' },
  paid: { text: 'مسددة', tone: 'is-ok' },
  cancelled: { text: 'ملغاة', tone: 'is-bad' },
};

export default function ClinicInsurancePage() {
  const { may, writable } = useClinicAccess();
  const manage = may('setup.manage') && writable;
  const insurers = useLoad(() => api<Insurer[]>(`${CLN}/insurers`), '', CLINIC_ERRORS);
  const [editing, setEditing] = useState<Insurer | 'new' | null>(null);
  const [contract, setContract] = useState<Insurer | null>(null);
  const [tab, setTab] = useState<'insurers' | 'approvals'>('insurers');
  const approvals = may('billing.collect') || may('records.view');

  return (
    <>
      <div className="t-ph">
        <h1>{tr('التأمين')}</h1>
        {manage ? (
          <div className="t-row t-push">
            <button type="button" className="t-btn t-btn-primary" onClick={() => setEditing('new')}>
              {tr('شركة تأمين جديدة')}
            </button>
          </div>
        ) : null}
      </div>
      {approvals ? (
        <div className="t-seg" role="group" aria-label={tr('أقسام التأمين')}>
          <button
            type="button"
            aria-pressed={tab === 'insurers'}
            onClick={() => setTab('insurers')}
          >
            {tr('الشركات والمطالبات')}
          </button>
          <button
            type="button"
            aria-pressed={tab === 'approvals'}
            onClick={() => setTab('approvals')}
          >
            {tr('الموافقات المسبقة')}
          </button>
        </div>
      ) : null}
      {tab === 'approvals' ? <ApprovalList insurers={insurers.data ?? []} /> : null}
      {tab !== 'insurers' ? null : !insurers.data ? (
        <Pending error={insurers.error} retry={insurers.reload} />
      ) : (
        <section className="t-panel">
          {insurers.data.length ? (
            <div className="t-tablewrap">
              <table className="t-table t-cardlist">
                <thead>
                  <tr>
                    <th>{tr('شركة التأمين')}</th>
                    <th>{tr('نسبة تحمل المريض')}</th>
                    <th>{tr('الحالة')}</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {insurers.data.map((i) => (
                    <tr key={i.id}>
                      <td data-label={tr('شركة التأمين')} className="c-title">
                        {i.name}
                      </td>
                      <td data-label={tr('نسبة تحمل المريض')}>
                        {i.copayPercent}%
                        {i.copayMax ? ` (${tr('بحد أقصى')} ${formatAmount(i.copayMax, 2)})` : ''}
                      </td>
                      <td data-label={tr('الحالة')}>
                        <span className={`t-badge ${i.isActive ? 'is-ok' : 'is-bad'}`}>
                          {i.isActive ? tr('سارية') : tr('موقوف')}
                        </span>
                      </td>
                      <td>
                        {manage ? (
                          <button
                            type="button"
                            className="t-btn t-btn-ghost"
                            onClick={() => setEditing(i)}
                          >
                            {tr('تعديل')}
                          </button>
                        ) : null}
                        {manage && i.approvalAbove !== undefined ? (
                          <button
                            type="button"
                            className="t-btn t-btn-ghost"
                            onClick={() => setContract(i)}
                          >
                            {tr('العقد')}
                          </button>
                        ) : null}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <Empty title={tr('لا توجد شركات تأمين بعد')} icon="info" />
          )}
        </section>
      )}
      {tab === 'insurers' && may('billing.collect') && insurers.data?.length ? (
        <Claims insurers={insurers.data} />
      ) : null}
      {contract ? <ContractDialog insurer={contract} onClose={() => setContract(null)} /> : null}
      {editing ? (
        <InsurerDialog
          insurer={editing === 'new' ? undefined : editing}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            insurers.reload();
          }}
        />
      ) : null}
    </>
  );
}

function Claims({ insurers }: { insurers: Insurer[] }) {
  const [from, setFrom] = useState(`${today().slice(0, 8)}01`);
  const [to, setTo] = useState(today());
  const [insurerId, setInsurerId] = useState('');
  const query = new URLSearchParams({ from, to, ...(insurerId ? { insurerId } : {}) }).toString();
  const claims = useLoad(
    async () => ({ query, rows: await api<Claim[]>(`${CLN}/claims?${query}`) }),
    query,
    CLINIC_ERRORS,
  );
  const rows = claims.data?.query === query ? claims.data.rows : null;
  const counted = rows?.filter((r) => r.status !== 'cancelled') ?? [];
  const total = add('0', ...counted.map((r) => r.amount));
  const owed = add('0', ...counted.map((r) => r.owed));

  function download() {
    const csv = toCsv(
      [
        'التاريخ',
        'الشركة',
        'المريض',
        'رقم الملف',
        'رقم العضوية',
        'رقم الموافقة',
        'الطبيب',
        'البند',
        'الفاتورة',
        'المبلغ',
        'تحمل المريض',
        'المتبقي',
        'الحالة',
      ],
      rows!.map((r) => [
        r.date,
        r.insurer,
        r.patient,
        r.fileNo,
        r.memberNo,
        r.approvalNo,
        r.doctor,
        tr(KIND[r.kind]),
        r.invoice,
        r.amount,
        r.patientShare,
        r.owed,
        STATUS[r.status].text,
      ]),
    );
    const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = `claims-${from}-${to}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  }

  return (
    <section className="t-panel" aria-labelledby="h-claims">
      <div className="t-panel-h">
        <h2 id="h-claims">{tr('المطالبات')}</h2>
        {rows?.length ? (
          <button type="button" className="t-btn t-btn-ghost t-push" onClick={download}>
            {tr('تنزيل CSV')}
          </button>
        ) : null}
      </div>
      <div className="t-panel-b" style={grid}>
        <Field
          label={tr('من')}
          type="date"
          value={from}
          onChange={(e) => e.target.value && setFrom(e.target.value)}
        />
        <Field
          label={tr('إلى')}
          type="date"
          value={to}
          onChange={(e) => e.target.value && setTo(e.target.value)}
        />
        <SelectField
          label={tr('شركة التأمين')}
          value={insurerId}
          onChange={(e) => setInsurerId(e.target.value)}
        >
          <option value="">{tr('كل الشركات')}</option>
          {insurers.map((i) => (
            <option key={i.id} value={i.id}>
              {i.name}
            </option>
          ))}
        </SelectField>
      </div>
      {!rows ? (
        <Pending error={claims.error} retry={claims.reload} />
      ) : !rows.length ? (
        <Empty title={tr('لا توجد مطالبات في هذه الفترة')} icon="info" />
      ) : (
        <>
          <p className="t-panel-b">
            {tr('الإجمالي')}: <b>{formatAmount(total, 2)}</b> · {tr('المتبقي')}:{' '}
            <b>{formatAmount(owed, 2)}</b>
          </p>
          <div className="t-tablewrap">
            <table className="t-table t-cardlist">
              <thead>
                <tr>
                  <th>{tr('اليوم')}</th>
                  <th>{tr('المريض')}</th>
                  <th>{tr('شركة التأمين')}</th>
                  <th>{tr('الفاتورة')}</th>
                  <th>{tr('المبلغ')}</th>
                  <th>{tr('الحالة')}</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.id}>
                    <td data-label={tr('اليوم')}>{formatDate(r.date)}</td>
                    <td data-label={tr('المريض')} className="c-title">
                      {r.patient}
                      <span className="t-muted">
                        {' '}
                        {r.fileNo}
                        {r.memberNo ? ` · ${r.memberNo}` : ''}
                      </span>
                    </td>
                    <td data-label={tr('شركة التأمين')}>{r.insurer}</td>
                    <td data-label={tr('الفاتورة')}>
                      <Link href={`/sales/invoices/${r.invoiceId}`}>{r.invoice}</Link>{' '}
                      <span className="t-muted">{tr(KIND[r.kind])}</span>
                    </td>
                    <td data-label={tr('المبلغ')}>{formatAmount(r.amount, 2)}</td>
                    <td data-label={tr('الحالة')}>
                      <StatusBadge status={r.status} of={STATUS} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </section>
  );
}

function InsurerDialog({
  insurer,
  onClose,
  onSaved,
}: {
  insurer?: Insurer;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [name, setName] = useState(insurer?.name ?? '');
  const [percent, setPercent] = useState(String(insurer?.copayPercent ?? 0));
  const [max, setMax] = useState(insurer?.copayMax ?? '');
  const [active, setActive] = useState(insurer?.isActive ?? true);
  const [contractNo, setContractNo] = useState(insurer?.contractNo ?? '');
  const [from, setFrom] = useState(insurer?.contractFrom ?? '');
  const [to, setTo] = useState(insurer?.contractTo ?? '');
  const [above, setAbove] = useState(insurer?.approvalAbove ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const aboveOk = !above || /^\d{1,12}(\.\d{1,3})?$/.test(above);
  const percentOk = /^(100|\d{1,2})$/.test(percent);
  const maxOk = !max || /^\d{1,12}(\.\d{1,3})?$/.test(max);

  async function submit() {
    setBusy(true);
    setError(null);
    const body = {
      name: name.trim(),
      copayPercent: Number(percent),
      copayMax: max || null,
      ...(insurer ? { isActive: active } : {}),
      // Only what was changed: an older server refuses fields it does not know.
      ...Object.fromEntries(
        (
          [
            ['contractNo', contractNo.trim(), insurer?.contractNo],
            ['contractFrom', from, insurer?.contractFrom],
            ['contractTo', to, insurer?.contractTo],
            ['approvalAbove', above, insurer?.approvalAbove],
          ] as const
        )
          .filter(([, value, was]) => value !== (was ?? ''))
          .map(([key, value]) => [key, value || null]),
      ),
    };
    try {
      await api(insurer ? `${CLN}/insurers/${insurer.id}` : `${CLN}/insurers`, {
        method: insurer ? 'PATCH' : 'POST',
        body,
      });
      onSaved();
    } catch (err) {
      setError(errorText(err, CLINIC_ERRORS));
      setBusy(false);
    }
  }

  return (
    <Dialog
      title={insurer ? tr('تعديل شركة تأمين') : tr('شركة تأمين جديدة')}
      onClose={onClose}
      footer={
        <DialogButtons
          onClose={onClose}
          disabled={busy || !name.trim() || !percentOk || !maxOk || !aboveOk}
          onSave={() => void submit()}
        />
      }
    >
      {error ? <Alert tone="bad" title={error} /> : null}
      <Field
        label={tr('اسم الشركة')}
        maxLength={160}
        value={name}
        onChange={(e) => setName(e.target.value)}
      />
      <p className="t-muted">
        {tr('فواتير الشركة على عميل باسمها. أكمل رقمها الضريبي من «العملاء».')}
      </p>
      <Field
        label={tr('نسبة تحمل المريض %')}
        inputMode="numeric"
        dir="ltr"
        value={percent}
        error={percentOk ? null : tr('من 0 إلى 100')}
        onChange={(e) => setPercent(latin(e.target.value))}
      />
      <Field
        label={tr('الحد الأقصى لتحمل المريض (اختياري)')}
        inputMode="decimal"
        dir="ltr"
        value={max}
        onChange={(e) => setMax(latin(e.target.value))}
      />
      <Field
        label={tr('رقم العقد (اختياري)')}
        maxLength={100}
        value={contractNo}
        onChange={(e) => setContractNo(e.target.value)}
      />
      <div style={grid}>
        <Field
          label={tr('بداية العقد (اختياري)')}
          type="date"
          value={from}
          onChange={(e) => setFrom(e.target.value)}
        />
        <Field
          label={tr('نهاية العقد (اختياري)')}
          type="date"
          value={to}
          onChange={(e) => setTo(e.target.value)}
        />
      </div>
      <Field
        label={tr('مبلغ يوجب الموافقة المسبقة (اختياري)')}
        hint={tr('عندما يبلغه المطلوب من شركة التأمين')}
        inputMode="decimal"
        dir="ltr"
        value={above}
        onChange={(e) => setAbove(latin(e.target.value))}
      />
      {insurer ? (
        <label className="t-check">
          <input type="checkbox" checked={active} onChange={(e) => setActive(e.target.checked)} />
          {tr('سارية')}
        </label>
      ) : null}
    </Dialog>
  );
}

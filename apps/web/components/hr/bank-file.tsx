'use client';

import { useState } from 'react';
import { api } from '../../lib/api';
import { toCsv } from '../../lib/export';
import { tr } from '../../lib/i18n';
import { useMoney } from '../sales/common';
import { Alert } from '../ui';
import { RUNS, useSave } from './data';

export interface BankFile {
  number: string;
  month: string;
  currency: string;
  total: string;
  rows: {
    code: string;
    nameAr: string;
    nationalId: string;
    bankName: string;
    iban: string;
    basic: string;
    housing: string;
    transport: string;
    otherEarnings: string;
    deductions: string;
    net: string;
  }[];
  excluded: { code: string; nameAr: string; net: string; reason: string }[];
}

const REASON: Record<string, string> = {
  missing_iban: 'لا يوجد آيبان',
  invalid_iban: 'الآيبان غير صحيح',
  cash: 'يُصرف نقدًا',
  already_paid: 'صُرف من قبل',
  nothing_due: 'لا يوجد صافٍ مستحق',
};

export function bankCsv(file: BankFile): string {
  return toCsv(
    [
      tr('رقم الموظف'),
      tr('اسم الموظف'),
      tr('رقم الهوية / الإقامة'),
      tr('البنك'),
      tr('الآيبان'),
      tr('الأساسي'),
      tr('السكن'),
      tr('النقل'),
      tr('مستحقات أخرى'),
      tr('الخصومات'),
      tr('الصافي'),
      tr('العملة'),
    ],
    file.rows.map((r) => [
      r.code,
      r.nameAr,
      r.nationalId,
      r.bankName,
      r.iban,
      r.basic,
      r.housing,
      r.transport,
      r.otherEarnings,
      r.deductions,
      r.net,
      file.currency,
    ]),
  );
}

function download(name: string, text: string): void {
  const url = URL.createObjectURL(new Blob([text], { type: 'text/csv;charset=utf-8' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** The transfer file of a posted payroll, and who had to be left out of it. */
export function BankTransfer({ runId }: { runId: string }) {
  const { money } = useMoney();
  const { busy, error, save } = useSave();
  const [file, setFile] = useState<BankFile | null>(null);
  return (
    <section className="t-panel" aria-labelledby="h-bank">
      <div className="t-panel-h">
        <h2 id="h-bank">{tr('ملف التحويل البنكي')}</h2>
        <button
          type="button"
          className="t-btn t-btn-secondary t-btn-sm t-push"
          disabled={busy}
          onClick={() =>
            void save(async () => {
              const next = await api<BankFile>(`${RUNS}/${runId}/bank-file`);
              setFile(next);
              if (next.rows.length > 0) download(`bank-transfer-${next.month}.csv`, bankCsv(next));
            })
          }
        >
          {tr('تنزيل ملف بنكي عام (CSV)')}
        </button>
      </div>
      <div className="t-panel-b" style={{ display: 'grid', gap: 10 }}>
        <span className="t-muted">
          {tr('ملف عام وليس ملف WPS معتمدًا. راجع الصيغة التي يطلبها بنكك قبل رفعه.')}
        </span>
        {error ? <Alert tone="bad" title={error} /> : null}
        {file ? (
          <span role="status">
            {tr('في الملف {count} موظفًا بإجمالي {amount}.', {
              count: file.rows.length,
              amount: money(file.total),
            })}
          </span>
        ) : null}
        {file && file.excluded.length > 0 ? (
          <Alert tone="warn" title={tr('ليسوا في الملف:')}>
            <ul>
              {file.excluded.map((e) => (
                <li key={e.code}>
                  <span className="t-num">{e.code}</span> {e.nameAr}:{' '}
                  {tr(REASON[e.reason] ?? e.reason)} <span className="t-num">({money(e.net)})</span>
                </li>
              ))}
            </ul>
          </Alert>
        ) : null}
      </div>
    </section>
  );
}

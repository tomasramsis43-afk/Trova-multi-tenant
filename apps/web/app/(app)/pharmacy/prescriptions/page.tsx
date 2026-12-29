'use client';

import { useState } from 'react';
import { PHARM } from '../../../../components/pharmacy/data';
import { Prescription } from '../../../../components/pharmacy/prescription';
import { grid, Pending, useLoad } from '../../../../components/purchases/common';
import { Empty, Field, SelectField } from '../../../../components/ui';
import { api } from '../../../../lib/api';
import { formatDate } from '../../../../lib/format';
import { tr } from '../../../../lib/i18n';
import { today } from '../../../../lib/ledger';
import { PRESCRIPTION_ERRORS } from '../../../../lib/messages/pharmacy';

const TITLE = 'صرف الوصفات'; // terminology-ignore: medical prescriptions, not recipes

interface Row {
  visitId: string;
  date: string;
  patient: string;
  fileNo: string;
  doctor: string;
  lines: number;
  state: 'none' | 'partial' | 'done';
}

const STATE: Record<Row['state'], { text: string; tone: string }> = {
  none: { text: 'لم تُصرف', tone: '' },
  partial: { text: 'صُرف جزء منها', tone: 'is-warn' },
  done: { text: 'صُرفت', tone: 'is-ok' },
};

/** Six days before today, so that a week is looked at. */
const weekAgo = () => new Date(Date.parse(today()) - 6 * 86_400_000).toISOString().slice(0, 10);

export default function PrescriptionsPage() {
  const [from, setFrom] = useState(weekAgo);
  const [to, setTo] = useState(today);
  const [state, setState] = useState('open');
  const [text, setText] = useState('');
  const [q, setQ] = useState('');
  const [open, setOpen] = useState<string | null>(null);
  /** Read again after coming back from a prescription. */
  const [version, setVersion] = useState(0);
  const query = new URLSearchParams({ from, to, state, ...(q ? { q } : {}) }).toString();
  const list = useLoad(
    async () => ({ query, rows: await api<Row[]>(`${PHARM}/prescriptions?${query}`) }),
    `${query} ${version}`,
    PRESCRIPTION_ERRORS,
  );
  const rows = list.data?.query === query ? list.data.rows : null;

  if (open) {
    return (
      <Prescription
        visitId={open}
        onBack={() => {
          setOpen(null);
          setVersion((n) => n + 1);
        }}
      />
    );
  }
  return (
    <>
      <div className="t-ph">
        <h1>{tr(TITLE)}</h1>
      </div>
      <form
        style={grid}
        onSubmit={(e) => {
          e.preventDefault();
          setQ(text.trim());
        }}
      >
        <Field
          label={tr('من')}
          type="date"
          value={from}
          onChange={(e) => setFrom(e.target.value)}
        />
        <Field label={tr('إلى')} type="date" value={to} onChange={(e) => setTo(e.target.value)} />
        <SelectField label={tr('الحالة')} value={state} onChange={(e) => setState(e.target.value)}>
          <option value="open">{tr('لم تكتمل')}</option>
          <option value="done">{tr('صُرفت')}</option>
          <option value="all">{tr('الكل')}</option>
        </SelectField>
        <Field
          label={tr('اسم المريض أو رقم الملف أو الجوال')}
          type="search"
          value={text}
          onChange={(e) => setText(e.target.value)}
        />
        <button type="submit" className="t-btn t-btn-secondary" style={{ alignSelf: 'end' }}>
          {tr('بحث')}
        </button>
      </form>
      {!rows ? (
        <Pending error={list.error} retry={list.reload} />
      ) : rows.length ? (
        <section className="t-panel">
          <div className="t-panel-b" style={{ display: 'grid', gap: 8 }}>
            {rows.map((r) => (
              <button
                type="button"
                key={r.visitId}
                className="t-btn t-btn-ghost"
                style={{ justifyContent: 'start', height: 'auto', flexWrap: 'wrap', gap: 8 }}
                onClick={() => setOpen(r.visitId)}
              >
                <b>{r.patient}</b>
                <bdi className="t-muted">{r.fileNo}</bdi>
                <bdi className="t-muted">{formatDate(r.date)}</bdi>
                <span className="t-muted">{r.doctor}</span>
                <span className="t-muted">{tr('عدد الأدوية: {n}', { n: r.lines })}</span>
                <span className={`t-badge t-push ${STATE[r.state].tone}`}>
                  {tr(STATE[r.state].text)}
                </span>
              </button>
            ))}
          </div>
        </section>
      ) : (
        <Empty title={tr('لا توجد وصفات في هذه الفترة')} icon="info" />
      )}
    </>
  );
}

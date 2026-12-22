'use client';

import Link from 'next/link';
import { useState, type FormEvent } from 'react';
import {
  E_STATUS,
  ENVIRONMENT,
  canRetry,
  type EInvoiceStatus,
  type Environment,
} from '../../../../components/e-invoicing/data';
import { downloadFile, EStatusBadge, Problems } from '../../../../components/e-invoicing/panel';
import {
  ConfirmDialog,
  latin,
  Messages,
  useAction,
  useLoad,
} from '../../../../components/sales/common';
import { Alert, Empty, Field, Loading, SelectField } from '../../../../components/ui';
import { api } from '../../../../lib/api';
import { formatDate, formatDateTime } from '../../../../lib/format';
import { problemText, type Problem } from '../../../../lib/messages/e-invoicing';
import { can } from '../../../../lib/nav';
import { useSession } from '../../../../lib/session';

interface Overview {
  applicable: boolean;
  environments: Environment[];
  enabled: boolean;
  unit: {
    environment: Environment;
    vatNumber: string;
    expiresAt: string;
    createdAt: string;
  } | null;
  gaps: {
    seller: Problem[];
    taxCodes: { id: string; code: string }[];
    customers: { id: string; code: string; name: string; problems: Problem[] }[];
    customerCount: number;
  };
  counts: Partial<Record<EInvoiceStatus, number>>;
}
interface DocRow {
  id: string;
  invoiceId: string | null;
  creditNoteId: string | null;
  number: string | null;
  status: EInvoiceStatus;
  problems: Problem[];
  createdAt: string;
}
interface CallRow {
  id: string;
  operation: string;
  reference: string | null;
  httpStatus: number | null;
  outcome: 'ok' | 'refused' | 'unavailable';
  durationMs: number;
  at: string;
}

const OPERATION: Record<string, string> = {
  compliance_certificate: 'طلب شهادة الفحص',
  compliance_check: 'فحص مستند تجريبي',
  production_certificate: 'طلب شهادة الإصدار',
  clear: 'اعتماد فاتورة ضريبية',
  report: 'إبلاغ عن فاتورة',
};
const OUTCOME = {
  ok: { text: 'تم', tone: 'is-ok' },
  refused: { text: 'رُفض', tone: 'is-bad' },
  unavailable: { text: 'لا استجابة', tone: 'is-warn' },
};

const stack = { display: 'grid', gap: 12 } as const;

export default function EInvoicingPage() {
  const { access, refresh } = useSession();
  const view = useLoad(() => api<Overview>('/v1/e-invoicing'), 'e-invoicing');
  const [version, setVersion] = useState(0);
  if (!view.data) return view.error ? <Alert tone="bad" title={view.error} /> : <Loading />;
  const data = view.data;
  const changed = () => {
    view.reload();
    setVersion((v) => v + 1);
    void refresh();
  };
  const manage = can(access, 'e_invoicing.settings.manage');
  return (
    <>
      <div className="t-ph">
        <h1>الفوترة الإلكترونية</h1>
      </div>
      {data.applicable ? (
        <>
          <State data={data} manage={manage} onChanged={changed} />
          <Gaps gaps={data.gaps} />
          {manage ? <Connect data={data} onChanged={changed} /> : null}
          <Documents
            version={version}
            counts={data.counts}
            enabled={data.enabled}
            onChanged={changed}
          />
          <Calls />
        </>
      ) : (
        <Alert tone="info" title="الربط مع هيئة الزكاة والضريبة والجمارك للشركات السعودية فقط." />
      )}
    </>
  );
}

function State({
  data,
  manage,
  onChanged,
}: {
  data: Overview;
  manage: boolean;
  onChanged: () => void;
}) {
  const [asking, setAsking] = useState(false);
  const { busy, error, notice, run } = useAction();
  const { unit, enabled } = data;

  async function turn(on: boolean) {
    const ok = await run(async () => {
      await api('/v1/e-invoicing/switch', {
        method: 'PUT',
        body: { enabled: on, acknowledged: !on },
      });
      return on ? 'بدأ الإرسال. كل فاتورة تُرحَّل من الآن تُرسل تلقائيًا.' : 'توقف الإرسال.';
    });
    setAsking(false);
    if (ok) onChanged();
  }

  return (
    <section className="t-panel">
      <div className="t-panel-h t-row">
        <b>الإرسال إلى هيئة الزكاة والضريبة والجمارك</b>
        <span className={`t-badge ${enabled ? 'is-ok' : 'is-bad'}`}>
          {enabled ? 'يعمل' : 'متوقف'}
        </span>
        {manage && (unit || enabled) ? (
          <button
            type="button"
            className={`t-btn t-push ${enabled ? 't-btn-danger-quiet' : 't-btn-primary'}`}
            disabled={busy}
            onClick={() => setAsking(true)}
          >
            {enabled ? 'إيقاف الإرسال' : 'تشغيل الإرسال'}
          </button>
        ) : null}
      </div>
      <div className="t-panel-b" style={stack}>
        <Messages error={error} notice={notice} />
        {unit ? (
          <p style={{ margin: 0 }}>
            مرتبطة: {ENVIRONMENT[unit.environment]}، بالرقم الضريبي{' '}
            <span className="t-num">{unit.vatNumber}</span>. تنتهي الشهادة في{' '}
            <span className="t-num">{formatDate(unit.expiresAt)}</span>.
          </p>
        ) : (
          <p style={{ margin: 0 }}>الشركة غير مرتبطة بالهيئة بعد. أكمل الخطوات بالأسفل.</p>
        )}
        {unit && unit.environment !== 'production' ? (
          <Alert tone="warn" title="هذا ربط للتجربة">
            ما يُرسل إلى بيئة التجربة لا يُعد إصدارًا نظاميًا للفواتير.
          </Alert>
        ) : null}
        {enabled ? null : (
          <Alert tone="warn" title="الفواتير لا تُرسل إلى الهيئة">
            إن كانت شركتك ملزمة بالربط، فالفواتير الصادرة أثناء الإيقاف مخالفة وقد تعرضها للغرامة.
            الفواتير التي تُرحَّل أثناء الإيقاف لا تُرسل لاحقًا.
          </Alert>
        )}
      </div>
      {asking ? (
        <ConfirmDialog
          title={enabled ? 'إيقاف الإرسال' : 'تشغيل الإرسال'}
          confirm={enabled ? 'أعلم ذلك، أوقف الإرسال' : 'تشغيل'}
          danger={enabled}
          busy={busy}
          onClose={() => setAsking(false)}
          onConfirm={() => void turn(!enabled)}
        >
          {enabled
            ? 'لن تصل الفواتير الجديدة إلى الهيئة، ولن تُرسل لاحقًا. إن كانت شركتك ملزمة بالربط فقد تتعرض للغرامة. يُسجَّل هذا الإجراء باسمك.'
            : 'كل فاتورة أو إشعار يُرحَّل بعد التشغيل يُوقَّع ويُرسل إلى الهيئة تلقائيًا، ولا يمكن سحبه بعد قبوله.'}
        </ConfirmDialog>
      ) : null}
    </section>
  );
}

function Gaps({ gaps }: { gaps: Overview['gaps'] }) {
  const { seller, taxCodes, customers, customerCount } = gaps;
  if (!seller.length && !taxCodes.length && !customerCount) return null;
  return (
    <section className="t-panel">
      <div className="t-panel-h">
        <b>بيانات تحتاج إكمالًا</b>
      </div>
      <div className="t-panel-b" style={stack}>
        {seller.length ? (
          <div>
            <Problems list={seller} />
            <Link href="/settings/company">فتح بيانات الشركة</Link>
          </div>
        ) : null}
        {taxCodes.length ? (
          <div>
            رموز ضريبة بدون سبب إعفاء:{' '}
            <span className="t-num">{taxCodes.map((t) => t.code).join('، ')}</span>.{' '}
            <Link href="/sales/settings">فتح إعدادات الضرائب</Link>
          </div>
        ) : null}
        {customerCount ? (
          <div>
            عملاء منشآت بياناتهم ناقصة ({customerCount}). فواتيرهم لن تُرسل قبل إكمالها.{' '}
            <Link href="/sales/customers">فتح العملاء</Link>
            <ul style={{ margin: 0, paddingInlineStart: 20 }}>
              {customers.map((c) => (
                <li key={c.id}>
                  <span className="t-num">{c.code}</span> {c.name}:{' '}
                  {c.problems.map(problemText).join(' ')}
                </li>
              ))}
            </ul>
          </div>
        ) : null}
      </div>
    </section>
  );
}

function Connect({ data, onChanged }: { data: Overview; onChanged: () => void }) {
  const [environment, setEnvironment] = useState<Environment | ''>('');
  const [otp, setOtp] = useState('');
  const { busy, error, notice, run } = useAction();
  const current = data.environments.find((v) => v === data.unit?.environment);
  const chosen = environment || current || data.environments[0] || '';
  const ready = data.gaps.seller.length === 0;

  async function connect(e: FormEvent) {
    e.preventDefault();
    const ok = await run(async () => {
      await api('/v1/e-invoicing/connect', { method: 'POST', body: { environment: chosen, otp } });
      return 'تم الربط. شغّل الإرسال من أعلى الصفحة عندما تكون جاهزًا.';
    });
    setOtp('');
    if (ok) onChanged();
  }

  return (
    <section className="t-panel">
      <div className="t-panel-h">
        <b>{data.unit ? 'إعادة الربط' : 'الربط مع الهيئة'}</b>
      </div>
      <div className="t-panel-b" style={stack}>
        <Messages error={error} notice={notice} />
        {data.environments.length === 0 ? (
          <Alert tone="info" title="الربط غير متاح بعد">
            لم يُفتح الاتصال بالهيئة على خادم Trova حتى الآن. أكمل بيانات الشركة والعملاء من الآن.
          </Alert>
        ) : (
          <form onSubmit={connect} style={{ display: 'grid', gap: 12, maxWidth: 420 }}>
            <p className="t-muted" style={{ margin: 0 }}>
              ادخل بوابة فاتورة بحساب المنشأة، واختر إضافة جهاز جديد، ثم أنشئ رمزًا لمرة واحدة (OTP)
              واكتبه هنا خلال ساعة.
            </p>
            <SelectField
              label="البيئة"
              value={chosen}
              onChange={(e) => setEnvironment(e.target.value as Environment)}
            >
              {data.environments.map((v) => (
                <option key={v} value={v}>
                  {ENVIRONMENT[v]}
                </option>
              ))}
            </SelectField>
            <Field
              label="الرمز من بوابة فاتورة (6 أرقام)"
              value={otp}
              onChange={(e) => setOtp(latin(e.target.value))}
              dir="ltr"
              inputMode="numeric"
              autoComplete="off"
              maxLength={6}
            />
            <div>
              <button
                type="submit"
                className="t-btn t-btn-primary"
                disabled={busy || !ready || !/^\d{6}$/.test(otp)}
                aria-busy={busy}
              >
                {busy ? 'جارٍ الربط، قد يستغرق دقيقة' : 'ربط'}
              </button>
              {ready ? null : <p className="t-muted">أكمل بيانات الشركة بالأعلى أولًا.</p>}
            </div>
          </form>
        )}
      </div>
    </section>
  );
}

function Documents({
  version,
  counts,
  enabled,
  onChanged,
}: {
  version: number;
  counts: Overview['counts'];
  enabled: boolean;
  onChanged: () => void;
}) {
  const { access } = useSession();
  const [status, setStatus] = useState<EInvoiceStatus | ''>('');
  const list = useLoad(
    () => api<DocRow[]>(`/v1/e-invoicing/documents${status ? `?status=${status}` : ''}`),
    `${status}:${version}`,
  );
  const { busy, error, notice, run } = useAction();
  const send = enabled && can(access, 'e_invoicing.documents.send');
  const stuck = (counts.blocked ?? 0) + (counts.failed ?? 0);

  async function retry(path: string) {
    const ok = await run(async () => {
      await api(`/v1/e-invoicing/documents${path}/retry`, { method: 'POST' });
      return 'سيُعاد الإرسال خلال لحظات.';
    });
    if (ok) onChanged();
  }

  return (
    <section className="t-panel">
      <div className="t-panel-h t-row">
        <b>المستندات</b>
        <select
          className="t-select"
          style={{ width: 'auto' }}
          aria-label="الحالة"
          value={status}
          onChange={(e) => setStatus(e.target.value as EInvoiceStatus | '')}
        >
          <option value="">كل الحالات</option>
          {(Object.keys(E_STATUS) as EInvoiceStatus[]).map((s) => (
            <option key={s} value={s}>
              {E_STATUS[s].text}
              {counts[s] ? ` (${counts[s]})` : ''}
            </option>
          ))}
        </select>
        {send && stuck ? (
          <button
            type="button"
            className="t-btn t-btn-secondary t-push"
            disabled={busy}
            onClick={() => void retry('')}
          >
            إعادة إرسال المتوقف ({stuck})
          </button>
        ) : null}
      </div>
      <Messages error={list.error ?? error} notice={notice} />
      {!list.data ? (
        list.error ? null : (
          <Loading />
        )
      ) : list.data.length === 0 ? (
        <Empty title="لا توجد فواتير إلكترونية" icon="info" />
      ) : (
        <div className="t-tablewrap">
          <table className="t-table">
            <thead>
              <tr>
                <th>المستند</th>
                <th>الوقت</th>
                <th>الحالة</th>
                <th>التفاصيل</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {list.data.map((d) => (
                <tr key={d.id}>
                  <td className="t-num">
                    <Link
                      href={
                        d.invoiceId
                          ? `/sales/invoices/${d.invoiceId}`
                          : `/sales/credit-notes/${d.creditNoteId}`
                      }
                    >
                      {d.number ?? '—'}
                    </Link>
                  </td>
                  <td className="t-num">{formatDateTime(d.createdAt)}</td>
                  <td>
                    <EStatusBadge status={d.status} />
                  </td>
                  <td>
                    <Problems list={d.problems} />
                  </td>
                  <td>
                    <div className="t-row">
                      {d.status === 'pending' || d.status === 'blocked' ? null : (
                        <button
                          type="button"
                          className="t-btn t-btn-ghost t-btn-sm"
                          disabled={busy}
                          onClick={() => void run(() => downloadFile(d.id))}
                        >
                          XML
                        </button>
                      )}
                      {send && canRetry(d.status) ? (
                        <button
                          type="button"
                          className="t-btn t-btn-ghost t-btn-sm"
                          disabled={busy}
                          onClick={() => void retry(`/${d.id}`)}
                        >
                          إعادة الإرسال
                        </button>
                      ) : null}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

function Calls() {
  const [open, setOpen] = useState(false);
  return (
    <section className="t-panel">
      <div className="t-panel-h t-row">
        <b>سجل الاتصال بالهيئة</b>
        <button
          type="button"
          className="t-btn t-btn-ghost t-btn-sm t-push"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
        >
          {open ? 'إخفاء' : 'عرض آخر 50 اتصالًا'}
        </button>
      </div>
      {open ? <CallTable /> : null}
    </section>
  );
}

function CallTable() {
  const list = useLoad(() => api<CallRow[]>('/v1/e-invoicing/calls'), 'calls');
  if (!list.data) return list.error ? <Alert tone="bad" title={list.error} /> : <Loading />;
  if (list.data.length === 0) return <Empty title="لا توجد اتصالات بعد" icon="info" />;
  return (
    <div className="t-tablewrap">
      <table className="t-table">
        <thead>
          <tr>
            <th>الوقت</th>
            <th>العملية</th>
            <th>المستند</th>
            <th>النتيجة</th>
            <th className="n">المدة (ث)</th>
          </tr>
        </thead>
        <tbody>
          {list.data.map((c) => (
            <tr key={c.id}>
              <td className="t-num">{formatDateTime(c.at)}</td>
              <td>{OPERATION[c.operation] ?? c.operation}</td>
              <td className="t-num">{c.reference ?? ''}</td>
              <td>
                <span className={`t-badge ${OUTCOME[c.outcome].tone}`}>
                  {OUTCOME[c.outcome].text}
                </span>
                {c.httpStatus ? <span className="t-sub t-num">{c.httpStatus}</span> : null}
              </td>
              <td className="n t-num">{(c.durationMs / 1000).toFixed(1)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

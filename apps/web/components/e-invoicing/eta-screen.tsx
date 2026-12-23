'use client';

import Link from 'next/link';
import { useState, type FormEvent } from 'react';
import { api } from '../../lib/api';
import { problemText, type Problem } from '../../lib/messages/e-invoicing';
import { can } from '../../lib/nav';
import { useSession } from '../../lib/session';
import { latin, Messages, useAction, useLoad } from '../sales/common';
import { Alert, Field, Loading } from '../ui';
import { ETA, type EInvoiceStatus } from './data';
import { EtaCodes } from './eta-codes';
import { Problems } from './panel';
import { Calls, Documents, stack, SwitchPanel } from './parts';
import { tr, trx } from '../../lib/i18n';

interface Overview {
  applicable: boolean;
  environments: string[];
  enabled: boolean;
  connection: { registrationNumber: string; activityCode: string } | null;
  gaps: {
    seller: Problem[];
    taxCodes: string[];
    itemCount: number;
    customers: { id: string; code: string; name: string; problems: Problem[] }[];
    customerCount: number;
  };
  counts: Partial<Record<EInvoiceStatus, number>>;
}

/** E-invoicing for an Egyptian company. */
export function EtaScreen() {
  const { access, refresh } = useSession();
  const view = useLoad(() => api<Overview>(ETA.base), 'eta');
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
        <h1>{tr('الفوترة الإلكترونية')}</h1>
      </div>
      <SwitchPanel
        system={ETA}
        enabled={data.enabled}
        allowed={manage && Boolean(data.connection || data.enabled)}
        onChanged={changed}
      >
        {data.connection ? (
          <p style={{ margin: 0 }}>
            {trx('مرتبطة بالبيئة التجريبية، برقم التسجيل {number} وكود النشاط {code}.', {
              number: <span className="t-num">{data.connection.registrationNumber}</span>,
              code: <span className="t-num">{data.connection.activityCode}</span>,
            })}
          </p>
        ) : (
          <p style={{ margin: 0 }}>{tr('الشركة غير مرتبطة بالمصلحة بعد. أكمل الخطوات بالأسفل.')}</p>
        )}
        <Alert tone="info" title={tr('المتاح الآن للتجربة فقط')}>
          {tr(
            'الإرسال الفعلي يحتاج توقيعًا إلكترونيًا بختم الشركة، وهو غير متاح في البرنامج بعد. ما يُرسل إلى البيئة التجريبية لا يُعد إصدارًا رسميًا للفواتير.',
          )}
        </Alert>
      </SwitchPanel>
      <Gaps gaps={data.gaps} />
      {manage ? <EtaCodes onSaved={changed} /> : null}
      {manage ? <Connect data={data} onChanged={changed} /> : null}
      <Documents
        system={ETA}
        version={version}
        counts={data.counts}
        enabled={data.enabled}
        onChanged={changed}
      />
      <Calls system={ETA} />
    </>
  );
}

function Gaps({ gaps }: { gaps: Overview['gaps'] }) {
  const { seller, taxCodes, itemCount, customers, customerCount } = gaps;
  if (!seller.length && !taxCodes.length && !itemCount && !customerCount) return null;
  return (
    <section className="t-panel">
      <div className="t-panel-h">
        <b>{tr('بيانات تحتاج إكمالًا')}</b>
      </div>
      <div className="t-panel-b" style={stack}>
        {seller.length ? (
          <div>
            <Problems list={seller} />
            <Link href="/settings/company">{tr('فتح بيانات الشركة')}</Link>
          </div>
        ) : null}
        {itemCount ? (
          <div>
            {tr('أصناف بدون كود لدى المصلحة ({n}). فواتيرها لن تُرسل قبل إكمال الكود.', {
              n: itemCount,
            })}
          </div>
        ) : null}
        {taxCodes.length ? (
          <div>
            {trx('رموز ضريبة بدون سبب إعفاء: {codes}.', {
              codes: <span className="t-num">{taxCodes.join(tr('، '))}</span>,
            })}
          </div>
        ) : null}
        {customerCount ? (
          <div>
            {tr('عملاء منشآت بياناتهم ناقصة ({n}). فواتيرهم لن تُرسل قبل إكمالها.', {
              n: customerCount,
            })}{' '}
            <Link href="/sales/customers">{tr('فتح العملاء')}</Link>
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

const EMPTY = { clientId: '', clientSecret: '', activityCode: '' };

function Connect({ data, onChanged }: { data: Overview; onChanged: () => void }) {
  const [form, setForm] = useState({
    ...EMPTY,
    activityCode: data.connection?.activityCode ?? '',
  });
  const { busy, error, notice, run } = useAction();
  const ready = data.gaps.seller.length === 0;
  const complete =
    form.clientId.trim() && form.clientSecret.trim() && /^\d{4}$/.test(form.activityCode);

  async function connect(e: FormEvent) {
    e.preventDefault();
    const ok = await run(async () => {
      await api(`${ETA.base}/connect`, {
        method: 'POST',
        body: {
          environment: 'preprod',
          clientId: form.clientId.trim(),
          clientSecret: form.clientSecret.trim(),
          activityCode: form.activityCode,
        },
      });
      return tr('تم الربط. شغّل الإرسال من أعلى الصفحة عندما تكون جاهزًا.');
    });
    if (!ok) return;
    setForm({ ...EMPTY, activityCode: form.activityCode });
    onChanged();
  }

  return (
    <section className="t-panel">
      <div className="t-panel-h">
        <b>{data.connection ? tr('إعادة الربط') : tr('الربط مع المصلحة')}</b>
      </div>
      <div className="t-panel-b" style={stack}>
        <Messages error={error} notice={notice} />
        {data.environments.length === 0 ? (
          <Alert tone="info" title={tr('الربط غير متاح بعد')}>
            {tr(
              'لم يُفتح الاتصال بالمصلحة على خادم Trova حتى الآن. أكمل البيانات والأكواد من الآن.',
            )}
          </Alert>
        ) : (
          <form onSubmit={connect} style={{ display: 'grid', gap: 12, maxWidth: 420 }}>
            <p className="t-muted" style={{ margin: 0 }}>
              {tr(
                'من بوابة الفاتورة الإلكترونية التجريبية، سجّل نظام ERP في ملف الممول، وانسخ منه بيانات الدخول إلى هنا. تُحفظ مشفّرة ولا تُعرض مرة أخرى.',
              )}
            </p>
            <Field
              label="Client ID"
              value={form.clientId}
              onChange={(e) => setForm({ ...form, clientId: e.target.value })}
              dir="ltr"
              autoComplete="off"
              maxLength={200}
            />
            <Field
              label="Client Secret"
              type="password"
              value={form.clientSecret}
              onChange={(e) => setForm({ ...form, clientSecret: e.target.value })}
              dir="ltr"
              autoComplete="new-password"
              maxLength={200}
            />
            <Field
              label={tr('كود النشاط (4 أرقام، من البطاقة الضريبية)')}
              value={form.activityCode}
              onChange={(e) => setForm({ ...form, activityCode: latin(e.target.value) })}
              dir="ltr"
              inputMode="numeric"
              maxLength={4}
            />
            <div>
              <button
                type="submit"
                className="t-btn t-btn-primary"
                disabled={busy || !ready || !complete}
                aria-busy={busy}
              >
                {busy ? tr('جارٍ الربط') : tr('ربط')}
              </button>
              {ready ? null : <p className="t-muted">{tr('أكمل بيانات الشركة بالأعلى أولًا.')}</p>}
            </div>
          </form>
        )}
      </div>
    </section>
  );
}

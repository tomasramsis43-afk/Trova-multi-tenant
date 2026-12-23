'use client';

import Link from 'next/link';
import { useState, type FormEvent } from 'react';
import {
  ENVIRONMENT,
  ZATCA,
  type EInvoiceStatus,
  type Environment,
} from '../../../../components/e-invoicing/data';
import { EtaScreen } from '../../../../components/e-invoicing/eta-screen';
import { Problems } from '../../../../components/e-invoicing/panel';
import { Calls, Documents, stack, SwitchPanel } from '../../../../components/e-invoicing/parts';
import { latin, Messages, useAction, useLoad } from '../../../../components/sales/common';
import { Alert, Field, Loading, SelectField } from '../../../../components/ui';
import { api } from '../../../../lib/api';
import { formatDate } from '../../../../lib/format';
import { problemText, type Problem } from '../../../../lib/messages/e-invoicing';
import { can } from '../../../../lib/nav';
import { useSession } from '../../../../lib/session';
import { tr, trx } from '../../../../lib/i18n';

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
export default function EInvoicingPage() {
  const { access } = useSession();
  return access.company.countryCode === 'EG' ? <EtaScreen /> : <ZatcaScreen />;
}

function ZatcaScreen() {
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
        <h1>{tr('الفوترة الإلكترونية')}</h1>
      </div>
      {data.applicable ? (
        <>
          <SwitchPanel
            system={ZATCA}
            enabled={data.enabled}
            allowed={manage && Boolean(data.unit || data.enabled)}
            onChanged={changed}
          >
            <Connection unit={data.unit} />
          </SwitchPanel>
          <Gaps gaps={data.gaps} />
          {manage ? <Connect data={data} onChanged={changed} /> : null}
          <Documents
            system={ZATCA}
            version={version}
            counts={data.counts}
            enabled={data.enabled}
            onChanged={changed}
          />
          <Calls system={ZATCA} />
        </>
      ) : (
        <Alert
          tone="info"
          title={tr('الربط مع هيئة الزكاة والضريبة والجمارك للشركات السعودية فقط.')}
        />
      )}
    </>
  );
}

function Connection({ unit }: { unit: Overview['unit'] }) {
  return (
    <>
      {unit ? (
        <p style={{ margin: 0 }}>
          {trx('مرتبطة: {environment}، بالرقم الضريبي {vat}. تنتهي الشهادة في {date}.', {
            environment: tr(ENVIRONMENT[unit.environment]),
            vat: <span className="t-num">{unit.vatNumber}</span>,
            date: <span className="t-num">{formatDate(unit.expiresAt)}</span>,
          })}
        </p>
      ) : (
        <p style={{ margin: 0 }}>{tr('الشركة غير مرتبطة بالهيئة بعد. أكمل الخطوات بالأسفل.')}</p>
      )}
      {unit && unit.environment !== 'production' ? (
        <Alert tone="warn" title={tr('هذا ربط للتجربة')}>
          {tr('ما يُرسل إلى بيئة التجربة لا يُعد إصدارًا نظاميًا للفواتير.')}
        </Alert>
      ) : null}
    </>
  );
}

function Gaps({ gaps }: { gaps: Overview['gaps'] }) {
  const { seller, taxCodes, customers, customerCount } = gaps;
  if (!seller.length && !taxCodes.length && !customerCount) return null;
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
        {taxCodes.length ? (
          <div>
            {trx('رموز ضريبة بدون سبب إعفاء: {codes}.', {
              codes: <span className="t-num">{taxCodes.map((t) => t.code).join(tr('، '))}</span>,
            })}{' '}
            <Link href="/sales/settings">{tr('فتح إعدادات الضرائب')}</Link>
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
      return tr('تم الربط. شغّل الإرسال من أعلى الصفحة عندما تكون جاهزًا.');
    });
    setOtp('');
    if (ok) onChanged();
  }

  return (
    <section className="t-panel">
      <div className="t-panel-h">
        <b>{data.unit ? tr('إعادة الربط') : tr('الربط مع الهيئة')}</b>
      </div>
      <div className="t-panel-b" style={stack}>
        <Messages error={error} notice={notice} />
        {data.environments.length === 0 ? (
          <Alert tone="info" title={tr('الربط غير متاح بعد')}>
            {tr(
              'لم يُفتح الاتصال بالهيئة على خادم Trova حتى الآن. أكمل بيانات الشركة والعملاء من الآن.',
            )}
          </Alert>
        ) : (
          <form onSubmit={connect} style={{ display: 'grid', gap: 12, maxWidth: 420 }}>
            <p className="t-muted" style={{ margin: 0 }}>
              {tr(
                'ادخل بوابة فاتورة بحساب المنشأة، واختر إضافة جهاز جديد، ثم أنشئ رمزًا لمرة واحدة (OTP) واكتبه هنا خلال ساعة.',
              )}
            </p>
            <SelectField
              label={tr('البيئة')}
              value={chosen}
              onChange={(e) => setEnvironment(e.target.value as Environment)}
            >
              {data.environments.map((v) => (
                <option key={v} value={v}>
                  {tr(ENVIRONMENT[v])}
                </option>
              ))}
            </SelectField>
            <Field
              label={tr('الرمز من بوابة فاتورة (6 أرقام)')}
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
                {busy ? tr('جارٍ الربط، قد يستغرق دقيقة') : tr('ربط')}
              </button>
              {ready ? null : <p className="t-muted">{tr('أكمل بيانات الشركة بالأعلى أولًا.')}</p>}
            </div>
          </form>
        )}
      </div>
    </section>
  );
}

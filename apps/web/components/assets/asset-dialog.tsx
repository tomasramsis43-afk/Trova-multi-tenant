'use client';

import { useState } from 'react';
import { add, compare, sub } from '@trova/money';
import { Alert, Dialog, Field, SelectField } from '../ui';
import { api } from '../../lib/api';
import { formatDate } from '../../lib/format';
import { today } from '../../lib/ledger';
import { ASSETS_ERRORS } from '../../lib/messages/assets';
import { can } from '../../lib/nav';
import { useSession } from '../../lib/session';
import {
  AccountOptions,
  DialogButtons,
  Pending,
  errorText,
  exact,
  grid,
  loadAccounts,
  money,
  useLoad,
} from '../purchases/common';
import { ReverseDialog } from './reverse-dialog';
import { METHOD, type AssetDetail } from './types';

export function AssetDialog({
  id,
  onClose,
  onChanged,
}: {
  id: string;
  onClose: () => void;
  onChanged: () => void;
}) {
  const { access } = useSession();
  const currency = access.company.baseCurrency;
  const loaded = useLoad(
    () => api<AssetDetail>(`/v1/fixed-assets/assets/${id}`),
    id,
    ASSETS_ERRORS,
  );
  const [disposing, setDisposing] = useState(false);
  const [reversing, setReversing] = useState(false);
  const [done, setDone] = useState<string | null>(null);
  const a = loaded.data;

  if (disposing && a) {
    return (
      <Disposal
        asset={a}
        onClose={() => setDisposing(false)}
        onDone={(message) => {
          setDisposing(false);
          setDone(message);
          loaded.reload();
          onChanged();
        }}
      />
    );
  }

  if (reversing && a) {
    return (
      <ReverseDialog
        title={`عكس استبعاد ${a.name}`}
        path={`/v1/fixed-assets/assets/${a.id}/reverse-disposal`}
        onClose={() => setReversing(false)}
        onDone={() => {
          setReversing(false);
          setDone('عاد الأصل إلى الخدمة ورُحّل القيد العكسي.');
          loaded.reload();
          onChanged();
        }}
      >
        يعود الأصل إلى الخدمة بقيد عكسي بنفس تاريخ الاستبعاد، ويُستحق عليه الإهلاك من شهر الاستبعاد.
      </ReverseDialog>
    );
  }

  return (
    <Dialog
      wide
      title={a ? `${a.code} ${a.name}` : 'أصل'}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="t-btn t-btn-ghost" onClick={onClose}>
            إغلاق
          </button>
          {a?.status === 'active' && !a.disposal && can(access, 'fixed_assets.assets.dispose') ? (
            <button type="button" className="t-btn t-btn-danger" onClick={() => setDisposing(true)}>
              استبعاد الأصل
            </button>
          ) : null}
          {a?.status === 'disposed' && can(access, 'fixed_assets.assets.reverse_disposal') ? (
            <button type="button" className="t-btn t-btn-danger" onClick={() => setReversing(true)}>
              عكس الاستبعاد
            </button>
          ) : null}
        </>
      }
    >
      {done ? <Alert tone="info" title={done} /> : null}
      {!a ? (
        <Pending error={loaded.error} retry={loaded.reload} />
      ) : (
        <>
          <p>
            {METHOD[a.method]} · {a.monthsDepreciated} من {a.usefulLifeMonths} شهرًا · اقتناء{' '}
            {formatDate(a.acquisitionDate)} · بداية الإهلاك {formatDate(a.depreciationStart)}
          </p>
          <p>
            التكلفة <span className="t-num">{money(a.cost, currency)}</span> · الخردة{' '}
            <span className="t-num">{money(a.salvageValue, currency)}</span> · المتراكم{' '}
            <span className="t-num">{money(a.accumulated, currency)}</span> · القيمة الدفترية{' '}
            <b className="t-num">{money(sub(a.cost, a.accumulated), currency)}</b>
          </p>
          {a.disposal ? (
            <p>
              {a.disposal.status === 'posted' ? 'استُبعد في ' : 'استبعاد بانتظار الموافقة بتاريخ '}
              {formatDate(a.disposal.date)} · قيمة البيع{' '}
              <span className="t-num">{money(a.disposal.proceeds, currency)}</span> ·{' '}
              {a.disposal.reason}
            </p>
          ) : null}
          {a.depreciation.length === 0 ? (
            <p className="t-muted">لم يُسجّل إهلاك لهذا الأصل بعد.</p>
          ) : (
            <div className="t-tablewrap">
              <table className="t-table">
                <thead>
                  <tr>
                    <th>الشهر</th>
                    <th className="n">الإهلاك</th>
                  </tr>
                </thead>
                <tbody>
                  {a.depreciation.map((l) => (
                    <tr key={l.month}>
                      <td className="t-num">{l.month}</td>
                      <td className="n t-num">{money(l.amount, currency)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}
    </Dialog>
  );
}

function Disposal({
  asset,
  onClose,
  onDone,
}: {
  asset: AssetDetail;
  onClose: () => void;
  onDone: (message: string) => void;
}) {
  const currency = useSession().access.company.baseCurrency;
  const accounts = useLoad(loadAccounts, '', ASSETS_ERRORS);
  const [date, setDate] = useState(today());
  const [proceeds, setProceeds] = useState('');
  const [vat, setVat] = useState('');
  const [proceedsAccountId, setProceedsAccountId] = useState('');
  const [gainLossAccountId, setGainLossAccountId] = useState('');
  const [reason, setReason] = useState('');
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const p = proceeds.trim() || '0';
  const v = vat.trim() || '0';
  const amounts = exact(p, currency) && exact(v, currency);
  const sold = amounts && compare(add(p, v), '0') > 0;
  const gain = amounts ? sub(p, sub(asset.cost, asset.accumulated)) : '0';
  const valid =
    !!date && amounts && !!gainLossAccountId && !!reason.trim() && (!sold || !!proceedsAccountId);

  async function save() {
    if (!confirming) return setConfirming(true);
    setBusy(true);
    setError(null);
    try {
      const r = await api<{ status: 'posted' | 'pending_approval' }>(
        `/v1/fixed-assets/assets/${asset.id}/dispose`,
        {
          method: 'POST',
          body: {
            date,
            proceeds: p,
            vatAmount: v,
            proceedsAccountId: sold ? proceedsAccountId : undefined,
            gainLossAccountId,
            reason: reason.trim(),
          },
        },
      );
      onDone(
        r.status === 'posted'
          ? 'استُبعد الأصل ورُحّل القيد.'
          : 'أُرسل الاستبعاد للموافقة. يُرحَّل بعد اعتماده.',
      );
    } catch (err) {
      setError(errorText(err, ASSETS_ERRORS));
      setBusy(false);
      setConfirming(false);
    }
  }

  return (
    <Dialog
      wide
      title={`استبعاد ${asset.name}`}
      onClose={onClose}
      footer={
        <DialogButtons
          onClose={onClose}
          onSave={save}
          disabled={busy || !valid}
          label={confirming ? 'تأكيد الاستبعاد' : 'استبعاد'}
        />
      }
    >
      {error ? <Alert tone="bad" title={error} /> : null}
      {!accounts.data ? (
        <Pending error={accounts.error} retry={accounts.reload} />
      ) : (
        <div style={grid}>
          <Field
            label="تاريخ الاستبعاد"
            type="date"
            value={date}
            onChange={(e) => setDate(e.target.value)}
          />
          <Field
            label="قيمة البيع قبل الضريبة"
            inputMode="decimal"
            dir="ltr"
            value={proceeds}
            onChange={(e) => setProceeds(e.target.value)}
          />
          <Field
            label="ضريبة البيع"
            inputMode="decimal"
            dir="ltr"
            value={vat}
            onChange={(e) => setVat(e.target.value)}
          />
          {sold ? (
            <SelectField
              label="حساب التحصيل"
              value={proceedsAccountId}
              onChange={(e) => setProceedsAccountId(e.target.value)}
            >
              <AccountOptions accounts={accounts.data} types={['asset']} />
            </SelectField>
          ) : null}
          <SelectField
            label="حساب الأرباح والخسائر"
            value={gainLossAccountId}
            onChange={(e) => setGainLossAccountId(e.target.value)}
          >
            <AccountOptions accounts={accounts.data} types={['revenue', 'expense']} />
          </SelectField>
          <Field
            label="السبب"
            maxLength={500}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
          />
        </div>
      )}
      {amounts ? (
        <p role="status">
          {compare(gain, '0') < 0 ? 'خسارة الاستبعاد ' : 'ربح الاستبعاد '}
          <b className="t-num">{money(gain.replace('-', ''), currency)}</b>
        </p>
      ) : null}
      {confirming ? <Alert tone="warn" title="الاستبعاد يُخرج الأصل من الخدمة ويرحّل قيده." /> : null}
    </Dialog>
  );
}

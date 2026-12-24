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
import { tr } from '../../lib/i18n';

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
  const [editing, setEditing] = useState(false);
  const [undoing, setUndoing] = useState(false);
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

  if (editing && a) {
    return (
      <Edit
        asset={a}
        onClose={() => setEditing(false)}
        onDone={() => {
          setEditing(false);
          setDone(tr('حُفظ التعديل.'));
          loaded.reload();
          onChanged();
        }}
      />
    );
  }

  if (undoing && a) {
    return (
      <ReverseDialog
        title={tr('عكس شراء {name}', { name: a.name })}
        path={`/v1/fixed-assets/assets/${a.id}/reverse-purchase`}
        onClose={() => setUndoing(false)}
        onDone={() => {
          setUndoing(false);
          setDone(tr('عُكس قيد الشراء وخرج الأصل من السجل.'));
          loaded.reload();
          onChanged();
        }}
      >
        {tr('يُرحّل قيد عكسي بتاريخ الشراء ويخرج الأصل من السجل، ويصبح رمزه متاحًا من جديد.')}
      </ReverseDialog>
    );
  }

  if (reversing && a) {
    return (
      <ReverseDialog
        title={tr('عكس استبعاد {name}', { name: a.name })}
        path={`/v1/fixed-assets/assets/${a.id}/reverse-disposal`}
        onClose={() => setReversing(false)}
        onDone={() => {
          setReversing(false);
          setDone(tr('عاد الأصل إلى الخدمة ورُحّل القيد العكسي.'));
          loaded.reload();
          onChanged();
        }}
      >
        {tr(
          'يعود الأصل إلى الخدمة بقيد عكسي بنفس تاريخ الاستبعاد، ويُستحق عليه الإهلاك من شهر الاستبعاد.',
        )}
      </ReverseDialog>
    );
  }

  return (
    <Dialog
      wide
      title={a ? `${a.code} ${a.name}` : tr('أصل')}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="t-btn t-btn-ghost" onClick={onClose}>
            {tr('إغلاق')}
          </button>
          {a?.status === 'active' && !a.disposal && can(access, 'fixed_assets.assets.manage') ? (
            <>
              <button
                type="button"
                className="t-btn t-btn-secondary"
                onClick={() => setEditing(true)}
              >
                {tr('تعديل')}
              </button>
            </>
          ) : null}
          {a?.status === 'active' &&
          !a.disposal &&
          a.journalEntryId &&
          a.depreciation.length === 0 &&
          can(access, 'fixed_assets.assets.reverse_purchase') ? (
            <button
              type="button"
              className="t-btn t-btn-danger-quiet"
              onClick={() => setUndoing(true)}
            >
              {tr('عكس قيد الشراء')}
            </button>
          ) : null}
          {a?.status === 'active' && !a.disposal && can(access, 'fixed_assets.assets.dispose') ? (
            <button type="button" className="t-btn t-btn-danger" onClick={() => setDisposing(true)}>
              {tr('استبعاد الأصل')}
            </button>
          ) : null}
          {a?.status === 'disposed' && can(access, 'fixed_assets.assets.reverse_disposal') ? (
            <button type="button" className="t-btn t-btn-danger" onClick={() => setReversing(true)}>
              {tr('عكس الاستبعاد')}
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
            {tr(METHOD[a.method])} ·{' '}
            {tr('{done} من {life} شهرًا', { done: a.monthsDepreciated, life: a.usefulLifeMonths })} ·{' '}
            {tr('اقتناء {date}', { date: formatDate(a.acquisitionDate) })} ·{' '}
            {tr('بداية الإهلاك {date}', { date: formatDate(a.depreciationStart) })}
          </p>
          <p>
            {tr('التكلفة')} <span className="t-num">{money(a.cost, currency)}</span> ·{' '}
            {tr('الخردة')} <span className="t-num">{money(a.salvageValue, currency)}</span> ·{' '}
            {tr('المتراكم')} <span className="t-num">{money(a.accumulated, currency)}</span> ·{' '}
            {tr('القيمة الدفترية')}{' '}
            <b className="t-num">{money(sub(a.cost, a.accumulated), currency)}</b>
          </p>
          {a.disposal ? (
            <p>
              {a.disposal.status === 'posted'
                ? tr('استُبعد في')
                : tr('استبعاد بانتظار الموافقة بتاريخ')}{' '}
              {formatDate(a.disposal.date)} · {tr('قيمة البيع')}{' '}
              <span className="t-num">{money(a.disposal.proceeds, currency)}</span> ·{' '}
              {a.disposal.reason}
            </p>
          ) : null}
          {a.depreciation.length === 0 ? (
            <p className="t-muted">{tr('لم يُسجّل إهلاك لهذا الأصل بعد.')}</p>
          ) : (
            <div className="t-tablewrap">
              <table className="t-table">
                <thead>
                  <tr>
                    <th>{tr('الشهر')}</th>
                    <th className="n">{tr('الإهلاك')}</th>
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

function Edit({
  asset,
  onClose,
  onDone,
}: {
  asset: AssetDetail;
  onClose: () => void;
  onDone: () => void;
}) {
  const [name, setName] = useState(asset.name);
  const [code, setCode] = useState(asset.code);
  const [cost, setCost] = useState(asset.cost);
  const [salvage, setSalvage] = useState(asset.salvageValue);
  const [life, setLife] = useState(String(asset.usefulLifeMonths));
  const [start, setStart] = useState(asset.depreciationStart);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Figures are fixed once depreciated; the cost also once its purchase entry is posted.
  const figures = asset.depreciation.length === 0;
  const priced = figures && !asset.journalEntryId;
  const valid = !!name.trim() && !!code.trim() && Number(life) > 0 && !!start;

  async function save() {
    setBusy(true);
    setError(null);
    try {
      await api(`/v1/fixed-assets/assets/${asset.id}`, {
        method: 'PATCH',
        body: {
          name: name.trim(),
          code: code.trim(),
          ...(figures
            ? {
                salvageValue: salvage.trim() || '0',
                usefulLifeMonths: Number(life),
                depreciationStart: start,
              }
            : {}),
          ...(priced ? { cost: cost.trim() } : {}),
        },
      });
      onDone();
    } catch (err) {
      setError(errorText(err, ASSETS_ERRORS));
      setBusy(false);
    }
  }

  return (
    <Dialog
      wide
      title={tr('تعديل {name}', { name: asset.name })}
      onClose={onClose}
      footer={<DialogButtons onClose={onClose} onSave={save} disabled={busy || !valid} />}
    >
      {error ? <Alert tone="bad" title={error} /> : null}
      <div style={grid}>
        <Field label={tr('الاسم')} value={name} onChange={(e) => setName(e.target.value)} />
        <Field
          label={tr('الرمز')}
          dir="ltr"
          value={code}
          onChange={(e) => setCode(e.target.value)}
        />
        <Field
          label={tr('التكلفة')}
          dir="ltr"
          inputMode="decimal"
          disabled={!priced}
          value={cost}
          onChange={(e) => setCost(e.target.value)}
        />
        <Field
          label={tr('الخردة')}
          dir="ltr"
          inputMode="decimal"
          disabled={!figures}
          value={salvage}
          onChange={(e) => setSalvage(e.target.value)}
        />
        <Field
          label={tr('العمر الإنتاجي بالأشهر')}
          dir="ltr"
          inputMode="numeric"
          disabled={!figures}
          value={life}
          onChange={(e) => setLife(e.target.value)}
        />
        <Field
          label={tr('بداية الإهلاك')}
          type="date"
          disabled={!figures}
          value={start}
          onChange={(e) => setStart(e.target.value)}
        />
      </div>
      {!priced ? (
        <p className="t-muted">
          {tr('لتغيير تكلفة أصل له قيد شراء: اعكس القيد ثم سجّل الأصل من جديد.')}
        </p>
      ) : null}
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
          ? tr('استُبعد الأصل ورُحّل القيد.')
          : tr('أُرسل الاستبعاد للموافقة. يُرحَّل بعد اعتماده.'),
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
      title={tr('استبعاد {name}', { name: asset.name })}
      onClose={onClose}
      footer={
        <DialogButtons
          onClose={onClose}
          onSave={save}
          disabled={busy || !valid}
          label={confirming ? tr('تأكيد الاستبعاد') : tr('استبعاد')}
        />
      }
    >
      {error ? <Alert tone="bad" title={error} /> : null}
      {!accounts.data ? (
        <Pending error={accounts.error} retry={accounts.reload} />
      ) : (
        <div style={grid}>
          <Field
            label={tr('تاريخ الاستبعاد')}
            type="date"
            value={date}
            onChange={(e) => setDate(e.target.value)}
          />
          <Field
            label={tr('قيمة البيع قبل الضريبة')}
            inputMode="decimal"
            dir="ltr"
            value={proceeds}
            onChange={(e) => setProceeds(e.target.value)}
          />
          <Field
            label={tr('ضريبة البيع')}
            inputMode="decimal"
            dir="ltr"
            value={vat}
            onChange={(e) => setVat(e.target.value)}
          />
          {sold ? (
            <SelectField
              label={tr('حساب التحصيل')}
              value={proceedsAccountId}
              onChange={(e) => setProceedsAccountId(e.target.value)}
            >
              <AccountOptions accounts={accounts.data} types={['asset']} />
            </SelectField>
          ) : null}
          <SelectField
            label={tr('حساب الأرباح والخسائر')}
            value={gainLossAccountId}
            onChange={(e) => setGainLossAccountId(e.target.value)}
          >
            <AccountOptions accounts={accounts.data} types={['revenue', 'expense']} />
          </SelectField>
          <Field
            label={tr('السبب')}
            maxLength={500}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
          />
        </div>
      )}
      {amounts ? (
        <p role="status">
          {compare(gain, '0') < 0 ? tr('خسارة الاستبعاد ') : tr('ربح الاستبعاد ')}
          <b className="t-num">{money(gain.replace('-', ''), currency)}</b>
        </p>
      ) : null}
      {confirming ? (
        <Alert tone="warn" title={tr('الاستبعاد يُخرج الأصل من الخدمة ويرحّل قيده.')} />
      ) : null}
    </Dialog>
  );
}

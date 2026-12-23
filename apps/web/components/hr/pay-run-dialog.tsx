'use client';

import { add } from '@trova/money';
import { useState } from 'react';
import { api } from '../../lib/api';
import { today } from '../../lib/ledger';
import { AccountOptions, DialogButtons, grid, loadAccounts, useLoad } from '../purchases/common';
import { useMoney } from '../sales/common';
import { Alert, Dialog, Field, SelectField } from '../ui';
import { RUNS, useSave, type Run } from './data';
import { tr } from '../../lib/i18n';

const methodOf = (s: Run['slips'][number]) => s.employee.pay?.payMethod ?? 'bank';

/** Pays the chosen people from one cash or bank account. */
export function PayRunDialog({
  run,
  onClose,
  onPaid,
}: {
  run: Run;
  onClose: () => void;
  onPaid: () => void;
}) {
  const { money, currency } = useMoney();
  const accounts = useLoad(loadAccounts);
  const due = run.slips.filter((s) => !s.paid && Number(s.net) > 0);
  const [accountId, setAccountId] = useState('');
  const [date, setDate] = useState(today());
  const [chosen, setChosen] = useState(new Set(due.map((s) => s.id)));
  const { busy, error, save } = useSave();
  const total = add('0', ...due.filter((s) => chosen.has(s.id)).map((s) => s.net));
  const pick = (method: string) =>
    setChosen(new Set(due.filter((s) => !method || methodOf(s) === method).map((s) => s.id)));
  const mixed = new Set(due.map(methodOf)).size > 1;
  return (
    <Dialog
      wide
      title={tr('صرف الرواتب', undefined, 'do')}
      onClose={onClose}
      footer={
        <DialogButtons
          onClose={onClose}
          label={tr('صرف {amount} {currency}', { amount: money(total), currency })}
          disabled={busy || !accountId || !date || chosen.size === 0}
          onSave={() =>
            void save(async () => {
              await api(`${RUNS}/${run.id}/payments`, {
                method: 'POST',
                body: { date, accountId, slipIds: [...chosen] },
              });
              onPaid();
            })
          }
        />
      }
    >
      {(error ?? accounts.error) ? <Alert tone="bad" title={(error ?? accounts.error)!} /> : null}
      <p>{tr('يسجل البرنامج قيد الصرف فقط. التحويل نفسه تنفذه من البنك أو الصندوق.')}</p>
      <div style={grid}>
        <SelectField
          label={tr('من حساب')}
          value={accountId}
          onChange={(e) => setAccountId(e.target.value)}
        >
          <AccountOptions accounts={accounts.data ?? []} types={['asset']} />
        </SelectField>
        <Field
          label={tr('تاريخ الصرف')}
          type="date"
          value={date}
          onChange={(e) => setDate(e.target.value)}
        />
        {mixed ? (
          <SelectField label={tr('اختيار سريع')} onChange={(e) => pick(e.target.value)}>
            <option value="">{tr('الكل')}</option>
            <option value="bank">{tr('تحويل بنكي فقط')}</option>
            <option value="cash">{tr('نقدًا فقط')}</option>
          </SelectField>
        ) : null}
      </div>
      <div className="t-tablewrap" style={{ maxHeight: 260, overflowY: 'auto' }}>
        <table className="t-table">
          <tbody>
            {due.map((s) => (
              <tr key={s.id}>
                <td>
                  <label className="t-row">
                    <input
                      type="checkbox"
                      checked={chosen.has(s.id)}
                      onChange={() =>
                        setChosen((c) => {
                          const next = new Set(c);
                          if (!next.delete(s.id)) next.add(s.id);
                          return next;
                        })
                      }
                    />
                    {s.employee.nameAr}
                  </label>
                </td>
                <td>{methodOf(s) === 'cash' ? tr('نقدًا') : tr('تحويل بنكي')}</td>
                <td className="n t-num">{money(s.net)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Dialog>
  );
}

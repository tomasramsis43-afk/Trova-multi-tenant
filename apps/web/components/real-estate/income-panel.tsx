'use client';

import { add, compare } from '@trova/money';
import Link from 'next/link';
import { useState } from 'react';
import { api } from '../../lib/api';
import { currencyLabel } from '../../lib/format';
import { tr } from '../../lib/i18n';
import { today } from '../../lib/ledger';
import { Messages, Segments, useLoad, useMoney } from '../sales/common';
import { Empty, Loading } from '../ui';
import { RE, type IncomeRow } from './data';

type Period = 'month' | 'year' | 'all';

/** «الماليات» for a property office: what each property brought in, and what of it is its own. */
export function IncomePanel() {
  const { money, currency } = useMoney();
  const [period, setPeriod] = useState<Period>('month');
  const from = { month: `${today().slice(0, 8)}01`, year: `${today().slice(0, 4)}-01-01`, all: '' }[
    period
  ];
  const range = from ? `?from=${from}&to=${today()}` : '';
  const found = useLoad(
    () => api<IncomeRow[]>(`${RE}/income${range}`).then((rows) => ({ range, rows })),
    range,
  );
  const rows = found.data?.range === range ? found.data.rows : undefined;
  const mine = (r: IncomeRow) => add(r.rent, r.sales);
  const got = (r: IncomeRow) => add(mine(r), r.forOwner);

  return (
    <section className="t-panel" aria-labelledby="h-income">
      <div className="t-panel-b t-stack">
        <h2 id="h-income">{tr('تحصيل كل عقار')}</h2>
        <Segments<Period>
          label={tr('الفترة')}
          value={period}
          onChange={setPeriod}
          options={[
            ['month', tr('هذا الشهر')],
            ['year', tr('هذه السنة')],
            ['all', tr('كل المدة')],
          ]}
        />
        <Messages error={found.error} />
        {rows?.length ? (
          <p>
            <b className="t-num">{money(add('0', ...rows.map(got)))}</b> {currencyLabel(currency)}
          </p>
        ) : null}
        <small className="t-muted">{tr('المقبوض قبل خصم أي مبالغ رُدّت للعملاء.')}</small>
      </div>
      {!rows ? (
        found.error ? null : (
          <Loading />
        )
      ) : rows.length === 0 ? (
        <Empty title={tr('لا يوجد تحصيل في هذه الفترة')} icon="info" />
      ) : (
        <ul className="t-cards">
          {rows.map((r) => (
            <li key={r.id}>
              <span className="t-row">
                <Link href="/realestate">{r.name}</Link>
                <b className="t-num">{money(got(r))}</b>
              </span>
              {compare(r.forOwner, '0') > 0 ? (
                <small className="t-muted">
                  {tr('منها {amount} للمالك {owner}، وأتعابك عنها {fee}', {
                    amount: money(r.forOwner),
                    owner: r.owner ?? '',
                    fee: money(r.fee),
                  })}
                </small>
              ) : null}
              {compare(r.sales, '0') > 0 ? (
                <small className="t-muted">
                  {tr('منها {amount} من بيع وحدات', { amount: money(r.sales) })}
                </small>
              ) : null}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

'use client';

import { useState } from 'react';
import { sub } from '@trova/money';
import { AssetDialog } from '../../../components/assets/asset-dialog';
import { ImportLink } from '../../../components/import/import-link';
import { NewAsset } from '../../../components/assets/new-asset';
import type { Asset } from '../../../components/assets/types';
import { Pending, money, useLoad } from '../../../components/purchases/common';
import { Alert, Empty, Loading } from '../../../components/ui';
import { api } from '../../../lib/api';
import { formatDate } from '../../../lib/format';
import { ASSETS_ERRORS } from '../../../lib/messages/assets';
import { can } from '../../../lib/nav';
import { useSession } from '../../../lib/session';
import { tr } from '../../../lib/i18n';

export default function AssetsPage() {
  const { access } = useSession();
  const currency = access.company.baseCurrency;
  const [status, setStatus] = useState('');
  const [creating, setCreating] = useState(false);
  const [showing, setShowing] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const list = useLoad(
    () => api<Asset[]>(`/v1/fixed-assets/assets?limit=5000${status ? `&status=${status}` : ''}`),
    status,
    ASSETS_ERRORS,
  );

  return (
    <>
      <div className="t-ph">
        <div>
          <h1>{tr('سجل الأصول الثابتة')}</h1>
          <p className="t-muted">
            {list.data
              ? tr('{n} أصلًا', { n: list.data.length }, list.data.length === 1 ? 'one' : undefined)
              : ' '}
          </p>
        </div>
        {can(access, 'fixed_assets.assets.manage') ? (
          <div className="t-row t-push">
            <ImportLink kind="assets" />
            <button
              type="button"
              className="t-btn t-btn-primary"
              onClick={() => {
                setNotice(null);
                setCreating(true);
              }}
            >
              {tr('أصل جديد')}
            </button>
          </div>
        ) : null}
      </div>
      {notice ? <Alert tone="info" title={notice} /> : null}
      {list.error && list.data ? <Alert tone="bad" title={list.error} /> : null}
      <section className="t-panel">
        <div className="t-panel-h">
          <div className="t-seg" role="group" aria-label={tr('الحالة')}>
            {[
              ['', tr('الكل')],
              ['active', tr('في الخدمة')],
              ['disposed', tr('مستبعدة')],
              ['reversed', tr('شراء معكوس')],
            ].map(([value, text]) => (
              <button
                key={value || 'all'}
                type="button"
                aria-pressed={status === value}
                onClick={() => setStatus(value!)}
              >
                {text}
              </button>
            ))}
          </div>
        </div>
        {!list.data ? (
          list.error ? (
            <Pending error={list.error} retry={list.reload} />
          ) : (
            <Loading />
          )
        ) : list.data.length === 0 ? (
          <Empty title={tr('لا توجد أصول')} icon="info" />
        ) : (
          <div className="t-tablewrap">
            <table className="t-table">
              <thead>
                <tr>
                  <th>{tr('الرمز')}</th>
                  <th>{tr('الأصل')}</th>
                  <th>{tr('الاقتناء')}</th>
                  <th className="n">{tr('التكلفة')}</th>
                  <th className="n">{tr('مجمع الإهلاك')}</th>
                  <th className="n">{tr('القيمة الدفترية')}</th>
                  <th>{tr('الحالة')}</th>
                </tr>
              </thead>
              <tbody>
                {list.data.map((a) => (
                  <tr key={a.id}>
                    <td>
                      <button
                        type="button"
                        className="t-btn t-btn-ghost t-btn-sm"
                        onClick={() => setShowing(a.id)}
                      >
                        <span className="t-num">{a.code}</span>
                      </button>
                    </td>
                    <td>{a.name}</td>
                    <td className="t-num">{formatDate(a.acquisitionDate)}</td>
                    <td className="n t-num">{money(a.cost, currency)}</td>
                    <td className="n t-num">{money(a.accumulated, currency)}</td>
                    <td className="n t-num">{money(sub(a.cost, a.accumulated), currency)}</td>
                    <td>
                      <span className={`t-badge ${a.status === 'active' ? 'is-ok' : ''}`}>
                        {a.status === 'active' ? tr('في الخدمة') : tr('مستبعد')}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
      {creating ? (
        <NewAsset
          onClose={() => setCreating(false)}
          onSaved={() => {
            setCreating(false);
            setNotice(tr('سُجّل الأصل.'));
            list.reload();
          }}
        />
      ) : null}
      {showing ? (
        <AssetDialog id={showing} onClose={() => setShowing(null)} onChanged={list.reload} />
      ) : null}
    </>
  );
}

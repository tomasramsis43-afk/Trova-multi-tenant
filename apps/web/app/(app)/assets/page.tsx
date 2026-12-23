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
          <h1>سجل الأصول الثابتة</h1>
          <p className="t-muted">{list.data ? `${list.data.length} أصلًا` : ' '}</p>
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
              أصل جديد
            </button>
          </div>
        ) : null}
      </div>
      {notice ? <Alert tone="info" title={notice} /> : null}
      {list.error && list.data ? <Alert tone="bad" title={list.error} /> : null}
      <section className="t-panel">
        <div className="t-panel-h">
          <div className="t-seg" role="group" aria-label="الحالة">
            {[
              ['', 'الكل'],
              ['active', 'في الخدمة'],
              ['disposed', 'مستبعدة'],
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
          <Empty title="لا توجد أصول" icon="info" />
        ) : (
          <div className="t-tablewrap">
            <table className="t-table">
              <thead>
                <tr>
                  <th>الرمز</th>
                  <th>الأصل</th>
                  <th>الاقتناء</th>
                  <th className="n">التكلفة</th>
                  <th className="n">مجمع الإهلاك</th>
                  <th className="n">القيمة الدفترية</th>
                  <th>الحالة</th>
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
                        {a.status === 'active' ? 'في الخدمة' : 'مستبعد'}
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
            setNotice('سُجّل الأصل.');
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

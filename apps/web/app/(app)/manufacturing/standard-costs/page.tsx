'use client';

import {
  FailureAlert,
  MFG,
  useMfgAccess,
  useMfgSave,
  type StandardRow,
} from '../../../../components/manufacturing/data';
import { Pending, useLoad } from '../../../../components/purchases/common';
import { Alert, Empty } from '../../../../components/ui';
import { api } from '../../../../lib/api';
import { formatDate } from '../../../../lib/format';
import { MANUFACTURING_ERRORS } from '../../../../lib/messages/manufacturing';
import { tr } from '../../../../lib/i18n';

export default function StandardCostsPage() {
  const { may } = useMfgAccess();
  const list = useLoad(() => api<StandardRow[]>(`${MFG}/standard-costs`), '', MANUFACTURING_ERRORS);
  const { busy, failure, save } = useMfgSave();
  const rows = list.data;

  return (
    <>
      <div className="t-ph">
        <div>
          <h1>{tr('التكلفة المعيارية')}</h1>
          <p className="t-muted">
            {tr(
              'تُثبَّت من قائمة المكونات بأسعار اليوم، وتظهر انحرافات كل أمر عنها في صفحته. تقييم المخزون يبقى بالتكلفة الفعلية.',
            )}
          </p>
        </div>
      </div>
      <FailureAlert failure={failure} />
      {list.error && rows ? <Alert tone="bad" title={list.error} /> : null}
      {!rows ? (
        <Pending error={list.error} retry={list.reload} />
      ) : (
        <section className="t-panel">
          {rows.length === 0 ? (
            <Empty title={tr('لا توجد منتجات لها قائمة مكونات')} />
          ) : (
            <div className="t-tablewrap">
              <table className="t-table">
                <thead>
                  <tr>
                    <th>{tr('المنتج')}</th>
                    <th className="n">{tr('المعياري للوحدة')}</th>
                    <th>{tr('تاريخ التثبيت')}</th>
                    <th className="n">{tr('بأسعار اليوم')}</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {rows.map((r) => (
                    <tr key={r.itemId}>
                      <td style={{ minWidth: 150 }}>
                        {r.nameAr} <span className="t-muted">({r.baseUnit})</span>
                      </td>
                      <td className="n t-num">{r.standard?.unitCost ?? ''}</td>
                      <td className="t-num">
                        {r.standard ? formatDate(r.standard.setAt.slice(0, 10)) : ''}
                      </td>
                      <td className="n t-num">
                        {r.current ?? (
                          <span className="t-badge is-warn">{tr('مادة بلا تكلفة')}</span>
                        )}
                      </td>
                      <td>
                        {may('recipes.manage') && r.current ? (
                          <button
                            type="button"
                            className="t-btn t-btn-ghost t-btn-sm"
                            disabled={busy}
                            onClick={() =>
                              void save(async () => {
                                await api(`${MFG}/standard-costs/${r.itemId}`, { method: 'POST' });
                                list.reload();
                              })
                            }
                          >
                            {r.standard ? tr('تحديث المعيار') : tr('تثبيت المعيار')}
                          </button>
                        ) : null}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}
    </>
  );
}

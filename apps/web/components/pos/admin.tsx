'use client';

import { useState } from 'react';
import { ApiError, api } from '../../lib/api';
import { formatDateTime } from '../../lib/format';
import { POS_ERRORS, POS_FLAG } from '../../lib/messages/pos';
import { useSession } from '../../lib/session';
import type { PosDeviceView, PosRefusedSaleView, PosSaleView } from '../../lib/types';
import { ConfirmDialog, Pending, errorText, money, useLoad } from '../purchases/common';
import { Alert, Dialog, Empty } from '../ui';
import { tr } from '../../lib/i18n';

/** The most rows the API gives. */
const LIMIT = 200;

type Notice = { tone: 'info' | 'bad'; title: string; text?: string };
type Codes = Map<string, string>;

const reason = (code: string) => errorText(new ApiError(0, code), POS_ERRORS);

/** The number printed on the receipt. */
const saleNo = (codes: Codes, deviceId: string, seq: number) =>
  `${codes.get(deviceId) ?? tr('؟')}-${seq}`;

function Capped({ count }: { count: number }) {
  return count >= LIMIT ? (
    <div className="t-panel-f t-muted">{tr('تظهر أحدث {limit} بيعة فقط.', { limit: LIMIT })}</div>
  ) : null;
}

export function DevicesPanel({
  devices,
  error,
  reload,
  manage,
}: {
  devices: PosDeviceView[] | null;
  error: string | null;
  reload: () => void;
  manage: boolean;
}) {
  const [revoking, setRevoking] = useState<PosDeviceView | null>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);

  async function revoke(d: PosDeviceView) {
    setBusy(true);
    setFailed(null);
    try {
      await api(`/v1/pos/devices/${d.id}/revoke`, { method: 'POST' });
    } catch (err) {
      setFailed(errorText(err, POS_ERRORS));
    } finally {
      setRevoking(null);
      setBusy(false);
      reload();
    }
  }

  return (
    <section className="t-panel" aria-labelledby="pos-devices">
      <div className="t-panel-h">
        <h2 id="pos-devices" style={{ margin: 0, fontSize: 16 }}>
          {tr('الأجهزة المسجلة')}
        </h2>
      </div>
      {failed ? <Alert tone="bad" title={failed} /> : null}
      {error && devices ? <Alert tone="bad" title={error} /> : null}
      {!devices ? (
        <Pending error={error} retry={reload} />
      ) : devices.length === 0 ? (
        <Empty title={tr('لا توجد أجهزة مسجلة')} icon="info">
          {tr('سجّل الجهاز من شاشة الكاشير على الجهاز نفسه.')}
        </Empty>
      ) : (
        <div className="t-tablewrap">
          <table className="t-table">
            <thead>
              <tr>
                <th>{tr('الرمز')}</th>
                <th>{tr('الاسم')}</th>
                <th>{tr('المستودع')}</th>
                <th>{tr('تاريخ التسجيل')}</th>
                <th>{tr('الحالة')}</th>
                {manage ? <th /> : null}
              </tr>
            </thead>
            <tbody>
              {devices.map((d) => (
                <tr key={d.id}>
                  <td className="t-num">{d.code}</td>
                  <td>{d.name}</td>
                  <td>{d.warehouse ?? ''}</td>
                  <td className="t-num">{formatDateTime(d.createdAt)}</td>
                  <td>
                    <span className={`t-badge ${d.isActive ? 'is-ok' : 'is-bad'}`}>
                      {d.isActive ? tr('نشط') : tr('موقوف')}
                    </span>
                    {d.revokedAt ? (
                      <span className="t-sub t-num">{formatDateTime(d.revokedAt)}</span>
                    ) : null}
                  </td>
                  {manage ? (
                    <td>
                      {d.isActive ? (
                        <button
                          type="button"
                          className="t-btn t-btn-danger-quiet t-btn-sm"
                          aria-label={tr('إيقاف الجهاز {code}', { code: d.code })}
                          onClick={() => setRevoking(d)}
                        >
                          {tr('إيقاف', undefined, 'action')}
                        </button>
                      ) : null}
                    </td>
                  ) : null}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {revoking ? (
        <ConfirmDialog
          title={tr('إيقاف {name} ({code})', { name: revoking.name, code: revoking.code })}
          confirm={tr('إيقاف الجهاز')}
          danger
          busy={busy}
          onConfirm={() => void revoke(revoking)}
          onClose={() => setRevoking(null)}
        >
          {tr(
            'الإيقاف نهائي، ولن يستطيع الجهاز البيع بعده. المبيعات التي تمت قبل الإيقاف ولم تصل بعد ستنتظر مراجعتك قبل ترحيلها، لذلك زامن الجهاز وأغلق ورديته أولًا إن أمكن.',
          )}
        </ConfirmDialog>
      ) : null}
    </section>
  );
}

export function SalesPanel({ codes, manage }: { codes: Codes; manage: boolean }) {
  const { access } = useSession();
  const { data, error, reload } = useLoad(
    async () => {
      const rows = await Promise.all(
        (['failed', 'review'] as const).map((status) =>
          api<PosSaleView[]>(`/v1/pos/sales?status=${status}&limit=${LIMIT}`),
        ),
      );
      return {
        most: Math.max(...rows.map((r) => r.length)),
        sales: rows.flat().sort((a, b) => b.soldAt.localeCompare(a.soldAt)),
      };
    },
    '',
    POS_ERRORS,
  );
  const [approving, setApproving] = useState<PosSaleView | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);

  async function retry(s: PosSaleView) {
    const no = saleNo(codes, s.deviceId, s.seq);
    setBusy(s.id);
    setNotice(null);
    try {
      // Answers 200 also when the sale still cannot post, with the reason inside.
      const res = await api<{ status: string; errorCode?: string }>(`/v1/pos/sales/${s.id}/retry`, {
        method: 'POST',
      });
      setNotice(
        res.status === 'posted'
          ? { tone: 'info', title: tr('رُحّلت البيعة {no}.', { no }) }
          : {
              tone: 'bad',
              title: tr('لم تُرحّل البيعة {no}', { no }),
              text: reason(res.errorCode ?? 'POST_FAILED'),
            },
      );
    } catch (err) {
      setNotice({
        tone: 'bad',
        title: tr('لم تُرحّل البيعة {no}', { no }),
        text: errorText(err, POS_ERRORS),
      });
    } finally {
      setApproving(null);
      setBusy(null);
      reload();
    }
  }

  return (
    <section className="t-panel" aria-labelledby="pos-sales">
      <div className="t-panel-h">
        <h2 id="pos-sales" style={{ margin: 0, fontSize: 16 }}>
          {tr('مبيعات تحتاج مراجعة')}
        </h2>
        <span className="t-muted" style={{ fontSize: 13 }}>
          {tr('وصلت من الجهاز ولم تدخل الحسابات بعد')}
        </span>
      </div>
      {notice ? (
        <Alert tone={notice.tone} title={notice.title}>
          {notice.text}
        </Alert>
      ) : null}
      {error && data ? <Alert tone="bad" title={error} /> : null}
      {!data ? (
        <Pending error={error} retry={reload} />
      ) : data.sales.length === 0 ? (
        <Empty title={tr('كل المبيعات رُحّلت')} />
      ) : (
        <div className="t-tablewrap">
          <table className="t-table">
            <thead>
              <tr>
                <th>{tr('البيعة')}</th>
                <th>{tr('وقت البيع')}</th>
                <th className="n">{tr('الإجمالي')}</th>
                <th>{tr('الحالة')}</th>
                <th>{tr('السبب')}</th>
                <th>{tr('ملاحظات')}</th>
                {manage ? <th /> : null}
              </tr>
            </thead>
            <tbody>
              {data.sales.map((s) => {
                const no = saleNo(codes, s.deviceId, s.seq);
                const held = s.status === 'review';
                const notes = [
                  ...s.flags.map((f) => tr(POS_FLAG[f] ?? f)),
                  ...(s.late ? [tr('وصلت متأخرة')] : []),
                ];
                return (
                  <tr key={s.id}>
                    <td className="t-num" dir="ltr" style={{ textAlign: 'start' }}>
                      {no}
                      {s.kind === 'return' ? <span className="t-badge">{tr('مرتجع')}</span> : null}
                    </td>
                    <td className="t-num">{formatDateTime(s.soldAt)}</td>
                    <td className="n t-num">{money(s.total, access.company.baseCurrency)}</td>
                    <td>
                      <span className={`t-badge ${held ? 'is-warn' : 'is-bad'}`}>
                        {held ? tr('قيد المراجعة') : tr('لم تُرحّل')}
                      </span>
                    </td>
                    <td>{s.errorCode ? reason(s.errorCode) : ''}</td>
                    <td>
                      <div className="t-row" style={{ flexWrap: 'wrap' }}>
                        {notes.map((n) => (
                          <span key={n} className="t-badge is-warn">
                            {n}
                          </span>
                        ))}
                      </div>
                    </td>
                    {manage ? (
                      <td>
                        <button
                          type="button"
                          className="t-btn t-btn-secondary t-btn-sm"
                          aria-label={`${held ? tr('اعتماد وترحيل') : tr('إعادة ترحيل')} ${no}`}
                          disabled={busy !== null}
                          aria-busy={busy === s.id}
                          onClick={() => (held ? setApproving(s) : void retry(s))}
                        >
                          {held ? tr('اعتماد وترحيل') : tr('إعادة ترحيل')}
                        </button>
                      </td>
                    ) : null}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      <Capped count={data?.most ?? 0} />
      {approving ? (
        <ConfirmDialog
          title={tr(approving.kind === 'return' ? 'ترحيل المرتجع {no}' : 'ترحيل البيعة {no}', {
            no: saleNo(codes, approving.deviceId, approving.seq),
          })}
          confirm={tr('اعتماد وترحيل')}
          busy={busy !== null}
          onConfirm={() => void retry(approving)}
          onClose={() => setApproving(null)}
        >
          {approving.kind === 'return'
            ? tr(
                'وصل هذا المرتجع بعد إيقاف جهازه. تأكد أن البضاعة رجعت وأن المبلغ دُفع للعميل، فالترحيل يصدر إشعارًا دائنًا ويخصم المبلغ المردود ويعيد الكمية للمخزون.',
              )
            : tr(
                'وصلت هذه البيعة بعد إيقاف جهازها. تأكد أنها بيعة حقيقية وأن مبلغها وصل، فالترحيل يصدر فاتورة وسند قبض ويخصم المخزون.',
              )}
        </ConfirmDialog>
      ) : null}
    </section>
  );
}

const RETURN_STATUS: Record<PosSaleView['status'], { text: string; tone: string }> = {
  posted: { text: 'مرحّل', tone: 'is-ok' },
  pending: { text: 'بانتظار الترحيل', tone: 'is-warn' },
  review: { text: 'قيد المراجعة', tone: 'is-warn' },
  failed: { text: 'لم يُرحّل', tone: 'is-bad' },
};

/** Every return: cash that left a drawer is worth a look even when it posted. */
export function ReturnsPanel({ codes }: { codes: Codes }) {
  const { access } = useSession();
  const { data, error, reload } = useLoad(
    () => api<PosSaleView[]>(`/v1/pos/sales?kind=return&limit=${LIMIT}`),
    '',
    POS_ERRORS,
  );
  return (
    <section className="t-panel" aria-labelledby="pos-returns">
      <div className="t-panel-h">
        <h2 id="pos-returns" style={{ margin: 0, fontSize: 16 }}>
          {tr('المرتجعات')}
        </h2>
        <span className="t-muted" style={{ fontSize: 13 }}>
          {tr('مبالغ رُدّت من الكاشير')}
        </span>
      </div>
      {error && data ? <Alert tone="bad" title={error} /> : null}
      {!data ? (
        <Pending error={error} retry={reload} />
      ) : data.length === 0 ? (
        <Empty title={tr('لا توجد مرتجعات')} />
      ) : (
        <div className="t-tablewrap">
          <table className="t-table">
            <thead>
              <tr>
                <th>{tr('المرتجع', undefined, 'doc')}</th>
                <th>{tr('من البيعة')}</th>
                <th>{tr('الوقت')}</th>
                <th className="n">{tr('المبلغ')}</th>
                <th>{tr('طريقة الرد')}</th>
                <th>{tr('الحالة')}</th>
              </tr>
            </thead>
            <tbody>
              {data.map((r) => (
                <tr key={r.id}>
                  <td className="t-num" dir="ltr" style={{ textAlign: 'start' }}>
                    {saleNo(codes, r.deviceId, r.seq)}
                  </td>
                  <td className="t-num" dir="ltr" style={{ textAlign: 'start' }}>
                    {r.original ? saleNo(codes, r.original.deviceId, r.original.seq) : tr('؟')}
                  </td>
                  <td className="t-num">{formatDateTime(r.soldAt)}</td>
                  <td className="n t-num">{money(r.total, access.company.baseCurrency)}</td>
                  <td>{Number(r.nonCash) > 0 ? tr('غير نقدي') : tr('نقدًا')}</td>
                  <td>
                    <span className={`t-badge ${RETURN_STATUS[r.status].tone}`}>
                      {tr(RETURN_STATUS[r.status].text)}
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <Capped count={data?.length ?? 0} />
    </section>
  );
}

/** Posted, but the price, discount or returns wanted a manager's look. */
export function FlaggedPanel({ codes, manage }: { codes: Codes; manage: boolean }) {
  const { access } = useSession();
  const { data, error, reload } = useLoad(
    () => api<PosSaleView[]>(`/v1/pos/sales?flagged=1&limit=${LIMIT}`),
    '',
    POS_ERRORS,
  );
  const [busy, setBusy] = useState<string | null>(null);
  const [failed, setFailed] = useState<string | null>(null);

  async function approve(s: PosSaleView) {
    setBusy(s.id);
    setFailed(null);
    try {
      await api(`/v1/pos/sales/${s.id}/approve`, { method: 'POST' });
    } catch (err) {
      setFailed(errorText(err, POS_ERRORS));
    } finally {
      setBusy(null);
      reload();
    }
  }

  // A server that has not been redeployed refuses the filter: nothing to show.
  if (!data?.length) return null;
  return (
    <section className="t-panel" aria-labelledby="pos-flagged">
      <div className="t-panel-h">
        <h2 id="pos-flagged" style={{ margin: 0, fontSize: 16 }}>
          {tr('مبيعات مرحّلة تحتاج اطلاع المدير')}
        </h2>
      </div>
      {(failed ?? error) ? <Alert tone="bad" title={failed ?? error!} /> : null}
      <div className="t-tablewrap">
        <table className="t-table">
          <thead>
            <tr>
              <th>{tr('البيعة')}</th>
              <th>{tr('وقت البيع')}</th>
              <th className="n">{tr('الإجمالي')}</th>
              <th>{tr('ملاحظات')}</th>
              {manage ? <th /> : null}
            </tr>
          </thead>
          <tbody>
            {data.map((s) => (
              <tr key={s.id}>
                <td className="t-num" dir="ltr" style={{ textAlign: 'start' }}>
                  {saleNo(codes, s.deviceId, s.seq)}
                  {s.kind === 'return' ? <span className="t-badge">{tr('مرتجع')}</span> : null}
                </td>
                <td className="t-num">{formatDateTime(s.soldAt)}</td>
                <td className="n t-num">{money(s.total, access.company.baseCurrency)}</td>
                <td>
                  {s.flags.map((f) => (
                    <span key={f} className="t-badge is-warn">
                      {tr(POS_FLAG[f] ?? f)}
                    </span>
                  ))}
                </td>
                {manage ? (
                  <td>
                    <button
                      type="button"
                      className="t-btn t-btn-secondary t-btn-sm"
                      disabled={busy !== null}
                      aria-busy={busy === s.id}
                      onClick={() => void approve(s)}
                    >
                      {tr('اطلعت وأوافق')}
                    </button>
                  </td>
                ) : null}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <Capped count={data.length} />
    </section>
  );
}

/** What can be read of a refused sale. Nothing in it is trusted: it may be damaged or forged. */
function readPayload(payload: string): {
  isReturn?: boolean;
  seq?: number;
  total?: string;
  soldAt?: string;
} {
  try {
    const p = JSON.parse(payload) as Record<string, unknown> | null;
    return {
      isReturn: p?.kind === 'return',
      seq: typeof p?.seq === 'number' ? p.seq : undefined,
      total: typeof p?.total === 'string' ? p.total : undefined,
      soldAt: typeof p?.soldAt === 'string' ? p.soldAt : undefined,
    };
  } catch {
    return {};
  }
}

export function RefusedPanel({ codes }: { codes: Codes }) {
  const { access } = useSession();
  const { data, error, reload } = useLoad(
    () => api<PosRefusedSaleView[]>(`/v1/pos/refused-sales?limit=${LIMIT}`),
    '',
    POS_ERRORS,
  );
  const [detail, setDetail] = useState<PosRefusedSaleView | null>(null);

  return (
    <section className="t-panel" aria-labelledby="pos-refused">
      <div className="t-panel-h">
        <h2 id="pos-refused" style={{ margin: 0, fontSize: 16 }}>
          {tr('المبيعات المرفوضة')}
        </h2>
        <span className="t-muted" style={{ fontSize: 13 }}>
          {tr('محفوظة كما وصلت للمراجعة، ولا يمكن ترحيلها')}
        </span>
      </div>
      {error && data ? <Alert tone="bad" title={error} /> : null}
      {!data ? (
        <Pending error={error} retry={reload} />
      ) : data.length === 0 ? (
        <Empty title={tr('لا توجد مبيعات مرفوضة')} />
      ) : (
        <div className="t-tablewrap">
          <table className="t-table">
            <thead>
              <tr>
                <th>{tr('البيعة')}</th>
                <th>{tr('وقت الوصول')}</th>
                <th>{tr('وقت البيع')}</th>
                <th className="n">{tr('الإجمالي')}</th>
                <th>{tr('سبب الرفض')}</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {data.map((r) => {
                const p = readPayload(r.payload);
                return (
                  <tr key={r.id}>
                    <td className="t-num" dir="ltr" style={{ textAlign: 'start' }}>
                      {p.seq === undefined
                        ? (codes.get(r.deviceId) ?? tr('؟'))
                        : saleNo(codes, r.deviceId, p.seq)}
                      {p.isReturn ? <span className="t-badge">{tr('مرتجع')}</span> : null}
                    </td>
                    <td className="t-num">{formatDateTime(r.createdAt)}</td>
                    <td className="t-num">{formatDateTime(p.soldAt)}</td>
                    <td className="n t-num">
                      {p.total ? money(p.total, access.company.baseCurrency) : ''}
                    </td>
                    <td>{reason(r.errorCode)}</td>
                    <td>
                      <button
                        type="button"
                        className="t-btn t-btn-ghost t-btn-sm"
                        onClick={() => setDetail(r)}
                      >
                        {tr('التفاصيل')}
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      <Capped count={data?.length ?? 0} />
      {detail ? (
        <Dialog
          wide
          title={tr('البيعة كما أرسلها الجهاز')}
          onClose={() => setDetail(null)}
          footer={
            <button type="button" className="t-btn t-btn-secondary" onClick={() => setDetail(null)}>
              {tr('إغلاق')}
            </button>
          }
        >
          <p style={{ margin: 0 }}>{reason(detail.errorCode)}</p>
          {detail.cashier ? <p>{tr('الكاشير: {name}', { name: detail.cashier })}</p> : null}
          {detail.items?.length ? (
            <ul>
              {detail.items.map((i, n) => (
                <li key={n}>
                  {i.name ?? tr('صنف غير معروف')} × {i.qty}
                </li>
              ))}
            </ul>
          ) : null}
          <pre
            dir="ltr"
            style={{
              margin: 0,
              maxHeight: '50vh',
              overflow: 'auto',
              whiteSpace: 'pre-wrap',
              overflowWrap: 'anywhere',
              fontSize: 12,
              textAlign: 'start',
            }}
          >
            {detail.payload}
          </pre>
        </Dialog>
      ) : null}
    </section>
  );
}

'use client';

import { useState } from 'react';
import { ApiError, api } from '../../lib/api';
import { formatDateTime } from '../../lib/format';
import { POS_ERRORS, POS_FLAG } from '../../lib/messages/pos';
import { useSession } from '../../lib/session';
import type { PosDeviceView, PosRefusedSaleView, PosSaleView } from '../../lib/types';
import { ConfirmDialog, Pending, errorText, money, useLoad } from '../purchases/common';
import { Alert, Dialog, Empty } from '../ui';

/** The most rows the API gives. */
const LIMIT = 200;

type Notice = { tone: 'info' | 'bad'; title: string; text?: string };
type Codes = Map<string, string>;

const reason = (code: string) => errorText(new ApiError(0, code), POS_ERRORS);

/** The number printed on the receipt. */
const saleNo = (codes: Codes, deviceId: string, seq: number) =>
  `${codes.get(deviceId) ?? '؟'}-${seq}`;

function Capped({ count }: { count: number }) {
  return count >= LIMIT ? (
    <div className="t-panel-f t-muted">{`تظهر أحدث ${LIMIT} بيعة فقط.`}</div>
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
          الأجهزة المسجلة
        </h2>
      </div>
      {failed ? <Alert tone="bad" title={failed} /> : null}
      {error && devices ? <Alert tone="bad" title={error} /> : null}
      {!devices ? (
        <Pending error={error} retry={reload} />
      ) : devices.length === 0 ? (
        <Empty title="لا توجد أجهزة مسجلة" icon="info">
          سجّل الجهاز من شاشة الكاشير على الجهاز نفسه.
        </Empty>
      ) : (
        <div className="t-tablewrap">
          <table className="t-table">
            <thead>
              <tr>
                <th>الرمز</th>
                <th>الاسم</th>
                <th>المستودع</th>
                <th>تاريخ التسجيل</th>
                <th>الحالة</th>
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
                      {d.isActive ? 'نشط' : 'موقوف'}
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
                          aria-label={`إيقاف الجهاز ${d.code}`}
                          onClick={() => setRevoking(d)}
                        >
                          إيقاف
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
          title={`إيقاف ${revoking.name} (${revoking.code})`}
          confirm="إيقاف الجهاز"
          danger
          busy={busy}
          onConfirm={() => void revoke(revoking)}
          onClose={() => setRevoking(null)}
        >
          الإيقاف نهائي، ولن يستطيع الجهاز البيع بعده. المبيعات التي تمت قبل الإيقاف ولم تصل بعد
          ستنتظر مراجعتك قبل ترحيلها، لذلك زامن الجهاز وأغلق ورديته أولًا إن أمكن.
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
          ? { tone: 'info', title: `رُحّلت البيعة ${no}.` }
          : {
              tone: 'bad',
              title: `لم تُرحّل البيعة ${no}`,
              text: reason(res.errorCode ?? 'POST_FAILED'),
            },
      );
    } catch (err) {
      setNotice({
        tone: 'bad',
        title: `لم تُرحّل البيعة ${no}`,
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
          مبيعات تحتاج مراجعة
        </h2>
        <span className="t-muted" style={{ fontSize: 13 }}>
          وصلت من الجهاز ولم تدخل الحسابات بعد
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
        <Empty title="كل المبيعات رُحّلت" />
      ) : (
        <div className="t-tablewrap">
          <table className="t-table">
            <thead>
              <tr>
                <th>البيعة</th>
                <th>وقت البيع</th>
                <th className="n">الإجمالي</th>
                <th>الحالة</th>
                <th>السبب</th>
                <th>ملاحظات</th>
                {manage ? <th /> : null}
              </tr>
            </thead>
            <tbody>
              {data.sales.map((s) => {
                const no = saleNo(codes, s.deviceId, s.seq);
                const held = s.status === 'review';
                const notes = [
                  ...s.flags.map((f) => POS_FLAG[f] ?? f),
                  ...(s.late ? ['وصلت متأخرة'] : []),
                ];
                return (
                  <tr key={s.id}>
                    <td className="t-num" dir="ltr" style={{ textAlign: 'start' }}>
                      {no}
                      {s.kind === 'return' ? <span className="t-badge">مرتجع</span> : null}
                    </td>
                    <td className="t-num">{formatDateTime(s.soldAt)}</td>
                    <td className="n t-num">{money(s.total, access.company.baseCurrency)}</td>
                    <td>
                      <span className={`t-badge ${held ? 'is-warn' : 'is-bad'}`}>
                        {held ? 'قيد المراجعة' : 'لم تُرحّل'}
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
                          aria-label={`${held ? 'اعتماد وترحيل' : 'إعادة ترحيل'} ${no}`}
                          disabled={busy !== null}
                          aria-busy={busy === s.id}
                          onClick={() => (held ? setApproving(s) : void retry(s))}
                        >
                          {held ? 'اعتماد وترحيل' : 'إعادة ترحيل'}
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
          title={`ترحيل ${approving.kind === 'return' ? 'المرتجع' : 'البيعة'} ${saleNo(codes, approving.deviceId, approving.seq)}`}
          confirm="اعتماد وترحيل"
          busy={busy !== null}
          onConfirm={() => void retry(approving)}
          onClose={() => setApproving(null)}
        >
          {approving.kind === 'return'
            ? 'وصل هذا المرتجع بعد إيقاف جهازه. تأكد أن البضاعة رجعت وأن المبلغ دُفع للعميل، فالترحيل يصدر إشعارًا دائنًا ويخصم المبلغ المردود ويعيد الكمية للمخزون.'
            : 'وصلت هذه البيعة بعد إيقاف جهازها. تأكد أنها بيعة حقيقية وأن مبلغها وصل، فالترحيل يصدر فاتورة وسند قبض ويخصم المخزون.'}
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
          المرتجعات
        </h2>
        <span className="t-muted" style={{ fontSize: 13 }}>
          مبالغ رُدّت من الكاشير
        </span>
      </div>
      {error && data ? <Alert tone="bad" title={error} /> : null}
      {!data ? (
        <Pending error={error} retry={reload} />
      ) : data.length === 0 ? (
        <Empty title="لا توجد مرتجعات" />
      ) : (
        <div className="t-tablewrap">
          <table className="t-table">
            <thead>
              <tr>
                <th>المرتجع</th>
                <th>من البيعة</th>
                <th>الوقت</th>
                <th className="n">المبلغ</th>
                <th>طريقة الرد</th>
                <th>الحالة</th>
              </tr>
            </thead>
            <tbody>
              {data.map((r) => (
                <tr key={r.id}>
                  <td className="t-num" dir="ltr" style={{ textAlign: 'start' }}>
                    {saleNo(codes, r.deviceId, r.seq)}
                  </td>
                  <td className="t-num" dir="ltr" style={{ textAlign: 'start' }}>
                    {r.original ? saleNo(codes, r.original.deviceId, r.original.seq) : '؟'}
                  </td>
                  <td className="t-num">{formatDateTime(r.soldAt)}</td>
                  <td className="n t-num">{money(r.total, access.company.baseCurrency)}</td>
                  <td>{Number(r.nonCash) > 0 ? 'غير نقدي' : 'نقدًا'}</td>
                  <td>
                    <span className={`t-badge ${RETURN_STATUS[r.status].tone}`}>
                      {RETURN_STATUS[r.status].text}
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
          المبيعات المرفوضة
        </h2>
        <span className="t-muted" style={{ fontSize: 13 }}>
          محفوظة كما وصلت للمراجعة، ولا يمكن ترحيلها
        </span>
      </div>
      {error && data ? <Alert tone="bad" title={error} /> : null}
      {!data ? (
        <Pending error={error} retry={reload} />
      ) : data.length === 0 ? (
        <Empty title="لا توجد مبيعات مرفوضة" />
      ) : (
        <div className="t-tablewrap">
          <table className="t-table">
            <thead>
              <tr>
                <th>البيعة</th>
                <th>وقت الوصول</th>
                <th>وقت البيع</th>
                <th className="n">الإجمالي</th>
                <th>سبب الرفض</th>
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
                        ? (codes.get(r.deviceId) ?? '؟')
                        : saleNo(codes, r.deviceId, p.seq)}
                      {p.isReturn ? <span className="t-badge">مرتجع</span> : null}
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
                        التفاصيل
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
          title="البيعة كما أرسلها الجهاز"
          onClose={() => setDetail(null)}
          footer={
            <button type="button" className="t-btn t-btn-secondary" onClick={() => setDetail(null)}>
              إغلاق
            </button>
          }
        >
          <p style={{ margin: 0 }}>{reason(detail.errorCode)}</p>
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

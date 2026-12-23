'use client';

import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { useState } from 'react';
import { CustomerDialog } from '../../../../components/crm/customer-dialog';
import {
  canSell,
  LEAD_STATUS,
  LEADS,
  SOURCE,
  STAGES,
  useOwners,
  type LeadDetail,
  type Stage,
} from '../../../../components/crm/data';
import { LeadDialog } from '../../../../components/crm/lead-dialog';
import { Timeline } from '../../../../components/crm/timeline';
import {
  ConfirmDialog,
  Messages,
  StatusBadge,
  useAction,
  useLoad,
  useMoney,
} from '../../../../components/sales/common';
import { DOC_KIND } from '../../../../components/sales/doc-editor';
import { Alert, Dialog, Field, Loading } from '../../../../components/ui';
import { api } from '../../../../lib/api';
import { formatDate } from '../../../../lib/format';
import { can } from '../../../../lib/nav';
import { useSession } from '../../../../lib/session';

export default function LeadPage() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const { access } = useSession();
  const { currency, money } = useMoney();
  const { ownerName } = useOwners();
  const path = `${LEADS}/${id}`;
  const stages = useLoad(() => api<Stage[]>(STAGES), 'stages');
  const lead = useLoad(() => api<LeadDetail>(path), id);
  const [asking, setAsking] = useState<'edit' | 'customer' | 'lost' | 'delete' | null>(null);
  const [reason, setReason] = useState('');
  const { busy, error, notice, run } = useAction();

  async function act(fn: () => Promise<string | void>) {
    await run(fn);
    setAsking(null);
    lead.reload();
  }
  const saved = () => {
    setAsking(null);
    lead.reload();
  };

  const failed = lead.error ?? stages.error;
  if (!lead.data || !stages.data) {
    return failed ? <Alert tone="bad" title={failed} /> : <Loading />;
  }
  const l = lead.data;
  const open = l.status === 'open';
  const manage = can(access, 'crm.leads.manage');
  const sales = access.modules.includes('sales');
  const mayLink =
    manage &&
    l.status !== 'lost' &&
    (canSell(access, 'sales.customers.manage') || canSell(access, 'sales.customers.view'));
  const mayQuote = open && canSell(access, 'sales.invoices.create');
  const status = LEAD_STATUS[l.status];

  const facts: [string, React.ReactNode][] = [
    ['الاسم', l.contactName],
    [
      'الجوال',
      l.phone ? (
        <a className="t-num" href={`tel:${l.phone.replace(/[^\d+]/g, '')}`}>
          {l.phone}
        </a>
      ) : null,
    ],
    ['البريد', l.email ? <a href={`mailto:${l.email}`}>{l.email}</a> : null],
    ['المصدر', l.source ? (SOURCE[l.source] ?? l.source) : null],
    [
      'القيمة المتوقعة',
      l.expectedValue ? (
        <>
          <span className="t-num">{money(l.expectedValue)}</span> {currency}
        </>
      ) : null,
    ],
    ['الإغلاق المتوقع', l.expectedClose ? formatDate(l.expectedClose) : null],
    ['المسؤول', ownerName(l.ownerId)],
    ['أُضيفت', formatDate(l.createdAt)],
  ];

  return (
    <>
      <div className="t-ph">
        <div>
          <p>
            <Link href="/crm">العملاء المحتملون</Link>
          </p>
          <h1>{l.title}</h1>
        </div>
        <div className="t-row t-push">
          <span className={`t-badge ${status.tone}`}>{status.text}</span>
          {manage && open ? (
            <>
              <button
                type="button"
                className="t-btn t-btn-secondary"
                onClick={() => setAsking('edit')}
              >
                تعديل
              </button>
              <button
                type="button"
                className="t-btn t-btn-danger-quiet"
                disabled={busy}
                onClick={() => setAsking('lost')}
              >
                خسرناها
              </button>
              <button
                type="button"
                className="t-btn t-btn-primary"
                disabled={busy}
                onClick={() =>
                  void act(async () => {
                    await api(`${path}/close`, { method: 'POST', body: { status: 'won' } });
                    return 'مبروك، أُغلقت الفرصة كرابحة.';
                  })
                }
              >
                ربحناها
              </button>
            </>
          ) : null}
          {manage && !open ? (
            <button
              type="button"
              className="t-btn t-btn-secondary"
              disabled={busy}
              onClick={() =>
                void act(async () => {
                  await api(`${path}/reopen`, { method: 'POST' });
                  return 'أُعيد فتح الفرصة.';
                })
              }
            >
              إعادة فتح
            </button>
          ) : null}
        </div>
      </div>
      <Messages error={error ?? failed} notice={notice} />
      {l.lostReason ? <Alert tone="warn" title={`سبب الخسارة: ${l.lostReason}`} /> : null}

      <div className="t-stages" role="group" aria-label="المرحلة">
        {stages.data.map((s) => (
          <button
            key={s.id}
            type="button"
            aria-pressed={s.id === l.stageId}
            disabled={!manage || !open || busy}
            onClick={() =>
              s.id === l.stageId
                ? undefined
                : void act(async () => {
                    await api(path, { method: 'PATCH', body: { stageId: s.id } });
                  })
            }
          >
            {s.name}
          </button>
        ))}
      </div>

      <div className="t-leadpage">
        <Timeline lead={l} manage={manage} onChange={lead.reload} />
        <div className="t-leadside">
          <section className="t-panel" aria-labelledby="h-facts">
            <div className="t-panel-h">
              <h2 id="h-facts">البيانات</h2>
            </div>
            <dl className="t-panel-b t-facts">
              {facts.map(([label, value]) =>
                value ? (
                  <div key={label}>
                    <dt>{label}</dt>
                    <dd>{value}</dd>
                  </div>
                ) : null,
              )}
            </dl>
            {l.notes ? (
              <p className="t-panel-b" style={{ whiteSpace: 'pre-wrap', paddingTop: 0 }}>
                {l.notes}
              </p>
            ) : null}
          </section>
          {sales || l.customer ? (
            <section className="t-panel" aria-labelledby="h-sale">
              <div className="t-panel-h">
                <h2 id="h-sale">العميل وعروض الأسعار</h2>
              </div>
              <div className="t-panel-b" style={{ display: 'grid', gap: 12 }}>
                {l.customer ? (
                  <span>
                    <span className="t-num">{l.customer.code}</span> {l.customer.nameAr}
                  </span>
                ) : (
                  <span className="t-muted">لم تُربط بعميل بعد. عرض السعر يحتاج عميلًا.</span>
                )}
                {l.quotes.map((q) => (
                  <span key={q.id} className="t-row">
                    <Link className="t-num" href={DOC_KIND.quote.page(q.id)}>
                      {q.number ?? 'مسودة عرض'}
                    </Link>
                    <StatusBadge status={q.status} />
                    <span className="t-num t-push">{money(q.total)}</span>
                  </span>
                ))}
                <div className="t-row">
                  {mayLink && l.quotes.length === 0 ? (
                    <button
                      type="button"
                      className={`t-btn ${l.customer ? 't-btn-ghost' : 't-btn-secondary'}`}
                      onClick={() => setAsking('customer')}
                    >
                      {l.customer ? 'تغيير العميل' : 'تحويل إلى عميل'}
                    </button>
                  ) : null}
                  {mayQuote && l.customer ? (
                    <Link
                      className="t-btn t-btn-secondary"
                      href={`/sales/orders/new?kind=quote&lead=${id}`}
                    >
                      عرض سعر جديد
                    </Link>
                  ) : null}
                </div>
              </div>
            </section>
          ) : null}
          {manage && l.quotes.length === 0 ? (
            <button
              type="button"
              className="t-btn t-btn-danger-quiet t-btn-sm"
              style={{ justifySelf: 'start' }}
              disabled={busy}
              onClick={() => setAsking('delete')}
            >
              حذف الفرصة
            </button>
          ) : null}
        </div>
      </div>

      {asking === 'edit' ? (
        <LeadDialog lead={l} stages={stages.data} onClose={() => setAsking(null)} onSaved={saved} />
      ) : null}
      {asking === 'customer' ? (
        <CustomerDialog lead={l} onClose={() => setAsking(null)} onSaved={saved} />
      ) : null}
      {asking === 'lost' ? (
        <Dialog
          title="لماذا خسرنا الفرصة؟"
          onClose={() => setAsking(null)}
          footer={
            <>
              <button type="button" className="t-btn t-btn-ghost" onClick={() => setAsking(null)}>
                تراجع
              </button>
              <button
                type="button"
                className="t-btn t-btn-danger"
                disabled={busy || !reason.trim()}
                onClick={() =>
                  void act(async () => {
                    const body = { status: 'lost', reason: reason.trim() };
                    await api(`${path}/close`, { method: 'POST', body });
                    setReason('');
                    return 'أُغلقت الفرصة كخاسرة.';
                  })
                }
              >
                إغلاق كخاسرة
              </button>
            </>
          }
        >
          <Field
            label="السبب"
            placeholder="مثال: السعر أعلى من المنافس"
            maxLength={300}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
          />
        </Dialog>
      ) : null}
      {asking === 'delete' ? (
        <ConfirmDialog
          title="حذف الفرصة"
          confirm="نعم، احذفها"
          danger
          busy={busy}
          onClose={() => setAsking(null)}
          onConfirm={() =>
            void run(async () => {
              await api(path, { method: 'DELETE' });
              router.push('/crm');
            }).then((ok) => ok || setAsking(null))
          }
        >
          تُحذف الفرصة ومتابعاتها نهائيًا. إن كانت حقيقية ولم تكتمل فأغلقها كخاسرة بدلًا من الحذف.
        </ConfirmDialog>
      ) : null}
    </>
  );
}

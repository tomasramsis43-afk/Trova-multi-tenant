'use client';

import Link from 'next/link';
import { useRef, useState } from 'react';
import { api } from '../../lib/api';
import { currencyLabel } from '../../lib/format';
import { can, canCompany } from '../../lib/nav';
import { orderTitleText } from '../../lib/pos/orders';
import { useSession } from '../../lib/session';
import { useMoney } from '../sales/common';
import { Alert, Loading } from '../ui';
import { billOf, orderedQty, payableQty } from './bill';
import {
  DELIVERY_STATE,
  ORDER_STATUS,
  R,
  useLive,
  useRun,
  type Menu,
  type MenuItem,
  type Named,
  type Order,
  type OrderLine,
} from './data';
import { MenuPicker } from './menu-picker';
import { OptionsDialog } from './options-dialog';
import {
  CancelDialog,
  DetailsDialog,
  MergeDialog,
  MoveDialog,
  NoteDialog,
  VoidDialog,
  type Act,
} from './order-dialogs';
import { OrderLines } from './order-lines';
import { KitchenSlip, PreBill } from './slips';
import { tr } from '../../lib/i18n';

type Open =
  | { kind: 'options'; item: MenuItem }
  | { kind: 'note'; line: OrderLine }
  | { kind: 'void'; line: OrderLine }
  | { kind: 'cancel' }
  | { kind: 'move' }
  | { kind: 'merge' }
  | { kind: 'details' }
  | { kind: 'prebill' }
  | { kind: 'ticket' };

export function OrderScreen({ id }: { id: string }) {
  const { access } = useSession();
  const { money, currency } = useMoney();
  const order = useLive(() => api<Order>(`${R}/orders/${id}`), id, 10_000);
  const branchId = order.data?.branchId ?? null;
  const menu = useLive(() => api<Menu>(`${R}/menu?branchId=${branchId}`), branchId, 30_000);
  const stations = useLive(() => api<Named[]>(`${R}/stations`), 'stations');
  const [open, setOpen] = useState<Open | null>(null);
  const [ticket, setTicket] = useState<{ lines: OrderLine[]; round: number } | null>(null);
  const { busy, error, run } = useRun();
  /** Ids of lines whose answer never came: sending the same again reuses them. */
  const unanswered = useRef(new Map<string, string>());

  const o = order.data;
  if (!o) {
    return order.error ? <Alert tone="bad" title={order.error} /> : <Loading />;
  }
  const base = `${R}/orders/${id}`;
  const manage = can(access, 'restaurant.orders.manage');
  const mayVoid = can(access, 'restaurant.orders.void');
  const editable = manage && o.status === 'open';
  const fresh = o.lines.filter((l) => l.status === 'new');
  const ready = o.lines.filter((l) => l.status === 'ready');
  // A voided line was sent too: the server asks for the void permission for it as well.
  const anySent = o.lines.some((l) => l.status !== 'new');
  const anyPaid = o.lines.some((l) => l.paidQty > 0);
  const whole = billOf(o.lines, orderedQty, currency);
  const due = billOf(o.lines, payableQty, currency);
  const canPay =
    o.status === 'open' &&
    access.modules.includes('pos') &&
    canCompany(access, 'pos.sales.create') &&
    o.lines.some((l) => payableQty(l) > 0);

  // Busy until the order is read again: the next tap counts from what is there now.
  const change = (fn: () => Promise<unknown>) =>
    run(async () => {
      try {
        await fn();
      } finally {
        // Also after a refusal: it usually means the order moved on.
        await order.reload();
      }
    });
  const act: Act = (method, path, body) =>
    change(() => api(path ? `${base}/${path}` : base, { method, body }));
  const close = () => setOpen(null);
  const dialog = { busy, error, act, onClose: close };

  async function add(item: MenuItem, qty: number, optionIds: string[], note: string) {
    const what = JSON.stringify([item.itemId, qty, optionIds, note]);
    let lineId = unanswered.current.get(what);
    // It did arrive after all, so this is one more.
    if (!lineId || o!.lines.some((l) => l.id === lineId)) lineId = crypto.randomUUID();
    unanswered.current.set(what, lineId);
    const ok = await change(() =>
      api(`${base}/lines`, {
        method: 'POST',
        body: {
          lines: [
            {
              id: lineId,
              itemId: item.itemId,
              qty,
              ...(note ? { note } : {}),
              ...(optionIds.length ? { optionIds } : {}),
            },
          ],
        },
      }),
    );
    if (ok) {
      unanswered.current.delete(what);
      close();
    }
  }

  function pick(item: MenuItem) {
    if (item.groupIds.length) return setOpen({ kind: 'options', item });
    // Another of a plain line that has not gone to the kitchen yet.
    const same = fresh.find(
      (l) => l.itemId === item.itemId && !l.note && !l.options.length && l.qty < 999,
    );
    if (same) return void act('PATCH', `lines/${same.id}`, { qty: same.qty + 1 });
    void add(item, 1, [], '');
  }

  async function send() {
    const before = o!.lines;
    await change(async () => {
      const res = await api<{ round: number; lines: string[]; held?: string[] }>(`${base}/send`, {
        method: 'POST',
        body: {},
      });
      const sent = new Set(res.lines);
      const held = new Set(res.held);
      setTicket({
        round: res.round,
        lines: before.filter((l) => sent.has(l.id)).map((l) => ({ ...l, held: held.has(l.id) })),
      });
    });
  }

  const waiting = o.lines.filter((l) => l.held && l.status === 'sent');

  /** The kitchen gets its slip again, now for what was called for. */
  async function fire() {
    const before = o!.lines;
    await change(async () => {
      const course = Math.min(...waiting.map((l) => l.course ?? 0));
      const res = await api<{ lines: string[] }>(`${base}/fire`, {
        method: 'POST',
        body: { course },
      });
      const fired = before.filter((l) => res.lines.includes(l.id));
      setTicket({
        round: fired[0]?.round ?? 1,
        lines: fired.map((l) => ({ ...l, held: false })),
      });
    });
  }

  const served = (lines: OrderLine[]) =>
    void act('POST', 'lines/served', { lineIds: lines.map((l) => l.id) });
  const status = ORDER_STATUS[o.status];

  return (
    <>
      <div className="t-ph">
        <div>
          <h1>{orderTitleText(o)}</h1>
          <p>
            <span className={`t-badge ${status.tone}`}>{tr(status.text)}</span>{' '}
            {o.delivery ? (
              <>
                <Link
                  href="/restaurant/delivery"
                  className={`t-badge ${DELIVERY_STATE[o.delivery].tone}`}
                >
                  {tr(DELIVERY_STATE[o.delivery].text)}
                </Link>{' '}
              </>
            ) : null}
            {[
              o.customerName,
              o.phone,
              o.address,
              o.guests ? tr('الضيوف {n}', { n: o.guests }) : null,
              o.notes,
              o.cancelReason,
            ]
              .filter(Boolean)
              .join(tr('، '))}
          </p>
        </div>
        <div className="t-row t-push">
          <Link href="/restaurant" className="t-btn t-btn-secondary">
            {tr('الطاولات')}
          </Link>
          {editable ? (
            <button
              type="button"
              className="t-btn t-btn-secondary"
              onClick={() => setOpen({ kind: 'details' })}
            >
              {tr('بيانات الطلب')}
            </button>
          ) : null}
          {editable && o.kind === 'dine_in' ? (
            <button
              type="button"
              className="t-btn t-btn-secondary"
              onClick={() => setOpen({ kind: 'move' })}
            >
              {tr('نقل الطاولة')}
            </button>
          ) : null}
          {editable && o.kind === 'dine_in' ? (
            <button
              type="button"
              className="t-btn t-btn-secondary"
              onClick={() => setOpen({ kind: 'merge' })}
            >
              {tr('دمج طاولة')}
            </button>
          ) : null}
          {editable && !anyPaid && (!anySent || mayVoid) ? (
            <button
              type="button"
              className="t-btn t-btn-danger-quiet"
              onClick={() => setOpen({ kind: 'cancel' })}
            >
              {tr('إلغاء الطلب', undefined, 'order')}
            </button>
          ) : null}
        </div>
      </div>
      {!open && (error ?? order.error) ? (
        <Alert tone="bad" title={(error ?? order.error)!} />
      ) : null}
      <div className={editable ? 'rs-order' : undefined}>
        {editable ? (
          menu.data ? (
            <MenuPicker menu={menu.data} disabled={busy} onPick={pick} />
          ) : menu.error ? (
            <Alert tone="bad" title={menu.error} />
          ) : (
            <Loading />
          )
        ) : null}
        <section className="t-panel rs-ticket" aria-label={tr('الطلب')}>
          <OrderLines
            lines={o.lines}
            busy={busy}
            {...(editable
              ? {
                  onQty: (l, qty) => void act('PATCH', `lines/${l.id}`, { qty }),
                  onNote: (l) => setOpen({ kind: 'note', line: l }),
                  onRemove: (l) =>
                    void change(() => api(`${base}/lines/${l.id}`, { method: 'DELETE' })),
                }
              : {})}
            onServed={manage && o.status !== 'cancelled' ? (l) => served([l]) : undefined}
            onVoid={
              mayVoid && o.status === 'open' ? (l) => setOpen({ kind: 'void', line: l }) : undefined
            }
          />
          <div className="rs-totals">
            {whole ? (
              <>
                <div className="rs-total-row t-muted">
                  <span>{tr('قبل الضريبة')}</span>
                  <span className="t-num">{money(whole.net)}</span>
                </div>
                <div className="rs-total-row t-muted">
                  <span>{tr('ضريبة القيمة المضافة')}</span>
                  <span className="t-num">{money(whole.tax)}</span>
                </div>
                <div className="rs-total-row rs-grand">
                  <span>{tr('الإجمالي')}</span>
                  <span className="t-num" data-testid="order-total">
                    {money(whole.total)} <small>{currencyLabel(currency)}</small>
                  </span>
                </div>
                {anyPaid && due ? (
                  <div className="rs-total-row">
                    <span>{tr('المتبقي للدفع')}</span>
                    <span className="t-num">{money(due.total)}</span>
                  </div>
                ) : null}
              </>
            ) : (
              <p className="t-error">
                {tr('أحد الأصناف لم يعد له سعر بيع أو رمز ضريبة، فلا يمكن حساب الإجمالي.')}
              </p>
            )}
            {ticket ? (
              <div className="rs-sent" role="status">
                <span>{tr('أُرسل للمطبخ.')}</span>
                <button
                  type="button"
                  className="t-btn t-btn-secondary"
                  onClick={() => setOpen({ kind: 'ticket' })}
                >
                  {tr('طباعة تذكرة المطبخ')}
                </button>
              </div>
            ) : null}
            {editable && !mayVoid && anySent ? (
              <p className="t-muted">{tr('لإلغاء صنف وصل المطبخ، اطلب من المدير.')}</p>
            ) : null}
            <div className="rs-actions">
              {editable ? (
                <button
                  type="button"
                  className="t-btn t-btn-primary t-btn-lg"
                  disabled={busy || !fresh.length}
                  onClick={() => void send()}
                >
                  {tr('إرسال للمطبخ')}
                  {fresh.length ? ` (${fresh.length})` : ''}
                </button>
              ) : null}
              {manage && o.status !== 'cancelled' && waiting.length ? (
                <button
                  type="button"
                  className="t-btn t-btn-secondary"
                  disabled={busy}
                  onClick={() => void fire()}
                >
                  {tr('قدّم المرحلة التالية')}
                </button>
              ) : null}
              {manage && ready.length && o.status !== 'cancelled' ? (
                <button
                  type="button"
                  className="t-btn t-btn-secondary"
                  disabled={busy}
                  onClick={() => served(ready)}
                >
                  {tr('تم تقديم كل الجاهز')}
                </button>
              ) : null}
              <button
                type="button"
                className="t-btn t-btn-secondary"
                disabled={!due?.lines.length}
                onClick={() => setOpen({ kind: 'prebill' })}
              >
                {tr('كشف حساب', undefined, 'bill')}
              </button>
              {canPay ? (
                <Link href={`/pos?order=${id}`} className="t-btn t-btn-secondary">
                  {tr('الدفع في الكاشير')}
                </Link>
              ) : null}
            </div>
          </div>
        </section>
      </div>
      {open?.kind === 'options' && menu.data ? (
        <OptionsDialog
          item={open.item}
          groups={open.item.groupIds.flatMap((g) => menu.data!.groups.filter((x) => x.id === g))}
          busy={busy}
          error={error}
          onAdd={(qty, optionIds, note) => void add(open.item, qty, optionIds, note)}
          onClose={close}
        />
      ) : null}
      {open?.kind === 'note' ? <NoteDialog line={open.line} {...dialog} /> : null}
      {open?.kind === 'void' ? <VoidDialog line={open.line} {...dialog} /> : null}
      {open?.kind === 'cancel' ? <CancelDialog {...dialog} /> : null}
      {open?.kind === 'move' ? <MoveDialog order={o} {...dialog} /> : null}
      {open?.kind === 'merge' ? <MergeDialog order={o} {...dialog} /> : null}
      {open?.kind === 'details' ? <DetailsDialog order={o} {...dialog} /> : null}
      {open?.kind === 'prebill' && due ? (
        <PreBill order={o} bill={due} unsent={fresh.length > 0} onClose={close} />
      ) : null}
      {open?.kind === 'ticket' && ticket ? (
        <KitchenSlip
          order={o}
          lines={ticket.lines}
          round={ticket.round}
          stations={stations.data ?? []}
          onClose={close}
        />
      ) : null}
    </>
  );
}

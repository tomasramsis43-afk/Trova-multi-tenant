'use client';

import { useRef, useState } from 'react';
import { tr } from '../../lib/i18n';
import { currencyLabelAr, formatDateTime } from '../../lib/format';
import { orderTitle } from '../../lib/pos/orders';
import { printReceipt, type PrintSettings } from '../../lib/pos/print';
import { useSession } from '../../lib/session';
import { useMoney } from '../sales/common';
import { Dialog, SelectField } from '../ui';
import type { Bill } from './bill';
import type { Named, Order, OrderLine } from './data';

const PAPER_KEY = 'trova-restaurant-paper';

/** A slip on screen with a button that prints it alone, on the till's roll paper. */
function SlipDialog({
  title,
  onClose,
  children,
}: {
  title: string;
  onClose: () => void;
  children: React.ReactNode;
}) {
  const [paper, setPaper] = useState<PrintSettings['paper']>(() => {
    try {
      return localStorage.getItem(PAPER_KEY) === '58' ? 58 : 80;
    } catch {
      return 80;
    }
  });
  const slip = useRef<HTMLDivElement>(null);
  return (
    <Dialog
      title={title}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="t-btn t-btn-secondary" onClick={onClose}>
            {tr('إغلاق')}
          </button>
          <button
            type="button"
            className="t-btn t-btn-primary"
            onClick={() => printReceipt(slip.current!.firstElementChild!, paper)}
          >
            {tr('طباعة', undefined, 'action')}
          </button>
        </>
      }
    >
      <div ref={slip}>{children}</div>
      <SelectField
        label={tr('عرض ورق الطابعة')}
        value={paper}
        onChange={(e) => {
          const next = e.target.value === '58' ? 58 : 80;
          setPaper(next);
          try {
            localStorage.setItem(PAPER_KEY, String(next));
          } catch {
            /* lasts for this dialog only */
          }
        }}
      >
        <option value={80}>{tr('80 مم')}</option>
        <option value={58}>{tr('58 مم')}</option>
      </SelectField>
    </Dialog>
  );
}

export function KitchenSlip({
  order,
  lines,
  round,
  stations,
  onClose,
}: {
  order: Order;
  lines: OrderLine[];
  round: number;
  stations: Named[];
  onClose: () => void;
}) {
  const [at] = useState(() => new Date().toISOString());
  const groups = [...new Set(lines.map((l) => l.stationId))];
  return (
    <SlipDialog title={tr('تذكرة المطبخ')} onClose={onClose}>
      <div className="pos-receipt" lang="ar" dir="rtl">
        <h3>{orderTitle(order)}</h3>
        <p className="pos-muted pos-center">
          دفعة <span className="t-num">{round}</span>،{' '}
          <span className="t-num">{formatDateTime(at)}</span>
        </p>
        {order.notes ? <p className="pos-center pos-strong">{order.notes}</p> : null}
        {groups.map((id) => (
          <table key={id ?? ''}>
            <thead>
              <tr>
                <th>{stations.find((s) => s.id === id)?.name ?? 'بدون محطة'}</th>
                <th>الكمية</th>
              </tr>
            </thead>
            <tbody>
              {lines
                .filter((l) => l.stationId === id)
                .map((l) => (
                  <tr key={l.id}>
                    <td>
                      <b>{l.name}</b>
                      {l.held ? <div>مؤجل حتى يُطلب</div> : null}
                      {l.options.length ? (
                        <div>{l.options.map((o) => o.name).join('، ')}</div>
                      ) : null}
                      {l.note ? <div>ملاحظة: {l.note}</div> : null}
                    </td>
                    <td className="t-num">{l.qty}</td>
                  </tr>
                ))}
            </tbody>
          </table>
        ))}
      </div>
    </SlipDialog>
  );
}

export function PreBill({
  order,
  bill,
  unsent,
  onClose,
}: {
  order: Order;
  bill: Bill;
  unsent: boolean;
  onClose: () => void;
}) {
  const { access } = useSession();
  const { money, currency } = useMoney();
  const { company } = access;
  return (
    <SlipDialog title={tr('كشف حساب', undefined, 'bill')} onClose={onClose}>
      <div className="pos-receipt" lang="ar" dir="rtl">
        <h3>كشف حساب (ليس فاتورة)</h3>
        <p className="pos-muted pos-center">{company.tradeName ?? company.legalName}</p>
        <p className="pos-center pos-strong">{orderTitle(order)}</p>
        <table>
          <thead>
            <tr>
              <th>الصنف</th>
              <th>الكمية</th>
              <th>شامل الضريبة</th>
            </tr>
          </thead>
          <tbody>
            {bill.lines.map((l, i) => (
              <tr key={i}>
                <td>{l.name}</td>
                <td className="t-num">{l.qty}</td>
                <td className="t-num">{money(l.total)}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <p className="pos-row">
          <span>قبل الضريبة</span>
          <span className="t-num">{money(bill.net)}</span>
        </p>
        <p className="pos-row">
          <span>ضريبة القيمة المضافة</span>
          <span className="t-num">{money(bill.tax)}</span>
        </p>
        <p className="pos-row pos-strong">
          <span>المطلوب {currencyLabelAr(currency)}</span>
          <span className="t-num" data-testid="prebill-total">
            {money(bill.total)}
          </span>
        </p>
        {unsent ? <p className="pos-center">أصناف لم تُرسل للمطبخ غير محسوبة.</p> : null}
      </div>
    </SlipDialog>
  );
}

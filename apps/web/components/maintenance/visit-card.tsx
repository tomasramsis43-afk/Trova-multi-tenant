import Link from 'next/link';
import { tr } from '../../lib/i18n';
import { formatDate } from '../../lib/format';
import { StatusBadge } from '../purchases/common';
import { ORDER_STATUS, type VisitCard } from './data';

export const clock = (at: string) =>
  new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit' }).format(new Date(at));

/** One visit: when, what, where, and how to reach the customer. */
export function VisitRow({
  visit: v,
  missed,
  children,
}: {
  visit: VisitCard;
  /** Booked on an earlier day and not finished. */
  missed?: boolean;
  children?: React.ReactNode;
}) {
  return (
    <li className="t-list-row mnt-row">
      <span className="mnt-main">
        <b>
          {v.visitAt ? (
            <>
              <span className="t-num">{clock(v.visitAt)}</span>
              {' · '}
            </>
          ) : null}
          <Link href={`/maintenance/orders/${v.id}`}>{v.title}</Link>
        </b>
        <span className="t-muted" style={{ display: 'block' }}>
          {v.equipment}
          {v.location ? ` · ${v.location}` : ''}
          {!v.visitAt && v.dueDate ? ` · ${tr('الاستحقاق')} ${formatDate(v.dueDate)}` : ''}
        </span>
        {v.customer ? (
          <span style={{ display: 'block' }}>
            {v.customer.name}
            {v.customer.phone ? (
              <>
                {' · '}
                <a href={`tel:${v.customer.phone}`} dir="ltr">
                  {v.customer.phone}
                </a>
              </>
            ) : null}
            {v.customer.address ? (
              <>
                {' · '}
                <a
                  href={`https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(v.customer.address)}`}
                  target="_blank"
                  rel="noreferrer"
                >
                  {v.customer.address}
                </a>
              </>
            ) : null}
          </span>
        ) : null}
      </span>
      <span className="t-row mnt-side">
        {missed && v.visitAt ? (
          <span className="t-badge is-bad">
            {tr('موعد فائت')} {formatDate(v.visitAt)}
          </span>
        ) : null}
        {v.urgent ? <span className="t-badge is-bad">{tr('عاجل')}</span> : null}
        {v.quotePending ? (
          <span className="t-badge is-warn">{tr('بانتظار موافقة العميل')}</span>
        ) : null}
        {v.signed ? <span className="t-badge is-ok">{tr('موقّع')}</span> : null}
        <StatusBadge status={v.status} of={ORDER_STATUS} />
        {children}
      </span>
    </li>
  );
}

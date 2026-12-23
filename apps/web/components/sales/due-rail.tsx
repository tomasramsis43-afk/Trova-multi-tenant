import { dueRail } from '../../lib/invoices';

/** A picture of how far the due date is; the words beside it say the same. */
export function DueRail({ dueDate, today }: { dueDate: string; today: string }) {
  const { late, width } = dueRail(dueDate, today);
  return (
    <span className="t-rail" aria-hidden="true">
      <i className={late ? 'is-late' : 'is-ahead'} style={{ width: `${width}%` }} />
      <b />
    </span>
  );
}

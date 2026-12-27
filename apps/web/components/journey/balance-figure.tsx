import { money } from '../../lib/cash-timeline';

/** The large balance. A long figure gets the smaller size, so it stays on one line. */
export function BalanceFigure({ value }: { value: string }) {
  const text = money(value);
  return <span className={text.length > 8 ? 't-num is-long' : 't-num'}>{text}</span>;
}

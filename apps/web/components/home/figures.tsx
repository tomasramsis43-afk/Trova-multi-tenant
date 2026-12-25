import { formatAmount } from '../../lib/format';
import { tr } from '../../lib/i18n';

export interface Summary {
  salesToday: string;
  /** Missing on an older server. */
  salesCountToday?: number;
  salesMonth: string;
  profitMonth: string;
  purchasesMonth: string;
  receivable: string;
  payable: string;
  cash: string;
  /** Held back from contract claims until the works are handed over. Missing on an older server. */
  retentionHeld?: string;
  /** An open shift's float the books do not hold yet. Missing on an older server. */
  floatGap?: { accountId: string; amount: string } | null;
  /** Null or missing without the projects app, the right to see it, or on an older server. */
  projects?: { monthRevenue: string; monthCost: string; monthProfit: string } | null;
}

type Figure = Exclude<keyof Summary, 'projects' | 'salesCountToday' | 'retentionHeld' | 'floatGap'>;

const FIGURES: [Figure, string][] = [
  ['salesToday', 'مبيعات اليوم'],
  ['salesMonth', 'مبيعات الشهر'],
  ['profitMonth', 'ربح مبيعات الشهر'],
  ['purchasesMonth', 'مشتريات الشهر'],
  ['receivable', 'مستحق على العملاء'],
  ['payable', 'مستحق للموردين'],
  ['cash', 'الصندوق والبنك'],
];

export function Figures({
  summary,
  projectProfit,
  noProfit = false,
}: {
  summary: Summary;
  /** For a contracting company: the profit of its projects in place of the profit of sales. */
  projectProfit?: string;
  /**
   * For a repair centre: parts leave the stock on the order, not on the invoice, so a profit of
   * sales would leave them out. «الفلوس» has the profit of each order.
   */
  noProfit?: boolean;
}) {
  return (
    <section className="t-figures" aria-labelledby="h-figures">
      <h2 id="h-figures">{tr('أرقام الشهر')}</h2>
      <dl>
        {FIGURES.filter(([key]) => !(noProfit && key === 'profitMonth')).map(([key, label]) => {
          const project = key === 'profitMonth' && projectProfit !== undefined;
          return (
            <div key={key}>
              <dt>{project ? tr('مكسب المشاريع هذا الشهر') : tr(label)}</dt>
              <dd className="t-num">{formatAmount(project ? projectProfit : summary[key])}</dd>
            </div>
          );
        })}
      </dl>
    </section>
  );
}

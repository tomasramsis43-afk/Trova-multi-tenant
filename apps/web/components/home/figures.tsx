import { formatAmount } from '../../lib/format';

export interface Summary {
  salesToday: string;
  salesMonth: string;
  profitMonth: string;
  purchasesMonth: string;
  receivable: string;
  payable: string;
  cash: string;
}

const FIGURES: [keyof Summary, string][] = [
  ['salesToday', 'مبيعات اليوم'],
  ['salesMonth', 'مبيعات الشهر'],
  ['profitMonth', 'ربح مبيعات الشهر'],
  ['purchasesMonth', 'مشتريات الشهر'],
  ['receivable', 'مستحق على العملاء'],
  ['payable', 'مستحق للموردين'],
  ['cash', 'الصندوق والبنك'],
];

export function Figures({ summary }: { summary: Summary }) {
  return (
    <section className="t-figures" aria-labelledby="h-figures">
      <h2 id="h-figures">أرقام الشهر</h2>
      <dl>
        {FIGURES.map(([key, label]) => (
          <div key={key}>
            <dt>{label}</dt>
            <dd className="t-num">{formatAmount(summary[key])}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

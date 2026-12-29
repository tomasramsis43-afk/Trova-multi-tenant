'use client';

// The money path of the hero. Points are written for Arabic (the past on the right, what is
// coming on the left) and mirrored for English. One drawing per screen width, so that no
// label is cut and «اليوم» stays in the middle; welcome.css shows exactly one of them.

import { isEn, tr } from '../../lib/i18n';

type Point = readonly [x: number, y: number];
type Entry = { at: Point; amount: string; label: string };

const COLLECTED = 'تحصيل من عميل';
const RENT = 'إيجار المعرض';
const SALES = 'مبيعات الأسبوع';
const SUPPLIER = 'فاتورة مورد';
const PAYROLL = 'الرواتب';
const LATE = 'فاتورة متأخرة إذا حصّلتها';

type Drawing = {
  name: 'wide' | 'mid' | 'narrow';
  width: number;
  today: number;
  safeY: number;
  past: readonly Point[];
  coming: readonly Point[];
  entries: readonly Entry[];
};

const DRAWINGS: readonly Drawing[] = [
  {
    name: 'wide',
    width: 1440,
    today: 760,
    safeY: 280,
    past: [
      [1440, 250],
      [1270, 250],
      [1270, 190],
      [1080, 190],
      [1080, 232],
      [900, 232],
      [900, 120],
      [760, 120],
    ],
    coming: [
      [760, 120],
      [600, 120],
      [600, 176],
      [430, 176],
      [430, 300],
      [250, 300],
      [250, 150],
      [0, 150],
    ],
    entries: [
      { at: [1270, 190], amount: '+9,400', label: COLLECTED },
      { at: [1080, 232], amount: '-5,000', label: RENT },
      { at: [900, 120], amount: '+28,000', label: SALES },
      { at: [600, 176], amount: '-8,000', label: SUPPLIER },
      { at: [430, 300], amount: '-34,720', label: PAYROLL },
      { at: [250, 150], amount: '+29,670', label: LATE },
    ],
  },
  {
    name: 'mid',
    width: 780,
    today: 390,
    safeY: 340,
    past: [
      [780, 190],
      [660, 190],
      [660, 232],
      [500, 232],
      [500, 120],
      [390, 120],
    ],
    coming: [
      [390, 120],
      [280, 120],
      [280, 176],
      [120, 176],
      [120, 300],
      [0, 300],
    ],
    entries: [
      { at: [660, 232], amount: '-5,000', label: RENT },
      { at: [500, 120], amount: '+28,000', label: SALES },
      { at: [280, 176], amount: '-8,000', label: SUPPLIER },
      { at: [120, 300], amount: '-34,720', label: PAYROLL },
    ],
  },
  {
    name: 'narrow',
    width: 400,
    today: 200,
    safeY: 340,
    past: [
      [400, 190],
      [340, 190],
      [340, 232],
      [265, 232],
      [265, 120],
      [200, 120],
    ],
    coming: [
      [200, 120],
      [138, 120],
      [138, 176],
      [60, 176],
      [60, 300],
      [0, 300],
    ],
    entries: [
      { at: [340, 232], amount: '-5,000', label: RENT },
      { at: [265, 120], amount: '+28,000', label: SALES },
      { at: [138, 176], amount: '-8,000', label: SUPPLIER },
      { at: [60, 300], amount: '-34,720', label: PAYROLL },
    ],
  },
];

function Chart({ drawing }: { drawing: Drawing }) {
  const { name, width, today, safeY, past, coming, entries } = drawing;
  const ltr = isEn();
  const x = (value: number) => (ltr ? width - value : value);
  const path = (points: readonly Point[]) =>
    'M' + points.map(([a, b]) => `${x(a)} ${b}`).join(' L');
  const dir = ltr ? 'ltr' : 'rtl';
  return (
    <svg
      className={`hp-line hp-line-${name}`}
      viewBox={`0 0 ${width} 380`}
      role="img"
      aria-label={
        ltr
          ? tr('مسار التدفق النقدي: ما حدث على اليسار وما هو قادم على اليمين')
          : tr('مسار التدفق النقدي: ما حدث على اليمين وما هو قادم على اليسار')
      }
    >
      <rect className="hp-under" x={Math.min(x(0), x(today))} y="252" width={today} height="128" />
      <path className="hp-safe" d={`M0 252H${width}`} />
      <path className="hp-past" d={path(past)} />
      <path className="hp-coming" d={path(coming)} />
      <path className="hp-today" d={`M${x(today)} 40V380`} />
      <text className="hp-today-name" x={x(today - 14)} y="62" direction={dir}>
        {tr('اليوم')}
      </text>
      {entries.map(({ at: [a, b], amount, label }) => {
        const income = amount.startsWith('+');
        return (
          <g key={label} className={income ? 'hp-in' : 'hp-out'}>
            <circle cx={x(a)} cy={b} r="9" />
            <text className="hp-amount" x={x(a)} y={income ? b - 24 : b + 44} direction="ltr">
              {amount}
            </text>
            <text className="hp-what" x={x(a)} y={income ? b - 52 : b + 70} direction={dir}>
              {tr(label)}
            </text>
          </g>
        );
      })}
      <text className="hp-floor" x={x(width - 16)} y={safeY} direction={dir}>
        {tr('الحد الأدنى للسيولة')}
      </text>
      <text className="hp-note" x={x(width - 16)} y="366" direction={dir}>
        {tr('أرقام للتوضيح')}
      </text>
    </svg>
  );
}

export function MoneyLine() {
  return (
    <div className="hp-chart">
      {DRAWINGS.map((drawing) => (
        <Chart key={drawing.name} drawing={drawing} />
      ))}
    </div>
  );
}

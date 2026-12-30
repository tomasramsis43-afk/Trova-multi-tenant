import { PrintPortal } from '../print/print-portal';
import { tr } from '../../lib/i18n';

export interface Sheet {
  date: string;
  cashExpected: string;
  cashReceived: string;
  differences: { name: string; lotCode: string | null; book: string; counted: string }[];
  note: string | null;
  figures?: {
    planned: number;
    visited: number;
    salesCount: number;
    salesTotal: string;
    returnsTotal: string;
    collected: string;
  };
}

/** The day's settlement on paper, for the rep and the supervisor to sign. */
export function SettlementPaper({
  company,
  rep,
  sheet,
}: {
  company: string;
  rep: string;
  sheet: Sheet;
}) {
  const f = sheet.figures;
  const rows: [string, string | number][] = [
    ...(f
      ? ([
          ['المطلوب', f.planned],
          ['تمت', f.visited],
          ['فواتير البيع', `${f.salesCount} · ${f.salesTotal}`],
          ['المرتجعات', f.returnsTotal],
          ['المحصّل', f.collected],
        ] as [string, string | number][])
      : []),
    ['المتوقع مع المندوب', sheet.cashExpected],
    ['المبلغ المستلم', sheet.cashReceived],
  ];
  return (
    <PrintPortal page="size: A4; margin: 12mm;">
      <div style={{ fontSize: 13 }}>
        <h2>{company}</h2>
        <h3>
          {tr('ورقة التسوية اليومية')} · {rep} · {sheet.date}
        </h3>
        <table style={{ width: '100%' }}>
          <tbody>
            {rows.map(([label, value]) => (
              <tr key={label}>
                <td>{tr(label)}</td>
                <td>{value}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {sheet.differences.length ? (
          <>
            <h4>{tr('فروق الجرد')}</h4>
            {sheet.differences.map((d, i) => (
              <p key={i}>
                {d.name} {d.lotCode ?? ''}: {tr('الدفاتر')} {d.book} · {tr('المعدود')} {d.counted}
              </p>
            ))}
          </>
        ) : null}
        {sheet.note ? <p>{sheet.note}</p> : null}
        <p style={{ marginTop: 40 }}>
          {tr('توقيع المندوب')}: ........................ {tr('توقيع المشرف')}:
          ........................
        </p>
      </div>
    </PrintPortal>
  );
}

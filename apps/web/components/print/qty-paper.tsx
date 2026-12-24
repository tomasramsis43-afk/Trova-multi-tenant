'use client';

import { A4Document } from './a4-document';

/** A paper that lists goods and quantities with no prices: a transfer or a request for quotes. */
export function QtyPaper({
  title,
  number,
  warning,
  partyLabel,
  party,
  date,
  lines,
  notes,
}: {
  title: string;
  number: string | null;
  warning: string | null;
  partyLabel: string;
  party: string;
  date: string;
  lines: { key: number; name: string; qty: string; note?: string | null }[];
  notes: (string | null | undefined)[];
}) {
  return (
    <A4Document
      title={title}
      number={number}
      warning={warning}
      partyLabel={partyLabel}
      customer={{ nameAr: party, vatNumber: null, address: null }}
      dates={[['التاريخ', date]]} // i18n-ignore
      lines={[]}
      totals={{ netTotal: '0', taxTotal: '0', total: '0' }}
      notes={notes}
      body={
        <table>
          <thead>
            <tr>
              <th>#</th>
              <th>الصنف</th> {/* i18n-ignore */}
              <th className="n">الكمية</th> {/* i18n-ignore */}
              <th>ملاحظة</th> {/* i18n-ignore */}
            </tr>
          </thead>
          <tbody>
            {lines.map((l) => (
              <tr key={l.key}>
                <td>{l.key}</td>
                <td>{l.name}</td>
                <td className="n">{l.qty}</td>
                <td>{l.note}</td>
              </tr>
            ))}
          </tbody>
        </table>
      }
    />
  );
}

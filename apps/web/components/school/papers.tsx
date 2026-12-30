'use client';

import { formatAmount, formatDate } from '../../lib/format';
import { journeyOf } from '../../lib/journey';
import { useSession } from '../../lib/session';
import { A4Document } from '../print/a4-document';
import { useMoney } from '../sales/common';
import { MARKS, type Certificate, type Family, type Mark } from './data';

const useTraining = () => Boolean(journeyOf(useSession().access.company.sector)?.training);

const noTotals = { netTotal: '0', taxTotal: '0', total: '0' };

/** The certificate the school hands over: each subject, the whole and the attendance. */
export function CertificatePaper({ c }: { c: Certificate }) {
  const training = useTraining();
  const rows = [...c.subjects, ...(c.total ? [{ subject: 'المجموع', ...c.total }] : [])];
  return (
    <A4Document
      title="شهادة درجات"
      number={c.number}
      warning={null}
      dates={[
        ['من', c.startsOn],
        ['إلى', c.endsOn],
      ]}
      customer={{ nameAr: c.student, vatNumber: null, address: null }}
      partyLabel={training ? 'المتدرب' : 'الطالب'}
      lines={[]}
      totals={noTotals}
      notes={[]}
      body={
        <>
          <p>
            {c.group}
            {c.level ? `، ${c.level}` : ''}
          </p>
          <table className="a4-lines">
            <thead>
              <tr>
                <th className="a4-item">المادة</th>
                <th className="n">الدرجة</th>
                <th className="n">من</th>
                <th className="n">النسبة</th>
                <th>التقدير</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r, i) => (
                <tr key={i}>
                  <td className="a4-item">{r.subject ?? 'تقييمات عامة'}</td>
                  <td className="n">{Number(r.score)}</td>
                  <td className="n">{Number(r.max)}</td>
                  <td className="n">{r.percent}%</td>
                  <td>{r.mark}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p>
            الحضور:{' '}
            {(Object.keys(MARKS) as Mark[])
              .map((m) => `${MARKS[m]} ${c.attendance[m] ?? 0}`)
              .join('، ')}
          </p>
          <table className="a4-lines" style={{ marginTop: '14mm' }}>
            <tbody>
              <tr>
                <td>توقيع {training ? 'المدرب' : 'المعلم'}: ....................</td>
                <td>توقيع المدير: ....................</td>
              </tr>
            </tbody>
          </table>
        </>
      }
    />
  );
}

/** Everything one guardian owes and paid for all their children. */
export function FamilyPaper({ f }: { f: Family }) {
  const { currency } = useMoney();
  const training = useTraining();
  return (
    <A4Document
      title={training ? 'كشف المسدد' : 'كشف ولي الأمر'}
      number={null}
      warning={null}
      dates={[]}
      customer={{ nameAr: f.name, vatNumber: null, address: null }}
      partyLabel={training ? 'المسدد' : 'ولي الأمر'}
      lines={[]}
      totals={noTotals}
      notes={[]}
      body={
        <>
          <table className="a4-lines">
            <thead>
              <tr>
                <th className="a4-item">{training ? 'المتدرب' : 'الطالب'}</th>
                <th>{training ? 'الدورة' : 'الفصل'}</th>
                <th>الاستحقاق</th>
                <th className="n">القسط ({currency})</th>
                <th className="n">المدفوع</th>
                <th className="n">المتبقي</th>
              </tr>
            </thead>
            <tbody>
              {f.enrollments.flatMap((e) =>
                e.installments.map((i) => (
                  <tr key={i.id}>
                    <td className="a4-item">{e.student}</td>
                    <td>{e.group}</td>
                    <td>{formatDate(i.dueDate)}</td>
                    <td className="n">{formatAmount(i.amount)}</td>
                    <td className="n">{formatAmount(i.paid)}</td>
                    <td className="n">{formatAmount(i.open)}</td>
                  </tr>
                )),
              )}
            </tbody>
          </table>
          <p>
            الإجمالي {formatAmount(f.totals.agreed)}، المدفوع {formatAmount(f.totals.paid)}، المتبقي{' '}
            {formatAmount(f.totals.open)} {currency}
          </p>
        </>
      }
    />
  );
}

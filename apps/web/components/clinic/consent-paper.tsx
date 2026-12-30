'use client';

import { formatDate, formatDateTime } from '../../lib/format';
import { PrintPortal } from '../print/print-portal';
import { useSeller } from '../print/a4-document';
import type { Consent } from './consent-data';

const PARTS = [
  ['procedureName', 'الإجراء', 'Procedure'],
  ['expected', 'النتيجة المتوقعة', 'Expected result'],
  ['risks', 'المخاطر والمضاعفات المحتملة', 'Possible risks'],
  ['alternatives', 'البدائل المتاحة', 'Alternatives'],
  ['refusal', 'عواقب الرفض', 'Consequences of refusing'],
  ['notes', 'ملاحظات', 'Notes'],
] as const;

const SIGNERS = [
  ['المريض', 'Patient'],
  ['ولي الأمر أو الممثل النظامي (الاسم وصلة القرابة)', 'Guardian or representative'],
  ['الطبيب', 'Doctor'],
  ['الشاهد الأول', 'First witness'],
  ['الشاهد الثاني', 'Second witness'],
  ['المترجم', 'Interpreter'],
] as const;

/** The consent form as it is signed, on A4: in Arabic, and in English when the form has it. */
export function ConsentPaper({ consent: c }: { consent: Consent }) {
  const seller = useSeller();
  const english = c.form.bodyEn !== null;
  const both = (ar: string, en: string) => (english ? `${ar} / ${en}` : ar);
  const s = c.signature;
  const name = [
    s?.patient ? c.patient.name : '',
    s?.guardian ? `${s.guardian.name} (${s.guardian.relationship})` : '',
    c.doctor ?? '',
    s?.witnesses[0] ?? '',
    s?.witnesses[1] ?? '',
    c.details.interpreter ?? '',
  ];
  return (
    <PrintPortal page="size: A4; margin: 12mm;">
      <div className="a4">
        <p>{seller.tradeName ?? seller.legalName}</p>
        <h1>{c.form.titleAr}</h1>
        {english ? <h1 dir="ltr">{c.form.titleEn}</h1> : null}
        {c.status === 'cancelled' || c.status === 'withdrawn' ? (
          <div className="a4-warn">
            {c.status === 'cancelled' ? both('ملغى', 'Cancelled') : both('مسحوب', 'Withdrawn')}
          </div>
        ) : null}
        <p>
          {both('المريض', 'Patient')}: <bdi>{c.patient.name}</bdi> · {both('رقم الملف', 'File')}:{' '}
          <bdi dir="ltr">{c.patient.fileNo}</bdi>
          {c.patient.birthDate ? (
            <>
              {' '}
              · {both('تاريخ الميلاد', 'Born')}:{' '}
              <bdi dir="ltr">{formatDate(c.patient.birthDate)}</bdi>
            </>
          ) : null}
        </p>
        {c.doctor ? (
          <p>
            {both('الطبيب', 'Doctor')}: <bdi>{c.doctor}</bdi>
          </p>
        ) : null}
        <div style={{ whiteSpace: 'pre-wrap' }}>{c.form.bodyAr}</div>
        {english ? (
          <div dir="ltr" lang="en" style={{ whiteSpace: 'pre-wrap', marginTop: '3mm' }}>
            {c.form.bodyEn}
          </div>
        ) : null}
        {PARTS.map(([key, ar, en]) =>
          c.details[key] ? (
            <div key={key}>
              <h2>{both(ar, en)}</h2>
              <div dir="auto" style={{ whiteSpace: 'pre-wrap' }}>
                {c.details[key]}
              </div>
            </div>
          ) : null,
        )}
        <p>
          {both('لغة الشرح', 'Explained in')}: {c.language === 'en' ? 'English' : 'العربية'}
          {' · '}
          {both('طلب المريض نسخة', 'Copy requested')}: ☐ · {both('سُلّمت', 'Copy given')}: ☐
        </p>
        <table className="a4-lines a4-sign">
          <thead>
            <tr>
              <th className="a4-item">{both('الصفة', 'Capacity')}</th>
              <th>{both('الاسم', 'Name')}</th>
              <th>{both('التوقيع', 'Signature')}</th>
              <th>{both('التاريخ والوقت', 'Date and time')}</th>
            </tr>
          </thead>
          <tbody>
            {SIGNERS.map(([ar, en], i) => (
              <tr key={ar} style={{ height: '12mm' }}>
                <td className="a4-item">{both(ar, en)}</td>
                <td>
                  <bdi>{name[i]}</bdi>
                </td>
                <td />
                <td />
              </tr>
            ))}
          </tbody>
        </table>
        {c.signedAt ? (
          <p>
            سُجّل التوقيع: <bdi dir="ltr">{formatDateTime(c.signedAt)}</bdi>
            {c.validUntil ? (
              <>
                {' '}
                · صالح حتى <bdi dir="ltr">{formatDate(c.validUntil)}</bdi>
              </>
            ) : null}
          </p>
        ) : null}
        <div className="a4-memo">وثيقة طبية سرية: لا يطلع عليها إلا المريض ومن يأذن له.</div>
      </div>
    </PrintPortal>
  );
}

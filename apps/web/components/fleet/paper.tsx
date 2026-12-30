'use client';

import { formatDate } from '../../lib/format';
import { A4Document } from '../print/a4-document';
import { useMoney } from '../sales/common';
import { FUEL, type Rental, type TripDetail } from './data';

/** The rental contract on paper, Arabic like other documents: the clauses are the company's own. */
export function RentalPaper({ rental: r, terms }: { rental: Rental; terms: string | null }) {
  const { money, currency } = useMoney();
  const amount = (v: string) => `${money(v)} ${currency}`;
  const details: [string, string | null][] = [
    ['السيارة', `${r.plate} - ${r.vehicle}`],
    ['مدة الإيجار', `من ${formatDate(r.startDate)} إلى ${formatDate(r.endDate)}`],
    ['وقت التسليم', r.pickupTime],
    ['سعر اليوم شامل الضريبة', amount(r.dailyRate)],
    ['سعر الأسبوع', r.weeklyRate ? amount(r.weeklyRate) : null],
    ['سعر الشهر (30 يومًا)', r.monthlyRate ? amount(r.monthlyRate) : null],
    [
      'التأخير',
      r.lateHourRate
        ? `بعد ساعة سماح: ${amount(r.lateHourRate)} لكل ساعة، وبحد أقصى يوم`
        : 'بعد ساعة سماح: يوم إضافي',
    ],
    ['الكيلومترات المسموحة', r.kmPerDay ? `${r.kmPerDay} كم في اليوم` : null],
    ['سعر الكيلومتر الزيادة', r.kmPerDay ? amount(r.extraKmPrice) : null],
    ['رسوم التسليم في فرع آخر', Number(r.dropoffFee) ? amount(r.dropoffFee) : null],
    ['مبلغ الضمان والدفعات المحصلة', Number(r.deposits) ? amount(r.deposits) : null],
    ['العداد عند التسليم', r.kmOut === null ? null : String(r.kmOut)],
    ['الوقود عند التسليم', r.fuelOut === null ? null : FUEL[r.fuelOut]!],
    ['حالة السيارة عند التسليم', r.conditionOut],
  ];
  const driver: [string, string | null][] = [
    ['اسم السائق', r.renterName],
    ['رقم الهوية', r.renterIdNumber],
    [
      'رخصة القيادة',
      r.licenseNumber
        ? `${r.licenseNumber}${r.licenseExpiry ? `، تنتهي ${formatDate(r.licenseExpiry)}` : ''}`
        : null,
    ],
    ['سائق إضافي', r.extraDriverName],
    ['رخصة السائق الإضافي', r.extraDriverName ? r.extraDriverLicense : null],
  ];
  const table = (rows: [string, string | null][]) => (
    <table className="a4-lines">
      <tbody>
        {rows.map(([label, value]) =>
          value ? (
            <tr key={label}>
              <td className="a4-item">{label}</td>
              <td>{value}</td>
            </tr>
          ) : null,
        )}
      </tbody>
    </table>
  );
  return (
    <A4Document
      title="عقد تأجير سيارة"
      number={r.number}
      warning={r.status === 'cancelled' ? 'حجز ملغى' : null}
      dates={[['تاريخ البداية', r.startDate]]}
      customer={{ nameAr: r.customer, vatNumber: null, address: r.phone }}
      partyLabel="المستأجر"
      lines={[]}
      totals={{ netTotal: '0', taxTotal: '0', total: '0' }}
      notes={[]}
      body={
        <>
          <p>المؤجر: الشركة المذكورة أعلاه.</p>
          {table(details)}
          {table(driver)}
          {terms ? <div className="a4-memo">{terms}</div> : null}
          <p>
            يقر المستأجر باستلام السيارة بحالة سليمة، ويتحمل المخالفات المرورية خلال مدة الإيجار،
            وتُضاف على حسابه ولو وصلت بعد إرجاع السيارة.
          </p>
          <table className="a4-lines" style={{ marginTop: '14mm' }}>
            <tbody>
              <tr>
                <td>توقيع المؤجر: ....................</td>
                <td>توقيع المستأجر: ....................</td>
              </tr>
            </tbody>
          </table>
        </>
      }
    />
  );
}

/** The waybill that rides with the load; signed at the other end it is the proof of delivery. */
export function WaybillPaper({ trip: t }: { trip: TripDetail }) {
  const rows: [string, string | null][] = [
    ['من', t.origin],
    ['إلى', t.destination],
    ['الحمولة', t.cargo],
    ['العدد أو الوزن', t.cargoQty],
    ['المرسل إليه', t.consigneeName],
    ['جوال المرسل إليه', t.consigneePhone],
    ['السيارة', `${t.plate} - ${t.vehicle}`],
    ['السائق', t.driver],
    ['جوال السائق', t.driverPhone],
    ['رخصة القيادة', t.licenseNumber],
    ['رحلة العودة للرحلة', t.returnOf],
    ['عقد النقل', t.contract],
    ['المستلم', t.receivedBy],
    ['تاريخ الاستلام', t.deliveredOn ? formatDate(t.deliveredOn) : null],
    ['ملاحظات التسليم', t.deliveryNotes],
  ];
  return (
    <A4Document
      title="بوليصة شحن"
      number={t.number}
      warning={t.status === 'cancelled' ? 'رحلة ملغاة' : null}
      dates={[['تاريخ الرحلة', t.tripDate]]}
      customer={{ nameAr: t.customer, vatNumber: null, address: t.customerPhone }}
      partyLabel="المرسل"
      lines={[]}
      totals={{ netTotal: '0', taxTotal: '0', total: '0' }}
      notes={[]}
      body={
        <>
          <table className="a4-lines">
            <tbody>
              {rows.map(([label, value]) =>
                value ? (
                  <tr key={label}>
                    <td className="a4-item">{label}</td>
                    <td>{value}</td>
                  </tr>
                ) : null,
              )}
            </tbody>
          </table>
          <p>استلمت الحمولة الموضحة أعلاه سليمة وكاملة، ما لم تُذكر ملاحظة.</p>
          <table className="a4-lines" style={{ marginTop: '14mm' }}>
            <tbody>
              <tr>
                <td>توقيع السائق: ....................</td>
                <td>اسم المستلم وتوقيعه: ....................</td>
              </tr>
            </tbody>
          </table>
        </>
      }
    />
  );
}

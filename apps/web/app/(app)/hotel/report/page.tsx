'use client';

import { useState } from 'react';
import { HOTEL, ID_TYPES, type Guest } from '../../../../components/hotel/data';
import { Pending, useLoad } from '../../../../components/purchases/common';
import { useSave } from '../../../../components/hotel/dialogs';
import { Alert, Empty, Field } from '../../../../components/ui';
import { api } from '../../../../lib/api';
import { toCsv } from '../../../../lib/export';
import { formatAmount } from '../../../../lib/format';
import { tr } from '../../../../lib/i18n';
import { today } from '../../../../lib/ledger';
import { HOTEL_ERRORS } from '../../../../lib/messages/hotel';
import { can } from '../../../../lib/nav';
import { useSession } from '../../../../lib/session';

interface Occupancy {
  rooms: number;
  nightsSold: number;
  nightsAvailable: number;
  occupancy: number;
  averageRate: string;
  invoiced: string;
  invoices: number;
}
interface GuestRow extends Guest {
  reservation: string;
  room: string;
  checkedIn: string;
  departure: string;
}

/** The list the desk copies into Shomoos, as a spreadsheet. */
function guestCsv(rows: GuestRow[]): string {
  return toCsv(
    [
      tr('الاسم'),
      tr('نوع الهوية'),
      tr('رقم الهوية'),
      tr('الجنسية'),
      tr('الغرفة'),
      tr('تاريخ الوصول'),
      tr('تاريخ المغادرة'),
      tr('الحجز'),
    ],
    rows.map((g) => [
      g.name,
      tr(ID_TYPES[g.idType]),
      g.idNumber,
      g.nationality,
      g.room,
      g.checkedIn,
      g.departure,
      g.reservation,
    ]),
  );
}

function download(name: string, text: string): void {
  const url = URL.createObjectURL(new Blob([text], { type: 'text/csv;charset=utf-8' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export default function HotelReportPage() {
  const { access } = useSession();
  const occupancy = can(access, 'hotel.rooms.manage');
  const list = can(access, 'hotel.reservations.manage');
  const [from, setFrom] = useState(() => `${today().slice(0, 8)}01`);
  const [to, setTo] = useState(today);
  const range = `from=${from}&to=${to}`;
  const data = useLoad(
    async () => (occupancy ? await api<Occupancy>(`${HOTEL}/report?${range}`) : null),
    range,
    HOTEL_ERRORS,
  );
  const [empty, setEmpty] = useState(false);
  const file = useSave(() => {});

  return (
    <>
      <div className="t-ph">
        <h1>{tr('الإشغال وسجل النزلاء')}</h1>
      </div>
      <section className="t-panel t-panel-b">
        <div className="t-row">
          <Field
            label={tr('من')}
            type="date"
            value={from}
            onChange={(e) => {
              setFrom(e.target.value);
              setEmpty(false);
            }}
          />
          <Field
            label={tr('إلى')}
            type="date"
            value={to}
            onChange={(e) => {
              setTo(e.target.value);
              setEmpty(false);
            }}
          />
        </div>
      </section>
      {occupancy ? (
        data.error && data.data ? (
          // Never show another period's figures under these dates.
          <Alert tone="bad" title={data.error} />
        ) : !data.data ? (
          <Pending error={data.error} retry={data.reload} />
        ) : (
          <section className="t-panel">
            <div className="t-panel-h">
              <h2>{tr('الإشغال')}</h2>
            </div>
            <div className="t-panel-b">
              {data.data.rooms ? (
                <>
                  <p>
                    <strong>
                      {tr('نسبة الإشغال {percent}%', { percent: data.data.occupancy })}
                    </strong>
                  </p>
                  <p>
                    {tr('{sold} ليلة مباعة من {all}', {
                      sold: data.data.nightsSold,
                      all: data.data.nightsAvailable,
                    })}
                  </p>
                  <p>
                    {tr('متوسط سعر الليلة شامل الضريبة {amount}', {
                      amount: formatAmount(data.data.averageRate),
                    })}
                  </p>
                  <p>
                    {tr('فواتير الفترة {amount} ({count} فاتورة)', {
                      amount: formatAmount(data.data.invoiced),
                      count: data.data.invoices,
                    })}
                  </p>
                </>
              ) : (
                <Empty title={tr('لا توجد غرف')} />
              )}
            </div>
          </section>
        )
      ) : null}
      {list ? (
        <section className="t-panel">
          <div className="t-panel-h">
            <h2>{tr('سجل النزلاء (شموس)')}</h2>
          </div>
          <div className="t-panel-b">
            <p className="t-muted">
              {tr('كل من سكن في الفترة ببيانات هويته. نزّله وارفعه أو انقله على منصة «شموس».')}
            </p>
            {file.error ? <Alert tone="bad" title={file.error} /> : null}
            {empty ? <p>{tr('لا يوجد نزلاء في هذه الفترة.')}</p> : null}
            <button
              type="button"
              className="t-btn t-btn-primary"
              disabled={file.busy}
              onClick={() =>
                void file.save(async () => {
                  const rows = await api<GuestRow[]>(`${HOTEL}/guests?${range}`);
                  setEmpty(rows.length === 0);
                  if (rows.length) download(`guests-${from}-${to}.csv`, guestCsv(rows));
                })
              }
            >
              {tr('تنزيل السجل')}
            </button>
          </div>
        </section>
      ) : null}
    </>
  );
}

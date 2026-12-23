'use client';

import Link from 'next/link';
import { useState } from 'react';
import { CHANNEL_NAME, MKT, type Channel } from '../../../../components/marketing/data';
import { errorText, Pending, useLoad } from '../../../../components/purchases/common';
import { Alert, Empty, Field, SelectField, SubmitButton } from '../../../../components/ui';
import { api } from '../../../../lib/api';
import { MARKETING_ERRORS } from '../../../../lib/messages/marketing';

interface Optout {
  channel: Channel;
  address: string;
  source: 'link' | 'manual';
  createdAt: string;
}

export default function OptoutsPage() {
  const list = useLoad(() => api<Optout[]>(`${MKT}/optouts`), '', MARKETING_ERRORS);
  const [channel, setChannel] = useState<Channel>('email');
  const [address, setAddress] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function add(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api(`${MKT}/optouts`, { method: 'POST', body: { channel, address } });
      setAddress('');
      list.reload();
    } catch (err) {
      setError(errorText(err, MARKETING_ERRORS));
    }
    setBusy(false);
  }

  return (
    <>
      <div className="t-ph">
        <div>
          <h1>من أوقف الرسائل</h1>
          <p className="t-muted">
            <Link href="/marketing">الحملات</Link> · لا تصلهم أي حملة.
          </p>
        </div>
      </div>
      {error ? <Alert tone="bad" title={error} /> : null}
      <form className="t-panel t-row" style={{ padding: 16, flexWrap: 'wrap' }} onSubmit={add}>
        <SelectField
          label="القناة"
          value={channel}
          onChange={(e) => setChannel(e.target.value as Channel)}
        >
          <option value="email">بريد</option>
          <option value="whatsapp">واتساب</option>
        </SelectField>
        <Field
          label={channel === 'email' ? 'البريد' : 'رقم الهاتف'}
          dir="ltr"
          value={address}
          maxLength={200}
          onChange={(e) => setAddress(e.target.value)}
        />
        <SubmitButton busy={busy} className="t-btn t-btn-primary">
          أضف
        </SubmitButton>
      </form>
      {!list.data ? (
        <Pending error={list.error} retry={list.reload} />
      ) : (
        <section className="t-panel">
          {list.data.length ? (
            <div className="t-tablewrap">
              <table className="t-table">
                <thead>
                  <tr>
                    <th>العنوان</th>
                    <th>القناة</th>
                    <th>الطريقة</th>
                    <th>التاريخ</th>
                  </tr>
                </thead>
                <tbody>
                  {list.data.map((o) => (
                    <tr key={`${o.channel}|${o.address}`}>
                      <td dir="ltr">{o.address}</td>
                      <td>{CHANNEL_NAME[o.channel]}</td>
                      <td>{o.source === 'link' ? 'من رابط الرسالة' : 'أضافها موظف'}</td>
                      <td>{new Date(o.createdAt).toLocaleDateString('ar-EG-u-ca-gregory')}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <Empty title="لم يوقف أحد الرسائل" />
          )}
        </section>
      )}
    </>
  );
}

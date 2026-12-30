'use client';

import { useState } from 'react';
import { api } from '../../lib/api';
import { formatDate } from '../../lib/format';
import { tr } from '../../lib/i18n';
import { REAL_ESTATE_ERRORS } from '../../lib/messages/real-estate';
import { useSession } from '../../lib/session';
import { useLoad } from '../purchases/common';
import { waLink } from '../site-admin/data';
import { Alert, Dialog } from '../ui';
import { RE } from './data';
import { useSave } from './dialogs';

/** The link that opens the tenant's own page. The server shows it once, when it is made. */
export function PortalDialog({
  id,
  phone,
  onClose,
}: {
  id: string;
  phone: string | null;
  onClose: () => void;
}) {
  const { access } = useSession();
  const [link, setLink] = useState('');
  const status = useLoad(
    () => api<{ since: string | null }>(`${RE}/leases/${id}/portal`),
    id,
    REAL_ESTATE_ERRORS,
  );
  const act = useSave(() => status.reload());
  const company = access.company.tradeName ?? access.company.legalName;
  // Sent to the tenant, so it stays in Arabic.
  const text = `مرحبًا، هذه صفحتكم لدى ${company} لمتابعة الأقساط وإرسال بلاغات الصيانة: ${link}`; // i18n-ignore

  return (
    <Dialog
      title={tr('صفحة المستأجر')}
      onClose={onClose}
      footer={
        <button type="button" className="t-btn t-btn-ghost" onClick={onClose}>
          {tr('إغلاق')}
        </button>
      }
    >
      {(act.error ?? status.error) ? (
        <Alert tone="bad" title={(act.error ?? status.error)!} />
      ) : null}
      <p>
        {tr(
          'رابط خاص يرى منه المستأجر أقساط هذا العقد ويرسل بلاغ صيانة. من يملك الرابط يرى ما فيه، فأرسله للمستأجر وحده.',
        )}
      </p>
      {status.data?.since && !link ? (
        <p>{tr('يوجد رابط فعّال منذ {date}.', { date: formatDate(status.data.since) })}</p>
      ) : null}
      {link ? (
        <>
          <p dir="ltr" style={{ overflowWrap: 'anywhere' }}>
            {link}
          </p>
          <p>{tr('انسخه الآن؛ لن يظهر مرة أخرى.')}</p>
          <div className="t-row">
            <button
              type="button"
              className="t-btn t-btn-secondary t-btn-sm"
              onClick={() => void navigator.clipboard.writeText(link)}
            >
              {tr('نسخ')}
            </button>
            {phone ? (
              <a
                className="t-btn t-btn-secondary t-btn-sm"
                target="_blank"
                rel="noreferrer"
                href={`${waLink(phone, access.company.countryCode)}?text=${encodeURIComponent(text)}`}
              >
                {tr('إرسال بواتساب')}
              </a>
            ) : null}
          </div>
        </>
      ) : null}
      <div className="t-row">
        <button
          type="button"
          className="t-btn t-btn-primary t-btn-sm"
          disabled={act.busy}
          onClick={() =>
            void act.save(async () => {
              const made = await api<{ token: string }>(`${RE}/leases/${id}/portal`, {
                method: 'POST',
              });
              setLink(`${window.location.origin}/tenant#${made.token}`);
            })
          }
        >
          {status.data?.since ? tr('رابط جديد (يوقف السابق)') : tr('إنشاء الرابط')}
        </button>
        {status.data?.since ? (
          <button
            type="button"
            className="t-btn t-btn-ghost t-btn-sm"
            disabled={act.busy}
            onClick={() =>
              void act.save(async () => {
                await api(`${RE}/leases/${id}/portal`, { method: 'DELETE' });
                setLink('');
              })
            }
          >
            {tr('إيقاف الرابط')}
          </button>
        ) : null}
      </div>
    </Dialog>
  );
}

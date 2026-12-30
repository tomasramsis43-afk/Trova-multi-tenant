'use client';

import { useId, useState } from 'react';
import { api } from '../../lib/api';
import { formatDate } from '../../lib/format';
import { tr } from '../../lib/i18n';
import { SCHOOL_ERRORS } from '../../lib/messages/school';
import { useSession } from '../../lib/session';
import { useLoad } from '../purchases/common';
import { waLink } from '../site-admin/data';
import { Alert, Dialog } from '../ui';
import { SCHOOL } from './data';
import { useSave } from './dialogs';

/** One message to a guardian, a class, or (neither) everyone. */
export function MessageDialog({
  to,
  customerId,
  groupId,
  onClose,
  onSent,
}: {
  to: string;
  customerId?: string;
  groupId?: string;
  onClose: () => void;
  onSent: () => void;
}) {
  const [body, setBody] = useState('');
  const bodyId = useId();
  const act = useSave(() => {
    onSent();
    onClose();
  });
  return (
    <Dialog
      title={tr('رسالة إلى {name}', { name: to })}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="t-btn t-btn-ghost" onClick={onClose}>
            {tr('إلغاء')}
          </button>
          <button
            type="button"
            className="t-btn t-btn-primary"
            disabled={act.busy || !body.trim()}
            onClick={() =>
              void act.save(() =>
                api(`${SCHOOL}/messages`, {
                  method: 'POST',
                  body: { customerId, groupId, body: body.trim() },
                }),
              )
            }
          >
            {tr('إرسال')}
          </button>
        </>
      }
    >
      {act.error ? <Alert tone="bad" title={act.error} /> : null}
      <div className="t-field">
        <label className="t-label" htmlFor={bodyId}>
          {tr('نص الرسالة')}
        </label>
        <textarea
          id={bodyId}
          className="t-textarea"
          rows={5}
          maxLength={1000}
          value={body}
          onChange={(e) => setBody(e.target.value)}
        />
      </div>
      <p className="t-muted">{tr('تظهر في صفحة ولي الأمر التي يفتحها برابطه.')}</p>
    </Dialog>
  );
}

/** The link that opens the guardian's own page. The server shows it once, when it is made. */
export function GuardianLinkDialog({
  customerId,
  phone,
  onClose,
}: {
  customerId: string;
  phone: string | null;
  onClose: () => void;
}) {
  const { access } = useSession();
  const [link, setLink] = useState('');
  const path = `${SCHOOL}/guardians/${customerId}/portal`;
  const status = useLoad(() => api<{ since: string | null }>(path), customerId, SCHOOL_ERRORS);
  const act = useSave(() => status.reload());
  const company = access.company.tradeName ?? access.company.legalName;
  // Sent to the guardian, so it stays in Arabic.
  const text = `مرحبًا، هذه صفحتكم لدى ${company} لمتابعة الأبناء والرسوم ومراسلتنا: ${link}`; // i18n-ignore

  return (
    <Dialog
      title={tr('صفحة ولي الأمر')}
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
          'رابط خاص يرى منه ولي الأمر حضور أبنائه ودرجاتهم وجدولهم والأقساط ويراسلكم. من يملك الرابط يرى ما فيه، فأرسله لولي الأمر وحده.',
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
              const made = await api<{ token: string }>(path, { method: 'POST' });
              setLink(`${window.location.origin}/guardian#${made.token}`);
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
                await api(path, { method: 'DELETE' });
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

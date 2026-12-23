'use client';

import { api } from '../../lib/api';
import { problemText, type Problem } from '../../lib/messages/e-invoicing';
import { can } from '../../lib/nav';
import { useSession } from '../../lib/session';
import { Messages, useAction } from '../sales/common';
import {
  canRetry,
  E_STATUS,
  ENVIRONMENT,
  ETA,
  ZATCA,
  type EInvoice,
  type EInvoiceStatus,
  type EtaInvoice,
  type TaxSystem,
} from './data';
import { tr } from '../../lib/i18n';

export function EStatusBadge({ status }: { status: EInvoiceStatus }) {
  const s = E_STATUS[status];
  return <span className={`t-badge ${s.tone}`}>{tr(s.text)}</span>;
}

export function Problems({ list }: { list: Problem[] }) {
  if (list.length === 0) return null;
  return (
    <ul style={{ margin: 0, paddingInlineStart: 20 }}>
      {list.map((p, i) => (
        <li key={i}>{problemText(p)}</li>
      ))}
    </ul>
  );
}

/** Saves the signed file. It is never opened as a page. */
export async function downloadFile(system: TaxSystem, id: string): Promise<void> {
  const f = await api<{ name: string; xml?: string; json?: string }>(
    `${system.base}/documents/${id}/file`,
  );
  const type = system.file.toLowerCase();
  const url = URL.createObjectURL(
    new Blob([f.xml ?? f.json ?? ''], { type: `application/${type}` }),
  );
  const a = document.createElement('a');
  a.href = url;
  a.download = `${f.name}.${type}`;
  a.click();
  URL.revokeObjectURL(url);
}

/** Under a posted invoice or credit note: where its e-invoice stands. */
export function EInvoicePanel({
  eInvoice: e,
  onChanged,
}: {
  eInvoice: EInvoice | EtaInvoice | null | undefined;
  onChanged: () => void;
}) {
  const { access } = useSession();
  const { busy, error, notice, run } = useAction();
  if (!e) return null;
  const system = e.authority ? ETA : ZATCA;
  const zatca = e.authority ? null : e;
  const built = zatca
    ? zatca.simplified !== null
    : e.status !== 'pending' && e.status !== 'blocked';

  async function retry(id: string) {
    const ok = await run(async () => {
      await api(`${system.base}/documents/${id}/retry`, { method: 'POST' });
      return tr('سيُعاد إرسالها خلال لحظات. حدّث الصفحة لمعرفة النتيجة.');
    });
    if (ok) onChanged();
  }

  const accepted = e.status === 'cleared' || e.status === 'reported';
  return (
    <section className="t-panel">
      <div className="t-panel-h t-row">
        <b>{tr('الفاتورة الإلكترونية')}</b>
        <EStatusBadge status={e.status} />
        {typeof zatca?.simplified === 'boolean' ? (
          <span className="t-muted">{zatca.simplified ? tr('مبسطة') : tr('ضريبية')}</span>
        ) : null}
        {!zatca ? (
          <span className="t-badge is-warn">{tr('بيئة تجريبية')}</span>
        ) : zatca.environment && zatca.environment !== 'production' ? (
          <span className="t-badge is-warn">{tr(ENVIRONMENT[zatca.environment])}</span>
        ) : null}
        <div className="t-row t-push">
          {built && can(access, 'e_invoicing.documents.view') ? (
            <button
              type="button"
              className="t-btn t-btn-ghost t-btn-sm"
              disabled={busy}
              onClick={() => void run(() => downloadFile(system, e.id))}
            >
              {tr('تنزيل {file}', { file: system.file })}
            </button>
          ) : null}
          {canRetry(e.status, e.problems) && can(access, 'e_invoicing.documents.send') ? (
            <button
              type="button"
              className="t-btn t-btn-secondary t-btn-sm"
              disabled={busy}
              onClick={() => void retry(e.id)}
            >
              {tr('إعادة الإرسال')}
            </button>
          ) : null}
        </div>
      </div>
      {error || notice || e.problems.length ? (
        <div className="t-panel-b">
          <Messages error={error} notice={notice} />
          {accepted && e.problems.length ? (
            <p className="t-muted">{tr('ملاحظات من الهيئة:')}</p>
          ) : null}
          <Problems list={e.problems} />
        </div>
      ) : null}
    </section>
  );
}

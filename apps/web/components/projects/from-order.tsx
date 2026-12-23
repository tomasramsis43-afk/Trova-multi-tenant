'use client';

import { useRouter } from 'next/navigation';
import { useState, type FormEvent } from 'react';
import { api, ApiError } from '../../lib/api';
import { messageFor } from '../../lib/errors';
import { PROJECTS_ERRORS } from '../../lib/messages/projects';
import { can } from '../../lib/nav';
import { useSession } from '../../lib/session';
import { Alert, Dialog, Field } from '../ui';
import { PROJECTS } from './data';
import { tr } from '../../lib/i18n';

/** A project for a confirmed sales order: its customer and value come from the order. */
export function CreateFromOrder({ orderId, number }: { orderId: string; number: string | null }) {
  const router = useRouter();
  const { access } = useSession();
  const [open, setOpen] = useState(false);
  const [name, setName] = useState(`مشروع أمر البيع ${number ?? ''}`.trim()); // i18n-ignore: stored data
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const allowed =
    access.modules.includes('projects') &&
    can(access, 'projects.projects.manage') &&
    can(access, 'sales.invoices.create');
  if (!allowed) return null;

  async function create(e: FormEvent) {
    e.preventDefault();
    if (!name.trim()) return;
    setBusy(true);
    setError(null);
    try {
      const r = await api<{ id: string }>(PROJECTS, {
        method: 'POST',
        body: { name: name.trim(), orderId },
      });
      router.push(`/projects/${r.id}`);
    } catch (err) {
      // Some codes are shared with purchases, which word them for their own order.
      const own = err instanceof ApiError ? PROJECTS_ERRORS[err.code] : undefined;
      setError(own ? tr(own) : messageFor(err));
      setBusy(false);
    }
  }

  return (
    <>
      <button type="button" className="t-btn t-btn-secondary" onClick={() => setOpen(true)}>
        {tr('إنشاء مشروع')}
      </button>
      {open ? (
        <Dialog
          title={tr('مشروع من أمر البيع')}
          onClose={() => setOpen(false)}
          footer={
            <>
              <button type="button" className="t-btn t-btn-ghost" onClick={() => setOpen(false)}>
                {tr('تراجع')}
              </button>
              <button
                type="submit"
                form="from-order"
                className="t-btn t-btn-primary"
                disabled={busy || !name.trim()}
              >
                {tr('إنشاء')}
              </button>
            </>
          }
        >
          {error ? <Alert tone="bad" title={error} /> : null}
          <form id="from-order" onSubmit={create}>
            <Field
              label={tr('اسم المشروع')}
              maxLength={200}
              required
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          </form>
        </Dialog>
      ) : null}
    </>
  );
}

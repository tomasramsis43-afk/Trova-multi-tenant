'use client';

import { api } from '../../lib/api';
import { useSession } from '../../lib/session';
import { Messages, useAction } from '../sales/common';
import { mayStart } from './use-setup';
import { tr } from '../../lib/i18n';

/** Fills what a company is missing to bill: accounts, tax, warehouse and a service item. */
export function StarterButton({ onDone }: { onDone: () => void }) {
  const { access } = useSession();
  const { busy, error, notice, run } = useAction();
  if (!mayStart(access)) return null;

  async function start() {
    const ok = await run(async () => {
      const r = await api<{ created: string[]; missing: string[] }>('/v1/company/starter', {
        method: 'POST',
        body: {},
      });
      return r?.missing?.length
        ? tr('جهّزنا ما استطعنا، وبقيت أمور يضبطها المحاسب من الإعدادات.')
        : tr('جهّزنا الحسابات والضريبة.');
    });
    if (ok) onDone();
  }

  return (
    <>
      <Messages error={error} notice={notice} />
      <button
        type="button"
        className="t-btn t-btn-secondary"
        disabled={busy}
        onClick={() => void start()}
      >
        {tr('جهّز الحسابات والضريبة')}
      </button>
    </>
  );
}

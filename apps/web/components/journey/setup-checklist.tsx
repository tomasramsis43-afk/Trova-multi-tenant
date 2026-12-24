'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { readFlag, writeFlag } from '../../lib/device-flags';
import type { SetupStepId } from '../../lib/journey';
import { can, canCompany } from '../../lib/nav';
import { useSession } from '../../lib/session';
import { ProjectDialog } from '../projects/project-dialog';
import { Dialog } from '../ui';
import { QuickCustomer } from './quick-customer';
import { StarterButton } from './starter-button';
import type { Setup } from './use-setup';
import { tr } from '../../lib/i18n';

const STEPS: Record<SetupStepId, { title: string; hint: string }> = {
  company: { title: 'بيانات شركتك', hint: 'الاسم والرقم الضريبي' },
  customer: { title: 'أول عميل', hint: 'يكفي الاسم والجوال' },
  project: { title: 'أول مشروع', hint: 'اسمه وقيمته وبنود العقد' },
};

function left(n: number): string {
  if (n === 1) return tr('بقيت خطوة واحدة');
  if (n === 2) return tr('بقيت خطوتان');
  return tr('بقيت {n} خطوات', { n });
}

export function SetupChecklist({ setup, onChange }: { setup: Setup; onChange: () => void }) {
  const router = useRouter();
  const { access } = useSession();
  const [later, setLater] = useState(() => readFlag('setup-later', access.companyId));
  const [adding, setAdding] = useState<'customer' | 'project' | null>(null);
  const next = setup.steps.find((s) => !s.done);
  if (!next) return null;
  const count = setup.steps.filter((s) => !s.done).length;
  const keep = (on: boolean) => {
    writeFlag('setup-later', access.companyId, on);
    setLater(on);
  };

  if (later) {
    return (
      <p className="t-slim">
        <span>{left(count)}</span>
        <button type="button" className="t-btn t-btn-ghost t-btn-sm" onClick={() => keep(false)}>
          {tr('أكملها')}
        </button>
      </p>
    );
  }

  const start = (id: SetupStepId) => {
    const label = tr('ابدأ');
    const button = (onClick: () => void) => (
      <button type="button" className="t-btn t-btn-primary" onClick={onClick}>
        {label}
      </button>
    );
    if (id === 'company') {
      return (
        <Link className="t-btn t-btn-primary" href="/settings/company">
          {label}
        </Link>
      );
    }
    if (id === 'customer') {
      return canCompany(access, 'sales.customers.manage') ? button(() => setAdding(id)) : null;
    }
    if (!can(access, 'projects.projects.manage')) return null;
    return button(() => {
      if (setup.bareProject) router.push(`/projects/${setup.bareProject}?tab=billing`);
      else setAdding(id);
    });
  };

  return (
    <section className="t-panel" aria-labelledby="h-setup">
      <div className="t-panel-b">
        <h2 id="h-setup">{left(count)}</h2>
        {setup.starterMissing ? <StarterButton onDone={onChange} /> : null}
      </div>
      <ol className="t-rows">
        {setup.steps.map((s, i) => (
          <li key={s.id}>
            <span className={`t-step-dot${s.done ? ' is-done' : ''}`} aria-hidden="true">
              {s.done ? '✓' : i + 1}
            </span>
            <span className="t-grow">
              <b>{tr(STEPS[s.id].title)}</b>
              <small>{s.done ? tr('تم') : tr(STEPS[s.id].hint)}</small>
              {s.id === 'company' && !s.done ? (
                <button
                  type="button"
                  className="t-btn t-btn-ghost t-btn-sm"
                  style={{ alignSelf: 'flex-start' }}
                  onClick={() => {
                    writeFlag('no-vat', access.companyId, true);
                    onChange();
                  }}
                >
                  {tr('غير مسجلين في ضريبة القيمة المضافة')}
                </button>
              ) : null}
            </span>
            {s === next ? start(s.id) : null}
          </li>
        ))}
      </ol>
      <div className="t-panel-f">
        <button type="button" className="t-btn t-btn-ghost" onClick={() => keep(true)}>
          {tr('أكمل لاحقًا')}
        </button>
      </div>
      {adding === 'customer' ? (
        <Dialog
          title={tr('أول عميل')}
          onClose={() => setAdding(null)}
          footer={
            <button type="button" className="t-btn t-btn-ghost" onClick={() => setAdding(null)}>
              {tr('إغلاق')}
            </button>
          }
        >
          <QuickCustomer
            onCancel={() => setAdding(null)}
            onCreated={() => {
              setAdding(null);
              onChange();
            }}
          />
        </Dialog>
      ) : null}
      {adding === 'project' ? (
        <ProjectDialog
          onClose={() => setAdding(null)}
          onSaved={(id) => router.push(`/projects/${id}?tab=billing`)}
        />
      ) : null}
    </section>
  );
}

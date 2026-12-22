'use client';

import { compare, div, mul, sub } from '@trova/money';
import { useState, type FormEvent, type ReactNode } from 'react';
import { api } from '../../lib/api';
import { formatDate } from '../../lib/format';
import { can } from '../../lib/nav';
import { useSession } from '../../lib/session';
import { PRICE } from '../sales/amounts';
import { ConfirmDialog, latin, Messages, useAction, useMoney } from '../sales/common';
import { Dialog, Empty, Field } from '../ui';
import {
  hoursText,
  isClosed,
  MILESTONES,
  PROJECTS,
  usePeople,
  type Milestone,
  type ProjectDetail,
} from './data';
import { Meter, TaskProgress } from './progress';

function Stat({ label, value, note }: { label: string; value: ReactNode; note?: ReactNode }) {
  return (
    <div className="t-stat">
      <div className="t-stat-l">{label}</div>
      <div className="t-stat-v t-num">{value}</div>
      {note ? <div className="t-stat-n">{note}</div> : null}
    </div>
  );
}

/** The money of a project. Drawn only when the server sends it. */
function Money({ project }: { project: ProjectDetail }) {
  const { currency, money } = useMoney();
  const f = project.finance!;
  const { contractValue, budget, hourlyCost } = project;
  const over = budget !== null && compare(f.cost, budget) > 0;
  const used =
    budget !== null && compare(budget, '0') > 0 ? Number(div(mul(f.cost, '100'), budget, 0)) : null;
  const left =
    contractValue !== null && compare(contractValue, f.revenue) > 0
      ? sub(contractValue, f.revenue)
      : '0';
  return (
    <>
      <section className="t-panel" aria-label="أرقام المشروع">
        <div className="t-stats">
          <Stat
            label={`قيمة العقد (${currency})`}
            value={contractValue === null ? '—' : money(contractValue)}
          />
          <Stat label="الإيراد المرحَّل" value={money(f.revenue)} />
          <Stat label="التكلفة المرحَّلة" value={money(f.cost)} />
          <Stat label="الربح" value={money(f.profit)} />
          <Stat label="المتبقي للفوترة" value={contractValue === null ? '—' : money(left)} />
        </div>
        {budget !== null ? (
          <div className="t-panel-b" style={{ display: 'grid', gap: 6 }}>
            <span>
              المصروف من الميزانية <span className="t-num">{money(f.cost)}</span> من{' '}
              <span className="t-num">{money(budget)}</span> {currency}{' '}
              {used !== null ? <span className="t-num">({used}%)</span> : null}{' '}
              {over ? <span className="t-badge is-bad">تجاوز الميزانية</span> : null}
            </span>
            <Meter percent={used ?? (over ? 100 : 0)} label="المصروف من الميزانية" bad={over} />
          </div>
        ) : null}
        {hourlyCost !== null ? (
          <p className="t-panel-b t-muted" style={{ margin: 0 }}>
            تقدير تكلفة الساعات: <span className="t-num">{money(f.timeCost)}</span> {currency}. هو
            تقدير من الساعات المسجلة، غير مقيد في الدفاتر ولا يدخل في الربح.
          </p>
        ) : null}
      </section>
      <section className="t-panel" aria-labelledby="h-accounts">
        <div className="t-panel-h">
          <h2 id="h-accounts">حسابات الإيراد والتكلفة</h2>
        </div>
        {f.accounts.length === 0 ? (
          <Empty title="لم يُرحَّل على المشروع شيء بعد" icon="info" />
        ) : (
          <div className="t-tablewrap">
            <table className="t-table">
              <thead>
                <tr>
                  <th>الحساب</th>
                  <th>النوع</th>
                  <th className="n">المبلغ</th>
                </tr>
              </thead>
              <tbody>
                {[...f.accounts]
                  .sort((a, b) => (a.type === b.type ? 0 : a.type === 'revenue' ? -1 : 1))
                  .map((a) => (
                    <tr key={a.id}>
                      <td>
                        <span className="t-num">{a.code}</span> {a.nameAr}
                      </td>
                      <td>{a.type === 'revenue' ? 'إيراد' : 'تكلفة'}</td>
                      <td className="n t-num">{money(a.amount)}</td>
                    </tr>
                  ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </>
  );
}

export function Overview({ project, onChange }: { project: ProjectDetail; onChange: () => void }) {
  const { money } = useMoney();
  const { personName } = usePeople();
  const p = project;
  const finance = p.finance !== null;

  const facts: [string, ReactNode][] = [
    ['العميل', p.customer ? `${p.customer.code} ${p.customer.nameAr}` : null],
    ['مدير المشروع', p.managerId ? personName(p.managerId) : null],
    ['البداية', p.startDate ? formatDate(p.startDate) : null],
    ['التسليم', p.dueDate ? formatDate(p.dueDate) : null],
    ['أُغلق', p.closedAt ? formatDate(p.closedAt) : null],
    // With the accounting app off there are no figures to draw, only what was agreed.
    ['قيمة العقد', !finance && p.contractValue !== null ? money(p.contractValue) : null],
    ['ميزانية التكلفة', !finance && p.budget !== null ? money(p.budget) : null],
    ['تكلفة الساعة', p.hourlyCost !== null ? money(p.hourlyCost) : null],
  ];

  return (
    <>
      {finance ? <Money project={p} /> : null}
      <section className="t-panel">
        <div className="t-panel-b t-row" style={{ gap: 32 }}>
          <div style={{ flex: '1 1 200px' }}>
            <TaskProgress done={p.tasks.done} total={p.tasks.total} />
          </div>
          {p.tasks.overdue ? (
            <span className="t-badge is-bad">متأخرة: {p.tasks.overdue}</span>
          ) : null}
          <span>
            الساعات المسجلة <b className="t-num">{hoursText(p.minutes)}</b>
          </span>
        </div>
      </section>
      <div className="t-leadpage">
        <Milestones project={p} onChange={onChange} />
        <section className="t-panel" aria-labelledby="h-facts">
          <div className="t-panel-h">
            <h2 id="h-facts">البيانات</h2>
          </div>
          <dl className="t-panel-b t-facts">
            {facts.map(([label, value]) =>
              value ? (
                <div key={label}>
                  <dt>{label}</dt>
                  <dd>{value}</dd>
                </div>
              ) : null,
            )}
          </dl>
          {p.notes ? (
            <p className="t-panel-b" style={{ whiteSpace: 'pre-wrap', paddingTop: 0 }}>
              {p.notes}
            </p>
          ) : null}
        </section>
      </div>
    </>
  );
}

function Milestones({ project, onChange }: { project: ProjectDetail; onChange: () => void }) {
  const { access } = useSession();
  const { money } = useMoney();
  const manage = can(access, 'projects.projects.manage') && !isClosed(project.status);
  const [editing, setEditing] = useState<Milestone | 'new' | null>(null);
  const [removing, setRemoving] = useState<Milestone | null>(null);
  const { busy, error, run } = useAction();

  async function act(fn: () => Promise<void>) {
    await run(fn);
    setRemoving(null);
    onChange();
  }

  return (
    <section className="t-panel" aria-labelledby="h-milestones">
      <div className="t-panel-h">
        <h2 id="h-milestones">مراحل المشروع</h2>
        {manage ? (
          <button
            type="button"
            className="t-btn t-btn-secondary t-btn-sm t-push"
            onClick={() => setEditing('new')}
          >
            مرحلة جديدة
          </button>
        ) : null}
      </div>
      <Messages error={error} />
      {project.milestones.length === 0 ? (
        <Empty title="لا توجد مراحل" icon="info" />
      ) : (
        <ul className="t-list">
          {project.milestones.map((m) => (
            <li key={m.id} className="t-list-row" style={{ flexWrap: 'wrap' }}>
              <span style={{ flex: '1 1 160px', minWidth: 0 }}>
                <b>{m.name}</b>
                <span className="t-sub">
                  {m.dueDate ? `الموعد ${formatDate(m.dueDate)} · ` : ''}
                  المهام {m.tasks.done}/{m.tasks.total}
                  {m.amount !== null ? ` · ${money(m.amount)}` : ''}
                </span>
              </span>
              {m.reachedAt ? <span className="t-badge is-ok">تحققت</span> : null}
              {manage ? (
                <span className="t-row">
                  <button
                    type="button"
                    className="t-btn t-btn-ghost t-btn-sm"
                    disabled={busy}
                    aria-label={`${m.reachedAt ? 'لم تتحقق' : 'تحققت'}: ${m.name}`}
                    onClick={() =>
                      void act(async () => {
                        await api(`${MILESTONES}/${m.id}`, {
                          method: 'PATCH',
                          body: { reached: !m.reachedAt },
                        });
                      })
                    }
                  >
                    {m.reachedAt ? 'إلغاء التحقق' : 'تحققت'}
                  </button>
                  <button
                    type="button"
                    className="t-btn t-btn-ghost t-btn-sm"
                    aria-label={`تعديل ${m.name}`}
                    onClick={() => setEditing(m)}
                  >
                    تعديل
                  </button>
                  <button
                    type="button"
                    className="t-btn t-btn-ghost t-btn-sm"
                    aria-label={`حذف ${m.name}`}
                    onClick={() => setRemoving(m)}
                  >
                    حذف
                  </button>
                </span>
              ) : null}
            </li>
          ))}
        </ul>
      )}
      {editing ? (
        <MilestoneDialog
          projectId={project.id}
          milestone={editing === 'new' ? undefined : editing}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            onChange();
          }}
        />
      ) : null}
      {removing ? (
        <ConfirmDialog
          title="حذف المرحلة"
          confirm="نعم، احذفها"
          danger
          busy={busy}
          onClose={() => setRemoving(null)}
          onConfirm={() =>
            void act(async () => {
              await api(`${MILESTONES}/${removing.id}`, { method: 'DELETE' });
            })
          }
        >
          تُحذف مرحلة «{removing.name}»، وتبقى مهامها بدون مرحلة.
        </ConfirmDialog>
      ) : null}
    </section>
  );
}

function MilestoneDialog({
  projectId,
  milestone,
  onClose,
  onSaved,
}: {
  projectId: string;
  milestone?: Milestone;
  onClose: () => void;
  onSaved: () => void;
}) {
  const { access } = useSession();
  const { currency } = useMoney();
  const finance = can(access, 'projects.finance.view');
  const [name, setName] = useState(milestone?.name ?? '');
  const [dueDate, setDueDate] = useState(milestone?.dueDate ?? '');
  const [amount, setAmount] = useState(milestone?.amount ?? '');
  const { busy, error, run } = useAction();
  const amountOk = !amount || PRICE.test(amount);
  const valid = Boolean(name.trim()) && amountOk;

  async function save(e: FormEvent) {
    e.preventDefault();
    if (!valid) return;
    const body = {
      name: name.trim(),
      dueDate: dueDate || null,
      ...(finance ? { amount: amount || null } : {}),
    };
    await run(async () => {
      await api(
        milestone ? `${MILESTONES}/${milestone.id}` : `${PROJECTS}/${projectId}/milestones`,
        { method: milestone ? 'PATCH' : 'POST', body },
      );
      onSaved();
    });
  }

  return (
    <Dialog
      title={milestone ? 'تعديل المرحلة' : 'مرحلة جديدة'}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="t-btn t-btn-ghost" onClick={onClose}>
            إلغاء
          </button>
          <button
            type="submit"
            form="milestone-form"
            className="t-btn t-btn-primary"
            disabled={busy || !valid}
          >
            حفظ
          </button>
        </>
      }
    >
      <Messages error={error} />
      <form id="milestone-form" onSubmit={save} style={{ display: 'grid', gap: 12 }}>
        <Field
          label="اسم المرحلة"
          maxLength={200}
          required
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
        <Field
          label="الموعد"
          type="date"
          value={dueDate}
          onChange={(e) => setDueDate(e.target.value)}
        />
        {finance ? (
          <Field
            label={`قيمة المرحلة (${currency})`}
            inputMode="decimal"
            dir="ltr"
            value={amount}
            error={amountOk ? null : 'مبلغ غير صحيح'}
            onChange={(e) => setAmount(latin(e.target.value))}
          />
        ) : null}
      </form>
    </Dialog>
  );
}

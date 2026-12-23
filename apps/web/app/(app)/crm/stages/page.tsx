'use client';

import { useState, type FormEvent } from 'react';
import { STAGES, type Stage } from '../../../../components/crm/data';
import { Messages, useAction, useLoad } from '../../../../components/sales/common';
import { Dialog, Field, Loading, SelectField } from '../../../../components/ui';
import { api } from '../../../../lib/api';
import { tr } from '../../../../lib/i18n';

export default function StagesPage() {
  const list = useLoad(() => api<Stage[]>(STAGES), 'stages');
  const { busy, error, notice, run } = useAction();
  const [name, setName] = useState('');
  const [renaming, setRenaming] = useState<Stage | null>(null);
  const [removing, setRemoving] = useState<Stage | null>(null);
  const [moveTo, setMoveTo] = useState('');
  const stages = list.data ?? [];

  async function act(fn: () => Promise<string | void>) {
    const ok = await run(fn);
    if (ok) {
      setRenaming(null);
      setRemoving(null);
    }
    list.reload();
    return ok;
  }

  async function add(e: FormEvent) {
    e.preventDefault();
    if (!name.trim()) return;
    const ok = await act(async () => {
      await api(STAGES, { method: 'POST', body: { name: name.trim() } });
      return tr('أُضيفت المرحلة.');
    });
    if (ok) setName('');
  }

  function shift(index: number, by: 1 | -1) {
    const ids = stages.map((s) => s.id);
    [ids[index], ids[index + by]] = [ids[index + by]!, ids[index]!];
    void act(async () => {
      await api(`${STAGES}/order`, { method: 'PUT', body: { ids } });
    });
  }

  const dialogOpen = Boolean(renaming || removing);
  return (
    <>
      <div className="t-ph">
        <div>
          <h1>{tr('مراحل البيع')}</h1>
          <p>{tr('الخطوات التي تمر بها الفرصة من أول تواصل حتى البيع، بالترتيب.')}</p>
        </div>
      </div>
      <Messages error={list.error ?? (dialogOpen ? null : error)} notice={notice} />
      {!list.data ? (
        list.error ? null : (
          <Loading />
        )
      ) : (
        <section className="t-panel" style={{ maxWidth: 640 }}>
          <ol className="t-list">
            {stages.map((s, i) => (
              <li key={s.id} className="t-list-row" style={{ alignItems: 'center' }}>
                <span className="t-num t-muted">{i + 1}</span>
                <span style={{ flex: 1, minWidth: 0 }}>{s.name}</span>
                <button
                  type="button"
                  className="t-btn t-btn-ghost t-btn-sm"
                  aria-label={tr('تقديم {name}', { name: s.name })}
                  disabled={busy || i === 0}
                  onClick={() => shift(i, -1)}
                >
                  ↑
                </button>
                <button
                  type="button"
                  className="t-btn t-btn-ghost t-btn-sm"
                  aria-label={tr('تأخير {name}', { name: s.name })}
                  disabled={busy || i === stages.length - 1}
                  onClick={() => shift(i, 1)}
                >
                  ↓
                </button>
                <button
                  type="button"
                  className="t-btn t-btn-ghost t-btn-sm"
                  aria-label={tr('تسمية {name}', { name: s.name })}
                  onClick={() => setRenaming(s)}
                >
                  {tr('تسمية')}
                </button>
                <button
                  type="button"
                  className="t-btn t-btn-ghost t-btn-sm"
                  aria-label={tr('حذف {name}', { name: s.name })}
                  disabled={stages.length === 1}
                  onClick={() => {
                    setRemoving(s);
                    setMoveTo(stages.find((x) => x.id !== s.id)!.id);
                  }}
                >
                  {tr('حذف')}
                </button>
              </li>
            ))}
          </ol>
          <form className="t-panel-f" onSubmit={add} style={{ alignItems: 'flex-end' }}>
            <Field
              label={tr('مرحلة جديدة')}
              maxLength={60}
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
            <button type="submit" className="t-btn t-btn-secondary" disabled={busy || !name.trim()}>
              {tr('إضافة')}
            </button>
          </form>
        </section>
      )}
      {renaming ? (
        <Dialog
          title={tr('تسمية المرحلة')}
          onClose={() => setRenaming(null)}
          footer={
            <button
              type="button"
              className="t-btn t-btn-primary"
              disabled={busy || !renaming.name.trim()}
              onClick={() =>
                void act(async () => {
                  await api(`${STAGES}/${renaming.id}`, {
                    method: 'PATCH',
                    body: { name: renaming.name.trim() },
                  });
                })
              }
            >
              {tr('حفظ')}
            </button>
          }
        >
          <Messages error={error} />
          <Field
            label={tr('الاسم')}
            maxLength={60}
            value={renaming.name}
            onChange={(e) => setRenaming({ ...renaming, name: e.target.value })}
          />
        </Dialog>
      ) : null}
      {removing ? (
        <Dialog
          title={tr('حذف مرحلة {name}', { name: removing.name })}
          onClose={() => setRemoving(null)}
          footer={
            <>
              <button type="button" className="t-btn t-btn-ghost" onClick={() => setRemoving(null)}>
                {tr('تراجع')}
              </button>
              <button
                type="button"
                className="t-btn t-btn-danger"
                disabled={busy || !moveTo}
                onClick={() =>
                  void act(async () => {
                    await api(`${STAGES}/${removing.id}?moveTo=${moveTo}`, { method: 'DELETE' });
                    return tr('حُذفت المرحلة.');
                  })
                }
              >
                {tr('حذف المرحلة')}
              </button>
            </>
          }
        >
          <Messages error={error} />
          <SelectField
            label={tr('تنتقل فرصها إلى')}
            value={moveTo}
            onChange={(e) => setMoveTo(e.target.value)}
          >
            {stages
              .filter((s) => s.id !== removing.id)
              .map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
          </SelectField>
        </Dialog>
      ) : null}
    </>
  );
}

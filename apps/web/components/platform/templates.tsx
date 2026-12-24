'use client';

import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { api } from '../../lib/api';
import { messageFor } from '../../lib/errors';
import { Alert, Field } from '../ui';

export interface Template {
  id: string;
  title: string;
  body: string;
}

const API = '/v1/platform/support/templates';

/** Ready replies of Trova's support staff. */
export function Templates({
  list,
  onChange,
}: {
  list: Template[];
  onChange: (list: Template[]) => void;
}) {
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(
    () => api<Template[]>(API).then(onChange, (err) => setError(messageFor(err))),
    [onChange],
  );
  useEffect(() => {
    void load();
  }, [load]);

  async function run(fn: () => Promise<unknown>) {
    setError(null);
    try {
      await fn();
      await load();
    } catch (err) {
      setError(messageFor(err));
    }
  }

  function add(e: FormEvent) {
    e.preventDefault();
    void run(async () => {
      await api(API, { method: 'POST', body: { title: title.trim(), body: body.trim() } });
      setTitle('');
      setBody('');
    });
  }

  return (
    <section className="t-panel" aria-label="قوالب الردود">
      <div className="t-panel-h">
        <b>قوالب الردود</b>
      </div>
      {error ? <Alert tone="bad" title={error} /> : null}
      <ul className="t-list">
        {(list ?? []).map((t) => (
          <li key={t.id} className="t-list-row">
            <div style={{ flex: 1 }}>
              {t.title}
              <span className="t-sub">{t.body}</span>
            </div>
            <button
              type="button"
              className="t-btn t-btn-danger-quiet t-btn-sm"
              aria-label={`حذف ${t.title}`}
              onClick={() => void run(() => api(`${API}/${t.id}`, { method: 'DELETE' }))}
            >
              حذف
            </button>
          </li>
        ))}
      </ul>
      <form className="t-panel-b" onSubmit={add} style={{ display: 'grid', gap: 12 }}>
        <Field
          label="عنوان القالب"
          value={title}
          maxLength={100}
          required
          onChange={(e) => setTitle(e.target.value)}
        />
        <label>
          نص القالب
          <textarea
            className="t-input"
            rows={3}
            value={body}
            maxLength={4000}
            required
            onChange={(e) => setBody(e.target.value)}
          />
        </label>
        <button type="submit" className="t-btn t-btn-secondary" style={{ justifySelf: 'start' }}>
          إضافة قالب
        </button>
      </form>
    </section>
  );
}

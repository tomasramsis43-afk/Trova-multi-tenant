'use client';

import { useId, useState } from 'react';
import { APP_GROUPS, appName, isOn, toggleApp, type AppDef } from '../../lib/apps';
import { Icon } from '../icon';
import { tr } from '../../lib/i18n';

const names = (keys: string[]) => keys.map((k) => tr(appName(k))).join(tr('، '));

/** Every app in its group. Apps that are not built yet are listed but cannot be picked. */
export function AppPicker({
  picked,
  onChange,
  disabled = false,
  offered,
}: {
  picked: ReadonlySet<string>;
  /** Only these are listed. Missing: all of them. */
  offered?: ReadonlySet<string>;
  onChange: (next: Set<string>) => void;
  disabled?: boolean;
}) {
  const base = useId();
  const [note, setNote] = useState('');

  function toggle(app: AppDef) {
    const { next, on, also } = toggleApp(picked, app.key);
    setNote(
      also.length === 0
        ? ''
        : on
          ? tr('«{app}» يحتاج إلى: {names}. فُعّلت معه.', { app: tr(app.name), names: names(also) })
          : tr('لا تعمل بدون «{app}»: {names}. أُوقفت معه.', {
              app: tr(app.name),
              names: names(also),
            }),
    );
    onChange(next);
  }

  return (
    <div className="t-appgroups">
      {APP_GROUPS.map((g) => ({
        ...g,
        apps: g.apps.filter((a) => !offered || offered.has(a.key)),
      }))
        .filter((g) => g.apps.length > 0)
        .map((g) => (
          <section key={g.id} aria-labelledby={`${base}-${g.id}`}>
            <h3 id={`${base}-${g.id}`}>{tr(g.title)}</h3>
            <div className="t-apps">
              {g.apps.map((a) => {
                const on = !a.soon && isOn(a, picked);
                return (
                  <label key={a.key} className="t-apptile" data-on={on} data-soon={Boolean(a.soon)}>
                    <span className="t-ico-tile">
                      <Icon name={a.icon} size={18} />
                    </span>
                    <span className="t-apptile-t">
                      <b>{tr(a.name)}</b>
                      <small>{tr(a.hint)}</small>
                    </span>
                    {a.soon ? (
                      <span className="t-apptile-tag">{tr('قريبًا')}</span>
                    ) : a.always ? (
                      <span className="t-apptile-tag">{tr('أساسي')}</span>
                    ) : null}
                    {a.soon ? null : (
                      <input
                        type="checkbox"
                        checked={on}
                        disabled={disabled || a.always}
                        onChange={() => toggle(a)}
                      />
                    )}
                  </label>
                );
              })}
            </div>
          </section>
        ))}
      <p className="t-appnote" role="status">
        {note}
      </p>
    </div>
  );
}

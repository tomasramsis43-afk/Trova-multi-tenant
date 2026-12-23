import { useId } from 'react';
import { INDUSTRY_GROUPS, type Industry } from '../../lib/apps';
import { tr } from '../../lib/i18n';

export function IndustryPicker({
  value,
  onPick,
  disabled,
}: {
  value: string | null;
  onPick: (industry: Industry) => void;
  disabled?: boolean;
}) {
  const name = useId();
  return (
    <div className="t-industries" role="radiogroup" aria-label={tr('نشاط الشركة')}>
      {INDUSTRY_GROUPS.map((g) => (
        <div key={g.title} role="group" aria-label={tr(g.title)}>
          <h3>{tr(g.title)}</h3>
          {g.items.map((i) => (
            <label key={i.key} className="t-industry">
              <input
                type="radio"
                name={name}
                checked={value === i.key}
                onChange={() => onPick(i)}
                disabled={disabled}
              />
              {tr(i.name)}
            </label>
          ))}
        </div>
      ))}
    </div>
  );
}

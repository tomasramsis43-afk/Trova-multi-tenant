import { INDUSTRY_GROUPS, industryOf } from '../../lib/apps';
import { SelectField } from '../ui';
import { tr } from '../../lib/i18n';

/** The company's line of business. Text typed before there was a list stays as an option. */
export function SectorField({
  value,
  onChange,
  disabled,
}: {
  value: string;
  onChange: (sector: string) => void;
  disabled?: boolean;
}) {
  return (
    <SelectField
      label={tr('نشاط الشركة')}
      value={value}
      onChange={(e) => onChange(e.target.value)}
      disabled={disabled}
    >
      <option value="">{tr('غير محدد')}</option>
      {value && !industryOf(value) ? <option value={value}>{value}</option> : null}
      {INDUSTRY_GROUPS.map((g) => (
        <optgroup key={g.title} label={tr(g.title)}>
          {g.items.map((i) => (
            <option key={i.key} value={i.key}>
              {tr(i.name)}
            </option>
          ))}
        </optgroup>
      ))}
    </SelectField>
  );
}

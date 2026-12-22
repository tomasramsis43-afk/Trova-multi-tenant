import { INDUSTRY_GROUPS, industryOf } from '../../lib/apps';
import { SelectField } from '../ui';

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
      label="نشاط الشركة"
      value={value}
      onChange={(e) => onChange(e.target.value)}
      disabled={disabled}
    >
      <option value="">غير محدد</option>
      {value && !industryOf(value) ? <option value={value}>{value}</option> : null}
      {INDUSTRY_GROUPS.map((g) => (
        <optgroup key={g.title} label={g.title}>
          {g.items.map((i) => (
            <option key={i.key} value={i.key}>
              {i.name}
            </option>
          ))}
        </optgroup>
      ))}
    </SelectField>
  );
}

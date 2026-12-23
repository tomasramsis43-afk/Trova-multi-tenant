import type { Branch } from './data';
import { tr } from '../../lib/i18n';

/** Hidden when there is nothing to choose. */
export function BranchPicker({
  branches,
  value,
  onChange,
}: {
  branches: Branch[] | null;
  value: string | null;
  onChange: (id: string) => void;
}) {
  if (!branches || branches.length < 2) return null;
  return (
    <select
      className="t-select rs-branch"
      aria-label={tr('الفرع')}
      value={value ?? ''}
      onChange={(e) => onChange(e.target.value)}
    >
      {branches.map((b) => (
        <option key={b.id} value={b.id}>
          {b.name}
        </option>
      ))}
    </select>
  );
}

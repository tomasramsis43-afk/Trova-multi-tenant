import { tr } from '../../lib/i18n';
import { latin } from '../sales/common';

export function Stepper({
  label,
  value,
  min,
  max,
  disabled,
  onChange,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  disabled?: boolean;
  onChange: (n: number) => void;
}) {
  const set = (n: number) => onChange(Math.max(min, Math.min(max, n)));
  return (
    <div className="rs-stepper">
      <button
        type="button"
        aria-label={tr('إنقاص {name}', { name: label })}
        disabled={disabled || value <= min}
        onClick={() => set(value - 1)}
      >
        −
      </button>
      <input
        className="t-num"
        inputMode="numeric"
        aria-label={tr('كمية {name}', { name: label })}
        disabled={disabled}
        value={value}
        onChange={(e) => set(Number(latin(e.target.value).replace(/\D/g, '')) || min)}
      />
      <button
        type="button"
        aria-label={tr('زيادة {name}', { name: label })}
        disabled={disabled || value >= max}
        onClick={() => set(value + 1)}
      >
        +
      </button>
    </div>
  );
}

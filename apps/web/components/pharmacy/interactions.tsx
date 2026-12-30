'use client';

import { tr } from '../../lib/i18n';
import { Alert } from '../ui';

export interface Interaction {
  a: string;
  b: string;
  severity: 'major' | 'moderate';
  note: string | null;
}

export interface Warning extends Interaction {
  first: string;
  second: string;
}

export const SEVERITY = { major: 'تعارض شديد', moderate: 'تعارض متوسط' } as const;

/**
 * The interactions between the medicines on a sale. `parts` are each medicine's ingredients as
 * the server splits them, so a till can check while offline.
 */
export function warningsAmong(
  medicines: { name: string; parts: readonly string[] }[],
  pairs: readonly Interaction[],
): Warning[] {
  const found = new Map<string, Warning>();
  medicines.forEach((m, i) =>
    medicines.slice(i + 1).forEach((n) => {
      for (const p of pairs) {
        if (
          (m.parts.includes(p.a) && n.parts.includes(p.b)) ||
          (m.parts.includes(p.b) && n.parts.includes(p.a))
        ) {
          found.set(`${m.name}|${n.name}|${p.a}|${p.b}`, { ...p, first: m.name, second: n.name });
        }
      }
    }),
  );
  return [...found.values()];
}

export function Warnings({ list }: { list: readonly Warning[] | undefined }) {
  return (
    <>
      {(list ?? []).map((w) => (
        <Alert
          key={`${w.first}|${w.second}|${w.a}|${w.b}`}
          tone={w.severity === 'major' ? 'bad' : 'warn'}
          title={`${tr(SEVERITY[w.severity])}: ${w.first} + ${w.second}`}
        >
          {w.note}
        </Alert>
      ))}
    </>
  );
}

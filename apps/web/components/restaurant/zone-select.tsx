'use client';

import { api } from '../../lib/api';
import { tr } from '../../lib/i18n';
import { SelectField } from '../ui';
import { R, useLive, type Zone } from './data';

/** The delivery zone of an order; nothing when the branch has none. */
export function ZoneSelect({
  branchId,
  value,
  onChange,
}: {
  branchId: string;
  value: string;
  onChange: (zoneId: string) => void;
}) {
  const zones = useLive(() => api<Zone[]>(`${R}/delivery-zones?branchId=${branchId}`), branchId);
  const choices = zones.data?.filter((z) => z.isActive || z.id === value) ?? [];
  if (!choices.length) return null;
  return (
    <SelectField
      label={tr('منطقة التوصيل')}
      value={value}
      onChange={(e) => onChange(e.target.value)}
    >
      <option value="">{tr('بدون منطقة')}</option>
      {choices.map((z) => (
        <option key={z.id} value={z.id}>
          {z.fee ? tr('{name}، رسوم {fee}', { name: z.name, fee: z.fee }) : z.name}
        </option>
      ))}
    </SelectField>
  );
}

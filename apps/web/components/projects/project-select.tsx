'use client';

import Link from 'next/link';
import { useEffect } from 'react';
import { api } from '../../lib/api';
import { useSession } from '../../lib/session';
import { useLoad } from '../sales/common';
import { SelectField } from '../ui';
import { canPickProject, PROJECTS, type ProjectOption, type ProjectRef } from './data';
import { tr } from '../../lib/i18n';

interface Props {
  value: string;
  onChange: (id: string) => void;
  /** The project the document already has: stays listed after it is closed. */
  current?: ProjectRef | null;
  /** Sales documents only: a project with a customer takes that customer's documents only. */
  sales?: { customerId: string; onCustomer: (id: string) => void };
  /** Lists finished and cancelled projects too. */
  closed?: boolean;
}

/** The project of a document. Nothing without the projects app or the right to see it. */
export function ProjectSelect(props: Props) {
  const { access } = useSession();
  return canPickProject(access) ? <Picker {...props} /> : null;
}

function Picker({ value, onChange, current, sales, closed }: Props) {
  const { data, error } = useLoad(
    () => api<ProjectOption[]>(`${PROJECTS}/options${closed ? '?closed=true' : ''}`),
    closed ? 'project-options-all' : 'project-options',
  );
  const customerId = sales?.customerId;

  useEffect(() => {
    if (!data || !value) return;
    const picked = data.find((p) => p.id === value);
    // A link to a project that cannot be named any more (?project= of a closed one).
    if (!picked) {
      if (current?.id !== value) onChange('');
      return;
    }
    if (!sales || !picked.customerId) return;
    if (!customerId) sales.onCustomer(picked.customerId);
    else if (customerId !== picked.customerId) onChange('');
  }, [data, value, customerId]);

  const rows = (data ?? []).filter(
    (p) => !customerId || !p.customerId || p.customerId === customerId || p.id === value,
  );
  return (
    <SelectField
      label={tr('المشروع')}
      value={value}
      error={error}
      onChange={(e) => onChange(e.target.value)}
    >
      <option value="">{tr('بدون مشروع')}</option>
      {current && !rows.some((p) => p.id === current.id) ? (
        <option value={current.id}>
          {current.code} {current.name}
        </option>
      ) : null}
      {rows.map((p) => (
        <option key={p.id} value={p.id}>
          {p.code} {p.name}
        </option>
      ))}
    </SelectField>
  );
}

/** The project of a saved document, on its own page. */
export function ProjectLink({ project }: { project?: ProjectRef | null }) {
  const { access } = useSession();
  if (!project) return null;
  const text = `${project.code} ${project.name}`;
  return (
    <p>
      {tr('المشروع:')}{' '}
      {canPickProject(access) ? <Link href={`/projects/${project.id}`}>{text}</Link> : text}
    </p>
  );
}

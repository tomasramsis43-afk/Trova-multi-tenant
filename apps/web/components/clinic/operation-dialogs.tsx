'use client';

import { useState } from 'react';
import { api } from '../../lib/api';
import { tr } from '../../lib/i18n';
import { CLINIC_ERRORS } from '../../lib/messages/clinic';
import { DialogButtons, useLoad } from '../purchases/common';
import { Alert, Dialog } from '../ui';
import { CLN, useDoctors, type OperationFile, type Procedure, type Room } from './data';
import {
  PlanFields,
  planBody,
  planOf,
  TeamEditor,
  teamBody,
  teamDrafts,
  usePlanSend,
} from './operation-fields';
import { operationError } from './operation-labels';

const inTeam = (o: OperationFile, id: string) => o.team.some((m) => m.providerId === id);

/** Moves or changes an operation that has not started. */
export function OperationPlanDialog({
  operation,
  onClose,
  onSaved,
}: {
  operation: OperationFile;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [plan, setPlan] = useState(() => planOf(operation));
  const procedures = useLoad(() => api<Procedure[]>(`${CLN}/procedures`), '', CLINIC_ERRORS);
  const rooms = useLoad(() => api<Room[]>(`${CLN}/operating-rooms`), '', CLINIC_ERRORS);
  const doctors = useDoctors();
  const { busy, error, appointments, run, changed } = usePlanSend();
  const own = (rooms.data ?? []).filter(
    (r) => r.branch.id === operation.stay.branchId && r.isActive,
  );
  const body = rooms.data ? planBody(plan, own.length > 0, true) : null;
  const send = (ack: boolean) => {
    if (!body) return;
    void run(`operations/${operation.id}`, 'PATCH', body, ack).then((ok) => ok && onSaved());
  };
  return (
    <Dialog
      wide
      title={tr('تعديل موعد العملية')}
      onClose={onClose}
      footer={
        <DialogButtons onClose={onClose} disabled={busy || !body} onSave={() => send(false)} />
      }
    >
      {error ? <Alert tone="bad" title={error} /> : null}
      {appointments ? (
        <button type="button" className="t-btn t-btn-secondary" onClick={() => send(true)}>
          {tr('متابعة رغم المواعيد المحجوزة')}
        </button>
      ) : null}
      <p className="t-muted">
        {tr('تغيير اليوم أو الغرفة أو العملية أو الجانب يستلزم توقيع قائمة السلامة من جديد.')}
      </p>
      <PlanFields
        plan={plan}
        onChange={(next) => {
          setPlan(next);
          changed();
        }}
        // The one already chosen stays offered even if it was stopped since.
        procedures={(procedures.data ?? []).filter(
          (p) => p.isActive || p.id === operation.procedureId,
        )}
        doctors={(doctors.data ?? []).filter(
          (d) => d.isActive || d.id === operation.surgeon.id || inTeam(operation, d.id),
        )}
        rooms={own}
      />
    </Dialog>
  );
}

export function TeamDialog({
  operation,
  onClose,
  onSaved,
}: {
  operation: OperationFile;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [team, setTeam] = useState(() => teamDrafts(operation.team));
  const doctors = useDoctors();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const body = teamBody(team);
  async function save() {
    setBusy(true);
    setError(null);
    try {
      await api(`${CLN}/operations/${operation.id}/team`, { method: 'PUT', body: { team: body } });
      onSaved();
    } catch (err) {
      setError(operationError(err));
      setBusy(false);
    }
  }
  return (
    <Dialog
      wide
      title={tr('تعديل الفريق الجراحي')}
      onClose={onClose}
      footer={
        <DialogButtons onClose={onClose} disabled={busy || !body} onSave={() => void save()} />
      }
    >
      {error ? <Alert tone="bad" title={error} /> : null}
      <TeamEditor
        team={team}
        doctors={(doctors.data ?? []).filter((d) => d.isActive || inTeam(operation, d.id))}
        onChange={setTeam}
      />
    </Dialog>
  );
}

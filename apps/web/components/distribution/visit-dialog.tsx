'use client';

import { useState } from 'react';
import { api } from '../../lib/api';
import { tr } from '../../lib/i18n';
import { DISTRIBUTION_ERRORS, NO_SALE_REASONS } from '../../lib/messages/distribution';
import { DialogButtons, errorText } from '../purchases/common';
import { Alert, Dialog, Field, SelectField } from '../ui';
import { DIST, OUTCOME, type Outcome, type Shop } from './data';

/** Where the phone is, if the rep allows it: nothing waits on it more than a few seconds. */
function position(): Promise<{ latitude: number; longitude: number } | object> {
  return new Promise((resolve) => {
    if (!navigator.geolocation) return resolve({});
    navigator.geolocation.getCurrentPosition(
      (p) => resolve({ latitude: p.coords.latitude, longitude: p.coords.longitude }),
      () => resolve({}),
      { timeout: 5000, maximumAge: 60_000 },
    );
  });
}

export function VisitDialog({
  shop,
  visit,
  onClose,
  onSaved,
}: {
  shop: Shop;
  /** What is already recorded today, to correct it. */
  visit?: { outcome: Outcome; reason?: string | null; note: string | null } | null;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [outcome, setOutcome] = useState<Exclude<Outcome, 'sold'>>(
    visit && visit.outcome !== 'sold' ? visit.outcome : 'visited',
  );
  const [why, setWhy] = useState(visit?.reason ?? '');
  const [note, setNote] = useState(visit?.note ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit() {
    setBusy(true);
    setError(null);
    try {
      await api(`${DIST}/visits`, {
        method: 'POST',
        body: {
          customerId: shop.id,
          outcome,
          ...(outcome === 'no_sale' ? { reason: why } : {}),
          ...(note.trim() ? { note: note.trim() } : {}),
          ...(await position()),
        },
      });
      onSaved();
    } catch (err) {
      setError(errorText(err, DISTRIBUTION_ERRORS));
      setBusy(false);
    }
  }

  return (
    <Dialog
      title={shop.nameAr}
      onClose={onClose}
      footer={
        <DialogButtons
          onClose={onClose}
          disabled={busy || (outcome === 'no_sale' && !why)}
          onSave={() => void submit()}
        />
      }
    >
      {error ? <Alert tone="bad" title={error} /> : null}
      <SelectField
        label={tr('نتيجة الزيارة')}
        value={outcome}
        onChange={(e) => setOutcome(e.target.value as Exclude<Outcome, 'sold'>)}
      >
        {(['visited', 'no_sale', 'closed'] as const).map((o) => (
          <option key={o} value={o}>
            {tr(OUTCOME[o].text)}
          </option>
        ))}
      </SelectField>
      {outcome === 'no_sale' ? (
        <SelectField
          label={tr('سبب عدم البيع')}
          required
          value={why}
          onChange={(e) => setWhy(e.target.value)}
        >
          <option value="">{tr('اختر')}</option>
          {Object.entries(NO_SALE_REASONS).map(([key, label]) => (
            <option key={key} value={key}>
              {tr(label)}
            </option>
          ))}
        </SelectField>
      ) : null}
      <Field
        label={tr('ملاحظة (اختياري)')}
        maxLength={500}
        value={note}
        onChange={(e) => setNote(e.target.value)}
      />
    </Dialog>
  );
}
